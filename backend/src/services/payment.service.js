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

const { query: defaultQuery } = require("../db/database");
const { env } = require("../config/env");
const { enqueueNotification: defaultEnqueueNotification } = require("./notification.service");
const { createRazorpayProvider } = require("./providers/razorpay.provider");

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

function createPaymentService({
    query = defaultQuery,
    provider = createRazorpayProvider(),
    notifications = defaultEnqueueNotification,
} = {}) {
    async function findBooking(id) {
        const result = await query("SELECT id, email FROM bookings WHERE id = $1", [id]);
        return result.rows[0] || null;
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

    return { createOrderForBooking, verifyPayment, handleWebhook };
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

module.exports = { createPaymentService, serializeOrder, serializePayment };