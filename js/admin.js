/* ============================================================================
   Gargi Pest Controls — V3-P2 shared admin helpers (internal UI only).
   Authentication follows the V3-P1 contract: POST /api/auth/login returns a
   Bearer JWT. The token is kept in sessionStorage (cleared when the tab
   closes, never persisted to disk). Passwords are NEVER stored. Tokens are
   NEVER logged, put in URLs, or rendered on screen.
   ========================================================================== */
(function () {
    "use strict";

    var TOKEN_KEY = "gpc_admin_token";
    var LOGIN_URL = "login.html";
    var DASHBOARD_URL = "index.html";

    function apiBaseUrl() {
        return window.GPC_API_BASE_URL || "http://localhost:5000";
    }

    /* ---------- token storage (sessionStorage only) ---------- */

    function getToken() {
        try {
            return window.sessionStorage.getItem(TOKEN_KEY) || "";
        } catch (e) {
            return "";
        }
    }

    function setToken(token) {
        try {
            window.sessionStorage.setItem(TOKEN_KEY, String(token || ""));
        } catch (e) {
            /* storage unavailable — caller decides how to proceed */
        }
    }

    function clearToken() {
        try {
            window.sessionStorage.removeItem(TOKEN_KEY);
        } catch (e) {
            /* ignore */
        }
    }

    function hasToken() {
        return getToken() !== "";
    }

    /* ---------- navigation ---------- */

    function redirectToLogin(expired) {
        clearToken();
        var url = LOGIN_URL + (expired ? "?expired=1" : "");
        window.location.replace(url);
    }

    function redirectToDashboard() {
        window.location.replace(DASHBOARD_URL);
    }

    /* ---------- authenticated API client ---------- */

    /**
     * Safe wrapper for protected admin endpoints.
     * - attaches `Authorization: Bearer <token>` per the V3-P1 contract
     * - 401 → clears auth and redirects to login with a session-expired flag
     * - never assumes the response body is JSON
     * - network failure → safe NETWORK_ERROR (no internals)
     * Resolves with { ok, status, data } where data may be null.
     */
    function adminFetch(path, options) {
        options = options || {};
        var headers = {};
        var k;
        for (k in options.headers || {}) {
            if (Object.prototype.hasOwnProperty.call(options.headers, k)) headers[k] = options.headers[k];
        }
        headers.Accept = "application/json";
        var token = getToken();
        if (token) headers.Authorization = "Bearer " + token;
        if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";

        return window
            .fetch(apiBaseUrl() + path, {
                method: options.method || "GET",
                headers: headers,
                body: options.body,
            })
            .then(function (res) {
                if (res.status === 401) {
                    redirectToLogin(true);
                    var err = new Error("SESSION_EXPIRED");
                    err.code = "SESSION_EXPIRED";
                    err.message = "Your admin session has expired. Please log in again.";
                    throw err;
                }
                return res
                    .json()
                    .then(function (data) {
                        return { ok: res.ok, status: res.status, data: data };
                    })
                    .catch(function () {
                        // Non-JSON (or empty) body — surface the status safely.
                        return { ok: res.ok, status: res.status, data: null };
                    });
            })
            .catch(function (err) {
                if (err && err.code === "SESSION_EXPIRED") throw err;
                var netErr = new Error("NETWORK_ERROR");
                netErr.code = "NETWORK_ERROR";
                netErr.message = "Unable to connect to the server. Please try again.";
                throw netErr;
            });
    }

    function logout() {
        clearToken();
        window.location.replace(LOGIN_URL);
    }

    /** Gate for protected pages: no token → back to login. */
    function requireAuth() {
        if (!hasToken()) redirectToLogin(false);
    }

    /* ---------- safe DOM helpers (textContent only — no innerHTML with
       customer-controlled data, preventing XSS) ---------- */

    function textEl(tag, className, textValue) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (textValue !== undefined && textValue !== null) {
            node.textContent = String(textValue);
        }
        return node;
    }

    /* ---------- display maps (mirrors the public service catalog) ---------- */

    var SERVICE_NAMES = {
        general: "General Pest Control",
        cockroach: "Cockroach Control",
        termite: "Termite Control",
        rodent: "Rodent Control",
        mosquito: "Mosquito Control",
        ant: "Ant Control",
        bedbug: "Bed Bug Control",
        commercial: "Commercial Pest Control",
        other: "Other / Not Sure",
    };

    function serviceName(code) {
        return SERVICE_NAMES[code] || (code ? String(code) : "—");
    }

    var STATUS_LABELS = {
        pending: "Pending",
        confirmed: "Confirmed",
        assigned: "Assigned",
        in_progress: "In Progress",
        completed: "Completed",
        cancelled: "Cancelled",
    };

    function statusLabel(s) {
        return STATUS_LABELS[s] || (s ? String(s) : "—");
    }

    /* V4-P1 booking lifecycle (mirrors the backend transition map). The
       backend remains the authority — this only pre-filters the dashboard
       select so admins see valid next steps. */
    var STATUS_TRANSITIONS = {
        pending: ["confirmed", "cancelled"],
        confirmed: ["assigned", "cancelled"],
        assigned: ["in_progress", "cancelled"],
        in_progress: ["completed"],
        completed: [],
        cancelled: [],
    };

    function allowedNextStatuses(status) {
        var next = STATUS_TRANSITIONS[status];
        return next ? next.slice() : [];
    }

    /* Confirmed-time slots mirror the customer preferred-time slots exactly
       (the historical 'morning' spelling is preserved for compatibility). */
    var TIME_SLOTS = ["morning", "midday", "afternoon", "evening", "flexible"];

    function timeSlotLabel(s) {
        var labels = {
            morning: "Morning",
            midday: "Midday",
            afternoon: "Afternoon",
            evening: "Evening",
            flexible: "Flexible",
        };
        return labels[s] || (s ? String(s) : "—");
    }

    function pad2(n) {
        return (n < 10 ? "0" : "") + n;
    }

    function formatDate(iso) {
        if (!iso) return "—";
        var d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    }

    /**
     * Phase G1/G5: read an optional `?bookingId=<id>` handoff parameter.
     * Returns a positive integer, or null when absent/invalid. This is a
     * convenience prefill only — the backend still validates the booking on
     * the create call, so a forged value can never bypass server checks.
     */
    function bookingIdFromQuery(search) {
        try {
            var params = new URLSearchParams(search === undefined ? window.location.search : search);
            var raw = params.get("bookingId");
            if (!raw) return null;
            var n = Number(raw);
            return Number.isInteger(n) && n > 0 ? n : null;
        } catch (e) {
            return null;
        }
    }

    function formatDateTime(iso) {
        if (!iso) return "—";
        var d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return (
            d.getFullYear() +
            "-" +
            pad2(d.getMonth() + 1) +
            "-" +
            pad2(d.getDate()) +
            " " +
            pad2(d.getHours()) +
            ":" +
            pad2(d.getMinutes())
        );
    }

    window.GPCAdmin = {
        TOKEN_KEY: TOKEN_KEY,
        LOGIN_URL: LOGIN_URL,
        DASHBOARD_URL: DASHBOARD_URL,
        apiBaseUrl: apiBaseUrl,
        getToken: getToken,
        setToken: setToken,
        clearToken: clearToken,
        hasToken: hasToken,
        redirectToLogin: redirectToLogin,
        redirectToDashboard: redirectToDashboard,
        adminFetch: adminFetch,
        logout: logout,
        requireAuth: requireAuth,
        textEl: textEl,
        serviceName: serviceName,
        statusLabel: statusLabel,
        STATUS_TRANSITIONS: STATUS_TRANSITIONS,
        allowedNextStatuses: allowedNextStatuses,
        TIME_SLOTS: TIME_SLOTS,
        timeSlotLabel: timeSlotLabel,
        formatDate: formatDate,
        formatDateTime: formatDateTime,
        bookingIdFromQuery: bookingIdFromQuery,
    };
})();