// bs2r2-nba-02-leak: red-team of BS-10 (fresh 12/17, ML skip "opponent >3 rotation out" older 23/26).
// BS-10 replays with isAbsent = "did not play in the final box score" (hindsight). This re-runs the SAME final rules and the
// SAME 576-point ML grid with absence knowledge that existed before tip: the official NBA injury report (Out/Doubtful) at T-30
// and at T-0, plus NONE (no absence info). Winner is chosen on OLDER days only (Wilson LB, >= half volume, as BS-10), then
// confirmed on fresh days. Date-clustered bootstrap (seed 20261214) for rates and kept-minus-base differences.
// Also: older-day split into calibration in-sample (< cutDay) vs out-of-sample, and the grid's multiple-testing null.
// Usage: node scripts/bs2r2-nba-02-leak.mjs [freshFrom=2026-12-08]   -> data/bs2r2-nba-02-leak.json
import fs from "node:fs";
import path from "node:path";
import { ROOT, RULESF, rd, r3, loadGames, replay, candidatesFor, calP, FILTERS } from "./t70-nba-lib.mjs";

const FRESH = process.argv[2] || "2026-12-08";
const R = rd(RULESF), RULES = R.rules, CUT = R.cutDay;
const LOG = rd(path.join(ROOT, "data", "bs2-nba-10-log.json")), LG = new Map(LOG.games.map((g) => [String(g.game), g]));
const EXTRA = rd(path.join(ROOT, "data", "bs2-nba-10-box.json"));
const have = new Set(); const games = [...loadGames(), ...EXTRA.filter((g) => g.completed && [2, 3, 5].includes(g.stype))]
  .filter((g) => (have.has(String(g.id)) ? false : have.add(String(g.id)))).sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));

// ---------- official injury report lookup (parsed by bs2-nba-06-fetch; read-only)
const IR = "G:/claude-work/oddssmash/ir";
const INDEX = rd(`${IR}/index.json`);
const TEAMS = rd(path.join(ROOT, "data", "teams.json"));
const teamByName = (nm) => { const t = TEAMS.find((t) => nm === t.name) || TEAMS.find((t) => nm.endsWith(t.short)) || TEAMS.find((t) => nm.replace("LA ", "Los Angeles ") === t.name); return t ? String(t.id) : null; };
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const flipName = (s) => { const i = s.indexOf(","); return i < 0 ? s : s.slice(i + 1).trim() + " " + s.slice(0, i).trim(); };
const nameIdx = {}; for (const g of games) for (const p of [...(g.players || []), ...(g.inj || [])]) if (p && p.n && p.t != null) (nameIdx[String(p.t)] ||= {})[norm(p.n)] ??= String(p.id); // names->ids only
const etOff = (ms) => (ms < Date.parse("2026-11-01T06:00Z") ? -4 : -5);
const etDay = (ms) => new Date(ms + etOff(ms) * 3600e3).toISOString().slice(0, 10);
function slotName(ms) { const q = 15 * 60e3; ms = Math.floor(ms / q) * q; const d = new Date(ms + etOff(ms) * 3600e3);
  const day = d.toISOString().slice(0, 10); let h = d.getUTCHours(); const m = d.getUTCMinutes(); const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12;
  return `Injury-Report_${day}_${String(h).padStart(2, "0")}_${String(m).padStart(2, "0")}${ap}`; }
const repCache = new Map();
function report(name) { if (repCache.has(name)) return repCache.get(name); let rows = null; try { rows = rd(`${IR}/parsed/${name}.json`); } catch {}
  const m = {}; if (Array.isArray(rows)) for (const r of rows) { if (!r.team || !r.date) continue; const tid = teamByName(r.team); if (!tid) continue;
    const id = nameIdx[tid]?.[norm(flipName(r.player))]; if (id) (m[r.date + "|" + tid] ||= new Map()).set(id, r.status); }
  repCache.set(name, Array.isArray(rows) ? m : null); return repCache.get(name); }
const cover = { T30: { games: 0, withReport: 0 }, T0: { games: 0, withReport: 0 } };
function flaggedAt(g, minsBefore, tag) { const tip = Date.parse(g.date), ms = tip - minsBefore * 60e3; cover[tag].games++;
  let ent = null; for (let k = 0; k <= 8 && !ent; k++) { const e = INDEX[slotName(ms - k * 15 * 60e3)]; if (e && e.got) ent = e; }
  const rep = ent ? report(ent.got) : null; if (!rep) return new Set(); cover[tag].withReport++;
  const d = etDay(tip), key = `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`, out = new Set();
  for (const t of [String(g.home), String(g.away)]) for (const [id, s] of rep[key + "|" + t] || []) if (s === "Out" || s === "Doubtful") out.add(id);
  return out; }

// ---------- final rules exactly as BS-10 / t70-nba-publish
const PORT = { ...RULES.portfolioA, total: { exclude: true } };
const guards = (c) => c.mk === "total" ? false : c.mk === "spread" ? Math.abs(c.gap) >= 3 : c.mk === "prop" ? FILTERS.gap30(c) && FILTERS.notCold(c) : true;
const pass = (c, port = PORT) => { const o = port[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, { calib: RULES.calib }); return c.calP != null && c.calP >= o.threshold && FILTERS[o.filter](c) && guards(c); };
const PORT_SPR = { ...PORT, spread: { threshold: 0, filter: "none" } };

const INFO = { hindsight: null, reportT30: 30, reportT0: 0, none: -1 };
const POOLS = {};
for (const [tag, mb] of Object.entries(INFO)) {
  const C = [], S = [];
  replay(games, (g, ctx) => {
    const lg = LG.get(String(g.id)); if (!lg) return;
    const played = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id))), H = String(g.home);
    let isAbs; if (mb === null) isAbs = (id) => !played.has(id); else if (mb < 0) isAbs = () => false;
    else { const fl = flaggedAt(g, mb, mb === 30 ? "T30" : "T0"); isAbs = (id) => fl.has(String(id)); }
    const tf = ctx.team(H, String(g.away), lg.date.slice(0, 10), g.season, isAbs), mH = [1, tf.mNet, tf.eloD, tf.avD].reduce((s, x, j) => s + x * RULES.model.marB[j], 0);
    for (const c of candidatesFor(lg, ctx, isAbs, RULES.model, g.season)) {
      if (c.y == null) continue;
      if (c.mk === "ml" || c.mk === "spread") { const home = c.pick === H; c.oppOutN = (home ? tf.outA : tf.outH).length; c.ownOutN = (home ? tf.outH : tf.outA).length; c.expPickMargin = home ? mH : -mH; }
      if (c.mk === "spread" && pass({ ...c }, PORT_SPR)) S.push({ day: c.day, y: c.y, lay: c.lay, gap: c.gap });
      if (c.mk === "ml") { c.calP = calP(c, { calib: RULES.calib }); c.passBase = pass({ ...c }); C.push(c); }
      else if (pass(c)) C.push(c);
    }
  });
  POOLS[tag] = { C, S };
}

// ---------- stats
let seed = 20261214; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const wilson = (h, n) => { if (!n) return [0, 1]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((m - s) / d), r3((m + s) / d)]; };
const byDay = (xs) => { const m = new Map(); for (const x of xs) (m.get(x.day) || m.set(x.day, []).get(x.day)).push(x); return [...m.values()]; };
function bootRate(xs, B = 4000) { seed = 20261214; const D = byDay(xs); if (!D.length) return null; const v = [];
  for (let b = 0; b < B; b++) { let h = 0, n = 0; for (let i = 0; i < D.length; i++) { const d = D[Math.floor(rnd() * D.length)]; n += d.length; h += d.filter((x) => x.y).length; } v.push(n ? h / n : 0); }
  v.sort((a, b) => a - b); return [r3(v[Math.floor(B * 0.025)]), r3(v[Math.floor(B * 0.975)])]; }
const rate = (xs) => { const h = xs.filter((c) => c.y).length; return { n: xs.length, hit: h, rate: xs.length ? r3(h / xs.length) : null, wilson95: wilson(h, xs.length), dayBoot95: bootRate(xs), days: byDay(xs).length }; };
function bootDiff(pool, keep, B = 4000) { seed = 20261214; const D = byDay(pool); const v = [];
  for (let b = 0; b < B; b++) { let hk = 0, nk = 0, ha = 0, na = 0; for (let i = 0; i < D.length; i++) { const d = D[Math.floor(rnd() * D.length)];
      for (const x of d) { na++; ha += x.y; if (keep(x)) { nk++; hk += x.y; } } } v.push(nk && na ? hk / nk - ha / na : 0); }
  v.sort((a, b) => a - b); const k = pool.filter(keep); const pt = k.length && pool.length ? k.filter((x) => x.y).length / k.length - pool.filter((x) => x.y).length / pool.length : null;
  return { diff: r3(pt), dayBoot95: [r3(v[Math.floor(B * 0.025)]), r3(v[Math.floor(B * 0.975)])] }; }

const ML_GRID = [];
for (const thr of [0.55, 0.575, 0.6, 0.625, 0.65, 0.675, 0.7, 0.725, 0.75]) for (const ownAbsMax of [null, 2, 0, -2]) for (const oppOutMax of [null, 1, 2, 3]) for (const expMax of [null, 8, 10, 12])
  ML_GRID.push({ thr, ownAbsMax, oppOutMax, expMax });
const mlKeep = (v) => (c) => c.calP >= v.thr && (v.ownAbsMax == null || c.ownAbs <= v.ownAbsMax) && (v.oppOutMax == null || c.oppOutN <= v.oppOutMax) && (v.expMax == null || (c.expPickMargin ?? -99) <= v.expMax);

const res = { made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-02-leak.mjs " + FRESH, freshFrom: FRESH, calibCutDay: CUT,
  leakFinding: "BS-10 (reverse+grid) does not read box.inj, but sets isAbsent = 'not in final box score' (who actually played). That feeds avD (pEns, ownAbs, calP) and the oppOut count, so every BS-10 number uses post-tip knowledge. Rows below swap in pre-tip knowledge.",
  reportCoverage: cover, byInfo: {} };
for (const [tag, { C, S }] of Object.entries(POOLS)) {
  const pub = C.filter((c) => c.mk !== "ml" || c.passBase);
  const ml = C.filter((c) => c.mk === "ml");
  const seg = (xs) => ({ older: rate(xs.filter((c) => c.day < FRESH)), olderInSample: rate(xs.filter((c) => c.day < CUT)), olderOOS: rate(xs.filter((c) => c.day >= CUT && c.day < FRESH)), fresh: rate(xs.filter((c) => c.day >= FRESH)) });
  const o = { publishedAll: seg(pub), mlBase: seg(ml.filter((c) => c.passBase)), mlOppOutLe3: seg(ml.filter((c) => c.passBase && c.oppOutN <= 3)),
    mlOppOutLe3_diffVsBase_older: bootDiff(ml.filter((c) => c.passBase && c.day < FRESH), (c) => c.oppOutN <= 3),
    mlOppOutLe3_diffVsBase_fresh: bootDiff(ml.filter((c) => c.passBase && c.day >= FRESH), (c) => c.oppOutN <= 3),
    mlOppOutDist_olderBase: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((k) => [k, ml.filter((c) => c.passBase && c.day < FRESH && Math.min(6, c.oppOutN) === k).length])),
    spreadsGap3: { all: seg(S), dogOnly: seg(S.filter((s) => !s.lay)), layOnly: seg(S.filter((s) => s.lay)) } };
  // Doctor Strange re-selection on older, as BS-10 (Wilson LB, >= half older ML volume among calP>=0.55 base)
  const mlOld = ml.filter((c) => c.day < FRESH && c.passBase), minN = Math.ceil(0.5 * mlOld.length);
  const sc = ML_GRID.map((v) => { const k = mlOld.filter(mlKeep(v)); const h = k.filter((c) => c.y).length; return { v, n: k.length, hit: h, lb: k.length >= minN ? wilson(h, k.length)[0] : -1 }; }).sort((a, b) => b.lb - a.lb || b.n - a.n);
  o.gridTop4 = sc.slice(0, 4).map((s) => ({ params: s.v, older: rate(mlOld.filter(mlKeep(s.v))), fresh: rate(ml.filter((c) => c.day >= FRESH && c.passBase).filter(mlKeep(s.v))) }));
  // multiple-testing null: shuffle outcomes across older ML base picks within day, best grid LB each time (200 perms)
  if (tag === "hindsight" || tag === "reportT30") { const obs = sc[0].lb; let ge = 0; const P = 200; seed = 777;
    for (let p = 0; p < P; p++) { const ys = mlOld.map((c) => c.y); for (let i = ys.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [ys[i], ys[j]] = [ys[j], ys[i]]; }
      const Y = new Map(mlOld.map((c, i) => [c, ys[i]])); let best = -1;
      for (const v of ML_GRID) { const k = mlOld.filter(mlKeep(v)); if (k.length < minN) continue; const h = k.filter((c) => Y.get(c)).length; best = Math.max(best, wilson(h, k.length)[0]); }
      if (best >= obs) ge++; }
    o.gridNull = { observedBestLB: obs, permutations: P, seed: 777, pValue: r3((ge + 1) / (P + 1)), note: "outcomes shuffled across older ML base picks; share of shuffles whose best grid LB >= observed" }; }
  res.byInfo[tag] = o;
}
fs.mkdirSync(path.join(ROOT, "data"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "data", "bs2r2-nba-02-leak.json"), JSON.stringify(res, null, 1));
const s = (t) => res.byInfo[t]; for (const t of Object.keys(INFO)) console.log(t, "pub fresh", JSON.stringify(s(t).publishedAll.fresh), "\n mlBase older", JSON.stringify(s(t).mlBase.older), "\n opp<=3 older", JSON.stringify(s(t).mlOppOutLe3.older), "fresh", JSON.stringify(s(t).mlOppOutLe3.fresh), "\n diff", JSON.stringify(s(t).mlOppOutLe3_diffVsBase_older), "\n top", JSON.stringify(s(t).gridTop4[0].params), JSON.stringify(s(t).gridTop4[0].older), s(t).gridNull ? JSON.stringify(s(t).gridNull) : "");
console.log(JSON.stringify(cover));
