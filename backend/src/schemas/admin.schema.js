const { z } = require("zod");

/**
 * V4-P1 full internal booking lifecycle (server-side validated transitions):
 *
 *   pending → confirmed → assigned → in_progress → completed
 *   pending → cancelled | confirmed → cancelled | assigned → cancelled
 *
 * The transition rules themselves live in admin-booking.service.js — this
 * enum only bounds the values the API will ever accept.
 */
const BOOKING_STATUSES = [
    "pending",
    "confirmed",
    "assigned",
    "in_progress",
    "completed",
    "cancelled",
];

const bookingStatusSchema = z.object({
    status: z.enum(BOOKING_STATUSES, {
        message: "Status must be one of: pending, confirmed, assigned, in_progress, completed, cancelled.",
    }),
});

/**
 * Additional defensive schema: id must be a positive integer (route param),
 * pagination bounds for the list endpoint.
 */
const bookingIdSchema = z.coerce
    .number({ message: "Booking id must be a positive integer." })
    .int("Booking id must be a positive integer.")
    .positive("Booking id must be a positive integer.");

const listQuerySchema = z.object({
    status: z
        .enum(BOOKING_STATUSES, {
            message: "Invalid status filter.",
        })
        .optional(),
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
});

/**
 * V4-P1 scheduling/notes/assignment update — PATCH /api/admin/bookings/:id.
 *
 * Admin-only internal fields. All fields optional; at least one must be
 * present. confirmedDate must be a real calendar date in YYYY-MM-DD (past
 * dates are allowed so admins can backfill); confirmedTime uses the same
 * slot values as the customer's preferred_time. adminNotes may be an empty
 * string (clears notes); assignedTo is free-form text (no worker accounts).
 */
const bookingUpdateSchema = z
    .object({
        confirmedDate: z
            .string({ message: "Confirmed date must be YYYY-MM-DD." })
            .trim()
            .regex(/^\d{4}-\d{2}-\d{2}$/, "Confirmed date must be YYYY-MM-DD.")
            .refine(
                (v) => !Number.isNaN(new Date(`${v}T00:00:00`).getTime()),
                "Please provide a valid confirmed date."
            )
            .refine(
                (v) => {
                    const d = new Date(`${v}T00:00:00`);
                    return (
                        d.getFullYear() === Number(v.slice(0, 4)) &&
                        d.getMonth() + 1 === Number(v.slice(5, 7)) &&
                        d.getDate() === Number(v.slice(8, 10))
                    );
                },
                "Please provide a valid confirmed date."
            )
            .optional(),
        confirmedTime: z
            .enum(["morning", "midday", "afternoon", "evening", "flexible"], {
                message: "Please choose a valid confirmed time slot.",
            })
            .optional(),
        adminNotes: z
            .string({ message: "Internal notes must be text." })
            .trim()
            .max(2000, "Internal notes are too long.")
            .optional(),
        assignedTo: z
            .string({ message: "Assigned to must be text." })
            .trim()
            .min(1, "Assigned to cannot be empty.")
            .max(120, "Assigned to is too long.")
            .optional(),
    })
    .refine(
        (v) =>
            v.confirmedDate !== undefined ||
            v.confirmedTime !== undefined ||
            v.adminNotes !== undefined ||
            v.assignedTo !== undefined,
        { message: "At least one field is required." }
    );

module.exports = {
    BOOKING_STATUSES,
    bookingStatusSchema,
    bookingIdSchema,
    listQuerySchema,
    bookingUpdateSchema,
};