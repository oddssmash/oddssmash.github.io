// bs2-m04-replay: RED-TEAM of (a) "published calls 73.3%" (rc-m3), (b) "cross-region pull cx 0.5-1", (c) the BetBoom RoL region fix,
// (d) a duplicate-series leakage hunt. Lines below up to the marker are a VERBATIM copy of scripts/mlbb/rc-m3.mjs lines 5-116
// (loader, merge, walk-forward replay). Writes data/mlbb/bs2-m04-replay.json only. Run: node scripts/mlbb/bs2-m04-replay.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const PUB = "G:/claude-work/oddssmash/pub";
const WSTART = process.env.WSTART || "2026-09-14", WEND = "2026-12-14";
const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { if (d !== undefined) return d; throw new Error("read " + f); } };
const r5 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1e5) / 1e5);
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const clip = (p) => Math.min(0.999, Math.max(0.001, p));

// ---------------------------------------------------------------- names
const TN = rj(path.join(MD, "team-names.json"), {});
const ALIAS = { "srg.og": "selangor red giants", srg: "selangor red giants", "rakuzan": "rakuzan", "hard grind": "hard grind" };
const key = (n) => { const l = String(n || "").trim().toLowerCase(); const a = ALIAS[l] || (TN[l] ? TN[l].toLowerCase() : l); return a; };
const DISP = new Map(); const seeName = (n) => { const k = key(n); const cur = DISP.get(k); if (!cur || (!/[A-Z]/.test(cur) && /[A-Z]/.test(n))) DISP.set(k, TN[String(n).toLowerCase()] && /[A-Z]/.test(TN[String(n).toLowerCase()]) && !/[A-Z]/.test(n) ? TN[String(n).toLowerCase()] : n); return k; };
const HSHORT = { matilda: "mathilda", paq: "paquito", yss: "yi sun-shin", yi: "yi sun-shin", yz: "yu zhong", yu: "yu zhong", dyr: "dyrroth", kag: "kagura", khu: "khufra", xb: "x.borg", zx: "zhuxin", bea: "beatrix", leo: "leomord", luo: "luo yi", wan: "wanwan", pove: "phoveus", tig: "tigreal", hel: "helcurt", jaw: "jawhead", bal: "balmond", sil: "silvanna", vale: "valentina", valen: "valentina", "wu zetian": "zetian", gatot: "gatotkaca", "popol and kupa": "popol & kupa" }; // same short forms model.mjs expands
const hk = (h) => { const l = String(h || "").trim().toLowerCase(); return HSHORT[l] || l; };

// ---------------------------------------------------------------- load pages
const PAGEKIND = {}; const all = [];
for (const f of fs.readdirSync(path.join(MD, "pages"))) {
  const p = rj(path.join(MD, "pages", f));
  for (const m of p.matches || []) {
    if (!m.done || !m.games?.length || m.walkover || !m.date) continue;
    const season = (m.page || "").split("/").slice(0, -1).join("/").replace(/[\/ ]+/g, "_").replace(/_Regular_Season$|_Group_Stage$/, "");
    all.push({ src: "page", id: m.id, date: m.date, league: m.league, stage: m.stage, bo: m.bo, a: seeName(m.a), b: seeName(m.b), score: m.score, kind: m.league === "BetBoom RoL" ? "cup" : m.kind, evRegion: m.region, season, // BetBoom RoL is an open CIS cup with Turkish teams (FUT, Bushido Wildcats): not their home league
      games: m.games.map((g) => ({ n: g.n, w: g.w, side1: g.side1 || null, h1: (g.h1 || []).map(hk).filter(Boolean), h2: (g.h2 || []).map(hk).filter(Boolean), b1: (g.b1 || []).map(hk).filter(Boolean), b2: (g.b2 || []).map(hk).filter(Boolean) })) });
  }
}
// ---------------------------------------------------------------- load published series (newer, to Dec 13)
const LREG = { "BetBoom RoL": ["CIS", "cup"], MCC: ["CIS", "league"], "MSL MM": ["MM", "league"], "MSL TH": ["TH", "league"], "MPL KH": ["KH", "league"], "MPL ID": ["ID", "league"], "MPL MY": ["MY", "league"], "MPL MENA": ["MENA", "league"], "MPL PH": ["PH", "league"], "MPL SG": ["SG", "league"], "MTC TR": ["TR", "league"], "SURGE EU S3": ["EU", "league"], "Mahar Cup S3": ["MM", "cup"], "GG Fest 2026": ["GGF", "intl"], "GG Fest 2026 Women": ["WOMEN", "women"], "MCT AMER 2026": ["AMER", "intl"], "MCT EA 2026": ["EA", "intl"], "MCT SEA 2026": ["SEA", "intl"] };
const SD = path.join(PUB, "mlbb-series"); const pubS = [];
for (const f of fs.readdirSync(SD)) {
  const s = rj(path.join(SD, f)); const [evRegion, kind] = LREG[s.league] || ["?", "intl"];
  const season = s.id.replace(/_\d+$/, "").replace(/_(Regular_Season|Playoffs|Group_Stage|Play_in|Swiss_Stage|Knockout_Stage|Wildcard|Men_Playoffs|Women_Group_Stage)$/, "");
  pubS.push({ src: "pub", id: s.id, date: s.date, league: s.league, stage: s.stage, bo: s.bo, a: seeName(s.a), b: seeName(s.b), score: s.score, kind, evRegion, season, pSeries: s.pSeries, graded: !!s.graded,
    games: (s.games || []).map((g) => ({ n: g.n, w: g.w, side1: g.side1 || null, pA: g.pA, pre: g.pre, h1: (g.h1 || []).map(hk).filter(Boolean), h2: (g.h2 || []).map(hk).filter(Boolean), b1: (g.b1 || []).map(hk).filter(Boolean), b2: (g.b2 || []).map(hk).filter(Boolean) })) });
}
// ---------------------------------------------------------------- merge + dedupe (date within 36h + same two teams + same game total)
const byPair = new Map(); for (const m of all) { const k = [m.a, m.b].sort().join("~"); (byPair.get(k) || byPair.set(k, []).get(k)).push(m); }
let merged = 0, flipped = 0;
for (const s of pubS) {
  const k = [s.a, s.b].sort().join("~"), cand = (byPair.get(k) || []).find((m) => !m.pub && Math.abs(Date.parse(m.date) - Date.parse(s.date)) < 36 * 3600e3 && m.score[0] + m.score[1] === s.score[0] + s.score[1]);
  if (cand) { merged++; const flip = cand.a !== s.a; if (flip) flipped++; cand.pub = { pSeries: flip ? 1 - s.pSeries : s.pSeries, graded: s.graded, id: s.id, league: s.league, pA: s.games.map((g) => (g.pA == null ? null : flip ? 1 - g.pA : g.pA)), pre: s.games.map((g) => (g.pre == null ? null : flip ? 1 - g.pre : g.pre)) }; cand.league2 = s.league;
    // published draft may exist where page lacks it
    cand.games.forEach((g, i) => { const sg = s.games[i]; if (sg && !g.h1.length && sg.h1.length) { g.h1 = flip ? sg.h2 : sg.h1; g.h2 = flip ? sg.h1 : sg.h2; g.b1 = flip ? sg.b2 : sg.b1; g.b2 = flip ? sg.b1 : sg.b2; } });
  } else { s.pub = { pSeries: s.pSeries, graded: s.graded, id: s.id, league: s.league, pA: s.games.map((g) => g.pA ?? null), pre: s.games.map((g) => g.pre ?? null) }; all.push(s); }
}
const done = all.filter((m) => m.kind !== "women").sort((a, b) => a.date.localeCompare(b.date));
const women = all.filter((m) => m.kind === "women");
const inWin = (m) => m.date >= WSTART && m.date < WEND;

// ---------------------------------------------------------------- team home region: region of most recent league match (else first event region)
const HOME = new Map(); for (const m of done) for (const t of [m.a, m.b]) { if (m.kind === "league") HOME.set(t, m.evRegion); else if (!HOME.has(t)) HOME.set(t, m.kind === "cup" ? m.evRegion : "~" + m.evRegion); }
// "~X" means no home league in data (event region only); treat as its own pseudo-region
const regOf = (t) => HOME.get(t) || "?";
const cleanReg = (r) => String(r).replace(/^~/, "");
// time-varying region (like model.mjs: set at each league match). Computed in replay.

// ---------------------------------------------------------------- rosters (for roster-change reset)
const ROST = {}; for (const f of fs.readdirSync(path.join(MD, "rosters"))) { const r = rj(path.join(MD, "rosters", f)); const kk = f.replace(/\.json$/, ""); ROST[kk] = {}; for (const [t, ps] of Object.entries(r.teams || {})) ROST[kk][key(t)] = ps.filter((x) => !x.sub && x.role).map((x) => String(x.page || x.player).toLowerCase()); }
const lineup = (team, season) => { const R = ROST[season] || ROST[season.replace(/_Regular_Season.*|_Playoffs.*/, "")]; const L = R?.[team]; return L && L.length >= 5 ? L.slice(0, 5) : null; };

// ---------------------------------------------------------------- series math with optional decider shrink
function seriesP(pg, bo, decS = 1, longMul = 1) {
  if (bo === 2) return null;
  if (longMul !== 1 && bo >= 5) pg = lg(logit(clip(pg)) * longMul);
  const need = Math.ceil(bo / 2); const memo = new Map();
  const f = (a, b) => { if (a === need) return 1; if (b === need) return 0; const k = a * 10 + b; if (memo.has(k)) return memo.get(k); const dec = a === need - 1 && b === need - 1 && bo > 1; const p = dec ? 0.5 + decS * (pg - 0.5) : pg; const v = p * f(a + 1, b) + (1 - p) * f(a, b + 1); memo.set(k, v); return v; };
  return f(0, 0);
}
const won = (m) => (m.score[0] > m.score[1] ? 1 : m.score[0] < m.score[1] ? 0 : null);

// ---------------------------------------------------------------- walk-forward replay
const BASE = { k: 0.16, kNew: 1.5, nNew: 6, carry: 1, RC: 0.5, kr: 0.04, regSrc: "intl+cup", regFixed: null, regOff: false, cx: 0.1, wd: 0, side: 0, decS: 1, longMul: 1, fat: 0, newPrior: 0, mom: 0, kIntl: 1, temp: 1 };
const LH = rj(path.join(MD, "learning-history.json"), []); const LHREG = LH.at(-1)?.regions || {};
function replay(P, rec = false) {
  const T = new Map(), REG = {}, H = new Map(); let sideB = 0, sideN = 0; const out = [], gout = [];
  const team = (n, r) => { if (!T.has(n)) T.set(n, { r: P.newPrior, n: 0, season: null, region: r, last: null, lastL: null }); return T.get(n); };
  const regv = (t) => (P.regOff ? 0 : P.regFixed ? (P.regFixed[cleanReg(t.region)] || 0) : REG[t.region] || 0);
  const hst = (x) => { const v = H.get(x); return v ? logit((v.w + 4) / (v.n + 8)) : 0; };
  for (const m of done) {
    const r0 = m.kind === "intl" ? "~" + m.evRegion : m.evRegion, A = team(m.a, r0), B = team(m.b, r0);
    for (const [t, nm] of [[A, m.a], [B, m.b]]) { if (m.kind === "league") { if (t.season && t.season !== m.season) { t.r *= P.carry; const L = lineup(nm, m.season); if (P.RC !== 1 && L && t.lastL && L.filter((x) => t.lastL.includes(x)).length <= 2) t.r *= P.RC; } t.season = m.season; t.region = m.evRegion; const L = lineup(nm, m.season); if (L) t.lastL = L; } }
    const cross = cleanReg(A.region) !== cleanReg(B.region);
    const tms = Date.parse(m.date), fatA = A.last && tms - A.last < 20 * 3600e3 && tms - A.last > 0 ? 1 : 0, fatB = B.last && tms - B.last < 20 * 3600e3 && tms - B.last > 0 ? 1 : 0;
    const d0 = ((A.r + regv(A) - (B.r + regv(B))) * (cross ? P.cx : 1) - P.fat * (fatA - fatB)) * P.temp;
    const pg = lg(d0), pS = seriesP(pg, m.bo, P.decS, P.longMul), y = won(m);
    const warm = A.n >= 4 && B.n >= 4;
    if (rec || inWin(m)) out.push({ m, pg, pS, y, warm, cross, nA: A.n, nB: B.n, rA: A.r + regv(A), rB: B.r + regv(B), regA: A.region, regB: B.region, rawA: A.r, rawB: B.r });
    let prev = 0;
    for (const g of m.games) {
      const yy = g.w === 1 ? 1 : 0; let dd = d0 + P.mom * prev;
      if (P.side && g.side1) dd += (g.side1 === "blue" ? 1 : -1) * (sideN > 50 ? logit(clip((sideB + 20) / (sideN + 40))) : 0) * P.side;
      const hasD = g.h1.length === 5 && g.h2.length === 5;
      if (P.wd && hasD) dd += P.wd * 0.2 * (g.h1.reduce((s, x) => s + hst(x), 0) - g.h2.reduce((s, x) => s + hst(x), 0));
      const p0 = lg(dd), need = Math.ceil(m.bo / 2);
      if (inWin(m)) gout.push({ m, n: g.n, p: p0, y: yy, warm, cross, hasD, side: g.side1, dec: m.bo > 2 && g.n === m.bo });
      const k = P.k * (A.n < P.nNew || B.n < P.nNew ? P.kNew : 1) * (cross ? P.kIntl : 1), err = yy - lg(d0 + 0);
      A.r += k * err; B.r -= k * err;
      const regOK = P.regSrc === "intl" ? m.kind === "intl" : m.kind === "intl" || m.kind === "cup";
      if (!P.regFixed && !P.regOff && regOK && cross && !A.region.startsWith("~") && !B.region.startsWith("~")) { REG[A.region] = (REG[A.region] || 0) + P.kr * err; REG[B.region] = (REG[B.region] || 0) - P.kr * err; }
      if (g.side1) { sideN++; if ((g.side1 === "blue") === (yy === 1)) sideB++; }
      if (hasD) { const DAYS = 120; for (const [hs, w] of [[g.h1, yy], [g.h2, 1 - yy]]) for (const x of hs) { const v = H.get(x) || H.set(x, { n: 0, w: 0 }).get(x); v.n++; v.w += w; } }
      prev = yy ? 1 : -1;
    }
    A.n++; B.n++; A.last = B.last = tms;
  }
  return { T, REG, out, gout };
}
// ================================================================ marker: red-team code below
const ROL_ORIG = new Map(done.map((m) => [m, m.kind]));
const setRoL = (kind) => { for (const m of done) if (m.league === "BetBoom RoL") m.kind = kind || ROL_ORIG.get(m); };
const PERIODS = [["2025-07-01", "2026-01-01", "2025H2"], ["2026-01-01", "2026-07-01", "2026H1"], ["2026-07-01", "2026-09-14", "Jul-Sep13"], ["2026-09-14", "2026-10-18", "winOlder"], ["2026-10-18", "2026-12-14", "winNewer"]];
const per = (m) => (PERIODS.find(([a, b]) => m.date >= a && m.date < b) || [])[2] || null;
const SELW = (x) => x.y != null && x.pS != null && x.warm;
const brierOf = (xs) => (xs.length ? r5(xs.reduce((s, x) => s + (x.pS - x.y) ** 2, 0) / xs.length) : null);
function pairedBoot(a, b, N = 4000, seed0 = 31) { const n = a.length; if (!n) return null; const d = a.map((x, i) => (x.pS - x.y) ** 2 - (b[i].pS - b[i].y) ** 2); let seed = seed0; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const ms = []; for (let k = 0; k < N; k++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(rnd() * n)]; ms.push(s / n); } ms.sort((x, y) => x - y); return { n, meanDiff: r5(d.reduce((s, v) => s + v, 0) / n), ci95: [r5(ms[Math.floor(N * 0.025)]), r5(ms[Math.floor(N * 0.975)])], pFirstBetter: r3(ms.filter((v) => v < 0).length / N) }; }
const F18 = { regSrc: "intl", kr: 0.15 };

// ---- (b) cx sweep by period on cross-region warm series
const cxRes = {}; const runs = {};
for (const [lab, extra] of [["base", {}], ["F18offsets", F18]]) for (const cx of [0.1, 0.3, 0.5, 0.75, 1]) {
  const R = replay({ ...BASE, ...extra, cx }, true); const xs = R.out.filter((x) => SELW(x) && x.cross && per(x.m)); runs[lab + cx] = xs;
  cxRes[`${lab}_cx${cx}`] = Object.fromEntries(PERIODS.map(([, , p]) => { const s = xs.filter((x) => per(x.m) === p); return [p, { n: s.length, brier: brierOf(s) }]; }));
}
const preWin = (lab, cx) => runs[lab + cx].filter((x) => x.m.date < "2026-09-14");
const cxBoot = { F18_cx05_vs_cx1_preWindow: pairedBoot(preWin("F18offsets", 0.5), preWin("F18offsets", 1)), F18_cx05_vs_cx01_preWindow: pairedBoot(preWin("F18offsets", 0.5), preWin("F18offsets", 0.1)), F18_cx1_vs_cx01_preWindow: pairedBoot(preWin("F18offsets", 1), preWin("F18offsets", 0.1)),
  F18_cx05_vs_cx1_window: pairedBoot(runs["F18offsets0.5"].filter((x) => x.m.date >= "2026-09-14"), runs["F18offsets1"].filter((x) => x.m.date >= "2026-09-14")) };
const crossCounts = Object.fromEntries(PERIODS.map(([, , p]) => [p, runs["base0.1"].filter((x) => per(x.m) === p).length]));

// ---- (c) BetBoom RoL fix: cup (shipped) vs league (old reading), base and F18+cx0.5 settings, all warm series and RoL-team series
const rolTeams = new Set(done.filter((m) => m.league === "BetBoom RoL").flatMap((m) => [m.a, m.b]));
const rol = {};
for (const [lab, P] of [["base", BASE], ["shipped_cx05_F18", { ...BASE, ...F18, cx: 0.5 }]]) {
  const res = {};
  for (const kind of [null, "league"]) { setRoL(kind); const R = replay(P, true); const xs = R.out.filter((x) => SELW(x) && per(x.m)); res[kind || "cup(fix)"] = xs; }
  setRoL(null);
  const fix = res["cup(fix)"], old = res.league; const idx = new Map(old.map((x) => [x.m, x])); const pairsF = [], pairsO = []; for (const x of fix) { const o = idx.get(x.m); if (o) { pairsF.push(x); pairsO.push(o); } }
  const sub = (f) => [pairsF.filter(f), pairsO.filter(f)];
  rol[lab] = Object.fromEntries([["all", () => true], ...PERIODS.map(([, , p]) => [p, (x) => per(x.m) === p]), ["rolTeamSeries_all", (x) => rolTeams.has(x.m.a) || rolTeams.has(x.m.b)], ["rolTeamSeries_window", (x) => (rolTeams.has(x.m.a) || rolTeams.has(x.m.b)) && x.m.date >= "2026-09-14"], ["rolTeamSeries_preWindow", (x) => (rolTeams.has(x.m.a) || rolTeams.has(x.m.b)) && x.m.date < "2026-09-14"]].map(([k, f]) => { const [a, b] = sub(f); return [k, { n: a.length, brierFix: brierOf(a), brierOld: brierOf(b), boot: pairedBoot(a, b) }]; }));
}

// ---- (a) published calls: graded, window, non-draw (same filter as rc-m3 incl. women), split by the params' chosen-on date
const R0 = replay(BASE, true), Rs = replay({ ...BASE, ...F18, cx: 0.5 }, true);
const repB = new Map(R0.out.map((x) => [x.m, x])), repS = new Map(Rs.out.map((x) => [x.m, x]));
const pubRows = done.concat(women).filter((m) => m.pub && inWin(m) && m.pub.graded).map((m) => ({ m, p: m.pub.pSeries, y: won(m) })).filter((x) => x.y != null && x.p != null);
const hitOf = (xs, f) => (xs.length ? r3(xs.filter((x) => (f(x) >= 0.5) === (x.y === 1)).length / xs.length) : null);
const prior = new Map(); { const W = new Map(); for (const m of done.concat(women).sort((a, b) => a.date.localeCompare(b.date))) { const ga = W.get(m.a) || [0, 0], gb = W.get(m.b) || [0, 0]; prior.set(m, (ga[0] + 1) / (ga[1] + 2) - (gb[0] + 1) / (gb[1] + 2)); const y = won(m); if (y != null) { W.set(m.a, [ga[0] + y, ga[1] + 1]); W.set(m.b, [gb[0] + 1 - y, gb[1] + 1]); } } }
const gradeSet = (xs) => ({ n: xs.length, published: hitOf(xs, (x) => x.p), publishedMeanFav: xs.length ? r3(xs.reduce((s, x) => s + Math.max(x.p, 1 - x.p), 0) / xs.length) : null,
  baseEloReplay: hitOf(xs.filter((x) => repB.get(x.m)?.pS != null), (x) => repB.get(x.m).pS), shippedLikeReplay: hitOf(xs.filter((x) => repS.get(x.m)?.pS != null), (x) => repS.get(x.m).pS), naivePriorSeriesWinPct: hitOf(xs, (x) => 0.5 + prior.get(x.m) / 2),
  discordant: (() => { const ok = (x, p) => (p >= 0.5) === (x.y === 1); const d = (g) => { let pw = 0, bw = 0; for (const x of xs) { const q = g(x); if (q == null) continue; const a = ok(x, x.p), b = ok(x, q); if (a && !b) pw++; if (b && !a) bw++; } return { publishedOnlyRight: pw, otherOnlyRight: bw }; }; return { vsBaseElo: d((x) => repB.get(x.m)?.pS ?? null), vsNaive: d((x) => 0.5 + prior.get(x.m) / 2) }; })(),
  agreePublishedVsBase: xs.length ? r3(xs.filter((x) => repB.get(x.m)?.pS != null && (x.p >= 0.5) === (repB.get(x.m).pS >= 0.5)).length / xs.length) : null });
const FROZEN_CUT = "2026-10-16T05:00:00.000Z"; // frozen-params.json chosenOn
const published = { all: gradeSet(pubRows), beforeFrozenCut_inSampleForParams: gradeSet(pubRows.filter((x) => x.m.date < FROZEN_CUT)), afterFrozenCut: gradeSet(pubRows.filter((x) => x.m.date >= FROZEN_CUT)),
  afterRcM3Cut_2026_10_18: gradeSet(pubRows.filter((x) => x.m.date >= "2026-10-18")), byMonth: Object.fromEntries(["2026-09", "2026-10", "2026-11", "2026-12"].map((mo) => [mo, gradeSet(pubRows.filter((x) => x.m.date.slice(0, 7) === mo))])),
  cross: gradeSet(pubRows.filter((x) => x.m.cross || cleanReg(regOf(x.m.a)) !== cleanReg(regOf(x.m.b)))), domestic: gradeSet(pubRows.filter((x) => !(cleanReg(regOf(x.m.a)) !== cleanReg(regOf(x.m.b))))),
  pretipForwardRecord: (() => { const PT = rj(path.join(MD, "pretip.json"), { matches: {} }); const xs = Object.values(PT.matches); return { savedBeforeMatch: xs.length, graded: xs.filter((x) => x.score).length, right: xs.filter((x) => x.right).length, started: PT.started }; })(),
  note: "pub series pSeries/graded are rewritten each build by model.mjs (results line ~939-946: pSeries from the replay with CURRENT params, graded = both teams 4+ series), so the window grade is a back-test, not a pre-match ledger" };

// ---- (d) leakage hunt: duplicate series (same unordered pair, within 48h) in the merged list
const dups = []; { const byP = new Map(); for (const m of done) { const k = [m.a, m.b].sort().join("~"); const xs = byP.get(k) || []; for (const o of xs) if (Math.abs(Date.parse(m.date) - Date.parse(o.date)) < 48 * 3600e3) dups.push({ a: o.id, b: m.id, srcA: o.src, srcB: m.src, dateA: o.date, dateB: m.date, scoreA: o.score.join("-"), scoreB: m.score.join("-"), leagueA: o.league, leagueB: m.league, inWindow: inWin(m) }); xs.push(m); byP.set(k, xs); } }
// near-duplicates under name mismatch: same date (+-36h), same score, same league, one team key equal
const near = []; { const byL = new Map(); for (const m of done.filter(inWin)) { const k = m.league; const xs = byL.get(k) || []; for (const o of xs) if (o.src !== m.src && Math.abs(Date.parse(m.date) - Date.parse(o.date)) < 36 * 3600e3 && (o.a === m.a || o.b === m.b || o.a === m.b || o.b === m.a) && !(new Set([o.a, o.b, m.a, m.b]).size === 2)) { const sameTot = o.score[0] + o.score[1] === m.score[0] + m.score[1]; if (sameTot) near.push({ a: o.id, b: m.id, teamsA: [o.a, o.b], teamsB: [m.a, m.b], score: [o.score.join("-"), m.score.join("-")] }); } xs.push(m); byL.set(k, xs); } }
const leakage = { sameTeamsWithin48h: dups.length, sameTeamsWithin48hInWindow: dups.filter((d) => d.inWindow).length, crossSourceSameTeams48h: dups.filter((d) => d.srcA !== d.srcB).length, examples: dups.filter((d) => d.inWindow).slice(0, 12), nameMismatchNearDups: near.length, nearExamples: near.slice(0, 12) };

const OUT = { generated: "bs2-m04-replay " + new Date().toISOString(), command: "node scripts/mlbb/bs2-m04-replay.mjs", dataStart: done[0].date, crossCounts, cx: cxRes, cxBoot, rol, published, leakage };
fs.writeFileSync(path.join(MD, "bs2-m04-replay.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify(OUT, null, 1).slice(0, 20000));
