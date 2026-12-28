import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SCRYPT_KEY_LENGTH = 64;
const ROLES = new Set(["approver", "viewer"]);
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  const hash = scryptSync(String(password), salt, SCRYPT_KEY_LENGTH).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored ?? "").split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  if (expected.length !== SCRYPT_KEY_LENGTH) return false;
  const actual = scryptSync(String(password), salt, SCRYPT_KEY_LENGTH);
  return timingSafeEqual(actual, expected);
}

// Users come from APP_USERS_JSON or the single-admin fallback. Passwords are stored only as scrypt hashes.
export function parseUsers(env = {}) {
  const users = [];
  if (String(env.APP_USERS_JSON ?? "").trim()) {
    let parsed;
    try {
      parsed = JSON.parse(env.APP_USERS_JSON);
    } catch {
      throw new Error("APP_USERS_JSON must be valid JSON");
    }
    if (!Array.isArray(parsed)) throw new Error("APP_USERS_JSON must be an array of users");
    for (const item of parsed) {
      const username = String(item?.username ?? "").trim();
      const passwordHash = String(item?.passwordHash ?? "").trim();
      const role = String(item?.role ?? "viewer").trim().toLowerCase();
      if (!username || !passwordHash || !ROLES.has(role)) {
        throw new Error("Each APP_USERS_JSON entry needs username, passwordHash and role (approver or viewer)");
      }
      users.push({ username, passwordHash, role });
    }
  } else if (String(env.APP_ADMIN_PASSWORD_HASH ?? "").trim()) {
    const username = String(env.APP_ADMIN_USERNAME || "admin").trim();
    const role = String(env.APP_ADMIN_ROLE || "approver").trim().toLowerCase();
    if (!ROLES.has(role)) throw new Error("APP_ADMIN_ROLE must be approver or viewer");
    users.push({ username, passwordHash: String(env.APP_ADMIN_PASSWORD_HASH).trim(), role });
  }
  const names = new Set();
  for (const user of users) {
    if (names.has(user.username.toLowerCase())) throw new Error(`Duplicate auth user: ${user.username}`);
    names.add(user.username.toLowerCase());
  }
  return users;
}

export function isLoopbackHost(host) {
  return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(String(host ?? "").toLowerCase());
}

export function createAuthService({ users = [], ttlMs = 8 * 60 * 60 * 1000 } = {}) {
  const sessions = new Map();
  const attempts = new Map();
  const enabled = users.length > 0;

  const prune = (now = Date.now()) => {
    for (const [token, session] of sessions) if (session.expiresAt <= now) sessions.delete(token);
    for (const [key, entry] of attempts) if (entry.resetAt <= now) attempts.delete(key);
  };

  return {
    enabled,
    ttlMs,
    login({ username, password, ip = "unknown" }) {
      prune();
      const name = String(username ?? "").trim();
      const key = `${ip}|${name.toLowerCase()}`;
      const now = Date.now();
      const entry = attempts.get(key);
      if (entry && entry.resetAt > now && entry.count >= MAX_LOGIN_ATTEMPTS) {
        return { ok: false, rateLimited: true, retryAfterMs: entry.resetAt - now };
      }
      const user = users.find((candidate) => candidate.username.toLowerCase() === name.toLowerCase());
      const valid = Boolean(user) && verifyPassword(password, user.passwordHash);
      if (!valid) {
        const next = entry && entry.resetAt > now ? entry : { count: 0, resetAt: now + LOGIN_WINDOW_MS };
        next.count += 1;
        attempts.set(key, next);
        return { ok: false, rateLimited: false };
      }
      attempts.delete(key);
      const token = randomBytes(32).toString("base64url");
      const session = {
        token,
        username: user.username,
        role: user.role,
        csrfToken: randomBytes(24).toString("base64url"),
        expiresAt: Date.now() + ttlMs,
      };
      sessions.set(token, session);
      return { ok: true, session };
    },
    verify(token) {
      if (!token) return null;
      const session = sessions.get(token);
      if (!session) return null;
      if (session.expiresAt <= Date.now()) {
        sessions.delete(token);
        return null;
      }
      return session;
    },
    logout(token) {
      if (token) sessions.delete(token);
    },
  };
}
