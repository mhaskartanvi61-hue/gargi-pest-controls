import { describe, it, expect, vi } from "vitest";
import {
    hashPassword,
    verifyPassword,
    signToken,
    verifyToken,
    createAuthService,
    TOKEN_TTL_SECONDS,
} from "../src/services/auth.service.js";
import { buildApp } from "../src/app.js";
import { createLoginLimiter } from "../src/middleware/rate-limit.middleware.js";

const SECRET = "unit-test-secret-not-a-real-secret-0123456789abcdef";

describe("password hashing (scrypt)", () => {
    it("produces a salted hash in the DB-enforced format", () => {
        const hash = hashPassword("correct horse battery staple");
        expect(hash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    });

    it("never reuses a salt — two hashes of the same password differ", () => {
        const a = hashPassword("same-password");
        const b = hashPassword("same-password");
        expect(a).not.toBe(b);
    });

    it("verifies the correct password and rejects wrong ones", () => {
        const hash = hashPassword("correct horse battery staple");
        expect(verifyPassword("correct horse battery staple", hash)).toBe(true);
        expect(verifyPassword("wrong password", hash)).toBe(false);
    });

    it("rejects malformed or empty stored hashes safely", () => {
        expect(verifyPassword("x", "")).toBe(false);
        expect(verifyPassword("x", "plaintext-password")).toBe(false);
        expect(verifyPassword("x", "scrypt$zz$zz")).toBe(false);
        expect(verifyPassword("x", undefined)).toBe(false);
    });
});

describe("JWT sign/verify (HS256)", () => {
    it("round-trips a valid token", () => {
        const token = signToken({ sub: 1, username: "gargi_admin", role: "admin" }, SECRET);
        const result = verifyToken(token, SECRET);
        expect(result.valid).toBe(true);
        expect(result.payload.username).toBe("gargi_admin");
        expect(result.payload.role).toBe("admin");
    });

    it("always sets an expiration in the future", () => {
        const token = signToken({ sub: 1, username: "u", role: "admin" }, SECRET);
        const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
        expect(typeof payload.exp).toBe("number");
        expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
        expect(payload.exp - payload.iat).toBe(TOKEN_TTL_SECONDS);
    });

    it("rejects a token signed with the wrong secret", () => {
        const token = signToken({ sub: 1, username: "u", role: "admin" }, SECRET);
        expect(verifyToken(token, "different-secret").valid).toBe(false);
    });

    it("rejects an expired token", () => {
        const token = signToken({ sub: 1, username: "u", role: "admin" }, SECRET, -1);
        const result = verifyToken(token, SECRET);
        expect(result.valid).toBe(false);
        expect(result.reason).toBe("expired");
    });

    it("rejects a token with no expiration claim", () => {
        const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
        const payload = Buffer.from(JSON.stringify({ sub: 1, username: "u", role: "admin" })).toString("base64url");
        const crypto = require("node:crypto");
        const sig = crypto.createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url");
        const result = verifyToken(`${header}.${payload}.${sig}`, SECRET);
        expect(result.valid).toBe(false);
        expect(result.reason).toBe("missing_exp");
    });

    it("rejects alg=none downgrade attempts", () => {
        const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
        const payload = Buffer.from(JSON.stringify({ sub: 1, username: "u", role: "admin", exp: 9999999999 })).toString("base64url");
        const token = `${header}.${payload}.`;
        expect(verifyToken(token, SECRET).valid).toBe(false);
    });

    it("rejects tampered payloads (signature mismatch)", () => {
        const token = signToken({ sub: 1, username: "u", role: "admin" }, SECRET);
        const [h, , s] = token.split(".");
        const forgedPayload = Buffer.from(
            JSON.stringify({ sub: 999, username: "admin", role: "admin", exp: 9999999999 })
        ).toString("base64url");
        const result = verifyToken(`${h}.${forgedPayload}.${s}`, SECRET);
        expect(result.valid).toBe(false);
    });

    it("rejects garbage and empty tokens", () => {
        for (const bad of ["", "not-a-jwt", "a.b", "a.b.c", ".."]) {
            expect(verifyToken(bad, SECRET).valid).toBe(false);
        }
    });

    it("refuses to sign when the secret is missing/empty", () => {
        expect(() => signToken({ sub: 1, username: "u", role: "admin" }, "")).toThrow();
    });
});

describe("authenticate() against a mock admins table", () => {
    function makeService(rows, { failingQuery } = {}) {
        const query = failingQuery
            ? vi.fn().mockRejectedValue(new Error("db down"))
            : vi.fn().mockResolvedValue({ rows, rowCount: rows.length });
        return { service: createAuthService({ query }), query };
    }

    const adminRow = {
        id: 1,
        username: "gargi_admin",
        password_hash: hashPassword("s3cure-password-123"),
        active: true,
    };

    it("authenticates valid credentials without exposing the hash", async () => {
        const { service } = makeService([adminRow]);
        const result = await service.authenticate("gargi_admin", "s3cure-password-123");
        expect(result.ok).toBe(true);
        expect(result.admin).toEqual({ id: 1, username: "gargi_admin", role: "admin" });
        expect(JSON.stringify(result)).not.toMatch(/password_hash|scrypt\$/);
    });

    it("rejects a wrong password as INVALID_CREDENTIALS", async () => {
        const { service } = makeService([adminRow]);
        const result = await service.authenticate("gargi_admin", "wrong-password");
        expect(result.ok).toBe(false);
        expect(result.code).toBe("INVALID_CREDENTIALS");
    });

    it("rejects an unknown admin with the same INVALID_CREDENTIALS code", async () => {
        const { service } = makeService([]);
        const result = await service.authenticate("ghost_user", "whatever");
        expect(result.ok).toBe(false);
        expect(result.code).toBe("INVALID_CREDENTIALS");
    });

    it("rejects an inactive admin as ADMIN_INACTIVE", async () => {
        const { service } = makeService([{ ...adminRow, active: false }]);
        const result = await service.authenticate("gargi_admin", "s3cure-password-123");
        expect(result.ok).toBe(false);
        expect(result.code).toBe("ADMIN_INACTIVE");
    });

    it("uses parameterized queries only", async () => {
        const { service, query } = makeService([]);
        await service.authenticate("'; DROP TABLE admins; --", "x");
        expect(query.mock.calls[0][0]).not.toMatch(/DROP TABLE/);
        expect(query.mock.calls[0][1]).toEqual(["'; DROP TABLE admins; --"]);
    });
});

describe("login rate limiter", () => {
    it("blocks after the configured number of failures and clears on success", () => {
        const limiter = createLoginLimiter({ maxAttempts: 3, windowMs: 60000 });
        const req = { ip: "10.0.0.1", body: { username: "gargi_admin" }, socket: {} };
        const res = { set: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
        const next = vi.fn();

        // The login controller records each failed attempt, then the
        // middleware is consulted before the next attempt.
        for (let i = 0; i < 3; i++) {
            limiter.middleware(req, res, next);
            limiter.recordFailure(req, "gargi_admin");
        }
        expect(next).toHaveBeenCalledTimes(3);

        // 4th attempt within the window is blocked with 429
        limiter.middleware(req, res, next);
        expect(res.status).toHaveBeenLastCalledWith(429);
        expect(next).toHaveBeenCalledTimes(3);

        // Different IP is unaffected
        const req2 = { ip: "10.0.0.2", body: { username: "gargi_admin" }, socket: {} };
        const next2 = vi.fn();
        limiter.middleware(req2, res, next2);
        expect(next2).toHaveBeenCalledTimes(1);

        // Successful login clears the bucket
        limiter.recordSuccess(req, "gargi_admin");
        const next3 = vi.fn();
        limiter.middleware(req, res, next3);
        expect(next3).toHaveBeenCalledTimes(1);
    });
});

describe("POST /api/auth/login (app-level, mocked auth service)", () => {
    function makeApp(authenticate) {
        return buildApp({
            authService: { authenticate, signToken: (p) => `fake.jwt.${Buffer.from(JSON.stringify(p)).toString("base64url")}` },
        });
    }

    it("returns 401 INVALID_CREDENTIALS for wrong credentials", async () => {
        const request = (await import("supertest")).default;
        const authenticate = vi.fn().mockResolvedValue({ ok: false, code: "INVALID_CREDENTIALS" });
        const res = await request(makeApp(authenticate))
            .post("/api/auth/login")
            .send({ username: "gargi_admin", password: "nope" });
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
        // No credential values, hashes or token material in the response.
        expect(JSON.stringify(res.body)).not.toMatch(/scrypt\$|password_hash|"nope"|token/i);
    });

    it("returns 400 VALIDATION_ERROR for missing/short credentials", async () => {
        const request = (await import("supertest")).default;
        const authenticate = vi.fn();
        const app = makeApp(authenticate);

        const missing = await request(app).post("/api/auth/login").send({});
        expect(missing.status).toBe(400);
        expect(missing.body.error.code).toBe("VALIDATION_ERROR");

        const short = await request(app)
            .post("/api/auth/login")
            .send({ username: "ab", password: "" });
        expect(short.status).toBe(400);

        expect(authenticate).not.toHaveBeenCalled();
    });

    it("issues a Bearer token on success and never returns credentials", async () => {
        const request = (await import("supertest")).default;
        const authenticate = vi
            .fn()
            .mockResolvedValue({ ok: true, admin: { id: 1, username: "gargi_admin", role: "admin" } });
        const res = await request(makeApp(authenticate))
            .post("/api/auth/login")
            .send({ username: "gargi_admin", password: "s3cure-password-123" });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.tokenType).toBe("Bearer");
        expect(typeof res.body.token).toBe("string");
        expect(res.body.admin).toEqual({ id: 1, username: "gargi_admin", role: "admin" });
        expect(JSON.stringify(res.body)).not.toMatch(/"password"|scrypt\$|password_hash/);
    });
});
