import { describe, it, expect, vi } from "vitest";
import crypto from "node:crypto";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { createPaymentService } from "../src/services/payment.service.js";
import { createRazorpayProvider } from "../src/services/providers/razorpay.provider.js";

const WEBHOOK_SECRET = "test-webhook-secret-not-real-123456";
const KEY_SECRET = "test-key-secret-not-real-123456";
const KEY_ID = "rzp_test_keyid";

function hmac(data, secret) {
    return crypto.createHmac("sha256", secret).update(data).digest("hex");
}

function makeDb({ payments = [] } = {}) {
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

    const find = (pred) => rows.find(pred) || null;

    const query = vi.fn().mockImplementation((sql, params) => {
        if (sql.includes("FROM bookings")) {
            return Promise.resolve({ rows: [{ id: params[0], email: "tanvi@example.com" }], rowCount: 1 });
        }
        if (sql.includes("booking_id = $1 AND provider_order_id = $2")) {
            const row = find((p) => p.booking_id === params[0] && p.provider_order_id === params[1]);
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        if (sql.includes("provider_order_id = $1")) {
            const row = find((p) => p.provider_order_id === params[0]);
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        // guarded update — verify path uses a literal 'paid' status
        // (params = [id, paymentId]); webhook path uses $2 status
        // (params = [id, status, paymentId]).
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
        if (sql.includes("WHERE id = $1")) {
            const row = find((p) => p.id === params[0]);
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
    });

    return { query, rows };
}

function realProvider() {
    return createRazorpayProvider({
        mode: "test",
        keyId: KEY_ID,
        keySecret: KEY_SECRET,
        webhookSecret: WEBHOOK_SECRET,
    });
}

function capturedEvent(paymentId = "pay_test_1", overrides = {}) {
    return {
        entity: "event",
        event: "payment.captured",
        payload: {
            payment: {
                entity: {
                    id: paymentId,
                    order_id: "order_test_123",
                    amount: 10000,
                    currency: "INR",
                    status: "captured",
                    ...overrides,
                },
            },
        },
    };
}

function failedEvent(paymentId = "pay_test_1") {
    return {
        entity: "event",
        event: "payment.failed",
        payload: {
            payment: {
                entity: {
                    id: paymentId,
                    order_id: "order_test_123",
                    amount: 10000,
                    currency: "INR",
                    status: "failed",
                },
            },
        },
    };
}

function sign(rawBody) {
    return hmac(rawBody, WEBHOOK_SECRET);
}

/* ---------- service-level webhook processing ---------- */

describe("handleWebhook — signature & validation", () => {
    it("processes a valid payment.captured webhook → paid + PAYMENT_SUCCESS notification", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications });

        const rawBody = JSON.stringify(capturedEvent());
        const result = await svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) });

        expect(result).toMatchObject({ processed: true, transitioned: true, status: "paid" });
        expect(db.rows[0].status).toBe("paid");
        expect(db.rows[0].provider_payment_id).toBe("pay_test_1");
        expect(notifications).toHaveBeenCalledWith({ bookingId: 7, type: "PAYMENT_SUCCESS", recipient: "tanvi@example.com" });
    });

    it("rejects an invalid signature with 401", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications: vi.fn() });

        const rawBody = JSON.stringify(capturedEvent());
        await expect(
            svc.handleWebhook({ rawBody, signature: hmac(rawBody, "wrong-secret"), event: JSON.parse(rawBody) })
        ).rejects.toMatchObject({ statusCode: 401, code: "INVALID_WEBHOOK_SIGNATURE" });
        expect(db.rows[0].status).toBe("pending");
    });

    it("rejects a missing signature with 401", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications: vi.fn() });

        const rawBody = JSON.stringify(capturedEvent());
        await expect(
            svc.handleWebhook({ rawBody, signature: "", event: JSON.parse(rawBody) })
        ).rejects.toMatchObject({ statusCode: 401, code: "INVALID_WEBHOOK_SIGNATURE" });
    });

    it("rejects malformed payloads safely", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications: vi.fn() });

        const rawBody = JSON.stringify({ entity: "not-an-event" });
        await expect(
            svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) })
        ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_WEBHOOK_PAYLOAD" });

        const rawBody2 = JSON.stringify({ entity: "event", event: "payment.captured", payload: {} });
        await expect(
            svc.handleWebhook({ rawBody: rawBody2, signature: sign(rawBody2), event: JSON.parse(rawBody2) })
        ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_WEBHOOK_PAYLOAD" });
    });

    it("ignores unsupported events without touching the payment", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications: vi.fn() });

        const rawBody = JSON.stringify({ entity: "event", event: "order.paid", payload: { payment: { entity: { id: "p", order_id: "order_test_123", amount: 10000, currency: "INR" } } } });
        const result = await svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) });
        expect(result.ignored).toBe(true);
        expect(db.rows[0].status).toBe("pending");
    });

    it("returns 404 for an unknown order", async () => {
        const db = makeDb({ payments: [] });
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications: vi.fn() });

        const rawBody = JSON.stringify(capturedEvent());
        await expect(
            svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) })
        ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    });

    it("rejects amount mismatches — server-side amount is authoritative", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications: vi.fn() });

        const rawBody = JSON.stringify(capturedEvent("pay_test_1", { amount: 1 }));
        await expect(
            svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) })
        ).rejects.toMatchObject({ statusCode: 400, code: "AMOUNT_MISMATCH" });
        expect(db.rows[0].status).toBe("pending");
    });

    it("rejects currency mismatches", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications: vi.fn() });

        const rawBody = JSON.stringify(capturedEvent("pay_test_1", { currency: "USD" }));
        await expect(
            svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) })
        ).rejects.toMatchObject({ statusCode: 400, code: "CURRENCY_MISMATCH" });
    });

    it("processes payment.failed → failed + PAYMENT_FAILED notification", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications });

        const rawBody = JSON.stringify(failedEvent());
        const result = await svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) });

        expect(result.status).toBe("failed");
        expect(db.rows[0].status).toBe("failed");
        expect(notifications).toHaveBeenCalledWith({ bookingId: 7, type: "PAYMENT_FAILED", recipient: "tanvi@example.com" });
    });
});

/* ---------- idempotency ---------- */

describe("handleWebhook — idempotency", () => {
    it("duplicate success webhooks cause exactly one transition and one notification", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications });

        const rawBody = JSON.stringify(capturedEvent());
        const event = JSON.parse(rawBody);
        const first = await svc.handleWebhook({ rawBody, signature: sign(rawBody), event });
        const second = await svc.handleWebhook({ rawBody, signature: sign(rawBody), event });

        expect(first.transitioned).toBe(true);
        expect(second.transitioned).toBe(false);
        expect(second.status).toBe("paid");
        expect(notifications).toHaveBeenCalledTimes(1);
    });

    it("never downgrades an already-paid payment (late failed webhook is a no-op)", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "paid", provider_payment_id: "pay_orig", paid_at: new Date("2026-01-02T00:00:00Z") }] });
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider: realProvider(), notifications });

        const rawBody = JSON.stringify(failedEvent("pay_late"));
        const result = await svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) });

        expect(result.transitioned).toBe(false);
        expect(result.status).toBe("paid");
        expect(db.rows[0].status).toBe("paid");
        expect(db.rows[0].provider_payment_id).toBe("pay_orig");
        expect(notifications).not.toHaveBeenCalled();
    });

    it("repeated verification + webhook still yield one paid state", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const notifications = vi.fn();
        const provider = realProvider();
        const svc = createPaymentService({ query: db.query, provider, notifications });

        // frontend callback first
        await svc.verifyPayment({ bookingId: 7, orderId: "order_test_123", paymentId: "pay_test_1", signature: hmac("order_test_123|pay_test_1", KEY_SECRET) });
        // then the provider webhook arrives
        const rawBody = JSON.stringify(capturedEvent("pay_test_1"));
        const result = await svc.handleWebhook({ rawBody, signature: sign(rawBody), event: JSON.parse(rawBody) });

        expect(result.transitioned).toBe(false);
        expect(result.status).toBe("paid");
        expect(db.rows[0].status).toBe("paid");
        expect(notifications).toHaveBeenCalledTimes(1);
    });
});

/* ---------- HTTP layer ---------- */

describe("POST /api/payments/webhook/razorpay (HTTP)", () => {
    function buildWebhookApp(db) {
        const notifications = vi.fn();
        const paymentService = createPaymentService({ query: db.query, provider: realProvider(), notifications });
        return { app: buildApp({ paymentService }), notifications };
    }

    it("accepts a valid signed webhook and returns 200", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const { app } = buildWebhookApp(db);

        const rawBody = JSON.stringify(capturedEvent());
        const res = await request(app)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", sign(rawBody))
            .send(rawBody);

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.transitioned).toBe(true);
        expect(JSON.stringify(res.body)).not.toMatch(/secret|key|password|token/i);
    });

    it("rejects a webhook with an invalid signature (401)", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const { app } = buildWebhookApp(db);

        const rawBody = JSON.stringify(capturedEvent());
        const res = await request(app)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", hmac(rawBody, "wrong"))
            .send(rawBody);

        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("INVALID_WEBHOOK_SIGNATURE");
        expect(db.rows[0].status).toBe("pending");
    });

    it("rejects a webhook with a missing signature (401)", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const { app } = buildWebhookApp(db);

        const rawBody = JSON.stringify(capturedEvent());
        const res = await request(app)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .send(rawBody);

        expect(res.status).toBe(401);
    });

    it("rejects malformed JSON with 400 and never touches the payment", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const { app } = buildWebhookApp(db);

        const rawBody = '{"entity": "event", broken';
        const res = await request(app)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", sign(rawBody))
            .send(rawBody);

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe("INVALID_WEBHOOK_PAYLOAD");
        expect(res.body.error.message).not.toMatch(/SyntaxError|JSON.parse/i);
        expect(db.rows[0].status).toBe("pending");
    });

    it("duplicate webhooks over HTTP both return 200 with one transition", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const { app } = buildWebhookApp(db);

        const rawBody = JSON.stringify(capturedEvent());
        const headers = { "Content-Type": "application/json", "x-razorpay-signature": sign(rawBody) };
        const first = await request(app).post("/api/payments/webhook/razorpay").set(headers).send(rawBody);
        const second = await request(app).post("/api/payments/webhook/razorpay").set(headers).send(rawBody);

        expect(first.status).toBe(200);
        expect(first.body.transitioned).toBe(true);
        expect(second.status).toBe(200);
        expect(second.body.transitioned).toBe(false);
        expect(second.body.status).toBe("paid");
    });

    it("unknown orders are rejected with 404", async () => {
        const db = makeDb({ payments: [] });
        const { app } = buildWebhookApp(db);

        const rawBody = JSON.stringify(capturedEvent());
        const res = await request(app)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", sign(rawBody))
            .send(rawBody);

        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("webhook responses never leak secrets, SQL or stacks", async () => {
        const db = makeDb({ payments: [{ id: 5, booking_id: 7, provider_order_id: "order_test_123", status: "pending" }] });
        const { app } = buildWebhookApp(db);

        const rawBody = JSON.stringify(capturedEvent());
        const res = await request(app)
            .post("/api/payments/webhook/razorpay")
            .set("Content-Type", "application/json")
            .set("x-razorpay-signature", sign(rawBody))
            .send(rawBody);
        expect(JSON.stringify(res.body)).not.toMatch(/secret|key_id|key_secret|webhook_secret|password|postgres|SELECT|UPDATE|stack|at \//i);
    });
});