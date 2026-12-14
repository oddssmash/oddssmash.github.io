// bs2r2-nba-07-windows: round-2 time-series review of BS-09 windows (decision 8) and BS-05 threes volume window.
// Questions:
//  A. Is "this season" really the best window, or is that a growing-window artefact (season = short early, long later)?
//     -> MAE by games-played-this-season bucket (nS).
//  B. Per-stat window vs one global default, in the production shape (per-minute rate window x minutes projection, as t70 and
//     BS-05 do) and in BS-09's raw-count shape. Doctor Strange: enumerate every variant, choose on OLDER 60% of this season's
//     dates with a declared criterion, confirm on NEWER 40%, date-clustered paired bootstrap (fixed seed).
//     Criterion (declared before looking at newer): mean over pts/reb/ast/tpm of MAE(variant)/MAE(season count window) on older rows.
//  C. Team changers and the UI "based on N games": how many current players' windows span 2+ teams, and does a with-team window
//     beat the plain window for players who changed team this season (mid-season move) vs offseason movers.
// Inputs: data/games (local box scores only). No sportsbook data used. Output: data/bs2r2-nba-07-windows.json
// Run: node scripts/bs2r2-nba-07-windows.mjs
import fs from "node:fs";
import path from "node:path";
import { ROOT, r3, loadGames, replay, STATS } from "./t70-nba-lib.mjs";

const CUR = 2027, SEED = 20261214, B = 2000;
const CNT = { L10: 10, L15: 15, L20: 20, L30: 30, L50: 50 };
const RATE_WIN = ["L10", "L20", "L30", "L50", "season", "ew0.03", "ew0.05", "ew0.06", "ew0.08", "ew0.1", "ew0.15", "ew0.2"];
const MIN_WIN = ["ew0.1", "ew0.25", "ew0.4", "L5"];
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const DAY = 864e5, dn = (d) => Date.parse(d.slice(0, 10));

function rateOf(hist, key, w) { // ratio of sums, minutes floored at 4 like t70
  let s = 0, m = 0;
  if (w.startsWith("ew")) { const a = +w.slice(2); let k = 1; for (let i = hist.length - 1; i >= 0; i--) { s += k * hist[i][key]; m += k * Math.max(4, hist[i].min); k *= 1 - a; if (k < 1e-4) break; } }
  else { const src = w === "season" ? hist.filter((h) => h.season === CUR) : hist.slice(-+w.slice(1)); for (const h of src) { s += h[key]; m += Math.max(4, h.min); } }
  return m ? s / m : null;
}
function minOf(hist, w) {
  if (w === "L5") return mean(hist.slice(-5).map((h) => h.min));
  const a = +w.slice(2); let s = 0, ws = 0, k = 1; for (let i = hist.length - 1; i >= 0; i--) { s += k * hist[i].min; ws += k; k *= 1 - a; if (k < 1e-4) break; } return s / ws;
}

const games = loadGames();
const PH = new Map(); const rows = [];
replay(games, (g, ctx) => {
  const day = g.date.slice(0, 10);
  if (g.season === CUR && g.stype === 2) for (const pl of g.players) {
    if (!pl.min || pl.dnp) continue; const id = String(pl.id), hist = PH.get(id) || []; if (hist.length < 5) continue;
    const curT = String(pl.t), sea = hist.filter((h) => h.season === CUR), nS = sea.length; if (nS < 1) continue;
    const teamsThisSeason = new Set(sea.map((h) => h.t)); const midSeasonMove = [...teamsThisSeason].some((t) => t !== curT);
    const offseasonMove = !midSeasonMove && hist.some((h) => h.season === CUR - 1) && hist.filter((h) => h.season === CUR - 1).at(-1).t !== curT;
    const since = []; for (let i = hist.length - 1; i >= 0 && hist[i].t === curT; i--) since.unshift(hist[i]);
    const mins = Object.fromEntries(MIN_WIN.map((w) => [w, minOf(hist, w)]));
    const rate = {}; for (const s of [...STATS, "tpa"]) rate[s] = Object.fromEntries(RATE_WIN.map((w) => [w, rateOf(hist, s, w)]));
    const pct3 = (hist.reduce((a, h, i) => a + h.tpm * 0.98 ** (hist.length - 1 - i), 0) + 36) / (hist.reduce((a, h, i) => a + h.tpa * 0.98 ** (hist.length - 1 - i), 0) + 100);
    for (const s of STATS) {
      const v = hist.map((h) => h[s]), p = {};
      for (const [w, n] of Object.entries(CNT)) p["cnt:" + w] = mean(v.slice(-n));
      p["cnt:season"] = mean(sea.map((h) => h[s])); p["cnt:all"] = mean(v);
      p["cnt:sinceTeam"] = since.length ? mean(since.slice(-30).map((h) => h[s])) : p["cnt:L10"];
      for (const rw of RATE_WIN) for (const mw of MIN_WIN) p[`rm:${rw}|${mw}`] = rate[s][rw] * mins[mw];
      if (s === "tpm") for (const rw of RATE_WIN) for (const mw of MIN_WIN) p[`tpa:${rw}|${mw}`] = rate.tpa[rw] * pct3 * mins[mw];
      const t = ctx.player(id, s, 0.5, "over", 0, day, CUR); p.t70 = t ? t.refMean : null;
      rows.push({ s, day, game: String(g.id), pid: id, y: pl[s] || 0, nS, midSeasonMove, offseasonMove, nSince: since.length, p });
    }
  }
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const id = String(pl.id); const h = PH.get(id) || PH.set(id, []).get(id);
    h.push({ date: day, season: g.season, t: String(pl.t), min: pl.min, tpa: pl.tpa || 0, ...Object.fromEntries(STATS.map((s) => [s, pl[s] || 0])) }); }
});

const days = [...new Set(games.filter((g) => g.season === CUR).map((g) => g.date.slice(0, 10)))].sort();
const curDates = games.filter((g) => g.season === CUR).map((g) => g.date.slice(0, 10)).sort();
const SPLIT = curDates[Math.floor(curDates.length * 0.6)]; // same split rule as BS-09
const main = rows.filter((r) => r.p.t70 != null && Object.values(r.p).every((x) => x != null && Number.isFinite(x)));
const old = main.filter((r) => r.day < SPLIT), neu = main.filter((r) => r.day >= SPLIT);
const by = (rs, s) => rs.filter((r) => r.s === s);
const mae = (rs, k) => mean(rs.map((r) => Math.abs(r.y - r.p[k])));
const VARS = Object.keys(main[0].p).filter((k) => k !== "t70" || true);

// mulberry32, fixed seed; paired, date-clustered bootstrap of MAE(a) - MAE(b) pooled over the given rows
function boot(rs, a, b) {
  const byD = new Map(); for (const r of rs) (byD.get(r.day) || byD.set(r.day, []).get(r.day)).push(Math.abs(r.y - r.p[a]) - Math.abs(r.y - r.p[b]));
  const D = [...byD.values()]; let seed = SEED; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const ms = []; for (let i = 0; i < B; i++) { let s = 0, n = 0; for (let j = 0; j < D.length; j++) { const v = D[Math.floor(rnd() * D.length)]; for (const x of v) s += x; n += v.length; } ms.push(s / n); }
  ms.sort((x, y) => x - y); return { diff: r3(mean(D.flat())), lo: r3(ms[Math.floor(B * 0.025)]), hi: r3(ms[Math.floor(B * 0.975)]), dates: D.length, n: D.flat().length };
}
// relative-MAE bootstrap for a per-stat assignment {stat: variant} vs baseline {stat: variant}; relative to cnt:season, averaged over stats
function bootRel(rs, A, Bv) {
  const base = Object.fromEntries(STATS.map((s) => [s, mae(by(rs, s), "cnt:season")]));
  const byD = new Map(); for (const r of rs) { const v = (Math.abs(r.y - r.p[A[r.s]]) - Math.abs(r.y - r.p[Bv[r.s]])) / base[r.s]; const o = byD.get(r.day) || byD.set(r.day, { [STATS[0]]: [], [STATS[1]]: [], [STATS[2]]: [], [STATS[3]]: [] }).get(r.day); o[r.s].push(v); }
  const D = [...byD.values()]; const stat = (sample) => mean(STATS.map((s) => { let t = 0, n = 0; for (const d of sample) { for (const x of d[s]) t += x; n += d[s].length; } return t / n; }));
  let seed = SEED + 1; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const ms = []; for (let i = 0; i < B; i++) { const smp = []; for (let j = 0; j < D.length; j++) smp.push(D[Math.floor(rnd() * D.length)]); ms.push(stat(smp)); }
  ms.sort((x, y) => x - y); const pc = (x) => Math.round(x * 1e4) / 100; return { relDiffPct: pc(stat(D)), loPct: pc(ms[Math.floor(B * 0.025)]), hiPct: pc(ms[Math.floor(B * 0.975)]), dates: D.length };
}

const out = { _meta: { built: new Date().toISOString(), split: SPLIT, seed: SEED, bootstrap: B + " reps, paired, clustered by game date", nOldRows: old.length, nNewRows: neu.length,
  criterion: "Choose on OLDER only: mean over pts/reb/ast/tpm of MAE(variant)/MAE(cnt:season). Confirm on NEWER.",
  variants: { count: "cnt:<window> = plain average of the stat over the window (BS-09 shape)", rm: "rm:<rateWindow>|<minutesWindow> = per-minute rate (ratio of sums, min floored 4) x minutes projection (t70/BS-05 shape)", tpa: "tpa:<rate>|<min> = 3PA per minute x decayed 3P% (36/100 prior, 0.98 decay, as t70) x minutes; threes only", t70: "production refMean (EW rate a>=0.06 x EW minutes 0.25)" } } };

// ---------- A. season window vs nS bucket (is 'season best' a growing-window artefact?)
const NSB = [[1, 5], [6, 10], [11, 15], [16, 20], [21, 99]];
const KA = ["cnt:season", "cnt:L10", "cnt:L20", "cnt:all", "rm:season|ew0.25", "rm:ew0.06|ew0.25", "t70"];
out.A_byGamesThisSeason = Object.fromEntries(STATS.map((s) => [s, Object.fromEntries(NSB.map(([a, b]) => { const rs = main.filter((r) => r.s === s && r.nS >= a && r.nS <= b);
  return [`nS${a}-${b}`, { n: rs.length, mae: Object.fromEntries(KA.map((k) => [k, r3(mae(rs, k))])), best: KA.map((k) => [k, mae(rs, k)]).sort((x, y) => x[1] - y[1])[0]?.[0] }]; }))]));
// same, BS-09 headline comparison restricted to nS>=16 (season window long enough to be a fixed window) on newer
out.A_seasonVsL20_newer_nS16plus = Object.fromEntries(STATS.map((s) => [s, boot(by(neu, s).filter((r) => r.nS >= 16), "cnt:season", "cnt:L20")]));

// ---------- B. Doctor Strange: global vs per-stat
const rel = (rs, k) => mean(STATS.map((s) => mae(by(rs, s), k) / mae(by(rs, s), "cnt:season")));
const COMMON = VARS.filter((k) => !k.startsWith("tpa:"));
const globalRank = COMMON.map((k) => [k, rel(old, k)]).sort((a, b) => a[1] - b[1]);
const gBest = globalRank[0][0];
const perStat = {}, perStatRank = {};
for (const s of STATS) { const cand = VARS.filter((k) => s === "tpm" || !k.startsWith("tpa:")); const rk = cand.map((k) => [k, mae(by(old, s), k)]).sort((a, b) => a[1] - b[1]); perStat[s] = rk[0][0]; perStatRank[s] = rk.slice(0, 5).map(([k, m]) => [k, r3(m), r3(mae(by(neu, s), k))]); }
const asg = (k) => Object.fromEntries(STATS.map((s) => [s, k]));
const famBest = (pref) => { const rk = COMMON.filter((k) => k.startsWith(pref)).map((k) => [k, rel(old, k)]).sort((a, b) => a[1] - b[1]); return rk[0][0]; };
const gCount = famBest("cnt:"), gRM = famBest("rm:");
const assignments = { globalBest: asg(gBest), globalBestCount: asg(gCount), globalBestRateXMin: asg(gRM), perStat, seasonCount: asg("cnt:season"), t70: asg("t70"),
  bs09_blendShapeProxy_seasonCount: asg("cnt:season"), bs05_threes_ew005_rest_t70: { pts: "t70", reb: "t70", ast: "t70", tpm: "tpa:ew0.05|ew0.25" } };
const relOf = (rs, A) => mean(STATS.map((s) => mae(by(rs, s), A[s]) / mae(by(rs, s), "cnt:season")));
out.B_choice = { globalTop8_old: globalRank.slice(0, 8).map(([k, v]) => [k, r3(v), r3(rel(neu, k))]), chosenGlobal: gBest, chosenGlobalCount: gCount, chosenGlobalRateXMin: gRM, chosenPerStat: perStat, perStatTop5_old_new: perStatRank,
  assignments: Object.fromEntries(Object.entries(assignments).map(([k, A]) => [k, { A, relOld: r3(relOf(old, A)), relNew: r3(relOf(neu, A)), maeNew: Object.fromEntries(STATS.map((s) => [s, r3(mae(by(neu, s), A[s]))])) }])) };
out.B_confirmNewer = {
  perStat_vs_global: bootRel(neu, perStat, asg(gBest)), perStat_vs_t70: bootRel(neu, perStat, asg("t70")), global_vs_t70: bootRel(neu, asg(gBest), asg("t70")),
  global_vs_seasonCount: bootRel(neu, asg(gBest), asg("cnt:season")), globalCount_vs_seasonCount: bootRel(neu, asg(gCount), asg("cnt:season")),
  bs05threes_vs_t70: bootRel(neu, assignments.bs05_threes_ew005_rest_t70, asg("t70")) };
out.B_perStatNewer = Object.fromEntries(STATS.map((s) => [s, { chosen: perStat[s], vs_global: boot(by(neu, s), perStat[s], gBest), vs_t70: boot(by(neu, s), perStat[s], "t70"), vs_seasonCount: boot(by(neu, s), perStat[s], "cnt:season") }]));
// threes specifically: BS-05 volume ew0.05 vs other rate windows, same minutes (ew0.25), older and newer
out.B_threesVolume = Object.fromEntries(RATE_WIN.map((w) => [w, { maeOld: r3(mae(by(old, "tpm"), `tpa:${w}|ew0.25`)), maeNew: r3(mae(by(neu, "tpm"), `tpa:${w}|ew0.25`)), directTpmRate_maeNew: r3(mae(by(neu, "tpm"), `rm:${w}|ew0.25`)) }]));
out.B_threesVolume._vs = { ew005_vs_L20_new: boot(by(neu, "tpm"), "tpa:ew0.05|ew0.25", "tpa:L20|ew0.25"), ew005_vs_t70_new: boot(by(neu, "tpm"), "tpa:ew0.05|ew0.25", "t70"), ew005_vs_seasonCount_new: boot(by(neu, "tpm"), "tpa:ew0.05|ew0.25", "cnt:season") };
// rate-window optimum per stat with minutes fixed at ew0.25 (is the optimum alpha stat-specific?)
out.B_rateAlphaCurve_old = Object.fromEntries(STATS.map((s) => [s, RATE_WIN.map((w) => [w, r3(mae(by(old, s), `rm:${w}|ew0.25`)), r3(mae(by(neu, s), `rm:${w}|ew0.25`))])]));
out.B_minutesCurve = Object.fromEntries(MIN_WIN.map((m) => [m, { relOld: r3(rel(old, `rm:ew0.06|${m}`)), relNew: r3(rel(neu, `rm:ew0.06|${m}`)) }]));
out.B_minutesCurve.ew04_vs_ew025_newer = bootRel(neu, asg("rm:ew0.06|ew0.4"), asg("rm:ew0.06|ew0.25"));
out.B_minutesCurve.ew04_vs_ew025_older = bootRel(old, asg("rm:ew0.06|ew0.4"), asg("rm:ew0.06|ew0.25"));

// ---------- C. team changers
const C = {};
for (const [lab, f] of [["midSeasonMove", (r) => r.midSeasonMove], ["offseasonMove", (r) => r.offseasonMove], ["stayed", (r) => !r.midSeasonMove && !r.offseasonMove]]) {
  const rs = main.filter(f); C[lab] = { rows: rs.length, players: new Set(rs.map((r) => r.pid)).size,
    mae: Object.fromEntries(STATS.map((s) => [s, Object.fromEntries(["cnt:season", "cnt:sinceTeam", "cnt:L10", "cnt:L20", "t70"].map((k) => [k, r3(mae(by(rs, s), k))]))])),
    sinceTeam_vs_season_pooled: rs.length ? boot(rs, "cnt:sinceTeam", "cnt:season") : null, sinceTeam_vs_L20_pooled: rs.length ? boot(rs, "cnt:sinceTeam", "cnt:L20") : null };
}
out.C_teamChangers = C;
// current-state census: for each player's latest game, how many of each UI window's games were for another team
const WUI = { last10: 10, last15: 15, last20: 20, last30: 30, last50: 50 };
const cen = Object.fromEntries([...Object.keys(WUI), "season", "all"].map((w) => [w, { players: 0, spanTeams: 0, otherTeamGamesMedian: null, _o: [] }]));
const recent = days.at(-1);
for (const [, h] of PH) { const last = h.at(-1); if (!last || last.season !== CUR || dn(recent) - dn(last.date) > 21 * DAY) continue;
  for (const w of Object.keys(cen)) { const gs = w === "season" ? h.filter((x) => x.season === CUR) : w === "all" ? h : h.slice(-WUI[w]); const other = gs.filter((x) => x.t !== last.t).length;
    cen[w].players++; if (other) { cen[w].spanTeams++; cen[w]._o.push(other); } } }
for (const w of Object.keys(cen)) { const o = cen[w]._o.sort((a, b) => a - b); cen[w].otherTeamGamesMedian = o.length ? o[Math.floor(o.length / 2)] : 0; cen[w].sharePlayers = r3(cen[w].spanTeams / cen[w].players); delete cen[w]._o; }
out.C_uiWindowCensus = { asOf: recent, note: "Active players (game in last 21 days). spanTeams = window includes games for a team other than his current one.", ...cen };

fs.mkdirSync(path.join(ROOT, "data"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "data", "bs2r2-nba-07-windows.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ split: SPLIT, old: old.length, neu: neu.length, gBest, gCount, gRM, perStat, confirm: out.B_confirmNewer }, null, 0));
