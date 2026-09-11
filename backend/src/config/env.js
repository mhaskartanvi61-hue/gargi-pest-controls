require("dotenv").config();

const env = {
    nodeEnv: process.env.NODE_ENV || "development",
    port: parseInt(process.env.PORT || "5000", 10),
    corsOrigin: process.env.CORS_ORIGIN
        ? process.env.CORS_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean)
        : ["http://localhost:3000", "http://localhost:8137"],
    databaseUrl: process.env.DATABASE_URL || "",
    jsonLimit: process.env.JSON_LIMIT || "16kb",

    // V3-P1 admin authentication. JWT_SECRET must be set to a strong random
    // value (e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`).
    // Never commit it. Never log it. Never return it through any endpoint.
    jwtSecret: process.env.JWT_SECRET || "",

    // Login rate limiting (V3-P1): attempts per window per IP+username.
    loginMaxAttempts: parseInt(process.env.LOGIN_MAX_ATTEMPTS || "10", 10),
    loginWindowMs: parseInt(process.env.LOGIN_WINDOW_MS || "600000", 10),
};

module.exports = { env };
