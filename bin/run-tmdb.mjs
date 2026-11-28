#!/usr/bin/env node
// Loads ./.env and runs tmdb-mcp in-process over stdio.
import { loadEnv, requireEnv, ROOT } from "./lib.mjs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

loadEnv();
requireEnv("TMDB_API_TOKEN");
process.env.TMDB_REGION ||= "DE";

await import(pathToFileURL(join(ROOT, "node_modules/tmdb-mcp/dist/index.js")).href);
