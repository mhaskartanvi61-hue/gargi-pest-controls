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

module.exports = { createOrderSchema, verifyPaymentSchema, bookingIdSchema };