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

                /* ---------- Form + V2 interaction checks (contact, desktop) ---------- */
                if (page === "contact.html" && width === 1024) {
                    const empty = JSON.parse(await evaluate(
                        "(function(){var f=document.getElementById('enquiry-form');f.requestSubmit();" +
                        "return JSON.stringify({invalid:f.querySelectorAll('.form-field.is-invalid').length," +
                        "success:document.getElementById('form-success').classList.contains('is-visible')," +
                        "ariaInvalid:document.getElementById('name').getAttribute('aria-invalid')});})()"
                    ));
                    test("form: empty submit blocked with field errors + aria-invalid",
                        empty.invalid >= 10 && empty.success === false && empty.ariaInvalid === "true", JSON.stringify(empty));

                    const bad = JSON.parse(await evaluate(
                        "(function(){var f=document.getElementById('enquiry-form');" +
                        "document.getElementById('name').value='Test User';" +
                        "document.getElementById('phone').value='abc';" +
                        "document.getElementById('email').value='not-an-email';" +
                        "document.getElementById('pincode').value='12';" +
                        "document.getElementById('date').value='2020-01-01';" +
                        "f.requestSubmit();" +
                        "return JSON.stringify({phoneBad:document.getElementById('phone').closest('.form-field').classList.contains('is-invalid')," +
                        "emailBad:document.getElementById('email').closest('.form-field').classList.contains('is-invalid')," +
                        "pinBad:document.getElementById('pincode').closest('.form-field').classList.contains('is-invalid')," +
                        "dateBad:document.getElementById('date').closest('.form-field').classList.contains('is-invalid')," +
                        "success:document.getElementById('form-success').classList.contains('is-visible')});})()"
                    ));
                    test("form: invalid phone/email/pincode/past-date rejected",
                        bad.phoneBad && bad.emailBad && bad.pinBad && bad.dateBad && bad.success === false, JSON.stringify(bad));

                    const FILL =
                        "var t=new Date();t.setDate(t.getDate()+3);var iso=t.toISOString().slice(0,10);" +
                        "document.getElementById('name').value='Test User';" +
                        "document.getElementById('phone').value='+91 98765 43210';" +
                        "document.getElementById('email').value='test@example.com';" +
                        "document.getElementById('service').value='general';" +
                        "document.getElementById('message').value='Please inspect my kitchen for cockroaches.';" +
                        "document.getElementById('address').value='Flat 4, Green Residency, Near City Mall';" +
                        "document.getElementById('area').value='Green Park';" +
                        "document.getElementById('city').value='Thane';" +
                        "document.getElementById('pincode').value='400607';" +
                        "document.getElementById('date').value=iso;" +
                        "document.getElementById('time').value='morning';";

                    const good = JSON.parse(await evaluate(
                        "(async function(){var f=document.getElementById('enquiry-form');" +
                        "window.fetch=function(u,o){return Promise.resolve({ok:true,status:201,json:function(){return Promise.resolve({success:true,message:'Booking enquiry received. Our team will contact you to confirm the appointment.',booking:{id:42,status:'pending'}});}});};" +
                        FILL +
                        "f.requestSubmit();" +
                        "await new Promise(function(r){setTimeout(r,150);});" +
                        "var s=document.getElementById('form-success');" +
                        "return JSON.stringify({success:s.classList.contains('is-visible')," +
                        "invalid:f.querySelectorAll('.form-field.is-invalid').length," +
                        "reset:document.getElementById('name').value===''," +
                        "text:s.textContent});})()"
                    ));
                    test("form: valid booking submit calls API, shows pending enquiry + resets",
                        good.success && good.invalid === 0 && good.reset &&
                        /enquiry received/i.test(good.text) && /pending/i.test(good.text) &&
                        /#42/.test(good.text) && !/has been confirmed/i.test(good.text),
                        JSON.stringify(good).slice(0, 220));

                    const serverErr = JSON.parse(await evaluate(
                        "(async function(){var f=document.getElementById('enquiry-form');" +
                        "window.fetch=function(u,o){return Promise.resolve({ok:false,status:500,json:function(){return Promise.resolve({success:false,error:{code:'INTERNAL_ERROR',message:'Internal server error'}});}});};" +
                        FILL +
                        "f.requestSubmit();" +
                        "await new Promise(function(r){setTimeout(r,150);});" +
                        "var e=document.getElementById('form-error');var s=document.getElementById('form-success');" +
                        "return JSON.stringify({errorVisible:e.classList.contains('is-visible')," +
                        "honest:e.textContent.indexOf('NOT sent')!==-1," +
                        "successShown:s.classList.contains('is-visible')});})()"
                    ));
                    test("form: server error shows honest failure, no success claim",
                        serverErr.errorVisible && serverErr.honest && serverErr.successShown === false,
                        JSON.stringify(serverErr));

                    const netErr = JSON.parse(await evaluate(
                        "(async function(){var f=document.getElementById('enquiry-form');" +
                        "window.fetch=function(u,o){return Promise.reject(new TypeError('Failed to fetch'));};" +
                        FILL +
                        "f.requestSubmit();" +
                        "await new Promise(function(r){setTimeout(r,150);});" +
                        "var e=document.getElementById('form-error');var s=document.getElementById('form-success');" +
                        "return JSON.stringify({errorVisible:e.classList.contains('is-visible')," +
                        "honest:e.textContent.indexOf('could not be reached')!==-1&&e.textContent.indexOf('NOT sent')!==-1," +
                        "successShown:s.classList.contains('is-visible')});})()"
                    ));
                    test("form: network failure handled honestly, no silent success",
                        netErr.errorVisible && netErr.honest && netErr.successShown === false,
                        JSON.stringify(netErr));

                    const dateMin = JSON.parse(await evaluate(
                        "(function(){var d=document.querySelector('input[type=\"date\"]');" +
                        "var t=new Date();var pad=function(n){return (n<10?'0':'')+n;};" +
                        "var today=t.getFullYear()+'-'+pad(t.getMonth()+1)+'-'+pad(t.getDate());" +
                        "return JSON.stringify({min:d.min,today:today});})()"
                    ));
                    test("form: date input min is set to today", dateMin.min === dateMin.today, JSON.stringify(dateMin));

                    /* ---------- V4-PB: two booking modes ---------- */

                    const modeDefault = JSON.parse(await evaluate(
                        "(function(){var org=document.getElementById('org-fieldset');" +
                        "var res=document.getElementById('mode-residential');" +
                        "var com=document.getElementById('mode-commercial');" +
                        "return JSON.stringify({orgHidden:org.hidden,resChecked:res.checked,comChecked:com.checked});})()"
                    ));
                    test("form: residential mode is the default and org section is hidden",
                        modeDefault.orgHidden && modeDefault.resChecked && !modeDefault.comChecked,
                        JSON.stringify(modeDefault));

                    const modeToggle = JSON.parse(await evaluate(
                        "(function(){document.getElementById('mode-commercial').click();" +
                        "var org=document.getElementById('org-fieldset');" +
                        "var shown=!org.hidden;" +
                        "document.getElementById('mode-residential').click();" +
                        "var hiddenAgain=org.hidden;" +
                        "return JSON.stringify({shown:shown,hiddenAgain:hiddenAgain});})()"
                    ));
                    test("form: selecting commercial shows org section, residential hides it again",
                        modeToggle.shown && modeToggle.hiddenAgain, JSON.stringify(modeToggle));

                    const FILL_COMMERCIAL =
                        "var t=new Date();t.setDate(t.getDate()+3);var iso=t.toISOString().slice(0,10);" +
                        "document.getElementById('mode-commercial').click();" +
                        "document.getElementById('orgType').value='society';" +
                        "document.getElementById('orgName').value='Green Residency CHS';" +
                        "document.getElementById('orgContactName').value='Society Secretary';" +
                        "document.getElementById('name').value='Test User';" +
                        "document.getElementById('phone').value='+91 98765 43210';" +
                        "document.getElementById('email').value='test@example.com';" +
                        "document.getElementById('service').value='general';" +
                        "document.getElementById('message').value='Please inspect our society for cockroaches.';" +
                        "document.getElementById('address').value='Tower B, Green Residency, Near City Mall';" +
                        "document.getElementById('area').value='Green Park';" +
                        "document.getElementById('city').value='Thane';" +
                        "document.getElementById('pincode').value='400607';" +
                        "document.getElementById('date').value=iso;" +
                        "document.getElementById('time').value='morning';";

                    const commercialMissingOrg = JSON.parse(await evaluate(
                        "(function(){var f=document.getElementById('enquiry-form');" +
                        FILL_COMMERCIAL +
                        "document.getElementById('orgName').value='';" +
                        "f.requestSubmit();" +
                        "var inv=f.querySelectorAll('.form-field.is-invalid').length;" +
                        "var err=document.getElementById('orgName-error').textContent;" +
                        "return JSON.stringify({invalid:inv,err:err});})()"
                    ));
                    test("form: commercial booking without org name is blocked with a field error",
                        commercialMissingOrg.invalid >= 1 && /organization/i.test(commercialMissingOrg.err),
                        JSON.stringify(commercialMissingOrg));

                    const commercialOk = JSON.parse(await evaluate(
                        "(async function(){var f=document.getElementById('enquiry-form');" +
                        "window.fetch=function(u,o){window.__lastBody=JSON.parse(o.body);return Promise.resolve({ok:true,status:201,json:function(){return Promise.resolve({success:true,message:'Booking enquiry received.',booking:{id:42,status:'pending'}});}});};" +
                        FILL_COMMERCIAL +
                        "f.requestSubmit();" +
                        "await new Promise(function(r){setTimeout(r,150);});" +
                        "var b=window.__lastBody||{};" +
                        "return JSON.stringify({success:document.getElementById('form-success').classList.contains('is-visible')," +
                        "mode:b.mode,orgType:b.orgType,orgName:b.orgName,orgContact:b.orgContactName," +
                        "noLeak:document.getElementById('form-error').textContent===''&&(" +
                        "b.orgContactName===undefined||b.orgContactName==='Society Secretary')});})()"
                    ));
                    test("form: valid commercial submit sends mode + org fields to the API",
                        commercialOk.success && commercialOk.mode === "commercial" &&
                        commercialOk.orgType === "society" && commercialOk.orgName === "Green Residency CHS" &&
                        commercialOk.orgContact === "Society Secretary",
                        JSON.stringify(commercialOk));

                    const residentialStrips = JSON.parse(await evaluate(
                        "(async function(){var f=document.getElementById('enquiry-form');" +
                        "window.fetch=function(u,o){window.__lastBody=JSON.parse(o.body);return Promise.resolve({ok:true,status:201,json:function(){return Promise.resolve({success:true,message:'ok',booking:{id:7,status:'pending'}});}});};" +
                        FILL_COMMERCIAL +
                        "document.getElementById('mode-residential').click();" +
                        "f.requestSubmit();" +
                        "await new Promise(function(r){setTimeout(r,150);});" +
                        "var b=window.__lastBody||{};" +
                        "return JSON.stringify({success:document.getElementById('form-success').classList.contains('is-visible')," +
                        "mode:b.mode,orgType:b.orgType,orgName:b.orgName,orgContact:b.orgContactName});})()"
                    ));
                    test("form: residential submission never carries organization fields",
                        residentialStrips.success && residentialStrips.mode === "residential" &&
                        residentialStrips.orgType === undefined && residentialStrips.orgName === undefined &&
                        residentialStrips.orgContact === undefined,
                        JSON.stringify(residentialStrips));

                    /* Phase B+: mode-specific property detail */
                    const modeExtras = JSON.parse(await evaluate(
                        "(function(){var row=document.getElementById('property-type-row');" +
                        "document.getElementById('mode-residential').click();" +
                        "var resHidden=row.hidden;" +
                        "document.getElementById('mode-commercial').click();" +
                        "var comHidden=row.hidden;" +
                        "var units=!!document.getElementById('unitsCount');" +
                        "document.getElementById('mode-residential').click();" +
                        "return JSON.stringify({resHidden:resHidden,comHidden:comHidden,units:units});})()"
                    ));
                    test("form: property-type row shows for residential, hides for commercial; units field exists",
                        modeExtras.resHidden === false && modeExtras.comHidden === true && modeExtras.units === true,
                        JSON.stringify(modeExtras));

                    const commercialUnitsPayload = JSON.parse(await evaluate(
                        "(async function(){var f=document.getElementById('enquiry-form');" +
                        "window.fetch=function(u,o){window.__lastBody=JSON.parse(o.body);return Promise.resolve({ok:true,status:201,json:function(){return Promise.resolve({success:true,message:'ok',booking:{id:8,status:'pending'}});}});};" +
                        FILL_COMMERCIAL +
                        "document.getElementById('unitsCount').value='48';" +
                        "f.requestSubmit();" +
                        "await new Promise(function(r){setTimeout(r,150);});" +
                        "var b=window.__lastBody||{};" +
                        "return JSON.stringify({mode:b.mode,units:b.unitsCount,prop:b.propertyType});})()"
                    ));
                    test("form: commercial submit carries units count, never property type",
                        commercialUnitsPayload.mode === "commercial" && Number(commercialUnitsPayload.units) === 48 &&
                        commercialUnitsPayload.prop === undefined,
                        JSON.stringify(commercialUnitsPayload));

                    const residentialPropertyPayload = JSON.parse(await evaluate(
                        "(async function(){var f=document.getElementById('enquiry-form');" +
                        "window.fetch=function(u,o){window.__lastBody=JSON.parse(o.body);return Promise.resolve({ok:true,status:201,json:function(){return Promise.resolve({success:true,message:'ok',booking:{id:10,status:'pending'}});}});};" +
                        FILL_COMMERCIAL +
                        "document.getElementById('mode-residential').click();" +
                        "document.getElementById('propertyType').value='2bhk';" +
                        "f.requestSubmit();" +
                        "await new Promise(function(r){setTimeout(r,150);});" +
                        "var b=window.__lastBody||{};" +
                        "return JSON.stringify({mode:b.mode,prop:b.propertyType,units:b.unitsCount});})()"
                    ));
                    test("form: residential submit carries property type, never units count",
                        residentialPropertyPayload.mode === "residential" &&
                        residentialPropertyPayload.prop === "2bhk" && residentialPropertyPayload.units === undefined,
                        JSON.stringify(residentialPropertyPayload));

                    const faq = JSON.parse(await evaluate(
                        "(function(){var btn=document.querySelector('.faq-item__q');" +
                        "var panel=document.getElementById(btn.getAttribute('aria-controls'));" +
                        "btn.click();var opened=btn.getAttribute('aria-expanded')==='true'&&panel.hidden===false;" +
                        "btn.click();var closed=btn.getAttribute('aria-expanded')==='false'&&panel.hidden===true;" +
                        "var isButton=btn.tagName==='BUTTON';" +
                        "return JSON.stringify({opened:opened,closed:closed,isButton:isButton});})()"
                    ));
                    test("FAQ: accordion toggles via button with aria-expanded",
                        faq.opened && faq.closed && faq.isButton, JSON.stringify(faq));

                    const a11y = JSON.parse(await evaluate(
                        "(function(){var skip=document.querySelector('.skip-link');" +
                        "var target=skip?document.getElementById(skip.getAttribute('href').slice(1)):null;" +
                        "var btn=document.querySelector('.faq-item__q');btn.focus();" +
                        "return JSON.stringify({skipTarget:!!target,faqFocusable:document.activeElement===btn});})()"
                    ));
                    test("accessibility: skip-link target exists, FAQ button keyboard-focusable",
                        a11y.skipTarget && a11y.faqFocusable, JSON.stringify(a11y));

                    const anchors = JSON.parse(await evaluate(
                        "(function(){var ids=['book','service-areas','faq'];" +
                        "var missing=ids.filter(function(i){return !document.getElementById(i);});" +
                        "return JSON.stringify({missing:missing});})()"
                    ));
                    test("anchors: #book/#service-areas/#faq exist on contact page",
                        anchors.missing.length === 0, JSON.stringify(anchors));
                }

                if (page === "services.html" && width === 1024) {
                    const cta = JSON.parse(await evaluate(
                        "(function(){var details=Array.prototype.slice.call(document.querySelectorAll('.service-detail__cta a'));" +
                        "var allBook=details.length===9&&details.every(function(a){return a.getAttribute('href')==='contact.html#book';});" +
                        "var cards=Array.prototype.slice.call(document.querySelectorAll('.card a[href^=\"#\"]'));" +
                        "var cardTargets=cards.every(function(a){return document.getElementById(a.getAttribute('href').slice(1));});" +
                        "return JSON.stringify({count:details.length,allBook:allBook,cardTargets:cardTargets});})()"
                    ));
                    test("services: all 9 Book CTAs point to booking, card links resolve",
                        cta.count === 9 && cta.allBook && cta.cardTargets, JSON.stringify(cta));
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
