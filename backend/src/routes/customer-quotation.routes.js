/**
 * V4-P3 customer quotation routes — public (no JWT).
 *
 *   GET  /api/quotations/:publicToken        — view quotation
 *   POST /api/quotations/:publicToken/accept — accept
 *   POST /api/quotations/:publicToken/reject — reject (bounded reason)
 *
 * V4-P6 payment-context route (same public, token-secured surface):
 *   GET  /api/quotations/pay/:payToken       — safe payment-page context
 *
 * The token is the customer's authorization: possession of the 256-bit
 * non-guessable token IS the capability. No admin credentials, no customer
 * accounts, no sequential ids. Body sizes are tightly bounded.
 * NOTE the route ORDER: /pay/:payToken is registered before /:token so
 * "pay" is never captured as a public quotation token.
 */

const express = require("express");
const { createCustomerQuotationController } = require("../controllers/customer-quotation.controller");

function createCustomerQuotationRouter(customerQuotationService) {
    const router = express.Router();
    const {
        getPublicQuotationHandler,
        acceptPublicQuotationHandler,
        rejectPublicQuotationHandler,
        getPaymentContextHandler,
    } = createCustomerQuotationController(customerQuotationService);

    // V4-P6: MUST come before GET /quotations/:token (route-order guard).
    router.get("/quotations/pay/:payToken", getPaymentContextHandler);

    router.get("/quotations/:token", getPublicQuotationHandler);
    router.post("/quotations/:token/accept", express.json({ limit: "2kb" }), acceptPublicQuotationHandler);
    router.post("/quotations/:token/reject", express.json({ limit: "2kb" }), rejectPublicQuotationHandler);

    return router;
}

module.exports = { createCustomerQuotationRouter };
