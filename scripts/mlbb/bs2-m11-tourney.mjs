// bs2-m11-tourney: brainstormer 11, TOURNAMENT ANALYST lens. Reverse-check of the final MLBB rules on international events,
// regional playoffs and regular seasons, plus Doctor Strange tests of tournament adjustments (playoff / intl favourite
// scale, Bo5/Bo7 scale, host-region bonus, cross-region shrink + SEA tier bonus) chosen on older data, confirmed on newer.
//
// Replay: imports the generated read-only replay module scripts/mlbb/bs2-m10-core.mjs (model.mjs final rules, every write
// off, newest published series injected from G:/claude-work/oddssmash/pub/mlbb-series). Published-data coverage is read
// from G:/claude-work/oddssmash/bs2-m11/pub (results.json, history.json, meta.json, m8.json fetched from
// https://oddssmash.github.io/mlbb/data/). No prices. No randomness except a seeded bootstrap (seed 11).
// Writes only data/mlbb/bs2-m11-tourney.json. Run: node scripts/mlbb/bs2-m11-tourney.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
const SCR = "G:/claude-work/oddssmash/bs2-m11", PUB = path.join(SCR, "pub");
fs.mkdirSync(path.join(SCR, "core-out"), { recursive: true });
process.env.MLBB_OUT = path.join(SCR, "core-out");
process.env.MLBB_CUT = process.env.MLBB_CUT || "2026-10-16T05:00:00.000Z";
const t0 = Date.now();
const M = await import(pathToFileURL(path.join(HERE, "bs2-m10-core.mjs")).href);
const { R, P, CUT, widen, GAMEX, series, lg, logit } = M;
const rd = (f) => JSON.parse(fs.readFileSync(path.join(PUB, f), "utf8"));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const clip = (p) => Math.min(0.999, Math.max(0.001, p));
const SPLIT = CUT; // choose on series before the cut, confirm on series after it

// ---------------------------------------------------------------- categories
const isPO = (st) => /playoff|knockout|play-in|final|bracket/i.test(st || "");
const cat = (m) => (m.kind === "intl" ? "intl" : isPO(m.stage) ? "playoff" : "regular");
const SEAMAIN = new Set(["PH", "ID", "MY"]), SEA2 = new Set(["KH", "SG", "MM", "TH", "VN", "LA"]);
const tier = (r) => (SEAMAIN.has(r) ? "SEAmain" : SEA2.has(r) || r === "SEA" ? "SEA2" : r === "INTL" || !r ? "unknown" : "nonSEA"); // "SEA" = MCT SEA-only team with no league data
// hosts: M8 group stage Bangkok (published m8.json). M7 Jakarta and MSC 2026 Riyadh are NOT in our published data
// (general knowledge, flagged); MCT SEA 2026 host is not in our published data.
const HOST = { M7: "ID", "MSC 2026": "MENA" };

// ---------------------------------------------------------------- one row per decided, warm series
const rows = [];
for (const x of R.log) {
  const m = x.m; if (!x.warm || !m.score || m.score[0] === m.score[1] || !m.date || m.date < "2024-01-01") continue;
  const y = m.score[0] > m.score[1] ? 1 : 0;
  const g1 = m.games?.find((g) => g.n === 1) || m.games?.[0], gx = g1 && GAMEX.get(g1);
  const games = (m.games || []).map((g) => { const q = GAMEX.get(g); return q && (g.w === 1 || g.w === 2) ? { p: lg(q.pre), y: g.w === 1 ? 1 : 0 } : null; }).filter(Boolean);
  rows.push({ id: m.id, date: m.date, league: m.league, stage: m.stage, bo: m.bo, cat: cat(m), po: isPO(m.stage), cross: !!x.cross, regA: x.regA, regB: x.regB, A: x.A, B: x.B, pg: clip(x.pg), pS: x.pS, y, g1: gx && (g1.w === 1 || g1.w === 2) ? { p: lg(gx.pre), y: g1.w === 1 ? 1 : 0 } : null, games, older: m.date < SPLIT, fresh: !!m.bs2fresh });
}
// series chance from an adjusted game logit (identity when adj = 0, scale = 1 reproduces the model's pS up to widen)
const sw = (r, scale = 1, add = 0) => widen(scale === 1 && add === 0 ? r.pS : series(lg(scale * logit(r.pg) + add), r.bo).win);
function grade(xs, f = (r) => sw(r)) {
  if (!xs.length) return { n: 0 };
  let b = 0, hit = 0, said = 0, pk = 0, pkH = 0, pkSaid = 0;
  for (const r of xs) { const p = f(r), fav = Math.max(p, 1 - p), h = (p >= 0.5) === (r.y === 1); b += (p - r.y) ** 2; hit += h; said += fav; if (fav >= 0.65) { pk++; pkH += h; pkSaid += fav; } }
  const gm = xs.flatMap((r) => r.games), g1 = xs.map((r) => r.g1).filter(Boolean);
  return { n: xs.length, brier: r3(b / xs.length), hit: r3(hit / xs.length), said: r3(said / xs.length), picks65: { n: pk, hit: pk ? r3(pkH / pk) : null, said: pk ? r3(pkSaid / pk) : null },
    games: { n: gm.length, brier: gm.length ? r3(gm.reduce((a, g) => a + (g.p - g.y) ** 2, 0) / gm.length) : null, hit: gm.length ? r3(gm.filter((g) => (g.p >= 0.5) === (g.y === 1)).length / gm.length) : null },
    g1: { n: g1.length, hit: g1.length ? r3(g1.filter((g) => (g.p >= 0.5) === (g.y === 1)).length / g1.length) : null } };
}
const NEWEST = (r) => r.date >= "2026-08-14";

// ---------------------------------------------------------------- 1. grading by category
const g1 = {};
for (const c of ["intl", "playoff", "regular"]) g1[c] = { all: grade(rows.filter((r) => r.cat === c)), older: grade(rows.filter((r) => r.cat === c && r.older)), newer: grade(rows.filter((r) => r.cat === c && !r.older)), since0814: grade(rows.filter((r) => r.cat === c && NEWEST(r))) };
g1.intlCross = { all: grade(rows.filter((r) => r.cat === "intl" && r.cross)), since0814: grade(rows.filter((r) => r.cat === "intl" && r.cross && NEWEST(r))) };
const byEvent = {};
for (const r of rows.filter(NEWEST)) (byEvent[r.league + " | " + (r.cat === "intl" ? "intl" : r.po ? "playoffs" : "regular")] ||= []).push(r);
const events = Object.fromEntries(Object.entries(byEvent).sort().map(([k, xs]) => [k, grade(xs)]));
const byBo = Object.fromEntries([1, 3, 5, 7].map((bo) => [`bo${bo}`, { all: grade(rows.filter((r) => r.bo === bo)), playoff: grade(rows.filter((r) => r.bo === bo && r.cat !== "regular")) }]));

// ---------------------------------------------------------------- 2. adjustments (Doctor Strange: all variants, choose older, confirm newer)
const SC = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4];
function family(name, sel, variants, apply) {
  const O = rows.filter((r) => r.older && sel(r)), N = rows.filter((r) => !r.older && sel(r)), F = rows.filter((r) => r.fresh && sel(r));
  const res = variants.map((v) => ({ v, older: grade(O, (r) => apply(r, v)), newer: grade(N, (r) => apply(r, v)), fresh: grade(F, (r) => apply(r, v)) }));
  res.sort((a, b) => (a.older.brier ?? 9) - (b.older.brier ?? 9));
  const base = res.find((x) => JSON.stringify(x.v) === JSON.stringify(variants[0]));
  const best = res[0];
  return { name, nOlder: O.length, nNewer: N.length, nFresh: F.length, base: base && { v: base.v, older: base.older.brier, newer: base.newer.brier, fresh: base.fresh.brier },
    best: { v: best.v, older: best.older.brier, newer: best.newer.brier, fresh: best.fresh.brier, newerHit: best.newer.hit, baseNewerHit: base.newer.hit },
    confirmed: best.newer.n > 0 && best.newer.brier < base.newer.brier && JSON.stringify(best.v) !== JSON.stringify(base.v),
    runnersUp: res.slice(1, 4).map((x) => ({ v: x.v, older: x.older.brier, newer: x.newer.brier })), bestOnNewer: [...res].sort((a, b) => (a.newer.brier ?? 9) - (b.newer.brier ?? 9))[0].v };
}
const scaleV = [1, ...SC.filter((s) => s !== 1)];
const fams = {
  A_playoff_scale: family("domestic playoff favourite scale on game logit", (r) => r.cat === "playoff", scaleV, (r, s) => sw(r, s)),
  B_intl_scale: family("international favourite scale", (r) => r.cat === "intl", scaleV, (r, s) => sw(r, s)),
  B2_intl_knockout_scale: family("international knockout/playoff stage only", (r) => r.cat === "intl" && r.po, scaleV, (r, s) => sw(r, s)),
  C_bo5_scale: family("Bo5 scale (all categories)", (r) => r.bo === 5, scaleV, (r, s) => sw(r, s)),
  C_bo7_scale: family("Bo7 scale (all categories)", (r) => r.bo === 7, scaleV, (r, s) => sw(r, s)),
  C_bo3_playoff_scale: family("Bo3 in playoffs/intl", (r) => r.bo === 3 && r.cat !== "regular", scaleV, (r, s) => sw(r, s)),
  D_all_nonregular_scale: family("playoffs + intl pooled", (r) => r.cat !== "regular", scaleV, (r, s) => sw(r, s)),
};
// host bonus: older = M7 + MSC (hosts from general knowledge, flagged); MCT SEA host unknown in our data -> scan only
const hostRows = rows.filter((r) => HOST[r.league] && (r.regA === HOST[r.league]) !== (r.regB === HOST[r.league]));
const hostAdd = (r, h) => sw(r, 1, r.regA === HOST[r.league] ? h : -h);
const HV = [0, -0.3, -0.15, 0.15, 0.3, 0.45, 0.6];
const hostFam = { n: hostRows.length, record: hostRows.map((r) => ({ id: r.id, host: r.regA === HOST[r.league] ? r.A : r.B, hostWon: (r.regA === HOST[r.league]) === (r.y === 1), pHost: r3(r.regA === HOST[r.league] ? sw(r) : 1 - sw(r)) })), variants: HV.map((h) => ({ h, brier: grade(hostRows, (r) => hostAdd(r, h)).brier })) };
hostFam.hostWins = hostFam.record.filter((x) => x.hostWon).length; hostFam.expectedWins = r3(hostFam.record.reduce((a, x) => a + x.pHost, 0));
const seaRows = rows.filter((r) => r.league === "MCT SEA 2026");
const seaRegions = [...new Set(seaRows.flatMap((r) => [r.regA, r.regB]))];
const mctHostScan = seaRegions.map((H) => { const xs = seaRows.filter((r) => (r.regA === H) !== (r.regB === H)); return { H, n: xs.length, wins: xs.filter((r) => (r.regA === H) === (r.y === 1)).length, expected: r3(xs.reduce((a, r) => a + (r.regA === H ? sw(r) : 1 - sw(r)), 0)) }; });

// ---------------------------------------------------------------- 3. SEA vs rest; cross-region settings on M7 + MSC (choose) -> MCT SEA + newer intl (confirm)
const xr = rows.filter((r) => r.cat === "intl" && r.cross && r.regA && r.regB && r.regA !== "INTL" && r.regB !== "INTL");
const XO = xr.filter((r) => r.league === "M7" || r.league === "MSC 2026"), XS = xr.filter((r) => r.league === "MCT SEA 2026"), XN = xr.filter((r) => !r.older && r.league !== "MCT SEA 2026");
const tierEdge = (r, bSea, bMain) => { const tA = tier(r.regA), tB = tier(r.regB), v = (t) => (t === "SEAmain" ? bSea + bMain : t === "SEA2" ? bSea : 0); return v(tA) - v(tB); };
const xv = []; for (const s of [1, 0, 0.25, 0.5, 0.75, 1.25, 1.5]) for (const bSea of [0, -0.3, -0.15, 0.15, 0.3, 0.5]) for (const bMain of [0, -0.3, -0.15, 0.15, 0.3, 0.5]) xv.push({ s, bSea, bMain });
const xf = (r, v) => sw(r, v.s, tierEdge(r, v.bSea, v.bMain));
const xres = xv.map((v) => ({ v, older: grade(XO, (r) => xf(r, v)), sea: grade(XS, (r) => xf(r, v)), newer: grade(XN, (r) => xf(r, v)) })).sort((a, b) => a.older.brier - b.older.brier);
const xbase = xres.find((x) => x.v.s === 1 && x.v.bSea === 0 && x.v.bMain === 0);
const tierRec = (xs) => { const o = {}; for (const r of xs) { for (const [t, me, won, p] of [[tier(r.regA), r.regA, r.y === 1, sw(r)], [tier(r.regB), r.regB, r.y === 0, 1 - sw(r)]]) { const k = t + ":" + me; (o[k] ||= { series: 0, wins: 0, expected: 0 }); o[k].series++; o[k].wins += won; o[k].expected += p; } } for (const v of Object.values(o)) v.expected = r3(v.expected); return o; };
const tierPair = (xs) => { const o = {}; for (const r of xs) { const a = tier(r.regA), b = tier(r.regB); if (a === b) continue; const [hi, lo] = [a, b].sort(); const k = hi + " v " + lo, hiWon = (a === hi) === (r.y === 1), pHi = a === hi ? sw(r) : 1 - sw(r); (o[k] ||= { n: 0, firstWins: 0, firstExpected: 0 }); o[k].n++; o[k].firstWins += hiWon; o[k].firstExpected += pHi; } for (const v of Object.values(o)) v.firstExpected = r3(v.firstExpected); return o; };
// seeded bootstrap of the chosen cross setting's Brier gain on MCT SEA (seed 11)
let seed = 11; const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const boot = (xs, f1, f0, B = 2000) => { if (!xs.length) return null; const d = xs.map((r) => (f0(r) - r.y) ** 2 - (f1(r) - r.y) ** 2), out = []; for (let b = 0; b < B; b++) { let s = 0; for (let i = 0; i < d.length; i++) s += d[Math.floor(rnd() * d.length)]; out.push(s / d.length); } out.sort((a, b) => a - b); return { meanGain: r3(d.reduce((a, v) => a + v, 0) / d.length), lo95: r3(out[Math.floor(0.025 * B)]), hi95: r3(out[Math.floor(0.975 * B)]), pGainPositive: r3(out.filter((v) => v > 0).length / B) }; };
const xBest = xres[0];
// every decided series of the newest SEA events, cold-start included (warm flag shown), with tiers
const evAll = (lgName) => R.log.filter((x) => x.m.league === lgName && x.m.score && x.m.score[0] !== x.m.score[1]).map((x) => { const y = x.m.score[0] > x.m.score[1] ? 1 : 0, p = widen(x.pS); return { id: x.m.id, stage: x.m.stage, bo: x.m.bo, A: x.A, regA: x.regA, B: x.B, regB: x.regB, score: x.m.score.join("-"), pA: r3(p), favWon: (p >= 0.5) === (y === 1), warm: !!x.warm, nA: x.nA, nB: x.nB }; });
const evSum = (xs) => { const reg = {}; for (const s of xs) for (const [t, r, won] of [[s.A, s.regA, s.score[0] > s.score[2]], [s.B, s.regB, s.score[2] > s.score[0]]]) { const k = tier(r) + ":" + r; (reg[k] ||= { series: 0, wins: 0, teams: new Set() }); reg[k].series++; reg[k].wins += won; reg[k].teams.add(t); } for (const v of Object.values(reg)) v.teams = [...v.teams]; return { n: xs.length, warm: xs.filter((s) => s.warm).length, favWon: xs.filter((s) => s.favWon).length, byRegion: reg }; };
const mctAll = evAll("MCT SEA 2026"), maharAll = evAll("Mahar Cup S3"), ggfAll = evAll("GG Fest 2026");
const cross = {
  m01PreWindowDiagnostic: (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "mlbb", "bs2-m01-hier-region.json"), "utf8")).chosen.preWindowDiagnostic; } catch { return null; } })(),
  nOlderM7MSC: XO.length, nMCTSEA: XS.length, nNewerOtherIntl: XN.length, mctSeaRegions: seaRegions,
  base: { v: xbase.v, olderM7MSC: xbase.older, mctSea: xbase.sea, newerOther: xbase.newer },
  best: { v: xBest.v, olderBrier: xBest.older.brier, mctSeaBrier: xBest.sea.brier, newerOtherBrier: xBest.newer.brier, mctSeaHit: xBest.sea.hit },
  runnersUp: xres.slice(1, 6).map((x) => ({ v: x.v, older: x.older.brier, mctSea: x.sea.brier, newerOther: x.newer.brier })),
  allVariants: xres.map((x) => [x.v.s, x.v.bSea, x.v.bMain, x.older.brier, x.sea.brier, x.newer.brier]), allVariantsCols: "s,bSea,bMain,olderM7MSC,mctSea,newerOtherIntlCross",
  bestOnMctSea: [...xres].sort((a, b) => a.sea.brier - b.sea.brier).slice(0, 3).map((x) => ({ v: x.v, older: x.older.brier, mctSea: x.sea.brier })),
  bootMctSea: boot(XS, (r) => xf(r, xBest.v), (r) => sw(r)),
  bootNewerAllIntlCross: boot([...XS, ...XN], (r) => xf(r, xBest.v), (r) => sw(r)),
  tierRecordM7MSC: tierPair(XO), tierRecordNewerIntl: tierPair([...XS, ...XN]),
  regionRecordMctSea: tierRec(seaRows), regionRecordM7MSC: tierRec(XO),
  mctSeaAllSeries: { summary: evSum(mctAll), series: mctAll }, maharAllSeries: { summary: evSum(maharAll), series: maharAll }, ggFestAllSeries: { summary: evSum(ggfAll), series: ggfAll },
};

// ---------------------------------------------------------------- 4. coverage of published data
const H = rd("history.json"), RS = rd("results.json"), META = rd("meta.json"), M8 = rd("m8.json");
const cov = {}; for (const s of H) { const k = s[2] + " | " + s[3]; const c = (cov[k] ||= { n: 0, first: null, last: null, noDate: 0 }); c.n++; if (!s[1]) { c.noDate++; continue; } if (!c.first || s[1] < c.first) c.first = s[1].slice(0, 10); if (!c.last || s[1] > c.last) c.last = s[1].slice(0, 10); }
const leaguesSeen = new Set(H.map((s) => s[2]));
const pubFiles = new Set(fs.readdirSync("G:/claude-work/oddssmash/pub/mlbb-series").map((f) => f.replace(/\.json$/, "")));
const coverage = {
  historySeries: H.length, resultsSeries: RS.length, resultsInLocalSeriesCopy: RS.filter((s) => pubFiles.has(s.id)).length,
  metaLeaguesWithNoSeries: META.leagues.filter((l) => !leaguesSeen.has(l)),
  byLeagueStage: Object.fromEntries(Object.entries(cov).sort()),
  seaGames: H.filter((s) => /sea ?games|southeast asian games/i.test(s[2] + s[3] + s[0])).length,
  m8Teams: (M8.main || []).map((t) => ({ team: t.team, via: t.via, region: t.region, inData: t.inData })),
  replayedSeries: R.log.length, replayedFresh: R.log.filter((x) => x.m.bs2fresh).length,
};

const out = { built: new Date().toISOString(), command: "node scripts/mlbb/bs2-m11-tourney.mjs", runtimeSec: r3((Date.now() - t0) / 1000), P, split: SPLIT, rule: "grades use model.mjs widened series chance (SW), pre-draft game chance, picks at fav >= 0.65; variants ranked by older (pre-cut) series Brier, confirmed on post-cut; no prices",
  nRows: rows.length, grading: g1, eventsSince0814: events, byBo, adjustments: fams, host: { assumed: HOST, note: "M7/MSC hosts not in published data (general knowledge); MCT SEA 2026 host not in published data", ...hostFam, mctSeaRegionScan: mctHostScan }, cross, coverage };
const OUTF = path.join(ROOT, "data", "mlbb", "bs2-m11-tourney.json");
fs.writeFileSync(OUTF, JSON.stringify(out, null, 1));
console.log("rows", rows.length, "runtime", out.runtimeSec);
for (const [c, v] of Object.entries(g1)) console.log("GRADE", c, JSON.stringify(v));
for (const [k, v] of Object.entries(events)) console.log("EVENT", k.padEnd(38), JSON.stringify(v));
for (const [k, v] of Object.entries(byBo)) console.log("BO", k, JSON.stringify(v));
for (const [k, v] of Object.entries(fams)) console.log("ADJ", k, JSON.stringify(v));
console.log("HOST", JSON.stringify({ n: hostFam.n, hostWins: hostFam.hostWins, exp: hostFam.expectedWins, variants: hostFam.variants, scan: mctHostScan }));
console.log("CROSS", JSON.stringify(cross, null, 0));
console.log("COVERAGE", JSON.stringify({ ...coverage, byLeagueStage: undefined }));
console.log("wrote", OUTF);
