/**
 * V4-P5 recurring plan validation — admin-controlled input only.
 * Strict schemas: no arbitrary fields ever pass through. The server owns
 * plan numbers, occurrence due dates and all statuses.
 */

const { z } = require("zod");

const isoDateSchema = z
    .string({ message: "Date must be YYYY-MM-DD." })
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD.");

/** POST /api/admin/service-plans — create a plan. */
const createPlanSchema = z
    .object({
        bookingId: z.coerce.number().int().positive(),
        durationMonths: z.coerce
            .number()
            .int()
            .min(1, "Duration must be at least 1 month.")
            .max(60, "Duration must be at most 60 months."),
        totalServices: z.coerce
            .number()
            .int()
            .min(1, "A plan needs at least 1 service.")
            .max(104, "A plan may include at most 104 services."),
        startDate: isoDateSchema,
        amountPaise: z.coerce.number().int().min(0).max(2000000000).optional(),
        notes: z.string().trim().max(2000).optional(),
    })
    .strict();

/** PATCH /api/admin/service-plans/occurrences/:id/complete */
const completeOccurrenceSchema = z
    .object({
        technician: z.string().trim().max(200).optional(),
        notes: z.string().trim().max(2000).optional(),
    })
    .strict();

/** GET query guards — bounded and strict. */
const planListQuerySchema = z
    .object({
        limit: z.coerce.number().int().min(1).max(100).default(20),
        offset: z.coerce.number().int().min(0).default(0),
        bookingId: z.coerce.number().int().positive().optional(),
        status: z.enum(["active", "completed", "cancelled", "expired"]).optional(),
    })
    .strip();

const occurrenceListQuerySchema = z
    .object({
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).default(0),
        planId: z.coerce.number().int().positive().optional(),
        status: z.enum(["scheduled", "completed", "cancelled"]).optional(),
        from: isoDateSchema.optional(),
        to: isoDateSchema.optional(),
    })
    .strip();

const positiveIdSchema = z.coerce.number().int().positive();

module.exports = {
    createPlanSchema,
    completeOccurrenceSchema,
    planListQuerySchema,
    occurrenceListQuerySchema,
    positiveIdSchema,
};
