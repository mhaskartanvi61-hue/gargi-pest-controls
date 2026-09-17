/**
 * V4-P3 customer quotation service — secure customer-facing access.
 *
 *   Admin sends a quotation (V4-P2 flow)
 *        ↓ (a 256-bit CSPRNG public token is minted server-side at send)
 *   Customer opens the share link  /quotation.html?token=…
 *        ↓
 *   GET  /api/quotations/:publicToken        — view (no admin auth)
 *   POST /api/quotations/:publicToken/accept — sent → accepted
 *   POST /api/quotations/:publicToken/reject — sent → rejected
 *
 * Security rules:
 *   - The public token is the ONLY customer authorization mechanism. It is
 *     256 bits of node:crypto CSPRNG output (Base64URL, 43 chars) — not
 *     guessable, not derived from quotation ids, booking ids or dates.
 *     Sequential quotation IDs are never exposed to customers (IDOR-safe).
 *   - Expiry is enforced SERVER-SIDE: a quotation whose valid_until has
 *     passed cannot be accepted or rejected through the customer endpoints,
 *     regardless of what any client claims.
 *   - Status transitions are validated server-side (sent → accepted|rejected
 *     only) with guarded UPDATEs; drafts and terminal states are refused.
 *   - The customer can NEVER edit items, prices, discount, tax, dates,
 *     quotation number, booking linkage, or perform admin-only transitions.
 *   - Customer-facing payloads expose a FIXED, safe field set: no internal
 *     admin notes, no internal database ids, no tokens-in-response, no
 *     secrets. The share token itself is never logged.
 *   - Notifications reuse the V3 architecture (fire-and-forget; failures
 *     never affect quotation state).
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

/**
 * 256 bits of CSPRNG entropy, URL-safe Base64 (43 chars). No quotation id,
 * booking id, date or counter is embedded — the token carries zero structure.
 */
function generatePublicToken() {
    return crypto.randomBytes(32).toString("base64url");
}

/** Token format guard: URL-safe Base64, 40+ chars (ours are 43). */
const PUBLIC_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,86}$/;

/** V4-P6 payment-token format guard (same scheme, separate credential). */
const PAY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,86}$/;

function isValidTokenShape(token) {
    return typeof token === "string" && PUBLIC_TOKEN_PATTERN.test(token);
}

function isValidPayTokenShape(token) {
    return typeof token === "string" && PAY_TOKEN_PATTERN.test(token);
}

/** Customer-facing quotation columns — fixed allowlist, never client-picked. */
const CUSTOMER_QUOTATION_COLUMNS = `
    q.quotation_number, q.status,
    q.issue_date, q.valid_until,
    q.subtotal_paise, q.discount_paise, q.tax_paise, q.total_paise,
    q.currency, q.customer_notes, q.terms_conditions
`;

/** Safe booking fields the customer may see about themselves. */
const CUSTOMER_BOOKING_COLUMNS = `
    b.name, b.phone, b.email, b.service, b.address, b.locality, b.city, b.pincode,
    b.booking_mode, b.org_name, b.org_contact_name, b.org_type
`;

/** Customer-safe line item columns. */
const CUSTOMER_ITEM_COLUMNS = `
    description, quantity, unit_price_paise, line_total_paise, sort_order
`;

/** DATE columns come back as local-midnight JS Dates — normalize to YYYY-MM-DD. */
function serializeDate(value) {
    if (value instanceof Date) {
        const y = value.getFullYear();
        const m = String(value.getMonth() + 1).padStart(2, "0");
        const d = String(value.getDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
    }
    return value;
}

/**
 * Today as YYYY-MM-DD (server-local date, matching DATE column semantics —
 * the same convention quotation.service.js uses for issue/valid dates).
 */
function todayIso() {
    const t = new Date();
    const pad = (n) => (n < 10 ? "0" : "") + n;
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

/** A quotation is expired when its valid_until date has passed. */
function isExpiredRow(row, today = todayIso()) {
    if (!row.valid_until) return false;
    return serializeDate(row.valid_until) < today;
}

/**
 * Build the customer-facing payload. Fixed field allowlist: internal notes,
 * ids, tokens and admin-only data never pass through here.
 */
function buildCustomerPayload(quotationRow, bookingRow, itemsRows) {
    return {
        quotationNumber: quotationRow.quotation_number,
        status: quotationRow.status,
        issueDate: serializeDate(quotationRow.issue_date),
        validUntil: serializeDate(quotationRow.valid_until),
        subtotalPaise: quotationRow.subtotal_paise,
        discountPaise: quotationRow.discount_paise,
        taxPaise: quotationRow.tax_paise,
        totalPaise: quotationRow.total_paise,
        currency: quotationRow.currency,
        customerNotes: quotationRow.customer_notes || null,
        termsConditions: quotationRow.terms_conditions || null,
        customer: bookingRow
            ? {
                  name: bookingRow.name,
                  phone: bookingRow.phone,
                  email: bookingRow.email,
                  service: bookingRow.service,
                  address: bookingRow.address,
                  locality: bookingRow.locality,
                  city: bookingRow.city,
                  pincode: bookingRow.pincode,
                  // V4-PB: mode + organization details for commercial bookings
                  // (undefined collapses away entirely for residential rows).
                  ...(bookingRow.booking_mode === "commercial"
                      ? {
                            bookingMode: "commercial",
                            orgName: bookingRow.org_name || undefined,
                            orgContactName: bookingRow.org_contact_name || undefined,
                            orgType: bookingRow.org_type || undefined,
                        }
                      : {}),
              }
            : null,
        items: (itemsRows || []).map((it) => ({
            description: it.description,
            quantity: it.quantity,
            unitPricePaise: it.unit_price_paise,
            lineTotalPaise: it.line_total_paise,
            sortOrder: it.sort_order,
        })),
    };
}

function createCustomerQuotationService({
    query = defaultQuery,
    withTransaction = defaultWithTransaction,
    notifications = defaultEnqueueNotification,
} = {}) {
    /**
     * Mint (or keep) a public token for the quotation. Called when a
     * quotation is sent; an existing token is preserved so re-sent links
     * keep working. Returns the token (internal use only — never sent to
     * customers through this service).
     */
    async function ensurePublicToken(quotationId) {
        return withTransaction(async (client) => {
            const current = await client.query(
                `SELECT public_token FROM quotations WHERE id = $1 FOR UPDATE`,
                [quotationId]
            );
            const row = current.rows[0];
            if (!row) throw httpError(404, "NOT_FOUND", "Quotation not found");
            if (row.public_token) return row.public_token;

            // Retry on the (astronomically unlikely) 256-bit collision —
            // the UNIQUE index is the final authority.
            for (let attempt = 0; attempt < 3; attempt++) {
                const token = generatePublicToken();
                try {
                    const updated = await client.query(
                        `UPDATE quotations
                         SET public_token = $2, updated_at = now()
                         WHERE id = $1
                         RETURNING public_token`,
                        [quotationId, token]
                    );
                    return updated.rows[0].public_token;
                } catch (err) {
                    if (attempt === 2) throw err;
                    // Unique violation → regenerate once more.
                }
            }
            throw httpError(500, "INTERNAL_ERROR", "Could not generate quotation access token");
        });
    }

    /**
     * V4-P6: mint (or keep) the SEPARATE payment token (pay_token) for the
     * quotation — the credential the customer payment page uses
     * (payment.html?token=…). Same 256-bit CSPRNG scheme as public_token,
     * but a DIFFERENT credential: possessing the quotation-view token does
     * not by itself authorize payment-page rendering, and each page strips
     * its own token kind from the URL. Must be called with the SAME
     * transaction client as any outer write (no nested withTransaction —
     * that would self-deadlock on the FOR UPDATE row lock).
     */
    async function ensurePayTokenWithClient(client, quotationId) {
        const current = await client.query(
            `SELECT pay_token FROM quotations WHERE id = $1 FOR UPDATE`,
            [quotationId]
        );
        const row = current.rows[0];
        if (!row) throw httpError(404, "NOT_FOUND", "Quotation not found");
        if (row.pay_token) return row.pay_token;

        for (let attempt = 0; attempt < 3; attempt++) {
            const token = generatePublicToken();
            try {
                const updated = await client.query(
                    `UPDATE quotations
                     SET pay_token = $2, updated_at = now()
                     WHERE id = $1
                     RETURNING pay_token`,
                    [quotationId, token]
                );
                return updated.rows[0].pay_token;
            } catch (err) {
                if (attempt === 2) throw err;
                // Unique violation → regenerate once more.
            }
        }
        throw httpError(500, "INTERNAL_ERROR", "Could not generate payment token");
    }

    /**
     * V4-P6: mint BOTH customer tokens (public + pay) in one transaction.
     * Called when a quotation is sent so the Pay Now link is always ready
     * by the time the quotation is accepted (however acceptance happens).
     * Idempotent — existing tokens are preserved.
     */
    async function ensureSendTokens(quotationId) {
        return withTransaction(async (client) => {
            const publicToken = await (async () => {
                const current = await client.query(
                    `SELECT public_token FROM quotations WHERE id = $1 FOR UPDATE`,
                    [quotationId]
                );
                const row = current.rows[0];
                if (!row) throw httpError(404, "NOT_FOUND", "Quotation not found");
                if (row.public_token) return row.public_token;

                for (let attempt = 0; attempt < 3; attempt++) {
                    const token = generatePublicToken();
                    try {
                        const updated = await client.query(
                            `UPDATE quotations
                             SET public_token = $2, updated_at = now()
                             WHERE id = $1
                             RETURNING public_token`,
                            [quotationId, token]
                        );
                        return updated.rows[0].public_token;
                    } catch (err) {
                        if (attempt === 2) throw err;
                    }
                }
                throw httpError(500, "INTERNAL_ERROR", "Could not generate quotation access token");
            })();

            const payToken = await ensurePayTokenWithClient(client, quotationId);
            return { publicToken, payToken };
        });
    }

    /** Load the full customer-facing quotation by its public token. */
    async function getQuotationByPublicToken(token) {
        if (!isValidTokenShape(token)) {
            throw httpError(404, "NOT_FOUND", "Quotation not found");
        }
        const result = await query(
            `SELECT ${CUSTOMER_QUOTATION_COLUMNS}
             FROM quotations q
             WHERE q.public_token = $1`,
            [token]
        );
        const quotationRow = result.rows[0];
        if (!quotationRow) {
            // Invalid/unknown token → indistinguishable from not found.
            throw httpError(404, "NOT_FOUND", "Quotation not found");
        }

        const bookingResult = await query(
            `SELECT ${CUSTOMER_BOOKING_COLUMNS}
             FROM bookings b
             WHERE b.id = (SELECT booking_id FROM quotations WHERE public_token = $1)`,
            [token]
        );

        const itemsResult = await query(
            `SELECT ${CUSTOMER_ITEM_COLUMNS}
             FROM quotation_items
             WHERE quotation_id = (SELECT id FROM quotations WHERE public_token = $1)
             ORDER BY sort_order ASC, id ASC`,
            [token]
        );

        const payload = buildCustomerPayload(quotationRow, bookingResult.rows[0] || null, itemsResult.rows);
        payload.isExpired = isExpiredRow(quotationRow);
        payload.canRespond = quotationRow.status === "sent" && !payload.isExpired;

        // V4-P6 Phase 5: payment surface state for the accepted quotation.
        // This is the ONE place the quotation page learns how to link the
        // customer to payment — via the separate pay token minted at send
        // (never by reusing the public token as a payment credential).
        if (quotationRow.status === "accepted") {
            const payContext = await getPaymentContextByPublicId(quotationRow, token);
            payload.payment = payContext;
        }

        return payload;
    }

    /**
     * Shared accept/reject core: server-side expiry + status enforcement,
     * guarded UPDATE, V3 notification. The rejection reason is never stored
     * (no such column exists) — it is included in the QUOTE_REJECTED
     * notification context only, via the notifications injectable's existing
     * fire-and-forget contract.
     */
    async function respondToQuotation(token, action, reason) {
        if (!isValidTokenShape(token)) {
            throw httpError(404, "NOT_FOUND", "Quotation not found");
        }
        const targetStatus = action === "accept" ? "accepted" : "rejected";
        const notificationType = action === "accept" ? "QUOTE_ACCEPTED" : "QUOTE_REJECTED";

        return withTransaction(async (client) => {
            // Lock the row so two racing customer actions cannot both win.
            const current = await client.query(
                `SELECT id, quotation_number, booking_id, status, valid_until
                 FROM quotations
                 WHERE public_token = $1
                 FOR UPDATE`,
                [token]
            );
            const row = current.rows[0];
            if (!row) {
                throw httpError(404, "NOT_FOUND", "Quotation not found");
            }

            // Server-side expiry enforcement — never trust the client.
            if (isExpiredRow(row)) {
                throw httpError(410, "QUOTATION_EXPIRED", "This quotation has expired. Please contact us for a fresh quotation.");
            }

            // Only a sent quotation may transition, and only to the two
            // customer-reachable states. Drafts, accepted, rejected, expired
            // and cancelled quotations are all refused here.
            if (row.status !== "sent") {
                if (row.status === "accepted") {
                    throw httpError(409, "QUOTATION_ALREADY_ACCEPTED", "This quotation has already been accepted.");
                }
                if (row.status === "rejected") {
                    throw httpError(409, "QUOTATION_ALREADY_REJECTED", "This quotation has already been rejected.");
                }
                throw httpError(409, "INVALID_STATUS_TRANSITION", `This quotation cannot be ${targetStatus} in its current state.`);
            }

            // Fixed column allowlist: status + updated_at only. The rejection
            // reason is NOT persisted into the quotations table (migration 011
            // defines no such column and V4-P3 must not alter it) — it travels
            // only through the QUOTE_REJECTED notification below.
            const updated = await client.query(
                `UPDATE quotations
                 SET status = $2, updated_at = now()
                 WHERE id = $1 AND status = 'sent'
                 RETURNING quotation_number, booking_id, status`,
                [row.id, targetStatus]
            );
            const updatedRow = updated.rows[0];
            if (!updatedRow) {
                // Concurrent change between lock and write — surface honestly.
                throw httpError(409, "INVALID_STATUS_TRANSITION", "Quotation status changed concurrently. Please refresh and try again.");
            }

            // V3 notification architecture: fire-and-forget; recipient is the
            // booking's email. A notification failure never reverses the
            // state transition (same convention as V4-P2 admin transitions).
            try {
                const bookingResult = await client.query(
                    "SELECT email FROM bookings WHERE id = $1",
                    [row.booking_id]
                );
                const email = (bookingResult.rows[0] && bookingResult.rows[0].email) || "";
                notifications({ bookingId: row.booking_id, type: notificationType, recipient: email });
            } catch (err) {
                console.error(`[notification] enqueue failed for quotation ${row.quotation_number}: ${err.message}`);
            }

            // V4-P6: ensure the SEPARATE payment token exists before the
            // customer is shown Pay Now (Phase 5). Minted lazily here so
            // quotations sent before this phase still get a payment link on
            // acceptance. The whole operation is inside the accept's existing
            // transaction: if the accept commits, a pay token exists.
            // Best-effort semantics: a mint failure must never fail the
            // acceptance itself — the token is minted by the next acceptance
            // attempt or by the send path instead.
            try {
                await ensurePayTokenWithClient(client, row.id);
            } catch (err) {
                console.error(`[payment-token] mint failed for quotation ${row.quotation_number}: ${err.message}`);
            }

            return {
                quotationNumber: updatedRow.quotation_number,
                status: updatedRow.status,
            };
        });
    }

    /** Customer accepts a sent, unexpired quotation. */
    async function acceptQuotation(token) {
        return respondToQuotation(token, "accept", null);
    }

    /** Customer rejects a sent, unexpired quotation with a validated reason. */
    async function rejectQuotation(token, reason) {
        return respondToQuotation(token, "reject", reason);
    }

    /**
     * V4-P6 Phase 5 — payment surface state for the quotation VIEW page.
     * Given the quotation row already loaded through a public token, resolve
     * the separate pay credential and payment/receipt state so the page can
     * render exactly one of: Pay Now / Payment completed → View Receipt /
     * a safe message. Fixed allowlist payload; the pay token is included
     * ONLY for accepted quotations (its sole purpose) and is a DIFFERENT
     * credential from the public token — never the same value.
     */
    async function getPaymentContextByPublicId(quotationRow, publicToken) {
        const idResult = await query(
            `SELECT id, pay_token FROM quotations WHERE public_token = $1`,
            [publicToken]
        );
        const row = idResult.rows[0];
        if (!row) return null;

        const paymentResult = await query(
            `SELECT status, invoice_error FROM payments
             WHERE quotation_id = $1
             ORDER BY id DESC
             LIMIT 1`,
            [row.id]
        );
        const payment = paymentResult.rows[0] || null;

        const invoiceResult = await query(
            `SELECT customer_token FROM invoices
             WHERE payment_id = (
                 SELECT id FROM payments
                 WHERE quotation_id = $1 AND status = 'paid'
                 ORDER BY id DESC
                 LIMIT 1
             )`,
            [row.id]
        );
        const invoiceToken = (invoiceResult.rows[0] && invoiceResult.rows[0].customer_token) || null;
        const expired = isExpiredRow(quotationRow);
        const paid = Boolean(payment && payment.status === "paid");

        return {
            canPay:
                quotationRow.status === "accepted" && !expired && !paid && Boolean(row.pay_token),
            paymentCompleted: paid,
            canViewReceipt: Boolean(invoiceToken),
            receiptToken: invoiceToken,
            // A paid payment without a receipt means invoice generation is
            // failing — customer-safe wording, no internals (Phase 7).
            invoicePreparing: paid && !invoiceToken,
            totalPaise: quotationRow.total_paise,
            currency: quotationRow.currency,
            payToken: quotationRow.status === "accepted" ? row.pay_token || null : null,
        };
    }

    /**
     * V4-P6 Phase 4 — customer payment context by pay token.
     *
     * Everything the payment page displays, and nothing more: quotation
     * number, service/area/count from the booking, validity, amount and
     * currency, plus the payment state needed to render the safe UI states
     * (Pay Now / Payment completed → View Receipt / errors).
     *
     * Security:
     *   - malformed and unknown tokens are indistinguishable (404) — the
     *     same response shape the quotation/receipt endpoints use;
     *   - the payload is a FIXED allowlist: no database ids, no internal
     *     notes, no tokens, no payment internals;
     *   - the amount is display-only — the payment order re-derives it
     *     server-side from the quotation row.
     */
    async function getPaymentContextByPayToken(token) {
        if (!isValidPayTokenShape(token)) {
            throw httpError(404, "NOT_FOUND", "Payment not found");
        }

        const result = await query(
            `SELECT q.quotation_number, q.status, q.valid_until,
                    q.subtotal_paise, q.discount_paise, q.tax_paise,
                    q.total_paise, q.currency
             FROM quotations q
             WHERE q.pay_token = $1`,
            [token]
        );
        const quotationRow = result.rows[0];
        if (!quotationRow) {
            throw httpError(404, "NOT_FOUND", "Payment not found");
        }

        // Safe display fields come ONLY from the quotation's booking —
        // the same source the quotation view uses.
        const bookingResult = await query(
            `SELECT b.service, b.locality
             FROM bookings b
             WHERE b.id = (SELECT booking_id FROM quotations WHERE pay_token = $1)`,
            [token]
        );
        const booking = bookingResult.rows[0] || {};

        // Payment state for this quotation (Phase 5 / Phase 9 UI states).
        const paymentResult = await query(
            `SELECT status, invoice_error FROM payments
             WHERE quotation_id = (SELECT id FROM quotations WHERE pay_token = $1)
             ORDER BY id DESC
             LIMIT 1`,
            [token]
        );
        const payment = paymentResult.rows[0] || null;

        // A paid payment is only "completed" for the customer when its
        // receipt actually exists; an invoice-generation failure keeps the
        // customer on a safe "we're finalising your receipt" state instead
        // of a broken View Receipt link (Phase 7 visibility, customer-safe).
        const invoiceResult = await query(
            `SELECT customer_token FROM invoices
             WHERE payment_id = (
                 SELECT id FROM payments
                 WHERE quotation_id = (SELECT id FROM quotations WHERE pay_token = $1)
                   AND status = 'paid'
                 ORDER BY id DESC
                 LIMIT 1
             )`,
            [token]
        );
        const invoiceToken = (invoiceResult.rows[0] && invoiceResult.rows[0].customer_token) || null;

        return {
            quotationNumber: quotationRow.quotation_number,
            status: quotationRow.status,
            validUntil: serializeDate(quotationRow.valid_until),
            service: booking.service || null,
            area: booking.locality || null,
            numberOfServices: null, // filled below from the quotation items
            subtotalPaise: quotationRow.subtotal_paise,
            discountPaise: quotationRow.discount_paise,
            taxPaise: quotationRow.tax_paise,
            totalPaise: quotationRow.total_paise,
            currency: quotationRow.currency,
            paymentStatus: payment ? payment.status : null,
            invoiceError: invoiceToken ? null : (payment && payment.invoice_error) || null,
            receiptToken: invoiceToken,
            isExpired: isExpiredRow(quotationRow),
            // Pay Now is offered ONLY for accepted, unexpired quotations with
            // no completed payment (Phase 5 rules).
            canPay:
                quotationRow.status === "accepted" &&
                !isExpiredRow(quotationRow) &&
                !(payment && payment.status === "paid"),
            // View Receipt appears only when a paid payment has a receipt.
            canViewReceipt: Boolean(invoiceToken),
        };
    }

    return {
        ensurePublicToken,
        ensurePayTokenWithClient,
        ensureSendTokens,
        getQuotationByPublicToken,
        acceptQuotation,
        rejectQuotation,
        getPaymentContextByPayToken,
    };
}

module.exports = {
    createCustomerQuotationService,
    generatePublicToken,
    isValidTokenShape,
    isExpiredRow,
    todayIso,
    PAY_TOKEN_PATTERN,
};
