// bs2r2-d10: round-2 decisions tested on fresh Nov 30-Dec 13 games. Choose on OLDER only; fresh = confirmation. Copies bs2-d10-fresh.mjs core.
// Run: node scripts/dota2/bs2r2-d10-decide.mjs -> data/dota2/bs2r2-d10-decide.json (deterministic)
// bs2-d10 FRESH reverse-check: final t70 rules (noFloor.final.rules, new-player -0.4, tier 0.4) on games after local data ends,
// rebuilt from our own published series pages (data/dota2/bs2-d10-site-series.json, fetched by bs2-d10-fetch.mjs).
// Core code copied from scripts/dota2/t70-portfolio.mjs (unchanged except: site games appended, W1 = 2026-12-15, CUT frozen).
// Run: node scripts/dota2/bs2-d10-fresh.mjs   -> data/dota2/bs2-d10-fresh.json. Deterministic (no randomness; bootstrap seed 10).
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
const CUT = Date.parse("2026-11-07T14:24:29.000Z") / 1000; // frozen t70 cut (meta.cut of t70-portfolio.json)
const fitGames = (R) => G.filter((g) => g.fit && g.t < CUT && warmG(R, g));


// =====================================================================================================================
// bs2-d10 part: rows / calibration / picks parametrised by base variant (copied logic from t70-portfolio.mjs)
const FINALRULES = rj(path.join(D, "t70-portfolio.json")).noFloor.final.rules;
const agreeCount = (fam, dir) => ["elo", "form", "tier"].filter((k) => Math.sign(fam[k]) === dir).length;
const sample = (g, flip) => { const [c0, c1] = flip ? [g.ctx[1], g.ctx[0]] : g.ctx; return { teamWindowGames: [c0.nW, c1.nW], minPlayerGames: Math.min(c0.plMin, c1.plMin), h2hGames: g.h2h.n }; };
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
    const Ls = (x.ra - x.rb + terms(c0, c1, s.t, TB)) * (postPatch(s.t) ? TB.ps : 1), pr = seriesProbs(lg(Ls), s.bo, BASE.sweepD);
    const base = { t: s.t, ser: s, fam, label: [tname(s.a), tname(s.b)], s: sample(g0, g0.r !== s.a), g: g0 };
    rows.series.push({ ...base, x: [logit(pr[0])], y: s.score[0] > s.score[1] ? 1 : 0 });
    if (s.bo === 3) {
      const favA = pr[0] >= 0.5, p20 = favA ? pr[1] : pr[2];
      rows.handicap.push({ ...base, favA, x: [logit(p20)], y: (favA ? s.score[0] === 2 && s.score[1] === 0 : s.score[1] === 2 && s.score[0] === 0) ? 1 : 0 });
      rows.maps.push({ ...base, x: [logit(pr[3])], y: s.games.length === 3 ? 1 : 0 });
    }
  }
  return rows;
}
const inWin = (r) => r.t >= W0 && r.t < W1;
function calibrate(rows, fitEnd) { for (const [m, R] of Object.entries(rows)) { const tr = R.filter((r) => r.t >= FIT0 && r.t < fitEnd), w = fitLR(tr.map((r) => [1, ...r.x]), tr.map((r) => r.y));
  for (const r of R) r.pc = lg(w.reduce((a, ww, j) => a + ww * (j ? r.x[j - 1] : 1), 0)); } }
function picksOf(rows, m) {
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

// ---------- cause features (pre-game: roster, tier, patch; in-game diagnostics: draft, throw)
const ANYPATCH = PATCHES.map((p) => Date.parse(p.date) / 1000), recentPatch = (t) => ANYPATCH.some((p) => t >= p && t < p + 14 * DAY);
const ctxOf = (g, team) => (team == null ? null : g.ctx[g.r === team ? 0 : 1]), oppCtx = (g, team) => (team == null ? null : g.ctx[g.r === team ? 1 : 0]);
function causes(p) {
  const g = p.g, c = [];
  const st = g.ctx[0].stand + g.ctx[1].stand, minPl = p.s.minPlayerGames;
  if (st > 0 || minPl < 15) c.push("roster");
  const wd = Math.abs((g.ctx[0].weak ?? 0.5) - (g.ctx[1].weak ?? 0.5)); if (wd >= 0.5) c.push("tier");
  if (recentPatch(p.t)) c.push("patch");
  // draft: site draft layer (W3 as deployed) put the picked team under 50% in the game (game/kills markets: that game; series: any lost game)
  const sideP = (gg, team) => { const x = SITEG.get(gg.id); if (!x || x.pDraftA == null || team == null) return null; return x.aId === team ? x.pDraftA : 1 - x.pDraftA; };
  if (p.m === "game" || p.m === "kills") { const d = sideP(g, p.team); if (d != null && d < 0.5) c.push("draft"); }
  else if (p.ser && p.team != null) { const lost = p.ser.games.filter((gg) => (gg.rw ? gg.r : gg.d) !== p.team); if (lost.some((gg) => { const d = sideP(gg, p.team); return d != null && d < 0.45; })) c.push("draft"); }
  // throw: picked team led by >= 3000 gold at 15 or 30 min in a game it lost (game market: that game; series markets: any lost game)
  const led = (gg, team) => { const s = gg.r === team ? 1 : -1; return (gg.ga || []).slice(0, 2).some((v) => v != null && s * v >= 3000); };
  if (p.team != null) { const gs = p.m === "game" || p.m === "kills" ? [g] : p.ser.games; if (gs.some((gg) => (gg.rw ? gg.r : gg.d) !== p.team && led(gg, p.team))) c.push("throw"); }
  if (!c.length) c.push("variance");
  return c;
}
const ORDER = ["roster", "tier", "patch", "draft", "throw", "variance"];
function causeTable(P) {
  const miss = P.filter((p) => !p.hit), hits = P.filter((p) => p.hit), out = {};
  for (const k of ORDER) { const nm = miss.filter((p) => p.causes.includes(k)).length, nh = hits.filter((p) => p.causes.includes(k)).length;
    out[k] = { missesWithTag: nm, missShare: r3(nm / Math.max(1, miss.length)), hitsWithTag: nh, hitShare: r3(nh / Math.max(1, hits.length)), hitRateWhenTagged: nm + nh ? r3(nh / (nm + nh)) : null, primaryMisses: miss.filter((p) => p.causes[0] === k).length }; }
  return out;
}

// ---------- fixes: pre-game filters only (draft/throw are not knowable before the pick)
const FIXGRID = []; for (const minPl of [0, 5, 10, 15, 25, 40]) for (const noStand of [false, true]) for (const tierGap of [9, 0.7, 0.5, 0.3]) for (const noPatch of [false, true]) FIXGRID.push({ minPl, noStand, tierGap, noPatch });
const passFix = (p, f) => p.s.minPlayerGames >= f.minPl && (!f.noStand || p.g.ctx[0].stand + p.g.ctx[1].stand === 0) && Math.abs((p.g.ctx[0].weak ?? 0.5) - (p.g.ctx[1].weak ?? 0.5)) < f.tierGap && (!f.noPatch || !recentPatch(p.t));
const fixName = (f) => [f.minPl ? `minPlayerGames>=${f.minPl}` : null, f.noStand ? "noStandIn" : null, f.tierGap < 9 ? `weakGap<${f.tierGap}` : null, f.noPatch ? "skipPatch14d" : null].filter(Boolean).join("+") || "none";

// ---------- base variants (Doctor Strange: every grid point scored on OLDER only)
const NPS = [0, -0.2, -0.4, -0.6], TCS = [0, 0.2, 0.4, 0.6, 0.8], REPLAYS = new Map(NPS.map((v) => [v, v ? replay({ ...BASE, newP: v }) : R0]));
const variants = [];
let FINAL = null;
for (const np of NPS) for (const tc of TCS) {
  const TB = { tierC: tc, rm: 0, ps: 1, sp: 0 }, rows = buildRows(REPLAYS.get(np), TB); calibrate(rows, CUT);
  const ALL = Object.fromEntries(MARKETS.map((m) => [m, picksOf(rows, m)])), PUB = publish(ALL, FINALRULES);
  for (const p of PUB) p.causes = causes(p);
  const isFinal = np === -0.4 && tc === 0.4;
  if (isFinal) FINAL = { ALL, PUB };
  for (const f of FIXGRID) { const S = PUB.filter((p) => passFix(p, f)), per = Object.fromEntries(Object.entries(PER).map(([k, fn]) => [k, S.filter(fn)]));
    const o = per.older, oh = o.reduce((a, p) => a + p.hit, 0);
    variants.push({ newP: np, tierC: tc, fix: fixName(f), olderSurplus70: r3(oh - 0.7 * o.length), older: [oh, o.length], newer: [per.newer.reduce((a, p) => a + p.hit, 0), per.newer.length], fresh: [per.fresh.reduce((a, p) => a + p.hit, 0), per.fresh.length], isFinalBase: isFinal }); }
}
variants.sort((a, b) => b.olderSurplus70 - a.olderSurplus70);
const fmt = (v) => ({ ...v, olderHR: r3(v.older[0] / v.older[1]), newerHR: r3(v.newer[0] / v.newer[1]), newerCI: wilson(...v.newer), freshHR: r3(v.fresh[0] / v.fresh[1]), freshCI: wilson(...v.fresh) });
const finalNoFix = variants.find((v) => v.isFinalBase && v.fix === "none");
const finalFixes = variants.filter((v) => v.isFinalBase).slice(0, 4);

// ---------- headline grading of the FINAL rules (np -0.4, tier 0.4)
const P = FINAL.PUB, per = Object.fromEntries(Object.entries(PER).map(([k, fn]) => [k, P.filter(fn)]));
const missRows = (S) => S.filter((p) => !p.hit).sort((a, b) => a.t - b.t).map((p) => ({ date: new Date(p.t * 1000).toISOString().slice(0, 16), market: p.m, league: p.league, pick: p.pick, statedP: r3(p.q), agree: p.agree, causes: p.causes, minPlayerGames: p.s.minPlayerGames, standIns: p.g.ctx[0].stand + p.g.ctx[1].stand, siteGame: !!p.g.site }));

// ---------- W3 draft layer as deployed (site pDraftA) vs pre-draft (site pA) on all fresh games, and on fresh t70 game picks
const freshSiteGames = [...SITEG.entries()].map(([id, x]) => ({ id, ...x, g: G.find((g) => g.id === id) })).filter((x) => x.g && x.g.t > LOCAL_END && !x.g.ex);
const dg = freshSiteGames.filter((x) => x.pDraftA != null && x.pA != null), hrSide = (S, k) => ({ n: S.length, hit: S.filter((x) => (x[k] >= 0.5) === x.winA).length, hitRate: r3(S.filter((x) => (x[k] >= 0.5) === x.winA).length / Math.max(1, S.length)) });
const brier = (S, k) => r4(S.reduce((a, x) => a + (x[k] - (x.winA ? 1 : 0)) ** 2, 0) / Math.max(1, S.length));
const gamePicksFresh = per.fresh.filter((p) => p.m === "game").map((p) => { const x = SITEG.get(p.g.id); return x && x.pDraftA != null ? { ...p, dSide: x.aId === p.team ? x.pDraftA : 1 - x.pDraftA } : null; }).filter(Boolean);
const agreeD = gamePicksFresh.filter((p) => p.dSide >= 0.5), disD = gamePicksFresh.filter((p) => p.dSide < 0.5);

// ---------- site ledger (lines.json history: lines saved before start, all markets) and results.json (series), Nov 30 .. Dec 14
const LN = rj(path.join(D, "bs2-d10-site-lines.json"), { history: [] }), RES = rj(path.join(D, "bs2-d10-site-results.json"), []);
const freshD = (d) => Date.parse(d) / 1000 > LOCAL_END;
const ledger = {}; const add = (k, p, won) => { const o = (ledger[k] ||= { n: 0, hit: 0, nRule: 0, hitRule: 0 }); o.n++; o.hit += won ? 1 : 0; const th = { ml: 0.56, game: 0.65, hcap: 0.61, total: 0.67, teamKills: 0.68 }[k]; if (th != null && p >= th) { o.nRule++; o.hitRule += won ? 1 : 0; } };
for (const L of LN.history.filter((x) => freshD(x.date) && !EXCL.test(x.tournament || ""))) {
  for (const [k, v] of Object.entries(L.picks || {})) if (v.result && v.result.won != null) add(k, v.p, v.result.won);
  for (const gm of Object.values(L.games || {})) { if (gm.result && gm.result.won != null) add("game", gm.p, gm.result.won);
    for (const [k, v] of Object.entries(gm.markets || {})) if (v.result && v.result.won != null) add(k.startsWith("kills") ? "teamKills" : k, v.p, v.result.won); }
}
for (const o of Object.values(ledger)) { o.hitRate = r3(o.hit / Math.max(1, o.n)); o.ci95 = wilson(o.hit, o.n); o.hitRateAtRuleP = o.nRule ? r3(o.hitRule / o.nRule) : null; }
const resF = RES.filter((r) => freshD(r.date) && r.graded && !EXCL.test(r.league));


// =====================================================================================================================
// ROUND 2
const SEED = 10; let _s = SEED; const rnd = () => { _s |= 0; _s = (_s + 0x6D2B79F5) | 0; let t = Math.imul(_s ^ (_s >>> 15), 1 | _s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const serKey = (p) => (p.ser ? p.ser.key : p.g.ser ? p.g.ser.key : `g${p.g.id}`);
const clusterCI = (S, B = 2000) => { _s = SEED; const by = new Map(); for (const p of S) { const k = serKey(p); const o = by.get(k) || { h: 0, n: 0 }; o.h += p.hit; o.n++; by.set(k, o); }
  const C = [...by.values()]; if (C.length < 2) return null; const rs = []; for (let b = 0; b < B; b++) { let h = 0, n = 0; for (let i = 0; i < C.length; i++) { const c = C[Math.floor(rnd() * C.length)]; h += c.h; n += c.n; } rs.push(h / n); }
  rs.sort((a, b) => a - b); return [r3(rs[Math.floor(0.025 * B)]), r3(rs[Math.floor(0.975 * B)])]; };
const onePer = (P) => { const b = new Map(); for (const p of P) { const k = serKey(p), c = b.get(k); if (!c || p.q > c.q) b.set(k, p); } return [...b.values()]; };
const sm = (S) => { const n = S.length, h = S.reduce((a, p) => a + p.hit, 0); return { hits: h, picks: n, hitRate: n ? r3(h / n) : null, wilson95: wilson(h, n), cluster95: clusterCI(S), meanStatedP: n ? r3(S.reduce((a, p) => a + p.q, 0) / n) : null, surplus70: r3(h - 0.7 * n) }; };

// ---- decisions 1+2: killsCounted x onePerSeries (FINAL base and rules)
const D12 = [];
for (const kills of [true, false]) for (const one of [false, true]) {
  const out = { killsCounted: kills, onePerSeries: one };
  for (const [k, fn] of Object.entries({ older: PER.older, newer: PER.newer, fresh: PER.fresh })) { let S = FINAL.PUB.filter(fn).filter((p) => kills || p.m !== "kills"); if (one) S = onePer(S); out[k] = sm(S); }
  D12.push(out);
}
const killsCand = Object.fromEntries(Object.entries({ older: PER.older, newer: PER.newer, fresh: PER.fresh }).map(([k, fn]) => { const S = FINAL.ALL.kills.filter(fn), pub = FINAL.PUB.filter((p) => p.m === "kills").filter(fn);
  const gw = pub.filter((p) => SITEG.has(p.g.id) || true).map((p) => { const won = (p.g.rw ? p.g.r : p.g.d) === p.team; return (p.over ? 1 : 0) === (won ? 1 : 0); });
  return [k, { candidates: S.length, stated: r3(S.reduce((a, p) => a + p.q, 0) / S.length), real: r3(S.reduce((a, p) => a + p.hit, 0) / S.length), publishedSameDirectionAsGameWinner: r3(gw.filter(Boolean).length / Math.max(1, gw.length)) }]; }));

// ---- decision 3: W3 post-draft vs pre-draft (W3 rebuilt exactly as model.mjs lines 353-385), shadow = games after W3 asOf
const DFM = rj(path.join(D, "draft-formula.json"), {}), DF0 = DFM.formula || {}, FW = DF0.stage2_recommended, CC = DF0.recommendedModelFinalFit.comfortCoefs, PREW = DFM.chosen.preDraft.weights;
const HT = new Map((DFM.metaSection?.heroTiers?.heroes || []).map((h) => [h.id, h])), heff = (h) => HT.get(h)?.winEffectLogit || 0;
const W3ASOF = Date.parse((DFM.metaSection?.asOf || "2026-11-29") + "T23:59:59Z") / 1000;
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
      w3rows.push({ t: g.t, y: g.rw, pre: lg(preLogit(o.L, cf.poolD)), w3: lg(w3Logit(o.L, cf, dHero)), oldD, oldPre, t1: g.t1 }); }
    if (exDraft(g.lg)) continue;
    const pb = lg(o.L);
    for (const s of [0, 1]) { const ys = s ? 1 - g.rw : g.rw, ps = s ? 1 - pb : pb, team = s ? g.d : g.r;
      for (const l of g.lines[s]) { let m = PH.get(l.acc); if (!m) PH.set(l.acc, (m = new Map())); let x = m.get(l.hero); if (!x) m.set(l.hero, (x = { n: 0, r: 0, t: g.t })); const k = f(x, g.t); x.n = x.n * k + 1; x.r = x.r * k + ys - ps; x.t = g.t;
        let tm = TH.get(team); if (!tm) TH.set(team, (tm = new Map())); let y = tm.get(l.hero); if (!y) tm.set(l.hero, (y = { n: 0, t: g.t })); y.n = y.n * f(y, g.t) + 1; y.t = g.t; } } } }
const scoreP = (S, k) => { const T = S.filter((r) => r[k] != null), n = T.length; if (!n) return null; let b = 0, l = 0, h = 0; for (const r of T) { const p = clp(r[k]); b += (p - r.y) ** 2; l -= r.y ? Math.log(p) : Math.log(1 - p); h += (p >= 0.5) === !!r.y ? 1 : 0; } return { n, brier: r4(b / n), logloss: r4(l / n), hit: r3(h / n) }; };
const pairDiff = (S, a, c) => { const T = S.filter((r) => r[a] != null && r[c] != null); _s = SEED; const d = T.map((r) => (r[a] - r.y) ** 2 - (r[c] - r.y) ** 2), m = d.reduce((x, y) => x + y, 0) / d.length, bs = [];
  for (let b = 0; b < 2000; b++) { let s = 0; for (let i = 0; i < d.length; i++) s += d[Math.floor(rnd() * d.length)]; bs.push(s / d.length); } bs.sort((x, y) => x - y); return { n: d.length, dBrier: r4(m), ci95: [r4(bs[50]), r4(bs[1949])] }; };
const W3P = { older: (r) => r.t < CUT, newer: (r) => r.t >= CUT && r.t <= LOCAL_END, shadowFresh: (r) => r.t > W3ASOF && r.t > LOCAL_END };
const D3 = Object.fromEntries(Object.entries(W3P).map(([k, fn]) => { const S = w3rows.filter(fn); return [k, { preDraft: scoreP(S, "pre"), w3: scoreP(S, "w3"), w3MinusPre: pairDiff(S, "w3", "pre"), siteOldLayer: scoreP(S, "oldD"), sitePre: scoreP(S, "oldPre"), siteOldMinusSitePre: pairDiff(S, "oldD", "oldPre"), w3MinusSiteOld: pairDiff(S, "w3", "oldD") }]; }));

// ---- decisions 4+7: series dependence. Exact map-sequence likelihood. p0 = lg(a + b*Ls + z), z ~ N(0, sd) (series shock), optional Markov +-d (prob).
const NODES = 41, zN = Array.from({ length: NODES }, (_, i) => -4 + (8 * i) / (NODES - 1)), wN = (() => { const w = zN.map((z) => Math.exp(-z * z / 2)), s = w.reduce((a, b) => a + b, 0); return w.map((x) => x / s); })();
const RAF = REPLAYS.get(-0.4), TBF = { tierC: 0.4, rm: 0, ps: 1, sp: 0 }, SR = [];
for (const s of series) { const x = RAF.ser.get(s.key), g0 = s.games[0]; if (!x || !s.complete || s.draw || g0.ex || ![3, 5].includes(s.bo) || x.nA < WARM || x.nB < WARM || s.t < FIT0 || s.t >= W1) continue;
  const c0 = g0.r === s.a ? g0.ctx[0] : g0.ctx[1], c1 = g0.r === s.a ? g0.ctx[1] : g0.ctx[0];
  SR.push({ t: s.t, bo: s.bo, t1: g0.t1, Ls: x.ra - x.rb + terms(c0, c1, s.t, TBF), seq: s.games.map((g) => ((g.rw ? g.r : g.d) === s.a ? 1 : 0)) }); }
const seqLik = (r, a, b, sd, d) => { let L = 0; for (let i = 0; i < NODES; i++) { const p0 = lg(a + b * r.Ls + sd * zN[i]); let pr = 1, last = 0; for (const y of r.seq) { const q = cl(p0 + d * last); pr *= y ? q : 1 - q; last = y ? 1 : -1; } L += wN[i] * pr; if (sd === 0) { L = pr; break; } } return L; };
const nll = (S, a, b, sd, d) => -S.reduce((t, r) => t + Math.log(Math.max(1e-12, seqLik(r, a, b, sd, d))), 0) / S.length;
const AG = [-0.1, -0.05, 0, 0.05, 0.1, 0.15], BG = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
const fitAB = (S, sd, d) => { let best = null; for (const a of AG) for (const b of BG) { const v = nll(S, a, b, sd, d); if (!best || v < best.nll) best = { a, b, nll: v }; } return best; };
const winP = (r, a, b, sd, d) => { // P(A wins series) by enumerating sequences
  const need = r.bo === 5 ? 3 : 2; let tot = 0; const go = (wa, wb, seq) => { if (wa === need) { tot += seqLik({ ...r, seq }, a, b, sd, d); return; } if (wb === need) return; go(wa + 1, wb, [...seq, 1]); go(wa, wb + 1, [...seq, 0]); }; go(0, 0, []); return tot; };
const oldS = SR.filter((r) => r.t < CUT), freshS = SR.filter((r) => r.t > LOCAL_END), newS = SR.filter((r) => r.t >= CUT && r.t <= LOCAL_END);
const MODELS = []; for (const sd of [0, 0.4, 0.6, 0.8, 1.0, 1.2]) for (const d of [0, 0.07]) MODELS.push({ sd, d });
const evalM = (S, m) => { const n = S.length, nl = nll(S, m.a, m.b, m.sd, m.d); let wl = 0; for (const r of S) { const p = clp(winP(r, m.a, m.b, m.sd, m.d)), y = r.seq.filter((v) => v).length > r.seq.length / 2 ? 1 : 0; wl -= y ? Math.log(p) : Math.log(1 - p); } return { n, seqNLL: r4(nl), winnerLL: r4(wl / n) }; };
const D4 = MODELS.map((m) => { const f = fitAB(oldS, m.sd, m.d), mm = { ...m, a: f.a, b: f.b }; return { model: `sd${m.sd}${m.d ? "+markov0.07" : ""}`, a: f.a, b: f.b, olderNLL: r4(f.nll), newer: evalM(newS, mm), fresh: evalM(freshS, mm), freshT1: evalM(freshS.filter((r) => r.t1), mm) }; }).sort((x, y) => x.olderNLL - y.olderNLL);
// decision 7: tier-1-specific sd chosen on older tier-1 series only vs pooled choice, judged on fresh tier-1
const oldT1 = oldS.filter((r) => r.t1), D7 = [0, 0.4, 0.6, 0.8, 1.0, 1.2].map((sd) => { const f = fitAB(oldT1, sd, 0); return { sd, a: f.a, b: f.b, olderT1NLL: r4(f.nll), olderT1n: oldT1.length, freshT1: evalM(freshS.filter((r) => r.t1), { sd, d: 0, a: f.a, b: f.b }) }; }).sort((x, y) => x.olderT1NLL - y.olderT1NLL);

const OUT2 = { meta: { script: "scripts/dota2/bs2r2-d10-decide.mjs", run: "node scripts/dota2/bs2r2-d10-decide.mjs", seed: SEED, rule: "choose on older (FIT0/W0..2026-11-07 cut) only; newer = cut..2026-11-29; fresh = site-rebuilt games 2026-11-30..12-13",
  w3note: "site series pages' pDraftA is the OLD draft layer (model.mjs line 295: pd = lg(base + dw * DR.logitOf)), not W3. W3 rebuilt here as model.mjs 353-385 with bOld = base replay without terms (all games from FIT0 recorded)." },
  d12_killsAndOnePerSeries: D12, killsCandidates: killsCand, d3_w3: D3, d4_seriesModels: D4, d7_tier1Sigma: D7 };
fs.writeFileSync(path.join(D, "bs2r2-d10-decide.json"), JSON.stringify(OUT2, null, 1));
console.log(JSON.stringify(OUT2, null, 1));
