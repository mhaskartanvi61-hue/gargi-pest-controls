/**
 * V4-P2 admin quotation controller — every handler assumes the request
 * already passed requireAuth (mounted in app.js). Zod validation; safe JSON
 * only; no internals leaked. Follows the existing admin-booking controller
 * conventions exactly.
 */

const { ZodError } = require("zod");
const {
    createQuotationSchema,
    updateQuotationSchema,
    quotationIdSchema,
    quotationStatusSchema,
    listQuerySchema,
} = require("../schemas/quotation.schema");

function createQuotationController(quotationService) {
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

    /** POST /api/admin/quotations — create a draft for an existing booking. */
    async function createQuotationHandler(req, res, next) {
        try {
            const input = createQuotationSchema.parse(req.body);
            const quotation = await quotationService.createQuotation(input);
            return res.status(201).json({
                success: true,
                message: "Quotation created",
                quotation,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid quotation input");
            return next(err);
        }
    }

    /** GET /api/admin/quotations — paginated list with optional filters. */
    async function listQuotationsHandler(req, res, next) {
        try {
            const { status, bookingId, limit, offset } = listQuerySchema.parse(req.query);
            const data = await quotationService.listQuotations({ status, bookingId, limit, offset });
            return res.status(200).json({
                success: true,
                quotations: data.quotations,
                total: data.total,
                limit: data.limit,
                offset: data.offset,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid query parameters");
            return next(err);
        }
    }

    /** GET /api/admin/quotations/:id — full detail incl. booking customer info. */
    async function getQuotationHandler(req, res, next) {
        try {
            const id = quotationIdSchema.parse(req.params.id);
            const quotation = await quotationService.getQuotationById(id, { includeBooking: true });
            if (!quotation) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Quotation not found" },
                });
            }
            return res.status(200).json({ success: true, quotation });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid quotation id");
            return next(err);
        }
    }

    /** PATCH /api/admin/quotations/:id — draft-only financial/notes editing. */
    async function updateQuotationHandler(req, res, next) {
        try {
            const id = quotationIdSchema.parse(req.params.id);
            const fields = updateQuotationSchema.parse(req.body);
            const quotation = await quotationService.updateQuotation(id, fields);
            if (!quotation) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Quotation not found" },
                });
            }
            return res.status(200).json({
                success: true,
                message: "Quotation updated",
                quotation,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid quotation update");
            return next(err);
        }
    }

    /**
     * GET /api/admin/quotations/:id/share-token — V4-P3 customer share token.
     * Returns { token } (404 when the quotation does not exist; token: null
     * when not sent yet). Admin-only: the token IS the customer's access
     * credential, so it must never be served without JWT authentication.
     */
    async function getShareTokenHandler(req, res, next) {
        try {
            const id = quotationIdSchema.parse(req.params.id);
            const token = await quotationService.getPublicShareToken(id);
            if (token === undefined) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Quotation not found" },
                });
            }
            return res.status(200).json({
                success: true,
                shareToken: token,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid quotation id");
            return next(err);
        }
    }

    /** PATCH /api/admin/quotations/:id/status — controlled transitions only. */
    async function updateQuotationStatusHandler(req, res, next) {
        try {
            const id = quotationIdSchema.parse(req.params.id);
            const { status } = quotationStatusSchema.parse(req.body);
            const quotation = await quotationService.updateQuotationStatus(id, status);
            if (!quotation) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Quotation not found" },
                });
            }
            return res.status(200).json({
                success: true,
                message: "Quotation status updated",
                quotation,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid status update");
            return next(err);
        }
    }

    return {
        createQuotationHandler,
        listQuotationsHandler,
        getQuotationHandler,
        updateQuotationHandler,
        updateQuotationStatusHandler,
        getShareTokenHandler,
    };
}

module.exports = { createQuotationController };
