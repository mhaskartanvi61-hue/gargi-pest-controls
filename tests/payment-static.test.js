/* ============================================================================
   Gargi Pest Controls — V4-P6 payment page static tests (no dependencies).
   Same conventions as tests/admin-static.test.js / tests/static.test.js:
   plain node, read files, structural + safety assertions.
   ============================================================================ */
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
function stripComments(code) {
    return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

const html = read("payment.html");
const js = read("js/payment.js");
const jsCode = stripComments(js);

console.log("== V4-P6: payment page files exist ==");
for (const f of ["payment.html", "js/payment.js"]) {
    test("V4-P6 " + f + " exists", () => { if (!exists(f)) throw new Error("missing"); });
}

console.log("== V4-P6: payment page structure ==");
test("payment.html: title + noindex + responsive viewport", () => {
    if (!html.includes("<title>Secure Payment — Gargi Pest Controls</title>")) throw new Error("title missing");
    if (!html.includes('name="robots" content="noindex, nofollow"')) throw new Error("noindex missing");
    if (!html.includes('name="viewport" content="width=device-width, initial-scale=1.0"')) throw new Error("viewport missing");
});
test("payment.html: loads quotation.css + payment.js (design system reuse)", () => {
    if (!html.includes('href="css/quotation.css"')) throw new Error("quotation.css missing");
    if (!html.includes('src="js/payment.js"')) throw new Error("payment.js missing");
});
test("payment.html: brand logo present (no admin chrome)", () => {
    if (!html.includes("images/logo/gargilogo.jpeg")) throw new Error("logo missing");
    if (/admin|login\.html/i.test(html)) throw new Error("admin/auth reference on customer payment page");
});
test("payment.html: required display elements exist", () => {
    for (const id of [
        "payment-state", "payment-document",
        "payment-quotation-number", "payment-status",
        "payment-service", "payment-area", "payment-count", "payment-valid-until",
        "payment-subtotal", "payment-discount", "payment-tax",
        "payment-total", "payment-currency",
        "pay-now-btn", "payment-completed", "view-receipt-link",
        "payment-note", "payment-error",
    ]) {
        if (!html.includes('id="' + id + '"')) throw new Error("missing #" + id);
    }
});
test("payment.html: no hardcoded Razorpay keys or amounts", () => {
    if (/rzp_(live|test)_/i.test(html)) throw new Error("hardcoded Razorpay key id in HTML");
    if (/key_secret/i.test(html)) throw new Error("secret reference in HTML");
});
test("payment.html: local hrefs resolve to real files", () => {
    const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    for (const ref of refs) {
        if (/^(https?:|mailto:|tel:|#)/.test(ref)) continue;
        const clean = ref.split("#")[0];
        if (clean && !exists(clean)) throw new Error("unresolved: " + ref);
    }
});

console.log("== V4-P6: payment JS safety ==");
test("payment.js: parses (node --check)", () => {
    execFileSync("node", ["--check", "js/payment.js"], { cwd: root });
});
test("payment.js: calls ONLY the public pay-token endpoints", () => {
    for (const ep of ["/api/quotations/pay/", "/api/payments/quotations/orders", "/api/payments/quotations/verify"]) {
        if (!js.includes(ep)) throw new Error("missing endpoint " + ep);
    }
    if (/\/api\/admin/.test(jsCode)) throw new Error("must not call admin endpoints");
});
test("payment.js: body carries ONLY the pay token — no amount fields", () => {
    if (!jsCode.includes("payToken: currentToken")) throw new Error("pay token not sent");
    if (/amountPaise\s*:|amount\s*:\s*\d/.test(jsCode)) throw new Error("client-supplied amount detected");
});
test("payment.js: checkout opened with the SERVER-returned order (key/order/amount/currency)", () => {
    for (const must of ["order.keyId", "order.orderId", "order.amountPaise", "order.currency"]) {
        if (!jsCode.includes(must)) throw new Error("checkout must use " + must);
    }
});
test("payment.js: Razorpay TEST checkout script loaded (no live mode)", () => {
    if (!js.includes("https://checkout.razorpay.com/v1/checkout.js")) throw new Error("checkout.js not loaded");
    if (/rzp_live/i.test(js)) throw new Error("live key reference detected");
    if (/mode\s*:\s*["']live["']/i.test(jsCode)) throw new Error("live mode detected");
});
test("payment.js: XSS-safe rendering — no innerHTML writes", () => {
    if (/innerHTML/.test(jsCode)) throw new Error("innerHTML write detected");
    if (!js.includes("textContent")) throw new Error("textContent rendering missing");
});
test("payment.js: token shape validated before use (40,86)", () => {
    if (!js.includes("40,86")) throw new Error("token shape check missing");
});
test("payment.js: token scrubbed from visible URL", () => {
    if (!js.includes("replaceState")) throw new Error("URL scrubbing missing");
});
test("payment.js: duplicate-submission guard present", () => {
    if (!js.includes("paying")) throw new Error("paying guard missing");
});
test("payment.js: safe user-facing errors — no stack traces or internals", () => {
    for (const must of ["Payment link not found", "Network problem", "had a problem", "PAYMENT_ALREADY_COMPLETED", "QUOTATION_EXPIRED"]) {
        if (!js.includes(must)) throw new Error("missing handling for " + must);
    }
    if (/stack|stackTrace|err\.message\s*\+\s*err/i.test(jsCode)) throw new Error("raw error leak detected");
});
test("payment.js: receipt link uses the existing invoice token endpoint", () => {
    if (!js.includes('invoice.html?token="')) throw new Error("receipt link missing");
    if (!js.includes("receiptToken")) throw new Error("receipt token not used");
});
test("payment.js: paid state hides Pay Now and shows View Receipt", () => {
    // canPay=false must hide the pay action; receipt only via canViewReceipt.
    if (!jsCode.includes("canPay")) throw new Error("canPay state not consulted");
    if (!jsCode.includes("canViewReceipt")) throw new Error("canViewReceipt state not consulted");
});

console.log("== V4-P6: quotation page Pay Now integration ==");
const quoteHtml = read("quotation.html");
const quoteJs = stripComments(read("js/quotation.js"));
test("quotation.html: Pay Now / View Receipt action blocks exist", () => {
    for (const id of ["payment-actions", "pay-now-link", "payment-completed", "view-receipt-link", "success-payment-actions", "success-pay-now-link"]) {
        if (!quoteHtml.includes('id="' + id + '"')) throw new Error("missing #" + id);
    }
});
test("quotation.js: Pay Now links carry the SEPARATE pay token to payment.html", () => {
    if (!quoteJs.includes("payment.html?token=")) throw new Error("pay link missing");
    if (!quoteJs.includes("pay.payToken")) throw new Error("pay token not used from server payload");
});
test("quotation.js: receipt link carries the invoice receipt token", () => {
    if (!quoteJs.includes("invoice.html?token=")) throw new Error("receipt link missing");
    if (!quoteJs.includes("pay.receiptToken")) throw new Error("receipt token not used");
});
test("quotation.js: payment surface driven ONLY by the server payload", () => {
    if (!quoteJs.includes("q.payment") && !quoteJs.includes("res.data.quotation.payment")) {
        throw new Error("payment surface must come from the server payload");
    }
});
test("quotation.js: still parses and still avoids payment API calls", () => {
    execFileSync("node", ["--check", "js/quotation.js"], { cwd: root });
    if (/\/api\/payments/.test(quoteJs)) throw new Error("quotation page must not call payment APIs");
});

console.log("== V4-P6: payment CSS reuse ==");
const css = read("css/quotation.css");
test("quotation.css: quote-link-btn styles the Pay Now / receipt links", () => {
    if (!css.includes(".quote-link-btn")) throw new Error("link-button style missing");
});

console.log("\n" + passed + " passed, " + failed + " failed");
if (failed > 0) {
    console.log("Failures:\n" + failures.map((f) => "  - " + f).join("\n"));
    process.exit(1);
}
