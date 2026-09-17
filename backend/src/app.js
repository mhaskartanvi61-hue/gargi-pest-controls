const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const { env } = require("./config/env");
const healthRoutes = require("./routes/health.routes");
const { createBookingRouter } = require("./routes/booking.routes");
const { createAuthRouter, createAdminRouter } = require("./routes/admin.routes");
const { createPaymentRouter } = require("./routes/payment.routes");
const { createCustomerQuotationRouter } = require("./routes/customer-quotation.routes");
const {
    createCustomerInvoiceRouter,
    createAdminInvoiceRouter,
    createAdminInvoiceErrorRouter,
} = require("./routes/invoice.routes");
const { createAdminBookingService } = require("./services/admin-booking.service");
const { createQuotationService } = require("./services/quotation.service");
const { createCustomerQuotationService } = require("./services/customer-quotation.service");
const { createInvoiceService } = require("./services/invoice.service");
const { createPaymentService } = require("./services/payment.service");
const { notFoundHandler, errorHandler } = require("./middleware/error.middleware");

/**
 * Lazily resolve the real services so the app can boot without DATABASE_URL.
 * (Keeps the V3.1 pattern: Vitest's vi.mock cannot reliably intercept CJS
 * require() chains, so production wiring happens on first request/use.)
 */
function defaultBookingService() {
    // eslint-disable-next-line global-require
    return require("./services/booking.service");
}
function defaultQuery() {
    // eslint-disable-next-line global-require
    return require("./db/database").query;
}
function defaultPaymentService() {
    // eslint-disable-next-line global-require
    return createPaymentService({ query: defaultQuery() });
}

/**
 * V4-P6: lazily resolve ONE payment service shared by the payment routes
 * AND the admin invoice-error router (retry path) so a test double injected
 * as `paymentService` covers both mounts.
 */
function defaultSharedPaymentService(paymentService) {
    return paymentService || defaultPaymentService();
}

function buildApp({ bookingService, adminBookingService, quotationService, customerQuotationService, authService, limiter, jwtSecret, paymentService, invoiceService, servicePlanService } = {}) {
    const app = express();

    app.disable("x-powered-by");
    app.use(helmet());

    // V3-P3: the Razorpay webhook signature covers the RAW body, so the
    // webhook route consumes the raw body BEFORE the global JSON parser.
    app.use("/api/payments/webhook/razorpay", express.raw({ type: "*/*", limit: "64kb" }));
    app.use(express.json({ limit: env.jsonLimit }));

    // CORS allowlist from environment. No wildcard "*" in any environment.
    // Disallowed origins simply receive no CORS headers (browsers block the
    // response) instead of throwing, so non-browser clients are unaffected.
    app.use(
        cors({
            origin(origin, callback) {
                if (!origin || env.corsOrigin.includes(origin)) {
                    return callback(null, true);
                }
                return callback(null, false);
            },
        })
    );

    app.use("/api/health", healthRoutes);

    app.use(
        "/api/bookings",
        createBookingRouter(bookingService || { createBooking: (d) => defaultBookingService().createBooking(d) })
    );

    // V3-P1: admin authentication + protected admin booking APIs.
    app.use(
        "/api/auth",
        createAuthRouter(
            authService || null, // router falls back to the real auth service
            limiter
        )
    );

    // V4-P4: invoice service — the resolved instance is shared by the admin
    // and customer receipt routers so a test double covers both.
    const resolvedInvoiceService =
        invoiceService ||
        createInvoiceService({ query: (...args) => defaultQuery()(...args) });

    // V4-P6: ONE payment-service instance shared by the payment routes and
    // the admin invoice-error router (retry path) — declared BEFORE both
    // mounts so an injected test double covers either.
    const sharedPaymentService = defaultSharedPaymentService(paymentService);

    app.use(
        "/api/admin",
        createAdminRouter(
            adminBookingService ||
                createAdminBookingService({ query: (...args) => defaultQuery()(...args) }),
            jwtSecret || env.jwtSecret,
            quotationService ||
                createQuotationService({ query: (...args) => defaultQuery()(...args) }),
            resolvedInvoiceService,
            servicePlanService,
            sharedPaymentService
        )
    );

    // V3-P3: TEST/SANDBOX payment endpoints (orders, verify, webhook).
    // V4-P6: the same service instance backs the admin invoice-error router
    // (retry path), so an injected test double covers both mounts.
    app.use("/api/payments", createPaymentRouter(sharedPaymentService));

    // V4-P3: customer quotation access (public; secured by the 256-bit
    // per-quotation public token, NOT by JWT — customers have no accounts).
    app.use(
        "/api",
        createCustomerQuotationRouter(
            customerQuotationService ||
                createCustomerQuotationService({ query: (...args) => defaultQuery()(...args) })
        )
    );

    // V4-P4: customer invoice receipt (public; secured by the 256-bit
    // per-invoice receipt token, NOT by JWT — same scheme as quotations).
    app.use("/api", createCustomerInvoiceRouter(resolvedInvoiceService));

    app.use(notFoundHandler);
    app.use(errorHandler);

    return app;
}

module.exports = { buildApp };
