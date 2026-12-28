import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.mjs";
import { callMcpTool } from "../src/mcp.mjs";
import { decideProposal, HttpError, loadProposal, readAudit, saveProposal, setLatest } from "../src/approval.mjs";

const MOCK_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "mock-mcp-server.mjs");

async function setupProposal() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "approval-test-"));
  const outputs = path.join(dir, "outputs");
  const logFile = path.join(dir, "mcp-calls.jsonl");
  process.env.MOCK_MCP_LOG = logFile;

  const config = loadConfig({});
  config.notion = { ...config.notion, token: "test-token", parentPageId: "page-123", command: process.execPath, args: [MOCK_SERVER] };
  config.gmail = { ...config.gmail, stdioCommand: process.execPath, stdioArgs: [MOCK_SERVER], to: [] };

  const proposal = {
    id: "pulse-test-1",
    status: "pending",
    actions: [
      {
        id: "notion-append",
        server: "notion",
        tool: "API-patch-block-children",
        label: "Append entry to Notes",
        status: "pending",
        arguments: { block_id: "page-123", children: [{ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: "hello" } }] } }] },
      },
      {
        id: "gmail-draft",
        server: "gmail",
        tool: "create_draft",
        label: "Create email draft",
        status: "pending",
        arguments: { to: [], subject: "Subject", body: "Body" },
      },
    ],
  };
  await saveProposal(outputs, proposal);
  await setLatest(outputs, proposal.id);
  return { config, outputs, logFile };
}

const execute = (config) => (action) => callMcpTool({ server: action.server, tool: action.tool, args: action.arguments, config }).then((result) => ({ summary: result.text }));

const callsIn = async (logFile) => {
  try {
    return (await readFile(logFile, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};

test("the MCP client refuses any tool outside the allowlist before connecting", async () => {
  const { config } = await setupProposal();
  await assert.rejects(callMcpTool({ server: "gmail", tool: "send_message", args: {}, config }), /not an allowed action/);
  await assert.rejects(callMcpTool({ server: "notion", tool: "API-delete-a-block", args: {}, config }), /not an allowed action/);
});

test("approving one action runs only that action, once, and records it in the audit log", async () => {
  const { config, outputs, logFile } = await setupProposal();

  const afterApprove = await decideProposal({ outputsDir: outputs, proposalId: "pulse-test-1", decision: "approve", actionIds: ["notion-append"], execute: execute(config) });
  assert.equal(afterApprove.actions[0].status, "done");
  assert.match(afterApprove.actions[0].result.summary, /"object":"list"/);
  assert.equal(afterApprove.actions[1].status, "pending");

  const again = await decideProposal({ outputsDir: outputs, proposalId: "pulse-test-1", decision: "approve", actionIds: ["notion-append"], execute: execute(config) });
  assert.equal(again.actions[0].status, "done");

  const calls = await callsIn(logFile);
  assert.deepEqual(calls.map((call) => call.name), ["API-patch-block-children"]);

  const events = (await readAudit(outputs)).map((entry) => entry.event);
  assert.deepEqual(events, ["approved", "executed"]);
});

test("an API error returned as ordinary content is not reported as success", async () => {
  const { config, outputs } = await setupProposal();
  const proposal = await loadProposal(outputs, "pulse-test-1");
  proposal.actions[0].arguments.block_id = "page-expired";
  await saveProposal(outputs, proposal);
  const result = await decideProposal({ outputsDir: outputs, proposalId: "pulse-test-1", decision: "approve", actionIds: ["notion-append"], execute: execute(config) });
  assert.equal(result.actions[0].status, "failed");
  assert.match(result.actions[0].error, /API token is invalid/);
});

test("rejecting an action never calls its MCP server", async () => {
  const { config, outputs, logFile } = await setupProposal();
  const rejected = await decideProposal({ outputsDir: outputs, proposalId: "pulse-test-1", decision: "reject", actionIds: ["gmail-draft"], execute: execute(config) });
  assert.equal(rejected.actions[1].status, "rejected");
  assert.equal((await callsIn(logFile)).length, 0);
});

test("a failed MCP call is recorded as failed and does not block the other action", async () => {
  const { config, outputs } = await setupProposal();
  config.notion.token = "";
  const result = await decideProposal({
    outputsDir: outputs,
    proposalId: "pulse-test-1",
    decision: "approve",
    actionIds: ["notion-append", "gmail-draft"],
    execute: execute(config),
  });
  assert.equal(result.actions[0].status, "failed");
  assert.match(result.actions[0].error, /NOTION_TOKEN is not set/);
  assert.equal(result.actions[1].status, "done");
  assert.equal(result.status, "closed");
});

test("the Gmail draft is created by the MCP server and nothing is sent", async () => {
  const { config, outputs, logFile } = await setupProposal();
  const result = await decideProposal({ outputsDir: outputs, proposalId: "pulse-test-1", decision: "approve", actionIds: ["gmail-draft"], execute: execute(config) });
  assert.equal(result.actions[1].status, "done");
  assert.match(result.actions[1].result.summary, /draft-mock-1/);
  const calls = await callsIn(logFile);
  assert.deepEqual(calls.map((call) => call.name), ["create_draft"]);
  assert.ok(!calls.some((call) => call.name === "send_message"));
});

test("unknown proposals and empty approvals are rejected with a clear status", async () => {
  const { config, outputs } = await setupProposal();
  await assert.rejects(decideProposal({ outputsDir: outputs, proposalId: "missing", decision: "approve", actionIds: ["gmail-draft"], execute: execute(config) }), (error) => error instanceof HttpError && error.status === 404);
  await assert.rejects(decideProposal({ outputsDir: outputs, proposalId: "pulse-test-1", decision: "approve", actionIds: [], execute: execute(config) }), (error) => error.status === 400);
  const stored = await loadProposal(outputs, "pulse-test-1");
  assert.equal(stored.actions[0].status, "pending");
});
