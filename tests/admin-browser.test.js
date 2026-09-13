/* Gargi Pest Controls — V3-P2 admin browser tests (headless Chrome via CDP, no dependencies).
   Requires the static server on http://localhost:8137 (node tests/server.js).
   The protected API is stubbed (window.fetch injected before page scripts run)
   so no real backend or credentials are needed. */
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 8137;
const DEBUG_PORT = 9334;
const BASE = "http://localhost:" + PORT;
const VIEWPORTS = [320, 375, 768, 1024, 1440];

let passed = 0, failed = 0;
const failures = [];

function test(name, ok, detail) {
    if (ok) { passed++; console.log("  PASS " + name); }
    else {
        failed++;
        failures.push(name + (detail ? " :: " + detail : ""));
        console.log("  FAIL " + name + (detail ? " :: " + detail : ""));
    }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJSON(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let d = "";
            res.on("data", (c) => (d += c));
            res.on("end", () => resolve(JSON.parse(d)));
        }).on("error", reject);
    });
}

/* Injected before every page script: stubs window.fetch with a safe,
   realistic admin API, and persists the active mode across navigations via
   sessionStorage so tests can switch modes between page loads. */
const STUB_SOURCE = `
(function () {
    "use strict";
    var mode = "ok";
    try { mode = sessionStorage.getItem("gpc_test_mode") || "ok"; } catch (e) {}
    // Calls persist across navigations (login redirect) via sessionStorage.
    var calls = [];
    try { calls = JSON.parse(sessionStorage.getItem("gpc_test_calls") || "[]") || []; } catch (e) { calls = []; }
    function record(c) {
        calls.push(c);
        try { sessionStorage.setItem("gpc_test_calls", JSON.stringify(calls.slice(-300))); } catch (e) {}
    }
    var BOOKINGS = [];
    for (var i = 1; i <= 25; i++) {
        BOOKINGS.push({
            id: i,
            name: "Test Customer " + i,
            phone: "98765" + String(10000 + i),
            email: "customer" + i + "@example.com",
            service: "cockroach",
            address: "Flat " + i + ", Test Residency, Test Lane",
            locality: "Test Area",
            city: "Thane",
            pincode: "400607",
            preferred_date: "2030-01-05",
            preferred_time: "morning",
            message: "Test message <script>alert(1)<\\/script> & more",
            status: i % 4 === 0 ? "completed" : i % 3 === 0 ? "confirmed" : i % 5 === 0 ? "cancelled" : "pending",
            created_at: "2026-09-10T10:00:0" + (i % 10) + ".000Z",
            updated_at: "2026-09-10T10:00:0" + (i % 10) + ".000Z",
            // V4-P1: scheduling/notes/assignment + notification trail.
            confirmed_date: i % 3 === 0 ? "2030-01-10" : null,
            confirmed_time: i % 3 === 0 ? "morning" : null,
            admin_notes: i === 2 ? "Call before the visit." : null,
            assigned_to: i % 3 === 0 ? "Technician " + (i % 4 + 1) : null,
            service_started_at: i % 4 === 0 ? "2026-09-11T09:00:00.000Z" : null,
            service_completed_at: i % 4 === 0 ? "2026-09-11T11:30:00.000Z" : null,
            notifications: [
                { id: i * 10 + 1, type: "BOOKING_CREATED", channel: "log", status: "sent", provider: "log", provider_message: "logged", attempts: 1, created_at: "2026-09-10T10:00:00.000Z" },
                { id: i * 10 + 2, type: "BOOKING_CONFIRMED", channel: "log", status: "sent", provider: "log", provider_message: "logged", attempts: 1, created_at: "2026-09-10T12:00:00.000Z" }
            ],
            // V3-P3: booking 1 has a paid payment; others have none yet.
            payment: i === 1 ? {
                id: 100,
                provider: "razorpay",
                provider_order_id: "order_test_1",
                provider_payment_id: "pay_test_1",
                amount_paise: 10000,
                currency: "INR",
                status: "paid",
                created_at: "2026-09-11T08:00:00.000Z",
                updated_at: "2026-09-11T08:00:00.000Z",
                paid_at: "2026-09-11T08:05:00.000Z"
            } : null
        });
    }
    window.__GPC_TEST__ = {
        calls: calls,
        setMode: function (m) { mode = m; try { sessionStorage.setItem("gpc_test_mode", m); } catch (e) {} },
        getMode: function () { return mode; },
        bookings: BOOKINGS
    };
    window.fetch = function (url, opts) {
        opts = opts || {};
        var path = String(url).replace(/^https?:\\/\\/[^/]+/, "");
        record({ path: path, method: opts.method || "GET", headers: opts.headers || {}, body: opts.body || null });
        function respond(status, body) {
            return Promise.resolve({ ok: status >= 200 && status < 300, status: status, json: function () { return Promise.resolve(body); } });
        }
        function fail() { return Promise.reject(new TypeError("Failed to fetch")); }

        if (mode === "network") return fail();

        if (/\\/api\\/auth\\/login$/.test(path)) {
            if (mode === "login401") return respond(401, { success: false, error: { code: "INVALID_CREDENTIALS", message: "Invalid username or password" } });
            if (mode === "login429") return respond(429, { success: false, error: { code: "RATE_LIMITED", message: "Too many login attempts. Try again later." } });
            if (mode === "login500") return respond(500, { success: false, error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
            return respond(200, { success: true, message: "Login successful", token: "test.jwt.token.abcdefghijklmnopqrstuvwxyz1234567890", tokenType: "Bearer", expiresIn: 28800, admin: { id: 1, username: "gargi_admin", role: "admin" } });
        }

        if (/\\/api\\/admin\\/bookings\\/\\d+\\/status$/.test(path)) {
            if (mode === "status400") return respond(400, { success: false, error: { code: "VALIDATION_ERROR", message: "Invalid status update" } });
            if (mode === "status404") return respond(404, { success: false, error: { code: "NOT_FOUND", message: "Booking not found" } });
            var st = JSON.parse(opts.body).status;
            var mid = path.match(/\\/api\\/admin\\/bookings\\/(\\d+)\\/status$/)[1];
            var target = window.__GPC_TEST__.bookings.filter(function (x) { return String(x.id) === mid; })[0];
            if (target) target.status = st;
            return respond(200, { success: true, message: "Booking status updated", booking: { id: Number(mid), status: st } });
        }

        if (/\\/api\\/admin\\/bookings\\/\\d+$/.test(path)) {
            if (mode === "detail404") return respond(404, { success: false, error: { code: "NOT_FOUND", message: "Booking not found" } });
            var did = Number(path.match(/\\/api\\/admin\\/bookings\\/(\\d+)$/)[1]);
            var b = window.__GPC_TEST__.bookings.filter(function (x) { return x.id === did; })[0] || null;
            if (!b) return respond(404, { success: false, error: { code: "NOT_FOUND", message: "Booking not found" } });
            // V4-P1: PATCH /api/admin/bookings/:id updates scheduling/notes/assignment.
            if (opts.method === "PATCH") {
                var patchBody = JSON.parse(opts.body || "{}");
                if (patchBody.confirmedDate) b.confirmed_date = patchBody.confirmedDate;
                if (patchBody.confirmedTime) b.confirmed_time = patchBody.confirmedTime;
                if (patchBody.adminNotes !== undefined) b.admin_notes = patchBody.adminNotes;
                if (patchBody.assignedTo !== undefined) b.assigned_to = patchBody.assignedTo;
                return respond(200, { success: true, message: "Booking details updated", booking: b });
            }
            return respond(200, { success: true, booking: b });
        }

        if (/\\/api\\/admin\\/bookings/.test(path)) {
            if (mode === "empty") return respond(200, { success: true, bookings: [], total: 0, limit: 20, offset: 0 });
            if (mode === "auth401") return respond(401, { success: false, error: { code: "UNAUTHORIZED", message: "Invalid or expired session token" } });
            if (mode === "server500") return respond(500, { success: false, error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
            var q = path.split("?")[1] || "";
            var params = {};
            q.split("&").forEach(function (kv) { if (!kv) return; var p = kv.split("="); params[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || ""); });
            var limit = parseInt(params.limit || "20", 10);
            var offset = parseInt(params.offset || "0", 10);
            var status = params.status || "";
            var filtered = status ? window.__GPC_TEST__.bookings.filter(function (x) { return x.status === status; }) : window.__GPC_TEST__.bookings.slice();
            var page = filtered.slice(offset, offset + limit);
            return respond(200, { success: true, bookings: page, total: filtered.length, limit: limit, offset: offset });
        }

        return respond(404, { success: false, error: { code: "NOT_FOUND", message: "Not found" } });
    };
})();
`;

async function main() {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gpc-admin-chrome-"));
    const proc = spawn(CHROME, [
        "--headless=new",
        "--remote-debugging-port=" + DEBUG_PORT,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--user-data-dir=" + userDataDir,
        "about:blank"
    ], { stdio: "ignore" });

    try {
        let version = null;
        for (let i = 0; i < 60 && !version; i++) {
            try { version = await getJSON("http://127.0.0.1:" + DEBUG_PORT + "/json/version"); }
            catch (e) { await sleep(250); }
        }
        if (!version) throw new Error("Chrome DevTools endpoint never came up");

        const ws = new WebSocket(version.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("ws error")); });

        let msgId = 0;
        const pending = new Map();
        const listeners = [];
        const consoleErrors = [];

        ws.onmessage = (ev) => {
            const msg = JSON.parse(ev.data);
            if (msg.id && pending.has(msg.id)) {
                const { resolve, reject } = pending.get(msg.id);
                pending.delete(msg.id);
                msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
            } else if (msg.method) {
                if (msg.method === "Runtime.exceptionThrown") {
                    consoleErrors.push("page exception: " + JSON.stringify(msg.params.exceptionDetails).slice(0, 180));
                } else if (msg.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(msg.params.type)) {
                    const text = (msg.params.args || []).map((a) => a.value !== undefined ? String(a.value) : (a.description || "")).join(" ");
                    if (!/favicon/i.test(text)) consoleErrors.push("console." + msg.params.type + ": " + text.slice(0, 180));
                }
                listeners.forEach((l) => l(msg));
            }
        };

        function send(method, params = {}, sessionId) {
            return new Promise((resolve, reject) => {
                const id = ++msgId;
                pending.set(id, { resolve, reject });
                ws.send(JSON.stringify(Object.assign({ id, method, params }, sessionId ? { sessionId } : {})));
            });
        }

        const { targetId } = await send("Target.createTarget", { url: "about:blank" });
        const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
        await send("Page.enable", {}, sessionId);
        await send("Runtime.enable", {}, sessionId);
        await send("Page.addScriptToEvaluateOnNewDocument", { source: STUB_SOURCE }, sessionId);

        async function evaluate(expression) {
            const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
            if (r.exceptionDetails) throw new Error("eval failed: " + JSON.stringify(r.exceptionDetails).slice(0, 200));
            return r.result.value;
        }

        async function goto(url) {
            await send("Page.navigate", { url }, sessionId);
            for (let i = 0; i < 60; i++) {
                const ready = await evaluate("document.readyState");
                if (ready === "complete") break;
                await sleep(150);
            }
            await sleep(250);
        }

        async function setViewport(w) {
            await send("Emulation.setDeviceMetricsOverride", {
                width: w, height: 900, deviceScaleFactor: 0, mobile: w < 700
            }, sessionId);
        }

        async function waitFor(expr, timeoutMs) {
            const start = Date.now();
            while (Date.now() - start < timeoutMs) {
                if (await evaluate(expr)) return true;
                await sleep(100);
            }
            return false;
        }

        const setMode = (m) => evaluate("window.__GPC_TEST__.setMode('" + m + "')");
        const clearCalls = () => evaluate("window.__GPC_TEST__.calls.length = 0; sessionStorage.removeItem('gpc_test_calls');");
        const setToken = (t) => evaluate("sessionStorage.setItem('gpc_admin_token', '" + t + "')");
        const clearToken = () => evaluate("sessionStorage.removeItem('gpc_admin_token')");
        const getToken = () => evaluate("sessionStorage.getItem('gpc_admin_token') || ''");
        const calls = () => evaluate("JSON.stringify(window.__GPC_TEST__.calls)").then(JSON.parse);
        const pathname = () => evaluate("window.location.pathname");
        const search = () => evaluate("window.location.search");

        /* ================= ADMIN LOGIN ================= */
        console.log("== Admin login page ==");
        // Navigate first: the stub is only present on documents created
        // after registration (about:blank predates it).
        await goto(BASE + "/admin/login.html");
        await setMode("ok");

        const loginFields = JSON.parse(await evaluate(
            "(function(){var u=document.getElementById('username'),p=document.getElementById('password');" +
            "return JSON.stringify({hasU:!!u,hasP:!!p,type:p?p.type:'',hasForm:!!document.getElementById('admin-login-form')," +
            "labelU:!!document.querySelector('label[for=username]'),labelP:!!document.querySelector('label[for=password]')});})()"
        ));
        test("login: page loads with username + password (type=password) fields and labels",
            loginFields.hasU && loginFields.hasP && loginFields.type === "password" && loginFields.hasForm && loginFields.labelU && loginFields.labelP,
            JSON.stringify(loginFields));

        const emptySubmit = JSON.parse(await evaluate(
            "(function(){var f=document.getElementById('admin-login-form');f.requestSubmit();" +
            "return JSON.stringify({err:document.getElementById('login-error').textContent,shown:!document.getElementById('login-error').hidden});})()"
        ));
        test("login: empty submit shows safe validation error", emptySubmit.shown && /username and password/i.test(emptySubmit.err), JSON.stringify(emptySubmit));

        const FILL = "document.getElementById('username').value='gargi_admin';document.getElementById('password').value='s3cure-password-123';";

        await setMode("login401");
        const bad = JSON.parse(await evaluate(
            "(async function(){var f=document.getElementById('admin-login-form');" + FILL +
            "f.requestSubmit();await new Promise(function(r){setTimeout(r,200);});" +
            "return JSON.stringify({err:document.getElementById('login-error').textContent,shown:!document.getElementById('login-error').hidden});})()"
        ));
        test("login: invalid credentials → safe uniform error", bad.shown && /Invalid username or password/i.test(bad.err), JSON.stringify(bad));

        await setMode("login429");
        const rate = JSON.parse(await evaluate(
            "(async function(){var f=document.getElementById('admin-login-form');" + FILL +
            "f.requestSubmit();await new Promise(function(r){setTimeout(r,200);});" +
            "return JSON.stringify({err:document.getElementById('login-error').textContent});})()"
        ));
        test("login: 429 → safe rate-limit message", /Too many login attempts/i.test(rate.err), JSON.stringify(rate));

        await setMode("network");
        const net = JSON.parse(await evaluate(
            "(async function(){var f=document.getElementById('admin-login-form');" + FILL +
            "f.requestSubmit();await new Promise(function(r){setTimeout(r,200);});" +
            "return JSON.stringify({err:document.getElementById('login-error').textContent});})()"
        ));
        test("login: network failure → safe connect message", /Unable to connect to the server/i.test(net.err), JSON.stringify(net));

        await setMode("ok");
        await clearCalls();
        await evaluate("(function(){var f=document.getElementById('admin-login-form');" + FILL + "f.requestSubmit();})()");
        const redirected = await waitFor("window.location.pathname.indexOf('admin/index.html') !== -1", 5000);
        const tokenAfterLogin = await getToken();
        const loginCalls = await calls();
        const loginReq = loginCalls.filter((c) => /\/api\/auth\/login$/.test(c.path))[0] || {};
        test("login: success posts to /api/auth/login, stores token, redirects to dashboard",
            redirected && tokenAfterLogin !== "" &&
            loginReq.method === "POST" && /\/api\/auth\/login$/.test(loginReq.path) &&
            /username/.test(loginReq.body) && /password/.test(loginReq.body),
            "redirected=" + redirected + " token=" + (tokenAfterLogin !== "") + " req=" + JSON.stringify(loginReq).slice(0, 160));

        /* ================= ADMIN DASHBOARD ================= */
        console.log("== Admin dashboard ==");
        await clearToken();
        await setMode("ok");
        await goto(BASE + "/admin/login.html");
        await goto(BASE + "/admin/index.html");
        test("dashboard: no token → redirected to admin login", /admin\/login\.html$/.test(await pathname()), await pathname());

        await setToken("test.jwt.token.abcdefghijklmnopqrstuvwxyz1234567890");
        await setMode("ok");
        await clearCalls();
        await goto(BASE + "/admin/index.html");

        const listOk = await waitFor("document.querySelectorAll('#bookings-body tr').length > 0", 5000);
        test("dashboard: booking list renders rows from protected API",
            listOk && (await evaluate("document.querySelectorAll('#bookings-body tr').length")) === 20,
            "rows=" + (await evaluate("document.querySelectorAll('#bookings-body tr').length")));

        const authHeaderOk = await evaluate(
            "window.__GPC_TEST__.calls.some(function(c){return /\\/api\\/admin\\/bookings/.test(c.path) && c.headers.Authorization === 'Bearer test.jwt.token.abcdefghijklmnopqrstuvwxyz1234567890';})"
        );
        test("dashboard: Authorization: Bearer header follows V3-P1 contract", authHeaderOk === true);

        const listReq = (await calls()).filter((c) => /limit=20&offset=0/.test(c.path))[0] || {};
        test("dashboard: list request uses limit=20&offset=0 pagination", /limit=20&offset=0/.test(listReq.path), listReq.path);

        const summaryOk = await waitFor("document.querySelector('[data-stat=total]').textContent === '25'", 5000);
        test("dashboard: summary cards show API-backed counts", summaryOk === true,
            "total=" + (await evaluate("document.querySelector('[data-stat=total]').textContent")));

        test("dashboard: status badges carry text labels (not color-only)",
            (await evaluate("document.querySelectorAll('.status-badge').length")) > 0 &&
            /Pending|Confirmed|Completed|Cancelled/.test(await evaluate("document.querySelector('#bookings-body .status-badge').textContent")));

        const pageInfo1 = await evaluate("document.getElementById('page-info').textContent");
        const prevDisabled1 = await evaluate("document.getElementById('prev-btn').disabled");
        const nextDisabled1 = await evaluate("document.getElementById('next-btn').disabled");
        test("dashboard: pagination starts at Page 1 of 2, Previous disabled, Next enabled",
            /Page 1 of 2/.test(pageInfo1) && prevDisabled1 === true && nextDisabled1 === false,
            pageInfo1 + " prev=" + prevDisabled1 + " next=" + nextDisabled1);

        await evaluate("document.getElementById('next-btn').click()");
        const pageInfo2 = await waitFor("document.getElementById('page-info').textContent === 'Page 2 of 2'", 5000);
        const nextDisabled2 = await evaluate("document.getElementById('next-btn').disabled");
        const offsetCall = (await calls()).filter((c) => /offset=20/.test(c.path)).length > 0;
        test("dashboard: Next page requests offset=20, disables Next on last page",
            pageInfo2 && nextDisabled2 === true && offsetCall, "p2=" + pageInfo2 + " next=" + nextDisabled2);

        await evaluate("document.getElementById('status-filter').value='pending';document.getElementById('status-filter').dispatchEvent(new Event('change'))");
        const filterCall = await waitFor("window.__GPC_TEST__.calls.some(function(c){return /status=pending/.test(c.path);})", 5000);
        const filterRows = await evaluate("document.querySelectorAll('#bookings-body tr').length");
        test("dashboard: status filter requests status=pending and resets to page 1",
            filterCall === true && filterRows > 0 && /Page 1 of/.test(await evaluate("document.getElementById('page-info').textContent")),
            "rows=" + filterRows);

        await evaluate("document.getElementById('status-filter').value='';document.getElementById('status-filter').dispatchEvent(new Event('change'))");
        await waitFor("document.getElementById('page-info').textContent === 'Page 1 of 2'", 5000);

        await setMode("empty");
        await evaluate("document.getElementById('refresh-btn').click()");
        const emptyShown = await waitFor("!document.getElementById('empty-state').hidden", 5000);
        test("dashboard: empty state shows 'No bookings found.'",
            emptyShown && /No bookings found/.test(await evaluate("document.getElementById('empty-state').textContent")), "shown=" + emptyShown);

        await setMode("network");
        await evaluate("document.getElementById('refresh-btn').click()");
        const netErr = await waitFor("!document.getElementById('list-error').hidden", 5000);
        test("dashboard: network error shows safe message",
            netErr && /Unable to connect to the server/.test(await evaluate("document.getElementById('list-error').textContent")), "err=" + (await evaluate("document.getElementById('list-error').textContent")));

        await setMode("server500");
        await evaluate("document.getElementById('refresh-btn').click()");
        const srvErr = await waitFor("!document.getElementById('list-error').hidden", 5000);
        test("dashboard: server 500 shows safe generic message",
            srvErr && /Something went wrong/.test(await evaluate("document.getElementById('list-error').textContent")), "err=" + (await evaluate("document.getElementById('list-error').textContent")));

        await setMode("ok");
        await evaluate("document.getElementById('refresh-btn').click()");
        await waitFor("document.querySelectorAll('#bookings-body tr').length === 20", 5000);

        /* 401 → session expired */
        await setMode("auth401");
        await clearCalls();
        await goto(BASE + "/admin/index.html");
        const expired = await waitFor("window.location.pathname.indexOf('admin/login.html') !== -1", 5000);
        test("dashboard: 401 clears token and redirects to login?expired=1",
            expired && /expired=1/.test(await search()) && (await getToken()) === "",
            "path=" + (await pathname()) + " search=" + (await search()) + " token=" + (await getToken()));

        /* session-expired notice on login page */
        test("login: ?expired=1 shows session-expired notice",
            (await evaluate("!document.getElementById('login-expired').hidden")) === true);

        /* ================= DETAILS + STATUS ================= */
        console.log("== Booking details + status ==");
        await setToken("test.jwt.token.abcdefghijklmnopqrstuvwxyz1234567890");
        await setMode("ok");
        await goto(BASE + "/admin/index.html");
        await waitFor("document.querySelectorAll('#bookings-body tr').length > 0", 5000);

        await evaluate("document.querySelector('#bookings-body .admin-btn--small').click()");
        const modalOpen = await waitFor("!document.getElementById('detail-modal').hidden", 5000);
        const detailText = await evaluate("document.getElementById('detail-body').textContent");
        test("details: modal opens and renders all customer fields as text",
            modalOpen && /Booking ID/.test(detailText) && /Test Customer 1/.test(detailText) && /Thane/.test(detailText) && /400607/.test(detailText),
            "open=" + modalOpen);

        const xss = JSON.parse(await evaluate(
            "(function(){var body=document.getElementById('detail-body');" +
            "return JSON.stringify({scriptTags:body.querySelectorAll('script').length," +
            "raw:body.textContent.indexOf('<script>alert(1)')!==-1});})()"
        ));
        test("details: customer message with <script> rendered as inert text (XSS-safe)",
            xss.scriptTags === 0 && xss.raw === true, JSON.stringify(xss));

        const noSecrets = await evaluate(
            "document.getElementById('detail-body').textContent.indexOf('password') === -1 && " +
            "document.getElementById('detail-body').textContent.indexOf('DATABASE_URL') === -1 && " +
            "document.getElementById('detail-body').textContent.indexOf('jwt') === -1 && " +
            "document.getElementById('detail-body').textContent.indexOf('key_secret') === -1 && " +
            "document.getElementById('detail-body').textContent.indexOf('webhook') === -1"
        );
        test("details: no secrets rendered in detail panel", noSecrets === true);

        /* V3-P3: payment visibility */
        const payText = await evaluate("document.getElementById('detail-body').textContent");
        test("details: payment status/amount/provider/ID render (V3-P3)",
            /Payment Status/.test(payText) && /Paid/.test(payText) &&
            /₹ 100\.00/.test(payText) && /INR/.test(payText) &&
            /razorpay/.test(payText) && /pay_test_1/.test(payText),
            payText.slice(0, 220));

        await evaluate("document.getElementById('detail-close').click()");
        await evaluate("document.querySelectorAll('#bookings-body .admin-btn--small')[1].click()");
        await waitFor("!document.getElementById('detail-modal').hidden", 5000);
        const noPay = await evaluate("document.getElementById('detail-body').textContent");
        test("details: booking without payment shows 'No payment yet'",
            /No payment yet/.test(noPay), noPay.slice(0, 160));

        /* V4-P1: lifecycle + notification trail */
        const lifeText = await evaluate("document.getElementById('detail-body').textContent");
        test("details: lifecycle display renders all steps with current highlighted",
            /Lifecycle/.test(lifeText) && /Pending/.test(lifeText) && /In Progress/.test(lifeText) &&
            (await evaluate("document.querySelectorAll('.admin-lifecycle__current').length")) === 1 &&
            /aria-current/.test(await evaluate("document.querySelector('.admin-lifecycle__current').outerHTML")),
            lifeText.slice(0, 220));

        test("details: notification trail renders (V4-P1)",
            /Notifications/.test(lifeText) && /Booking created/.test(lifeText) && /Booking confirmed/.test(lifeText),
            lifeText.slice(0, 220));

        /* V4-P1: schedule & notes form */
        await evaluate(
            "document.getElementById('detail-confirmed-date').value='2030-06-15';" +
            "document.getElementById('detail-confirmed-time').value='afternoon';" +
            "document.getElementById('detail-assigned-to').value='Technician B';" +
            "document.getElementById('detail-admin-notes').value='Call before the visit. Ring twice.';" +
            "document.getElementById('detail-save').click();"
        );
        const saved = await waitFor("document.getElementById('detail-success').textContent.indexOf('details saved') !== -1", 5000);
        const saveCalls = (await calls()).filter((c) => /\/api\/admin\/bookings\/\d+$/.test(c.path) && c.method === "PATCH");
        const savedBody = saveCalls.length ? saveCalls[saveCalls.length - 1].body : "";
        test("schedule & notes: PATCHes /:id with the changed fields only",
            saved && saveCalls.length > 0 && /confirmedDate/.test(savedBody) && /confirmedTime/.test(savedBody) &&
            /assignedTo/.test(savedBody) && /adminNotes/.test(savedBody) && !/"status"/.test(savedBody),
            "calls=" + saveCalls.length + " body=" + savedBody.slice(0, 160));

        const reRendered = await waitFor("document.getElementById('detail-body').textContent.indexOf('Technician B') !== -1", 5000);
        const reRenderedText = await evaluate("document.getElementById('detail-body').textContent");
        test("schedule & notes: saved values render in the refreshed detail",
            reRendered && /2030-06-15/.test(reRenderedText) && /Ring twice/.test(reRenderedText),
            reRenderedText.slice(0, 220));

        /* V4-P1: transition-aware status select */
        test("details: pending booking offers only confirmed/cancelled",
            (await evaluate("Array.prototype.slice.call(document.querySelectorAll('#detail-status-select option')).map(function(o){return o.value;}).join(',')")) === "confirmed,cancelled");

        await evaluate("document.getElementById('detail-close').click()");
        await evaluate("document.querySelectorAll('#bookings-body .admin-btn--small')[2].click()");
        await waitFor("!document.getElementById('detail-modal').hidden", 5000);
        test("details: confirmed booking offers only assigned/cancelled",
            (await evaluate("Array.prototype.slice.call(document.querySelectorAll('#detail-status-select option')).map(function(o){return o.value;}).join(',')")) === "assigned,cancelled");

        await evaluate("document.getElementById('detail-close').click()");
        await evaluate("document.querySelectorAll('#bookings-body .admin-btn--small')[3].click()");
        await waitFor("!document.getElementById('detail-modal').hidden", 5000);
        test("details: completed booking is terminal (no select, safe message)",
            (await evaluate("document.getElementById('detail-status-select')")) === null &&
            /no further status changes/.test(await evaluate("document.getElementById('detail-body').textContent")),
            (await evaluate("document.getElementById('detail-body').textContent")).slice(0, 160));

        await evaluate("document.getElementById('detail-close').click()");
        await evaluate("document.querySelectorAll('#bookings-body .admin-btn--small')[0].click()");
        await waitFor("!document.getElementById('detail-modal').hidden", 5000);

        await evaluate("document.getElementById('detail-status-select').value='confirmed';document.getElementById('detail-status-update').click()");
        const updOk = await waitFor("document.getElementById('detail-success').textContent.indexOf('status updated to Confirmed') !== -1", 5000);
        const updCalls = (await calls()).filter((c) => /\/status$/.test(c.path));
        test("status: valid update PATCHes {status} only and shows honest success",
            updOk && updCalls.length > 0 && /"status":"confirmed"/.test(updCalls[updCalls.length - 1].body) &&
            !/email|whatsapp|notification/i.test(await evaluate("document.getElementById('detail-success').textContent")),
            "calls=" + updCalls.length);

        await setMode("status400");
        await evaluate("document.getElementById('detail-status-update').click()");
        const updErr = await waitFor("!document.getElementById('detail-error').hidden", 5000);
        test("status: backend 400 rejection shown safely",
            updErr && /Something went wrong/.test(await evaluate("document.getElementById('detail-error').textContent")), "err=" + (await evaluate("document.getElementById('detail-error').textContent")));

        await setMode("ok");
        await evaluate("document.getElementById('detail-close').click()");
        await evaluate("document.querySelector('#bookings-body .admin-btn--small').click()");
        await waitFor("!document.getElementById('detail-modal').hidden", 5000);
        await evaluate("document.getElementById('detail-close').click()");
        test("details: modal closes and focus returns to View button",
            (await evaluate("document.getElementById('detail-modal').hidden")) === true &&
            /admin-btn--small/.test(await evaluate("document.activeElement.className")),
            "active=" + (await evaluate("document.activeElement.className")));

        /* ================= LOGOUT ================= */
        console.log("== Logout ==");
        await evaluate("document.getElementById('logout-btn').click()");
        const loggedOut = await waitFor("window.location.pathname.indexOf('admin/login.html') !== -1", 5000);
        test("logout: clears token and returns to admin login",
            loggedOut && (await getToken()) === "", "token=" + (await getToken()));

        /* ================= RESPONSIVE ================= */
        console.log("== Responsive ==");
        await setToken("test.jwt.token.abcdefghijklmnopqrstuvwxyz1234567890");
        await setMode("ok");
        for (const width of VIEWPORTS) {
            await setViewport(width);
            await goto(BASE + "/admin/login.html");
            const dims = JSON.parse(await evaluate(
                "JSON.stringify({doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,win:window.innerWidth})"
            ));
            test("admin login @" + width + "px: no horizontal scroll",
                dims.doc <= dims.win + 1 && dims.body <= dims.win + 1, JSON.stringify(dims));

            await goto(BASE + "/admin/index.html");
            const dd = JSON.parse(await evaluate(
                "JSON.stringify({doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,win:window.innerWidth})"
            ));
            test("admin dashboard @" + width + "px: no horizontal page scroll (table scrolls internally)",
                dd.doc <= dd.win + 1 && dd.body <= dd.win + 1, JSON.stringify(dd));
        }

        await setViewport(375);
        await goto(BASE + "/admin/index.html");
        const mobileStack = JSON.parse(await evaluate(
            "(function(){var t=document.querySelector('.admin-table-wrap');var s=document.querySelector('.admin-summary');" +
            "return JSON.stringify({tableScroll:getComputedStyle(t).overflowX==='auto'," +
            "summaryCols:getComputedStyle(s).gridTemplateColumns.split(' ').length});})()"
        ));
        test("dashboard @375px: table horizontally scrollable + summary stacks to 2 columns",
            mobileStack.tableScroll === true && mobileStack.summaryCols === 2, JSON.stringify(mobileStack));

        console.log("\n== Console errors (favicon noise excluded) ==");
        test("no console errors or page exceptions on any admin page", consoleErrors.length === 0,
            consoleErrors.slice(0, 5).join(" | "));

        ws.close();
    } finally {
        try { proc.kill(); } catch (e) { /* ignore */ }
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }

    console.log("\n" + passed + " passed, " + failed + " failed");
    if (failures.length) {
        console.log("FAILURES:\n" + failures.join("\n"));
        process.exit(1);
    }
}

main().catch((err) => {
    console.error("FATAL: " + err.message);
    process.exit(1);
});