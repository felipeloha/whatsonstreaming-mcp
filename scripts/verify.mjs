#!/usr/bin/env node
// Starts each server through its wrapper (same as .mcp.json), lists tools and
// runs sample calls. Usage: npm run verify [-- tmdb|trakt|streaming]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, loadEnv } from "../bin/lib.mjs";

const config = JSON.parse(readFileSync(join(ROOT, ".mcp.json"), "utf8")).mcpServers;
const only = process.argv[2];

const text = (r) => r.content?.map((c) => c.text ?? "").join("\n") ?? "";
const json = (r) => r.structuredContent ?? JSON.parse(text(r));

async function connect(name) {
  const { command, args } = config[name];
  const transport = new StdioClientTransport({ command, args, cwd: ROOT, stderr: "inherit" });
  const client = new Client({ name: "verify", version: "1.0.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log(`\n== ${name}: ${tools.length} tools`);
  return client;
}

async function call(client, name, args) {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${text(r).slice(0, 300)}`);
  return r;
}

loadEnv();
const region = process.env.TMDB_REGION || "US";

const checks = {
  // Trending movies this week, on Netflix in TMDB_REGION (flatrate), with IMDb >= 7.5.
  async tmdb(c) {
    const trending = json(await call(c, "get_trending", { media_type: "movie", time_window: "week" }));
    const trendingIds = new Set(trending.results.map((m) => m.id));
    console.log(`get_trending: ${trending.results.length} movies`);

    const netflix = json(await call(c, "discover_movies", {
      with_watch_providers: "8", watch_region: region, with_watch_monetization_types: ["flatrate"],
      sort_by: "popularity.desc", min_votes: 200,
    }));
    console.log(`discover_movies (Netflix ${region}): ${netflix.results.length} results`);

    const candidates = netflix.results.filter((m) => trendingIds.has(m.id));
    const ids = (candidates.length ? candidates : netflix.results).slice(0, 10).map((m) => m.id);
    const cards = json(await call(c, "get_movies", { ids, include_ratings: true }));
    const list = cards.results ?? cards.movies ?? cards;
    if (list[0]?.ratings?.found === false) throw new Error(`OMDb: ${list[0].ratings.reason}`);
    console.log(candidates.length ? `trending ∩ Netflix ${region}:` : `(no overlap with trending; top Netflix ${region} titles):`);
    for (const m of list) {
      const imdb = m.ratings?.imdb_rating;
      const mark = parseFloat(imdb) >= 7.5 ? "✓" : " ";
      console.log(` ${mark} ${m.title} (${m.year ?? m.release_date?.slice(0, 4)}) IMDb ${JSON.stringify(imdb)}`);
    }
  },
  async trakt(c) {
    const trending = text(await call(c, "get_trending_movies", {}));
    console.log(`get_trending_movies: ${trending.slice(0, 200).replace(/\s+/g, " ")}…`);
    const profile = text(await call(c, "get_user_profile", {}));
    console.log(`get_user_profile (auth check): ${profile.slice(0, 120).replace(/\s+/g, " ")}…`);
  },
};

let failed = false;
for (const name of Object.keys(config).filter((n) => !only || n === only)) {
  if (name === "trakt" && !process.env.TRAKT_CLIENT_ID) {
    console.log("\n== trakt: skipped (optional, TRAKT_CLIENT_ID not set)");
    continue;
  }
  let client;
  try {
    client = await connect(name);
    await checks[name]?.(client);
    console.log(`OK ${name}`);
  } catch (e) {
    failed = true;
    console.error(`FAIL ${name}: ${e.message}`);
  } finally {
    await client?.close();
  }
}
process.exit(failed ? 1 : 0);
