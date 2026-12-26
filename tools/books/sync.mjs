#!/usr/bin/env node
// Refresh the Books section from Goodreads.
//
//   node tools/books/sync.mjs            read the shelves, write app/public/books.json, re-render app/index.html
//   node tools/books/sync.mjs --render   no network: re-render app/index.html from the saved app/public/books.json
//   node tools/books/sync.mjs --dry-run  read the shelves and report, write nothing
//
// The deploy workflow runs the first form before every build and once an hour. The rules are in lib.mjs (refresh).
// For the workflow it prints `source=` (goodreads | live | saved) and `publish=` (true when the lists differ from
// the ones on the live site) to $GITHUB_OUTPUT.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { refresh, renderInto, validSnapshot } from "./lib.mjs";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const CONFIG = at("./config.json"), SAVED = at("../../app/public/books.json"), PAGE = at("../../app/index.html");
const args = new Set(process.argv.slice(2));

const readJson = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
const render = (data) => writeFileSync(PAGE, renderInto(readFileSync(PAGE, "utf8"), data));

async function get(url) {
  let last;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((r) => setTimeout(r, 2000 * i));
    try {
      const res = await fetch(url, {
        headers: { "user-agent": "Mozilla/5.0 (compatible; books-sync/1.0)", accept: "*/*" },
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) return await res.text();
      last = new Error(`HTTP ${res.status}`);
      if (res.status === 404) break;
    } catch (e) { last = e; }
  }
  throw last;
}

const config = readJson(CONFIG), saved = readJson(SAVED);
if (!config) throw new Error("tools/books/config.json is missing or not JSON");

if (args.has("--render")) {
  if (!validSnapshot(saved)) throw new Error("app/public/books.json is missing or malformed");
  render(saved);
  console.log("re-rendered app/index.html from the saved lists");
} else {
  const { data, source, publish, warning } = await refresh({ config, saved, get });
  if (warning) console.log(`::warning title=Goodreads did not answer::${warning}; keeping the ${source} lists`);
  console.log(`currently reading ${data.current.length}, favourites ${data.favourites.length}, read ${data.read.length}, ` +
    `to read ${data.toRead.length} (last change ${data.updated}, from ${source})`);
  if (data.current.length) console.log(`reading now: ${data.current.map((b) => b.title).join("; ")}`);
  if (!args.has("--dry-run")) {
    writeFileSync(SAVED, JSON.stringify(data, null, 2) + "\n");
    render(data);
  }
  const out = `source=${source}\npublish=${publish}\n`;
  process.stdout.write(out);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, out);
}
