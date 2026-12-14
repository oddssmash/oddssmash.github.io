// Brainstormer 5: NBA player ASSISTS and THREES MADE signal search (2026-12-14). Read-only on data; writes data/bs5-ast3.json.
// Walk-forward: every row uses only games before it. Eval rows: regular season from 2026-10-20. Choose on older 60% of eval
// dates (synthetic line floor(avg10)+0.5), judge on newer 40%. Real graded lines (ML_LOG, default the scratchpad ml-live.json)
// split at the 60% point of book dates: real-newer is the honest out-of-sample check.
// Usage: node scripts/bs5-ast3.mjs
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

const ML_LOG = process.env.ML_LOG || "D:/Temp/claude/ba54e4d192d4453a/ec4dd3c2-6aa7-4596-b7e0-a3ff356353ce/scratchpad/ml-live.json";
const SEASON_START = "2026-10-20", day = (d) => Date.parse(d.slice(0, 10)), r4 = (x) => Math.round(x * 1e4) / 1e4;
const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
const pbpOf = (id) => { try { const p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", `${id}.json`), "utf8")); return p.np ? null : p; } catch { return null; } };
const ML = JSON.parse(fs.readFileSync(ML_LOG, "utf8"));
const real = new Map(); for (const m of ML.games) for (const q of m.props || []) if ((q.status === "hit" || q.status === "miss") && (q.fam === "ast" || q.fam === "tpm")) real.set(`${m.game}:${q.player.id}:${q.fam}`, q.line);
const bookDates = [...new Set(ML.games.map((m) => m.date.slice(0, 10)))].sort(), BCUT = bookDates[Math.floor(bookDates.length * 0.6)];
const isCorner = (s) => s[4] != null && s[5] != null && Math.abs(s[4] - 25) >= 21 && s[5] <= 9;

// ------------------------------------------------------------------ state
const P = new Map(), T = new Map(), TM = new Map();
const LG = { ast: 25, tpm: 12, tpa: 33, fgm: 41, pace: 99, stl: 8, astd: 0.62, c3a: 0.25, p3: 0.36, pc: 0.39, pa: 0.35, ft: 0.78, fgp: 0.47 };
const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
const lgU = (k, v) => { LG[k] += 0.01 * (v - LG[k]); };
const RAS = [0.05, 0.1, 0.2];
const rows = [];
for (const g of games) {
  const pbp = pbpOf(g.id), dd = day(g.date), teams = [g.home, g.away], playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id));
  const MISS = {}, BH = {}, SC = {};
  for (const t of teams) { let m = 0, a = 0, u = 0; const ts = T.get(t);
    for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!q || dd - d > 10 * 864e5 || playing.has(id) || q.min < 20) continue; m += q.min; a += q.astPG || 0; u += q.usgPG || 0; }
    MISS[t] = Math.min(0.4, m / 240); BH[t] = ts?.astPG ? Math.min(0.6, a / ts.astPG) : 0; SC[t] = ts?.usgPG ? Math.min(0.6, u / ts.usgPG) : 0; }
  if (g.date >= SEASON_START && g.stype === 2) for (const pl of g.players) {
    if (!pl.min || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue;
    const minP = pl.st ? (q.sMin ?? q.min) : (q.bMin ?? q.min); if (minP < 14) continue;
    const opp = pl.t === g.home ? g.away : g.home, ot = T.get(opp), tt = T.get(pl.t); if (!ot || !tt || ot.n < 5 || tt.n < 5) continue;
    const home = pl.t === g.home ? 1 : 0, rest = (dd - q.lastD) / 864e5;
    const expM = (tt.net - ot.net) + (home ? 2.5 : -2.5);
    const last = q.last.slice(-10), l3 = q.last.slice(-3);
    const p3long = (q.c3m + LG.p3 * 100) / (q.c3a + 100);
    const f = {
      home: home ? 1 : -1, miss: MISS[pl.t], b2b: rest <= 1.1 ? 1 : 0, rest3: rest >= 3 ? 1 : 0,
      blow: (Math.abs(expM) / 10) * (pl.st ? 1 : -1), pace: Math.log((tt.pace + ot.pace) / (2 * LG.pace)),
      minTrend: Math.log(Math.max(5, q.minS) / Math.max(5, q.min)),
      // assists
      oppAst: Math.log(ot.aAst / LG.ast), oppFgm: Math.log(ot.aFgm / LG.fgm), oppStl: Math.log(ot.stl / LG.stl), oppAstd: Math.log(ot.aAstd / LG.astd),
      oppAstPace: Math.log((ot.aAst / ot.pace) / (LG.ast / LG.pace)),
      tmShoot: Math.log(tt.fgpF / tt.fgpS), tmAstTrend: Math.log(tt.astPerFgmF / tt.astPerFgmS),
      bhOut: BH[pl.t], bhOutRole: BH[pl.t] * Math.min(2, (q.astPG || 0) / Math.max(1, tt.astPG / 5)), scorerOut: SC[pl.t],
      struct: Math.log(Math.max(0.05, (q.sr || 0) * tt.fgmPG * (ot.aFgm / LG.fgm) * minP / 48) / Math.max(0.05, q.r.ast[0.1] * minP)),
      a3form: (q.a3share ?? 0.35) * Math.log(tt.p3F / tt.p3S), astTo: Math.log(((q.toR || 0) + 0.01) / ((q.r.ast[0.1] || 0) + 0.02)),
      astLong: Math.log(Math.max(0.005, q.astLong) / Math.max(0.005, q.r.ast[0.1])),
      // threes
      opp3m: Math.log(ot.a3m / LG.tpm), opp3a: Math.log(ot.a3a / LG.tpa), opp3p: Math.log((ot.a3m / ot.a3a) / (LG.tpm / LG.tpa)), oppC3: Math.log(ot.aC3 / LG.c3a) * (q.cshare ?? 0.25),
      cornerMix: Math.log(((q.cshare ?? 0.25) * LG.pc + (1 - (q.cshare ?? 0.25)) * LG.pa) / LG.p3),
      hot: l3.length === 3 ? (l3.reduce((a, x) => a + x.tpm, 0) + 1) / (l3.reduce((a, x) => a + x.tpa, 0) + 3) - p3long : 0,
      hotN: l3.length === 3 ? Math.log((l3.reduce((a, x) => a + x.tpm, 0) + 1) / (q.r.tpm[0.05] * l3.reduce((a, x) => a + x.min, 0) + 1)) : 0,
      tpaTrend: Math.log((q.r.tpa[0.2] + 0.01) / (q.r.tpa[0.05] + 0.01)), ftPrior: (q.ftA > 20 ? q.ftM / q.ftA : LG.ft) - LG.ft,
      bhOut3: BH[pl.t] * (q.astd3 ?? 0.8), oppPace3: Math.log((ot.a3a / ot.pace) / (LG.tpa / LG.pace)),
    };
    const base = {
      rAst: Object.fromEntries(RAS.map((a) => [a, q.r.ast[a]])), rTpm: Object.fromEntries(RAS.map((a) => [a, q.r.tpm[a]])), rTpa: Object.fromEntries(RAS.map((a) => [a, q.r.tpa[a]])),
      c3m: q.c3m, c3a: q.c3a, ftp: q.ftA > 20 ? q.ftM / q.ftA : LG.ft, lgp3: LG.p3, lgft: LG.ft, cshare: q.cshare ?? 0.25, pc: LG.pc, pa: LG.pa, minP };
    for (const mk of ["ast", "tpm"]) {
      const avg10 = last.reduce((a, x) => a + x[mk], 0) / last.length, rl = real.get(`${g.id}:${pl.id}:${mk}`);
      const synth = avg10 >= 1.5; if (!synth && rl == null) continue;
      rows.push({ mk, date: g.date.slice(0, 10), id: pl.id, y: pl[mk], line: Math.floor(avg10) + 0.5, synth, real: rl ?? null, f, base });
    }
  }
  // ---------------- updates after the game
  const tot = {}; for (const t of teams) { const ps = g.players.filter((p) => p.t === t && p.min); tot[t] = ["ast", "tpm", "tpa", "fgm", "fga", "oreb", "to", "fta", "stl", "pts"].reduce((o, k) => (o[k] = ps.reduce((a, p) => a + (p[k] || 0), 0), o), {}); tot[t].poss = tot[t].fga - tot[t].oreb + tot[t].to + 0.44 * tot[t].fta; }
  const sh = {}; for (const t of teams) sh[t] = { made: 0, astd: 0, c3a: 0, a3: 0, m3: 0 };
  const pq = new Map(), pget = (id) => pq.get(id) || pq.set(id, { a3: 0, ast: 0, c3a: 0, c3m: 0, a3m: 0, t3a: 0, t3m: 0, astd3: 0 }).get(id);
  if (pbp?.shots) for (const s of pbp.shots) { if (s[9] & 65536) continue; const st = s[1] === 0 ? g.home : g.away; const o = sh[st];
    if (s[7] === 3) { o.a3++; if (isCorner(s)) o.c3a++; const x = pget(String(s[0])); x.t3a++; if (isCorner(s)) { x.c3a++; if (s[8]) x.c3m++; } else if (s[8]) x.a3m++; if (s[8]) { x.t3m++; if (s[10]) x.astd3++; } }
    if (s[8]) { o.made++; if (s[10]) { o.astd++; const a = pget(String(s[10])); a.ast++; if (s[7] === 3) a.a3++; } } }
  for (const t of teams) { const o = teams.find((u) => u !== t), tt = T.get(t) || { n: 0 }, A = tot[o], M = tot[t];
    ew(tt, "aAst", A.ast, 0.08); ew(tt, "aFgm", A.fgm, 0.08); ew(tt, "a3m", A.tpm, 0.08); ew(tt, "a3a", A.tpa, 0.08); ew(tt, "stl", M.stl, 0.08);
    ew(tt, "pace", (M.poss + A.poss) / 2, 0.08); ew(tt, "net", M.pts - A.pts, 0.1); ew(tt, "fgmPG", M.fgm, 0.08); ew(tt, "astPG", M.ast, 0.08);
    ew(tt, "fgpF", M.fgm / M.fga, 0.3); ew(tt, "fgpS", M.fgm / M.fga, 0.05); ew(tt, "astPerFgmF", M.ast / Math.max(1, M.fgm), 0.3); ew(tt, "astPerFgmS", M.ast / Math.max(1, M.fgm), 0.05);
    ew(tt, "p3F", (M.tpm + 1) / (M.tpa + 3), 0.3); ew(tt, "p3S", (M.tpm + 1) / (M.tpa + 3), 0.05);
    if (pbp?.shots && sh[o].made) { ew(tt, "aAstd", sh[o].astd / sh[o].made, 0.08); ew(tt, "aC3", sh[o].a3 ? sh[o].c3a / sh[o].a3 : LG.c3a, 0.08); } else { tt.aAstd ??= LG.astd; tt.aC3 ??= LG.c3a; }
    tt.n++; T.set(t, tt);
    lgU("ast", M.ast); lgU("tpm", M.tpm); lgU("tpa", M.tpa); lgU("fgm", M.fgm); lgU("pace", M.poss); lgU("stl", M.stl); if (sh[t].made) { lgU("astd", sh[t].astd / sh[t].made); lgU("c3a", sh[t].a3 ? sh[t].c3a / sh[t].a3 : LG.c3a); }
    let usg = 0; for (const p of g.players) if (p.t === t && p.min) usg += p.fga + 0.44 * p.fta + p.to; ew(tt, "usgPG", usg, 0.08); }
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue;
    const q = P.get(pl.id) || P.set(pl.id, { n: 0, r: { ast: {}, tpm: {}, tpa: {} }, last: [], c3m: 0, c3a: 0, ftM: 0, ftA: 0, cA: 0, tA: 0 }).get(pl.id);
    if (q.lastD && dd - q.lastD > 120 * 864e5) q.n = Math.min(q.n, 4);
    q.n++; ew(q, "min", pl.min, 0.25); ew(q, "minS", pl.min, 0.5); ew(q, pl.st ? "sMin" : "bMin", pl.min, 0.25);
    for (const k of ["ast", "tpm", "tpa"]) for (const a of RAS) ew(q.r[k], a, pl[k] / Math.max(4, pl.min), Math.max(a, 1 / (q.n + 1)));
    ew(q, "astLong", pl.ast / Math.max(4, pl.min), Math.max(0.02, 1 / (q.n + 1))); ew(q, "toR", pl.to / Math.max(4, pl.min), 0.1);
    ew(q, "astPG", pl.ast, 0.15); ew(q, "usgPG", pl.fga + 0.44 * pl.fta + pl.to, 0.15);
    const tmF = tot[pl.t].fgm - pl.fgm; ew(q, "sr", pl.ast / Math.max(1, tmF * pl.min / 48), 0.1);
    q.c3m = q.c3m * 0.985 + pl.tpm; q.c3a = q.c3a * 0.985 + pl.tpa; q.ftM = q.ftM * 0.985 + pl.ftm; q.ftA = q.ftA * 0.985 + pl.fta; lgU("ft", pl.fta ? pl.ftm / pl.fta : LG.ft);
    const x = pq.get(String(pl.id)); if (x) { q.cA = q.cA * 0.97 + x.c3a; q.tA = q.tA * 0.97 + x.t3a; if (q.tA > 5) q.cshare = q.cA / q.tA; if (x.ast) ew(q, "a3share", x.a3 / x.ast, 0.1); if (x.t3m) ew(q, "astd3", x.astd3 / x.t3m, 0.1);
      if (x.c3a) LG.pc += 0.002 * x.c3a * (x.c3m / x.c3a - LG.pc); const ab = x.t3a - x.c3a; if (ab) LG.pa += 0.002 * ab * (x.a3m / ab - LG.pa); }
    if (pl.tpa) LG.p3 += 0.0005 * pl.tpa * (pl.tpm / pl.tpa - LG.p3);
    q.last.push({ ast: pl.ast, tpm: pl.tpm, tpa: pl.tpa, min: pl.min }); if (q.last.length > 20) q.last.shift(); q.lastD = dd;
    for (const [, m] of TM) m.delete(pl.id); (TM.get(pl.t) || TM.set(pl.t, new Map()).get(pl.t)).set(pl.id, dd); }
}

// ------------------------------------------------------------------ evaluation
const evalDates = [...new Set(rows.map((r) => r.date))].sort(), CUT = evalDates[Math.floor(evalDates.length * 0.6)];
function pOverNB(mean, line, d) { const k = Math.floor(line); if (mean <= 0) return 0; let cdf = 0;
  if (!(d > 1e-4)) { let pk = Math.exp(-mean); for (let i = 0; i <= k; i++) { cdf += pk; pk *= mean / (i + 1); } }
  else { const r = 1 / d, p = r / (r + mean); let pk = Math.pow(p, r); for (let i = 0; i <= k; i++) { cdf += pk; pk *= ((i + r) / (i + 1)) * (1 - p); } }
  return Math.min(1, Math.max(0, 1 - cdf)); }
// compound: attempts ~ NB(A, dA), makes | attempts ~ Binomial(n, p)
function pOverCompound(A, p, line, dA) { const k = Math.floor(line), r = dA > 1e-4 ? 1 / dA : null; let cdfMakes = 0, pn = r ? Math.pow(r / (r + A), r) : Math.exp(-A);
  for (let n = 0; n <= 40; n++) { let c = 0, b = Math.pow(1 - p, n); for (let j = 0; j <= Math.min(k, n); j++) { c += b; b *= ((n - j) / (j + 1)) * (p / (1 - p)); } cdfMakes += pn * c; pn *= r ? ((n + r) / (n + 1)) * (A / (r + A)) : A / (n + 1); }
  return Math.min(1, Math.max(0, 1 - cdfMakes)); }
const inSel = (r) => r.synth && r.date < CUT, inTest = (r) => r.synth && r.date >= CUT, inRealOld = (r) => r.real != null && r.date < BCUT, inRealNew = (r) => r.real != null && r.date >= BCUT;
// dispersion by method of moments on the select set
const dispOf = (set, mu) => { let num = 0, den = 0; for (const r of set) { const m = mu(r); num += (r.y - m) ** 2 - m; den += m * m; } return Math.max(0, num / den); };
function metrics(set, prob, lineOf) { let n = 0, br = 0, c = 0, ch = 0, h = 0; const per = [];
  for (const r of set) { const line = lineOf(r), p = prob(r, line), y = r.y > line ? 1 : 0, ok = (p >= 0.5) === (y === 1); n++; br += (p - y) ** 2; h += ok; per.push((p - y) ** 2); if (Math.max(p, 1 - p) >= 0.6) { c++; ch += ok; } }
  return { n, brier: n ? br / n : null, hit: n ? h / n : null, calls60: c, hit60: c ? ch / c : null, per }; }
const sl = (r) => r.line, rlf = (r) => r.real;
function evalModel(mk, mu, opts = {}) { // mu(r) -> mean; returns select / test / real metrics
  const R = rows.filter((r) => r.mk === mk), sel = R.filter(inSel), d = opts.poisson ? 0 : opts.fixedDisp != null ? opts.fixedDisp : dispOf(sel, mu) * (opts.dm ?? 1);
  const prob = opts.prob ? opts.prob(d) : opts.normal ? (r, L) => { const m = mu(r); return 1 - phi((L - m) / Math.sqrt(Math.max(0.3, m + d * m * m))); } : (r, L) => pOverNB(mu(r), L, d);
  const S = metrics(sel, prob, sl), Te = metrics(R.filter(inTest), prob, sl), RO = metrics(R.filter(inRealOld), prob, rlf), RN = metrics(R.filter(inRealNew), prob, rlf);
  return { disp: d, sel: S, test: Te, realOld: RO, realNew: RN }; }
// dispersion: grid on select Brier (absolute values), then held FIXED while screening signals so a signal can only win through the mean
const DGRID = [0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.13, 0.16, 0.2, 0.25, 0.3, 0.4];
function tuneDisp(mk, mu) { let best = null; for (const d of DGRID) { const e = evalModel(mk, mu, { fixedDisp: d }); if (!best || e.sel.brier < best.e.sel.brier) best = { d, e }; } return best; }
const pack = (e, ref) => { const o = { disp: r4(e.disp), selBrier: r4(e.sel.brier), testBrier: r4(e.test.brier), testN: e.test.n, testHit: r4(e.test.hit), testCalls60: e.test.calls60, testHit60: e.test.hit60 == null ? null : r4(e.test.hit60),
  realOldBrier: r4(e.realOld.brier), realOldHit: r4(e.realOld.hit), realOldN: e.realOld.n, realNewBrier: r4(e.realNew.brier), realNewHit: r4(e.realNew.hit), realNewN: e.realNew.n, realNewCalls60: e.realNew.calls60, realNewHit60: e.realNew.hit60 == null ? null : r4(e.realNew.hit60) };
  if (ref) { const dd = e.test.per.map((v, i) => v - ref.test.per[i]), m = dd.reduce((a, b) => a + b, 0) / dd.length, sd = Math.sqrt(dd.reduce((a, b) => a + (b - m) ** 2, 0) / (dd.length - 1));
    o.testDelta = r4(m); o.testDeltaSE = r4(sd / Math.sqrt(dd.length)); o.selDelta = r4(e.sel.brier - ref.sel.brier); o.realNewDelta = r4(e.realNew.brier - ref.realNew.brier); } return o; };

const out = { made: "bs5-ast3", seasonStart: SEASON_START, selectBefore: CUT, bookSelectBefore: BCUT, rows: { ast: rows.filter((r) => r.mk === "ast").length, tpm: rows.filter((r) => r.mk === "tpm").length }, markets: {} };
const minAdj = (r) => r.base.minP * (1 + 0.5 * r.f.miss) * (1 + 0.012 * r.f.home);
// z-score scale per feature (select set)
const sdOf = (mk, k) => { const v = rows.filter((r) => r.mk === mk && inSel(r)).map((r) => r.f[k]), m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1; };
const WGRID = [-0.2, -0.12, -0.08, -0.05, -0.03, -0.015, 0, 0.015, 0.03, 0.05, 0.08, 0.12, 0.2];
function screen(mk, baseMu, feats, opts) {
  const ref = evalModel(mk, baseMu, opts), res = [];
  for (const k of feats) { const sd = sdOf(mk, k); let best = null;
    for (const w of WGRID) { const e = evalModel(mk, (r) => baseMu(r) * Math.exp((w * r.f[k]) / sd), opts); if (!best || e.sel.brier < best.e.sel.brier) best = { w, e }; }
    res.push({ signal: k, wPerSD: best.w, exponentPerUnit: r4(best.w / sd), ...pack(best.e, ref) }); }
  return { base: pack(ref), signals: res.sort((a, b) => a.testDelta - b.testDelta) }; }
function stepwise(mk, baseMu, feats, opts, tol = 0.0002) {
  const sds = Object.fromEntries(feats.map((k) => [k, sdOf(mk, k)])), W = {}; const mu = (r) => baseMu(r) * Math.exp(Object.entries(W).reduce((a, [k, w]) => a + (w * r.f[k]) / sds[k], 0));
  let cur = evalModel(mk, mu, opts).sel.brier; const log = [];
  for (;;) { let best = null;
    for (const k of feats) { if (k in W) continue; for (const w of WGRID) { if (!w) continue; W[k] = w; const b = evalModel(mk, mu, opts).sel.brier; delete W[k]; if (!best || b < best.b) best = { k, w, b }; } }
    if (!best || cur - best.b < tol) break; W[best.k] = best.w; cur = best.b;
    for (const k of Object.keys(W)) { let bw = W[k], bb = cur; for (const w of WGRID) { W[k] = w; const b = evalModel(mk, mu, opts).sel.brier; if (b < bb) { bb = b; bw = w; } } W[k] = bw; cur = bb; if (!bw) delete W[k]; }
    log.push({ add: best.k, selBrier: r4(cur) }); }
  return { weights: Object.fromEntries(Object.entries(W).map(([k, w]) => [k, { wPerSD: w, exponentPerUnit: r4(w / sds[k]) }])), log, mu }; }

// ================= ASSISTS
{ const A = {}; const ra = [0.05, 0.1, 0.2];
  // base candidates (form speed) and distribution choice
  A.bases = {}; for (const a of ra) A.bases["rate_ra" + a + "_NB"] = pack(evalModel("ast", (r) => r.base.rAst[a] * minAdj(r)));
  A.bases["rate_ra0.1_Poisson"] = pack(evalModel("ast", (r) => r.base.rAst[0.1] * minAdj(r), { poisson: true }));
  A.bases["rate_ra0.1_Normal(props-search)"] = pack(evalModel("ast", (r) => r.base.rAst[0.1] * minAdj(r), { normal: true }));
  A.bases["rate_ra0.1_NB_noMissing"] = pack(evalModel("ast", (r) => r.base.rAst[0.1] * r.base.minP * (1 + 0.012 * r.f.home)));
  const bk = ra.map((a) => ["rate_ra" + a + "_NB", a]).sort((x, y) => A.bases[x[0]].selBrier - A.bases[y[0]].selBrier)[0];
  const baseRa = bk[1], baseMu = (r) => r.base.rAst[baseRa] * minAdj(r); A.chosenBase = bk[0];
  const td = tuneDisp("ast", baseMu), O = { fixedDisp: td.d }; A.baseTunedDisp = pack(td.e);
  const feats = ["home", "b2b", "rest3", "blow", "pace", "minTrend", "oppAst", "oppFgm", "oppStl", "oppAstd", "oppAstPace", "tmShoot", "tmAstTrend", "bhOut", "bhOutRole", "scorerOut", "struct", "a3form", "astTo", "astLong", "miss"];
  A.screen = screen("ast", baseMu, feats, O);
  const sw = stepwise("ast", baseMu, feats, O), fd = tuneDisp("ast", sw.mu); A.final = { weights: sw.weights, log: sw.log, ...pack(fd.e, td.e) };
  out.markets.ast = A; }

// ================= THREES
{ const M = {};
  const shrunk = (r, k) => (r.base.c3m + r.base.lgp3 * k) / (r.base.c3a + k);
  M.bases = {};
  for (const a of [0.05, 0.1, 0.2]) M.bases["tpmRate_ra" + a + "_NB"] = pack(evalModel("tpm", (r) => r.base.rTpm[a] * minAdj(r)));
  M.bases["tpmRate_ra0.05_Poisson"] = pack(evalModel("tpm", (r) => r.base.rTpm[0.05] * minAdj(r), { poisson: true }));
  M.bases["tpmRate_ra0.05_Normal"] = pack(evalModel("tpm", (r) => r.base.rTpm[0.05] * minAdj(r), { normal: true }));
  for (const a of [0.05, 0.1, 0.2]) for (const k of [50, 150, 400]) M.bases[`tpaRate_ra${a}_x_shrunkPct_k${k}_NB`] = pack(evalModel("tpm", (r) => r.base.rTpa[a] * minAdj(r) * shrunk(r, k)));
  for (const b of [0.3, 0.6]) M.bases[`tpaRate_ra0.05_x_shrunkPct_k150_ftPrior${b}_NB`] = pack(evalModel("tpm", (r) => r.base.rTpa[0.05] * minAdj(r) * (r.base.c3m + (r.base.lgp3 + b * (r.base.ftp - r.base.lgft)) * 150) / (r.base.c3a + 150)));
  M.bases["tpaRate_ra0.05_x_cornerMixPrior_k150_NB"] = pack(evalModel("tpm", (r) => r.base.rTpa[0.05] * minAdj(r) * (r.base.c3m + (r.base.cshare * r.base.pc + (1 - r.base.cshare) * r.base.pa) * 150) / (r.base.c3a + 150)));
  // compound attempts-NB x binomial makes, dispersion of attempts fitted from the makes-level moments via grid on select
  for (const dA of [0, 0.1, 0.2, 0.3]) M.bases[`compound_tpaNB${dA}_x_shrunkPct_k150`] = pack(evalModel("tpm", (r) => r.base.rTpa[0.05] * minAdj(r) * shrunk(r, 150), { prob: () => (r, L) => pOverCompound(r.base.rTpa[0.05] * minAdj(r), shrunk(r, 150), L, dA) }));
  const nbKeys = Object.keys(M.bases).filter((k) => k.endsWith("_NB")); const bk = nbKeys.sort((x, y) => M.bases[x].selBrier - M.bases[y].selBrier)[0]; M.chosenBase = bk;
  const BM = { tpmRate_: null }; let baseMu;
  { const m = bk.match(/^tpmRate_ra([\d.]+)_NB$/), m2 = bk.match(/^tpaRate_ra([\d.]+)_x_shrunkPct_k(\d+)_NB$/);
    if (m) baseMu = (r) => r.base.rTpm[+m[1]] * minAdj(r); else if (m2) baseMu = (r) => r.base.rTpa[+m2[1]] * minAdj(r) * shrunk(r, +m2[2]);
    else if (/ftPrior/.test(bk)) { const b = +bk.match(/ftPrior([\d.]+)/)[1]; baseMu = (r) => r.base.rTpa[0.05] * minAdj(r) * (r.base.c3m + (r.base.lgp3 + b * (r.base.ftp - r.base.lgft)) * 150) / (r.base.c3a + 150); }
    else baseMu = (r) => r.base.rTpa[0.05] * minAdj(r) * (r.base.c3m + (r.base.cshare * r.base.pc + (1 - r.base.cshare) * r.base.pa) * 150) / (r.base.c3a + 150); }
  const feats = ["home", "b2b", "rest3", "blow", "pace", "minTrend", "opp3m", "opp3a", "opp3p", "oppC3", "oppPace3", "cornerMix", "hot", "hotN", "tpaTrend", "ftPrior", "bhOut", "bhOut3", "scorerOut", "miss"];
  const td = tuneDisp("tpm", baseMu), O = { fixedDisp: td.d }; M.baseTunedDisp = pack(td.e);
  M.screen = screen("tpm", baseMu, feats, O);
  const sw = stepwise("tpm", baseMu, feats, O), fd = tuneDisp("tpm", sw.mu); M.final = { weights: sw.weights, log: sw.log, ...pack(fd.e, td.e) };
  out.markets.tpm = M; }
// ================= FINALISTS: paired comparison vs the props-search-style reference (normal approx, ra 0.1, teammates-out 0.5)
{ const shr = (r, k) => (r.base.c3m + r.base.lgp3 * k) / (r.base.c3a + k), noMiss = (r) => r.base.minP * (1 + 0.012 * r.f.home);
  const realAll = (e) => { const R = [...e.realOld.per, ...e.realNew.per]; return R.reduce((a, b) => a + b, 0) / R.length; };
  const C = {
    ast: [["REF_normal_ra0.1_out0.5", (r) => r.base.rAst[0.1] * minAdj(r), { normal: true }],
      ["A1_NB_ra0.05_out0.5", (r) => r.base.rAst[0.05] * minAdj(r)], ["A2_NB_ra0.05_noOut", (r) => r.base.rAst[0.05] * noMiss(r)], ["A3_NB_ra0.1_out0.5", (r) => r.base.rAst[0.1] * minAdj(r)],
      ["A4_stepwiseFinal", null]],
    tpm: [["REF_normal_tpmRate_ra0.05_out0.5", (r) => r.base.rTpm[0.05] * minAdj(r), { normal: true }],
      ["T1_NB_tpmRate_ra0.05", (r) => r.base.rTpm[0.05] * minAdj(r)], ["T2_NB_tpaRate_ra0.05_x_shrunk3P_k400", (r) => r.base.rTpa[0.05] * minAdj(r) * shr(r, 400)],
      ["T3_NB_tpaRate_ra0.05_x_shrunk3P_k150", (r) => r.base.rTpa[0.05] * minAdj(r) * shr(r, 150)],
      ["T4_compound_tpaNB0.2_x_shrunk3P_k150", (r) => r.base.rTpa[0.05] * minAdj(r) * shr(r, 150), { prob: () => (r, L) => pOverCompound(r.base.rTpa[0.05] * minAdj(r), shr(r, 150), L, 0.2) }],
      ["T5_NB_tpaRate_ra0.05_x_shrunk3P_k400_noOut", (r) => r.base.rTpa[0.05] * noMiss(r) * shr(r, 400)], ["T6_stepwiseFinal", null]] };
  out.finalists = {};
  for (const mk of ["ast", "tpm"]) { const res = {}; let ref = null;
    for (const [name, mu, o] of C[mk]) { let e;
      if (!mu) { const W = out.markets[mk].final.weights, b = C[mk][mk === "ast" ? 1 : 2][1]; const m2 = (r) => b(r) * Math.exp(Object.entries(W).reduce((a, [k, w]) => a + w.exponentPerUnit * r.f[k], 0)); e = tuneDisp(mk, m2).e; }
      else e = o ? evalModel(mk, mu, o) : tuneDisp(mk, mu).e;
      if (!ref) ref = e; const pk = pack(e, ref === e ? null : ref); pk.realAllBrier = r4(realAll(e)); pk.realAllN = e.realOld.n + e.realNew.n;
      const ra = [...e.realOld.per.map((v, i) => v - ref.realOld.per[i]), ...e.realNew.per.map((v, i) => v - ref.realNew.per[i])], m = ra.reduce((a, b) => a + b, 0) / ra.length, sd = Math.sqrt(ra.reduce((a, b) => a + (b - m) ** 2, 0) / (ra.length - 1));
      if (ref !== e) { pk.realAllDelta = r4(m); pk.realAllDeltaSE = r4(sd / Math.sqrt(ra.length)); }
      res[name] = pk; console.log(`FINALIST ${mk} ${name}: ${JSON.stringify(pk)}`); }
    out.finalists[mk] = res; } }
fs.writeFileSync(path.join(DATA, "bs5-ast3.json"), JSON.stringify(out, null, 1));
for (const mk of ["ast", "tpm"]) { const M = out.markets[mk]; console.log(`== ${mk} chosen base ${M.chosenBase}`); for (const [k, v] of Object.entries(M.bases)) console.log(`  base ${k}: sel ${v.selBrier} test ${v.testBrier} hit60 ${v.testHit60} (${v.testCalls60}) realNew ${v.realNewBrier} (${v.realNewN})`);
  for (const s of M.screen.signals) console.log(`  ${s.signal.padEnd(11)} w/sd ${String(s.wPerSD).padEnd(5)} selD ${s.selDelta} testD ${s.testDelta}±${s.testDeltaSE} hit60 ${s.testHit60}(${s.testCalls60}) realNewD ${s.realNewDelta}`);
  console.log("  base tuned disp", JSON.stringify(M.baseTunedDisp));
  console.log("  FINAL", JSON.stringify(M.final.weights), "log", JSON.stringify(M.final.log), "test", M.final.testBrier, "d", M.final.testDelta, "±", M.final.testDeltaSE, "hit60", M.final.testHit60, M.final.testCalls60, "realNew", M.final.realNewBrier, M.final.realNewHit, M.final.realNewN, "realOld", M.final.realOldBrier); }
