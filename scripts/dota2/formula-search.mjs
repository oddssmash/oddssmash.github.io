// FORMULA SEARCH (test run, changes nothing in the model): thousands of formula variants for every Dota 2 market, each
// replayed strictly walk-forward (a game or series is predicted only from earlier games), scored from the start of the
// current DreamLeague cycle up to the newest game on file.
//  - Ratings warm up on all earlier history; only predictions from EVAL_START onward are scored.
//  - The evaluation period is split by date: SELECT (first 60% of games) and TEST (last 40%). The best variant per market is
//    chosen on SELECT only; its TEST numbers are reported next to the production formula's TEST numbers.
//  - Per-team (and, for team kills, per-lineup) choice of variant is tried the same way and kept only if TEST improves.
// Reads data/dota2/*.json (no network). Writes data/dota2/formula-search.json only. Does not import model.mjs (that script
// rewrites public-dota2/data when loaded); its loading, rating replay, draft layer and market formulas are copied here.
import path from "node:path";
import { DATA, readJSON, writeJSON } from "../lib/util.mjs";

const T_START = Date.now();
const D = path.join(DATA, "dota2");
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const shr = (w, n, k = 10) => (w + k / 2) / (n + k);
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const Phi = (z) => 0.5 * (1 + Math.tanh(0.7978845608 * (z + 0.044715 * z ** 3)));
const log = (...a) => console.log(`[${((Date.now() - T_START) / 1000).toFixed(1)}s]`, ...a);

// ---------------------------------------------------------------- load (as model.mjs)
const G = readJSON(path.join(D, "matches.json"), { matches: [] }).matches;
const LEAGUES = readJSON(path.join(D, "leagues.json"), {});
const PATCHES = readJSON(path.join(D, "patches.json"), { patches: [] }).patches;
const PNOTES = readJSON(path.join(D, "patchnotes.json"), null);
const FROZEN = readJSON(path.join(D, "frozen-params.json"), null)?.P || { K: 0.1, H: 730, w: 1, r0: 0, dw: 0.25 };
for (const g of G) {
  g.pick = [[], []]; g.ban = [[], []]; g.order = [];
  for (const x of g.dr ? g.dr.split(",") : []) { const p = x[0] === "p", s = +x[1], h = +x.slice(3); (p ? g.pick : g.ban)[s].push(h); g.order.push([p ? 1 : 0, s, h]); }
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot, k, d, a, gpm, lh] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero, k, d, a, gpm, lh }); }
  if (g.pick[0].length !== 5) g.pick = [g.lines[0].map((l) => l.hero), g.lines[1].map((l) => l.hero)];
  g.team = [g.r, g.d];
}
const BO = { 0: 1, 1: 3, 2: 5, 3: 2 };
const SER = new Map();
for (const g of G) { const k = g.sid ? `s${g.sid}` : `g${g.id}`; if (!SER.has(k)) SER.set(k, { key: k, games: [], bo: BO[g.st] ?? 1, league: g.lg }); SER.get(k).games.push(g); }
const series = [...SER.values()].map((s) => {
  s.games.sort((a, b) => a.t - b.t); const A = s.games[0].r, B = s.games[0].d; s.a = A; s.b = B; s.t = s.games[0].t;
  if (s.games.some((g) => !g.team.includes(A) || !g.team.includes(B))) return null;
  const wa = s.games.filter((g) => (g.rw ? g.r : g.d) === A).length, wb = s.games.length - wa; s.score = [wa, wb];
  const need = s.bo === 2 ? 2 : Math.ceil(s.bo / 2);
  s.complete = s.bo === 2 ? s.games.length === 2 : Math.max(wa, wb) >= need;
  s.draw = s.bo === 2 && wa === 1 && wb === 1;
  return s;
}).filter(Boolean).sort((a, b) => a.t - b.t);
log(`${G.length} games, ${series.length} series`);

// ---------------------------------------------------------------- evaluation start: the current DreamLeague cycle
// The newest DreamLeague season on file (main event or its qualifiers); the start is the first game of that season's leagues.
const lgStart = new Map(); for (const g of G) if (!lgStart.has(g.lg) || g.t < lgStart.get(g.lg)) lgStart.set(g.lg, g.t);
const DL = Object.values(LEAGUES).filter((l) => /dreamleague/i.test(l.name) && lgStart.has(l.id));
const seasonOf = (l) => +(/Season\s*(\d+)/i.exec(l.name)?.[1] || 0);
const curSeason = Math.max(...DL.map(seasonOf));
const curLeagues = DL.filter((l) => seasonOf(l) === curSeason);
const newestDL = [...DL].sort((a, b) => lgStart.get(b.id) - lgStart.get(a.id))[0];
const EVAL_START = process.env.DOTA_EVAL_FROM ? Date.parse(process.env.DOTA_EVAL_FROM) / 1000 : Math.min(...curLeagues.map((l) => lgStart.get(l.id)));
const DATA_END = G.at(-1).t;
log(`eval start ${new Date(EVAL_START * 1000).toISOString()} (${curLeagues.map((l) => l.name).join(" + ")}); newest DreamLeague event ${newestDL.name} from ${new Date(lgStart.get(newestDL.id) * 1000).toISOString().slice(0, 10)}`);

// ---------------------------------------------------------------- series math (closed form for Bo1/2/3, recursion for Bo5)
// returns [headline A, P(A 2-0 or sweep), P(B sweep), P(3 maps in Bo3)]
const cl = (q) => (q < 0.01 ? 0.01 : q > 0.99 ? 0.99 : q);
function seriesQuick(p, bo, d) {
  if (bo === 1) return [p, 0, 0, 0];
  const qw = cl(p + d), ql = cl(p - d);
  if (bo === 2) { const w = p * qw, draw = p * (1 - qw) + (1 - p) * ql; return [w + draw / 2, w, (1 - p) * (1 - ql), 0]; }
  if (bo === 3) { const s20 = p * qw, s02 = (1 - p) * (1 - ql), s21 = p * (1 - qw) * ql + (1 - p) * ql * qw; return [s20 + s21, s20, s02, 1 - s20 - s02]; }
  let win = 0; const go = (a, b, last, pr) => { if (a === 3) { win += pr; return; } if (b === 3) return; const q = cl(p + (last === 1 ? d : last === -1 ? -d : 0)); go(a + 1, b, 1, pr * q); go(a, b + 1, -1, pr * (1 - q)); };
  go(0, 0, 0, 1); return [win, 0, 0, 0];
}
// model.mjs seriesP (exact scores), for the production SWEEP_D fit
function seriesP(p, bo, d) {
  const need = bo === 2 ? 2 : Math.ceil(bo / 2), out = {}; let win = 0, draw = 0;
  const go = (a, b, last, pr) => { if (bo === 2 && a + b === 2) { out[`${a}-${b}`] = (out[`${a}-${b}`] || 0) + pr; if (a === 2) win += pr; else if (a === 1) draw += pr; return; }
    if (bo !== 2 && (a === need || b === need)) { out[`${a}-${b}`] = (out[`${a}-${b}`] || 0) + pr; if (a === need) win += pr; return; }
    const q = Math.min(0.99, Math.max(0.01, p + (last === 1 ? d : last === -1 ? -d : 0))); go(a + 1, b, 1, pr * q); go(a, b + 1, -1, pr * (1 - q)); };
  go(0, 0, 0, 1); return { win, draw, scores: out };
}
const headline = (s) => s.win + s.draw / 2;

// ---------------------------------------------------------------- draft tables (copied from model.mjs makeDraft)
function makeDraft(tau = 120 * DAY) {
  const H = new Map(), PR = new Map(), VS = new Map(), SH = new Map(), LO = new Map(); let clock = 0;
  const get = (M, k) => { let x = M.get(k); if (!x) M.set(k, (x = { n: 0, w: 0, b: 0, t: clock })); const f = Math.exp(-(clock - x.t) / tau); x.n *= f; x.w *= f; x.b *= f; x.t = clock; return x; };
  const peek = (M, k) => { const x = M.get(k); if (!x) return { n: 0, w: 0, b: 0 }; const f = Math.exp(-(clock - x.t) / tau); return { n: x.n * f, w: x.w * f, b: x.b * f }; };
  const pk = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  function logitOf(rad, dire) {
    let h = 0, c = 0;
    for (const x of rad) { const s = peek(H, x); h += logit(shr(s.w, s.n, 20)); } for (const x of dire) { const s = peek(H, x); h -= logit(shr(s.w, s.n, 20)); }
    for (const [side, sg] of [[rad, 1], [dire, -1]]) for (let i = 0; i < side.length; i++) for (let j = i + 1; j < side.length; j++) { const s = peek(PR, pk(side[i], side[j])); c += sg * logit(shr(s.w, s.n, 30)); }
    for (const x of rad) for (const y of dire) { const s = peek(VS, `${x}>${y}`); c += logit(shr(s.w, s.n, 30)); }
    return h + 0.5 * c;
  }
  function learn(g) {
    clock = g.t; const [R, Dd] = g.pick, rw = g.rw;
    for (const [side, won] of [[R, rw], [Dd, 1 - rw]]) { for (const x of side) { const s = get(H, x); s.n++; s.w += won; } for (let i = 0; i < side.length; i++) for (let j = i + 1; j < side.length; j++) { const s = get(PR, pk(side[i], side[j])); s.n++; s.w += won; } }
    for (const x of R) for (const y of Dd) { const a = get(VS, `${x}>${y}`); a.n++; a.w += rw; const b = get(VS, `${y}>${x}`); b.n++; b.w += 1 - rw; }
    for (const s of [0, 1]) for (const x of g.ban[s]) get(H, x).b++;
    if (g.dur < 30 * 60 || g.dur >= 40 * 60) { const M = g.dur < 30 * 60 ? SH : LO; for (const [side, won] of [[R, rw], [Dd, 1 - rw]]) for (const x of side) { const s = get(M, x); s.n++; s.w += won; } }
  }
  const patchShift = (changed = {}) => { const f0 = 0.7; for (const M of [H, SH, LO]) for (const [k, x] of M) { const c = changed[k] || 0, f = c >= 5 ? 0.35 : c >= 1 ? 0.55 : f0; x.n *= f; x.w *= f; x.b *= f; }
    for (const M of [PR, VS]) for (const [k, x] of M) { const ids = k.split(/[->]/).map(Number), c = Math.max(...ids.map((i) => changed[i] || 0)), f = c >= 5 ? 0.35 : c >= 1 ? 0.55 : f0; x.n *= f; x.w *= f; x.b *= f; } };
  return { patchShift, logitOf, learn };
}

// ---------------------------------------------------------------- replay order and integer indexes
const ORD = [];
series.forEach((s, si) => { s.si = si; s.g0 = ORD.length; for (const g of s.games) ORD.push(g); s.g1 = ORD.length; });
const NG = ORD.length, NS = series.length;
const tMap = new Map(), aMap = new Map(), ti = (id) => (tMap.has(id) ? tMap.get(id) : (tMap.set(id, tMap.size), tMap.size - 1)), ai = (id) => (aMap.has(id) ? aMap.get(id) : (aMap.set(id, aMap.size), aMap.size - 1));
const gT = new Float64Array(NG), gY = new Uint8Array(NG), gR = new Int32Array(NG), gD = new Int32Array(NG), gPrem = new Uint8Array(NG), gAR = [], gAD = [];
ORD.forEach((g, i) => { gT[i] = g.t; gY[i] = g.rw; gR[i] = ti(g.r); gD[i] = ti(g.d); gPrem[i] = LEAGUES[g.lg]?.tier === "premium" ? 1 : 0; gAR.push(g.lines[0].map((l) => ai(l.acc))); gAD.push(g.lines[1].map((l) => ai(l.acc))); g.oi = i; });
for (const s of series) { s.ai = ti(s.a); s.bi = ti(s.b); }
const NT = tMap.size, NA = aMap.size;

// ---------------------------------------------------------------- rating replay (model.mjs replay, ratings part, plus variant knobs)
// knobs beyond production: rs = roster-change shrink (team rating pulled toward r0 by rs when the five changes by 2+ players),
// tk = K multiplier in premium-tier games. Learning always uses the production running side edge (as model.mjs does).
function replayRatings(V, keepAll) {
  const { K, H, w, r0, kb = 2, rs = 0, tk = 1 } = V, HD = H * DAY;
  const tR = new Float64Array(NT), tN = new Int32Array(NT), tL = new Float64Array(NT), tI = new Uint8Array(NT), tLu = new Int32Array(NT).fill(-1);
  const pR = new Float64Array(NA), pN = new Int32Array(NA), pL = new Float64Array(NA), pI = new Uint8Array(NA);
  let sw = 20.8, sn = 40;
  const team = (i, t) => { if (!tI[i]) { tI[i] = 1; tR[i] = r0; tL[i] = t; return; } const f = Math.exp(-(t - tL[i]) / HD); tR[i] = r0 + (tR[i] - r0) * f; tL[i] = t; };
  const pl = (a, t) => { if (!pI[a]) { pI[a] = 1; pR[a] = r0; pL[a] = t; return; } if (pL[a] !== t) { const f = Math.exp(-(t - pL[a]) / HD); pR[a] = r0 + (pR[a] - r0) * f; pL[a] = t; } };
  const lu = (ref) => (ref < 0 ? null : (ref & 1 ? gAD : gAR)[ref >> 1]);
  const strength = (i, accs, t) => { if (!w || !accs || accs.length !== 5) return tR[i]; let s = 0; for (const a of accs) { pl(a, t); s += pR[a]; } return (1 - w) * tR[i] + (w * s) / 5; };
  const pgS = new Float64Array(NS), warmS = new Uint8Array(NS), base = new Float64Array(NG), warmG = new Uint8Array(NG);
  for (const s of series) {
    const A = s.ai, B = s.bi; team(A, s.t); team(B, s.t);
    warmS[s.si] = tN[A] >= 8 && tN[B] >= 8 ? 1 : 0;
    pgS[s.si] = strength(A, lu(tLu[A]), s.t) - strength(B, lu(tLu[B]), s.t);
    for (let gi = s.g0; gi < s.g1; gi++) {
      const t = gT[gi], R = gR[gi], Dd = gD[gi], aR = gAR[gi], aD = gAD[gi];
      team(R, t); team(Dd, t);
      if (rs) for (const [Ti, accs] of [[R, aR], [Dd, aD]]) { if (accs.length !== 5 || tLu[Ti] < 0) continue; const L = lu(tLu[Ti]); let ov = 0; for (const a of accs) if (L.includes(a)) ov++; if (ov < 4) tR[Ti] = r0 + (1 - rs) * (tR[Ti] - r0); }
      const b = strength(R, aR.length === 5 ? aR : lu(tLu[R]), t) - strength(Dd, aD.length === 5 ? aD : lu(tLu[Dd]), t);
      base[gi] = b; warmG[gi] = tN[R] >= 8 && tN[Dd] >= 8 ? 1 : 0;
      const y = gY[gi], err = y - lg(b + Math.log(sw / (sn - sw))), km = K * (gPrem[gi] ? tk : 1);
      tR[R] += km * (1 + kb / (1 + tN[R] / 10)) * err; tR[Dd] -= km * (1 + kb / (1 + tN[Dd] / 10)) * err; tN[R]++; tN[Dd]++;
      if (w) { for (const a of aR) { pl(a, t); pR[a] += km * (1 + kb / (1 + pN[a] / 10)) * err; pN[a]++; } for (const a of aD) { pl(a, t); pR[a] -= km * (1 + kb / (1 + pN[a] / 10)) * err; pN[a]++; } }
      if (aR.length === 5) tLu[R] = gi * 2; if (aD.length === 5) tLu[Dd] = gi * 2 + 1;
      sw += y; sn++;
    }
  }
  return { pgS, base, warmS, warmG };
}

// ---------------------------------------------------------------- side, draft, hero experience, first pick (one pass)
const PT = PATCHES.map((p) => ({ t: Date.parse(p.date) / 1000, patch: p.patch, changed: p.patch === PNOTES?.patch ? PNOTES.heroes : {} })).sort((a, b) => a.t - b.t);
const patchIdx = (t) => { let k = -1; for (let i = 0; i < PT.length; i++) if (t >= PT[i].t) k = i; return k; };
const SIDES = [{ id: "global", label: "running all-history Radiant rate (production)" }, { id: "none", label: "no side edge" },
  { id: "patch10", label: "per-patch Radiant rate, shrink 10 games to global", k: 10 }, { id: "patch30", label: "per-patch, shrink 30", k: 30 }, { id: "patch100", label: "per-patch, shrink 100", k: 100 },
  { id: "recent30", label: "Radiant rate, 30-day half-life", h: 30 }, { id: "recent90", label: "Radiant rate, 90-day half-life", h: 90 }];
const NSIDE = SIDES.length, sideL = SIDES.map(() => new Float64Array(NG));
const dl = new Float64Array(NG), cf1 = new Float64Array(NG), hasDraft = new Uint8Array(NG), hasCf = new Uint8Array(NG), fpL = new Float64Array(NG);
{
  const DR = makeDraft(), PQ = PT.filter((p) => p.t > (G[0]?.t || 0)).map((p) => ({ ...p }));
  let sw = 20.8, sn = 40; const pw = new Float64Array(PT.length + 1), pn = new Float64Array(PT.length + 1);
  const rec = SIDES.map(() => ({ n: 0, w: 0, t: 0 }));
  let fpN = 0, fpW = 0;
  const PH = new Map(), PA = new Map(), phGet = (M, k, t) => { let x = M.get(k); if (!x) M.set(k, (x = { n: 0, w: 0, t })); const f = Math.exp(-(t - x.t) / (365 * DAY)); x.n *= f; x.w *= f; x.t = t; return x; };
  const comfortOf = (L, t) => { let cw = 0, ce = 0; for (const l of L) { const a = phGet(PA, l.acc, t), h = phGet(PH, l.acc + ":" + l.hero, t), pwr = (a.w + 5) / (a.n + 10); cw += (h.w + 8 * pwr) / (h.n + 8) - pwr; ce += Math.log1p(h.n); } return [cw, ce]; };
  for (let gi = 0; gi < NG; gi++) {
    const g = ORD[gi], t = g.t, y = g.rw, glob = sw / sn, pi = patchIdx(t) + 1;
    SIDES.forEach((S, k) => {
      let v = 0;
      if (S.id === "global") v = logit(glob);
      else if (S.k) v = logit((pw[pi] + S.k * glob) / (pn[pi] + S.k));
      else if (S.h) { const r = rec[k], f = Math.pow(0.5, (t - r.t) / (S.h * DAY)); r.n *= f; r.w *= f; r.t = t; v = logit((r.w + 10 * glob) / (r.n + 10)); }
      sideL[k][gi] = v;
    });
    if (g.pick[0].length === 5 && g.pick[1].length === 5) { hasDraft[gi] = 1; dl[gi] = DR.logitOf(g.pick[0], g.pick[1]); }
    if (g.lines[0].length === 5 && g.lines[1].length === 5) { hasCf[gi] = 1; cf1[gi] = comfortOf(g.lines[0], t)[1] - comfortOf(g.lines[1], t)[1]; }
    const fp = g.order.find((o) => o[0] === 1);
    if (fp) { const v = logit(shr(fpW, fpN, 20)); fpL[gi] = fp[1] === 0 ? v : -v; }
    // learn (model.mjs order: patch shift, side, draft tables, player-on-hero)
    while (PQ.length && t >= PQ[0].t) { const pq = PQ.shift(); DR.patchShift(pq.changed); }
    sw += y; sn++; pw[pi] += y; pn[pi]++; SIDES.forEach((S, k) => { if (S.h) { rec[k].n++; rec[k].w += y; } });
    DR.learn(g);
    for (const [L, won] of [[g.lines[0], y], [g.lines[1], 1 - y]]) for (const l of L) { const a = phGet(PA, l.acc, t); a.n++; a.w += won; const h = phGet(PH, l.acc + ":" + l.hero, t); h.n++; h.w += won; }
    if (fp) { fpN++; fpW += (fp[1] === 0 ? y : 1 - y); }
  }
}
log("side / draft / experience features done");

// ---------------------------------------------------------------- production replay (all games kept) and production fits
const PROD_V = { K: FROZEN.K, H: FROZEN.H, w: FROZEN.w, r0: FROZEN.r0, kb: 2, rs: 0, tk: 1 };
const PRODR = replayRatings(PROD_V, true);
const pGame = new Float64Array(NG); for (let i = 0; i < NG; i++) pGame[i] = lg(PRODR.base[i] + sideL[0][i]); // model.mjs glog p
// production player-hero experience weight (model.mjs EXP): fitted on the older 70% of drafted warm games
const DGi = []; for (let i = 0; i < NG; i++) if (PRODR.warmG[i] && hasDraft[i]) DGi.push(i);
const dcut = Math.floor(DGi.length * 0.7);
const EXPP = (() => { const bOf = (i) => PRODR.base[i] + sideL[0][i] + FROZEN.dw * dl[i];
  const tr = DGi.slice(0, dcut).filter((i) => hasCf[i]), te = DGi.slice(dcut).filter((i) => hasCf[i]); let w = 0;
  for (let it = 0; it < 400; it++) { let g = 0; for (const i of tr) { const e = gY[i] - lg(bOf(i) + w * cf1[i]); g += e * cf1[i]; } w += (0.5 * (g - 5 * w)) / Math.max(1, tr.length); }
  const br = (ww) => te.reduce((t, i) => t + (lg(bOf(i) + ww * cf1[i]) - gY[i]) ** 2, 0) / Math.max(1, te.length);
  return { w, adopted: br(w) < br(0) - 0.0002 }; })();
// production calibration T (model.mjs: fitted on the older 70% of graded series with d = 0, adopted if it helps on the rest)
const GRs = series.filter((s) => s.complete && PRODR.warmS[s.si] && !s.draw), gcut = Math.floor(GRs.length * 0.7);
const brierT = (arr, T, d = 0) => arr.reduce((a, s) => { const p = headline(seriesP(lg(T * PRODR.pgS[s.si]), s.bo, d)), y = s.score[0] > s.score[1] ? 1 : 0; return a + (p - y) ** 2; }, 0) / Math.max(1, arr.length);
let bestT = 1; for (let T = 0.6; T <= 1.3001; T += 0.05) if (brierT(GRs.slice(0, gcut), T) < brierT(GRs.slice(0, gcut), bestT)) bestT = Math.round(T * 100) / 100;
const PROD_T = brierT(GRs.slice(gcut), bestT) < brierT(GRs.slice(gcut), 1) ? bestT : 1;
// production SWEEP_D (model.mjs SWEEP)
const PROD_D = (() => { const b3 = GRs.filter((s) => s.bo === 3 && Math.max(...s.score) === 2), cut = Math.floor(b3.length * 0.6);
  const ll = (arr, d) => arr.reduce((a, s) => a + Math.log(seriesP(lg(PROD_T * PRODR.pgS[s.si]), 3, d).scores[`${s.score[0]}-${s.score[1]}`] || 1e-6), 0) / Math.max(1, arr.length);
  let best = { d: 0, ll: -Infinity }; for (let d = 0; d <= 0.2001; d += 0.01) { const v = ll(b3.slice(0, cut), d); if (v > best.ll) best = { d: +d.toFixed(2), ll: v }; }
  return ll(b3.slice(cut), best.d) > ll(b3.slice(cut), 0) ? best.d : 0; })();
log(`production: T ${PROD_T}, sweep d ${PROD_D}, hero-exp w ${EXPP.w.toFixed(4)} (${EXPP.adopted ? "adopted" : "not adopted"})`);

// ---------------------------------------------------------------- evaluation rows and the SELECT / TEST split
const EG = []; for (let i = 0; i < NG; i++) if (gT[i] >= EVAL_START && PRODR.warmG[i]) EG.push(i);
const CUT_T = gT[EG[Math.floor(EG.length * 0.6)]];
const ES = series.filter((s) => s.t >= EVAL_START && s.complete && PRODR.warmS[s.si]);
log(`eval: ${EG.length} warm games, ${ES.length} complete warm series; SELECT/TEST cut ${new Date(CUT_T * 1000).toISOString()}`);

// ---------------------------------------------------------------- generic market evaluation
// rows: y (Uint8Array, default outcome), sel (Uint8Array 1 = SELECT), keys (per row: array of team / lineup keys)
// compute(vi, P, Y): fills P (chance of the event) and, if the event depends on the variant, Y.
function sums(P, Y, sel) {
  const o = [{ n: 0, b: 0, h: 0, n55: 0, h55: 0, n60: 0, h60: 0 }, { n: 0, b: 0, h: 0, n55: 0, h55: 0, n60: 0, h60: 0 }];
  for (let i = 0; i < P.length; i++) { const p = P[i], y = Y[i], q = p >= 0.5 ? p : 1 - p, hit = (p >= 0.5) === (y === 1) ? 1 : 0, x = o[sel[i] ? 0 : 1];
    x.n++; x.b += (p - y) ** 2; x.h += hit; if (q >= 0.55) { x.n55++; x.h55 += hit; } if (q >= 0.6) { x.n60++; x.h60 += hit; } }
  return o.map((x) => ({ n: x.n, brier: x.b / Math.max(1, x.n), hit: x.h / Math.max(1, x.n), n55: x.n55, hit55: x.n55 ? x.h55 / x.n55 : null, n60: x.n60, hit60: x.n60 ? x.h60 / x.n60 : null }));
}
const BANDS = [[0.5, 0.55], [0.55, 0.6], [0.6, 0.7], [0.7, 1.01]];
function full(P, Y, mask) {
  const idx = []; for (let i = 0; i < P.length; i++) if (mask(i)) idx.push(i);
  const n = idx.length, hit = idx.filter((i) => (P[i] >= 0.5) === (Y[i] === 1)).length, c = (lo) => idx.filter((i) => Math.max(P[i], 1 - P[i]) >= lo);
  const c55 = c(0.55), c60 = c(0.6), hh = (a) => a.filter((i) => (P[i] >= 0.5) === (Y[i] === 1)).length;
  return { n, hitRate: r3(hit / Math.max(1, n)), brier: r4(idx.reduce((a, i) => a + (P[i] - Y[i]) ** 2, 0) / Math.max(1, n)),
    calls55: c55.length, hit55: c55.length ? r3(hh(c55) / c55.length) : null, calls60: c60.length, hit60: c60.length ? r3(hh(c60) / c60.length) : null,
    bands: BANDS.map(([lo, hi]) => { const r = idx.filter((i) => { const q = Math.max(P[i], 1 - P[i]); return q >= lo && q < hi; }); return { band: `${Math.round(lo * 100)}-${Math.min(100, Math.round(hi * 100))}%`, n: r.length, said: r.length ? r3(r.reduce((a, i) => a + Math.max(P[i], 1 - P[i]), 0) / r.length) : null, real: r.length ? r3(hh(r) / r.length) : null }; }) };
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
function evalMarket({ name, y, sel, keys, variants, compute, prodVi, topK = 25, minTeam = 12, keyLabel = "team" }) {
  const n = y.length, P = new Float64Array(n), Y = new Uint8Array(n);
  const res = variants.map((v, vi) => { Y.set(y); compute(vi, P, Y); const [s, t] = sums(P, Y, sel); return { vi, s, t }; });
  const bySel = [...res].sort((a, b) => a.s.brier - b.s.brier || b.s.hit - a.s.hit);
  const win = bySel[0], prod = res[prodVi];
  const bestHit = [...res].sort((a, b) => b.s.hit - a.s.hit || a.s.brier - b.s.brier)[0];
  const probs = (vi) => { const p = new Float64Array(n), yy = new Uint8Array(n); yy.set(y); compute(vi, p, yy); return [p, yy]; };
  const [Pw, Yw] = probs(win.vi), [Pp, Yp] = probs(prodVi), [Ph, Yh] = probs(bestHit.vi);
  const isSel = (i) => sel[i] === 1, isTest = (i) => sel[i] === 0;
  const out = { variants: variants.length, rows: { select: sel.reduce((a, x) => a + x, 0), test: n - sel.reduce((a, x) => a + x, 0) },
    production: { params: variants[prodVi], select: full(Pp, Yp, isSel), test: full(Pp, Yp, isTest) },
    winner: { params: variants[win.vi], select: full(Pw, Yw, isSel), test: full(Pw, Yw, isTest) },
    top5: bySel.slice(1, 6).map((r) => ({ params: variants[r.vi], select: { brier: r4(r.s.brier), hitRate: r3(r.s.hit) }, test: { n: r.t.n, brier: r4(r.t.brier), hitRate: r3(r.t.hit), calls55: r.t.n55, hit55: r3(r.t.hit55) } })),
    bestBySelectHitRate: { params: variants[bestHit.vi], select: { brier: r4(bestHit.s.brier), hitRate: r3(bestHit.s.hit) }, test: full(Ph, Yh, isTest) },
    optimism: { bestSelectBrier: r4(win.s.brier), itsTestBrier: r4(win.t.brier), medianSelectBrier: r4(median(res.map((r) => r.s.brier))), medianTestBrier: r4(median(res.map((r) => r.t.brier))),
      bestSelectHit: r3(bestHit.s.hit), itsTestHit: r3(bestHit.t.hit), medianSelectHit: r3(median(res.map((r) => r.s.hit))), medianTestHit: r3(median(res.map((r) => r.t.hit))) } };
  const O = out.optimism; O.brierDropBeyondMedian = r4((O.itsTestBrier - O.bestSelectBrier) - (O.medianTestBrier - O.medianSelectBrier)); O.hitDropBeyondMedian = r3((O.bestSelectHit - O.itsTestHit) - (O.medianSelectHit - O.medianTestHit));
  // adoption: TEST hit rate +1.5 points on 150+ rows (Brier not worse), or TEST Brier lower by 0.002+ (hit rate not lower)
  const W = out.winner.test, Pd = out.production.test, dHit = (W.hitRate - Pd.hitRate) * 100, dB = W.brier - Pd.brier;
  out.delta = { hitPts: r3(dHit), brier: r4(dB) };
  out.adopted = JSON.stringify(variants[win.vi]) !== JSON.stringify(variants[prodVi]) && ((W.n >= 150 && dHit >= 1.5 && dB <= 0) || (dB <= -0.002 && dHit >= 0));
  // per-team (per-key) choice among the top-K SELECT variants
  if (keys) {
    const top = bySel.slice(0, topK), TP = top.map((r) => probs(r.vi)), groups = new Map();
    for (let i = 0; i < n; i++) if (sel[i]) for (const k of keys[i]) (groups.get(k) || groups.set(k, []).get(k)).push(i);
    const choice = new Map();
    for (const [k, rows] of groups) { if (rows.length < minTeam) continue; let best = -1, bb = Infinity; TP.forEach(([p, yy], j) => { const b = rows.reduce((a, i) => a + (p[i] - yy[i]) ** 2, 0); if (b < bb - 1e-12) { bb = b; best = j; } }); if (best > 0) choice.set(k, best); }
    const Pt = new Float64Array(n), Yt = new Uint8Array(n); let used = 0;
    for (let i = 0; i < n; i++) { const ch = keys[i].filter((k) => choice.has(k)).map((k) => choice.get(k));
      if (!ch.length) { Pt[i] = Pw[i]; Yt[i] = Yw[i]; continue; }
      // event must be the same for every chosen variant (map handicap: the favourite can differ); fall back to the global winner if not
      if (ch.some((j) => TP[j][1][i] !== Yw[i])) { Pt[i] = Pw[i]; Yt[i] = Yw[i]; continue; }
      Pt[i] = ch.reduce((a, j) => a + TP[j][0][i], 0) / ch.length; Yt[i] = Yw[i]; if (!sel[i]) used++; }
    const pt = full(Pt, Yt, isTest);
    out.perKey = { key: keyLabel, keysWithOwnChoice: choice.size, testRowsAffected: used, test: pt, beatsGlobal: (pt.brier <= W.brier - 0.001 && pt.hitRate >= W.hitRate) || (pt.hitRate >= W.hitRate + 0.015 && pt.brier <= W.brier) };
  }
  log(`${name}: ${variants.length} variants; TEST prod ${Pd.n} rows hit ${Pd.hitRate} Brier ${Pd.brier} | winner hit ${W.hitRate} Brier ${W.brier}${out.perKey ? ` | per-${keyLabel} hit ${out.perKey.test.hitRate} Brier ${out.perKey.test.brier}` : ""}`);
  return out;
}

// ---------------------------------------------------------------- rating variant grid (replays)
const RV = [];
for (const K of [0.06, 0.1, 0.15, 0.22]) for (const H of [180, 365, 730]) for (const w of [0, 0.5, 0.85, 1]) for (const r0 of [0, -0.3]) for (const kb of [0, 2]) for (const rs of w === 1 ? [0] : [0, 0.3]) for (const tk of [1, 1.5]) RV.push({ K, H, w, r0, kb, rs, tk });
let prodRi = RV.findIndex((v) => JSON.stringify(v) === JSON.stringify(PROD_V)); if (prodRi < 0) { RV.push(PROD_V); prodRi = RV.length - 1; }
const EGpos = new Map(EG.map((gi, j) => [gi, j]));
const RB = [], RS = [];
for (const v of RV) { const r = v === PROD_V || JSON.stringify(v) === JSON.stringify(PROD_V) ? PRODR : replayRatings(v); RB.push(Float64Array.from(EG, (gi) => r.base[gi])); RS.push(Float64Array.from(ES, (s) => r.pgS[s.si])); }
log(`${RV.length} rating replays done`);

const out = { generated: new Date().toISOString(), note: "Walk-forward test run. Nothing in the model was changed.", evalStart: new Date(EVAL_START * 1000).toISOString(),
  evalStartWhy: `First game of DreamLeague Season ${curSeason} (${curLeagues.map((l) => l.name).join(", ")}). Newest DreamLeague event on file: ${newestDL.name}, first game ${new Date(lgStart.get(newestDL.id) * 1000).toISOString().slice(0, 10)}.`,
  dataEnd: new Date(DATA_END * 1000).toISOString(), selectTestCut: new Date(CUT_T * 1000).toISOString(),
  production: { ratings: PROD_V, side: "global", T: PROD_T, sweepD: PROD_D, dw: FROZEN.dw, heroExpW: r4(EXPP.w), heroExpAdopted: EXPP.adopted },
  adoptionRule: "TEST hit rate +1.5 points on 150+ rows with Brier not worse, or TEST Brier lower by 0.002+ with hit rate not lower. Winner chosen by lowest SELECT Brier. Per-team choice kept only if TEST Brier -0.001 (hit rate not lower) or hit rate +1.5 points (Brier not worse) against the global winner.",
  markets: {} };

// ---------------------------------------------------------------- series markets
const TS = [...new Set([0.8, 0.9, 1, 1.1, PROD_T])], DS = [...new Set([0, 0.03, 0.05, 0.07, 0.1, 0.13, PROD_D])];
const SV = []; RV.forEach((r, ri) => { for (const T of TS) for (const d of DS) SV.push({ ri, T, d }); });
const sParams = (v) => ({ ...RV[v.ri], T: v.T, sweepD: v.d });
const svProd = SV.findIndex((v) => v.ri === prodRi && v.T === PROD_T && v.d === PROD_D);
{
  const rowsW = ES.map((s, j) => ({ s, j })).filter((x) => !x.s.draw);
  const y = Uint8Array.from(rowsW, (x) => (x.s.score[0] > x.s.score[1] ? 1 : 0)), sel = Uint8Array.from(rowsW, (x) => (x.s.t < CUT_T ? 1 : 0)), keys = rowsW.map((x) => [x.s.a, x.s.b]);
  out.markets.seriesWinner = evalMarket({ name: "series winner", y, sel, keys, variants: SV.map(sParams), prodVi: svProd,
    compute: (vi, P) => { const v = SV[vi], pg = RS[v.ri]; for (let i = 0; i < rowsW.length; i++) { const x = rowsW[i]; P[i] = seriesQuick(lg(v.T * pg[x.j]), x.s.bo, v.d)[0]; } } });
  const rows3 = ES.map((s, j) => ({ s, j })).filter((x) => x.s.bo === 3 && Math.max(...x.s.score) === 2);
  const sel3 = Uint8Array.from(rows3, (x) => (x.s.t < CUT_T ? 1 : 0)), keys3 = rows3.map((x) => [x.s.a, x.s.b]);
  out.markets.mapHandicap = evalMarket({ name: "map handicap 1.5", y: new Uint8Array(rows3.length), sel: sel3, keys: keys3, variants: SV.map(sParams), prodVi: svProd,
    compute: (vi, P, Y) => { const v = SV[vi], pg = RS[v.ri]; for (let i = 0; i < rows3.length; i++) { const x = rows3[i], q = seriesQuick(lg(v.T * pg[x.j]), 3, v.d), favA = q[0] >= 0.5; P[i] = favA ? q[1] : q[2]; Y[i] = favA ? (x.s.score[0] === 2 && x.s.score[1] === 0 ? 1 : 0) : (x.s.score[1] === 2 && x.s.score[0] === 0 ? 1 : 0); } } });
  out.markets.totalMaps = evalMarket({ name: "total maps 2.5", y: Uint8Array.from(rows3, (x) => (x.s.score[0] + x.s.score[1] === 3 ? 1 : 0)), sel: sel3, keys: keys3, variants: SV.map(sParams), prodVi: svProd,
    compute: (vi, P) => { const v = SV[vi], pg = RS[v.ri]; for (let i = 0; i < rows3.length; i++) { const x = rows3[i]; P[i] = seriesQuick(lg(v.T * pg[x.j]), 3, v.d)[3]; } } });
}

// ---------------------------------------------------------------- game winner, before the draft
const TG = [0.8, 0.9, 1, 1.1];
const GV = []; RV.forEach((r, ri) => { for (let si = 0; si < NSIDE; si++) for (const T of TG) GV.push({ ri, si, T }); });
const gParams = (v) => ({ ...RV[v.ri], side: SIDES[v.si].id, T: v.T });
const gvProd = GV.findIndex((v) => v.ri === prodRi && v.si === 0 && v.T === 1);
const yG = Uint8Array.from(EG, (gi) => gY[gi]), selG = Uint8Array.from(EG, (gi) => (gT[gi] < CUT_T ? 1 : 0)), keysG = EG.map((gi) => [ORD[gi].r, ORD[gi].d]);
out.markets.gameWinnerPreDraft = evalMarket({ name: "game winner (pre-draft)", y: yG, sel: selG, keys: keysG, variants: GV.map(gParams), prodVi: gvProd,
  compute: (vi, P) => { const v = GV[vi], b = RB[v.ri], S = sideL[v.si]; for (let j = 0; j < EG.length; j++) P[j] = lg(v.T * (b[j] + S[EG[j]])); } });

// ---------------------------------------------------------------- game winner, after the draft
// stage 2: the 20 best pre-draft variants on SELECT (rating x side x T), crossed with the draft layer knobs
const preRank = (() => { const n = EG.length, P = new Float64Array(n); return GV.map((v, vi) => { const b = RB[v.ri], S = sideL[v.si]; let s = 0, c = 0; for (let j = 0; j < n; j++) if (selG[j] && hasDraft[EG[j]]) { const p = lg(v.T * (b[j] + S[EG[j]])); s += (p - yG[j]) ** 2; c++; } return { vi, b: s / c }; }).sort((a, b) => a.b - b.b); })();
const preTop = [gvProd, ...preRank.filter((x) => x.vi !== gvProd).slice(0, 20).map((x) => x.vi)];
const EW = EXPP.w ? [0, EXPP.w * 0.5, EXPP.w, EXPP.w * 2] : [0, 0.02, 0.05, 0.1];
const prodEW = EXPP.adopted ? EXPP.w : 0; if (!EW.includes(prodEW)) EW.push(prodEW);
const DV = []; for (const pv of preTop) for (const dw of [...new Set([0, 0.1, 0.25, 0.4, 0.6, FROZEN.dw])]) for (const ew of EW) for (const fp of [0, 1]) for (const c of [0, 0.3, 0.6]) DV.push({ pv, dw, ew, fp, c });
const dvProd = DV.findIndex((v) => v.pv === gvProd && v.dw === FROZEN.dw && v.ew === prodEW && v.fp === 0 && v.c === 0);
const EGD = EG.map((gi, j) => ({ gi, j })).filter((x) => hasDraft[x.gi]);
out.markets.gameWinnerWithDraft = evalMarket({ name: "game winner (with draft)", y: Uint8Array.from(EGD, (x) => gY[x.gi]), sel: Uint8Array.from(EGD, (x) => (gT[x.gi] < CUT_T ? 1 : 0)), keys: EGD.map((x) => [ORD[x.gi].r, ORD[x.gi].d]),
  variants: DV.map((v) => ({ ...gParams(GV[v.pv]), dw: v.dw, heroExpW: r4(v.ew), firstPick: v.fp, upsetShrink: v.c })), prodVi: dvProd,
  compute: (vi, P) => { const v = DV[vi], g = GV[v.pv], b = RB[g.ri], S = sideL[g.si];
    for (let i = 0; i < EGD.length; i++) { const { gi, j } = EGD[i], L = g.T * (b[j] + S[gi]), dp = v.dw * dl[gi] + v.ew * cf1[gi] + v.fp * fpL[gi], pre = lg(L), post = lg(L + dp);
      const flagged = (pre < 0.45 && post - pre >= 0.05) || (pre > 0.55 && pre - post >= 0.05); P[i] = flagged && v.c ? lg(L + (1 - v.c) * dp) : post; } } });

// ---------------------------------------------------------------- kills and duration
const kOf = (g, s) => g.lines[s].reduce((a, l) => a + (l.k || 0), 0);
const KG = G.filter((g) => g.lines[0].length === 5 && g.lines[1].length === 5 && g.dur > 600), NK = KG.length;
const kA = Float64Array.from(KG, (g) => kOf(g, 0)), kB = Float64Array.from(KG, (g) => kOf(g, 1)), kDur = Float64Array.from(KG, (g) => g.dur), kT = Float64Array.from(KG, (g) => g.t);
const pById = new Map(ORD.map((g, i) => [g.id, pGame[i]]));
const plogK = Float64Array.from(KG, (g) => (pById.has(g.id) ? logit(Math.min(0.99, Math.max(0.01, pById.get(g.id)))) : 0));
function pace(alpha, k0, gRate) {
  const T = new Map(), glob = { k: 26, d: 38 * 60 }, eA = new Float64Array(NK), eB = new Float64Array(NK), eD = new Float64Array(NK);
  const tm = (id) => T.get(id) || T.set(id, { kf: glob.k / 2, ka: glob.k / 2, d: glob.d, n: 0 }).get(id);
  KG.forEach((g, i) => { const A = tm(g.r), B = tm(g.d), wA = A.n / (A.n + k0), wB = B.n / (B.n + k0), half = glob.k / 2;
    eA[i] = half + (wA * (A.kf - half)) / 2 + (wB * (B.ka - half)) / 2; eB[i] = half + (wB * (B.kf - half)) / 2 + (wA * (A.ka - half)) / 2; eD[i] = glob.d + (wA * (A.d - glob.d) + wB * (B.d - glob.d)) / 2;
    const ka = kA[i], kb = kB[i];
    for (const [X, kf, ka2] of [[A, ka, kb], [B, kb, ka]]) { X.kf += alpha * (kf - X.kf); X.ka += alpha * (ka2 - X.ka); X.d += alpha * (g.dur - X.d); X.n++; }
    glob.k += gRate * (ka + kb - glob.k); glob.d += gRate * (g.dur - glob.d); });
  return { eA, eB, eD };
}
// production pace choice (model.mjs PB) and its fits on the older 70% of games
const cutK = Math.floor(NK * 0.7);
let PB = null; for (const alpha of [0.08, 0.15, 0.25]) for (const k0 of [3, 8, 20]) { const r = pace(alpha, k0, 0.01); let m = 0; for (let i = 0; i < cutK; i++) m += (r.eA[i] + r.eB[i] - kA[i] - kB[i]) ** 2 + ((r.eD[i] - kDur[i]) / 60) ** 2; m /= cutK; if (!PB || m < PB.mse) PB = { alpha, k0, mse: m }; }
const PP = pace(PB.alpha, PB.k0, 0.01);
const KBp = (() => { let sxy = 0, sxx = 0; for (let i = 0; i < cutK; i++) { const l = plogK[i]; sxy += l * (kA[i] - kB[i] - (PP.eA[i] - PP.eB[i])); sxx += l * l; } return sxx ? sxy / sxx : 0; })();
const sdOf = (f) => { let a = 0; for (let i = 0; i < cutK; i++) a += f(i) ** 2; return Math.sqrt(a / cutK); };
const SDp = { tot: sdOf((i) => PP.eA[i] + PP.eB[i] - kA[i] - kB[i]), team: sdOf((i) => PP.eA[i] - kA[i]), mar: sdOf((i) => PP.eA[i] - PP.eB[i] + KBp * plogK[i] - (kA[i] - kB[i])), dur: sdOf((i) => (PP.eD[i] - kDur[i]) / 60) };
// hero pace (new): each hero's decayed record of game kills and minutes against the running pro average, walk-forward
const hk = new Float64Array(NK), hd = new Float64Array(NK);
{ const HM = new Map(), tau = 120 * DAY; let gk = 26, gd = 38; const get = (h, t) => { let x = HM.get(h); if (!x) HM.set(h, (x = { n: 0, sk: 0, sd: 0, t })); const f = Math.exp(-(t - x.t) / tau); x.n *= f; x.sk *= f; x.sd *= f; x.t = t; return x; };
  KG.forEach((g, i) => { const hs = [...g.pick[0], ...g.pick[1]]; let a = 0, b = 0; for (const h of hs) { const x = get(h, g.t); a += x.sk / (x.n + 20); b += x.sd / (x.n + 20); } hk[i] = a / hs.length; hd[i] = b / hs.length;
    const tot = kA[i] + kB[i], m = kDur[i] / 60; for (const h of hs) { const x = get(h, g.t); x.n++; x.sk += tot - gk; x.sd += m - gd; } gk += 0.01 * (tot - gk); gd += 0.01 * (m - gd); }); }
// eval rows, windows and reference lines (model.mjs KTEST: median of the 60 days before the game, x.5)
const KE = []; for (let i = 0; i < NK; i++) if (kT[i] >= EVAL_START) KE.push(i);
const WINS = [30, 60, 90], loW = WINS.map(() => new Int32Array(NK));
WINS.forEach((W, w) => { let lo = 0; for (let i = 0; i < NK; i++) { while (kT[lo] < kT[i] - W * DAY) lo++; loW[w][i] = lo; } });
const medOf = (arr) => { const a = [...arr].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const lineFor = (w) => KE.map((i) => { const lo = loW[w][i], tots = [], mins = []; for (let j = lo; j < i; j++) { tots.push(kA[j] + kB[j]); mins.push(kDur[j] / 60); } const tot = Math.floor(medOf(tots)) + 0.5; return { tot, team: Math.floor(tot / 2) + 0.5, dur: Math.floor(medOf(mins)) + 0.5 }; });
const LINES = WINS.map((W, w) => lineFor(w)), REF = 1; // reference line: 60-day median (production)
const nE = KE.length, selK = Uint8Array.from(KE, (i) => (kT[i] < CUT_T ? 1 : 0));
log(`kills: pace ${PB.alpha}/${PB.k0}, KB ${KBp.toFixed(2)}, ${nE} eval games`);

const PACEV = []; for (const alpha of [0.05, 0.08, 0.15, 0.25]) for (const k0 of [3, 8, 20]) for (const gRate of [0.01, 0.03]) PACEV.push({ alpha, k0, gRate });
const HW = [0, 0.5, 1], TAILS = ["empirical", "normalBias", "normalNoBias"];
// variant list for totals / team / duration: pace x heroPace x tail x window (+ production-style fixed-SD normal)
const KV = []; PACEV.forEach((pv, pi) => HW.forEach((hw) => { for (const tail of TAILS) for (const W of WINS) KV.push({ pi, hw, tail, W }); KV.push({ pi, hw, tail: "normalFixedSD", W: null }); }));
const KVkey = new Map(KV.map((v, i) => [`${v.pi}|${v.hw}|${v.tail}|${v.W}`, i]));
const HCV = []; PACEV.forEach((pv, pi) => HW.forEach((hw) => { for (const kbm of [0, 0.5, 1, 1.5]) { for (const tail of ["empirical", "normalBias"]) for (const W of WINS) HCV.push({ pi, hw, kbm, tail, W }); HCV.push({ pi, hw, kbm, tail: "normalFixedSD", W: null }); } }));
const HCkey = new Map(HCV.map((v, i) => [`${v.pi}|${v.hw}|${v.kbm}|${v.tail}|${v.W}`, i]));
const PM = { tot: new Float32Array(KV.length * nE), tA: new Float32Array(KV.length * nE), tB: new Float32Array(KV.length * nE), dur: new Float32Array(KV.length * nE), hc: new Float32Array(HCV.length * nE) };
const lineAlt = { tot: WINS.map(() => new Float32Array(KV.length * nE)), dur: WINS.map(() => new Float32Array(KV.length * nE)) }; // chances at 30/60/90-day lines (sensitivity)
const pNorm = (mu, line, mean, sd) => 1 - Phi((line - mu - mean) / Math.max(0.5, sd));
const L60 = LINES[REF];
PACEV.forEach((pv, pi) => {
  const r = pv.alpha === PB.alpha && pv.k0 === PB.k0 && pv.gRate === 0.01 ? PP : pace(pv.alpha, pv.k0, pv.gRate);
  for (const hw of HW) {
    const eA = new Float64Array(NK), eB = new Float64Array(NK), eD = new Float64Array(NK);
    for (let i = 0; i < NK; i++) { eA[i] = r.eA[i] + (hw * hk[i]) / 2; eB[i] = r.eB[i] + (hw * hk[i]) / 2; eD[i] = r.eD[i] + hw * hd[i] * 60; }
    const rT = new Float64Array(NK), rA = new Float64Array(NK), rB = new Float64Array(NK), rD = new Float64Array(NK);
    for (let i = 0; i < NK; i++) { rT[i] = kA[i] + kB[i] - eA[i] - eB[i]; rA[i] = kA[i] - eA[i]; rB[i] = kB[i] - eB[i]; rD[i] = (kDur[i] - eD[i]) / 60; }
    const KBS = [0, 0.5, 1, 1.5], rM = KBS.map((m) => { const a = new Float64Array(NK); for (let i = 0; i < NK; i++) a[i] = kA[i] - kB[i] - (eA[i] - eB[i] + m * KBp * plogK[i]); return a; });
    for (let e = 0; e < nE; e++) {
      const i = KE[e], muT = eA[i] + eB[i], muA = eA[i], muB = eB[i], muD = eD[i] / 60, Lr = L60[e];
      const l = plogK[i], favA = l >= 0, hcLine = Math.floor(Math.abs(KBp * l)) + 0.5;
      // one scan over the 90-day window, counting for the 30 / 60 / 90-day sub-windows
      const C = WINS.map(() => ({ n: 0, t: 0, a: 0, b: 0, d: 0, st: 0, st2: 0, sa: 0, sa2: 0, sd: 0, sd2: 0, m: KBS.map(() => ({ c: 0, s: 0, s2: 0 })), alt: WINS.map(() => ({ t: 0, d: 0 })) }));
      const muM = KBS.map((m) => eA[i] - eB[i] + m * KBp * l);
      for (let j = loW[2][i]; j < i; j++) {
        const ct = rT[j] > Lr.tot - muT, ca = (rA[j] > Lr.team - muA ? 1 : 0) + (rB[j] > Lr.team - muA ? 1 : 0), cb = (rA[j] > Lr.team - muB ? 1 : 0) + (rB[j] > Lr.team - muB ? 1 : 0), cd = rD[j] > Lr.dur - muD;
        for (let w = 0; w < 3; w++) { if (j < loW[w][i]) continue; const c = C[w];
          c.n++; if (ct) c.t++; c.a += ca; c.b += cb; if (cd) c.d++; c.st += rT[j]; c.st2 += rT[j] ** 2; c.sa += rA[j] + rB[j]; c.sa2 += rA[j] ** 2 + rB[j] ** 2; c.sd += rD[j]; c.sd2 += rD[j] ** 2;
          for (let k = 0; k < 4; k++) { const rm = rM[k][j], x = c.m[k]; if (favA ? rm > hcLine - muM[k] : rm < -hcLine - muM[k]) x.c++; x.s += rm; x.s2 += rm * rm; }
          for (let q = 0; q < 3; q++) { const Lq = LINES[q][e]; if (rT[j] > Lq.tot - muT) c.alt[q].t++; if (rD[j] > Lq.dur - muD) c.alt[q].d++; } }
      }
      WINS.forEach((W, w) => { const c = C[w], n = c.n, em = (k, nn = n) => (k + 0.5) / (nn + 1);
        const mt = c.st / n, sdt = Math.sqrt(Math.max(1e-9, c.st2 / n - mt * mt)), ma = c.sa / (2 * n), sda = Math.sqrt(Math.max(1e-9, c.sa2 / (2 * n) - ma * ma)), md = c.sd / n, sdd = Math.sqrt(Math.max(1e-9, c.sd2 / n - md * md));
        const rmsT = Math.sqrt(c.st2 / n), rmsA = Math.sqrt(c.sa2 / (2 * n)), rmsD = Math.sqrt(c.sd2 / n);
        const set = (tail, pt, pa, pb, pd) => { const vi = KVkey.get(`${pi}|${hw}|${tail}|${W}`), o = vi * nE + e; PM.tot[o] = pt; PM.tA[o] = pa; PM.tB[o] = pb; PM.dur[o] = pd; return o; };
        const o = set("empirical", em(c.t), em(c.a, 2 * n), em(c.b, 2 * n), em(c.d));
        for (let q = 0; q < 3; q++) { lineAlt.tot[q][o] = em(c.alt[q].t); lineAlt.dur[q][o] = em(c.alt[q].d); }
        set("normalBias", pNorm(muT, Lr.tot, mt, sdt), pNorm(muA, Lr.team, ma, sda), pNorm(muB, Lr.team, ma, sda), pNorm(muD, Lr.dur, md, sdd));
        set("normalNoBias", pNorm(muT, Lr.tot, 0, rmsT), pNorm(muA, Lr.team, 0, rmsA), pNorm(muB, Lr.team, 0, rmsA), pNorm(muD, Lr.dur, 0, rmsD));
        KBS.forEach((m, k) => { const x = c.m[k], mm = x.s / n, sdm = Math.sqrt(Math.max(1e-9, x.s2 / n - mm * mm));
          PM.hc[HCkey.get(`${pi}|${hw}|${m}|empirical|${W}`) * nE + e] = em(x.c);
          const z = favA ? pNorm(muM[k], hcLine, mm, sdm) : 1 - pNorm(muM[k], -hcLine, mm, sdm); PM.hc[HCkey.get(`${pi}|${hw}|${m}|normalBias|${W}`) * nE + e] = z; }); });
      { const o = KVkey.get(`${pi}|${hw}|normalFixedSD|null`) * nE + e; PM.tot[o] = pNorm(muT, Lr.tot, 0, SDp.tot); PM.tA[o] = pNorm(muA, Lr.team, 0, SDp.team); PM.tB[o] = pNorm(muB, Lr.team, 0, SDp.team); PM.dur[o] = pNorm(muD, Lr.dur, 0, SDp.dur); }
      KBS.forEach((m, k) => { PM.hc[HCkey.get(`${pi}|${hw}|${m}|normalFixedSD|null`) * nE + e] = favA ? pNorm(muM[k], hcLine, 0, SDp.mar) : 1 - pNorm(muM[k], -hcLine, 0, SDp.mar); });
    }
  }
});
log("kill / duration chance matrices done");
const prodPi = PACEV.findIndex((v) => v.alpha === PB.alpha && v.k0 === PB.k0 && v.gRate === 0.01);
const kvProd = KVkey.get(`${prodPi}|0|empirical|60`), hcProd = HCkey.get(`${prodPi}|0|1|normalFixedSD|null`);
const kParams = (v) => ({ ...PACEV[v.pi], heroPaceW: v.hw, tail: v.tail, windowDays: v.W, line: "median of the 60 days before the game, x.5" });
const keysK = KE.map((i) => [KG[i].r, KG[i].d]);
const fromM = (M, nRows = nE) => (vi, P) => { const o = vi * nRows; for (let e = 0; e < nRows; e++) P[e] = M[o + e]; };
out.markets.totalKills = evalMarket({ name: "total kills", y: Uint8Array.from(KE.map((i, e) => (kA[i] + kB[i] > L60[e].tot ? 1 : 0))), sel: selK, keys: keysK, variants: KV.map(kParams), prodVi: kvProd, compute: fromM(PM.tot) });
// team kills: two rows per game (Radiant team, Dire team)
{ const y = new Uint8Array(2 * nE), sel = new Uint8Array(2 * nE), keysT = [], keysL = [];
  KE.forEach((i, e) => { y[2 * e] = kA[i] > L60[e].team ? 1 : 0; y[2 * e + 1] = kB[i] > L60[e].team ? 1 : 0; sel[2 * e] = sel[2 * e + 1] = selK[e]; keysT.push([KG[i].r], [KG[i].d]); keysL.push([KG[i].lines[0].map((l) => l.acc).sort((a, b) => a - b).join("-")], [KG[i].lines[1].map((l) => l.acc).sort((a, b) => a - b).join("-")]); });
  const comp = (vi, P) => { const o = vi * nE; for (let e = 0; e < nE; e++) { P[2 * e] = PM.tA[o + e]; P[2 * e + 1] = PM.tB[o + e]; } };
  out.markets.teamKills = evalMarket({ name: "team kills", y, sel, keys: keysT, variants: KV.map(kParams), prodVi: kvProd, compute: comp });
  const byLineup = evalMarket({ name: "team kills (per lineup)", y, sel, keys: keysL, variants: KV.map(kParams), prodVi: kvProd, compute: comp, minTeam: 8, keyLabel: "lineup" });
  out.markets.teamKills.perLineup = byLineup.perKey; }
out.markets.killHandicap = evalMarket({ name: "kill handicap", y: Uint8Array.from(KE.map((i) => { const l = plogK[i], line = Math.floor(Math.abs(KBp * l)) + 0.5, m = kA[i] - kB[i]; return (l >= 0 ? m > line : -m > line) ? 1 : 0; })), sel: selK, keys: keysK,
  variants: HCV.map((v) => ({ ...PACEV[v.pi], heroPaceW: v.hw, ratingToMarginMult: v.kbm, tail: v.tail, windowDays: v.W, line: "floor(|KB x pre-game logit|) + 0.5, favourite side (production)" })), prodVi: hcProd, compute: fromM(PM.hc) });
out.markets.duration = evalMarket({ name: "duration", y: Uint8Array.from(KE.map((i, e) => (kDur[i] / 60 > L60[e].dur ? 1 : 0))), sel: selK, keys: keysK, variants: KV.map(kParams), prodVi: kvProd, compute: fromM(PM.dur) });

// line definition sensitivity (not used for selection): production and the duration / total-kills winners at 30 / 60 / 90-day median lines
{ const sens = {};
  for (const [mk, M, yOf] of [["totalKills", lineAlt.tot, (i, L) => kA[i] + kB[i] > L.tot], ["duration", lineAlt.dur, (i, L) => kDur[i] / 60 > L.dur]]) {
    const winVi = KV.findIndex((v) => JSON.stringify(kParams(v)) === JSON.stringify(out.markets[mk].winner.params)); sens[mk] = {};
    for (const [lab, vi] of [["production", kvProd], ["winner", winVi]]) { if (KV[vi].tail !== "empirical") { sens[mk][lab] = "winner is not an empirical-tail variant; not computed"; continue; }
      sens[mk][lab] = Object.fromEntries(WINS.map((W, q) => { const P = new Float64Array(nE), Y = Uint8Array.from(KE, (i, e) => (yOf(i, LINES[q][e]) ? 1 : 0)); for (let e = 0; e < nE; e++) P[e] = M[q][vi * nE + e]; return [`median${W}d`, full(P, Y, (e) => selK[e] === 0)]; })); } }
  out.lineDefinitionSensitivity = sens; }

out.kills = { productionPace: { alpha: PB.alpha, k0: PB.k0, gRate: 0.01 }, KB: r4(KBp), SD: Object.fromEntries(Object.entries(SDp).map(([k, v]) => [k, r4(v)])) };
out.totalVariants = Object.values(out.markets).reduce((a, m) => a + m.variants, 0);
out.runtimeSec = Math.round((Date.now() - T_START) / 1000);
writeJSON(path.join(D, "formula-search.json"), out, true);
log(`wrote data/dota2/formula-search.json (${out.totalVariants} variant evaluations)`);
