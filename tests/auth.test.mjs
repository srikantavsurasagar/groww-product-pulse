import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAuthService, hashPassword, isLoopbackHost, parseUsers, verifyPassword } from "../src/auth.mjs";
import { loadConfig } from "../src/config.mjs";
import { createServer } from "../src/server.mjs";
import { readAudit, saveProposal, setLatest } from "../src/approval.mjs";

const MOCK_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "mock-mcp-server.mjs");

test("password hashes are salted scrypt hashes and verify only the right password", () => {
  const first = hashPassword("correct horse battery staple");
  const second = hashPassword("correct horse battery staple");
  assert.match(first, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.notEqual(first, second);
  assert.equal(verifyPassword("correct horse battery staple", first), true);
  assert.equal(verifyPassword("wrong password", first), false);
  assert.equal(verifyPassword("anything", "not-a-hash"), false);
  assert.equal(first.includes("correct horse"), false);
});

test("users are parsed from the single-admin fallback or APP_USERS_JSON with role checks", () => {
  const hash = hashPassword("secret");
  assert.deepEqual(parseUsers({}), []);
  assert.deepEqual(parseUsers({ APP_ADMIN_PASSWORD_HASH: hash }), [{ username: "admin", passwordHash: hash, role: "approver" }]);
  assert.deepEqual(parseUsers({ APP_USERS_JSON: JSON.stringify([{ username: "viewer", passwordHash: hash, role: "viewer" }]) }), [
    { username: "viewer", passwordHash: hash, role: "viewer" },
  ]);
  assert.throws(() => parseUsers({ APP_USERS_JSON: "{}" }), /array/);
  assert.throws(() => parseUsers({ APP_USERS_JSON: JSON.stringify([{ username: "x", passwordHash: hash, role: "admin" }]) }), /role/);
  assert.throws(
    () => parseUsers({ APP_USERS_JSON: JSON.stringify([{ username: "x", passwordHash: hash, role: "viewer" }, { username: "X", passwordHash: hash, role: "viewer" }]) }),
    /Duplicate/,
  );
  assert.throws(() => parseUsers({ APP_ADMIN_PASSWORD_HASH: hash, APP_ADMIN_ROLE: "owner" }), /APP_ADMIN_ROLE/);
});

test("the auth service rate limits repeated failures and expires sessions", async () => {
  const auth = createAuthService({ users: [{ username: "admin", passwordHash: hashPassword("right"), role: "approver" }], ttlMs: 50 });
  for (let i = 0; i < 5; i += 1) {
    const result = auth.login({ username: "admin", password: "wrong", ip: "203.0.113.1" });
    assert.equal(result.ok, false);
    assert.equal(result.rateLimited, false);
  }
  const limited = auth.login({ username: "admin", password: "right", ip: "203.0.113.1" });
  assert.equal(limited.ok, false);
  assert.equal(limited.rateLimited, true);
  assert.ok(limited.retryAfterMs > 0);

  const otherIp = auth.login({ username: "admin", password: "right", ip: "203.0.113.2" });
  assert.equal(otherIp.ok, true);
  assert.equal(auth.verify(otherIp.session.token).username, "admin");
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("0.0.0.0"), false);
  auth.logout(otherIp.session.token);
  assert.equal(auth.verify(otherIp.session.token), null);

  const shortLived = auth.login({ username: "admin", password: "right", ip: "203.0.113.3" });
  assert.equal(shortLived.ok, true);
  assert.equal(auth.verify(shortLived.session.token).username, "admin");
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(auth.verify(shortLived.session.token), null);
});

async function withProtectedServer(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "auth-server-test-"));
  const outputs = path.join(dir, "outputs");
  const logFile = path.join(dir, "mcp-calls.jsonl");
  process.env.MOCK_MCP_LOG = logFile;

  const config = loadConfig({});
  config.paths = { ...config.paths, outputs };
  config.auth = {
    users: [
      { username: "approver", passwordHash: hashPassword("approver-pass"), role: "approver" },
      { username: "viewer", passwordHash: hashPassword("viewer-pass"), role: "viewer" },
    ],
    ttlMs: 60_000,
    cookieName: "groww_session",
    secureCookie: false,
  };
  config.notion = { ...config.notion, token: "test-token", parentPageId: "page-123", command: process.execPath, args: [MOCK_SERVER] };
  config.gmail = { ...config.gmail, stdioCommand: process.execPath, stdioArgs: [MOCK_SERVER], to: [] };

  const proposal = {
    id: "pulse-auth-1",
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

  const server = createServer(config);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ base, outputs, logFile });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function login(base, username, password) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const body = await response.json();
  const raw = response.headers.getSetCookie?.()[0] ?? response.headers.get("set-cookie") ?? "";
  return { response, body, cookie: raw.split(";")[0] };
}

test("protected approval API requires sign-in, role, CSRF and records the signed-in actor", async () => {
  await withProtectedServer(async ({ base, outputs, logFile }) => {
    assert.equal((await fetch(`${base}/api/proposal`)).status, 401);
    assert.equal((await fetch(`${base}/api/status`)).status, 401);
    assert.equal((await fetch(`${base}/api/audit`)).status, 401);
    const session = await (await fetch(`${base}/api/auth/session`)).json();
    assert.equal(session.authEnabled, true);
    assert.equal(session.authenticated, false);

    const bad = await login(base, "approver", "wrong-password");
    assert.equal(bad.response.status, 401);
    assert.equal(bad.cookie, "");

    const viewer = await login(base, "viewer", "viewer-pass");
    assert.equal(viewer.response.status, 200);
    assert.equal(viewer.body.user.role, "viewer");
    assert.match(viewer.cookie, /^groww_session=/);
    const viewerProposal = await fetch(`${base}/api/proposal`, { headers: { Cookie: viewer.cookie } });
    assert.equal(viewerProposal.status, 200);
    const viewerDecision = await fetch(`${base}/api/proposals/pulse-auth-1/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: viewer.cookie, "X-CSRF-Token": viewer.body.csrfToken },
      body: JSON.stringify({ decision: "reject", actions: ["gmail-draft"], confirm: true }),
    });
    assert.equal(viewerDecision.status, 403);
    assert.match((await viewerDecision.json()).error, /view-only/);

    const approver = await login(base, "approver", "approver-pass");
    assert.equal(approver.response.status, 200);
    assert.equal(approver.body.user.role, "approver");
    assert.match(approver.response.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
    const csrf = approver.body.csrfToken;
    assert.ok(csrf);

    const noCsrf = await fetch(`${base}/api/proposals/pulse-auth-1/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: approver.cookie },
      body: JSON.stringify({ decision: "reject", actions: ["gmail-draft"], confirm: true }),
    });
    assert.equal(noCsrf.status, 403);
    assert.match((await noCsrf.json()).error, /CSRF/);

    const wrongCsrf = await fetch(`${base}/api/proposals/pulse-auth-1/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: approver.cookie, "X-CSRF-Token": "wrong" },
      body: JSON.stringify({ decision: "reject", actions: ["gmail-draft"], confirm: true }),
    });
    assert.equal(wrongCsrf.status, 403);

    const rejected = await fetch(`${base}/api/proposals/pulse-auth-1/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: approver.cookie, "X-CSRF-Token": csrf },
      body: JSON.stringify({ decision: "reject", actions: ["gmail-draft"], confirm: true }),
    });
    assert.equal(rejected.status, 200);
    const rejectedBody = await rejected.json();
    assert.equal(rejectedBody.proposal.actions[1].status, "rejected");
    assert.equal(rejectedBody.proposal.actions[1].decidedBy, "approver");

    const approved = await fetch(`${base}/api/proposals/pulse-auth-1/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: approver.cookie, "X-CSRF-Token": csrf },
      body: JSON.stringify({ decision: "approve", actions: ["notion-append"], confirm: true }),
    });
    assert.equal(approved.status, 200);
    const approvedBody = await approved.json();
    assert.equal(approvedBody.proposal.actions[0].status, "done");
    assert.equal(approvedBody.proposal.actions[0].decidedBy, "approver");
    assert.equal(approvedBody.proposal.status, "closed");

    const audit = await readAudit(outputs);
    assert.deepEqual(
      audit.map((entry) => [entry.event, entry.actor, entry.actionId]),
      [
        ["rejected", "approver", "gmail-draft"],
        ["approved", "approver", "notion-append"],
        ["executed", "approver", "notion-append"],
      ],
    );

    const logoutWithoutCsrf = await fetch(`${base}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: approver.cookie },
    });
    assert.equal(logoutWithoutCsrf.status, 403);
    const logout = await fetch(`${base}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: approver.cookie, "X-CSRF-Token": csrf },
    });
    assert.equal(logout.status, 200);
    assert.equal((await fetch(`${base}/api/proposal`, { headers: { Cookie: approver.cookie } })).status, 401);
  });
});
