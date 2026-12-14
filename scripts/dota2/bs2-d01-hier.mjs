// BS2-D01: hierarchical Bayesian player/team rating (Gaussian EKF with partial pooling across league tiers and leagues)
// compared with the live model (exact replica of rc-d4-replay BASE) on game and series winners.
// Read-only research. Reads data/dota2/*.json and an optional published history file (argv[2]). Writes data/dota2/bs2-d01-hier.json.
// Rule: every variant scored on OLDER window games, chosen on older only, then confirmed on NEWER. Prices never used.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000), r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);

const G = rj(path.join(D, "matches.json")).matches.slice().sort((a, b) => a.t - b.t || a.id - b.id);
const LEAGUES = rj(path.join(D, "leagues.json"), {}), TEAMS = rj(path.join(D, "teams.json"), {});
const PATCHES = rj(path.join(D, "patches.json"), { patches: [] }).patches;
const W0 = Date.parse("2026-09-14T00:00:00Z") / 1000, W1 = Date.parse("2026-11-30T00:00:00Z") / 1000;
const lname = (id) => LEAGUES[id]?.name || `league ${id}`;
const EXCL = /Streamers|Party To Play|互联网联赛|肛宝|护鼠宝|刀塔校运会|Ticu/i;
const T1RE = /(BLAST SLAM|^SLAM [IVX]+$|PGL Wallachia|DreamLeague Season|ESL One|The International 20|Esports World Cup 20|Riyadh|FISSURE Universe|FISSURE PLAYGROUND|FISSURE Special|PARI UNIVERSE by FISSURE|BetBoom Dacha|Clavision)/i;
const isT1 = (id) => { const n = lname(id); return T1RE.test(n) && !/qualif/i.test(n) && !/China Closed|Qualifier/i.test(n); };
const excluded = (id) => EXCL.test(lname(id));

// ---------- parse (same as rc-d4)
for (const g of G) {
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero }); }
  g.acc = [g.lines[0].map((l) => l.acc), g.lines[1].map((l) => l.acc)];
  g.inW = g.t >= W0 && g.t < W1 && !excluded(g.lg); g.t1 = isT1(g.lg); g.ex = excluded(g.lg);
}
const BO = { 0: 1, 1: 3, 2: 5, 3: 2 }, SER = new Map();
for (const g of G) { const k = g.sid ? `s${g.sid}` : `g${g.id}`; if (!SER.has(k)) SER.set(k, { key: k, games: [], bo: BO[g.st] ?? 1, lg: g.lg }); SER.get(k).games.push(g); }
const series = [...SER.values()].map((s) => {
  s.games.sort((a, b) => a.t - b.t); const A = s.games[0].r, B = s.games[0].d; s.a = A; s.b = B; s.t = s.games[0].t;
  if (s.games.some((g) => ![g.r, g.d].includes(A) || ![g.r, g.d].includes(B))) return null;
  const wa = s.games.filter((g) => (g.rw ? g.r : g.d) === A).length; s.score = [wa, s.games.length - wa];
  const need = s.bo === 2 ? 2 : Math.ceil(s.bo / 2); s.complete = s.bo === 2 ? s.games.length === 2 : Math.max(wa, s.games.length - wa) >= need;
  s.draw = s.bo === 2 && wa === 1 && s.games.length === 2; s.games.forEach((g) => (g.ser = s)); return s;
}).filter(Boolean).sort((a, b) => a.t - b.t);
// side logit (global running Radiant rate, as live)
{ let side = { n: 40, w: 20.8 }; for (const g of G) { g.sideL = logit(side.w / side.n); side.n++; side.w += g.rw; } }

function seriesP(p, bo, d = 0.07) { const need = bo === 2 ? 2 : Math.ceil(bo / 2); let win = 0, draw = 0;
  const go = (a, b, last, pr) => { if (bo === 2 && a + b === 2) { if (a === 2) win += pr; else if (a === 1) draw += pr; return; } if (bo !== 2 && (a === need || b === need)) { if (a === need) win += pr; return; }
    const q = Math.min(0.99, Math.max(0.01, p + (last === 1 ? d : last === -1 ? -d : 0))); go(a + 1, b, 1, pr * q); go(a, b + 1, -1, pr * (1 - q)); };
  go(0, 0, 0, 1); return win + draw / 2; }

// ---------- LIVE replica (rc-d4 BASE: K=0.1 H=730 w=1 r0=0 kb=2)
function live() {
  const P = { K: 0.1, H: 730, r0: 0, kb: 2 };
  const TR = new Map(), PRt = new Map(), out = new Map(), ser = new Map();
  const decay = (x, t) => { const f = Math.exp(-(t - x.last) / (P.H * DAY)); x.r = P.r0 + (x.r - P.r0) * f; x.last = t; };
  const team = (id, t) => { let x = TR.get(id); if (!x) TR.set(id, (x = { r: 0, n: 0, last: t, lineup: null })); decay(x, t); return x; };
  const player = (acc, t) => { let x = PRt.get(acc); if (!x) PRt.set(acc, (x = { r: 0, n: 0, last: t })); decay(x, t); return x; };
  const strength = (T, accs, t) => (!accs || accs.length !== 5 ? T.r : accs.reduce((a, acc) => a + player(acc, t).r, 0) / 5);
  for (const s of series) {
    if (s.games[0].inW && s.complete) { const A = team(s.a, s.t), B = team(s.b, s.t); ser.set(s.key, { ra: strength(A, A.lineup, s.t), rb: strength(B, B.lineup, s.t) }); }
    for (const g of s.games) {
      const R = team(g.r, g.t), Dd = team(g.d, g.t), [aR, aD] = g.acc;
      const sR = strength(R, aR.length === 5 ? aR : R.lineup, g.t), sD = strength(Dd, aD.length === 5 ? aD : Dd.lineup, g.t);
      const p = lg(sR - sD + g.sideL), y = g.rw;
      if (g.inW) out.set(g.id, { p, nR: R.n, nD: Dd.n });
      const K = P.K, err = y - p;
      R.r += K * (1 + P.kb / (1 + R.n / 10)) * err; Dd.r -= K * (1 + P.kb / (1 + Dd.n / 10)) * err; R.n++; Dd.n++;
      for (const [accs, sg] of [[aR, 1], [aD, -1]]) for (const acc of accs) { const x = player(acc, g.t); x.r += sg * K * (1 + P.kb / (1 + x.n / 10)) * err; x.n++; }
      if (aR.length === 5) R.lineup = aR; if (aD.length === 5) Dd.lineup = aD;
    }
  }
  return { out, ser, TR, PRt };
}

// ---------- HIERARCHICAL Gaussian rating (EKF / Laplace step), partial pooling of new-player priors
// player skill m_i ~ N(prior mean of group, s0^2); random walk variance q per day; optional team effect d_T ~ N(0, tsd^2).
// group: none -> prior mean 0; tier -> running mean of established players in T1 vs non-T1 games;
// league -> league running mean shrunk to tier mean with kPool pseudo-games.
function hier(V) {
  const PL = new Map(), TM = new Map(), out = new Map(), ser = new Map(), lineup = new Map();
  const GM = { tier: [{ s: 0, n: 0 }, { s: 0, n: 0 }], league: new Map() };
  const tierMean = (t1) => { const x = GM.tier[t1 ? 1 : 0]; return x.n ? x.s / x.n : 0; };
  const leagueMean = (lgid, t1) => { const mt = tierMean(t1), x = GM.league.get(lgid); if (!x || !x.n) return mt; return (x.s + V.kPool * mt) / (x.n + V.kPool); };
  const prior = (g) => (V.group === "none" ? 0 : V.group === "tier" ? tierMean(g.t1) : leagueMean(g.lg, g.t1));
  const pl = (acc, t, g) => { let x = PL.get(acc); if (!x) PL.set(acc, (x = { m: g ? prior(g) : 0, v: V.s0 * V.s0, n: 0, last: t }));
    const dt = (t - x.last) / DAY; if (dt > 0) { x.v = Math.min(V.s0 * V.s0, x.v + V.q * dt); x.last = t; } return x; };
  const tm = (id, t) => { let x = TM.get(id); if (!x) TM.set(id, (x = { m: 0, v: V.tsd * V.tsd, n: 0, last: t }));
    const dt = (t - x.last) / DAY; if (dt > 0) { x.v = Math.min(V.tsd * V.tsd, x.v + V.q * dt); x.last = t; } return x; };
  // lineup strength: mean and variance (players weight 1/5, team effect weight 1)
  const side = (id, accs, t, g) => { const A = accs && accs.length === 5 ? accs : lineup.get(id); const items = [];
    if (A) for (const a of A) items.push([pl(a, t, g), 0.2]); if (V.tsd > 0) items.push([tm(id, t), 1]);
    let m = 0, v = 0; for (const [x, w] of items) { m += w * x.m; v += w * w * x.v; } return { m, v, items }; };
  const pred = (d, S) => (V.integ ? lg(d / Math.sqrt(1 + (Math.PI * S) / 8)) : lg(d));
  for (const s of series) {
    if (s.games[0].inW && s.complete) { const g0 = s.games[0], A = side(s.a, null, s.t, g0), B = side(s.b, null, s.t, g0); ser.set(s.key, { d: A.m - B.m, S: A.v + B.v }); }
    for (const g of s.games) {
      if (V.skipEx && g.ex) continue;
      const R = side(g.r, g.acc[0], g.t, g), Dd = side(g.d, g.acc[1], g.t, g);
      const d = R.m - Dd.m + g.sideL, S = R.v + Dd.v, p0 = lg(d), y = g.rw;
      if (g.inW) out.set(g.id, { p: pred(d, S), sd: Math.sqrt(S) });
      // EKF update
      const H = p0 * (1 - p0), den = 1 + H * S, err = y - p0;
      for (const [it, sg] of [[R.items, 1], [Dd.items, -1]]) for (const [x, w] of it) { const k = (x.v * w) / den; x.m += sg * k * err; x.v = Math.max(1e-5, x.v - x.v * w * w * x.v * H / den); x.n++; }
      // group means from established players in this game
      const est = [...R.items, ...Dd.items].filter(([x, w]) => w === 0.2 && x.n > 30).map(([x]) => x.m);
      if (est.length >= 6) { const mu = est.reduce((a, b) => a + b, 0) / est.length, T = GM.tier[g.t1 ? 1 : 0], cap = 2000;
        T.s += mu; T.n++; if (T.n > cap) { T.s *= cap / T.n; T.n = cap; }
        let L = GM.league.get(g.lg); if (!L) GM.league.set(g.lg, (L = { s: 0, n: 0 })); L.s += mu; L.n++; if (L.n > 300) { L.s *= 300 / L.n; L.n = 300; } }
      if (g.acc[0].length === 5) lineup.set(g.r, g.acc[0]); if (g.acc[1].length === 5) lineup.set(g.d, g.acc[1]);
    }
  }
  return { out, ser, side, pred, lineup, PL };
}

// ---------- grading rows (same gate as rc-d4: both teams >= 8 prior games in live counts)
const LIVE = live();
const WG = G.filter((g) => g.inW), WARM = 8;
const rows = WG.map((g) => { const o = LIVE.out.get(g.id); if (!o || o.nR < WARM || o.nD < WARM) return null; return { g, y: g.rw, live: o.p }; }).filter(Boolean);
const ts = rows.map((r) => r.g.t).sort((a, b) => a - b), CUT = ts[Math.floor(ts.length * 0.6)];
const SR = [];
for (const s of series) { const x = LIVE.ser.get(s.key); if (!x || s.draw) continue; const o = LIVE.out.get(s.games[0].id); if (!o || o.nR < WARM || o.nD < WARM) continue;
  SR.push({ s, y: s.score[0] > s.score[1] ? 1 : 0, live: seriesP(lg(x.ra - x.rb), s.bo) }); }
const isOld = (r) => (r.g ? r.g.t : r.s.t) < CUT;

const met = (R, k) => { const n = R.length; if (!n) return { n: 0 }; let b = 0, ll = 0, h = 0; for (const r of R) { const p = Math.min(0.999, Math.max(0.001, r[k])); b += (p - r.y) ** 2; ll -= r.y ? Math.log(p) : Math.log(1 - p); if ((p >= 0.5) === (r.y === 1)) h++; } return { n, logloss: r4(ll / n), brier: r4(b / n), hit: r3(h / n) }; };
const llOf = (p, y) => { p = Math.min(0.999, Math.max(0.001, p)); return -(y ? Math.log(p) : Math.log(1 - p)); };
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function boot(R, ka, kb, seed = 20261214, B = 2000) { // paired bootstrap of mean (ka - kb) log loss and brier, 95% percentile
  const dl = R.map((r) => llOf(r[ka], r.y) - llOf(r[kb], r.y)), db = R.map((r) => (r[ka] - r.y) ** 2 - (r[kb] - r.y) ** 2), n = R.length; if (!n) return null;
  const u = rng(seed), L = [], Bb = []; for (let i = 0; i < B; i++) { let s1 = 0, s2 = 0; for (let j = 0; j < n; j++) { const k = Math.floor(u() * n); s1 += dl[k]; s2 += db[k]; } L.push(s1 / n); Bb.push(s2 / n); }
  L.sort((a, b) => a - b); Bb.sort((a, b) => a - b); const mean = (a) => a.reduce((x, y) => x + y, 0) / n;
  return { n, dLogloss: r4(mean(dl)), ci95LL: [r4(L[Math.floor(0.025 * B)]), r4(L[Math.floor(0.975 * B)])], dBrier: r4(mean(db)), ci95Brier: [r4(Bb[Math.floor(0.025 * B)]), r4(Bb[Math.floor(0.975 * B)])] }; }
const thr = (R, k, t) => { const S = R.filter((r) => Math.max(r[k], 1 - r[k]) >= t); return { n: S.length, hit: r3(S.filter((r) => (r[k] >= 0.5) === (r.y === 1)).length / Math.max(1, S.length)) }; };

// ---------- grid: every variant scored on older, chosen on older
const GRID = [];
for (const group of ["none", "tier", "league"]) for (const s0 of [0.5, 0.8, 1.2]) for (const q of [0.0005, 0.001, 0.002, 0.004, 0.008, 0.016]) for (const tsd of [0, 0.3]) for (const skipEx of [false, true])
  GRID.push({ group, s0, q, tsd, skipEx, kPool: 50 });
const results = [];
for (const V0 of GRID) {
  const Hm = hier({ ...V0, integ: 0 }), Hi = hier({ ...V0, integ: 1 }); // integ only changes the prediction; run both for clarity
  for (const [integ, H] of [[0, Hm], [1, Hi]]) {
    const gr = rows.map((r) => ({ ...r, hb: H.out.get(r.g.id)?.p ?? 0.5 }));
    const sr = SR.map((r) => { const x = H.ser.get(r.s.key); return { ...r, hb: x ? seriesP(H.pred(x.d, x.S), r.s.bo) : 0.5 }; });
    results.push({ V: { ...V0, integ }, gr, sr, older: met(gr.filter(isOld), "hb"), olderSeries: met(sr.filter(isOld), "hb"), newer: met(gr.filter((r) => !isOld(r)), "hb"), newerSeries: met(sr.filter((r) => !isOld(r)), "hb") });
  }
}
const liveOld = met(rows.filter(isOld), "live"), liveNew = met(rows.filter((r) => !isOld(r)), "live");
const liveOldS = met(SR.filter(isOld), "live"), liveNewS = met(SR.filter((r) => !isOld(r)), "live");
const byOldG = [...results].sort((a, b) => a.older.logloss - b.older.logloss), byOldS = [...results].sort((a, b) => a.olderSeries.logloss - b.olderSeries.logloss);
const summ = (x) => ({ variant: x.V, olderGames: x.older, newerGames: x.newer, olderSeries: x.olderSeries, newerSeries: x.newerSeries });
const confirm = (x) => { const gN = x.gr.filter((r) => !isOld(r)), sN = x.sr.filter((r) => !isOld(r)), gO = x.gr.filter(isOld), sO = x.sr.filter(isOld);
  return { variant: x.V,
    games: { older: boot(gO, "hb", "live"), newer: boot(gN, "hb", "live"), newerTier1: boot(gN.filter((r) => r.g.t1), "hb", "live"), newerTier2: boot(gN.filter((r) => !r.g.t1), "hb", "live") },
    series: { older: boot(sO, "hb", "live"), newer: boot(sN, "hb", "live") },
    rules: { newerGame65: { hb: thr(gN, "hb", 0.65), live: thr(gN, "live", 0.65) }, newerSeries56: { hb: thr(sN, "hb", 0.56), live: thr(sN, "live", 0.56) },
      newerGame75_80: { hb: (() => { const S = gN.filter((r) => { const q = Math.max(r.hb, 1 - r.hb); return q >= 0.75 && q < 0.8; }); return { n: S.length, said: r3(S.reduce((t, r) => t + Math.max(r.hb, 1 - r.hb), 0) / Math.max(1, S.length)), hit: r3(S.filter((r) => (r.hb >= 0.5) === (r.y === 1)).length / Math.max(1, S.length)) }; })(),
        live: (() => { const S = gN.filter((r) => { const q = Math.max(r.live, 1 - r.live); return q >= 0.75 && q < 0.8; }); return { n: S.length, said: r3(S.reduce((t, r) => t + Math.max(r.live, 1 - r.live), 0) / Math.max(1, S.length)), hit: r3(S.filter((r) => (r.live >= 0.5) === (r.y === 1)).length / Math.max(1, S.length)) }; })() } } }; };
// marginal effect of each design choice on OLDER log loss (best variant holding that choice)
const marg = {}; for (const key of ["group", "s0", "q", "tsd", "skipEx", "integ"]) { marg[key] = {}; for (const x of results) { const k = String(x.V[key]); if (!marg[key][k] || x.older.logloss < marg[key][k].olderLL) marg[key][k] = { olderLL: x.older.logloss, newerLL: x.newer.logloss }; } }

// ---------- extension: published series results after the data end (team level, last known lineup), best-on-older variant only
const extFile = process.argv[2];
let extension = { note: "pass published history.json path as argv[2]" };
if (extFile && fs.existsSync(extFile)) {
  const best = byOldS[0].V, H = hier(best), hist = rj(extFile, []);
  const nameTo = new Map(); for (const [id, t] of Object.entries(TEAMS)) if (t?.name) nameTo.set(t.name.toLowerCase(), +id);
  const ER = []; let unmatched = 0, cold = 0;
  for (const h of hist.filter((x) => x[0] >= "2026-11-30").sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const [date, league, an, bn, sa, sb, pub] = h; if (EXCL.test(league)) continue;
    const A = nameTo.get(String(an).toLowerCase()), B = nameTo.get(String(bn).toLowerCase());
    if (!A || !B || !H.lineup.get(A) || !H.lineup.get(B)) { unmatched++; continue; }
    if (sa === sb || sa + sb === 0) continue;
    const w = Math.max(sa, sb), bo = w === 1 ? 1 : w === 2 ? 3 : 5, t = Date.parse(date + "T12:00:00Z") / 1000, gfake = { lg: -1, t1: false };
    const LA = LIVE.TR.get(A), LB = LIVE.TR.get(B); if (!LA || !LB || LA.n < WARM || LB.n < WARM) { cold++; continue; }
    const a = H.side(A, null, t, gfake), b = H.side(B, null, t, gfake);
    ER.push({ date, league, y: sa > sb ? 1 : 0, hb: seriesP(H.pred(a.m - b.m, a.v + b.v), bo), pub: pub });
    // learn from the games (no side info): sa wins then sb losses, alternating order is unknown
    for (let i = 0; i < sa + sb; i++) { const y = i < sa ? 1 : 0, A2 = H.side(A, null, t, gfake), B2 = H.side(B, null, t, gfake), d = A2.m - B2.m, S = A2.v + B2.v, p0 = lg(d), Hh = p0 * (1 - p0), den = 1 + Hh * S;
      for (const [it, sg] of [[A2.items, 1], [B2.items, -1]]) for (const [x, ww] of it) { x.m += sg * (x.v * ww) / den * (y - p0); x.v = Math.max(1e-5, x.v - x.v * ww * ww * x.v * Hh / den); } }
  }
  const ok = ER.filter((r) => r.pub != null && r.pub !== 0.5);
  extension = { file: path.basename(extFile), variant: best, period: "2026-11-30..", rows: ER.length, unmatched, cold, withPublishedP: ok.length,
    hb: met(ok, "hb"), published: met(ok, "pub"), pairedHbMinusPublished: boot(ok, "hb", "pub"), caveat: "team-level only: last known lineup, no side; published p is the live site's series chance" };
}

const OUT = { meta: { script: "scripts/dota2/bs2-d01-hier.mjs", run: "node scripts/dota2/bs2-d01-hier.mjs [history.json]", window: "2026-09-14..2026-11-29", split: new Date(CUT * 1000).toISOString(),
    gradedGames: rows.length, olderGames: rows.filter(isOld).length, newerGames: rows.filter((r) => !isOld(r)).length, gradedSeries: SR.length, olderSeries: SR.filter(isOld).length, newerSeries: SR.filter((r) => !isOld(r)).length,
    variants: results.length, selection: "older log loss only; newer used once to confirm", bootstrap: "paired, 2000 resamples, seed 20261214, hb minus live (negative = hierarchical better)", warmGate: "both teams >= 8 prior games (live counts)" },
  live: { olderGames: liveOld, newerGames: liveNew, olderSeries: liveOldS, newerSeries: liveNewS },
  bestOnOlderGames: { top: byOldG.slice(0, 4).map(summ), confirm: confirm(byOldG[0]) },
  bestOnOlderSeries: { top: byOldS.slice(0, 4).map(summ), confirm: confirm(byOldS[0]) },
  marginalOlder: marg, extension,
  allVariants: results.map((x) => ({ v: x.V, oG: x.older.logloss, nG: x.newer.logloss, oS: x.olderSeries.logloss, nS: x.newerSeries.logloss })) };
fs.writeFileSync(path.join(D, "bs2-d01-hier.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ meta: OUT.meta, live: OUT.live, games: OUT.bestOnOlderGames, series: OUT.bestOnOlderSeries, marginalOlder: marg, extension }, null, 1));
