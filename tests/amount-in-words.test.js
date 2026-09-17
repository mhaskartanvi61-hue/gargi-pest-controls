/* Gargi Pest Controls — amount-in-words + formatINR utility tests (no dependencies). */
const { execFileSync } = require("child_process");
const { amountInWords, formatINR } = require("../js/amount-in-words.js");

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

console.log("== amount-in-words: basics ==");
test("zero renders as Zero", () => {
    if (amountInWords(0) !== "Zero") throw new Error(amountInWords(0));
});
test("rupees only (250000 paise = ₹2,500)", () => {
    if (amountInWords(250000) !== "Two Thousand Five Hundred") throw new Error(amountInWords(250000));
});
test("one rupee (100 paise)", () => {
    if (amountInWords(100) !== "One") throw new Error(amountInWords(100));
});
test("paise only (1 paise)", () => {
    if (amountInWords(1) !== "1 Paise") throw new Error(amountInWords(1));
});
test("rupees + paise", () => {
    if (amountInWords(125050) !== "One Thousand Two Hundred Fifty and 50 Paise") {
        throw new Error(amountInWords(125050));
    }
});

console.log("== amount-in-words: Indian numbering ==");
test("one lakh (10000000 paise = ₹1,00,000)", () => {
    if (amountInWords(10000000) !== "One Lakh") throw new Error(amountInWords(10000000));
});
test("crore+lakh+thousand+hundred (₹12,34,56,789)", () => {
    if (amountInWords(12345678900) !== "Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine") {
        throw new Error(amountInWords(12345678900));
    }
});
test("99,99,99,999 boundary (₹99.99 crore)", () => {
    if (amountInWords(9999999999) !== "Nine Crore Ninety Nine Lakh Ninety Nine Thousand Nine Hundred Ninety Nine and 99 Paise") {
        throw new Error(amountInWords(9999999999));
    }
});
test("lakh+thousand+hundred (₹12,34,567.89)", () => {
    if (amountInWords(123456789) !== "Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and 89 Paise") {
        throw new Error(amountInWords(123456789));
    }
});
test("skips empty groups (205000 paise = ₹2,050)", () => {
    if (amountInWords(205000) !== "Two Thousand Fifty") throw new Error(amountInWords(205000));
});
test("nineteen/twenty boundaries", () => {
    if (amountInWords(1900) !== "Nineteen") throw new Error(amountInWords(1900));
    if (amountInWords(2000) !== "Twenty") throw new Error(amountInWords(2000));
    if (amountInWords(2100) !== "Twenty One") throw new Error(amountInWords(2100));
});

console.log("== amount-in-words: hostile/edge input ==");
test("negative → empty string (never invents debt words)", () => {
    if (amountInWords(-5) !== "") throw new Error(amountInWords(-5));
});
test("non-numeric → empty string", () => {
    if (amountInWords("abc") !== "") throw new Error(amountInWords("abc"));
    if (amountInWords(NaN) !== "") throw new Error(amountInWords(NaN));
    if (amountInWords(Infinity) !== "") throw new Error(amountInWords(Infinity));
});
test("floats are floored (paise are integers)", () => {
    if (amountInWords(250000.9) !== "Two Thousand Five Hundred") throw new Error(amountInWords(250000.9));
});

console.log("== formatINR: display-only Indian grouping ==");
test("500000 paise → 5,000.00", () => {
    if (formatINR(500000) !== "5,000.00") throw new Error(formatINR(500000));
});
test("zero → 0.00", () => {
    if (formatINR(0) !== "0.00") throw new Error(formatINR(0));
});
test("paise padding (5 paise → 0.05)", () => {
    if (formatINR(5) !== "0.05") throw new Error(formatINR(5));
});
test("lakh grouping (250000000 paise → 25,00,000.00)", () => {
    if (formatINR(250000000) !== "25,00,000.00") throw new Error(formatINR(250000000));
});
test("crore grouping (12345678900 paise → 12,34,56,789.00)", () => {
    if (formatINR(12345678900) !== "12,34,56,789.00") throw new Error(formatINR(12345678900));
});
test("small amount unchanged (25000 paise → 250.00)", () => {
    if (formatINR(25000) !== "250.00") throw new Error(formatINR(25000));
});
test("invalid input → em dash", () => {
    if (formatINR("abc") !== "—" || formatINR(-5) !== "—" || formatINR(NaN) !== "—") {
        throw new Error(formatINR("abc") + "/" + formatINR(-5));
    }
});

console.log("== amount-in-words: parses in both environments ==");
test("js/amount-in-words.js parses (node --check)", () => {
    execFileSync("node", ["--check", "js/amount-in-words.js"], { cwd: process.cwd() });
});

console.log("\n" + passed + " passed, " + failed + " failed");
if (failures.length) {
    console.log("FAILURES:\n" + failures.join("\n"));
    process.exit(1);
}
