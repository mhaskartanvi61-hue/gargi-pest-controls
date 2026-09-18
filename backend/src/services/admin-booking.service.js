/**
 * V3-P1 admin booking service — read/update operations for authenticated
 * administrators only. All SQL is parameterized; callers can never influence
 * which columns are read or updated.
 *
 * V3-P3: successful status changes enqueue a booking-status notification
 * (fire-and-forget — a notification failure never affects the update).
 *
 * V4-P1: server-side validated status transitions. The allowed lifecycle:
 *
 *     pending → confirmed → assigned → in_progress → completed
 *     pending → cancelled | confirmed → cancelled | assigned → cancelled
 *
 * Completed and cancelled bookings are terminal — they can never silently
 * return to an active state. The transition check reads the current status
 * first and the UPDATE is guarded (WHERE status = current), so a concurrent
 * change can never be overwritten.
 *
 * Factory keeps the query injectable for tests (same pattern as the other
 * services).
 */

const { enqueueNotification: defaultEnqueueNotification } = require("./notification.service");
const { requiresQuotation, workflowFor } = require("./booking-workflow.service");

/**
 * Allowed outgoing transitions per status. The backend is the authority —
 * the dashboard merely pre-filters its select with this same map.
 */
const STATUS_TRANSITIONS = {
    pending: ["confirmed", "cancelled"],
    confirmed: ["assigned", "cancelled"],
    assigned: ["in_progress", "cancelled"],
    in_progress: ["completed"],
    completed: [],
    cancelled: [],
};

/** Lifecycle events recorded through the existing V3-P3 notification system. */
const STATUS_NOTIFICATION_TYPE = {
    confirmed: "BOOKING_CONFIRMED",
    assigned: "BOOKING_ASSIGNED",
    in_progress: "BOOKING_IN_PROGRESS",
    completed: "BOOKING_COMPLETED",
    cancelled: "BOOKING_CANCELLED",
};

function httpError(statusCode, code, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

/** Booking columns returned by the admin list/detail endpoints (fixed set). */
const BOOKING_COLUMNS = `
    b.id, b.name, b.phone, b.email, b.service, b.address,
    b.locality, b.city, b.pincode, b.preferred_date, b.preferred_time,
    b.message, b.status, b.confirmed_date, b.confirmed_time, b.admin_notes,
    b.assigned_to, b.service_started_at, b.service_completed_at,
    b.booking_mode, b.org_name, b.org_contact_name, b.org_type,
    b.property_type, b.units_count,
    b.created_at, b.updated_at
`;

/** Same columns, unqualified — for UPDATE ... RETURNING. */
const BOOKING_RETURN_COLUMNS = `
    id, name, phone, email, service, address,
    locality, city, pincode, preferred_date, preferred_time,
    message, status, confirmed_date, confirmed_time, admin_notes,
    assigned_to, service_started_at, service_completed_at,
    booking_mode, org_name, org_contact_name, org_type,
    property_type, units_count,
    created_at, updated_at
`;

/**
 * The pg driver returns DATE columns as JS Dates at LOCAL midnight, which
 * serializes as the previous day in UTC (e.g. IST "2026-09-14" →
 * "2026-09-13T18:30:00.000Z"). The admin API contract for confirmed_date is
 * the same YYYY-MM-DD string the client sends, so normalize it on the way
 * out. TIMESTAMP columns (created_at, service_started_at, ...) are left
 * untouched — they are true instants.
 */
function serializeBookingRow(row) {
    if (!row || typeof row !== "object") return row;
    const out = Object.assign({}, row);
    if (out.confirmed_date instanceof Date) {
        const y = out.confirmed_date.getFullYear();
        const m = String(out.confirmed_date.getMonth() + 1).padStart(2, "0");
        const d = String(out.confirmed_date.getDate()).padStart(2, "0");
        out.confirmed_date = `${y}-${m}-${d}`;
    }
    // Phase G1: the workflow classification travels with every admin row so
    // the dashboard never has to (and never may) decide it client-side.
    out.requires_quotation = requiresQuotation(out);
    out.workflow = workflowFor(out);
    return out;
}

function createAdminBookingService({ query, notifications = defaultEnqueueNotification } = {}) {
    /**
     * List bookings, newest first, with safe pagination + optional status
     * filter. Column list is fixed in code — never client-controlled.
     */
    async function listBookings({ status, limit = 20, offset = 0 } = {}) {
        const params = [];
        const where = status ? "WHERE b.status = $1" : "";
        if (status) params.push(status);
        params.push(limit, offset);

        const sql = `
            SELECT ${BOOKING_COLUMNS}
            FROM bookings b
            ${where}
            ORDER BY b.created_at DESC, b.id DESC
            LIMIT $${params.length - 1} OFFSET $${params.length}
        `;
        const result = await query(sql, params);
        const countSql = `SELECT count(*)::int AS total FROM bookings b ${where}`;
        const countResult = await query(
            countSql,
            status ? [status] : []
        );

        return {
            bookings: result.rows.map(serializeBookingRow),
            total: countResult.rows[0].total,
            limit,
            offset,
        };
    }

    async function getBookingById(id) {
        const result = await query(
            `
            SELECT ${BOOKING_COLUMNS}
            FROM bookings b
            WHERE b.id = $1
            `,
            [id]
        );
        const booking = result.rows[0] ? serializeBookingRow(result.rows[0]) : null;

        // V3-P3: attach the latest payment for admin visibility (protected
        // endpoint only). Never exposes provider credentials — only the
        // payment status + non-secret identifiers.
        if (booking) {
            const payResult = await query(
                `
                SELECT id, provider, provider_order_id, provider_payment_id,
                       amount_paise, currency, status, created_at, updated_at,
                       paid_at
                FROM payments
                WHERE booking_id = $1
                ORDER BY created_at DESC, id DESC
                LIMIT 1
                `,
                [id]
            );
            booking.payment = payResult.rows[0] || null;

            // V4-P1: attach the notification trail for admin visibility
            // (protected endpoint only). Safe fields only — no secrets, no
            // provider payloads.
            const notifResult = await query(
                `
                SELECT id, type, channel, recipient, status, provider,
                       provider_message, attempts, created_at
                FROM notifications
                WHERE booking_id = $1
                ORDER BY created_at DESC, id DESC
                LIMIT 10
                `,
                [id]
            );
            booking.notifications = notifResult.rows || [];

            // V4-P2: attach quotations linked to this booking (safe fields
            // only — totals and status, no internal notes here).
            // V4-PG: has_pay_token lets the dashboard show whether the
            // customer payment link exists WITHOUT exposing the token.
            const quotResult = await query(
                `
                SELECT id, quotation_number, status, issue_date, valid_until,
                       total_paise, currency, created_at,
                       (pay_token IS NOT NULL) AS has_pay_token
                FROM quotations
                WHERE booking_id = $1
                ORDER BY created_at DESC, id DESC
                `,
                [id]
            );
            booking.quotations = quotResult.rows || [];

            // V4-PG: workflow visibility — invoices (via the payment link)
            // and service plans for this booking. Safe fields only.
            const invoiceResult = await query(
                `
                SELECT i.invoice_number, i.status, i.issue_date,
                       i.total_paise, i.currency, i.created_at
                FROM invoices i
                JOIN payments p ON p.id = i.payment_id
                WHERE p.booking_id = $1
                ORDER BY i.created_at DESC, i.id DESC
                `,
                [id]
            );
            booking.invoices = invoiceResult.rows || [];

            const planResult = await query(
                `
                SELECT id, plan_number, status, start_date, end_date,
                       total_services, services_per_year, created_at
                FROM service_plans
                WHERE booking_id = $1
                ORDER BY created_at DESC, id DESC
                `,
                [id]
            );
            booking.service_plans = planResult.rows || [];
        }
        return booking;
    }

    /**
     * Validate a status change against the V4-P1 lifecycle before writing.
     * Returns the current status or null when the booking does not exist.
     */
    async function currentStatusOf(id) {
        const result = await query(
            "SELECT status FROM bookings WHERE id = $1",
            [id]
        );
        const row = result.rows[0];
        return row ? row.status : null;
    }

    /**
     * Update bookings.status with server-side transition validation.
     *
     * Only the status (+ updated_at + service timestamps) can ever change
     * through this path. The UPDATE is guarded with the previously-read
     * status so a concurrent change surfaces as a conflict instead of being
     * silently overwritten.
     */
    async function updateBookingStatus(id, status) {
        const current = await currentStatusOf(id);
        if (current === null) return null;

        const allowed = STATUS_TRANSITIONS[current] || [];
        if (allowed.indexOf(status) === -1) {
            throw httpError(
                409,
                "INVALID_STATUS_TRANSITION",
                `Cannot change status from "${current}" to "${status}".`
            );
        }

        const result = await query(
            `
            UPDATE bookings
            SET status = $2,
                updated_at = now(),
                service_started_at = CASE
                    WHEN $2 = 'in_progress' THEN COALESCE(service_started_at, now())
                    ELSE service_started_at
                END,
                service_completed_at = CASE
                    WHEN $2 = 'completed' THEN now()
                    ELSE service_completed_at
                END
            WHERE id = $1 AND status = $3
            RETURNING id, status, created_at, updated_at,
                      service_started_at, service_completed_at
            `,
            [id, status, current]
        );
        const row = result.rows[0];

        if (!row) {
            // The guarded UPDATE matched nothing: either the booking vanished
            // or its status changed concurrently. Re-read to answer honestly.
            const now = await currentStatusOf(id);
            if (now === null) return null;
            throw httpError(
                409,
                "INVALID_STATUS_TRANSITION",
                "Booking status changed concurrently. Please refresh and try again."
            );
        }

        // V3-P3/V4-P1: enqueue a status notification for real updates only.
        // Fire-and-forget; must never fail the admin request.
        const type = STATUS_NOTIFICATION_TYPE[status];
        if (type) {
            try {
                const emailResult = await query(
                    "SELECT email FROM bookings WHERE id = $1",
                    [id]
                );
                const email = (emailResult.rows[0] && emailResult.rows[0].email) || "";
                notifications({ bookingId: id, type, recipient: email });
            } catch (err) {
                // Notification lookup failure must not roll back the status
                // update — the update is already committed.
                console.error(`[notification] enqueue failed for booking ${id}: ${err.message}`);
            }
        }
        return serializeBookingRow(row);
    }

    /**
     * V4-P1: update admin-only scheduling/notes/assignment fields.
     *
     * The column map is fixed in code — the client can never choose which
     * columns are written. Only the provided fields are set; everything else
     * is untouched. Returns the updated row, or null when not found.
     */
    async function updateBookingDetails(id, fields = {}) {
        const columnMap = {
            confirmedDate: "confirmed_date",
            confirmedTime: "confirmed_time",
            adminNotes: "admin_notes",
            assignedTo: "assigned_to",
        };

        const sets = [];
        const params = [id];
        for (const [key, column] of Object.entries(columnMap)) {
            if (fields[key] !== undefined) {
                sets.push(`${column} = $${params.length + 1}`);
                params.push(fields[key]);
            }
        }
        if (sets.length === 0) {
            // Nothing to write — treat as a no-op success on an existing row.
            const exists = await currentStatusOf(id);
            if (exists === null) return null;
            const result = await query(
                `
                SELECT ${BOOKING_RETURN_COLUMNS}
                FROM bookings b WHERE b.id = $1
                `,
                [id]
            );
            return result.rows[0] ? serializeBookingRow(result.rows[0]) : null;
        }

        const result = await query(
            `
            UPDATE bookings
            SET ${sets.join(", ")}, updated_at = now()
            WHERE id = $1
            RETURNING ${BOOKING_RETURN_COLUMNS}
            `,
            params
        );
        return result.rows[0] ? serializeBookingRow(result.rows[0]) : null;
    }

    return { listBookings, getBookingById, updateBookingStatus, updateBookingDetails, STATUS_TRANSITIONS };
}

module.exports = { createAdminBookingService, STATUS_TRANSITIONS };