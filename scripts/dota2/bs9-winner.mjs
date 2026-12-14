// BS9 WINNER BRAINSTORM (test run, changes nothing in the model): series winner, game winner (pre-draft and with draft),
// map handicap 1.5 (favourite 2-0 in Bo3) and total maps 2.5 (Bo3 goes to 3 maps).
// Every idea is a walk-forward feature (built only from earlier games) added to the production logit with one coefficient,
// or a replay knob. Coefficients are chosen on SELECT (older 60% of eval rows by date) by lowest Brier; judged on TEST
// (newer 40%). Results since 2026-10-09 are reported too (a subset of TEST). Reads data/dota2/*.json only (no network).
// Writes data/dota2/bs9-winner.json only. Loading, replay, side and draft code copied from scripts/dota2/formula-search.mjs.
// Run: node scripts/dota2/bs9-winner.mjs   (optional env BS9_EVAL_FROM=YYYY-MM-DD, default 2025-10-01)
import path from "node:path";
import { DATA, readJSON, writeJSON } from "../lib/util.mjs";

const T0 = Date.now();
const D = path.join(DATA, "dota2");
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400, HOUR = 3600;
const shr = (w, n, k = 10) => (w + k / 2) / (n + k);
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);

// ---------------------------------------------------------------- load (as formula-search.mjs)
const G = readJSON(path.join(D, "matches.json"), { matches: [] }).matches;
const LEAGUES = readJSON(path.join(D, "leagues.json"), {});
const PATCHES = readJSON(path.join(D, "patches.json"), { patches: [] }).patches;
const PNOTES = readJSON(path.join(D, "patchnotes.json"), null);
const PLAYERS = readJSON(path.join(D, "players.json"), { players: {} }).players;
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

const cl = (q) => (q < 0.01 ? 0.01 : q > 0.99 ? 0.99 : q);
// [headline A, P(A 2-0), P(B 2-0), P(3 maps in Bo3)]
function seriesQuick(p, bo, d) {
  if (bo === 1) return [p, 0, 0, 0];
  const qw = cl(p + d), ql = cl(p - d);
  if (bo === 2) { const w = p * qw, draw = p * (1 - qw) + (1 - p) * ql; return [w + draw / 2, w, (1 - p) * (1 - ql), 0]; }
  if (bo === 3) { const s20 = p * qw, s02 = (1 - p) * (1 - ql), s21 = p * (1 - qw) * ql + (1 - p) * ql * qw; return [s20 + s21, s20, s02, 1 - s20 - s02]; }
  let win = 0; const go = (a, b, last, pr) => { if (a === 3) { win += pr; return; } if (b === 3) return; const q = cl(p + (last === 1 ? d : last === -1 ? -d : 0)); go(a + 1, b, 1, pr * q); go(a, b + 1, -1, pr * (1 - q)); };
  go(0, 0, 0, 1); return [win, 0, 0, 0];
}

// ---------------------------------------------------------------- draft tables (copied)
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

// ---------------------------------------------------------------- indexes
const ORD = [];
series.forEach((s, si) => { s.si = si; s.g0 = ORD.length; s.games.forEach((g, k) => { g.sIdx = si; g.gNo = k; ORD.push(g); }); s.g1 = ORD.length; });
const NG = ORD.length, NS = series.length;
const tMap = new Map(), aMap = new Map(), ti = (id) => (tMap.has(id) ? tMap.get(id) : (tMap.set(id, tMap.size), tMap.size - 1)), ai = (id) => (aMap.has(id) ? aMap.get(id) : (aMap.set(id, aMap.size), aMap.size - 1));
const gT = new Float64Array(NG), gY = new Uint8Array(NG), gR = new Int32Array(NG), gD = new Int32Array(NG), gPrem = new Uint8Array(NG), gAR = [], gAD = [];
ORD.forEach((g, i) => { gT[i] = g.t; gY[i] = g.rw; gR[i] = ti(g.r); gD[i] = ti(g.d); gPrem[i] = LEAGUES[g.lg]?.tier === "premium" ? 1 : 0; gAR.push(g.lines[0].map((l) => ai(l.acc))); gAD.push(g.lines[1].map((l) => ai(l.acc))); g.oi = i; });
for (const s of series) { s.ai = ti(s.a); s.bi = ti(s.b); }
const NT = tMap.size, NA = aMap.size;

// LAN by league name (online qualifiers excluded). DreamLeague seasons are online.
const LAN_RE = /^(The International 20\d\d$|Esports World Cup|ESL One Birmingham 2026$|PGL Wallachia|BLAST SLAM|SLAM (IV|V)$|FISSURE PLAYGROUND|The Games of the Future|Games of the Future)/i;
const isLan = (lgId) => { const n = LEAGUES[lgId]?.name || ""; return LAN_RE.test(n.trim()) && !/qualif/i.test(n) ? 1 : 0; };
const gLan = Uint8Array.from(ORD, (g) => isLan(g.lg));

// ---------------------------------------------------------------- rating replay (formula-search replayRatings + knobs)
// np: starting rating of a player first seen = r0 + np; inh: 1 = first-seen player starts at the mean of his four teammates
// (if known); kw/kthr: K multiplier kw in games of leagues whose running mean strength is below kthr (tier-2 inflation).
function replayRatings(V) {
  const { K, H, w, r0, kb = 2, np = 0, inh = 0, kw = 1, kthr = -9 } = V, HD = H * DAY;
  const tR = new Float64Array(NT), tN = new Int32Array(NT), tL = new Float64Array(NT), tI = new Uint8Array(NT), tLu = new Int32Array(NT).fill(-1);
  const pR = new Float64Array(NA), pN = new Int32Array(NA), pL = new Float64Array(NA), pI = new Uint8Array(NA);
  const LS = new Map(); // league running strength
  let sw = 20.8, sn = 40;
  const team = (i, t) => { if (!tI[i]) { tI[i] = 1; tR[i] = r0; tL[i] = t; return; } const f = Math.exp(-(t - tL[i]) / HD); tR[i] = r0 + (tR[i] - r0) * f; tL[i] = t; };
  const pl = (a, t) => { if (!pI[a]) { pI[a] = 1; pR[a] = r0 + np; pL[a] = t; return; } if (pL[a] !== t) { const f = Math.exp(-(t - pL[a]) / HD); pR[a] = r0 + (pR[a] - r0) * f; pL[a] = t; } };
  const seed = (accs, t) => { if (!inh || accs.length !== 5) return; const known = accs.filter((a) => pI[a]); if (known.length < 2) return; for (const a of known) pl(a, t); const m = known.reduce((x, a) => x + pR[a], 0) / known.length; for (const a of accs) if (!pI[a]) { pI[a] = 1; pR[a] = m + np; pL[a] = t; } };
  const lu = (ref) => (ref < 0 ? null : (ref & 1 ? gAD : gAR)[ref >> 1]);
  const strength = (i, accs, t) => { if (!w || !accs || accs.length !== 5) return tR[i]; let s = 0; for (const a of accs) { pl(a, t); s += pR[a]; } return (1 - w) * tR[i] + (w * s) / 5; };
  const pgS = new Float64Array(NS), pgS1 = new Float64Array(NS), warmS = new Uint8Array(NS), base = new Float64Array(NG), warmG = new Uint8Array(NG), lgStr = new Float64Array(NG);
  for (const s of series) {
    const A = s.ai, B = s.bi; team(A, s.t); team(B, s.t);
    warmS[s.si] = tN[A] >= 8 && tN[B] >= 8 ? 1 : 0;
    pgS[s.si] = strength(A, lu(tLu[A]), s.t) - strength(B, lu(tLu[B]), s.t);
    const g0 = s.g0; seed(gAR[g0], s.t); seed(gAD[g0], s.t);
    pgS1[s.si] = strength(A, gAR[g0].length === 5 ? gAR[g0] : lu(tLu[A]), s.t) - strength(B, gAD[g0].length === 5 ? gAD[g0] : lu(tLu[B]), s.t);
    for (let gi = s.g0; gi < s.g1; gi++) {
      const t = gT[gi], R = gR[gi], Dd = gD[gi], aR = gAR[gi], aD = gAD[gi];
      team(R, t); team(Dd, t); seed(aR, t); seed(aD, t);
      const sR = strength(R, aR.length === 5 ? aR : lu(tLu[R]), t), sD = strength(Dd, aD.length === 5 ? aD : lu(tLu[Dd]), t), b = sR - sD;
      base[gi] = b; warmG[gi] = tN[R] >= 8 && tN[Dd] >= 8 ? 1 : 0;
      const lk = ORD[gi].lg, L = LS.get(lk) || { n: 0, s: 0 }; const ls = L.n >= 10 ? L.s / L.n : 0; lgStr[gi] = ls; L.n++; L.s += (sR + sD) / 2; LS.set(lk, L);
      const y = gY[gi], err = y - lg(b + Math.log(sw / (sn - sw))), km = K * (ls < kthr ? kw : 1);
      tR[R] += km * (1 + kb / (1 + tN[R] / 10)) * err; tR[Dd] -= km * (1 + kb / (1 + tN[Dd] / 10)) * err; tN[R]++; tN[Dd]++;
      if (w) { for (const a of aR) { pl(a, t); pR[a] += km * (1 + kb / (1 + pN[a] / 10)) * err; pN[a]++; } for (const a of aD) { pl(a, t); pR[a] -= km * (1 + kb / (1 + pN[a] / 10)) * err; pN[a]++; } }
      if (aR.length === 5) tLu[R] = gi * 2; if (aD.length === 5) tLu[Dd] = gi * 2 + 1;
      sw += y; sn++;
    }
  }
  return { pgS, pgS1, base, warmS, warmG, lgStr };
}

// ---------------------------------------------------------------- side variants, draft, hero experience (one pass)
const PT = PATCHES.map((p) => ({ t: Date.parse(p.date) / 1000, patch: p.patch, major: p.patch.replace(/[a-z]$/, ""), changed: p.patch === PNOTES?.patch ? PNOTES.heroes : {} })).sort((a, b) => a.t - b.t);
const patchIdx = (t) => { let k = -1; for (let i = 0; i < PT.length; i++) if (t >= PT[i].t) k = i; return k; };
const majors = [...new Set(PT.map((p) => p.major))]; const majorIdx = (t) => { const k = patchIdx(t); return k < 0 ? 0 : majors.indexOf(PT[k].major) + 1; };
const SIDE_K = [20, 50, 100, 200, 400];
const sideGlob = new Float64Array(NG), sidePatch = SIDE_K.map(() => new Float64Array(NG)), sideMajor = SIDE_K.map(() => new Float64Array(NG));
const dl = new Float64Array(NG), cf1 = new Float64Array(NG), hasDraft = new Uint8Array(NG), hasCf = new Uint8Array(NG);
{
  const DR = makeDraft(), PQ = PT.filter((p) => p.t > (G[0]?.t || 0)).map((p) => ({ ...p }));
  let sw = 20.8, sn = 40; const pw = new Float64Array(PT.length + 1), pn = new Float64Array(PT.length + 1), mw = new Float64Array(majors.length + 1), mn = new Float64Array(majors.length + 1);
  const PH = new Map(), PA = new Map(), phGet = (M, k, t) => { let x = M.get(k); if (!x) M.set(k, (x = { n: 0, w: 0, t })); const f = Math.exp(-(t - x.t) / (365 * DAY)); x.n *= f; x.w *= f; x.t = t; return x; };
  const comfortOf = (L, t) => { let cw = 0, ce = 0; for (const l of L) { const a = phGet(PA, l.acc, t), h = phGet(PH, l.acc + ":" + l.hero, t), pwr = (a.w + 5) / (a.n + 10); cw += (h.w + 8 * pwr) / (h.n + 8) - pwr; ce += Math.log1p(h.n); } return [cw, ce]; };
  for (let gi = 0; gi < NG; gi++) {
    const g = ORD[gi], t = g.t, y = g.rw, glob = sw / sn, pi = patchIdx(t) + 1, mi = majorIdx(t);
    sideGlob[gi] = logit(glob);
    SIDE_K.forEach((k, j) => { sidePatch[j][gi] = logit((pw[pi] + k * glob) / (pn[pi] + k)); sideMajor[j][gi] = logit((mw[mi] + k * glob) / (mn[mi] + k)); });
    if (g.pick[0].length === 5 && g.pick[1].length === 5) { hasDraft[gi] = 1; dl[gi] = DR.logitOf(g.pick[0], g.pick[1]); }
    if (g.lines[0].length === 5 && g.lines[1].length === 5) { hasCf[gi] = 1; cf1[gi] = comfortOf(g.lines[0], t)[1] - comfortOf(g.lines[1], t)[1]; }
    while (PQ.length && t >= PQ[0].t) { const pq = PQ.shift(); DR.patchShift(pq.changed); }
    sw += y; sn++; pw[pi] += y; pn[pi]++; mw[mi] += y; mn[mi]++;
    DR.learn(g);
    for (const [L, won] of [[g.lines[0], y], [g.lines[1], 1 - y]]) for (const l of L) { const a = phGet(PA, l.acc, t); a.n++; a.w += won; const h = phGet(PH, l.acc + ":" + l.hero, t); h.n++; h.w += won; }
  }
}
log("side / draft / experience done");

// ---------------------------------------------------------------- production replay and fits (as formula-search.mjs)
const PROD_V = { K: FROZEN.K, H: FROZEN.H, w: FROZEN.w, r0: FROZEN.r0, kb: 2 };
const PRODR = replayRatings(PROD_V);
const DGi = []; for (let i = 0; i < NG; i++) if (PRODR.warmG[i] && hasDraft[i]) DGi.push(i);
const dcut = Math.floor(DGi.length * 0.7);
const EXPP = (() => { const bOf = (i) => PRODR.base[i] + sideGlob[i] + FROZEN.dw * dl[i];
  const tr = DGi.slice(0, dcut).filter((i) => hasCf[i]), te = DGi.slice(dcut).filter((i) => hasCf[i]); let w = 0;
  for (let it = 0; it < 400; it++) { let g = 0; for (const i of tr) { const e = gY[i] - lg(bOf(i) + w * cf1[i]); g += e * cf1[i]; } w += (0.5 * (g - 5 * w)) / Math.max(1, tr.length); }
  const br = (ww) => te.reduce((t, i) => t + (lg(bOf(i) + ww * cf1[i]) - gY[i]) ** 2, 0) / Math.max(1, te.length);
  return { w, adopted: br(w) < br(0) - 0.0002 }; })();
const EW = EXPP.adopted ? EXPP.w : 0;
const PROD_T = 1, PROD_D = 0.07; // formula-search.json production: T 1, sweepD 0.07
log(`production hero-exp w ${EXPP.w.toFixed(4)} adopted ${EXPP.adopted}`);

// ---------------------------------------------------------------- walk-forward idea features (one pass, Radiant minus Dire)
// region of a player from players.json country (sparse); team region = majority of 3+ known players
const REG = (c) => { if (!c) return null; c = c.toLowerCase();
  if (["ru", "ua", "by", "kz", "kg", "uz", "md", "az", "ge", "am", "tj", "mn"].includes(c)) return "CIS";
  if (["ph", "my", "id", "th", "vn", "sg", "mm", "kh", "la"].includes(c)) return "SEA";
  if (["cn", "tw", "hk", "mo"].includes(c)) return "CN";
  if (["us", "ca"].includes(c)) return "NA";
  if (["pe", "br", "bo", "ec", "ar", "cl", "co", "ve", "uy", "py", "mx", "cr", "gt", "hn", "pa", "do"].includes(c)) return "SA";
  if (["jo", "lb", "ae", "sa", "qa", "kw", "iq", "eg", "dz", "ma", "tn", "il", "pk", "in"].includes(c)) return "MENA";
  if (["se", "cz", "de", "al", "tr", "nl", "gb", "fi", "ba", "bg", "ie", "me", "ee", "mk", "gr", "at", "rs", "dk", "is", "ro", "hu", "sk", "it", "lt", "ch", "be", "pl", "fr", "es", "pt", "no", "hr", "si", "lv"].includes(c)) return "EU";
  return null; };
const accReg = (acc) => REG(PLAYERS[acc]?.country);
const lineupReg = (L) => { const c = {}; let k = 0; for (const l of L) { const r = accReg(l.acc); if (r) { c[r] = (c[r] || 0) + 1; k++; } } if (k < 3) return null; const top = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return top[1] >= 3 ? top[0] : null; };

const FORM_N = [5, 10, 20];
const F = { form5: new Float64Array(NG), form10: new Float64Array(NG), form20: new Float64Array(NG), h2h: new Float64Array(NG), standin: new Float64Array(NG), newRoster: new Float64Array(NG),
  newPlayer: new Float64Array(NG), fatigue: new Float64Array(NG), tz: new Float64Array(NG), region: new Float64Array(NG), weakShare: new Float64Array(NG),
  prevRes: new Float64Array(NG), prevDom: new Float64Array(NG) };
let regionCover = 0;
{
  const pGameProd = (gi) => lg(PRODR.base[gi] + sideGlob[gi]);
  const TH = new Map(); // team -> { res: [], times: [], pc: Map, hx, hy, ws }
  const th = (id) => TH.get(id) || TH.set(id, { res: [], times: [], pc: new Map(), hx: 0, hy: 0, hn: 0, ht: 0, ws: 0, wn: 0, wt: 0 }).get(id);
  const H2H = new Map(), PC = new Map(); // pair -> [{t, r}] ; acc -> career games
  const ROFF = new Map(); const roff = (r) => ROFF.get(r) || 0;
  const formOf = (X, n) => { const a = X.res.slice(-n); return a.length ? a.reduce((x, y) => x + y, 0) / (a.length + 3) : 0; };
  const fatigueOf = (X, t, sid) => X.times.filter((q) => q[0] >= t - 12 * HOUR && q[0] < t && q[1] !== sid).length;
  const decay = (X, t) => { const f = Math.exp(-(t - X.ht) / (90 * DAY)); X.hx *= f; X.hy *= f; X.hn *= f; X.ht = t; const g = Math.exp(-(t - X.wt) / (60 * DAY)); X.ws *= g; X.wn *= g; X.wt = t; };
  const tzOf = (X, hr) => { if (X.hn < 3) return 0; const mx = X.hx / X.hn, my = X.hy / X.hn, Rr = Math.hypot(mx, my); if (Rr < 0.05) return 0; const mh = ((Math.atan2(my, mx) / (2 * Math.PI)) * 24 + 24) % 24; let dd = Math.abs(hr - mh); dd = Math.min(dd, 24 - dd); return (dd / 12) * Rr; };
  for (let gi = 0; gi < NG; gi++) {
    const g = ORD[gi], s = series[g.sIdx], t = g.t, R = th(g.r), Dd = th(g.d), sid = g.sIdx;
    const sT = s.t, hr = new Date(sT * 1000).getUTCHours() + new Date(sT * 1000).getUTCMinutes() / 60;
    decay(R, t); decay(Dd, t);
    FORM_N.forEach((n) => { F[`form${n}`][gi] = formOf(R, n) - formOf(Dd, n); });
    const pk = g.r < g.d ? `${g.r}-${g.d}` : `${g.d}-${g.r}`, sg = g.r < g.d ? 1 : -1, hh = (H2H.get(pk) || []).filter((x) => x.t >= t - 365 * DAY && x.sid !== sid);
    F.h2h[gi] = (sg * hh.reduce((a, x) => a + x.r, 0)) / (hh.length + 5);
    const stand = (X, L) => { if (L.length !== 5) return [0, 0]; const low = L.filter((l) => (X.pc.get(l.acc) || 0) < 5).length; return [low === 1 ? 1 : 0, low >= 2 ? 1 : 0]; };
    const [sR, nR] = stand(R, g.lines[0]), [sD, nD] = stand(Dd, g.lines[1]);
    F.standin[gi] = sR - sD; F.newRoster[gi] = nR - nD;
    const newp = (L) => L.filter((l) => (PC.get(l.acc) || 0) < 15).length; F.newPlayer[gi] = g.lines[0].length === 5 && g.lines[1].length === 5 ? newp(g.lines[0]) - newp(g.lines[1]) : 0;
    F.fatigue[gi] = fatigueOf(R, sT, sid) - fatigueOf(Dd, sT, sid);
    F.tz[gi] = tzOf(R, hr) - tzOf(Dd, hr);
    const rgR = lineupReg(g.lines[0]), rgD = lineupReg(g.lines[1]); if (rgR && rgD && rgR !== rgD) { F.region[gi] = roff(rgR) - roff(rgD); regionCover++; }
    F.weakShare[gi] = (R.wn > 2 ? R.ws / R.wn : 0) - (Dd.wn > 2 ? Dd.ws / Dd.wn : 0);
    if (g.gNo > 0) { const pg = ORD[gi - 1], prevWinR = (pg.rw ? pg.r : pg.d) === g.r; F.prevRes[gi] = prevWinR ? 1 : -1;
      const kr = pg.lines[pg.r === g.r ? 0 : 1].reduce((a, l) => a + l.k, 0), kd = pg.lines[pg.r === g.r ? 1 : 0].reduce((a, l) => a + l.k, 0); F.prevDom[gi] = (kr - kd) / (kr + kd + 5); }
    // learn
    const p = pGameProd(gi), e = gY[gi] - p;
    R.res.push(e); Dd.res.push(-e); if (R.res.length > 40) R.res.shift(); if (Dd.res.length > 40) Dd.res.shift();
    if (g.gNo === 0) { for (const X of [R, Dd]) { X.hx += Math.cos((hr / 24) * 2 * Math.PI); X.hy += Math.sin((hr / 24) * 2 * Math.PI); X.hn++; } }
    R.times.push([t, sid]); Dd.times.push([t, sid]); if (R.times.length > 30) R.times.shift(); if (Dd.times.length > 30) Dd.times.shift();
    if (!H2H.has(pk)) H2H.set(pk, []); H2H.get(pk).push({ t, sid, r: sg * e });
    for (const [X, L] of [[R, g.lines[0]], [Dd, g.lines[1]]]) for (const l of L) X.pc.set(l.acc, (X.pc.get(l.acc) || 0) + 1);
    for (const L of g.lines) for (const l of L) PC.set(l.acc, (PC.get(l.acc) || 0) + 1);
    const weak = PRODR.lgStr[gi] < -0.2 ? 1 : 0; for (const X of [R, Dd]) { X.ws += weak; X.wn++; }
    if (rgR && rgD && rgR !== rgD) { ROFF.set(rgR, roff(rgR) + 0.01 * e); ROFF.set(rgD, roff(rgD) - 0.01 * e); }
  }
}
log(`features done; region-coded cross-region games ${regionCover}`);

// ---------------------------------------------------------------- eval rows and split
const EVAL_FROM = Date.parse(process.env.BS9_EVAL_FROM || "2025-10-01") / 1000, OCT9 = Date.parse("2026-10-09T00:00:00Z") / 1000;
const EG = []; for (let i = 0; i < NG; i++) if (gT[i] >= EVAL_FROM && PRODR.warmG[i]) EG.push(i);
const CUT_T = gT[EG[Math.floor(EG.length * 0.6)]];
const ES = series.filter((s) => s.t >= EVAL_FROM && s.complete && PRODR.warmS[s.si]);
log(`eval from ${new Date(EVAL_FROM * 1000).toISOString().slice(0, 10)}: ${EG.length} games, ${ES.length} series; cut ${new Date(CUT_T * 1000).toISOString()}`);

// ---------------------------------------------------------------- scoring helpers
function stats(P, Y, idx) {
  let b = 0, h = 0; for (const i of idx) { b += (P[i] - Y[i]) ** 2; h += (P[i] >= 0.5) === (Y[i] === 1) ? 1 : 0; }
  return { n: idx.length, hit: r3(h / Math.max(1, idx.length)), brier: r4(b / Math.max(1, idx.length)) };
}
function paired(P1, Y1, P0, Y0, idx) { // Brier difference idea - production, mean and standard error
  const d = idx.map((i) => (P1[i] - Y1[i]) ** 2 - (P0[i] - Y0[i]) ** 2), m = d.reduce((a, x) => a + x, 0) / Math.max(1, d.length);
  const sd = Math.sqrt(d.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, d.length - 1)); return { dBrier: r4(m), se: r4(sd / Math.sqrt(Math.max(1, d.length))) };
}
// market = { name, n, sel: Uint8Array, oct: Uint8Array, rowT, prodP(i) -> [p,y], probs(theta, i) -> [p, y] }
function evaluate(mk, idea) {
  const n = mk.n, sel = [], test = [], oct = [];
  for (let i = 0; i < n; i++) { (mk.sel[i] ? sel : test).push(i); if (mk.oct[i]) oct.push(i); }
  const P0 = new Float64Array(n), Y0 = new Uint8Array(n); for (let i = 0; i < n; i++) { const [p, y] = mk.prod(i); P0[i] = p; Y0[i] = y; }
  let best = null;
  for (const th of idea.grid) { let b = 0; for (const i of sel) { const [p, y] = idea.f(th, i); b += (p - y) ** 2; } b /= sel.length; if (!best || b < best.b - 1e-12) best = { th, b }; }
  const P1 = new Float64Array(n), Y1 = new Uint8Array(n); for (let i = 0; i < n; i++) { const [p, y] = idea.f(best.th, i); P1[i] = p; Y1[i] = y; }
  return { idea: idea.id, params: best.th,
    select: { prod: stats(P0, Y0, sel), idea: stats(P1, Y1, sel) },
    test: { prod: stats(P0, Y0, test), idea: stats(P1, Y1, test), ...paired(P1, Y1, P0, Y0, test) },
    sinceOct9: { prod: stats(P0, Y0, oct), idea: stats(P1, Y1, oct), ...paired(P1, Y1, P0, Y0, oct) } };
}
const lin = (lo, hi, k) => Array.from({ length: k }, (_, i) => r4(lo + ((hi - lo) * i) / (k - 1)));
const BGRID = lin(-1.5, 1.5, 61); // coefficient grid for most features

// ---------------------------------------------------------------- replay variants for knob ideas
const RV = {
  np_m30: { ...PROD_V, np: -0.3 }, np_m15: { ...PROD_V, np: -0.15 }, np_p15: { ...PROD_V, np: 0.15 },
  inherit: { ...PROD_V, inh: 1 }, inherit_m15: { ...PROD_V, inh: 1, np: -0.15 },
  kweak50: { ...PROD_V, kw: 0.5, kthr: -0.2 }, kweak75: { ...PROD_V, kw: 0.75, kthr: -0.2 }, kweak50b: { ...PROD_V, kw: 0.5, kthr: -0.4 },
};
const RR = {}; for (const [k, v] of Object.entries(RV)) RR[k] = replayRatings(v);
log(`${Object.keys(RV).length} knob replays done`);

const SIDE_IDS = []; SIDE_K.forEach((k, j) => { SIDE_IDS.push({ id: `patch${k}`, arr: sidePatch[j] }, { id: `major${k}`, arr: sideMajor[j] }); });
const FEAT_IDS = ["form5", "form10", "form20", "h2h", "standin", "newRoster", "newPlayer", "fatigue", "tz", "region", "weakShare"];

// ---------------------------------------------------------------- GAME WINNER markets
const out = { generated: new Date().toISOString(), note: "Walk-forward test run. Nothing in the model was changed.", command: "node scripts/dota2/bs9-winner.mjs",
  evalFrom: new Date(EVAL_FROM * 1000).toISOString(), selectTestCut: new Date(CUT_T * 1000).toISOString(), dataEnd: new Date(gT[NG - 1] * 1000).toISOString(),
  production: { ratings: PROD_V, side: "global running Radiant rate", T: PROD_T, sweepD: PROD_D, dw: FROZEN.dw, heroExpW: r4(EW) },
  regionCodedCrossRegionGames: regionCover, markets: {} };

function gameMarket(name, withDraft) {
  const rows = EG.filter((gi) => !withDraft || hasDraft[gi]);
  const extra = (gi) => (withDraft ? FROZEN.dw * dl[gi] + EW * cf1[gi] : 0);
  const L0 = (gi) => PRODR.base[gi] + sideGlob[gi] + extra(gi);
  const mk = { name, n: rows.length, sel: Uint8Array.from(rows, (gi) => (gT[gi] < CUT_T ? 1 : 0)), oct: Uint8Array.from(rows, (gi) => (gT[gi] >= OCT9 ? 1 : 0)), prod: (i) => [lg(L0(rows[i])), gY[rows[i]]] };
  const ideas = [];
  for (const S of SIDE_IDS) ideas.push({ id: `side_${S.id}`, grid: [1], f: (th, i) => { const gi = rows[i]; return [lg(PRODR.base[gi] + S.arr[gi] + extra(gi)), gY[gi]]; } });
  ideas.push({ id: "side_none", grid: [1], f: (th, i) => { const gi = rows[i]; return [lg(PRODR.base[gi] + extra(gi)), gY[gi]]; } });
  ideas.push({ id: "side_scale", grid: lin(0, 3, 31), f: (th, i) => { const gi = rows[i]; return [lg(PRODR.base[gi] + th * sideGlob[gi] + extra(gi)), gY[gi]]; } });
  for (const fid of FEAT_IDS) ideas.push({ id: fid, grid: BGRID, f: (th, i) => { const gi = rows[i]; return [lg(L0(gi) + th * F[fid][gi]), gY[gi]]; } });
  for (const [k, r] of Object.entries(RR)) ideas.push({ id: `replay_${k}`, grid: [1], f: (th, i) => { const gi = rows[i]; return [lg(r.base[gi] + sideGlob[gi] + extra(gi)), gY[gi]]; } });
  // LAN scale on the rating part
  ideas.push({ id: "lanScale", grid: lin(0.6, 1.6, 21), f: (th, i) => { const gi = rows[i]; return [lg((gLan[gi] ? th : 1) * PRODR.base[gi] + sideGlob[gi] + extra(gi)), gY[gi]]; } });
  // series-context scale: [Bo1, Bo3 game 1, Bo3 game 2, Bo3 decider, Bo2, Bo5] -> separate scale on the rating part, fitted per context
  const ctx = (gi) => { const g = ORD[gi], s = series[g.sIdx]; if (s.bo === 1) return 0; if (s.bo === 3) return g.gNo === 0 ? 1 : g.gNo === 1 ? 2 : 3; return s.bo === 2 ? 4 : 5; };
  ideas.push({ id: "contextScale", grid: null, ctx, f: null });
  ideas.push({ id: "prevRes(inSeriesState)", grid: lin(-0.6, 0.6, 61), f: (th, i) => { const gi = rows[i]; return [lg(L0(gi) + th * F.prevRes[gi]), gY[gi]]; } });
  ideas.push({ id: "prevDom(inSeriesDraftState)", grid: BGRID, f: (th, i) => { const gi = rows[i]; return [lg(L0(gi) + th * F.prevDom[gi]), gY[gi]]; } });
  ideas.push({ id: "temperatureT", grid: lin(0.7, 1.3, 31), f: (th, i) => { const gi = rows[i]; return [lg(th * L0(gi)), gY[gi]]; } });
  const res = [];
  for (const idea of ideas) {
    if (idea.id === "contextScale") { // fit 6 scales independently on SELECT
      const sc = [1, 1, 1, 1, 1, 1];
      for (let c = 0; c < 6; c++) { let best = { a: 1, b: Infinity }; for (const a of lin(0.6, 1.6, 21)) { let b = 0, k = 0; for (let i = 0; i < rows.length; i++) { const gi = rows[i]; if (!mk.sel[i] || ctx(gi) !== c) continue; const p = lg(a * PRODR.base[gi] + sideGlob[gi] + extra(gi)); b += (p - gY[gi]) ** 2; k++; } if (k && b / k < best.b - 1e-12) best = { a, b: b / k }; } sc[c] = best.a; }
      res.push(evaluate(mk, { id: "contextScale[Bo1,Bo3g1,Bo3g2,Bo3g3,Bo2,Bo5]", grid: [sc], f: (th, i) => { const gi = rows[i]; return [lg(th[ctx(gi)] * PRODR.base[gi] + sideGlob[gi] + extra(gi)), gY[gi]]; } }));
      continue; }
    res.push(evaluate(mk, idea));
  }
  return { mk, res, rows, L0 };
}

// ---------------------------------------------------------------- SERIES markets (winner, map handicap 1.5, total maps 2.5)
// series features: game 1 features (A = Radiant of game 1 = s.a); no side; prevRes/prevDom are 0 at series start
function seriesMarkets() {
  const g1 = (s) => s.g0;
  const W = ES.filter((s) => !s.draw), B3 = ES.filter((s) => s.bo === 3 && Math.max(...s.score) === 2);
  const mkOf = (name, rows, yfun, pfun) => ({ name, n: rows.length, sel: Uint8Array.from(rows, (s) => (s.t < CUT_T ? 1 : 0)), oct: Uint8Array.from(rows, (s) => (s.t >= OCT9 ? 1 : 0)), rows, yfun, pfun });
  // pfun(seriesQuickResult, s) -> [p, y]
  const winP = (q, s) => [q[0], s.score[0] > s.score[1] ? 1 : 0];
  const hcP = (q, s) => { const favA = q[0] >= 0.5; return [favA ? q[1] : q[2], favA ? (s.score[0] === 2 && s.score[1] === 0 ? 1 : 0) : (s.score[1] === 2 && s.score[0] === 0 ? 1 : 0)]; };
  const totP = (q, s) => [q[3], s.score[0] + s.score[1] === 3 ? 1 : 0];
  const markets = [mkOf("seriesWinner", W, null, winP), mkOf("mapHandicap", B3, null, hcP), mkOf("totalMaps", B3, null, totP)];
  const all = {};
  for (const mk of markets) {
    const S = mk.rows, pf = mk.pfun;
    const P = (L, s, d = PROD_D) => pf(seriesQuick(lg(L), s.bo, d), s);
    mk.prod = (i) => P(PROD_T * PRODR.pgS[S[i].si], S[i]);
    const ideas = [];
    for (const fid of FEAT_IDS) ideas.push({ id: fid, grid: BGRID, f: (th, i) => P(PRODR.pgS[S[i].si] + th * F[fid][g1(S[i])], S[i]) });
    for (const [k, r] of Object.entries(RR)) ideas.push({ id: `replay_${k}`, grid: [1], f: (th, i) => P(r.pgS[S[i].si], S[i]) });
    ideas.push({ id: "game1Lineup(newRosterPlayerRatings)", grid: [1], f: (th, i) => P(PRODR.pgS1[S[i].si], S[i]) });
    ideas.push({ id: "game1Lineup+inherit-0.15", grid: [1], f: (th, i) => P(RR.inherit_m15.pgS1[S[i].si], S[i]) });
    ideas.push({ id: "lanScale", grid: lin(0.6, 1.6, 21), f: (th, i) => P((gLan[g1(S[i])] ? th : 1) * PRODR.pgS[S[i].si], S[i]) });
    ideas.push({ id: "temperatureT", grid: lin(0.7, 1.3, 31), f: (th, i) => P(th * PRODR.pgS[S[i].si], S[i]) });
    ideas.push({ id: "sweepD", grid: lin(0, 0.2, 21), f: (th, i) => P(PRODR.pgS[S[i].si], S[i], th) });
    ideas.push({ id: "sweepD_lanOnline[lan,online]", grid: (() => { const g = []; for (const a of lin(0, 0.2, 11)) for (const b of lin(0, 0.2, 11)) g.push([a, b]); return g; })(), f: (th, i) => P(PRODR.pgS[S[i].si], S[i], gLan[g1(S[i])] ? th[0] : th[1]) });
    ideas.push({ id: "fatigue+tz(combined)", grid: (() => { const g = []; for (const a of lin(-0.6, 0.6, 13)) for (const b of lin(-1.2, 1.2, 13)) g.push([a, b]); return g; })(), f: (th, i) => P(PRODR.pgS[S[i].si] + th[0] * F.fatigue[g1(S[i])] + th[1] * F.tz[g1(S[i])], S[i]) });
    all[mk.name] = { mk, res: ideas.map((idea) => evaluate(mk, idea)) };
  }
  return all;
}

// ---------------------------------------------------------------- combined: greedy forward selection on SELECT (coordinate grid)
function greedy(mk, cands, Lbase) {
  // cands: [{id, x(i), grid}] ; P = lg(Lbase(i) + sum th_k x_k(i)) mapped through mk.map(L, i) -> [p, y]
  const sel = [], test = [], oct = []; for (let i = 0; i < mk.n; i++) { (mk.sel[i] ? sel : test).push(i); if (mk.oct[i]) oct.push(i); }
  const chosen = [], th = []; const Lof = (i, extraId, extraTh) => { let L = Lbase(i); chosen.forEach((c, k) => (L += th[k] * c.x(i))); if (extraId) L += extraTh * extraId.x(i); return L; };
  const selB = (c, t) => { let b = 0; for (const i of sel) { const [p, y] = mk.map(Lof(i, c, t), i); b += (p - y) ** 2; } return b / sel.length; };
  let cur = selB(null, 0); const trace = [{ step: "production", selectBrier: r4(cur) }];
  for (;;) { let best = null; for (const c of cands) { if (chosen.includes(c)) continue; for (const t of c.grid) { const b = selB(c, t); if (!best || b < best.b) best = { c, t, b }; } }
    if (!best || cur - best.b < 0.0005) break; chosen.push(best.c); th.push(best.t); cur = best.b; trace.push({ step: `+${best.c.id}`, coef: best.t, selectBrier: r4(cur) }); }
  const P1 = new Float64Array(mk.n), Y1 = new Uint8Array(mk.n), P0 = new Float64Array(mk.n), Y0 = new Uint8Array(mk.n);
  for (let i = 0; i < mk.n; i++) { [P1[i], Y1[i]] = mk.map(Lof(i), i); [P0[i], Y0[i]] = mk.prod(i); }
  return { trace, chosen: chosen.map((c, k) => ({ id: c.id, coef: th[k] })), test: { prod: stats(P0, Y0, test), combo: stats(P1, Y1, test), ...paired(P1, Y1, P0, Y0, test) }, sinceOct9: { prod: stats(P0, Y0, oct), combo: stats(P1, Y1, oct), ...paired(P1, Y1, P0, Y0, oct) } };
}

for (const [name, wd] of [["gameWinnerPreDraft", false], ["gameWinnerWithDraft", true]]) {
  const { mk, res, rows, L0 } = gameMarket(name, wd);
  const cands = FEAT_IDS.concat(["prevRes", "prevDom"]).map((fid) => ({ id: fid, x: (i) => F[fid][rows[i]], grid: BGRID }));
  cands.push({ id: "sidePatch100-minus-global", x: (i) => sidePatch[2][rows[i]] - sideGlob[rows[i]], grid: lin(0, 1.5, 16) });
  mk.map = (L, i) => [lg(L), gY[rows[i]]];
  out.markets[name] = { rows: { all: mk.n, select: mk.sel.reduce((a, x) => a + x, 0) }, ideas: res, greedyCombo: greedy(mk, cands, (i) => L0(rows[i])) };
  log(`${name}: done`);
}
{
  const SM = seriesMarkets();
  for (const [name, { mk, res }] of Object.entries(SM)) {
    const S = mk.rows; const cands = FEAT_IDS.map((fid) => ({ id: fid, x: (i) => F[fid][S[i].g0], grid: BGRID }));
    cands.push({ id: "game1LineupDelta", x: (i) => PRODR.pgS1[S[i].si] - PRODR.pgS[S[i].si], grid: lin(0, 1.5, 16) });
    mk.map = (L, i) => mk.pfun(seriesQuick(lg(L), S[i].bo, PROD_D), S[i]);
    out.markets[name] = { rows: { all: mk.n, select: mk.sel.reduce((a, x) => a + x, 0) }, ideas: res, greedyCombo: greedy(mk, cands, (i) => PRODR.pgS[S[i].si]) };
    log(`${name}: done`);
  }
}
// ---------------------------------------------------------------- final candidates: the SELECT-best knobs stacked, coefficients re-chosen on SELECT
{
  const IR = RR.inherit_m15, fin = {};
  for (const [name, wd] of [["gameWinnerPreDraft", false], ["gameWinnerWithDraft", true]]) {
    const rows = EG.filter((gi) => !wd || hasDraft[gi]), extra = (gi) => (wd ? FROZEN.dw * dl[gi] + EW * cf1[gi] : 0);
    const ctx = (gi) => { const g = ORD[gi], s = series[g.sIdx]; if (s.bo === 1) return 0; if (s.bo === 3) return g.gNo === 0 ? 1 : g.gNo === 1 ? 2 : 3; return s.bo === 2 ? 4 : 5; };
    const mk = { n: rows.length, sel: Uint8Array.from(rows, (gi) => (gT[gi] < CUT_T ? 1 : 0)), oct: Uint8Array.from(rows, (gi) => (gT[gi] >= OCT9 ? 1 : 0)), prod: (i) => [lg(PRODR.base[rows[i]] + sideGlob[rows[i]] + extra(rows[i])), gY[rows[i]]] };
    const sc = [1, 1, 1, 1, 1, 1];
    for (let c = 0; c < 6; c++) { let best = { a: 1, b: Infinity }; for (const a of lin(0.6, 1.6, 21)) { let b = 0, k = 0; for (let i = 0; i < rows.length; i++) { const gi = rows[i]; if (!mk.sel[i] || ctx(gi) !== c) continue; b += (lg(a * IR.base[gi] + sideGlob[gi] + extra(gi)) - gY[gi]) ** 2; k++; } if (k && b / k < best.b - 1e-12) best = { a, b: b / k }; } sc[c] = best.a; }
    fin[name] = { recipe: "replay inherit+np-0.15, rating logit x context scale [Bo1,Bo3g1,Bo3g2,Bo3g3,Bo2,Bo5]", ...evaluate(mk, { id: "final", grid: [sc], f: (th, i) => { const gi = rows[i]; return [lg(th[ctx(gi)] * IR.base[gi] + sideGlob[gi] + extra(gi)), gY[gi]]; } }) };
    const one = evaluate(mk, { id: "singleT", grid: lin(0.7, 1.6, 46), f: (th, i) => { const gi = rows[i]; return [lg(th * IR.base[gi] + sideGlob[gi] + extra(gi)), gY[gi]]; } });
    fin[name + "_singleScale"] = { recipe: "replay inherit+np-0.15, rating logit x one scale", ...one };
  }
  const W = ES.filter((s) => !s.draw), B3 = ES.filter((s) => s.bo === 3 && Math.max(...s.score) === 2);
  const mkS = (rows) => ({ n: rows.length, sel: Uint8Array.from(rows, (s) => (s.t < CUT_T ? 1 : 0)), oct: Uint8Array.from(rows, (s) => (s.t >= OCT9 ? 1 : 0)) });
  { const m = mkS(W); m.prod = (i) => [seriesQuick(lg(PRODR.pgS[W[i].si]), W[i].bo, PROD_D)[0], W[i].score[0] > W[i].score[1] ? 1 : 0];
    fin.seriesWinner = { recipe: "game-1 lineup, replay inherit+np-0.15, series logit x T", ...evaluate(m, { id: "final", grid: lin(0.8, 1.4, 31), f: (th, i) => [seriesQuick(lg(th * IR.pgS1[W[i].si]), W[i].bo, PROD_D)[0], W[i].score[0] > W[i].score[1] ? 1 : 0] }) }; }
  { const m = mkS(B3), y = (s) => (s.score[0] + s.score[1] === 3 ? 1 : 0); m.prod = (i) => [seriesQuick(lg(PRODR.pgS[B3[i].si]), 3, PROD_D)[3], y(B3[i])];
    const g = []; for (const a of lin(0, 0.2, 11)) for (const b of lin(0, 0.2, 11)) g.push([a, b]);
    fin.totalMaps = { recipe: "game-1 lineup, replay inherit+np-0.15, sweep d split [LAN, online]", ...evaluate(m, { id: "final", grid: g, f: (th, i) => [seriesQuick(lg(IR.pgS1[B3[i].si]), 3, gLan[B3[i].g0] ? th[0] : th[1])[3], y(B3[i])] }) }; }
  { const m = mkS(B3), hc = (q, s) => { const favA = q[0] >= 0.5; return [favA ? q[1] : q[2], favA ? (s.score[0] === 2 && s.score[1] === 0 ? 1 : 0) : (s.score[1] === 2 && s.score[0] === 0 ? 1 : 0)]; };
    m.prod = (i) => hc(seriesQuick(lg(PRODR.pgS[B3[i].si]), 3, PROD_D), B3[i]);
    fin.mapHandicap = { recipe: "game-1 lineup, replay inherit+np-0.15, series logit x T, d 0.07", ...evaluate(m, { id: "final", grid: lin(0.8, 1.4, 31), f: (th, i) => hc(seriesQuick(lg(th * IR.pgS1[B3[i].si]), 3, PROD_D), B3[i]) }) }; }
  out.finalCandidates = fin;
  // descriptive: production game-winner hit rate by side of the pick and Radiant rate by patch window (eval rows)
  const desc = { radiantRateByPatch: {}, pickOnRadiant: { n: 0, hit: 0 }, pickOnDire: { n: 0, hit: 0 } };
  for (const gi of EG) { const k = PT[patchIdx(gT[gi])]?.patch || "pre"; const x = (desc.radiantRateByPatch[k] ||= { n: 0, radiantWins: 0 }); x.n++; x.radiantWins += gY[gi];
    const p = lg(PRODR.base[gi] + sideGlob[gi]), z = p >= 0.5 ? desc.pickOnRadiant : desc.pickOnDire; z.n++; z.hit += (p >= 0.5) === (gY[gi] === 1) ? 1 : 0; }
  for (const x of Object.values(desc.radiantRateByPatch)) x.rate = r3(x.radiantWins / x.n);
  for (const z of [desc.pickOnRadiant, desc.pickOnDire]) z.rate = r3(z.hit / z.n);
  out.descriptive = desc;
}
// leaderboard per market: ideas ranked by SELECT Brier gain, with TEST outcome
for (const m of Object.values(out.markets)) {
  m.ranking = m.ideas.map((r) => ({ idea: r.idea, params: r.params, selGain: r4(r.select.prod.brier - r.select.idea.brier), testDBrier: r.test.dBrier, testSE: r.test.se, testHitIdea: r.test.idea.hit, testHitProd: r.test.prod.hit, octDBrier: r.sinceOct9.dBrier }))
    .sort((a, b) => b.selGain - a.selGain);
  m.bestBySelect = m.ranking[0];
}
out.runtimeSec = Math.round((Date.now() - T0) / 1000);
writeJSON(path.join(D, "bs9-winner.json"), out, true);
log("wrote data/dota2/bs9-winner.json");
