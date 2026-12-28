import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const keyFor = (model, text) => createHash("sha256").update(`${model}\u0000${text}`).digest("hex");

async function readCache(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function writeCache(file, cache) {
  const temp = `${file}.tmp`;
  await writeFile(temp, JSON.stringify(cache));
  await rename(temp, file);
}

export async function embedWithCache({ texts, embed, model, cacheDir, chunkSize = 50 }) {
  await mkdir(cacheDir, { recursive: true });
  const file = path.join(cacheDir, "embeddings.json");
  const cache = await readCache(file);
  const keys = texts.map((text) => keyFor(model, text));

  const missing = [];
  const seen = new Set();
  keys.forEach((key, index) => {
    if (!cache[key] && !seen.has(key)) {
      seen.add(key);
      missing.push(index);
    }
  });

  // Embed in chunks and save after each one, so a quota error later does not lose earlier work.
  for (let start = 0; start < missing.length; start += chunkSize) {
    const group = missing.slice(start, start + chunkSize);
    const vectors = await embed(group.map((index) => texts[index]));
    group.forEach((textIndex, position) => {
      cache[keys[textIndex]] = vectors[position];
    });
    await writeCache(file, cache);
  }
  return keys.map((key) => cache[key]);
}
