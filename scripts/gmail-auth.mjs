// One-time Gmail authorisation for Google's Gmail MCP server.
// 1. Create an OAuth client (Desktop app) in Google Auth Platform and tick "Use this client for an AI-powered agent".
// 2. Save its JSON as .secrets/gmail-client.json (or set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET).
// 3. Run: npm run gmail:auth
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../src/config.mjs";
import { buildAuthUrl, exchangeCode } from "../src/gmail-auth.mjs";

const PORT = 53682;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/oauth2callback`;
const config = loadConfig();

async function readClient() {
  if (process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET) {
    return { client_id: process.env.GMAIL_CLIENT_ID, client_secret: process.env.GMAIL_CLIENT_SECRET };
  }
  let raw;
  try {
    raw = JSON.parse(await readFile(config.gmail.clientFile, "utf8"));
  } catch {
    throw new Error(`Save your Google OAuth client JSON as ${config.gmail.clientFile}, or set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET.`);
  }
  const client = raw.installed ?? raw.web;
  if (!client?.client_id || !client?.client_secret) throw new Error("The OAuth client file needs client_id and client_secret.");
  return { client_id: client.client_id, client_secret: client.client_secret };
}

function openInBrowser(url) {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  spawn(command, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
}

function waitForCode(state, authUrl) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
      if (url.pathname !== "/oauth2callback") {
        res.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      server.close();
      if (error || !code || url.searchParams.get("state") !== state) {
        res.end("<p>Authorisation failed. Close this tab and run npm run gmail:auth again.</p>");
        reject(new Error(error ?? "The response did not match this request (state check failed)."));
        return;
      }
      res.end("<p>Gmail is connected to groww-product-pulse. You can close this tab.</p>");
      resolve(code);
    });
    server.listen(PORT, "127.0.0.1", () => {
      console.log("Open this link, sign in, and approve access:\n");
      console.log(authUrl);
      openInBrowser(authUrl);
    });
    setTimeout(() => {
      server.close();
      reject(new Error("Timed out after five minutes waiting for Google."));
    }, 5 * 60 * 1000).unref();
  });
}

async function main() {
  const { client_id, client_secret } = await readClient();
  const state = randomBytes(16).toString("hex");
  const authUrl = buildAuthUrl({ clientId: client_id, redirectUri: REDIRECT_URI, state });
  const code = await waitForCode(state, authUrl);

  const tokens = await exchangeCode({ code, clientId: client_id, clientSecret: client_secret, redirectUri: REDIRECT_URI });
  if (!tokens.refresh_token) {
    throw new Error("Google did not return a refresh token. Remove this app from your Google account permissions and run the command again.");
  }
  await mkdir(path.dirname(config.gmail.secretsFile), { recursive: true });
  await writeFile(
    config.gmail.secretsFile,
    `${JSON.stringify({ client_id, client_secret, refresh_token: tokens.refresh_token, scope: tokens.scope, savedAt: new Date().toISOString() }, null, 2)}\n`,
  );
  console.log(`Saved Gmail authorisation to ${config.gmail.secretsFile} (git-ignored).`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
