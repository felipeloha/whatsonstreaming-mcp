// IMDb's non-commercial ratings dataset (https://developer.imdb.com/non-commercial-datasets/):
// rating + votes for every title. Fallback when OMDb fails (daily limit, outage).
// Downloaded at most once a day to data/imdb-ratings.tsv.gz (~9 MB).
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { ROOT, log } from "./lib.mjs";

const URL = "https://datasets.imdbws.com/title.ratings.tsv.gz";
const FILE = join(ROOT, "data", "imdb-ratings.tsv.gz");
const MAX_AGE = 86400e3;

let refreshing;
// Re-downloads if the file is missing or older than a day. Errors keep the old file.
export function refreshDataset() {
  if (existsSync(FILE) && Date.now() - statSync(FILE).mtimeMs < MAX_AGE) return Promise.resolve();
  refreshing ??= (async () => {
    try {
      const res = await fetch(URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      mkdirSync(join(ROOT, "data"), { recursive: true });
      await pipeline(Readable.fromWeb(res.body), createWriteStream(FILE + ".tmp"));
      renameSync(FILE + ".tmp", FILE);
      ratings = undefined;
    } catch (e) {
      log(`IMDb dataset download failed: ${e.message}`);
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}

let ratings;
// Map imdb_id → { imdb, votes }, or null if the file isn't available.
export async function datasetRatings() {
  await refreshDataset();
  if (!existsSync(FILE)) return null;
  ratings ??= (async () => {
    const map = new Map();
    const lines = createInterface({ input: createReadStream(FILE).pipe(createGunzip()) });
    for await (const line of lines) {
      const [id, rating, votes] = line.split("\t");
      if (id.startsWith("tt")) map.set(id, { imdb: Number(rating), votes: Number(votes) });
    }
    return map;
  })();
  return ratings;
}
