const express = require("express");
const { ping } = require("../db/database");

const router = express.Router();

router.get("/", async (req, res) => {
    const db = await ping();
    return res.status(200).json({
        success: true,
        service: "Gargi Pest Controls API",
        status: "healthy",
        database: db.configured ? (db.ok ? "connected" : "unreachable") : "not configured",
    });
});

module.exports = router;
