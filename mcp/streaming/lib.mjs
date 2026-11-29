// Low-level helpers: config, MCP client to the tmdb server (via its wrapper),
// direct TMDB requests for data tmdb-mcp doesn't expose.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, "..", "..");
// config.json is the user's own (gitignored); config.example.json is the template.
const CONFIG = ["config.json", "config.example.json"].map((f) => join(HERE, f)).find((f) => existsSync(f));
export const cfg = JSON.parse(readFileSync(CONFIG, "utf8"));

if (existsSync(join(ROOT, ".env"))) process.loadEnvFile(join(ROOT, ".env"));

export const iso = (d) => d.toISOString().slice(0, 10);
export const daysAgo = (n) => new Date(Date.now() - n * 86400e3);
export const log = (...a) => console.error("[streaming]", ...a);

let client;
let connecting;
export function connect() {
  connecting ??= (async () => {
    client = new Client({ name: "streaming", version: "1.0.0" });
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ["bin/run-tmdb.mjs"], cwd: ROOT, stderr: "ignore",
      env: { ...process.env, LOG_LEVEL: "error" },
    }));
  })();
  return connecting;
}
export async function close() {
  await client?.close();
  client = connecting = undefined;
}

export async function call(name, args) {
  await connect();
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${r.content?.[0]?.text?.slice(0, 300)}`);
  return r.structuredContent ?? JSON.parse(r.content[0].text);
}

// Direct TMDB v3 GET, for endpoints tmdb-mcp has no tool for (e.g. release_dates).
export async function tmdb(path) {
  const res = await fetch(`https://api.themoviedb.org/3${path}`, {
    headers: { Authorization: `Bearer ${process.env.TMDB_API_TOKEN}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`TMDB ${path}: ${res.status}`);
  return res.json();
}

export async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

export async function discoverAll(tool, args, maxPages = 500) {
  const results = [];
  for (let page = 1; page <= maxPages; page++) {
    const r = await call(tool, { ...args, page });
    results.push(...r.results);
    if (page >= r.total_pages) break;
  }
  return results;
}

export function resolveRegions(regions) {
  const list = (regions?.length ? regions : Object.keys(cfg.regions)).map((r) => r.trim().toUpperCase());
  for (const r of list) if (!cfg.regions[r]) throw new Error(`region ${r} not configured (have ${Object.keys(cfg.regions)})`);
  return list;
}

export function resolveServices(services) {
  const all = Object.keys(cfg.services);
  if (!services?.length) return all;
  return services.map((s) => {
    const hit = all.find((a) => a.toLowerCase().replace(/\W/g, "") === s.toLowerCase().replace(/\W/g, "")
      || a.toLowerCase().startsWith(s.toLowerCase()));
    if (!hit) throw new Error(`service ${s} not configured (have ${all.join(", ")})`);
    return hit;
  });
}

export const providerIds = (region, services) =>
  services.flatMap((s) => cfg.regions[region][s] ?? []);

const nameToService = new Map(
  Object.entries(cfg.services).flatMap(([svc, names]) => names.map((n) => [n, svc])));
export const serviceOf = (providerName) => nameToService.get(providerName);

// data/my-list.md (gitignored, created when first needed): "- Title" lines under "## Seen" or "## Ignore".
// "- Reacher [S3]" = seen up to season 3: hidden until a later season airs. Text after " -- " is a comment.
// Re-read on every call so edits apply without reconnecting. Returns Map normTitle → { section, upTo }.
export const MY_LIST = join(ROOT, "data", "my-list.md");
export const normTitle = (s) => (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
export function loadMyList() {
  const list = new Map();
  if (!existsSync(MY_LIST)) return list;
  let section = null;
  for (const line of readFileSync(MY_LIST, "utf8").split("\n")) {
    const h = line.match(/^#+\s*(.+)/);
    if (h) { section = /seen/i.test(h[1]) ? "seen" : /ignore/i.test(h[1]) ? "ignore" : null; continue; }
    const item = section && line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (!item) continue;
    const text = item[1].split(/\s+--\s+/)[0];
    const season = text.match(/\s*\[S(\d+)\]\s*$/i);
    list.set(normTitle(season ? text.slice(0, season.index) : text),
      { section, upTo: section === "seen" && season ? Number(season[1]) : null });
  }
  return list;
}

// Genre names → TMDB genre ids for a media type. TV has no "Thriller" genre; it maps to Mystery + Crime.
const TV_ALIASES = { thriller: ["Mystery", "Crime"], action: ["Action & Adventure"], adventure: ["Action & Adventure"],
  war: ["War & Politics"], politics: ["War & Politics"], "sci-fi": ["Sci-Fi & Fantasy"], fantasy: ["Sci-Fi & Fantasy"] };
const genreLists = {};
export async function resolveGenres(type, names) {
  if (!names?.length) return null;
  genreLists[type] ??= (await tmdb(`/genre/${type}/list?language=en`)).genres;
  const list = genreLists[type];
  const hits = new Set();
  for (const n of names) {
    const want = n.trim().toLowerCase();
    const aliases = type === "tv" ? TV_ALIASES[want] ?? [] : [];
    for (const g of list) {
      if (g.name.toLowerCase() === want || g.name.toLowerCase().includes(want) || aliases.includes(g.name)) hits.add(g);
    }
  }
  return [...hits];
}
