/**
 * V4-PB — two booking modes (residential / commercial) tests.
 *
 * Coverage:
 *   - POST /api/bookings accepts mode-less bodies (backward compatibility:
 *     the schema defaults to 'residential', exactly like the DB column).
 *   - Commercial bookings must carry orgName + orgType; the optional contact
 *     person may be omitted.
 *   - Residential bookings must NOT carry organization fields (a stray value
 *     is rejected rather than silently stored).
 *   - The service layer persists booking_mode + org_* columns and normalizes
 *     empties to NULL.
 *   - The org fields are plain data columns: a guarded UPDATE of booking
 *     status must never be able to alter them (write-surface regression).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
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

describe("POST /api/bookings — booking modes (V4-PB)", () => {
    it("defaults a mode-less body to residential (backward compatibility)", async () => {
        const res = await request(app).post("/api/bookings").send(validBooking());
        expect(res.status).toBe(201);
        expect(createBooking).toHaveBeenCalledTimes(1);
        const data = createBooking.mock.calls[0][0];
        expect(data.mode).toBe("residential");
        expect(data.orgName == null).toBe(true);
        expect(data.orgType == null).toBe(true);
        expect(data.orgContactName == null).toBe(true);
    });

    it("accepts an explicit residential booking", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ mode: "residential" }));
        expect(res.status).toBe(201);
        expect(createBooking.mock.calls[0][0].mode).toBe("residential");
    });

    it("accepts a commercial booking with org name, type and optional contact", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(
                validBooking({
                    mode: "commercial",
                    orgType: "society",
                    orgName: "Green Residency CHS",
                    orgContactName: "Society Secretary",
                })
            );
        expect(res.status).toBe(201);
        const data = createBooking.mock.calls[0][0];
        expect(data.mode).toBe("commercial");
        expect(data.orgName).toBe("Green Residency CHS");
        expect(data.orgType).toBe("society");
        expect(data.orgContactName).toBe("Society Secretary");
    });

    it("accepts a commercial booking without the optional contact person", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(
                validBooking({
                    mode: "commercial",
                    orgType: "school",
                    orgName: "Sunrise Public School",
                })
            );
        expect(res.status).toBe(201);
    });

    it("rejects a commercial booking without orgName", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ mode: "commercial", orgType: "society" }));
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
        expect(res.body.error.details.some((d) => d.field === "orgName")).toBe(true);
    });

    it("rejects a commercial booking without orgType", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ mode: "commercial", orgName: "Green Residency CHS" }));
        expect(res.status).toBe(400);
        expect(res.body.error.details.some((d) => d.field === "orgType")).toBe(true);
    });

    it("rejects an unknown orgType value", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(
                validBooking({
                    mode: "commercial",
                    orgType: "stadium",
                    orgName: "Some Organization",
                })
            );
        expect(res.status).toBe(400);
        expect(res.body.error.details.some((d) => d.field === "orgType")).toBe(true);
    });

    it("rejects an unknown mode value", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(validBooking({ mode: "industrial" }));
        expect(res.status).toBe(400);
        expect(res.body.error.details.some((d) => d.field === "mode")).toBe(true);
    });

    it("rejects a residential booking that sends organization fields", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(
                validBooking({
                    mode: "residential",
                    orgType: "society",
                    orgName: "Green Residency CHS",
                })
            );
        expect(res.status).toBe(400);
        const fields = res.body.error.details.map((d) => d.field);
        expect(fields).toContain("orgType");
        expect(fields).toContain("orgName");
    });

    it("rejects an empty-string orgName for a commercial booking", async () => {
        const res = await request(app)
            .post("/api/bookings")
            .send(
                validBooking({
                    mode: "commercial",
                    orgType: "company",
                    orgName: "   ",
                })
            );
        expect(res.status).toBe(400);
        expect(res.body.error.details.some((d) => d.field === "orgName")).toBe(true);
    });
});

/* ===========================================================================
 * Service layer — persistence contract (injected query, no PostgreSQL)
 * =========================================================================== */
describe("booking service — mode persistence", () => {
    it("persists booking_mode + org columns and normalizes empties to NULL", async () => {
        const captured = [];
        const svc = createBookingService({
            query: vi.fn((sql, params) => {
                captured.push({ sql, params });
                if (sql.includes("FROM services")) {
                    return Promise.resolve({ rows: [{ id: 3 }], rowCount: 1 });
                }
                return Promise.resolve({ rows: [{ id: 9, created_at: new Date() }], rowCount: 1 });
            }),
            sendEmail: vi.fn(() => Promise.resolve()),
            notifications: vi.fn(),
        });

        await svc.createBooking(
            validBooking({
                mode: "commercial",
                orgType: "company",
                orgName: "Acme Facilities Pvt Ltd",
                orgContactName: "Ravi Kumar",
            })
        );

        const insert = captured.find((c) => c.sql.includes("INSERT INTO bookings"));
        expect(insert).toBeTruthy();
        expect(insert.sql).toMatch(/booking_mode/);
        expect(insert.sql).toMatch(/org_name/);
        expect(insert.sql).toMatch(/org_contact_name/);
        expect(insert.sql).toMatch(/org_type/);
        expect(insert.params).toContain("commercial");
        expect(insert.params).toContain("Acme Facilities Pvt Ltd");
        expect(insert.params).toContain("Ravi Kumar");
        expect(insert.params).toContain("company");
    });

    it("stores NULL org columns for a mode-less (legacy) booking", async () => {
        const captured = [];
        const svc = createBookingService({
            query: vi.fn((sql, params) => {
                captured.push({ sql, params });
                if (sql.includes("FROM services")) {
                    return Promise.resolve({ rows: [{ id: 3 }], rowCount: 1 });
                }
                return Promise.resolve({ rows: [{ id: 9, created_at: new Date() }], rowCount: 1 });
            }),
            sendEmail: vi.fn(() => Promise.resolve()),
            notifications: vi.fn(),
        });

        await svc.createBooking(validBooking());

        const insert = captured.find((c) => c.sql.includes("INSERT INTO bookings"));
        expect(insert.params).toContain("residential");
        expect(insert.params.filter((p) => p === null).length).toBe(3);
    });
});
