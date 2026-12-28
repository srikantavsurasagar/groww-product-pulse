import { del, list, put } from "@vercel/blob";

const REPORT_PREFIX = "reports/latest-";
const KEEP_REPORTS = 10;
const LOCK_PATH = "reports/run.lock";
const LOCK_STALE_MS = 5 * 60_000;

function blobOptions(extra = {}) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error("BLOB_READ_WRITE_TOKEN is not configured");
  return { token, ...extra };
}

// Each report gets its own immutable path, so a CDN never serves a stale copy after an overwrite.
// The newest one (by upload time) is the latest report.
async function listReports() {
  const found = [];
  let cursor;
  do {
    const page = await list({ prefix: REPORT_PREFIX, limit: 1000, cursor, ...blobOptions() });
    found.push(...page.blobs.filter((item) => item.pathname.endsWith(".json")));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return found.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
}

export async function saveLatestReport(report) {
  const saved = await put(`${REPORT_PREFIX}${report.proposalId}-${Date.now()}.json`, `${JSON.stringify(report)}\n`, {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: false,
    contentType: "application/json",
    cacheControlMaxAge: 31_536_000,
    ...blobOptions(),
  });
  const reports = await listReports();
  const stale = reports.slice(KEEP_REPORTS).map((item) => item.url);
  if (stale.length) await del(stale, blobOptions()).catch(() => {});
  return saved;
}

export async function readLatestReport() {
  const [newest] = await listReports();
  if (!newest) return null;
  const response = await fetch(newest.url, { cache: "no-store" });
  if (!response.ok) throw new Error(`Could not read the latest report (HTTP ${response.status})`);
  return response.json();
}

export async function uploadReportArtifact(pathname, body, contentType) {
  return put(pathname, body, {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType,
    ...blobOptions(),
  });
}

export async function acquireRunLock() {
  const result = await list({ prefix: LOCK_PATH, limit: 10, ...blobOptions() });
  const existing = result.blobs.find((item) => item.pathname === LOCK_PATH);
  if (existing) {
    const ageMs = Date.now() - new Date(existing.uploadedAt).getTime();
    if (Number.isFinite(ageMs) && ageMs < LOCK_STALE_MS) {
      return { acquired: false, reason: "running", ageMs };
    }
    await del(existing.url, blobOptions());
  }
  try {
    const lock = await put(LOCK_PATH, JSON.stringify({ lockedAt: new Date().toISOString() }), {
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: "application/json",
      cacheControlMaxAge: 60,
      ...blobOptions(),
    });
    return { acquired: true, url: lock.url };
  } catch (error) {
    if (/already exists|overwrite|conflict/i.test(String(error?.message))) {
      return { acquired: false, reason: "running" };
    }
    throw error;
  }
}

export async function releaseRunLock(url) {
  try {
    await del(url, blobOptions());
  } catch (error) {
    // The lock also expires after five minutes, but log so a stuck lock is visible.
    console.error("run lock release failed:", error?.message || error);
  }
}
