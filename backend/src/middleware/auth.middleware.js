/**
 * V3-P1 authentication middleware (JWT Bearer).
 *
 * Rules:
 *   - missing token  → 401 { error.code: "UNAUTHORIZED" }
 *   - invalid token  → 401 (signature, expiration, malformed, bad claims)
 *   - valid token    → req.admin = { id, username, role } and next()
 *
 * The token is expected in the Authorization header as `Bearer <jwt>`.
 * No secrets, hashes or passwords ever appear in responses.
 */

const { verifyToken } = require("../services/auth.service");
const { env } = require("../config/env");

/**
 * Factory allows tests (and future deployments) to override the secret
 * source. The production middleware uses env.jwtSecret only.
 */
function createAuthMiddleware(secret = env.jwtSecret) {
    return function requireAuth(req, res, next) {
        return verify(req, res, next, secret);
    };
}

function requireAuth(req, res, next) {
    return verify(req, res, next, env.jwtSecret);
}

function verify(req, res, next, secret) {
    const header = req.headers.authorization || "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) {
        return res.status(401).json({
            success: false,
            error: {
                code: "UNAUTHORIZED",
                message: "Authentication required",
            },
        });
    }

    const result = verifyToken(match[1].trim(), secret);
    if (!result.valid) {
        return res.status(401).json({
            success: false,
            error: {
                code: "UNAUTHORIZED",
                message: "Invalid or expired session token",
            },
        });
    }

    req.admin = {
        id: result.payload.sub,
        username: result.payload.username,
        role: result.payload.role,
    };
    return next();
}

module.exports = { requireAuth, createAuthMiddleware };
