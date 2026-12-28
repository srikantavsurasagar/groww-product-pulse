import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseUsers } from "./auth.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function loadEnvFile(file = path.join(ROOT, ".env")) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  }
}

const splitList = (value = "") => value.split(",").map((item) => item.trim()).filter(Boolean);
const splitWords = (value, fallback) => (value?.trim() ? value.trim().split(/\s+/) : fallback);

// Presets keep setup short. Any OPENAI_* value in .env overrides the preset.
export const LLM_PRESETS = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
    chatModel: "gpt-6-luna",
    embeddingModel: "text-embedding-3-small",
    embeddingDimensions: null,
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    chatModel: "gemini-3.5-flash-lite",
    embeddingModel: "gemini-embedding-001",
    embeddingDimensions: 768,
  },
  ollama: {
    baseUrl: "http://127.0.0.1:11434/v1",
    chatModel: "qwen3:4b",
    embeddingModel: "nomic-embed-text",
    embeddingDimensions: null,
  },
};

export function loadConfig(env = process.env) {
  if (env === process.env) loadEnvFile();
  const provider = String(env.LLM_PROVIDER || "openai").trim().toLowerCase();
  const preset = LLM_PRESETS[provider];
  if (!preset) {
    throw new Error(`Unknown LLM_PROVIDER "${provider}". Use openai, gemini or ollama.`);
  }
  const dimensions = Number(env.OPENAI_EMBEDDING_DIMENSIONS);
  return {
    root: ROOT,
    host: env.HOST?.trim() || "127.0.0.1",
    port: Number(env.PORT || 4180),
    auth: {
      users: parseUsers(env),
      ttlMs: Math.max(5, Number(env.APP_SESSION_TTL_MINUTES) || 480) * 60_000,
      cookieName: env.APP_SESSION_COOKIE?.trim() || "groww_session",
      secureCookie: env.APP_COOKIE_SECURE === "1",
    },
    openai: {
      provider,
      baseUrl: env.OPENAI_BASE_URL?.trim() || preset.baseUrl,
      apiKey: env.OPENAI_API_KEY || "",
      chatModel: env.OPENAI_CHAT_MODEL?.trim() || preset.chatModel,
      embeddingModel: env.OPENAI_EMBEDDING_MODEL?.trim() || preset.embeddingModel,
      embeddingDimensions: Number.isFinite(dimensions) && dimensions > 0 ? dimensions : preset.embeddingDimensions,
    },
    notion: {
      token: env.NOTION_TOKEN || "",
      parentPageId: env.NOTION_PARENT_PAGE_ID || "",
      command: env.NOTION_MCP_COMMAND || "npx",
      args: splitWords(env.NOTION_MCP_ARGS, ["-y", "@notionhq/notion-mcp-server"]),
    },
    gmail: {
      mcpUrl: env.GMAIL_MCP_URL || "https://gmailmcp.googleapis.com/mcp/v1self",
      stdioCommand: env.GMAIL_MCP_COMMAND || "",
      stdioArgs: splitWords(env.GMAIL_MCP_ARGS, []),
      to: splitList(env.GMAIL_DRAFT_TO),
      secretsFile: path.join(ROOT, ".secrets", "gmail-oauth.json"),
      clientFile: path.join(ROOT, ".secrets", "gmail-client.json"),
    },
    paths: {
      reviews: path.join(ROOT, "data", "reviews.csv"),
      collectionReport: path.join(ROOT, "data", "collection-report.json"),
      officialSources: path.join(ROOT, "data", "official-sources.json"),
      outputs: path.join(ROOT, "outputs"),
      cache: path.join(ROOT, ".cache"),
    },
    analysis: { themeCount: 6, reportedThemes: 5, topThemes: 3, recurringFeeMinimum: 3 },
  };
}
