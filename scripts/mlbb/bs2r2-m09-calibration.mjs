// bs2r2-m09-calibration (ROUND 2): round-1 lab + m05 data fixes (continuity merges, Alter Ego CN split, Bigetron Sons/Influence Chemin split),
// Bo7 shrink chosen on older, m11 intl shrink folded in (published cross-region calls tagged and calibrated separately), M8 sim re-run
// under: r2-chosen c, m11-equivalent c 0.15 (0.3 x model cx 0.5), m04 c 0.1, plus Bo7 shrink. Writes data/mlbb/bs2r2-m09-calibration.json only.
// Run: node scripts/mlbb/bs2r2-m09-calibration.mjs
// (round-1 header follows) bs2-m09-calibration: MLBB calibration lab (brainstormer 9, simulation + calibration lens).
// A) Published calls (G:/claude-work/oddssmash/pub/mlbb-series, 2026-09-27..2026-12-13): series / game-pre / game-post markets.
//    Every method (identity, temperature, Platt, beta, isotonic, isotonic-blend, band-shrink at several widths and strengths)
//    is CHOSEN on the older 60% (inner split: fit older[0..70%], score older[70..100%]) and CONFIRMED on the newer 40%.
//    Region maps: temperature per region, L2-shrunk toward the global slope; shrink strength chosen on older only.
// B) Cross-region (exception: uses older internationals M7 Jan-2026, MSC Jul-2026, MCT S1, labelled): walk-forward game rating
//    from local pages + published series; cross-region pull c and a "thin data" rule chosen on pre-2026-08-14, confirmed after.
// C) M8: wildcard (2 groups of 5, Bo1 RR, draw random per run) + main stage (M7 format reused: 16-team Swiss to 3, Bo3 when a
//    team sits on 2W/2L; top 8 double elimination, LB R1 Bo3, rest Bo5, GF Bo7). Fixed seed.
// Read-only on existing files. Writes data/mlbb/bs2-m09-calibration.json only.  Run: node scripts/mlbb/bs2-m09-calibration.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const PUB = "G:/claude-work/oddssmash/pub";
const OUT = path.join(MD, "bs2r2-m09-calibration.json");
const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { if (d !== undefined) return d; throw new Error("read " + f); } };
const lg = (x) => 1 / (1 + Math.exp(-x)), clip = (p, e = 0.005) => Math.min(1 - e, Math.max(e, p)), logit = (p) => Math.log(clip(p) / (1 - clip(p)));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
let seed = 909; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ll = (p, y) => -(y * Math.log(clip(p, 1e-4)) + (1 - y) * Math.log(1 - clip(p, 1e-4)));
const score = (rows, f) => { let L = 0, B = 0, H = 0; for (const r of rows) { const p = f(r.q); L += ll(p, r.y); B += (p - r.y) ** 2; H += (p >= 0.5) === (r.y === 1) ? 1 : 0; } const n = rows.length || 1; return { n: rows.length, logloss: r4(L / n), brier: r4(B / n), hit: r3(H / n) }; };
const wilson = (k, n) => { if (!n) return [null, null]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - h), r3(c + h)]; };

// ---------------------------------------------------------------- names (same normaliser idea as rc-m3)
const TN = rj(path.join(MD, "team-names.json"), {});
const ALIAS = { "srg.og": "selangor red giants", srg: "selangor red giants" };
// m05 fixes: continuity merges (>=4 shared starters, older roster stopped before newer started) and wrong merges split
const M05 = { "verso time": "team yandex", "virtus.pro": "aurevia team", "eternal fire": "bushido wildcats", "wonderer panda": "leon esports th", "level up": "nice try", "team max": "team flash kh", "alter ego cn": "alter ego cn", "bigetron sons": "bigetron sons", "influence chemin": "influence chemin" };
const key = (n) => { const l = String(n || "").trim().toLowerCase(); if (M05[l]) return M05[l]; const k = ALIAS[l] || (TN[l] ? TN[l].toLowerCase() : l); return M05[k] || k; };

// ================================================================ A) published calls
const LREG = { "BetBoom RoL": "CIS", MCC: "CIS", "MSL MM": "MM", "Mahar Cup S3": "MM", "MSL TH": "TH", "MPL KH": "KH", "MPL ID": "ID", "MPL MY": "MY", "MPL MENA": "MENA", "MPL PH": "PH", "MPL SG": "SG", "MTC TR": "TR", "SURGE EU S3": "EU", "GG Fest 2026": "INTL", "MCT AMER 2026": "INTL", "MCT EA 2026": "INTL", "MCT SEA 2026": "INTL" };
const pubS = [];
for (const f of fs.readdirSync(path.join(PUB, "mlbb-series"))) { const s = rj(path.join(PUB, "mlbb-series", f)); if (/Women/.test(s.league)) continue; pubS.push(s); }
pubS.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
const fav = (p, y) => (p >= 0.5 ? { q: p, y } : { q: 1 - p, y: 1 - y });
const rowsOf = (market) => {
  const R = [];
  for (const s of pubS) {
    const reg = LREG[s.league] || "?";
    if (market === "series") { if (s.bo === 2 || s.pSeries == null || s.score[0] === s.score[1]) continue; R.push({ ...fav(s.pSeries, s.score[0] > s.score[1] ? 1 : 0), reg, date: s.date, league: s.league }); }
    else for (const g of s.games || []) { const p = market === "game-pre" ? g.pre : g.pA; if (p == null || (g.w !== 1 && g.w !== 2)) continue; R.push({ ...fav(p, g.w === 1 ? 1 : 0), reg, date: s.date, league: s.league }); }
  }
  return R;
};
// ---- calibrators: fit(rows) -> f(q)
const grid = (lo, hi, st) => { const a = []; for (let x = lo; x <= hi + 1e-9; x += st) a.push(Math.round(x * 1000) / 1000); return a; };
const nll = (rows, f) => rows.reduce((s, r) => s + ll(f(r.q), r.y), 0);
const fitTemp = (rows, prior = null, lam = 0) => { let best = [1, Infinity]; for (const a of grid(0.2, 2.5, 0.01)) { const v = nll(rows, (q) => lg(a * logit(q))) + (prior == null ? 0 : lam * (a - prior) ** 2); if (v < best[1]) best = [a, v]; } return best[0]; };
const METHODS = {
  identity: () => (q) => q,
  temperature: (rows) => { const a = fitTemp(rows); const f = (q) => lg(a * logit(q)); f.par = { a }; return f; },
  platt: (rows) => { let best = [1, 0, Infinity]; for (const a of grid(0.2, 2.5, 0.02)) for (const b of grid(-1, 1, 0.02)) { const v = nll(rows, (q) => lg(a * logit(q) + b)); if (v < best[2]) best = [a, b, v]; } const f = (q) => lg(best[0] * logit(q) + best[1]); f.par = { a: best[0], b: best[1] }; return f; },
  beta: (rows) => { let best = [1, 1, 0, Infinity]; for (const a of grid(0, 3, 0.1)) for (const b of grid(0, 3, 0.1)) for (const c of grid(-1, 1, 0.1)) { const v = nll(rows, (q) => lg(a * Math.log(clip(q)) - b * Math.log(1 - clip(q)) + c)); if (v < best[3]) best = [a, b, c, v]; } const f = (q) => lg(best[0] * Math.log(clip(q)) - best[1] * Math.log(1 - clip(q)) + best[2]); f.par = { a: best[0], b: best[1], c: best[2] }; return f; },
  isotonic: (rows) => isoFit(rows),
};
for (const lam of [0.25, 0.5, 0.75]) METHODS["isotonic-blend-" + lam] = (rows) => { const g = isoFit(rows); return (q) => lam * g(q) + (1 - lam) * q; };
for (const w of [0.05, 0.1]) for (const k of [5, 10, 20, 40]) METHODS[`band-${w * 100}pp-k${k}`] = (rows) => bandFit(rows, w, k);
function pav(xs) { // xs: [{x,y,w}] sorted by x -> blocks
  const B = []; for (const p of xs) { B.push({ x: p.x * p.w, y: p.y * p.w, w: p.w }); while (B.length > 1 && B.at(-2).y / B.at(-2).w >= B.at(-1).y / B.at(-1).w) { const b = B.pop(), a = B.at(-1); a.x += b.x; a.y += b.y; a.w += b.w; } }
  return B.map((b) => ({ x: b.x / b.w, y: b.y / b.w, w: b.w }));
}
function interp(pts, q) { if (!pts.length) return q; if (q <= pts[0].x) return pts[0].y; if (q >= pts.at(-1).x) return pts.at(-1).y; for (let i = 1; i < pts.length; i++) if (q <= pts[i].x) { const a = pts[i - 1], b = pts[i]; return a.y + ((b.y - a.y) * (q - a.x)) / (b.x - a.x || 1); } return q; }
function isoFit(rows) { const s = [...rows].sort((a, b) => a.q - b.q).map((r) => ({ x: r.q, y: r.y, w: 1 })); const pts = pav(s).map((b) => ({ x: b.x, y: clip(b.y, 0.02) })); const f = (q) => interp(pts, q); f.pts = pts; return f; }
function bandFit(rows, w, k) {
  const bands = []; for (let lo = 0.5; lo < 1 - 1e-9; lo += w) { const hi = lo + w + 1e-9, in_ = rows.filter((r) => r.q >= lo && r.q < hi); const mq = in_.length ? in_.reduce((s, r) => s + r.q, 0) / in_.length : lo + w / 2; const ys = in_.reduce((s, r) => s + r.y, 0); bands.push({ x: mq, y: (ys + k * mq) / (in_.length + k), w: in_.length + k }); }
  const pts = pav(bands).map((b) => ({ x: b.x, y: clip(b.y, 0.02) })); const f = (q) => interp(pts, q); f.pts = pts; return f;
}
const BANDS = [[0.5, 0.55], [0.55, 0.6], [0.6, 0.65], [0.65, 0.7], [0.7, 0.75], [0.75, 0.8], [0.8, 0.85], [0.85, 0.9], [0.9, 1.001]];
const reliability = (rows, f = (q) => q) => BANDS.map(([lo, hi]) => { const r = rows.filter((x) => x.q >= lo && x.q < hi); const k = r.reduce((s, x) => s + x.y, 0); return { band: `${Math.round(lo * 100)}-${Math.min(100, Math.round(hi * 100))}`, n: r.length, meanRaw: r3(r.reduce((s, x) => s + x.q, 0) / (r.length || 1)), meanCal: r3(r.reduce((s, x) => s + f(x.q), 0) / (r.length || 1)), hit: r.length ? r3(k / r.length) : null, ci95: wilson(k, r.length) }; });
const MAPPTS = [0.52, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];
const mapTable = (f) => Object.fromEntries(MAPPTS.map((q) => [q.toFixed(2), r3(f(q))]));

const calib = {}, regionMaps = {};
for (const market of ["series", "game-pre", "game-post"]) {
  const rows = rowsOf(market), cut = Math.floor(rows.length * 0.6), older = rows.slice(0, cut), newer = rows.slice(cut), ic = Math.floor(older.length * 0.7), oFit = older.slice(0, ic), oVal = older.slice(ic);
  const tried = []; for (const [name, mk] of Object.entries(METHODS)) { const fIn = mk(oFit), fAll = mk(older); tried.push({ method: name, olderInnerVal: score(oVal, fIn), newerConfirm: score(newer, fAll), par: fAll.par || null }); }
  tried.sort((a, b) => a.olderInnerVal.logloss - b.olderInnerVal.logloss || a.olderInnerVal.brier - b.olderInnerVal.brier);
  const chosen = tried[0].method, fC = METHODS[chosen](older), idN = score(newer, (q) => q), cN = score(newer, fC);
  const fFinal = METHODS[chosen](rows); // refit on everything for the live map (used only after confirmation)
  calib[market] = { n: rows.length, older: { n: older.length, from: older[0]?.date.slice(0, 10), to: older.at(-1)?.date.slice(0, 10) }, newer: { n: newer.length, from: newer[0]?.date.slice(0, 10), to: newer.at(-1)?.date.slice(0, 10) },
    chosenOnOlder: chosen, newerIdentity: idN, newerChosen: cN, confirmed: cN.logloss <= idN.logloss, mapFitOlder: mapTable(fC), mapLiveAllData: mapTable(fFinal),
    reliabilityNewerRaw: reliability(newer), reliabilityNewerAfter: reliability(newer, fC), reliabilityAllRaw: reliability(rows), tried };
  // ---- region temperature maps, L2 shrink toward global slope; lambda chosen on older inner split
  const aG = fitTemp(oFit), aGall = fitTemp(older), regs = [...new Set(rows.map((r) => r.reg))];
  const lamTry = [0, 1, 3, 10, 30, 100, 1e6].map((lam) => { let L = 0, n = 0; for (const g of regs) { const fit = oFit.filter((r) => r.reg === g), val = oVal.filter((r) => r.reg === g); if (!val.length) continue; const a = fit.length ? fitTemp(fit, aG, lam) : aG; L += nll(val, (q) => lg(a * logit(q))); n += val.length; } return { lambda: lam, olderInnerLogloss: r4(L / n) }; });
  const lamBest = [...lamTry].sort((a, b) => a.olderInnerLogloss - b.olderInnerLogloss)[0].lambda;
  let Lg = 0, Lr = 0, Li = 0; const per = [];
  for (const g of regs) { const o = older.filter((r) => r.reg === g), nw = newer.filter((r) => r.reg === g), all = rows.filter((r) => r.reg === g);
    const aRaw = o.length >= 5 ? fitTemp(o) : null, aS = o.length ? fitTemp(o, aGall, lamBest) : aGall, aLive = fitTemp(all, fitTemp(rows), lamBest);
    const sI = score(nw, (q) => q), sG = score(nw, (q) => lg(aGall * logit(q))), sR = score(nw, (q) => lg(aS * logit(q)));
    Li += sI.logloss * nw.length; Lg += sG.logloss * nw.length; Lr += sR.logloss * nw.length;
    const k = all.reduce((s, x) => s + x.y, 0);
    per.push({ region: g, nOlder: o.length, nNewer: nw.length, slopeRawOlder: aRaw, slopeShrunkOlder: aS, slopeLive: aLive, newerIdentity: sI.logloss, newerGlobal: sG.logloss, newerRegion: sR.logloss, allMeanRaw: r3(all.reduce((s, x) => s + x.q, 0) / all.length), allHit: r3(k / all.length), allCI95: wilson(k, all.length),
      liveMap: Object.fromEntries([0.55, 0.6, 0.7, 0.8, 0.9].map((q) => [q.toFixed(2), r3(lg(aLive * logit(q)))])) });
  }
  const regInner = [...lamTry].sort((a, b) => a.olderInnerLogloss - b.olderInnerLogloss)[0].olderInnerLogloss, globInner = tried[0].olderInnerVal.logloss;
  calib[market].finalChoiceOnOlder = regInner < globInner ? "region-shrunk temperature" : chosen; calib[market].finalChoiceOlderInner = { regionShrunk: regInner, [chosen]: globInner };
  const nN = newer.length; regionMaps[market] = { globalSlopeOlder: aGall, globalSlopeLive: fitTemp(rows), lambdaChosenOnOlder: lamBest, lambdaTried: lamTry, newerLogloss: { identity: r4(Li / nN), globalTemp: r4(Lg / nN), regionShrunk: r4(Lr / nN) }, regions: per.sort((a, b) => b.nOlder + b.nNewer - a.nOlder - a.nNewer) };
}

// ================================================================ B) cross-region walk-forward (pages + non-duplicate published series)
const all = [];
for (const f of fs.readdirSync(path.join(MD, "pages"))) { const p = rj(path.join(MD, "pages", f)); for (const m of p.matches || []) { if (!m.done || !m.games?.length || m.walkover || !m.date) continue; all.push({ date: m.date, league: m.league, ev: m.league === "M7" || m.league === "MSC 2026" ? m.league : m.league, kind: m.league === "BetBoom RoL" ? "cup" : m.kind, reg: m.region, season: (m.page || "").split("/")[0], bo: m.bo, a: key(m.a), b: key(m.b), score: m.score, games: m.games.map((g) => g.w) }); } }
const KIND = { "BetBoom RoL": "cup", "Mahar Cup S3": "cup", "GG Fest 2026": "intl", "MCT AMER 2026": "intl", "MCT EA 2026": "intl", "MCT SEA 2026": "intl" };
const pair = new Map(); for (const m of all) { const k = [m.a, m.b].sort().join("~"); (pair.get(k) || pair.set(k, []).get(k)).push(m); }
let dup = 0;
for (const s of pubS) { const a = key(s.a), b = key(s.b), k = [a, b].sort().join("~"); if ((pair.get(k) || []).some((m) => Math.abs(Date.parse(m.date) - Date.parse(s.date)) < 36 * 3600e3)) { dup++; continue; }
  all.push({ date: s.date, league: s.league, kind: KIND[s.league] || "league", reg: LREG[s.league], season: s.id.replace(/_\d+$/, ""), bo: s.bo, a, b, score: s.score, games: (s.games || []).map((g) => g.w) }); }
all.sort((x, y) => x.date.localeCompare(y.date));
const SPLIT = "2026-08-14";
function walk({ kr = 0, rec = false } = {}) {
  const T = new Map(), REG = {}, X = [], G7 = [], CM = new Map();
  const tm = (n) => T.get(n) || T.set(n, { r: 0, n: 0, home: null, season: null, cross: [] }).get(n);
  for (const m of all) {
    const A = tm(m.a), B = tm(m.b);
    if (m.kind === "league") for (const t of [A, B]) { t.season = m.season; t.home = m.reg; }
    for (const t of [A, B]) if (!t.home) t.home = "~" + (m.kind === "intl" ? m.league : m.reg); // no home league seen yet: own pseudo-region
    const cross = A.home.replace(/^~/, "") !== B.home.replace(/^~/, ""), tms = Date.parse(m.date);
    const d = A.r - B.r, off = cross ? (REG[A.home] || 0) - (REG[B.home] || 0) : 0;
    const nxA = A.cross.filter((t) => tms - t < 365 * 864e5).length, nxB = B.cross.filter((t) => tms - t < 365 * 864e5).length;
    { const pk = [m.a, m.b].sort().join("~"); (CM.get(pk) || CM.set(pk, []).get(pk)).push({ t: tms, cross, intl: m.kind === "intl" }); }
    if (m.bo === 7 && m.games.length) G7.push({ date: m.date, d: cross ? null : d, games: m.games, cross });
    if (cross && m.games.length) X.push({ date: m.date, league: m.league, bo: m.bo, d, off, y: m.score[0] > m.score[1] ? 1 : m.score[0] < m.score[1] ? 0 : null, games: m.games, nxMin: Math.min(nxA, nxB), nA: A.n, nB: B.n });
    for (const w of m.games) { const y = w === 1 ? 1 : 0, k = 0.16 * (A.n < 6 || B.n < 6 ? 1.5 : 1), e = y - lg(d); A.r += k * e; B.r -= k * e; if (cross && kr) { REG[A.home] = (REG[A.home] || 0) + kr * e; REG[B.home] = (REG[B.home] || 0) - kr * e; } }
    A.n++; B.n++; if (cross) { A.cross.push(tms); B.cross.push(tms); }
  }
  return { T, REG, X, G7, CM };
}
function seriesP(pg, bo) { if (bo === 2) return null; const need = Math.ceil(bo / 2), memo = new Map(); const f = (a, b) => { if (a === need) return 1; if (b === need) return 0; const kk = a * 10 + b; if (memo.has(kk)) return memo.get(kk); const v = pg * f(a + 1, b) + (1 - pg) * f(a, b + 1); memo.set(kk, v); return v; }; return f(0, 0); }
const gameNLL = (X, c, useOff, cThin = null, N = 0) => { let L = 0, n = 0; for (const x of X) { const cc = cThin != null && x.nxMin < N ? cThin : c; const p = lg(cc * (x.d + (useOff ? x.off : 0))); for (const w of x.games) { L += ll(p, w === 1 ? 1 : 0); n++; } } return { L, n }; };
const serStats = (X, c, useOff, cThin = null, N = 0) => { const rows = []; for (const x of X) { if (x.y == null || x.bo === 2) continue; const cc = cThin != null && x.nxMin < N ? cThin : c; const p = seriesP(lg(cc * (x.d + (useOff ? x.off : 0))), x.bo); rows.push(fav(p, x.y)); } return { ...score(rows, (q) => q), rows }; };
const runs = { noOffset: walk({ kr: 0 }), offset: walk({ kr: 0.04 }) };
const cGrid = grid(0, 1.4, 0.05), crossTried = [];
for (const [nm, W] of Object.entries(runs)) { const O = W.X.filter((x) => x.date < SPLIT), Nw = W.X.filter((x) => x.date >= SPLIT);
  for (const c of cGrid) { const o = gameNLL(O, c, nm === "offset"), w = gameNLL(Nw, c, nm === "offset"); crossTried.push({ variant: nm, c, olderGameLL: r4(o.L / o.n), newerGameLL: r4(w.L / w.n), nOlderGames: o.n, nNewerGames: w.n }); } }
const crossBest = [...crossTried].sort((a, b) => a.olderGameLL - b.olderGameLL)[0];
const W = runs[crossBest.variant], useOff = crossBest.variant === "offset", Oc = W.X.filter((x) => x.date < SPLIT), Nc = W.X.filter((x) => x.date >= SPLIT);
const olderEvents = [...new Set(Oc.map((x) => x.league))], newerEvents = [...new Set(Nc.map((x) => x.league))];
// thin-data rule: separate c for matches where the less-travelled team has < N cross-region series in the prior 365 days
const thinTried = []; for (const N of [1, 3, 5, 8, 12]) { let best = [null, Infinity]; for (const ct of cGrid) { const v = gameNLL(Oc, crossBest.c, useOff, ct, N).L; if (v < best[1]) best = [ct, v]; } const o = gameNLL(Oc, crossBest.c, useOff, best[0], N), w = gameNLL(Nc, crossBest.c, useOff, best[0], N), w0 = gameNLL(Nc, crossBest.c, useOff);
  thinTried.push({ N, cThin: best[0], olderGameLL: r4(o.L / o.n), newerGameLL: r4(w.L / w.n), newerGameLLnoRule: r4(w0.L / w0.n), nThinOlder: Oc.filter((x) => x.nxMin < N).length, nThinNewer: Nc.filter((x) => x.nxMin < N).length }); }
const thinBest = [...thinTried].sort((a, b) => a.olderGameLL - b.olderGameLL)[0];
const newerSer = serStats(Nc, crossBest.c, useOff, thinBest.cThin, thinBest.N), newerSerC1 = serStats(Nc, 1, useOff), newerSer01 = serStats(Nc, 0.1, false);
const crossBands = [[0.5, 0.55], [0.55, 0.6], [0.6, 0.67], [0.67, 0.75], [0.75, 1.001]].map(([lo, hi]) => { const r = newerSer.rows.filter((x) => x.q >= lo && x.q < hi), k = r.reduce((s, x) => s + x.y, 0); return { band: `${Math.round(lo * 100)}-${Math.min(100, Math.round(hi * 100))}`, n: r.length, meanP: r3(r.reduce((s, x) => s + x.q, 0) / (r.length || 1)), hit: r.length ? r3(k / r.length) : null, ci95: wilson(k, r.length) }; });
const bandsOf = (rows) => [[0.5, 0.55], [0.55, 0.6], [0.6, 0.67], [0.67, 0.75], [0.75, 0.9], [0.9, 1.001]].map(([lo, hi]) => { const r = rows.filter((x) => x.q >= lo && x.q < hi), k = r.reduce((s, x) => s + x.y, 0); return { band: `${Math.round(lo * 100)}-${Math.min(100, Math.round(hi * 100))}`, n: r.length, meanP: r3(r.reduce((s, x) => s + x.q, 0) / (r.length || 1)), hit: r.length ? r3(k / r.length) : null, ci95: wilson(k, r.length) }; });
const rawCross = { older: bandsOf(serStats(Oc, 1, false).rows), newer: bandsOf(serStats(Nc, 1, false).rows), favHitOlder: (() => { const r = serStats(Oc, 1, false).rows, k = r.reduce((s, x) => s + x.y, 0); return { n: r.length, hit: r3(k / r.length), ci95: wilson(k, r.length) }; })(), favHitNewer: (() => { const r = serStats(Nc, 1, false).rows, k = r.reduce((s, x) => s + x.y, 0); return { n: r.length, hit: r3(k / r.length), ci95: wilson(k, r.length) }; })() };
const allCrossSer = serStats(W.X, crossBest.c, useOff, thinBest.cThin, thinBest.N);
const crossBandsAll = [[0.5, 0.55], [0.55, 0.6], [0.6, 0.67], [0.67, 0.75], [0.75, 1.001]].map(([lo, hi]) => { const r = allCrossSer.rows.filter((x) => x.q >= lo && x.q < hi), k = r.reduce((s, x) => s + x.y, 0); return { band: `${Math.round(lo * 100)}-${Math.min(100, Math.round(hi * 100))}`, n: r.length, meanP: r3(r.reduce((s, x) => s + x.q, 0) / (r.length || 1)), hit: r.length ? r3(k / r.length) : null, ci95: wilson(k, r.length) }; });

// ================================================================ R2: Bo7 shrink (domestic Bo7, older < SPLIT chooses, newer confirms)
const b7Tried = grid(0.4, 1.2, 0.1).map((b) => { const o = W.G7.filter((x) => !x.cross && x.date < SPLIT), nw = W.G7.filter((x) => !x.cross && x.date >= SPLIT); const L = (xs) => { let l = 0, n = 0; for (const x of xs) { const p = lg(b * x.d); for (const w of x.games) { l += ll(p, w === 1 ? 1 : 0); n++; } } return { l: r4(l / (n || 1)), n }; }; const a = L(o), c = L(nw); return { b7: b, olderGameLL: a.l, newerGameLL: c.l, nOlderGames: a.n, nNewerGames: c.n }; });
const b7Best = [...b7Tried].sort((a, b) => a.olderGameLL - b.olderGameLL)[0], b7One = b7Tried.find((x) => x.b7 === 1);
// cross-region c curve per older sub-period (reconcile m04 / m11 / m09)
const per = { "M7+MSC": (x) => x.date < SPLIT && (x.league === "M7" || x.league === "MSC 2026"), "other older (MCT AMER S1, cups)": (x) => x.date < SPLIT && x.league !== "M7" && x.league !== "MSC 2026", newer: (x) => x.date >= SPLIT };
const cCurve = Object.fromEntries(Object.entries(per).map(([k, fn]) => [k, [0, 0.1, 0.15, 0.3, 0.45, 0.7, 1].map((c) => { const g = gameNLL(W.X.filter(fn), c, useOff); return { c, gameLL: r4(g.L / (g.n || 1)), n: g.n }; })]));
// ================================================================ R2: m11 fold-in - published series tagged cross-region (walk-forward homes at match time)
const tag = (s) => { const a = key(s.a), b = key(s.b), L = W.CM.get([a, b].sort().join("~")) || [], t = Date.parse(s.date); let best = null; for (const x of L) if (Math.abs(x.t - t) < 36 * 3600e3 && (!best || Math.abs(x.t - t) < Math.abs(best.t - t))) best = x; return best; };
const pubRows = []; for (const s of pubS) { if (s.bo === 2 || s.pSeries == null || s.score[0] === s.score[1]) continue; const tg = tag(s); pubRows.push({ ...fav(s.pSeries, s.score[0] > s.score[1] ? 1 : 0), date: s.date, cross: tg ? tg.cross : null, intlEvent: (LREG[s.league] || "") === "INTL" }); }
const segs = { crossRegion: (r) => r.cross === true, intlEventSameRegion: (r) => r.cross === false && r.intlEvent, domestic: (r) => r.cross === false && !r.intlEvent, untagged: (r) => r.cross == null };
const segOut = {}; for (const [k, fn] of Object.entries(segs)) { const R = pubRows.filter(fn), kk = R.reduce((a, r) => a + r.y, 0), p65 = R.filter((r) => r.q >= 0.65), k65 = p65.reduce((a, r) => a + r.y, 0); segOut[k] = { n: R.length, meanStated: r3(R.reduce((a, r) => a + r.q, 0) / (R.length || 1)), hit: R.length ? r3(kk / R.length) : null, ci95: wilson(kk, R.length), picks65: { n: p65.length, stated: r3(p65.reduce((a, r) => a + r.q, 0) / (p65.length || 1)), hit: p65.length ? r3(k65 / p65.length) : null, ci95: wilson(k65, p65.length) } }; }
const cr = pubRows.filter(segs.crossRegion), crCut = Math.floor(cr.length * 0.6), crO = cr.slice(0, crCut), crN = cr.slice(crCut);
const crossPubCal = { nOlder: crO.length, nNewer: crN.length, cut: crN[0]?.date.slice(0, 10), tried: ["identity", "temperature", "band-5pp-k40"].map((m) => { const fn = METHODS[m](crO); return { method: m, par: fn.par || null, olderInSample: score(crO, fn), newerConfirm: score(crN, fn) }; }),
  m11StyleShrink: [1, 0.75, 0.5, 0.3].map((sh) => ({ shrink: sh, older: score(crO, (q) => lg(sh * logit(q))), newer: score(crN, (q) => lg(sh * logit(q))) })) };
crossPubCal.chosenOnOlder = [...crossPubCal.m11StyleShrink].sort((a, b) => a.older.logloss - b.older.logloss)[0].shrink;
// ================================================================ C) M8 Monte Carlo
const M8 = rj(path.join(PUB, "m8.json"));
const nowT = Date.parse("2026-12-14");
const teamInfo = (t) => { if (!t.team) return { name: "TBD (" + t.via + ")", r: 0, home: null, nx: 0, known: false }; const T = W.T.get(key(t.team)); return T ? { name: t.team, r: T.r, home: T.home, nx: T.cross.filter((x) => nowT - x < 365 * 864e5).length, n: T.n, known: true } : { name: t.team, r: 0, home: null, nx: 0, known: false }; };
const main = M8.main.map(teamInfo), wild = M8.wildcard.map(teamInfo);
let C_ABS = null;
function pGame(A, B, cMul = 1) { if (C_ABS != null && (!A.home || !B.home || A.home.replace(/^~/, "") !== B.home.replace(/^~/, ""))) return lg(C_ABS * (A.r - B.r));  const cross = !A.home || !B.home || A.home.replace(/^~/, "") !== B.home.replace(/^~/, ""); if (!cross) return lg(A.r - B.r); const thin = Math.min(A.nx, B.nx) < thinBest.N; const c = (thin ? thinBest.cThin : crossBest.c) * cMul; return lg(c * (A.r - B.r + (useOff ? (W.REG[A.home] || 0) - (W.REG[B.home] || 0) : 0))); }
let B7 = 1;
const playBo = (A, B, bo, cMul) => { let p = pGame(A, B, cMul); if (bo === 7 && B7 !== 1) p = lg(B7 * logit(p)); const need = Math.ceil(bo / 2); let a = 0, b = 0; while (a < need && b < need) rnd() < p ? a++ : b++; return a === need ? A : B; };
const shuffle = (x) => { const a = [...x]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function simulate(NS, cMul) {
  const C = new Map(); const bump = (t, k) => { const c = C.get(t.name) || C.set(t.name, { adv: 0, ko: 0, top4: 0, final: 0, champ: 0 }).get(t.name); c[k]++; };
  for (let s = 0; s < NS; s++) {
    // wildcard
    const g = shuffle(wild), groups = [g.slice(0, 5), g.slice(5)], ru = [], qual = [];
    for (const G of groups) { const w = new Map(G.map((t) => [t, 0])); for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) { const x = playBo(G[i], G[j], 1, cMul); w.set(x, w.get(x) + 1); } const o = [...G].sort((a, b) => w.get(b) - w.get(a) || rnd() - 0.5); qual.push(o[0]); ru.push(o[1]); }
    qual.push(playBo(ru[0], ru[1], 3, cMul)); for (const t of qual) bump(t, "adv");
    // main stage Swiss (M7 format)
    const field = [...main, ...qual], W_ = new Map(field.map((t) => [t, 0])), L_ = new Map(field.map((t) => [t, 0])), out = [];
    while (true) { const live = field.filter((t) => W_.get(t) < 3 && L_.get(t) < 3); if (!live.length) break; const byRec = new Map(); for (const t of shuffle(live)) { const k = W_.get(t) + "-" + L_.get(t); (byRec.get(k) || byRec.set(k, []).get(k)).push(t); }
      for (const [, ts] of byRec) for (let i = 0; i + 1 < ts.length; i += 2) { const a = ts[i], b = ts[i + 1], bo = W_.get(a) === 2 || L_.get(a) === 2 ? 3 : 1, x = playBo(a, b, bo, cMul), y = x === a ? b : a; W_.set(x, W_.get(x) + 1); L_.set(y, L_.get(y) + 1); if (W_.get(x) === 3) out.push([x, L_.get(x)]); } }
    const ko = out.sort((a, b) => a[1] - b[1] || rnd() - 0.5).map((x) => x[0]); for (const t of ko) bump(t, "ko");
    // double elimination 8: UB QF (1v8,2v7,3v6,4v5) Bo5; LB R1 Bo3; others Bo5; GF Bo7
    const ub1 = [[0, 7], [3, 4], [1, 6], [2, 5]].map(([i, j]) => { const x = playBo(ko[i], ko[j], 5, cMul); return [x, x === ko[i] ? ko[j] : ko[i]]; });
    const ub2 = [[ub1[0][0], ub1[1][0]], [ub1[2][0], ub1[3][0]]].map(([a, b]) => { const x = playBo(a, b, 5, cMul); return [x, x === a ? b : a]; });
    const lb1 = [[ub1[0][1], ub1[1][1]], [ub1[2][1], ub1[3][1]]].map(([a, b]) => playBo(a, b, 3, cMul));
    const lb2 = [playBo(lb1[0], ub2[1][1], 5, cMul), playBo(lb1[1], ub2[0][1], 5, cMul)];
    const ubf = playBo(ub2[0][0], ub2[1][0], 5, cMul), ubl = ubf === ub2[0][0] ? ub2[1][0] : ub2[0][0];
    const lb3 = playBo(lb2[0], lb2[1], 5, cMul); for (const t of [ub2[0][0], ub2[1][0], lb2[0], lb2[1]]) bump(t, "top4");
    const lbf = playBo(lb3, ubl, 5, cMul); bump(ubf, "final"); bump(lbf, "final"); bump(playBo(ubf, lbf, 7, cMul), "champ");
  }
  return [...wild, ...main].map((t) => { const c = C.get(t.name) || {}; const slot = wild.includes(t) ? "wildcard" : "main"; return { team: t.name, slot, home: t.home, rating: r3(t.r), crossSeries365: t.nx, inData: t.known, pWildcardAdvance: slot === "wildcard" ? r3((c.adv || 0) / NS) : null, pKnockout: r3((c.ko || 0) / NS), pTop4: r3((c.top4 || 0) / NS), pFinal: r3((c.final || 0) / NS), pChampion: r3((c.champ || 0) / NS) }; });
}
const NS = 40000;
const runSim = (cAbs, b7) => { C_ABS = cAbs; B7 = b7; seed = 909; const r = simulate(NS, 1); C_ABS = null; B7 = 1; return r; };
const simBase = runSim(null, b7Best.b7), simLo = runSim(0.15, b7Best.b7), simHi = runSim(1, b7Best.b7), simM04 = runSim(0.1, b7Best.b7), simM11b7 = runSim(0.15, 0.6);
const variants = { r2Chosen: "c chosen on older with m05 merges (thin rule kept if chosen), Bo7 shrink chosen on older", m11equiv_c015: "m11 intl scale 0.3 x model cx 0.5 = 0.15 on in-league rating gap", m04_c01: "site/m04 cx 0.1", noPull_c1: "c = 1", m11_c015_bo7_06: "c 0.15 + m11 Bo7 shrink 0.6" };
const sims = { r2Chosen: simBase, m11equiv_c015: simLo, m04_c01: simM04, noPull_c1: simHi, m11_c015_bo7_06: simM11b7 };
const m8Variants = Object.fromEntries(Object.entries(sims).map(([k, v]) => [k, { note: variants[k], wildcardAdvance: Object.fromEntries(v.filter((t) => t.slot === "wildcard").sort((a, b) => b.pWildcardAdvance - a.pWildcardAdvance).map((t) => [t.team, t.pWildcardAdvance])), champion: Object.fromEntries([...v].sort((a, b) => b.pChampion - a.pChampion).slice(0, 8).map((t) => [t.team, t.pChampion])) }]));
const sitePA = Object.fromEntries(M8.wildcard.map((w) => [w.team || "TBD (" + w.via + ")", w.pAdvance]));
const wildcardTable = simBase.filter((t) => t.slot === "wildcard").map((t) => ({ ...t, sitePAdvance: sitePA[t.team] ?? null, pAdvance_c03: simLo.find((x) => x.team === t.team).pWildcardAdvance, pAdvance_c1_noPull: simHi.find((x) => x.team === t.team).pWildcardAdvance })).sort((a, b) => b.pWildcardAdvance - a.pWildcardAdvance);
const mainTable = simBase.sort((a, b) => b.pChampion - a.pChampion).map((t) => ({ ...t, pChampion_c03: simLo.find((x) => x.team === t.team).pChampion, pChampion_c1_noPull: simHi.find((x) => x.team === t.team).pChampion }));
// a sample of wildcard Bo1 head-to-heads (calibrated chance, low-confidence flag)
const lowConf = (A, B) => { const p = pGame(A, B); const q = Math.max(p, 1 - p); return { p: r3(p), lowConfidence: !A.known || !B.known || A.nx === 0 || B.nx === 0 || q < 0.67 }; };
const wcPairs = []; for (let i = 0; i < wild.length; i++) for (let j = i + 1; j < wild.length; j++) wcPairs.push({ a: wild[i].name, b: wild[j].name, ...lowConf(wild[i], wild[j]) });

const out = {
  generated: "bs2r2-m09-calibration 2026-12-14", seed: 909, sims: NS, cmd: "node scripts/mlbb/bs2r2-m09-calibration.mjs",
  R2: { m05Merges: M05, bo7: { chosenOnOlder: b7Best, identity: b7One, tried: b7Tried }, cCurveByPeriod: cCurve, publishedBySegment: segOut, crossPublishedCalibration: crossPubCal, m8Variants },
  A_publishedCalibration: { source: "G:/claude-work/oddssmash/pub/mlbb-series (women excluded; Bo2 excluded for series)", calib, regionMaps },
  B_crossRegion: { exception: "older side uses internationals before 2026-08-14 (M7 Jan-2026, MSC Jul-2026, MCT AMER S1) - outside the 3-4 month window, labelled", split: SPLIT, nCross: W.X.length, nOlder: Oc.length, nNewer: Nc.length, olderEvents, newerEvents, pubDuplicatesSkipped: dup,
    chosenOnOlder: crossBest, regionOffsets: useOff ? Object.fromEntries(Object.entries(W.REG).map(([k, v]) => [k, r3(v)])) : null, tried: crossTried, thinRuleTried: thinTried, thinRuleChosen: thinBest,
    newerSeries: { chosen: { n: newerSer.n, logloss: newerSer.logloss, brier: newerSer.brier, hit: newerSer.hit }, c1_noPull: { logloss: newerSerC1.logloss, brier: newerSerC1.brier, hit: newerSerC1.hit }, c01_siteStyle: { logloss: newerSer01.logloss, brier: newerSer01.brier, hit: newerSer01.hit } },
    reliabilityNewerSeries: crossBands, reliabilityAllCrossSeries: crossBandsAll, rawInLeagueRatingFavourite_c1: rawCross },
  C_M8: { formatAssumption: "wildcard per Moonton text (2x5 Bo1 RR; 3rd slot = Bo3 between runners-up, assumed); main stage = M7 format reused (Swiss to 3, Bo3 at 2W/2L; 8-team double elim, LB R1 Bo3, GF Bo7); groups/seeding random per run; ties by coin", unknownTeams: "TBD slot and teams not in data rated 0 (average)",
    wildcard: wildcardTable, mainStage: mainTable, wildcardPairs: wcPairs },
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log("wrote", OUT); console.log("R2 bo7", JSON.stringify(b7Best), JSON.stringify(b7One)); console.log("R2 cCurve", JSON.stringify(cCurve)); console.log("R2 seg", JSON.stringify(segOut)); console.log("R2 crossPub", JSON.stringify(crossPubCal)); console.log("R2 m8", JSON.stringify(m8Variants));
for (const m of Object.keys(calib)) { const c = calib[m]; console.log(m, "n", c.n, "chosen", c.chosenOnOlder, "newer id", JSON.stringify(c.newerIdentity), "chosen", JSON.stringify(c.newerChosen), "map", JSON.stringify(c.mapFitOlder)); console.log("  region", JSON.stringify(regionMaps[m].newerLogloss), "lam", regionMaps[m].lambdaChosenOnOlder, "aG", regionMaps[m].globalSlopeOlder); }
console.log("cross", JSON.stringify(crossBest), "thin", JSON.stringify(thinBest), JSON.stringify(out.B_crossRegion.newerSeries), olderEvents, newerEvents);
console.log(JSON.stringify(rawCross)); for (const m of Object.keys(calib)) console.log(m, calib[m].finalChoiceOnOlder, JSON.stringify(calib[m].finalChoiceOlderInner)); console.log(JSON.stringify(crossBands)); console.log(JSON.stringify(crossBandsAll));
console.log(JSON.stringify(wildcardTable.map((t) => [t.team, t.pWildcardAdvance, t.sitePAdvance, t.pAdvance_c03, t.pAdvance_c1_noPull, t.crossSeries365])));
console.log(JSON.stringify(mainTable.slice(0, 16).map((t) => [t.team, t.pKnockout, t.pChampion, t.pChampion_c03, t.pChampion_c1_noPull, t.crossSeries365])));
