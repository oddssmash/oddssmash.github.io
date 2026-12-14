// BS2-D09 (brainstorm 9, round 1; changes nothing live): calibration + series simulation + match length.
// Lines below up to MARKETS are copied verbatim from scripts/dota2/t70-portfolio.mjs (live replica + market rows), window default 2026-08-14.
// Run: node scripts/dota2/bs2-d09-calsim.mjs   -> data/dota2/bs2-d09-calsim.json   (fixed seeds, no network)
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
const partA = {};
MARKETS.forEach((m, mi) => {
  const oos = Object.fromEntries([3, 6, 9].map((k) => [k, oosOlder(m, k)]));
  const NEWR = pickRows(m, plattW(m, FIT0, CUT), CUT, W1);
  const scored = variantsA.map((v) => { const fitA = oos[v.months].filter((p) => p.t < CUTI), olderB = oos[9].filter((p) => p.t >= CUTI), fA = v.mk(fitA);
    // older-B uses Platt refitted monthly (out-of-sample) so all variants are scored on the same rows
    return { ...v, olderB_ll: avg(olderB.map((p) => llOne(fA(p.q), p.hit))), olderB_ece: ece(olderB, fA), olderB_n: olderB.length }; })
    .sort((a, b) => a.olderB_ll - b.olderB_ll);
  const idB = scored.find((v) => v.id === "identity");
  const uniq = []; for (const v of scored) if (!uniq.some((u) => u.id === v.id && u.months === v.months)) uniq.push(v);
  const top = uniq.filter((v) => v.id !== "identity").slice(0, 4);
  const fNew = (v) => v.mk(oos[v.months]); // refit on ALL older stacking rows, then judge once on newer
  const idF = CALS.identity(), base = NEWR.map((p) => ({ cid: p.cid, ll: llOne(p.q, p.hit) }));
  const judge = (v) => { const f = fNew(v), it = NEWR.map((p, i) => ({ cid: p.cid, d: llOne(f(p.q), p.hit) - base[i].ll, ll: llOne(f(p.q), p.hit) }));
    return { variant: v.id, older: { n: v.olderB_n, logLoss: r4(v.olderB_ll), ece: r4(v.olderB_ece), vsIdentityLL: r4(v.olderB_ll - idB.olderB_ll) },
      newer: { n: NEWR.length, logLoss: r4(avg(it.map((x) => x.ll))), ece: r4(ece(NEWR, f)), vsIdentityLL: r4(avg(it.map((x) => x.d))), vsIdentityLL95: bootCI(it, "d", SEED + mi) }, newerBands: bandTable(NEWR, f) }; };
  partA[m] = { olderInnerSplit: `${iso(FIT0)}..${iso(CUTI)} fit / ${iso(CUTI)}..${iso(CUT)} score`, variantsScored: uniq.length,
    identityPlatt: { older: { logLoss: r4(idB.olderB_ll), ece: r4(idB.olderB_ece) }, newer: { n: NEWR.length, logLoss: r4(avg(base.map((x) => x.ll))), ece: r4(ece(NEWR, idF)) }, newerBands: bandTable(NEWR, idF) },
    chosen: judge(top[0]), runnerUps: top.slice(1).map(judge), chosenBeatsIdentityOnOlder: top[0].olderB_ll < idB.olderB_ll };
});

// ------------------------------------------------------------- B. series Monte Carlo with game-to-game correlation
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
const variantsB = [];
for (const sig of [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.3]) {
  for (const d of [-0.05, 0, 0.03, 0.05, 0.07, 0.1, 0.15]) variantsB.push({ mode: "prob", d, sig });
  for (const d of [-0.2, 0.2, 0.4]) variantsB.push({ mode: "logit", d, sig });
}
const vid = (M) => `${M.d ? `${M.mode}Momentum${M.d}` : "noMomentum"}+seriesShockSD${M.sig}`;
const SA = SR.filter((s) => s.t < CUTI), SB = SR.filter((s) => s.t >= CUTI && s.t < CUT), SOLD = SR.filter((s) => s.t < CUT), SNEW = SR.filter((s) => s.t >= CUT && s.t < W1);
const scoredB = variantsB.map((v) => { const F = fitAB({ a: 0, b: 1, ...v }, SA); return { id: vid(v), v, olderA_nll: F.nll, olderB_nll: nll(F.M, SB), Mold: F.M }; }).sort((a, b) => a.olderB_nll - b.olderB_nll);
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
const MC_N = 20000;
function judgeB(e, idx) { const F = fitAB({ ...e.Mold }, SOLD), M = F.M; let mcErr = 0; const it = [];
  SNEW.forEach((s, i) => { const P = seriesMC(M, s, MC_N, SEED + 1000 * idx + i), X = seriesExact(M, s), c = curBy.get(s.key); if (!c) return; mcErr = Math.max(mcErr, Math.abs(P.win - X.win), Math.abs(P.m3 - X.m3));
    const yW = s.seq.filter((y) => y).length > s.seq.length / 2 ? 1 : 0, o = { cid: s.key, winSim: llOne(P.win, yW), winCur: llOne(c.series.p, yW) };
    o.winD = o.winSim - o.winCur;
    if (s.bo === 3) { const pf = c.handicap.favA ? P.a20 : P.b20, y3 = s.seq.length === 3 ? 1 : 0; o.hcSim = llOne(pf, c.handicap.y); o.hcCur = llOne(c.handicap.p, c.handicap.y); o.hcD = o.hcSim - o.hcCur; o.mpSim = llOne(P.m3, y3); o.mpCur = llOne(c.maps.p, y3); o.mpD = o.mpSim - o.mpCur; o.p3 = P.m3; o.y3 = y3; o.pW = P.win; o.yW = yW; }
    else { o.pW = P.win; o.yW = yW; }
    it.push(o); });
  const b3 = it.filter((o) => o.hcSim != null);
  return { variant: e.id, fitted: { a: r3(M.a), b: r3(M.b), d: M.d, mode: M.mode, shockSD: M.sig }, older: { seriesNLL_innerB: r4(e.olderB_nll), nB: SB.length },
    newer: { n: it.length, nBo3: b3.length, monteCarloSims: MC_N, monteCarloMaxAbsErrVsExact: r4(mcErr),
      winnerLL: { sim: r4(avg(it.map((o) => o.winSim))), current: r4(avg(it.map((o) => o.winCur))), diff: r4(avg(it.map((o) => o.winD))), diff95: bootCI(it, "winD", SEED + 11 + idx) },
      handicap20LL: { sim: r4(avg(b3.map((o) => o.hcSim))), current: r4(avg(b3.map((o) => o.hcCur))), diff: r4(avg(b3.map((o) => o.hcD))), diff95: bootCI(b3, "hcD", SEED + 21 + idx) },
      threeMapsLL: { sim: r4(avg(b3.map((o) => o.mpSim))), current: r4(avg(b3.map((o) => o.mpCur))), diff: r4(avg(b3.map((o) => o.mpD))), diff95: bootCI(b3, "mpD", SEED + 31 + idx) },
      threeMapsStatedVsReal: { stated: r3(avg(b3.map((o) => o.p3))), real: r3(avg(b3.map((o) => o.y3))), real95: wil(b3.filter((o) => o.y3).length, b3.length) },
      winnerBands: bandTable(it.map((o) => ({ q: Math.max(o.pW, 1 - o.pW), hit: o.pW >= 0.5 ? o.yW : 1 - o.yW })), (q) => q) } }; }
// descriptive: does a Bo3 go to 3 maps more often than independent games predict? (indep model fitted on older)
const IND = fitAB({ a: 0, b: 1, d: 0, sig: 0, mode: "prob" }, SOLD).M;
const desc = (S) => { const b3 = S.filter((s) => s.bo === 3), X = b3.map((s) => seriesExact(IND, s)), g2 = b3.filter((s) => s.seq[0] === 1);
  const pg2 = g2.map((s) => gp(IND, s.L, 0, 0)); return { bo3: b3.length, threeMapsReal: r3(avg(b3.map((s) => (s.seq.length === 3 ? 1 : 0)))), threeMaps95: wil(b3.filter((s) => s.seq.length === 3).length, b3.length), threeMapsIndependentPred: r3(avg(X.map((x) => x.m3))),
    afterAWinsG1_AWinsG2Real: r3(avg(g2.map((s) => s.seq[1]))), afterAWinsG1_pred: r3(avg(pg2)), n: g2.length }; };
const partB = { seriesOlder: SOLD.length, seriesNewer: SNEW.length, variantsScored: scoredB.length, choiceRule: "lowest older-B negative log-likelihood of the exact map sequence (fit on older-A)",
  olderTop5: scoredB.slice(0, 5).map((e) => ({ variant: e.id, olderB_nll: r4(e.olderB_nll) })), independentOlderB_nll: r4(scoredB.find((e) => e.id === "noMomentum+seriesShockSD0").olderB_nll),
  chosen: judgeB(scoredB[0], 0), runnerUps: scoredB.slice(1, 4).map((e, i) => judgeB(e, i + 1)), independentBaseline: judgeB(scoredB.find((e) => e.id === "noMomentum+seriesShockSD0"), 9),
  overdispersion: { older: desc(SOLD.filter((s) => s.t >= W0)), newer: desc(SNEW) } };

// ------------------------------------------------------------- C. match length (minutes), pre-draft, with intervals
const DG = G.filter((g) => !g.ex && g.dur > 600 && g.t >= FIT0 - 120 * DAY);
function durFeatures(Wd, alpha) { // walk-forward: rolling Wd-day median minutes (line), team EWMA minutes shrunk to the line
  const T = new Map(), out = new Map(), win = []; let lo = 0;
  for (const g of DG) { while (lo < win.length && win[lo].t < g.t - Wd * DAY) lo++;
    const cur = win.slice(lo).map((x) => x.m).sort((a, b) => a - b), line = cur.length >= 30 ? cur[Math.floor(cur.length / 2)] : 38;
    const tm = (id) => T.get(id) || { d: line, n: 0 }, A = tm(g.r), B = tm(g.d), dev = (X) => (X.n / (X.n + 3)) * (X.d - line);
    const o = warmG(RA, g), Lg = o ? gameLogit(g, o, TB) : null;
    out.set(g.id, { line, devSum: dev(A) + dev(B), absL: Lg == null ? null : Math.abs(Lg - g.sideL), t1: g.t1 ? 1 : 0, later: (g.gnum || 1) > 1 ? 1 : 0, pp: postPatch(g.t) ? 1 : 0, y: g.dur / 60, t: g.t, cid: g.sid || g.id, n: cur.length });
    const m = g.dur / 60; win.push({ t: g.t, m });
    for (const id of [g.r, g.d]) { const X = tm(id); T.set(id, { d: X.n ? X.d + alpha * (m - X.d) : line + 0.5 * (m - line), n: X.n + 1 }); }
  }
  return out;
}
const SUBSETS = { lineOnly: [], team: ["devSum"], teamGap: ["devSum", "absL"], all: ["devSum", "absL", "t1", "later", "pp"] };
const ols = (X, y) => { const k = X[0].length, A = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  for (let i = 0; i < X.length; i++) for (let a = 0; a < k; a++) { A[a][k] += X[i][a] * y[i]; for (let b = 0; b < k; b++) A[a][b] += X[i][a] * X[i][b]; }
  for (let a = 0; a < k; a++) A[a][a] += 1e-6;
  for (let c = 0; c < k; c++) { let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; [A[c], A[p]] = [A[p], A[c]]; for (let r = 0; r < k; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j]; } }
  return A.map((r, i) => r[k] / r[i]); };
const xOf = (f, S) => [1, ...S.map((k) => f[k])];
const qtl = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))]; };
function durModel(F, S, lo, hi, resDays) { const tr = [...F.values()].filter((f) => f.t >= lo && f.t < hi && f.absL != null && f.n >= 30);
  const w = ols(tr.map((f) => xOf(f, S).map((v, j) => (j ? v : 1))), tr.map((f) => f.y - f.line)); // predict minutes above the line
  const pred = (f) => f.line + xOf(f, S).reduce((a, v, j) => a + v * w[j], 0), res = tr.filter((f) => f.t >= hi - resDays * DAY).map((f) => f.y - pred(f));
  return { w, pred, res, q: { q025: qtl(res, 0.025), q10: qtl(res, 0.1), q90: qtl(res, 0.9), q975: qtl(res, 0.975) } }; }
const variantsC = []; const FCACHE = new Map();
for (const Wd of [30, 60, 90]) for (const alpha of [0.1, 0.2, 0.3]) { const F = durFeatures(Wd, alpha); FCACHE.set(`${Wd}/${alpha}`, F); for (const sk of Object.keys(SUBSETS)) for (const resDays of [60, 180]) variantsC.push({ id: `line${Wd}d-ewma${alpha}-${sk}-res${resDays}d`, Wd, alpha, sk, resDays, F }); }
const evalSet = (F, lo, hi) => [...F.values()].filter((f) => f.t >= lo && f.t < hi && f.absL != null && f.n >= 30);
// score on older inner split: mean pinball loss at 10/50/90% (rewards a right centre AND honest width)
const pinball = (y, p, q) => (y >= p ? q * (y - p) : (1 - q) * (p - y));
const scoreC = (M, E) => avg(E.map((f) => { const p = M.pred(f); return (pinball(f.y, p + M.q.q10, 0.1) + pinball(f.y, p, 0.5) + pinball(f.y, p + M.q.q90, 0.9)) / 3; }));
const scoredC = variantsC.map((v) => { const M = durModel(v.F, SUBSETS[v.sk], FIT0, CUTI, v.resDays); return { ...v, olderB: scoreC(M, evalSet(v.F, CUTI, CUT)), nB: evalSet(v.F, CUTI, CUT).length }; }).sort((a, b) => a.olderB - b.olderB);
const baseC = scoredC.find((v) => v.id === "line60d-ewma0.1-lineOnly-res180d");
function judgeC(v, idx) { const M = durModel(v.F, SUBSETS[v.sk], FIT0, CUT, v.resDays), B = durModel(baseC.F, [], FIT0, CUT, 180), E = evalSet(v.F, CUT, W1), EB = new Map(evalSet(baseC.F, CUT, W1).map((f) => [f.cid + ":" + f.t, f]));
  const it = E.map((f) => { const p = M.pred(f), fb = EB.get(f.cid + ":" + f.t), pb = B.pred(fb), pOver = M.res.filter((r) => r > f.line - p).length / M.res.length, over = f.y > f.line ? 1 : 0;
    return { cid: f.cid, e2: (f.y - p) ** 2, e2b: (fb.y - pb) ** 2, d2: (f.y - p) ** 2 - (fb.y - pb) ** 2, ae: Math.abs(f.y - p), in80: f.y >= p + M.q.q10 && f.y <= p + M.q.q90 ? 1 : 0, in95: f.y >= p + M.q.q025 && f.y <= p + M.q.q975 ? 1 : 0,
      pOver, over, pin: (pinball(f.y, p + M.q.q10, 0.1) + pinball(f.y, p, 0.5) + pinball(f.y, p + M.q.q90, 0.9)) / 3 - (pinball(fb.y, pb + B.q.q10, 0.1) + pinball(fb.y, pb, 0.5) + pinball(fb.y, pb + B.q.q90, 0.9)) / 3 }; });
  const n = it.length, base = avg(it.map((o) => o.over)), olderOver = avg(evalSet(v.F, FIT0, CUT).map((f) => (f.y > f.line ? 1 : 0)));
  const bs = (o) => (o.pOver - o.over) ** 2, bs0 = (o) => (olderOver - o.over) ** 2; it.forEach((o) => { o.bsd = bs(o) - bs0(o); });
  const picks = it.filter((o) => Math.abs(o.pOver - 0.5) >= 0.1), ph = picks.filter((o) => (o.pOver >= 0.5 ? o.over : 1 - o.over)).length;
  const mse = avg(it.map((o) => o.e2)), mseB = avg(it.map((o) => o.e2b)), vary = avg(it.map((o) => o.e2b)) ;
  return { variant: v.id, coef: M.w.map(r3), older: { pinballInnerB: r4(v.olderB), nB: v.nB }, newer: { n, maeMin: r3(avg(it.map((o) => o.ae))), rmseMin: r3(Math.sqrt(mse)), rmseLineOnlyMin: r3(Math.sqrt(mseB)),
    mseSkillVsLineOnly: r4(1 - mse / mseB), mseDiff95: bootCI(it, "d2", SEED + 50 + idx), pinballDiffVsLineOnly: r4(avg(it.map((o) => o.pin))), pinballDiff95: bootCI(it, "pin", SEED + 60 + idx),
    interval80: { lowMin: r3(M.q.q10), highMin: r3(M.q.q90), widthMin: r3(M.q.q90 - M.q.q10), coverage: r3(avg(it.map((o) => o.in80))), coverage95ci: wil(it.reduce((a, o) => a + o.in80, 0), n) },
    interval95: { widthMin: r3(M.q.q975 - M.q.q025), coverage: r3(avg(it.map((o) => o.in95))), coverage95ci: wil(it.reduce((a, o) => a + o.in95, 0), n) },
    overLine: { newerOverRate: r3(base), brierSkillVsOlderRate: r4(-avg(it.map((o) => o.bsd)) / avg(it.map(bs0))), brierDiff95: bootCI(it, "bsd", SEED + 70 + idx), picksAtLeast10ptsFrom50: picks.length, pickHitRate: picks.length ? r3(ph / picks.length) : null, pickHit95: wil(ph, picks.length),
      bands: bandTable(it.map((o) => ({ q: Math.max(o.pOver, 1 - o.pOver), hit: o.pOver >= 0.5 ? o.over : 1 - o.over })), (q) => q) } } }; }
const partC = { variantsScored: scoredC.length, choiceRule: "lowest older-B mean pinball loss (10/50/90%) after fitting on older-A", olderTop5: scoredC.slice(0, 5).map((v) => ({ variant: v.id, olderB: r4(v.olderB) })),
  lineOnlyOlderB: r4(baseC.olderB), chosen: judgeC(scoredC[0], 0), runnerUps: scoredC.slice(1, 4).map((v, i) => judgeC(v, i + 1)), lineOnlyBaseline: judgeC(baseC, 9) };

const OUT = { meta: { script: "scripts/dota2/bs2-d09-calsim.mjs", run: "node scripts/dota2/bs2-d09-calsim.mjs", seed: SEED, window: `${FROM}..2026-11-29`, excluded: EXCL.source,
  olderInnerFit: `${iso(FIT0)}..${iso(CUTI)}`, olderInnerScore: `${iso(CUTI)}..${iso(CUT)}`, newer: `${iso(CUT)}..${iso(W1)}`, cut: new Date(CUT * 1000).toISOString(),
  rule: "Every variant scored on older data only; chosen there; refitted on all older; judged once on newer. Intervals: 95% cluster bootstrap (2000 reps, by series) or Wilson.",
  leakNote: "Bias-term sizes (copied t70 step 1) are chosen on FIT0..CUT, so older-B scores share that fit; newer is clean." },
  A_calibration: partA, B_seriesSimulation: partB, C_matchLength: partC };
fs.writeFileSync(path.join(D, "bs2-d09-calsim.json"), JSON.stringify(OUT, null, 1));
const brief = { meta: OUT.meta.newer, A: Object.fromEntries(MARKETS.map((m) => [m, { id: partA[m].identityPlatt.newer, chosen: [partA[m].chosen.variant, partA[m].chosen.older, partA[m].chosen.newer], ru: partA[m].runnerUps.map((r) => [r.variant, r.older.vsIdentityLL, r.newer.vsIdentityLL, r.newer.vsIdentityLL95]) }])),
  B: { top: partB.olderTop5, indB: partB.independentOlderB_nll, chosen: partB.chosen, ru: partB.runnerUps.map((r) => [r.variant, r.older, r.newer.winnerLL, r.newer.handicap20LL, r.newer.threeMapsLL]), ind: partB.independentBaseline.newer, od: partB.overdispersion },
  C: { top: partC.olderTop5, base: partC.lineOnlyOlderB, chosen: partC.chosen, ru: partC.runnerUps.map((r) => [r.variant, r.older, r.newer.mseSkillVsLineOnly, r.newer.mseDiff95, r.newer.interval80]), baseline: partC.lineOnlyBaseline.newer } };
console.log(JSON.stringify(brief, null, 1));
