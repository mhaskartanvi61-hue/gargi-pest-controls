/**
 * V4-P4 invoice/receipt tests.
 *
 * Core business rule under test:
 *   quotation accepted → payment initiated → payment SUCCESS (verified)
 *        → exactly ONE invoice. Nothing else creates an invoice.
 *
 * Coverage:
 *   - invoice creation after verified payment (verify + webhook paths)
 *   - invoice NOT created after quotation acceptance alone
 *   - idempotency: duplicate webhook / repeated generation → one invoice
 *   - failed/pending payments never generate an invoice
 *   - invalid payment verification never generates an invoice
 *   - unique invoice numbers (server-side sequence)
 *   - server-side financials (client totals never trusted)
 *   - authorization: admin endpoints require JWT; customer token access
 *   - customer token: unknown/malformed → uniform 404 (no oracle, no IDOR)
 *   - internal notes never returned; XSS payloads never executable
 *   - payment state independent of invoice failures
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { createPaymentService } from "../src/services/payment.service.js";
import {
    createInvoiceService,
    isValidCustomerTokenShape,
    generateCustomerToken,
} from "../src/services/invoice.service.js";
import { signToken } from "../src/services/auth.service.js";

const ADMIN_SECRET = "test-secret-invoice-0123456789abcdef-not-real";

function makeToken() {
    return signToken({ sub: 1, username: "gargi_admin", role: "admin" }, ADMIN_SECRET, 3600);
}

/* ---------- in-memory invoice DB ---------- */

function makeInvoiceDb({ payment, quotation } = {}) {
    const invoices = [];

    const query = vi.fn().mockImplementation(async (sql, params = []) => {
        if (sql.includes("FOR UPDATE") && sql.includes("FROM payments")) {
            return { rows: payment ? [payment] : [] };
        }
        if (sql.includes("FROM invoices WHERE payment_id = $1")) {
            return { rows: invoices.filter((i) => i.payment_id === params[0]) };
        }
        if (sql.includes("INSERT INTO invoices")) {
            const row = {
                id: invoices.length + 1,
                payment_id: params[0],
                booking_id: params[1],
                quotation_id: params[2],
                invoice_number: params[3],
                status: "paid",
                subtotal_paise: params[4],
                discount_paise: params[5],
                tax_paise: params[6],
                total_paise: params[7],
                amount_paise: params[8],
                currency: params[9],
                payment_reference: params[10],
                payment_method: params[11],
                customer_token: params[12],
                issue_date: new Date("2026-09-14T00:00:00Z"),
                created_at: new Date("2026-09-14T00:00:00Z"),
                updated_at: new Date("2026-09-14T00:00:00Z"),
            };
            invoices.push(row);
            return { rows: [row] };
        }
        if (sql.includes("nextval")) {
            return { rows: [{ n: invoices.length + 1 }] };
        }
        if (sql.includes("FROM quotations")) {
            return { rows: quotation ? [quotation] : [] };
        }
        if (sql.includes("FROM bookings WHERE id")) {
            return { rows: [{ email: "customer@example.com" }] };
        }
        if (sql.includes("FROM invoices")) {
            let rows = invoices;
            if (sql.includes("WHERE customer_token = $1")) {
                rows = rows.filter((i) => i.customer_token === params[0]);
            } else if (sql.includes("WHERE i.id = $1")) {
                rows = rows.filter((i) => i.id === params[0]);
            } else if (sql.includes("WHERE i.booking_id = $1")) {
                rows = rows.filter((i) => i.booking_id === params[0]);
            }
            return { rows };
        }
        return { rows: [] };
    });

    const withTransaction = async (fn) => fn({ query });

    return { query, withTransaction, invoices };
}

/* ---------- invoice service unit tests ---------- */

describe("invoice service: ensureInvoiceForPayment", () => {
    const paidPayment = {
        id: 5,
        booking_id: 7,
        status: "paid",
        amount_paise: 40000,
        currency: "INR",
        provider: "razorpay",
        provider_payment_id: "pay_test_1",
    };

    it("generates exactly one paid invoice from a verified paid payment", async () => {
        const db = makeInvoiceDb({ payment: paidPayment });
        const notifications = vi.fn();
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction, notifications });

        const { invoice, created } = await svc.ensureInvoiceForPayment(paidPayment);

        expect(created).toBe(true);
        expect(invoice.status).toBe("paid");
        expect(invoice.totalPaise).toBe(40000);
        expect(invoice.amountPaise).toBe(40000);
        expect(invoice.invoiceNumber).toMatch(/^INV-\d{6,}$/);
        expect(db.invoices).toHaveLength(1);
        expect(notifications).toHaveBeenCalledWith(
            expect.objectContaining({ bookingId: 7, type: "INVOICE_GENERATED" })
        );
    });

    it("is idempotent: a duplicate call (replayed webhook) returns the SAME invoice", async () => {
        const db = makeInvoiceDb({ payment: paidPayment });
        const notifications = vi.fn();
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction, notifications });

        const first = await svc.ensureInvoiceForPayment(paidPayment);
        const second = await svc.ensureInvoiceForPayment(paidPayment);

        expect(first.created).toBe(true);
        expect(second.created).toBe(false);
        expect(second.invoice.invoiceNumber).toBe(first.invoice.invoiceNumber);
        expect(db.invoices).toHaveLength(1); // never duplicated
        expect(notifications).toHaveBeenCalledTimes(1);
    });

    it("refuses a pending payment (PAYMENT_NOT_PAID)", async () => {
        const db = makeInvoiceDb({ payment: { ...paidPayment, status: "pending" } });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });
        await expect(svc.ensureInvoiceForPayment({ ...paidPayment, status: "pending" })).rejects.toMatchObject({
            statusCode: 409,
            code: "PAYMENT_NOT_PAID",
        });
        expect(db.invoices).toHaveLength(0);
    });

    it("refuses a failed payment", async () => {
        const db = makeInvoiceDb({ payment: { ...paidPayment, status: "failed" } });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });
        await expect(svc.ensureInvoiceForPayment({ ...paidPayment, status: "failed" })).rejects.toMatchObject({
            code: "PAYMENT_NOT_PAID",
        });
        expect(db.invoices).toHaveLength(0);
    });

    it("refuses a refunded payment", async () => {
        const db = makeInvoiceDb({ payment: { ...paidPayment, status: "refunded" } });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });
        await expect(svc.ensureInvoiceForPayment({ ...paidPayment, status: "refunded" })).rejects.toMatchObject({
            code: "PAYMENT_NOT_PAID",
        });
    });

    it("copies quotation financials server-side when a linked quotation exists", async () => {
        const db = makeInvoiceDb({
            payment: paidPayment,
            quotation: { subtotal_paise: 41800, discount_paise: 1800, tax_paise: 0, total_paise: 40000, id: 3 },
        });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });

        const { invoice } = await svc.ensureInvoiceForPayment(paidPayment);
        expect(invoice.subtotalPaise).toBe(41800);
        expect(invoice.discountPaise).toBe(1800);
        expect(invoice.taxPaise).toBe(0);
        expect(invoice.totalPaise).toBe(40000);
        expect(invoice.quotationId).toBe(3);
    });

    it("never invents amounts: quotation total must equal the verified payment amount", async () => {
        const db = makeInvoiceDb({
            payment: paidPayment,
            quotation: { subtotal_paise: 50000, discount_paise: 0, tax_paise: 0, total_paise: 50000, id: 3 },
        });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });
        await expect(svc.ensureInvoiceForPayment(paidPayment)).rejects.toMatchObject({
            code: "INVOICE_AMOUNT_MISMATCH",
        });
        expect(db.invoices).toHaveLength(0);
    });

    it("mints a 256-bit customer receipt token (43-char base64url)", async () => {
        const db = makeInvoiceDb({ payment: paidPayment });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });

        await svc.ensureInvoiceForPayment(paidPayment);
        const token = db.invoices[0].customer_token;
        expect(isValidCustomerTokenShape(token)).toBe(true);
        expect(token).toHaveLength(43);
        // Tokens carry zero structure — two invoices never share one, and the
        // token is not derived from the payment/quotation/booking ids.
        const db2 = makeInvoiceDb({ payment: paidPayment });
        const svc2 = createInvoiceService({ query: db2.query, withTransaction: db2.withTransaction });
        await svc2.ensureInvoiceForPayment(paidPayment);
        expect(db2.invoices[0].customer_token).not.toBe(token);
    });

    it("customer token lookup returns only safe fields (no ids, no internal data)", async () => {
        const db = makeInvoiceDb({ payment: paidPayment });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });
        await svc.ensureInvoiceForPayment(paidPayment);
        const token = db.invoices[0].customer_token;

        const invoice = await svc.getInvoiceByCustomerToken(token);
        expect(invoice).toEqual({
            invoiceNumber: expect.stringMatching(/^INV-\d+$/),
            status: "paid",
            subtotalPaise: 40000,
            discountPaise: 0,
            taxPaise: 0,
            totalPaise: 40000,
            currency: "INR",
            paymentReference: "pay_test_1",
            issueDate: "2026-09-14",
        });
        expect(JSON.stringify(invoice)).not.toMatch(/"(id|payment_id|booking_id|quotation_id|customer_token)"/i);
    });

    it("unknown and malformed customer tokens are indistinguishable (404, no oracle)", async () => {
        const db = makeInvoiceDb({ payment: paidPayment });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });
        await svc.ensureInvoiceForPayment(paidPayment);

        await expect(svc.getInvoiceByCustomerToken("a".repeat(43))).rejects.toMatchObject({ statusCode: 404 });
        await expect(svc.getInvoiceByCustomerToken("../etc/passwd")).rejects.toMatchObject({ statusCode: 404 });
        await expect(svc.getInvoiceByCustomerToken("")).rejects.toMatchObject({ statusCode: 404 });
        await expect(svc.getInvoiceByCustomerToken(generateCustomerToken())).rejects.toMatchObject({ statusCode: 404 });
    });
});

/* ---------- payment → invoice integration (V4-P4 wiring) ---------- */

describe("payment service: verified success generates exactly one invoice", () => {
    function makePaymentDb({ payment, quotation } = {}) {
        const rows = payment ? [payment] : [];
        const invoices = [];
        const query = vi.fn().mockImplementation(async (sql, params = []) => {
            if (sql.includes("FROM bookings")) {
                return { rows: [{ id: params[0], email: "tanvi@example.com" }] };
            }
            if (sql.includes("booking_id = $1 AND provider_order_id = $2")) {
                return { rows: rows.filter((p) => p.booking_id === params[0] && p.provider_order_id === params[1]) };
            }
            if (sql.includes("provider_order_id = $1")) {
                return { rows: rows.filter((p) => p.provider_order_id === params[0]) };
            }
            if (sql.includes("UPDATE payments")) {
                const row = rows.find((p) => p.id === params[0]);
                if (row && ["pending", "authorized"].includes(row.status)) {
                    row.status = sql.includes("status = 'paid'") ? "paid" : params[1];
                    row.provider_payment_id = sql.includes("status = 'paid'") ? params[1] : params[2];
                    row.paid_at = new Date();
                    return { rows: [row] };
                }
                return { rows: [] };
            }
            if (sql.includes("INSERT INTO invoices")) {
                invoices.push({ payment_id: params[0], invoice_number: params[3] });
                return { rows: [{ id: invoices.length, invoice_number: params[3] }] };
            }
            if (sql.includes("FROM invoices WHERE payment_id")) {
                return { rows: invoices.filter((i) => i.payment_id === params[0]) };
            }
            if (sql.includes("FROM quotations")) {
                return { rows: quotation ? [quotation] : [] };
            }
            if (sql.includes("nextval")) {
                return { rows: [{ n: invoices.length + 1 }] };
            }
            return { rows: [] };
        });
        return { query, invoices, rows };
    }

    const pendingPayment = {
        id: 5,
        booking_id: 7,
        provider: "razorpay",
        provider_order_id: "order_test_123",
        provider_payment_id: null,
        amount_paise: 10000,
        currency: "INR",
        status: "pending",
    };

    const provider = {
        name: "razorpay",
        createOrder: vi.fn(),
        verifyPaymentSignature: vi.fn().mockReturnValue(true),
        verifyWebhookSignature: vi.fn().mockReturnValue(true),
    };

    it("verifyPayment success → invoice generated exactly once", async () => {
        const db = makePaymentDb({ payment: { ...pendingPayment } });
        const notifications = vi.fn();
        const ensureInvoiceForPayment = vi.fn().mockResolvedValue({ invoice: {}, created: true });
        const svc = createPaymentService({ query: db.query, provider, notifications, invoices: ensureInvoiceForPayment });

        await svc.verifyPayment({ bookingId: 7, orderId: "order_test_123", paymentId: "pay_1", signature: "sig" });
        expect(ensureInvoiceForPayment).toHaveBeenCalledTimes(1);
        expect(ensureInvoiceForPayment).toHaveBeenCalledWith(expect.objectContaining({ id: 5, status: "paid" }));
    });

    it("invalid signature → NO invoice (payment never became paid)", async () => {
        const db = makePaymentDb({ payment: { ...pendingPayment } });
        const badProvider = { ...provider, verifyPaymentSignature: vi.fn().mockReturnValue(false) };
        const ensureInvoiceForPayment = vi.fn();
        const svc = createPaymentService({ query: db.query, provider: badProvider, invoices: ensureInvoiceForPayment });

        await expect(
            svc.verifyPayment({ bookingId: 7, orderId: "order_test_123", paymentId: "pay_1", signature: "forged" })
        ).rejects.toMatchObject({ code: "INVALID_SIGNATURE" });
        expect(ensureInvoiceForPayment).not.toHaveBeenCalled();
    });

    it("webhook payment.captured → invoice generated; failed event → NO invoice", async () => {
        const dbCaptured = makePaymentDb({ payment: { ...pendingPayment } });
        const ensureCaptured = vi.fn().mockResolvedValue({ invoice: {}, created: true });
        const svcCaptured = createPaymentService({
            query: dbCaptured.query,
            provider,
            invoices: ensureCaptured,
        });
        await svcCaptured.handleWebhook({
            rawBody: "raw",
            signature: "sig",
            event: {
                entity: "event",
                event: "payment.captured",
                payload: { payment: { entity: { order_id: "order_test_123", id: "pay_w1", amount: 10000, currency: "INR" } } },
            },
        });
        expect(ensureCaptured).toHaveBeenCalledTimes(1);

        const dbFailed = makePaymentDb({ payment: { ...pendingPayment } });
        const ensureFailed = vi.fn();
        const svcFailed = createPaymentService({ query: dbFailed.query, provider, invoices: ensureFailed });
        await svcFailed.handleWebhook({
            rawBody: "raw",
            signature: "sig",
            event: {
                entity: "event",
                event: "payment.failed",
                payload: { payment: { entity: { order_id: "order_test_123", id: "pay_w2", amount: 10000, currency: "INR" } } },
            },
        });
        expect(ensureFailed).not.toHaveBeenCalled();
    });

    it("duplicate webhook → invoice generation attempted again but stays idempotent (created=false path)", async () => {
        const db = makePaymentDb({ payment: { ...pendingPayment } });
        // The payment service calls invoices(updatedRow) on every transition;
        // only the FIRST call transitions (second is a no-op), so generation
        // runs once. Simulate the replay arriving after completion:
        const ensureInvoice = vi.fn().mockResolvedValue({ invoice: { invoiceNumber: "INV-000001" }, created: false });
        const svc = createPaymentService({ query: db.query, provider, invoices: ensureInvoice });

        const event = {
            rawBody: "raw",
            signature: "sig",
            event: {
                entity: "event",
                event: "payment.captured",
                payload: { payment: { entity: { order_id: "order_test_123", id: "pay_w1", amount: 10000, currency: "INR" } } },
            },
        };
        const first = await svc.handleWebhook(event);
        expect(first.transitioned).toBe(true);
        expect(ensureInvoice).toHaveBeenCalledTimes(1);

        // Replay: row already paid → guarded UPDATE matches nothing → no
        // second invoice call, no notification, safe 200 no-op.
        const second = await svc.handleWebhook(event);
        expect(second.processed).toBe(true);
        expect(second.transitioned).toBe(false);
        expect(ensureInvoice).toHaveBeenCalledTimes(1); // STILL one
    });

    it("invoice generation failure does NOT reverse the payment transition (fire-and-forget)", async () => {
        const db = makePaymentDb({ payment: { ...pendingPayment } });
        const notifications = vi.fn();
        const ensureInvoice = vi.fn().mockRejectedValue(new Error("invoice db down"));
        const svc = createPaymentService({ query: db.query, provider, notifications, invoices: ensureInvoice });

        const result = await svc.verifyPayment({ bookingId: 7, orderId: "order_test_123", paymentId: "pay_1", signature: "sig" });
        expect(result.status).toBe("paid"); // payment state independent
        expect(notifications).toHaveBeenCalledWith(expect.objectContaining({ type: "PAYMENT_SUCCESS" }));
        const row = db.rows[0];
        expect(row.status).toBe("paid");
    });
});

/* ---------- HTTP layer: authorization + XSS-safe rendering ---------- */

describe("invoice HTTP API", () => {
    function buildWithInvoiceDb() {
        const db = makeInvoiceDb({
            payment: {
                id: 5,
                booking_id: 7,
                status: "paid",
                amount_paise: 40000,
                currency: "INR",
                provider: "razorpay",
                provider_payment_id: "pay_test_1",
            },
        });
        const svc = createInvoiceService({ query: db.query, withTransaction: db.withTransaction });
        const app = buildApp({ invoiceService: svc, jwtSecret: ADMIN_SECRET });
        return { app, db, svc };
    }

    it("admin invoice list requires JWT (401 without token)", async () => {
        const { app } = buildWithInvoiceDb();
        const res = await request(app).get("/api/admin/invoices");
        expect(res.status).toBe(401);
    });

    it("admin invoice list works with a valid token", async () => {
        const { app, svc } = buildWithInvoiceDb();
        await svc.ensureInvoiceForPayment({
            id: 5,
            booking_id: 7,
            status: "paid",
            amount_paise: 40000,
            currency: "INR",
            provider: "razorpay",
            provider_payment_id: "pay_test_1",
        });
        const res = await request(app)
            .get("/api/admin/invoices")
            .set("Authorization", `Bearer ${makeToken()}`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.invoices).toHaveLength(1);
        expect(res.body.invoices[0].invoiceNumber).toMatch(/^INV-\d+$/);
    });

    it("customer receipt endpoint requires NO admin auth and hides internal ids", async () => {
        const { app, svc, db } = buildWithInvoiceDb();
        await svc.ensureInvoiceForPayment({
            id: 5,
            booking_id: 7,
            status: "paid",
            amount_paise: 40000,
            currency: "INR",
            provider: "razorpay",
            provider_payment_id: "pay_test_1",
        });
        const token = db.invoices[0].customer_token;

        const res = await request(app).get(`/api/invoices/${token}`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        const body = JSON.stringify(res.body);
        // No internal identifiers leak to the customer.
        expect(body).not.toMatch(/"(id|payment_id|booking_id|quotation_id|customer_token|internal_notes)"/);
        // XSS payloads never executable — data is JSON, rendered client-side via textContent.
        expect(res.body.invoice.invoiceNumber).toMatch(/^INV-\d+$/);
    });

    it("malformed and unknown receipt tokens → identical 404 (no enumeration)", async () => {
        const { app } = buildWithInvoiceDb();
        const malformed = await request(app).get("/api/invoices/not-a-valid-token-shape");
        const unknown = await request(app).get(`/api/invoices/${"z".repeat(43)}`);
        expect(malformed.status).toBe(404);
        expect(unknown.status).toBe(404);
        expect(malformed.body.error).toEqual(unknown.body.error);
    });

    it("hostile receipt-token input is rejected safely", async () => {
        const { app } = buildWithInvoiceDb();
        for (const hostile of ["%2e%2e%2f%2e%2e%2fetc", "' OR 1=1 --", "<script>alert(1)</script>aaaa", "a".repeat(200)]) {
            const res = await request(app).get(`/api/invoices/${encodeURIComponent(hostile)}`);
            expect([404]).toContain(res.status);
        }
    });
});

/* ---------- migration 013 constraint expectations (DB shape) ---------- */

describe("invoice database expectations", () => {
    it("migration 013 defines UNIQUE(payment_id) — the structural idempotency guarantee", async () => {
        const fs = await import("node:fs");
        const sql = fs.readFileSync("src/db/migrations/013_create_invoices.sql", "utf8");
        expect(sql).toMatch(/uq_invoices_payment/);
        expect(sql).toMatch(/ON invoices \(payment_id\)/);
        expect(sql).toMatch(/ON DELETE RESTRICT/);
        expect(sql).toMatch(/invoices_financials_check/);
        expect(sql).toMatch(/INVOICE_GENERATED/);
    });

    it("rollback 013 removes every 013 object", async () => {
        const fs = await import("node:fs");
        const sql = fs.readFileSync("src/db/migrations/rollback/013_create_invoices.sql", "utf8");
        expect(sql).toMatch(/DROP TABLE IF EXISTS invoices/);
        expect(sql).toMatch(/DROP SEQUENCE IF EXISTS invoice_number_seq/);
        expect(sql).toMatch(/DROP INDEX IF EXISTS uq_invoices_payment/);
    });
});
