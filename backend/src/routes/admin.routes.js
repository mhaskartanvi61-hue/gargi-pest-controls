/**
 * V3-P1 route wiring:
 *   POST /api/auth/login              — public (rate-limited)
 *   ALL  /api/admin/*                 — requireAuth (JWT Bearer)
 *   GET  /api/admin/bookings          — list (paginated, newest first)
 *   GET  /api/admin/bookings/:id      — single booking
 *   PATCH /api/admin/bookings/:id/status — status update (Zod-validated)
 */

const express = require("express");
const { createAuthController } = require("../controllers/auth.controller");
const { createAdminBookingController } = require("../controllers/admin-booking.controller");
const { createAuthMiddleware } = require("../middleware/auth.middleware");
const { createAuthService } = require("../services/auth.service");
const { loginLimiter } = require("../middleware/rate-limit.middleware");

function createAuthRouter(authService, limiter = loginLimiter) {
    const router = express.Router();
    const resolvedAuthService =
        authService || createAuthService({ query: require("../db/database").query });
    const { loginHandler } = createAuthController(resolvedAuthService, limiter);

    router.post(
        "/login",
        express.json({ limit: "4kb" }),
        limiter.middleware,
        loginHandler
    );

    return router;
}

function createAdminRouter(adminBookingService, jwtSecret) {
    const router = express.Router();

    router.use(createAuthMiddleware(jwtSecret));

    const {
        listBookingsHandler,
        getBookingHandler,
        updateStatusHandler,
    } = createAdminBookingController(adminBookingService);

    router.get("/bookings", listBookingsHandler);
    router.get("/bookings/:id", getBookingHandler);
    router.patch("/bookings/:id/status", updateStatusHandler);

    return router;
}

module.exports = { createAuthRouter, createAdminRouter };
