// bs2-m07-draft-families: Draft-coach lens. Tests every draft-feature family on top of the proven model
//   base  = sigmoid(a*s + b*D)   (s = rc-m3 strength logit, D = proven hero residual, k=40 HL=365; draft-formula-check)
//   model = sigmoid(a*s + b*D + c*F)   F = one family feature, all computed online from strictly earlier games.
// Families: HERO (standalone, vs s only), PAIR (same-team synergy), COUNTER (cross-team hero pairs), ROLE (hero-in-role),
// COMFORT_TEAM, COMFORT_TEAM_RES, COMFORT_PLAYER, BAN_DENIAL (bans hit opponent comfort), BAN_VALUE, PHASE (side = pick order),
// FLEX (multi-role heroes), PRESENCE (meta priority).
// Window: last 4 months only. Variant chosen on TUNE (2026-08-14..10-13) by log loss; confirmed on CONFIRM (2026-10-14..12-13).
// International = cross-region games in the whole 4-month window (variant still chosen on TUNE).
// Coefficients: weekly walk-forward logistic, trained on all earlier games since 2025-01-01, weight 0.5^(age/365).
// Fixed seed 7 for the series-cluster bootstrap. Writes data/mlbb/bs2-m07-draft-families.json.
// Run: node scripts/mlbb/bs2-m07-draft-families.mjs
import fs from "node:fs";
import path from "node:path";
import * as D from "./draft-formula-data.mjs";
const { sg, clip, r3, r5, NAME } = D;
const W0 = "2026-08-14", CUTD = "2026-10-14", END = "2026-12-14";
const { series } = D.load();
D.strengthReplay(series, { refresh: true });
const G = D.games(series).sort((a, b) => a.t - b.t); G.forEach((g, i) => { g.i = i; g.ds = g.date.slice(0, 10); });
const N = G.length;

// ---------- decayed store
function store(HL) { const st = new Map(); return { get(k, t) { let o = st.get(k); if (!o) { o = { n: 0, r: 0, t }; st.set(k, o); } const f = Math.pow(0.5, (t - o.t) / HL); o.n *= f; o.r *= f; o.t = t; return o; }, st }; }
// ---------- proven D (k=40, HL=365) and its residual base
const Dv = new Float64Array(N); { const S = store(365); for (const g of G) { const e = (h) => { const o = S.get(h, g.t); return o.r / (o.n + 40); }; Dv[g.i] = g.h1.reduce((a, h) => a + e(h), 0) - g.h2.reduce((a, h) => a + e(h), 0); const p = sg(g.s); for (const [hs, y, pe] of [[g.h1, g.y, p], [g.h2, 1 - g.y, 1 - p]]) for (const h of hs) { const o = S.get(h, g.t); o.n++; o.r += y - pe; } } }
const pBase = (g) => sg(g.s + 2.2 * Dv[g.i]); // residual base for "beyond hero" families (b fixed near fitted 2.0-2.3)
const pairs = (hs) => { const o = []; for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) o.push(hs[i] < hs[j] ? hs[i] + "|" + hs[j] : hs[j] + "|" + hs[i]); return o; };
const L1 = Math.log1p;

const FAM = {
  HERO: { vs: "s", variants: [{ k: 20, HL: 180 }, { k: 20, HL: 365 }, { k: 40, HL: 180 }, { k: 80, HL: 365 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const e = (h) => { const o = S.get(h, g.t); return o.r / (o.n + V.k); }; out[g.i] = g.h1.reduce((a, h) => a + e(h), 0) - g.h2.reduce((a, h) => a + e(h), 0); const p = sg(g.s); for (const [hs, y, pe] of [[g.h1, g.y, p], [g.h2, 1 - g.y, 1 - p]]) for (const h of hs) { const o = S.get(h, g.t); o.n++; o.r += y - pe; } } return out; } },
  PAIR: { variants: [{ k: 10, HL: 365 }, { k: 30, HL: 365 }, { k: 30, HL: 180 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const e = (k) => { const o = S.get(k, g.t); return o.r / (o.n + V.k); }; out[g.i] = pairs(g.h1).reduce((a, k) => a + e(k), 0) - pairs(g.h2).reduce((a, k) => a + e(k), 0); const p = pBase(g); for (const [hs, y, pe] of [[g.h1, g.y, p], [g.h2, 1 - g.y, 1 - p]]) for (const k of pairs(hs)) { const o = S.get(k, g.t); o.n++; o.r += y - pe; } } return out; } },
  COUNTER: { variants: [{ k: 10, HL: 365 }, { k: 30, HL: 365 }, { k: 30, HL: 180 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { let F = 0; const ups = []; for (const x of g.h1) for (const z of g.h2) { const flip = x > z, k = flip ? z + ">" + x : x + ">" + z, o = S.get(k, g.t); F += (flip ? -1 : 1) * o.r / (o.n + V.k); ups.push([k, flip]); } out[g.i] = F; const res = g.y - pBase(g); for (const [k, flip] of ups) { const o = S.get(k, g.t); o.n++; o.r += flip ? -res : res; } } return out; } },
  ROLE: { variants: [{ k: 10, HL: 365 }, { k: 30, HL: 365 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const e = (h, i) => { const o = S.get(h + "#" + i, g.t); return o.r / (o.n + V.k); }; out[g.i] = g.h1.reduce((a, h, i) => a + e(h, i), 0) - g.h2.reduce((a, h, i) => a + e(h, i), 0); const p = pBase(g); for (const [hs, y, pe] of [[g.h1, g.y, p], [g.h2, 1 - g.y, 1 - p]]) hs.forEach((h, i) => { const o = S.get(h + "#" + i, g.t); o.n++; o.r += y - pe; }); } return out; } },
  COMFORT_TEAM: { variants: [{ HL: 60 }, { HL: 120 }, { HL: 365 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const c = (t, h) => L1(S.get(t + "@" + h, g.t).n); out[g.i] = g.h1.reduce((a, h) => a + c(g.a, h), 0) - g.h2.reduce((a, h) => a + c(g.b, h), 0); for (const [t, hs] of [[g.a, g.h1], [g.b, g.h2]]) for (const h of hs) S.get(t + "@" + h, g.t).n++; } return out; } },
  COMFORT_TEAM_RES: { variants: [{ k: 5, HL: 180 }, { k: 15, HL: 180 }, { k: 15, HL: 365 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const e = (t, h) => { const o = S.get(t + "@" + h, g.t); return o.r / (o.n + V.k); }; out[g.i] = g.h1.reduce((a, h) => a + e(g.a, h), 0) - g.h2.reduce((a, h) => a + e(g.b, h), 0); const p = pBase(g); for (const [t, hs, y, pe] of [[g.a, g.h1, g.y, p], [g.b, g.h2, 1 - g.y, 1 - p]]) for (const h of hs) { const o = S.get(t + "@" + h, g.t); o.n++; o.r += y - pe; } } return out; } },
  COMFORT_PLAYER: { variants: [{ HL: 90 }, { HL: 365 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const c = (L, hs) => (L ? hs.reduce((a, h, i) => a + L1(S.get(L[i] + "@" + h, g.t).n), 0) : null); const A = c(g.LA, g.h1), B = c(g.LB, g.h2); out[g.i] = A == null || B == null ? 0 : A - B; for (const [L, hs] of [[g.LA, g.h1], [g.LB, g.h2]]) if (L) hs.forEach((h, i) => S.get(L[i] + "@" + h, g.t).n++); } return out; } },
  BAN_DENIAL: { variants: [{ HL: 60 }, { HL: 180 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const c = (t, h) => L1(S.get(t + "@" + h, g.t).n); out[g.i] = (g.b1 || []).reduce((a, h) => a + c(g.b, h), 0) - (g.b2 || []).reduce((a, h) => a + c(g.a, h), 0); for (const [t, hs] of [[g.a, g.h1], [g.b, g.h2]]) for (const h of hs) S.get(t + "@" + h, g.t).n++; } return out; } },
  BAN_VALUE: { variants: [{ k: 40, HL: 365 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const e = (h) => { const o = S.get(h, g.t); return o.r / (o.n + V.k); }; out[g.i] = (g.b1 || []).reduce((a, h) => a + e(h), 0) - (g.b2 || []).reduce((a, h) => a + e(h), 0); const p = sg(g.s); for (const [hs, y, pe] of [[g.h1, g.y, p], [g.h2, 1 - g.y, 1 - p]]) for (const h of hs) { const o = S.get(h, g.t); o.n++; o.r += y - pe; } } return out; } },
  PHASE: { variants: [{ v: "side" }], f() { const out = new Float64Array(N); for (const g of G) out[g.i] = g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0; return out; } },
  FLEX: { variants: [{ th: 0.15, HL: 180 }, { th: 0.3, HL: 180 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const flex = (h) => { const r = [0, 1, 2, 3, 4].map((i) => S.get(h + "#" + i, g.t).n), tot = r.reduce((a, b) => a + b, 0); if (tot < 3) return 0; r.sort((a, b) => b - a); return r[1] / tot >= V.th ? 1 : 0; }; out[g.i] = g.h1.reduce((a, h) => a + flex(h), 0) - g.h2.reduce((a, h) => a + flex(h), 0); for (const hs of [g.h1, g.h2]) hs.forEach((h, i) => S.get(h + "#" + i, g.t).n++); } return out; } },
  PRESENCE: { variants: [{ HL: 30 }, { HL: 90 }], f(V) { const S = store(V.HL), out = new Float64Array(N); for (const g of G) { const tot = S.get("~games", g.t).n || 1; const pr = (h) => S.get(h, g.t).n / tot; out[g.i] = g.h1.reduce((a, h) => a + pr(h), 0) - g.h2.reduce((a, h) => a + pr(h), 0); S.get("~games", g.t).n++; for (const h of new Set([...g.h1, ...g.h2, ...(g.b1 || []), ...(g.b2 || [])])) S.get(h, g.t).n++; } return out; } },
};

// ---------- walk-forward K-feature logistic (Newton), weekly blocks
const BLOCKS = []; for (let d = Date.parse(W0); d < Date.parse(END); d += 7 * 864e5) BLOCKS.push([new Date(d).toISOString().slice(0, 10), new Date(Math.min(d + 7 * 864e5, Date.parse(END))).toISOString().slice(0, 10)]);
const TRAIN = G.filter((g) => g.ds >= "2025-01-01");
function fitK(rows, Tref, K) { const th = new Float64Array(K); th[0] = 1; for (let it = 0; it < 25; it++) { const gr = new Float64Array(K), H = Array.from({ length: K }, () => new Float64Array(K)); for (const [x, y, t] of rows) { const w = Math.pow(0.5, (Tref - t) / 365); let z = 0; for (let j = 0; j < K; j++) z += th[j] * x[j]; const p = sg(z), v = w * p * (1 - p); for (let j = 0; j < K; j++) { gr[j] += w * (y - p) * x[j]; for (let l = 0; l < K; l++) H[j][l] += v * x[j] * x[l]; } } for (let j = 0; j < K; j++) H[j][j] += 1e-4;
  const A = H.map((r, j) => [...r, gr[j]]); for (let c = 0; c < K; c++) { let piv = c; for (let r = c + 1; r < K; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r; [A[c], A[piv]] = [A[piv], A[c]]; for (let r = 0; r < K; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let l = c; l <= K; l++) A[r][l] -= f * A[c][l]; } } for (let j = 0; j < K; j++) th[j] += A[j][K] / A[j][j]; } return th; }
function walk(feats) { const pred = new Map(); let last; for (const [b0, b1] of BLOCKS) { const test = G.filter((g) => g.ds >= b0 && g.ds < b1); if (!test.length) continue; const rows = TRAIN.filter((g) => g.ds < b0).map((g) => [feats.map((f) => f(g)), g.y, g.t]); const th = fitK(rows, Date.parse(b0) / 864e5, feats.length); last = th; for (const g of test) pred.set(g.i, sg(feats.reduce((a, f, j) => a + th[j] * f(g), 0))); } return { pred, last: Array.from(last).map(r3) }; }

const SETS = { TUNE: (g) => g.tier1 && g.ds >= W0 && g.ds < CUTD, CONFIRM: (g) => g.tier1 && g.ds >= CUTD && g.ds < END, CONFIRM_DOMESTIC: (g) => g.tier1 && !g.cross && g.ds >= CUTD && g.ds < END, INTL: (g) => g.cross && g.ds >= W0 && g.ds < END };
const br = (p, y) => (p - y) ** 2, ll = (p, y) => -Math.log(clip(y ? p : 1 - p));
function Phi(x) { const t = 1 / (1 + 0.2316419 * x), d = 0.3989423 * Math.exp(-x * x / 2); return 1 - d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); }
function paired(Pm, Pb, set, f = br) { const gs = G.filter(SETS[set]); const cl = new Map(); for (const g of gs) { const d = f(Pm.get(g.i), g.y) - f(Pb.get(g.i), g.y); const c = cl.get(g.sid) || { s: 0, n: 0 }; c.s += d; c.n++; cl.set(g.sid, c); }
  const C = [...cl.values()], n = gs.length, mean = C.reduce((a, c) => a + c.s, 0) / n, se = Math.sqrt(C.reduce((a, c) => a + (c.s - mean * c.n) ** 2, 0)) / n;
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const bs = []; for (let k = 0; k < 2000; k++) { let s = 0, m = 0; for (let j = 0; j < C.length; j++) { const c = C[Math.floor(rnd() * C.length)]; s += c.s; m += c.n; } bs.push(s / m); } bs.sort((a, b) => a - b);
  const z = mean / se; return { n, series: C.length, base: r5(gs.reduce((a, g) => a + f(Pb.get(g.i), g.y), 0) / n), model: r5(gs.reduce((a, g) => a + f(Pm.get(g.i), g.y), 0) / n), delta: r5(mean), se: r5(se), z: r3(z), p2sided: r5(2 * (1 - Phi(Math.abs(z)))), ci95: [r5(bs[50]), r5(bs[1949])], pBetter: r3(bs.filter((v) => v < 0).length / 2000) }; }
// direction check: among games where |F| is non-trivial, how often does the side the feature favours beat its strength-only expectation
function direction(F, set, base) { const gs = G.filter(SETS[set]).filter((g) => Math.abs(F[g.i]) > 1e-9); let hit = 0, exp = 0; for (const g of gs) { const fav = F[g.i] > 0 ? 1 : 0, pb = base.get(g.i); hit += g.y === fav ? 1 : 0; exp += fav ? pb : 1 - pb; } return { n: gs.length, favouredWon: r3(hit / gs.length), favouredExpectedByBase: r3(exp / gs.length) }; }

const fs_ = (g) => g.s, fD = (g) => Dv[g.i];
const S_ONLY = walk([fs_]).pred, S_D = walk([fs_, fD]).pred;
const out = { generated: "bs2-m07-draft-families " + new Date().toISOString(), command: "node scripts/mlbb/bs2-m07-draft-families.mjs", windows: { TUNE: [W0, CUTD], CONFIRM: [CUTD, END], INTL: "cross-region games " + W0 + ".." + END }, n: Object.fromEntries(Object.keys(SETS).map((k) => [k, G.filter(SETS[k]).length])), provenD_overStrength: {}, families: {} };
for (const s of ["TUNE", "CONFIRM", "INTL"]) out.provenD_overStrength[s] = paired(S_D, S_ONLY, s);
const Fbest = {};
for (const [name, fam] of Object.entries(FAM)) {
  const base = fam.vs === "s" ? S_ONLY : S_D, rows = [];
  for (const V of fam.variants) { const F = fam.f(V); const feats = fam.vs === "s" ? [fs_, (g) => F[g.i]] : [fs_, fD, (g) => F[g.i]]; const W = walk(feats); rows.push({ V, F, W, tuneLL: paired(W.pred, base, "TUNE", ll).delta }); }
  const best = rows.reduce((a, b) => (b.tuneLL < a.tuneLL ? b : a)); Fbest[name] = best.F;
  out.families[name] = { comparedTo: fam.vs === "s" ? "strength only" : "strength + proven D", chosenOnTune: best.V, lastCoef: best.W.last, TUNE: paired(best.W.pred, base, "TUNE"), CONFIRM: paired(best.W.pred, base, "CONFIRM"), CONFIRM_LL: paired(best.W.pred, base, "CONFIRM", ll), CONFIRM_DOMESTIC: paired(best.W.pred, base, "CONFIRM_DOMESTIC"), INTL: paired(best.W.pred, base, "INTL"), INTL_LL: paired(best.W.pred, base, "INTL", ll), directionINTL: direction(best.F, "INTL", S_ONLY), directionCONFIRM: direction(best.F, "CONFIRM", S_ONLY), allVariants: rows.map((r) => ({ V: r.V, tuneDLL: r.tuneLL, confirmDBrier: paired(r.W.pred, base, "CONFIRM").delta, intlDBrier: paired(r.W.pred, base, "INTL").delta })) };
  console.error(name, JSON.stringify({ chosen: best.V, tune: out.families[name].TUNE.delta, confirm: out.families[name].CONFIRM.delta, z: out.families[name].CONFIRM.z, intl: out.families[name].INTL.delta }));
}
// ranking: families with TUNE delta < 0, ordered by CONFIRM delta
out.ranking = Object.entries(out.families).map(([k, v]) => ({ family: k, tuneDBrier: v.TUNE.delta, confirmDBrier: v.CONFIRM.delta, confirmZ: v.CONFIRM.z, confirmPBetter: v.CONFIRM.pBetter, intlDBrier: v.INTL.delta, intlZ: v.INTL.z, passedTune: v.TUNE.delta < 0, confirmed: v.TUNE.delta < 0 && v.CONFIRM.delta < 0 && v.CONFIRM.z < -1.645 })).sort((a, b) => a.confirmDBrier - b.confirmDBrier);
// ---------- controls: are the two "beyond-D" winners real draft signals or team-form / experience proxies?
// TF = online team residual beyond strength (HL45, k5: the setting draft-formula-check chose on its tune period)
// VOL = log1p(decayed games played, HL180) difference (experience / data volume)
const TF = new Float64Array(N), VOL = new Float64Array(N); { const S = store(45), Sv = store(180); for (const g of G) { const A = S.get(g.a, g.t), B = S.get(g.b, g.t); TF[g.i] = A.r / (A.n + 5) - B.r / (B.n + 5); VOL[g.i] = L1(Sv.get(g.a, g.t).n) - L1(Sv.get(g.b, g.t).n); const p = sg(g.s); A.n++; A.r += g.y - p; B.n++; B.r += (1 - g.y) - (1 - p); Sv.get(g.a, g.t).n++; Sv.get(g.b, g.t).n++; } }
const fTF = (g) => TF[g.i], fV = (g) => VOL[g.i];
const S_D_TF = walk([fs_, fD, fTF]).pred, S_D_TF_V = walk([fs_, fD, fTF, fV]).pred;
out.controls = { teamFormOverSD: Object.fromEntries(["CONFIRM", "INTL"].map((s) => [s, paired(S_D_TF, S_D, s)])), volOverSDTF: Object.fromEntries(["CONFIRM", "INTL"].map((s) => [s, paired(S_D_TF_V, S_D_TF, s)])) };
for (const name of ["COMFORT_TEAM_RES", "BAN_DENIAL", "PAIR", "PHASE", "COMFORT_PLAYER"]) { const F = Fbest[name]; const W = walk([fs_, fD, fTF, fV, (g) => F[g.i]]); out.controls[name + "_overSD_TF_VOL"] = { lastCoef: W.last, CONFIRM: paired(W.pred, S_D_TF_V, "CONFIRM"), INTL: paired(W.pred, S_D_TF_V, "INTL") }; }
{ const W = walk([fs_, fD, (g) => Fbest.COMFORT_TEAM_RES[g.i], (g) => Fbest.PAIR[g.i], (g) => Fbest.PHASE[g.i]]); out.controls.combo_SD_CTR_PAIR_PHASE = { lastCoef: W.last, TUNE: paired(W.pred, S_D, "TUNE"), CONFIRM: paired(W.pred, S_D, "CONFIRM"), INTL: paired(W.pred, S_D, "INTL") }; }
console.log(JSON.stringify({ controls: Object.fromEntries(Object.entries(out.controls).map(([k, v]) => [k, v.lastCoef ? { coef: v.lastCoef, TUNE: v.TUNE && { d: v.TUNE.delta, z: v.TUNE.z }, CONFIRM: { d: v.CONFIRM.delta, z: v.CONFIRM.z }, INTL: { d: v.INTL.delta, z: v.INTL.z } } : Object.fromEntries(Object.entries(v).map(([a, b]) => [a, { d: b.delta, z: b.z }]))])) }, null, 1));
// descriptive context for Draft lab cards (window only)
const win = G.filter((g) => g.ds >= W0 && g.tier1);
out.descriptive = { blueSideWinRate: { n: win.filter((g) => g.side1).length, rate: r3(win.filter((g) => g.side1).reduce((a, g) => a + (g.side1 === "blue" ? g.y : 1 - g.y), 0) / win.filter((g) => g.side1).length) } };
fs.writeFileSync(path.join(D.MD, "bs2-m07-draft-families.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ n: out.n, provenD: out.provenD_overStrength, ranking: out.ranking, descriptive: out.descriptive }, null, 1));
