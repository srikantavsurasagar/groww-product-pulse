import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { embeddingInput, loadReviews } from "./reviews.mjs";
import { embedWithCache } from "./embeddings.mjs";
import { buildThemes, pickQuotes } from "./themes.mjs";
import { classifyFeeMentions, keywordCheck, summarizeFees } from "./fees.mjs";
import { buildSourceIndex, fetchPage, loadOfficialSources, retrieve } from "./official-sources.mjs";
import {
  buildEmailDraft,
  buildNotesEntry,
  dayFromIso,
  formatDay,
  isoDay,
  pct,
  renderExplainerMarkdown,
  renderNotesEntryMarkdown,
  writeExplainer,
  writePulse,
} from "./outputs.mjs";
import { buildNotionBlocks } from "./notion.mjs";
import { saveProposal, setLatest } from "./approval.mjs";

export const FEE_TOPIC = "Trade charges on sell orders and how they reduce the amount you receive";
const FEE_QUERY = "Charges on a sell order: brokerage, DP charges, STT, exchange transaction charges, SEBI turnover fee, stamp duty and GST.";

const exists = (file) => access(file).then(() => true, () => false);

function midpointOf(from, to) {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return new Date(start + (end - start) / 2).toISOString().slice(0, 10);
}

function renderSourcesMarkdown(pages, dateLabel) {
  return [
    "# Official sources checked",
    "",
    ...pages.map((page) => {
      const status = page.ok ? `checked, ${page.chars} characters of text` : `not checked (${page.error})`;
      return `- ${page.source.id} (${page.source.role}): [${page.source.publisher}: ${page.source.title}](${page.source.url}). ${status}.`;
    }),
    "",
    `Last checked: ${dateLabel}`,
    "",
  ].join("\n");
}

export async function runPipeline({ config, llm, fetchPage: fetchPageImpl = fetchPage, now = new Date(), log = () => {} }) {
  const report = JSON.parse(await readFile(config.paths.collectionReport, "utf8"));
  const period = report.window;
  const reviews = await loadReviews(config.paths.reviews);
  if (reviews.length === 0) throw new Error("data/reviews.csv has no reviews to analyse");

  const isoDate = isoDay(now);
  const dateLabel = formatDay(now);
  const outputs = config.paths.outputs;
  const midpoint = midpointOf(period.from, period.to);
  const corpus = {
    total: reviews.length,
    appStore: reviews.filter((review) => review.source === "app_store").length,
    playStore: reviews.filter((review) => review.source === "play_store").length,
  };

  log(`Embedding ${reviews.length} reviews`);
  const vectors = await embedWithCache({
    texts: reviews.map(embeddingInput),
    embed: llm.embed,
    model: llm.embeddingCacheKey ?? llm.embeddingModel,
    cacheDir: config.paths.cache,
  });

  log("Clustering reviews into themes");
  // Find more clusters than we report so the top themes stay distinct; report at most five.
  const allThemes = await buildThemes({ reviews, vectors, llm, windowMidpoint: midpoint, k: config.analysis.themeCount });
  const themes = allThemes.slice(0, config.analysis.reportedThemes ?? config.analysis.themeCount);
  const topThemes = themes.slice(0, config.analysis.topThemes);
  const quotes = await pickQuotes({ themes: topThemes, reviews, llm });

  log("Classifying fee and charge mentions");
  const classified = await classifyFeeMentions({ reviews, llm, cacheDir: config.paths.cache });
  const fees = summarizeFees(classified, { recurringMinimum: config.analysis.recurringFeeMinimum, windowMidpoint: midpoint });
  if (!fees.identified) {
    throw new Error(`No fee confusion reached the threshold of ${config.analysis.recurringFeeMinimum} reviews`);
  }
  const feeTop = fees.identified;
  if (feeTop.category !== "trade_charges") {
    throw new Error(
      `The most-confused fee is "${feeTop.label}", but the official sources in data/official-sources.json cover trade charges. Add sources for that fee before generating its explainer.`,
    );
  }

  log("Fetching and indexing official sources");
  const sourceConfig = await loadOfficialSources(config.paths.officialSources);
  const index = await buildSourceIndex({
    sources: sourceConfig.sources,
    llm,
    fetchPage: fetchPageImpl,
    cacheDir: config.paths.cache,
    now,
  });
  const checkedExplainerSources = index.pages.filter((page) => page.ok && page.source.role === "explainer");
  if (checkedExplainerSources.length < 2) {
    throw new Error(`Only ${checkedExplainerSources.length} of 2 official explainer sources could be checked`);
  }
  const [queryVector] = await llm.embed([FEE_QUERY]);
  const evidence = retrieve(
    index.chunks.filter((chunk) => chunk.role === "explainer"),
    queryVector,
    8,
  ).map((chunk, position) => ({ ...chunk, id: `E${position + 1}` }));

  log("Writing the weekly pulse and fee explainer");
  const periodLabels = { fromLabel: dayFromIso(period.from), toLabel: dayFromIso(period.to) };
  const pulsePromise = writePulse({
    llm,
    context: {
      period: { from: period.from, to: period.to, midpoint, note: "earlier = before the midpoint, recent = after it" },
      corpus: { total: corpus.total, app_store: corpus.appStore, google_play: corpus.playStore },
      themes: topThemes.map((theme) => ({
        rank: theme.rank,
        name: theme.name,
        description: theme.description,
        reviews: theme.size,
        share: pct(theme.share),
        earlier_reviews: theme.earlierCount,
        recent_reviews: theme.recentCount,
      })),
      quotes: quotes.map((quote) => ({ theme: quote.theme, quote: quote.quote })),
      fee_issue: {
        label: feeTop.label,
        confusion_reviews: feeTop.confusion,
        fee_mentions: feeTop.mentions,
        price_complaints: feeTop.priceComplaints,
        earlier_confusion: feeTop.earlierConfusion,
        recent_confusion: feeTop.recentConfusion,
      },
    },
    renderArgs: {
      weekLabel: dateLabel,
      window: periodLabels,
      corpus,
      themes: topThemes,
      quotes,
    },
  });
  const explainerPromise = writeExplainer({
    llm,
    evidence,
    topic: FEE_TOPIC,
    lastChecked: dateLabel,
    sources: checkedExplainerSources.map((page) => page.source),
  });
  const [pulse, explainer] = await Promise.all([pulsePromise, explainerPromise]);

  const feeIssue = `${feeTop.label}: ${feeTop.confusion} of ${feeTop.mentions} fee-related reviews say the charge is unclear, hidden or unexpected.`;
  const notesEntry = buildNotesEntry({ isoDate, themes: topThemes, pulseMarkdown: pulse.markdown, feeIssue, explainer });
  const emailDraft = buildEmailDraft({
    dateLabel,
    pulseMarkdown: pulse.markdown,
    explainer,
    topic: FEE_TOPIC,
    to: config.gmail.to,
  });

  await mkdir(outputs, { recursive: true });
  await writeFile(path.join(outputs, `weekly-pulse-${isoDate}.md`), pulse.markdown);
  await writeFile(path.join(outputs, `fee-explainer-${isoDate}.md`), renderExplainerMarkdown({ topic: FEE_TOPIC, explainer }));
  await writeFile(path.join(outputs, `notes-entry-${isoDate}.json`), `${JSON.stringify(notesEntry, null, 2)}\n`);
  await writeFile(path.join(outputs, `notes-entry-${isoDate}.md`), renderNotesEntryMarkdown(notesEntry));
  await writeFile(path.join(outputs, `sources-${isoDate}.md`), renderSourcesMarkdown(index.pages, dateLabel));
  await writeFile(
    path.join(outputs, `email-draft-${isoDate}.txt`),
    `To: ${emailDraft.to.join(", ") || "(no recipient: draft only)"}\nSubject: ${emailDraft.subject}\n\n${emailDraft.body}\n`,
  );

  const gmailReady = config.gmail.stdioCommand ? true : await exists(config.gmail.secretsFile);
  const notionReady = Boolean(config.notion.token && config.notion.parentPageId);
  const proposal = {
    id: `pulse-${isoDate}-${randomBytes(4).toString("hex")}`,
    createdAt: now.toISOString(),
    status: "pending",
    weekOf: isoDate,
    topThemes: topThemes.map(({ rank, name, size, share, avgRating, earlierCount, recentCount, description }) => ({
      rank,
      name,
      size,
      share,
      avgRating,
      earlierCount,
      recentCount,
      description,
    })),
    quotes,
    feeIssue: { category: feeTop.category, label: feeTop.label, mentions: feeTop.mentions, confusion: feeTop.confusion, priceComplaints: feeTop.priceComplaints },
    weeklyPulse: pulse.markdown,
    feeExplainer: { topic: FEE_TOPIC, bullets: explainer.bullets, sourceLinks: explainer.sourceLinks, lastChecked: explainer.lastChecked },
    notesEntry,
    emailDraft,
    actions: [
      {
        id: "notion-append",
        server: "notion",
        tool: "API-patch-block-children",
        label: "Append entry to Notes (Notion page)",
        target: notionReady ? `Notion page ${config.notion.parentPageId}` : "Not configured",
        status: notionReady ? "pending" : "blocked",
        blockedReason: notionReady ? null : "Set NOTION_TOKEN and NOTION_PARENT_PAGE_ID in .env, then restart the app",
        arguments: { block_id: config.notion.parentPageId, children: buildNotionBlocks(notesEntry) },
      },
      {
        id: "gmail-draft",
        server: "gmail",
        tool: "create_draft",
        label: "Create email draft (not sent)",
        target: config.gmail.to.length ? config.gmail.to.join(", ") : "No recipient set (draft only)",
        status: gmailReady ? "pending" : "blocked",
        blockedReason: gmailReady ? null : 'Run "npm run gmail:auth" to connect Gmail',
        arguments: {
          ...(config.gmail.to.length ? { to: config.gmail.to } : {}),
          subject: emailDraft.subject,
          body: emailDraft.body,
        },
      },
    ],
  };

  await saveProposal(outputs, proposal);
  await setLatest(outputs, proposal.id);

  const analysis = {
    runAt: now.toISOString(),
    period,
    corpus,
    midpoint,
    keywordCheck: keywordCheck(reviews),
    exitLoadMentions: reviews.filter((review) => /exit\s*load/i.test(`${review.title} ${review.text}`)).length,
    themes: themes.map(({ memberIds, ...theme }) => ({ ...theme, memberCount: memberIds.length })),
    fees: {
      identified: feeTop.label,
      ranked: fees.ranked.slice(0, 5),
      totalMentions: fees.totalMentions,
      totalConfusion: fees.totalConfusion,
    },
    sources: index.pages.map((page) => ({
      id: page.source.id,
      role: page.source.role,
      url: page.source.url,
      ok: page.ok,
      checkedAt: page.checkedAt,
      error: page.error ?? null,
    })),
    evidence: evidence.map((item) => ({ id: item.id, sourceId: item.sourceId, url: item.url, score: Number(item.score.toFixed(4)), text: item.text })),
    pulseWords: pulse.words,
    explainerCitations: explainer.citations,
  };
  await writeFile(path.join(outputs, `analysis-${isoDate}.json`), `${JSON.stringify(analysis, null, 2)}\n`);

  return { proposal, analysis };
}
