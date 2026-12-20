# whatsonstreaming-mcp

Claude Code project for finding good movies and series on your streaming services. Ask "what's new on streaming?" in this folder; Claude queries the MCP servers below and answers with a table (standard columns, or the ones you ask for).

## What it does

- **Newly added to your services, any release year.** No free API exposes when a title was added to a service. The `streaming` server snapshots the catalogs of your services per country and diffs against the previous snapshot.
- **Recent releases.** New series, new seasons (season premiered in the window), new movies.
- **Filters.** IMDb rating and vote count, minimum age (German FSK, else US/GB ratings mapped to an age), genres, services, countries, original language (exclude, or stricter IMDb minimum).
- **Release dates per title.** Movies: first public showing (festival, platform), theatrical, digital per country. Series: first air date, latest season start, next episode.
- **Seen / ignore list.** Titles in `data/my-list.md` are hidden from results; series only up to the season seen. Tell Claude "I've seen X" and it adds them.
- **Services by name.** List the services you use (Netflix, HBO Max, WOW, Hulu, …); provider ids per country, ad tiers and Amazon/Apple channels are resolved automatically.
- **Several countries.** Availability per service and country, e.g. for VPN users.

## Usage

Start `claude` in this folder and ask in plain language. Examples:

- "What's new on streaming?"
- "New series on Netflix with IMDb over 8, only what I can watch in my country"
- "Movies from the last 2 years, 16+, no horror, with director and cast"
- "What was added to Disney+ this month? Show when each film was first shown and when it came to streaming"

Standard table, defined in `CLAUDE.md` (other columns on request). Name links to IMDb. Started = first air / first release; Latest release = latest season start / streaming release; Added = when it appeared on a service. Example answer:

| Name | Format | Genre | Started | Latest release | Added | IMDb (votes) | Age | Where |
|---|---|---|---|---|---|---|---|---|
| [Slow Horses](https://www.imdb.com/title/tt5875444/) | S6 | Crime, Drama, Mystery | 2022-04 | 2026-09 | – | 8.4 (173k) | 16 | Apple TV |
| [Fallout](https://www.imdb.com/title/tt12637874/) | S2 | Action, Sci-Fi, Drama | 2024-04 | 2025-12 | – | 8.3 (409k) | 16 | Prime Video |
| [Paths of Glory](https://www.imdb.com/title/tt0050825/) | Movie | War, Drama | 1957-10 | – | 2026-12-20 Prime Video DE | 8.4 (243k) | 12 | Prime Video |

## Servers

| Server | Source | Purpose | Credentials |
|---|---|---|---|
| `streaming` | `mcp/streaming/` (this repo) | `whats_new_on_streaming`, `recent_releases`; IMDb/RT/Metacritic via OMDb | uses `tmdb`; `OMDB_API_KEY` |
| `tmdb` | [tmdb-mcp](https://github.com/Grinv/tmdb-mcp) | TMDB search/discover/details, watch providers | `TMDB_API_TOKEN` (`OMDB_API_KEY` for its own ratings) |
| `trakt` (optional) | [@kud/mcp-trakt](https://github.com/kud/mcp-trakt) | Watch history, watchlist, ratings | `TRAKT_CLIENT_ID` |

The `new-releases` skill (`.claude/skills/new-releases/SKILL.md`) tells Claude how to use them.

## Setup

Requires Node ≥ 22 and [Claude Code](https://claude.com/claude-code).

```bash
npm install
```

```bash
cp .env.example .env
```

```bash
cp mcp/streaming/config.example.json mcp/streaming/config.json
```

Fill in `.env`:

- **TMDB_API_TOKEN**: themoviedb.org account → Settings → API → request a developer key. Use the **API Read Access Token** (long JWT), not the v3 API key.
- **OMDB_API_KEY**: https://www.omdbapi.com/apikey.aspx → FREE tier → activate via the email link. Without it, IMDb rating and votes come from IMDb's dataset only (no Rotten Tomatoes/Metacritic).
- **TMDB_REGION** / **TMDB_LANGUAGE**: your country and language for the `tmdb` server.

Edit `mcp/streaming/config.json`:

- `regions`: countries to check, e.g. `["DE", "US", "CO"]`.
- `services`: allow list of service names, e.g. `["Netflix", "Prime Video", "Disney+", "Apple TV", "HBO Max", "Paramount+", "WOW", "Hulu"]`.
  - Names as TMDB spells them, case-insensitive, with "Plus" written as "+" (Disney+, Paramount+, MGM+).
  - Each name is resolved per country from TMDB's provider list. Variants count as the service: ad tiers ("Netflix Standard with Ads"), Amazon/Apple channels ("HBO Max Amazon Channel"), plans ("Paramount Plus Premium").
  - A service a country doesn't have is skipped there. Names TMDB doesn't know are logged as `services not found on TMDB`.
  - Provider lists are cached 7 days in `data/providers.json`. Ask Claude which services TMDB lists for a country.
  - Alternative: `"all"` takes the `maxServices` (25) most relevant services per country by TMDB's display priority, minus `ignoreServices` (case-insensitive substrings). Includes many niche services.
- `homeRegion`: your own country (others may need a VPN).
- `excludeLanguages`: original languages (ISO 639-1) to drop, e.g. `["hi", "ta"]`.
- `minImdbByLanguage`: stricter IMDb minimum per original language (ISO 639-1), e.g. `{"ko": 8.5}`.
- `tmdbPrefilterMargin` (1.0): titles whose TMDB score is more than this below `minImdb` are skipped (TMDB discover filter and before IMDb lookups).
- `maxPagesPerQuery` (25): TMDB discover pages (20 titles each) per query and country for `recent_releases`, most popular first. Wide windows (years) can exceed it; raise it if titles are missing.
- Defaults: `minImdb` 7.0, `minImdbVotes` 500, `minAge` 12, `excludeGenres`, time windows.

Check the servers:

```bash
npm run verify
```

Start Claude Code in this folder (`claude`). `/mcp` should list `tmdb` and `streaming` (and `trakt` if configured).

### First run

- The first `whats_new_on_streaming` call takes ~1 min and only stores a baseline. It reports nothing as added; Claude falls back to `recent_releases`.
- From the next call (≥ 12 h later) on, titles that appeared since the previous snapshot are reported.
- A full `recent_releases` run takes ~30 s to a few minutes, depending on window and filters. OMDb requests are cached, so only titles not seen in the last days cost a request.

### Trakt (optional)

1. Create an app at https://app.trakt.tv/settings/apps/api/new (requires a GitHub account connected to Trakt). Redirect URI: `http://localhost:8765/callback`.
2. Set `TRAKT_CLIENT_ID` in `.env`. No client secret: login uses PKCE.
3. Log in. This opens the browser and saves tokens to `.secrets/trakt.json`:

```bash
npm run trakt:auth
```

Without Trakt, the `trakt` server fails to start; remove it from `.mcp.json` if you don't use it.

## Tool reference

Both tools of the `streaming` server return JSON title records. Shared parameters (all optional):

| Parameter | Default | Meaning |
|---|---|---|
| `type` | `all` | `tv`, `movie` or `all` |
| `regions` | all configured | Country codes, e.g. `["DE"]` |
| `services` | all configured | Service names, fuzzy-matched, e.g. `["Netflix", "HBO Max"]` |
| `min_imdb` | `minImdb` (7.0) | Minimum IMDb rating; 0 disables the filter |
| `min_votes` | `minImdbVotes` (500) | Minimum IMDb vote count |
| `min_age` | `minAge` (12) | Minimum age rating (DE FSK, else US/GB mapped to an age); 0 includes kids/family. Unrated titles pass |
| `limit` | 20 | Max titles, best IMDb first |
| `details` | false | Adds overview, awards, ids, TMDB link |
| `genres` | all | Genre names, any match, e.g. `["action","thriller"]`. TV has no Thriller genre: maps to Mystery + Crime. Applied before OMDb lookups |
| `include_hidden` | false | Include titles from `data/my-list.md` |

`whats_new_on_streaming` also takes:

| Parameter | Meaning |
|---|---|
| `since` | `YYYY-MM-DD`: titles added after this date. Default: previous snapshot |
| `days` | Titles added in the last N days |
| `refresh` | Take a new snapshot even if the last one is < 12 h old |
| `snapshot` | `false`: report from existing snapshots only |

`recent_releases` also takes `days` (series/seasons window, default 90) and `movie_days` (default 180).

Each record contains: `category` (`added`, `new_series`, `new_season`, `movie`), `title`, `original_title`, `original_language`, `origin_country`, `genres`, `age_rating`, `ratings` (IMDb + votes, Rotten Tomatoes, Metacritic, TMDB), `availability` (service → countries), `imdb_url`, and `dates`:

- Movies: `first_release` + `first_release_info` (e.g. "premiere, IT, Venice International Film Festival"), `premiere`, `theatrical`, `digital`, `by_region` (theatrical and digital dates per country), `added_to_service`.
- Series: `first_air`, `last_air`, `latest_season`, `next_episode`, `added_to_service`.

Null and empty fields are omitted. `hidden_by_my_list` names titles dropped because of `data/my-list.md`; `seen_up_to_season` marks a series with a season newer than the one seen. `ratings_lookups` and `omdb_failures`: see [Ratings](#ratings).

## Seen / ignore list

`data/my-list.md` (local data, gitignored, re-read on every call). Claude creates and edits it; no setup needed:

```markdown
## Seen
- Slow Horses [S5]
- Adolescence
- The Diplomat [S3] -- text after " -- " is a comment

## Ignore
- Outer Banks
```

- `[S5]`: series seen up to season 5. Hidden until season 6 airs, then returned with `seen_up_to_season`.
- No season marker, or under `## Ignore`: hidden for good.
- Matching is by title (case, accents and punctuation ignored), against the TMDB title.
- Hidden-for-good titles are dropped before OMDb lookups. Series with a season marker need a rating lookup (usually cached) to check the latest season.

## Ratings

- IMDb rating, votes, Rotten Tomatoes, Metacritic and awards come from OMDb, one request per title.
- Results are cached in `data/ratings-cache.json`: 7 days, 2 days for titles with < 5,000 IMDb votes. Quota and network errors aren't cached.
- No request for titles excluded by genre or whose TMDB score is far below `minImdb` (`tmdbPrefilterMargin`; `recent_releases` already passes it to TMDB discover as `min_rating`).
- Fallback when OMDb fails (daily limit, outage): IMDb's [non-commercial ratings dataset](https://developer.imdb.com/non-commercial-datasets/) (`data/imdb-ratings.tsv.gz`, ~9 MB, downloaded at most once a day). It has IMDb rating and votes only; such records carry `ratings.imdb_source: "imdb-dataset"`.
- Each response reports `ratings_lookups`: `cached`, `prefiltered`, `omdb_requests`, `dataset_fallback`.

## How "newly added" works

- Each `whats_new_on_streaming` call fetches every configured catalog (region × service × movie/tv, titles with ≥ 200 TMDB votes) via TMDB discover. Snapshots younger than 12 h are reused.
- `data/catalog.json` records per title and region/service when it was first and last seen.
- The first snapshot of a source is a baseline and never counts as added. Results start with the second snapshot, so a weekly or monthly visit gives the most useful lists.
- A title absent for more than 30 days and back again counts as newly added. Shorter gaps are treated as noise in the provider data.
- Known false positive: a title that newly crosses 200 TMDB votes appears as added. These are mostly very recent releases.
- "Added" is the date of the snapshot that first saw the title, not the exact day.

Snapshot time grows with services × countries. Reference: 4 services in 3 countries is ~18k listings, ~900 TMDB requests, ~1 min.

## Layout

```
.mcp.json                       project-scoped MCP config
CLAUDE.md                       answer format (table columns)
.claude/settings.json           enables the project servers
.claude/skills/new-releases/    skill: how Claude uses the tools
mcp/streaming/                  server.mjs (tools), core.mjs (logic), lib.mjs, imdb-dataset.mjs (OMDb fallback),
                                cli.mjs (debug), config.example.json (template), config.json (yours, gitignored)
bin/run-tmdb.mjs                loads .env, runs tmdb-mcp
bin/run-trakt.mjs               loads .env + Trakt tokens, refreshes the token, runs mcp-trakt
scripts/trakt-auth.mjs          Trakt PKCE login
scripts/verify.mjs              starts each server and runs sample calls
data/catalog.json               catalog snapshots (gitignored)
data/providers.json             TMDB provider lists per country (gitignored)
data/my-list.md                 seen/ignored titles (gitignored)
data/ratings-cache.json         OMDb results (gitignored)
data/imdb-ratings.tsv.gz        IMDb ratings dataset, OMDb fallback (gitignored)
```

Everything stays in this folder: secrets in `.env` and `.secrets/`, npm cache in `.npm-cache/` (via `.npmrc`), no global installs. `@kud/mcp-trakt`'s own `setup` command stores tokens in the macOS Keychain; `scripts/trakt-auth.mjs` replaces it.

Debug a tool without Claude:

```bash
node mcp/streaming/cli.mjs recent_releases '{"type":"movie","min_age":16}'
```

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `omdb_failures` and `imdb_source: "imdb-dataset"` in output | OMDb daily limit (1,000) reached or OMDb down | Nothing to do: IMDb scores come from the dataset; RT/Metacritic return after the reset |
| `whats_new_on_streaming` returns nothing | Only a baseline snapshot exists | Ask again ≥ 12 h later, or use `recent_releases` |
| `trakt` shows as failed in `/mcp` | Trakt not configured | Run `npm run trakt:auth`, or remove `trakt` from `.mcp.json` |
| Servers missing from `/mcp` | Claude Code not started in this folder, or servers not approved | Start `claude` from the repo root; check `.claude/settings.json` |
| Servers fail to start with "node: not found" | `node` not on the PATH Claude Code sees (common with nvm and the desktop app) | Replace `"command": "node"` in `.mcp.json` with the absolute path from `which node` |
| A service never appears in results | Name doesn't match TMDB's (see `services not found on TMDB` in the server log), or the provider list is outdated | Fix the name in `services`; delete `data/providers.json` to refresh the lists |
| `npm run trakt:auth` fails with a redirect error | Redirect URI in the Trakt app doesn't match | Set it to exactly `http://localhost:8765/callback` |

## Limits

- OMDb free tier: 1,000 requests/day. With the cache, a first wide run can use a few hundred; repeats use few. Beyond the limit, IMDb scores come from the IMDb dataset.
- `recent_releases` reads at most `maxPagesPerQuery` × 20 titles per query and country, most popular first.
- Availability is JustWatch data via TMDB. It updates roughly daily and sometimes flaps.
- Trakt access tokens last 7 days. The wrapper refreshes them on start when less than 24 h remain.

## Data sources and attribution

- This product uses the TMDB API but is not endorsed or certified by TMDB. https://www.themoviedb.org
- Streaming availability: [JustWatch](https://www.justwatch.com), via TMDB.
- IMDb, Rotten Tomatoes and Metacritic ratings: [OMDb API](https://www.omdbapi.com) (free key for non-commercial use).
- Fallback IMDb ratings: information courtesy of IMDb (https://www.imdb.com), [non-commercial datasets](https://developer.imdb.com/non-commercial-datasets/), personal use.
- Watch history: [Trakt](https://trakt.tv) (optional).

Check each service's terms before using this beyond personal use.

## License

MIT, see [LICENSE](LICENSE).
