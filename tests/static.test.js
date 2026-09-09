/* Gargi Pest Controls — V1 static-site test suite (no dependencies) */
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

const pages = ["index.html", "services.html", "about.html", "contact.html"];

console.log("== Files exist ==");
for (const f of ["robots.txt", "sitemap.xml", "README.md", "css/style.css", "js/script.js"]) {
    test(f + " exists", () => { if (!exists(f)) throw new Error("missing"); });
}

console.log("== HTML structural checks ==");
for (const page of pages) {
    const html = read(page);

    test(page + ": exactly one <h1>", () => {
        const n = (html.match(/<h1[\s>]/g) || []).length;
        if (n !== 1) throw new Error("found " + n);
    });

    test(page + ": title + meta description", () => {
        if (!/<title>[^<]+<\/title>/.test(html)) throw new Error("no title");
        if (!/<meta name="description"/.test(html)) throw new Error("no meta description");
    });

    test(page + ": nav links to all 4 pages", () => {
        for (const p of pages) {
            if (!html.includes('href="' + p + '"')) throw new Error("missing " + p);
        }
    });

    test(page + ": single html/head/body", () => {
        for (const tag of ["html", "head", "body"]) {
            const open = (html.match(new RegExp("<" + tag + "[\\s>]", "g")) || []).length;
            const close = (html.match(new RegExp("</" + tag + ">", "g")) || []).length;
            if (open !== 1 || close !== 1) throw new Error(tag + " open=" + open + " close=" + close);
        }
    });

    test(page + ": no broken/malformed fragments", () => {
        if (/<\/?\s*(broken|Contact>|\/-grid|only>|svg\/>)/.test(html)) throw new Error("corrupt markup found");
        if (html.includes("</ Contact") || html.includes("</-grid>") || html.includes("</ only>")) throw new Error("corrupt close tag");
        if (html.includes('stroke-line="round"') || html.includes("unsupported-attr")) throw new Error("corrupt attr");
    });

    test(page + ": local hrefs resolve to real files", () => {
        const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
        const srcs = [...html.matchAll(/src="([^"]+)"/g)].map(m => m[1]);
        for (const ref of [...hrefs, ...srcs]) {
            if (/^(https?:|mailto:|tel:|#)/.test(ref)) continue;
            const clean = ref.split("#")[0];
            if (clean && !exists(clean)) throw new Error("unresolved: " + ref);
        }
    });
}

console.log("== Brand palette ==");
test("css has :root brand variables", () => {
    const css = read("css/style.css");
    for (const v of ["--primary: #176B3A", "--dark: #17221C", "--accent: #A8D64E", "--light: #F7F9F5", "--white: #FFFFFF"]) {
        if (!css.includes(v)) throw new Error("missing " + v);
    }
});

test("all pages reference css/style.css", () => {
    for (const page of pages) {
        if (!read(page).includes('href="css/style.css"')) throw new Error(page);
    }
});

test("no off-palette hex colors in CSS", () => {
    const css = read("css/style.css");
    const allowed = new Set(["#176B3A", "#17221C", "#A8D64E", "#F7F9F5", "#FFFFFF", "#12552E", "#B8DF66", "#B3261E"]);
    const hexes = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => m[0].toUpperCase());
    for (const h of hexes) {
        if (!allowed.has(h)) throw new Error("off-palette: " + h);
    }
});

console.log("== Contact page specifics ==");
const contact = read("contact.html");
test("form has id=enquiry-form", () => {
    if (!contact.includes('id="enquiry-form"')) throw new Error("missing");
});
test("form fields present with labels", () => {
    for (const id of ["name", "phone", "email", "service", "message"]) {
        if (!contact.includes('id="' + id + '"')) throw new Error("missing input " + id);
        if (!contact.includes('for="' + id + '"')) throw new Error("missing label " + id);
    }
});
test("success message present and honest (frontend-only)", () => {
    if (!contact.includes('id="form-success"')) throw new Error("missing");
    if (!contact.includes("submitted locally")) throw new Error("must disclose local-only submit");
    if (!contact.includes("will be connected in a future version")) throw new Error("must disclose no online booking yet");
    if (/your booking has been confirmed|was sent successfully to our team/i.test(contact)) throw new Error("dishonest booking claim found");
});
test("placeholder contact info used (no invented data)", () => {
    for (const ph of ["[ADD PHONE NUMBER]", "[ADD WHATSAPP NUMBER]", "[ADD EMAIL]", "[ADD BUSINESS ADDRESS]", "[ADD SERVICE AREA]"]) {
        if (!contact.includes(ph)) throw new Error("missing " + ph);
    }
});

console.log("== V2: booking form (address-first) ==");
test("booking form has address + schedule fields with labels", () => {
    for (const id of ["address", "area", "city", "pincode", "date", "time"]) {
        if (!contact.includes('id="' + id + '"')) throw new Error("missing input " + id);
        if (!contact.includes('for="' + id + '"')) throw new Error("missing label " + id);
    }
});
test("booking form grouped into 4 fieldsets", () => {
    const n = (contact.match(/<fieldset class="form-fieldset">/g) || []).length;
    if (n !== 4) throw new Error("found " + n);
});
test("address-first availability messaging present", () => {
    if (!contact.includes("Enter your complete service address so we can determine service availability")) throw new Error("missing hint");
});
test("pincode field enforces 6 digits", () => {
    if (!contact.includes('pattern="\\d{6}"')) throw new Error("missing pattern");
});
test("date field blocks past dates (min set by JS)", () => {
    const js = read("js/script.js");
    if (!js.includes('input[type="date"]') || !js.includes(".min =")) throw new Error("date min logic missing");
});
test("no fake payment gateway integration", () => {
    const lower = contact.toLowerCase();
    for (const bad of ["razorpay", "stripe", "paypal", "api_key", "apikey", "client_secret"]) {
        if (lower.includes(bad)) throw new Error("found " + bad);
    }
    if (!contact.includes("Payment Options") || !contact.includes("Future functionality")) throw new Error("payment placeholder missing");
});

console.log("== V2: service areas ==");
const areas = contact + read("index.html");
test("four primary service regions present", () => {
    for (const region of ["Mumbai", "Thane", "Navi Mumbai", "Palghar"]) {
        if (!areas.includes(region)) throw new Error("missing " + region);
    }
});
test("editable area placeholders used (no invented coverage)", () => {
    if (!(areas.match(/\[ADD AREA — /g) || []).length) throw new Error("no editable area placeholders");
    if (!areas.includes("[TO BE FINALIZED]")) throw new Error("missing finalization note");
});
test("availability depends on exact address message", () => {
    if (!areas.includes("Service availability depends on the customer's exact address")) throw new Error("missing");
});

console.log("== V2: service details & FAQ ==");
const servicesPage = read("services.html");
test("8 detailed service sections with anchors", () => {
    for (const id of ["general-pest-control", "cockroach-control", "termite-control", "rodent-control", "mosquito-control", "ant-control", "bed-bug-control", "commercial-pest-control"]) {
        if (!servicesPage.includes('id="' + id + '"')) throw new Error("missing section " + id);
    }
});
test("each service section has Book This Service CTA", () => {
    const n = (servicesPage.match(/Book This Service/g) || []).length;
    if (n !== 8) throw new Error("found " + n);
});
test("FAQ accessible accordion markup (buttons + aria-expanded + panels)", () => {
    const faq = contact + read("index.html");
    const buttons = (faq.match(/class="faq-item__q"/g) || []).length;
    if (buttons < 13) throw new Error("expected >= 13 FAQ buttons (10 contact + 3 home), found " + buttons);
    for (const m of faq.matchAll(/<button class="faq-item__q"[^>]*aria-controls="([^"]+)"[^>]*>/g)) {
        if (!faq.includes('id="' + m[1] + '"')) throw new Error("missing panel " + m[1]);
    }
});
test("booking CTA anchors point to contact.html#book on every page", () => {
    for (const page of pages) {
        if (!read(page).includes('href="contact.html#book"')) throw new Error(page + " missing #book CTA");
    }
});

console.log("== JS syntax ==");
test("script.js parses (node --check)", () => {
    execFileSync("node", ["--check", "js/script.js"], { cwd: root });
});

console.log("== CSS brace balance ==");
test("style.css braces balanced", () => {
    const css = read("css/style.css");
    const open = (css.match(/{/g) || []).length;
    const close = (css.match(/}/g) || []).length;
    if (open !== close) throw new Error(open + " vs " + close);
});

console.log("== SEO files ==");
test("robots.txt has Sitemap line", () => {
    if (!/Sitemap:/i.test(read("robots.txt"))) throw new Error("missing");
});
test("sitemap lists all 4 pages", () => {
    const sm = read("sitemap.xml");
    for (const p of ["", "services.html", "about.html", "contact.html"]) {
        if (!sm.includes("https://www.example.com/" + p)) throw new Error("missing " + (p || "/"));
    }
});

console.log("\n" + passed + " passed, " + failed + " failed");
if (failures.length) {
    console.log("FAILURES:\n" + failures.join("\n"));
    process.exit(1);
}
