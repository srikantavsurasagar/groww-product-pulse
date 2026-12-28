import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "../src/config.mjs";
import { escapeHtml, renderMarkdown } from "../src/markdown.mjs";
import { buildPublicReport, PUBLIC_DOWNLOADS } from "../src/demo-report.mjs";

const outputs = path.join(ROOT, "outputs");
const site = path.join(ROOT, "site");
const assets = path.join(site, "assets");
const date = process.argv[2] || new Date().toISOString().slice(0, 10);

const read = (file) => readFile(file, "utf8");
const readJson = async (file) => JSON.parse(await read(file));
const pct = (share) => `${Math.round(share * 100)}%`;
const formatUtc = (iso) => (iso ? `${new Date(iso).toISOString().replace("T", " ").slice(0, 16)} UTC` : "");

async function copyIfExists(from, to) {
  try {
    await copyFile(from, to);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function auditRows(entries) {
  if (!entries.length) return `<p class="muted">No approval decisions recorded for this report yet.</p>`;
  return `<table class="audit-table"><thead><tr><th>Event</th><th>Tool</th><th>When</th></tr></thead><tbody>${entries
    .map(
      (entry) =>
        `<tr><td>${escapeHtml(entry.event)}</td><td>${escapeHtml(entry.tool ?? entry.actionId ?? "")}</td><td>${escapeHtml(
          formatUtc(entry.at),
        )}</td></tr>`,
    )
    .join("")}</tbody></table>`;
}

const latestId = (await read(path.join(outputs, "latest-proposal-id.txt"))).trim();
const proposal = await readJson(path.join(outputs, "proposals", `${latestId}.json`));
const analysis = await readJson(path.join(outputs, `analysis-${date}.json`));
const audit = (await read(path.join(outputs, "approval-log.jsonl")))
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .filter((entry) => entry.proposalId === proposal.id);

const baseCss = await read(path.join(ROOT, "public", "styles.css"));
const demoCss = await read(path.join(ROOT, "demo", "demo.css"));
const demoJs = await read(path.join(ROOT, "demo", "demo.js"));

const demoCssPage = `
body { max-width: 1100px; margin: 0 auto; }
.eyebrow { margin: 0 0 6px; color: #006b44; font-size: .8rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
.banner { max-width: 1100px; margin: 0 auto 16px; padding: 12px 16px; border: 1px solid #b7e4cc; border-left: 4px solid #00a86b; border-radius: 10px; background: #f2faf6; }
.banner strong { color: #0b3d2c; }
.hero-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; align-items: center; }
a.button, button.button { display: inline-block; border: 1px solid #00a86b; border-radius: 8px; padding: 8px 12px; background: #00a86b; color: #fff; font-weight: 600; text-decoration: none; }
a.button.secondary, button.button.secondary { background: #fff; color: #006b44; }
button.button:disabled { opacity: .65; }
.report-meta { margin: 6px 0 0; font-size: .82rem; }
.analysis-status { max-width: 1100px; margin: 0 auto 12px; min-height: 1.25em; font-size: .9rem; color: #5b6672; }
.analysis-status.running { color: #6b4b12; }
.analysis-status.success { color: #006b44; }
.analysis-status.error { color: #b42318; }
.metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; max-width: 1100px; margin: 0 auto 16px; }
.metric { background: #fff; border: 1px solid #d9dee5; border-radius: 12px; padding: 14px 16px; }
.metric strong { display: block; font-size: 1.45rem; color: #0b3d2c; }
.metric span { color: #5b6672; font-size: .85rem; }
.flow { max-width: 1100px; margin: 0 auto 16px; color: #5b6672; font-size: .85rem; }
.flow span { white-space: nowrap; }
.card h2 { color: #0b3d2c; }
.markdown h1 { font-size: 1.35rem; margin: 0 0 6px; color: #0b3d2c; }
.markdown h2 { font-size: 1rem; margin: 16px 0 6px; border-bottom: 1px solid #d9dee5; padding-bottom: 4px; }
.markdown blockquote { margin: 8px 0; padding: 6px 10px; border-left: 3px solid #00a86b; background: #f7fbf9; }
.markdown p { margin: 6px 0; }
.markdown ol, .markdown ul { margin: 6px 0 6px 18px; padding: 0; }
.email-preview { max-height: 420px; overflow: auto; }
.action.done { border-color: #b7e4cc; background: #fbfffd; }
.action.blocked { background: #fafbfc; }
.audit-table { width: 100%; border-collapse: collapse; font-size: .9rem; }
.audit-table th, .audit-table td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #e4e8ed; }
.audit-table th { color: #5b6672; font-weight: 600; }
.downloads { display: flex; flex-wrap: wrap; gap: 8px; }
.downloads a { border: 1px solid #d9dee5; border-radius: 8px; padding: 7px 10px; text-decoration: none; background: #fff; }
.note { padding: 10px 12px; border-radius: 8px; background: #fff8e8; border: 1px solid #f1d9a8; color: #6b4b12; }
footer.site { max-width: 1100px; margin: 20px auto 0; padding-top: 12px; border-top: 1px solid #d9dee5; color: #5b6672; font-size: .85rem; }
@media (max-width: 800px) { .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } .top { flex-direction: column; } .hero-actions { justify-content: flex-start; } }
`;

await rm(site, { recursive: true, force: true });
await mkdir(assets, { recursive: true });
await writeFile(path.join(site, "styles.css"), `${baseCss}\n${demoCssPage}\n${demoCss}`);

const artifacts = [
  ["pulsePdf", `weekly-pulse-${date}.pdf`],
  ["explainerPdf", `fee-explainer-${date}.pdf`],
  ["notesJson", `notes-entry-${date}.json`],
  ["emailDraft", `email-draft-${date}.txt`],
  ["sources", `sources-${date}.md`],
  ["analysis", `analysis-${date}.json`],
];
const copied = new Set();
for (const [key, name] of artifacts) {
  if (await copyIfExists(path.join(outputs, name), path.join(assets, name))) copied.add(key);
}
await copyIfExists(path.join(ROOT, "data", "reviews.csv"), path.join(assets, "reviews.csv"));
await copyIfExists(path.join(ROOT, "data", "collection-report.json"), path.join(assets, "collection-report.json"));

const staticHrefs = {
  ...Object.fromEntries(artifacts.map(([key, name]) => [key, `assets/${name}`])),
  reviewsCsv: "assets/reviews.csv",
  collectionReport: "assets/collection-report.json",
};
const downloads = PUBLIC_DOWNLOADS.filter(({ key }) => copied.has(key) || key === "reviewsCsv" || key === "collectionReport").map(({ key, label }) => ({
  key,
  label,
  href: staticHrefs[key],
}));

const report = buildPublicReport({
  proposal,
  analysis,
  audit,
  downloads,
  generatedAt: proposal.createdAt,
  source: "local-run",
});
const demoData = {
  generatedAt: report.generatedAt,
  proposalId: report.proposalId,
  weekOf: report.weekOf,
  requests: report.requests,
};
await writeFile(
  path.join(site, "demo-data.js"),
  `window.GROWW_REPORT = ${JSON.stringify(report, null, 2)};\nwindow.GROWW_DEMO = ${JSON.stringify(demoData, null, 2)};\n`,
);
await writeFile(path.join(site, "demo.js"), demoJs);

const heroPulse = report.downloads.find((item) => item.key === "pulsePdf");
const heroExplainer = report.downloads.find((item) => item.key === "explainerPdf");
const themes = proposal.topThemes
  .map(
    (theme) => `<li>
      <strong>${escapeHtml(theme.name)}: </strong>
      <span>${theme.size} reviews (${pct(theme.share)}), ${theme.recentCount} in the recent half of the window. ${escapeHtml(theme.description)}</span>
    </li>`,
  )
  .join("");

const quotes = proposal.quotes
  .map(
    (quote) => `<blockquote class="quote">
      <p>"${escapeHtml(quote.quote)}"</p>
      <footer class="muted">${escapeHtml(quote.theme)} · ${quote.source === "app_store" ? "App Store" : "Google Play"} · ${quote.rating} star${
        quote.rating === 1 ? "" : "s"
      } · ${escapeHtml(quote.date)}</footer>
    </blockquote>`,
  )
  .join("");

const bullets = proposal.feeExplainer.bullets.map((bullet) => `<li>${escapeHtml(bullet)}</li>`).join("");
const sources = proposal.feeExplainer.sourceLinks
  .map((link) => `<a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.publisher)}</a>`)
  .join(" · ");

const email = proposal.emailDraft;
const emailText = `To: (no recipient: draft only)\nSubject: ${email.subject}\n\n${email.body}`;
const downloadsHtml = report.downloads.map((item) => `<a href="${escapeHtml(item.href)}">${escapeHtml(item.label)}</a>`).join("\n");

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Groww weekly product pulse — interactive demo</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <header class="top">
      <div>
        <p class="eyebrow">Interactive demo · live analysis · browser-only approvals</p>
        <h1>Groww weekly product pulse</h1>
        <p class="muted" id="report-subtitle">Eight weeks of public App Store and Google Play reviews, clustered into themes, quotes and one fee clarification.</p>
        <p class="muted report-meta" id="report-meta">Latest report: ${escapeHtml(formatUtc(report.generatedAt))} · ${escapeHtml(proposal.id)}</p>
      </div>
      <div class="hero-actions">
        <button type="button" class="button" id="run-analysis">Run Analysis</button>
        <a class="button secondary" id="pulse-pdf-link" href="${escapeHtml(heroPulse?.href ?? "#")}">Pulse PDF</a>
        <a class="button secondary" id="explainer-pdf-link" href="${escapeHtml(heroExplainer?.href ?? "#")}">Explainer PDF</a>
      </div>
    </header>
    <p id="analysis-status" class="analysis-status" role="status" aria-live="polite"></p>

    <div class="banner">
      <strong>Simulated approvals only — nothing on this page can write to Notion or Gmail.</strong>
      Run Analysis calls the server to analyse the public review dataset and update the report below. Click an approval request to inspect its payload, preview the Notion update or Gmail draft, and approve or reject to simulate the decision. Decisions stay in this browser tab. The real app requires sign-in and records real decisions in its audit log.
    </div>

    <section class="metrics" id="metrics" aria-label="Run summary">
      <div class="metric"><strong>${analysis.corpus.total}</strong><span>one- to three-star reviews</span></div>
      <div class="metric"><strong>${analysis.corpus.appStore} / ${analysis.corpus.playStore}</strong><span>App Store / Google Play</span></div>
      <div class="metric"><strong>${analysis.pulseWords}</strong><span>words in the pulse (limit 250)</span></div>
      <div class="metric"><strong>${proposal.feeIssue.confusion} of ${proposal.feeIssue.mentions}</strong><span>fee reviews confused by trade charges</span></div>
    </section>

    <p class="flow">Reviews → embeddings → themes → verbatim quotes → fee classification → official-source RAG → pulse + explainer → <strong>human approval</strong> → Notion / Gmail</p>

    <main class="grid">
      <section class="card">
        <h2>Top themes</h2>
        <ol class="list" id="themes-list">${themes}</ol>
      </section>

      <section class="card">
        <h2>Fee issue from reviews</h2>
        <div id="fee-issue-content">
          <p><strong>${escapeHtml(proposal.feeIssue.label)}</strong></p>
          <p class="muted">${proposal.feeIssue.confusion} reviews say the charge is unclear, hidden or unexpected. ${proposal.feeIssue.mentions} fee-related reviews in total; ${proposal.feeIssue.priceComplaints} only say it is high.</p>
          <p class="note">The original plan was exit load. It appears in <strong>${analysis.exitLoadMentions ?? 0}</strong> of the ${analysis.corpus.total} reviews, so the explainer follows what reviewers actually raised: trade charges shown at sell and in the P&amp;L.</p>
        </div>
      </section>

      <section class="card wide">
        <h2>User quotes</h2>
        <div id="quotes-list">${quotes}</div>
      </section>

      <section class="card wide">
        <h2>Weekly product pulse</h2>
        <div class="markdown" id="pulse-markdown">${renderMarkdown(proposal.weeklyPulse)}</div>
      </section>

      <section class="card wide">
        <h2>Customer fee explainer</h2>
        <div id="explainer-content">
          <p class="muted">${escapeHtml(proposal.feeExplainer.topic)}</p>
          <ul class="list">${bullets}</ul>
          <p class="muted">Official sources: ${sources}</p>
          <p class="muted">Last checked: ${escapeHtml(proposal.feeExplainer.lastChecked)}</p>
        </div>
      </section>

      <section class="card wide">
        <h2>Email draft (not sent)</h2>
        <div id="email-content">
          <p class="muted">Subject: ${escapeHtml(email.subject)} · No recipient set (draft only)</p>
          <pre class="preview email-preview">${escapeHtml(emailText)}</pre>
        </div>
      </section>

      <section class="card wide approval-demo" id="approval-demo">
        <div class="section-head">
          <div>
            <h2>Approval requests — interactive demo</h2>
            <p class="muted">Click a request to see its details and preview the proposed Notion update or Gmail draft. Approve or reject to simulate the decision. This demo only changes state in your browser; it cannot call Notion or Gmail.</p>
          </div>
          <button type="button" id="demo-reset">Reset demo</button>
        </div>
        <div class="filter-bar" role="group" aria-label="Filter requests by status" id="demo-filters"></div>
        <p id="demo-message" class="demo-message" role="status"></p>
        <div class="approval-layout">
          <div class="request-list" id="demo-requests" aria-label="Approval requests"></div>
          <div class="request-detail" id="demo-detail" aria-live="polite"></div>
        </div>
        <div class="demo-activity">
          <h3>Simulated activity (this browser tab only)</h3>
          <ul id="demo-activity" class="list"><li class="muted">No simulated decisions yet.</li></ul>
        </div>
      </section>

      <section class="card wide">
        <h2>Audit trail for this run</h2>
        <p class="muted">The live app writes every decision to <code>outputs/approval-log.jsonl</code>, including who decided. This table shows recorded decisions for the report above. Simulated decisions in the demo are not written to this log.</p>
        <div id="audit-content">${auditRows(report.audit)}</div>
      </section>

      <section class="card wide">
        <h2>Downloads and sources</h2>
        <p class="muted">The generated artifacts and the review sample are public. Credentials and Notion page IDs are not included.</p>
        <div class="downloads" id="downloads-list">${downloadsHtml}</div>
      </section>
    </main>

    <footer class="site">
      Public Groww reviews from the App Store and Google Play. Fee facts from NSE India and Groww's official pricing page. Run Analysis runs the live pipeline in a serverless function and stores the latest report; approval decisions in this demo stay in the browser.
    </footer>
    <script src="demo-data.js" defer></script>
    <script src="demo.js" defer></script>
  </body>
</html>`;

await writeFile(path.join(site, "index.html"), html);
await writeFile(
  path.join(site, "vercel.json"),
  `${JSON.stringify(
    {
      $schema: "https://openapi.vercel.sh/vercel.json",
      cleanUrls: true,
      trailingSlash: false,
      headers: [
        {
          source: "/(.*)",
          headers: [
            { key: "X-Content-Type-Options", value: "nosniff" },
            { key: "X-Frame-Options", value: "DENY" },
            { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
            { key: "Permissions-Policy", value: "geolocation=(), microphone=(), camera=()" },
            { key: "Content-Security-Policy", value: "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
          ],
        },
      ],
    },
    null,
    2,
  )}\n`,
);

await rm(path.join(site, "vercel.json"), { force: true });

console.log(`Built ${path.relative(ROOT, site)} from proposal ${proposal.id} (${proposal.status}).`);
