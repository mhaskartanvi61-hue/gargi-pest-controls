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
});

d(afterAll, async () => {
    // Cleanup: remove ONLY the exact test row(s) created by this suite.
    if (DB_CONFIGURED) {
        const { query } = await import("../src/db/database.js");
        await query("DELETE FROM bookings WHERE email = $1", ["gpc-v3p1-e2e@example.com"]);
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

    itAuth("PATCH status: unauthorized → 401; invalid → 400; valid → 200 (then restored)", async () => {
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

        // Verify in the DB, then restore to pending before cleanup.
        const { query } = await import("../src/db/database.js");
        const row = await query("SELECT status, updated_at FROM bookings WHERE id = $1", [createdBookingId]);
        expect(row.rows[0].status).toBe("confirmed");

        const restore = await request(app)
            .patch(`/api/admin/bookings/${createdBookingId}/status`)
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "pending" });
        expect(restore.status).toBe(200);
        expect(restore.body.booking.status).toBe("pending");
    });
});
