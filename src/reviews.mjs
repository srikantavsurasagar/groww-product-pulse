import { readFile } from "node:fs/promises";
import { parseCsv } from "./csv.mjs";

export const cleanText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

export const SOURCE_LABELS = { app_store: "App Store", play_store: "Google Play" };

export async function loadReviews(file) {
  const rows = parseCsv(await readFile(file, "utf8"));
  return rows
    .map((row) => ({
      id: row.review_id,
      source: row.source,
      date: row.date,
      rating: Number(row.rating),
      title: cleanText(row.title),
      text: cleanText(row.text),
    }))
    .filter((review) => review.id && review.text.length > 0);
}

export const embeddingInput = (review) => (review.title ? `${review.title}. ${review.text}` : review.text);

export function isVerbatimQuote(quote, text) {
  const needle = cleanText(quote);
  return needle.length >= 20 && cleanText(text).includes(needle);
}

export function isSafeToQuote(text) {
  return !/[\w.+-]+@[\w-]+\.[\w.-]+/.test(text) && !/\d{10,}/.test(text);
}
