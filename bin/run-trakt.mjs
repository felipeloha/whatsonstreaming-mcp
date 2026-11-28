#!/usr/bin/env node
// Loads ./.env and ./.secrets/trakt.json, refreshes the access token (7-day
// lifetime) if it expires within a day, then runs @kud/mcp-trakt in-process.
// Refresh tokens are single-use, so the new pair is always written back.
// Setting MCP_TRAKT_* env vars keeps the server off its macOS Keychain fallback.
import {
  loadEnv, requireEnv, readTraktTokens, writeTraktTokens, traktTokenRequest, traktRedirectUri, log, ROOT,
} from "./lib.mjs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

loadEnv();
requireEnv("TRAKT_CLIENT_ID");

let tokens = readTraktTokens();
if (!tokens) {
  log("no .secrets/trakt.json — run: npm run trakt:auth");
  process.exit(1);
}

const expiresAt = (tokens.created_at + tokens.expires_in) * 1000;
if (expiresAt - Date.now() < 24 * 3600 * 1000) {
  try {
    tokens = await traktTokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      redirect_uri: traktRedirectUri(),
    });
    writeTraktTokens(tokens);
    log("refreshed Trakt access token");
  } catch (e) {
    if (expiresAt < Date.now()) {
      log(`${e.message}\ntoken expired — run: npm run trakt:auth`);
      process.exit(1);
    }
    log(`${e.message}; using current token`);
  }
}

process.env.MCP_TRAKT_CLIENT_ID = process.env.TRAKT_CLIENT_ID;
process.env.MCP_TRAKT_ACCESS_TOKEN = tokens.access_token;

await import(pathToFileURL(join(ROOT, "node_modules/@kud/mcp-trakt/dist/index.js")).href);
