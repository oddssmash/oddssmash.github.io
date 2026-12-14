// RC-D4: game-by-game walk-forward replay of the Dota 2 window (2026-09-14 .. 2026-11-29), tier-1/tier-2 only.
// Read-only research script. Reads data/dota2/*.json and public-dota2/data/results.json. Writes data/dota2/rc-d4-replay.json.
// Ratings warm up on all older games (same as the live model), but every graded figure below comes from window games only.
// Re-implements the live model's replay (frozen params K=0.1, H=730, w=1, r0=0, kb=2, dw=0.25) without writing public data.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const shr = (w, n, k = 10) => (w + k / 2) / (n + k);

const G = rj(path.join(D, "matches.json")).matches.slice().sort((a, b) => a.t - b.t);
const LEAGUES = rj(path.join(D, "leagues.json"), {}), TEAMS = rj(path.join(D, "teams.json"), {});
const PATCHES = rj(path.join(D, "patches.json"), { patches: [] }).patches, PNOTES = rj(path.join(D, "patchnotes.json"), null);
const W0 = Date.parse("2026-09-14T00:00:00Z") / 1000, W1 = Date.parse("2026-11-30T00:00:00Z") / 1000, P742 = Date.parse("2026-11-18T08:00:00Z") / 1000;
const lname = (id) => LEAGUES[id]?.name || `league ${id}`, tname = (id) => TEAMS[id]?.name || `Team ${id}`;
const EXCL = /Streamers|Party To Play|互联网联赛|肛宝|护鼠宝|刀塔校运会|Ticu/i;
const T1RE = /(BLAST SLAM|^SLAM [IVX]+$|PGL Wallachia|DreamLeague Season|ESL One|The International 20|Esports World Cup 20|Riyadh|FISSURE Universe|FISSURE PLAYGROUND|FISSURE Special|PARI UNIVERSE by FISSURE|BetBoom Dacha|Clavision)/i;
const isT1 = (lgid) => { const n = lname(lgid); return T1RE.test(n) && !/qualif/i.test(n) && !/China Closed|Qualifier/i.test(n); };
const excluded = (lgid) => EXCL.test(lname(lgid));

// ---------- parse
for (const g of G) {
  g.pick = [[], []]; g.ban = [[], []];
  for (const x of g.dr ? g.dr.split(",") : []) { const p = x[0] === "p", s = +x[1], h = +x.slice(3); (p ? g.pick : g.ban)[s].push(h); }
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot, k, d, a, gpm] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero, k, d, a, gpm }); }
  if (g.pick[0].length !== 5) g.pick = [g.lines[0].map((l) => l.hero), g.lines[1].map((l) => l.hero)];
  g.acc = [g.lines[0].map((l) => l.acc), g.lines[1].map((l) => l.acc)];
  g.inW = g.t >= W0 && g.t < W1 && !excluded(g.lg); g.t1 = isT1(g.lg); g.ex = excluded(g.lg);
}
// series
const BO = { 0: 1, 1: 3, 2: 5, 3: 2 }, SER = new Map();
for (const g of G) { const k = g.sid ? `s${g.sid}` : `g${g.id}`; if (!SER.has(k)) SER.set(k, { key: k, games: [], bo: BO[g.st] ?? 1, lg: g.lg }); SER.get(k).games.push(g); }
const series = [...SER.values()].map((s) => {
  s.games.sort((a, b) => a.t - b.t); const A = s.games[0].r, B = s.games[0].d; s.a = A; s.b = B; s.t = s.games[0].t;
  if (s.games.some((g) => ![g.r, g.d].includes(A) || ![g.r, g.d].includes(B))) return null;
  const wa = s.games.filter((g) => (g.rw ? g.r : g.d) === A).length; s.score = [wa, s.games.length - wa];
  const need = s.bo === 2 ? 2 : Math.ceil(s.bo / 2); s.complete = s.bo === 2 ? s.games.length === 2 : Math.max(wa, s.games.length - wa) >= need;
  s.draw = s.bo === 2 && wa === 1 && s.games.length === 2;
  s.games.forEach((g, i) => { g.gnum = i + 1; g.prevA = i ? ((s.games[i - 1].rw ? s.games[i - 1].r : s.games[i - 1].d)) : null; g.ser = s; });
  return s;
}).filter(Boolean).sort((a, b) => a.t - b.t);
for (const g of G) if (!g.ser) { g.gnum = 1; g.prevA = null; }

// ---------- pass 0: draft logit and side logit per game, walk-forward (independent of rating settings)
function makeDraft(tau = 120 * DAY) {
  const H = new Map(), PR = new Map(), VS = new Map(); let clock = 0;
  const get = (M, k) => { let x = M.get(k); if (!x) M.set(k, (x = { n: 0, w: 0, t: clock })); const f = Math.exp(-(clock - x.t) / tau); x.n *= f; x.w *= f; x.t = clock; return x; };
  const peek = (M, k) => { const x = M.get(k); if (!x) return { n: 0, w: 0 }; const f = Math.exp(-(clock - x.t) / tau); return { n: x.n * f, w: x.w * f }; };
  const pk = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const logitOf = (rad, dire) => { let h = 0, c = 0;
    for (const x of rad) h += logit(shr(peek(H, x).w, peek(H, x).n, 20)); for (const x of dire) h -= logit(shr(peek(H, x).w, peek(H, x).n, 20));
    for (const [side, sg] of [[rad, 1], [dire, -1]]) for (let i = 0; i < side.length; i++) for (let j = i + 1; j < side.length; j++) { const s = peek(PR, pk(side[i], side[j])); c += sg * logit(shr(s.w, s.n, 30)); }
    for (const x of rad) for (const y of dire) { const s = peek(VS, `${x}>${y}`); c += logit(shr(s.w, s.n, 30)); }
    return h + 0.5 * c; };
  const learn = (g) => { clock = g.t; const [R, Dd] = g.pick, rw = g.rw;
    for (const [side, won] of [[R, rw], [Dd, 1 - rw]]) { for (const x of side) { const s = get(H, x); s.n++; s.w += won; } for (let i = 0; i < side.length; i++) for (let j = i + 1; j < side.length; j++) { const s = get(PR, pk(side[i], side[j])); s.n++; s.w += won; } }
    for (const x of R) for (const y of Dd) { const a = get(VS, `${x}>${y}`); a.n++; a.w += rw; const b = get(VS, `${y}>${x}`); b.n++; b.w += 1 - rw; } };
  const patchShift = (changed = {}) => { for (const M of [H]) for (const [k, x] of M) { const c = changed[k] || 0, f = c >= 5 ? 0.35 : c >= 1 ? 0.55 : 0.7; x.n *= f; x.w *= f; }
    for (const M of [PR, VS]) for (const [k, x] of M) { const ids = k.split(/[->]/).map(Number), c = Math.max(...ids.map((i) => changed[i] || 0)), f = c >= 5 ? 0.35 : c >= 1 ? 0.55 : 0.7; x.n *= f; x.w *= f; } };
  return { logitOf, learn, patchShift };
}
{
  const DR = makeDraft(), PQ = PATCHES.map((p) => ({ t: Date.parse(p.date) / 1000, changed: p.patch === PNOTES?.patch ? PNOTES.heroes : {} })).filter((p) => p.t > G[0].t);
  let side = { n: 40, w: 20.8 };
  for (const g of G) {
    g.sideL = logit(side.w / side.n);
    g.dl = g.pick[0].length === 5 && g.pick[1].length === 5 ? DR.logitOf(g.pick[0], g.pick[1]) : null;
    while (PQ.length && g.t >= PQ[0].t) DR.patchShift(PQ.shift().changed);
    side.n++; side.w += g.rw; if (g.pick[0].length === 5 && g.pick[1].length === 5) DR.learn(g);
  }
}

// ---------- context per game (independent of settings): usual five, team history size, weak-league share, chemistry
{
  const TH = new Map(); // team -> {games:[{acc,t1}], n}
  const th = (id) => { let x = TH.get(id); if (!x) TH.set(id, (x = { gl: [], n: 0, first: null })); return x; };
  for (const g of G) {
    g.ctx = [0, 1].map((s) => { const id = s ? g.d : g.r, T = th(id), last = T.gl.slice(-15), cnt = {};
      for (const e of last) for (const a of e.acc) cnt[a] = (cnt[a] || 0) + 1;
      const usual = new Set(Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a]) => +a));
      const acc = g.acc[s], stand = T.n >= 10 && acc.length === 5 ? acc.filter((a) => !usual.has(a)).length : 0;
      const l30 = T.gl.slice(-30), weak = l30.length ? l30.filter((e) => !e.t1).length / l30.length : null;
      const lastAcc = T.gl.at(-1)?.acc, chem = (() => { let c = 0; for (let i = T.gl.length - 1; i >= 0; i--) { const ov = T.gl[i].acc.filter((a) => acc.includes(a)).length; if (ov >= 4) c++; else break; } return c; })();
      return { n: T.n, stand, weak, chem, lastAcc, days: T.first ? (g.t - T.first) / DAY : 0 }; });
    for (const s of [0, 1]) { const T = th(s ? g.d : g.r); if (g.acc[s].length === 5) T.gl.push({ acc: g.acc[s], t1: g.t1 }); T.n++; T.first ??= g.t; if (T.gl.length > 40) T.gl.shift(); }
  }
}

// ---------- rating replay, parameterised for fixes
const BASE = { K: 0.1, H: 730, w: 1, r0: 0, kb: 2, dw: 0.25, sweepD: 0.07 };
function replay(P) {
  const TR = new Map(), PRt = new Map(), out = new Map(), ser = new Map();
  const decay = (x, t, r0) => { const f = Math.exp(-(t - x.last) / (P.H * DAY)); x.r = r0 + (x.r - r0) * f; x.last = t; };
  const team = (id, t) => { let x = TR.get(id); if (!x) TR.set(id, (x = { r: P.r0, n: 0, last: t, lineup: null })); decay(x, t, P.r0); return x; };
  const player = (acc, t, mate) => { let x = PRt.get(acc); if (!x) PRt.set(acc, (x = { r: P.newP != null ? P.newP + (P.newMate ? P.newMate * (mate ?? 0) : 0) : P.r0, n: 0, last: t })); decay(x, t, P.r0); return x; };
  const strength = (T, accs, t) => { if (!P.w || !accs || accs.length !== 5) return T.r; const known = accs.map((a) => PRt.get(a)).filter(Boolean), mate = known.length ? known.reduce((s, x) => s + x.r, 0) / known.length : 0;
    const pr = accs.reduce((a, acc) => a + player(acc, t, mate).r, 0) / 5; return (1 - P.w) * T.r + P.w * pr; };
  const PQ = PATCHES.map((p) => Date.parse(p.date) / 1000).filter((t) => t > G[0].t);
  const extra = (g) => { let e = 0; const [cR, cD] = g.ctx;
    if (P.standPen) e -= P.standPen * (cR.stand - cD.stand);
    if (P.tierC && cR.weak != null && cD.weak != null) e -= P.tierC * (cR.weak - cD.weak);
    if (P.newTeam) e -= P.newTeam * ((cR.n < 15 ? 1 : 0) - (cD.n < 15 ? 1 : 0));
    if (P.chem) e += P.chem * (Math.log1p(cR.chem) - Math.log1p(cD.chem));
    if (P.mom && g.prevA != null) e += P.mom * (g.prevA === g.r ? 1 : -1);
    return e; };
  for (const s of series) {
    if (s.games[0].inW && s.complete) { const A = team(s.a, s.t), B = team(s.b, s.t); ser.set(s.key, { ra: strength(A, A.lineup, s.t), rb: strength(B, B.lineup, s.t) }); }
    for (const g of s.games) {
      if (P.skipEx && g.ex) continue;
      while (PQ.length && g.t >= PQ[0]) { PQ.shift(); if (P.patchF) for (const x of PRt.values()) x.r = P.r0 + (x.r - P.r0) * P.patchF; }
      const R = team(g.r, g.t), Dd = team(g.d, g.t), [aR, aD] = g.acc;
      const sR = strength(R, aR.length === 5 ? aR : R.lineup, g.t), sD = strength(Dd, aD.length === 5 ? aD : Dd.lineup, g.t);
      let base = sR - sD + (P.noSide ? 0 : g.sideL) + extra(g);
      if (P.calA) base *= P.calA;
      if (P.patchShr && g.t >= P742 && g.t < P742 + 14 * DAY) base *= P.patchShr;
      const p = lg(base), pd = g.dl != null ? lg(base + P.dw * g.dl) : p, y = g.rw;
      if (g.inW) out.set(g.id, { p, pd, sR, sD, nR: R.n, nD: Dd.n });
      let K = P.K; if (P.kT2 && !g.t1) K *= P.kT2; if (P.kT1 && g.t1) K *= P.kT1;
      if (P.mov) { const gl = [...(g.ga || [])].reverse().find((v) => v != null); if (gl != null) K *= 1 + P.mov * (Math.min(1, Math.abs(gl) / 15000) - 0.5); }
      const KB = P.kb, err = y - p;
      R.r += K * (1 + KB / (1 + R.n / 10)) * err; Dd.r -= K * (1 + KB / (1 + Dd.n / 10)) * err; R.n++; Dd.n++;
      if (P.w) { const fr = (accs, sg, T) => { for (const acc of accs) { const x = player(acc, g.t); const boost = P.rosterK && T.lineup && !T.lineup.includes(acc) ? P.rosterK : 1; x.r += sg * K * boost * (1 + KB / (1 + x.n / 10)) * err; x.n++; } };
        fr(aR, 1, R); fr(aD, -1, Dd); }
      if (aR.length === 5) R.lineup = aR; if (aD.length === 5) Dd.lineup = aD;
    }
  }
  return { out, ser };
}

// ---------- series math (live model's carry-over d = 0.07)
function seriesP(p, bo, d) { const need = bo === 2 ? 2 : Math.ceil(bo / 2); let win = 0, draw = 0;
  const go = (a, b, last, pr) => { if (bo === 2 && a + b === 2) { if (a === 2) win += pr; else if (a === 1) draw += pr; return; } if (bo !== 2 && (a === need || b === need)) { if (a === need) win += pr; return; }
    const q = Math.min(0.99, Math.max(0.01, p + (last === 1 ? d : last === -1 ? -d : 0))); go(a + 1, b, 1, pr * q); go(a, b + 1, -1, pr * (1 - q)); };
  go(0, 0, 0, 1); return win + draw / 2; }

// ---------- window games (both teams warm: 8+ games, same as the live model's grading gate)
const WG = G.filter((g) => g.inW);
const WARM = 8;
const metrics = (rows, key = "p") => { const n = rows.length; if (!n) return { n: 0 }; let b = 0, ll = 0, hit = 0; for (const r of rows) { const p = Math.min(0.999, Math.max(0.001, r[key])); b += (p - r.y) ** 2; ll -= r.y ? Math.log(p) : Math.log(1 - p); if ((p >= 0.5) === (r.y === 1)) hit++; } return { n, brier: r4(b / n), logloss: r4(ll / n), hit: r3(hit / n) }; };
function rowsOf(R) { return WG.map((g) => { const o = R.out.get(g.id); if (!o || o.nR < WARM || o.nD < WARM) return null; return { g, y: g.rw, p: o.p, pd: o.pd, sR: o.sR, sD: o.sD }; }).filter(Boolean); }

const baseR = replay(BASE), BR = rowsOf(baseR);
const ts = BR.map((r) => r.g.t).sort((a, b) => a - b), CUT = ts[Math.floor(ts.length * 0.6)];
const old = (rows) => rows.filter((r) => r.g.t < CUT), neu = (rows) => rows.filter((r) => r.g.t >= CUT);

// ---------- 2. grading: games and series
const fav = (r) => (r.p >= 0.5 ? 1 : 0);
const gameSummary = { all: metrics(BR), allDraft: metrics(BR, "pd"), t1: metrics(BR.filter((r) => r.g.t1)), t2: metrics(BR.filter((r) => !r.g.t1)), skippedCold: WG.length - BR.length, windowGames: WG.length };
const SR = [];
for (const s of series) { const x = baseR.ser.get(s.key); if (!x || s.draw) continue; const g0 = s.games[0], o = baseR.out.get(g0.id); if (!o || o.nR < WARM || o.nD < WARM) continue;
  const pg = lg(x.ra - x.rb), p = seriesP(pg, s.bo, BASE.sweepD); SR.push({ s, p, y: s.score[0] > s.score[1] ? 1 : 0, bo: s.bo }); }
const seriesSummary = { all: metrics(SR), byBo: Object.fromEntries([1, 2, 3, 5].map((b) => [`bo${b}`, metrics(SR.filter((r) => r.bo === b))])) };
// published predictions (our site), same series where available
const PUB = rj(path.join(ROOT, "public-dota2", "data", "results.json"), []);
const pubNewer = fs.existsSync("G:/claude-work/oddssmash/pub/dota-results.json");
const pubRows = PUB.filter((x) => x.graded && !x.draw && !EXCL.test(x.league)).map((x) => ({ x, y: x.score[0] > x.score[1] ? 1 : 0, p: x.p, mine: SR.find((r) => r.s.key === x.id) })).filter((r) => r.p != null);
const pubBoth = pubRows.filter((r) => r.mine && r.mine.s.a === r.x.aId);
const published = { newerFileFound: pubNewer, gradedNonExcluded: metrics(pubRows), matchedToReplay: pubBoth.length, publishedOnMatched: metrics(pubBoth), replayOnMatched: metrics(pubBoth.map((r) => ({ p: r.mine.p, y: r.y }))),
  meanAbsDiffPublishedVsReplay: r3(pubBoth.reduce((t, r) => t + Math.abs(r.p - r.mine.p), 0) / Math.max(1, pubBoth.length)) };

// ---------- 3. miss causes (game level, pre-game favourite lost)
const tagsOf = (r) => { const g = r.g, f = fav(r), u = 1 - f, cF = g.ctx[f], cU = g.ctx[u], pf = f ? 1 - r.p : r.p, pdf = f ? 1 - r.pd : r.pd, T = [];
  // note: side index 0 = Radiant. f = 1 means favourite is Dire? fix: fav side = r.p >= 0.5 ? Radiant(0) : Dire(1)
  return T; };
const missRows = [];
for (const r of BR) {
  const fs_ = r.p >= 0.5 ? 0 : 1, us = 1 - fs_, won = (r.y === 1) === (fs_ === 0); if (won) continue;
  const g = r.g, cF = g.ctx[fs_], cU = g.ctx[us], pf = fs_ === 0 ? r.p : 1 - r.p, pdf = fs_ === 0 ? r.pd : 1 - r.pd;
  const T = [];
  if (cF.stand + cU.stand > 0) T.push("roster");
  if (cF.n < 15 || cU.n < 15 || cF.days < 30 || cU.days < 30) T.push("newTeam");
  if (cF.weak != null && cU.weak != null && cF.weak - cU.weak >= 0.4) T.push("tierMismatch");
  if (g.dl != null && (pdf < 0.5 || pf - pdf >= 0.08)) T.push("draftSwing");
  if (fs_ === 1 && pf < 0.55) T.push("side");
  if (g.t >= P742) T.push("patch742");
  const ga = (g.ga || []).slice(0, 2).map((v) => (v == null ? null : fs_ === 0 ? v : -v)); if (ga.some((v) => v != null && v >= 5000)) T.push("throw");
  missRows.push({ g, pf, pdf, T, primary: T[0] || "noVisibleCause", conf: pf >= 0.6 });
}
const ORDER = ["roster", "newTeam", "tierMismatch", "draftSwing", "side", "patch742", "throw", "noVisibleCause"];
const cnt = (rows, f) => Object.fromEntries(ORDER.map((k) => [k, rows.filter((m) => f(m, k)).length]));
// base rates: how often each tag fires on ALL graded games (so a tag's share of misses can be judged against how common it is)
const tagAll = (r) => { const fs_ = r.p >= 0.5 ? 0 : 1, us = 1 - fs_, g = r.g, cF = g.ctx[fs_], cU = g.ctx[us], pf = fs_ === 0 ? r.p : 1 - r.p, pdf = fs_ === 0 ? r.pd : 1 - r.pd, T = new Set();
  if (cF.stand + cU.stand > 0) T.add("roster"); if (cF.n < 15 || cU.n < 15 || cF.days < 30 || cU.days < 30) T.add("newTeam"); if (cF.weak != null && cU.weak != null && cF.weak - cU.weak >= 0.4) T.add("tierMismatch");
  if (g.dl != null && (pdf < 0.5 || pf - pdf >= 0.08)) T.add("draftSwing"); if (fs_ === 1 && pf < 0.55) T.add("side"); if (g.t >= P742) T.add("patch742");
  const ga = (g.ga || []).slice(0, 2).map((v) => (v == null ? null : fs_ === 0 ? v : -v)); if (ga.some((v) => v != null && v >= 5000)) T.add("throw"); return { T, pf, favWon: (r.y === 1) === (fs_ === 0) }; };
const tagRates = Object.fromEntries(ORDER.filter((k) => k !== "noVisibleCause").map((k) => { const rows = BR.map(tagAll).filter((x) => x.T.has(k)); return [k, { games: rows.length, favWinRate: r3(rows.filter((x) => x.favWon).length / Math.max(1, rows.length)), favMeanP: r3(rows.reduce((t, x) => t + x.pf, 0) / Math.max(1, rows.length)) }]; }));
const noTag = BR.map(tagAll).filter((x) => x.T.size === 0);
tagRates.none = { games: noTag.length, favWinRate: r3(noTag.filter((x) => x.favWon).length / Math.max(1, noTag.length)), favMeanP: r3(noTag.reduce((t, x) => t + x.pf, 0) / Math.max(1, noTag.length)) };
const misses = { total: missRows.length, confident60: missRows.filter((m) => m.conf).length, primary: cnt(missRows, (m, k) => m.primary === k), anyTag: cnt(missRows, (m, k) => k === "noVisibleCause" ? m.T.length === 0 : m.T.includes(k)),
  primaryConfident: cnt(missRows.filter((m) => m.conf), (m, k) => m.primary === k), tagBaseRates: tagRates,
  biggest: missRows.sort((a, b) => b.pf - a.pf).slice(0, 15).map((m) => ({ date: new Date(m.g.t * 1000).toISOString().slice(0, 10), league: lname(m.g.lg), fav: tname(m.pf === (m.g.ctx && m.pf) ? 0 : (m.g.rw ? m.g.d : m.g.r)), loser: tname(m.g.rw ? m.g.d : m.g.r), winner: tname(m.g.rw ? m.g.r : m.g.d), favP: r3(m.pf), favPostDraft: r3(m.pdf), tags: m.T })) };
for (const b of misses.biggest) delete b.fav;

// ---------- 4. rating drift: per team residual (actual - expected) in window; last 10 games per team
const TM = new Map();
for (const r of BR) for (const s of [0, 1]) { const id = s ? r.g.d : r.g.r, pe = s ? 1 - r.p : r.p, y = s ? 1 - r.y : r.y; let x = TM.get(id); if (!x) TM.set(id, (x = { id, rows: [] })); x.rows.push({ t: r.g.t, pe, y, str: s ? r.sD : r.sR, t1: r.g.t1 }); }
const teamRows = [...TM.values()].filter((x) => x.rows.length >= 15).map((x) => { const R = x.rows, n = R.length, h = Math.floor(n / 2), res = (a) => a.reduce((t, z) => t + z.y - z.pe, 0), l10 = R.slice(-10);
  return { team: tname(x.id), id: x.id, games: n, wins: R.filter((z) => z.y).length, expected: r3(R.reduce((t, z) => t + z.pe, 0)), residual: r3(res(R)), residualPerGame: r3(res(R) / n), firstHalfPerGame: r3(res(R.slice(0, h)) / h), secondHalfPerGame: r3(res(R.slice(h)) / (n - h)),
    last10: { wins: l10.filter((z) => z.y).length, expected: r3(l10.reduce((t, z) => t + z.pe, 0)), residual: r3(res(l10)) }, ratingStart: r3(R[0].str), ratingEnd: r3(R.at(-1).str), t1Share: r3(R.filter((z) => z.t1).length / n) }; });
const over = [...teamRows].sort((a, b) => a.residualPerGame - b.residualPerGame).slice(0, 10), under = [...teamRows].sort((a, b) => b.residualPerGame - a.residualPerGame).slice(0, 10);
// catch-up: across teams with |residual per game| >= 0.08 in first half, how much of it persists in the second half
const big = teamRows.filter((x) => Math.abs(x.firstHalfPerGame) >= 0.08);
const persist = big.length ? r3(big.reduce((t, x) => t + Math.sign(x.firstHalfPerGame) * x.secondHalfPerGame, 0) / big.reduce((t, x) => t + Math.abs(x.firstHalfPerGame), 0)) : null;
// tier inflation check: in cross-tier games (one team's last 30 games >= 70% outside tier-1, the other <= 40%)
const ct = BR.map((r) => { const [a, b] = r.g.ctx; if (a.weak == null || b.weak == null) return null; let ws = null; if (a.weak >= 0.7 && b.weak <= 0.4) ws = 0; else if (b.weak >= 0.7 && a.weak <= 0.4) ws = 1; if (ws == null) return null; return { pe: ws ? 1 - r.p : r.p, y: ws ? 1 - r.y : r.y }; }).filter(Boolean);
const drift = { teamsWith15: teamRows.length, overrated: over, underrated: under, catchUp: { teamsBigFirstHalf: big.length, shareOfFirstHalfErrorPersistingInSecondHalf: persist },
  crossTier: { games: ct.length, weakLeagueTeamExpectedWinRate: r3(ct.reduce((t, x) => t + x.pe, 0) / Math.max(1, ct.length)), weakLeagueTeamActualWinRate: r3(ct.reduce((t, x) => t + x.y, 0) / Math.max(1, ct.length)) },
  last10AllTeams: (() => { const L = teamRows.flatMap((x) => TM.get(x.id).rows.slice(-10)); return { rows: L.length, hit: r3(L.filter((z) => (z.pe >= 0.5) === (z.y === 1)).length / L.length), brier: r4(L.reduce((t, z) => t + (z.pe - z.y) ** 2, 0) / L.length) }; })() };

// ---------- 5. calibration
const band = (r) => { const q = Math.max(r.p, 1 - r.p); return q < 0.55 ? "50-55" : q < 0.6 ? "55-60" : q < 0.7 ? "60-70" : q < 0.8 ? "70-80" : "80+"; };
const calOf = (rows, keyf) => { const o = {}; for (const r of rows) (o[keyf(r)] ||= []).push(r); return Object.fromEntries(Object.entries(o).map(([k, R]) => [k, { ...metrics(R), favMeanP: r3(R.reduce((t, r) => t + Math.max(r.p, 1 - r.p), 0) / R.length), favWinRate: r3(R.filter((r) => (r.p >= 0.5) === (r.y === 1)).length / R.length) }])); };
const calibration = { byBand: calOf(BR, band), byBandPostDraft: calOf(BR.map((r) => ({ ...r, p: r.pd })), band), byLeague: calOf(BR, (r) => lname(r.g.lg)), byBo: calOf(BR, (r) => `bo${r.g.ser?.bo ?? 1}`), byGameNumber: calOf(BR, (r) => `game${Math.min(r.g.gnum, 4)}${r.g.gnum >= 4 ? "+" : ""}`), byTier: calOf(BR, (r) => (r.g.t1 ? "tier1" : "tier2")),
  seriesByBand: calOf(SR, band) };

// ---------- 6. fixes: pick setting on older 60% (log loss, pre-game; post-draft for dw), judge on newer 40%
const evalP = (P) => { const R = replay(P), rows = rowsOf(R); return { rows, old: metrics(old(rows)), oldD: metrics(old(rows), "pd"), neu: metrics(neu(rows)), neuD: metrics(neu(rows), "pd") }; };
const B = evalP(BASE);
const pairedSE = (a, b, key = "p") => { const m = new Map(a.map((r) => [r.g.id, r])), d = b.filter((r) => m.has(r.g.id)).map((r) => (r[key] - r.y) ** 2 - (m.get(r.g.id)[key] - r.y) ** 2); const n = d.length, mu = d.reduce((s, x) => s + x, 0) / n, sd = Math.sqrt(d.reduce((s, x) => s + (x - mu) ** 2, 0) / (n - 1)); return { n, dBrier: r4(mu), se: r4(sd / Math.sqrt(n)) }; };
const FIX = [
  ["rosterK: faster updates for players new to the lineup", "rosterK", [1.5, 2, 3]],
  ["newP: start rating for a never-seen player (logit)", "newP", [-0.2, -0.4, -0.6]],
  ["standPen: penalty per stand-in (not in usual five)", "standPen", [0.1, 0.2, 0.3]],
  ["kT2: K multiplier for games outside tier-1 leagues", "kT2", [0.5, 0.7, 1.3]],
  ["tierC: shrink by weak-league share (last 30 games)", "tierC", [0.2, 0.4, 0.6]],
  ["H: rating fade half-life days (recency)", "H", [120, 240, 365]],
  ["K: base update speed (recency)", "K", [0.07, 0.13, 0.16, 0.2]],
  ["patchF: shrink all player ratings at each patch", "patchF", [0.9, 0.8, 0.7]],
  ["patchShr: flatten chances 14 days after 7.42 (window-specific; selected on older = none)", "patchShr", [0.9, 0.8]],
  ["mom: series momentum (logit to last game winner)", "mom", [0.1, 0.2, 0.3]],
  ["kb: new-player K boost", "kb", [0, 4, 6]],
  ["calA: global logit scale", "calA", [0.8, 0.9, 1.1, 1.2]],
  ["skipEx: drop streamer/amateur games from learning", "skipEx", [true]],
  ["kT1: K multiplier for tier-1 games", "kT1", [1.3, 1.6]],
  ["chem: lineup chemistry (log games together)", "chem", [0.05, 0.1]],
  ["mov: margin-of-victory K scaling", "mov", [0.5, 1]],
  ["w: team-rating blend (w<1 adds team rating)", "w", [0.7, 0.85]],
  ["newTeam: penalty for team with <15 games", "newTeam", [0.1, 0.2]],
  ["noSide: drop side term", "noSide", [true]],
  ["dw: draft weight (post-draft chance)", "dw", [0, 0.15, 0.35, 0.5]],
  ["newMate: new player starts near teammates' mean (x factor)", "newMate", [0.5, 1]],
];
const fixes = [];
for (const [label, key, vals] of FIX) {
  const useD = key === "dw", met = useD ? "oldD" : "old", metN = useD ? "neuD" : "neu", kk = useD ? "pd" : "p";
  const tries = vals.map((v) => { const P = { ...BASE, [key]: v }; if (key === "newMate") P.newP = 0; const e = evalP(P); return { v, oldLL: e[met].logloss, oldBrier: e[met].brier, newLL: e[metN].logloss, newBrier: e[metN].brier, newHit: e[metN].hit, rows: e.rows }; });
  const pick = [...tries].sort((a, b) => a.oldLL - b.oldLL)[0], beatsOld = pick.oldLL < B[met].logloss;
  const se = pairedSE(neu(B.rows), neu(pick.rows), kk);
  fixes.push({ fix: label, key, chosen: beatsOld ? pick.v : "baseline", olderLL: { base: B[met].logloss, chosen: pick.oldLL }, newerLL: { base: B[metN].logloss, chosen: pick.newLL, delta: r4(pick.newLL - B[metN].logloss) },
    newerBrier: { base: B[metN].brier, chosen: pick.newBrier, delta: r4(pick.newBrier - B[metN].brier), pairedSE: se.se }, newerHit: { base: B[metN].hit, chosen: pick.newHit }, adoptedOnOlder: beatsOld,
    allValues: tries.map(({ rows, ...t }) => t), bestOnNewerValue: [...tries].sort((a, b) => a.newLL - b.newLL)[0].v });
}
// combined: every fix whose chosen value beat baseline on older, applied together (dw handled separately)
const comboP = { ...BASE }; for (const f of fixes) if (f.adoptedOnOlder && f.key !== "patchShr") { comboP[f.key] = f.chosen; if (f.key === "newMate") comboP.newP ??= 0; }
const C = evalP(comboP);
const combo = { params: comboP, older: C.old, newer: C.neu, newerPostDraft: C.neuD, base: { older: B.old, newer: B.neu, newerPostDraft: B.neuD }, pairedNewer: pairedSE(neu(B.rows), neu(C.rows)) };
// selection optimism: how much better the best-on-newer pick looks than the honest pick, summed over fixes
const optimism = fixes.map((f) => ({ key: f.key, honestNewLL: f.newerLL.chosen, bestNewLL: Math.min(...f.allValues.map((v) => v.newLL)) })).map((x) => ({ ...x, gap: r4(x.honestNewLL - x.bestNewLL) }));

const OUT = { meta: { script: "scripts/dota2/rc-d4-replay.mjs", window: "2026-09-14..2026-11-29", excludedLeagues: "regex " + EXCL.source, tier1Regex: T1RE.source + " (qualifiers excluded)", warmGate: WARM, baseParams: BASE,
  splitCut: new Date(CUT * 1000).toISOString(), olderGames: old(BR).length, newerGames: neu(BR).length, note: "ratings warm up on all games since 2024-09 (as the live model), but every graded figure is from window games only" },
  games: gameSummary, series: seriesSummary, published, misses, drift, calibration, fixes, combo, optimism };
fs.writeFileSync(path.join(D, "rc-d4-replay.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ games: gameSummary, series: seriesSummary.all, published, missesPrimary: misses.primary, anyTag: misses.anyTag, split: OUT.meta.splitCut, combo: { newer: combo.newer, base: combo.base.newer, paired: combo.pairedNewer } }, null, 1));
for (const f of fixes) console.log(f.key.padEnd(9), "chosen", String(f.chosen).padEnd(8), "oldLL", f.olderLL.base, "->", f.olderLL.chosen, "| newLL", f.newerLL.base, "->", f.newerLL.chosen, "dBrier", f.newerBrier.delta, "+-", f.newerBrier.pairedSE, "bestNew", f.bestOnNewerValue);
