// bs2-nba-10-grid: "Doctor Strange" sweep. Every grid point of extra pre-game filters on top of the FINAL published rules
// (t70-nba-publish: portfolio A minus totals, props gap30 + notCold) is scored on OLDER days only (< freshFrom); the
// winner is chosen on older data by the Wilson 95% lower bound of the hit rate, then confirmed on the fresh days.
// Writes data/bs2-nba-10-grid.json. Usage: node scripts/bs2-nba-10-grid.mjs [freshFrom=2026-12-08]
import fs from "node:fs";
import path from "node:path";
import { ROOT, RULESF, rd, r3, loadGames, replay, candidatesFor, calP, FILTERS } from "./t70-nba-lib.mjs";

const FRESH = process.argv[2] || "2026-12-08";
const R = rd(RULESF), RULES = R.rules, CUT = R.cutDay;
const LOG = rd(path.join(ROOT, "data", "bs2-nba-10-log.json")), LG = new Map(LOG.games.map((g) => [String(g.game), g]));
const EXTRA = rd(path.join(ROOT, "data", "bs2-nba-10-box.json"));
const have = new Set(); const games = [...loadGames(), ...EXTRA.filter((g) => g.completed && [2, 3, 5].includes(g.stype))]
  .filter((g) => (have.has(String(g.id)) ? false : have.add(String(g.id)))).sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
const PORT = { ...RULES.portfolioA, total: { exclude: true } };
const guards = (c) => c.mk === "total" ? false : c.mk === "spread" ? Math.abs(c.gap) >= 3 : c.mk === "prop" ? FILTERS.gap30(c) && FILTERS.notCold(c) : true;
const pass = (c) => { const o = PORT[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, { calib: RULES.calib }); return c.calP != null && c.calP >= o.threshold && FILTERS[o.filter](c) && guards(c); };

const C = [];
replay(games, (g, ctx) => {
  const lg = LG.get(String(g.id)); if (!lg) return;
  const played = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id))), H = String(g.home), A = String(g.away), isAbs = (id) => !played.has(id);
  const tf = ctx.team(H, A, lg.date.slice(0, 10), g.season, isAbs), mH = [1, tf.mNet, tf.eloD, tf.avD].reduce((s, x, j) => s + x * RULES.model.marB[j], 0);
  for (const c of candidatesFor(lg, ctx, isAbs, RULES.model, g.season)) {
    if (c.y == null || !pass(c)) continue;
    if (c.mk === "prop") { const pf = ctx.player(c.pid, c.fam, c.line, c.side, c.team === H ? tf.missH : tf.missA, c.day, g.season);
      c.hit10 = pf?.hit10 ?? 0; c.nSeason = pf?.nSeason ?? 0; c.expTeamMargin = c.team === H ? mH : -mH; c.teamMiss = c.team === H ? tf.missH : tf.missA; }
    else { const home = c.pick === H; c.expPickMargin = home ? mH : -mH; c.oppOutN = (home ? tf.outA : tf.outH).length; c.ownOutN = (home ? tf.outH : tf.outA).length; }
    C.push(c);
  }
});
const old = C.filter((c) => c.day < FRESH), fresh = C.filter((c) => c.day >= FRESH), oos = C.filter((c) => c.day >= CUT && c.day < FRESH);
const wilson = (h, n) => { if (!n) return [0, 1]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((m - s) / d), r3((m + s) / d)]; };
const rate = (xs) => { const h = xs.filter((c) => c.y).length; return { n: xs.length, hit: h, rate: xs.length ? r3(h / xs.length) : null, ci95: wilson(h, xs.length) }; };
const days = (xs) => new Set(xs.map((c) => c.day)).size;

// ---------- grids (each value = keep-condition; "none" = no extra filter)
const ML_GRID = [];
for (const thr of [0.55, 0.575, 0.6, 0.625, 0.65, 0.675, 0.7, 0.725, 0.75]) for (const ownAbsMax of [null, 2, 0, -2]) for (const oppOutMax of [null, 1, 2, 3]) for (const expMax of [null, 8, 10, 12])
  ML_GRID.push({ thr, ownAbsMax, oppOutMax, expMax, f: (c) => c.calP >= thr && (ownAbsMax == null || c.ownAbs <= ownAbsMax) && (oppOutMax == null || c.oppOutN <= oppOutMax) && (expMax == null || c.expPickMargin <= expMax) });
const PR_GRID = [];
for (const sd of [null, 3, 4, 5, 6]) for (const noB2B of [false, true]) for (const ag of [0, 1, 2, 3]) for (const gap of [0.3, 0.25, 0.2]) for (const h10 of [0, 0.4, 0.5, 0.6]) for (const nS of [0, 5, 8, 10]) for (const blow of [null, 8, 10, 12])
  PR_GRID.push({ minSd5Max: sd, noB2B, agreeMin: ag, gapMax: gap, hit10Min: h10, nSeasonMin: nS, blowoutMax: blow,
    f: (c) => (sd == null || (c.minSd5 != null && c.minSd5 <= sd)) && !(noB2B && c.b2b) && c.agree >= ag && Math.abs(c.gapRel) < gap && c.hit10 >= h10 && c.nSeason >= nS && (blow == null || Math.abs(c.expTeamMargin) < blow) });

const score = (grid, pool, minN) => grid.map((v) => { const o = pool.filter(v.f); const r = rate(o); return { v, older: r, lb: r.n >= minN ? r.ci95[0] : -1 }; })
  .sort((a, b) => b.lb - a.lb || b.older.n - a.older.n);
const show = (s, freshPool, oosPool) => { const { f, ...params } = s.v; return { params, older: s.older, oldOOS: rate(oosPool.filter(f)), fresh: rate(freshPool.filter(f)) }; };
const isML = (c) => c.mk === "ml", isPr = (c) => c.mk === "prop";
const mlOld = old.filter(isML), prOld = old.filter(isPr);
const MIN_N = (pool) => Math.ceil(0.5 * pool.length); // keep at least half the older volume, so a 3/3 corner cannot win
const mlS = score(ML_GRID, mlOld, MIN_N(mlOld)), prS = score(PR_GRID, prOld, MIN_N(prOld));
const baseML = ML_GRID.find((v) => v.thr === 0.55 && v.ownAbsMax == null && v.oppOutMax == null && v.expMax == null), basePR = PR_GRID.find((v) => v.minSd5Max == null && !v.noB2B && v.agreeMin === 0 && v.gapMax === 0.3 && v.hit10Min === 0 && v.nSeasonMin === 0 && v.blowoutMax == null);
// combined: top 20 of each, best combined LB on older (min n = half of older volume)
const comb = []; for (const a of mlS.slice(0, 20)) for (const b of prS.slice(0, 20)) { const f = (c) => (isML(c) ? a.v.f(c) : isPr(c) ? b.v.f(c) : true); const r = rate(old.filter(f)); comb.push({ a, b, f, older: r, lb: r.n >= MIN_N(old) ? r.ci95[0] : -1 }); }
comb.sort((x, y) => y.lb - x.lb || y.older.n - x.older.n);
const cshow = (k) => ({ ml: show(k.a, fresh.filter(isML), oos.filter(isML)).params, props: show(k.b, fresh.filter(isPr), oos.filter(isPr)).params, older: k.older, olderPicksPerDay: r3(old.filter(k.f).length / days(old)), oldOOS: rate(oos.filter(k.f)), fresh: rate(fresh.filter(k.f)), freshPicksPerDay: r3(fresh.filter(k.f).length / days(fresh)) });

const res = { made: new Date().toISOString(), cmd: "node scripts/bs2-nba-10-grid.mjs " + FRESH, freshFrom: FRESH, objective: "Wilson 95% lower bound of hit rate on OLDER days only, with at least half the older volume kept",
  gridSizes: { ml: ML_GRID.length, props: PR_GRID.length, combinedTop20x20: comb.length },
  baseline: { older: rate(old), oldOOS: rate(oos), fresh: rate(fresh), olderPicksPerDay: r3(old.length / days(old)), freshPicksPerDay: r3(fresh.length / days(fresh)),
    ml: show({ v: baseML, older: rate(mlOld.filter(baseML.f)) }, fresh.filter(isML), oos.filter(isML)), props: show({ v: basePR, older: rate(prOld.filter(basePR.f)) }, fresh.filter(isPr), oos.filter(isPr)) },
  mlTop4: mlS.slice(0, 4).map((s) => show(s, fresh.filter(isML), oos.filter(isML))),
  propsTop4: prS.slice(0, 4).map((s) => show(s, fresh.filter(isPr), oos.filter(isPr))),
  combinedTop4: comb.slice(0, 4).map(cshow),
  overfitCheck: { note: "share of grid points whose older LB beats baseline, and their median fresh rate", ml: (() => { const b = rate(mlOld).ci95[0], w = mlS.filter((s) => s.lb > b); const fr = w.map((s) => rate(fresh.filter(isML).filter(s.v.f)).rate).filter((x) => x != null).sort(); return { better: w.length, of: mlS.length, medianFreshRate: fr[Math.floor(fr.length / 2)] ?? null, baselineFresh: rate(fresh.filter(isML)).rate }; })(),
    props: (() => { const b = rate(prOld).ci95[0], w = prS.filter((s) => s.lb > b); const fr = w.map((s) => rate(fresh.filter(isPr).filter(s.v.f)).rate).filter((x) => x != null).sort(); return { better: w.length, of: prS.length, medianFreshRate: fr[Math.floor(fr.length / 2)] ?? null, baselineFresh: rate(fresh.filter(isPr)).rate }; })() },
};
fs.writeFileSync(path.join(ROOT, "data", "bs2-nba-10-grid.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
