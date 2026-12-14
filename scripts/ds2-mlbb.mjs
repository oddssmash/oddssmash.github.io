// ds2-mlbb: Doctor Strange v2 final QA checkpoint for the MLBB section (independent audit, Dec 15 2026).
// Reads the repo, never edits an existing file. Runs scripts/mlbb/model.mjs only inside mirror copies under
// G:/claude-work/oddssmash/ds2-mlbb/ (so data/mlbb/frozen-params.json, pretip.json, pick-ledger.json, learning-history.json
// in the repo are never touched), with the clock pinned to the published build time. No network.
// Writes data/ds2-mlbb.json. Run: node scripts/ds2-mlbb.mjs   (add DS2_SKIP_RUNS=1 to reuse the mirror outputs)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCR = "G:/claude-work/oddssmash/ds2-mlbb";
if (!fs.existsSync("G:/claude-work")) throw new Error("drive G is not connected");
fs.mkdirSync(SCR, { recursive: true });
const rj = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const SEED = 20261215, NBOOT = 2000;
const PUB = path.join(ROOT, "public-mlbb", "data"), SITE = path.join(ROOT, "site", "mlbb", "data"), MD = path.join(ROOT, "data", "mlbb");
const HR = rj(path.join(PUB, "hitrate.json")), DEC = rj(path.join(MD, "decide-mlbb.json"));
const NOW = process.env.DS2_NOW || HR.updated; // pin the clock to the published build so WIN0 / CUT match it
const out = { built: new Date().toISOString(), command: "node scripts/ds2-mlbb.mjs", pinnedNow: NOW, seed: SEED, nboot: NBOOT, checks: {} };

// ---------------------------------------------------------------- mirror runs
const PIN = path.join(SCR, "pin-now.mjs");
fs.writeFileSync(PIN, `const T = Date.parse(process.env.DS2_NOW); const RD = Date;
class PD extends RD { constructor(...a) { if (a.length) super(...a); else super(T); } static now() { return T; } }
globalThis.Date = PD;\n`);
function mirror(name, mutate) {
  const M = path.join(SCR, name); fs.rmSync(M, { recursive: true, force: true });
  for (const [a, b] of [["scripts/lib", "scripts/lib"], ["scripts/mlbb/model.mjs", "scripts/mlbb/model.mjs"], ["scripts/mlbb/events.mjs", "scripts/mlbb/events.mjs"], ["derived/mlbb", "derived/mlbb"], ["config", "config"]])
    if (fs.existsSync(path.join(ROOT, a))) fs.cpSync(path.join(ROOT, a), path.join(M, b), { recursive: true });
  fs.cpSync(MD, path.join(M, "data", "mlbb"), { recursive: true, filter: (s) => !/[\\/]data[\\/]mlbb[\\/]img([\\/]|$)/.test(s) });
  // instrumentation only (does not change any number): keep the series id on each back-test row and dump the rows
  const mf = path.join(M, "scripts", "mlbb", "model.mjs"); let src = fs.readFileSync(mf, "utf8");
  const rep = (a, b) => { if (!src.includes(a)) throw new Error("marker missing: " + a.slice(0, 50)); src = src.replace(a, b); };
  rep("tag = { intl: m.kind === \"intl\"", "tag = { sid: m.id, intl: m.kind === \"intl\"");
  rep("writeJSON(path.join(OUT, \"hitrate.json\"), {", "writeJSON(path.join(OUT, \"ds2-rows.json\"), { CUT, WIN0, rows }); writeJSON(path.join(OUT, \"hitrate.json\"), {");
  fs.writeFileSync(mf, src);
  if (mutate) mutate(M);
  const o = path.join(M, "out"); fs.mkdirSync(o, { recursive: true });
  const t0 = Date.now();
  const log = execFileSync(process.execPath, ["--import", pathToFileURL(PIN).href, mf], { cwd: M, env: { ...process.env, DS2_NOW: NOW, MLBB_OUT: o }, maxBuffer: 1 << 28, encoding: "utf8" });
  fs.writeFileSync(path.join(M, "run.log"), log);
  return { dir: M, out: o, sec: Math.round((Date.now() - t0) / 1000), log };
}
const runs = {};
if (!process.env.DS2_SKIP_RUNS) {
  runs.A = mirror("runA");
  runs.B = mirror("runB");
  // C: ranked data removed (mlcounters snapshot + mlbb.io ranked-counters) and no sportsbook file: chances must not move
  runs.C = mirror("runC", (M) => { for (const x of ["mlcounters", "ranked-counters.json", "books.json"]) fs.rmSync(path.join(M, "data", "mlbb", x), { recursive: true, force: true }); });
  // D: every result after 2026-11-01 flipped: every chance for a series before that date must be unchanged (walk-forward)
  runs.D = mirror("runD", (M) => { const P = path.join(M, "data", "mlbb", "pages"); for (const f of fs.readdirSync(P)) { const j = rj(path.join(P, f)); let ch = 0;
    for (const m of j.matches) if (m.done && m.date && m.date >= "2026-11-01" && m.score) { m.score = [m.score[1], m.score[0]]; for (const g of m.games || []) if (g.w === 1 || g.w === 2) g.w = 3 - g.w; ch++; }
    if (ch) fs.writeFileSync(path.join(P, f), JSON.stringify(j)); } });
} else for (const k of ["A", "B", "C", "D"]) runs[k] = { dir: path.join(SCR, "run" + k), out: path.join(SCR, "run" + k, "out") };
for (const k of Object.keys(runs)) console.log("run", k, runs[k].sec ?? "reused", "s");

// ---------------------------------------------------------------- helpers
function rng(seed) { let s = seed | 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function clusterCI(rows, key = (r) => r.sid, val = (r) => (r.hit ? 1 : 0)) { // series-clustered bootstrap of a hit rate
  const C = new Map(); for (const r of rows) { const k = key(r); const c = C.get(k) || C.set(k, [0, 0]).get(k); c[0] += val(r); c[1]++; }
  const cl = [...C.values()]; if (!cl.length) return [null, null]; const R = rng(SEED), st = [];
  for (let b = 0; b < NBOOT; b++) { let n = 0, d = 0; for (let i = 0; i < cl.length; i++) { const c = cl[Math.floor(R() * cl.length)]; n += c[0]; d += c[1]; } st.push(n / d); }
  st.sort((a, b) => a - b); return [r4(st[Math.floor(0.025 * NBOOT)]), r4(st[Math.floor(0.975 * NBOOT) - 1])];
}
const hr = (xs, ci = false) => ({ hit: xs.filter((r) => r.hit).length, n: xs.length, rate: xs.length ? r3(xs.filter((r) => r.hit).length / xs.length) : null, said: xs.length ? r3(xs.reduce((a, r) => a + r.p, 0) / xs.length) : null, ...(ci ? { ci95: clusterCI(xs), series: new Set(xs.map((r) => r.sid)).size } : {}) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function walk(dir, base = dir, acc = []) { for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (fs.statSync(p).isDirectory()) walk(p, base, acc); else acc.push(path.relative(base, p).replace(/\\/g, "/")); } return acc; }
const TS = /^(built|updated|started|saved|graded|fetchedAt|generated|at|time|runtimeSec)$/;
function jdiff(a, b, p = "", acc = []) { if (acc.length > 40) return acc; if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || a === null || b === null || typeof a !== "object") { if (a !== b) acc.push(p); return acc; }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) jdiff(a[k], b[k], p + "." + k, acc); return acc; }
const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (TS.test(k) ? undefined : v)));
// file names compared case-insensitively: on Windows a rebuilt "AP_Bren.json" overwrites an older "Ap_Bren.json" and keeps the old casing
function cmpDirs(x, y, skip = () => false) { const fx = walk(x).filter((f) => !skip(f)), yl = new Map(walk(y).filter((f) => !skip(f)).map((f) => [f.toLowerCase(), f])), fy = new Set(yl.keys()), diff = [], tsOnly = [], missing = [];
  for (const f of fx) { if (!fy.has(f.toLowerCase())) { missing.push(f); continue; } const A = fs.readFileSync(path.join(x, f)), B = fs.readFileSync(path.join(y, yl.get(f.toLowerCase()))); if (A.equals(B)) continue;
    if (f.endsWith(".json")) { const ja = JSON.parse(A), jb = JSON.parse(B); if (same(strip(ja), strip(jb))) tsOnly.push(f); else diff.push({ f, paths: jdiff(strip(ja), strip(jb)).slice(0, 8) }); } else diff.push({ f }); }
  const fxl = new Set(fx.map((f) => f.toLowerCase())), extra = [...fy].filter((f) => !fxl.has(f)).map((f) => yl.get(f));
  return { files: fx.length, identical: fx.length - diff.length - tsOnly.length - missing.length, timestampOnly: tsOnly, differ: diff, missing, onlyInSecond: extra.length, onlyInSecondSample: extra.slice(0, 8) }; }

// ================================================================ CHECK 1: published numbers from raw rows
{
  const RW = rj(path.join(runs.A.out, "ds2-rows.json")), rows = RW.rows;
  const sel = rows.filter((r) => r.p >= 0.65), counted = sel.filter((r) => ["SW", "G1", "TOT"].includes(r.mk));
  const mine = { all: hr(counted, true), domestic: hr(counted.filter((r) => !r.intl), true), international: hr(counted.filter((r) => r.intl), true), crossRegion: hr(counted.filter((r) => r.cross)), m8: hr(counted.filter((r) => r.m8)),
    byMarket: Object.fromEntries(["SW", "G1", "GN", "TOT", "HC"].map((k) => [k, hr(sel.filter((r) => r.mk === k))])),
    newerOnly: { all: hr(counted.filter((r) => r.newer), true), domestic: hr(counted.filter((r) => r.newer && !r.intl), true), international: hr(counted.filter((r) => r.newer && r.intl), true) },
    olderPartOfWindow: hr(counted.filter((r) => !r.newer), true) };
  const pubOf = (o) => o && { hit: o.hit, n: o.n, rate: o.rate, said: o.said };
  const cmp = (k, a, b) => ({ k, rows: a, published: b, match: a.hit === b?.hit && a.n === b?.n && a.rate === b?.rate && a.said === b?.said });
  const C = [cmp("all", hr(counted), pubOf(HR.all)), cmp("domestic", hr(counted.filter((r) => !r.intl)), pubOf(HR.domestic)), cmp("international", hr(counted.filter((r) => r.intl)), pubOf(HR.international)), cmp("crossRegion", mine.crossRegion, pubOf(HR.crossRegion)), cmp("m8", mine.m8, pubOf(HR.m8)),
    ...["SW", "G1", "GN", "TOT", "HC"].map((k) => cmp("byMarket." + k, mine.byMarket[k], pubOf(HR.byMarket[k]))),
    ...["all", "domestic", "international"].map((k) => cmp("newerOnly." + k, hr(counted.filter((r) => r.newer && (k === "all" || (k === "domestic") === !r.intl))), pubOf(HR.newerOnly[k])))];
  // rule checks on raw rows
  const capOK = rows.every((r) => r.p <= ({ SW: 0.9, G1: 0.9, GN: 0.9, TOT: 0.85, HC: 0.85 })[r.mk] + 1e-12);
  const pubSite = { hitrateSame: fs.readFileSync(path.join(PUB, "hitrate.json")).equals(fs.readFileSync(path.join(SITE, "hitrate.json"))), picksSame: fs.readFileSync(path.join(PUB, "picks.json")).equals(fs.readFileSync(path.join(SITE, "picks.json"))), appSame: fs.readFileSync(path.join(ROOT, "public-mlbb", "app.js")).equals(fs.readFileSync(path.join(ROOT, "site", "mlbb", "app.js"))), homeSame: fs.readFileSync(path.join(ROOT, "web", "home", "index.html")).equals(fs.readFileSync(path.join(ROOT, "site", "index.html"))) };
  const runHR = rj(path.join(runs.A.out, "hitrate.json")), runVsPub = jdiff(strip(runHR), strip(HR));
  // priced 1.55+: ledger rows
  const LED = rj(path.join(MD, "pick-ledger.json"), { picks: {} }), lp = Object.values(LED.picks || {}), graded = lp.filter((x) => x.hit === true || x.hit === false), priced = graded.filter((x) => x.price >= 1.55);
  const books = fs.existsSync(path.join(MD, "books.json"));
  // decider block vs decide-mlbb.json
  const E = DEC.expectedHitRate.final.newer, dOK = ["all", "domestic", "international", "crossRegion"].every((k) => HR.decider[k].hit === E[k].hit && HR.decider[k].n === E[k].picks && same(HR.decider[k].ci95, E[k].ci95));
  // home page semantics: hit must be a count wherever the home page reads it (all, priced155, international, m8)
  const homeFields = { all: Number.isInteger(HR.all.hit), international: Number.isInteger(HR.international.hit), m8: HR.m8.n === 0 || Number.isInteger(HR.m8.hit), priced155: HR.priced155.n === 0 ? "n=0 (not shown)" : Number.isInteger(HR.priced155.hit) };
  const latent = "model.mjs fr() (priced155, forward) returns hit as a RATE (r3 of share), while web/home/index.html cell()/sum()/pc() treat hit as a COUNT. Hidden today because priced155.n = 0 (hit null -> cell() null), but the first priced pick would show e.g. 1 of 1 = 100% as 'hit 1 / n 1' -> fine, 3 of 4 -> 0.75/4 = 18.8%. Smallest fix: in model.mjs fr = (xs) => ({ hit: count, rate: r3(count/n), n }).";
  const allMatch = C.every((c) => c.match);
  out.checks.c1_publishedNumbers = { verdict: allMatch && pubSite.hitrateSame && dOK && capOK && priced.length === 0 ? "WARN" : "FAIL",
    why: allMatch ? "every published hitrate.json count/rate/said reproduced exactly from raw back-test rows of a mirror build at the published build time; public-mlbb and site copies identical; decider block equals decide-mlbb.json; 0 priced picks (no books.json, ledger empty). WARN for latent priced155/forward hit-as-rate and for headline mixing in-sample window." : "mismatch: see compare",
    compare: C, myIntervals: { all: mine.all, domestic: mine.domestic, international: mine.international, newerOnly: mine.newerOnly, olderPartOfWindow_inSampleForCalibrator: mine.olderPartOfWindow }, capsRespected: capOK, thresholdUsed: 0.65, cut: RW.CUT, win0: RW.WIN0,
    publicVsSite: pubSite, mirrorHitrateVsPublished_nonTimestampDiffs: runVsPub, decederBlockMatchesDecideJson: dOK,
    priced155: { ledgerPicks: lp.length, graded: graded.length, priced155: priced.length, booksJsonExists: books, published: HR.priced155 }, homePageHitIsCount: homeFields, latentIssue: latent,
    pageRendering: { mlbbPicksCard: "public-mlbb/app.js vPicks (line ~707) renders HR.all.rate/n, HR.domestic, HR.international, byMarket SW/G1/TOT, HR.m8, and HR.decider.*.hit as a rate (decider block keeps hit = rate, read as such)", home: "web/home/index.html mainCell -> H.all {hit count 391, n 491} (MLBB has no headline field); international/m8 via subRate (counts)" },
    headlineNote: `headline ${HR.all.rate} of ${HR.all.n} mixes ${mine.olderPartOfWindow.n} picks dated ${RW.WIN0.slice(0, 10)}..${RW.CUT.slice(0, 10)} (inside the decider's OLDER choosing period and the band calibrator's fit) with ${mine.newerOnly.all.n} out-of-sample picks; out-of-sample rate ${mine.newerOnly.all.rate}.` };
}

// ================================================================ CHECK 2: fresh holdout / reproduction of the decider
{
  const pages = path.join(MD, "pages"); let all = []; for (const f of fs.readdirSync(pages)) all.push(...rj(path.join(pages, f)).matches);
  const doneD = all.filter((m) => m.done && m.games?.length && !m.walkover && m.date).map((m) => m.date).sort();
  const pubS = "G:/claude-work/oddssmash/pub/mlbb-series", pubD = fs.existsSync(pubS) ? fs.readdirSync(pubS).map((f) => rj(path.join(pubS, f))?.date).filter(Boolean).sort() : [];
  const decLast = [doneD.at(-1), pubD.at(-1)].sort().at(-1), decBuilt = DEC.built;
  const fresh = { localPagesLast: doneD.at(-1), pubSeriesLast: pubD.at(-1), deciderBuilt: decBuilt, deciderLastSeriesSeen: decLast, seriesAfterDeciderLastSeen: doneD.filter((d) => d > decLast).length + pubD.filter((d) => d > decLast).length };
  // the decider's newer (>= cut, includes its 'fresh' > LOCAL_END slice injected from published series) minus fresh = the build's newerOnly
  const E = DEC.expectedHitRate.final, cnt = (x) => Math.round(x.hit * x.picks);
  const repro = Object.fromEntries(["all", "domestic", "international"].map((k) => { const n = E.newer[k].picks - E.fresh[k].picks, h = cnt(E.newer[k]) - cnt(E.fresh[k]), b = HR.newerOnly[k]; return [k, { decider: { newer: [cnt(E.newer[k]), E.newer[k].picks, E.newer[k].hit], fresh: [cnt(E.fresh[k]), E.fresh[k].picks], newerMinusFresh: [h, n, r3(h / n)] }, build: [b.hit, b.n, b.rate], match: h === b.hit && n === b.n }]; }));
  // FINAL constants vs finalConfig
  const FC = DEC.finalConfig, src = fs.readFileSync(path.join(ROOT, "scripts", "mlbb", "model.mjs"), "utf8"), F = eval("(" + src.match(/const FINAL = (\{.*?\});\r?\n/)[1] + ")");
  const cfg = { cx: [F.cx, FC.crossRegion.cx], kr: [F.kr, FC.crossRegion.regionStep_kr], bonus: [F.bonus, FC.crossRegion.regionBonusLogit], bonusRegions: [F.bonusRegions, FC.crossRegion.bonusRegions], k: [F.k, FC.teamRating.elo.k], carry: [F.carry, FC.teamRating.elo.carry], wd: [F.wd, FC.teamRating.elo.wd], Da: [F.D.a, FC.heroTermD.a], Db: [F.D.b, FC.heroTermD.b], Dk: [F.D.k, FC.heroTermD.k], DprePatch: [F.D.prePatch, FC.heroTermD.prePatchWeight], g1Blue: [F.g1Blue, FC.game1BlueSide.logit], pickT: [F.pickT, FC.picks.threshold], totT: [F.totT, FC.picks.totThreshold], caps: [F.caps, FC.picks.caps], minSeries: [F.minSeries, FC.picks.minSeriesPerTeam] };
  const cfgOK = Object.values(cfg).every(([a, b]) => same(a, b));
  const other = { bo7Shrink: /const BO7T = 1;/.test(src) && FC.bo7Shrink === "off", scoreModelV9: /scoreModel: \{ id: "V9"/.test(src) && FC.seriesScoreModel === "V9", widening: /bandFit\(rows, 0\.05, 40\)/.test(src) && FC.seriesWidening === "band5pp_k40", pickOnWidened: /const pS = widen\(x\.pS\)/.test(src) && FC.picks.pickOn === "widened", hcReferenceOnly: /\["SW", "G1", "TOT"\]\.includes\(r\.mk\)/.test(src), eloScale1: FC.teamRating.coef.eloScale === 1, prePatchHalfLifeAllTime: FC.heroTermD.halfLifeDays === "all-time" };
  // the decider's own fresh slice (seen by it but reported only): winner vs runners-up point estimates
  const fr = Object.fromEntries(Object.entries(DEC.decisions).map(([k, d]) => { const m = (v) => v && (v.fresh?.J ?? v.fresh?.brier ?? v.fresh?.brierAll ?? null); return [k, { winner: [d.winnerOnOlder.id, m(d.winnerOnOlder)], runnersUp: (d.runnersUp || []).map((r) => [r.id, m(r)]), failedConfirmation: d.failedConfirmation, winnerFreshVsSiteCI: d.winnerOnOlder.freshVsSite?.dJCI95 || d.winnerOnOlder.freshVsSite?.dBrierCI95 || d.winnerOnOlder.freshVsSite?.dCI95 || null }]; }));
  const ok = fresh.seriesAfterDeciderLastSeen === 0 && Object.values(repro).every((x) => x.match) && cfgOK && Object.values(other).every(Boolean);
  out.checks.c2_freshHoldout = { verdict: ok ? "PASS" : "FAIL", why: `no series anywhere local after the decider's last seen series (${decLast}); bootstrap re-score not possible. Instead: build reproduces the decider's newer-period picks exactly once the decider's injected fresh slice (> ${"2026-11-11T16:30Z"}, published series the local pages do not have) is removed.`, fresh, reproduction: repro, finalConstants: cfg, finalConstantsMatch: cfgOK, otherSettings: other, deciderFreshSlicePointEstimates: fr };
}

// ================================================================ CHECK 3: leak audit
{
  const src = fs.readFileSync(path.join(ROOT, "scripts", "mlbb", "model.mjs"), "utf8").split("\n");
  const hits = (re) => src.map((l, i) => [i + 1, l]).filter(([, l]) => re.test(l)).map(([n, l]) => [n, l.trim().slice(0, 160)]);
  const grep = { postTip: hits(/box\.inj|isAbs|!played|didNotPlay|did-not-play|closing|close(Line|Price)/i), prices: hits(/books\.json|BOOKS|\bprice\b|odds/i).map(([n]) => n), mlcounters: hits(/mlcounters|MLC\b/).map(([n]) => n), pubP: hits(/pubP|pSeries/).map(([n]) => n) };
  // price/odds mentions outside the forward-ledger block (l.1055-1093), comment lines excluded (l.847 is a comment: "rebuild the odds")
  const priceLinesInsideLedger = grep.prices.filter((n) => (n < 1055 || n > 1093) && !/^\s*\/\//.test(src[n - 1]));
  const chanceFiles = (f) => /^(hitrate|accuracy|picks|upcoming|matrix|draft|learning|meta|m8|pretip|results|history)\.json$|^(matches|series|teams)\//.test(f);
  const C = cmpDirs(runs.A.out, runs.C.out, (f) => !chanceFiles(f));
  const RA = rj(path.join(runs.A.out, "ds2-rows.json")).rows, RC = rj(path.join(runs.C.out, "ds2-rows.json")).rows, RD = rj(path.join(runs.D.out, "ds2-rows.json")).rows;
  const before = (R) => R.filter((r) => r.date < "2026-11-01").map((r) => [r.sid, r.mk, r.p]);
  const flipA = before(RA), flipD = before(RD), flipOK = same(flipA, flipD), changedAfter = RA.filter((r, i) => r.date >= "2026-11-01" && RD[i] && RD[i].p !== r.p).length;
  const rankedOK = same(RA.map((r) => [r.sid, r.mk, r.p]), RC.map((r) => [r.sid, r.mk, r.p])) && C.differ.length === 0;
  out.checks.c3_leakAudit = { verdict: rankedOK && flipOK && grep.postTip.length === 0 && priceLinesInsideLedger.length === 0 ? "PASS" : "FAIL",
    grep, priceLinesOutsideLedgerBlock: priceLinesInsideLedger,
    rankedRemovedRun: { note: "mirror run C without data/mlbb/mlcounters, ranked-counters.json and books.json", rowsIdentical: same(RA.map((r) => r.p), RC.map((r) => r.p)), chanceFiles: C },
    futureFlipRun: { note: "mirror run D with every series on/after 2026-11-01 result-flipped", rowsBefore: flipA.length, identicalBefore: flipOK, rowsAfterThatMoved: changedAfter },
    traced: ["series chance d (model.mjs replay ~l.183): ratings A.r/B.r, region offsets, bonusOf, cwEdge (season roster lineups + earlier player results) - all updated after grading", "G1 pre = dd before game 1 is learned; GN pre after earlier games of the same series (known before that game)", "hero term D: EH updated after Dv is read (l.~200), so each game sees only earlier games", "band calibrator BANDF fitted on series < CUT only; V9 score model constants fixed", "mlcounters read only in the RANKED META CARD block (l.~1187) -> ranked-meta.json; mlbb.io ranked-counters -> HERO[].ranked/rankedCounters display only", "sportsbook prices (books.json) read only in the forward-ledger block, after picks are made"],
    notes: ["rosterFor/lineupOf uses the season page's listed starters (season-level, not per-game did-not-play), used by cwEdge and the RC season-change rule; lineups are announced pre-season, so not a post-tip leak, but a mid-season roster edit on Liquipedia would be applied retro-actively to earlier games of that season (WARN-level, unchanged by this round)."] };
}

// ================================================================ CHECK 4: reproducibility
{
  const AB = cmpDirs(runs.A.out, runs.B.out);
  const pubCmp = cmpDirs(runs.A.out, PUB, (f) => f === "ds2-rows.json" || /^(pstats|profiles|library|players|img)\//.test(f));
  out.checks.c4_reproducibility = { verdict: AB.differ.length === 0 && AB.missing.length === 0 ? "PASS" : "FAIL", twoMirrorRuns: AB, mirrorVsPublished: { files: pubCmp.files, identical: pubCmp.identical, timestampOnly: pubCmp.timestampOnly.length, differ: pubCmp.differ.slice(0, 15), nDiffer: pubCmp.differ.length, missing: pubCmp.missing.slice(0, 10), onlyInPublished: pubCmp.onlyInSecond, onlyInPublishedSample: pubCmp.onlyInSecondSample, note: "files only in public-mlbb/data are stale leftovers of earlier builds (public-mlbb/data is gitignored and never cleaned), e.g. teams of renamed or merged teams" },
    clockNote: "model.mjs derives WIN0 = now - 91 days and CUT (60/40 split of the window) from Date.now() unless MLBB_CUT is set; the published CUT happened to equal 2026-10-16 on Dec 14. A build on another day moves the window and can move CUT, so newerOnly drifts away from the decider's cut (2026-10-16T05:00Z). Runs here pin the clock to the published build time." };
}

// ================================================================ CHECK 5: honesty
{
  const app = fs.readFileSync(path.join(ROOT, "public-mlbb", "app.js"), "utf8"), home = fs.readFileSync(path.join(ROOT, "web", "home", "index.html"), "utf8"), idx = fs.readFileSync(path.join(ROOT, "public-mlbb", "index.html"), "utf8");
  const c = (s, re) => (s.match(re) || []).length;
  const PK = rj(path.join(PUB, "picks.json")), RM = rj(path.join(PUB, "ranked-meta.json")), UP = rj(path.join(PUB, "upcoming.json"), []);
  const fnHas = (name, re) => { const i = app.indexOf(name), j = app.indexOf("\nasync function ", i + 10), k = app.indexOf("\nfunction ", i + 10), e = Math.min(j < 0 ? 1e9 : j, k < 0 ? 1e9 : k); return re.test(app.slice(i, e)); };
  const DIS = /Statistical analysis only, not betting advice/;
  const o = {
    trackRecord: { app: c(app, /track record/gi), home: c(home, /track record/gi), index: c(idx, /track record/gi), hitrateJson: c(JSON.stringify(HR), /track record/gi) },
    backTestLabels: { hitrateLabel: HR.label, deciderLabel: HR.decider?.label, picksCard: /BACK-TEST HIT RATE/.test(app), home: /All picks \(back-test\)/.test(home) },
    pricedOnly155: { home: /Picks at odds 1\.55\+/.test(home), model: "priced = fw.filter((x) => x.price >= 1.55)", publishedN: HR.priced155.n },
    no70Trim: { threshold: HR.threshold, countedMarkets: ["SW", "G1", "TOT"], note: "counted = every SW/G1/TOT row at 65%+ in the window; GN and HC excluded as non-published markets (disclosed). No sample trimming toward 70%." },
    disclaimer: { picksJsonNote: PK.note, hitrateNote: HR.note, vPicks: fnHas("async function vPicks", DIS), explainHtml_matchPage: fnHas("async function explainHtml", DIS), winBanner: fnHas("async function winBanner", DIS), vMatches: fnHas("async function vMatches", DIS), vMatchesWording: fnHas("async function vMatches", /Not betting advice/), vM_M8: fnHas("async function vM(", /not betting advice/i), vVersus: fnHas("async function vVersus", /not betting advice/i), vDraft: fnHas("async function vDraft", /not betting advice/i), home: DIS.test(home) },
    lowConfidence: { m8Card: !!HR.m8.lowConfidence, matchPageM8: /m8Low/.test(app), lowConfTeams: /lowConf/.test(app), intlSmallSample: /small sample/.test(app) && /International sample is small/.test(JSON.stringify(HR.decider)), m8Event: /Low confidence:<\/b>/.test(app) },
    rankedMeta: { title: RM?.title, label: RM?.label, appShowsLabel: /Descriptive only/.test(app) },
    picksNow: { picks: (PK.picks || []).length, upcoming: Array.isArray(UP) ? UP.length : null },
  };
  const fails = [], warns = [];
  if (o.trackRecord.app + o.trackRecord.home + o.trackRecord.index + o.trackRecord.hitrateJson) fails.push("'track record' wording present");
  if (!o.disclaimer.vPicks || !o.disclaimer.explainHtml_matchPage || !o.disclaimer.home) fails.push("disclaimer missing on a pick surface");
  if (!o.disclaimer.vMatches) warns.push("vMatches (match list with moneyline/score/total strip from betsStrip) uses 'Statistical projections for analysis and entertainment. Not betting advice.' instead of the exact line; vMore uses the same variant");
  if (!o.disclaimer.vM_M8 || !o.disclaimer.vVersus || !o.disclaimer.vDraft) warns.push("chance surfaces without the line: " + ["vM_M8", "vVersus", "vDraft"].filter((k) => !o.disclaimer[k]).join(", ") + " (they show chances, not picks; footer note decides whether that is enough)");
  warns.push("hitrate.json basis text still says 'the 55-60% widening' while the build now uses the full band5pp_k40 calibrator (stale wording)");
  out.checks.c5_honesty = { verdict: fails.length ? "FAIL" : warns.length ? "WARN" : "PASS", fails, warns, ...o };
}

out.summary = Object.fromEntries(Object.entries(out.checks).map(([k, v]) => [k, v.verdict]));
fs.writeFileSync(path.join(ROOT, "data", "ds2-mlbb.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.summary));
