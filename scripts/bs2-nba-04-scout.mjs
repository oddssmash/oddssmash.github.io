// Brainstormer 2, NBA #04 (2026-12-14): REBOUNDS and ASSISTS props, scout lens.
// Idea: a rebound is a share of the missed shots that happen while you are on the floor; an assist is a share of the
// shots your teammates take while you are on the floor, times how often they go in. So we rebuild lineups from the
// pbp substitutions, count rebound chances (missed FG + missed last FT) and teammate FGA/FGM on floor for every player,
// and project: reb = min/48 * (oreb share * own-team misses + dreb share * opponent misses), with misses taken from the
// two teams' miss environments; ast = min * (ast per teammate make) * (teammate FGA per on-floor min) * expected FG%
// (a luck-neutral "potential assists" proxy). Teammate-out redistribution and last-N windows are compared.
// Walk-forward: every row uses only games before it. Eval rows: current season (regular season from 2026-10-20).
// Fits (bias, dispersion, weights) use the OLDER 60% of eval dates with synthetic lines floor(avg10)+0.5; judged on the newer
// 40% and on real graded lines from our site's mainline log (split 60/40 by book date). Lines never enter a projection.
// Usage: node scripts/bs2-nba-04-scout.mjs [mainline-log path]   -> writes data/bs2-nba-04-scout.json
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./lib/util.mjs";

const MLF = process.argv[2] || path.join(DATA, "bs2-nba-04-mlog.json"); // fetched from https://oddssmash.github.io/nba/data/mainline-log.json
const SEASON_START = "2026-10-20", day = (d) => Date.parse(d.slice(0, 10)), r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
let seed = 4; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
const pbpOf = (id) => { try { const p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", `${id}.json`), "utf8")); return p.np ? null : p; } catch { return null; } };
const ML = JSON.parse(fs.readFileSync(MLF, "utf8"));
const real = new Map(); // key game:player:fam -> graded pick
for (const m of ML.games) for (const q of m.props || []) if ((q.status === "hit" || q.status === "miss") && (q.fam === "reb" || q.fam === "ast")) real.set(`${m.game}:${q.player.id}:${q.fam}`, { line: q.line, side: q.side, p: q.p, hit: q.status === "hit" ? 1 : 0 });
const bookDates = [...new Set(ML.games.map((m) => m.date.slice(0, 10)))].sort(), BCUT = bookDates[Math.floor(bookDates.length * 0.6)];

// ------------------------------------------------------------------ lineup reconstruction from pbp
const LV = { games: 0, teamGamesOk: 0, teamGamesBad: 0, minAbsErr: [], ftLastMiss: 0, fgMiss: 0 };
function lineups(g, pbp) { // returns Map pid -> {sec, oc, dc, tFga, tFgm} for teams whose lineups reconstruct cleanly, or null
  if (!pbp?.shots || !pbp.subs) return null;
  const sideTeam = (s) => (s === 0 ? g.home : g.away);
  const ev = [];
  for (const s of pbp.shots) ev.push({ per: s[2], clk: s[3], o: 0, k: "shot", side: s[1], pid: String(s[0]), made: s[8] });
  for (const s of pbp.subs) ev.push({ per: s[0], clk: s[1], o: 1, k: "sub", side: s[2], pin: String(s[3]), pout: String(s[4]) });
  for (const f of pbp.ft || []) ev.push({ per: f[2], clk: f[3], o: 2, k: "ft", side: f[1], pid: String(f[0]), made: f[4], last: Math.floor(f[5] / 10) === f[5] % 10 });
  ev.sort((a, b) => a.per - b.per || b.clk - a.clk || a.o - b.o);
  const nPer = Math.max(g.periods || 4, ...ev.map((e) => e.per)), out = new Map(), ok = { [g.home]: true, [g.away]: true };
  const S = (pid) => out.get(pid) || out.set(pid, { sec: 0, oc: 0, dc: 0, tFga: 0, tFgm: 0 }).get(pid);
  let prevEnd = { [g.home]: new Set(g.players.filter((p) => p.t === g.home && p.st).map((p) => p.id)), [g.away]: new Set(g.players.filter((p) => p.t === g.away && p.st).map((p) => p.id)) };
  for (let per = 1; per <= nPer; per++) {
    const pe = ev.filter((e) => e.per === per), len = per <= 4 ? 720 : 300, on = {};
    for (const t of [g.home, g.away]) { // period starters: first event is not a sub-in
      const first = new Map();
      for (const e of pe) { if (sideTeam(e.side) !== t) continue;
        if (e.k === "sub") { if (!first.has(e.pin)) first.set(e.pin, "in"); if (!first.has(e.pout)) first.set(e.pout, "act"); }
        else if (!first.has(e.pid)) first.set(e.pid, "act"); }
      let st = per === 1 ? new Set(prevEnd[t]) : new Set([...first].filter(([, v]) => v === "act").map(([k]) => k));
      if (per > 1 && st.size < 5) for (const p of prevEnd[t]) if (st.size < 5 && !first.has(p)) st.add(p);
      if (st.size !== 5) ok[t] = false; on[t] = st; }
    let clk = len;
    const tick = (c) => { const dt = clk - c; if (dt > 0) for (const t of [g.home, g.away]) for (const p of on[t]) S(p).sec += dt; clk = c; };
    for (const e of pe) { tick(Math.min(clk, e.clk)); const t = sideTeam(e.side), o = t === g.home ? g.away : g.home;
      if (e.k === "sub") { on[t].delete(e.pout); on[t].add(e.pin); continue; }
      if (e.k === "shot") { for (const p of on[t]) if (p !== e.pid) { S(p).tFga++; if (e.made) S(p).tFgm++; }
        if (!e.made) { LV.fgMiss++; for (const p of on[t]) S(p).oc++; for (const p of on[o]) S(p).dc++; } }
      if (e.k === "ft" && e.last && !e.made) { LV.ftLastMiss++; for (const p of on[t]) S(p).oc++; for (const p of on[o]) S(p).dc++; } }
    tick(0); for (const t of [g.home, g.away]) { if (on[t].size !== 5) ok[t] = false; prevEnd[t] = on[t]; } }
  LV.games++; const res = new Map();
  for (const t of [g.home, g.away]) { if (!ok[t]) { LV.teamGamesBad++; continue; } LV.teamGamesOk++;
    for (const p of g.players) if (p.t === t && p.min && !p.dnp) { const x = out.get(p.id) || { sec: 0, oc: 0, dc: 0, tFga: 0, tFgm: 0 }; LV.minAbsErr.push(Math.abs(x.sec / 60 - p.min)); res.set(p.id, x); } }
  return res;
}

// ------------------------------------------------------------------ walk-forward state
const P = new Map(), T = new Map(), TM = new Map();
const LG = { fgp: 0.47, missP48: 47, pace: 99 };
const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
const WINS = [10, 15, 20, 30, 50];
const rows = [];
const sumW = (arr, k) => arr.reduce((a, x) => a + (x[k] || 0), 0);
for (const g of games) {
  const pbp = pbpOf(g.id), dd = day(g.date), teams = [g.home, g.away], playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id));
  const OUT = {};
  for (const t of teams) { let rs = 0, as = 0; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!q || dd - d > 10 * 864e5 || playing.has(id) || q.min < 20) continue; rs += q.rebSh || 0; as += q.astSh || 0; }
    OUT[t] = { reb: Math.min(0.5, rs), ast: Math.min(0.6, as) }; }
  if (g.season === 2027 && g.stype === 2 && g.date >= SEASON_START) for (const pl of g.players) {
    if (!pl.min || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue;
    const minP = pl.st ? (q.sMin ?? q.min) : (q.bMin ?? q.min); if (minP < 14) continue;
    const opp = pl.t === g.home ? g.away : g.home, ot = T.get(opp), tt = T.get(pl.t); if (!ot || !tt || ot.n < 5 || tt.n < 5) continue;
    const L = q.last, l10 = L.slice(-10), cur = L.filter((x) => x.s === 2027);
    const proj = { reb: {}, ast: {} };
    for (const mk of ["reb", "ast"]) {
      for (const N of WINS) { const w = L.slice(-N); proj[mk]["win" + N] = (sumW(w, mk) / Math.max(1, sumW(w, "min"))) * minP; }
      proj[mk].season = cur.length >= 5 ? (sumW(cur, mk) / Math.max(1, sumW(cur, "min"))) * minP : proj[mk].win15;
      proj[mk].ewma = q.r[mk] * minP; }
    // scout rebound projection: shares of chances x expected chances
    const pk = L.filter((x) => x.pbp).slice(-20);
    let scoutReb = null, scoutAst = null, scoutAstRaw = null, envR = 1;
    if (pk.length >= 6) {
      const shO = sumW(pk, "oreb") / Math.max(1, sumW(pk, "oc")), shD = sumW(pk, "dreb") / Math.max(1, sumW(pk, "dc"));
      const ownMiss = (tt.missF + ot.missA) / 2, oppMiss = (ot.missF + tt.missA) / 2; // per 48
      const ownBase = tt.missF, oppBase = tt.missA; envR = (ownMiss + oppMiss) / (ownBase + oppBase);
      scoutReb = (minP / 48) * (shO * ownMiss + shD * oppMiss);
      // assists: ast per teammate make, teammate FGA per on-floor minute, expected FG% of this matchup
      const onMin = sumW(pk, "sec") / 60, apm = sumW(pk, "ast") / Math.max(1, sumW(pk, "tFgm")), fgaPm = sumW(pk, "tFga") / Math.max(1, onMin);
      const realizedFg = sumW(pk, "tFgm") / Math.max(1, sumW(pk, "tFga")), expFg = (tt.fgpF + ot.fgpA) / 2;
      const paceR = ((tt.pace + ot.pace) / 2) / tt.pace;
      scoutAst = minP * apm * fgaPm * expFg * paceR; scoutAstRaw = minP * apm * fgaPm * realizedFg; // raw = same as window rate
      proj.ast.luck = Math.log(realizedFg / expFg); }
    const minSd = Math.sqrt(l10.reduce((a, x) => a + (x.min - q.min) ** 2, 0) / l10.length);
    for (const mk of ["reb", "ast"]) {
      const avg10 = l10.reduce((a, x) => a + x[mk], 0) / l10.length, rl = real.get(`${g.id}:${pl.id}:${mk}`);
      const synth = avg10 >= 1.5; if (!synth && !rl) continue;
      rows.push({ mk, date: g.date.slice(0, 10), gid: g.id, id: pl.id, y: pl[mk], ymin: pl.min, line: Math.floor(avg10) + 0.5, synth, real: rl || null,
        p: proj[mk], scout: mk === "reb" ? scoutReb : scoutAst, scoutRaw: mk === "ast" ? scoutAstRaw : null, envR, out: OUT[pl.t][mk], ownSh: mk === "reb" ? q.rebSh : q.astSh,
        minP, minStable: minSd / Math.max(1, q.min), minTrend: Math.log(Math.max(5, q.minS) / Math.max(5, q.min)), pos: pl.pos, st: pl.st });
    }
  }
  // ---------------- updates after the game
  const LU = lineups(g, pbp), gm = 48 + 5 * Math.max(0, (g.periods || 4) - 4);
  const tot = {}; for (const t of teams) { const ps = g.players.filter((p) => p.t === t && p.min); tot[t] = ["reb", "ast", "fgm", "fga", "oreb", "to", "fta", "ftm"].reduce((o, k) => (o[k] = ps.reduce((a, p) => a + (p[k] || 0), 0), o), {}); tot[t].poss = tot[t].fga - tot[t].oreb + tot[t].to + 0.44 * tot[t].fta; tot[t].miss = tot[t].fga - tot[t].fgm + 0.44 * (tot[t].fta - tot[t].ftm) * 0.5; }
  for (const t of teams) { const o = teams.find((u) => u !== t), tt = T.get(t) || { n: 0 }, A = tot[o], M = tot[t];
    ew(tt, "missF", (M.miss * 48) / gm, 0.08); ew(tt, "missA", (A.miss * 48) / gm, 0.08); ew(tt, "pace", ((M.poss + A.poss) / 2) * 48 / gm, 0.08);
    ew(tt, "fgpF", M.fgm / M.fga, 0.08); ew(tt, "fgpA", A.fgm / A.fga, 0.08); tt.n++; T.set(t, tt);
    LG.fgp += 0.01 * (M.fgm / M.fga - LG.fgp); }
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue;
    const q = P.get(pl.id) || P.set(pl.id, { n: 0, r: {}, last: [] }).get(pl.id);
    if (q.lastD && dd - q.lastD > 120 * 864e5) q.n = Math.min(q.n, 4);
    q.n++; ew(q, "min", pl.min, 0.25); ew(q, "minS", pl.min, 0.5); ew(q, pl.st ? "sMin" : "bMin", pl.min, 0.25);
    for (const k of ["reb", "ast"]) ew(q.r, k, pl[k] / Math.max(4, pl.min), Math.max(0.1, 1 / (q.n + 1)));
    ew(q, "rebSh", pl.reb / Math.max(1, tot[pl.t].reb), 0.15); ew(q, "astSh", pl.ast / Math.max(1, tot[pl.t].ast), 0.15);
    const lu = LU?.get(pl.id);
    q.last.push({ s: g.season, reb: pl.reb, oreb: pl.oreb, dreb: pl.dreb, ast: pl.ast, min: pl.min, pbp: lu ? 1 : 0, sec: lu?.sec || 0, oc: lu?.oc || 0, dc: lu?.dc || 0, tFga: lu?.tFga || 0, tFgm: lu?.tFgm || 0 });
    if (q.last.length > 50) q.last.shift(); q.lastD = dd;
    for (const [, m] of TM) m.delete(pl.id); (TM.get(pl.t) || TM.set(pl.t, new Map()).get(pl.t)).set(pl.id, dd); }
}

// ------------------------------------------------------------------ evaluation helpers
const evalDates = [...new Set(rows.map((r) => r.date))].sort(), CUT = evalDates[Math.floor(evalDates.length * 0.6)];
function pOverNB(mean, line, d) { const k = Math.floor(line); if (!(mean > 0)) return 0; let cdf = 0;
  if (!(d > 1e-4)) { let pk = Math.exp(-mean); for (let i = 0; i <= k; i++) { cdf += pk; pk *= mean / (i + 1); } }
  else { const r = 1 / d, p = r / (r + mean); let pk = Math.pow(p, r); for (let i = 0; i <= k; i++) { cdf += pk; pk *= ((i + r) / (i + 1)) * (1 - p); } }
  return Math.min(0.999, Math.max(0.001, 1 - cdf)); }
const inSel = (r) => r.synth && r.date < CUT, inTest = (r) => r.synth && r.date >= CUT, inRO = (r) => r.real && r.date < BCUT, inRN = (r) => r.real && r.date >= BCUT;
const dispOf = (set, mu) => { let num = 0, den = 0; for (const r of set) { const m = mu(r); num += (r.y - m) ** 2 - m; den += m * m; } return Math.max(0, num / den); };
const wilson = (k, n) => { if (!n) return null; const z = 1.96, ph = k / n, d = 1 + z * z / n, c = (ph + z * z / (2 * n)) / d, h = (z * Math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n))) / d; return [r4(c - h), r4(c + h)]; };
function synM(set, pOver) { let n = 0, br = 0, ll = 0, h = 0, c = 0, ch = 0; for (const r of set) { const p = pOver(r, r.line), y = r.y > r.line ? 1 : 0; n++; br += (p - y) ** 2; ll -= Math.log(y ? p : 1 - p); h += (p >= 0.5) === (y === 1); if (Math.max(p, 1 - p) >= 0.6) { c++; ch += (p >= 0.5) === (y === 1); } }
  return { n, brier: r4(br / n), logloss: r4(ll / n), hit: r4(h / n), calls60: c, hit60: r4(ch / c) }; }
function realM(set, pOver) { // Brier of our P(over) at the real line, plus: hit rate of the site's picks when we agree (p_side >= .5)
  let n = 0, br = 0, ag = 0, agh = 0; for (const r of set) { const p = pOver(r, r.real.line), y = r.y > r.real.line ? 1 : 0; n++; br += (p - y) ** 2; const ps = r.real.side === "over" ? p : 1 - p; if (ps >= 0.5) { ag++; agh += r.real.hit; } }
  return { n, brier: r4(br / n), agreeN: ag, agreeHit: r4(agh / ag) }; }
function bootDiff(set, pa, pb, B = 1000) { // date-block bootstrap of Brier(a) - Brier(b), fixed seed
  const by = new Map(); for (const r of set) { const y = r.y > r.line ? 1 : 0; const d = (pa(r, r.line) - y) ** 2 - (pb(r, r.line) - y) ** 2; const o = by.get(r.date) || by.set(r.date, [0, 0]).get(r.date); o[0] += d; o[1]++; }
  const D = [...by.values()], est = D.reduce((a, x) => a + x[0], 0) / D.reduce((a, x) => a + x[1], 0), bs = [];
  for (let b = 0; b < B; b++) { let s = 0, n = 0; for (let i = 0; i < D.length; i++) { const x = D[Math.floor(rnd() * D.length)]; s += x[0]; n += x[1]; } bs.push(s / n); }
  bs.sort((a, b) => a - b); return { diff: r4(est), ci95: [r4(bs[Math.floor(B * 0.025)]), r4(bs[Math.floor(B * 0.975)])] }; }

const OUTJ = { made: new Date().toISOString(), mlLog: MLF, mlUpdated: ML.updated, seasonStart: SEASON_START, selectBefore: CUT, bookSelectBefore: BCUT, evalDates: [evalDates[0], evalDates.at(-1)],
  lineupCheck: { games: LV.games, teamGamesOk: LV.teamGamesOk, teamGamesBad: LV.teamGamesBad, minMAE: r4(LV.minAbsErr.reduce((a, x) => a + x, 0) / LV.minAbsErr.length), within2min: r4(LV.minAbsErr.filter((x) => x <= 2).length / LV.minAbsErr.length) },
  rows: {}, models: {}, boot: {}, sideCal: {}, rules: {} };

for (const mk of ["reb", "ast"]) {
  const R = rows.filter((r) => r.mk === mk), SEL = R.filter(inSel), TEST = R.filter(inTest), RO = R.filter(inRO), RN = R.filter(inRN);
  const RS = R.filter((r) => r.scout != null), SELs = SEL.filter((r) => r.scout != null);
  OUTJ.rows[mk] = { all: R.length, select: SEL.length, test: TEST.length, realOld: RO.length, realNew: RN.length, withScout: RS.length };
  // candidate mean functions (no line inside). fitted parts on SEL only.
  const fams = {};
  for (const k of [...WINS.map((N) => "win" + N), "season", "ewma"]) fams[k] = { mu0: (r) => r.p[k] };
  // scout: env exponent / out weight / blend with win15
  const sc = (we, wo, lam, bw = "win15") => (r) => { const s = r.scout != null ? r.scout : r.p[bw];
    const m = lam * s + (1 - lam) * r.p[bw] * (mk === "reb" ? Math.pow(r.envR, we) : 1); return m * (1 + wo * r.out * (1 - (r.ownSh || 0))); };
  const grid = []; // Doctor Strange: every grid point scored on SELECT (older) only
  for (const bw of ["win10", "win15", "win20", "win30", "win50"]) for (const we of mk === "reb" ? [0, 0.5, 1] : [0]) for (const wo of [0, 0.25, 0.5, 0.75]) for (const lam of [0, 0.25, 0.5, 0.75, 1]) {
    if (lam === 1 && bw !== "win15") continue; if (lam === 1 && we !== 0) continue; // pure scout ignores the window part
    const mu = sc(we, wo, lam, bw); let a = 0, s0 = 0; for (const r of SEL) { a += r.y; s0 += mu(r); } const b = a / s0;
    const m2 = (r) => b * mu(r), d = dispOf(SEL, m2), pO = (r, l) => pOverNB(m2(r), l, d), st = synM(SEL, pO);
    grid.push({ bw, we, wo, lam, b, d, pO, selBrier: st.brier }); }
  grid.sort((x, y) => x.selBrier - y.selBrier);
  OUTJ.grid = OUTJ.grid || {}; OUTJ.grid[mk] = { variants: grid.length, top4: grid.slice(0, 4).map((x) => ({ cfg: { baseWindow: x.bw, envExp: x.we, outW: x.wo, blendScout: x.lam }, bias: r4(x.b), disp: r4(x.d), selBrier: x.selBrier, testBrier: synM(TEST, x.pO).brier, realOld: realM(RO, x.pO), realNew: realM(RN, x.pO) })) };
  const best = grid[0];
  fams.scout = { mu0: sc(best.we, best.wo, best.lam, best.bw), cfg: { baseWindow: best.bw, envExp: best.we, outW: best.wo, blendScout: best.lam } };
  if (mk === "ast") fams.scoutRawRate = { mu0: (r) => (r.scoutRaw != null ? r.scoutRaw : r.p.win15) };
  // out-only and env-only variants on the best window, for the scout questions
  fams.win15_out = { mu0: (r) => r.p.win15 * (1 + 0.5 * r.out * (1 - (r.ownSh || 0))) };
  if (mk === "reb") fams.win15_env = { mu0: (r) => r.p.win15 * r.envR };
  const fitted = {};
  for (const [k, F] of Object.entries(fams)) {
    let a = 0, s = 0; for (const r of SEL) { a += r.y; s += F.mu0(r); } const b = a / s, mu = (r) => b * F.mu0(r), d = dispOf(SEL, mu), pO = (r, l) => pOverNB(mu(r), l, d);
    fitted[k] = pO;
    OUTJ.models[`${mk}.${k}`] = { cfg: F.cfg, bias: r4(b), disp: r4(d), select: synM(SEL, pO), test: synM(TEST, pO), realOld: realM(RO, pO), realNew: realM(RN, pO) }; }
  // bootstrap: each model vs win10 on the synthetic test set
  for (const k of Object.keys(fams)) if (k !== "win10") OUTJ.boot[`${mk}.${k}_minus_win10`] = bootDiff(TEST, fitted[k], fitted.win10);
  // over vs under calibration of the scout model on the test set: P(side) buckets
  const cal = {}; for (const r of TEST) { const p = fitted.scout(r, r.line), side = p >= 0.5 ? "over" : "under", ps = Math.max(p, 1 - p), bk = ps >= 0.7 ? "70+" : ps >= 0.6 ? "60-70" : "50-60";
    const key = `${side}_${bk}`, o = cal[key] || (cal[key] = { n: 0, hit: 0, pSum: 0 }); o.n++; o.pSum += ps; o.hit += side === "over" ? +(r.y > r.line) : +(r.y < r.line); }
  for (const [k, o] of Object.entries(cal)) cal[k] = { n: o.n, stated: r4(o.pSum / o.n), hit: r4(o.hit / o.n), ci95: wilson(o.hit, o.n) };
  OUTJ.sideCal[mk] = cal;
  // ---------------- rules on the site's real graded picks: keep a pick only if a filter passes. Choose on realOld, judge on realNew.
  const scoutPS = (r) => { const p = fitted.scout(r, r.real.line); return r.real.side === "over" ? p : 1 - p; };
  const projGap = (r) => { const m = r.p.win15; return (m - r.real.line) / r.real.line; };
  const filters = {
    all: () => true,
    scoutAgree: (r) => scoutPS(r) >= 0.5, scoutAgree55: (r) => scoutPS(r) >= 0.55, scoutAgree60: (r) => scoutPS(r) >= 0.6,
    minStable: (r) => r.minStable <= 0.15, minNotFalling: (r) => r.minTrend > -0.05,
    teammateOut: (r) => r.out > 0.05, noTeammateOut: (r) => r.out <= 0.05,
    sitePBelow65: (r) => r.real.p < 0.65, siteP65plus: (r) => r.real.p >= 0.65,
    gapWithin30: (r) => Math.abs(projGap(r)) <= 0.3, gapOver30: (r) => Math.abs(projGap(r)) > 0.3,
    starter: (r) => r.st === 1, bench: (r) => r.st !== 1, center: (r) => r.pos === "C", nonCenter: (r) => r.pos !== "C",
    envUp: (r) => r.envR >= 1.02, envDown: (r) => r.envR <= 0.98,
    scoutAgree_minStable: (r) => scoutPS(r) >= 0.5 && r.minStable <= 0.15,
  };
  for (const k of Object.keys(fitted)) for (const t of [0.5, 0.55, 0.6]) filters[`agree_${k}_${t}`] = (r) => { const p = fitted[k](r, r.real.line); return (r.real.side === "over" ? p : 1 - p) >= t; };
  for (const t of [0.6, 0.65, 0.7]) filters[`siteP_below_${t}`] = (r) => r.real.p < t;
  if (mk === "ast") { filters.luckHot = (r) => (r.p.luck ?? 0) > 0.03; filters.luckCold = (r) => (r.p.luck ?? 0) < -0.03; }
  for (const side of ["over", "under"]) {
    const ro = RO.filter((r) => r.real.side === side), rn = RN.filter((r) => r.real.side === side), res = {};
    for (const [fk, f] of Object.entries(filters)) { const a = ro.filter(f), b = rn.filter(f), ah = a.reduce((s, r) => s + r.real.hit, 0), bh = b.reduce((s, r) => s + r.real.hit, 0);
      res[fk] = { older: { n: a.length, hit: r4(ah / a.length), ci95: wilson(ah, a.length) }, newer: { n: b.length, hit: r4(bh / b.length), ci95: wilson(bh, b.length) } }; }
    OUTJ.rules[`${mk}.${side}`] = res;
    // choose on OLDER only: rank filters with older n >= 20 by the lower Wilson bound of the older hit rate
    const ranked = Object.entries(res).filter(([, x]) => x.older.n >= 20).sort((a, b) => b[1].older.ci95[0] - a[1].older.ci95[0]);
    OUTJ.rulesRankedOnOlder = OUTJ.rulesRankedOnOlder || {}; OUTJ.rulesRankedOnOlder[`${mk}.${side}`] = { candidates: ranked.length, top4: ranked.slice(0, 4).map(([k, x]) => ({ rule: k, ...x })), baselineAll: res.all }; }
}
const outF = path.join(DATA, "bs2-nba-04-scout.json"); fs.writeFileSync(outF, JSON.stringify(OUTJ, null, 1));
console.log("wrote", outF, JSON.stringify(OUTJ.lineupCheck), JSON.stringify(OUTJ.rows));
for (const [k, v] of Object.entries(OUTJ.models)) console.log(k.padEnd(20), "sel", v.select.brier, "test", v.test.brier, v.test.hit60, v.test.calls60, "| realOld", v.realOld.brier, v.realOld.agreeHit, v.realOld.agreeN, "| realNew", v.realNew.brier, v.realNew.agreeHit, v.realNew.agreeN, JSON.stringify(v.cfg || ""));
for (const [k, v] of Object.entries(OUTJ.boot)) console.log("boot", k, v.diff, v.ci95);
console.log(JSON.stringify(OUTJ.sideCal));
console.log(JSON.stringify(OUTJ.grid, null, 0)); console.log(JSON.stringify(OUTJ.rulesRankedOnOlder, null, 0));
if (process.env.VERBOSE) for (const [k, v] of Object.entries(OUTJ.rules)) { console.log("RULES", k); for (const [fk, x] of Object.entries(v)) console.log("  ", fk.padEnd(22), x.older.n, x.older.hit, "|", x.newer.n, x.newer.hit, JSON.stringify(x.newer.ci95)); }
