/* Gargi Pest Controls — V1 browser tests (headless Chrome via DevTools Protocol, no dependencies). */
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 8137;
const DEBUG_PORT = 9333;
const BASE = "http://localhost:" + PORT;
const PAGES = ["index.html", "services.html", "about.html", "contact.html"];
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

async function main() {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gpc-chrome-"));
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

        /* ---------- Responsive + console-error checks ---------- */
        for (const width of VIEWPORTS) {
            await setViewport(width);
            for (const page of PAGES) {
                await goto(BASE + "/" + page);

                const dims = await evaluate(
                    "JSON.stringify({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, win: window.innerWidth})"
                );
                const d = JSON.parse(dims);
                test(page + " @" + width + "px: no horizontal scroll",
                    d.doc <= d.win + 1 && d.body <= d.win + 1,
                    "doc=" + d.doc + " body=" + d.body + " win=" + d.win);

                if (width === 375) {
                    const nav = JSON.parse(await evaluate(
                        "(function(){var t=document.querySelector('.nav-toggle'),n=document.querySelector('.site-nav');" +
                        "if(!t||!n)return JSON.stringify({ok:false,reason:'missing elements'});" +
                        "var visible=getComputedStyle(t).display!=='none';" +
                        "t.click();var opened=n.classList.contains('is-open')&&n.offsetParent!==null;" +
                        "t.click();var closed=!n.classList.contains('is-open');" +
                        "return JSON.stringify({visible:visible,opened:opened,closed:closed});})()"
                    ));
                    test(page + " @375px: mobile nav opens and closes",
                        nav.visible && nav.opened && nav.closed,
                        JSON.stringify(nav));
                }

                if (width === 1024 && page === "index.html") {
                    const hidden = await evaluate(
                        "getComputedStyle(document.querySelector('.nav-toggle')).display==='none'"
                    );
                    test("index.html @1024px: hamburger hidden on desktop", hidden === true);
                }

                /* ---------- Contact page checks (call/WhatsApp based) ---------- */
                if (page === "contact.html" && width === 1024) {
                    const hasPhone = await evaluate("document.querySelectorAll('a[href^=\"tel:\"]').length > 0");
                    const hasWa = await evaluate("document.querySelectorAll('a[href^=\"https://wa.me/\"]').length > 0");
                    test("contact page has phone and WhatsApp links", hasPhone && hasWa);

                    const anchors = JSON.parse(await evaluate(
                        "(function(){var ids=['service-areas','faq'];" +
                        "var missing=ids.filter(function(i){return !document.getElementById(i);});" +
                        "return JSON.stringify({missing:missing});})()"
                    ));
                    test("anchors: #service-areas/#faq exist on contact page", anchors.missing.length === 0, JSON.stringify(anchors));
                }

                if (page === "services.html" && width === 1024) {
                    const cta = JSON.parse(await evaluate(
                        "(function(){var details=Array.prototype.slice.call(document.querySelectorAll('.service-detail__cta a'));" +
                        "var allValid=details.length>=18&&details.every(function(a){return a.getAttribute('href')&&(a.getAttribute('href').indexOf('tel:')===0||a.getAttribute('href').indexOf('wa.me')!==-1);});" +
                        "var cards=Array.prototype.slice.call(document.querySelectorAll('.card a[href^=\"#\"]'));" +
                        "var cardTargets=cards.every(function(a){return document.getElementById(a.getAttribute('href').slice(1));});" +
                        "return JSON.stringify({count:details.length,allValid:allValid,cardTargets:cardTargets});})()"
                    ));
                    test("services: all service CTAs have tel or WhatsApp links, card links resolve",
                        cta.count >= 18 && cta.allValid && cta.cardTargets, JSON.stringify(cta));
                }
            }
        }

        console.log("\n== Console errors (favicon noise excluded) ==");
        test("no console errors or page exceptions on any page", consoleErrors.length === 0,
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
