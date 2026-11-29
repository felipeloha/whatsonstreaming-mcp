---
name: new-releases
description: Find what's new on the user's streaming services — titles newly added to a service (any release year, older titles welcome) and recent releases/new seasons — with ratings, age ratings, release dates and availability per country, then help pick something. Use when the user asks what's new, what's new on streaming, what to watch, new series/seasons/movies, or new releases on their platforms.
---

# What's new on my services

"New" means **new on streaming**: recently added to one of the user's services, whatever the release year. Good older titles are welcome. Recent releases and new seasons are a second source.

## Tools (`streaming` MCP server, `mcp/streaming/`)

Both return raw title records (JSON). Choose what to show based on the request. Services, regions and defaults come from `mcp/streaming/config.json` (see the tool descriptions for the configured values and the user's home region).

- **`whats_new_on_streaming`**: titles newly added to a service. Main answer to "what's new?". Each call snapshots all configured catalogs (~1 min, reused for 12 h) into `data/catalog.json` and compares with earlier snapshots. `days` / `since` widen the window. The first snapshot is a baseline: nothing counts as added until a later one. A title crossing the snapshot's TMDB vote threshold can appear as "added" though it was already listed; mostly very recent releases.
- **`recent_releases`**: new series and new seasons (default last 90 days), movies (default last 180 days).

Shared filters: `type`, `genres` (names, e.g. `["action","thriller"]`; use it whenever the user names genres, it saves OMDb requests), `regions`, `services`, `min_imdb` (0 disables), `min_votes` (IMDb votes), `min_age` (DE FSK, else US/GB rating mapped to an age; 0 = include kids/family; unrated titles always pass), `limit` (default 20), `details` (adds overview, awards, ids; only when the user wants plots or more info, to save tokens), `include_hidden`.

## Seen / ignored titles (`data/my-list.md`)

Titles listed in `data/my-list.md` (local data, gitignored) are dropped by both tools; the output names them in `hidden_by_my_list`. When the user says they've seen a title or don't want it, add it under `## Seen` or `## Ignore` as `- Title` (official title, as TMDB spells it). For series always record the season seen: `- Reacher [S3]` (ask if unclear; "seen it" for a current show means up to the latest aired season). The series then reappears with `seen_up_to_season` when a later season airs; without the marker it is hidden for good. Update the marker when the user watches a newer season. Create the file if missing, with `# My list`, `## Seen` and `## Ignore` headings. The file is re-read on every call. Pass `include_hidden: true` only if the user asks to see them.

Language preferences live in `config.json` (shown in the tool descriptions): `excludeLanguages` drops original languages entirely; `minImdbByLanguage` sets a stricter IMDb minimum per language. When the user rules out or restricts a language, update these instead of filtering by hand.

## Flow for "what's new?"

1. Call `whats_new_on_streaming`. If it only has a baseline or few titles, also call `recent_releases` and say why.
2. If `omdb_failures` is present, say so briefly: OMDb failed, IMDb scores came from the IMDb dataset, RT/Metacritic are missing.
3. Present, then offer to narrow down: mood, genre, series vs. movie, length, language, home region only.

## Presenting

Use the standard table unless the user asks for other columns:

| Name | Format | Genre | Started | Latest release | IMDb (votes) | Age | Where |

- Name: Markdown link to `imdb_url` (fallback `tmdb_url`, needs `details`), e.g. `[Fallout](https://www.imdb.com/title/tt12637874/)`.
- Format: Movie / New (new series) / S5 (new season) / Added; append the language when not English (e.g. "S5, German").
- Genre: `genres`, shortened (Action & Adventure → Action, Sci-Fi & Fantasy → Sci-Fi, War & Politics → War).
- Started: series `dates.first_air`; movies `dates.first_release`.
- Latest release: series `dates.latest_season.air_date`; movies `dates.digital` (streaming); added titles may show `added_to_service`.
- Where: service + countries; note when not in the home region.
- Add columns (cast, plot) only when asked.

Dates:
- Movies: `dates.first_release` + `first_release_info` (when and where it was first shown, often a festival), `dates.theatrical`, `dates.digital` (first VOD/streaming release; per country in `by_region`), and for added titles `dates.added_to_service`.
- Series: `dates.first_air` (series start), `dates.latest_season.air_date` (season start), `dates.next_episode`.

Other notes:
- Show all matches that fit the request; say what was left out and why (e.g. procedurals, animation, horror).
- Wide windows hit `maxPagesPerQuery` (most popular titles only); mention it when the user asks for completeness.
- IMDb scores on titles under ~2 weeks old are volatile; flag them. A high score on few votes (< 2k) is worth flagging too.
- Mark which titles are available in the home region.
- For more details on a title (cast, trailer, similar), use the `tmdb` MCP tools.
- If the `trakt` MCP is connected, it has the user's watch history and watchlist: use it to drop titles they've seen, or add picks to the watchlist when asked.

## Cost

OMDb (IMDb/RT/Metacritic) free tier: 1,000 requests/day. Results are cached in `data/ratings-cache.json` (2–7 days); titles excluded by `genres` or far below `min_imdb` on TMDB aren't looked up. `ratings_lookups` in the output shows the split. When OMDb fails, IMDb rating + votes come from IMDb's dataset (`ratings.imdb_source: "imdb-dataset"`, no RT/Metacritic). Test code changes with narrow queries (one service, one region).

## Changing services or regions

`mcp/streaming/config.json`:
- `services`: allow list of service names (e.g. `"HBO Max"`, `"WOW"`). Provider ids per region, ad tiers and Amazon/Apple channels are resolved from TMDB automatically. When the user adds or drops a service, edit this list.
- To find the right name: TMDB's provider list for a region (`/watch/providers/tv?watch_region=DE`, cached in `data/providers.json`), merged as described in the README ("Disney Plus" → "Disney+").
- `"all"` instead of a list: top `maxServices` per region minus `ignoreServices`; noisy, only when the user wants everything.
- `regions`: country codes.
- A newly added service or region is baseline on its first snapshot. Reconnect the server (`/mcp`) after editing.

Debug without Claude: `node mcp/streaming/cli.mjs whats_new '{"days":30}'` or `recent_releases '{"type":"tv"}'`.
