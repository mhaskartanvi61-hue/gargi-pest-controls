/* ============================================================================
   Gargi Pest Controls — V3-P2 admin dashboard logic (internal UI only).
   Uses the protected V3-P1 endpoints:
     GET   /api/admin/bookings?status=&limit=&offset=
     GET   /api/admin/bookings/:id
     PATCH /api/admin/bookings/:id/status   (body: { status })
   All customer-controlled content is rendered with textContent (no
   innerHTML), preventing XSS. The backend is the authority for statuses;
   this UI never bypasses backend validation.
   ========================================================================== */
(function () {
    "use strict";

    var G = window.GPCAdmin;

    var ALLOWED_STATUSES = ["pending", "confirmed", "completed", "cancelled"];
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
            var tdCustomer = G.textEl("td", "", b.name || "—");

            var tdService = G.textEl("td", "", G.serviceName(b.service));
            var tdArea = G.textEl("td", "", (b.city || "—") + (b.locality ? " / " + b.locality : ""));
            var tdDate = G.textEl("td", "", G.formatDate(b.preferred_date));
            var tdTime = G.textEl("td", "", b.preferred_time || "—");

            var tdStatus = document.createElement("td");
            tdStatus.appendChild(statusBadge(b.status));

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

    function renderDetail(b) {
        var body = els.detailBody;
        if (!body) return;
        body.textContent = "";

        var dl = document.createElement("dl");
        dl.className = "admin-detail-list";

        dl.appendChild(detailRow("Booking ID", "#" + b.id));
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

        body.appendChild(dl);

        // Status management (backend is the authority).
        var statusBox = document.createElement("div");
        statusBox.className = "admin-status-control";
        var statusLabel = G.textEl("label", "", "Update status");
        statusLabel.setAttribute("for", "detail-status-select");
        statusBox.appendChild(statusLabel);

        var select = document.createElement("select");
        select.id = "detail-status-select";
        ALLOWED_STATUSES.forEach(function (s) {
            var opt = document.createElement("option");
            opt.value = s;
            opt.textContent = G.statusLabel(s);
            if (s === b.status) opt.selected = true;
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

        body.appendChild(statusBox);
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

    function formatPaise(paise) {
        if (typeof paise !== "number" || isNaN(paise)) return "—";
        return (paise / 100).toFixed(2);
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