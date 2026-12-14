// bs2-m04-draft: RED-TEAM of the draft claim "D: E2 dBrier -0.00345, z -2.73" (draft-formula-check.json).
// Re-implements the chosen variant exactly (k 40, HL 365, patchKeep 1, role false, resBase new) using the shared
// read-only loader scripts/mlbb/draft-formula-data.mjs, then attacks it:
//   1. reproduce;  2. permutation null (swap the two drafts of each game at random, fixed seeds) -> null z distribution;
//   3. split stability (monthly blocks, E2old/E2new, leave-one-league-out, cross/domestic, Bo);
//   4. alternative explanation: D vs a team-identity residual built with the SAME k/HL (team = "hero");
//   5. leakage hunt: duplicate games (same pair, same heroes, < 48h) that would let D see a result before predicting its copy.
// Writes data/mlbb/bs2-m04-draft.json only. Run: node scripts/mlbb/bs2-m04-draft.mjs  (env PERMS=40 default)
import fs from "node:fs";
import path from "node:path";
import * as D from "./draft-formula-data.mjs";
const { sg, clip, r3, r5, LP } = D;
const TUNE0 = "2026-04-14", E2 = "2026-09-14", END = "2026-12-14";
const PERMS = Number(process.env.PERMS || 40);
const { series } = D.load();
D.strengthReplay(series, { refresh: true }); const G = D.games(series).sort((a, b) => a.t - b.t); G.forEach((g, i) => { g.i = i; g.ds = g.date.slice(0, 10); });
const PATCH = []; for (const p of LP.patches) for (const c of p.changes) PATCH.push({ h: D.HN(c.hero), d: p.release });
const V = { k: 40, HL: 365, patchKeep: 1, role: false, resBase: "new" };

function draftScore(V, H1, H2) { // same as draft-formula-check draftScore (role=false path), lineups passable for permutation
  const st = new Map(), out = new Float64Array(G.length);
  const get = (k, t) => { let o = st.get(k); if (!o) { o = { n: 0, r: 0, t }; st.set(k, o); } const f = Math.pow(0.5, (t - o.t) / V.HL); o.n *= f; o.r *= f; o.t = t; return o; };
  for (const g of G) {
    const h1 = H1[g.i], h2 = H2[g.i];
    const e = (h) => { const o = get(h, g.t); return o.r / (o.n + V.k); };
    out[g.i] = h1.reduce((s, h) => s + e(h), 0) - h2.reduce((s, h) => s + e(h), 0);
    const p = sg(g.s);
    for (const [hs, y, pe] of [[h1, g.y, p], [h2, 1 - g.y, 1 - p]]) for (const h of hs) { const o = get(h, g.t); o.n++; o.r += y - pe; }
  }
  return out;
}
const BLOCKS = []; for (let d = Date.parse(TUNE0); d < Date.parse(END); d += 7 * 864e5) BLOCKS.push([new Date(d).toISOString().slice(0, 10), new Date(Math.min(d + 7 * 864e5, Date.parse(END))).toISOString().slice(0, 10)]);
function fit2(rows, Tref, useD) { let a = 1, b = 0; for (let it = 0; it < 30; it++) { let g0 = 0, g1 = 0, h00 = 1e-6, h01 = 0, h11 = 1e-6 + 1e-3; for (const [s, d, y, t] of rows) { const w = Math.pow(0.5, (Tref - t) / 365), p = sg(a * s + b * d), v = w * p * (1 - p); g0 += w * (y - p) * s; h00 += v * s * s; if (useD) { g1 += w * (y - p) * d; h01 += v * s * d; h11 += v * d * d; } } if (!useD) { a += g0 / h00; continue; } const det = h00 * h11 - h01 * h01; a += (h11 * g0 - h01 * g1) / det; b += (h00 * g1 - h01 * g0) / det; } return { a, b }; }
function walk(Dv, useD = true) { const pred = new Map(); let last = null;
  for (const [b0, b1] of BLOCKS) { const test = G.filter((g) => g.ds >= b0 && g.ds < b1); if (!test.length) continue; const rows = G.filter((g) => g.ds < b0 && g.ds >= "2025-01-01").map((g) => [g.s, Dv ? Dv[g.i] : 0, g.y, g.t]); const c = fit2(rows, Date.parse(b0) / 864e5, useD); last = c; for (const g of test) pred.set(g.i, sg(c.a * g.s + c.b * (Dv ? Dv[g.i] : 0))); }
  return { pred, last }; }
const isE2 = (g) => g.tier1 && g.ds >= E2 && g.ds < END;
const e2 = G.filter(isE2), CUT = e2[Math.floor(e2.length * 0.6)].ds;
const br = (p, y) => (p - y) ** 2;
function Phi(x) { const t = 1 / (1 + 0.2316419 * x), d = 0.3989423 * Math.exp(-x * x / 2); return 1 - d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); }
function paired(Pm, Pb, filt) { const gs = G.filter(filt); if (!gs.length) return null; const cl = new Map(); for (const g of gs) { const d = br(Pm.get(g.i), g.y) - br(Pb.get(g.i), g.y); const c = cl.get(g.sid) || { s: 0, n: 0 }; c.s += d; c.n++; cl.set(g.sid, c); }
  const C = [...cl.values()], N = gs.length, mean = C.reduce((a, c) => a + c.s, 0) / N, se = Math.sqrt(C.reduce((a, c) => a + (c.s - mean * c.n) ** 2, 0)) / N, z = mean / se;
  return { n: N, series: C.length, delta: r5(mean), se: r5(se), z: r3(z), p2sided: r5(2 * (1 - Phi(Math.abs(z)))) }; }

const H1 = G.map((g) => g.h1), H2 = G.map((g) => g.h2);
const base = walk(null, false).pred;
const Dv = draftScore(V, H1, H2), W = walk(Dv);
const reproduce = { E2: paired(W.pred, base, isE2), lastCoef: { a: r3(W.last.a), b: r3(W.last.b) }, E2cut: CUT };

// ---- 2. permutation null: swap drafts within each game (breaks draft->result link, keeps hero frequencies, strength, results)
let seed = 20261214; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const nullZ = [], nullD = [];
for (let p = 0; p < PERMS; p++) {
  const A = [], B = []; for (const g of G) { if (rnd() < 0.5) { A.push(g.h2); B.push(g.h1); } else { A.push(g.h1); B.push(g.h2); } }
  // y stays with side a: swapping lineups means side a now "played" side b's heroes
  const Wp = walk(draftScore(V, A, B)); const r = paired(Wp.pred, base, isE2); nullZ.push(r.z); nullD.push(r.delta);
}
const sZ = [...nullZ].sort((a, b) => a - b);
const permutation = { perms: PERMS, seed: 20261214, method: "swap h1/h2 of every game with prob 0.5 (whole history), rerun chosen variant + weekly refit, E2 paired Brier", nullZ_min: sZ[0], nullZ_median: sZ[Math.floor(PERMS / 2)], nullZ_max: sZ.at(-1), nullDelta_mean: r5(nullD.reduce((a, b) => a + b, 0) / PERMS),
  countNullZ_le_observed: nullZ.filter((z) => z <= reproduce.E2.z).length, pPerm: r3((nullZ.filter((z) => z <= reproduce.E2.z).length + 1) / (PERMS + 1)) };

// ---- 3. split stability
const months = [...new Set(e2.map((g) => g.ds.slice(0, 7)))].sort();
const byMonth = Object.fromEntries(months.map((mo) => [mo, paired(W.pred, base, (g) => isE2(g) && g.ds.slice(0, 7) === mo)]));
const halves = { E2old: paired(W.pred, base, (g) => isE2(g) && g.ds < CUT), E2new: paired(W.pred, base, (g) => isE2(g) && g.ds >= CUT) };
const leagues = [...new Set(e2.map((g) => g.league))];
const byLeague = Object.fromEntries(leagues.map((L) => [L, paired(W.pred, base, (g) => isE2(g) && g.league === L)]).filter(([, v]) => v && v.n >= 40).sort((a, b) => a[1].delta - b[1].delta));
const leaveOneLeagueOut = Object.fromEntries(leagues.map((L) => [L, paired(W.pred, base, (g) => isE2(g) && g.league !== L)]).map(([L, v]) => [L, { delta: v.delta, z: v.z }]));
const looZ = Object.values(leaveOneLeagueOut).map((v) => v.z);
const other = { cross: paired(W.pred, base, (g) => isE2(g) && g.cross), domestic: paired(W.pred, base, (g) => isE2(g) && !g.cross), bo1: paired(W.pred, base, (g) => isE2(g) && g.bo === 1), bo3: paired(W.pred, base, (g) => isE2(g) && g.bo === 3), bo5plus: paired(W.pred, base, (g) => isE2(g) && g.bo >= 5),
  game1: paired(W.pred, base, (g) => isE2(g) && g.n === 1), game2plus: paired(W.pred, base, (g) => isE2(g) && g.n >= 2), preWindowAugTo0913: paired(W.pred, base, (g) => g.tier1 && g.ds >= "2026-08-14" && g.ds < E2) };
// weeks with model better vs worse
const weekSign = BLOCKS.filter(([b0]) => b0 >= E2).map(([b0, b1]) => paired(W.pred, base, (g) => isE2(g) && g.ds >= b0 && g.ds < b1)).filter(Boolean);
const stability = { byMonth, halves, byLeague_n40: byLeague, leaveOneLeagueOut_zRange: [Math.min(...looZ), Math.max(...looZ)], leaveOneLeagueOut, other, weekly: weekSign.map((w) => [w.n, w.delta]), weeksBetter: weekSign.filter((w) => w.delta < 0).length, weeksWorse: weekSign.filter((w) => w.delta > 0).length };

// ---- 4. alternative explanation: team identity residual with the SAME shrinkage/decay (k 40, HL 365), and a fast one (k 5, HL 45)
function teamRes(HL, k) { const st = new Map(), out = new Float64Array(G.length); const get = (key, t) => { let o = st.get(key); if (!o) { o = { n: 0, r: 0, t }; st.set(key, o); } const f = Math.pow(0.5, (t - o.t) / HL); o.n *= f; o.r *= f; o.t = t; return o; };
  for (const g of G) { const A = get(g.a, g.t), B = get(g.b, g.t); out[g.i] = A.r / (A.n + k) - B.r / (B.n + k); const p = sg(g.s); A.n++; A.r += g.y - p; B.n++; B.r += (1 - g.y) - (1 - p); } return out; }
const alt = {};
for (const [HL, k] of [[365, 40 / 5], [365, 40], [45, 5]]) { const T = teamRes(HL, k); const Wt = walk(T); alt[`team_HL${HL}_k${k}`] = { teamOnly: paired(Wt.pred, base, isE2), draftVsTeam: paired(W.pred, Wt.pred, isE2) }; }
// correlation between D and team residual (k 8 = 40/5 per hero)
const Tm = teamRes(365, 8); const xs = e2.map((g) => Dv[g.i]), ys = e2.map((g) => Tm[g.i]); const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
alt.corr_D_teamRes365_k8_E2 = r3(xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / Math.sqrt(xs.reduce((s, x) => s + (x - mx) ** 2, 0) * ys.reduce((s, y) => s + (y - my) ** 2, 0)));

// ---- 5. leakage hunt: duplicate games (same unordered pair, identical 10 heroes, within 48h, different series ids)
const dup = []; const byKey = new Map();
for (const g of G) { const k = [[...g.h1].sort().join(","), [...g.h2].sort().join(",")].sort().join("|"); const pair = [g.a, g.b].sort().join("~"); const kk = pair + "#" + k; const prev = byKey.get(kk); if (prev && prev.sid !== g.sid && Math.abs(g.t - prev.t) < 2) dup.push({ a: prev.sid, b: g.sid, date: g.ds, e2: isE2(g) }); byKey.set(kk, g); }
const leakage = { duplicateDraftedGames: dup.length, inE2: dup.filter((d) => d.e2).length, examples: dup.slice(0, 8) };

const OUT = { generated: "bs2-m04-draft " + new Date().toISOString(), command: "node scripts/mlbb/bs2-m04-draft.mjs", variant: V, nGames: G.length, nE2: e2.length, reproduce, permutation, stability, alternative: alt, leakage };
fs.writeFileSync(path.join(D.MD, "bs2-m04-draft.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ reproduce, permutation, halves, months: Object.fromEntries(Object.entries(byMonth).map(([k, v]) => [k, [v.n, v.delta, v.z]])), looZ: stability.leaveOneLeagueOut_zRange, weeks: [stability.weeksBetter, stability.weeksWorse], other: Object.fromEntries(Object.entries(other).map(([k, v]) => [k, v && [v.n, v.delta, v.z]])), alt, leakage: [leakage.duplicateDraftedGames, leakage.inE2] }, null, 1));
