// bs2-nba-05-bias: mean-bias diagnostic (same walk-forward state as bs2-nba-05-sim.mjs). Writes data/bs2-nba-05-bias.json.
// bs2-nba-05 (2026-12-14): SIMULATION MODELLER for THREES (3PM) and COMBOS (PRA, P+R, P+A, R+A).
// Monte Carlo per player-game: minutes ~ N(proj, sd); attempts (3PA, 2PA, FTA) and REB, AST ~ Poisson(rate * minutes * lognormal
// game multiplier); makes ~ Binomial(attempts, shrunk pct). "joint" = one minutes draw and a shared latent factor (rho) for every stat;
// "indep" = each of PTS / REB / AST gets its own minutes and latent draw (an independent sum). Fixed seeds, common random numbers.
// Walk-forward: every row uses only games before it. Sportsbook lines are NEVER inputs: they only decide what is graded.
// Doctor Strange rule: every grid point is scored on OLDER data (synthetic line floor(avg10)+0.5, dates before 60% cut), chosen on
// older only, then confirmed on NEWER synthetic rows and real graded lines (mainline log refreshed from oddssmash.github.io, split at
// the 60% point of book dates; PRA lines from public/data/sim comparison, one date).
// Usage: node scripts/bs2-nba-05-sim.mjs   (writes data/bs2-nba-05-sim.json)
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

const ML_LOG = process.env.ML_LOG || path.join(DATA, "bs2-nba-05-mainline-log.json");
const NS = +(process.env.NS || 200), NS_FINAL = +(process.env.NS_FINAL || 2000);
const SEASON_START = "2026-10-20", day = (d) => Date.parse(d.slice(0, 10)), r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const t0 = Date.now(), log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

// ------------------------------------------------------------------ data
const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
const pbpOf = (id) => { try { const p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", `${id}.json`), "utf8")); return p.np ? null : p; } catch { return null; } };
const ML = JSON.parse(fs.readFileSync(ML_LOG, "utf8"));
const real = new Map(), realSide = new Map(); // key gid:pid:fam -> line / site's logged side
for (const m of ML.games) for (const q of m.props || []) if (q.status === "hit" || q.status === "miss") { real.set(`${m.game}:${q.player.id}:${q.fam}`, q.line); realSide.set(`${m.game}:${q.player.id}:${q.fam}`, q.side); }
const simDir = path.join(ROOT, "public", "data", "sim");
for (const f of fs.readdirSync(simDir)) { try { const j = JSON.parse(fs.readFileSync(path.join(simDir, f), "utf8")); for (const p of j.comparison?.props || []) if (p.stat === "pra" && p.bookLine != null) real.set(`${j.id}:${p.id}:pra`, p.bookLine); } catch {} }
const bookDates = [...new Set(ML.games.map((m) => m.date.slice(0, 10)))].sort(), BCUT = bookDates[Math.floor(bookDates.length * 0.6)];
const isCorner = (s) => s[4] != null && s[5] != null && Math.abs(s[4] - 25) >= 21 && s[5] <= 9;
const MK = ["tpm", "pts", "reb", "ast", "pra", "pr", "pa", "ra"], COMBOS = ["pra", "pr", "pa", "ra"], WINDOWS = [10, 15, 20, 30, 50], RAS = [0.05, 0.1, 0.2];

// ------------------------------------------------------------------ walk-forward state
const P = new Map(), T = new Map(), TM = new Map();
const LG = { tpa: 33, pace: 99, c3a: 0.25, p3: 0.36, pc: 0.39, pa: 0.35, p2: 0.53, ft: 0.78 };
const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
const rows = [];
for (const g of games) {
  const pbp = pbpOf(g.id), dd = day(g.date), teams = [g.home, g.away], playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id));
  const MISS = {}; for (const t of teams) { let m = 0; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!q || dd - d > 10 * 864e5 || playing.has(id) || q.min < 20) continue; m += q.min; } MISS[t] = Math.min(0.4, m / 240); }
  if (g.date >= SEASON_START && g.stype === 2) for (const pl of g.players) {
    if (!pl.min || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue;
    const minP0 = pl.st ? (q.sMin ?? q.min) : (q.bMin ?? q.min); if (minP0 < 14) continue;
    const opp = pl.t === g.home ? g.away : g.home, ot = T.get(opp), tt = T.get(pl.t); if (!ot || !tt || ot.n < 5 || tt.n < 5) continue;
    const home = pl.t === g.home ? 1 : 0, minP = minP0 * (1 + 0.5 * MISS[pl.t]) * (1 + 0.012 * (home ? 1 : -1));
    const L = q.last, win = {}; for (const N of WINDOWS) { const s = L.slice(-N), m = s.reduce((a, x) => a + x.min, 0); win[N] = { tpa: s.reduce((a, x) => a + x.tpa, 0) / Math.max(4, m), n: s.length }; }
    const y = { tpm: pl.tpm, pts: pl.pts, reb: pl.reb, ast: pl.ast }; y.pra = y.pts + y.reb + y.ast; y.pr = y.pts + y.reb; y.pa = y.pts + y.ast; y.ra = y.reb + y.ast;
    const l10 = L.slice(-10), line = {}, rl = {};
    for (const mk of MK) { const v = l10.map((x) => mk === "tpm" ? x.tpm : mk === "pts" ? x.pts : mk === "reb" ? x.reb : mk === "ast" ? x.ast : mk === "pra" ? x.pts + x.reb + x.ast : mk === "pr" ? x.pts + x.reb : mk === "pa" ? x.pts + x.ast : x.reb + x.ast);
      const a10 = v.reduce((a, b) => a + b, 0) / v.length; line[mk] = a10 >= 1.5 ? Math.floor(a10) + 0.5 : null; const r = real.get(`${g.id}:${pl.id}:${mk}`); rl[mk] = r ?? null; }
    rows.push({ miss: MISS[pl.t], minP0, yMin: pl.min, yTpa: pl.tpa, gid: g.id, date: g.date.slice(0, 10), id: pl.id, y, line, rl, minP, sdM: Math.max(3, Math.sqrt(q.minVar || 25)),
      r: { tpa: { ...q.r.tpa }, f2a: q.r.f2a[0.05], fta: q.r.fta[0.05], reb: q.r.reb[0.05], ast: q.r.ast[0.05] }, win,
      c3m: q.c3m, c3a: q.c3a, c2m: q.c2m, c2a: q.c2a, ftM: q.ftM, ftA: q.ftA, cshare: q.cshare ?? 0.25,
      lg: { p3: LG.p3, pc: LG.pc, pa: LG.pa, p2: LG.p2, ft: LG.ft }, opp3a: Math.log(ot.a3a / LG.tpa), oppC3: Math.log(ot.aC3 / LG.c3a) });
  }
  // ---- updates after the game
  const tot = {}; for (const t of teams) { const ps = g.players.filter((p) => p.t === t && p.min); tot[t] = ["tpa", "fga", "oreb", "to", "fta"].reduce((o, k) => (o[k] = ps.reduce((a, p) => a + (p[k] || 0), 0), o), {}); tot[t].poss = tot[t].fga - tot[t].oreb + tot[t].to + 0.44 * tot[t].fta; }
  const sh = {}; for (const t of teams) sh[t] = { c3a: 0, a3: 0 };
  const pq = new Map(), pget = (id) => pq.get(id) || pq.set(id, { c3a: 0, c3m: 0, a3m: 0, t3a: 0 }).get(id);
  if (pbp?.shots) for (const s of pbp.shots) { if (s[9] & 65536) continue; const st = s[1] === 0 ? g.home : g.away;
    if (s[7] === 3) { sh[st].a3++; const x = pget(String(s[0])); x.t3a++; if (isCorner(s)) { sh[st].c3a++; x.c3a++; if (s[8]) x.c3m++; } else if (s[8]) x.a3m++; } }
  for (const t of teams) { const o = teams.find((u) => u !== t), tt = T.get(t) || { n: 0 };
    ew(tt, "a3a", tot[o].tpa, 0.08); ew(tt, "pace", (tot[t].poss + tot[o].poss) / 2, 0.08);
    if (pbp?.shots && sh[o].a3) ew(tt, "aC3", sh[o].c3a / sh[o].a3, 0.08); else tt.aC3 ??= LG.c3a;
    tt.n++; T.set(t, tt); LG.tpa += 0.01 * (tot[t].tpa - LG.tpa); if (pbp?.shots && sh[t].a3) LG.c3a += 0.01 * (sh[t].c3a / sh[t].a3 - LG.c3a); }
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue;
    const q = P.get(pl.id) || P.set(pl.id, { n: 0, r: { tpa: {}, f2a: {}, fta: {}, reb: {}, ast: {} }, last: [], c3m: 0, c3a: 0, c2m: 0, c2a: 0, ftM: 0, ftA: 0, cA: 0, tA: 0 }).get(pl.id);
    if (q.lastD && dd - q.lastD > 120 * 864e5) q.n = Math.min(q.n, 4);
    q.n++; const prevMin = q.min; ew(q, "min", pl.min, 0.25); ew(q, pl.st ? "sMin" : "bMin", pl.min, 0.25);
    if (prevMin != null) ew(q, "minVar", (pl.min - prevMin) ** 2, 0.1);
    const st = { tpa: pl.tpa, f2a: pl.fga - pl.tpa, fta: pl.fta, reb: pl.reb, ast: pl.ast };
    for (const k of Object.keys(st)) for (const a of RAS) ew(q.r[k], a, st[k] / Math.max(4, pl.min), Math.max(a, 1 / (q.n + 1)));
    q.c3m = q.c3m * 0.985 + pl.tpm; q.c3a = q.c3a * 0.985 + pl.tpa; q.c2m = q.c2m * 0.985 + (pl.fgm - pl.tpm); q.c2a = q.c2a * 0.985 + (pl.fga - pl.tpa); q.ftM = q.ftM * 0.985 + pl.ftm; q.ftA = q.ftA * 0.985 + pl.fta;
    if (pl.tpa) LG.p3 += 0.0005 * pl.tpa * (pl.tpm / pl.tpa - LG.p3); if (pl.fga - pl.tpa) LG.p2 += 0.0003 * (pl.fga - pl.tpa) * ((pl.fgm - pl.tpm) / (pl.fga - pl.tpa) - LG.p2); if (pl.fta) LG.ft += 0.0003 * pl.fta * (pl.ftm / pl.fta - LG.ft);
    const x = pq.get(String(pl.id)); if (x) { q.cA = q.cA * 0.97 + x.c3a; q.tA = q.tA * 0.97 + x.t3a; if (q.tA > 5) q.cshare = q.cA / q.tA;
      if (x.c3a) LG.pc += 0.002 * x.c3a * (x.c3m / x.c3a - LG.pc); const ab = x.t3a - x.c3a; if (ab) LG.pa += 0.002 * ab * (x.a3m / ab - LG.pa); }
    q.last.push({ min: pl.min, tpa: pl.tpa, tpm: pl.tpm, pts: pl.pts, reb: pl.reb, ast: pl.ast }); if (q.last.length > 60) q.last.shift(); q.lastD = dd;
    for (const [, m] of TM) m.delete(pl.id); (TM.get(pl.t) || TM.set(pl.t, new Map()).get(pl.t)).set(pl.id, dd); }
}

const evalDates = [...new Set(rows.map((r) => r.date))].sort(), CUT = evalDates[Math.floor(evalDates.length * 0.6)];
const res = {}; for (const per of ["older", "newer"]) { const R = rows.filter((r) => (r.date < CUT) === (per === "older"));
  const m = (f) => r4(R.reduce((a, r) => a + f(r), 0) / R.length);
  const ptsMean = (r, M) => { const p3 = (r.c3m + (r.cshare * r.lg.pc + (1 - r.cshare) * r.lg.pa) * 150) / (r.c3a + 150), p2 = (r.c2m + r.lg.p2 * 100) / (r.c2a + 100), pft = (r.ftM + r.lg.ft * 40) / (r.ftA + 40); return M * (3 * r.r.tpa[0.05] * p3 + 2 * r.r.f2a * p2 + r.r.fta * pft); };
  res[per] = { n: R.length, minutesBias_actualMinusProj: m((r) => r.yMin - r.minP), minutesBias_noMissBoost: m((r) => r.yMin - r.minP0), withMissBoostRows: R.filter((r) => r.miss > 0).length,
    minutesBias_whenMissBoost: r4(R.filter((r) => r.miss > 0).reduce((a, r) => a + r.yMin - r.minP, 0) / Math.max(1, R.filter((r) => r.miss > 0).length)),
    ptsBias_projMinutes: m((r) => r.y.pts - ptsMean(r, r.minP)), ptsBias_actualMinutes: m((r) => r.y.pts - ptsMean(r, r.yMin)),
    rebBias_actualMinutes: m((r) => r.y.reb - r.r.reb * r.yMin), astBias_actualMinutes: m((r) => r.y.ast - r.r.ast * r.yMin),
    minutesSdActual: r4(Math.sqrt(R.reduce((a, r) => a + (r.yMin - r.minP) ** 2, 0) / R.length)), minutesSdModel: m((r) => r.sdM) }; }
fs.writeFileSync(path.join(DATA, "bs2-nba-05-bias.json"), JSON.stringify(res, null, 1)); console.log(JSON.stringify(res, null, 1));
