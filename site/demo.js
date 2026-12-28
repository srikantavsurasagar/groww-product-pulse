(function () {
  "use strict";

  const initialReport = window.GROWW_REPORT || (window.GROWW_DEMO ? window.GROWW_DEMO.report : null);
  if (!initialReport) return;

  const STATUS_LABELS = { pending: "Pending", approved: "Approved", rejected: "Rejected" };
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const $ = (id) => document.getElementById(id);

  const state = {
    report: null,
    requests: [],
    initial: [],
    filter: "pending",
    selectedId: null,
    activity: [],
  };

  function h(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === "class") node.className = value;
        else if (key === "text") node.textContent = value;
        else node.setAttribute(key, value === true ? "" : value);
      }
    }
    for (const child of children || []) {
      if (child === null || child === undefined) continue;
      node.append(child);
    }
    return node;
  }

  function formatDate(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    const formatted = new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }).format(date);
    return `${formatted} UTC`;
  }

  function formatUtc(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return `${date.toISOString().replace("T", " ").slice(0, 16)} UTC`;
  }

  const pct = (share) => `${Math.round(Number(share || 0) * 100)}%`;

  function pill(status) {
    return h("span", { class: `pill ${status}`, text: STATUS_LABELS[status] || status });
  }

  function setAnalysisStatus(text, kind) {
    const node = $("analysis-status");
    if (!node) return;
    node.textContent = text || "";
    node.className = `analysis-status${kind ? ` ${kind}` : ""}`;
  }

  function appendInline(parent, text) {
    const source = String(text ?? "");
    const pattern = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
    let lastIndex = 0;
    let match;
    while ((match = pattern.exec(source))) {
      if (match.index > lastIndex) parent.append(document.createTextNode(source.slice(lastIndex, match.index)));
      if (match[1] !== undefined) {
        parent.append(h("strong", { text: match[1] }));
      } else {
        parent.append(h("a", { href: match[3], target: "_blank", rel: "noopener noreferrer", text: match[2] }));
      }
      lastIndex = pattern.lastIndex;
    }
    if (lastIndex < source.length) parent.append(document.createTextNode(source.slice(lastIndex)));
  }

  function markdownNodes(markdown) {
    const nodes = [];
    let list = null;
    let listType = null;
    const closeList = () => {
      list = null;
      listType = null;
    };
    const heading = (tag, content) => {
      const node = h(tag);
      appendInline(node, content);
      return node;
    };
    for (const rawLine of String(markdown ?? "").split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (/^###\s+/.test(line)) {
        closeList();
        nodes.push(heading("h3", line.replace(/^###\s+/, "")));
      } else if (/^##\s+/.test(line)) {
        closeList();
        nodes.push(heading("h2", line.replace(/^##\s+/, "")));
      } else if (/^#\s+/.test(line)) {
        closeList();
        nodes.push(heading("h1", line.replace(/^#\s+/, "")));
      } else if (/^>\s?/.test(line)) {
        closeList();
        const quote = h("blockquote");
        appendInline(quote, line.replace(/^>\s?/, ""));
        nodes.push(quote);
      } else if (/^\d+\.\s+/.test(line)) {
        if (listType !== "ol") {
          closeList();
          list = h("ol");
          listType = "ol";
          nodes.push(list);
        }
        const item = h("li");
        appendInline(item, line.replace(/^\d+\.\s+/, ""));
        list.append(item);
      } else if (/^[-*]\s+/.test(line)) {
        if (listType !== "ul") {
          closeList();
          list = h("ul");
          listType = "ul";
          nodes.push(list);
        }
        const item = h("li");
        appendInline(item, line.replace(/^[-*]\s+/, ""));
        list.append(item);
      } else if (!line.trim()) {
        closeList();
      } else {
        closeList();
        const paragraph = h("p");
        appendInline(paragraph, line);
        nodes.push(paragraph);
      }
    }
    return nodes;
  }

  function metric(value, label) {
    return h("div", { class: "metric" }, [h("strong", { text: String(value) }), h("span", { text: label })]);
  }

  function setLink(id, item) {
    const link = $(id);
    if (!link) return;
    if (item?.href) {
      link.href = item.href;
      link.hidden = false;
    } else {
      link.hidden = true;
    }
  }

  function renderReport(report) {
    const proposal = report.proposal;
    const analysis = report.analysis;
    const downloads = new Map((report.downloads || []).map((item) => [item.key, item]));

    const meta = $("report-meta");
    if (meta) meta.textContent = `Latest report: ${formatDate(report.generatedAt)} · ${report.proposalId}`;

    setLink("pulse-pdf-link", downloads.get("pulsePdf"));
    setLink("explainer-pdf-link", downloads.get("explainerPdf"));

    const metrics = $("metrics");
    if (metrics) {
      metrics.replaceChildren(
        metric(analysis.corpus.total, "one- to three-star reviews"),
        metric(`${analysis.corpus.appStore} / ${analysis.corpus.playStore}`, "App Store / Google Play"),
        metric(analysis.pulseWords, "words in the pulse (limit 250)"),
        metric(`${proposal.feeIssue.confusion} of ${proposal.feeIssue.mentions}`, "fee reviews confused by trade charges"),
      );
    }

    const themes = $("themes-list");
    if (themes) {
      themes.replaceChildren(
        ...proposal.topThemes.map((theme) =>
          h("li", {}, [
            h("strong", { text: `${theme.name}: ` }),
            h("span", {
              text: `${theme.size} reviews (${pct(theme.share)}), ${theme.recentCount} in the recent half of the window. ${theme.description}`,
            }),
          ]),
        ),
      );
    }

    const fee = $("fee-issue-content");
    if (fee) {
      const note = h("p", { class: "note" });
      note.append("The original plan was exit load. It appears in ");
      note.append(h("strong", { text: String(analysis.exitLoadMentions ?? 0) }));
      note.append(
        ` of the ${analysis.corpus.total} reviews, so the explainer follows what reviewers actually raised: trade charges shown at sell and in the P&L.`,
      );
      fee.replaceChildren(
        h("p", {}, [h("strong", { text: proposal.feeIssue.label })]),
        h("p", {
          class: "muted",
          text: `${proposal.feeIssue.confusion} reviews say the charge is unclear, hidden or unexpected. ${proposal.feeIssue.mentions} fee-related reviews in total; ${proposal.feeIssue.priceComplaints} only say it is high.`,
        }),
        note,
      );
    }

    const quotes = $("quotes-list");
    if (quotes) {
      quotes.replaceChildren(
        ...proposal.quotes.map((quote) =>
          h("blockquote", { class: "quote" }, [
            h("p", { text: `"${quote.quote}"` }),
            h("footer", {
              class: "muted",
              text: `${quote.theme} · ${quote.source === "app_store" ? "App Store" : "Google Play"} · ${quote.rating} star${
                quote.rating === 1 ? "" : "s"
              } · ${quote.date}`,
            }),
          ]),
        ),
      );
    }

    const pulse = $("pulse-markdown");
    if (pulse) pulse.replaceChildren(...markdownNodes(proposal.weeklyPulse));

    const explainer = $("explainer-content");
    if (explainer) {
      const sourcesLine = h("p", { class: "muted" });
      sourcesLine.append("Official sources: ");
      proposal.feeExplainer.sourceLinks.forEach((link, index) => {
        if (index > 0) sourcesLine.append(" · ");
        sourcesLine.append(h("a", { href: link.url, target: "_blank", rel: "noopener noreferrer", text: link.publisher }));
      });
      explainer.replaceChildren(
        h("p", { class: "muted", text: proposal.feeExplainer.topic }),
        h("ul", { class: "list" }, proposal.feeExplainer.bullets.map((bullet) => h("li", { text: bullet }))),
        sourcesLine,
        h("p", { class: "muted", text: `Last checked: ${proposal.feeExplainer.lastChecked}` }),
      );
    }

    const email = $("email-content");
    if (email) {
      const draft = proposal.emailDraft;
      email.replaceChildren(
        h("p", { class: "muted", text: `Subject: ${draft.subject} · No recipient set (draft only)` }),
        h("pre", {
          class: "preview email-preview",
          text: `To: (no recipient: draft only)\nSubject: ${draft.subject}\n\n${draft.body}`,
        }),
      );
    }

    const audit = $("audit-content");
    if (audit) {
      if (!report.audit || report.audit.length === 0) {
        audit.replaceChildren(h("p", { class: "muted", text: "No approval decisions recorded for this report yet." }));
      } else {
        const rows = report.audit.map((entry) =>
          h("tr", {}, [
            h("td", { text: entry.event }),
            h("td", { text: entry.tool ?? entry.actionId ?? "" }),
            h("td", { text: formatUtc(entry.at) }),
          ]),
        );
        audit.replaceChildren(
          h("table", { class: "audit-table" }, [
            h("thead", {}, [h("tr", {}, [h("th", { text: "Event" }), h("th", { text: "Tool" }), h("th", { text: "When" })])]),
            h("tbody", {}, rows),
          ]),
        );
      }
    }

    const downloadsList = $("downloads-list");
    if (downloadsList) {
      downloadsList.replaceChildren(
        ...(report.downloads || []).map((item) => h("a", { href: item.href, text: item.label })),
      );
    }
  }

  function requestById(id) {
    return state.requests.find((request) => request.id === id) || null;
  }

  function selectRequest(id) {
    state.selectedId = id;
    renderRequests();
    renderDetail();
  }

  function setMessage(text, kind) {
    const message = $("demo-message");
    if (!message) return;
    message.textContent = text || "";
    message.className = `demo-message${kind ? ` ${kind}` : ""}`;
  }

  function countByStatus(status) {
    return state.requests.filter((request) => request.status === status).length;
  }

  function renderFilters() {
    const filters = [
      { id: "pending", label: "Pending" },
      { id: "approved", label: "Approved" },
      { id: "rejected", label: "Rejected" },
      { id: "all", label: "All" },
    ];
    const bar = $("demo-filters");
    if (!bar) return;
    bar.replaceChildren(
      ...filters.map((filter) => {
        const count = filter.id === "all" ? state.requests.length : countByStatus(filter.id);
        const button = h("button", {
          type: "button",
          class: `filter-button${state.filter === filter.id ? " active" : ""}`,
          "data-filter": filter.id,
          "aria-pressed": state.filter === filter.id ? "true" : "false",
          text: `${filter.label} (${count})`,
        });
        button.addEventListener("click", () => {
          state.filter = filter.id;
          renderFilters();
          renderRequests();
        });
        return button;
      }),
    );
  }

  function renderRequests() {
    const list = $("demo-requests");
    if (!list) return;
    const visible = state.requests.filter((request) => state.filter === "all" || request.status === state.filter);
    if (visible.length === 0) {
      list.replaceChildren(
        h("p", {
          class: "empty-state",
          text:
            state.filter === "pending"
              ? "No pending requests. Try the Approved, Rejected or All filter."
              : "No requests match this filter.",
        }),
      );
      return;
    }
    list.replaceChildren(
      ...visible.map((request) => {
        const button = h(
          "button",
          {
            type: "button",
            class: `request-item${state.selectedId === request.id ? " selected" : ""}`,
            "data-id": request.id,
            "aria-pressed": state.selectedId === request.id ? "true" : "false",
          },
          [
            h("span", { class: "request-row" }, [
              h("span", { class: "request-title", text: request.title }),
              pill(request.status),
            ]),
            h("span", { class: "request-meta", text: `${request.server}.${request.tool} · ${request.sourceLabel}` }),
            h("span", {
              class: "request-meta",
              text: request.decidedAt
                ? `Decided ${formatDate(request.decidedAt)}${request.decidedBy ? ` by ${request.decidedBy}` : ""}`
                : `Requested ${formatDate(request.requestedAt)}`,
            }),
          ],
        );
        button.addEventListener("click", () => selectRequest(request.id));
        return button;
      }),
    );
  }

  function richText(block) {
    const body = block[block.type] || {};
    return (body.rich_text || []).map((item) => item.text?.content || item.plain_text || "").join("");
  }

  function renderNotionBlocks(children) {
    const container = h("div", { class: "notion-preview" });
    let currentList = null;
    let currentListType = null;
    for (const block of children || []) {
      const type = block.type;
      const text = richText(block);
      if (type === "bulleted_list_item" || type === "numbered_list_item") {
        const tag = type === "numbered_list_item" ? "ol" : "ul";
        if (!currentList || currentListType !== tag) {
          currentList = h(tag, { class: "notion-list" });
          currentListType = tag;
          container.append(currentList);
        }
        currentList.append(h("li", { text }));
        continue;
      }
      currentList = null;
      currentListType = null;
      if (type === "heading_1" || type === "heading_2" || type === "heading_3") {
        container.append(h("p", { class: `notion-heading notion-${type}`, text }));
      } else if (type === "quote") {
        container.append(h("blockquote", { class: "notion-quote", text }));
      } else if (type === "divider") {
        container.append(h("hr"));
      } else {
        container.append(h("p", { class: "notion-paragraph", text }));
      }
    }
    return container;
  }

  function renderNotionPreview(request) {
    const blocks = request.payload.children || [];
    return h("div", {}, [
      h("p", {
        class: "muted preview-note",
        text: `Appends ${blocks.length} blocks to the Notes page. The page ID is hidden in this public demo.`,
      }),
      renderNotionBlocks(blocks),
    ]);
  }

  function renderGmailPreview(request) {
    const payload = request.payload || {};
    const to = Array.isArray(payload.to) && payload.to.length ? payload.to.join(", ") : "(no recipient: draft only)";
    return h("div", {}, [
      h("div", { class: "email-meta" }, [
        h("p", {}, [h("strong", { text: "To: " }), document.createTextNode(to)]),
        h("p", {}, [h("strong", { text: "Subject: " }), document.createTextNode(payload.subject || "")]),
      ]),
      h("pre", { class: "preview email-preview", text: payload.body || "" }),
      h("p", {
        class: "muted preview-note",
        text: "Draft only. The only Gmail tool allowed is create_draft; no send tool is exposed.",
      }),
    ]);
  }

  function outcomeText(request) {
    if (request.simulated) {
      return request.status === "approved"
        ? `Simulated approval. In the real app this would call ${request.server}.${request.tool}. Nothing was written to Notion or sent through Gmail.`
        : "Simulated rejection. No MCP tool was called and no external request was made.";
    }
    return request.outcome || "";
  }

  function decide(id, decision) {
    const request = requestById(id);
    if (!request || request.status !== "pending") return;
    request.status = decision === "approve" ? "approved" : "rejected";
    request.simulated = true;
    request.decidedBy = "you (demo)";
    request.decidedAt = new Date().toISOString();
    state.activity.unshift({
      at: request.decidedAt,
      action: request.status === "approved" ? "Approved" : "Rejected",
      title: request.title,
    });
    state.filter = "all";
    setMessage(
      request.status === "approved"
        ? "Simulated approval recorded in this browser tab. Nothing was written or sent."
        : "Simulated rejection recorded in this browser tab. Nothing was written or sent.",
      "success",
    );
    renderFilters();
    renderRequests();
    renderDetail();
    renderActivity();
  }

  function renderDetail() {
    const container = $("demo-detail");
    if (!container) return;
    const request = requestById(state.selectedId);
    if (!request) {
      container.replaceChildren(h("p", { class: "empty-state", text: "Select a request to see its details and preview." }));
      return;
    }

    const metaRows = [
      ["Request ID", request.id],
      ["Tool", `${request.server}.${request.tool}`],
      ["Target", request.target],
      ["Requested", formatDate(request.requestedAt)],
      ["Live run", request.liveStatus ? request.liveStatus.charAt(0).toUpperCase() + request.liveStatus.slice(1) : "Not part of the live run"],
    ];
    if (request.decidedAt) {
      metaRows.push(["Decision", `${STATUS_LABELS[request.status]} by ${request.decidedBy} · ${formatDate(request.decidedAt)}`]);
    }

    const preview =
      request.kind === "notion"
        ? h("section", { class: "detail-section" }, [
            h("h3", { text: "Preview proposed Notion update" }),
            renderNotionPreview(request),
          ])
        : h("section", { class: "detail-section" }, [
            h("h3", { text: "Preview proposed Gmail draft" }),
            renderGmailPreview(request),
          ]);

    const decisionArea =
      request.status === "pending"
        ? h("div", { class: "decision-area" }, [
            h("div", { class: "decision-buttons" }, [
              (() => {
                const approve = h("button", { type: "button", class: "primary", text: "Approve (simulate)" });
                approve.addEventListener("click", () => decide(request.id, "approve"));
                return approve;
              })(),
              (() => {
                const reject = h("button", { type: "button", class: "danger", text: "Reject (simulate)" });
                reject.addEventListener("click", () => decide(request.id, "reject"));
                return reject;
              })(),
            ]),
            h("p", { class: "muted", text: "This only updates the demo in your browser. It cannot call Notion or Gmail." }),
          ])
        : h("div", { class: `outcome ${request.status}` }, [
            h("strong", { text: request.simulated ? "Simulated decision: " : "Recorded outcome: " }),
            document.createTextNode(outcomeText(request)),
          ]);

    container.replaceChildren(
      h("article", { class: "detail-card" }, [
        h("div", { class: "detail-head" }, [
          h("div", {}, [h("h3", { text: request.title }), h("p", { class: "muted", text: request.sourceLabel })]),
          pill(request.status),
        ]),
        request.liveNote ? h("p", { class: "note", text: request.liveNote }) : null,
        h(
          "dl",
          { class: "meta-grid" },
          metaRows.flatMap(([label, value]) => [h("dt", { text: label }), h("dd", { text: value })]),
        ),
        preview,
        decisionArea,
      ]),
    );
  }

  function renderActivity() {
    const list = $("demo-activity");
    if (!list) return;
    if (state.activity.length === 0) {
      list.replaceChildren(h("li", { class: "muted", text: "No simulated decisions yet." }));
      return;
    }
    list.replaceChildren(
      ...state.activity.map((entry) =>
        h("li", {
          text: `${formatDate(entry.at)} — you ${entry.action.toLowerCase()} “${entry.title}” (simulated; nothing written or sent).`,
        }),
      ),
    );
  }

  function resetDemo() {
    state.requests = clone(state.initial);
    state.filter = "pending";
    state.activity = [];
    const firstPending = state.requests.find((request) => request.status === "pending");
    state.selectedId = firstPending ? firstPending.id : state.requests[0]?.id ?? null;
    setMessage("Demo reset to the initial snapshot. All decisions here are simulated in your browser.", "");
    renderFilters();
    renderRequests();
    renderDetail();
    renderActivity();
  }

  function applyReport(report) {
    state.report = report;
    state.requests = clone(report.requests || []);
    state.initial = clone(report.requests || []);
    state.filter = "pending";
    state.activity = [];
    const firstPending = state.requests.find((request) => request.status === "pending");
    state.selectedId = firstPending ? firstPending.id : state.requests[0]?.id ?? null;
    renderReport(report);
    setMessage("Choose a request to inspect its payload. Approve or reject to simulate the decision in your browser.", "");
    renderFilters();
    renderRequests();
    renderDetail();
    renderActivity();
  }

  async function refreshLatestReport() {
    if (location.protocol === "file:") return;
    try {
      const response = await fetch(`/api/latest?t=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) return;
      const body = await response.json();
      if (!body.report) return;
      const initialTime = Date.parse(state.report?.generatedAt || 0);
      const latestTime = Date.parse(body.report.generatedAt || 0);
      const isNewer = Number.isFinite(latestTime) && (!Number.isFinite(initialTime) || latestTime > initialTime);
      if (isNewer || body.report.proposalId !== state.report?.proposalId) applyReport(body.report);
    } catch {
      // A static preview has no API; keep the built-in snapshot.
    }
  }

  async function runAnalysis() {
    const button = $("run-analysis");
    if (!button || button.disabled) return;
    const originalLabel = button.textContent;
    button.disabled = true;
    button.textContent = "Running analysis…";
    setAnalysisStatus("Running analysis on the public review dataset. This can take up to a minute…", "running");
    const started = Date.now();
    try {
      const response = await fetch("/api/run-analysis", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "groww-run-analysis" },
        body: "{}",
        cache: "no-store",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Analysis failed (HTTP ${response.status})`);
      if (!body.report) throw new Error("The server did not return a report.");
      applyReport(body.report);
      const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
      setAnalysisStatus(
        `Latest report updated in ${seconds}s · ${formatDate(body.report.generatedAt)} · ${body.report.proposalId}`,
        "success",
      );
    } catch (error) {
      setAnalysisStatus(error?.message || "Analysis failed. Please try again.", "error");
    } finally {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  }

  const runButton = $("run-analysis");
  if (runButton) runButton.addEventListener("click", runAnalysis);
  const resetButton = $("demo-reset");
  if (resetButton) resetButton.addEventListener("click", resetDemo);

  applyReport(initialReport);
  refreshLatestReport();
})();
