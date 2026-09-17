/**
 * V4-P4 invoice/receipt service — generated ONLY from verified payment success.
 *
 *   payment verified (verifyPayment / webhook payment.captured)
 *        ↓ (guarded transition pending/authorized → paid)
 *   invoiceService.ensureInvoiceForPayment(paymentRow)
 *        ↓ (UNIQUE(payment_id) — structurally idempotent)
 *   one paid invoice + INVOICE_GENERATED notification
 *
 * Critical business rules:
 *   - Quotation acceptance NEVER creates an invoice. The ONLY entry point is
 *     a payment row that the payment service has already transitioned to
 *     'paid' through signature verification / webhook validation.
 *   - Idempotent: repeated payment-success/webhook events hit
 *     ON CONFLICT (payment_id) DO NOTHING and return the existing invoice.
 *     Duplicate webhooks therefore cannot create duplicate invoices — the
 *     database UNIQUE constraint is the final authority.
 *   - Failed, pending, cancelled, refunded or invalid payments never reach
 *     this service (the payment service only calls it on the paid
 *     transition), and the service re-verifies status defensively.
 *   - All amounts are integer paise copied SERVER-SIDE: total from the
 *     verified payment, subtotal/discount/tax from the quotation linked to
 *     the payment's booking when one exists (defaults keep the financial
 *     CHECK satisfiable without inventing numbers).
 *   - Invoice numbers come from invoice_number_seq (INV-000001), never from
 *     customer data, never from the client.
 *   - Customer receipt tokens are 256-bit CSPRNG Base64URL (same scheme as
 *     quotation public tokens) minted server-side; internal ids are never
 *     exposed through them.
 *   - Notifications reuse the V3 architecture (fire-and-forget); a
 *     notification failure never affects the invoice or payment state.
 */

const crypto = require("node:crypto");
const { query: defaultQuery, withTransaction: defaultWithTransaction } = require("../db/database");
const { enqueueNotification: defaultEnqueueNotification } = require("./notification.service");

function httpError(statusCode, code, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

/** 256 bits of CSPRNG, URL-safe Base64 (43 chars) — same scheme as V4-P3. */
function generateCustomerToken() {
    return crypto.randomBytes(32).toString("base64url");
}

/** Token format guard (mirrors customer-quotation.service.js). */
const CUSTOMER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,86}$/;

function isValidCustomerTokenShape(token) {
    return typeof token === "string" && CUSTOMER_TOKEN_PATTERN.test(token);
}

/** Admin-facing invoice columns (fixed allowlist). */
const INVOICE_COLUMNS = `
    id, payment_id, booking_id, quotation_id, invoice_number, status,
    subtotal_paise, discount_paise, tax_paise, total_paise, amount_paise,
    currency, payment_reference, payment_method, issue_date,
    created_at, updated_at
`;

/** Customer-facing columns — never includes internal ids beyond the safe refs. */
const CUSTOMER_INVOICE_COLUMNS = `
    invoice_number, status, subtotal_paise, discount_paise, tax_paise,
    total_paise, currency, payment_reference, issue_date
`;

/** DATE columns come back as JS Dates — normalize to YYYY-MM-DD. */
function serializeDate(value) {
    if (value instanceof Date) {
        const y = value.getFullYear();
        const m = String(value.getMonth() + 1).padStart(2, "0");
        const d = String(value.getDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
    }
    return value;
}

function serializeInvoice(row) {
    return {
        id: row.id,
        paymentId: row.payment_id,
        bookingId: row.booking_id,
        quotationId: row.quotation_id,
        invoiceNumber: row.invoice_number,
        status: row.status,
        subtotalPaise: row.subtotal_paise,
        discountPaise: row.discount_paise,
        taxPaise: row.tax_paise,
        totalPaise: row.total_paise,
        amountPaise: row.amount_paise,
        currency: row.currency,
        paymentReference: row.payment_reference,
        paymentMethod: row.payment_method,
        issueDate: serializeDate(row.issue_date),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

/** Safe customer payload: no internal ids, no tokens, no admin data. */
function serializeCustomerInvoice(row) {
    return {
        invoiceNumber: row.invoice_number,
        status: row.status,
        subtotalPaise: row.subtotal_paise,
        discountPaise: row.discount_paise,
        taxPaise: row.tax_paise,
        totalPaise: row.total_paise,
        currency: row.currency,
        paymentReference: row.payment_reference,
        issueDate: serializeDate(row.issue_date),
    };
}

function createInvoiceService({
    query = defaultQuery,
    withTransaction = defaultWithTransaction,
    notifications = defaultEnqueueNotification,
} = {}) {
    /**
     * Generate the invoice for a VERIFIED paid payment — or return the
     * existing one. This is the single idempotent generation point.
     *
     * @param {object} paymentRow  The payment row AFTER its paid transition
     *   (must include id, booking_id, status, amount_paise, currency,
     *   provider_payment_id). The service defensively re-checks status.
     * @returns {{ invoice: object, created: boolean }} created=false when the
     *   invoice already existed (duplicate webhook / replay).
     */
    async function ensureInvoiceForPayment(paymentRow) {
        if (!paymentRow || !paymentRow.id) {
            throw httpError(400, "INVALID_INPUT", "Payment reference required");
        }
        // Defensive re-check: only a paid payment can produce an invoice.
        if (paymentRow.status !== "paid") {
            throw httpError(409, "PAYMENT_NOT_PAID", "Invoice can only be generated for a successful payment");
        }

        return withTransaction(async (client) => {
            // Lock the payment row so concurrent webhook + verify cannot both
            // mint; the UNIQUE(payment_id) index is the structural guarantee.
            const locked = await client.query(
                `SELECT id, booking_id, quotation_id, status, amount_paise, currency,
                        provider, provider_payment_id
                 FROM payments WHERE id = $1 FOR UPDATE`,
                [paymentRow.id]
            );
            const payment = locked.rows[0];
            if (!payment) {
                throw httpError(404, "NOT_FOUND", "Payment not found");
            }
            if (payment.status !== "paid") {
                throw httpError(409, "PAYMENT_NOT_PAID", "Invoice can only be generated for a successful payment");
            }

            // Idempotent fast path: invoice already exists for this payment.
            const existing = await client.query(
                `SELECT ${INVOICE_COLUMNS} FROM invoices WHERE payment_id = $1`,
                [payment.id]
            );
            if (existing.rows[0]) {
                return { invoice: serializeInvoice(existing.rows[0]), created: false };
            }

            // Quotation financials for this payment. V4-P6: a
            // quotation-linked payment (payments.quotation_id) receipts the
            // EXACT quotation it paid — the heuristics below only apply to
            // legacy booking-level payments. Server-copied only; when no
            // quotation exists the payment amount is the whole document
            // (subtotal = total, discount/tax 0) — no invented values.
            let quotation = null;
            if (payment.quotation_id) {
                const q = await client.query(
                    `SELECT subtotal_paise, discount_paise, tax_paise, total_paise, id
                     FROM quotations
                     WHERE id = $1
                     LIMIT 1`,
                    [payment.quotation_id]
                );
                quotation = q.rows[0] || null;
                // A linked payment must reference an existing quotation; a
                // dangling link is a data-integrity fault, not something to
                // silently misinvoice (ON DELETE RESTRICT makes this
                // unreachable in practice — the check is defensive).
                if (!quotation) {
                    throw httpError(
                        409,
                        "INVOICE_QUOTATION_MISSING",
                        "Linked quotation for this payment could not be found; invoice not generated"
                    );
                }
            } else {
                const q = await client.query(
                    `SELECT subtotal_paise, discount_paise, tax_paise, total_paise, id
                     FROM quotations
                     WHERE booking_id = $1 AND status IN ('accepted', 'sent')
                     ORDER BY id DESC
                     LIMIT 1`,
                    [payment.booking_id]
                );
                quotation = q.rows[0] || null;
            }

            const subtotalPaise = quotation ? quotation.subtotal_paise : payment.amount_paise;
            const discountPaise = quotation ? quotation.discount_paise : 0;
            const taxPaise = quotation ? quotation.tax_paise : 0;

            // The invoice must receipt exactly what was paid. A quotation
            // whose stored total differs from the verified payment amount
            // cannot be receipted against this payment without inventing a
            // reconciliation policy — refuse loudly rather than misinvoice.
            const expectedTotal = quotation ? quotation.total_paise : payment.amount_paise;
            if (expectedTotal !== payment.amount_paise) {
                throw httpError(
                    409,
                    "INVOICE_AMOUNT_MISMATCH",
                    "Payment amount does not match the quotation total; invoice not generated"
                );
            }

            // Server-side invoice number (INV-000001) — never client data.
            const seq = await client.query("SELECT nextval('invoice_number_seq') AS n");
            const invoiceNumber = "INV-" + String(seq.rows[0].n).padStart(6, "0");
            const customerToken = generateCustomerToken();

            // Idempotent insert: ON CONFLICT (payment_id) DO NOTHING covers a
            // race that slips past the SELECT (the UNIQUE index is authority).
            const inserted = await client.query(
                `INSERT INTO invoices
                    (payment_id, booking_id, quotation_id, invoice_number, status,
                     subtotal_paise, discount_paise, tax_paise, total_paise,
                     amount_paise, currency, payment_reference, payment_method,
                     customer_token, issue_date)
                 VALUES ($1, $2, $3, $4, 'paid',
                         $5, $6, $7, $8,
                         $9, $10, $11, $12,
                         $13, CURRENT_DATE)
                 ON CONFLICT (payment_id) DO NOTHING
                 RETURNING ${INVOICE_COLUMNS}`,
                [
                    payment.id,
                    payment.booking_id,
                    quotation ? quotation.id : null,
                    invoiceNumber,
                    subtotalPaise,
                    discountPaise,
                    taxPaise,
                    expectedTotal,
                    payment.amount_paise,
                    payment.currency,
                    payment.provider_payment_id || null,
                    payment.provider || null,
                    customerToken,
                ]
            );

            let invoiceRow = inserted.rows[0];
            if (!invoiceRow) {
                // Lost a race — return the winner's invoice (still exactly one).
                const winner = await client.query(
                    `SELECT ${INVOICE_COLUMNS} FROM invoices WHERE payment_id = $1`,
                    [payment.id]
                );
                invoiceRow = winner.rows[0];
                return { invoice: serializeInvoice(invoiceRow), created: false };
            }

            // V4-P6: a payment retried after an invoice-generation failure
            // just succeeded — clear its retry marker (best-effort; a failure
            // here must never fail the invoice that was just created).
            try {
                await client.query(
                    `UPDATE payments SET invoice_error = NULL, updated_at = now() WHERE id = $1 AND invoice_error IS NOT NULL`,
                    [payment.id]
                );
            } catch (err) {
                console.error(`[invoice] could not clear invoice_error for payment ${payment.id}: ${err.message}`);
            }

            // V3 notification architecture: fire-and-forget; failure never
            // affects the invoice or payment state.
            try {
                const booking = await client.query(
                    "SELECT email FROM bookings WHERE id = $1",
                    [payment.booking_id]
                );
                const email = (booking.rows[0] && booking.rows[0].email) || "";
                notifications({
                    bookingId: payment.booking_id,
                    type: "INVOICE_GENERATED",
                    recipient: email,
                });
            } catch (err) {
                console.error(`[notification] enqueue failed for invoice ${invoiceRow.invoice_number}: ${err.message}`);
            }

            return { invoice: serializeInvoice(invoiceRow), created: true };
        });
    }

    /** Admin list — newest first, optional booking filter, paginated. */
    async function listInvoices({ bookingId, limit = 20, offset = 0 } = {}) {
        const params = [];
        const conditions = [];
        if (bookingId !== undefined) {
            params.push(bookingId);
            conditions.push(`i.booking_id = $${params.length}`);
        }
        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        params.push(limit, offset);

        const result = await query(
            `SELECT count(*) OVER () AS total_count, ${INVOICE_COLUMNS}
             FROM invoices i
             ${where}
             ORDER BY i.id DESC
             LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params
        );
        const total = result.rows[0] ? Number(result.rows[0].total_count) : 0;
        return { invoices: result.rows.map(serializeInvoice), total };
    }

    /** Admin detail by invoice id. */
    async function getInvoiceById(id) {
        const result = await query(
            `SELECT ${INVOICE_COLUMNS} FROM invoices i WHERE i.id = $1`,
            [id]
        );
        return result.rows[0] ? serializeInvoice(result.rows[0]) : null;
    }

    /** Admin lookup: the invoice for a booking (latest). */
    async function getInvoiceByBookingId(bookingId) {
        const result = await query(
            `SELECT ${INVOICE_COLUMNS} FROM invoices i
             WHERE i.booking_id = $1
             ORDER BY i.id DESC
             LIMIT 1`,
            [bookingId]
        );
        return result.rows[0] ? serializeInvoice(result.rows[0]) : null;
    }

    /**
     * Customer receipt lookup by public token. Unknown and malformed tokens
     * are indistinguishable (404) — no token enumeration, no IDOR.
     */
    async function getInvoiceByCustomerToken(token) {
        if (!isValidCustomerTokenShape(token)) {
            throw httpError(404, "NOT_FOUND", "Invoice not found");
        }
        const result = await query(
            `SELECT ${CUSTOMER_INVOICE_COLUMNS}
             FROM invoices
             WHERE customer_token = $1`,
            [token]
        );
        const row = result.rows[0];
        if (!row) {
            throw httpError(404, "NOT_FOUND", "Invoice not found");
        }
        return serializeCustomerInvoice(row);
    }

    /**
     * Admin: the receipt token for an invoice (for building the customer
     * receipt link). Returns null when the invoice exists but has no token
     * (legacy rows), undefined never (404 handled by the controller via
     * getInvoiceById first).
     */
    async function getReceiptTokenByInvoiceId(id) {
        const result = await query(
            "SELECT customer_token FROM invoices WHERE id = $1",
            [id]
        );
        const row = result.rows[0];
        if (!row) return undefined; // invoice does not exist
        return row.customer_token || null; // null = valid invoice, no token
    }

    return {
        ensureInvoiceForPayment,
        listInvoices,
        getInvoiceById,
        getInvoiceByBookingId,
        getInvoiceByCustomerToken,
        getReceiptTokenByInvoiceId,
    };
}

module.exports = {
    createInvoiceService,
    generateCustomerToken,
    isValidCustomerTokenShape,
    serializeInvoice,
    serializeCustomerInvoice,
};
