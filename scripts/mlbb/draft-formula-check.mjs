// draft-formula-check: focused, transparent re-test of the one family that beat strength in draft-formula.mjs
// (D1 "online strength-adjusted hero residual"), as a 2-parameter formula ready to implement:
//   e_h   = R_h / (N_h + k)       R_h = decayed sum over h's picks of (won - p_strength), N_h = decayed picks (half-life HL days)
//   D     = sum_{h in A} e_h - sum_{h in B} e_h
//   p(A)  = sigmoid(a * s + b * D)  s = strength logit (rc-m3 replay, per-game refresh); a, b refit weekly with 365-day decay
// Variants (k, HL, patch reset, role-specific, residual base) are chosen on 2026-04-14..08-13 ONLY; every variant is also
// reported on the evaluation periods so the choice can be seen not to be cherry-picked. Writes data/mlbb/draft-formula-check.json.
// Run: node scripts/mlbb/draft-formula-check.mjs
import fs from "node:fs";
import path from "node:path";
import * as D from "./draft-formula-data.mjs";
const { sg, logit, clip, r3, r5, LP, NAME } = D;
const TUNE0 = "2026-04-14", TUNE1 = "2026-08-14", E1 = "2026-08-14", E2 = "2026-09-14", END = "2026-12-14";
const { series } = D.load();
D.strengthReplay(series, { refresh: true }); const G = D.games(series).sort((a, b) => a.t - b.t); G.forEach((g, i) => { g.i = i; g.ds = g.date.slice(0, 10); });
const sOld = new Map(); D.strengthReplay(series, {}); for (const g of D.games(series)) sOld.set(g.sid + "#" + g.n, g.s); G.forEach((g) => { g.sOld = sOld.get(g.sid + "#" + g.n); });
const PATCH = []; for (const p of LP.patches) for (const c of p.changes) PATCH.push({ h: D.HN(c.hero), d: p.release });

function draftScore(V) { // returns Float64Array D per game (strictly-before information)
  const st = new Map(), out = new Float64Array(G.length); let pi = 0; const P = PATCH.slice().sort((a, b) => a.d.localeCompare(b.d));
  const get = (k, t) => { let o = st.get(k); if (!o) { o = { n: 0, r: 0, t }; st.set(k, o); } const f = Math.pow(0.5, (t - o.t) / V.HL); o.n *= f; o.r *= f; o.t = t; return o; };
  for (const g of G) {
    while (pi < P.length && P[pi].d <= g.ds) { if (V.patchKeep < 1) for (const [k, o] of st) if (k.split("#")[0] === P[pi].h) { o.n *= V.patchKeep; o.r *= V.patchKeep; } pi++; }
    const kk = (h, i) => (V.role ? h + "#" + i : h);
    const e = (h, i) => { const o = get(kk(h, i), g.t); if (!V.role) return o.r / (o.n + V.k); const b = get("~" + h, g.t), base = b.r / (b.n + V.k); return (o.r + V.k * base) / (o.n + V.k); };
    out[g.i] = g.h1.reduce((s, h, i) => s + e(h, i), 0) - g.h2.reduce((s, h, i) => s + e(h, i), 0);
    const p = sg(V.resBase === "old" ? g.sOld : g.s);
    for (const [hs, y, pe] of [[g.h1, g.y, p], [g.h2, 1 - g.y, 1 - p]]) hs.forEach((h, i) => { const o = get(kk(h, i), g.t); o.n++; o.r += y - pe; if (V.role) { const b = get("~" + h, g.t); b.n++; b.r += y - pe; } });
  }
  return out;
}
// weekly walk-forward 2-parameter logistic (Newton), training 2025-01-01..block start, weight 0.5^(age/365)
const BLOCKS = []; for (let d = Date.parse(TUNE0); d < Date.parse(END); d += 7 * 864e5) BLOCKS.push([new Date(d).toISOString().slice(0, 10), new Date(Math.min(d + 7 * 864e5, Date.parse(END))).toISOString().slice(0, 10)]);
function fit2(rows, Tref, useD) { let a = 1, b = 0; for (let it = 0; it < 30; it++) { let g0 = 0, g1 = 0, h00 = 1e-6, h01 = 0, h11 = 1e-6 + 1e-3; for (const [s, d, y, t] of rows) { const w = Math.pow(0.5, (Tref - t) / 365), p = sg(a * s + b * d), v = w * p * (1 - p); g0 += w * (y - p) * s; h00 += v * s * s; if (useD) { g1 += w * (y - p) * d; h01 += v * s * d; h11 += v * d * d; } } if (!useD) { a += g0 / h00; continue; } const det = h00 * h11 - h01 * h01; a += (h11 * g0 - h01 * g1) / det; b += (h00 * g1 - h01 * g0) / det; } return { a, b }; }
function walk(Dv, useD = true) { const pred = new Map(), coefs = [];
  for (const [b0, b1] of BLOCKS) { const test = G.filter((g) => g.ds >= b0 && g.ds < b1); if (!test.length) continue; const rows = G.filter((g) => g.ds < b0 && g.ds >= "2025-01-01").map((g) => [g.s, Dv ? Dv[g.i] : 0, g.y, g.t]); const c = fit2(rows, Date.parse(b0) / 864e5, useD); coefs.push({ block: b0, a: r3(c.a), b: r3(c.b) }); for (const g of test) pred.set(g.i, sg(c.a * g.s + c.b * (Dv ? Dv[g.i] : 0))); }
  return { pred, coefs }; }
const SETS = { tune: (g) => g.tier1 && g.ds >= TUNE0 && g.ds < TUNE1, E1: (g) => g.tier1 && g.ds >= E1 && g.ds < END, E2: (g) => g.tier1 && g.ds >= E2 && g.ds < END };
const e2 = G.filter(SETS.E2), CUT = e2[Math.floor(e2.length * 0.6)].ds; SETS.E2new = (g) => SETS.E2(g) && g.ds >= CUT; SETS.E2old = (g) => SETS.E2(g) && g.ds < CUT;
SETS.E2cross = (g) => SETS.E2(g) && g.cross; SETS.E2domestic = (g) => SETS.E2(g) && !g.cross; SETS.E2bo1 = (g) => SETS.E2(g) && g.bo === 1;
SETS.E2closeStrength = (g) => SETS.E2(g) && Math.abs(g.s) < 0.4;
const br = (p, y) => (p - y) ** 2, ll = (p, y) => -Math.log(clip(y ? p : 1 - p));
function paired(Pm, Pb, set, f = br) { const gs = G.filter(SETS[set]); const cl = new Map(); for (const g of gs) { const d = f(Pm.get(g.i), g.y) - f(Pb.get(g.i), g.y); const c = cl.get(g.sid) || { s: 0, n: 0 }; c.s += d; c.n++; cl.set(g.sid, c); }
  const C = [...cl.values()], N = gs.length, mean = C.reduce((a, c) => a + c.s, 0) / N, se = Math.sqrt(C.reduce((a, c) => a + (c.s - mean * c.n) ** 2, 0)) / N;
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const bs = []; for (let k = 0; k < 2000; k++) { let s = 0, n = 0; for (let j = 0; j < C.length; j++) { const c = C[Math.floor(rnd() * C.length)]; s += c.s; n += c.n; } bs.push(s / n); } bs.sort((a, b) => a - b);
  const z = mean / se, p2 = 2 * (1 - Phi(Math.abs(z)));
  return { n: N, series: C.length, base: r5(gs.reduce((a, g) => a + f(Pb.get(g.i), g.y), 0) / N), model: r5(gs.reduce((a, g) => a + f(Pm.get(g.i), g.y), 0) / N), delta: r5(mean), se: r5(se), z: r3(z), p2sided: r5(p2), ci95: [r5(bs[50]), r5(bs[1949])], pBetter: r3(bs.filter((v) => v < 0).length / 2000) }; }
function Phi(x) { const t = 1 / (1 + 0.2316419 * x), d = 0.3989423 * Math.exp(-x * x / 2); return 1 - d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); }

const base = walk(null, false).pred;
const grid = []; for (const k of [10, 20, 40]) for (const HL of [90, 180, 365]) for (const patchKeep of [1, 0.5]) for (const role of [false, true]) for (const resBase of ["new", "old"]) grid.push({ k, HL, patchKeep, role, resBase });
const res = []; for (const V of grid) { const Dv = draftScore(V); const W = walk(Dv); res.push({ V, W, Dv, tuneLL: paired(W.pred, base, "tune", ll).delta, E2: paired(W.pred, base, "E2"), E2ll: paired(W.pred, base, "E2", ll).delta, E2new: paired(W.pred, base, "E2new").delta }); }
const best = res.reduce((a, b) => (b.tuneLL < a.tuneLL ? b : a));
const P = best.W.pred;
const sets = ["tune", "E1", "E2", "E2old", "E2new", "E2cross", "E2domestic", "E2bo1", "E2closeStrength"];
const chosen = { variant: best.V, brier: Object.fromEntries(sets.map((s) => [s, paired(P, base, s)])), logloss: Object.fromEntries(sets.map((s) => [s, paired(P, base, s, ll)])) };
// calibration on E2
function calib(Pm, set) { const gs = G.filter(SETS[set]); const bins = [0, 0.2, 0.35, 0.45, 0.55, 0.65, 0.8, 1.0001]; const rows = []; for (let i = 0; i < bins.length - 1; i++) { const x = gs.filter((g) => Pm.get(g.i) >= bins[i] && Pm.get(g.i) < bins[i + 1]); if (x.length) rows.push({ bin: `${bins[i]}-${Math.min(1, bins[i + 1])}`, n: x.length, meanP: r3(x.reduce((a, g) => a + Pm.get(g.i), 0) / x.length), winRate: r3(x.reduce((a, g) => a + g.y, 0) / x.length) }); }
  let a = 0, b = 1; for (let it = 0; it < 50; it++) { let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0; for (const g of gs) { const x = logit(clip(Pm.get(g.i))), p = sg(a + b * x), w = p * (1 - p); g0 += g.y - p; g1 += (g.y - p) * x; h00 += w; h01 += w * x; h11 += w * x * x; } const det = h00 * h11 - h01 * h01; a += (h11 * g0 - h01 * g1) / det; b += (h00 * g1 - h01 * g0) / det; }
  return { n: gs.length, bins: rows, slope: r3(b), intercept: r3(a), ece: r3(rows.reduce((s, r) => s + r.n * Math.abs(r.meanP - r.winRate), 0) / gs.length) }; }
// how big is the draft term? distribution of b*D in E2, and win rate by draft-edge band after strength
const e2g = G.filter(SETS.E2); const last = best.W.coefs.at(-1); const shift = e2g.map((g) => best.Dv[g.i] * last.b);
const sd = Math.sqrt(shift.reduce((a, x) => a + x * x, 0) / shift.length);
const bands = [[-9, -0.2], [-0.2, -0.05], [-0.05, 0.05], [0.05, 0.2], [0.2, 9]].map(([lo, hi]) => { const xs = e2g.filter((g) => { const v = best.Dv[g.i] * last.b; return v >= lo && v < hi; }); return { draftLogitShift: `${lo}..${hi}`, n: xs.length, winRate: r3(xs.reduce((a, g) => a + g.y, 0) / xs.length), strengthExpected: r3(xs.reduce((a, g) => a + base.get(g.i), 0) / xs.length), modelExpected: r3(xs.reduce((a, g) => a + P.get(g.i), 0) / xs.length) }; });
// final hero effects as of 2026-12-13 for the chosen variant (shown in the Draft lab with n)
const V = best.V; const finalE = (() => { const st = new Map(); const get = (k, t) => { let o = st.get(k); if (!o) { o = { n: 0, r: 0, raw: 0, t }; st.set(k, o); } const f = Math.pow(0.5, (t - o.t) / V.HL); o.n *= f; o.r *= f; o.t = t; return o; };
  const Pp = PATCH.slice().sort((a, b) => a.d.localeCompare(b.d)); let pi = 0; const T = Date.parse(END) / 864e5;
  for (const g of G) { while (pi < Pp.length && Pp[pi].d <= g.ds) { if (V.patchKeep < 1) for (const [k, o] of st) if (k.split("#")[0] === Pp[pi].h) { o.n *= V.patchKeep; o.r *= V.patchKeep; } pi++; } const p = sg(V.resBase === "old" ? g.sOld : g.s); for (const [hs, y, pe] of [[g.h1, g.y, p], [g.h2, 1 - g.y, 1 - p]]) hs.forEach((h) => { const o = get(h, g.t); o.n++; o.r += y - pe; o.raw++; }); }
  return [...st].map(([h, o]) => { get(h, T); return { hero: NAME(h), decayedPicks: r3(o.n), totalPicks: o.raw, effect: r3(o.r / (o.n + V.k)), logitShift: r3((o.r / (o.n + V.k)) * last.b) }; }).filter((x) => x.decayedPicks >= 10).sort((a, b) => b.effect - a.effect); })();
// ---------- control: is D only fixing team-strength errors? Add an online team residual (team form beyond the rating) and compare
function teamRes(HL, k) { const st = new Map(), out = new Float64Array(G.length); const get = (key, t) => { let o = st.get(key); if (!o) { o = { n: 0, r: 0, t }; st.set(key, o); } const f = Math.pow(0.5, (t - o.t) / HL); o.n *= f; o.r *= f; o.t = t; return o; };
  for (const g of G) { const A = get(g.a, g.t), B = get(g.b, g.t); out[g.i] = A.r / (A.n + k) - B.r / (B.n + k); const p = sg(g.s); A.n++; A.r += g.y - p; B.n++; B.r += (1 - g.y) - (1 - p); } return out; }
function fitK(rows, Tref, K) { const th = new Float64Array(K); th[0] = 1; for (let it = 0; it < 30; it++) { const gr = new Float64Array(K), H = Array.from({ length: K }, () => new Float64Array(K)); for (const [x, y, t] of rows) { const w = Math.pow(0.5, (Tref - t) / 365); let z = 0; for (let j = 0; j < K; j++) z += th[j] * x[j]; const p = sg(z), v = w * p * (1 - p); for (let j = 0; j < K; j++) { gr[j] += w * (y - p) * x[j]; for (let l = 0; l < K; l++) H[j][l] += v * x[j] * x[l]; } } for (let j = 0; j < K; j++) H[j][j] += 1e-4;
  // solve H d = gr (Gauss)
  const A = H.map((r, j) => [...r, gr[j]]); for (let c = 0; c < K; c++) { let piv = c; for (let r = c + 1; r < K; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r; [A[c], A[piv]] = [A[piv], A[c]]; for (let r = 0; r < K; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let l = c; l <= K; l++) A[r][l] -= f * A[c][l]; } } for (let j = 0; j < K; j++) th[j] += A[j][K] / A[j][j]; } return th; }
function walkK(feats) { const pred = new Map(); let last; for (const [b0, b1] of BLOCKS) { const test = G.filter((g) => g.ds >= b0 && g.ds < b1); if (!test.length) continue; const rows = G.filter((g) => g.ds < b0 && g.ds >= "2025-01-01").map((g) => [feats.map((f) => f(g)), g.y, g.t]); const th = fitK(rows, Date.parse(b0) / 864e5, feats.length); last = th; for (const g of test) pred.set(g.i, sg(feats.reduce((a, f, j) => a + th[j] * f(g), 0))); } return { pred, last }; }
const control = {}; { const choices = []; for (const [HL, k] of [[45, 5], [90, 10], [180, 20]]) { const T = teamRes(HL, k); const W = walkK([(g) => g.s, (g) => T[g.i]]); choices.push({ HL, k, T, W, tune: paired(W.pred, base, "tune", ll).delta }); }
  const c = choices.reduce((a, b) => (b.tune < a.tune ? b : a)); const W3 = walkK([(g) => g.s, (g) => c.T[g.i], (g) => best.Dv[g.i]]);
  control.teamForm = { chosenOnTune: { HL: c.HL, k: c.k }, tuneDLL: r5(c.tune), E2: paired(c.W.pred, base, "E2"), lastCoef: Array.from(c.W.last).map(r3) };
  control.draftOverTeamForm = { E2: paired(W3.pred, c.W.pred, "E2"), E2new: paired(W3.pred, c.W.pred, "E2new"), E1: paired(W3.pred, c.W.pred, "E1"), lastCoef: Array.from(W3.last).map(r3), note: "model s + teamForm + D vs s + teamForm" }; }
// published per-game pA (draft-adjusted, live) vs this formula on the same games
const pubCmp = (() => { const gs = G.filter((g) => SETS.E2(g) && g.pA != null); const b = (f) => r5(gs.reduce((a, g) => a + br(f(g), g.y), 0) / gs.length); return { n: gs.length, publishedPA: b((g) => g.pA), publishedPre: b((g) => g.pre ?? g.pA), strengthBaseline: b((g) => base.get(g.i)), thisFormula: b((g) => P.get(g.i)) }; })();
const OUT = { control, publishedComparison: pubCmp, generated: "draft-formula-check " + new Date().toISOString(), command: "node scripts/mlbb/draft-formula-check.mjs", E2cut: CUT,
  formula: { text: "p(A) = sigmoid(a*s + b*D); D = sum_A e_h - sum_B e_h; e_h = R_h/(N_h + k); R_h, N_h decayed (half-life HL) sums of (won - sigmoid(s)) and picks over earlier games", chosenOnTuneOnly: best.V, coefLastBlock: last, coefPath: best.W.coefs.filter((_, i) => i % 4 === 0) },
  chosen, baseline: { E2brier: chosen.brier.E2.base }, allVariants: res.map((r) => ({ V: r.V, tuneLL: r.tuneLL, E2dBrier: r.E2.delta, E2z: r.E2.z, E2dLL: r5(r.E2ll), E2newDBrier: r.E2new })).sort((a, b) => a.tuneLL - b.tuneLL),
  variantsSummary: { n: res.length, helpedE2: res.filter((r) => r.E2.delta < 0).length, sigE2_z_below_minus2: res.filter((r) => r.E2.z < -2).length, medianE2dBrier: r5(res.map((r) => r.E2.delta).sort((a, b) => a - b)[Math.floor(res.length / 2)]) },
  calibration: { model_E2: calib(P, "E2"), base_E2: calib(base, "E2"), model_E1: calib(P, "E1") }, draftTermSize: { E2sdLogitShift: r3(sd), bands }, heroEffects_2026_12_13: finalE };
fs.writeFileSync(path.join(D.MD, "draft-formula-check.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ control, pubCmp }, null, 1));
console.log(JSON.stringify({ chosen: best.V, coef: last, brier: Object.fromEntries(sets.map((s) => [s, chosen.brier[s]])), ll: { E2: chosen.logloss.E2, E2new: chosen.logloss.E2new }, variantsSummary: OUT.variantsSummary, calib: OUT.calibration.model_E2, size: OUT.draftTermSize }, null, 1));
