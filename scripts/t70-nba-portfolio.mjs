// t70-nba-portfolio: calibrate every market on the OLDER 60% of graded real-line picks, choose a pick portfolio (markets,
// calibrated-p thresholds, formula-agreement filters) on the older 60% only, then judge it on the NEWER 40%.
// Two portfolios: A = all graded markets; B = owner rule, only picks with a stored main-line price >= 1.55 decimal.
// Lines/odds are never model inputs. Writes data/t70-nba-portfolio.json (results + rules the daily script applies).
// Usage: node scripts/t70-nba-portfolio.mjs
import fs from "node:fs";
import path from "node:path";
import { ROOT, LOGF, RULESF, rd, r3, sig, loadGames, replay, fitLogit, fitOLS, candidatesFor, calX, PRIOR, filtersFor, FILTERS, THRESH, oddsFor, ODDS_FLOOR } from "./t70-nba-lib.mjs";

const LOG = rd(LOGF), CLOSING = rd(path.join(ROOT, "data", "odds.json")).closing || {};
const LG = new Map(LOG.games.map((g) => [String(g.game), g]));
const gdays = LOG.games.map((g) => g.date.slice(0, 10)).sort(), CUT = gdays[Math.floor(gdays.length * 0.6)];
const games = loadGames();

// ---- pass 1: history rows for the game-level formulas (all box scores before CUT; nothing from the newer half)
const hist = [];
replay(games, (g, ctx) => { const day = g.date.slice(0, 10); if (day >= CUT || ![2, 3].includes(g.stype)) return;
  const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  const tf = ctx.team(String(g.home), String(g.away), day, g.season, (id) => !play.has(id)); if (tf.nH < 3 || tf.nA < 3) return;
  hist.push({ x: [1, tf.mNet, tf.eloD, tf.avD], y: g.hs > g.as ? 1 : 0, m: g.hs - g.as }); });
const mlB = fitLogit(hist.map((h) => h.x), hist.map((h) => h.y), 0), marB = fitOLS(hist.map((h) => h.x), hist.map((h) => h.m));
const model = { mlB, marB };

// ---- pass 2: candidates for every graded log game (state frozen just before each game; absence = regulars not in tonight's box = lineup known at tip)
const C = [];
replay(games, (g, ctx) => { const lg = LG.get(String(g.id)); if (!lg) return; const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  for (const c of candidatesFor(lg, ctx, (id) => !play.has(id), model, g.season)) { if (c.y == null) continue; c.half = c.day < CUT ? "older" : "newer"; c.odds = oddsFor(c, lg, CLOSING); C.push(c); } });
const older = C.filter((c) => c.half === "older"), newer = C.filter((c) => c.half === "newer");
const days = (h) => new Set(LOG.games.filter((g) => (g.date.slice(0, 10) < CUT) === (h === "older")).map((g) => g.date.slice(0, 10))).size;
const DAYS = { older: days("older"), newer: days("newer") };

// ---- calibration (Platt / logistic on our formula outputs), fitted on older only
const SEGS = [...new Set(C.map((c) => c.seg))].sort(), calib = {};
for (const s of SEGS) { const xs = older.filter((c) => c.seg === s); if (xs.length < 10) continue; calib[s] = fitLogit(xs.map(calX), xs.map((c) => c.y), 2, PRIOR(s)); }
const cp = (c) => (calib[c.seg] ? sig(calX(c).reduce((a, v, j) => a + v * calib[c.seg][j], 0)) : null);
for (const c of C) c.calP = cp(c);

// ---- helpers
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(m - w), r3(m + w)]; };
const roi = (xs) => { const q = xs.filter((c) => c.odds != null); return q.length ? r3(q.reduce((a, c) => a + (c.y ? c.odds - 1 : -1), 0) / q.length) : null; };
const stat = (xs, half) => { const n = xs.length, h = xs.reduce((a, c) => a + c.y, 0); return { n, hit: h, rate: n ? r3(h / n) : null, ci95: wilson(h, n), picksPerDay: r3(n / DAYS[half]), meanCalP: n ? r3(xs.reduce((a, c) => a + c.calP, 0) / n) : null,
  withOdds: xs.filter((c) => c.odds != null).length, roiAtStoredOdds: roi(xs) }; };
const bins = (xs) => { const B = [[0, 0.55], [0.55, 0.6], [0.6, 0.65], [0.65, 0.7], [0.7, 0.75], [0.75, 1.01]], o = {};
  for (const [a, b] of B) { const q = xs.filter((c) => c.calP >= a && c.calP < b); if (q.length) o[a + "-" + Math.min(b, 1)] = { n: q.length, stated: r3(q.reduce((s, c) => s + c.calP, 0) / q.length), real: r3(q.reduce((s, c) => s + c.y, 0) / q.length) }; }
  return o; };
const opt = (seg, xs, thr, f) => xs.filter((c) => c.seg === seg && c.calP != null && c.calP >= thr && FILTERS[f](c));

// ---- portfolio search on older only: Lagrangian over per-segment options, max volume s.t. combined older rate >= target
function search(pool, target, minN = 8, only = null) {
  const segs = [...new Set(pool.map((c) => c.seg))].filter((s) => calib[s]).sort(), O = {};
  for (const s of segs) { O[s] = [{ exclude: true, n: 0, h: 0 }]; for (const f of only || filtersFor(s)) for (const t of THRESH) { const q = opt(s, pool, t, f); if (q.length >= minN) O[s].push({ filter: f, threshold: t, n: q.length, h: q.reduce((a, c) => a + c.y, 0) }); } }
  let best = null;
  for (let li = 0; li <= 400; li++) { const lam = li === 400 ? 1e6 : li * 0.25; let n = 0, h = 0; const pick = {};
    for (const s of segs) { let b = O[s][0], bv = 0; for (const o of O[s]) { const v = o.n + lam * (o.h - target * o.n) + 1e-9 * o.h; if (v > bv + 1e-12) { bv = v; b = o; } } pick[s] = b; n += b.n; h += b.h; }
    if (n > 0 && h / n >= target && (!best || n > best.n || (n === best.n && h > best.h))) best = { n, h, pick: JSON.parse(JSON.stringify(pick)) }; }
  if (!best) return null; const portfolio = {};
  for (const s of segs) { const p = best.pick[s]; portfolio[s] = p.exclude ? { exclude: true } : { threshold: p.threshold, filter: p.filter, olderN: p.n, olderHit: p.h }; }
  return portfolio;
}
const applyP = (xs, P) => xs.filter((c) => { const o = P[c.seg]; return o && !o.exclude && c.calP != null && c.calP >= o.threshold && FILTERS[o.filter](c); });
const contrib = (xs) => { const o = {}; for (const c of xs) (o[c.seg] ||= []).push(c); return Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, { n: v.length, hit: v.reduce((a, c) => a + c.y, 0), rate: r3(v.reduce((a, c) => a + c.y, 0) / v.length), roi: roi(v) }])); };
const evalP = (P, oPool, nPool) => { const a = applyP(oPool, P), b = applyP(nPool, P); return { older: stat(a, "older"), newer: stat(b, "newer"), perMarketOlder: contrib(a), perMarketNewer: contrib(b), calibrationNewerPublished: bins(b) }; };
const TARGET = 0.72; // older-half target, 2 pts above 70% as a small overfit buffer
const curve = (oPool, nPool) => [0.55, 0.6, 0.625, 0.65, 0.675, 0.7, 0.72, 0.75, 0.775, 0.8].map((T) => { const P = search(oPool, T); if (!P) return { olderTarget: T, feasible: false };
  const a = applyP(oPool, P), b = applyP(nPool, P); return { olderTarget: T, older: { n: a.length, rate: r3(a.reduce((s, c) => s + c.y, 0) / a.length), perDay: r3(a.length / DAYS.older) },
    newer: { n: b.length, hit: b.reduce((s, c) => s + c.y, 0), rate: b.length ? r3(b.reduce((s, c) => s + c.y, 0) / b.length) : null, ci95: wilson(b.reduce((s, c) => s + c.y, 0), b.length), perDay: r3(b.length / DAYS.newer), roiAtStoredOdds: roi(b) } }; });

// ---- A: all graded markets
const PA = search(older, TARGET);
const A = { portfolio: PA, ...evalP(PA, older, newer), tradeOff: curve(older, newer) };
// ---- A variants (fewer free choices = less overfit): thresholds only; one global calibrated-p threshold
const PA0 = search(older, TARGET, 8, ["none"]);
const A0 = { portfolio: PA0, ...evalP(PA0, older, newer) };
const AG = [0.55, 0.575, 0.6, 0.625, 0.65, 0.675, 0.7].map((t) => { const a = older.filter((c) => c.calP != null && c.calP >= t), b = newer.filter((c) => c.calP != null && c.calP >= t); return { calPmin: t, older: stat(a, "older"), newer: stat(b, "newer") }; });
// formula agreement as a confidence signal (all candidates, both halves)
const agreeTab = Object.fromEntries(["ml", "spread", "prop"].map((mk) => [mk, Object.fromEntries(["older", "newer"].map((h) => { const o = {}; for (const c of C.filter((c) => c.mk === mk && c.half === h)) (o[c.agree + "/" + c.agreeMax] ||= []).push(c);
  return [h, Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, { n: v.length, hit: v.reduce((a, c) => a + c.y, 0), rate: r3(v.reduce((a, c) => a + c.y, 0) / v.length) }]))]; }))]));
// ---- B: owner odds floor (stored main-line price >= 1.55 decimal); picks with no stored price cannot be counted
const okOdds = (c) => c.odds != null && c.odds >= ODDS_FLOOR;
const oB = older.filter(okOdds), nB = newer.filter(okOdds);
const PB = search(oB, TARGET, 5);
const B = { portfolio: PB, ...(PB ? evalP(PB, oB, nB) : { infeasible: "no option set reaches the target on the older half" }), tradeOff: curve(oB, nB),
  unfilteredAtFloor: { older: stat(oB, "older"), newer: stat(nB, "newer"), perMarketNewer: contrib(nB), perMarketOlder: contrib(oB) },
  mlAtFloorByCalP: Object.fromEntries([0, 0.55, 0.6, 0.65].map((t) => { const a = oB.filter((c) => c.mk === "ml" && c.calP >= t), b = nB.filter((c) => c.mk === "ml" && c.calP >= t); return ["calP>=" + t, { older: stat(a, "older"), newer: stat(b, "newer") }]; })) };
const cnt = (pred) => ({ total: C.filter(pred).length, withOdds: C.filter((c) => pred(c) && c.odds != null).length, atFloor: C.filter((c) => pred(c) && okOdds(c)).length });
const oddsCoverage = { ml: cnt((c) => c.mk === "ml"), spread: cnt((c) => c.mk === "spread"), total: cnt((c) => c.mk === "total"), props: cnt((c) => c.mk === "prop"), all: cnt(() => true),
  note: "ML price from the mainline log; spread/total price from data/odds.json closing only when its line equals the graded line; no prop prices are stored anywhere, so props cannot count under the 1.55 rule." };

const pubList = (xs, P) => applyP(xs, P).map((c) => ({ day: c.day, game: c.game, seg: c.seg, pick: c.pick ?? c.name, side: c.side, line: c.line, calP: r3(c.calP), odds: r3(c.odds), y: c.y, agree: c.agree + "/" + c.agreeMax, sample: c.sample }));
const out = {
  made: new Date().toISOString(), cutDay: CUT, days: DAYS, inputs: { logUpdated: LOG.updated, gradedCandidates: C.length, older: older.length, newer: newer.length, historyRowsForGameModels: hist.length },
  gameModels: { mlLogit_intercept_mNet_eloD_avD: mlB.map(r3), marginOLS_intercept_mNet_eloD_avD: marB.map(r3) },
  calibration: { coefficients: Object.fromEntries(Object.entries(calib).map(([k, v]) => [k, v.map((x) => r3(x))])), olderInSample: bins(older), newerAllCandidates: bins(newer),
    newerBySegment: Object.fromEntries(SEGS.map((s) => { const q = newer.filter((c) => c.seg === s && c.calP != null); return [s, { n: q.length, stated: q.length ? r3(q.reduce((a, c) => a + c.calP, 0) / q.length) : null, real: q.length ? r3(q.reduce((a, c) => a + c.y, 0) / q.length) : null }]; })),
    newerRawProductionP: (() => { const q = newer.filter((c) => c.prodP != null); return { n: q.length, stated: r3(q.reduce((a, c) => a + c.prodP, 0) / q.length), real: r3(q.reduce((a, c) => a + c.y, 0) / q.length) }; })() },
  baselines: { allOlder: stat(older, "older"), allNewer: stat(newer, "newer"), newerByMarket: contrib(newer), olderByMarket: contrib(older) },
  A_allMarkets: A, A0_thresholdsOnly: A0, A_globalThreshold: AG, agreement: agreeTab, B_oddsFloor155: B, oddsCoverage,
  publishedNewerA: pubList(newer, PA), publishedNewerB: PB ? pubList(nB, PB) : [],
  rules: { target: TARGET, oddsFloor: ODDS_FLOOR, model, calib, portfolioA: PA, portfolioB: PB, filters: Object.fromEntries(Object.keys(FILTERS).map((k) => [k, FILTERS[k].toString()])) },
};
fs.writeFileSync(RULESF, JSON.stringify(out, null, 1));
const s = (x) => JSON.stringify(x);
console.log("cut", CUT, "days", s(DAYS), "cands", C.length, "hist", hist.length);
console.log("A portfolio", s(PA)); console.log("A older", s(A.older)); console.log("A newer", s(A.newer)); console.log("A perMarketNewer", s(A.perMarketNewer));
console.log("A0 portfolio", s(PA0)); console.log("A0 older", s(A0.older)); console.log("A0 newer", s(A0.newer));
for (const r of AG) console.log("AG", r.calPmin, s({ o: [r.older.n, r.older.rate], nw: [r.newer.n, r.newer.hit, r.newer.rate, r.newer.ci95, r.newer.picksPerDay] }));
console.log("agree", s(agreeTab));
console.log("B portfolio", s(PB)); console.log("B older", s(B.older)); console.log("B newer", s(B.newer)); console.log("B unfiltered", s(B.unfilteredAtFloor));
console.log("odds", s(oddsCoverage));
