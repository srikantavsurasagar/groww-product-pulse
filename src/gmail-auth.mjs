import { readFile } from "node:fs/promises";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.compose";
export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";

export async function readStoredCredentials(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`Gmail is not authorised yet. Run "npm run gmail:auth" first (expected ${file}).`);
    }
    throw error;
  }
}

export function buildAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `${AUTH_URL}?${params}`;
}

async function tokenRequest(params, fetchImpl) {
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const body = await response.json();
  if (!response.ok || !body.access_token) {
    throw new Error(`Google token request failed: ${body.error_description ?? body.error ?? response.status}`);
  }
  return body;
}

export async function exchangeCode({ code, clientId, clientSecret, redirectUri, fetchImpl = fetch }) {
  return tokenRequest(
    { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" },
    fetchImpl,
  );
}

export async function getGmailAccessToken(config, fetchImpl = fetch) {
  const stored = await readStoredCredentials(config.gmail.secretsFile);
  const body = await tokenRequest(
    {
      client_id: stored.client_id,
      client_secret: stored.client_secret,
      refresh_token: stored.refresh_token,
      grant_type: "refresh_token",
    },
    fetchImpl,
  );
  return body.access_token;
}
