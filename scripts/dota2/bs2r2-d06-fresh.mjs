// BS2R2-D06 (round 2, time-series lens). Research only. Re-tests regime claims on the FRESH site games (Nov 30 - Dec 13,
// days 12-25 after 7.42) that no round-1 choice ever saw. Nothing is re-chosen here: every rule/window was chosen on older data
// in round 1 (bs2-d06-regime.json); fresh is pure confirmation.
//  A. Patch shock: does the 7.42 favourite shortfall persist? Does the pre-chosen "K x1.5 for 28 d" rule help on fresh?
//  B. d04 "kills drifted": is it a post-patch level shift in total kills that the 60-day median line lags?
//  C. d10 "draft layer worse on fresh": site pDraftA vs pA by days since 7.42 (is the draft layer stale after a patch?).
//  D. d06 windows per market on fresh (totals last50/hl60 vs d90 vs last10).
// Site games converted exactly as bs2-d10-fresh.mjs (series start + 55 min per earlier game).
// Bootstrap: paired series-cluster, 2000 reps, seed 42. Writes data/dota2/bs2r2-d06-fresh.json. No network.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const LOCAL = rj(path.join(D, "matches.json")).matches, LEAGUES = rj(path.join(D, "leagues.json")), PATCHES = rj(path.join(D, "patches.json")).patches;
const LOCAL_END = LOCAL.reduce((a, g) => Math.max(a, g.t), 0);
const SITE = rj(path.join(D, "bs2-d10-site-series.json")), SITEG = new Map();
const LID = new Map(Object.entries(LEAGUES).map(([k, v]) => [v.name, +k]));
let synth = 990000; const extraG = [], have = new Set(LOCAL.map((g) => g.id));
for (const s of Object.values(SITE)) {
  if (s.error) continue;
  if (!LID.has(s.league)) { LID.set(s.league, ++synth); LEAGUES[synth] = { name: s.league }; }
  const t0 = Date.parse(s.date) / 1000;
  s.games.forEach((x, i) => {
    const aRad = x.aSide === "Radiant", rad = aRad ? s.aId : s.bId, dire = aRad ? s.bId : s.aId;
    SITEG.set(x.id, { pDraftA: x.pDraftA, pA: x.pA, winA: x.winA, sk: s.id, t: t0 + i * 3300 });
    if (have.has(x.id)) return;
    const pr = aRad ? x.playersA : x.playersB, pd = aRad ? x.playersB : x.playersA;
    const pl = [...pr.map((p, j) => `${p.id}:${p.h}:${j}:${p.k}:${p.d}`), ...pd.map((p, j) => `${p.id}:${p.h}:${128 + j}:${p.k}:${p.d}`)].join(",");
    extraG.push({ id: x.id, t: t0 + i * 3300, dur: x.min * 60, rw: x.winA === aRad ? 1 : 0, r: rad, d: dire, lg: LID.get(s.league), sid: +s.id.slice(1), pl, site: true });
  });
}
const G = [...LOCAL, ...extraG].sort((a, b) => a.t - b.t);
const lname = (id) => LEAGUES[id]?.name || `league ${id}`;
const EXCL = /Streamers|Party To Play|互联网联赛|肛宝|护鼠宝|刀塔校运会|Ticu|[一-鿿]/i;
const T1RE = /(BLAST SLAM|^SLAM [IVX]+$|PGL Wallachia|DreamLeague Season|ESL One|The International 20|Esports World Cup 20|Riyadh|FISSURE Universe|FISSURE PLAYGROUND|FISSURE Special|PARI UNIVERSE by FISSURE|BetBoom Dacha|Clavision)/i;
const isT1 = (id) => { const n = lname(id); return T1RE.test(n) && !/qualif/i.test(n); };
const PT = PATCHES.map((p) => ({ ...p, t: Date.parse(p.date) / 1000, major: /^\d+\.\d+$/.test(p.patch) })).filter((p) => p.t > G[0].t), MAJ = PT.filter((p) => p.major);
const P742 = MAJ.find((p) => p.patch === "7.42").t, CAP = 120 * DAY, WARM = 8;
for (const g of G) {
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, , slot, k] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, k }); }
  g.acc = [g.lines[0].map((l) => l.acc), g.lines[1].map((l) => l.acc)];
  g.kills = g.lines[0].length === 5 && g.lines[1].length === 5 ? [g.lines[0].reduce((a, l) => a + l.k, 0), g.lines[1].reduce((a, l) => a + l.k, 0)] : null;
  g.ex = EXCL.test(lname(g.lg)); g.t1 = isT1(g.lg); g.sk = g.sid ? `s${g.sid}` : `g${g.id}`;
  const lm = MAJ.filter((p) => p.t <= g.t).at(-1); g.dsp = lm ? (g.t - lm.t) / DAY : 999; g.fresh = g.t > LOCAL_END;
}
const per = (g) => (g.t < P742 - 30 * DAY ? "pre30plus" : g.t < P742 ? "pre30" : g.t <= LOCAL_END ? "post_d0_11" : "fresh_d12_25");
// team context (weak share, 120-d history)
{ const TH = new Map(); const th = (id) => { let x = TH.get(id); if (!x) TH.set(id, (x = [])); return x; };
  for (const g of G) { g.hist = [g.r, g.d].map((id) => th(id).filter((e) => e.t >= g.t - CAP)); g.weak = [g.r, g.d].map((id) => { const l = th(id).slice(-30); return l.length ? l.filter((e) => !e.t1).length / l.length : null; }); g.nTeam = [g.r, g.d].map((id) => th(id).length);
    if (!g.ex) for (const s of [0, 1]) { const H = th(s ? g.d : g.r); H.push({ t: g.t, t1: g.t1, tot: g.kills ? g.kills[0] + g.kills[1] : null, dur: g.dur / 60 }); if (H.length > 200) H.shift(); } } }
// rating replay (same as bs2-d06-regime.mjs; tier fixed 0.4 = t70)
function replay(P) {
  const PR = new Map(), TR = new Map(), out = new Map(), H = P.H ?? 730;
  const dec = (x, t) => { x.r *= Math.exp(-(t - x.last) / (H * DAY)); x.last = t; };
  const pl = (a, t) => { let x = PR.get(a); if (!x) PR.set(a, (x = { r: 0, n: 0, last: t })); dec(x, t); return x; };
  const tm = (id, t) => { let x = TR.get(id); if (!x) TR.set(id, (x = { r: 0, n: 0, last: t, lineup: null })); dec(x, t); return x; };
  const str = (T, accs, t) => (accs && accs.length === 5 ? accs.reduce((s, a) => s + pl(a, t).r, 0) / 5 : T.r);
  let side = { n: 40, w: 20.8 };
  for (const g of G) {
    if (g.ex) continue;
    const R = tm(g.r, g.t), Dd = tm(g.d, g.t), sR = str(R, g.acc[0].length === 5 ? g.acc[0] : R.lineup, g.t), sD = str(Dd, g.acc[1].length === 5 ? g.acc[1] : Dd.lineup, g.t);
    const [wR, wD] = g.weak; let x = sR - sD + logit(side.w / side.n) - 0.4 * (wR != null && wD != null ? wR - wD : 0);
    if (P.shr && g.dsp < P.days) x *= P.shr;
    const p = lg(x), y = g.rw; out.set(g.id, { p, nR: g.nTeam[0], nD: g.nTeam[1] });
    let K = 0.1 * (P.Kmul ?? 1); if (P.kBoost && g.dsp < P.days) K *= P.kBoost; const err = y - p;
    R.r += K * (1 + 2 / (1 + R.n / 10)) * err; Dd.r -= K * (1 + 2 / (1 + Dd.n / 10)) * err; R.n++; Dd.n++;
    for (const [accs, sg] of [[g.acc[0], 1], [g.acc[1], -1]]) for (const a of accs) { const q = pl(a, g.t); q.r += sg * K * (1 + 2 / (1 + q.n / 10)) * err; q.n++; }
    if (g.acc[0].length === 5) R.lineup = g.acc[0]; if (g.acc[1].length === 5) Dd.lineup = g.acc[1]; side.n++; side.w += y;
  }
  return out;
}
let seed = 42; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const LL = (p, y) => { p = Math.min(0.999, Math.max(0.001, p)); return y ? -Math.log(p) : -Math.log(1 - p); };
function boot(rows, f, reps = 2000) { seed = 42; const C = new Map(); for (const r of rows) { const k = r.sk; if (!C.has(k)) C.set(k, [0, 0]); const c = C.get(k); c[0] += f(r); c[1]++; }
  const cl = [...C.values()], m = cl.length; if (!m) return null; const tot = cl.reduce((a, c) => a + c[0], 0) / cl.reduce((a, c) => a + c[1], 0), ds = [];
  for (let i = 0; i < reps; i++) { let s = 0, n = 0; for (let j = 0; j < m; j++) { const c = cl[Math.floor(rnd() * m)]; s += c[0]; n += c[1]; } ds.push(s / n); }
  ds.sort((a, b) => a - b); return { d: r4(tot), lo: r4(ds[Math.floor(reps * 0.025)]), hi: r4(ds[Math.floor(reps * 0.975)]), n: rows.length }; }
const PERIODS = ["pre30plus", "pre30", "post_d0_11", "fresh_d12_25"];
const evalG = G.filter((g) => !g.ex && g.t >= Date.parse("2026-08-14") / 1000);

// ---------- A. patch shock persistence + pre-chosen rule on fresh
const base = replay({}), rule = replay({ kBoost: 1.5, days: 28 }), hind = replay({ shr: 0.6, kBoost: 2, days: 28 }), slow = replay({ H: 1460 });
const rowsOf = (out) => evalG.map((g) => { const o = out.get(g.id); return o && o.nR >= WARM && o.nD >= WARM ? { g, sk: g.sk, y: g.rw, p: o.p } : null; }).filter(Boolean);
const B = rowsOf(base), Bm = new Map(B.map((r) => [r.g.id, r]));
const favTable = Object.fromEntries(PERIODS.map((k) => { const rs = B.filter((r) => per(r.g) === k), fp = rs.map((r) => Math.max(r.p, 1 - r.p)), fw = rs.map((r) => ((r.p >= 0.5) === (r.y === 1) ? 1 : 0));
  return [k, { n: rs.length, favMeanP: r3(fp.reduce((a, b) => a + b, 0) / rs.length), favWin: r3(fw.reduce((a, b) => a + b, 0) / rs.length), favShortfall: boot(rs, (r) => ((r.p >= 0.5) === (r.y === 1) ? 1 : 0) - Math.max(r.p, 1 - r.p)) }]; }));
const vsBase = (out) => { const R = rowsOf(out).filter((r) => Bm.has(r.g.id)); return Object.fromEntries(["post_d0_11", "fresh_d12_25"].map((k) => [k, boot(R.filter((r) => per(r.g) === k), (r) => LL(r.p, r.y) - LL(Bm.get(r.g.id).p, r.y))])); };
const patchShock = { favouriteByPeriod: favTable, dLogloss_vsT70base: { chosenRule_K1_5_28d: vsBase(rule), hindsight_shr0_6_K2_28d: vsBase(hind), olderWinner_H1460: vsBase(slow) } };

// ---------- B. kills level shift vs 60-day median line
const kg = evalG.filter((g) => g.kills); const allK = G.filter((g) => !g.ex && g.kills);
const line60 = (g) => { const a = allK.filter((x) => x.t < g.t && x.t >= g.t - 60 * DAY).map((x) => x.kills[0] + x.kills[1]).sort((a, b) => a - b); return Math.floor(a[Math.floor(a.length / 2)]) + 0.5; };
const kills = Object.fromEntries(PERIODS.map((k) => { const rs = kg.filter((g) => per(g) === k).map((g) => ({ g, sk: g.sk, tot: g.kills[0] + g.kills[1], L: line60(g) }));
  return [k, { n: rs.length, meanTotal: r3(rs.reduce((a, r) => a + r.tot, 0) / rs.length), meanLine60: r3(rs.reduce((a, r) => a + r.L, 0) / rs.length), overRate: boot(rs, (r) => (r.tot > r.L ? 1 : 0)), meanDur: r3(rs.reduce((a, r) => a + r.g.dur / 60, 0) / rs.length) }]; }));

// ---------- C. site draft layer (pDraftA) vs pre-draft (pA) by days since 7.42
const sg = [...SITEG.values()].filter((x) => x.pDraftA != null && x.pA != null).map((x) => ({ ...x, y: x.winA ? 1 : 0, dsp: (x.t - P742) / DAY }));
const SB = { pre742: (x) => x.dsp < 0, d0_11: (x) => x.dsp >= 0 && x.dsp < 12, d12_25: (x) => x.dsp >= 12 };
const draft = Object.fromEntries(Object.entries(SB).map(([k, f]) => { const rs = sg.filter(f); return [k, { n: rs.length, hitPre: r3(rs.filter((r) => (r.pA >= 0.5) === (r.y === 1)).length / Math.max(1, rs.length)), hitDraft: r3(rs.filter((r) => (r.pDraftA >= 0.5) === (r.y === 1)).length / Math.max(1, rs.length)),
  dLogloss_draftMinusPre: boot(rs, (r) => LL(r.pDraftA, r.y) - LL(r.pA, r.y)), meanAbsShift: r3(rs.reduce((a, r) => a + Math.abs(r.pDraftA - r.pA), 0) / Math.max(1, rs.length)) }]; }));

// ---------- D. windows on fresh (as chosen in round 1)
const WINS = { last10: { n: 10 }, last30: { n: 30 }, last50: { n: 50 }, d90: { days: 90 }, hl60: { hl: 60 } };
const pick = (H, t, W) => { let h = H; if (W.days) h = h.filter((e) => e.t >= t - W.days * DAY); if (W.n) h = h.slice(-W.n); return h.map((e) => ({ e, w: W.hl ? Math.pow(0.5, (t - e.t) / (W.hl * DAY)) : 1 })); };
const wm = (xs, f) => { let s = 0, w = 0; for (const { e, w: ww } of xs) { const v = f(e); if (v == null) continue; s += ww * v; w += ww; } return w ? s / w : null; };
const MG = kg.filter((g) => g.hist[0].length >= 5 && g.hist[1].length >= 5);
const pred = Object.fromEntries(Object.entries(WINS).map(([wn, W]) => [wn, new Map(MG.map((g) => { const A = pick(g.hist[0], g.t, W), Bb = pick(g.hist[1], g.t, W); return [g.id, { tot: (wm(A, (e) => e.tot) + wm(Bb, (e) => e.tot)) / 2, dur: (wm(A, (e) => e.dur) + wm(Bb, (e) => e.dur)) / 2 }]; }))]));
const windows = {};
for (const k of ["post_d0_11", "fresh_d12_25"]) { const rs = MG.filter((g) => per(g) === k).map((g) => ({ g, sk: g.sk, tot: g.kills[0] + g.kills[1], dur: g.dur / 60 })); windows[k] = { n: rs.length };
  for (const wn of Object.keys(WINS)) { const P = pred[wn], R = pred.d90; windows[k][wn] = { totMAE: r3(rs.reduce((a, r) => a + Math.abs(P.get(r.g.id).tot - r.tot), 0) / rs.length), durMAE: r3(rs.reduce((a, r) => a + Math.abs(P.get(r.g.id).dur - r.dur), 0) / rs.length),
    dTotAE_vsD90: wn === "d90" ? null : boot(rs, (r) => Math.abs(P.get(r.g.id).tot - r.tot) - Math.abs(R.get(r.g.id).tot - r.tot)), dDurAE_vsD90: wn === "d90" ? null : boot(rs, (r) => Math.abs(P.get(r.g.id).dur - r.dur) - Math.abs(R.get(r.g.id).dur - r.dur)) }; } }

const OUT = { meta: { script: "scripts/dota2/bs2r2-d06-fresh.mjs", command: "node scripts/dota2/bs2r2-d06-fresh.mjs", localEnd: new Date(LOCAL_END * 1000).toISOString(), siteGamesAdded: extraG.length, siteGamesWithDraft: sg.length,
  periods: "pre30plus = Aug14..Oct19; pre30 = 30 d before 7.42; post_d0_11 = Nov18..Nov29 (local); fresh_d12_25 = site games Nov30..Dec13", note: "nothing re-chosen; round-1 choices confirmed on fresh only", bootstrap: "paired series-cluster 2000 reps seed 42" },
  patchShock, kills, draft, windows };
fs.writeFileSync(path.join(D, "bs2r2-d06-fresh.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify(OUT, null, 0));
