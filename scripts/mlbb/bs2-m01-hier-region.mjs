// bs2-m01: Bayesian hierarchical cross-region strength (M8 focus). Brainstormer 1, round 1.
// Model: logit P(A wins game) = kappa^[cross] * [(a_A + mu_rA) - (a_B + mu_rB)], a_team ~ N(0, s0^2) with random-walk drift q_team,
// mu_region ~ N(0, tau^2) with drift q_reg. Gaussian assumed-density (Laplace rank-1) updates per game, diagonal covariance.
// Domestic games cancel mu, so only cross-region games inform the region effects: tau is the hierarchical pull to the global scale.
// Predictions integrate over the posterior (Gauss-Hermite) or plug in the mean. Walk-forward; prices never used.
// Data loader copied from rc-m3.mjs (read-only). Writes data/mlbb/bs2-m01-hier-region.json only.
// Run: node scripts/mlbb/bs2-m01-hier-region.mjs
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
// ---------------------------------------------------------------- series math with optional decider shrink
function seriesP(pg, bo, decS = 1, longMul = 1) {
  if (bo === 2) return null;
  if (longMul !== 1 && bo >= 5) pg = lg(logit(clip(pg)) * longMul);
  const need = Math.ceil(bo / 2); const memo = new Map();
  const f = (a, b) => { if (a === need) return 1; if (b === need) return 0; const k = a * 10 + b; if (memo.has(k)) return memo.get(k); const dec = a === need - 1 && b === need - 1 && bo > 1; const p = dec ? 0.5 + decS * (pg - 0.5) : pg; const v = p * f(a + 1, b) + (1 - p) * f(a, b + 1); memo.set(k, v); return v; };
  return f(0, 0);
}
const won = (m) => (m.score[0] > m.score[1] ? 1 : m.score[0] < m.score[1] ? 0 : null);

// ================================================================ bs2-m01 code
const EV_START = "2026-08-14"; // owner max: last 4 months; everything earlier is warm-up only
const inEv = (m) => m.date >= EV_START && m.date < WEND;
const DIAG_START = "2025-12-01"; // pre-window cross-region games (M7, MCT S1, MSC 2026): DIAGNOSTIC ONLY, never used to choose
const M8 = rj(path.join(PUB, "m8.json"), { main: [], wildcard: [] });
const M8REG = {}; for (const t of [...(M8.main || []), ...(M8.wildcard || [])]) if (t.team && t.region) M8REG[key(t.team)] = t.region;
// region of a team: home league region; event-only teams grouped by their event region, except mixed events (INTL/GGF) -> own singleton region
const MIXED = new Set(["INTL", "GGF", "?"]);
const REGION = (t) => { const h = HOME.get(t); if (h && !h.startsWith("~")) return h; if (M8REG[t]) return M8REG[t]; const c = cleanReg(h || "?"); return MIXED.has(c) ? "solo:" + t : c; };
// Gauss-Hermite (probabilists', 9 points) for E[f(x)], x ~ N(m, v)
const GH_X = [-4.512745863399783, -3.20542900285647, -2.07684797867783, -1.02325566378913, 0, 1.02325566378913, 2.07684797867783, 3.20542900285647, 4.512745863399783];
const GH_W = [2.23458440077466e-5, 0.00278914132123177, 0.0499164067652179, 0.244097502894939, 0.406349206349206, 0.244097502894939, 0.0499164067652179, 0.00278914132123177, 2.23458440077466e-5];
const DAY = 86400e3;

function run(P, keepState = false) {
  const T = new Map(), R = new Map(); const out = []; const crossCount = {};
  const tm = (n, t) => { let s = T.get(n); if (!s) { s = { m: 0, v: P.s0 * P.s0, t, season: null }; T.set(n, s); } else { s.v += P.qT * P.qT * Math.max(0, t - s.t) / (30 * DAY); s.t = t; } return s; };
  const rg = (r, t) => { let s = R.get(r); if (!s) { s = { m: 0, v: P.tau * P.tau, t }; R.set(r, s); } else { s.v = Math.min(s.v + P.qR * P.qR * Math.max(0, t - s.t) / (30 * DAY), Math.max(P.tau * P.tau, 1e-12)); s.t = t; } return s; };
  for (const m of done) {
    if (P.hist && m.date < P.hist) continue;
    const t = Date.parse(m.date), A = tm(m.a, t), B = tm(m.b, t);
    for (const [s, nm] of [[A, m.a], [B, m.b]]) if (m.kind === "league") { if (s.season && s.season !== m.season) s.v += P.sInf * P.sInf; s.season = m.season; }
    const ra = REGION(m.a), rb = REGION(m.b), cross = ra !== rb, kc = cross ? P.kappa : 1;
    const comps = [[A, 1], [B, -1]]; if (cross && P.tau > 0) comps.push([rg(ra, t), 1], [rg(rb, t), -1]);
    const mean = () => kc * comps.reduce((s, [c, sg]) => s + sg * c.m, 0), varr = () => kc * kc * comps.reduce((s, [c]) => s + c.v, 0);
    const m0 = mean(), v0 = varr();
    let pg, pS;
    if (P.gh) { pg = 0; pS = 0; for (let i = 0; i < 9; i++) { const q = lg(m0 + Math.sqrt(v0) * GH_X[i]); pg += GH_W[i] * q; if (m.bo !== 2) pS += GH_W[i] * seriesP(q, m.bo); } if (m.bo === 2) pS = null; }
    else { pg = lg(m0); pS = seriesP(pg, m.bo); }
    if (m.date >= DIAG_START && m.date < WEND) out.push({ m, pg, pS, y: won(m), cross, ra, rb, games: m.games.map((g) => (g.w === 1 ? 1 : 0)) });
    if (cross) { crossCount[ra] = (crossCount[ra] || 0) + m.games.length; crossCount[rb] = (crossCount[rb] || 0) + m.games.length; }
    for (const g of m.games) { // sequential Laplace rank-1 updates
      const y = g.w === 1 ? 1 : 0, mu = mean(), v = varr(), p = lg(mu), h = p * (1 - p), den = 1 + h * v;
      for (const [c, sg] of comps) { const s = kc * sg; c.m += s * c.v * (y - p) / den; c.v -= s * s * c.v * c.v * h / den; }
    }
  }
  return { out, T, R, crossCount };
}
// ---------------------------------------------------------------- metrics
const LL = (p, y) => -Math.log(clip(y ? p : 1 - p));
function score(res, cut) {
  const S = { old: {}, new: {}, pre: {} };
  for (const half of ["old", "new", "pre"]) {
    const xs = res.out.filter((x) => (half === "pre" ? x.m.date < EV_START : half === "old" ? inEv(x.m) && x.m.date < cut : x.m.date >= cut));
    const cg = [], ag = [], cs = [];
    for (const x of xs) { for (const y of x.games) { ag.push(LL(x.pg, y)); if (x.cross) cg.push(LL(x.pg, y)); } if (x.cross && x.y != null && x.pS != null) cs.push([(x.pS - x.y) ** 2, (x.pS >= 0.5) === (x.y === 1) ? 1 : 0]); }
    const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
    S[half] = { crossGameLL: avg(cg), nCrossGames: cg.length, allGameLL: avg(ag), nGames: ag.length, crossSeriesBrier: avg(cs.map((z) => z[0])), crossSeriesHit: avg(cs.map((z) => z[1])), nCrossSeries: cs.length, crossGameHit: avg(xs.filter((x) => x.cross).flatMap((x) => x.games.map((y) => ((x.pg >= 0.5) === (y === 1) ? 1 : 0)))) };
  }
  return S;
}
// cluster (series) bootstrap of newer cross-region game log-loss difference a - b, fixed seed
function bootDiff(ra, rb, cut, N = 2000, seed0 = 20261214) {
  const rows = []; for (let i = 0; i < ra.out.length; i++) { const a = ra.out[i], b = rb.out[i]; if (a.m !== b.m) throw new Error("misaligned"); if (!a.cross || a.m.date < cut || !inEv(a.m)) continue; let d = 0; for (const y of a.games) d += LL(a.pg, y) - LL(b.pg, y); rows.push([d, a.games.length]); }
  let seed = seed0; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const tot = rows.reduce((s, r) => s + r[0], 0) / rows.reduce((s, r) => s + r[1], 0); const ms = [];
  for (let k = 0; k < N; k++) { let s = 0, n = 0; for (let i = 0; i < rows.length; i++) { const r = rows[Math.floor(rnd() * rows.length)]; s += r[0]; n += r[1]; } ms.push(s / n); }
  ms.sort((x, y) => x - y); return { meanDiff: r5(tot), lo90: r5(ms[Math.floor(N * 0.05)]), hi90: r5(ms[Math.floor(N * 0.95)]), pFirstBetter: r3(ms.filter((v) => v < 0).length / N), nSeries: rows.length };
}

// ---------------------------------------------------------------- cut: median date of window cross-region series (structure only, no outcomes used)
const crossSeriesDates = done.filter((m) => inEv(m) && REGION(m.a) !== REGION(m.b)).map((m) => m.date).sort();
const CUT = crossSeriesDates[Math.floor(crossSeriesDates.length / 2)];

// ---------------------------------------------------------------- grid ("Doctor Strange": every variant, chosen on older only)
const GRID = { tau: [0, 0.25, 0.5, 0.75, 1, 1.5], qR: [0, 0.1, 0.2], s0: [0.6, 1.0, 1.4], qT: [0.05, 0.1, 0.2, 0.3, 0.4, 0.6], kappa: [0.5, 0.75, 1, 1.25, 1.5, 2], gh: [true, false], hist: [null, "2025-06-01"], sInf: [0, 0.3] };
const variants = [{}]; for (const [k, vals] of Object.entries(GRID)) { const nx = []; for (const v of variants) for (const x of vals) nx.push({ ...v, [k]: x }); variants.splice(0, variants.length, ...nx); }
const rows = []; const t0 = Date.now();
for (const P of variants) { if (P.tau === 0 && P.qR !== 0) continue; const S = score(run(P), CUT); rows.push({ P, S }); }
const ord = rows.slice().sort((a, b) => a.S.old.crossGameLL - b.S.old.crossGameLL);
const best = ord[0];
const fmt = (r, rank) => ({ rank, params: r.P, older: { crossGameLL: r5(r.S.old.crossGameLL), allGameLL: r5(r.S.old.allGameLL), crossSeriesBrier: r5(r.S.old.crossSeriesBrier) }, newer: { crossGameLL: r5(r.S.new.crossGameLL), allGameLL: r5(r.S.new.allGameLL), crossSeriesBrier: r5(r.S.new.crossSeriesBrier), crossSeriesHit: r3(r.S.new.crossSeriesHit) }, preWindowDiagnostic: { crossGameLL: r5(r.S.pre.crossGameLL), crossGameHit: r3(r.S.pre.crossGameHit), nCrossGames: r.S.pre.nCrossGames } });
// family view: best-on-older inside each value of each knob (and its newer score)
const families = {}; for (const k of Object.keys(GRID)) families[k] = GRID[k].map((v) => { const r = ord.find((x) => x.P[k] === v); return r ? { value: v, olderCrossLL: r5(r.S.old.crossGameLL), newerCrossLL: r5(r.S.new.crossGameLL), newerAllLL: r5(r.S.new.allGameLL), preWindowCrossLL_diag: r5(r.S.pre.crossGameLL) } : null; }).filter(Boolean);
// references: best-on-older with tau=0 (no region effects, full pull to one global scale) and kappa=1 plug-in tau=0 (naive)
const refNoRegion = ord.find((x) => x.P.tau === 0);
const refSameForm = ord.find((x) => x.P.tau === 0 && ["qT", "s0", "kappa", "gh", "hist", "sInf"].every((k) => x.P[k] === best.P[k]));
const bestRegion = ord.find((x) => x.P.tau > 0); const R_reg = run(bestRegion.P);
const R_best = run(best.P), R_nr = run(refNoRegion.P), R_sf = refSameForm ? run(refSameForm.P) : null;
// rank of the chosen variant on newer (diagnostic only, never used to choose)
const newerRank = rows.slice().sort((a, b) => a.S.new.crossGameLL - b.S.new.crossGameLL).findIndex((r) => r === best) + 1;

// ---------------------------------------------------------------- S2: two-stage selection (older only). Team knobs on older ALL-game LL (1.5k games),
// then region knobs (tau, qR, kappa) on older CROSS-game LL with team knobs fixed. Fewer knobs fit to the 77 older cross games.
const TK = ["s0", "qT", "gh", "hist", "sInf"];
const st1 = rows.filter((r) => r.P.tau === 0 && r.P.kappa === 1).sort((a, b) => a.S.old.allGameLL - b.S.old.allGameLL)[0];
const sameTeam = (r) => TK.every((k) => r.P[k] === st1.P[k]);
const s2ord = rows.filter(sameTeam).sort((a, b) => a.S.old.crossGameLL - b.S.old.crossGameLL); const s2 = s2ord[0];
const R_s2 = run(s2.P);
// BMA over (tau, qR) at S2 team knobs and S2 kappa: weights from older cross-game likelihood, flat prior over the grid
const bmaSet = rows.filter((r) => sameTeam(r) && r.P.kappa === s2.P.kappa);
const lw = bmaSet.map((r) => -r.S.old.crossGameLL * r.S.old.nCrossGames); const mx = Math.max(...lw); const wts = lw.map((x) => Math.exp(x - mx)); const ws = wts.reduce((a, b) => a + b, 0);
const bmaRuns = bmaSet.map((r) => run(r.P));
const R_bma = { out: R_s2.out.map((x, i) => ({ ...x, pg: bmaRuns.reduce((s, R, j) => s + (wts[j] / ws) * R.out[i].pg, 0), pS: x.pS == null ? null : bmaRuns.reduce((s, R, j) => s + (wts[j] / ws) * R.out[i].pS, 0) })) };
const bmaS = score(R_bma, CUT);
const bmaOut = { kappa: s2.P.kappa, teamKnobs: Object.fromEntries(TK.map((k) => [k, st1.P[k]])), weights: bmaSet.map((r, j) => ({ tau: r.P.tau, qR: r.P.qR, w: r3(wts[j] / ws) })).filter((x) => x.w >= 0.01), older: { crossGameLL: r5(bmaS.old.crossGameLL), allGameLL: r5(bmaS.old.allGameLL) }, newer: { crossGameLL: r5(bmaS.new.crossGameLL), allGameLL: r5(bmaS.new.allGameLL), crossSeriesBrier: r5(bmaS.new.crossSeriesBrier), crossSeriesHit: r3(bmaS.new.crossSeriesHit) }, posteriorMeanTau: r3(bmaSet.reduce((s, r, j) => s + (wts[j] / ws) * r.P.tau, 0)) };
const s2tau0 = s2ord.find((r) => r.P.tau === 0 && r.P.kappa === s2.P.kappa) || s2ord.find((r) => r.P.tau === 0);
const s2Family = [0, 0.25, 0.5, 0.75, 1, 1.5].map((t) => { const r = s2ord.find((x) => x.P.tau === t && x.P.kappa === s2.P.kappa); return { tau: t, qR: r.P.qR, olderCrossLL: r5(r.S.old.crossGameLL), newerCrossLL: r5(r.S.new.crossGameLL), newerCrossSeriesBrier: r5(r.S.new.crossSeriesBrier), preWindowCrossLL_diag: r5(r.S.pre.crossGameLL) }; });
const s2Kappa = [0.5, 0.75, 1, 1.25, 1.5, 2].map((kp) => { const r = s2ord.find((x) => x.P.kappa === kp); return { kappa: kp, tau: r.P.tau, olderCrossLL: r5(r.S.old.crossGameLL), newerCrossLL: r5(r.S.new.crossGameLL) }; });

function post(R_best, best) {
// ---------------------------------------------------------------- posterior at 2026-12-14 under chosen variant
const regPost = [...R_best.R.entries()].filter(([r]) => !r.startsWith("solo:")).map(([r, s]) => ({ region: r, mean: r3(s.m), sd: r3(Math.sqrt(s.v)), lo90: r3(s.m - 1.645 * Math.sqrt(s.v)), hi90: r3(s.m + 1.645 * Math.sqrt(s.v)), pull: r3(1 - Math.sqrt(s.v) / Math.max(best.P.tau, 1e-9)), crossGamesAllHistory: R_best.crossCount[r] || 0 })).sort((a, b) => b.mean - a.mean);
const m8teams = [...(M8.main || []).map((t) => ({ ...t, slot: "main" })), ...(M8.wildcard || []).map((t) => ({ ...t, slot: "wildcard" }))].filter((t) => t.team);
const m8 = m8teams.map((t) => { const k = key(t.team), s = R_best.T.get(k), r = REGION(k), rs = R_best.R.get(r); if (!s) return { team: t.team, slot: t.slot, region: r, inData: false };
  const mean = s.m + (rs ? rs.m : 0), sd = Math.sqrt(s.v + (rs ? rs.v : best.P.tau ** 2));
  return { team: t.team, slot: t.slot, region: r, teamWithinRegion: r3(s.m), regionEffect: rs ? r3(rs.m) : 0, globalMean: r3(mean), sd: r3(sd), lo90: r3(mean - 1.645 * sd), hi90: r3(mean + 1.645 * sd) }; }).sort((a, b) => (b.globalMean ?? -9) - (a.globalMean ?? -9));
// example: global P(game) for #1 main vs each wildcard team, integrating over both posteriors (Gauss-Hermite)
const pPair = (x, y) => { const mm = x.globalMean - y.globalMean, vv = x.sd ** 2 + y.sd ** 2; let p = 0; for (let i = 0; i < 9; i++) p += GH_W[i] * lg(best.P.kappa * (mm + Math.sqrt(vv) * GH_X[i])); return r3(p); };
const top = m8.find((x) => x.globalMean != null);
const vsTop = m8.filter((x) => x.slot === "wildcard" && x.globalMean != null).map((x) => ({ wildcard: x.team, region: x.region, pTopWinsGame: pPair(top, x) }));
return { params: best.P, regionPosterior: regPost, m8, m8TopVsWildcard: { top: top?.team, rows: vsTop } };
}
const postChosen = post(R_best, best), postS2 = post(R_s2, s2);
const tauB = [0, 0.25, 0.5, 0.75, 1, 1.5].reduce((a, t) => (Math.abs(t - bmaOut.posteriorMeanTau) < Math.abs(a - bmaOut.posteriorMeanTau) ? t : a)); const pBp = { ...s2.P, tau: tauB, qR: 0 }; const postBMAtau = post(run(pBp), { P: pBp });

const res = { generated: "bs2-m01 2026-12-14", command: "node scripts/mlbb/bs2-m01-hier-region.mjs", evalWindow: [EV_START, WEND], cutDate: CUT, rule: "chosen on older crossGameLL only; newer is confirmation",
  data: { seriesTotal: done.length, windowSeries: R_best.out.filter((x) => inEv(x.m)).length, windowCrossSeries: crossSeriesDates.length, older: { crossGames: best.S.old.nCrossGames, crossSeries: best.S.old.nCrossSeries, games: best.S.old.nGames }, newer: { crossGames: best.S.new.nCrossGames, crossSeries: best.S.new.nCrossSeries, games: best.S.new.nGames } },
  nVariants: rows.length, runtimeSec: Math.round((Date.now() - t0) / 1000),
  chosen: fmt(best, 1), bestTauPositiveOnOlder: fmt(bestRegion, ord.indexOf(bestRegion) + 1), newerRankOfChosen: newerRank, runnersUp: ord.slice(1, 6).map((r, i) => fmt(r, i + 2)),
  refNoRegionBestOnOlder: fmt(refNoRegion, ord.indexOf(refNoRegion) + 1), refSameFormTau0: refSameForm ? fmt(refSameForm, ord.indexOf(refSameForm) + 1) : null,
  bootstrapNewerCross: { bestTauPositive_vs_chosen: bootDiff(R_reg, R_best, CUT), chosen_vs_noRegion: bootDiff(R_best, R_nr, CUT), chosen_vs_sameFormTau0: R_sf ? bootDiff(R_best, R_sf, CUT) : null },
  families, S2_twoStage: { stage1TeamKnobs: Object.fromEntries(TK.map((k) => [k, st1.P[k]])), chosen: fmt(s2, rows.indexOf(s2)), runnersUp: s2ord.slice(1, 5).map((r, i) => fmt(r, i + 2)), tauFamilyAtChosenKappa: s2Family, kappaFamily: s2Kappa, vsTau0: s2tau0 ? { tau0: fmt(s2tau0, 0), boot_s2_minus_tau0: bootDiff(R_s2, run(s2tau0.P), CUT) } : null, bootS2_minus_S1: bootDiff(R_s2, R_best, CUT) }, BMA_tau: bmaOut, posteriorS1: postChosen, posteriorS2: postS2, posteriorAtBMAmeanTau: postBMAtau };
fs.writeFileSync(path.join(MD, "bs2-m01-hier-region.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify({ cut: CUT, data: res.data, nVariants: res.nVariants, chosen: res.chosen, newerRank, runnersUp: res.runnersUp, refNoRegion: res.refNoRegionBestOnOlder, refSameForm: res.refSameFormTau0, bestTauPos: res.bestTauPositiveOnOlder, boot: res.bootstrapNewerCross, S2: res.S2_twoStage, BMA: res.BMA_tau }, null, 0));
