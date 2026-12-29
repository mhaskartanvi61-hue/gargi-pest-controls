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
    const allowed = new Set(["#176B3A", "#17221C", "#A8D64E", "#F7F9F5", "#FFFFFF", "#12552E", "#B8DF66", "#B3261E", "#25D366", "#FFF"]);
    const hexes = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => m[0].toUpperCase());
    for (const h of hexes) {
        if (!allowed.has(h)) throw new Error("off-palette: " + h);
    }
});

console.log("== Contact page specifics ==");
const contact = read("contact.html");
test("config.js is loaded by contact page", () => {
    if (!contact.includes('src="js/config.js"')) throw new Error("config.js not loaded by contact page");
});
test("no placeholder contact data remains", () => {
    const pages = [contact, read("index.html"), read("services.html"), read("about.html")];
    for (const ph of ["[ADD PHONE NUMBER]", "[ADD WHATSAPP NUMBER]", "[ADD EMAIL]", "[ADD BUSINESS ADDRESS]", "[ADD SERVICE AREA]", "Placeholder contact details", "test@example"]) {
        for (const page of pages) {
            if (page.includes(ph)) throw new Error("leftover placeholder/fixture text: " + ph);
        }
    }
});
test("contact page has phone and WhatsApp links", () => {
    const html = read("contact.html");
    if (!html.includes("tel:+919833211985")) throw new Error("call link missing");
    if (!html.includes("wa.me/919833211985")) throw new Error("whatsapp link missing");
});

console.log("== V2: contact page (call/WhatsApp based) ==");
test("contact page has call and WhatsApp action cards", () => {
    if (!contact.includes("Call Now")) throw new Error("Call Now button missing");
    if (!contact.includes("WhatsApp Us")) throw new Error("WhatsApp Us button missing");
    if (!contact.includes("tel:+919833211985")) throw new Error("tel link missing");
    if (!contact.includes("wa.me/919833211985")) throw new Error("wa.me link missing");
});
test("no backend or payment gateway references in frontend", () => {
    const pages = [contact, read("index.html"), read("services.html"), read("about.html")];
    for (const page of pages) {
        if (page.toLowerCase().includes("razorpay") || page.toLowerCase().includes("stripe")) throw new Error("payment gateway reference found");
    }
});

console.log("== V2: service areas ==");
const areas = contact + read("index.html") + read("services.html") + read("about.html");
test("three served cities advertised: Mumbai, Thane, Navi Mumbai", () => {
    for (const region of ["Mumbai", "Thane", "Navi Mumbai"]) {
        if (!areas.includes(region)) throw new Error("missing " + region);
    }
});
test("Palghar removed from all active frontend content", () => {
    const active = areas + read("js/script.js") + read("css/style.css") + read("js/config.js");
    if (/palghar/i.test(active)) throw new Error("Palghar reference found");
});
test("no unsupported cities advertised", () => {
    for (const city of ["Pune", "Nashik", "Virar", "Panvel"]) {
        if (areas.includes(city)) throw new Error("unsupported city advertised: " + city);
    }
});
test("no fabricated coverage (area placeholders removed)", () => {
    if (areas.includes("[ADD AREA") || areas.includes("[TO BE FINALIZED]")) throw new Error("leftover editable area placeholder");
    if (!areas.includes("Service availability depends on the customer's exact address")) throw new Error("availability disclaimer missing");
});
test("availability depends on exact address message", () => {
    if (!areas.includes("availability depends on the customer's exact address") && !areas.includes("Availability depends on the customer's exact address")) throw new Error("missing");
});

console.log("== V2: service details & FAQ ==");
const servicesPage = read("services.html");
test("9 detailed service sections with anchors (approved catalog)", () => {
    for (const id of ["general-pest-control", "cockroach-control", "termite-control", "rodent-control", "mosquito-control", "ant-control", "bed-bug-control", "commercial-pest-control", "other-pest-control"]) {
        if (!servicesPage.includes('id="' + id + '"')) throw new Error("missing section " + id);
    }
});
test("each service section has Call Us and WhatsApp Us CTAs", () => {
    const callCount = (servicesPage.match(/Call Us/g) || []).length;
    if (callCount < 9) throw new Error("found " + callCount + " Call Us links");
    const waCount = (servicesPage.match(/WhatsApp Us/g) || []).length;
    if (waCount < 9) throw new Error("found " + waCount + " WhatsApp Us links");
});
test("FAQ accessible accordion markup (buttons + aria-expanded + panels)", () => {
    const faq = contact + read("index.html");
    const buttons = (faq.match(/class="faq-item__q"/g) || []).length;
    if (buttons < 12) throw new Error("expected >= 12 FAQ buttons (9 contact + 3 home), found " + buttons);
    for (const m of faq.matchAll(/<button class="faq-item__q"[^>]*aria-controls="([^"]+)"[^>]*>/g)) {
        if (!faq.includes('id="' + m[1] + '"')) throw new Error("missing panel " + m[1]);
    }
});

console.log("== V2.1: branding, logo & splash ==");
test("required logo assets exist", () => {
    // Official business logo (JPEG), the splash mark still used by the
    // opening animation, and the technical favicon.
    for (const f of [
        "images/logo/gargi-mark.svg",
        "images/logo/gargilogo.jpeg",
        "favicon.svg",
    ]) {
        if (!exists(f)) throw new Error("missing " + f);
    }
});
test("obsolete logo SVG variants are removed", () => {
    for (const f of [
        "images/logo/gargi-mark-flat.svg",
        "images/logo/gargi-logo-horizontal.svg",
        "images/logo/gargi-logo-horizontal-dark.svg",
    ]) {
        if (exists(f)) throw new Error("obsolete asset still present: " + f);
    }
});
test("all pages use the official logo in header and footer", () => {
    for (const page of pages) {
        const html = read(page);
        if (!html.includes('src="images/logo/gargilogo.jpeg"')) throw new Error(page + " missing official logo");
        if (!html.includes("Safe Spaces")) throw new Error(page + " missing tagline");
    }
});
test("official logo has descriptive alt text and keeps its aspect ratio", () => {
    for (const page of pages) {
        const html = read(page);
        const official = html.match(/<img[^>]*gargilogo\.jpeg[^>]*>/g) || [];
        if (official.length < 2) throw new Error(page + " expected logo in header + footer");
        for (const tag of official) {
            if (!tag.includes('alt="Gargi Pest Controls"')) throw new Error(page + " logo alt text missing");
        }
    }
    const css = read("css/style.css");
    if (!css.includes(".brand__logo--official")) throw new Error("official logo class missing");
    if (!/\.brand__logo--official[\s\S]{0,200}object-fit:\s*contain/.test(css)) throw new Error("object-fit: contain missing (aspect ratio)");
});
test("favicon uses the G+house symbol (not the old shield)", () => {
    const fav = read("favicon.svg");
    if (!fav.includes("#176B3A")) throw new Error("brand green missing");
    if (!fav.includes("#17221C")) throw new Error("house color missing");
    if (/M24 4 42 11v13/.test(fav)) throw new Error("old shield path still present");
});
test("old inline shield logo removed from active pages", () => {
    for (const page of pages) {
        if (read(page).includes("M24 4 42 11v13")) throw new Error("old shield in " + page);
    }
});
test("opening animation: session guard, reduced-motion and hash-landing skip", () => {
    const js = read("js/script.js");
    if (!js.includes("gpcSplashSeen")) throw new Error("session guard missing");
    if (!js.includes("prefers-reduced-motion")) throw new Error("reduced-motion skip missing");
    if (!js.includes("window.location.hash")) throw new Error("hash-landing skip missing");
});
test("CSS provides splash styling and reduced-motion fallback", () => {
    const css = read("css/style.css");
    if (!css.includes(".gpc-splash")) throw new Error("splash styles missing");
    if (!css.includes("@keyframes gpc-mark-in")) throw new Error("splash keyframes missing");
    const rm = css.slice(css.indexOf("prefers-reduced-motion"));
    if (!rm.includes(".gpc-splash")) throw new Error("reduced-motion splash fallback missing");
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
test("sitemap lists all 4 pages (domain-independent)", () => {
    const sm = read("sitemap.xml");
    for (const p of ["", "services.html", "about.html", "contact.html"]) {
        if (!(sm.match(new RegExp("<loc>[^<]*" + (p ? p.replace(".", "\\.") : "") + "</loc>")) )) throw new Error("missing " + (p || "/"));
    }
    if (/example\.com/i.test(sm)) throw new Error("placeholder domain still in sitemap.xml");
});
test("no placeholder domain in public files (robots/sitemap)", () => {
    if (/example\.com/i.test(read("robots.txt"))) throw new Error("example.com in robots.txt");
});

console.log("== Phase E: about us owner section ==");
const aboutPage = read("about.html");
test("about: no misleading 'Follow Up' heading remains", () => {
    if (/<h[1-6][^>]*>\s*Follow[\s-]?Up\s*<\/h[1-6]>/i.test(aboutPage)) throw new Error("Follow Up heading remains");
    if (/Follow-up support after every treatment/i.test(aboutPage)) throw new Error("old follow-up line remains");
});
test("about: post-service wording preserved (from a76ea49)", () => {
    if (!aboutPage.includes("Post-Service Support")) throw new Error("post-service support heading missing");
    if (!aboutPage.includes("Post-treatment guidance and support after every service")) throw new Error("post-treatment guidance line missing");
});
test("about: owner section present without an invented identity", () => {
    if (!aboutPage.includes('id="owner"')) throw new Error("owner section missing");
    if (!aboutPage.includes("About the Owner")) throw new Error("owner heading missing");
    if (/\b\d+\+?\s*years?\b/i.test(aboutPage)) throw new Error("unverified years-of-experience claim");
    if (/\b(certified|accredited|award-winning|certification)\b/i.test(aboutPage)) throw new Error("unverified credential claim");
});
test("about: official logo still used", () => {
    if (!aboutPage.includes("images/logo/gargilogo.jpeg")) throw new Error("official logo missing");
});

console.log("\n" + passed + " passed, " + failed + " failed");
if (failures.length) {
    console.log("FAILURES:\n" + failures.join("\n"));
    process.exit(1);
}
