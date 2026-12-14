// bs2-nba-10-reverse: fresh reverse-check of the FINAL published rules (t70-nba-publish.mjs: portfolio A minus totals,
// spreads excluded / only |gap|>=3, props gap30 + notCold) on the newest graded days, miss-by-miss root causes, and
// candidate fixes re-tested on older days. Read-only on repo data; writes data/bs2-nba-10-reverse.json only.
// Inputs: data/bs2-nba-10-log.json (live log, from bs2-nba-10-fetch), data/games + data/bs2-nba-10-box.json (two 12-09 games).
// Absence = player did not play in the box score (same hindsight convention as t70-nba-publish --check).
// Usage: node scripts/bs2-nba-10-reverse.mjs [freshFrom=2026-12-08]
import fs from "node:fs";
import path from "node:path";
import { ROOT, RULESF, rd, r3, loadGames, replay, candidatesFor, calP, FILTERS } from "./t70-nba-lib.mjs";

const FRESH = process.argv[2] || "2026-12-08";
const R = rd(RULESF), RULES = R.rules, CUT = R.cutDay; // t70 fit: days < CUT in-sample; CUT..FRESH-1 = t70 out-of-sample
const LOG = rd(path.join(ROOT, "data", "bs2-nba-10-log.json")), LG = new Map(LOG.games.map((g) => [String(g.game), g]));
const EXTRA = rd(path.join(ROOT, "data", "bs2-nba-10-box.json"));
const have = new Set(); const games = [...loadGames(), ...EXTRA.filter((g) => g.completed && [2, 3, 5].includes(g.stype))]
  .filter((g) => (have.has(String(g.id)) ? false : have.add(String(g.id)))).sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));

// ---------- final rules, exactly as scripts/t70-nba-publish.mjs
const PORT = { ...RULES.portfolioA, total: { exclude: true } };
const guards = (c) => c.mk === "total" ? false : c.mk === "spread" ? Math.abs(c.gap) >= 3 : c.mk === "prop" ? FILTERS.gap30(c) && FILTERS.notCold(c) : true;
const pass = (c, port = PORT) => { const o = port[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, { calib: RULES.calib }); return c.calP != null && c.calP >= o.threshold && FILTERS[o.filter](c) && guards(c); };
// variant reading of "spreads only at gap >= 3": spreads published (threshold 0) whenever |gap| >= 3
const PORT_SPR = { ...PORT, spread: { threshold: 0, filter: "none" } };

// ---------- candidates with box-score facts
const C = [];
replay(games, (g, ctx) => {
  const lg = LG.get(String(g.id)); if (!lg) return;
  const played = new Map(g.players.filter((p) => p.min && !p.dnp).map((p) => [String(p.id), p])), H = String(g.home), A = String(g.away);
  const isAbs = (id) => !played.has(id);
  const tf = ctx.team(H, A, lg.date.slice(0, 10), g.season, isAbs);
  const mH = [1, tf.mNet, tf.eloD, tf.avD].reduce((s, x, j) => s + x * RULES.model.marB[j], 0);
  const margin = g.hs - g.as;
  for (const c of candidatesFor(lg, ctx, isAbs, RULES.model, g.season)) {
    if (c.y == null) continue;
    c.margin = margin; c.absMargin = Math.abs(margin); c.mH = mH; c.outH = tf.outH; c.outA = tf.outA;
    if (c.mk === "prop") {
      const pf = ctx.player(c.pid, c.fam, c.line, c.side, c.team === H ? tf.missH : tf.missA, c.day, g.season), bx = played.get(c.pid);
      c.ewMin = pf?.ewMin ?? null; c.refMean = pf?.refMean ?? null; c.avg10 = pf?.avg10 ?? null; c.hit10 = pf?.hit10 ?? null; c.nSeason = pf?.nSeason ?? 0;
      c.min = bx?.min ?? 0; c.dnp = !bx; c.teamMiss = c.team === H ? tf.missH : tf.missA;
      c.teamMargin = c.team === H ? margin : -margin; c.expTeamMargin = c.team === H ? mH : -mH;
      c.ownOut = (c.team === H ? tf.outH : tf.outA) || []; c.oppOut = (c.team === H ? tf.outA : tf.outH) || [];
      c.ratePerMin = c.refMean != null && c.ewMin ? c.refMean / c.ewMin : null; c.actualRate = bx && bx.min ? (bx[c.fam] || 0) / bx.min : null;
    } else {
      const home = c.pick === H; c.pickMargin = home ? margin : -margin; c.expPickMargin = home ? mH : -mH;
      c.ownOut = (home ? tf.outH : tf.outA) || []; c.oppOut = (home ? tf.outA : tf.outH) || [];
    }
    C.push(c);
  }
});

const isFresh = (c) => c.day >= FRESH, isOld = (c) => c.day < FRESH, isOldOOS = (c) => c.day >= CUT && c.day < FRESH, isInS = (c) => c.day < CUT;
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((m - s) / d), r3((m + s) / d)]; };
const rate = (xs) => { const h = xs.filter((c) => c.y).length; return { n: xs.length, hit: h, rate: xs.length ? r3(h / xs.length) : null, ci95: wilson(h, xs.length) }; };
const bySeg = (xs) => Object.fromEntries([...new Set(xs.map((c) => c.seg))].sort().map((s) => [s, rate(xs.filter((c) => c.seg === s))]));

const pub = C.filter((c) => pass(c)), pubSpr = C.filter((c) => pass(c, PORT_SPR));
const fresh = pub.filter(isFresh);

// ---------- root-cause taxonomy (first matching cause wins; order = most mechanical first)
function cause(c) {
  if (c.mk === "prop") {
    const over = c.side === "over", short = c.ewMin ? c.min / c.ewMin : null;
    const blow = c.absMargin >= 18;
    if (c.dnp) return "absence_playerDNP";
    if (over && short != null && short < 0.8 && blow) return "blowout_minutesCut";
    if (over && short != null && short < 0.8) return "minutes_short";
    if (!over && short != null && short > 1.2) return "minutes_long";
    const miss = over ? c.line - c.actual : c.actual - c.line; // >0 by how much the pick lost
    const scale = c.fam === "pts" ? Math.max(2, 0.15 * c.line) : 1;
    if (miss <= scale) return "variance_nearMiss";
    if (c.refMean != null && (over ? c.refMean < c.line : c.refMean > c.line)) return "lineGap_ownModelDisagreed";
    return "modelBias_rateShortfall";
  }
  if (c.mk === "ml" || c.mk === "spread") {
    const m = c.mk === "ml" ? c.pickMargin : c.pickMargin + c.line;
    if (c.ownOut.length > c.oppOut.length) return "absence_ownTeamShort";
    if (m >= -5) return "variance_closeGame";
    if (c.mk === "spread" && Math.abs(c.gap) < 3) return "lineGap_small";
    return "modelBias_beatenBy" + (m <= -15 ? "15plus" : "6to15");
  }
  return "other";
}
const row = (c) => ({ day: c.day, game: c.game, seg: c.seg, pick: c.mk === "prop" ? c.name : c.pick, side: c.side ?? null, line: c.line ?? null, calP: r3(c.calP), agree: c.agree + "/" + c.agreeMax,
  actual: c.actual ?? null, y: c.y, cause: c.y ? null : cause(c),
  ...(c.mk === "prop" ? { min: c.min, ewMin: r3(c.ewMin), minRatio: c.ewMin ? r3(c.min / c.ewMin) : null, refMean: r3(c.refMean), avg10: r3(c.avg10), gapRel: r3(c.gapRel), trend: r3(c.trend), minSd5: r3(c.minSd5), b2b: c.b2b, nSeason: c.nSeason, teamMargin: c.teamMargin, expTeamMargin: r3(c.expTeamMargin), ownOut: c.ownOut, oppOut: c.oppOut }
    : { pickMargin: c.pickMargin, expPickMargin: r3(c.expPickMargin), gap: r3(c.gap), ownOut: c.ownOut, oppOut: c.oppOut }) });
const misses = fresh.filter((c) => !c.y).map(row);
const tax = {}; for (const m of misses) tax[m.cause] = (tax[m.cause] || 0) + 1;
const taxBySeg = {}; for (const m of misses) { (taxBySeg[m.seg] ||= {}); taxBySeg[m.seg][m.cause] = (taxBySeg[m.seg][m.cause] || 0) + 1; }
// same taxonomy on older published picks, to see whether a cause is new or chronic
const oldMissTax = {}; for (const c of pub.filter(isOld).filter((c) => !c.y)) { const k = cause(c); oldMissTax[k] = (oldMissTax[k] || 0) + 1; }

// projection bias by segment on fresh vs older published props: mean(actual - refMean), mean(min - ewMin)
const bias = (xs) => { const p = xs.filter((c) => c.mk === "prop" && c.refMean != null && !c.dnp); if (!p.length) return null; const mean = (f) => r3(p.reduce((s, c) => s + f(c), 0) / p.length);
  return { n: p.length, statMinusProj: mean((c) => c.actual - c.refMean), statMinusLine: mean((c) => c.actual - c.line), minMinusEw: mean((c) => c.min - c.ewMin) }; };
const biasBySeg = (xs) => Object.fromEntries([...new Set(xs.filter((c) => c.mk === "prop").map((c) => c.seg))].sort().map((s) => [s, bias(xs.filter((c) => c.seg === s))]));

// ---------- candidate fixes: all pre-game information only (no box-score facts of the graded game)
const FIX = {
  F1_overs_stableMin4: (c) => !(c.mk === "prop" && c.side === "over" && !(c.minSd5 != null && c.minSd5 <= 4)),
  F2_overs_notB2B: (c) => !(c.mk === "prop" && c.side === "over" && c.b2b),
  F3_props_agree2: (c) => !(c.mk === "prop" && c.agree < 2),
  F4_props_agree3: (c) => !(c.mk === "prop" && c.agree < 3),
  F5_overs_notBlowoutRisk10: (c) => !(c.mk === "prop" && c.side === "over" && Math.abs(c.mH) >= 10),
  F6_props_season8g: (c) => !(c.mk === "prop" && c.nSeason < 8),
  F7_props_hit10_ge6: (c) => !(c.mk === "prop" && !(c.hit10 >= 0.6)),
  F8_props_gap20: (c) => !(c.mk === "prop" && !(Math.abs(c.gapRel) < 0.2)),
  F9_ml_cal60: (c) => !(c.mk === "ml" && c.calP < 0.6),
  F10_ml_agreeAll: (c) => !(c.mk === "ml" && c.agree < c.agreeMax),
  F11_overs_notTeamBoosted: (c) => !(c.mk === "prop" && c.side === "over" && c.teamMiss > 0),
  F12_props_refAgrees: (c) => !(c.mk === "prop" && c.refMean != null && (c.side === "over" ? c.refMean < c.line : c.refMean > c.line)),
};
const evalFix = (f) => { const out = {}; for (const [nm, sel] of [["inSample_lt" + CUT, isInS], ["oos_" + CUT + "_to_" + FRESH, isOldOOS], ["allOlder_lt" + FRESH, isOld], ["fresh_ge" + FRESH, isFresh]]) {
    const base = pub.filter(sel), kept = base.filter(f), drop = base.filter((c) => !f(c));
    out[nm] = { kept: rate(kept), dropped: { n: drop.length, hit: drop.filter((c) => c.y).length, miss: drop.filter((c) => !c.y).length } }; } return out; };
const fixes = Object.fromEntries(Object.entries(FIX).map(([k, f]) => [k, evalFix(f)]));

const res = {
  made: new Date().toISOString(), cmd: "node scripts/bs2-nba-10-reverse.mjs " + FRESH,
  inputs: { logUpdated: LOG.updated, logGames: LOG.games.length, extraBoxes: EXTRA.map((g) => g.id), freshFrom: FRESH, t70CutDay: CUT, t70Made: R.made, gradedCandidates: C.length,
    freshDays: [...new Set(C.filter(isFresh).map((c) => c.day))].sort(), freshGames: new Set(C.filter(isFresh).map((c) => c.game)).size },
  rulesNote: "PORT = rules.portfolioA with total excluded; spread stays excluded in portfolioA so the |gap|>=3 spread guard never fires; props add gap30+notCold. Variant 'withSpreadGap3' publishes spreads at |gap|>=3 with no threshold.",
  freshHit: rate(fresh), freshBySeg: bySeg(fresh),
  olderHit: { inSample: rate(pub.filter(isInS)), oos: rate(pub.filter(isOldOOS)), allOlder: rate(pub.filter(isOld)) },
  variantWithSpreadGap3: { fresh: rate(pubSpr.filter(isFresh)), allOlder: rate(pubSpr.filter(isOld)), spreadsOnlyFresh: rate(pubSpr.filter((c) => isFresh(c) && c.mk === "spread")), spreadsOnlyOlder: rate(pubSpr.filter((c) => isOld(c) && c.mk === "spread")) },
  allCandidatesFresh: rate(C.filter(isFresh)),
  missTaxonomyFresh: tax, missTaxonomyFreshBySeg: taxBySeg, missTaxonomyOlder: oldMissTax,
  propBiasFresh: biasBySeg(fresh), propBiasOlder: biasBySeg(pub.filter(isOld)),
  fixes,
  freshPicks: fresh.map(row),
  freshMisses: misses,
};
fs.writeFileSync(path.join(ROOT, "data", "bs2-nba-10-reverse.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify({ inputs: res.inputs, freshHit: res.freshHit, freshBySeg: res.freshBySeg, olderHit: res.olderHit, variantWithSpreadGap3: res.variantWithSpreadGap3, missTaxonomyFresh: tax, missTaxonomyFreshBySeg: taxBySeg, missTaxonomyOlder: oldMissTax, propBiasFresh: res.propBiasFresh, propBiasOlder: res.propBiasOlder }, null, 1));
