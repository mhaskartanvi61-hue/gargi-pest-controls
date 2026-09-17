/* ============================================================================
   Gargi Pest Controls — amount-in-words utility (V4 print redesign).
   Converts an integer paise amount to formal Indian-English words for the
   printable quotation ("Amount in Words" section).

   Rules:
     - Indian numbering system: crore (10^7), lakh (10^5), thousand, hundred.
     - Paise are appended as a suffix ("and XX Paise") when non-zero.
     - Zero renders as "Zero".
     - Pure, dependency-free, deterministic — unit-tested in isolation.

   Usage: amountInWords(250000) → "Twenty Five Thousand"
          amountInWords(125050) → "One Thousand Two Hundred Fifty and P Fifty"
          (paise suffix uses digits for clarity: "and 50 Paise")
   ========================================================================== */
(function () {
    "use strict";

    var ONES = [
        "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight",
        "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen",
        "Sixteen", "Seventeen", "Eighteen", "Nineteen",
    ];

    var TENS = [
        "", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy",
        "Eighty", "Ninety",
    ];

    /** 0–999 → words (no "and", no commas). */
    function belowThousand(n) {
        var parts = [];
        if (n >= 100) {
            parts.push(ONES[Math.floor(n / 100)], "Hundred");
            n %= 100;
        }
        if (n >= 20) {
            parts.push(TENS[Math.floor(n / 10)]);
            n %= 10;
        }
        if (n > 0) parts.push(ONES[n]);
        return parts.join(" ");
    }

    /**
     * Integer paise → Indian-English words.
     * @param {number} paise  non-negative integer (rupees * 100 + paise)
     * @returns {string} e.g. "Twenty Five Thousand" / "One Lakh Twenty Five Thousand and 50 Paise"
     */
    function amountInWords(paise) {
        var n = typeof paise === "number" ? Math.floor(paise) : Number(paise);
        if (!Number.isFinite(n) || n < 0) return "";
        n = Math.floor(n);

        var rupees = Math.floor(n / 100);
        var paisePart = n % 100;

        if (rupees === 0 && paisePart === 0) return "Zero";

        var words = [];
        var crore = Math.floor(rupees / 10000000);
        var rest = rupees % 10000000;
        var lakh = Math.floor(rest / 100000);
        rest %= 100000;
        var thousand = Math.floor(rest / 1000);
        var below = rest % 1000;

        if (crore > 0) {
            words.push(belowThousand(crore), "Crore");
        }
        if (lakh > 0) {
            words.push(belowThousand(lakh), "Lakh");
        }
        if (thousand > 0) {
            words.push(belowThousand(thousand), "Thousand");
        }
        if (below > 0) {
            words.push(belowThousand(below));
        }

        var out = words.join(" ").replace(/\s+/g, " ").trim();
        if (paisePart > 0) {
            out += (out ? " and " : "") + paisePart + " Paise";
        }
        return out;
    }

    /*
     * formatINR(paise) — display-only Indian-grouping rupee string for the
     * printable documents ("₹ 5,000.00"). Grouping is presentation only:
     * authoritative amounts remain integer paise from the server.
     */
    function formatINR(paise) {
        var n = typeof paise === "number" ? paise : Number(paise);
        if (!Number.isFinite(n) || n < 0) return "—";
        var rupees = Math.floor(n / 100);
        var paisePart = n % 100;
        var sign = String(rupees);
        var last3 = sign.slice(-3);
        var rest = sign.slice(0, -3);
        var grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3 : last3;
        return grouped + "." + (paisePart < 10 ? "0" : "") + paisePart;
    }

    /* Export for both browser (window) and Node (tests). */
    var api = { amountInWords: amountInWords, formatINR: formatINR };
    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    }
    if (typeof window !== "undefined") {
        window.GPCAmountInWords = api;
    }
})();
