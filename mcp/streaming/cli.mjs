#!/usr/bin/env node
// Debug entry point: node mcp/streaming/cli.mjs <whats_new|recent_releases> ['{"type":"tv"}']
import { whatsNew, recentReleases } from "./core.mjs";
import { close } from "./lib.mjs";

const fns = { whats_new: whatsNew, recent_releases: recentReleases };
const [name, json] = process.argv.slice(2);
if (!fns[name]) {
  console.error(`usage: cli.mjs <${Object.keys(fns).join("|")}> [json-args]`);
  process.exit(1);
}
console.log(JSON.stringify(await fns[name](json ? JSON.parse(json) : {}), null, 2));
await close();
