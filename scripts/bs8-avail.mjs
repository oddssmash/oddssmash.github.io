// BRAINSTORMER 8: NBA AVAILABILITY (2026-12-14). Research only; writes data/bs8-avail.json. Never edits other files.
// Walk-forward replay of every box score in data/games (2025-26 warms up). Everything a row uses is built from games BEFORE it.
// "Absent" = a team regular (played for the team in its recent games) who does not play tonight (proxy for the pregame injury
// report). Selection: coefficients are chosen on the older 60% of 2026-27 regular-season dates (from 2026-10-20) and judged
// on the newer 40%. A second check replays the same frozen coefficients on 2025-26 (Dec-Apr) for a bigger, independent n.
// Usage: node scripts/bs8-avail.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");
const phi = (z) => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp((-z * z) / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };
const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null), r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const DAY = 864e5, dnum = (d) => Date.parse(d.slice(0, 10));
const posG = (p) => (/C/.test(p || "") ? "C" : /F/.test(p || "") ? "F" : "G");
const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && [2, 3, 5].includes(g.stype) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
const pbpOf = (id) => { try { const p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", `${id}.json`), "utf8")); return p.np ? null : p; } catch { return null; } };
const EVAL_START = "2026-10-20";
const evalDates = [...new Set(games.filter((g) => g.date >= EVAL_START && g.stype === 2).map((g) => g.date.slice(0, 10)))].sort();
const CUT = evalDates[Math.floor(evalDates.length * 0.6)];
const part = (g) => (g.stype !== 2 ? null : g.date >= EVAL_START ? (g.date.slice(0, 10) < CUT ? "select" : "test") : g.date >= "2025-12-01" ? "prior" : null);
const STATS = ["pts", "reb", "ast", "tpm"], RATE = ["pts", "reb", "ast", "tpm", "fga", "oreb", "dreb", "blk", "stl"];
const AL = [0.04, 0.07, 0.1]; // team-rating step sizes; a player's presence weight uses the same step
const gsOf = (p) => p.pts + 0.4 * p.fgm - 0.7 * p.fga - 0.4 * (p.fta - p.ftm) + 0.7 * p.oreb + 0.3 * p.dreb + p.stl + 0.7 * p.ast + 0.7 * p.blk - 0.4 * p.pf - p.to;
const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };

const P = new Map(), T = new Map(), L = { pts: 112, gs: 0.33, paint: 48, oreb: 11, rimA: 30, rimM: 0.65, allow: {} };
const team = (t) => T.get(t) || T.set(t, { R: AL.map(() => 0), O: 112, D: 112, n: 0, roster: new Map(), allow: {}, paintF: 48, paintA: 48, orebF: 11, orebA: 11, rimF: [20, 13], rimA: [20, 13], season: null }).get(t);
const gameRows = [], propRows = [], pairs = new Map(); // pairs: "i|j" -> {n, res:{pts,reb,ast,tpm,min}}

for (const g of games) {
  const pt = part(g), dd = dnum(g.date), playing = new Set(g.players.filter((p) => p.min > 0 && !p.dnp).map((p) => p.id)), teams = [g.home, g.away];
  for (const t of teams) { const s = team(t); if (s.season !== g.season) { if (s.season != null) s.R = s.R.map((r) => r * 0.6); s.season = g.season; } }
  // ---------- pre-game: roster entries with values
  const E = {}, ANCH = {}, REBT = {};
  for (const t of teams) {
    const s = team(t), ids = new Set([...s.roster.keys()].filter((id) => dd - s.roster.get(id) <= 45 * DAY)); for (const p of g.players) if (p.t === t && playing.has(p.id)) ids.add(p.id);
    E[t] = [];
    for (const id of ids) { const q = P.get(id); if (!q || q.n < 5) continue; const played = playing.has(id) ? 1 : 0, recent = dd - q.lastDate <= 10 * DAY && q.team === t;
      const pw = q.team === t ? q.pw : AL.map(() => 0), gsV = (q.gs - L.gs) * q.min, gsV7 = (q.gs - 0.7 * L.gs) * q.min;
      const on48 = q.onMin > 50 ? (q.onMar / q.onMin) * 48 : 0, off48 = q.offMin > 50 ? (q.offMar / q.offMin) * 48 : on48, diff = Math.max(-20, Math.min(20, on48 - off48));
      const oo = [300, 1000, 3000].map((K) => diff * (q.onMin / (q.onMin + K)) * (q.min / 48));
      const wo = q.woN ? -q.woRes / (q.woN + 8) : 0, onNet = Math.max(-15, Math.min(15, on48)) * (q.onMin / (q.onMin + 1000)) * (q.min / 48);
      E[t].push({ id, played, pw, recent, onNet, min: q.min, pos: q.pos, gsV, gsV7, oo, wo, r: q.r, blk: q.r.blk, reb: q.r.reb, n: q.n, back: 0 });
      if (!played && recent) q.missRun = (q.missRun || 0) + 1; }
    const regs = E[t].filter((e) => e.recent && e.min >= 20); let a = null, rb = null; for (const e of regs) { if (!a || e.blk > a.blk) a = e; if (!rb || e.reb > rb.reb) rb = e; }
    ANCH[t] = a && a.blk >= 0.035 && !a.played ? a : null; REBT[t] = rb && rb.reb >= 0.25 && !rb.played ? rb : null;
  }
  // per-team availability sums
  const S = {};
  for (const t of teams) { const e = E[t], aware = (f, ai) => e.reduce((s, x) => s + f(x) * ((x.pw[ai] ?? 0) - x.played), 0), naive = (f) => e.filter((x) => !x.played && x.recent).reduce((s, x) => s + f(x), 0);
    S[t] = { nOut: e.filter((x) => !x.played && x.recent && x.min >= 24).length, minOut: Math.min(0.4, e.filter((x) => !x.played && x.recent && x.min >= 20).reduce((s, x) => s + x.min, 0) / 240) };
    for (let ai = 0; ai < AL.length; ai++) { S[t]["gs" + ai] = aware((x) => x.gsV, ai); S[t]["gs7" + ai] = aware((x) => x.gsV7, ai); S[t]["min" + ai] = aware((x) => x.min / 48, ai); for (let k = 0; k < 3; k++) S[t]["oo" + k + "_" + ai] = aware((x) => x.oo[k], ai); S[t]["wo" + ai] = aware((x) => x.wo, ai); S[t]["on" + ai] = aware((x) => x.onNet, ai);
      S[t]["pts" + ai] = aware((x) => x.r.pts * x.min, ai); }
    S[t].gsN = naive((x) => x.gsV); S[t].minN = naive((x) => x.min / 48); S[t].oo1N = naive((x) => x.oo[1]); S[t].ptsN = naive((x) => x.r.pts * x.min);
  }
  const H = team(g.home), A = team(g.away), hs = g.hs, as = g.as, pbp = pbpOf(g.id);
  const tstat = (t, k) => Number(g.teams?.find((x) => String(x.id) === String(t))?.[k] ?? NaN);
  let rim = null; if (pbp?.shots) { rim = { [g.home]: [0, 0], [g.away]: [0, 0] }; for (const s of pbp.shots) { if (s[9] & 65536) continue; if (s[7] === 3 || s[6] > 4) continue; const sh = s[1] === 0 ? g.home : g.away; rim[sh][0]++; if (s[8]) rim[sh][1]++; } }
  const expPts = (o, d, home) => L.pts + (o.O - L.pts) + (d.D - L.pts) + (home ? 1.2 : -1.2);
  if (pt && H.n >= 5 && A.n >= 5) gameRows.push({ id: g.id, date: g.date, pt, R: AL.map((_, i) => [H.R[i], A.R[i]]), eh: expPts(H, A, 1), ea: expPts(A, H, 0), hs, as, h: S[g.home], a: S[g.away],
    anchH: ANCH[g.home] ? 1 : 0, anchA: ANCH[g.away] ? 1 : 0, rebH: REBT[g.home] ? 1 : 0, rebA: REBT[g.away] ? 1 : 0,
    paintH: tstat(g.home, "pointsInPaint"), paintA: tstat(g.away, "pointsInPaint"), orebH: tstat(g.home, "offensiveRebounds"), orebA: tstat(g.away, "offensiveRebounds"),
    expPaintH: H.paintF + A.paintA - L.paint, expPaintA: A.paintF + H.paintA - L.paint, expOrebH: H.orebF + A.orebA - L.oreb, expOrebA: A.orebF + H.orebA - L.oreb,
    rimH: rim?.[g.home], rimA: rim?.[g.away], expRimH: (H.rimF[1] / H.rimF[0] + A.rimA[1] / A.rimA[0]) / 2, expRimA: (A.rimF[1] / A.rimF[0] + H.rimA[1] / H.rimA[0]) / 2 });
  // ---------- player prop rows
  const baseMean = new Map();
  for (const pl of g.players) { if (!(pl.min > 0) || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue;
    const t = pl.t, o = t === g.home ? g.away : g.home, ot = team(o), roleMin = pl.st ? (q.sMin ?? q.min) : (q.bMin ?? q.min), minP = 0.5 * q.min + 0.5 * roleMin; if (minP < 12) continue;
    const opp = {}; for (const s of STATS) opp[s] = ot.n >= 5 && L.allow[s] ? Math.pow(ot.allow[s] / L.allow[s], 0.6) : 1;
    const home = t === g.home ? 1 : -1, mates = E[t].filter((e) => e.id !== pl.id), pg = posG(pl.pos), base = {};
    for (const s of STATS) base[s] = q.r[s] * minP * opp[s] * (1 + 0.012 * home);
    baseMean.set(pl.id, { base, minP });
    if (!pt) continue;
    const present = mates.filter((e) => e.played), fr = {}, frS = {}, sh = {}, shS = {}, frA = {}, pair = {}, pn = { n: 0 };
    for (const s of STATS) { const mine = q.r[s] * minP, tot = present.reduce((a, e) => a + e.r[s] * e.min, 0) + mine, totS = present.filter((e) => posG(e.pos) === pg).reduce((a, e) => a + e.r[s] * e.min, 0) + mine;
      sh[s] = tot > 0 ? mine / tot : 0; shS[s] = totS > 0 ? mine / totS : 0;
      fr[s] = mates.filter((e) => !e.played && e.recent).reduce((a, e) => a + e.r[s] * e.min, 0); frS[s] = mates.filter((e) => !e.played && e.recent && posG(e.pos) === pg).reduce((a, e) => a + e.r[s] * e.min, 0);
      frA[s] = mates.reduce((a, e) => a + e.r[s] * e.min * ((e.pw[1] ?? 0) - e.played), 0); pair[s] = 0; }
    pair.min = 0; for (const e of mates) { if (e.played || !e.recent || e.min < 20) continue; const pr = pairs.get(pl.id + "|" + e.id); if (!pr) continue; pn.n += pr.n; for (const s of [...STATS, "min"]) pair[s] += pr.res[s] / (pr.n + 4); }
    const frMinS = mates.filter((e) => !e.played && e.recent && posG(e.pos) === pg).reduce((a, e) => a + e.min, 0), samePresMin = present.filter((e) => posG(e.pos) === pg).reduce((a, e) => a + e.min, 0) + minP;
    const za = q.za, zs = za ? za.reduce((a, x) => a + x, 0) : 0, rimSh = zs > 5 ? za[0] / zs : 0;
    const avg10 = {}; for (const s of STATS) avg10[s] = q.last.slice(-10).reduce((a, x) => a + x[s], 0) / Math.min(10, q.last.length);
    propRows.push({ id: pl.id, n: pl.n, g: g.id, date: g.date, pt, base, minP, y: Object.fromEntries(STATS.map((s) => [s, pl[s]])), ymin: pl.min, avg10, miss: S[t].minOut, nOut: S[t].nOut, fr, frS, frA, sh, shS, pair, pairN: pn.n,
      frMinS, minShareS: minP / samePresMin, rim: rimSh, anch: ANCH[o] ? 1 : 0, oppReb: REBT[o] ? 1 : 0, oppGs: S[o].gs1, oppMiss: S[o].minOut, back: q.missRun >= 3 ? 1 : q.backIdx === 1 ? 2 : 0, mateBack: mates.some((e) => e.played && e.min >= 24 && P.get(e.id)?.missRun >= 3) ? 1 : 0, starter: pl.st ? 1 : 0 });
  }
  // ---------- updates after the game
  const gameMin = 48 + 5 * Math.max(0, (g.periods || 4) - 4), margin = { [g.home]: hs - as, [g.away]: as - hs };
  const exp1 = 2.2 + H.R[1] - A.R[1], res = { [g.home]: hs - as - exp1, [g.away]: -(hs - as - exp1) };
  for (let i = 0; i < AL.length; i++) { const err = hs - as - (2.2 + H.R[i] - A.R[i]); H.R[i] += AL[i] * err; A.R[i] -= AL[i] * err; }
  ew(H, "O", hs, 0.06); ew(H, "D", as, 0.06); ew(A, "O", as, 0.06); ew(A, "D", hs, 0.06); L.pts += 0.004 * ((hs + as) / 2 - L.pts);
  for (const [t, o] of [[g.home, g.away], [g.away, g.home]]) { const s = team(t), pf = tstat(t, "pointsInPaint"), of = tstat(t, "offensiveRebounds"), so = team(o);
    if (Number.isFinite(pf)) { ew(s, "paintF", pf, 0.07); ew(so, "paintA", pf, 0.07); L.paint += 0.004 * (pf - L.paint); }
    if (Number.isFinite(of)) { ew(s, "orebF", of, 0.07); ew(so, "orebA", of, 0.07); L.oreb += 0.004 * (of - L.oreb); }
    if (rim) { s.rimF = [s.rimF[0] * 0.93 + rim[t][0], s.rimF[1] * 0.93 + rim[t][1]]; so.rimA = [so.rimA[0] * 0.93 + rim[t][0], so.rimA[1] * 0.93 + rim[t][1]]; }
    s.n++; const tot = {}; for (const st of STATS) tot[st] = g.players.filter((p) => p.t === t && p.min > 0).reduce((a, p) => a + p[st], 0);
    for (const st of STATS) { ew(so.allow, st, tot[st], 0.08); L.allow[st] = L.allow[st] ? L.allow[st] + 0.002 * (tot[st] - L.allow[st]) : tot[st]; } }
  // with/without team residual and pair residuals
  for (const t of teams) for (const e of E[t]) { if (e.played || !e.recent || e.min < 15) continue; const q = P.get(e.id); q.woN = (q.woN || 0) * 0.98 + 1; q.woRes = (q.woRes || 0) * 0.98 + res[t]; }
  for (const pl of g.players) { const bm = baseMean.get(pl.id); if (!bm) continue; for (const e of E[pl.t]) { if (e.played || !e.recent || e.min < 20 || e.id === pl.id) continue; const k = pl.id + "|" + e.id, pr = pairs.get(k) || pairs.set(k, { n: 0, res: { pts: 0, reb: 0, ast: 0, tpm: 0, min: 0 } }).get(k);
    pr.n++; for (const s of STATS) pr.res[s] += pl[s] - bm.base[s]; pr.res.min += pl.min - bm.minP; } }
  // zones
  if (pbp?.shots) { const pz = new Map(); for (const s of pbp.shots) { if (s[9] & 65536) continue; const z = s[7] === 3 ? 3 : s[6] <= 4 ? 0 : s[6] <= 13 ? 1 : 2, k = String(s[0]); (pz.get(k) || pz.set(k, [0, 0, 0, 0]).get(k))[z]++; }
    for (const [id, a] of pz) { const q = P.get(id); if (q) q.za = (q.za || [0, 0, 0, 0]).map((v, z) => v * 0.9 + a[z]); } }
  let gsSum = 0, minSum = 0;
  for (const pl of g.players) { const t = pl.t, s = team(t);
    if (!(pl.min > 0) || pl.dnp) { const q = P.get(pl.id); if (q && q.team === t) q.pw = q.pw.map((w, i) => w + AL[i] * (0 - w)); continue; }
    const q = P.get(pl.id) || P.set(pl.id, { n: 0, r: {}, last: [], pw: AL.map(() => 0), onMar: 0, onMin: 0, offMar: 0, offMin: 0, gs: L.gs }).get(pl.id);
    if (q.team && q.team !== t) { q.onMar = q.onMin = q.offMar = q.offMin = 0; q.pw = AL.map(() => 0); q.woN = q.woRes = 0; T.get(q.team)?.roster.delete(pl.id); }
    if (q.lastDate && dd - q.lastDate > 120 * DAY) q.n = Math.min(q.n, 4);
    q.backIdx = q.missRun >= 3 ? 1 : 0; q.missRun = 0;
    const a = Math.max(0.06, 1 / (q.n + 2)); ew(q, "min", pl.min, 0.25); ew(q, pl.st ? "sMin" : "bMin", pl.min, 0.25);
    for (const st of RATE) ew(q.r, st, (pl[st] || 0) / Math.max(pl.min, 4), a); q.gs += a * (gsOf(pl) / Math.max(pl.min, 4) - q.gs);
    gsSum += gsOf(pl); minSum += pl.min;
    const m = Math.min(pl.min, gameMin - 0.1); q.onMar = q.onMar * 0.985 + (pl.pm || 0); q.onMin = q.onMin * 0.985 + m; q.offMar = q.offMar * 0.985 + (margin[t] - (pl.pm || 0)) * 1; q.offMin = q.offMin * 0.985 + (gameMin - m);
    q.pw = q.pw.map((w, i) => w + AL[i] * (1 - w)); q.last.push(Object.fromEntries(STATS.map((st) => [st, pl[st]]))); if (q.last.length > 20) q.last.shift();
    q.n++; q.team = t; q.lastDate = dd; q.pos = pl.pos; s.roster.set(pl.id, dd); }
  // absent regulars of each team also decay presence (players not in the box at all)
  for (const t of teams) for (const e of E[t]) if (!e.played) { const q = P.get(e.id); if (q && q.team === t && !g.players.some((p) => p.id === e.id)) q.pw = q.pw.map((w, i) => w + AL[i] * (0 - w)); }
  if (minSum) L.gs += 0.01 * (gsSum / minSum - L.gs);
}

// =============================================================== GAME-LEVEL EVALUATION (ML + totals)
const OUT = { made: new Date().toISOString(), cut: CUT, evalStart: EVAL_START, n: { games: { select: 0, test: 0, prior: 0 }, props: { select: 0, test: 0, prior: 0 } } };
for (const r of gameRows) OUT.n.games[r.pt]++; for (const r of propRows) OUT.n.props[r.pt]++;
function gameEval(rows, ai, sig, adjF, k) { let n = 0, br = 0, hit = 0, ll = 0, aN = 0, aBr = 0, aBr0 = 0, aHit = 0, aHit0 = 0;
  for (const r of rows) { const m0 = 2.2 + r.R[ai][0] - r.R[ai][1], adj = k ? k * adjF(r) : 0, m = m0 + adj, p = phi(m / sig), p0 = phi(m0 / sig), y = r.hs > r.as ? 1 : 0;
    n++; br += (p - y) ** 2; hit += (p >= 0.5) === (y === 1); ll -= Math.log(Math.max(1e-6, y ? p : 1 - p));
    if (Math.abs(adj) >= 1.5) { aN++; aBr += (p - y) ** 2; aBr0 += (p0 - y) ** 2; aHit += (p >= 0.5) === (y === 1); aHit0 += (p0 >= 0.5) === (y === 1); } }
  return { n, brier: br / n, hit: hit / n, logloss: ll / n, affected: { n: aN, brier: aBr / Math.max(1, aN), brierBase: aBr0 / Math.max(1, aN), hit: aHit / Math.max(1, aN), hitBase: aHit0 / Math.max(1, aN) } }; }
const sel = gameRows.filter((r) => r.pt === "select"), tst = gameRows.filter((r) => r.pt === "test"), pri = gameRows.filter((r) => r.pt === "prior");
// base: pick rating step and sigma on select
let BASE = null; for (let ai = 0; ai < AL.length; ai++) for (let sig = 10; sig <= 24; sig += 0.5) { const e = gameEval(sel, ai, sig, () => 0, 0); if (!BASE || e.brier < BASE.brier) BASE = { ai, sig, brier: e.brier }; }
const ai = BASE.ai, sig = BASE.sig;
const fmtG = (e) => ({ n: e.n, brier: r4(e.brier), hit: r4(e.hit), logloss: r4(e.logloss), affected: { n: e.affected.n, brier: r4(e.affected.brier), brierBase: r4(e.affected.brierBase), hit: r4(e.affected.hit), hitBase: r4(e.affected.hitBase) } });
OUT.ml = { base: { ratingStep: AL[ai], sigma: sig, select: fmtG(gameEval(sel, ai, sig, () => 0, 0)), test: fmtG(gameEval(tst, ai, sig, () => 0, 0)), prior: fmtG(gameEval(pri, ai, sig, () => 0, 0)) }, signals: {} };
const KS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20];
const ML_SIG = {
  "G1_minutes_aware": (r) => -(r.h["min" + ai] - r.a["min" + ai]),
  "G2_gamescore_aware": (r) => -(r.h["gs" + ai] - r.a["gs" + ai]),
  "G3_gamescore_repl70_aware": (r) => -(r.h["gs7" + ai] - r.a["gs7" + ai]),
  "G4_onoff_K300_aware": (r) => -(r.h["oo0_" + ai] - r.a["oo0_" + ai]),
  "G5_onoff_K1000_aware": (r) => -(r.h["oo1_" + ai] - r.a["oo1_" + ai]),
  "G6_onoff_K3000_aware": (r) => -(r.h["oo2_" + ai] - r.a["oo2_" + ai]),
  "G7_withWithout_aware": (r) => -(r.h["wo" + ai] - r.a["wo" + ai]),
  "G8_gamescore_naive_absentOnly": (r) => -(r.h.gsN - r.a.gsN),
  "G9_minutes_naive_prod_style": (r) => -(r.h.minN - r.a.minN),
  "G10_onoffK1000_naive": (r) => -(r.h.oo1N - r.a.oo1N),
  "G11_blend_gs+onoff": (r) => -(0.5 * (r.h["gs" + ai] - r.a["gs" + ai]) + 0.5 * 3 * (r.h["oo1_" + ai] - r.a["oo1_" + ai])),
  "G14_minutes_x_onCourtNet_aware": (r) => -(r.h["on" + ai] - r.a["on" + ai]),
  "G12_gs_aware_multiOut_x1.25perExtra": (r) => -(r.h["gs" + ai] * (1 + 0.25 * Math.max(0, r.h.nOut - 1)) - r.a["gs" + ai] * (1 + 0.25 * Math.max(0, r.a.nOut - 1))),
  "G13_gs_aware_multiOut_x0.8perExtra": (r) => -(r.h["gs" + ai] * Math.pow(0.8, Math.max(0, r.h.nOut - 1)) - r.a["gs" + ai] * Math.pow(0.8, Math.max(0, r.a.nOut - 1))),
};
for (const [nm, f] of Object.entries(ML_SIG)) { let best = { k: 0, b: Infinity }; for (const k of KS) { const b = gameEval(sel, ai, sig, f, k).brier; if (b < best.b - 1e-9) best = { k, b }; }
  OUT.ml.signals[nm] = { k: best.k, select: fmtG(gameEval(sel, ai, sig, f, best.k)), test: fmtG(gameEval(tst, ai, sig, f, best.k)), prior: fmtG(gameEval(pri, ai, sig, f, best.k)) }; }
// fixed-k sanity (k=1 on game-score: 1 point of margin per point of game score lost)
OUT.ml.gamescoreAware_k1 = { test: fmtG(gameEval(tst, ai, sig, ML_SIG.G2_gamescore_aware, 1)), prior: fmtG(gameEval(pri, ai, sig, ML_SIG.G2_gamescore_aware, 1)) };

// ---- increment over PRODUCTION: data/picks-ledger.json mainGraded holds the live model's pregame pHome; add the frozen
// game-score signal (k chosen above on our own select set, not re-tuned) and compare.
{ const phiInv = (p) => { let lo = -8, hi = 8; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (phi(m) < p) lo = m; else hi = m; } return (lo + hi) / 2; };
  let LED = {}; try { LED = JSON.parse(fs.readFileSync(path.join(DATA, "picks-ledger.json"), "utf8")).mainGraded || {}; } catch {}
  const k = OUT.ml.signals.G2_gamescore_aware.k, byId = new Map(gameRows.map((r) => [r.id, r])), acc = { n: 0, b0: 0, b1: 0, h0: 0, h1: 0, aN: 0, aB0: 0, aB1: 0, aH0: 0, aH1: 0 };
  for (const [id, m] of Object.entries(LED)) { const r = byId.get(id), p0 = m?.proj?.pHome; if (!r || !Number.isFinite(p0) || !Number.isFinite(m.hs)) continue; const adj = k * ML_SIG.G2_gamescore_aware(r), p1 = phi(phiInv(Math.min(0.995, Math.max(0.005, p0))) + adj / sig), y = m.hs > m.as ? 1 : 0;
    acc.n++; acc.b0 += (p0 - y) ** 2; acc.b1 += (p1 - y) ** 2; acc.h0 += (p0 >= 0.5) === (y === 1); acc.h1 += (p1 >= 0.5) === (y === 1);
    if (Math.abs(adj) >= 1.5) { acc.aN++; acc.aB0 += (p0 - y) ** 2; acc.aB1 += (p1 - y) ** 2; acc.aH0 += (p0 >= 0.5) === (y === 1); acc.aH1 += (p1 >= 0.5) === (y === 1); } }
  OUT.ml.overProduction = { k, n: acc.n, brierProd: r4(acc.b0 / acc.n), brierProdPlus: r4(acc.b1 / acc.n), hitProd: r4(acc.h0 / acc.n), hitProdPlus: r4(acc.h1 / acc.n), affected: { n: acc.aN, brierProd: r4(acc.aB0 / Math.max(1, acc.aN)), brierProdPlus: r4(acc.aB1 / Math.max(1, acc.aN)), hitProd: r4(acc.aH0 / Math.max(1, acc.aN)), hitProdPlus: r4(acc.aH1 / Math.max(1, acc.aN)) } }; }

// ---- totals: team points = expected + a*own value lost + b*opp value lost + c*opp anchor out
function ptsEval(rows, a, b, c, f) { let n = 0, se = 0, se0 = 0, tse = 0, tse0 = 0; for (const r of rows) for (const side of ["h", "a"]) { const o = side === "h" ? "a" : "h", e0 = side === "h" ? r.eh : r.ea, y = side === "h" ? r.hs : r.as;
  const e = e0 - a * f(r[side]) + b * f(r[o]) + c * (side === "h" ? r.anchA : r.anchH); n++; se += (y - e) ** 2; se0 += (y - e0) ** 2; }
  for (const r of rows) { const t0 = r.eh + r.ea, t = t0 - a * (f(r.h) + f(r.a)) + b * (f(r.h) + f(r.a)) + c * (r.anchA + r.anchH); tse += (r.hs + r.as - t) ** 2; tse0 += (r.hs + r.as - t0) ** 2; }
  return { teamN: n, teamRmse: Math.sqrt(se / n), teamRmseBase: Math.sqrt(se0 / n), totalRmse: Math.sqrt(tse / rows.length), totalRmseBase: Math.sqrt(tse0 / rows.length) }; }
OUT.totals = {};
for (const [nm, f] of Object.entries({ gsAware: (s) => s["gs" + ai], ptsAware: (s) => s["pts" + ai], ptsNaive: (s) => s.ptsN })) {
  let best = null; for (const a of [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1]) for (const b of [-0.4, -0.2, 0, 0.1, 0.2, 0.3, 0.5]) for (const c of [0, 1, 2, 3]) { const e = ptsEval(sel, a, b, c, f); if (!best || e.teamRmse < best.e.teamRmse) best = { a, b, c, e }; }
  const fm = (e) => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, r4(v)]));
  OUT.totals[nm] = { a_ownLost: best.a, b_oppLost: best.b, c_oppAnchorOut: best.c, select: fm(best.e), test: fm(ptsEval(tst, best.a, best.b, best.c, f)), prior: fm(ptsEval(pri, best.a, best.b, best.c, f)) }; }

// ---- defensive anchor out (Hartenstein-style): raw residuals of the team FACING the missing anchor
function anchorBlock(rows, flagKey) { const acc = { out: [], in: [] }; for (const r of rows) for (const side of ["h", "a"]) { const o = side === "h" ? "A" : "H", S = side === "h" ? "H" : "A", flag = r[flagKey + o];
  const pts = (side === "h" ? r.hs - r.eh : r.as - r.ea), paint = r["paint" + S] - r["expPaint" + S], oreb = r["oreb" + S] - r["expOreb" + S], rm = r["rim" + S], rimRes = rm && rm[0] ? rm[1] / rm[0] - r["expRim" + S] : null, rimAtt = rm ? rm[0] : null;
  (flag ? acc.out : acc.in).push({ pts, paint, oreb, rimRes, rimAtt }); }
  const st = (arr, k) => { const v = arr.map((x) => x[k]).filter(Number.isFinite), m = v.reduce((a, x) => a + x, 0) / Math.max(1, v.length), sd = Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, v.length - 1)); return { n: v.length, mean: r2(k === "rimRes" ? m * 100 : m), se: r2((k === "rimRes" ? 100 : 1) * sd / Math.sqrt(Math.max(1, v.length))) }; };
  const o = {}; for (const k of ["pts", "paint", "oreb", "rimRes", "rimAtt"]) o[k] = { whenOut: st(acc.out, k), otherwise: st(acc.in, k), diff: r2(st(acc.out, k).mean - st(acc.in, k).mean) }; return o; }
OUT.anchorOut = { note: "team facing an opponent whose top blocks-per-minute regular (20+ min, 0.035+ blk/min) sits; pts/paint/oreb in points vs walk-forward expectation, rimRes in FG% points at 0-4 ft vs expectation", evalSeason: anchorBlock([...sel, ...tst], "anch"), prior2025_26: anchorBlock(pri, "anch") };
OUT.topRebounderOut = { evalSeason: anchorBlock([...sel, ...tst], "reb"), prior2025_26: anchorBlock(pri, "reb") };

// =============================================================== PROPS
function pOver(mean, line, disp) { const k = Math.floor(line); if (mean <= 0) return 0; let cdf = 0; if (!disp) { let pk = Math.exp(-mean); for (let i = 0; i <= k; i++) { cdf += pk; pk *= mean / (i + 1); } }
  else { const r = 1 / disp, p = r / (r + mean); let pk = Math.pow(p, r); for (let i = 0; i <= k; i++) { cdf += pk; pk *= ((i + r) / (i + 1)) * (1 - p); } } return Math.min(1, Math.max(0, 1 - cdf)); }
const pSel = propRows.filter((r) => r.pt === "select"), pTst = propRows.filter((r) => r.pt === "test"), pPri = propRows.filter((r) => r.pt === "prior");
const DISP = {}; for (const s of STATS) { let num = 0, den = 0; for (const r of pSel) { const m = r.base[s]; if (m < 0.3) continue; num += (r.y[s] - m) ** 2 - m; den += m * m; } DISP[s] = Math.max(0, num / den); }
const lineOf = (r, s) => (s !== "pts" && r.avg10[s] < (s === "tpm" ? 0.8 : 1.5) ? null : Math.floor(r.avg10[s]) + 0.5);
function propEval(rows, s, meanF, k, affF) { let n = 0, br = 0, c = 0, ch = 0, aN = 0, aBr = 0, aBr0 = 0, aC = 0, aCh = 0, aC0 = 0, aCh0 = 0, ar = 0, ae = 0, ae0 = 0;
  for (const r of rows) { const line = lineOf(r, s); if (line == null) continue; const m0 = r.base[s], m = Math.max(0.05, meanF(r, s, k)), p = pOver(m, line, DISP[s]), p0 = pOver(m0, line, DISP[s]), y = r.y[s] > line ? 1 : 0;
    n++; br += (p - y) ** 2; if (Math.max(p, 1 - p) >= 0.6) { c++; ch += (p >= 0.5) === (y === 1); }
    if (affF(r, s)) { aN++; aBr += (p - y) ** 2; aBr0 += (p0 - y) ** 2; ar += r.y[s]; ae += m; ae0 += m0; if (Math.max(p, 1 - p) >= 0.6) { aC++; aCh += (p >= 0.5) === (y === 1); } if (Math.max(p0, 1 - p0) >= 0.6) { aC0++; aCh0 += (p0 >= 0.5) === (y === 1); } } }
  return { n, brier: br / n, calls60: c, hit60: ch / Math.max(1, c), affected: { n: aN, brier: aBr / Math.max(1, aN), brierBase: aBr0 / Math.max(1, aN), calls60: aC, hit60: aCh / Math.max(1, aC), calls60Base: aC0, hit60Base: aCh0 / Math.max(1, aC0), actualOverBase: ar / Math.max(1e-9, ae0), actualOverModel: ar / Math.max(1e-9, ae) } }; }
const fmtP = (e) => ({ n: e.n, brier: r4(e.brier), calls60: e.calls60, hit60: r4(e.hit60), affected: Object.fromEntries(Object.entries(e.affected).map(([k, v]) => [k, Number.isInteger(v) ? v : r4(v)])) });
const PK = [0, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5];
const PROP_SIG = {
  P0_prod_teammatesOutMinutes_x0_5: { f: (r, s, k) => r.base[s] * (1 + k * r.miss), fixedK: 0.5, aff: (r) => r.miss > 0 },
  P1_teammatesOutMinutes_fitted: { f: (r, s, k) => r.base[s] * (1 + k * r.miss), aff: (r) => r.miss > 0 },
  P2_usage_share_all: { f: (r, s, k) => r.base[s] + k * r.fr[s] * r.sh[s], aff: (r, s) => r.fr[s] > 0 },
  P3_usage_share_samePosition: { f: (r, s, k) => r.base[s] + k * r.frS[s] * r.shS[s], aff: (r, s) => r.frS[s] > 0 },
  P4_usage_share_presenceAware: { f: (r, s, k) => r.base[s] + k * r.frA[s] * r.sh[s], aff: (r, s) => Math.abs(r.frA[s] * r.sh[s]) > 0.2 },
  P5_samePosition_minutes_redistribution: { f: (r, s, k) => r.base[s] * Math.min(40, r.minP + k * r.frMinS * r.minShareS) / r.minP, aff: (r) => r.frMinS > 0 },
  P6_pair_history_withoutHim: { f: (r, s, k) => r.base[s] + k * r.pair[s], aff: (r) => r.pairN > 0 },
  P7_oppAnchorOut_rimWeighted: { f: (r, s, k) => r.base[s] * (r.anch && (s === "pts" || s === "reb") ? 1 + k * (s === "pts" ? 0.15 * r.rim : 0.04) : 1), aff: (r, s) => r.anch && (s === "pts" || s === "reb") },
  P8_oppTopRebounderOut: { f: (r, s, k) => r.base[s] * (r.oppReb && s === "reb" ? 1 + 0.05 * k : 1), aff: (r, s) => r.oppReb && s === "reb" },
  P9_oppValueOut_gamescore: { f: (r, s, k) => r.base[s] * (1 + 0.005 * k * r.oppGs), aff: (r) => Math.abs(r.oppGs) >= 2 },
  P10_multipleOut_convex: { f: (r, s, k) => r.base[s] * (1 + 0.5 * r.miss + 0.1 * k * Math.max(0, r.nOut - 1) * r.miss), aff: (r) => r.nOut >= 2 },
  P11_returning_firstTwoGames_minutesCut: { f: (r, s, k) => r.base[s] * (r.back ? 1 - 0.05 * k : 1), aff: (r) => r.back > 0 },
  P12_teammateReturning_usageDown: { f: (r, s, k) => r.base[s] * (r.mateBack ? 1 - 0.03 * k : 1), aff: (r) => r.mateBack > 0 },
  P13_oppMissingMinutes: { f: (r, s, k) => r.base[s] * (1 + 0.2 * k * r.oppMiss), aff: (r) => r.oppMiss > 0 },
};
OUT.props = { dispersion: Object.fromEntries(STATS.map((s) => [s, r4(DISP[s])])), base: {}, signals: {} };
for (const s of STATS) OUT.props.base[s] = { test: fmtP(propEval(pTst, s, (r) => r.base[s], 0, () => false)), prior: fmtP(propEval(pPri, s, (r) => r.base[s], 0, () => false)) };
for (const [nm, S] of Object.entries(PROP_SIG)) { OUT.props.signals[nm] = {};
  for (const s of STATS) { let k = S.fixedK; if (k == null) { let best = { k: 0, b: Infinity }; for (const kk of [...PK, -0.5, -1]) { const b = propEval(pSel, s, S.f, kk, () => false).brier; if (b < best.b - 1e-9) best = { k: kk, b }; } k = best.k; }
    OUT.props.signals[nm][s] = { k, test: fmtP(propEval(pTst, s, S.f, k, S.aff)), prior: fmtP(propEval(pPri, s, S.f, k, S.aff)) }; } }
// combined props formula: presence-aware usage (P4) x returning-player cut (P11) x teammate-returning cut (P12), each k as fitted alone
{ OUT.props.combined = {}; for (const s of STATS) { const k4 = OUT.props.signals.P4_usage_share_presenceAware[s].k, k11 = OUT.props.signals.P11_returning_firstTwoGames_minutesCut[s].k, k12 = OUT.props.signals.P12_teammateReturning_usageDown[s].k;
  const f = (r, st) => (r.base[st] + k4 * r.frA[st] * r.sh[st]) * (r.back ? 1 - 0.05 * k11 : 1) * (r.mateBack ? 1 - 0.03 * k12 : 1);
  OUT.props.combined[s] = { k4, k11, k12, test: fmtP(propEval(pTst, s, f, 0, () => false)), prior: fmtP(propEval(pPri, s, f, 0, () => false)), prodTest: fmtP(propEval(pTst, s, PROP_SIG.P0_prod_teammatesOutMinutes_x0_5.f, 0.5, () => false)) }; } }
// returning players: minutes only (raw, no fit): actual / projected minutes in game 1 and 2 back after 3+ missed team games
OUT.returning = {}; for (const [nm, rows] of [["evalSeason", [...pSel, ...pTst]], ["prior2025_26", pPri]]) for (const b of [1, 2, 0]) { const xs = rows.filter((r) => r.back === b); OUT.returning[nm + "_back" + b] = { n: xs.length, minActualOverProj: r4(xs.reduce((a, r) => a + r.ymin, 0) / xs.reduce((a, r) => a + r.minP, 0)), ptsActualOverBase: r4(xs.reduce((a, r) => a + r.y.pts, 0) / xs.reduce((a, r) => a + r.base.pts, 0)) }; }
// Hartenstein-style at player level: rim scorers (35%+ of shots at 0-4 ft) vs opponent anchor out, raw actual/base
OUT.rimScorers = {}; for (const [nm, rows] of [["evalSeason", [...pSel, ...pTst]], ["test", pTst], ["prior2025_26", pPri]]) for (const [lab, f] of [["anchorOut", (r) => r.anch], ["anchorIn", (r) => !r.anch]]) { const xs = rows.filter((r) => r.rim >= 0.35 && f(r));
  OUT.rimScorers[nm + "_" + lab] = { n: xs.length, ptsActualOverBase: r4(xs.reduce((a, r) => a + r.y.pts, 0) / xs.reduce((a, r) => a + r.base.pts, 0)), rebActualOverBase: r4(xs.reduce((a, r) => a + r.y.reb, 0) / xs.reduce((a, r) => a + r.base.reb, 0)) }; }
for (const [nm, rows] of [["evalSeason", [...pSel, ...pTst]], ["prior2025_26", pPri]]) for (const [lab, f] of [["anchorOut", (r) => r.anch], ["anchorIn", (r) => !r.anch]]) { const xs = rows.filter((r) => f(r));
  OUT.rimScorers["allPlayers_" + nm + "_" + lab] = { n: xs.length, ptsActualOverBase: r4(xs.reduce((a, r) => a + r.y.pts, 0) / xs.reduce((a, r) => a + r.base.pts, 0)) }; }
fs.writeFileSync(path.join(DATA, "bs8-avail.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ cut: CUT, n: OUT.n, base: OUT.ml.base }, null, 0));
for (const [k, v] of Object.entries(OUT.ml.signals)) console.log("ML", k, "k", v.k, "test", v.test.brier, v.test.hit, "aff", JSON.stringify(v.test.affected), "prior", v.prior.brier, v.prior.hit);
console.log("ML base test", OUT.ml.base.test.brier, OUT.ml.base.test.hit, "prior", OUT.ml.base.prior.brier, OUT.ml.base.prior.hit);
console.log("TOTALS", JSON.stringify(OUT.totals));
console.log("ANCHOR", JSON.stringify(OUT.anchorOut)); console.log("REBOUNDER", JSON.stringify(OUT.topRebounderOut));
for (const s of STATS) console.log("PROPS base", s, JSON.stringify(OUT.props.base[s]));
for (const [k, v] of Object.entries(OUT.props.signals)) for (const s of STATS) console.log("P", k, s, "k", v[s].k, "test", v[s].test.brier, v[s].test.hit60, "aff", JSON.stringify(v[s].test.affected), "| prior", v[s].prior.brier, "aff", v[s].prior.affected.n, v[s].prior.affected.brier, v[s].prior.affected.brierBase);
console.log("PRODINC", JSON.stringify(OUT.ml.overProduction)); console.log("COMBINED", JSON.stringify(OUT.props.combined)); console.log("RETURNING", JSON.stringify(OUT.returning)); console.log("RIM", JSON.stringify(OUT.rimScorers));
