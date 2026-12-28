import { readFile } from "node:fs/promises";
import { cosine } from "./math.mjs";
import { embedWithCache } from "./embeddings.mjs";

export async function loadOfficialSources(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: "-", mdash: "-", hellip: "..." };

export function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|table|ul|ol)\s*>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

export function chunkText(text, size = 900, overlap = 150) {
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end);
      if (space > start + size / 2) end = space;
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

export async function fetchPage(url, { timeoutMs = 20_000 } = {}) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; groww-product-pulse/1.0; research prototype)",
      Accept: "text/html,application/xhtml+xml",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

export async function buildSourceIndex({ sources, llm, fetchPage: fetchPageImpl = fetchPage, cacheDir, now = new Date() }) {
  const pages = [];
  for (const source of sources) {
    try {
      const text = htmlToText(await fetchPageImpl(source.url));
      if (text.length < 400) throw new Error(`only ${text.length} characters of text found`);
      pages.push({ source, ok: true, checkedAt: now.toISOString(), chars: text.length, text });
    } catch (error) {
      pages.push({ source, ok: false, checkedAt: now.toISOString(), error: error.message });
    }
  }

  const chunks = [];
  for (const page of pages.filter((item) => item.ok)) {
    chunkText(page.text).forEach((text, index) => {
      chunks.push({
        sourceId: page.source.id,
        role: page.source.role,
        url: page.source.url,
        title: page.source.title,
        publisher: page.source.publisher,
        index,
        text,
      });
    });
  }

  const vectors = await embedWithCache({
    texts: chunks.map((chunk) => chunk.text),
    embed: llm.embed,
    model: llm.embeddingCacheKey ?? llm.embeddingModel,
    cacheDir,
  });
  chunks.forEach((chunk, index) => {
    chunk.vector = vectors[index];
  });

  return {
    pages: pages.map(({ text, ...rest }) => rest),
    chunks,
  };
}

// Chunks overlap their neighbours, so skip a chunk that sits next to one already picked from the same page.
export function retrieve(chunks, queryVector, k = 8) {
  const ranked = chunks
    .map((chunk) => ({ ...chunk, score: cosine(chunk.vector, queryVector) }))
    .sort((a, b) => b.score - a.score);
  const picked = [];
  for (const chunk of ranked) {
    if (picked.length >= k) break;
    const repeatsNeighbour = picked.some((other) => other.sourceId === chunk.sourceId && Math.abs(other.index - chunk.index) <= 1);
    if (!repeatsNeighbour) picked.push(chunk);
  }
  return picked;
}
