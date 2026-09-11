/**
 * V3-P1 login abuse protection — minimal in-memory rate limiter.
 *
 * Scoped per (IP + username). After MAX_ATTEMPTS failed logins within
 * WINDOW_MS, further attempts are rejected with 429 until the window
 * expires. Successful login clears that IP+username bucket.
 *
 * Deliberately dependency-free and in-process: appropriate for a single-node
 * V3 deployment. (If the API is ever clustered, swap for a shared store.)
 */

const MAX_ATTEMPTS = 10;
const WINDOW_MS = 10 * 60 * 1000; // 10 minutes

const buckets = new Map(); // key -> { count, resetAt }

function bucketKey(req, username) {
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || "unknown";
    return `${ip}|${String(username || "").toLowerCase()}`;
}

function createLoginLimiter({ maxAttempts = MAX_ATTEMPTS, windowMs = WINDOW_MS } = {}) {
    function middleware(req, res, next) {
        const key = bucketKey(req, req.body && req.body.username);
        const now = Date.now();
        const bucket = buckets.get(key);

        if (bucket && bucket.resetAt > now && bucket.count >= maxAttempts) {
            const retryAfterSec = Math.ceil((bucket.resetAt - now) / 1000);
            res.set("Retry-After", String(retryAfterSec));
            return res.status(429).json({
                success: false,
                error: {
                    code: "RATE_LIMITED",
                    message: "Too many login attempts. Try again later.",
                },
            });
        }
        return next();
    }

    function recordFailure(req, username) {
        const key = bucketKey(req, username);
        const now = Date.now();
        const bucket = buckets.get(key);
        if (!bucket || bucket.resetAt <= now) {
            buckets.set(key, { count: 1, resetAt: now + windowMs });
        } else {
            bucket.count += 1;
        }
    }

    function recordSuccess(req, username) {
        buckets.delete(bucketKey(req, username));
    }

    function reset() {
        buckets.clear();
    }

    return { middleware, recordFailure, recordSuccess, reset };
}

const loginLimiter = createLoginLimiter();

module.exports = { createLoginLimiter, loginLimiter, MAX_ATTEMPTS, WINDOW_MS };
