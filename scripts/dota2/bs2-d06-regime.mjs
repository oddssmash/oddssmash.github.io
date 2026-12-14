// BS2-D06 (brainstormer 6, round 1): time-series / regime lens. Research only; changes nothing in the model.
// 1. Patch-shock rule chosen BEFORE the fact: grid fitted only on the 28 days after earlier major patches (7.40, 7.41),
//    then applied unchanged to 7.42 and to the whole eval window.
// 2. Tier model: fixed t70 term (0.4 x weak-league share gap) vs a coefficient LEARNED online from cross-tier games
//    (walk-forward SGD, state before each game only), vs a two-pool offset learned only on cross-pool games.
// 3. Stats window per market (winner form, total kills, kill margin, duration): last 10/15/20/30/50 games, 90 d, 120 d,
//    exponential half-lives; all histories capped at 120 days before the game (owner rule: at most 3-4 months).
// Eval window: 2026-08-14 .. data end, excluded leagues removed (streamer / amateur / Chinese-named cups), both teams warm.
// Older / newer = 60/40 by time. 95% intervals: paired series-cluster bootstrap, 2000 reps, seed 42 (mulberry32).
// Reads data/dota2/{matches,leagues,patches}.json. Writes data/dota2/bs2-d06-regime.json. No network.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);

const G = rj(path.join(D, "matches.json")).matches.slice().sort((a, b) => a.t - b.t);
const LEAGUES = rj(path.join(D, "leagues.json")), PATCHES = rj(path.join(D, "patches.json")).patches;
const lname = (id) => LEAGUES[id]?.name || `league ${id}`;
const EXCL = /Streamers|Party To Play|互联网联赛|肛宝|护鼠宝|刀塔校运会|Ticu|[一-鿿]/i;
const T1RE = /(BLAST SLAM|^SLAM [IVX]+$|PGL Wallachia|DreamLeague Season|ESL One|The International 20|Esports World Cup 20|Riyadh|FISSURE Universe|FISSURE PLAYGROUND|FISSURE Special|PARI UNIVERSE by FISSURE|BetBoom Dacha|Clavision)/i;
const isT1 = (id) => { const n = lname(id); return T1RE.test(n) && !/qualif/i.test(n); };
const W0 = Date.parse("2026-08-14T00:00:00Z") / 1000, CAP = 120 * DAY, WARM = 8;
const PT = PATCHES.map((p) => ({ ...p, t: Date.parse(p.date) / 1000, major: /^\d+\.\d+$/.test(p.patch) })).filter((p) => p.t > G[0].t);
const MAJ = PT.filter((p) => p.major);
const P742 = MAJ.find((p) => p.patch === "7.42").t;

// ---------- parse
for (const g of G) {
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot, k, d] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, k, d }); }
  g.acc = [g.lines[0].map((l) => l.acc), g.lines[1].map((l) => l.acc)];
  g.kills = g.lines[0].length === 5 && g.lines[1].length === 5 ? [g.lines[0].reduce((a, l) => a + l.k, 0), g.lines[1].reduce((a, l) => a + l.k, 0)] : null;
  g.ex = EXCL.test(lname(g.lg)); g.t1 = isT1(g.lg);
  g.lastMaj = MAJ.filter((p) => p.t <= g.t).at(-1); g.dsp = g.lastMaj ? (g.t - g.lastMaj.t) / DAY : 999; // days since major patch
  g.lastAny = PT.filter((p) => p.t <= g.t).at(-1); g.dsa = g.lastAny ? (g.t - g.lastAny.t) / DAY : 999;
}
// series key for clustering
for (const g of G) g.sk = g.sid ? `s${g.sid}` : `g${g.id}`;

// ---------- walk-forward team context (weak-league share of last 30, history entries for windows)
{
  const TH = new Map(); const th = (id) => { let x = TH.get(id); if (!x) TH.set(id, (x = [])); return x; };
  for (const g of G) {
    g.hist = [g.r, g.d].map((id) => th(id).filter((e) => e.t >= g.t - CAP)); // up to 120 d, oldest first
    g.weak = [g.r, g.d].map((id) => { const l = th(id).slice(-30); return l.length ? l.filter((e) => !e.t1).length / l.length : null; });
    g.nTeam = [g.r, g.d].map((id) => th(id).length);
    if (!g.ex) for (const s of [0, 1]) {
      const H = th(s ? g.d : g.r);
      H.push({ t: g.t, win: (g.rw === 1) === (s === 0) ? 1 : 0, t1: g.t1, tot: g.kills ? g.kills[0] + g.kills[1] : null, km: g.kills ? (s ? g.kills[1] - g.kills[0] : g.kills[0] - g.kills[1]) : null, dur: g.dur / 60 });
      if (H.length > 200) H.shift();
    }
  }
}

// ---------- rating replay (live model's player-rating Elo: K=0.1, H=730, w=1, kb=2), parameterised
const BASE = { K: 0.1, H: 730, kb: 2 };
function replay(P) {
  const PR = new Map(), TR = new Map(), out = new Map();
  const dec = (x, t) => { x.r *= Math.exp(-(t - x.last) / ((P.H ?? BASE.H) * DAY)); x.last = t; };
  const pl = (a, t) => { let x = PR.get(a); if (!x) PR.set(a, (x = { r: 0, n: 0, last: t })); dec(x, t); return x; };
  const tm = (id, t) => { let x = TR.get(id); if (!x) TR.set(id, (x = { r: 0, n: 0, last: t, lineup: null })); dec(x, t); return x; };
  const str = (T, accs, t) => (accs && accs.length === 5 ? accs.reduce((s, a) => s + pl(a, t).r, 0) / 5 : T.r);
  let side = { n: 40, w: 20.8 }, c = P.tier === "learn" ? (P.c0 ?? 0) : P.c ?? 0, off = 0; // off = pool offset (weak pool minus T1 pool)
  for (const g of G) {
    if (g.ex) continue;
    const R = tm(g.r, g.t), Dd = tm(g.d, g.t), aR = g.acc[0].length === 5 ? g.acc[0] : R.lineup, aD = g.acc[1].length === 5 ? g.acc[1] : Dd.lineup;
    const sR = str(R, aR, g.t), sD = str(Dd, aD, g.t), sideL = logit(side.w / side.n);
    const [wR, wD] = g.weak, dw = wR != null && wD != null ? wR - wD : 0;
    const poolR = wR != null && wR > 0.5 ? 1 : 0, poolD = wD != null && wD > 0.5 ? 1 : 0, dpool = poolR - poolD;
    let tierTerm = 0;
    if (P.tier === "fixed" || P.tier === "learn") tierTerm = -c * dw;
    else if (P.tier === "pool") tierTerm = off * dpool;
    let x = sR - sD + sideL + tierTerm;
    const shockApplies = P.shr != null && (P.allPatches ? g.dsa < P.days : g.dsp < P.days);
    if (shockApplies) x *= P.shr;
    const p = lg(x), y = g.rw;
    out.set(g.id, { p, nR: g.nTeam[0], nD: g.nTeam[1], c, off, dw });
    // learning
    if (P.tier === "learn" && Math.abs(dw) >= (P.minDw ?? 0.2)) c += P.eta * (p - y) * dw; // d(-ll)/dc = (y-p)*(-dw) -> c -= eta*(y-p)*(-dw)
    if (P.tier === "pool" && dpool !== 0) off += P.eta * (y - p) * dpool;
    let K = BASE.K * (P.Kmul ?? 1); if (P.kBoost && (P.allPatches ? g.dsa : g.dsp) < P.days) K *= P.kBoost;
    const err = y - p, kb = BASE.kb;
    R.r += K * (1 + kb / (1 + R.n / 10)) * err; Dd.r -= K * (1 + kb / (1 + Dd.n / 10)) * err; R.n++; Dd.n++;
    for (const [accs, sg] of [[g.acc[0], 1], [g.acc[1], -1]]) for (const a of accs) { const q = pl(a, g.t); q.r += sg * K * (1 + kb / (1 + q.n / 10)) * err; q.n++; }
    if (g.acc[0].length === 5) R.lineup = g.acc[0]; if (g.acc[1].length === 5) Dd.lineup = g.acc[1];
    side.n++; side.w += y;
  }
  return out;
}

// ---------- helpers: metrics + bootstrap
let seed = 42; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const LL = (p, y) => { p = Math.min(0.999, Math.max(0.001, p)); return y ? -Math.log(p) : -Math.log(1 - p); };
const met = (rows, k = "p") => { const n = rows.length; if (!n) return { n: 0 }; let b = 0, l = 0, h = 0; for (const r of rows) { b += (r[k] - r.y) ** 2; l += LL(r[k], r.y); h += (r[k] >= 0.5) === (r.y === 1) ? 1 : 0; } return { n, logloss: r4(l / n), brier: r4(b / n), hit: r3(h / n) }; };
// paired cluster bootstrap of mean(lossB - lossA); returns {d, lo, hi}
function boot(rows, lossFn, reps = 2000) {
  seed = 42; const C = new Map(); for (const r of rows) { const k = r.g.sk; if (!C.has(k)) C.set(k, [0, 0]); const c = C.get(k); c[0] += lossFn(r); c[1]++; }
  const cl = [...C.values()], m = cl.length, tot = cl.reduce((a, c) => a + c[0], 0) / cl.reduce((a, c) => a + c[1], 0), ds = [];
  for (let i = 0; i < reps; i++) { let s = 0, n = 0; for (let j = 0; j < m; j++) { const c = cl[Math.floor(rnd() * m)]; s += c[0]; n += c[1]; } ds.push(s / n); }
  ds.sort((a, b) => a - b); return { d: r4(tot), lo: r4(ds[Math.floor(reps * 0.025)]), hi: r4(ds[Math.floor(reps * 0.975)]) };
}

// ---------- eval rows
const EVG = G.filter((g) => !g.ex && g.t >= W0);
const evalRows = (out, from = W0, to = Infinity, pred = (g) => true) => EVG.filter((g) => g.t >= from && g.t < to && pred(g)).map((g) => { const o = out.get(g.id); if (!o || o.nR < WARM || o.nD < WARM) return null; return { g, y: g.rw, p: o.p, o }; }).filter(Boolean);
const base = replay({ tier: "none" });
const baseRows = evalRows(base); const ts = baseRows.map((r) => r.g.t).sort((a, b) => a - b), CUT = ts[Math.floor(ts.length * 0.6)];
const halves = (rows) => ({ older: rows.filter((r) => r.g.t < CUT), newer: rows.filter((r) => r.g.t >= CUT) });
function compare(outA, outB, filt = () => true) { // B vs A, paired
  const A = evalRows(outA).filter((r) => filt(r.g)), Bm = outB; const rows = A.map((r) => ({ ...r, pB: Bm.get(r.g.id).p }));
  const res = {}; for (const [k, rs] of Object.entries({ all: rows, ...halves(rows) })) res[k] = { A: met(rs), B: met(rs, "pB"), dLogloss: boot(rs, (r) => LL(r.pB, r.y) - LL(r.p, r.y)), dBrier: boot(rs, (r) => (r.pB - r.y) ** 2 - (r.p - r.y) ** 2) };
  return res;
}

// ========== 1. REGIME: favourite calibration by days since major patch (all non-excluded games since 2024-09, warm)
const regime = {};
{
  const B = [[0, 7], [7, 14], [14, 28], [28, 60], [60, 999]];
  const all = G.filter((g) => !g.ex).map((g) => { const o = base.get(g.id); if (!o || o.nR < WARM || o.nD < WARM) return null; return { g, y: g.rw, p: o.p }; }).filter(Boolean);
  for (const [a, b] of B) { const rs = all.filter((r) => r.g.dsp >= a && r.g.dsp < b), fp = rs.map((r) => (r.p >= 0.5 ? r.p : 1 - r.p)), fw = rs.map((r) => ((r.p >= 0.5) === (r.y === 1) ? 1 : 0));
    regime[`d${a}_${b}`] = { n: rs.length, favMeanP: r3(fp.reduce((s, x) => s + x, 0) / rs.length), favWin: r3(fw.reduce((s, x) => s + x, 0) / rs.length), logloss: met(rs).logloss }; }
  regime.byMajor = Object.fromEntries(MAJ.map((p) => { const rs = all.filter((r) => r.g.t >= p.t && r.g.t < p.t + 28 * DAY); const fp = rs.map((r) => (r.p >= 0.5 ? r.p : 1 - r.p)), fw = rs.map((r) => ((r.p >= 0.5) === (r.y === 1) ? 1 : 0));
    return [p.patch, { n: rs.length, favMeanP: r3(fp.reduce((s, x) => s + x, 0) / Math.max(1, rs.length)), favWin: r3(fw.reduce((s, x) => s + x, 0) / Math.max(1, rs.length)) }]; }));
}

// ========== 2. PATCH-SHOCK RULE chosen on 7.40 + 7.41 only
const patchFit = [];
const fitRows = (out) => G.filter((g) => !g.ex && g.lastMaj && g.lastMaj.patch !== "7.42" && g.dsp < 28).map((g) => { const o = out.get(g.id); if (!o || o.nR < WARM || o.nD < WARM) return null; return { g, y: g.rw, p: o.p }; }).filter(Boolean);
const baseFit = met(fitRows(base));
const cand = [];
for (const shr of [1, 0.9, 0.8, 0.7, 0.6]) for (const days of [7, 14, 21, 28]) for (const kBoost of [1, 1.5, 2]) { if (shr === 1 && kBoost === 1 && days > 7) continue; cand.push({ shr, days, kBoost }); }
let best = null;
for (const c of cand) { const out = replay({ tier: "none", shr: c.shr === 1 ? null : c.shr, days: c.days, kBoost: c.kBoost === 1 ? null : c.kBoost }); const m = met(fitRows(out)); patchFit.push({ ...c, fit: m.logloss }); if (!best || m.logloss < best.fit) best = { ...c, fit: m.logloss, out }; }
patchFit.sort((a, b) => a.fit - b.fit);
// also the hindsight rule from rc-d4 (flatten 14 d after 7.42 at 0.8?) is not re-fitted; we report chosen rule only
const chosenOut = best.out;
const shockOnly742 = compare(base, chosenOut, (g) => g.lastMaj?.patch === "7.42");
const shockWindow = compare(base, chosenOut);
// letter patches: does applying the same rule after ANY patch (letter too) help? fitted rule, applied to all patches
const allPatchOut = replay({ tier: "none", shr: best.shr === 1 ? null : best.shr, days: best.days, kBoost: best.kBoost === 1 ? null : best.kBoost, allPatches: true });
const shockAllPatchesWindow = compare(base, allPatchOut);

// ========== 3. TIER MODEL
// eta for the learned version chosen on pre-window games (2026-02-14 .. 2026-08-14) only
const preRows = (out) => G.filter((g) => !g.ex && g.t >= W0 - 181 * DAY && g.t < W0).map((g) => { const o = out.get(g.id); if (!o || o.nR < WARM || o.nD < WARM) return null; return { g, y: g.rw, p: o.p, o }; }).filter(Boolean);
const tierFit = [];
let bestL = null, bestP = null;
for (const eta of [0.002, 0.005, 0.01, 0.02, 0.05]) {
  const oL = replay({ tier: "learn", eta, c0: 0 }), mL = met(preRows(oL)); tierFit.push({ mode: "learn", eta, pre: mL.logloss }); if (!bestL || mL.logloss < bestL.pre) bestL = { eta, pre: mL.logloss, out: oL };
  const oP = replay({ tier: "pool", eta }), mP = met(preRows(oP)); tierFit.push({ mode: "pool", eta, pre: mP.logloss }); if (!bestP || mP.logloss < bestP.pre) bestP = { eta, pre: mP.logloss, out: oP };
}
const fixed = replay({ tier: "fixed", c: 0.4 });
tierFit.push({ mode: "none", pre: met(preRows(base)).logloss }, { mode: "fixed0.4", pre: met(preRows(fixed)).logloss });
const lastC = (out) => { const rs = evalRows(out); return { atWindowStart: r3(rs[0]?.o.c), atEnd: r3(rs.at(-1)?.o.c), poolOffStart: r3(rs[0]?.o.off), poolOffEnd: r3(rs.at(-1)?.o.off) }; };
const mismatch = (g) => g.weak[0] != null && g.weak[1] != null && Math.abs(g.weak[0] - g.weak[1]) >= 0.4;
const weakerCal = (out) => { const rs = evalRows(out).filter((r) => mismatch(r.g)); const e = rs.map((r) => (r.g.weak[0] > r.g.weak[1] ? r.p : 1 - r.p)), a = rs.map((r) => (r.g.weak[0] > r.g.weak[1] ? r.y : 1 - r.y));
  return { n: rs.length, weakerExpected: r3(e.reduce((s, x) => s + x, 0) / rs.length), weakerWon: r3(a.reduce((s, x) => s + x, 0) / rs.length) }; };
const tier = {
  fit: tierFit, chosen: { learnEta: bestL.eta, poolEta: bestP.eta }, coef: { learn: lastC(bestL.out), pool: lastC(bestP.out) },
  weakerSideCalibration: { none: weakerCal(base), fixed04: weakerCal(fixed), learn: weakerCal(bestL.out), pool: weakerCal(bestP.out) },
  vsNone: { fixed04: compare(base, fixed), learn: compare(base, bestL.out), pool: compare(base, bestP.out) },
  learnVsFixed: compare(fixed, bestL.out), learnVsFixedMismatchOnly: compare(fixed, bestL.out, mismatch), fixedVsNoneMismatchOnly: compare(base, fixed, mismatch),
};

// combined: best tier + chosen shock
const combo = replay({ tier: "learn", eta: bestL.eta, shr: best.shr === 1 ? null : best.shr, days: best.days, kBoost: best.kBoost === 1 ? null : best.kBoost });
const comboVsFixed = compare(fixed, combo);

// ========== 4. WINDOW PER MARKET
const WINS = { last10: { n: 10 }, last15: { n: 15 }, last20: { n: 20 }, last30: { n: 30 }, last50: { n: 50 }, d90: { days: 90 }, d120: { days: 120 }, hl14: { hl: 14 }, hl30: { hl: 30 }, hl60: { hl: 60 } };
const pick = (H, t, W) => { let h = H; if (W.days) h = h.filter((e) => e.t >= t - W.days * DAY); if (W.n) h = h.slice(-W.n); return h.map((e) => ({ e, w: W.hl ? Math.pow(0.5, (t - e.t) / (W.hl * DAY)) : 1 })); };
const wmean = (xs, f) => { let s = 0, w = 0; for (const { e, w: ww } of xs) { const v = f(e); if (v == null) continue; s += ww * v; w += ww; } return w ? { m: s / w, w } : null; };
// eval set common to all windows: both teams >= 5 games in 120 d, kills available
const MG = EVG.filter((g) => g.hist[0].length >= 5 && g.hist[1].length >= 5 && g.kills);
const mcut = MG[Math.floor(MG.length * 0.6)].t;
// rolling 60-day line (median total kills / duration of non-excluded games before the game) for O/U grading
const medBefore = (f) => { const vals = []; const res = new Map(); let j = 0; const src = G.filter((g) => !g.ex && g.kills);
  for (const g of MG) { while (j < src.length && src[j].t < g.t) j++; const lo = g.t - 60 * DAY; const arr = []; for (let i = j - 1; i >= 0 && src[i].t >= lo; i--) arr.push(f(src[i])); arr.sort((a, b) => a - b); res.set(g.id, Math.floor(arr[Math.floor(arr.length / 2)]) + 0.5); } return res; };
const lineK = medBefore((g) => g.kills[0] + g.kills[1]), lineD = medBefore((g) => g.dur / 60);
const marketsOut = {}; const perGame = {};
for (const [wn, W] of Object.entries(WINS)) {
  const rows = [];
  for (const g of MG) {
    const A = pick(g.hist[0], g.t, W), B = pick(g.hist[1], g.t, W);
    const kA = wmean(A, (e) => e.tot), kB = wmean(B, (e) => e.tot), dA = wmean(A, (e) => e.dur), dB = wmean(B, (e) => e.dur), mA = wmean(A, (e) => e.km), mB = wmean(B, (e) => e.km);
    const wA = wmean(A, (e) => e.win), wB = wmean(B, (e) => e.win);
    const shrW = (x) => (x.m * x.w + 0.5 * 4) / (x.w + 4);
    rows.push({ g, tot: g.kills[0] + g.kills[1], dur: g.dur / 60, km: g.kills[0] - g.kills[1], y: g.rw,
      pTot: (kA.m + kB.m) / 2, pDur: (dA.m + dB.m) / 2, pKm: (mA.m - mB.m) / 2, form: logit(shrW(wA)) - logit(shrW(wB)) });
  }
  perGame[wn] = rows;
}
// winner-form: fit slope a on older half per window (1-D logistic, Newton), evaluate newer; also report older in-sample
const fitSlope = (rs) => { let a = 0.5; for (let it = 0; it < 30; it++) { let g1 = 0, h = 0; for (const r of rs) { const p = lg(a * r.form); g1 += (r.y - p) * r.form; h += p * (1 - p) * r.form * r.form; } a += g1 / Math.max(1e-9, h); } return a; };
const ref = "d90";
for (const [wn, rows] of Object.entries(perGame)) {
  const old = rows.filter((r) => r.g.t < mcut), neu = rows.filter((r) => r.g.t >= mcut), a = fitSlope(old);
  const mae = (rs, f) => r3(rs.reduce((s, r) => s + Math.abs(f(r)), 0) / rs.length);
  const ou = (rs, pk, ak, L) => { const c = rs.filter((r) => Math.abs(r[pk] - L.get(r.g.id)) >= 0); return r3(c.filter((r) => (r[pk] > L.get(r.g.id)) === (r[ak] > L.get(r.g.id))).length / c.length); };
  marketsOut[wn] = {};
  for (const [hn, rs] of [["older", old], ["newer", neu]]) {
    marketsOut[wn][hn] = { n: rs.length, totKillsMAE: mae(rs, (r) => r.pTot - r.tot), totKillsOUhit: ou(rs, "pTot", "tot", lineK), killMarginMAE: mae(rs, (r) => r.pKm - r.km),
      durationMAE: mae(rs, (r) => r.pDur - r.dur), durationOUhit: ou(rs, "pDur", "dur", lineD), formSlopeFromOlder: r3(a), formLogloss: r4(rs.reduce((s, r) => s + LL(lg(a * r.form), r.y), 0) / rs.length) };
  }
}
// paired intervals vs reference window (d90 = profiles default "3m") for each market, older and newer
const windowCI = {};
for (const wn of Object.keys(WINS)) { if (wn === ref) continue; windowCI[wn] = {};
  for (const [hn, f] of [["older", (r) => r.g.t < mcut], ["newer", (r) => r.g.t >= mcut]]) {
    const R = perGame[ref].filter(f), X = perGame[wn].filter(f), aR = fitSlope(perGame[ref].filter((r) => r.g.t < mcut)), aX = fitSlope(perGame[wn].filter((r) => r.g.t < mcut));
    const rows = X.map((x, i) => ({ g: x.g, x, r: R[i] }));
    windowCI[wn][hn] = { dTotKillsAE: boot(rows, (z) => Math.abs(z.x.pTot - z.x.tot) - Math.abs(z.r.pTot - z.r.tot)), dKillMarginAE: boot(rows, (z) => Math.abs(z.x.pKm - z.x.km) - Math.abs(z.r.pKm - z.r.km)),
      dDurationAE: boot(rows, (z) => Math.abs(z.x.pDur - z.x.dur) - Math.abs(z.r.pDur - z.r.dur)), dFormLogloss: boot(rows, (z) => LL(lg(aX * z.x.form), z.x.y) - LL(lg(aR * z.r.form), z.r.y)) };
  } }
// Elo decay (half-life H) for the winner market
const eloH = {};
for (const H of [180, 365, 730, 1460]) { const out = H === 730 ? base : (() => { const save = BASE.H; BASE.H = H; const o = replay({ tier: "none", H }); BASE.H = save; return o; })(); eloH[`H${H}`] = H === 730 ? { note: "base" } : compare(base, out); }

// ========== 5. DOCTOR STRANGE tables: every variant scored on OLDER, chosen on OLDER only, confirmed on NEWER (top 4)
const strange = {};
{
  const oldRows = (out) => halves(evalRows(out)).older, newRows = (out) => halves(evalRows(out)).newer;
  // (a) winner model: tier forms x eta/c grid x Elo half-life x patch rule; patch rule only matters in newer (7.42 is after the cut), so for
  //     patch the "older" set is the 28 d after 7.40 + 7.41 (fitRows); every variant also gets newer + 7.42-only numbers.
  const V = [];
  for (const c of [0, 0.2, 0.4, 0.6, 0.8, 1.0]) V.push({ name: `tier=fixed c=${c}`, P: { tier: c ? "fixed" : "none", c } });
  for (const eta of [0.002, 0.005, 0.01, 0.02, 0.05]) V.push({ name: `tier=learn eta=${eta}`, P: { tier: "learn", eta } }, { name: `tier=pool eta=${eta}`, P: { tier: "pool", eta } });
  for (const H of [180, 365, 1460]) V.push({ name: `tier=fixed c=0.4 H=${H}`, P: { tier: "fixed", c: 0.4, H } });
  for (const Km of [0.75, 1.25, 1.5]) V.push({ name: `tier=fixed c=0.4 Kmul=${Km}`, P: { tier: "fixed", c: 0.4, Kmul: Km } });
  const fixedOut = replay({ tier: "fixed", c: 0.4 }), fixedOld = oldRows(fixedOut), fixedNew = newRows(fixedOut);
  const scoreW = V.map((v) => { const o = replay(v.P), ro = oldRows(o), rn = newRows(o), mo = met(ro), mn = met(rn);
    const pair = (A, B) => boot(A.map((r, i) => ({ g: r.g, a: r, b: B[i] })), (z) => LL(z.b.p, z.b.y) - LL(z.a.p, z.a.y));
    return { name: v.name, older: mo, newer: mn, dLLvsFixed04_older: pair(fixedOld, ro), dLLvsFixed04_newer: pair(fixedNew, rn) }; });
  scoreW.sort((a, b) => a.older.logloss - b.older.logloss);
  strange.winnerModel = { chosenOnOlder: scoreW[0], runnersUp: scoreW.slice(1, 4), allRankedOlder: scoreW.map((s) => ({ name: s.name, older: s.older.logloss, newer: s.newer.logloss })) };
  // (b) patch rule: all grid points ranked on 7.40+7.41 fit set; top 4 confirmed on 7.42 games (newer) vs no rule
  const P = []; const base742 = evalRows(base).filter((r) => r.g.lastMaj?.patch === "7.42");
  for (const c of cand) { const o = replay({ tier: "none", shr: c.shr === 1 ? null : c.shr, days: c.days, kBoost: c.kBoost === 1 ? null : c.kBoost }); const f = met(fitRows(o)), r742 = evalRows(o).filter((r) => r.g.lastMaj?.patch === "7.42");
    P.push({ name: `shr=${c.shr} days=${c.days} kBoost=${c.kBoost}`, older740_741: f, newer742: met(r742), d742vsNoRule: boot(r742.map((r, i) => ({ g: r.g, a: base742[i], b: r })), (z) => LL(z.b.p, z.b.y) - LL(z.a.p, z.a.y)) }); }
  P.sort((a, b) => a.older740_741.logloss - b.older740_741.logloss);
  strange.patchRule = { noRuleOlder: baseFit, noRule742: met(base742), chosenOnOlder: P[0], runnersUp: P.slice(1, 4), hindsightBestOn742: [...P].sort((a, b) => a.newer742.logloss - b.newer742.logloss)[0] };
  // (c) window per market: ranked on older, confirmed on newer
  const mk = { totalKills: "totKillsMAE", killMargin: "killMarginMAE", duration: "durationMAE", winnerForm: "formLogloss" };
  const ciKey = { totalKills: "dTotKillsAE", killMargin: "dKillMarginAE", duration: "dDurationAE", winnerForm: "dFormLogloss" };
  strange.windows = {};
  for (const [m, k] of Object.entries(mk)) { const L = Object.entries(marketsOut).map(([wn, x]) => ({ window: wn, older: x.older[k], newer: x.newer[k], vsD90: wn === ref ? "reference" : { older: windowCI[wn].older[ciKey[m]], newer: windowCI[wn].newer[ciKey[m]] } })).sort((a, b) => a.older - b.older);
    strange.windows[m] = { metric: k, chosenOnOlder: L[0], runnersUp: L.slice(1, 4), worst: L.at(-1) }; }
}

const res = {
  strange,
  meta: { script: "scripts/dota2/bs2-d06-regime.mjs", command: "node scripts/dota2/bs2-d06-regime.mjs", generated: new Date().toISOString(), evalFrom: "2026-08-14", dataEnd: new Date(G.at(-1).t * 1000).toISOString(), olderNewerCut: new Date(CUT * 1000).toISOString(), warm: WARM,
    excluded: EXCL.source, bootstrap: "paired series-cluster, 2000 reps, seed 42; d = B minus A (negative = B better)", baseModel: "player Elo K=0.1 H=730 kb=2 + running side rate, no draft" },
  regime,
  patchShock: { rule: "grid (shrink x days x K-boost) fitted ONLY on first 28 d after 7.40 and 7.41; then frozen", baseFitLogloss: baseFit.logloss, chosen: { shr: best.shr, days: best.days, kBoost: best.kBoost, fitLogloss: best.fit }, top5: patchFit.slice(0, 5),
    on742: shockOnly742, wholeWindow: shockWindow, appliedToAllPatchesWholeWindow: shockAllPatchesWindow },
  tier, comboLearnTierPlusShockVsFixedTier: comboVsFixed,
  windows: { evalGames: MG.length, cut: new Date(mcut * 1000).toISOString(), reference: ref, byWindow: marketsOut, vsReference: windowCI, eloHalfLife: eloH },
};
fs.writeFileSync(path.join(D, "bs2-d06-regime.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify({ regime, chosen: res.patchShock.chosen, tierChosen: tier.chosen, coef: tier.coef }, null, 0));
