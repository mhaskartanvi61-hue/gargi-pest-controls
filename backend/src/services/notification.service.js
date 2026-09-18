/**
 * V3-P3 notification service — provider-independent architecture.
 *
 *   Booking/Event
 *        ↓
 *   notification.service (persistent record, status: pending → sent|failed)
 *        ↓
 *   provider adapter (email | log)
 *        ↓
 *   external provider
 *
 * Rules:
 *   - A notification row is created BEFORE any provider is attempted and is
 *     updated ONLY when the provider confirms (or fails). We never claim a
 *     notification was delivered unless the provider actually confirmed it.
 *   - Notifications NEVER control booking/payment state and NEVER block the
 *     caller: enqueue() is fire-and-forget and never throws.
 *   - Provider outage → notification marked FAILED; booking is unaffected.
 *   - No secrets, JWTs, payment credentials or unnecessary PII are ever
 *     logged or sent.
 */

const nodemailer = require("nodemailer");
const { query: defaultQuery } = require("../db/database");
const { env } = require("../config/env");

// V4-P1: BOOKING_ASSIGNED / BOOKING_IN_PROGRESS record the extended
// lifecycle through the SAME architecture (migration 010 widens the
// notifications.type CHECK). No second notification system.
// V4-P2: QUOTE_SENT / QUOTE_ACCEPTED / QUOTE_REJECTED / QUOTE_EXPIRED record
// quotation events through the SAME architecture (migration 011 widens the
// notifications.type CHECK further). Still no second notification system.
// V4-P4: INVOICE_GENERATED joins the same list (migration 013 widening).
// V4-P5: SERVICE_UPCOMING / SERVICE_DUE / SERVICE_OVERDUE / PLAN_EXPIRING /
// PLAN_RENEWAL join the same list (migration 014 widening). Reminder
// generation itself is idempotent via the service_reminders ledger.
// Phase G4: QUOTE_REMINDER (sent quotation still awaiting a response) and
// QUOTE_PAYMENT_REMINDER (accepted quotation still unpaid) join the same
// list (migration 017 widening) — same idempotent service_reminders ledger.
const NOTIFICATION_TYPES = [
    "BOOKING_CREATED",
    "BOOKING_CONFIRMED",
    "BOOKING_ASSIGNED",
    "BOOKING_IN_PROGRESS",
    "BOOKING_COMPLETED",
    "BOOKING_CANCELLED",
    "PAYMENT_SUCCESS",
    "PAYMENT_FAILED",
    "QUOTE_SENT",
    "QUOTE_ACCEPTED",
    "QUOTE_REJECTED",
    "QUOTE_EXPIRED",
    "INVOICE_GENERATED",
    "SERVICE_UPCOMING",
    "SERVICE_DUE",
    "SERVICE_OVERDUE",
    "PLAN_EXPIRING",
    "PLAN_RENEWAL",
    "QUOTE_REMINDER",
    "QUOTE_PAYMENT_REMINDER",
];

const INSERT_SQL = `
    INSERT INTO notifications (booking_id, type, channel, recipient)
    VALUES ($1, $2, $3, $4)
    RETURNING id, booking_id, type, channel, recipient, status, created_at
`;

const MARK_SQL = `
    UPDATE notifications
    SET status = $2, provider = $3, provider_message = $4,
        attempts = attempts + 1, updated_at = now()
    WHERE id = $1
`;

/* ---------- provider adapters (replaceable) ---------- */

function createEmailProvider() {
    let transport = null;
    if (env.mailNotificationsEnabled && env.smtpHost && env.smtpUser) {
        transport = nodemailer.createTransport({
            host: env.smtpHost,
            port: env.smtpPort,
            secure: env.smtpPort === 465,
            auth: { user: env.smtpUser, pass: env.smtpPass },
        });
    }
    return {
        name: "email",
        send({ recipient, subject, text }) {
            if (!transport) {
                // Honest: never claim delivery when no transport exists.
                return Promise.resolve({ ok: false, reason: "email notifications not configured" });
            }
            return transport
                .sendMail({ to: recipient, subject, text })
                .then(() => ({ ok: true, message: "sent" }))
                .catch(() => ({ ok: false, reason: "provider error" }));
        },
    };
}

function createLogProvider() {
    return {
        name: "log",
        send({ recipient, subject }) {
            // Dev/audit channel. Minimal identifying info only.
            console.info(`[notification] ${subject} | recipient=${recipient}`);
            return Promise.resolve({ ok: true, message: "logged" });
        },
    };
}

function defaultProviderFor(channel) {
    if (channel === "email") return createEmailProvider();
    return createLogProvider();
}

/* ---------- message copy (no sensitive data) ---------- */

function subjectFor(type) {
    const map = {
        BOOKING_CREATED: "Booking enquiry received",
        BOOKING_CONFIRMED: "Booking confirmed",
        BOOKING_ASSIGNED: "Service team assigned",
        BOOKING_IN_PROGRESS: "Service in progress",
        BOOKING_COMPLETED: "Booking completed",
        BOOKING_CANCELLED: "Booking cancelled",
        PAYMENT_SUCCESS: "Payment successful",
        PAYMENT_FAILED: "Payment failed",
        QUOTE_SENT: "Quotation sent",
        QUOTE_ACCEPTED: "Quotation accepted",
        QUOTE_REJECTED: "Quotation declined",
        QUOTE_EXPIRED: "Quotation expired",
        QUOTE_REMINDER: "Quotation awaiting your response",
        QUOTE_PAYMENT_REMINDER: "Quotation accepted — payment pending",
    };
    return map[type] || "Gargi Pest Controls update";
}

function textFor(type, bookingId) {
    const id = bookingId ? ` #${bookingId}` : "";
    const map = {
        BOOKING_CREATED: `Gargi Pest Controls: your booking enquiry${id} has been received and is pending confirmation.`,
        BOOKING_CONFIRMED: `Gargi Pest Controls: your booking${id} has been confirmed.`,
        BOOKING_ASSIGNED: `Gargi Pest Controls: our service team has been assigned to booking${id}.`,
        BOOKING_IN_PROGRESS: `Gargi Pest Controls: the service for booking${id} is now in progress.`,
        BOOKING_COMPLETED: `Gargi Pest Controls: your booking${id} has been completed.`,
        BOOKING_CANCELLED: `Gargi Pest Controls: your booking${id} has been cancelled.`,
        PAYMENT_SUCCESS: `Gargi Pest Controls: payment received for booking${id}.`,
        PAYMENT_FAILED: `Gargi Pest Controls: payment failed for booking${id}. Please try again.`,
        QUOTE_SENT: `Gargi Pest Controls: a quotation for booking${id} has been sent to you.`,
        QUOTE_ACCEPTED: `Gargi Pest Controls: the quotation for booking${id} has been accepted.`,
        QUOTE_REJECTED: `Gargi Pest Controls: the quotation for booking${id} was declined.`,
        QUOTE_EXPIRED: `Gargi Pest Controls: the quotation for booking${id} has expired.`,
        QUOTE_REMINDER: `Gargi Pest Controls: the quotation for booking${id} is still awaiting your response.`,
        QUOTE_PAYMENT_REMINDER: `Gargi Pest Controls: the quotation for booking${id} has been accepted and payment is still pending.`,
    };
    return map[type] || "Gargi Pest Controls update.";
}

/* ---------- service ---------- */

function createNotificationService({ query = defaultQuery, providerFor = defaultProviderFor } = {}) {
    /** Insert the audit record (pending). Throws on DB failure — callers
     *  decide whether to surface (enqueue() never does). */
    async function createRecord({ bookingId, type, channel, recipient }) {
        const result = await query(INSERT_SQL, [bookingId, type, channel, recipient || ""]);
        return result.rows[0];
    }

    async function markAttempted(id, status, providerName, message) {
        await query(MARK_SQL, [id, status, providerName, message || null]);
    }

    /** Run one provider attempt and record its confirmed outcome. */
    async function dispatch(notification) {
        const provider = providerFor(notification.channel);
        let result;
        try {
            result = await provider.send({
                recipient: notification.recipient,
                subject: subjectFor(notification.type),
                text: textFor(notification.type, notification.booking_id),
            });
        } catch (err) {
            result = { ok: false, reason: "provider error" };
        }
        if (result && result.ok) {
            await markAttempted(notification.id, "sent", provider.name, result.message || "sent");
        } else {
            await markAttempted(
                notification.id,
                "failed",
                provider.name,
                (result && result.reason) || "provider did not confirm delivery"
            );
        }
    }

    /**
     * Fire-and-forget: records the event, then attempts delivery. NEVER
     * throws and NEVER blocks the caller — a notification failure must not
     * break the booking/payment flow.
     */
    function enqueue({ bookingId, type, recipient }) {
        const channel = env.notificationChannel === "email" ? "email" : "log";
        createRecord({ bookingId, type, channel, recipient })
            .then((record) => {
                if (!record) throw new Error("notification record not created");
                return dispatch(record);
            })
            .catch((err) => {
                // Safe server-side log only; the booking is unaffected.
                console.error(`[notification] enqueue failed for booking ${bookingId}: ${err.message}`);
            });
    }

    return { createRecord, dispatch, enqueue, subjectFor, textFor, NOTIFICATION_TYPES };
}

const defaultNotificationService = createNotificationService();

module.exports = {
    createNotificationService,
    enqueueNotification: (args) => defaultNotificationService.enqueue(args),
    NOTIFICATION_TYPES,
};