/**
 * V4-P4 invoice controller — admin + public customer receipt handlers.
 *
 * Security properties:
 *   - Customer receipt lookup: malformed/unknown tokens → identical 404
 *     (no token-format oracle, no IDOR). Response carries a FIXED safe field
 *     set — no internal ids, no tokens, no payment internals beyond the
 *     provider reference the customer already knows.
 *   - Admin handlers assume the JWT guard from the admin router; they only
 *     ever read (no customer-controlled writes exist for invoices).
 *   - No stack traces or database errors reach the client (next(err) → the
 *     central error middleware).
 */

const { z, ZodError } = require("zod");
const {
    publicTokenSchema: customerTokenSchema,
} = require("../schemas/customer-quotation.schema");

/** Positive-integer id schema (mirrors quotation id validation). */
const invoiceIdSchema = z.coerce.number().int().positive();

function createInvoiceController(invoiceService) {
    /** GET /api/invoices/:customerToken — public customer receipt view. */
    async function getCustomerInvoiceHandler(req, res, next) {
        let token;
        try {
            // Malformed shape → identical 404 as unknown token (no oracle).
            token = customerTokenSchema.parse(req.params.token);
        } catch (err) {
            if (err instanceof ZodError) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Invoice not found" },
                });
            }
            return next(err);
        }
        try {
            const invoice = await invoiceService.getInvoiceByCustomerToken(token);
            return res.status(200).json({
                success: true,
                invoice: {
                    invoiceNumber: invoice.invoiceNumber,
                    status: invoice.status,
                    subtotalPaise: invoice.subtotalPaise,
                    discountPaise: invoice.discountPaise,
                    taxPaise: invoice.taxPaise,
                    totalPaise: invoice.totalPaise,
                    currency: invoice.currency,
                    paymentReference: invoice.paymentReference,
                    issueDate: invoice.issueDate,
                },
            });
        } catch (err) {
            if (err instanceof ZodError) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Invoice not found" },
                });
            }
            return next(err);
        }
    }

    /** GET /api/admin/invoices — paginated list, newest first. */
    async function listInvoicesHandler(req, res, next) {
        try {
            const limitSchema = z.coerce.number().int().min(1).max(100).default(20);
            const offsetSchema = z.coerce.number().int().min(0).default(0);
            const limit = limitSchema.parse(req.query.limit);
            const offset = offsetSchema.parse(req.query.offset);

            let bookingId;
            if (req.query.bookingId !== undefined) {
                bookingId = z.coerce.number().int().positive().parse(req.query.bookingId);
            }

            const { invoices, total } = await invoiceService.listInvoices({ bookingId, limit, offset });
            return res.status(200).json({ success: true, invoices, total });
        } catch (err) {
            return next(err);
        }
    }

    /** GET /api/admin/invoices/:id — detail. */
    async function getInvoiceHandler(req, res, next) {
        try {
            const id = invoiceIdSchema.parse(req.params.id);
            const invoice = await invoiceService.getInvoiceById(id);
            if (!invoice) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Invoice not found" },
                });
            }
            return res.status(200).json({ success: true, invoice });
        } catch (err) {
            return next(err);
        }
    }

    /**
     * GET /api/admin/invoices/:id/receipt-token — the customer receipt link
     * token (admin-only; it is the customer's access credential).
     */
    async function getReceiptTokenHandler(req, res, next) {
        try {
            const id = invoiceIdSchema.parse(req.params.id);
            const invoice = await invoiceService.getInvoiceById(id);
            if (!invoice) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Invoice not found" },
                });
            }
            const result = await invoiceService.getReceiptTokenByInvoiceId(id);
            return res.status(200).json({ success: true, receiptToken: result });
        } catch (err) {
            return next(err);
        }
    }

    return {
        getCustomerInvoiceHandler,
        listInvoicesHandler,
        getInvoiceHandler,
        getReceiptTokenHandler,
    };
}

module.exports = { createInvoiceController };
