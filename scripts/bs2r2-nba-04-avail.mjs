// bs2r2-nba-04-avail.mjs — round-2 availability & data-hygiene audit (reviewer 04).
// 1) parser audit: research parser (irparse, G:/claude-work/oddssmash/ir/parsed) vs the build parser (scripts/nba_injuries.py,
//    re-run on the same 855 PDFs into G:/claude-work/oddssmash/bs2r2-nba-04/parsed by bs2r2 scratch reparse.py).
// 2) BS-06 catch rates re-scored: both parsers x both absence definitions (BS-06 "surprise" uses post-game box.inj; "newAbs" does not).
// 3) BS-10 ML skip (opponent > N rotation players out) re-scored with pre-tip knowledge only: the absence test (which also feeds
//    avD -> pEns -> calP, i.e. the pick pool) is switched from the final box (oracle) to the official report at T-x.
//    Doctor Strange: variants enumerated, chosen on OLDER days (< 2026-12-08) by Wilson 95% LB with >= half the older volume,
//    confirmed on fresh days; date-clustered bootstrap (seed 20261214) for kept-minus-base hit rate.
// Sportsbook data: none used (the ML pick and its grade come from the mainline log). Writes data/bs2r2-nba-04-avail.json.
// Run: node scripts/bs2r2-nba-04-avail.mjs
import fs from "node:fs";
import path from "node:path";
import { slotName } from "./bs2-nba-06-fetch.mjs";
import { ROOT, RULESF, rd, r3, loadGames, replay, candidatesFor, calP, FILTERS } from "./t70-nba-lib.mjs";

const IR = "G:/claude-work/oddssmash/ir", SCR = "G:/claude-work/oddssmash/bs2r2-nba-04";
const FRESH = "2026-12-08", SEED = 20261214, B = 2000;
const J = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const etOff = (ms) => (ms < Date.parse("2026-11-01T06:00Z") ? -4 : -5);
const etDay = (ms) => new Date(ms + etOff(ms) * 3600e3).toISOString().slice(0, 10);
const morningMs = (tip) => Date.parse(etDay(tip) + "T11:00Z") - etOff(tip) * 3600e3;
const mmddyyyy = (day) => `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`;
const TEAMS = J(path.join(ROOT, "data", "teams.json")), TNAMES = new Set(TEAMS.map((t) => t.name));
const teamByName = (nm) => { const t = TEAMS.find((t) => nm === t.name) || TEAMS.find((t) => nm.endsWith(t.short)) || TEAMS.find((t) => nm.replace("LA ", "Los Angeles ") === t.name); return t ? t.id : null; };
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const flipName = (s) => { const i = s.indexOf(","); return i < 0 ? s : s.slice(i + 1).trim() + " " + s.slice(0, i).trim(); };
const out = { made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-04-avail.mjs", seed: SEED, freshFrom: FRESH };

// ---------- 0. static audit: which availability each round-1 result used (from reading the scripts)
out.P0_staticAudit = {
  boxInj_postGameEspnList: { "bs2-nba-01-ml.mjs:57": "uncH/uncA 'certain' filter (not selected: publishRule none@0.65)", "bs2-nba-06-analyze.mjs:116": "'surprise' denominator = not Out in box.inj (the 64%/16% headline)", "model.mjs:1007 knownFromBox": "build back-test 'out' = not in box OR DNP with injury reason / box.inj Out (feeds the fitted model)" },
  boxDnp_oracle: { "bs2-nba-10-grid/reverse": "isAbs = !played -> avD (calP, pool) and oppOutN (ML skip)", "bs2-nba-01-ml.mjs:47,134": "avD from !played", "bs2-nba-03-pts-ml.mjs:25": "teammate-out usage from !played", "bs2-nba-05-sim/bias": "teammate-out minutes boost from played set", "bs2-nba-08-priced.mjs:36": "play set" },
  clean: { "bs2-nba-06 E1/E2": "official report at freeze/T-x (but irparse rows lost, see P1)", "bs2-nba-02/07/09": "no availability input beyond skipping DNP players (grading/void)" },
  ciWiring: "scripts/nba_injuries.py is called by no workflow or script (grep): CI never refreshes the official report; model.mjs only reads fields it would write. next-run.mjs: 20-min match-day cadence, 10-min within 45 min of a tip, wait cut so a run ends ~30 min before the next tip." };

// ---------- boxes + name index (names from box players; ids only, no status)
const BOX = new Map(), nameIdx = {};
for (const f of fs.readdirSync(path.join(ROOT, "data", "games"))) { if (!f.endsWith(".json")) continue; const b = J(path.join(ROOT, "data", "games", f));
  if (b.season !== 2027 || b.stype === 1) continue; if (b.completed) BOX.set(String(b.id), b); for (const p of b.players || []) (nameIdx[p.t] ||= {})[norm(p.n)] = p.id; }
const boxesByTeam = {}; for (const b of BOX.values()) for (const t of [b.home, b.away]) (boxesByTeam[t] ||= []).push(b);
for (const t in boxesByTeam) boxesByTeam[t].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

// ---------- 1. parser audit
const INDEX = J(`${IR}/index.json`);
const PARSERS = { irparse: `${IR}/parsed`, build: `${SCR}/parsed` };
const pa = {};
for (const [k, dir] of Object.entries(PARSERS)) { const a = { files: 0, errors: 0, rows: 0, badTeam: 0, badTeamSample: {}, timeNoAmPm: 0, ambiguousHourRows: 0, statusOut: 0 };
  for (const f of fs.readdirSync(dir)) { const r = J(`${dir}/${f}`); a.files++; if (!Array.isArray(r)) { a.errors++; continue; }
    for (const x of r) { a.rows++; if (x.status === "Out") a.statusOut++; const tm = x.team || "";
      if (!TNAMES.has(tm) && !TNAMES.has(tm.replace("LA ", "Los Angeles "))) { a.badTeam++; a.badTeamSample[tm] = (a.badTeamSample[tm] || 0) + 1; }
      if (!/AM|PM/i.test(x.time || "")) a.timeNoAmPm++; const h = +(String(x.time || "").slice(0, 2)); if (h >= 1 && h <= 11 && !/AM|PM/i.test(x.time || "")) a.ambiguousHourRows++; } }
  a.badTeamShare = r3(a.badTeam / a.rows); a.badTeamSample = Object.fromEntries(Object.entries(a.badTeamSample).sort((x, y) => y[1] - x[1]).slice(0, 8)); pa[k] = a; }
out.P1_parserAudit = { ...pa, note: "badTeam = team cell not a team name (irparse: wrapped reason text / digits spill into the team column and the bad value carries to the team's following rows). time = game time column as printed ('07:00 (ET)'): no AM/PM in either parser; the build keys games by date only (model.mjs official()), so the lost AM/PM does not change build output." };

// ---------- report loaders
const caches = { irparse: new Map(), build: new Map() }; const lost = { irparse: 0, build: 0 };
function loadReport(parser, name) { const C = caches[parser]; if (C.has(name)) return C.get(name); let rows = null; try { rows = J(`${PARSERS[parser]}/${name}.json`); } catch {}
  if (!Array.isArray(rows)) { C.set(name, null); return null; } const m = {};
  for (const r of rows) { if (!r.team || !r.date) continue; const tid = teamByName(r.team); if (!tid) { lost[parser]++; continue; }
    const e = (m[r.date + "|" + tid] ||= new Map()); const id = nameIdx[tid]?.[norm(flipName(r.player))]; if (id) e.set(String(id), r.status); }
  C.set(name, m); return m; }
function statusAt(parser, ms, tip, team) { const ent = INDEX[slotName(ms).name]; if (!ent || !ent.got) return null; const rep = loadReport(parser, ent.got); if (!rep) return null;
  const e = rep[mmddyyyy(etDay(tip)) + "|" + team]; return { submitted: !!e, get: (id) => (e ? e.get(String(id)) || "unlisted" : "notInReport") }; }
const FLAG = (s) => s === "Out" || s === "Doubtful";
const SLOTS = { morning: (t) => morningMs(t), "T-60": (t) => t - 60 * 60e3, "T-30": (t) => t - 30 * 60e3 };

// ---------- 2. catch rates (BS-06 rotation definition), both parsers, both absence definitions
function priorRot(team, date) { const prior = (boxesByTeam[team] || []).filter((b) => Date.parse(b.date) < Date.parse(date)); const pl = {};
  prior.forEach((b, i) => { for (const p of b.players) if (p.t === team && p.min > 0) { const o = (pl[p.id] ||= { id: p.id, gp: 0, min: 0, last: -1 }); o.gp++; o.min += p.min; o.last = i; } });
  for (const o of Object.values(pl)) { o.avg = o.min / o.gp; o.since = prior.length - 1 - o.last; } return Object.values(pl).filter((o) => o.gp >= 5 && o.avg >= 15 && o.since <= 10); }
const absRows = [];
for (const b of BOX.values()) { const tip = Date.parse(b.date), injOut = new Set((b.inj || []).filter((x) => /out/i.test(x.s)).map((x) => String(x.id)));
  for (const team of [b.home, b.away]) { const played = new Set(b.players.filter((p) => p.t === team && p.min > 0).map((p) => String(p.id)));
    for (const o of priorRot(team, b.date)) { if (played.has(String(o.id))) continue; absRows.push({ tip, team, id: String(o.id), newAbs: o.since === 0, surprise: o.since === 0 && !injOut.has(String(o.id)) }); } } }
const catchTab = {};
for (const def of ["newAbs", "surprise"]) for (const parser of ["irparse", "build"]) { const rows = absRows.filter((r) => r[def]); const o = { n: rows.length };
  for (const [sl, f] of Object.entries(SLOTS)) { let w = 0, fl = 0; for (const r of rows) { const s = statusAt(parser, f(r.tip), r.tip, r.team); if (!s) continue; w++; if (FLAG(s.get(r.id))) fl++; } o[sl] = { withReport: w, flagged: fl, flagRate: r3(fl / w) }; }
  catchTab[`${def}_${parser}`] = o; }
out.P2_catchRates = { ...catchTab, note: "surprise = BS-06 definition (newAbs and NOT Out in post-game box.inj) -> denominator chosen with after-tip info. newAbs = played previous team game, rotation, 0 min tonight: no box.inj." };

// ---------- 3. BS-10 ML skip re-scored with pre-tip availability
const R = rd(RULESF), RULES = R.rules, CUT = R.cutDay;
const LOG = rd(path.join(ROOT, "data", "bs2-nba-10-log.json")), LG = new Map(LOG.games.map((g) => [String(g.game), g]));
const EXTRA = rd(path.join(ROOT, "data", "bs2-nba-10-box.json"));
const have = new Set(); const games = [...loadGames(), ...EXTRA.filter((g) => g.completed && [2, 3, 5].includes(g.stype))]
  .filter((g) => (have.has(String(g.id)) ? false : have.add(String(g.id)))).sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
const PORT = { ...RULES.portfolioA, total: { exclude: true } };
const pass = (c) => { const o = PORT[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, { calib: RULES.calib }); return c.calP != null && c.calP >= o.threshold && FILTERS[o.filter](c); };
const AV = { // absence tests: oracle = BS-10 original (final box); others = official report at that slot (build parser)
  oracle_box: null,
  T30_OutDoubtful: ["T-30", (s) => s === "Out" || s === "Doubtful"], T30_Out: ["T-30", (s) => s === "Out"], T30_OutDoubtQuest: ["T-30", (s) => s === "Out" || s === "Doubtful" || s === "Questionable"],
  T60_OutDoubtful: ["T-60", (s) => s === "Out" || s === "Doubtful"], morning_OutDoubtful: ["morning", (s) => s === "Out" || s === "Doubtful"] };
const C = {}; for (const k in AV) C[k] = [];
let noTip = 0;
replay(games, (g, ctx) => { const lg = LG.get(String(g.id)); if (!lg) return; const H = String(g.home), A = String(g.away), tip = Date.parse(g.date);
  const played = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  for (const [k, spec] of Object.entries(AV)) { let isAbs;
    if (!spec) isAbs = (id) => !played.has(String(id));
    else { const [sl, fl] = spec; const sH = statusAt("build", SLOTS[sl](tip), tip, H), sA = statusAt("build", SLOTS[sl](tip), tip, A); if (!sH && k === "T30_OutDoubtful") noTip++;
      isAbs = (id) => { for (const s of [sH, sA]) if (s) { const v = s.get(id); if (v !== "unlisted" && v !== "notInReport") return fl(v); } return false; }; }
    const tf = ctx.team(H, A, lg.date.slice(0, 10), g.season, isAbs);
    for (const c of candidatesFor(lg, ctx, isAbs, RULES.model, g.season)) { if (c.mk !== "ml" || c.y == null || !pass(c)) continue; const home = c.pick === H;
      c.oppOutN = (home ? tf.outA : tf.outH).length; c.ownOutN = (home ? tf.outH : tf.outA).length; C[k].push(c); } } });

const wilson = (h, n) => { if (!n) return [0, 1]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((m - s) / d), r3((m + s) / d)]; };
const rate = (xs) => { const h = xs.filter((c) => c.y).length; return { n: xs.length, hit: h, rate: xs.length ? r3(h / xs.length) : null, ci95: wilson(h, xs.length) }; };
const mul = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function bootDiff(pool, keep) { const days = [...new Set(pool.map((c) => c.day))], by = new Map(days.map((d) => [d, pool.filter((c) => c.day === d)])); const rnd = mul(SEED), ds = [];
  for (let b = 0; b < B; b++) { let n = 0, h = 0, kn = 0, kh = 0; for (let i = 0; i < days.length; i++) { for (const c of by.get(days[Math.floor(rnd() * days.length)])) { n++; h += c.y; if (keep(c)) { kn++; kh += c.y; } } }
    if (n && kn) ds.push(kh / kn - h / n); } ds.sort((a, b) => a - b); return { keptMinusBase_ci95: [r3(ds[Math.floor(0.025 * ds.length)]), r3(ds[Math.floor(0.975 * ds.length)])], reps: ds.length, clusters: days.length }; }
const RULESET = [null, 1, 2, 3, 4]; const res = {}; const cand = [];
for (const k in AV) { const all = C[k], old = all.filter((c) => c.day < FRESH), fresh = all.filter((c) => c.day >= FRESH), minN = Math.ceil(0.5 * old.length);
  res[k] = { poolOlder: rate(old), poolFresh: rate(fresh), rules: {} };
  for (const m of RULESET) { const keep = (c) => m == null || c.oppOutN <= m; const ko = old.filter(keep), kf = fresh.filter(keep);
    const row = { older: rate(ko), fresh: rate(kf), olderBoot: bootDiff(old, keep), freshBoot: bootDiff(fresh, keep), eligible: ko.length >= minN };
    res[k].rules["oppOutMax_" + (m ?? "none")] = row; if (k !== "oracle_box") cand.push({ name: k + "|oppOutMax_" + (m ?? "none"), lb: row.eligible ? row.older.ci95[0] : -1, n: row.older.n, row }); } }
cand.sort((a, b) => b.lb - a.lb || b.n - a.n);
out.P3_bs10_mlSkip = { reportMissingAtT30Games: noTip, criterion: "Wilson 95% LB of kept hit rate on OLDER (< " + FRESH + "), >= half older pool kept; oracle_box shown for reference, not eligible (uses the final box)",
  variants: res, best_and_runnersUp: cand.slice(0, 4).map((c) => ({ name: c.name, olderLB: c.lb, ...c.row })) };

// overlap: how many oracle-counted opponent absences were known (Out/Doubtful) at T-30
let oN = 0, oK = 0; { const o = C.oracle_box, t = new Map(C.T30_OutDoubtful.map((c) => [c.game, c])); for (const c of o) { const x = t.get(c.game); if (!x) continue; oN += c.oppOutN; oK += Math.min(c.oppOutN, x.oppOutN); } }
out.P3_bs10_mlSkip.oppOutCountKnownAtT30 = { oracleCount: oN, t30CountCapped: oK, share: r3(oK / oN) };
out.P3_bs10_mlSkip.poolOverlap = { oracleN: C.oracle_box.length, t30N: C.T30_OutDoubtful.length, both: C.oracle_box.filter((c) => C.T30_OutDoubtful.some((x) => x.game === c.game)).length };
out.lostRowsInLoader = lost;
fs.writeFileSync(path.join(ROOT, "data", "bs2r2-nba-04-avail.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ P1: Object.fromEntries(Object.entries(pa).map(([k, v]) => [k, { rows: v.rows, badTeam: v.badTeam, share: v.badTeamShare, noAmPm: v.timeNoAmPm }])), P2: catchTab, best: out.P3_bs10_mlSkip.best_and_runnersUp.map((x) => [x.name, x.older, x.fresh]), oracle3: res.oracle_box.rules.oppOutMax_3, t30_3: res.T30_OutDoubtful.rules.oppOutMax_3, known: out.P3_bs10_mlSkip.oppOutCountKnownAtT30 }, null, 0));
