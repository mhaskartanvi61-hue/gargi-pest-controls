/* ============================================================================
   Gargi Pest Controls — V3-P2 admin login page logic.
   POSTs { username, password } to /api/auth/login (V3-P1 contract), stores
   the returned Bearer JWT in sessionStorage and moves to the dashboard.
   - uniform safe error for invalid credentials (never reveals whether the
     username exists)
   - explicit handling for 429 / 400 / 5xx / network failure / bad responses
   - no credentials ever logged, stored beyond the session, or put in URLs
   ========================================================================== */
(function () {
    "use strict";

    var form = document.getElementById("admin-login-form");
    var usernameInput = document.getElementById("username");
    var passwordInput = document.getElementById("password");
    var errorBox = document.getElementById("login-error");
    var submitBtn = document.getElementById("login-submit");
    var expiredNotice = document.getElementById("login-expired");
    var originalBtnText = submitBtn ? submitBtn.textContent : "Sign In";

    function showError(message) {
        if (!errorBox) return;
        errorBox.textContent = message;
        errorBox.hidden = false;
    }

    function hideError() {
        if (!errorBox) return;
        errorBox.textContent = "";
        errorBox.hidden = true;
    }

    function setBusy(busy) {
        if (!submitBtn) return;
        submitBtn.disabled = busy;
        submitBtn.textContent = busy ? "Signing in…" : originalBtnText;
    }

    function safeServerMessage(status) {
        // Generic, safe messages only — never echo backend internals.
        if (status === 400) return "Please check your login details and try again.";
        if (status === 401) return "Invalid username or password.";
        if (status === 429) return "Too many login attempts. Please try again later.";
        if (status === 403) return "You are not authorized to sign in.";
        if (status >= 500) return "Something went wrong. Please try again.";
        return "Something went wrong. Please try again.";
    }

    function handleResult(res) {
        if (res.ok && res.data && res.data.success && res.data.token) {
            // Store only the token. Never the username/password.
            window.GPCAdmin.setToken(res.data.token);
            window.GPCAdmin.redirectToDashboard();
            return;
        }
        showError(safeServerMessage(res.status));
    }

    function handleFailure(err) {
        // fetch() rejects with TypeError on network failure; never expose it.
        if (err instanceof TypeError || (err && err.code === "NETWORK_ERROR")) {
            showError("Unable to connect to the server. Please try again.");
            return;
        }
        showError("Something went wrong. Please try again.");
    }

    function onSubmit(event) {
        event.preventDefault();
        hideError();

        var username = usernameInput ? usernameInput.value.trim() : "";
        var password = passwordInput ? passwordInput.value : "";

        if (!username || !password) {
            showError("Please enter your username and password.");
            return;
        }

        setBusy(true);
        window
            .fetch(window.GPCAdmin.apiBaseUrl() + "/api/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ username: username, password: password }),
            })
            .then(function (res) {
                return res
                    .json()
                    .then(function (data) {
                        return { ok: res.ok, status: res.status, data: data };
                    })
                    .catch(function () {
                        return { ok: res.ok, status: res.status, data: null };
                    });
            })
            .then(handleResult)
            .catch(handleFailure)
            .then(function () {
                setBusy(false);
            });
    }

    if (form) form.addEventListener("submit", onSubmit);

    // Session-expired redirects land here with ?expired=1 (from admin.js).
    try {
        if (/[?&]expired=1/.test(window.location.search) && expiredNotice) {
            expiredNotice.hidden = false;
        }
    } catch (e) {
        /* ignore */
    }
})();