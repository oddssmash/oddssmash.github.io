// t70-portfolio: MLBB pick portfolio aiming at a combined published hit rate >= 70% with honest (calibrated) chances.
// Walk-forward formulas (Elo, rating + region offset, recent form 10/15/20/30, a fitted stack), calibration fitted on OLDER
// data separately for domestic / international, international favourite cap, five markets (series winner, game 1 winner,
// map handicap -1.5, total maps, game 2+ given the series so far), agreement signals, a 2-parameter portfolio rule chosen
// on the older 60% of the window and judged on the newer 40%.
// Read-only on existing data (data loading/merge reused from scripts/mlbb/rc-m3.mjs). No network.
// Run: node scripts/mlbb/t70-portfolio.mjs                 -> data/mlbb/t70-portfolio.json      (window 2026-09-14..2026-12-13)
//      WSTART=2026-08-14 node scripts/mlbb/t70-portfolio.mjs -> data/mlbb/t70-portfolio-aug.json
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const PUB = "G:/claude-work/oddssmash/pub";
const WSTART = process.env.WSTART || "2026-09-14", WEND = "2026-12-14";
const OUTF = path.join(MD, WSTART === "2026-09-14" ? "t70-portfolio.json" : "t70-portfolio-aug.json");
const TARGET_OLD = Number(process.env.TARGET || 0.72); // older-period hit needed (2pt buffer above 0.70)
const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { if (d !== undefined) return d; throw new Error("read " + f); } };
const lg = (x) => 1 / (1 + Math.exp(-x)), clip = (p) => Math.min(0.999, Math.max(0.001, p)), logit = (p) => Math.log(clip(p) / (1 - clip(p)));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const DAY = 864e5;

// ================================================================ load (copied from rc-m3.mjs, same merge rule)
const TN = rj(path.join(MD, "team-names.json"), {});
const ALIAS = { "srg.og": "selangor red giants", srg: "selangor red giants" };
const key = (n) => { const l = String(n || "").trim().toLowerCase(); return ALIAS[l] || (TN[l] ? TN[l].toLowerCase() : l); };
const DISP = new Map(); const seeName = (n) => { const k = key(n); if (!DISP.has(k) || /[A-Z]/.test(n)) DISP.set(k, n); return k; };
const all = [];
for (const f of fs.readdirSync(path.join(MD, "pages"))) {
  const p = rj(path.join(MD, "pages", f));
  for (const m of p.matches || []) {
    if (!m.done || !m.games?.length || m.walkover || !m.date) continue;
    const season = (m.page || "").split("/").slice(0, -1).join("/").replace(/[\/ ]+/g, "_");
    all.push({ src: "page", id: m.id, date: m.date, league: m.league, stage: m.stage, bo: m.bo, a: seeName(m.a), b: seeName(m.b), score: m.score,
      kind: m.league === "BetBoom RoL" ? "cup" : m.kind, evRegion: m.region, season, games: m.games.map((g) => ({ n: g.n, w: g.w })) });
  }
}
const LREG = { "BetBoom RoL": ["CIS", "cup"], MCC: ["CIS", "league"], "MSL MM": ["MM", "league"], "MSL TH": ["TH", "league"], "MPL KH": ["KH", "league"], "MPL ID": ["ID", "league"], "MPL MY": ["MY", "league"], "MPL MENA": ["MENA", "league"], "MPL PH": ["PH", "league"], "MPL SG": ["SG", "league"], "MTC TR": ["TR", "league"], "SURGE EU S3": ["EU", "league"], "Mahar Cup S3": ["MM", "cup"], "GG Fest 2026": ["GGF", "intl"], "GG Fest 2026 Women": ["WOMEN", "women"], "MCT AMER 2026": ["AMER", "intl"], "MCT EA 2026": ["EA", "intl"], "MCT SEA 2026": ["SEA", "intl"] };
const SD = path.join(PUB, "mlbb-series"); const pubS = [];
for (const f of fs.readdirSync(SD)) {
  const s = rj(path.join(SD, f)); const [evRegion, kind] = LREG[s.league] || ["?", "intl"];
  pubS.push({ src: "pub", id: s.id, date: s.date, league: s.league, stage: s.stage, bo: s.bo, a: seeName(s.a), b: seeName(s.b), score: s.score, kind, evRegion,
    season: s.id.replace(/_\d+$/, ""), pSeries: s.pSeries, graded: !!s.graded, games: (s.games || []).map((g) => ({ n: g.n, w: g.w, pA: g.pA ?? null })) });
}
const byPair = new Map(); for (const m of all) { const k = [m.a, m.b].sort().join("~"); (byPair.get(k) || byPair.set(k, []).get(k)).push(m); }
let merged = 0;
for (const s of pubS) {
  const k = [s.a, s.b].sort().join("~"), cand = (byPair.get(k) || []).find((m) => !m.pub && Math.abs(Date.parse(m.date) - Date.parse(s.date)) < 36 * 3600e3 && m.score[0] + m.score[1] === s.score[0] + s.score[1]);
  if (cand) { merged++; const flip = cand.a !== s.a; cand.pub = { pSeries: flip ? 1 - s.pSeries : s.pSeries, graded: s.graded }; }
  else { s.pub = { pSeries: s.pSeries, graded: s.graded }; all.push(s); }
}
const done = all.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
const inWin = (m) => m.date >= WSTART && m.date < WEND;

// ================================================================ series math
const need = (bo) => Math.ceil(bo / 2);
function dist(pg, bo) { // probability of each final score [winsA, winsB], i.i.d. games
  const k = need(bo), q = 1 - pg, o = []; const C = (n, r) => { let v = 1; for (let i = 1; i <= r; i++) v = (v * (n - r + i)) / i; return v; };
  for (let j = 0; j < k; j++) { o.push({ a: k, b: j, p: C(k - 1 + j, j) * pg ** k * q ** j }); o.push({ a: j, b: k, p: C(k - 1 + j, j) * q ** k * pg ** j }); }
  return o;
}
const pSeries = (pg, bo) => dist(pg, bo).filter((x) => x.a > x.b).reduce((s, x) => s + x.p, 0);
const pCover = (pgFav, bo) => dist(pgFav, bo).filter((x) => x.a - x.b >= 2).reduce((s, x) => s + x.p, 0); // favourite -1.5
const LINE = { 3: 2.5, 5: 3.5, 7: 5.5 };
const pOver = (pg, bo) => dist(pg, bo).filter((x) => x.a + x.b > LINE[bo]).reduce((s, x) => s + x.p, 0);

// ================================================================ walk-forward replay
// ELO: plain logit-scale rating. REG: separate rating + region offset learned from cross-region games (intl + cup).
// Region = team's current home league (set at each league match, BetBoom RoL is a cup -> cross-region), "~X" if no home league yet.
const FORMS = [10, 15, 20, 30];
function replay(P, rec) {
  const T = new Map(), REG = {}, H2H = new Map(), rows = [];
  const team = (n, r) => { if (!T.has(n)) T.set(n, { e: 0, r: 0, n: 0, region: r, res: [], dates: [], intl: 0 }); return T.get(n); };
  let ll = 0, lln = 0;
  for (const m of done) {
    const r0 = m.kind === "intl" ? "~" + m.evRegion : m.evRegion, A = team(m.a, r0), B = team(m.b, r0);
    for (const t of [A, B]) if (m.kind === "league" || m.kind === "women") t.region = m.evRegion;
    const cross = A.region.replace(/^~/, "") !== B.region.replace(/^~/, "");
    const isIntl = m.kind === "intl" || cross;
    const regv = (t) => REG[t.region] || 0;
    const dE = A.e - B.e, dR = A.r + regv(A) - (B.r + regv(B));
    const hk = [m.a, m.b].sort().join("~"), h = H2H.get(hk) || 0, tms = Date.parse(m.date);
    if (rec) {
      const form = {}; for (const N of FORMS) { const fa = A.res.slice(-N), fb = B.res.slice(-N); form[N] = (fa.reduce((s, x) => s + x, 0) + 1) / (fa.length + 2) - (fb.reduce((s, x) => s + x, 0) + 1) / (fb.length + 2); }
      const c120 = (t) => t.dates.filter((d) => tms - d < 120 * DAY).length;
      rows.push({ m, dE, dR, form, isIntl, cross, regA: A.region, regB: B.region,
        counts: { gamesA: A.res.length, gamesB: B.res.length, games120A: c120(A), games120B: c120(B), intlGamesA: A.intl, intlGamesB: B.intl, h2hGames: h, seriesA: A.n, seriesB: B.n } });
    }
    const pre = m.date < WSTART && A.n >= 4 && B.n >= 4;
    for (const g of m.games) {
      const y = g.w === 1 ? 1 : 0;
      const pE = lg(A.e - B.e), pR = lg(A.r + regv(A) - (B.r + regv(B)));
      if (pre) { ll -= Math.log(clip(y ? pE : 1 - pE)) + Math.log(clip(y ? pR : 1 - pR)); lln++; }
      A.e += P.k * (y - pE); B.e -= P.k * (y - pE);
      A.r += P.k * (y - pR); B.r -= P.k * (y - pR);
      if (cross && (m.kind === "intl" || m.kind === "cup") && !A.region.startsWith("~") && !B.region.startsWith("~")) { REG[A.region] = regv(A) + P.kr * (y - pR); REG[B.region] = regv(B) - P.kr * (y - pR); }
      A.res.push(y); B.res.push(1 - y); A.dates.push(tms); B.dates.push(tms); if (isIntl) { A.intl++; B.intl++; }
      H2H.set(hk, (H2H.get(hk) || 0) + 1);
    }
    A.n++; B.n++;
  }
  return { T, REG, H2H, rows, ll: ll / (lln || 1) };
}
// tune k, kr on games BEFORE the window only (sum of ELO + REG log loss; REG's kr only affects REG)
let bestP = null;
for (const k of [0.12, 0.16, 0.2, 0.25, 0.3, 0.35, 0.4]) for (const kr of [0, 0.04, 0.08, 0.15, 0.25, 0.4, 0.6]) { const R = replay({ k, kr }, false); if (!bestP || R.ll < bestP.ll) bestP = { k, kr, ll: R.ll }; }
const RUN = replay(bestP, true);

// ================================================================ logistic regression (Newton, small ridge)
function fitLR(X, y, l2 = 1e-2) {
  const d = X[0].length; let w = new Array(d).fill(0);
  for (let it = 0; it < 30; it++) {
    const g = new Array(d).fill(0), Hm = Array.from({ length: d }, () => new Array(d).fill(0));
    for (let i = 0; i < X.length; i++) { const p = lg(X[i].reduce((s, x, j) => s + x * w[j], 0)), e = y[i] - p, v = p * (1 - p); for (let j = 0; j < d; j++) { g[j] += e * X[i][j]; for (let l = 0; l < d; l++) Hm[j][l] += v * X[i][j] * X[i][l]; } }
    for (let j = 0; j < d; j++) { g[j] -= l2 * w[j]; Hm[j][j] += l2; }
    const M = Hm.map((r, i) => [...r, g[i]]); // solve Hm * step = g
    for (let c = 0; c < d; c++) { let p = c; for (let r = c + 1; r < d; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; for (let r = 0; r < d; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let l = c; l <= d; l++) M[r][l] -= f * M[c][l]; } }
    const step = M.map((r, i) => r[d] / r[i]); w = w.map((x, i) => x + step[i]); if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  return w;
}
const dot = (w, x) => w.reduce((s, v, i) => s + v * x[i], 0);


// ================================================================ split
const winRows = RUN.rows.filter((r) => inWin(r.m) && r.m.score[0] !== r.m.score[1]);
const CUT = winRows[Math.floor(winRows.length * 0.6)].m.date; // older 60% < CUT <= newer 40%
const MKTS = ["SW", "G1", "HC", "TOT", "GN"];
const AGREE = ["elo", "reg", "form10", "form15", "form20", "form30"];
const bo5 = (e) => (e.bo >= 5 ? 1 : 0);
const CF = { // calibration features per market (A/B-symmetric markets: no intercept)
  SW: (e, p) => [logit(p), logit(p) * bo5(e)],
  G1: (e, p) => [logit(p), logit(p) * (e.bo === 1 ? 1 : 0)],
  HC: (e, p) => [1, logit(p), bo5(e)],
  TOT: (e, p) => [1, logit(p), bo5(e)],
  GN: (e, p) => [logit(p), e.prev, e.lead, logit(p) * e.dec],
};
const scopeOf = (e) => (e.r.isIntl ? "intl" : "dom");

// markets -> raw events for one series, given a fit F (models)
function events(r, F) {
  const m = r.m, bo = m.bo, E = [], pg = Object.fromEntries(Object.entries(F.MODELS).map(([k, f]) => [k, f(r)]));
  const yS = m.score[0] > m.score[1] ? 1 : m.score[0] < m.score[1] ? 0 : null;
  const g1 = m.games.find((g) => g.n === 1) || m.games[0];
  E.push({ market: "G1", pm: pg, y: g1.w === 1 ? 1 : 0 });
  if (bo !== 2 && yS != null) E.push({ market: "SW", pm: Object.fromEntries(Object.entries(pg).map(([k, p]) => [k, bo === 1 ? p : pSeries(p, bo)])), y: yS });
  if (bo >= 3 && yS != null) {
    const favA = pg.main >= 0.5, tot = m.score[0] + m.score[1], marg = favA ? m.score[0] - m.score[1] : m.score[1] - m.score[0];
    E.push({ market: "HC", favA, pm: Object.fromEntries(Object.entries(pg).map(([k, p]) => [k, pCover(favA ? p : 1 - p, bo)])), y: marg >= 2 ? 1 : 0 });
    E.push({ market: "TOT", pm: Object.fromEntries(Object.entries(pg).map(([k, p]) => [k, pOver(p, bo)])), y: tot > LINE[bo] ? 1 : 0 });
  }
  let wa = 0, wb = 0, prev = 0;
  for (const g of [...m.games].sort((a, b) => a.n - b.n)) {
    if (g.n >= 2) E.push({ market: "GN", game: g.n, pm: pg, prev, lead: wa - wb, dec: bo > 2 && wa === need(bo) - 1 && wb === need(bo) - 1 ? 1 : 0, y: g.w === 1 ? 1 : 0 });
    if (g.w === 1) { wa++; prev = 1; } else { wb++; prev = -1; }
  }
  return E.map((e) => ({ ...e, r, bo }));
}

// fit everything (form betas, stack, calibration per market x scope, intl cap) on series strictly before `before`
function fitAll(before) {
  const fitRows = RUN.rows.filter((r) => r.m.date < before && r.counts.seriesA >= 3 && r.counts.seriesB >= 3);
  const FG = fitRows.flatMap((r) => r.m.games.map((g) => ({ r, y: g.w === 1 ? 1 : 0 })));
  const BETA = {}; for (const N of FORMS) BETA[N] = fitLR(FG.map((x) => [x.r.form[N]]), FG.map((x) => x.y))[0];
  const featS = (r) => [r.dE, r.dR, r.form[20]];
  const WSTACK = fitLR(FG.map((x) => featS(x.r)), FG.map((x) => x.y));
  const F = { before: before.slice(0, 10), nSeries: fitRows.length, nGames: FG.length, BETA, WSTACK,
    MODELS: { main: (r) => lg(dot(WSTACK, featS(r))), elo: (r) => lg(r.dE), reg: (r) => lg(r.dR), ...Object.fromEntries(FORMS.map((N) => ["form" + N, (r) => lg(BETA[N] * r.form[N])])) } };
  const EV = fitRows.flatMap((r) => events(r, F));
  F.CAL = {};
  for (const mk of MKTS) for (const sc of ["dom", "intl"]) { const xs = EV.filter((e) => e.market === mk && scopeOf(e) === sc); F.CAL[mk + "|" + sc] = { n: xs.length, w: xs.length >= 30 ? fitLR(xs.map((e) => CF[mk](e, e.pm.main)), xs.map((e) => e.y)) : null }; }
  F.CAP = {};
  for (const mk of MKTS) { // intl favourite cap: older intl picks stated >= 0.70; cap at their shrunk hit rate when that is below what we said
    const xs = EV.filter((e) => e.market === mk && scopeOf(e) === "intl").map((e) => { const p = calP(e, F); const s = p >= 0.5; return { pf: s ? p : 1 - p, hit: (e.y === 1) === s ? 1 : 0 }; }).filter((x) => x.pf >= 0.7);
    const n = xs.length, hit = xs.reduce((s, x) => s + x.hit, 0), said = n ? xs.reduce((s, x) => s + x.pf, 0) / n : null, shr = (hit + 0.7 * 10) / (n + 10);
    F.CAP[mk] = { n, hitRate: n ? r3(hit / n) : null, stated: r3(said), cap: n && shr < said ? r3(Math.max(0.6, shr)) : null };
  }
  return F;
}
function calP(e, F, model = "main") { const c = F.CAL[e.market + "|" + scopeOf(e)]; const w = c.w || F.CAL[e.market + "|dom"].w; return lg(dot(w, CF[e.market](e, e.pm[model]))); }
const FO = fitAll(WSTART); // used for OLDER picks: calibration strictly before the window -> older results are out-of-sample
const FN = fitAll(CUT);    // used for NEWER picks: calibration on everything older than the cut
const FM = fitAll(WEND);   // used for M8 preview: everything to Dec 13

function describe(e, yes) {
  const m = e.r.m, A = DISP.get(m.a) || m.a, B = DISP.get(m.b) || m.b;
  if (e.market === "SW") return (yes ? A : B) + " to win series";
  if (e.market === "G1") return (yes ? A : B) + " to win game 1";
  if (e.market === "GN") return (yes ? A : B) + " to win game " + e.game;
  if (e.market === "HC") { const fav = e.favA ? A : B, dog = e.favA ? B : A; return yes ? fav + " -1.5 maps" : dog + " +1.5 maps"; }
  return (yes ? "over " : "under ") + LINE[e.bo] + " maps";
}
function toPick(e, F) {
  const p = calP(e, F); const yes = p >= 0.5; let pf = yes ? p : 1 - p;
  const capped = scopeOf(e) === "intl" && F.CAP[e.market].cap != null && pf > F.CAP[e.market].cap; if (capped) pf = F.CAP[e.market].cap;
  const agree = AGREE.filter((k) => { const q = e.market === "GN" ? calP(e, F, k) : e.pm[k]; return q !== 0.5 && (q > 0.5) === yes; }).length;
  const m = e.r.m, c = e.r.counts;
  return { market: e.market, scope: scopeOf(e), date: m.date, day: m.date.slice(0, 10), id: m.id, league: m.league, stage: m.stage, bo: e.bo, game: e.game || null,
    pick: describe(e, yes), pf, fairOdds: r3(1 / pf), hit: (e.y === 1) === yes ? 1 : 0, agree, capped, counts: { ...c, basedOnGames: c.gamesA + c.gamesB } };
}
const OLD = winRows.filter((r) => r.m.date < CUT).flatMap((r) => events(r, FO)).map((e) => toPick(e, FO));
const NEW = winRows.filter((r) => r.m.date >= CUT).flatMap((r) => events(r, FN)).map((e) => toPick(e, FN));

// ================================================================ stats
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, ph = h / n, d = 1 + z * z / n, c = ph + z * z / (2 * n), s = z * Math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n)); return [r3((c - s) / d), r3((c + s) / d)]; };
function bootCI(ps, N = 2000) { // cluster bootstrap by series (picks inside one series are correlated)
  const g = new Map(); for (const p of ps) (g.get(p.id) || g.set(p.id, []).get(p.id)).push(p.hit); const cl = [...g.values()]; if (!cl.length) return [null, null];
  let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const v = [];
  for (let k = 0; k < N; k++) { let h = 0, n = 0; for (let i = 0; i < cl.length; i++) { const c = cl[Math.floor(rnd() * cl.length)]; h += c.reduce((s, x) => s + x, 0); n += c.length; } v.push(h / n); }
  v.sort((a, b) => a - b); return [r3(v[Math.floor(N * 0.025)]), r3(v[Math.floor(N * 0.975)])];
}
const oldDays = Math.round((Date.parse(CUT) - Date.parse(WSTART)) / DAY), newDays = Math.round((Date.parse(WEND) - Date.parse(CUT)) / DAY);
function summ(ps, periodDays) {
  const n = ps.length, h = ps.reduce((s, p) => s + p.hit, 0), md = new Set(ps.map((p) => p.day)).size;
  const mix = {}; for (const p of ps) { mix[p.market] ||= { n: 0, hit: 0 }; mix[p.market].n++; mix[p.market].hit += p.hit; } for (const k in mix) mix[k].rate = r3(mix[k].hit / mix[k].n);
  const I = ps.filter((p) => p.scope === "intl");
  return { n, hits: h, hitRate: r3(h / (n || 1)), statedMean: r3(ps.reduce((s, p) => s + p.pf, 0) / (n || 1)), wilson95: wilson(h, n), clusterBoot95: bootCI(ps), periodDays,
    picksPerCalendarDay: r3(n / (periodDays || 1)), matchDaysWithPicks: md, picksPerMatchDay: r3(n / (md || 1)), series: new Set(ps.map((p) => p.id)).size, byMarket: mix,
    intl: { n: I.length, hitRate: r3(I.reduce((s, p) => s + p.hit, 0) / (I.length || 1)) } };
}
const calib = (ps) => { const b = {}; for (const p of ps) { const k = p.pf < 0.6 ? "50-60" : p.pf < 0.7 ? "60-70" : p.pf < 0.8 ? "70-80" : p.pf < 0.9 ? "80-90" : "90+"; (b[k] ||= []).push(p); }
  return Object.fromEntries(Object.entries(b).sort().map(([k, v]) => [k, { n: v.length, stated: r3(v.reduce((s, p) => s + p.pf, 0) / v.length), hit: r3(v.reduce((s, p) => s + p.hit, 0) / v.length) }])); };
const hr = (ps) => r3(ps.reduce((s, p) => s + p.hit, 0) / (ps.length || 1));

// ================================================================ portfolio rule: only 2 parameters (calibrated threshold t, min agreement k), all markets, dom + intl
// (M3: a greedy per-market combo overfits, so per-market thresholds are reported as sensitivity only)
function search(filterFloor, tMin, tMax, target) {
  const grid = [];
  for (let t = tMin; t <= tMax + 1e-9; t += 0.005) for (let k = 0; k <= 6; k++) { const f = (p) => filterFloor(p) && p.pf >= t && p.agree >= k; const o = OLD.filter(f), nw = NEW.filter(f); grid.push({ t: r3(t), k, f, oldN: o.length, oldHit: hr(o), newN: nw.length, newHit: hr(nw) }); }
  const best = grid.filter((g) => g.oldN >= 30 && g.oldHit >= target).sort((a, b) => b.oldN - a.oldN || b.oldHit - a.oldHit)[0] || null;
  return { grid, best };
}
const noFloor = () => true;
const S1 = search(noFloor, 0.55, 0.9, TARGET_OLD);
const CH = S1.best;
const selOld = OLD.filter(CH.f), selNew = NEW.filter(CH.f);
const curveOf = (S, targets, floor) => targets.map((tg) => { const c = S.grid.filter((g) => g.oldN >= 30 && g.oldHit >= tg).sort((a, b) => b.oldN - a.oldN)[0]; return c ? { olderTarget: tg, t: c.t, k: c.k, oldN: c.oldN, oldHit: c.oldHit, newN: c.newN, newHit: c.newHit, newPerDay: r3(c.newN / newDays) } : { olderTarget: tg, none: true, floor }; });
const curve = curveOf(S1, [0.66, 0.68, 0.7, 0.72, 0.74, 0.76, 0.78, 0.8]);
const thrCurve = [0.55, 0.6, 0.645, 0.65, 0.7, 0.75, 0.8, 0.85].map((t) => { const o = OLD.filter((p) => p.pf >= t), nw = NEW.filter((p) => p.pf >= t); return { t, oldN: o.length, oldHit: hr(o), newN: nw.length, newHit: hr(nw), newStated: r3(nw.reduce((s, p) => s + p.pf, 0) / (nw.length || 1)) }; });
const perMarket = Object.fromEntries(MKTS.map((mk) => [mk, { older: summ(selOld.filter((p) => p.market === mk), oldDays), newer: summ(selNew.filter((p) => p.market === mk), newDays) }]));

// ================================================================ odds floor (owner rule: only picks priced >= 1.55 decimal count; break-even 1/1.55 = 64.5%)
const ODDS_SEARCHED = ["public-mlbb/data", "data/mlbb", "G:/claude-work/oddssmash/pub"];
const oddsHits = []; // scan for any MLBB price data (keys odds/price/decimal/bookmaker/moneyline with numeric values)
const scan = (dir) => { if (!fs.existsSync(dir)) return; for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) scan(p); else if (/\.json$/.test(f.name) && !/nba/i.test(f.name)) { const s = fs.readFileSync(p, "utf8"); if (/"(odds|decimalOdds|price|bookmaker|moneyline|line_price)"\s*:\s*[\d\[{]/i.test(s)) oddsHits.push(p); } } };
for (const d of ODDS_SEARCHED) scan(path.isAbsolute(d) ? d : path.join(ROOT, d));
const PROXY = 0.645; // fair price 1/0.645 = 1.55
const inFloor = (p) => p.pf <= PROXY;
const S2 = search(inFloor, 0.5, PROXY, TARGET_OLD);
const S2best70 = search(inFloor, 0.5, PROXY, 0.70).best;
const floorBestHit = S2.grid.filter((g) => g.oldN >= 30).sort((a, b) => b.oldHit - a.oldHit)[0];
const floorAll = { older: summ(OLD.filter(inFloor), oldDays), newer: summ(NEW.filter(inFloor), newDays) };
const floorBand = (lo) => ({ older: summ(OLD.filter((p) => inFloor(p) && p.pf >= lo), oldDays), newer: summ(NEW.filter((p) => inFloor(p) && p.pf >= lo), newDays) });
const floorView = {
  oddsDataFound: oddsHits.length, oddsFiles: oddsHits, picksWithOdds: 0,
  note: "PROXY: no sportsbook prices exist locally, so 'price >= 1.55' is replaced by our calibrated chance <= 0.645 (fair price >= 1.55). A real book price can differ from our fair price.",
  allProxyPicks: floorAll, band55to645: floorBand(0.55), band60to645: floorBand(0.6),
  ruleAtTarget: S2.best ? { t: S2.best.t, k: S2.best.k, oldN: S2.best.oldN, oldHit: S2.best.oldHit, newN: S2.best.newN, newHit: S2.best.newHit } : null,
  ruleAt70: S2best70 ? { t: S2best70.t, k: S2best70.k, oldN: S2best70.oldN, oldHit: S2best70.oldHit, newN: S2best70.newN, newHit: S2best70.newHit } : null,
  bestOlderHitAnyRule: floorBestHit ? { t: floorBestHit.t, k: floorBestHit.k, oldN: floorBestHit.oldN, oldHit: floorBestHit.oldHit, newN: floorBestHit.newN, newHit: floorBestHit.newHit } : null,
  curve: curveOf(S2, [0.6, 0.62, 0.64, 0.66, 0.68, 0.7], "proxy"),
  calibrationNewer: calib(NEW.filter(inFloor)), intlNewer: summ(NEW.filter((p) => inFloor(p) && p.scope === "intl"), newDays),
};
// floor rule actually usable: the best-volume rule whose older hit clears break-even + 3pt (0.675)
const S3 = search(inFloor, 0.5, PROXY, 0.675).best;
if (S3) { const o = OLD.filter(S3.f), n = NEW.filter(S3.f); floorView.ruleAt675 = { t: S3.t, k: S3.k, older: summ(o, oldDays), newer: summ(n, newDays), newerIntl: summ(n.filter((p) => p.scope === "intl"), newDays) }; }

// Rule B (decided on OLDER data only): drop a market whose older picks under rule A hit more than 2pt below what we stated (overconfident), then re-search t,k on the rest
const keepMk = MKTS.filter((mk) => { const o = selOld.filter((p) => p.market === mk); const st = o.reduce((s, p) => s + p.pf, 0) / (o.length || 1); return o.length < 30 || hr(o) >= st - 0.02; });
const SB = search((p) => keepMk.includes(p.market), 0.55, 0.9, TARGET_OLD).best;
const ruleB = SB ? (() => { const o = OLD.filter(SB.f), n = NEW.filter(SB.f); return { marketsKept: keepMk, t: SB.t, k: SB.k, older: summ(o, oldDays), newer: summ(n, newDays), newerIntl: summ(n.filter((p) => p.scope === "intl"), newDays), calibrationNewer: calib(n),
  curve: curveOf(search((p) => keepMk.includes(p.market), 0.55, 0.9, 0.99), [0.7, 0.72, 0.74, 0.76, 0.78]) }; })() : null;
// published baseline: our current published series favourite, same newer period
const pubNew = winRows.filter((r) => r.m.date >= CUT && r.m.pub?.graded && r.m.pub.pSeries != null).map((r) => ({ hit: (r.m.pub.pSeries >= 0.5) === (r.m.score[0] > r.m.score[1]) ? 1 : 0, pf: Math.max(r.m.pub.pSeries, 1 - r.m.pub.pSeries) }));

// ================================================================ M8 wildcard preview (Bo1 round robin: series = game, only the SW market applies)
const T = RUN.T, M8 = rj(path.join(PUB, "m8.json"), {});
const wc = (M8.wildcard || []).filter((t) => t.team && T.get(key(t.team))).map((t) => { const x = T.get(key(t.team)); return { team: t.team, region: x.region, games: x.res.length, intlGames: x.intl, eloLogit: r3(x.e), regRating: r3(x.r + (RUN.REG[x.region] || 0)), last20: r3(x.res.slice(-20).reduce((s, v) => s + v, 0) / (x.res.slice(-20).length || 1)) }; });
const m8pairs = [];
for (let i = 0; i < wc.length; i++) for (let j = i + 1; j < wc.length; j++) {
  const A = T.get(key(wc[i].team)), B = T.get(key(wc[j].team));
  const form = Object.fromEntries(FORMS.map((N) => { const x = A.res.slice(-N), y = B.res.slice(-N); return [N, (x.reduce((s, v) => s + v, 0) + 1) / (x.length + 2) - (y.reduce((s, v) => s + v, 0) + 1) / (y.length + 2)]; }));
  const r = { dE: A.e - B.e, dR: A.r + (RUN.REG[A.region] || 0) - (B.r + (RUN.REG[B.region] || 0)), form, isIntl: true };
  const e = { market: "SW", bo: 1, r, pm: Object.fromEntries(Object.entries(FM.MODELS).map(([k, f]) => [k, f(r)])) };
  const p = calP(e, FM), yes = p >= 0.5; let pf = yes ? p : 1 - p; if (FM.CAP.SW.cap != null && pf > FM.CAP.SW.cap) pf = FM.CAP.SW.cap;
  const agree = AGREE.filter((k) => (e.pm[k] > 0.5) === yes).length;
  m8pairs.push({ pick: yes ? wc[i].team : wc[j].team, vs: yes ? wc[j].team : wc[i].team, pf: r3(pf), fairOdds: r3(1 / pf), agree, passMainRule: pf >= CH.t && agree >= CH.k, inOddsProxyFloor: pf <= PROXY,
    passFloorRule: S3 ? pf >= S3.t && pf <= PROXY && agree >= S3.k : false, counts: { gamesA: A.res.length, gamesB: B.res.length, intlGamesA: A.intl, intlGamesB: B.intl, h2hGames: RUN.H2H.get([key(wc[i].team), key(wc[j].team)].sort().join("~")) || 0, basedOnGames: A.res.length + B.res.length } });
}
const bo1IntlHist = { older: summ(OLD.filter((p) => p.scope === "intl" && p.bo === 1 && p.market === "SW"), oldDays), newer: summ(NEW.filter((p) => p.scope === "intl" && p.bo === 1 && p.market === "SW"), newDays) };
const fitInfo = (F) => ({ before: F.before, nSeries: F.nSeries, nGames: F.nGames, formBeta: Object.fromEntries(Object.entries(F.BETA).map(([k, v]) => [k, r3(v)])), stack: { eloLogit: r3(F.WSTACK[0]), regLogit: r3(F.WSTACK[1]), form20: r3(F.WSTACK[2]) }, calibration: Object.fromEntries(Object.entries(F.CAL).map(([k, v]) => [k, { n: v.n, w: v.w && v.w.map(r3) }])), intlCap: F.CAP });

const out = {
  generated: "scripts/mlbb/t70-portfolio.mjs", window: [WSTART, "2026-12-13"], cutDate: CUT.slice(0, 10), olderDays: oldDays, newerDays: newDays, targetOlder: TARGET_OLD,
  data: { pageSeries: all.filter((m) => m.src === "page").length, pubSeriesAddedNotDup: all.filter((m) => m.src === "pub").length, pubMergedDuplicates: merged, totalSeries: done.length, windowSeries: winRows.length, candidatePicks: { older: OLD.length, newer: NEW.length } },
  params: { tuned: bestP, regionOffsetsAtEnd: Object.fromEntries(Object.entries(RUN.REG).map(([k, v]) => [k, r3(v)]).sort((a, b) => b[1] - a[1])), fitForOlder: fitInfo(FO), fitForNewer: fitInfo(FN), fitForM8: fitInfo(FM) },
  rule: { threshold: CH.t, minAgree: CH.k, markets: MKTS, scopes: ["dom", "intl"], text: `publish when calibrated chance (intl capped) >= ${CH.t} and >= ${CH.k} of 6 formulas (Elo, region-rating, form10/15/20/30) agree; every pick carries counts.basedOnGames (both teams' prior games), games120A/B, intlGamesA/B, h2hGames` },
  older: summ(selOld, oldDays), newer: summ(selNew, newDays), newerIntlOnly: summ(selNew.filter((p) => p.scope === "intl"), newDays), newerDomOnly: summ(selNew.filter((p) => p.scope === "dom"), newDays),
  perMarket, calibrationNewer: { selected: calib(selNew), allCandidates: calib(NEW), allIntl: calib(NEW.filter((p) => p.scope === "intl")), byMarket: Object.fromEntries(MKTS.map((mk) => [mk, calib(NEW.filter((p) => p.market === mk))])) },
  calibrationOlder: { allCandidates: calib(OLD), allIntl: calib(OLD.filter((p) => p.scope === "intl")) },
  ruleB, tradeoffCurve: curve, thresholdOnlyCurve: thrCurve, oddsFloor: floorView,
  publishedBaselineNewer: { n: pubNew.length, hitRate: hr(pubNew), stated: r3(pubNew.reduce((s, p) => s + p.pf, 0) / (pubNew.length || 1)), perCalendarDay: r3(pubNew.length / newDays) },
  m8: { format: M8.format, bo1IntlSeriesHistory: bo1IntlHist, wildcardTeams: wc, pairsTotal: m8pairs.length, pairsPassMainRule: m8pairs.filter((x) => x.passMainRule).length, pairsInOddsProxyFloor: m8pairs.filter((x) => x.inOddsProxyFloor).length, pairsPassFloorRule: m8pairs.filter((x) => x.passFloorRule).length, pairs: m8pairs.sort((a, b) => b.pf - a.pf) },
  sampleRowsNewer: selNew.slice(-10).map((p) => ({ ...p, pf: r3(p.pf) })),
};
fs.writeFileSync(OUTF, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ out: OUTF, cut: out.cutDate, tuned: bestP, rule: [CH.t, CH.k], older: [out.older.n, out.older.hitRate, out.older.wilson95], newer: [out.newer.n, out.newer.hitRate, out.newer.wilson95, out.newer.clusterBoot95, out.newer.picksPerCalendarDay], intlNewer: [out.newerIntlOnly.n, out.newerIntlOnly.hitRate], mix: out.newer.byMarket, base: out.publishedBaselineNewer, floor: { odds: oddsHits.length, all: [floorAll.newer.n, floorAll.newer.hitRate], at675: floorView.ruleAt675 && [floorView.ruleAt675.t, floorView.ruleAt675.k, floorView.ruleAt675.older.n, floorView.ruleAt675.older.hitRate, floorView.ruleAt675.newer.n, floorView.ruleAt675.newer.hitRate], at70: floorView.ruleAt70, best: floorView.bestOlderHitAnyRule }, ruleB: ruleB && [ruleB.marketsKept.join(','), ruleB.t, ruleB.k, ruleB.older.n, ruleB.older.hitRate, ruleB.newer.n, ruleB.newer.hitRate, ruleB.newer.wilson95, ruleB.newer.clusterBoot95, ruleB.newer.picksPerCalendarDay, ruleB.newerIntl.n, ruleB.newerIntl.hitRate], m8: [out.m8.pairsTotal, out.m8.pairsPassMainRule, out.m8.pairsInOddsProxyFloor, out.m8.pairsPassFloorRule] }));
