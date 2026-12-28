import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.mjs";
import { runPipeline } from "../src/pipeline.mjs";
import { loadProposal } from "../src/approval.mjs";
import { loadReviews } from "../src/reviews.mjs";

// Deterministic stand-in for OpenAI so the whole pipeline can run offline.
function hashEmbed(text, dimensions = 256) {
  const vector = new Array(dimensions).fill(0);
  for (const token of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
    let hash = 0;
    for (const char of token) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    vector[hash % dimensions] += 1;
  }
  const length = Math.hypot(...vector) || 1;
  return vector.map((value) => value / length);
}

const STOP = new Set(["the", "and", "app", "groww", "this", "that", "with", "for", "not", "you", "are", "but", "have", "from", "they", "was", "very", "just", "its", "all", "one", "too", "can", "get", "use", "when", "your", "more", "much", "will", "would", "there", "what", "out", "about", "charges", "charge"]);
const capitalise = (word = "") => (word ? word[0].toUpperCase() + word.slice(1) : "");

function classifyFake(review) {
  const text = review.text.toLowerCase();
  if (!/charg|fee|brokerage|brokrage|gst|deduct|tax/.test(text)) {
    return { review_id: review.review_id, fee_category: "no_fee", complaint_type: "none" };
  }
  const complaint = /hidden|not (clearly )?shown|unclear|not clear|explain|confus|didn'?t know|deduct|cut/.test(text)
    ? "unclear_or_hidden"
    : /high|too much|costly|heavy/.test(text)
      ? "price_too_high"
      : "none";
  return { review_id: review.review_id, fee_category: "trade_charges", complaint_type: complaint };
}

function fakeLlm() {
  return {
    embeddingModel: "fake-embedding-test",
    async embed(texts) {
      return texts.map((text) => hashEmbed(text));
    },
    async json({ task, user }) {
      const data = JSON.parse(user.split("\n")[0]);
      if (task === "theme_label") {
        const counts = new Map();
        for (const review of data.reviews) {
          for (const word of review.text.toLowerCase().match(/[a-z]{4,}/g) ?? []) {
            if (!STOP.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
          }
        }
        const [first, second] = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([word]) => word);
        return { theme_name: `${capitalise(first ?? "general")} ${capitalise(second ?? "feedback")}`, description: `Reviews mention ${first ?? "general"} and ${second ?? "feedback"}.`, dominant_issue: first ?? "general" };
      }
      if (task === "quote_pick") {
        const first = data.reviews[0];
        return { review_id: first.review_id, quote: first.text.slice(0, 120) };
      }
      if (task === "fee_classify") return { results: data.reviews.map(classifyFake) };
      if (task === "pulse") {
        return {
          theme_summary: "The top themes are charge clarity, app stability and support response.",
          key_observation: "Charge clarity complaints are the most consistent fee signal in this window.",
          action_ideas: ["Show a per-order charge breakdown on the sell confirmation.", "Publish one current rate table with a last-updated date.", "Tag charge-related tickets and review them weekly."],
        };
      }
      if (task === "explainer") {
        return { bullets: data.evidence.slice(0, 4).map((item) => `${item.text.slice(0, 200).replace(/\s+/g, " ")} [${item.id}]`) };
      }
      throw new Error(`unexpected task ${task}`);
    },
  };
}

const OFFICIAL_TEXT = [
  "Equity brokerage is ₹20 or 0.1% per executed order, whichever is lower, with a minimum of ₹5.",
  "DP charges per sell transaction are ₹16.5 from Groww plus depository charges of ₹3.5 for men and ₹3.25 for women, plus 18% GST.",
  "STT is 0.1% on delivery buy and sell and 0.025% on intraday sell.",
  "Stamp duty is 0.015% on delivery buy and 0.003% on intraday buy.",
  "SEBI turnover charge is 0.0001%.",
  "GST at 18% applies to brokerage, DP charges, exchange transaction charges and SEBI turnover charges.",
].join(" ");

const page = (text) => `<html><head><script>var tracking = "0.9%";</script></head><body><main><p>${text} ${text} ${text}</p></main></body></html>`;

async function setup({ failExplainer = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pulse-test-"));
  const config = loadConfig({});
  config.paths = { ...config.paths, outputs: path.join(dir, "outputs"), cache: path.join(dir, "cache") };
  config.gmail = { ...config.gmail, to: ["support-team@example.com"], secretsFile: path.join(dir, "missing.json"), stdioCommand: "" };
  config.notion = { ...config.notion, token: "", parentPageId: "" };
  const fetchPage = async (url) => {
    if (failExplainer && url.includes("groww.in/pricing")) throw new Error("HTTP 503");
    return page(OFFICIAL_TEXT);
  };
  return { config, fetchPage, dir };
}

test("offline end-to-end run produces a pending proposal with a valid pulse and explainer", async () => {
  const { config, fetchPage } = await setup();
  const now = new Date("2026-12-21T10:00:00+05:30");
  const { proposal, analysis } = await runPipeline({ config, llm: fakeLlm(), fetchPage, now });

  assert.equal(proposal.status, "pending");
  assert.equal(proposal.weekOf, "2026-12-21");
  assert.equal(proposal.topThemes.length, 3);
  assert.ok(proposal.weeklyPulse.split(/\s+/).filter(Boolean).length <= 250);

  const reviews = await loadReviews(config.paths.reviews);
  for (const quote of proposal.quotes) {
    assert.equal(quote.verbatim, true);
    assert.ok(reviews.some((review) => review.text.includes(quote.quote)), `quote not found verbatim: ${quote.quote}`);
  }

  assert.equal(proposal.feeIssue.category, "trade_charges");
  assert.ok(proposal.feeIssue.confusion >= config.analysis.recurringFeeMinimum);

  assert.ok(proposal.feeExplainer.bullets.length >= 1 && proposal.feeExplainer.bullets.length <= 6);
  assert.equal(proposal.feeExplainer.sourceLinks.length, 2);
  assert.match(proposal.feeExplainer.lastChecked, /21 Dec 2026/);
  assert.equal(analysis.corpus.total, reviews.length);

  const files = await readdir(config.paths.outputs);
  for (const name of ["weekly-pulse-2026-12-21.md", "fee-explainer-2026-12-21.md", "notes-entry-2026-12-21.json", "email-draft-2026-12-21.txt", "sources-2026-12-21.md", "analysis-2026-12-21.json"]) {
    assert.ok(files.includes(name), `missing output ${name}`);
  }
  const explainer = await readFile(path.join(config.paths.outputs, "fee-explainer-2026-12-21.md"), "utf8");
  assert.match(explainer, /Last checked: 21 Dec 2026/);
});

test("the Gmail action has the brief's subject and never includes a send action", async () => {
  const { config, fetchPage } = await setup();
  const { proposal } = await runPipeline({ config, llm: fakeLlm(), fetchPage, now: new Date("2026-12-21T10:00:00+05:30") });
  const gmail = proposal.actions.find((action) => action.id === "gmail-draft");
  assert.equal(gmail.tool, "create_draft");
  assert.equal(gmail.arguments.subject, "Weekly Product Pulse + Customer Clarification — 21 Dec 2026");
  assert.deepEqual(gmail.arguments.to, ["support-team@example.com"]);
  assert.ok(proposal.actions.every((action) => !/send/i.test(action.tool)));
});

test("blocked actions show why they cannot run until configured", async () => {
  const { config, fetchPage } = await setup();
  const { proposal } = await runPipeline({ config, llm: fakeLlm(), fetchPage, now: new Date("2026-12-21T10:00:00+05:30") });
  const notion = proposal.actions.find((action) => action.id === "notion-append");
  const gmail = proposal.actions.find((action) => action.id === "gmail-draft");
  assert.equal(notion.status, "blocked");
  assert.match(notion.blockedReason, /NOTION_TOKEN/);
  assert.equal(gmail.status, "blocked");
  assert.match(gmail.blockedReason, /gmail:auth/);
});

test("the run refuses to write an explainer for a fee the official sources do not cover", async () => {
  const { config, fetchPage } = await setup();
  const base = fakeLlm();
  const llm = {
    ...base,
    async json(args) {
      if (args.task !== "fee_classify") return base.json(args);
      const data = JSON.parse(args.user.split("\n")[0]);
      return { results: data.reviews.map((review) => ({ review_id: review.review_id, fee_category: "penalty_or_square_off", complaint_type: "unclear_or_hidden" })) };
    },
  };
  await assert.rejects(
    runPipeline({ config, llm, fetchPage, now: new Date("2026-12-21T10:00:00+05:30") }),
    /official sources in data\/official-sources\.json cover trade charges/,
  );
});

test("the run stops when fewer than two official explainer sources can be checked", async () => {
  const { config, fetchPage } = await setup({ failExplainer: true });
  await assert.rejects(
    runPipeline({ config, llm: fakeLlm(), fetchPage, now: new Date("2026-12-21T10:00:00+05:30") }),
    /Only 1 of 2 official explainer sources/,
  );
});

test("the saved proposal can be reloaded as the latest proposal", async () => {
  const { config, fetchPage } = await setup();
  const { proposal } = await runPipeline({ config, llm: fakeLlm(), fetchPage, now: new Date("2026-12-21T10:00:00+05:30") });
  const latest = await loadProposal(config.paths.outputs);
  assert.equal(latest.id, proposal.id);
});
