const nodemailer = require("nodemailer");
const { env } = require("../config/env");

/**
 * V3: structure only — no real email is sent. SMTP credentials are NOT
 * configured and must never be committed. To enable later (V3.x):
 *   1. Fill SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS in backend/.env
 *   2. Set MAIL_NOTIFICATIONS_ENABLED=true
 * The rest of the code already calls sendBookingReceivedEmail() safely.
 */
function buildTransport() {
    if (
        !env.mailNotificationsEnabled ||
        !env.smtpHost ||
        !env.smtpUser
    ) {
        return null;
    }
    return nodemailer.createTransport({
        host: env.smtpHost,
        port: env.smtpPort,
        secure: env.smtpPort === 465,
        auth: { user: env.smtpUser, pass: env.smtpPass },
    });
}

async function sendBookingReceivedEmail(booking) {
    const transport = buildTransport();
    if (!transport) {
        return { sent: false, reason: "email notifications not configured" };
    }
    // Wire real mail options here in a later phase.
    return { sent: false, reason: "not implemented yet" };
}

module.exports = { sendBookingReceivedEmail };
