import { readLatestReport } from "../src/report-store.mjs";

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  try {
    const report = await readLatestReport();
    if (!report) return sendJson(res, 404, { error: "No live report has been saved yet." });
    return sendJson(res, 200, { ok: true, report });
  } catch (error) {
    console.error("latest report read failed:", error?.message || error);
    return sendJson(res, 503, { error: "The latest report is temporarily unavailable." });
  }
}
