const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const { env } = require("./config/env");
const healthRoutes = require("./routes/health.routes");
const { createBookingRouter } = require("./routes/booking.routes");
const { createAuthRouter, createAdminRouter } = require("./routes/admin.routes");
const { createAdminBookingService } = require("./services/admin-booking.service");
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

function buildApp({ bookingService, adminBookingService, authService, limiter, jwtSecret } = {}) {
    const app = express();

    app.disable("x-powered-by");
    app.use(helmet());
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
    app.use(
        "/api/admin",
        createAdminRouter(
            adminBookingService ||
                createAdminBookingService({ query: (...args) => defaultQuery()(...args) }),
            jwtSecret || env.jwtSecret
        )
    );

    app.use(notFoundHandler);
    app.use(errorHandler);

    return app;
}

module.exports = { buildApp };
