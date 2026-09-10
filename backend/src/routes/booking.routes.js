const express = require("express");
const { createBookingController } = require("../controllers/booking.controller");
const { env } = require("../config/env");

function createBookingRouter(bookingService) {
    const router = express.Router();
    const { createBookingHandler } = createBookingController(bookingService);

    // Reject oversized JSON bodies early with a clear JSON error.
    router.post(
        "/",
        express.json({ limit: env.jsonLimit }),
        createBookingHandler
    );

    return router;
}

module.exports = { createBookingRouter };
