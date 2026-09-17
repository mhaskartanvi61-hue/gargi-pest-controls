/* ============================================================================
   Gargi Pest Controls — V4-P3 customer quotation page.
   Loaded by quotation.html?token=<publicToken>.

   The public token is the ONLY credential here: 256 bits of CSPRNG issued
   server-side when the admin sends the quotation. No admin login exists on
   this page and none is required.

   Security rules enforced in this file:
     - ALL rendering uses textContent/createElement (no innerHTML with
       server data) — XSS-safe by construction.
     - Totals are DISPLAY-ONLY: the amounts come from the server response
       (integer paise). Nothing is calculated or submitted from here.
     - The token is read once from the URL; it is never logged, never sent
       anywhere except the quotation endpoints, and is stripped from the
       visible URL with history.replaceState where supported.
     - Buttons are disabled while a request is in flight (duplicate
       submissions cannot fire) and after a terminal state is reached.
   ========================================================================== */
(function () {
    "use strict";

    var API_BASE = window.GPC_API_BASE_URL || "";

    /* ---------- token handling ---------- */

    function readTokenFromLocation() {
        var params = new URLSearchParams(window.location.search);
        var token = params.get("token");
        if (!token) return null;
        // Same shape the server validates: URL-safe Base64, 40–86 chars.
        return /^[A-Za-z0-9_-]{40,86}$/.test(token) ? token : null;
    }

    function scrubTokenFromUrl() {
        if (!window.history || !window.history.replaceState) return;
        try {
            window.history.replaceState({}, document.title, window.location.pathname);
        } catch (err) {
            /* Non-fatal: some environments restrict replaceState. The token
               simply remains in the address bar; functionality is unchanged. */
        }
    }

    /* ---------- element caching ---------- */

    var els = {};

    function cacheElements() {
        var ids = [
            "quote-state", "quote-state-message",
            "quote-document",
            "quote-number", "quote-status",
            "quote-issue-date", "quote-valid-until",
            "quote-expired-note",
            "cust-row-name", "quote-customer-name",
            /* V4-PB: organization rows (commercial bookings only). */
            "cust-row-org-name", "quote-customer-org-name",
            "cust-row-org-type", "quote-customer-org-type",
            "cust-row-org-contact", "quote-customer-org-contact",
            "cust-row-area", "quote-customer-area",
            "cust-row-email", "quote-customer-email",
            "svc-block", "svc-row-name", "quote-service-name",
            "svc-row-area", "quote-service-area",
            "svc-row-count", "quote-service-count",
            "cust-row-address", "quote-customer-address",
            "cust-row-phone", "quote-customer-phone",
            "quote-subject",
            "q-reg", "q-contact",
            "quote-items",
            "quote-row-subtotal", "quote-subtotal",
            "quote-row-discount", "quote-discount",
            "quote-row-tax", "quote-tax",
            "quote-currency", "quote-total",
            "quote-inwords", "quote-words",
            "quote-actions", "accept-btn", "reject-btn",
            "quote-result", "quote-error",
            "print-btn",
            "quote-success", "quote-success-title", "quote-success-message",
            "success-print-btn",
            "accept-modal", "accept-modal-error", "accept-cancel", "accept-confirm",
            "reject-modal", "reject-modal-error", "reject-cancel", "reject-confirm",
            "reject-reason",
            /* V4-P6 payment actions */
            "payment-actions", "pay-now-link",
            "payment-completed", "view-receipt-link",
            "success-payment-actions", "success-pay-now-link",
        ];
        ids.forEach(function (id) {
            els[id.replace(/-([a-z0-9])/g, function (_, c) { return c.toUpperCase(); })] =
                document.getElementById(id);
        });
    }

    /* ---------- formatting helpers (display only) ---------- */

    function paiseToRupees(paise) {
        var n = typeof paise === "number" ? paise : Number(paise);
        if (!Number.isFinite(n)) return "—";
        return (n / 100).toFixed(2);
    }

    /* Display-only grouped rupee string for the printed document (₹ 5,000.00). */
    function formatINR(paise) {
        var api = window.GPCAmountInWords || {};
        if (typeof api.formatINR !== "function") return paiseToRupees(paise);
        return api.formatINR(paise);
    }

    function formatDate(value) {
        if (!value) return "—";
        // Server dates are YYYY-MM-DD; displayed professionally as DD/MM/YYYY
        // (display-only transform — the authoritative value is untouched).
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
        return m ? m[3] + "/" + m[2] + "/" + m[1] : String(value);
    }

    var STATUS_LABELS = {
        draft: "Draft",
        sent: "Awaiting your response",
        accepted: "Accepted",
        rejected: "Rejected",
        expired: "Expired",
        cancelled: "Cancelled",
    };

    function statusLabel(status) {
        return STATUS_LABELS[status] || (status ? String(status) : "—");
    }

    function textEl(tag, className, textValue) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (textValue !== undefined && textValue !== null) {
            node.textContent = String(textValue);
        }
        return node;
    }

    /* ---------- state rendering ---------- */

    function showState(message) {
        if (els.quoteDocument) els.quoteDocument.hidden = true;
        if (els.quoteSuccess) els.quoteSuccess.hidden = true;
        if (els.quoteState) {
            els.quoteState.hidden = false;
            if (els.quoteStateMessage) els.quoteStateMessage.textContent = message || "";
        }
    }

    function showError(message) {
        if (els.quoteDocument) els.quoteDocument.hidden = true;
        if (els.quoteState) {
            els.quoteState.hidden = false;
            if (els.quoteStateMessage) {
                els.quoteStateMessage.textContent = message || "";
                els.quoteStateMessage.classList.add("quote-state__message--error");
            }
        }
    }

    function showSuccessPanel(title, message) {
        if (els.quoteDocument) els.quoteDocument.hidden = true;
        if (els.quoteState) els.quoteState.hidden = true;
        if (els.quoteSuccess) {
            if (els.quoteSuccessTitle) els.quoteSuccessTitle.textContent = title;
            if (els.quoteSuccessMessage) els.quoteSuccessMessage.textContent = message;
            if (els.successPaymentActions) els.successPaymentActions.hidden = true;
            els.quoteSuccess.hidden = false;
        }
    }

    /* ---------- quotation rendering ---------- */

    var SERVICE_NAMES = {
        general: "General Pest Control",
        cockroach: "Cockroach Control",
        termite: "Termite Control",
        rodent: "Rodent Control",
        mosquito: "Mosquito Control",
        ant: "Ant Control",
        bedbug: "Bed Bug Control",
        commercial: "Commercial Pest Control",
        other: "Pest Control Services",
    };

    function serviceName(code) {
        return SERVICE_NAMES[code] || "Pest Control Services";
    }

    /* V4-PB: premises-type labels (mirror the backend ORG_TYPES domain). */
    function orgTypeLabel(orgType) {
        var labels = {
            building: "Building",
            society: "Housing Society",
            school: "School / Educational Institution",
            company: "Company / Office",
            other: "Other Organization",
        };
        return labels[orgType] || String(orgType);
    }

    function renderItems(items, area) {
        var tbody = els.quoteItems;
        if (!tbody) return;
        tbody.textContent = "";
        (items || []).forEach(function (item) {
            var tr = document.createElement("tr");
            tr.appendChild(textEl("td", "", item.description));
            tr.appendChild(textEl("td", "", area || ""));
            tr.appendChild(textEl("td", "num", String(item.quantity)));
            tr.appendChild(textEl("td", "num", formatINR(item.lineTotalPaise)));
            tbody.appendChild(tr);
        });
        if ((items || []).length === 0) {
            var tr = document.createElement("tr");
            tr.appendChild(textEl("td", "", "No line items on this quotation."));
            tbody.appendChild(tr);
        }
    }

    function renderQuotation(q, opts) {
        var o = opts || {};
        if (els.quoteState) els.quoteState.hidden = true;
        // V4-P6: during the post-accept background refresh the success panel
        // stays front-and-center; the document is refreshed but NOT un-hidden.
        if (els.quoteDocument && !o.suppressDocument) els.quoteDocument.hidden = false;

        if (els.quoteNumber) els.quoteNumber.textContent = q.quotationNumber || "";
        if (els.quoteStatus) {
            els.quoteStatus.textContent = statusLabel(q.status);
            els.quoteStatus.className = "quote-status quote-status--" + String(q.status || "unknown");
        }
        if (els.quoteIssueDate) els.quoteIssueDate.textContent = formatDate(q.issueDate);
        if (els.quoteValidUntil) els.quoteValidUntil.textContent = formatDate(q.validUntil);

        // Expiry: the server is the authority (it refuses accept/reject on
        // expired quotations); this note is display-only.
        if (els.quoteExpiredNote) els.quoteExpiredNote.hidden = !q.isExpired;

        // Conditional customer-details rows — one row per field that actually
        // exists; missing fields render nothing (never undefined/null/empty
        // labels). V4-PB: commercial bookings additionally show the
        // organization / building / society details ahead of the person rows;
        // residential bookings (the default) render exactly as before.
        var c = q.customer || {};
        var orgPairs = [
            ["custRowOrgName", "quoteCustomerOrgName", c.orgName],
            ["custRowOrgType", "quoteCustomerOrgType", c.orgType ? orgTypeLabel(c.orgType) : ""],
            ["custRowOrgContact", "quoteCustomerOrgContact", c.orgContactName],
        ];
        orgPairs.forEach(function (pair) {
            var row = els[pair[0]];
            var valEl = els[pair[1]];
            var has = !!(pair[2] && String(pair[2]).length > 0);
            if (row) row.hidden = !has;
            if (has && valEl) valEl.textContent = String(pair[2]);
        });
        var rowPairs = [
            ["custRowName", "quoteCustomerName", c.name],
            ["custRowArea", "quoteCustomerArea", c.locality],
            ["custRowAddress", "quoteCustomerAddress", [c.address, [c.city, c.pincode].filter(Boolean).join(" - ")].filter(function (p) { return p; }).join(", ")],
            ["custRowPhone", "quoteCustomerPhone", c.phone],
            ["custRowEmail", "quoteCustomerEmail", c.email],
        ];
        var anyCustomerRow = false;
        rowPairs.forEach(function (pair) {
            var row = els[pair[0]];
            var valEl = els[pair[1]];
            var has = !!(pair[2] && String(pair[2]).length > 0);
            if (row) row.hidden = !has;
            if (has && valEl) valEl.textContent = String(pair[2]);
            if (has) anyCustomerRow = true;
        });
        // The whole block collapses when the booking has no usable fields.
        var custBlock = document.querySelector(".q-cust");
        if (custBlock) custBlock.hidden = !anyCustomerRow;

        // Service Details summary — all values from the booking's actual data.
        // Missing pieces collapse their row; the block hides when empty.
        var svcName = serviceName(q.customer && q.customer.service);
        var totalServices = (q.items || []).reduce(function (sum, it) {
            var n = Number(it.quantity);
            return sum + (Number.isFinite(n) ? n : 0);
        }, 0);
        var svcRows = [
            ["svcRowName", "quoteServiceName", svcName],
            ["svcRowArea", "quoteServiceArea", c.locality],
            ["svcRowCount", "quoteServiceCount", totalServices > 0 ? String(totalServices) : ""],
        ];
        var anySvcRow = false;
        svcRows.forEach(function (pair) {
            var row = els[pair[0]];
            var valEl = els[pair[1]];
            var has = !!(pair[2] && String(pair[2]).length > 0);
            if (row) row.hidden = !has;
            if (has && valEl) valEl.textContent = String(pair[2]);
            if (has) anySvcRow = true;
        });
        var svcBlock = els.svcBlock;
        if (svcBlock) svcBlock.hidden = !anySvcRow;

        // Subject: service + area/premises from the booking's actual data.
        if (els.quoteSubject) {
            els.quoteSubject.textContent = "Quotation for " + svcName + " Service" +
                (c.locality ? " for " + c.locality + " Premises" : "");
        }

        // Letterhead contact/registration — only configured values are shown.
        var cfg = window.GPC_QUOTATION_BUSINESS || {};
        if (els.qReg) {
            els.qReg.hidden = !cfg.registration;
            if (cfg.registration) els.qReg.textContent = cfg.registration;
        }
        if (els.qContact) {
            var contacts = [cfg.address, cfg.phone, cfg.email, cfg.website].filter(Boolean);
            els.qContact.hidden = contacts.length === 0;
            if (contacts.length) {
                els.qContact.textContent = "";
                contacts.forEach(function (line, i) {
                    if (i > 0) els.qContact.appendChild(document.createElement("br"));
                    els.qContact.appendChild(document.createTextNode(line));
                });
            }
        }

        renderItems(q.items, c.locality);

        // Totals — display-only, straight from the server payload.
        if (els.quoteSubtotal) els.quoteSubtotal.textContent = formatINR(q.subtotalPaise);
        if (els.quoteRowDiscount) els.quoteRowDiscount.hidden = !(q.discountPaise > 0);
        if (els.quoteDiscount) els.quoteDiscount.textContent = "- " + formatINR(q.discountPaise);
        if (els.quoteRowTax) els.quoteRowTax.hidden = !(q.taxPaise > 0);
        if (els.quoteTax) els.quoteTax.textContent = formatINR(q.taxPaise);
        if (els.quoteTotal) els.quoteTotal.textContent = formatINR(q.totalPaise);
        if (els.quoteCurrency) els.quoteCurrency.textContent = q.currency || "INR";

        // Amount in words — generated from the server grand total only.
        if (els.quoteInwords && els.quoteWords) {
            var words = window.GPCAmountInWords
                ? window.GPCAmountInWords.amountInWords(q.totalPaise)
                : "";
            els.quoteInwords.hidden = !words;
            if (words) els.quoteWords.textContent = words;
        }

        // Simplified business format: customer notes and Terms & Conditions
        // are deliberately NOT rendered on the quotation document (the
        // underlying API fields remain untouched for compatibility).

        renderActions(q);
    }

    function renderActions(q) {
        var actions = els.quoteActions;
        var canRespond = q.canRespond === true;
        if (actions) actions.hidden = !canRespond;

        if (els.printBtn) els.printBtn.hidden = false;

        // V4-P6 Phase 5: post-acceptance payment surface. Driven ONLY by the
        // server payload (q.payment.*) — never inferred from client state:
        //   - accepted + payable        → [ Pay Now ] (separate pay token link)
        //   - paid + receipt available  → [ View Receipt ]
        //   - paid, receipt pending     → a safe "receipt being prepared" note
        //   - anything else             → the previous single status line
        var pay = q.payment || null;
        renderPaymentActions(pay, false);

        // Terminal/expired states: clear buttons, show a single status line.
        if (!canRespond && els.quoteResult) {
            var line = "";
            if (q.status === "accepted") {
                // V4-P6: replaced ONLY when the quotation is actually payable
                // (renderPaymentActions shows the Pay Now block instead).
                line = pay && (pay.canPay || pay.paymentCompleted)
                    ? ""
                    : "You have accepted this quotation. Our team will contact you to arrange payment and scheduling.";
            }
            else if (q.status === "rejected") line = "You declined this quotation. Thank you for letting us know.";
            else if (q.isExpired) line = "This quotation has expired. Please contact us for a fresh quotation.";
            else if (q.status === "cancelled") line = "This quotation has been cancelled by Gargi Pest Controls.";
            els.quoteResult.textContent = line;
            els.quoteResult.hidden = !line;
        }
    }

    /**
     * V4-P6: render the payment actions block (both on the document and in
     * the success panel after accepting). The pay link carries the SEPARATE
     * pay token minted server-side — the public quotation token is never
     * reused as a payment credential.
     */
    function renderPaymentActions(pay, inSuccessPanel) {
        var actionsEl = inSuccessPanel ? els.successPaymentActions : els.paymentActions;
        var payLink = inSuccessPanel ? els.successPayNowLink : els.payNowLink;
        if (!pay) {
            if (actionsEl) actionsEl.hidden = true;
            return;
        }
        if (pay.canPay && pay.payToken && payLink) {
            payLink.href = "payment.html?token=" + encodeURIComponent(pay.payToken);
            if (actionsEl) actionsEl.hidden = false;
            if (!inSuccessPanel && els.paymentCompleted) els.paymentCompleted.hidden = true;
            return;
        }
        if (actionsEl) actionsEl.hidden = true;
        if (!inSuccessPanel && els.paymentCompleted) {
            if (pay.canViewReceipt && pay.receiptToken && els.viewReceiptLink) {
                els.viewReceiptLink.href = "invoice.html?token=" + encodeURIComponent(pay.receiptToken);
                els.paymentCompleted.hidden = false;
            } else {
                els.paymentCompleted.hidden = true;
            }
        }
    }

    /* ---------- accept / reject ---------- */

    var submitting = false; // duplicate-submission guard

    function setSubmitting(isSubmitting) {
        submitting = isSubmitting;
        [els.acceptConfirm, els.rejectConfirm, els.acceptCancel, els.rejectCancel].forEach(function (b) {
            if (b) b.disabled = isSubmitting;
        });
    }

    function respond(action, body) {
        if (submitting) return;
        setSubmitting(true);

        var url = API_BASE + "/api/quotations/" + encodeURIComponent(currentToken) + "/" + action;
        fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {}),
        })
            .then(function (res) {
                return res
                    .json()
                    .catch(function () { return null; })
                    .then(function (data) { return { status: res.status, ok: res.ok, data: data }; });
            })
            .then(function (res) {
                if (res.ok && res.data && res.data.success) {
                    var accepted = action === "accept";
                    showSuccessPanel(
                        accepted ? "Quotation accepted" : "Response recorded",
                        accepted
                            ? "Thank you for accepting quotation " +
                              (res.data.quotation && res.data.quotation.quotationNumber
                                  ? res.data.quotation.quotationNumber
                                  : "") +
                              "."
                            : "You declined this quotation. Thank you for letting us know."
                    );
                    if (accepted) {
                        // V4-P6 Phase 5: after accepting, re-fetch the quotation
                        // so the server can render the authoritative payment
                        // surface (Pay Now / already-paid states) in the
                        // success panel. A failure here simply leaves the
                        // previous harmless panel text.
                        loadQuotation(currentToken, { silent: true });
                    }
                    return;
                }
                // Safe server error mapping — codes only, no raw internals.
                var code = res.data && res.data.error && res.data.error.code;
                var message;
                if (res.status === 404) {
                    message = "Quotation not found. Please check your link.";
                } else if (res.status === 410 || code === "QUOTATION_EXPIRED") {
                    message = "This quotation has expired. Please contact us for a fresh quotation.";
                } else if (code === "QUOTATION_ALREADY_ACCEPTED") {
                    message = "This quotation has already been accepted.";
                } else if (code === "QUOTATION_ALREADY_REJECTED") {
                    message = "This quotation has already been rejected.";
                } else if (code === "INVALID_STATUS_TRANSITION") {
                    message = (res.data.error && res.data.error.message) ||
                        "This quotation can no longer be responded to.";
                } else if (res.status === 400) {
                    message = "Please check your input and try again.";
                } else if (res.status >= 500) {
                    message = "The server had a problem. Please try again shortly.";
                } else {
                    message = "Something went wrong. Please try again.";
                }
                showModalError(action, message);
            })
            .catch(function () {
                showModalError(action, "Network problem — please check your connection and try again.");
            })
            .then(function () {
                setSubmitting(false);
            });
    }

    function showModalError(action, message) {
        var box = action === "accept" ? els.acceptModalError : els.rejectModalError;
        if (!box) return;
        box.textContent = message;
        box.hidden = false;
    }

    function clearModalError(action) {
        var box = action === "accept" ? els.acceptModalError : els.rejectModalError;
        if (!box) return;
        box.textContent = "";
        box.hidden = true;
    }

    function closeModal(modal) {
        if (modal) modal.hidden = true;
    }

    /* ---------- init ---------- */

    var currentToken = null;

    function loadQuotation(token, options) {
        var opts = options || {};
        if (!opts.silent) showState("Loading your quotation…");
        fetch(API_BASE + "/api/quotations/" + encodeURIComponent(token))
            .then(function (res) {
                return res
                    .json()
                    .catch(function () { return null; })
                    .then(function (data) { return { status: res.status, ok: res.ok, data: data }; });
            })
            .then(function (res) {
                if (res.ok && res.data && res.data.success && res.data.quotation) {
                    var q = res.data.quotation;
                    if (opts.silent && els.quoteSuccess && !els.quoteSuccess.hidden) {
                        // V4-P6: success panel is showing (just accepted) —
                        // refresh data + payment actions in the panel only.
                        renderQuotation(q, { suppressDocument: true });
                        renderPaymentActions(q.payment || null, true);
                    } else {
                        renderQuotation(q);
                    }
                    return;
                }
                if (opts.silent) return; // background refresh — keep current UI
                if (res.status === 404) {
                    showError("Quotation not found. Please check the link you received — it may be incomplete or no longer valid.");
                } else if (res.status >= 500) {
                    showError("The server had a problem loading your quotation. Please try again shortly.");
                } else {
                    showError("Something went wrong loading your quotation. Please try again.");
                }
            })
            .catch(function () {
                showError("Network problem — please check your connection and try again.");
            });
    }

    function init() {
        cacheElements();

        // Read the token BEFORE scrubbing it from the address bar.
        currentToken = readTokenFromLocation();
        scrubTokenFromUrl();
        if (!currentToken) {
            showError("Quotation not found. Please use the link you received from Gargi Pest Controls.");
            return;
        }

        // Confirmation dialogs.
        if (els.acceptBtn) {
            els.acceptBtn.addEventListener("click", function () {
                clearModalError("accept");
                if (els.acceptModal) els.acceptModal.hidden = false;
            });
        }
        if (els.rejectBtn) {
            els.rejectBtn.addEventListener("click", function () {
                clearModalError("reject");
                if (els.rejectReason) els.rejectReason.value = "";
                if (els.rejectModal) els.rejectModal.hidden = false;
            });
        }
        if (els.acceptCancel) {
            els.acceptCancel.addEventListener("click", function () {
                closeModal(els.acceptModal);
            });
        }
        if (els.rejectCancel) {
            els.rejectCancel.addEventListener("click", function () {
                closeModal(els.rejectModal);
            });
        }
        if (els.acceptConfirm) {
            els.acceptConfirm.addEventListener("click", function () {
                clearModalError("accept");
                respond("accept");
            });
        }
        if (els.rejectConfirm) {
            els.rejectConfirm.addEventListener("click", function () {
                clearModalError("reject");
                var reason = els.rejectReason ? els.rejectReason.value.trim() : "";
                // Optional reason, max 500 chars — mirrored server-side by Zod.
                if (reason.length > 500) {
                    showModalError("reject", "Reason must be 500 characters or fewer.");
                    return;
                }
                respond("reject", reason ? { reason: reason } : {});
            });
        }

        // Backdrop + Escape close the confirm dialogs.
        ["acceptModal", "rejectModal"].forEach(function (key) {
            var modal = els[key];
            if (!modal) return;
            modal.addEventListener("click", function (ev) {
                if (ev.target && ev.target.classList && ev.target.classList.contains("quote-modal__backdrop")) {
                    closeModal(modal);
                }
            });
        });
        document.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape") {
                closeModal(els.acceptModal);
                closeModal(els.rejectModal);
            }
        });

        // Print (display-only print of the already-rendered document).
        [els.printBtn, els.successPrintBtn].forEach(function (btn) {
            if (btn) btn.addEventListener("click", function () { window.print(); });
        });

        loadQuotation(currentToken);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
