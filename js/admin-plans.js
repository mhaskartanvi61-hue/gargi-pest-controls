/* ============================================================================
   Gargi Pest Controls — V4-P5 admin recurring service plans (internal UI).
   Restructured workflow: Overview → Create Plan → Existing Plans → Plan
   Details (with the plan's own Service Occurrences).

   Uses the protected V4-P5 endpoints:
     POST  /api/admin/service-plans                       (create)
     GET   /api/admin/service-plans                       (list; `total` feeds
                                                          the summary cards)
     GET   /api/admin/service-plans/:id                   (detail incl. the
                                                          plan's occurrences)
     PATCH /api/admin/service-plans/occurrences/:id/complete
     PATCH /api/admin/service-plans/:id/cancel
     POST  /api/admin/service-plans/expire                (expiry pass)
     POST  /api/admin/service-plans/reminders/sweep       (idempotent sweep)
   All dynamic content is rendered with textContent (no innerHTML) — XSS-safe.
   Plan creation never charges anyone; payment stays independent.
   ========================================================================== */
(function () {
    "use strict";

    var G = window.GPCAdmin;

    var PLAN_PAGE_SIZE = 20;

    /* ---------- state (single source of truth) ---------- */

    var state = {
        // Summary cards — totals come from the existing list API (`total`).
        summary: { seq: 0 },
        // Plans list — seq guards against stale/out-of-order responses.
        plans: { status: "", page: 0, total: 0, totalPages: 1, seq: 0 },
        // Selected plan detail — occurrences load ONLY after a selection.
        detail: { planId: null, planNumber: "", seq: 0 },
        create: { submitting: false },
    };

    var els = {};

    /* ---------- shared helpers ---------- */

    function textEl(tag, className, textValue) {
        return G.textEl(tag, className, textValue);
    }

    function setStatus(el, message) {
        if (!el) return;
        el.textContent = message || "";
        el.hidden = !message;
    }

    function safeMessageFor(err) {
        if (err && err.code === "NETWORK_ERROR") {
            return "Unable to connect to the server. Please try again.";
        }
        if (err && err.code === "SESSION_EXPIRED") {
            return "Your admin session has expired. Please log in again.";
        }
        return "Request failed. Please try again.";
    }

    function formatPaise(paise) {
        var n = Number(paise);
        if (!isFinite(n) || n === null) return null;
        return "₹ " + (n / 100).toFixed(2);
    }

    function planStatusLabel(s) {
        var labels = { active: "Active", completed: "Completed", cancelled: "Cancelled", expired: "Expired" };
        return labels[s] || (s ? String(s) : "—");
    }

    function occStatusLabel(s) {
        var labels = { scheduled: "Scheduled", completed: "Completed", cancelled: "Cancelled" };
        return labels[s] || (s ? String(s) : "—");
    }

    /* ---------- STEP 1: plan overview (existing API totals only) ---------- */

    function setSummaryValue(key, value) {
        var el = els.summaryValues[key];
        if (!el) return;
        el.textContent = value === null || value === undefined ? "—" : String(value);
    }

    function loadSummary() {
        var seq = ++state.summary.seq;
        var defs = [
            { key: "total", qs: "limit=1" },
            { key: "active", qs: "limit=1&status=active" },
            { key: "completed", qs: "limit=1&status=completed" },
            { key: "cancelled", qs: "limit=1&status=cancelled" },
            { key: "expired", qs: "limit=1&status=expired" },
        ];
        Promise.all(
            defs.map(function (d) {
                return G.adminFetch("/api/admin/service-plans?" + d.qs)
                    .then(function (res) {
                        var total = res.ok && res.data && typeof res.data.total === "number" ? res.data.total : null;
                        return { key: d.key, total: total };
                    })
                    .catch(function () {
                        return { key: d.key, total: null };
                    });
            })
        ).then(function (results) {
            if (seq !== state.summary.seq) return; // stale — a newer refresh won
            var totals = {};
            results.forEach(function (r) { totals[r.key] = r.total; });
            var closed =
                totals.cancelled === null || totals.expired === null ? null : totals.cancelled + totals.expired;
            setSummaryValue("total", totals.total);
            setSummaryValue("active", totals.active);
            setSummaryValue("completed", totals.completed);
            setSummaryValue("closed", closed);
        });
    }

    /* ---------- STEP 3: existing service plans ---------- */

    function setBusyButtons(disabled) {
        [els.planRefreshBtn, els.planExpireBtn, els.planSweepBtn].forEach(function (b) {
            if (b) b.disabled = disabled;
        });
    }

    function updatePlanPagination() {
        if (!els.planPageInfo) return;
        els.planPageInfo.textContent =
            "Page " + (state.plans.totalPages === 0 ? 1 : state.plans.page + 1) + " of " + Math.max(state.plans.totalPages, 1);
        if (els.planPrevBtn) els.planPrevBtn.disabled = state.plans.page <= 0;
        if (els.planNextBtn) els.planNextBtn.disabled = state.plans.page >= state.plans.totalPages - 1;
    }

    function highlightSelectedRow() {
        if (!els.plansBody) return;
        var rows = els.plansBody.querySelectorAll("tr");
        for (var i = 0; i < rows.length; i++) {
            var selected = Number(rows[i].getAttribute("data-plan-id")) === state.detail.planId;
            if (selected) rows[i].classList.add("is-selected");
            else rows[i].classList.remove("is-selected");
            var btn = rows[i].querySelector("button");
            if (btn) {
                if (selected) btn.setAttribute("aria-pressed", "true");
                else btn.removeAttribute("aria-pressed");
            }
        }
    }

    function renderPlanRows(plans) {
        if (!els.plansBody) return;
        els.plansBody.textContent = ""; // always rebuild — never append to stale rows
        if (els.planEmptyState) els.planEmptyState.hidden = plans.length !== 0;

        plans.forEach(function (p) {
            var tr = document.createElement("tr");
            tr.setAttribute("data-plan-id", String(p.id));
            if (state.detail.planId === p.id) tr.classList.add("is-selected");

            tr.appendChild(textEl("td", "admin-table__strong", p.planNumber || "#" + p.id));
            tr.appendChild(textEl("td", "", "#" + p.bookingId));
            tr.appendChild(textEl("td", "", p.durationMonths + " months"));
            tr.appendChild(textEl("td", "", String(p.totalServices)));
            tr.appendChild(textEl("td", "", G.formatDate(p.startDate)));
            tr.appendChild(textEl("td", "", G.formatDate(p.endDate)));

            var tdStatus = document.createElement("td");
            tdStatus.appendChild(textEl("span", "status-badge status-badge--p-" + p.status, planStatusLabel(p.status)));
            tr.appendChild(tdStatus);

            var tdAction = document.createElement("td");
            var viewBtn = textEl("button", "admin-btn admin-btn--small", "View details");
            viewBtn.type = "button";
            viewBtn.setAttribute("aria-label", "View details for plan " + (p.planNumber || "#" + p.id));
            if (state.detail.planId === p.id) viewBtn.setAttribute("aria-pressed", "true");
            viewBtn.addEventListener("click", function () {
                selectPlan(p.id);
            });
            tdAction.appendChild(viewBtn);
            tr.appendChild(tdAction);

            els.plansBody.appendChild(tr);
        });
    }

    function loadPlans(options) {
        options = options || {};
        if (options.resetPage) state.plans.page = 0;

        var seq = ++state.plans.seq;
        setStatus(els.planListError, "");
        setStatus(els.planListStatus, "Loading plans…");
        setBusyButtons(true);
        if (els.planPrevBtn) els.planPrevBtn.disabled = true;
        if (els.planNextBtn) els.planNextBtn.disabled = true;

        var qs = "limit=" + PLAN_PAGE_SIZE + "&offset=" + state.plans.page * PLAN_PAGE_SIZE;
        if (state.plans.status) qs += "&status=" + encodeURIComponent(state.plans.status);

        G.adminFetch("/api/admin/service-plans?" + qs)
            .then(function (res) {
                if (seq !== state.plans.seq) return; // stale — ignore
                if (!res.ok || !res.data || !Array.isArray(res.data.plans)) {
                    setStatus(els.planListStatus, "");
                    setStatus(els.planListError, "Could not load the service plans. Press Refresh to try again.");
                    if (els.plansBody) els.plansBody.textContent = "";
                    if (els.planEmptyState) els.planEmptyState.hidden = true;
                    updatePlanPagination();
                    return;
                }
                state.plans.total = typeof res.data.total === "number" ? res.data.total : res.data.plans.length;
                state.plans.totalPages = Math.max(1, Math.ceil(state.plans.total / PLAN_PAGE_SIZE));
                if (state.plans.page >= state.plans.totalPages) {
                    state.plans.page = Math.max(0, state.plans.totalPages - 1);
                    return loadPlans(); // fresh token — safe to re-request
                }
                renderPlanRows(res.data.plans);
                setStatus(els.planListStatus, options.doneMessage || "");
                updatePlanPagination();
            })
            .catch(function (err) {
                if (seq !== state.plans.seq) return;
                setStatus(els.planListStatus, "");
                setStatus(els.planListError, safeMessageFor(err));
            })
            .then(function () {
                if (seq !== state.plans.seq) return;
                setBusyButtons(false);
                updatePlanPagination();
            });
    }

    /* ---------- STEP 4/5: plan details + occurrences ---------- */

    function setDetailVisible(part) {
        // part: "empty" | "loading" | "error" | "content"
        if (els.planDetailEmpty) els.planDetailEmpty.hidden = part !== "empty";
        if (els.planDetailLoading) els.planDetailLoading.hidden = part !== "loading";
        if (els.planDetailContent) els.planDetailContent.hidden = part !== "content";
        var hasError = part === "error";
        if (els.planDetailError) els.planDetailError.hidden = !hasError;
        if (els.planDetailRetry) els.planDetailRetry.hidden = !hasError;
        if (els.planDetailSub) {
            els.planDetailSub.textContent =
                part === "empty"
                    ? "Select a service plan to view its scheduled occurrences."
                    : "Details for the plan selected in the list above.";
        }
    }

    function detailRow(label, value) {
        var row = document.createElement("div");
        row.className = "admin-detail-row";
        row.appendChild(textEl("dt", "admin-detail-label", label));
        var dd = document.createElement("dd");
        dd.className = "admin-detail-value";
        dd.textContent = value === undefined || value === null || value === "" ? "—" : String(value);
        row.appendChild(dd);
        return row;
    }

    function renderOccurrences(occurrences) {
        if (!els.occBody) return;
        els.occBody.textContent = ""; // rebuild — never append to stale rows
        if (els.occEmptyState) els.occEmptyState.hidden = occurrences.length !== 0;

        occurrences.forEach(function (o) {
            var tr = document.createElement("tr");
            tr.appendChild(textEl("td", "admin-table__strong", String(o.occurrenceNumber)));
            tr.appendChild(textEl("td", "", G.formatDate(o.dueDate)));

            var tdStatus = document.createElement("td");
            tdStatus.appendChild(textEl("span", "status-badge status-badge--o-" + o.status, occStatusLabel(o.status)));
            tr.appendChild(tdStatus);

            tr.appendChild(textEl("td", "", o.technician || "—"));
            tr.appendChild(textEl("td", "", o.completedAt ? G.formatDateTime(o.completedAt) : "—"));

            var tdAction = document.createElement("td");
            if (o.status === "scheduled") {
                var btn = textEl("button", "admin-btn admin-btn--small", "Mark completed");
                btn.type = "button";
                btn.setAttribute(
                    "aria-label",
                    "Mark service " + o.occurrenceNumber + " of plan " + state.detail.planNumber + " completed"
                );
                btn.addEventListener("click", function () {
                    completeOccurrence(o.id, btn);
                });
                tdAction.appendChild(btn);
            } else {
                tdAction.appendChild(document.createTextNode("—"));
            }
            tr.appendChild(tdAction);

            els.occBody.appendChild(tr);
        });
    }

    function renderDetail(plan) {
        state.detail.planNumber = plan.planNumber || "";
        setDetailVisible("content");

        // Plan Information — only fields the API actually returns.
        var info = els.planDetailInfo;
        info.textContent = "";
        info.appendChild(detailRow("Plan number", plan.planNumber));

        var statusRow = document.createElement("div");
        statusRow.className = "admin-detail-row";
        statusRow.appendChild(textEl("dt", "admin-detail-label", "Status"));
        var statusValue = document.createElement("dd");
        statusValue.className = "admin-detail-value";
        statusValue.appendChild(textEl("span", "status-badge status-badge--p-" + plan.status, planStatusLabel(plan.status)));
        statusRow.appendChild(statusValue);
        info.appendChild(statusRow);

        info.appendChild(detailRow("Booking", "#" + plan.bookingId));
        info.appendChild(detailRow("Duration", plan.durationMonths + " months"));
        info.appendChild(detailRow("Services in plan", String(plan.totalServices)));
        info.appendChild(detailRow("Services per year", String(plan.servicesPerYear)));
        info.appendChild(detailRow("Start date", G.formatDate(plan.startDate)));
        info.appendChild(detailRow("End date", G.formatDate(plan.endDate)));
        var amount = formatPaise(plan.amountPaise);
        if (amount !== null) info.appendChild(detailRow("Plan amount (informational)", amount + " " + (plan.currency || "INR")));
        if (plan.notes) info.appendChild(detailRow("Notes (internal)", plan.notes));

        // Occurrences arrive with the plan detail — no separate request.
        renderOccurrences(Array.isArray(plan.occurrences) ? plan.occurrences : []);

        // Plan-level actions.
        var actions = els.planActions;
        actions.textContent = "";
        if (plan.status === "active") {
            var cancelBtn = textEl("button", "admin-btn", "Cancel Plan");
            cancelBtn.type = "button";
            cancelBtn.setAttribute("aria-label", "Cancel plan " + plan.planNumber);
            cancelBtn.addEventListener("click", function () {
                cancelPlan(plan.id, cancelBtn);
            });
            actions.appendChild(cancelBtn);
        }
    }

    function selectPlan(planId) {
        if (!planId) return;
        state.detail.planId = planId;
        var seq = ++state.detail.seq;

        setDetailVisible("loading");
        setStatus(els.occListError, "");
        if (els.occRefreshBtn) els.occRefreshBtn.disabled = true;
        highlightSelectedRow();

        G.adminFetch("/api/admin/service-plans/" + encodeURIComponent(planId))
            .then(function (res) {
                if (seq !== state.detail.seq || state.detail.planId !== planId) return; // stale — ignore
                if (!res.ok || !res.data || !res.data.plan) {
                    var notFound = res.status === 404;
                    setDetailVisible("error");
                    setStatus(
                        els.planDetailError,
                        notFound
                            ? "This plan is no longer available. Refresh the list and select another plan."
                            : "Could not load this plan's details. Press Retry to try again."
                    );
                    if (els.planDetailRetry) els.planDetailRetry.hidden = notFound;
                    return;
                }
                renderDetail(res.data.plan);
            })
            .catch(function (err) {
                if (seq !== state.detail.seq || state.detail.planId !== planId) return;
                setDetailVisible("error");
                setStatus(els.planDetailError, safeMessageFor(err));
            })
            .then(function () {
                if (seq !== state.detail.seq) return;
                if (els.occRefreshBtn) els.occRefreshBtn.disabled = false;
            });
    }

    /* Refresh everything the plan change touches — once each. */
    function refreshAfterPlanChange() {
        loadSummary();
        loadPlans();
        if (state.detail.planId) selectPlan(state.detail.planId);
    }

    function completeOccurrence(occurrenceId, button) {
        if (button) button.disabled = true;
        G.adminFetch("/api/admin/service-plans/occurrences/" + encodeURIComponent(occurrenceId) + "/complete", {
            method: "PATCH",
            body: JSON.stringify({}),
        })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    var msg = "Could not complete the occurrence. Please refresh.";
                    if (res.data && res.data.error && res.data.error.code === "INVALID_STATUS_TRANSITION") {
                        msg = "That occurrence can no longer be completed.";
                    }
                    setStatus(els.occListError, msg);
                    return;
                }
                setStatus(els.occListError, "");
                refreshAfterPlanChange();
            })
            .catch(function (err) {
                setStatus(els.occListError, safeMessageFor(err));
            })
            .then(function () {
                if (button) button.disabled = false;
            });
    }

    function cancelPlan(planId, button) {
        if (button) button.disabled = true;
        G.adminFetch("/api/admin/service-plans/" + encodeURIComponent(planId) + "/cancel", {
            method: "PATCH",
            body: JSON.stringify({}),
        })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    var msg = "Could not cancel the plan. Refresh to see its current status.";
                    if (res.data && res.data.error && res.data.error.code === "INVALID_STATUS_TRANSITION") {
                        msg = "This plan can no longer be cancelled.";
                    }
                    setStatus(els.planDetailError, msg);
                    return;
                }
                refreshAfterPlanChange();
            })
            .catch(function (err) {
                setStatus(els.planDetailError, safeMessageFor(err));
            })
            .then(function () {
                if (button) button.disabled = false;
            });
    }

    /* ---------- STEP 2: create service plan ---------- */

    function submitCreate(event) {
        event.preventDefault();
        if (state.create.submitting) return;
        setStatus(els.planCreateError, "");
        setStatus(els.planCreateSuccess, "");

        var bookingId = Number(els.planBookingId && els.planBookingId.value);
        var durationMonths = Number(els.planDuration && els.planDuration.value);
        var totalServices = Number(els.planServices && els.planServices.value);
        var startDate = els.planStart ? els.planStart.value : "";

        if (!Number.isInteger(bookingId) || bookingId < 1) {
            setStatus(els.planCreateError, "Please enter a valid booking ID.");
            return;
        }
        if (!Number.isInteger(durationMonths) || durationMonths < 1 || durationMonths > 60) {
            setStatus(els.planCreateError, "Duration must be between 1 and 60 months.");
            return;
        }
        if (!Number.isInteger(totalServices) || totalServices < 1 || totalServices > 104) {
            setStatus(els.planCreateError, "Number of services must be between 1 and 104.");
            return;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
            setStatus(els.planCreateError, "Please choose a start date.");
            return;
        }

        var body = {
            bookingId: bookingId,
            durationMonths: durationMonths,
            totalServices: totalServices,
            startDate: startDate,
        };
        var notes = els.planNotes && els.planNotes.value.trim();
        if (notes) body.notes = notes;

        state.create.submitting = true;
        if (els.planCreateSave) els.planCreateSave.disabled = true;

        G.adminFetch("/api/admin/service-plans", { method: "POST", body: JSON.stringify(body) })
            .then(function (res) {
                if (!res.ok || !res.data || !res.data.success) {
                    var msg = "Could not create the plan. Please check the booking ID.";
                    if (res.data && res.data.error && res.data.error.code === "NOT_FOUND") {
                        msg = "Booking not found. Please check the booking ID.";
                    } else if (res.data && res.data.error && res.data.error.details && res.data.error.details[0]) {
                        msg = res.data.error.details[0].message;
                    }
                    setStatus(els.planCreateError, msg);
                    return;
                }
                var created = res.data.plan;
                var count = res.data.occurrences && res.data.occurrences.length ? res.data.occurrences.length : 0;
                setStatus(
                    els.planCreateSuccess,
                    "Service plan " + (created && created.planNumber ? created.planNumber : "") +
                        " created with " + count + " scheduled service(s). The list below has been refreshed."
                );
                if (els.planCreateForm) els.planCreateForm.reset();

                // Refresh each view once; the new plan sits at the top of the
                // list (server sorts newest first), so go back to page 1.
                loadSummary();
                loadPlans({ resetPage: true });
                if (created && created.id) selectPlan(created.id);
                if (els.planDetailPanel && els.planDetailPanel.scrollIntoView) els.planDetailPanel.scrollIntoView();
            })
            .catch(function (err) {
                setStatus(els.planCreateError, safeMessageFor(err));
            })
            .then(function () {
                state.create.submitting = false;
                if (els.planCreateSave) els.planCreateSave.disabled = false;
            });
    }

    /* ---------- maintenance actions (unchanged API) ---------- */

    function runExpirePass(button) {
        if (button) button.disabled = true;
        G.adminFetch("/api/admin/service-plans/expire", { method: "POST" })
            .then(function (res) {
                if (res.ok && res.data && res.data.success) {
                    loadSummary();
                    loadPlans({ doneMessage: "Expiry pass complete — " + res.data.expired + " plan(s) expired." });
                } else {
                    setStatus(els.planListError, "Expiry pass failed. Please try again.");
                }
            })
            .catch(function (err) {
                setStatus(els.planListError, safeMessageFor(err));
            })
            .then(function () {
                if (button) button.disabled = false;
            });
    }

    function runSweep(button) {
        if (button) button.disabled = true;
        G.adminFetch("/api/admin/service-plans/reminders/sweep", { method: "POST" })
            .then(function (res) {
                if (res.ok && res.data && res.data.success) {
                    var msg =
                        "Reminder sweep complete — " + res.data.enqueued + " reminder(s) enqueued of " +
                        res.data.windows + " window(s). Re-running cannot duplicate.";
                    loadSummary();
                    loadPlans({ doneMessage: msg });
                } else {
                    setStatus(els.planListError, "Reminder sweep failed. Please try again.");
                }
            })
            .catch(function (err) {
                setStatus(els.planListError, safeMessageFor(err));
            })
            .then(function () {
                if (button) button.disabled = false;
            });
    }

    /* ---------- element caching + init ---------- */

    function cacheElements() {
        els.summaryValues = {};
        var stats = document.querySelectorAll("[data-plan-stat]");
        for (var i = 0; i < stats.length; i++) {
            els.summaryValues[stats[i].getAttribute("data-plan-stat")] = stats[i];
        }

        els.planCreateForm = document.getElementById("plan-create-form");
        els.planCreateError = document.getElementById("plan-create-error");
        els.planCreateSuccess = document.getElementById("plan-create-success");
        els.planCreateSave = document.getElementById("plan-create-save");
        els.planBookingId = document.getElementById("plan-booking-id");
        els.planDuration = document.getElementById("plan-duration");
        els.planServices = document.getElementById("plan-services");
        els.planStart = document.getElementById("plan-start");
        els.planNotes = document.getElementById("plan-notes");

        els.plansBody = document.getElementById("plans-body");
        els.planListStatus = document.getElementById("plan-list-status");
        els.planListError = document.getElementById("plan-list-error");
        els.planEmptyState = document.getElementById("plan-empty-state");
        els.planPageInfo = document.getElementById("plan-page-info");
        els.planPrevBtn = document.getElementById("plan-prev-btn");
        els.planNextBtn = document.getElementById("plan-next-btn");
        els.planRefreshBtn = document.getElementById("plan-refresh-btn");
        els.planStatusFilter = document.getElementById("plan-status-filter");
        els.planExpireBtn = document.getElementById("plan-expire-btn");
        els.planSweepBtn = document.getElementById("plan-sweep-btn");

        els.planDetailPanel = document.getElementById("plan-detail-panel");
        els.planDetailSub = document.getElementById("plan-detail-sub");
        els.planDetailEmpty = document.getElementById("plan-detail-empty");
        els.planDetailLoading = document.getElementById("plan-detail-loading");
        els.planDetailError = document.getElementById("plan-detail-error");
        els.planDetailRetry = document.getElementById("plan-detail-retry");
        els.planDetailContent = document.getElementById("plan-detail-content");
        els.planDetailInfo = document.getElementById("plan-detail-info");
        els.occRefreshBtn = document.getElementById("occ-refresh-btn");
        els.occListStatus = document.getElementById("occ-list-status");
        els.occListError = document.getElementById("occ-list-error");
        els.occBody = document.getElementById("occurrences-body");
        els.occEmptyState = document.getElementById("occ-empty-state");
        els.planActions = document.getElementById("plan-actions");

        els.logoutBtn = document.getElementById("logout-btn");
    }

    /* ---------- Phase G5: booking → service-plan handoff ----------
       `plans.html?bookingId=<id>` pre-fills the create form's booking field.
       Convenience only — the server validates the booking on create. */
    function prefillFromQuery() {
        var bookingId = G.bookingIdFromQuery();
        if (!bookingId) return false;
        if (els.planBookingId) els.planBookingId.value = String(bookingId);
        var panel = document.getElementById("plan-create-panel");
        if (panel && panel.scrollIntoView) panel.scrollIntoView();
        return true;
    }

    function init() {
        G.requireAuth();
        cacheElements();

        // Create plan.
        if (els.planCreateForm) els.planCreateForm.addEventListener("submit", submitCreate);

        // Plans list.
        if (els.planStatusFilter) {
            els.planStatusFilter.addEventListener("change", function () {
                state.plans.status = els.planStatusFilter.value;
                state.plans.page = 0;
                loadPlans();
            });
        }
        if (els.planRefreshBtn) {
            els.planRefreshBtn.addEventListener("click", function () {
                loadSummary();
                loadPlans();
            });
        }
        if (els.planPrevBtn) {
            els.planPrevBtn.addEventListener("click", function () {
                if (state.plans.page > 0) {
                    state.plans.page -= 1;
                    loadPlans();
                }
            });
        }
        if (els.planNextBtn) {
            els.planNextBtn.addEventListener("click", function () {
                if (state.plans.page < state.plans.totalPages - 1) {
                    state.plans.page += 1;
                    loadPlans();
                }
            });
        }
        if (els.planExpireBtn) {
            els.planExpireBtn.addEventListener("click", function () {
                runExpirePass(els.planExpireBtn);
            });
        }
        if (els.planSweepBtn) {
            els.planSweepBtn.addEventListener("click", function () {
                runSweep(els.planSweepBtn);
            });
        }

        // Plan details + occurrences.
        if (els.planDetailRetry) {
            els.planDetailRetry.addEventListener("click", function () {
                if (state.detail.planId) selectPlan(state.detail.planId);
            });
        }
        if (els.occRefreshBtn) {
            els.occRefreshBtn.addEventListener("click", function () {
                if (state.detail.planId) selectPlan(state.detail.planId);
            });
        }

        if (els.logoutBtn) els.logoutBtn.addEventListener("click", function () { G.logout(); });

        // Initial state: summary + plans load; NO occurrence request until a
        // plan is selected.
        setDetailVisible("empty");
        loadSummary();
        loadPlans();
        prefillFromQuery();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
