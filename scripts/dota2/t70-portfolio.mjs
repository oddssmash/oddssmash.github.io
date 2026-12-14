// T70: formula-only Dota 2 pick portfolio aiming at a COMBINED published hit rate >= 70% (not every pick).
// Read-only research script: reads data/dota2/*.json, writes data/dota2/t70-portfolio[-<from>].json only. No network.
// Base = exact replica of the live model replay (copied from scripts/dota2/rc-d4-replay.mjs, frozen K=0.1 H=730 w=1 kb=2).
// Steps:
//  1. Bias-fix terms added to the base logit (tier mismatch, rematch-after-loss, post-patch shrink, stand-in) + new-player prior.
//     Sizes chosen by log loss on OLDER data only: all non-excluded warm games from FIT0 (window start - 365 d) to the CUT.
//  2. Each market (series winner Bo3/Bo5, game winner pre-draft, Bo3 map handicap 1.5, Bo3 total maps 2.5, team kills)
//     is Platt-calibrated on older data only.
//  3. Independent agreement families: team Elo with kill margin, recent form, tier-aware Elo (the player rating is the base).
//  4. On the older 60% of the window: per market a calibrated-p threshold + minimum family agreement, chosen together by an
//     exact knapsack so the combined older hit rate >= target at the largest volume. The target's safety margin is set by a
//     nested split inside the older part (choose on older-A, check on older-B, calibrators refitted before older-B).
//  5. Judged once on the newer 40%: combined hit rate (Wilson 95%), picks/day, mix, trade-off curve, calibration.
//  Also: odds-floor PROXY (no real Dota odds exist locally): only picks with calibrated p <= 0.645 (fair odds >= 1.55).
// Window: T70_FROM (default 2026-09-14) .. 2026-11-29. Streamer/amateur leagues excluded from all graded rows.
// Run: node scripts/dota2/t70-portfolio.mjs            (T70_FROM=2026-08-14 for the longer window)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const clp = (p) => Math.min(0.999, Math.max(0.001, p));

const FROM = process.env.T70_FROM || "2026-09-14";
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

// ---------- step 4: knapsack: per market (threshold, min agreement) or off; maximise picks s.t. hits >= target * picks
// cap = optional upper bound on calibrated p (odds-floor proxy: p <= 0.645 <=> fair decimal odds >= 1.55)
const TAUS = []; for (let x = 0.55; x <= 0.9501; x += 0.01) TAUS.push(Math.round(x * 100) / 100);
const MIN_N = 15;
const keep = (p, r, cap) => p.q >= r.minCalibratedP && p.agree >= r.minFamiliesAgreeing && p.q <= cap;
function choose(target, ALL, pred, cap = 1) {
  const opts = MARKETS.map((m) => { const P = ALL[m].filter((p) => pred(p) && p.q <= cap), o = [{ m, off: true, n: 0, h: 0 }];
    for (const tau of TAUS) { if (tau > cap) break; for (const k of [0, 1, 2, 3]) { const S = P.filter((p) => p.q >= tau && p.agree >= k); if (S.length >= MIN_N) o.push({ m, tau, k, n: S.length, h: S.reduce((a, p) => a + p.hit, 0) }); } }
    return o; });
  let dp = new Map([[0, { sur: 0, path: [] }]]);
  for (const o of opts) { const nx = new Map();
    for (const [n, v] of dp) for (const x of o) { const nn = n + x.n, sur = v.sur + x.h - target * x.n, cur = nx.get(nn); if (!cur || sur > cur.sur + 1e-9) nx.set(nn, { sur, path: [...v.path, x] }); }
    dp = nx; }
  let best = null; for (const [n, v] of dp) if (n > 0 && v.sur >= -1e-9 && (!best || n > best.n)) best = { n, ...v };
  return best ? best.path.filter((x) => !x.off).map(({ m, tau, k }) => ({ market: m, minCalibratedP: tau, minFamiliesAgreeing: k })) : [];
}
const apply = (rules, ALL, pred, cap = 1) => rules.flatMap((r) => ALL[r.market].filter((p) => pred(p) && keep(p, r, cap)));
const wilson = (h, n) => { if (!n) return null; const z = 1.96, p = h / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - w), r3(c + w)]; };
const summ = (P, days) => { const n = P.length, h = P.reduce((a, p) => a + p.hit, 0); return { picks: n, hits: h, hitRate: n ? r3(h / n) : null, ci95: wilson(h, n), meanStatedP: n ? r3(P.reduce((a, p) => a + p.q, 0) / n) : null, picksPerDay: r3(n / days),
  mix: Object.fromEntries(MARKETS.map((m) => { const S = P.filter((p) => p.m === m), hh = S.reduce((a, p) => a + p.hit, 0); return [m, { picks: S.length, hitRate: S.length ? r3(hh / S.length) : null, meanStatedP: S.length ? r3(S.reduce((a, p) => a + p.q, 0) / S.length) : null }]; })) }; };
const short = (rules) => rules.map((r) => `${r.market}>=${r.minCalibratedP}/agree${r.minFamiliesAgreeing}`).join(" ; ") || "(no picks)";

// inner (nested) split of the OLDER part: choose on older-A, check on older-B, with calibrators refitted before CUT2.
// The smallest older-A target whose older-B hit rate >= 0.70 sets the safety margin used for the final choice on all older data.
const CUT2 = WGt.filter((t) => t < CUT)[Math.floor(WGt.filter((t) => t < CUT).length * 0.6)];
const TARGETS = [0.6, 0.65, 0.68, 0.7, 0.72, 0.74, 0.76, 0.78, 0.8, 0.82, 0.85];
const days = (a, b) => (b - a) / DAY;
function nested(cap) {
  const { ALL: AI } = buildAll(CUT2), A = (p) => p.t < CUT2, B = (p) => p.t >= CUT2 && p.t < CUT;
  const tab = TARGETS.map((tg) => { const rules = choose(tg, AI, A, cap), PB = apply(rules, AI, B, cap); return { target: tg, rules: short(rules), olderB: summ(PB, days(CUT2, CUT)) }; });
  const ok = tab.find((x) => x.olderB.picks >= 30 && x.olderB.hitRate >= 0.7);
  return { innerCut: new Date(CUT2 * 1000).toISOString(), table: tab.map((x) => ({ target: x.target, rules: x.rules, olderB: { picks: x.olderB.picks, hitRate: x.olderB.hitRate, ci95: x.olderB.ci95 } })), chosenTarget: ok ? ok.target : null };
}
function runPortfolio(cap) {
  const N = nested(cap);
  const { ALL, CAL } = buildAll(CUT), OLD = (p) => p.t < CUT && p.t >= W0, NEW = (p) => p.t >= CUT;
  const ev = (rules) => ({ rules, older: summ(apply(rules, ALL, OLD, cap), days(W0, CUT)), newer: summ(apply(rules, ALL, NEW, cap), days(CUT, W1)) });
  const naive = ev(choose(0.70, ALL, OLD, cap)), final = N.chosenTarget ? ev(choose(N.chosenTarget, ALL, OLD, cap)) : null;
  const curve = TARGETS.map((tg) => { const e = ev(choose(tg, ALL, OLD, cap)); return { olderTarget: tg, rules: short(e.rules), older: { picks: e.older.picks, hitRate: e.older.hitRate }, newer: { picks: e.newer.picks, hitRate: e.newer.hitRate, ci95: e.newer.ci95, picksPerDay: e.newer.picksPerDay, meanStatedP: e.newer.meanStatedP } }; });
  return { N, ALL, CAL, OLD, NEW, naive, final, curve };
}
const MAIN = runPortfolio(1), PROXY = runPortfolio(0.645);
const { ALL, CAL, NEW } = MAIN;

// best attainable under the proxy floor (no target): candidate picks with 0.55 <= p <= 0.645, per market, older vs newer
const proxyBands = Object.fromEntries(MARKETS.map((m) => { const S = (pr) => ALL[m].filter((p) => pr(p) && p.q <= 0.645 && p.q >= 0.55), o = S(MAIN.OLD), n = S(NEW), hr = (X) => (X.length ? r3(X.reduce((a, p) => a + p.hit, 0) / X.length) : null);
  return [m, { older: { n: o.length, hitRate: hr(o) }, newer: { n: n.length, hitRate: hr(n), ci95: wilson(n.reduce((a, p) => a + p.hit, 0), n.length) } }]; }));

// ---------- calibration on newer data: stated (calibrated) vs real
const bandOf = (q) => (q < 0.6 ? "0.50-0.60" : q < 0.65 ? "0.60-0.65" : q < 0.7 ? "0.65-0.70" : q < 0.75 ? "0.70-0.75" : q < 0.8 ? "0.75-0.80" : q < 0.9 ? "0.80-0.90" : "0.90+");
const calTab = (P) => { const o = {}; for (const p of P) (o[bandOf(p.q)] ||= []).push(p); return Object.fromEntries(Object.entries(o).sort().map(([k, S]) => [k, { n: S.length, stated: r3(S.reduce((a, p) => a + p.q, 0) / S.length), real: r3(S.reduce((a, p) => a + p.hit, 0) / S.length) }])); };
const FINAL = MAIN.final || MAIN.naive, PUBN = apply(FINAL.rules, ALL, NEW);
const calibrationNewer = { publishedPicks: calTab(PUBN), byMarketAllCandidates: Object.fromEntries(MARKETS.map((m) => [m, calTab(ALL[m].filter(NEW))])),
  meanStatedVsReal: Object.fromEntries(MARKETS.map((m) => { const S = ALL[m].filter(NEW); return [m, { n: S.length, stated: r3(S.reduce((a, p) => a + p.q, 0) / S.length), real: r3(S.reduce((a, p) => a + p.hit, 0) / S.length) }]; })) };

const rowOut = (p) => ({ date: new Date(p.t * 1000).toISOString().slice(0, 16), market: p.m, league: p.league, pick: p.pick, statedP: r3(p.q), fairDecimalOdds: r3(1 / p.q), familiesAgreeing: p.agree, hit: p.hit,
  basedOnGames: p.s.teamWindowGames[0] + p.s.teamWindowGames[1], sample: p.s });
const cnt = (P) => { const b = P.map((p) => p.s.teamWindowGames[0] + p.s.teamWindowGames[1]).sort((a, c) => a - c), pm = P.map((p) => p.s.minPlayerGames).sort((a, c) => a - c);
  return { picks: P.length, basedOnGamesMedian: b[Math.floor(b.length / 2)] ?? null, basedOnGamesMin: b[0] ?? null, minPlayerGamesMedian: pm[Math.floor(pm.length / 2)] ?? null, h2hZeroShare: P.length ? r3(P.filter((p) => p.s.h2hGames === 0).length / P.length) : null }; };
const pack = (R) => ({ nested: R.N, naiveTarget070: R.naive, final: R.final, tradeoffCurve: R.curve });
const OUT = {
  meta: { script: "scripts/dota2/t70-portfolio.mjs", run: `node scripts/dota2/t70-portfolio.mjs${FROM !== "2026-09-14" ? ` (T70_FROM=${FROM})` : ""}`, window: `${FROM}..2026-11-29`, excluded: EXCL.source,
    fitRange: `${new Date(FIT0 * 1000).toISOString().slice(0, 10)}..cut (older only)`, cut: new Date(CUT * 1000).toISOString(), olderDays: r3(days(W0, CUT)), newerDays: r3(days(CUT, W1)), warmGate: WARM, minPicksPerMarketOption: MIN_N,
    oddsData: "No sportsbook Dota 2 prices exist locally: data/dota2/odds-status.json and public-dota2/data/odds-status.json say 'no key ... estimated lines only'; public-dota2/data/lines.json books.bookmaker = null; G:/claude-work/oddssmash/pub has odds only for NBA. Picks with real odds: 0.",
    sampleCountFields: "sample.teamWindowGames = each team's non-excluded window games before the pick; teamAllGames = all-history games; rosterPlayerGames = sum over the 5 players of their prior games (all history); rosterPlayerWindowGames = same, window only; minPlayerGames = least-experienced of the 10 players; h2hGames / h2hWindowGames = prior games between the two teams. basedOnGames = teamWindowGames[0] + teamWindowGames[1].",
    note: "Ratings warm up on all history (live replica). Term sizes and calibration fitted on fit range before cut; thresholds on the older part of the window; newer 40% touched once." },
  step1: { newPlayerPrior: { chosen: bestNP.v, tries: newPTries.map((x) => ({ v: x.v, ll: r4(x.ll) })) }, terms: TB, termSearch: termLog, olderGameLogLoss: { base: r4(fitBase.ll), withTerms: r4(fitTerms.ll), n: fitTerms.n } },
  calibrators: Object.fromEntries(Object.entries(CAL).map(([m, c]) => [m, { coef: c.w.map(r4), trainRows: c.n }])),
  noFloor: pack(MAIN),
  oddsFloorProxy: { label: "PROXY (no real odds): only picks with calibrated p <= 0.645, i.e. fair decimal odds >= 1.55. Break-even at 1.55 is 64.5%.", ...pack(PROXY), bandHitRates: proxyBands },
  calibrationNewer, sampleCountsNewerPublished: cnt(PUBN),
  newerPublishedRows: PUBN.sort((a, b) => a.t - b.t).map(rowOut),
};
const tag = FROM === "2026-09-14" ? "" : "-" + FROM.slice(5).replace("-", "");
fs.writeFileSync(path.join(D, `t70-portfolio${tag}.json`), JSON.stringify(OUT, null, 1));
const brief = (R) => ({ nested: R.N, naive: R.naive && { rules: short(R.naive.rules), older: R.naive.older, newer: R.naive.newer }, final: R.final && { rules: short(R.final.rules), older: R.final.older, newer: R.final.newer } });
console.log(JSON.stringify({ meta: OUT.meta.cut, step1: { newP: bestNP.v, terms: TB, ll: OUT.step1.olderGameLogLoss }, main: brief(MAIN), proxy: brief(PROXY), proxyBands, calMean: calibrationNewer.meanStatedVsReal, pubCal: calibrationNewer.publishedPicks, counts: OUT.sampleCountsNewerPublished }, null, 1));
for (const c of MAIN.curve) console.log("MAIN", JSON.stringify(c));
for (const c of PROXY.curve) console.log("PROXY", JSON.stringify(c));
