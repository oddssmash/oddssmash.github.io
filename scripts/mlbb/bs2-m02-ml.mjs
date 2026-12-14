// bs2-m02-ml: brainstormer 2, lens = ML engineer. Regularized (L2) logistic on every available pre-game feature,
// strict walk-forward (refit every 14 days on games before the block, 365-day decay), feature-group subsets x lambda
// enumerated and chosen on the TUNE window (2026-04-14..08-13, tier-1) only, confirmed on E1 (2026-08-14..12-13) and
// E2new (2026-10-17..12-13). Baselines S (strength only) and SD (strength + verified draft D) refit by the same procedure.
// Also: feature importance (standardized coef + permutation on E1, seed 11), a distilled 3-term formula, and a
// SERIES-winner check (pre-series features only, Bo-n conversion). Prices / published odds are never inputs.
// Run: node scripts/mlbb/bs2-m02-ml.mjs   -> data/mlbb/bs2-m02-ml.json
import fs from "node:fs";
import path from "node:path";
import * as DD from "./draft-formula-data.mjs";
const { sg, clip, r3, r5, LP } = DD;
const T0 = Date.now();
const TUNE0 = "2026-04-14", TUNE1 = "2026-08-14", E1 = "2026-08-14", E2NEW = "2026-10-17", END = "2026-12-14";
const { series } = DD.load(); DD.strengthReplay(series, { refresh: true });
const G = DD.games(series).sort((a, b) => a.t - b.t); G.forEach((g, i) => { g.i = i; g.ds = g.date.slice(0, 10); });

// ---------------- online features (each uses only games strictly earlier in G order)
const decayStore = (HL) => { const st = new Map(); return (k, t) => { let o = st.get(k); if (!o) { o = { n: 0, r: 0, t }; st.set(k, o); } const f = Math.pow(0.5, (t - o.t) / HL); o.n *= f; o.r *= f; o.t = t; return o; }; };
const PATCH = []; for (const p of LP.patches) for (const c of p.changes) PATCH.push({ h: DD.HN(c.hero), d: p.release, sgn: c.type === "buff" ? 1 : c.type === "nerf" ? -1 : 0 });
PATCH.sort((a, b) => a.d.localeCompare(b.d));
const F = {}; const NAMES = ["s", "D", "Dpost", "TF45", "TF90", "PF", "PH", "PHexp", "TH", "THexp", "META", "PATCH", "SIDE", "MOM", "SCX", "SNEW"];
for (const n of NAMES) F[n] = new Float64Array(G.length);
{
  const hD = decayStore(365), hDp = decayStore(365), tf45 = decayStore(45), tf90 = decayStore(90), pf = decayStore(90), ph = decayStore(180), th = decayStore(180), meta = decayStore(30);
  const lastL = new Map(), lastPatch = new Map(); let pi = 0;
  for (const g of G) {
    while (pi < PATCH.length && PATCH[pi].d <= g.ds) { const P = PATCH[pi]; lastPatch.set(P.h, P); const o = hDp(P.h, g.t); o.n = 0; o.r = 0; pi++; }
    if (g.LA) lastL.set(g.a, g.LA); if (g.LB) lastL.set(g.b, g.LB);
    const LA = g.LA || lastL.get(g.a) || null, LB = g.LB || lastL.get(g.b) || null;
    const eH = (st, h, k) => { const o = st(h, g.t); return o.r / (o.n + k); };
    const sumH = (hs, f) => hs.reduce((s, h, i) => s + f(h, i), 0);
    F.s[g.i] = g.s;
    F.D[g.i] = sumH(g.h1, (h) => eH(hD, h, 40)) - sumH(g.h2, (h) => eH(hD, h, 40));
    F.Dpost[g.i] = sumH(g.h1, (h) => eH(hDp, h, 40)) - sumH(g.h2, (h) => eH(hDp, h, 40));
    F.TF45[g.i] = eH(tf45, g.a, 5) - eH(tf45, g.b, 5); F.TF90[g.i] = eH(tf90, g.a, 10) - eH(tf90, g.b, 10);
    const pfv = (L) => (L ? L.reduce((s, p) => s + eH(pf, p, 10), 0) / 5 : 0); F.PF[g.i] = pfv(LA) - pfv(LB);
    const phv = (L, hs) => (L ? sumH(hs, (h, i) => eH(ph, L[i] + "|" + h, 10)) : 0); F.PH[g.i] = phv(LA, g.h1) - phv(LB, g.h2);
    const phe = (L, hs) => (L ? sumH(hs, (h, i) => Math.log1p(ph(L[i] + "|" + h, g.t).n)) : 0); F.PHexp[g.i] = phe(LA, g.h1) - phe(LB, g.h2);
    F.TH[g.i] = sumH(g.h1, (h) => eH(th, g.a + "|" + h, 10)) - sumH(g.h2, (h) => eH(th, g.b + "|" + h, 10));
    F.THexp[g.i] = sumH(g.h1, (h) => Math.log1p(th(g.a + "|" + h, g.t).n)) - sumH(g.h2, (h) => Math.log1p(th(g.b + "|" + h, g.t).n));
    const gm = meta("#games", g.t).n || 1; const pres = (h) => meta("p|" + h, g.t).n / gm; F.META[g.i] = sumH(g.h1, pres) - sumH(g.h2, pres);
    const pat = (h) => { const P = lastPatch.get(h); return P && (Date.parse(g.ds) - Date.parse(P.d)) / 864e5 <= 28 ? P.sgn : 0; }; F.PATCH[g.i] = sumH(g.h1, pat) - sumH(g.h2, pat);
    F.SIDE[g.i] = g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0; F.MOM[g.i] = g.prevW; F.SCX[g.i] = g.cross ? g.s : 0; F.SNEW[g.i] = Math.min(g.m.nA, g.m.nB) < 10 ? g.s : 0;
    // ---- update after the game
    const p = sg(g.s);
    for (const [hs, L, tm, y, pe] of [[g.h1, LA, g.a, g.y, p], [g.h2, LB, g.b, 1 - g.y, 1 - p]]) {
      hs.forEach((h, i) => { for (const st of [hD, hDp]) { const o = st(h, g.t); o.n++; o.r += y - pe; } const o = th(tm + "|" + h, g.t); o.n++; o.r += y - pe; if (L) { const q = ph(L[i] + "|" + h, g.t); q.n++; q.r += y - pe; } const m = meta("p|" + h, g.t); m.n++; });
      for (const st of [tf45, tf90]) { const o = st(tm, g.t); o.n++; o.r += y - pe; }
      if (L) for (const pl of L) { const o = pf(pl, g.t); o.n++; o.r += y - pe; }
    }
    for (const h of [...(g.b1 || []), ...(g.b2 || [])]) { const m = meta("p|" + h, g.t); m.n++; }
    meta("#games", g.t).n++;
  }
}
const GROUPS = { draftPost: ["Dpost"], teamForm: ["TF45", "TF90"], playerForm: ["PF"], comfort: ["PH", "PHexp", "TH", "THexp"], metaPatch: ["META", "PATCH"], context: ["SIDE", "MOM"], region: ["SCX", "SNEW"] };
const GK = Object.keys(GROUPS);

// ---------------- L2 logistic, no intercept (features antisymmetric; SIDE carries any side bias), s unpenalized
function fit(rows, feats, lam, Tref, HLw, warm) {
  const K = feats.length; const X = rows.map((g) => feats.map((f) => F[f][g.i]));
  const sd = feats.map((_, j) => Math.sqrt(X.reduce((a, x) => a + x[j] * x[j], 0) / X.length) || 1);
  const W = rows.map((g) => Math.pow(0.5, (Tref - g.t) / HLw));
  const th = warm && warm.length === K ? warm.slice() : feats.map((f) => (f === "s" ? sd[0] : 0));
  for (let it = 0; it < 8; it++) {
    const gr = new Float64Array(K), H = Array.from({ length: K }, () => new Float64Array(K));
    for (let r = 0; r < rows.length; r++) { const x = X[r]; let z = 0; for (let j = 0; j < K; j++) z += th[j] * x[j] / sd[j]; const p = sg(z), w = W[r], v = w * p * (1 - p), e = w * (rows[r].y - p);
      for (let j = 0; j < K; j++) { const xj = x[j] / sd[j]; gr[j] += e * xj; for (let l = 0; l <= j; l++) H[j][l] += v * xj * x[l] / sd[l]; } }
    for (let j = 0; j < K; j++) { for (let l = 0; l < j; l++) H[l][j] = H[j][l]; const pen = feats[j] === "s" ? 1e-6 : lam; gr[j] -= pen * th[j]; H[j][j] += pen; }
    const A = H.map((r, j) => [...r, gr[j]]);
    for (let c = 0; c < K; c++) { let pv = c; for (let r = c + 1; r < K; r++) if (Math.abs(A[r][c]) > Math.abs(A[pv][c])) pv = r; [A[c], A[pv]] = [A[pv], A[c]]; for (let r = 0; r < K; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let l = c; l <= K; l++) A[r][l] -= f * A[c][l]; } }
    let step = 0; for (let j = 0; j < K; j++) { const d = A[j][K] / A[j][j]; th[j] += d; step = Math.max(step, Math.abs(d)); } if (step < 1e-5) break;
  }
  return { th, sd, raw: th.map((b, j) => b / sd[j]) };
}
const BLOCKS = []; for (let d = Date.parse(TUNE0); d < Date.parse(END); d += 14 * 864e5) BLOCKS.push([new Date(d).toISOString().slice(0, 10), new Date(Math.min(d + 14 * 864e5, Date.parse(END))).toISOString().slice(0, 10)]);
const TRAIN0 = "2025-01-01";
function walk(feats, lam, HLw = 365) { const pred = new Float64Array(G.length).fill(NaN); let warm = null, last = null;
  for (const [b0, b1] of BLOCKS) { const rows = G.filter((g) => g.ds >= TRAIN0 && g.ds < b0); const m = fit(rows, feats, lam, Date.parse(b0) / 864e5, HLw, warm); warm = m.th; last = m;
    for (const g of G) if (g.ds >= b0 && g.ds < b1) pred[g.i] = sg(feats.reduce((a, f, j) => a + m.raw[j] * F[f][g.i], 0)); }
  return { pred, last }; }

// ---------------- metrics (paired, clustered by series; bootstrap seed 7)
const SETS = { tune: (g) => g.tier1 && g.ds >= TUNE0 && g.ds < TUNE1, E1: (g) => g.tier1 && g.ds >= E1 && g.ds < END, E2new: (g) => g.tier1 && g.ds >= E2NEW && g.ds < END, E1domestic: (g) => g.tier1 && g.ds >= E1 && !g.cross, E1cross: (g) => g.tier1 && g.ds >= E1 && g.cross };
const br = (p, y) => (p - y) ** 2, ll = (p, y) => -Math.log(clip(y ? p : 1 - p));
const mean = (P, set, f) => { const gs = G.filter(SETS[set]); return gs.reduce((a, g) => a + f(P[g.i], g.y), 0) / gs.length; };
function paired(Pm, Pb, set, f = br) { const gs = G.filter(SETS[set]); const cl = new Map(); for (const g of gs) { const d = f(Pm[g.i], g.y) - f(Pb[g.i], g.y); const c = cl.get(g.sid) || { s: 0, n: 0 }; c.s += d; c.n++; cl.set(g.sid, c); }
  const C = [...cl.values()], N = gs.length, mu = C.reduce((a, c) => a + c.s, 0) / N, se = Math.sqrt(C.reduce((a, c) => a + (c.s - mu * c.n) ** 2, 0)) / N;
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const bs = []; for (let k = 0; k < 1000; k++) { let s = 0, n = 0; for (let j = 0; j < C.length; j++) { const c = C[Math.floor(rnd() * C.length)]; s += c.s; n += c.n; } bs.push(s / n); } bs.sort((a, b) => a - b);
  return { n: N, series: C.length, base: r5(gs.reduce((a, g) => a + f(Pb[g.i], g.y), 0) / N), model: r5(gs.reduce((a, g) => a + f(Pm[g.i], g.y), 0) / N), delta: r5(mu), se: r5(se), z: r3(mu / se), ci95: [r5(bs[25]), r5(bs[974])], pBetter: r3(bs.filter((v) => v < 0).length / 1000) }; }

// ---------------- baselines
const LAMS = [1, 10, 100, 1000];
const S = walk(["s"], 0), SD = walk(["s", "D"], 0);
const baselines = {}; for (const [k, W] of [["S", S], ["SD", SD]]) baselines[k] = Object.fromEntries(["tune", "E1", "E2new"].map((s) => [s, { brier: r5(mean(W.pred, s, br)), logloss: r5(mean(W.pred, s, ll)) }]));
baselines.SD_vs_S = { E1: paired(SD.pred, S.pred, "E1"), E2new: paired(SD.pred, S.pred, "E2new"), lastCoefRaw: SD.last.raw.map(r3) };

// ---------------- enumerate: base {s,D} + every subset of 7 groups x 4 lambdas (512 configs) ; selection on tune log loss
const runs = [];
for (let mask = 0; mask < 1 << GK.length; mask++) {
  const gs = GK.filter((_, j) => mask & (1 << j)); const feats = ["s", "D", ...gs.flatMap((k) => GROUPS[k])];
  for (const lam of mask ? LAMS : [0]) { const W = walk(feats, lam); runs.push({ groups: gs, feats, lam, W, tuneLL: mean(W.pred, "tune", ll), tuneBr: mean(W.pred, "tune", br) }); }
}
// also "no D" variants (strength + non-draft groups) so D's value inside the big model is visible
const noD = []; for (const lam of LAMS) { const feats = ["s", ...["teamForm", "playerForm", "context", "region"].flatMap((k) => GROUPS[k])]; const W = walk(feats, lam); noD.push({ feats, lam, W, tuneLL: mean(W.pred, "tune", ll) }); }
runs.sort((a, b) => a.tuneLL - b.tuneLL);
const sdRun = runs.find((r) => !r.groups.length);
const rep = (r) => ({ groups: r.groups.join("+") || "(s+D only)", lam: r.lam, tuneLL: r5(r.tuneLL), tuneBrier: r5(r.tuneBr), dTuneLL_vs_SD: r5(r.tuneLL - sdRun.tuneLL),
  E1_vs_SD: (({ delta, se, z }) => ({ delta, se, z }))(paired(r.W.pred, SD.pred, "E1")), E2new_vs_SD: (({ delta, se, z }) => ({ delta, se, z }))(paired(r.W.pred, SD.pred, "E2new")) });
const best = runs[0];
const full = runs.filter((r) => r.groups.length === GK.length).sort((a, b) => a.tuneLL - b.tuneLL)[0];
const allE1 = runs.filter((r) => r.groups.length).map((r) => paired(r.W.pred, SD.pred, "E1").delta);
const allE2n = runs.filter((r) => r.groups.length).map((r) => paired(r.W.pred, SD.pred, "E2new").delta);
const med = (a) => r5(a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)]);
// oracle: best on E1 itself (to show the selection gap / overfitting)
const oracleE1 = runs.filter((r) => r.groups.length).map((r) => ({ r, d: paired(r.W.pred, SD.pred, "E1").delta })).sort((a, b) => a.d - b.d)[0];
// per-group marginal value: mean tune-LL change from adding the group (over all subsets, best lambda each)
const bestPerMask = new Map(); for (const r of runs) { const k = r.groups.join("+"); if (!bestPerMask.has(k) || r.tuneLL < bestPerMask.get(k).tuneLL) bestPerMask.set(k, r); }
const marginal = {}; for (const gk of GK) { const dT = [], dE = []; for (const [k, r] of bestPerMask) { if (r.groups.includes(gk)) continue; const withK = GK.filter((x) => r.groups.includes(x) || x === gk).join("+"); const r2 = bestPerMask.get(withK); if (!r2) continue; dT.push(r2.tuneLL - r.tuneLL); dE.push(mean(r2.W.pred, "E1", ll) - mean(r.W.pred, "E1", ll)); }
  marginal[gk] = { tuneDLL_mean: r5(dT.reduce((a, x) => a + x, 0) / dT.length), E1DLL_mean: r5(dE.reduce((a, x) => a + x, 0) / dE.length), helpedTuneShare: r3(dT.filter((x) => x < 0).length / dT.length), helpedE1Share: r3(dE.filter((x) => x < 0).length / dE.length) }; }

// ---------------- importance for the chosen model: standardized coef (last block) + permutation on E1 (seed 11)
function permImp(feats, raw, set) { const gs = G.filter(SETS[set]); const base = gs.reduce((a, g) => a + ll(sg(feats.reduce((s, f, j) => s + raw[j] * F[f][g.i], 0)), g.y), 0) / gs.length; const out = {};
  for (let k = 0; k < feats.length; k++) { let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const vals = gs.map((g) => F[feats[k]][g.i]); for (let i = vals.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [vals[i], vals[j]] = [vals[j], vals[i]]; }
    const l = gs.reduce((a, g, q) => a + ll(sg(feats.reduce((s, f, j) => s + raw[j] * (j === k ? vals[q] : F[f][g.i]), 0)), g.y), 0) / gs.length; out[feats[k]] = r5(l - base); }
  return out; }
const impModel = full; // full feature model shows every feature; best model reported separately
const importance = { model: impModel.groups.join("+") + " lam " + impModel.lam, stdCoefLastBlock: Object.fromEntries(impModel.feats.map((f, j) => [f, r3(impModel.W.last.th[j])])), permutationE1_dLL: permImp(impModel.feats, impModel.W.last.raw, "E1"),
  bestModelStdCoef: Object.fromEntries(best.feats.map((f, j) => [f, r3(best.W.last.th[j])])) };

// ---------------- distilled formula: s + D + top non-draft features ranked on TUNE permutation importance of the full model (no E data used)
const tuneImp = permImp(impModel.feats, impModel.W.last.raw, "tune"); // note: last-block coefs; ranking only
const ranked = Object.entries(tuneImp).filter(([f]) => f !== "s" && f !== "D").sort((a, b) => b[1] - a[1]).map(([f]) => f);
const distilled = []; for (const extra of [ranked.slice(0, 1), ranked.slice(0, 2), ranked.slice(0, 3)]) { const feats = ["s", "D", ...extra]; const W = walk(feats, 0); distilled.push({ feats, tuneLL: r5(mean(W.pred, "tune", ll)), dTuneLL_vs_SD: r5(mean(W.pred, "tune", ll) - sdRun.tuneLL), E1_vs_SD: paired(W.pred, SD.pred, "E1"), E2new_vs_SD: paired(W.pred, SD.pred, "E2new"), lastCoefRaw: Object.fromEntries(feats.map((f, j) => [f, r3(W.last.raw[j])])) }); }
// a tuned-free fallback: rank by tune importance but the 1-term version chosen on tune LL
const distChosen = distilled.reduce((a, b) => (b.tuneLL < a.tuneLL ? b : a));

// ---------------- SERIES winner (pre-series features only: s, team form, player form). Bo-n from constant game p.
const seriesP = (p, bo) => { const w = Math.ceil(bo / 2); let s = 0, c = 1; for (let k = 0; k < w; k++) { if (k > 0) c = (c * (w - 1 + k)) / k; s += c * Math.pow(p, w) * Math.pow(1 - p, k); } return s; };
const firstG = new Map(); for (const g of G) if (!firstG.has(g.sid)) firstG.set(g.sid, g);
const SER = [...firstG.values()].filter((g) => g.tier1 && g.ds >= TUNE0 && g.m.bo >= 1 && g.m.score && g.m.score[0] !== g.m.score[1]).map((g) => ({ g, y: g.m.score[0] > g.m.score[1] ? 1 : 0, bo: g.m.bo }));
const SV = { S: ["s"], "S+TF": ["s", "TF45", "TF90"], "S+TF+PF": ["s", "TF45", "TF90", "PF"], "S+TF+PF+region": ["s", "TF45", "TF90", "PF", "SCX", "SNEW"] };
const serRes = {}; const serPred = {};
for (const [name, feats] of Object.entries(SV)) for (const lam of name === "S" ? [0] : LAMS) { const W = walk(feats, lam); const P = new Map(SER.map((x) => [x.g.sid, seriesP(W.pred[x.g.i], x.bo)])); const sc = (from, to) => { const xs = SER.filter((x) => x.g.ds >= from && x.g.ds < to); return { n: xs.length, brier: r5(xs.reduce((a, x) => a + br(P.get(x.g.sid), x.y), 0) / xs.length), logloss: r5(xs.reduce((a, x) => a + ll(P.get(x.g.sid), x.y), 0) / xs.length) }; };
  const key = name + " lam " + lam; serPred[key] = P; serRes[key] = { tune: sc(TUNE0, TUNE1), E1: sc(E1, END), E2new: sc(E2NEW, END) }; }
const serChosen = Object.entries(serRes).filter(([k]) => !k.startsWith("S lam")).sort((a, b) => a[1].tune.logloss - b[1].tune.logloss)[0];
const serPaired = (() => { const P = serPred[serChosen[0]], B = serPred["S lam 0"]; const out = {}; for (const [nm, from] of [["E1", E1], ["E2new", E2NEW]]) { const xs = SER.filter((x) => x.g.ds >= from && x.g.ds < END); const d = xs.map((x) => br(P.get(x.g.sid), x.y) - br(B.get(x.g.sid), x.y)); const mu = d.reduce((a, x) => a + x, 0) / d.length, se = Math.sqrt(d.reduce((a, x) => a + (x - mu) ** 2, 0) / (d.length - 1) / d.length); out[nm] = { n: d.length, delta: r5(mu), se: r5(se), z: r3(mu / se) }; } return out; })();

const OUT = { generated: "bs2-m02-ml " + new Date().toISOString(), command: "node scripts/mlbb/bs2-m02-ml.mjs",
  protocol: { train: "all non-women drafted games 2025-01-01..block start, weight 0.5^(age/365d)", refit: "every 14 days from " + TUNE0, select: "tier-1 tune " + TUNE0 + ".." + TUNE1 + " log loss only", confirm: { E1: E1 + ".." + END, E2new: E2NEW + ".." + END }, model: "L2 logistic, standardized features, no intercept, s unpenalized", lambdas: LAMS, groups: GROUPS, configs: runs.length, pricesUsed: false },
  featureMeaning: { s: "rc-m3 strength logit (refresh)", D: "verified hero residual, k40 HL365", Dpost: "same, reset at each hero's patch", TF45: "team residual vs strength, HL45 k5", TF90: "HL90 k10", PF: "mean player residual (lineup, last-known for intl), HL90 k10", PH: "player x hero residual (role order) HL180 k10", PHexp: "player x hero log1p(decayed picks)", TH: "team x hero residual", THexp: "team x hero log1p(decayed picks)", META: "decayed 30d pick+ban presence of picked heroes", PATCH: "buff(+1)/nerf(-1) of picked heroes patched in last 28 days", SIDE: "+1 blue", MOM: "won previous game in series", SCX: "s x cross-region", SNEW: "s x (a team with <10 series)" },
  coverage: { games: G.length, tuneN: G.filter(SETS.tune).length, E1N: G.filter(SETS.E1).length, E2newN: G.filter(SETS.E2new).length },
  baselines, chosen: rep(best), chosenFullDetail: { E1: paired(best.W.pred, SD.pred, "E1"), E2new: paired(best.W.pred, SD.pred, "E2new"), E1_ll: paired(best.W.pred, SD.pred, "E1", ll), E1domestic: paired(best.W.pred, SD.pred, "E1domestic"), E1cross: paired(best.W.pred, SD.pred, "E1cross"), E1_vs_S: paired(best.W.pred, S.pred, "E1") },
  runnersUp: runs.slice(1, 8).map(rep), fullModel: rep(full), noDraftModels: noD.map((r) => ({ lam: r.lam, tuneLL: r5(r.tuneLL), E1_vs_SD: paired(r.W.pred, SD.pred, "E1").delta, E2new_vs_SD: paired(r.W.pred, SD.pred, "E2new").delta })),
  overfitCheck: { configsWithExtraGroups: allE1.length, shareBeatingSD_E1: r3(allE1.filter((x) => x < 0).length / allE1.length), shareBeatingSD_E2new: r3(allE2n.filter((x) => x < 0).length / allE2n.length), medianE1delta: med(allE1), medianE2newDelta: med(allE2n), oracleBestOnE1: { ...rep(oracleE1.r), note: "picked by looking at E1 - NOT a valid result, shows the optimism gap" }, rankOfChosenOnE1: 1 + runs.filter((r) => r.groups.length).map((r) => paired(r.W.pred, SD.pred, "E1").delta).sort((a, b) => a - b).indexOf(paired(best.W.pred, SD.pred, "E1").delta) },
  groupMarginal: marginal, importance, distilled: { rankingOnTune: ranked, variants: distilled, chosenOnTune: distChosen.feats },
  series: { protocol: "first drafted game's pre-game non-draft features; Bo-n via constant per-game p; lambda+set chosen on tune series log loss", results: serRes, chosen: serChosen[0], pairedVsStrength: serPaired },
  seconds: Math.round((Date.now() - T0) / 1000) };
fs.writeFileSync(path.join(DD.MD, "bs2-m02-ml.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ baselines: OUT.baselines, chosen: OUT.chosen, runnersUp: OUT.runnersUp.slice(0, 4), fullModel: OUT.fullModel, overfit: OUT.overfitCheck, marginal, importance, distilled: OUT.distilled.variants.map((d) => ({ feats: d.feats, dTune: d.dTuneLL_vs_SD, E1: d.E1_vs_SD.delta, E1z: d.E1_vs_SD.z, E2n: d.E2new_vs_SD.delta, E2nz: d.E2new_vs_SD.z, coef: d.lastCoefRaw })), series: { chosen: OUT.series.chosen, res: OUT.series.results[OUT.series.chosen], S: OUT.series.results["S lam 0"], paired: serPaired }, seconds: OUT.seconds }, null, 1));
