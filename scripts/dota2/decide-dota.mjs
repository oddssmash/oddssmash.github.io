// decide-dota: DOTA 2 DOCTOR STRANGE DECIDER (final verdict on the open round-2 formula decisions).
// One criterion per decision, declared in CRIT below BEFORE scoring. Choose on OLDER only (< 2026-10-24T08:05:28Z, the d01/d03 split),
// confirm on NEWER (cut..2026-11-29 local end) and FRESH (site games 2026-11-30..12-13, rebuilt as bs2-d10-fresh.mjs).
// Core pipeline copied from scripts/dota2/bs2r2-d10-decide.mjs lines 1-254 (t70 final rules, np -0.4, tier 0.4) with: calibrators
// refitted at the 10-24 cut, a post-patch K boost and form-decay switch in the replay/families, window-parametrised picks.
// Run: node scripts/dota2/decide-dota.mjs -> data/dota2/decide-dota.json (deterministic, seeded bootstraps). No network; prices never used.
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
      if (g.fit || P.all) out.set(g.id, { L: base, nR: R.n, nD: Dd.n });
      const K = P.K * (P.kB && MAJOR.some((m) => g.t >= m && g.t < m + (P.kD || 28) * DAY) ? P.kB : 1), KB = P.kb, err = y - p;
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
  const EB = new Map(), FC = new Map(), TD = new Map(), FH = { 14: new Map(), 30: new Map() };
  const eb = (id) => EB.get(id) ?? 0, td = (id) => TD.get(id) ?? 0;
  const fc = (id) => FC.get(id) || { w: 0, n: 0 };
  for (const g of G) {
    const fR = fc(g.r), fD = fc(g.d), [cR, cD] = g.ctx;
    g.formAlt = {}; for (const hl of [14, 30]) { const M = FH[hl], f = (id) => { const x = M.get(id); if (!x) return { w: 0, n: 0 }; const k = Math.pow(0.5, (g.t - x.t) / (hl * DAY)); return { w: x.w * k, n: x.n * k }; }, a = f(g.r), b = f(g.d); g.formAlt[hl] = logit((a.w + 2.5) / (a.n + 5)) - logit((b.w + 2.5) / (b.n + 5)); }
    g.fam = {
      elo: eb(g.r) - eb(g.d),                                                       // B: team Elo with kill margin
      form: logit((fR.w + 2.5) / (fR.n + 5)) - logit((fD.w + 2.5) / (fD.n + 5)),    // C: decayed recent form (~10 games)
      tier: td(g.r) - td(g.d) - 0.8 * ((cR.weak ?? 0.5) - (cD.weak ?? 0.5)),       // D: tier-aware Elo + weak-league penalty
    };
    if (g.ex) continue;
    const y = g.rw, pB = lg(g.fam.elo), mov = g.kills ? 0.5 + Math.min(1, Math.abs(g.kills[0] - g.kills[1]) / 20) : 1;
    EB.set(g.r, eb(g.r) + 0.12 * mov * (y - pB)); EB.set(g.d, eb(g.d) - 0.12 * mov * (y - pB));
    for (const [id, f, won] of [[g.r, fR, y], [g.d, fD, 1 - y]]) FC.set(id, { w: f.w * 0.9 + won, n: f.n * 0.9 + 1 });
    for (const hl of [14, 30]) { const M = FH[hl]; for (const [id, won] of [[g.r, y], [g.d, 1 - y]]) { const x = M.get(id), k = x ? Math.pow(0.5, (g.t - x.t) / (hl * DAY)) : 0; M.set(id, { w: (x ? x.w * k : 0) + won, n: (x ? x.n * k : 0) + 1, t: g.t }); } }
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
const CUT = Date.parse("2026-10-24T08:05:28.000Z") / 1000; // DECIDER split (bs2r2-d01/d03 meta.cut), used everywhere below
const CUT_T70 = Date.parse("2026-11-07T14:24:29.000Z") / 1000; // t70 rules/threshold cut (rules were chosen before this)
const fitGames = (R) => G.filter((g) => g.fit && g.t < CUT && warmG(R, g));


// =====================================================================================================================
// bs2-d10 part: rows / calibration / picks parametrised by base variant (copied logic from t70-portfolio.mjs)
const FINALRULES = rj(path.join(D, "t70-portfolio.json")).noFloor.final.rules;
const agreeCount = (fam, dir) => ["elo", "form", "tier"].filter((k) => Math.sign(fam[k]) === dir).length;
const sample = (g, flip) => { const [c0, c1] = flip ? [g.ctx[1], g.ctx[0]] : g.ctx; return { teamWindowGames: [c0.nW, c1.nW], minPlayerGames: Math.min(c0.plMin, c1.plMin), h2hGames: g.h2h.n }; };
// series model (decider): shock sd (pooled or by tier) integrated over a normal grid, optional Markov +-d; PT = per-tier Platt (handicap, maps)
const NODES = 21, zN = Array.from({ length: NODES }, (_, i) => -4 + (8 * i) / (NODES - 1)), wN = (() => { const w = zN.map((z) => Math.exp(-z * z / 2)), t = w.reduce((a, b) => a + b, 0); return w.map((x) => x / t); })();
const SHIPPED_SM = { name: "markov0.07", d: 0.07, sd: 0 };
const sprobs = (Ls, bo, t1, sm) => { const sd = sm.tier ? (t1 ? sm.sdT1 : sm.sdN) : sm.sd; if (!sd) return seriesProbs(lg(Ls), bo, sm.d);
  const acc = [0, 0, 0, 0]; for (let i = 0; i < NODES; i++) { const pr = seriesProbs(lg(Ls + sd * zN[i]), bo, sm.d); for (let j = 0; j < 4; j++) acc[j] += wN[i] * pr[j]; } return acc; };
let SM = SHIPPED_SM, PT = false; const SPROB = (Ls, bo, t1) => sprobs(Ls, bo, t1, SM);
function buildRows(RA, TB) {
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
    const Ls = (x.ra - x.rb + terms(c0, c1, s.t, TB)) * (postPatch(s.t) ? TB.ps : 1), pr = SPROB(Ls, s.bo, g0.t1);
    const base = { t: s.t, ser: s, fam, label: [tname(s.a), tname(s.b)], s: sample(g0, g0.r !== s.a), g: g0 };
    rows.series.push({ ...base, x: [logit(clp(pr[0]))], y: s.score[0] > s.score[1] ? 1 : 0 });
    if (s.bo === 3) {
      const favA = pr[0] >= 0.5, p20 = favA ? pr[1] : pr[2];
      rows.handicap.push({ ...base, favA, x: PT ? [logit(clp(p20)), g0.t1 ? 1 : 0, g0.t1 ? logit(clp(p20)) : 0] : [logit(clp(p20))], y: (favA ? s.score[0] === 2 && s.score[1] === 0 : s.score[1] === 2 && s.score[0] === 0) ? 1 : 0 });
      rows.maps.push({ ...base, x: PT ? [logit(clp(pr[3])), g0.t1 ? 1 : 0, g0.t1 ? logit(clp(pr[3])) : 0] : [logit(clp(pr[3]))], y: s.games.length === 3 ? 1 : 0 });
    }
  }
  return rows;
}
const inWin = (r) => r.t >= W0 && r.t < W1;
function calibrate(rows, fitEnd, fitStart = FIT0) { for (const [m, R] of Object.entries(rows)) { const tr = R.filter((r) => r.t >= fitStart && r.t < fitEnd), w = fitLR(tr.map((r) => [1, ...r.x]), tr.map((r) => r.y));
  for (const r of R) r.pc = lg(w.reduce((a, ww, j) => a + ww * (j ? r.x[j - 1] : 1), 0)); } }
function picksOf(rows, m, inWin = (r) => r.t >= W0 && r.t < W1) {
  const out = [];
  if (m === "kills") { const by = new Map(); for (const r of rows.kills) { if (!inWin(r)) continue; const q = Math.max(r.pc, 1 - r.pc), c = by.get(r.g.id); if (!c || q > c.q) by.set(r.g.id, { r, q }); }
    for (const { r, q } of by.values()) { const over = r.pc >= 0.5, dir = (r.s ? -1 : 1) * (over ? 1 : -1);
      out.push({ m, t: r.t, q, hit: (over ? r.y : 1 - r.y), agree: agreeCount(r.g.fam, dir), pick: `${r.team} ${over ? "over" : "under"} ${r.line} kills`, s: sample(r.g, false), league: lname(r.g.lg), g: r.g, team: r.s ? r.g.d : r.g.r, over }); }
    return out; }
  for (const r of rows[m]) { if (!inWin(r)) continue; const q = Math.max(r.pc, 1 - r.pc), sideA = r.pc >= 0.5, hit = sideA ? r.y : 1 - r.y;
    let dir, pick, team = null;
    if (m === "game") { dir = sideA ? 1 : -1; team = sideA ? r.g.r : r.g.d; pick = `${r.label[sideA ? 0 : 1]} to win map ${r.g.gnum}`; }
    else if (m === "series") { dir = sideA ? 1 : -1; team = sideA ? r.ser.a : r.ser.b; pick = `${r.label[sideA ? 0 : 1]} to win Bo${r.ser.bo}`; }
    else if (m === "handicap") { const favDir = r.favA ? 1 : -1; dir = sideA ? favDir : -favDir; team = sideA ? (r.favA ? r.ser.a : r.ser.b) : (r.favA ? r.ser.b : r.ser.a); pick = sideA ? `${r.label[r.favA ? 0 : 1]} -1.5 maps` : `${r.label[r.favA ? 1 : 0]} +1.5 maps`; }
    else { dir = 0; pick = sideA ? "over 2.5 maps" : "under 2.5 maps"; r._agree = sideA ? 3 - Math.min(3, ["elo", "form", "tier"].filter((k) => Math.abs(r.fam[k]) > 0.5).length) : ["elo", "form", "tier"].filter((k) => Math.abs(r.fam[k]) > 0.5).length; }
    out.push({ m, t: r.t, q, hit, agree: m === "maps" ? r._agree : agreeCount(r.fam, dir), pick: m === "game" ? pick : `${r.label[0]} vs ${r.label[1]}: ${pick}`, s: r.s, league: lname(r.g.lg), g: r.g, ser: r.ser, team });
  }
  return out;
}
const MARKETS = ["series", "game", "handicap", "maps", "kills"];
const keep = (p, r) => p.q >= r.minCalibratedP && p.agree >= r.minFamiliesAgreeing;
const publish = (ALL, rules) => rules.flatMap((r) => ALL[r.market].filter((p) => keep(p, r)));
const wilson = (h, n) => { if (!n) return null; const z = 1.96, p = h / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - w), r3(c + w)]; };
const summ = (P) => { const n = P.length, h = P.reduce((a, p) => a + p.hit, 0); return { picks: n, hits: h, hitRate: n ? r3(h / n) : null, ci95: wilson(h, n), meanStatedP: n ? r3(P.reduce((a, p) => a + p.q, 0) / n) : null,
  byMarket: Object.fromEntries(MARKETS.map((m) => { const S = P.filter((p) => p.m === m), hh = S.reduce((a, p) => a + p.hit, 0); return [m, `${hh}/${S.length}`]; })) }; };
const PER = { older: (p) => p.t >= W0 && p.t < CUT, newer: (p) => p.t >= CUT && p.t <= LOCAL_END, last2wLocal: (p) => p.t > LOCAL_END - 14 * DAY && p.t <= LOCAL_END, fresh: (p) => p.t > LOCAL_END && p.t < W1 };

// =====================================================================================================================
// DECIDER
const SEED = 20261214; let _s = SEED; const setSeed = (x) => { _s = x; };
const rnd = () => { _s |= 0; _s = (_s + 0x6D2B79F5) | 0; let t = Math.imul(_s ^ (_s >>> 15), 1 | _s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const serKey = (p) => (p.ser ? p.ser.key : p.g.ser ? p.g.ser.key : `g${p.g.id}`);
const groupBy = (items, kf) => { const M = new Map(); for (const x of items) { const k = kf(x); let a = M.get(k); if (!a) M.set(k, (a = [])); a.push(x); } return [...M.values()]; };
function boot(items, stat, kf = serKey, B = 2000) { const C = groupBy(items, kf); if (C.length < 2) return null; setSeed(SEED); const v = [];
  for (let b = 0; b < B; b++) { const S = []; for (let i = 0; i < C.length; i++) { const c = C[Math.floor(rnd() * C.length)]; for (const x of c) S.push(x); } v.push(stat(S)); }
  v.sort((a, b) => a - b); return [r4(v[Math.floor(0.025 * B)]), r4(v[Math.floor(0.975 * B)])]; }
const mean = (S, f) => (S.length ? S.reduce((a, x) => a + f(x), 0) / S.length : null);
const iso = (t) => new Date(t * 1000).toISOString();
const PERIOD = { older: (t) => t >= W0 && t < CUT, newer: (t) => t >= CUT && t <= LOCAL_END, newerClean: (t) => t >= CUT_T70 && t <= LOCAL_END, fresh: (t) => t > LOCAL_END && t < W1, newerPlusFresh: (t) => t >= CUT && t < W1, oos: (t) => t >= CUT_T70 && t < W1 };
const CRIT = {
  killsCounted: "Count team-kills picks unless, on OLDER published kills picks (nested fit: calibrators fitted before 2026-09-14, scored 09-14..10-24), real minus stated hit rate has a series-cluster 95% CI entirely below 0 (demonstrably overconfident). Dropping a market only because its hit rate is lower than the rest would be trimming.",
  onePerSeries: "Count every published pick (estimand = chance a published pick wins); cap to one per series only if, on OLDER (nested fit), the capped record's |real - stated| is smaller than the uncapped record's with a paired series-cluster 95% CI entirely below 0. Correlation is handled by series-cluster intervals, not by dropping picks.",
  statedChance: "Lowest OLDER Brier of the stated chance on published picks (nested: calibrators and the trim/recalibration fitted before 2026-09-14, scored 09-14..10-24). Options: none, trim k above 75% (shipped), per-market Platt on published picks.",
  w3: "Paired game-level Brier W3 post-draft minus pre-draft on OLDER warm games (09-14..10-24), series-cluster 95% CI entirely below 0 => W3 is the published post-draft chance.",
  seriesModel: "Lowest OLDER mean per-series log loss summed over series, handicap and maps markets (Platt fitted 2025-09-14..2026-09-14, scored 09-14..10-24); variants = Markov +-d x shock sd (pooled or tier-1/other) x Platt pooled or per tier.",
  replay: "Lowest OLDER mean game log loss of the walk-forward replay (all warm non-amateur games 2025-09-14..2026-10-24, covering patches 7.40 and 7.41); variants Elo fade H 730/1460 x K x1.5 for 28 days after a major patch.",
  formWindow: "Lowest OLDER log loss of the form family alone (logistic fitted 2025-09-14..2026-09-14, scored 09-14..10-24); variants per-game decay 0.9 (shipped), 14-day and 30-day half-life.",
  fallback: "Any OLDER winner whose NEWER+FRESH metric is worse than the shipped default with a series-cluster 95% CI entirely on the worse side falls back to the shipped default.",
};
for (const g of G) g.form0 = g.fam.form;
const TBF = { tierC: 0.4, rm: 0, ps: 1, sp: 0 };
const REPL = new Map(); const getReplay = (H, kB) => { const k = `${H}|${kB}`; if (!REPL.has(k)) REPL.set(k, replay({ ...BASE, H, newP: -0.4, kB: kB > 1 ? kB : 0, kD: 28 })); return REPL.get(k); };
function pipeline(c) { for (const g of G) g.fam.form = c.formHL ? g.formAlt[c.formHL] : g.form0; SM = c.sm; PT = c.plattTier;
  const rows = buildRows(c.R, TBF); calibrate(rows, c.fitEnd); const ALL = Object.fromEntries(MARKETS.map((m) => [m, picksOf(rows, m, c.win)]));
  for (const g of G) g.fam.form = g.form0; SM = SHIPPED_SM; PT = false; return { rows, ALL, PUB: publish(ALL, FINALRULES) }; }
const winOlderNested = (r) => r.t >= FIT0 + 60 * DAY && r.t < CUT, winMain = (r) => r.t >= FIT0 + 60 * DAY && r.t < W1;
const OUT = { meta: { script: "scripts/dota2/decide-dota.mjs", run: "node scripts/dota2/decide-dota.mjs", seed: SEED, bootstrap: "series-cluster resample, B=2000, fixed seed per interval",
  split: { older: `${FROM}..${iso(CUT)}`, newer: `${iso(CUT)}..${iso(LOCAL_END)}`, newerClean: `${iso(CUT_T70)}..${iso(LOCAL_END)} (after the t70 rule cut)`, fresh: `${iso(LOCAL_END)}..2026-12-14 (site games)` },
  caveats: ["t70 rule thresholds, new-player -0.4 and tier 0.4 were chosen on games before 2026-11-07, so NEWER 10-24..11-07 is in-sample for those; FRESH and newerClean are fully out-of-sample.", "W3 comfort coefficients and hero effects are the 2026-11-29 final fit, so W3 on OLDER/NEWER has look-ahead; FRESH is the only clean W3 test.", "Prices are never inputs."] }, criteria: CRIT };

// ---------- shipped config and nested older fit
const SHIP = { R: getReplay(730, 1), sm: SHIPPED_SM, plattTier: false, formHL: null };
const NEST = pipeline({ ...SHIP, fitEnd: W0, win: winOlderNested });
// stated-chance options (fitted on picks before fitEnd)
const L75 = logit(0.75), trimF = (q, k) => (q > 0.75 ? lg(L75 + k * (logit(Math.min(0.995, q)) - L75)) : q);
function statedOptions(P, fitEnd) { const cand = MARKETS.flatMap((m) => P.ALL[m]).filter((p) => p.t < fitEnd), pubFit = P.PUB.filter((p) => p.t < fitEnd);
  const hi = cand.filter((p) => p.q > 0.75), br = (k) => mean(hi, (p) => (trimF(p.q, k) - p.hit) ** 2); let k = 1; for (let v = 0; v <= 1.0001; v += 0.05) if (br(v) < br(k) - 1e-6) k = +v.toFixed(2);
  const pm = {}; for (const m of MARKETS) { const S = pubFit.filter((p) => p.m === m); pm[m] = S.length >= 30 ? fitLR(S.map((p) => [1, logit(clp(p.q))]), S.map((p) => p.hit)) : null; }
  return { none: { f: (p) => p.q }, trimK: { k, nFit: hi.length, f: (p) => trimF(p.q, k) }, perMarketPlatt: { coef: Object.fromEntries(Object.entries(pm).map(([m, w]) => [m, w ? w.map(r4) : "identity (<30 picks)"])), f: (p) => (pm[p.m] ? lg(pm[p.m][0] + pm[p.m][1] * logit(clp(p.q))) : p.q) } }; }
const brierOf = (S, f) => r4(mean(S, (p) => (f(p) - p.hit) ** 2));
{ const opt = statedOptions(NEST, W0), ev = NEST.PUB.filter((p) => PERIOD.older(p.t));
  OUT.statedChance = { olderNested: { n: ev.length, brier: Object.fromEntries(Object.entries(opt).map(([k, o]) => [k, brierOf(ev, o.f)])), trimK: opt.trimK.k, perMarketCoef: opt.perMarketPlatt.coef } };
  const ranked = Object.entries(OUT.statedChance.olderNested.brier).sort((a, b) => a[1] - b[1]); OUT.statedChance.olderWinner = ranked[0][0]; OUT.statedChance.olderRanking = ranked.map(([k]) => k); }

// ---------- main (fit at CUT) shipped pipeline: used for all newer/fresh confirmations
const MAIN = pipeline({ ...SHIP, fitEnd: CUT, win: winMain });
const OPTM = statedOptions(MAIN, CUT);
{ const w = OUT.statedChance.olderWinner, S = MAIN.PUB.filter((p) => PERIOD.newerPlusFresh(p.t)), fw = OPTM[w].f, fs0 = OPTM.trimK.f;
  OUT.statedChance.confirm = { n: S.length, trimKrefit: OPTM.trimK.k, brier: Object.fromEntries(Object.entries(OPTM).map(([k, o]) => [k, brierOf(S, o.f)])), fresh: Object.fromEntries(Object.entries(OPTM).map(([k, o]) => [k, brierOf(S.filter((p) => PERIOD.fresh(p.t)), o.f)])),
    winnerMinusShipped: { d: r4(mean(S, (p) => (fw(p) - p.hit) ** 2 - (fs0(p) - p.hit) ** 2)), ci95: boot(S, (X) => mean(X, (p) => (fw(p) - p.hit) ** 2 - (fs0(p) - p.hit) ** 2)) } };
  const ci = OUT.statedChance.confirm.winnerMinusShipped.ci95; OUT.statedChance.final = ci && ci[0] > 0 ? "trimK" : w; OUT.statedChance.fellBack = OUT.statedChance.final !== w; }
const STATED_NEST = statedOptions(NEST, W0)[OUT.statedChance.final].f;

// ---------- decision: killsCounted
const gapStat = (st) => (X) => mean(X, (p) => p.hit - st(p));
{ const K = NEST.PUB.filter((p) => p.m === "kills" && PERIOD.older(p.t)), Km = MAIN.PUB.filter((p) => p.m === "kills"), stM = OPTM[OUT.statedChance.final].f;
  const blk = (S, st) => ({ picks: S.length, hitRate: r3(mean(S, (p) => p.hit)), stated: r3(mean(S, st)), realMinusStated: r4(mean(S, (p) => p.hit - st(p))), ci95: boot(S, gapStat(st)), hitCi95: boot(S, (X) => mean(X, (p) => p.hit)) });
  const older = blk(K, STATED_NEST), win = !(older.ci95 && older.ci95[1] < 0);
  const nf = blk(Km.filter((p) => PERIOD.newerPlusFresh(p.t)), stM), cand = (fn) => { const S = MAIN.ALL.kills.filter((p) => fn(p.t)); return { candidates: S.length, stated: r3(mean(S, (p) => p.q)), real: r3(mean(S, (p) => p.hit)) }; };
  OUT.killsCounted = { olderNested: older, olderWinner: win, newer: blk(Km.filter((p) => PERIOD.newer(p.t)), stM), fresh: blk(Km.filter((p) => PERIOD.fresh(p.t)), stM), newerPlusFresh: nf,
    candidatesCalibration: { olderNested: (() => { const S = NEST.ALL.kills.filter((p) => PERIOD.older(p.t)); return { candidates: S.length, stated: r3(mean(S, (p) => p.q)), real: r3(mean(S, (p) => p.hit)) }; })(), newer: cand(PERIOD.newer), fresh: cand(PERIOD.fresh) },
    fallbackTest: "shipped default is true; winner true => no fallback needed" };
  OUT.killsCounted.final = win ? true : (nf.ci95 && nf.ci95[1] < 0 ? false : true);
  OUT.killsCounted.d04Resolution = "bs2-d04 round 1 chose rules on older WITH kills (its nested selection admitted a kills rule: windows.2026-09-14.older.killsHitRate 0.732). bs2r2-d04 switchRankByOlder ranks by the OLDER cluster 2.5% bound of the overall hit rate: kills=false 0.717 vs kills=true 0.711. That rule rewards removing the lower-hit market (trimming) and the 0.006 gap is far inside noise; it is not a calibration test. Both statements are true under their own rules; neither is this decider's criterion."; }

// ---------- decision: onePerSeries
const onePerKeep = (P) => { const b = new Map(); for (const p of P) { const k = serKey(p), c = b.get(k); if (!c || p.q > c.q) b.set(k, p); } const keep = new Set(b.values()); return P.map((p) => ({ ...p, kept: keep.has(p) })); };
{ const killsOK = (p) => OUT.killsCounted.final || p.m !== "kills", stM = OPTM[OUT.statedChance.final].f;
  const O = onePerKeep(NEST.PUB.filter((p) => PERIOD.older(p.t) && killsOK(p)));
  const dStat = (st) => (X) => { const C = X.filter((p) => p.kept); return Math.abs(mean(C, (p) => p.hit - st(p))) - Math.abs(mean(X, (p) => p.hit - st(p))); };
  const blk = (S, st) => { const C = S.filter((p) => p.kept); return { all: { picks: S.length, hitRate: r3(mean(S, (p) => p.hit)), stated: r3(mean(S, st)), hitCi95: boot(S, (X) => mean(X, (p) => p.hit)) }, capped: { picks: C.length, hitRate: r3(mean(C, (p) => p.hit)), stated: r3(mean(C, st)), hitCi95: boot(C, (X) => mean(X, (p) => p.hit)) }, absGapCappedMinusAll: r4(dStat(st)(S)), ci95: boot(S, dStat(st)) }; };
  const older = blk(O, STATED_NEST), capWins = !!(older.ci95 && older.ci95[1] < 0);
  const per = (fn) => blk(onePerKeep(MAIN.PUB.filter((p) => fn(p.t) && killsOK(p))), stM);
  OUT.onePerSeries = { olderNested: older, olderWinner: capWins, newer: per(PERIOD.newer), fresh: per(PERIOD.fresh), newerPlusFresh: per(PERIOD.newerPlusFresh) };
  const nf = OUT.onePerSeries.newerPlusFresh.ci95; // winner (no cap) worse than shipped (cap) beyond noise <=> capped gap smaller with CI < 0
  OUT.onePerSeries.final = capWins ? true : (nf && nf[1] < 0 ? true : false); OUT.onePerSeries.fellBack = !capWins && OUT.onePerSeries.final; }

// ---------- decision: W3 post-draft vs pre-draft (W3 rebuilt as bs2r2-d10-decide lines 353-382)
const DFM = rj(path.join(D, "draft-formula.json"), {}), DF0 = DFM.formula || {}, FW = DF0.stage2_recommended, CC = DF0.recommendedModelFinalFit.comfortCoefs, PREW = DFM.chosen.preDraft.weights;
const HT = new Map((DFM.metaSection?.heroTiers?.heroes || []).map((h) => [h.id, h])), heff = (h) => HT.get(h)?.winEffectLogit || 0;
const w3Logit = (b, cf, dHero) => FW.intercept + FW.base * b + FW.poolD * cf.poolD + FW["D:W3_comfortFeats"] * (Object.entries(CC).reduce((t, [k, c]) => t + c * (cf[k] || 0), 0) + dHero);
const preLogit = (b, poolD) => PREW.intercept + PREW.base * b + PREW.poolD * poolD;
const exDraft = (id) => /streamer|party to play|ticu/i.test(lname(id)) || /[\u3040-\u30ff\u3400-\u9fff]/.test(lname(id));
const RALL = replay({ ...BASE, all: true }), w3rows = [];
{ const TAUc = 180 * DAY, PH = new Map(), TH = new Map(), f = (x, t) => Math.exp(-(t - x.t) / TAUc);
  const feats = (L, team, t) => { let fam = 0, res = 0, off = 0, pool = 0, thf = 0;
    for (const l of L) { const m = PH.get(l.acc), x = m?.get(l.hero), n = x ? x.n * f(x, t) : 0, r = x ? x.r * f(x, t) : 0;
      fam += Math.log1p(n); res += r / (n + 5); off += n < 1 ? 1 : 0;
      if (m) { let c = 0; for (const y of m.values()) if (y.n * f(y, t) >= 2) c++; pool += c / 5; }
      const tx = TH.get(team)?.get(l.hero); thf += tx ? Math.log1p(tx.n * f(tx, t)) : 0; }
    return { fam, res, off, pool, thf }; };
  for (const g of G) { const o = RALL.out.get(g.id);
    if (g.lines[0].length !== 5 || g.lines[1].length !== 5 || !o) continue;
    const F = [feats(g.lines[0], g.r, g.t), feats(g.lines[1], g.d, g.t)], cf = { famD: F[0].fam - F[1].fam, resD: F[0].res - F[1].res, offD: F[0].off - F[1].off, poolD: F[0].pool - F[1].pool, thfD: F[0].thf - F[1].thf };
    const dHero = g.lines[0].reduce((t, l) => t + heff(l.hero), 0) - g.lines[1].reduce((t, l) => t + heff(l.hero), 0);
    if (!g.ex && o.nR >= WARM && o.nD >= WARM && g.t >= W0) { const sg = SITEG.get(g.id), oldD = sg && sg.pDraftA != null ? (sg.aId === g.r ? sg.pDraftA : 1 - sg.pDraftA) : null, oldPre = sg && sg.pA != null ? (sg.aId === g.r ? sg.pA : 1 - sg.pA) : null;
      w3rows.push({ t: g.t, g, y: g.rw, pre: lg(preLogit(o.L, cf.poolD)), w3: lg(w3Logit(o.L, cf, dHero)), oldD, oldPre }); }
    if (exDraft(g.lg)) continue;
    const pb = lg(o.L);
    for (const s of [0, 1]) { const ys = s ? 1 - g.rw : g.rw, ps = s ? 1 - pb : pb, team = s ? g.d : g.r;
      for (const l of g.lines[s]) { let m = PH.get(l.acc); if (!m) PH.set(l.acc, (m = new Map())); let x = m.get(l.hero); if (!x) m.set(l.hero, (x = { n: 0, r: 0, t: g.t })); const k = f(x, g.t); x.n = x.n * k + 1; x.r = x.r * k + ys - ps; x.t = g.t;
        let tm = TH.get(team); if (!tm) TH.set(team, (tm = new Map())); let y = tm.get(l.hero); if (!y) tm.set(l.hero, (y = { n: 0, t: g.t })); y.n = y.n * f(y, g.t) + 1; y.t = g.t; } } } }
{ const pd = (S, a, c) => { const T = S.filter((r) => r[a] != null && r[c] != null), st = (X) => mean(X, (r) => (r[a] - r.y) ** 2 - (r[c] - r.y) ** 2); return { n: T.length, dBrier: r4(st(T)), ci95: boot(T, st) }; };
  const sc = (S, k) => { const T = S.filter((r) => r[k] != null); return { n: T.length, brier: r4(mean(T, (r) => (r[k] - r.y) ** 2)), hit: r3(mean(T, (r) => ((r[k] >= 0.5) === !!r.y ? 1 : 0))) }; };
  const blk = (fn) => { const S = w3rows.filter((r) => fn(r.t)); return { pre: sc(S, "pre"), w3: sc(S, "w3"), w3MinusPre: pd(S, "w3", "pre"), siteOldLayer: sc(S, "oldD"), w3MinusSiteOld: pd(S, "w3", "oldD"), siteOldMinusSitePre: pd(S, "oldD", "oldPre") }; };
  const older = blk(PERIOD.older), win = !!(older.w3MinusPre.ci95 && older.w3MinusPre.ci95[1] < 0), nf = blk(PERIOD.newerPlusFresh);
  OUT.w3 = { older, olderWinner: win ? "W3" : "preDraft", newer: blk(PERIOD.newer), fresh: blk(PERIOD.fresh), newerPlusFresh: nf };
  OUT.w3.final = win && !(nf.w3MinusPre.ci95 && nf.w3MinusPre.ci95[0] > 0) ? "W3" : "preDraft"; OUT.w3.fellBack = win && OUT.w3.final !== "W3";
  const d02 = rj(path.join(D, "bs2r2-d02-fresh.json"), {}); OUT.w3.importedWalkForwardFresh = { source: "data/dota2/bs2r2-d02-fresh.json ours_vsPreDraft.W3_strength (W3 refitted walk-forward)", dLogloss: d02.ours_vsPreDraft?.W3_strength?.dLogloss, dLogloss95: d02.ours_vsPreDraft?.W3_strength?.dLogloss95, dBrier: d02.ours_vsPreDraft?.W3_strength?.dBrier }; }

// ---------- decision: series model (Markov / shock / tier shock / per-tier Platt)
const RSER = getReplay(730, 1), SR = [];
for (const s of series) { const x = RSER.ser.get(s.key), g0 = s.games[0]; if (!x || !s.complete || s.draw || g0.ex || ![3, 5].includes(s.bo) || x.nA < WARM || x.nB < WARM || s.t < FIT0 || s.t >= W1) continue;
  const c0 = g0.r === s.a ? g0.ctx[0] : g0.ctx[1], c1 = g0.r === s.a ? g0.ctx[1] : g0.ctx[0];
  SR.push({ t: s.t, key: s.key, bo: s.bo, t1: g0.t1 ? 1 : 0, Ls: x.ra - x.rb + terms(c0, c1, s.t, TBF), aWin: s.score[0] > s.score[1] ? 1 : 0, sweepA: s.score[0] === 2 && s.score[1] === 0 ? 1 : 0, sweepB: s.score[1] === 2 && s.score[0] === 0 ? 1 : 0, three: s.games.length === 3 ? 1 : 0 }); }
const SMV = []; for (const d of [0, 0.07]) { for (const sd of [0, 0.4, 0.6, 0.8, 1.0]) SMV.push({ name: `d${d}_sd${sd}`, d, sd }); for (const sdT1 of [0, 0.4]) for (const sdN of [0.8, 1.0]) SMV.push({ name: `d${d}_tierSd${sdT1}/${sdN}`, d, tier: true, sdT1, sdN }); }
function seriesScore(sm, pt, fitEnd, evalFn) {
  const R = SR.map((r) => { const pr = sprobs(r.Ls, r.bo, r.t1, sm), favA = pr[0] >= 0.5, p20 = favA ? pr[1] : pr[2];
    return { ...r, xs: [logit(clp(pr[0]))], xh: r.bo === 3 ? (pt ? [logit(clp(p20)), r.t1, r.t1 * logit(clp(p20))] : [logit(clp(p20))]) : null, xm: r.bo === 3 ? (pt ? [logit(clp(pr[3])), r.t1, r.t1 * logit(clp(pr[3]))] : [logit(clp(pr[3]))]) : null, yh: favA ? r.sweepA : r.sweepB, sweepModel: pr[1] + pr[2] }; });
  const tr = R.filter((r) => r.t < fitEnd), b3 = tr.filter((r) => r.xh);
  const ws = fitLR(tr.map((r) => [1, ...r.xs]), tr.map((r) => r.aWin)), wh = fitLR(b3.map((r) => [1, ...r.xh]), b3.map((r) => r.yh)), wm = fitLR(b3.map((r) => [1, ...r.xm]), b3.map((r) => r.three));
  const P = (w, x) => clp(lg(w.reduce((a, ww, j) => a + ww * (j ? x[j - 1] : 1), 0))), L1 = (p, y) => -(y ? Math.log(p) : Math.log(1 - p));
  for (const r of R) r.nll = L1(P(ws, r.xs), r.aWin) + (r.xh ? L1(P(wh, r.xh), r.yh) + L1(P(wm, r.xm), r.three) : 0);
  return R.filter((r) => evalFn(r.t)); }
{ const res = []; const shipOld = seriesScore(SHIPPED_SM, false, W0, PERIOD.older);
  for (const sm of SMV) for (const pt of [false, true]) { const E = seriesScore(sm, pt, W0, PERIOD.older); res.push({ name: `${sm.name}${pt ? "+tierPlatt" : ""}`, sm, pt, olderNLL: r4(mean(E, (r) => r.nll)), raw: mean(E, (r) => r.nll), n: E.length }); }
  res.sort((a, b) => a.raw - b.raw); const W = res[0];
  const conf = (sm, pt, fn) => { const A = seriesScore(sm, pt, CUT, fn), B = seriesScore(SHIPPED_SM, false, CUT, fn), mb = new Map(B.map((r) => [r.key, r.nll])), rows = A.map((r) => ({ key: r.key, d: r.nll - mb.get(r.key) }));
    return { n: rows.length, nll: r4(mean(A, (r) => r.nll)), shippedNLL: r4(mean(B, (r) => r.nll)), dVsShipped: r4(mean(rows, (r) => r.d)), ci95: boot(rows, (X) => mean(X, (r) => r.d), (r) => r.key) }; };
  const sweep = (sm, pt) => { const E = seriesScore(sm, pt, CUT, PERIOD.older).filter((r) => r.bo === 3), T = (t1) => { const S = E.filter((r) => r.t1 === t1); return { n: S.length, observed: r3(mean(S, (r) => r.sweepA + r.sweepB)), model: r3(mean(S, (r) => r.sweepModel)) }; }; return { t1: T(1), other: T(0) }; };
  OUT.seriesModel = { olderRanking: res.slice(0, 6).map(({ name, olderNLL, raw, n }) => ({ name, olderNLL, olderNLL6: +raw.toFixed(6), n })), bestPerTierPlatt: (() => { const x = res.find((r) => r.pt); return { name: x.name, olderNLL6: +x.raw.toFixed(6) }; })(), shippedOlderNLL6: +res.find((r) => r.name === "d0.07_sd0").raw.toFixed(6), shippedOlderNLL: r4(mean(shipOld, (r) => r.nll)), shippedRank: res.findIndex((r) => r.name === "d0.07_sd0") + 1, olderWinner: W.name,
    tier1SigmaBest: (() => { const t = res.find((r) => r.sm.tier && r.sm.sdT1 > 0); const z = res.find((r) => r.sm.tier && r.sm.sdT1 === 0); return { bestWithT1Sigma: t && { name: t.name, olderNLL: t.olderNLL }, bestWithT1SigmaZero: z && { name: z.name, olderNLL: z.olderNLL } }; })(),
    newer: conf(W.sm, W.pt, PERIOD.newer), fresh: conf(W.sm, W.pt, PERIOD.fresh), newerPlusFresh: conf(W.sm, W.pt, PERIOD.newerPlusFresh), olderSweepRates: { shipped: sweep(SHIPPED_SM, false), winner: sweep(W.sm, W.pt) } };
  const ci = OUT.seriesModel.newerPlusFresh.ci95, back = !!(ci && ci[0] > 0); OUT.seriesModel.fellBack = back; OUT.seriesModel.final = back ? "d0.07_sd0" : W.name; OUT.seriesModel._final = back ? { sm: SHIPPED_SM, pt: false } : { sm: W.sm, pt: W.pt }; }

// ---------- decision: replay (Elo fade H, post-patch K boost)
{ const V = [[730, 1], [1460, 1], [730, 1.5], [1460, 1.5]], warmRows = (R, fn) => G.filter((g) => !g.ex && g.t >= FIT0 && fn(g.t)).map((g) => { const o = warmG(R, g); return o ? { t: g.t, g, key: g.ser ? g.ser.key : `g${g.id}`, p: clp(lg(gameLogit(g, o, TBF))), y: g.rw } : null; }).filter(Boolean);
  const LL = (r) => -(r.y ? Math.log(r.p) : Math.log(1 - r.p)), olderFn = (t) => t < CUT, res = V.map(([H, kB]) => { const S = warmRows(getReplay(H, kB), olderFn); return { name: `H${H}_K${kB}`, H, kB, n: S.length, olderLL: r4(mean(S, LL)), olderLL6: +mean(S, LL).toFixed(6) }; }).sort((a, b) => a.olderLL6 - b.olderLL6);
  const W = res[0], conf = (fn) => { const A = warmRows(getReplay(W.H, W.kB), fn), B = new Map(warmRows(getReplay(730, 1), fn).map((r) => [r.g.id, r])), rows = A.filter((r) => B.has(r.g.id)).map((r) => ({ key: r.key, d: LL(r) - LL(B.get(r.g.id)) }));
    return { n: rows.length, dLLvsShipped: r4(mean(rows, (r) => r.d)), ci95: boot(rows, (X) => mean(X, (r) => r.d), (r) => r.key) }; };
  OUT.replay = { olderRanking: res, olderWinner: W.name, newer: conf(PERIOD.newer), fresh: conf(PERIOD.fresh), newerPlusFresh: conf(PERIOD.newerPlusFresh) };
  const ci = OUT.replay.newerPlusFresh.ci95, back = !!(ci && ci[0] > 0); OUT.replay.fellBack = back; OUT.replay.final = back ? "H730_K1" : W.name; OUT.replay._final = back ? { H: 730, kB: 1 } : { H: W.H, kB: W.kB }; }

// ---------- decision: form-family window
{ const R = getReplay(730, 1), rowsF = (k, fn) => G.filter((g) => !g.ex && g.t >= FIT0 && fn(g.t) && warmG(R, g)).map((g) => ({ t: g.t, key: g.ser ? g.ser.key : `g${g.id}`, id: g.id, x: k ? g.formAlt[k] : g.form0, y: g.rw }));
  const score = (k, fitEnd, fn) => { const tr = rowsF(k, (t) => t < fitEnd), w = fitLR(tr.map((r) => [1, r.x]), tr.map((r) => r.y)); return rowsF(k, fn).map((r) => { const p = clp(lg(w[0] + w[1] * r.x)); return { ...r, ll: -(r.y ? Math.log(p) : Math.log(1 - p)) }; }); };
  const res = [[null, "decay0.9perGame"], [14, "hl14d"], [30, "hl30d"]].map(([k, name]) => { const E = score(k, W0, PERIOD.older); return { name, k, n: E.length, olderLL: r4(mean(E, (r) => r.ll)), raw: mean(E, (r) => r.ll) }; }).sort((a, b) => a.raw - b.raw);
  const W = res[0], conf = (fn) => { const A = score(W.k, CUT, fn), B = new Map(score(null, CUT, fn).map((r) => [r.id, r.ll])), rows = A.map((r) => ({ key: r.key, d: r.ll - B.get(r.id) })); return { n: rows.length, dLLvsShipped: r4(mean(rows, (r) => r.d)), ci95: boot(rows, (X) => mean(X, (r) => r.d), (r) => r.key) }; };
  OUT.formWindow = { olderRanking: res.map(({ name, n, olderLL }) => ({ name, n, olderLL })), olderWinner: W.name, newerPlusFresh: conf(PERIOD.newerPlusFresh), fresh: conf(PERIOD.fresh) };
  const ci = OUT.formWindow.newerPlusFresh.ci95, back = !!(ci && ci[0] > 0); OUT.formWindow.fellBack = back; OUT.formWindow.final = back ? "decay0.9perGame" : W.name; OUT.formWindow._k = back ? null : W.k; }

// ---------- display windows (totals, duration, kill margin): imported from bs2-d06-regime.json (older/newer) and bs2r2-d06-fresh.json (fresh); same criterion = lowest OLDER MAE
{ const r1 = rj(path.join(D, "bs2-d06-regime.json"), {}), r2 = rj(path.join(D, "bs2r2-d06-fresh.json"), {}), BW = r1.windows?.byWindow || {}, names = Object.keys(BW);
  const pickMin = (k) => names.filter((n) => BW[n].older?.[k] != null).sort((a, b) => BW[a].older[k] - BW[b].older[k]).map((n) => ({ window: n, older: BW[n].older[k], newer: BW[n].newer?.[k] }));
  OUT.displayWindows = { source: "imported: data/dota2/bs2-d06-regime.json windows.byWindow (split 2026-10-23, d06's own) + data/dota2/bs2r2-d06-fresh.json windows", criterion: "lowest OLDER MAE per stat",
    totalKills: pickMin("totKillsMAE").slice(0, 4), duration: pickMin("durationMAE").slice(0, 4), killMargin: pickMin("killMarginMAE").slice(0, 4), formLogloss: pickMin("formLogloss").slice(0, 4),
    freshChecks: { last10DurationVsD90: r2.windows?.fresh_d12_25?.last10?.dDurAE_vsD90, hl60TotalVsD90: r2.windows?.fresh_d12_25?.hl60?.dTotAE_vsD90, hl60DurationVsD90: r2.windows?.fresh_d12_25?.hl60?.dDurAE_vsD90 } }; }

// ---------- FINAL config record
const FCFG = { R: getReplay(OUT.replay._final.H, OUT.replay._final.kB), sm: OUT.seriesModel._final.sm, plattTier: OUT.seriesModel._final.pt, formHL: OUT.formWindow._k };
const FIN = pipeline({ ...FCFG, fitEnd: CUT, win: winMain }), OPTF = statedOptions(FIN, CUT), STF = OPTF[OUT.statedChance.final].f;
const counted = (P) => { let S = P.filter((p) => OUT.killsCounted.final || p.m !== "kills"); if (OUT.onePerSeries.final) S = onePerKeep(S).filter((p) => p.kept); return S; };
const rec = (S) => ({ picks: S.length, hits: S.reduce((a, p) => a + p.hit, 0), hitRate: r3(mean(S, (p) => p.hit)), ci95: boot(S, (X) => mean(X, (p) => p.hit)), meanStated: r3(mean(S, STF)), series: new Set(S.map(serKey)).size });
const BANDS = [[0.5, 0.6], [0.6, 0.65], [0.65, 0.7], [0.7, 0.75], [0.75, 0.8], [0.8, 1.01]];
const band = (S) => Object.fromEntries(BANDS.map(([lo, hi]) => { const B = S.filter((p) => STF(p) >= lo && STF(p) < hi); return [`${Math.round(lo * 100)}-${Math.min(100, Math.round(hi * 100))}`, { n: B.length, stated: r3(mean(B, STF)), real: r3(mean(B, (p) => p.hit)), ci95: B.length >= 10 ? boot(B, (X) => mean(X, (p) => p.hit)) : null }]; }));
const share = (S) => Object.fromEntries(MARKETS.map((m) => { const B = S.filter((p) => p.m === m); return [m, { n: B.length, share: r3(B.length / Math.max(1, S.length)), hitRate: B.length ? r3(mean(B, (p) => p.hit)) : null, stated: B.length ? r3(mean(B, STF)) : null }]; }));
{ const C = counted(FIN.PUB), per = (fn) => C.filter((p) => fn(p.t)), shipC = (() => { const S = onePerKeep(MAIN.PUB).filter((p) => p.kept); return S; })();
  OUT.finalRecord = { older: rec(per(PERIOD.older)), newer: rec(per(PERIOD.newer)), newerClean: rec(per(PERIOD.newerClean)), fresh: rec(per(PERIOD.fresh)), newerPlusFresh: rec(per(PERIOD.newerPlusFresh)), oosAfterT70Cut: rec(per(PERIOD.oos)),
    statedVsRealByBand: { newerPlusFresh: band(per(PERIOD.newerPlusFresh)), fresh: band(per(PERIOD.fresh)) }, marketShare: { newerPlusFresh: share(per(PERIOD.newerPlusFresh)), fresh: share(per(PERIOD.fresh)) },
    shippedConfigForComparison: { note: "kills counted, one per series, markov0.07, trim k (refit at 10-24)", newer: (() => { const S = shipC.filter((p) => PERIOD.newer(p.t)); return { picks: S.length, hitRate: r3(mean(S, (p) => p.hit)), ci95: boot(S, (X) => mean(X, (p) => p.hit)) }; })(), fresh: (() => { const S = shipC.filter((p) => PERIOD.fresh(p.t)); return { picks: S.length, hitRate: r3(mean(S, (p) => p.hit)), ci95: boot(S, (X) => mean(X, (p) => p.hit)) }; })() } };
  const H = OUT.finalRecord.oosAfterT70Cut; OUT.headline = { recommendation: `Out-of-sample hit rate ${Math.round(H.hitRate * 1000) / 10}% (95% range ${Math.round(H.ci95[0] * 1000) / 10}-${Math.round(H.ci95[1] * 1000) / 10}%, ${H.picks} picks in ${H.series} series, ${iso(CUT_T70).slice(0, 10)} to 2026-12-13). Range resamples whole series.`, basis: "finalRecord.oosAfterT70Cut: every pick after the last date any rule/threshold/calibrator saw (newerClean + fresh)", value: H }; }

OUT.finalConfig = {
  pickConfig: { killsCounted: OUT.killsCounted.final, onePerSeries: OUT.onePerSeries.final, note: "Counted-portfolio switches for Dota 2 published picks, settled by scripts/dota2/decide-dota.mjs (data/dota2/decide-dota.json)." },
  rules: FINALRULES, calibratorFitEnd: iso(CUT).slice(0, 10), statedChance: OUT.statedChance.final === "trimK" ? { method: "trimK", k: OPTF.trimK.k } : OUT.statedChance.final === "none" ? { method: "none (calibrated chance as stated)" } : { method: "perMarketPlatt", coef: OPTF.perMarketPlatt.coef },
  seriesModel: OUT.seriesModel.final, perTierPlatt: !!OUT.seriesModel._final.pt, replay: { K: BASE.K, H: OUT.replay._final.H, kb: BASE.kb, newPlayerPrior: -0.4, tierC: 0.4, postPatchKBoost: OUT.replay._final.kB > 1 ? { mult: OUT.replay._final.kB, days: 28 } : null },
  formFamily: OUT.formWindow.final, postDraftPublishedChance: OUT.w3.final, tier2Disagreement: "shadow only (not shipped)", tier1Sigma: "not shipped unless the series-model winner is tier-specific with sdT1>0",
  displayWindows: { totalKills: OUT.displayWindows.totalKills[0]?.window, duration: OUT.displayWindows.duration[0]?.window, killMargin: OUT.displayWindows.killMargin[0]?.window, never: "last10" } };
for (const k of ["seriesModel", "replay"]) delete OUT[k]._final; delete OUT.formWindow._k;
fs.writeFileSync(path.join(D, "decide-dota.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ finalConfig: OUT.finalConfig, headline: OUT.headline }, null, 1));
