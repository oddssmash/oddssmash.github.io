// bs2r2-nba-09-totals.mjs — round-2 reviewer 09 (GAME TOTALS & SPREAD STRUCTURE: pace, rest, travel, schedule).
// Challenges: (A) BS-09 "totals decay 0.2", (B) totals with rest/B2B/travel/league-drift/pace terms,
// (C) game-level availability from the OFFICIAL T-30 injury report (not box.inj) for totals, (D) BS-02 "dog-side only" spreads.
// Doctor Strange: every variant enumerated, chosen on OLDER only with a declared criterion, confirmed on NEWER,
// date-clustered bootstrap (seeded) for intervals. Sportsbook lines (odds.json closing) are used ONLY to grade/filter.
// Inputs (read-only): data/games/*.json (boxes), data/teams.json, G:/claude-work/oddssmash/bs2/{odds,pretip-site}.json,
// G:/claude-work/oddssmash/ir/{index.json,parsed/*} (official NBA injury reports parsed by BS-06). No network.
// Run: node scripts/bs2r2-nba-09-totals.mjs   -> data/bs2r2-nba-09-totals.json
import fs from "node:fs";
import crypto from "node:crypto";
import { ROOT, rd, r3, phi, loadGames, fitOLS } from "./t70-nba-lib.mjs";
import { slotName } from "./bs2-nba-06-fetch.mjs";

const SNAP = "G:/claude-work/oddssmash/bs2", IR = "G:/claude-work/oddssmash/ir";
const SEED = 20261214, CUR = 2027, SPLIT = "2026-11-26"; // same older/newer cut as BS-02 (ET game day)
const B = 2000;
const rng = (s) => () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const etOff = (ms) => (ms < Date.parse("2026-11-01T06:00Z") && ms > Date.parse("2026-03-08T07:00Z") ? -4 : -5);
const etDay = (d) => { const ms = typeof d === "number" ? d : Date.parse(d); return new Date(ms + etOff(ms) * 3600e3).toISOString().slice(0, 10); };
const dayN = (s) => Math.round(Date.parse(s) / 864e5);
const wilson = (h, n, z = 1.96) => { if (!n) return [null, null]; const p = h / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((c - m) / d), r3((c + m) / d)]; };
const decOdds = (o) => (o == null ? 1 + 100 / 110 : o > 0 ? 1 + o / 100 : 1 + 100 / -o);
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex").slice(0, 16);

// date-clustered bootstrap of a statistic over rows (rows carry .day)
function bootByDay(rows, stat, seed) {
  const by = new Map(); for (const r of rows) (by.get(r.day) || by.set(r.day, []).get(r.day)).push(r);
  const cl = [...by.values()], R = rng(seed), v = [];
  for (let i = 0; i < B; i++) { const s = []; for (let j = 0; j < cl.length; j++) s.push(...cl[Math.floor(R() * cl.length)]); const x = stat(s); if (x != null && isFinite(x)) v.push(x); }
  v.sort((a, b) => a - b); return { lo: r3(v[Math.floor(0.025 * v.length)]), hi: r3(v[Math.floor(0.975 * v.length)]), days: cl.length };
}
const rec = (rows, seed) => { const n = rows.length, h = rows.filter((r) => r.hit).length, u = rows.reduce((s, r) => s + (r.hit ? r.dec - 1 : -1), 0);
  return { n, hit: h, rate: n ? r3(h / n) : null, wilson95: wilson(h, n), units: r3(u), roi: n ? r3(u / n) : null,
    dayBoot95_rate: n >= 5 ? (({ lo, hi, days }) => ({ lo, hi, days }))(bootByDay(rows, (s) => s.filter((r) => r.hit).length / s.length, seed)) : null }; };

// ---------- geography (static arena coordinates by team abbr; tz = standard UTC offset) ----------
const GEO = { ATL: [33.757, -84.396, -5], BOS: [42.366, -71.062, -5], BKN: [40.683, -73.975, -5], CHA: [35.225, -80.839, -5], CHI: [41.881, -87.674, -6], CLE: [41.496, -81.688, -5],
  DAL: [32.790, -96.810, -6], DEN: [39.749, -105.008, -7], DET: [42.341, -83.055, -5], GS: [37.768, -122.388, -8], HOU: [29.751, -95.362, -6], IND: [39.764, -86.155, -5],
  LAC: [33.945, -118.343, -8], LAL: [34.043, -118.267, -8], MEM: [35.138, -90.051, -6], MIA: [25.781, -80.188, -5], MIL: [43.045, -87.917, -6], MIN: [44.979, -93.276, -6],
  NO: [29.949, -90.082, -6], NY: [40.751, -73.993, -5], OKC: [35.463, -97.515, -6], ORL: [28.539, -81.384, -5], PHI: [39.901, -75.172, -5], PHX: [33.446, -112.071, -7],
  POR: [45.532, -122.667, -8], SAC: [38.580, -121.500, -8], SA: [29.427, -98.438, -6], TOR: [43.643, -79.379, -5], UTAH: [40.768, -111.901, -7], WSH: [38.898, -77.021, -5] };
const VENUE = { "Arena CDMX": [19.404, -99.096, -6] };
const TEAMS = rd(`${ROOT}/data/teams.json`); const ABBR = Object.fromEntries(TEAMS.map((t) => [t.id, t.abbr]));
const locOf = (g) => VENUE[g.venue] || GEO[ABBR[String(g.home)]] || null;
const km = (a, b) => { if (!a || !b) return 0; const R = 6371, t = Math.PI / 180, dl = (b[0] - a[0]) * t, dn = (b[1] - a[1]) * t;
  const x = Math.sin(dl / 2) ** 2 + Math.cos(a[0] * t) * Math.cos(b[0] * t) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };

// ---------- official injury reports (BS-06 cache): rotation players Out/Doubtful at T-30 ----------
const INDEX = rd(`${IR}/index.json`);
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const flipName = (s) => { const i = s.indexOf(","); return i < 0 ? s : s.slice(i + 1).trim() + " " + s.slice(0, i).trim(); };
const teamByName = (nm) => { const t = TEAMS.find((t) => nm === t.name) || TEAMS.find((t) => nm.endsWith(t.short)) || TEAMS.find((t) => nm.replace("LA ", "Los Angeles ") === t.name); return t ? t.id : null; };
const games = loadGames();
const nameIdx = {};
for (const g of games) if (g.season === CUR) { for (const p of g.players || []) (nameIdx[p.t] ||= {})[norm(p.n)] = p.id; for (const p of g.inj || []) (nameIdx[p.t] ||= {})[norm(p.n)] ??= p.id; }
const repCache = new Map();
function loadReport(name) {
  if (repCache.has(name)) return repCache.get(name); let rows = null; try { rows = rd(`${IR}/parsed/${name}.json`); } catch {}
  if (!Array.isArray(rows)) { repCache.set(name, null); return null; }
  const m = {}; for (const r of rows) { if (!r.team || !r.date) continue; const tid = teamByName(r.team); if (!tid) continue; const e = (m[r.date + "|" + tid] ||= new Map());
    const id = nameIdx[tid]?.[norm(flipName(r.player))]; if (id) e.set(id, r.status); }
  repCache.set(name, m); return m;
}
const mmddyyyy = (day) => `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`;
function reportAt(ms, tipIso, team) { const ent = INDEX[slotName(ms).name]; if (!ent || !ent.got) return null; const rep = loadReport(ent.got); if (!rep) return null;
  const e = rep[mmddyyyy(etDay(tipIso)) + "|" + team]; return e || null; }
const FLAG = (s) => s === "Out" || s === "Doubtful";

// ---------- walk-forward team histories ----------
const TH = new Map(); // team -> [{day, season, pf, pa, poss, loc}]
const PLH = new Map(); // team -> Map(pid -> {gp, min, pts, lastIdx}) this season, plus game count
const lgGames = []; // {dn, season, tot}
const WINS = ["season", "L10", "L15", "L20", "L30", "ew0.1", "ew0.2", "ew0.3"];
const ew = (v, a) => { let s = 0, w = 0, k = 1; for (let i = v.length - 1; i >= 0; i--) { s += k * v[i]; w += k; k *= 1 - a; } return w ? s / w : null; };
const winVal = (h, key, w) => { const cur = h.filter((x) => x.season === CUR); if (w === "season") return cur.length ? mean(cur.map((x) => x[key])) : null;
  const v = h.map((x) => x[key]); if (w[0] === "L") return mean(v.slice(-+w.slice(1))); return ew(v, +w.slice(2)); };
const possOf = (g, t) => { let fga = 0, oreb = 0, to = 0, fta = 0; for (const p of g.players) if (String(p.t) === t) { fga += p.fga || 0; oreb += p.oreb || 0; to += p.to || 0; fta += p.fta || 0; } return fga - oreb + to + 0.44 * fta; };

const rows = [];
for (const g of games) {
  const H = String(g.home), A = String(g.away), day = etDay(g.date), d0 = dayN(day), loc = locOf(g);
  if (g.season === CUR) {
    const hH = TH.get(H) || [], hA = TH.get(A) || [];
    const nSH = hH.filter((x) => x.season === CUR).length, nSA = hA.filter((x) => x.season === CUR).length;
    if (nSH >= 3 && nSA >= 3) {
      const r = { id: String(g.id), day, date: g.date, H, A, y: g.hs + g.as, margin: g.hs - g.as, base: {}, x: {} };
      // league environment (walk-forward): this-season mean total to date, and last 14 days
      const lgCur = lgGames.filter((x) => x.season === CUR), lg14 = lgCur.filter((x) => x.dn >= d0 - 14);
      const lgS = mean(lgCur.map((x) => x.tot)), lgR = lg14.length >= 20 ? mean(lg14.map((x) => x.tot)) : lgS;
      const lgPossS = mean(lgCur.map((x) => x.poss)), lgEffS = 100 * lgS / 2 / lgPossS;
      for (const w of WINS) {
        r.base["raw:" + w] = (winVal(hH, "tot", w) + winVal(hA, "tot", w)) / 2;
        // pace x efficiency: possessions = pH + pA - lg; points per 100 = off + opp def - lg
        const pH = winVal(hH, "poss", w), pA = winVal(hA, "poss", w);
        const oH = 100 * winVal(hH, "pf", w) / pH, dH = 100 * winVal(hH, "pa", w) / pH, oA = 100 * winVal(hA, "pf", w) / pA, dA = 100 * winVal(hA, "pa", w) / pA;
        const poss = pH + pA - lgPossS; r.base["pace:" + w] = poss * ((oH + dA - lgEffS) + (oA + dH - lgEffS)) / 100;
      }
      // schedule / travel features (pre-game knowable)
      const last = (h) => h[h.length - 1];
      const rest = (h) => (h.length ? Math.min(4, d0 - last(h).dn) : 4);
      const third = (h) => (h.length >= 2 && d0 - h[h.length - 2].dn <= 3 ? 1 : 0); // 3 games in 4 nights
      const trav = (h) => (h.length ? km(last(h).loc, loc) / 1000 : 0);
      const tz = (h) => (h.length && last(h).loc && loc ? loc[2] - last(h).loc[2] : 0);
      const restH = rest(hH), restA = rest(hA);
      r.x = { drift: lgR - lgS, b2bH: restH === 1 ? 1 : 0, b2bA: restA === 1 ? 1 : 0, b2bSum: (restH === 1) + (restA === 1), rest2plus: (restH >= 3) + (restA >= 3),
        g3in4: third(hH) + third(hA), travA: trav(hA), travH: trav(hH), travSum: trav(hA) + trav(hH), tzAbs: Math.abs(tz(hA)) + Math.abs(tz(hH)),
        restH, restA, dogB2B: null };
      // availability at T-30 (official report) vs box.inj (post-game list: leak, comparison only)
      const tip = Date.parse(g.date); const av = { rep: 0, outPts: 0, outPtsNew: 0, outMin: 0, boxOutPts: 0 };
      const injOut = new Set((g.inj || []).filter((x) => /out/i.test(x.s)).map((x) => String(x.id)));
      for (const t of [H, A]) {
        const e = reportAt(tip - 30 * 60e3, g.date, t); if (e) av.rep++;
        const P = PLH.get(t); if (!P) continue;
        for (const [pid, o] of P.pl) { const avg = o.min / o.gp; if (o.gp < 5 || avg < 15 || P.n - 1 - o.last > 10) continue;
          const ppg = o.pts / o.gp;
          if (e && FLAG(e.get(pid))) { av.outPts += ppg; av.outMin += avg; if (o.last === P.n - 1) av.outPtsNew += ppg; }
          if (injOut.has(pid)) av.boxOutPts += ppg; }
      }
      Object.assign(r.x, { availRep: av.rep, outPts: av.outPts, outPtsNew: av.outPtsNew, outMin: av.outMin, boxOutPts: av.boxOutPts });
      rows.push(r);
    }
  }
  // update after the game
  const pH = possOf(g, H), pA = possOf(g, A), poss = (pH + pA) / 2 || 100;
  for (const [t, pf, pa] of [[H, g.hs, g.as], [A, g.as, g.hs]]) (TH.get(t) || TH.set(t, []).get(t)).push({ dn: d0, day, season: g.season, pf, pa, tot: pf + pa, poss, loc });
  lgGames.push({ dn: d0, season: g.season, tot: g.hs + g.as, poss });
  if (g.season === CUR) for (const t of [H, A]) { const P = PLH.get(t) || PLH.set(t, { n: 0, pl: new Map() }).get(t);
    for (const p of g.players) if (String(p.t) === t && p.min > 0) { const o = P.pl.get(String(p.id)) || P.pl.set(String(p.id), { gp: 0, min: 0, pts: 0, last: -1 }).get(String(p.id)); o.gp++; o.min += p.min; o.pts += p.pts || 0; o.last = P.n; }
    P.n++; }
}

// ---------- closing lines (grading only) + frozen site projection ----------
const ODDS = rd(`${SNAP}/odds.json`).closing, PT = rd(`${SNAP}/pretip-site.json`).games;
const PTm = Array.isArray(PT) ? Object.fromEntries(PT.map((x) => [String(x.id), x])) : PT;
for (const r of rows) { const c = ODDS[r.id]; if (c && Number.isFinite(c.total)) r.line = { total: c.total, over: decOdds(c.overOdds), under: decOdds(c.underOdds), spreadHome: c.spreadHome, sh: decOdds(c.spreadOddsHome), sa: decOdds(c.spreadOddsAway) };
  const p = PTm[r.id]; if (p && Date.parse(p.frozen) < Date.parse(r.date)) r.site = { tot: p.hs + p.as, margin: p.hs - p.as }; }
const OLD = rows.filter((r) => r.day < SPLIT), NEW = rows.filter((r) => r.day >= SPLIT);

// ---------- (A+B+C) totals point model: base window x adjustment set ----------
const ADJ = { none: [], icpt: ["1"], drift: ["1", "drift"], sched: ["1", "b2bSum", "rest2plus", "g3in4"], schedTravel: ["1", "b2bSum", "rest2plus", "g3in4", "travSum", "tzAbs"],
  driftSched: ["1", "drift", "b2bSum", "rest2plus", "g3in4"], driftSchedTravel: ["1", "drift", "b2bSum", "rest2plus", "g3in4", "travSum", "tzAbs"],
  availT30: ["1", "outPts"], availT30new: ["1", "outPtsNew"], driftAvailT30: ["1", "drift", "outPts"], allT30: ["1", "drift", "b2bSum", "rest2plus", "g3in4", "travSum", "tzAbs", "outPts"],
  leak_boxInj: ["1", "boxOutPts"] }; // leak_boxInj is NOT eligible for selection (post-game info) — shown for contrast only
const BASES = Object.keys(rows[0].base);
const feat = (r, k) => (k === "1" ? 1 : r.x[k]);
const fitAdj = (tr, b, ks) => { if (!ks.length) return null; const X = tr.map((r) => ks.map((k) => feat(r, k))), y = tr.map((r) => r.y - r.base[b]); return fitOLS(X, y); };
const predAdj = (r, b, ks, beta) => r.base[b] + (beta ? ks.reduce((s, k, j) => s + beta[j] * feat(r, k), 0) : 0);
const maeOf = (rs, f) => mean(rs.map((r) => Math.abs(r.y - f(r))));
// declared criterion: older-only 5-block time-ordered CV MAE (fit on 4 blocks, score held-out block). Lower is better.
const oldDays = [...new Set(OLD.map((r) => r.day))].sort(); const blk = (r) => Math.min(4, Math.floor(oldDays.indexOf(r.day) * 5 / oldDays.length));
const variants = [];
for (const b of BASES) for (const [an, ks] of Object.entries(ADJ)) {
  let err = 0, n = 0; for (let f = 0; f < 5; f++) { const tr = OLD.filter((r) => blk(r) !== f), te = OLD.filter((r) => blk(r) === f); const beta = fitAdj(tr, b, ks); for (const r of te) { err += Math.abs(r.y - predAdj(r, b, ks, beta)); n++; } }
  const beta = fitAdj(OLD, b, ks);
  variants.push({ name: `${b}|${an}`, b, an, ks, beta, eligible: an !== "leak_boxInj", oldCV: err / n, newMAE: maeOf(NEW, (r) => predAdj(r, b, ks, beta)), newBias: mean(NEW.map((r) => r.y - predAdj(r, b, ks, beta))) });
}
const elig = variants.filter((v) => v.eligible).sort((a, b) => a.oldCV - b.oldCV);
const P = (v) => (r) => predAdj(r, v.b, v.ks, v.beta);
const findV = (nm) => variants.find((v) => v.name === nm);
const maeDiffBoot = (rs, fa, fb, seed) => { const z = rs.map((r) => ({ day: r.day, d: Math.abs(r.y - fa(r)) - Math.abs(r.y - fb(r)) })); return { diff: r3(mean(z.map((q) => q.d))), ...bootByDay(z, (s) => mean(s.map((q) => q.d)), seed) }; };
const vOut = (v) => ({ variant: v.name, oldCV_MAE: r3(v.oldCV), newMAE: r3(v.newMAE), newBias_yMinusP: r3(v.newBias), beta: v.beta ? Object.fromEntries(v.ks.map((k, j) => [k, r3(v.beta[j])])) : null });
const best = elig[0], bs09 = findV("raw:ew0.2|none"), seasonRaw = findV("raw:season|none");
const totalsModel = {
  criterion: "older-only 5-block time-ordered CV MAE of game total (lower better); newer = confirmation only",
  split: SPLIT, nOld: OLD.length, nNew: NEW.length, nVariants: variants.length, nEligible: elig.length,
  best: vOut(best), runnersUp: elig.slice(1, 6).map(vOut),
  rankOfBS09_ew02_none: elig.findIndex((v) => v.name === bs09.name) + 1, bs09_ew02_none: vOut(bs09), season_raw_none: vOut(seasonRaw),
  newerBestMAE_hindsight: vOut([...elig].sort((a, b) => a.newMAE - b.newMAE)[0]),
  boot_newMAE_best_minus_ew02: maeDiffBoot(NEW, P(best), P(bs09), SEED + 1),
  boot_newMAE_best_minus_seasonRaw: maeDiffBoot(NEW, P(best), P(seasonRaw), SEED + 2),
  boot_newMAE_ew02_minus_seasonRaw: maeDiffBoot(NEW, P(bs09), P(seasonRaw), SEED + 3),
  byAdj_onEw02: Object.fromEntries(Object.keys(ADJ).map((a) => [a, vOut(findV("raw:ew0.2|" + a))])),
  byAdj_onSeasonRaw: Object.fromEntries(Object.keys(ADJ).map((a) => [a, vOut(findV("raw:season|" + a))])),
  pace_vs_raw_noneAdj: Object.fromEntries(["season", "L15", "ew0.2"].map((w) => [w, { raw: vOut(findV(`raw:${w}|none`)), pace: vOut(findV(`pace:${w}|none`)) }])),
};
// availability coverage and the T-30 vs box.inj contrast on the same base
const avCov = { gamesBothTeamsReportT30: rows.filter((r) => r.x.availRep === 2).length, gamesOneTeam: rows.filter((r) => r.x.availRep === 1).length, games: rows.length,
  meanOutPtsT30: r3(mean(rows.map((r) => r.x.outPts))), meanBoxOutPts: r3(mean(rows.map((r) => r.x.boxOutPts))) };
const avTest = {};
for (const b of ["raw:season", "raw:ew0.2", best.b]) { const base = findV(`${b}|icpt`); avTest[b] = { icpt: vOut(base), availT30: vOut(findV(`${b}|availT30`)), availT30new: vOut(findV(`${b}|availT30new`)), leak_boxInj: vOut(findV(`${b}|leak_boxInj`)),
  boot_newMAE_availT30_minus_icpt: maeDiffBoot(NEW, P(findV(`${b}|availT30`)), P(base), SEED + 4), boot_newMAE_boxInj_minus_icpt: maeDiffBoot(NEW, P(findV(`${b}|leak_boxInj`)), P(base), SEED + 5) }; }
// raw schedule effects on totals residual (descriptive, all season, vs season-raw prediction)
const resid = (rs) => rs.map((r) => r.y - r.base["raw:season"]);
const grp = (f) => { const a = rows.filter(f); return { n: a.length, meanResid: r3(mean(resid(a))) }; };
const schedDescr = { allGames: grp(() => true), b2bSum0: grp((r) => r.x.b2bSum === 0), b2bSum1: grp((r) => r.x.b2bSum === 1), b2bSum2: grp((r) => r.x.b2bSum === 2),
  rest2plusBoth: grp((r) => r.x.rest2plus === 2), awayTravel1500kmPlus: grp((r) => r.x.travA >= 1.5), tzAbs2plus: grp((r) => r.x.tzAbs >= 2), g3in4any: grp((r) => r.x.g3in4 >= 1) };

// ---------- totals betting rules (lines only for grading/filtering) ----------
const lined = rows.filter((r) => r.line && r.y !== r.line.total);
const LO = lined.filter((r) => r.day < SPLIT), LN = lined.filter((r) => r.day >= SPLIT);
const ouPick = (r, pred) => { const over = pred > r.line.total; return { day: r.day, over, gap: Math.abs(pred - r.line.total), hit: over ? r.y > r.line.total : r.y < r.line.total, dec: over ? r.line.over : r.line.under }; };
const MODELS = { site_frozen: (r) => (r.site ? r.site.tot : null), bs09_ew02: P(bs09), season_raw: P(seasonRaw), best_cv: P(best), best_noAdj_base: P(findV(`${best.b}|none`)) };
const GAPS = [0, 2, 4, 6, 8], SIDES = ["both", "under", "over"];
const ruleRows = (set, m, gap, side) => set.map((r) => { const p = MODELS[m](r); return p == null ? null : ouPick(r, p); }).filter((x) => x && x.gap >= gap && (side === "both" || (side === "over") === x.over));
const ruleGrid = []; for (const m of Object.keys(MODELS)) for (const gp of GAPS) for (const sd of SIDES) { const o = ruleRows(LO, m, gp, sd); const h = o.filter((x) => x.hit).length; ruleGrid.push({ m, gp, sd, oldN: o.length, lb: o.length >= 20 ? wilson(h, o.length)[0] : -1 }); }
ruleGrid.sort((a, b) => b.lb - a.lb || b.oldN - a.oldN);
const rOut = (g, s) => ({ rule: `${g.m} gap>=${g.gp} ${g.sd}`, olderWilsonLB: g.lb, older: rec(ruleRows(LO, g.m, g.gp, g.sd), s), newer: rec(ruleRows(LN, g.m, g.gp, g.sd), s + 1) });
// selection null for totals rules: O/U outcomes replaced by seeded fair coins, whole older-only selection rerun
const nullLB = []; { const R = rng(SEED + 7); for (let it = 0; it < 200; it++) { const flip = new Map(LO.map((r) => [r.id, R() < 0.5]));
  let bestLB = -1; for (const m of Object.keys(MODELS)) for (const gp of GAPS) for (const sd of SIDES) { const o = ruleRows(LO, m, gp, sd).map((x, i) => x); // recompute hits with coin
    const rs = LO.map((r) => { const p = MODELS[m](r); if (p == null) return null; const x = ouPick(r, p); x.hit = flip.get(r.id) === x.over; return x; }).filter((x) => x && x.gap >= gp && (sd === "both" || (sd === "over") === x.over));
    if (rs.length >= 20) bestLB = Math.max(bestLB, wilson(rs.filter((x) => x.hit).length, rs.length)[0]); } nullLB.push(bestLB); } }
nullLB.sort((a, b) => a - b);
const totalsRules = { criterion: "max Wilson 95% LB of OLDER hit rate, n>=20; grid = 5 models x gap{0,2,4,6,8} x side{both,under,over}", nLined: lined.length, nOld: LO.length, nNew: LN.length,
  best: rOut(ruleGrid[0], SEED + 10), runnersUp: ruleGrid.slice(1, 5).map((g, i) => rOut(g, SEED + 20 + 2 * i)),
  selectionNull: { perms: 200, bestOlderLB_median: r3(nullLB[100]), bestOlderLB_p95: r3(nullLB[190]), realLBexceedsNullShare: r3(nullLB.filter((x) => x >= ruleGrid[0].lb).length / 200) },
  plain: Object.fromEntries(Object.keys(MODELS).map((m) => [m, { older: rec(ruleRows(LO, m, 0, "both"), SEED + 30), newer: rec(ruleRows(LN, m, 0, "both"), SEED + 31), newerUnderOnly: rec(ruleRows(LN, m, 0, "under"), SEED + 32), newerOverOnly: rec(ruleRows(LN, m, 0, "over"), SEED + 33) }])),
  alwaysUnder: { older: rec(LO.map((r) => ({ day: r.day, hit: r.y < r.line.total, dec: r.line.under })), SEED + 40), newer: rec(LN.map((r) => ({ day: r.day, hit: r.y < r.line.total, dec: r.line.under })), SEED + 41) },
  siteFrozen_MAE_vs_best: (() => { const s = lined.filter((r) => r.site); return { n: s.length, siteMAE: r3(maeOf(s, (r) => r.site.tot)), bestMAE: r3(maeOf(s, P(best))), lineMAE: r3(maeOf(s, (r) => r.line.total)), siteBias_yMinusP: r3(mean(s.map((r) => r.y - r.site.tot))) }; })() };

// ---------- (D) spreads: dog-side only, with rest/travel structure (site frozen margin vs closing spread) ----------
const sp = rows.filter((r) => r.site && r.line && Number.isFinite(r.line.spreadHome) && r.line.spreadHome !== 0 && r.margin + r.line.spreadHome !== 0).map((r) => {
  const bookM = -r.line.spreadHome, pickHome = r.site.margin > bookM, homeDog = r.line.spreadHome > 0, cov = r.margin + r.line.spreadHome > 0;
  const dogIsHome = homeDog; return { id: r.id, day: r.day, pickHome, dog: pickHome === homeDog, gap: Math.abs(r.site.margin - bookM), hit: pickHome ? cov : !cov, dec: pickHome ? r.line.sh : r.line.sa,
    dogCovers: dogIsHome ? cov : !cov, dogDec: dogIsHome ? r.line.sh : r.line.sa, absLine: Math.abs(r.line.spreadHome),
    dogB2B: dogIsHome ? r.x.b2bH : r.x.b2bA, favB2B: dogIsHome ? r.x.b2bA : r.x.b2bH, dogTrav: dogIsHome ? r.x.travH : r.x.travA, favTrav: dogIsHome ? r.x.travA : r.x.travH, dogHome: dogIsHome }; });
const SO = sp.filter((r) => r.day < SPLIT), SN = sp.filter((r) => r.day >= SPLIT);
const SP_SIDES = ["current", "dogOnly"], SP_GAPS = [0, 1, 2, 3, 4], SP_SCHED = ["any", "dogNotB2B", "favB2Bor_dogRested", "dogHome", "favTravel1000"];
const schedOk = (x, s) => s === "any" || (s === "dogNotB2B" ? !x.dogB2B : s === "favB2Bor_dogRested" ? x.favB2B || !x.dogB2B : s === "dogHome" ? x.dogHome : x.favTrav >= 1);
const spRows = (set, side, gap, sch) => set.filter((x) => x.gap >= gap && (side === "current" || x.dog) && schedOk(x, sch)).map((x) => ({ day: x.day, hit: x.hit, dec: x.dec }));
const spGrid = []; for (const s of SP_SIDES) for (const gp of SP_GAPS) for (const sc of SP_SCHED) { const o = spRows(SO, s, gp, sc); const h = o.filter((x) => x.hit).length; spGrid.push({ s, gp, sc, n: o.length, lb: o.length >= 20 ? wilson(h, o.length)[0] : -1 }); }
spGrid.sort((a, b) => b.lb - a.lb || b.n - a.n);
const sOut = (g, s) => ({ rule: `${g.s} gap>=${g.gp} sched:${g.sc}`, olderWilsonLB: g.lb, older: rec(spRows(SO, g.s, g.gp, g.sc), s), newer: rec(spRows(SN, g.s, g.gp, g.sc), s + 1) });
const dogRows = (set, f) => set.filter(f).map((x) => ({ day: x.day, hit: x.dogCovers, dec: x.dogDec }));
const spreads = { criterion: "max Wilson 95% LB of OLDER cover rate, n>=20; grid = side{current,dogOnly} x gap{0..4} x schedule filter (5)", n: sp.length, nOld: SO.length, nNew: SN.length,
  best: sOut(spGrid[0], SEED + 50), runnersUp: spGrid.slice(1, 5).map((g, i) => sOut(g, SEED + 60 + 2 * i)),
  current_all: { older: rec(spRows(SO, "current", 0, "any"), SEED + 70), newer: rec(spRows(SN, "current", 0, "any"), SEED + 71) },
  dogOnly_all: { older: rec(spRows(SO, "dogOnly", 0, "any"), SEED + 72), newer: rec(spRows(SN, "dogOnly", 0, "any"), SEED + 73) },
  // does the MODEL add anything to "always take the dog"? dog cover rate when model picks the dog vs when it picks the favourite
  dogCover_modelPicksDog: { older: rec(dogRows(SO, (x) => x.dog), SEED + 74), newer: rec(dogRows(SN, (x) => x.dog), SEED + 75) },
  dogCover_modelPicksFav: { older: rec(dogRows(SO, (x) => !x.dog), SEED + 76), newer: rec(dogRows(SN, (x) => !x.dog), SEED + 77) },
  alwaysDog: { older: rec(dogRows(SO, () => true), SEED + 78), newer: rec(dogRows(SN, () => true), SEED + 79) },
  dogCover_dogB2B: rec(dogRows(sp, (x) => x.dogB2B), SEED + 80), dogCover_dogNotB2B: rec(dogRows(sp, (x) => !x.dogB2B), SEED + 81),
  dogCover_favB2B: rec(dogRows(sp, (x) => x.favB2B), SEED + 82), dogCover_favTravel1000: rec(dogRows(sp, (x) => x.favTrav >= 1), SEED + 83) };

const out = { generated: new Date().toISOString(), seed: SEED, bootstrap: { B, cluster: "ET game day" },
  inputs: { odds: `${SNAP}/odds.json`, pretip: `${SNAP}/pretip-site.json`, irIndex: `${IR}/index.json`, boxes: "data/games" },
  sha256_16: { odds: sha(`${SNAP}/odds.json`), pretip: sha(`${SNAP}/pretip-site.json`), irIndex: sha(`${IR}/index.json`) },
  sample: { rows: rows.length, first: rows[0].day, last: rows.at(-1).day, minTeamGamesThisSeason: 3, split: SPLIT, nOld: OLD.length, nNew: NEW.length },
  A_B_totalsModel: totalsModel, C_availability: { coverage: avCov, tests: avTest }, scheduleResidDescriptive: schedDescr, totalsRules, D_spreads: spreads };
fs.writeFileSync(`${ROOT}/data/bs2r2-nba-09-totals.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ sample: out.sample, best: totalsModel.best, runnersUp: totalsModel.runnersUp.slice(0, 3), bs09: totalsModel.bs09_ew02_none, rank: totalsModel.rankOfBS09_ew02_none, boots: [totalsModel.boot_newMAE_best_minus_ew02, totalsModel.boot_newMAE_best_minus_seasonRaw, totalsModel.boot_newMAE_ew02_minus_seasonRaw], avCov }, null, 1));
