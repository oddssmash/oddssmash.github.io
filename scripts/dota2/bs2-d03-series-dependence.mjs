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
// game-1 Platt on older fit range gives (a, b) for the independence model
const g1 = fitLR(FITROWS.map((r) => [1, r.Lpre]), FITROWS.map((r) => r.games[0].aWin));
const MODELS = {};
MODELS.M0_independent = { a: g1.w[0], b: g1.w[1], sig: 0, del: 0, note: "games iid, per-game p from game-1 Platt on older" };
MODELS.M1_t70_like = { a: 0, b: 1, sig: 0, del: logit(0.57) , note: "raw rating, Markov +-0.07 prob around p=0.5 (t70 sweepD=0.07, expressed in logit)" };
{ const f = nelder((x) => nll(FITROWS, { a: x[0], b: x[1], sig: 0, del: x[2] }), [0, 1, 0.2], [0.1, 0.3, 0.2]); MODELS.M2_markov_fit = { a: f.x[0], b: f.x[1], sig: 0, del: f.x[2], note: "Markov delta fitted (MLE, older)" }; }
{ const f = nelder((x) => nll(FITROWS, { a: x[0], b: x[1], sig: Math.abs(x[2]), del: 0 }), [0, 1, 0.5], [0.1, 0.3, 0.3]); MODELS.M3_latent_fit = { a: f.x[0], b: f.x[1], sig: Math.abs(f.x[2]), del: 0, note: "series-level latent strength z~N(0,sig) in logit, games iid given z (MLE, older)" }; }
{ const f = nelder((x) => nll(FITROWS, { a: x[0], b: x[1], sig: Math.abs(x[2]), del: x[3] }), [0, 1, 0.5, 0.1], [0.1, 0.3, 0.3, 0.2]); MODELS.M4_latent_markov_fit = { a: f.x[0], b: f.x[1], sig: Math.abs(f.x[2]), del: f.x[3], note: "latent + Markov (MLE, older)" }; }

// ---------- evaluation helpers
const bo3 = (pred) => ROWS.filter((r) => pred(r) && r.bo === 3);
function evalModel(P, rows) { const ps = rows.map((r) => Math.log(clp(dist(r.Lpre, r.bo, P).get(`${r.wa}-${r.wb}`) || 1e-9))); return ps; }
function bootDiff(a, b, seed = 20261214, B = 2000) { const R = rng(seed), n = a.length, d = a.map((x, i) => x - b[i]), m = d.reduce((s, x) => s + x, 0) / n, bs = [];
  for (let k = 0; k < B; k++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(R() * n)]; bs.push(s / n); } bs.sort((x, y) => x - y);
  return { meanLogLikGain: r4(m), ci95: [r4(bs[Math.floor(0.025 * B)]), r4(bs[Math.floor(0.975 * B)])] }; }
// derived Bo3 markets: P(fav 2-0) (fav by model series p) and P(3 maps)
function bo3Markets(P, r) { const d = dist(r.Lpre, 3, P), pa = (d.get("2-0") || 0) + (d.get("2-1") || 0), favA = pa >= 0.5;
  return { favA, p20: favA ? d.get("2-0") : d.get("0-2"), p3: (d.get("2-1") || 0) + (d.get("1-2") || 0), pa,
    yH: favA ? (r.wa === 2 && r.wb === 0 ? 1 : 0) : (r.wb === 2 && r.wa === 0 ? 1 : 0), yM: r.games.length === 3 ? 1 : 0 }; }
// Platt each derived market on older fit range (as t70 does), then pick at thresholds
function marketEval(P, tauH = 0.61, tauM = 0.67) {
  const tr = bo3(OLDFIT).map((r) => ({ r, ...bo3Markets(P, r) }));
  const cH = fitLR(tr.map((x) => [1, logit(clp(x.p20))]), tr.map((x) => x.yH)).w, cM = fitLR(tr.map((x) => [1, logit(clp(x.p3))]), tr.map((x) => x.yM)).w;
  const part = (pred) => { const R = bo3(pred).map((r) => { const m = bo3Markets(P, r), qh = lg(cH[0] + cH[1] * logit(clp(m.p20))), qm = lg(cM[0] + cM[1] * logit(clp(m.p3))); return { ...m, qh, qm }; });
    const llH = -R.reduce((a, x) => a + (x.yH ? Math.log(clp(x.qh)) : Math.log(1 - clp(x.qh))), 0) / R.length, llM = -R.reduce((a, x) => a + (x.yM ? Math.log(clp(x.qm)) : Math.log(1 - clp(x.qm))), 0) / R.length;
    const pk = (q, y, tau) => { const S = R.filter((x) => Math.max(q(x), 1 - q(x)) >= tau), h = S.filter((x) => (q(x) >= 0.5 ? y(x) : 1 - y(x)) === 1).length; return { picks: S.length, hits: h, hitRate: S.length ? r3(h / S.length) : null, wilson95: wilson(h, S.length) }; };
    return { series: R.length, handicapLogLoss: r4(llH), mapsLogLoss: r4(llM), handicapPicks: pk((x) => x.qh, (x) => x.yH, tauH), mapsPicks: pk((x) => x.qm, (x) => x.yM, tauM), _R: R }; };
  return { calibH: cH.map(r4), calibM: cM.map(r4), older: part(OLDW), newer: part(NEW) };
}

// ---------- T3/T4: sweep and underdog-map rates by gap (independence M0 vs best model vs observed)
function byGap(pred, models) {
  const bins = [[0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 1.01]], out = [];
  for (const [lo, hi] of bins) {
    const R = bo3(pred).filter((r) => { const p = lg(MODELS.M0_independent.a + MODELS.M0_independent.b * r.Lpre), pf = Math.max(p, 1 - p); return pf >= lo && pf < hi; });
    if (!R.length) continue;
    const row = { favGameP: `${lo}-${Math.min(hi, 1)}`, series: R.length };
    const obsSweep = R.filter((r) => r.games.length === 2).length, obsDog = R.filter((r) => { const favA = r.Lpre * MODELS.M0_independent.b + MODELS.M0_independent.a >= 0; return favA ? r.wb >= 1 : r.wa >= 1; }).length;
    row.observed = { sweepRate: r3(obsSweep / R.length), sweepWilson95: wilson(obsSweep, R.length), underdogTakesMap: r3(obsDog / R.length), underdogWilson95: wilson(obsDog, R.length) };
    for (const m of models) { const P = MODELS[m]; let sw = 0, dg = 0;
      for (const r of R) { const d = dist(r.Lpre, 3, P), favA = r.Lpre * MODELS.M0_independent.b + MODELS.M0_independent.a >= 0; sw += (d.get("2-0") || 0) + (d.get("0-2") || 0); dg += favA ? 1 - (d.get("2-0") || 0) : 1 - (d.get("0-2") || 0); }
      row[m] = { sweepRate: r3(sw / R.length), underdogTakesMap: r3(dg / R.length) }; }
    out.push(row);
  }
  return out;
}

// ---------- T5 domain features (Bo3 + Bo5 games 2+, fit range up to CUT)
function domain(pred) {
  const X = { tilt: [], bounce: [], decider: [] }, Y = { tilt: [], bounce: [], decider: [] };
  let sideN = 0, sideLoserRad = 0;
  for (const r of ROWS.filter(pred)) for (let k = 1; k < r.games.length; k++) {
    const g = r.games[k], p = r.games[k - 1], prev = p.aWin ? 1 : -1;
    // stomp: previous game kill margin >= 15 or < 25 min; signed toward previous winner
    const stomp = (p.km != null && Math.abs(p.km) >= 15) || p.dur < 1500 ? 1 : 0;
    X.tilt.push([1, r.Lpre, g.sideA, prev, prev * stomp]); Y.tilt.push(g.aWin);
    // bounce-back: did the pre-series favourite lose the previous game? interaction prev * (prev winner was the underdog)
    const favA = r.Lpre >= 0 ? 1 : -1, upset = prev !== favA ? 1 : 0;
    X.bounce.push([1, r.Lpre, g.sideA, prev, prev * upset]); Y.bounce.push(g.aWin);
    // decider pressure: is the rating more/less predictive in the last possible game?
    const last = r.games.length === r.bo && k === r.bo - 1 ? 1 : 0;
    X.decider.push([1, r.Lpre, g.sideA, prev, r.Lpre * last]); Y.decider.push(g.aWin);
    // side choice: the previous loser usually picks; is the previous loser on Radiant?
    sideN++; if ((p.aWin ? !g.aRad : g.aRad)) sideLoserRad++;
  }
  const f1 = fitLR(X.tilt, Y.tilt), f2 = fitLR(X.bounce, Y.bounce), f3 = fitLR(X.decider, Y.decider);
  return { games: Y.tilt.length,
    tiltAfterStomp: { def: "prev game kill margin >= 15 or duration < 25 min", coef: [coef(f1, 3, "prev"), coef(f1, 4, "prev x stomp")] },
    favouriteBounceBack: { def: "prev x (prev winner was the pre-series underdog)", coef: [coef(f2, 3, "prev"), coef(f2, 4, "prev x upset")] },
    deciderPressure: { def: "Lpre x (final possible game)", coef: [coef(f3, 1, "Lpre"), coef(f3, 4, "Lpre x decider")] },
    previousLoserOnRadiant: { games: sideN, rate: r3(sideLoserRad / sideN), wilson95: wilson(sideLoserRad, sideN) } };
}

// ---------- run
const t1 = { fitRangeOlder: perGame(OLDFIT), windowAll: perGame((r) => r.inW), fitRangeOlderGamesTwoPlus: perGame(OLDFIT, { onlyLater: true }) };
const t2 = { fitRangeOlder: decider(OLDFIT), windowAll: decider((r) => r.inW), allHistoryNonExcluded: decider(() => true) };
const scoreLL = {};
const newRows = ROWS.filter(NEW), oldRows = ROWS.filter(OLDW);
const LLn = Object.fromEntries(Object.keys(MODELS).map((m) => [m, evalModel(MODELS[m], newRows)])), LLo = Object.fromEntries(Object.keys(MODELS).map((m) => [m, evalModel(MODELS[m], oldRows)]));
for (const m of Object.keys(MODELS)) scoreLL[m] = { olderWindowNLL: r4(-LLo[m].reduce((a, x) => a + x, 0) / oldRows.length), newerNLL: r4(-LLn[m].reduce((a, x) => a + x, 0) / newRows.length),
  newerGainVsM1_t70: bootDiff(LLn[m], LLn.M1_t70_like), newerGainVsM0_independent: bootDiff(LLn[m], LLn.M0_independent) };
const mk = Object.fromEntries(Object.keys(MODELS).map((m) => { const e = marketEval(MODELS[m]); delete e.older._R; delete e.newer._R; return [m, e]; }));
// tier split of the latent sigma (does dispersion differ in T1 events?)
const sigTier = Object.fromEntries([["t1", (r) => r.t1], ["nonT1", (r) => !r.t1]].map(([k, pr]) => { const R = FITROWS.filter(pr); const f = nelder((x) => nll(R, { a: x[0], b: x[1], sig: Math.abs(x[2]), del: 0 }), [0, 1, 0.5], [0.1, 0.3, 0.3]); return [k, { series: R.length, a: r4(f.x[0]), b: r4(f.x[1]), sig: r4(Math.abs(f.x[2])), nll: r4(f.v) }]; }));
// Bo5 observed vs models (all window, tiny)
const bo5 = ROWS.filter((r) => r.bo === 5 && r.t >= FIT0);
const bo5Tab = { series: bo5.length, observedFiveMapRate: bo5.length ? r3(bo5.filter((r) => r.games.length === 5).length / bo5.length) : null,
  modelFiveMapRate: Object.fromEntries(Object.keys(MODELS).map((m) => [m, r3(bo5.reduce((a, r) => { const d = dist(r.Lpre, 5, MODELS[m]); return a + (d.get("3-2") || 0) + (d.get("2-3") || 0); }, 0) / Math.max(1, bo5.length))])) };

// ---------- Variant sweep ("choose on older only"): every model form x fixed (sig, del) grid x fit-window length.
// Inner step: fit on [W0 - len, W0) (pre-window history), score on the OLDER window series [W0, CUT). Choose by older NLL.
// Confirm step: refit the chosen spec on [CUT - len, CUT) and judge on newer [CUT, W1) once. Newer never used to choose.
const SIGS = [0, 0.25, 0.5, 0.75, 1.0, 1.25], DELS = [-0.2, -0.1, 0, 0.1, 0.2, 0.3], LENS = [180, 365, 540];
const SPECS = [];
for (const len of LENS) {
  SPECS.push({ id: `indep_g1platt_L${len}`, len, kind: "g1" });
  SPECS.push({ id: `t70_fixed`, len, kind: "fixed", P: { a: 0, b: 1, sig: 0, del: logit(0.57) } });
  SPECS.push({ id: `markov_mle_L${len}`, len, kind: "mle", free: ["del"] });
  SPECS.push({ id: `latent_mle_L${len}`, len, kind: "mle", free: ["sig"] });
  SPECS.push({ id: `latent_markov_mle_L${len}`, len, kind: "mle", free: ["sig", "del"] });
  for (const sig of SIGS) for (const del of DELS) SPECS.push({ id: `grid_sig${sig}_del${del}_L${len}`, len, kind: "grid", sig, del });
}
function fitSpec(sp, end) {
  const R = ROWS.filter((r) => r.t >= end - sp.len * DAY && r.t < end);
  if (sp.kind === "fixed") return sp.P;
  if (sp.kind === "g1") { const f = fitLR(R.map((r) => [1, r.Lpre]), R.map((r) => r.games[0].aWin)); return { a: f.w[0], b: f.w[1], sig: 0, del: 0 }; }
  if (sp.kind === "grid") { const f = nelder((x) => nll(R, { a: x[0], b: x[1], sig: sp.sig, del: sp.del }), [0, 1], [0.1, 0.3], 150); return { a: f.x[0], b: f.x[1], sig: sp.sig, del: sp.del }; }
  const hasS = sp.free.includes("sig"), hasD = sp.free.includes("del");
  const mk = (x) => ({ a: x[0], b: x[1], sig: hasS ? Math.abs(x[2]) : 0, del: hasD ? x[hasS ? 3 : 2] : 0 });
  const x0 = [0, 1, ...(hasS ? [0.5] : []), ...(hasD ? [0.1] : [])], st = [0.1, 0.3, ...(hasS ? [0.3] : []), ...(hasD ? [0.2] : [])];
  return mk(nelder((x) => nll(R, mk(x)), x0, st, 300).x);
}
const seen = new Set(), SWEEP = [];
for (const sp of SPECS) { if (seen.has(sp.id)) continue; seen.add(sp.id);
  const P = fitSpec(sp, W0); SWEEP.push({ sp, Pin: P, olderNLL: nll(oldRows, P) }); }
SWEEP.sort((a, b) => a.olderNLL - b.olderNLL);
const top = SWEEP.slice(0, 4).map((v, rank) => {
  const P = fitSpec(v.sp, CUT), lln = evalModel(P, newRows), e = marketEval(P); delete e.older._R; delete e.newer._R;
  return { rank: rank + 1, id: v.sp.id, olderNLL_innerFit: r4(v.olderNLL), paramsInner: Object.fromEntries(Object.entries(v.Pin).map(([k, x]) => [k, r4(x)])),
    paramsRefitToCut: Object.fromEntries(Object.entries(P).map(([k, x]) => [k, r4(x)])), newerNLL: r4(-lln.reduce((a, x) => a + x, 0) / lln.length),
    newerGainVsT70: bootDiff(lln, LLn.M1_t70_like), newerGainVsIndep: bootDiff(lln, LLn.M0_independent), markets: e };
});
const ref = (id) => { const v = SWEEP.find((x) => x.sp.id === id); return v ? { id, olderNLL: r4(v.olderNLL), rank: SWEEP.indexOf(v) + 1 } : null; };
const SWEEPOUT = { variants: SWEEP.length, rule: "fit [W0-len, W0) -> score older window [W0, CUT) -> choose min NLL -> refit [CUT-len, CUT) -> judge newer once",
  top4: top, references: [ref("t70_fixed"), ref("indep_g1platt_L365"), ref("markov_mle_L365"), ref("latent_mle_L365")],
  olderNLLspread: { best: r4(SWEEP[0].olderNLL), median: r4(SWEEP[Math.floor(SWEEP.length / 2)].olderNLL), worst: r4(SWEEP[SWEEP.length - 1].olderNLL) } };

const OUT = {
  variantSweep: SWEEPOUT,
  meta: { script: "scripts/dota2/bs2-d03-series-dependence.mjs", run: `node scripts/dota2/bs2-d03-series-dependence.mjs${FROM !== "2026-08-14" ? ` (BS_FROM=${FROM})` : ""}`,
    window: `${FROM}..2026-11-29`, excluded: EXCL.source, fitRange: `${new Date(FIT0 * 1000).toISOString().slice(0, 10)}..cut`, cut: new Date(CUT * 1000).toISOString(),
    seriesFitRange: FITROWS.length, bo3FitRange: bo3(OLDFIT).length, seriesOlderWindow: oldRows.length, seriesNewer: newRows.length, bo3Newer: bo3(NEW).length,
    orientation: "A = lower team id; Lpre = pre-series player-rating logit (t70 BASE replay, no bias terms)", prices: "none used", seeds: "bootstrap mulberry32 seed 20261214, B=2000" },
  T1_perGameDependence: t1, T2_deciderOrderTest: t2,
  T3_T4_byGap: { olderFitRange: byGap(OLDFIT, ["M0_independent", "M1_t70_like", "M3_latent_fit", "M4_latent_markov_fit"]), newer: byGap(NEW, ["M0_independent", "M1_t70_like", "M3_latent_fit", "M4_latent_markov_fit"]) },
  T5_domain: { fitRangeOlder: domain(OLDFIT), windowAll: domain((r) => r.inW) },
  T6_models: Object.fromEntries(Object.entries(MODELS).map(([k, v]) => [k, { a: r4(v.a), b: r4(v.b), sig: r4(v.sig), del: r4(v.del), note: v.note, fitNLL: r4(nll(FITROWS, v)) }])),
  T6_scoreLogLoss: scoreLL, T6_markets: mk, latentSigmaByTier: sigTier, bo5: bo5Tab,
};
fs.writeFileSync(path.join(D, "bs2-d03-series-dependence.json"), JSON.stringify(OUT, null, 1));
console.log("written");
