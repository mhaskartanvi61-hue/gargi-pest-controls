const { z } = require("zod");

/** Only these four statuses may ever be set via the admin API. */
const BOOKING_STATUSES = ["pending", "confirmed", "completed", "cancelled"];

const bookingStatusSchema = z.object({
    status: z.enum(BOOKING_STATUSES, {
        message: "Status must be one of: pending, confirmed, completed, cancelled.",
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

module.exports = {
    BOOKING_STATUSES,
    bookingStatusSchema,
    bookingIdSchema,
    listQuerySchema,
};
