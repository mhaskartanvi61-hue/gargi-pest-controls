/* ============================================================================
   Gargi Pest Controls — V3-P2 admin dashboard logic (internal UI only).
   Uses the protected V3-P1 endpoints:
     GET   /api/admin/bookings?status=&limit=&offset=
     GET   /api/admin/bookings/:id
     PATCH /api/admin/bookings/:id/status   (body: { status })
   V4-P1 adds:
     PATCH /api/admin/bookings/:id          (body: { confirmedDate,
                                                confirmedTime, adminNotes,
                                                assignedTo })
   All customer-controlled content is rendered with textContent (no
   innerHTML), preventing XSS. The backend is the authority for statuses and
   transitions; this UI never bypasses backend validation — it only
   pre-filters the status select to the VALID next lifecycle steps.
   ========================================================================== */
(function () {
    "use strict";

    var G = window.GPCAdmin;

    var ALLOWED_STATUSES = ["pending", "confirmed", "assigned", "in_progress", "completed", "cancelled"];
    var PAGE_SIZE = 20; // never > 100 (backend caps at 100)

    var state = {
        status: "",
        page: 0,
        total: 0,
        totalPages: 1,
        loading: false,
    };

    var els = {};

    /* ---------- helpers ---------- */

    function safeMessageFor(err) {
        // Errors thrown by adminFetch carry { code, message }.
        if (err && err.code === "NETWORK_ERROR") {
            return "Unable to connect to the server. Please try again.";
        }
        if (err && err.code === "SESSION_EXPIRED") {
            return "Your admin session has expired. Please log in again.";
        }
        return "Something went wrong. Please try again.";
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

    function setEmpty(show) {
        if (els.emptyState) els.emptyState.hidden = !show;
    }

    function clearTable() {
        if (els.tbody) els.tbody.textContent = "";
    }

    /* ---------- summary cards ---------- */

    function loadSummary() {
        // Honest counts backed by the API: one limit=1 request per status.
        var requests = [{ key: "total", qs: "" }];
        ALLOWED_STATUSES.forEach(function (s) {
            requests.push({ key: s, qs: "status=" + encodeURIComponent(s) });
        });

        requests.forEach(function (req) {
            G.adminFetch("/api/admin/bookings?limit=1&" + req.qs)
                .then(function (res) {
                    if (res.ok && res.data && typeof res.data.total === "number") {
                        var node = document.querySelector('[data-stat="' + req.key + '"]');
                        if (node) node.textContent = String(res.data.total);
                    }
                })
                .catch(function () {
                    /* summary is best-effort; the list carries the errors */
                });
        });
    }

    /* ---------- booking list ---------- */

    /* V4-PB: booking-mode badge — the two-mode discriminator introduced by
       Migration 016. Unknown/missing values degrade to a neutral "Home"
       chip: pre-migration rows are residential by definition. */
    function modeBadge(mode) {
        var known = mode === "residential" || mode === "commercial";
        var isCommercial = mode === "commercial";
        var badge = G.textEl(
            "span",
            "mode-badge " + (isCommercial ? "mode-badge--commercial" : "mode-badge--residential"),
            known ? (isCommercial ? "Building / Society / School / Company" : "Home / Bungalow") : "Home / Bungalow"
        );
        return badge;
    }

    function statusBadge(status) {
        var badge = G.textEl("span", "status-badge status-badge--" + (ALLOWED_STATUSES.indexOf(status) !== -1 ? status : "unknown"));
        badge.textContent = G.statusLabel(status);
        return badge;
    }

    function onViewClick(id, button) {
        return function () {
            openDetails(id, button);
        };
    }

    function renderRows(bookings) {
        clearTable();
        setEmpty(bookings.length === 0);

        bookings.forEach(function (b) {
            var tr = document.createElement("tr");

            var tdId = G.textEl("td", "", "#" + b.id);
            var tdCustomer = document.createElement("td");
            tdCustomer.appendChild(G.textEl("span", "", b.name || "—"));
            // V4-PB: booking mode chip — Home/Bungalow vs Building/Society/…
            tdCustomer.appendChild(document.createElement("br"));
            tdCustomer.appendChild(modeBadge(b.booking_mode));

            var tdService = G.textEl("td", "", G.serviceName(b.service));
            var tdArea = G.textEl("td", "", (b.city || "—") + (b.locality ? " / " + b.locality : ""));
            var tdDate = G.textEl("td", "", G.formatDate(b.preferred_date));
            var tdTime = G.textEl("td", "", b.preferred_time || "—");

            var tdStatus = document.createElement("td");
            tdStatus.appendChild(statusBadge(b.status));

            var tdConfirmed = G.textEl("td", "", G.formatDate(b.confirmed_date));
            var tdAssigned = G.textEl("td", "", b.assigned_to || "—");

            var tdCreated = G.textEl("td", "", G.formatDateTime(b.created_at));

            var tdAction = document.createElement("td");
            var viewBtn = G.textEl("button", "admin-btn admin-btn--small", "View");
            viewBtn.type = "button";
            viewBtn.setAttribute("aria-label", "View booking " + b.id);
            viewBtn.addEventListener("click", onViewClick(b.id, viewBtn));
            tdAction.appendChild(viewBtn);

            tr.appendChild(tdId);
            tr.appendChild(tdCustomer);
            tr.appendChild(tdService);
            tr.appendChild(tdArea);
            tr.appendChild(tdDate);
            tr.appendChild(tdTime);
            tr.appendChild(tdStatus);
            tr.appendChild(tdConfirmed);
            tr.appendChild(tdAssigned);
            tr.appendChild(tdCreated);
            tr.appendChild(tdAction);

            if (els.tbody) els.tbody.appendChild(tr);
        });
    }

    function updatePagination() {
        if (!els.pageInfo) return;
        els.pageInfo.textContent = "Page " + (state.totalPages === 0 ? 1 : state.page + 1) + " of " + Math.max(state.totalPages, 1);
        if (els.prevBtn) els.prevBtn.disabled = state.page <= 0;
        if (els.nextBtn) els.nextBtn.disabled = state.page >= state.totalPages - 1;
    }

    function loadBookings() {
        if (state.loading) return;
        state.loading = true;
        setListError("");
        setEmpty(false);
        setListStatus("Loading bookings…");
        if (els.refreshBtn) els.refreshBtn.disabled = true;

        var qs = "limit=" + PAGE_SIZE + "&offset=" + state.page * PAGE_SIZE;
        if (state.status) qs += "&status=" + encodeURIComponent(state.status);

        G.adminFetch("/api/admin/bookings?" + qs)
            .then(function (res) {
                if (!res.ok || !res.data || !Array.isArray(res.data.bookings)) {
                    setListStatus("");
                    setListError(
                        res.data && res.data.error && res.data.error.message
                            ? "Something went wrong. Please try again."
                            : "Something went wrong. Please try again."
                    );
                    clearTable();
                    updatePagination();
                    return;
                }
                state.total = typeof res.data.total === "number" ? res.data.total : res.data.bookings.length;
                state.totalPages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
                if (state.page >= state.totalPages) {
                    state.page = Math.max(0, state.totalPages - 1);
                    return loadBookings();
                }
                renderRows(res.data.bookings);
                setListStatus("");
                updatePagination();
            })
            .catch(function (err) {
                setListStatus("");
                setListError(safeMessageFor(err));
                clearTable();
                updatePagination();
            })
            .then(function () {
                state.loading = false;
                if (els.refreshBtn) els.refreshBtn.disabled = false;
            });
    }

    /* ---------- booking details modal ---------- */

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

    function openDetails(id, triggerButton) {
        els.lastFocused = triggerButton || null;
        if (els.modal) els.modal.hidden = false;
        var body = els.detailBody;
        if (body) {
            body.textContent = "";
            body.appendChild(G.textEl("p", "admin-detail-loading", "Loading booking…"));
        }
        if (els.detailError) {
            els.detailError.textContent = "";
            els.detailError.hidden = true;
        }
        if (els.detailSuccess) {
            els.detailSuccess.textContent = "";
            els.detailSuccess.hidden = true;
        }

        G.adminFetch("/api/admin/bookings/" + encodeURIComponent(id))
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.booking) {
                    renderDetailError(res.data && res.data.error && res.data.error.code === "NOT_FOUND" ? "Booking not found." : "Something went wrong. Please try again.");
                    return;
                }
                renderDetail(res.data.booking);
            })
            .catch(function (err) {
                renderDetailError(safeMessageFor(err));
            });
    }

    function renderDetailError(message) {
        var body = els.detailBody;
        if (!body) return;
        body.textContent = "";
        var p = G.textEl("p", "admin-alert", message);
        p.setAttribute("role", "alert");
        body.appendChild(p);
    }

    function lifecycleNode(status) {
        var MAIN = ["pending", "confirmed", "assigned", "in_progress", "completed"];
        var steps = MAIN.slice();
        if (status === "cancelled") steps.push("cancelled");
        var wrap = document.createElement("div");
        wrap.className = "admin-lifecycle";
        wrap.setAttribute("aria-label", "Booking lifecycle");
        for (var i = 0; i < steps.length; i++) {
            if (i > 0) {
                wrap.appendChild(G.textEl("span", "admin-lifecycle__arrow", "→"));
            }
            var step = G.textEl("span", "admin-lifecycle__step", G.statusLabel(steps[i]));
            if (steps[i] === status) {
                step.className += " admin-lifecycle__current";
                step.setAttribute("aria-current", "step");
            }
            wrap.appendChild(step);
        }
        return wrap;
    }

    function notificationTypeLabel(t) {
        var labels = {
            BOOKING_CREATED: "Booking created",
            BOOKING_CONFIRMED: "Booking confirmed",
            BOOKING_ASSIGNED: "Booking assigned",
            BOOKING_IN_PROGRESS: "Service in progress",
            BOOKING_COMPLETED: "Booking completed",
            BOOKING_CANCELLED: "Booking cancelled",
            PAYMENT_SUCCESS: "Payment success",
            PAYMENT_FAILED: "Payment failed",
            QUOTE_SENT: "Quotation sent",
            QUOTE_ACCEPTED: "Quotation accepted",
            QUOTE_REJECTED: "Quotation declined",
            QUOTE_EXPIRED: "Quotation expired",
        };
        return labels[t] || (t ? String(t) : "Unknown");
    }

    function notificationStatusLabel(s) {
        var labels = { pending: "Pending", sent: "Sent", failed: "Failed" };
        return labels[s] || (s ? String(s) : "—");
    }

    function notificationsNode(list) {
        if (!list || list.length === 0) {
            return G.textEl("span", "", "No notifications yet");
        }
        var wrap = document.createElement("ul");
        wrap.className = "admin-notifications";
        list.forEach(function (n) {
            var li = document.createElement("li");
            li.textContent =
                notificationTypeLabel(n.type) +
                " — " +
                notificationStatusLabel(n.status) +
                (n.channel ? " (" + n.channel + ")" : "") +
                " — " +
                (G.formatDateTime(n.created_at) || "—");
            wrap.appendChild(li);
        });
        return wrap;
    }

    /* V4-P2: quotations linked to the booking (list view, safe fields). */
    function quotationsNode(list) {
        if (!list || list.length === 0) {
            return G.textEl("span", "", "No quotations yet");
        }
        var wrap = document.createElement("ul");
        wrap.className = "admin-quotations-mini";
        list.forEach(function (q) {
            var li = document.createElement("li");
            li.textContent =
                (q.quotation_number || "Quotation #" + q.id) +
                " — " +
                quotationStatusLabel(q.status) +
                " — ₹ " +
                formatPaise(q.total_paise) +
                " — " +
                (G.formatDate(q.issue_date) || "—");
            wrap.appendChild(li);
        });
        return wrap;
    }

    /* ---------- Phase G2: workflow visibility (quote → payment → invoice → plan) ----------
       Everything here reads fields the protected detail endpoint already
       returns. Safe fields only — no tokens, no provider payloads. */

    function invoiceStatusLabel(status) {
        var labels = { draft: "Draft", issued: "Issued", paid: "Paid", cancelled: "Cancelled", void: "Void" };
        return labels[status] || (status ? String(status) : "—");
    }

    function planStatusLabel(status) {
        var labels = { active: "Active", completed: "Completed", cancelled: "Cancelled", expired: "Expired" };
        return labels[status] || (status ? String(status) : "—");
    }

    /* Phase G3: a sent quotation whose validity window has lapsed is
       effectively expired — the server already refuses customer responses. */
    function todayIso() {
        var d = new Date();
        var pad = function (n) { return (n < 10 ? "0" : "") + n; };
        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    }

    function isQuotationExpired(q) {
        if (!q || q.status !== "sent" || !q.valid_until) return false;
        var s = String(q.valid_until).slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(s) && s < todayIso();
    }

    function safeList(list, emptyText, lineFor) {
        if (!list || list.length === 0) return G.textEl("span", "", emptyText);
        var wrap = document.createElement("ul");
        wrap.className = "admin-quotations-mini";
        list.forEach(function (item) {
            wrap.appendChild(G.textEl("li", "", lineFor(item)));
        });
        return wrap;
    }

    function invoicesNode(list) {
        return safeList(list, "No invoices yet", function (inv) {
            return (
                (inv.invoice_number || "Invoice") +
                " — " + invoiceStatusLabel(inv.status) +
                " — ₹ " + formatPaise(inv.total_paise) +
                " — " + (G.formatDate(inv.issue_date) || "—")
            );
        });
    }

    function servicePlansNode(list) {
        return safeList(list, "No service plans yet", function (p) {
            return (
                (p.plan_number || "Plan #" + p.id) +
                " — " + planStatusLabel(p.status) +
                " — " + (G.formatDate(p.start_date) || "—") +
                " to " + (G.formatDate(p.end_date) || "—") +
                " (" + (p.total_services || 0) + " services)"
            );
        });
    }

    /* A single at-a-glance workflow summary: latest quotation, payment,
       invoice and service plan for the booking. */
    function workflowSummaryNode(b) {
        var quotations = b.quotations || [];
        var latestQuote = quotations.length ? quotations[0] : null; // list is newest first
        var invoices = b.invoices || [];
        var plans = b.service_plans || [];
        var rows = [
            ["Quotation", latestQuote ? quotationStatusLabel(latestQuote.status) + (isQuotationExpired(latestQuote) ? " (expired)" : "") : "Not created"],
            ["Payment", b.payment ? paymentStatusLabel(b.payment.status) : "Not created"],
            ["Invoice", invoices.length ? invoiceStatusLabel(invoices[0].status) : "Not created"],
            ["Service plan", plans.length ? planStatusLabel(plans[0].status) : "Not created"],
        ];
        var dl = document.createElement("dl");
        dl.className = "admin-workflow";
        rows.forEach(function (pair) {
            var row = document.createElement("div");
            row.className = "admin-workflow__row";
            row.appendChild(G.textEl("dt", "", pair[0]));
            row.appendChild(G.textEl("dd", "", pair[1]));
            dl.appendChild(row);
        });
        return dl;
    }

    /* Phase G2/G6: workflow-aware actions. `requires_quotation` is decided by
       the SERVER (booking-workflow.service.js) — the UI only reflects it:
         commercial/institutional → Create Quotation (when none exists) → send
                                    → customer accepts → payment → invoice
         residential (home/bungalow) → direct service (no quotation step)
       Service-plan creation reuses the existing P5 flow in every case. */
    function gotoButton(label, href) {
        var btn = G.textEl("button", "admin-btn admin-btn--small", label);
        btn.type = "button";
        btn.addEventListener("click", function () {
            window.location.href = href;
        });
        return btn;
    }

    function workflowActions(b) {
        var box = document.createElement("div");
        box.className = "admin-workflow-actions";
        box.appendChild(G.textEl("h3", "", "Workflow"));

        var hasQuotation = (b.quotations || []).length > 0;
        var hasPlan = (b.service_plans || []).length > 0;

        if (b.requires_quotation) {
            box.appendChild(
                G.textEl(
                    "p",
                    "admin-help",
                    "Commercial/institutional booking — create a quotation and send it for customer acceptance before payment."
                )
            );
            box.appendChild(
                hasQuotation
                    ? gotoButton("Open Quotations", "quotations.html")
                    : gotoButton("Create Quotation", "quotations.html?bookingId=" + encodeURIComponent(b.id))
            );
        } else {
            box.appendChild(
                G.textEl(
                    "p",
                    "admin-help",
                    "Direct service booking (home / bungalow) — no quotation step is required. Confirm the service, then use the existing payment workflow if applicable."
                )
            );
        }

        // Phase G6: service-plan handoff through the existing P5 system.
        box.appendChild(
            hasPlan
                ? gotoButton("Open Service Plans", "plans.html")
                : gotoButton("Create Service Plan", "plans.html?bookingId=" + encodeURIComponent(b.id))
        );

        return box;
    }

    function renderDetail(b) {
        var body = els.detailBody;
        if (!body) return;
        body.textContent = "";

        var dl = document.createElement("dl");
        dl.className = "admin-detail-list";

        dl.appendChild(detailRow("Booking ID", "#" + b.id));
        // V4-PB: booking mode + organization details (commercial only).
        dl.appendChild(detailRow("Booking type", modeBadge(b.booking_mode)));
        if (b.booking_mode === "commercial") {
            if (b.org_name) dl.appendChild(detailRow("Organization / Building / Society", b.org_name));
            if (b.org_type) dl.appendChild(detailRow("Premises type", orgTypeLabel(b.org_type)));
            if (b.org_contact_name) dl.appendChild(detailRow("Contact person", b.org_contact_name));
            // Phase B+: approximate scope of a commercial property.
            if (b.units_count) dl.appendChild(detailRow("Premises / units", b.units_count));
        } else if (b.property_type) {
            // Phase B+: residential property type (Home / Bungalow only).
            dl.appendChild(detailRow("Property type", propertyTypeLabel(b.property_type)));
        }
        dl.appendChild(detailRow("Customer name", b.name));
        dl.appendChild(detailRow("Phone", b.phone));
        dl.appendChild(detailRow("Email", b.email));
        dl.appendChild(detailRow("Service", G.serviceName(b.service)));
        dl.appendChild(detailRow("Full service address", b.address));
        dl.appendChild(detailRow("Locality", b.locality));
        dl.appendChild(detailRow("City", b.city));
        dl.appendChild(detailRow("Pincode", b.pincode));
        dl.appendChild(detailRow("Preferred date", G.formatDate(b.preferred_date)));
        dl.appendChild(detailRow("Preferred time", b.preferred_time));
        dl.appendChild(detailRow("Customer message", b.message));
        dl.appendChild(detailRow("Current status", statusBadge(b.status)));
        dl.appendChild(detailRow("Lifecycle", lifecycleNode(b.status)));
        dl.appendChild(detailRow("Confirmed date", G.formatDate(b.confirmed_date)));
        dl.appendChild(detailRow("Confirmed time", b.confirmed_time));
        dl.appendChild(detailRow("Assigned to", b.assigned_to));
        dl.appendChild(detailRow("Admin notes", b.admin_notes));
        dl.appendChild(detailRow("Service started", G.formatDateTime(b.service_started_at)));
        dl.appendChild(detailRow("Service completed", G.formatDateTime(b.service_completed_at)));
        dl.appendChild(detailRow("Created", G.formatDateTime(b.created_at)));
        dl.appendChild(detailRow("Updated", G.formatDateTime(b.updated_at)));

        // V3-P3: payment visibility (admin-only, protected API data).
        // No secrets — only status, amount, currency, provider and the
        // provider's non-secret payment identifier.
        if (b.payment) {
            dl.appendChild(detailRow("Payment Status", paymentStatusLabel(b.payment.status)));
            dl.appendChild(detailRow("Amount", "₹ " + formatPaise(b.payment.amount_paise)));
            dl.appendChild(detailRow("Currency", b.payment.currency || "INR"));
            dl.appendChild(detailRow("Provider", b.payment.provider || "—"));
            dl.appendChild(detailRow("Provider Payment ID", b.payment.provider_payment_id || "—"));
            dl.appendChild(detailRow("Payment Date", G.formatDateTime(b.payment.paid_at)));
        } else {
            dl.appendChild(detailRow("Payment", "No payment yet"));
        }

        // V4-P1: notification trail (protected API data, safe fields only).
        dl.appendChild(detailRow("Notifications", notificationsNode(b.notifications)));

        // V4-P2: quotations linked to this booking (safe fields only).
        dl.appendChild(detailRow("Quotations", quotationsNode(b.quotations)));

        // Phase G2: end-to-end workflow visibility + linked invoices/plans.
        dl.appendChild(
            detailRow(
                "Required flow",
                b.requires_quotation
                    ? "Quotation → Payment → Invoice → Service Plan"
                    : "Direct service → Payment → Invoice → Service Plan"
            )
        );
        dl.appendChild(detailRow("Workflow", workflowSummaryNode(b)));
        dl.appendChild(detailRow("Invoices", invoicesNode(b.invoices)));
        dl.appendChild(detailRow("Service plans", servicePlansNode(b.service_plans)));

        body.appendChild(dl);

        // Phase G2/G6: workflow-aware actions (server-classified).
        body.appendChild(workflowActions(b));

        // Status management (backend is the authority; only VALID next
        // lifecycle steps are offered).
        var statusBox = document.createElement("div");
        statusBox.className = "admin-status-control";
        var next = G.allowedNextStatuses(b.status);
        if (next.length > 0) {
            var statusLabel = G.textEl("label", "", "Update status");
            statusLabel.setAttribute("for", "detail-status-select");
            statusBox.appendChild(statusLabel);

            var select = document.createElement("select");
            select.id = "detail-status-select";
            next.forEach(function (s) {
                var opt = document.createElement("option");
                opt.value = s;
                opt.textContent = G.statusLabel(s);
                select.appendChild(opt);
            });
            statusBox.appendChild(select);

            var updateBtn = G.textEl("button", "admin-btn admin-btn--primary", "Update Status");
            updateBtn.type = "button";
            updateBtn.id = "detail-status-update";
            updateBtn.addEventListener("click", function () {
                updateStatus(b.id, select.value, updateBtn);
            });
            statusBox.appendChild(updateBtn);
        } else {
            var terminal = G.textEl(
                "p",
                "admin-status-control__terminal",
                "This booking is " + G.statusLabel(b.status).toLowerCase() + " — no further status changes."
            );
            statusBox.appendChild(terminal);
        }

        body.appendChild(statusBox);

        // V4-P1: schedule & notes (confirmed date/time, assignment, notes).
        body.appendChild(scheduleNotesForm(b));
    }

    function updateStatus(id, status, button) {
        if (ALLOWED_STATUSES.indexOf(status) === -1) {
            showDetailMessage("error", "Invalid status. Please choose a valid status.");
            return;
        }
        if (button) button.disabled = true;
        showDetailMessage("success", "");

        G.adminFetch("/api/admin/bookings/" + encodeURIComponent(id) + "/status", {
            method: "PATCH",
            body: JSON.stringify({ status: status }),
        })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    var msg =
                        res.data && res.data.error && res.data.error.code === "NOT_FOUND"
                            ? "Booking not found."
                            : "Something went wrong. Please try again.";
                    showDetailMessage("error", msg);
                    return;
                }
                // Honest message — no email/WhatsApp notification claims exist.
                // Refresh detail + list + summary so everything stays in sync,
                // then surface the success message (detail refresh resets it).
                openDetails(id, els.lastFocused);
                loadBookings();
                loadSummary();
                showDetailMessage("success", "Booking #" + id + " status updated to " + G.statusLabel(status) + ".");
            })
            .catch(function (err) {
                showDetailMessage("error", safeMessageFor(err));
            })
            .then(function () {
                if (button) button.disabled = false;
            });
    }

    /* ---------- schedule & notes (V4-P1) ---------- */

    function scheduleNotesForm(b) {
        var box = document.createElement("div");
        box.className = "admin-detail-form";
        box.appendChild(G.textEl("h3", "", "Schedule & Notes"));

        var dateLabel = G.textEl("label", "", "Confirmed date");
        dateLabel.setAttribute("for", "detail-confirmed-date");
        box.appendChild(dateLabel);
        var dateInput = document.createElement("input");
        dateInput.type = "date";
        dateInput.id = "detail-confirmed-date";
        if (b.confirmed_date) dateInput.value = b.confirmed_date;
        box.appendChild(dateInput);

        var timeLabel = G.textEl("label", "", "Confirmed time");
        timeLabel.setAttribute("for", "detail-confirmed-time");
        box.appendChild(timeLabel);
        var timeSelect = document.createElement("select");
        timeSelect.id = "detail-confirmed-time";
        var unset = document.createElement("option");
        unset.value = "";
        unset.textContent = "Not set";
        if (!b.confirmed_time) unset.selected = true;
        timeSelect.appendChild(unset);
        G.TIME_SLOTS.forEach(function (s) {
            var opt = document.createElement("option");
            opt.value = s;
            opt.textContent = G.timeSlotLabel(s);
            if (s === b.confirmed_time) opt.selected = true;
            timeSelect.appendChild(opt);
        });
        box.appendChild(timeSelect);

        var assignLabel = G.textEl("label", "", "Assigned to");
        assignLabel.setAttribute("for", "detail-assigned-to");
        box.appendChild(assignLabel);
        var assignInput = document.createElement("input");
        assignInput.type = "text";
        assignInput.id = "detail-assigned-to";
        assignInput.maxLength = 120;
        if (b.assigned_to) assignInput.value = b.assigned_to;
        box.appendChild(assignInput);

        var notesLabel = G.textEl("label", "", "Internal notes");
        notesLabel.setAttribute("for", "detail-admin-notes");
        box.appendChild(notesLabel);
        var notesInput = document.createElement("textarea");
        notesInput.id = "detail-admin-notes";
        notesInput.rows = 3;
        notesInput.maxLength = 2000;
        if (b.admin_notes) notesInput.textContent = b.admin_notes;
        box.appendChild(notesInput);

        var saveBtn = G.textEl("button", "admin-btn admin-btn--primary", "Save Details");
        saveBtn.type = "button";
        saveBtn.id = "detail-save";
        saveBtn.addEventListener("click", function () {
            saveDetails(b, saveBtn);
        });
        box.appendChild(saveBtn);

        return box;
    }

    function saveDetails(b, button) {
        var body = {};
        var dateInput = document.getElementById("detail-confirmed-date");
        var timeSelect = document.getElementById("detail-confirmed-time");
        var assignInput = document.getElementById("detail-assigned-to");
        var notesInput = document.getElementById("detail-admin-notes");

        if (dateInput && dateInput.value && dateInput.value !== String(b.confirmed_date || "")) {
            body.confirmedDate = dateInput.value;
        }
        if (timeSelect && timeSelect.value && timeSelect.value !== String(b.confirmed_time || "")) {
            body.confirmedTime = timeSelect.value;
        }
        if (assignInput && assignInput.value.trim() !== String(b.assigned_to || "").trim()) {
            body.assignedTo = assignInput.value.trim();
        }
        if (notesInput && notesInput.value.trim() !== String(b.admin_notes || "").trim()) {
            // Empty string clears the notes — the backend accepts it.
            body.adminNotes = notesInput.value.trim();
        }

        if (Object.keys(body).length === 0) {
            showDetailMessage("error", "No changes to save.");
            return;
        }
        if (button) button.disabled = true;

        G.adminFetch("/api/admin/bookings/" + encodeURIComponent(b.id), {
            method: "PATCH",
            body: JSON.stringify(body),
        })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    var msg =
                        res.data && res.data.error && res.data.error.code === "NOT_FOUND"
                            ? "Booking not found."
                            : "Something went wrong. Please try again.";
                    showDetailMessage("error", msg);
                    return;
                }
                openDetails(b.id, els.lastFocused);
                loadBookings();
                loadSummary();
                showDetailMessage("success", "Booking #" + b.id + " details saved.");
            })
            .catch(function (err) {
                showDetailMessage("error", safeMessageFor(err));
            })
            .then(function () {
                if (button) button.disabled = false;
            });
    }

    function showDetailMessage(kind, message) {
        var box = kind === "error" ? els.detailError : els.detailSuccess;
        if (!box) return;
        box.textContent = message;
        box.hidden = !message;
        box.setAttribute("role", kind === "error" ? "alert" : "status");
    }

    function closeModal() {
        if (els.modal) els.modal.hidden = true;
        if (els.lastFocused && els.lastFocused.focus) {
            els.lastFocused.focus();
            els.lastFocused = null;
        }
    }

    function paymentStatusLabel(status) {
        var labels = {
            pending: "Pending",
            authorized: "Authorized",
            paid: "Paid",
            failed: "Failed",
            cancelled: "Cancelled",
            refunded: "Refunded",
        };
        return labels[status] || (status ? String(status) : "—");
    }

    /* V4-P2 quotation status labels (mirror the backend lifecycle). */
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

    function formatPaise(paise) {
        if (typeof paise !== "number" || isNaN(paise)) return "—";
        return (paise / 100).toFixed(2);
    }

    /* Phase B+: residential property-type labels (mirror PROPERTY_TYPES). */
    function propertyTypeLabel(propertyType) {
        var labels = {
            "1rk": "1 RK",
            "1bhk": "1 BHK",
            "2bhk": "2 BHK",
            "3bhk": "3 BHK",
            bungalow: "Bungalow",
            other: "Other",
        };
        return labels[propertyType] || (propertyType ? String(propertyType) : "—");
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

    /* ---------- logout ---------- */

    function onLogout() {
        // Clears the token and returns to login. Protected UI is unusable
        // without the token; any subsequent protected call gets 401.
        G.logout();
    }

    /* ---------- init ---------- */

    function cacheElements() {
        els.tbody = document.getElementById("bookings-body");
        els.listStatus = document.getElementById("list-status");
        els.listError = document.getElementById("list-error");
        els.emptyState = document.getElementById("empty-state");
        els.pageInfo = document.getElementById("page-info");
        els.prevBtn = document.getElementById("prev-btn");
        els.nextBtn = document.getElementById("next-btn");
        els.refreshBtn = document.getElementById("refresh-btn");
        els.statusFilter = document.getElementById("status-filter");
        els.modal = document.getElementById("detail-modal");
        els.detailBody = document.getElementById("detail-body");
        els.detailError = document.getElementById("detail-error");
        els.detailSuccess = document.getElementById("detail-success");
        els.detailClose = document.getElementById("detail-close");
        els.logoutBtn = document.getElementById("logout-btn");
    }

    function init() {
        G.requireAuth();
        cacheElements();

        if (els.statusFilter) {
            els.statusFilter.addEventListener("change", function () {
                state.status = els.statusFilter.value;
                state.page = 0;
                loadBookings();
            });
        }
        if (els.refreshBtn) {
            els.refreshBtn.addEventListener("click", function () {
                loadBookings();
                loadSummary();
            });
        }
        if (els.prevBtn) {
            els.prevBtn.addEventListener("click", function () {
                if (state.page > 0) {
                    state.page -= 1;
                    loadBookings();
                }
            });
        }
        if (els.nextBtn) {
            els.nextBtn.addEventListener("click", function () {
                if (state.page < state.totalPages - 1) {
                    state.page += 1;
                    loadBookings();
                }
            });
        }
        if (els.detailClose) els.detailClose.addEventListener("click", closeModal);
        if (els.modal) {
            els.modal.addEventListener("click", function (ev) {
                if (ev.target && ev.target.classList && ev.target.classList.contains("admin-modal__backdrop")) closeModal();
            });
            document.addEventListener("keydown", function (ev) {
                if (ev.key === "Escape" && !els.modal.hidden) closeModal();
            });
        }
        if (els.logoutBtn) els.logoutBtn.addEventListener("click", onLogout);

        loadSummary();
        loadBookings();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();