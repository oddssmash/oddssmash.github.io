// bs2r2-d05: full list of team-id pairs sharing a core (same logic as bs2-d05-roster-audit.mjs section 1a, all pairs kept).
// Writes data/dota2/bs2r2-d05-teampairs.json. Run: node scripts/dota2/bs2r2-d05-teampairs.mjs
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url";
const D = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "dota2"), rj = (f) => JSON.parse(fs.readFileSync(path.join(D, f), "utf8"));
const LEAGUES = rj("leagues.json"), TEAMS = rj("teams.json"), lname = (id) => LEAGUES[id]?.name || "", norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const ex = (id) => { const n = lname(id); return /streamer|party to play|ticu/i.test(n) || /[㐀-鿿]/.test(n); }, A0 = Date.parse("2026-03-24T00:00:00Z") / 1000;
const TG = new Map();
for (const g of rj("matches.json").matches.slice().sort((a, b) => a.t - b.t || a.id - b.id)) { if (ex(g.lg) || !g.r || !g.d || g.r === g.d || g.t < A0 || !g.pl) continue;
  const L = [[], []]; for (const x of g.pl.split(",")) { const a = x.split(":").map(Number); L[a[2] >= 128 ? 1 : 0].push(a[0]); }
  for (const s of [0, 1]) { const id = s ? g.d : g.r; if (!TG.has(id)) TG.set(id, []); TG.get(id).push({ t: g.t, accs: L[s] }); } }
const core = (rows) => { const c = new Map(); for (const r of rows) for (const a of r.accs) c.set(a, (c.get(a) || 0) + 1); return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map((e) => e[0]); };
const ti = [...TG.entries()].filter(([, r]) => r.length >= 3).map(([id, r]) => ({ id, n: r.length, t0: r[0].t, t1: r[r.length - 1].t, cf: new Set(core(r.slice(0, 10))), cl: new Set(core(r.slice(-10))), c: new Set(core(r)) }));
const pairs = [];
for (let i = 0; i < ti.length; i++) for (let j = i + 1; j < ti.length; j++) { const a = ti[i], b = ti[j], conc = a.t0 <= b.t1 && b.t0 <= a.t1;
  const ov = conc ? [...a.c].filter((x) => b.c.has(x)).length : (() => { const [e, l] = a.t1 < b.t0 ? [a, b] : [b, a]; return [...e.cl].filter((x) => l.cf.has(x)).length; })();
  if (ov >= 3) pairs.push({ a: a.id, b: b.id, nameA: TEAMS[a.id]?.name, nameB: TEAMS[b.id]?.name, gamesA: a.n, gamesB: b.n, overlap: ov, concurrent: conc, sameName: !!norm(TEAMS[a.id]?.name) && norm(TEAMS[a.id]?.name) === norm(TEAMS[b.id]?.name) }); }
const merge = pairs.filter((p) => p.concurrent && p.overlap >= 4);
fs.writeFileSync(path.join(D, "bs2r2-d05-teampairs.json"), JSON.stringify({ rule: "concurrent && overlap>=4 -> merge", nPairs: pairs.length, nMerge: merge.length, mergeGames: merge.reduce((s, p) => s + Math.min(p.gamesA, p.gamesB), 0), merge, allPairs: pairs }, null, 1));
console.log(pairs.length, merge.length);
