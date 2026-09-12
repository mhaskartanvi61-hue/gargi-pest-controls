import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { createPaymentService } from "../src/services/payment.service.js";
import { createRazorpayProvider } from "../src/services/providers/razorpay.provider.js";

/* ---------- in-memory payment DB mock ---------- */

function makeDb({ payments = [], bookingExists = true } = {}) {
    const rows = payments.map((p) => ({
        id: p.id,
        booking_id: p.booking_id,
        provider: "razorpay",
        provider_order_id: p.provider_order_id || null,
        provider_payment_id: p.provider_payment_id || null,
        amount_paise: 10000,
        currency: "INR",
        status: p.status || "pending",
        created_at: new Date("2026-01-01T00:00:00Z"),
        updated_at: new Date("2026-01-01T00:00:00Z"),
        paid_at: p.paid_at || null,
    }));

    function find(pred) {
        return rows.find(pred) || null;
    }

    const query = vi.fn().mockImplementation((sql, params) => {
        // booking lookup
        if (sql.includes("FROM bookings")) {
            return Promise.resolve(bookingExists ? { rows: [{ id: params[0], email: "tanvi@example.com" }], rowCount: 1 } : { rows: [], rowCount: 0 });
        }
        // open order for booking
        if (sql.includes("status IN ('pending', 'authorized')") && sql.includes("booking_id = $1")) {
            const row = find((p) => p.booking_id === params[0] && ["pending", "authorized"].includes(p.status));
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        // insert
        if (sql.includes("INSERT INTO payments")) {
            const row = {
                id: 99,
                booking_id: params[0],
                provider: params[1],
                provider_order_id: params[2],
                provider_payment_id: null,
                amount_paise: params[3],
                currency: params[4],
                status: "pending",
                created_at: new Date("2026-01-01T00:00:00Z"),
                updated_at: new Date("2026-01-01T00:00:00Z"),
                paid_at: null,
            };
            rows.push(row);
            return Promise.resolve({ rows: [row], rowCount: 1 });
        }
        // find by booking + order
        if (sql.includes("booking_id = $1 AND provider_order_id = $2")) {
            const row = find((p) => p.booking_id === params[0] && p.provider_order_id === params[1]);
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        // find by order
        if (sql.includes("provider_order_id = $1")) {
            const row = find((p) => p.provider_order_id === params[0]);
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        // guarded update — two param shapes:
        //   verify:  SET status = 'paid', provider_payment_id = $2 → [id, paymentId]
        //   webhook: SET status = $2, provider_payment_id = $3      → [id, status, paymentId]
        if (sql.includes("UPDATE payments")) {
            const row = find((p) => p.id === params[0]);
            if (row && ["pending", "authorized"].includes(row.status)) {
                if (sql.includes("status = 'paid'")) {
                    row.status = "paid";
                    row.provider_payment_id = params[1];
                    row.paid_at = new Date("2026-01-02T00:00:00Z");
                } else {
                    row.status = params[1];
                    row.provider_payment_id = params[2];
                    if (params[1] === "paid") row.paid_at = new Date("2026-01-02T00:00:00Z");
                }
                return Promise.resolve({ rows: [row], rowCount: 1 });
            }
            return Promise.resolve({ rows: [], rowCount: 0 });
        }
        // current by id
        if (sql.includes("WHERE id = $1")) {
            const row = find((p) => p.id === params[0]);
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
    });

    return { query, rows };
}

function makeProvider(overrides = {}) {
    return {
        name: "razorpay",
        createOrder: vi.fn().mockResolvedValue({ id: "order_test_123", amountPaise: 10000, currency: "INR" }),
        verifyPaymentSignature: vi.fn().mockReturnValue(true),
        verifyWebhookSignature: vi.fn().mockReturnValue(true),
        ...overrides,
    };
}

/* ---------- payment service tests ---------- */

describe("createOrderForBooking", () => {
    it("creates an order with the server-side amount and stores a pending payment", async () => {
        const db = makeDb();
        const provider = makeProvider();
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider, notifications });

        const order = await svc.createOrderForBooking(7);

        expect(provider.createOrder).toHaveBeenCalledWith({ amountPaise: 10000, currency: "INR", receipt: "booking_7" });
        expect(order).toMatchObject({ orderId: "order_test_123", amountPaise: 10000, currency: "INR", status: "pending" });
        expect(notifications).not.toHaveBeenCalled();
    });

    it("returns 404 for an unknown booking", async () => {
        const db = makeDb({ bookingExists: false });
        const svc = createPaymentService({ query: db.query, provider: makeProvider() });
        await expect(svc.createOrderForBooking(999)).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    });

    it("reuses an existing open order — never creates duplicates", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_existing", status: "pending" }] });
        const provider = makeProvider();
        const svc = createPaymentService({ query: db.query, provider });

        const order = await svc.createOrderForBooking(7);
        expect(order.orderId).toBe("order_existing");
        expect(provider.createOrder).not.toHaveBeenCalled();
        expect(db.rows.length).toBe(1);
    });

    it("surfaces PAYMENT_NOT_CONFIGURED when the gateway is not configured", async () => {
        const db = makeDb();
        const provider = createRazorpayProvider({ mode: "", keyId: "", keySecret: "" });
        const svc = createPaymentService({ query: db.query, provider });
        await expect(svc.createOrderForBooking(7)).rejects.toMatchObject({ code: "PAYMENT_NOT_CONFIGURED" });
    });

    it("maps provider network failure to PROVIDER_UNAVAILABLE", async () => {
        const db = makeDb();
        const provider = makeProvider({ createOrder: vi.fn().mockRejectedValue({ code: "PROVIDER_UNAVAILABLE", statusCode: 503 }) });
        const svc = createPaymentService({ query: db.query, provider });
        await expect(svc.createOrderForBooking(7)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
        // no payment row was created
        expect(db.rows.length).toBe(0);
    });
});

describe("verifyPayment", () => {
    it("verifies a valid signature and transitions pending → paid with notification", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const provider = makeProvider();
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider, notifications });

        const payment = await svc.verifyPayment({ bookingId: 7, orderId: "order_test_123", paymentId: "pay_test_1", signature: "sig" });

        expect(provider.verifyPaymentSignature).toHaveBeenCalledWith({ orderId: "order_test_123", paymentId: "pay_test_1", signature: "sig" });
        expect(payment.status).toBe("paid");
        expect(payment.providerPaymentId).toBe("pay_test_1");
        expect(notifications).toHaveBeenCalledWith({ bookingId: 7, type: "PAYMENT_SUCCESS", recipient: "tanvi@example.com" });
    });

    it("rejects an invalid signature — payment stays pending", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const provider = makeProvider({ verifyPaymentSignature: vi.fn().mockReturnValue(false) });
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider, notifications });

        await expect(
            svc.verifyPayment({ bookingId: 7, orderId: "order_test_123", paymentId: "pay_test_1", signature: "forged" })
        ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_SIGNATURE" });
        expect(db.rows[0].status).toBe("pending");
        expect(notifications).not.toHaveBeenCalled();
    });

    it("returns 404 when the order does not belong to the booking", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const svc = createPaymentService({ query: db.query, provider: makeProvider() });
        await expect(
            svc.verifyPayment({ bookingId: 8, orderId: "order_test_123", paymentId: "pay", signature: "sig" })
        ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    });

    it("is idempotent: verifying an already-paid payment does not downgrade or re-notify", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "paid", provider_payment_id: "pay_orig", paid_at: new Date("2026-01-02T00:00:00Z") }] });
        const provider = makeProvider();
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider, notifications });

        const payment = await svc.verifyPayment({ bookingId: 7, orderId: "order_test_123", paymentId: "pay_again", signature: "sig" });

        expect(payment.status).toBe("paid");
        expect(payment.providerPaymentId).toBe("pay_orig");
        expect(notifications).not.toHaveBeenCalled();
    });
});

/* ---------- payment API tests ---------- */

describe("POST /api/payments/orders", () => {
    it("creates an order for a valid booking", async () => {
        const service = { createOrderForBooking: vi.fn().mockResolvedValue({ paymentId: 1, orderId: "order_test_1", amountPaise: 10000, currency: "INR", status: "pending" }) };
        const app = buildApp({ paymentService: service });

        const res = await request(app).post("/api/payments/orders").send({ bookingId: 7 });
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.order.orderId).toBe("order_test_1");
        expect(service.createOrderForBooking).toHaveBeenCalledWith(7);
        expect(JSON.stringify(res.body)).not.toMatch(/secret|key|password|token/i);
    });

    it("rejects invalid booking ids with 400", async () => {
        const app = buildApp({ paymentService: { createOrderForBooking: vi.fn() } });
        for (const body of [{}, { bookingId: "abc" }, { bookingId: -1 }]) {
            const res = await request(app).post("/api/payments/orders").send(body);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("VALIDATION_ERROR");
        }
    });

    it("maps unknown booking to 404 and unconfigured gateway to 503 safely", async () => {
        const service = {
            createOrderForBooking: vi.fn().mockImplementation((id) => {
                if (id === 999) { const e = new Error("Booking not found"); e.statusCode = 404; e.code = "NOT_FOUND"; throw e; }
                const e = new Error("x"); e.statusCode = 503; e.code = "PAYMENT_NOT_CONFIGURED"; throw e;
            }),
        };
        const app = buildApp({ paymentService: service });

        const missing = await request(app).post("/api/payments/orders").send({ bookingId: 999 });
        expect(missing.status).toBe(404);
        expect(missing.body.error.code).toBe("NOT_FOUND");

        const unconfigured = await request(app).post("/api/payments/orders").send({ bookingId: 1 });
        expect(unconfigured.status).toBe(503);
        expect(unconfigured.body.error.code).toBe("PAYMENT_NOT_CONFIGURED");
        expect(JSON.stringify(unconfigured.body)).not.toMatch(/stack|secret|key/i);
    });
});

describe("POST /api/payments/verify", () => {
    it("verifies a payment and returns the paid state", async () => {
        const service = { verifyPayment: vi.fn().mockResolvedValue({ id: 5, bookingId: 7, status: "paid", provider: "razorpay", amountPaise: 10000, currency: "INR" }) };
        const app = buildApp({ paymentService: service });

        const res = await request(app)
            .post("/api/payments/verify")
            .send({ bookingId: 7, orderId: "order_test_1", paymentId: "pay_test_1", signature: "sig" });
        expect(res.status).toBe(200);
        expect(res.body.payment.status).toBe("paid");
        expect(service.verifyPayment).toHaveBeenCalledWith({ bookingId: 7, orderId: "order_test_1", paymentId: "pay_test_1", signature: "sig" });
    });

    it("rejects missing verification fields with 400", async () => {
        const app = buildApp({ paymentService: { verifyPayment: vi.fn() } });
        const res = await request(app).post("/api/payments/verify").send({ bookingId: 7 });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
    });

    it("maps invalid signature to 400 INVALID_SIGNATURE", async () => {
        const service = {
            verifyPayment: vi.fn().mockImplementation(() => {
                const e = new Error("Payment verification failed");
                e.statusCode = 400;
                e.code = "INVALID_SIGNATURE";
                throw e;
            }),
        };
        const app = buildApp({ paymentService: service });
        const res = await request(app)
            .post("/api/payments/verify")
            .send({ bookingId: 7, orderId: "o", paymentId: "p", signature: "bad" });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("INVALID_SIGNATURE");
    });
});

describe("payment API security", () => {
    it("exposes no secrets in any payment response", async () => {
        const service = {
            createOrderForBooking: vi.fn().mockResolvedValue({ paymentId: 1, orderId: "order_test_1", amountPaise: 10000, currency: "INR", status: "pending" }),
            verifyPayment: vi.fn().mockResolvedValue({ id: 1, status: "paid" }),
        };
        const app = buildApp({ paymentService: service });

        const created = await request(app).post("/api/payments/orders").send({ bookingId: 7 });
        const verified = await request(app).post("/api/payments/verify").send({ bookingId: 7, orderId: "o", paymentId: "p", signature: "s" });
        for (const res of [created, verified]) {
            expect(JSON.stringify(res.body)).not.toMatch(/secret|key_id|key_secret|webhook|password|postgres|scrypt/i);
        }
    });

    it("has no public payment-management endpoint (admin-only data stays protected)", async () => {
        const app = buildApp({});
        const list = await request(app).get("/api/payments");
        const admin = await request(app).get("/api/admin/payments");
        expect(list.status).toBe(404);
        expect(admin.status).toBe(401); // admin paths require JWT
    });
});