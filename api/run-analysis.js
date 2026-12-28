import { access, cp, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig, ROOT } from "../src/config.mjs";
import { createLlmClient } from "../src/llm.mjs";
import { runPipeline } from "../src/pipeline.mjs";
import { formatDay, isoDay } from "../src/outputs.mjs";
import { buildPublicReport, PUBLIC_DOWNLOADS } from "../src/demo-report.mjs";
import { renderReportPdf } from "../src/pdf.mjs";
import {
  acquireRunLock,
  readLatestReport,
  releaseRunLock,
  saveLatestReport,
  uploadReportArtifact,
} from "../src/report-store.mjs";

const COOLDOWN_MS = 5_000;
let cacheReadyPromise = null;

const sendJson = (res, status, body) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
};

const errorMessage = (error) => {
  const message = String(error?.message || error || "Unknown error").replace(/\s+/g, " ").trim();
  return message.length > 300 ? `${message.slice(0, 297)}...` : message;
};

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (origin === "null") return false;
  const hosts = [req.headers["x-forwarded-host"], req.headers.host].filter(Boolean).flatMap((value) => String(value).split(","));
  try {
    return hosts.map((host) => host.trim()).includes(new URL(origin).host);
  } catch {
    return false;
  }
}

async function ensureCacheDir() {
  const cacheDir = path.join(os.tmpdir(), "groww-pulse-cache-v1");
  if (!cacheReadyPromise) {
    cacheReadyPromise = (async () => {
      try {
        await access(path.join(cacheDir, "embeddings.json"));
        return cacheDir;
      } catch {
        await rm(cacheDir, { recursive: true, force: true });
        await cp(path.join(ROOT, "data", "analysis-cache"), cacheDir, { recursive: true });
        return cacheDir;
      }
    })().catch((error) => {
      cacheReadyPromise = null;
      throw error;
    });
  }
  return cacheReadyPromise;
}

async function runAnalysis() {
  const config = loadConfig();
  const cacheDir = await ensureCacheDir();
  const runDir = await mkdtemp(path.join(os.tmpdir(), "groww-pulse-run-"));
  const outputs = path.join(runDir, "outputs");
  const now = new Date();
  const date = isoDay(now);
  const dateLabel = formatDay(now);

  // The public demo only analyses public reviews. Approval targets stay disabled here.
  config.paths = { ...config.paths, outputs, cache: cacheDir };
  config.notion = { ...config.notion, token: "", parentPageId: "" };
  config.gmail = { ...config.gmail, to: [], stdioCommand: "", secretsFile: path.join(runDir, "gmail-not-connected.json") };

  const llm = createLlmClient(config.openai);
  const started = Date.now();
  try {
    const { proposal, analysis } = await runPipeline({
      config,
      llm,
      now,
      log: (line) => console.log(`[analysis +${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`),
    });

    const [pulseMd, explainerMd, notesJson, sourcesMd, emailDraft, analysisJson] = await Promise.all([
      readFile(path.join(outputs, `weekly-pulse-${date}.md`), "utf8"),
      readFile(path.join(outputs, `fee-explainer-${date}.md`), "utf8"),
      readFile(path.join(outputs, `notes-entry-${date}.json`), "utf8"),
      readFile(path.join(outputs, `sources-${date}.md`), "utf8"),
      readFile(path.join(outputs, `email-draft-${date}.txt`), "utf8"),
      readFile(path.join(outputs, `analysis-${date}.json`), "utf8"),
    ]);
    const [pulsePdf, explainerPdf] = await Promise.all([
      renderReportPdf({ title: "Weekly Product Pulse", markdown: pulseMd, dateLabel }),
      renderReportPdf({ title: "Customer explainer", markdown: explainerMd, dateLabel }),
    ]);

    const prefix = `reports/runs/${proposal.id}`;
    const [pulseBlob, explainerBlob, notesBlob, emailBlob, sourcesBlob, analysisBlob] = await Promise.all([
      uploadReportArtifact(`${prefix}/weekly-pulse-${date}.pdf`, pulsePdf, "application/pdf"),
      uploadReportArtifact(`${prefix}/fee-explainer-${date}.pdf`, explainerPdf, "application/pdf"),
      uploadReportArtifact(`${prefix}/notes-entry-${date}.json`, notesJson, "application/json"),
      uploadReportArtifact(`${prefix}/email-draft-${date}.txt`, emailDraft, "text/plain; charset=utf-8"),
      uploadReportArtifact(`${prefix}/sources-${date}.md`, sourcesMd, "text/markdown; charset=utf-8"),
      uploadReportArtifact(`${prefix}/analysis-${date}.json`, analysisJson, "application/json"),
    ]);

    const uploaded = {
      pulsePdf: pulseBlob.url,
      explainerPdf: explainerBlob.url,
      notesJson: notesBlob.url,
      emailDraft: emailBlob.url,
      sources: sourcesBlob.url,
      analysis: analysisBlob.url,
      reviewsCsv: "/assets/reviews.csv",
      collectionReport: "/assets/collection-report.json",
    };
    const downloads = PUBLIC_DOWNLOADS.map(({ key, label }) => ({ key, label, href: uploaded[key] }));
    const report = buildPublicReport({
      proposal,
      analysis,
      audit: [],
      downloads,
      generatedAt: new Date().toISOString(),
      source: "live-analysis",
    });
    await saveLatestReport(report);
    console.log(`[analysis] stored ${proposal.id} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    return { report, proposalId: proposal.id };
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  if (!isSameOrigin(req)) return sendJson(res, 403, { error: "Cross-origin analysis requests are not allowed." });
  if (req.headers["x-requested-with"] !== "groww-run-analysis") {
    return sendJson(res, 400, { error: "Missing analysis request header." });
  }

  let lock = null;
  try {
    lock = await acquireRunLock();
    if (!lock.acquired) {
      res.setHeader("Retry-After", "15");
      return sendJson(res, 429, { error: "An analysis is already running. Please wait for it to finish." });
    }

    const latest = await readLatestReport().catch(() => null);
    if (latest?.source === "live-analysis") {
      const age = Date.now() - Date.parse(latest.generatedAt || 0);
      if (Number.isFinite(age) && age >= 0 && age < COOLDOWN_MS) {
        res.setHeader("Retry-After", String(Math.ceil((COOLDOWN_MS - age) / 1000)));
        return sendJson(res, 429, { error: "The report was just updated. Please wait a few seconds before running again." });
      }
    }

    const { report, proposalId } = await runAnalysis();
    return sendJson(res, 200, { ok: true, proposalId, generatedAt: report.generatedAt, report });
  } catch (error) {
    console.error("analysis run failed:", error);
    return sendJson(res, 500, { error: `Analysis failed: ${errorMessage(error)}` });
  } finally {
    if (lock?.acquired) await releaseRunLock(lock.url);
  }
}
