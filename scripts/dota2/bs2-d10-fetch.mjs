// bs2-d10: fetch our own published site data (https://oddssmash.github.io only) for series on/after 2026-11-15.
// Writes data/dota2/bs2-d10-site-series.json (one object: id -> series page). Run: node scripts/dota2/bs2-d10-fetch.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2"), BASE = "https://oddssmash.github.io/dota2/data/";
const get = async (f) => { const r = await fetch(BASE + f); if (!r.ok) throw new Error(`${f} ${r.status}`); return r.json(); };
const results = await get("results.json");
fs.writeFileSync(path.join(D, "bs2-d10-site-results.json"), JSON.stringify(results));
const want = results.filter((r) => r.date >= "2026-11-15");
const out = {};
for (const r of want) { try { out[r.id] = await get(`series/${r.id}.json`); } catch (e) { out[r.id] = { error: String(e.message), ...r }; } }
fs.writeFileSync(path.join(D, "bs2-d10-site-series.json"), JSON.stringify(out));
console.log(JSON.stringify({ results: results.length, from1129: want.length, fetched: Object.values(out).filter((x) => !x.error).length, errors: Object.values(out).filter((x) => x.error).length }));
