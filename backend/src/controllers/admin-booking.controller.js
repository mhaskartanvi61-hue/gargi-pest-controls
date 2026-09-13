/**
 * V3-P1 admin booking controller — every handler assumes the request already
 * passed requireAuth (mounted in app.js). Validation via Zod; safe JSON only.
 *
 * V4-P1: adds PATCH /:id for scheduling/notes/assignment updates. Status
 * transitions stay on PATCH /:id/status (server-side validated).
 */

const { ZodError } = require("zod");
const {
    bookingStatusSchema,
    bookingIdSchema,
    listQuerySchema,
    bookingUpdateSchema,
} = require("../schemas/admin.schema");

function createAdminBookingController(adminBookingService) {
    function validationError(res, err, message) {
        return res.status(400).json({
            success: false,
            error: {
                code: "VALIDATION_ERROR",
                message,
                details: err.issues.map((i) => ({
                    field: i.path.join(".") || "form",
                    message: i.message,
                })),
            },
        });
    }

    async function listBookingsHandler(req, res, next) {
        try {
            const { status, limit, offset } = listQuerySchema.parse(req.query);
            const data = await adminBookingService.listBookings({ status, limit, offset });
            return res.status(200).json({
                success: true,
                bookings: data.bookings,
                total: data.total,
                limit: data.limit,
                offset: data.offset,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid query parameters");
            return next(err);
        }
    }

    async function getBookingHandler(req, res, next) {
        try {
            const id = bookingIdSchema.parse(req.params.id);
            const booking = await adminBookingService.getBookingById(id);
            if (!booking) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Booking not found" },
                });
            }
            return res.status(200).json({ success: true, booking });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid booking id");
            return next(err);
        }
    }

    async function updateStatusHandler(req, res, next) {
        try {
            const id = bookingIdSchema.parse(req.params.id);
            const { status } = bookingStatusSchema.parse(req.body);
            const booking = await adminBookingService.updateBookingStatus(id, status);
            if (!booking) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Booking not found" },
                });
            }
            return res.status(200).json({
                success: true,
                message: "Booking status updated",
                booking,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid status update");
            return next(err);
        }
    }

    /** V4-P1: confirmed date/time, internal notes and assignment info. */
    async function updateBookingDetailsHandler(req, res, next) {
        try {
            const id = bookingIdSchema.parse(req.params.id);
            const fields = bookingUpdateSchema.parse(req.body);
            const booking = await adminBookingService.updateBookingDetails(id, fields);
            if (!booking) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Booking not found" },
                });
            }
            return res.status(200).json({
                success: true,
                message: "Booking details updated",
                booking,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid booking update");
            return next(err);
        }
    }

    return { listBookingsHandler, getBookingHandler, updateStatusHandler, updateBookingDetailsHandler };
}

module.exports = { createAdminBookingController };
