// rc-m3: MLBB reverse-check M3 - series-by-series replay of pro MLBB inside the owner window (default 2026-09-14..2026-12-13),
// grading our published calls, cross-region error, a walk-forward rating model with 15+ fixes (chosen on older 60%,
// judged on newer 40%), and an M8 team table. Read-only on existing data; writes data/mlbb/rc-m3.json only.
// Run: node scripts/mlbb/rc-m3.mjs   (env WSTART=2026-08-14 to widen the window to the owner maximum)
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
// hero table decay: approximate by resetting counts older than window warm-up is skipped; the draft layer here is a plain pooled hero win rate (a weak test of the idea)

// ---------------------------------------------------------------- metrics
const SEL = (x) => x.y != null && x.pS != null;
const winS = replay(BASE).out.filter(SEL).sort((a, b) => a.m.date.localeCompare(b.m.date));
const cutDate = winS[Math.floor(winS.length * 0.6)].m.date; // older 60% < cutDate <= newer 40%
const brier = (xs, f = (x) => x.pS) => xs.length ? xs.reduce((s, x) => s + (f(x) - x.y) ** 2, 0) / xs.length : null;
const ll = (xs, f = (x) => x.pS) => xs.length ? xs.reduce((s, x) => s - Math.log(clip(x.y ? f(x) : 1 - f(x))), 0) / xs.length : null;
const acc = (xs, f = (x) => x.pS) => xs.length ? xs.filter((x) => (f(x) >= 0.5) === (x.y === 1)).length / xs.length : null;
function evalP(P) {
  const R = replay(P); const s = R.out.filter(SEL), g = R.gout;
  const old = s.filter((x) => x.m.date < cutDate), nw = s.filter((x) => x.m.date >= cutDate), gold = g.filter((x) => x.m.date < cutDate), gnw = g.filter((x) => x.m.date >= cutDate);
  const gb = (xs) => brier(xs, (x) => x.p);
  return { R, s, old, nw, sOld: brier(old), sNew: brier(nw), sAll: brier(s), llNew: ll(nw), accNew: acc(nw), gOld: gb(gold), gNew: gb(gnw), gOldD: gb(gold.filter((x) => x.hasD)), gNewD: gb(gnw.filter((x) => x.hasD)), gOldS: gb(gold.filter((x) => x.side)), gNewS: gb(gnw.filter((x) => x.side)), gOldDec: gb(gold.filter((x) => x.dec)), gNewDec: gb(gnw.filter((x) => x.dec)), crossNew: brier(nw.filter((x) => x.cross)), crossOld: brier(old.filter((x) => x.cross)), gn: [gold.length, gnw.length] };
}
// paired bootstrap of newer-period Brier difference (fix - base), deterministic RNG
function boot(a, b, f = (x) => x.pS, N = 2000) { let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const n = Math.min(a.length, b.length), d = []; for (let i = 0; i < n; i++) d.push((f(a[i]) - a[i].y) ** 2 - (f(b[i]) - b[i].y) ** 2); const ms = []; for (let k = 0; k < N; k++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(rnd() * n)]; ms.push(s / n); } ms.sort((x, y) => x - y); return { mean: r5(d.reduce((s, v) => s + v, 0) / n), lo90: r5(ms[Math.floor(N * 0.05)]), hi90: r5(ms[Math.floor(N * 0.95)]), pBetter: r3(ms.filter((v) => v < 0).length / N) }; }

const base = evalP(BASE);
const FAM = [
  { id: "F01 cross-region pull (cx)", metric: "series", vals: [0.2, 0.3, 0.5, 0.75, 1].map((cx) => ({ cx })) },
  { id: "F02 region offsets from international (MCT/GG/M-series) only, kr", metric: "series", vals: [0.02, 0.04, 0.08, 0.15].map((kr) => ({ regSrc: "intl", kr })) },
  { id: "F03 region offsets frozen at learning-history values", metric: "series", vals: [{ regFixed: LHREG }, { regFixed: LHREG, cx: 0.3 }, { regFixed: LHREG, cx: 1 }] },
  { id: "F04 no region offsets", metric: "series", vals: [{ regOff: true }, { regOff: true, cx: 0.3 }] },
  { id: "F05 faster/slower updates (k)", metric: "series", vals: [0.08, 0.1, 0.24, 0.32].map((k) => ({ k })) },
  { id: "F06 new-team boost (k x for first n series)", metric: "series", vals: [{ kNew: 2, nNew: 10 }, { kNew: 3, nNew: 10 }, { kNew: 1, nNew: 6 }] },
  { id: "F07 roster-change reset (RC, <=2 of 5 starters kept)", metric: "series", vals: [{ RC: 1 }, { RC: 0.3 }, { RC: 0 }] },
  { id: "F08 season carry-over", metric: "series", vals: [0.6, 0.75, 0.9].map((carry) => ({ carry })) },
  { id: "F09 draft-adjusted game chance (pooled hero WR)", metric: "gameDraft", vals: [0.25, 0.5, 1].map((wd) => ({ wd })) },
  { id: "F10 blue/red side (learned online)", metric: "gameSide", vals: [0.5, 1].map((side) => ({ side })) },
  { id: "F11 Bo5/Bo7 decider shrink toward 50%", metric: "series", vals: [0.5, 0.75].map((decS) => ({ decS })) },
  { id: "F12 long-series (Bo5/Bo7) per-game logit multiplier", metric: "series", vals: [0.8, 1.2, 1.4].map((longMul) => ({ longMul })) },
  { id: "F13 fatigue (played <20h earlier) logit penalty", metric: "series", vals: [0.1, 0.25, -0.1].map((fat) => ({ fat })) },
  { id: "F14 new-team prior rating", metric: "series", vals: [-0.2, -0.4, 0.2].map((newPrior) => ({ newPrior })) },
  { id: "F15 in-series momentum (prev game winner)", metric: "game", vals: [0.1, 0.2, -0.1].map((mom) => ({ mom })) },
  { id: "F16 cross-region games move ratings faster (k x)", metric: "series", vals: [2, 3].map((kIntl) => ({ kIntl })) },
  { id: "F17 global temperature (logit x)", metric: "series", vals: [0.8, 0.9, 1.1, 1.25].map((temp) => ({ temp })) },
  { id: "F18 cx=1 + intl-only offsets kr 0.15 (offsets carry full weight)", metric: "series", vals: [{ cx: 1, regSrc: "intl", kr: 0.15 }, { cx: 0.5, regSrc: "intl", kr: 0.15 }] },
];
const mk = { series: ["sOld", "sNew"], game: ["gOld", "gNew"], gameDraft: ["gOldD", "gNewD"], gameSide: ["gOldS", "gNewS"] };
const fixes = []; const cands = [];
for (const F of FAM) {
  const [ko, kn] = mk[F.metric]; const tried = F.vals.map((v) => { const e = evalP({ ...BASE, ...v }); return { v, e }; });
  const best = tried.reduce((a, b) => (b.e[ko] < a.e[ko] ? b : a));
  const olderGain = base[ko] - best.e[ko], newerGain = base[kn] - best.e[kn];
  const bs = F.metric === "series" ? boot(best.e.nw, base.nw) : null;
  const vStr = JSON.stringify(best.v, (k, x) => (k === "regFixed" ? "LH" : x));
  fixes.push({ id: F.id, metric: F.metric, chosen: vStr, tried: tried.map((t) => ({ v: JSON.stringify(t.v, (k, x) => (k === "regFixed" ? "LH" : x)), older: r5(t.e[ko]), newer: r5(t.e[kn]) })), baseOlder: r5(base[ko]), baseNewer: r5(base[kn]), olderGain: r5(olderGain), newerGain: r5(newerGain), newerBootstrap: bs, crossNewer: F.metric === "series" ? [r3(base.crossNew), r3(best.e.crossNew)] : null, adoptOnOlder: olderGain > 0 });
  if (olderGain > 0 && F.metric === "series") cands.push({ v: best.v, olderGain });
}
// combined: every series-level fix that helped on older, applied together
// greedy forward selection on the OLDER 60% only: add each older-helping family (largest older gain first) if it still lowers older Brier
let chosenParams = {}, curOld = base.sOld; const comboSteps = [];
for (const c of cands.sort((a, b) => b.olderGain - a.olderGain)) { const e = evalP({ ...BASE, ...chosenParams, ...c.v }); const ok = e.sOld < curOld - 1e-5; comboSteps.push({ add: JSON.stringify(c.v, (k, x) => (k === "regFixed" ? "LH" : x)), older: r5(e.sOld), kept: ok }); if (ok) { chosenParams = { ...chosenParams, ...c.v }; curOld = e.sOld; } }
const comboP = { ...BASE, ...chosenParams }; const combo = evalP(comboP);
const comboOut = { steps: comboSteps, params: JSON.stringify(chosenParams, (k, x) => (k === "regFixed" ? "LH" : x)), sOld: r3(combo.sOld), sNew: r3(combo.sNew), baseOld: r3(base.sOld), baseNew: r3(base.sNew), llNew: [r3(base.llNew), r3(combo.llNew)], accNew: [r3(base.accNew), r3(combo.accNew)], bootstrap: boot(combo.nw, base.nw) };
// selection optimism: mean older gain of the chosen setting vs its newer gain, across series families
const sf = fixes.filter((f) => f.metric === "series");
const optimism = { families: sf.length, meanOlderGain: r5(sf.reduce((s, f) => s + f.olderGain, 0) / sf.length), meanNewerGain: r5(sf.reduce((s, f) => s + f.newerGain, 0) / sf.length), helpedOlder: sf.filter((f) => f.olderGain > 0).length, helpedOlderAndNewer: sf.filter((f) => f.olderGain > 0 && f.newerGain > 0).length, nOld: base.old.length, nNew: base.nw.length, cutDate };

// ---------------------------------------------------------------- 1. grade published calls (window, graded=true, non-draw)
const P1 = done.concat(women).filter((m) => m.pub && inWin(m));
const pubRows = P1.map((m) => ({ m, p: m.pub.pSeries, y: won(m), graded: m.pub.graded, cross: cleanReg(regOf(m.a)) !== cleanReg(regOf(m.b)) })).filter((x) => x.y != null && x.p != null);
function grade(xs) { if (!xs.length) return null; const fav = xs.map((x) => Math.max(x.p, 1 - x.p)); return { n: xs.length, hit: r3(acc(xs, (x) => x.p)), brier: r3(brier(xs, (x) => x.p)), ll: r3(ll(xs, (x) => x.p)), meanFav: r3(fav.reduce((s, v) => s + v, 0) / xs.length) }; }
const groupBy = (xs, f) => { const o = {}; for (const x of xs) (o[f(x)] ||= []).push(x); return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, grade(v)]).sort((a, b) => b[1].n - a[1].n)); };
const G = pubRows.filter((x) => x.graded);
const band = (p) => { const f = Math.max(p, 1 - p); return f < 0.55 ? "50-55" : f < 0.6 ? "55-60" : f < 0.7 ? "60-70" : f < 0.8 ? "70-80" : f < 0.9 ? "80-90" : "90+"; };
const regGroup = (x) => (x.m.kind === "women" ? "WOMEN" : x.cross ? "cross-region" : cleanReg(regOf(x.m.a)));
const published = { window: [WSTART, WEND], all: grade(pubRows), graded: grade(G), ungraded: grade(pubRows.filter((x) => !x.graded)), draws_or_bo2_excluded: P1.length - pubRows.length,
  byLeague: groupBy(G, (x) => x.m.pub.league), byRegion: groupBy(G, regGroup), byStage: groupBy(G, (x) => /playoff|knockout/i.test(x.m.stage || "") ? "playoffs/knockout" : "regular/group/swiss"), byBo: groupBy(G, (x) => "bo" + x.m.bo), byFavBand: groupBy(G, (x) => band(x.p)),
  calibration: Object.entries(groupBy(G, (x) => band(x.p))).map(([b, v]) => ({ band: b, n: v.n, favWinRate: v.hit, meanFav: v.meanFav, gap: r3(v.hit - v.meanFav) })) };
// per-game published pA and pre (ratings-only)
const GP = []; for (const m of P1) if (m.pub.graded) m.games.forEach((g, i) => { const pA = m.pub.pA[i], pre = m.pub.pre[i]; if (pA != null) GP.push({ m, n: g.n, y: g.w === 1 ? 1 : 0, p: pA, pre, draft: g.h1.length === 5, dec: m.bo > 2 && g.n === m.bo }); });
const gg = (xs) => xs.length ? { n: xs.length, hit: r3(acc(xs, (x) => x.p)), brier: r3(brier(xs, (x) => x.p)), brierRatingsOnly: r3(brier(xs.filter((x) => x.pre != null), (x) => x.pre)) } : null;
published.games = { all: gg(GP), withDraft: gg(GP.filter((x) => x.draft)), noDraft: gg(GP.filter((x) => !x.draft)), deciders: gg(GP.filter((x) => x.dec)), byGameNo: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => ["g" + n, gg(GP.filter((x) => x.n === n))]).filter((x) => x[1])) };

// ---------------------------------------------------------------- 2. cross-region (window): published and replay, signed by region
const crossRows = {}; const addC = (reg, src, p, y) => { const r = (crossRows[reg] ||= { pub: { n: 0, exp: 0, act: 0 }, rep: { n: 0, exp: 0, act: 0 }, games: { n: 0, exp: 0, act: 0 } }); r[src].n++; r[src].exp += p; r[src].act += y; };
for (const x of base.R.out.filter((x) => x.cross && x.y != null && x.pS != null)) { addC(cleanReg(x.regA), "rep", x.pS, x.y); addC(cleanReg(x.regB), "rep", 1 - x.pS, 1 - x.y); if (x.m.pub?.graded) { const p = x.m.pub.pSeries; addC(cleanReg(x.regA), "pub", p, x.y); addC(cleanReg(x.regB), "pub", 1 - p, 1 - x.y); } }
for (const g of base.R.gout.filter((g) => g.cross)) { const o = base.R.out.find((x) => x.m === g.m); addC(cleanReg(o.regA), "games", g.p, g.y); addC(cleanReg(o.regB), "games", 1 - g.p, 1 - g.y); }
// evidence offsets: ML fit on window cross-region games, logit = cxE*(rawA-rawB) + oA - oB, ridge 1/(2*0.5^2); cxE grid
const XG = base.R.gout.filter((g) => g.cross).map((g) => { const o = base.R.out.find((x) => x.m === g.m); return { rA: o.rawA, rB: o.rawB, a: cleanReg(o.regA), b: cleanReg(o.regB), y: g.y }; });
function fitOff(cxE, lam = 2) { const O = {}; for (let it = 0; it < 3000; it++) { const gr = {}; for (const x of XG) { const p = lg(cxE * (x.rA - x.rB) + (O[x.a] || 0) - (O[x.b] || 0)); gr[x.a] = (gr[x.a] || 0) + (x.y - p); gr[x.b] = (gr[x.b] || 0) - (x.y - p); } for (const r in gr) O[r] = (O[r] || 0) + 0.02 * (gr[r] - lam * (O[r] || 0)); } let L = 0; for (const x of XG) { const p = lg(cxE * (x.rA - x.rB) + (O[x.a] || 0) - (O[x.b] || 0)); L -= Math.log(clip(x.y ? p : 1 - p)); } return { O, L: L / XG.length }; }
const cxFits = [0, 0.1, 0.3, 0.5, 1].map((c) => ({ cx: c, ...fitOff(c) })); const bestCx = cxFits.reduce((a, b) => (b.L < a.L ? b : a));
const regionTable = Object.entries(crossRows).map(([reg, v]) => ({ region: reg, current: LHREG[reg] ?? null, currentEffective_x_cx: LHREG[reg] != null ? r3(LHREG[reg] * BASE.cx) : null, replayLearned: r3(base.R.REG[reg] ?? null), evidenceOffset: r3(bestCx.O[reg] ?? null), seriesPub: v.pub.n ? { n: v.pub.n, exp: r3(v.pub.exp), act: v.pub.act } : null, seriesReplay: { n: v.rep.n, exp: r3(v.rep.exp), act: v.rep.act }, games: { n: v.games.n, exp: r3(v.games.exp), act: v.games.act, actMinusExp: r3(v.games.act - v.games.exp) } })).sort((a, b) => b.games.n - a.games.n);
const crossRegion = { note: "window only; MSC 2026 (Jul) and M7 (Jan) are outside the owner window and excluded", nCrossGames: XG.length, cxLikelihood: cxFits.map((c) => ({ cx: c.cx, logloss: r3(c.L) })), bestCx: bestCx.cx, regions: regionTable };

// ---------------------------------------------------------------- 4. M8 teams
const M8 = rj(path.join(PUB, "m8.json")); const m8teams = [...M8.main.map((t) => ({ ...t, slot: "main" })), ...M8.wildcard.map((t) => ({ ...t, slot: "wildcard" })), ...(M8.alsoListed || []).map((t) => ({ ...t, slot: "alsoListed" }))].filter((t) => t.team);
const M8K = new Set(m8teams.map((t) => key(t.team)));
const FR = combo.R; // ratings from the combined fixes run; base ratings reported alongside
const winAll = done.filter(inWin);
const m8table = m8teams.map((t) => {
  const k = key(t.team), ms = winAll.filter((m) => m.a === k || m.b === k), tb = base.R.T.get(k), tc = FR.T.get(k);
  const sres = ms.map((m) => { const isA = m.a === k, y = won(m); return { date: m.date.slice(0, 10), opp: DISP.get(isA ? m.b : m.a), score: isA ? m.score.join("-") : [...m.score].reverse().join("-"), w: y == null ? "D" : (y === 1) === isA ? "W" : "L", cross: cleanReg(regOf(m.a)) !== cleanReg(regOf(m.b)), m8: M8K.has(isA ? m.b : m.a), league: m.pub?.league || m.league }; });
  const games = []; for (const m of ms) { const isA = m.a === k; for (const g of m.games) games.push({ date: m.date.slice(0, 10), opp: DISP.get(isA ? m.b : m.a), w: (g.w === 1) === isA ? "W" : "L", picks: isA ? g.h1 : g.h2, bans: isA ? g.b1 : g.b2, cross: cleanReg(regOf(m.a)) !== cleanReg(regOf(m.b)) }); }
  const cnt = (arr) => { const o = {}; for (const h of arr) o[h] = (o[h] || 0) + 1; return Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([h, n]) => `${h} ${n}`); };
  const rec = (xs) => `${xs.filter((x) => x.w === "W").length}-${xs.filter((x) => x.w === "L").length}`;
  // rating uncertainty: 1/sqrt(Fisher info) from window games at baseline game probabilities
  const info = base.R.gout.filter((g) => g.m.a === k || g.m.b === k).reduce((s, g) => s + g.p * (1 - g.p), 0);
  const drafted = games.filter((g) => g.picks.length === 5);
  return { team: t.team, slot: t.slot, via: t.via, region: tb ? cleanReg(tb.region) : null, publishedRating: t.rating, replayRating: tb ? r3(tb.r + (base.R.REG[tb.region] || 0)) : null, comboRating: tc ? r3(tc.r + (FR.REG[tc.region] || 0)) : null, seriesWin: rec(sres), gamesWin: rec(games), last10Series: sres.slice(-10).map((x) => `${x.date} ${x.w} ${x.score} ${x.opp}`), last10Games: games.slice(-10).map((x) => x.w).join(""), last10GameRec: rec(games.slice(-10)), vsM8: rec(sres.filter((x) => x.m8)), vsM8List: sres.filter((x) => x.m8).map((x) => `${x.w} ${x.score} ${x.opp}`), intl: rec(sres.filter((x) => x.cross)), intlGames: rec(games.filter((x) => x.cross)), topPicks: cnt(drafted.flatMap((g) => g.picks)), topBans: cnt(drafted.flatMap((g) => g.bans)), nGames: games.length, nDrafted: drafted.length, nIntlGames: games.filter((x) => x.cross).length, ratingSE: info > 0 ? r3(1 / Math.sqrt(info)) : null, confidence: games.length >= 30 && games.filter((x) => x.cross).length >= 8 ? "medium" : games.length >= 20 ? "low-cross-region (rating is in-league only)" : "low" };
});

// ---------------------------------------------------------------- 5. biggest published misses and tagged causes
const priorN = new Map(); { const cnt = new Map(); for (const m of done) { priorN.set(m, [cnt.get(m.a) || 0, cnt.get(m.b) || 0]); cnt.set(m.a, (cnt.get(m.a) || 0) + 1); cnt.set(m.b, (cnt.get(m.b) || 0) + 1); } }
const seasonIdx = new Map(); { const c = new Map(); for (const m of done) { const ka = m.a + "|" + m.season, kb = m.b + "|" + m.season; seasonIdx.set(m, Math.min(c.get(ka) || 0, c.get(kb) || 0)); c.set(ka, (c.get(ka) || 0) + 1); c.set(kb, (c.get(kb) || 0) + 1); } }
const tagsOf = (x) => { const m = x.m, t = []; const [na, nb] = priorN.get(m) || [99, 99]; if (x.cross) t.push("cross-region"); if (Math.min(na, nb) < 10) t.push("thin data (<10 prior series)"); if (m.bo <= 3) t.push("short format (Bo1-Bo3)"); if ((seasonIdx.get(m) ?? 9) < 3) t.push("season start (first 3 series)"); if (/playoff|knockout/i.test(m.stage || "")) t.push("playoffs/knockout"); if (m.kind !== "league") t.push("non-league event (cup/MCT/GG)");
  const favA = x.p >= 0.5, gw = m.games.map((g, i) => ({ y: g.w === 1, pA: m.pub.pA[i] })).filter((g) => g.pA != null), dw = gw.filter((g) => (g.y ? g.pA : 1 - g.pA) > 0.5).length; if (gw.length && dw / gw.length >= 0.6 && (x.y === 1) !== favA) t.push("drafts favoured the winner"); return t; };
const GT = G.map((x) => ({ ...x, tags: tagsOf(x), loss: -Math.log(clip(x.y ? x.p : 1 - x.p)), b: (x.p - x.y) ** 2 }));
const allTags = [...new Set(GT.flatMap((x) => x.tags))];
const meanB = GT.reduce((s, x) => s + x.b, 0) / GT.length;
const causes = allTags.map((tg) => { const w = GT.filter((x) => x.tags.includes(tg)), wo = GT.filter((x) => !x.tags.includes(tg)); const bw = w.reduce((s, x) => s + x.b, 0) / w.length, bo = wo.length ? wo.reduce((s, x) => s + x.b, 0) / wo.length : null; return { cause: tg, n: w.length, hit: r3(acc(w, (x) => x.p)), brier: r3(bw), brierWithout: r3(bo), excessTotal: r3((bw - (bo ?? meanB)) * w.length), missesWithTag: w.filter((x) => (x.p >= 0.5) !== (x.y === 1)).length }; }).sort((a, b) => b.excessTotal - a.excessTotal);
const misses = GT.filter((x) => (x.p >= 0.5) !== (x.y === 1)).sort((a, b) => b.loss - a.loss).slice(0, 15).map((x) => ({ date: x.m.date.slice(0, 10), league: x.m.pub.league, stage: x.m.stage, bo: x.m.bo, fav: DISP.get(x.p >= 0.5 ? x.m.a : x.m.b), favP: r3(Math.max(x.p, 1 - x.p)), winner: DISP.get(x.y ? x.m.a : x.m.b), score: x.m.score.join("-"), replayP: r3(((o) => (o ? (x.p >= 0.5 ? o.pS : 1 - o.pS) : null))(base.R.out.find((o) => o.m === x.m))), tags: x.tags }));

// ---------------------------------------------------------------- output
const res = { generated: "rc-m3 " + new Date().toISOString().slice(0, 10), window: [WSTART, WEND], data: { pageSeries: done.filter((m) => m.src === "page").length, pubSeries: pubS.length, mergedPubIntoPage: merged, flippedOrder: flipped, totalSeriesNoWomen: done.length, windowSeries: winAll.length, windowSeriesGradable: base.s.length, windowGames: base.R.gout.length }, published, crossRegion, replay: { base: { params: BASE, sOld: r3(base.sOld), sNew: r3(base.sNew), sAll: r3(base.sAll), accNew: r3(base.accNew), gOld: r3(base.gOld), gNew: r3(base.gNew), crossOld: r3(base.crossOld), crossNew: r3(base.crossNew), nCrossOld: base.old.filter((x) => x.cross).length, nCrossNew: base.nw.filter((x) => x.cross).length }, fixes, combo: comboOut, optimism }, m8: m8table, causes, misses };
fs.writeFileSync(path.join(MD, "rc-m3.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify({ data: res.data, cut: cutDate, base: res.replay.base, combo: comboOut, optimism }, null, 1));
