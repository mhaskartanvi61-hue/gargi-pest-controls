import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
// M7: real service unit tests run with an injected query — no PostgreSQL.
import { createBookingService } from "../src/services/booking.service.js";

const createBooking = vi.fn();
const app = buildApp({ bookingService: { createBooking } });

function tomorrow() {
    const t = new Date();
    t.setDate(t.getDate() + 1);
    const pad = (n) => (n < 10 ? "0" : "") + n;
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

function validBooking(overrides = {}) {
    return {
        name: "Tanvi Mhaskar",
        phone: "+91 98765 43210",
        email: "tanvi@example.com",
        service: "cockroach",
        address: "Flat 402, Green Residency, Near City Mall Road",
        locality: "Green Park",
        city: "Thane",
        pincode: "400607",
        preferredDate: tomorrow(),
        preferredTime: "morning",
        message: "Cockroaches visible in the kitchen every night.",
        ...overrides,
    };
}

beforeEach(() => {
    createBooking.mockReset();
    createBooking.mockResolvedValue({
        id: 1,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        status: "pending",
    });
});

describe("POST /api/bookings", () => {
    it("creates a pending booking enquiry for a valid request", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking());

        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.booking.status).toBe("pending");
        expect(res.body.booking).toHaveProperty("id");
        // Enquiry wording — never auto-confirmation.
        expect(res.body.message).toMatch(/enquiry received/i);
        expect(res.body.message).not.toMatch(/has been confirmed|appointment confirmed/i);
        expect(createBooking).toHaveBeenCalledTimes(1);
    });

    it("accepts common Indian phone formats", async () => {
        for (const phone of ["9876543210", "+91 98765 43210", "09876543210", "98765-43210"]) {
            const res = await request(app)
                .post("/api/bookings")
                .send(validBooking({ phone }));
            expect(res.status).toBe(201);
        }
    });

    it("rejects a missing name with a field error", async () => {
        const booking = validBooking();
        delete booking.name;
        const res = await request(app).post("/api/bookings").send(booking);

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
        expect(res.body.error.details.some((d) => d.field === "name")).toBe(true);
    });

    it("rejects an invalid email", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ email: "not-an-email" }));

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
        expect(res.body.error.details.some((d) => d.field === "email")).toBe(true);
    });

    it("rejects invalid phone numbers", async () => {
        for (const phone of ["12345", "abcdefghij", "1234567890", "+91 12345 67890"]) {
            const res = await request(app)
                .post("/api/bookings")
                .send(validBooking({ phone }));
            expect(res.status).toBe(400);
            expect(res.body.error.details.some((d) => d.field === "phone")).toBe(true);
        }
    });

    it("rejects invalid pincodes", async () => {
        for (const pincode of ["40060", "4006071", "ABC607", ""]) {
            const res = await request(app)
                .post("/api/bookings")
                .send(validBooking({ pincode }));
            expect(res.status).toBe(400);
            expect(res.body.error.details.some((d) => d.field === "pincode")).toBe(true);
        }
    });

    it("rejects a missing address", async () => {
        const booking = validBooking();
        delete booking.address;
        const res = await request(app).post("/api/bookings").send(booking);

        expect(res.status).toBe(400);
        expect(res.body.error.details.some((d) => d.field === "address")).toBe(true);
    });

    it("rejects a too-short address", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ address: "Flat 4" }));

        expect(res.status).toBe(400);
        expect(res.body.error.details.some((d) => d.field === "address")).toBe(true);
    });

    it("rejects invalid and past dates", async () => {
        for (const preferredDate of ["2020-01-01", "31-31-2030", "not-a-date"]) {
            const res = await request(app)
                .post("/api/bookings")
                .send(validBooking({ preferredDate }));
            expect(res.status).toBe(400);
            expect(res.body.error.details.some((d) => d.field === "preferredDate")).toBe(true);
        }
    });

    it("rejects unknown services and time slots", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ service: "termite-pro-max", preferredTime: "midnight" }));

        expect(res.status).toBe(400);
        const fields = res.body.error.details.map((d) => d.field);
        expect(fields).toContain("service");
        expect(fields).toContain("preferredTime");
    });

    it("returns BAD_REQUEST for malformed JSON bodies", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .set("Content-Type", "application/json")
            .send('{"name": "broken json"');

        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe("BAD_REQUEST");
    });

    it("returns VALIDATION_ERROR for non-object JSON bodies", async () => {
        const res = await request(app).post("/api/bookings").send("just a string");

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
    });

    it("maps service failures to a safe 500 error without leaking internals", async () => {
        createBooking.mockRejectedValue(
            new Error('connect ECONNREFUSED with password "secret" at /hidden/path')
        );
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking());

        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe("INTERNAL_ERROR");
        expect(JSON.stringify(res.body)).not.toMatch(/secret|ECONNREFUSED|\/hidden\/path|stack/i);
    });

    // -----------------------------------------------------------------------
    // M8: service-area restriction (API layer). Only Mumbai, Thane and
    // Navi Mumbai are served; Palghar has been removed.
    // -----------------------------------------------------------------------
    it("accepts bookings from supported service areas", async () => {
        for (const city of ["Mumbai", "Thane", "Navi Mumbai"]) {
            const res = await request(app)
                .post("/api/bookings")
                .send(validBooking({ city }));
            expect(res.status).toBe(201);
        }
    });

    it("rejects Palghar — removed from the service area", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ city: "Palghar" }));

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
        expect(res.body.error.details.some((d) => d.field === "city")).toBe(true);
    });

    it("rejects unsupported cities", async () => {
        for (const city of ["Pune", "Nashik", "Virar"]) {
            const res = await request(app)
                .post("/api/bookings")
                .send(validBooking({ city }));
            expect(res.status).toBe(400);
            expect(res.body.error.details.some((d) => d.field === "city")).toBe(true);
        }
    });

    it("keeps locality free-form — legitimate localities in served cities still pass", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ city: "Thane", locality: "Bhayandar East" }));

        expect(res.status).toBe(201);
    });
});

// ===========================================================================
// M7: booking service integration — service lookup + service_id insertion.
// Unit tests use an injected query helper; no PostgreSQL connection needed.
// ===========================================================================
describe("bookingService.createBooking (M7 service integration)", () => {
    const bookingData = {
        name: "Tanvi Mhaskar",
        phone: "9876543210",
        email: "tanvi@example.com",
        service: "cockroach",
        address: "Flat 402, Green Residency, Near City Mall Road",
        locality: "Green Park",
        city: "Thane",
        pincode: "400607",
        preferredDate: "2030-01-01",
        preferredTime: "morning",
        message: "Cockroaches visible in the kitchen every night.",
    };

    function serviceRow(id) {
        return { rows: [{ id }], rowCount: 1 };
    }

    it("resolves services.id, inserts both service and service_id, and preserves the response shape", async () => {
        const queries = [];
        const query = vi
            .fn()
            .mockImplementation((sql, params) => {
                queries.push({ sql, params });
                if (sql.includes("FROM services")) {
                    return Promise.resolve(serviceRow(42));
                }
                return Promise.resolve({ rows: [{ id: 7, created_at: new Date("2026-01-01T00:00:00Z") }], rowCount: 1 });
            });
        const sendEmail = vi.fn().mockResolvedValue({ sent: false });
        const { createBooking } = createBookingService({ query, sendEmail });

        const result = await createBooking(bookingData);

        // 1) lookup: parameterized, uses data.service
        expect(queries[0].sql).toMatch(/FROM services/);
        expect(queries[0].params).toEqual(["cockroach"]);

        // 2) insert: BOTH the V1 snapshot and the FK
        expect(queries[1].sql).toMatch(/INSERT INTO bookings/);
        expect(queries[1].sql).toMatch(/service_id/);
        expect(queries[1].params[3]).toBe("cockroach");
        expect(queries[1].params[4]).toBe(42);
        // all pre-existing booking fields are still inserted
        expect(queries[1].params[0]).toBe(bookingData.name);
        expect(queries[1].params[5]).toBe(bookingData.address);
        expect(queries[1].params[11]).toBe(bookingData.message);

        // response shape unchanged
        expect(result).toEqual({ id: 7, createdAt: new Date("2026-01-01T00:00:00Z"), status: "pending" });

        // email stays fire-and-forget: called once, not awaited by createBooking
        expect(sendEmail).toHaveBeenCalledTimes(1);
        expect(sendEmail.mock.calls[0][0]).toMatchObject({ id: 7, service: "cockroach" });
    });

    it("fails safely and inserts nothing when the service code is not in the services table", async () => {
        const query = vi
            .fn()
            .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // lookup: no match
            .mockResolvedValue({ rows: [{ id: 7, created_at: new Date() }], rowCount: 1 });
        const sendEmail = vi.fn().mockResolvedValue({ sent: false });
        const { createBooking } = createBookingService({ query, sendEmail });

        await expect(createBooking(bookingData)).rejects.toThrow(/service code not found/i);

        // only the lookup ran — no booking insert, no email
        expect(query).toHaveBeenCalledTimes(1);
        expect(query.mock.calls[0][0]).toMatch(/FROM services/);
        expect(sendEmail).not.toHaveBeenCalled();
    });

    it("never exposes SQL or database internals in the not-found error", async () => {
        const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
        const { createBooking } = createBookingService({ query });

        let caught;
        try {
            await createBooking(bookingData);
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(Error);
        expect(JSON.stringify(caught.message)).not.toMatch(/SELECT|INSERT|\$\d|stack/i);
    });
});
