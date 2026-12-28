const formatUtc = (iso) => (iso ? `${new Date(iso).toISOString().replace("T", " ").slice(0, 16)} UTC` : "");
const demoStatus = (status) => (status === "done" ? "approved" : status === "rejected" ? "rejected" : "pending");

export const PUBLIC_DOWNLOADS = [
  { key: "pulsePdf", label: "weekly-pulse.pdf" },
  { key: "explainerPdf", label: "fee-explainer.pdf" },
  { key: "notesJson", label: "notes-entry.json" },
  { key: "emailDraft", label: "email-draft.txt" },
  { key: "sources", label: "sources.md" },
  { key: "analysis", label: "analysis.json" },
  { key: "reviewsCsv", label: "reviews.csv" },
  { key: "collectionReport", label: "collection-report.json" },
];

// Build the browser-only approval requests. Page IDs, block IDs and recipients are never copied.
export function buildDemoRequests(proposal) {
  const requests = [];
  const notion = proposal.actions?.find((action) => action.id === "notion-append");
  if (notion) {
    const children = notion.arguments?.children ?? [];
    const done = notion.status === "done";
    requests.push({
      id: notion.id,
      kind: "notion",
      title: "Append weekly pulse to Notes",
      source: "live",
      sourceLabel: "Live run",
      status: demoStatus(notion.status),
      liveStatus: notion.status,
      liveNote: done
        ? `Approved and executed in the live run at ${formatUtc(notion.decidedAt)}. Notion confirmed the append.`
        : `Live run status: ${notion.status}. Nothing was written to Notion in the live run.`,
      server: notion.server,
      tool: notion.tool,
      target: "Notes page (ID hidden in this demo)",
      requestedAt: proposal.createdAt,
      decidedBy: notion.decidedBy ?? null,
      decidedAt: notion.decidedAt ?? null,
      outcome: done
        ? `Notion confirmed the append and returned ${children.length} new blocks. The live app recorded this in outputs/approval-log.jsonl.`
        : "Notion did not execute this action in the live run.",
      payload: { children },
    });
  }

  const gmail = proposal.actions?.find((action) => action.id === "gmail-draft");
  if (gmail) {
    const args = gmail.arguments ?? {};
    const done = gmail.status === "done";
    const hasRecipient = Array.isArray(args.to) && args.to.length > 0;
    requests.push({
      id: gmail.id,
      kind: "gmail",
      title: "Create weekly pulse email draft",
      source: "live",
      sourceLabel: "Live run",
      status: demoStatus(gmail.status),
      liveStatus: gmail.status,
      liveNote:
        gmail.status === "blocked"
          ? `Live run status: blocked — ${gmail.blockedReason || "Gmail is not connected"}. No email was created or sent. In this demo you can simulate a decision.`
          : done
            ? `Approved and executed in the live run at ${formatUtc(gmail.decidedAt)}. The draft was created and not sent.`
            : `Live run status: ${gmail.status}.`,
      server: gmail.server,
      tool: gmail.tool,
      target: hasRecipient ? "Recipient hidden in this demo (draft only)" : "No recipient set (draft only)",
      requestedAt: proposal.createdAt,
      decidedBy: gmail.decidedBy ?? null,
      decidedAt: gmail.decidedAt ?? null,
      outcome: done ? "Gmail created the draft. The live app recorded this in outputs/approval-log.jsonl. No email was sent." : "",
      payload: { to: [], subject: args.subject ?? "", body: args.body ?? "" },
    });
  }

  requests.push({
    id: "demo-history-rejected",
    kind: "gmail",
    title: "Create email draft — previous week sample",
    source: "sample",
    sourceLabel: "Demo history · sample",
    status: "rejected",
    liveStatus: null,
    liveNote: "Sample request included so the Rejected filter has an example. It is not part of the live run and no Gmail action was called.",
    server: "gmail",
    tool: "create_draft",
    target: "No recipient set (draft only)",
    requestedAt: "2026-12-15T09:00:00.000Z",
    decidedBy: "demo-reviewer",
    decidedAt: "2026-12-15T09:30:00.000Z",
    outcome: "Rejected in sample history. No Gmail action was called.",
    payload: {
      to: [],
      subject: "Weekly Product Pulse + Customer Clarification — 15 Dec 2026",
      body: "Sample draft from a previous week, kept here to demonstrate the rejected state. This is not a real run and no email was created.",
    },
  });

  return requests;
}

export function buildPublicReport({ proposal, analysis, audit = [], downloads, generatedAt, source = "live-analysis" }) {
  const email = proposal.emailDraft ?? { subject: "", body: "" };
  return {
    schema: 1,
    source,
    generatedAt: generatedAt || proposal.createdAt || new Date().toISOString(),
    proposalId: proposal.id,
    weekOf: proposal.weekOf,
    analysis: {
      corpus: analysis.corpus,
      pulseWords: analysis.pulseWords,
      keywordCheck: analysis.keywordCheck ?? null,
      exitLoadMentions: analysis.exitLoadMentions ?? 0,
    },
    proposal: {
      id: proposal.id,
      weekOf: proposal.weekOf,
      createdAt: proposal.createdAt,
      topThemes: proposal.topThemes,
      quotes: proposal.quotes,
      feeIssue: proposal.feeIssue,
      weeklyPulse: proposal.weeklyPulse,
      feeExplainer: proposal.feeExplainer,
      emailDraft: {
        to: [],
        subject: email.subject ?? "",
        body: email.body ?? "",
      },
    },
    requests: buildDemoRequests(proposal),
    audit: audit.map((entry) => ({
      event: entry.event,
      tool: entry.tool ?? entry.actionId ?? "",
      at: entry.at,
    })),
    downloads: (downloads || []).filter((item) => item && item.href),
  };
}

export function staticDownloads(date) {
  return [
    { key: "pulsePdf", label: "weekly-pulse.pdf", href: `assets/weekly-pulse-${date}.pdf` },
    { key: "explainerPdf", label: "fee-explainer.pdf", href: `assets/fee-explainer-${date}.pdf` },
    { key: "notesJson", label: "notes-entry.json", href: `assets/notes-entry-${date}.json` },
    { key: "emailDraft", label: "email-draft.txt", href: `assets/email-draft-${date}.txt` },
    { key: "sources", label: "sources.md", href: `assets/sources-${date}.md` },
    { key: "analysis", label: "analysis.json", href: `assets/analysis-${date}.json` },
    { key: "reviewsCsv", label: "reviews.csv", href: "assets/reviews.csv" },
    { key: "collectionReport", label: "collection-report.json", href: "assets/collection-report.json" },
  ];
}
