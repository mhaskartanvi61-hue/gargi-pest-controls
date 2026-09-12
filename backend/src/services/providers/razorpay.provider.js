/**
 * V3-P3 Razorpay provider adapter — TEST/SANDBOX mode ONLY.
 *
 * Uses only Node built-ins (global fetch + node:crypto) — no SDK dependency
 * is required for the two operations V3-P3 needs:
 *   - create an order (REST POST /v1/orders)
 *   - verify payment signature + webhook signature (HMAC-SHA256)
 *
 * SAFETY GATE: every operation requires RAZORPAY_MODE === "test". Anything
 * else (missing, "live", garbage) keeps payments disabled. Live keys can
 * never be activated through this adapter.
 *
 * Never logs, stores or returns key credentials.
 */

const crypto = require("node:crypto");
const { env } = require("../../config/env");

const RAZORPAY_API = "https://api.razorpay.com/v1";

function providerError(code, message, statusCode = 500) {
    const err = new Error(message);
    err.code = code;
    err.statusCode = statusCode;
    err.provider = true;
    return err;
}

function timingSafeEqualHex(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const ba = Buffer.from(a, "hex");
    const bb = Buffer.from(b, "hex");
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
}

/**
 * Factory keeps fetch + credentials injectable for tests.
 */
function createRazorpayProvider({
    fetchImpl = globalThis.fetch,
    mode = env.paymentMode,
    keyId = env.razorpayKeyId,
    keySecret = env.razorpayKeySecret,
    webhookSecret = env.razorpayWebhookSecret,
    apiBase = RAZORPAY_API,
} = {}) {
    function isTestMode() {
        return mode === "test";
    }

    function isConfigured() {
        return isTestMode() && Boolean(keyId && keySecret);
    }

    function isWebhookConfigured() {
        return isTestMode() && Boolean(webhookSecret);
    }

    /**
     * Create a Razorpay order. Amount (paise) and currency are decided
     * server-side by the caller — never by the client.
     */
    async function createOrder({ amountPaise, currency, receipt }) {
        if (!isConfigured()) {
            throw providerError(
                "PAYMENT_NOT_CONFIGURED",
                "Payments are not configured. TEST mode requires RAZORPAY_MODE=test and Razorpay key credentials.",
                503
            );
        }
        if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
            throw providerError("INVALID_AMOUNT", "Invalid payment amount");
        }
        if (currency !== "INR") {
            throw providerError("INVALID_CURRENCY", "Invalid payment currency");
        }

        let res;
        try {
            res = await fetchImpl(apiBase + "/orders", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64"),
                },
                body: JSON.stringify({
                    amount: amountPaise,
                    currency,
                    receipt,
                    payment_capture: 1,
                }),
            });
        } catch (err) {
            throw providerError("PROVIDER_UNAVAILABLE", "Payment provider is unavailable. Please try again.", 503);
        }

        let data = null;
        try {
            data = await res.json();
        } catch (err) {
            data = null;
        }

        if (!res.ok || !data || typeof data.id !== "string") {
            throw providerError("PROVIDER_ERROR", "Payment provider returned an invalid response.", 502);
        }
        // Never trust the provider blindly: the order must match what we asked for.
        if (Number(data.amount) !== amountPaise || data.currency !== currency) {
            throw providerError("PROVIDER_ERROR", "Payment provider returned an inconsistent order.", 502);
        }

        return { id: data.id, amountPaise: Number(data.amount), currency: data.currency };
    }

    /**
     * Razorpay payment-verification signature:
     *   HMAC-SHA256(`${orderId}|${paymentId}`, key_secret)
     */
    function verifyPaymentSignature({ orderId, paymentId, signature }) {
        if (!keySecret || !orderId || !paymentId) return false;
        const expected = crypto
            .createHmac("sha256", keySecret)
            .update(`${orderId}|${paymentId}`)
            .digest("hex");
        return timingSafeEqualHex(expected, String(signature || ""));
    }

    /**
     * Webhook signature:
     *   HMAC-SHA256(raw request body, webhook_secret)
     */
    function verifyWebhookSignature({ rawBody, signature }) {
        if (!isWebhookConfigured() || typeof rawBody !== "string" || !rawBody) return false;
        const expected = crypto
            .createHmac("sha256", webhookSecret)
            .update(rawBody)
            .digest("hex");
        return timingSafeEqualHex(expected, String(signature || ""));
    }

    return {
        name: "razorpay",
        isTestMode,
        isConfigured,
        isWebhookConfigured,
        createOrder,
        verifyPaymentSignature,
        verifyWebhookSignature,
    };
}

module.exports = { createRazorpayProvider, RAZORPAY_API, providerError };