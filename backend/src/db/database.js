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
        // Parse DATABASE_URL manually so passwords containing URL-special
        // characters (e.g. '@', ':', '/') are decoded correctly. The `pg`
        // library's connectionString parser mis-handles such passwords.
        const u = new URL(env.databaseUrl);
        pool = new Pool({
            user: decodeURIComponent(u.username),
            password: decodeURIComponent(u.password),
            host: u.hostname,
            port: u.port ? parseInt(u.port, 10) : 5432,
            database: u.pathname.replace(/^\//, ""),
        });
    }
    return pool;
}

async function query(text, params) {
    return getPool().query(text, params);
}

/**
 * V4-P2: run `fn(client)` inside a single PostgreSQL transaction. COMMIT on
 * success; ROLLBACK on any thrown error (the error is re-thrown so callers
 * can surface it). The client is always released back to the pool.
 *
 * Used for multi-statement writes that must be all-or-nothing (e.g. a
 * quotation row + its line items must never be half-created).
 */
async function withTransaction(fn) {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
    } catch (err) {
        try {
            await client.query("ROLLBACK");
        } catch (rollbackErr) {
            // The original error is what matters; a failed ROLLBACK (broken
            // connection) must not mask it.
        }
        throw err;
    } finally {
        client.release();
    }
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

module.exports = { query, ping, closePool, getPool, withTransaction };
