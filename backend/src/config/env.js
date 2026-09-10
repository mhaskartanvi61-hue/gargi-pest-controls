require("dotenv").config();

const env = {
    nodeEnv: process.env.NODE_ENV || "development",
    port: parseInt(process.env.PORT || "5000", 10),
    corsOrigin: process.env.CORS_ORIGIN
        ? process.env.CORS_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean)
        : ["http://localhost:3000", "http://localhost:8137"],
    databaseUrl: process.env.DATABASE_URL || "",
    jsonLimit: process.env.JSON_LIMIT || "16kb",
};

module.exports = { env };
