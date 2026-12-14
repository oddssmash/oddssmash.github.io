// NBA FORMULA SEARCH (2026-12-14). Thousands of formula variants for every pick type, replayed day by day from the start
// of the 2026-27 regular season (Oct 20). Each prediction only uses games played before it (last season warms the numbers up).
// Honest selection: the season so far is split by date into SELECT (first 60%) and TEST (last 40%); the best variant is
// chosen on SELECT only and judged on TEST next to the production formula. Per-team and per-player choices are kept only if
// they beat the single global choice on TEST. Sportsbook lines (public/data/mainline-log.json, or ML_LOG) are used to grade
// spread, total and props picks, never as an input. Writes data/formula-search.json.
//
//   ML_LOG=<path to mainline-log.json> node scripts/formula-search.mjs
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT, writeJSON } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

const SEASON_START = "2026-10-20";
const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date));
const evalG = games.filter((g) => g.date >= SEASON_START && g.stype === 2), CUT = evalG[Math.floor(evalG.length * 0.6)].date;
const ML = JSON.parse(fs.readFileSync(process.env.ML_LOG || path.join(ROOT, "public", "data", "mainline-log.json"), "utf8"));
const BOOK = new Map(ML.games.map((m) => [m.game, m]));
// sportsbook lines exist only from late November: spread, total and real-line props are split inside that period
const bookDates = ML.games.map((m) => m.date).sort(), BCUT = bookDates[Math.floor(bookDates.length * 0.6)];
const r3 = (x) => Math.round(x * 1000) / 1000, day = (d) => Date.parse(d.slice(0, 10));
console.log(`season games ${evalG.length} (select before ${CUT}), warm-up ${games.length - evalG.length}, book games ${BOOK.size}`);

// ---------------------------------------------------------------- TEAM GAMES: moneyline, spread, total
// state replays: alpha (how fast form moves) x carry (how much of last season carries into the new one)
const ALPHAS = [0.03, 0.05, 0.08, 0.12, 0.2], CARRY = [0, 0.35, 0.7];
const feats = new Map(); // gameId -> { [replayKey]: {o,d (home), o,d (away), sm (season-mean margins), rest} }
for (const a of ALPHAS) for (const c of CARRY) {
  const S = new Map(), LG = { p: 113 }; let season = null; const key = `${a}|${c}`;
  const st = (t) => S.get(t) || S.set(t, { o: 0, d: 0, sm: 0, sn: 0, last: 0 }).get(t);
  for (const g of games) {
    if (g.season !== season) { season = g.season; for (const x of S.values()) { x.o *= c; x.d *= c; x.sm = 0; x.sn = 0; } }
    const H = st(g.home), A = st(g.away), t = day(g.date);
    if (g.date >= SEASON_START && g.stype === 2) { const f = feats.get(g.id) || feats.set(g.id, {}).get(g.id);
      f[key] = { eH: LG.p + (H.o + A.d) / 2, eA: LG.p + (A.o + H.d) / 2, smH: H.sn ? (H.sm / H.sn) * H.sn / (H.sn + 5) + (H.o - H.d) * 5 / (H.sn + 5) : H.o - H.d, smA: A.sn ? (A.sm / A.sn) * A.sn / (A.sn + 5) + (A.o - A.d) * 5 / (A.sn + 5) : A.o - A.d,
        b2bH: t - H.last <= 864e5 * 1.2 ? 1 : 0, b2bA: t - A.last <= 864e5 * 1.2 ? 1 : 0 }; }
    const up = (X, f, al) => { X.o += a * (f - LG.p - X.o); X.d += a * (al - LG.p - X.d); X.sm += f - al; X.sn++; X.last = t; };
    up(H, g.hs, g.as); up(A, g.as, g.hs); LG.p += 0.01 * ((g.hs + g.as) / 2 - LG.p);
  }
}
// known absences: regulars (20+ min a game lately) who sat, valued at their points x 0.5 (replacement scores the rest)
const ABS = new Map(); { const P = new Map(), TM = new Map();
  for (const g of games) { const playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id));
    if (g.date >= SEASON_START && g.stype === 2) { const v = {}; for (const t of [g.home, g.away]) { let s = 0; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (q && !playing.has(id) && q.min >= 20 && day(g.date) - d <= 10 * 864e5) s += q.pts; } v[t] = s; } ABS.set(g.id, v); }
    for (const p of g.players) { if (!p.min || p.dnp) continue; const q = P.get(p.id) || P.set(p.id, { min: p.min, pts: p.pts }).get(p.id); q.min += 0.2 * (p.min - q.min); q.pts += 0.2 * (p.pts - q.pts); (TM.get(p.t) || TM.set(p.t, new Map()).get(p.t)).set(p.id, day(g.date)); } } }

const W = [0, 0.5, 1], HOMES = [1, 2, 2.5, 3, 3.5], REST = [0, 1, 2, 3], ABSW = [0, 0.25, 0.5, 0.75], SHRINK = [1, 0.9, 0.8], TB = [-4, -2, 0, 2, 4], GATE = [0, 1, 2, 3];
const variants = []; for (const a of ALPHAS) for (const c of CARRY) for (const w of W) for (const h of HOMES) for (const r of REST) for (const ab of ABSW) for (const s of SHRINK) variants.push({ a, c, w, h, r, ab, s });
const proj = (g, v) => { const f = feats.get(g.id)?.[`${v.a}|${v.c}`]; if (!f) return null; const ab = ABS.get(g.id) || {};
  const emH = f.eH - f.eA, sm = (f.smH - f.smA) / 2; let m = (1 - v.w) * emH + v.w * sm + v.h - v.r * (f.b2bH - f.b2bA) - v.ab * 0.5 * ((ab[g.home] || 0) - (ab[g.away] || 0));
  m *= v.s; const tot = f.eH + f.eA - 0.5 * v.ab * 0.5 * ((ab[g.home] || 0) + (ab[g.away] || 0)); return { m, tot }; };
const bookHomeSpread = (b) => (b?.spread?.line == null ? null : (b.spread.pick === b.home ? -b.spread.line : b.spread.line)); // book's expected home margin
const SD_M = 12.5;
function scoreTeam(v, part) {
  let n = 0, hit = 0, br = 0, sN = 0, sHit = 0, tN = 0, tHit = 0; const sG = [], tG = [];
  for (const g of evalG) { const p = proj(g, v); if (!p) continue; const fm = g.hs - g.as; if (fm === 0) continue;
    const inBook = (g.date < BCUT) === (part === "select");
    if ((g.date < CUT) !== (part === "select")) { if (!inBook) continue; } else if (inBook) {} 
    const mlIn = (g.date < CUT) === (part === "select");
    const q = 1 - phi(-p.m / SD_M); if (mlIn) { n++; br += (q - (fm > 0 ? 1 : 0)) ** 2; if ((p.m > 0) === (fm > 0)) hit++; }
    if (!inBook) continue;
    const b = BOOK.get(g.id), hl = bookHomeSpread(b); if (hl != null && fm !== hl) { const edge = p.m - hl; sG.push([Math.abs(edge), (edge > 0) === (fm > hl)]); }
    if (b?.total?.line != null) { const tot = g.hs + g.as; if (tot !== b.total.line) for (const tb of TB) tG.push([tb, Math.abs(p.tot + tb - b.total.line), (p.tot + tb > b.total.line) === (tot > b.total.line)]); } }
  const gate = (arr, k) => { const x = arr.filter((e) => e[0] >= k); return { n: x.length, hit: x.filter((e) => e[1]).length }; };
  return { ml: { n, hit, rate: n ? hit / n : 0, brier: n ? br / n : 1 }, spread: Object.fromEntries(GATE.map((k) => [k, gate(sG, k)])), total: Object.fromEntries(TB.map((tb) => [tb, Object.fromEntries(GATE.map((k) => [k, (() => { const x = tG.filter((e) => e[0] === tb && e[1] >= k); return { n: x.length, hit: x.filter((e) => e[2]).length }; })()]))])) };
}
const S1 = variants.map((v) => ({ v, sel: scoreTeam(v, "select") }));
const pickBest = (arr, f, minN) => arr.map((x) => ({ ...x, ...f(x) })).filter((y) => y.n >= minN).sort((a, b) => b.rate - a.rate || b.n - a.n)[0];
// moneyline: best by SELECT Brier (hit rate is coarse on ~220 games), report hit rate too
const mlBest = [...S1].sort((a, b) => a.sel.ml.brier - b.sel.ml.brier)[0];
const spreadBest = pickBest(S1.flatMap((x) => GATE.map((k) => ({ ...x, k }))), (y) => ({ n: y.sel.spread[y.k].n, rate: y.sel.spread[y.k].hit / Math.max(1, y.sel.spread[y.k].n) }), 30);
const totalBest = pickBest(S1.flatMap((x) => TB.flatMap((tb) => GATE.map((k) => ({ ...x, tb, k })))), (y) => ({ n: y.sel.total[y.tb][y.k].n, rate: y.sel.total[y.tb][y.k].hit / Math.max(1, y.sel.total[y.tb][y.k].n) }), 30);
const T = (v) => scoreTeam(v, "test");
// production baseline on the same games: the published pre-game projections in the sportsbook log (only games with a line)
const prod = { select: { ml: [0, 0], sp: [0, 0], to: [0, 0] }, test: { ml: [0, 0], sp: [0, 0], to: [0, 0] } };
for (const m of ML.games) { const P = prod[m.date < BCUT ? "select" : "test"]; if (m.ml?.status === "hit" || m.ml?.status === "miss") { P.ml[0]++; if (m.ml.status === "hit") P.ml[1]++; } if (m.spread?.status === "hit" || m.spread?.status === "miss") { P.sp[0]++; if (m.spread.status === "hit") P.sp[1]++; } if (m.total?.status === "hit" || m.total?.status === "miss") { P.to[0]++; if (m.total.status === "hit") P.to[1]++; } }
// our variant's ML on the same book games only (fair comparison with production)
const mlOnBook = (v, part) => { let n = 0, hit = 0; for (const g of evalG) { if ((g.date < BCUT) !== (part === "select") || !BOOK.has(g.id)) continue; const p = proj(g, v); if (!p || g.hs === g.as) continue; n++; if ((p.m > 0) === (g.hs > g.as)) hit++; } return { n, hit }; };
// per-team choice for moneyline: each team gets the variant (from the top 50 global) that did best on its SELECT games
const top50 = [...S1].sort((a, b) => a.sel.ml.brier - b.sel.ml.brier).slice(0, 50).map((x) => x.v);
const perTeam = (() => { const teams = new Set(evalG.flatMap((g) => [g.home, g.away])), choice = {};
  const tGames = (t, part) => evalG.filter((g) => (g.home === t || g.away === t) && (g.date < CUT) === (part === "select"));
  for (const t of teams) { let best = null; for (const v of top50) { let h = 0, n = 0; for (const g of tGames(t, "select")) { const p = proj(g, v); if (!p || g.hs === g.as) continue; n++; if ((p.m > 0) === (g.hs > g.as)) h++; } if (!best || h > best.h) best = { v, h, n }; } choice[t] = best.v; }
  let n = 0, hit = 0; for (const g of evalG) { if (g.date < CUT || g.hs === g.as) continue; const a = proj(g, choice[g.home]), b = proj(g, choice[g.away]); if (!a || !b) continue; const m = (a.m + b.m) / 2; n++; if ((m > 0) === (g.hs > g.as)) hit++; } return { n, hit, rate: r3(hit / n) }; })();
const tm = T(mlBest.v), ts = T(spreadBest.v), tt = T(totalBest.v);
const team = {
  variants: variants.length,
  moneyline: { params: mlBest.v, select: { ...mlBest.sel.ml, rate: r3(mlBest.sel.ml.rate), brier: r3(mlBest.sel.ml.brier) }, test: { n: tm.ml.n, hit: tm.ml.hit, rate: r3(tm.ml.rate), brier: r3(tm.ml.brier) },
    onBookGames: { variant: mlOnBook(mlBest.v, "test"), production: { n: prod.test.ml[0], hit: prod.test.ml[1] } }, perTeamChoice: perTeam },
  spread: { params: { ...spreadBest.v, minEdge: spreadBest.k }, select: { n: spreadBest.n, rate: r3(spreadBest.rate) }, test: { ...ts.spread[spreadBest.k], rate: r3(ts.spread[spreadBest.k].hit / Math.max(1, ts.spread[spreadBest.k].n)) }, production: { n: prod.test.sp[0], hit: prod.test.sp[1] } },
  total: { params: { ...totalBest.v, bias: totalBest.tb, minEdge: totalBest.k }, select: { n: totalBest.n, rate: r3(totalBest.rate) }, test: { ...tt.total[totalBest.tb][totalBest.k], rate: r3(tt.total[totalBest.tb][totalBest.k].hit / Math.max(1, tt.total[totalBest.tb][totalBest.k].n)) }, production: { n: prod.test.to[0], hit: prod.test.to[1] } },
};
console.log("team markets:", JSON.stringify(team));

// ---------------------------------------------------------------- PLAYER PROPS (points, rebounds, assists, threes)
const STATS = ["pts", "reb", "ast", "tpm"], RA = [0.05, 0.1, 0.2, 0.3], MA = [0.1, 0.25, 0.4];
const OPPX = [0, 0.5, 1], OUTB = [0, 0.5, 1], BIAS = [0.94, 0.97, 1], DISP = [0.85, 1, 1.15, 1.3], HOMEP = [0, 1];
// prop rows per state replay: for each player-game in the season, the inputs each variant needs
const rowsBy = {}; // `${ra}|${ma}` -> rows
const real = new Map(); for (const m of ML.games) for (const q of m.props || []) if (q.status === "hit" || q.status === "miss") real.set(`${m.game}:${q.player.id}:${q.fam}`, q);
for (const ra of RA) for (const ma of MA) {
  const P = new Map(), TA = new Map(), LGs = { pts: 0.48, reb: 0.21, ast: 0.12, tpm: 0.05 }, TM = new Map(), rows = []; // rates per minute
  const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
  for (const g of games) {
    const playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id)), dd = day(g.date), MISS = {};
    for (const t of [g.home, g.away]) { let m = 0; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (q && !playing.has(id) && q.min >= 20 && dd - d <= 10 * 864e5) m += q.min; } MISS[t] = Math.min(0.4, m / 240); }
    if (g.date >= SEASON_START && g.stype === 2) for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue; const opp = pl.t === g.home ? g.away : g.home, oa = TA.get(opp);
      const minP = pl.st ? (q.sMin ?? q.min) : (q.bMin ?? q.min); if (minP < 14) continue;
      for (const s of STATS) { const avg10 = q.last.slice(-10).reduce((a, x) => a + x[s], 0) / Math.min(10, q.last.length); if (s !== "pts" && avg10 < 1.5) continue;
        const rk = `${g.id}:${pl.id}:${s}`, rq = real.get(rk);
        rows.push({ id: pl.id, t: pl.t, date: g.date, s, rate: q.r[s], minP, opp: oa ? (oa[s] / (LGs[s] * 240)) : 1, home: pl.t === g.home ? 1 : -1, miss: MISS[pl.t], y: pl[s], line: Math.floor(avg10) + 0.5, real: rq ? rq.line : null, realY: rq ? rq.actual : null, realSide: rq?.side, realP: rq?.p }); } }
    // updates
    for (const t of [g.home, g.away]) { const o = TA.get(t) || TA.set(t, {}).get(t), opp = t === g.home ? g.away : g.home; for (const s of STATS) { const allowed = g.players.filter((p) => p.t === opp && p.min).reduce((a, p) => a + p[s], 0); ew(o, s, allowed, 0.05); } }
    for (const s of STATS) { const tot = g.players.reduce((a, p) => a + (p.min ? p[s] : 0), 0), mins = g.players.reduce((a, p) => a + (p.min || 0), 0); if (mins) LGs[s] += 0.01 * (tot / mins - LGs[s]); }
    for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id) || P.set(pl.id, { n: 0, r: {}, last: [] }).get(pl.id); q.n++; ew(q, "min", pl.min, ma); ew(q, pl.st ? "sMin" : "bMin", pl.min, ma); for (const s of STATS) ew(q.r, s, pl[s] / pl.min, ra); q.last.push(pl); if (q.last.length > 20) q.last.shift(); (TM.get(pl.t) || TM.set(pl.t, new Map()).get(pl.t)).set(pl.id, dd); }
  }
  rowsBy[`${ra}|${ma}`] = rows;
}
// dispersion per stat (variance / mean of the result around a plain projection), from SELECT rows of the base replay
const base = rowsBy["0.1|0.25"], DSP = {}; for (const s of STATS) { const r = base.filter((x) => x.s === s && x.date < CUT); const mu = (x) => x.rate * x.minP; DSP[s] = r.reduce((a, x) => a + (x.y - mu(x)) ** 2, 0) / Math.max(1, r.reduce((a, x) => a + mu(x), 0)); }
const meanOf = (x, v) => x.rate * x.minP * (v.ox ? Math.pow(Math.max(0.6, Math.min(1.6, x.opp)), v.ox * 0.6) : 1) * (1 + 0.012 * v.hp * x.home) * (1 + v.ob * x.miss) * v.b;
const pOverN = (mu, line, s, dm) => 1 - phi((line - mu) / Math.max(0.4, dm * Math.sqrt(Math.max(0.3, DSP[s] * mu))));
const pVar = []; for (const ra of RA) for (const ma of MA) for (const ox of OPPX) for (const ob of OUTB) for (const b of BIAS) for (const dm of DISP) for (const hp of HOMEP) pVar.push({ ra, ma, ox, ob, b, dm, hp });
function scoreProps(v, s, part, useReal) {
  let n = 0, br = 0, cN = 0, cHit = 0; for (const x of rowsBy[`${v.ra}|${v.ma}`]) { if (x.s !== s || (x.date < (useReal ? BCUT : CUT)) !== (part === "select")) continue; const line = useReal ? x.real : x.line; if (line == null) continue; const yv = useReal ? x.realY : x.y;
    const q = pOverN(meanOf(x, v), line, s, v.dm), y = yv > line ? 1 : 0; n++; br += (q - y) ** 2; if (Math.max(q, 1 - q) >= 0.6) { cN++; if ((q >= 0.5) === (y === 1)) cHit++; } }
  return { n, brier: n ? br / n : 1, calls60: cN, hit60: cHit, rate60: cN ? cHit / cN : 0 };
}
const props = {};
for (const s of STATS) {
  // choose on SELECT synthetic lines by Brier (thousands of lines: stable), then judge on TEST real sportsbook lines
  const ranked = pVar.map((v) => ({ v, sel: scoreProps(v, s, "select", false) })).sort((a, b) => a.sel.brier - b.sel.brier);
  const best = ranked[0], prodV = { ra: 0.1, ma: 0.25, ox: 1, ob: s === "pts" || s === "reb" ? 0.5 : 0, b: 0.97, dm: 1, hp: 1 };
  // second route: choose on SELECT real lines by 60%+ hit rate (small sample: optimism shown by TEST)
  const realRanked = pVar.map((v) => ({ v, sel: scoreProps(v, s, "select", true) })).filter((x) => x.sel.calls60 >= 25).sort((a, b) => b.sel.rate60 - a.sel.rate60);
  const rb = realRanked[0];
  props[s] = { variants: pVar.length, dispersion: r3(DSP[s]),
    bySyntheticBrier: { params: best.v, selectBrier: r3(best.sel.brier), testSynthetic: (() => { const t = scoreProps(best.v, s, "test", false); return { n: t.n, brier: r3(t.brier), calls60: t.calls60, rate60: r3(t.rate60) }; })(), testReal: (() => { const t = scoreProps(best.v, s, "test", true); return { n: t.n, brier: r3(t.brier), calls60: t.calls60, rate60: r3(t.rate60) }; })() },
    byRealHitRate: rb ? { params: rb.v, select: { calls60: rb.sel.calls60, rate60: r3(rb.sel.rate60) }, testReal: (() => { const t = scoreProps(rb.v, s, "test", true); return { n: t.n, calls60: t.calls60, rate60: r3(t.rate60), brier: r3(t.brier) }; })() } : null,
    productionLike: { params: prodV, testSynthetic: (() => { const t = scoreProps(prodV, s, "test", false); return { brier: r3(t.brier), calls60: t.calls60, rate60: r3(t.rate60) }; })(), testReal: (() => { const t = scoreProps(prodV, s, "test", true); return { n: t.n, brier: r3(t.brier), calls60: t.calls60, rate60: r3(t.rate60) }; })() } };
  // per-player choice among the top 30 global variants: chosen on his SELECT synthetic lines, judged on TEST synthetic
  const top = ranked.slice(0, 30).map((x) => x.v), byP = new Map();
  for (const v of top) for (const x of rowsBy[`${v.ra}|${v.ma}`]) { if (x.s !== s) continue; const k = x.id, o = byP.get(k) || byP.set(k, new Map()).get(k), key = JSON.stringify(v), e = o.get(key) || o.set(key, { sel: 0, seln: 0, test: new Map(), v }).get(key); const q = pOverN(meanOf(x, v), x.line, s, v.dm), y = x.y > x.line ? 1 : 0;
    if (x.date < CUT) { e.sel += (q - y) ** 2; e.seln++; } else e.test.set(x.date, [q, y]); }
  let gB = 0, pB = 0, n = 0; const gk = JSON.stringify(best.v); for (const [, o] of byP) { const g = o.get(gk); if (!g || g.seln < 8) continue; const ch = [...o.values()].sort((a, b) => a.sel / a.seln - b.sel / b.seln)[0]; for (const [d, a] of g.test) { const b = ch.test.get(d); if (!b) continue; gB += (a[0] - a[1]) ** 2; pB += (b[0] - b[1]) ** 2; n++; } }
  props[s].perPlayerChoice = { n, globalBrier: r3(gB / n), perPlayerBrier: r3(pB / n), helps: pB < gB };
}
console.log("props:", JSON.stringify(props));
writeJSON(path.join(DATA, "formula-search.json"), { updated: new Date().toISOString(), seasonStart: SEASON_START, selectBefore: CUT, games: evalG.length, team, props }, true);
