const { ZodError } = require("zod");
const { bookingCreateSchema } = require("../schemas/booking.schema");

/**
 * Factory keeps the service injectable so tests can run without a database
 * (Vitest's vi.mock cannot reliably intercept CJS require() chains).
 */
function createBookingController(bookingService) {
    function handleZodError(res, error) {
        const details = error.issues.map((issue) => ({
            field: issue.path.join(".") || "form",
            message: issue.message,
        }));
        return res.status(400).json({
            success: false,
            error: {
                code: "VALIDATION_ERROR",
                message: "Invalid booking data",
                details,
            },
        });
    }

    async function createBookingHandler(req, res, next) {
        try {
            const data = bookingCreateSchema.parse(req.body);
            const booking = await bookingService.createBooking(data);
            return res.status(201).json({
                success: true,
                message: "Booking enquiry received. Our team will contact you to confirm the appointment.",
                booking,
            });
        } catch (err) {
            if (err instanceof ZodError) return handleZodError(res, err);
            return next(err);
        }
    }

    return { createBookingHandler };
}

module.exports = { createBookingController };
