const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function normaliseBaseUrl(value) {
  return String(value || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

export function isHostedOpenAi(baseUrl) {
  try {
    return /(^|\.)api\.openai\.com$/i.test(new URL(normaliseBaseUrl(baseUrl)).hostname);
  } catch {
    return false;
  }
}

function parseFailure(detail) {
  try {
    const parsed = JSON.parse(detail);
    const error = parsed?.error ?? {};
    let retryMs = null;
    let dailyQuota = false;
    for (const item of error.details ?? []) {
      if (typeof item?.retryDelay === "string") {
        const seconds = Number.parseFloat(item.retryDelay);
        if (Number.isFinite(seconds)) retryMs = seconds * 1000;
      }
      for (const violation of item?.violations ?? []) {
        if (typeof violation?.quotaId === "string" && /PerDay/i.test(violation.quotaId)) dailyQuota = true;
      }
    }
    return {
      message: typeof error.message === "string" ? error.message : detail.slice(0, 400),
      retryMs,
      dailyQuota,
    };
  } catch {
    return { message: detail.slice(0, 400), retryMs: null, dailyQuota: false };
  }
}

async function postJson({ baseUrl, apiKey, endpoint, body, attempt = 1, maxAttempts = 6 }) {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method: "POST",
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  if (response.ok) return response.json();

  const detail = await response.text();
  const failure = parseFailure(detail);
  const headerRetry = Number(response.headers.get("retry-after"));
  const retryMs =
    failure.retryMs ?? (Number.isFinite(headerRetry) && headerRetry > 0 ? headerRetry * 1000 : null);
  if (RETRYABLE_STATUS.has(response.status) && attempt < maxAttempts && !failure.dailyQuota) {
    // Bursts of 503s on the free tier can last a minute, so allow up to ~90 seconds of retries.
    const backoff = Math.min(4000 * 2 ** (attempt - 1), 30_000);
    const delay = retryMs != null ? Math.min(retryMs + 500, 65_000) : backoff + Math.floor(Math.random() * 1000);
    await sleep(delay);
    return postJson({ baseUrl, apiKey, endpoint, body, attempt: attempt + 1, maxAttempts });
  }
  throw new Error(`Model API ${endpoint} returned HTTP ${response.status}: ${failure.message}`);
}

export function extractChatText(response) {
  const content = response?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => part?.text ?? "").join("");
  return "";
}

export function extractOutputText(response) {
  if (typeof response.output_text === "string") return response.output_text;
  const chat = extractChatText(response);
  if (chat) return chat;
  return (response.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text)
    .join("");
}

// Keep each request under the text and character limits.
function buildEmbeddingBatches(texts, { maxTexts, maxChars }) {
  const batches = [];
  let current = [];
  let chars = 0;
  for (const text of texts) {
    const length = String(text).length;
    if (current.length && (current.length >= maxTexts || chars + length > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(text);
    chars += length;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function createLlmClient({
  apiKey,
  chatModel,
  embeddingModel,
  baseUrl = DEFAULT_BASE_URL,
  embeddingDimensions = null,
  apiStyle = null,
  embedTextsPerMinute = 100,
  embedWindowMs = 61_000,
}) {
  const api = normaliseBaseUrl(baseUrl);
  const hostedOpenAi = isHostedOpenAi(api);
  if (hostedOpenAi && !apiKey) {
    throw new Error("OPENAI_API_KEY is not set. Add it to groww-product-pulse/.env first.");
  }
  // OpenAI keeps its Responses API; compatible providers (Gemini, Ollama) use Chat Completions.
  const style = apiStyle || (hostedOpenAi ? "responses" : "chat");

  // Gemini's free tier counts each input text against a per-minute quota. Pace requests locally.
  // OpenAI is left unpaced because its limits count requests and depend on the paid tier.
  let windowStart = 0;
  let windowTexts = 0;
  async function waitForEmbeddingBudget(count) {
    if (hostedOpenAi) return;
    const now = Date.now();
    if (now - windowStart >= embedWindowMs) {
      windowStart = now;
      windowTexts = 0;
    }
    if (windowTexts + count > embedTextsPerMinute) {
      const waitMs = embedWindowMs - (now - windowStart);
      if (waitMs > 0) await sleep(waitMs);
      windowStart = Date.now();
      windowTexts = 0;
    }
    windowTexts += count;
  }

  return {
    chatModel,
    embeddingModel,
    baseUrl: api,
    apiStyle: style,
    // Include the endpoint and dimensions so a provider switch cannot reuse incompatible vectors.
    embeddingCacheKey: `${api}|${embeddingModel}|${embeddingDimensions ?? "default"}`,
    async embed(texts) {
      const vectors = [];
      const batches = buildEmbeddingBatches(
        texts,
        hostedOpenAi
          ? { maxTexts: 100, maxChars: Infinity }
          : { maxTexts: Math.min(100, embedTextsPerMinute), maxChars: 24_000 },
      );
      for (const batch of batches) {
        await waitForEmbeddingBudget(batch.length);
        const body = { model: embeddingModel, input: batch };
        if (embeddingDimensions) body.dimensions = embeddingDimensions;
        let response;
        try {
          response = await postJson({ baseUrl: api, apiKey, endpoint: "/embeddings", body });
        } catch (error) {
          // Start a fresh local window after a quota rejection so later calls wait again.
          if (/HTTP 429/.test(error.message)) {
            windowStart = Date.now();
            windowTexts = 0;
          }
          throw error;
        }
        const data = Array.isArray(response.data) ? response.data : [];
        if (data.length !== batch.length) throw new Error("The model returned fewer embeddings than requested");
        const ordered = data.every((item) => Number.isInteger(item.index))
          ? [...data].sort((a, b) => a.index - b.index)
          : data;
        vectors.push(...ordered.map((item) => item.embedding));
      }
      return vectors;
    },
    async json(args, attempt = 1) {
      const { task, system, user } = args;
      const response =
        style === "responses"
          ? await postJson({
              baseUrl: api,
              apiKey,
              endpoint: "/responses",
              body: {
                model: chatModel,
                input: [
                  { role: "system", content: system },
                  { role: "user", content: user },
                ],
                text: { format: { type: "json_object" } },
              },
            })
          : await postJson({
              baseUrl: api,
              apiKey,
              endpoint: "/chat/completions",
              body: {
                model: chatModel,
                messages: [
                  { role: "system", content: system },
                  { role: "user", content: user },
                ],
                response_format: { type: "json_object" },
                temperature: 0.2,
              },
            });
      const text = style === "responses" ? extractOutputText(response) : extractChatText(response);
      if (!text.trim()) throw new Error(`Model returned an empty reply for ${task}`);
      try {
        return JSON.parse(text);
      } catch {
        // Free-tier models occasionally return malformed JSON. A fresh request usually succeeds.
        if (attempt < 3) return this.json(args, attempt + 1);
        throw new Error(`Model returned invalid JSON for ${task}: ${text.slice(0, 200)}`);
      }
    },
  };
}

// Backwards-compatible name for the OpenAI-only client.
export const createOpenAiClient = createLlmClient;
