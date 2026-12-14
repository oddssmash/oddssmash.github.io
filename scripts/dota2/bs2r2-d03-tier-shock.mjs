// bs2r2-d03 (round 2): tier-1-specific series sigma vs d09's pooled series shock vs t70's +-0.07 shift,
// with a third test set: fresh site series Nov 30 .. Dec 13 (data/dota2/bs2-d10-site-series.json, converted as bs2-d10-fresh.mjs does).
// Read-only. Writes data/dota2/bs2r2-d03-tier-shock.json only. No network, no prices. Bootstrap seed 20261214.
// Rule: every variant fitted on [W0 - len, W0), scored on the OLDER window series [W0, CUT); chosen on older only;
// refitted on [CUT - len, CUT); judged once on newer [CUT, Nov 30) and on fresh [Nov 30, Dec 15). Same rating replay and CUT as round 1.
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
const LOCAL = rj(path.join(D, "matches.json")).matches;
const LEAGUES = rj(path.join(D, "leagues.json"), {});
// ---- site games (copied from bs2-d10-fresh.mjs): game start = series start + 55 min per earlier game
const SITE = rj(path.join(D, "bs2-d10-site-series.json"), {});
const LID = new Map(Object.entries(LEAGUES).map(([k, v]) => [v.name, +k]));
let synth = 990000; const extraG = [], have = new Set(LOCAL.map((g) => g.id));
for (const s of Object.values(SITE)) {
  if (s.error || !s.games) continue;
  if (!LID.has(s.league)) { LID.set(s.league, ++synth); LEAGUES[synth] = { name: s.league }; }
  const t0 = Date.parse(s.date) / 1000;
  s.games.forEach((x, i) => {
    const aRad = x.aSide === "Radiant", rad = aRad ? s.aId : s.bId, dire = aRad ? s.bId : s.aId;
    if (have.has(x.id)) return;
    const pr = aRad ? x.playersA : x.playersB, pd = aRad ? x.playersB : x.playersA;
    const pl = [...pr.map((p, j) => `${p.id}:${p.h}:${j}:${p.k}:${p.d}:${p.a}:${p.gpm}:0`), ...pd.map((p, j) => `${p.id}:${p.h}:${128 + j}:${p.k}:${p.d}:${p.a}:${p.gpm}:0`)].join(",");
    extraG.push({ id: x.id, t: t0 + i * 3300, dur: x.min * 60, rw: x.winA === aRad ? 1 : 0, r: rad, d: dire, lg: LID.get(s.league), sid: +s.id.slice(1), st: { 3: 1, 5: 2, 2: 3, 1: 0 }[s.bo] ?? 1, pl, site: true });
  });
}
const G = [...LOCAL, ...extraG].sort((a, b) => a.t - b.t);
const F1 = Date.parse("2026-12-15T00:00:00Z") / 1000;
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
function bootDiff(a, b, seed = 20261214, B = 2000) { const R = rng(seed), n = a.length, d = a.map((x, i) => x - b[i]), m = d.reduce((s, x) => s + x, 0) / n, bs = [];
  for (let k = 0; k < B; k++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(R() * n)]; bs.push(s / n); } bs.sort((x, y) => x - y);
  return { meanLogLikGain: r4(m), ci95: [r4(bs[Math.floor(0.025 * B)]), r4(bs[Math.floor(0.975 * B)])] }; }

// ================= round 2: tier-aware series models =================
// P = { a, b, aT, bT (tier-1 a/b, null = shared), sig, sigT (tier-1 sigma, null = shared), del }
const rowP = (r, P) => ({ a: r.t1 && P.aT != null ? P.aT : P.a, b: r.t1 && P.bT != null ? P.bT : P.b, sig: r.t1 && P.sigT != null ? P.sigT : P.sig, del: P.del });
const nllT = (rows, P) => rows.reduce((a, r) => a - Math.log(clp(dist(r.Lpre, r.bo, rowP(r, P)).get(`${r.wa}-${r.wb}`) || 1e-9)), 0) / rows.length;
const llVec = (rows, P) => rows.map((r) => Math.log(clp(dist(r.Lpre, r.bo, rowP(r, P)).get(`${r.wa}-${r.wb}`) || 1e-9)));
const FRESH = (r) => r.t >= W1 && r.t < F1;
const oldRows = ROWS.filter(OLDW), newRows = ROWS.filter(NEW), freshRows = ROWS.filter(FRESH);
const T70 = { a: 0, b: 1, aT: null, bT: null, sig: 0, sigT: null, del: logit(0.57) };

const SPECS = [{ id: "t70_fixed", fixed: T70 }];
const LENS = [180, 365];
for (const len of LENS) {
  for (const sig of [0, 0.4, 0.6, 0.8, 1.0, 1.2]) for (const del of [0, 0.1, 0.2]) {
    SPECS.push({ id: `pooled_sig${sig}_del${del}_L${len}`, len, sig, sigT: null, del, tierAB: false });
    SPECS.push({ id: `pooledSig_tierAB_sig${sig}_del${del}_L${len}`, len, sig, sigT: null, del, tierAB: true });
  }
  for (const sigT of [0, 0.3, 0.6]) for (const sig of [0.6, 0.8, 1.0, 1.2]) for (const del of [0, 0.1, 0.2]) {
    SPECS.push({ id: `tierSig_T${sigT}_N${sig}_del${del}_L${len}`, len, sig, sigT, del, tierAB: false });
    SPECS.push({ id: `tierSig_tierAB_T${sigT}_N${sig}_del${del}_L${len}`, len, sig, sigT, del, tierAB: true });
  }
}
function fitSpec(sp, end) {
  if (sp.fixed) return sp.fixed;
  const R = ROWS.filter((r) => r.t >= end - sp.len * DAY && r.t < end);
  const mk = (x) => ({ a: x[0], b: x[1], aT: sp.tierAB ? x[2] : null, bT: sp.tierAB ? x[3] : null, sig: sp.sig, sigT: sp.sigT, del: sp.del });
  const x0 = sp.tierAB ? [0, 1, 0, 1] : [0, 1], st = sp.tierAB ? [0.1, 0.3, 0.1, 0.3] : [0.1, 0.3];
  return mk(nelder((x) => nllT(R, mk(x)), x0, st, sp.tierAB ? 250 : 150).x);
}
const SW = SPECS.map((sp) => { const P = fitSpec(sp, W0); return { sp, olderNLL: nllT(oldRows, P), olderT1NLL: nllT(oldRows.filter((r) => r.t1), P) }; }).sort((a, b) => a.olderNLL - b.olderNLL);
const ref70 = { newer: llVec(newRows, T70), fresh: llVec(freshRows, T70) };
const rp = (P) => Object.fromEntries(Object.entries(P).map(([k, v]) => [k, v == null ? null : r4(v)]));
const judge = (v, rank) => { const P = fitSpec(v.sp, CUT), ln = llVec(newRows, P), lf = llVec(freshRows, P), nT = newRows.filter((r) => r.t1), fT = freshRows.filter((r) => r.t1);
  return { rank, id: v.sp.id, olderNLL: r4(v.olderNLL), olderT1NLL: r4(v.olderT1NLL), paramsRefit: rp(P),
    newer: { n: newRows.length, nll: r4(-ln.reduce((a, x) => a + x, 0) / ln.length), gainVsT70: bootDiff(ln, ref70.newer), t1n: nT.length, t1GainVsT70: bootDiff(llVec(nT, P), llVec(nT, T70)) },
    fresh: { n: freshRows.length, nll: r4(-lf.reduce((a, x) => a + x, 0) / Math.max(1, lf.length)), gainVsT70: bootDiff(lf, ref70.fresh), t1n: fT.length, t1GainVsT70: fT.length ? bootDiff(llVec(fT, P), llVec(fT, T70)) : null } }; };
const named = (id) => { const i = SW.findIndex((v) => v.sp.id === id); return i < 0 ? null : judge(SW[i], i + 1); };
// tier-1 sweep and underdog-map observed vs models (older fit range, bo3), to see where tier-1 sigma ~ 0 comes from
const tierCheck = (P) => Object.fromEntries([["t1", true], ["nonT1", false]].map(([k, t]) => { const R = ROWS.filter((r) => r.t >= FIT0 && r.t < CUT && r.bo === 3 && !!r.t1 === t);
  let sw = 0; for (const r of R) { const d = dist(r.Lpre, 3, rowP(r, P)); sw += (d.get("2-0") || 0) + (d.get("0-2") || 0); }
  const ob = R.filter((r) => r.games.length === 2).length; return [k, { series: R.length, observedSweep: r3(ob / R.length), observedWilson95: wilson(ob, R.length), modelSweep: r3(sw / R.length) }]; }));
const best = SW[0], bestP = fitSpec(best.sp, CUT);
const OUT = {
  meta: { script: "scripts/dota2/bs2r2-d03-tier-shock.mjs", run: "node scripts/dota2/bs2r2-d03-tier-shock.mjs", cut: new Date(CUT * 1000).toISOString(), window: `${FROM}..2026-11-29, fresh 2026-11-30..2026-12-14`,
    seriesOlderWindow: oldRows.length, olderT1: oldRows.filter((r) => r.t1).length, seriesNewer: newRows.length, newerT1: newRows.filter((r) => r.t1).length, seriesFresh: freshRows.length, freshT1: freshRows.filter((r) => r.t1).length,
    siteGamesAdded: extraG.length, variants: SW.length, rule: "fit [W0-len,W0) -> score older window -> choose min older NLL -> refit [CUT-len,CUT) -> judge newer and fresh once", seed: 20261214 },
  top4: SW.slice(0, 4).map((v, i) => judge(v, i + 1)),
  references: { t70_fixed: named("t70_fixed"), d09_like_pooled_sig1_del0_L365: named("pooled_sig1_del0_L365"), d03r1_best_like_pooled_sig0_del0_2_L180: named("pooled_sig0_del0.2_L180"),
    bestTierSigmaVariant: (() => { const i = SW.findIndex((v) => v.sp.sigT != null); return judge(SW[i], i + 1); })() },
  bestTierSigmaOnOlderT1Only: (() => { const T = SW.filter((v) => v.sp.sigT != null).sort((a, b) => a.olderT1NLL - b.olderT1NLL)[0], Pd = SW.filter((v) => v.sp.sigT == null && !v.sp.fixed).sort((a, b) => a.olderT1NLL - b.olderT1NLL)[0]; return { tier: { id: T.sp.id, olderT1NLL: r4(T.olderT1NLL) }, pooled: { id: Pd.sp.id, olderT1NLL: r4(Pd.olderT1NLL) } }; })(),
  sweepByTierOlderFit: { best: tierCheck(bestP), t70: tierCheck(T70) },
  olderNLLspread: { best: r4(SW[0].olderNLL), fifth: r4(SW[4].olderNLL), median: r4(SW[Math.floor(SW.length / 2)].olderNLL) },
};
fs.writeFileSync(path.join(D, "bs2r2-d03-tier-shock.json"), JSON.stringify(OUT, null, 1));
console.log("written", SW.length);
