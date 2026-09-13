/* Gargi Pest Controls — V3-P2 admin dashboard static test suite (no dependencies) */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = process.cwd();
let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log("  PASS " + name);
    } catch (err) {
        failed++;
        failures.push(name + " :: " + err.message);
        console.log("  FAIL " + name + " :: " + err.message);
    }
}

function read(p) { return fs.readFileSync(path.join(root, p), "utf8"); }
function exists(p) { return fs.existsSync(path.join(root, p)); }

const adminFiles = [
    "admin/login.html",
    "admin/index.html",
    "css/admin.css",
    "js/admin.js",
    "js/admin-login.js",
    "js/admin-dashboard.js",
];

console.log("== V3-P2: admin files exist ==");
for (const f of adminFiles) {
    test(f + " exists", () => { if (!exists(f)) throw new Error("missing"); });
}

console.log("== V3-P2: admin login page ==");
const loginHtml = read("admin/login.html");
test("login page: title + noindex", () => {
    if (!/<title>[^<]+<\/title>/.test(loginHtml)) throw new Error("no title");
    if (!loginHtml.includes('name="robots" content="noindex, nofollow"')) throw new Error("missing noindex");
});
test("login page: username field + label", () => {
    if (!loginHtml.includes('id="username"')) throw new Error("missing username input");
    if (!loginHtml.includes('for="username"')) throw new Error("missing username label");
});
test("login page: password field is type=password + label", () => {
    if (!loginHtml.includes('type="password" id="password"')) throw new Error("password input must use type=password");
    if (!loginHtml.includes('for="password"')) throw new Error("missing password label");
});
test("login page: form exists and posts via JS (no GET/URL credentials)", () => {
    if (!loginHtml.includes('id="admin-login-form"')) throw new Error("missing form");
    if (/<form[^>]*method="get"/i.test(loginHtml)) throw new Error("form must not use GET");
});
test("login page: loads config.js + admin.js + admin-login.js", () => {
    for (const s of ['src="../js/config.js"', 'src="../js/admin.js"', 'src="../js/admin-login.js"']) {
        if (!loginHtml.includes(s)) throw new Error("missing " + s);
    }
});
test("login JS: posts to /api/auth/login with JSON body", () => {
    const js = read("js/admin-login.js");
    if (!js.includes('"/api/auth/login"')) throw new Error("endpoint missing");
    if (!js.includes('JSON.stringify({ username: username, password: password })')) throw new Error("credentials body missing");
    if (!js.includes('method: "POST"')) throw new Error("must POST");
});
test("login JS: safe errors for 401/429/400/5xx/network — no internals", () => {
    const js = read("js/admin-login.js");
    for (const msg of [
        "Invalid username or password.",
        "Too many login attempts. Please try again later.",
        "Unable to connect to the server. Please try again.",
        "Something went wrong. Please try again.",
    ]) {
        if (!js.includes(msg)) throw new Error("missing safe message: " + msg);
    }
    if (/SQL|stack|ECONNREFUSED|\/var\/|C:\\/i.test(js)) throw new Error("internal detail leaked");
});
test("login JS: token stored via GPCAdmin (sessionStorage), never password", () => {
    const js = read("js/admin-login.js");
    if (!js.includes("GPCAdmin.setToken")) throw new Error("token storage missing");
    if (/setItem\([^)]*password/i.test(js)) throw new Error("password must never be stored");
    if (/localStorage/.test(js)) throw new Error("must not use localStorage");
});
test("login JS: no credential logging", () => {
    const js = read("js/admin-login.js");
    if (/console\.(log|debug|info)\([^)]*(password|token)/i.test(js)) throw new Error("may log credentials/token");
});

console.log("== V3-P2: admin dashboard page ==");
const dashHtml = read("admin/index.html");
test("dashboard page: title + noindex", () => {
    if (!/<title>[^<]+<\/title>/.test(dashHtml)) throw new Error("no title");
    if (!dashHtml.includes('name="robots" content="noindex, nofollow"')) throw new Error("missing noindex");
});
test("dashboard page: logout control exists", () => {
    if (!dashHtml.includes('id="logout-btn"')) throw new Error("missing logout");
});
test("dashboard page: status filter offers All + the 6 lifecycle statuses only", () => {
    if (!dashHtml.includes('id="status-filter"')) throw new Error("missing filter");
    for (const v of ["", "pending", "confirmed", "assigned", "in_progress", "completed", "cancelled"]) {
        if (!dashHtml.includes('value="' + v + '"')) throw new Error("missing option " + v);
    }
    if (dashHtml.includes('value="approved"') || dashHtml.includes('value="done"')) throw new Error("invented status");
});
test("dashboard page: pagination controls (Previous / Page X of Y / Next)", () => {
    for (const id of ["prev-btn", "page-info", "next-btn"]) {
        if (!dashHtml.includes('id="' + id + '"')) throw new Error("missing " + id);
    }
});
test("dashboard page: booking table has all required columns", () => {
    for (const col of ["ID", "Customer", "Service", "City / Area", "Preferred Date", "Preferred Time", "Status", "Confirmed Date", "Assigned To", "Created", "Action"]) {
        if (!dashHtml.includes("<th scope=\"col\">" + col + "</th>")) throw new Error("missing column " + col);
    }
});
test("dashboard page: 7 summary stats (total + 6 lifecycle statuses)", () => {
    for (const key of ["total", "pending", "confirmed", "assigned", "in_progress", "completed", "cancelled"]) {
        if (!dashHtml.includes('data-stat="' + key + '"')) throw new Error("missing stat " + key);
    }
});
test("dashboard page: detail modal with status control", () => {
    if (!dashHtml.includes('id="detail-modal"')) throw new Error("missing modal");
    if (!dashHtml.includes("aria-modal=\"true\"")) throw new Error("modal must be aria-modal");
    if (!dashHtml.includes('id="detail-close"')) throw new Error("missing close");
});
test("dashboard page: loads config.js + admin.js + admin-dashboard.js", () => {
    for (const s of ['src="../js/config.js"', 'src="../js/admin.js"', 'src="../js/admin-dashboard.js"']) {
        if (!dashHtml.includes(s)) throw new Error("missing " + s);
    }
});

console.log("== V3-P2: auth storage & API client (js/admin.js) ==");
const adminJs = read("js/admin.js");
test("admin.js: token in sessionStorage only (never localStorage)", () => {
    if (!adminJs.includes("sessionStorage")) throw new Error("sessionStorage missing");
    if (adminJs.includes("localStorage")) throw new Error("localStorage must not be used");
    if (!adminJs.includes('"gpc_admin_token"')) throw new Error("token key missing");
});
test("admin.js: adminFetch attaches Authorization: Bearer per V3-P1 contract", () => {
    if (!adminJs.includes('headers.Authorization = "Bearer " + token')) throw new Error("bearer header missing");
    if (!adminJs.includes('"application/json"')) throw new Error("accept header missing");
});
test("admin.js: 401 clears auth and redirects to login with expired flag", () => {
    if (!adminJs.includes("res.status === 401")) throw new Error("401 handling missing");
    if (!adminJs.includes("redirectToLogin(true)")) throw new Error("expired redirect missing");
    if (!adminJs.includes("Your admin session has expired. Please log in again.")) throw new Error("safe expired message missing");
});
test("admin.js: network failure maps to safe message", () => {
    if (!adminJs.includes("Unable to connect to the server. Please try again.")) throw new Error("safe network message missing");
});
test("admin.js: logout clears token and returns to login", () => {
    if (!adminJs.includes("function logout()")) throw new Error("logout missing");
    if (!adminJs.includes("clearToken()")) throw new Error("logout must clear token");
});
test("admin.js: no token/password ever logged or put in URLs", () => {
    if (/console\.(log|debug|info)\([^)]*(token|password)/i.test(adminJs)) throw new Error("may log token/password");
    if (/location(\.href)?\s*=\s*[^;]*token/i.test(adminJs)) throw new Error("token may leak into URL");
});

console.log("== V3-P2: dashboard logic (js/admin-dashboard.js) ==");
const dashJs = read("js/admin-dashboard.js");
test("dashboard JS: uses the protected endpoints only", () => {
    for (const ep of ['"/api/admin/bookings?"', '"/api/admin/bookings/" + encodeURIComponent(id)', '"/status"']) {
        if (!dashJs.includes(ep)) throw new Error("missing endpoint usage " + ep);
    }
});
test("dashboard JS: page size is bounded (never > 100)", () => {
    if (!/PAGE_SIZE = 20/.test(dashJs)) throw new Error("PAGE_SIZE must be 20");
    if (/limit=\d{3,}/.test(dashJs)) throw new Error("limit > 100 requested");
});
test("dashboard JS: only the 6 backend lifecycle statuses are allowed", () => {
    if (!dashJs.includes('["pending", "confirmed", "assigned", "in_progress", "completed", "cancelled"]')) throw new Error("allowed statuses list missing");
});
test("admin.js: V4-P1 transition map mirrors the backend lifecycle", () => {
    const adminJs = read("js/admin.js");
    if (!adminJs.includes("STATUS_TRANSITIONS")) throw new Error("transition map missing");
    if (!adminJs.includes('pending: ["confirmed", "cancelled"]')) throw new Error("pending transitions wrong");
    if (!adminJs.includes('confirmed: ["assigned", "cancelled"]')) throw new Error("confirmed transitions wrong");
    if (!adminJs.includes('assigned: ["in_progress", "cancelled"]')) throw new Error("assigned transitions wrong");
    if (!adminJs.includes('in_progress: ["completed"]')) throw new Error("in_progress transitions wrong");
    if (!adminJs.includes('completed: []')) throw new Error("completed must be terminal");
    if (!adminJs.includes('cancelled: []')) throw new Error("cancelled must be terminal");
});
test("admin.js: status labels cover all 6 lifecycle statuses", () => {
    const adminJs = read("js/admin.js");
    for (const s of ["pending", "confirmed", "assigned", "in_progress", "completed", "cancelled"]) {
        if (!adminJs.includes(s + ":")) throw new Error("missing label " + s);
    }
});
test("dashboard JS: XSS-safe — no innerHTML with customer data", () => {
    if (/innerHTML\s*=/.test(dashJs)) throw new Error("innerHTML assignment found");
    if (!dashJs.includes(".textContent")) throw new Error("textContent rendering missing");
});
test("dashboard JS: honest loading/empty/error states", () => {
    // Loading/errors are JS-managed; empty-state text lives in the page markup.
    for (const msg of ["Loading bookings…", "Unable to connect to the server. Please try again.", "Something went wrong. Please try again.", "Your admin session has expired. Please log in again."]) {
        if (!dashJs.includes(msg)) throw new Error("missing state message: " + msg);
    }
    if (!dashHtml.includes("No bookings found.")) throw new Error("missing empty-state message");
});
test("dashboard JS: status update sends only { status } and refreshes after success", () => {
    if (!dashJs.includes('JSON.stringify({ status: status })')) throw new Error("must send only status");
    if (!dashJs.includes("Booking #\" + id + \" status updated to")) throw new Error("success message missing");
    if (!dashJs.includes("loadBookings();\n                loadSummary();")) throw new Error("must refresh after update");
});
test("dashboard JS: status select is transition-aware (only valid next steps)", () => {
    if (!dashJs.includes("G.allowedNextStatuses(b.status)")) throw new Error("must pre-filter by allowed transitions");
    if (!dashJs.includes("no further status changes")) throw new Error("terminal-state message missing");
});
test("dashboard JS: renders the lifecycle display with current step highlighted", () => {
    if (!dashJs.includes('"Lifecycle"')) throw new Error("lifecycle row missing");
    if (!dashJs.includes("admin-lifecycle__current")) throw new Error("current-step highlight missing");
    if (!dashJs.includes('aria-current')) throw new Error("aria-current missing");
});
test("dashboard JS: schedule & notes form PATCHes /:id with changed fields only", () => {
    if (!dashJs.includes('"Schedule & Notes"')) throw new Error("form heading missing");
    if (!dashJs.includes("detail-confirmed-date")) throw new Error("confirmed date input missing");
    if (!dashJs.includes("detail-confirmed-time")) throw new Error("confirmed time select missing");
    if (!dashJs.includes("detail-assigned-to")) throw new Error("assigned-to input missing");
    if (!dashJs.includes("detail-admin-notes")) throw new Error("notes input missing");
    if (!dashJs.includes("Save Details")) throw new Error("save button missing");
    if (!dashJs.includes('method: "PATCH"')) throw new Error("must PATCH");
});
test("dashboard JS: renders the notification trail (V4-P1)", () => {
    if (!dashJs.includes('"Notifications"')) throw new Error("notifications row missing");
    if (!dashJs.includes("No notifications yet")) throw new Error("empty notifications state missing");
    if (!dashJs.includes("BOOKING_ASSIGNED")) throw new Error("assigned notification label missing");
    if (!dashJs.includes("BOOKING_IN_PROGRESS")) throw new Error("in-progress notification label missing");
});
test("dashboard JS: no notification claims (email/WhatsApp)", () => {
    if (/email.*(sent|notified)|whatsapp.*(sent|notified)|notification.*sent/i.test(dashJs)) throw new Error("false notification claim");
});
test("dashboard JS: pagination preserves filter and bounds pages", () => {
    if (!dashJs.includes("state.status")) throw new Error("filter not part of state");
    if (!dashJs.includes("state.page >= state.totalPages - 1")) throw new Error("next bound missing");
    if (!dashJs.includes("state.page > 0")) throw new Error("prev bound missing");
});
test("dashboard JS: details render every required admin-only field", () => {
    for (const f of ["Booking ID", "Customer name", "Phone", "Email", "Service", "Full service address", "Locality", "City", "Pincode", "Preferred date", "Preferred time", "Customer message", "Current status", "Lifecycle", "Confirmed date", "Confirmed time", "Assigned to", "Admin notes", "Service started", "Service completed", "Created", "Updated"]) {
        if (!dashJs.includes('"' + f + '"')) throw new Error("missing detail field " + f);
    }
});
test("dashboard JS: list table renders confirmed date + assignment (V4-P1)", () => {
    if (!dashJs.includes("G.formatDate(b.confirmed_date)")) throw new Error("confirmed date cell missing");
    if (!dashJs.includes("b.assigned_to || \"—\"")) throw new Error("assigned cell missing");
});
test("dashboard JS: modal closes on Escape/backdrop/close with focus restore", () => {
    if (!dashJs.includes('ev.key === "Escape"')) throw new Error("escape close missing");
    if (!dashJs.includes("admin-modal__backdrop")) throw new Error("backdrop close missing");
    if (!dashJs.includes("els.lastFocused.focus()")) throw new Error("focus restore missing");
});

console.log("== V3-P3: payment visibility in admin dashboard ==");
test("dashboard JS: renders payment fields (V3-P3)", () => {
    for (const f of ["Payment Status", "Amount", "Currency", "Provider", "Provider Payment ID", "Payment Date", "No payment yet"]) {
        if (!dashJs.includes('"' + f + '"')) throw new Error("missing payment field " + f);
    }
});
test("dashboard JS: payment status labels cover all 6 states (text, not color-only)", () => {
    for (const s of ["pending", "authorized", "paid", "failed", "cancelled", "refunded"]) {
        if (!dashJs.includes(s + ":")) throw new Error("missing payment state " + s);
    }
});
test("dashboard JS: amount formatted from server-side paise only", () => {
    if (!dashJs.includes("formatPaise")) throw new Error("missing formatPaise");
    if (!dashJs.includes("amount_paise")) throw new Error("must read server-side amount_paise");
    if (/amountPaise\s*[:=]\s*\d/.test(dashJs)) throw new Error("client must never set the amount");
});
test("admin files: no payment secrets or key placeholders", () => {
    const hay = adminFiles.map(read).join("\n");
    for (const bad of ["RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET", "rzp_live_", "rzp_test_"]) {
        if (hay.includes(bad)) throw new Error("found " + bad);
    }
    if (/key_secret\s*[:=]\s*["'][^"']+["']/i.test(hay)) throw new Error("key secret literal found");
});

console.log("== V3-P2: security scan (no secrets in admin files) ==");
test("no hardcoded credentials / secrets / connection strings anywhere in admin files", () => {
    const hay = adminFiles.map(read).join("\n");
    const patterns = [
        /JWT_SECRET\s*=\s*["'][^"']+["']/,
        /DATABASE_URL\s*=\s*["'][^"']+["']/,
        /postgres:\/\/[^\s"']+/,
        /password\s*[:=]\s*["'][^"']{3,}["']/i,
        /admin.*password\s*[:=]\s*["']/i,
        /scrypt\$[0-9a-f]/,
        /Bearer\s+[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/,
    ];
    for (const p of patterns) {
        if (p.test(hay)) throw new Error("suspicious pattern: " + p);
    }
});
test("public pages contain no admin links or admin UI references", () => {
    for (const page of ["index.html", "services.html", "about.html", "contact.html"]) {
        const html = read(page);
        if (/href=["'][^"']*admin\//i.test(html)) throw new Error(page + " links to admin/");
        if (html.includes("Admin Login") || html.includes("admin-login")) throw new Error(page + " mentions admin login");
    }
});
test("admin pages do not embed the public site nav (separate internal UI)", () => {
    for (const page of ["admin/login.html", "admin/index.html"]) {
        const html = read(page);
        if (html.includes("site-nav") || html.includes("nav-toggle")) throw new Error(page + " reuses public nav");
        if (html.includes('href="../index.html"') || html.includes('href="index.html"')) {
            // dashboard brand link to its own index.html is fine; public pages are not.
        }
        if (html.includes("contact.html#book")) throw new Error(page + " exposes public booking CTA");
    }
});

console.log("== V3-P2: admin CSS ==");
const adminCss = read("css/admin.css");
test("admin.css: brand palette only (approved hexes)", () => {
    const allowed = new Set(["#176B3A", "#17221C", "#A8D64E", "#F7F9F5", "#FFFFFF", "#12552E", "#B8DF66", "#B3261E", "#8C1F18", "#3D5A0E"]);
    const hexes = [...adminCss.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toUpperCase());
    for (const h of hexes) {
        if (!allowed.has(h)) throw new Error("off-palette: " + h);
    }
});
test("admin.css: braces balanced", () => {
    const open = (adminCss.match(/{/g) || []).length;
    const close = (adminCss.match(/}/g) || []).length;
    if (open !== close) throw new Error(open + " vs " + close);
});
test("admin.css: responsive breakpoints + focus-visible + reduced motion", () => {
    if (!adminCss.includes("@media (max-width: 640px)")) throw new Error("mobile breakpoint missing");
    if (!adminCss.includes(":focus-visible")) throw new Error("focus-visible missing");
    if (!adminCss.includes("prefers-reduced-motion")) throw new Error("reduced motion missing");
    if (!adminCss.includes("overflow-x: auto")) throw new Error("table horizontal scroll missing");
});
test("admin.css: status badges carry text labels (not color-only) — all 6 + unknown", () => {
    for (const s of ["pending", "confirmed", "assigned", "in_progress", "completed", "cancelled", "unknown"]) {
        if (!adminCss.includes(".status-badge--" + s)) throw new Error("missing badge " + s);
    }
});
test("admin.css: lifecycle + schedule & notes styles exist", () => {
    if (!adminCss.includes(".admin-lifecycle")) throw new Error("lifecycle styles missing");
    if (!adminCss.includes(".admin-lifecycle__current")) throw new Error("current step style missing");
    if (!adminCss.includes(".admin-detail-form")) throw new Error("schedule & notes styles missing");
    if (!adminCss.includes(".admin-notifications")) throw new Error("notifications styles missing");
});

console.log("== V3-P2: JS syntax ==");
for (const f of ["js/admin.js", "js/admin-login.js", "js/admin-dashboard.js"]) {
    test(f + " parses (node --check)", () => {
        execFileSync("node", ["--check", f], { cwd: root });
    });
}

console.log("\n" + passed + " passed, " + failed + " failed");
if (failures.length) {
    console.log("FAILURES:\n" + failures.join("\n"));
    process.exit(1);
}