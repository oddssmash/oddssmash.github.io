// BS2R2-D07: fresh-game (2026-11-30..12-13) checks of (1) the W3 hero part vs pre-draft, (2) the 7-day phase-1 watchlist,
// (3) the "expect banned vs team" list. Nothing is chosen here: every setting is frozen from round 1 (chosen on older A)
// or from the shipped draftlab.json. Reads local files only (fresh games = d10's copy of the published site series).
// Run: node scripts/dota2/bs2r2-d07-fresh.mjs   -> data/dota2/bs2r2-d07-fresh.json
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const J = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const M = J("data/dota2/matches.json").matches, L = J("data/dota2/leagues.json"), H = J("data/dota2/heroes.json").heroes;
const SS0 = J("data/dota2/bs2-d10-site-series.json"), SS = Array.isArray(SS0) ? SS0 : Object.values(SS0), LAB = J("public-dota2/data/draftlab.json");
const r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const DAY = 86400, LOCAL_END = Math.max(...M.map((m) => m.t));
const EX = (n) => /streamer|party to play|ticu/i.test(n || "") || /[㐀-鿿]/.test(n || "");
const mulberry = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const SEED = 20261214, NB = 2000;
const boot = (rows, stat) => { const cl = new Map(); for (const r of rows) { if (!cl.has(r.c)) cl.set(r.c, []); cl.get(r.c).push(r); } const k = [...cl.keys()], rnd = mulberry(SEED), v = []; for (let b = 0; b < NB; b++) { const rs = []; for (let i = 0; i < k.length; i++) rs.push(...cl.get(k[Math.floor(rnd() * k.length)])); const x = stat(rs); if (isFinite(x)) v.push(x); } v.sort((a, b) => a - b); return [r4(v[Math.floor(0.025 * v.length)]), r4(v[Math.floor(0.975 * v.length) - 1])]; };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

// ---------- unified game list: local (older) + fresh site games ----------
const U = [];
for (const m of M) { if (EX(L[m.lg]?.name) || !m.dr) continue; const tk = m.dr.split(",").filter(Boolean); if (tk.length !== 24) continue;
  const ph1 = [[], []], ph1Ban = [[], []]; let pi = 0, bi = 0; for (const t of tk) { const s = +t[1], h = +t.split(":")[1]; if (t[0] === "p") { if (pi < 2) ph1[s].push(h); pi++; } else { if (bi < 7) { ph1[s].push(h); ph1Ban[s].push(h); } bi++; } }
  U.push({ t: m.t, team: [m.r, m.d], ph1, ph1Ban, fresh: false }); }
const FR = [];
for (const s of SS) { if (EX(s.league)) continue; for (const g of s.games || []) { const t = Date.parse(s.date) / 1000; if (t <= LOCAL_END || !g.order || g.order.length !== 24) continue;
  const ph1 = { a: [], b: [] }, ph1Ban = { a: [], b: [] }; let pi = 0, bi = 0; for (const [ph, side, h] of g.order) { if (ph === 1) { if (pi < 2) ph1[side].push(h); pi++; } else { if (bi < 7) { ph1[side].push(h); ph1Ban[side].push(h); } bi++; } }
  const x = { t: t + (g.n || 0), team: [s.aId, s.bId], ph1: [ph1.a, ph1.b], ph1Ban: [ph1Ban.a, ph1Ban.b], fresh: true, c: s.id, g, pickA: g.pickA, pickB: g.pickB };
  U.push(x); FR.push(x); } }
U.sort((a, b) => a.t - b.t);
const before = (t, lb) => U.filter((g) => g.t < t && g.t >= t - lb * DAY);
const topK = (cnt, k) => [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map((x) => x[0]);

// ---------- (2) phase-1 watchlist (frozen round-1 winner: 7 d, decay 3.5 d) vs round-1 worst (120 d flat) ----------
const p1List = (t, lb, tau) => { const c = new Map(); for (const g of before(t, lb)) { const w = tau ? Math.exp(-(t - g.t) / (tau * DAY)) : 1; for (const h of [...g.ph1[0], ...g.ph1[1]]) c.set(h, (c.get(h) || 0) + w); } return new Set(topK(c, 10)); };
const p1Rows = FR.map((g) => { const a = p1List(g.t, 7, 3.5), b = p1List(g.t, 120, 0), hs = [...g.ph1[0], ...g.ph1[1]]; return { c: g.c, hits7: hs.filter((h) => a.has(h)).length, hits120: hs.filter((h) => b.has(h)).length }; });

// ---------- (3) expect-banned-vs-team (frozen: 60 d, m=5) vs 7-day global top-5 ----------
const vsRows = [];
for (const g of FR) for (const s of [0, 1]) { const tm = g.team[s], gs = before(g.t, 60); const vs = new Map(), glob = new Map(); let nT = 0;
  for (const q of gs) { for (const z of [0, 1]) for (const h of q.ph1[z]) glob.set(h, (glob.get(h) || 0) + 1); for (const z of [0, 1]) if (q.team[z] === tm) { nT++; for (const h of q.ph1Ban[1 - z]) vs.set(h, (vs.get(h) || 0) + 1); } }
  if (nT < 8) continue; const sc = new Map(); for (const [h, c] of glob) sc.set(h, 5 * c / gs.length / 2); for (const [h, c] of vs) sc.set(h, (sc.get(h) || 0) + c);
  const list = topK(sc, 5), g7 = [...p1List(g.t, 7, 3.5)].slice(0, 5); const act = g.ph1Ban[1 - s];
  vsRows.push({ c: g.c, prec: act.filter((h) => list.includes(h)).length / 5, prec7: act.filter((h) => g7.includes(h)).length / 5, gain: (act.filter((h) => list.includes(h)).length - act.filter((h) => g7.includes(h)).length) / 5 }); }

// ---------- (1) W3 hero part on fresh games: post = logit(site pA) + D * (sum heroEffect A - sum heroEffect B) ----------
// Frozen from shipped draftlab.json (asOf 2026-11-29): heroes[h][0] = winEffectLogit, formula.D. Comfort features are NOT included
// (needs the model's player state), so this tests the hero part only, which is the part fitted on data up to 2026-11-29.
const D = LAB.formula.D, HE = LAB.heroes, lg = (p) => Math.log(p / (1 - p)), sg = (x) => 1 / (1 + Math.exp(-x));
const w3Rows = FR.filter((g) => g.g.pA != null && g.pickA?.length === 5 && g.pickB?.length === 5).map((g) => { const ef = (ps) => ps.reduce((a, h) => a + (HE[h]?.[0] || 0), 0); const y = g.g.winA ? 1 : 0, pre = g.g.pA, post = sg(lg(pre) + D * (ef(g.pickA) - ef(g.pickB)));
  return { c: g.c, y, pre, post, old: g.g.pDraftA, bPre: (pre - y) ** 2, bPost: (post - y) ** 2, dB: (post - y) ** 2 - (pre - y) ** 2, llPre: -Math.log(y ? pre : 1 - pre), llPost: -Math.log(y ? post : 1 - post), hitPre: (pre >= 0.5) === !!y ? 1 : 0, hitPost: (post >= 0.5) === !!y ? 1 : 0 }; });
const oldRows = w3Rows.filter((r) => r.old != null).map((r) => ({ ...r, dBold: (r.old - r.y) ** 2 - r.bPre }));
const k = (key) => (rs) => mean(rs.map((r) => r[key]));

const OUT = {
  meta: { script: "scripts/dota2/bs2r2-d07-fresh.mjs", run: "node scripts/dota2/bs2r2-d07-fresh.mjs", seed: SEED, bootstrap: `${NB} series-cluster resamples`, freshFrom: new Date(LOCAL_END * 1000).toISOString(), freshGames: FR.length, freshSource: "data/dota2/bs2-d10-site-series.json (published site copy fetched by d10)", nothingChosenHere: true },
  w3HeroPartFresh: { note: "pre = published pre-draft pA (old pre layer); post = pre + draftlab D x hero effects (W3 hero part, frozen asOf 2026-11-29); comfort part omitted", n: w3Rows.length, D,
    brierPre: r4(k("bPre")(w3Rows)), brierPost: r4(k("bPost")(w3Rows)), dBrier: r4(k("dB")(w3Rows)), dBrierCi95: boot(w3Rows, k("dB")), loglossPre: r4(k("llPre")(w3Rows)), loglossPost: r4(k("llPost")(w3Rows)), hitPre: r4(k("hitPre")(w3Rows)), hitPost: r4(k("hitPost")(w3Rows)),
    publishedOldDraftLayer: { n: oldRows.length, dBrierOldMinusPre: r4(k("dBold")(oldRows)), ci95: boot(oldRows, k("dBold")), dBrierW3heroMinusPre_sameGames: r4(k("dB")(oldRows)), ci95W3: boot(oldRows, k("dB")) } },
  phase1WatchlistFresh: { n: p1Rows.length, chance: r4(9 * 10 / Object.keys(H).length), hits7dDecay: r4(k("hits7")(p1Rows)), ci95: boot(p1Rows, k("hits7")), hits120dFlat: r4(k("hits120")(p1Rows)), ci95_120: boot(p1Rows, k("hits120")) },
  bansVsTeamFresh: { teamGames: vsRows.length, precision5: r4(k("prec")(vsRows)), rolling7dGlobalPrecision5: r4(k("prec7")(vsRows)), gain: r4(k("gain")(vsRows)), ci95: boot(vsRows, k("gain")) },
};
fs.writeFileSync(path.join(ROOT, "data/dota2/bs2r2-d07-fresh.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify(OUT, null, 1));
