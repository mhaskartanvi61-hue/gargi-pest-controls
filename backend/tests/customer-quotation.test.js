/**
 * V4-P3 customer quotation tests — token security, public API, state rules.
 *
 * Service unit tests use injected query/transaction fakes (same conventions
 * as quotation.test.js). API tests run supertest against buildApp with the
 * customer service injected. Real-DB E2E for the customer flow lives in
 * db-e2e.test.js.
 */

import { describe, it, expect, vi } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import {
    createCustomerQuotationService,
    generatePublicToken,
    isValidTokenShape,
    isExpiredRow,
    todayIso,
} from "../src/services/customer-quotation.service.js";

const SECRET = "customer-quotation-test-secret-0123456789";

/* ===========================================================================
 * Token generation & shape (the security core)
 * =========================================================================== */
describe("public token generation", () => {
    it("generates 256-bit URL-safe tokens (43 chars, no structurally meaningful parts)", () => {
        for (let i = 0; i < 50; i++) {
            const t = generatePublicToken();
            expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
            // Must not contain predictable id-like prefixes.
            expect(t.startsWith("GPC")).toBe(false);
            expect(/^\d+$/.test(t)).toBe(false);
        }
    });

    it("generates unique tokens across many draws (no collisions in practice)", () => {
        const seen = new Set();
        for (let i = 0; i < 1000; i++) seen.add(generatePublicToken());
        expect(seen.size).toBe(1000);
    });

    it("validates token shape and rejects sequential/garbage tokens", () => {
        expect(isValidTokenShape(generatePublicToken())).toBe(true);
        expect(isValidTokenShape("12345")).toBe(false);
        expect(isValidTokenShape("")).toBe(false);
        expect(isValidTokenShape("GPC-Q-000001")).toBe(false);
        expect(isValidTokenShape("<script>alert(1)</script>")).toBe(false);
        expect(isValidTokenShape("../../etc/passwd")).toBe(false);
        expect(isValidTokenShape("x".repeat(200))).toBe(false);
        expect(isValidTokenShape(null)).toBe(false);
        expect(isValidTokenShape(undefined)).toBe(false);
    });
});

/* ===========================================================================
 * Expiry calculation (server-side authority)
 * =========================================================================== */
describe("server-side expiry", () => {
    it("todayIso matches YYYY-MM-DD", () => {
        expect(todayIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it("flags quotations whose valid_until has passed", () => {
        expect(isExpiredRow({ valid_until: "2020-01-01" })).toBe(true);
        expect(isExpiredRow({ valid_until: "2020-01-01" }, "2020-01-02")).toBe(true);
    });

    it("does not flag quotations valid through today", () => {
        expect(isExpiredRow({ valid_until: "2999-12-31" })).toBe(false);
        expect(isExpiredRow({ valid_until: "2999-12-31" }, "2999-12-31")).toBe(false);
    });

    it("normalizes JS Date valid_until (local midnight) correctly", () => {
        const localMidnight = new Date(2999, 11, 31, 0, 0, 0, 0);
        expect(isExpiredRow({ valid_until: localMidnight })).toBe(false);
        const past = new Date(2020, 0, 1, 0, 0, 0, 0);
        expect(isExpiredRow({ valid_until: past })).toBe(true);
    });

    it("treats a missing valid_until as not expired", () => {
        expect(isExpiredRow({ valid_until: null })).toBe(false);
    });
});

/* ===========================================================================
 * Service unit tests (injected query fakes)
 * =========================================================================== */
function makeTransactionalQuery() {
    const query = vi.fn();
    query.mockImplementation(async () => ({ rows: [], rowCount: 0 }));
    const client = { query };
    const withTransaction = vi.fn(async (fn) => fn(client));
    return { query, client, withTransaction };
}

function sentQuotationRow(overrides = {}) {
    return {
        id: 5,
        quotation_number: "GPC-Q-000001",
        booking_id: 7,
        status: "sent",
        valid_until: "2999-12-31",
        public_token: null,
        ...overrides,
    };
}

describe("customer quotation service — ensurePublicToken", () => {
    it("keeps an existing token (idempotent — resending preserves the link)", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        query.mockResolvedValueOnce({ rows: [{ public_token: "existing-token-value-abc123456789" }], rowCount: 1 });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });

        const token = await svc.ensurePublicToken(5);
        expect(token).toBe("existing-token-value-abc123456789");
        // No UPDATE ran — token preserved.
        const sqls = query.mock.calls.map((c) => String(c[0]));
        expect(sqls.some((s) => s.includes("UPDATE quotations"))).toBe(false);
    });

    it("mints and stores a new token when none exists", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        const minted = generatePublicToken();
        query.mockImplementation(async (sql) => {
            if (sql.includes("SELECT public_token FROM quotations WHERE id")) {
                return { rows: [{ public_token: null }], rowCount: 1 };
            }
            if (sql.includes("UPDATE quotations")) {
                return { rows: [{ public_token: minted }], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });

        const token = await svc.ensurePublicToken(5);
        expect(token).toBe(minted);
        expect(isValidTokenShape(token)).toBe(true);
    });

    it("404s when the quotation does not exist", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        query.mockResolvedValue({ rows: [], rowCount: 0 });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });
        await expect(svc.ensurePublicToken(999)).rejects.toMatchObject({ statusCode: 404 });
    });
});

describe("customer quotation service — getQuotationByPublicToken", () => {
    function makeLookupMocks({ quotationRow, bookingRow, itemsRows }) {
        const query = vi.fn().mockImplementation(async (sql) => {
            if (sql.includes("FROM quotations q") && sql.includes("public_token")) {
                return quotationRow ? { rows: [quotationRow], rowCount: 1 } : { rows: [], rowCount: 0 };
            }
            if (sql.includes("FROM bookings b")) {
                return bookingRow ? { rows: [bookingRow], rowCount: 1 } : { rows: [], rowCount: 0 };
            }
            if (sql.includes("FROM quotation_items")) {
                return { rows: itemsRows || [], rowCount: (itemsRows || []).length };
            }
            return { rows: [], rowCount: 0 };
        });
        return { query };
    }

    it("returns the customer-safe payload with canRespond for a sent quotation", async () => {
        const { query } = makeLookupMocks({
            quotationRow: {
                quotation_number: "GPC-Q-000001",
                status: "sent",
                issue_date: "2026-09-13",
                valid_until: "2999-12-31",
                subtotal_paise: 170000,
                discount_paise: 20000,
                tax_paise: 0,
                total_paise: 150000,
                currency: "INR",
                customer_notes: "Please confirm.",
                terms_conditions: "Standard terms.",
            },
            bookingRow: {
                name: "Test Customer",
                phone: "9876543210",
                email: "test@example.com",
                service: "cockroach",
                address: "Flat 1, Test Residency",
                locality: "Test Area",
                city: "Thane",
                pincode: "400607",
            },
            itemsRows: [
                { description: "Cockroach treatment — 2 BHK", quantity: 2, unit_price_paise: 75000, line_total_paise: 150000, sort_order: 0 },
                { description: "Travel charge", quantity: 1, unit_price_paise: 20000, line_total_paise: 20000, sort_order: 1 },
            ],
        });
        const svc = createCustomerQuotationService({ query, withTransaction: vi.fn(), notifications: vi.fn() });

        const payload = await svc.getQuotationByPublicToken(generatePublicToken());

        expect(payload.quotationNumber).toBe("GPC-Q-000001");
        expect(payload.status).toBe("sent");
        expect(payload.canRespond).toBe(true);
        expect(payload.isExpired).toBe(false);
        expect(payload.totalPaise).toBe(150000);
        expect(payload.customer.name).toBe("Test Customer");
        expect(payload.customer.email).toBe("test@example.com");
        expect(payload.items).toHaveLength(2);
    });

    it("NEVER includes internal notes, ids or the token in the customer payload", async () => {
        const { query } = makeLookupMocks({
            quotationRow: {
                quotation_number: "GPC-Q-000001",
                status: "sent",
                issue_date: "2026-09-13",
                valid_until: "2999-12-31",
                subtotal_paise: 100,
                discount_paise: 0,
                tax_paise: 0,
                total_paise: 100,
                currency: "INR",
                customer_notes: null,
                terms_conditions: null,
            },
            bookingRow: { name: "C", service: "general", address: "A", locality: "L", city: "Thane", pincode: "400607" },
            itemsRows: [],
        });
        const svc = createCustomerQuotationService({ query, withTransaction: vi.fn(), notifications: vi.fn() });

        const payload = await svc.getQuotationByPublicToken(generatePublicToken());
        const json = JSON.stringify(payload);
        // Internal-only fields must be absent.
        expect(json).not.toMatch(/internal/i);
        expect(json).not.toMatch(/"id"/);
        expect(json).not.toMatch(/booking_id|quotation_id|public_token|token/);
        expect(payload).not.toHaveProperty("internalNotes");
        expect(payload.customer).not.toHaveProperty("id");
        // Items carry no internal columns.
        for (const item of payload.items) {
            expect(item).not.toHaveProperty("id");
            expect(item).not.toHaveProperty("quotation_id");
        }
    });

    it("404s for an unknown token (indistinguishable from invalid)", async () => {
        const { query } = makeLookupMocks({ quotationRow: null, bookingRow: null, itemsRows: [] });
        const svc = createCustomerQuotationService({ query, withTransaction: vi.fn(), notifications: vi.fn() });
        await expect(svc.getQuotationByPublicToken(generatePublicToken())).rejects.toMatchObject({
            statusCode: 404,
            code: "NOT_FOUND",
        });
    });

    it("404s immediately for a malformed token (no DB roundtrip)", async () => {
        const query = vi.fn();
        const svc = createCustomerQuotationService({ query, withTransaction: vi.fn(), notifications: vi.fn() });
        await expect(svc.getQuotationByPublicToken("../../etc/passwd")).rejects.toMatchObject({ statusCode: 404 });
        expect(query).not.toHaveBeenCalled();
    });

    it("marks a past valid_until as expired with canRespond=false", async () => {
        const { query } = makeLookupMocks({
            quotationRow: {
                quotation_number: "GPC-Q-000001",
                status: "sent",
                issue_date: "2020-01-01",
                valid_until: "2020-02-01",
                subtotal_paise: 100,
                discount_paise: 0,
                tax_paise: 0,
                total_paise: 100,
                currency: "INR",
                customer_notes: null,
                terms_conditions: null,
            },
            bookingRow: null,
            itemsRows: [],
        });
        const svc = createCustomerQuotationService({ query, withTransaction: vi.fn(), notifications: vi.fn() });

        const payload = await svc.getQuotationByPublicToken(generatePublicToken());
        expect(payload.isExpired).toBe(true);
        expect(payload.canRespond).toBe(false);
    });
});

describe("customer quotation service — accept/reject", () => {
    function makeRespondMocks({ quotationRow, updatedStatus = "accepted" } = {}) {
        const query = vi.fn().mockImplementation(async (sql) => {
            if (sql.includes("FOR UPDATE")) {
                return quotationRow ? { rows: [quotationRow], rowCount: 1 } : { rows: [], rowCount: 0 };
            }
            if (sql.includes("UPDATE quotations")) {
                return {
                    rows: [{
                        quotation_number: quotationRow.quotation_number,
                        booking_id: quotationRow.booking_id,
                        status: updatedStatus,
                    }],
                    rowCount: 1,
                };
            }
            if (sql.includes("FROM bookings")) {
                return { rows: [{ email: "c@example.com" }], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        });
        const client = { query };
        const withTransaction = vi.fn(async (fn) => fn(client));
        return { query, withTransaction };
    }

    it("accepts a sent, unexpired quotation and notifies QUOTE_ACCEPTED", async () => {
        const { query, withTransaction } = makeRespondMocks({
            quotationRow: sentQuotationRow(),
        });
        const notifications = vi.fn();
        const svc = createCustomerQuotationService({ query, withTransaction, notifications });

        const result = await svc.acceptQuotation(generatePublicToken());
        expect(result.status).toBe("accepted");

        const updateSql = query.mock.calls.map((c) => String(c[0])).find((s) => s.includes("UPDATE quotations"));
        expect(updateSql).toMatch(/WHERE id = \$1 AND status = 'sent'/);

        await new Promise((r) => setTimeout(r, 10));
        expect(notifications).toHaveBeenCalledWith(
            expect.objectContaining({ bookingId: 7, type: "QUOTE_ACCEPTED", recipient: "c@example.com" })
        );
    });

    it("rejects a sent quotation with a reason and notifies QUOTE_REJECTED", async () => {
        const { query, withTransaction } = makeRespondMocks({
            quotationRow: sentQuotationRow(),
            updatedStatus: "rejected",
        });
        const notifications = vi.fn();
        const svc = createCustomerQuotationService({ query, withTransaction, notifications });

        const result = await svc.rejectQuotation(generatePublicToken(), "Price too high");
        expect(result.status).toBe("rejected");
        expect(result.quotationNumber).toBe("GPC-Q-000001");

        await new Promise((r) => setTimeout(r, 10));
        expect(notifications).toHaveBeenCalledWith(
            expect.objectContaining({ bookingId: 7, type: "QUOTE_REJECTED" })
        );
    });

    it("cannot accept an already-accepted quotation (409 QUOTATION_ALREADY_ACCEPTED)", async () => {
        const { query, withTransaction } = makeRespondMocks({
            quotationRow: sentQuotationRow({ status: "accepted" }),
        });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });

        await expect(svc.acceptQuotation(generatePublicToken())).rejects.toMatchObject({
            statusCode: 409,
            code: "QUOTATION_ALREADY_ACCEPTED",
        });
        // No UPDATE ran.
        expect(query.mock.calls.some((c) => String(c[0]).includes("UPDATE quotations"))).toBe(false);
    });

    it("cannot reject an already-rejected quotation (409 QUOTATION_ALREADY_REJECTED)", async () => {
        const { query, withTransaction } = makeRespondMocks({
            quotationRow: sentQuotationRow({ status: "rejected" }),
        });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });

        await expect(svc.rejectQuotation(generatePublicToken(), "again")).rejects.toMatchObject({
            statusCode: 409,
            code: "QUOTATION_ALREADY_REJECTED",
        });
    });

    it("cannot act on a draft quotation (409) — customer cannot transition drafts", async () => {
        const { query, withTransaction } = makeRespondMocks({
            quotationRow: sentQuotationRow({ status: "draft" }),
        });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });

        await expect(svc.acceptQuotation(generatePublicToken())).rejects.toMatchObject({
            statusCode: 409,
            code: "INVALID_STATUS_TRANSITION",
        });
        await expect(svc.rejectQuotation(generatePublicToken(), "x")).rejects.toMatchObject({ statusCode: 409 });
    });

    it("cannot act on an expired quotation (410 QUOTATION_EXPIRED) — server-enforced", async () => {
        const { query, withTransaction } = makeRespondMocks({
            quotationRow: sentQuotationRow({ valid_until: "2020-01-01" }),
        });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });

        await expect(svc.acceptQuotation(generatePublicToken())).rejects.toMatchObject({
            statusCode: 410,
            code: "QUOTATION_EXPIRED",
        });
        await expect(svc.rejectQuotation(generatePublicToken(), "late")).rejects.toMatchObject({ statusCode: 410 });
        expect(query.mock.calls.some((c) => String(c[0]).includes("UPDATE quotations"))).toBe(false);
    });

    it("cannot act on cancelled/expired terminal states (409)", async () => {
        for (const status of ["cancelled", "expired"]) {
            const { query, withTransaction } = makeRespondMocks({
                quotationRow: sentQuotationRow({ status }),
            });
            const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });
            await expect(svc.acceptQuotation(generatePublicToken())).rejects.toMatchObject({ statusCode: 409 });
        }
    });

    it("404s for an unknown token", async () => {
        const { query, withTransaction } = makeRespondMocks({ quotationRow: null });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });
        await expect(svc.acceptQuotation(generatePublicToken())).rejects.toMatchObject({ statusCode: 404 });
    });

    it("404s for a malformed token without touching the DB", async () => {
        const query = vi.fn();
        const client = { query };
        const withTransaction = vi.fn(async (fn) => fn(client));
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });
        await expect(svc.acceptQuotation("bad-token")).rejects.toMatchObject({ statusCode: 404 });
        expect(query).not.toHaveBeenCalled();
    });

    it("the guarded UPDATE only writes status + updated_at (no customer-editable fields)", async () => {
        const { query, withTransaction } = makeRespondMocks({ quotationRow: sentQuotationRow() });
        const svc = createCustomerQuotationService({ query, withTransaction, notifications: vi.fn() });
        await svc.acceptQuotation(generatePublicToken());

        const updateSql = query.mock.calls.map((c) => String(c[0])).find((s) => s.includes("UPDATE quotations"));
        expect(updateSql).toMatch(/SET status = \$2, updated_at = now\(\)/);
        // The WRITE surface (SET clause) may never touch financial or metadata
        // columns — read-backs (RETURNING) are fine.
        const setClause = updateSql.slice(updateSql.indexOf("SET"), updateSql.indexOf("WHERE"));
        expect(setClause).not.toMatch(/subtotal|discount|tax|total_paise|quotation_number|booking_id|issue_date|valid_until|internal_notes|customer_notes|terms_conditions/);
    });
});

/* ===========================================================================
 * Public API tests (supertest — no JWT anywhere)
 * =========================================================================== */
function makePublicService(overrides = {}) {
    return {
        getQuotationByPublicToken: vi.fn().mockResolvedValue(
            overrides.get === undefined
                ? {
                      quotationNumber: "GPC-Q-000001",
                      status: "sent",
                      issueDate: "2026-09-13",
                      validUntil: "2999-12-31",
                      subtotalPaise: 170000,
                      discountPaise: 20000,
                      taxPaise: 0,
                      totalPaise: 150000,
                      currency: "INR",
                      customerNotes: "Notes",
                      termsConditions: "Terms",
                      customer: { name: "Test Customer", service: "cockroach", address: "Flat 1", locality: "Area", city: "Thane", pincode: "400607" },
                      items: [{ description: "Item", quantity: 1, unitPricePaise: 170000, lineTotalPaise: 170000, sortOrder: 0 }],
                      isExpired: false,
                      canRespond: true,
                  }
                : overrides.get
        ),
        acceptQuotation: vi.fn().mockResolvedValue(overrides.accept || { quotationNumber: "GPC-Q-000001", status: "accepted" }),
        rejectQuotation: vi.fn().mockResolvedValue(overrides.reject || { quotationNumber: "GPC-Q-000001", status: "rejected" }),
        ensurePublicToken: vi.fn().mockResolvedValue("token"),
    };
}

function makeApp(service) {
    return buildApp({ customerQuotationService: service, jwtSecret: SECRET });
}

const TOKEN = generatePublicToken();

describe("GET /api/quotations/:publicToken", () => {
    it("returns the quotation WITHOUT any admin authentication", async () => {
        const service = makePublicService();
        const res = await request(makeApp(service)).get(`/api/quotations/${TOKEN}`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.quotation.quotationNumber).toBe("GPC-Q-000001");
        expect(service.getQuotationByPublicToken).toHaveBeenCalledWith(TOKEN);
    });

    it("404s for a malformed token and never reaches the service", async () => {
        const service = makePublicService();
        const res = await request(makeApp(service)).get("/api/quotations/not-a-valid-token-shape");
        expect(res.status).toBe(404);
        expect(service.getQuotationByPublicToken).not.toHaveBeenCalled();
    });

    it("404s for an unknown token", async () => {
        const service = makePublicService({ get: null });
        service.getQuotationByPublicToken.mockRejectedValue(
            Object.assign(new Error("Quotation not found"), { statusCode: 404, code: "NOT_FOUND" })
        );
        const res = await request(makeApp(service)).get(`/api/quotations/${generatePublicToken()}`);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("response contains no internal notes, ids, tokens or secrets", async () => {
        const service = makePublicService();
        // The service fixture deliberately contains internal-like fields that
        // the controller must not forward.
        service.getQuotationByPublicToken.mockResolvedValue({
            quotationNumber: "GPC-Q-000001",
            status: "sent",
            issueDate: "2026-09-13",
            validUntil: "2999-12-31",
            subtotalPaise: 100,
            discountPaise: 0,
            taxPaise: 0,
            totalPaise: 100,
            currency: "INR",
            customerNotes: null,
            termsConditions: null,
            customer: { name: "C" },
            items: [],
            isExpired: false,
            canRespond: true,
            // hostile extras a naive controller might forward:
            internalNotes: "SECRET INTERNAL",
            internal_notes: "SECRET INTERNAL 2",
            public_token: TOKEN,
            id: 5,
            booking_id: 7,
        });
        const res = await request(makeApp(service)).get(`/api/quotations/${TOKEN}`);
        expect(res.status).toBe(200);
        const body = JSON.stringify(res.body);
        expect(body).not.toMatch(/SECRET INTERNAL/i);
        expect(body).not.toMatch(/public_token/);
        expect(body).not.toMatch(/"id":\s*\d/);
        expect(res.body.quotation).not.toHaveProperty("internalNotes");
        expect(res.body.quotation).not.toHaveProperty("internal_notes");
    });
});

describe("POST /api/quotations/:publicToken/accept", () => {
    it("accepts without admin authentication", async () => {
        const service = makePublicService();
        const res = await request(makeApp(service)).post(`/api/quotations/${TOKEN}/accept`).send({});
        expect(res.status).toBe(200);
        expect(res.body.quotation.status).toBe("accepted");
        expect(service.acceptQuotation).toHaveBeenCalledWith(TOKEN);
    });

    it("maps already-accepted conflicts to 409 safely", async () => {
        const service = makePublicService();
        service.acceptQuotation.mockRejectedValue(
            Object.assign(new Error("already accepted"), { statusCode: 409, code: "QUOTATION_ALREADY_ACCEPTED" })
        );
        const res = await request(makeApp(service)).post(`/api/quotations/${TOKEN}/accept`).send({});
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("QUOTATION_ALREADY_ACCEPTED");
    });

    it("maps expiry to 410 QUOTATION_EXPIRED", async () => {
        const service = makePublicService();
        service.acceptQuotation.mockRejectedValue(
            Object.assign(new Error("expired"), { statusCode: 410, code: "QUOTATION_EXPIRED" })
        );
        const res = await request(makeApp(service)).post(`/api/quotations/${TOKEN}/accept`).send({});
        expect(res.status).toBe(410);
        expect(res.body.error.code).toBe("QUOTATION_EXPIRED");
    });
});

describe("POST /api/quotations/:publicToken/reject", () => {
    it("rejects with a bounded reason", async () => {
        const service = makePublicService();
        const res = await request(makeApp(service))
            .post(`/api/quotations/${TOKEN}/reject`)
            .send({ reason: "Price too high" });
        expect(res.status).toBe(200);
        expect(service.rejectQuotation).toHaveBeenCalledWith(TOKEN, "Price too high");
    });

    it("rejects without a reason (optional field)", async () => {
        const service = makePublicService();
        const res = await request(makeApp(service)).post(`/api/quotations/${TOKEN}/reject`).send({});
        expect(res.status).toBe(200);
        expect(service.rejectQuotation).toHaveBeenCalledWith(TOKEN, undefined);
    });

    it("rejects arbitrary/hostile extra fields with 400 (strict schema)", async () => {
        const service = makePublicService();
        const bodies = [
            { status: "accepted" }, // client tries to control state
            { totalPaise: 1 }, // client tries to control totals
            { items: [{ description: "x", quantity: 1, unitPricePaise: 1 }] }, // tries to edit items
            { rogueField: true },
            { reason: { $gt: "" } }, // type confusion
            { reason: 12345 },
        ];
        for (const body of bodies) {
            const res = await request(makeApp(service)).post(`/api/quotations/${TOKEN}/reject`).send(body);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("VALIDATION_ERROR");
        }
        expect(service.rejectQuotation).not.toHaveBeenCalled();
    });

    it("bounds the reason length", async () => {
        const service = makePublicService();
        const res = await request(makeApp(service))
            .post(`/api/quotations/${TOKEN}/reject`)
            .send({ reason: "x".repeat(501) });
        expect(res.status).toBe(400);
    });

    it("404s for a malformed token", async () => {
        const service = makePublicService();
        const res = await request(makeApp(service)).post("/api/quotations/bad-token/reject").send({});
        expect(res.status).toBe(404);
    });
});

describe("customer API security invariants", () => {
    it("customer endpoints are NOT under /api/admin and require no JWT", async () => {
        // Deliberately no Authorization header — must still work.
        const service = makePublicService();
        const res = await request(makeApp(service)).get(`/api/quotations/${TOKEN}`);
        expect(res.status).toBe(200);
    });

    it("internal error is masked (no stack/SQL/path leakage)", async () => {
        const service = makePublicService();
        service.getQuotationByPublicToken.mockRejectedValue(
            new Error('connect ECONNREFUSED at /hidden/path with password "x"')
        );
        const res = await request(makeApp(service)).get(`/api/quotations/${TOKEN}`);
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|\/hidden\/path|password|stack|SELECT/i);
    });

    it("sequential ids and common enumeration patterns all 404 identically", async () => {
        const service = makePublicService();
        const app = makeApp(service);
        for (const probe of ["1", "123", "00000000-0000-0000-0000-000000000000", "GPC-Q-000001", "admin"]) {
            const res = await request(app).get(`/api/quotations/${probe}`);
            expect(res.status).toBe(404);
            expect(res.body.error.code).toBe("NOT_FOUND");
        }
        // None of them ever reached the service.
        expect(service.getQuotationByPublicToken).not.toHaveBeenCalled();
    });
});
