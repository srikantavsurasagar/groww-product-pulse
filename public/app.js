const $ = (id) => document.getElementById(id);

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
}

let session = { authEnabled: false, authenticated: false, user: null, csrfToken: null };
let currentProposal = null;
let busy = false;

const canDecide = () => !session.authEnabled || session.user?.role === "approver";

async function api(path, options = {}) {
  const method = (options.method ?? "GET").toUpperCase();
  const headers = { "Content-Type": "application/json", ...(options.headers ?? {}) };
  if (session.csrfToken && method !== "GET" && method !== "HEAD") headers["X-CSRF-Token"] = session.csrfToken;
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && session.authEnabled) {
    session = { ...session, authenticated: false, user: null, csrfToken: null };
    showLogin("Your session expired. Sign in again.");
  }
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

function setMessage(text, kind = "") {
  const message = $("message");
  message.textContent = text;
  message.className = `message ${kind}`.trim();
}

function pill(label, ok) {
  return el("span", { class: `pill ${ok ? "ok" : "off"}`, text: label });
}

function showLogin(text = "") {
  $("login").hidden = false;
  $("app").hidden = true;
  $("status").hidden = true;
  $("run").hidden = true;
  $("session").replaceChildren();
  if (text) setMessage(text, "error");
  else if (session.authEnabled) setMessage("");
  $("login-username").focus();
}

function showApp() {
  $("login").hidden = true;
  $("app").hidden = false;
  $("status").hidden = false;
  $("run").hidden = false;
}

function renderSession() {
  if (!session.authEnabled) {
    $("session").replaceChildren(pill("Local mode", true));
    return;
  }
  if (!session.authenticated) {
    $("session").replaceChildren();
    return;
  }
  $("session").replaceChildren(
    el("span", { text: `${session.user.username} (${session.user.role})` }),
    el("button", { type: "button", id: "logout", text: "Sign out" }),
  );
}

const STATUS_LABELS = { pending: "Waiting for approval", running: "Running", done: "Done", failed: "Failed", rejected: "Rejected", blocked: "Blocked" };

async function renderStatus() {
  const status = await api("/api/status");
  const provider = status.llmProvider ? status.llmProvider[0].toUpperCase() + status.llmProvider.slice(1) : "LLM";
  $("status").replaceChildren(
    pill(status.llmReady ? `${provider} ready (${status.models.chat})` : `${provider} not configured`, status.llmReady),
    pill(status.notionConfigured ? "Notion configured" : "Notion not configured", status.notionConfigured),
    pill(status.gmailAuthorised ? "Gmail authorised" : "Gmail not authorised", status.gmailAuthorised),
    pill(`Reviews: ${status.reviewsFile}`, true),
  );
}

function renderThemes(proposal) {
  $("themes").replaceChildren(
    ...proposal.topThemes.map((theme) =>
      el("li", {}, [
        el("strong", { text: `${theme.name}: ` }),
        el("span", { text: `${theme.size} reviews (${Math.round(theme.share * 100)}%), ${theme.recentCount} in the recent half of the window. ${theme.description}` }),
      ]),
    ),
  );
}

function renderQuotes(proposal) {
  $("quotes").replaceChildren(
    ...proposal.quotes.map((quote) =>
      el("blockquote", { class: "quote" }, [
        el("p", { text: `"${quote.quote}"` }),
        el("footer", { class: "muted", text: `${quote.theme} · ${quote.source === "app_store" ? "App Store" : "Google Play"} · ${quote.rating} star${quote.rating === 1 ? "" : "s"} · ${quote.date}` }),
      ]),
    ),
  );
}

function renderFee(proposal) {
  const fee = proposal.feeIssue;
  $("fee").replaceChildren(
    el("p", {}, [el("strong", { text: fee.label })]),
    el("p", { class: "muted", text: `${fee.confusion} reviews say the charge is unclear, hidden or unexpected. ${fee.mentions} fee-related reviews in total, ${fee.priceComplaints} only say it is high.` }),
  );
}

function renderExplainer(proposal) {
  const explainer = proposal.feeExplainer;
  $("explainer").replaceChildren(
    el("ul", { class: "list" }, explainer.bullets.map((bullet) => el("li", { text: bullet }))),
    el("p", { class: "muted" }, [
      el("span", { text: "Official sources: " }),
      ...explainer.sourceLinks.flatMap((link, index) => [
        index > 0 ? el("span", { text: " · " }) : null,
        el("a", { href: link.url, target: "_blank", rel: "noopener noreferrer", text: link.publisher }),
      ]).filter(Boolean),
    ]),
    el("p", { class: "muted", text: `Last checked: ${explainer.lastChecked}` }),
  );
}

function actionPreview(action) {
  if (action.id === "notion-append") {
    const entry = action.arguments.children.length;
    return el("pre", { class: "preview", text: `Appends ${entry} blocks to ${action.target}.\n\n${JSON.stringify(action.arguments.children.slice(0, 4), null, 2)}\n...` });
  }
  const to = Array.isArray(action.arguments.to)
    ? action.arguments.to.join(", ")
    : action.arguments.to || "(no recipient: draft only)";
  return el("pre", { class: "preview", text: `To: ${to}\nSubject: ${action.arguments.subject}\n\n${action.arguments.body}` });
}

function renderActions(proposal, isBusy) {
  const pending = proposal.actions.filter((action) => action.status === "pending");
  const allowed = canDecide();
  const cards = proposal.actions.map((action) => {
    const canApprove = action.status === "pending" && !isBusy && allowed;
    const outcome = action.error
      ? el("p", { class: "error", text: `Error: ${action.error}` })
      : action.result
        ? el("p", { class: "success", text: `Result: ${action.result.summary}` })
        : action.blockedReason
          ? el("p", { class: "muted", text: action.blockedReason })
          : null;
    return el("article", { class: `action ${action.status}` }, [
      el("header", {}, [
        el("h3", { text: action.label }),
        el("span", { class: `pill ${action.status}`, text: STATUS_LABELS[action.status] ?? action.status }),
      ]),
      el("p", { class: "muted", text: `Tool: ${action.server}.${action.tool} · Target: ${action.target}` }),
      actionPreview(action),
      outcome,
      canApprove
        ? el("div", { class: "bulk" }, [
            el("button", { type: "button", class: "primary", "data-action": action.id, text: `Approve: ${action.label.split(" (")[0]}` }),
            el("button", { type: "button", class: "danger", "data-reject": action.id, text: `Reject: ${action.label.split(" (")[0]}` }),
          ])
        : null,
      action.status === "pending" && !allowed
        ? el("p", { class: "muted", text: "View-only account: an approver must decide this action." })
        : null,
    ].filter(Boolean));
  });

  const bulk = pending.length
    ? allowed
      ? el("div", { class: "bulk" }, [
          el("button", { type: "button", class: "primary", "data-bulk": "approve", disabled: isBusy ? "" : null, text: `Approve all ${pending.length} pending` }),
          el("button", { type: "button", class: "danger", "data-bulk": "reject", disabled: isBusy ? "" : null, text: "Reject pending" }),
        ])
      : el("p", { class: "muted", text: "Your account has view-only access. An approver can run or reject these actions." })
    : el("p", { class: "muted", text: "No pending actions for this proposal." });

  $("actions").replaceChildren(bulk, ...cards);
}

function renderProposal(proposal) {
  currentProposal = proposal;
  if (!proposal) return;
  renderThemes(proposal);
  renderQuotes(proposal);
  renderFee(proposal);
  $("pulse").textContent = proposal.weeklyPulse;
  $("pulse").className = "";
  renderExplainer(proposal);
  renderActions(proposal, busy);
}

async function loadLatest() {
  const { proposal } = await api("/api/proposal");
  renderProposal(proposal);
  await loadAudit();
}

async function loadAudit() {
  const { entries } = await api("/api/audit");
  $("audit").textContent = entries.length
    ? entries.map((entry) => `${entry.at}  ${entry.event.padEnd(9)} ${entry.actionId ?? ""}  ${entry.actor ?? ""}${entry.error ? `  (${entry.error})` : ""}`).join("\n")
    : "No approvals recorded yet.";
  $("audit").className = entries.length ? "" : "muted";
}

async function decide(decision, actionIds) {
  if (!currentProposal) return;
  if (!canDecide()) {
    setMessage("Your account has view-only access.", "error");
    return;
  }
  if (!window.confirm(decision === "approve" ? "Run the approved action(s)? Nothing else will run." : "Reject the pending action(s)?")) return;
  busy = true;
  renderActions(currentProposal, busy);
  setMessage(decision === "approve" ? "Running approved actions…" : "Recording rejection…");
  try {
    const { proposal } = await api(`/api/proposals/${encodeURIComponent(currentProposal.id)}/decision`, {
      method: "POST",
      body: JSON.stringify({ decision, actions: actionIds, confirm: true }),
    });
    setMessage(decision === "approve" ? "Approved actions finished. See the outcomes below." : "Rejected.", "success");
    currentProposal = proposal;
  } catch (error) {
    setMessage(error.message, "error");
  } finally {
    busy = false;
    renderActions(currentProposal, busy);
    await loadAudit().catch(() => {});
  }
}

$("actions").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || busy || !currentProposal) return;
  if (button.dataset.action) decide("approve", [button.dataset.action]);
  if (button.dataset.reject) decide("reject", [button.dataset.reject]);
  if (button.dataset.bulk === "approve") {
    decide("approve", currentProposal.actions.filter((action) => action.status === "pending").map((action) => action.id));
  }
  if (button.dataset.bulk === "reject") {
    decide("reject", currentProposal.actions.filter((action) => action.status === "pending").map((action) => action.id));
  }
});

$("session").addEventListener("click", async (event) => {
  if (event.target.id !== "logout") return;
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(session.csrfToken ? { "X-CSRF-Token": session.csrfToken } : {}) },
      credentials: "same-origin",
      body: "{}",
    });
  } finally {
    session = { authEnabled: session.authEnabled, authenticated: false, user: null, csrfToken: null };
    currentProposal = null;
    showLogin();
    setMessage("Signed out.", "success");
  }
});

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("login-error").textContent = "";
  const username = $("login-username").value.trim();
  const password = $("login-password").value;
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ username, password }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Sign in failed (${response.status})`);
    session = { authEnabled: result.authEnabled, authenticated: result.authenticated, user: result.user, csrfToken: result.csrfToken };
    $("login-password").value = "";
    showApp();
    renderSession();
    await Promise.all([renderStatus(), loadLatest()]);
    setMessage(`Signed in as ${session.user.username}.`, "success");
  } catch (error) {
    $("login-error").textContent = error.message;
  }
});

$("run").addEventListener("click", async () => {
  if (busy) return;
  if (!canDecide()) {
    setMessage("Your account has view-only access.", "error");
    return;
  }
  busy = true;
  $("run").disabled = true;
  setMessage("Running the analysis. This takes a minute or two (embeddings, clustering, classification, official-source checks).");
  try {
    const { proposal, reviews, pulseWords } = await api("/api/run", { method: "POST", body: "{}" });
    renderProposal(proposal);
    setMessage(`Analysed ${reviews} reviews. The pulse is ${pulseWords} words. Approve or reject the MCP actions below.`, "success");
  } catch (error) {
    setMessage(error.message, "error");
  } finally {
    busy = false;
    $("run").disabled = false;
  }
});

async function boot() {
  try {
    const response = await fetch("/api/auth/session", { credentials: "same-origin" });
    const result = await response.json().catch(() => ({}));
    session = { authEnabled: Boolean(result.authEnabled), authenticated: Boolean(result.authenticated), user: result.user ?? null, csrfToken: result.csrfToken ?? null };
    if (session.authEnabled && !session.authenticated) {
      showLogin();
      return;
    }
    showApp();
    renderSession();
    await Promise.all([renderStatus(), loadLatest()]);
  } catch (error) {
    setMessage(error.message, "error");
  }
}

boot();
