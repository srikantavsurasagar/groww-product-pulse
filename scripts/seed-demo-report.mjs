// Seed the public Vercel Blob latest report from the current local outputs.
// Run after pulling BLOB_READ_WRITE_TOKEN into .env.local:
//   vercel env pull .env.local --project groww-product-pulse --scope skydeck
//   npm run demo:seed
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadEnvFile, ROOT } from "../src/config.mjs";
import { buildPublicReport, PUBLIC_DOWNLOADS } from "../src/demo-report.mjs";
import { saveLatestReport } from "../src/report-store.mjs";

const localEnv = path.join(ROOT, ".env.local");
if (existsSync(localEnv)) loadEnvFile(localEnv);

const date = process.argv[2] || new Date().toISOString().slice(0, 10);
const outputs = path.join(ROOT, "outputs");
const read = (file) => readFile(file, "utf8");
const latestId = (await read(path.join(outputs, "latest-proposal-id.txt"))).trim();
const proposal = JSON.parse(await read(path.join(outputs, "proposals", `${latestId}.json`)));
const analysis = JSON.parse(await read(path.join(outputs, `analysis-${date}.json`)));
const audit = (await read(path.join(outputs, "approval-log.jsonl")))
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .filter((entry) => entry.proposalId === proposal.id);

const hrefs = {
  pulsePdf: `assets/weekly-pulse-${date}.pdf`,
  explainerPdf: `assets/fee-explainer-${date}.pdf`,
  notesJson: `assets/notes-entry-${date}.json`,
  emailDraft: `assets/email-draft-${date}.txt`,
  sources: `assets/sources-${date}.md`,
  analysis: `assets/analysis-${date}.json`,
  reviewsCsv: "assets/reviews.csv",
  collectionReport: "assets/collection-report.json",
};
const downloads = PUBLIC_DOWNLOADS.map(({ key, label }) => ({ key, label, href: hrefs[key] }));
const report = buildPublicReport({
  proposal,
  analysis,
  audit,
  downloads,
  generatedAt: proposal.createdAt,
  source: "local-run",
});
const blob = await saveLatestReport(report);
console.log(`Seeded ${proposal.id} to ${blob.pathname} (${blob.url}).`);
