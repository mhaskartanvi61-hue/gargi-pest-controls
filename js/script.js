/* ==========================================================================
   Gargi Pest Controls — V3 shared script
   Modules: mobile nav, footer year, booking form (validation + API), FAQ.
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

        // Never delay visitors heading to a specific section, users who
        // prefer reduced motion (CSS also hides the splash), or anyone who
        // has already seen it this browser session.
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

        // Safety valve: if the tab was backgrounded during the animation,
        // clear the splash as soon as the visitor returns.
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
            var v = value.trim().toLowerCase();
            if (v === "") return "Please enter your city.";
            // Keep in sync with SERVICE_AREA_CITIES in the backend schema:
            // Mumbai, Thane and Navi Mumbai only.
            var servedCities = ["mumbai", "thane", "navi mumbai"];
            for (var i = 0; i < servedCities.length; i++) {
                if (v === servedCities[i]) return "";
            }
            return "We do not currently serve your area. Please contact us to check availability.";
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
        },
        // V4-PB: property-type mode. Radio inputs are never blank (one is
        // always checked), so this only fails if the form was tampered with.
        mode: function (value) {
            return value === "residential" || value === "commercial"
                ? ""
                : "Please select the property type.";
        },
        orgType: function (value) {
            return value !== "" ? "" : "Please select the type of premises.";
        },
        orgName: function (value) {
            return value.trim().length >= 2
                ? ""
                : "Please enter the organization / building / society name.";
        },
        orgContactName: function (value) {
            // Optional — but a value must look like a name when provided.
            if (value.trim() === "") return "";
            return /[A-Za-z\u00C0-\u024F]/.test(value.trim())
                ? ""
                : "Please enter the contact person's name.";
        },
        // Phase B+: optional residential property type (Home / Bungalow).
        propertyType: function (value) {
            if (value === "") return "";
            return ["1rk", "1bhk", "2bhk", "3bhk", "bungalow", "other"].indexOf(value) !== -1
                ? ""
                : "Please select a valid property type.";
        },
        // Phase B+: optional count of premises/units (commercial only).
        unitsCount: function (value) {
            if (value === "") return "";
            var n = Number(value);
            return Number.isInteger(n) && n >= 1 && n <= 10000
                ? ""
                : "Enter a whole number between 1 and 10000.";
        }
    };

    /* V4-PB: validateField accepts an optional context so the two booking
       modes share one code path:
       - o.mode — the currently selected booking mode (residential default);
       - o.isOrgField — the field belongs to the organization section, which
         is validated ONLY for commercial bookings;
       - o.value — the value to validate (radio groups report the CHECKED
         radio's value, not the first input's own value). */
    function validateField(field, opts) {
        var o = opts || {};
        var input = field.querySelector("input, select, textarea");
        if (!input) return true;

        // Organization fields are irrelevant for residential bookings — they
        // never block submission and any stale error state is cleared.
        if (o.mode === "residential" && o.isOrgField) {
            field.classList.remove("is-invalid");
            var staleError = field.querySelector(".field-error");
            if (staleError) staleError.textContent = "";
            input.removeAttribute("aria-invalid");
            return true;
        }

        var validator = validators[input.name];
        if (!validator) return true;

        var error = validator(o.value !== undefined ? o.value : input.value);
        field.classList.toggle("is-invalid", error !== "");
        var errorEl = field.querySelector(".field-error");
        // Some compact fields (the property-type radios) keep their error
        // message outside the .form-field wrapper — fall back to the shared
        // id-based error element (<input name>-error).
        if (!errorEl && input.name) {
            errorEl = document.getElementById(input.name + "-error");
        }
        if (errorEl) errorEl.textContent = error;
        input.setAttribute("aria-invalid", error !== "" ? "true" : "false");
        return error === "";
    }

    /* ---------- Booking API (V3) ---------- */

    var API_BASE_URL =
        window.GPC_API_BASE_URL || "http://localhost:5000";

    function submitEnquiry(data) {
        return fetch(API_BASE_URL + "/api/bookings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
        }).then(function (res) {
            return res
                .json()
                .catch(function () {
                    return {};
                })
                .then(function (body) {
                    return { ok: res.ok, status: res.status, body: body };
                });
        });
    }

    function initEnquiryForm() {
        var form = document.getElementById("enquiry-form");
        if (!form) return;

        var success = document.getElementById("form-success");
        var formError = document.getElementById("form-error");
        var fields = Array.prototype.slice.call(
            form.querySelectorAll(".form-field")
        );
        var suppressBlurUntil = 0;

        /* V4-PB: two booking modes — Home/Bungalow (residential, the
           long-standing default) and Building/Society/School/Company
           (commercial). The organization section is shown only for
           commercial bookings; residential submissions never carry
           organization fields, exactly matching the backend schema rules. */
        var orgFieldset = document.getElementById("org-fieldset");
        // Phase B+: residential property-type row (Home / Bungalow only).
        var propertyTypeRow = document.getElementById("property-type-row");

        function selectedMode() {
            var checked = form.querySelector('input[name="mode"]:checked');
            return checked ? checked.value : "residential";
        }

        function updateModeUI() {
            var isCommercial = selectedMode() === "commercial";
            if (orgFieldset) orgFieldset.hidden = !isCommercial;
            if (propertyTypeRow) propertyTypeRow.hidden = isCommercial;
        }

        function isOrgField(field) {
            return !!(orgFieldset && orgFieldset.contains(field));
        }

        function fieldContext(field, input) {
            // Some .form-field wrappers hold no form control at all (e.g. the
            // submit-button cell) — a benign context keeps validateField's
            // own guards in charge.
            if (!input) {
                return { mode: selectedMode(), isOrgField: false, value: undefined };
            }
            return {
                mode: selectedMode(),
                isOrgField: isOrgField(field),
                value: input.type === "radio" ? selectedMode() : input.value,
            };
        }

        form.querySelectorAll('input[name="mode"]').forEach(function (radio) {
            radio.addEventListener("change", updateModeUI);
        });
        updateModeUI();

        function setFormError(message) {
            if (!formError) return;
            if (message) {
                formError.textContent = message;
                formError.classList.add("is-visible");
            } else {
                formError.textContent = "";
                formError.classList.remove("is-visible");
            }
        }

        function showSuccess(html) {
            if (!success) return;
            success.innerHTML = html;
            success.classList.add("is-visible");
            success.setAttribute("tabindex", "-1");
            success.focus();
        }

        function applyServerErrorDetails(details) {
            var nameMap = {
                preferredDate: "date",
                preferredTime: "time",
            };
            var firstInvalidInput = null;
            details.forEach(function (d) {
                var fieldName = nameMap[d.field] || d.field;
                var input = form.querySelector('[name="' + fieldName + '"]');
                if (!input) return;
                var field = input.closest(".form-field");
                if (!field) return;
                field.classList.add("is-invalid");
                var errorEl = field.querySelector(".field-error");
                if (errorEl) errorEl.textContent = d.message;
                input.setAttribute("aria-invalid", "true");
                if (!firstInvalidInput) firstInvalidInput = input;
            });
            return firstInvalidInput;
        }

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
                validateField(field, fieldContext(field, input));
            });
            input.addEventListener("input", function () {
                if (field.classList.contains("is-invalid")) {
                    validateField(field, fieldContext(field, input));
                }
            });
            input.addEventListener("change", function () {
                if (field.classList.contains("is-invalid")) {
                    validateField(field, fieldContext(field, input));
                }
            });
        });

        form.addEventListener("submit", function (e) {
            e.preventDefault();

            var allValid = true;
            var firstInvalid = null;

            fields.forEach(function (field) {
                var input = field.querySelector("input, select, textarea");
                if (!input) return; // wrapper-only fields (submit button) need no validation
                var ok = validateField(field, fieldContext(field, input));
                if (!ok && allValid) {
                    firstInvalid = input;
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
              if (!input || !input.name) return;

              var fieldNameMap = {
              area: "locality",
              date: "preferredDate",
              time: "preferredTime",
    };

                var apiFieldName = fieldNameMap[input.name] || input.name;
                 // V4-PB: the two property-type radios share the name
                 // "mode" — collect the CHECKED value, never the first.
                 if (input.type === "radio") {
                     data[apiFieldName] = selectedMode();
                     return;
                 }
                 data[apiFieldName] = input.value.trim();
    });

            // V4-PB: organization fields exist in the DOM even when hidden.
            // A residential submission must never carry them (the backend
            // rejects that combination) — strip them explicitly.
            if (selectedMode() !== "commercial") {
                delete data.orgType;
                delete data.orgName;
                delete data.orgContactName;
                // Phase B+: units count is commercial-only.
                delete data.unitsCount;
            } else {
                // Phase B+: residential property type is Home/Bungalow-only.
                delete data.propertyType;
                // Optional contact person: an empty value stays absent.
                if (!data.orgContactName) delete data.orgContactName;
                // Optional units count: an empty value stays absent.
                if (!data.unitsCount) delete data.unitsCount;
            }
            // Optional residential property type: an empty selection stays absent.
            if (!data.propertyType) delete data.propertyType;

            var submitBtn = form.querySelector('button[type="submit"]');
            var btnLabel = submitBtn ? submitBtn.textContent : "";
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.textContent = "Sending…";
            }
            setFormError("");
            if (success) success.classList.remove("is-visible");

            function finishRequest() {
                suppressBlurUntil = Date.now() + 300;
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = btnLabel;
                }
            }

            submitEnquiry(data)
                .then(function (result) {
                    finishRequest();

                    if (result.ok && result.body && result.body.success) {
                        form.reset();
                        fields.forEach(function (field) {
                            field.classList.remove("is-invalid");
                        });
                        // V4-PB: form.reset() restores the checked radio to
                        // the residential default — keep the UI in step.
                        updateModeUI();
                        var ref =
                            result.body.booking && result.body.booking.id
                                ? " Reference #" + result.body.booking.id + "."
                                : "";
                        showSuccess(
                            "<strong>Booking enquiry received.</strong>" +
                                "<p>" +
                                (result.body.message ||
                                    "Our team will contact you to confirm the appointment.") +
                                ref +
                               " Your enquiry status is <strong>pending</strong> until the team confirms it — this message does not confirm an appointment.</p>"
                                  );
                        return;
                    }

                    if (
                        result.body &&
                        result.body.error &&
                        result.body.error.code === "VALIDATION_ERROR" &&
                        result.body.error.details
                    ) {
                        var first = applyServerErrorDetails(
                            result.body.error.details
                        );
                        setFormError(
                            "Please correct the highlighted fields and try again."
                        );
                        if (first) first.focus();
                        return;
                    }

                    setFormError(
                        "The booking service reported a problem (error " +
                            result.status +
                            "). Your enquiry was NOT sent. Please try again shortly."
                    );
                })
                .catch(function () {
                    finishRequest();
                    setFormError(
                        "The booking service could not be reached, so your enquiry was NOT sent. Please check your connection and try again."
                    );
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
        initSplash();
        initMobileNav();
        initFooterYear();
        initEnquiryForm();
        initFaq();
    });
})();
