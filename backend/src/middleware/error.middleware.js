function resolveStatusCode(err) {
    // express.json / body-parser errors carry `status`; our errors carry
    // `statusCode`. Prefer ours, fall back to body-parser, then 500.
    return err.statusCode || err.status || 500;
}

function resolveErrorCode(statusCode, err) {
    if (typeof err.code === "string" && err.code && !/^\d+$/.test(err.code)) {
        return err.code;
    }
    switch (statusCode) {
        case 400: return "BAD_REQUEST";
        case 404: return "NOT_FOUND";
        case 413: return "PAYLOAD_TOO_LARGE";
        case 503: return "SERVICE_UNAVAILABLE";
        default: return "INTERNAL_ERROR";
    }
}

function notFoundHandler(req, res) {
    return res.status(404).json({
        success: false,
        error: { code: "NOT_FOUND", message: "Endpoint not found" },
    });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
    const isProd = process.env.NODE_ENV === "production";
    const statusCode = resolveStatusCode(err);
    const code = resolveErrorCode(statusCode, err);

    // Log server-side only — never returned to clients.
    if (statusCode >= 500) {
        console.error(`[error] ${req.method} ${req.originalUrl}:`, err.message);
    }

    const message =
        statusCode >= 500
            ? isProd
                ? "Something went wrong. Please try again later."
                : "Internal server error"
            : err.message;

    const body = {
        success: false,
        error: { code, message },
    };

    // Non-production debugging aid: error class name only. Never stack
    // traces, filesystem paths, credentials or SQL.
    if (!isProd && statusCode >= 500 && err.name) {
        body.error.hint = err.name;
    }

    return res.status(statusCode).json(body);
}

module.exports = { notFoundHandler, errorHandler };
