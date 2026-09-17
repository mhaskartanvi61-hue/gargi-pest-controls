/* ============================================================================
   Gargi Pest Controls — V4-P4 customer receipt page.
   Loaded by invoice.html?token=<receiptToken>.

   The receipt token is the ONLY credential here: 256 bits of CSPRNG issued
   server-side at invoice creation. No admin login exists on this page and
   none is required.

   Security rules enforced in this file:
     - ALL rendering uses textContent/createElement (no innerHTML) — XSS-safe.
     - Amounts are DISPLAY-ONLY from the server response (integer paise);
       nothing is calculated or submitted from here.
     - The token is read once from the URL and stripped from the visible URL
       with history.replaceState where supported; it is never logged.
     - Read-only page: there is nothing to submit — a receipt has no actions.
   ========================================================================== */
(function () {
    "use strict";

    var API_BASE = window.GPC_API_BASE_URL || "";

    var els = {};

    function cacheElements() {
        var ids = [
            "receipt-state", "receipt-state-message",
            "receipt-document",
            "receipt-number", "receipt-status",
            "receipt-issue-date",
            "receipt-row-subtotal", "receipt-subtotal",
            "receipt-row-discount", "receipt-discount",
            "receipt-row-tax", "receipt-tax",
            "receipt-currency", "receipt-total",
            "receipt-payment-reference",
            "receipt-error",
            "receipt-print-btn",
        ];
        ids.forEach(function (id) {
            els[id.replace(/-([a-z0-9])/g, function (_, c) { return c.toUpperCase(); })] =
                document.getElementById(id);
        });
    }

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
            /* Non-fatal — functionality unchanged. */
        }
    }

    function paiseToRupees(paise) {
        var n = typeof paise === "number" ? paise : Number(paise);
        if (!Number.isFinite(n)) return "—";
        return (n / 100).toFixed(2);
    }

    function showState(message, isError) {
        if (els.receiptDocument) els.receiptDocument.hidden = true;
        if (els.receiptState) {
            els.receiptState.hidden = false;
            if (els.receiptStateMessage) {
                els.receiptStateMessage.textContent = message || "";
                els.receiptStateMessage.classList.toggle("quote-state__message--error", !!isError);
            }
        }
    }

    function renderReceipt(inv) {
        if (els.receiptState) els.receiptState.hidden = true;
        if (els.receiptDocument) els.receiptDocument.hidden = false;

        if (els.receiptNumber) els.receiptNumber.textContent = inv.invoiceNumber || "";
        if (els.receiptStatus) els.receiptStatus.textContent = inv.status === "paid" ? "Paid" : String(inv.status || "");
        if (els.receiptIssueDate) els.receiptIssueDate.textContent = inv.issueDate || "—";

        // Display-only amounts, straight from the server payload.
        if (els.receiptSubtotal) els.receiptSubtotal.textContent = "₹ " + paiseToRupees(inv.subtotalPaise);
        if (els.receiptRowDiscount) els.receiptRowDiscount.hidden = !(inv.discountPaise > 0);
        if (els.receiptDiscount) els.receiptDiscount.textContent = "− ₹ " + paiseToRupees(inv.discountPaise);
        if (els.receiptRowTax) els.receiptRowTax.hidden = !(inv.taxPaise > 0);
        if (els.receiptTax) els.receiptTax.textContent = "₹ " + paiseToRupees(inv.taxPaise);
        if (els.receiptTotal) els.receiptTotal.textContent = "₹ " + paiseToRupees(inv.totalPaise);
        if (els.receiptCurrency) els.receiptCurrency.textContent = inv.currency || "INR";

        if (els.receiptPaymentReference) {
            els.receiptPaymentReference.textContent = inv.paymentReference
                ? "Payment reference: " + inv.paymentReference
                : "Payment reference: —";
        }
    }

    function loadReceipt(token) {
        showState("Loading your receipt…", false);
        fetch(API_BASE + "/api/invoices/" + encodeURIComponent(token))
            .then(function (res) {
                return res
                    .json()
                    .catch(function () { return null; })
                    .then(function (data) { return { status: res.status, ok: res.ok, data: data }; });
            })
            .then(function (res) {
                if (res.ok && res.data && res.data.success && res.data.invoice) {
                    renderReceipt(res.data.invoice);
                    return;
                }
                if (res.status === 404) {
                    showState("Receipt not found. Please check the link you received — it may be incomplete or no longer valid.", true);
                } else if (res.status >= 500) {
                    showState("The server had a problem loading your receipt. Please try again shortly.", true);
                } else {
                    showState("Something went wrong loading your receipt. Please try again.", true);
                }
            })
            .catch(function () {
                showState("Network problem — please check your connection and try again.", true);
            });
    }

    function init() {
        cacheElements();

        // Read the token BEFORE scrubbing it from the address bar.
        var token = readTokenFromLocation();
        scrubTokenFromUrl();
        if (!token) {
            showState("Receipt not found. Please use the link you received from Gargi Pest Controls.", true);
            return;
        }

        if (els.receiptPrintBtn) {
            els.receiptPrintBtn.addEventListener("click", function () { window.print(); });
        }

        loadReceipt(token);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
