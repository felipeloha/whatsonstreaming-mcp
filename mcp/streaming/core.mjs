// whatsNew / recentReleases: return enriched title records, no formatting.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT, cfg, iso, daysAgo, log, call, tmdb, pool, discoverAll,
  resolveRegions, resolveServices, providerIds, serviceOf, loadMyList, normTitle, resolveGenres, initServices,
} from "./lib.mjs";
import { refreshDataset, datasetRatings } from "./imdb-dataset.mjs";

const DATA_DIR = join(ROOT, "data");
const DB_FILE = join(DATA_DIR, "catalog.json");

// ---------------------------------------------------------------- enrichment

const RATINGS_FILE = join(DATA_DIR, "ratings-cache.json");
const DAY = 86400e3;
// IMDb scores barely move once a title has votes; young titles (few votes) are refreshed sooner.
const ratingsTtl = (e) => (e.votes != null && e.votes < 5000 ? 2 : 7) * DAY;

function loadRatingsCache() {
  return existsSync(RATINGS_FILE) ? JSON.parse(readFileSync(RATINGS_FILE, "utf8")) : {};
}
function saveRatingsCache(cache) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(RATINGS_FILE + ".tmp", JSON.stringify(cache));
  renameSync(RATINGS_FILE + ".tmp", RATINGS_FILE);
}

// One OMDb request by IMDb id. Throws on quota/network errors so they aren't cached.
async function omdb(imdbId) {
  const res = await fetch(`https://www.omdbapi.com/?i=${imdbId}&apikey=${process.env.OMDB_API_KEY}`);
  const j = await res.json().catch(() => ({}));
  if (j.Response === "False") {
    if (/not found|incorrect imdb id/i.test(j.Error ?? "")) return { imdb: null };
    throw new Error(`OMDb: ${j.Error ?? res.status}`);
  }
  if (!res.ok) throw new Error(`OMDb: HTTP ${res.status}`);
  const num = (v) => (v && v !== "N/A" ? Number(String(v).replace(/[^\d.]/g, "")) : null);
  return {
    imdb: num(j.imdbRating), votes: num(j.imdbVotes), metacritic: num(j.Metascore),
    rt: j.Ratings?.find((x) => x.Source === "Rotten Tomatoes")?.Value ?? null,
    awards: j.Awards && j.Awards !== "N/A" ? j.Awards : null,
  };
}

// Sets c.genres, c.tmdb {avg, votes} and c.omdb / c.imdb. OMDb is queried only for titles that
// pass the genre filters, aren't cached (data/ratings-cache.json), and whose TMDB score is
// within cfg.tmdbPrefilterMargin of minImdb. If OMDb fails, IMDb rating + votes come from the
// IMDb dataset (no RT/Metacritic/awards). Returns OMDb failure reasons and usage counts.
async function addRatings(cands, { minImdb, genreNames }) {
  const datasetReady = refreshDataset();
  for (const type of ["tv", "movie"]) {
    const list = cands.filter((c) => c.type === type);
    const batches = [];
    for (let i = 0; i < list.length; i += 20) batches.push(list.slice(i, i + 20));
    await pool(batches, 2, async (batch) => {
      const r = await call(type === "tv" ? "get_tv_shows" : "get_movies", { ids: batch.map((c) => c.id), include_ratings: false });
      const byId = new Map(batch.map((c) => [c.id, c]));
      for (const card of r.results) {
        const c = byId.get(card.id);
        if (!c) continue;
        c.genres = card.genres ?? [];
        c.tmdb = { avg: card.vote_average, votes: card.vote_count };
      }
    });
  }

  const cache = loadRatingsCache();
  const margin = cfg.tmdbPrefilterMargin ?? 1.0;
  const failures = new Map();
  const usage = { cached: 0, prefiltered: 0, omdb_requests: 0, dataset_fallback: 0 };
  const todo = [];
  for (const c of cands) {
    if (!passesScore(c, 0, genreNames)) continue;
    const hit = cache[`${c.type}:${c.id}`];
    if (hit && Date.now() - hit.at < ratingsTtl(hit)) { c.omdb = hit; usage.cached++; continue; }
    // A TMDB score well below the IMDb minimum (with enough votes to mean something) rarely ends up above it.
    if (minImdb > 0 && c.tmdb?.votes >= 50 && c.tmdb.avg < minImdb - margin) { usage.prefiltered++; continue; }
    todo.push(c);
  }
  let quotaHit = false;
  const fail = (reason) => failures.set(reason, (failures.get(reason) ?? 0) + 1);
  await datasetReady;
  await pool(todo, 4, async (c) => {
    const { imdb_id } = await tmdb(`/${c.type}/${c.id}/external_ids`).catch(() => ({}));
    if (!imdb_id) return fail("no IMDb id on TMDB");
    if (!quotaHit) {
      try {
        usage.omdb_requests++;
        c.omdb = { ...(await omdb(imdb_id)), at: Date.now() };
        cache[`${c.type}:${c.id}`] = c.omdb;
        return;
      } catch (e) {
        // After the daily limit, the remaining titles go straight to the dataset.
        if (/limit/i.test(e.message)) quotaHit = true;
        fail(e.message.slice(0, 200));
      }
    }
    const d = (await datasetRatings())?.get(imdb_id);
    if (d) { c.omdb = { ...d, source: "imdb-dataset" }; usage.dataset_fallback++; }
  });
  saveRatingsCache(cache);
  for (const c of cands) c.imdb = c.omdb?.imdb ?? null;
  return { omdb_failures: [...failures].map(([reason, titles]) => ({ reason, titles })), usage };
}

// genreNames: Map type → Set of genre names (from the genres parameter), or null.
function passesScore(c, minImdb, genreNames) {
  const wanted = genreNames?.get(c.type);
  if (wanted && !(c.genres ?? []).some((g) => wanted.has(g))) return false;
  const excluded = new Set(cfg.excludeGenres ?? []);
  // min_imdb 0 disables the score filter, so titles without an IMDb rating pass too.
  const scoreOk = minImdb <= 0 || (c.imdb != null && c.imdb >= minImdb);
  return scoreOk && !(c.genres ?? []).some((g) => excluded.has(g));
}

const RELEASE_TYPES = { 1: "premiere", 2: "theatrical_limited", 3: "theatrical", 4: "digital", 5: "physical", 6: "tv" };

// Movie release dates by type: earliest worldwide premiere/theatrical, and per
// region the theatrical and digital (VOD/streaming) dates.
async function movieDates(id, regions) {
  const { results } = await tmdb(`/movie/${id}/release_dates`);
  const all = results.flatMap((c) => c.release_dates.map((d) => ({
    region: c.iso_3166_1, type: RELEASE_TYPES[d.type], date: d.release_date.slice(0, 10), note: d.note || undefined,
  })));
  const earliest = (f) => all.filter(f).map((d) => d.date).sort()[0] ?? null;
  const first = [...all].sort((a, b) => a.date.localeCompare(b.date))[0];
  const by_region = {};
  for (const r of regions) {
    const own = all.filter((d) => d.region === r);
    if (!own.length) continue;
    by_region[r] = {
      theatrical: own.filter((d) => d.type.startsWith("theatrical")).map((d) => d.date).sort()[0] ?? null,
      digital: [...new Set(own.filter((d) => d.type === "digital").map((d) => d.date))].sort(),
    };
  }
  return {
    first_release: first?.date ?? null,
    // e.g. "premiere, IT, Venice International Film Festival" or "digital, US, Netflix"
    first_release_info: first ? [first.type, first.region, first.note].filter(Boolean).join(", ") : null,
    premiere: earliest((d) => d.type === "premiere"),
    theatrical: earliest((d) => d.type.startsWith("theatrical")),
    digital: earliest((d) => d.type === "digital"),
    by_region,
  };
}

async function availability(type, id, regions) {
  const out = {};
  for (const region of regions) {
    const wp = await call("get_watch_providers", { media_type: type, id, region });
    for (const s of new Set((wp.streaming ?? []).map(serviceOf).filter(Boolean))) (out[s] ??= []).push(region);
  }
  return out;
}

// Age ratings → minimum age. DE (FSK) first, then US, then GB.
const AGE_MAPS = {
  US: { G: 0, "TV-Y": 0, "TV-G": 0, PG: 6, "TV-Y7": 6, "TV-Y7-FV": 6, "TV-PG": 6, "PG-13": 12, "TV-14": 14, R: 16, "TV-MA": 16, "NC-17": 18 },
  GB: { U: 0, PG: 6, "12": 12, "12A": 12, "15": 15, "18": 18, R18: 18 },
};
function ageRating(certs = {}) {
  const de = parseInt(certs.DE, 10);
  if (!Number.isNaN(de)) return { age: de, label: `FSK ${de}` };
  for (const region of ["US", "GB"]) {
    const age = AGE_MAPS[region][certs[region]];
    if (age != null) return { age, label: `${region} ${certs[region]}` };
  }
  return null;
}

// Full record, or null if below minAge. Second OMDb lookup is usually served from tmdb-mcp's cache.
async function buildRecord(c, regions, { details, minAge }) {
  const full = await call(c.type === "tv" ? "get_tv" : "get_movie", { id: c.id, include_ratings: false });
  const age = ageRating(full.certifications);
  // Unrated titles pass: common for very new or non-Western titles.
  if (minAge > 0 && age && age.age < minAge) return null;
  const r = c.omdb ?? {};
  const rec = {
    category: c.category,
    type: c.type,
    age_rating: age?.label ?? "unrated",
    title: full.name ?? full.title,
    original_title: full.original_name ?? full.original_title,
    original_language: full.original_language,
    origin_country: full.origin_country,
    genres: full.genres,
    ratings: {
      imdb: r.imdb ?? null,
      imdb_votes: r.votes ?? 0,
      rotten_tomatoes: r.rt ?? null,
      metacritic: r.metacritic ?? null,
      // "imdb-dataset" when OMDb failed: IMDb rating only, no RT/Metacritic.
      imdb_source: r.source ?? null,
      tmdb: full.vote_average, tmdb_votes: full.vote_count,
    },
    availability: await availability(c.type, c.id, regions),
    imdb_url: full.imdb_url,
  };
  if (details) {
    rec.overview = full.overview;
    rec.awards = r.awards ?? null;
    rec.ids = { tmdb: c.id, imdb: full.imdb_id };
    rec.tmdb_url = full.tmdb_url;
  }
  if (c.type === "movie") {
    rec.runtime_min = full.runtime_minutes;
    rec.dates = await movieDates(c.id, regions);
  } else {
    const seasons = (full.seasons ?? []).filter((s) => s.season_number > 0);
    rec.status = full.status;
    rec.seasons_total = full.number_of_seasons;
    rec.episode_runtime_min = full.episode_run_time?.[0] ?? null;
    rec.networks = full.networks?.map((n) => n.name ?? n);
    rec.dates = {
      first_air: full.first_air_date,
      last_air: full.last_air_date,
      latest_season: c.season ?? seasons.filter((s) => s.air_date && s.air_date <= iso(new Date())).at(-1) ?? null,
      next_episode: full.next_episode_to_air?.air_date ?? null,
    };
  }
  if (c.added) rec.dates.added_to_service = c.added;
  return rec;
}

// Drops null/empty values to keep tool output small.
const compact = (v) => JSON.parse(JSON.stringify(v, (k, x) =>
  x === null || (Array.isArray(x) && !x.length) ? undefined : x));

// Drops candidates on data/my-list.md before OMDb lookups; hidden titles are reported by name.
// Series seen up to a season stay as candidates with c.seenUpTo; seasonCheck drops them later.
function dropMyList(cands, o, hiddenOut) {
  if (o.include_hidden) return cands;
  const list = loadMyList();
  return cands.filter((c) => {
    const e = list.get(normTitle(c.title));
    if (!e) return true;
    if (e.upTo && c.type === "tv") { c.seenUpTo = e.upTo; return true; }
    hiddenOut.add(c.title);
    return false;
  });
}

// Null if the newest aired season was already seen.
function seasonCheck(c, rec, hiddenOut) {
  if (!rec || !c.seenUpTo) return rec;
  const latest = rec.dates.latest_season?.season_number ?? 0;
  if (latest > c.seenUpTo) { rec.seen_up_to_season = c.seenUpTo; return rec; }
  hiddenOut.add(`${rec.title} (seen up to S${c.seenUpTo})`);
  return null;
}

// cfg.excludeLanguages drops original languages entirely. Per-language stricter minimum
// (cfg.minImdbByLanguage, e.g. {"ko": 8.5}); min_imdb 0 disables that one.
function passesLanguage(rec, minImdb) {
  if (cfg.excludeLanguages?.includes(rec.original_language)) return false;
  const min = cfg.minImdbByLanguage?.[rec.original_language];
  return !min || minImdb <= 0 || (rec.ratings.imdb ?? 0) >= min;
}

async function genreFilter(types, names) {
  if (!names?.length) return null;
  const out = new Map();
  for (const t of types) out.set(t, new Set((await resolveGenres(t, names)).map((g) => g.name)));
  return out;
}

const byScore = (a, b) => (b.ratings.imdb ?? 0) - (a.ratings.imdb ?? 0) || b.ratings.imdb_votes - a.ratings.imdb_votes;

// ------------------------------------------------------------------ snapshot

function loadDb() {
  return existsSync(DB_FILE)
    ? JSON.parse(readFileSync(DB_FILE, "utf8"))
    : { version: 1, snapshots: [], sources: {}, titles: {} };
}

function saveDb(db) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(DB_FILE + ".tmp", JSON.stringify(db));
  renameSync(DB_FILE + ".tmp", DB_FILE);
}

// Records every listing of every configured service/region. A source (region|service|type)
// seen for the first time is baseline: its catalog doesn't count as newly added.
async function takeSnapshot(db) {
  const snap = cfg.snapshot;
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const jobs = Object.entries(cfg.regions).flatMap(([region, svcs]) =>
    Object.entries(svcs).flatMap(([svc, ids]) => ["movie", "tv"].map((type) => ({ region, svc, ids, type }))));
  let failed = 0, listings = 0;
  await pool(jobs, 4, async ({ region, svc, ids, type }) => {
    const sourceKey = `${region}|${svc}|${type}`;
    let results;
    try {
      results = await discoverAll(type === "tv" ? "discover_tv" : "discover_movies", {
        with_watch_providers: ids.join("|"), watch_region: region,
        with_watch_monetization_types: ["flatrate"], min_votes: snap.minTmdbVotes, sort_by: "vote_count.desc",
      });
    } catch (e) {
      failed++;
      log(`snapshot skipped ${sourceKey}: ${e.message}`);
      return;
    }
    const baseline = !db.sources[sourceKey];
    db.sources[sourceKey] ??= today;
    const seenKey = `${region}|${svc}`;
    for (const it of results) {
      const t = (db.titles[`${type}:${it.id}`] ??= { title: it.title ?? it.name, year: it.year, seen: {} });
      const s = t.seen[seenKey];
      if (!s) {
        t.seen[seenKey] = { first: today, last: today, ...(baseline && { baseline: true }) };
      } else {
        // Back after a long absence = newly added; short gaps are provider-data flapping.
        if ((Date.parse(today) - Date.parse(s.last)) / 86400e3 > snap.returnAfterDays) {
          s.first = today;
          delete s.baseline;
        }
        s.last = today;
      }
    }
    listings += results.length;
  });
  if (failed < jobs.length) {
    db.snapshots.push(now);
    saveDb(db);
  }
  return { taken_at: now, listings, failed_catalogs: failed };
}

// ------------------------------------------------------------------- public

export async function whatsNew(o = {}) {
  await initServices();
  const regions = resolveRegions(o.regions);
  const services = resolveServices(o.services);
  const types = o.type && o.type !== "all" ? [o.type] : ["tv", "movie"];
  const minImdb = o.min_imdb ?? cfg.minImdb;
  const minVotes = o.min_votes ?? cfg.minImdbVotes;
  const limit = o.limit ?? 20;

  const db = loadDb();
  const last = db.snapshots.at(-1);
  const fresh = last && Date.now() - Date.parse(last) < cfg.snapshot.reuseHours * 3600e3;
  let snapshot = { reused: last ?? null };
  if (o.snapshot !== false && (o.refresh || !fresh)) snapshot = await takeSnapshot(db);

  const since = o.since
    ?? (o.days && iso(daysAgo(o.days)))
    ?? (db.snapshots.length >= 2 ? db.snapshots.at(-2).slice(0, 10) : null);
  const meta = {
    snapshot, snapshots: db.snapshots.length, first_snapshot: db.snapshots[0]?.slice(0, 10) ?? null,
    added_after: since, regions, services, min_imdb: minImdb, min_votes: minVotes, min_age: o.min_age ?? cfg.minAge,
  };
  if (!since) return { ...meta, note: "Only a baseline snapshot exists. Titles added from now on show up on later runs.", titles: [] };

  const added = [];
  for (const [key, t] of Object.entries(db.titles)) {
    const [type, id] = key.split(":");
    if (!types.includes(type)) continue;
    const addedTo = {};
    for (const [seenKey, s] of Object.entries(t.seen)) {
      const [region, svc] = seenKey.split("|");
      // first > since: the snapshot taken on the `since` day itself is the comparison base.
      if (s.baseline || s.first <= since || !regions.includes(region) || !services.includes(svc)) continue;
      addedTo[seenKey] = s.first;
    }
    if (Object.keys(addedTo).length) added.push({ type, id: Number(id), title: t.title, category: "added", added: addedTo });
  }

  const hidden = new Set();
  const visible = dropMyList(added, o, hidden);
  const genreNames = await genreFilter(types, o.genres);
  const { omdb_failures, usage } = await addRatings(visible, { minImdb, genreNames });
  const passing = visible.filter((c) => passesScore(c, minImdb, genreNames));
  const records = (await pool(passing, 4, async (c) =>
    seasonCheck(c, await buildRecord(c, regions, { details: o.details, minAge: o.min_age ?? cfg.minAge }), hidden)))
    .filter((r) => r && r.ratings.imdb_votes >= minVotes && passesLanguage(r, minImdb))
    .sort(byScore);
  return {
    ...meta, newly_listed: added.length, matching: records.length,
    ...(hidden.size && { hidden_by_my_list: [...hidden] }),
    ratings_lookups: usage,
    ...(omdb_failures.length && { omdb_failures }),
    titles: compact(records.slice(0, limit)),
  };
}

export async function recentReleases(o = {}) {
  await initServices();
  const regions = resolveRegions(o.regions);
  const services = resolveServices(o.services);
  const types = o.type && o.type !== "all" ? [o.type] : ["tv", "movie"];
  const minImdb = o.min_imdb ?? cfg.minImdb;
  const minVotes = o.min_votes ?? cfg.minImdbVotes;
  const days = o.days ?? cfg.days;
  const movieDays = o.movie_days ?? o.days ?? cfg.movieDays;
  const limit = o.limit ?? 20;
  const today = iso(new Date());
  const start = iso(daysAgo(days));
  const movieStart = iso(daysAgo(movieDays));

  const genreNames = await genreFilter(types, o.genres);
  const genreIds = new Map();
  if (genreNames) for (const t of types) genreIds.set(t, (await resolveGenres(t, o.genres)).map((g) => g.id));
  const withGenres = (t) => genreNames ? { with_genres: genreIds.get(t).join("|") } : {};
  // Types with no matching genre (e.g. a movie-only genre asked for tv) are skipped.
  const activeTypes = types.filter((t) => !genreNames || genreIds.get(t).length);

  const candidates = new Map();
  const add = (type, category, items) => {
    for (const it of items) {
      const key = `${type}:${it.id}`;
      const c = candidates.get(key);
      if (!c) candidates.set(key, { type, id: it.id, title: it.title ?? it.name, category });
      else if (category === "new_series") c.category = category;
    }
  };
  for (const region of regions) {
    const ids = providerIds(region, services);
    if (!ids.length) continue;
    const base = {
      with_watch_providers: ids.join("|"), watch_region: region, with_watch_monetization_types: ["flatrate"],
      min_votes: cfg.minTmdbVotes, sort_by: "popularity.desc",
      // Same margin as the OMDb prefilter, applied by TMDB so pages hold only plausible titles.
      ...(minImdb > 0 && { min_rating: minImdb - (cfg.tmdbPrefilterMargin ?? 1.0) }),
    };
    const pages = cfg.maxPagesPerQuery;
    if (activeTypes.includes("tv")) {
      add("tv", "new_series", await discoverAll("discover_tv", { ...base, ...withGenres("tv"), release_date_gte: start, release_date_lte: today }, pages));
      add("tv", "new_season", await discoverAll("discover_tv", {
        ...base, ...withGenres("tv"), air_date_gte: start, air_date_lte: today, release_date_lte: iso(daysAgo(days + 1)),
      }, pages));
    }
    if (activeTypes.includes("movie")) {
      add("movie", "movie", await discoverAll("discover_movies", { ...base, ...withGenres("movie"), release_date_gte: movieStart, release_date_lte: today }, pages));
    }
  }

  const hidden = new Set();
  const all = dropMyList([...candidates.values()], o, hidden);
  const { omdb_failures, usage } = await addRatings(all, { minImdb, genreNames });
  const passing = all.filter((c) => passesScore(c, minImdb, genreNames));
  const records = (await pool(passing, 4, async (c) => {
    if (c.category === "new_season") {
      // Keep only shows whose newest season premiered inside the window.
      const full = await call("get_tv", { id: c.id, include_ratings: false });
      const season = (full.seasons ?? [])
        .filter((s) => s.season_number > 0 && s.air_date && s.air_date <= today).at(-1);
      if (!season || season.air_date < start) return null;
      c.season = season;
    }
    return seasonCheck(c, await buildRecord(c, regions, { details: o.details, minAge: o.min_age ?? cfg.minAge }), hidden);
  }))
    .filter((r) => r && r.ratings.imdb_votes >= minVotes && passesLanguage(r, minImdb))
    // availability is checked for all services; keep titles on a requested one.
    .filter((r) => services.some((s) => r.availability[s]))
    .sort(byScore);
  return {
    series_since: start, movies_since: movieStart, regions, services, min_imdb: minImdb, min_votes: minVotes, min_age: o.min_age ?? cfg.minAge,
    candidates: all.length, matching: records.length,
    ...(hidden.size && { hidden_by_my_list: [...hidden] }),
    ratings_lookups: usage,
    ...(omdb_failures.length && { omdb_failures }),
    titles: compact(records.slice(0, limit)),
  };
}
