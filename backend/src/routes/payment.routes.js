/**
 * V3-P3 payment routes.
 *
 *   POST /api/payments/orders            — public: create/reuse a TEST order
 *   POST /api/payments/verify            — public: server-side verification
 *   POST /api/payments/webhook/razorpay  — provider webhook (raw body)
 *
 * V4-P6 quotation-linked routes (same public surface, pay-token secured):
 *   POST /api/payments/quotations/orders  — create/reuse an order for an
 *                                           ACCEPTED quotation (amount
 *                                           derived server-side)
 *   POST /api/payments/quotations/verify  — verify a quotation payment and
 *                                           trigger idempotent invoicing
 *
 * The webhook route relies on the raw-body middleware mounted in app.js
 * BEFORE the global express.json (Razorpay signatures cover the raw body).
 */

const express = require("express");
const { createPaymentController } = require("../controllers/payment.controller");

function createPaymentRouter(paymentService) {
    const router = express.Router();
    const {
        createOrderHandler,
        createQuotationOrderHandler,
        verifyPaymentHandler,
        verifyQuotationPaymentHandler,
        webhookHandler,
    } = createPaymentController(paymentService);

    router.post("/orders", express.json({ limit: "8kb" }), createOrderHandler);
    router.post("/verify", express.json({ limit: "8kb" }), verifyPaymentHandler);
    router.post("/webhook/razorpay", webhookHandler);

    // V4-P6: quotation-scoped payment endpoints (bodies carry ONLY the
    // pay token + provider identifiers — never amounts).
    router.post("/quotations/orders", express.json({ limit: "2kb" }), createQuotationOrderHandler);
    router.post("/quotations/verify", express.json({ limit: "2kb" }), verifyQuotationPaymentHandler);

    return router;
}

module.exports = { createPaymentRouter };