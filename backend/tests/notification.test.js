import { describe, it, expect, vi } from "vitest";
import { createNotificationService, NOTIFICATION_TYPES } from "../src/services/notification.service.js";
import { createBookingService } from "../src/services/booking.service.js";
import { createAdminBookingService } from "../src/services/admin-booking.service.js";

function makeQuery(rowsByPattern) {
    return vi.fn().mockImplementation((sql, params) => {
        for (const [pattern, rows] of rowsByPattern) {
            if (sql.includes(pattern)) {
                return Promise.resolve({ rows, rowCount: rows.length });
            }
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
    });
}

describe("notification service — record lifecycle", () => {
    it("creates a pending notification record before any provider attempt", async () => {
        const query = makeQuery([
            ["INSERT INTO notifications", [{ id: 1, booking_id: 7, type: "BOOKING_CREATED", channel: "log", recipient: "a@b.com", status: "pending" }]],
        ]);
        const service = createNotificationService({ query });
        const record = await service.createRecord({ bookingId: 7, type: "BOOKING_CREATED", channel: "log", recipient: "a@b.com" });
        expect(record.status).toBe("pending");
        expect(query.mock.calls[0][1]).toEqual([7, "BOOKING_CREATED", "log", "a@b.com"]);
    });

    it("marks a notification SENT only when the provider confirms delivery", async () => {
        const query = makeQuery([
            ["INSERT INTO notifications", [{ id: 1, booking_id: 7, type: "BOOKING_CREATED", channel: "log", recipient: "a@b.com", status: "pending" }]],
            ["UPDATE notifications", [{ id: 1 }]],
        ]);
        const provider = { name: "log", send: vi.fn().mockResolvedValue({ ok: true, message: "logged" }) };
        const service = createNotificationService({ query, providerFor: () => provider });

        await service.dispatch({ id: 1, booking_id: 7, type: "BOOKING_CREATED", channel: "log", recipient: "a@b.com" });

        expect(provider.send).toHaveBeenCalledTimes(1);
        const [sql, params] = query.mock.calls.find((c) => c[0].includes("UPDATE notifications"));
        expect(params[1]).toBe("sent");
        expect(params[2]).toBe("log");
    });

    it("marks a notification FAILED when the provider reports failure", async () => {
        const query = makeQuery([
            ["UPDATE notifications", [{ id: 1 }]],
        ]);
        const provider = { name: "email", send: vi.fn().mockResolvedValue({ ok: false, reason: "email notifications not configured" }) };
        const service = createNotificationService({ query, providerFor: () => provider });

        await service.dispatch({ id: 1, booking_id: 7, type: "BOOKING_CONFIRMED", channel: "email", recipient: "a@b.com" });

        const [sql, params] = query.mock.calls[0];
        expect(params[1]).toBe("failed");
        expect(params[2]).toBe("email");
        expect(params[3]).toMatch(/not configured/);
    });

    it("marks a notification FAILED when the provider throws", async () => {
        const query = makeQuery([["UPDATE notifications", [{ id: 1 }]]]);
        const provider = { name: "email", send: vi.fn().mockRejectedValue(new Error("smtp down")) };
        const service = createNotificationService({ query, providerFor: () => provider });

        await service.dispatch({ id: 1, booking_id: 7, type: "BOOKING_CREATED", channel: "email", recipient: "a@b.com" });

        const params = query.mock.calls[0][1];
        expect(params[1]).toBe("failed");
        expect(params[3]).toBe("provider error");
    });

    it("enqueue is fire-and-forget: DB/provider failures never throw to the caller", async () => {
        const query = vi.fn().mockRejectedValue(new Error("db down"));
        const service = createNotificationService({ query });
        // Returns synchronously (never a rejected promise); the internal chain
        // is caught, so no unhandled rejection can surface.
        expect(service.enqueue({ bookingId: 7, type: "BOOKING_CREATED", recipient: "a@b.com" })).toBeUndefined();
        await new Promise((r) => setTimeout(r, 20));
    });

    it("supports exactly the approved event types (V4-P1 lifecycle + V4-P2 quotations + V4-P4 invoices + V4-P5 reminders + G4 quotation reminders)", () => {
        expect(NOTIFICATION_TYPES.sort()).toEqual(
            [
                "BOOKING_CANCELLED",
                "BOOKING_COMPLETED",
                "BOOKING_CONFIRMED",
                "BOOKING_CREATED",
                "BOOKING_ASSIGNED",
                "BOOKING_IN_PROGRESS",
                "PAYMENT_FAILED",
                "PAYMENT_SUCCESS",
                "QUOTE_ACCEPTED",
                "QUOTE_EXPIRED",
                "QUOTE_REJECTED",
                "QUOTE_SENT",
                "INVOICE_GENERATED",
                "SERVICE_UPCOMING",
                "SERVICE_DUE",
                "SERVICE_OVERDUE",
                "PLAN_EXPIRING",
                "PLAN_RENEWAL",
                "QUOTE_REMINDER",
                "QUOTE_PAYMENT_REMINDER",
            ].sort()
        );
    });

    it("message copy never contains secrets or unnecessary PII", () => {
        const service = createNotificationService({ query: vi.fn() });
        for (const type of NOTIFICATION_TYPES) {
            const text = service.textFor(type, 42);
            const subject = service.subjectFor(type);
            for (const bad of ["password", "jwt", "secret", "token", "database", "postgres", "scrypt"]) {
                expect(text.toLowerCase()).not.toContain(bad);
                expect(subject.toLowerCase()).not.toContain(bad);
            }
        }
    });
});

describe("booking hooks — notifications never break the booking", () => {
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

    it("createBooking enqueues BOOKING_CREATED with the customer email", async () => {
        const query = vi.fn().mockImplementation((sql) => {
            if (sql.includes("FROM services")) return Promise.resolve({ rows: [{ id: 42 }], rowCount: 1 });
            return Promise.resolve({ rows: [{ id: 7, created_at: new Date("2026-01-01T00:00:00Z") }], rowCount: 1 });
        });
        const notifications = vi.fn();
        const { createBooking } = createBookingService({ query, sendEmail: vi.fn().mockResolvedValue({ sent: false }), notifications });

        const result = await createBooking(bookingData);
        expect(result.id).toBe(7);
        expect(notifications).toHaveBeenCalledWith({
            bookingId: 7,
            type: "BOOKING_CREATED",
            recipient: "tanvi@example.com",
        });
    });

    it("a throwing notification enqueue does not fail booking creation", async () => {
        const query = vi.fn().mockImplementation((sql) => {
            if (sql.includes("FROM services")) return Promise.resolve({ rows: [{ id: 42 }], rowCount: 1 });
            return Promise.resolve({ rows: [{ id: 7, created_at: new Date() }], rowCount: 1 });
        });
        const notifications = vi.fn().mockImplementation(() => {
            throw new Error("notification service exploded");
        });
        const { createBooking } = createBookingService({ query, sendEmail: vi.fn().mockResolvedValue({ sent: false }), notifications });

        await expect(createBooking(bookingData)).resolves.toMatchObject({ id: 7, status: "pending" });
    });

    it("updateBookingStatus enqueues lifecycle notifications for valid transitions", async () => {
        const cases = [
            ["pending", "confirmed", "BOOKING_CONFIRMED"],
            ["confirmed", "assigned", "BOOKING_ASSIGNED"],
            ["assigned", "in_progress", "BOOKING_IN_PROGRESS"],
            ["in_progress", "completed", "BOOKING_COMPLETED"],
            ["assigned", "cancelled", "BOOKING_CANCELLED"],
        ];
        for (const [current, target, type] of cases) {
            const query = vi.fn().mockImplementation((sql) => {
                if (sql.includes("SELECT status FROM bookings")) return Promise.resolve({ rows: [{ status: current }], rowCount: 1 });
                if (sql.includes("UPDATE bookings")) return Promise.resolve({ rows: [{ id: 7, status: target, created_at: new Date(), updated_at: new Date() }], rowCount: 1 });
                if (sql.includes("SELECT email FROM bookings")) return Promise.resolve({ rows: [{ email: "tanvi@example.com" }], rowCount: 1 });
                return Promise.resolve({ rows: [], rowCount: 0 });
            });
            const notifications = vi.fn();
            const svc = createAdminBookingService({ query, notifications });

            const row = await svc.updateBookingStatus(7, target);
            expect(row.status).toBe(target);
            expect(notifications).toHaveBeenCalledWith({ bookingId: 7, type, recipient: "tanvi@example.com" });
        }
    });

    it("setting pending is rejected as an invalid transition and never notifies", async () => {
        const query = vi.fn().mockImplementation((sql) => {
            if (sql.includes("SELECT status FROM bookings")) return Promise.resolve({ rows: [{ status: "pending" }], rowCount: 1 });
            return Promise.resolve({ rows: [], rowCount: 0 });
        });
        const notifications = vi.fn();
        const svc = createAdminBookingService({ query, notifications });

        await expect(svc.updateBookingStatus(7, "pending")).rejects.toMatchObject({
            statusCode: 409,
            code: "INVALID_STATUS_TRANSITION",
        });
        expect(notifications).not.toHaveBeenCalled();
        // Only the transition check ran — the UPDATE was never issued.
        expect(query).toHaveBeenCalledTimes(1);
    });

    it("updateBookingStatus notification failure never fails the status update", async () => {
        const query = vi.fn().mockImplementation((sql) => {
            if (sql.includes("SELECT status FROM bookings")) return Promise.resolve({ rows: [{ status: "pending" }], rowCount: 1 });
            if (sql.includes("UPDATE bookings")) return Promise.resolve({ rows: [{ id: 7, status: "confirmed" }], rowCount: 1 });
            if (sql.includes("SELECT email FROM bookings")) return Promise.reject(new Error("db down"));
            return Promise.resolve({ rows: [], rowCount: 0 });
        });
        const notifications = vi.fn();
        const svc = createAdminBookingService({ query, notifications });

        await expect(svc.updateBookingStatus(7, "confirmed")).resolves.toMatchObject({ status: "confirmed" });
        expect(notifications).not.toHaveBeenCalled();
    });
});