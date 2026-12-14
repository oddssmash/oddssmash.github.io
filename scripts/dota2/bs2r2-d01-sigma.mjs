// bs2-d03: game-to-game dependence inside Dota 2 series -> better series-score distribution for
// map handicap +-1.5 and total maps 2.5 (Bo3), plus a Bo5 check.
// Read-only research script: reads data/dota2/*.json, writes data/dota2/bs2-d03-series-dependence.json only. No network.
// Prices are never inputs. Fixed seed for every bootstrap.
// Base rating = live-model replay copied from scripts/dota2/t70-portfolio.mjs (BASE K=0.1 H=730 kb=2, no bias terms).
// Window: BS_FROM (default 2026-08-14) .. 2026-11-30, streamer/amateur leagues excluded. 60/40 time cut on window series.
// Fit range for every parameter: FIT0 = window start - 365 d .. CUT (older only). Newer 40% judged once.
//
// Tests
//  T1 per-game logistic: y(A wins game k) ~ a + b*Lpre + c*sideA + beta*prev (prev=+1 A won game k-1, -1 lost, 0 game 1).
//     beta > 0 can be real momentum OR the rating being wrong for this series (latent strength). T2 separates them.
//  T2 decider test (Bo3 at 1-1): does the game-2 winner win game 3 more than predicted? Under a pure latent-strength model
//     (games independent given the series' true strength) the order of the first two results carries no information.
//  T3 sweep rate vs independence by pre-series gap; T4 underdog takes >= 1 map by gap.
//  T5 domain features: tilt after a stomp, favourite bounce-back after a game-1 upset, loser's side choice, decider pressure.
//  T6 series-score distribution models fitted by MLE on older series, judged on newer (multinomial log loss, bootstrap CI),
//     and as calibrated handicap / maps picks at the t70 thresholds (handicap q>=0.61, maps q>=0.67).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const clp = (p) => Math.min(0.999, Math.max(0.001, p));
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const wilson = (h, n) => { if (!n) return null; const z = 1.96, p = h / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, m = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - m), r3(c + m)]; };

const FROM = process.env.BS_FROM || "2026-08-14";
const G = rj(path.join(D, "matches.json")).matches.slice().sort((a, b) => a.t - b.t);
const LEAGUES = rj(path.join(D, "leagues.json"), {});
const W0 = Date.parse(FROM + "T00:00:00Z") / 1000, W1 = Date.parse("2026-11-30T00:00:00Z") / 1000, FIT0 = W0 - 365 * DAY;
const lname = (id) => LEAGUES[id]?.name || `league ${id}`;
const EXCL = /Streamers|Party To Play|互联网联赛|肛宝|护鼠宝|刀塔校运会|Ticu/i;
const T1RE = /(BLAST SLAM|^SLAM [IVX]+$|PGL Wallachia|DreamLeague Season|ESL One|The International 20|Esports World Cup 20|Riyadh|FISSURE Universe|FISSURE PLAYGROUND|FISSURE Special|PARI UNIVERSE by FISSURE|BetBoom Dacha|Clavision)/i;
const isT1 = (lgid) => { const n = lname(lgid); return T1RE.test(n) && !/qualif/i.test(n) && !/China Closed|Qualifier/i.test(n); };
const excluded = (lgid) => EXCL.test(lname(lgid));

// ---------- parse
for (const g of G) {
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot, k] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero, k }); }
  g.acc = [g.lines[0].map((l) => l.acc), g.lines[1].map((l) => l.acc)];
  g.kills = g.lines[0].length === 5 && g.lines[1].length === 5 ? [g.lines[0].reduce((a, l) => a + (l.k || 0), 0), g.lines[1].reduce((a, l) => a + (l.k || 0), 0)] : null;
  g.ex = excluded(g.lg); g.fit = g.t >= FIT0 && !g.ex; g.t1 = isT1(g.lg);
}
const BO = { 0: 1, 1: 3, 2: 5, 3: 2 }, SER = new Map();
for (const g of G) { const k = g.sid ? `s${g.sid}` : `g${g.id}`; if (!SER.has(k)) SER.set(k, { key: k, games: [], bo: BO[g.st] ?? 1, lg: g.lg }); SER.get(k).games.push(g); }
const series = [...SER.values()].map((s) => {
  s.games.sort((a, b) => a.t - b.t); const A = s.games[0].r, B = s.games[0].d; s.a = A; s.b = B; s.t = s.games[0].t;
  if (s.games.some((g) => ![g.r, g.d].includes(A) || ![g.r, g.d].includes(B))) return null;
  const wa = s.games.filter((g) => (g.rw ? g.r : g.d) === A).length; s.score = [wa, s.games.length - wa];
  const need = s.bo === 2 ? 2 : Math.ceil(s.bo / 2); s.complete = s.bo === 2 ? s.games.length === 2 : Math.max(wa, s.games.length - wa) === need && Math.min(wa, s.games.length - wa) < need;
  return s;
}).filter(Boolean).sort((a, b) => a.t - b.t);
{ let side = { n: 40, w: 20.8 }; for (const g of G) { g.sideL = logit(side.w / side.n); side.n++; side.w += g.rw; } }

// ---------- base replay (copy of t70 family A with BASE params, no newP)
const BASE = { K: 0.1, H: 730, r0: 0, kb: 2 };
function replay(P) {
  const TR = new Map(), PRt = new Map(), ser = new Map();
  const decay = (x, t, r0) => { const f = Math.exp(-(t - x.last) / (P.H * DAY)); x.r = r0 + (x.r - r0) * f; x.last = t; };
  const team = (id, t) => { let x = TR.get(id); if (!x) TR.set(id, (x = { r: P.r0, n: 0, last: t, lineup: null })); decay(x, t, P.r0); return x; };
  const player = (acc, t) => { let x = PRt.get(acc); if (!x) PRt.set(acc, (x = { r: P.r0, n: 0, last: t })); decay(x, t, P.r0); return x; };
  const strength = (T, accs, t) => (!accs || accs.length !== 5 ? T.r : accs.reduce((a, acc) => a + player(acc, t).r, 0) / 5);
  for (const s of series) {
    if (s.games[0].fit) { const A = team(s.a, s.t), B = team(s.b, s.t); ser.set(s.key, { ra: strength(A, A.lineup, s.t), rb: strength(B, B.lineup, s.t), nA: A.n, nB: B.n }); }
    for (const g of s.games) {
      const R = team(g.r, g.t), Dd = team(g.d, g.t), [aR, aD] = g.acc;
      const sR = strength(R, aR.length === 5 ? aR : R.lineup, g.t), sD = strength(Dd, aD.length === 5 ? aD : Dd.lineup, g.t);
      const p = lg(sR - sD + g.sideL), err = g.rw - p, K = P.K, KB = P.kb;
      R.r += K * (1 + KB / (1 + R.n / 10)) * err; Dd.r -= K * (1 + KB / (1 + Dd.n / 10)) * err; R.n++; Dd.n++;
      const fr = (accs, sg) => { for (const acc of accs) { const x = player(acc, g.t); x.r += sg * K * (1 + KB / (1 + x.n / 10)) * err; x.n++; } };
      fr(aR, 1); fr(aD, -1);
      if (aR.length === 5) R.lineup = aR; if (aD.length === 5) Dd.lineup = aD;
    }
  }
  return ser;
}
const SR = replay(BASE);
const WARM = 8;

// ---------- series rows. Orientation: A = lower team id (arbitrary, not the game-1 Radiant side, so no side leak pre-series)
const ROWS = [];
for (const s of series) {
  const x = SR.get(s.key), g0 = s.games[0];
  if (!x || !s.complete || g0.ex || ![3, 5].includes(s.bo) || x.nA < WARM || x.nB < WARM) continue;
  const flip = s.b < s.a, A = flip ? s.b : s.a, Lpre = flip ? x.rb - x.ra : x.ra - x.rb;
  const games = s.games.map((g) => { const aRad = g.r === A, aWin = (g.rw ? g.r : g.d) === A ? 1 : 0;
    const km = g.kills ? (aRad ? g.kills[0] - g.kills[1] : g.kills[1] - g.kills[0]) : null;
    return { aWin, sideA: aRad ? g.sideL : -g.sideL, aRad, dur: g.dur, km }; });
  const wa = games.reduce((a, g) => a + g.aWin, 0);
  ROWS.push({ t: s.t, bo: s.bo, Lpre, games, wa, wb: games.length - wa, t1: g0.t1, key: s.key, inW: s.t >= W0 && s.t < W1 });
}
const WT = ROWS.filter((r) => r.inW).map((r) => r.t).sort((a, b) => a - b);
const CUT = WT[Math.floor(WT.length * 0.6)];
const OLDFIT = (r) => r.t >= FIT0 && r.t < CUT, OLDW = (r) => r.inW && r.t < CUT, NEW = (r) => r.inW && r.t >= CUT;

// ---------- logistic regression with standard errors
function fitLR(X, y, ridge = 1e-4) {
  const k = X[0].length; let w = new Array(k).fill(0), Hf = null;
  for (let it = 0; it < 60; it++) {
    const g = new Array(k).fill(0), H = Array.from({ length: k }, () => new Array(k).fill(0));
    for (let i = 0; i < X.length; i++) { const p = lg(X[i].reduce((a, x, j) => a + x * w[j], 0)), e = y[i] - p, v = p * (1 - p);
      for (let a = 0; a < k; a++) { g[a] += e * X[i][a]; for (let b = 0; b < k; b++) H[a][b] += v * X[i][a] * X[i][b]; } }
    for (let a = 0; a < k; a++) { g[a] -= ridge * w[a]; H[a][a] += ridge; }
    Hf = H; const d = solve(H, g); w = w.map((x, i) => x + d[i]); if (Math.max(...d.map(Math.abs)) < 1e-10) break;
  }
  const inv = invert(Hf); return { w, se: inv.map((r, i) => Math.sqrt(r[i])) };
}
function solve(H, g) { const k = g.length, M = H.map((r, i) => [...r, g[i]]);
  for (let c = 0; c < k; c++) { let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < k; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let j = c; j <= k; j++) M[r][j] -= f * M[c][j]; } }
  return M.map((r, i) => r[k] / r[i]); }
function invert(H) { const k = H.length; return Array.from({ length: k }, (_, j) => solve(H, H.map((_, i) => (i === j ? 1 : 0)))).map((col, j, all) => all.map((c) => c[j])); }
const coef = (f, i, name) => ({ term: name, est: r4(f.w[i]), se: r4(f.se[i]), ci95: [r4(f.w[i] - 1.96 * f.se[i]), r4(f.w[i] + 1.96 * f.se[i])], z: r3(f.w[i] / f.se[i]) });

// ---------- T1: per-game dependence (all Bo3/Bo5 games, fit range up to CUT, and full window as a check)
function perGame(pred, opts = {}) {
  const X = [], y = [];
  for (const r of ROWS.filter(pred)) for (let k = 0; k < r.games.length; k++) {
    const g = r.games[k], prev = k ? (r.games[k - 1].aWin ? 1 : -1) : 0;
    if (opts.onlyLater && !k) continue;
    X.push([1, r.Lpre, g.sideA, prev]); y.push(g.aWin);
  }
  const f = fitLR(X, y); return { games: y.length, coef: [coef(f, 1, "Lpre"), coef(f, 2, "sideTerm"), coef(f, 3, "prevGameWon(+1/-1)")] };
}
// T2: decider test (Bo3 at 1-1 -> game 3): y(A wins g3) ~ a + b*Lpre + c*side + beta*(A won game 2 ? +1 : -1)
function decider(pred) {
  const X = [], y = [];
  for (const r of ROWS.filter(pred)) if (r.bo === 3 && r.games.length === 3) { const g = r.games[2]; X.push([1, r.Lpre, g.sideA, r.games[1].aWin ? 1 : -1]); y.push(g.aWin); }
  const f = fitLR(X, y); return { series: y.length, coef: [coef(f, 1, "Lpre"), coef(f, 3, "wonGame2(+1/-1)")], rawGame2WinnerTakesGame3: r3(X.filter((x, i) => (x[3] === 1) === (y[i] === 1)).length / y.length) };
}

// ---------- series-score models (Bo3/Bo5). Per-game logit = a + b*Lpre (+ sigma*z latent) (+ delta*prev Markov).
// Gauss-Hermite style grid for z ~ N(0,1).
const ZG = []; { let s = 0; for (let z = -4.5; z <= 4.5001; z += 0.5) { const w = Math.exp(-z * z / 2); ZG.push([z, w]); s += w; } ZG.forEach((x) => (x[1] /= s)); }
function dist(L, bo, P) { // returns Map "wa-wb" -> prob
  const need = Math.ceil(bo / 2), out = new Map();
  const zs = P.sig > 1e-6 ? ZG : [[0, 1]];
  for (const [z, wz] of zs) {
    const base = P.a + P.b * L + P.sig * z;
    const go = (a, b, prev, pr) => { if (a === need || b === need) { const k = `${a}-${b}`; out.set(k, (out.get(k) || 0) + pr * wz); return; }
      const q = lg(base + P.del * prev); go(a + 1, b, 1, pr * q); go(a, b + 1, -1, pr * (1 - q)); };
    go(0, 0, 0, 1);
  }
  return out;
}
const nll = (rows, P) => rows.reduce((a, r) => a - Math.log(clp(dist(r.Lpre, r.bo, P).get(`${r.wa}-${r.wb}`) || 1e-9)), 0) / rows.length;
function nelder(f, x0, step, iters = 400) {
  let S = [x0, ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + step[i] : v)))].map((x) => ({ x, v: f(x) }));
  for (let it = 0; it < iters; it++) {
    S.sort((a, b) => a.v - b.v); const n = x0.length, c = x0.map((_, j) => S.slice(0, n).reduce((a, s) => a + s.x[j], 0) / n), W = S[n];
    const pt = (t) => c.map((v, j) => v + t * (W.x[j] - v)), R = { x: pt(-1) }; R.v = f(R.x);
    if (R.v < S[0].v) { const E = { x: pt(-2) }; E.v = f(E.x); S[n] = E.v < R.v ? E : R; }
    else if (R.v < S[n - 1].v) S[n] = R;
    else { const C = { x: pt(0.5) }; C.v = f(C.x); if (C.v < W.v) S[n] = C; else S = S.map((s, i) => (i ? { x: s.x.map((v, j) => S[0].x[j] + 0.5 * (v - S[0].x[j])) } : s)).map((s) => (s.v == null ? { ...s, v: f(s.x) } : s)); }
    if (Math.abs(S[n].v - S[0].v) < 1e-10) break;
  }
  S.sort((a, b) => a.v - b.v); return S[0];
}
const FITROWS = ROWS.filter(OLDFIT);

// ===================== BS2R2-D01 (Bayesian review) =====================
// Lines above = verbatim copy of bs2-d03-series-dependence.mjs lines 1-164 (data, live-replica ratings, series rows, latent-score likelihood).
// Added: (A) profile likelihood + flat-prior posterior of the series shock sigma, per tier, on OLDER fit rows only;
//        (B) shared vs tier-specific sigma, chosen on older (AIC/LR), confirmed once on newer;
//        (C) Beta posteriors for portfolio hit rates using d04's design effect (inputs read from bs2-d04-redteam.json / bs2-d10-fresh.json keys).
const OUTF = path.join(ROOT, "data", "dota2", "bs2r2-d01-sigma.json");
const SIGS2 = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.4, 1.6, 2.0];
const fitAB = (R, sig) => { const f = nelder((x) => nll(R, { a: x[0], b: x[1], sig, del: 0 }), [0, 1], [0.1, 0.3], 200); return { a: f.x[0], b: f.x[1], tot: f.v * R.length }; };
function profile(R) {
  const pts = SIGS2.map((s) => ({ sig: s, ...fitAB(R, s) })), m = Math.min(...pts.map((p) => p.tot));
  const ci = pts.filter((p) => 2 * (p.tot - m) <= 3.84).map((p) => p.sig);
  const w = pts.map((p) => Math.exp(-(p.tot - m))), Z = w.reduce((a, b) => a + b, 0), post = w.map((x) => x / Z); // flat prior on grid (profile approx)
  let c = 0; const cdf = post.map((x) => (c += x)); const q = (pr) => SIGS2[cdf.findIndex((v) => v >= pr)];
  return { series: R.length, mle: pts.reduce((a, b) => (b.tot < a.tot ? b : a)).sig, lr95: [Math.min(...ci), Math.max(...ci)], postMean: r3(post.reduce((a, p, i) => a + p * SIGS2[i], 0)), cred95: [q(0.025), q(0.975)],
    pSigBelow0_3: r3(post.filter((_, i) => SIGS2[i] < 0.3).reduce((a, b) => a + b, 0)), dNLLvsMin: Object.fromEntries(pts.map((p) => [p.sig, r3(p.tot - m)])) };
}
const T1F = FITROWS.filter((r) => r.t1), T2F = FITROWS.filter((r) => !r.t1);
const A = { allOlder: profile(FITROWS), t1Older: profile(T1F), nonT1Older: profile(T2F) };
// (B) model choice on older: M_shared (a,b per tier, one sigma) vs M_tier (a,b,sigma per tier) vs M_zero (sigma 0)
const fitTier = (R) => { const f = nelder((x) => nll(R, { a: x[0], b: x[1], sig: Math.abs(x[2]), del: 0 }), [0, 1, 0.5], [0.1, 0.3, 0.3], 400); return { a: f.x[0], b: f.x[1], sig: Math.abs(f.x[2]), tot: f.v * R.length }; };
const mt1 = fitTier(T1F), mt2 = fitTier(T2F);
let best = null; for (const s of SIGS2) { const x = fitAB(T1F, s), y = fitAB(T2F, s); if (!best || x.tot + y.tot < best.tot) best = { sig: s, t1: x, t2: y, tot: x.tot + y.tot }; }
const z1 = fitAB(T1F, 0), z2 = fitAB(T2F, 0);
const models = { zero: { k: 4, tot: z1.tot + z2.tot, P: [{ a: z1.a, b: z1.b, sig: 0 }, { a: z2.a, b: z2.b, sig: 0 }] }, shared: { k: 5, tot: best.tot, P: [{ a: best.t1.a, b: best.t1.b, sig: best.sig }, { a: best.t2.a, b: best.t2.b, sig: best.sig }] },
  tier: { k: 6, tot: mt1.tot + mt2.tot, P: [{ a: mt1.a, b: mt1.b, sig: mt1.sig }, { a: mt2.a, b: mt2.b, sig: mt2.sig }] } };
const NEWR = ROWS.filter(NEW);
function rng2(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const llRow = (r, M) => Math.log(clp(dist(r.Lpre, r.bo, { ...M.P[r.t1 ? 0 : 1], del: 0 }).get(`${r.wa}-${r.wb}`) || 1e-9));
const B = { olderAIC: Object.fromEntries(Object.entries(models).map(([k, m]) => [k, r3(2 * m.tot + 2 * m.k)])), lrTierVsShared: r3(2 * (models.shared.tot - models.tier.tot)), lrSharedVsZero: r3(2 * (models.zero.tot - models.shared.tot)),
  params: Object.fromEntries(Object.entries(models).map(([k, m]) => [k, m.P.map((p) => ({ a: r4(p.a), b: r4(p.b), sig: r3(p.sig) }))])) };
B.chosenOnOlder = Object.entries(B.olderAIC).sort((a, b) => a[1] - b[1])[0][0];
{ const L = Object.fromEntries(Object.keys(models).map((k) => [k, NEWR.map((r) => llRow(r, models[k]))])); const n = NEWR.length, u = rng2(20261214);
  const diff = (a, b) => { const d = L[a].map((x, i) => x - L[b][i]), bs = []; for (let i = 0; i < 2000; i++) { let s = 0; for (let j = 0; j < n; j++) s += d[Math.floor(u() * n)]; bs.push(s / n); } bs.sort((x, y) => x - y);
    return { meanLogLikGain: r4(d.reduce((x, y) => x + y, 0) / n), ci95: [r4(bs[50]), r4(bs[1949])] }; };
  B.newer = { series: n, t1Series: NEWR.filter((r) => r.t1).length, nll: Object.fromEntries(Object.keys(L).map((k) => [k, r4(-L[k].reduce((x, y) => x + y, 0) / n)])), tierMinusShared: diff("tier", "shared"), sharedMinusZero: diff("shared", "zero") }; }
// (C) Beta posteriors (uniform prior) with effective counts = counts / design effect
const rjx = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "data", "dota2", f), "utf8"));
const D4 = rjx("bs2-d04-redteam.json").windows["2026-09-14"], D10 = rjx("bs2-d10-fresh.json").final;
function betaP(h, n, thr) { // P(p >= thr) for Beta(1+h, 1+n-h) by numeric integration; plus 95% equal-tail
  const a = 1 + h, b = 1 + n - h, N = 20000; let Z = 0, above = 0; const cdf = []; for (let i = 1; i < N; i++) { const x = i / N, d = Math.exp((a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x)); Z += d; if (x >= thr) above += d; cdf.push([x, Z]); }
  const q = (p) => cdf.find((c) => c[1] >= p * Z)[0]; return { effN: r3(n), effHits: r3(h), mean: r3(a / (a + b)), cred95: [r3(q(0.025)), r3(q(0.975))], pAtLeast70: r3(above / Z) }; }
const eff = (h, n, de) => betaP(h / de, n / de, 0.7);
const C = { note: "design effects from bs2-d04-redteam windows.2026-09-14.*.designEffect; fresh uses the all-picks design effect (assumption)",
  newerAll: eff(D4.newer.hits, D4.newer.picks, D4.newerClusterBoot.designEffect),
  newerKillsOnly: eff(D4.newerClusterBootKillsOnly.picks * D4.newerClusterBootKillsOnly.hitRate, D4.newerClusterBootKillsOnly.picks, Math.max(1, D4.newerClusterBootKillsOnly.designEffect)),
  newerWithoutKills: eff(D4.newerClusterBootWithoutKills.picks * D4.newerClusterBootWithoutKills.hitRate, D4.newerClusterBootWithoutKills.picks, D4.newerClusterBootWithoutKills.designEffect),
  fresh: eff(D10.fresh.hits, D10.fresh.picks, D4.newerClusterBoot.designEffect),
  newestCombined: eff(D10.newestCombined.hits, D10.newestCombined.picks, D4.newerClusterBoot.designEffect),
  newerIgnoringClustering: betaP(D4.newer.hits, D4.newer.picks, 0.7) };
const OUT2 = { meta: { script: "scripts/dota2/bs2r2-d01-sigma.mjs", run: "node scripts/dota2/bs2r2-d01-sigma.mjs", base: "bs2-d03-series-dependence.mjs lines 1-164 verbatim", fitRows: FITROWS.length, cut: new Date(CUT * 1000).toISOString(), seed: 20261214, sigmaGrid: SIGS2 },
  A_sigmaProfile: A, B_tierSigmaChoice: B, C_hitRatePosteriors: C };
fs.writeFileSync(OUTF, JSON.stringify(OUT2, null, 1));
console.log(JSON.stringify(OUT2, null, 1));
