// bs2r2-nba-02-combo: red-team of BS-05 "combo simulation beats normal sum" (newerSyn -0.0045 Brier). Round 1 graded on synthetic
// lines floor(avg10)+0.5 only. This copies BS-05 data build (lines 1-104) and sim engine (PART B helpers) unchanged, fixes the
// round-1 winning config, simulates each row ONCE (NS=2000, same seeds), and scores sim vs normal (D re-picked on older per line rule)
// at several line placements: floor(avg10)+0.5+s for s in -2..+2, and floor(median10)+0.5. Declared criterion: the sim gain is
// real only if its date-clustered CI excludes 0 on OLDER and NEWER at every placement. Writes data/bs2r2-nba-02-combo.json.
// Usage: node scripts/bs2r2-nba-02-combo.mjs
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

const ML_LOG = process.env.ML_LOG || path.join(DATA, "bs2-nba-05-mainline-log.json");
const MISSB = +(process.env.MISSB ?? 0.5);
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
    const l10 = L.slice(-10), line = {}, rl = {}, A10 = {}, MD10 = {};
    for (const mk of MK) { const v = l10.map((x) => mk === "tpm" ? x.tpm : mk === "pts" ? x.pts : mk === "reb" ? x.reb : mk === "ast" ? x.ast : mk === "pra" ? x.pts + x.reb + x.ast : mk === "pr" ? x.pts + x.reb : mk === "pa" ? x.pts + x.ast : x.reb + x.ast);
      const a10 = v.reduce((a, b) => a + b, 0) / v.length; line[mk] = a10 >= 1.5 ? Math.floor(a10) + 0.5 : null; const sv=[...v].sort((x,z)=>x-z); A10[mk]=a10; MD10[mk]=sv.length%2?sv[(sv.length-1)/2]:(sv[sv.length/2-1]+sv[sv.length/2])/2; const r = real.get(`${g.id}:${pl.id}:${mk}`); rl[mk] = r ?? null; }
    rows.push({ A10, MD10, yMin: pl.min, yTpa: pl.tpa, gid: g.id, date: g.date.slice(0, 10), id: pl.id, y, line, rl, minP, sdM: Math.max(3, Math.sqrt(q.minVar || 25)),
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


const vol = (r, v) => (v.startsWith("ew") ? r.r.tpa[+v.slice(2)] : r.win[+v.slice(4)].tpa); // copied from BS-05 PART A
// ================================================================== bs2r2-nba-02: line-placement stress test
const CFG = { mode: "indep", rho: 1, sM: 1.25, sS: 0.45, sR: 0.3, sA: 0, vol: "ew0.05" }; // BS-05 combos simTop4[0]
const NSF = 2000;
const compMean = (r, mk) => { const pp = prep(r, "ew0.05"), M = r.minP, pts = M * (3 * pp.tpa * pp.p3 + 2 * pp.f2a * pp.p2 + pp.fta * pp.pft), reb = M * pp.reb, ast = M * pp.ast;
  return { pts, reb, ast, tpm: M * pp.tpa * pp.p3, pra: pts + reb + ast, pr: pts + reb, pa: pts + ast, ra: reb + ast }[mk]; };
const pNorm = (D, r, mk, L) => { const m = compMean(r, mk); return 1 - phi((L - m) / Math.sqrt(Math.max(0.5, D * m))); };
const RULES = { "avg10+s-2": (r, mk) => Math.floor(r.A10[mk]) - 1.5, "avg10+s-1": (r, mk) => Math.floor(r.A10[mk]) - 0.5, "avg10 (round1)": (r, mk) => Math.floor(r.A10[mk]) + 0.5,
  "avg10+s+1": (r, mk) => Math.floor(r.A10[mk]) + 1.5, "avg10+s+2": (r, mk) => Math.floor(r.A10[mk]) + 2.5, "median10": (r, mk) => Math.floor(r.MD10[mk]) + 0.5 };
const items = []; // {date, old, mk, rule, L, y, pSim, r}
let k = 0;
for (const r of rows) { if (!COMBOS.some((mk) => r.A10[mk] != null && r.A10[mk] >= 1.5)) continue;
  const pp = prep(r, CFG.vol), D = simRow(r, pp, CFG, NSF, 99);
  for (const mk of COMBOS) { if (!(r.A10[mk] >= 1.5)) continue; const j = IDX[mk];
    for (const [nm, f] of Object.entries(RULES)) { const L = f(r, mk); if (L < 0.5) continue; items.push({ date: r.date, old: r.old, mk, rule: nm, L, y: r.y[mk], pSim: pOver(D, j, L, NSF), r }); } }
  if (++k % 1000 === 0) log("rows", k); }
const DN = [1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 7];
const res = { made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-02-combo.mjs", config: CFG, ns: NSF, olderBefore: CUT, byLineRule: {} };
for (const nm of Object.keys(RULES)) {
  const It = items.filter((x) => x.rule === nm), o = {};
  const Dbest = {}; for (const mk of COMBOS) { const old = It.filter((x) => x.old && x.mk === mk); Dbest[mk] = DN.map((D) => [D, old.reduce((s, x) => s + (pNorm(D, x.r, mk, x.L) - (x.y > x.L ? 1 : 0)) ** 2, 0)]).sort((a, b) => a[1] - b[1])[0][0]; }
  o.normalD_olderChosen = Dbest;
  for (const part of ["older", "newer"]) { const P = It.filter((x) => x.old === (part === "older"));
    const sim = P.map((x) => ({ ...x, p: x.pSim })), nor = P.map((x) => ({ ...x, p: pNorm(Dbest[x.mk], x.r, x.mk, x.L) }));
    o[part] = { n: P.length, overRate: r4(P.filter((x) => x.y > x.L).length / P.length), meanPSimOver: r4(P.reduce((s, x) => s + x.pSim, 0) / P.length), meanPNormOver: r4(nor.reduce((s, x) => s + x.p, 0) / P.length),
      sim: score(sim.map((x) => ({ y: x.y, line: x.L, p: x.p }))), normal: score(nor.map((x) => ({ y: x.y, line: x.L, p: x.p }))),
      deltaSimMinusNormal: bootDelta(sim.map((x) => ({ date: x.date, sq: (x.p - (x.y > x.L ? 1 : 0)) ** 2 })), nor.map((x) => ({ date: x.date, sq: (x.p - (x.y > x.L ? 1 : 0)) ** 2 }))) }; }
  res.byLineRule[nm] = o; log(nm, JSON.stringify(o.older.deltaSimMinusNormal), JSON.stringify(o.newer.deltaSimMinusNormal), "overRate", o.newer.overRate, "pSim", o.newer.meanPSimOver, "pNorm", o.newer.meanPNormOver);
}
const ok = Object.values(res.byLineRule).every((o) => o.older.deltaSimMinusNormal.ci95[1] < 0 && o.newer.deltaSimMinusNormal.ci95[1] < 0);
res.verdict = { criterion: "sim CI95 upper < 0 on older and newer at every line rule", passes: ok };
fs.writeFileSync(path.join(DATA, "bs2r2-nba-02-combo.json"), JSON.stringify(res, null, 1));
log("verdict", JSON.stringify(res.verdict));
