import { SOURCE_LABELS } from "./reviews.mjs";

const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const ISO_FORMAT = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Kolkata" });

export const formatDay = (date) => DAY_FORMAT.format(date);
export const isoDay = (date) => ISO_FORMAT.format(date);
export const dayFromIso = (iso) => DAY_FORMAT.format(new Date(`${iso}T12:00:00+05:30`));
export const pct = (share) => `${Math.round(share * 100)}%`;
export const countWords = (text) => text.split(/\s+/).filter(Boolean).length;

export const toPlainText = (markdown) =>
  markdown
    .replace(/^#+\s*/gm, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/^>\s?/gm, "")
    .replace(/`/g, "")
    .trim();

const PROMOTIONAL = /\b(best|cheapest|guarantee[sd]?|amazing|excellent|great|must-have)\b/i;

export function significantNumbers(text) {
  return (text.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/\d+(?:\.\d+)?/g) ?? [])
    .filter((token) => token.includes(".") || token.length >= 2)
    .map((token) => String(Number(token)));
}

export function validateBullets(bullets, evidence) {
  const problems = [];
  if (bullets.length < 1 || bullets.length > 6) problems.push(`return between 1 and 6 bullets (got ${bullets.length})`);
  const byId = new Map(evidence.map((item) => [item.id, item]));
  bullets.forEach((bullet, index) => {
    const label = `bullet ${index + 1}`;
    const cited = [...bullet.matchAll(/\[(E\d+)\]/g)].map((match) => match[1]);
    if (cited.length === 0) problems.push(`${label} needs an evidence tag such as [E1]`);
    const unknown = cited.filter((id) => !byId.has(id));
    if (unknown.length > 0) problems.push(`${label} cites unknown tags ${unknown.join(", ")}`);
    const allowed = new Set(cited.filter((id) => byId.has(id)).flatMap((id) => significantNumbers(byId.get(id).text)));
    const stated = significantNumbers(bullet.replace(/\[E\d+\]/g, ""));
    const ungrounded = [...new Set(stated.filter((value) => !allowed.has(value)))];
    if (ungrounded.length > 0) problems.push(`${label} states numbers not found in its cited evidence: ${ungrounded.join(", ")}`);
    if (PROMOTIONAL.test(bullet)) problems.push(`${label} uses promotional wording`);
  });
  return problems;
}

const PULSE_SYSTEM = `You write the weekly internal product pulse for a product team at Groww. Use only the facts in the JSON input. Never invent numbers, quotes or trends. Keep the whole note under 200 words. Return JSON with:
theme_summary: two sentences summarising the top themes and their review counts.
key_observation: one or two sentences on what is going wrong or trending. Compare earlier and recent review counts when they are provided. Name the fee issue if fee_issue is not null.
action_ideas: an array of exactly three short, imperative actions for the product team.`;

const EXPLAINER_SYSTEM = `You write a customer-facing explainer for a support knowledge base. Use only the numbered evidence. Facts only: neutral tone, no marketing words, no advice, no guesses about intent. Return JSON: {"bullets": [...]} with at most 6 strings. Each bullet is one plain sentence and ends with the evidence tags it relies on, such as [E2] or [E2][E5]. Every number in a bullet must appear in the evidence tag(s) it cites. Cover what triggers each charge, its rate or amount, who pays it, and whether GST applies. Include one bullet saying that rates can change and where the current rate is listed.`;

function pulseProblems(draft) {
  const problems = [];
  if (typeof draft.theme_summary !== "string" || !draft.theme_summary.trim()) problems.push("theme_summary is required");
  if (typeof draft.key_observation !== "string" || !draft.key_observation.trim()) problems.push("key_observation is required");
  if (!Array.isArray(draft.action_ideas) || draft.action_ideas.length < 3) problems.push("action_ideas needs three items");
  return problems;
}

export function renderPulse({ weekLabel, window, corpus, themes, quotes, draft }) {
  const lines = [
    "# Weekly Product Pulse: Groww",
    `Week of ${weekLabel}. ${corpus.total} one- to three-star reviews from ${window.fromLabel} to ${window.toLabel} (App Store ${corpus.appStore}, Google Play ${corpus.playStore}).`,
    "",
    "## Summary of top themes",
    draft.theme_summary.trim(),
    ...themes.map((theme) => `${theme.rank}. **${theme.name}**: ${theme.size} reviews (${pct(theme.share)})`),
    "",
    "## Supporting quotes",
    ...quotes.map((quote) => {
      const stars = quote.rating === 1 ? "1 star" : `${quote.rating} stars`;
      return `> "${quote.quote}" (${SOURCE_LABELS[quote.source] ?? quote.source}, ${stars}, ${dayFromIso(quote.date)})`;
    }),
    "",
    "## Key observation",
    draft.key_observation.trim(),
    "",
    "## Action ideas",
    ...draft.action_ideas.slice(0, 3).map((idea, index) => `${index + 1}. ${String(idea).trim()}`),
  ];
  return `${lines.join("\n")}\n`;
}

export async function writePulse({ llm, context, renderArgs }) {
  let note = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const draft = await llm.json({ task: "pulse", system: PULSE_SYSTEM, user: JSON.stringify(context) + note });
    const problems = pulseProblems(draft);
    if (problems.length > 0) {
      note = `\nFix these problems and return corrected JSON: ${problems.join("; ")}`;
      continue;
    }
    const markdown = renderPulse({ ...renderArgs, draft });
    const words = countWords(markdown);
    if (words <= 250) return { markdown, words, draft };
    note = `\nThe note rendered at ${words} words. Shorten theme_summary, key_observation and the action ideas so the note fits in 250 words.`;
  }
  throw new Error("Weekly pulse could not be written within 250 words after two attempts");
}

export async function writeExplainer({ llm, evidence, topic, lastChecked, sources }) {
  const prompt = JSON.stringify({
    topic,
    evidence: evidence.map((item) => ({ id: item.id, source: item.title, text: item.text })),
  });
  let note = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const draft = await llm.json({ task: "explainer", system: EXPLAINER_SYSTEM, user: prompt + note });
    const bullets = Array.isArray(draft.bullets) ? draft.bullets.map((bullet) => String(bullet).trim()).filter(Boolean) : [];
    const problems = validateBullets(bullets, evidence);
    if (problems.length === 0) {
      return {
        bullets: bullets.map((bullet) => bullet.replace(/\s*\[E\d+\]/g, "").trim()),
        citations: bullets.map((bullet) => [...bullet.matchAll(/\[(E\d+)\]/g)].map((match) => match[1])),
        sourceLinks: sources.map((source) => ({ title: source.title, publisher: source.publisher, url: source.url })),
        lastChecked,
      };
    }
    note = `\nFix these problems and return corrected JSON: ${problems.join("; ")}`;
  }
  throw new Error("Fee explainer failed validation after two attempts");
}

export function renderExplainerMarkdown({ topic, explainer }) {
  return [
    `# Customer explainer: ${topic}`,
    "",
    ...explainer.bullets.map((bullet) => `- ${bullet}`),
    "",
    `Sources: ${explainer.sourceLinks.map((link) => `[${link.publisher}](${link.url})`).join(" | ")}`,
    "",
    `Last checked: ${explainer.lastChecked}`,
    "",
  ].join("\n");
}

export function buildNotesEntry({ isoDate, themes, pulseMarkdown, feeIssue, explainer }) {
  return {
    date: isoDate,
    top_themes: themes.map((theme) => `${theme.name} (${theme.size} reviews, ${pct(theme.share)})`),
    weekly_pulse: pulseMarkdown.trim(),
    identified_fee_issue: feeIssue,
    explanation_bullets: explainer.bullets,
    source_links: explainer.sourceLinks.map((link) => link.url),
  };
}

export function renderNotesEntryMarkdown(entry) {
  return [
    `# Notes entry: ${entry.date}`,
    "",
    `Top themes: ${entry.top_themes.join("; ")}`,
    "",
    `Identified fee issue: ${entry.identified_fee_issue}`,
    "",
    "## Weekly pulse",
    "",
    toPlainText(entry.weekly_pulse),
    "",
    "## Explanation bullets",
    "",
    ...entry.explanation_bullets.map((bullet) => `- ${bullet}`),
    "",
    "## Source links",
    "",
    ...entry.source_links.map((url) => `- ${url}`),
    "",
  ].join("\n");
}

export function buildEmailDraft({ dateLabel, pulseMarkdown, explainer, topic, to }) {
  const body = [
    "Hi team,",
    "",
    "Please review the weekly product pulse and the customer clarification below. This is a draft. It has not been sent.",
    "",
    "WEEKLY PRODUCT PULSE",
    "",
    toPlainText(pulseMarkdown),
    "",
    "CUSTOMER CLARIFICATION (REUSABLE SUPPORT SNIPPET)",
    "",
    topic,
    ...explainer.bullets.map((bullet) => `- ${bullet}`),
    "",
    "Sources:",
    ...explainer.sourceLinks.map((link) => link.url),
    "",
    `Last checked: ${explainer.lastChecked}`,
  ].join("\n");
  return {
    to,
    subject: `Weekly Product Pulse + Customer Clarification — ${dateLabel}`,
    body,
  };
}
