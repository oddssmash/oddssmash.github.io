// BS6: NBA COMBO PROPS brainstorm (PRA, P+R, P+A, R+A). Walk-forward from 2026-10-20 regular season:
// every idea's parameters are chosen on the older 60% of dates (by Brier), then judged on the newer 40%.
// Synthetic line = floor(avg of last 10 combo totals) + 0.5 (same as props-search.mjs).
// Real-line check: sportsbook PRA lines stored in public/data/sim/*.json comparison.props (stat "pra") for games already final.
// Read-only on existing data. Writes data/bs6-combos.json only.
// Run: node scripts/bs6-combos.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");
const SEASON_START = "2026-10-20";
const r4 = (x) => Math.round(x * 10000) / 10000;
const day = (d) => Date.parse(d.slice(0, 10));
function phi(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; }
const posGroup = (p = "") => { p = p.toUpperCase(); return p.includes("C") ? "C" : p.startsWith("G") ? "G" : "F"; };

const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date));
const evalG = games.filter((g) => g.date >= SEASON_START && g.stype === 2), CUT = evalG[Math.floor(evalG.length * 0.6)].date;

// real PRA book lines (only final games)
const realPRA = new Map(); const simDir = path.join(ROOT, "public", "data", "sim");
if (fs.existsSync(simDir)) for (const f of fs.readdirSync(simDir)) { try { const j = JSON.parse(fs.readFileSync(path.join(simDir, f), "utf8"));
  for (const p of j.comparison?.props || []) if (p.stat === "pra" && p.bookLine != null) realPRA.set(`${j.id}:${p.id}`, p.bookLine); } catch {} }

const K = ["pts", "reb", "ast"], MK = { pra: ["pts", "reb", "ast"], pr: ["pts", "reb"], pa: ["pts", "ast"], ra: ["reb", "ast"] };
const RA = [0.05, 0.1, 0.2], MA = [0.1, 0.25];
const P = new Map(), TA = new Map(), PACE = new Map(), NET = new Map(), TM = new Map(), LG = { pts: 0.48, reb: 0.21, ast: 0.12, pace: 100 };
const rows = [];
const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
for (const g of games) {
  const playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id)), dd = day(g.date), MISS = {};
  for (const t of [g.home, g.away]) { let m = 0; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!q || dd - d > 10 * 864e5) continue; if (!playing.has(id) && q.m[0.1] >= 20) m += q.m[0.1]; } MISS[t] = Math.min(0.4, m / 240); }
  const isEval = g.date >= SEASON_START && g.stype === 2;
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue;
    const t = pl.t, opp = t === g.home ? g.away : g.home, h = t === g.home ? 1 : -1;
    const minP = {}; for (const a of MA) minP[a] = pl.st ? (q.sm[a] ?? q.m[a]) : (q.bm[a] ?? q.m[a]);
    const comb = {}; for (const [mk, parts] of Object.entries(MK)) comb[mk] = parts.reduce((s, k) => s + pl[k], 0);
    // baseline for per-player residual tracking (ra 0.1, ma 0.25)
    const muB = {}; for (const [mk, parts] of Object.entries(MK)) muB[mk] = parts.reduce((s, k) => s + q.r[0.1][k], 0) * minP[0.25];
    if (isEval && minP[0.1] >= 14) {
      const oa = TA.get(opp), pT = PACE.get(t), pO = PACE.get(opp), E = (NET.get(t)?.v ?? 0) - (NET.get(opp)?.v ?? 0) + 2.5 * h;
      for (const [mk, parts] of Object.entries(MK)) {
        const last = q.last.slice(-10), avg10 = last.reduce((a, x) => a + x[mk], 0) / last.length; if (avg10 < 1.5) continue;
        const sorted = last.map((x) => x[mk]).sort((a, b) => a - b), med10 = (sorted[4] + sorted[5]) / 2;
        rows.push({ gid: g.id, id: pl.id, date: g.date, sel: g.date < CUT, mk, st: pl.st ? 1 : 0, pos: posGroup(pl.pos), h, miss: MISS[t],
          rate: Object.fromEntries(RA.map((a) => [a, Object.fromEntries(parts.map((k) => [k, q.r[a][k]]))])), minP,
          opp: Object.fromEntries(parts.map((k) => [k, oa ? oa[k] / (LG[k] * 240) : 1])), pace: pT && pO ? (pT.v + pO.v) / (2 * LG.pace) : 1,
          absE: Math.abs(E), pf36: q.pf36 ?? 3, minVar: q.mv ?? 30, dRes: q.dr[mk], dN: q.dn,
          tot: { 0.1: q.tot[mk][0.1], 0.2: q.tot[mk][0.2] }, med10, y: comb[mk], actMin: pl.min,
          compY: Object.fromEntries(parts.map((k) => [k, pl[k]])), line: Math.floor(avg10) + 0.5, real: mk === "pra" ? realPRA.get(`${g.id}:${pl.id}`) ?? null : null });
      } }
    // player residual dispersion update (uses only this game, applied after the row is stored)
    for (const mk of Object.keys(MK)) if (muB[mk] > 1) q.dr[mk] = q.dr[mk] == null ? (comb[mk] - muB[mk]) ** 2 / muB[mk] : q.dr[mk] + 0.05 * ((comb[mk] - muB[mk]) ** 2 / muB[mk] - q.dr[mk]);
    q.dn++; q.mv = q.mv == null ? (pl.min - minP[0.25]) ** 2 : q.mv + 0.05 * ((pl.min - minP[0.25]) ** 2 - q.mv);
  }
  // ---- updates after the game
  const team = {}; for (const t of [g.home, g.away]) { const ps = g.players.filter((p) => p.t === t && p.min); team[t] = { pts: 0, reb: 0, ast: 0, poss: 0 };
    for (const p of ps) { team[t].pts += p.pts; team[t].reb += p.reb; team[t].ast += p.ast; team[t].poss += (p.fga || 0) + 0.44 * (p.fta || 0) - (p.oreb || 0) + (p.to || 0); } }
  const mins = g.players.reduce((a, p) => a + (p.min || 0), 0), scale = mins > 0 ? 480 / mins : 1;
  for (const t of [g.home, g.away]) { const opp = t === g.home ? g.away : g.home, o = TA.get(t) || TA.set(t, {}).get(t); for (const k of K) ew(o, k, team[opp][k], 0.05);
    const pc = PACE.get(t) || PACE.set(t, {}).get(t), poss = (team[t].poss + team[opp].poss) / 2 * scale; ew(pc, "v", poss, 0.05); LG.pace += 0.005 * (poss - LG.pace);
    const nt = NET.get(t) || NET.set(t, {}).get(t), mar = (t === g.home ? g.hs - g.as : g.as - g.hs); ew(nt, "v", mar, 0.05); }
  for (const k of K) { const tot = g.players.reduce((a, p) => a + (p.min ? p[k] : 0), 0); if (mins) LG[k] += 0.01 * (tot / mins - LG[k]); }
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue;
    const q = P.get(pl.id) || P.set(pl.id, { n: 0, dn: 0, r: Object.fromEntries(RA.map((a) => [a, {}])), m: {}, sm: {}, bm: {}, last: [], dr: {}, tot: Object.fromEntries(Object.keys(MK).map((mk) => [mk, {}])) }).get(pl.id);
    q.n++; for (const a of MA) { ew(q.m, a, pl.min, a); ew(pl.st ? q.sm : q.bm, a, pl.min, a); }
    for (const a of RA) for (const k of K) ew(q.r[a], k, pl[k] / pl.min, a);
    const c = {}; for (const [mk, parts] of Object.entries(MK)) { c[mk] = parts.reduce((s, k) => s + pl[k], 0); for (const a of [0.1, 0.2]) ew(q.tot[mk], a, c[mk], a); }
    q.pf36 = q.pf36 == null ? (pl.pf || 0) * 36 / pl.min : q.pf36 + 0.1 * ((pl.pf || 0) * 36 / pl.min - q.pf36);
    q.last.push(c); if (q.last.length > 20) q.last.shift(); (TM.get(pl.t) || TM.set(pl.t, new Map()).get(pl.t)).set(pl.id, dd); }
}

// ---------- model pieces ----------
// mean
function meanOf(x, v) {
  if (v.direct) { const d = v.direct === "med" ? x.med10 : x.tot[v.direct]; const s = sumMean(x, v); return v.blend != null ? (v.blend * d + (1 - v.blend) * s) * v.b : d * v.b; }
  return sumMean(x, v) * v.b;
}
function minutesOf(x, v) { let m = x.minP[v.ma];
  if (v.bc && x.st) m *= 1 - v.bc * Math.max(0, x.absE - 6) / 10;
  if (v.fc) m *= 1 - v.fc * Math.max(0, x.pf36 - 4);
  return m; }
function sumMean(x, v) { const m = minutesOf(x, v); let s = 0;
  for (const k of Object.keys(x.opp)) { const a = v.ka?.[k] ?? v.ra; let f = x.rate[a][k] * m;
    if (v.ox) f *= Math.pow(Math.max(0.6, Math.min(1.6, x.opp[k])), v.ox * 0.6);
    if (v.px) f *= Math.pow(Math.max(0.85, Math.min(1.15, x.pace)), v.px);
    if (v.ob) f *= 1 + v.ob * (v.obk ? v.obk[k] : 1) * x.miss;
    s += f; }
  return s * (1 + 0.012 * x.h); }
// variance (fitted pieces D come from SELECT rows only)
function varOf(x, v, mu, F) {
  let s2;
  if (v.sv === "indep") s2 = Object.keys(x.opp).reduce((a, k) => a + F.Dk[k] * mu * (x.rate[v.ra][k] / Object.keys(x.opp).reduce((t, kk) => t + x.rate[v.ra][kk], 0)), 0);
  else if (v.sv === "pos") s2 = F.Dpos[x.mk + x.pos] * mu;
  else if (v.sv === "player") { const w = Math.min(x.dN, 60) / 20, dp = x.dRes ?? F.D[x.mk]; s2 = ((w * dp + v.kp * F.D[x.mk]) / (w + v.kp)) * mu; }
  else if (v.sv === "minutes") { const rs = mu / Math.max(1, minutesOf(x, v)); s2 = F.Dc[x.mk] * mu + v.km * rs * rs * Math.min(120, x.minVar); }
  else s2 = F.D[x.mk] * mu;
  let sd = v.dm * Math.sqrt(Math.max(0.3, s2));
  if (v.bv && x.st) sd *= 1 + v.bv * Math.max(0, x.absE - 6) / 10;
  if (v.fv) sd *= 1 + v.fv * Math.max(0, x.pf36 - 4);
  return sd * sd;
}
function nbOver(mu, v2, line) { // P(Y > line), Y ~ NB(mean mu, var v2) (Poisson if v2 <= mu)
  const L = Math.floor(line); if (mu <= 0) return 0;
  let cdf = 0;
  if (v2 <= mu * 1.001) { let p = Math.exp(-mu); for (let y = 0; y <= L; y++) { cdf += p; p *= mu / (y + 1); } }
  else { const r = mu * mu / (v2 - mu), pp = r / (r + mu); let p = Math.pow(pp, r); for (let y = 0; y <= L; y++) { cdf += p; p *= (y + r) / (y + 1) * (1 - pp); } }
  return Math.max(0, Math.min(1, 1 - cdf));
}
function prob(x, v, F, line) { const mu = meanOf(x, v), s2 = varOf(x, v, mu, F);
  let q = v.dist === "nb" ? nbOver(mu, s2, line) : 1 - phi((line - mu) / Math.sqrt(s2));
  if (v.shr != null) q = 0.5 + v.shr * (q - 0.5);
  return Math.min(0.999, Math.max(0.001, q)); }
// fit dispersion constants on SELECT rows for a given mean variant
function fit(v, mk) { const S = rows.filter((x) => x.sel && x.mk === mk), F = { D: {}, Dk: {}, Dpos: {}, Dc: {} };
  let a = 0, b = 0, c = 0, d = 0; const pa = {}, pb = {};
  for (const x of S) { const mu = meanOf(x, v); a += (x.y - mu) ** 2; b += mu;
    const mc = sumMean({ ...x, minP: { ...x.minP, [v.ma]: x.actMin } }, { ...v, bc: 0, fc: 0 }) * v.b; c += (x.y - mc) ** 2; d += mc;
    pa[x.pos] = (pa[x.pos] || 0) + (x.y - mu) ** 2; pb[x.pos] = (pb[x.pos] || 0) + mu; }
  F.D[mk] = a / b; F.Dc[mk] = c / d; for (const p of ["G", "F", "C"]) F.Dpos[mk + p] = pb[p] ? pa[p] / pb[p] : F.D[mk];
  // single-component dispersions (for the independence variant)
  for (const k of MK[mk]) { let e = 0, f = 0; for (const x of S) { const m = x.rate[v.ra][k] * x.minP[v.ma] * v.b; e += (x.compY[k] - m) ** 2; f += m; } F.Dk[k] = e / f; }
  return F; }
function score(v, mk, part, F, useReal = false) { let n = 0, br = 0, cN = 0, cH = 0;
  for (const x of rows) { if (x.mk !== mk) continue; const line = useReal ? x.real : x.line; if (line == null) continue;
    if (!useReal && x.sel !== (part === "select")) continue;
    const q = prob(x, v, F, line), y = x.y > line ? 1 : 0; n++; br += (q - y) ** 2; if (Math.max(q, 1 - q) >= 0.6) { cN++; if ((q >= 0.5) === (y === 1)) cH++; } }
  return { n, brier: n ? br / n : null, n60: cN, hit60: cN ? cH / cN : null }; }

// ---------- ideas: each a grid; best chosen per market on SELECT ----------
const BASE = { ra: 0.05, ma: 0.1, b: 1, dm: 1, ox: 0, px: 0, ob: 0, bc: 0, fc: 0, bv: 0, fv: 0, dist: "normal", sv: "pooled" };
const grid = (o) => { let out = [{}]; for (const [k, vals] of Object.entries(o)) out = out.flatMap((g) => vals.map((val) => ({ ...g, [k]: val }))); return out; };
const TUNE = { ra: RA, ma: MA, b: [0.94, 0.97, 1], dm: [0.9, 1, 1.1, 1.2] };
const IDEAS = {
  I01_sum_components_baseline: grid({ ...TUNE }),
  I02_direct_combo_ewma_totals: grid({ ...TUNE, ra: [0.05], direct: [0.1, 0.2] }),
  I03_direct_combo_median10: grid({ ...TUNE, ra: [0.05], direct: ["med"] }),
  I04_blend_direct_and_sum: grid({ ...TUNE, direct: [0.1, 0.2], blend: [0.25, 0.5] }),
  I05_per_component_decay: grid({ ma: MA, b: TUNE.b, dm: TUNE.dm, ra: [0.05], ka: [{ pts: 0.05, reb: 0.1, ast: 0.1 }, { pts: 0.1, reb: 0.05, ast: 0.05 }, { pts: 0.05, reb: 0.2, ast: 0.1 }, { pts: 0.1, reb: 0.1, ast: 0.2 }] }),
  I06_variance_independent_components: grid({ ...TUNE, sv: ["indep"] }),
  I07_variance_per_position: grid({ ...TUNE, sv: ["pos"] }),
  I08_variance_per_player_shrunk: grid({ ...TUNE, sv: ["player"], kp: [1, 3, 9] }),
  I09_minutes_first_shock: grid({ ...TUNE, sv: ["minutes"], km: [0.5, 1, 1.5] }),
  I10_blowout_minutes_cut: grid({ ...TUNE, bc: [0.03, 0.06, 0.1], bv: [0, 0.1] }),
  I11_foul_trouble_cut: grid({ ...TUNE, fc: [0.02, 0.05], fv: [0, 0.05] }),
  I12_teammate_absence: grid({ ...TUNE, ob: [0.5, 1], obk: [null, { pts: 1, reb: 0.5, ast: 1 }] }),
  I13_opponent_pace: grid({ ...TUNE, px: [0.5, 1, 1.5] }),
  I14_opponent_allowed: grid({ ...TUNE, ox: [0.5, 1] }),
  I15_negative_binomial_tails: grid({ ...TUNE, dist: ["nb"] }),
  I16_probability_shrink: grid({ ...TUNE, shr: [0.8, 0.9] }),
};
const out = { cut: CUT, seasonStart: SEASON_START, rowsSelect: {}, rowsTest: {}, ideas: {}, final: {}, realPRA: {} };
for (const mk of Object.keys(MK)) { out.rowsSelect[mk] = rows.filter((x) => x.mk === mk && x.sel).length; out.rowsTest[mk] = rows.filter((x) => x.mk === mk && !x.sel).length; }
const fitCache = new Map(); const fitOf = (v, mk) => { const key = mk + JSON.stringify(v); if (!fitCache.has(key)) fitCache.set(key, fit(v, mk)); return fitCache.get(key); };
function pickBest(cands, mk) { let best = null; for (const c of cands) { const v = { ...BASE, ...c }, F = fitOf(v, mk), s = score(v, mk, "select", F); if (!best || s.brier < best.s.brier) best = { v, s, F }; } return best; }
let configsTried = 0;
for (const [name, cands] of Object.entries(IDEAS)) {
  const per = {}; let n = 0, br = 0, c60 = 0, h60 = 0;
  for (const mk of Object.keys(MK)) { const b = pickBest(cands, mk); configsTried += cands.length; const t = score(b.v, mk, "test", b.F);
    per[mk] = { params: b.v, selectBrier: r4(b.s.brier), testBrier: r4(t.brier), n: t.n, n60: t.n60, hit60: t.hit60 == null ? null : r4(t.hit60) };
    n += t.n; br += t.brier * t.n; c60 += t.n60; h60 += (t.hit60 || 0) * t.n60; }
  out.ideas[name] = { testBrierPooled: r4(br / n), hit60Pooled: r4(h60 / c60), n, n60: c60, perMarket: per };
  console.log(name, JSON.stringify({ testBrier: out.ideas[name].testBrierPooled, hit60: out.ideas[name].hit60Pooled, n, n60: c60 }));
}
// ---------- final: greedy forward combination of ideas per market, chosen on SELECT only ----------
const ADDONS = { ox: [0.5, 1], px: [0.5, 1, 1.5], ob: [0.5, 1], bc: [0.03, 0.06, 0.1], fc: [0.02, 0.05], dist: ["nb"], sv: ["pos", "minutes", "player"], km: [0.5, 1, 1.5], kp: [1, 3, 9], shr: [0.9] };
for (const mk of Object.keys(MK)) {
  let cur = pickBest(IDEAS.I01_sum_components_baseline, mk), improved = true, steps = [];
  while (improved) { improved = false; let bestStep = null;
    for (const [k, vals] of Object.entries(ADDONS)) { if (k === "km" && cur.v.sv !== "minutes") continue; if (k === "kp" && cur.v.sv !== "player") continue;
      for (const val of vals) { if (cur.v[k] === val) continue;
        const cands = grid({ b: TUNE.b, dm: TUNE.dm }).map((t) => ({ ...cur.v, ...t, [k]: val, ...(k === "sv" && val === "minutes" ? { km: 1 } : {}), ...(k === "sv" && val === "player" ? { kp: 3 } : {}) }));
        const b = pickBest(cands, mk); configsTried += cands.length; if (b.s.brier < (bestStep?.s.brier ?? cur.s.brier) - 0.0002) bestStep = { ...b, add: `${k}=${JSON.stringify(val)}` }; } }
    if (bestStep) { cur = bestStep; steps.push(bestStep.add); improved = true; } }
  const t = score(cur.v, mk, "test", cur.F), base = pickBest(IDEAS.I01_sum_components_baseline, mk), tb = score(base.v, mk, "test", base.F);
  // paired bootstrap over test dates: Brier(final) - Brier(baseline)
  const dates = [...new Set(rows.filter((x) => x.mk === mk && !x.sel).map((x) => x.date.slice(0, 10)))], byD = new Map();
  for (const x of rows) { if (x.mk !== mk || x.sel) continue; const y = x.y > x.line ? 1 : 0, d = (prob(x, cur.v, cur.F, x.line) - y) ** 2 - (prob(x, base.v, base.F, x.line) - y) ** 2;
    const k = x.date.slice(0, 10), o = byD.get(k) || byD.set(k, { s: 0, n: 0 }).get(k); o.s += d; o.n++; }
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, diffs = [];
  for (let i = 0; i < 1000; i++) { let s = 0, n = 0; for (let j = 0; j < dates.length; j++) { const o = byD.get(dates[Math.floor(rnd() * dates.length)]); s += o.s; n += o.n; } diffs.push(s / n); }
  diffs.sort((a, b) => a - b);
  out.final[mk] = { steps, params: cur.v, fitted: { D: r4(cur.F.D[mk]), Dc: r4(cur.F.Dc[mk]), Dpos: Object.fromEntries(Object.entries(cur.F.Dpos).map(([k, v]) => [k, r4(v)])) },
    selectBrier: r4(cur.s.brier), testBrier: r4(t.brier), n: t.n, n60: t.n60, hit60: r4(t.hit60),
    baselineSelectBrier: r4(base.s.brier), baselineTestBrier: r4(tb.brier), baselineHit60: r4(tb.hit60), baselineN60: tb.n60,
    testBrierDiffVsBaseline: r4(t.brier - tb.brier), bootstrap95: [r4(diffs[25]), r4(diffs[974])] };
  console.log("FINAL", mk, JSON.stringify(out.final[mk]));
}
// ---------- variance structure check on SELECT rows: Var(combo resid) / sum Var(component resid), per position ----------
out.covarianceRatio = {};
for (const mk of ["pra", "pr", "pa", "ra"]) for (const p of ["G", "F", "C"]) {
  const S = rows.filter((x) => x.sel && x.mk === mk && x.pos === p); if (!S.length) continue; let vc = 0, vs = 0;
  for (const x of S) { let rs = 0; for (const k of MK[mk]) { const m = x.rate[0.05][k] * x.minP[0.1], e = x.compY[k] - m; rs += e; vs += e * e; } vc += rs * rs; }
  out.covarianceRatio[mk + "_" + p] = { n: S.length, ratio: r4(vc / vs) }; }
console.log("covarianceRatio", JSON.stringify(out.covarianceRatio));
// ---------- real sportsbook PRA lines (final games only) ----------
{ const mk = "pra", f = out.final.pra, F = fitOf(f.params, mk), base = pickBest(IDEAS.I01_sum_components_baseline, mk);
  const rf = score(f.params, mk, "test", F, true), rb = score(base.v, mk, "test", base.F, true), rr = rows.filter((x) => x.mk === "pra" && x.real != null);
  out.realPRA = { linesFound: realPRA.size, matchedRows: rr.length, dates: [...new Set(rr.map((x) => x.date.slice(0, 10)))].sort(), overRate: r4(rr.filter((x) => x.y > x.real).length / Math.max(1, rr.length)),
    final: { brier: rf.brier == null ? null : r4(rf.brier), n: rf.n, n60: rf.n60, hit60: rf.hit60 == null ? null : r4(rf.hit60) },
    baseline: { brier: rb.brier == null ? null : r4(rb.brier), n: rb.n, n60: rb.n60, hit60: rb.hit60 == null ? null : r4(rb.hit60) } };
  console.log("realPRA", JSON.stringify(out.realPRA)); }
out.configsTried = configsTried;
fs.writeFileSync(path.join(DATA, "bs6-combos.json"), JSON.stringify({ updated: new Date().toISOString(), ...out }, null, 1));
console.log("configsTried", configsTried, "wrote data/bs6-combos.json");
