/* ==========================================================================
   Gargi Pest Controls — V2 shared script
   Modules: mobile nav, footer year, booking form (address + validation), FAQ.
   ========================================================================== */

(function () {
    "use strict";

    /* ---------- Mobile navigation ---------- */

    function initMobileNav() {
        var toggle = document.querySelector(".nav-toggle");
        var nav = document.querySelector(".site-nav");
        if (!toggle || !nav) return;

        function closeNav() {
            toggle.setAttribute("aria-expanded", "false");
            nav.classList.remove("is-open");
        }

        toggle.addEventListener("click", function () {
            var isOpen = toggle.getAttribute("aria-expanded") === "true";
            toggle.setAttribute("aria-expanded", String(!isOpen));
            nav.classList.toggle("is-open", !isOpen);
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

    /* ---------- Enquiry form validation + submit ---------- */

    var validators = {
        name: function (value) {
            return value.trim().length >= 2
                ? ""
                : "Please enter your full name.";
        },
        phone: function (value) {
            return /^[+\d][\d\s\-()]{6,17}$/.test(value.trim())
                ? ""
                : "Please enter a valid phone number.";
        },
        email: function (value) {
            return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim())
                ? ""
                : "Please enter a valid email address.";
        },
        service: function (value) {
            return value !== "" ? "" : "Please select a service.";
        },
        message: function (value) {
            return value.trim().length >= 10
                ? ""
                : "Please provide a few details (at least 10 characters).";
        },
        address: function (value) {
            return value.trim().length >= 10
                ? ""
                : "Please enter the complete service address (at least 10 characters).";
        },
        area: function (value) {
            return value.trim() !== ""
                ? ""
                : "Please enter your area or locality.";
        },
        city: function (value) {
            return value.trim() !== ""
                ? ""
                : "Please enter your city.";
        },
        pincode: function (value) {
            return /^\d{6}$/.test(value.trim())
                ? ""
                : "Please enter a valid 6-digit pincode.";
        },
        date: function (value) {
            if (value === "") return "Please choose a preferred date.";
            var today = new Date();
            today.setHours(0, 0, 0, 0);
            var chosen = new Date(value + "T00:00:00");
            return chosen >= today
                ? ""
                : "Please choose today or a future date.";
        },
        time: function (value) {
            return value !== "" ? "" : "Please choose a preferred time slot.";
        }
    };

    function validateField(field) {
        var input = field.querySelector("input, select, textarea");
        if (!input) return true;

        var validator = validators[input.name];
        if (!validator) return true;

        var error = validator(input.value);
        field.classList.toggle("is-invalid", error !== "");
        var errorEl = field.querySelector(".field-error");
        if (errorEl) errorEl.textContent = error;
        input.setAttribute("aria-invalid", error !== "" ? "true" : "false");
        return error === "";
    }

    /**
     * V2: still frontend-only. This handler validates input and shows a
     * local confirmation only — it does NOT send data anywhere. Replace
     * `submitEnquiry` with a real request (fetch to your endpoint) in V3;
     * the rest of the form wiring can stay as is.
     */
    function submitEnquiry(data) {
        // TODO(V3): replace with e.g.
        // return fetch("/api/enquiry", {
        //     method: "POST",
        //     headers: { "Content-Type": "application/json" },
        //     body: JSON.stringify(data)
        // });
        return Promise.resolve({ simulated: true });
    }

    function initEnquiryForm() {
        var form = document.getElementById("enquiry-form");
        if (!form) return;

        var success = document.getElementById("form-success");
        var fields = Array.prototype.slice.call(
            form.querySelectorAll(".form-field")
        );
        var suppressBlurUntil = 0;

        var dateInput = form.querySelector('input[type="date"]');
        if (dateInput) {
            var today = new Date();
            var mm = String(today.getMonth() + 1).padStart(2, "0");
            var dd = String(today.getDate()).padStart(2, "0");
            dateInput.min = today.getFullYear() + "-" + mm + "-" + dd;
        }

        fields.forEach(function (field) {
            var input = field.querySelector("input, select, textarea");
            if (!input) return;
            input.addEventListener("blur", function () {
                if (Date.now() < suppressBlurUntil) return;
                validateField(field);
            });
            input.addEventListener("input", function () {
                if (field.classList.contains("is-invalid")) {
                    validateField(field);
                }
            });
            input.addEventListener("change", function () {
                if (field.classList.contains("is-invalid")) {
                    validateField(field);
                }
            });
        });

        form.addEventListener("submit", function (e) {
            e.preventDefault();

            var allValid = true;
            var firstInvalid = null;

            fields.forEach(function (field) {
                var ok = validateField(field);
                if (!ok && allValid) {
                    firstInvalid = field.querySelector("input, select, textarea");
                }
                allValid = allValid && ok;
            });

            if (!allValid) {
                if (firstInvalid) firstInvalid.focus();
                return;
            }

            var data = {};
            fields.forEach(function (field) {
                var input = field.querySelector("input, select, textarea");
                if (input && input.name) data[input.name] = input.value.trim();
            });

            var submitBtn = form.querySelector('button[type="submit"]');
            if (submitBtn) submitBtn.disabled = true;

            submitEnquiry(data).then(function () {
                suppressBlurUntil = Date.now() + 300;
                if (submitBtn) submitBtn.disabled = false;
                form.reset();
                fields.forEach(function (field) {
                    field.classList.remove("is-invalid");
                });
                if (success) {
                    success.classList.add("is-visible");
                    success.setAttribute("tabindex", "-1");
                    success.focus();
                }
            });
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

    document.addEventListener("DOMContentLoaded", function () {
        initMobileNav();
        initFooterYear();
        initEnquiryForm();
        initFaq();
    });
})();
