import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.mjs";
import { createServer } from "../src/server.mjs";

async function withServer(run) {
  const config = loadConfig({});
  config.paths = { ...config.paths, outputs: await mkdtemp(path.join(os.tmpdir(), "server-test-")) };
  const server = createServer(config);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("the app serves its page and reports status without exposing secrets", async () => {
  await withServer(async (base) => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Weekly product pulse|Groww weekly product pulse/);

    const status = await (await fetch(`${base}/api/status`)).json();
    assert.equal(status.openaiKeyPresent, false);
    assert.equal(status.notionConfigured, false);
    assert.equal(JSON.stringify(status).includes("sk-"), false);
  });
});

test("analysis refuses to run without an OpenAI key", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/run`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /OPENAI_API_KEY/);
  });
});

test("approval without an explicit confirmation is refused", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/proposals/pulse-x/decision`, {
      method: "POST",
      body: JSON.stringify({ decision: "approve", actions: ["gmail-draft"] }),
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /confirmed/);
  });
});

test("unknown routes return 404", async () => {
  await withServer(async (base) => {
    assert.equal((await fetch(`${base}/api/nope`)).status, 404);
  });
});
