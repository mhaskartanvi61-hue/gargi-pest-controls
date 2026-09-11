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

    it("accepts all four allowed statuses and nothing else", async () => {
        for (const status of ["pending", "confirmed", "completed", "cancelled"]) {
            const service = makeService();
            const res = await request(makeApp(service))
                .patch("/api/admin/bookings/7/status")
                .set("Authorization", `Bearer ${token}`)
                .send({ status });
            expect(res.status).toBe(200);
        }

        for (const status of ["approved", "PENDING", "done", 3, null]) {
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

    it("status update touches ONLY status and updated_at", async () => {
        const { createAdminBookingService } = await import("../src/services/admin-booking.service.js");
        const query = vi.fn().mockResolvedValue({
            rows: [{ id: 7, status: "completed", created_at: "x", updated_at: "y" }],
            rowCount: 1,
        });
        const svc = createAdminBookingService({ query });

        const row = await svc.updateBookingStatus(7, "completed");

        const sql = query.mock.calls[0][0];
        // SET clause references only status + updated_at; the WHERE id check
        // is the only place the id appears.
        expect(sql).toMatch(/SET status = \$2, updated_at = now\(\)/);
        expect(sql).toMatch(/WHERE id = \$1/);
        expect(sql).not.toMatch(/SET[^\n]*\b(name|email|address|locality|city|pincode|message)\b/);
        expect(query.mock.calls[0][1]).toEqual([7, "completed"]);
        expect(row.status).toBe("completed");
    });
});
