// bs2r2-m02-bt-form: round-2 challenge (ML lens). Does m02's team/player form (TF, PF) still add once m06's decayed
// Bradley-Terry rating (hl45 / hl60, lam 1, refit daily before each series, frozen within series) replaces or joins Elo s?
// Also: m03's game-1 blue-side term and m07's team-comfort residual, tested ON TOP of form in the same walk-forward.
// Same protocol as bs2-m02-ml: refit every 14 days from 2026-04-14 on games 2025-01-01..block start (365-d decay),
// L2 logistic on standardized features, candidate set x lambda chosen on tier-1 tune 2026-04-14..08-13 log loss ONLY;
// confirm E1 2026-08-14..12-13 and E2new 2026-10-17..12-13. Series: pre-series features, Bo-n from constant game p.
// Run: node scripts/mlbb/bs2r2-m02-bt-form.mjs -> data/mlbb/bs2r2-m02-bt-form.json  (bootstrap seed 7)
import fs from "node:fs";
import path from "node:path";
import * as DD from "./draft-formula-data.mjs";
const { sg, clip, r3, r5 } = DD;
const T0 = Date.now();
const TUNE0 = "2026-04-14", TUNE1 = "2026-08-14", E1 = "2026-08-14", E2NEW = "2026-10-17", END = "2026-12-14";
const { series } = DD.load(); DD.strengthReplay(series, { refresh: true });
const G = DD.games(series).sort((a, b) => a.t - b.t); G.forEach((g, i) => { g.i = i; g.ds = g.date.slice(0, 10); });
const day = (d) => Date.parse(d) / 864e5;

// ---- m06 BT (copied rule): all games of all series strictly before the series date, weight 0.5^(age/H), ridge lam, 12 sweeps
function btRatings(H, lam) { const out = new Map(); const GAMES = []; for (const m of series) for (const g of m.games) GAMES.push({ a: m.a, b: m.b, y: g.y, t: day(m.date.slice(0, 10)), ds: m.date.slice(0, 10) });
  const R = new Map(); let gi = 0, lastDs = null; const past = [];
  for (const m of series) { const ds = m.date.slice(0, 10); while (gi < GAMES.length && GAMES[gi].ds < ds) past.push(GAMES[gi++]);
    if (ds !== lastDs) { lastDs = ds; const T = day(ds); const use = []; for (let i = past.length - 1; i >= 0; i--) { const w = Math.pow(0.5, (T - past[i].t) / H); if (w < 1e-3) break; use.push([past[i], w]); }
      for (let it = 0; it < 12; it++) { const Gr = new Map(), Hs = new Map(); for (const [g, w] of use) { const p = sg((R.get(g.a) || 0) - (R.get(g.b) || 0)), e = w * (g.y - p), hh = w * p * (1 - p); Gr.set(g.a, (Gr.get(g.a) || 0) + e); Gr.set(g.b, (Gr.get(g.b) || 0) - e); Hs.set(g.a, (Hs.get(g.a) || 0) + hh); Hs.set(g.b, (Hs.get(g.b) || 0) + hh); }
        for (const [k, gg] of Gr) { const r = R.get(k) || 0; R.set(k, r + (gg - lam * r) / (Hs.get(k) + lam)); } } }
    out.set(m.id, (R.get(m.a) || 0) - (R.get(m.b) || 0)); }
  return out; }
const BT45 = btRatings(45, 1), BT60 = btRatings(60, 1);

// ---- features
const decayStore = (HL) => { const st = new Map(); return (k, t) => { let o = st.get(k); if (!o) { o = { n: 0, r: 0, t }; st.set(k, o); } const f = Math.pow(0.5, (t - o.t) / HL); o.n *= f; o.r *= f; o.t = t; return o; }; };
const NAMES = ["s", "bt45", "bt60", "D", "TF45", "TF90", "PF", "TFbt", "PFbt", "TH", "SIDEG1", "SIDElater"]; const F = {}; for (const n of NAMES) F[n] = new Float64Array(G.length);
{ const hD = decayStore(365), tf45 = decayStore(45), tf90 = decayStore(90), pf = decayStore(90), tfb = decayStore(45), pfb = decayStore(90), th = decayStore(180); const lastL = new Map();
  for (const g of G) {
    if (g.LA) lastL.set(g.a, g.LA); if (g.LB) lastL.set(g.b, g.LB); const LA = g.LA || lastL.get(g.a) || null, LB = g.LB || lastL.get(g.b) || null;
    const e = (st, k, kk) => { const o = st(k, g.t); return o.r / (o.n + kk); };
    F.s[g.i] = g.s; F.bt45[g.i] = BT45.get(g.sid); F.bt60[g.i] = BT60.get(g.sid);
    F.D[g.i] = g.h1.reduce((a, h) => a + e(hD, h, 40), 0) - g.h2.reduce((a, h) => a + e(hD, h, 40), 0);
    F.TF45[g.i] = e(tf45, g.a, 5) - e(tf45, g.b, 5); F.TF90[g.i] = e(tf90, g.a, 10) - e(tf90, g.b, 10); F.TFbt[g.i] = e(tfb, g.a, 5) - e(tfb, g.b, 5);
    const pv = (st, L) => (L ? L.reduce((a, p) => a + e(st, p, 10), 0) / 5 : 0); F.PF[g.i] = pv(pf, LA) - pv(pf, LB); F.PFbt[g.i] = pv(pfb, LA) - pv(pfb, LB);
    F.TH[g.i] = g.h1.reduce((a, h) => a + e(th, g.a + "|" + h, 10), 0) - g.h2.reduce((a, h) => a + e(th, g.b + "|" + h, 10), 0);
    const side = g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0; F.SIDEG1[g.i] = g.n === 1 ? side : 0; F.SIDElater[g.i] = g.n > 1 ? side : 0;
    const p = sg(g.s), pb = sg(F.bt60[g.i]);
    for (const [hs, L, tm, y, pe, pbe] of [[g.h1, LA, g.a, g.y, p, pb], [g.h2, LB, g.b, 1 - g.y, 1 - p, 1 - pb]]) {
      hs.forEach((h) => { const o = hD(h, g.t); o.n++; o.r += y - pe; const q = th(tm + "|" + h, g.t); q.n++; q.r += y - pe; });
      for (const st of [tf45, tf90]) { const o = st(tm, g.t); o.n++; o.r += y - pe; } { const o = tfb(tm, g.t); o.n++; o.r += y - pbe; }
      if (L) for (const pl of L) { const o = pf(pl, g.t); o.n++; o.r += y - pe; const q = pfb(pl, g.t); q.n++; q.r += y - pbe; } }
  } }

// ---- walk-forward L2 logistic (same as bs2-m02-ml), "s-like" strength features unpenalized
const UNPEN = new Set(["s", "bt45", "bt60"]);
function fit(rows, feats, lam, Tref, warm) { const K = feats.length; const X = rows.map((g) => feats.map((f) => F[f][g.i])); const sd = feats.map((_, j) => Math.sqrt(X.reduce((a, x) => a + x[j] * x[j], 0) / X.length) || 1); const W = rows.map((g) => Math.pow(0.5, (Tref - g.t) / 365));
  const th = warm && warm.length === K ? warm.slice() : feats.map((f) => (UNPEN.has(f) ? sd[feats.indexOf(f)] / feats.filter((x) => UNPEN.has(x)).length : 0));
  for (let it = 0; it < 10; it++) { const gr = new Float64Array(K), H = Array.from({ length: K }, () => new Float64Array(K));
    for (let r = 0; r < rows.length; r++) { const x = X[r]; let z = 0; for (let j = 0; j < K; j++) z += th[j] * x[j] / sd[j]; const p = sg(z), w = W[r], v = w * p * (1 - p), e = w * (rows[r].y - p); for (let j = 0; j < K; j++) { const xj = x[j] / sd[j]; gr[j] += e * xj; for (let l = 0; l <= j; l++) H[j][l] += v * xj * x[l] / sd[l]; } }
    for (let j = 0; j < K; j++) { for (let l = 0; l < j; l++) H[l][j] = H[j][l]; const pen = UNPEN.has(feats[j]) ? 1e-4 : lam; gr[j] -= pen * th[j]; H[j][j] += pen; }
    const A = H.map((r, j) => [...r, gr[j]]); for (let c = 0; c < K; c++) { let pv = c; for (let r = c + 1; r < K; r++) if (Math.abs(A[r][c]) > Math.abs(A[pv][c])) pv = r; [A[c], A[pv]] = [A[pv], A[c]]; for (let r = 0; r < K; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let l = c; l <= K; l++) A[r][l] -= f * A[c][l]; } }
    let step = 0; for (let j = 0; j < K; j++) { const d = A[j][K] / A[j][j]; th[j] += d; step = Math.max(step, Math.abs(d)); } if (step < 1e-5) break; }
  return { th, raw: th.map((b, j) => b / sd[j]) }; }
const BLOCKS = []; for (let d = Date.parse(TUNE0); d < Date.parse(END); d += 14 * 864e5) BLOCKS.push([new Date(d).toISOString().slice(0, 10), new Date(Math.min(d + 14 * 864e5, Date.parse(END))).toISOString().slice(0, 10)]);
function walk(feats, lam) { const pred = new Float64Array(G.length).fill(NaN); let warm = null, last = null; for (const [b0, b1] of BLOCKS) { const rows = G.filter((g) => g.ds >= "2025-01-01" && g.ds < b0); const m = fit(rows, feats, lam, day(b0), warm); warm = m.th; last = m; for (const g of G) if (g.ds >= b0 && g.ds < b1) pred[g.i] = sg(feats.reduce((a, f, j) => a + m.raw[j] * F[f][g.i], 0)); } return { pred, last }; }
const SETS = { tune: (g) => g.tier1 && g.ds >= TUNE0 && g.ds < TUNE1, E1: (g) => g.tier1 && g.ds >= E1 && g.ds < END, E2new: (g) => g.tier1 && g.ds >= E2NEW && g.ds < END, E1cross: (g) => g.tier1 && g.ds >= E1 && g.cross };
const br = (p, y) => (p - y) ** 2, ll = (p, y) => -Math.log(clip(y ? p : 1 - p));
const mean = (P, set, f) => { const gs = G.filter(SETS[set]); return gs.reduce((a, g) => a + f(P[g.i], g.y), 0) / gs.length; };
function paired(Pm, Pb, set, f = br) { const gs = G.filter(SETS[set]); const cl = new Map(); for (const g of gs) { const d = f(Pm[g.i], g.y) - f(Pb[g.i], g.y); const c = cl.get(g.sid) || { s: 0, n: 0 }; c.s += d; c.n++; cl.set(g.sid, c); } const C = [...cl.values()], N = gs.length, mu = C.reduce((a, c) => a + c.s, 0) / N, se = Math.sqrt(C.reduce((a, c) => a + (c.s - mu * c.n) ** 2, 0)) / N; return { n: N, delta: r5(mu), se: r5(se), z: r3(mu / se) }; }

// ---- GAME candidates (all include D; SD = verified base)
const CANDS = {
  SD: ["s", "D"], "BT45+D": ["bt45", "D"], "BT60+D": ["bt60", "D"], "S+BT60+D": ["s", "bt60", "D"], "S+BT45+D": ["s", "bt45", "D"],
  "SD+TF+PF": ["s", "D", "TF45", "TF90", "PF"], "BT60+D+TF+PF": ["bt60", "D", "TF45", "TF90", "PF"], "BT60+D+TFbt+PFbt": ["bt60", "D", "TFbt", "PFbt"],
  "S+BT60+D+TF+PF": ["s", "bt60", "D", "TF45", "TF90", "PF"], "S+BT45+D+TF+PF": ["s", "bt45", "D", "TF45", "TF90", "PF"],
  "S+BT60+D+TF+PF+TH": ["s", "bt60", "D", "TF45", "TF90", "PF", "TH"], "S+BT60+D+TF+PF+SIDEG1": ["s", "bt60", "D", "TF45", "TF90", "PF", "SIDEG1"], "S+BT60+D+TF+PF+SIDEG1+SIDElater": ["s", "bt60", "D", "TF45", "TF90", "PF", "SIDEG1", "SIDElater"],
  "SD+TF+PF+SIDEG1": ["s", "D", "TF45", "TF90", "PF", "SIDEG1"] };
const LAMS = [1, 10, 100, 1000];
const runs = []; for (const [name, feats] of Object.entries(CANDS)) for (const lam of feats.some((f) => !UNPEN.has(f) && f !== "D") ? LAMS : [0]) { const W = walk(feats, lam); runs.push({ name, feats, lam, W, tuneLL: mean(W.pred, "tune", ll) }); }
const SDrun = runs.find((r) => r.name === "SD");
const bestPerName = {}; for (const r of runs) if (!bestPerName[r.name] || r.tuneLL < bestPerName[r.name].tuneLL) bestPerName[r.name] = r; // lambda chosen on tune per candidate
const table = Object.values(bestPerName).sort((a, b) => a.tuneLL - b.tuneLL).map((r) => ({ name: r.name, lam: r.lam, tuneLL: r5(r.tuneLL), dTuneLL_vs_SD: r5(r.tuneLL - SDrun.tuneLL), tune_vs_SD: paired(r.W.pred, SDrun.W.pred, "tune"), E1_vs_SD: paired(r.W.pred, SDrun.W.pred, "E1"), E2new_vs_SD: paired(r.W.pred, SDrun.W.pred, "E2new"), E1cross_vs_SD: paired(r.W.pred, SDrun.W.pred, "E1cross"), coefRawLast: Object.fromEntries(r.feats.map((f, j) => [f, r3(r.W.last.raw[j])])) }));
const chosen = table[0];
// incremental test asked by coordinator: does TF+PF add once BT60 is in? (lambda chosen on tune for both sides)
const inc = (a, b) => { const A = bestPerName[a], B = bestPerName[b]; return { model: a, base: b, dTuneLL: r5(A.tuneLL - B.tuneLL), tune: paired(A.W.pred, B.W.pred, "tune"), E1: paired(A.W.pred, B.W.pred, "E1"), E2new: paired(A.W.pred, B.W.pred, "E2new") }; };
const increments = [inc("S+BT60+D+TF+PF", "S+BT60+D"), inc("BT60+D+TF+PF", "BT60+D"), inc("S+BT60+D", "SD"), inc("BT60+D", "SD"), inc("S+BT60+D+TF+PF+TH", "S+BT60+D+TF+PF"), inc("S+BT60+D+TF+PF+SIDEG1", "S+BT60+D+TF+PF"), inc("S+BT60+D+TF+PF+SIDEG1+SIDElater", "S+BT60+D+TF+PF+SIDEG1"), inc("SD+TF+PF", "SD")];

// ---- SERIES (no draft): pre-series features of the first drafted game, Bo-n
const seriesP = (p, bo) => { const w = Math.ceil(bo / 2); let s = 0, c = 1; for (let k = 0; k < w; k++) { if (k > 0) c = (c * (w - 1 + k)) / k; s += c * Math.pow(p, w) * Math.pow(1 - p, k); } return s; };
const firstG = new Map(); for (const g of G) if (!firstG.has(g.sid)) firstG.set(g.sid, g);
const SER = [...firstG.values()].filter((g) => g.tier1 && g.ds >= TUNE0 && g.m.bo >= 1 && g.m.score[0] !== g.m.score[1]).map((g) => ({ g, y: g.m.score[0] > g.m.score[1] ? 1 : 0, bo: g.m.bo }));
const SC = { S: ["s"], BT60: ["bt60"], BT45: ["bt45"], "S+BT60": ["s", "bt60"], "S+TF+PF": ["s", "TF45", "TF90", "PF"], "BT60+TF+PF": ["bt60", "TF45", "TF90", "PF"], "BT60+TFbt+PFbt": ["bt60", "TFbt", "PFbt"], "S+BT60+TF+PF": ["s", "bt60", "TF45", "TF90", "PF"] };
const sres = {}; for (const [name, feats] of Object.entries(SC)) for (const lam of feats.some((f) => !UNPEN.has(f)) ? LAMS : [0]) { const W = walk(feats, lam); const P = new Map(SER.map((x) => [x.g.sid, seriesP(W.pred[x.g.i], x.bo)]));
  const sc = (from, to) => { const xs = SER.filter((x) => x.g.ds >= from && x.g.ds < to); return { n: xs.length, brier: r5(xs.reduce((a, x) => a + br(P.get(x.g.sid), x.y), 0) / xs.length), logloss: r5(xs.reduce((a, x) => a + ll(P.get(x.g.sid), x.y), 0) / xs.length) }; };
  const r = { name, lam, P, tune: sc(TUNE0, TUNE1), E1: sc(E1, END), E2new: sc(E2NEW, END) }; if (!sres[name] || r.tune.logloss < sres[name].tune.logloss) sres[name] = r; }
const sp = (a, b, from) => { const xs = SER.filter((x) => x.g.ds >= from && x.g.ds < (from === TUNE0 ? TUNE1 : END)); const d = xs.map((x) => br(sres[a].P.get(x.g.sid), x.y) - br(sres[b].P.get(x.g.sid), x.y)); const mu = d.reduce((s, x) => s + x, 0) / d.length, se = Math.sqrt(d.reduce((s, x) => s + (x - mu) ** 2, 0) / (d.length - 1) / d.length); return { n: d.length, delta: r5(mu), se: r5(se), z: r3(mu / se) }; };
const sTable = Object.values(sres).sort((a, b) => a.tune.logloss - b.tune.logloss).map((r) => ({ name: r.name, lam: r.lam, tune: r.tune, E1: r.E1, E2new: r.E2new, vsS: { tune: sp(r.name, "S", TUNE0), E1: sp(r.name, "S", E1), E2new: sp(r.name, "S", E2NEW) }, vsBT60: { E1: sp(r.name, "BT60", E1), E2new: sp(r.name, "BT60", E2NEW) } }));
const sInc = { "S+BT60+TF+PF_vs_S+BT60": { tune: sp("S+BT60+TF+PF", "S+BT60", TUNE0), E1: sp("S+BT60+TF+PF", "S+BT60", E1), E2new: sp("S+BT60+TF+PF", "S+BT60", E2NEW) }, "BT60+TF+PF_vs_BT60": { tune: sp("BT60+TF+PF", "BT60", TUNE0), E1: sp("BT60+TF+PF", "BT60", E1), E2new: sp("BT60+TF+PF", "BT60", E2NEW) } };

const OUT = { generated: "bs2r2-m02-bt-form " + new Date().toISOString(), command: "node scripts/mlbb/bs2r2-m02-bt-form.mjs", protocol: "as bs2-m02-ml; lambda per candidate and candidate chosen on tier-1 tune log loss only; BT = m06 rule (hl45/hl60, lam1, daily refit, frozen in series), TFbt/PFbt = form residual vs BT60 instead of Elo", pricesUsed: false,
  game: { chosenOnTune: chosen.name, table, increments }, series: { chosenOnTune: sTable[0].name, table: sTable, increments: sInc }, seconds: Math.round((Date.now() - T0) / 1000) };
fs.writeFileSync(path.join(DD.MD, "bs2r2-m02-bt-form.json"), JSON.stringify(OUT, null, 1));
const brief = (t) => ({ name: t.name, lam: t.lam, dTune: t.dTuneLL_vs_SD, E1: [t.E1_vs_SD.delta, t.E1_vs_SD.z], E2n: [t.E2new_vs_SD.delta, t.E2new_vs_SD.z], cross: [t.E1cross_vs_SD.delta, t.E1cross_vs_SD.z] });
console.log(JSON.stringify({ gameChosen: chosen.name, game: table.map(brief), increments: increments.map((x) => ({ m: x.model, b: x.base, dTune: x.dTuneLL, tuneBr: [x.tune.delta, x.tune.z], E1: [x.E1.delta, x.E1.z], E2n: [x.E2new.delta, x.E2new.z] })), seriesChosen: sTable[0].name, series: sTable.map((r) => ({ n: r.name, lam: r.lam, tuneLL: r.tune.logloss, E1: [r.vsS.E1.delta, r.vsS.E1.z], E2n: [r.vsS.E2new.delta, r.vsS.E2new.z], vsBT60E1: [r.vsBT60.E1.delta, r.vsBT60.E1.z] })), sInc, seconds: OUT.seconds }, null, 0));
