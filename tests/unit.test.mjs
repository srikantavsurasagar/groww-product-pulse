import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseCsv, toCsv } from "../src/csv.mjs";
import { ROOT } from "../src/config.mjs";
import { cosine, kmeans, mulberry32 } from "../src/math.mjs";
import { htmlToText, chunkText, retrieve } from "../src/official-sources.mjs";
import { isSafeToQuote, isVerbatimQuote } from "../src/reviews.mjs";
import { buildEmailDraft, countWords, renderPulse, significantNumbers, toPlainText, validateBullets, writePulse } from "../src/outputs.mjs";
import { mergeSimilarThemes, themeNameSimilarity } from "../src/themes.mjs";

test("CSV round-trips commas, quotes and newlines", () => {
  const rows = [{ id: "1", text: 'Charges, "hidden"\nand high', rating: 1 }];
  assert.deepEqual(parseCsv(toCsv(rows, ["id", "text", "rating"])), [{ id: "1", text: 'Charges, "hidden"\nand high', rating: "1" }]);
});

test("the shipped reviews file holds only 1 to 3 star reviews", async () => {
  const rows = parseCsv(await readFile(path.join(ROOT, "data", "reviews.csv"), "utf8"));
  assert.ok(rows.length > 500);
  assert.ok(rows.every((row) => Number(row.rating) >= 1 && Number(row.rating) <= 3));
});

test("kmeans separates three well-separated groups and is repeatable", () => {
  const random = mulberry32(7);
  const centres = [[0, 0], [10, 10], [-10, 10]];
  const vectors = [];
  const truth = [];
  centres.forEach((centre, group) => {
    for (let n = 0; n < 30; n++) {
      vectors.push([centre[0] + random() - 0.5, centre[1] + random() - 0.5]);
      truth.push(group);
    }
  });
  const first = kmeans(vectors, 3, { seed: 3 });
  assert.deepEqual(kmeans(vectors, 3, { seed: 3 }).labels, first.labels);
  const mapping = new Map();
  truth.forEach((group, i) => {
    if (!mapping.has(group)) mapping.set(group, first.labels[i]);
    assert.equal(first.labels[i], mapping.get(group));
  });
  assert.equal(new Set(mapping.values()).size, 3);
});

test("cosine of a vector with itself is 1", () => {
  assert.ok(Math.abs(cosine([0.6, 0.8], [0.6, 0.8]) - 1) < 1e-9);
});

test("htmlToText drops scripts and styles and decodes entities", () => {
  const text = htmlToText("<html><style>p{color:red}</style><script>var x = '0.5%';</script><p>STT&nbsp;is 0.1% &amp; GST 18%</p></html>");
  assert.equal(text, "STT is 0.1% & GST 18%");
});

test("chunkText keeps chunks within size and overlaps neighbours", () => {
  const text = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
  const chunks = chunkText(text, 200, 40);
  assert.ok(chunks.length > 3);
  assert.ok(chunks.every((chunk) => chunk.length <= 200));
  assert.ok(chunks[1].split(" ").some((word) => chunks[0].split(" ").includes(word)));
});

test("retrieve skips overlapping neighbours from the same page", () => {
  const chunks = [
    { sourceId: "S2", index: 0, vector: [1, 0] },
    { sourceId: "S2", index: 1, vector: [0.99, 0.1] },
    { sourceId: "S2", index: 2, vector: [0.2, 0.98] },
    { sourceId: "S1", index: 0, vector: [0.95, 0.3] },
  ];
  const picked = retrieve(chunks, [1, 0], 3).map((chunk) => `${chunk.sourceId}-${chunk.index}`);
  assert.deepEqual(picked, ["S2-0", "S1-0", "S2-2"]);
});

test("validateBullets accepts grounded, cited bullets", () => {
  const evidence = [{ id: "E1", text: "Brokerage is 0.1% per executed order, minimum ₹5." }];
  assert.deepEqual(validateBullets(["Brokerage is 0.1% per executed order, minimum ₹5. [E1]"], evidence), []);
});

test("validateBullets flags missing tags, unknown tags, ungrounded numbers and promotional words", () => {
  const evidence = [{ id: "E1", text: "GST is 18% on brokerage." }];
  const problems = validateBullets(["GST is 18%.", "GST is 12% [E1].", "GST is 18% [E9].", "A great deal on GST [E1]."], evidence).join(" | ");
  assert.match(problems, /needs an evidence tag/);
  assert.match(problems, /not found in its cited evidence: 12/);
  assert.match(problems, /unknown tags E9/);
  assert.match(problems, /promotional wording/);
});

test("validateBullets rejects more than six bullets", () => {
  const evidence = [{ id: "E1", text: "GST is 18%." }];
  assert.match(validateBullets(Array(7).fill("GST is 18% [E1]."), evidence)[0], /between 1 and 6/);
});

test("significantNumbers treats 16.50 and 16.5 as the same value and skips single digits", () => {
  assert.deepEqual(significantNumbers("₹16.50 and 3 items, 1,000 units"), ["16.5", "1000"]);
});

test("writePulse fails when the note stays over 250 words after a retry", async () => {
  const llm = {
    json: async () => ({
      theme_summary: "word ".repeat(260),
      key_observation: "Something is going wrong.",
      action_ideas: ["One.", "Two.", "Three."],
    }),
  };
  await assert.rejects(
    writePulse({
      llm,
      context: {},
      renderArgs: { weekLabel: "21 Dec 2026", window: { fromLabel: "26 Oct 2026", toLabel: "20 Dec 2026" }, corpus: { total: 1, appStore: 0, playStore: 1 }, themes: [], quotes: [] },
    }),
    /250 words/,
  );
});

test("renderPulse output stays within the word limit for short drafts", () => {
  const markdown = renderPulse({
    weekLabel: "21 Dec 2026",
    window: { fromLabel: "26 Oct 2026", toLabel: "20 Dec 2026" },
    corpus: { total: 1, appStore: 1, playStore: 0 },
    themes: [{ rank: 1, name: "Charges", size: 1, share: 1 }],
    quotes: [{ quote: "Charges are high", source: "app_store", rating: 1, date: "2026-12-10" }],
    draft: { theme_summary: "Charges lead.", key_observation: "Fees dominate.", action_ideas: ["Show a breakdown.", "Publish rates.", "Track tickets."] },
  });
  assert.ok(countWords(markdown) <= 250);
  assert.match(markdown, /## Action ideas/);
});

test("isVerbatimQuote needs an exact substring; isSafeToQuote blocks contact details", () => {
  const text = "Brokerage is too high, and the DP charge is hidden on sell.";
  assert.equal(isVerbatimQuote("DP charge is hidden on sell", text), true);
  assert.equal(isVerbatimQuote("DP charge is hidden on sale", text), false);
  assert.equal(isSafeToQuote("write to me at someone@example.com"), false);
  assert.equal(isSafeToQuote("call 9876543210 now"), false);
  assert.equal(isSafeToQuote(text), true);
});

test("themes with the same key complaint are merged and their counts combined", () => {
  assert.ok(themeNameSimilarity("Poor Customer Support", "Poor Support And Service") >= 0.33);
  assert.ok(themeNameSimilarity("High Fees And Losses", "Poor Customer Support") < 0.33);
  const merged = mergeSimilarThemes([
    { id: 0, name: "Poor Customer Support", size: 100, avgRating: 1, earlierCount: 30, recentCount: 70, memberIds: ["a"] },
    { id: 1, name: "High Fees And Charges", size: 120, avgRating: 2, earlierCount: 50, recentCount: 70, memberIds: ["b"] },
    { id: 2, name: "Poor Support And Service", size: 80, avgRating: 3, earlierCount: 20, recentCount: 60, memberIds: ["c"] },
  ]);
  assert.equal(merged.length, 2);
  const support = merged.find((theme) => theme.memberIds.includes("a"));
  assert.equal(support.size, 180);
  assert.equal(support.avgRating, 1.8888888888888888);
  assert.equal(support.earlierCount, 50);
  assert.equal(support.recentCount, 130);
  assert.deepEqual(support.memberIds, ["a", "c"]);
});

test("toPlainText strips markdown and the email draft uses the brief's subject wording", () => {
  assert.equal(toPlainText("# Title\n**Bold** text\n> quoted"), "Title\nBold text\nquoted");
  const draft = buildEmailDraft({
    dateLabel: "21 Dec 2026",
    pulseMarkdown: "# Pulse",
    explainer: { bullets: ["Fact [E1]"], sourceLinks: [{ url: "https://example.com" }], lastChecked: "21 Dec 2026" },
    topic: "Topic",
    to: [],
  });
  assert.equal(draft.subject, "Weekly Product Pulse + Customer Clarification — 21 Dec 2026");
  assert.match(draft.body, /This is a draft\. It has not been sent\./);
  assert.match(draft.body, /Last checked: 21 Dec 2026/);
});
