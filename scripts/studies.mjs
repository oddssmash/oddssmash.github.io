// STUDIES (owner request 2026-12-16): reel-style league studies and a page per player, built only from our own
// play-by-play (data/pbp) for the current regular season. Display only: nothing here feeds the projections,
// the simulation or any pick, and no sportsbook data is read.
//
//   node scripts/studies.mjs
//
// Writes public/data/studies.json (league tables + player index + late-scorer cautions), public/data/study-forward.json
// (the caution forward-test ledger, also kept in data/study-cautions.json) and public/data/studies/<playerId>.json
// (shot chart, points by quarter with league ranks, game-by-game points, clutch and three-point distance).
import fs from "node:fs";
import path from "node:path";
import { DATA, PUBLIC_DATA, readJSON, writeJSON } from "./lib/util.mjs";

const t0 = Date.now();
const PUB = process.env.CL_OUT ? path.resolve(process.env.CL_OUT) : PUBLIC_DATA;
const index = readJSON(path.join(PUB, "players.json"), []);
const NAME = Object.fromEntries(index.map((p) => [String(p.id), p]));
const dir = path.join(DATA, "pbp");
const all = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { return null; } }).filter(Boolean);
const season = Math.max(...all.filter((g) => g.stype === 2).map((g) => g.season));
const games = all.filter((g) => g.season === season && g.stype === 2 && !g.np && g.shots?.length).sort((a, b) => a.date.localeCompare(b.date));
if (!games.length) { console.log("studies: no games"); process.exit(0); }

// Heaves: flagged by ESPN, or 40+ feet, or a three from 36+ feet with 3 seconds or less left (see docs/DATA-RAW.md).
const isHeave = (s) => (s[9] & 65536) || s[6] >= 40 || (s[7] === 3 && s[6] >= 36 && s[3] <= 3);
const CLUTCH = (per, sec, margin) => per >= 4 && sec <= 300 && Math.abs(margin) <= 5;
const P = {};
const pl = (id) => (P[id] ||= { g: {}, q: [0, 0, 0, 0, 0], cl: [0, 0, 0], t3: [], shots: [], team: null, last: "" });

for (const g of games) {
  const sc = g.sc || [];
  // lead of `side` just before (per, sec): last scoring row strictly earlier in the game
  const leadAt = (per, sec, side) => {
    let h = 0, a = 0;
    for (const [p, s, hs, as] of sc) { if (p < per || (p === per && s > sec)) { h = hs; a = as; } else break; }
    return side === 0 ? h - a : a - h;
  };
  const seen = (pid, side) => { const r = pl(pid); r.g[g.id] ??= 0; if (g.date >= r.last) { r.last = g.date; r.team = side === 0 ? g.h : g.a; } return r; };
  for (const s of g.shots) {
    const [pid, side, per, sec, x, y, , pts, made] = s;
    if (!pid) continue;
    const r = seen(pid, side);
    if (made) { r.q[Math.min(per, 5) - 1] += pts; r.g[g.id] += pts; }
    if (CLUTCH(per, sec, s[12])) { r.cl[1]++; if (made) { r.cl[2]++; r.cl[0] += pts; } }
    if (isHeave(s)) continue;
    if (pts === 3) r.t3.push([s[6], made]);
    r.shots.push([x, y, made ? 1 : 0, pts]);
  }
  for (const f of g.ft || []) {
    const [pid, side, per, sec, made] = f;
    if (!pid) continue;
    const r = seen(pid, side);
    if (!made) continue;
    r.q[Math.min(per, 5) - 1] += 1; r.g[g.id] += 1;
    if (CLUTCH(per, sec, leadAt(per, sec, side))) r.cl[0] += 1;
  }
}

// Games played come from the box score: a player with minutes but no shot or free throw still played a 0-point game.
for (const g of games) {
  const b = readJSON(path.join(DATA, "games", `${g.id}.json`), null); if (!b?.players) continue;
  for (const p of b.players) { if (!p.min || p.dnp) continue; const r = pl(String(p.id)); r.g[g.id] ??= 0; if (g.date >= r.last) { r.last = g.date; r.team = String(p.t ?? r.team); } }
}
const r1 = (v) => Math.round(v * 10) / 10;
const rows = Object.entries(P).filter(([id]) => NAME[id]).map(([id, r]) => {
  const pts = Object.values(r.g), gp = pts.length;
  return { id, n: NAME[id].n, team: String(NAME[id].team || r.team || ""), gp, ppg: pts.reduce((a, b) => a + b, 0) / gp, r };
}).filter((x) => x.gp >= 1);

// Quarter ranks among players averaging 12+ in 10+ games
const POOL_MIN = 12, GP_MIN = 10;
const pool = rows.filter((x) => x.gp >= GP_MIN && x.ppg >= POOL_MIN);
const qpg = (x) => x.r.q.slice(0, 4).map((v) => v / x.gp);
const rank = {};
for (let i = 0; i < 4; i++) [...pool].sort((a, b) => qpg(b)[i] - qpg(a)[i]).forEach((x, k) => ((rank[x.id] ||= [])[i] = k + 1));
const floorShare = (x) => Object.values(x.r.g).filter((v) => v >= 0.8 * x.ppg).length / x.gp;
const clutchRank = Object.fromEntries([...rows].filter((x) => x.gp >= GP_MIN).sort((a, b) => b.r.cl[0] - a.r.cl[0]).map((x, k) => [x.id, k + 1]));
const t3avg = (x) => x.r.t3.reduce((a, t) => a + t[0], 0) / x.r.t3.length;
const deepPool = rows.filter((x) => x.r.t3.length >= 100);
const deepRank = Object.fromEntries([...deepPool].sort((a, b) => t3avg(b) - t3avg(a)).map((x, k) => [x.id, k + 1]));
const relPool = rows.filter((x) => x.gp >= GP_MIN && x.ppg >= 20);
const relRank = Object.fromEntries([...relPool].sort((a, b) => floorShare(b) - floorShare(a)).map((x, k) => [x.id, k + 1]));

const lite = (x) => ({ id: x.id, n: x.n, team: x.team, gp: x.gp, ppg: r1(x.ppg) });
const out = {
  format: 1, generated: new Date().toISOString(), season, games: games.length, first: games[0].date, last: games.at(-1).date,
  note: "Built from our own play-by-play, regular season only. Display only: never used by the projections or picks.",
  rules: { poolMin: POOL_MIN, gpMin: GP_MIN, clutch: "last 5:00 of the 4th quarter or overtime, score within 5", heaves: "left out of shot charts and three-point distance", reliable: "share of games with at least 80% of his own average" },
  quarters: { poolSize: pool.length, players: pool.filter((x) => x.ppg >= 20).map((x) => ({ ...lite(x), q: qpg(x).map(r1), rk: rank[x.id] })) },
  reliable: [...relPool].sort((a, b) => floorShare(b) - floorShare(a)).map((x) => ({ ...lite(x), share: r1(floorShare(x) * 100), pts: Object.values(x.r.g) })),
  clutch: [...rows].filter((x) => x.gp >= GP_MIN && x.r.cl[1] >= 10).sort((a, b) => b.r.cl[0] - a.r.cl[0]).slice(0, 15).map((x) => ({ ...lite(x), pts: x.r.cl[0], fga: x.r.cl[1], fgm: x.r.cl[2] })),
  deep: [...deepPool].sort((a, b) => t3avg(b) - t3avg(a)).slice(0, 15).map((x) => { const far = x.r.t3.filter((t) => t[0] >= 28); return { ...lite(x), att: x.r.t3.length, avg: r1(t3avg(x)), far: far.length, farMade: far.filter((t) => t[1]).length }; }),
  index: rows.filter((x) => x.r.shots.length >= 10).sort((a, b) => b.ppg - a.ppg).map((x) => [x.id, x.n, x.team, x.gp, r1(x.ppg)]),
};
const sd = path.join(PUB, "studies");
fs.rmSync(sd, { recursive: true, force: true }); fs.mkdirSync(sd, { recursive: true });
let nFiles = 0;
for (const x of rows) {
  if (x.r.shots.length < 10) continue;
  const far = x.r.t3.filter((t) => t[0] >= 28);
  writeJSON(path.join(sd, `${x.id}.json`), {
    id: x.id, n: x.n, team: x.team, season, gp: x.gp, ppg: r1(x.ppg), generated: out.generated, last: out.last,
    q: qpg(x).map(r1), ot: x.r.q[4], qRank: rank[x.id] || null, poolSize: pool.length,
    games: Object.values(x.r.g), share: r1(floorShare(x) * 100), relRank: relRank[x.id] || null, relPool: relPool.length,
    clutch: { pts: x.r.cl[0], fga: x.r.cl[1], fgm: x.r.cl[2], rank: clutchRank[x.id] || null },
    three: { att: x.r.t3.length, made: x.r.t3.filter((t) => t[1]).length, avg: x.r.t3.length ? r1(t3avg(x)) : null, far: far.length, farMade: far.filter((t) => t[1]).length, rank: deepRank[x.id] || null, pool: deepPool.length },
    shots: x.r.shots,
  });
  nFiles++;
}
// ---- LATE-SCORER CAUTION (decided 2026-12-16 by the walk-forward filter test, scripts/props-study-features.mjs ->
// data/props-study-features.json "filters.pts.lateBlow"): a starter who scores a big share of his points in the 4th quarter,
// in a game the simulation expects to be lopsided, hit worse on points picks in all three periods (older 57% and 60%,
// newer 59%, against 71%, 65% and 64% for all points picks; about 25 flagged picks per period, so the evidence is thin).
// So it is a caution shown on the picks plus a forward test, not a rule that removes picks.
// fade = (|expected margin| - 5) / 10 x (late share - 0.24) / 0.10; flagged when fade > 0.3 (same cut as the test).
const LATE0 = 0.24, FADE_CUT = 0.3, ledFile = path.join(DATA, "study-cautions.json");
// Same inputs as the test (scripts/props-study-features.mjs): late share = decayed sums (x0.93 per game played) of 4th-quarter +
// overtime points over all points, all seasons and playoffs, used once the decayed total passes 5; expected margin =
// |home team margin EWMA - away team margin EWMA + 2.5| (EWMA 0.08 over box scores), not the simulation's median margin.
const PBP = new Map(all.filter((g) => !g.np && g.shots).map((g) => [String(g.id), g]));
const box = fs.readdirSync(path.join(DATA, "games")).map((f) => readJSON(path.join(DATA, "games", f), null))
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date));
const LS = new Map(), TMAR = new Map();
for (const g of box) {
  const p = PBP.get(String(g.id)), f = new Map();
  if (p) { const add = (k, i, v) => { const a = f.get(k) || f.set(k, [0, 0]).get(k); a[i] += v; };
    for (const s of p.shots) if (s[0] && s[8]) { add(String(s[0]), 1, s[7]); if (s[2] >= 4) add(String(s[0]), 0, s[7]); }
    for (const t of p.ft || []) if (t[0] && t[4]) { add(String(t[0]), 1, 1); if (t[2] >= 4) add(String(t[0]), 0, 1); } }
  for (const pl_ of g.players) { if (!pl_.min || pl_.dnp) continue; const v = f.get(String(pl_.id)); if (!v) continue; const q = LS.get(String(pl_.id)) || LS.set(String(pl_.id), { q4: 0, qt: 0 }).get(String(pl_.id)); q.q4 = q.q4 * 0.93 + v[0]; q.qt = q.qt * 0.93 + v[1]; }
  const pts = (t) => g.players.filter((x) => x.t === t && x.min).reduce((a, x) => a + (x.pts || 0), 0);
  for (const [t, o] of [[g.home, g.away], [g.away, g.home]]) { const m = pts(t) - pts(o), c = TMAR.get(String(t)); TMAR.set(String(t), c == null ? m : c + 0.08 * (m - c)); }
}
const lateOf = (id) => { const q = LS.get(String(id)); return q && q.qt > 5 ? q.q4 / q.qt : null; };
const ROW = Object.fromEntries(rows.map((x) => [x.id, x]));
out.lateRule = { late0: LATE0, cut: FADE_CUT, note: "Starter, late share of his points (4th quarter + overtime, decayed history) and the expected margin from both teams' recent margins, exactly as tested. Caution only." };
// ledger: restore from the published file when the local copy is missing (start empty only on a 404)
let led = readJSON(ledFile, null), ledOk = true;
if (!led) {
  try { const r = await fetch("https://oddssmash.github.io/nba/data/study-forward.json", { headers: { "cache-control": "no-cache" } });
    if (r.status === 404) led = { entries: {} }; else { const j = r.ok ? await r.json().catch(() => null) : null; if (j?.entries) led = { entries: j.entries }; else ledOk = false; } }
  catch { ledOk = false; }
  if (!ledOk) { console.log("studies: caution ledger missing and the published copy could not be read; ledger left untouched this run"); led = { entries: {} }; }
}
const now = Date.now(), simDir = path.join(PUB, "sim"), cautions = {};
for (const f of fs.existsSync(simDir) ? fs.readdirSync(simDir).filter((f) => f.endsWith(".json")) : []) {
  const s = readJSON(path.join(simDir, f), null); if (!s?.players || !Number.isFinite(s.margin)) continue;
  const tip = Date.parse(s.date); if (!(tip > now)) continue;
  const mh = TMAR.get(String(s.home)), ma = TMAR.get(String(s.away)); if (mh == null || ma == null) continue;
  const blow = Math.abs(mh - ma + 2.5);
  for (const p of s.players) {
    if (p.role !== "starter") continue; const ls = lateOf(p.id); if (ls == null) continue;
    const fade = (Math.max(0, blow - 5) / 10) * (ls - LATE0) / 0.1, flag = fade > FADE_CUT;
    const proj = p.dist?.pts?.[0] ?? p.proj?.pts ?? null;
    if (flag) (cautions[s.id] ||= {})[p.id] = { n: p.n, late: r1(ls * 100), margin: r1(blow), proj };
    if (ledOk && proj != null) led.entries[`${s.id}:${p.id}`] = { g: String(s.id), id: String(p.id), n: p.n, date: s.date, late: r1(ls * 100), margin: r1(blow), fade: Math.round(fade * 100) / 100, flag, proj: r1(proj), seen: new Date(now).toISOString() };
  }
}
// grade finished games: actual points vs the last projection saved before tip-off (no line needed)
for (const e of Object.values(led.entries)) {
  if (e.actual != null || e.void) continue; const g = readJSON(path.join(DATA, "games", `${e.g}.json`), null); if (!g?.completed) continue;
  const pl = (g.players || []).find((p) => String(p.id) === e.id); if (!pl || !pl.min || pl.dnp || !pl.st) { e.void = true; continue; } e.actual = pl.pts; // came off the bench = void
}
for (const [k, e] of Object.entries(led.entries)) if (now - Date.parse(e.date) > 200 * 864e5) delete led.entries[k];
const grp = (flag) => { const a = Object.values(led.entries).filter((e) => e.actual != null && e.flag === flag); const d = a.map((e) => e.actual - e.proj);
  return { n: a.length, avgDiff: a.length ? r1(d.reduce((s, v) => s + v, 0) / a.length) : null, under: a.length ? r1(100 * d.filter((v) => v < 0).length / a.length) : null }; };
out.cautions = cautions;
out.forward = { since: "2026-12-16", available: ledOk, flagged: grp(true), others: grp(false),
  note: "Every starter in an upcoming game is logged with his last projection before tip-off; after the game his points are compared with it. If flagged players keep falling short of their projection by more than the others, the caution can become a rule." };
if (ledOk) { writeJSON(ledFile, led); writeJSON(path.join(PUB, "study-forward.json"), led); }
writeJSON(path.join(PUB, "studies.json"), out);
console.log(`studies: ${games.length} games (${season}), ${nFiles} player files, quarter pool ${pool.length}, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
