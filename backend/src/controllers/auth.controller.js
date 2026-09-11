/**
 * V3-P1 login controller — POST /api/auth/login.
 *
 * - Zod-validated body: { username, password } (strings, bounded length)
 * - authenticate() against the admins table (scrypt, timing-safe)
 * - issues an HS256 JWT on success (Authorization-style token, no cookies)
 * - uniform 401 for unknown user / wrong password / inactive account
 * - never logs or returns the password or its hash
 */

const { ZodError, z } = require("zod");
const { createAuthService } = require("../services/auth.service");
const { env } = require("../config/env");

const loginSchema = z.object({
    username: z
        .string({ message: "Username is required." })
        .trim()
        .min(3, "Username must be at least 3 characters.")
        .max(80, "Username is too long."),
    password: z
        .string({ message: "Password is required." })
        .min(1, "Password is required.")
        .max(200, "Password is too long."),
});

function createAuthController(
    authService = createAuthService({ query: require("../db/database").query }),
    limiter = loginLimiter
) {
    async function loginHandler(req, res, next) {
        try {
            const { username, password } = loginSchema.parse(req.body);
            const result = await authService.authenticate(username, password);

            if (!result.ok) {
                limiter.recordFailure(req, username);
                // Uniform message — never reveals whether the username exists.
                return res.status(401).json({
                    success: false,
                    error: {
                        code: "INVALID_CREDENTIALS",
                        message: "Invalid username or password",
                    },
                });
            }

            limiter.recordSuccess(req, username);

            const token = authService.signToken(
                {
                    sub: result.admin.id,
                    username: result.admin.username,
                    role: result.admin.role,
                },
                env.jwtSecret
            );

            return res.status(200).json({
                success: true,
                message: "Login successful",
                token,
                tokenType: "Bearer",
                expiresIn: 8 * 60 * 60,
                admin: {
                    id: result.admin.id,
                    username: result.admin.username,
                    role: result.admin.role,
                },
            });
        } catch (err) {
            if (err instanceof ZodError) {
                return res.status(400).json({
                    success: false,
                    error: {
                        code: "VALIDATION_ERROR",
                        message: "Invalid login data",
                        details: err.issues.map((i) => ({
                            field: i.path.join(".") || "form",
                            message: i.message,
                        })),
                    },
                });
            }
            return next(err);
        }
    }

    return { loginHandler };
}

const { loginLimiter } = require("../middleware/rate-limit.middleware");

module.exports = { createAuthController, loginSchema };
