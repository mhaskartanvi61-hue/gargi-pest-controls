const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const { env } = require("./config/env");
const healthRoutes = require("./routes/health.routes");
const { createBookingRouter } = require("./routes/booking.routes");
const { notFoundHandler, errorHandler } = require("./middleware/error.middleware");

function buildApp({ bookingService } = {}) {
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

    // Lazily resolve the real service so the app can boot without DATABASE_URL.
    function defaultBookingService() {
        // eslint-disable-next-line global-require
        return require("./services/booking.service");
    }
    app.use(
        "/api/bookings",
        createBookingRouter(bookingService || { createBooking: (d) => defaultBookingService().createBooking(d) })
    );

    app.use(notFoundHandler);
    app.use(errorHandler);

    return app;
}

module.exports = { buildApp };
