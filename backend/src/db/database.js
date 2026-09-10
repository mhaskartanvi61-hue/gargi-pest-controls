const { Pool } = require("pg");
const { env } = require("../config/env");

/**
 * Connection pool for PostgreSQL. The pool is created lazily on first use so
 * the API (health check) can start and serve without a running database.
 * DATABASE_URL must be provided for any database-backed operation.
 */
let pool = null;

function getPool() {
    if (!env.databaseUrl) {
        const err = new Error(
            "DATABASE_URL is not configured. See backend/.env.example."
        );
        err.statusCode = 503;
        err.code = "DB_NOT_CONFIGURED";
        throw err;
    }
    if (!pool) {
        pool = new Pool({ connectionString: env.databaseUrl });
    }
    return pool;
}

async function query(text, params) {
    return getPool().query(text, params);
}

/** Connectivity probe used by health checks; never throws. */
async function ping() {
    if (!env.databaseUrl) {
        return { ok: false, configured: false, error: "DATABASE_URL not set" };
    }
    try {
        await getPool().query("SELECT 1");
        return { ok: true, configured: true };
    } catch (err) {
        return { ok: false, configured: true, error: err.code || "connection failed" };
    }
}

async function closePool() {
    if (pool) {
        await pool.end();
        pool = null;
    }
}

module.exports = { query, ping, closePool, getPool };
