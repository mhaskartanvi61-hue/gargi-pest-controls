/**
 * V3-P3 payment routes.
 *
 *   POST /api/payments/orders            — public: create/reuse a TEST order
 *   POST /api/payments/verify            — public: server-side verification
 *   POST /api/payments/webhook/razorpay  — provider webhook (raw body)
 *
 * The webhook route relies on the raw-body middleware mounted in app.js
 * BEFORE the global express.json (Razorpay signatures cover the raw body).
 */

const express = require("express");
const { createPaymentController } = require("../controllers/payment.controller");

function createPaymentRouter(paymentService) {
    const router = express.Router();
    const { createOrderHandler, verifyPaymentHandler, webhookHandler } =
        createPaymentController(paymentService);

    router.post("/orders", express.json({ limit: "8kb" }), createOrderHandler);
    router.post("/verify", express.json({ limit: "8kb" }), verifyPaymentHandler);
    router.post("/webhook/razorpay", webhookHandler);

    return router;
}

module.exports = { createPaymentRouter };