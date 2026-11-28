#!/usr/bin/env node
// Trakt OAuth (authorization code + PKCE, no client secret) with a loopback
// redirect. Replaces `mcp-trakt setup`, which stores tokens in the macOS
// Keychain. Writes tokens to .secrets/trakt.json.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import {
  loadEnv, requireEnv, writeTraktTokens, traktTokenRequest, TRAKT_AUTH, TRAKT_TOKEN_FILE, traktRedirectUri,
} from "../bin/lib.mjs";

loadEnv();
requireEnv("TRAKT_CLIENT_ID");
const clientId = process.env.TRAKT_CLIENT_ID;
const redirectUri = traktRedirectUri();
const { port, pathname } = new URL(redirectUri);

const b64url = (buf) => buf.toString("base64url");
const verifier = b64url(randomBytes(64)); // 86 chars, within 43-128
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(16));

const authorizeUrl = new URL(`${TRAKT_AUTH}/oauth/authorize`);
authorizeUrl.search = new URLSearchParams({
  response_type: "code",
  client_id: clientId,
  redirect_uri: redirectUri,
  state,
  code_challenge: challenge,
  code_challenge_method: "S256",
}).toString();

const code = new Promise((resolve, reject) => {
  const handler = (req, res) => {
    const url = new URL(req.url, redirectUri);
    if (url.pathname !== pathname) { res.writeHead(404).end(); return; }
    const err = url.searchParams.get("error");
    const ok = !err && url.searchParams.get("state") === state && url.searchParams.get("code");
    res.writeHead(ok ? 200 : 400, { "Content-Type": "text/plain" })
      .end(ok ? "Trakt authorized. You can close this tab." : `Authorization failed: ${err ?? "state mismatch"}`);
    ok ? resolve(url.searchParams.get("code")) : reject(new Error(err ?? "state mismatch"));
  };
  // Loopback only: listen on IPv4 and IPv6 so "localhost" resolves either way.
  const servers = ["127.0.0.1", "::1"].map((host) =>
    createServer(handler).listen(Number(port), host).on("error", () => {}));
  const close = () => servers.forEach((s) => s.close());
  process.on("exit", close);
  setTimeout(() => reject(new Error("timed out after 5 min")), 5 * 60 * 1000).unref();
});

console.log(`Opening browser. If it doesn't open, visit:\n${authorizeUrl}\n`);
execFile("open", [authorizeUrl.toString()], () => {});

try {
  const tokens = await traktTokenRequest({
    grant_type: "authorization_code",
    code: await code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  });
  writeTraktTokens(tokens);
  console.log(`Saved ${TRAKT_TOKEN_FILE}`);
  process.exit(0);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
