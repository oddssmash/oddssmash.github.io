// bs2r2-d05: is the published (site) draft layer really worse than the site pre-draft chance on fresh games?
// Same rows as bs2-d10-fresh.mjs w3DraftFresh (site games after local data end, non-excluded, both pA and pDraftA present),
// rebuilt from data/dota2/bs2-d10-site-series.json. Paired, series-clustered bootstrap (seed 505, 4000 reps).
// Writes data/dota2/bs2r2-d05-draftlayer.json. Run: node scripts/dota2/bs2r2-d05-draftlayer.mjs
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const D = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "dota2"), rj = (f) => JSON.parse(fs.readFileSync(path.join(D, f), "utf8"));
const LOCAL_END = Date.parse("2026-11-29T21:23:42.000Z") / 1000, EXCL = /Streamers|Party To Play|互联网联赛|肛宝|护鼠宝|刀塔校运会|Ticu/i;
const rows = [];
for (const s of Object.values(rj("bs2-d10-site-series.json"))) { if (s.error || EXCL.test(s.league || "")) continue; const t0 = Date.parse(s.date) / 1000;
  s.games.forEach((x, i) => { if (t0 + i * 3300 <= LOCAL_END || x.pA == null || x.pDraftA == null) return; rows.push({ sid: s.id, y: x.winA ? 1 : 0, pre: x.pA, post: x.pDraftA, gi: i }); }); }
let seed = 505; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const br = (p, y) => (p - y) ** 2, ll = (p, y) => -(y ? Math.log(Math.max(p, 1e-9)) : Math.log(Math.max(1 - p, 1e-9))), hit = (p, y) => ((p >= 0.5) === (y === 1) ? 1 : 0);
const stat = (R) => { const m = (f) => R.reduce((a, r) => a + f(r), 0) / R.length; return { brierPre: m((r) => br(r.pre, r.y)), brierPost: m((r) => br(r.post, r.y)), dBrier: m((r) => br(r.post, r.y) - br(r.pre, r.y)), dLogloss: m((r) => ll(r.post, r.y) - ll(r.pre, r.y)), dHit: m((r) => hit(r.post, r.y) - hit(r.pre, r.y)), meanAbsShift: m((r) => Math.abs(r.post - r.pre)) }; };
const bySer = new Map(); for (const r of rows) { if (!bySer.has(r.sid)) bySer.set(r.sid, []); bySer.get(r.sid).push(r); }
const S = [...bySer.values()], B = { dBrier: [], dLogloss: [], dHit: [] };
for (let b = 0; b < 4000; b++) { const R = []; for (let i = 0; i < S.length; i++) R.push(...S[Math.floor(rnd() * S.length)]); const s = stat(R); for (const k in B) B[k].push(s[k]); }
const ci = (a) => { a.sort((x, y) => x - y); return [+a[99].toFixed(4), +a[3899].toFixed(4)]; }, r4 = (x) => +x.toFixed(4);
const full = stat(rows), out = { n: rows.length, series: S.length, ...Object.fromEntries(Object.entries(full).map(([k, v]) => [k, r4(v)])), ci95: { dBrier: ci(B.dBrier), dLogloss: ci(B.dLogloss), dHit: ci(B.dHit) }, shareBootPostWorseBrier: r4(B.dBrier.filter((x) => x > 0).length / 4000),
  game1Only: (() => { const s = stat(rows.filter((r) => r.gi === 0)); return { n: rows.filter((r) => r.gi === 0).length, dBrier: r4(s.dBrier), dHit: r4(s.dHit) }; })(), note: "post - pre; positive = published draft layer worse" };
fs.writeFileSync(path.join(D, "bs2r2-d05-draftlayer.json"), JSON.stringify(out, null, 1)); console.log(JSON.stringify(out));
