import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { signToken } from "../src/services/auth.service.js";

const SECRET = "admin-api-test-secret-not-real-0123456789";

function makeToken() {
    return signToken({ sub: 1, username: "gargi_admin", role: "admin" }, SECRET, 3600);
}

function sampleBooking(overrides = {}) {
    return {
        id: 7,
        name: "Test Customer",
        phone: "9876543210",
        email: "customer@example.com",
        service: "cockroach",
        address: "Flat 402, Green Residency, Near City Mall Road",
        locality: "Green Park",
        city: "Thane",
        pincode: "400607",
        preferred_date: "2030-01-01",
        preferred_time: "morning",
        message: "Cockroaches visible in the kitchen every night.",
        status: "pending",
        confirmed_date: null,
        confirmed_time: null,
        admin_notes: null,
        assigned_to: null,
        service_started_at: null,
        service_completed_at: null,
        created_at: "2026-09-10T10:00:00.000Z",
        updated_at: "2026-09-10T10:00:00.000Z",
        ...overrides,
    };
}

function makeService(overrides = {}) {
    return {
        listBookings: vi
            .fn()
            .mockImplementation(({ limit = 20, offset = 0 } = {}) =>
                Promise.resolve({
                    bookings: [sampleBooking()],
                    total: 1,
                    limit,
                    offset,
                    ...(overrides.list || {}),
                })
            ),
        getBookingById: vi
            .fn()
            .mockResolvedValue(overrides.get === undefined ? sampleBooking() : overrides.get),
        updateBookingStatus: vi.fn().mockResolvedValue(
            sampleBooking({ status: "confirmed", updated_at: "2026-09-11T00:00:00.000Z" })
        ),
        updateBookingDetails: vi.fn().mockResolvedValue(
            sampleBooking({ confirmed_date: "2030-05-10" })
        ),
    };
}

function makeApp(service) {
    // Inject the same test secret the token helper signs with — mirroring
    // production, where the login issuer and the auth middleware share
    // env.jwtSecret.
    return buildApp({ adminBookingService: service, jwtSecret: SECRET });
}

let token;

beforeEach(() => {
    token = makeToken();
});

describe("GET /api/admin/bookings", () => {
    it("rejects unauthenticated requests with 401", async () => {
        const res = await request(makeApp(makeService())).get("/api/admin/bookings");
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("UNAUTHORIZED");
        expect(res.body.success).toBe(false);
    });

    it("rejects invalid tokens with 401", async () => {
        const res = await request(makeApp(makeService()))
            .get("/api/admin/bookings")
            .set("Authorization", "Bearer not.a.jwt");
        expect(res.status).toBe(401);
    });

    it("returns bookings for a valid token (newest first, paginated)", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .get("/api/admin/bookings?limit=5&offset=10")
            .set("Authorization", `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(Array.isArray(res.body.bookings)).toBe(true);
        expect(res.body).toMatchObject({ total: 1, limit: 5, offset: 10 });
        expect(service.listBookings).toHaveBeenCalledWith({ status: undefined, limit: 5, offset: 10 });
    });

    it("accepts a safe status filter", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .get("/api/admin/bookings?status=pending")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(service.listBookings).toHaveBeenCalledWith(
            expect.objectContaining({ status: "pending" })
        );
    });

    it("rejects an invalid status filter with 400", async () => {
        const res = await request(makeApp(makeService()))
            .get("/api/admin/bookings?status=anything")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
    });

    it("rejects out-of-range pagination with 400", async () => {
        const res = await request(makeApp(makeService()))
            .get("/api/admin/bookings?limit=5000")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(400);
    });
});

describe("GET /api/admin/bookings/:id", () => {
    it("rejects unauthenticated requests with 401", async () => {
        const res = await request(makeApp(makeService())).get("/api/admin/bookings/7");
        expect(res.status).toBe(401);
    });

    it("returns the booking for a valid token", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .get("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.booking.id).toBe(7);
        expect(res.body.booking.status).toBe("pending");
        expect(service.getBookingById).toHaveBeenCalledWith(7);
    });

    it("returns 404 for a nonexistent booking", async () => {
        const service = makeService({ get: null });
        const res = await request(makeApp(service))
            .get("/api/admin/bookings/999999")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("rejects a non-numeric id with 400", async () => {
        const res = await request(makeApp(makeService()))
            .get("/api/admin/bookings/abc; DROP TABLE bookings; --")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
    });
});

describe("PATCH /api/admin/bookings/:id/status", () => {
    it("rejects unauthenticated requests with 401", async () => {
        const res = await request(makeApp(makeService()))
            .patch("/api/admin/bookings/7/status")
            .send({ status: "confirmed" });
        expect(res.status).toBe(401);
    });

    it("updates the status for a valid authenticated request", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/7/status")
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "confirmed" });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.booking.status).toBe("confirmed");
        expect(service.updateBookingStatus).toHaveBeenCalledWith(7, "confirmed");
    });

    it("accepts all six lifecycle statuses and nothing else", async () => {
        for (const status of ["pending", "confirmed", "assigned", "in_progress", "completed", "cancelled"]) {
            const service = makeService();
            const res = await request(makeApp(service))
                .patch("/api/admin/bookings/7/status")
                .set("Authorization", `Bearer ${token}`)
                .send({ status });
            expect(res.status).toBe(200);
        }

        for (const status of ["approved", "PENDING", "done", "assigned_to", 3, null]) {
            const service = makeService();
            const res = await request(makeApp(service))
                .patch("/api/admin/bookings/7/status")
                .set("Authorization", `Bearer ${token}`)
                .send({ status });
            expect(res.status).toBe(400);
        }
    });

    it("rejects invalid status with a validation error and never calls the service", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/7/status")
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "definitely-not-a-status" });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
        expect(service.updateBookingStatus).not.toHaveBeenCalled();
    });

    it("returns 404 when the booking does not exist", async () => {
        const service = makeService();
        service.updateBookingStatus.mockResolvedValue(null);
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/424242/status")
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "confirmed" });
        expect(res.status).toBe(404);
    });

    it("ignores arbitrary extra fields — only status is forwarded", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/7/status")
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "confirmed", id: 999, created_at: "evil", admin: true });
        expect(res.status).toBe(200);
        expect(service.updateBookingStatus).toHaveBeenCalledWith(7, "confirmed");
    });

    it("maps an invalid lifecycle transition to 409 INVALID_STATUS_TRANSITION", async () => {
        const service = makeService();
        const err = new Error("Cannot change status from confirmed to pending.");
        err.statusCode = 409;
        err.code = "INVALID_STATUS_TRANSITION";
        service.updateBookingStatus.mockRejectedValue(err);

        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/7/status")
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "pending" });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("INVALID_STATUS_TRANSITION");
        expect(JSON.stringify(res.body)).not.toMatch(/stack|at \/|password|secret/i);
    });
});

describe("admin API security invariants", () => {
    it("never exposes passwords, hashes or secrets in any admin response", async () => {
        const service = makeService();
        const app = makeApp(service);
        const auth = { get: vi.fn().mockResolvedValue(null) };

        const list = await request(app).get("/api/admin/bookings").set("Authorization", `Bearer ${token}`);
        const one = await request(app)
            .get("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`);
        const missing = await request(app)
            .get("/api/admin/bookings/9999")
            .set("Authorization", `Bearer ${token}`);
        void auth;

        for (const res of [list, one, missing]) {
            expect(JSON.stringify(res.body)).not.toMatch(/password|password_hash|scrypt\$|jwt_secret|database_url/i);
        }
    });

    it("does not leak stack traces or paths on internal service failure", async () => {
        const service = makeService();
        service.listBookings.mockRejectedValue(new Error('connect ECONNREFUSED at /hidden/path with password "x"'));
        const res = await request(makeApp(service))
            .get("/api/admin/bookings")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|\/hidden\/path|stack|at /i);
        expect(res.body.error.code).toBe("INTERNAL_ERROR");
    });

    it("has no public booking-read equivalent", async () => {
        const app = makeApp(makeService());
        const list = await request(app).get("/api/bookings");
        const one = await request(app).get("/api/bookings/7");
        expect(list.status).toBe(404);
        expect(one.status).toBe(404);
        expect(list.body.error.code).toBe("NOT_FOUND");
    });
});

describe("admin booking service SQL (unit, injected query)", () => {
    it("list SQL is newest-first, parameterized and never interpolates client data", async () => {
        const { createAdminBookingService } = await import("../src/services/admin-booking.service.js");
        const queries = [];
        const query = vi.fn().mockImplementation((sql) => {
            queries.push(sql);
            if (sql.includes("count(*)")) return Promise.resolve({ rows: [{ total: 0 }], rowCount: 1 });
            return Promise.resolve({ rows: [], rowCount: 0 });
        });
        const svc = createAdminBookingService({ query });

        await svc.listBookings({ status: "pending", limit: 5, offset: 10 });

        expect(queries[0]).toMatch(/ORDER BY b\.created_at DESC, b\.id DESC/);
        expect(queries[0]).toMatch(/LIMIT \$2 OFFSET \$3/);
        expect(queries[1]).toMatch(/count\(\*\)/);
    });

    it("status update reads the current status first and writes ONLY lifecycle columns", async () => {
        const { createAdminBookingService } = await import("../src/services/admin-booking.service.js");
        const query = vi
            .fn()
            .mockResolvedValueOnce({ rows: [{ status: "in_progress" }], rowCount: 1 }) // current status
            .mockResolvedValueOnce({
                rows: [
                    {
                        id: 7,
                        status: "completed",
                        created_at: "x",
                        updated_at: "y",
                        service_started_at: "s",
                        service_completed_at: "c",
                    },
                ],
                rowCount: 1,
            }); // UPDATE ... RETURNING
        const notifications = vi.fn();
        const svc = createAdminBookingService({ query, notifications });

        // A valid lifecycle hop (in_progress → completed) so the write path runs.
        const row = await svc.updateBookingStatus(7, "completed");

        // call 0: transition check reads the current status (parameterized)
        expect(query.mock.calls[0][0]).toMatch(/SELECT status FROM bookings WHERE id = \$1/);
        expect(query.mock.calls[0][1]).toEqual([7]);

        // call 1: the guarded UPDATE — status + updated_at + service
        // timestamps only; the WHERE carries id AND the previously-read status.
        const sql = query.mock.calls[1][0];
        expect(sql).toMatch(/SET status = \$2,/);
        expect(sql).toMatch(/updated_at = now\(\)/);
        // service timestamps are stamped via CASE on the new status
        expect(sql).toMatch(/service_completed_at = CASE/);
        expect(sql).toMatch(/WHEN \$2 = 'completed' THEN now\(\)/);
        expect(sql).toMatch(/WHERE id = \$1 AND status = \$3/);
        const setClause = sql.slice(sql.indexOf("SET"), sql.indexOf("WHERE"));
        expect(setClause).not.toMatch(/\b(name|email|address|locality|city|pincode|message|admin_notes|assigned_to)\b/);
        expect(query.mock.calls[1][1]).toEqual([7, "completed", "in_progress"]);
        expect(row.status).toBe("completed");
    });

    it("status update SQL never references the customer columns", async () => {
        const { createAdminBookingService } = await import("../src/services/admin-booking.service.js");
        const query = vi
            .fn()
            .mockResolvedValueOnce({ rows: [{ status: "pending" }], rowCount: 1 })
            .mockResolvedValue({ rows: [{ id: 7, status: "confirmed" }], rowCount: 1 });
        const svc = createAdminBookingService({ query, notifications: vi.fn() });
        await svc.updateBookingStatus(7, "confirmed");
        // The WRITE surface (every SET clause in the statement) must never
        // touch customer-owned columns. Read-backs (RETURNING) and the
        // parameterized recipient lookup may legitimately reference them.
        const updateSql = query.mock.calls.map((c) => c[0]).find((s) => s.includes("UPDATE bookings"));
        const setClauses = updateSql.slice(updateSql.indexOf("SET"), updateSql.indexOf("WHERE"));
        for (const bad of ["name", "email", "address", "locality", "city", "pincode", "message", "phone"]) {
            expect(setClauses).not.toMatch(new RegExp(`\\b${bad}\\b`));
        }
        // The only non-lifecycle statement is the recipient lookup, and it is
        // parameterized — never interpolated.
        const lookup = query.mock.calls.map((c) => c[0]).find((s) => s.includes("SELECT email"));
        if (lookup) expect(lookup).toMatch(/WHERE id = \$1/);
    });
});

describe("status transition validation (V4-P1 service rules)", () => {
    const { createAdminBookingService } = require("../src/services/admin-booking.service.js");

    function makeService(currentStatus, updateRow = { id: 7, status: "next", created_at: "c", updated_at: "u" }) {
        const query = vi
            .fn()
            .mockResolvedValueOnce({ rows: [{ status: currentStatus }], rowCount: 1 })
            .mockResolvedValue({ rows: [updateRow], rowCount: 1 });
        return createAdminBookingService({ query, notifications: vi.fn() });
    }

    it("allows every valid lifecycle hop", async () => {
        const cases = [
            ["pending", "confirmed"],
            ["confirmed", "assigned"],
            ["assigned", "in_progress"],
            ["in_progress", "completed"],
            ["pending", "cancelled"],
            ["confirmed", "cancelled"],
            ["assigned", "cancelled"],
        ];
        for (const [current, target] of cases) {
            const svc = makeService(current, { id: 7, status: target });
            const row = await svc.updateBookingStatus(7, target);
            expect(row.status).toBe(target);
        }
    });

    it("rejects every invalid transition with 409 and never writes", async () => {
        const cases = [
            ["pending", "assigned"],
            ["pending", "in_progress"],
            ["pending", "completed"],
            ["confirmed", "in_progress"],
            ["confirmed", "completed"],
            ["assigned", "completed"],
            ["assigned", "pending"],
            ["in_progress", "cancelled"],
            ["in_progress", "pending"],
            ["completed", "pending"],
            ["completed", "confirmed"],
            ["completed", "cancelled"],
            ["cancelled", "pending"],
            ["cancelled", "confirmed"],
            ["cancelled", "completed"],
        ];
        for (const [current, target] of cases) {
            const query = vi.fn().mockResolvedValueOnce({ rows: [{ status: current }], rowCount: 1 });
            const svc = createAdminBookingService({ query, notifications: vi.fn() });
            await expect(svc.updateBookingStatus(7, target)).rejects.toMatchObject({
                statusCode: 409,
                code: "INVALID_STATUS_TRANSITION",
            });
            // Only the SELECT ran — the UPDATE must never be issued.
            expect(query).toHaveBeenCalledTimes(1);
        }
    });

    it("returns null (→ 404) for a booking that does not exist", async () => {
        const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
        const svc = createAdminBookingService({ query, notifications: vi.fn() });
        expect(await svc.updateBookingStatus(999, "confirmed")).toBeNull();
    });

    it("never writes when the status changed concurrently (guarded UPDATE)", async () => {
        const query = vi
            .fn()
            .mockResolvedValueOnce({ rows: [{ status: "pending" }], rowCount: 1 }) // read: pending
            .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // guarded UPDATE matched nothing
            .mockResolvedValueOnce({ rows: [{ status: "confirmed" }], rowCount: 1 }); // re-read: changed
        const svc = createAdminBookingService({ query, notifications: vi.fn() });
        await expect(svc.updateBookingStatus(7, "confirmed")).rejects.toMatchObject({
            statusCode: 409,
            code: "INVALID_STATUS_TRANSITION",
        });
    });
});

describe("PATCH /api/admin/bookings/:id (V4-P1 scheduling/notes/assignment)", () => {
    it("rejects unauthenticated requests with 401", async () => {
        const res = await request(makeApp(makeService()))
            .patch("/api/admin/bookings/7")
            .send({ confirmedDate: "2030-05-10" });
        expect(res.status).toBe(401);
    });

    it("updates confirmed date/time, notes and assignment for a valid request", async () => {
        const service = makeService();
        const fields = {
            confirmedDate: "2030-05-10",
            confirmedTime: "morning",
            adminNotes: "Call before visit.",
            assignedTo: "Technician A",
        };
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send(fields);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(service.updateBookingDetails).toHaveBeenCalledWith(7, fields);
    });

    it("allows each field on its own and an empty adminNotes clears notes", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send({ adminNotes: "" });
        expect(res.status).toBe(200);
        expect(service.updateBookingDetails).toHaveBeenCalledWith(7, { adminNotes: "" });
    });

    it("rejects invalid confirmed dates with 400", async () => {
        for (const confirmedDate of ["2026-13-01", "31-12-2026", "not-a-date", "2026-02-30", "2030-5-1"]) {
            const service = makeService();
            const res = await request(makeApp(service))
                .patch("/api/admin/bookings/7")
                .set("Authorization", `Bearer ${token}`)
                .send({ confirmedDate });
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("VALIDATION_ERROR");
            expect(service.updateBookingDetails).not.toHaveBeenCalled();
        }
    });

    it("rejects invalid confirmed time slots", async () => {
        const res = await request(makeApp(makeService()))
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send({ confirmedTime: "midnight" });
        expect(res.status).toBe(400);
    });

    it("rejects an empty body and an empty assignedTo with 400", async () => {
        const app = makeApp(makeService());
        const empty = await request(app)
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send({});
        expect(empty.status).toBe(400);

        const blankAssign = await request(app)
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send({ assignedTo: "   " });
        expect(blankAssign.status).toBe(400);
    });

    it("rejects over-long notes and assignment values", async () => {
        const app = makeApp(makeService());
        const longNotes = await request(app)
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send({ adminNotes: "x".repeat(2001) });
        expect(longNotes.status).toBe(400);

        const longAssign = await request(app)
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send({ assignedTo: "y".repeat(121) });
        expect(longAssign.status).toBe(400);
    });

    it("ignores unknown fields — only the four known fields are forwarded", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send({ confirmedDate: "2030-05-10", status: "completed", id: 999, evil: true });
        expect(res.status).toBe(200);
        expect(service.updateBookingDetails).toHaveBeenCalledWith(7, { confirmedDate: "2030-05-10" });
    });

    it("returns 404 when the booking does not exist", async () => {
        const service = makeService();
        service.updateBookingDetails.mockResolvedValue(null);
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/424242")
            .set("Authorization", `Bearer ${token}`)
            .send({ assignedTo: "Technician A" });
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("never leaks internals on service failure", async () => {
        const service = makeService();
        service.updateBookingDetails.mockRejectedValue(new Error('connect ECONNREFUSED at /hidden/path with password "x"'));
        const res = await request(makeApp(service))
            .patch("/api/admin/bookings/7")
            .set("Authorization", `Bearer ${token}`)
            .send({ adminNotes: "hi" });
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|\/hidden\/path|stack|at /i);
    });

    it("updateBookingDetails SQL writes ONLY the provided columns, parameterized", async () => {
        const { createAdminBookingService } = await import("../src/services/admin-booking.service.js");
        const query = vi.fn().mockResolvedValue({
            rows: [{ id: 7, status: "pending", confirmed_date: "2030-05-10" }],
            rowCount: 1,
        });
        const svc = createAdminBookingService({ query, notifications: vi.fn() });

        const row = await svc.updateBookingDetails(7, { confirmedDate: "2030-05-10", assignedTo: "Technician A" });

        const sql = query.mock.calls[0][0];
        expect(sql).toMatch(/UPDATE bookings/);
        expect(sql).toMatch(/SET confirmed_date = \$2, assigned_to = \$3, updated_at = now\(\)/);
        expect(sql).toMatch(/WHERE id = \$1/);
        // Only the provided columns may be WRITTEN — the SET clause must not
        // touch status or any customer-owned column (RETURNING read-back is fine).
        const setClause = sql.slice(sql.indexOf("SET"), sql.indexOf("WHERE"));
        expect(setClause).not.toMatch(/\b(status|name|email|address|pincode|message|phone|service)\b/);
        expect(query.mock.calls[0][1]).toEqual([7, "2030-05-10", "Technician A"]);
        expect(row.confirmed_date).toBe("2030-05-10");
    });

    it("updateBookingDetails returns null (→ 404) for a missing booking", async () => {
        const { createAdminBookingService } = await import("../src/services/admin-booking.service.js");
        const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
        const svc = createAdminBookingService({ query, notifications: vi.fn() });
        expect(await svc.updateBookingDetails(999, { adminNotes: "hi" })).toBeNull();
    });

    it("detail attaches payment + notification visibility (safe fields only)", async () => {
        const { createAdminBookingService } = await import("../src/services/admin-booking.service.js");
        const query = vi.fn().mockImplementation((sql) => {
            if (sql.includes("FROM bookings b")) return Promise.resolve({ rows: [sampleBooking()], rowCount: 1 });
            if (sql.includes("FROM payments")) return Promise.resolve({ rows: [{ status: "paid", currency: "INR" }], rowCount: 1 });
            if (sql.includes("FROM notifications")) return Promise.resolve({ rows: [{ type: "BOOKING_CREATED", status: "sent" }], rowCount: 1 });
            return Promise.resolve({ rows: [], rowCount: 0 });
        });
        const svc = createAdminBookingService({ query, notifications: vi.fn() });
        const b = await svc.getBookingById(7);
        expect(b.payment.status).toBe("paid");
        expect(b.notifications[0].type).toBe("BOOKING_CREATED");
        expect(b.notifications.length).toBeGreaterThan(0);
    });
});
