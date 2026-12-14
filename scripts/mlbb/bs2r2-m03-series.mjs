// bs2r2-m03-series: ROUND 2. Round-1 code (bs2-m03-series.mjs) copied verbatim, then older-only re-selection rules, series-calibration, G1 side on top of the chosen model, Bo7 check and older-chosen HC/TOT thresholds. Writes data/mlbb/bs2r2-m03-series.json (+ bs2r2-m03-r1copy.json = round-1 output reproduced).
// Run: node scripts/mlbb/bs2r2-m03-series.mjs
// bs2-m03-series: brainstormer 3 (pro-analyst lens) - are games inside an MLBB Bo3/Bo5/Bo7 independent? does blue/red side matter?
// and which series-score distribution best predicts exact scores, map handicap (+-1.5), total maps, game 1 and the decider.
// Ratings: walk-forward replay copied from scripts/mlbb/rc-m3.mjs (BASE params, same page+published merge). Prices are never inputs.
// Window 2026-09-14..2026-12-13 (3 months). Every variant's parameters are chosen on the OLDER 60% of window series and judged on
// the NEWER 40%. Paired bootstrap (series resampled, LCG seed 7, 2000 reps). Read-only on existing data; writes data/mlbb/bs2-m03-series.json.
// Run: node scripts/mlbb/bs2-m03-series.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const PUB = "G:/claude-work/oddssmash/pub";
const WSTART = "2026-09-14", WEND = "2026-12-14";
const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { if (d !== undefined) return d; throw new Error("read " + f); } };
const lg = (x) => 1 / (1 + Math.exp(-x)), clip = (p) => Math.min(0.999, Math.max(0.001, p)), logit = (p) => Math.log(clip(p) / (1 - clip(p)));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4);

// ================================================================ load (same as rc-m3)
const TN = rj(path.join(MD, "team-names.json"), {});
const ALIAS = { "srg.og": "selangor red giants", srg: "selangor red giants" };
const key = (n) => { const l = String(n || "").trim().toLowerCase(); return ALIAS[l] || (TN[l] ? TN[l].toLowerCase() : l); };
const sideN = (s) => (s ? String(s).toLowerCase() : null);
const all = [];
for (const f of fs.readdirSync(path.join(MD, "pages"))) {
  const p = rj(path.join(MD, "pages", f));
  for (const m of p.matches || []) {
    if (!m.done || !m.games?.length || m.walkover || !m.date) continue;
    const season = (m.page || "").split("/").slice(0, -1).join("/").replace(/[\/ ]+/g, "_").replace(/_Regular_Season$|_Group_Stage$/, "");
    all.push({ src: "page", id: m.id, date: m.date, league: m.league, stage: m.stage, bo: m.bo, a: key(m.a), b: key(m.b), score: m.score, kind: m.league === "BetBoom RoL" ? "cup" : m.kind, evRegion: m.region, season,
      games: m.games.map((g) => ({ n: g.n, w: g.w, side1: sideN(g.side1) })) });
  }
}
const LREG = { "BetBoom RoL": ["CIS", "cup"], MCC: ["CIS", "league"], "MSL MM": ["MM", "league"], "MSL TH": ["TH", "league"], "MPL KH": ["KH", "league"], "MPL ID": ["ID", "league"], "MPL MY": ["MY", "league"], "MPL MENA": ["MENA", "league"], "MPL PH": ["PH", "league"], "MPL SG": ["SG", "league"], "MTC TR": ["TR", "league"], "SURGE EU S3": ["EU", "league"], "Mahar Cup S3": ["MM", "cup"], "GG Fest 2026": ["GGF", "intl"], "GG Fest 2026 Women": ["WOMEN", "women"], "MCT AMER 2026": ["AMER", "intl"], "MCT EA 2026": ["EA", "intl"], "MCT SEA 2026": ["SEA", "intl"] };
const SD = path.join(PUB, "mlbb-series"); const pubS = [];
for (const f of fs.readdirSync(SD)) {
  const s = rj(path.join(SD, f)); const [evRegion, kind] = LREG[s.league] || ["?", "intl"];
  const season = s.id.replace(/_\d+$/, "").replace(/_(Regular_Season|Playoffs|Group_Stage|Play_in|Swiss_Stage|Knockout_Stage|Wildcard|Men_Playoffs|Women_Group_Stage)$/, "");
  pubS.push({ src: "pub", id: s.id, date: s.date, league: s.league, stage: s.stage, bo: s.bo, a: key(s.a), b: key(s.b), score: s.score, kind, evRegion, season, games: (s.games || []).map((g) => ({ n: g.n, w: g.w, side1: sideN(g.side1) })) });
}
const byPair = new Map(); for (const m of all) { const k = [m.a, m.b].sort().join("~"); (byPair.get(k) || byPair.set(k, []).get(k)).push(m); }
for (const s of pubS) {
  const k = [s.a, s.b].sort().join("~"), cand = (byPair.get(k) || []).find((m) => !m.pubM && Math.abs(Date.parse(m.date) - Date.parse(s.date)) < 36 * 3600e3 && m.score[0] + m.score[1] === s.score[0] + s.score[1]);
  if (cand) { cand.pubM = true; const flip = cand.a !== s.a; cand.games.forEach((g, i) => { const sg = s.games[i]; if (sg && !g.side1 && sg.side1) g.side1 = flip ? (sg.side1 === "blue" ? "red" : "blue") : sg.side1; }); }
  else { s.pubM = true; all.push(s); }
}
const done = all.filter((m) => m.kind !== "women").sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
const inWin = (m) => m.date >= WSTART && m.date < WEND;
const cleanReg = (r) => String(r).replace(/^~/, "");

// ================================================================ ratings: rc-m3 BASE replay (k 0.16, new-team x1.5 for 6 series, region offsets kr 0.04 from intl+cup, cross pull 0.1)
const P = { k: 0.16, kNew: 1.5, nNew: 6, kr: 0.04, cx: 0.1 };
const T = new Map(), REG = {}; const rows = [];
const team = (n, r) => { if (!T.has(n)) T.set(n, { r: 0, n: 0, region: r }); return T.get(n); };
for (const m of done) {
  const r0 = m.kind === "intl" ? "~" + m.evRegion : m.evRegion, A = team(m.a, r0), B = team(m.b, r0);
  for (const t of [A, B]) if (m.kind === "league") t.region = m.evRegion;
  const cross = cleanReg(A.region) !== cleanReg(B.region), regv = (t) => REG[t.region] || 0;
  const d0 = (A.r + regv(A) - (B.r + regv(B))) * (cross ? P.cx : 1);
  const gs = [...m.games].sort((x, y) => x.n - y.n);
  if (inWin(m)) rows.push({ m, L: d0, warm: A.n >= 4 && B.n >= 4, cross, gs });
  for (const g of gs) {
    const y = g.w === 1 ? 1 : 0, k = P.k * (A.n < P.nNew || B.n < P.nNew ? P.kNew : 1), err = y - lg(d0);
    A.r += k * err; B.r -= k * err;
    if ((m.kind === "intl" || m.kind === "cup") && cross && !A.region.startsWith("~") && !B.region.startsWith("~")) { REG[A.region] = regv(A) + P.kr * err; REG[B.region] = regv(B) - P.kr * err; }
  }
  A.n++; B.n++;
}
const need = (bo) => Math.ceil(bo / 2);
// keep complete Bo3/Bo5/Bo7 series whose game list matches the score
const S = rows.filter((r) => [3, 5, 7].includes(r.m.bo) && Math.max(...r.m.score) === need(r.m.bo) && r.gs.length === r.m.score[0] + r.m.score[1] && r.gs.filter((g) => g.w === 1).length === r.m.score[0]);
const CUT = S[Math.floor(S.length * 0.6)].m.date;
const OLD = S.filter((r) => r.m.date < CUT), NEW = S.filter((r) => r.m.date >= CUT);
const LINE = { 3: 2.5, 5: 3.5, 7: 5.5 };

// ================================================================ parametric series model
// game logit = T*L*(game1 ? t1 : 1) + sigma*z (z shared by the whole series: rating uncertainty / day form) + mom*prevGameWinner(+1 A/-1 B) + lead*(winsA-winsB)
// decider game probability shrunk toward 0.5 by decS. z integrated with 7-point Gauss-Hermite (fixed nodes).
const GHX = [0, 0.8162878828589647, -0.8162878828589647, 1.6735516287674714, -1.6735516287674714, 2.6519613568352334, -2.6519613568352334];
const GHW = [0.4571428571428571, 0.2401231786050126, 0.2401231786050126, 0.0307571239675865, 0.0307571239675865, 0.0005482688559722, 0.0005482688559722];
const DEF = { T: 1, sigma: 0, mom: 0, lead: 0, t1: 1, decS: 1 };
function gameP(Q, L, z, n, wa, wb, prev, bo) {
  let l = Q.T * L * (n === 1 ? Q.t1 : 1) + Q.sigma * z + Q.mom * prev + Q.lead * (wa - wb);
  let p = lg(l); if (wa === need(bo) - 1 && wb === need(bo) - 1) p = 0.5 + Q.decS * (p - 0.5); return p;
}
// returns { score: {"a-b": p}, g1: P(A wins game 1), next: [P(A wins game n | actual games 1..n-1)] for the actual series path }
function model(Q, r) {
  const bo = r.m.bo, k = need(bo), score = {}; let g1 = 0;
  const nodes = Q.sigma ? GHX.map((x, i) => [x, GHW[i]]) : [[0, 1]];
  for (const [z, w] of nodes) {
    g1 += w * gameP(Q, r.L, z, 1, 0, 0, 0, bo);
    const rec = (wa, wb, prev, pr) => { if (wa === k || wb === k) { const s = wa + "-" + wb; score[s] = (score[s] || 0) + pr; return; } const p = gameP(Q, r.L, z, wa + wb + 1, wa, wb, prev, bo); rec(wa + 1, wb, 1, pr * p); rec(wa, wb + 1, -1, pr * (1 - p)); };
    rec(0, 0, 0, w);
  }
  // conditional next-game probabilities along the actual path (posterior over z)
  const next = []; let post = nodes.map(([z, w]) => w), wa = 0, wb = 0, prev = 0;
  for (const g of r.gs) {
    const ps = nodes.map(([z]) => gameP(Q, r.L, z, wa + wb + 1, wa, wb, prev, bo)), tot = post.reduce((s, v) => s + v, 0);
    next.push(ps.reduce((s, p, i) => s + p * post[i], 0) / tot);
    const y = g.w === 1; post = post.map((v, i) => v * (y ? ps[i] : 1 - ps[i])); if (y) { wa++; prev = 1; } else { wb++; prev = -1; }
  }
  return { score, g1, next };
}

// ================================================================ ordinal (empirical) score model: symmetric cumulative logit on margin class, per Bo, fitted on older
const classes = (bo) => { const k = need(bo), o = []; for (let j = 0; j < k; j++) o.push(j + "-" + k); for (let j = k - 1; j >= 0; j--) o.push(k + "-" + j); return o; }; // ordered: worst for A .. best for A
function ordFit(rs, bo) {
  const C = classes(bo), K = C.length, half = K / 2; // symmetric cutpoints: c_{half} = 0, c_{half+i} = -c_{half-i}
  const data = rs.filter((r) => r.m.bo === bo).flatMap((r) => { const s = r.m.score.join("-"), fl = [...r.m.score].reverse().join("-"); return [{ L: r.L, c: C.indexOf(s) }, { L: -r.L, c: C.indexOf(fl) }]; });
  const cuts = (th) => { const pos = []; let acc = 0; for (let i = 0; i < half - 1; i++) { acc += Math.exp(th[1 + i]); pos.push(acc); } return [...pos.map((v) => -v).reverse(), 0, ...pos]; }; // K-1 cutpoints
  const probs = (th, L) => { const c = cuts(th), cum = c.map((cj) => lg(cj - th[0] * L)); const p = []; for (let j = 0; j < K; j++) p.push((j < K - 1 ? cum[j] : 1) - (j > 0 ? cum[j - 1] : 0)); return p; };
  const loss = (th) => data.reduce((s, d) => s - Math.log(Math.max(1e-9, probs(th, d.L)[d.c])), 0) / data.length;
  let th = [1, ...new Array(half - 1).fill(0)], cur = loss(th), step = 0.5;
  for (let it = 0; it < 400 && step > 1e-4; it++) { let imp = false; for (let i = 0; i < th.length; i++) for (const d of [step, -step]) { const t2 = th.slice(); t2[i] += d; const l2 = loss(t2); if (l2 < cur - 1e-12) { th = t2; cur = l2; imp = true; } } if (!imp) step /= 2; }
  return { th, n: data.length / 2, score: (L) => Object.fromEntries(C.map((c, j) => [c, probs(th, L)[j]])) };
}

// ================================================================ metrics per series under a scorer f(r) -> {score, g1, next}
function metrics(rs, f) {
  const o = { n: rs.length, scoreLL: 0, hc: 0, tot: 0, sw: 0, g1: 0, gn: 0, gnN: 0, dec: 0, decN: 0, per: [] };
  for (const r of rs) {
    const M = f(r), bo = r.m.bo, k = need(bo), s = r.m.score.join("-"), favA = r.L >= 0;
    const pS = Object.entries(M.score), get = (pred) => pS.filter(([kk]) => pred(...kk.split("-").map(Number))).reduce((a, [, v]) => a + v, 0);
    const pHC = get((a, b) => (favA ? a - b : b - a) >= 2), yHC = (favA ? r.m.score[0] - r.m.score[1] : r.m.score[1] - r.m.score[0]) >= 2 ? 1 : 0;
    const pTOT = get((a, b) => a + b > LINE[bo]), yTOT = r.m.score[0] + r.m.score[1] > LINE[bo] ? 1 : 0;
    const pSW = get((a, b) => a > b), ySW = r.m.score[0] > r.m.score[1] ? 1 : 0;
    const yG1 = r.gs[0].w === 1 ? 1 : 0, ll = -Math.log(Math.max(1e-9, M.score[s] || 0));
    let gn = 0, gnN = 0, dec = 0, decN = 0, wa = 0, wb = 0;
    r.gs.forEach((g, i) => { const y = g.w === 1 ? 1 : 0; if (i >= 1) { gn += (M.next[i] - y) ** 2; gnN++; } if (wa === k - 1 && wb === k - 1) { dec += (M.next[i] - y) ** 2; decN++; } if (y) wa++; else wb++; });
    const row = { ll, hc: (pHC - yHC) ** 2, tot: (pTOT - yTOT) ** 2, sw: (pSW - ySW) ** 2, g1: (M.g1 - yG1) ** 2, gn, gnN, dec, decN, pHC, yHC, pTOT, yTOT };
    o.per.push(row); o.scoreLL += ll; o.hc += row.hc; o.tot += row.tot; o.sw += row.sw; o.g1 += row.g1; o.gn += gn; o.gnN += gnN; o.dec += dec; o.decN += decN;
  }
  const n = rs.length || 1;
  return { n: rs.length, scoreLL: o.scoreLL / n, hcBrier: o.hc / n, totBrier: o.tot / n, swBrier: o.sw / n, g1Brier: o.g1 / n, gnBrier: o.gn / (o.gnN || 1), deciderBrier: o.dec / (o.decN || 1), nDeciders: o.decN, per: o.per };
}
const pub = (x) => ({ n: x.n, scoreLL: r4(x.scoreLL), hcBrier: r4(x.hcBrier), totBrier: r4(x.totBrier), swBrier: r4(x.swBrier), g1Brier: r4(x.g1Brier), gameNgivenSoFarBrier: r4(x.gnBrier), deciderBrier: r4(x.deciderBrier), nDeciders: x.nDeciders });

// paired bootstrap of NEW-period difference (variant - baseline) for a per-series field; negative = variant better
function boot(a, b, fld, N = 2000) { let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const d = a.map((x, i) => x[fld] - b[i][fld]), n = d.length, ms = []; for (let k = 0; k < N; k++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(rnd() * n)]; ms.push(s / n); } ms.sort((x, y) => x - y); return { meanDiff: r4(d.reduce((s, v) => s + v, 0) / n), lo90: r4(ms[Math.floor(N * 0.05)]), hi90: r4(ms[Math.floor(N * 0.95)]), pBetter: r3(ms.filter((v) => v < 0).length / N) }; }

// ================================================================ variants (Doctor Strange: enumerate, choose on older by exact-score log loss, confirm on newer)
const grid = (o) => { let out = [{}]; for (const [k, vs] of Object.entries(o)) out = out.flatMap((x) => vs.map((v) => ({ ...x, [k]: v }))); return out; };
const TT = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5], SG = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2], MOM = [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3, 0.4, 0.5], LEAD = [-0.3, -0.2, -0.1, 0, 0.1, 0.2], T1 = [0.4, 0.55, 0.7, 0.85, 1, 1.15, 1.3], DS = [0.5, 0.75, 1];
const VARIANTS = [
  { id: "V0 independent games, ratings as-is (t70/rc-m3 assumption)", grid: [{}] },
  { id: "V1 temperature only", grid: grid({ T: TT }) },
  { id: "V2 temperature + series-shared noise sigma (overdispersion: rating error / day form)", grid: grid({ T: TT, sigma: SG }) },
  { id: "V3 temperature + momentum (previous game winner)", grid: grid({ T: TT, mom: MOM }) },
  { id: "V4 temperature + lead effect (trailing team adapts if <0)", grid: grid({ T: TT, lead: LEAD }) },
  { id: "V5 temperature + game-1 own temperature t1", grid: grid({ T: TT, t1: T1 }) },
  { id: "V6 temperature + decider shrink", grid: grid({ T: TT, decS: DS }) },
  { id: "V7 temperature + sigma + momentum", grid: grid({ T: TT, sigma: SG, mom: MOM }) },
  { id: "V8 temperature + sigma + game-1 t1", grid: grid({ T: TT, sigma: SG, t1: T1 }) },
  { id: "V9 full: T, sigma, mom, t1, decS", grid: grid({ T: [0.9, 1, 1.1, 1.2, 1.3, 1.4], sigma: [0.5, 0.75, 1, 1.25, 1.5, 1.75], mom: [-0.1, 0, 0.1, 0.2, 0.3, 0.4], t1: [0.55, 0.7, 0.85, 1], decS: [0.75, 1] }) },
];
const results = [];
const V0 = (r) => model(DEF, r);
const baseOld = metrics(OLD, V0), baseNew = metrics(NEW, V0);
for (const V of VARIANTS) {
  let best = null;
  for (const g of V.grid) { const Q = { ...DEF, ...g }; const e = metrics(OLD, (r) => model(Q, r)); if (!best || e.scoreLL < best.e.scoreLL - 1e-12) best = { g, Q, e }; }
  const eN = metrics(NEW, (r) => model(best.Q, r));
  results.push({ id: V.id, chosen: best.g, gridSize: V.grid.length, older: pub(best.e), newer: pub(eN), newerVsV0: { scoreLL: boot(eN.per, baseNew.per, "ll"), hc: boot(eN.per, baseNew.per, "hc"), tot: boot(eN.per, baseNew.per, "tot") }, _per: eN.per, _perOld: best.e.per, _Q: best.Q });
}
// V10 ordinal empirical score model (Bo3/Bo5 fitted on older; Bo7 falls back to V1's chosen temperature). G1/next from V1.
{
  const v1 = results.find((x) => x.id.startsWith("V1"))._Q; const O3 = ordFit(OLD, 3), O5 = ordFit(OLD, 5);
  const f = (r) => { const base = model(v1, r); const sc = r.m.bo === 3 ? O3.score(r.L) : r.m.bo === 5 ? O5.score(r.L) : base.score; return { score: sc, g1: base.g1, next: base.next }; };
  const eO = metrics(OLD, f), eN = metrics(NEW, f);
  results.push({ id: "V10 ordinal empirical score model (symmetric cumulative logit per Bo; G1/next from V1)", chosen: { bo3: O3.th.map(r4), bo5: O5.th.map(r4), nOld: [O3.n, O5.n] }, gridSize: 1, older: pub(eO), newer: pub(eN), newerVsV0: { scoreLL: boot(eN.per, baseNew.per, "ll"), hc: boot(eN.per, baseNew.per, "hc"), tot: boot(eN.per, baseNew.per, "tot") }, _per: eN.per, _perOld: eO.per });
}
// V11 ratings ignored: empirical score frequencies per Bo from older (symmetrised) - sanity floor
{
  const fr = {}; for (const r of OLD) { const bo = r.m.bo; fr[bo] ||= {}; for (const s of [r.m.score.join("-"), [...r.m.score].reverse().join("-")]) fr[bo][s] = (fr[bo][s] || 0) + 0.5; }
  const f = (r) => { const bo = r.m.bo, F = fr[bo] || {}, C = classes(bo), tot = C.reduce((s, c) => s + (F[c] || 0) + 0.5, 0); return { score: Object.fromEntries(C.map((c) => [c, ((F[c] || 0) + 0.5) / tot])), g1: 0.5, next: r.gs.map(() => 0.5) }; };
  const eO = metrics(OLD, f), eN = metrics(NEW, f);
  results.push({ id: "V11 no ratings: older score frequencies per Bo (floor)", chosen: {}, gridSize: 1, older: pub(eO), newer: pub(eN), newerVsV0: { scoreLL: boot(eN.per, baseNew.per, "ll"), hc: boot(eN.per, baseNew.per, "hc"), tot: boot(eN.per, baseNew.per, "tot") }, _per: eN.per, _perOld: eO.per });
}
const ranked = results.slice().sort((a, b) => a.older.scoreLL - b.older.scoreLL);
const BEST = ranked[0], V1R = results.find((x) => x.id.startsWith("V1"));

// ================================================================ independence diagnostics (whole window, observed vs V0 and vs V1-expected)
function indep(Q, rs) {
  const o = {};
  const add = (k, exp, act) => { const c = (o[k] ||= { n: 0, exp: 0, act: 0 }); c.n++; c.exp += exp; c.act += act; };
  for (const r of rs) {
    const bo = r.m.bo, M = model(Q, r), s = r.m.score, k = need(bo);
    const pSweep = (M.score[k + "-0"] || 0) + (M.score["0-" + k] || 0); add("bo" + bo + " sweep (" + k + "-0 either way)", pSweep, Math.min(...s) === 0 ? 1 : 0);
    add("bo" + bo + " goes the distance", (M.score[k + "-" + (k - 1)] || 0) + (M.score[(k - 1) + "-" + k] || 0), Math.min(...s) === k - 1 ? 1 : 0);
    // game-2 winner = game-1 winner, expected from conditional next-game prob
    const y1 = r.gs[0].w === 1, p2 = M.next[1]; add("bo" + bo + " game-1 winner also wins game 2", y1 ? p2 : 1 - p2, (r.gs[1].w === 1) === y1 ? 1 : 0);
    // decider won by the pre-series favourite / by the team that won the game before the decider
    let wa = 0, wb = 0; r.gs.forEach((g, i) => { if (wa === k - 1 && wb === k - 1) { const pA = M.next[i], favA = r.L >= 0, prevA = r.gs[i - 1].w === 1; add("bo" + bo + " decider won by pre-series favourite", favA ? pA : 1 - pA, (g.w === 1) === favA ? 1 : 0); add("bo" + bo + " decider won by winner of previous game", prevA ? pA : 1 - pA, (g.w === 1) === prevA ? 1 : 0); } if (g.w === 1) wa++; else wb++; });
    add("bo" + bo + " favourite wins game 1", r.L >= 0 ? M.g1 : 1 - M.g1, (r.gs[0].w === 1) === (r.L >= 0) ? 1 : 0);
  }
  return Object.fromEntries(Object.entries(o).sort().map(([k, c]) => [k, { n: c.n, expected: r3(c.exp / c.n), actual: r3(c.act / c.n), z: r3((c.act - c.exp) / Math.sqrt(Math.max(1e-9, c.exp * (1 - c.exp / c.n)))) }]));
}
const independence = { note: "expected under the stated model, actual = observed share; z = (act-exp)/sqrt(exp*(1-exp/n)) approx", V0: indep(DEF, S), V1_tempered: indep(V1R._Q, S), best: BEST._Q ? indep(BEST._Q, S) : "best is non-parametric; see V1_tempered" };

// ================================================================ side (blue/red) analysis
const SG_ = []; for (const r of S) { let wa = 0, wb = 0, prevW = 0; r.gs.forEach((g, i) => { if (g.side1 === "blue" || g.side1 === "red") SG_.push({ r, n: g.n, blueA: g.side1 === "blue" ? 1 : -1, y: g.w === 1 ? 1 : 0, prevLoserBlue: i ? ((prevW === 1) === (g.side1 === "red") ? 1 : 0) : null, favBlue: (r.L >= 0) === (g.side1 === "blue") ? 1 : 0, old: r.m.date < CUT }); if (g.w === 1) { wa++; prevW = 1; } else { wb++; prevW = -1; } }); }
const wil = (k, n) => { if (!n) return null; const z = 1.96, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - h), r3(c + h)]; };
const blueRate = (xs) => { const k = xs.filter((x) => (x.blueA === 1) === (x.y === 1)).length; return { n: xs.length, blueWin: r3(k / (xs.length || 1)), wilson95: wil(k, xs.length) }; };
// side-adjusted game model: logit = T1*L + s*blueA (T from V1), s chosen on older games (Brier), then judged on newer; G1 only and all games
const sideFit = (sel) => { const Tq = V1R._Q.T; const br = (xs, s) => xs.reduce((a, x) => a + (lg(Tq * x.r.L + s * x.blueA) - x.y) ** 2, 0) / (xs.length || 1); const o = SG_.filter((x) => x.old && sel(x)), nw = SG_.filter((x) => !x.old && sel(x)); let bs = 0; for (const s of [-0.4, -0.3, -0.2, -0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4]) if (br(o, s) < br(o, bs)) bs = s; return { chosenS: bs, olderBrier: [r4(br(o, 0)), r4(br(o, bs))], newerBrier: [r4(br(nw, 0)), r4(br(nw, bs))], n: [o.length, nw.length] }; };
const side = {
  coverage: { gamesWithSide: SG_.length, gamesInSeries: S.reduce((s, r) => s + r.gs.length, 0) },
  blueWinAll: blueRate(SG_), blueWinOlder: blueRate(SG_.filter((x) => x.old)), blueWinNewer: blueRate(SG_.filter((x) => !x.old)),
  byGame: Object.fromEntries([1, 2, 3, 4, 5].map((n) => ["g" + n, blueRate(SG_.filter((x) => (n < 5 ? x.n === n : x.n >= 5)))])),
  game1FavouriteOnBlue: r3(SG_.filter((x) => x.n === 1).reduce((s, x) => s + x.favBlue, 0) / SG_.filter((x) => x.n === 1).length),
  laterGamesPreviousLoserOnBlue: r3(SG_.filter((x) => x.prevLoserBlue != null).reduce((s, x) => s + x.prevLoserBlue, 0) / SG_.filter((x) => x.prevLoserBlue != null).length),
  sideAdjustedGame1: sideFit((x) => x.n === 1), sideAdjustedAllGames: sideFit(() => true), sideAdjustedLaterGames: sideFit((x) => x.n >= 2),
  note: "pairs are [no side term, with side term]; blueA=+1 when team A is blue. Pre-match only the game-1 side may be known; later sides are chosen in-series.",
};

// ================================================================ pick tables (no prices): handicap and total-maps picks where the model's side >= t
function picks(per, rs, t) { const o = { HC: { n: 0, hit: 0 }, TOT: { n: 0, hit: 0 }, HCdog: { n: 0, hit: 0 }, TOTunder: { n: 0, hit: 0 } }; per.forEach((x) => { for (const [mk, p, y] of [["HC", x.pHC, x.yHC], ["TOT", x.pTOT, x.yTOT]]) { const yes = p >= 0.5, pf = yes ? p : 1 - p; if (pf >= t) { o[mk].n++; const h = (y === 1) === yes ? 1 : 0; o[mk].hit += h; const sub = mk === "HC" ? (!yes ? "HCdog" : null) : !yes ? "TOTunder" : null; if (sub) { o[sub].n++; o[sub].hit += h; } } } }); return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { n: v.n, hit: v.n ? r3(v.hit / v.n) : null, wilson95: wil(v.hit, v.n) }])); }
const pickTables = {};
for (const R of [results[0], BEST, ...["V2", "V3", "V7", "V10"].map((v) => results.find((x) => x.id.startsWith(v + " ")))]) { const eO = { per: R._perOld }; pickTables[R.id.slice(0, 3)] = Object.fromEntries([0.6, 0.65, 0.7].map((t) => ["t" + t, { older: picks(eO.per, OLD, t), newer: picks(R._per, NEW, t) }])); }

// base rates of outcomes (window)
const rate = (xs, f) => r3(xs.filter(f).length / (xs.length || 1));
const baseRates = Object.fromEntries([3, 5, 7].map((bo) => { const xs = S.filter((r) => r.m.bo === bo); return ["bo" + bo, { n: xs.length, overLine: rate(xs, (r) => r.m.score[0] + r.m.score[1] > LINE[bo]), favCovers15: rate(xs, (r) => (r.L >= 0 ? r.m.score[0] - r.m.score[1] : r.m.score[1] - r.m.score[0]) >= 2), favWins: rate(xs, (r) => (r.L >= 0) === (r.m.score[0] > r.m.score[1])) }]; }));

const out = {
  generated: "bs2-m03-series " + new Date().toISOString().slice(0, 10), window: [WSTART, WEND], cutDate: CUT,
  data: { seriesBo3plus: S.length, older: OLD.length, newer: NEW.length, byBo: Object.fromEntries([3, 5, 7].map((b) => [b, S.filter((r) => r.m.bo === b).length])), ratings: "rc-m3 BASE replay", objective: "exact-score log loss on older series" },
  baseRates, baseline: { older: pub(baseOld), newer: pub(baseNew) },
  variantsRankedByOlder: ranked.map(({ _per, _perOld, _Q, ...x }) => x), best: BEST.id, independence, side, pickTables,
};
fs.writeFileSync(path.join(MD, "bs2r2-m03-r1copy.json"), JSON.stringify(out, null, 1));
// (round-1 console output suppressed)

// ================================================================ ROUND 2
const NPAR = { V0: 0, V1: 1, V2: 2, V3: 2, V4: 2, V5: 2, V6: 2, V7: 3, V8: 3, V9: 5, V10: 5, V11: 99 };
const vid = (x) => x.id.split(" ")[0];
const sd = (a) => { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); };
// R1 (declared): 1-SE parsimony on OLDER only. Eligible = older mean LL within 1 paired SE of the older-best; pick fewest params, tie -> lower older LL.
const bestOld = ranked[0];
const R1 = ranked.map((x) => { const d = x._perOld.map((p, i) => p.ll - bestOld._perOld[i].ll); const m = d.reduce((s, v) => s + v, 0) / d.length, se = sd(d.length > 1 ? d : [0, 0]) / Math.sqrt(d.length); return { v: vid(x), k: NPAR[vid(x)], olderLL: x.older.scoreLL, diff: r4(m), se: r4(se), eligible: m <= se + 1e-12 }; });
const R1pick = R1.filter((x) => x.eligible).sort((a, b) => a.k - b.k || a.olderLL - b.olderLL)[0];
// R2 (declared): inner time split INSIDE older (first 60% fit / last 40% judge), family with best inner-judge LL wins; its params = full-older fit from round 1.
const ic = Math.floor(OLD.length * 0.6), OO = OLD.slice(0, ic), OI = OLD.slice(ic);
const R2 = [];
for (const V of VARIANTS) { let best = null; for (const g of V.grid) { const Q = { ...DEF, ...g }; const e = metrics(OO, (r) => model(Q, r)); if (!best || e.scoreLL < best.ll - 1e-12) best = { g, Q, ll: e.scoreLL }; } R2.push({ v: V.id.split(" ")[0], innerFit: best.g, innerFitLL: r4(best.ll), innerJudgeLL: r4(metrics(OI, (r) => model(best.Q, r)).scoreLL) }); }
{ const v1 = (() => { let b = null; for (const T of TT) { const e = metrics(OO, (r) => model({ ...DEF, T }, r)); if (!b || e.scoreLL < b.ll) b = { T, ll: e.scoreLL }; } return { ...DEF, T: b.T }; })(); const O3 = ordFit(OO, 3), O5 = ordFit(OO, 5); const f = (r) => { const b = model(v1, r); return { score: r.m.bo === 3 ? O3.score(r.L) : r.m.bo === 5 ? O5.score(r.L) : b.score, g1: b.g1, next: b.next }; }; R2.push({ v: "V10", innerFitLL: r4(metrics(OO, f).scoreLL), innerJudgeLL: r4(metrics(OI, f).scoreLL) }); }
R2.sort((a, b) => a.innerJudgeLL - b.innerJudgeLL);
const R2pick = R2[0];
const byV = (v) => results.find((x) => vid(x) === v);

// series-winner calibration under candidate models: logit scale a chosen on OLDER by Brier
const pSW = (Q, r) => Object.entries(model(Q, r).score).filter(([k]) => { const [a, b] = k.split("-").map(Number); return a > b; }).reduce((s, [, v]) => s + v, 0);
const ySW = (r) => (r.m.score[0] > r.m.score[1] ? 1 : 0);
function serCal(Q, sel = () => true) { const o = OLD.filter(sel), n = NEW.filter(sel); const br = (xs, a) => xs.reduce((s, r) => s + (lg(a * logit(pSW(Q, r))) - ySW(r)) ** 2, 0) / (xs.length || 1); let ba = 1; for (let a = 0.5; a <= 1.81; a += 0.05) if (br(o, a) < br(o, ba) - 1e-12) ba = Math.round(a * 100) / 100; return { n: [o.length, n.length], chosenScale: ba, olderBrier: [r4(br(o, 1)), r4(br(o, ba))], newerBrier: [r4(br(n, 1)), r4(br(n, ba))] }; }
// G1 side term on top of each candidate's game-1 chance (s chosen on OLDER G1 games with side)
function g1Side(Q) { const xs = S.map((r) => ({ r, g: r.gs[0], old: r.m.date < CUT })).filter((x) => x.g.side1 === "blue" || x.g.side1 === "red").map((x) => ({ ...x, p: model(Q, x.r).g1, b: x.g.side1 === "blue" ? 1 : -1, y: x.g.w === 1 ? 1 : 0 })); const br = (a, s) => a.reduce((t, x) => t + (lg(logit(x.p) + s * x.b) - x.y) ** 2, 0) / a.length; const o = xs.filter((x) => x.old), n = xs.filter((x) => !x.old); let bs = 0; for (let s = -0.4; s <= 0.41; s += 0.05) if (br(o, s) < br(o, bs) - 1e-12) bs = Math.round(s * 100) / 100; return { n: [o.length, n.length], chosenS: bs, olderBrier: [r4(br(o, 0)), r4(br(o, bs))], newerBrier: [r4(br(n, 0)), r4(br(n, bs))] }; }
// HC/TOT threshold (declared): t in {0.60,0.65,0.70,0.75} with the highest OLDER hit rate among t with older n >= 30, per market
function thr(R) { const out = {}; for (const mk of ["HC", "TOT"]) { const rows = [0.6, 0.65, 0.7, 0.75].map((t) => ({ t, older: picks(R._perOld, OLD, t)[mk], newer: picks(R._per, NEW, t)[mk] })); const ok = rows.filter((x) => x.older.n >= 30).sort((a, b) => b.older.hit - a.older.hit || b.t - a.t); out[mk] = { chosen: ok[0]?.t ?? null, chosenNewer: ok[0]?.newer ?? null, table: rows }; } return out; }

const CANDS = ["V0", "V9", "V7", R1pick.v, R2pick.v].filter((v, i, a) => a.indexOf(v) === i && byV(v)?._Q);
const per = Object.fromEntries(CANDS.map((v) => { const R = byV(v); return [v, { params: R.chosen, seriesCal: serCal(R._Q), seriesCalBo7: serCal(R._Q, (r) => r.m.bo === 7), seriesCalBo3: serCal(R._Q, (r) => r.m.bo === 3), seriesCalBo5: serCal(R._Q, (r) => r.m.bo === 5), g1Side: g1Side(R._Q), thresholds: thr(R), newerSW: R.newer.swBrier, newerG1: R.newer.g1Brier }]; }));
const out2 = { generated: "bs2r2-m03-series " + new Date().toISOString().slice(0, 10), cutDate: CUT, innerCut: OO.at(-1).m.date, nOld: [OO.length, OI.length], rules: { R1: "1-SE parsimony on older (paired SE vs older best); fewest params", R2: "inner time split inside older 60/40; best family on inner-judge LL" },
  olderWinner: vid(bestOld), R1: { pick: R1pick, table: R1 }, R2: { pick: R2pick, table: R2 }, candidates: per };
fs.writeFileSync(path.join(MD, "bs2r2-m03-series.json"), JSON.stringify(out2, null, 1));
console.log(JSON.stringify(out2, null, 0));
