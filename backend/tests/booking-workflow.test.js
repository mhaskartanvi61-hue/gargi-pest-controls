/**
 * Phase G1/G2 — booking workflow classification tests (server authority).
 *
 * The quotation-required rule is derived ONLY from the stored booking mode:
 *   residential (1RK / 1BHK / 2BHK / 3BHK / Bungalow / other) → direct service
 *   commercial  (Building / Society / School / Company / other) → quotation
 *
 * Also verifies the admin booking API attaches the classification, so the
 * dashboard can only reflect it, never decide it.
 */
import { describe, it, expect, vi } from "vitest";
import {
    requiresQuotation,
    workflowFor,
    QUOTATION_REQUIRED_MODES,
} from "../src/services/booking-workflow.service.js";
import { createAdminBookingService } from "../src/services/admin-booking.service.js";

describe("booking workflow classification (Phase G1)", () => {
    it("residential property types use the direct service workflow", () => {
        for (const propertyType of ["1rk", "1bhk", "2bhk", "3bhk", "bungalow", "other", undefined]) {
            const booking = { booking_mode: "residential", property_type: propertyType };
            expect(requiresQuotation(booking)).toBe(false);
            expect(workflowFor(booking)).toBe("direct");
        }
    });

    it("commercial premises require the quotation workflow", () => {
        for (const orgType of ["building", "society", "school", "company", "other"]) {
            const booking = { booking_mode: "commercial", org_type: orgType };
            expect(requiresQuotation(booking)).toBe(true);
            expect(workflowFor(booking)).toBe("quotation");
        }
    });

    it("mode-less / legacy / unknown modes default to the direct workflow", () => {
        expect(requiresQuotation({})).toBe(false);
        expect(requiresQuotation(null)).toBe(false);
        expect(requiresQuotation(undefined)).toBe(false);
        expect(requiresQuotation({ booking_mode: "unknown" })).toBe(false);
        expect(workflowFor({ booking_mode: "unknown" })).toBe("direct");
    });

    it("only the commercial mode is quotation-required", () => {
        expect(QUOTATION_REQUIRED_MODES).toEqual(["commercial"]);
    });
});

describe("admin booking rows expose the classification (Phase G1/G2)", () => {
    function makeQuery(row) {
        return vi.fn().mockImplementation((sql) => {
            if (sql.includes("FROM bookings b")) return Promise.resolve({ rows: [row] });
            return Promise.resolve({ rows: [] });
        });
    }

    it("marks a commercial booking as quotation-required", async () => {
        const svc = createAdminBookingService({
            query: makeQuery({ id: 1, booking_mode: "commercial", org_type: "society", confirmed_date: null }),
        });
        const booking = await svc.getBookingById(1);
        expect(booking.requires_quotation).toBe(true);
        expect(booking.workflow).toBe("quotation");
    });

    it("marks a residential booking as direct (no quotation)", async () => {
        const svc = createAdminBookingService({
            query: makeQuery({ id: 2, booking_mode: "residential", property_type: "2bhk", confirmed_date: null }),
        });
        const booking = await svc.getBookingById(2);
        expect(booking.requires_quotation).toBe(false);
        expect(booking.workflow).toBe("direct");
    });

    it("classifies list rows too", async () => {
        const query = vi.fn().mockImplementation((sql) => {
            if (sql.includes("count(*)")) return Promise.resolve({ rows: [{ total: 1 }] });
            return Promise.resolve({
                rows: [{ id: 3, booking_mode: "commercial", confirmed_date: null }],
            });
        });
        const svc = createAdminBookingService({ query });
        const { bookings } = await svc.listBookings({ limit: 20, offset: 0 });
        expect(bookings[0].requires_quotation).toBe(true);
        expect(bookings[0].workflow).toBe("quotation");
    });
});
