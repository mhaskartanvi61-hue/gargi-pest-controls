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
test("success/error surfaces exist in contact.html", () => {
    if (!contact.includes('id="form-success"')) throw new Error("missing form-success");
    if (!contact.includes('id="form-error"')) throw new Error("missing form-error");
});
test("booking submit honesty (V3 API wording in js/script.js)", () => {
    const js = read("js/script.js");
    if (!js.includes("Booking enquiry received")) throw new Error("enquiry wording missing");
    if (!js.includes("status is <strong>pending</strong>")) throw new Error("pending status disclosure missing");
    if (/has been confirmed|sent successfully to our team/i.test(js)) throw new Error("dishonest claim in script.js");
});
test("frontend posts to the real API with honest failure handling (V3)", () => {
    const js = read("js/script.js");
    if (!js.includes('fetch(API_BASE_URL + "/api/bookings"')) throw new Error("API call missing");
    if (!js.includes("could not be reached")) throw new Error("network failure handling missing");
    if (!js.includes("NOT sent")) throw new Error("honest failure wording missing");
    if (!exists("js/config.js")) throw new Error("js/config.js missing");
    if (!contact.includes('src="js/config.js"')) throw new Error("config.js not loaded by contact page");
});
test("no fabricated contact data (placeholders removed)", () => {
    const pages = [contact, read("index.html"), read("services.html"), read("about.html")];
    for (const ph of ["[ADD PHONE NUMBER]", "[ADD WHATSAPP NUMBER]", "[ADD EMAIL]", "[ADD BUSINESS ADDRESS]", "[ADD SERVICE AREA]", "Placeholder contact details", "test@example"]) {
        for (const page of pages) {
            if (page.includes(ph)) throw new Error("leftover placeholder/fixture text: " + ph);
        }
    }
    if (!contact.includes("contact details coming soon")) throw new Error("honest 'coming soon' contact notice missing");
});

console.log("== V2: booking form (address-first) ==");
test("booking form has address + schedule fields with labels", () => {
    for (const id of ["address", "area", "city", "pincode", "date", "time"]) {
        if (!contact.includes('id="' + id + '"')) throw new Error("missing input " + id);
        if (!contact.includes('for="' + id + '"')) throw new Error("missing label " + id);
    }
});
test("booking form grouped into 6 fieldsets (mode + org + details + address + schedule + message)", () => {
    const n = (contact.match(/<fieldset class="form-fieldset"[^>]*>/g) || []).length;
    if (n !== 6) throw new Error("found " + n);
});
test("booking form has the two booking modes (V4-PB)", () => {
    if (!contact.includes('value="residential"')) throw new Error("missing residential mode");
    if (!contact.includes('value="commercial"')) throw new Error("missing commercial mode");
    if (!contact.includes('id="org-fieldset"')) throw new Error("missing org fieldset");
});
test("booking form: residential property type + commercial units (Phase B extras)", () => {
    if (!contact.includes('id="property-type-row"')) throw new Error("missing property-type row");
    if (!contact.includes('id="propertyType"')) throw new Error("missing property type field");
    if (!contact.includes('for="propertyType"')) throw new Error("missing property type label");
    for (const t of ["1rk", "1bhk", "2bhk", "3bhk", "bungalow", "other"]) {
        if (!contact.includes('value="' + t + '"')) throw new Error("missing property option " + t);
    }
    if (!contact.includes('id="unitsCount"')) throw new Error("missing units count field");
    if (!contact.includes('for="unitsCount"')) throw new Error("missing units count label");
});
test("script.js: mode-specific property fields are shown/stripped correctly", () => {
    const js = read("js/script.js");
    if (!js.includes("propertyTypeRow")) throw new Error("property-type row toggle missing");
    if (!js.includes("delete data.unitsCount")) throw new Error("units must be stripped for residential");
    if (!js.includes("delete data.propertyType")) throw new Error("property type must be stripped for commercial");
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
    if (!contact.includes("Payment Options") || !contact.toLowerCase().includes("future")) throw new Error("payment future-notice missing");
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
test("each service section has Book This Service CTA", () => {
    const n = (servicesPage.match(/Book This Service/g) || []).length;
    if (n !== 9) throw new Error("found " + n);
});
test("booking form offers exactly the 9 approved service codes", () => {
    const selectMatch = contact.match(/<select id="service"[^>]*>([\s\S]*?)<\/select>/);
    if (!selectMatch) throw new Error("service select not found");
    const codes = [...selectMatch[1].matchAll(/<option value="([a-z]+)">/g)].map((m) => m[1]);
    const approved = ["general", "cockroach", "termite", "rodent", "mosquito", "ant", "bedbug", "commercial", "other"];
    if (JSON.stringify(codes) !== JSON.stringify(approved)) throw new Error("got: " + codes.join(","));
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
        if (!html.includes('id="gpc-splash"')) throw new Error(page + " missing splash");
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
test("backend source files exist", () => {
    for (const f of [
        "backend/src/server.js",
        "backend/src/app.js",
        "backend/src/config/env.js",
        "backend/src/routes/health.routes.js",
        "backend/src/routes/booking.routes.js",
        "backend/src/controllers/booking.controller.js",
        "backend/src/schemas/booking.schema.js",
        "backend/src/services/booking.service.js",
        "backend/src/services/email.service.js",
        "backend/src/db/database.js",
        "backend/src/db/schema.sql",
        "backend/src/middleware/error.middleware.js",
        "backend/.env.example",
        "backend/tests/health.test.js",
        "backend/tests/booking.test.js",
    ]) {
        if (!exists(f)) throw new Error("missing " + f);
    }
});
test("backend/.env (if present) is git-ignored and untracked; template has no secrets", () => {
    // V3-P1: a local backend/.env is allowed for local development, but it
    // must be ignored by git and never tracked.
    if (exists("backend/.env")) {
        execFileSync("git", ["check-ignore", "-q", "backend/.env"], { cwd: root }); // throws if NOT ignored
        const tracked = execFileSync("git", ["ls-files", "backend/.env"], { cwd: root }).toString().trim();
        if (tracked) throw new Error("backend/.env is tracked by git");
    }
    const example = read("backend/.env.example");
    if (!/^DATABASE_URL=$/m.test(example)) throw new Error("DATABASE_URL must be empty in template");
    if (!/^SMTP_PASS=$/m.test(example)) throw new Error("SMTP_PASS must be empty in template");
    if (!/^JWT_SECRET=$/m.test(example)) throw new Error("JWT_SECRET must be empty in template");
});
test("booking schema defines status defaults + timestamps, no auto-confirmation", () => {
    const sql = read("backend/src/db/schema.sql");
    if (!sql.includes("DEFAULT 'pending'")) throw new Error("status must default to pending");
    if (!sql.includes("created_at") || !sql.includes("updated_at")) throw new Error("timestamps missing");
    for (const s of ["pending", "confirmed", "completed", "cancelled"]) {
        if (!sql.includes("'" + s + "'")) throw new Error("missing status value " + s);
    }
});

console.log("== V3-P1: admin auth & protected admin APIs ==");
test("V3-P1 backend files exist", () => {
    for (const f of [
        "backend/src/routes/admin.routes.js",
        "backend/src/controllers/auth.controller.js",
        "backend/src/controllers/admin-booking.controller.js",
        "backend/src/services/auth.service.js",
        "backend/src/services/admin-booking.service.js",
        "backend/src/schemas/admin.schema.js",
        "backend/src/middleware/auth.middleware.js",
        "backend/src/middleware/rate-limit.middleware.js",
        "backend/src/db/migrations/007_create_admins.sql",
        "backend/src/db/migrations/rollback/007_create_admins.sql",
        "backend/scripts/create-admin.js",
        "backend/tests/auth.test.js",
        "backend/tests/admin.test.js",
        "backend/tests/db-e2e.test.js",
    ]) {
        if (!exists(f)) throw new Error("missing " + f);
    }
});

test("admins migration: scrypt hash format enforced, idempotent, non-destructive", () => {
    const sql = read("backend/src/db/migrations/007_create_admins.sql");
    if (!/password_hash\s+TEXT\s+NOT NULL/.test(sql)) throw new Error("password_hash column missing");
    if (!/CHECK \(password_hash ~ '\^scrypt/.test(sql)) throw new Error("hash format not DB-enforced");
    if (!sql.includes("IF NOT EXISTS")) throw new Error("migration not idempotent");
    if (/DROP TABLE|TRUNCATE|DELETE FROM/i.test(sql)) throw new Error("destructive SQL in migration");
    if (!sql.includes("UNIQUE (username)")) throw new Error("username unique constraint missing");
});

test("auth service: scrypt + HS256 HMAC + timing-safe compare + required exp", () => {
    const auth = read("backend/src/services/auth.service.js");
    if (!auth.includes("crypto.scryptSync")) throw new Error("scrypt hashing missing");
    if (!auth.includes("timingSafeEqual")) throw new Error("timing-safe comparison missing");
    if (!auth.includes('createHmac("sha256"')) throw new Error("HS256 signing missing");
    if (!auth.includes('alg: "HS256"')) throw new Error("JWT header missing HS256");
    if (!/exp/.test(auth)) throw new Error("token expiration missing");
    if (!/secret.length < 32/.test(auth)) throw new Error("weak-secret guard missing");
    if (!/header\.alg !== "HS256"/.test(auth)) throw new Error("alg=none downgrade guard missing");
});

test("auth middleware: Bearer parsing, 401 on missing/invalid tokens", () => {
    const mw = read("backend/src/middleware/auth.middleware.js");
    if (!mw.includes("Bearer")) throw new Error("bearer parsing missing");
    if (!mw.includes("401")) throw new Error("401 handling missing");
    if (!mw.includes("verifyToken")) throw new Error("token verification missing");
});

test("login is rate-limited; every admin route requires auth", () => {
    const routes = read("backend/src/routes/admin.routes.js");
    if (!routes.includes("limiter.middleware")) throw new Error("login rate limiting missing");
    if (!routes.includes("createAuthMiddleware")) throw new Error("admin auth guard missing");
    const app = read("backend/src/app.js");
    if (!app.includes('"/api/admin"')) throw new Error("admin routes not mounted");
    if (!app.includes('"/api/auth"')) throw new Error("auth routes not mounted");
});

test("admin booking SQL: fixed shape (status-only updates, newest first, parameterized)", () => {
    const svc = read("backend/src/services/admin-booking.service.js");
    // V4-P1: the guarded status UPDATE writes status + service timestamps
    // only (stamped via CASE on the new status) — never customer columns.
    if (!svc.includes("SET status = $2,")) throw new Error("status update not fixed-shape");
    if (!svc.includes("WHERE id = $1 AND status = $3")) throw new Error("guarded WHERE (concurrency) missing");
    const statusSet = svc.slice(svc.indexOf("SET status = $2,"), svc.indexOf("WHERE id = $1 AND status = $3"));
    for (const bad of ["name", "email", "address", "locality", "city", "pincode", "message", "phone", "admin_notes", "assigned_to", "confirmed_"]) {
        if (new RegExp("\\b" + bad + "\\b").test(statusSet)) throw new Error("status update writes non-lifecycle column " + bad);
    }
    if (!svc.includes("ORDER BY b.created_at DESC, b.id DESC")) throw new Error("newest-first ordering missing");
    if (!svc.includes("LIMIT $") || !svc.includes("OFFSET $")) throw new Error("parameterized pagination missing");
    // V4-P1: server-side transition map is the only authority for hops.
    if (!svc.includes("STATUS_TRANSITIONS")) throw new Error("transition validation missing");
    // Zod enum is the only source of allowed statuses.
    const schema = read("backend/src/schemas/admin.schema.js");
    for (const s of ["pending", "confirmed", "assigned", "in_progress", "completed", "cancelled"]) {
        if (!schema.includes('"' + s + '"')) throw new Error("missing status value " + s);
    }
});

test("JWT secret wired from env only; provisioning script never logs passwords", () => {
    const envjs = read("backend/src/config/env.js");
    if (!envjs.includes("JWT_SECRET")) throw new Error("jwt secret not wired from environment");
    const script = read("backend/scripts/create-admin.js");
    if (!script.includes("process.env.ADMIN_PASSWORD")) throw new Error("password must come from env var");
    if (!script.includes("hashPassword")) throw new Error("provisioning must hash passwords");
    if (/console\.log\(.*password/i.test(script)) throw new Error("script may log password");
});

test("health endpoint reports DB state but never connection details", () => {
    const h = read("backend/src/routes/health.routes.js");
    if (!h.includes("database")) throw new Error("db state missing");
    if (/DATABASE_URL|connectionString|postgres:\/\//.test(h)) throw new Error("connection details exposed");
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
