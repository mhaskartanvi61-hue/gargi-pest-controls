/**
 * V4-P4 invoice routes.
 *
 *   Customer (public, no JWT — the 256-bit receipt token IS the capability,
 *   same scheme as V4-P3 quotation tokens):
 *     GET /api/invoices/:customerToken — customer receipt view (safe fields)
 *
 *   Admin (JWT-protected, mounted under /api/admin):
 *     GET /api/admin/invoices            — list (paginated)
 *     GET /api/admin/invoices/:id        — detail
 *     GET /api/admin/invoices/:id/receipt-token — customer receipt link
 *
 * V4-P6 (same JWT-protected mount, via createAdminInvoiceErrorRouter):
 *     GET  /api/admin/invoice-errors             — paid payments whose
 *                                                  invoice generation failed
 *     POST /api/admin/invoice-errors/:paymentId/retry — idempotent retry
 *
 * The receipt token is minted server-side at invoice creation; this is
 * read-only access — there is no customer "action" to confirm on a receipt.
 */

const express = require("express");
const { z } = require("zod");
const { createInvoiceController } = require("../controllers/invoice.controller");

/** Public customer receipt endpoint. */
function createCustomerInvoiceRouter(invoiceService) {
    const router = express.Router();
    const { getCustomerInvoiceHandler } = createInvoiceController(invoiceService);
    router.get("/invoices/:token", getCustomerInvoiceHandler);
    return router;
}

/**
 * V4-P6: admin invoice-health router — surfaces paid payments whose invoice
 * generation failed (payments.invoice_error) and provides the safe retry
 * path. Uses the SAME idempotent invoice service; a retry never duplicates
 * an invoice and never reverses the payment.
 */
function createAdminInvoiceErrorRouter(paymentService) {
    const router = express.Router();

    router.get("/invoice-errors", async (req, res, next) => {
        try {
            const errors = await paymentService.listInvoiceErrors();
            return res.status(200).json({ success: true, errors });
        } catch (err) {
            return next(err);
        }
    });

    router.post("/invoice-errors/:paymentId/retry", async (req, res, next) => {
        try {
            const id = z.coerce.number().int().positive().parse(req.params.paymentId);
            const result = await paymentService.retryInvoiceForPayment(id);
            return res.status(200).json({
                success: true,
                message: "Invoice generation retried",
                invoice: result.invoice,
                created: result.created,
            });
        } catch (err) {
            return next(err);
        }
    });

    return router;
}

/** Admin invoice endpoints (caller must already be inside the JWT guard). */
function createAdminInvoiceRouter(invoiceService) {
    const router = express.Router();
    const {
        listInvoicesHandler,
        getInvoiceHandler,
        getReceiptTokenHandler,
    } = createInvoiceController(invoiceService);

    router.get("/invoices", listInvoicesHandler);
    router.get("/invoices/:id", getInvoiceHandler);
    router.get("/invoices/:id/receipt-token", getReceiptTokenHandler);

    return router;
}

module.exports = {
    createCustomerInvoiceRouter,
    createAdminInvoiceRouter,
    createAdminInvoiceErrorRouter,
};
