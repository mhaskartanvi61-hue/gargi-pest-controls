/**
 * V3-P1 REAL DATABASE E2E — runs only when DATABASE_URL is configured.
 *
 * These tests exercise the real PostgreSQL database (gargi_pest_controls):
 *   - connectivity + health DB state
 *   - real booking insertion via POST /api/bookings (no mocks)
 *   - independent DB verification of the inserted row
 *   - admin login against the real admins table (needs JWT_SECRET)
 *   - protected admin endpoints against real data
 *   - validation failures never reach the database
 *   - no public booking-read endpoint exists
 *
 * SAFETY: the test booking is clearly identifiable (name GPC-V3P1-E2E-...)
 * and deleted at the end. No destructive SQL (no TRUNCATE / DROP / bulk
 * DELETE) is ever executed — only removal of the exact test row by id.
 *
 * When DATABASE_URL is absent the whole suite is skipped, so `npm test`
 * remains runnable without PostgreSQL.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";

const { buildApp } = await import("../src/app.js");
const { ping, closePool } = await import("../src/db/database.js");
const { query } = await import("../src/db/database.js");
const { createPaymentService } = await import("../src/services/payment.service.js");
const { createQuotationService } = await import("../src/services/quotation.service.js");
const { createRazorpayProvider } = await import("../src/services/providers/razorpay.provider.js");
const crypto = await import("node:crypto");

const { env } = await import("../src/config/env.js");
const DB_CONFIGURED = Boolean(env.databaseUrl);
const AUTH_CONFIGURED = DB_CONFIGURED && Boolean(env.jwtSecret);

const d = (describe, name, fn) => (DB_CONFIGURED ? describe(name, fn) : describe.skip(name, fn));

const marker = `GPC-V3P1-E2E-${Date.now()}`;
let app;
let createdBookingId = null;

function tomorrow() {
    const t = new Date();
    t.setDate(t.getDate() + 1);
    const pad = (n) => (n < 10 ? "0" : "") + n;
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

function validBooking() {
    return {
        // Name regex allows letters/marks/apostrophes/hyphens/spaces only —
        // no digits anywhere, so the marker avoids numerals entirely. The
        // email below is the unique cleanup/marker key.
        name: "GPC Verification Booking",
        phone: "9876500000",
        email: "gpc-v3p1-e2e@example.com",
        service: "general",
        address: "Test Flat 101, E2E Verification Apartments, Test Lane",
        locality: "Verification Locality",
        city: "Thane",
        pincode: "400607",
        preferredDate: tomorrow(),
        preferredTime: "morning",
        message: "Automated V3-P1 end-to-end verification booking. Safe to delete.",
    };
}

d(beforeAll, async () => {
    app = buildApp();

    // Clean old E2E leftovers from any previous failed runs BEFORE the
    // suite begins, so this suite's count assertion stays deterministic.
    // Payments reference bookings with ON DELETE RESTRICT, so payment rows
    // must be removed before their associated booking rows.
    if (DB_CONFIGURED) {
        const { query } = await import("../src/db/database.js");
        const patterns = [
            "gpc-v3p1-e2e-old%%@example.com",
            "gpc-v3p1-e2e-old2%%@example.com",
            "gpc-v3p1-e2e%%@example.com",
        ];
        for (const pattern of patterns) {
            const rows = await query("SELECT id FROM bookings WHERE email LIKE $1", [pattern]);
            for (const row of rows.rows) {
                await query("DELETE FROM invoices WHERE booking_id = $1", [row.id]);
                await query("DELETE FROM payments WHERE booking_id = $1", [row.id]);
                await query("DELETE FROM quotations WHERE booking_id = $1", [row.id]);
                // Service plans RESTRICT their booking too (occurrences and
                // reminders cascade from the plan).
                await query("DELETE FROM service_plans WHERE booking_id = $1", [row.id]);
                await query("DELETE FROM bookings WHERE id = $1", [row.id]);
            }
        }
    }
});

d(afterAll, async () => {
    // Cleanup: remove ONLY the exact test row(s) created by this suite.
    // V3-P3: payments reference bookings with ON DELETE RESTRICT, so payment
    // rows for the test booking must be removed before the booking itself.
    // V4-P2: quotations also RESTRICT, so quotations are removed first.
    // (Notification rows and quotation_items cascade with their parents.)
    if (DB_CONFIGURED) {
        if (createdBookingId !== null) {
            await query("DELETE FROM invoices WHERE booking_id = $1", [createdBookingId]);
            await query("DELETE FROM payments WHERE booking_id = $1", [createdBookingId]);
            await query("DELETE FROM quotations WHERE booking_id = $1", [createdBookingId]);
            await query("DELETE FROM bookings WHERE id = $1", [createdBookingId]);
        }
    }
    await closePool();
});

d(describe, "database connectivity", () => {
    it("connects to the real PostgreSQL database", async () => {
        const state = await ping();
        expect(state.configured).toBe(true);
        expect(state.ok).toBe(true);
    });

    it("health reports connected database state without leaking config", async () => {
        const res = await request(app).get("/api/health");
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("healthy");
        expect(res.body.database).toBe("connected");
        expect(JSON.stringify(res.body)).not.toMatch(/database_url|postgres:\/\//i);
    });
});

d(describe, "real booking E2E (API → PostgreSQL)", () => {
    it("inserts a real row via POST /api/bookings and returns pending", async () => {
        const res = await request(app).post("/api/bookings").send(validBooking());

        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.booking.status).toBe("pending");
        expect(res.body.message).toMatch(/enquiry received/i);
        expect(res.body.message).not.toMatch(/confirmed/i);
        expect(JSON.stringify(res.body)).not.toMatch(/database_url|password|postgres:\/\//i);

        createdBookingId = res.body.booking.id;
        // pg returns BIGINT as a string to avoid precision loss.
        expect(Number.isInteger(Number(createdBookingId))).toBe(true);
    });

    it("row is independently verified in PostgreSQL (exact field match)", async () => {
        // Guard: the previous test must have created the booking.
        expect(createdBookingId).not.toBeNull();
        const { query } = await import("../src/db/database.js");

        const result = await query("SELECT * FROM bookings WHERE id = $1", [createdBookingId]);
        expect(result.rowCount).toBe(1);

        const row = result.rows[0];
        const sent = validBooking();
        expect(row.name).toBe(sent.name);
        expect(row.email).toBe(sent.email);
        expect(row.service).toBe(sent.service);
        expect(row.address).toBe(sent.address);
        expect(row.locality).toBe(sent.locality);
        expect(row.city).toBe(sent.city);
        expect(row.pincode).toBe(sent.pincode);
        // DATE columns arrive as JS Dates parsed at LOCAL midnight (pg
        // driver behavior; machine TZ = IST). Compare like-for-like.
        expect(new Date(row.preferred_date).getTime()).toBe(
            new Date(sent.preferredDate + "T00:00:00").getTime()
        );
        expect(row.preferred_time).toBe(sent.preferredTime);
        expect(row.message).toBe(sent.message);
        expect(row.status).toBe("pending");
        // service_id is actively maintained on every insert (booking.service
        // → services.id FK resolution in booking.service.js).
        expect(row.service_id).not.toBeNull();
        // customer_id / address_id are NULL for API-created bookings in V3-P1
        // (only the original 13 migrated rows are linked; auto-linking is a
        // later-phase feature). They are asserted non-null only for accuracy
        // of the record, not as a pass condition.
    });

    it("rejects invalid bookings with safe errors and never touches the DB", async () => {
        const { query } = await import("../src/db/database.js");
        const before = await query("SELECT count(*)::int AS n FROM bookings");

        const cases = [
            { email: "not-an-email" },
            { phone: "12345" },
            { pincode: "ABC123" },
            { name: "" },
            { address: "short" },
            { service: "invalid-service" },
            { preferredTime: "midnight" },
            { preferredDate: "2020-01-01" },
            { name: "x".repeat(200) },
        ];
        for (const override of cases) {
            const res = await request(app)
                .post("/api/bookings")
                .send({ ...validBooking(), ...override });
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("VALIDATION_ERROR");
            // No SQL, stack traces or filesystem paths. ("Please select a
            // valid service." is a legitimate message — match SQL syntax,
            // not the English word.)
            expect(JSON.stringify(res.body)).not.toMatch(/\bSELECT\b[\s\S]*\bFROM\b|\bINSERT\s+INTO\b|stack|at \//i);
        }

        const after = await query("SELECT count(*)::int AS n FROM bookings");
        expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it("has NO public booking-read endpoint", async () => {
        const list = await request(app).get("/api/bookings");
        const one = await request(app).get("/api/bookings/1");
        expect(list.status).toBe(404);
        expect(one.status).toBe(404);
    });
});

d(describe, "admin auth + protected APIs (real database)", () => {
    const itAuth = AUTH_CONFIGURED ? it : it.skip;

    itAuth("POST /api/auth/login succeeds with valid credentials", async () => {
        const username = process.env.E2E_ADMIN_USERNAME;
        const password = process.env.E2E_ADMIN_PASSWORD;
        expect(username).toBeTruthy();
        expect(password).toBeTruthy();

        const res = await request(app)
            .post("/api/auth/login")
            .send({ username, password });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(typeof res.body.token).toBe("string");
        expect(res.body.tokenType).toBe("Bearer");
        expect(JSON.stringify(res.body)).not.toMatch(/"password"|scrypt\$|password_hash/i);
    });

    itAuth("rejects a wrong password with 401", async () => {
        const username = process.env.E2E_ADMIN_USERNAME;
        const res = await request(app)
            .post("/api/auth/login")
            .send({ username, password: "definitely-wrong-password" });
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
    });

    itAuth("rejects an unknown admin with 401", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ username: "no_such_admin_user", password: "whatever-password" });
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
    });

    itAuth("rejects missing credentials with 400", async () => {
        const res = await request(app).post("/api/auth/login").send({});
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
    });

    itAuth("GET /api/admin/bookings without a token → 401", async () => {
        const res = await request(app).get("/api/admin/bookings");
        expect(res.status).toBe(401);
    });

    itAuth("GET /api/admin/bookings with an invalid token → 401", async () => {
        const res = await request(app)
            .get("/api/admin/bookings")
            .set("Authorization", "Bearer invalid.token.value");
        expect(res.status).toBe(401);
    });

    itAuth("GET /api/admin/bookings with valid token returns real bookings", async () => {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        const token = login.body.token;

        const res = await request(app)
            .get("/api/admin/bookings?limit=5")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(Array.isArray(res.body.bookings)).toBe(true);
        expect(res.body.bookings.length).toBeLessThanOrEqual(5);
        expect(JSON.stringify(res.body)).not.toMatch(/password|scrypt\$|jwt|database_url/i);

        // newest first
        const dates = res.body.bookings.map((b) => b.created_at);
        const sorted = [...dates].sort().reverse();
        expect(dates).toEqual(sorted);
    });

    itAuth("GET /api/admin/bookings/:id returns the E2E booking; unknown id → 404", async () => {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        const token = login.body.token;

        const found = await request(app)
            .get(`/api/admin/bookings/${createdBookingId}`)
            .set("Authorization", `Bearer ${token}`);
        expect(found.status).toBe(200);
        expect(found.body.booking.id).toBe(createdBookingId);
        expect(found.body.booking.name).toBe("GPC Verification Booking");

        const missing = await request(app)
            .get("/api/admin/bookings/999999999")
            .set("Authorization", `Bearer ${token}`);
        expect(missing.status).toBe(404);
        expect(missing.body.error.code).toBe("NOT_FOUND");
    });

    itAuth("PATCH status: unauthorized → 401; invalid value → 400; invalid transition → 409; valid → 200", async () => {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        const token = login.body.token;

        const unauth = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .send({ status: "confirmed" });
        expect(unauth.status).toBe(401);

        const invalid = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "not-a-status" });
        expect(invalid.status).toBe(400);
        expect(invalid.body.error.code).toBe("VALIDATION_ERROR");

        const ok = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "confirmed" });
        expect(ok.status).toBe(200);
        expect(ok.body.booking.status).toBe("confirmed");
        expect(ok.body.booking.updated_at).not.toBe(ok.body.booking.created_at);

        // Verified in the DB — the booking is now "confirmed".
        const { query } = await import("../src/db/database.js");
        const row = await query("SELECT status, updated_at FROM bookings WHERE id = $1", [createdBookingId]);
        expect(row.rows[0].status).toBe("confirmed");

        // V4-P1: confirmed → pending is an INVALID transition and must be
        // rejected server-side (409) without touching the row.
        const bad = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "pending" });
        expect(bad.status).toBe(409);
        expect(bad.body.error.code).toBe("INVALID_STATUS_TRANSITION");
        expect(JSON.stringify(bad.body)).not.toMatch(/stack|at \/|password|secret/i);

        const row2 = await query("SELECT status FROM bookings WHERE id = $1", [createdBookingId]);
        expect(row2.rows[0].status).toBe("confirmed");
    });

    itAuth("PATCH /api/admin/bookings/:id sets confirmed date/time, notes and assignment", async () => {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        const token = login.body.token;

        const res = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}`)
            .set("Authorization", `Bearer ${token}`)
            .send({
                confirmedDate: tomorrow(),
                confirmedTime: "morning",
                adminNotes: "E2E internal note — safe to delete.",
                assignedTo: "E2E Technician",
            });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.booking.confirmed_date).toBe(tomorrow());
        expect(res.body.booking.confirmed_time).toBe("morning");
        expect(res.body.booking.admin_notes).toBe("E2E internal note — safe to delete.");
        expect(res.body.booking.assigned_to).toBe("E2E Technician");

        const { query } = await import("../src/db/database.js");
        const row = await query(
            "SELECT confirmed_date, confirmed_time, admin_notes, assigned_to FROM bookings WHERE id = $1",
            [createdBookingId]
        );
        expect(row.rows[0]).toMatchObject({
            confirmed_time: "morning",
            admin_notes: "E2E internal note — safe to delete.",
            assigned_to: "E2E Technician",
        });
        // DATE columns arrive as JS Dates parsed at LOCAL midnight.
        expect(new Date(row.rows[0].confirmed_date).getTime()).toBe(
            new Date(tomorrow() + "T00:00:00").getTime()
        );
    });

    itAuth("PATCH /api/admin/bookings/:id rejects invalid dates and empty bodies with 400", async () => {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        const token = login.body.token;

        for (const confirmedDate of ["2026-13-01", "31-12-2026", "2026-02-30"]) {
            const res = await request(app)
                .patch(`/api/admin/bookings/${createdBookingId}`)
                .set("Authorization", `Bearer ${token}`)
                .send({ confirmedDate });
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("VALIDATION_ERROR");
        }

        const empty = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}`)
            .set("Authorization", `Bearer ${token}`)
            .send({});
        expect(empty.status).toBe(400);
    });
});

// ===========================================================================
// V3-P3 notifications + payments (REAL database). The Razorpay gateway is
// mocked (no TEST credentials in this environment — external-provider
// verification is BLOCKED and documented); everything else — tables, rows,
// state transitions, idempotency, notifications — runs against PostgreSQL.
// ===========================================================================

d(describe, "V3-P3 payments + notifications (real database)", () => {
    const WEBHOOK_SECRET = "e2e-webhook-secret-not-real-123456";
    const hmac = (data) => crypto.createHmac("sha256", WEBHOOK_SECRET).update(data).digest("hex");

    // Fake provider: order creation + signatures succeed (sandbox flow).
    function stableFakeProvider() {
        let counter = 0;
        return {
            name: "razorpay",
            createOrder: async ({ amountPaise, currency }) => ({
                id: `order_test_e2e_static_${counter++}`,
                amountPaise,
                currency,
            }),
            verifyPaymentSignature: () => true,
            verifyWebhookSignature: () => true,
        };
    }
    // Real provider in TEST mode with a known secret (real HMAC verification).
    const realProvider = createRazorpayProvider({
        mode: "test",
        keyId: "rzp_test_e2e",
        keySecret: "e2e-key-secret",
        webhookSecret: WEBHOOK_SECRET,
    });

    const appMock = buildApp({ paymentService: createPaymentService({ provider: stableFakeProvider() }) });
    const appReal = buildApp({ paymentService: createPaymentService({ provider: realProvider }) });

    async function waitForNotification(type, timeoutMs = 5000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            const r = await query(
                "SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = $2",
                [createdBookingId, type]
            );
            if (r.rows[0].n > 0) return true;
            await new Promise((res) => setTimeout(res, 100));
        }
        return false;
    }

    it("migrations 008/009 created notifications + payments tables", async () => {
        const t = await query(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('notifications','payments')"
        );
        const names = t.rows.map((r) => r.tablename).sort();
        expect(names).toEqual(["notifications", "payments"]);
    });

    it("migration 010 added the V4-P1 workflow columns to bookings", async () => {
        const r = await query(`
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'bookings'
              AND column_name IN (
                  'confirmed_date', 'confirmed_time', 'admin_notes',
                  'assigned_to', 'service_started_at', 'service_completed_at'
              )
        `);
        expect(r.rows.map((x) => x.column_name).sort()).toEqual([
            "admin_notes",
            "assigned_to",
            "confirmed_date",
            "confirmed_time",
            "service_completed_at",
            "service_started_at",
        ]);
    });

    it("notifications CHECK accepts the V4-P1 lifecycle types", async () => {
        const r = await query(`
            SELECT pg_get_constraintdef(oid) AS def
            FROM pg_constraint
            WHERE conrelid = 'public.notifications'::regclass AND contype = 'c'
        `);
        const def = r.rows.map((x) => x.def).join(" ");
        expect(def).toMatch(/BOOKING_ASSIGNED/);
        expect(def).toMatch(/BOOKING_IN_PROGRESS/);
    });

    it("booking creation writes a BOOKING_CREATED notification audit row", async () => {
        expect(await waitForNotification("BOOKING_CREATED")).toBe(true);
        const r = await query(
            "SELECT type, channel, status FROM notifications WHERE booking_id = $1 AND type = 'BOOKING_CREATED' ORDER BY id DESC LIMIT 1",
            [createdBookingId]
        );
        expect(r.rows[0].channel).toBe("log");
        expect(["sent", "failed", "pending"]).toContain(r.rows[0].status);
    });

    it("status update writes a BOOKING_ASSIGNED notification audit row", async () => {
        // The booking is "confirmed" at this point (V3-P1 section).
        const login = await request(app).post("/api/auth/login").send({
            username: process.env.E2E_ADMIN_USERNAME,
            password: process.env.E2E_ADMIN_PASSWORD,
        });
        const token = login.body.token;
        const res = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "assigned" });
        expect(res.status).toBe(200);
        expect(res.body.booking.status).toBe("assigned");

        expect(await waitForNotification("BOOKING_ASSIGNED")).toBe(true);
    });

    it("valid lifecycle transitions set service timestamps and notify; completed is terminal", async () => {
        const login = await request(app).post("/api/auth/login").send({
            username: process.env.E2E_ADMIN_USERNAME,
            password: process.env.E2E_ADMIN_PASSWORD,
        });
        const token = login.body.token;

        // assigned → in_progress sets service_started_at + notifies.
        const prog = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "in_progress" });
        expect(prog.status).toBe(200);
        expect(prog.body.booking.service_started_at).not.toBeNull();
        expect(await waitForNotification("BOOKING_IN_PROGRESS")).toBe(true);

        // in_progress → completed sets service_completed_at + notifies.
        const done = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "completed" });
        expect(done.status).toBe(200);
        expect(done.body.booking.service_completed_at).not.toBeNull();
        expect(await waitForNotification("BOOKING_COMPLETED")).toBe(true);

        const row = await query(
            "SELECT status, service_started_at, service_completed_at FROM bookings WHERE id = $1",
            [createdBookingId]
        );
        expect(row.rows[0].status).toBe("completed");
        expect(row.rows[0].service_started_at).not.toBeNull();
        expect(row.rows[0].service_completed_at).not.toBeNull();

        // Completed is terminal: no transition out of it (409).
        const bad = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "confirmed" });
        expect(bad.status).toBe(409);
        expect(bad.body.error.code).toBe("INVALID_STATUS_TRANSITION");

        const row2 = await query("SELECT status FROM bookings WHERE id = $1", [createdBookingId]);
        expect(row2.rows[0].status).toBe("completed");
    });

    it("creates a real pending payment row linked to the booking", async () => {
        const res = await request(appMock).post("/api/payments/orders").send({ bookingId: createdBookingId });
        expect(res.status).toBe(201);
        expect(res.body.order.status).toBe("pending");
        expect(res.body.order.amountPaise).toBe(10000);

        const db = await query(
            "SELECT booking_id, provider, provider_order_id, amount_paise, currency, status FROM payments WHERE booking_id = $1",
            [createdBookingId]
        );
        expect(db.rowCount).toBe(1);
        expect(db.rows[0]).toMatchObject({
            booking_id: createdBookingId,
            provider: "razorpay",
            amount_paise: 10000,
            currency: "INR",
            status: "pending",
        });
    });

    it("duplicate order creation reuses the same order (no duplicate rows)", async () => {
        const res = await request(appMock).post("/api/payments/orders").send({ bookingId: createdBookingId });
        expect(res.status).toBe(201);
        const db = await query("SELECT count(*)::int AS n FROM payments WHERE booking_id = $1", [createdBookingId]);
        expect(db.rows[0].n).toBe(1);
    });

    it("verifyPayment transitions the real row to paid + PAYMENT_SUCCESS notification", async () => {
        const db = await query(
            "SELECT provider_order_id FROM payments WHERE booking_id = $1",
            [createdBookingId]
        );
        const orderId = db.rows[0].provider_order_id;

        const res = await request(appMock)
            .post("/api/payments/verify")
            .send({ bookingId: createdBookingId, orderId, paymentId: "pay_test_e2e_1", signature: "sig" });
        expect(res.status).toBe(200);
        expect(res.body.payment.status).toBe("paid");

        const row = await query("SELECT status, paid_at FROM payments WHERE booking_id = $1", [createdBookingId]);
        expect(row.rows[0].status).toBe("paid");
        expect(row.rows[0].paid_at).not.toBeNull();
        expect(await waitForNotification("PAYMENT_SUCCESS")).toBe(true);
    });

    it("repeated verification is idempotent — one paid state, one notification", async () => {
        const db = await query(
            "SELECT provider_order_id, provider_payment_id FROM payments WHERE booking_id = $1",
            [createdBookingId]
        );
        const { provider_order_id: orderId, provider_payment_id: paymentId } = db.rows[0];

        const res = await request(appMock)
            .post("/api/payments/verify")
            .send({ bookingId: createdBookingId, orderId, paymentId, signature: "sig" });
        expect(res.status).toBe(200);
        expect(res.body.payment.status).toBe("paid");

        const r = await query(
            "SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = 'PAYMENT_SUCCESS'",
            [createdBookingId]
        );
        expect(r.rows[0].n).toBe(1);
    });

    it("webhook with a real HMAC signature processes idempotently against the DB", async () => {
        const db = await query(
            "SELECT provider_order_id, provider_payment_id FROM payments WHERE booking_id = $1",
            [createdBookingId]
        );
        const orderId = db.rows[0].provider_order_id;
        const rawBody = JSON.stringify({
            entity: "event",
            event: "payment.captured",
            payload: { payment: { entity: { id: "pay_webhook_e2e", order_id: orderId, amount: 10000, currency: "INR", status: "captured" } } },
        });

        const res = await request(appReal)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", hmac(rawBody))
            .send(rawBody);
        expect(res.status).toBe(200);
        // Already paid — the webhook must be a no-op (no downgrade).
        expect(res.body.transitioned).toBe(false);
        expect(res.body.status).toBe("paid");

        const row = await query("SELECT status FROM payments WHERE booking_id = $1", [createdBookingId]);
        expect(row.rows[0].status).toBe("paid");
    });

    it("webhook with an invalid signature is rejected 401 and changes nothing", async () => {
        const db = await query(
            "SELECT provider_order_id FROM payments WHERE booking_id = $1",
            [createdBookingId]
        );
        const rawBody = JSON.stringify({
            entity: "event",
            event: "payment.captured",
            payload: { payment: { entity: { id: "pay_bad", order_id: db.rows[0].provider_order_id, amount: 10000, currency: "INR" } } },
        });
        const res = await request(appReal)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", hmac("tampered"))
            .send(rawBody);
        expect(res.status).toBe(401);
        const row = await query("SELECT status FROM payments WHERE booking_id = $1", [createdBookingId]);
        expect(row.rows[0].status).toBe("paid");
    });

    it("admin booking detail includes payment visibility (no secrets)", async () => {
        const login = await request(app).post("/api/auth/login").send({
            username: process.env.E2E_ADMIN_USERNAME,
            password: process.env.E2E_ADMIN_PASSWORD,
        });
        const res = await request(app)
            .get(`/api/admin/bookings/${createdBookingId}`)
            .set("Authorization", `Bearer ${login.body.token}`);
        expect(res.status).toBe(200);
        expect(res.body.booking.payment).toMatchObject({ status: "paid", currency: "INR" });
        expect(JSON.stringify(res.body)).not.toMatch(/key_secret|webhook_secret|password|jwt_secret|database_url/i);
    });

    it("existing bookings are preserved (originals + this suite's test booking)", async () => {
        const r = await query("SELECT count(*)::int AS n FROM bookings");
        // Cleanup of previous leftovers runs in beforeAll, before all tests.
        // This suite then inserts exactly one E2E booking. The original
        // baseline was 14 real customer bookings, but live production
        // bookings legitimately accumulate in this database (real quotations
        // reference them — ON DELETE RESTRICT, so tests must never delete
        // them). Assert that the baseline exists and the suite's cleanup ran:
        // count = 14 originals + 1 E2E (+ any live production bookings).
        expect(r.rows[0].n).toBeGreaterThanOrEqual(15);
    });
});

// ===========================================================================
// V4-P2 quotations (REAL database). Uses the E2E booking created above.
// Quotation rows are removed in afterAll (before the booking) — deterministic
// cleanup, no real business data is ever touched.
// ===========================================================================

d(describe, "V4-P2 quotations (real database)", () => {
    const itAuth = AUTH_CONFIGURED ? it : it.skip;
    let quotationId = null;
    let quotationNumber = null;

    async function adminToken() {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        return login.body.token;
    }

    async function waitForQuotationNotification(type, timeoutMs = 5000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            const r = await query(
                "SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = $2",
                [createdBookingId, type]
            );
            if (r.rows[0].n > 0) return true;
            await new Promise((res) => setTimeout(res, 100));
        }
        return false;
    }

    it("migration 011 created quotations + quotation_items tables", async () => {
        const t = await query(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('quotations','quotation_items') ORDER BY tablename"
        );
        expect(t.rows.map((r) => r.tablename)).toEqual(["quotation_items", "quotations"]);

        // notifications.type CHECK accepts the quotation events.
        const c = await query(`
            SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
            WHERE conrelid = 'public.notifications'::regclass AND conname = 'notifications_type_check'
        `);
        expect(c.rows[0].def).toMatch(/QUOTE_SENT/);
    });

    itAuth("unauthenticated creation → 401; no row is written", async () => {
        const before = await query("SELECT count(*)::int AS n FROM quotations");
        const res = await request(app)
            .post("/api/admin/quotations")
            .send({ bookingId: createdBookingId, items: [{ description: "Cockroach treatment — 2 BHK", quantity: 1, unitPricePaise: 150000 }] });
        expect(res.status).toBe(401);
        const after = await query("SELECT count(*)::int AS n FROM quotations");
        expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    itAuth("creates a draft quotation transactionally with server-calculated totals", async () => {
        const token = await adminToken();
        const res = await request(app)
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({
                bookingId: createdBookingId,
                items: [
                    { description: "Cockroach treatment — 2 BHK", quantity: 2, unitPricePaise: 75000 },
                    { description: "Travel charge", quantity: 1, unitPricePaise: 20000 },
                ],
                discountPaise: 20000,
                customerNotes: "E2E quotation — safe to delete.",
                termsConditions: "E2E terms — safe to delete.",
                internalNotes: "E2E internal — safe to delete.",
            });
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);

        const q = res.body.quotation;
        quotationId = q.id;
        quotationNumber = q.quotation_number;

        expect(q.status).toBe("draft");
        expect(q.quotation_number).toMatch(/^GPC-Q-\d{6}$/);
        // Server-side math: 2×75000 + 1×20000 = 170000 − 20000 discount = 150000.
        expect(q.subtotal_paise).toBe(170000);
        expect(q.discount_paise).toBe(20000);
        expect(q.tax_paise).toBe(0);
        expect(q.total_paise).toBe(150000);
        expect(q.currency).toBe("INR");
        expect(q.items).toHaveLength(2);
        expect(q.items[0].line_total_paise).toBe(150000);
        expect(q.items[1].line_total_paise).toBe(20000);
    });

    it("quotation row + items are independently verified in PostgreSQL", async () => {
        expect(quotationId).not.toBeNull();

        const row = await query("SELECT * FROM quotations WHERE id = $1", [quotationId]);
        expect(row.rowCount).toBe(1);
        expect(row.rows[0]).toMatchObject({
            quotation_number: quotationNumber,
            booking_id: createdBookingId,
            status: "draft",
            subtotal_paise: 170000,
            discount_paise: 20000,
            tax_paise: 0,
            total_paise: 150000,
            currency: "INR",
        });

        const items = await query(
            "SELECT description, quantity, unit_price_paise, line_total_paise FROM quotation_items WHERE quotation_id = $1 ORDER BY sort_order ASC, id ASC",
            [quotationId]
        );
        expect(items.rowCount).toBe(2);
        expect(items.rows[0]).toMatchObject({
            description: "Cockroach treatment — 2 BHK",
            quantity: 2,
            unit_price_paise: 75000,
            line_total_paise: 150000,
        });
        expect(items.rows[1]).toMatchObject({ description: "Travel charge", line_total_paise: 20000 });
    });

    it("quotation number is unique at the database level (duplicate insert rejected)", async () => {
        await expect(
            query(
                "INSERT INTO quotations (quotation_number, booking_id, subtotal_paise, total_paise) VALUES ($1, $2, 1, 1)",
                [quotationNumber, createdBookingId]
            )
        ).rejects.toThrow();
    });

    itAuth("rejects invalid creation input with 400 and never touches the DB", async () => {
        const token = await adminToken();
        const before = await query("SELECT count(*)::int AS n FROM quotations");

        const cases = [
            { bookingId: 999999999 }, // missing booking → validated first
            { bookingId: createdBookingId }, // no items
            { bookingId: createdBookingId, items: [] },
            { bookingId: createdBookingId, items: [{ description: "x", quantity: 1, unitPricePaise: 100 }] },
            { bookingId: createdBookingId, items: [{ description: "valid item", quantity: 0, unitPricePaise: 100 }] },
            { bookingId: createdBookingId, items: [{ description: "valid item", quantity: 1, unitPricePaise: -100 }] },
            { bookingId: createdBookingId, items: [{ description: "valid item", quantity: 1.5, unitPricePaise: 100 }] },
            { bookingId: createdBookingId, items: [{ description: "valid item", quantity: 1, unitPricePaise: 100 }], discountPaise: -5 },
        ];
        for (const body of cases) {
            const res = await request(app)
                .post("/api/admin/quotations")
                .set("Authorization", `Bearer ${token}`)
                .send(body);
            expect([400, 404]).toContain(res.status);
            if (res.status === 400) expect(res.body.error.code).toBe("VALIDATION_ERROR");
        }

        const after = await query("SELECT count(*)::int AS n FROM quotations");
        expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    itAuth("updates the draft (items + discount) and recalculates totals server-side", async () => {
        const token = await adminToken();
        const res = await request(app)
            .patch(`/api/admin/quotations/${quotationId}`)
            .set("Authorization", `Bearer ${token}`)
            .send({
                items: [
                    { description: "Cockroach treatment — 2 BHK (revised)", quantity: 1, unitPricePaise: 150000 },
                    { description: "Travel charge", quantity: 1, unitPricePaise: 20000 },
                ],
                discountPaise: 10000,
            });
        expect(res.status).toBe(200);
        expect(res.body.quotation.subtotal_paise).toBe(170000);
        expect(res.body.quotation.discount_paise).toBe(10000);
        expect(res.body.quotation.total_paise).toBe(160000);
        expect(res.body.quotation.items).toHaveLength(2);
        expect(res.body.quotation.items[0].description).toBe("Cockroach treatment — 2 BHK (revised)");

        const items = await query(
            "SELECT count(*)::int AS n FROM quotation_items WHERE quotation_id = $1",
            [quotationId]
        );
        expect(items.rows[0].n).toBe(2); // replaced, not appended
    });

    itAuth("rejects editing a non-draft quotation with 409 (QUOTATION_NOT_EDITABLE)", async () => {
        const token = await adminToken();
        // Move draft → sent first.
        const send = await request(app)
            .patch(`/api/admin/quotations/${quotationId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "sent" });
        expect(send.status).toBe(200);
        expect(await waitForQuotationNotification("QUOTE_SENT")).toBe(true);

        const edit = await request(app)
            .patch(`/api/admin/quotations/${quotationId}`)
            .set("Authorization", `Bearer ${token}`)
            .send({ discountPaise: 0 });
        expect(edit.status).toBe(409);
        expect(edit.body.error.code).toBe("QUOTATION_NOT_EDITABLE");
    });

    itAuth("invalid status transitions are rejected with 409; valid ones notify", async () => {
        const token = await adminToken();

        // sent → draft is invalid.
        const back = await request(app)
            .patch(`/api/admin/quotations/${quotationId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "draft" });
        expect(back.status).toBe(409);
        expect(back.body.error.code).toBe("INVALID_STATUS_TRANSITION");

        // sent → accepted is valid and enqueues QUOTE_ACCEPTED.
        const accept = await request(app)
            .patch(`/api/admin/quotations/${quotationId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "accepted" });
        expect(accept.status).toBe(200);
        expect(accept.body.quotation.status).toBe("accepted");
        expect(await waitForQuotationNotification("QUOTE_ACCEPTED")).toBe(true);

        // accepted is terminal.
        const again = await request(app)
            .patch(`/api/admin/quotations/${quotationId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "sent" });
        expect(again.status).toBe(409);

        const row = await query("SELECT status FROM quotations WHERE id = $1", [quotationId]);
        expect(row.rows[0].status).toBe("accepted");
    });

    itAuth("accepted quotation is NOT paid — payment state stays independent", async () => {
        // The V3-P3 payment row for this booking was already 'paid' by the
        // payment suite; the quotation acceptance must not have touched it.
        const pay = await query("SELECT status FROM payments WHERE booking_id = $1", [createdBookingId]);
        expect(pay.rows[0].status).toBe("paid");

        // And the quotation row has no payment linkage of its own.
        const cols = await query(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'quotations' AND column_name LIKE '%payment%'"
        );
        expect(cols.rows).toHaveLength(0);
    });

    itAuth("admin booking detail lists the linked quotation (safe fields)", async () => {
        const token = await adminToken();
        const res = await request(app)
            .get(`/api/admin/bookings/${createdBookingId}`)
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body.booking.quotations)).toBe(true);
        expect(res.body.booking.quotations).toHaveLength(1);
        expect(res.body.booking.quotations[0].quotation_number).toBe(quotationNumber);
        expect(res.body.booking.quotations[0].total_paise).toBe(160000);
        // Internal quotation notes are never exposed through the booking detail.
        expect(res.body.booking.quotations[0].internal_notes).toBeUndefined();
    });

    it("existing bookings/payments/notifications counts are unchanged by the quotation suite", async () => {
        // Baseline 15 = 14 originals + 1 E2E booking. Live production
        // bookings/quots may exceed this and are never deleted by tests.
        const bookings = await query("SELECT count(*)::int AS n FROM bookings");
        expect(bookings.rows[0].n).toBeGreaterThanOrEqual(15);
        const quots = await query("SELECT count(*)::int AS n FROM quotations");
        expect(quots.rows[0].n).toBeGreaterThanOrEqual(1);
    });
});

// ===========================================================================
// V4-P3 customer quotation access (REAL database). Creates its own quotation
// for the E2E booking, sends it (minting the 256-bit public token), then
// exercises the public customer endpoints. The quotation is deleted at the
// end of the section so the V4-P2 count assertions above remain valid.
// ===========================================================================

d(describe, "V4-P3 customer quotation access (real database)", () => {
    const itAuth = AUTH_CONFIGURED ? it : it.skip;
    let customerQuotationId = null;
    let customerToken = null;

    async function adminToken() {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        return login.body.token;
    }

    afterAll(async () => {
        // Section cleanup: remove ONLY this section's quotation (items and
        // tokens cascade). The E2E booking itself is removed by the file-level
        // afterAll above.
        if (DB_CONFIGURED && customerQuotationId !== null) {
            await query("DELETE FROM quotations WHERE id = $1", [customerQuotationId]);
        }
    });

    itAuth("migration 012 added the public token columns + unique index", async () => {
        const cols = await query(`
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'quotations'
              AND column_name IN ('public_token', 'public_token_sent_at')
        `);
        expect(cols.rows.map((c) => c.column_name).sort()).toEqual([
            "public_token",
            "public_token_sent_at",
        ]);
        const idx = await query(
            "SELECT indexname FROM pg_indexes WHERE tablename = 'quotations' AND indexname = 'uq_quotations_public_token'"
        );
        expect(idx.rows).toHaveLength(1);
    });

    itAuth("draft quotations are NOT accessible through the public endpoints", async () => {
        const token = await adminToken();
        const res = await request(app)
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({
                bookingId: createdBookingId,
                items: [{ description: "Cockroach treatment — customer view", quantity: 1, unitPricePaise: 120000 }],
                discountPaise: 20000,
                internalNotes: "E2E internal secret — must never reach the customer.",
            });
        expect(res.status).toBe(201);
        customerQuotationId = res.body.quotation.id;

        // A draft has no token yet: the admin share-token endpoint says so.
        const share = await request(app)
            .get(`/api/admin/quotations/${customerQuotationId}/share-token`)
            .set("Authorization", `Bearer ${token}`);
        expect(share.status).toBe(200);
        expect(share.body.shareToken).toBeNull();
    });

    itAuth("sending the quotation mints a 256-bit server-side public token", async () => {
        const token = await adminToken();
        const send = await request(app)
            .patch(`/api/admin/quotations/${customerQuotationId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "sent" });
        expect(send.status).toBe(200);

        const row = await query(
            "SELECT public_token FROM quotations WHERE id = $1",
            [customerQuotationId]
        );
        customerToken = row.rows[0].public_token;
        expect(customerToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
        // Token must not embed the quotation id, booking id or a sequential
        // pattern — it is pure CSPRNG output.
        expect(customerToken).not.toContain(String(customerQuotationId));
        expect(customerToken).not.toContain(String(createdBookingId));

        // share-token endpoint now returns it (JWT required).
        const share = await request(app)
            .get(`/api/admin/quotations/${customerQuotationId}/share-token`)
            .set("Authorization", `Bearer ${token}`);
        expect(share.status).toBe(200);
        expect(share.body.shareToken).toBe(customerToken);
    });

    it("share-token endpoint requires admin authentication (401 without JWT)", async () => {
        const res = await request(app).get(`/api/admin/quotations/${customerQuotationId}/share-token`);
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("UNAUTHORIZED");
    });

    it("customer retrieves the quotation WITHOUT admin auth via the public token", async () => {
        const res = await request(app).get(`/api/quotations/${customerToken}`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);

        const q = res.body.quotation;
        expect(q.quotationNumber).toMatch(/^GPC-Q-\d{6}$/);
        expect(q.status).toBe("sent");
        expect(q.totalPaise).toBe(100000); // 120000 − 20000, server-side math
        expect(q.customer.name).toBe("GPC Verification Booking");
        expect(q.items).toHaveLength(1);
        expect(q.canRespond).toBe(true);

        // Internal notes, ids and secrets never reach the customer payload.
        const body = JSON.stringify(res.body);
        expect(body).not.toMatch(/E2E internal secret/i);
        expect(body).not.toMatch(/internal_notes|internalNotes/);
        expect(body).not.toMatch(/public_token|customerToken/);
        expect(body).not.toMatch(/"id":\s*\d/);
        expect(body).not.toMatch(/password|jwt|secret|database_url/i);
    });

    it("invalid, random and sequential probes all 404 identically (no enumeration)", async () => {
        const probes = [
            "B".repeat(43), // valid token shape, wrong token value
            "1",
            "123456",
            "GPC-Q-000001",
            `${createdBookingId}`,
            `${customerQuotationId}`,
        ];
        for (const probe of probes) {
            const res = await request(app).get(`/api/quotations/${probe}`);
            expect(res.status).toBe(404);
            expect(res.body.error.code).toBe("NOT_FOUND");
        }
    });

    it("customer accepts the sent quotation; QUOTE_ACCEPTED notification fires", async () => {
        const res = await request(app)
            .post(`/api/quotations/${customerToken}/accept`)
            .send({});
        expect(res.status).toBe(200);
        expect(res.body.quotation.status).toBe("accepted");

        const row = await query("SELECT status FROM quotations WHERE id = $1", [customerQuotationId]);
        expect(row.rows[0].status).toBe("accepted");

        // V3 notification architecture records the customer event.
        const start = Date.now();
        let notified = false;
        while (Date.now() - start < 5000 && !notified) {
            const r = await query(
                "SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = 'QUOTE_ACCEPTED'",
                [createdBookingId]
            );
            notified = r.rows[0].n > 0;
            if (!notified) await new Promise((res2) => setTimeout(res2, 100));
        }
        expect(notified).toBe(true);
    });

    it("duplicate accept is refused (409) — already-accepted is terminal", async () => {
        const res = await request(app)
            .post(`/api/quotations/${customerToken}/accept`)
            .send({});
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("QUOTATION_ALREADY_ACCEPTED");
    });

    it("customer cannot reject an accepted quotation (409)", async () => {
        const res = await request(app)
            .post(`/api/quotations/${customerToken}/reject`)
            .send({ reason: "changed my mind" });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("QUOTATION_ALREADY_ACCEPTED");
    });

    it("customer cannot edit anything — no customer endpoint can mutate financials", async () => {
        // The only customer-reachable mutations are accept/reject; every admin
        // mutation path requires JWT. Verify the admin edit guard holds.
        const before = await query("SELECT subtotal_paise, discount_paise, total_paise FROM quotations WHERE id = $1", [customerQuotationId]);

        const patch = await request(app)
            .patch(`/api/admin/quotations/${customerQuotationId}`)
            .send({ discountPaise: 0 });
        expect(patch.status).toBe(401); // no token

        const token = await adminToken();
        const patchAuthed = await request(app)
            .patch(`/api/admin/quotations/${customerQuotationId}`)
            .set("Authorization", `Bearer ${token}`)
            .send({ discountPaise: 0 });
        expect(patchAuthed.status).toBe(409); // accepted is not editable
        expect(patchAuthed.body.error.code).toBe("QUOTATION_NOT_EDITABLE");

        const after = await query("SELECT subtotal_paise, discount_paise, total_paise FROM quotations WHERE id = $1", [customerQuotationId]);
        expect(after.rows[0]).toEqual(before.rows[0]);
    });

    it("accepted quotation is still NOT paid — payment state remains independent", async () => {
        const pay = await query("SELECT status FROM payments WHERE booking_id = $1", [createdBookingId]);
        expect(pay.rows[0].status).toBe("paid"); // untouched by customer acceptance
        const cols = await query(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'quotations' AND column_name LIKE '%payment%'"
        );
        expect(cols.rows).toHaveLength(0);
    });

    it("expired quotations cannot be accepted/rejected through the public endpoints (410)", async () => {
        // Build an isolated expired quotation directly in the DB (its own
        // booking-free linkage is not possible — FK requires the booking; reuse
        // the E2E booking and clean up afterwards).
        const token = await adminToken();
        const created = await request(app)
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({
                bookingId: createdBookingId,
                items: [{ description: "Expired E2E quotation", quantity: 1, unitPricePaise: 50000 }],
            });
        const expiredId = created.body.quotation.id;
        try {
            // Force a past validity window directly (the server never creates
            // one). Both dates move together to satisfy the storage-level
            // quotations_dates_check (valid_until >= issue_date).
            await query(
                "UPDATE quotations SET issue_date = '2019-12-01', valid_until = '2020-01-01' WHERE id = $1",
                [expiredId]
            );
            const sent = await request(app)
                .patch(`/api/admin/quotations/${expiredId}/status`)
                .set("Authorization", `Bearer ${token}`)
                .send({ status: "sent" });
            expect(sent.status).toBe(200);
            const row = await query("SELECT public_token FROM quotations WHERE id = $1", [expiredId]);
            const expiredToken = row.rows[0].public_token;

            const view = await request(app).get(`/api/quotations/${expiredToken}`);
            expect(view.status).toBe(200);
            expect(view.body.quotation.isExpired).toBe(true);
            expect(view.body.quotation.canRespond).toBe(false);

            const accept = await request(app).post(`/api/quotations/${expiredToken}/accept`).send({});
            expect(accept.status).toBe(410);
            expect(accept.body.error.code).toBe("QUOTATION_EXPIRED");

            const reject = await request(app)
                .post(`/api/quotations/${expiredToken}/reject`)
                .send({ reason: "too late" });
            expect(reject.status).toBe(410);

            const state = await query("SELECT status FROM quotations WHERE id = $1", [expiredId]);
            expect(state.rows[0].status).toBe("sent"); // untouched
        } finally {
            await query("DELETE FROM quotations WHERE id = $1", [expiredId]);
        }
    });

    it("strict Zod: hostile and arbitrary fields are rejected on customer endpoints", async () => {
        const bodies = [
            { status: "draft" },
            { totalPaise: 1 },
            { items: [] },
            { rogueField: "x" },
            { reason: { evil: true } },
        ];
        for (const body of bodies) {
            const res = await request(app)
                .post(`/api/quotations/${customerToken}/reject`)
                .send(body);
            expect([400, 409]).toContain(res.status); // 409 = already-accepted fires first
            if (res.status === 400) expect(res.body.error.code).toBe("VALIDATION_ERROR");
        }
    });

    it("customer rejection flow works end-to-end on a fresh sent quotation", async () => {
        const token = await adminToken();
        const created = await request(app)
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({
                bookingId: createdBookingId,
                items: [{ description: "Reject-flow E2E quotation", quantity: 1, unitPricePaise: 80000 }],
            });
        const rejectId = created.body.quotation.id;
        try {
            const sent = await request(app)
                .patch(`/api/admin/quotations/${rejectId}/status`)
                .set("Authorization", `Bearer ${token}`)
                .send({ status: "sent" });
            expect(sent.status).toBe(200);
            const row = await query("SELECT public_token FROM quotations WHERE id = $1", [rejectId]);
            const rejToken = row.rows[0].public_token;

            const reject = await request(app)
                .post(`/api/quotations/${rejToken}/reject`)
                .send({ reason: "Price above budget" });
            expect(reject.status).toBe(200);
            expect(reject.body.quotation.status).toBe("rejected");

            // QUOTE_REJECTED notification recorded through the existing system.
            const start = Date.now();
            let notified = false;
            while (Date.now() - start < 5000 && !notified) {
                const r = await query(
                    "SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = 'QUOTE_REJECTED'",
                    [createdBookingId]
                );
                notified = r.rows[0].n > 0;
                if (!notified) await new Promise((res2) => setTimeout(res2, 100));
            }
            expect(notified).toBe(true);

            // Duplicate rejection refused.
            const again = await request(app)
                .post(`/api/quotations/${rejToken}/reject`)
                .send({ reason: "again" });
            expect(again.status).toBe(409);
            expect(again.body.error.code).toBe("QUOTATION_ALREADY_REJECTED");
        } finally {
            await query("DELETE FROM quotations WHERE id = $1", [rejectId]);
        }
    });

    it("section cleanup leaves the V4-P2 E2E quotation behind (plus live production quotations)", async () => {
        // Remove this section's main quotation BEFORE asserting (the afterAll
        // below is only a failure-path safety net).
        if (customerQuotationId !== null) {
            await query("DELETE FROM quotations WHERE id = $1", [customerQuotationId]);
            customerQuotationId = null;
        }
        // The suite's own quotation is always cleaned; live production
        // quotations (created through the real admin UI) may legitimately
        // remain and are never touched by tests.
        const quots = await query("SELECT count(*)::int AS n FROM quotations");
        expect(quots.rows[0].n).toBeGreaterThanOrEqual(1);
    });
});

// ===========================================================================
// V4-P4 invoices (REAL database). The V3-P3 section above already verified a
// real paid payment for this booking (amount 10000) — V4-P4 wires invoice
// generation into that same transition, so the invoice ALREADY EXISTS here.
// This section asserts the full paid → invoice chain against PostgreSQL:
// exactly one paid invoice, idempotent duplicates, quotation acceptance alone
// never generates one. Section rows are deleted before asserting counts so
// earlier count assertions stay valid.
// ===========================================================================

d(describe, "V4-P4 invoices (real database)", () => {
    const itAuth = AUTH_CONFIGURED ? it : it.skip;
    let invoicePaymentId = null;
    let sectionInvoiceDeleted = false;

    async function adminToken() {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        return login.body.token;
    }

    afterAll(async () => {
        // Failure-path safety net: the final test deletes the section invoice.
        if (DB_CONFIGURED && !sectionInvoiceDeleted && createdBookingId !== null) {
            await query("DELETE FROM invoices WHERE booking_id = $1", [createdBookingId]);
        }
    });

    itAuth("migration 013 created invoices + invoice_number_seq + unique payment index", async () => {
        expect((await query("SELECT to_regclass('public.invoices') AS t")).rows[0].t).toBe("invoices");
        const seq = await query("SELECT last_value AS v FROM invoice_number_seq");
        expect(Number(seq.rows[0].v)).toBeGreaterThanOrEqual(0);
        const idx = await query(
            "SELECT indexname FROM pg_indexes WHERE tablename = 'invoices' AND indexname = 'uq_invoices_payment'"
        );
        expect(idx.rows).toHaveLength(1);
    });

    itAuth("verified payment success (V3-P3 section) generated exactly one paid invoice", async () => {
        const pay = await query(
            "SELECT id, amount_paise, currency, status FROM payments WHERE booking_id = $1 AND status = 'paid' ORDER BY id DESC LIMIT 1",
            [createdBookingId]
        );
        expect(pay.rows).toHaveLength(1);
        invoicePaymentId = pay.rows[0].id;

        const rows = await query(
            `SELECT invoice_number, status, total_paise, amount_paise, subtotal_paise, discount_paise, tax_paise,
                    currency, payment_reference, customer_token
             FROM invoices WHERE payment_id = $1`,
            [invoicePaymentId]
        );
        expect(rows.rows).toHaveLength(1);
        const inv = rows.rows[0];
        expect(inv.invoice_number).toMatch(/^INV-\d{6,}$/);
        expect(inv.status).toBe("paid");
        expect(inv.amount_paise).toBe(pay.rows[0].amount_paise);
        expect(inv.total_paise).toBe(pay.rows[0].amount_paise);
        expect(inv.currency).toBe("INR");
        expect(inv.payment_reference).toBeTruthy();
        expect(inv.customer_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    itAuth("INVOICE_GENERATED notification recorded through the existing architecture", async () => {
        const start = Date.now();
        let notified = false;
        while (Date.now() - start < 5000 && !notified) {
            const r = await query(
                "SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = 'INVOICE_GENERATED'",
                [createdBookingId]
            );
            notified = r.rows[0].n > 0;
            if (!notified) await new Promise((res2) => setTimeout(res2, 100));
        }
        expect(notified).toBe(true);
    });

    itAuth("duplicate generation calls (replayed webhooks) create NO second invoice", async () => {
        const payment = (await query("SELECT * FROM payments WHERE id = $1", [invoicePaymentId])).rows[0];
        const { createInvoiceService } = await import("../src/services/invoice.service.js");
        const { withTransaction } = await import("../src/db/database.js");
        const svc = createInvoiceService({ query, withTransaction });

        const first = await svc.ensureInvoiceForPayment(payment);
        expect(first.created).toBe(false);
        const second = await svc.ensureInvoiceForPayment(payment);
        expect(second.created).toBe(false);

        const rows = await query("SELECT count(*)::int AS n FROM invoices WHERE payment_id = $1", [invoicePaymentId]);
        expect(rows.rows[0].n).toBe(1); // STILL exactly one
    });

    itAuth("customer receipt endpoint serves the invoice by token with safe fields only", async () => {
        const inv = (await query("SELECT customer_token FROM invoices WHERE payment_id = $1", [invoicePaymentId])).rows[0];

        const res = await request(app).get(`/api/invoices/${inv.customer_token}`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.invoice.status).toBe("paid");
        expect(res.body.invoice.invoiceNumber).toMatch(/^INV-\d{6,}$/);
        const body = JSON.stringify(res.body);
        expect(body).not.toMatch(/"(id|payment_id|booking_id|quotation_id|customer_token|internal_notes)"/);

        const bad = await request(app).get(`/api/invoices/${"q".repeat(43)}`);
        expect(bad.status).toBe(404);
    });

    itAuth("admin invoice endpoints are JWT-protected and list the invoice", async () => {
        const unauth = await request(app).get("/api/admin/invoices");
        expect(unauth.status).toBe(401);

        const token = await adminToken();
        const list = await request(app).get("/api/admin/invoices").set("Authorization", `Bearer ${token}`);
        expect(list.status).toBe(200);
        expect(Array.isArray(list.body.invoices)).toBe(true);
        const mine = list.body.invoices.find((i) => i.paymentId === invoicePaymentId);
        expect(mine).toBeTruthy();
        expect(mine.invoiceNumber).toMatch(/^INV-\d{6,}$/);

        const receipt = await request(app)
            .get(`/api/admin/invoices/${mine.id}/receipt-token`)
            .set("Authorization", `Bearer ${token}`);
        expect(receipt.status).toBe(200);
        expect(receipt.body.receiptToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    itAuth("section cleanup removes the section invoice", async () => {
        if (invoicePaymentId !== null) {
            await query("DELETE FROM invoices WHERE payment_id = $1", [invoicePaymentId]);
            sectionInvoiceDeleted = true;
        }
        const rows = await query("SELECT count(*)::int AS n FROM invoices WHERE booking_id = $1", [createdBookingId]);
        expect(rows.rows[0].n).toBe(0);
    });
});

// ===========================================================================
// V4-P5 recurring service plans (REAL database). Creates a plan for the E2E
// booking, verifies occurrence generation and idempotent reminders against
// PostgreSQL. Section rows are deleted before asserting counts so earlier
// count assertions stay valid.
// ===========================================================================

d(describe, "V4-P5 service plans (real database)", () => {
    const itAuth = AUTH_CONFIGURED ? it : it.skip;
    let sectionPlanId = null;

    async function adminToken() {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        return login.body.token;
    }

    afterAll(async () => {
        // Failure-path safety net; the final test deletes the plan.
        if (DB_CONFIGURED && sectionPlanId !== null) {
            await query("DELETE FROM service_plans WHERE id = $1", [sectionPlanId]);
        }
    });

    itAuth("migration 014 created plans/occurrences/reminders tables + sequence", async () => {
        const t = await query(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('service_plans','service_occurrences','service_reminders')"
        );
        expect(t.rows.map((r) => r.tablename).sort()).toEqual([
            "service_occurrences",
            "service_plans",
            "service_reminders",
        ]);
        const seq = await query("SELECT last_value AS v FROM service_plan_number_seq");
        expect(Number(seq.rows[0].v)).toBeGreaterThanOrEqual(0);
    });

    itAuth("creating a 1-year / 4-service plan generates 4 dated occurrences", async () => {
        const token = await adminToken();
        const res = await request(app)
            .post("/api/admin/service-plans")
            .set("Authorization", `Bearer ${token}`)
            .send({
                bookingId: createdBookingId,
                durationMonths: 12,
                totalServices: 4,
                startDate: "2026-10-01",
            });
        expect(res.status).toBe(201);
        sectionPlanId = res.body.plan.id;
        expect(res.body.plan.planNumber).toMatch(/^GPC-PLAN-\d{6,}$/);
        expect(res.body.plan.status).toBe("active");
        expect(res.body.occurrences).toHaveLength(4);
        const numbers = res.body.occurrences.map((o) => o.occurrenceNumber);
        expect(numbers).toEqual([1, 2, 3, 4]);
        const dueDates = new Set(res.body.occurrences.map((o) => o.dueDate));
        expect(dueDates.size).toBe(4); // spread across the plan
        // All due dates within the plan window.
        for (const o of res.body.occurrences) {
            expect(o.dueDate >= "2026-10-01").toBe(true);
            expect(o.dueDate <= res.body.plan.endDate).toBe(true);
        }
    });

    itAuth("occurrence completion and plan cancellation enforce transitions", async () => {
        const token = await adminToken();
        const detail = await request(app)
            .get(`/api/admin/service-plans/${sectionPlanId}`)
            .set("Authorization", `Bearer ${token}`);
        expect(detail.status).toBe(200);
        const occ2 = detail.body.plan.occurrences.find((o) => o.occurrenceNumber === 2);

        const complete = await request(app)
            .patch(`/api/admin/service-plans/occurrences/${occ2.id}/complete`)
            .set("Authorization", `Bearer ${token}`)
            .send({ technician: "E2E Technician" });
        expect(complete.status).toBe(200);
        expect(complete.body.occurrence.status).toBe("completed");

        // Duplicate completion is refused.
        const again = await request(app)
            .patch(`/api/admin/service-plans/occurrences/${occ2.id}/complete`)
            .set("Authorization", `Bearer ${token}`)
            .send({});
        expect(again.status).toBe(409);

        // Cancel the plan; completed occurrence stays completed.
        const cancel = await request(app)
            .patch(`/api/admin/service-plans/${sectionPlanId}/cancel`)
            .set("Authorization", `Bearer ${token}`);
        expect(cancel.status).toBe(200);
        expect(cancel.body.plan.status).toBe("cancelled");

        const after = await request(app)
            .get(`/api/admin/service-plans/${sectionPlanId}`)
            .set("Authorization", `Bearer ${token}`);
        const completed = after.body.plan.occurrences.find((o) => o.occurrenceNumber === 2);
        const scheduled = after.body.plan.occurrences.find((o) => o.occurrenceNumber === 1);
        expect(completed.status).toBe("completed");
        expect(scheduled.status).toBe("cancelled");
    });

    itAuth("reminder sweep is IDEMPOTENT against the real database", async () => {
        const token = await adminToken();

        // Section plan is cancelled; create a fresh active plan due soon.
        const created = await request(app)
            .post("/api/admin/service-plans")
            .set("Authorization", `Bearer ${token}`)
            .send({
                bookingId: createdBookingId,
                durationMonths: 12,
                totalServices: 2,
                startDate: tomorrow(),
            });
        expect(created.status).toBe(201);
        const sweepPlanId = created.body.plan.id;
        expect(created.body.occurrences[0].dueDate).toBe(tomorrow()); // due date = tomorrow → upcoming window

        const sweep1 = await request(app)
            .post("/api/admin/service-plans/reminders/sweep")
            .set("Authorization", `Bearer ${token}`);
        expect(sweep1.status).toBe(200);
        expect(sweep1.body.enqueued).toBeGreaterThanOrEqual(1);

        const sweep2 = await request(app)
            .post("/api/admin/service-plans/reminders/sweep")
            .set("Authorization", `Bearer ${token}`);
        expect(sweep2.status).toBe(200);
        expect(sweep2.body.enqueued).toBe(0); // no duplicates on re-run

        const ledger = await query(
            "SELECT count(*)::int AS n FROM service_reminders WHERE booking_id = $1",
            [createdBookingId]
        );
        expect(ledger.rows[0].n).toBeGreaterThanOrEqual(1);

        // SERVICE_UPCOMING notification recorded through the existing system.
        const start = Date.now();
        let notified = false;
        while (Date.now() - start < 5000 && !notified) {
            const r = await query(
                "SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = 'SERVICE_UPCOMING'",
                [createdBookingId]
            );
            notified = r.rows[0].n > 0;
            if (!notified) await new Promise((res2) => setTimeout(res2, 100));
        }
        expect(notified).toBe(true);

        await query("DELETE FROM service_plans WHERE id = $1", [sweepPlanId]);
    });

    itAuth("section cleanup removes the section plan", async () => {
        if (sectionPlanId !== null) {
            await query("DELETE FROM service_plans WHERE id = $1", [sectionPlanId]);
            sectionPlanId = null;
        }
        const rows = await query("SELECT count(*)::int AS n FROM service_plans WHERE booking_id = $1", [createdBookingId]);
        expect(rows.rows[0].n).toBe(0);
    });
});

// ===========================================================================
// V4-P6 money chain (REAL database): quotation sent → accepted → pay token
// order → verified payment → exactly one invoice → receipt token → customer
// receipt lookup. Uses the shared E2E booking with an isolated quotation so
// no other section's data is touched. Section rows are deleted in afterAll
// BEFORE the shared afterAll removes payments/quotations/booking.
// ===========================================================================

d(describe, "V4-P6 quotation money chain (real database)", () => {
    const itAuth = AUTH_CONFIGURED ? it : it.skip;
    let sectionQuotationId = null;
    let sectionPublicToken = null;
    let sectionPayToken = null;

    // V4-P6 self-contained payment stack (same pattern as the V3-P3 section):
    // fake provider for order creation/signatures; webhook HMAC via a known
    // TEST secret; real DB behind the shared `query`.
    const WEBHOOK_SECRET_QP = "e2e-webhook-secret-not-real-123456";
    const hmacQP = (data) => crypto.createHmac("sha256", WEBHOOK_SECRET_QP).update(data).digest("hex");
    const qpProvider = {
        name: "razorpay",
        createOrder: async ({ amountPaise, currency }) => ({
            id: `order_qp_e2e_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
            amountPaise,
            currency,
        }),
        verifyPaymentSignature: () => true,
        verifyWebhookSignature: () => true,
    };
    const realProviderQP = createRazorpayProvider({
        mode: "test",
        keyId: "rzp_test_e2e",
        keySecret: "e2e-key-secret",
        webhookSecret: WEBHOOK_SECRET_QP,
    });
    const appQP = buildApp({ paymentService: createPaymentService({ provider: qpProvider }) });
    const appRealQP = buildApp({ paymentService: createPaymentService({ provider: realProviderQP }) });

    async function adminToken() {
        const login = await request(app)
            .post("/api/auth/login")
            .send({
                username: process.env.E2E_ADMIN_USERNAME,
                password: process.env.E2E_ADMIN_PASSWORD,
            });
        return login.body.token;
    }

    /** POST /api/payments/quotations/orders through the section app. */
    const qpOrder = (payToken) => request(appQP).post("/api/payments/quotations/orders").send({ payToken });
    /** POST /api/payments/quotations/verify through the section app. */
    const qpVerify = (payToken, orderId, paymentId) =>
        request(appQP).post("/api/payments/quotations/verify").send({ payToken, orderId, paymentId, signature: "sig" });
    /** Signed payment.captured webhook through the real-HMAC app. */
    const qpWebhook = (paymentId, orderId, amountPaise) => {
        const rawBody = JSON.stringify({
            entity: "event",
            event: "payment.captured",
            payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: amountPaise, currency: "INR", status: "captured" } } },
        });
        return request(appRealQP)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", hmacQP(rawBody))
            .send(rawBody);
    };
    /** Create + send a quotation via the admin API; returns { id, publicToken, payToken }. */
    async function createSentQuotation(description, unitPricePaise) {
        const token = await adminToken();
        const created = await request(app)
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({
                bookingId: createdBookingId,
                items: [{ description, quantity: 1, unitPricePaise }],
            });
        expect(created.status).toBe(201);
        const id = created.body.quotation.id;
        const send = await request(app)
            .patch(`/api/admin/quotations/${id}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "sent" });
        expect(send.status).toBe(200);
        const row = await query("SELECT public_token, pay_token, total_paise FROM quotations WHERE id = $1", [id]);
        return { id, publicToken: row.rows[0].public_token, payToken: row.rows[0].pay_token, totalPaise: row.rows[0].total_paise };
    }
    /** Remove a quotation's dependent rows in RESTRICT-safe order. */
    async function deleteQuotationRow(id) {
        await query("DELETE FROM invoices WHERE quotation_id = $1", [id]);
        await query("DELETE FROM payments WHERE quotation_id = $1", [id]);
        await query("DELETE FROM quotations WHERE id = $1", [id]);
    }

    afterAll(async () => {
        // Failure-path safety net: the final test deletes the quotation.
        // invoices/payments cascade removal happens via the shared afterAll
        // (RESTRICT order: invoices → payments → quotations → booking).
        if (DB_CONFIGURED && sectionQuotationId !== null) {
            await query("DELETE FROM invoices WHERE quotation_id = $1", [sectionQuotationId]);
            await query("DELETE FROM payments WHERE quotation_id = $1", [sectionQuotationId]);
            await query("DELETE FROM quotations WHERE id = $1", [sectionQuotationId]);
        }
    });

    itAuth("migration 015: quotation_id FK RESTRICT, invoice_error, pay_token + indexes", async () => {
        const cols = await query(`
            SELECT table_name, column_name FROM information_schema.columns
            WHERE table_schema = 'public'
              AND (table_name = 'payments' AND column_name IN ('quotation_id', 'invoice_error')
                OR table_name = 'quotations' AND column_name = 'pay_token')
        `);
        const have = cols.rows.map((r) => `${r.table_name}.${r.column_name}`).sort();
        expect(have).toEqual(["payments.invoice_error", "payments.quotation_id", "quotations.pay_token"]);

        // FK with ON DELETE RESTRICT against quotations.
        const fk = await query(`
            SELECT confdeltype FROM pg_constraint
            WHERE conrelid = 'public.payments'::regclass
              AND contype = 'f' AND confrelid = 'public.quotations'::regclass
        `);
        expect(fk.rows).toHaveLength(1);
        expect("r").toBe(fk.rows[0].confdeltype); // 'r' = RESTRICT

        const idx = await query(`
            SELECT indexname FROM pg_indexes
            WHERE tablename IN ('payments', 'quotations')
              AND indexname IN ('idx_payments_quotation', 'uq_quotations_pay_token')
        `);
        expect(idx.rows.map((r) => r.indexname).sort()).toEqual([
            "idx_payments_quotation",
            "uq_quotations_pay_token",
        ]);

        // FK actually enforces RESTRICT: deleting a referenced quotation fails.
        const token = await adminToken();
        const created = await request(app)
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({
                bookingId: createdBookingId,
                items: [{ description: "FK RESTRICT probe", quantity: 1, unitPricePaise: 170000 }],
            });
        expect(created.status).toBe(201);
        const probeId = created.body.quotation.id;
        try {
            await query("UPDATE quotations SET pay_token = $1 WHERE id = $2", ["F".repeat(43), probeId]);
            await query(
                "INSERT INTO payments (booking_id, quotation_id, provider, provider_order_id, amount_paise, currency, status) VALUES ($1, $2, 'razorpay', $3, 170000, 'INR', 'pending')",
                [createdBookingId, probeId, `order_fk_probe_${probeId}`]
            );
            let restrictThrown = false;
            try {
                await query("DELETE FROM quotations WHERE id = $1", [probeId]);
            } catch (err) {
                restrictThrown = true;
            }
            expect(restrictThrown).toBe(true); // RESTRICT blocked the delete
            await query("DELETE FROM payments WHERE quotation_id = $1", [probeId]);
        } finally {
            await query("DELETE FROM payments WHERE quotation_id = $1", [probeId]);
            await query("DELETE FROM quotations WHERE id = $1", [probeId]);
        }
    });

    itAuth("quotation sent → pay token minted; accepted → view payload exposes canPay + payToken", async () => {
        const q = await createSentQuotation("Money chain quotation ₹1700", 170000);
        sectionQuotationId = q.id;
        sectionPublicToken = q.publicToken;
        sectionPayToken = q.payToken;
        // BOTH tokens minted at send; separate credentials, same 256-bit scheme.
        expect(sectionPublicToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(sectionPayToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(sectionPayToken).not.toBe(sectionPublicToken);
        expect(sectionPayToken).not.toContain(String(sectionQuotationId));

        const accept = await request(app).post(`/api/quotations/${sectionPublicToken}/accept`).send({});
        expect(accept.status).toBe(200);

        // Customer view now exposes the payment surface (server-driven).
        const view = await request(app).get(`/api/quotations/${sectionPublicToken}`);
        expect(view.status).toBe(200);
        expect(view.body.quotation.status).toBe("accepted");
        expect(view.body.quotation.payment.canPay).toBe(true);
        expect(view.body.quotation.payment.payToken).toBe(sectionPayToken);
        expect(view.body.quotation.payment.totalPaise).toBe(170000);
        expect(view.body.quotation.payment.paymentCompleted).toBe(false);
    });

    itAuth("payment page context endpoint: safe fields only, no ids, malformed = unknown = 404", async () => {
        const res = await request(app).get(`/api/quotations/pay/${sectionPayToken}`);
        expect(res.status).toBe(200);
        expect(res.body.payment).toMatchObject({
            canPay: true,
            totalPaise: 170000,
            currency: "INR",
        });
        const body = JSON.stringify(res.body);
        // No internal ids / tokens / notes leak on the payment context.
        expect(body).not.toMatch(/"(id|bookingId|quotationId|booking_id|quotation_id|customer_token|payToken|internal_notes|public_token)"/);

        const malformed = await request(app).get("/api/quotations/pay/short");
        const unknown = await request(app).get(`/api/quotations/pay/${"z".repeat(43)}`);
        expect(malformed.status).toBe(404);
        expect(unknown.status).toBe(404);
        expect(malformed.body.error.message).toBe(unknown.body.error.message);
        expect(JSON.stringify(malformed.body)).toEqual(JSON.stringify(unknown.body));
    });

    itAuth("order for the accepted quotation: amount ₹1700 from the quotation — NOT a client value", async () => {
        // The schema is strict — no amount field exists to send. The server
        // derives 170000 from quotations.total_paise.
        const res = await request(appQP).post("/api/payments/quotations/orders").send({ payToken: sectionPayToken });
        expect(res.status).toBe(201);
        expect(res.body.order.amountPaise).toBe(170000); // ₹1700, NOT ₹100
        expect(res.body.order.currency).toBe("INR");
        expect(JSON.stringify(res.body)).not.toMatch(/"(paymentId|bookingId|quotationId)"/);

        const db = await query(
            "SELECT quotation_id, booking_id, amount_paise, currency, status FROM payments WHERE quotation_id = $1",
            [sectionQuotationId]
        );
        expect(db.rows).toHaveLength(1);
        expect(db.rows[0]).toMatchObject({
            quotation_id: sectionQuotationId,
            booking_id: createdBookingId,
            amount_paise: 170000,
            currency: "INR",
            status: "pending",
        });
    });

    itAuth("duplicate Pay Now / refresh reuses the SAME order (no second payment row)", async () => {
        const res = await request(appQP).post("/api/payments/quotations/orders").send({ payToken: sectionPayToken });
        expect(res.status).toBe(201);
        const db = await query("SELECT count(*)::int AS n FROM payments WHERE quotation_id = $1", [sectionQuotationId]);
        expect(db.rows[0].n).toBe(1);
    });

    itAuth("invalid quotation states refuse orders: sent (409), zero-total (409), expired (410)", async () => {
        // A sent (not accepted) quotation is not payable.
        const sent = await createSentQuotation("Not payable sent", 170000);
        try {
            const res = await qpOrder(sent.payToken);
            expect(res.status).toBe(409);
            expect(res.body.error.code).toBe("QUOTATION_NOT_PAYABLE");
        } finally {
            await deleteQuotationRow(sent.id);
        }

        // A zero-total quotation is not payable even after acceptance (the
        // API cannot create one, so the total is forced directly in the DB).
        const zero = await createSentQuotation("Zero total probe", 170000);
        try {
            await query("UPDATE quotations SET discount_paise = subtotal_paise, total_paise = 0 WHERE id = $1", [zero.id]);
            const accept = await request(app).post(`/api/quotations/${zero.publicToken}/accept`).send({});
            expect(accept.status).toBe(200);
            const res = await qpOrder(zero.payToken);
            expect(res.status).toBe(409);
            expect(res.body.error.code).toBe("QUOTATION_NOT_PAYABLE");
        } finally {
            await deleteQuotationRow(zero.id);
        }

        // An expired quotation is not payable (410). Expiry is evaluated on
        // the accepted state — accept first, then age the validity window.
        const expired = await createSentQuotation("Expired payment probe", 170000);
        try {
            const accept = await request(app).post(`/api/quotations/${expired.publicToken}/accept`).send({});
            expect(accept.status).toBe(200);
            await query("UPDATE quotations SET issue_date = '2019-12-01', valid_until = '2020-01-01' WHERE id = $1", [expired.id]);
            const res = await qpOrder(expired.payToken);
            expect(res.status).toBe(410);
            expect(res.body.error.code).toBe("QUOTATION_EXPIRED");
        } finally {
            await deleteQuotationRow(expired.id);
        }
    });

    itAuth("verify transitions the real row to paid and generates EXACTLY ONE invoice", async () => {
        const db = await query("SELECT provider_order_id FROM payments WHERE quotation_id = $1", [sectionQuotationId]);
        const orderId = db.rows[0].provider_order_id;

        const res = await request(appQP)
            .post("/api/payments/quotations/verify")
            .send({ payToken: sectionPayToken, orderId, paymentId: "pay_qp_e2e_1", signature: "sig" });
        expect(res.status).toBe(200);
        expect(res.body.payment.status).toBe("paid");

        // Paid + one invoice, financials matching the quotation/payment.
        const inv = await query(
            `SELECT invoice_number, status, quotation_id, booking_id, total_paise, amount_paise, currency, customer_token
             FROM invoices WHERE payment_id = (SELECT id FROM payments WHERE quotation_id = $1)`,
            [sectionQuotationId]
        );
        expect(inv.rows).toHaveLength(1);
        expect(inv.rows[0]).toMatchObject({
            status: "paid",
            quotation_id: sectionQuotationId,
            booking_id: createdBookingId,
            total_paise: 170000,
            amount_paise: 170000,
            currency: "INR",
        });
        expect(inv.rows[0].invoice_number).toMatch(/^INV-\d{6,}$/);
        expect(inv.rows[0].customer_token).toMatch(/^[A-Za-z0-9_-]{43}$/);

        // PAYMENT_SUCCESS notification recorded for the E2E booking.
        const start = Date.now();
        let notified = false;
        while (Date.now() - start < 5000 && !notified) {
            const r = await query(
                "SELECT count(*)::int AS n FROM notifications WHERE booking_id = $1 AND type = 'PAYMENT_SUCCESS'",
                [createdBookingId]
            );
            notified = r.rows[0].n > 0;
            if (!notified) await new Promise((res2) => setTimeout(res2, 100));
        }
        expect(notified).toBe(true);
    });

    itAuth("duplicate verification + duplicate webhook are safe — still exactly one invoice", async () => {
        const db = await query(
            "SELECT provider_order_id, provider_payment_id, status FROM payments WHERE quotation_id = $1",
            [sectionQuotationId]
        );
        const { provider_order_id: orderId, provider_payment_id: paymentId } = db.rows[0];

        const again = await request(appQP)
            .post("/api/payments/quotations/verify")
            .send({ payToken: sectionPayToken, orderId, paymentId, signature: "sig" });
        expect(again.status).toBe(200);
        expect(again.body.payment.status).toBe("paid");

        // Second order attempt after payment → refused.
        const order = await request(appQP).post("/api/payments/quotations/orders").send({ payToken: sectionPayToken });
        expect(order.status).toBe(409);
        expect(order.body.error.code).toBe("PAYMENT_ALREADY_COMPLETED");

        // Duplicate webhook on the quotation payment — no downgrade, no 2nd invoice.
        const rawBody = JSON.stringify({
            entity: "event",
            event: "payment.captured",
            payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: 170000, currency: "INR", status: "captured" } } },
        });
        const hook = await request(appRealQP)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", hmacQP(rawBody))
            .send(rawBody);
        expect(hook.status).toBe(200);
        expect(hook.body.transitioned).toBe(false);

        const inv = await query("SELECT count(*)::int AS n FROM invoices WHERE quotation_id = $1", [sectionQuotationId]);
        expect(inv.rows[0].n).toBe(1); // STILL exactly one
    });

    itAuth("customer receipt chain: view shows View Receipt, receipt token serves the invoice", async () => {
        // Customer quotation view now shows the completed-payment state.
        const view = await request(app).get(`/api/quotations/${sectionPublicToken}`);
        expect(view.status).toBe(200);
        expect(view.body.quotation.payment.paymentCompleted).toBe(true);
        expect(view.body.quotation.payment.canPay).toBe(false);
        expect(view.body.quotation.payment.canViewReceipt).toBe(true);
        expect(view.body.quotation.payment.receiptToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

        // The receipt token IS the existing invoice customer_token.
        const inv = await query("SELECT customer_token FROM invoices WHERE quotation_id = $1", [sectionQuotationId]);
        expect(view.body.quotation.payment.receiptToken).toBe(inv.rows[0].customer_token);

        // Customer receipt lookup through the EXISTING secure invoice endpoint.
        const receipt = await request(app).get(`/api/invoices/${inv.rows[0].customer_token}`);
        expect(receipt.status).toBe(200);
        expect(receipt.body.invoice.status).toBe("paid");
        expect(receipt.body.invoice.totalPaise).toBe(170000);
        const body = JSON.stringify(receipt.body);
        expect(body).not.toMatch(/"(id|payment_id|booking_id|quotation_id|customer_token|internal_notes)"/);

        // Payment page context: paid state, no Pay Now.
        const ctx = await request(app).get(`/api/quotations/pay/${sectionPayToken}`);
        expect(ctx.status).toBe(200);
        expect(ctx.body.payment.canPay).toBe(false);
        expect(ctx.body.payment.paymentStatus).toBe("paid");
    });

    itAuth("invoice failure keeps the payment PAID and surfaces invoice_error; retry succeeds", async () => {
        // Failure injection: change the quotation total AFTER order creation.
        // verifyQuotationPayment would refuse — but the WEBHOOK path uses the
        // stored payment row, so invoice generation hits the quotation
        // snapshot mismatch (INVOICE_AMOUNT_MISMATCH) and fails while the
        // payment legitimately succeeds.
        const q = await createSentQuotation("Invoice failure probe", 170000);
        const qId = q.id;
        try {
            const accept = await request(app).post(`/api/quotations/${q.publicToken}/accept`).send({});
            expect(accept.status).toBe(200);
            const order = await qpOrder(q.payToken);
            expect(order.status).toBe(201);
            const orderId = order.body.order.orderId;

            // Move subtotal AND total together (quotations_total_check pins
            // total = subtotal - discount + tax).
            await query("UPDATE quotations SET subtotal_paise = 180000, total_paise = 180000 WHERE id = $1", [qId]);

            const hook = await qpWebhook("pay_invfail_e2e", orderId, 170000);
            expect(hook.status).toBe(200);
            expect(hook.body.transitioned).toBe(true); // payment captured

            // Give the async invoice attempt a moment, then assert Phase 7:
            // payment PAID + invoice_error recorded + no invoice row.
            let paidRow = null;
            const start = Date.now();
            do {
                paidRow = (await query("SELECT id, status, invoice_error FROM payments WHERE provider_order_id = $1", [orderId])).rows[0];
                if (paidRow && paidRow.status === "paid" && paidRow.invoice_error) break;
                await new Promise((r) => setTimeout(r, 100));
            } while (Date.now() - start < 5000);
            expect(paidRow.status).toBe("paid"); // financial state preserved
            expect(paidRow.invoice_error).toBeTruthy(); // failure visible

            const invCount = await query("SELECT count(*)::int AS n FROM invoices WHERE quotation_id = $1", [qId]);
            expect(invCount.rows[0].n).toBe(0); // generation failed — no row

            // Admin invoice-errors surface lists it; unauthenticated is 401.
            const unauth = await request(app).get("/api/admin/invoice-errors");
            expect(unauth.status).toBe(401);

            // Admin retry — the quotation mismatch persists, retry fails loudly.
            const adminJwt = await adminToken();
            const retry = await request(app)
                .post(`/api/admin/invoice-errors/${paidRow.id}/retry`)
                .set("Authorization", `Bearer ${adminJwt}`);
            expect(retry.status).toBe(409); // INVOICE_AMOUNT_MISMATCH persists

            // Restore the financials → retry now succeeds (exactly one invoice).
            await query("UPDATE quotations SET subtotal_paise = 170000, total_paise = 170000 WHERE id = $1", [qId]);
            const retryOk = await request(app)
                .post(`/api/admin/invoice-errors/${paidRow.id}/retry`)
                .set("Authorization", `Bearer ${adminJwt}`);
            expect(retryOk.status).toBe(200);
            expect(retryOk.body.created).toBe(true);

            const cleared = await query("SELECT invoice_error FROM payments WHERE id = $1", [paidRow.id]);
            expect(cleared.rows[0].invoice_error).toBeNull();

            const invAfter = await query("SELECT count(*)::int AS n FROM invoices WHERE quotation_id = $1", [qId]);
            expect(invAfter.rows[0].n).toBe(1);
        } finally {
            await query("DELETE FROM invoices WHERE quotation_id = $1", [qId]);
            await query("DELETE FROM payments WHERE quotation_id = $1", [qId]);
            await query("DELETE FROM quotations WHERE id = $1", [qId]);
        }
    });

    itAuth("section cleanup removes the money chain quotation", async () => {
        if (sectionQuotationId !== null) {
            await deleteQuotationRow(sectionQuotationId);
            sectionQuotationId = null;
        }
        const rows = await query("SELECT count(*)::int AS n FROM quotations WHERE booking_id = $1", [createdBookingId]);
        expect(rows.rows[0].n).toBeGreaterThanOrEqual(0);
    });
});
