/**
 * V4-P5 recurring service plan service.
 *
 *   Admin creates a plan for a booking (1-year / 4 services example)
 *        ↓ occurrences generated server-side (Service 1..N, due dates spread)
 *   Occurrences complete independently (scheduled → completed)
 *        ↓ reminder sweep (idempotent, later triggered by cron/worker)
 *   SERVICE_UPCOMING / SERVICE_DUE / SERVICE_OVERDUE / PLAN_EXPIRING /
 *   PLAN_RENEWAL — recorded through the ONE notification architecture
 *
 * Rules:
 *   - The plan references the booking (customer/service/address already
 *     live there) — no customer or address duplication, address-first
 *     eligibility reuses the booking's stored address.
 *   - Plan numbers come from service_plan_number_seq (GPC-PLAN-000001) —
 *     never derived from customer data.
 *   - Status transitions are server-enforced with guarded UPDATEs:
 *       plan:   active → completed | cancelled | expired
 *       occurrence: scheduled → completed | cancelled
 *   - Recurring PAYMENT is explicitly out of scope: amount_paise on a plan
 *     is informational; creating a plan never charges anyone.
 *   - Reminder sweep idempotency: a reminder row is inserted with
 *     ON CONFLICT DO NOTHING for (occurrence, type, reminder_date) BEFORE
 *     the notification is enqueued; the winner enqueues, losers skip.
 *     Running the sweep twice never sends duplicates.
 *   - Notification failures never affect plan/occurrence state.
 */

const { query: defaultQuery, withTransaction: defaultWithTransaction } = require("../db/database");
const { enqueueNotification: defaultEnqueueNotification } = require("./notification.service");

function httpError(statusCode, code, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

const PLAN_COLUMNS = `
    id, booking_id, plan_number, duration_months, total_services,
    services_per_year, start_date, end_date, amount_paise, currency,
    status, notes, created_at, updated_at
`;

const OCCURRENCE_COLUMNS = `
    id, plan_id, occurrence_number, due_date, status, completed_at,
    technician, notes, created_at, updated_at
`;

/** DATE columns come back as JS Dates — normalize to YYYY-MM-DD. */
function serializeDate(value) {
    if (value instanceof Date) {
        const y = value.getFullYear();
        const m = String(value.getMonth() + 1).padStart(2, "0");
        const d = String(value.getDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
    }
    return value;
}

/** Today as YYYY-MM-DD (server-local date, same convention as quotations). */
function todayIso() {
    const t = new Date();
    const pad = (n) => (n < 10 ? "0" : "") + n;
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

function serializePlan(row) {
    return {
        id: row.id,
        bookingId: row.booking_id,
        planNumber: row.plan_number,
        durationMonths: row.duration_months,
        totalServices: row.total_services,
        servicesPerYear: row.services_per_year,
        startDate: serializeDate(row.start_date),
        endDate: serializeDate(row.end_date),
        amountPaise: row.amount_paise,
        currency: row.currency,
        status: row.status,
        notes: row.notes,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function serializeOccurrence(row) {
    return {
        id: row.id,
        planId: row.plan_id,
        occurrenceNumber: row.occurrence_number,
        dueDate: serializeDate(row.due_date),
        status: row.status,
        completedAt: row.completed_at,
        technician: row.technician,
        notes: row.notes,
    };
}

function serializeReminder(row) {
    return {
        id: row.id,
        occurrenceId: row.occurrence_id,
        quotationId: row.quotation_id,
        bookingId: row.booking_id,
        reminderType: row.reminder_type,
        reminderDate: serializeDate(row.reminder_date),
        status: row.status,
        sentAt: row.sent_at,
    };
}

function createServicePlanService({
    query = defaultQuery,
    withTransaction = defaultWithTransaction,
    notifications = defaultEnqueueNotification,
} = {}) {
    /**
     * Create a plan + generate its occurrences in one transaction.
     *
     * @param {object} input
     *   bookingId       — existing booking (required)
     *   durationMonths  — 1..60
     *   totalServices   — 1..104
     *   startDate       — YYYY-MM-DD
     *   amountPaise     — optional informational amount (never charged)
     *   notes           — optional
     */
    async function createPlan(input) {
        const { bookingId, durationMonths, totalServices, startDate } = input;
        const amountPaise = input.amountPaise ?? null;
        const notes = input.notes ?? null;

        // The booking must exist (RESTRICT FK would catch it anyway, but a
        // clean 404 beats a raw constraint error).
        const booking = await query("SELECT id FROM bookings WHERE id = $1", [bookingId]);
        if (!booking.rows[0]) {
            throw httpError(404, "NOT_FOUND", "Booking not found");
        }

        return withTransaction(async (client) => {
            // Server-side plan number (GPC-PLAN-000001).
            const seq = await client.query("SELECT nextval('service_plan_number_seq') AS n");
            const planNumber = "GPC-PLAN-" + String(seq.rows[0].n).padStart(6, "0");

            // end_date = start + duration months (safe date arithmetic in PG).
            // services_per_year is derived from the two inputs. $3 is cast
            // explicitly everywhere it appears so PG deduces one type.
            const inserted = await client.query(
                `INSERT INTO service_plans
                    (booking_id, plan_number, duration_months, total_services,
                     services_per_year, start_date, end_date, amount_paise,
                     currency, status, notes)
                 VALUES ($1, $2, $3::int, $4::int,
                         ROUND(($4::numeric / ($3::int / 12.0)))::int,
                         $5::date, ($5::date + ($3::int || ' months')::interval)::date,
                         $6, 'INR', 'active', $7)
                 RETURNING ${PLAN_COLUMNS}`,
                [bookingId, planNumber, durationMonths, totalServices, startDate, amountPaise, notes]
            );
            const plan = inserted.rows[0];

            // Generate occurrences: due dates spread evenly across the plan
            // (i = 0..N-1 → start + i * duration/N months). Month arithmetic
            // is delegated to PostgreSQL (handles short months safely).
            const occValues = [];
            const occParams = [];
            for (let i = 0; i < totalServices; i++) {
                const offsetMonths = (durationMonths / totalServices) * i;
                const base = occParams.length;
                occParams.push(plan.id, i + 1, startDate, offsetMonths);
                occValues.push(
                    `($${base + 1}::int, $${base + 2}::int,
                      ($${base + 3}::date + ROUND($${base + 4}::numeric) * INTERVAL '1 month')::date,
                      'scheduled')`
                );
            }
            const occurrences = await client.query(
                `INSERT INTO service_occurrences (plan_id, occurrence_number, due_date, status)
                 VALUES ${occValues.join(", ")}
                 RETURNING ${OCCURRENCE_COLUMNS}`,
                occParams
            );

            return {
                plan: serializePlan(plan),
                occurrences: occurrences.rows.map(serializeOccurrence),
            };
        });
    }

    /** Admin list — newest first, optional booking filter, paginated. */
    async function listPlans({ bookingId, status, limit = 20, offset = 0 } = {}) {
        const params = [];
        const conditions = [];
        if (bookingId !== undefined) {
            params.push(bookingId);
            conditions.push(`p.booking_id = $${params.length}`);
        }
        if (status) {
            params.push(status);
            conditions.push(`p.status = $${params.length}`);
        }
        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        params.push(limit, offset);

        const result = await query(
            `SELECT count(*) OVER () AS total_count, ${PLAN_COLUMNS}
             FROM service_plans p
             ${where}
             ORDER BY p.id DESC
             LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        const total = result.rows[0] ? Number(result.rows[0].total_count) : 0;
        return { plans: result.rows.map(serializePlan), total };
    }

    /** Plan detail with its occurrences. */
    async function getPlanById(id) {
        const result = await query(
            `SELECT ${PLAN_COLUMNS} FROM service_plans p WHERE p.id = $1`,
            [id]
        );
        const plan = result.rows[0];
        if (!plan) return null;

        const occs = await query(
            `SELECT ${OCCURRENCE_COLUMNS} FROM service_occurrences o
             WHERE o.plan_id = $1
             ORDER BY o.occurrence_number ASC`,
            [id]
        );
        return { ...serializePlan(plan), occurrences: occs.rows.map(serializeOccurrence) };
    }

    /** Admin plans overview: upcoming / completed / overdue occurrences. */
    async function listOccurrences({ planId, status, from, to, limit = 50, offset = 0 } = {}) {
        const params = [];
        const conditions = [];
        if (planId !== undefined) {
            params.push(planId);
            conditions.push(`o.plan_id = $${params.length}`);
        }
        if (status) {
            params.push(status);
            conditions.push(`o.status = $${params.length}`);
        }
        if (from) {
            params.push(from);
            conditions.push(`o.due_date >= $${params.length}::date`);
        }
        if (to) {
            params.push(to);
            conditions.push(`o.due_date <= $${params.length}::date`);
        }
        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        params.push(limit, offset);

        const result = await query(
            `SELECT count(*) OVER () AS total_count, ${OCCURRENCE_COLUMNS},
                    p.plan_number, p.booking_id
             FROM service_occurrences o
             JOIN service_plans p ON p.id = o.plan_id
             ${where}
             ORDER BY o.due_date ASC, o.occurrence_number ASC
             LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        const total = result.rows[0] ? Number(result.rows[0].total_count) : 0;
        return {
            occurrences: result.rows.map((r) => ({
                ...serializeOccurrence(r),
                planNumber: r.plan_number,
                bookingId: r.booking_id,
            })),
            total,
        };
    }

    /** Mark an occurrence completed (scheduled → completed, guarded). */
    async function completeOccurrence(occurrenceId, { technician, notes } = {}) {
        return withTransaction(async (client) => {
            const updated = await client.query(
                `UPDATE service_occurrences
                 SET status = 'completed', completed_at = now(),
                     technician = COALESCE($2, technician),
                     notes = COALESCE($3, notes),
                     updated_at = now()
                 WHERE id = $1 AND status = 'scheduled'
                 RETURNING ${OCCURRENCE_COLUMNS}`,
                [occurrenceId, technician ?? null, notes ?? null]
            );
            const row = updated.rows[0];
            if (!row) {
                const current = await client.query(
                    `SELECT status FROM service_occurrences WHERE id = $1`,
                    [occurrenceId]
                );
                if (!current.rows[0]) {
                    throw httpError(404, "NOT_FOUND", "Service occurrence not found");
                }
                throw httpError(
                    409,
                    "INVALID_STATUS_TRANSITION",
                    `Occurrence is ${current.rows[0].status} and cannot be completed`
                );
            }

            // When every occurrence is done, the plan is complete.
            await client.query(
                `UPDATE service_plans
                 SET status = 'completed', updated_at = now()
                 WHERE id = $1 AND status = 'active'
                   AND NOT EXISTS (
                       SELECT 1 FROM service_occurrences
                       WHERE plan_id = $1 AND status = 'scheduled'
                   )`,
                [row.plan_id]
            );

            return serializeOccurrence(row);
        });
    }

    /** Cancel a plan (active → cancelled) and its scheduled occurrences. */
    async function cancelPlan(planId) {
        return withTransaction(async (client) => {
            const updated = await client.query(
                `UPDATE service_plans
                 SET status = 'cancelled', updated_at = now()
                 WHERE id = $1 AND status = 'active'
                 RETURNING ${PLAN_COLUMNS}`,
                [planId]
            );
            if (!updated.rows[0]) {
                const current = await client.query(
                    "SELECT status FROM service_plans WHERE id = $1",
                    [planId]
                );
                if (!current.rows[0]) {
                    throw httpError(404, "NOT_FOUND", "Plan not found");
                }
                throw httpError(
                    409,
                    "INVALID_STATUS_TRANSITION",
                    `Plan is ${current.rows[0].status} and cannot be cancelled`
                );
            }
            // Scheduled occurrences are cancelled; completed ones stay.
            await client.query(
                `UPDATE service_occurrences
                 SET status = 'cancelled', updated_at = now()
                 WHERE plan_id = $1 AND status = 'scheduled'`,
                [planId]
            );
            return serializePlan(updated.rows[0]);
        });
    }

    /**
     * Expiry pass: active plans whose end_date has passed become 'expired'
     * (with scheduled occurrences cancelled). Returns the count. Safe to
     * run any time — guarded UPDATEs make it idempotent.
     */
    async function expirePlansDue(today = todayIso()) {
        const result = await query(
            `UPDATE service_plans
             SET status = 'expired', updated_at = now()
             WHERE status = 'active' AND end_date < $1::date
             RETURNING id`,
            [today]
        );
        const expired = result.rows.map((r) => r.id);
        if (expired.length > 0) {
            await query(
                `UPDATE service_occurrences
                 SET status = 'cancelled', updated_at = now()
                 WHERE plan_id = ANY($1::int[]) AND status = 'scheduled'`,
                [expired]
            );
        }
        return expired.length;
    }

    /**
     * Reminder sweep — IDEMPOTENT. For each window:
     *   1. INSERT the reminder row ON CONFLICT DO NOTHING (the UNIQUE
     *      (occurrence_id, reminder_type, reminder_date) index is the
     *      idempotency guarantee).
     *   2. Only the row that actually inserted (RETURNING) enqueues a
     *      notification. A second sweep finds conflicts and skips.
     * Notification failures mark the row failed but never duplicate.
     *
     * Windows (configurable offsets, sensible defaults):
     *   SERVICE_UPCOMING — 7 days before each scheduled occurrence's due date
     *   SERVICE_DUE      — on the due date
     *   SERVICE_OVERDUE  — 3+ days after the due date
     *   PLAN_EXPIRING    — 30 days before an active plan's end_date
     *   PLAN_RENEWAL     — on/after an active plan's end_date
     */
    async function runReminderSweep({
        today = todayIso(),
        upcomingDays = 7,
        overdueDays = 3,
        planExpiringDays = 30,
        quoteReminderDays = 3,
    } = {}) {
        const windows = [];

        // Occurrence reminders (only for scheduled occurrences).
        const occs = await query(
            `SELECT o.id, o.due_date, o.plan_id, p.booking_id
             FROM service_occurrences o
             JOIN service_plans p ON p.id = o.plan_id
             WHERE o.status = 'scheduled' AND p.status = 'active'
               AND o.due_date BETWEEN ($1::date - $2::int) AND ($1::date + $2::int)`,
            [today, Math.max(upcomingDays, overdueDays)]
        );

        for (const occ of occs.rows) {
            const due = serializeDate(occ.due_date);
            const daysUntil = Math.round((new Date(due) - new Date(today)) / 86400000);
            let type = null;
            let reminderDate = today;
            if (daysUntil > 0 && daysUntil <= upcomingDays) {
                type = "SERVICE_UPCOMING";
            } else if (daysUntil === 0) {
                type = "SERVICE_DUE";
            } else if (daysUntil < 0 && -daysUntil >= overdueDays) {
                type = "SERVICE_OVERDUE";
                reminderDate = due;
            }
            if (type) {
                windows.push({
                    occurrenceId: occ.id,
                    bookingId: occ.booking_id,
                    reminderType: type,
                    reminderDate,
                });
            }
        }

        // Plan-level reminders.
        const plans = await query(
            `SELECT id, booking_id, end_date FROM service_plans WHERE status = 'active'
             AND end_date BETWEEN ($1::date - $2::int) AND ($1::date + $2::int)`,
            [today, planExpiringDays]
        );
        for (const plan of plans.rows) {
            const end = serializeDate(plan.end_date);
            const daysUntil = Math.round((new Date(end) - new Date(today)) / 86400000);
            if (daysUntil <= 0) {
                windows.push({
                    occurrenceId: null,
                    bookingId: plan.booking_id,
                    reminderType: "PLAN_RENEWAL",
                    reminderDate: end,
                });
            } else if (daysUntil <= planExpiringDays) {
                windows.push({
                    occurrenceId: null,
                    bookingId: plan.booking_id,
                    reminderType: "PLAN_EXPIRING",
                    reminderDate: end,
                });
            }
        }

        // Phase G4: quotation reminders. Window anchors on the quotation's
        // valid_until date, so each quotation yields at most one row per
        // reminder type for a given validity window.
        //   QUOTE_REMINDER         — a SENT quotation nearing (or past) expiry
        //                            and still awaiting a customer response.
        //   QUOTE_PAYMENT_REMINDER — an ACCEPTED quotation with no paid
        //                            payment, while its validity still holds.
        const quoteWindows = [];
        const pendingQuotes = await query(
            `SELECT q.id, q.booking_id, q.valid_until
             FROM quotations q
             WHERE q.status = 'sent'
               AND q.valid_until IS NOT NULL
               AND q.valid_until <= ($1::date + $2::int)`,
            [today, quoteReminderDays]
        );
        for (const q of pendingQuotes.rows) {
            quoteWindows.push({
                quotationId: q.id,
                bookingId: q.booking_id,
                reminderType: "QUOTE_REMINDER",
                reminderDate: serializeDate(q.valid_until),
            });
        }

        const unpaidQuotes = await query(
            `SELECT q.id, q.booking_id, q.valid_until
             FROM quotations q
             WHERE q.status = 'accepted'
               AND q.valid_until IS NOT NULL
               AND q.valid_until >= $1::date
               AND NOT EXISTS (
                   SELECT 1 FROM payments p
                   WHERE p.quotation_id = q.id AND p.status = 'paid'
               )`,
            [today]
        );
        for (const q of unpaidQuotes.rows) {
            quoteWindows.push({
                quotationId: q.id,
                bookingId: q.booking_id,
                reminderType: "QUOTE_PAYMENT_REMINDER",
                reminderDate: serializeDate(q.valid_until),
            });
        }

        let enqueued = 0;
        for (const w of windows) {
            // PLAN_RENEWAL/PLAN_EXPIRING have no occurrence; anchor the
            // ledger row on occurrence 1 of the matching active plan so the
            // UNIQUE window stays (occurrence, type, date) — one row per
            // plan-level event.
            let anchorId = w.occurrenceId;
            if (anchorId === null) {
                const anchor = await query(
                    `SELECT o.id FROM service_occurrences o
                     JOIN service_plans p ON p.id = o.plan_id
                     WHERE p.booking_id = $1 AND p.status = 'active'
                       AND o.occurrence_number = 1
                     ORDER BY p.id DESC LIMIT 1`,
                    [w.bookingId]
                );
                if (!anchor.rows[0]) continue;
                anchorId = anchor.rows[0].id;
            }

            // Idempotent claim: the UNIQUE window decides the winner.
            const claimed = await query(
                `INSERT INTO service_reminders
                    (occurrence_id, booking_id, reminder_type, reminder_date, status)
                 VALUES ($1, $2, $3, $4::date, 'pending')
                 ON CONFLICT (occurrence_id, reminder_type, reminder_date) DO NOTHING
                 RETURNING id`,
                [anchorId, w.bookingId, w.reminderType, w.reminderDate]
            );
            if (claimed.rows.length === 0) continue; // already handled — skip

            // Winner: enqueue through the existing notification architecture.
            try {
                const booking = await query(
                    "SELECT email FROM bookings WHERE id = $1",
                    [w.bookingId]
                );
                const email = (booking.rows[0] && booking.rows[0].email) || "";
                notifications({
                    bookingId: w.bookingId,
                    type: w.reminderType,
                    recipient: email,
                });
                await query(
                    "UPDATE service_reminders SET status = 'sent', sent_at = now() WHERE id = $1",
                    [claimed.rows[0].id]
                );
                enqueued++;
            } catch (err) {
                await query(
                    "UPDATE service_reminders SET status = 'failed' WHERE id = $1",
                    [claimed.rows[0].id]
                );
                console.error(`[reminder] enqueue failed (${w.reminderType}): ${err.message}`);
            }
        }

        // Phase G4: quotation reminders — the SAME idempotent claim pattern,
        // backed by the partial quotation window (occurrence_id is NULL).
        for (const w of quoteWindows) {
            const claimed = await query(
                `INSERT INTO service_reminders
                    (occurrence_id, quotation_id, booking_id, reminder_type, reminder_date, status)
                 VALUES (NULL, $1, $2, $3, $4::date, 'pending')
                 ON CONFLICT (quotation_id, reminder_type, reminder_date)
                    WHERE quotation_id IS NOT NULL DO NOTHING
                 RETURNING id`,
                [w.quotationId, w.bookingId, w.reminderType, w.reminderDate]
            );
            if (claimed.rows.length === 0) continue; // already handled — skip

            try {
                const booking = await query(
                    "SELECT email FROM bookings WHERE id = $1",
                    [w.bookingId]
                );
                const email = (booking.rows[0] && booking.rows[0].email) || "";
                notifications({
                    bookingId: w.bookingId,
                    type: w.reminderType,
                    recipient: email,
                });
                await query(
                    "UPDATE service_reminders SET status = 'sent', sent_at = now() WHERE id = $1",
                    [claimed.rows[0].id]
                );
                enqueued++;
            } catch (err) {
                await query(
                    "UPDATE service_reminders SET status = 'failed' WHERE id = $1",
                    [claimed.rows[0].id]
                );
                console.error(`[reminder] enqueue failed (${w.reminderType}): ${err.message}`);
            }
        }

        return { windows: windows.length + quoteWindows.length, enqueued };
    }

    /** Reminders for admin visibility. */
    async function listReminders({ bookingId, limit = 50, offset = 0 } = {}) {
        const params = [];
        const conditions = [];
        if (bookingId !== undefined) {
            params.push(bookingId);
            conditions.push(`r.booking_id = $${params.length}`);
        }
        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        params.push(limit, offset);

        const result = await query(
            `SELECT r.id, r.occurrence_id, r.quotation_id, r.booking_id, r.reminder_type,
                    r.reminder_date, r.sent_at, r.status, r.created_at
             FROM service_reminders r
             ${where}
             ORDER BY r.id DESC
             LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        return result.rows.map(serializeReminder);
    }

    return {
        createPlan,
        listPlans,
        getPlanById,
        listOccurrences,
        completeOccurrence,
        cancelPlan,
        expirePlansDue,
        runReminderSweep,
        listReminders,
    };
}

module.exports = {
    createServicePlanService,
    serializePlan,
    serializeOccurrence,
    serializeReminder,
};
