/* ==========================================================================
   Gargi Pest Controls — Simplified public site script
   Modules: mobile nav, footer year, FAQ.
   ========================================================================== */

(function () {
    "use strict";

    /* ---------- Opening splash (once per browser session) ---------- */

    var SPLASH_TOTAL_MS = 1800;
    var SPLASH_LEAVE_MS = 380;

    function initSplash() {
        var splash = document.getElementById("gpc-splash");
        if (!splash) return;

        var reducedMotion =
            window.matchMedia &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;

        var targeted = !!(window.location.hash && window.location.hash.length > 1);
        var seen = false;
        try {
            seen = window.sessionStorage.getItem("gpcSplashSeen") === "1";
        } catch (err) {
            seen = false;
        }
        if (reducedMotion || targeted || seen) {
            splash.hidden = true;
            return;
        }
        try {
            window.sessionStorage.setItem("gpcSplashSeen", "1");
        } catch (err) {
            /* storage unavailable — splash still shows for this visit */
        }

        document.body.classList.add("has-splash");
        splash.hidden = false;

        var finished = false;
        function finish() {
            if (finished) return;
            finished = true;
            splash.classList.add("is-leaving");
            window.setTimeout(function () {
                splash.hidden = true;
                splash.setAttribute("aria-hidden", "true");
                document.body.classList.remove("has-splash");
            }, SPLASH_LEAVE_MS);
        }

        window.setTimeout(finish, SPLASH_TOTAL_MS);

        document.addEventListener("visibilitychange", function () {
            if (document.visibilityState === "visible") finish();
        });
    }

    /* ---------- Mobile navigation ---------- */

    function initMobileNav() {
        var toggle = document.querySelector(".nav-toggle");
        var nav = document.querySelector(".site-nav");
        if (!toggle || !nav) return;

        function closeNav() {
            toggle.setAttribute("aria-expanded", "false");
            nav.classList.remove("is-open");
            document.body.classList.remove("nav-open");
        }

        function openNav() {
            toggle.setAttribute("aria-expanded", "true");
            nav.classList.add("is-open");
            document.body.classList.add("nav-open");
        }

        toggle.addEventListener("click", function (e) {
            e.stopPropagation();
            var isOpen = toggle.getAttribute("aria-expanded") === "true";
            if (isOpen) closeNav();
            else openNav();
        });

        // Close after selecting a navigation link.
        nav.querySelectorAll("a").forEach(function (link) {
            link.addEventListener("click", function () {
                closeNav();
            });
        });

        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape") closeNav();
        });

        document.addEventListener("click", function (e) {
            if (
                nav.classList.contains("is-open") &&
                !nav.contains(e.target) &&
                !toggle.contains(e.target)
            ) {
                closeNav();
            }
        });

        window.addEventListener("resize", function () {
            if (window.innerWidth > 820) closeNav();
        });
    }

    /* ---------- Footer year ---------- */

    function initFooterYear() {
        document.querySelectorAll(".js-year").forEach(function (el) {
            el.textContent = String(new Date().getFullYear());
        });
    }

    /* ---------- FAQ accordion (progressive enhancement) ---------- */

    function initFaq() {
        var buttons = document.querySelectorAll(".faq-item__q");
        if (!buttons.length) return;

        buttons.forEach(function (btn) {
            if (btn.dataset.faqBound) return;
            btn.dataset.faqBound = "1";
            btn.addEventListener("click", function () {
                var expanded = btn.getAttribute("aria-expanded") === "true";
                btn.setAttribute("aria-expanded", String(!expanded));
                var panel = document.getElementById(
                    btn.getAttribute("aria-controls")
                );
                if (panel) {
                    panel.hidden = expanded;
                }
            });
        });
    }

    /* ---------- Init ---------- */

    function initPhoneLinks() {
        var cfg = window.GPC_CONFIG || {};
        var call = cfg.callingNumber || "+919833211985";
        var wa = cfg.whatsappNumber || "919833211985";
        var msg = cfg.whatsappMessage || "Hello%2C%20I%20need%20pest%20control%20services.%20Please%20share%20the%20details.";
        var waUrl = "https://wa.me/" + wa + "?text=" + msg;
        document.querySelectorAll('a[href^="tel:"]').forEach(function (a) {
            a.setAttribute("href", "tel:" + call);
        });
        document.querySelectorAll('a[href*="wa.me"]').forEach(function (a) {
            a.setAttribute("href", waUrl);
        });
    }

    document.addEventListener("DOMContentLoaded", function () {
        initSplash();
        initMobileNav();
        initFooterYear();
        initFaq();
        initPhoneLinks();
    });
})();
