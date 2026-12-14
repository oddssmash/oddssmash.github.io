// bs2r2-d08 (round 2): round-1 bs2-d08 script + fresh site games (from bs2-d10-site-series.json, d10 append code), frozen cut.
// bs2-d08 MARKET ANALYST: which formula subsets are most likely to beat a 1.55 decimal price (owner's counting rule).
// Read-only research: reads data/dota2/*.json, writes data/dota2/bs2-d08-market.json only. No network.
// Base model + bias terms = verbatim copy of scripts/dota2/t70-portfolio.mjs steps 0-1 (live replica, frozen K=0.1 H=730).
// Adds a CONSENSUS model (what a market that prices on reputation would say): logistic on team Elo-with-kill-margin,
// recent form and tier-aware Elo only (no player ratings, no stand-in/rematch/patch terms), fitted on older data.
// No real Dota prices exist locally -> PROXY book price = 1 / (consensus p * OVERROUND). Clearly a proxy.
// Markets: map winner (pre-draft), series winner Bo3/Bo5, Bo3 map handicap +-1.5 (both lines per series).
// Window D08_FROM (default 2026-08-14, 3.5 months) .. 2026-11-29; older 60% / newer 40% by time (same cut rule as t70).
// Everything chosen on older; newer touched once. Bootstrap CIs are series-clustered, seed 20261214 (mulberry32).
// Run: node scripts/dota2/bs2-d08-market.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const clp = (p) => Math.min(0.999, Math.max(0.001, p));

const FROM = process.env.D08_FROM || "2026-08-14";
const LOCAL = rj(path.join(D, "matches.json")).matches;
const LEAGUES = rj(path.join(D, "leagues.json"), {}), TEAMS = rj(path.join(D, "teams.json"), {});
const LOCAL_END = LOCAL.reduce((a, g) => Math.max(a, g.t), 0);
// ---- site games (series pages): convert to the local match format. Game start = series start + 55 min per earlier game.
const SITE = rj(path.join(D, "bs2-d10-site-series.json"), {}), SITEG = new Map(); // game id -> { pDraftPickedFn data }
const LID = new Map(Object.entries(LEAGUES).map(([k, v]) => [v.name, +k]));
let synth = 990000; const extraG = [], have = new Set(LOCAL.map((g) => g.id));
for (const s of Object.values(SITE)) {
  if (s.error) continue;
  if (!LID.has(s.league)) { LID.set(s.league, ++synth); LEAGUES[synth] = { name: s.league }; }
  if (!TEAMS[s.aId]) TEAMS[s.aId] = { name: s.a }; if (!TEAMS[s.bId]) TEAMS[s.bId] = { name: s.b };
  const t0 = Date.parse(s.date) / 1000;
  s.games.forEach((x, i) => {
    const aRad = x.aSide === "Radiant", rad = aRad ? s.aId : s.bId, dire = aRad ? s.bId : s.aId;
    SITEG.set(x.id, { aId: s.aId, pDraftA: x.pDraftA, pA: x.pA, gaA: x.ga, winA: x.winA, series: s.id });
    if (have.has(x.id)) return;
    const pr = aRad ? x.playersA : x.playersB, pd = aRad ? x.playersB : x.playersA;
    const pl = [...pr.map((p, j) => `${p.id}:${p.h}:${j}:${p.k}:${p.d}:${p.a}:${p.gpm}:0`), ...pd.map((p, j) => `${p.id}:${p.h}:${128 + j}:${p.k}:${p.d}:${p.a}:${p.gpm}:0`)].join(",");
    const dr = x.order.map(([isP, sd, h]) => `${isP ? "p" : "b"}${(sd === "a") === aRad ? 0 : 1}:${h}`).join(",");
    extraG.push({ id: x.id, t: t0 + i * 3300, dur: x.min * 60, rw: x.winA === aRad ? 1 : 0, r: rad, d: dire, lg: LID.get(s.league), sid: +s.id.slice(1), st: { 3: 1, 5: 2, 2: 3, 1: 0 }[s.bo] ?? 1, dr, pl, ga: (x.ga || []).map((v) => (v == null ? null : aRad ? v : -v)), site: true });
  });
}
const G = [...LOCAL, ...extraG].sort((a, b) => a.t - b.t);
const PATCHES = rj(path.join(D, "patches.json"), { patches: [] }).patches;
const W0 = Date.parse(FROM + "T00:00:00Z") / 1000, W1 = Date.parse("2026-12-15T00:00:00Z") / 1000, FIT0 = W0 - 365 * DAY;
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
const CUT = Date.parse("2026-10-24T09:04:14.000Z") / 1000; // frozen round-1 cut (bs2-d08-market.json meta.cut)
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

// =====================================================================================================
// bs2-d08 additions: consensus model, market rows, subsets, proxy grading
// =====================================================================================================
const OVR = 1.06, FLOOR = 1.55, BE = 1 / FLOOR;
const famv = (f) => [f.elo, f.form, f.tier];
// consensus game model: fitted on older warm games (FIT0..CUT), features = the three reputation families only
const gRowsAll = G.filter((g) => warmG(RA, g)).map((g) => ({ t: g.t, g, y: g.rw }));
const trG = gRowsAll.filter((r) => r.g.fit && r.t < CUT);
const WC = fitLR(trG.map((r) => [1, ...famv(r.g.fam)]), trG.map((r) => r.y));
const consL = (f, int) => (int ? WC[0] : 0) + WC[1] * f.elo + WC[2] * f.form + WC[3] * f.tier;
const consLL = ll(trG.map((r) => lg(consL(r.g.fam, true))), trG.map((r) => r.y));
const ourLL = (() => { const L = trG.map((r) => gameLogit(r.g, RA.out.get(r.g.id), TB)), w = fitLR(L.map((x) => [1, x]), trG.map((r) => r.y)); return ll(L.map((x) => lg(w[0] + w[1] * x)), trG.map((r) => r.y)); })();

// market rows: y = outcome for the row's A side; xo = our feature, xc = consensus feature
const MR = [];
for (const r of gRowsAll) { const g = r.g; if (g.ex) continue;
  MR.push({ m: "game", key: g.sid ? `s${g.sid}` : `g${g.id}`, t: g.t, t1: g.t1, lgid: g.lg, xo: gameLogit(g, RA.out.get(g.id), TB), xc: consL(g.fam, true), y: g.rw,
    stand: [g.ctx[0].stand, g.ctx[1].stand], sideTxt: [`${tname(g.r)} win map ${g.gnum}`, `${tname(g.d)} win map ${g.gnum}`], plus: [false, false] }); }
for (const s of series) {
  const x = RA.ser.get(s.key), g0 = s.games[0]; if (!x || !s.complete || s.draw || g0.ex || ![3, 5].includes(s.bo) || x.nA < WARM || x.nB < WARM) continue;
  const aIsR = g0.r === s.a, c0 = aIsR ? g0.ctx[0] : g0.ctx[1], c1 = aIsR ? g0.ctx[1] : g0.ctx[0], fam = aIsR ? g0.fam : { elo: -g0.fam.elo, form: -g0.fam.form, tier: -g0.fam.tier };
  const Ls = (x.ra - x.rb + terms(c0, c1, s.t, TB)) * (postPatch(s.t) ? TB.ps : 1), pr = seriesProbs(lg(Ls), s.bo, BASE.sweepD), pc = seriesProbs(lg(consL(fam, false)), s.bo, BASE.sweepD);
  const A = tname(s.a), B = tname(s.b), base = { key: s.key, t: s.t, t1: g0.t1, lgid: s.lg, stand: [c0.stand, c1.stand] };
  MR.push({ ...base, m: "series", xo: logit(pr[0]), xc: logit(pc[0]), y: s.score[0] > s.score[1] ? 1 : 0, sideTxt: [`${A} win Bo${s.bo}`, `${B} win Bo${s.bo}`], plus: [false, false] });
  if (s.bo === 3) {
    MR.push({ ...base, m: "handicap", xo: logit(1 - pr[2]), xc: logit(1 - pc[2]), y: s.score[0] >= 1 ? 1 : 0, sideTxt: [`${A} +1.5 maps`, `${B} -1.5 maps`], plus: [true, false] });
    MR.push({ ...base, m: "handicap", xo: logit(1 - pr[1]), xc: logit(1 - pc[1]), y: s.score[1] >= 1 ? 1 : 0, sideTxt: [`${B} +1.5 maps`, `${A} -1.5 maps`], plus: [true, false], standSwap: true });
  }
}
// Platt calibration per market, older only (FIT0..CUT), for our model and the consensus separately
const MK = ["game", "series", "handicap"], CALO = {}, CALC = {};
for (const m of MK) { const tr = MR.filter((r) => r.m === m && r.t >= FIT0 && r.t < CUT);
  CALO[m] = fitLR(tr.map((r) => [1, r.xo]), tr.map((r) => r.y)); CALC[m] = fitLR(tr.map((r) => [1, r.xc]), tr.map((r) => r.y)); }
const inW = (r) => r.t >= W0 && r.t < W1;
const P = MR.filter(inW).map((r) => {
  const po = lg(CALO[r.m][0] + CALO[r.m][1] * r.xo), pcn = lg(CALC[r.m][0] + CALC[r.m][1] * r.xc), sA = po >= 0.5, i = sA ? 0 : 1;
  const q = sA ? po : 1 - po, qc = sA ? pcn : 1 - pcn, hit = sA ? r.y : 1 - r.y;
  const st = r.standSwap ? [r.stand[1], r.stand[0]] : r.stand, ownStand = st[i], oppStand = st[1 - i];
  return { m: r.m, key: r.key, t: r.t, older: r.t < CUT, t1: r.t1, league: lname(r.lgid), q, qc, edge: q - qc, price: 1 / Math.min(0.99, qc * OVR), fair: 1 / q, hit, pick: r.sideTxt[i],
    plus: r.plus[i], dog: qc < 0.5, ownStand, oppStand };
});

// stats
let seed = 20261214; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const wilson = (h, n) => { if (!n) return null; const z = 1.96, p = h / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - w), r3(c + w)]; };
const roiFlat = (S) => S.length ? S.reduce((a, p) => a + (p.hit ? FLOOR - 1 : -1), 0) / S.length : null;        // graded at exactly 1.55
const roiProxy = (S) => S.length ? S.reduce((a, p) => a + (p.hit ? p.price - 1 : -1), 0) / S.length : null;     // graded at proxy book price
function bootCI(S, f, reps = 2000) { if (S.length < 10) return null; const by = new Map(); for (const p of S) { if (!by.has(p.key)) by.set(p.key, []); by.get(p.key).push(p); }
  const K = [...by.values()], v = []; for (let b = 0; b < reps; b++) { const X = []; for (let j = 0; j < K.length; j++) X.push(...K[Math.floor(rnd() * K.length)]); v.push(f(X)); }
  v.sort((a, b) => a - b); return [r3(v[Math.floor(reps * 0.025)]), r3(v[Math.floor(reps * 0.975)])]; }
const summ = (S, ci = true) => { const n = S.length, h = S.reduce((a, p) => a + p.hit, 0);
  return { n, hitRate: n ? r3(h / n) : null, hitCI95: wilson(h, n), meanQ: n ? r3(S.reduce((a, p) => a + p.q, 0) / n) : null, meanConsQ: n ? r3(S.reduce((a, p) => a + p.qc, 0) / n) : null,
    meanProxyPrice: n ? r3(S.reduce((a, p) => a + p.price, 0) / n) : null, roiAt155: r3(roiFlat(S)), roiAt155CI95: ci ? bootCI(S, roiFlat) : undefined, roiProxy: r3(roiProxy(S)), roiProxyCI95: ci ? bootCI(S, roiProxy) : undefined }; };
const OLDP = P.filter((p) => p.older), NEWP = P.filter((p) => !p.older && p.t <= LOCAL_END), FRESH = P.filter((p) => p.t > LOCAL_END), days = (a, b) => (b - a) / DAY;
const both = (pred) => ({ older: summ(OLDP.filter(pred)), newer: summ(NEWP.filter(pred)), fresh: summ(FRESH.filter(pred)) });

// 1. the 0.55-0.645 band (our calibrated p), by market, with and without proxy price >= 1.55
const band = (p) => p.q >= 0.55 && p.q <= 0.645;
const bandStudy = Object.fromEntries([...MK, "all"].map((m) => { const mm = (p) => m === "all" || p.m === m;
  return [m, { band: both((p) => mm(p) && band(p)), bandAndProxyPrice155: both((p) => mm(p) && band(p) && p.price >= FLOOR), above0645: both((p) => mm(p) && p.q > 0.645), above0645AndProxyPrice155: both((p) => mm(p) && p.q > 0.645 && p.price >= FLOOR) }]; }));

// 2. disagreement / underdog spots
const disagree = {
  ourSideIsConsensusDog: both((p) => p.dog),
  ourSideIsConsensusDog_q055: both((p) => p.dog && p.q >= 0.55),
  plus15_all: both((p) => p.m === "handicap" && p.plus),
  plus15_onConsensusSeriesDog_price155: both((p) => p.m === "handicap" && p.plus && p.price >= FLOOR),
  minus15_price155: both((p) => p.m === "handicap" && !p.plus && p.price >= FLOOR),
  byEdge: Object.fromEntries([-0.05, 0, 0.03, 0.05, 0.08, 0.12].map((e) => [`edge>=${e}`, both((p) => p.edge >= e && p.price >= FLOOR)])),
  tier1_edge003_price155: both((p) => p.t1 && p.edge >= 0.03 && p.price >= FLOOR),
  tier2_edge003_price155: both((p) => !p.t1 && p.edge >= 0.03 && p.price >= FLOOR),
  oppHasStandIn_price155: both((p) => p.oppStand > 0 && p.ownStand === 0 && p.price >= FLOOR),
  ownHasStandIn_price155: both((p) => p.ownStand > 0 && p.price >= FLOOR),
};

// 3. favourite-longshot check on the consensus (all rows both sides, binned by consensus p of the side)
const flb = (S) => { const bins = [[0, 0.3], [0.3, 0.4], [0.4, 0.5], [0.5, 0.6], [0.6, 0.7], [0.7, 1.01]], o = {};
  for (const [a, b] of bins) { const X = []; for (const p of S) { for (const [qq, hh] of [[p.qc, p.hit], [1 - p.qc, 1 - p.hit]]) if (qq >= a && qq < b) X.push([qq, hh]); }
    o[`${a}-${b > 1 ? 1 : b}`] = { n: X.length, statedConsensus: X.length ? r3(X.reduce((s, x) => s + x[0], 0) / X.length) : null, real: X.length ? r3(X.reduce((s, x) => s + x[1], 0) / X.length) : null }; }
  return o; };
const longshot = { older: flb(OLDP), newer: flb(NEWP) };

// 4. formula subset search on OLDER only, then newer once. Rule must be bettable: proxy price >= 1.55.
const SGRID = []; for (const m of ["game", "series", "handicap", "any"]) for (const qMin of [0.5, 0.55, 0.6]) for (const qMax of [0.645, 0.7, 1]) for (const eMin of [-1, 0, 0.03, 0.05, 0.08])
  for (const tier of ["all", "t1", "t2"]) for (const side of ["any", "dog", "plus15"]) for (const ovr of [1.04, 1.06, 1.08]) { if (side === "plus15" && m !== "handicap" && m !== "any") continue; SGRID.push({ m, qMin, qMax, eMin, tier, side, ovr }); }
const ruleP = (R) => (p) => (R.m === "any" || p.m === R.m) && p.q >= R.qMin && p.q <= R.qMax && p.edge >= R.eMin && 1 / Math.min(0.99, p.qc * R.ovr) >= FLOOR
  && (R.tier === "all" || (R.tier === "t1" ? p.t1 : !p.t1)) && (R.side === "any" || (R.side === "dog" ? p.dog : p.m === "handicap" && p.plus));
const scored = SGRID.map((R) => { const S = OLDP.filter(ruleP(R)), n = S.length, h = S.reduce((a, p) => a + p.hit, 0); return { R, n, h, lo: n ? wilson(h, n)[0] : 0, roi: roiFlat(S) }; })
  .filter((x) => x.n >= 40).sort((a, b) => b.lo - a.lo || b.n - a.n);
const top = scored.slice(0, 5).map((x) => ({ rule: x.R, older: summ(OLDP.filter(ruleP(x.R))), newer: summ(NEWP.filter(ruleP(x.R))), fresh: summ(FRESH.filter(ruleP(x.R))) }));
const nTried = scored.length;

// 5. sample size needed to prove a real-price edge (normal approx, one bet = +0.55 / -1 at 1.55)
const needN = (p, price) => { const mu = p * (price - 1) - (1 - p), sd = Math.sqrt(p * (1 - p)) * price; return mu > 0 ? Math.ceil((1.96 * sd / mu) ** 2) : null; };
const sizeTable = [0.66, 0.68, 0.70, 0.72].map((p) => ({ trueHit: p, at155: needN(p, 1.55), at165: needN(p, 1.65) }));


// ---------- round 2 (bs2r2-d08): frozen round-1 rules on fresh site games; onePerSeries variant chosen on older; countability at >= 1.55
const onePer = (S) => { const by = new Map(); for (const p of S) { const c = by.get(p.key); if (!c || p.edge > c.edge) by.set(p.key, p); } return [...by.values()]; };
const ser3 = (pred, op) => { const f = (S) => (op ? onePer(S.filter(pred)) : S.filter(pred)); return { older: summ(f(OLDP)), newer: summ(f(NEWP)), fresh: summ(f(FRESH)) }; };
const frozen = top.slice(0, 3).map((t) => ({ rule: t.rule, all: ser3(ruleP(t.rule), false), onePerSeries: ser3(ruleP(t.rule), true) }));
// onePerSeries choice on older only: compare older Wilson lower bound for top rule
const opChoice = frozen.map((f) => ({ rule: f.rule, olderLoAll: f.all.older.hitCI95?.[0], olderLoOne: f.onePerSeries.older.hitCI95?.[0], chooseOnePerSeries: (f.onePerSeries.older.hitCI95?.[0] ?? 0) > (f.all.older.hitCI95?.[0] ?? 0) }));
// countability: high-confidence picks (q >= 0.65, the t70 style) whose proxy price clears 1.55, by market and period
const countable = Object.fromEntries([...MK, "all"].map((m) => { const S = (X) => X.filter((p) => (m === "all" || p.m === m) && p.q >= 0.65);
  const c = (X) => { const a = S(X), b = a.filter((p) => p.price >= FLOOR); return { highQ: a.length, priceGe155: b.length, share: a.length ? r3(b.length / a.length) : null, hitAll: a.length ? r3(a.reduce((s, p) => s + p.hit, 0) / a.length) : null, hitCountable: b.length ? r3(b.reduce((s, p) => s + p.hit, 0) / b.length) : null }; };
  return [m, { older: c(OLDP), newer: c(NEWP), fresh: c(FRESH) }]; }));
const freshMeta = { localEnd: new Date(LOCAL_END * 1000).toISOString(), siteGames: extraG.length, freshPicks: FRESH.length, freshT1: FRESH.filter((p) => p.t1).length, freshT2: FRESH.filter((p) => !p.t1).length, freshLeagues: [...new Set(FRESH.map((p) => p.league))] };
const OUT = {
  r2: { freshMeta, frozen, opChoice, countable },
  meta: { script: "scripts/dota2/bs2r2-d08-fresh.mjs", run: "node scripts/dota2/bs2r2-d08-fresh.mjs", window: `${FROM}..2026-11-29`, cut: new Date(CUT * 1000).toISOString(), olderDays: r3(days(W0, CUT)), newerDays: r3(days(CUT, W1)),
    proxy: `NO REAL PRICES. proxyPrice = 1/(consensus calibrated p of the side * ${OVR}). Consensus = logistic on team Elo(kill margin)+form+tier Elo only, fitted ${new Date(FIT0 * 1000).toISOString().slice(0, 10)}..cut. roiAt155 = grade every pick at exactly 1.55 (owner floor; real price >= 1.55 can only do better).`,
    breakEvenAt155: r4(BE), seed: 20261214, bootstrap: "2000 reps, clustered by series" },
  fit: { consensusCoef: WC.map(r4), olderGameLogLoss: { ourModel: r4(ourLL), consensus: r4(consLL), n: trG.length }, calOur: Object.fromEntries(MK.map((m) => [m, CALO[m].map(r4)])), calConsensus: Object.fromEntries(MK.map((m) => [m, CALC[m].map(r4)])) },
  counts: { older: OLDP.length, newer: NEWP.length },
  bandStudy, disagree, longshot,
  subsetSearch: { rulesWithOlderNge40: nTried, selection: "older Wilson lower bound of hit rate, ties by n; newer touched once", top },
  sizeTable,
  newerRowsTopRule: top[0] ? NEWP.filter(ruleP(top[0].rule)).sort((a, b) => a.t - b.t).map((p) => ({ date: new Date(p.t * 1000).toISOString().slice(0, 16), market: p.m, league: p.league, pick: p.pick, q: r3(p.q), consensusQ: r3(p.qc), proxyPrice: r3(p.price), hit: p.hit })) : [],
};
fs.writeFileSync(path.join(D, "bs2r2-d08-fresh.json"), JSON.stringify(OUT, null, 1));
const sh = (x) => x && `${x.n} hit ${x.hitRate} ${JSON.stringify(x.hitCI95)} roi155 ${x.roiAt155} ${JSON.stringify(x.roiAt155CI95)} proxyROI ${x.roiProxy} q ${x.meanQ} qc ${x.meanConsQ} px ${x.meanProxyPrice}`;
console.log(JSON.stringify({ meta: OUT.meta, fit: OUT.fit, counts: OUT.counts }, null, 1));
for (const [m, v] of Object.entries(bandStudy)) for (const [k, b] of Object.entries(v)) console.log("BAND", m, k, "| OLD", sh(b.older), "| NEW", sh(b.newer));
const flat = (o, pre = "") => Object.entries(o).flatMap(([k, v]) => (v.older ? [[pre + k, v]] : flat(v, pre + k + ".")));
for (const [k, b] of flat(disagree)) console.log("DIS", k, "| OLD", sh(b.older), "| NEW", sh(b.newer));
console.log("FLB", JSON.stringify(longshot));
for (const x of top) console.log("TOP", JSON.stringify(x.rule), "| OLD", sh(x.older), "| NEW", sh(x.newer));
console.log("SIZE", JSON.stringify(sizeTable), "tried", nTried);

console.log("R2", JSON.stringify(OUT.r2, (k, v) => (k.endsWith("CI95") && Array.isArray(v) ? v.join("..") : v)));
