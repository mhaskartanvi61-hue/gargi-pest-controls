/**
 * V4-P3 customer quotation controller — public (unauthenticated) endpoints.
 *
 *   GET  /api/quotations/:publicToken        — view the quotation
 *   POST /api/quotations/:publicToken/accept — accept (sent → accepted)
 *   POST /api/quotations/:publicToken/reject — reject (sent → rejected)
 *
 * Every handler:
 *   - validates the token shape with Zod before any lookup (malformed tokens
 *     never reach the database)
 *   - returns safe JSON only: no internal notes, ids, tokens, secrets,
 *     stack traces or SQL
 *   - treats invalid tokens, unknown tokens and draft quotations identically
 *     (404 NOT_FOUND) so token enumeration learns nothing
 *   - never logs the raw token
 *
 * Follows the same conventions as the payment controller (public, service
 * injected for tests).
 */

const { ZodError } = require("zod");
const {
    publicTokenSchema,
    rejectQuotationSchema,
} = require("../schemas/customer-quotation.schema");

function createCustomerQuotationController(customerQuotationService) {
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

    /**
     * GET /api/quotations/pay/:payToken — V4-P6 customer payment context.
     * Safe, fixed field set for the payment page; malformed/unknown tokens
     * are indistinguishable (404) exactly like the quotation endpoints.
     */
    async function getPaymentContextHandler(req, res, next) {
        let token;
        try {
            token = publicTokenSchema.parse(req.params.payToken);
        } catch (err) {
            if (err instanceof ZodError) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Payment not found" },
                });
            }
            return next(err);
        }
        try {
            const ctx = await customerQuotationService.getPaymentContextByPayToken(token);
            return res.status(200).json({
                success: true,
                payment: {
                    quotationNumber: ctx.quotationNumber,
                    status: ctx.status,
                    validUntil: ctx.validUntil,
                    service: ctx.service,
                    area: ctx.area,
                    numberOfServices: ctx.numberOfServices,
                    subtotalPaise: ctx.subtotalPaise,
                    discountPaise: ctx.discountPaise,
                    taxPaise: ctx.taxPaise,
                    totalPaise: ctx.totalPaise,
                    currency: ctx.currency,
                    paymentStatus: ctx.paymentStatus,
                    invoiceError: ctx.invoiceError,
                    canPay: ctx.canPay,
                    canViewReceipt: ctx.canViewReceipt,
                    receiptToken: ctx.canViewReceipt ? ctx.receiptToken : null,
                    isExpired: ctx.isExpired,
                },
            });
        } catch (err) {
            if (err instanceof ZodError) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Payment not found" },
                });
            }
            return next(err);
        }
    }

    /** GET /api/quotations/:publicToken — customer view. */
    async function getPublicQuotationHandler(req, res, next) {
        try {
            const token = publicTokenSchema.parse(req.params.token);
            const quotation = await customerQuotationService.getQuotationByPublicToken(token);
            return res.status(200).json({
                success: true,
                quotation: {
                    quotationNumber: quotation.quotationNumber,
                    status: quotation.status,
                    issueDate: quotation.issueDate,
                    validUntil: quotation.validUntil,
                    subtotalPaise: quotation.subtotalPaise,
                    discountPaise: quotation.discountPaise,
                    taxPaise: quotation.taxPaise,
                    totalPaise: quotation.totalPaise,
                    currency: quotation.currency,
                    customerNotes: quotation.customerNotes,
                    termsConditions: quotation.termsConditions,
                    customer: quotation.customer,
                    items: quotation.items,
                    isExpired: quotation.isExpired,
                    canRespond: quotation.canRespond,
                    // V4-P6 Phase 5: server-driven payment surface for the
                    // accepted quotation (canPay / payToken / receipt state).
                    // Always present (null when N/A) for a predictable client.
                    payment: quotation.payment || null,
                },
            });
        } catch (err) {
            if (err instanceof ZodError) {
                // Malformed token shape is reported as NOT_FOUND — same as an
                // unknown token, so probing for token format learns nothing.
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Quotation not found" },
                });
            }
            return next(err);
        }
    }

    /** POST /api/quotations/:publicToken/accept — customer accepts. */
    async function acceptPublicQuotationHandler(req, res, next) {
        try {
            const token = publicTokenSchema.parse(req.params.token);
            const result = await customerQuotationService.acceptQuotation(token);
            return res.status(200).json({
                success: true,
                message: "Quotation accepted",
                quotation: result,
            });
        } catch (err) {
            if (err instanceof ZodError) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Quotation not found" },
                });
            }
            return next(err);
        }
    }

    /** POST /api/quotations/:publicToken/reject — customer rejects. */
    async function rejectPublicQuotationHandler(req, res, next) {
        let token;
        try {
            token = publicTokenSchema.parse(req.params.token);
        } catch (err) {
            if (err instanceof ZodError) {
                // Malformed token → same as unknown token (no format oracle).
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Quotation not found" },
                });
            }
            return next(err);
        }

        try {
            const { reason } = rejectQuotationSchema.parse(req.body || {});
            const result = await customerQuotationService.rejectQuotation(token, reason);
            return res.status(200).json({
                success: true,
                message: "Quotation rejected",
                quotation: result,
            });
        } catch (err) {
            if (err instanceof ZodError) {
                return validationError(res, err, "Invalid rejection input");
            }
            return next(err);
        }
    }

    return {
        getPublicQuotationHandler,
        acceptPublicQuotationHandler,
        rejectPublicQuotationHandler,
        getPaymentContextHandler,
    };
}

module.exports = { createCustomerQuotationController };
