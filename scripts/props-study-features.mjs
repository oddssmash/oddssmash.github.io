// STUDY FEATURES (2026-12-16): do the Studies page numbers (scripts/studies.mjs) improve the per-market props formulas?
// Same harness as brainstorm-props-features.mjs (copied), with ONLY the study-based candidates. Research only; production untouched.
// Baseline = the props-search.mjs best formula per market (data/props-search.json), rebuilt exactly. Each candidate feature is a
// log-multiplier on the components it applies to (or a spread multiplier), its weight c chosen on the OLDER 60% of dates
// (synthetic line floor(avg10)+.5), judged on the NEWER 40% and on real graded sportsbook main lines (ML_LOG, default ml-live.json).
// Every input is walk-forward: box scores / pbp before the game, or NBA.com weekly snapshots dated before the game's ET date
// (defsnapshots gp/fgm/fga only, nbasnapshots adv). data/nbaextra (season totals taken today) is used only as a cross-check.
// Writes data/props-study-features.json.
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./lib/util.mjs";
import { phi, normName, posGroup } from "./lib/stats.mjs";

const ML_FILE = process.env.ML_LOG || "D:/Temp/claude/ba54e4d192d4453a/ec4dd3c2-6aa7-4596-b7e0-a3ff356353ce/scratchpad/ml-live.json";
const SEASON_START = "2026-10-20", r4 = (x) => Math.round(x * 1e4) / 1e4, day = (d) => Date.parse(d.slice(0, 10));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x)), lg = (x) => Math.log(clamp(x, 0.5, 2));
const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date));
// per-game shot-zone counts per player (zone 0 = rim 0-4 ft), from pbp
const ZONES = 4, zoneOf = (s) => (s[7] === 3 ? 3 : s[6] <= 4 ? 0 : s[6] <= 13 ? 1 : 2);
const PZ = new Map();
// study facts per game and player: [q4+OT points, all points, clutch points, sum of 3PT distance, 3PT tries]
const PQ = new Map(), heave = (s) => (s[9] & 65536) || s[6] >= 40 || (s[7] === 3 && s[6] >= 36 && s[3] <= 3);
for (const g of games) { try { const p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", `${g.id}.json`), "utf8")); if (p.np || !p.shots) continue; const pz = new Map(), pq = new Map();
  const Q = (k) => pq.get(k) || pq.set(k, [0, 0, 0, 0, 0]).get(k), sc = p.sc || [];
  const leadAt = (per, sec, side) => { let h = 0, a = 0; for (const [pp, ss, hs, as] of sc) { if (pp < per || (pp === per && ss > sec)) { h = hs; a = as; } else break; } return side === 0 ? h - a : a - h; };
  for (const s of p.shots) { if (!s[0]) continue; const k = String(s[0]), q = Q(k);
    if (s[8]) { q[1] += s[7]; if (s[2] >= 4) q[0] += s[7]; if (s[2] >= 4 && s[3] <= 300 && Math.abs(s[12]) <= 5) q[2] += s[7]; }
    if (s[7] === 3 && !heave(s)) { q[3] += s[6]; q[4]++; }
    if (s[9] & 65536) continue; const a = pz.get(k) || pz.set(k, Array(ZONES).fill(0)).get(k); a[zoneOf(s)]++; }
  for (const f of p.ft || []) { if (!f[0] || !f[4]) continue; const q = Q(String(f[0])); q[1]++; if (f[2] >= 4) { q[0]++; if (f[3] <= 300 && Math.abs(leadAt(f[2], f[3], f[1])) <= 5) q[2]++; } }
  PZ.set(g.id, pz); PQ.set(g.id, pq); } catch {} }
const ML = JSON.parse(fs.readFileSync(ML_FILE, "utf8"));
const real = new Map(); for (const m of ML.games) for (const q of m.props || []) if (q.status === "hit" || q.status === "miss") real.set(`${m.game}:${q.player.id}:${q.fam}`, q);
const evalG = games.filter((g) => g.date >= SEASON_START && g.stype === 2), CUT = evalG[Math.floor(evalG.length * 0.6)].date;
const BASE = ["pts", "reb", "ast", "tpm"], MARKETS = { pts: ["pts"], reb: ["reb"], ast: ["ast"], tpm: ["tpm"], pra: ["pts", "reb", "ast"], pr: ["pts", "reb"], pa: ["pts", "ast"], ra: ["reb", "ast"] };
const PS = JSON.parse(fs.readFileSync(path.join(DATA, "props-search.json"), "utf8")).markets;
const BEST = Object.fromEntries(Object.keys(MARKETS).map((mk) => [mk, PS[mk].best.params]));

// ---- NBA.com weekly snapshots, point-in-time (strictly before the game's US Eastern date)
const etDate = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)).replace(/-/g, "");
const seasonOf = (ymd) => { const y = +ymd.slice(0, 4), s = +ymd.slice(4, 6) >= 9 ? y : y - 1; return `${s}-${String(s + 1).slice(2)}`; };
const DEFS = JSON.parse(fs.readFileSync(path.join(DATA, "defsnapshots.json"), "utf8")).snaps, NBAS = JSON.parse(fs.readFileSync(path.join(DATA, "nbasnapshots.json"), "utf8"));
const snapKey = (obj, iso) => { const d = etDate(iso), s = seasonOf(d); let best = null; for (const k of Object.keys(obj)) { const [ks, kd] = k.split("|"); if (ks === s && kd < d && (!best || kd > best.split("|")[1])) best = k; } return best; };
const defLg = {}; for (const [k, sn] of Object.entries(DEFS)) { defLg[k] = {}; for (const c of ["lt6", "fg3"]) { let m = 0, a = 0; for (const v of Object.values(sn[c] || {})) { m += v[1]; a += v[2]; } defLg[k][c] = a ? m / a : 0.6; } }
const advIdx = {}; for (const [k, sn] of Object.entries(NBAS)) { if (!sn.adv) continue; const m = new Map(); for (const r of sn.adv) m.set(normName(r[0]), r); advIdx[k] = m; }

// ---- walk-forward state machine for one (ra, ma) setting; returns rows with baseline inputs + raw candidate features
function build(ra, ma) {
  const P = new Map(), TA = new Map(), LGs = { pts: 0.48, reb: 0.21, ast: 0.12, tpm: 0.05 }, TM = new Map(), TX = new Map(), LX = {}, TP = new Map(), LP = {}, rows = [];
  const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
  for (const g of games) {
    const playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id)), dd = day(g.date), T = {};
    const dk = snapKey(DEFS, g.date), ak = snapKey(NBAS, g.date), DS = dk ? DEFS[dk] : null, AD = ak ? advIdx[ak] : null;
    for (const t of [g.home, g.away]) { // team-level context for tonight
      let missMin = 0, best = null; const exp = {}, miss = {}, missPos = { G: {}, F: {}, C: {} }, posOut = { G: 0, F: 0, C: 0 }; let blkExp = 0, usgAll = 0, usgOut = 0, rpAll = 0, rpOut = 0, apAll = 0, apOut = 0;
      let rimAll = 0, rimOut = 0, rimM = 0, rimA = 0, f3M = 0, f3A = 0;
      for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!q || dd - d > 10 * 864e5) continue; const on = playing.has(id), pg = q.pg;
        if (!on && q.min >= 20) missMin += q.min; if (q.min >= 20 && (!best || q.blk > best.blk)) best = { id, blk: q.blk, n: q.name };
        if (q.min >= 10) for (const s of BASE) { const e = q.r[s] * q.min; exp[s] = (exp[s] || 0) + e; if (!on && q.min >= 20) { miss[s] = (miss[s] || 0) + e; missPos[pg][s] = (missPos[pg][s] || 0) + e; } }
        if (!on && q.min >= 26) posOut[pg] = 1; if (on) blkExp += q.blk * q.min;
        const ad = AD?.get(q.nn); if (ad && q.min >= 10) { const w = q.min; usgAll += ad[3] * w; apAll += ad[8] * w; rpAll += ad[9] * w; if (!on && q.min >= 20) { usgOut += ad[3] * w; apOut += ad[8] * w; rpOut += ad[9] * w; } }
        const dl = DS?.lt6?.[q.nn]; if (dl && dl[0] > 0) { const pg_ = dl[2] / dl[0]; rimAll += pg_; if (!on) rimOut += pg_; else { rimM += dl[1]; rimA += dl[2]; } }
        const d3 = DS?.fg3?.[q.nn]; if (d3 && on) { f3M += d3[1]; f3A += d3[2]; } }
      const x = TX.get(t);
      T[t] = { MISS: Math.min(0.4, missMin / 240), ANCH: best && best.blk >= 0.035 && !playing.has(best.id) ? best : null,
        missStat: Object.fromEntries(BASE.map((s) => [s, exp[s] ? Math.min(0.5, (miss[s] || 0) / exp[s]) : 0])),
        missPos: Object.fromEntries(["G", "F", "C"].map((pg) => [pg, Object.fromEntries(BASE.map((s) => [s, exp[s] ? Math.min(0.5, (missPos[pg][s] || 0) / exp[s]) : 0]))])), posOut,
        blkRatio: x?.blk ? clamp(blkExp / x.blk, 0.3, 1.6) : 1, usgOut: usgAll ? usgOut / usgAll : 0, astPOut: apAll ? apOut / apAll : 0, rebPOut: rpAll ? rpOut / rpAll : 0,
        rimShareOut: rimAll ? rimOut / rimAll : 0, rimTonight: DS ? ((rimM + 300 * defLg[dk].lt6) / (rimA + 300)) / defLg[dk].lt6 : 1, f3Tonight: DS ? ((f3M + 400 * defLg[dk].fg3) / (f3A + 400)) / defLg[dk].fg3 : 1 };
    }
    if (g.date >= SEASON_START && g.stype === 2) for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue;
      const opp = pl.t === g.home ? g.away : g.home, oa = TA.get(opp), minP = pl.st ? (q.sMin ?? q.min) : (q.bMin ?? q.min); if (minP < 14) continue;
      const za = q.za || Array(ZONES).fill(0), zs = za.reduce((a, x) => a + x, 0), rim = zs > 0 ? za[0] / zs : 0, home = pl.t === g.home ? 1 : -1, pg = posGroup(pl.pos);
      const xt = TX.get(pl.t), xo = TX.get(opp), tp = TP.get(opp)?.[pg], lp = LP[pg], TT = T[pl.t], TO = T[opp];
      const last3 = q.last.slice(-3), l3min = last3.reduce((a, p) => a + p.min, 0), rest = q.lastDate ? Math.round((dd - q.lastDate) / 864e5) : 3;
      const st5 = q.starts.reduce((a, b) => a + b, 0), tpShare = q.r.pts > 0 ? 3 * q.r.tpm / q.r.pts : 0, ftShare = q.ftr && q.r.pts > 0 ? 0.77 * q.ftr / q.r.pts : 0;
      const blow = xt && xo ? Math.abs(xt.mar - xo.mar + 2.5 * home) : 0, hn = Math.min(q.hn, q.an);
      const q4s = q.qt > 5 ? q.q4 / q.qt : 0.24, cls = q.qt > 5 ? q.cl / q.qt : 0.06, pts20 = q.last.map((p) => p.pts), mu20 = pts20.reduce((a, b) => a + b, 0) / pts20.length;
      const cv = mu20 > 3 ? Math.sqrt(pts20.reduce((a, b) => a + (b - mu20) ** 2, 0) / pts20.length) / mu20 : 0.5, d3 = q.d3n >= 20 ? q.d3s / q.d3n : null;
      const F = { // study-based candidates only (all walk-forward: built from games before this one)
        lateShare: { pts: (q4s - 0.24) / 0.1 },
        blowLate: { pts: pl.st && xt && xo ? -(Math.max(0, blow - 5) / 10) * (q4s - 0.24) / 0.1 : 0 },
        blowEarly: { pts: pl.st && xt && xo ? (Math.max(0, blow - 5) / 10) * Math.max(0, 0.24 - q4s) / 0.1 : 0 },
        closeClutch: { pts: xt && xo && blow < 4 ? (cls - 0.06) / 0.05 : 0 },
        D_vol: cv - 0.4, D_deep: d3 != null ? (d3 - 25) / 1.5 : 0, D_late: (q4s - 0.24) / 0.1,
      };
      for (const [mk, parts] of Object.entries(MARKETS)) {
        const avg10 = q.last.slice(-10).reduce((a, x) => a + parts.reduce((s, k) => s + x[k], 0), 0) / Math.min(10, q.last.length); if (mk !== "pts" && avg10 < 1.5) continue;
        const rq = real.get(`${g.id}:${pl.id}:${mk}`), y = parts.reduce((s, k) => s + pl[k], 0);
        rows.push({ id: pl.id, n: pl.n, team: pl.t, opp, date: g.date, mk, comp: parts.map((k) => ({ k, rate: q.r[k], opp: oa ? oa[k] / (LGs[k] * 240) : 1 })), minP, home, miss: T[pl.t].MISS, rim, anchorOut: TO.ANCH ? 1 : 0, F, y, line: Math.floor(avg10) + 0.5, real: rq?.line ?? null });
      } }
    // ---- updates after the game
    const pz = PZ.get(g.id); if (pz) for (const [id, a] of pz) { const q = P.get(id); if (q) q.za = (q.za || Array(ZONES).fill(0)).map((v, z) => v * 0.9 + a[z]); }
    for (const t of [g.home, g.away]) { const o = TA.get(t) || TA.set(t, {}).get(t), opp = t === g.home ? g.away : g.home; for (const s of BASE) ew(o, s, g.players.filter((p) => p.t === opp && p.min).reduce((a, p) => a + p[s], 0), 0.05); }
    for (const s of BASE) { const tot = g.players.reduce((a, p) => a + (p.min ? p[s] : 0), 0), mins = g.players.reduce((a, p) => a + (p.min || 0), 0); if (mins) LGs[s] += 0.01 * (tot / mins - LGs[s]); }
    const sum = {}; for (const t of [g.home, g.away]) { const s = (sum[t] = {}); for (const p of g.players) if (p.t === t && p.min) for (const k of ["pts", "reb", "fga", "fgm", "tpa", "tpm", "oreb", "to", "fta", "pf", "blk"]) s[k] = (s[k] || 0) + (p[k] || 0); }
    for (const t of [g.home, g.away]) { const o = t === g.home ? g.away : g.home, a = sum[t], b = sum[o]; if (!a.fga || !b.fga) continue; const poss = (s) => s.fga - s.oreb + s.to + 0.44 * s.fta;
      const x = TX.get(t) || TX.set(t, {}).get(t), v = { pace: (poss(a) + poss(b)) / 2, mar: a.pts - b.pts, off: a.pts, def: b.pts, a3: b.tpa, p3m: b.tpm, p3a: b.tpa, rebTot: a.reb + b.reb, rebAl: b.reb / (a.reb + b.reb), fgA: b.fgm / b.fga, pfc: a.pf, blk: a.blk };
      for (const [k, val] of Object.entries(v)) { if (k === "p3m" || k === "p3a") { x[k] = (x[k] || 0) * 0.93 + val; LX[k] = (LX[k] || 0) * 0.995 + val; continue; } ew(x, k, val, 0.08); ew(LX, k, val, 0.01); } }
    for (const t of [g.home, g.away]) { const o = t === g.home ? g.away : g.home, byPos = {}; for (const p of g.players) { if (p.t !== o || !p.min || p.dnp) continue; const k = posGroup(p.pos), b = (byPos[k] ||= { min: 0 }); b.min += p.min; for (const s of BASE) b[s] = (b[s] || 0) + (p[s] || 0); }
      const tp = TP.get(t) || TP.set(t, {}).get(t); for (const [k, b] of Object.entries(byPos)) { if (b.min < 20) continue; const e = (tp[k] ||= { n: 0 }); for (const s of BASE) { const v = b[s] * 48 / b.min; e[s] = e[s] == null ? v : e[s] + 0.1 * (v - e[s]); const l = (LP[k] ||= {}); l[s] = l[s] == null ? v : l[s] + 0.002 * (v - l[s]); } e.n++; } }
    for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id) || P.set(pl.id, { n: 0, r: {}, slow: {}, hr: {}, ar: {}, hn: 0, an: 0, last: [], starts: [], blk: 0, name: pl.n, nn: normName(pl.n) }).get(pl.id);
      q.n++; q.pg = posGroup(pl.pos); if (q.min != null) q.mv = q.mv == null ? (pl.min - q.min) ** 2 : q.mv + 0.1 * ((pl.min - q.min) ** 2 - q.mv);
      ew(q, "min", pl.min, ma); ew(q, "minS", pl.min, 0.5); ew(q, pl.st ? "sMin" : "bMin", pl.min, ma); q.blk += 0.1 * ((pl.blk || 0) / pl.min - q.blk);
      ew(q, "pf", (pl.pf || 0) / pl.min, 0.1); ew(q, "ftr", (pl.ftm || 0) / pl.min, 0.1);
      const H = pl.t === g.home; if (H) q.hn++; else q.an++;
      for (const s of BASE) { ew(q.r, s, pl[s] / pl.min, ra); ew(q.slow, s, pl[s] / pl.min, 0.02); ew(H ? q.hr : q.ar, s, pl[s] / pl.min, 0.1); }
      { const f = PQ.get(g.id)?.get(String(pl.id)); if (f) { q.q4 = (q.q4 || 0) * 0.93 + f[0]; q.qt = (q.qt || 0) * 0.93 + f[1]; q.cl = (q.cl || 0) * 0.93 + f[2]; q.d3s = (q.d3s || 0) * 0.95 + f[3]; q.d3n = (q.d3n || 0) * 0.95 + f[4]; } }
      q.last.push(pl); if (q.last.length > 20) q.last.shift(); q.starts.push(pl.st ? 1 : 0); if (q.starts.length > 5) q.starts.shift(); q.lastDate = dd;
      for (const [, m] of TM) m.delete(pl.id); (TM.get(pl.t) || TM.set(pl.t, new Map()).get(pl.t)).set(pl.id, dd); }
  }
  return rows;
}
// NOTE: props-search keeps a player in every team map he has played for; this replay keeps him only on his latest team (cleaner).
// Baseline numbers are therefore re-measured here and every delta is against this re-measured baseline.
const combos = [...new Set([...Object.values(BEST).map((v) => `${v.ra}|${v.ma}`), "0.1|0.25"])], rowsBy = {};
for (const c of combos) { const [ra, ma] = c.split("|").map(Number); rowsBy[c] = build(ra, ma); console.log("built", c, rowsBy[c].length); }
const DSP = {}; { const b = rowsBy["0.1|0.25"]; for (const mk of Object.keys(MARKETS)) { const r = b.filter((x) => x.mk === mk && x.date < CUT), mu = (x) => x.comp.reduce((a, c) => a + c.rate * x.minP, 0); DSP[mk] = r.reduce((a, x) => a + (x.y - mu(x)) ** 2, 0) / Math.max(1, r.reduce((a, x) => a + mu(x), 0)); } }

const FEATS = Object.keys(rowsBy["0.1|0.25"][0].F);
const zOf = (x, f, k) => { const v = x.F[f]; return typeof v === "number" ? v : v?.[k] ?? 0; };
const applies = (f, mk) => rowsBy["0.1|0.25"].some((x) => x.mk === mk && (f.startsWith("D_") ? x.F[f] !== 0 : x.comp.some((c) => zOf(x, f, c.k) !== 0)));
// model: baseline (props-search meanOf) x exp(sum c_f z_f[k]) per component; spread x exp(sum c_d z_d)
function prob(x, v, mk, W, line) { let m = 0, ds = 0;
  for (const c of x.comp) { let f = c.rate * x.minP * (v.ox ? Math.pow(clamp(c.opp, 0.6, 1.6), v.ox * 0.6) : 1);
    if (x.anchorOut && v.aw && (c.k === "pts" || c.k === "reb")) f *= 1 + v.aw * (c.k === "pts" ? 0.15 * x.rim : 0.04);
    let e = 0; for (const [ft, w] of W) if (!ft.startsWith("D_")) e += w * zOf(x, ft, c.k); m += f * Math.exp(clamp(e, -0.5, 0.5)); }
  for (const [ft, w] of W) if (ft.startsWith("D_")) ds += w * x.F[ft];
  const mu = m * (1 + 0.012 * x.home) * (1 + v.ob * x.miss) * v.b;
  return 1 - phi((line - mu) / Math.max(0.4, Math.exp(clamp(ds, -0.7, 0.7)) * v.dm * Math.sqrt(Math.max(0.3, DSP[mk] * mu)))); }
function score(mk, W, part) { const v = BEST[mk], R = rowsBy[`${v.ra}|${v.ma}`]; let n = 0, br = 0, cN = 0, cH = 0;
  for (const x of R) { if (x.mk !== mk) continue; let line;
    if (part === "real") { if (x.real == null) continue; line = x.real; } else if (part === "s1" || part === "s2") { if (x.date >= CUT || (x.date < SCUT) !== (part === "s1")) continue; line = x.line; } else { if ((x.date < CUT) !== (part === "select")) continue; line = x.line; }
    const q = prob(x, v, mk, W, line), y = x.y > line ? 1 : 0; n++; br += (q - y) ** 2; if (Math.max(q, 1 - q) >= 0.6) { cN++; if ((q >= 0.5) === (y === 1)) cH++; } }
  return { n, brier: n ? br / n : 1, n60: cN, hit60: cN ? cH / cN : 0 }; }
const selDates = [...new Set(games.filter((g) => g.date >= SEASON_START && g.date < CUT && g.stype === 2).map((g) => g.date))].sort(), SCUT = selDates[Math.floor(selDates.length * 0.6)];
const GRID = [-2, -1.5, -1, -0.5, -0.25, 0.25, 0.5, 1, 1.5, 2, 3];
const out = { made: new Date().toISOString(), selectBefore: CUT, innerSplit: SCUT, realFile: ML_FILE, note: "Real lines all date from 2026-11-24 on, after the select cut, so every real line is out of sample.", baseline: {}, single: [], greedy: {} };
for (const mk of Object.keys(MARKETS)) {
  const b0 = { select: score(mk, [], "select"), test: score(mk, [], "test"), real: BASE.includes(mk) ? score(mk, [], "real") : null }; out.baseline[mk] = b0;
  console.log(mk, "baseline", JSON.stringify(b0));
  const cand = [];
  for (const f of FEATS) { if (!applies(f, mk)) continue; let best = { c: 0, s: b0.select.brier }; for (const c of GRID) { const s = score(mk, [[f, c]], "select").brier; if (s < best.s) best = { c, s }; }
    const t = best.c ? score(mk, [[f, best.c]], "test") : b0.test, rl = BASE.includes(mk) && best.c ? score(mk, [[f, best.c]], "real") : b0.real;
    const r = { feature: f, market: mk, c: best.c, selectGain: r4(b0.select.brier - best.s), testDBrier: r4(t.brier - b0.test.brier), testHit60: r4(t.hit60), testN60: t.n60, testN: t.n, realDBrier: rl ? r4(rl.brier - b0.real.brier) : null, realHit60: rl ? r4(rl.hit60) : null, realN60: rl?.n60 ?? null, realN: rl?.n ?? null };
    cand.push(r); out.single.push(r); }
  // greedy forward selection on the older 60% only
  const W = []; let cur = b0.select.brier;
  for (let step = 0; step < 6; step++) { let pick = null;
    for (const f of FEATS) { if (W.some(([g]) => g === f) || !applies(f, mk)) continue; for (const c of GRID) { const s = score(mk, [...W, [f, c]], "select").brier; if (s < cur - 0.0002 && (!pick || s < pick.s)) pick = { f, c, s }; } }
    if (!pick) break; W.push([pick.f, pick.c]); cur = pick.s; }
  // ROBUST greedy: a step is taken only if it also improves BOTH halves of the older 60% (early part and late part) - no test data used
  const RW = []; let rc = b0.select.brier, r1 = score(mk, [], "s1").brier, r2 = score(mk, [], "s2").brier;
  for (let step = 0; step < 4; step++) { let pick = null;
    for (const f of FEATS) { if (RW.some(([g]) => g === f) || !applies(f, mk)) continue; for (const c of GRID) { const W2 = [...RW, [f, c]], s = score(mk, W2, "select").brier; if (s >= rc - 0.0002 || (pick && s >= pick.s)) continue;
      const a = score(mk, W2, "s1").brier, b = score(mk, W2, "s2").brier; if (a < r1 - 0.0001 && b < r2 - 0.0001) pick = { f, c, s, a, b }; } }
    if (!pick) break; RW.push([pick.f, pick.c]); rc = pick.s; r1 = pick.a; r2 = pick.b; }
  const rt = score(mk, RW, "test"), rr = BASE.includes(mk) ? score(mk, RW, "real") : null;
  out.robust = out.robust || {}; out.robust[mk] = { weights: RW, selectBrier: r4(rc), test: { brier: r4(rt.brier), dBrier: r4(rt.brier - b0.test.brier), hit60: r4(rt.hit60), n60: rt.n60, n: rt.n, baseHit60: r4(b0.test.hit60), baseN60: b0.test.n60 },
    real: rr ? { brier: r4(rr.brier), dBrier: r4(rr.brier - b0.real.brier), hit60: r4(rr.hit60), n60: rr.n60, n: rr.n, baseHit60: r4(b0.real.hit60), baseN60: b0.real.n60 } : null };
  console.log(mk, "robust", JSON.stringify(out.robust[mk]));
  const gt = score(mk, W, "test"), gr = BASE.includes(mk) ? score(mk, W, "real") : null;
  out.greedy[mk] = { weights: W, selectBrier: r4(cur), test: { brier: r4(gt.brier), dBrier: r4(gt.brier - b0.test.brier), hit60: r4(gt.hit60), n60: gt.n60, n: gt.n, baseHit60: r4(b0.test.hit60), baseN60: b0.test.n60 },
    real: gr ? { brier: r4(gr.brier), dBrier: r4(gr.brier - b0.real.brier), hit60: r4(gr.hit60), n60: gr.n60, n: gr.n, baseHit60: r4(b0.real.hit60), baseN60: b0.real.n60 } : null };
  console.log(mk, "greedy", JSON.stringify(out.greedy[mk]));
}
// ---- PICK FILTERS: baseline picks (our chance 60%+ on either side), hit rate split by each study fact. A filter is kept only if
// dropping the flagged picks raises the hit rate on the older 60% (both halves) AND on the newer 40%.
out.filters = {};
{ const parts = ["s1", "s2", "test", "real"], facts = { lowRel: (x) => x.F.D_vol > 0.15, highRel: (x) => x.F.D_vol < -0.1, lateBlow: (x) => x.F.blowLate.pts < -0.3, earlyBlow: (x) => x.F.blowEarly.pts > 0.2, clutchClose: (x) => x.F.closeClutch.pts > 0.5, deep: (x) => x.F.D_deep > 0.7, lateHeavy: (x) => x.F.D_late > 0.6 };
  for (const mk of BASE) { const v = BEST[mk], R = rowsBy[`${v.ra}|${v.ma}`]; out.filters[mk] = {};
    for (const [fn, fl] of Object.entries(facts)) { const row = {};
      for (const part of parts) { let a = { n: 0, h: 0 }, fo = { n: 0, h: 0, nOver: 0, hOver: 0 };
        for (const x of R) { if (x.mk !== mk) continue; let line;
          if (part === "real") { if (x.real == null) continue; line = x.real; } else if (part === "s1" || part === "s2") { if (x.date >= CUT || (x.date < SCUT) !== (part === "s1")) continue; line = x.line; } else { if (x.date < CUT) continue; line = x.line; }
          const q = prob(x, v, mk, [], line); if (Math.max(q, 1 - q) < 0.6) continue; const win = (q >= 0.5) === (x.y > line);
          a.n++; a.h += win; if (fl(x)) { fo.n++; fo.h += win; if (q >= 0.5) { fo.nOver++; fo.hOver += win; } } }
        const kept = { n: a.n - fo.n, h: a.h - fo.h };
        row[part] = { all: a.n ? r4(a.h / a.n) : null, n: a.n, flagged: fo.n, flaggedHit: fo.n ? r4(fo.h / fo.n) : null, flaggedOverHit: fo.nOver ? r4(fo.hOver / fo.nOver) : null, nOver: fo.nOver, keptHit: kept.n ? r4(kept.h / kept.n) : null }; }
      row.passes = ["s1", "s2", "test"].every((k) => row[k].flagged >= 15 && row[k].keptHit > row[k].all);
      out.filters[mk][fn] = row; console.log("filter", mk, fn, row.passes ? "PASS" : "-", ["s1", "s2", "test", "real"].map((k) => `${k}: all ${row[k].all} flagged ${row[k].flagged} @${row[k].flaggedHit} (overs ${row[k].nOver} @${row[k].flaggedOverHit})`).join(" | ")); } } }
fs.writeFileSync(path.join(DATA, "props-study-features.json"), JSON.stringify(out, null, 1));
// ranked table to the console: by test Brier change (negative = better)
const rk = out.single.filter((r) => r.c !== 0).sort((a, b) => a.testDBrier - b.testDBrier);
for (const r of rk.slice(0, 60)) console.log([r.feature, r.market, r.c, r.selectGain, r.testDBrier, r.testHit60, r.testN60, r.realDBrier, r.realHit60, r.realN60].join("\t"));
