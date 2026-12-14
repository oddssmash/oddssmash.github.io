// test-mlcounters: Doctor Strange test. Does RANKED meta (mlcounters.app) improve PRO single-game predictions?
// Baseline = the replay in bs2r2-m10-core.mjs: p0 = sigmoid(a*pre + b*D) ("strength + D", DSHADOW a/b fitted before CUT).
// Candidates add ONE term c*X to that logit:
//   (a) X = ranked win-rate edge of the 5 picks: sum over side-1 picks of (WR-50)/10 minus the same for side 2, using only
//       heroes with a TIME-APPROPRIATE ranked WR: the monthly report of month M (fixed, published on day 1 of M+1) is applied
//       to games in month M+1 only. Heroes the report does not list count 0 (unknown).
//   (b) X = mlcounters counter score between the drafts. NOT TESTABLE: the only counter data is today's (hero pages, and the
//       reports' "Countered by (today)" column). No dated counter history exists, so using it on past games would leak.
//   (c) X = patch buff/nerf count: (buffed - nerfed among side-1 picks) - (same for side 2), using the newest patch whose
//       release date is on or before the game date (2.2.16 from 2026-10-14, 2.2.23 from 2026-12-02). Before 2.2.16: 0.
// Doctor Strange: c is chosen on OLDER games (before 2026-10-16) only, then frozen and confirmed on NEWER games.
// CIs: series-cluster bootstrap, 2000 resamples, seed 23. Prices are never inputs.
// Reads data/mlbb/mlcounters/meta-report-*.json and the newest data/mlbb/mlcounters/<date>.json. Writes data/mlbb/test-mlcounters.json.
// Run: node scripts/mlbb/test-mlcounters.mjs   (after: node scripts/mlbb/ranked-mlcounters.mjs)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
process.env.MLBB_OUT = "G:/claude-work/oddssmash/mlcounters/core-out"; fs.mkdirSync(process.env.MLBB_OUT, { recursive: true });
process.env.MLBB_CUT = process.env.MLBB_CUT || "2026-10-16T05:00:00.000Z";
const T0 = Date.now();
const M = await import(pathToFileURL(path.join(HERE, "bs2r2-m10-core.mjs")).href);
const { ALLG, DSHADOW, CUT, lg } = M;
const MC = path.join(ROOT, "data", "mlbb", "mlcounters");
const r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000), r5 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 100000) / 100000);

// ---------- time-appropriate ranked data ----------
const REPORTS = fs.readdirSync(MC).filter((f) => /^meta-report-\d{4}-\d{2}\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(MC, f), "utf8"))).sort((a, b) => a.month.localeCompare(b.month));
const nextMonth = (ym) => { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; };
const WR = new Map(); // "YYYY-MM" of the GAME month -> Map(heroKey -> ranked WR known at the start of that month)
for (const r of REPORTS) { const mp = new Map(); for (const x of r.highestWr) if (x.key) mp.set(x.key, x.value); for (const x of [...r.risers, ...r.fallers]) if (x.key && x.wrEnd != null) mp.set(x.key, x.wrEnd); WR.set(nextMonth(r.month), { map: mp, report: r.month, published: r.published }); }
const snapF = fs.readdirSync(MC).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop();
const SNAP = JSON.parse(fs.readFileSync(path.join(MC, snapF), "utf8"));
const PATCHES = SNAP.patches.map((p) => ({ v: p.version, date: p.releaseDate, buff: new Set(p.buffed.map((x) => x.key)), nerf: new Set(p.nerfed.map((x) => x.key)) })).sort((a, b) => a.date.localeCompare(b.date));

// ---------- features ----------
const wrInfo = (date) => { const w = WR.get(date.slice(0, 7)); return w && w.published && w.published <= date.slice(0, 10) ? w : null; }; // leakage guard: report must be published before the game
function featA(x) { const w = wrInfo(x.m.date); if (!w) return { X: 0, known: 0, report: null }; let s = 0, known = 0; for (const [hs, sg] of [[x.g.h1, 1], [x.g.h2, -1]]) for (const h of hs) if (w.map.has(h)) { s += sg * (w.map.get(h) - 50) / 10; known++; } return { X: s, known, report: w.report }; }
function featC(x) { const d = x.m.date.slice(0, 10), P = PATCHES.filter((p) => p.date <= d).pop(); if (!P) return { X: 0, known: 0, patch: null }; let s = 0, known = 0; for (const [hs, sg] of [[x.g.h1, 1], [x.g.h2, -1]]) for (const h of hs) { const v = P.buff.has(h) ? 1 : P.nerf.has(h) ? -1 : 0; if (v) known++; s += sg * v; } return { X: s, known, patch: P.v }; }

const sid = (m) => m.id || `${m.page}|${m.date}|${m.a}|${m.b}`;
const rows = ALLG.filter((x) => x.warm && x.D != null).map((x) => ({ date: x.m.date, sid: sid(x.m), y: x.y, z0: DSHADOW.a * x.pre + DSHADOW.b * x.D, a: featA(x), c: featC(x) }));
const older = rows.filter((r) => r.date < CUT), newer = rows.filter((r) => r.date >= CUT);
const lastGame = rows.reduce((m, r) => (r.date > m ? r.date : m), "");

// ---------- fit / grade ----------
function fit1(xs, X) { let c = 0; for (let it = 0; it < 60; it++) { let g = 0, h = 0; for (const r of xs) { const v = X(r); if (!v) continue; const p = lg(r.z0 + c * v); g += (r.y - p) * v; h += p * (1 - p) * v * v; } if (!h) return { c: 0, n: 0 }; const d = g / h; c += d; if (Math.abs(d) < 1e-9) break; } return { c, n: xs.filter((r) => X(r)).length }; }
const ll = (p, y) => -Math.log(Math.max(1e-9, y ? p : 1 - p)), br = (p, y) => (p - y) ** 2;
function per(xs, X, c) { return xs.map((r) => { const p0 = lg(r.z0), p1 = lg(r.z0 + c * X(r)); return { sid: r.sid, dLL: ll(p0, r.y) - ll(p1, r.y), dBr: br(p0, r.y) - br(p1, r.y), ll0: ll(p0, r.y), ll1: ll(p1, r.y), b0: br(p0, r.y), b1: br(p1, r.y) }; }); }
let seed = 23; const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function boot(P, k, B = 2000) { // series-cluster bootstrap of the mean per-game gain (positive = candidate better)
  const cl = new Map(); for (const r of P) { const v = cl.get(r.sid) || cl.set(r.sid, [0, 0]).get(r.sid); v[0] += r[k]; v[1]++; } const C = [...cl.values()]; if (!C.length) return null;
  const out = []; for (let i = 0; i < B; i++) { let s = 0, n = 0; for (let j = 0; j < C.length; j++) { const z = C[Math.floor(rnd() * C.length)]; s += z[0]; n += z[1]; } out.push(s / n); } out.sort((a, b) => a - b);
  return { mean: r5(P.reduce((a, r) => a + r[k], 0) / P.length), lo95: r5(out[Math.floor(B * 0.025)]), hi95: r5(out[Math.floor(B * 0.975) - 1]), nSeries: C.length }; }
const mean = (P, k) => r5(P.reduce((a, r) => a + r[k], 0) / Math.max(1, P.length));
function candidate(name, X, known, minOlder = 150) {
  const f = fit1(older, X), oN = older.filter((r) => X(r)), nN = newer.filter((r) => X(r));
  const res = { olderGames: older.length, olderGamesWithSignal: oN.length, newerGames: newer.length, newerGamesWithSignal: nN.length, meanKnownHeroesPerGameNewer: r4(newer.reduce((a, r) => a + known(r), 0) / Math.max(1, newer.length)) };
  if (oN.length < minOlder) { res.olderChosenCoef = null; res.verdict = "context only"; res.why = `only ${oN.length} older games carry this signal (< ${minOlder}): no coefficient can be chosen on older data`; return res; }
  res.olderChosenCoef = r4(f.c);
  const Po = per(older, X, f.c), Pn = per(newer, X, f.c), Pns = per(nN, X, f.c);
  res.older = { dLogLoss: mean(Po, "dLL"), dBrier: mean(Po, "dBr") };
  res.newer = { logLossBase: mean(Pn, "ll0"), logLossCand: mean(Pn, "ll1"), brierBase: mean(Pn, "b0"), brierCand: mean(Pn, "b1"), dLogLoss: boot(Pn, "dLL"), dBrier: boot(Pn, "dBr") };
  res.newerSignalOnly = { dLogLoss: boot(Pns, "dLL"), dBrier: boot(Pns, "dBr") };
  const pass = res.newer.dLogLoss.lo95 > 0 && res.newer.dBrier.lo95 > 0;
  res.verdict = pass ? "formula" : "context only"; res.why = pass ? "older-chosen coefficient improves newer log-loss and Brier with 95% CIs above 0" : "newer gain CI includes 0 (or is negative): not enough evidence";
  return res;
}
const out = {
  built: new Date().toISOString(), command: "node scripts/mlbb/test-mlcounters.mjs", runSeconds: null, cut: CUT, lastProGame: lastGame,
  baseline: { formula: "p0 = sigmoid(a*pre + b*D)", a: DSHADOW.a, b: DSHADOW.b, source: "scripts/mlbb/bs2r2-m10-core.mjs DSHADOW (fitted before CUT)" },
  rules: ["prices are never inputs", "coefficients chosen on games before CUT only", "series-cluster bootstrap, 2000 resamples, seed 23", "gains: positive = candidate better than baseline"],
  snapshotUsed: `data/mlbb/mlcounters/${snapF}`,
  timeAppropriateData: {
    monthlyReports: [...WR.entries()].map(([gm, w]) => ({ appliedToGamesIn: gm, report: w.report, published: w.published, heroesWithWr: w.map.size })),
    patches: PATCHES.map((p) => ({ version: p.v, appliedFrom: p.date, buffed: p.buff.size, nerfed: p.nerf.size })),
    metaMoversDailyHistory: "not available as pages: /meta-movers only shows 7/14/30-day windows ending today, so it cannot be dated back to past games",
    counters: "only today's counters exist (hero pages; report 'Countered by (today)'): no time-appropriate history",
  },
  candidates: {
    a_rankedWrDiff: candidate("a", (r) => r.a.X, (r) => r.a.known),
    b_counterScore: { verdict: "context only", olderChosenCoef: null, why: "no time-appropriate counter history exists; today's counters on past games would be leakage, so it is not tested and nothing enters the formula" },
    c_patchBuffNerf: candidate("c", (r) => r.c.X, (r) => r.c.known),
  },
};
out.verdict = Object.values(out.candidates).some((c) => c.verdict === "formula") ? "at least one candidate passed (see candidates)" : "context only: no ranked-meta term enters the pro formula";

// ---------- Draft lab card proposal ----------
const anyPass = Object.values(out.candidates).some((c) => c.verdict === "formula");
out.draftLabCard = {
  title: "Ranked meta (not pro)", label: anyPass ? "tested input" : "Descriptive only: ranked solo-queue data, not used in the pro prediction",
  placement: "MLBB Draft lab, below the pro draft edge; collapsed by default on mobile",
  perPickedHero: [
    "hero name + portrait",
    "ranked win rate % (snapshot heroes[k].wr), pick rate % (heroes[k].pick), ban rate % (heroes[k].ban)",
    "patch arrow from heroes[k].patchLatest.arrow: up = buffed, down = nerfed, ~ = adjusted, none = unchanged (with patch version)",
    "trend chip from heroes[k].trend7 (rising / falling / flat; tooltip: 7-day meta-score change heroes[k].mover7.dMeta and win-rate change mover7.dWr)",
  ],
  countersAmongEnemyPicks: "for each own pick: enemy picks that appear in heroes[k].counteredBy or byLane[*].losesTo (show the adv, e.g. 'Natan -3.6'); and enemy picks in heroes[k].strongAgainst (green). Only the listed top matchups exist; say 'no listed matchup' otherwise",
  teamSummary: "average ranked WR of the 5 picks per side, count of buffed / nerfed picks, as plain numbers; no win chance derived from them",
  footer: "Source: mlcounters.app ranked play (all players), data as of <snapshot.dataAsOf>, patch <snapshot.patchVersionCurrent>. Link each hero to heroes[k].url.",
  rules: ["never feeds the pro win chance unless a later Doctor Strange test passes", "show the as-of date always; grey the card if the snapshot is older than 14 days", "no prices or odds"],
};
out.runSeconds = Math.round((Date.now() - T0) / 100) / 10;
const OUTF = path.join(ROOT, "data", "mlbb", "test-mlcounters.json");
fs.writeFileSync(OUTF, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ lastProGame: lastGame, data: out.timeAppropriateData.monthlyReports, a: out.candidates.a_rankedWrDiff, c: out.candidates.c_patchBuffNerf, verdict: out.verdict }, null, 1));
console.log("wrote", OUTF);
