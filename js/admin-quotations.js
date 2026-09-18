/* ============================================================================
   Gargi Pest Controls — V4-P2 admin quotation management (internal UI only).
   Uses the protected V4-P2 endpoints:
     POST  /api/admin/quotations            (create draft)
     GET   /api/admin/quotations            (list, filters, pagination)
     GET   /api/admin/quotations/:id        (detail incl. booking info)
     PATCH /api/admin/quotations/:id        (draft-only editing)
     PATCH /api/admin/quotations/:id/status (controlled transitions)
   The backend recalculates ALL totals server-side — amounts entered here in
   rupees are converted to integer paise and sent as line items; the browser
   never dictates stored totals (the preview totals are display-only).
   All customer-controlled content is rendered with textContent (no
   innerHTML), preventing XSS.
   ========================================================================== */
(function () {
    "use strict";

    var G = window.GPCAdmin;

    var QUOTATION_STATUSES = ["draft", "sent", "accepted", "rejected", "expired", "cancelled"];

    /* Mirrors the backend transition map — the backend remains the authority;
       this only pre-filters the status select to valid next steps. */
    var QUOTATION_TRANSITIONS = {
        draft: ["sent", "cancelled"],
        sent: ["accepted", "rejected", "expired", "cancelled"],
        accepted: [],
        rejected: [],
        expired: [],
        cancelled: [],
    };

    var PAGE_SIZE = 20;

    var state = {
        status: "",
        page: 0,
        total: 0,
        totalPages: 1,
        loading: false,
    };

    var els = {};
    var currentQuotation = null;

    /* ---------- helpers ---------- */

    function safeMessageFor(err) {
        if (err && err.code === "NETWORK_ERROR") {
            return "Unable to connect to the server. Please try again.";
        }
        if (err && err.code === "SESSION_EXPIRED") {
            return "Your admin session has expired. Please log in again.";
        }
        return "Something went wrong. Please try again.";
    }

    function rupeesToPaise(value) {
        // Rupee decimal input → integer paise. Math.round guards against
        // float artifacts (12.34 * 100 = 1233.9999…). Validation of range
        // happens server-side; this is input ergonomics only.
        var n = Math.round(Number(value) * 100);
        return Number.isFinite(n) && n >= 0 ? n : -1;
    }

    function paiseToRupees(paise) {
        if (typeof paise !== "number" || isNaN(paise)) return "—";
        return (paise / 100).toFixed(2);
    }

    /* Display-only grouped rupee string for the printed document (₹ 5,000.00). */
    function formatINR(paise) {
        var api = window.GPCAmountInWords || {};
        if (typeof api.formatINR !== "function") return paiseToRupees(paise);
        return api.formatINR(paise);
    }

    function quotationStatusLabel(status) {
        var labels = {
            draft: "Draft",
            sent: "Sent",
            accepted: "Accepted",
            rejected: "Rejected",
            expired: "Expired",
            cancelled: "Cancelled",
        };
        return labels[status] || (status ? String(status) : "—");
    }

    function statusBadge(status) {
        var known = QUOTATION_STATUSES.indexOf(status) !== -1;
        var badge = G.textEl("span", "status-badge status-badge--q-" + (known ? status : "unknown"));
        badge.textContent = quotationStatusLabel(status);
        return badge;
    }

    /* ---------- Phase G3: quotation expiry visibility (display only) ----------
       The server is the expiry authority — it refuses accept/reject once
       valid_until has passed (customer-quotation.service.js). These helpers
       only surface that fact in the admin UI so staff can see a "sent but
       lapsed" quotation before the customer does.                                        */

    function todayIso() {
        var d = new Date();
        var pad = function (n) { return (n < 10 ? "0" : "") + n; };
        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    }

    function isPastDate(value) {
        if (!value) return false;
        var s = String(value).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
        return s < todayIso();
    }

    /** True only for a sent quotation whose validity window has lapsed. */
    function isEffectivelyExpired(q) {
        return q && q.status === "sent" && isPastDate(q.valid_until);
    }

    /** A small "Expired" flag node, or null when the quotation is still valid. */
    function expiryFlag(q) {
        if (!isEffectivelyExpired(q)) return null;
        var badge = G.textEl("span", "status-badge status-badge--q-expired admin-expiry-flag", "Expired");
        badge.title = "Validity has passed — the customer can no longer respond.";
        return badge;
    }

    /** "<date> <flag?>" cell/row value that keeps the date as the primary text. */
    function validUntilNode(q) {
        var wrap = document.createElement("span");
        wrap.className = "admin-valid-until";
        wrap.appendChild(G.textEl("span", "", G.formatDate(q.valid_until)));
        var flag = expiryFlag(q);
        if (flag) {
            wrap.appendChild(document.createTextNode(" "));
            wrap.appendChild(flag);
        }
        return wrap;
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
        return labels[orgType] || (orgType ? String(orgType) : "—");
    }

    function setMessage(kind, message) {
        var box = kind === "error" ? els.quotationError : els.quotationSuccess;
        if (!box) return;
        box.textContent = message;
        box.hidden = !message;
        box.setAttribute("role", kind === "error" ? "alert" : "status");
    }

    function setListStatus(message) {
        if (!els.listStatus) return;
        els.listStatus.textContent = message || "";
        els.listStatus.hidden = !message;
    }

    function setListError(message) {
        if (!els.listError) return;
        els.listError.textContent = message || "";
        els.listError.hidden = !message;
    }

    /* ---------- list ---------- */

    function updatePagination() {
        if (!els.pageInfo) return;
        els.pageInfo.textContent =
            "Page " + (state.totalPages === 0 ? 1 : state.page + 1) + " of " + Math.max(state.totalPages, 1);
        if (els.prevBtn) els.prevBtn.disabled = state.page <= 0;
        if (els.nextBtn) els.nextBtn.disabled = state.page >= state.totalPages - 1;
    }

    function onViewClick(id, button) {
        return function () {
            openQuotation(id, button);
        };
    }

    function renderRows(quotations) {
        if (els.tbody) els.tbody.textContent = "";
        if (els.emptyState) els.emptyState.hidden = quotations.length !== 0;

        quotations.forEach(function (q) {
            var tr = document.createElement("tr");

            var tdNumber = G.textEl("td", "", q.quotation_number || "#" + q.id);
            var tdCustomer = G.textEl("td", "", q.customer_name || "—");
            var tdBooking = G.textEl("td", "", "#" + q.booking_id);

            var tdStatus = document.createElement("td");
            tdStatus.appendChild(statusBadge(q.status));

            var tdTotal = G.textEl("td", "", "₹ " + paiseToRupees(q.total_paise) + " " + (q.currency || "INR"));
            var tdIssued = G.textEl("td", "", G.formatDate(q.issue_date));
            var tdValid = document.createElement("td");
            tdValid.appendChild(validUntilNode(q));

            var tdAction = document.createElement("td");
            var viewBtn = G.textEl("button", "admin-btn admin-btn--small", "View");
            viewBtn.type = "button";
            viewBtn.setAttribute("aria-label", "View quotation " + (q.quotation_number || q.id));
            viewBtn.addEventListener("click", onViewClick(q.id, viewBtn));
            tdAction.appendChild(viewBtn);

            tr.appendChild(tdNumber);
            tr.appendChild(tdCustomer);
            tr.appendChild(tdBooking);
            tr.appendChild(tdStatus);
            tr.appendChild(tdTotal);
            tr.appendChild(tdIssued);
            tr.appendChild(tdValid);
            tr.appendChild(tdAction);

            if (els.tbody) els.tbody.appendChild(tr);
        });
    }

    function loadQuotations() {
        if (state.loading) return;
        state.loading = true;
        setListError("");
        if (els.emptyState) els.emptyState.hidden = true;
        setListStatus("Loading quotations…");
        if (els.refreshBtn) els.refreshBtn.disabled = true;

        var qs = "limit=" + PAGE_SIZE + "&offset=" + state.page * PAGE_SIZE;
        if (state.status) qs += "&status=" + encodeURIComponent(state.status);

        G.adminFetch("/api/admin/quotations?" + qs)
            .then(function (res) {
                if (!res.ok || !res.data || !Array.isArray(res.data.quotations)) {
                    setListStatus("");
                    setListError("Something went wrong. Please try again.");
                    if (els.tbody) els.tbody.textContent = "";
                    updatePagination();
                    return;
                }
                state.total = typeof res.data.total === "number" ? res.data.total : res.data.quotations.length;
                state.totalPages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
                if (state.page >= state.totalPages) {
                    state.page = Math.max(0, state.totalPages - 1);
                    return loadQuotations();
                }
                renderRows(res.data.quotations);
                setListStatus("");
                updatePagination();
            })
            .catch(function (err) {
                setListStatus("");
                setListError(safeMessageFor(err));
                if (els.tbody) els.tbody.textContent = "";
                updatePagination();
            })
            .then(function () {
                state.loading = false;
                if (els.refreshBtn) els.refreshBtn.disabled = false;
            });
    }

    /* ---------- create form ---------- */

    function itemRow(description, quantity, unitPriceRupees) {
        var row = document.createElement("div");
        row.className = "admin-quote-item-row";

        var descInput = document.createElement("input");
        descInput.type = "text";
        descInput.className = "quote-item-description";
        descInput.placeholder = "Description (e.g. Cockroach treatment — 2 BHK, travel charge)";
        descInput.maxLength = 500;
        descInput.setAttribute("aria-label", "Item description");
        if (description) descInput.value = description;

        var qtyInput = document.createElement("input");
        qtyInput.type = "number";
        qtyInput.className = "quote-item-quantity";
        qtyInput.min = "1";
        qtyInput.step = "1";
        qtyInput.placeholder = "Qty";
        qtyInput.setAttribute("aria-label", "Item quantity");
        if (quantity !== undefined) qtyInput.value = String(quantity);

        var priceInput = document.createElement("input");
        priceInput.type = "number";
        priceInput.className = "quote-item-price";
        priceInput.min = "0";
        priceInput.step = "0.01";
        priceInput.placeholder = "Unit price ₹";
        priceInput.setAttribute("aria-label", "Item unit price in rupees");
        if (unitPriceRupees !== undefined) priceInput.value = String(unitPriceRupees);

        var removeBtn = G.textEl("button", "admin-btn admin-btn--small", "Remove");
        removeBtn.type = "button";
        removeBtn.setAttribute("aria-label", "Remove line item");
        removeBtn.addEventListener("click", function () {
            row.remove();
            updateCreateTotals();
        });

        row.appendChild(descInput);
        row.appendChild(qtyInput);
        row.appendChild(priceInput);
        row.appendChild(removeBtn);

        qtyInput.addEventListener("input", updateCreateTotals);
        priceInput.addEventListener("input", updateCreateTotals);
        return row;
    }

    function collectItems() {
        var items = [];
        var rows = els.itemsContainer ? els.itemsContainer.querySelectorAll(".admin-quote-item-row") : [];
        rows.forEach(function (row) {
            var desc = row.querySelector(".quote-item-description").value.trim();
            var qty = Number(row.querySelector(".quote-item-quantity").value);
            var paise = rupeesToPaise(row.querySelector(".quote-item-price").value);
            items.push({ description: desc, quantity: qty, unitPricePaise: paise, row: row });
        });
        return items;
    }

    /* Display-only preview (the server recalculates and stores the truth). */
    function updateCreateTotals() {
        var subtotal = 0;
        var valid = true;
        collectItems().forEach(function (item) {
            if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.unitPricePaise < 0) {
                valid = false;
                return;
            }
            subtotal += item.quantity * item.unitPricePaise;
        });
        var discountPaise = rupeesToPaise(els.discountInput && els.discountInput.value ? els.discountInput.value : "0");
        if (discountPaise < 0) valid = false;
        var total = valid ? Math.max(0, subtotal - discountPaise) : 0;

        if (els.subtotalLabel) els.subtotalLabel.textContent = "₹ " + paiseToRupees(valid ? subtotal : 0);
        if (els.totalLabel) els.totalLabel.textContent = "₹ " + paiseToRupees(total);
    }

    function openCreate() {
        if (els.createModal) els.createModal.hidden = false;
        if (els.createError) {
            els.createError.textContent = "";
            els.createError.hidden = true;
        }
        if (els.itemsContainer) els.itemsContainer.textContent = "";
        if (els.itemsContainer) els.itemsContainer.appendChild(itemRow());
        if (els.form) els.form.reset();
        if (els.itemsContainer && els.itemsContainer.children.length === 0) {
            els.itemsContainer.appendChild(itemRow());
        }
        renderBookingContext(null);
        updateCreateTotals();
    }

    function closeCreate() {
        if (els.createModal) els.createModal.hidden = true;
    }

    function submitCreate(event) {
        event.preventDefault();
        if (els.createError) {
            els.createError.textContent = "";
            els.createError.hidden = true;
        }

        var bookingId = Number(els.bookingIdInput && els.bookingIdInput.value);
        if (!Number.isInteger(bookingId) || bookingId < 1) {
            if (els.createError) {
                els.createError.textContent = "Please enter a valid booking ID.";
                els.createError.hidden = false;
            }
            return;
        }

        var items = collectItems();
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            if (it.description.length < 2) {
                if (els.createError) {
                    els.createError.textContent = "Every line item needs a description (at least 2 characters).";
                    els.createError.hidden = false;
                }
                return;
            }
            if (!Number.isInteger(it.quantity) || it.quantity < 1) {
                if (els.createError) {
                    els.createError.textContent = "Quantities must be whole numbers of at least 1.";
                    els.createError.hidden = false;
                }
                return;
            }
            if (it.unitPricePaise < 0) {
                if (els.createError) {
                    els.createError.textContent = "Unit prices must be valid non-negative amounts.";
                    els.createError.hidden = false;
                }
                return;
            }
        }

        var body = {
            bookingId: bookingId,
            items: items.map(function (it) {
                return { description: it.description, quantity: it.quantity, unitPricePaise: it.unitPricePaise };
            }),
        };

        var discountPaise = rupeesToPaise(els.discountInput && els.discountInput.value ? els.discountInput.value : "0");
        if (discountPaise > 0) body.discountPaise = discountPaise;

        if (els.issueDateInput && els.issueDateInput.value) body.issueDate = els.issueDateInput.value;
        if (els.validUntilInput && els.validUntilInput.value) body.validUntil = els.validUntilInput.value;
        if (els.customerNotesInput && els.customerNotesInput.value.trim()) {
            body.customerNotes = els.customerNotesInput.value.trim();
        }
        if (els.termsInput && els.termsInput.value.trim()) body.termsConditions = els.termsInput.value.trim();
        if (els.internalNotesInput && els.internalNotesInput.value.trim()) {
            body.internalNotes = els.internalNotesInput.value.trim();
        }

        if (els.createSaveBtn) els.createSaveBtn.disabled = true;

        G.adminFetch("/api/admin/quotations", { method: "POST", body: JSON.stringify(body) })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    var msg = "Could not create the quotation. Please check the booking ID and line items.";
                    if (res.data && res.data.error && res.data.error.code === "NOT_FOUND") {
                        msg = "Booking not found. Please check the booking ID.";
                    } else if (res.data && res.data.error && res.data.error.code === "VALIDATION_ERROR") {
                        msg = (res.data.error.details && res.data.error.details[0] && res.data.error.details[0].message) ||
                            "Please check the quotation details.";
                    }
                    if (els.createError) {
                        els.createError.textContent = msg;
                        els.createError.hidden = false;
                    }
                    return;
                }
                closeCreate();
                loadQuotations();
                var created = res.data.quotation;
                openQuotation(created.id, els.createBtn);
            })
            .catch(function (err) {
                if (els.createError) {
                    els.createError.textContent = safeMessageFor(err);
                    els.createError.hidden = false;
                }
            })
            .then(function () {
                if (els.createSaveBtn) els.createSaveBtn.disabled = false;
            });
    }

    /* ---------- detail / edit ---------- */

    function detailRow(label, valueNode) {
        var row = document.createElement("div");
        row.className = "admin-detail-row";
        var dt = G.textEl("dt", "admin-detail-label", label);
        var dd = document.createElement("dd");
        dd.className = "admin-detail-value";
        if (valueNode && valueNode.nodeType === 1) dd.appendChild(valueNode);
        else dd.textContent = valueNode === undefined || valueNode === null || valueNode === "" ? "—" : String(valueNode);
        row.appendChild(dt);
        row.appendChild(dd);
        return row;
    }

    function openQuotation(id, triggerButton) {
        els.lastFocused = triggerButton || null;
        currentQuotation = null;
        if (els.quotationModal) els.quotationModal.hidden = false;
        var body = els.quotationBody;
        if (body) {
            body.textContent = "";
            body.appendChild(G.textEl("p", "admin-detail-loading", "Loading quotation…"));
        }
        setMessage("error", "");
        setMessage("success", "");

        G.adminFetch("/api/admin/quotations/" + encodeURIComponent(id))
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.quotation) {
                    renderQuotationError(
                        res.data && res.data.error && res.data.error.code === "NOT_FOUND"
                            ? "Quotation not found."
                            : "Something went wrong. Please try again."
                    );
                    return;
                }
                currentQuotation = res.data.quotation;
                renderQuotation(currentQuotation);
            })
            .catch(function (err) {
                renderQuotationError(safeMessageFor(err));
            });
    }

    function renderQuotationError(message) {
        var body = els.quotationBody;
        if (!body) return;
        body.textContent = "";
        var p = G.textEl("p", "admin-alert", message);
        p.setAttribute("role", "alert");
        body.appendChild(p);
    }

    function lifecycleNode(status) {
        var STEPS = ["draft", "sent", "accepted"];
        var steps = STEPS.slice();
        if (["rejected", "expired", "cancelled"].indexOf(status) !== -1) steps.push(status);
        var wrap = document.createElement("div");
        wrap.className = "admin-lifecycle";
        wrap.setAttribute("aria-label", "Quotation lifecycle");
        for (var i = 0; i < steps.length; i++) {
            if (i > 0) wrap.appendChild(G.textEl("span", "admin-lifecycle__arrow", "→"));
            var step = G.textEl("span", "admin-lifecycle__step", quotationStatusLabel(steps[i]));
            if (steps[i] === status) {
                step.className += " admin-lifecycle__current";
                step.setAttribute("aria-current", "step");
            }
            wrap.appendChild(step);
        }
        return wrap;
    }

    function renderQuotation(q) {
        var body = els.quotationBody;
        if (!body) return;
        body.textContent = "";

        var dl = document.createElement("dl");
        dl.className = "admin-detail-list";

        dl.appendChild(detailRow("Quotation number", q.quotation_number));
        dl.appendChild(detailRow("Status", statusBadge(q.status)));
        dl.appendChild(detailRow("Lifecycle", lifecycleNode(q.status)));
        dl.appendChild(detailRow("Issued", G.formatDate(q.issue_date)));
        dl.appendChild(detailRow("Valid until", validUntilNode(q)));
        if (isEffectivelyExpired(q)) {
            dl.appendChild(
                detailRow(
                    "Expiry",
                    "Validity has passed — the customer can no longer accept or reject this quotation. Record it as expired or send a fresh quotation."
                )
            );
        }

        // Customer information — read from the linked booking by the server.
        if (q.booking) {
            // V4-PB: booking mode + organization details for commercial bookings.
            var isCommercial = q.booking.booking_mode === "commercial";
            dl.appendChild(detailRow("Booking type", isCommercial ? "Building / Society / School / Company" : "Home / Bungalow"));
            if (isCommercial && q.booking.org_name) {
                dl.appendChild(detailRow("Organization / Building / Society", q.booking.org_name));
            }
            if (isCommercial && q.booking.org_type) {
                dl.appendChild(detailRow("Premises type", orgTypeLabel(q.booking.org_type)));
            }
            if (isCommercial && q.booking.org_contact_name) {
                dl.appendChild(detailRow("Contact person", q.booking.org_contact_name));
            }
            dl.appendChild(detailRow("Customer name", q.booking.name));
            dl.appendChild(detailRow("Phone", q.booking.phone));
            dl.appendChild(detailRow("Email", q.booking.email));
            dl.appendChild(detailRow("Service", G.serviceName(q.booking.service)));
            dl.appendChild(detailRow("Service address", q.booking.address));
            dl.appendChild(detailRow("Locality", q.booking.locality));
            dl.appendChild(detailRow("City", q.booking.city));
            dl.appendChild(detailRow("Pincode", q.booking.pincode));
        }

        dl.appendChild(detailRow("Customer notes", q.customer_notes));
        dl.appendChild(detailRow("Terms & conditions", q.terms_conditions));
        dl.appendChild(detailRow("Internal notes", q.internal_notes));

        // Line items table.
        var itemsWrap = document.createElement("div");
        itemsWrap.className = "admin-quote-items";
        var table = document.createElement("table");
        table.className = "admin-table";
        var thead = document.createElement("thead");
        var headRow = document.createElement("tr");
        ["Description", "Qty", "Unit price", "Line total"].forEach(function (h) {
            var th = document.createElement("th");
            th.scope = "col";
            th.textContent = h;
            headRow.appendChild(th);
        });
        thead.appendChild(headRow);
        table.appendChild(thead);
        var tbody = document.createElement("tbody");
        (q.items || []).forEach(function (item) {
            var tr = document.createElement("tr");
            tr.appendChild(G.textEl("td", "", item.description));
            tr.appendChild(G.textEl("td", "", String(item.quantity)));
            tr.appendChild(G.textEl("td", "", "₹ " + paiseToRupees(item.unit_price_paise)));
            tr.appendChild(G.textEl("td", "", "₹ " + paiseToRupees(item.line_total_paise)));
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        itemsWrap.appendChild(table);

        var totals = document.createElement("dl");
        totals.className = "admin-detail-list";
        totals.appendChild(detailRow("Subtotal", "₹ " + paiseToRupees(q.subtotal_paise)));
        totals.appendChild(detailRow("Discount", "₹ " + paiseToRupees(q.discount_paise)));
        if (q.tax_paise > 0) totals.appendChild(detailRow("Tax", "₹ " + paiseToRupees(q.tax_paise)));
        totals.appendChild(detailRow("Grand total", "₹ " + paiseToRupees(q.total_paise) + " " + (q.currency || "INR")));
        itemsWrap.appendChild(totals);
        dl.appendChild(detailRow("Line items", itemsWrap));

        body.appendChild(dl);

        // Draft editor (financial editing is draft-only, server-enforced).
        if (q.status === "draft") {
            body.appendChild(draftEditor(q));
        }

        body.appendChild(statusControl(q));
        body.appendChild(shareControl(q));
        body.appendChild(printControl(q));
    }

    /* ---------- V4-P3 customer share link ----------
       The token is the customer's access credential. It is fetched from the
       admin-only share-token endpoint and rendered as a copyable link. The
       link is never logged and only appears in the authenticated admin UI. */
    function shareControl(q) {
        var box = document.createElement("div");
        box.className = "admin-share-control";
        box.appendChild(G.textEl("h3", "", "Customer link"));

        var statusLine = G.textEl(
            "p",
            "admin-share-control__hint",
            q.status === "draft"
                ? "Send the quotation to generate the customer link."
                : "Loading customer link…"
        );
        statusLine.id = "share-status";
        box.appendChild(statusLine);

        var linkRow = document.createElement("p");
        linkRow.className = "admin-share-control__link-row";
        linkRow.hidden = true;

        var link = document.createElement("a");
        link.className = "admin-share-control__link";
        link.rel = "noopener";
        link.target = "_blank";
        link.id = "share-link";
        linkRow.appendChild(link);

        var copyBtn = G.textEl("button", "admin-btn admin-btn--small", "Copy link");
        copyBtn.type = "button";
        copyBtn.id = "share-copy-btn";
        copyBtn.hidden = true;
        copyBtn.addEventListener("click", function () {
            copyShareLink(copyBtn);
        });
        linkRow.appendChild(copyBtn);
        box.appendChild(linkRow);

        if (q.status !== "draft") {
            loadShareToken(q, statusLine, link, linkRow, copyBtn);
        }
        return box;
    }

    function loadShareToken(q, statusLine, link, linkRow, copyBtn) {
        G.adminFetch("/api/admin/quotations/" + encodeURIComponent(q.id) + "/share-token")
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    statusLine.textContent = "Could not load the customer link. Please try again.";
                    return;
                }
                if (!res.data.shareToken) {
                    statusLine.textContent = "No customer link yet — the quotation has not been sent.";
                    return;
                }
                // Build the absolute customer URL. The token is the only
                // credential in the URL; no internal ids are exposed.
                var url =
                    window.location.origin +
                    window.location.pathname.replace(/admin\/[^/]*$/, "") +
                    "quotation.html?token=" +
                    encodeURIComponent(res.data.shareToken);
                link.href = url;
                link.textContent = url; // textContent — never innerHTML
                els.shareUrl = url;
                statusLine.textContent = "Share this link with the customer — anyone with it can view and respond to the quotation.";
                linkRow.hidden = false;
                copyBtn.hidden = false;
            })
            .catch(function () {
                statusLine.textContent = "Could not load the customer link. Please try again.";
            });
    }

    function copyShareLink(button) {
        if (!els.shareUrl) return;
        var done = function () {
            var old = button.textContent;
            button.textContent = "Copied!";
            window.setTimeout(function () {
                button.textContent = old;
            }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(els.shareUrl).then(done, function () {
                window.prompt("Copy the customer link:", els.shareUrl);
            });
        } else {
            window.prompt("Copy the customer link:", els.shareUrl);
        }
    }

    function draftEditor(q) {
        var box = document.createElement("div");
        box.className = "admin-detail-form";
        box.appendChild(G.textEl("h3", "", "Edit Draft"));

        var container = document.createElement("div");
        container.id = "edit-items";
        (q.items || []).forEach(function (item) {
            container.appendChild(itemRow(item.description, item.quantity, item.unit_price_paise / 100));
        });
        if ((q.items || []).length === 0) container.appendChild(itemRow());
        box.appendChild(container);

        var addBtn = G.textEl("button", "admin-btn admin-btn--small", "Add line item");
        addBtn.type = "button";
        addBtn.addEventListener("click", function () {
            container.appendChild(itemRow());
        });
        box.appendChild(addBtn);

        var discountLabel = G.textEl("label", "", "Discount (₹)");
        discountLabel.setAttribute("for", "edit-discount");
        box.appendChild(discountLabel);
        var discountInput = document.createElement("input");
        discountInput.type = "number";
        discountInput.id = "edit-discount";
        discountInput.min = "0";
        discountInput.step = "0.01";
        discountInput.value = (q.discount_paise / 100).toFixed(2);
        box.appendChild(discountInput);

        var validLabel = G.textEl("label", "", "Valid until");
        validLabel.setAttribute("for", "edit-valid-until");
        box.appendChild(validLabel);
        var validInput = document.createElement("input");
        validInput.type = "date";
        validInput.id = "edit-valid-until";
        if (q.valid_until) validInput.value = q.valid_until;
        box.appendChild(validInput);

        var notesLabel = G.textEl("label", "", "Customer notes");
        notesLabel.setAttribute("for", "edit-customer-notes");
        box.appendChild(notesLabel);
        var notesInput = document.createElement("textarea");
        notesInput.id = "edit-customer-notes";
        notesInput.rows = 2;
        notesInput.maxLength = 2000;
        if (q.customer_notes) notesInput.textContent = q.customer_notes;
        box.appendChild(notesInput);

        var termsLabel = G.textEl("label", "", "Terms & conditions");
        termsLabel.setAttribute("for", "edit-terms");
        box.appendChild(termsLabel);
        var termsInput = document.createElement("textarea");
        termsInput.id = "edit-terms";
        termsInput.rows = 3;
        termsInput.maxLength = 5000;
        if (q.terms_conditions) termsInput.textContent = q.terms_conditions;
        box.appendChild(termsInput);

        var internalLabel = G.textEl("label", "", "Internal notes (never customer-facing)");
        internalLabel.setAttribute("for", "edit-internal-notes");
        box.appendChild(internalLabel);
        var internalInput = document.createElement("textarea");
        internalInput.id = "edit-internal-notes";
        internalInput.rows = 2;
        internalInput.maxLength = 2000;
        if (q.internal_notes) internalInput.textContent = q.internal_notes;
        box.appendChild(internalInput);

        var saveBtn = G.textEl("button", "admin-btn admin-btn--primary", "Save Draft");
        saveBtn.type = "button";
        saveBtn.id = "edit-save";
        saveBtn.addEventListener("click", function () {
            saveDraft(q, container, discountInput, validInput, notesInput, termsInput, internalInput, saveBtn);
        });
        box.appendChild(saveBtn);

        return box;
    }

    function saveDraft(q, container, discountInput, validInput, notesInput, termsInput, internalInput, button) {
        var rows = container.querySelectorAll(".admin-quote-item-row");
        var items = [];
        var problem = "";
        rows.forEach(function (row) {
            var desc = row.querySelector(".quote-item-description").value.trim();
            var qty = Number(row.querySelector(".quote-item-quantity").value);
            var paise = rupeesToPaise(row.querySelector(".quote-item-price").value);
            if (desc.length < 2) problem = "Every line item needs a description (at least 2 characters).";
            else if (!Number.isInteger(qty) || qty < 1) problem = "Quantities must be whole numbers of at least 1.";
            else if (paise < 0) problem = "Unit prices must be valid non-negative amounts.";
            items.push({ description: desc, quantity: qty, unitPricePaise: paise });
        });

        if (problem) {
            setMessage("error", problem);
            return;
        }
        if (items.length === 0) {
            setMessage("error", "At least one line item is required.");
            return;
        }

        var body = { items: items };
        var discountPaise = rupeesToPaise(discountInput.value || "0");
        if (discountPaise < 0) {
            setMessage("error", "Discount must be a valid non-negative amount.");
            return;
        }
        body.discountPaise = discountPaise;
        if (validInput.value) body.validUntil = validInput.value;
        if (notesInput.value.trim()) body.customerNotes = notesInput.value.trim();
        if (termsInput.value.trim()) body.termsConditions = termsInput.value.trim();
        body.internalNotes = internalInput.value.trim();

        if (button) button.disabled = true;
        setMessage("success", "");

        G.adminFetch("/api/admin/quotations/" + encodeURIComponent(q.id), {
            method: "PATCH",
            body: JSON.stringify(body),
        })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    var msg = "Could not save the quotation. Please try again.";
                    if (res.data && res.data.error && res.data.error.code === "QUOTATION_NOT_EDITABLE") {
                        msg = "Only draft quotations can be edited. Refresh to see the current status.";
                    } else if (res.data && res.data.error && res.data.error.code === "VALIDATION_ERROR" && res.data.error.details && res.data.error.details[0]) {
                        msg = res.data.error.details[0].message;
                    }
                    setMessage("error", msg);
                    return;
                }
                currentQuotation = res.data.quotation;
                renderQuotation(currentQuotation);
                loadQuotations();
                setMessage("success", "Quotation " + q.quotation_number + " saved.");
            })
            .catch(function (err) {
                setMessage("error", safeMessageFor(err));
            })
            .then(function () {
                if (button) button.disabled = false;
            });
    }

    function statusControl(q) {
        var box = document.createElement("div");
        box.className = "admin-status-control";
        var next = QUOTATION_TRANSITIONS[q.status] || [];
        if (next.length > 0) {
            var label = G.textEl("label", "", "Update status");
            label.setAttribute("for", "quotation-status-select");
            box.appendChild(label);

            var select = document.createElement("select");
            select.id = "quotation-status-select";
            next.forEach(function (s) {
                var opt = document.createElement("option");
                opt.value = s;
                opt.textContent = quotationStatusLabel(s);
                select.appendChild(opt);
            });
            box.appendChild(select);

            var btn = G.textEl("button", "admin-btn admin-btn--primary", "Update Status");
            btn.type = "button";
            btn.id = "quotation-status-update";
            btn.addEventListener("click", function () {
                changeStatus(q.id, select.value, btn);
            });
            box.appendChild(btn);
        } else {
            box.appendChild(
                G.textEl(
                    "p",
                    "admin-status-control__terminal",
                    "This quotation is " + quotationStatusLabel(q.status).toLowerCase() + " — no further status changes." +
                        (q.status === "accepted" ? " Payment is tracked separately in the booking." : "")
                )
            );
        }
        return box;
    }

    function changeStatus(id, status, button) {
        if (QUOTATION_STATUSES.indexOf(status) === -1) {
            setMessage("error", "Invalid status. Please choose a valid status.");
            return;
        }
        if (button) button.disabled = true;
        setMessage("success", "");

        G.adminFetch("/api/admin/quotations/" + encodeURIComponent(id) + "/status", {
            method: "PATCH",
            body: JSON.stringify({ status: status }),
        })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    var msg = "Something went wrong. Please try again.";
                    if (res.data && res.data.error && res.data.error.code === "INVALID_STATUS_TRANSITION") {
                        msg = "That status change is not allowed. Refresh to see the current status.";
                    }
                    setMessage("error", msg);
                    return;
                }
                currentQuotation = res.data.quotation;
                renderQuotation(currentQuotation);
                loadQuotations();
                setMessage("success", "Quotation status updated to " + quotationStatusLabel(status) + ".");
            })
            .catch(function (err) {
                setMessage("error", safeMessageFor(err));
            })
            .then(function () {
                if (button) button.disabled = false;
            });
    }

    /* ---------- print view (print-ready HTML in an isolated iframe) ---------- */

    function printControl(q) {
        var box = document.createElement("div");
        box.className = "admin-print-control";
        var btn = G.textEl("button", "admin-btn admin-btn--primary", "Print / Save as PDF");
        btn.type = "button";
        btn.id = "quotation-print";
        btn.setAttribute("aria-label", "Print quotation " + q.quotation_number);
        btn.addEventListener("click", function () {
            printQuotation(q);
        });
        box.appendChild(btn);
        return box;
    }

    /*
     * Business identity values are CONFIGURATION-DRIVEN — none are invented.
     * They come from window.GPC_QUOTATION_BUSINESS (set in js/config.js).
     * Unconfigured fields are omitted entirely from the print document (no
     * "[to be configured]" placeholders reach the customer).
     */
    function businessInfo() {
        var cfg = window.GPC_QUOTATION_BUSINESS || {};
        return {
            name: cfg.name || "Gargi Pest Controls",
            tagline: cfg.tagline || "Professional Pest Management Services",
            address: cfg.address || "",
            phone: cfg.phone || "",
            email: cfg.email || "",
            website: cfg.website || "",
            registration: cfg.registration || "",
        };
    }

    function escapeHtml(value) {
        return String(value === undefined || value === null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    /*
     * Formal A4 quotation document (V4 print simplification).
     * Traditional business-quotation layout: strong company header, green
     * separator, quotation number + Start/Valid dates, centered title,
     * conditional customer-details block, subject, one-line intro, bordered
     * service table (Service / Area / No. of Services / Amount), totals,
     * amount in words, thank-you closing and authorized signature.
     * Customer notes and Terms & Conditions are deliberately NOT rendered
     * (simplified business format); internal notes never appear here.
     * Every dynamic value passes through escapeHtml; amounts are the
     * server-calculated values (integer paise) — never recalculated here.
     */

    function buildPrintDocument(q) {
        var b = businessInfo();
        var bk = q.booking || {};
        var W = (window.GPCAmountInWords || {}).amountInWords || function () { return ""; };

        // Service table rows — Service / Area / No. of Services / Amount.
        // quantity is the customer-facing "No. of Services"; area/premises
        // comes from the booking's locality (hidden when absent). Server
        // values only.
        var rows = (q.items || [])
            .map(function (item) {
                return (
                    "<tr><td>" + escapeHtml(item.description) + "</td><td>" +
                    escapeHtml(bk.locality || "") + "</td><td class=\"num\">" +
                    escapeHtml(item.quantity) + "</td><td class=\"num\">" +
                    escapeHtml(formatINR(item.line_total_paise)) + "</td></tr>"
                );
            })
            .join("");

        // Subject: service + area/premises from the booking's actual data.
        var serviceName = G.serviceName(bk.service);
        var subject = "Quotation for " +
            (serviceName && serviceName !== "—" ? serviceName : "Pest Control") +
            " Service" +
            (bk.locality ? " for " + bk.locality + " Premises" : "");

        // Business contact line — only configured values.
        var contactBits = [b.address, b.phone, b.email, b.website].filter(Boolean);

        // Conditional customer-details rows: one row per field that actually
        // exists. Missing fields render nothing (never "undefined"/null/empty
        // labels). No society/building field exists in the data model, so that
        // row simply cannot appear.
        var customerRows = [
            ["Customer Name", bk.name],
            ["Building / Society", ""],
            ["Area", bk.locality],
            ["Address", bk.address],
            ["Phone", bk.phone],
            ["Email", bk.email],
        ]
            .filter(function (pair) { return pair[1]; })
            .map(function (pair) {
                return (
                    "<div class=\"row\"><span class=\"lbl\">" + pair[0] + ":</span><span class=\"val\">" +
                    escapeHtml(pair[1]) + "</span></div>"
                );
            })
            .join("");

        // Service Details summary — mirrors the customer quotation page.
        var svcTotal = (q.items || []).reduce(function (sum, it) {
            var n = Number(it.quantity);
            return sum + (Number.isFinite(n) ? n : 0);
        }, 0);
        var svcRows = [
            ["Service Name", serviceName && serviceName !== "—" ? serviceName : ""],
            ["Area / Premises", bk.locality],
            ["No. of Services", svcTotal > 0 ? String(svcTotal) : ""],
        ]
            .filter(function (pair) { return pair[1]; })
            .map(function (pair) {
                return (
                    "<div class=\"row\"><span class=\"lbl\">" + pair[0] + ":</span><span class=\"val\">" +
                    escapeHtml(pair[1]) + "</span></div>"
                );
            })
            .join("");

        var totalsRows =
            "<tr><th scope=\"row\">Subtotal</th><td class=\"num\">" + escapeHtml(formatINR(q.subtotal_paise)) + "</td></tr>" +
            (q.discount_paise > 0
                ? "<tr><th scope=\"row\">Discount</th><td class=\"num\">- " + escapeHtml(formatINR(q.discount_paise)) + "</td></tr>"
                : "") +
            (q.tax_paise > 0
                ? "<tr><th scope=\"row\">Tax</th><td class=\"num\">" + escapeHtml(formatINR(q.tax_paise)) + "</td></tr>"
                : "") +
            "<tr class=\"grand\"><th scope=\"row\">Grand Total</th><td class=\"num\">" +
            escapeHtml(formatINR(q.total_paise)) + "</td></tr>";

        var words = W(q.total_paise);

        return "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"UTF-8\">" +
            "<title>Quotation " + escapeHtml(q.quotation_number) + " - " + escapeHtml(b.name) + "</title>" +
            "<style>" +
            "@page{size:A4 portrait;margin:14mm 12mm}" +
            "*{box-sizing:border-box}" +
            "body{font-family:'Times New Roman',Georgia,serif;color:#111;margin:0;font-size:12.5px;line-height:1.45}" +
            ".doc{max-width:186mm;margin:0 auto}" +
            ".letterhead{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}" +
            ".lh-logo{width:52px;height:52px;object-fit:contain;border-radius:6px;flex:0 0 auto}" +
            ".lh-left{flex:1 1 auto}" +
            ".lh-name{font-size:24px;font-weight:bold;letter-spacing:1px;color:#176B3A;margin:0;font-family:Arial,Helvetica,sans-serif}" +
            ".lh-tag{font-size:11px;color:#333;margin:2px 0 0;font-style:italic}" +
            ".lh-reg{font-size:10.5px;color:#333;margin:4px 0 0}" +
            ".lh-contact{font-size:10.5px;color:#333;margin:3px 0 0;text-align:right;flex:0 0 auto;max-width:45%}" +
            ".rule{border:none;border-top:2.5px solid #176B3A;margin:8px 0 0}" +
            ".rule-thin{border:none;border-top:1px solid #176B3A;margin:1.5px 0 14px}" +
            ".qmeta{margin:0 0 10px;font-size:12px}" +
            ".qmeta .row{display:flex;gap:6px;padding:2px 0}" +
            ".qmeta .lbl{width:190px;font-weight:bold}" +
            ".qmeta .val{font-weight:normal}" +
            ".qtitle{text-align:center;font-size:19px;font-weight:bold;letter-spacing:4px;margin:10px 0 14px;font-family:Arial,Helvetica,sans-serif;color:#17221C}" +
            ".cust{font-size:12.5px;margin:0 0 10px}" +
            ".cust h3{font-size:12px;margin:0 0 3px;text-transform:uppercase;letter-spacing:0.5px;font-family:Arial,Helvetica,sans-serif}" +
            ".cust .row{display:flex;gap:6px;padding:1px 0}" +
            ".cust .lbl{width:190px;font-weight:bold}" +
            ".cust .val{font-weight:normal}" +
            ".qsubject{font-size:12.5px;margin:0 0 6px}" +
            ".qsubject b{text-decoration:underline}" +
            ".qintro{font-size:12.5px;margin:0 0 10px}" +
            "table.items{width:100%;border-collapse:collapse;margin:6px 0 0;font-size:12px}" +
            "table.items th,table.items td{border:1px solid #444;padding:5px 8px;text-align:left;vertical-align:top}" +
            "table.items thead th{background:#EAF4E4;font-weight:bold;font-size:11.5px;text-transform:uppercase;letter-spacing:0.4px}" +
            "table.items .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}" +
            "table.totals{width:58%;margin-left:auto;border-collapse:collapse;font-size:12px;margin-top:8px}" +
            "table.totals th,table.totals td{padding:4px 8px;text-align:left}" +
            "table.totals .num{text-align:right;font-variant-numeric:tabular-nums}" +
            "table.totals .grand th,table.totals .grand td{border-top:1.5px solid #176B3A;font-weight:bold;font-size:13.5px;color:#176B3A}" +
            ".inwords{font-size:12px;margin:10px 0 0;padding:6px 8px;border:1px solid #444;background:#F7F9F5}" +
            ".inwords b{text-transform:uppercase;font-size:11px;letter-spacing:0.5px}" +
            ".closing{margin-top:18px;font-size:12.5px}" +
            ".closing .thanks{margin:0 0 26px}" +
            ".sig{display:flex;justify-content:flex-end;margin-top:8px}" +
            ".sig .block{text-align:center;min-width:220px}" +
            ".sig .for{margin:0;font-weight:bold}" +
            ".sig .line{margin:34px 0 2px;border-top:1px solid #333}" +
            ".sig .role{margin:0;font-size:11.5px;color:#333}" +
            ".footer-note{margin-top:16px;font-size:10px;color:#555;text-align:center;border-top:1px solid #ccc;padding-top:6px}" +
            "@media print{.doc{max-width:none}}" +
            "</style></head><body>" +
            "<div class=\"doc\">" +
            // 1–4: business header + registration + separator
            "<header class=\"letterhead\">" +
            "<img class=\"lh-logo\" src=\"../images/logo/gargilogo.jpeg\" alt=\"Gargi Pest Controls\" width=\"52\" height=\"52\">" +
            "<div class=\"lh-left\">" +
            "<h1 class=\"lh-name\">" + escapeHtml(b.name) + "</h1>" +
            (b.tagline ? "<p class=\"lh-tag\">" + escapeHtml(b.tagline) + "</p>" : "") +
            (b.registration ? "<p class=\"lh-reg\">" + escapeHtml(b.registration) + "</p>" : "") +
            "</div>" +
            (contactBits.length
                ? "<div class=\"lh-contact\">" + contactBits.map(escapeHtml).join("<br>") + "</div>"
                : "") +
            "</header>" +
            "<hr class=\"rule\"><hr class=\"rule-thin\">" +
            // 5: quotation number + Start/Valid dates (formal meta block)
            "<div class=\"qmeta\">" +
            "<div class=\"row\"><span class=\"lbl\">Quotation No.:</span><span class=\"val\">" + escapeHtml(q.quotation_number) + "</span></div>" +
            "<div class=\"row\"><span class=\"lbl\">Quotation Start Date:</span><span class=\"val\">" + escapeHtml(G.formatDate(q.issue_date)) + "</span></div>" +
            "<div class=\"row\"><span class=\"lbl\">Quotation Valid Until:</span><span class=\"val\">" + escapeHtml(G.formatDate(q.valid_until)) + "</span></div>" +
            "</div>" +
            // 6: centered formal title
            "<h2 class=\"qtitle\">QUOTATION</h2>" +
            // 7: subject (service + premises)
            "<p class=\"qsubject\"><strong>Subject:</strong> <b>" + escapeHtml(subject) + "</b></p>" +
            // 8: conditional customer-details block (only rows whose field exists)
            "<div class=\"cust\"><h3>Customer Details</h3>" +
            customerRows +
            "</div>" +
            // 9: service summary (actual booking data)
            (svcRows
                ? "<div class='cust'><h3>Service Details</h3>" + svcRows + "</div>"
                : "") +
            // 10: single short intro
            "<p class=\"qintro\">Please find below the quotation for the requested services.</p>" +
            // 10: main bordered service table (simplified columns)
            "<table class=\"items\">" +
            "<thead><tr><th style=\"width:44%\">Service</th><th style=\"width:20%\">Area / Premises</th><th class=\"num\" style=\"width:14%\">No. of Services</th><th class=\"num\" style=\"width:22%\">Amount (₹)</th></tr></thead>" +
            "<tbody>" + rows + "</tbody></table>" +
            // 11–12: totals + amount in words
            "<table class=\"totals\">" + totalsRows + "</table>" +
            (words
                ? "<p class=\"inwords\"><b>Amount in Words:</b> Indian Rupees " + escapeHtml(words) + " Only</p>"
                : "") +
            // 15–16: short thank-you + authorized signature (simplified format:
            // customer notes and Terms & Conditions are deliberately not shown)
            "<div class=\"closing\">" +
            "<p class=\"thanks\">Thank you for choosing " + escapeHtml(b.name) + ".</p>" +
            "<div class=\"sig\"><div class=\"block\">" +
            "<p class=\"for\">For " + escapeHtml(b.name) + "</p>" +
            "<p class=\"line\">Authorized Signature</p>" +
            "</div></div>" +
            "</div>" +
            "</div>" +
            "</body></html>";
    }

    function printQuotation(q) {
        var frame = els.printFrame;
        if (!frame) return;
        var doc = frame.contentWindow && frame.contentWindow.document;
        if (!doc) return;
        doc.open();
        doc.write(buildPrintDocument(q));
        doc.close();
        frame.hidden = false;
        window.setTimeout(function () {
            frame.contentWindow.focus();
            frame.contentWindow.print();
            window.setTimeout(function () {
                frame.hidden = true;
            }, 500);
        }, 150);
    }

    /* ---------- modal plumbing ---------- */

    function closeQuotation() {
        if (els.quotationModal) els.quotationModal.hidden = true;
        if (els.lastFocused && els.lastFocused.focus) {
            els.lastFocused.focus();
            els.lastFocused = null;
        }
    }

    function onLogout() {
        G.logout();
    }

    /* ---------- init ---------- */

    function cacheElements() {
        els.tbody = document.getElementById("quotations-body");
        els.listStatus = document.getElementById("quotation-list-status");
        els.listError = document.getElementById("quotation-list-error");
        els.emptyState = document.getElementById("quotation-empty-state");
        els.pageInfo = document.getElementById("quotation-page-info");
        els.prevBtn = document.getElementById("quotation-prev-btn");
        els.nextBtn = document.getElementById("quotation-next-btn");
        els.refreshBtn = document.getElementById("quotation-refresh-btn");
        els.statusFilter = document.getElementById("quotation-status-filter");
        els.logoutBtn = document.getElementById("logout-btn");

        els.createModal = document.getElementById("create-modal");
        els.createClose = document.getElementById("create-close");
        els.createError = document.getElementById("create-error");
        els.createBtn = document.getElementById("create-open-btn");
        els.form = document.getElementById("quotation-create-form");
        els.bookingIdInput = document.getElementById("create-booking-id");
        els.issueDateInput = document.getElementById("create-issue-date");
        els.validUntilInput = document.getElementById("create-valid-until");
        els.discountInput = document.getElementById("create-discount");
        els.customerNotesInput = document.getElementById("create-customer-notes");
        els.termsInput = document.getElementById("create-terms");
        els.internalNotesInput = document.getElementById("create-internal-notes");
        els.itemsContainer = document.getElementById("create-items");
        els.addItemBtn = document.getElementById("create-add-item");
        els.subtotalLabel = document.getElementById("create-subtotal");
        els.totalLabel = document.getElementById("create-total");
        els.createSaveBtn = document.getElementById("create-save");
        els.createContext = document.getElementById("create-booking-context");

        els.quotationModal = document.getElementById("quotation-modal");
        els.quotationBody = document.getElementById("quotation-body");
        els.quotationError = document.getElementById("quotation-error");
        els.quotationSuccess = document.getElementById("quotation-success");
        els.quotationClose = document.getElementById("quotation-close");

        els.printFrame = document.getElementById("print-frame");
    }

    /* ---------- Phase G1: booking → quotation handoff ----------
       `quotations.html?bookingId=<id>` opens the create form with the booking
       pre-filled. Prefill is convenience only: the server still validates the
       booking on create, so a hand-edited id cannot bypass any check. */
    /* Phase G3: show the booking's confirmed details (read-only) so the admin
       never re-enters what the quotation will pull from the booking anyway.
       Nothing is editable here and nothing is invented — empty fields are
       simply omitted. */
    function modeLabel(mode) {
        return mode === "commercial" ? "Building / Society / School / Company" : "Home / Bungalow";
    }

    function propertyTypeLabel(t) {
        var labels = { "1rk": "1 RK", "1bhk": "1 BHK", "2bhk": "2 BHK", "3bhk": "3 BHK", bungalow: "Bungalow", other: "Other" };
        return labels[t] || (t ? String(t) : "");
    }

    function renderBookingContext(b) {
        var box = els.createContext;
        if (!box) return;
        box.textContent = "";
        if (!b) {
            box.hidden = true;
            return;
        }
        var dl = document.createElement("dl");
        dl.className = "admin-detail-list";
        function row(label, value) {
            if (value === undefined || value === null || value === "") return;
            var r = document.createElement("div");
            r.className = "admin-detail-row";
            r.appendChild(G.textEl("dt", "admin-detail-label", label));
            r.appendChild(G.textEl("dd", "admin-detail-value", String(value)));
            dl.appendChild(r);
        }
        row(
            "Booking type",
            modeLabel(b.booking_mode) +
                (b.requires_quotation ? " — quotation required" : " — direct service (no quotation required)")
        );
        row("Organization / Building / Society", b.org_name);
        if (b.org_type) row("Premises type", orgTypeLabel(b.org_type));
        row("Contact person", b.org_contact_name);
        row("Premises / units", b.units_count);
        if (b.property_type) row("Property type", propertyTypeLabel(b.property_type));
        row("Customer name", b.name);
        row("Phone", b.phone);
        row("Email", b.email);
        row("Service", G.serviceName(b.service));
        row("Service address", b.address);
        row("Area / locality", b.locality);
        row("City", b.city);
        row("Pincode", b.pincode);
        box.appendChild(dl);
        box.hidden = false;
    }

    function loadBookingContext(bookingId) {
        if (!bookingId) {
            renderBookingContext(null);
            return;
        }
        G.adminFetch("/api/admin/bookings/" + encodeURIComponent(bookingId))
            .then(function (res) {
                renderBookingContext(res.ok && res.data && res.data.booking ? res.data.booking : null);
            })
            .catch(function () {
                renderBookingContext(null);
            });
    }

    function prefillFromQuery() {
        var bookingId = G.bookingIdFromQuery();
        if (!bookingId) return false;
        openCreate();
        if (els.bookingIdInput) els.bookingIdInput.value = String(bookingId);
        loadBookingContext(bookingId);
        var firstDesc = els.itemsContainer && els.itemsContainer.querySelector(".quote-item-description");
        if (firstDesc) firstDesc.focus();
        return true;
    }

    function init() {
        G.requireAuth();
        cacheElements();

        if (els.statusFilter) {
            els.statusFilter.addEventListener("change", function () {
                state.status = els.statusFilter.value;
                state.page = 0;
                loadQuotations();
            });
        }
        if (els.refreshBtn) {
            els.refreshBtn.addEventListener("click", loadQuotations);
        }
        if (els.prevBtn) {
            els.prevBtn.addEventListener("click", function () {
                if (state.page > 0) {
                    state.page -= 1;
                    loadQuotations();
                }
            });
        }
        if (els.nextBtn) {
            els.nextBtn.addEventListener("click", function () {
                if (state.page < state.totalPages - 1) {
                    state.page += 1;
                    loadQuotations();
                }
            });
        }
        if (els.logoutBtn) els.logoutBtn.addEventListener("click", onLogout);

        if (els.createClose) els.createClose.addEventListener("click", closeCreate);
        if (els.createBtn) els.createBtn.addEventListener("click", openCreate);
        if (els.form) els.form.addEventListener("submit", submitCreate);
        if (els.addItemBtn) {
            els.addItemBtn.addEventListener("click", function () {
                els.itemsContainer.appendChild(itemRow());
            });
        }
        if (els.discountInput) els.discountInput.addEventListener("input", updateCreateTotals);
        if (els.bookingIdInput) {
            els.bookingIdInput.addEventListener("change", function () {
                var id = Number(els.bookingIdInput.value);
                loadBookingContext(Number.isInteger(id) && id > 0 ? id : null);
            });
        }

        if (els.quotationClose) els.quotationClose.addEventListener("click", closeQuotation);
        if (els.createModal) {
            els.createModal.addEventListener("click", function (ev) {
                if (ev.target && ev.target.classList && ev.target.classList.contains("admin-modal__backdrop")) closeCreate();
            });
        }
        if (els.quotationModal) {
            els.quotationModal.addEventListener("click", function (ev) {
                if (ev.target && ev.target.classList && ev.target.classList.contains("admin-modal__backdrop")) closeQuotation();
            });
            document.addEventListener("keydown", function (ev) {
                if (ev.key === "Escape" && !els.quotationModal.hidden) closeQuotation();
                if (ev.key === "Escape" && !els.createModal.hidden) closeCreate();
            });
        }

        loadQuotations();
        prefillFromQuery();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
