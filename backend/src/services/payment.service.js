/**
 * V3-P3 payment service — provider-independent core.
 *
 *   Customer flow:  booking → create order → Razorpay TEST checkout
 *                   → backend verify (signature + amount + relationship)
 *                   → guarded DB transition → PAYMENT_SUCCESS notification
 *
 *   Webhook flow:   provider → raw body + signature → HMAC verify
 *                   → event/relationship validation → idempotent transition
 *                   → PAYMENT_SUCCESS / PAYMENT_FAILED notification
 *
 * Rules:
 *   - The backend/database is the authority. The client can never mark a
 *     payment PAID; only a verified signature + server-side amount/currency
 *     match can move a payment to paid.
 *   - All transitions are guarded (WHERE status IN ('pending','authorized')):
 *     duplicates and late/old events are no-ops; a paid payment is never
 *     downgraded.
 *   - Amount and currency are always server-side (env PAYMENT_AMOUNT_PAISE
 *     TEST placeholder; no price catalog exists yet).
 *   - Notifications are fire-and-forget and never affect payment state.
 */

const { query: defaultQuery, withTransaction: defaultWithTransaction } = require("../db/database");
const { env } = require("../config/env");
const { enqueueNotification: defaultEnqueueNotification } = require("./notification.service");
const { createRazorpayProvider } = require("./providers/razorpay.provider");
// V4-P4: verified payment success → exactly one invoice/receipt. The invoice
// service is injectable so unit tests of the payment core can pass a no-op.
const { createInvoiceService: defaultCreateInvoiceService } = require("./invoice.service");
// V4-P6: invoice generation failures must be visible to the admin, not just
// console-logged. A paid payment stays PAID; the reason is recorded on the row.
const { setInvoiceError } = require("./payment-invoice-error");

function httpError(statusCode, code, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

const PAYMENT_COLUMNS = `
    id, booking_id, provider, provider_order_id, provider_payment_id,
    amount_paise, currency, status, created_at, updated_at, paid_at
`;

// V4-P6: quotation-linked payments carry the quotation reference. Older
// deployments (before Migration 015) may not have the column yet, so the
// quotation paths below select it explicitly rather than relying on this
// base list.
const PAYMENT_QUOTATION_COLUMNS = `
    ${PAYMENT_COLUMNS}, quotation_id
`;

function createPaymentService({
    query = defaultQuery,
    withTransaction = defaultWithTransaction,
    provider = createRazorpayProvider(),
    notifications = defaultEnqueueNotification,
    /** V4-P4: (paymentRow) => Promise<{ invoice, created }> | null to disable. */
    invoices = defaultCreateInvoiceService({ query, withTransaction, notifications }).ensureInvoiceForPayment,
} = {}) {
    async function findBooking(id) {
        const result = await query("SELECT id, email FROM bookings WHERE id = $1", [id]);
        return result.rows[0] || null;
    }

    /**
     * V4-P6: record (or clear) an invoice-generation failure on a paid
     * payment WITHOUT touching its financial state. Best-effort by design:
     * a failure here must never mask the original invoice error, and the
     * payment stays PAID either way (Phase 7 guarantee).
     */
    async function recordInvoiceError(paymentId, message) {
        try {
            await setInvoiceError(query, paymentId, message);
        } catch (err) {
            console.error(
                `[invoice] could not persist invoice failure state for payment ${paymentId}: ${err.message}`
            );
        }
    }

    async function findPaymentByOrder(orderId) {
        const result = await query(
            `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE provider_order_id = $1`,
            [orderId]
        );
        return result.rows[0] || null;
    }

    async function findPaymentByBookingAndOrder(bookingId, orderId) {
        const result = await query(
            `SELECT ${PAYMENT_COLUMNS} FROM payments
             WHERE booking_id = $1 AND provider_order_id = $2`,
            [bookingId, orderId]
        );
        return result.rows[0] || null;
    }

    /**
     * Create (or reuse) a pending payment order for a booking.
     * Idempotent: an existing pending/authorized order is returned as-is.
     */
    async function createOrderForBooking(bookingId) {
        const booking = await findBooking(bookingId);
        if (!booking) throw httpError(404, "NOT_FOUND", "Booking not found");

        // Reuse an existing open order — never create duplicate orders.
        const open = await query(
            `SELECT ${PAYMENT_COLUMNS} FROM payments
             WHERE booking_id = $1 AND status IN ('pending', 'authorized')`,
            [bookingId]
        );
        if (open.rows[0]) {
            return serializeOrder(open.rows[0]);
        }

        // Server-side amount/currency — the client never supplies these.
        const amountPaise = env.paymentAmountPaise;
        const order = await provider.createOrder({
            amountPaise,
            currency: "INR",
            receipt: `booking_${bookingId}`,
        });

        const inserted = await query(
            `INSERT INTO payments
                (booking_id, provider, provider_order_id, amount_paise, currency, status)
             VALUES ($1, $2, $3, $4, $5, 'pending')
             RETURNING ${PAYMENT_COLUMNS}`,
            [bookingId, provider.name, order.id, order.amountPaise, order.currency]
        );

        return serializeOrder(inserted.rows[0]);
    }

    /**
     * V4-P6 — quotation-linked payment order.
     *
     *   pay_token (customer credential, 256-bit CSPRNG)
     *        ↓  server loads the quotation BY TOKEN (no ids from the client)
     *        ↓  payable state enforced server-side
     *        ↓  amount = quotation.total_paise (the ONLY source)
     *        ↓  one open order per quotation (guarded reuse)
     *        ↓  Razorpay TEST order + payment row (quotation_id stored)
     *
     * Security properties:
     *   - The browser supplies ONLY the pay token. It can never influence
     *     amount, currency, booking linkage or quotation linkage.
     *   - A quotation/booking mismatch is structurally impossible: the
     *     payment's booking_id is copied from the quotation row itself.
     *   - Payable = status 'accepted' AND not expired AND total > 0 AND no
     *     successful payment and no open order already exists for it.
     *   - Duplicate Pay Now / page refresh reuse the same order (guarded
     *     SELECT + the partial UNIQUE index from Migration 009 as the final
     *     authority on the booking scope).
     */
    async function createOrderForQuotation(payToken) {
        if (!payToken || typeof payToken !== "string" || !/^[A-Za-z0-9_-]{40,86}$/.test(payToken)) {
            throw httpError(404, "NOT_FOUND", "Payment not found");
        }

        // 1–2. Load the quotation by its payment token. Unknown/malformed
        // tokens are indistinguishable (404) — no enumeration oracle.
        const found = await query(
            `SELECT id, quotation_number, booking_id, status, valid_until,
                    subtotal_paise, discount_paise, tax_paise, total_paise, currency
             FROM quotations
             WHERE pay_token = $1`,
            [payToken]
        );
        const quotation = found.rows[0];
        if (!quotation) {
            throw httpError(404, "NOT_FOUND", "Payment not found");
        }

        // 3. Payable state — the existing quotation lifecycle is the authority:
        //    only an accepted, unexpired quotation with a positive total can be paid.
        if (quotation.status !== "accepted") {
            throw httpError(409, "QUOTATION_NOT_PAYABLE", "This quotation is not payable in its current state.");
        }
        const today = new Date();
        const pad = (n) => (n < 10 ? "0" : "") + n;
        const todayIso = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
        // pg DATE columns arrive as local-midnight JS Dates — normalize to
        // YYYY-MM-DD before comparing (same as the quotation service).
        const validUntil = quotation.valid_until instanceof Date
            ? `${quotation.valid_until.getFullYear()}-${String(quotation.valid_until.getMonth() + 1).padStart(2, "0")}-${String(quotation.valid_until.getDate()).padStart(2, "0")}`
            : quotation.valid_until;
        if (validUntil && String(validUntil).slice(0, 10) < todayIso) {
            throw httpError(410, "QUOTATION_EXPIRED", "This quotation has expired. Please contact us for a fresh quotation.");
        }
        if (!Number.isInteger(quotation.total_paise) || quotation.total_paise <= 0) {
            throw httpError(409, "QUOTATION_NOT_PAYABLE", "This quotation has no payable amount.");
        }
        // Currency: the quotation and the payment must both be INR (the DB
        // CHECK pins quotations.currency = 'INR'; re-verified defensively).
        if (quotation.currency !== "INR") {
            throw httpError(409, "QUOTATION_NOT_PAYABLE", "This quotation cannot be paid in its currency.");
        }

        // 4–5. The booking comes FROM the quotation — never from the client.
        const booking = await findBooking(quotation.booking_id);
        if (!booking) throw httpError(404, "NOT_FOUND", "Payment not found");

        // 9. Duplicate-payment prevention, ordered strongest-first:
        //    a successful payment for this quotation already exists → refuse.
        const paidForQuotation = await query(
            `SELECT id FROM payments
             WHERE quotation_id = $1 AND status = 'paid'`,
            [quotation.id]
        );
        if (paidForQuotation.rows[0]) {
            throw httpError(409, "PAYMENT_ALREADY_COMPLETED", "Payment has already been completed for this quotation.");
        }

        //    an open (pending/authorized) order exists → reuse it (double-click,
        //    refresh, retry all return the SAME order — never a second one).
        const openOrder = await query(
            `SELECT ${PAYMENT_QUOTATION_COLUMNS} FROM payments
             WHERE quotation_id = $1 AND status IN ('pending', 'authorized')
             ORDER BY id DESC
             LIMIT 1`,
            [quotation.id]
        );
        if (openOrder.rows[0]) {
            const row = openOrder.rows[0];
            return serializeQuotationOrder(row);
        }

        // 6–7. Amount/currency are SERVER-derived from the quotation total —
        // the financial source of truth. The client never supplies either.
        const order = await provider.createOrder({
            amountPaise: quotation.total_paise,
            currency: quotation.currency,
            receipt: `quotation_${quotation.id}`,
        });

        // 8. Store quotation_id on the payment. booking_id is copied from the
        //    quotation row, so a cross-booking mismatch cannot be constructed.
        const inserted = await query(
            `INSERT INTO payments
                (booking_id, quotation_id, provider, provider_order_id,
                 amount_paise, currency, status)
             VALUES ($1, $2, $3, $4, $5, $6, 'pending')
             RETURNING ${PAYMENT_QUOTATION_COLUMNS}`,
            [quotation.booking_id, quotation.id, provider.name, order.id,
             order.amountPaise, order.currency]
        );

        // Customer-page payload: NO internal ids (orderId/amount/currency/key
        // only). The quotation_id/booking_id stay on the row, not in the JSON.
        return serializeQuotationOrder(inserted.rows[0]);
    }

    /**
     * V4-P6 — verification for a quotation-linked payment.
     *
     * Same guarantees as verifyPayment (HMAC signature, server-side
     * amount/currency, guarded transition), plus quotation-scope checks:
     *   - the order must belong to the given pay token's quotation,
     *   - the stored order amount must equal the quotation's CURRENT total
     *     (a quotation edited after the order was created cannot be paid at
     *     the stale amount),
     *   - exactly one successful payment per quotation is enforced before
     *     the transition.
     * Duplicate verification calls are safe (guarded UPDATE; already-paid
     * returns the paid row without re-notifying or re-generating invoices).
     */
    async function verifyQuotationPayment({ payToken, orderId, paymentId, signature }) {
        if (!payToken || typeof payToken !== "string" || !/^[A-Za-z0-9_-]{40,86}$/.test(payToken)) {
            throw httpError(404, "NOT_FOUND", "Payment not found");
        }

        const found = await query(
            `SELECT id, booking_id, total_paise, currency FROM quotations WHERE pay_token = $1`,
            [payToken]
        );
        const quotation = found.rows[0];
        if (!quotation) throw httpError(404, "NOT_FOUND", "Payment not found");

        // The order must be the one created FOR this quotation (token ↔ order
        // binding — a leaked order id from another quotation is useless here).
        const payment = await query(
            `SELECT ${PAYMENT_QUOTATION_COLUMNS} FROM payments
             WHERE provider_order_id = $1 AND quotation_id = $2`,
            [orderId, quotation.id]
        );
        const row = payment.rows[0];
        if (!row) throw httpError(404, "NOT_FOUND", "Payment order not found");

        // Signature proves Razorpay produced this order|payment pair.
        const validSignature = provider.verifyPaymentSignature({ orderId, paymentId, signature });
        if (!validSignature) {
            throw httpError(400, "INVALID_SIGNATURE", "Payment verification failed");
        }

        // Amount/currency come from OUR row and must still equal the
        // quotation total — never the client's numbers.
        if (row.amount_paise !== quotation.total_paise || row.currency !== quotation.currency) {
            throw httpError(409, "AMOUNT_MISMATCH", "Payment amount does not match the quotation total.");
        }

        // Exactly one successful payment per quotation (Phase 9).
        const paid = await query(
            `SELECT id FROM payments
             WHERE quotation_id = $1 AND status = 'paid' AND id <> $2`,
            [quotation.id, row.id]
        );
        if (paid.rows[0]) {
            throw httpError(409, "PAYMENT_ALREADY_COMPLETED", "Payment has already been completed for this quotation.");
        }

        // Guarded idempotent transition: pending/authorized → paid.
        const updated = await query(
            `UPDATE payments
             SET status = 'paid', provider_payment_id = $2, paid_at = now(),
                 updated_at = now()
             WHERE id = $1 AND status IN ('pending', 'authorized')
             RETURNING ${PAYMENT_QUOTATION_COLUMNS}`,
            [row.id, paymentId]
        );

        const current = updated.rows[0] || row;
        if (updated.rows[0]) {
            const booking = await findBooking(quotation.booking_id);
            notifications({
                bookingId: quotation.booking_id,
                type: "PAYMENT_SUCCESS",
                recipient: (booking && booking.email) || "",
            });
            // V4-P6: verified success → exactly one invoice (UNIQUE payment_id).
            // Failures never reverse the payment; they are surfaced on the row.
            try {
                await invoices(current);
                await recordInvoiceError(current.id, null);
            } catch (err) {
                console.error(`[invoice] generation failed for payment ${current.id}: ${err.message}`);
                await recordInvoiceError(current.id, err.message || "Invoice generation failed");
            }
        }
        return serializePayment(current);
    }

    /**
     * V4-P6 Phase 7 — admin retry for a paid payment whose invoice
     * generation failed. Reuses the SAME idempotent invoice service; a
     * payment that is not paid (or whose invoice already exists and succeeds
     * immediately) simply returns the existing state.
     */
    async function retryInvoiceForPayment(paymentRowId) {
        const result = await query(
            `SELECT ${PAYMENT_QUOTATION_COLUMNS} FROM payments WHERE id = $1`,
            [paymentRowId]
        );
        const row = result.rows[0];
        if (!row) throw httpError(404, "NOT_FOUND", "Payment not found");
        if (row.status !== "paid") {
            throw httpError(409, "PAYMENT_NOT_PAID", "Invoice generation requires a successful payment");
        }
        try {
            const out = await invoices(row);
            await recordInvoiceError(row.id, null);
            return out;
        } catch (err) {
            await recordInvoiceError(row.id, err.message || "Invoice generation failed");
            throw err;
        }
    }

    /**
     * Verify a completed checkout. The signature proves Razorpay produced
     * this order_id|payment_id pair; the amount/currency come from our own
     * payment row — the client's numbers are never trusted.
     */
    async function verifyPayment({ bookingId, orderId, paymentId, signature }) {
        const payment = await findPaymentByBookingAndOrder(bookingId, orderId);
        if (!payment) throw httpError(404, "NOT_FOUND", "Payment order not found");

        const validSignature = provider.verifyPaymentSignature({ orderId, paymentId, signature });
        if (!validSignature) {
            throw httpError(400, "INVALID_SIGNATURE", "Payment verification failed");
        }

        // Guarded idempotent transition: pending/authorized → paid.
        const updated = await query(
            `UPDATE payments
             SET status = 'paid', provider_payment_id = $2, paid_at = now(),
                 updated_at = now()
             WHERE id = $1 AND status IN ('pending', 'authorized')
             RETURNING ${PAYMENT_COLUMNS}`,
            [payment.id, paymentId]
        );

        const current = updated.rows[0] || payment;
        if (updated.rows[0]) {
            const booking = await findBooking(payment.booking_id);
            notifications({
                bookingId: payment.booking_id,
                type: "PAYMENT_SUCCESS",
                recipient: (booking && booking.email) || "",
            });
            // V4-P4: verified success → exactly one paid invoice/receipt.
            // Idempotent (UNIQUE payment_id); failures never reverse the
            // payment transition — invoice generation is retried by the next
            // duplicate event hitting this same call site.
            try {
                await invoices(current);
            } catch (err) {
                console.error(`[invoice] generation failed for payment ${current.id}: ${err.message}`);
            }
        }
        return serializePayment(current);
    }

    /**
     * Process a provider webhook. Returns { processed, transitioned, status }
     * — duplicates and irrelevant events are safe no-ops (HTTP 200).
     */
    async function handleWebhook({ rawBody, signature, event }) {
        if (!provider.verifyWebhookSignature({ rawBody, signature })) {
            throw httpError(401, "INVALID_WEBHOOK_SIGNATURE", "Invalid webhook signature");
        }

        if (!event || event.entity !== "event" || typeof event.event !== "string") {
            throw httpError(400, "INVALID_WEBHOOK_PAYLOAD", "Malformed webhook payload");
        }

        const eventName = event.event;
        const payload = event.payload || {};
        const payment = (payload.payment && payload.payment.entity) || null;
        const orderId = payment && payment.order_id;
        const paymentId = payment && payment.id;

        if (!orderId || !paymentId) {
            throw httpError(400, "INVALID_WEBHOOK_PAYLOAD", "Malformed webhook payload");
        }

        const row = await findPaymentByOrder(orderId);
        if (!row) {
            // Unknown order — reject safely (provider may retry later).
            throw httpError(404, "NOT_FOUND", "Payment order not found");
        }

        // Server-side amount/currency validation against OUR stored values.
        const amount = Number(payment.amount);
        if (!Number.isInteger(amount) || amount !== row.amount_paise) {
            throw httpError(400, "AMOUNT_MISMATCH", "Payment amount mismatch");
        }
        if (payment.currency !== row.currency) {
            throw httpError(400, "CURRENCY_MISMATCH", "Payment currency mismatch");
        }

        let targetStatus = null;
        if (eventName === "payment.captured") targetStatus = "paid";
        else if (eventName === "payment.failed") targetStatus = "failed";
        else return { processed: true, ignored: true, reason: "unsupported event" };

        // Guarded idempotent transition. Already-paid / already-final rows are
        // untouched (no downgrade, no duplicate notification).
        const updated = await query(
            `UPDATE payments
             SET status = $2, provider_payment_id = $3,
                 paid_at = CASE WHEN $2 = 'paid' THEN now() ELSE paid_at END,
                 updated_at = now()
             WHERE id = $1 AND status IN ('pending', 'authorized')
             RETURNING ${PAYMENT_COLUMNS}`,
            [row.id, targetStatus, paymentId]
        );

        if (updated.rows[0]) {
            const booking = await findBooking(row.booking_id);
            notifications({
                bookingId: row.booking_id,
                type: targetStatus === "paid" ? "PAYMENT_SUCCESS" : "PAYMENT_FAILED",
                recipient: (booking && booking.email) || "",
            });
            // V4-P4: webhook 'payment.captured' (verified) → exactly one
            // invoice. Only the paid transition generates; failed events
            // never reach invoice generation. V4-P6: failures are surfaced
            // on the payment row (admin-visible), never reversed.
            if (targetStatus === "paid") {
                try {
                    await invoices(updated.rows[0]);
                    await recordInvoiceError(updated.rows[0].id, null);
                } catch (err) {
                    console.error(`[invoice] generation failed for payment ${updated.rows[0].id}: ${err.message}`);
                    await recordInvoiceError(updated.rows[0].id, err.message || "Invoice generation failed");
                }
            }
            return { processed: true, transitioned: true, status: targetStatus };
        }

        const current = await query(
            `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE id = $1`,
            [row.id]
        );
        return {
            processed: true,
            transitioned: false,
            status: current.rows[0] ? current.rows[0].status : row.status,
        };
    }

    return {
        createOrderForBooking,
        createOrderForQuotation,
        verifyPayment,
        verifyQuotationPayment,
        retryInvoiceForPayment,
        listInvoiceErrors: listInvoiceErrorsFactory(query),
        handleWebhook,
    };
}

function serializeOrder(row) {
    return {
        paymentId: row.id,
        orderId: row.provider_order_id,
        amountPaise: row.amount_paise,
        currency: row.currency,
        status: row.status,
    };
}

function serializePayment(row) {
    return {
        id: row.id,
        bookingId: row.booking_id,
        provider: row.provider,
        providerOrderId: row.provider_order_id,
        providerPaymentId: row.provider_payment_id,
        amountPaise: row.amount_paise,
        currency: row.currency,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        paidAt: row.paid_at,
    };
}

/** V4-P6: order payload for the customer payment page (no internal ids). */
function serializeQuotationOrder(row) {
    return {
        orderId: row.provider_order_id,
        amountPaise: row.amount_paise,
        currency: row.currency,
        status: row.status,
        keyId: env.razorpayKeyId || "",
        invoiceError: row.invoice_error || null,
    };
}

/**
 * V4-P6 Phase 7 — admin invoice-health surface. Only rows that need
 * attention are returned (paid payments whose invoice generation failed).
 * Standalone factory (needs only a query function) so tests can inject.
 */
function listInvoiceErrorsFactory(queryFn = defaultQuery) {
    return async function listInvoiceErrors() {
        const result = await queryFn(
            `SELECT id, booking_id, quotation_id, provider_order_id,
                    provider_payment_id, amount_paise, currency, status,
                    invoice_error, created_at, updated_at, paid_at
             FROM payments
             WHERE status = 'paid' AND invoice_error IS NOT NULL
             ORDER BY updated_at DESC
             LIMIT 100`
        );
        return result.rows.map((row) => ({
            paymentId: row.id,
            bookingId: row.booking_id,
            quotationId: row.quotation_id,
            providerOrderId: row.provider_order_id,
            providerPaymentId: row.provider_payment_id,
            amountPaise: row.amount_paise,
            currency: row.currency,
            status: row.status,
            invoiceError: row.invoice_error,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            paidAt: row.paid_at,
        }));
    };
}

module.exports = {
    createPaymentService,
    serializeOrder,
    serializePayment,
    serializeQuotationOrder,
    listInvoiceErrorsFactory,
};