import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createLlmClient, isHostedOpenAi, normaliseBaseUrl } from "../src/llm.mjs";
import { loadConfig, LLM_PRESETS } from "../src/config.mjs";

async function startServer(t, handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    requests.push({ url: req.url, headers: req.headers, body });
    const reply = handler(req.url, body, requests.length);
    if (reply && typeof reply === "object" && "status" in reply && "body" in reply) {
      res.writeHead(reply.status, { "Content-Type": "application/json", ...(reply.headers ?? {}) });
      res.end(JSON.stringify(reply.body));
    } else {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

test("a compatible provider uses chat completions with JSON mode", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({
    choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
  }));
  const llm = createLlmClient({ baseUrl, chatModel: "test-chat", embeddingModel: "test-embed" });

  assert.deepEqual(await llm.json({ task: "demo", system: "Be brief.", user: "Say ok." }), { ok: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/v1/chat/completions");
  assert.equal(requests[0].headers.authorization, undefined);
  assert.deepEqual(requests[0].body.response_format, { type: "json_object" });
  assert.deepEqual(requests[0].body.messages, [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Say ok." },
  ]);
});

test("embeddings are batched, ordered by index and sent with dimensions", async (t) => {
  const { baseUrl, requests } = await startServer(t, (_url, body) => ({
    // Return in reverse to prove the client re-orders by index.
    data: body.input
      .map((text, index) => ({ index, embedding: [index, text.length] }))
      .reverse(),
  }));
  const llm = createLlmClient({
    baseUrl,
    chatModel: "test-chat",
    embeddingModel: "test-embed",
    embeddingDimensions: 768,
    embedWindowMs: 80,
  });
  const texts = Array.from({ length: 101 }, (_, index) => `review ${index}`);

  const vectors = await llm.embed(texts);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body.input.length, 100);
  assert.equal(requests[1].body.input.length, 1);
  assert.equal(requests[0].body.dimensions, 768);
  assert.equal(vectors.length, 101);
  assert.deepEqual(vectors[0], [0, "review 0".length]);
  assert.deepEqual(vectors[99], [99, "review 99".length]);
  assert.deepEqual(vectors[100], [0, "review 100".length]);
});

test("the OpenAI path still uses the Responses API and requires a key", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({ output_text: JSON.stringify({ ok: true }) }));
  const local = createLlmClient({ baseUrl, apiStyle: "responses", chatModel: "test-chat", embeddingModel: "test-embed", apiKey: "test-key" });

  assert.deepEqual(await local.json({ task: "demo", system: "Be brief.", user: "Say ok." }), { ok: true });
  assert.equal(requests[0].url, "/v1/responses");
  assert.deepEqual(requests[0].body.text, { format: { type: "json_object" } });

  assert.throws(
    () => createLlmClient({ baseUrl: "https://api.openai.com/v1", chatModel: "x", embeddingModel: "y" }),
    /OPENAI_API_KEY/,
  );
});

test("a rate-limit reply is retried after the server's delay", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => {
    if (requests.length === 1) {
      return { status: 429, body: { error: { message: "slow down", details: [{ retryDelay: "0.05s" }] } } };
    }
    return { choices: [{ message: { content: JSON.stringify({ ok: true }) } }] };
  });
  const llm = createLlmClient({ baseUrl, chatModel: "test-chat", embeddingModel: "test-embed" });
  const started = Date.now();
  const result = await llm.json({ task: "retry", system: "Be brief.", user: "Say ok." });
  assert.deepEqual(result, { ok: true });
  assert.equal(requests.length, 2);
  assert.ok(Date.now() - started >= 40);
});

test("a daily quota error is not retried", async (t) => {
  const { baseUrl, requests } = await startServer(t, () => ({
    status: 429,
    body: {
      error: {
        message: "daily quota reached",
        details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }],
      },
    },
  }));
  const llm = createLlmClient({ baseUrl, chatModel: "test-chat", embeddingModel: "test-embed" });
  await assert.rejects(() => llm.json({ task: "quota", system: "Be brief.", user: "Say ok." }), /daily quota reached/);
  assert.equal(requests.length, 1);
});

test("embedding requests are paced to the per-minute text budget", async (t) => {
  const { baseUrl, requests } = await startServer(t, (_url, body) => ({
    data: body.input.map((text, index) => ({ index, embedding: [index, text.length] })),
  }));
  const llm = createLlmClient({
    baseUrl,
    chatModel: "test-chat",
    embeddingModel: "test-embed",
    embeddingDimensions: 768,
    embedTextsPerMinute: 2,
    embedWindowMs: 150,
  });
  const started = Date.now();
  const vectors = await llm.embed(["a", "bb", "ccc"]);
  const elapsed = Date.now() - started;
  assert.equal(vectors.length, 3);
  assert.deepEqual(requests.map((request) => request.body.input.length), [2, 1]);
  assert.ok(elapsed >= 120, `expected a pacing wait, got ${elapsed}ms`);
});

test("base URL helpers handle hosted OpenAI and trailing slashes", () => {
  assert.equal(normaliseBaseUrl("http://localhost:11434/v1/"), "http://localhost:11434/v1");
  assert.equal(isHostedOpenAi("https://api.openai.com/v1"), true);
  assert.equal(isHostedOpenAi("https://generativelanguage.googleapis.com/v1beta/openai"), false);
  assert.equal(isHostedOpenAi("http://127.0.0.1:11434/v1"), false);
});

test("config presets switch provider without repeating model names", () => {
  const gemini = loadConfig({ LLM_PROVIDER: "gemini", OPENAI_API_KEY: "test-key" });
  assert.equal(gemini.openai.provider, "gemini");
  assert.equal(gemini.openai.baseUrl, LLM_PRESETS.gemini.baseUrl);
  assert.equal(gemini.openai.chatModel, LLM_PRESETS.gemini.chatModel);
  assert.equal(gemini.openai.embeddingDimensions, 768);

  const ollama = loadConfig({ LLM_PROVIDER: "ollama" });
  assert.equal(ollama.openai.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(ollama.openai.apiKey, "");

  const overridden = loadConfig({ LLM_PROVIDER: "gemini", OPENAI_CHAT_MODEL: "custom-model" });
  assert.equal(overridden.openai.chatModel, "custom-model");

  const fallback = loadConfig({});
  assert.equal(fallback.openai.provider, "openai");
  assert.equal(fallback.openai.baseUrl, "https://api.openai.com/v1");

  assert.throws(() => loadConfig({ LLM_PROVIDER: "unknown" }), /Unknown LLM_PROVIDER/);
});
