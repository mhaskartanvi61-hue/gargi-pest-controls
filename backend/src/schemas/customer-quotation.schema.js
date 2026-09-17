/**
 * V4-P3 customer quotation validation — customer-controlled input only.
 *
 * The customer's ONLY controllable inputs are:
 *   - the public token (URL parameter — format-validated here)
 *   - an optional rejection reason (bounded text, .strict() — no arbitrary
 *     fields ever pass through)
 *
 * Everything else (items, prices, discount, tax, dates, quotation number,
 * status) is server-authoritative and structurally impossible to set through
 * these schemas.
 */

const { z } = require("zod");

/** URL-safe Base64 token shape (256-bit tokens render as 43 chars). */
const publicTokenSchema = z
    .string({ message: "Invalid quotation link." })
    .regex(/^[A-Za-z0-9_-]{40,86}$/, "Invalid quotation link.");

/**
 * POST /api/quotations/:publicToken/reject body. The reason is optional but
 * bounded when present; .strict() rejects every other field.
 */
const rejectQuotationSchema = z
    .object({
        reason: z
            .string({ message: "Reason must be text." })
            .trim()
            .max(500, "Reason must be at most 500 characters.")
            .optional(),
    })
    .strict();

/** GET query parameters are not used — explicit empty schema guards abuse. */
const customerQuerySchema = z.object({}).strict();

module.exports = {
    publicTokenSchema,
    rejectQuotationSchema,
    customerQuerySchema,
};
