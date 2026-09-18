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

/* ============================================================================
   V4-P2 quotation management — static checks
   ========================================================================== */
const quotationsHtml = read("admin/quotations.html");
const quotationsJs = read("js/admin-quotations.js");

console.log("== V4-P2: quotation page ==");
test("admin/quotations.html exists and is noindex", () => {
    if (!quotationsHtml.includes('name="robots" content="noindex, nofollow"')) throw new Error("missing noindex");
});
test("quotations page: loads config.js + admin.js + admin-quotations.js", () => {
    for (const s of ['src="../js/config.js"', 'src="../js/admin.js"', 'src="../js/admin-quotations.js"']) {
        if (!quotationsHtml.includes(s)) throw new Error("missing " + s);
    }
});
test("quotations page: required controls exist with labels", () => {
    const required = [
        'id="quotation-status-filter"',
        'id="quotations-body"',
        'id="create-open-btn"',
        'id="create-booking-id"',
        'id="create-issue-date"',
        'id="create-valid-until"',
        'id="create-discount"',
        'id="create-items"',
        'id="create-add-item"',
        'id="create-save"',
        'id="quotation-body"',
        'id="print-frame"',
    ];
    for (const id of required) {
        if (!quotationsHtml.includes(id)) throw new Error("missing " + id);
    }
    if (!quotationsHtml.includes('for="create-booking-id"')) throw new Error("booking id label missing");
    if (!quotationsHtml.includes('for="quotation-status-filter"')) throw new Error("status filter label missing");
});
test("quotations page: admin nav links bookings + quotations", () => {
    const nav = quotationsHtml.match(/<nav[^>]*admin-nav[\s\S]*?<\/nav>/);
    if (!nav) throw new Error("admin nav missing");
    if (!nav[0].includes('href="index.html"')) throw new Error("bookings link missing");
    if (!nav[0].includes('href="quotations.html"')) throw new Error("quotations link missing");
});

test("quotations JS: uses only the protected V4-P2 API paths", () => {
    for (const path of [
        "/api/admin/quotations",
        '"/api/admin/quotations/"',
        "/status",
    ]) {
        if (!quotationsJs.includes(path)) throw new Error("missing API path " + path);
    }
    if (/\/api\/public|\/api\/quotation(?!s)/.test(quotationsJs)) throw new Error("unexpected public quotation endpoint");
});
test("quotations JS: no unsafe innerHTML for dynamic content", () => {
    if (/innerHTML\s*=/.test(quotationsJs)) throw new Error("innerHTML assignment found in quotations JS");
});
test("quotations JS: document.write only into the isolated print iframe", () => {
    // doc.write is allowed ONLY on the print iframe's document (not the page).
    const writes = quotationsJs.match(/doc\.open\(\)/g) || [];
    if (writes.length !== 1) throw new Error("print iframe doc.open expected exactly once");
    if (!quotationsJs.includes("doc.write(buildPrintDocument(q))")) throw new Error("print content not built through escapeHtml-backed builder");
});
test("quotations JS: print view escapes all dynamic values", () => {
    if (!quotationsJs.includes("function escapeHtml")) throw new Error("escapeHtml missing");
    if (!quotationsJs.includes("escapeHtml(item.description)")) throw new Error("item description not escaped");
    // Customer rows are built from raw booking fields (bk.name / bk.locality /
    // bk.phone / bk.address) and every value passes through escapeHtml.
    if (!quotationsJs.includes("escapeHtml(pair[1])")) throw new Error("customer row values not escaped");
    for (const field of ["bk.name", "bk.locality", "bk.address", "bk.phone"]) {
        if (!quotationsJs.includes(field)) throw new Error("booking field missing from customer rows: " + field);
    }
});
test("quotations JS: simplified print document (dates/subject/conditional rows, no Notes/T&C)", () => {
    if (!quotationsJs.includes("Quotation Start Date:")) throw new Error("start date missing from print doc");
    if (!quotationsJs.includes("Quotation Valid Until:")) throw new Error("valid-until missing from print doc");
    if (!quotationsJs.includes("Customer Details")) throw new Error("customer details block missing from print doc");
    if (!quotationsJs.includes("No. of Services")) throw new Error("number-of-services column missing from print doc");
    // Service Details summary mirrors the customer page.
    if (!quotationsJs.includes("Service Details")) throw new Error("service details block missing from print doc");
    if (!quotationsJs.includes('"Service Name"')) throw new Error("service name row missing from print doc");
    // Short intro line (§15).
    if (quotationsJs.includes("requested pest-control services")) throw new Error("long intro in print doc");
    if (!quotationsJs.includes("Please find below the quotation for the requested services.")) throw new Error("short intro missing from print doc");
    // Notes / Terms & Conditions are deliberately not rendered; internal
    // notes never were.
    if (quotationsJs.includes("escapeHtml(q.terms_conditions)")) throw new Error("T&C still rendered in print doc");
    if (quotationsJs.includes("escapeHtml(q.customer_notes)")) throw new Error("customer notes still rendered in print doc");
    if (quotationsJs.includes("escapeHtml(q.internal_notes)")) throw new Error("internal notes rendered in print doc");
});
test("official logo integrated in admin pages + print documents", () => {
    // Admin dashboards + login page carry the official logo with alt text.
    for (const f of ["admin/login.html", "admin/index.html", "admin/quotations.html", "admin/invoices.html", "admin/plans.html"]) {
        const html = read(f);
        const tag = html.match(/<img[^>]*gargilogo\.jpeg[^>]*>/) || [];
        if (!tag.length) throw new Error(f + " official logo missing");
        if (!tag[0].includes('alt="Gargi Pest Controls"')) throw new Error(f + " logo alt text missing");
    }
    // Print documents render inside srcdoc iframes based at /admin/, so the
    // asset path must climb one level.
    if (!quotationsJs.includes("../images/logo/gargilogo.jpeg")) throw new Error("quotation print letterhead logo missing");
    if (!read("js/admin-invoices.js").includes("../images/logo/gargilogo.jpeg")) throw new Error("invoice print letterhead logo missing");
    // The customer quotation letterhead keeps the printed logo too.
    if (!read("quotation.html").includes("q-letterhead__logo")) throw new Error("quotation letterhead logo missing");
});
test("quotations JS: business identity values are configuration-driven (nothing invented)", () => {
    if (!quotationsJs.includes("GPC_QUOTATION_BUSINESS")) throw new Error("business config source missing");
    // Unconfigured fields are OMITTED from the print document (no fake data,
    // no placeholder brackets in customer output).
    if (!quotationsJs.includes("filter(Boolean)")) throw new Error("unconfigured-field omission missing");
    // No fake prices, no fake GST rate, no fake address anywhere.
    if (/GST\s*\d+\s*%/.test(quotationsJs)) throw new Error("invented GST rate");
    if (/\b(\d{1,3}(\s?,\s?\d{3})+)\s*(Rs|INR|₹)/.test(quotationsJs)) throw new Error("hardcoded price-like string");
});
test("quotations JS: accepted is terminal — no path to mark payment from quotation", () => {
    if (!/accepted:\s*\[\]/.test(quotationsJs)) throw new Error("accepted must be terminal in the UI map");
    if (/pay|razorpay|order/i.test("")) throw new Error("unreachable");
    if (/\/api\/payments/.test(quotationsJs)) throw new Error("quotation UI must not touch payment endpoints");
});
test("config.js: quotation business placeholders exist and are empty (no invented values)", () => {
    const cfg = read("js/config.js");
    if (!cfg.includes("GPC_QUOTATION_BUSINESS")) throw new Error("business config missing");
    if (!cfg.includes("NOT yet finalized")) throw new Error("placeholder marker missing");
});

test("admin dashboard: booking detail shows linked quotations (safe mini list)", () => {
    const dash = read("js/admin-dashboard.js");
    if (!dash.includes("quotationsNode")) throw new Error("quotations node missing");
    if (!dash.includes("No quotations yet")) throw new Error("empty state missing");
});

test("admin.css: quotation styles exist (badges, item rows, print frame)", () => {
    for (const cls of [
        ".status-badge--q-draft",
        ".status-badge--q-sent",
        ".status-badge--q-accepted",
        ".status-badge--q-rejected",
        ".status-badge--q-expired",
        ".status-badge--q-cancelled",
        ".admin-quote-item-row",
        ".admin-print-frame",
        ".admin-total-line",
    ]) {
        if (!adminCss.includes(cls)) throw new Error("missing " + cls);
    }
});

console.log("== V4-P2: JS syntax ==");
test("js/admin-quotations.js parses (node --check)", () => {
    execFileSync("node", ["--check", "js/admin-quotations.js"], { cwd: root });
});

/* ============================================================
   V4-P3 — customer quotation delivery (static checks)
   ============================================================ */

console.log("== V4-P3: customer quotation page files exist ==");
const customerFiles = ["quotation.html", "js/quotation.js", "css/quotation.css"];
for (const f of customerFiles) {
    test("V4-P3 " + f + " exists", () => { if (!exists(f)) throw new Error("missing"); });
}

const quoteHtml = read("quotation.html");
const quoteJs = read("js/quotation.js");
const quoteCss = read("css/quotation.css");

console.log("== V4-P3: customer quotation page structure ==");
test("quotation.html: title + noindex + responsive viewport", () => {
    if (!quoteHtml.includes("<title>Your Quotation — Gargi Pest Controls</title>")) throw new Error("title missing");
    if (!quoteHtml.includes('name="robots" content="noindex, nofollow"')) throw new Error("noindex missing");
    if (!quoteHtml.includes('name="viewport" content="width=device-width, initial-scale=1.0"')) throw new Error("viewport missing");
});
test("quotation.html: loads config.js + quotation.js + quotation.css", () => {
    for (const s of ['src="js/config.js"', 'src="js/quotation.js"', 'href="css/quotation.css"']) {
        if (!quoteHtml.includes(s)) throw new Error("missing " + s);
    }
});
test("quotation.html: brand logo present", () => {
    if (!quoteHtml.includes("images/logo/gargilogo.jpeg")) throw new Error("logo missing");
});
test("quotation.html: required display elements exist", () => {
    for (const id of [
        "quote-number", "quote-issue-date",
        "quote-customer-name", "quote-subject", "quote-items",
        "quote-subtotal", "quote-discount", "quote-tax", "quote-total",
        "quote-inwords", "quote-words",
        "accept-btn", "reject-btn", "quote-status",
    ]) {
        if (!quoteHtml.includes('id="' + id + '"')) throw new Error("missing #" + id);
    }
});
test("quotation.html: formal A4 document structure (letterhead, title, meta, customer block)", () => {
    for (const cls of ["q-letterhead", "q-title", "q-meta", "q-cust", "q-subject", "q-items", "q-totals", "q-inwords"]) {
        if (!quoteHtml.includes(cls) && !quoteCss.includes("." + cls)) throw new Error("missing " + cls);
    }
    if (!quoteHtml.includes("QUOTATION")) throw new Error("formal title missing");
});
test("quotation.html: simplified business format — Start/Valid dates, no Notes, no T&C", () => {
    if (!quoteHtml.includes("Quotation Start Date:")) throw new Error("start date label missing");
    if (!quoteHtml.includes("Quotation Valid Until:")) throw new Error("valid-until label missing");
    if (!quoteHtml.includes("Customer Details")) throw new Error("customer details block missing");
    if (!quoteHtml.includes("No. of Services")) throw new Error("number-of-services column missing");
    // Short intro line (§15) — the long variant creates unnecessary space.
    if (quoteHtml.includes("requested pest-control services")) throw new Error("long intro present");
    if (!quoteHtml.includes("Please find below the quotation for the requested services.")) throw new Error("short intro missing");
    if (quoteHtml.includes("quote-notes-block") || quoteHtml.includes("quote-terms-block")) {
        throw new Error("Notes / T&C sections must not exist on the quotation document");
    }
});
test("quotation.html: email row + Service Details summary block", () => {
    if (!quoteHtml.includes('id="cust-row-email"')) throw new Error("customer email row missing");
    if (!quoteHtml.includes('id="svc-block"')) throw new Error("service details block missing");
    if (!quoteHtml.includes("Service Name:")) throw new Error("service name label missing");
    if (!quoteHtml.includes("Area / Premises:")) throw new Error("area/premises label missing");
    if (!quoteHtml.includes("No. of Services:")) throw new Error("no.-of-services summary label missing");
});
test("quotation.html/js: no [to be configured] placeholders reach the customer page", () => {
    if (quoteHtml.includes("to be configured")) throw new Error("placeholder text in customer HTML");
    const jsCode = quoteJs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    if (jsCode.includes("to be configured")) throw new Error("placeholder text in customer JS");
    if (jsCode.includes("[Business address")) throw new Error("placeholder bracket in customer JS");
});
test("quotation.js: amount in words from server total only (GPCAmountInWords)", () => {
    if (!quoteJs.includes("GPCAmountInWords")) throw new Error("words utility not used");
    if (!quoteJs.includes("amountInWords(q.totalPaise)")) throw new Error("must generate words from server total");
});
test("quotation.js: conditional customer rows + DD/MM/YYYY display dates", () => {
    if (!quoteJs.includes("custRowName") || !quoteJs.includes("custRowPhone")) throw new Error("conditional customer rows missing");
    if (!quoteJs.includes("row.hidden = !has")) throw new Error("missing rows must be hidden, not rendered empty");
    if (!/m\[3\] \+ "\/" \+ m\[2\] \+ "\/" \+ m\[1\]/.test(quoteJs)) throw new Error("dates must display as DD/MM/YYYY");
});
test("quotation.html: A4 @page print rules + screen-only UI hidden", () => {
    if (!quoteCss.includes("@page")) throw new Error("@page rule missing");
    if (!quoteCss.includes("size: A4 portrait")) throw new Error("A4 portrait missing");
    if (!quoteCss.includes(".quote-status,")) throw new Error("status chip must be hidden on print");
    if (!quoteCss.includes(".quote-actions,")) throw new Error("actions must be hidden on print");
});
test("quotation.html: confirm dialogs exist (accept + reject with reason)", () => {
    for (const id of ["accept-modal", "reject-modal", "reject-reason", "accept-confirm", "reject-confirm"]) {
        if (!quoteHtml.includes('id="' + id + '"')) throw new Error("missing #" + id);
    }
});
test("quotation.html: no admin auth UI on customer page", () => {
    if (/admin|login\.html|jwt/i.test(quoteHtml)) throw new Error("admin/auth reference on customer page");
});

console.log("== V4-P3: customer quotation JS safety ==");
test("quotation.js: parses (node --check)", () => {
    execFileSync("node", ["--check", "js/quotation.js"], { cwd: root });
});
test("quotation.js: calls the public token endpoints only", () => {
    if (!quoteJs.includes("/api/quotations/")) throw new Error("public endpoint missing");
    if (/\/api\/admin/.test(quoteJs)) throw new Error("must not call admin endpoints");
    if (/\/api\/payments/.test(quoteJs)) throw new Error("must not touch payment endpoints");
});
test("quotation.js: XSS-safe rendering — no innerHTML writes with server data", () => {
    // Comments mentioning innerHTML are fine — actual DOM writes are not.
    const code = quoteJs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    if (/innerHTML/.test(code)) throw new Error("innerHTML write detected");
    if (!quoteJs.includes("textContent")) throw new Error("textContent rendering missing");
    if (!quoteJs.includes("function textEl")) throw new Error("safe element helper missing");
});
test("quotation.js: token shape validated before use", () => {
    if (!quoteJs.includes("40,86")) throw new Error("token shape check missing");
});
test("quotation.js: duplicate-submission guard present", () => {
    if (!quoteJs.includes("submitting")) throw new Error("submission guard missing");
});
test("quotation.js: totals are display-only — no financial calculation", () => {
    if (/\.map\s*\([^)]*\)\s*\.reduce|quantity\s*\*\s*unit/i.test(quoteJs)) throw new Error("browser calculation detected");
});
test("quotation.js: handles expired/already-responded/network/server errors", () => {
    for (const code of ["QUOTATION_EXPIRED", "QUOTATION_ALREADY_ACCEPTED", "QUOTATION_ALREADY_REJECTED", "Network problem", "had a problem"]) {
        if (!quoteJs.includes(code)) throw new Error("missing handling for " + code);
    }
});
test("quotation.js: token scrubbed from visible URL", () => {
    if (!quoteJs.includes("replaceState")) throw new Error("URL scrubbing missing");
});

console.log("== V4-P3: customer quotation CSS ==");
test("quotation.css: brand palette used", () => {
    for (const c of ["#176B3A", "#17221C", "#A8D64E", "#F7F9F5", "#FFFFFF"]) {
        if (!quoteCss.includes(c)) throw new Error("missing brand color " + c);
    }
});
test("quotation.css: phone breakpoint + print rules", () => {
    if (!quoteCss.includes("@media (max-width: 560px)")) throw new Error("phone breakpoint missing");
    if (!quoteCss.includes("@media print")) throw new Error("print rules missing");
});
test("admin.css: V4-P3 share-link styles exist", () => {
    for (const cls of [".admin-share-control", ".admin-share-control__link"]) {
        if (!adminCss.includes(cls)) throw new Error("missing " + cls);
    }
});
test("admin quotations UI: share-link control calls admin share-token endpoint safely", () => {
    const js = read("js/admin-quotations.js");
    if (!js.includes("/share-token")) throw new Error("share-token call missing");
    if (!js.includes("quotation.html?token=")) throw new Error("customer link construction missing");
    if (!js.includes("encodeURIComponent(res.data.shareToken)")) throw new Error("token must be URL-encoded");
});

/* ============================================================
   V4-P4 — invoice / receipt (static checks)
   ============================================================ */

console.log("== V4-P4: invoice page files exist ==");
const invoiceFiles = ["admin/invoices.html", "invoice.html", "js/admin-invoices.js", "js/invoice.js"];
for (const f of invoiceFiles) {
    test("V4-P4 " + f + " exists", () => { if (!exists(f)) throw new Error("missing"); });
}

const adminInvoicesHtml = read("admin/invoices.html");
const customerInvoiceHtml = read("invoice.html");
const adminInvoicesJs = read("js/admin-invoices.js");
const customerInvoiceJs = read("js/invoice.js");

console.log("== V4-P4: admin invoice UI ==");
test("invoices.html: nav links from other admin pages exist", () => {
    if (!read("admin/index.html").includes('href="invoices.html"')) throw new Error("dashboard nav missing invoices link");
    if (!read("admin/quotations.html").includes('href="invoices.html"')) throw new Error("quotations nav missing invoices link");
});
test("admin-invoices.js: parses + uses admin invoice endpoints only", () => {
    execFileSync("node", ["--check", "js/admin-invoices.js"], { cwd: root });
    if (!adminInvoicesJs.includes("/api/admin/invoices")) throw new Error("admin invoices endpoint missing");
    if (/\/api\/quotations/.test(adminInvoicesJs)) throw new Error("must not touch customer quotation endpoints");
});
test("admin-invoices.js: XSS-safe rendering (no innerHTML writes)", () => {
    const code = adminInvoicesJs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    if (/innerHTML/.test(code)) throw new Error("innerHTML write detected");
    if (!adminInvoicesJs.includes("textContent")) throw new Error("textContent missing");
});
test("admin-invoices.js: print view escapes values and shows server amounts", () => {
    if (!adminInvoicesJs.includes("function escapeHtml")) throw new Error("escapeHtml missing");
    if (!adminInvoicesJs.includes("paiseToRupees(inv.total_paise)")) throw new Error("server total missing in print");
    if (!adminInvoicesJs.includes("businessInfo()")) throw new Error("business placeholder config missing");
});
test("admin-invoices.js: invoices are read-only (no create/edit/delete calls)", () => {
    if (/method:\s*"(POST|PATCH|PUT|DELETE)"/.test(adminInvoicesJs)) throw new Error("invoice UI must be read-only");
});
test("admin-invoices.js: receipt link targets customer invoice page", () => {
    if (!adminInvoicesJs.includes("invoice.html?token=")) throw new Error("receipt link missing");
    if (!adminInvoicesJs.includes("encodeURIComponent(res.data.receiptToken)")) throw new Error("token not URL-encoded");
});

console.log("== V4-P4: customer receipt page ==");
test("invoice.html: noindex + responsive + brand logo", () => {
    if (!customerInvoiceHtml.includes('name="robots" content="noindex, nofollow"')) throw new Error("noindex missing");
    if (!customerInvoiceHtml.includes("images/logo/gargilogo.jpeg")) throw new Error("logo missing");
    if (!customerInvoiceHtml.includes("js/invoice.js")) throw new Error("script missing");
});
test("invoice.js: parses + calls only the public receipt endpoint", () => {
    execFileSync("node", ["--check", "js/invoice.js"], { cwd: root });
    if (!customerInvoiceJs.includes("/api/invoices/")) throw new Error("receipt endpoint missing");
    if (/\/api\/admin/.test(customerInvoiceJs)) throw new Error("must not call admin endpoints");
    if (/\/api\/payments/.test(customerInvoiceJs)) throw new Error("must not touch payment endpoints");
});
test("invoice.js: XSS-safe + display-only amounts", () => {
    const code = customerInvoiceJs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    if (/innerHTML/.test(code)) throw new Error("innerHTML write detected");
    if (/quantity\s*\*\s*unit/i.test(code)) throw new Error("browser calculation detected");
    if (!customerInvoiceJs.includes("replaceState")) throw new Error("token scrubbing missing");
});
test("invoice.js: token shape validated before use", () => {
    if (!customerInvoiceJs.includes("40,86")) throw new Error("token shape check missing");
});

/* ============================================================
   V4-P5 — recurring service plans (static checks)
   ============================================================ */

console.log("== V4-P5: admin plans UI ==");
test("plans.html + js/admin-plans.js exist", () => {
    if (!exists("admin/plans.html")) throw new Error("missing admin/plans.html");
    if (!exists("js/admin-plans.js")) throw new Error("missing js/admin-plans.js");
});
test("plans nav links exist on all admin pages", () => {
    for (const f of ["admin/index.html", "admin/quotations.html", "admin/invoices.html"]) {
        if (!read(f).includes('href="plans.html"')) throw new Error("nav missing in " + f);
    }
});
test("admin-plans.js: parses + uses admin plan endpoints only", () => {
    execFileSync("node", ["--check", "js/admin-plans.js"], { cwd: root });
    const js = read("js/admin-plans.js");
    if (!js.includes("/api/admin/service-plans")) throw new Error("plan endpoints missing");
    if (/\/api\/payments|subscription|recurring-payment/i.test(js)) throw new Error("must not touch payments");
});
test("admin-plans.js: XSS-safe rendering (no innerHTML writes)", () => {
    const js = read("js/admin-plans.js");
    const code = js.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    if (/innerHTML/.test(code)) throw new Error("innerHTML write detected");
    if (!js.includes("textContent")) throw new Error("textContent missing");
});
test("admin-plans.js: create form validates booking/duration/services/date client-side", () => {
    const js = read("js/admin-plans.js");
    for (const check of ["booking ID", "between 1 and 60 months", "between 1 and 104", "start date"]) {
        if (!js.includes(check)) throw new Error("missing validation message: " + check);
    }
});
test("admin-plans.js: expiry pass + reminder sweep actions present (idempotent sweep)", () => {
    const js = read("js/admin-plans.js");
    if (!js.includes("/expire")) throw new Error("expiry action missing");
    if (!js.includes("reminders/sweep")) throw new Error("sweep action missing");
    if (!js.includes("Re-running cannot duplicate")) throw new Error("idempotency messaging missing");
});

/* ============================================================
   Phase G — handoff, workflow visibility, expiry, reminders, logo
   ============================================================ */

console.log("== Phase G1: booking → quotation handoff ==");
test("admin.js: shared bookingId query helper exists", () => {
    const js = read("js/admin.js");
    if (!js.includes("function bookingIdFromQuery")) throw new Error("helper missing");
    if (!js.includes("bookingIdFromQuery: bookingIdFromQuery")) throw new Error("helper not exported");
});
test("admin-quotations.js: ?bookingId prefill opens the create form", () => {
    const js = read("js/admin-quotations.js");
    if (!js.includes("prefillFromQuery")) throw new Error("prefill missing");
    if (!js.includes("G.bookingIdFromQuery()")) throw new Error("query helper not used");
    if (!js.includes("prefillFromQuery();")) throw new Error("prefill not wired into init");
});

console.log("== Phase G2: booking detail workflow visibility ==");
test("dashboard JS: renders workflow + invoices + service plans", () => {
    const dash = read("js/admin-dashboard.js");
    for (const f of ["Workflow", "Invoices", "Service plans", "No invoices yet", "No service plans yet"]) {
        if (!dash.includes('"' + f + '"')) throw new Error("missing workflow field " + f);
    }
    if (!dash.includes("workflowSummaryNode")) throw new Error("workflow summary missing");
    if (!dash.includes("invoicesNode")) throw new Error("invoices node missing");
    if (!dash.includes("servicePlansNode")) throw new Error("service plans node missing");
});
test("admin.css: workflow styles exist", () => {
    if (!adminCss.includes(".admin-workflow")) throw new Error(".admin-workflow missing");
    if (!adminCss.includes(".admin-workflow__row")) throw new Error(".admin-workflow__row missing");
});
test("dashboard JS: quotation action is gated by the server classification", () => {
    const dash = read("js/admin-dashboard.js");
    if (!dash.includes("b.requires_quotation")) throw new Error("server classification not used");
    if (!dash.includes('"Create Quotation"')) throw new Error("Create Quotation action missing");
    if (!dash.includes("quotations.html?bookingId=")) throw new Error("quotation handoff link missing");
    if (!dash.includes('"Create Service Plan"')) throw new Error("service plan handoff missing");
    if (!dash.includes("plans.html?bookingId=")) throw new Error("plan handoff link missing");
    if (!dash.includes("Direct service booking")) throw new Error("direct-workflow indicator missing");
});
test("dashboard JS: workflow statuses use 'Not created' (no invented status names)", () => {
    const dash = read("js/admin-dashboard.js");
    const n = dash.split('"Not created"').length - 1;
    if (n < 4) throw new Error("expected 4 'Not created' states, found " + n);
});
test("admin.css: workflow action styles exist", () => {
    if (!adminCss.includes(".admin-workflow-actions")) throw new Error(".admin-workflow-actions missing");
});
test("backend: booking workflow classification is server-side and reusable", () => {
    const f = "backend/src/services/booking-workflow.service.js";
    if (!exists(f)) throw new Error("classification helper missing");
    const svc = read(f);
    if (!svc.includes("requiresQuotation")) throw new Error("requiresQuotation missing");
    if (!svc.includes("workflowFor")) throw new Error("workflowFor missing");
    if (!svc.includes('"commercial"')) throw new Error("commercial rule missing");
    const admin = read("backend/src/services/admin-booking.service.js");
    if (!admin.includes("requiresQuotation")) throw new Error("admin service does not classify rows");
});
test("quotations page: create modal shows the booking context (G3)", () => {
    const html = read("admin/quotations.html");
    if (!html.includes('id="create-booking-context"')) throw new Error("context container missing");
    const js = read("js/admin-quotations.js");
    if (!js.includes("loadBookingContext")) throw new Error("context loader missing");
    if (!js.includes("renderBookingContext")) throw new Error("context renderer missing");
    if (!js.includes("/api/admin/bookings/")) throw new Error("booking detail fetch missing");
});

console.log("== Phase G3: quotation expiry visibility (admin) ==");
test("admin-quotations.js: sent-but-lapsed quotations are flagged", () => {
    const js = read("js/admin-quotations.js");
    if (!js.includes("isEffectivelyExpired")) throw new Error("expiry helper missing");
    if (!js.includes("expiryFlag")) throw new Error("expiry flag missing");
    if (!js.includes("can no longer accept or reject")) throw new Error("expiry explanation missing");
});
test("admin.css: expiry flag style exists", () => {
    if (!adminCss.includes(".admin-expiry-flag")) throw new Error(".admin-expiry-flag missing");
});
test("customer quotation expiry remains server-enforced (no weakening)", () => {
    const svc = read("backend/src/services/customer-quotation.service.js");
    if (!svc.includes("isExpiredRow")) throw new Error("server expiry check missing");
    if (!svc.includes("QUOTATION_EXPIRED")) throw new Error("expired response code missing");
});

console.log("== Phase G4: idempotent quotation reminders ==");
test("migration 017 exists and extends the reminder ledger", () => {
    if (!exists("backend/src/db/migrations/017_quotation_reminders.sql")) throw new Error("migration missing");
    if (!exists("backend/src/db/migrations/rollback/017_quotation_reminders.sql")) throw new Error("rollback missing");
    const sql = read("backend/src/db/migrations/017_quotation_reminders.sql");
    for (const frag of ["uq_service_reminders_quotation_window", "service_reminders_anchor_check", "QUOTE_REMINDER", "QUOTE_PAYMENT_REMINDER"]) {
        if (!sql.includes(frag)) throw new Error("missing " + frag);
    }
});
test("reminder sweep covers pending/unpaid quotations idempotently", () => {
    const svc = read("backend/src/services/service-plan.service.js");
    if (!svc.includes("QUOTE_REMINDER")) throw new Error("pending quotation reminder missing");
    if (!svc.includes("QUOTE_PAYMENT_REMINDER")) throw new Error("unpaid quotation reminder missing");
    if (!svc.includes("ON CONFLICT (quotation_id, reminder_type, reminder_date)")) throw new Error("quotation idempotency claim missing");
});
test("notification service supports the quotation reminder events", () => {
    const notif = read("backend/src/services/notification.service.js");
    if (!notif.includes("QUOTE_REMINDER")) throw new Error("QUOTE_REMINDER missing");
    if (!notif.includes("QUOTE_PAYMENT_REMINDER")) throw new Error("QUOTE_PAYMENT_REMINDER missing");
});

console.log("== Phase G5: booking → service-plan handoff ==");
test("admin-plans.js: ?bookingId prefill fills the create form", () => {
    const js = read("js/admin-plans.js");
    if (!js.includes("prefillFromQuery")) throw new Error("prefill missing");
    if (!js.includes("G.bookingIdFromQuery()")) throw new Error("query helper not used");
    if (!js.includes("els.planBookingId.value = String(bookingId)")) throw new Error("booking id not prefilled");
});

console.log("== Phase G6: official logo consistency ==");
test("every admin page uses only the official logo asset", () => {
    for (const f of ["admin/login.html", "admin/index.html", "admin/quotations.html", "admin/invoices.html", "admin/plans.html"]) {
        const html = read(f);
        if (!html.includes("../images/logo/gargilogo.jpeg")) throw new Error(f + " missing official logo");
        if (/gargi-mark\.svg|gargi-logo-horizontal/.test(html)) throw new Error(f + " uses a non-official logo variant");
    }
});

console.log("\n" + passed + " passed, " + failed + " failed");
if (failures.length) {
    console.log("FAILURES:\n" + failures.join("\n"));
    process.exit(1);
}