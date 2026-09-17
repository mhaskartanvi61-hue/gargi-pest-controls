/* ============================================================================
   Gargi Pest Controls — V4-P6 customer payment page.
   Loaded by payment.html?token=<payToken>.

   The pay token is the ONLY credential here: 256 bits of CSPRNG issued
   server-side (a SEPARATE credential from the quotation-view token). No
   admin login exists on this page and none is required.

   Security rules enforced in this file:
     - ALL rendering uses textContent/createElement (no innerHTML) — XSS-safe.
     - Amounts are DISPLAY-ONLY from the server response (integer paise).
       Nothing is calculated here and no amount is ever submitted: the order
       request carries ONLY the pay token, and Razorpay is opened with the
       SERVER-returned order amount/key — never a browser-derived value.
     - The token is read once from the URL, stripped from the visible URL,
       and never logged or sent anywhere except the payment endpoints.
     - A duplicate-submission guard disables Pay Now while checkout/verify
       is in flight (double-clicks and refreshes cannot create extra orders —
       the server additionally reuses the same open order).
     - Payment success is NEVER trusted from the client: the handler only
       calls the server verify endpoint; the server's guarded, signature-
       verified transition is the sole authority.
   ========================================================================== */
(function () {
    "use strict";

    var API_BASE = window.GPC_API_BASE_URL || "";

    var els = {};

    function cacheElements() {
        var ids = [
            "payment-state", "payment-state-message",
            "payment-document",
            "payment-quotation-number", "payment-status",
            "pay-row-service", "payment-service",
            "pay-row-area", "payment-area",
            "pay-row-count", "payment-count",
            "pay-row-valid", "payment-valid-until",
            "pay-row-subtotal", "payment-subtotal",
            "pay-row-discount", "payment-discount",
            "pay-row-tax", "payment-tax",
            "payment-currency", "payment-total",
            "payment-actions", "pay-now-btn",
            "payment-completed", "view-receipt-link",
            "payment-note", "payment-error",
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

    /* ---------- formatting helpers (display only) ---------- */

    function paiseToRupees(paise) {
        var n = typeof paise === "number" ? paise : Number(paise);
        if (!Number.isFinite(n)) return "—";
        return (n / 100).toFixed(2);
    }

    function formatDate(value) {
        if (!value) return "—";
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
        return m ? m[3] + "/" + m[2] + "/" + m[1] : String(value);
    }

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

    /* ---------- state rendering ---------- */

    function showState(message, isError) {
        if (els.paymentDocument) els.paymentDocument.hidden = true;
        if (els.paymentState) {
            els.paymentState.hidden = false;
            if (els.paymentStateMessage) {
                els.paymentStateMessage.textContent = message || "";
                els.paymentStateMessage.classList.toggle("quote-state__message--error", !!isError);
            }
        }
    }

    function showError(message) {
        if (els.paymentError) {
            els.paymentError.textContent = message;
            els.paymentError.hidden = false;
        }
    }

    function clearError() {
        if (els.paymentError) {
            els.paymentError.textContent = "";
            els.paymentError.hidden = true;
        }
    }

    function showNote(message) {
        if (els.paymentNote) {
            els.paymentNote.textContent = message;
            els.paymentNote.hidden = false;
        }
    }

    /* ---------- context rendering ---------- */

    var currentToken = null;

    function renderContext(p) {
        if (els.paymentState) els.paymentState.hidden = true;
        if (els.paymentDocument) els.paymentDocument.hidden = false;

        if (els.paymentQuotationNumber) {
            els.paymentQuotationNumber.textContent = p.quotationNumber || "";
        }
        if (els.paymentStatus) {
            var label = p.canViewReceipt ? "Paid"
                : p.paymentStatus === "paid" ? "Paid"
                : p.status === "accepted" ? "Accepted"
                : String(p.status || "");
            els.paymentStatus.textContent = label;
        }

        // Safe service details — rows collapse when the field is absent.
        var rows = [
            ["payRowService", "paymentService", p.service ? serviceName(p.service) : ""],
            ["payRowArea", "paymentArea", p.area || ""],
            ["payRowCount", "paymentCount", p.numberOfServices ? String(p.numberOfServices) : ""],
            ["payRowValid", "paymentValidUntil", formatDate(p.validUntil)],
        ];
        rows.forEach(function (pair) {
            var row = els[pair[0]];
            var valEl = els[pair[1]];
            var has = !!(pair[2] && String(pair[2]).length > 0);
            if (row) row.hidden = !has;
            if (has && valEl) valEl.textContent = String(pair[2]);
        });

        // Amounts — display-only, straight from the server payload.
        if (els.paymentSubtotal) els.paymentSubtotal.textContent = "₹ " + paiseToRupees(p.subtotalPaise);
        if (els.payRowDiscount) els.payRowDiscount.hidden = !(p.discountPaise > 0);
        if (els.paymentDiscount) els.paymentDiscount.textContent = "− ₹ " + paiseToRupees(p.discountPaise);
        if (els.payRowTax) els.payRowTax.hidden = !(p.taxPaise > 0);
        if (els.paymentTax) els.paymentTax.textContent = "₹ " + paiseToRupees(p.taxPaise);
        if (els.paymentTotal) els.paymentTotal.textContent = "₹ " + paiseToRupees(p.totalPaise);
        if (els.paymentCurrency) els.paymentCurrency.textContent = p.currency || "INR";

        // Exactly one action state (server-decided flags; never inferred here).
        if (p.canViewReceipt && els.viewReceiptLink) {
            if (els.paymentActions) els.paymentActions.hidden = true;
            if (els.paymentCompleted) {
                els.paymentCompleted.hidden = false;
                els.viewReceiptLink.href = "invoice.html?token=" + encodeURIComponent(p.receiptToken);
            }
            return;
        }
        if (els.paymentCompleted) els.paymentCompleted.hidden = true;

        if (p.canPay) {
            if (els.paymentActions) els.paymentActions.hidden = false;
        } else {
            if (els.paymentActions) els.paymentActions.hidden = true;
            if (p.paymentStatus === "paid") {
                showNote("Payment completed. Your receipt is being prepared — please check back shortly.");
            } else if (p.isExpired) {
                showNote("This quotation has expired. Please contact us for a fresh quotation.");
            } else {
                showNote("This quotation is not payable in its current state.");
            }
        }
    }

    /* ---------- Razorpay TEST checkout ---------- */

    var paying = false; // duplicate-submission guard

    function setPaying(isPaying) {
        paying = isPaying;
        if (els.payNowBtn) els.payNowBtn.disabled = isPaying;
    }

    function loadCheckoutScript() {
        return new Promise(function (resolve, reject) {
            if (window.Razorpay) return resolve();
            var s = document.createElement("script");
            s.src = "https://checkout.razorpay.com/v1/checkout.js";
            s.onload = function () { resolve(); };
            s.onerror = function () { reject(new Error("checkout-load-failed")); };
            document.head.appendChild(s);
        });
    }

    function verifyOnServer(orderId, razorpayPaymentId, razorpaySignature) {
        return fetch(API_BASE + "/api/payments/quotations/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                payToken: currentToken,
                orderId: orderId,
                paymentId: razorpayPaymentId,
                signature: razorpaySignature,
            }),
        })
            .then(function (res) {
                return res
                    .json()
                    .catch(function () { return null; })
                    .then(function (data) { return { status: res.status, ok: res.ok, data: data }; });
            });
    }

    function refreshContext() {
        return fetch(API_BASE + "/api/quotations/pay/" + encodeURIComponent(currentToken))
            .then(function (res) {
                return res
                    .json()
                    .catch(function () { return null; })
                    .then(function (data) { return { status: res.status, ok: res.ok, data: data }; });
            })
            .then(function (res) {
                if (res.ok && res.data && res.data.success && res.data.payment) {
                    renderContext(res.data.payment);
                }
            })
            .catch(function () { /* context refresh is best-effort */ });
    }

    function onCheckoutSuccess(result) {
        clearError();
        setPaying(false);
        if (result && result.razorpay_signature) {
            // Server verifies signature + amount + quotation linkage; the UI
            // only ever reflects the SERVER's verdict.
            verifyOnServer(result.razorpay_order_id, result.razorpay_payment_id, result.razorpay_signature)
                .then(function (res) {
                    if (res.ok && res.data && res.data.success &&
                        res.data.payment && res.data.payment.status === "paid") {
                        return refreshContext().then(function () {
                            showNote("Payment successful. Thank you!");
                        });
                    }
                    // Verification refused — show a safe error, never internals.
                    showError("We could not confirm your payment. If any amount was debited it will be automatically reversed by the bank. Please contact support.");
                })
                .catch(function () {
                    showError("Network problem while confirming your payment. Please refresh this page — your payment will be shown as completed once confirmed.");
                });
        } else {
            // Checkout closed without completing (dismissed modal etc.).
            showNote("Payment was not completed. You can try again any time before the quotation expires.");
        }
    }

    function startPayment(context) {
        if (paying) return;
        clearError();
        setPaying(true);

        // 1. Ask the SERVER for the order — the body carries ONLY the token.
        fetch(API_BASE + "/api/payments/quotations/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ payToken: currentToken }),
        })
            .then(function (res) {
                return res
                    .json()
                    .catch(function () { return null; })
                    .then(function (data) { return { status: res.status, ok: res.ok, data: data }; });
            })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success || !res.data.order) {
                    setPaying(false);
                    var code = res.data && res.data.error && res.data.error.code;
                    var message;
                    if (res.status === 404) {
                        message = "Payment link not found. Please use the link you received from Gargi Pest Controls.";
                    } else if (code === "PAYMENT_ALREADY_COMPLETED") {
                        message = "Payment has already been completed for this quotation.";
                        return refreshContext().then(function () { showError(message); });
                    } else if (code === "QUOTATION_EXPIRED") {
                        message = "This quotation has expired. Please contact us for a fresh quotation.";
                    } else if (code === "QUOTATION_NOT_PAYABLE") {
                        message = "This quotation is not payable in its current state.";
                    } else if (code === "PAYMENT_NOT_CONFIGURED") {
                        message = "Online payment is temporarily unavailable. Please contact us to arrange payment.";
                    } else if (res.status >= 500) {
                        message = "The server had a problem starting your payment. Please try again shortly.";
                    } else {
                        message = "We could not start your payment. Please try again.";
                    }
                    showError(message);
                    return;
                }

                // 2. Open Razorpay with the SERVER-returned order + key id.
                //    No amount or currency from the browser.
                return loadCheckoutScript().then(function () {
                    var order = res.data.order;
                    /* global Razorpay */
                    var checkout = new window.Razorpay({
                        key: order.keyId, // TEST key id from the server response
                        order_id: order.orderId,
                        amount: order.amountPaise, // server-derived, display-consistency only
                        currency: order.currency,
                        name: "Gargi Pest Controls",
                        description: "Quotation " + (context && context.quotationNumber ? context.quotationNumber : ""),
                        theme: { color: "#176B3A" },
                        handler: onCheckoutSuccess,
                        modal: {
                            ondismiss: function () {
                                setPaying(false);
                                showNote("Payment was cancelled. You can try again any time before the quotation expires.");
                            },
                        },
                    });
                    checkout.on("payment.failed", function () {
                        setPaying(false);
                        showError("Your payment attempt failed. No amount has been charged. You can try again.");
                    });
                    checkout.open();
                }).catch(function () {
                    setPaying(false);
                    showError("We could not load the payment window. Please check your connection and try again.");
                });
            })
            .catch(function () {
                setPaying(false);
                showError("Network problem — please check your connection and try again.");
            });
    }

    /* ---------- init ---------- */

    function loadContext(token) {
        showState("Loading your payment…", false);
        fetch(API_BASE + "/api/quotations/pay/" + encodeURIComponent(token))
            .then(function (res) {
                return res
                    .json()
                    .catch(function () { return null; })
                    .then(function (data) { return { status: res.status, ok: res.ok, data: data }; });
            })
            .then(function (res) {
                if (res.ok && res.data && res.data.success && res.data.payment) {
                    renderContext(res.data.payment);
                    return;
                }
                if (res.status === 404) {
                    showState("Payment not found. Please use the link you received from Gargi Pest Controls.", true);
                } else if (res.status >= 500) {
                    showState("The server had a problem loading your payment. Please try again shortly.", true);
                } else {
                    showState("Something went wrong loading your payment. Please try again.", true);
                }
            })
            .catch(function () {
                showState("Network problem — please check your connection and try again.", true);
            });
    }

    function init() {
        cacheElements();

        // Read the token BEFORE scrubbing it from the address bar.
        currentToken = readTokenFromLocation();
        scrubTokenFromUrl();
        if (!currentToken) {
            showState("Payment not found. Please use the link you received from Gargi Pest Controls.", true);
            return;
        }

        if (els.payNowBtn) {
            els.payNowBtn.addEventListener("click", function () {
                if (paying) return;
                loadContext(currentToken); // refresh flags first (already-paid guard)
                startPayment({ quotationNumber: (els.paymentQuotationNumber && els.paymentQuotationNumber.textContent) || "" });
            });
        }

        loadContext(currentToken);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
