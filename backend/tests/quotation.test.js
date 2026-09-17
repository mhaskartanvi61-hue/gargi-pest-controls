/**
 * V4-P2 quotation tests — service unit tests (injected query/client) and
 * API tests (supertest against a buildApp with the quotation service
 * injected). Follows the same conventions as admin.test.js.
 *
 * DB E2E for quotations lives in db-e2e.test.js (real PostgreSQL).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { signToken } from "../src/services/auth.service.js";
import {
    createQuotationService,
    calculateTotals,
    calculateLineTotal,
    formatQuotationNumber,
    QUOTATION_STATUS_TRANSITIONS,
} from "../src/services/quotation.service.js";

const SECRET = "quotation-test-secret-not-real-0123456789";

function makeToken() {
    return signToken({ sub: 1, username: "gargi_admin", role: "admin" }, SECRET, 3600);
}

function validItems() {
    return [
        { description: "Cockroach treatment — 2 BHK", quantity: 1, unitPricePaise: 150000 },
        { description: "Travel charge", quantity: 1, unitPricePaise: 20000 },
    ];
}

function sampleQuotationRow(overrides = {}) {
    return {
        id: 5,
        quotation_number: "GPC-Q-000001",
        booking_id: 7,
        status: "draft",
        issue_date: "2026-09-13",
        valid_until: "2026-10-13",
        subtotal_paise: 170000,
        discount_paise: 0,
        tax_paise: 0,
        total_paise: 170000,
        currency: "INR",
        customer_notes: null,
        terms_conditions: null,
        internal_notes: null,
        created_at: "2026-09-13T10:00:00.000Z",
        updated_at: "2026-09-13T10:00:00.000Z",
        ...overrides,
    };
}

/** A transaction-capable fake: `client` is a pg-shaped object { query }
 *  backed by the same vi.fn spy. */
function makeTransactionalQuery() {
    const query = vi.fn();
    query.mockImplementation(async () => ({ rows: [], rowCount: 0 }));
    const client = { query };
    const withTransaction = vi.fn(async (fn) => fn(client));
    return { query, client, withTransaction };
}

/* ===========================================================================
 * Financial calculation unit tests (pure functions — the security core)
 * =========================================================================== */
describe("quotation financial calculations (server-side authority)", () => {
    it("computes line totals with integer math", () => {
        expect(calculateLineTotal(3, 125050)).toBe(375150);
        expect(calculateLineTotal(1, 0)).toBe(0);
        expect(calculateLineTotal(100, 999)).toBe(99900);
    });

    it("rejects unsafe line totals", () => {
        expect(() => calculateLineTotal(99999, 999999)).toThrow();
    });

    it("computes subtotal/discount/total correctly (tax pinned to 0)", () => {
        const totals = calculateTotals(validItems(), 20000);
        expect(totals).toEqual({
            subtotalPaise: 170000,
            discountPaise: 20000,
            taxPaise: 0,
            totalPaise: 150000,
        });
    });

    it("defaults discount to zero", () => {
        const totals = calculateTotals(validItems(), undefined);
        expect(totals.totalPaise).toBe(170000);
        expect(totals.discountPaise).toBe(0);
    });

    it("rejects a discount larger than the subtotal", () => {
        expect(() => calculateTotals(validItems(), 170001)).toThrow(
            expect.objectContaining({ statusCode: 400 })
        );
    });

    it("rejects a discount exactly equal to subtotal is allowed (total 0 is valid)", () => {
        const totals = calculateTotals(validItems(), 170000);
        expect(totals.totalPaise).toBe(0);
    });

    it("never returns a negative total", () => {
        expect(() => calculateTotals([{ description: "x item", quantity: 1, unitPricePaise: 100 }], 500)).toThrow();
    });

    it("keeps tax at zero — no GST is invented", () => {
        const totals = calculateTotals(validItems(), undefined);
        expect(totals.taxPaise).toBe(0);
    });
});

describe("quotation number formatting", () => {
    it("formats deterministic GPC-Q-XXXXXX numbers", () => {
        expect(formatQuotationNumber(1)).toBe("GPC-Q-000001");
        expect(formatQuotationNumber(123456)).toBe("GPC-Q-123456");
        expect(formatQuotationNumber(7)).toBe("GPC-Q-000007");
    });
});

describe("quotation status transition map", () => {
    it("matches the V4-P2 lifecycle exactly", () => {
        expect(QUOTATION_STATUS_TRANSITIONS).toEqual({
            draft: ["sent", "cancelled"],
            sent: ["accepted", "rejected", "expired", "cancelled"],
            accepted: [],
            rejected: [],
            expired: [],
            cancelled: [],
        });
    });

    it("never allows accepted/rejected/expired/cancelled to leave terminal states", () => {
        for (const terminal of ["accepted", "rejected", "expired", "cancelled"]) {
            expect(QUOTATION_STATUS_TRANSITIONS[terminal]).toEqual([]);
        }
    });
});

/* ===========================================================================
 * Service unit tests (injected query)
 * =========================================================================== */
describe("quotation service — createQuotation (transactional)", () => {
    it("verifies the booking exists and 404s when missing (no quotation written)", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        query.mockImplementation(async (sql) => {
            if (sql.includes("FROM bookings")) return { rows: [], rowCount: 0 };
            return { rows: [], rowCount: 0 };
        });
        const svc = createQuotationService({ query, withTransaction, notifications: vi.fn() });

        await expect(
            svc.createQuotation({ bookingId: 999, items: validItems() })
        ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });

        // Only the booking lookup ran — no INSERT happened.
        const sqls = query.mock.calls.map((c) => String(c[0]));
        expect(sqls.some((s) => s.includes("INSERT INTO quotations"))).toBe(false);
    });

    it("generates the number server-side from the sequence and inserts items in the same transaction", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        query.mockImplementation(async (sql) => {
            if (sql.includes("FROM bookings")) return { rows: [{ id: 7, name: "C", email: "c@example.com" }], rowCount: 1 };
            if (sql.includes("nextval")) return { rows: [{ n: "42" }], rowCount: 1 };
            if (sql.includes("INSERT INTO quotations")) {
                return { rows: [sampleQuotationRow({ quotation_number: "GPC-Q-000042" })], rowCount: 1 };
            }
            if (sql.includes("INSERT INTO quotation_items")) {
                return { rows: [{ id: 1, description: "x item", quantity: 1, unit_price_paise: 100, line_total_paise: 100 }], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        });
        const svc = createQuotationService({ query, withTransaction, notifications: vi.fn() });

        const q = await svc.createQuotation({ bookingId: 7, items: validItems() });

        expect(q.quotation_number).toBe("GPC-Q-000042");
        expect(q.status).toBe("draft");
        const sqls = query.mock.calls.map((c) => String(c[0]));
        expect(sqls.filter((s) => s.includes("INSERT INTO quotation_items")).length).toBe(2);
    });

    it("never writes client-supplied totals — the server recalculates", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        let insertedParams = null;
        query.mockImplementation(async (sql, params) => {
            if (sql.includes("FROM bookings")) return { rows: [{ id: 7 }], rowCount: 1 };
            if (sql.includes("nextval")) return { rows: [{ n: "1" }], rowCount: 1 };
            if (sql.includes("INSERT INTO quotations")) {
                insertedParams = params;
                return { rows: [sampleQuotationRow()], rowCount: 1 };
            }
            if (sql.includes("INSERT INTO quotation_items")) {
                return { rows: [{ id: 1 }], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        });
        const svc = createQuotationService({ query, withTransaction, notifications: vi.fn() });

        await svc.createQuotation({
            bookingId: 7,
            items: [
                { description: "Cockroach treatment — 2 BHK", quantity: 2, unitPricePaise: 100000 },
            ],
        });

        // subtotal = 2 × 100000 = 200000 — server math, not client claims.
        expect(insertedParams[4]).toBe(200000); // subtotal_paise
        expect(insertedParams[5]).toBe(0); // discount_paise
        expect(insertedParams[6]).toBe(0); // tax_paise
        expect(insertedParams[7]).toBe(200000); // total_paise
    });
});

describe("quotation service — updateQuotation (draft-only, guarded)", () => {
    it("404s for a missing quotation", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        query.mockResolvedValue({ rows: [], rowCount: 0 });
        const svc = createQuotationService({ query, withTransaction, notifications: vi.fn() });
        expect(await svc.updateQuotation(999, { discountPaise: 0 })).toBeNull();
    });

    it("refuses to edit a sent quotation (409) and never writes", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        query.mockImplementation(async (sql) => {
            // Service reads the row FOR UPDATE (unqualified columns, no alias).
            if (sql.includes("FROM quotations WHERE id = $1 FOR UPDATE")) {
                return { rows: [sampleQuotationRow({ status: "sent" })], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        });
        const svc = createQuotationService({ query, withTransaction, notifications: vi.fn() });

        await expect(
            svc.updateQuotation(5, { discountPaise: 100 })
        ).rejects.toMatchObject({ statusCode: 409, code: "QUOTATION_NOT_EDITABLE" });

        const sqls = query.mock.calls.map((c) => String(c[0]));
        expect(sqls.some((s) => s.includes("UPDATE quotations") && s.includes("SET subtotal_paise"))).toBe(false);
    });

    it("recalculates totals from the existing items when only discount changes", async () => {
        const { query, withTransaction } = makeTransactionalQuery();
        let updateParams = null;
        query.mockImplementation(async (sql, params) => {
            // Read the current row FOR UPDATE (unqualified columns, no alias).
            if (sql.includes("FROM quotations WHERE id = $1 FOR UPDATE")) {
                return { rows: [sampleQuotationRow()], rowCount: 1 };
            }
            // Load existing items when the patch does not supply new ones.
            if (sql.includes("FROM quotation_items") && sql.includes("description, quantity, unit_price_paise")) {
                return {
                    rows: [
                        { description: "Cockroach treatment — 2 BHK", quantity: 1, unit_price_paise: 150000 },
                        { description: "Travel charge", quantity: 1, unit_price_paise: 20000 },
                    ],
                    rowCount: 2,
                };
            }
            if (sql.includes("UPDATE quotations")) {
                updateParams = params;
                return { rows: [sampleQuotationRow({ discount_paise: 20000, total_paise: 150000 })], rowCount: 1 };
            }
            if (sql.includes("FROM quotation_items")) {
                return { rows: [{ id: 1 }], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        });
        const svc = createQuotationService({ query, withTransaction, notifications: vi.fn() });

        await svc.updateQuotation(5, { discountPaise: 20000 });

        // subtotal 170000 - discount 20000 + tax 0 = 150000 (server-side math)
        expect(updateParams[1]).toBe(170000);
        expect(updateParams[2]).toBe(20000);
        expect(updateParams[3]).toBe(0);
        expect(updateParams[4]).toBe(150000);
    });
});

describe("quotation service — updateQuotationStatus (transitions + notifications)", () => {
    function makeStatusService(current, updatedRow) {
        const query = vi
            .fn()
            .mockResolvedValueOnce({ rows: [{ status: current }], rowCount: 1 })
            .mockResolvedValue({ rows: [updatedRow || sampleQuotationRow({ status: "sent" })], rowCount: 1 });
        const notifications = vi.fn();
        const svc = createQuotationService({ query, withTransaction: vi.fn(), notifications });
        return { svc, query, notifications };
    }

    it("allows every valid hop", async () => {
        const cases = [
            ["draft", "sent"],
            ["draft", "cancelled"],
            ["sent", "accepted"],
            ["sent", "rejected"],
            ["sent", "expired"],
            ["sent", "cancelled"],
        ];
        for (const [current, target] of cases) {
            const { svc } = makeStatusService(current, sampleQuotationRow({ status: target }));
            const row = await svc.updateQuotationStatus(5, target);
            expect(row.status).toBe(target);
        }
    });

    it("rejects every invalid hop with 409 and never writes", async () => {
        const cases = [
            ["draft", "accepted"],
            ["draft", "rejected"],
            ["draft", "expired"],
            ["sent", "draft"],
            ["sent", "sent"],
            ["accepted", "draft"],
            ["accepted", "sent"],
            ["accepted", "cancelled"],
            ["rejected", "accepted"],
            ["rejected", "sent"],
            ["expired", "accepted"],
            ["cancelled", "accepted"],
            ["cancelled", "sent"],
        ];
        for (const [current, target] of cases) {
            const query = vi.fn().mockResolvedValueOnce({ rows: [{ status: current }], rowCount: 1 });
            const svc = createQuotationService({ query, withTransaction: vi.fn(), notifications: vi.fn() });
            await expect(svc.updateQuotationStatus(5, target)).rejects.toMatchObject({
                statusCode: 409,
                code: "INVALID_STATUS_TRANSITION",
            });
            expect(query).toHaveBeenCalledTimes(1); // SELECT only — no UPDATE
        }
    });

    it("returns null for a missing quotation", async () => {
        const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
        const svc = createQuotationService({ query, withTransaction: vi.fn(), notifications: vi.fn() });
        expect(await svc.updateQuotationStatus(999, "sent")).toBeNull();
    });

    it("enqueues QUOTE_* notifications through the V3 system (recipient = booking email)", async () => {
        const cases = [
            ["sent", "QUOTE_SENT"],
            ["accepted", "QUOTE_ACCEPTED"],
            ["rejected", "QUOTE_REJECTED"],
            ["expired", "QUOTE_EXPIRED"],
        ];
        for (const [target, type] of cases) {
            const query = vi
                .fn()
                .mockResolvedValueOnce({ rows: [{ status: target === "sent" ? "draft" : "sent" }], rowCount: 1 })
                .mockResolvedValueOnce({ rows: [sampleQuotationRow({ status: target })], rowCount: 1 })
                .mockResolvedValueOnce({ rows: [{ email: "c@example.com" }], rowCount: 1 });
            const notifications = vi.fn();
            const svc = createQuotationService({ query, withTransaction: vi.fn(), notifications });
            await svc.updateQuotationStatus(5, target);
            expect(notifications).toHaveBeenCalledWith(
                expect.objectContaining({ bookingId: 7, type, recipient: "c@example.com" })
            );
        }
    });

    it("notification lookup failure never fails the status update", async () => {
        const query = vi
            .fn()
            .mockResolvedValueOnce({ rows: [{ status: "draft" }], rowCount: 1 })
            .mockResolvedValueOnce({ rows: [sampleQuotationRow({ status: "sent" })], rowCount: 1 })
            .mockRejectedValueOnce(new Error("connect ECONNREFUSED at /hidden/path"))
            .mockResolvedValue({ rows: [{ email: "" }], rowCount: 0 });
        const notifications = vi.fn();
        const svc = createQuotationService({ query, withTransaction: vi.fn(), notifications });

        const row = await svc.updateQuotationStatus(5, "sent");
        expect(row.status).toBe("sent"); // update succeeded anyway
        expect(notifications).not.toHaveBeenCalled();
    });

    it("guarded UPDATE: concurrent status change → 409, no silent overwrite", async () => {
        const query = vi
            .fn()
            .mockResolvedValueOnce({ rows: [{ status: "draft" }], rowCount: 1 })
            .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // UPDATE matched nothing
            .mockResolvedValueOnce({ rows: [{ status: "cancelled" }], rowCount: 1 }); // re-read
        const svc = createQuotationService({ query, withTransaction: vi.fn(), notifications: vi.fn() });
        await expect(svc.updateQuotationStatus(5, "sent")).rejects.toMatchObject({
            statusCode: 409,
            code: "INVALID_STATUS_TRANSITION",
        });
    });
});

/* ===========================================================================
 * API tests (supertest)
 * =========================================================================== */
function makeService(overrides = {}) {
    return {
        createQuotation: vi.fn().mockResolvedValue(
            overrides.create === undefined
                ? Object.assign(sampleQuotationRow(), { items: [] })
                : overrides.create
        ),
        listQuotations: vi.fn().mockResolvedValue({
            quotations: [Object.assign(sampleQuotationRow(), { customer_name: "Test Customer" })],
            total: 1,
            limit: 20,
            offset: 0,
        }),
        getQuotationById: vi.fn().mockResolvedValue(overrides.get === undefined ? Object.assign(sampleQuotationRow(), { booking: { id: 7, name: "Test Customer" } }) : overrides.get),
        updateQuotation: vi.fn().mockResolvedValue(overrides.update === undefined ? sampleQuotationRow() : overrides.update),
        updateQuotationStatus: vi.fn().mockResolvedValue(sampleQuotationRow({ status: "sent" })),
        QUOTATION_STATUS_TRANSITIONS,
    };
}

function makeApp(service) {
    return buildApp({ quotationService: service, jwtSecret: SECRET });
}

describe("POST /api/admin/quotations", () => {
    let token;
    beforeEach(() => {
        token = makeToken();
    });

    it("rejects unauthenticated requests with 401", async () => {
        const res = await request(makeApp(makeService())).post("/api/admin/quotations").send({});
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("UNAUTHORIZED");
    });

    it("creates a quotation with valid input", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({ bookingId: 7, items: validItems() });
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.quotation.quotation_number).toBe("GPC-Q-000001");
        expect(service.createQuotation).toHaveBeenCalledWith(
            expect.objectContaining({ bookingId: 7 })
        );
    });

    it("rejects missing booking / empty items / bad values with 400", async () => {
        const cases = [
            { items: validItems() }, // no bookingId
            { bookingId: 7 }, // no items
            { bookingId: 7, items: [] }, // empty items
            { bookingId: 0, items: validItems() }, // invalid bookingId
            { bookingId: 7, items: [{ description: "x", quantity: 1, unitPricePaise: 100 }] }, // short description
            { bookingId: 7, items: [{ description: "valid desc", quantity: 0, unitPricePaise: 100 }] }, // zero qty
            { bookingId: 7, items: [{ description: "valid desc", quantity: -1, unitPricePaise: 100 }] }, // negative qty
            { bookingId: 7, items: [{ description: "valid desc", quantity: 1.5, unitPricePaise: 100 }] }, // float qty
            { bookingId: 7, items: [{ description: "valid desc", quantity: 1, unitPricePaise: -5 }] }, // negative price
            { bookingId: 7, items: [{ description: "valid desc", quantity: 1, unitPricePaise: 1.5 }] }, // float price
            { bookingId: 7, items: validItems(), discountPaise: -1 }, // negative discount
            { bookingId: 7, items: validItems(), discountPaise: 1.5 }, // float discount
            { bookingId: 7, items: validItems(), issueDate: "2026-13-40" }, // invalid date
            { bookingId: 7, items: validItems(), validUntil: "2026-01-01", issueDate: "2026-12-31" }, // validUntil < issueDate
            { bookingId: 7, items: validItems(), rogueField: true }, // arbitrary field
        ];
        for (const body of cases) {
            const res = await request(makeApp(makeService()))
                .post("/api/admin/quotations")
                .set("Authorization", `Bearer ${token}`)
                .send(body);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("VALIDATION_ERROR");
            expect(JSON.stringify(res.body)).not.toMatch(/stack|at \//i);
        }
    });

    it("returns 404 when the booking does not exist", async () => {
        const service = makeService({ create: null });
        // create throws httpError(404) in real service; emulate via rejection
        service.createQuotation.mockRejectedValue(
            Object.assign(new Error("Booking not found"), { statusCode: 404, code: "NOT_FOUND" })
        );
        const res = await request(makeApp(service))
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({ bookingId: 424242, items: validItems() });
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("never leaks internals on service failure", async () => {
        const service = makeService();
        service.createQuotation.mockRejectedValue(new Error('connect ECONNREFUSED at /hidden/path with password "x"'));
        const res = await request(makeApp(service))
            .post("/api/admin/quotations")
            .set("Authorization", `Bearer ${token}`)
            .send({ bookingId: 7, items: validItems() });
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|\/hidden\/path|password|stack/i);
    });
});

describe("GET /api/admin/quotations", () => {
    let token;
    beforeEach(() => {
        token = makeToken();
    });

    it("rejects unauthenticated requests with 401", async () => {
        const res = await request(makeApp(makeService())).get("/api/admin/quotations");
        expect(res.status).toBe(401);
    });

    it("returns quotations for a valid token", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .get("/api/admin/quotations?limit=5&offset=10&status=draft")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(Array.isArray(res.body.quotations)).toBe(true);
        expect(service.listQuotations).toHaveBeenCalledWith(
            expect.objectContaining({ status: "draft", limit: 5, offset: 10 })
        );
    });

    it("rejects invalid status filters with 400", async () => {
        const res = await request(makeApp(makeService()))
            .get("/api/admin/quotations?status=not-a-status")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(400);
    });
});

describe("GET /api/admin/quotations/:id", () => {
    let token;
    beforeEach(() => {
        token = makeToken();
    });

    it("returns the quotation with booking info", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .get("/api/admin/quotations/5")
            .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.quotation.id).toBe(5);
        expect(res.body.quotation.booking.name).toBe("Test Customer");
    });

    it("404 for unknown id, 400 for invalid id", async () => {
        const service = makeService({ get: null });
        const missing = await request(makeApp(service))
            .get("/api/admin/quotations/999999")
            .set("Authorization", `Bearer ${token}`);
        expect(missing.status).toBe(404);

        const invalid = await request(makeApp(makeService()))
            .get("/api/admin/quotations/not-an-id")
            .set("Authorization", `Bearer ${token}`);
        expect(invalid.status).toBe(400);
    });
});

describe("PATCH /api/admin/quotations/:id and /status", () => {
    let token;
    beforeEach(() => {
        token = makeToken();
    });

    it("patches a draft and returns the updated quotation", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .patch("/api/admin/quotations/5")
            .set("Authorization", `Bearer ${token}`)
            .send({ discountPaise: 20000 });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(service.updateQuotation).toHaveBeenCalledWith(5, { discountPaise: 20000 });
    });

    it("404 when updating a missing quotation", async () => {
        const service = makeService({ update: null });
        const res = await request(makeApp(service))
            .patch("/api/admin/quotations/999")
            .set("Authorization", `Bearer ${token}`)
            .send({ discountPaise: 0 });
        expect(res.status).toBe(404);
    });

    it("surfaces 409 QUOTATION_NOT_EDITABLE for non-draft quotations", async () => {
        const service = makeService();
        service.updateQuotation.mockRejectedValue(
            Object.assign(new Error("Only draft quotations can be edited."), {
                statusCode: 409,
                code: "QUOTATION_NOT_EDITABLE",
            })
        );
        const res = await request(makeApp(service))
            .patch("/api/admin/quotations/5")
            .set("Authorization", `Bearer ${token}`)
            .send({ discountPaise: 0 });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("QUOTATION_NOT_EDITABLE");
    });

    it("rejects invalid status values with 400 and unauthorized with 401", async () => {
        const bad = await request(makeApp(makeService()))
            .patch("/api/admin/quotations/5/status")
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "published" });
        expect(bad.status).toBe(400);

        const unauth = await request(makeApp(makeService()))
            .patch("/api/admin/quotations/5/status")
            .send({ status: "sent" });
        expect(unauth.status).toBe(401);
    });

    it("updates status with a valid transition", async () => {
        const service = makeService();
        const res = await request(makeApp(service))
            .patch("/api/admin/quotations/5/status")
            .set("Authorization", `Bearer ${token}`)
            .send({ status: "sent" });
        expect(res.status).toBe(200);
        expect(res.body.quotation.status).toBe("sent");
        expect(service.updateQuotationStatus).toHaveBeenCalledWith(5, "sent");
    });

    it("empty PATCH body → 400 (at least one field required)", async () => {
        const res = await request(makeApp(makeService()))
            .patch("/api/admin/quotations/5")
            .set("Authorization", `Bearer ${token}`)
            .send({});
        expect(res.status).toBe(400);
    });
});
