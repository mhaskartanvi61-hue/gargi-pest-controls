/**
 * V3-P3 payment request schemas.
 *
 * The client supplies only identifiers (booking/order/payment/signature).
 * Amount and currency are ALWAYS server-side — they are not accepted here.
 */

const { z } = require("zod");

const bookingIdSchema = z.coerce
    .number({ message: "Booking id must be a positive integer." })
    .int("Booking id must be a positive integer.")
    .positive("Booking id must be a positive integer.");

const createOrderSchema = z.object({
    bookingId: bookingIdSchema,
});

/**
 * V4-P6 quotation-linked payment bodies. The ONLY client-supplied value is
 * the 256-bit pay token (or, for verification, the token + Razorpay's
 * order/payment identifiers and signature). Amount, currency, booking and
 * quotation linkage are structurally ABSENT from these schemas — the server
 * derives every one of them from the quotation row.
 */
const payTokenSchema = z
    .string({ message: "Invalid payment link." })
    .regex(/^[A-Za-z0-9_-]{40,86}$/, "Invalid payment link.");

const createQuotationOrderSchema = z
    .object({
        payToken: payTokenSchema,
    })
    .strict();

const verifyQuotationPaymentSchema = z
    .object({
        payToken: payTokenSchema,
        orderId: z
            .string({ message: "Order id is required." })
            .trim()
            .min(1, "Order id is required.")
            .max(100, "Order id is too long."),
        paymentId: z
            .string({ message: "Payment id is required." })
            .trim()
            .min(1, "Payment id is required.")
            .max(100, "Payment id is too long."),
        signature: z
            .string({ message: "Signature is required." })
            .trim()
            .min(1, "Signature is required.")
            .max(200, "Signature is too long."),
    })
    .strict();

const verifyPaymentSchema = z.object({
    bookingId: bookingIdSchema,
    orderId: z
        .string({ message: "Order id is required." })
        .trim()
        .min(1, "Order id is required.")
        .max(100, "Order id is too long."),
    paymentId: z
        .string({ message: "Payment id is required." })
        .trim()
        .min(1, "Payment id is required.")
        .max(100, "Payment id is too long."),
    signature: z
        .string({ message: "Signature is required." })
        .trim()
        .min(1, "Signature is required.")
        .max(200, "Signature is too long."),
});

module.exports = {
    createOrderSchema,
    verifyPaymentSchema,
    bookingIdSchema,
    payTokenSchema,
    createQuotationOrderSchema,
    verifyQuotationPaymentSchema,
};