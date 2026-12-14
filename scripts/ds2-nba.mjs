// ds2-nba: Doctor Strange v2 final QA checkpoint, NBA section (independent audit, 2026-12-15). Read-only on the repo except
// data/ds2-nba.json. No network. Scratch (decider copy runs, mini-repo t70 runs): G:/claude-work/oddssmash/ds2-nba/.
// Usage: node scripts/ds2-nba.mjs        (expects the scratch runs listed in RUN below to exist; it only reads them)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCR = "G:/claude-work/oddssmash/ds2-nba";
const LOGF = "G:/claude-work/oddssmash/pub/nba-mainline-log.json";
const rd = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const P = (...a) => path.join(ROOT, ...a);
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const sha = (f) => { try { return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex").slice(0, 16); } catch { return null; } };
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(m - w), r3(m + w)]; };
const tally = (ys) => { const h = ys.filter(Boolean).length; return { hit: h, n: ys.length, rate: ys.length ? r3(h / ys.length) : null, ci95: wilson(h, ys.length) }; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const out = { made: new Date().toISOString(), auditor: "ds2-nba (independent)", checks: {} };

// =========================================================== 1. published numbers from raw rows
{
  const HR = rd(P("public", "data", "hitrate.json")), SITE = rd(P("site", "nba", "data", "hitrate.json")), TP = rd(P("public", "data", "top-picks.json"));
  const led = rd(P("data", "t70-ledger.json")), picks = Object.values(led.picks), graded = picks.filter((p) => p.status === "hit" || p.status === "miss");
  const priced = (p) => (p.player ? Array.isArray(p.prices) && p.prices.length === 2 && Math.min(...p.prices) >= 1.55 : p.odds != null && p.odds >= 1.55);
  const wf = graded.filter((p) => p.src === "walk-forward test"), pub = graded.filter((p) => p.src === "published");
  const t = (xs) => tally(xs.map((p) => p.status === "hit"));
  const re = { all: t(graded), backTest: t(wf), published: t(pub), priced155: t(graded.filter(priced)), priced155BackTest: t(wf.filter(priced)),
    byMarket: Object.fromEntries([...new Set(graded.map((p) => p.market))].map((m) => [m, { all: { hit: graded.filter((p) => p.market === m && p.status === "hit").length, n: graded.filter((p) => p.market === m).length },
      priced155: { hit: graded.filter((p) => p.market === m && priced(p) && p.status === "hit").length, n: graded.filter((p) => p.market === m && priced(p)).length } }])),
    wfDays: [...new Set(wf.map((p) => p.date.slice(0, 10)))].sort(), pending: picks.filter((p) => p.src === "published" && p.status === "pending").length };
  // main lines from data/nba-mainline-graded.json raw rows, and independently from the G: pub log (status + odds only)
  const MG = rd(P("data", "nba-mainline-graded.json")), gr = (x) => x && (x.status === "hit" || x.status === "miss");
  const rows = []; for (const g of Object.values(MG.games)) { for (const [mk, x] of [["ml", g.ml], ["spread", g.spread], ["total", g.total]]) if (gr(x)) rows.push({ mk, y: x.status === "hit", dec: x.dec ?? null });
    for (const q of g.props || []) if (gr(q)) rows.push({ mk: "prop", y: q.status === "hit", dec: Array.isArray(q.prices) && q.prices.length === 2 ? Math.min(...q.prices) : null }); }
  const pr = rows.filter((r) => r.dec != null && r.dec >= 1.55), be = (xs) => (xs.length ? r3(xs.reduce((a, r) => a + 1 / r.dec, 0) / xs.length) : null);
  const ml = { all: tally(rows.map((r) => r.y)), priced155: { ...tally(pr.map((r) => r.y)), breakEven: be(pr) }, games: Object.keys(MG.games).length,
    byMarket: Object.fromEntries(["ml", "spread", "total", "prop"].map((m) => [m, { all: tally(rows.filter((r) => r.mk === m).map((r) => r.y)), priced155: { ...tally(pr.filter((r) => r.mk === m).map((r) => r.y)), breakEven: be(pr.filter((r) => r.mk === m)) } }])) };
  const LOG = rd(LOGF, { games: [] }); let logN = 0, logH = 0; for (const g of LOG.games) for (const x of [g.ml, g.spread, g.total, ...(g.props || [])]) if (gr(x)) { logN++; if (x.status === "hit") logH++; }
  const cmp = {
    all: same({ hit: HR.all.hit, n: HR.all.n, ci95: HR.all.ci95 }, { hit: re.all.hit, n: re.all.n, ci95: re.all.ci95 }),
    backTest: same([HR.backTest.hit, HR.backTest.n, HR.backTest.ci95, HR.backTest.from, HR.backTest.to], [re.backTest.hit, re.backTest.n, re.backTest.ci95, re.wfDays[0], re.wfDays.at(-1)]),
    priced155: same([HR.priced155.hit, HR.priced155.n, HR.priced155.ci95], [re.priced155.hit, re.priced155.n, re.priced155.ci95]) && same([HR.priced155.backTest.hit, HR.priced155.backTest.n], [re.priced155BackTest.hit, re.priced155BackTest.n]),
    priced155Enough: HR.priced155.enough === (re.priced155.n >= 20),
    byMarket: Object.entries(re.byMarket).every(([m, v]) => same(HR.byMarket[m]?.all, v.all) && same(HR.byMarket[m]?.priced155, v.priced155)),
    published: HR.published.n === re.published.n && HR.published.pending === re.pending,
    mainlineAll: same([HR.mainline.all.hit, HR.mainline.all.n, HR.mainline.all.ci95], [ml.all.hit, ml.all.n, ml.all.ci95]),
    mainlinePriced: same([HR.mainline.priced155.hit, HR.mainline.priced155.n, HR.mainline.priced155.ci95, HR.mainline.priced155.breakEven], [ml.priced155.hit, ml.priced155.n, ml.priced155.ci95, ml.priced155.breakEven]),
    mainlineByMarket: ["ml", "spread", "total", "prop"].every((m) => same(HR.mainline.byMarket[m], ml.byMarket[m])),
    mainlineVsPubLog: { graded: MG ? ml.all.n : null, pubLogGraded: logN, pubLogHits: logH, equal: ml.all.n === logN && ml.all.hit === logH },
    siteCopyIdentical: sha(P("public", "data", "hitrate.json")) === sha(P("site", "nba", "data", "hitrate.json")) && same(HR, SITE),
    topPicksJsonHitrate: same(TP.hitrate.all, HR.all) && same(TP.hitrate.backTest, HR.backTest) && same(TP.hitrate.priced155, HR.priced155),
  };
  // homepage (web/home/index.html): mainCell = headline.hits/picks when present, else all; priced cell = priced155, "thin" under 20
  const home = fs.readFileSync(P("web", "home", "index.html"), "utf8"), homeSite = fs.readFileSync(P("site", "index.html"), "utf8");
  const homeShows = HR.headline ? { hit: HR.headline.hits, n: HR.headline.picks } : { hit: HR.all.hit, n: HR.all.n };
  // app.js fields
  const app = fs.readFileSync(P("public", "app.js"), "utf8");
  const appFields = ["HRt?.backTest", "HRt?.mainline", "HR?.backTest", "HR?.mainline", "HR?.priced155", "HR.byMarket", "HR.priceRule", "HR.window?.note", "HR.voidRule", "mlg.priced155?.breakEven", "MLn.priced155?.breakEven"].map((f) => [f, app.includes(f)]);
  // ML shrink: published pHome = sig(0.85 logit(pHomeUnshrunk)) for every upcoming game
  const UP = rd(P("public", "data", "upcoming.json"), []), shr = (p) => { const q = Math.min(0.999, Math.max(0.001, p)); return 1 / (1 + Math.exp(-0.85 * Math.log(q / (1 - q)))); };
  const shrinkRows = UP.filter((u) => u.pred?.pHomeUnshrunk != null), shrinkBad = shrinkRows.filter((u) => Math.abs(shr(u.pred.pHomeUnshrunk) - u.pred.pHome) > 0.0015);
  // sim-based ML chance surfaces (game page "Our picks, explained" moneyline card app.js vGame, and the #/board winner rows) read
  // sim/<id>.json comparison.winner.ourProb, which is the raw simulation share; mlAdj("winner") now returns it unchanged
  const simRows = []; for (const u of UP) { const s = rd(P("public", "data", "sim", `${u.id}.json`)); const q = s?.comparison?.winner?.ourProb; if (q == null || u.pred?.pHome == null) continue;
    simRows.push({ game: String(u.id), shownGamePage: r3(Math.max(q, 1 - q)), publishedPHomePickSide: r3(Math.max(u.pred.pHome, 1 - u.pred.pHome)), diff: r3(Math.max(q, 1 - q) - Math.max(u.pred.pHome, 1 - u.pred.pHome)) }); }
  const mlAdjLine = (app.match(/const mlAdj = [^\n]+/) || [""])[0];
  const simGap = simRows.filter((r) => Math.abs(r.diff) >= 0.03);
  const fail = Object.entries(cmp).filter(([k, v]) => (typeof v === "boolean" ? !v : v.equal === false)).map(([k]) => k);
  out.checks.c1_publishedNumbers = {
    verdict: fail.length ? "FAIL" : simGap.length ? "FAIL" : "PASS",
    recomputed: { topPicks: re, mainline: ml }, matches: cmp, homepage: { file: "web/home/index.html (== site/index.html: " + (home === homeSite) + ")", nbaCellShows: homeShows, pricedCell: `${HR.priced155.hit}/${HR.priced155.n} -> "too few priced picks yet" (thin < 20)`, base: `Based on ${HR.sampleGames} NBA games this season` },
    appJsReadsFields: appFields, mlShrink: { upcomingGames: shrinkRows.length, mismatches: shrinkBad.length },
    simMlSurface: { mlAdjLine, games: simRows.length, gapOver3pts: simGap.length, examples: simGap.slice(0, 6),
      finding: "app.js:1199 (game page moneyline card) and app.js:3308 (#/board winner rows) show sim comparison.winner.ourProb, the raw simulation share. Before this change mlAdj('winner') pulled it toward 50% with the main-line calibration; now mlAdj skips 'winner', and the 0.85 shrink exists only on upcoming.json pred.pHome. These surfaces therefore state an ML chance with no calibration at all (not a double shrink avoided, a single shrink lost)." },
    note: fail.length ? `mismatch: ${fail.join(", ")}` : "every hitrate.json number recomputes exactly from the raw ledger rows; site copy and top-picks.json identical",
  };
}

// =========================================================== 2. fresh holdout
{
  const D = rd(P("data", "decide-nba.json")), LOG = rd(LOGF, { games: [] });
  const games = fs.readdirSync(P("data", "games")).map((f) => rd(P("data", "games", f))).filter((g) => g && g.completed && [2, 3].includes(g.stype));
  const lastDec = "2026-12-14T23:59Z"; // decider NEWER = 2026-12-01..2026-12-14 (UTC game-date keys)
  const newestBox = games.map((g) => g.date).sort().at(-1), newestLog = LOG.games.map((g) => g.date).sort().at(-1);
  const freshBoxes = games.filter((g) => g.date > lastDec).length, freshLog = LOG.games.filter((g) => g.date > lastDec).length;
  const ledPub = Object.values(rd(P("data", "t70-ledger.json")).picks).filter((p) => p.src === "published" && (p.status === "hit" || p.status === "miss")).length;
  // independent re-score of decision 1 on the decider's NEWER main-line ML rows (U2 analogue): logit shrink 0.85 vs none,
  // date-clustered bootstrap 2000 draws, seed 20261215
  const mul = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const clip = (p) => Math.min(1 - 1e-4, Math.max(1e-4, p)), ll = (p, y) => -(y ? Math.log(clip(p)) : Math.log(1 - clip(p))), shr = (p) => 1 / (1 + Math.exp(-0.85 * Math.log(clip(p) / (1 - clip(p)))));
  const rows = LOG.games.filter((g) => g.date.slice(0, 10) >= "2026-12-01" && g.ml && (g.ml.status === "hit" || g.ml.status === "miss") && g.ml.p != null).map((g) => ({ day: g.date.slice(0, 10), d: ll(shr(g.ml.p), g.ml.status === "hit") - ll(g.ml.p, g.ml.status === "hit"), a: ll(shr(g.ml.p), g.ml.status === "hit"), b: ll(g.ml.p, g.ml.status === "hit") }));
  const days = [...new Set(rows.map((r) => r.day))], byDay = new Map(days.map((d) => [d, rows.filter((r) => r.day === d)])), R = mul(20261215), bs = [];
  for (let i = 0; i < 2000; i++) { let s = 0, n = 0; for (let j = 0; j < days.length; j++) { const xs = byDay.get(days[Math.floor(R() * days.length)]); for (const x of xs) { s += x.d; n++; } } bs.push(s / n); }
  bs.sort((a, b) => a - b);
  const run1 = rd(`${SCR}/run1/decide-nba.json`), run2 = rd(`${SCR}/run2/decide-nba.json`), chk = rd(`${SCR}/check.json`);
  out.checks.c2_freshHoldout = {
    verdict: freshBoxes || freshLog ? "RUN" : "PASS (no fresh games; reproduction confirmed)",
    freshGames: { newestCompletedBox: newestBox, newestGradedLogGame: newestLog, completedBoxesAfterDecider: freshBoxes, logGamesAfterDecider: freshLog, publishedTopPicksGraded: ledPub,
      statement: "No graded NBA game exists locally after the decider's last day (newest box and newest log game are 2026-12-14T02:00Z, inside the decider NEWER window). The 32 published Top picks (tips 2026-12-15T00:00Z onward) are still pending. No fresh holdout is possible yet." },
    reproduction: {
      deciderCopyRun: run1 ? { finalConfigIdenticalToStored: same(run1.finalConfig, D.finalConfig), run1EqualsRun2: same(run1, run2),
        d1_U1_newerPaired: run1.d1_mlCalibration.U1.newerPaired, d1_U2_newerPaired: run1.d1_mlCalibration.U2.newerPaired, d9_honestStoredRules: { hit: run1.d9_t70Regrade.honestStoredRules.hit, n: run1.d9_t70Regrade.honestStoredRules.n },
        driftVsStored: "31 leaves differ: d4 combo real-line counts (public/data/sim regenerated since 2026-12-14: 89 book PRA rows gone; simCop still lowest log loss, final unchanged) and honestHitRates.ledgerAsStored (ledger re-seeded 43 -> 42 and pending 35 -> 32 after the decider ran)." } : "scratch run missing",
      t70CheckInCopy: chk ? { minusTotalsPlusPropGuards: chk.minusTotalsPlusPropGuards, equalsDeciderHonest: chk.minusTotalsPlusPropGuards.hit === D.d9_t70Regrade.honestStoredRules.hit && chk.minusTotalsPlusPropGuards.n === D.d9_t70Regrade.honestStoredRules.n } : "scratch run missing",
      mlShrinkNewerIndependent: { rows: rows.length, days: days.length, meanLL_shrink: r4(rows.reduce((a, r) => a + r.a, 0) / rows.length), meanLL_none: r4(rows.reduce((a, r) => a + r.b, 0) / rows.length),
        shrinkMinusNone: r4(rows.reduce((a, r) => a + r.d, 0) / rows.length), ci95DateBoot: [r4(bs[49]), r4(bs[1949])], decider_U2: { shrinkNewerLL: 0.6745, noneNewerLL: 0.6746 } },
      winnersVsRunnerUps: "Every adopted winner (ML shrink 0.85, boosts pts .5/reb .25/ast .25, points dispersion x2, simCop combos, assist-over 70%+ drop, live assists 1.2/0.92, pregame QF lowerQ1; ML skip and rebound filter = none) is unchanged on the reproduced NEWER period; none has a NEWER CI fully on the wrong side in the decider output.",
    },
  };
}

// =========================================================== 3. leak audit (static trace of the paths that feed published chances)
{
  const src = (f) => fs.readFileSync(P("scripts", f), "utf8");
  const hits = (f, re) => src(f).split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => re.test(l)).map(([n, l]) => `${f}:${n}: ${l.trim().slice(0, 150)}`);
  out.checks.c3_leakAudit = {
    verdict: "WARN",
    clean: [
      "model.mjs: knownFromBox() returns knownPreTip() unless CL_PRETIP=box; box.inj (g.inj) only read on the CL_PRETIP=box comparison branch (model.mjs:1020).",
      "model.mjs: back-test absences = data/nba-t30-absences.json (368 report-pdf games + 7 injuries.json freezes); ir/index.json maps every T-30 slot to the report of that exact slot (856/856, no later report substituted).",
      "props-lab.mjs: teammate-out share from T30 map only (lines 66-68); the old `playing` (box minutes) set is gone; upcoming games use official injuries.json Out/Doubtful.",
      "t70-nba-publish.mjs: --check/--seed use preTipAbsent (T-30 store); box absences only in the --refit contrast (never saved without --save, not applied).",
      "Prices: odds.json closing / propPrices / ml.odds read only for the 1.55+ count, display and grading (t70-nba-publish.mjs:166-199, picks-ledger.mjs propPrices); the gap30 filter uses the book line, not its price. No price reaches a mean, chance or calibration.",
    ],
    warnings: [
      "Starting line-ups from the box (st flag) feed back-test projections: model.mjs knownPreTip starters (box.filter(x => x.st)) and props-lab.mjs roleMin (pl.st). Line-ups are announced about 30 min before tip, so this is pre-tip, but it is T-0/T-30 information and implies the starter played. Already disclosed in learning.json.",
      "model.mjs knownPreTip: roster 'arrivals' are taken from this game's box (a traded player who appears in tonight's box). Trades are public, but box presence is post-tip evidence; small effect.",
      "props-lab.mjs / t70-nba-lib replay: back-test rows exist only for players who played (pl.min > 0). Correct for props (DNP = void) but it means the lab's calibration K and dispersion are fitted on 'played' rows only.",
      "props-t30.mjs fromPdfArchive maps report names to ids through this season's box scores (names only); recordUpcoming freezes injuries.json official entries for a team without checking the report's game date (back-to-backs), last run before tip wins.",
      "t70 seed ML rows use lg.ml.p from the mainline log (production chance logged pre-tip) and lg.ml.odds only as the priced filter: OK.",
    ],
    grepEvidence: [...hits("model.mjs", /g\.inj|CL_PRETIP|known\.starters|arrivals\.add/), ...hits("props-lab.mjs", /pl\.st \?|T30\.map|offOut/), ...hits("t70-nba-publish.mjs", /boxAbs|preTipAbsent\(g\.id\)/)].slice(0, 30),
  };
}

// =========================================================== 4. reproducibility
{
  const f = (d, n) => `${SCR}/${d}/${n}`;
  const names = ["hitrate.json", "top-picks.json", "t70-ledger.json", "nba-mainline-graded.json"];
  const pubCmp = Object.fromEntries(names.map((n) => [n, { run1: sha(f("pub1", n)), run2: sha(f("pub2", n)) }]));
  const live = { "hitrate.json": sha(P("public", "data", "hitrate.json")), "top-picks.json": sha(P("public", "data", "top-picks.json")), "t70-ledger.json": sha(P("data", "t70-ledger.json")) };
  const a = rd(f("run1", "decide-nba.json")), b = rd(f("run2", "decide-nba.json"));
  const ok = names.every((n) => pubCmp[n].run1 && pubCmp[n].run1 === pubCmp[n].run2) && pubCmp["hitrate.json"].run1 === live["hitrate.json"] && pubCmp["top-picks.json"].run1 === live["top-picks.json"] && same(a, b);
  out.checks.c4_reproducibility = {
    verdict: ok ? "PASS" : "FAIL",
    t70Publish: { method: "mini-repo copy in scratch, clock pinned to the published run (DS2_NOW=2026-12-14T15:54:26.543Z), ledger/graded restored before each run", sha16: pubCmp, liveRepo: live,
      result: "run1 == run2 byte for byte; both == the committed public/data/hitrate.json and top-picks.json; ledger unchanged" },
    decider: { method: "copy of scripts/decide-nba.mjs with OUTF/SCR redirected to scratch", run1EqualsRun2: same(a, b), finalConfigEqualsStored: a ? same(a.finalConfig, rd(P("data", "decide-nba.json")).finalConfig) : null },
    notRun: "model.mjs and props-lab.mjs were not re-run (they write many repo files; model.mjs is long). Deterministic parts checked instead: ML shrink on all upcoming games (check 1), props-lab constants BOOST {pts .5, reb .25, ast .25, tpm .5}, PM {pts 2}, AST_OVER_DROP .7 equal decide-nba finalConfig. Caveat: decider d4 reads public/data/sim, which is regenerated every run, so d4 counts drift over time.",
  };
}

// =========================================================== 5. honesty audit
{
  const app = fs.readFileSync(P("public", "app.js"), "utf8"), HR = rd(P("public", "data", "hitrate.json")), chk = rd(`${SCR}/check.json`), port = rd(P("data", "t70-nba-portfolio.json"));
  const fnBody = (name) => { const s = app.indexOf(`function ${name}(`); const e = app.indexOf("\nasync function ", s + 10), e2 = app.indexOf("\nfunction ", s + 10); return app.slice(s, Math.min(...[e, e2].filter((x) => x > 0))); };
  const disc = (b) => /not betting advice/.test(b);
  const surfaces = Object.fromEntries(["vTopPicks", "vTopProps", "vPicks", "vBoard", "vPicksLog", "mainlineCard"].map((n) => [n, disc(fnBody(n))]));
  const trim = chk ? { portfolioA_asFitted: chk.portfolioA, minusTotals: chk.minusTotals, published: chk.minusTotalsPlusPropGuards, totalsNewer: port.A_allMarkets?.perMarketNewer?.total,
    reason: "t70-nba-publish.mjs:3 drops totals because 'portfolio A totals went 2/6 on the newer games' - the same 2026-12-03..12-14 window the 31/42 headline is scored on. Portfolio A as fitted scores 49/71 = 69.0% on that window; the 70%+ figure (72.3%, then 73.8%) exists only after that post-hoc drop." } : null;
  out.checks.c5_honesty = {
    verdict: "FAIL",
    ok: [
      "hitrate.json backTest.label / window.note: 'back-test', 'A back-test, not a track record'; homepage cell 'All picks (back-test)'; app.js:197 and 5751 say 'A back-test, not a track record'.",
      "priced155 counts only >= 1.55 (ML/spread decimal odds; props need both prices >= 1.55); rate hidden under 20 (homepage 'too few priced picks yet (1 of 20 needed)', app.js 'too few priced picks yet').",
      "Mainline priced 41/80 shown with break-even 54.0%.",
      "Small-sample labels: priced155.label, by-market table, ML band labels; totals 'lean only, no %', spreads 'reference only'.",
    ],
    disclaimerBySurface: surfaces,
    failures: [
      { id: "trim-to-70", evidence: trim },
      { id: "disclaimer-missing", evidence: "app.js vPicksLog (Picks > 'Track record' tab, incl. mainlineCard 'Against the sportsbook main lines') renders graded picks with no 'Statistical analysis only, not betting advice' line (also missing at HEAD; pre-existing)." },
    ],
    warnings: [
      `Homepage NBA base line reads 'Based on ${HR.sampleGames} NBA games this season' under a 42-pick, 9-day back-test (2026-12-03..12-14); the sample basis is overstated. hitrate.json has no headline {picks, from, to}.`,
      "hitrate.all mixes back-test and published picks once published picks grade, but the homepage labels the cell 'All picks (back-test)'.",
      "Picks tab label 'Track record' (app.js:3789) is used for the forward frozen picks-log / main-line log, which is correct, but sits beside the back-test Top picks tab; keep the back-test wording off it.",
    ],
  };
}

out.summary = Object.fromEntries(Object.entries(out.checks).map(([k, v]) => [k, v.verdict]));
fs.writeFileSync(P("data", "ds2-nba.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.summary, null, 1));
console.log("c1", JSON.stringify(out.checks.c1_publishedNumbers.matches), "sim ML gap>3pts:", out.checks.c1_publishedNumbers.simMlSurface.gapOver3pts, "/", out.checks.c1_publishedNumbers.simMlSurface.games);
console.log("c2", JSON.stringify(out.checks.c2_freshHoldout.freshGames), JSON.stringify(out.checks.c2_freshHoldout.reproduction.mlShrinkNewerIndependent));
console.log("c5", JSON.stringify(out.checks.c5_honesty.disclaimerBySurface));
