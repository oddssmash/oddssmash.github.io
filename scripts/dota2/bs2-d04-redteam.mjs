// bs2-d04 red team (brainstormer 4, round 1): team kills market + the t70 portfolio result.
// Uses scripts/dota2/bs2-d04-core.mjs (parameterised copy of t70-portfolio.mjs, logic unchanged; replica checked below).
// Sections: A replica, B same-match clustering (series-cluster bootstrap), C kills autopsy (is it a winner proxy?),
// D variant enumeration chosen on OLDER only (kills feature form x window), E split stability (cut fraction),
// F permutation null of the kills line-gap feature, G multiple-testing bookkeeping.
// Fixed seeds (mulberry32). Reads data/dota2/*.json, writes data/dota2/bs2-d04-redteam.json only. No network.
// Run: node scripts/dota2/bs2-d04-redteam.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "./bs2-d04-core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUTF = path.join(ROOT, "data", "dota2", "bs2-d04-redteam.json");
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const rate = (P) => (P.length ? r3(P.reduce((a, p) => a + p.hit, 0) / P.length) : null);
const clp = (p) => Math.min(0.999, Math.max(0.001, p));
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const t0 = Date.now(), log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

// cluster bootstrap of a hit rate: resample series clusters with replacement
function clusterBoot(P, B = 2000, seed = 4, thr = 0.7) {
  const by = new Map(); for (const p of P) { const c = by.get(p.cl) || { n: 0, h: 0 }; c.n++; c.h += p.hit; by.set(p.cl, c); }
  const C = [...by.values()], rnd = mulberry32(seed), v = [];
  for (let b = 0; b < B; b++) { let n = 0, h = 0; for (let i = 0; i < C.length; i++) { const c = C[Math.floor(rnd() * C.length)]; n += c.n; h += c.h; } v.push(h / n); }
  v.sort((a, b) => a - b);
  const sizes = C.map((c) => c.n), multi = C.filter((c) => c.n > 1);
  // within-cluster concordance: share of same-cluster pick pairs with equal outcome vs expected under independence
  let pairs = 0, same = 0; for (const c of multi) { pairs += (c.n * (c.n - 1)) / 2; same += (c.h * (c.h - 1)) / 2 + ((c.n - c.h) * (c.n - c.h - 1)) / 2; }
  const p = P.reduce((a, x) => a + x.hit, 0) / P.length, expSame = p * p + (1 - p) * (1 - p);
  // design effect: var(boot) / binomial var
  const m = v.reduce((a, x) => a + x, 0) / B, vb = v.reduce((a, x) => a + (x - m) ** 2, 0) / (B - 1), vbin = (p * (1 - p)) / P.length;
  return { picks: P.length, clusters: C.length, picksPerClusterMean: r3(P.length / C.length), clustersWith2plus: multi.length, maxPicksInCluster: Math.max(...sizes), hitRate: r3(p),
    clusterBoot95: [r3(v[Math.floor(0.025 * B)]), r3(v[Math.floor(0.975 * B)])], bootShareBelow070: r3(v.filter((x) => x < thr).length / B),
    withinClusterSameOutcome: pairs ? r3(same / pairs) : null, expectedIfIndependent: r3(expSame), designEffect: r3(vb / vbin), effectiveN: Math.round(P.length / (vb / vbin)), B, seed };
}

const OUT = { meta: { script: "scripts/dota2/bs2-d04-redteam.mjs", run: "node scripts/dota2/bs2-d04-redteam.mjs", core: "scripts/dota2/bs2-d04-core.mjs (t70-portfolio.mjs lines 21-292, parameterised)", seeds: "cluster bootstrap seed 4 (B=2000); permutation seeds 1..200", windowEnd: "2026-11-29" } };
const CACHE = new Map();
const go = (from, cutFrac = 0.6, killsForm = "both", markets) => {
  const key = `${from}|${cutFrac}|${killsForm}|${markets ? markets.join(",") : "all"}`;
  if (!CACHE.has(key)) { const R = run({ from, cutFrac, killsForm, markets, rng: mulberry32 }); const P = R.runPortfolio(1); CACHE.set(key, { R, P }); log("ran", key); }
  return CACHE.get(key);
};
const finalOf = (P) => P.final || P.naive;
const pub = (R, P, part) => { const F = finalOf(P); return R.apply(F.rules, P.ALL, part === "new" ? P.NEW : P.OLD); };

// ---------------- A + B + C for the two windows already published (Sep-14 = "71%", Aug-14 = the 3.5-month window)
OUT.windows = {};
for (const from of ["2026-09-14", "2026-08-14"]) {
  const { R, P } = go(from), F = finalOf(P), NP = pub(R, P, "new");
  const KN = P.ALL.kills.filter(P.NEW), KO = P.ALL.kills.filter(P.OLD), kPub = NP.filter((p) => p.m === "kills");
  const gameByGid = new Map(P.ALL.game.filter(P.NEW).map((p) => [p.gid, p]));
  const autopsy = (S) => {
    const won = S.filter((p) => p.alignedWon === 1), lost = S.filter((p) => p.alignedWon === 0);
    // the game-winner market's own call on the same game, oriented to the team the kills pick backs
    const paired = S.map((p) => ({ p, g: gameByGid.get(p.gid) })).filter((x) => x.g);
    const sameTeam = paired.filter((x) => { const radiantBacked = x.p.alignedWon === undefined ? null : null; return true; });
    return { n: S.length, hitRate: rate(S), overShare: r3(S.filter((p) => p.over).length / (S.length || 1)), backedTeamIsRatingFavourite: r3(S.filter((p) => p.alignedIsFav > 0).length / (S.length || 1)),
      backedTeamWonGame: r3(won.length / (S.length || 1)), hitRateWhenBackedTeamWon: rate(won), hitRateWhenBackedTeamLost: rate(lost), nWon: won.length, nLost: lost.length,
      meanStatedP: S.length ? r3(S.reduce((a, p) => a + p.q, 0) / S.length) : null };
  };
  // base over-rate drift of team-kills (all candidate rows, both sides) by month
  const allK = R.rows.kills.filter((r) => r.t >= R.W0 && r.t < R.W1), byMonth = {};
  for (const r of allK) { const k = iso(r.t).slice(0, 7); (byMonth[k] ||= { n: 0, over: 0 }); byMonth[k].n++; byMonth[k].over += r.y; }
  // overlap of published picks: kills picks whose series also has a published game/series/handicap pick
  const clSet = new Map(); for (const p of NP) { if (!clSet.has(p.cl)) clSet.set(p.cl, new Set()); clSet.get(p.cl).add(p.m); }
  const kOverlap = kPub.filter((p) => [...clSet.get(p.cl)].some((m) => m !== "kills")).length;
  OUT.windows[from] = {
    cut: new Date(R.CUT * 1000).toISOString(), rules: R.short(F.rules), nestedChosenTarget: P.N.chosenTarget,
    older: { picks: F.older.picks, hitRate: F.older.hitRate, killsPicks: F.older.mix.kills.picks, killsHitRate: F.older.mix.kills.hitRate },
    newer: { picks: F.newer.picks, hits: F.newer.hits, hitRate: F.newer.hitRate, wilson95: F.newer.ci95, killsPicks: F.newer.mix.kills.picks, killsHitRate: F.newer.mix.kills.hitRate },
    newerClusterBoot: clusterBoot(NP), newerClusterBootKillsOnly: clusterBoot(kPub), newerClusterBootWithoutKills: clusterBoot(NP.filter((p) => p.m !== "kills")),
    killsPublishedShareOfSeriesWithAnotherPublishedPick: r3(kOverlap / (kPub.length || 1)),
    killsAutopsy: { publishedNewer: autopsy(kPub), allCandidatesNewer: autopsy(KN), allCandidatesOlder: autopsy(KO) },
    teamKillsOverRateByMonth: Object.fromEntries(Object.entries(byMonth).sort().map(([k, v]) => [k, { n: v.n, overRate: r3(v.over / v.n) }])),
  };
  log("window", from, JSON.stringify(OUT.windows[from].newer));
}

// ---------------- D: enumerate kills variants; choose on OLDER only; confirm on newer
// Older-only scores: (1) older-B log loss of the kills calibrator fitted before the inner cut (pure out-of-sample inside older),
// (2) nested-procedure older-B result of the whole portfolio at its chosen target (volume at >= 70% on older-B).
const FORMS = ["both", "gap", "rating", "none"];
OUT.variants = {};
for (const from of ["2026-09-14", "2026-08-14"]) {
  const list = [];
  for (const form of FORMS) {
    const { R, P } = form === "none" ? go(from, 0.6, "both", ["series", "game", "handicap", "maps"]) : go(from, 0.6, form);
    let killsOlderB = null;
    if (form !== "none") { R.buildAll(R.CUT2); const S = R.rows.kills.filter((r) => r.t >= R.CUT2 && r.t < R.CUT);
      const llv = S.reduce((a, r) => a - (r.y ? Math.log(clp(r.pc)) : Math.log(1 - clp(r.pc))), 0) / S.length;
      // base-rate log loss for reference (over-rate of training rows before CUT2)
      const tr = R.rows.kills.filter((r) => r.t < R.CUT2 && r.t >= R.W0 - 365 * 86400), p0 = tr.reduce((a, r) => a + r.y, 0) / tr.length;
      const ll0 = S.reduce((a, r) => a - (r.y ? Math.log(p0) : Math.log(1 - p0)), 0) / S.length;
      const calls = S.filter((r) => Math.max(r.pc, 1 - r.pc) >= 0.6), hit = calls.filter((r) => (r.pc >= 0.5) === (r.y === 1)).length;
      killsOlderB = { rows: S.length, logLoss: r4(llv), baseRateLogLoss: r4(ll0), meanStated: r3(S.reduce((a, r) => a + Math.max(r.pc, 1 - r.pc), 0) / S.length), calls060: calls.length, hit060: calls.length ? r3(hit / calls.length) : null };
      R.buildAll(R.CUT); }
    const ch = P.N.table.find((x) => x.target === P.N.chosenTarget), F = finalOf(P), NP = pub(R, P, "new"), KN = P.ALL.kills ? P.ALL.kills.filter(P.NEW) : [];
    const kStated = KN.length ? r3(KN.reduce((a, p) => a + p.q, 0) / KN.length) : null;
    list.push({ killsForm: form, older: { killsCalibratorOlderB: killsOlderB, nestedChosenTarget: P.N.chosenTarget, nestedOlderB: ch ? ch.olderB : null, finalRulesOlder: { picks: F.older.picks, hitRate: F.older.hitRate } },
      rules: R.short(F.rules), newer: { picks: F.newer.picks, hitRate: F.newer.hitRate, wilson95: F.newer.ci95, clusterBoot95: clusterBoot(NP).clusterBoot95, killsPicks: F.newer.mix.kills ? F.newer.mix.kills.picks : 0, killsHitRate: F.newer.mix.kills ? F.newer.mix.kills.hitRate : null, killsCandidatesStatedVsReal: KN.length ? { n: KN.length, stated: kStated, real: rate(KN) } : null } });
  }
  // choice rule (older only): kills form = lowest older-B kills log loss; must beat base-rate log loss, else "none"
  const withK = list.filter((x) => x.older.killsCalibratorOlderB).sort((a, b) => a.older.killsCalibratorOlderB.logLoss - b.older.killsCalibratorOlderB.logLoss);
  const bestK = withK[0], killsBeatsBase = bestK.older.killsCalibratorOlderB.logLoss < bestK.older.killsCalibratorOlderB.baseRateLogLoss;
  // portfolio choice (older only): largest older-B volume among variants whose older-B hit rate >= 0.70
  const ranked = list.filter((x) => x.older.nestedOlderB && x.older.nestedOlderB.hitRate >= 0.7).sort((a, b) => b.older.nestedOlderB.picks - a.older.nestedOlderB.picks || b.older.nestedOlderB.hitRate - a.older.nestedOlderB.hitRate);
  OUT.variants[from] = { variants: list, killsFormByOlderBLogLoss: withK.map((x) => x.killsForm), chosenKillsForm: bestK.killsForm, chosenKillsBeatsBaseRate: killsBeatsBase,
    portfolioRankByOlderBVolume: ranked.map((x) => ({ killsForm: x.killsForm, olderB: x.older.nestedOlderB, newer: { picks: x.newer.picks, hitRate: x.newer.hitRate, clusterBoot95: x.newer.clusterBoot95 } })) };
  log("variants", from, JSON.stringify(OUT.variants[from].portfolioRankByOlderBVolume));
}

// ---------------- E: split stability (cut fraction) for the t70 config and the no-kills config
OUT.splitStability = {};
for (const from of ["2026-09-14", "2026-08-14"]) for (const cf of [0.5, 0.6, 0.7]) for (const mk of ["withKills", "noKills"]) {
  const { R, P } = mk === "withKills" ? go(from, cf, "both") : go(from, cf, "both", ["series", "game", "handicap", "maps"]), F = finalOf(P), NP = pub(R, P, "new");
  OUT.splitStability[`${from}|cut${cf}|${mk}`] = { cut: iso(R.CUT), nestedChosenTarget: P.N.chosenTarget, rules: R.short(F.rules), olderHit: F.older.hitRate, newerPicks: F.newer.picks, newerHit: F.newer.hitRate, clusterBoot95: clusterBoot(NP).clusterBoot95, newerKillsPicks: F.newer.mix.kills ? F.newer.mix.kills.picks : 0, newerKillsHit: F.newer.mix.kills ? F.newer.mix.kills.hitRate : null };
}
log("split stability done");

// ---------------- F: permutation null of the kills line-gap feature (Sep-14 window, t70 kills rule fixed: p>=0.68 & agree>=2)
{
  const { R } = go("2026-09-14"), K = R.rows.kills, orig = K.map((r) => r.x.slice());
  const NEWp = (p) => p.t >= R.CUT, rule = { market: "kills", minCalibratedP: 0.68, minFamiliesAgreeing: 2 };
  const stat = () => { const { ALL } = R.buildAll(R.CUT), S = R.apply([rule], ALL, NEWp), C = ALL.kills.filter(NEWp);
    const ll = C.length ? null : null; return { n: S.length, hit: S.length ? S.reduce((a, p) => a + p.hit, 0) / S.length : null, candHit: C.reduce((a, p) => a + p.hit, 0) / C.length }; };
  const real = stat(), perms = [];
  for (let s = 1; s <= 200; s++) { const rnd = mulberry32(s), v = orig.map((x) => x[0]); for (let i = v.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [v[i], v[j]] = [v[j], v[i]]; }
    K.forEach((r, i) => { r.x = [v[i], ...orig[i].slice(1)]; }); perms.push(stat()); }
  K.forEach((r, i) => { r.x = orig[i]; }); R.buildAll(R.CUT);
  const ph = perms.filter((p) => p.hit != null).map((p) => p.hit).sort((a, b) => a - b), pc = perms.map((p) => p.candHit).sort((a, b) => a - b);
  OUT.permutationKillsGap = { window: "2026-09-14", rule: "kills p>=0.68 & families>=2 (t70 final), newer part", real: { picks: real.n, hitRate: r3(real.hit), allCandidatesHit: r3(real.candHit) },
    permuted: { perms: 200, picksMedian: perms.map((p) => p.n).sort((a, b) => a - b)[100], hitRateMedian: r3(ph[Math.floor(ph.length / 2)]), hitRate95: [r3(ph[Math.floor(ph.length * 0.025)]), r3(ph[Math.floor(ph.length * 0.975)])],
      allCandidatesHitMedian: r3(pc[100]) }, pValueHitRate: r3((1 + ph.filter((x) => x >= real.hit).length) / (1 + ph.length)), pValueCandidates: r3((1 + pc.filter((x) => x >= real.candHit).length) / (1 + pc.length)) };
  log("perm", JSON.stringify(OUT.permutationKillsGap));
}

// ---------------- G: multiple-testing bookkeeping
{
  const { R } = go("2026-09-14");
  OUT.multipleTesting = { ruleOptionsPerMarket: R.TAUS.length * 4 + 1, markets: R.MARKETS.length, combinationsPerKnapsack: (R.TAUS.length * 4 + 1) ** R.MARKETS.length, olderTargetsTried: R.TARGETS.length,
    windowsReported: ["2026-09-14 (newer 71.0%)", "2026-08-14 (newer 67.2%)"],
    note: "Newer set touched once per window, but two windows were run and the better one quoted. The Sep-14 newer set (Nov 7-29) is a subset of the Aug-14 newer set (Oct 24-29 Nov), so the two are not independent confirmations." };
}

fs.writeFileSync(OUTF, JSON.stringify(OUT, null, 1));
log("wrote", OUTF);
console.log(JSON.stringify({ windows: Object.fromEntries(Object.entries(OUT.windows).map(([k, v]) => [k, { newer: v.newer, boot: v.newerClusterBoot, bootNoKills: v.newerClusterBootWithoutKills, autopsy: v.killsAutopsy.publishedNewer }])) }, null, 1));
