import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const TRAKT_TOKEN_FILE = join(ROOT, ".secrets", "trakt.json");
export const TRAKT_API = "https://api.trakt.tv";
export const TRAKT_AUTH = "https://auth.trakt.tv";

export const traktRedirectUri = () =>
  process.env.TRAKT_REDIRECT_URI || "http://localhost:8765/callback";

// POST /oauth/token. Adds client_id, and client_secret only if one is configured
// (PKCE apps have none). Stamps created_at if Trakt omits it.
export async function traktTokenRequest(body) {
  const res = await fetch(`${TRAKT_AUTH}/oauth/token`, {
    method: "POST",
    headers: traktHeaders(process.env.TRAKT_CLIENT_ID),
    body: JSON.stringify({
      client_id: process.env.TRAKT_CLIENT_ID,
      ...(process.env.TRAKT_CLIENT_SECRET && { client_secret: process.env.TRAKT_CLIENT_SECRET }),
      ...body,
    }),
  });
  if (!res.ok) throw new Error(`token request failed: ${res.status} ${await res.text()}`);
  const tokens = await res.json();
  tokens.created_at ??= Math.floor(Date.now() / 1000);
  return tokens;
}

// stdout is the MCP channel; all diagnostics go to stderr.
export const log = (...a) => console.error("[wrapper]", ...a);

export function loadEnv() {
  const file = join(ROOT, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

export function requireEnv(...names) {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) {
    log(`missing in .env: ${missing.join(", ")}`);
    process.exit(1);
  }
}

export function readTraktTokens() {
  if (!existsSync(TRAKT_TOKEN_FILE)) return null;
  return JSON.parse(readFileSync(TRAKT_TOKEN_FILE, "utf8"));
}

export function writeTraktTokens(tokens) {
  mkdirSync(dirname(TRAKT_TOKEN_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(TRAKT_TOKEN_FILE, JSON.stringify(tokens, null, 2) + "\n", { mode: 0o600 });
  chmodSync(TRAKT_TOKEN_FILE, 0o600);
}

export function traktHeaders(clientId) {
  return {
    "Content-Type": "application/json",
    "User-Agent": "movie-recomms/1.0.0",
    "trakt-api-version": "2",
    "trakt-api-key": clientId,
  };
}
