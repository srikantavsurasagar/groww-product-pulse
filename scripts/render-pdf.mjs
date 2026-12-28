import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { loadConfig } from "../src/config.mjs";
import { escapeHtml, renderMarkdown } from "../src/markdown.mjs";

const run = promisify(execFile);

function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("No Chrome or Edge browser found. Set BROWSER_PATH to a Chromium browser executable.");
  return found;
}

function pageHtml(title, markdown, dateLabel) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(title)}</title>
<style>
  @page { margin: 18mm 16mm; }
  body { font-family: "Segoe UI", system-ui, -apple-system, Roboto, sans-serif; color: #17202a; font-size: 10.5pt; line-height: 1.55; max-width: 720px; margin: 0 auto; }
  h1 { font-size: 20pt; margin: 0 0 6pt; color: #0b3d2c; }
  h2 { font-size: 12.5pt; margin: 16pt 0 6pt; color: #006b44; border-bottom: 1px solid #d9dee5; padding-bottom: 3pt; }
  h3 { font-size: 11pt; margin: 12pt 0 4pt; }
  p { margin: 5pt 0; }
  blockquote { margin: 6pt 0; padding: 5pt 10pt; border-left: 3px solid #00a86b; background: #f2faf6; }
  ol, ul { margin: 5pt 0 5pt 18pt; padding: 0; }
  li { margin: 3pt 0; }
  a { color: #006b44; text-decoration: none; word-break: break-all; }
  footer { margin-top: 22pt; padding-top: 6pt; border-top: 1px solid #d9dee5; color: #5b6672; font-size: 8.5pt; }
</style></head><body>
${renderMarkdown(markdown)}
<footer>Generated from public Groww app reviews (App Store and Google Play). Fee facts from the linked official sources. Generated ${escapeHtml(dateLabel)}.</footer>
</body></html>`;
}

async function printPdf(browser, htmlFile, pdfFile) {
  await run(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--print-to-pdf=${pdfFile}`,
      "--no-pdf-header-footer",
      pathToFileURL(htmlFile).href,
    ],
    { timeout: 60_000 },
  );
}

const config = loadConfig();
const date = process.argv[2] || new Date().toISOString().slice(0, 10);
const dateLabel = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const outputs = config.paths.outputs;
const jobs = [
  { source: path.join(outputs, `weekly-pulse-${date}.md`), target: path.join(outputs, `weekly-pulse-${date}.pdf`), title: "Weekly Product Pulse" },
  { source: path.join(outputs, `fee-explainer-${date}.md`), target: path.join(outputs, `fee-explainer-${date}.pdf`), title: "Customer explainer" },
];

const browser = findBrowser();
const temp = await mkdtemp(path.join(os.tmpdir(), "pulse-pdf-"));
try {
  for (const job of jobs) {
    const markdown = await readFile(job.source, "utf8");
    const htmlFile = path.join(temp, `${path.basename(job.target, ".pdf")}.html`);
    await writeFile(htmlFile, pageHtml(job.title, markdown, dateLabel));
    await rm(job.target, { force: true });
    await printPdf(browser, htmlFile, job.target);
    console.log(`Wrote ${path.relative(process.cwd(), job.target)}`);
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
