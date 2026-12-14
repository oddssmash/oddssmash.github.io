// decide-nba: NBA DOCTOR STRANGE DECIDER (final verdict on the open round-2 NBA formula choices, 2026-12-14).
// One criterion per decision, declared in CRIT below and written to G:/claude-work/oddssmash/decide-nba/criteria.json BEFORE
// any scoring. Choose on OLDER only (games before 2026-12-01), confirm on NEWER (2026-12-01..last graded day, 2026-12-14).
// Date-clustered bootstrap (resample whole game days), B=2000, fixed seed 20261214. Deterministic: two runs give identical output.
// LEAK RULE: every pre-tip absence = official NBA injury report at T-30 (status Out or Doubtful), parsed with the build's own
// parser (scripts/nba_injuries.py output for the 855 report PDFs, G:/claude-work/oddssmash/bs2r2-nba-04/parsed; loader as
// scripts/bs2r2-nba-04-avail.mjs). box.inj and "did not play" are never pre-tip knowledge here; box "played" is used only for
// (a) training labels of the prior-season ML logistic (games before 2026-10-20), (b) grading / voiding, and (c) clearly labelled
// hindsight contrasts that are never selectable.
// Reuses: scripts/t70-nba-lib.mjs (replay, candidates, calibration), bs2r2-nba-01 (ML skip features), bs2r2-nba-03 (props rows,
// dispersion, combos), bs2r2-nba-04 (report loader), bs2r2-nba-08 output (live assists) and its pre-game quarter check (rebuilt
// here from data/pbp + data/pretip.json). Sportsbook prices are never inputs: lines only decide what is graded; prices only count
// the 1.55+ subset. No network. Writes data/decide-nba.json.   Usage: node scripts/decide-nba.mjs
import fs from "node:fs";
import path from "node:path";
import { slotName } from "./bs2-nba-06-fetch.mjs";
import { ROOT, LOGF, RULESF, rd, r3, sig, logit, phi, pOver, loadGames, replay, fitLogit, candidatesFor, calP, calX, PRIOR, filtersFor, FILTERS, THRESH, decOf, ODDS_FLOOR, oddsFor } from "./t70-nba-lib.mjs";

const SPLIT = "2026-12-01", START = "2026-10-20", SEASON = 2027, SEED = 20261214, B = 2000;
const SCR = "G:/claude-work/oddssmash/decide-nba", IR = "G:/claude-work/oddssmash/ir", PARSED = "G:/claude-work/oddssmash/bs2r2-nba-04/parsed";
const DATA = path.join(ROOT, "data"), OUTF = path.join(DATA, "decide-nba.json");
fs.mkdirSync(SCR, { recursive: true });
const isOld = (d) => d < SPLIT;
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const clip = (p) => Math.min(1 - 1e-4, Math.max(1e-4, p));
const ll = (p, y) => -(y ? Math.log(clip(p)) : Math.log(1 - clip(p)));

// ======================================================================= criteria (declared before scoring)
const CRIT = {
  split: { older: `${START}..2026-11-30 (log-based sets: 2026-11-24..2026-11-30)`, newer: "2026-12-01..2026-12-14", rule: "choose on OLDER only, confirm on NEWER; date-clustered bootstrap B=2000 seed 20261214" },
  absence: "official injury report at T-30 (latest report at or before tip-30min), status Out or Doubtful, build parser (bs2r2-nba-04/parsed)",
  d1_mlCalibration: "Variants: none, logit shrink sig(0.85*logit p), Platt sig(a+b*logit p). Universe U1 = every regular-season game from 2026-10-20 with a T-30 report, walk-forward model chance (logistic on mNet, eloD, avD fitted on games before 2026-10-20; avD from T-30 absences). WINNER = lowest OLDER mean log loss (Platt scored 5-fold out-of-fold by day inside OLDER). FINAL = winner unless its NEWER paired log loss vs none has a date-bootstrap 95% CI entirely above 0 on U1 or on U2 (production stated ML chance from the mainline log), then none. U3 (t70 calibrated chance of published ML picks, days >= t70 cut 2026-12-03) is confirm-only for the '+t70 publish' part.",
  d2_teammateOutBoost: "Per stat (pts, reb, ast): B in {0, 0.25, 0.5}, mean x (1 + B x teamMiss) with teamMiss from T-30 absences. WINNER = lowest OLDER line-free log loss (lines floor(avg10)+0.5 and +-3) at dispersion multiplier 1. Minutes: lowest OLDER mean squared minutes error on rows with a teammate out. FINAL = winner unless NEWER paired score vs shipped B=0.5 has CI entirely above 0 (worse), then 0.5.",
  d3_pointsDispersion: "Points NB dispersion multiplier in {1, 1.5, 2, 2.5} at the decision-2 points boost. WINNER = lowest OLDER line-free log loss (primary); OLDER real graded points lines log loss reported as secondary (does not override). FINAL = winner unless NEWER line-free paired log loss vs 1 has CI entirely above 0, then 1.",
  d4_comboPricing: "PRA/PR/PA/RA: normInd (normal, independent sum), normCorr (normal with walk-forward residual correlations), simCop (NB marginals + Gaussian copula with the same correlations, 4000 draws, seeded). Means/dispersions from decisions 2-3. WINNER = lowest OLDER real-line log loss (book PRA lines from public/data/sim + sums of the real logged component lines). FINAL = winner unless NEWER paired log loss vs normInd has CI entirely above 0, then normInd.",
  filtersAndSkips: "Decisions 5 and 8. Variants enumerated incl. 'none'. Score on OLDER = excess hits (kept hits - kept x OLDER base rate), >= 3 dropped required, 'none' scores 0; ties -> fewer dropped. The top variant is ADOPTED only if its OLDER kept-minus-all hit-rate date-bootstrap 95% CI lower bound > 0; otherwise 'none'. An adopted rule falls back to 'none' if its NEWER kept-minus-all CI upper bound < 0.",
  d5_reboundAssistFilters: "Primary pool = every graded logged rebound/assist over in the mainline log (matched to a T-30 row); secondary = t70-published reb/ast overs recomputed with T-30 absences. Rule set as filtersAndSkips.",
  d6_liveAssistsAfterQ3: "Imported from data/bs2r2-nba-08-live.json liveChecks.props_Q3_ast_shipped_vs_tested (paired Brier shipped 1.3/0.95 minus tested 1.2/0.92, OLDER 2026-10-20..11-30). WINNER = lower OLDER Brier; FINAL = winner unless NEWER paired diff CI shows the winner worse.",
  d7_pregameQuarterSplit: "Site pre-game quarter projection = frozen pre-tip total (data/pretip.json, frozen before tip) x QF[q]/4. Variants: current QF [1.036,0.997,1.01,0.957]; Q1 share fitted on OLDER (Q2-Q4 rescaled to keep the sum 4); all four shares fitted on OLDER. WINNER = lowest OLDER quarter-total mean squared error (fitted variants scored 5-fold out-of-fold by day). FINAL = winner unless NEWER paired MSE vs current has CI entirely above 0. Q4 share reported (re-check).",
  d8_mlSkip: "Short-handed ML skip rules recomputed with T-30 report only (BS-10 opponent rotation out > k, own out > k, BS-06 own/net newly-out rotation minutes, combinations). Rule set as filtersAndSkips on U1 (all model ML picks) primary, U2t70 (t70-published ML picks) secondary.",
  d9_t70Regrade: "Walk-forward test record of t70 Top picks (days >= 2026-12-03) recomputed with T-30 absences: (a) stored rules exactly as published (calibration and portfolio fitted before 2026-12-03, publish guards); (b) calibration and portfolio refitted on OLDER (< 2026-12-03) with T-30 features. (a) is the honest number to show; (h) hindsight reproduction of 31/43 for reference.",
};
fs.writeFileSync(path.join(SCR, "criteria.json"), JSON.stringify(CRIT, null, 1));

// ======================================================================= helpers
const mul = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
// date-clustered bootstrap: agg(item) -> array of sums (or null), fin(totals) -> statistic
function boot(items, agg, fin, seed = SEED) {
  const by = new Map(); for (const it of items) { const v = agg(it); if (!v) continue; let s = by.get(it.day); if (!s) by.set(it.day, (s = v.map(() => 0))); for (let j = 0; j < v.length; j++) s[j] += v[j]; }
  const D = [...by.keys()].sort().map((k) => by.get(k)); if (D.length < 2) return null; const R = mul(seed), out = [];
  for (let b = 0; b < B; b++) { const t = D[0].map(() => 0); for (let i = 0; i < D.length; i++) { const d = D[Math.floor(R() * D.length)]; for (let j = 0; j < t.length; j++) t[j] += d[j]; } const v = fin(t); if (Number.isFinite(v)) out.push(v); }
  if (!out.length) return null; out.sort((a, b) => a - b); return [r4(out[Math.floor(0.025 * out.length)]), r4(out[Math.floor(0.975 * out.length)])]; }
const bootMean = (items, val) => boot(items, (it) => { const v = val(it); return v == null ? null : [v, 1]; }, (t) => t[0] / t[1]);
const bootRate = (items) => boot(items, (it) => [it.y, 1], (t) => t[0] / t[1]);
const bootKeptMinusAll = (items, keep) => boot(items, (it) => { const k = keep(it); return [it.y, 1, k ? it.y : 0, k ? 1 : 0]; }, (t) => (t[3] ? t[2] / t[3] - t[0] / t[1] : NaN));
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((m - s) / d), r3((m + s) / d)]; };
const rate = (xs) => { const n = xs.length, h = xs.reduce((a, x) => a + x.y, 0); return { n, hit: h, rate: n ? r3(h / n) : null, wilson95: wilson(h, n) }; };
const days = (xs) => new Set(xs.map((x) => x.day)).size;

// ======================================================================= games, names, official report (build parser)
const games = loadGames();
const TEAMS = rd(path.join(DATA, "teams.json"));
const teamByName = (nm) => { const t = TEAMS.find((t) => nm === t.name) || TEAMS.find((t) => nm.endsWith(t.short)) || TEAMS.find((t) => nm.replace("LA ", "Los Angeles ") === t.name); return t ? String(t.id) : null; };
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const flipName = (s) => { const i = s.indexOf(","); return i < 0 ? s : s.slice(i + 1).trim() + " " + s.slice(0, i).trim(); };
const etOff = (ms) => (ms < Date.parse("2026-11-01T06:00Z") ? -4 : -5);
const etDay = (ms) => new Date(ms + etOff(ms) * 3600e3).toISOString().slice(0, 10);
const morningMs = (tip) => Date.parse(etDay(tip) + "T11:00Z") - etOff(tip) * 3600e3;
const mmdd = (d) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;
const nameIdx = {}; // names -> ids only (no status), from box player lists of this season
for (const g of games) if (g.season === SEASON) for (const p of g.players || []) if (p.n) (nameIdx[String(p.t)] ||= {})[norm(p.n)] ??= String(p.id);
const INDEX = rd(`${IR}/index.json`), repCache = new Map(); let lostRows = 0;
function loadReport(name) { if (repCache.has(name)) return repCache.get(name); let rows = null; try { rows = rd(`${PARSED}/${name}.json`); } catch {}
  if (!Array.isArray(rows)) { repCache.set(name, null); return null; } const m = {};
  for (const r of rows) { if (!r.team || !r.date) continue; const tid = teamByName(r.team); if (!tid) { lostRows++; continue; } const id = nameIdx[tid]?.[norm(flipName(r.player))]; if (id) (m[r.date + "|" + tid] ||= new Map()).set(id, r.status); }
  repCache.set(name, m); return m; }
function statusAt(ms, tip, team) { const ent = INDEX[slotName(ms).name]; if (!ent || !ent.got) return null; const rep = loadReport(ent.got); if (!rep) return null;
  const e = rep[mmdd(etDay(tip)) + "|" + team]; return { submitted: !!e, get: (id) => (e ? e.get(String(id)) || "unlisted" : "notInReport") }; }
const FLAG = (s) => s === "Out" || s === "Doubtful";
function preTip(g) { const tip = Date.parse(g.date), H = String(g.home), A = String(g.away);
  const s30 = { [H]: statusAt(tip - 30 * 60e3, tip, H), [A]: statusAt(tip - 30 * 60e3, tip, A) }; if (!s30[H] || !s30[A]) return null;
  const sM = { [H]: statusAt(morningMs(tip), tip, H), [A]: statusAt(morningMs(tip), tip, A) }, flag = new Set();
  for (const t of [H, A]) for (const id of Object.values(nameIdx[t] || {})) if (FLAG(s30[t].get(id))) flag.add(id);
  return { s30, sM, flag, notSubmitted: (!s30[H].submitted) + (!s30[A].submitted) }; }
// rotation profile (BS-06 definition; box minutes of earlier games only)
const byTeam = {}; for (const g of games) if (g.season === SEASON) for (const t of [String(g.home), String(g.away)]) (byTeam[t] ||= []).push(g);
function rotation(team, date) { const prior = (byTeam[team] || []).filter((b) => Date.parse(b.date) < Date.parse(date)), pl = {};
  prior.forEach((b, i) => { for (const p of b.players) if (String(p.t) === team && p.min > 0) { const o = (pl[p.id] ||= { id: String(p.id), gp: 0, min: 0, last: -1 }); o.gp++; o.min += p.min; o.last = i; } });
  return Object.values(pl).map((o) => ({ ...o, avg: o.min / o.gp, since: prior.length - 1 - o.last })).filter((o) => o.gp >= 5 && o.avg >= 15 && o.since <= 10); }

// ======================================================================= replay 1: prior-season ML logistic (training labels = who played)
const hist = [];
replay(games, (g, ctx) => { if (![2, 3].includes(g.stype)) return; const day = g.date.slice(0, 10), play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  const tf = ctx.team(String(g.home), String(g.away), day, g.season, (id) => !play.has(String(id))); if (tf.nH < 3 || tf.nA < 3) return; hist.push({ x: [1, tf.mNet, tf.eloD, tf.avD], y: g.hs > g.as ? 1 : 0 }); }, START);
const mlPre = fitLogit(hist.map((h) => h.x), hist.map((h) => h.y), 0);

// ======================================================================= replay 2: everything pre-tip, this season
const RFILE = rd(RULESF), RULES = RFILE.rules, CUT_T70 = RFILE.cutDay;
const LOG = rd(LOGF), LG = new Map(LOG.games.map((g) => [String(g.game), g]));
const FAMS = ["pts", "reb", "ast"];
const U1 = [], C30 = [], C30void = [], CH = [], ROWS = [], audit = { regularSeasonGames: 0, withT30: 0, noT30: 0, teamsNotSubmittedT30: 0, t30FlaggedPlayers: 0, logGamesMatched: 0 };
const L10 = new Map();
replay(games, (g, ctx) => {
  const day = g.date.slice(0, 10), H = String(g.home), A = String(g.away);
  if (day >= START && g.season === SEASON && g.stype === 2) { audit.regularSeasonGames++; const pt = preTip(g);
    if (!pt) audit.noT30++;
    else { audit.withT30++; audit.teamsNotSubmittedT30 += pt.notSubmitted; audit.t30FlaggedPlayers += pt.flag.size;
      const isA = (id) => pt.flag.has(String(id)), played = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id))), isH = (id) => !played.has(String(id));
      const tfP = ctx.team(H, A, day, g.season, isA), tfB = ctx.team(H, A, day, g.season, isH), homeWin = g.hs > g.as ? 1 : 0;
      const news = (t, thr, ref) => { let m = 0; for (const o of rotation(t, g.date)) { if (o.avg < thr || !FLAG(pt.s30[t].get(o.id))) continue;
          if (ref === "prev" ? o.since === 0 : !(pt.sM[t] && FLAG(pt.sM[t].get(o.id)))) m += o.avg; } return m; };
      const feat = (pick) => { const own = pick === H ? H : A, opp = pick === H ? A : H, F = { oppOutN: (pick === H ? tfP.outA : tfP.outH).length, ownOutN: (pick === H ? tfP.outH : tfP.outA).length, oppOutNbox: (pick === H ? tfB.outA : tfB.outH).length };
        for (const thr of [15, 20]) for (const ref of ["prev", "morning"]) { F[`own_${ref}_${thr}`] = news(own, thr, ref); F[`opp_${ref}_${thr}`] = news(opp, thr, ref); } return F; };
      if (tfP.nH >= 3 && tfP.nA >= 3) { const pH = sig([1, tfP.mNet, tfP.eloD, tfP.avD].reduce((s, x, j) => s + x * mlPre[j], 0)), pick = pH >= 0.5 ? H : A;
        U1.push({ day, game: String(g.id), pH, yH: homeWin, pick, p: pick === H ? pH : 1 - pH, y: pick === H ? homeWin : 1 - homeWin, ...feat(pick) }); }
      const lg = LG.get(String(g.id));
      if (lg) { audit.logGamesMatched++;
        for (const c of candidatesFor(lg, ctx, isA, RULES.model, g.season)) { if (c.y == null) { C30void.push(c); continue; } c.odds = c.mk === "ml" ? decOf(lg.ml?.odds ?? null) : null; if (c.mk === "ml") Object.assign(c, feat(c.pick)); C30.push(c); }
        for (const c of candidatesFor(lg, ctx, isH, RULES.model, g.season)) { if (c.y == null) continue; c.odds = c.mk === "ml" ? decOf(lg.ml?.odds ?? null) : null; CH.push(c); } }
      // props rows (bs2r2-nba-03 recipe): players who played, >= 5 season games and >= 5 recent games
      for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const id = String(pl.id), home = String(pl.t) === H;
        const base = {}, seas = {}; let ok = true, ewMin = null, nS = 0;
        for (const f of FAMS) { const r = ctx.player(id, f, 0.5, "over", 0, day, g.season); if (!r) { ok = false; break; } base[f] = r.refMean; ewMin = r.ewMin; nS = r.nSeason; seas[f] = r.seasonAvg; }
        const last = L10.get(id) || []; if (!ok || nS < 5 || last.length < 5) continue;
        ROWS.push({ g: String(g.id), day, id, miss: home ? tfP.missH : tfP.missA, missBox: home ? tfB.missH : tfB.missA, ewMin, yMin: pl.min, y: { pts: pl.pts || 0, reb: pl.reb || 0, ast: pl.ast || 0 }, base, seas,
          a10: Object.fromEntries(FAMS.map((f) => [f, avg(last.map((x) => x[f]))])), disp: Object.fromEntries(FAMS.map((f) => [f, ctx.disp(f)])) }); } } }
  if (g.season === SEASON) for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const id = String(pl.id), L = L10.get(id) || []; L.push({ pts: pl.pts || 0, reb: pl.reb || 0, ast: pl.ast || 0 }); if (L.length > 10) L.shift(); L10.set(id, L); }
});
const OUT = { meta: { script: "scripts/decide-nba.mjs", run: "node scripts/decide-nba.mjs", dataAsOf: LOG.updated, seed: SEED, bootstrap: "date-clustered (game days), B=2000",
  split: { older: "2026-10-20..2026-11-30 (mainline-log sets start 2026-11-24)", newer: "2026-12-01..2026-12-14", t70Cut: CUT_T70 },
  absenceSource: CRIT.absence, mlTrainingRows: hist.length, mlPre: mlPre.map(r4), audit: { ...audit, reportRowsLostTeamName: lostRows, U1: U1.length, t30Candidates: C30.length, propRows: ROWS.length },
  caveats: [] }, criteria: CRIT };

// ======================================================================= D1 ML calibration
const SHR = 0.85;
const V1 = { none: () => (p) => p, [`logitShrink${SHR}`]: () => (p) => sig(SHR * logit(p)),
  platt: (tr) => { const w = fitLogit(tr.map((x) => [1, logit(x.p)]), tr.map((x) => x.y), 0); const f = (p) => sig(w[0] + w[1] * logit(p)); f.coef = w; return f; } };
function oof(old, mk) { const ds = [...new Set(old.map((x) => x.day))].sort(), fold = new Map(ds.map((d, i) => [d, i % 5])); let s = 0;
  for (let k = 0; k < 5; k++) { const tr = old.filter((x) => fold.get(x.day) !== k), te = old.filter((x) => fold.get(x.day) === k); if (!te.length) continue; const f = mk(tr); for (const x of te) s += ll(f(x.p), x.y); } return s / old.length; }
const band = (xs, f, lo) => { const k = xs.map((x) => { const q = f(x.p); return q >= 0.5 ? { s: q, h: x.y } : { s: 1 - q, h: 1 - x.y }; }).filter((x) => x.s >= lo); return { n: k.length, statedPickSide: k.length ? r3(avg(k.map((x) => x.s))) : null, real: k.length ? r3(avg(k.map((x) => x.h))) : null }; };
function calStudy(rows, label) { const old = rows.filter((x) => isOld(x.day)), nw = rows.filter((x) => !isOld(x.day)); const res = {};
  for (const [nm, mk] of Object.entries(V1)) { const fAll = mk(old); res[nm] = { name: nm, olderLL: r4(nm === "platt" ? oof(old, mk) : avg(old.map((x) => ll(fAll(x.p), x.y)))), newerLL: r4(avg(nw.map((x) => ll(fAll(x.p), x.y)))), coef: fAll.coef ? fAll.coef.map(r4) : undefined,
      newerStated: r3(avg(nw.map((x) => fAll(x.p)))), newerReal: r3(avg(nw.map((x) => x.y))), newerBands: { "60+": band(nw, fAll, 0.6), "65+": band(nw, fAll, 0.65), "70+": band(nw, fAll, 0.7) }, f: fAll }; }
  const ranking = Object.values(res).sort((a, b) => a.olderLL - b.olderLL);
  const pd = (a, b) => ({ d: r4(avg(nw.map((x) => ll(a.f(x.p), x.y) - ll(b.f(x.p), x.y)))), ci95: bootMean(nw, (x) => ll(a.f(x.p), x.y) - ll(b.f(x.p), x.y)) });
  const W = ranking[0];
  return { label, olderN: old.length, olderDays: days(old), newerN: nw.length, newerDays: days(nw), ranking: ranking.map(({ f, ...r }) => r), olderWinner: W.name,
    newerPaired: Object.fromEntries(ranking.filter((v) => v.name !== "none").map((v) => [`${v.name}_minus_none`, pd(v, res.none)])), _res: res }; }
const U1cal = U1.map((x) => ({ day: x.day, p: x.pH, y: x.yH }));
const U2 = LOG.games.filter((g) => g.ml && (g.ml.status === "hit" || g.ml.status === "miss") && g.ml.p != null).map((g) => ({ day: g.date.slice(0, 10), p: g.ml.p, y: g.ml.status === "hit" ? 1 : 0, odds: decOf(g.ml.odds ?? null) }));
{ const s1 = calStudy(U1cal, "U1 walk-forward model, home win chance, all games with a T-30 report"), s2 = calStudy(U2, "U2 production stated ML chance (mainline log, logged pre-tip)");
  const W = s1.olderWinner, worse = (s) => { const k = `${W}_minus_none`, c = s.newerPaired[k]?.ci95; return W !== "none" && !!(c && c[0] > 0); };
  const fb = worse(s1) || worse(s2);
  // U3: t70 calibrated chance of t70-published ML picks (T-30 features), days >= t70 cut (calibration out-of-sample)
  const u3 = C30.filter((c) => c.mk === "ml" && c.day >= CUT_T70).map((c) => ({ ...c, p: calP(c, { calib: RULES.calib }) })).filter((c) => c.p != null && c.p >= RULES.portfolioA.ml.threshold);
  const fS = V1[`logitShrink${SHR}`]();
  OUT.d1_mlCalibration = { U1: (({ _res, ...x }) => x)(s1), U2: (({ _res, ...x }) => x)(s2),
    U3_t70Published: { n: u3.length, days: days(u3), real: r3(avg(u3.map((x) => x.y))), statedNone: r3(avg(u3.map((x) => x.p))), statedShrunk: r3(avg(u3.map((x) => fS(x.p)))), llNone: r4(avg(u3.map((x) => ll(x.p, x.y)))), llShrunk: r4(avg(u3.map((x) => ll(fS(x.p), x.y)))),
      shrunkMinusNone: bootMean(u3, (x) => ll(fS(x.p), x.y) - ll(x.p, x.y)), note: "confirm-only: t70 calibration was fitted on log days < " + CUT_T70 },
    olderWinner: W, fellBack: fb, final: fb ? "none" : W, runnerUps: s1.ranking.slice(1).map((r) => r.name),
    plattCoefU2older: s2._res.platt.coef?.map(r4), plattCoefU1older: s1._res.platt.coef?.map(r4) }; }

// ======================================================================= D2-D4 props
const BOOSTS = [0, 0.25, 0.5], PMULTS = [1, 1.5, 2, 2.5], OFFS = [-3, 0, 3];
const meanOf = (r, f, b) => r.base[f] * (1 + b * r.miss);
const synEvents = (r, f) => { const a = r.a10[f]; if (a == null || a < 1.5) return []; return OFFS.map((o) => Math.floor(a) + 0.5 + o).filter((L) => L > 0); };
const rowBy = new Map(ROWS.map((r) => [r.g + ":" + r.id, r]));
const realProps = []; for (const m of LOG.games) for (const q of m.props || []) if (q.status === "hit" || q.status === "miss") { const r = rowBy.get(String(m.game) + ":" + String(q.player.id));
  realProps.push({ g: String(m.game), day: m.date.slice(0, 10), id: String(q.player.id), fam: q.fam, line: q.line, side: q.side, pPub: q.p, actual: q.actual, y: q.status === "hit" ? 1 : 0, r: r || null }); }
function scoreFam(f, b, mult, set, P) { const items = [];
  if (set === "syn") { for (const r of ROWS) { if ((isOld(r.day) ? "older" : "newer") !== P) continue; const m = meanOf(r, f, b), d = r.disp[f] * mult; for (const L of synEvents(r, f)) { const p = pOver(m, L, d), y = r.y[f] > L ? 1 : 0; items.push({ day: r.day, ll: ll(p, y), p, y }); } } }
  else for (const x of realProps) { if (x.fam !== f || !x.r || (isOld(x.day) ? "older" : "newer") !== P || x.actual === x.line) continue; const p = pOver(meanOf(x.r, f, b), x.line, x.r.disp[f] * mult), y = x.actual > x.line ? 1 : 0; items.push({ day: x.day, ll: ll(p, y), p, y }); }
  return items; }
const summ = (it) => ({ n: it.length, days: days(it), logloss: r4(avg(it.map((i) => i.ll))) });
const pairedLL = (A, C) => { const it = A.map((a, i) => ({ day: a.day, d: a.ll - C[i].ll })); return { n: it.length, dLogloss: r4(avg(it.map((i) => i.d))), ci95: bootMean(it, (i) => i.d) }; };
// D2
const D2 = { perStat: {} }; const BW = {};
for (const f of FAMS) { const grid = BOOSTS.map((b) => ({ B: b, olderSyn: summ(scoreFam(f, b, 1, "syn", "older")), olderReal: summ(scoreFam(f, b, 1, "real", "older")) })).sort((a, c) => a.olderSyn.logloss - c.olderSyn.logloss);
  const W = grid[0].B, conf = { newerSyn_vsShipped05: pairedLL(scoreFam(f, W, 1, "syn", "newer"), scoreFam(f, 0.5, 1, "syn", "newer")), newerReal_vsShipped05: pairedLL(scoreFam(f, W, 1, "real", "newer"), scoreFam(f, 0.5, 1, "real", "newer")),
    olderSyn_vsShipped05: pairedLL(scoreFam(f, W, 1, "syn", "older"), scoreFam(f, 0.5, 1, "syn", "older")) };
  const fb = W !== 0.5 && !!(conf.newerSyn_vsShipped05.ci95 && conf.newerSyn_vsShipped05.ci95[0] > 0);
  BW[f] = fb ? 0.5 : W; D2.perStat[f] = { ranking: grid.map((g) => ({ ...g, newerSyn: summ(scoreFam(f, g.B, 1, "syn", "newer")), newerReal: summ(scoreFam(f, g.B, 1, "real", "newer")) })), olderWinner: W, confirm: conf, fellBack: fb, final: BW[f] }; }
{ const mse = (L, b) => avg(L.map((r) => (r.yMin - r.ewMin * (1 + b * r.miss)) ** 2)), O = ROWS.filter((r) => isOld(r.day) && r.miss > 0), N = ROWS.filter((r) => !isOld(r.day) && r.miss > 0);
  const grid = BOOSTS.map((b) => ({ B: b, olderMSE: r4(mse(O, b)), olderBias: r4(avg(O.map((r) => r.yMin - r.ewMin * (1 + b * r.miss)))), newerMSE: r4(mse(N, b)), newerBias: r4(avg(N.map((r) => r.yMin - r.ewMin * (1 + b * r.miss)))) })).sort((a, c) => a.olderMSE - c.olderMSE);
  const W = grid[0].B, c = bootMean(N, (r) => (r.yMin - r.ewMin * (1 + W * r.miss)) ** 2 - (r.yMin - r.ewMin * (1 + 0.5 * r.miss)) ** 2), fb = W !== 0.5 && !!(c && c[0] > 0);
  BW.minutes = fb ? 0.5 : W; D2.minutes = { rowsWithTeammateOut: { older: O.length, newer: N.length }, ranking: grid, olderWinner: W, newerMSE_vsShipped05_ci95: c, fellBack: fb, final: BW.minutes }; }
// hindsight contrast: how much of the boost's apparent value came from after-tip absences
D2.hindsightContrast = Object.fromEntries(["older", "newer"].map((P) => { const L = ROWS.filter((r) => (isOld(r.day) ? "older" : "newer") === P);
  return [P, { rowsTeammateOutT30: L.filter((r) => r.miss > 0).length, rowsTeammateOutBox: L.filter((r) => r.missBox > 0).length, meanMissT30: r4(avg(L.map((r) => r.miss))), meanMissBox: r4(avg(L.map((r) => r.missBox))),
    ptsBiasT30rows_B05: r4(avg(L.filter((r) => r.miss > 0).map((r) => r.y.pts - meanOf(r, "pts", 0.5)))), ptsBiasT30rows_B0: r4(avg(L.filter((r) => r.miss > 0).map((r) => r.y.pts - meanOf(r, "pts", 0)))) }]; }));
OUT.d2_teammateOutBoost = D2;
// D3
{ const b = BW.pts, grid = PMULTS.map((m) => ({ mult: m, olderSyn: summ(scoreFam("pts", b, m, "syn", "older")), olderReal: summ(scoreFam("pts", b, m, "real", "older")), newerSyn: summ(scoreFam("pts", b, m, "syn", "newer")), newerReal: summ(scoreFam("pts", b, m, "real", "newer")) }));
  const bySyn = [...grid].sort((a, c) => a.olderSyn.logloss - c.olderSyn.logloss), byReal = [...grid].sort((a, c) => a.olderReal.logloss - c.olderReal.logloss), W = bySyn[0].mult;
  const conf = { newerSyn_vsMult1: pairedLL(scoreFam("pts", b, W, "syn", "newer"), scoreFam("pts", b, 1, "syn", "newer")), newerReal_vsMult1: pairedLL(scoreFam("pts", b, W, "real", "newer"), scoreFam("pts", b, 1, "real", "newer")),
    olderReal_vsMult1: pairedLL(scoreFam("pts", b, W, "real", "older"), scoreFam("pts", b, 1, "real", "older")) };
  const fb = W !== 1 && !!(conf.newerSyn_vsMult1.ci95 && conf.newerSyn_vsMult1.ci95[0] > 0);
  OUT.d3_pointsDispersion = { atPtsBoost: b, ranking: bySyn, olderWinnerLineFree: W, olderWinnerRealLines: byReal[0].mult, confirm: conf, fellBack: fb, final: fb ? 1 : W,
    reboundAssistCurveInfo: Object.fromEntries(["reb", "ast"].map((f) => [f, PMULTS.map((m) => ({ mult: m, olderSyn: summ(scoreFam(f, BW[f], m, "syn", "older")).logloss }))])) }; }
const PM = { pts: OUT.d3_pointsDispersion.final, reb: 1, ast: 1 };
// D4 combos
const COMBO = { pra: ["pts", "reb", "ast"], pr: ["pts", "reb"], pa: ["pts", "ast"], ra: ["reb", "ast"] }, PAIRS = [["pts", "reb"], ["pts", "ast"], ["reb", "ast"]], NSIM = 4000;
const rhoByDay = new Map(); { const acc = Object.fromEntries(PAIRS.map(([a, b]) => [a + b, { sxy: 0, sxx: 0, syy: 0, n: 0 }])), dl = [...new Set(ROWS.map((r) => r.day))].sort(), byD = new Map();
  for (const r of ROWS) (byD.get(r.day) || byD.set(r.day, []).get(r.day)).push(r);
  for (const d of dl) { rhoByDay.set(d, Object.fromEntries(PAIRS.map(([a, b]) => { const c = acc[a + b]; return [a + b, c.n > 300 ? c.sxy / Math.sqrt(c.sxx * c.syy) : 0]; })));
    for (const r of byD.get(d)) { const z = {}; for (const f of FAMS) { const m = meanOf(r, f, BW[f]), v = m + r.disp[f] * PM[f] * m * m; z[f] = (r.y[f] - m) / Math.sqrt(Math.max(v, 0.25)); }
      for (const [a, b] of PAIRS) { const c = acc[a + b]; c.sxy += z[a] * z[b]; c.sxx += z[a] ** 2; c.syy += z[b] ** 2; c.n++; } } } }
const rho = (day, a, b) => (rhoByDay.get(day) || {})[a + b] ?? (rhoByDay.get(day) || {})[b + a] ?? 0;
function nbCdf(m, d, maxK) { const r = 1 / Math.max(d, 1e-6), pp = r / (r + m); let pk = Math.pow(pp, r), c = 0; const out = []; for (let i = 0; i <= maxK; i++) { c += pk; out.push(c); pk *= ((i + r) / (i + 1)) * (1 - pp); } return out; }
const qNB = (cdf, u) => { let lo = 0, hi = cdf.length - 1; if (u > cdf[hi]) return hi; while (lo < hi) { const md = (lo + hi) >> 1; if (cdf[md] >= u) hi = md; else lo = md + 1; } return lo; };
const gauss = (R) => { let u = 0; while (u === 0) u = R(); const v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
function pCombo(method, r, comps, line) { const m = comps.map((f) => meanOf(r, f, BW[f])), d = comps.map((f) => r.disp[f] * PM[f]), v = m.map((x, i) => x + d[i] * x * x), mu = m.reduce((a, c) => a + c, 0);
  if (method !== "simCop") { let V = v.reduce((a, c) => a + c, 0); if (method === "normCorr") for (let i = 0; i < comps.length; i++) for (let j = i + 1; j < comps.length; j++) V += 2 * rho(r.day, comps[i], comps[j]) * Math.sqrt(v[i] * v[j]); return 1 - phi((line - mu) / Math.sqrt(V)); }
  const R = mul(1000003 + (Number(r.id) % 100000) + (Number(r.g) % 1000)), cdfs = comps.map((f, i) => nbCdf(m[i], d[i], Math.ceil(m[i] * 6 + 40))), k = comps.length;
  const C = comps.map((a) => comps.map((b2) => (a === b2 ? 1 : rho(r.day, a, b2)))), Lc = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let i = 0; i < k; i++) for (let j = 0; j <= i; j++) { let s = C[i][j]; for (let q = 0; q < j; q++) s -= Lc[i][q] * Lc[j][q]; Lc[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-9)) : s / Lc[j][j]; }
  let over = 0; for (let s = 0; s < NSIM; s++) { const e = comps.map(() => gauss(R)); let tot = 0; for (let i = 0; i < k; i++) { let z = 0; for (let j = 0; j <= i; j++) z += Lc[i][j] * e[j]; tot += qNB(cdfs[i], phi(z)); } if (tot > line) over++; }
  return over / NSIM; }
const RC = []; { const comp = new Map(); for (const x of realProps) { if (!FAMS.includes(x.fam) || !x.r) continue; const k = x.g + ":" + x.id; (comp.get(k) || comp.set(k, {}).get(k))[x.fam] = x.line; }
  for (const [k, c] of [...comp.entries()].sort()) { const r = rowBy.get(k); for (const [cb, parts] of Object.entries(COMBO)) if (parts.every((f) => c[f] != null)) RC.push({ src: "proxySumOfRealLines", combo: cb, r, day: r.day, line: parts.reduce((a, f) => a + c[f], 0), tot: parts.reduce((a, f) => a + r.y[f], 0) }); }
  const simDir = path.join(ROOT, "public", "data", "sim"); for (const f of fs.readdirSync(simDir).sort()) { let j; try { j = rd(path.join(simDir, f)); } catch { continue; }
    for (const p of j.comparison?.props || []) if (p.stat === "pra" && p.bookLine != null) { const r = rowBy.get(String(j.id ?? f.replace(".json", "")) + ":" + String(p.id)); if (r) RC.push({ src: "bookPRA", combo: "pra", r, day: r.day, line: p.bookLine, tot: r.y.pts + r.y.reb + r.y.ast }); } } }
const RCg = RC.filter((x) => !(Number.isInteger(x.line) && x.tot === x.line));
const METHODS = ["normInd", "normCorr", "simCop"], pcache = new Map();
const pc = (x, mth) => { const key = mth + "|" + x.src + x.combo + x.r.g + x.r.id; if (!pcache.has(key)) pcache.set(key, pCombo(mth, x.r, COMBO[x.combo], x.line)); return pcache.get(key); };
const scoreC = (L, mth) => L.map((x) => { const p = pc(x, mth), y = x.tot > x.line ? 1 : 0; return { day: x.day, ll: ll(p, y), p, y }; });
{ const O = RCg.filter((x) => isOld(x.day)), N = RCg.filter((x) => !isOld(x.day));
  const grid = METHODS.map((m) => ({ method: m, older: summ(scoreC(O, m)), newer: summ(scoreC(N, m)), bookPRAonlyAll: summ(scoreC(RCg.filter((x) => x.src === "bookPRA"), m)) })).sort((a, c) => a.older.logloss - c.older.logloss);
  const W = grid[0].method, conf = Object.fromEntries(METHODS.filter((m) => m !== "normInd").map((m) => [`${m}_minus_normInd`, { older: pairedLL(scoreC(O, m), scoreC(O, "normInd")), newer: pairedLL(scoreC(N, m), scoreC(N, "normInd")) }]));
  const c = W === "normInd" ? null : conf[`${W}_minus_normInd`].newer.ci95, fb = !!(c && c[0] > 0);
  OUT.d4_comboPricing = { realLines: { n: RCg.length, older: O.length, newer: N.length, pushesDropped: RC.length - RCg.length, bySource: { bookPRA: RCg.filter((x) => x.src === "bookPRA").length, proxy: RCg.filter((x) => x.src !== "bookPRA").length } },
    rhoLastDay: Object.fromEntries(Object.entries(rhoByDay.get([...rhoByDay.keys()].sort().pop()) || {}).map(([k, v]) => [k, r3(v)])), ranking: grid, paired: conf, olderWinner: W, fellBack: fb, final: fb ? "normInd" : W,
    note: "means use decision-2 boosts and decision-3 points dispersion; proxies are sums of real logged component lines for the same player-game (the log has no combo lines)" }; }

// ======================================================================= shared rule selector (D5, D8)
function selectRule(V, rows, label) { const old = rows.filter((r) => isOld(r.day)), nw = rows.filter((r) => !isOld(r.day)), base = avg(old.map((r) => r.y)) ?? 0;
  const sc = V.map((v) => { const k = old.filter(v.keep), dr = old.length - k.length; return { v, dr, ex: v.name === "none" ? 0 : dr >= 3 ? k.reduce((a, r) => a + r.y, 0) - k.length * base : -Infinity }; }).sort((a, b) => b.ex - a.ex || a.dr - b.dr);
  const show = (v) => { const ko = old.filter(v.keep), kn = nw.filter(v.keep); return { name: v.name, older: { all: rate(old), kept: rate(ko), dropped: old.length - ko.length, keptMinusAll_ci95: v.name === "none" ? null : bootKeptMinusAll(old, v.keep) },
    newer: { all: rate(nw), kept: rate(kn), dropped: nw.length - kn.length, keptMinusAll_ci95: v.name === "none" ? null : bootKeptMinusAll(nw, v.keep) } }; };
  const top = sc[0], topS = show(top.v), adopt = top.v.name !== "none" && !!(topS.older.keptMinusAll_ci95 && topS.older.keptMinusAll_ci95[0] > 0);
  const fb = adopt && !!(topS.newer.keptMinusAll_ci95 && topS.newer.keptMinusAll_ci95[1] < 0);
  return { label, olderN: old.length, olderDays: days(old), newerN: nw.length, newerDays: days(nw), variants: V.length, olderTop: topS, olderTopExcessHits: r3(top.ex), runnerUps: sc.slice(1, 4).map((s) => ({ excessHits: r3(s.ex), ...show(s.v) })),
    shareBeatingNone: r3(sc.filter((s) => s.ex > 0).length / sc.length), adopted: adopt, fellBack: fb, final: adopt && !fb ? top.v.name : "none" }; }

// ======================================================================= D5 rebound / assist over filters
{ const seasonAgree = (x) => pOver(x.r.seas.reb, x.line, x.r.disp.reb) >= 0.5;
  const Vreb = [{ name: "none", keep: () => true }, { name: "seasonModelAgrees_BS04", keep: seasonAgree }, { name: "noTeammateOutT30", keep: (x) => !(x.r.miss > 0) }, { name: "seasonAgrees_and_noTeammateOutT30", keep: (x) => seasonAgree(x) && !(x.r.miss > 0) }];
  const Vast = [{ name: "none", keep: () => true }, { name: "dropStatedP70plus_BS04", keep: (x) => x.pPub < 0.7 }, { name: "noTeammateOutT30", keep: (x) => !(x.r.miss > 0) }, { name: "dropP70plus_or_teammateOutT30", keep: (x) => x.pPub < 0.7 && !(x.r.miss > 0) }];
  const poolA = (f) => realProps.filter((x) => x.fam === f && x.side === "over" && x.r);
  const guardsP = (c) => FILTERS.gap30(c) && FILTERS.notCold(c);
  const poolB = (seg) => C30.filter((c) => c.seg === seg).filter((c) => { const o = RULES.portfolioA[seg]; if (!o || o.exclude) return false; const p = calP(c, { calib: RULES.calib }); return p != null && p >= Math.max(0.5, o.threshold) && FILTERS[o.filter](c) && guardsP(c); })
    .map((c) => ({ day: c.day, y: c.y, line: c.line, pPub: c.prodP, r: rowBy.get(c.game + ":" + c.pid) })).filter((x) => x.r);
  const reb = selectRule(Vreb, poolA("reb"), "all graded logged rebound overs"), ast = selectRule(Vast, poolA("ast"), "all graded logged assist overs");
  OUT.d5_reboundAssistFilters = { rebOver: { primary: reb, t70Published: selectRule(Vreb, poolB("prop_reb_over"), "t70-published rebound overs (T-30 features)") },
    astOver: { primary: ast, t70Published: selectRule(Vast, poolB("prop_ast_over"), "t70-published assist overs (T-30 features)") }, finalReb: reb.final, finalAst: ast.final }; }

// ======================================================================= D6 live assists after Q3 (imported)
{ const L = rd(path.join(DATA, "bs2r2-nba-08-live.json")), x = L.liveChecks.props_Q3_ast_shipped_vs_tested, sh = L.liveChecks.props_Q3_ast_asShippedInApp, h = L.liveChecks.props_half_ast_shipped_vs_tested;
  const W = x.older.diff > 0 ? "tested_sM1.2_cap0.92" : "shipped_sM1.3_cap0.95", nwc = x.newer.ci95DateBoot, fb = W.startsWith("tested") ? !!(nwc && nwc[1] < 0) : !!(nwc && nwc[0] > 0);
  OUT.d6_liveAssistsAfterQ3 = { source: "data/bs2r2-nba-08-live.json (split 2026-12-01; seed 20261214, 2000 date draws)", pairedBrier_shippedMinusTested: { older: x.older, newer: x.newer, season: x.season },
    shippedVsOldSite: { older: sh.older, newer: sh.newer }, atHalfIdentical: h.older.diff === 0 && h.newer.diff === 0, olderWinner: W, fellBack: fb, final: fb ? (W.startsWith("tested") ? "shipped_sM1.3_cap0.95" : "tested_sM1.2_cap0.92") : W,
    note: "assists only: after Q3 the app's QP block (m 1.3, cap 0.95) also drives points, which were tested with those values; keep points at 1.3/0.95." }; }

// ======================================================================= D7 pre-game quarter split (site total x QF)
{ const QF0 = [1.036, 0.997, 1.01, 0.957], PRETIP = rd(path.join(DATA, "pretip.json"))?.games || {}, QR = [];
  for (const g of games) { if (g.stype !== 2 || g.date.slice(0, 10) < START) continue; const pt = PRETIP[g.id]; if (!pt || !pt.hs || !pt.as || (pt.frozen && pt.frozen > g.date)) continue;
    let p; try { p = rd(path.join(DATA, "pbp", `${g.id}.json`)); } catch { continue; } if (p.np || p.gap || !p.q?.[0] || p.q[0].length < 4 || p.q[1].length < 4) continue;
    const q = [0, 1, 2, 3].map((i) => p.q[0][i] + p.q[1][i]); QR.push({ day: g.date.slice(0, 10), T: pt.hs + pt.as, q, fg: q.reduce((a, b) => a + b, 0) }); }
  const fitQ1 = (tr) => { const s1 = 4 * tr.reduce((a, r) => a + r.q[0], 0) / tr.reduce((a, r) => a + r.fg, 0), k = (4 - s1) / (4 - QF0[0]); return [s1, QF0[1] * k, QF0[2] * k, QF0[3] * k]; };
  const fitAll = (tr) => { const F = tr.reduce((a, r) => a + r.fg, 0); return [0, 1, 2, 3].map((i) => 4 * tr.reduce((a, r) => a + r.q[i], 0) / F); };
  const V = { current: () => QF0, lowerQ1: fitQ1, allFourShares: fitAll };
  const se = (r, qf) => avg([0, 1, 2, 3].map((i) => (r.q[i] - r.T * qf[i] / 4) ** 2));
  const old = QR.filter((r) => isOld(r.day)), nw = QR.filter((r) => !isOld(r.day)), ds = [...new Set(old.map((r) => r.day))].sort(), fold = new Map(ds.map((d, i) => [d, i % 5]));
  const oofSE = (mk) => { let s = 0; for (let k = 0; k < 5; k++) { const tr = old.filter((r) => fold.get(r.day) !== k), qf = mk(tr); for (const r of old.filter((r) => fold.get(r.day) === k)) s += se(r, qf); } return s / old.length; };
  const res = Object.entries(V).map(([nm, mk]) => ({ name: nm, qf: mk(old).map(r4), olderMSE: r4(oofSE(mk)), newerMSE: r4(avg(nw.map((r) => se(r, mk(old))))) })).sort((a, b) => a.olderMSE - b.olderMSE);
  const W = res[0], qfW = V[W.name](old), d = bootMean(nw, (r) => se(r, qfW) - se(r, QF0)), fb = W.name !== "current" && !!(d && d[0] > 0);
  const resid = (L, i) => ({ n: L.length, meanActualMinusProj: r3(avg(L.map((r) => r.q[i] - r.T * QF0[i] / 4))), shareBeyondGame: r3(avg(L.map((r) => (r.q[i] - r.T * QF0[i] / 4) - (QF0[i] / 4) * (r.fg - r.T)))),
    ci95: bootMean(L, (r) => (r.q[i] - r.T * QF0[i] / 4) - (QF0[i] / 4) * (r.fg - r.T)) });
  const brier = (L, i, qf) => avg(L.map((r) => { const line = Math.round(r.T * QF0[i] / 4 - 0.5) + 0.5, p = 1 - phi((line - r.T * qf[i] / 4) / 7); return (p - (r.q[i] > line ? 1 : 0)) ** 2; }));
  OUT.d7_pregameQuarterSplit = { games: { older: old.length, olderDays: days(old), newer: nw.length, newerDays: days(nw) }, ranking: res, olderWinner: W.name, newerMSE_winnerMinusCurrent_ci95: d, fellBack: fb, final: fb ? "current" : W.name, finalQF: (fb ? QF0 : qfW).map(r4),
    shareOnlyResidual: { Q1: { older: resid(old, 0), newer: resid(nw, 0) }, Q4: { older: resid(old, 3), newer: resid(nw, 3) } },
    brierAtCurrentHalfLine_sd7: { Q1: { olderCurrent: r4(brier(old, 0, QF0)), newerCurrent: r4(brier(nw, 0, QF0)), newerFinal: r4(brier(nw, 0, fb ? QF0 : qfW)) }, Q4: { newerCurrent: r4(brier(nw, 3, QF0)), newerFinal: r4(brier(nw, 3, fb ? QF0 : qfW)) } },
    crossCheck08: "bs2r2-nba-08 pregameSegments: Q1 share-only residual -2.16 (site) / -2.15 (EWMA flat QF) older, both CIs below 0; Q4 CIs include 0 on older." }; }

// ======================================================================= D8 ML skip rules (T-30 only)
{ const V = [{ name: "none", keep: () => true }];
  for (const k of [1, 2, 3, 4, 5]) V.push({ name: `BS10_oppOut>${k}`, keep: (x) => x.oppOutN <= k });
  for (const k of [1, 2, 3, 4, 5]) V.push({ name: `ownOut>${k}`, keep: (x) => x.ownOutN <= k });
  for (const ref of ["prev", "morning"]) for (const thr of [15, 20]) for (const X of [1, 15, 25, 35]) {
    V.push({ name: `BS06_net_${ref}_thr${thr}_ge${X}`, keep: (x) => x[`own_${ref}_${thr}`] - x[`opp_${ref}_${thr}`] < X });
    V.push({ name: `BS06_own_${ref}_thr${thr}_ge${X}`, keep: (x) => x[`own_${ref}_${thr}`] < X }); }
  const b10 = V.filter((v) => v.name.startsWith("BS10")), b06 = V.filter((v) => v.name.startsWith("BS06"));
  for (const a of b10) for (const b of b06) V.push({ name: `BOTH[${a.name}|${b.name}]`, keep: (x) => a.keep(x) && b.keep(x) });
  const u2t = C30.filter((c) => c.mk === "ml").map((c) => ({ ...c, p: calP(c, { calib: RULES.calib }) })).filter((c) => c.p != null && c.p >= RULES.portfolioA.ml.threshold);
  const s1 = selectRule(V, U1, "U1 model ML picks, every game with a T-30 report"), s2 = selectRule(V, u2t, "U2t70 t70-published ML picks (T-30 features)");
  const hind = (rows) => { const old = rows.filter((r) => isOld(r.day)), nw = rows.filter((r) => !isOld(r.day)), k = (x) => x.oppOutNbox <= 3; return { rule: "HINDSIGHT box oppOut>3 (not selectable)", older: { kept: rate(old.filter(k)), all: rate(old) }, newer: { kept: rate(nw.filter(k)), all: rate(nw) } }; };
  OUT.d8_mlSkip = { U1: s1, U2t70: s2, hindsightContrastU1: hind(U1), oppOutMean: { t30: r3(avg(U1.map((x) => x.oppOutN))), box: r3(avg(U1.map((x) => x.oppOutNbox))) }, final: s1.final === "none" && s2.final === "none" ? "none" : s1.final !== "none" ? s1.final : s2.final }; }

// ======================================================================= D9 re-grade the t70 walk-forward record (31/43)
const PORT = { ...RULES.portfolioA, total: { exclude: true } };
const guards = (c) => { if (c.mk === "total") return false; if (c.mk === "spread") return Math.abs(c.gap) >= 3; if (c.mk === "prop") return FILTERS.gap30(c) && FILTERS.notCold(c); return true; };
const pubWith = (port, calib) => (c) => { const o = port[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, { calib }); return c.calP != null && c.calP >= Math.max(0.5, o.threshold) && FILTERS[o.filter](c) && guards(c); };
const seedBase = (port, calib) => (c) => { const o = port[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, { calib }); return c.calP != null && c.calP >= o.threshold && FILTERS[o.filter](c); };
function search(pool, target, calib, minN = 8) { // copy of t70-nba-portfolio.mjs search()
  const opt = (seg, xs, thr, f) => xs.filter((c) => c.seg === seg && c.calP != null && c.calP >= thr && FILTERS[f](c));
  const segs = [...new Set(pool.map((c) => c.seg))].filter((s) => calib[s]).sort(), O = {};
  for (const s of segs) { O[s] = [{ exclude: true, n: 0, h: 0 }]; for (const f of filtersFor(s)) for (const t of THRESH) { const q = opt(s, pool, t, f); if (q.length >= minN) O[s].push({ filter: f, threshold: t, n: q.length, h: q.reduce((a, c) => a + c.y, 0) }); } }
  let best = null;
  for (let li = 0; li <= 400; li++) { const lam = li === 400 ? 1e6 : li * 0.25; let n = 0, h = 0; const pick = {};
    for (const s of segs) { let b = O[s][0], bv = 0; for (const o of O[s]) { const v = o.n + lam * (o.h - target * o.n) + 1e-9 * o.h; if (v > bv + 1e-12) { bv = v; b = o; } } pick[s] = b; n += b.n; h += b.h; }
    if (n > 0 && h / n >= target && (!best || n > best.n || (n === best.n && h > best.h))) best = { n, h, pick: JSON.parse(JSON.stringify(pick)) }; }
  if (!best) return null; const P = {}; for (const s of segs) { const p = best.pick[s]; P[s] = p.exclude ? { exclude: true } : { threshold: p.threshold, filter: p.filter, olderN: p.n, olderHit: p.h }; } return P; }
const priced = (c) => c.mk === "ml" ? c.odds != null && c.odds >= ODDS_FLOOR : false; // props carry no stored price; spreads/totals excluded from the portfolio
const recOf = (xs) => ({ ...rate(xs), days: days(xs), dayBoot95: bootRate(xs), byMarket: Object.fromEntries([...new Set(xs.map((c) => c.seg))].sort().map((s) => [s, rate(xs.filter((c) => c.seg === s))])), priced155: rate(xs.filter(priced)) });
{ const nwH = CH.filter((c) => c.day >= CUT_T70), nw30 = C30.filter((c) => c.day >= CUT_T70);
  const hindBase = nwH.filter(seedBase(RULES.portfolioA, RULES.calib)), hindPub = hindBase.filter((c) => c.mk !== "total" && guards(c));
  const a = nw30.filter(pubWith(PORT, RULES.calib));
  // (b) refit calibration + portfolio with T-30 features on older (< t70 cut)
  const old30 = C30.filter((c) => c.day < CUT_T70), calib = {}; for (const s of [...new Set(C30.map((c) => c.seg))].sort()) { const xs = old30.filter((c) => c.seg === s); if (xs.length >= 10) calib[s] = fitLogit(xs.map(calX), xs.map((c) => c.y), 2, PRIOR(s)); }
  for (const c of old30) c.calP = calP(c, { calib }); const PB = search(old30, 0.72, calib), PBx = PB ? { ...PB, total: { exclude: true } } : null;
  const bsel = PBx ? nw30.map((c) => ({ ...c })).filter(pubWith(PBx, calib)) : [];
  const keyOf = (c) => [c.game, c.mk, c.pid || "game", c.fam || "", c.side || "", c.line ?? ""].join("|"), hk = new Set(hindPub.map(keyOf)), ak = new Set(a.map(keyOf));
  const voids = C30void.filter((c) => c.day >= CUT_T70).filter(pubWith(PORT, RULES.calib));
  OUT.d9_t70Regrade = { from: CUT_T70, to: "2026-12-14", voidedOrPushedPicksNotCounted: voids.map((c) => ({ day: c.day, seg: c.seg, pick: c.name || c.pick })), hindsightReproduction: recOf(hindPub), honestStoredRules: recOf(a), honestRefitT30: { portfolio: PB, ...recOf(bsel) },
    pickChurn: { inHindsightOnly: hindPub.filter((c) => !ak.has(keyOf(c))).map((c) => ({ day: c.day, seg: c.seg, pick: c.name || c.pick, y: c.y })), inT30Only: a.filter((c) => !hk.has(keyOf(c))).map((c) => ({ day: c.day, seg: c.seg, pick: c.name || c.pick, y: c.y })) },
    note: "hindsight = t70-nba-publish --check/--seed (isAbsent = not in the final box). The totals drop and prop guards were added after the newer results were seen (look-ahead in rule choice, not in data)." }; }

// ======================================================================= honest graded hit rates
{ const led = rd(path.join(DATA, "t70-ledger.json")), P = Object.values(led.picks), g = P.filter((p) => p.status === "hit" || p.status === "miss");
  const pr = (p) => (p.player ? Array.isArray(p.prices) && p.prices.length === 2 && Math.min(...p.prices) >= ODDS_FLOOR : p.odds != null && p.odds >= ODDS_FLOOR);
  const t = (xs) => { const h = xs.filter((p) => p.status === "hit").length; return { n: xs.length, hit: h, rate: xs.length ? r3(h / xs.length) : null, wilson95: wilson(h, xs.length) }; };
  const pub = g.filter((p) => p.src === "published"), seed = g.filter((p) => p.src === "walk-forward test");
  // mainline log: every graded main-line pick the site logged before tip (ML, spread, total, props) — honest by construction
  const CL = rd(path.join(DATA, "odds.json")).closing || {}, M = [];
  for (const lg of LOG.games) { const day = lg.date.slice(0, 10), st = (s) => (s === "hit" ? 1 : s === "miss" ? 0 : null);
    if (lg.ml && st(lg.ml.status) != null) M.push({ day, mk: "ml", y: st(lg.ml.status), odds: decOf(lg.ml.odds ?? null) });
    if (lg.spread && st(lg.spread.status) != null) M.push({ day, mk: "spread", y: st(lg.spread.status), odds: oddsFor({ mk: "spread", game: String(lg.game), pick: String(lg.spread.pick), home: String(lg.home), line: lg.spread.line }, lg, CL) });
    if (lg.total && st(lg.total.status) != null) M.push({ day, mk: "total", y: st(lg.total.status), odds: oddsFor({ mk: "total", game: String(lg.game), side: lg.total.side, line: lg.total.line }, lg, CL) });
    for (const q of lg.props || []) if (st(q.status) != null) M.push({ day, mk: "prop", y: st(q.status), odds: null }); }
  const pM = (x) => x.odds != null && x.odds >= ODDS_FLOOR, hr = (xs) => ({ ...rate(xs), dayBoot95: bootRate(xs) });
  const A = OUT.d9_t70Regrade.honestStoredRules;
  OUT.honestHitRates = { topPicks: { walkForwardHonestT30: { all: { n: A.n, hit: A.hit, rate: A.rate, wilson95: A.wilson95 }, priced155: A.priced155 },
      ledgerAsStored: { seedHindsight: t(seed), seedPriced155: t(seed.filter(pr)), publishedGraded: t(pub), publishedPriced155: t(pub.filter(pr)), publishedPending: P.filter((p) => p.src === "published" && p.status === "pending").length },
      pricedPicksTowards20: { honestWalkForward: A.priced155.n, publishedGraded: pub.filter(pr).length, reached20: A.priced155.n + pub.filter(pr).length >= 20 } },
    mainlineLogAll: { all: hr(M), priced155: hr(M.filter(pM)), byMarket: Object.fromEntries(["ml", "spread", "total", "prop"].map((m) => [m, { all: rate(M.filter((x) => x.mk === m)), priced155: rate(M.filter((x) => x.mk === m && pM(x))) }])),
      older: rate(M.filter((x) => isOld(x.day))), newer: rate(M.filter((x) => !isOld(x.day))), note: "every graded main-line pick in the published mainline log (logged pre-tip); props have no stored price so never count as priced" } }; }

// ======================================================================= final config + headline
const D1 = OUT.d1_mlCalibration;
OUT.finalConfig = {
  absenceSource: { source: "official NBA injury report, latest at or before tip-30min", flag: ["Out", "Doubtful"], parser: "scripts/nba_injuries.py", never: ["box.inj", "did-not-play / not-in-box as pre-tip knowledge"] },
  mlCalibration: D1.final === "none" ? { method: "none" } : D1.final === "platt" ? { method: "platt", coefFittedOnProductionChanceBefore2026_12_01: D1.plattCoefU2older, form: "p' = sig(a + b*logit(p))" } : { method: "logitShrink", s: SHR, form: "p' = sig(s*logit(p))", applyTo: ["model ML chance", "t70 publish calibrated ML chance"] },
  teammateOutBoost: { pts: BW.pts, reb: BW.reb, ast: BW.ast, minutes: BW.minutes, form: "mean x (1 + B x teamMiss), teamMiss from T-30 Out/Doubtful only (shipped 0.5 for all)" },
  pointsDispersionMultiplier: OUT.d3_pointsDispersion.final, reboundAssistDispersionMultiplier: 1,
  comboPricing: { method: OUT.d4_comboPricing.final, correlation: "walk-forward standardised residual correlation of pts/reb/ast (decide-nba rhoLastDay)", rhoLastDay: OUT.d4_comboPricing.rhoLastDay, sims: OUT.d4_comboPricing.final === "simCop" ? NSIM : null },
  propFilters: { reboundOver: OUT.d5_reboundAssistFilters.finalReb, assistOver: OUT.d5_reboundAssistFilters.finalAst },
  liveAssistsAfterQ3: OUT.d6_liveAssistsAfterQ3.final.startsWith("tested") ? { sM: 1.2, cap: 0.92, pointsAfterQ3Unchanged: { sM: 1.3, cap: 0.95 } } : { sM: 1.3, cap: 0.95 },
  pregameQuarterFactors: OUT.d7_pregameQuarterSplit.finalQF,
  mlSkipRule: OUT.d8_mlSkip.final,
  t70: { rules: "data/t70-nba-portfolio.json as stored; absences from the T-30 report only", honestWalkForward: `${OUT.d9_t70Regrade.honestStoredRules.hit}/${OUT.d9_t70Regrade.honestStoredRules.n}` },
  note: "Settled by scripts/decide-nba.mjs (data/decide-nba.json). Prices never inputs. Statistical analysis only, not betting advice." };
{ const A = OUT.d9_t70Regrade.honestStoredRules, H = OUT.d9_t70Regrade.hindsightReproduction, M = OUT.honestHitRates.mainlineLogAll, pc = (x) => (x == null ? "-" : `${Math.round(x * 1000) / 10}%`);
  OUT.headline = {
    topPicksBackTest: `Top picks back-test (walk-forward, ${CUT_T70} to 2026-12-14, injuries as known 30 min before tip): ${A.hit}/${A.n} (${pc(A.rate)}, 95% range ${pc(A.wilson95[0])}-${pc(A.wilson95[1])}).`,
    replaces: `Replaces the ${H.hit}/${H.n} back-test figure, which used who actually played.`,
    priced: `Priced 1.55+: ${A.priced155.hit}/${A.priced155.n} in the back-test; ${OUT.honestHitRates.topPicks.pricedPicksTowards20.reached20 ? "20+ priced picks reached." : "too few priced picks to show a rate yet (needs 20)."}`,
    allMainLines: `All logged main-line picks (published before tip): ${M.all.hit}/${M.all.n} (${pc(M.all.rate)}, 95% ${pc(M.all.wilson95[0])}-${pc(M.all.wilson95[1])}); priced 1.55+: ${M.priced155.hit}/${M.priced155.n} (${pc(M.priced155.rate)}).`,
    labels: ["Call it a back-test, never a track record.", "Statistical analysis only, not betting advice."] }; }
OUT.meta.caveats.push(
  "NEWER is 14 days (2026-12-01..12-14); mainline-log OLDER is only 7 days (11-24..11-30): log-based choices (U2, real-line scores, filters, t70) are noisy.",
  "t70 calibration and portfolio were fitted on log days < 2026-12-03 with hindsight absences; NEWER days 12-01 and 12-02 are in-sample for them.",
  "The ML logistic is trained on box labels (who played) before 2026-10-20; only its inputs at prediction time are restricted to the T-30 report.",
  "Report-to-player matching uses names seen in this season's box scores (names only, no status); a player listed but never in a box cannot be matched (irrelevant to rotation absences).",
  "Decision 6 is imported from bs2r2-nba-08 output; decision 7 is rebuilt here from data/pbp quarter scores and the frozen pre-tip totals (data/pretip.json covers part of the season).");
fs.writeFileSync(OUTF, JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ finalConfig: OUT.finalConfig, headline: OUT.headline }, null, 1));
