// bs2r2-m04-cross: round-2 red-team. (1) reconcile cross-region pull: one replay (rc-m3 core, shipped-like k 0.1 carry 0.9 kr 0.15 intl offsets),
// effective cross multiplier grid, CHOSEN on older cross games (2025-07..2026-08-13: M7, MSC, MCT S1), confirmed on 2026-08-14..12-13; bootstrap
// (series clusters, seed 404) of which value older data picks. (2) exact binomial check of m10 fresh 31/37. Writes data/mlbb/bs2r2-m04-cross.json. NOTE: replay copy records game rows for all dates (rec), not only the window.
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
      if (rec || inWin(m)) gout.push({ m, n: g.n, p: p0, y: yy, warm, cross, hasD, side: g.side1, dec: m.bo > 2 && g.n === m.bo });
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
const P0 = { ...BASE, k: 0.1, carry: 0.9, regSrc: "intl", kr: 0.15 };
const CXS = [0, 0.1, 0.2, 0.3, 0.45, 0.5, 0.7, 1];
const OLD0 = "2025-07-01", SPLIT = "2026-08-14", END = "2026-12-14";
const res = {};
for (const off of [false, true]) for (const cx of CXS) {
  const R = replay({ ...P0, cx, regOff: off }, true);
  const S = R.out.filter((x) => x.cross && x.warm && x.y != null && x.pS != null && x.m.date >= OLD0 && x.m.date < END);
  const Gm = R.gout.filter((g) => g.cross && g.warm && g.m.date >= OLD0 && g.m.date < END);
  res[(off ? "noOffset" : "offset") + "_cx" + cx] = { S, Gm };
}
const ll = (g) => -Math.log(clip(g.y ? g.p : 1 - g.p));
const sum = (k, f) => { const { S, Gm } = res[k]; const so = S.filter(f), go = Gm.filter(f); return { nSeries: so.length, seriesBrier: r5(so.reduce((s, x) => s + (x.pS - x.y) ** 2, 0) / (so.length || 1)), nGames: go.length, gameLL: r5(go.reduce((s, g) => s + ll(g), 0) / (go.length || 1)) }; };
const older = (x) => x.m.date < SPLIT, newer = (x) => x.m.date >= SPLIT;
const table = Object.fromEntries(Object.keys(res).map((k) => [k, { older: sum(k, older), newer: sum(k, newer) }]));
const pickBest = (keys, f) => keys.reduce((a, b) => (f(b) < f(a) ? b : a));
const keys = Object.keys(res);
const chosenGameLL = pickBest(keys, (k) => table[k].older.gameLL), chosenSeries = pickBest(keys, (k) => table[k].older.seriesBrier);
// bootstrap: resample older series ids, re-pick best key by older game LL
const ids = [...new Set(res[keys[0]].Gm.filter(older).map((g) => g.m.id))];
const per = Object.fromEntries(keys.map((k) => { const m = new Map(); for (const g of res[k].Gm.filter(older)) { const c = m.get(g.m.id) || [0, 0]; c[0] += ll(g); c[1]++; m.set(g.m.id, c); } return [k, m]; }));
let seed = 404; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const freq = {};
for (let b = 0; b < 2000; b++) { const draw = ids.map(() => ids[Math.floor(rnd() * ids.length)]); const best = pickBest(keys, (k) => { let s = 0, n = 0; for (const id of draw) { const c = per[k].get(id); if (c) { s += c[0]; n += c[1]; } } return s / n; }); freq[best] = (freq[best] || 0) + 1; }
const bootPick = Object.fromEntries(Object.entries(freq).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, r3(v / 2000)]));
// m10 fresh: exact binomial P(X >= 31 | n 37, p = stated 0.718) and Clopper-Pearson-ish 95% via bisection
const binTail = (n, k, p) => { let s = 0; for (let i = k; i <= n; i++) { let c = 1; for (let j = 1; j <= i; j++) c = (c * (n - i + j)) / j; s += c * p ** i * (1 - p) ** (n - i); } return s; };
const cp = (n, k) => { const f = (t) => { let lo = 0, hi = 1; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (t(m)) hi = m; else lo = m; } return lo; }; return [r3(f((p) => binTail(n, k, p) > 0.025)), r3(f((p) => 1 - binTail(n, k + 1, p) < 0.025))]; };
const m10 = (() => { const j = rj(path.join(MD, "bs2-m10-reverse.json")); const a = j.freshHitRate.all; return { n: a.n, hit: a.hit, said: a.said, ci95_exact_iid: cp(a.n, a.hit), pAtLeastObservedIfStatedTrue: r3(binTail(a.n, a.hit, a.said)), olderInSample: j.periods.base.older, mid: j.periods.base.mid }; })();
const OUT = { generated: "bs2r2-m04-cross " + new Date().toISOString(), command: "node scripts/mlbb/bs2r2-m04-cross.mjs", params: P0, split: SPLIT, older0: OLD0, chosenOnOlder_gameLL: { key: chosenGameLL, ...table[chosenGameLL] }, chosenOnOlder_seriesBrier: { key: chosenSeries, ...table[chosenSeries] }, bootstrapPickFreq_olderGameLL: bootPick, table, m10 };
fs.writeFileSync(path.join(MD, "bs2r2-m04-cross.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ ...OUT, table: Object.fromEntries(Object.entries(table).map(([k, v]) => [k, [v.older.nGames, v.older.gameLL, v.older.nSeries, v.older.seriesBrier, v.newer.nGames, v.newer.gameLL, v.newer.nSeries, v.newer.seriesBrier]])) }, null, 0));
