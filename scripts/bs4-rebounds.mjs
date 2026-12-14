// Brainstormer 4: NBA PLAYER REBOUNDS signal search (2026-12-14). Walk-forward, no network, read-only on existing data.
// Baseline = props-search best rebounds formula (rate EWMA 0.05, minutes EWMA 0.1 starter/bench, opponent reb allowed ^0.3,
// home 1.2%, bias b, normal spread dm*sqrt(DSP*mu)). Each signal adds one multiplier (mean) or spread factor with weight w;
// w, b and dm are chosen on the older 60% of season dates (synthetic lines = floor(avg10)+0.5), judged on the newer 40%,
// and checked on real graded sportsbook rebound lines (split 60/40 by date inside the book period; weights never see them).
// Usage: node scripts/bs4-rebounds.mjs [ML_LOG path]   -> writes data/bs4-rebounds.json
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

const ML_PATH = process.argv[2] || "D:/Temp/claude/ba54e4d192d4453a/ec4dd3c2-6aa7-4596-b7e0-a3ff356353ce/scratchpad/ml-live.json";
const SEASON_START = "2026-10-20", r4 = (x) => Math.round(x * 1e4) / 1e4, DAY = 864e5;
const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
const ML = JSON.parse(fs.readFileSync(ML_PATH, "utf8"));
const real = new Map(); for (const m of ML.games) for (const q of m.props || []) if (q.fam === "reb" && (q.status === "hit" || q.status === "miss")) real.set(`${m.game}:${q.player.id}`, { line: q.line, date: m.date });
const evalG = games.filter((g) => g.date >= SEASON_START && g.stype === 2), CUT = evalG[Math.floor(evalG.length * 0.6)].date;
const bookDates = [...real.values()].map((x) => x.date).sort(), BCUT = bookDates[Math.floor(bookDates.length * 0.6)];
const posG = (p) => (/C/.test(p || "") ? "C" : /F/.test(p || "") ? "F" : "G");
const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
const RA = 0.05, MA = 0.1;

const P = new Map(), T = new Map(), TP = new Map(), LP = {}, TM = new Map(), rows = [];
const LG = { reb: 0.21, miss: 45, orebPct: 0.27, pace: 100, tpar: 0.4, pf: 0.09 };
for (const g of games) {
  const teams = [g.home, g.away], dd = Date.parse(g.date), playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id));
  // missing regulars: rebounds per game they take, top rebounder out
  const MISSR = {}, TOPOUT = {}, MISSMIN = {}, CROWD = {};
  for (const t of teams) { let mr = 0, mm = 0, top = null, crowd = 0; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!q || dd - d > 10 * DAY || q.min < 20) continue; const rp = q.r.reb * q.min;
      if (!playing.has(id)) { mr += rp; mm += q.min; } if (!top || rp > top.rp) top = { id, rp }; }
    for (const p of g.players) if (p.t === t && playing.has(p.id)) { const q = P.get(p.id); if (q && q.n >= 3) crowd += q.r.reb * q.min; }
    const tr = T.get(t)?.reb || 44; MISSR[t] = Math.min(0.5, mr / tr); MISSMIN[t] = Math.min(0.4, mm / 240); TOPOUT[t] = top && top.rp >= 7 && !playing.has(top.id) ? 1 : 0; CROWD[t] = crowd; }
  if (g.date >= SEASON_START && g.stype === 2) for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue;
    const opp = pl.t === g.home ? g.away : g.home, oa = T.get(opp), ot = T.get(pl.t), minP = pl.st ? (q.sMin ?? q.min) : (q.bMin ?? q.min); if (minP < 14) continue;
    const avg10 = q.last.slice(-10).reduce((a, x) => a + x.reb, 0) / Math.min(10, q.last.length), rq = real.get(`${g.id}:${pl.id}`);
    if (avg10 < 1.5 && !rq) continue;
    const mins = q.last.slice(-10).map((x) => x.min), mMean = mins.reduce((a, b) => a + b, 0) / mins.length, mCV = Math.sqrt(mins.reduce((a, b) => a + (b - mMean) ** 2, 0) / mins.length) / Math.max(1, mMean);
    const ok = oa && ot && oa.n >= 5 && ot.n >= 5;
    // expected misses: offense misses averaged with what the defense forces
    const mD = ok ? (oa.miss + ot.missF) / 2 / LG.miss : 1, mO = ok ? (ot.miss + oa.missF) / 2 / LG.miss : 1;
    const oO = ok ? ((ot.orebPct + oa.orebPctA) / 2) / LG.orebPct : 1, dD = ok ? (1 - (oa.orebPct + ot.orebPctA) / 2) / (1 - LG.orebPct) : 1;
    const pace = ok ? ((ot.pace + oa.pace) / 2) / LG.pace : 1, em = ok ? (ot.mar - oa.mar) / 2 + (pl.t === g.home ? 2.5 : -2.5) : 0;
    const tp = TP.get(opp)?.[posG(pl.pos)], lp = LP[posG(pl.pos)], posF = tp && tp.n >= 8 && lp > 0 ? tp.v / lp : 1;
    const crowdUsual = ot?.crowd || CROWD[pl.t], myR = q.r.reb * q.min, crowdNow = CROWD[pl.t] - (q.n >= 3 ? myR : 0), crowdU = (crowdUsual || 1) - myR;
    rows.push({ id: pl.id, date: g.date, y: pl.reb, line: Math.floor(avg10) + 0.5, real: rq?.line ?? null, rate: q.r.reb, rO: q.r.oreb, rD: q.r.dreb, rFast: q.rF, minP,
      opp: oa && oa.n >= 1 ? oa.rebA / (LG.reb * 240) : 1, home: pl.t === g.home ? 1 : -1, avg10, missR: MISSR[pl.t], missMin: MISSMIN[pl.t], oppMissR: MISSR[opp], oppTop: TOPOUT[opp],
      big: posG(pl.pos) !== "G" ? 1 : 0, isG: posG(pl.pos) === "G" ? 1 : 0, mD, mO, oO, dD, pace, blow: Math.abs(em), st: pl.st ? 1 : 0, mCV, pf: q.pf / LG.pf,
      b2b: dd - q.lastDate <= 1.1 * DAY ? 1 : 0, rest3: dd - q.lastDate >= 3.5 * DAY && dd - q.lastDate < 10 * DAY ? 1 : 0, ret: dd - q.lastDate >= 10 * DAY ? 1 : 0,
      posF, tpar: ok ? oa.tpar / LG.tpar : 1, crowd: crowdU > 1 ? crowdNow / crowdU : 1, disp: q.v, n: q.n, posRate: LP[posG(pl.pos)] ? LP[posG(pl.pos)] / 48 : q.r.reb });
  }
  // ---- updates after the game
  const tot = {}; for (const t of teams) tot[t] = { reb: 0, oreb: 0, dreb: 0, fga: 0, fgm: 0, fta: 0, to: 0, tpa: 0, pts: 0 };
  for (const p of g.players) if (p.min && tot[p.t]) for (const k of Object.keys(tot[p.t])) tot[p.t][k] += p[k] || 0;
  for (const t of teams) { const o = teams.find((u) => u !== t), a = tot[t], b = tot[o]; if (!a.fga || !b.fga) continue;
    const e = T.get(t) || T.set(t, { n: 0 }).get(t), miss = a.fga - a.fgm, missO = b.fga - b.fgm, al = 0.05;
    ew(e, "reb", a.reb, al); ew(e, "rebA", b.reb, al); ew(e, "miss", miss, al); ew(e, "missF", missO, al); ew(e, "orebPct", a.oreb / Math.max(1, miss), al); ew(e, "orebPctA", b.oreb / Math.max(1, missO), al);
    const poss = a.fga - a.oreb + a.to + 0.44 * a.fta; ew(e, "pace", poss, al); ew(e, "mar", a.pts - b.pts, al); ew(e, "tpar", a.tpa / a.fga, al); ew(e, "crowd", CROWD[t], al); e.n++;
    LG.miss += 0.01 * (miss - LG.miss); LG.orebPct += 0.01 * (a.oreb / Math.max(1, miss) - LG.orebPct); LG.pace += 0.01 * (poss - LG.pace); LG.tpar += 0.01 * (a.tpa / a.fga - LG.tpar);
    const byPos = {}; for (const p of g.players) { if (p.t !== o || !p.min) continue; const k = posG(p.pos), bb = (byPos[k] ||= { min: 0, reb: 0 }); bb.min += p.min; bb.reb += p.reb; }
    const tpp = TP.get(t) || {}; for (const [k, bb] of Object.entries(byPos)) { if (bb.min < 20) continue; const v = bb.reb * 48 / bb.min, x = (tpp[k] ||= { n: 0 }); x.v = x.v == null ? v : x.v + 0.1 * (v - x.v); x.n++; LP[k] = LP[k] == null ? v : LP[k] + 0.002 * (v - LP[k]); } TP.set(t, tpp); }
  { const tr = g.players.reduce((a, p) => a + (p.min ? p.reb : 0), 0), mm = g.players.reduce((a, p) => a + (p.min || 0), 0), pf = g.players.reduce((a, p) => a + (p.min ? p.pf || 0 : 0), 0); if (mm) { LG.reb += 0.01 * (tr / mm - LG.reb); LG.pf += 0.01 * (pf / mm - LG.pf); } }
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id) || P.set(pl.id, { n: 0, r: {}, last: [], pf: 0.09, v: 1 }).get(pl.id);
    if (q.n >= 3) { const mu = q.r.reb * pl.min; if (mu > 0.5) q.v += 0.05 * (((pl.reb - mu) ** 2) / mu - q.v); }
    q.n++; ew(q, "min", pl.min, MA); ew(q, pl.st ? "sMin" : "bMin", pl.min, MA); q.pf += 0.1 * ((pl.pf || 0) / pl.min - q.pf);
    for (const s of ["reb", "oreb", "dreb"]) ew(q.r, s, (pl[s] || 0) / pl.min, RA); q.rF = q.rF == null ? pl.reb / pl.min : q.rF + 0.2 * (pl.reb / pl.min - q.rF);
    q.last.push({ reb: pl.reb, min: pl.min }); if (q.last.length > 20) q.last.shift(); q.lastDate = dd; for (const [, m] of TM) m.delete(pl.id); (TM.get(pl.t) || TM.set(pl.t, new Map()).get(pl.t)).set(pl.id, dd); }
}

// ---- formula
const cl = (x, a, b) => Math.max(a, Math.min(b, x));
const baseMean = (x) => x.rate * x.minP * Math.pow(cl(x.opp, 0.6, 1.6), 0.3) * (1 + 0.012 * x.home);
const sel = rows.filter((x) => x.date < CUT);
const DSP = sel.reduce((a, x) => a + (x.y - x.rate * x.minP) ** 2, 0) / sel.reduce((a, x) => a + x.rate * x.minP, 0);
// each signal: mean multiplier m(x,w) or spread multiplier s(x,w); grid of w
const W = [-1, -0.5, -0.25, 0.25, 0.5, 0.75, 1, 1.5, 2];
const SIG = {
  oppMisses: { d: "opponent expected misses (their FGA-FGM, avg with what our D forces) / league, ^w", m: (x, w) => Math.pow(cl(x.mD, 0.8, 1.25), w) },
  ownMisses: { d: "own team expected misses / league, ^w", m: (x, w) => Math.pow(cl(x.mO, 0.8, 1.25), w) },
  orebDrebSplit: { d: "oreb rate x (own misses x oreb% env)^w + dreb rate x (opp misses x (1-opp oreb%))^w", m: (x, w) => x.rO + x.rD > 0 ? (x.rO * Math.pow(cl(x.mO * x.oO, 0.7, 1.4), w) + x.rD * Math.pow(cl(x.mD * x.dD, 0.7, 1.4), w)) / (x.rO + x.rD) : 1 },
  oppOrebAllowed: { d: "oreb share of rate x (opp oreb% allowed env)^w", m: (x, w) => x.rO + x.rD > 0 ? (x.rO * Math.pow(cl(x.oO, 0.7, 1.4), w) + x.rD) / (x.rO + x.rD) : 1 },
  teammateRebOut: { d: "1 + w x (rebounds/game of absent teammate regulars / team rebounds)", m: (x, w) => 1 + w * x.missR },
  teammateMinOut: { d: "1 + w x (absent regular minutes / 240)", m: (x, w) => 1 + w * x.missMin },
  teammateBigOutForBigs: { d: "1 + w x reb share out, bigs (F/C) only", m: (x, w) => 1 + w * x.missR * x.big },
  reboundCrowd: { d: "(rebounding of teammates playing tonight / usual)^-w", m: (x, w) => Math.pow(cl(x.crowd, 0.6, 1.5), -w) },
  oppTopReboundOut: { d: "1 + 0.05w if opponent's top rebounder (7+/g regular) is out", m: (x, w) => 1 + 0.05 * w * x.oppTop },
  oppRebShareOut: { d: "1 + 0.5w x opponent absent regulars' reb share", m: (x, w) => 1 + 0.5 * w * x.oppMissR },
  pace: { d: "(expected pace / league)^w", m: (x, w) => Math.pow(cl(x.pace, 0.85, 1.15), w) },
  blowout: { d: "starters: 1 - 0.1w x max(0,|exp margin|-5)/5", m: (x, w) => 1 - 0.1 * w * x.st * Math.max(0, x.blow - 5) / 5 },
  foulRate: { d: "1 - 0.1w x (player fouls/min / league - 1)", m: (x, w) => 1 - 0.1 * w * cl(x.pf - 1, -1, 2) },
  backToBack: { d: "1 - 0.05w on second night", m: (x, w) => 1 - 0.05 * w * x.b2b },
  rest3: { d: "1 + 0.05w on 3+ days rest", m: (x, w) => 1 + 0.05 * w * x.rest3 },
  returnFromAbsence: { d: "1 - 0.1w after 10+ days out", m: (x, w) => 1 - 0.1 * w * x.ret },
  oppVsPosition: { d: "(opp reb allowed to his position / league)^(0.3w)", m: (x, w) => Math.pow(cl(x.posF, 0.7, 1.4), 0.3 * w) },
  opp3paLongRebGuards: { d: "guards: (opp 3PA rate / league)^w", m: (x, w) => x.isG ? Math.pow(cl(x.tpar, 0.8, 1.25), w) : 1 },
  recentForm: { d: "(rate EWMA 0.2 / rate EWMA 0.05)^(0.5w)", m: (x, w) => Math.pow(cl(x.rFast / Math.max(1e-3, x.rate), 0.6, 1.6), 0.5 * w) },
  positionShrink: { d: "rate shrunk to position mean with 10w pseudo-games", m: (x, w) => w <= 0 ? 1 : ((x.n * x.rate + 10 * w * x.posRate) / (x.n + 10 * w)) / Math.max(1e-3, x.rate) },
  lineAnchor: { d: "mean' = (1-0.25w) mean + 0.25w x line (book line or avg10)", L: true, m: (x, w, line, mu) => w <= 0 ? 1 : ((1 - 0.25 * w) * mu + 0.25 * w * line) / mu },
  minutesVolSpread: { d: "spread x (1 + w x (minutes CV - 0.15))", s: (x, w) => cl(1 + w * (x.mCV - 0.15), 0.7, 1.5) },
  playerDispSpread: { d: "spread x (player residual variance / league)^(0.25w)", s: (x, w) => Math.pow(cl(x.disp / DSP, 0.4, 2.5), 0.25 * w) },
};
const pOver = (mu, line, sd) => 1 - phi((line - mu) / Math.max(0.4, sd));
function score(set, cfg, useReal) {
  let n = 0, br = 0, c = 0, ch = 0, k = 0, kh = 0; const per = [];
  for (const x of set) { const line = useReal ? x.real : x.line; if (line == null) continue;
    let mu = baseMean(x) * cfg.b, sm = cfg.dm;
    for (const [k, w] of Object.entries(cfg.w)) { if (!w) continue; const S = SIG[k]; if (S.m) mu *= S.L ? S.m(x, w, line, mu) : S.m(x, w); if (S.s) sm *= S.s(x, w); }
    const q = pOver(mu, line, sm * Math.sqrt(Math.max(0.3, DSP * mu))), y = x.y > line ? 1 : 0; n++; br += (q - y) ** 2; per.push((q - y) ** 2); if (Math.abs(q - 0.5) * 0.65 >= 0.1) { k++; kh += (q >= 0.5) === (y === 1); }
    if (Math.max(q, 1 - q) >= 0.6) { c++; ch += (q >= 0.5) === (y === 1); } }
  const o = { n, brier: n ? br / n : null, calls60: c, hit60: c ? r4(ch / c) : null, callsCal60: k, hitCal60: k ? r4(kh / k) : null }; Object.defineProperty(o, "per", { value: per }); return o;
}
const synS = rows.filter((x) => x.date < CUT), synT = rows.filter((x) => x.date >= CUT && x.avg10 >= 1.5);
const realRows = rows.filter((x) => x.real != null), realS = realRows.filter((x) => x.date < BCUT), realT = realRows.filter((x) => x.date >= BCUT);
const B = [0.84, 0.86, 0.88, 0.9, 0.92, 0.94, 0.96, 0.98, 1], DM = [1, 1.15, 1.3, 1.45, 1.6];
function fit(wfix, k) { let best = null; for (const b of B) for (const dm of DM) for (const w of k ? W : [0]) { const cfg = { b, dm, w: { ...wfix, ...(k ? { [k]: w } : {}) } }, s = score(synS.filter((x) => x.avg10 >= 1.5), cfg); if (!best || s.brier < best.s.brier) best = { cfg, s }; } return best; }
const report = (cfg) => ({ cfg, select: score(synS.filter((x) => x.avg10 >= 1.5), cfg), synTest: score(synT, cfg), realSelectHalf: score(realS, cfg, true), realTestHalf: score(realT, cfg, true), realAll: score(realRows, cfg, true) });
const se = (a, b) => { const d = a.per.map((v, i) => v - b.per[i]), m = d.reduce((x, y) => x + y, 0) / d.length; return r4(Math.sqrt(d.reduce((x, y) => x + (y - m) ** 2, 0) / (d.length - 1) / d.length)); };
const prodCfg = { b: 0.94, dm: 1.15, w: {} }, prod = report(prodCfg);
const base = fit({}), baseR = report(base.cfg);
const sigRes = {};
for (const k of Object.keys(SIG)) { const f = fit({}, k), r = report(f.cfg);
  sigRes[k] = { desc: SIG[k].d, w: f.cfg.w[k], b: f.cfg.b, dm: f.cfg.dm, selectBrierChange: r4(r.select.brier - baseR.select.brier), testBrierChange: r4(r.synTest.brier - baseR.synTest.brier), synTest: r.synTest,
    testBrierSE: se(r.synTest, baseR.synTest), realTestBrierChange: r4(r.realTestHalf.brier - baseR.realTestHalf.brier), realTestSE: se(r.realTestHalf, baseR.realTestHalf), realTestHalf: r.realTestHalf, realAllBrierChange: r4(r.realAll.brier - baseR.realAll.brier), realAll: r.realAll };
  console.log(k.padEnd(24), "w", f.cfg.w[k], "dSel", sigRes[k].selectBrierChange, "dTest", sigRes[k].testBrierChange, "60+", r.synTest.hit60, r.synTest.calls60, "| real dT", sigRes[k].realTestBrierChange, "60+", r.realTestHalf.hit60, r.realTestHalf.calls60, "| realAll d", sigRes[k].realAllBrierChange, r.realAll.hit60, r.realAll.calls60); }
// greedy forward combination chosen on the SELECT set only (needs >= 0.0003 select Brier gain per added signal)
let cur = base, used = [];
for (;;) { let bestK = null, bestF = null; for (const k of Object.keys(SIG)) { if (used.includes(k)) continue; const f = fit(cur.cfg.w, k); if (!bestF || f.s.brier < bestF.s.brier) { bestF = f; bestK = k; } }
  if (!bestF || cur.s.brier - bestF.s.brier < 0.0003) break; used.push(bestK); cur = bestF; console.log("greedy add", bestK, "w", bestF.cfg.w[bestK], "select", r4(bestF.s.brier)); }
const combo = report(cur.cfg);
// fixed two-signal formula (crowd + player spread), weights chosen on select only
const two = (() => { let f = fit({}, "reboundCrowd"); f = fit(f.cfg.w, "playerDispSpread"); return report(f.cfg); })();
const withSE = (r) => ({ ...r, synTestBrierChange: r4(r.synTest.brier - baseR.synTest.brier), synTestSE: se(r.synTest, baseR.synTest), realTestBrierChange: r4(r.realTestHalf.brier - baseR.realTestHalf.brier), realTestSE: se(r.realTestHalf, baseR.realTestHalf), realAllBrierChange: r4(r.realAll.brier - baseR.realAll.brier), realAllSE: se(r.realAll, baseR.realAll) });
const out = { made: new Date().toISOString(), mlLog: ML_PATH, seasonStart: SEASON_START, selectBefore: CUT, bookSelectBefore: BCUT, DSP: r4(DSP), rows: rows.length,
  productionSearchFormula: prod, baselineRefit: baseR, signals: sigRes, greedy: { added: used, ...withSE(combo) }, crowdPlusSpread: withSE(two), prodVsBaseline: withSE(prod), signsImprovingSynTest: Object.values(sigRes).filter((v) => v.testBrierChange < 0).length, signsImprovingRealTest: Object.values(sigRes).filter((v) => v.realTestBrierChange < 0).length };
fs.writeFileSync(path.join(DATA, "bs4-rebounds.json"), JSON.stringify(out, null, 1));
for (const [nm, r] of [["prod", prod], ["baseline", baseR], ["combo", combo], ["crowd+spread", two]]) console.log(nm, JSON.stringify(r.cfg), "syn", JSON.stringify(r.synTest), "realT", JSON.stringify(r.realTestHalf), "realAll", JSON.stringify(r.realAll));
