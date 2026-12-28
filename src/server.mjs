import http from "node:http";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, ROOT } from "./config.mjs";
import { createAuthService, isLoopbackHost } from "./auth.mjs";
import { createLlmClient, isHostedOpenAi } from "./llm.mjs";
import { runPipeline } from "./pipeline.mjs";
import { decideProposal, HttpError, loadProposal, readAudit } from "./approval.mjs";
import { callMcpTool } from "./mcp.mjs";

const PUBLIC_DIR = path.join(ROOT, "public");
const PUBLIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
};

const exists = (file) => access(file).then(() => true, () => false);
const llmReady = (config) => !isHostedOpenAi(config.openai.baseUrl) || Boolean(config.openai.apiKey);

async function status(config, authEnabled) {
  return {
    authEnabled,
    llmReady: llmReady(config),
    llmProvider: config.openai.provider,
    llmBaseUrl: config.openai.baseUrl,
    openaiKeyPresent: Boolean(config.openai.apiKey),
    models: { chat: config.openai.chatModel, embedding: config.openai.embeddingModel },
    notionConfigured: Boolean(config.notion.token && config.notion.parentPageId),
    gmailAuthorised: Boolean(config.gmail.stdioCommand) || (await exists(config.gmail.secretsFile)),
    gmailRecipients: config.gmail.to.length,
    reviewsFile: path.relative(ROOT, config.paths.reviews),
  };
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw new HttpError(413, "Request body is too large");
    chunks.push(chunk);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
  } catch {
    throw new HttpError(400, "Request body must be JSON");
  }
}

function parseCookies(req) {
  const header = req.headers.cookie;
  if (!header) return {};
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return index === -1 ? [part, ""] : [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      }),
  );
}

function sessionCookie(name, value, { maxAgeSeconds, secure }) {
  return `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

async function executeAction(action, config) {
  const result = await callMcpTool({ server: action.server, tool: action.tool, args: action.arguments, config });
  return { summary: result.text.slice(0, 1000) };
}

export function createServer(config) {
  let pipelineRunning = false;
  const authConfig = config.auth ?? { users: [], ttlMs: 8 * 60 * 60 * 1000, cookieName: "groww_session", secureCookie: false };
  const auth = createAuthService({ users: authConfig.users, ttlMs: authConfig.ttlMs });
  const authEnabled = auth.enabled;
  const cookieName = authConfig.cookieName || "groww_session";

  const secureRequest = (req) => Boolean(authConfig.secureCookie) || req.headers["x-forwarded-proto"] === "https";
  const sessionFrom = (req) => {
    const token = parseCookies(req)[cookieName];
    const session = auth.verify(token);
    return session ? { ...session, token } : null;
  };
  const requireUser = (req) => {
    if (!authEnabled) return { username: "local-user", role: "approver", csrfToken: null, local: true };
    const session = sessionFrom(req);
    if (!session) throw new HttpError(401, "Sign in required");
    return session;
  };
  const requireApprover = (session) => {
    if (session.role !== "approver") throw new HttpError(403, "Your account has view-only access");
  };
  const requireCsrf = (req, session) => {
    if (!authEnabled) return;
    const token = req.headers["x-csrf-token"];
    if (!token || token !== session.csrfToken) throw new HttpError(403, "Missing or invalid CSRF token");
  };
  const sessionBody = (session) => ({
    authEnabled,
    authenticated: Boolean(session),
    user: session ? { username: session.username, role: session.role } : null,
    csrfToken: session?.csrfToken ?? null,
    expiresAt: session ? new Date(session.expiresAt).toISOString() : null,
  });

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && PUBLIC_FILES[url.pathname]) {
        const { file, type } = PUBLIC_FILES[url.pathname];
        res.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'" });
        res.end(await readFile(path.join(PUBLIC_DIR, file)));
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/auth/session") {
        return sendJson(res, 200, sessionBody(sessionFrom(req)));
      }

      if (req.method === "POST" && url.pathname === "/api/auth/login") {
        if (!authEnabled) throw new HttpError(400, "Authentication is not configured. Set APP_ADMIN_PASSWORD_HASH or APP_USERS_JSON first.");
        const body = await readJsonBody(req);
        const username = String(body.username ?? "").trim();
        const password = String(body.password ?? "");
        if (!username || !password) throw new HttpError(400, "Username and password are required");
        const result = auth.login({ username, password, ip: req.socket.remoteAddress ?? "unknown" });
        if (result.rateLimited) {
          const seconds = Math.ceil(result.retryAfterMs / 1000);
          res.setHeader("Retry-After", String(seconds));
          throw new HttpError(429, `Too many sign-in attempts. Try again in ${seconds} seconds.`);
        }
        if (!result.ok) throw new HttpError(401, "Invalid username or password");
        res.setHeader(
          "Set-Cookie",
          sessionCookie(cookieName, result.session.token, { maxAgeSeconds: Math.floor(auth.ttlMs / 1000), secure: secureRequest(req) }),
        );
        return sendJson(res, 200, sessionBody(result.session));
      }

      if (req.method === "POST" && url.pathname === "/api/auth/logout") {
        const session = sessionFrom(req);
        if (session) {
          requireCsrf(req, session);
          auth.logout(session.token);
        }
        res.setHeader("Set-Cookie", sessionCookie(cookieName, "", { maxAgeSeconds: 0, secure: secureRequest(req) }));
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "GET" && url.pathname === "/api/status") {
        requireUser(req);
        return sendJson(res, 200, await status(config, authEnabled));
      }

      if (req.method === "GET" && url.pathname === "/api/proposal") {
        requireUser(req);
        return sendJson(res, 200, { proposal: await loadProposal(config.paths.outputs) });
      }

      if (req.method === "GET" && url.pathname === "/api/audit") {
        requireUser(req);
        return sendJson(res, 200, { entries: await readAudit(config.paths.outputs) });
      }

      if (req.method === "POST" && url.pathname === "/api/run") {
        const session = requireUser(req);
        requireApprover(session);
        requireCsrf(req, session);
        if (pipelineRunning) throw new HttpError(409, "The analysis is already running");
        if (!llmReady(config)) throw new HttpError(400, "OPENAI_API_KEY is not set. Add it to .env and restart the app.");
        pipelineRunning = true;
        try {
          const { proposal, analysis } = await runPipeline({ config, llm: createLlmClient(config.openai) });
          return sendJson(res, 200, { proposal, reviews: analysis.corpus.total, pulseWords: analysis.pulseWords });
        } finally {
          pipelineRunning = false;
        }
      }

      const decision = url.pathname.match(/^\/api\/proposals\/([^/]+)\/decision$/);
      if (req.method === "POST" && decision) {
        const session = requireUser(req);
        requireApprover(session);
        requireCsrf(req, session);
        const body = await readJsonBody(req);
        if (body.confirm !== true) throw new HttpError(400, "Approval must be confirmed in the app");
        const proposal = await decideProposal({
          outputsDir: config.paths.outputs,
          proposalId: decodeURIComponent(decision[1]),
          decision: body.decision,
          actionIds: body.actions,
          actor: session.username,
          execute: (action) => executeAction(action, config),
        });
        return sendJson(res, 200, { proposal });
      }

      throw new HttpError(404, "Not found");
    } catch (error) {
      const statusCode = error instanceof HttpError ? error.status : 500;
      sendJson(res, statusCode, { error: error.message });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = loadConfig();
  if (!isLoopbackHost(config.host) && config.auth.users.length === 0) {
    console.error("Refusing to listen on a non-loopback host without authentication. Set APP_ADMIN_PASSWORD_HASH or APP_USERS_JSON first.");
    process.exit(1);
  }
  createServer(config).listen(config.port, config.host, () => {
    console.log(`Groww product pulse running at http://${config.host}:${config.port}${config.auth.users.length ? " (sign-in required)" : ""}`);
  });
}
