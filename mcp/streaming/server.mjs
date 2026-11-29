#!/usr/bin/env node
// Local MCP server: what's new on the user's streaming services.
// Returns raw title records; presentation is up to the client.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { cfg, initServices } from "./lib.mjs";
import { whatsNew, recentReleases } from "./core.mjs";

await initServices();
const services = Object.keys(cfg.services);
const regions = Object.keys(cfg.regions);
const servicesDoc = `Subset of: ${services.join(", ")} (default all).`;

const common = {
  type: z.enum(["tv", "movie", "all"]).optional().describe("Default all."),
  regions: z.array(z.string()).optional().describe(`Countries to check. Configured: ${regions.join(", ")} (default all).${cfg.homeRegion ? ` ${cfg.homeRegion} is the user's home region; others may need a VPN.` : ""}`),
  services: z.array(z.string()).optional().describe(servicesDoc),
  min_imdb: z.number().optional().describe(`Minimum IMDb rating. Default ${cfg.minImdb}.`),
  min_votes: z.number().int().optional().describe(`Minimum IMDb votes. Default ${cfg.minImdbVotes}.`),
  min_age: z.number().int().optional().describe(`Minimum age rating (DE FSK, else US/GB mapped to age). Default ${cfg.minAge}; 0 includes kids/family content. Unrated titles always pass.`),
  limit: z.number().int().optional().describe("Max titles returned, best IMDb first. Default 20."),
  details: z.boolean().optional().describe("Also return overview, awards, ids, tmdb_url. Default false (saves tokens)."),
  genres: z.array(z.string()).optional().describe('Only these genres (any match), e.g. ["action","thriller"]. TV has no Thriller genre: maps to Mystery + Crime. Filters before OMDb lookups.'),
  include_hidden: z.boolean().optional().describe("Include titles from data/my-list.md (seen/ignored). Default false; hidden ones are named in hidden_by_my_list."),
};

const recordDoc = `Each title: category, type, age_rating ("FSK 12", "US TV-14" or "unrated"), title, original_title, original_language, origin_country, genres,
ratings {imdb, imdb_votes, rotten_tomatoes, metacritic, tmdb, tmdb_votes}, availability {service: [regions]} (subscription only, live), imdb_url,
(with details: overview, awards, ids, tmdb_url). Null/empty fields are omitted. Dates:
- movie: first_release (earliest anywhere, ~when it was made public) + first_release_info (type, country, festival/service), premiere, theatrical, digital (earliest VOD/streaming), by_region {theatrical, digital[]}; runtime_min
- tv: first_air, last_air, latest_season {season_number, air_date, episode_count}, next_episode; status, seasons_total, episode_runtime_min, networks
- added_to_service {"REGION|Service": date} for titles newly added (date = snapshot that first saw it).
Excludes genres: ${cfg.excludeGenres.join(", ")}.${cfg.excludeLanguages?.length ? ` Excludes original languages: ${cfg.excludeLanguages.join(", ")}.` : ""}${Object.keys(cfg.minImdbByLanguage ?? {}).length ? ` Stricter IMDb minimum by original language: ${JSON.stringify(cfg.minImdbByLanguage)}.` : ""}
Titles in data/my-list.md ("## Seen" / "## Ignore" sections, "- Title" lines) are hidden; "- Title [S3]" hides a series only until season 4 airs (then seen_up_to_season is set). Edit that file to add seen titles. ratings_lookups shows cached/prefiltered/omdb_requests/dataset_fallback. omdb_failures is present when OMDb failed; those titles have ratings.imdb_source "imdb-dataset" (no RT/Metacritic).`;

const server = new McpServer({ name: "streaming", version: "1.0.0" });

const run = (fn) => async (args) => {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await fn(args)) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.message }] };
  }
};

server.registerTool("whats_new_on_streaming", {
  description: `Titles newly ADDED to the user's streaming services, any release year (older titles included).
TMDB has no date-added field, so each call snapshots all configured catalogs (~1 min, reused for 12 h) and compares with earlier snapshots. Default window: since the previous snapshot.
${recordDoc}`,
  inputSchema: {
    ...common,
    since: z.string().optional().describe("YYYY-MM-DD: report titles added after this date."),
    days: z.number().int().optional().describe("Report titles added in the last N days (alternative to since)."),
    refresh: z.boolean().optional().describe("Force a new snapshot even if one is < 12 h old."),
    snapshot: z.boolean().optional().describe("false = report from existing snapshots only."),
  },
}, run(whatsNew));

server.registerTool("recent_releases", {
  description: `Recently RELEASED titles on the user's streaming services: new series and new seasons (default last ${cfg.days} days) and movies (default last ${cfg.movieDays} days, since cinema releases reach streaming later).
Categories: new_series, new_season, movie. IMDb ratings via OMDb (cached 2-7 days; falls back to the IMDb dataset when OMDb fails). Use genres to narrow when the user names genres.
${recordDoc}`,
  inputSchema: {
    ...common,
    days: z.number().int().optional().describe(`Window for series/seasons. Default ${cfg.days}.`),
    movie_days: z.number().int().optional().describe(`Window for movies. Default ${cfg.movieDays}.`),
  },
}, run(recentReleases));

await server.connect(new StdioServerTransport());
