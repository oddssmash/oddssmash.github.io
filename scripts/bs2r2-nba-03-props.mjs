// bs2r2-nba-03 (2026-12-14): round-2 reviewer 03, PLAYER-PROPS DISTRIBUTION lens. Tests three round-1 claims together:
//  A. BS-03 "points dispersion x2.5" vs BS-05 "teammate-out boost over-projects": grid boost B x global walk-forward mean
//     recalibration x dispersion multiplier, scored with PROPER scores (log loss / Brier), not ECE (ECE rewards shrinking to 0.5).
//  B. BS-04 rebound/assist filters on the real graded main-line log, with date-clustered bootstrap of kept-minus-dropped.
//  C. Combos: normal sum (independent) vs correlated normal vs NB simulation (independent / Gaussian copula) on REAL lines:
//     book PRA lines (public/data/sim comparison) + real-line-anchored proxies (sum of the real pts/reb/ast lines logged
//     for the same player-game; the mainline log carries no combo lines).
// Projection = t70 lib ref (EW rate x EW minutes, NB dispersion fitted walk-forward). Absences = box-score DNPs (hindsight,
// best case for the boost). Lines/prices never enter a projection; they only decide what is graded. Fixed seeds.
// Doctor Strange: variants chosen on OLDER only with the declared criterion, confirmed on NEWER; date-clustered bootstrap.
// Usage: node scripts/bs2r2-nba-03-props.mjs   -> data/bs2r2-nba-03-props.json
import fs from "node:fs";
import path from "node:path";
import { ROOT, loadGames, replay, pOver, phi } from "./t70-nba-lib.mjs";

const SEASON = 2027, SYN_CUT = "2026-12-02", MIN_PRIOR = 5, NSIM = 4000;
const LOGF = path.join(ROOT, "data", "bs2-nba-05-mainline-log.json"); // local copy of https://oddssmash.github.io/nba/data/mainline-log.json
const OUT = path.join(ROOT, "data", "bs2r2-nba-03-props.json");
const LOG = JSON.parse(fs.readFileSync(LOGF, "utf8"));
const bookDates = [...new Set(LOG.games.map((m) => m.date.slice(0, 10)))].sort(), REAL_CUT = bookDates[Math.floor(bookDates.length * 0.6)];
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const clip = (p) => Math.min(1 - 1e-4, Math.max(1e-4, p));
const ll = (p, y) => -(y ? Math.log(clip(p)) : Math.log(1 - clip(p)));
const br = (p, y) => (p - y) ** 2;
const FAMS = ["pts", "reb", "ast"], BOOSTS = [0, 0.25, 0.5], MULTS = [1, 1.25, 1.5, 2, 2.5, 3], RECAL = [0, 1];

// ---------------- 1. walk-forward rows ----------------
const games = loadGames();
const rows = []; const recal = Object.fromEntries(FAMS.map((f) => [f, Object.fromEntries(BOOSTS.map((b) => [b, { y: 0, m: 0 }]))]));
const L10 = new Map(); // pid -> last 10 {pts,reb,ast,min}
replay(games, (g, ctx) => {
  const day = g.date.slice(0, 10), played = new Set(g.players.filter((p) => p.min > 0 && !p.dnp).map((p) => String(p.id)));
  const T = ctx.team(String(g.home), String(g.away), day, g.season, (id) => !played.has(String(id)));
  const cur = g.season === SEASON && g.stype === 2, pend = [];
  for (const pl of g.players) {
    if (!pl.min || pl.dnp) continue; const id = String(pl.id), home = String(pl.t) === String(g.home), miss = home ? T.missH : T.missA;
    const base = {}; let ok = true, ewMin = null, nS = 0, seas = {};
    for (const f of FAMS) { const r = ctx.player(id, f, 0.5, "over", 0, day, g.season); if (!r) { ok = false; break; } base[f] = r.refMean; ewMin = r.ewMin; nS = r.nSeason; seas[f] = r.seasonAvg; }
    if (!ok) continue;
    const last = L10.get(id) || [];
    if (cur && nS >= MIN_PRIOR && last.length >= 5) {
      const k = {}; for (const f of FAMS) { k[f] = {}; for (const b of BOOSTS) { const c = recal[f][b]; k[f][b] = c.m > 200 ? c.y / c.m : 1; } }
      const a10 = Object.fromEntries(FAMS.map((f) => [f, avg(last.map((x) => x[f]))]));
      rows.push({ g: String(g.id), day, id, miss, ewMin, yMin: pl.min, y: { pts: pl.pts || 0, reb: pl.reb || 0, ast: pl.ast || 0 }, base, k, a10, seas,
        disp: Object.fromEntries(FAMS.map((f) => [f, ctx.disp(f)])), nS });
      pend.push(rows[rows.length - 1]);
    }
  }
  // walk-forward recalibration ratios updated AFTER this game's rows are built
  for (const r of pend) for (const f of FAMS) for (const b of BOOSTS) { const c = recal[f][b], m = r.base[f] * (1 + b * r.miss); c.y = 0.995 * c.y + r.y[f]; c.m = 0.995 * c.m + m; }
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const id = String(pl.id), L = L10.get(id) || []; if (g.season !== SEASON) { L10.set(id, []); continue; }
    L.push({ pts: pl.pts || 0, reb: pl.reb || 0, ast: pl.ast || 0, min: pl.min }); if (L.length > 10) L.shift(); L10.set(id, L); }
});
const mean = (r, f, b, rc) => r.base[f] * (1 + b * r.miss) * (rc ? r.k[f][b] : 1);
const synPeriod = (d) => (d < SYN_CUT ? "older" : "newer"), realPeriod = (d) => (d < REAL_CUT ? "older" : "newer");

// date-clustered bootstrap of a mean of per-row values (paired differences pass diffs)
function cboot(items, val, B = 2000, seed = 31) { const byD = new Map(); for (const it of items) { const v = val(it); if (v == null) continue; (byD.get(it.day) || byD.set(it.day, []).get(it.day)).push(v); }
  const D = [...byD.values()], R = rng(seed), s = []; if (!D.length) return null;
  for (let b = 0; b < B; b++) { let t = 0, n = 0; for (let i = 0; i < D.length; i++) { const d = D[Math.floor(R() * D.length)]; for (const v of d) { t += v; n++; } } s.push(t / n); }
  s.sort((a, b) => a - b); return [r4(s[Math.floor(0.025 * B)]), r4(s[Math.floor(0.975 * B)])]; }

// ---------------- minutes / mean bias by boost (re-checks BS-05 in this pipeline) ----------------
const bias = {}; for (const P of ["older", "newer"]) { bias[P] = {}; const L = rows.filter((r) => synPeriod(r.day) === P), LM = L.filter((r) => r.miss > 0);
  bias[P].n = L.length; bias[P].nMiss = LM.length;
  for (const b of BOOSTS) { bias[P]["B" + b] = { minBias_actualMinusProj_missRows: r4(avg(LM.map((r) => r.yMin - r.ewMin * (1 + b * r.miss)))) };
    for (const f of FAMS) { bias[P]["B" + b][f + "Bias_missRows"] = r4(avg(LM.map((r) => r.y[f] - mean(r, f, b, 0)))); bias[P]["B" + b][f + "Bias_all"] = r4(avg(L.map((r) => r.y[f] - mean(r, f, b, 0)))); } } }

// ---------------- A. points: boost x recal x dispersion, proper scores ----------------
const OFFS = [-3, 0, 3];
const synEvents = (r, f) => { const a = r.a10[f]; if (a == null || a < 1.5) return []; return OFFS.map((o) => Math.floor(a) + 0.5 + o).filter((L) => L > 0); };
const realProps = []; for (const m of LOG.games) for (const q of m.props || []) if (q.status === "hit" || q.status === "miss") realProps.push({ g: String(m.game), day: m.date.slice(0, 10), id: String(q.player.id), fam: q.fam, line: q.line, side: q.side, pPub: q.p, actual: q.actual, hit: q.status === "hit" ? 1 : 0 });
const rowBy = new Map(rows.map((r) => [r.g + ":" + r.id, r]));
for (const x of realProps) x.r = rowBy.get(x.g + ":" + x.id) || null;
function scoreFam(f, b, rc, mult, set, P) {
  const items = [];
  if (set === "syn") { for (const r of rows) { if (synPeriod(r.day) !== P) continue; const m = mean(r, f, b, rc), d = r.disp[f] * mult; for (const L of synEvents(r, f)) { const p = pOver(m, L, d), y = r.y[f] > L ? 1 : 0; items.push({ day: r.day, ll: ll(p, y), br: br(p, y), p, y }); } } }
  else for (const x of realProps) { if (x.fam !== f || !x.r || realPeriod(x.day) !== P) continue; const p = pOver(mean(x.r, f, b, rc), x.line, x.r.disp[f] * mult), y = x.actual > x.line ? 1 : 0; items.push({ day: x.day, ll: ll(p, y), br: br(p, y), p, y, x }); }
  return items; }
const ece = (items) => { const B = {}; for (const it of items) { const pp = Math.max(it.p, 1 - it.p), h = it.p >= 0.5 ? it.y : 1 - it.y, k = Math.min(9, Math.floor((pp - 0.5) * 20)); (B[k] ||= { n: 0, h: 0, s: 0 }); B[k].n++; B[k].h += h; B[k].s += pp; } let e = 0; for (const v of Object.values(B)) e += Math.abs(v.h - v.s); return e / items.length; };
const summ = (items) => ({ n: items.length, logloss: r4(avg(items.map((i) => i.ll))), brier: r4(avg(items.map((i) => i.br))), ece: r4(ece(items)) });
function famSweep(f) {
  const grid = []; for (const b of BOOSTS) for (const rc of RECAL) for (const mult of MULTS) grid.push({ B: b, recal: rc, mult, older: summ(scoreFam(f, b, rc, mult, "syn", "older")) });
  const byLL = [...grid].sort((a, c) => a.older.logloss - c.older.logloss), byECE = [...grid].sort((a, c) => a.older.ece - c.older.ece);
  const confirm = (v) => ({ ...v, newer: summ(scoreFam(f, v.B, v.recal, v.mult, "syn", "newer")), realOlder: summ(scoreFam(f, v.B, v.recal, v.mult, "real", "older")), realNewer: summ(scoreFam(f, v.B, v.recal, v.mult, "real", "newer")) });
  const named = { "current_B0.5_m1": { B: 0.5, recal: 0, mult: 1 }, "bs03_B0.5_m2.5": { B: 0.5, recal: 0, mult: 2.5 }, B0_m1: { B: 0, recal: 0, mult: 1 } };
  // paired, date-clustered differences of the older-chosen best vs named references (log loss; negative = better)
  const best = byLL[0], diffs = {};
  for (const [nm, v] of Object.entries(named)) { diffs["best_minus_" + nm] = {};
    for (const [set, P] of [["syn", "older"], ["syn", "newer"], ["real", "older"], ["real", "newer"]]) { const A = scoreFam(f, best.B, best.recal, best.mult, set, P), C = scoreFam(f, v.B, v.recal, v.mult, set, P);
      const it = A.map((a, i) => ({ day: a.day, d: a.ll - C[i].ll })); diffs["best_minus_" + nm][set + "_" + P] = { n: it.length, dLogloss: r4(avg(it.map((i) => i.d))), ci95: cboot(it, (i) => i.d) }; } }
  // at the best mean (B, recal) what multiplier does the older log loss prefer? and at the current mean?
  const multCurve = (B, rc) => MULTS.map((m) => { const v = grid.find((q) => q.B === B && q.recal === rc && q.mult === m); return { mult: m, olderLL: v.older.logloss, olderECE: v.older.ece }; });
  return { variants: grid.length, criterion: "lowest OLDER synthetic log loss (lines floor(avg10)+0.5 and +-3, P(over) scored)", best: confirm(best), runnersUp: byLL.slice(1, 4).map(confirm),
    eceWinner_forComparison: confirm(byECE[0]), named: Object.fromEntries(Object.entries(named).map(([k, v]) => [k, confirm({ ...v, older: summ(scoreFam(f, v.B, v.recal, v.mult, "syn", "older")) })])),
    diffs, "multCurve_currentMean_B0.5": multCurve(0.5, 0), multCurve_bestMean: multCurve(best.B, best.recal) };
}
const A = { pts: famSweep("pts"), reb: famSweep("reb"), ast: famSweep("ast") };
// does fixing the minutes boost remove the need for extra points dispersion? older log-loss curve over mult at each boost
A.ptsMultCurveByBoost = Object.fromEntries(BOOSTS.map((b) => [`B${b}`, MULTS.map((m) => ({ mult: m, olderLL: r4(avg(scoreFam("pts", b, 0, m, "syn", "older").map((i) => i.ll))), newerLL: r4(avg(scoreFam("pts", b, 0, m, "syn", "newer").map((i) => i.ll))) }))]));
A.ptsPaired = {}; for (const [nm, a, c] of [["B0.25_m2_minus_B0.5_m2", [0.25, 2], [0.5, 2]], ["B0.25_m2_minus_B0.25_m1", [0.25, 2], [0.25, 1]], ["B0_m2_minus_B0_m1", [0, 2], [0, 1]]]) { A.ptsPaired[nm] = {};
  for (const [set, P] of [["syn", "older"], ["syn", "newer"], ["real", "older"], ["real", "newer"]]) { const X = scoreFam("pts", a[0], 0, a[1], set, P), Y = scoreFam("pts", c[0], 0, c[1], set, P), it = X.map((q, i) => ({ day: q.day, d: q.ll - Y[i].ll }));
    A.ptsPaired[nm][set + "_" + P] = { n: it.length, dLogloss: r4(avg(it.map((i) => i.d))), ci95: cboot(it, (i) => i.d) }; } }

// ---------------- B. BS-04 filters on real reb / ast overs ----------------
function hitStats(L) { return { n: L.length, hit: r4(avg(L.map((x) => x.hit))), ci95: cboot(L, (x) => x.hit) }; }
function filterTest(fam, name, keep) { const L = realProps.filter((x) => x.fam === fam && x.side === "over" && x.r); const out = {};
  for (const P of ["older", "newer", "all"]) { const S = L.filter((x) => P === "all" || realPeriod(x.day) === P), K = S.filter(keep), Dr = S.filter((x) => !keep(x));
    // kept-minus-dropped, date-clustered: resample dates, recompute both rates
    const byD = new Map(); for (const x of S) (byD.get(x.day) || byD.set(x.day, []).get(x.day)).push(x); const D = [...byD.values()], R = rng(41), s = [];
    for (let b = 0; b < 2000; b++) { let kh = 0, kn = 0, dh = 0, dn = 0; for (let i = 0; i < D.length; i++) for (const x of D[Math.floor(R() * D.length)]) { if (keep(x)) { kh += x.hit; kn++; } else { dh += x.hit; dn++; } } if (kn && dn) s.push(kh / kn - dh / dn); }
    s.sort((a, b) => a - b);
    out[P] = { all: hitStats(S), kept: hitStats(K), dropped: hitStats(Dr), keptMinusDropped: r4(avg(K.map((x) => x.hit)) - avg(Dr.map((x) => x.hit))), ci95: [r4(s[Math.floor(0.025 * s.length)]), r4(s[Math.floor(0.975 * s.length)])] }; }
  return { rule: name, ...out }; }
const seasonAgree = (f) => (x) => { const r = x.r; return pOver(r.seas[f], x.line, r.disp[f]) >= 0.5; };
const reprice = (f, b, mult) => (x) => pOver(mean(x.r, f, b, 0), x.line, x.r.disp[f] * mult) >= 0.5;
const B_ = {
  reb_seasonAgree_BS04: filterTest("reb", "keep reb over only if season-average NB p(over)>=0.5", seasonAgree("reb")),
  reb_reprice_B0: filterTest("reb", "keep reb over only if no-boost (B=0) ref p(over)>=0.5", reprice("reb", 0, 1)),
  reb_noTeammateOut: filterTest("reb", "keep reb over only if no teammate (>=20 EW min) out", (x) => !(x.r.miss > 0)),
  ast_pBelow70_BS04: filterTest("ast", "keep ast over only if published p<0.70", (x) => x.pPub < 0.7),
  ast_reprice_B0: filterTest("ast", "keep ast over only if no-boost (B=0) ref p(over)>=0.5", reprice("ast", 0, 1)),
  ast_noTeammateOut: filterTest("ast", "keep ast over only if no teammate out", (x) => !(x.r.miss > 0)),
};
// why do high-p assist overs fail? share with a teammate out, and p after removing the boost
{ const H = realProps.filter((x) => x.fam === "ast" && x.side === "over" && x.r && x.pPub >= 0.7), Lo = realProps.filter((x) => x.fam === "ast" && x.side === "over" && x.r && x.pPub < 0.7);
  const d = (L) => ({ n: L.length, hit: r4(avg(L.map((x) => x.hit))), shareTeammateOut: r4(avg(L.map((x) => (x.r.miss > 0 ? 1 : 0)))), meanPpub: r4(avg(L.map((x) => x.pPub))),
    meanP_B0: r4(avg(L.map((x) => pOver(mean(x.r, "ast", 0, 0), x.line, x.r.disp.ast)))), meanActualMinusB05Mean: r4(avg(L.map((x) => x.actual - mean(x.r, "ast", 0.5, 0)))), meanActualMinusB0Mean: r4(avg(L.map((x) => x.actual - mean(x.r, "ast", 0, 0)))) });
  B_.astOverAnatomy = { pPub70plus: d(H), pPubBelow70: d(Lo) }; }

// ---------------- C. combos on real lines ----------------
const COMBO = { pra: ["pts", "reb", "ast"], pr: ["pts", "reb"], pa: ["pts", "ast"], ra: ["reb", "ast"] };
// walk-forward residual correlations (standardised NB residuals, B=0 mean), from rows strictly before the day
const pairs = [["pts", "reb"], ["pts", "ast"], ["reb", "ast"]];
const rhoByDay = new Map(); { const acc = Object.fromEntries(pairs.map(([a, b]) => [a + b, { sxy: 0, sxx: 0, syy: 0, n: 0 }])); let curDay = null;
  const days = [...new Set(rows.map((r) => r.day))].sort(), byDay = new Map(); for (const r of rows) (byDay.get(r.day) || byDay.set(r.day, []).get(r.day)).push(r);
  for (const d of days) { rhoByDay.set(d, Object.fromEntries(pairs.map(([a, b]) => { const c = acc[a + b]; return [a + b, c.n > 300 ? c.sxy / Math.sqrt(c.sxx * c.syy) : 0]; })));
    for (const r of byDay.get(d)) { const z = {}; for (const f of FAMS) { const m = mean(r, f, 0, 0), v = m + r.disp[f] * m * m; z[f] = (r.y[f] - m) / Math.sqrt(Math.max(v, 0.25)); }
      for (const [a, b] of pairs) { const c = acc[a + b]; c.sxy += z[a] * z[b]; c.sxx += z[a] ** 2; c.syy += z[b] ** 2; c.n++; } } } }
const rho = (day, a, b) => (rhoByDay.get(day) || {})[[a, b].join("")] ?? (rhoByDay.get(day) || {})[[b, a].join("")] ?? 0;
// NB inverse CDF table
function nbCdf(m, d, maxK) { const r = 1 / Math.max(d, 1e-6), pp = r / (r + m); let pk = Math.pow(pp, r), c = 0; const out = []; for (let i = 0; i <= maxK; i++) { c += pk; out.push(c); pk *= ((i + r) / (i + 1)) * (1 - pp); } return out; }
const qNB = (cdf, u) => { let lo = 0, hi = cdf.length - 1; if (u > cdf[hi]) return hi; while (lo < hi) { const md = (lo + hi) >> 1; if (cdf[md] >= u) hi = md; else lo = md + 1; } return lo; };
function gauss(R) { let u = 0, v = 0; while (u === 0) u = R(); v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function pCombo(method, r, comps, line, b, mult) {
  const m = comps.map((f) => mean(r, f, b, 0)), v = comps.map((f, i) => m[i] + r.disp[f] * mult * m[i] * m[i]), mu = m.reduce((a, c) => a + c, 0);
  if (method === "normInd" || method === "normCorr") { let V = v.reduce((a, c) => a + c, 0); if (method === "normCorr") for (let i = 0; i < comps.length; i++) for (let j = i + 1; j < comps.length; j++) V += 2 * rho(r.day, comps[i], comps[j]) * Math.sqrt(v[i] * v[j]); return 1 - phi((line - mu) / Math.sqrt(V)); }
  // simulation: NB marginals, independent or Gaussian copula with walk-forward rho (common random numbers per row)
  const R = rng(1000003 + Number(r.id) % 100000 + Number(r.g) % 1000), cdfs = comps.map((f, i) => nbCdf(m[i], r.disp[f] * mult, Math.ceil(m[i] * 6 + 40)));
  const C = comps.map((a) => comps.map((b2) => (a === b2 ? 1 : method === "simCop" ? rho(r.day, a, b2) : 0)));
  // Cholesky
  const k = comps.length, Lc = Array.from({ length: k }, () => new Array(k).fill(0)); for (let i = 0; i < k; i++) for (let j = 0; j <= i; j++) { let s = C[i][j]; for (let q = 0; q < j; q++) s -= Lc[i][q] * Lc[j][q]; Lc[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-9)) : s / Lc[j][j]; }
  let over = 0; for (let s = 0; s < NSIM; s++) { const e = comps.map(() => gauss(R)); let tot = 0; for (let i = 0; i < k; i++) { let z = 0; for (let j = 0; j <= i; j++) z += Lc[i][j] * e[j]; tot += qNB(cdfs[i], phi(z)); } if (tot > line) over++; }
  return over / NSIM; }
// real combo set: book PRA (sim comparison) + proxies (sum of real component lines in the mainline log)
const realCombo = []; { const comp = new Map(); for (const x of realProps) { if (!FAMS.includes(x.fam) || !x.r) continue; const k = x.g + ":" + x.id; (comp.get(k) || comp.set(k, {}).get(k))[x.fam] = x.line; }
  for (const [k, c] of comp) { const r = rowBy.get(k); if (!r) continue; for (const [cb, parts] of Object.entries(COMBO)) if (parts.every((f) => c[f] != null)) realCombo.push({ src: "proxySumOfRealLines", combo: cb, r, day: r.day, line: parts.reduce((a, f) => a + c[f], 0), y: parts.reduce((a, f) => a + r.y[f], 0) }); }
  const simDir = path.join(ROOT, "public", "data", "sim"); for (const f of fs.readdirSync(simDir)) { let j; try { j = JSON.parse(fs.readFileSync(path.join(simDir, f), "utf8")); } catch { continue; }
    for (const p of j.comparison?.props || []) if (p.stat === "pra" && p.bookLine != null) { const r = rowBy.get(String(j.id) + ":" + String(p.id)); if (r) realCombo.push({ src: "bookPRA", combo: "pra", r, day: r.day, line: p.bookLine, y: r.y.pts + r.y.reb + r.y.ast }); } } }
for (const x of realCombo) if (Number.isInteger(x.line)) x.push = x.y === x.line;
const RC = realCombo.filter((x) => !x.push);
const METHODS = ["normInd", "normCorr", "simInd", "simCop"], CMULT = [1, 1.5, 2.5];
const cache = new Map(); const pc = (x, mth, b, mult) => { const key = mth + b + mult + x.src + x.combo + x.r.g + x.r.id; if (!cache.has(key)) cache.set(key, pCombo(mth, x.r, COMBO[x.combo], x.line, b, mult)); return cache.get(key); };
const scoreC = (L, mth, b, mult) => L.map((x) => { const p = pc(x, mth, b, mult), y = x.y > x.line ? 1 : 0; return { day: x.day, ll: ll(p, y), br: br(p, y), p, y }; });
const cGrid = []; const RCo = RC.filter((x) => realPeriod(x.day) === "older"), RCn = RC.filter((x) => realPeriod(x.day) === "newer");
for (const mth of METHODS) for (const b of BOOSTS) for (const mult of CMULT) cGrid.push({ method: mth, B: b, mult, realOlder: summ(scoreC(RCo, mth, b, mult)) });
cGrid.sort((a, c) => a.realOlder.logloss - c.realOlder.logloss);
const confC = (v) => ({ ...v, realNewer: summ(scoreC(RCn, v.method, v.B, v.mult)), bookPRAonly: summ(scoreC(RC.filter((x) => x.src === "bookPRA"), v.method, v.B, v.mult)) });
const cDiff = (mA, mB, b, mult, L) => { const a = scoreC(L, mA, b, mult), c = scoreC(L, mB, b, mult), it = a.map((q, i) => ({ day: q.day, d: q.ll - c[i].ll })); return { n: it.length, dLogloss: r4(avg(it.map((i) => i.d))), ci95: cboot(it, (i) => i.d) }; };
const C = { nReal: RC.length, nPushDropped: realCombo.length - RC.length, bySource: Object.fromEntries(["bookPRA", "proxySumOfRealLines"].map((s) => [s, RC.filter((x) => x.src === s).length])),
  byCombo: Object.fromEntries(Object.keys(COMBO).map((c) => [c, RC.filter((x) => x.combo === c).length])), older: RCo.length, newer: RCn.length,
  rhoLastDay: rhoByDay.get([...rhoByDay.keys()].sort().pop()), variants: cGrid.length, criterion: "lowest OLDER real-line log loss", best: confC(cGrid[0]), runnersUp: cGrid.slice(1, 4).map(confC),
  pairedVsNormInd: {} };
for (const mth of ["normCorr", "simInd", "simCop"]) for (const b of [0, 0.5]) C.pairedVsNormInd[`${mth}_minus_normInd_B${b}_m1`] = { older: cDiff(mth, "normInd", b, 1, RCo), newer: cDiff(mth, "normInd", b, 1, RCn), all: cDiff(mth, "normInd", b, 1, RC) };
for (const mth of ["normInd", "simCop"]) C.pairedVsNormInd[`${mth}_B0_minus_B0.5_m1`] = (() => { const o = {}; for (const [nm, L] of [["older", RCo], ["newer", RCn], ["all", RC]]) { const a = scoreC(L, mth, 0, 1), c = scoreC(L, mth, 0.5, 1), it = a.map((q, i) => ({ day: q.day, d: q.ll - c[i].ll })); o[nm] = { n: it.length, dLogloss: r4(avg(it.map((i) => i.d))), ci95: cboot(it, (i) => i.d) }; } return o; })();
// synthetic combo check (analytic only), all rows, line floor(avg10 combo)+0.5
{ const syn = { older: [], newer: [] }; for (const r of rows) for (const [cb, parts] of Object.entries(COMBO)) { const a = parts.reduce((s, f) => s + r.a10[f], 0); if (a < 3) continue; syn[synPeriod(r.day)].push({ src: "syn", combo: cb, r, day: r.day, line: Math.floor(a) + 0.5, y: parts.reduce((s, f) => s + r.y[f], 0) }); }
  C.synthetic = {}; for (const P of ["older", "newer"]) { C.synthetic[P] = {}; for (const mth of ["normInd", "normCorr"]) for (const b of BOOSTS) C.synthetic[P][`${mth}_B${b}`] = summ(scoreC(syn[P], mth, b, 1)); C.synthetic[P].normCorr_minus_normInd_B0 = cDiff("normCorr", "normInd", 0, 1, syn[P]); } }

const out = { made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-03-props.mjs", mainlineLog: LOGF, logUpdated: LOG.updated, season: SEASON, synCut: SYN_CUT, realCut: REAL_CUT,
  rows: rows.length, realPropsMatched: realProps.filter((x) => x.r).length, realPropsAll: realProps.length, nsim: NSIM, seeds: { bootstrap: 31, filterBoot: 41, sim: "1000003+ids" },
  note: "absences from box DNPs (hindsight); boost B multiplies the ref mean by (1+B*teamMiss) exactly as t70 lib (B=0.5 = current)", meanBias: bias, A_dispersionAndBoost: A, B_filters: B_, C_combos: C };
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ bias, ptsBest: A.pts.best, ptsNamed: A.pts.named, ptsDiffs: A.pts.diffs, comboBest: C.best, paired: C.pairedVsNormInd }, null, 0).slice(0, 6000));
