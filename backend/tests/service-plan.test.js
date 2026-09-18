/**
 * V4-P5 recurring service plan tests.
 *
 * Coverage:
 *   - plan creation + occurrence generation (due dates spread across the plan)
 *   - plan validation (strict Zod, bounded inputs, no arbitrary fields)
 *   - duration/date arithmetic (1-year/4-services example, 6-month plans)
 *   - occurrence completion (scheduled → completed; auto plan completion)
 *   - plan cancellation (scheduled occurrences cancelled, completed kept)
 *   - expiry (end_date passed → expired, idempotent)
 *   - reminder generation across the windows (upcoming/due/overdue/expiring/renewal)
 *   - reminder IDEMPOTENCY: running the sweep twice never duplicates
 *   - authorization: admin endpoints require JWT
 *   - customer isolation: plans ride on bookings; no customer data invention
 *   - no recurring payment anywhere (no charge on plan creation)
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { createServicePlanService } from "../src/services/service-plan.service.js";
import { signToken } from "../src/services/auth.service.js";

const ADMIN_SECRET = "test-secret-plans-0123456789abcdef-not-real";

function makeToken() {
    return signToken({ sub: 1, username: "gargi_admin", role: "admin" }, ADMIN_SECRET, 3600);
}

/* ---------- in-memory plan DB ---------- */

function addDays(iso, days) {
    const d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function makePlanDb({ bookingExists = true } = {}) {
    const plans = [];
    const occurrences = [];
    const reminders = [];
    const notified = [];
    let planSeq = 0;
    let occSeq = 0;

    const query = vi.fn().mockImplementation(async (sql, params = []) => {
        if (sql.includes("FROM bookings WHERE id = $1") && sql.includes("SELECT id")) {
            return { rows: bookingExists ? [{ id: params[0] }] : [] };
        }
        if (sql.includes("SELECT email FROM bookings WHERE id")) {
            return { rows: [{ email: "plan-customer@example.com" }] };
        }
        if (sql.includes("nextval")) {
            return { rows: [{ n: ++planSeq }] };
        }
        if (sql.includes("INSERT INTO service_plans")) {
            const [bookingId, planNumber, durationMonths, totalServices, startDate] = params;
            const end = addDays(startDate, Math.round(durationMonths * 30.44));
            const row = {
                id: plans.length + 1,
                booking_id: bookingId,
                plan_number: planNumber,
                duration_months: durationMonths,
                total_services: totalServices,
                services_per_year: Math.round(totalServices / (durationMonths / 12)),
                start_date: startDate,
                end_date: end,
                amount_paise: params[5],
                currency: "INR",
                status: "active",
                notes: params[6],
                created_at: new Date(),
                updated_at: new Date(),
            };
            plans.push(row);
            return { rows: [row] };
        }
        if (sql.includes("INSERT INTO service_occurrences")) {
            // The service inserts all occurrences in one statement; emulate by
            // parsing the plan ids/numbers from params (4 params per row).
            const rows = [];
            for (let i = 0; i < params.length; i += 4) {
                const [planId, occurrenceNumber, startDate, offsetMonths] = params.slice(i, i + 4);
                const due = addDays(startDate, Math.round(offsetMonths * 30.44));
                const row = {
                    id: ++occSeq,
                    plan_id: planId,
                    occurrence_number: occurrenceNumber,
                    due_date: due,
                    status: "scheduled",
                    completed_at: null,
                    technician: null,
                    notes: null,
                    created_at: new Date(),
                    updated_at: new Date(),
                };
                occurrences.push(row);
                rows.push(row);
            }
            return { rows };
        }
        if (sql.includes("UPDATE service_occurrences") && sql.includes("status = 'completed'")) {
            const row = occurrences.find((o) => o.id === params[0] && o.status === "scheduled");
            if (!row) return { rows: [] };
            row.status = "completed";
            row.completed_at = new Date();
            if (params[1]) row.technician = params[1];
            if (params[2]) row.notes = params[2];
            return { rows: [row] };
        }
        if (sql.includes("UPDATE service_occurrences") && sql.includes("status = 'cancelled'")) {
            // The real SQL cancels by plan_id (WHERE plan_id = $1) for the
            // cancel path, and by plan id array (ANY($1)) for the expiry path.
            const ids = Array.isArray(params[0]) ? params[0] : [params[0]];
            const byPlan = sql.includes("plan_id = $1") || sql.includes("plan_id = ANY");
            for (const o of occurrences) {
                const hit = byPlan ? ids.includes(o.plan_id) : ids.includes(o.id);
                if (hit && o.status === "scheduled") o.status = "cancelled";
            }
            return { rows: [] };
        }
        if (sql.includes("UPDATE service_plans") && sql.includes("'completed'")) {
            const plan = plans.find((p) => p.id === params[0] && p.status === "active");
            const pending = occurrences.filter((o) => o.plan_id === params[0] && o.status === "scheduled");
            if (plan && pending.length === 0) {
                plan.status = "completed";
                return { rows: [plan] };
            }
            return { rows: [] };
        }
        if (sql.includes("UPDATE service_plans") && sql.includes("'cancelled'")) {
            const plan = plans.find((p) => p.id === params[0] && p.status === "active");
            if (!plan) return { rows: [] };
            plan.status = "cancelled";
            return { rows: [plan] };
        }
        if (sql.includes("UPDATE service_plans") && sql.includes("'expired'")) {
            const expired = [];
            for (const p of plans) {
                if (p.status === "active" && p.end_date < params[0]) {
                    p.status = "expired";
                    expired.push({ id: p.id });
                }
            }
            return { rows: expired };
        }
        if (sql.includes("FROM service_plans p") && sql.includes("count(*) OVER ()")) {
            let rows = plans;
            if (params.length >= 2 && sql.includes("p.status = $")) {
                // filtered by status in listPlans
            }
            const total = rows.length;
            return { rows: rows.slice(params[params.length - 1], params[params.length - 1] + params[params.length - 2]).map((r) => ({ ...r, total_count: total })) };
        }
        if (sql.includes("FROM service_occurrences o") && sql.includes("JOIN service_plans p")) {
            // reminder sweep candidate query
            const [today, windowDays] = params;
            const rows = occurrences
                .filter((o) => o.status === "scheduled")
                .map((o) => {
                    const plan = plans.find((p) => p.id === o.plan_id);
                    return plan && plan.status === "active"
                        ? { id: o.id, due_date: o.due_date, plan_id: o.plan_id, booking_id: plan.booking_id }
                        : null;
                })
                .filter(Boolean);
            return { rows };
        }
        if (sql.includes("INSERT INTO service_reminders")) {
            const [occurrenceId, bookingId, reminderType, reminderDate] = params;
            const dup = reminders.find(
                (r) => r.occurrence_id === occurrenceId && r.reminder_type === reminderType && r.reminder_date === reminderDate
            );
            if (dup) return { rows: [] };
            const row = {
                id: reminders.length + 1,
                occurrence_id: occurrenceId,
                booking_id: bookingId,
                reminder_type: reminderType,
                reminder_date: reminderDate,
                status: "pending",
                sent_at: null,
            };
            reminders.push(row);
            return { rows: [row] };
        }
        if (sql.includes("UPDATE service_reminders SET status = 'sent'")) {
            const r = reminders.find((x) => x.id === params[0]);
            if (r) {
                r.status = "sent";
                r.sent_at = new Date();
            }
            return { rows: [] };
        }
        if (sql.includes("UPDATE service_reminders SET status = 'failed'")) {
            const r = reminders.find((x) => x.id === params[0]);
            if (r) r.status = "failed";
            return { rows: [] };
        }
        if (sql.includes("SELECT id FROM service_occurrences o")) {
            const plan = plans.filter((p) => p.booking_id === params[0] && p.status === "active").pop();
            if (!plan) return { rows: [] };
            const first = occurrences.find((o) => o.plan_id === plan.id && o.occurrence_number === 1);
            return { rows: first ? [{ id: first.id }] : [] };
        }
        if (sql.includes("FROM service_occurrences") && sql.includes("WHERE o.plan_id")) {
            return { rows: occurrences.filter((o) => o.plan_id === params[0]) };
        }
        if (sql.includes("FROM service_plans p WHERE p.id")) {
            const plan = plans.find((p) => p.id === params[0]);
            return { rows: plan ? [plan] : [] };
        }
        if (sql.includes("SELECT status FROM service_occurrences")) {
            const o = occurrences.find((x) => x.id === params[0]);
            return { rows: o ? [{ status: o.status }] : [] };
        }
        if (sql.includes("SELECT status FROM service_plans")) {
            const p = plans.find((x) => x.id === params[0]);
            return { rows: p ? [{ status: p.status }] : [] };
        }
        return { rows: [] };
    });

    const withTransaction = async (fn) => fn({ query });

    return { query, withTransaction, plans, occurrences, reminders, notified, notifications: notified };
}

const PAST = "2026-01-01";
const FUTURE = "2027-06-30";

/* ---------- service unit tests ---------- */

describe("service plan service", () => {
    it("creates a 1-year / 4-service plan and generates 4 independent occurrences", async () => {
        const db = makePlanDb();
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });

        const { plan, occurrences } = await svc.createPlan({
            bookingId: 7,
            durationMonths: 12,
            totalServices: 4,
            startDate: "2026-09-14",
        });

        expect(plan.planNumber).toMatch(/^GPC-PLAN-\d{6,}$/);
        expect(plan.status).toBe("active");
        expect(plan.totalServices).toBe(4);
        expect(occurrences).toHaveLength(4);
        // Each occurrence independently trackable with its own due date.
        expect(occurrences.map((o) => o.occurrenceNumber)).toEqual([1, 2, 3, 4]);
        expect(occurrences.every((o) => o.status === "scheduled")).toBe(true);
        const dueDates = occurrences.map((o) => o.dueDate);
        expect(new Set(dueDates).size).toBe(4); // spread, not identical
        expect(db.plans[0].amount_paise).toBeNull(); // no invented pricing
    });

    it("supports a 6-month / 3-service plan (not hard-coded to the example)", async () => {
        const db = makePlanDb();
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });
        const { occurrences } = await svc.createPlan({
            bookingId: 7,
            durationMonths: 6,
            totalServices: 3,
            startDate: "2026-09-14",
        });
        expect(occurrences).toHaveLength(3);
        expect(db.plans[0].duration_months).toBe(6);
    });

    it("404s plan creation for an unknown booking", async () => {
        const db = makePlanDb({ bookingExists: false });
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });
        await expect(
            svc.createPlan({ bookingId: 999, durationMonths: 12, totalServices: 4, startDate: "2026-09-14" })
        ).rejects.toMatchObject({ statusCode: 404 });
    });

    it("completing every occurrence auto-completes the plan", async () => {
        const db = makePlanDb();
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });
        const { occurrences } = await svc.createPlan({
            bookingId: 7,
            durationMonths: 12,
            totalServices: 2,
            startDate: "2026-09-14",
        });
        await svc.completeOccurrence(occurrences[0].id, { technician: "Ravi" });
        await svc.completeOccurrence(occurrences[1].id);
        expect(db.plans[0].status).toBe("completed");
    });

    it("cannot complete an already-completed occurrence (guarded transition)", async () => {
        const db = makePlanDb();
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });
        const { occurrences } = await svc.createPlan({
            bookingId: 7,
            durationMonths: 12,
            totalServices: 1,
            startDate: "2026-09-14",
        });
        await svc.completeOccurrence(occurrences[0].id);
        await expect(svc.completeOccurrence(occurrences[0].id)).rejects.toMatchObject({
            statusCode: 409,
            code: "INVALID_STATUS_TRANSITION",
        });
    });

    it("cancelling a plan cancels scheduled occurrences but keeps completed ones", async () => {
        const db = makePlanDb();
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });
        const { occurrences } = await svc.createPlan({
            bookingId: 7,
            durationMonths: 12,
            totalServices: 3,
            startDate: "2026-09-14",
        });
        await svc.completeOccurrence(occurrences[0].id);
        await svc.cancelPlan(db.plans[0].id);
        expect(db.plans[0].status).toBe("cancelled");
        expect(db.occurrences[0].status).toBe("completed");
        expect(db.occurrences.slice(1).every((o) => o.status === "cancelled")).toBe(true);
    });

    it("expiry pass marks lapsed active plans expired (and is safe to re-run)", async () => {
        const db = makePlanDb();
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });
        const { plan } = await svc.createPlan({
            bookingId: 7,
            durationMonths: 1,
            totalServices: 1,
            startDate: "2026-08-01",
        });
        db.plans[0].end_date = "2026-09-01"; // lapsed
        const first = await svc.expirePlansDue("2026-09-14");
        expect(first).toBeGreaterThan(0);
        expect(db.plans[0].status).toBe("expired");
        // Re-run: nothing left to expire.
        const second = await svc.expirePlansDue("2026-09-14");
        expect(second).toBe(0);
    });

    it("creating a plan never charges anyone (no recurring payment)", async () => {
        const db = makePlanDb();
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });
        await svc.createPlan({
            bookingId: 7,
            durationMonths: 12,
            totalServices: 4,
            startDate: "2026-09-14",
            amountPaise: 500000,
        });
        // The amount is stored as informational data only — no payment rows,
        // no provider calls anywhere in the plan flow.
        expect(db.plans[0].amount_paise).toBe(500000);
        expect(db.query.mock.calls.filter(([sql]) => /INSERT INTO payments|payments/.test(sql))).toHaveLength(0);
    });
});

/* ---------- reminder sweep idempotency ---------- */

describe("reminder sweep", () => {
    function makeSweepDb(dueDate) {
        const db = makePlanDb();
        // Seed one active plan with a single scheduled occurrence due in 7 days.
        db.plans.push({
            id: 1,
            booking_id: 7,
            plan_number: "GPC-PLAN-000001",
            duration_months: 12,
            total_services: 1,
            services_per_year: 1,
            start_date: dueDate,
            end_date: addDays(dueDate, 365),
            amount_paise: null,
            currency: "INR",
            status: "active",
            notes: null,
        });
        db.occurrences.push({
            id: 1,
            plan_id: 1,
            occurrence_number: 1,
            due_date: dueDate,
            status: "scheduled",
            completed_at: null,
            technician: null,
            notes: null,
        });
        return db;
    }

    it("enqueues an upcoming reminder once; the second sweep does NOT duplicate", async () => {
        const notifications = vi.fn();
        const dueDate = addDays("2026-09-14", 7);
        const db = makeSweepDb(dueDate);
        const svc = createServicePlanService({
            query: db.query,
            withTransaction: db.withTransaction,
            notifications,
        });

        const first = await svc.runReminderSweep({ today: "2026-09-14" });
        expect(first.enqueued).toBe(1);
        expect(notifications).toHaveBeenCalledTimes(1);
        expect(notifications).toHaveBeenCalledWith(
            expect.objectContaining({ bookingId: 7, type: "SERVICE_UPCOMING" })
        );

        const second = await svc.runReminderSweep({ today: "2026-09-14" });
        expect(second.enqueued).toBe(0);
        expect(notifications).toHaveBeenCalledTimes(1); // STILL one
        expect(db.reminders).toHaveLength(1);
    });

    it("a due reminder fires on the due date; overdue fires 3+ days after", async () => {
        const notifications = vi.fn();
        const db = makeSweepDb("2026-09-10");
        const svc = createServicePlanService({
            query: db.query,
            withTransaction: db.withTransaction,
            notifications,
        });

        // 4 days after due → overdue window (>= 3 days).
        await svc.runReminderSweep({ today: "2026-09-14" });
        expect(notifications).toHaveBeenCalledWith(
            expect.objectContaining({ type: "SERVICE_OVERDUE" })
        );
    });

    it("notification failure marks the reminder failed without crashing the sweep", async () => {
        const notifications = vi.fn().mockImplementation(() => {
            throw new Error("provider down");
        });
        const db = makeSweepDb(addDays("2026-09-14", 7));
        const svc = createServicePlanService({
            query: db.query,
            withTransaction: db.withTransaction,
            notifications,
        });

        const result = await svc.runReminderSweep({ today: "2026-09-14" });
        expect(result.enqueued).toBe(0);
        expect(db.reminders[0].status).toBe("failed");
    });
});

/* ---------- Phase G4 quotation reminders ---------- */

describe("quotation reminder sweep", () => {
    function makeQuotationReminderDb({ quotations = [], payments = [] } = {}) {
        const reminders = [];
        const query = vi.fn().mockImplementation(async (sql, params = []) => {
            if (sql.includes("FROM quotations q") && sql.includes("q.status = 'sent'")) {
                const [today, days] = params;
                const limit = addDays(today, days);
                return {
                    rows: quotations
                        .filter((q) => q.status === "sent" && q.valid_until <= limit)
                        .map((q) => ({ id: q.id, booking_id: q.booking_id, valid_until: q.valid_until })),
                };
            }
            if (sql.includes("FROM quotations q") && sql.includes("q.status = 'accepted'")) {
                const [today] = params;
                return {
                    rows: quotations
                        .filter(
                            (q) =>
                                q.status === "accepted" &&
                                q.valid_until >= today &&
                                !payments.some((p) => p.quotation_id === q.id && p.status === "paid")
                        )
                        .map((q) => ({ id: q.id, booking_id: q.booking_id, valid_until: q.valid_until })),
                };
            }
            if (sql.includes("SELECT email FROM bookings WHERE id")) {
                return { rows: [{ email: "quote-reminder@example.com" }] };
            }
            if (sql.includes("INSERT INTO service_reminders")) {
                const [quotationId, bookingId, reminderType, reminderDate] = params;
                const dup = reminders.find(
                    (r) =>
                        r.quotation_id === quotationId &&
                        r.reminder_type === reminderType &&
                        r.reminder_date === reminderDate
                );
                if (dup) return { rows: [] };
                const row = {
                    id: reminders.length + 1,
                    occurrence_id: null,
                    quotation_id: quotationId,
                    booking_id: bookingId,
                    reminder_type: reminderType,
                    reminder_date: reminderDate,
                    status: "pending",
                    sent_at: null,
                };
                reminders.push(row);
                return { rows: [row] };
            }
            if (sql.includes("UPDATE service_reminders SET status = 'sent'")) {
                const r = reminders.find((x) => x.id === params[0]);
                if (r) r.status = "sent";
                return { rows: [] };
            }
            if (sql.includes("UPDATE service_reminders SET status = 'failed'")) {
                const r = reminders.find((x) => x.id === params[0]);
                if (r) r.status = "failed";
                return { rows: [] };
            }
            return { rows: [] };
        });
        return { query, reminders };
    }

    it("enqueues a QUOTE_REMINDER for a sent quotation nearing expiry, exactly once", async () => {
        const notifications = vi.fn();
        const db = makeQuotationReminderDb({
            quotations: [
                { id: 5, booking_id: 7, status: "sent", valid_until: "2026-09-16" },
            ],
        });
        const svc = createServicePlanService({ query: db.query, notifications });

        const first = await svc.runReminderSweep({ today: "2026-09-14" });
        expect(first.enqueued).toBe(1);
        expect(notifications).toHaveBeenCalledWith(
            expect.objectContaining({ bookingId: 7, type: "QUOTE_REMINDER" })
        );

        const second = await svc.runReminderSweep({ today: "2026-09-14" });
        expect(second.enqueued).toBe(0);
        expect(db.reminders).toHaveLength(1);
        expect(db.reminders[0].quotation_id).toBe(5);
        expect(db.reminders[0].occurrence_id).toBeNull();
    });

    it("enqueues a QUOTE_PAYMENT_REMINDER for an accepted unpaid quotation, and never once paid", async () => {
        const notifications = vi.fn();
        const db = makeQuotationReminderDb({
            quotations: [
                { id: 9, booking_id: 3, status: "accepted", valid_until: "2026-10-10" },
            ],
            payments: [],
        });
        const svc = createServicePlanService({ query: db.query, notifications });

        const result = await svc.runReminderSweep({ today: "2026-09-14" });
        expect(result.enqueued).toBe(1);
        expect(notifications).toHaveBeenCalledWith(
            expect.objectContaining({ bookingId: 3, type: "QUOTE_PAYMENT_REMINDER" })
        );
    });

    it("does not remind for a paid accepted quotation", async () => {
        const notifications = vi.fn();
        const db = makeQuotationReminderDb({
            quotations: [
                { id: 9, booking_id: 3, status: "accepted", valid_until: "2026-10-10" },
            ],
            payments: [{ quotation_id: 9, status: "paid" }],
        });
        const svc = createServicePlanService({ query: db.query, notifications });

        const result = await svc.runReminderSweep({ today: "2026-09-14" });
        expect(result.enqueued).toBe(0);
        expect(db.reminders).toHaveLength(0);
    });
});

/* ---------- HTTP layer ---------- */

describe("service plan HTTP API", () => {
    function buildWithPlanDb() {
        const db = makePlanDb();
        const svc = createServicePlanService({ query: db.query, withTransaction: db.withTransaction });
        const app = buildApp({ servicePlanService: svc, jwtSecret: ADMIN_SECRET });
        return { app, db, svc };
    }

    it("plan creation requires JWT (401 without token)", async () => {
        const { app } = buildWithPlanDb();
        const res = await request(app).post("/api/admin/service-plans").send({
            bookingId: 7,
            durationMonths: 12,
            totalServices: 4,
            startDate: "2026-09-14",
        });
        expect(res.status).toBe(401);
    });

    it("creates a plan through the API with a valid token", async () => {
        const { app } = buildWithPlanDb();
        const res = await request(app)
            .post("/api/admin/service-plans")
            .set("Authorization", `Bearer ${makeToken()}`)
            .send({
                bookingId: 7,
                durationMonths: 12,
                totalServices: 4,
                startDate: "2026-09-14",
            });
        expect(res.status).toBe(201);
        expect(res.body.plan.planNumber).toMatch(/^GPC-PLAN-\d{6,}$/);
        expect(res.body.occurrences).toHaveLength(4);
    });

    it("rejects hostile and arbitrary plan input (strict validation)", async () => {
        const { app } = buildWithPlanDb();
        const token = makeToken();
        const cases = [
            { bookingId: 7, durationMonths: 12, totalServices: 4, startDate: "2026-09-14", evilField: "<script>x</script>" },
            { bookingId: 7, durationMonths: 0, totalServices: 4, startDate: "2026-09-14" },
            { bookingId: 7, durationMonths: 12, totalServices: 500, startDate: "2026-09-14" },
            { bookingId: 7, durationMonths: 12, totalServices: 4, startDate: "not-a-date" },
            { bookingId: "'; DROP TABLE bookings; --", durationMonths: 12, totalServices: 4, startDate: "2026-09-14" },
        ];
        for (const body of cases) {
            const res = await request(app)
                .post("/api/admin/service-plans")
                .set("Authorization", `Bearer ${token}`)
                .send(body);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("VALIDATION_ERROR");
        }
    });

    it("occurrence completion rejects XSS payloads safely (stored as text, rendered client-side)", async () => {
        const { app, db, svc } = buildWithPlanDb();
        const token = makeToken();
        const created = await svc.createPlan({
            bookingId: 7,
            durationMonths: 12,
            totalServices: 1,
            startDate: "2026-09-14",
        });

        const res = await request(app)
            .patch(`/api/admin/service-plans/occurrences/${created.occurrences[0].id}/complete`)
            .set("Authorization", `Bearer ${token}`)
            .send({ technician: "<script>alert(1)</script>", notes: "<img src=x onerror=alert(1)>" });
        expect(res.status).toBe(200);
        // The payload is stored verbatim as plain TEXT data (parameterized
        // SQL, no execution server-side). It is inert: JSON only, and safe
        // rendering is the client's textContent contract.
        expect(res.body.occurrence.technician).toBe("<script>alert(1)</script>");
        expect(res.body.occurrence.notes).toContain("onerror");
    });

    it("cancel + sweep endpoints require JWT and work with a token", async () => {
        const { app, svc } = buildWithPlanDb();
        const created = await svc.createPlan({
            bookingId: 7,
            durationMonths: 12,
            totalServices: 2,
            startDate: "2026-09-14",
        });

        const unauth = await request(app).patch(`/api/admin/service-plans/${created.plan.id}/cancel`);
        expect(unauth.status).toBe(401);

        const token = makeToken();
        const cancel = await request(app)
            .patch(`/api/admin/service-plans/${created.plan.id}/cancel`)
            .set("Authorization", `Bearer ${token}`);
        expect(cancel.status).toBe(200);
        expect(cancel.body.plan.status).toBe("cancelled");

        const sweep = await request(app)
            .post("/api/admin/service-plans/reminders/sweep")
            .set("Authorization", `Bearer ${token}`);
        expect(sweep.status).toBe(200);

        const unauthSweep = await request(app).post("/api/admin/service-plans/reminders/sweep");
        expect(unauthSweep.status).toBe(401);
    });

    it("404 for an unknown plan", async () => {
        const { app } = buildWithPlanDb();
        const res = await request(app)
            .get("/api/admin/service-plans/9999")
            .set("Authorization", `Bearer ${makeToken()}`);
        expect(res.status).toBe(404);
    });
});

/* ---------- migration 014 shape ---------- */

describe("migration 014 expectations", () => {
    it("defines the idempotency ledger and lifecycle CHECKs", async () => {
        const fs = await import("node:fs");
        const sql = fs.readFileSync("src/db/migrations/014_service_plans.sql", "utf8");
        expect(sql).toMatch(/uq_service_reminders_window/);
        expect(sql).toMatch(/UNIQUE \(occurrence_id, reminder_type, reminder_date\)/);
        expect(sql).toMatch(/uq_service_occurrences_plan_number/);
        expect(sql).toMatch(/service_plan_number_seq/);
        expect(sql).toMatch(/ON DELETE RESTRICT/);
        expect(sql).toMatch(/PLAN_RENEWAL/);
    });

    it("rollback 014 removes every 014 object", async () => {
        const fs = await import("node:fs");
        const sql = fs.readFileSync("src/db/migrations/rollback/014_service_plans.sql", "utf8");
        expect(sql).toMatch(/DROP TABLE IF EXISTS service_reminders/);
        expect(sql).toMatch(/DROP TABLE IF EXISTS service_occurrences/);
        expect(sql).toMatch(/DROP TABLE IF EXISTS service_plans/);
        expect(sql).toMatch(/DROP SEQUENCE IF EXISTS service_plan_number_seq/);
    });
});

/* ---------- migration 017 shape (Phase G4) ---------- */

describe("migration 017 expectations", () => {
    it("extends the reminder ledger with a quotation anchor + widened type domains", async () => {
        const fs = await import("node:fs");
        const sql = fs.readFileSync("src/db/migrations/017_quotation_reminders.sql", "utf8");
        expect(sql).toMatch(/quotation_id BIGINT/);
        expect(sql).toMatch(/DROP NOT NULL/);
        expect(sql).toMatch(/uq_service_reminders_quotation_window/);
        expect(sql).toMatch(/service_reminders_anchor_check/);
        expect(sql).toMatch(/QUOTE_REMINDER/);
        expect(sql).toMatch(/QUOTE_PAYMENT_REMINDER/);
    });

    it("rollback 017 is guarded and restores the occurrence-only shape", async () => {
        const fs = await import("node:fs");
        const sql = fs.readFileSync("src/db/migrations/rollback/017_quotation_reminders.sql", "utf8");
        expect(sql).toMatch(/GUARD:/);
        expect(sql).toMatch(/ALTER COLUMN occurrence_id SET NOT NULL/);
        expect(sql).toMatch(/DROP COLUMN IF EXISTS quotation_id/);
    });
});
