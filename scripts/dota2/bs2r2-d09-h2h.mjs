// BS2R2-D09 round 2: (1) series-shock vs live +-0.07 shift (d03) head to head, incl. tier-1-specific sigma; (2) trim k 0.75 above 75% re-test.
// Base lines copied from scripts/dota2/bs2-d09-calsim.mjs (t70 replica + d09 helpers). Older-only choice (3 rolling 30-day older folds), newer judged once.
// Run: node scripts/dota2/bs2r2-d09-h2h.mjs -> data/dota2/bs2r2-d09-h2h.json
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const clp = (p) => Math.min(0.999, Math.max(0.001, p));

const FROM = process.env.D09_FROM || "2026-08-14";
const G = rj(path.join(D, "matches.json")).matches.slice().sort((a, b) => a.t - b.t);
const LEAGUES = rj(path.join(D, "leagues.json"), {}), TEAMS = rj(path.join(D, "teams.json"), {});
const PATCHES = rj(path.join(D, "patches.json"), { patches: [] }).patches;
const W0 = Date.parse(FROM + "T00:00:00Z") / 1000, W1 = Date.parse("2026-11-30T00:00:00Z") / 1000, FIT0 = W0 - 365 * DAY;
const lname = (id) => LEAGUES[id]?.name || `league ${id}`, tname = (id) => TEAMS[id]?.name || `Team ${id}`;
const EXCL = /Streamers|Party To Play|互联网联赛|肛宝|护鼠宝|刀塔校运会|Ticu/i;
const T1RE = /(BLAST SLAM|^SLAM [IVX]+$|PGL Wallachia|DreamLeague Season|ESL One|The International 20|Esports World Cup 20|Riyadh|FISSURE Universe|FISSURE PLAYGROUND|FISSURE Special|PARI UNIVERSE by FISSURE|BetBoom Dacha|Clavision)/i;
const isT1 = (lgid) => { const n = lname(lgid); return T1RE.test(n) && !/qualif/i.test(n) && !/China Closed|Qualifier/i.test(n); };
const excluded = (lgid) => EXCL.test(lname(lgid));
// major patches only (x.yy, no letter): post-patch shrink window = 14 days after each
const MAJOR = PATCHES.filter((p) => /^\d+\.\d+$/.test(p.patch)).map((p) => Date.parse(p.date) / 1000);
const postPatch = (t) => MAJOR.some((p) => t >= p && t < p + 14 * DAY);

// ---------- parse (as rc-d4-replay)
for (const g of G) {
  g.pick = [[], []];
  for (const x of g.dr ? g.dr.split(",") : []) if (x[0] === "p") g.pick[+x[1]].push(+x.slice(3));
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot, k] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero, k }); }
  g.acc = [g.lines[0].map((l) => l.acc), g.lines[1].map((l) => l.acc)];
  g.kills = g.lines[0].length === 5 && g.lines[1].length === 5 ? [g.lines[0].reduce((a, l) => a + (l.k || 0), 0), g.lines[1].reduce((a, l) => a + (l.k || 0), 0)] : null;
  g.inW = g.t >= W0 && g.t < W1 && !excluded(g.lg); g.t1 = isT1(g.lg); g.ex = excluded(g.lg); g.fit = g.t >= FIT0 && !g.ex;
}
const BO = { 0: 1, 1: 3, 2: 5, 3: 2 }, SER = new Map();
for (const g of G) { const k = g.sid ? `s${g.sid}` : `g${g.id}`; if (!SER.has(k)) SER.set(k, { key: k, games: [], bo: BO[g.st] ?? 1, lg: g.lg }); SER.get(k).games.push(g); }
const series = [...SER.values()].map((s) => {
  s.games.sort((a, b) => a.t - b.t); const A = s.games[0].r, B = s.games[0].d; s.a = A; s.b = B; s.t = s.games[0].t;
  if (s.games.some((g) => ![g.r, g.d].includes(A) || ![g.r, g.d].includes(B))) return null;
  const wa = s.games.filter((g) => (g.rw ? g.r : g.d) === A).length; s.score = [wa, s.games.length - wa];
  const need = s.bo === 2 ? 2 : Math.ceil(s.bo / 2); s.complete = s.bo === 2 ? s.games.length === 2 : Math.max(wa, s.games.length - wa) >= need;
  s.draw = s.bo === 2 && wa === 1 && s.games.length === 2;
  s.games.forEach((g, i) => { g.gnum = i + 1; g.ser = s; });
  return s;
}).filter(Boolean).sort((a, b) => a.t - b.t);

// ---------- side logit (live model's running Radiant rate)
{ let side = { n: 40, w: 20.8 }; for (const g of G) { g.sideL = logit(side.w / side.n); side.n++; side.w += g.rw; } }

// ---------- context per game: stand-ins, weak-league share, rematch-after-loss, sample counts (all pre-game)
{
  const TH = new Map(), th = (id) => { let x = TH.get(id); if (!x) TH.set(id, (x = { gl: [], n: 0, nW: 0 })); return x; };
  const PG = new Map(), PGW = new Map(), H2 = new Map(); // player games (all / window), head-to-head
  const pk = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  for (const g of G) {
    const h = H2.get(pk(g.r, g.d)) || { n: 0, nW: 0, last: null };
    g.ctx = [0, 1].map((s) => { const id = s ? g.d : g.r, T = th(id), cnt = {};
      for (const e of T.gl.slice(-15)) for (const a of e.acc) cnt[a] = (cnt[a] || 0) + 1;
      const usual = new Set(Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a]) => +a));
      const acc = g.acc[s], stand = T.n >= 10 && acc.length === 5 ? acc.filter((a) => !usual.has(a)).length : 0;
      const l30 = T.gl.slice(-30), weak = l30.length ? l30.filter((e) => !e.t1).length / l30.length : null;
      // rematch-after-loss: this team lost the most recent earlier meeting (other series, <= 180 days)
      const lostLast = h.last && h.last.sid !== (g.sid || -g.id) && g.t - h.last.t <= 180 * DAY ? (h.last.winner === id ? 0 : 1) : 0;
      const pg = acc.map((a) => PG.get(a) || 0), pgw = acc.map((a) => PGW.get(a) || 0);
      return { n: T.n, nW: T.nW, stand, weak, lostLast, plMin: pg.length ? Math.min(...pg) : 0, plSum: pg.reduce((a, b) => a + b, 0), plWSum: pgw.reduce((a, b) => a + b, 0) }; });
    g.h2h = { n: h.n, nW: h.nW };
    for (const s of [0, 1]) { const T = th(s ? g.d : g.r); if (g.acc[s].length === 5) T.gl.push({ acc: g.acc[s], t1: g.t1 }); T.n++; if (g.inW) T.nW++; if (T.gl.length > 40) T.gl.shift();
      for (const a of g.acc[s]) { PG.set(a, (PG.get(a) || 0) + 1); if (g.inW) PGW.set(a, (PGW.get(a) || 0) + 1); } }
    h.n++; if (g.inW) h.nW++; h.last = { t: g.t, sid: g.sid || -g.id, winner: g.rw ? g.r : g.d }; H2.set(pk(g.r, g.d), h);
  }
}

// ---------- family A: live-model replay (player rating), optional new-player prior (bs9)
const BASE = { K: 0.1, H: 730, w: 1, r0: 0, kb: 2, sweepD: 0.07 };
function replay(P) {
  const TR = new Map(), PRt = new Map(), out = new Map(), ser = new Map();
  const decay = (x, t, r0) => { const f = Math.exp(-(t - x.last) / (P.H * DAY)); x.r = r0 + (x.r - r0) * f; x.last = t; };
  const team = (id, t) => { let x = TR.get(id); if (!x) TR.set(id, (x = { r: P.r0, n: 0, last: t, lineup: null })); decay(x, t, P.r0); return x; };
  const player = (acc, t) => { let x = PRt.get(acc); if (!x) PRt.set(acc, (x = { r: P.newP ?? P.r0, n: 0, last: t })); decay(x, t, P.r0); return x; };
  const strength = (T, accs, t) => (!accs || accs.length !== 5 ? T.r : accs.reduce((a, acc) => a + player(acc, t).r, 0) / 5);
  for (const s of series) {
    if (s.games[0].fit) { const A = team(s.a, s.t), B = team(s.b, s.t); ser.set(s.key, { ra: strength(A, A.lineup, s.t), rb: strength(B, B.lineup, s.t), nA: A.n, nB: B.n }); }
    for (const g of s.games) {
      const R = team(g.r, g.t), Dd = team(g.d, g.t), [aR, aD] = g.acc;
      const sR = strength(R, aR.length === 5 ? aR : R.lineup, g.t), sD = strength(Dd, aD.length === 5 ? aD : Dd.lineup, g.t);
      const base = sR - sD + g.sideL, p = lg(base), y = g.rw;
      if (g.fit) out.set(g.id, { L: base, nR: R.n, nD: Dd.n });
      const K = P.K, KB = P.kb, err = y - p;
      R.r += K * (1 + KB / (1 + R.n / 10)) * err; Dd.r -= K * (1 + KB / (1 + Dd.n / 10)) * err; R.n++; Dd.n++;
      const fr = (accs, sg) => { for (const acc of accs) { const x = player(acc, g.t); x.r += sg * K * (1 + KB / (1 + x.n / 10)) * err; x.n++; } };
      fr(aR, 1); fr(aD, -1);
      if (aR.length === 5) R.lineup = aR; if (aD.length === 5) Dd.lineup = aD;
    }
  }
  return { out, ser };
}

// ---------- families B, C, D (independent formulas, fixed parameters, non-excluded games only), pre-game logits
{
  const EB = new Map(), FC = new Map(), TD = new Map();
  const eb = (id) => EB.get(id) ?? 0, td = (id) => TD.get(id) ?? 0;
  const fc = (id) => FC.get(id) || { w: 0, n: 0 };
  for (const g of G) {
    const fR = fc(g.r), fD = fc(g.d), [cR, cD] = g.ctx;
    g.fam = {
      elo: eb(g.r) - eb(g.d),                                                       // B: team Elo with kill margin
      form: logit((fR.w + 2.5) / (fR.n + 5)) - logit((fD.w + 2.5) / (fD.n + 5)),    // C: decayed recent form (~10 games)
      tier: td(g.r) - td(g.d) - 0.8 * ((cR.weak ?? 0.5) - (cD.weak ?? 0.5)),       // D: tier-aware Elo + weak-league penalty
    };
    if (g.ex) continue;
    const y = g.rw, pB = lg(g.fam.elo), mov = g.kills ? 0.5 + Math.min(1, Math.abs(g.kills[0] - g.kills[1]) / 20) : 1;
    EB.set(g.r, eb(g.r) + 0.12 * mov * (y - pB)); EB.set(g.d, eb(g.d) - 0.12 * mov * (y - pB));
    for (const [id, f, won] of [[g.r, fR, y], [g.d, fD, 1 - y]]) FC.set(id, { w: f.w * 0.9 + won, n: f.n * 0.9 + 1 });
    const pD = lg(td(g.r) - td(g.d)), kD = g.t1 ? 0.15 : 0.06;
    TD.set(g.r, td(g.r) + kD * (y - pD)); TD.set(g.d, td(g.d) - kD * (y - pD));
  }
}

// ---------- team kills features (walk-forward, as bs10: team EWMA kills for/against, line = floor(60-day median total / 2) + .5)
{
  const T = new Map(), glob = { k: 26 }, A0 = 0.15, K0 = 3, team = (id) => T.get(id) || T.set(id, { kf: 13, ka: 13, n: 0 }).get(id);
  const KG = G.filter((g) => g.kills && g.dur > 600 && !g.ex), hist = new Int32Array(200); let lo = 0;
  KG.forEach((g, i) => {
    while (KG[lo].t < g.t - 60 * DAY) { hist[Math.min(199, KG[lo].kills[0] + KG[lo].kills[1])]--; lo++; }
    const n60 = i - lo; let med = 26; if (n60) { let c = 0; const want = Math.floor(n60 / 2); for (let v = 0; v < 200; v++) { c += hist[v]; if (c > want) { med = v; break; } } }
    const A = team(g.r), B = team(g.d), wA = A.n / (A.n + K0), wB = B.n / (B.n + K0), half = glob.k / 2;
    g.kf = { line: Math.floor((med + 0.5) / 2) + 0.5, e: [half + (wA * (A.kf - half)) / 2 + (wB * (B.ka - half)) / 2, half + (wB * (B.kf - half)) / 2 + (wA * (A.ka - half)) / 2], n60 };
    const [ka, kb] = g.kills;
    for (const [X, f, a] of [[A, ka, kb], [B, kb, ka]]) { X.kf += A0 * (f - X.kf); X.ka += A0 * (a - X.ka); X.n++; }
    hist[Math.min(199, ka + kb)]++; glob.k += 0.01 * (ka + kb - glob.k);
  });
}

// ---------- series math
const cl = (q) => (q < 0.01 ? 0.01 : q > 0.99 ? 0.99 : q);
function seriesProbs(p, bo, d) { // [P(A wins series), P(A 2-0), P(B 2-0), P(3 maps)] (Bo3/Bo5)
  const qw = cl(p + d), ql = cl(p - d);
  if (bo === 3) { const s20 = p * qw, s02 = (1 - p) * (1 - ql), s21 = p * (1 - qw) * ql + (1 - p) * ql * qw; return [s20 + s21, s20, s02, 1 - s20 - s02]; }
  let win = 0; const go = (a, b, last, pr) => { if (a === 3) { win += pr; return; } if (b === 3) return; const q = cl(p + (last === 1 ? d : last === -1 ? -d : 0)); go(a + 1, b, 1, pr * q); go(a, b + 1, -1, pr * (1 - q)); };
  go(0, 0, 0, 1); return [win, 0, 0, 0];
}

// ---------- logistic regression (Newton, tiny ridge)
function fitLR(X, y, ridge = 1e-3) {
  const k = X[0].length; let w = new Array(k).fill(0);
  for (let it = 0; it < 50; it++) {
    const g = new Array(k).fill(0), H = Array.from({ length: k }, () => new Array(k).fill(0));
    for (let i = 0; i < X.length; i++) { const p = lg(X[i].reduce((a, x, j) => a + x * w[j], 0)), e = y[i] - p, v = p * (1 - p);
      for (let a = 0; a < k; a++) { g[a] += e * X[i][a]; for (let b = 0; b < k; b++) H[a][b] += v * X[i][a] * X[i][b]; } }
    for (let a = 0; a < k; a++) { g[a] -= ridge * w[a]; H[a][a] += ridge; }
    const M = H.map((r, i) => [...r, g[i]]);
    for (let c = 0; c < k; c++) { let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < k; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let j = c; j <= k; j++) M[r][j] -= f * M[c][j]; } }
    const d = M.map((r, i) => r[k] / r[i]); w = w.map((x, i) => x + d[i]); if (Math.max(...d.map(Math.abs)) < 1e-9) break;
  }
  return w;
}
const ll = (ps, ys) => ps.reduce((a, p, i) => a - (ys[i] ? Math.log(clp(p)) : Math.log(1 - clp(p))), 0) / ps.length;

// ---------- bias terms (logit units, Radiant/A point of view)
const WARM = 8;
const terms = (c0, c1, t, T) => -T.tierC * ((c0.weak ?? 0.5) - (c1.weak ?? 0.5)) - T.rm * (c0.lostLast - c1.lostLast) - T.sp * (c0.stand - c1.stand);
const gameLogit = (g, o, T) => (o.L + terms(g.ctx[0], g.ctx[1], g.t, T)) * (postPatch(g.t) ? T.ps : 1);

// window warm games and cut (60/40 by time, as rc-d4)
const R0 = replay(BASE);
const warmG = (R, g) => { const o = R.out.get(g.id); return o && o.nR >= WARM && o.nD >= WARM ? o : null; };
const WGt = G.filter((g) => g.inW && warmG(R0, g)).map((g) => g.t).sort((a, b) => a - b);
const CUT = WGt[Math.floor(WGt.length * 0.6)];
const fitGames = (R) => G.filter((g) => g.fit && g.t < CUT && warmG(R, g));

// ---------- step 1: choose new-player prior and bias-term sizes on older data (game market log loss after Platt)
const gameLL = (R, T) => { const rows = fitGames(R), L = rows.map((g) => gameLogit(g, R.out.get(g.id), T)), y = rows.map((g) => g.rw), w = fitLR(L.map((x) => [1, x]), y); return { ll: ll(L.map((x) => lg(w[0] + w[1] * x)), y), n: rows.length, w }; };
const T0 = { tierC: 0, rm: 0, ps: 1, sp: 0 };
const newPTries = [0, -0.2, -0.4].map((v) => { const R = v ? replay({ ...BASE, newP: v }) : R0; return { v, R, ll: gameLL(R, T0).ll }; });
const bestNP = newPTries.reduce((a, b) => (b.ll < a.ll - 1e-5 ? b : a));
const RA = bestNP.R;
const GRID = { tierC: [0, 0.2, 0.4, 0.6, 0.8, 1.0], rm: [0, 0.1, 0.2, 0.3, 0.4], ps: [1, 0.9, 0.8, 0.7, 0.6], sp: [0, 0.1, 0.2, 0.3] };
let TB = { ...T0 }; const termLog = [];
for (let pass = 0; pass < 2; pass++) for (const k of Object.keys(GRID)) {
  const tries = GRID[k].map((v) => ({ v, ll: gameLL(RA, { ...TB, [k]: v }).ll }));
  const best = tries.reduce((a, b) => (b.ll < a.ll - 1e-5 ? b : a), tries.find((x) => x.v === TB[k]));
  TB[k] = best.v; if (pass === 1) termLog.push({ term: k, chosen: best.v, tries: tries.map((x) => ({ v: x.v, ll: r4(x.ll) })) });
}
const fitBase = gameLL(RA, T0), fitTerms = gameLL(RA, TB);

// ---------- build market rows (fit range + window), each with A-side features x and outcome y; picks choose the side
const agreeCount = (fam, dir) => ["elo", "form", "tier"].filter((k) => Math.sign(fam[k]) === dir).length; // dir +1 = A/Radiant
const sample = (g, flip) => { const [c0, c1] = flip ? [g.ctx[1], g.ctx[0]] : g.ctx; return { teamWindowGames: [c0.nW, c1.nW], teamAllGames: [c0.n, c1.n], rosterPlayerGames: [c0.plSum, c1.plSum], rosterPlayerWindowGames: [c0.plWSum, c1.plWSum], minPlayerGames: Math.min(c0.plMin, c1.plMin), h2hGames: g.h2h.n, h2hWindowGames: g.h2h.nW }; };
const rows = { game: [], series: [], handicap: [], maps: [], kills: [] };
for (const g of G) {
  const o = warmG(RA, g); if (!o) continue;
  const L = gameLogit(g, o, TB);
  rows.game.push({ t: g.t, g, x: [L], y: g.rw, fam: g.fam, label: [tname(g.r), tname(g.d)], s: sample(g, false) });
  if (g.kf && g.kf.n60 >= 100) for (const s of [0, 1]) rows.kills.push({ t: g.t, g, s, x: [g.kf.e[s] - g.kf.line, s ? -L : L], y: g.kills[s] > g.kf.line ? 1 : 0, line: g.kf.line, team: tname(s ? g.d : g.r) });
}
for (const s of series) {
  const x = RA.ser.get(s.key), g0 = s.games[0]; if (!x || !s.complete || s.draw || g0.ex || ![3, 5].includes(s.bo)) continue;
  if (x.nA < WARM || x.nB < WARM) continue;
  const c0 = g0.r === s.a ? g0.ctx[0] : g0.ctx[1], c1 = g0.r === s.a ? g0.ctx[1] : g0.ctx[0], fam = g0.r === s.a ? g0.fam : { elo: -g0.fam.elo, form: -g0.fam.form, tier: -g0.fam.tier };
  const Ls = (x.ra - x.rb + terms(c0, c1, s.t, TB)) * (postPatch(s.t) ? TB.ps : 1), pr = seriesProbs(lg(Ls), s.bo, BASE.sweepD);
  const base = { t: s.t, ser: s, fam, label: [tname(s.a), tname(s.b)], s: sample(g0, g0.r !== s.a), g: g0 };
  rows.series.push({ ...base, x: [logit(pr[0])], y: s.score[0] > s.score[1] ? 1 : 0 });
  if (s.bo === 3) {
    const favA = pr[0] >= 0.5, p20 = favA ? pr[1] : pr[2];
    rows.handicap.push({ ...base, favA, x: [logit(p20)], y: (favA ? s.score[0] === 2 && s.score[1] === 0 : s.score[1] === 2 && s.score[0] === 0) ? 1 : 0 });
    rows.maps.push({ ...base, x: [logit(pr[3])], y: s.games.length === 3 ? 1 : 0 });
  }
}

// ---------- step 2: Platt / logistic calibration per market, fitted only on rows before fitEnd (from FIT0)
const inWin = (r) => r.t >= W0 && r.t < W1;
function calibrate(fitEnd) { const CAL = {};
  for (const [m, R] of Object.entries(rows)) { const tr = R.filter((r) => r.t >= FIT0 && r.t < fitEnd); CAL[m] = { w: fitLR(tr.map((r) => [1, ...r.x]), tr.map((r) => r.y)), n: tr.length };
    for (const r of R) r.pc = lg(CAL[m].w.reduce((a, w, j) => a + w * (j ? r.x[j - 1] : 1), 0)); }
  return CAL; }
const picksOf = (m) => {
  const out = [];
  if (m === "kills") { const by = new Map(); for (const r of rows.kills) { if (!inWin(r)) continue; const q = Math.max(r.pc, 1 - r.pc), c = by.get(r.g.id); if (!c || q > c.q) by.set(r.g.id, { r, q }); }
    for (const { r, q } of by.values()) { const over = r.pc >= 0.5, dir = (r.s ? -1 : 1) * (over ? 1 : -1);
      out.push({ m, t: r.t, q, hit: (over ? r.y : 1 - r.y), agree: agreeCount(r.g.fam, dir), pick: `${r.team} ${over ? "over" : "under"} ${r.line} kills`, s: sample(r.g, false), league: lname(r.g.lg) }); }
    return out; }
  for (const r of rows[m]) { if (!inWin(r)) continue; const q = Math.max(r.pc, 1 - r.pc), sideA = r.pc >= 0.5, hit = sideA ? r.y : 1 - r.y;
    let dir, pick;
    if (m === "game" || m === "series") { dir = sideA ? 1 : -1; pick = `${r.label[sideA ? 0 : 1]} to win ${m === "game" ? `map ${r.g.gnum}` : `Bo${r.ser.bo}`}`; }
    else if (m === "handicap") { const favDir = r.favA ? 1 : -1; dir = sideA ? favDir : -favDir; pick = sideA ? `${r.label[r.favA ? 0 : 1]} -1.5 maps` : `${r.label[r.favA ? 1 : 0]} +1.5 maps`; }
    else { const mar = Math.abs(r.fam.elo); dir = 0; pick = sideA ? "over 2.5 maps" : "under 2.5 maps"; r._agree = sideA ? 3 - Math.min(3, ["elo", "form", "tier"].filter((k) => Math.abs(r.fam[k]) > 0.5).length) : ["elo", "form", "tier"].filter((k) => Math.abs(r.fam[k]) > 0.5).length; }
    out.push({ m, t: r.t, q, hit, agree: m === "maps" ? r._agree : agreeCount(r.fam, dir), pick: m === "game" || m === "kills" ? pick : `${r.label[0]} vs ${r.label[1]}: ${pick}`, s: r.s, league: lname(r.g.lg) });
  }
  return out;
};
const MARKETS = ["series", "game", "handicap", "maps", "kills"];
const buildAll = (fitEnd) => { const CAL = calibrate(fitEnd); return { CAL, ALL: Object.fromEntries(MARKETS.map((m) => [m, picksOf(m)])) }; };

// ======================================================================= BS2-D09 additions
// Owner rule: every variant is scored on OLDER data only (inner split: fit before CUTI, score on CUTI..CUT); the best is
// chosen there, refitted on all older data, then confirmed ONCE on newer (CUT..W1). Best + runner-ups are reported.
const SEED = 20261214;
const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const gauss = (R) => { let u = 0; while (!u) u = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * R()); };
const wil = (h, n) => { if (!n) return null; const z = 1.96, p = h / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - w), r3(c + w)]; };
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const llOne = (p, y) => -(y ? Math.log(clp(p)) : Math.log(1 - clp(p)));
const olderW = WGt.filter((t) => t < CUT), CUTI = olderW[Math.floor(olderW.length * 0.6)];
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
function bootCI(items, key, seed, reps = 2000) { // cluster bootstrap of the mean of items[key]
  const C = new Map(); for (const it of items) { const c = C.get(it.cid) || { s: 0, n: 0 }; c.s += it[key]; c.n++; C.set(it.cid, c); }
  const arr = [...C.values()], R = rng(seed), out = [];
  for (let r = 0; r < reps; r++) { let s = 0, n = 0; for (let i = 0; i < arr.length; i++) { const c = arr[Math.floor(R() * arr.length)]; s += c.s; n += c.n; } out.push(s / n); }
  out.sort((a, b) => a - b); return [r4(out[Math.floor(reps * 0.025)]), r4(out[Math.floor(reps * 0.975)])];
}

// ------------------------------------------------------------- A. band-wise calibration per market
const plattW = (m, lo, hi) => { const tr = rows[m].filter((r) => r.t >= lo && r.t < hi); return fitLR(tr.map((r) => [1, ...r.x]), tr.map((r) => r.y)); };
const pA = (w, r) => lg(w.reduce((a, wj, j) => a + wj * (j ? r.x[j - 1] : 1), 0));
function pickRows(m, w, lo, hi) {
  const R = rows[m].filter((r) => r.t >= lo && r.t < hi);
  if (m === "kills") { const by = new Map(); for (const r of R) { const p = pA(w, r), q = Math.max(p, 1 - p), c = by.get(r.g.id); if (!c || q > c.q) by.set(r.g.id, { t: r.t, q, hit: p >= 0.5 ? r.y : 1 - r.y, cid: r.g.sid || r.g.id }); } return [...by.values()]; }
  return R.map((r) => { const p = pA(w, r); return { t: r.t, q: Math.max(p, 1 - p), hit: p >= 0.5 ? r.y : 1 - r.y, cid: r.ser ? r.ser.key : r.g.sid || r.g.id }; });
}
// out-of-sample stated chances on older data: Platt refitted every 30 days on everything before that month (stacking set)
const oosOlder = (m, months) => { const out = []; for (let k = months; k >= 1; k--) { const b = CUT - k * 30 * DAY; out.push(...pickRows(m, plattW(m, FIT0, b), b, Math.min(CUT, b + 30 * DAY))); } return out; };
const EDGES = { w05: [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 1.01], w10: [0.5, 0.6, 0.7, 0.8, 1.01], t70: [0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.9, 1.01] };
const bandIx = (E, q) => { for (let i = 1; i < E.length; i++) if (q < E[i]) return i - 1; return E.length - 2; };
const CQ = (q) => Math.min(0.99, Math.max(0.01, q));
const CALS = {
  identity: () => (q) => q,
  platt2: (P) => { const w = fitLR(P.map((p) => [1, logit(clp(p.q))]), P.map((p) => p.hit)); return (q) => lg(w[0] + w[1] * logit(clp(q))); },
  isotonic: (P, prior) => { const S = [...P].sort((a, b) => a.q - b.q), B = [];
    for (const p of S) { B.push({ s: p.hit + prior * p.q, n: 1 + prior, lo: p.q, hi: p.q }); while (B.length > 1 && B[B.length - 2].s / B[B.length - 2].n >= B[B.length - 1].s / B[B.length - 1].n) { const x = B.pop(), y = B.pop(); B.push({ s: x.s + y.s, n: x.n + y.n, lo: y.lo, hi: x.hi }); } }
    const c = B.map((b) => ({ x: (b.lo + b.hi) / 2, v: b.s / b.n }));
    return (q) => { if (q <= c[0].x) return CQ(c[0].v); if (q >= c[c.length - 1].x) return CQ(c[c.length - 1].v); let i = 1; while (c[i].x < q) i++; const f = (q - c[i - 1].x) / (c[i].x - c[i - 1].x || 1); return CQ(c[i - 1].v + f * (c[i].v - c[i - 1].v)); }; },
  band: (P, E, N0) => { const st = E.slice(1).map(() => ({ n: 0, q: 0, h: 0 })); for (const p of P) { const b = st[bandIx(E, p.q)]; b.n++; b.q += p.q; b.h += p.hit; }
    const dl = st.map((b) => (b.n ? (b.n / (b.n + N0)) * (b.h / b.n - b.q / b.n) : 0)); return (q) => CQ(q + dl[bandIx(E, q)]); },
};
const variantsA = [];
for (const months of [3, 6, 9]) {
  variantsA.push({ id: `identity`, months, mk: () => CALS.identity() });
  variantsA.push({ id: `platt2/m${months}`, months, mk: (P) => CALS.platt2(P) });
  for (const pr of [0, 2, 10]) variantsA.push({ id: `isotonic-prior${pr}/m${months}`, months, mk: (P) => CALS.isotonic(P, pr) });
  for (const e of Object.keys(EDGES)) for (const N0 of [0, 25, 50, 100, 200, 400]) variantsA.push({ id: `band-${e}-N0_${N0}/m${months}`, months, mk: (P) => CALS.band(P, EDGES[e], N0) });
}
const ece = (P, f) => { const E = EDGES.t70, st = E.slice(1).map(() => ({ n: 0, q: 0, h: 0 })); for (const p of P) { const q = f(p.q), b = st[bandIx(E, q)]; b.n++; b.q += q; b.h += p.hit; } return st.reduce((a, b) => a + (b.n ? Math.abs(b.q - b.h) : 0), 0) / P.length; };
const bandTable = (P, f) => { const E = EDGES.t70, st = E.slice(1).map((_, i) => ({ band: `${E[i]}-${Math.min(1, E[i + 1])}`, n: 0, q: 0, h: 0 })); for (const p of P) { const q = f(p.q), b = st[bandIx(E, q)]; b.n++; b.q += q; b.h += p.hit; }
  return st.filter((b) => b.n).map((b) => ({ band: b.band, n: b.n, stated: r3(b.q / b.n), real: r3(b.h / b.n), real95: wil(b.h, b.n) })); };
const SR = [];
for (const s of series) { const x = RA.ser.get(s.key), g0 = s.games[0]; if (!x || !s.complete || s.draw || g0.ex || ![3, 5].includes(s.bo) || x.nA < WARM || x.nB < WARM || s.t < FIT0) continue;
  const c0 = g0.r === s.a ? g0.ctx[0] : g0.ctx[1], c1 = g0.r === s.a ? g0.ctx[1] : g0.ctx[0];
  SR.push({ t: s.t, bo: s.bo, key: s.key, L: (x.ra - x.rb + terms(c0, c1, s.t, TB)) * (postPatch(s.t) ? TB.ps : 1), seq: s.games.map((g) => ((g.rw ? g.r : g.d) === s.a ? 1 : 0)) }); }
const NZ = 21, ZN = Array.from({ length: NZ }, (_, i) => -4 + (8 * i) / (NZ - 1)), ZW = (() => { const w = ZN.map((z) => Math.exp(-z * z / 2)), s = w.reduce((a, b) => a + b, 0); return w.map((x) => x / s); })();
const gp = (M, L, z, last) => { const u = M.a + M.b * L + z; return M.mode === "logit" ? lg(u + M.d * last) : cl(lg(u) + M.d * last); };
function seqLik(M, s) { const zs = M.sig ? ZN : [0], ws = M.sig ? ZW : [1]; let tot = 0;
  for (let k = 0; k < zs.length; k++) { let pr = 1, last = 0; for (const y of s.seq) { const p = gp(M, s.L, M.sig * zs[k], last); pr *= y ? p : 1 - p; last = y ? 1 : -1; } tot += ws[k] * pr; } return tot; }
const nll = (M, S) => -S.reduce((a, s) => a + Math.log(Math.max(1e-12, seqLik(M, s))), 0) / S.length;
function fitAB(M, S) { let best = { ...M }, f = nll(best, S);
  for (const st of [0.2, 0.05, 0.01]) { let imp = true; while (imp) { imp = false; for (const [k, dv] of [["a", st], ["a", -st], ["b", st], ["b", -st]]) { const c = { ...best, [k]: best[k] + dv }, fc = nll(c, S); if (fc < f - 1e-9) { best = c; f = fc; imp = true; } } } }
  return { M: best, nll: f }; }
function seriesMC(M, s, N, seed) { const R = rng(seed), need = s.bo === 3 ? 2 : 3; let w = 0, a20 = 0, b20 = 0, m3 = 0;
  for (let i = 0; i < N; i++) { const z = M.sig * gauss(R); let A = 0, B = 0, last = 0; while (A < need && B < need) { const p = gp(M, s.L, z, last); if (R() < p) { A++; last = 1; } else { B++; last = -1; } }
    if (A === need) w++; if (s.bo === 3) { if (A === 2 && B === 0) a20++; if (B === 2 && A === 0) b20++; if (A + B === 3) m3++; } }
  return { win: w / N, a20: a20 / N, b20: b20 / N, m3: m3 / N }; }
function seriesExact(M, s) { const need = s.bo === 3 ? 2 : 3, zs = M.sig ? ZN : [0], ws = M.sig ? ZW : [1]; const o = { win: 0, a20: 0, b20: 0, m3: 0 };
  for (let k = 0; k < zs.length; k++) { const go = (A, B, last, pr) => { if (A === need) { o.win += ws[k] * pr; if (s.bo === 3 && B === 0) o.a20 += ws[k] * pr; if (s.bo === 3 && A + B === 3) o.m3 += ws[k] * pr; return; } if (B === need) { if (s.bo === 3 && A === 0) o.b20 += ws[k] * pr; if (s.bo === 3 && A + B === 3) o.m3 += ws[k] * pr; return; }
    const p = gp(M, s.L, M.sig * zs[k], last); go(A + 1, B, 1, pr * p); go(A, B + 1, -1, pr * (1 - p)); }; go(0, 0, 0, 1); }
  return o; }
// current = t70 per-market Platt on the same series (fitted FIT0..CUT)
const curW = Object.fromEntries(["series", "handicap", "maps"].map((m) => [m, plattW(m, FIT0, CUT)]));
const curBy = new Map(); for (const m of ["series", "handicap", "maps"]) for (const r of rows[m]) if (r.t >= CUT && r.t < W1) { const o = curBy.get(r.ser.key) || {}; o[m] = { p: pA(curW[m], r), y: r.y, favA: r.favA }; curBy.set(r.ser.key, o); }

// ======================================================================= round 2
const T1 = new Map(series.map((s) => [s.key, s.games[0].t1 ? 1 : 0])); for (const s of SR) s.t1 = T1.get(s.key) || 0;
const Mof = (M, s) => (M.sigT1 == null ? M : { ...M, sig: s.t1 ? M.sigT1 : M.sig });
const nllT = (M, S) => -S.reduce((a, s) => a + Math.log(Math.max(1e-12, seqLik(Mof(M, s), s))), 0) / S.length;
function fitAB2(M, S, free = true) { if (!free) return { M, nll: nllT(M, S) }; let best = { ...M }, f = nllT(best, S);
  for (const st of [0.2, 0.05, 0.01]) { let imp = true; while (imp) { imp = false; for (const [k, dv] of [["a", st], ["a", -st], ["b", st], ["b", -st]]) { const c = { ...best, [k]: best[k] + dv }, fc = nllT(c, S); if (fc < f - 1e-9) { best = c; f = fc; imp = true; } } } }
  return { M: best, nll: f }; }
// variants: live raw (+-0.07 prob, a=0 b=1, unfitted), live shape with fitted a,b, d03 best (logit momentum 0.2), shock SD grid, shock+momentum, tier-specific shock
const VB = [{ id: "live+-0.07 raw (a0 b1)", M: { a: 0, b: 1, d: 0.07, sig: 0, mode: "prob" }, free: false }, { id: "live+-0.07 fitted a,b", M: { a: 0, b: 1, d: 0.07, sig: 0, mode: "prob" } },
  { id: "independent", M: { a: 0, b: 1, d: 0, sig: 0, mode: "prob" } }];
for (const d of [0.1, 0.2, 0.3]) VB.push({ id: `d03 logitMomentum${d}`, M: { a: 0, b: 1, d, sig: 0, mode: "logit" } });
for (const sig of [0.4, 0.6, 0.8, 1.0, 1.2]) VB.push({ id: `shockSD${sig}`, M: { a: 0, b: 1, d: 0, sig, mode: "prob" } });
for (const sig of [0.5, 0.8]) for (const d of [0.1, -0.1]) VB.push({ id: `shockSD${sig}+logitMomentum${d}`, M: { a: 0, b: 1, d, sig, mode: "logit" } });
for (const sT1 of [0, 0.4, 0.8]) for (const sig of [0.8, 1.0, 1.2]) VB.push({ id: `tierShock T1=${sT1} other=${sig}`, M: { a: 0, b: 1, d: 0, sig, sigT1: sT1, mode: "prob" } });
const FOLDS = [3, 2, 1].map((k) => [CUT - k * 30 * DAY, CUT - (k - 1) * 30 * DAY]);
const scored = VB.map((v) => { const per = FOLDS.map(([lo, hi]) => { const F = fitAB2(v.M, SR.filter((s) => s.t < lo), v.free !== false), S = SR.filter((s) => s.t >= lo && s.t < hi); return { n: S.length, sum: nllT(F.M, S) * S.length }; });
  const n = per.reduce((a, x) => a + x.n, 0); return { ...v, olderNLL: per.reduce((a, x) => a + x.sum, 0) / n, olderN: n }; }).sort((a, b) => a.olderNLL - b.olderNLL);
const SOLD2 = SR.filter((s) => s.t < CUT), SNEW2 = SR.filter((s) => s.t >= CUT && s.t < W1);
const exactT = (M, s) => seriesExact(Mof(M, s), s);
function judge(v) { const F = fitAB2(v.M, SOLD2, v.free !== false), M = F.M; return { v, M, per: SNEW2.map((s) => { const X = exactT(M, s), c = curBy.get(s.key), yW = s.seq.filter((y) => y).length > s.seq.length / 2 ? 1 : 0;
  const o = { cid: s.key, seqNLL: -Math.log(Math.max(1e-12, seqLik(Mof(M, s), s))), win: llOne(X.win, yW), bo: s.bo, t1: s.t1 };
  if (s.bo === 3 && c) { o.hc = llOne(c.handicap.favA ? X.a20 : X.b20, c.handicap.y); o.mp = llOne(X.m3, s.seq.length === 3 ? 1 : 0); o.p3 = X.m3; o.y3 = s.seq.length === 3 ? 1 : 0; o.hcCur = llOne(c.handicap.p, c.handicap.y); o.mpCur = llOne(c.maps.p, o.y3); }
  if (c) o.winCur = llOne(c.series.p, yW); return o; }) }; }
const LIVE = judge(VB[0]), J = scored.slice(0, 4).map(judge), D03 = judge(scored.find((x) => x.id.startsWith("d03")));
const paired = (A, B, key, seed, filt = () => true) => { const it = A.per.map((o, i) => ({ cid: o.cid, ok: o[key] != null && B.per[i][key] != null && filt(o), d: (o[key] ?? 0) - (B.per[i][key] ?? 0) })).filter((x) => x.ok); return { n: it.length, diff: r4(avg(it.map((x) => x.d))), ci95: bootCI(it, "d", seed) }; };
const rep = (X, i) => ({ variant: X.v.id, fitted: { a: r3(X.M.a), b: r3(X.M.b), d: X.M.d, sig: X.M.sig, sigT1: X.M.sigT1 ?? null }, olderNLL3folds: r4(scored.find((s) => s.id === X.v.id).olderNLL),
  newer: { n: X.per.length, seqNLL: r4(avg(X.per.map((o) => o.seqNLL))), seqNLLvsLiveRaw: paired(X, LIVE, "seqNLL", SEED + 100 + i), seqNLLvsD03: paired(X, D03, "seqNLL", SEED + 200 + i),
    tier1SeqNLLvsLiveRaw: paired(X, LIVE, "seqNLL", SEED + 300 + i, (o) => o.t1), handicapLLvsLiveMarket: (() => { const it = X.per.filter((o) => o.hc != null).map((o) => ({ cid: o.cid, d: o.hc - o.hcCur })); return { n: it.length, diff: r4(avg(it.map((x) => x.d))), ci95: bootCI(it, "d", SEED + 400 + i) }; })(),
    mapsLLvsLiveMarket: (() => { const it = X.per.filter((o) => o.mp != null).map((o) => ({ cid: o.cid, d: o.mp - o.mpCur })); return { n: it.length, diff: r4(avg(it.map((x) => x.d))), ci95: bootCI(it, "d", SEED + 500 + i) }; })(),
    threeMapsStated: r3(avg(X.per.filter((o) => o.p3 != null).map((o) => o.p3))), threeMapsReal: r3(avg(X.per.filter((o) => o.y3 != null).map((o) => o.y3))) } });
// decider test: Bo3 at 1-1, does the game-2 winner take game 3 more than each model says? (momentum predicts yes, shock predicts no)
const dec = (M, S) => { const R = S.filter((s) => s.bo === 3 && s.seq.length === 3); let pr = 0, ob = 0; for (const s of R) { const g2 = s.seq[1], Ms = Mof(M, s);
  const z = Ms.sig ? ZN.map((zz) => Ms.sig * zz) : [0], w = Ms.sig ? ZW : [1]; let num = 0, den = 0; // posterior over shock given 1-1 sequence
  for (let k = 0; k < z.length; k++) { let lik = 1, last = 0; for (const y of s.seq.slice(0, 2)) { const p = gp(Ms, s.L, z[k], last); lik *= y ? p : 1 - p; last = y ? 1 : -1; } const p3 = gp(Ms, s.L, z[k], g2 ? 1 : -1); num += w[k] * lik * (g2 ? p3 : 1 - p3); den += w[k] * lik; }
  pr += num / den; ob += s.seq[2] === g2 ? 1 : 0; } return { n: R.length, game2WinnerTakesGame3Real: r3(ob / R.length), real95: wil(ob, R.length), modelSays: r3(pr / R.length) }; };
const B_OUT = { olderFolds: FOLDS.map(([a, b]) => `${iso(a)}..${iso(b)}`), variants: scored.length, olderRanking: scored.map((s) => ({ variant: s.id, olderNLL: r4(s.olderNLL), n: s.olderN })),
  chosen: rep(J[0], 0), runnerUps: J.slice(1).map((x, i) => rep(x, i + 1)), d03Best: rep(D03, 8), liveRaw: rep(LIVE, 9),
  deciderTest: Object.fromEntries([["older", SOLD2], ["newer", SNEW2]].map(([k, S]) => [k, { liveRaw: dec(LIVE.M, S), d03: dec(D03.M, S), chosen: dec(J[0].M, S) }])) };

// ------------------------------------------------------------- trim re-test: logit(q') = logit(tau) + k (logit(q) - logit(tau)) for q > tau
const TRM = ["series", "game", "handicap", "maps", "kills"];
const OLDQ = Object.fromEntries(TRM.map((m) => [m, oosOlder(m, 9).map((p) => ({ ...p, m }))])), NEWQ = Object.fromEntries(TRM.map((m) => [m, pickRows(m, plattW(m, FIT0, CUT), CUT, W1).map((p) => ({ ...p, m }))]));
const trim = (q, tau, k) => (q > tau ? lg(logit(tau) + k * (logit(Math.min(0.995, q)) - logit(tau))) : q);
const brier = (P, f) => avg(P.map((p) => (f(p) - p.hit) ** 2));
const KS = []; for (let k = 0; k <= 1.2001; k += 0.05) KS.push(+k.toFixed(2));
const VT = [{ id: "noTrim", f: () => (p) => p.q }];
for (const tau of [0.65, 0.7, 0.75, 0.8]) for (const k of KS) if (k !== 1) VT.push({ id: `pooled tau${tau} k${k}`, f: () => (p) => trim(p.q, tau, k), tau, k });
// per-market k at tau 0.75 (k chosen on the same fold's fit part)
const allOld = TRM.flatMap((m) => OLDQ[m]), allNew = TRM.flatMap((m) => NEWQ[m]);
const foldsT = FOLDS; // score each variant on the 3 older folds (pooled rows, OOS Platt), fixed variants need no fit
const scoreT = (f) => { const R = allOld.filter((p) => p.t >= foldsT[0][0]); return { all: brier(R, f), tail: brier(R.filter((p) => p.q > 0.75), f), nTail: R.filter((p) => p.q > 0.75).length }; };
const perMk = { id: "perMarket tau0.75 k fitted on earlier data", fit: (R) => Object.fromEntries(TRM.map((m) => { const T = R.filter((p) => p.m === m && p.q > 0.75); let bk = 1, bb = Infinity; for (const k of KS) { const b = brier(T, (p) => trim(p.q, 0.75, k)); if (b < bb - 1e-9) { bb = b; bk = k; } } return [m, bk]; })) };
const perMkOlder = (() => { let s = 0, n = 0, st = 0, nt = 0; for (const [lo, hi] of foldsT) { const K = perMk.fit(allOld.filter((p) => p.t < lo)), R = allOld.filter((p) => p.t >= lo && p.t < hi), f = (p) => trim(p.q, 0.75, K[p.m]);
  for (const p of R) { const e = (f(p) - p.hit) ** 2; s += e; n++; if (p.q > 0.75) { st += e; nt++; } } } return { all: s / n, tail: st / nt, nTail: nt }; })();
const rankedT = VT.map((v) => ({ ...v, older: scoreT(v.f()) })).concat([{ ...perMk, older: perMkOlder }]).sort((a, b) => a.older.all - b.older.all);
const judgeT = (v, i) => { const f = v.fit ? ((K) => (p) => trim(p.q, 0.75, K[p.m]))(v.fit(allOld)) : v.f(), it = allNew.map((p) => ({ cid: p.cid, d: (f(p) - p.hit) ** 2 - (p.q - p.hit) ** 2, tail: p.q > 0.75 })), tl = it.filter((x) => x.tail);
  const bandN = allNew.filter((p) => p.q >= 0.75 && p.q < 0.8);
  return { variant: v.id, older: { brierAll: r4(v.older.all), brierTail: r4(v.older.tail), nTail: v.older.nTail }, newer: { brierDiffVsNoTrim: r4(avg(it.map((x) => x.d))), ci95: bootCI(it, "d", SEED + 600 + i), tailN: tl.length, tailBrierDiff: r4(avg(tl.map((x) => x.d))), tailCi95: bootCI(tl, "d", SEED + 700 + i),
    band75_80: { n: bandN.length, statedRaw: r3(avg(bandN.map((p) => p.q))), statedAfter: r3(avg(bandN.map(f))), real: r3(avg(bandN.map((p) => p.hit))), real95: wil(bandN.reduce((a, p) => a + p.hit, 0), bandN.length) } } }; };
const liveTrim = rankedT.find((v) => v.id === "pooled tau0.75 k0.75");
const TRIM_OUT = { rule: "older = 3 rolling 30-day folds, stated chances from Platt refitted monthly (out of sample), pooled over 5 markets; choose by older Brier on all candidates", variants: rankedT.length,
  olderRankOfLiveK075: rankedT.indexOf(liveTrim) + 1, olderTop: rankedT.slice(0, 6).map((v) => ({ variant: v.id, brierAll: r4(v.older.all), brierTail: r4(v.older.tail) })),
  noTrimOlder: (() => { const v = rankedT.find((x) => x.id === "noTrim"); return { rank: rankedT.indexOf(v) + 1, brierAll: r4(v.older.all), brierTail: r4(v.older.tail) }; })(),
  chosen: judgeT(rankedT[0], 0), perMarketTrim: (() => { const v = rankedT.find((x) => x.fit); return { olderRank: rankedT.indexOf(v) + 1, kByMarketAllOlder: v.fit(allOld), ...judgeT(v, 8) }; })(), runnerUps: rankedT.slice(1, 4).map((v, i) => judgeT(v, i + 1)), liveK075: judgeT(liveTrim, 9),
  tailOlderByMarket: Object.fromEntries(TRM.map((m) => { const R = OLDQ[m].filter((p) => p.q > 0.75 && p.t >= foldsT[0][0]), N = NEWQ[m].filter((p) => p.q > 0.75); return [m, { older: { n: R.length, stated: r3(avg(R.map((p) => p.q))), real: r3(avg(R.map((p) => p.hit))), real95: wil(R.reduce((a, p) => a + p.hit, 0), R.length) }, newer: { n: N.length, stated: r3(avg(N.map((p) => p.q))), real: r3(avg(N.map((p) => p.hit))), real95: wil(N.reduce((a, p) => a + p.hit, 0), N.length) } }]; })) };

const OUT = { meta: { script: "scripts/dota2/bs2r2-d09-h2h.mjs", run: "node scripts/dota2/bs2r2-d09-h2h.mjs", seed: SEED, cut: new Date(CUT * 1000).toISOString(), newer: `${iso(CUT)}..${iso(W1)}`, excluded: EXCL.source,
  note: "Same base (t70 replica with bias terms) for every series model; live market = per-market Platt to CUT. Exact series probabilities (quadrature) used for scoring; no Monte Carlo noise." }, series: B_OUT, trim: TRIM_OUT };
fs.writeFileSync(path.join(D, "bs2r2-d09-h2h.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ seriesTop: B_OUT.olderRanking.slice(0, 8), chosen: B_OUT.chosen, ru: B_OUT.runnerUps, d03: B_OUT.d03Best, live: B_OUT.liveRaw, dec: B_OUT.deciderTest, trim: TRIM_OUT }, null, 1));
