const { z } = require("zod");

/**
 * V4-P2 quotation validation — all financial values are INTEGER paise
 * (₹1,250.50 = 125050). The browser is never trusted for totals: the server
 * recalculates line totals, subtotal, discount and total from the validated
 * inputs. Tax is NOT configurable yet (no GST configuration exists) — the
 * schema does not accept a tax value from any client; tax_paise stays 0
 * until real tax settings are supplied as a business input.
 *
 * Bounded inputs everywhere; no arbitrary fields pass through.
 */

/** Bounded YYYY-MM-DD date (past dates allowed for backfill, as in V4-P1). */
const dateStringSchema = z
    .string({ message: "Date must be YYYY-MM-DD." })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD.")
    .refine(
        (v) => {
            const d = new Date(`${v}T00:00:00`);
            return (
                !Number.isNaN(d.getTime()) &&
                d.getFullYear() === Number(v.slice(0, 4)) &&
                d.getMonth() + 1 === Number(v.slice(5, 7)) &&
                d.getDate() === Number(v.slice(8, 10))
            );
        },
        "Please provide a valid date."
    );

/** Non-negative integer paise. Rejects floats, NaN, Infinity, negatives. */
const paiseSchema = (label) =>
    z
        .number({ message: `${label} must be a non-negative integer amount in paise.` })
        .int(`${label} must be an integer amount in paise.`)
        .min(0, `${label} must not be negative.`)
        .max(2000000000, `${label} is too large.`); // stays far below 2^31 and INT limits

/** Bounded text helper. */
const boundedText = (label, max) =>
    z
        .string({ message: `${label} must be text.` })
        .trim()
        .max(max, `${label} must be at most ${max} characters.`);

/**
 * One line item. quantity is a positive integer; unitPricePaise a
 * non-negative integer amount. description is bounded. lineTotal is NOT
 * accepted from the client — the server computes it.
 */
const quotationItemSchema = z.object({
    description: boundedText("Item description", 500)
        .refine((v) => v.length > 0, "Item description is required.")
        .refine((v) => v.length >= 2, "Item description must be at least 2 characters."),
    quantity: z
        .number({ message: "Quantity must be a positive whole number." })
        .int("Quantity must be a positive whole number.")
        .min(1, "Quantity must be at least 1.")
        .max(100000, "Quantity is too large."),
    unitPricePaise: paiseSchema("Unit price"),
    sortOrder: z.number().int().min(0).max(10000).optional(),
});

/**
 * CREATE /api/admin/quotations (and the financial-edit PATCH payload share
 * this shape). bookingId identifies the existing booking whose customer and
 * service data the server reads itself — the client never supplies customer
 * fields. discountPaise is validated against the recalculated subtotal in
 * the service (must be <= subtotal). issueDate/validUntil are optional
 * (server defaults issue_date to today, valid_until to +30 days).
 */
const createQuotationSchema = z
    .object({
        // z.coerce accepts both number and numeric-string bodies (pg returns
        // BIGINT ids as strings); non-numeric values still fail the int check.
        bookingId: z.coerce
            .number({ message: "Booking id must be a positive integer." })
            .int("Booking id must be a positive integer.")
            .positive("Booking id must be a positive integer."),
        items: z
            .array(quotationItemSchema)
            .min(1, "At least one line item is required.")
            .max(100, "Too many line items (max 100)."),
        discountPaise: paiseSchema("Discount").optional(),
        issueDate: dateStringSchema.optional(),
        validUntil: dateStringSchema.optional(),
        customerNotes: boundedText("Customer notes", 2000).optional(),
        termsConditions: boundedText("Terms & conditions", 5000).optional(),
        internalNotes: boundedText("Internal notes", 2000).optional(),
    })
    .strict() // no arbitrary fields
    .refine(
        (v) => !v.issueDate || !v.validUntil || v.validUntil >= v.issueDate,
        { message: "Valid-until date must not be before the issue date." }
    );

/**
 * PATCH /api/admin/quotations/:id — draft-only financial editing (enforced
 * in the service). Same field bounds as create, but everything optional and
 * items may be absent (notes-only updates). Applied fields replace the
 * stored values; item list replaces ALL existing items when present.
 */
const updateQuotationSchema = z
    .object({
        items: z
            .array(quotationItemSchema)
            .min(1, "At least one line item is required.")
            .max(100, "Too many line items (max 100).")
            .optional(),
        discountPaise: paiseSchema("Discount").optional(),
        issueDate: dateStringSchema.optional(),
        validUntil: dateStringSchema.optional(),
        customerNotes: boundedText("Customer notes", 2000).optional(),
        termsConditions: boundedText("Terms & conditions", 5000).optional(),
        internalNotes: boundedText("Internal notes", 2000).optional(),
    })
    .strict()
    .refine(
        (v) =>
            v.items !== undefined ||
            v.discountPaise !== undefined ||
            v.issueDate !== undefined ||
            v.validUntil !== undefined ||
            v.customerNotes !== undefined ||
            v.termsConditions !== undefined ||
            v.internalNotes !== undefined,
        { message: "At least one field is required." }
    )
    .refine(
        (v) => !v.issueDate || !v.validUntil || v.validUntil >= v.issueDate,
        { message: "Valid-until date must not be before the issue date." }
    );

module.exports = {
    createQuotationSchema,
    updateQuotationSchema,
    quotationIdSchema: z.coerce
        .number({ message: "Quotation id must be a positive integer." })
        .int("Quotation id must be a positive integer.")
        .positive("Quotation id must be a positive integer."),
    quotationStatusSchema: z.object({
        status: z.enum(
            ["draft", "sent", "accepted", "rejected", "expired", "cancelled"],
            {
                message:
                    "Status must be one of: draft, sent, accepted, rejected, expired, cancelled.",
            }
        ),
    }),
    listQuerySchema: z.object({
        status: z
            .enum(["draft", "sent", "accepted", "rejected", "expired", "cancelled"], {
                message: "Invalid status filter.",
            })
            .optional(),
        bookingId: z.coerce.number().int().positive().optional(),
        limit: z.coerce
            .number({ message: "Invalid limit." })
            .int()
            .min(1, "Limit must be between 1 and 100.")
            .max(100, "Limit must be between 1 and 100.")
            .default(20),
        offset: z.coerce
            .number({ message: "Invalid offset." })
            .int()
            .min(0, "Offset must be 0 or greater.")
            .default(0),
    }),
};
