/**
 * V4-P2 quotation service — quotation lifecycle + server-side financials.
 *
 *   Admin creates a quotation for an existing booking
 *        ↓ (transaction: quotation row + all line items + server-calculated totals)
 *   draft → sent → accepted | rejected | expired | cancelled
 *        ↓
 *   (accepted is NOT paid — payments remain the separate V3-P3 system)
 *
 * Rules:
 *   - The server is the ONLY calculation authority. Line totals, subtotal,
 *     discount sanity and grand total are computed here in INTEGER paise;
 *     client-supplied totals are never stored or trusted.
 *   - Tax: no GST/tax configuration exists in the business yet. tax_paise is
 *     pinned to 0 and NOT accepted from any client — real tax settings must
 *     be supplied as an explicit business configuration later. Nothing is
 *     invented.
 *   - Quotation numbers are generated server-side from a database sequence
 *     (GPC-Q-000001); uniqueness is enforced by a UNIQUE index.
 *   - Quotation + items are written in ONE transaction (withTransaction):
 *     never a half-created quotation.
 *   - Status transitions are validated server-side with an explicit map and
 *     guarded UPDATEs; invalid hops → 409. Financial editing is draft-only.
 *   - Notifications reuse the V3 architecture (fire-and-forget; failures
 *     never affect quotation state).
 */

const { query: defaultQuery, withTransaction: defaultWithTransaction } = require("../db/database");
const { enqueueNotification: defaultEnqueueNotification } = require("./notification.service");
const { createCustomerQuotationService } = require("./customer-quotation.service");

function httpError(statusCode, code, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

/**
 * Controlled quotation lifecycle (mirrors migration 011's CHECK):
 *   draft    → sent | cancelled
 *   sent     → accepted | rejected | expired | cancelled
 *   accepted → (terminal — payment is a separate system)
 *   rejected / expired / cancelled → terminal
 */
const QUOTATION_STATUS_TRANSITIONS = {
    draft: ["sent", "cancelled"],
    sent: ["accepted", "rejected", "expired", "cancelled"],
    accepted: [],
    rejected: [],
    expired: [],
    cancelled: [],
};

/** Quotation lifecycle events recorded through the V3-P3 notification system. */
const STATUS_NOTIFICATION_TYPE = {
    sent: "QUOTE_SENT",
    accepted: "QUOTE_ACCEPTED",
    rejected: "QUOTE_REJECTED",
    expired: "QUOTE_EXPIRED",
};

/** Quotation columns for list/detail responses (fixed set, never client-picked). */
const QUOTATION_COLUMNS = `
    q.id, q.quotation_number, q.booking_id, q.status,
    q.issue_date, q.valid_until,
    q.subtotal_paise, q.discount_paise, q.tax_paise, q.total_paise,
    q.currency, q.customer_notes, q.terms_conditions, q.internal_notes,
    q.created_at, q.updated_at
`;

/** Same columns, unqualified — for INSERT/UPDATE ... RETURNING (no alias
 *  exists there, so qualified "q." columns would be a SQL error). */
const QUOTATION_RETURN_COLUMNS = `
    id, quotation_number, booking_id, status,
    issue_date, valid_until,
    subtotal_paise, discount_paise, tax_paise, total_paise,
    currency, customer_notes, terms_conditions, internal_notes,
    created_at, updated_at
`;

/**
 * Integer math only — no floats anywhere near money.
 * line_total = quantity × unit_price_paise (positive int × non-negative int)
 * The result must be a safe JS integer AND fit the DB INT column (2^31-1) so
 * the stored value can never overflow or silently wrap.
 */
const MAX_INT_DB = 2147483647;

function calculateLineTotal(quantity, unitPricePaise) {
    const lineTotal = quantity * unitPricePaise;
    if (!Number.isSafeInteger(lineTotal) || lineTotal > MAX_INT_DB) {
        throw httpError(400, "VALIDATION_ERROR", "Line amount is too large. Please reduce quantity or unit price.");
    }
    return lineTotal;
}

/**
 * Recalculate every money field server-side from validated items.
 *   subtotal = Σ line_total
 *   total    = subtotal - discount + tax   (tax is 0 until tax is configured)
 * Rejects: discount > subtotal, unsafe integers, negative totals.
 */
function calculateTotals(items, discountPaise) {
    let subtotal = 0;
    for (const item of items) {
        const lineTotal = calculateLineTotal(item.quantity, item.unitPricePaise);
        subtotal += lineTotal;
    }
    if (!Number.isSafeInteger(subtotal)) {
        throw httpError(400, "VALIDATION_ERROR", "Quotation amount is too large.");
    }

    const discount = discountPaise === undefined ? 0 : discountPaise;
    if (discount > subtotal) {
        throw httpError(400, "VALIDATION_ERROR", "Discount cannot exceed the quotation subtotal.");
    }

    const tax = 0; // tax/GST is NOT configured yet — pinned to zero, documented.
    const total = subtotal - discount + tax;
    if (!Number.isSafeInteger(total) || total < 0) {
        throw httpError(400, "VALIDATION_ERROR", "Quotation total must not be negative.");
    }

    return { subtotalPaise: subtotal, discountPaise: discount, taxPaise: tax, totalPaise: total };
}

/** Deterministic quotation number from the DB sequence. */
function formatQuotationNumber(seqValue) {
    return `GPC-Q-${String(seqValue).padStart(6, "0")}`;
}

/** DATE columns come back as local-midnight JS Dates — normalize to YYYY-MM-DD. */
function serializeQuotation(row) {
    if (!row || typeof row !== "object") return row;
    const out = Object.assign({}, row);
    for (const key of ["issue_date", "valid_until"]) {
        if (out[key] instanceof Date) {
            const y = out[key].getFullYear();
            const m = String(out[key].getMonth() + 1).padStart(2, "0");
            const d = String(out[key].getDate()).padStart(2, "0");
            out[key] = `${y}-${m}-${d}`;
        }
    }
    return out;
}

/** Today / +N days as YYYY-MM-DD (server-local date, matches DATE semantics). */
function isoDatePlusDays(days) {
    const t = new Date();
    t.setDate(t.getDate() + days);
    const pad = (n) => (n < 10 ? "0" : "") + n;
    return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

function createQuotationService({
    query = defaultQuery,
    withTransaction = defaultWithTransaction,
    notifications = defaultEnqueueNotification,
    ensurePublicToken,
    /** V4-P6: () => Promise<{ publicToken, payToken }> — mints both tokens. */
    ensureSendTokens,
} = {}) {
    /**
     * V4-P3 default token minting — shares THIS service's query/transaction
     * layer (so injected test mocks never touch a real database). Tests may
     * also inject their own ensurePublicToken implementation.
     */
    const ensureToken =
        ensurePublicToken ||
        ((quotationId) =>
            createCustomerQuotationService({ query, withTransaction }).ensurePublicToken(quotationId));
    /** V4-P6: both tokens; falls back to the V4-P3 public-token-only path. */
    const ensureBothTokens =
        ensureSendTokens ||
        ((quotationId) =>
            createCustomerQuotationService({ query, withTransaction }).ensureSendTokens(quotationId));
    /** Load quotation + items; attach booking info for detail views. */
    async function getQuotationById(id, { includeBooking = false } = {}) {
        const result = await query(
            `SELECT ${QUOTATION_COLUMNS} FROM quotations q WHERE q.id = $1`,
            [id]
        );
        const row = result.rows[0];
        if (!row) return null;
        const quotation = serializeQuotation(row);

        const items = await query(
            `SELECT id, quotation_id, description, quantity, unit_price_paise,
                    line_total_paise, sort_order, created_at
             FROM quotation_items
             WHERE quotation_id = $1
             ORDER BY sort_order ASC, id ASC`,
            [id]
        );
        quotation.items = items.rows;

        if (includeBooking) {
            // Customer-facing data comes ONLY from the booking — never re-entered.
            // V4-PB: booking mode + organization fields ride along for the
            // admin quotation view (residential rows simply carry NULLs).
            const booking = await query(
                `SELECT id, name, phone, email, service, address, locality, city, pincode,
                        booking_mode, org_name, org_contact_name, org_type
                 FROM bookings WHERE id = $1`,
                [quotation.booking_id]
            );
            quotation.booking = booking.rows[0] || null;
        }
        return quotation;
    }

    /**
     * CREATE — transactional. Reads the booking inside the same transaction,
     * generates the number from the sequence, recalculates all totals
     * server-side, inserts the quotation AND all items, commits atomically.
     */
    async function createQuotation(input) {
        const totals = calculateTotals(input.items, input.discountPaise);
        const issueDate = input.issueDate || isoDatePlusDays(0);
        const validUntil = input.validUntil || isoDatePlusDays(30);

        return withTransaction(async (client) => {
            // 1. The booking must exist (customer/service info lives there).
            const booking = await client.query(
                `SELECT id, name, email FROM bookings WHERE id = $1`,
                [input.bookingId]
            );
            if (!booking.rows[0]) {
                throw httpError(404, "NOT_FOUND", "Booking not found");
            }

            // 2. Deterministic server-side quotation number (UNIQUE index is
            //    the final authority).
            const seq = await client.query("SELECT nextval('quotation_number_seq') AS n");
            const quotationNumber = formatQuotationNumber(Number(seq.rows[0].n));

            // 3. Quotation row with SERVER-calculated totals only.
            const inserted = await client.query(
                `INSERT INTO quotations
                    (quotation_number, booking_id, status, issue_date, valid_until,
                     subtotal_paise, discount_paise, tax_paise, total_paise,
                     currency, customer_notes, terms_conditions, internal_notes)
                 VALUES ($1, $2, 'draft', $3, $4, $5, $6, $7, $8, 'INR', $9, $10, $11)
                 RETURNING ${QUOTATION_RETURN_COLUMNS}`,
                [
                    quotationNumber,
                    input.bookingId,
                    issueDate,
                    validUntil,
                    totals.subtotalPaise,
                    totals.discountPaise,
                    totals.taxPaise,
                    totals.totalPaise,
                    input.customerNotes || null,
                    input.termsConditions || null,
                    input.internalNotes || null,
                ]
            );
            const quotation = inserted.rows[0];

            // 4. All line items in the same transaction.
            const itemRows = [];
            for (let i = 0; i < input.items.length; i++) {
                const item = input.items[i];
                const lineTotal = calculateLineTotal(item.quantity, item.unitPricePaise);
                const itemResult = await client.query(
                    `INSERT INTO quotation_items
                        (quotation_id, description, quantity, unit_price_paise, line_total_paise, sort_order)
                     VALUES ($1, $2, $3, $4, $5, $6)
                     RETURNING id, quotation_id, description, quantity, unit_price_paise,
                               line_total_paise, sort_order, created_at`,
                    [
                        quotation.id,
                        item.description,
                        item.quantity,
                        item.unitPricePaise,
                        lineTotal,
                        item.sortOrder === undefined ? i : item.sortOrder,
                    ]
                );
                itemRows.push(itemResult.rows[0]);
            }

            return Object.assign(serializeQuotation(quotation), { items: itemRows });
        });
    }

    /**
     * UPDATE — financial editing is DRAFT-ONLY (guarded in SQL, not just in
     * JS, so a concurrent send cannot be bypassed by a racing update).
     * Items, when provided, replace all existing items (delete + re-insert
     * in the same transaction). Totals are always recalculated server-side.
     */
    async function updateQuotation(id, fields) {
        return withTransaction(async (client) => {
            const current = await client.query(
                `SELECT ${QUOTATION_RETURN_COLUMNS} FROM quotations WHERE id = $1 FOR UPDATE`,
                [id]
            );
            const row = current.rows[0];
            if (!row) return null;

            // Guarded financial edit: only drafts may change financially.
            // (FOR UPDATE locks the row so a concurrent draft→sent cannot
            // slip between this check and the write.)
            if (row.status !== "draft") {
                throw httpError(
                    409,
                    "QUOTATION_NOT_EDITABLE",
                    `Only draft quotations can be edited. This quotation is "${row.status}".`
                );
            }

            const items =
                fields.items !== undefined
                    ? fields.items
                    : (await client.query(
                          `SELECT description, quantity, unit_price_paise
                           FROM quotation_items WHERE quotation_id = $1
                           ORDER BY sort_order ASC, id ASC`,
                          [id]
                      )).rows.map((r) => ({
                          description: r.description,
                          quantity: r.quantity,
                          unitPricePaise: r.unit_price_paise,
                      }));

            const totals = calculateTotals(items, fields.discountPaise);

            const updated = await client.query(
                `UPDATE quotations
                 SET subtotal_paise = $2, discount_paise = $3, tax_paise = $4,
                     total_paise = $5, issue_date = $6, valid_until = $7,
                     customer_notes = $8, terms_conditions = $9,
                     internal_notes = $10, updated_at = now()
                 WHERE id = $1 AND status = 'draft'
                 RETURNING ${QUOTATION_RETURN_COLUMNS}`,
                [
                    id,
                    totals.subtotalPaise,
                    totals.discountPaise,
                    totals.taxPaise,
                    totals.totalPaise,
                    fields.issueDate !== undefined ? fields.issueDate : row.issue_date,
                    fields.validUntil !== undefined ? fields.validUntil : row.valid_until,
                    fields.customerNotes !== undefined ? fields.customerNotes : row.customer_notes,
                    fields.termsConditions !== undefined ? fields.termsConditions : row.terms_conditions,
                    fields.internalNotes !== undefined ? fields.internalNotes : row.internal_notes,
                ]
            );
            const quotation = updated.rows[0];
            if (!quotation) {
                // The guarded UPDATE matched nothing — status changed concurrently.
                throw httpError(409, "QUOTATION_NOT_EDITABLE", "Quotation is no longer editable.");
            }

            if (fields.items !== undefined) {
                await client.query("DELETE FROM quotation_items WHERE quotation_id = $1", [id]);
                const itemRows = [];
                for (let i = 0; i < fields.items.length; i++) {
                    const item = fields.items[i];
                    const lineTotal = calculateLineTotal(item.quantity, item.unitPricePaise);
                    const itemResult = await client.query(
                        `INSERT INTO quotation_items
                            (quotation_id, description, quantity, unit_price_paise, line_total_paise, sort_order)
                         VALUES ($1, $2, $3, $4, $5, $6)
                         RETURNING id, quotation_id, description, quantity, unit_price_paise,
                                   line_total_paise, sort_order, created_at`,
                        [id, item.description, item.quantity, item.unitPricePaise, lineTotal,
                         item.sortOrder === undefined ? i : item.sortOrder]
                    );
                    itemRows.push(itemResult.rows[0]);
                }
                quotation.items = itemRows;
            } else {
                const existing = await client.query(
                    `SELECT id, quotation_id, description, quantity, unit_price_paise,
                            line_total_paise, sort_order, created_at
                     FROM quotation_items WHERE quotation_id = $1
                     ORDER BY sort_order ASC, id ASC`,
                    [id]
                );
                quotation.items = existing.rows;
            }

            return Object.assign(serializeQuotation(quotation));
        });
    }

    /**
     * STATUS — server-side transition map + guarded UPDATE. A previously-read
     * status travels in the WHERE clause so concurrent changes surface as a
     * conflict instead of being silently overwritten.
     */
    async function updateQuotationStatus(id, status) {
        const currentResult = await query(
            "SELECT status FROM quotations WHERE id = $1",
            [id]
        );
        const current = currentResult.rows[0] ? currentResult.rows[0].status : null;
        if (current === null) return null;

        const allowed = QUOTATION_STATUS_TRANSITIONS[current] || [];
        if (allowed.indexOf(status) === -1) {
            throw httpError(
                409,
                "INVALID_STATUS_TRANSITION",
                `Cannot change quotation status from "${current}" to "${status}".`
            );
        }

        const updated = await query(
            `UPDATE quotations
             SET status = $2, updated_at = now()
             WHERE id = $1 AND status = $3
             RETURNING ${QUOTATION_RETURN_COLUMNS}`,
            [id, status, current]
        );
        const row = updated.rows[0];
        if (!row) {
            const now = await query("SELECT status FROM quotations WHERE id = $1", [id]);
            if (!now.rows[0]) return null;
            throw httpError(
                409,
                "INVALID_STATUS_TRANSITION",
                "Quotation status changed concurrently. Please refresh and try again."
            );
        }

        // V4-P3: mint the customer access token when the quotation is sent
        // (idempotent — an existing token is preserved). A token failure must
        // never fail the admin's status transition; the token can be minted
        // later by sending again. The raw token is returned only to the admin
        // flow (never to customers, never logged).
        // V4-P6: the send path now mints BOTH customer tokens — public_token
        // AND the separate pay_token — in one transaction (ensureSendTokens).
        // A payment-token failure never fails the status transition.
        let publicToken = null;
        if (status === "sent") {
            try {
                const tokens = await ensureBothTokens(row.id);
                publicToken = tokens.publicToken;
            } catch (err) {
                console.error(`[quotation] public token generation failed for ${row.quotation_number}: ${err.message}`);
            }
        }

        // V3 notification architecture: fire-and-forget, never blocks/fails
        // the quotation operation. Recipient is the booking's email (the
        // quotation belongs to that booking's customer).
        const type = STATUS_NOTIFICATION_TYPE[status];
        if (type) {
            try {
                const bookingResult = await query(
                    "SELECT email FROM bookings WHERE id = $1",
                    [row.booking_id]
                );
                const email = (bookingResult.rows[0] && bookingResult.rows[0].email) || "";
                notifications({ bookingId: row.booking_id, type, recipient: email });
            } catch (err) {
                console.error(`[notification] enqueue failed for quotation ${row.quotation_number}: ${err.message}`);
            }
        }

        const serialized = serializeQuotation(row);
        // V4-P3: expose the public token ONLY to the authenticated admin
        // response (for building the customer share link) when it exists.
        // It is never included in customer-facing payloads or logs.
        if (publicToken) {
            serialized.public_token = publicToken;
        }
        return serialized;
    }

    /**
     * V4-P3: return the quotation's public share token (admin-only use).
     * Returns null when the quotation exists but has no token yet (never
     * sent), and 'missing' is signalled by throwing 404. Used by the admin
     * detail view to build the customer link for already-sent quotations.
     */
    async function getPublicShareToken(id) {
        const result = await query(
            "SELECT public_token FROM quotations WHERE id = $1",
            [id]
        );
        const row = result.rows[0];
        if (!row) return undefined; // quotation does not exist
        return row.public_token || null; // null = valid quotation, no token yet
    }

    /**
     * LIST — paginated, newest first, optional status/booking filters.
     * Includes customer name from the booking for the admin table.
     */
    async function listQuotations({ status, bookingId, limit = 20, offset = 0 } = {}) {
        const params = [];
        const conditions = [];
        if (status) {
            params.push(status);
            conditions.push(`q.status = $${params.length}`);
        }
        if (bookingId !== undefined) {
            params.push(bookingId);
            conditions.push(`q.booking_id = $${params.length}`);
        }
        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        params.push(limit, offset);

        const sql = `
            SELECT ${QUOTATION_COLUMNS}, b.name AS customer_name
            FROM quotations q
            JOIN bookings b ON b.id = q.booking_id
            ${where}
            ORDER BY q.created_at DESC, q.id DESC
            LIMIT $${params.length - 1} OFFSET $${params.length}
        `;
        const result = await query(sql, params);
        const countResult = await query(
            `SELECT count(*)::int AS total FROM quotations q ${where}`,
            params.slice(0, params.length - 2)
        );

        return {
            quotations: result.rows.map(serializeQuotation),
            total: countResult.rows[0].total,
            limit,
            offset,
        };
    }

    return {
        createQuotation,
        updateQuotation,
        updateQuotationStatus,
        listQuotations,
        getQuotationById,
        getPublicShareToken,
        QUOTATION_STATUS_TRANSITIONS,
    };
}

module.exports = {
    createQuotationService,
    QUOTATION_STATUS_TRANSITIONS,
    calculateTotals,
    calculateLineTotal,
    formatQuotationNumber,
};
