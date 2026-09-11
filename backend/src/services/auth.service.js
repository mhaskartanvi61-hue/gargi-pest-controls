/**
 * Gargi Pest Controls — V3-P1 admin authentication service.
 *
 * Zero new npm dependencies: password hashing uses Node's built-in
 * crypto.scrypt; tokens are minimal HS256 JWTs signed with crypto.createHmac.
 * All verification comparisons use crypto.timingSafeEqual.
 *
 * JWT rules (V3-P1 spec):
 *   - secret only from environment (env.jwtSecret), never in code
 *   - expiration always required
 *   - payload holds only { sub, username, role } — no sensitive data
 *   - signature verification required (timing-safe)
 */

const crypto = require("crypto");

const SCRYPT_KEYLEN = 64; // 64 bytes = 128 hex chars
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 }; // OWASP-recommended minimum
const TOKEN_TTL_SECONDS = 8 * 60 * 60; // 8h admin session
const JWT_REGEX = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function b64url(buf) {
    return Buffer.from(buf).toString("base64url");
}

function sign(data, secret) {
    return crypto.createHmac("sha256", secret).update(data).digest("base64url");
}

/** scrypt$<32-hex salt>$<128-hex key> — matches the DB CHECK constraint. */
function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
    return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

/** Constant-time password verification against a stored scrypt hash. */
function verifyPassword(password, storedHash) {
    const parts = String(storedHash || "").split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") return false;
    const salt = Buffer.from(parts[1], "hex");
    const expected = Buffer.from(parts[2], "hex");
    if (salt.length === 0 || expected.length === 0) return false;
    const actual = crypto.scryptSync(password, salt, expected.length, {
        N: SCRYPT_PARAMS.N,
        r: SCRYPT_PARAMS.r,
        p: SCRYPT_PARAMS.p,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function signToken(payload, secret, ttlSeconds = TOKEN_TTL_SECONDS) {
    if (typeof secret !== "string" || secret.length < 32) {
        // Refuse to mint tokens on misconfiguration instead of silently
        // producing forgeable ones. 32 chars ≈ 192 bits of entropy minimum.
        throw new Error("JWT secret is missing or too weak (min 32 characters).");
    }
    const header = { alg: "HS256", typ: "JWT" };
    const now = Math.floor(Date.now() / 1000);
    const body = { ...payload, iat: now, exp: now + ttlSeconds };
    const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(body))}`;
    return `${signingInput}.${sign(signingInput, secret)}`;
}

function timingSafeEqualStrings(a, b) {
    const ab = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ab.length !== bb.length) {
        // Still burn comparable time before failing (basic timing hygiene).
        crypto.timingSafeEqual(ab, ab);
        return false;
    }
    return crypto.timingSafeEqual(ab, bb);
}

function verifyToken(token, secret) {
    if (typeof token !== "string" || !JWT_REGEX.test(token)) {
        return { valid: false, reason: "malformed" };
    }
    const parts = token.split(".");
    const headerPart = parts[0];
    const payloadPart = parts[1];
    const signaturePart = parts[2];

    // Verify signature first (timing-safe), then registered claims.
    if (!timingSafeEqualStrings(sign(`${headerPart}.${payloadPart}`, secret), signaturePart)) {
        return { valid: false, reason: "signature" };
    }

    let claims;
    let header;
    try {
        header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
        claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    } catch {
        return { valid: false, reason: "malformed" };
    }

    // Defense in depth: reject any declared algorithm other than HS256
    // (e.g. "none" or asymmetric downgrade attempts) even though this
    // verifier always computes an HMAC regardless.
    if (!header || header.alg !== "HS256") {
        return { valid: false, reason: "bad_alg" };
    }

    if (typeof claims.exp !== "number") {
        return { valid: false, reason: "missing_exp" };
    }
    if (Math.floor(Date.now() / 1000) >= claims.exp) {
        return { valid: false, reason: "expired" };
    }
    if (
        typeof claims.sub === "undefined" ||
        typeof claims.username !== "string" ||
        claims.role !== "admin"
    ) {
        return { valid: false, reason: "bad_claims" };
    }
    return { valid: true, payload: claims };
}

/**
 * Authenticate an admin by username + password against the admins table.
 * Returns { ok: true, admin } on success, { ok: false, code } on failure.
 * Never returns the password or its hash to callers.
 */
function createAuthService({ query }) {
    async function authenticate(username, password) {
        const result = await query(
            "SELECT id, username, password_hash, active FROM admins WHERE username = $1",
            [username]
        );
        const admin = result.rows[0];
        if (!admin) {
            // Burn equivalent scrypt time so unknown usernames are not
            // distinguishable by response latency (user enumeration defense).
            crypto.scryptSync(password, "decoy", SCRYPT_KEYLEN, SCRYPT_PARAMS);
            return { ok: false, code: "INVALID_CREDENTIALS" };
        }
        if (!verifyPassword(password, admin.password_hash)) {
            return { ok: false, code: "INVALID_CREDENTIALS" };
        }
        if (!admin.active) {
            return { ok: false, code: "ADMIN_INACTIVE" };
        }
        return {
            ok: true,
            admin: { id: admin.id, username: admin.username, role: "admin" },
        };
    }

    return { authenticate, hashPassword, verifyPassword, signToken, verifyToken };
}

module.exports = {
    createAuthService,
    hashPassword,
    verifyPassword,
    signToken,
    verifyToken,
    TOKEN_TTL_SECONDS,
    SCRYPT_PARAMS,
};
