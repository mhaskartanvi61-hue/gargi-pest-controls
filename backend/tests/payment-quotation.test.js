/**
 * V4-P6 quotation-linked payment tests — the money chain core.
 *
 * Covers (spec Phase 10 B/C/D/F at unit level; A/G live in db-e2e.test.js):
 *   B. Payment order  — pay token accepted, quotation amount used, browser
 *      amount cannot override, quotation/booking linkage server-derived,
 *      invalid/non-payable quotations rejected, quotation_id stored.
 *   C. Security       — malformed/unknown tokens uniform 404, strict schema
 *      (no amount fields), order payload exposes no internal ids.
 *   D. Verification   — valid success (+ exactly one invoice), invalid
 *      signature, wrong amount, wrong currency, duplicate verification safe.
 *   F. Invoice        — invoice service invoked exactly once per successful
 *      transition; duplicates never re-trigger; invoice failure keeps the
 *      payment PAID and records invoice_error (Phase 7).
 *
 * Conventions: injected query fakes (quotation.test.js / payment.test.js),
 * supertest against buildApp for the API layer.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { createPaymentService, serializeQuotationOrder } from "../src/services/payment.service.js";
import { createQuotationOrderSchema, verifyQuotationPaymentSchema } from "../src/schemas/payment.schema.js";

const PAY_TOKEN = "a".repeat(43); // shape-valid 256-bit token stand-in

/* ---------- in-memory quotation/payment DB fake ---------- */

function makeDb({
    quotation = null,
    payments = [],
    bookingExists = true,
} = {}) {
    const bookings = [];
    const quotationRows = quotation
        ? [{
            id: 55,
            quotation_number: "GPC-Q-000055",
            booking_id: 7,
            status: quotation.status || "accepted",
            valid_until: quotation.valid_until || "2999-12-31",
            subtotal_paise: 170000,
            discount_paise: 0,
            tax_paise: 0,
            total_paise: quotation.totalPaise ?? 170000,
            currency: quotation.currency || "INR",
        }]
        : [];
    const paymentRows = payments.map((p, i) => ({
        id: p.id ?? 100 + i,
        booking_id: p.booking_id ?? 7,
        quotation_id: p.quotation_id ?? null,
        provider: "razorpay",
        provider_order_id: p.provider_order_id || `order_test_${i}`,
        provider_payment_id: p.provider_payment_id || null,
        amount_paise: p.amount_paise ?? 170000,
        currency: p.currency || "INR",
        status: p.status || "pending",
        invoice_error: p.invoice_error ?? null,
        created_at: new Date("2026-01-01T00:00:00Z"),
        updated_at: new Date("2026-01-01T00:00:00Z"),
        paid_at: p.paid_at || null,
    }));
    let nextPaymentId = 900;
    let nextBookingId = 700;

    const find = (pred) => paymentRows.find(pred) || null;

    const query = vi.fn().mockImplementation((sql, params) => {
        // quotation by pay token (order + verify)
        if (sql.includes("FROM quotations") && sql.includes("pay_token = $1")) {
            return Promise.resolve({ rows: quotationRows, rowCount: quotationRows.length });
        }
        // paid payment for quotation?
        if (sql.includes("FROM payments") && sql.includes("status = 'paid'")) {
            const row = find((p) => p.quotation_id === params[0] && p.status === "paid" &&
                (sql.includes("id <> $2") ? p.id !== params[1] : true));
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        // open order for quotation
        if (sql.includes("FROM payments") && sql.includes("status IN ('pending', 'authorized')")) {
            const row = find((p) => p.quotation_id === params[0] && ["pending", "authorized"].includes(p.status));
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        // order belongs to token's quotation + order id (verify)
        if (sql.includes("FROM payments") && sql.includes("provider_order_id = $1")) {
            const row = find((p) => p.provider_order_id === params[0] && p.quotation_id === params[1]);
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        // booking lookup
        if (sql.includes("FROM bookings")) {
            if (!bookingExists) return Promise.resolve({ rows: [], rowCount: 0 });
            const existing = bookings.find((b) => b.id === params[0]);
            if (existing) return Promise.resolve({ rows: [existing], rowCount: 1 });
            const row = { id: params[0], email: "tanvi@example.com" };
            bookings.push(row);
            return Promise.resolve({ rows: [row], rowCount: 1 });
        }
        // insert payment
        if (sql.includes("INSERT INTO payments")) {
            const row = {
                id: nextPaymentId++,
                booking_id: params[0],
                quotation_id: params[1],
                provider: params[2],
                provider_order_id: params[3],
                provider_payment_id: null,
                amount_paise: params[4],
                currency: params[5],
                status: "pending",
                invoice_error: null,
                created_at: new Date("2026-01-01T00:00:00Z"),
                updated_at: new Date("2026-01-01T00:00:00Z"),
                paid_at: null,
            };
            paymentRows.push(row);
            return Promise.resolve({ rows: [row], rowCount: 1 });
        }
        // guarded paid transition (or the Phase 7 invoice_error marker —
        // distinguishable by its SET clause)
        if (sql.includes("UPDATE payments")) {
            const row = find((p) => p.id === params[0]);
            if (sql.includes("invoice_error")) {
                // setInvoiceError: SET invoice_error = $2 WHERE id = $1
                if (row) row.invoice_error = params[1];
                return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
            }
            if (row && ["pending", "authorized"].includes(row.status)) {
                row.status = "paid";
                row.provider_payment_id = params[1];
                row.paid_at = new Date("2026-01-02T00:00:00Z");
                return Promise.resolve({ rows: [row], rowCount: 1 });
            }
            // guard failed (already paid/failed) — nothing updated, no rows
            return Promise.resolve({ rows: [], rowCount: 0 });
        }
        // payment by id (retry path)
        if (sql.includes("FROM payments") && sql.includes("WHERE id = $1")) {
            const row = find((p) => p.id === params[0]);
            return Promise.resolve({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
    });

    return { query, paymentRows, quotationRows, bookings };
}

function makeProvider(overrides = {}) {
    return {
        name: "razorpay",
        createOrder: vi.fn().mockImplementation(({ amountPaise, currency }) =>
            Promise.resolve({ id: "order_new_1", amountPaise, currency })),
        verifyPaymentSignature: vi.fn().mockReturnValue(true),
        verifyWebhookSignature: vi.fn().mockReturnValue(true),
        ...overrides,
    };
}

/* ===========================================================================
 * B. Quotation-linked payment order (server-authoritative amount)
 * =========================================================================== */
describe("createOrderForQuotation (server-authoritative money)", () => {
    it("uses the quotation total as the order amount — NOT a client value", async () => {
        const db = makeDb({ quotation: { totalPaise: 170000 } });
        const provider = makeProvider();
        const svc = createPaymentService({ query: db.query, provider });

        const order = await svc.createOrderForQuotation(PAY_TOKEN);

        expect(provider.createOrder).toHaveBeenCalledWith({
            amountPaise: 170000, // ₹1700 — the quotation total
            currency: "INR",
            receipt: "quotation_55",
        });
        expect(order.amountPaise).toBe(170000);
        expect(order.currency).toBe("INR");
        expect(order.status).toBe("pending");
    });

    it("₹1700 quotation produces a ₹1700 order — a ₹100 request amount is structurally impossible", async () => {
        const db = makeDb({ quotation: { totalPaise: 170000 } });
        const provider = makeProvider();
        const svc = createPaymentService({ query: db.query, provider });

        // Even if a hostile caller smuggles an amount into the body, the
        // service signature has no amount parameter — nothing to trust.
        const order = await svc.createOrderForQuotation(PAY_TOKEN);
        expect(order.amountPaise).toBe(170000);
        expect(order.amountPaise).not.toBe(10000);
    });

    it("stores quotation_id and derives booking_id FROM the quotation (mismatch impossible)", async () => {
        const db = makeDb({ quotation: { totalPaise: 170000 } });
        const svc = createPaymentService({ query: db.query, provider: makeProvider() });

        await svc.createOrderForQuotation(PAY_TOKEN);

        expect(db.paymentRows).toHaveLength(1);
        expect(db.paymentRows[0].quotation_id).toBe(55);
        // booking_id copied from the quotation row — the client never supplies one
        expect(db.paymentRows[0].booking_id).toBe(7);
    });

    it("reuses an open order for the same quotation (double-click / refresh safe)", async () => {
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, provider_order_id: "order_existing", status: "pending" }],
        });
        const provider = makeProvider();
        const svc = createPaymentService({ query: db.query, provider });

        const order = await svc.createOrderForQuotation(PAY_TOKEN);

        expect(order.orderId).toBe("order_existing");
        expect(provider.createOrder).not.toHaveBeenCalled();
        expect(db.paymentRows).toHaveLength(1); // no second row
    });

    it("refuses a second order after a successful payment (409 PAYMENT_ALREADY_COMPLETED)", async () => {
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, status: "paid", paid_at: new Date() }],
        });
        const provider = makeProvider();
        const svc = createPaymentService({ query: db.query, provider });

        await expect(svc.createOrderForQuotation(PAY_TOKEN)).rejects.toMatchObject({
            statusCode: 409,
            code: "PAYMENT_ALREADY_COMPLETED",
        });
        expect(provider.createOrder).not.toHaveBeenCalled();
    });

    it("rejects a non-accepted quotation (409) — lifecycle is the authority", async () => {
        const db = makeDb({ quotation: { status: "sent", totalPaise: 170000 } });
        const svc = createPaymentService({ query: db.query, provider: makeProvider() });

        await expect(svc.createOrderForQuotation(PAY_TOKEN)).rejects.toMatchObject({
            statusCode: 409,
            code: "QUOTATION_NOT_PAYABLE",
        });
    });

    it("rejects an expired quotation (410)", async () => {
        const db = makeDb({ quotation: { valid_until: "2020-01-01" } });
        const svc = createPaymentService({ query: db.query, provider: makeProvider() });

        await expect(svc.createOrderForQuotation(PAY_TOKEN)).rejects.toMatchObject({
            statusCode: 410,
            code: "QUOTATION_EXPIRED",
        });
    });

    it("rejects a zero/missing quotation total (409)", async () => {
        const db = makeDb({ quotation: { totalPaise: 0 } });
        const svc = createPaymentService({ query: db.query, provider: makeProvider() });
        await expect(svc.createOrderForQuotation(PAY_TOKEN)).rejects.toMatchObject({ code: "QUOTATION_NOT_PAYABLE" });
    });

    it("rejects a non-INR quotation currency (409)", async () => {
        const db = makeDb({ quotation: { currency: "USD" } });
        const svc = createPaymentService({ query: db.query, provider: makeProvider() });
        await expect(svc.createOrderForQuotation(PAY_TOKEN)).rejects.toMatchObject({ code: "QUOTATION_NOT_PAYABLE" });
    });

    it("unknown pay token → 404 identical to malformed (no enumeration oracle)", async () => {
        const db = makeDb({ quotation: null });
        const svc = createPaymentService({ query: db.query, provider: makeProvider() });
        await expect(svc.createOrderForQuotation(PAY_TOKEN)).rejects.toMatchObject({
            statusCode: 404, code: "NOT_FOUND", message: "Payment not found",
        });
        await expect(svc.createOrderForQuotation("short")).rejects.toMatchObject({
            statusCode: 404, code: "NOT_FOUND", message: "Payment not found",
        });
        await expect(svc.createOrderForQuotation(null)).rejects.toMatchObject({ statusCode: 404 });
    });
});

/* ===========================================================================
 * C. Schema / payload security
 * =========================================================================== */
describe("quotation payment schema strictness", () => {
    it("order body accepts ONLY payToken — amount/currency/bookingId/quotationId are rejected", () => {
        expect(() => createQuotationOrderSchema.parse({ payToken: PAY_TOKEN })).not.toThrow();
        for (const hostile of [
            { payToken: PAY_TOKEN, amount: 100 },
            { payToken: PAY_TOKEN, amountPaise: 100 },
            { payToken: PAY_TOKEN, currency: "USD" },
            { payToken: PAY_TOKEN, bookingId: 8 },
            { payToken: PAY_TOKEN, quotationId: 99 },
        ]) {
            expect(() => createQuotationOrderSchema.parse(hostile)).toThrow();
        }
    });

    it("verify body rejects client-supplied amounts too", () => {
        const base = { payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_test_1", signature: "sig" };
        expect(() => verifyQuotationPaymentSchema.parse(base)).not.toThrow();
        expect(() => verifyQuotationPaymentSchema.parse({ ...base, amountPaise: 100 })).toThrow();
    });

    it("payToken shape is enforced before any DB lookup", () => {
        expect(() => createQuotationOrderSchema.parse({ payToken: "abc" })).toThrow();
        expect(() => createQuotationOrderSchema.parse({ payToken: "<script>" })).toThrow();
        expect(() => createQuotationOrderSchema.parse({})).toThrow();
    });

    it("order payload for the customer page exposes no internal ids", () => {
        const payload = serializeQuotationOrder({
            id: 55, provider_order_id: "order_new_1", amount_paise: 170000,
            currency: "INR", status: "pending", invoice_error: null,
        });
        const json = JSON.stringify(payload);
        expect(json).not.toMatch(/"(id|paymentId|bookingId|booking_id|quotationId|quotation_id)"/);
        expect(payload.orderId).toBe("order_new_1");
        expect(payload.amountPaise).toBe(170000);
    });
});

/* ===========================================================================
 * D. Verification (quotation scope)
 * =========================================================================== */
describe("verifyQuotationPayment", () => {
    function paidSetup({ invoice = vi.fn().mockResolvedValue({ invoice: {}, created: true }) } = {}) {
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, provider_order_id: "order_test_1", status: "pending" }],
        });
        const provider = makeProvider();
        const notifications = vi.fn();
        const svc = createPaymentService({
            query: db.query, provider, notifications, invoices: invoice,
        });
        return { db, provider, notifications, invoice, svc };
    }

    it("valid signature → paid, exactly ONE invoice generated, notification fires", async () => {
        const { db, provider, notifications, invoice, svc } = paidSetup();

        const payment = await svc.verifyQuotationPayment({
            payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_test_1", signature: "sig",
        });

        expect(provider.verifyPaymentSignature).toHaveBeenCalledWith({
            orderId: "order_test_1", paymentId: "pay_test_1", signature: "sig",
        });
        expect(payment.status).toBe("paid");
        expect(db.paymentRows[0].status).toBe("paid");
        expect(notifications).toHaveBeenCalledWith(expect.objectContaining({ type: "PAYMENT_SUCCESS" }));
        expect(invoice).toHaveBeenCalledTimes(1);
        expect(invoice).toHaveBeenCalledWith(expect.objectContaining({ id: 5, quotation_id: 55 }));
    });

    it("invalid signature → 400 INVALID_SIGNATURE, payment stays pending, NO invoice", async () => {
        const invoice = vi.fn();
        const db2 = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, provider_order_id: "order_test_1", status: "pending" }],
        });
        const provider2 = makeProvider({ verifyPaymentSignature: vi.fn().mockReturnValue(false) });
        const svc2 = createPaymentService({ query: db2.query, provider: provider2, invoices: invoice });

        await expect(
            svc2.verifyQuotationPayment({ payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_x", signature: "forged" })
        ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_SIGNATURE" });

        expect(db2.paymentRows[0].status).toBe("pending");
        expect(invoice).not.toHaveBeenCalled();
    });

    it("stored order amount ≠ quotation total → 409 AMOUNT_MISMATCH (stale order cannot be paid)", async () => {
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, provider_order_id: "order_test_1", status: "pending", amount_paise: 10000 }],
        });
        const svc = createPaymentService({ query: db.query, provider: makeProvider(), invoices: vi.fn() });

        await expect(
            svc.verifyQuotationPayment({ payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_x", signature: "sig" })
        ).rejects.toMatchObject({ statusCode: 409, code: "AMOUNT_MISMATCH" });
        expect(db.paymentRows[0].status).toBe("pending");
    });

    it("stored order currency ≠ quotation currency → 409 AMOUNT_MISMATCH", async () => {
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, provider_order_id: "order_test_1", status: "pending", currency: "USD" }],
        });
        const svc = createPaymentService({ query: db.query, provider: makeProvider(), invoices: vi.fn() });

        await expect(
            svc.verifyQuotationPayment({ payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_x", signature: "sig" })
        ).rejects.toMatchObject({ code: "AMOUNT_MISMATCH" });
    });

    it("duplicate verification is safe: already-paid returns the row, no re-notify, no second invoice", async () => {
        const invoice = vi.fn().mockResolvedValue({ invoice: {}, created: true });
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, provider_order_id: "order_test_1", status: "paid", provider_payment_id: "pay_orig", paid_at: new Date() }],
        });
        const notifications = vi.fn();
        const svc = createPaymentService({ query: db.query, provider: makeProvider(), notifications, invoices: invoice });

        const payment = await svc.verifyQuotationPayment({
            payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_again", signature: "sig",
        });

        expect(payment.status).toBe("paid");
        expect(payment.providerPaymentId).toBe("pay_orig"); // original preserved
        expect(notifications).not.toHaveBeenCalled();
        expect(invoice).not.toHaveBeenCalled();
    });

    it("an order from ANOTHER quotation cannot be verified against this token (404)", async () => {
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 6, quotation_id: 999, provider_order_id: "order_other", status: "pending" }],
        });
        const svc = createPaymentService({ query: db.query, provider: makeProvider(), invoices: vi.fn() });

        await expect(
            svc.verifyQuotationPayment({ payToken: PAY_TOKEN, orderId: "order_other", paymentId: "pay_x", signature: "sig" })
        ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
    });
});

/* ===========================================================================
 * F. Invoice generation + Phase 7 failure visibility
 * =========================================================================== */
describe("invoice generation after verified quotation payment", () => {
    it("invoice failure NEVER reverses the payment — status stays paid, invoice_error recorded", async () => {
        const failingInvoice = vi.fn().mockRejectedValue(new Error("invoice seq exhausted"));
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, provider_order_id: "order_test_1", status: "pending" }],
        });
        const svc = createPaymentService({
            query: db.query, provider: makeProvider(), notifications: vi.fn(), invoices: failingInvoice,
        });

        const payment = await svc.verifyQuotationPayment({
            payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_test_1", signature: "sig",
        });

        expect(payment.status).toBe("paid"); // financial state preserved
        const row = db.paymentRows[0];
        expect(row.status).toBe("paid");
        expect(row.invoice_error).toContain("invoice seq exhausted");
    });

    it("retryInvoiceForPayment reuses the SAME idempotent invoice service", async () => {
        const invoice = vi.fn().mockResolvedValue({ invoice: { invoiceNumber: "INV-000001" }, created: true });
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, status: "paid", invoice_error: "earlier failure" }],
        });
        const svc = createPaymentService({ query: db.query, provider: makeProvider(), invoices: invoice });

        const out = await svc.retryInvoiceForPayment(5);
        expect(out.created).toBe(true);
        expect(invoice).toHaveBeenCalledTimes(1);
        expect(db.paymentRows[0].invoice_error).toBeNull(); // cleared on success
    });

    it("retry refuses a payment that is not paid (409) — no invoice without money", async () => {
        const db = makeDb({
            quotation: { totalPaise: 170000 },
            payments: [{ id: 5, quotation_id: 55, status: "pending" }],
        });
        const svc = createPaymentService({ query: db.query, provider: makeProvider(), invoices: vi.fn() });

        await expect(svc.retryInvoiceForPayment(5)).rejects.toMatchObject({
            statusCode: 409, code: "PAYMENT_NOT_PAID",
        });
    });
});

/* ===========================================================================
 * API layer — pay-token endpoints (safe errors, no internals)
 * =========================================================================== */
describe("POST /api/payments/quotations/orders", () => {
    it("creates a quotation order from the pay token alone", async () => {
        const service = {
            createOrderForQuotation: vi.fn().mockResolvedValue({
                orderId: "order_test_9", amountPaise: 170000, currency: "INR", status: "pending",
            }),
        };
        const app = buildApp({ paymentService: service });

        const res = await request(app).post("/api/payments/quotations/orders").send({ payToken: PAY_TOKEN });
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.order).toMatchObject({ orderId: "order_test_9", amountPaise: 170000 });
        expect(service.createOrderForQuotation).toHaveBeenCalledWith(PAY_TOKEN);
        // no internal ids in the response
        expect(JSON.stringify(res.body)).not.toMatch(/"(paymentId|bookingId|quotationId)"/);
    });

    it("validation errors are safe 400s; service errors map through the error middleware", async () => {
        const app = buildApp({
            paymentService: { createOrderForQuotation: vi.fn() },
        });
        const bad = await request(app).post("/api/payments/quotations/orders").send({ payToken: "nope" });
        expect(bad.status).toBe(400);
        expect(bad.body.error.code).toBe("VALIDATION_ERROR");

        const app2 = buildApp({
            paymentService: {
                createOrderForQuotation: vi.fn().mockRejectedValue(
                    Object.assign(new Error("Payment has already been completed for this quotation."), { statusCode: 409, code: "PAYMENT_ALREADY_COMPLETED" })
                ),
            },
        });
        const conflict = await request(app2).post("/api/payments/quotations/orders").send({ payToken: PAY_TOKEN });
        expect(conflict.status).toBe(409);
        expect(conflict.body.error.code).toBe("PAYMENT_ALREADY_COMPLETED");
    });
});

describe("POST /api/payments/quotations/verify", () => {
    it("verifies through the injected service and returns safe JSON", async () => {
        const service = {
            verifyQuotationPayment: vi.fn().mockResolvedValue({
                providerOrderId: "order_test_1", amountPaise: 170000, currency: "INR", status: "paid",
            }),
        };
        const app = buildApp({ paymentService: service });

        const res = await request(app).post("/api/payments/quotations/verify").send({
            payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_test_1", signature: "sig",
        });
        expect(res.status).toBe(200);
        expect(res.body.payment.status).toBe("paid");
        expect(service.verifyQuotationPayment).toHaveBeenCalledWith({
            payToken: PAY_TOKEN, orderId: "order_test_1", paymentId: "pay_test_1", signature: "sig",
        });
    });
});
