// bs2-m08-price-subsets: MARKET ANALYST lens. Which formula-based MLBB pick subsets are likely to be priced >= 1.55 (owner's
// counting rule) and still hit above break-even? No MLBB sportsbook prices exist locally, so a "book" is PROXIED by a
// simpler, market-like formula (plain Elo, or recent form 20) calibrated the same way as ours on data before each period,
// plus a 6% two-way margin (implied = q * 1.06). Our own fair price (pf) is also tried as a proxy. Prices only filter and grade.
// Doctor Strange rule: every subset (proxy x market/side x scope x our-chance floor x edge floor) is enumerated, ranked on the
// OLDER 60% of the window only, then the chosen ones are read on the NEWER 40%. Fixed seed for the bootstrap.
// Pick generation (data merge, walk-forward replay, calibration, intl cap) copied verbatim from scripts/mlbb/t70-portfolio.mjs.
// Read-only, no network. Run: node scripts/mlbb/bs2-m08-price-subsets.mjs -> data/mlbb/bs2-m08-price-subsets.json
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const PUB = "G:/claude-work/oddssmash/pub";
const WSTART = process.env.WSTART || "2026-09-14", WEND = "2026-12-14";
const OUTF = path.join(MD, "bs2-m08-price-subsets.json");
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

// ================================================================ bs2-m08 additions
// Proxy "book" calibrations: same features and fitting as ours, but fed with a simpler formula's chance (elo / form20).
const PROXIES = ["elo", "form20"];
function fitProxy(F, before) {
  const fitRows = RUN.rows.filter((r) => r.m.date < before && r.counts.seriesA >= 3 && r.counts.seriesB >= 3);
  const EV = fitRows.flatMap((r) => events(r, F)); F.PCAL = {};
  for (const pm of PROXIES) for (const mk of MKTS) for (const sc of ["dom", "intl"]) {
    const xs = EV.filter((e) => e.market === mk && scopeOf(e) === sc); F.PCAL[pm + "|" + mk + "|" + sc] = xs.length >= 30 ? fitLR(xs.map((e) => CF[mk](e, e.pm[pm])), xs.map((e) => e.y)) : null;
  }
}
fitProxy(FO, WSTART); fitProxy(FN, CUT);
const proxP = (e, F, pm) => { const w = F.PCAL[pm + "|" + e.market + "|" + scopeOf(e)] || F.PCAL[pm + "|" + e.market + "|dom"]; return lg(dot(w, CF[e.market](e, e.pm[pm]))); };
const MARGIN = 1.06; // two-way book margin, proportional: implied = fair * 1.06
const priceOf = (q) => 1 / Math.min(0.99, q * MARGIN);
function toPick2(e, F) {
  const P = toPick(e, F), p = calP(e, F), yes = p >= 0.5;
  const side = (q) => (yes ? q : 1 - q);
  const q = { own: P.pf }; for (const pm of PROXIES) q[pm] = side(proxP(e, F, pm)); q.eloForm = (q.elo + q.form20) / 2;
  const sub = e.market === "HC" ? (yes ? "HCfav" : "HCdog") : e.market;
  return { ...P, sub, q, price: Object.fromEntries(Object.entries(q).map(([k, v]) => [k, priceOf(v)])) };
}
const OLD = winRows.filter((r) => r.m.date < CUT).flatMap((r) => events(r, FO)).map((e) => toPick2(e, FO));
const NEW = winRows.filter((r) => r.m.date >= CUT).flatMap((r) => events(r, FN)).map((e) => toPick2(e, FN));

// grading at a proxy price: counted only if price >= 1.55 (owner rule)
const FLOOR = 1.55;
function grade(ps, px) {
  const c = ps.filter((p) => p.price[px] >= FLOOR), n = c.length; if (!n) return { n: 0 };
  const prof = c.map((p) => p.hit * p.price[px] - 1), h = c.reduce((s, p) => s + p.hit, 0), roi = prof.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(prof.reduce((s, x) => s + (x - roi) ** 2, 0) / Math.max(1, n - 1));
  return { n, hits: h, hitRate: r3(h / n), breakEven: r3(c.reduce((s, p) => s + 1 / p.price[px], 0) / n), meanPrice: r3(c.reduce((s, p) => s + p.price[px], 0) / n),
    statedOurs: r3(c.reduce((s, p) => s + p.pf, 0) / n), roi: r3(roi), roiLo1se: r3(roi - sd / Math.sqrt(n)), series: new Set(c.map((p) => p.id)).size, _c: c, _px: px };
}
function bootROI(g, N = 2000, seed0 = 808) { // cluster bootstrap by series, fixed seed
  if (!g.n) return [null, null]; const m = new Map(); for (const p of g._c) (m.get(p.id) || m.set(p.id, []).get(p.id)).push(p.hit * p.price[g._px] - 1); const cl = [...m.values()];
  let seed = seed0; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const v = [];
  for (let k = 0; k < N; k++) { let s = 0, n = 0; for (let i = 0; i < cl.length; i++) { const c = cl[Math.floor(rnd() * cl.length)]; for (const x of c) s += x; n += c.length; } v.push(s / n); }
  v.sort((a, b) => a - b); return [r3(v[Math.floor(N * 0.025)]), r3(v[Math.floor(N * 0.975)])];
}
const clean = (g) => { if (!g || !g.n) return { n: 0 }; const { _c, _px, ...o } = g; return o; };

// enumerate all subsets
const SUBS = ["ALL", "SW", "G1", "GN", "HCfav", "HCdog", "TOT"], SCOPES = ["ALL", "dom", "intl"], PXS = ["own", "elo", "form20", "eloForm"];
const PF_LO = [0.5, 0.55, 0.6], EDGE = [null, 0, 0.03, 0.06, 0.1], SIDE = ["any", "proxyDog"];
const grid = [];
for (const px of PXS) for (const sb of SUBS) for (const sc of SCOPES) for (const lo of PF_LO) for (const ed of EDGE) for (const sd of SIDE) {
  if (px === "own" && (ed !== null || sd !== "any")) continue; // own proxy: edge is 0 and side is ours by definition
  const f = (p) => (sb === "ALL" || p.sub === sb) && (sc === "ALL" || p.scope === sc) && p.pf >= lo && (ed === null || p.pf - p.q[px] >= ed) && (sd === "any" || p.q[px] < 0.5);
  const o = grade(OLD.filter(f), px), nw = grade(NEW.filter(f), px);
  grid.push({ px, sub: sb, scope: sc, pfMin: lo, edgeMin: ed, side: sd, f, o, nw });
}
const MINN = 40;
const eligible = grid.filter((g) => g.o.n >= MINN);
const ranked = [...eligible].sort((a, b) => b.o.roiLo1se - a.o.roiLo1se);
const row = (g) => ({ subset: { proxy: g.px, market: g.sub, scope: g.scope, ourChanceMin: g.pfMin, edgeVsProxyMin: g.edgeMin, side: g.side },
  older: clean(g.o), newer: clean(g.nw), newerROI95: bootROI(g.nw), olderROI95: bootROI(g.o) });
const chosen = ranked[0];
// generalisation check over the whole grid: of subsets with older ROI lower bound > 0, how many keep ROI > 0 on newer (n >= 20)?
const olderPos = eligible.filter((g) => g.o.roiLo1se > 0), withNew = olderPos.filter((g) => g.nw.n >= 20);
const genCheck = { gridSize: grid.length, eligibleOlderN40: eligible.length, olderROIlo1sePositive: olderPos.length, ofThoseNewerN20: withNew.length, newerROIPositive: withNew.filter((g) => g.nw.roi > 0).length,
  newerHitAboveBreakEven: withNew.filter((g) => g.nw.hitRate > g.nw.breakEven).length,
  baseRate_allEligibleNewerROIPositive: r3(eligible.filter((g) => g.nw.n >= 20 && g.nw.roi > 0).length / (eligible.filter((g) => g.nw.n >= 20).length || 1)) };
// per-proxy best (chosen on older only)
const bestPerProxy = Object.fromEntries(PXS.map((px) => { const g = ranked.find((x) => x.px === px); return [px, g ? row(g) : null]; }));
// named subsets the brief asked about (fixed in advance, not searched)
const pick = (px, sb, sc, lo, ed, sd) => grid.find((g) => g.px === px && g.sub === sb && g.scope === sc && g.pfMin === lo && g.edgeMin === ed && g.side === sd);
const named = {
  own_band_0p55_to_floor_all: row(pick("own", "ALL", "ALL", 0.55, null, "any")),
  own_all_markets_intl: row(pick("own", "ALL", "intl", 0.5, null, "any")),
  elo_HCdog_plus1p5_all: row(pick("elo", "HCdog", "ALL", 0.5, null, "any")),
  elo_HCdog_plus1p5_intl: row(pick("elo", "HCdog", "intl", 0.5, null, "any")),
  elo_intl_edge0p06_any: row(pick("elo", "ALL", "intl", 0.5, 0.06, "any")),
  elo_dom_proxyDog_edge0p06: row(pick("elo", "ALL", "dom", 0.5, 0.06, "proxyDog")),
  form20_dom_proxyDog_edge0p06: row(pick("form20", "ALL", "dom", 0.5, 0.06, "proxyDog")),
  eloForm_SW_edge0p06_any: row(pick("eloForm", "SW", "ALL", 0.5, 0.06, "any")),
};
// leagues inside the chosen subset (descriptive only)
const byLeague = (g) => { const o = {}; for (const p of (g.nw._c || [])) { o[p.league] ||= { n: 0, hit: 0, prof: 0 }; o[p.league].n++; o[p.league].hit += p.hit; o[p.league].prof += p.hit * p.price[g.px] - 1; }
  return Object.fromEntries(Object.entries(o).sort((a, b) => b[1].n - a[1].n).map(([k, v]) => [k, { n: v.n, hitRate: r3(v.hit / v.n), roi: r3(v.prof / v.n) }])); };
const byMkt = (g) => { const o = {}; for (const p of (g._c || [])) { o[p.sub] ||= { n: 0, hit: 0 }; o[p.sub].n++; o[p.sub].hit += p.hit; } return o; };
const byScope = (g) => { const o = {}; for (const p of (g._c || [])) { o[p.scope] ||= { n: 0, hit: 0 }; o[p.scope].n++; o[p.scope].hit += p.hit; } return o; };
// how much of each proxy's pool is priced >= 1.55, and margin sensitivity for the chosen subset
const pool = Object.fromEntries(PXS.map((px) => [px, { olderShareAtFloor: r3(OLD.filter((p) => p.price[px] >= FLOOR).length / OLD.length), newerShareAtFloor: r3(NEW.filter((p) => p.price[px] >= FLOOR).length / NEW.length) }]));
const marginSens = [1.0, 1.04, 1.06, 1.08].map((mg) => { const ps = NEW.filter(chosen.f).map((p) => ({ ...p, price: { ...p.price, [chosen.px]: 1 / Math.min(0.99, p.q[chosen.px] * mg) } })); const g = grade(ps, chosen.px); return { margin: mg, n: g.n, hitRate: g.hitRate, breakEven: g.breakEven, roi: g.roi }; });

const out = {
  generated: "scripts/mlbb/bs2-m08-price-subsets.mjs", window: [WSTART, "2026-12-13"], cutDate: CUT.slice(0, 10), floor: FLOOR, bookMarginProxy: MARGIN, minOlderN: MINN,
  caveat: "No MLBB sportsbook prices exist locally. Proxy prices = 1/(proxy fair chance x 1.06). A real book may be sharper than plain Elo/form, so proxy ROI is an upper bound; it ranks where to look, it is not a profit claim.",
  data: { candidatePicks: { older: OLD.length, newer: NEW.length }, tuned: bestP },
  poolPricedAtFloor: pool, generalisation: genCheck,
  chosenOnOlder: { ...row(chosen), newerByLeague: byLeague(chosen), newerByMarket: byMkt(chosen.nw), olderByMarket: byMkt(chosen.o), newerScope: byScope(chosen.nw), marginSensitivityNewer: marginSens },
  top10Older: ranked.slice(0, 10).map(row), bestPerProxy, named,
};
fs.writeFileSync(OUTF, JSON.stringify(out, null, 1));
const brief = (r) => r && [r.subset, "old", r.older.n, r.older.hitRate, r.older.breakEven, r.older.roi, "new", r.newer.n, r.newer.hitRate, r.newer.breakEven, r.newer.roi, r.newerROI95];
console.log(JSON.stringify({ out: OUTF, cut: out.cutDate, pool, gen: genCheck, chosen: brief(out.chosenOnOlder), margin: marginSens, perProxy: Object.fromEntries(Object.entries(bestPerProxy).map(([k, v]) => [k, brief(v)])), named: Object.fromEntries(Object.entries(named).map(([k, v]) => [k, brief(v)])) }, null, 0));
