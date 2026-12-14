// t70-nba-lib: shared walk-forward state, formulas, candidate features and portfolio rule logic for the T70 pick portfolio.
// Everything a pick uses is built from box scores played BEFORE that game. Sportsbook lines/odds are never model inputs:
// a line only says which outcome is graded (and the prop/spread gap is ours vs that line, used as a filter, never to move our numbers).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// repo root from this file's place (works on the PC and on the GitHub runner); the long mainline log copy lives on G: locally
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const LOGF = process.env.ML_LOG || "G:/claude-work/oddssmash/pub/nba-mainline-log.json";
export const RULESF = path.join(ROOT, "data", "t70-nba-portfolio.json");
export const rd = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
export const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
export const phi = (z) => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };
export const sig = (x) => 1 / (1 + Math.exp(-x));
export const logit = (p) => { const q = Math.min(0.995, Math.max(0.005, p)); return Math.log(q / (1 - q)); };
export const STATS = ["pts", "reb", "ast", "tpm"];
const DAY = 864e5, dn = (d) => Date.parse(d.slice(0, 10));

export function loadGames() {
  const GD = path.join(ROOT, "data", "games");
  return fs.readdirSync(GD).map((f) => { try { return rd(path.join(GD, f)); } catch { return null; } })
    .filter((g) => g && g.completed && g.players?.length && [2, 3, 5].includes(g.stype)).sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
}

// ---------- negative binomial helpers (from rc-n2-audit / bs5-ast3)
export function pOver(mean, line, disp) { const k = Math.floor(line); if (mean <= 0) return 0; let cdf = 0; const r = 1 / Math.max(disp, 1e-6), pp = r / (r + mean); let pk = Math.pow(pp, r);
  for (let i = 0; i <= k; i++) { cdf += pk; pk *= ((i + r) / (i + 1)) * (1 - pp); } return Math.min(1, Math.max(0, 1 - cdf)); }
export function implied(pOv, line, disp) { let lo = 0.01, hi = 120; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (pOver(m, line, disp) < pOv) lo = m; else hi = m; } return (lo + hi) / 2; }

// ---------- EW team rating (from brainstorm-lines-a ewState, a=.03 c=.7)
function ewState(a, c) { const S = new Map(), LG = { p: 113 }; let season = null; const st = (t) => S.get(t) || S.set(t, { o: 0, d: 0, sm: 0, sn: 0 }).get(t);
  return { feat(seasonOf, h, aw) { if (seasonOf !== season) { season = seasonOf; for (const x of S.values()) { x.o *= c; x.d *= c; x.sm = 0; x.sn = 0; } }
      const H = st(h), A = st(aw), sm = (X) => (X.sn ? (X.sm / X.sn) * X.sn / (X.sn + 5) + (X.o - X.d) * 5 / (X.sn + 5) : X.o - X.d); return { smH: sm(H), smA: sm(A) }; },
    up(h, aw, hs, as) { const H = st(h), A = st(aw), mg = hs - as; const u = (X, f, al, m) => { X.o += a * (f - LG.p - X.o); X.d += a * (al - LG.p - X.d); X.sm += m; X.sn++; };
      u(H, hs, as, mg); u(A, as, hs, -mg); LG.p += 0.01 * ((hs + as) / 2 - LG.p); } }; }
const gsOf = (p) => p.pts + 0.4 * p.fgm - 0.7 * p.fga - 0.4 * (p.fta - p.ftm) + 0.7 * p.oreb + 0.3 * p.dreb + p.stl + 0.7 * p.ast + 0.7 * p.blk - 0.4 * p.pf - p.to;
const ewU = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };

// ---------- replay: calls pre(g, ctx) BEFORE each game updates state; returns ctx for future-game features.
export function replay(games, pre, untilDay = null) {
  const EW = ewState(0.03, 0.7), ELO = new Map(), elo = (t) => ELO.get(t) ?? 1500;
  const LAST = new Map(), TG = new Map(), PL = new Map(), ROST = new Map(), P = new Map(); let season = null;
  const D = Object.fromEntries(STATS.map((s) => [s, { num: 0, den: 0 }]));
  const disp = (s) => (D[s].den > 0 ? Math.max(0.01, D[s].num / D[s].den) : 0.1);
  const absence = (t, day, isAbsent) => { let v = 0, mm = 0, names = []; for (const [id, last] of ROST.get(t) || []) { const q = PL.get(id); if (!q || q.n < 3 || dn(day) - last > 12 * DAY || q.min < 12) continue;
      if (isAbsent(id)) { v += q.min * (q.gs / Math.max(1, q.min) - 0.27); if (q.min >= 20) mm += q.min; names.push(q.name); } } return { v, miss: Math.min(0.4, mm / 240), names }; };
  const ctx = {
    disp,
    team(h, aw, day, seasonOf, isAbsent) {
      const f = EW.feat(seasonOf, h, aw), rest = (t) => { const l = LAST.get(t); return l == null ? 4 : (dn(day) - l) / DAY; };
      const b2b = (rest(h) <= 1.1 ? 1 : 0) - (rest(aw) <= 1.1 ? 1 : 0);
      const aH = absence(h, day, isAbsent), aA = absence(aw, day, isAbsent);
      return { mNet: (f.smH - f.smA) / 2 + 1 - b2b, eloD: (elo(h) + 70 - elo(aw)) / 100, avH: aH.v, avA: aA.v, avD: aH.v - aA.v, missH: aH.miss, missA: aA.miss, outH: aH.names, outA: aA.names,
        nH: TG.get(h + ":" + seasonOf) || 0, nA: TG.get(aw + ":" + seasonOf) || 0 };
    },
    player(pid, fam, line, side, teamMiss, day, seasonOf) {
      const st = P.get(String(pid)); if (!st || st.n < 1) return null;
      const last = st.last, l10 = last.slice(-10), l5m = st.mins.slice(-5), mu5 = l5m.reduce((a, b) => a + b, 0) / l5m.length;
      const mins = st.ew.min * (1 + 0.5 * (teamMiss || 0)) / (1 + 0.5 * (teamMiss || 0)) ; // minutes from EW; team-absence boost applied to the rate x minutes product below
      let mean = fam === "tpm" ? st.ew.tpaR * mins * ((st.c3m + 0.36 * 100) / (st.c3a + 100)) : st.ew.rate[fam] * mins; mean *= 1 + 0.5 * (teamMiss || 0);
      const po = pOver(mean, line, disp(fam)), pSide = side === "over" ? po : 1 - po;
      const avg10 = l10.reduce((a, r) => a + r[fam], 0) / l10.length, avg3 = last.slice(-3).reduce((a, r) => a + r[fam], 0) / Math.min(3, last.length);
      const hit10 = l10.filter((r) => (side === "over" ? r[fam] > line : r[fam] < line)).length / l10.length;
      const seasonAvg = st.sum[fam] / st.n;
      return { n: st.n, nSeason: st.season === seasonOf ? st.nS : 0, nWindow: l10.length, ewMin: st.ew.min, refMean: mean, refPSide: pSide, avg10, avg3, hit10, seasonAvg,
        seasonSide: side === "over" ? seasonAvg > line : seasonAvg < line, minSd5: Math.sqrt(l5m.reduce((a, b) => a + (b - mu5) ** 2, 0) / l5m.length),
        trend: (avg3 - avg10) / Math.max(1, avg10), b2b: dn(day) - dn(st.lastDate) <= 1.1 * DAY };
    },
  };
  for (const g of games) {
    const day = g.date.slice(0, 10); if (untilDay && day >= untilDay) break;
    if (g.season !== season) { if (season != null) for (const [k, v] of ELO) ELO.set(k, 1500 + 0.75 * (v - 1500)); season = g.season; }
    const H = String(g.home), A = String(g.away);
    if (pre) pre(g, ctx);
    // dispersion residuals (walk-forward), before player updates
    for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const st = P.get(String(pl.id)); if (!st || st.n < 8) continue;
      for (const s of STATS) { const m = st.ew.rate[s] * st.ew.min; if (m > 0.3) { D[s].num += ((pl[s] || 0) - m) ** 2 - m; D[s].den += m * m; } } }
    // team updates
    EW.feat(g.season, H, A); EW.up(H, A, g.hs, g.as);
    { const eH = elo(H) + 70, mg = g.hs - g.as, ex = 1 / (1 + Math.pow(10, (elo(A) - eH) / 400)), w = mg > 0 ? 1 : 0, mult = Math.log(Math.abs(mg) + 1) * 2.2 / ((w ? eH - elo(A) : elo(A) - eH) * 0.001 + 2.2);
      const d = 20 * mult * (w - ex); ELO.set(H, elo(H) + d); ELO.set(A, elo(A) - d); }
    for (const t of [H, A]) { LAST.set(t, dn(day)); TG.set(t + ":" + g.season, (TG.get(t + ":" + g.season) || 0) + 1); }
    // player updates
    for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const id = String(pl.id), t = String(pl.t);
      const q = PL.get(id) || PL.set(id, { min: pl.min, gs: gsOf(pl), n: 0 }).get(id); q.min += 0.15 * (pl.min - q.min); q.gs += 0.15 * (gsOf(pl) - q.gs); q.n++; q.name = pl.n;
      for (const [, m] of ROST) m.delete(id); (ROST.get(t) || ROST.set(t, new Map()).get(t)).set(id, dn(day));
      const st = P.get(id) || { n: 0, ew: { rate: {} }, last: [], mins: [], sum: { pts: 0, reb: 0, ast: 0, tpm: 0 }, c3m: 0, c3a: 0, nS: 0, season: null };
      if (st.lastDate && dn(day) - dn(st.lastDate) > 120 * DAY) { st.n = 0; st.sum = { pts: 0, reb: 0, ast: 0, tpm: 0 }; st.last = []; st.mins = []; }
      if (st.season !== g.season) { st.season = g.season; st.nS = 0; }
      ewU(st.ew, "min", pl.min, 0.25); const a = Math.max(0.06, 1 / (st.n + 2));
      for (const s of STATS) { ewU(st.ew.rate, s, (pl[s] || 0) / Math.max(pl.min, 4), a); st.sum[s] += pl[s] || 0; }
      ewU(st.ew, "tpaR", (pl.tpa || 0) / Math.max(pl.min, 4), a); st.c3m = 0.98 * st.c3m + (pl.tpm || 0); st.c3a = 0.98 * st.c3a + (pl.tpa || 0);
      st.last.push(Object.fromEntries(STATS.map((s) => [s, pl[s] || 0]))); if (st.last.length > 20) st.last.shift(); st.mins.push(pl.min); if (st.mins.length > 20) st.mins.shift();
      st.n++; st.nS++; st.lastDate = day; st.name = pl.n; P.set(id, st); }
  }
  ctx.season = season;
  return ctx;
}

// ---------- logistic / OLS fits
export function fitLogit(X, y, lambda = 1, prior = null) { const k = X[0].length; let b = prior ? prior.slice() : new Array(k).fill(0); const b0 = prior ? prior.slice() : new Array(k).fill(0);
  for (let it = 0; it < 50; it++) { const g = new Array(k).fill(0), Hm = Array.from({ length: k }, () => new Array(k).fill(0));
    for (let i = 0; i < X.length; i++) { const p = sig(X[i].reduce((s, x, j) => s + x * b[j], 0)), w = p * (1 - p); for (let j = 0; j < k; j++) { g[j] += (y[i] - p) * X[i][j]; for (let l = 0; l < k; l++) Hm[j][l] += w * X[i][j] * X[i][l]; } }
    for (let j = 1; j < k; j++) { g[j] -= lambda * (b[j] - b0[j]); Hm[j][j] += lambda; } Hm[0][0] += 1e-6;
    const step = solve(Hm, g); for (let j = 0; j < k; j++) b[j] += step[j]; if (Math.max(...step.map(Math.abs)) < 1e-8) break; }
  return b; }
export function fitOLS(X, y) { const k = X[0].length, A = Array.from({ length: k }, () => new Array(k).fill(0)), v = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) for (let j = 0; j < k; j++) { v[j] += X[i][j] * y[i]; for (let l = 0; l < k; l++) A[j][l] += X[i][j] * X[i][l]; } return solve(A, v); }
function solve(A, b) { const n = b.length, M = A.map((r, i) => [...r, b[i]]); for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } } return M.map((r, i) => r[n] / r[i]); }

// ---------- segments, calibration features, filters (shared by fit and daily apply)
export const segOf = (c) => c.mk === "ml" ? "ml" : c.mk === "spread" ? "spread" : c.mk === "total" ? "total"
  : c.side === "over" ? "prop_" + c.fam + "_over" : c.fam === "pts" ? "prop_pts_under" : "prop_other_under";
// calibration design row per segment (intercept first). Raw inputs are our formulas only.
export function calX(c) {
  if (c.mk === "ml") return [1, logit(c.raw)];
  if (c.mk === "spread") return [1, c.gap, c.lay ? 1 : 0];
  if (c.mk === "total") return [1, c.gap];
  return [1, logit(c.raw)];
}
export const PRIOR = (seg) => (seg === "spread" ? [0, 0.05, 0] : seg === "total" ? [0, 0.03] : [0, 1]);
export const FILTERS = {
  none: () => true,
  agreeAll: (c) => c.agree === c.agreeMax,
  agreeAll_noOwnAbs: (c) => c.agree === c.agreeMax && c.ownAbs <= 0.5,
  noOwnAbs: (c) => c.ownAbs <= 0.5,
  agreeMine: (c) => c.agree >= 1,
  take: (c) => !c.lay,
  take_agreeMine: (c) => !c.lay && c.agree >= 1,
  take_noOwnAbs: (c) => !c.lay && c.ownAbs <= 0.5,
  gap30: (c) => c.gapRel != null && Math.abs(c.gapRel) < 0.3,
  notCold: (c) => !(c.side === "over" && c.trend != null && c.trend <= -0.25),
  gap30_notCold: (c) => FILTERS.gap30(c) && FILTERS.notCold(c),
  agree2: (c) => c.agree >= 2,
  gap30_agree2: (c) => FILTERS.gap30(c) && c.agree >= 2,
  gap30_notCold_agree2: (c) => FILTERS.gap30(c) && FILTERS.notCold(c) && c.agree >= 2,
  agree3: (c) => c.agree >= 3,
  stableMin: (c) => c.minSd5 != null && c.minSd5 <= 4,
  stableMin_gap30: (c) => c.minSd5 != null && c.minSd5 <= 4 && FILTERS.gap30(c),
  minRiskUnder: (c) => c.side === "under" && c.minSd5 != null && (c.minSd5 > 4 || c.b2b),
};
export const SEG_FILTERS = {
  ml: ["none", "agreeAll", "noOwnAbs", "agreeAll_noOwnAbs"],
  spread: ["none", "agreeMine", "take", "take_agreeMine", "take_noOwnAbs"],
  total: ["none"],
  prop: ["none", "gap30", "notCold", "gap30_notCold", "agree2", "gap30_agree2", "gap30_notCold_agree2", "agree3", "stableMin", "stableMin_gap30", "minRiskUnder"],
};
export const filtersFor = (seg) => SEG_FILTERS[seg.startsWith("prop") ? "prop" : seg];
export const THRESH = [0, 0.55, 0.575, 0.6, 0.625, 0.65, 0.675, 0.7, 0.725, 0.75, 0.775, 0.8];

// Build candidates for one mainline-log game, given the replay ctx at that moment and an absence test.
export function candidatesFor(lg, ctx, isAbsent, model, seasonOf) {
  const day = lg.date.slice(0, 10), H = String(lg.home), A = String(lg.away), tf = ctx.team(H, A, day, seasonOf, isAbsent);
  const xg = [1, tf.mNet, tf.eloD, tf.avD], pH = sig(xg.reduce((s, x, j) => s + x * model.mlB[j], 0)), mH = xg.reduce((s, x, j) => s + x * model.marB[j], 0);
  const out = [], status = (s) => (s === "hit" ? 1 : s === "miss" ? 0 : null);
  const base = { game: String(lg.game), day, home: H, away: A, sample: { homeTeamGames: tf.nH, awayTeamGames: tf.nA } };
  if (lg.ml?.pick && lg.ml.p != null) { const home = String(lg.ml.pick) === H, s = home ? 1 : -1, pEns = home ? pH : 1 - pH;
    const sig4 = [lg.ml.p > 0.5, pEns > 0.5, s * tf.eloD > 0, s * tf.mNet > 0];
    out.push({ ...base, mk: "ml", pick: String(lg.ml.pick), prodP: lg.ml.p, pEns, raw: (lg.ml.p + pEns) / 2, agree: sig4.filter(Boolean).length, agreeMax: 4, ownAbs: s * tf.avD, y: status(lg.ml.status) }); }
  if (lg.spread?.pick && lg.spread.line != null && lg.spread.ours != null) { const home = String(lg.spread.pick) === H, s = home ? 1 : -1, myGap = s * mH + lg.spread.line;
    out.push({ ...base, mk: "spread", pick: String(lg.spread.pick), line: lg.spread.line, ours: lg.spread.ours, gap: lg.spread.ours + lg.spread.line, lay: lg.spread.line < 0, myGap, agree: myGap > 0 ? 1 : 0, agreeMax: 1, ownAbs: s * tf.avD, prodP: lg.spread.p, y: status(lg.spread.status) }); }
  if (lg.total?.side && lg.total.line != null && lg.total.ours != null) { const gap = lg.total.side === "over" ? lg.total.ours - lg.total.line : lg.total.line - lg.total.ours;
    out.push({ ...base, mk: "total", side: lg.total.side, line: lg.total.line, gap, agree: 0, agreeMax: 0, ownAbs: 0, prodP: lg.total.p, y: status(lg.total.status) }); }
  for (const p of lg.props || []) { const t = String(p.player.t), pf = ctx.player(p.player.id, p.fam, p.line, p.side, t === H ? tf.missH : tf.missA, day, seasonOf);
    const pov = p.side === "over" ? p.p : 1 - p.p, imp = implied(pov, p.line, ctx.disp(p.fam));
    const agree = pf ? [pf.refPSide > 0.5, pf.hit10 > 0.5, pf.seasonSide].filter(Boolean).length : 0;
    out.push({ ...base, mk: "prop", pid: String(p.player.id), name: p.player.n, team: t, fam: p.fam, side: p.side, line: p.line, prodP: p.p, refP: pf?.refPSide ?? null,
      raw: pf ? (p.p + pf.refPSide) / 2 : p.p, gapRel: (imp - p.line) / Math.max(1, p.line), trend: pf?.trend ?? null, minSd5: pf?.minSd5 ?? null, b2b: pf?.b2b ?? false,
      agree, agreeMax: 3, ownAbs: 0, actual: p.actual, y: status(p.status),
      sample: { playerGamesThisSeason: pf?.nSeason ?? 0, playerGamesInRateModel: pf?.n ?? 0, playerRecentWindowGames: pf?.nWindow ?? 0, teamGames: t === H ? tf.nH : tf.nA } }); }
  for (const c of out) c.seg = segOf(c);
  return out;
}
export function calP(c, rules) { const b = rules.calib[c.seg]; if (!b) return null; const x = calX(c); return sig(x.reduce((s, v, j) => s + v * b[j], 0)); }
export function publish(c, rules) { const o = rules.portfolio[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, rules); return c.calP >= o.threshold && FILTERS[o.filter](c); }

// ---------- odds (filter + grading only; never a model input)
export const decOf = (am) => (am == null ? null : am > 0 ? 1 + am / 100 : 1 + 100 / -am);
// Returns decimal odds of the graded pick, or null when no price for that exact line is stored.
export function oddsFor(c, lg, closing) {
  if (c.mk === "ml") return decOf(lg.ml?.odds ?? null);
  const x = closing?.[c.game]; if (!x) return null;
  if (c.mk === "spread") { const home = c.pick === c.home, lineHome = home ? c.line : -c.line; if (x.spreadHome == null || Math.abs(x.spreadHome - lineHome) > 0.01) return null; return decOf(home ? x.spreadOddsHome : x.spreadOddsAway); }
  if (c.mk === "total") { if (x.total == null || Math.abs(x.total - c.line) > 0.01) return null; return decOf(c.side === "over" ? x.overOdds : x.underOdds); }
  return null; // no stored prop prices anywhere in the repo or pub logs
}
export const ODDS_FLOOR = 1.55;
