// bs2r2-m07-checks: round-2 cross-checks from the draft-coach lens. Writes data/mlbb/bs2r2-m07-checks.json.
// C1 (decision 10 + Draft lab headline): published draft layer pA (heroes + combos + counters) vs proven D, on games that
//     carry a published pre-draft (pre) and after-draft (pA) chance. Older = before 2026-11-01, newer = after.
//     D weight b = 2.014 fixed from draft-formula-check coefPath block 2026-09-08 (fitted before these games).
//     Combination pA + c*D: c chosen on older from a grid, confirmed on newer.
// C2 (m03 G1 blue side +0.15, decision 11): side term over s + D, walk-forward weekly; variants chosen on TUNE.
// C3 (m06 hero pre-patch weight 0.25, decision 9): hero residual with HL x patch discount, vs strength only, chosen on TUNE.
// Windows as bs2-m07: TUNE 2026-08-14..10-13, CONFIRM 10-14..12-13 (tier-1), INTL = cross-region in the 4 months.
// Run: node scripts/mlbb/bs2r2-m07-checks.mjs   (bootstrap seed 7)
import fs from "node:fs";
import path from "node:path";
import * as D from "./draft-formula-data.mjs";
const { sg, logit, clip, r3, r5, LP } = D;
const W0 = "2026-08-14", CUTD = "2026-10-14", END = "2026-12-14";
const { series } = D.load(); D.strengthReplay(series, { refresh: true });
const G = D.games(series).sort((a, b) => a.t - b.t); G.forEach((g, i) => { g.i = i; g.ds = g.date.slice(0, 10); }); const N = G.length;
const PATCH = []; for (const p of LP.patches) for (const c of p.changes) PATCH.push({ h: D.HN(c.hero), d: p.release }); PATCH.sort((a, b) => a.d.localeCompare(b.d));
function heroD(V) { const st = new Map(), out = new Float64Array(N); let pi = 0; const get = (k, t) => { let o = st.get(k); if (!o) { o = { n: 0, r: 0, t }; st.set(k, o); } const f = Math.pow(0.5, (t - o.t) / V.HL); o.n *= f; o.r *= f; o.t = t; return o; };
  for (const g of G) { while (pi < PATCH.length && PATCH[pi].d <= g.ds) { if (V.pk < 1) { const o = st.get(PATCH[pi].h); if (o) { o.n *= V.pk; o.r *= V.pk; } } pi++; }
    const e = (h) => { const o = get(h, g.t); return o.r / (o.n + V.k); }; out[g.i] = g.h1.reduce((a, h) => a + e(h), 0) - g.h2.reduce((a, h) => a + e(h), 0);
    const p = sg(g.s); for (const [hs, y, pe] of [[g.h1, g.y, p], [g.h2, 1 - g.y, 1 - p]]) for (const h of hs) { const o = get(h, g.t); o.n++; o.r += y - pe; } } return out; }
const BLOCKS = []; for (let d = Date.parse(W0); d < Date.parse(END); d += 7 * 864e5) BLOCKS.push([new Date(d).toISOString().slice(0, 10), new Date(Math.min(d + 7 * 864e5, Date.parse(END))).toISOString().slice(0, 10)]);
const TRAIN = G.filter((g) => g.ds >= "2025-01-01");
function fitK(rows, Tref, K) { const th = new Float64Array(K); th[0] = 1; for (let it = 0; it < 25; it++) { const gr = new Float64Array(K), H = Array.from({ length: K }, () => new Float64Array(K)); for (const [x, y, t] of rows) { const w = Math.pow(0.5, (Tref - t) / 365); let z = 0; for (let j = 0; j < K; j++) z += th[j] * x[j]; const p = sg(z), v = w * p * (1 - p); for (let j = 0; j < K; j++) { gr[j] += w * (y - p) * x[j]; for (let l = 0; l < K; l++) H[j][l] += v * x[j] * x[l]; } } for (let j = 0; j < K; j++) H[j][j] += 1e-4;
  const A = H.map((r, j) => [...r, gr[j]]); for (let c = 0; c < K; c++) { let piv = c; for (let r = c + 1; r < K; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r; [A[c], A[piv]] = [A[piv], A[c]]; for (let r = 0; r < K; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let l = c; l <= K; l++) A[r][l] -= f * A[c][l]; } } for (let j = 0; j < K; j++) th[j] += A[j][K] / A[j][j]; } return th; }
function walk(feats) { const pred = new Map(); let last; for (const [b0, b1] of BLOCKS) { const test = G.filter((g) => g.ds >= b0 && g.ds < b1); if (!test.length) continue; const rows = TRAIN.filter((g) => g.ds < b0).map((g) => [feats.map((f) => f(g)), g.y, g.t]); const th = fitK(rows, Date.parse(b0) / 864e5, feats.length); last = th; for (const g of test) pred.set(g.i, sg(feats.reduce((a, f, j) => a + th[j] * f(g), 0))); } return { pred, last: Array.from(last).map(r3) }; }
const br = (p, y) => (p - y) ** 2, ll = (p, y) => -Math.log(clip(y ? p : 1 - p));
function Phi(x) { const t = 1 / (1 + 0.2316419 * x), d = 0.3989423 * Math.exp(-x * x / 2); return 1 - d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); }
function paired(Pm, Pb, gs, f = br) { const cl = new Map(); for (const g of gs) { const d = f(Pm.get(g.i), g.y) - f(Pb.get(g.i), g.y); const c = cl.get(g.sid) || { s: 0, n: 0 }; c.s += d; c.n++; cl.set(g.sid, c); }
  const C = [...cl.values()], n = gs.length, mean = C.reduce((a, c) => a + c.s, 0) / n, se = Math.sqrt(C.reduce((a, c) => a + (c.s - mean * c.n) ** 2, 0)) / n;
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const bs = []; for (let k = 0; k < 2000; k++) { let s = 0, m = 0; for (let j = 0; j < C.length; j++) { const c = C[Math.floor(rnd() * C.length)]; s += c.s; m += c.n; } bs.push(s / m); } bs.sort((a, b) => a - b);
  const z = mean / se; return { n, series: C.length, base: r5(gs.reduce((a, g) => a + f(Pb.get(g.i), g.y), 0) / n), model: r5(gs.reduce((a, g) => a + f(Pm.get(g.i), g.y), 0) / n), delta: r5(mean), z: r3(z), p2sided: r5(2 * (1 - Phi(Math.abs(z)))), ci95: [r5(bs[50]), r5(bs[1949])] }; }
const SETS = { TUNE: (g) => g.tier1 && g.ds >= W0 && g.ds < CUTD, CONFIRM: (g) => g.tier1 && g.ds >= CUTD && g.ds < END, INTL: (g) => g.cross && g.ds >= W0 && g.ds < END };
const sel = (k) => G.filter(SETS[k]);
const out = { generated: "bs2r2-m07-checks " + new Date().toISOString(), command: "node scripts/mlbb/bs2r2-m07-checks.mjs" };
const Dp = heroD({ k: 40, HL: 365, pk: 1 }); const fs_ = (g) => g.s, fD = (g) => Dp[g.i];

// ---------- C1 published layer vs D
{ const P = G.filter((g) => g.pA != null && g.pre != null && g.ds >= "2026-09-01"); const older = P.filter((g) => g.ds < "2026-11-01"), newer = P.filter((g) => g.ds >= "2026-11-01");
  const b = 2.014, M = (f) => new Map(P.map((g) => [g.i, clip(f(g))]));
  const pre = M((g) => g.pre), pA = M((g) => g.pA), preD = M((g) => sg(logit(clip(g.pre)) + b * Dp[g.i]));
  const grid = [0, 0.5, 1, 1.5, 2].map((c) => ({ c, P: M((g) => sg(logit(clip(g.pA)) + c * Dp[g.i])) })); grid.forEach((x) => { x.olderLL = paired(x.P, pA, older, ll).delta ?? 0; });
  const best = grid.reduce((a, x) => (x.olderLL < a.olderLL ? x : a));
  const blk = (gs) => ({ publishedDraftLayer_vs_pre: paired(pA, pre, gs), D_on_pre_vs_pre: paired(preD, pre, gs), D_on_pre_vs_publishedLayer: paired(preD, pA, gs) });
  out.C1_publishedLayerVsD = { n: { older: older.length, newer: newer.length }, bFixed: b, older: blk(older), newer: blk(newer), combo: { cChosenOnOlder: best.c, olderLL: grid.map((x) => ({ c: x.c, dLL: x.olderLL })), newer_pA_plus_cD_vs_pA: paired(best.P, pA, newer), newerCross_pA_plus_cD_vs_pA: paired(best.P, pA, newer.filter((g) => g.cross)) } }; }

// ---------- C2 side term
{ const base = walk([fs_, fD]).pred; const V = { allGames: (g) => (g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0), game1Only: (g) => (g.n === 1 ? (g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0) : 0) };
  const rows = Object.entries(V).map(([k, f]) => { const W = walk([fs_, fD, f]); return { variant: k, coef: W.last, TUNE: paired(W.pred, base, sel("TUNE")), TUNE_LL: paired(W.pred, base, sel("TUNE"), ll).delta, CONFIRM: paired(W.pred, base, sel("CONFIRM")), CONFIRM_G1: paired(W.pred, base, sel("CONFIRM").filter((g) => g.n === 1)), INTL: paired(W.pred, base, sel("INTL")) }; });
  const best = rows.reduce((a, r) => (r.TUNE_LL < a.TUNE_LL ? r : a));
  const g1 = G.filter((g) => g.tier1 && g.n === 1 && g.side1 && g.ds >= W0); const rate = (gs) => ({ n: gs.length, blueWin: r3(gs.reduce((a, g) => a + (g.side1 === "blue" ? g.y : 1 - g.y), 0) / gs.length) });
  out.C2_side = { chosenOnTune: best.variant, variants: rows, g1BlueWin: { TUNE: rate(g1.filter((g) => g.ds < CUTD)), CONFIRM: rate(g1.filter((g) => g.ds >= CUTD)) } }; }

// ---------- C3 hero half-life x pre-patch discount
{ const base = walk([fs_]).pred; const rows = []; for (const HL of [180, 365]) for (const pk of [1, 0.5, 0.25]) { const Dv = heroD({ k: 40, HL, pk }); const W = walk([fs_, (g) => Dv[g.i]]); rows.push({ V: { HL, pk }, tuneLL: paired(W.pred, base, sel("TUNE"), ll).delta, P: W.pred }); }
  const best = rows.reduce((a, r) => (r.tuneLL < a.tuneLL ? r : a)), ref = rows.find((r) => r.V.HL === 365 && r.V.pk === 1);
  out.C3_heroPatch = { chosenOnTune: best.V, variants: rows.map((r) => ({ V: r.V, tuneDLL: r.tuneLL, confirmDBrier: paired(r.P, base, sel("CONFIRM")).delta, confirmZ: paired(r.P, base, sel("CONFIRM")).z })), chosen_vs_currentD_CONFIRM: paired(best.P, ref.P, sel("CONFIRM")) }; }

// ---------- C4 combination fixed in advance (no new tuning): s + D(HL365, pk0.25) + G1 side + team form (HL45 k5) vs s + current D
{ const Dk = heroD({ k: 40, HL: 365, pk: 0.25 }); const TF = new Float64Array(N); { const st = new Map(); const get = (k, t) => { let o = st.get(k); if (!o) { o = { n: 0, r: 0, t }; st.set(k, o); } const f = Math.pow(0.5, (t - o.t) / 45); o.n *= f; o.r *= f; o.t = t; return o; }; for (const g of G) { const A = get(g.a, g.t), B = get(g.b, g.t); TF[g.i] = A.r / (A.n + 5) - B.r / (B.n + 5); const p = sg(g.s); A.n++; A.r += g.y - p; B.n++; B.r += (1 - g.y) - (1 - p); } }
  const side1 = (g) => (g.n === 1 ? (g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0) : 0);
  const base = walk([fs_, fD]).pred, W = walk([fs_, (g) => Dk[g.i], side1, (g) => TF[g.i]]), Wd = walk([fs_, (g) => Dk[g.i], side1]);
  out.C4_combo = { coef_s_D_side_TF: W.last, full_vs_currentSD: Object.fromEntries(["TUNE", "CONFIRM", "INTL"].map((k) => [k, paired(W.pred, base, sel(k))])), draftOnly_Dpk_side_vs_currentSD: Object.fromEntries(["TUNE", "CONFIRM", "INTL"].map((k) => [k, paired(Wd.pred, base, sel(k))])) }; }
fs.writeFileSync(path.join(D.MD, "bs2r2-m07-checks.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
