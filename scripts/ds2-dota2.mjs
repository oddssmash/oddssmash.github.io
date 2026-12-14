// ds2-dota2: DOCTOR STRANGE v2 final QA checkpoint, Dota 2 section (independent audit; G:\claude-work\oddssmash\doctor-strange-v2.md).
// Reads the repo, never edits it. Writes only data/ds2-dota2.json and scratch files under DS2_SCRATCH (default
// G:/claude-work/oddssmash/ds2-dota2). No network. Steps:
//  1. runs a patched COPY of scripts/dota2/decide-dota.mjs (ROOT, seed and output path swapped, counted pick rows dumped) with
//     the decider's seed 20261214 (reproducibility + raw rows) and with seed 20261215 (holdout re-score);
//  2. recomputes the headline from the raw rows (own cluster bootstrap + Wilson) and compares decide-dota.json, the page JSON
//     (public-dota2/data and site/dota2/data hitrate.json) and the homepage/app.js field use;
//  3. optional --sandbox <dir>: a built copy of the repo; runs a patched copy of its model.mjs that dumps the back-test counted
//     rows, and compares them row by row with the decider's local rows (same periods);
//  4. fresh-game scan, static leak and honesty greps.
// Run: node scripts/ds2-dota2.mjs [--sandbox G:/claude-work/oddssmash/ds2-dota2/sbB]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCR = process.env.DS2_SCRATCH || "G:/claude-work/oddssmash/ds2-dota2";
const SANDBOX = (() => { const i = process.argv.indexOf("--sandbox"); return i > 0 ? process.argv[i + 1] : null; })();
fs.mkdirSync(SCR, { recursive: true });
const rj = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fb; } };
const rt = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
const iso = (t) => new Date(t * 1000).toISOString();
const r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000), r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const OUT = { meta: { script: "scripts/ds2-dota2.mjs", run: "node scripts/ds2-dota2.mjs --sandbox <built copy>", ranAt: new Date().toISOString(), scratch: SCR, sandbox: SANDBOX }, checks: {} };

// ---------------------------------------------------------------- 1. patched decider copy
const DEC_SRC = rt(path.join(ROOT, "scripts", "dota2", "decide-dota.mjs"));
const patches = [
  ['const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");', "const ROOT = process.env.DS2_ROOT;"],
  ["const SEED = 20261214;", "const SEED = +(process.env.DS2_SEED || 20261214);"],
  ['fs.writeFileSync(path.join(D, "decide-dota.json"), JSON.stringify(OUT, null, 1));', `fs.writeFileSync(process.env.DS2_OUT, JSON.stringify(OUT, null, 1));
{ // DS2 dump: counted rows of the final config + holdout re-score of each winner vs its runner-ups (fresh = after LOCAL_END)
  const rows = counted(FIN.PUB).map((p) => ({ t: p.t, m: p.m, hit: p.hit, q: p.q, st: STF(p), sk: serKey(p), site: !!p.g.site, gid: p.g.id }));
  const X = { cuts: { CUT, CUT_T70, LOCAL_END, W0, W1 }, trimK: OPTF.trimK.k, rows };
  const PF = PERIOD.fresh, pairBoot = (D0) => ({ n: D0.length, d: r4(mean(D0, (r) => r.d)), ci95: boot(D0, (Z) => mean(Z, (r) => r.d), (r) => r.key) });
  const smOf = (name) => { const pt = /\\+tierPlatt$/.test(name), base = name.replace(/\\+tierPlatt$/, ""); return { sm: SMV.find((s) => s.name === base), pt }; };
  { const W = smOf(OUT.seriesModel.olderWinner), A = seriesScore(W.sm, W.pt, CUT, PF), mA = new Map(A.map((r) => [r.key, r.nll]));
    X.seriesModel = OUT.seriesModel.olderRanking.slice(1).map((x) => { const R0 = smOf(x.name), B = seriesScore(R0.sm, R0.pt, CUT, PF); return { winner: OUT.seriesModel.olderWinner, runnerUp: x.name, metric: "winner minus runner-up NLL (lower = winner better)", ...pairBoot(B.map((r) => ({ key: r.key, d: mA.get(r.key) - r.nll }))) }; }); }
  { const LL = (p, y) => -(y ? Math.log(p) : Math.log(1 - p)), wr = (H, kB) => { const R = getReplay(H, kB); return new Map(G.filter((g) => !g.ex && g.t >= FIT0 && PF(g.t)).map((g) => { const o = warmG(R, g); return o ? [g.id, { key: g.ser ? g.ser.key : "g" + g.id, ll: LL(clp(lg(gameLogit(g, o, TBF))), g.rw) }] : null; }).filter(Boolean)); };
    const W = OUT.replay.olderRanking[0], A = wr(W.H, W.kB);
    X.replay = OUT.replay.olderRanking.slice(1).map((x) => { const B = wr(x.H, x.kB), D0 = [...A].filter(([id]) => B.has(id)).map(([id, a]) => ({ key: a.key, d: a.ll - B.get(id).ll })); return { winner: W.name, runnerUp: x.name, metric: "winner minus runner-up game log loss", ...pairBoot(D0) }; }); }
  { const R = getReplay(730, 1), rowsF = (k, fn) => G.filter((g) => !g.ex && g.t >= FIT0 && fn(g.t) && warmG(R, g)).map((g) => ({ key: g.ser ? g.ser.key : "g" + g.id, id: g.id, x: k ? g.formAlt[k] : g.form0, y: g.rw }));
    const score = (k) => { const tr = rowsF(k, (t) => t < CUT), w = fitLR(tr.map((r) => [1, r.x]), tr.map((r) => r.y)); return new Map(rowsF(k, PF).map((r) => { const p = clp(lg(w[0] + w[1] * r.x)); return [r.id, { key: r.key, ll: -(r.y ? Math.log(p) : Math.log(1 - p)) }]; })); };
    const K = { decay0_9perGame: null, "decay0.9perGame": null, hl14d: 14, hl30d: 30 }, W = OUT.formWindow.olderRanking[0], A = score(K[W.name]);
    X.formWindow = OUT.formWindow.olderRanking.slice(1).map((x) => { const B = score(K[x.name]), D0 = [...A].filter(([id]) => B.has(id)).map(([id, a]) => ({ key: a.key, d: a.ll - B.get(id).ll })); return { winner: W.name, runnerUp: x.name, metric: "winner minus runner-up form log loss", ...pairBoot(D0) }; }); }
  { const S = w3rows.filter((r) => PF(r.t)), mk = (c) => S.filter((r) => r[c] != null).map((r) => ({ key: r.g.ser ? r.g.ser.key : "g" + r.g.id, d: (r.w3 - r.y) ** 2 - (r[c] - r.y) ** 2 }));
    X.w3 = [["preDraft", "pre"], ["siteOldDraftLayer", "oldD"]].map(([n, c]) => ({ winner: "W3", runnerUp: n, metric: "winner minus runner-up Brier", ...pairBoot(mk(c)) })); }
  fs.writeFileSync(process.env.DS2_ROWS, JSON.stringify(X)); }`],
];
let patched = DEC_SRC, patchOk = true;
for (const [a, b] of patches) { if (!patched.includes(a)) { patchOk = false; console.log("PATCH MISSING:", a.slice(0, 60)); } patched = patched.replace(a, b); }
const DEC_COPY = path.join(SCR, "decide-dota-ds2.mjs"); fs.writeFileSync(DEC_COPY, patched);
const runDec = (seed) => { const out = path.join(SCR, `decide-${seed}.json`), rows = path.join(SCR, `decide-rows-${seed}.json`);
  const t0 = Date.now(), r = spawnSync(process.execPath, [DEC_COPY], { env: { ...process.env, DS2_ROOT: ROOT, DS2_SEED: String(seed), DS2_OUT: out, DS2_ROWS: rows }, encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) console.log(r.stderr?.slice(-2000));
  return { status: r.status, sec: Math.round((Date.now() - t0) / 1000), J: rj(out), X: rj(rows) }; };
const S14 = runDec(20261214), S15 = runDec(20261215);
const DEC = rj(path.join(ROOT, "data", "dota2", "decide-dota.json"));
console.log(`decider copies: seed 20261214 exit ${S14.status} (${S14.sec}s), seed 20261215 exit ${S15.status} (${S15.sec}s), patch ok ${patchOk}`);

// ---------------------------------------------------------------- helpers: independent stats
const mulberry = (seed) => { let s = seed; return () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
function clusterBoot(rows, seed, B = 2000, key = (r) => r.sk) { const M = new Map(); for (const r of rows) { const k = key(r); (M.get(k) || M.set(k, []).get(k)).push(r); } const C = [...M.values()], rnd = mulberry(seed), v = [];
  for (let b = 0; b < B; b++) { let h = 0, n = 0; for (let i = 0; i < C.length; i++) { const c = C[Math.floor(rnd() * C.length)]; for (const x of c) { h += x.hit; n++; } } v.push(h / n); }
  v.sort((a, b) => a - b); return { lo: r4(v[Math.floor(0.025 * B)]), hi: r4(v[Math.floor(0.975 * B)]), clusters: C.length, seed }; }
const wilson = (h, n) => { const z = 1.96, p = h / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r4(c - w), r4(c + w)]; };
const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- CHECK 1: published numbers
{
  const X = S14.X, C = X?.cuts, rows = X?.rows || [];
  const oos = rows.filter((r) => r.t >= C.CUT_T70 && r.t < C.W1), hits = oos.reduce((a, r) => a + r.hit, 0), ser = new Set(oos.map((r) => r.sk)).size;
  const local = oos.filter((r) => !r.site), site = oos.filter((r) => r.site);
  const byM = Object.fromEntries(["series", "game", "handicap", "maps", "kills"].map((m) => { const S = oos.filter((r) => r.m === m); return [m, `${S.reduce((a, r) => a + r.hit, 0)}/${S.length}`]; }));
  const recomputed = { picks: oos.length, hits, hitRate: r3(hits / oos.length), series: ser, meanStated: r3(oos.reduce((a, r) => a + r.st, 0) / oos.length), clusterBootSeed20261214: clusterBoot(oos, 20261214), clusterBootSeed20261215: clusterBoot(oos, 20261215), wilsonNaive: wilson(hits, oos.length),
    split: { localGames: `${local.reduce((a, r) => a + r.hit, 0)}/${local.length}`, siteGames: `${site.reduce((a, r) => a + r.hit, 0)}/${site.length}` }, byMarket: byM };
  const H = DEC?.finalRecord?.oosAfterT70Cut, hp = rj(path.join(ROOT, "public-dota2", "data", "hitrate.json")), hs = rj(path.join(ROOT, "site", "dota2", "data", "hitrate.json"));
  const pageH = (h) => h?.headline ? { picks: h.headline.picks, hits: h.headline.hits, rate: h.headline.rate, ci95: [h.headline.ci95?.lo, h.headline.ci95?.hi], series: h.headline.series, meanStated: h.headline.meanStated } : null;
  const decH = H ? { picks: H.picks, hits: H.hits, rate: H.hitRate, ci95: H.ci95, series: H.series, meanStated: H.meanStated } : null;
  const recH = { picks: recomputed.picks, hits: recomputed.hits, rate: recomputed.hitRate, ci95: [recomputed.clusterBootSeed20261214.lo, recomputed.clusterBootSeed20261214.hi], series: recomputed.series, meanStated: recomputed.meanStated };
  const home = rt(path.join(ROOT, "web", "home", "index.html")), app = rt(path.join(ROOT, "public-dota2", "app.js"));
  const homeUses = /H\.headline\.hits/.test(home) && /H\.headline\.picks/.test(home), appUses = /H\.hits\}\/\$\{H\.picks\}/.test(app) && /p1\(H\.rate\)/.test(app);
  const homeShown = hp?.headline ? Math.round((hp.headline.hits / hp.headline.picks) * 1000) / 10 : null;
  // the build's own replay (sandbox hitrate.json) vs the decider's local periods
  const loc = (lo) => rows.filter((r) => !r.site && r.t >= lo && r.t <= C.LOCAL_END), f = (S) => `${S.reduce((a, r) => a + r.hit, 0)}/${S.length}`;
  const buildCross = { deciderNewerLocal: f(loc(C.CUT)), deciderNewerCleanLocal: f(loc(C.CUT_T70)), pageSinceCalCut: hp?.sinceCalCut ? `${hp.sinceCalCut.hit}/${hp.sinceCalCut.n}` : null, pageNewer: hp?.newer ? `${hp.newer.hit}/${hp.newer.n}` : null };
  buildCross.match = buildCross.deciderNewerLocal === buildCross.pageSinceCalCut && buildCross.deciderNewerCleanLocal === buildCross.pageNewer;
  const books = fs.existsSync(path.join(ROOT, "data", "dota2", "books.json"));
  OUT.checks.publishedNumbers = { recomputedFromRawRows: recomputed, deciderJson: decH, publicHitrate: pageH(hp), siteHitrate: pageH(hs), homepageRendersHeadlineHitsPicks: homeUses, homepageShows: homeShown != null ? `${homeShown}% (${hp.headline.hits} of ${hp.headline.picks})` : null, appJsRendersHeadline: appUses,
    equal: { rowsVsDecider: deepEq(recH, decH), deciderVsPublic: deepEq(decH, pageH(hp)), publicVsSite: deepEq(pageH(hp), pageH(hs)) }, buildCrossCheck: buildCross,
    priced155: { publicN: hp?.priced155?.n ?? null, booksFile: books, note: hp?.priced155?.note }, pageCountedRules: hp?.countedRules, deciderPickConfig: DEC?.finalConfig?.pickConfig };
}

// ---------------------------------------------------------------- CHECK 2: fresh holdout
{
  const M = rj(path.join(ROOT, "data", "dota2", "matches.json"), { matches: [] }).matches, SS = Object.values(rj(path.join(ROOT, "data", "dota2", "bs2-d10-site-series.json"), {})).filter((s) => !s.error);
  const lastLocal = M.reduce((a, g) => Math.max(a, g.t), 0), siteDates = SS.map((s) => s.date).sort(), lastSite = siteDates.at(-1), deciderEnd = "2026-12-13";
  const after = { localGames: M.filter((g) => g.t >= Date.parse("2026-12-14T00:00:00Z") / 1000).length, siteSeries: SS.filter((s) => s.date >= "2026-12-14").length };
  const X = S15.X, J15 = S15.J;
  const worse = (e) => !!(e.ci95 && e.ci95[0] > 0); // winner minus runner-up loss CI entirely above 0 = winner clearly worse
  const reScore = X ? { seriesModel: X.seriesModel, replay: X.replay, formWindow: X.formWindow, w3: X.w3 } : null;
  if (reScore && X.rows) { // stated chance: winner (per-market Platt, column st) minus none / trim k, paired Brier on counted fresh picks
    const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), L75 = logit(0.75), trim = (q) => (q > 0.75 ? lg(L75 + X.trimK * (logit(Math.min(0.995, q)) - L75)) : q);
    const R = X.rows.filter((r) => r.t > X.cuts.LOCAL_END && r.t < X.cuts.W1), pair = (af, name) => { const D0 = R.map((r) => ({ sk: r.sk, hit: (r.st - r.hit) ** 2 - (af(r) - r.hit) ** 2 })), b = clusterBoot(D0, 20261215);
      return { winner: "perMarketPlatt", runnerUp: name, metric: "winner minus runner-up Brier (counted picks)", n: D0.length, d: r4(D0.reduce((a, x) => a + x.hit, 0) / D0.length), ci95: [b.lo, b.hi] }; };
    reScore.statedChance = [pair((r) => r.q, "none"), pair((r) => trim(r.q), `trimK k=${X.trimK}`)]; }
  const flags = reScore ? Object.entries(reScore).flatMap(([k, L]) => L.filter(worse).map((e) => `${k}: ${e.winner} vs ${e.runnerUp}`)) : null;
  const binary = J15 ? { killsCountedFreshGapCI: J15.killsCounted.fresh.ci95, onePerSeriesFreshAbsGapCappedMinusAllCI: J15.onePerSeries.fresh.ci95, statedChanceFreshBrier: J15.statedChance.confirm.fresh } : null;
  const finalSame = J15 && DEC ? deepEq(J15.finalConfig, DEC.finalConfig) : null;
  // reproduce the decider's newer numbers from the build: see check 1 buildCrossCheck
  OUT.checks.freshHoldout = { lastLocalGame: iso(lastLocal), lastSiteSeries: lastSite, deciderLastDate: deciderEnd, gamesAfterDeciderEnd: after, freshExists: after.localGames + after.siteSeries > 0,
    note: "No game after 2026-12-13 exists locally, so there is no untouched holdout. The decider's own FRESH slice (2026-11-29T21:23Z..2026-12-13, 402 site games) was never used to CHOOSE a winner (choice on OLDER only) but was used in its fallback gate; it is re-scored here with seed 20261215 as the nearest substitute.",
    reScoreFreshSeed20261215: reScore, winnersClearlyWorse: flags, binaryDecisionsFresh: binary, finalConfigSameUnderSeed20261215: finalSame };
}

// ---------------------------------------------------------------- CHECK 4 (part): decider reproducibility
OUT.checks.reproducibility = { deciderRerunSeed20261214EqualsRepoJson: S14.J && DEC ? deepEq(S14.J, DEC) : null };

// ---------------------------------------------------------------- 3. optional sandbox: build back-test rows vs decider rows
if (SANDBOX) {
  const MS = rt(path.join(SANDBOX, "scripts", "dota2", "model.mjs")), anchor = "countPick(BT, (r) => r.sk, (r) => r.qRaw);";
  if (MS.includes(anchor)) {
    const dumpF = path.join(SCR, "build-bt-rows.json").replace(/\\/g, "/");
    fs.writeFileSync(path.join(SANDBOX, "scripts", "dota2", "model-ds2.mjs"), MS.replace(anchor, `${anchor}\nfs.writeFileSync(${JSON.stringify(dumpF)}, JSON.stringify(BT.filter((r) => r.counted).map((r) => ({ t: r.t, m: r.market, hit: r.hit, sk: r.sk, qRaw: r.qRaw, q: r.q }))));`));
    const t0 = Date.now(), r = spawnSync(process.execPath, [path.join(SANDBOX, "scripts", "dota2", "model-ds2.mjs")], { cwd: SANDBOX, env: { ...process.env, DOTA_SKIP_PROFILES: "1" }, encoding: "utf8", maxBuffer: 1 << 26 });
    const BT = rj(dumpF, []), C = S14.X.cuts, dec = S14.X.rows.filter((x) => !x.site);
    const key = (x) => `${x.t}|${x.m}|${x.sk}|${x.hit}`, cmp = (lo) => { const A = BT.filter((x) => x.t >= lo && x.t <= C.LOCAL_END), B = dec.filter((x) => x.t >= lo && x.t <= C.LOCAL_END), ca = new Map(); for (const x of A) ca.set(key(x), (ca.get(key(x)) || 0) + 1);
      let both = 0; for (const x of B) { const k = key(x); if (ca.get(k)) { ca.set(k, ca.get(k) - 1); both++; } }
      const qa = new Map(A.map((x) => [`${x.t}|${x.m}|${x.sk}`, x.qRaw])), dq = B.map((x) => Math.abs((qa.get(`${x.t}|${x.m}|${x.sk}`) ?? NaN) - x.q)).filter(isFinite);
      return { build: `${A.reduce((a, x) => a + x.hit, 0)}/${A.length}`, decider: `${B.reduce((a, x) => a + x.hit, 0)}/${B.length}`, rowsMatched: both, maxAbsCalibratedChanceDiff: dq.length ? r4(Math.max(...dq)) : null }; };
    OUT.checks.buildRowsVsDecider = { exit: r.status, sec: Math.round((Date.now() - t0) / 1000), sinceCalCut: cmp(C.CUT), afterT70Cut: cmp(C.CUT_T70) };
  } else OUT.checks.buildRowsVsDecider = { error: "anchor not found in sandbox model.mjs" };
}

// ---------------------------------------------------------------- 3. leak audit (static evidence: line numbers)
{
  const src = rt(path.join(ROOT, "scripts", "dota2", "model.mjs")).split(/\r?\n/), hitsOf = (re) => src.map((l, i) => (re.test(l) ? i + 1 : 0)).filter(Boolean);
  OUT.checks.leakStatic = { injuryOrDidNotPlay: hitsOf(/\binj\b|isAbs|didNotPlay|!played/), priceRefs: hitsOf(/priceFor|bookFor\(|\.price\b|bookP/), candidatesFunction: hitsOf(/^function candidates/), priceInCandidates: (() => { const a = hitsOf(/^function candidates/)[0], b = src.findIndex((l, i) => i >= a && /^}/.test(l)); return src.slice(a - 1, b + 1).some((l) => /price|book|odds/i.test(l)); })(),
    ctxBeforeUpdate: hitsOf(/g\.ctx = \[ctxOf\(g\.r/), kfBeforeUpdate: hitsOf(/if \(g\.kills && g\.dur > 600 && !g\.ex\) g\.kf = kfOf/), calFitWindow: hitsOf(/inFit = \(t\) => t >= FIT0_T && t < CAL_END/), w3LiveNull: hitsOf(/pDraftA: null, pDraftOld/) };
}

// ---------------------------------------------------------------- 5. honesty (static)
{
  const app = rt(path.join(ROOT, "public-dota2", "app.js")), idx = rt(path.join(ROOT, "public-dota2", "index.html")), home = rt(path.join(ROOT, "web", "home", "index.html"));
  const ctx = (s, re) => [...s.matchAll(re)].map((m) => s.slice(Math.max(0, m.index - 40), m.index + 40).replace(/\s+/g, " "));
  OUT.checks.honestyStatic = { trackRecordMentions: [...ctx(app, /track record/gi), ...ctx(home, /track record/gi)], backTestLabels: (app.match(/back-test/gi) || []).length + (home.match(/back-test/gi) || []).length,
    exactDisclaimerApp: (app.match(/Statistical analysis only, not betting advice/g) || []).length, footerIndex: /Not betting advice/.test(idx), footerClaimsNoBookLines: /Sportsbook odds and lines are not used/.test(idx), appClaimsNoSportsbook: /No sportsbook data is used for Dota 2/.test(app),
    priced155Label: /Only picks priced 1\.55 or more count as priced/.test(app), homeMinPriced: /MIN_PRICED = 20/.test(home), smallSampleLabels: { fewGamesWarn: /too few games in our data/.test(app), basedOnGames: /based on \$\{p\.basedOnGames/.test(app) } };
}
fs.writeFileSync(path.join(ROOT, "data", "ds2-dota2.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify(OUT.checks, null, 1).slice(0, 6000));
