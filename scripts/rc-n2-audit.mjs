// rc-n2: full audit of every graded main-line player prop (reverse check, brainstormer N2).
// Read-only on inputs. Writes data/rc-n2-audit.json. Usage: node scripts/rc-n2-audit.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = "E:/C-drive-relocated/Codex-projects-2026-11-05/nba-analyzer";
const PUB = "G:/claude-work/oddssmash/pub";
const rd = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const ML = rd(path.join(PUB, "nba-mainline-log.json"));
const PL = rd(path.join(PUB, "nba-picks-log.json"));
const STATS = ["pts", "reb", "ast", "tpm"];

// ---------- graded props
const props = [];
for (const g of ML.games) for (const [i, p] of (g.props || []).entries()) {
  if (p.status !== "hit" && p.status !== "miss") continue;
  props.push({ game: g.game, date: g.date, day: g.date.slice(0, 10), home: g.home, away: g.away, hs: g.hs, as: g.as, rank: i + 1, nInGame: g.props.length,
    spreadAbs: g.spread ? Math.abs(g.spread.line) : null, spreadPickTeam: g.spread?.pick ?? null, spreadLine: g.spread?.line ?? null, totalLine: g.total?.line ?? null,
    pid: String(p.player.id), name: p.player.n, team: String(p.player.t), fam: p.fam, line: p.line, side: p.side, p: p.p, actual: p.actual, y: p.status === "hit" ? 1 : 0 });
}
const voids = ML.games.reduce((a, g) => a + (g.props || []).filter((p) => p.status === "void").length, 0);
// projected minutes from the Picks-tab log (same game, same player)
const projMin = new Map();
for (const q of PL.picks) if (q.player?.projMin != null) projMin.set(q.game + ":" + q.player.id, q.player.projMin);

// ---------- walk-forward state from box scores
const GD = path.join(ROOT, "data", "games");
const games = fs.readdirSync(GD).map((f) => { try { return rd(path.join(GD, f)); } catch { return null; } })
  .filter((g) => g && g.completed && g.players?.length && [2, 3, 5].includes(g.stype)).sort((a, b) => a.date.localeCompare(b.date));
const gameById = new Map(games.map((g) => [String(g.id), g]));
const need = new Map(); for (const p of props) { const k = p.game; if (!need.has(k)) need.set(k, []); need.get(k).push(p); }
const P = new Map(), T = new Map(), L = { allow: {} }, TM = new Map(), lastTeamGame = new Map(), teamPoss = new Map();
let leaguePoss = null;
const ewU = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
const residRows = []; // for dispersion fit: our reference mean vs actual
for (const g of games) {
  const day = g.date.slice(0, 10), teams = [String(g.home), String(g.away)];
  const playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  const MISS = {}, RET = {};
  for (const t of teams) { let m = 0, r = 0, rn = []; const prevSet = lastTeamGame.get(t);
    for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!q || q.ew.min < 20 || Date.parse(day) - Date.parse(d) > 21 * 864e5) continue;
      if (!playing.has(id) && Date.parse(day) - Date.parse(d) <= 10 * 864e5) m += q.ew.min;
      if (playing.has(id) && prevSet && !prevSet.has(id) && prevSet.size >= 5) { r += q.ew.min; rn.push(q.name); } }
    MISS[t] = Math.min(0.4, m / 240); RET[t] = { min: r, names: rn }; }
  // snapshot features for audited props before updating
  for (const pr of need.get(String(g.id)) || []) {
    const st = P.get(pr.pid), opp = pr.team === teams[0] ? teams[1] : teams[0], box = g.players.find((x) => String(x.id) === pr.pid);
    pr.box = box ? { min: box.min, st: box.st, pf: box.pf, ej: box.ej, fga: box.fga, tpa: box.tpa, stat: box[pr.fam] } : null;
    pr.margin = (pr.team === String(g.home) ? 1 : -1) * (g.hs - g.as);
    pr.home = pr.team === String(g.home);
    pr.miss = MISS[pr.team] ?? null; pr.retNames = (RET[pr.team]?.names || []).filter((n) => n !== pr.name); pr.retSelf = (RET[pr.team]?.names || []).includes(pr.name); pr.ret = pr.retNames.length ? RET[pr.team].min : 0;
    const opT = T.get(opp); pr.oppF = opT && opT.n >= 5 && L.allow[pr.fam] > 0 ? opT.allow[pr.fam] / L.allow[pr.fam] : null;
    const pa = teamPoss.get(pr.team), pb = teamPoss.get(opp); pr.pace = pa?.n >= 5 && pb?.n >= 5 ? (pa.v + pb.v) / 2 : null;
    pr.projMin = projMin.get(pr.game + ":" + pr.pid) ?? null;
    if (st && st.n >= 1) {
      const last = st.last, l10 = last.slice(-10), l5m = st.mins.slice(-5), mu5 = l5m.reduce((a, b) => a + b, 0) / l5m.length;
      pr.st = { n: st.n, ewMin: st.ew.min, rate: st.ew.rate[pr.fam], avg10: l10.reduce((a, r) => a + r[pr.fam], 0) / l10.length,
        avg3: last.slice(-3).reduce((a, r) => a + r[pr.fam], 0) / Math.min(3, last.length), seasonAvg: st.sum[pr.fam] / st.n, seasonPts: st.sum.pts / st.n,
        minSd5: Math.sqrt(l5m.reduce((a, b) => a + (b - mu5) ** 2, 0) / l5m.length), starts5: (st.starts || []).slice(-5).reduce((a, b) => a + b, 0),
        b2b: Date.parse(day) - Date.parse(st.lastDate) <= 864e5 * 1.1, restDays: (Date.parse(day) - Date.parse(st.lastDate)) / 864e5,
        hitRate10: l10.filter((r) => r[pr.fam] > pr.line).length / l10.length };
      pr.refMean = st.ew.rate[pr.fam] * (pr.projMin ?? st.ew.min) * (1 + 0.5 * (MISS[pr.team] || 0));
    }
  }
  // reference means for dispersion fit
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const st = P.get(String(pl.id)); if (!st || st.n < 8) continue;
    for (const s of STATS) residRows.push({ s, m: st.ew.rate[s] * st.ew.min, a: pl[s] || 0 }); }
  // update
  const tot = {}; for (const t of teams) tot[t] = { min: 0, poss: 0 }; for (const s of STATS) for (const t of teams) tot[t][s] = 0;
  for (const pl of g.players) { const t = String(pl.t); if (!tot[t] || !pl.min || pl.dnp) continue; for (const s of STATS) tot[t][s] += pl[s] || 0; tot[t].min += pl.min; tot[t].poss += (pl.fga || 0) - (pl.oreb || 0) + (pl.to || 0) + 0.44 * (pl.fta || 0);
    const id = String(pl.id), st = P.get(id) || { n: 0, ew: { rate: {} }, last: [], mins: [], sum: { pts: 0, reb: 0, ast: 0, tpm: 0 } };
    if (st.lastDate && Date.parse(day) - Date.parse(st.lastDate) > 120 * 864e5) { st.n = 0; st.sum = { pts: 0, reb: 0, ast: 0, tpm: 0 }; st.last = []; st.mins = []; }
    ewU(st.ew, "min", pl.min, 0.25); for (const s of STATS) { ewU(st.ew.rate, s, (pl[s] || 0) / Math.max(pl.min, 4), Math.max(0.06, 1 / (st.n + 2))); st.sum[s] += pl[s] || 0; }
    st.last.push(Object.fromEntries(STATS.map((s) => [s, pl[s] || 0]))); if (st.last.length > 20) st.last.shift(); st.mins.push(pl.min); if (st.mins.length > 20) st.mins.shift();
    st.n++; st.lastDate = day; st.name = pl.n; (st.starts ||= []).push(pl.st ? 1 : 0); if (st.starts.length > 10) st.starts.shift(); P.set(id, st);
    if (!TM.has(t)) TM.set(t, new Map()); for (const [, m] of TM) m.delete(id); TM.get(t).set(id, day); }
  for (const t of teams) { lastTeamGame.set(t, new Set(g.players.filter((p) => String(p.t) === t && p.min && !p.dnp).map((p) => String(p.id))));
    const o = teams.find((u) => u !== t), mins = Math.max(240, tot[o].min); const tt = T.get(t) || { n: 0, allow: {} };
    for (const s of STATS) { const v = tot[o][s] * 240 / mins; ewU(tt.allow, s, v, 0.08); L.allow[s] = L.allow[s] ? L.allow[s] + 0.002 * (v - L.allow[s]) : v; } tt.n++; T.set(t, tt);
    const tp = teamPoss.get(t) || { n: 0 }; const pv = tot[t].poss * 240 / Math.max(240, tot[t].min); tp.v = tp.v == null ? pv : tp.v + 0.1 * (pv - tp.v); tp.n++; teamPoss.set(t, tp); }
}
// ---------- dispersion (NB, Var = m + d m^2) by stat, method of moments
const DISP = {}; for (const s of STATS) { let num = 0, den = 0; for (const r of residRows) if (r.s === s && r.m > 0.3) { num += (r.a - r.m) ** 2 - r.m; den += r.m * r.m; } DISP[s] = Math.max(0, num / den); }
function pOver(mean, line, disp) { const k = Math.floor(line); if (mean <= 0) return 0; let cdf = 0; const r = 1 / Math.max(disp, 1e-6), pp = r / (r + mean); let pk = Math.pow(pp, r); for (let i = 0; i <= k; i++) { cdf += pk; pk *= ((i + r) / (i + 1)) * (1 - pp); } return Math.min(1, Math.max(0, 1 - cdf)); }
function implied(pOv, line, disp) { let lo = 0.01, hi = 120; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (pOver(m, line, disp) < pOv) lo = m; else hi = m; } return (lo + hi) / 2; }
for (const p of props) { const pov = p.side === "over" ? p.p : 1 - p.p; p.impMean = implied(pov, p.line, DISP[p.fam]); }

// ---------- derived labels
const LOW = { pts: 9.5, reb: 3.5, ast: 2.5, tpm: 1.5 };
for (const p of props) {
  p.lowLine = p.line <= LOW[p.fam];
  p.role = !p.st ? "unknown" : p.st.seasonPts >= 20 || p.st.ewMin >= 33 ? "star" : p.st.starts5 >= 3 ? "starter" : "bench";
  p.minP = p.projMin ?? p.st?.ewMin ?? null; p.minA = p.box?.min ?? null;
  p.signedErr = p.actual - p.impMean; // actual - implied projection
  p.gapRel = (p.impMean - p.line) / Math.max(1, p.line);
  p.pBand = p.p >= 0.8 ? "80+" : p.p >= 0.7 ? "70-80" : p.p >= 0.65 ? "65-70" : p.p >= 0.6 ? "60-65" : "<60";
}
const dates = [...new Set(props.map((p) => p.day))].sort();
let cum = 0, cutDay = dates[0]; for (const d of dates) { cum += props.filter((p) => p.day === d).length; if (cum >= props.length / 2) { cutDay = d; break; } }
for (const p of props) p.half = p.day <= cutDay ? "older" : "newer";

// ---------- helpers
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
function agg(xs) { const n = xs.length; if (!n) return { n: 0 }; const hit = xs.reduce((a, p) => a + p.y, 0), said = xs.reduce((a, p) => a + p.p, 0) / n, rate = hit / n;
  return { n, hit, rate: r3(rate), said: r3(said), gap: r3(rate - said), se: r3(Math.sqrt(rate * (1 - rate) / n)), brier: r3(xs.reduce((a, p) => a + (p.p - p.y) ** 2, 0) / n),
    meanErr: r3(xs.reduce((a, p) => a + p.signedErr * (p.side === "over" ? 1 : -1), 0) / n) }; }
const groupBy = (xs, f) => { const o = {}; for (const x of xs) { const k = f(x); if (k == null) continue; (o[k] ||= []).push(x); } return Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, agg(v)])); };
const out = { made: new Date().toISOString(), inputs: { mainlineUpdated: ML.updated, gradedProps: props.length, voids, dates: [dates[0], dates[dates.length - 1]], cutDay, older: props.filter((p) => p.half === "older").length, newer: props.filter((p) => p.half === "newer").length,
  withBox: props.filter((p) => p.box).length, withState: props.filter((p) => p.st).length, withProjMin: props.filter((p) => p.projMin != null).length, disp: Object.fromEntries(STATS.map((s) => [s, r3(DISP[s])])) }, H: {} };
const H = out.H;
H.overall = agg(props);
// 1. calibration
H.h01_pBand = groupBy(props, (p) => p.pBand);
H.h02_market = groupBy(props, (p) => p.fam);
H.h03_side = groupBy(props, (p) => p.side);
H.h04_marketSide = groupBy(props, (p) => p.fam + "_" + p.side);
H.h05_lowLine = groupBy(props, (p) => (p.lowLine ? "low" : "high") + "_" + p.side);
H.h05b_lowLineByMarket = groupBy(props, (p) => p.fam + "_" + (p.lowLine ? "low" : "high") + "_" + p.side);
H.h06_role = groupBy(props, (p) => p.role + "_" + p.side);
H.h06b_roleAll = groupBy(props, (p) => p.role);
// 2. projection bias: actual - implied mean (and our walk-forward reference mean)
const bias = (xs) => { const n = xs.length; if (!n) return { n: 0 }; const e = xs.map((p) => p.signedErr), m = e.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(e.reduce((a, b) => a + (b - m) ** 2, 0) / n);
  const rel = xs.reduce((a, p) => a + p.actual / Math.max(0.3, p.impMean), 0) / n, ref = xs.filter((p) => p.refMean != null);
  return { n, meanActualMinusProj: r3(m), seMean: r3(sd / Math.sqrt(n)), meanProj: r3(xs.reduce((a, p) => a + p.impMean, 0) / n), meanActual: r3(xs.reduce((a, p) => a + p.actual, 0) / n), meanLine: r3(xs.reduce((a, p) => a + p.line, 0) / n),
    ratioActualToProj: r3(rel), refMeanN: ref.length, refMeanActualMinusRef: ref.length ? r3(ref.reduce((a, p) => a + p.actual - p.refMean, 0) / ref.length) : null, refMinusImplied: ref.length ? r3(ref.reduce((a, p) => a + p.refMean - p.impMean, 0) / ref.length) : null }; };
const biasBy = (f) => { const o = {}; for (const p of props) { const k = f(p); if (k == null) continue; (o[k] ||= []).push(p); } return Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, bias(v)])); };
H.h07_biasMarketSide = biasBy((p) => p.fam + "_" + p.side);
H.h08_biasRoleSide = biasBy((p) => p.role + "_" + p.side);
H.h08b_biasLowLine = biasBy((p) => (p.lowLine ? "low" : "high") + "_" + p.side);
// 3. minutes
const minRows = props.filter((p) => p.minP != null && p.minA != null);
const minAgg = (xs) => { const n = xs.length; if (!n) return { n: 0 }; const d = xs.map((p) => p.minA - p.minP); const misses = xs.filter((p) => !p.y);
  let minCaused = 0; for (const p of misses) { const rateA = p.actual / Math.max(1, p.minA), cf = rateA * p.minP; if ((cf > p.line) === (p.side === "over")) minCaused++; }
  return { n, meanMinActualMinusProj: r3(d.reduce((a, b) => a + b, 0) / n), shareMinShort5: r3(d.filter((x) => x <= -5).length / n), shareMinLong5: r3(d.filter((x) => x >= 5).length / n), misses: misses.length,
    missesFixedIfMinutesAsProjected: minCaused, shareMissesMinutes: r3(minCaused / Math.max(1, misses.length)) }; };
H.h09_minutes = { all: minAgg(minRows), bySide: Object.fromEntries(["over", "under"].map((s) => [s, minAgg(minRows.filter((p) => p.side === s))])), byRole: Object.fromEntries(["star", "starter", "bench"].map((s) => [s, minAgg(minRows.filter((p) => p.role === s))])),
  projMinSource: { picksLog: props.filter((p) => p.projMin != null).length, ewFallback: props.filter((p) => p.projMin == null && p.st).length } };
H.h10_minutesBucket = groupBy(minRows, (p) => { const d = p.minA - p.minP; return d <= -5 ? "a_short5+" : d < -2 ? "b_short2-5" : d <= 2 ? "c_normal" : "d_long2+"; });
H.h10b_normalMinutesBySide = groupBy(minRows.filter((p) => Math.abs(p.minA - p.minP) <= 3), (p) => p.fam + "_" + p.side);
// variance decomposition of log(actual/proj) into minutes and rate (overs with actual>0)
{ const xs = minRows.filter((p) => p.actual > 0 && p.minA > 0 && p.impMean > 0); const lm = xs.map((p) => Math.log(p.minA / p.minP)), lr = xs.map((p) => Math.log((p.actual / p.minA) / (p.impMean / p.minP)));
  const v = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length; }; const tot = xs.map((_, i) => lm[i] + lr[i]);
  H.h11_logVarianceSplit = { n: xs.length, varTotal: r3(v(tot)), varMinutes: r3(v(lm)), varRate: r3(v(lr)), shareMinutes: r3(v(lm) / v(tot)), meanLogMin: r3(lm.reduce((a, b) => a + b, 0) / lm.length), meanLogRate: r3(lr.reduce((a, b) => a + b, 0) / lr.length) }; }
H.h12_minSd5 = groupBy(props.filter((p) => p.st), (p) => (p.st.minSd5 <= 3 ? "a_stable<=3" : p.st.minSd5 <= 6 ? "b_mid3-6" : "c_volatile>6") + "_" + p.side);
H.h13_projMinVsEw = groupBy(props.filter((p) => p.st && p.projMin != null), (p) => { const d = p.projMin - p.st.ewMin; return d >= 3 ? "a_proj3+above" : d <= -3 ? "c_proj3+below" : "b_close"; });
// 4. context
H.h14_oppFactor = groupBy(props.filter((p) => p.oppF != null), (p) => (p.oppF >= 1.05 ? "a_soft" : p.oppF <= 0.95 ? "c_tough" : "b_avg") + "_" + p.side);
{ const pv = props.filter((p) => p.pace != null).map((p) => p.pace).sort((a, b) => a - b), t1 = pv[Math.floor(pv.length / 3)], t2 = pv[Math.floor(2 * pv.length / 3)];
  H.h15_pace = { cuts: [r3(t1), r3(t2)], groups: groupBy(props.filter((p) => p.pace != null), (p) => (p.pace < t1 ? "a_slow" : p.pace < t2 ? "b_mid" : "c_fast") + "_" + p.side) }; }
H.h16_blowoutFinal = groupBy(props, (p) => (Math.abs(p.margin) >= 15 ? "blowout15+" : "close") + "_" + p.side);
H.h16b_blowoutFinalBySideOfMargin = groupBy(props.filter((p) => Math.abs(p.margin) >= 15), (p) => (p.margin > 0 ? "winner" : "loser") + "_" + p.role + "_" + p.side);
H.h17_preGameSpread = groupBy(props.filter((p) => p.spreadAbs != null), (p) => (p.spreadAbs >= 9 ? "big9+" : "normal") + "_" + p.side);
H.h18_b2b = groupBy(props.filter((p) => p.st), (p) => (p.st.b2b ? "b2b" : p.st.restDays >= 3 ? "rest3+" : "rest1-2") + "_" + p.side);
H.h19_homeAway = groupBy(props, (p) => (p.home ? "home" : "away") + "_" + p.side);
H.h20_totalLine = groupBy(props.filter((p) => p.totalLine != null), (p) => (p.totalLine >= 235 ? "high235+" : p.totalLine <= 222 ? "low<=222" : "mid") + "_" + p.side);
// 5. teammates
H.h21_teammateReturning = groupBy(props, (p) => (p.ret >= 20 ? "returner20+min" : "none") + "_" + p.side);
H.h21b_returnerExamples = props.filter((p) => p.ret >= 20).slice(0, 12).map((p) => ({ day: p.day, name: p.name, fam: p.fam, side: p.side, line: p.line, actual: p.actual, y: p.y, returned: p.retNames }));
H.h22_teammatesOut = groupBy(props.filter((p) => p.miss != null), (p) => (p.miss >= 0.1 ? "out10%+" : p.miss > 0 ? "out0-10%" : "none") + "_" + p.side);
// 6. same-game clustering
{ const byG = {}; for (const p of props) (byG[p.game] ||= []).push(p); const gs = Object.values(byG).filter((x) => x.length >= 2);
  let pairs = 0, both = 0, sameTeamPairs = 0, sameTeamBoth = 0, mrate = 1 - H.overall.rate; const dist = {}; let chiE = 0;
  for (const xs of gs) { const m = xs.filter((p) => !p.y).length; const k = xs.length; dist[k + ":" + m] = (dist[k + ":" + m] || 0) + 1;
    for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) { pairs++; const bm = !xs[i].y && !xs[j].y; both += bm; if (xs[i].team === xs[j].team) { sameTeamPairs++; sameTeamBoth += bm; } } }
  // variance of misses per game vs binomial
  let obsVar = 0, expVar = 0; for (const xs of gs) { const k = xs.length, m = xs.filter((p) => !p.y).length; obsVar += (m - k * mrate) ** 2; expVar += k * mrate * (1 - mrate); }
  const gamesHalfMiss = gs.filter((xs) => xs.filter((p) => !p.y).length / xs.length >= 0.5);
  H.h23_sameGame = { games: gs.length, missRate: r3(mrate), pairBothMiss: r3(both / pairs), pairBothMissIfIndep: r3(mrate * mrate), sameTeamPairBothMiss: r3(sameTeamBoth / sameTeamPairs), sameTeamPairs,
    dispersionRatio: r3(obsVar / expVar), gamesWith50pctPlusMisses: gamesHalfMiss.length, missesInThoseGames: gamesHalfMiss.reduce((a, xs) => a + xs.filter((p) => !p.y).length, 0), totalMisses: props.filter((p) => !p.y).length };
  // rank within game
  H.h24_rankInGame = groupBy(props, (p) => (p.rank <= 2 ? "a_top2" : p.rank <= 4 ? "b_3-4" : "c_5-8")); }
// 7. players we get wrong
{ const byP = {}; for (const p of props) (byP[p.pid] ||= []).push(p);
  H.h25_players = Object.values(byP).filter((xs) => xs.length >= 4).map((xs) => ({ name: xs[0].name, n: xs.length, hit: xs.reduce((a, p) => a + p.y, 0), said: r3(xs.reduce((a, p) => a + p.p, 0) / xs.length), overs: xs.filter((p) => p.side === "over").length,
    meanErr: r3(xs.reduce((a, p) => a + p.signedErr * (p.side === "over" ? 1 : -1), 0) / xs.length), fams: [...new Set(xs.map((p) => p.fam))].join("/") })).sort((a, b) => a.hit / a.n - b.hit / b.n).slice(0, 15);
  const multi = Object.values(byP).filter((xs) => xs.length >= 4); H.h25b_repeatPlayersVsOnce = { repeat4plus: agg(multi.flat()), fewer: agg(Object.values(byP).filter((xs) => xs.length < 4).flat()) }; }
// 8. sportsbook line as information
H.h26_projVsLineGap = groupBy(props, (p) => { const g = Math.abs(p.gapRel); return (g >= 0.3 ? "c_big30%+" : g >= 0.15 ? "b_mid15-30%" : "a_small<15%") + "_" + p.side; });
H.h26b_bigGapWhoRight = (() => { const xs = props.filter((p) => Math.abs(p.gapRel) >= 0.3); const closerLine = xs.filter((p) => Math.abs(p.actual - p.line) < Math.abs(p.actual - p.impMean)).length; return { n: xs.length, actualCloserToLine: closerLine, actualCloserToProj: xs.length - closerLine, meanAbsErrLine: r3(xs.reduce((a, p) => a + Math.abs(p.actual - p.line), 0) / xs.length), meanAbsErrProj: r3(xs.reduce((a, p) => a + Math.abs(p.actual - p.impMean), 0) / xs.length) }; })();
H.h26c_allWhoCloser = (() => { const xs = props; return { n: xs.length, maeLine: r3(xs.reduce((a, p) => a + Math.abs(p.actual - p.line), 0) / xs.length), maeProj: r3(xs.reduce((a, p) => a + Math.abs(p.actual - p.impMean), 0) / xs.length), byFam: Object.fromEntries(STATS.map((s) => { const q = xs.filter((p) => p.fam === s); return [s, { n: q.length, maeLine: r3(q.reduce((a, p) => a + Math.abs(p.actual - p.line), 0) / q.length), maeProj: r3(q.reduce((a, p) => a + Math.abs(p.actual - p.impMean), 0) / q.length) }]; })) }; })();
H.h27_lineVsAvg10 = groupBy(props.filter((p) => p.st), (p) => { const d = (p.line - p.st.avg10) / Math.max(1, p.st.avg10); return (d <= -0.15 ? "a_lineBelowAvg15%+" : d >= 0.15 ? "c_lineAboveAvg15%+" : "b_lineNearAvg") + "_" + p.side; });
H.h28_hitRate10 = groupBy(props.filter((p) => p.st && p.st.n >= 5), (p) => (p.side === "over" ? (p.st.hitRate10 >= 0.7 ? "a_cleared70%+" : p.st.hitRate10 >= 0.5 ? "b_cleared50-70%" : "c_cleared<50%") : (p.st.hitRate10 <= 0.3 ? "a_underCleared70%+" : p.st.hitRate10 <= 0.5 ? "b_under50-70%" : "c_under<50%")) + "_" + p.side);
H.h29_hotHand = groupBy(props.filter((p) => p.st), (p) => { const d = (p.st.avg3 - p.st.avg10) / Math.max(1, p.st.avg10); return (d >= 0.25 ? "a_hot" : d <= -0.25 ? "c_cold" : "b_flat") + "_" + p.side; });
H.h30_sampleSize = groupBy(props.filter((p) => p.st), (p) => (p.st.n < 10 ? "a_<10g" : p.st.n < 15 ? "b_10-14g" : "c_15+g"));
H.h31_week = groupBy(props, (p) => p.day <= "2026-11-30" ? "a_Nov24-30" : p.day <= "2026-12-07" ? "b_Dec1-7" : "c_Dec8-14");
H.h32_postHocMissReasons = (() => { const ms = props.filter((p) => !p.y && p.box); const c = { foul5plus: 0, min10Short: 0, ejected: 0, overActual0: 0 }; for (const p of ms) { if (p.box.pf >= 5) c.foul5plus++; if (p.minP != null && p.box.min <= p.minP - 10) c.min10Short++; if (p.box.ej) c.ejected++; if (p.side === "over" && p.actual === 0) c.overActual0++; } return { misses: ms.length, ...c }; })();
H.h33_pDistanceFromLineInteger = groupBy(props, (p) => p.fam + "_" + (p.line <= 2.5 ? "line<=2.5" : "line>2.5") + "_" + p.side);
H.h34_shotVolume = groupBy(props.filter((p) => p.box && (p.fam === "pts" || p.fam === "tpm") && p.side === "over"), (p) => { const att = p.fam === "pts" ? p.box.fga : p.box.tpa; return "over_" + p.fam + "_" + (p.y ? "hit" : "miss"); });

// ---------- calibration map: stated p -> real, per market and side; plus a linear shrink k fit on the older half
const calMap = {};
for (const f of STATS) for (const s of ["over", "under"]) { const xs = props.filter((p) => p.fam === f && p.side === s); if (!xs.length) continue;
  const bands = {}; for (const p of xs) { const b = p.p >= 0.75 ? "75+" : p.p >= 0.68 ? "68-75" : "60-68"; (bands[b] ||= []).push(p); }
  const fitK = (ys) => { let best = 1, bb = Infinity; for (let k = -0.5; k <= 1.2001; k += 0.05) { const b = ys.reduce((a, p) => a + (0.5 + k * (p.p - 0.5) - p.y) ** 2, 0) / ys.length; if (b < bb) { bb = b; best = +k.toFixed(2); } } return best; };
  const old = xs.filter((p) => p.half === "older"), neu = xs.filter((p) => p.half === "newer"), k = old.length >= 15 ? fitK(old) : null;
  calMap[f + "_" + s] = { n: xs.length, bands: Object.fromEntries(Object.entries(bands).sort().map(([b, v]) => [b, { n: v.length, said: r3(v.reduce((a, p) => a + p.p, 0) / v.length), real: r3(v.reduce((a, p) => a + p.y, 0) / v.length) }])),
    kOlder: k, kAll: fitK(xs), newerN: neu.length, newerBrierRaw: neu.length ? r3(neu.reduce((a, p) => a + (p.p - p.y) ** 2, 0) / neu.length) : null, newerBrierCal: neu.length && k != null ? r3(neu.reduce((a, p) => a + (0.5 + k * (p.p - 0.5) - p.y) ** 2, 0) / neu.length) : null,
    exampleMap: k != null ? { "0.60": r3(0.5 + k * 0.1), "0.70": r3(0.5 + k * 0.2), "0.80": r3(0.5 + k * 0.3) } : null }; }
out.calibrationMap = calMap;

// ---------- filter rules: chosen on older half, checked on newer half
const RULES = {
  dropOverLowLine: (p) => !(p.side === "over" && p.lowLine),
  dropOverLowLineExceptTpm: (p) => !(p.side === "over" && p.lowLine && p.fam !== "tpm"),
  capP80: (p) => p.p < 0.8,
  capP75: (p) => p.p < 0.75,
  minPOver65: (p) => p.side === "under" || p.p >= 0.65,
  stableMinutes: (p) => !p.st || p.st.minSd5 <= 5,
  max2PerGame: (p) => p.rank <= 2,
  max4PerGame: (p) => p.rank <= 4,
  dropReb: (p) => p.fam !== "reb",
  dropRebOver: (p) => !(p.fam === "reb" && p.side === "over"),
  dropBench: (p) => p.role !== "bench",
  dropStarOver: (p) => !(p.role === "star" && p.side === "over"),
  dropBigGap30: (p) => Math.abs(p.gapRel) < 0.3,
  dropBigGap50: (p) => Math.abs(p.gapRel) < 0.5,
  dropLineAboveAvg: (p) => !p.st || !(p.side === "over" && p.line > p.st.avg10),
  overNeedsHitRate60: (p) => p.side === "under" || !p.st || p.st.hitRate10 >= 0.6,
  dropB2BOver: (p) => !p.st || !(p.st.b2b && p.side === "over"),
  dropBigSpread: (p) => p.spreadAbs == null || p.spreadAbs < 9,
  min15Games: (p) => p.st && p.st.n >= 15,
  dropReturner: (p) => !(p.ret >= 20 && p.side === "over"),
  dropColdOver: (p) => !p.st || !(p.side === "over" && (p.st.avg3 - p.st.avg10) / Math.max(1, p.st.avg10) <= -0.25),
  dropSelfReturnOver: (p) => !(p.retSelf && p.side === "over"),
  dropHotOver: (p) => !p.st || !(p.side === "over" && (p.st.avg3 - p.st.avg10) / Math.max(1, p.st.avg10) >= 0.25),
};
const older = props.filter((p) => p.half === "older"), newer = props.filter((p) => p.half === "newer");
const res = (xs) => { const a = agg(xs); return { n: a.n, hit: a.hit, rate: a.rate }; };
out.filters = { baseline: { older: res(older), newer: res(newer) }, single: {} };
for (const [k, f] of Object.entries(RULES)) out.filters.single[k] = { older: res(older.filter(f)), newer: res(newer.filter(f)), olderLift: r3((agg(older.filter(f)).rate || 0) - agg(older).rate), newerLift: r3((agg(newer.filter(f)).rate || 0) - agg(newer).rate) };
// greedy stack on the older half: add the rule with best older hit rate while keeping >= 40% of older props, needs +1pt
{ let chosen = [], cur = older; const keepMin = Math.ceil(older.length * 0.4);
  for (let step = 0; step < 5; step++) { let best = null; for (const [k, f] of Object.entries(RULES)) { if (chosen.includes(k)) continue; const xs = cur.filter(f); if (xs.length < keepMin) continue; const r = agg(xs).rate; if (!best || r > best.r) best = { k, r, xs }; }
    if (!best || best.r < agg(cur).rate + 0.01) break; chosen.push(best.k); cur = best.xs; }
  const fAll = (p) => chosen.every((k) => RULES[k](p));
  out.filters.greedyStack = { rules: chosen, older: res(older.filter(fAll)), newer: res(newer.filter(fAll)), newerBySide: groupBy(newer.filter(fAll), (p) => p.side) }; }
// explicit combos (pre-declared, not tuned): checked on both halves
out.filters.combos = Object.fromEntries([["dropColdOver+dropBigGap30", ["dropColdOver", "dropBigGap30"]], ["dropColdOver+dropBigGap50", ["dropColdOver", "dropBigGap50"]], ["dropColdOver+capP80", ["dropColdOver", "capP80"]], ["dropBigGap30+max2PerGame", ["dropBigGap30", "max2PerGame"]]].map(([nm, ks]) => { const fa = (p) => ks.every((k) => RULES[k](p)); return [nm, { older: res(older.filter(fa)), newer: res(newer.filter(fa)) }]; }));
// extra: model-free actual vs line; sensitivity of implied bias to the assumed dispersion; composition of the gap rule; overall k
H.h35_actualMinusLine = Object.fromEntries(["over", "under"].map((sd) => { const xs = props.filter((p) => p.side === sd); return [sd, { n: xs.length, meanActualMinusLine: r3(xs.reduce((a, p) => a + p.actual - p.line, 0) / xs.length), medianActualMinusLine: r3(xs.map((p) => p.actual - p.line).sort((a, b) => a - b)[Math.floor(xs.length / 2)]) }]; }));
H.h36_dispSensitivity = Object.fromEntries([0.5, 1, 1.5].map((m) => { const o = {}; for (const sd of ["over", "under"]) { const xs = props.filter((p) => p.side === sd); let e = 0; for (const p of xs) e += p.actual - implied(sd === "over" ? p.p : 1 - p.p, p.line, DISP[p.fam] * m); o[sd] = r3(e / xs.length); } return ["disp_x" + m, o]; }));
H.h37_gapRuleComposition = groupBy(props.filter((p) => Math.abs(p.gapRel) < 0.3), (p) => p.fam + "_" + p.side);
H.h37b_gapRuleByHalf = groupBy(props, (p) => p.half + "_" + (Math.abs(p.gapRel) < 0.3 ? "gap<30%" : "gap30%+"));
H.h38_coldOverByHalf = groupBy(props.filter((p) => p.st && p.side === "over"), (p) => p.half + "_" + ((p.st.avg3 - p.st.avg10) / Math.max(1, p.st.avg10) <= -0.25 ? "cold" : "notCold"));
H.h39_minutesShortByHalf = groupBy(minRows, (p) => p.half + "_" + (p.minA - p.minP <= -5 ? "short5+" : "notShort"));
H.h40_selfReturning = groupBy(props, (p) => (p.retSelf ? "selfReturnsFromAbsence" : "no") + "_" + p.side);
{ const all = props.filter((p) => p.half === "older"); let best = 1, bb = Infinity; for (let k = 0; k <= 1.0001; k += 0.05) { const b = all.reduce((a, p) => a + (0.5 + k * (p.p - 0.5) - p.y) ** 2, 0) / all.length; if (b < bb) { bb = b; best = +k.toFixed(2); } }
  const nw = props.filter((p) => p.half === "newer"); out.calibrationOverall = { kOlder: best, newerBrierRaw: r3(nw.reduce((a, p) => a + (p.p - p.y) ** 2, 0) / nw.length), newerBrierCal: r3(nw.reduce((a, p) => a + (0.5 + best * (p.p - 0.5) - p.y) ** 2, 0) / nw.length), newerBrierCoin: 0.25 }; }
fs.writeFileSync(path.join(ROOT, "data", "rc-n2-audit.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.inputs));
console.log("overall", JSON.stringify(H.overall));
