// bs2-nba-05 (2026-12-14): SIMULATION MODELLER for THREES (3PM) and COMBOS (PRA, P+R, P+A, R+A).
// Monte Carlo per player-game: minutes ~ N(proj, sd); attempts (3PA, 2PA, FTA) and REB, AST ~ Poisson(rate * minutes * lognormal
// game multiplier); makes ~ Binomial(attempts, shrunk pct). "joint" = one minutes draw and a shared latent factor (rho) for every stat;
// "indep" = each of PTS / REB / AST gets its own minutes and latent draw (an independent sum). Fixed seeds, common random numbers.
// Walk-forward: every row uses only games before it. Sportsbook lines are NEVER inputs: they only decide what is graded.
// Doctor Strange rule: every grid point is scored on OLDER data (synthetic line floor(avg10)+0.5, dates before 60% cut), chosen on
// older only, then confirmed on NEWER synthetic rows and real graded lines (mainline log refreshed from oddssmash.github.io, split at
// the 60% point of book dates; PRA lines from public/data/sim comparison, one date).
// Usage: node scripts/bs2-nba-05-sim.mjs   (writes data/bs2-nba-05-sim.json; teammate-out minutes boost 0.5)
//        MISSB=0 node scripts/bs2-nba-05-sim.mjs   (boost off; writes data/bs2-nba-05-sim-missb0.json)
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

const ML_LOG = process.env.ML_LOG || path.join(DATA, "bs2-nba-05-mainline-log.json");
const MISSB = +(process.env.MISSB ?? 0.5), OUTF = process.env.MISSB != null ? `bs2-nba-05-sim-missb${process.env.MISSB}.json` : "bs2-nba-05-sim.json";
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
    const home = pl.t === g.home ? 1 : 0, minP = minP0 * (1 + MISSB * MISS[pl.t]) * (1 + 0.012 * (home ? 1 : -1));
    const L = q.last, win = {}; for (const N of WINDOWS) { const s = L.slice(-N), m = s.reduce((a, x) => a + x.min, 0); win[N] = { tpa: s.reduce((a, x) => a + x.tpa, 0) / Math.max(4, m), n: s.length }; }
    const y = { tpm: pl.tpm, pts: pl.pts, reb: pl.reb, ast: pl.ast }; y.pra = y.pts + y.reb + y.ast; y.pr = y.pts + y.reb; y.pa = y.pts + y.ast; y.ra = y.reb + y.ast;
    const l10 = L.slice(-10), line = {}, rl = {};
    for (const mk of MK) { const v = l10.map((x) => mk === "tpm" ? x.tpm : mk === "pts" ? x.pts : mk === "reb" ? x.reb : mk === "ast" ? x.ast : mk === "pra" ? x.pts + x.reb + x.ast : mk === "pr" ? x.pts + x.reb : mk === "pa" ? x.pts + x.ast : x.reb + x.ast);
      const a10 = v.reduce((a, b) => a + b, 0) / v.length; line[mk] = a10 >= 1.5 ? Math.floor(a10) + 0.5 : null; const r = real.get(`${g.id}:${pl.id}:${mk}`); rl[mk] = r ?? null; }
    rows.push({ yMin: pl.min, yTpa: pl.tpa, gid: g.id, date: g.date.slice(0, 10), id: pl.id, y, line, rl, minP, sdM: Math.max(3, Math.sqrt(q.minVar || 25)),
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
rows.forEach((r, i) => { r.i = i; r.old = r.date < CUT; r.rOld = r.date < BCUT; });
log(`rows ${rows.length}, CUT ${CUT}, BCUT ${BCUT}, real lines matched`, Object.fromEntries(MK.map((m) => [m, rows.filter((r) => r.rl[m] != null).length])));

// ------------------------------------------------------------------ scoring helpers
function pOverNB(mean, line, d) { const k = Math.floor(line); if (mean <= 0) return 0; let cdf = 0;
  if (!(d > 1e-4)) { let pk = Math.exp(-mean); for (let i = 0; i <= k; i++) { cdf += pk; pk *= mean / (i + 1); } }
  else { const rr = 1 / d, p = rr / (rr + mean); let pk = Math.pow(p, rr); for (let i = 0; i <= k; i++) { cdf += pk; pk *= ((i + rr) / (i + 1)) * (1 - p); } }
  return Math.min(1, Math.max(0, 1 - cdf)); }
// scored items: {r, mk, kind:'syn'|'real', line, p}; per-row Brier list for paired bootstrap
function score(items) { let n = 0, br = 0, h = 0, c = 0, ch = 0; for (const it of items) { const y = it.y > it.line ? 1 : 0, ok = (it.p >= 0.5) === (y === 1); n++; br += (it.p - y) ** 2; h += ok; if (Math.max(it.p, 1 - it.p) >= 0.6) { c++; ch += ok; } }
  return { n, brier: r4(br / n), hit: r4(h / n), n60: c, hit60: c ? r4(ch / c) : null }; }
let seed = 12345; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function bootDelta(a, b, reps = 2000) { // paired, clustered by date; a,b arrays of {date, sq}
  const byD = new Map(); a.forEach((x, i) => { const v = byD.get(x.date) || []; v.push(x.sq - b[i].sq); byD.set(x.date, v); }); const D = [...byD.values()]; seed = 777;
  const all = D.flat(), mean = all.reduce((s, v) => s + v, 0) / all.length, ms = [];
  for (let k = 0; k < reps; k++) { let s = 0, n = 0; for (let j = 0; j < D.length; j++) { const v = D[Math.floor(rnd() * D.length)]; for (const x of v) s += x; n += v.length; } ms.push(s / n); }
  ms.sort((x, y) => x - y); return { delta: r4(mean), ci95: [r4(ms[Math.floor(reps * 0.025)]), r4(ms[Math.floor(reps * 0.975)])] }; }
const wilson = (k, n) => { if (!n) return null; const z = 1.96, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r4(c - h), r4(c + h)]; };
const sets = { olderSyn: (r, mk) => r.old && r.line[mk] != null, newerSyn: (r, mk) => !r.old && r.line[mk] != null, olderReal: (r, mk) => r.rOld && r.rl[mk] != null, newerReal: (r, mk) => !r.rOld && r.rl[mk] != null };
const lineOf = (set, r, mk) => (set.endsWith("Syn") ? r.line[mk] : r.rl[mk]);
function itemsOf(setName, mks, probFn) { const out = []; for (const mk of mks) for (const r of rows) if (sets[setName](r, mk)) { const L = lineOf(setName, r, mk); out.push({ date: r.date, mk, y: r.y[mk], line: L, p: probFn(r, mk, L), key: `${r.i}:${mk}` }); } return out; }
const sq = (it) => ({ date: it.date, sq: (it.p - (it.y > it.line ? 1 : 0)) ** 2 });

// ================================================================== PART A: threes, analytic NB grid (all variants, chosen on older)
const out = { made: "bs2-nba-05-sim", seasonStart: SEASON_START, olderBefore: CUT, realOlderBefore: BCUT, nsGrid: NS, nsFinal: NS_FINAL, rows: rows.length,
  realMatched: Object.fromEntries(MK.map((m) => [m, { older: rows.filter((r) => r.rOld && r.rl[m] != null).length, newer: rows.filter((r) => !r.rOld && r.rl[m] != null).length }])) };
const shr = (r, k, prior) => (r.c3m + prior * k) / (r.c3a + k);
const vol = (r, v) => (v.startsWith("ew") ? r.r.tpa[+v.slice(2)] : r.win[+v.slice(4)].tpa);
const VOLS = [...RAS.map((a) => "ew" + a), ...WINDOWS.map((N) => "last" + N)], PRIORS = ["flat", "corner"], KS = [50, 150, 400, 1000], OPPX = [0, 0.25, 0.5, 1], CX = [0, 0.5], DISP = [0, 0.04, 0.08, 0.12, 0.16, 0.2, 0.25, 0.3];
const muT = (r, c) => vol(r, c.vol) * r.minP * shr(r, c.k, c.prior === "corner" ? r.cshare * r.lg.pc + (1 - r.cshare) * r.lg.pa : r.lg.p3) * Math.exp(c.ox * r.opp3a + c.cx * r.oppC3 * r.cshare);
{ const grid = [];
  for (const v of VOLS) for (const pr of PRIORS) for (const k of KS) for (const ox of OPPX) for (const cx of CX) for (const d of DISP) {
    const c = { vol: v, prior: pr, k, ox, cx, d }; const it = itemsOf("olderSyn", ["tpm"], (r, mk, L) => pOverNB(muT(r, c), L, d)); grid.push({ c, older: score(it).brier }); }
  grid.sort((a, b) => a.older - b.older);
  const ref = { vol: "ew0.05", prior: "flat", k: 400, ox: 0, cx: 0, d: 0.16 }; // bs5 T2
  const full = (c) => { const o = { config: c }; for (const s of Object.keys(sets)) o[s] = score(itemsOf(s, ["tpm"], (r, mk, L) => pOverNB(muT(r, c), L, c.d))); return o; };
  const vsRef = (c) => { const o = {}; for (const s of ["newerSyn", "olderReal", "newerReal"]) { const a = itemsOf(s, ["tpm"], (r, mk, L) => pOverNB(muT(r, c), L, c.d)).map(sq), b = itemsOf(s, ["tpm"], (r, mk, L) => pOverNB(muT(r, ref), L, ref.d)).map(sq); o[s] = bootDelta(a, b); } return o; };
  // best per volume window (window study), each with its own best other params chosen on older
  const perVol = {}; for (const v of VOLS) { const b = grid.find((g) => g.c.vol === v); perVol[v] = { ...full(b.c), deltaVsBs5T2: vsRef(b.c) }; }
  // volume stability: next-game 3PA/min prediction error by window (older and newer)
  const stab = {}; for (const v of VOLS) { stab[v] = {}; for (const s of ["older", "newer"]) { const R = rows.filter((r) => (s === "older") === r.old); let se = 0; for (const r of R) se += (vol(r, v) * r.yMin - r.yTpa) ** 2; stab[v][s] = { n: R.length, rmse3PA: r4(Math.sqrt(se / R.length)) }; } }
  out.threesNB = { variants: grid.length, reference_bs5T2: full(ref), top4: grid.slice(0, 4).map((g) => ({ ...full(g.c), deltaVsBs5T2: vsRef(g.c) })), bestPerVolumeWindow: perVol, volumeStability_nextGame3PA_givenActualMinutes: stab,
    bestPerFactor: Object.fromEntries([["oppx", OPPX, "ox"], ["corner", CX, "cx"], ["prior", PRIORS, "prior"], ["k", KS, "k"]].map(([nm, vals, key]) => [nm, Object.fromEntries(vals.map((v) => { const b = grid.find((g) => g.c[key] === v); return [v, { olderBrier: b.older, config: b.c }]; }))])) };
  log("threesNB top", JSON.stringify(out.threesNB.top4.map((t) => [t.config, t.olderSyn.brier, t.newerSyn.brier, t.newerReal.brier]))); }

// ================================================================== PART B: Monte Carlo (joint vs independent)
// per-row precompute; common random numbers: each row reseeded from its index so every config sees the same uniforms
const NM = MK.length, IDX = Object.fromEntries(MK.map((m, i) => [m, i]));
function prep(r, volKey) { const p3 = (r.c3m + (r.cshare * r.lg.pc + (1 - r.cshare) * r.lg.pa) * 150) / (r.c3a + 150), p2 = (r.c2m + r.lg.p2 * 100) / (r.c2a + 100), pft = (r.ftM + r.lg.ft * 40) / (r.ftA + 40);
  return { tpa: vol(r, volKey), f2a: r.r.f2a, fta: r.r.fta, reb: r.r.reb, ast: r.r.ast, p3, p2, pft }; }
function makeRng(s) { let st = s | 0; return () => { st = (st + 0x6d2b79f5) | 0; let t = Math.imul(st ^ (st >>> 15), 1 | st); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function pois(lam, u) { if (lam <= 0) return 0; if (lam > 60) { return Math.max(0, Math.round(lam + Math.sqrt(lam) * nz(u))); } let L = Math.exp(-lam), k = 0, p = 1; do { k++; p *= u(); } while (p > L); return k - 1; }
function nz(u) { const a = u() || 1e-12, b = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); }
function binom(n, p, u) { let k = 0; for (let i = 0; i < n; i++) if (u() < p) k++; return k; }
// simulate one row -> Int16Array[NM*ns] of draws
function simRow(r, pp, c, ns, seedBase) {
  const u = makeRng(seedBase * 7919 + r.i * 104729 + 1), out = new Int16Array(NM * ns), sr = Math.sqrt(c.rho), s1 = Math.sqrt(1 - c.rho);
  const mult = (sig, z0, zs) => (sig > 0 ? Math.exp(sig * (sr * z0 + s1 * zs) - sig * sig / 2) : 1);
  const minD = () => Math.min(48, Math.max(0, r.minP + c.sM * r.sdM * nz(u)));
  for (let s = 0; s < ns; s++) {
    let M1 = minD(), z1 = nz(u), M2, z2, M3, z3; if (c.mode === "joint") { M2 = M3 = M1; z2 = z3 = z1; } else { M2 = minD(); z2 = nz(u); M3 = minD(); z3 = nz(u); }
    const tpa = pois(pp.tpa * M1 * mult(c.sS, z1, nz(u)), u), f2a = pois(pp.f2a * M1 * mult(c.sS, z1, nz(u)), u), fta = pois(pp.fta * M1 * mult(c.sS, z1, nz(u)), u);
    const tpm = binom(tpa, pp.p3, u), pts = 3 * tpm + 2 * binom(f2a, pp.p2, u) + binom(fta, pp.pft, u);
    const reb = pois(pp.reb * M2 * mult(c.sR, z2, nz(u)), u), ast = pois(pp.ast * M3 * mult(c.sA, z3, nz(u)), u);
    const o = s * NM; out[o] = tpm; out[o + 1] = pts; out[o + 2] = reb; out[o + 3] = ast; out[o + 4] = pts + reb + ast; out[o + 5] = pts + reb; out[o + 6] = pts + ast; out[o + 7] = reb + ast; }
  return out; }
const pOver = (D, j, line, ns) => { let c = 0; for (let s = 0; s < ns; s++) if (D[s * NM + j] > line) c++; return (c + 0.5) / (ns + 1); };
// run a config over a row subset; returns Map key-> p for each (row, mk, which line)
function runConfig(c, rowSel, ns, seedBase = 1) { const P = new Map();
  for (const r of rows) { if (!rowSel(r)) continue; const pp = prep(r, c.vol), D = simRow(r, pp, c, ns, seedBase);
    for (const mk of MK) { const j = IDX[mk]; if (r.line[mk] != null) P.set(`${r.i}:${mk}:s`, pOver(D, j, r.line[mk], ns)); if (r.rl[mk] != null) P.set(`${r.i}:${mk}:r`, pOver(D, j, r.rl[mk], ns)); } }
  return P; }
// careful lookup: when synthetic and real lines are equal either key works (same probability)
const probFrom = (Pm, setName) => (r, mk) => Pm.get(`${r.i}:${mk}:${setName.endsWith("Syn") ? "s" : "r"}`);
function evalP(Pm, mks) { const o = {}; for (const s of Object.keys(sets)) { const it = itemsOf(s, mks, probFrom(Pm, s)).filter((x) => x.p != null); if (it.length) o[s] = score(it); } return o; }

const volBest = out.threesNB.top4[0].config.vol;
const SM = [0.8, 1, 1.25], SS = [0, 0.15, 0.3, 0.45], SR = [0, 0.15, 0.3], SA = [0, 0.15, 0.3], RHO = [0, 0.33, 0.67, 1], MODES = ["joint", "indep"];
const grid = []; let gi = 0; const tot = SM.length * SS.length * SR.length * SA.length * MODES.length * RHO.length;
for (const mode of MODES) for (const rho of RHO) for (const sM of SM) for (const sS of SS) for (const sR of SR) for (const sA of SA) {
  const c = { mode, rho, sM, sS, sR, sA, vol: volBest }; const Pm = runConfig(c, (r) => r.old, NS);
  const e = {}; for (const mk of MK) e[mk] = score(itemsOf("olderSyn", [mk], probFrom(Pm, "olderSyn"))).brier;
  e.combos = score(itemsOf("olderSyn", COMBOS, probFrom(Pm, "olderSyn"))).brier; e.singles = score(itemsOf("olderSyn", ["tpm", "pts", "reb", "ast"], probFrom(Pm, "olderSyn"))).brier;
  grid.push({ c, older: e }); if (++gi % 50 === 0) log(`grid ${gi}/${tot}`); }
out.simGrid = { variants: grid.length, axes: { mode: MODES, rho: RHO, sM: SM, sShots: SS, sReb: SR, sAst: SA, threesVolume: volBest } };
const rank = (key) => [...grid].sort((a, b) => a.older[key] - b.older[key]);
// final confirm with more sims for best + 3 runner-ups per target, plus best "indep" for combos
const confirm = (c, mks) => { const Pm = runConfig(c, () => true, NS_FINAL, 99); return { Pm, ev: evalP(Pm, mks) }; };
// analytic baselines on the same items
const nbRef = { vol: "ew0.05", prior: "flat", k: 400, ox: 0, cx: 0, d: 0.16 }, nbBest = out.threesNB.top4[0].config;
const pNB = (c) => (r, mk, L) => pOverNB(muT(r, c), L, c.d);
// combos normal baseline (bs6 I01-like): mean = sum of component means from the rates, var = D*mean, D chosen on older
const compMean = (r, mk) => { const pp = prep(r, "ew0.05"), M = r.minP, pts = M * (3 * pp.tpa * pp.p3 + 2 * pp.f2a * pp.p2 + pp.fta * pp.pft), reb = M * pp.reb, ast = M * pp.ast;
  return { pts, reb, ast, tpm: M * pp.tpa * pp.p3, pra: pts + reb + ast, pr: pts + reb, pa: pts + ast, ra: reb + ast }[mk]; };
const pNorm = (D) => (r, mk, L) => { const m = compMean(r, mk); return 1 - phi((L - m) / Math.sqrt(Math.max(0.5, D * m))); };
const DN = [1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]; const normD = {}; for (const mk of COMBOS) normD[mk] = DN.map((D) => [D, score(itemsOf("olderSyn", [mk], pNorm(D))).brier]).sort((a, b) => a[1] - b[1])[0][0];
const pNormMk = (r, mk, L) => pNorm(normD[mk])(r, mk, L);
const allSets = (mks, pf) => Object.fromEntries(Object.keys(sets).map((s) => [s, score(itemsOf(s, mks, pf))]).filter(([, v]) => v.n));
const deltas = (mks, pa, pb) => Object.fromEntries(Object.keys(sets).map((s) => { const A = itemsOf(s, mks, pa), B = itemsOf(s, mks, pb); return [s, A.length ? bootDelta(A.map(sq), B.map(sq)) : null]; }));

const PMT = {}; out.threes = { baselines: { bs5T2_NB: allSets(["tpm"], pNB(nbRef)), bestNB: { config: nbBest, ...allSets(["tpm"], pNB(nbBest)) } }, simTop4: [] };
for (const g of rank("tpm").slice(0, 4)) { const { Pm, ev } = confirm(g.c, ["tpm"]); out.threes.simTop4.push({ config: g.c, olderGridBrier: g.older.tpm, ...ev });
  // deltas need per-set lookup:
  out.threes.simTop4.at(-1).deltaVsBs5T2 = Object.fromEntries(Object.keys(sets).map((s) => [s, bootDelta(itemsOf(s, ["tpm"], probFrom(Pm, s)).map(sq), itemsOf(s, ["tpm"], pNB(nbRef)).map(sq))]));
  if (!PMT.best) PMT.best = Pm; }
log("threes sim top", JSON.stringify(out.threes.simTop4.map((t) => [t.config, t.newerSyn?.brier, t.newerReal?.brier])));

out.combos = { normalBaselineD: normD, baselineNormal: allSets(COMBOS, pNormMk), simTop4: [] };
const PM = {}; const comboTop = rank("combos").slice(0, 4), bestIndep = rank("combos").find((g) => g.c.mode === "indep");
for (const g of [...comboTop, bestIndep]) { const { Pm, ev } = confirm(g.c, COMBOS); const per = {}; for (const mk of COMBOS) per[mk] = evalP(Pm, [mk]);
  const rec = { config: g.c, olderGridBrier: g.older.combos, pooled: ev, perMarket: per,
    deltaVsNormal: Object.fromEntries(Object.keys(sets).map((s) => { const A = itemsOf(s, COMBOS, probFrom(Pm, s)); return [s, A.length ? bootDelta(A.map(sq), itemsOf(s, COMBOS, pNormMk).map(sq)) : null]; })) };
  if (g === bestIndep) { out.combos.bestIndependent = rec; PM.indep = Pm; }
  else { out.combos.simTop4.push(rec); if (!PM.combo) PM.combo = Pm; } }
// joint vs independent, same sims budget, paired
{ const J = PM.combo, I = PM.indep; out.combos.jointVsIndependent = Object.fromEntries(Object.keys(sets).map((s) => { const A = itemsOf(s, COMBOS, probFrom(J, s)); return [s, A.length ? bootDelta(A.map(sq), itemsOf(s, COMBOS, probFrom(I, s)).map(sq)) : null]; }));
  // rho study: best config at each rho (joint), older only
  out.combos.bestOlderByRho = Object.fromEntries(MODES.flatMap((m) => RHO.map((rho) => { const b = rank("combos").find((g) => g.c.mode === m && g.c.rho === rho); return [`${m}_rho${rho}`, { olderBrier: b.older.combos, config: b.c }]; }))); }
log("combos", JSON.stringify(out.combos.simTop4.map((t) => [t.config, t.pooled.newerSyn?.brier])), "indep", JSON.stringify(out.combos.bestIndependent.pooled.newerSyn));

// ================================================================== PART C: validate simulated distributions vs real outcomes (newer rows)
function validate(c) { const V = {}; const newer = rows.filter((r) => !r.old); const pit = Object.fromEntries(MK.map((m) => [m, new Array(10).fill(0)])), cov80 = Object.fromEntries(MK.map((m) => [m, [0, 0]]));
  const simStats = { pr: [], pa: [], ra: [] }, simVar = Object.fromEntries(MK.map((m) => [m, 0])), actRes = Object.fromEntries(MK.map((m) => [m, []]));
  let k = 0; const cs = {}; for (const pr of [["pts", "reb"], ["pts", "ast"], ["reb", "ast"], ["tpm", "pts"]]) cs[pr.join("-")] = { sim: 0, a: [], b: [] };
  for (const r of newer) { const D = simRow(r, prep(r, c.vol), c, NS_FINAL, 99), ns = NS_FINAL, mean = {}, vr = {};
    for (const mk of MK) { const j = IDX[mk]; let s = 0, s2 = 0, lt = 0, eq = 0; const vals = []; for (let t = 0; t < ns; t++) { const v = D[t * NM + j]; s += v; s2 += v * v; if (v < r.y[mk]) lt++; else if (v === r.y[mk]) eq++; vals.push(v); }
      mean[mk] = s / ns; vr[mk] = s2 / ns - mean[mk] ** 2; simVar[mk] += vr[mk]; actRes[mk].push(r.y[mk] - mean[mk]);
      seed = r.i * 31 + j; const u = (lt + rnd() * eq) / ns; pit[mk][Math.min(9, Math.floor(u * 10))]++;
      vals.sort((a, b) => a - b); const lo = vals[Math.floor(ns * 0.1)], hi = vals[Math.floor(ns * 0.9)]; cov80[mk][0] += r.y[mk] >= lo && r.y[mk] <= hi ? 1 : 0; cov80[mk][1]++; }
    for (const key of Object.keys(cs)) { const [a, b] = key.split("-"); let sab = 0; for (let t = 0; t < ns; t++) sab += (D[t * NM + IDX[a]] - mean[a]) * (D[t * NM + IDX[b]] - mean[b]); cs[key].sim += sab / ns / Math.sqrt(Math.max(1e-9, vr[a] * vr[b])); cs[key].a.push(r.y[a] - mean[a]); cs[key].b.push(r.y[b] - mean[b]); }
    k++; }
  const corr = (a, b) => { const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n; let sab = 0, sa = 0, sb = 0; for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return sab / Math.sqrt(sa * sb); };
  const chi = (h) => { const n = h.reduce((a, b) => a + b, 0), e = n / 10; return h.reduce((a, o) => a + (o - e) ** 2 / e, 0); };
  V.config = c; V.rowsNewer = k; V.note = "PIT deciles should be flat (chi2 9 df; 5% critical 16.9). 80% interval should cover ~0.80 (integer stats cover a bit more). variance ratio = actual residual variance / mean simulated variance (1 = right spread).";
  V.perMarket = Object.fromEntries(MK.map((m) => { const res = actRes[m], mres = res.reduce((a, b) => a + b, 0) / res.length, av = res.reduce((a, b) => a + b * b, 0) / res.length;
    return [m, { pitDeciles: pit[m], pitChi2: r4(chi(pit[m])), cover80: r4(cov80[m][0] / cov80[m][1]), bias: r4(mres), varianceRatio: r4(av / (simVar[m] / k)) }]; }));
  V.correlation = Object.fromEntries(Object.entries(cs).map(([key, v]) => [key, { simulated: r4(v.sim / k), actualResidual: r4(corr(v.a, v.b)) }]));
  return V; }
{ const bj = rank("combos").find((g) => g.c.mode === "joint").c, bi = rank("combos").find((g) => g.c.mode === "indep").c;
  out.validation = { bestJoint: validate(bj), bestIndependent: validate(bi) }; for (const [k, V] of Object.entries(out.validation)) log("validation", k, JSON.stringify(V.config), JSON.stringify(V.perMarket), JSON.stringify(V.correlation)); }

// ================================================================== PART D: threes rules on real graded lines (best sim, sides by line/side/strength)
{ const Pm = PMT.best, R = []; for (const r of rows) if (r.rl.tpm != null) { const p = Pm.get(`${r.i}:tpm:r`), L = r.rl.tpm, side = p >= 0.5 ? "over" : "under", hit = side === "over" ? r.y.tpm > L : r.y.tpm < L; const site = realSide.get(`${r.gid}:${r.id}:tpm`), siteHit = site === "over" ? r.y.tpm > L : r.y.tpm < L, pn = pOverNB(muT(r, nbRef), L, nbRef.d), nbSide = pn >= 0.5 ? "over" : "under", nbHit = nbSide === "over" ? r.y.tpm > L : r.y.tpm < L;
    R.push({ older: r.rOld, L, side, conf: Math.max(p, 1 - p), hit, site, siteHit, agree: site === side, nbHit, overHit: r.y.tpm > L }); }
  const grp = (f, key = "hit") => { const o = {}; for (const per of ["older", "newer"]) { const S = R.filter((x) => (per === "older") === x.older && f(x)), h = S.filter((x) => x[key]).length; o[per] = { n: S.length, hit: S.length ? r4(h / S.length) : null, ci95: wilson(h, S.length) }; } return o; };
  out.threesRules = { "all": grp(() => true), over: grp((x) => x.side === "over"), under: grp((x) => x.side === "under"), "line0.5": grp((x) => x.L === 0.5), "line1.5": grp((x) => x.L === 1.5), "line2.5": grp((x) => x.L === 2.5), "line3.5+": grp((x) => x.L >= 3.5),
    "over_line<=1.5": grp((x) => x.side === "over" && x.L <= 1.5), "over_line>=2.5": grp((x) => x.side === "over" && x.L >= 2.5), "conf>=0.6": grp((x) => x.conf >= 0.6), "conf>=0.65": grp((x) => x.conf >= 0.65), "over_conf>=0.6": grp((x) => x.side === "over" && x.conf >= 0.6),
    siteLoggedSide_all: grp(() => true, "siteHit"), siteLoggedSide_over: grp((x) => x.site === "over", "siteHit"), siteLoggedSide_over_line1_5: grp((x) => x.site === "over" && x.L === 1.5, "siteHit"),
    alwaysOver_all: grp(() => true, "overHit"), alwaysOver_line1_5: grp((x) => x.L === 1.5, "overHit"), alwaysOver_line2_5plus: grp((x) => x.L >= 2.5, "overHit"),
    bs5T2_side_all: grp(() => true, "nbHit"), simAgreesWithSite_siteHit: grp((x) => x.agree, "siteHit"), simDisagrees_siteHit: grp((x) => !x.agree, "siteHit") };
  log("threesRules", JSON.stringify(out.threesRules)); }

out.missBoost = MISSB; fs.writeFileSync(path.join(DATA, OUTF), JSON.stringify(out, null, 1));
log(`wrote data/${OUTF}`);
