// NBA player-props lab (2026-12-14). Walk-forward test of player-prop formulas on every past box score in data/games:
// each player-game is projected only from games before it. Formulas are chosen on the older 60% of dates and judged on
// the newer 40%. Lines: a book-style line at the player's recent average (x.5), plus lines 2 and 4 away on both sides,
// so the test covers the lines a sportsbook offers. Usage: node scripts/props-lab.mjs   (writes data/props-lab.json)
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./lib/util.mjs";

const GD = path.join(ROOT, "data", "games");
const games = fs.readdirSync(GD).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(GD, f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && g.players?.length && [2, 3, 5].includes(g.stype)).sort((a, b) => a.date.localeCompare(b.date));
const STATS = ["pts", "reb", "ast", "tpm"];

// ---- per-player and per-team state (updated after each game)
const P = new Map(); // id -> { n, ew: {min, rate[stat], starterMin, benchMin}, last: [] , lastDate }
const T = new Map(); // team id -> allowed per 48 by stat (EWMA), and pace
const TP = new Map(), LP = {}; // PLAYER VS POSITION: what each team allows per 48 to guards / forwards / centers
const posG = (p) => (/C/.test(p || "") ? "C" : /F/.test(p || "") ? "F" : "G");
const TM = new Map(); // team -> Map(player id -> last date played for the team)
const L = { n: 0, allow: Object.fromEntries(STATS.map((s) => [s, 0])) };
const ewU = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };

// negative binomial / poisson tail: P(X > line) for line x.5
function pOver(mean, line, disp) {
  const k = Math.floor(line); if (mean <= 0) return 0;
  let cdf = 0;
  if (!disp || disp <= 0) { let pk = Math.exp(-mean); for (let i = 0; i <= k; i++) { cdf += pk; pk *= mean / (i + 1); } }
  else { const r = 1 / disp, p = r / (r + mean); let pk = Math.pow(p, r); for (let i = 0; i <= k; i++) { cdf += pk; pk *= ((i + r) / (i + 1)) * (1 - p); } }
  return Math.min(1, Math.max(0, 1 - cdf));
}

// formula variants: how the mean is built
const VARIANTS = {
  avg10: { label: "Last 10 games average", mean: (s, x) => x.avg10[s] },
  season: { label: "Season-weighted average", mean: (s, x) => x.ewSlow[s] },
  rateMin: { label: "Per-minute rate x expected minutes", mean: (s, x) => x.rate[s] * x.minProj },
  rateMinOpp: { label: "Per-minute rate x expected minutes x opponent", mean: (s, x) => x.rate[s] * x.minProj * x.opp[s] },
  full: { label: "Rate x minutes (starter-aware) x opponent x home", mean: (s, x) => x.rate[s] * x.minProjRole * x.opp[s] * (x.home ? 1.012 : 0.988) },
  // MISSING TEAMMATES: minutes of the team's regulars (20+ minutes a game, played in the last 10 days) who are not playing;
  // their share of 240 team minutes lifts this player's rate by b x share x (his share of the team's output)
  posOut: { label: "Rate x minutes x opponent-vs-position x home + missing teammates", mean: (s, x) => VARIANTS.full.mean(s, x) / x.opp[s] * (0.5 * x.opp[s] + 0.5 * x.posF[s]) * (1 + 0.5 * x.miss) },
  posOnly: { label: "Rate x minutes x opponent-vs-position (no team factor) + missing teammates", mean: (s, x) => VARIANTS.full.mean(s, x) / x.opp[s] * x.posF[s] * (1 + 0.5 * x.miss) },
  b2b: { label: "Missing teammates + back-to-back minutes", mean: (s, x) => VARIANTS.out05.mean(s, x) * (x.b2b ? 0.96 : 1) },
  trend: { label: "Missing teammates + recent-role minutes trend", mean: (s, x) => VARIANTS.out05.mean(s, x) * Math.min(1.25, Math.max(0.8, (0.6 * x.minProj + 0.4 * x.minShort) / Math.max(5, x.minProj))) },
  out05: { label: "Full + missing teammates (x0.5)", mean: (s, x) => VARIANTS.full.mean(s, x) * (1 + 0.5 * x.miss) },
  out10: { label: "Full + missing teammates (x1.0)", mean: (s, x) => VARIANTS.full.mean(s, x) * (1 + 1.0 * x.miss) },
  out15: { label: "Full + missing teammates (x1.5)", mean: (s, x) => VARIANTS.full.mean(s, x) * (1 + 1.5 * x.miss) },
};
const rows = []; // { date, s, v: {variant: mean}, actual, avg10line }
for (const g of games) {
  const day = g.date.slice(0, 10), teams = [g.home, g.away], playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id)), MISS = {};
  for (const t of teams) { let m = 0; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!playing.has(id) && q && q.ew.min >= 20 && Date.parse(day) - Date.parse(d) <= 10 * 864e5) m += q.ew.min; } MISS[t] = Math.min(0.4, m / 240); }
  for (const pl of g.players) {
    if (!pl.min || pl.dnp) continue;
    const st = P.get(pl.id); if (!st || st.n < 8) continue;
    const opT = T.get(pl.t === g.home ? g.away : g.home);
    const opp = Object.fromEntries(STATS.map((s) => [s, opT && opT.n >= 5 && L.allow[s] > 0 ? Math.pow(opT.allow[s] / L.allow[s], 0.6) : 1]));
    const tp = TP.get(pl.t === g.home ? g.away : g.home)?.[posG(pl.pos)], lp = LP[posG(pl.pos)], posF = Object.fromEntries(STATS.map((s) => [s, tp && tp.n >= 8 && lp?.[s] > 0 ? Math.pow(tp[s] / lp[s], 0.6) : 1]));
    const roleMin = pl.st ? (st.ew.starterMin ?? st.ew.min) : (st.ew.benchMin ?? st.ew.min);
    const x = { avg10: Object.fromEntries(STATS.map((s) => [s, st.last.slice(-10).reduce((a, r) => a + r[s], 0) / Math.min(10, st.last.length)])),
      ewSlow: st.ew.slow, rate: st.ew.rate, minProj: st.ew.min, minProjRole: 0.5 * st.ew.min + 0.5 * roleMin, opp, home: pl.t === g.home, miss: MISS[pl.t] || 0, posF, b2b: Date.parse(day) - Date.parse(st.lastDate) <= 864e5 * 1.1, minShort: st.ew.minS ?? st.ew.min };
    for (const s of STATS) rows.push({ key: g.id + ":" + pl.id, date: day, s, actual: pl[s], v: Object.fromEntries(Object.entries(VARIANTS).map(([k, V]) => [k, V.mean(s, x)])), base: x.avg10[s] });
  }
  // update after the game
  const tot = {}; for (const t of teams) tot[t] = Object.fromEntries(STATS.map((s) => [s, 0]));
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue; for (const s of STATS) tot[pl.t] && (tot[pl.t][s] += pl[s] || 0);
    const st = P.get(pl.id) || { n: 0, ew: { rate: {}, slow: {} }, last: [] };
    if (st.lastDate && Date.parse(day) - Date.parse(st.lastDate) > 120 * 864e5) { st.n = Math.min(st.n, 4); }
    ewU(st.ew, "min", pl.min, 0.25); ewU(st.ew, "minS", pl.min, 0.5); if (pl.st) ewU(st.ew, "starterMin", pl.min, 0.25); else ewU(st.ew, "benchMin", pl.min, 0.25);
    for (const s of STATS) { ewU(st.ew.rate, s, (pl[s] || 0) / Math.max(pl.min, 4), Math.max(0.06, 1 / (st.n + 2))); ewU(st.ew.slow, s, pl[s] || 0, Math.max(0.04, 1 / (st.n + 1))); }
    st.last.push(Object.fromEntries(STATS.map((s) => [s, pl[s] || 0]))); if (st.last.length > 20) st.last.shift();
    st.n++; st.lastDate = day; st.team = pl.t; st.name = pl.n; (st.starts ||= []).push(pl.st ? 1 : 0); if (st.starts.length > 5) st.starts.shift(); P.set(pl.id, st); if (!TM.has(pl.t)) TM.set(pl.t, new Map()); for (const [, m] of TM) m.delete(pl.id); TM.get(pl.t).set(pl.id, day); }
  for (const t of teams) { const o = teams.find((u) => u !== t), byPos = {}; for (const p of g.players) { if (p.t !== o || !p.min || p.dnp) continue; const k = posG(p.pos), b = (byPos[k] ||= { min: 0 }); b.min += p.min; for (const s of STATS) b[s] = (b[s] || 0) + (p[s] || 0); }
    const tp = TP.get(t) || {}; for (const [k, b] of Object.entries(byPos)) { if (b.min < 20) continue; const e = (tp[k] ||= { n: 0 }); for (const s of STATS) { const v = b[s] * 48 / b.min; e[s] = e[s] == null ? v : e[s] + 0.1 * (v - e[s]); const l = (LP[k] ||= {}); l[s] = l[s] == null ? v : l[s] + 0.002 * (v - l[s]); } e.n++; } TP.set(t, tp); }
  for (const t of teams) { const o = teams.find((u) => u !== t), mins = Math.max(240, g.players.filter((p) => p.t === o).reduce((a, p) => a + (p.min || 0), 0));
    const tt = T.get(t) || { n: 0, allow: {} }; for (const s of STATS) { const v = (tot[o]?.[s] || 0) * 240 / mins; ewU(tt.allow, s, v, 0.08); L.allow[s] = L.allow[s] ? L.allow[s] + 0.002 * (v - L.allow[s]) : v; } tt.n++; T.set(t, tt); }
}

// dispersion per stat & variant, fitted on the choose set (method of moments on Var = m + d m^2)
const dates = [...new Set(rows.map((r) => r.date))].sort(), cut = dates[Math.floor(dates.length * 0.6)];
// BIAS: our mean vs the actual result, per stat, from the choose set only; copied variants with that factor
const BIAS = {}; for (const s of STATS) { let a = 0, p = 0; for (const r of rows) if (r.s === s && r.date < cut) { a += r.actual; p += r.v.out05; } BIAS[s] = p ? a / p : 1; }
for (const r of rows) { r.v.out05bias = r.v.out05 * BIAS[r.s]; r.v.trendbias = r.v.trend * BIAS[r.s]; }
VARIANTS.out05bias = { label: "Missing teammates, bias-corrected", mean: (s, x) => VARIANTS.out05.mean(s, x) * BIAS[s] };
VARIANTS.trendbias = { label: "Missing teammates + minutes trend, bias-corrected", mean: (s, x) => VARIANTS.trend.mean(s, x) * BIAS[s] };
console.log("bias (actual / our mean) on the choose set: " + STATS.map((s) => s + " " + BIAS[s].toFixed(3)).join(", "));
const fit = rows.filter((r) => r.date < cut), test = rows.filter((r) => r.date >= cut);
const disp = {}; for (const k of Object.keys(VARIANTS)) for (const s of STATS) { let num = 0, den = 0; for (const r of fit) if (r.s === s && r.v[k] > 0.3) { const m = r.v[k]; num += (r.actual - m) ** 2 - m; den += m * m; } disp[k + s] = Math.max(0, num / den); }
// evaluation: lines at base (x.5) and +-2, +-4 (pts) / +-1,+-2 (others)
const steps = { pts: [-4, -2, 0, 2, 4], reb: [-2, -1, 0, 1, 2], ast: [-2, -1, 0, 1, 2], tpm: [-1, 0, 1] };
function evalSet(set, k, s, calib) {
  let br = 0, n = 0; const bands = {};
  for (const r of set) { if (r.s !== s || !(r.v[k] > 0.3)) continue; for (const d of steps[s]) { const line = Math.floor(r.base + d) + 0.5; if (line < 0.5) continue;
    let p = pOver(r.v[k], line, disp[k + s]); if (calib) p = calib(p); const y = r.actual > line ? 1 : 0; br += (p - y) ** 2; n++;
    const q = Math.max(p, 1 - p), hit = (p >= 0.5) === (y === 1), b = q >= 0.7 ? "70+" : q >= 0.62 ? "62-70" : q >= 0.56 ? "56-62" : "50-56"; (bands[b] ||= { n: 0, hit: 0, p: 0 }); bands[b].n++; bands[b].hit += hit; bands[b].p += q; } }
  return { brier: br / n, n, bands };
}
const out = { made: new Date().toISOString(), games: games.length, rows: rows.length / 4, cut, stats: {} };
for (const s of STATS) {
  const res = Object.keys(VARIANTS).map((k) => ({ k, fit: evalSet(fit, k, s), test: evalSet(test, k, s) }));
  const best = res.reduce((a, b) => (b.fit.brier < a.fit.brier ? b : a));
  out.stats[s] = { chosen: best.k, label: VARIANTS[best.k].label, disp: disp[best.k + s], all: res.map((r) => ({ k: r.k, fitBrier: +r.fit.brier.toFixed(4), testBrier: +r.test.brier.toFixed(4), n: r.test.n })),
    testBands: Object.fromEntries(Object.entries(best.test.bands).map(([b, v]) => [b, { n: v.n, hit: +(v.hit / v.n).toFixed(3), said: +(v.p / v.n).toFixed(3) }])) };
}
// REAL CHECK: the sportsbook main lines we saved and graded (mainline-log.json), old chance vs this formula's chance
const ML = (() => { if (!process.env.ML_LOG) { try { const L = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "picks-ledger.json"), "utf8")); if (L.mainGraded) return { games: Object.entries(L.mainGraded).map(([game, v]) => ({ game, ...v })) }; } catch {} } for (const f of [process.env.ML_LOG, path.join(ROOT, "site", "nba", "data", "mainline-log.json")].filter(Boolean)) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch {} } return null; })();
if (ML) { const idx = new Map(rows.map((r) => [r.key + ":" + r.s, r])), rec = { old: {}, neu: {} }, add = (o, b, hit) => { (o[b] ||= { n: 0, hit: 0 }); o[b].n++; o[b].hit += hit; };
  const band = (q) => (q >= 0.7 ? "70+" : q >= 0.62 ? "62-70" : q >= 0.56 ? "56-62" : "50-56"); let n = 0, bo = 0, bn = 0; const list = [];
  for (const gm of ML.games || []) for (const q of gm.props || []) { if (q.status !== "hit" && q.status !== "miss") continue; const r = idx.get(gm.game + ":" + q.player.id + ":" + q.fam); if (!r) continue;
    const k = out.stats[q.fam].chosen, pO = pOver(r.v[k], q.line, disp[k + q.fam]), y = q.actual > q.line ? 1 : 0, pOld = q.side === "over" ? q.p : 1 - q.p; n++; bo += (pOld - y) ** 2; bn += (pO - y) ** 2;
    add(rec.old, band(Math.max(pOld, 1 - pOld)), (pOld >= 0.5) === (y === 1)); add(rec.neu, band(Math.max(pO, 1 - pO)), (pO >= 0.5) === (y === 1)); list.push({ fam: q.fam, pO, y, line: q.line, mean: r.v[k] }); }
  out.real = { n, brierOld: +(bo / n).toFixed(4), brierNew: +(bn / n).toFixed(4), old: rec.old, neu: rec.neu };
  console.log(`REAL sportsbook main lines matched: ${n}; Brier old ${(bo / n).toFixed(4)} -> new ${(bn / n).toFixed(4)}`);
  for (const w of ["old", "neu"]) console.log("  " + w + ": " + Object.entries(rec[w]).sort().map(([b, v]) => `${b} ${v.hit}/${v.n} ${(100 * v.hit / v.n).toFixed(0)}%`).join(" | "));
  for (const [nm, f0] of [["over", (x) => x.pO >= 0.5], ["under", (x) => x.pO < 0.5]]) for (const lv of [0.5, 0.6]) { const xs = list.filter((x) => f0(x) && Math.max(0.5 + 0.65 * (x.pO - 0.5), 0.5 - 0.65 * (x.pO - 0.5)) >= lv), h = xs.filter((x) => (x.pO >= 0.5) === (x.y === 1)).length; console.log(`  side ${nm}, calibrated ${lv * 100}%+: ${h}/${xs.length}`); }
  for (const f of STATS) { const xs = list.filter((x) => x.fam === f); if (!xs.length) continue; const hit = xs.filter((x) => (x.pO >= 0.5) === (x.y === 1)).length, ov = xs.filter((x) => x.mean > x.line).length; console.log(`  ${f}: new formula ${hit}/${xs.length} (${(100 * hit / xs.length).toFixed(0)}%), mean above line ${ov}`); } }
fs.writeFileSync(path.join(ROOT, "data", "props-lab.json"), JSON.stringify(out, null, 1));
for (const [s, o] of Object.entries(out.stats)) { console.log(`${s}: chosen ${o.chosen} (disp ${o.disp.toFixed(3)}) | ` + o.all.map((r) => `${r.k} ${r.testBrier}`).join(", ")); console.log("   newer games by band: " + Object.entries(o.testBands).map(([b, v]) => `${b} said ${(v.said * 100).toFixed(0)}% hit ${(v.hit * 100).toFixed(1)}% (${v.n})`).join(" | ")); }

// ---------------------------------------------------------------- LIVE: upcoming games at the sportsbook main line
// Calibration: chances are pulled toward 50% by k, fitted on the real graded main-line props (Brier), because sportsbook
// lines are sharper than the test lines. Pick gate: a prop is a Pick only at a calibrated 60%+, the level where the real
// main-line record is 58%+ on 50+ props; the rest are leans. Sportsbook lines choose which line is graded, never our number.
{ const realRows = []; if (ML) for (const gm of ML.games || []) for (const q of gm.props || []) { if (q.status !== "hit" && q.status !== "miss") continue; const r = rows.find((x) => x.key === gm.game + ":" + q.player.id && x.s === q.fam); if (!r) continue; const k = out.stats[q.fam].chosen; realRows.push({ date: gm.date, p: pOver(r.v[k], q.line, disp[k + q.fam]), y: q.actual > q.line ? 1 : 0 }); }
  // K is fitted on the OLDER 60% of graded main lines only; the gate bands below are reported on the NEWER 40% (out of sample).
  realRows.sort((a, b) => String(a.date || "").localeCompare(String(b.date || ""))); const rc = Math.floor(realRows.length * 0.6), older = realRows.slice(0, rc), newer = realRows.slice(rc);
  let K = 1, bestB = Infinity; for (let k = 0.3; k <= 1.001; k += 0.05) { const b = older.reduce((a, r) => a + (0.5 + k * (r.p - 0.5) - r.y) ** 2, 0) / Math.max(1, older.length); if (b < bestB) { bestB = b; K = +k.toFixed(2); } }
  if (realRows.length < 200) K = 0.65; // too few graded main lines this run: keep the 2026-12-14 fit (860 props)
  const cal = (p) => 0.5 + K * (p - 0.5), gateBands = {}; for (const r of (newer.length >= 80 ? newer : realRows)) { const c = cal(r.p), q = Math.max(c, 1 - c), b = q >= 0.6 ? "60+" : q >= 0.55 ? "55-60" : "50-55"; (gateBands[b] ||= { n: 0, hit: 0 }); gateBands[b].n++; gateBands[b].hit += (c >= 0.5) === (r.y === 1); }
  const ODD = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "odds.json"), "utf8")); } catch { return { games: {} }; } })();
  const INJ = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "injuries.json"), "utf8")).list || []; } catch { return []; } })();
  const outIds = new Set(INJ.filter((x) => /^out$|doubtful/i.test(x.status)).map((x) => String(x.id))), qIds = new Set(INJ.filter((x) => /questionable|day-to-day/i.test(x.status)).map((x) => String(x.id)));
  const now = Date.now(), picks = [];
  for (const [gid, g] of Object.entries(ODD.games || {})) { if (!g.props || Date.parse(g.date) <= now || Date.parse(g.date) > now + 2 * 864e5) continue;
    const MISS = {}; for (const t of [g.home, g.away]) { let m = 0; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (outIds.has(String(id)) && q && q.ew.min >= 20 && now - Date.parse(d) <= 21 * 864e5) m += q.ew.min; } MISS[t] = Math.min(0.4, m / 240); }
    for (const [pid, lines] of Object.entries(g.props)) { const st = P.get(pid); if (!st || st.n < 8 || outIds.has(pid) || ![g.home, g.away].includes(st.team)) continue;
      const opT = T.get(st.team === g.home ? g.away : g.home), starter = (st.starts || []).reduce((a, b) => a + b, 0) >= 3;
      const opp = Object.fromEntries(STATS.map((s) => [s, opT && opT.n >= 5 && L.allow[s] > 0 ? Math.pow(opT.allow[s] / L.allow[s], 0.6) : 1]));
      const roleMin = starter ? (st.ew.starterMin ?? st.ew.min) : (st.ew.benchMin ?? st.ew.min);
      const x = { avg10: Object.fromEntries(STATS.map((s) => [s, st.last.slice(-10).reduce((a, r) => a + r[s], 0) / Math.min(10, st.last.length)])), ewSlow: st.ew.slow, rate: st.ew.rate, minProj: st.ew.min, minProjRole: 0.5 * st.ew.min + 0.5 * roleMin, opp, home: st.team === g.home, miss: MISS[st.team] || 0 };
      for (const s of STATS) { const line = lines[s]; if (!Number.isFinite(line)) continue; const k = out.stats[s].chosen, mean = VARIANTS[k].mean(s, x), p0 = pOver(mean, line, disp[k + s]), c = cal(p0), over = c >= 0.5, q = over ? c : 1 - c;
        // QA for this prediction (data only): enough games, minutes, line near the player's range, not questionable
        const qa = { games: st.n, gamesOk: st.n >= 15, minutes: +st.ew.min.toFixed(1), minutesOk: st.ew.min >= 20, lineGap: +(mean - line).toFixed(1), lineOk: Math.abs(mean - line) <= Math.max(3, 0.6 * line), fresh: now - Date.parse(st.lastDate) <= 10 * 864e5, questionable: qIds.has(pid) };
        qa.pass = qa.gamesOk && qa.minutesOk && qa.lineOk && qa.fresh && !qa.questionable;
        picks.push({ game: gid, date: g.date, home: g.home, away: g.away, player: { id: pid, n: st.name, t: st.team }, fam: s, line, side: over ? "over" : "under", p: +q.toFixed(3), raw: +Math.max(p0, 1 - p0).toFixed(3), mean: +mean.toFixed(1), fairOdds: +(1 / q).toFixed(2), prices: g.propPrices?.[pid]?.[s] || null, minPrice: g.propPrices?.[pid]?.[s]?.length === 2 ? Math.min(...g.propPrices[pid][s]) : null, tier: q >= 0.6 && qa.pass ? "pick" : "lean", qa, why: [`expected ${mean.toFixed(1)} vs line ${line}`, `${st.ew.min.toFixed(0)} min a game${starter ? " as a starter" : " off the bench"}`, Math.abs(opp[s] - 1) >= 0.03 ? `opponent allows ${opp[s] > 1 ? "more" : "fewer"} ${s} than average (x${opp[s].toFixed(2)})` : null, x.miss >= 0.05 ? `teammates out: ${Math.round(x.miss * 240)} regular minutes to share` : null].filter(Boolean) }); } } }
  const MIN_PRICE = 1.7; picks.sort((a, b) => b.p - a.p); const seen = new Set(), top = []; for (const x of picks) { if (x.tier !== "pick" || seen.has(x.player.id) || !(x.minPrice >= MIN_PRICE)) continue; seen.add(x.player.id); top.push(x); if (top.length >= 10) break; }
  const pub = { updated: new Date().toISOString(), formula: Object.fromEntries(STATS.map((s) => [s, out.stats[s].label])), calibration: { k: K, realProps: realRows.length, byBand: gateBands },
    gate: "A Pick needs a calibrated chance of 60%+ and passes every data check (15+ games, 20+ minutes, line within the player's range, played in the last 10 days, not questionable). Others are leans.",
    minPrice: MIN_PRICE, oddsNote: "Top 10 lists only props where both sportsbook prices (over and under, from ESPN's feed, which does not label which is which) are 1.70 or more, so the side we pick pays at least 1.70. Prices only filter the list; they never change our chance. Fair odds = 1 / our chance.",
    top, all: picks };
  const dir = path.join(ROOT, "public", "data"); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "props-top.json"), JSON.stringify(pub));
  console.log(`live: calibration k ${K} on ${realRows.length} real props (bands ${JSON.stringify(gateBands)}); ${picks.length} props on upcoming games, ${picks.filter((x) => x.tier === "pick").length} picks, top 10: ${top.map((x) => x.player.n + " " + x.side + " " + x.line + " " + x.fam + " " + Math.round(x.p * 100) + "%").join("; ")}`); }
