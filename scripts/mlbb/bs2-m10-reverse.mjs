// bs2-m10-reverse: brainstormer 10, round 1. ERROR ANALYST lens. Fresh reverse-check of the newest MLBB series (after the
// local data end, 2026-11-11) against the FINAL rules, miss by miss, plus candidate fixes tested on older data first.
//
// How: model.mjs (final rules: frozen P k 0.1 / carry 0.9 / kr 0.15 / cx 0.5, BetBoom RoL as a cross-region cup, cross-region
// pull, draft term D shadow) is copied as source up to its replay + BANDW + DSHADOW sections into a generated module
// (scripts/mlbb/bs2-m10-core.mjs) with every file write turned off. The newest finished series (Nov 12 .. Dec 13) come from
// our own published series files (G:/claude-work/oddssmash/pub/mlbb-series = oddssmash.github.io /mlbb/data/series) and are
// added to the replay in page format. Grading follows model.mjs's own hitrate back-test: SW = widened series chance, G1 =
// game-1 chance before the draft, TOT = total maps from the sweep-shaped series; pick when p >= 0.65; no handicap.
// Writes only data/mlbb/bs2-m10-reverse.json. No network (reads the local copy of the published files).
// Run: node scripts/mlbb/bs2-m10-reverse.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
const SRC = fs.readFileSync(path.join(HERE, "model.mjs"), "utf8").split(/\r?\n/);
const PUBD = "G:/claude-work/oddssmash/pub/mlbb-series";
const SCR = process.env.BS2_SCRATCH || "G:/claude-work/oddssmash/bs2-m10-out";
const LOCAL_END = "2026-11-11T16:30:00.000Z"; // last finished series in data/mlbb/pages
const PATCH_DATE = "2026-11-11"; // 2.2.16b / 2.2.23 (published meta.json)

// ---------------------------------------------------------------- build the core module from model.mjs source
const idx = (re) => SRC.findIndex((l) => re.test(l));
const iMom = idx(/^const momFit/), iPush = idx(/all\.push\(m\);/);
if (iMom < 0 || iPush < 0) throw new Error("model.mjs markers not found");
const extra = SRC.filter((l) => /^const GH = |^function seriesShaped|^function seriesMix|^const BO7T = |^const SWEEP_SIG = /.test(l));
const INJECT = `
// ===== BS2-M10 INJECT: newest finished series from our published series files (page format) =====
{ const safe0 = (t) => String(t).replace(/[^A-Za-z0-9]+/g, "_"), byId = new Map(all.map((m) => [safe0(m.id), m]));
  const maxD = all.filter((m) => m.done && m.games?.length).reduce((a, m) => (m.date > a ? m.date : a), "");
  const pages = fs.readdirSync(path.join(MD, "pages")).map((f) => readJSON(path.join(MD, "pages", f)).page);
  const LI = {}; for (const m of all) LI[m.league] ||= { region: m.region, kind: m.kind };
  const LREG = { "GG Fest 2026": ["GGF", "intl"], "GG Fest 2026 Women": ["WOMEN", "women"], "MCT SEA 2026": ["SEA", "intl"], "MCT EA 2026": ["EA", "intl"], "MCT AMER 2026": ["AMER", "intl"], "Mahar Cup S3": ["MM", "cup"], "SURGE EU S3": ["EU", "league"], "BetBoom RoL": ["CIS", "league"], "MPL KH": ["KH", "league"] };
  let added = 0, patched = 0;
  for (const f of fs.readdirSync(${JSON.stringify(PUBD)})) { const s = readJSON(path.join(${JSON.stringify(PUBD)}, f)); if (!s || s.date <= maxD || !s.games?.length) continue;
    const games = s.games.map((g) => ({ n: g.n, w: g.w, side1: g.side1 || null, len: g.len || null, map: g.map || null, h1: (g.h1 || []).filter(Boolean), h2: (g.h2 || []).filter(Boolean), b1: (g.b1 || []).filter(Boolean), b2: (g.b2 || []).filter(Boolean) }));
    const ex = byId.get(s.id);
    if (ex) { if (ex.done && ex.games?.length) continue; Object.assign(ex, { done: true, score: s.score, games, walkover: false, date: s.date }); ex.bs2fresh = true; patched++; continue; }
    const pre = s.id.replace(/_\\d+$/, ""); let page = pages.find((p) => safe0(p) === pre);
    if (!page) { let best = null, bl = -1; for (const p of pages) { const sp = safe0(p); let k = 0; while (k < sp.length && sp[k] === pre[k]) k++; if (k > bl) { bl = k; best = p; } } const season = best && bl >= 12 ? best.split("/").slice(0, -1).join("/") : pre; page = season + "/" + (s.stage || "Stage"); }
    const [region, kind] = LI[s.league] ? [LI[s.league].region, LI[s.league].kind] : LREG[s.league] || ["INTL", "intl"];
    all.push({ id: s.id.replace(/_(\\d+)$/, "-$1"), page, league: s.league, stage: s.stage, region, kind, bo: s.bo, a: s.a, b: s.b, date: s.date, timed: true, mvp: s.mvp || null, done: true, score: s.score, walkover: false, games, bs2fresh: true, pubP: s.pSeries });
    added++; }
  console.log("bs2-m10 inject: added", added, "patched", patched, "after", maxD); }
`;
const EXPORT = `
const GAMEX = new Map(ALLG.map((x) => [x.g, x]));
export { R, P, done, CUT, WIN0, widen, BANDW, DSHADOW, pAfter, ALLG, GAMEX, seriesShaped, SWEEP_SIG, BO7T, series, lg, logit, lineupOf, seasonOf, rosterFor, FZ };
`;
const head = SRC.slice(0, iMom).map((l) => (/^import \{ DATA, ROOT, readJSON, writeJSON \}/.test(l) ? 'import { DATA, ROOT, readJSON } from "../lib/util.mjs"; const writeJSON = () => {}; // bs2-m10: writes off' : l));
const core = [...head.slice(0, iPush + 1), INJECT, ...head.slice(iPush + 1), ...extra, EXPORT].join("\n");
const CORE = path.join(HERE, "bs2-m10-core.mjs");
fs.writeFileSync(CORE, "// GENERATED by bs2-m10-reverse.mjs from model.mjs (read-only copy, every write is a no-op). Do not edit.\n" + core);
fs.mkdirSync(SCR, { recursive: true });
process.env.MLBB_OUT = SCR; // model header makes its output folders here, never in public-mlbb
process.env.MLBB_CUT = process.env.MLBB_CUT || "2026-10-16T05:00:00.000Z"; // the cut the frozen settings were chosen on
const M = await import(pathToFileURL(CORE).href);
const { R, P, CUT, WIN0, widen, GAMEX, pAfter, seriesShaped, SWEEP_SIG, BO7T, series, lg, logit, DSHADOW, BANDW, FZ } = M;

// ---------------------------------------------------------------- rows, one per market per graded series (model hitrate method)
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const LINE = { 3: 2.5, 5: 4.5, 7: 5.5 };
const period = (d) => (d > LOCAL_END ? "fresh" : d >= CUT ? "mid" : d >= WIN0 ? "older" : "old2");
// form: series surprise (won - chance) for each team, walk-forward; league history count for "new league" checks
const FORM = new Map(), LGN = new Map(), HEROPOST = new Map();
const formOf = (t) => (FORM.get(t) || []).slice(-5).reduce((a, v) => a + v, 0);
const rows = [], series1 = [];
for (const x of R.log) {
  const m = x.m, dec = m.score[0] !== m.score[1], aWon = m.score[0] > m.score[1];
  const fav = x.pS >= 0.5 ? x.A : x.B, dog = fav === x.A ? x.B : x.A, favA = x.pS >= 0.5;
  const ctx = { id: m.id, date: m.date, league: m.league, stage: m.stage, bo: m.bo, a: x.A, b: x.B, score: m.score, per: period(m.date), cross: !!x.cross, intl: m.kind === "intl", nMin: Math.min(x.nA, x.nB), lgPrior: LGN.get(m.league) || 0, formFav: r3(formOf(fav)), formDog: r3(formOf(dog)), fav, dog, fresh: !!m.bs2fresh };
  if (x.warm && dec && m.date >= "2024-01-01") {
    const pS = widen(x.pS), pS7 = widen(series(lg(BO7T * logit(Math.min(0.999, Math.max(0.001, x.pg)))), m.bo).win);
    rows.push({ ...ctx, mk: "SW", p: Math.max(pS, 1 - pS), p7: m.bo === 7 ? Math.max(pS7, 1 - pS7) : Math.max(pS, 1 - pS), side: pS >= 0.5 ? x.A : x.B, hit: (pS >= 0.5) === aWon });
    const g1 = m.games.find((g) => g.n === 1) || m.games[0], gx = g1 && GAMEX.get(g1);
    if (gx && (g1.w === 1 || g1.w === 2)) { const p = lg(gx.pre); rows.push({ ...ctx, mk: "G1", p: Math.max(p, 1 - p), p7: Math.max(p, 1 - p), side: p >= 0.5 ? x.A : x.B, hit: (p >= 0.5) === (g1.w === 1), post: r3(pAfter(gx)) }); }
    if (m.bo >= 3) { const sc = seriesShaped(x.pg, m.bo, SWEEP_SIG[m.bo] || 0).scores, L = LINE[m.bo], tot = m.score[0] + m.score[1], over = Object.entries(sc).filter(([k]) => k.split("-").reduce((a, b) => +a + +b, 0) > L).reduce((a, [, v]) => a + v, 0);
      rows.push({ ...ctx, mk: "TOT", p: Math.max(over, 1 - over), p7: Math.max(over, 1 - over), side: over >= 0.5 ? "over" : "under", line: L, hit: (over >= 0.5) === (tot > L) }); }
    // game detail for root causes
    const gd = m.games.map((g) => { const gx2 = GAMEX.get(g); if (!gx2) return null; const pre = lg(gx2.pre), post = pAfter(gx2), favWon = (g.w === 1) === favA;
      const hs = [...(g.h1 || []), ...(g.h2 || [])], newH = hs.filter((h) => (HEROPOST.get(h) || 0) < 3).length;
      return { n: g.n, favWon, preFav: r3(favA ? pre : 1 - pre), postFav: r3(favA ? post : 1 - post), hasDraft: hs.length === 10, newHeroes: m.date >= PATCH_DATE ? newH : 0 }; }).filter(Boolean);
    series1.push({ id: m.id, gd, pSfav: r3(Math.max(widen(x.pS), 1 - widen(x.pS))) });
  }
  // walk-forward updates AFTER grading
  for (const t of [x.A, x.B]) { const won = t === x.A ? aWon : !aWon, p = t === x.A ? x.pS : 1 - x.pS; (FORM.get(t) || FORM.set(t, []).get(t)).push((won ? 1 : 0) - p); }
  LGN.set(m.league, (LGN.get(m.league) || 0) + (x.warm ? 1 : 0));
  if (m.date >= PATCH_DATE) for (const g of m.games) for (const h of [...(g.h1 || []), ...(g.h2 || [])]) HEROPOST.set(h, (HEROPOST.get(h) || 0) + 1);
}
const GD = new Map(series1.map((s) => [s.id, s]));
const T = 0.65, base = (r) => r.p >= T;
const hr = (xs) => ({ n: xs.length, hit: xs.filter((r) => r.hit).length, rate: xs.length ? r3(xs.filter((r) => r.hit).length / xs.length) : null, said: xs.length ? r3(xs.reduce((a, r) => a + r.p, 0) / xs.length) : null });
const byPer = (sel) => Object.fromEntries(["old2", "older", "mid", "fresh"].map((pp) => [pp, hr(rows.filter((r) => r.per === pp && sel(r)))]));
const byMk = (sel, pp) => Object.fromEntries(["SW", "G1", "TOT"].map((mk) => [mk, hr(rows.filter((r) => r.per === pp && r.mk === mk && sel(r)))]));

// ---------------------------------------------------------------- miss-by-miss root causes (fresh)
function causes(r) {
  const s = GD.get(r.id), f = [], favSide = r.mk === "TOT" ? null : r.side, lost = s ? s.gd.filter((g) => !g.favWon) : [];
  if (r.cross) f.push("region");
  if (r.nMin < 10 || r.lgPrior < 30) f.push("roster");
  if (r.mk !== "TOT" && s) { const gs = r.mk === "G1" ? s.gd.filter((g) => g.n === 1) : lost; const dr = gs.filter((g) => g.hasDraft && g.postFav < 0.5).length; if (gs.length && dr / gs.length >= 0.5) f.push("draft"); }
  if (s && (r.mk === "G1" ? s.gd.filter((g) => g.n === 1) : lost).some((g) => g.newHeroes >= 2)) f.push("patch");
  const close = r.bo > 1 && Math.abs(r.score[0] - r.score[1]) === 1;
  if (r.mk === "TOT" || close || r.mk === "G1") f.push("variance");
  if (r.mk === "SW" && !close) f.push("upset");
  const primary = ["region", "roster", "draft", "patch", "variance", "upset"].find((k) => f.includes(k)) || "upset";
  return { flags: f, primary };
}
const freshPicks = rows.filter((r) => r.per === "fresh" && base(r));
const misses = freshPicks.filter((r) => !r.hit).map((r) => ({ id: r.id, date: r.date.slice(0, 10), league: r.league, mk: r.mk, pick: r.mk === "TOT" ? `${r.side} ${r.line}` : r.side, vs: r.mk === "TOT" ? `${r.a} vs ${r.b}` : r.side === r.a ? r.b : r.a, p: r3(r.p), score: r.score.join("-"), cross: r.cross, nMin: r.nMin, lgPrior: r.lgPrior, formFav: r.formFav, ...causes(r), games: GD.get(r.id)?.gd }));
const causeTable = {}; for (const x of misses) { (causeTable[x.primary] ||= { primary: 0, flagged: 0 }).primary++; } for (const x of misses) for (const k of x.flags) (causeTable[k] ||= { primary: 0, flagged: 0 }).flagged++;
// the same flags on fresh hits (so a fix that keys on a flag can be judged against the hits it would drop)
const hitFlags = {}; for (const r of freshPicks.filter((r) => r.hit)) for (const k of causes(r).flags) hitFlags[k] = (hitFlags[k] || 0) + 1;

// ---------------------------------------------------------------- candidate fixes (Doctor Strange: every variant, every period)
const FIX = {
  base_t65: (r) => r.p >= 0.65,
  F1_cross_need70: (r) => r.p >= (r.cross ? 0.7 : 0.65),
  F1b_cross_need75: (r) => r.p >= (r.cross ? 0.75 : 0.65),
  F2_no_cross: (r) => r.p >= 0.65 && !r.cross,
  F3_min10_series: (r) => r.p >= 0.65 && r.nMin >= 10,
  F3b_min15_series: (r) => r.p >= 0.65 && r.nMin >= 15,
  F4_new_league_out: (r) => r.p >= 0.65 && r.lgPrior >= 30,
  F5_no_G1_cross: (r) => r.p >= 0.65 && !(r.mk === "G1" && r.cross),
  F6_no_TOT: (r) => r.p >= 0.65 && r.mk !== "TOT",
  F7_t70_all: (r) => r.p >= 0.7,
  F8_form_guard: (r) => r.p >= 0.65 && !(r.mk !== "TOT" && r.formFav != null && r.formFav <= -1.5),
  F9_bo7T_series: (r) => r.p7 >= 0.65,
  F10_G1_need70: (r) => r.p >= (r.mk === "G1" ? 0.7 : 0.65),
  F11_cross70_plus_min10: (r) => r.p >= (r.cross ? 0.7 : 0.65) && r.nMin >= 10,
};
const fixes = {}; for (const [k, sel] of Object.entries(FIX)) { const o = byPer(sel); const fr = rows.filter((r) => r.per === "fresh" && base(r)); fixes[k] = { ...o, freshMissesRemoved: fr.filter((r) => !r.hit && !sel(r)).length, freshHitsLost: fr.filter((r) => r.hit && !sel(r)).length, added: rows.filter((r) => r.per === "fresh" && !base(r) && sel(r)).length,
  olderAll: hr(rows.filter((r) => r.per !== "fresh" && sel(r))) }; }
const baseOlderAll = fixes.base_t65.olderAll;
for (const v of Object.values(fixes)) v.olderDeltaRate = r3(v.olderAll.rate - baseOlderAll.rate);

// draft D check on fresh games (after the draft, all games)
const fg = []; for (const x of R.log) if (x.warm && x.m.bs2fresh) for (const g of x.m.games) { const gx = GAMEX.get(g); if (gx && (g.w === 1 || g.w === 2)) fg.push({ pre: lg(gx.pre), post: pAfter(gx), base: lg(gx.base), pD: gx.D != null ? lg(DSHADOW.a * gx.pre + DSHADOW.b * gx.D) : lg(gx.base), y: g.w === 1 ? 1 : 0, D: gx.D != null }); }
const gstat = (f) => ({ n: fg.length, right: fg.filter((x) => (f(x) >= 0.5) === (x.y === 1)).length, brier: r3(fg.reduce((a, x) => a + (f(x) - x.y) ** 2, 0) / Math.max(1, fg.length)) });
const draftFresh = { preDraft: gstat((x) => x.pre), draftLayer: gstat((x) => x.base), finalAsRun: gstat((x) => x.post), forcedD: gstat((x) => x.pD), picks65forcedD: hr(fg.filter((x) => Math.max(x.pD, 1 - x.pD) >= 0.65).map((x) => ({ p: Math.max(x.pD, 1 - x.pD), hit: (x.pD >= 0.5) === (x.y === 1) }))), withDraftRecorded: fg.filter((x) => x.D).length, picks65post: hr(fg.filter((x) => Math.max(x.post, 1 - x.post) >= 0.65).map((x) => ({ p: Math.max(x.post, 1 - x.post), hit: (x.post >= 0.5) === (x.y === 1) }))) };

const freshSeries = R.log.filter((x) => x.m.bs2fresh);
const out = {
  built: new Date().toISOString(), method: "model.mjs replay (final rules) + newest published series injected; graded like model.mjs hitrate.json (SW widened, G1 pre-draft, TOT sweep-shaped), pick if p >= 0.65, no handicap",
  P, frozenFrom: FZ?.date, cut: CUT, win0: WIN0, localEnd: LOCAL_END, draftD: { a: DSHADOW.a, b: DSHADOW.b, adopted: DSHADOW.adopted }, bandWidenD: BANDW.d,
  freshSeries: { total: freshSeries.length, warm: freshSeries.filter((x) => x.warm).length, leagues: freshSeries.reduce((a, x) => ((a[x.m.league] = (a[x.m.league] || 0) + 1), a), {}) },
  freshHitRate: { all: hr(freshPicks), byMarket: byMk(base, "fresh"), cross: hr(freshPicks.filter((r) => r.cross)), domestic: hr(freshPicks.filter((r) => !r.cross)) },
  periods: { definition: { old2: "before " + WIN0.slice(0, 10), older: WIN0.slice(0, 10) + " .. " + CUT.slice(0, 10), mid: CUT.slice(0, 10) + " .. " + LOCAL_END.slice(0, 10), fresh: "after " + LOCAL_END.slice(0, 10) }, base: byPer(base), byMarketOlder: byMk(base, "older"), byMarketMid: byMk(base, "mid") },
  causeTable, hitFlags, misses, draftFresh, fixes,
  freshPicks: freshPicks.map((r) => ({ id: r.id, mk: r.mk, side: r.side, p: r3(r.p), hit: r.hit, cross: r.cross, nMin: r.nMin, score: r.score.join("-") })),
};
const OUTF = path.join(ROOT, "data", "mlbb", "bs2-m10-reverse.json");
fs.writeFileSync(OUTF, JSON.stringify(out, null, 1));
console.log("fresh series", JSON.stringify(out.freshSeries));
console.log("freshHitRate", JSON.stringify(out.freshHitRate));
console.log("periods.base", JSON.stringify(out.periods.base));
console.log("causeTable", JSON.stringify(causeTable), "hitFlags", JSON.stringify(hitFlags));
for (const x of misses) console.log("MISS", x.date, x.league, x.mk, x.pick, "vs", x.vs, x.p, x.score, x.primary, x.flags.join("+"), "nMin", x.nMin, "lgPrior", x.lgPrior, "formFav", x.formFav, JSON.stringify(x.games?.map((g) => [g.n, g.favWon ? "W" : "L", g.preFav, g.postFav, g.newHeroes])));
console.log("draftFresh", JSON.stringify(draftFresh));
for (const [k, v] of Object.entries(fixes)) console.log("FIX", k.padEnd(24), ["old2", "older", "mid", "fresh"].map((pp) => `${pp} ${v[pp].hit}/${v[pp].n}=${v[pp].rate}`).join(" | "), `olderAll ${v.olderAll.hit}/${v.olderAll.n}=${v.olderAll.rate} d${v.olderDeltaRate}`, `fresh -miss ${v.freshMissesRemoved} -hit ${v.freshHitsLost}`);
console.log("wrote", OUTF);
