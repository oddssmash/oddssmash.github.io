// decide-mlbb: the MLBB "Doctor Strange" decider. Settles the open formula decisions of round bs2 / bs2r2 in ONE common replay.
// Common replay = bs2r2-m11-core.mjs (site model.mjs replay + newest published series injected), copied to scratch with the m05/m09
// data fixes applied once (continuity merges verso time->team yandex, virtus.pro->aurevia team, eternal fire->bushido wildcats,
// wonderer panda->leon esports th, level up->nice try, team max->team flash kh; splits kept: alter ego cn, bigetron sons, influence
// chemin; Bushido Wildcats home TR). Every candidate sees the same data.
// Split for every decision: OLDER = series 2024-01-01 .. 2026-10-16T05:00Z (includes M7, MSC 2026, MCT S1) chooses; NEWER = after
// confirms; FRESH = after 2026-11-11T16:30Z (end of local pages) reported separately. Criteria are declared in CRITERIA below, before
// any scoring. Series-cluster bootstrap (fixed seed). Sportsbook prices are never inputs. No network (published series are read
// from the local copy of oddssmash.github.io data at G:/claude-work/oddssmash/pub).
// Writes data/mlbb/decide-mlbb.json; scratch in G:/claude-work/oddssmash/decide-mlbb. Run: node scripts/mlbb/decide-mlbb.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const T0 = Date.now();
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
const SCR = "G:/claude-work/oddssmash/decide-mlbb";
if (!fs.existsSync("G:/claude-work")) throw new Error("drive G (G:/claude-work) is not connected");
fs.mkdirSync(path.join(SCR, "core-out"), { recursive: true });
process.env.MLBB_OUT = path.join(SCR, "core-out");
process.env.MLBB_CUT = "2026-10-16T05:00:00.000Z";
const CUT = process.env.MLBB_CUT, LOCAL_END = "2026-11-11T16:30:00.000Z", START = "2024-01-01";
const SEED = 20261214, NBOOT = 2000;

// ================================================================ CRITERIA (declared before scoring)
const CRITERIA = {
  split: { older: `${START} .. ${CUT} (chooses)`, newer: `>= ${CUT} (confirms)`, fresh: `> ${LOCAL_END} (reported separately)` },
  population: "warm series (both teams 4+ earlier series), decisive result, from 2024-01-01; cross-region = the two teams' home regions differ",
  d1d2_joint: "ONE number on OLDER: series Brier (all) + series Brier (cross-region series). Lower wins. Raw series chance (no widening, no Bo7 shrink).",
  d3: "OLDER game Brier of the published after-draft game chance (warm games with both full drafts). Lower wins.",
  d4: "OLDER game-1 Brier (pre-draft game-1 chance) on game 1s whose side is known. Lower wins.",
  d5d6d7_joint: "ONE number on OLDER: mean SW Brier (series winner, all) + mean HC Brier + mean TOT Brier (Bo3+). Lower wins.",
  thresholds: "Rule RT (decisions 5b HC/TOT thresholds, 6b widened vs raw pick, 8 F1, 9 pick threshold): keep the current site setting unless OLDER data clearly says otherwise: raise a threshold only if the current one's older hit rate has a series-cluster 95% CI entirely below 0.70; add picks (lower threshold, publish HC, pick on widened) only if the added picks' older hit-rate 95% CI is entirely at or above 0.70. Among qualifying options take the one with the most older picks.",
  confirmation: "The older-chosen winner FAILS if on NEWER it is worse than the current site setting beyond noise: paired series-cluster bootstrap 95% CI of (winner - current) on the decision's own metric lies entirely above 0 (for hit-rate rules: entirely below 0). Then the current site setting is kept.",
  bootstrap: `series-cluster, ${NBOOT} resamples, seed ${SEED}`,
};

// ================================================================ common core (data fixes applied ONCE)
let src = fs.readFileSync(path.join(HERE, "bs2r2-m11-core.mjs"), "utf8");
const rep = (a, b) => { if (!src.includes(a)) throw new Error("core marker missing: " + a.slice(0, 60)); src = src.replace(a, b); };
rep('from "../lib/util.mjs"', `from "${pathToFileURL(path.join(ROOT, "scripts", "lib", "util.mjs")).href}"`);
rep('from "./events.mjs"', `from "${pathToFileURL(path.join(HERE, "events.mjs")).href}"`);
rep("for (const m of all) { m.a = canon(m.a); m.b = canon(m.b); }", `for (const k of ["alter ego cn", "bigetron sons", "influence chemin"]) delete ALIAS[k]; // m05 splits: never merged
for (const m of all) { m.a = canon(m.a); m.b = canon(m.b); }
// ===== DECIDE-MLBB DATA FIX (m05 / m09): continuity merges, rating handed over after the old team's last series =====
const FIXLOG = { merged: [], skipped: [] };
{ const M05 = { "verso time": "team yandex", "virtus.pro": "aurevia team", "eternal fire": "bushido wildcats", "wonderer panda": "leon esports th", "level up": "nice try", "team max": "team flash kh" };
  const lc = (x) => String(x).toLowerCase(), dispOf = (n) => { for (const m of all) for (const x of [m.a, m.b]) if (lc(x) === n) return x; return null; };
  for (const [o, nw] of Object.entries(M05)) { const Do = dispOf(o), Dn = dispOf(nw); if (!Do || !Dn) { FIXLOG.skipped.push(o + " -> " + nw + ": not both in data"); continue; }
    const last = all.filter((m) => m.date && (lc(m.a) === o || lc(m.b) === o)).map((m) => m.date).sort().at(-1); let early = 0, moved = 0;
    for (const m of all) for (const k of ["a", "b"]) { if (lc(m[k]) === o) { m[k] = Dn; moved++; } else if (lc(m[k]) === nw && m.date && m.date <= last) { m[k] = Dn + " (early)"; early++; } }
    FIXLOG.merged.push({ from: Do, to: Dn, oldLast: last, oldSeriesMoved: moved, newSeriesBeforeHandOverKeptApart: early }); } }`);
rep("const order = Object.fromEntries(", `{ const bw = [...HOME0.keys()].find((t) => t.toLowerCase() === "bushido wildcats"); if (bw) HOME0.set(bw, "TR"); FIXLOG.bushidoHome = bw ? "TR" : "not found"; }
const order = Object.fromEntries(`);
rep("export { replay, R, P, done,", "export { all, upcoming, HOME0, makeDraft, cwEdge, FIXLOG, seriesMix, replay, R, P, done,");
const COREF = path.join(SCR, "core-decide.mjs");
fs.writeFileSync(COREF, "// GENERATED by scripts/mlbb/decide-mlbb.mjs from bs2r2-m11-core.mjs (data fixes added). Do not edit.\n" + src);
const M = await import(pathToFileURL(COREF).href);
const { done, HOME0, makeDraft, cwEdge, lineupOf, series, seriesShaped, SWEEP_SIG, lg, logit, P: P0, FIXLOG, BANDW } = M;
if (M.CUT !== CUT) throw new Error("cut mismatch " + M.CUT);
const NODATE = done.filter((m) => !m.date).length; for (const m of done) if (!m.date) m.date = "2000-01-01T00:00:00.000Z"; // undated series sort first in the core; kept as warm-up only
console.log("core loaded", done.length, "series; fixes", JSON.stringify(FIXLOG), "P", JSON.stringify(P0), "site BANDW.d", BANDW.d);

// ================================================================ helpers
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const clip = (p) => Math.min(0.999, Math.max(0.001, p)), DAY = 86400000;
const per = (d) => (d < START ? null : d < CUT ? "older" : "newer");
const isFresh = (d) => d > LOCAL_END;
function rng(seed) { let s = seed | 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// clusters: [[num, den], ...] -> 95% CI of sum(num)/sum(den)
function bootCI(cl) { if (!cl.length) return [null, null]; const r = rng(SEED), out = []; for (let b = 0; b < NBOOT; b++) { let s = 0, d = 0; for (let i = 0; i < cl.length; i++) { const c = cl[Math.floor(r() * cl.length)]; s += c[0]; d += c[1]; } out.push(d ? s / d : 0); } out.sort((a, b) => a - b); return [r4(out[Math.floor(0.025 * NBOOT)]), r4(out[Math.ceil(0.975 * NBOOT) - 1])]; }
const sum = (a) => a.reduce((s, v) => s + v, 0);
// Gauss-Hermite (m03) for series-score models
const GHX = [0, 0.8162878828589647, -0.8162878828589647, 1.6735516287674714, -1.6735516287674714, 2.6519613568352334, -2.6519613568352334];
const GHW = [0.4571428571428571, 0.2401231786050126, 0.2401231786050126, 0.0307571239675865, 0.0307571239675865, 0.0005482688559722, 0.0005482688559722];
function scoreDistM03(Q, L, bo) { const k = Math.ceil(bo / 2), score = {}; const nodes = Q.sigma ? GHX.map((x, i) => [x, GHW[i]]) : [[0, 1]];
  for (const [z, w] of nodes) { const rec = (wa, wb, prev, pr) => { if (wa === k || wb === k) { const s = wa + "-" + wb; score[s] = (score[s] || 0) + pr; return; } const n = wa + wb + 1; let p = lg(Q.T * L * (n === 1 ? Q.t1 : 1) + Q.sigma * z + Q.mom * prev); if (wa === k - 1 && wb === k - 1) p = 0.5 + Q.decS * (p - 0.5); rec(wa + 1, wb, 1, pr * p); rec(wa, wb + 1, -1, pr * (1 - p)); }; rec(0, 0, 0, w); }
  return score; }
const Q_V2 = { T: 1.2, sigma: 1.25, mom: 0, t1: 1, decS: 1 }, Q_V9 = { T: 1.4, sigma: 0.75, mom: 0.3, t1: 0.55, decS: 0.75 }; // bs2r2-m03-series.json candidates.V2/V9.params
const SCORE_MODELS = { CUR_sweepSig: (L, bo) => seriesShaped(lg(L), bo, SWEEP_SIG[bo] || 0).scores, V0_indep: (L, bo) => series(lg(L), bo).scores, V2: (L, bo) => scoreDistM03(Q_V2, L, bo), V9: (L, bo) => scoreDistM03(Q_V9, L, bo) };
const LINE = { 3: 2.5, 5: 4.5, 7: 5.5 };
// m09 band calibrator (copied rule)
function pav(xs) { const B = []; for (const p of xs) { B.push({ x: p.x * p.w, y: p.y * p.w, w: p.w }); while (B.length > 1 && B.at(-2).y / B.at(-2).w >= B.at(-1).y / B.at(-1).w) { const b = B.pop(), a = B.at(-1); a.x += b.x; a.y += b.y; a.w += b.w; } } return B.map((b) => ({ x: b.x / b.w, y: b.y / b.w, w: b.w })); }
function interp(pts, q) { if (!pts.length) return q; if (q <= pts[0].x) return pts[0].y; if (q >= pts.at(-1).x) return pts.at(-1).y; for (let i = 1; i < pts.length; i++) if (q <= pts[i].x) { const a = pts[i - 1], b = pts[i]; return a.y + ((b.y - a.y) * (q - a.x)) / (b.x - a.x || 1); } return q; }
function bandFit(rows, w, k) { const bands = []; for (let lo = 0.5; lo < 1 - 1e-9; lo += w) { const hi = lo + w + 1e-9, in_ = rows.filter((r) => r.q >= lo && r.q < hi); const mq = in_.length ? in_.reduce((s, r) => s + r.q, 0) / in_.length : lo + w / 2; const ys = in_.reduce((s, r) => s + r.y, 0); bands.push({ x: mq, y: (ys + k * mq) / (in_.length + k), w: in_.length + k }); }
  const pts = pav(bands).map((b) => ({ x: b.x, y: Math.min(0.98, Math.max(0.02, b.y)) })); const f = (q) => interp(pts, q); f.pts = pts.map((p) => [r3(p.x), r3(p.y)]); return f; }
function widenD(p, d) { const f = Math.max(p, 1 - p), w = f < 0.55 ? (f - 0.5) / 0.05 : f <= 0.6 ? 1 : f < 0.7 ? (0.7 - f) / 0.1 : 0, f2 = f + d * Math.max(0, w); return p >= 0.5 ? f2 : 1 - f2; }
// logistic regression without intercept (Newton), rows: {x: [..], y}
function logfit(rows, k) { let th = new Array(k).fill(0); th[0] = 1; for (let it = 0; it < 40; it++) { const g = new Array(k).fill(0), H = Array.from({ length: k }, () => new Array(k).fill(0)); for (const r of rows) { let z = 0; for (let j = 0; j < k; j++) z += th[j] * r.x[j]; const p = lg(z), v = p * (1 - p); for (let i = 0; i < k; i++) { g[i] += (r.y - p) * r.x[i]; for (let j = 0; j < k; j++) H[i][j] += v * r.x[i] * r.x[j]; } }
    for (let i = 0; i < k; i++) H[i][i] += 1e-6; const A = H.map((row, i) => [...row, g[i]]); for (let c = 0; c < k; c++) { let pv = c; for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[pv][c])) pv = r; [A[c], A[pv]] = [A[pv], A[c]]; for (let r = 0; r < k; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let l = c; l <= k; l++) A[r][l] -= f * A[c][l]; } }
    let mx = 0; for (let j = 0; j < k; j++) { const d = A[j][k] / A[j][j]; th[j] += d; mx = Math.max(mx, Math.abs(d)); } if (mx < 1e-8) break; } return th; }

// ================================================================ patches (hero versions) for the D-term variants
const LPJ = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "mlbb", "heroes-lp.json"), "utf8")), strip = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
const HKEY = new Map(Object.keys(LPJ.heroes).map((h) => [strip(h), h])), PATCHD = new Map();
for (const p of LPJ.patches) for (const c of p.changes) { const h = HKEY.get(strip(c.hero)) || c.hero; (PATCHD.get(h) || PATCHD.set(h, []).get(h)).push(p.release); }
for (const v of PATCHD.values()) v.sort();
const verOf = (h, date) => { const v = PATCHD.get(h); if (!v) return 0; let n = 0; for (const d of v) if (d <= date.slice(0, 10)) n++; else break; return n; };
const DVARS = [{ id: "Dcur_hl365", H: 365, disc: 1 }, { id: "Dp25_hl365", H: 365, disc: 0.25 }, { id: "Dp25_all", H: Infinity, disc: 0.25 }];

// ================================================================ BT ratings (m06 rule: decayed, ridge lam 1, refit per date on games before it, frozen in series)
function btRun(H, lam = 1) { const GAMES = []; for (const m of done) for (const g of m.games) GAMES.push({ a: m.a, b: m.b, y: g.w === 1 ? 1 : 0, t: Date.parse(m.date) / DAY, ds: m.date.slice(0, 10) });
  const R = new Map(), X = new Map(); let gi = 0, lastDs = null; const past = [];
  const refit = (ds) => { const T = Date.parse(ds) / DAY, use = []; for (let i = past.length - 1; i >= 0; i--) { const w = Math.pow(0.5, (T - past[i].t) / H); if (w < 1e-3) break; use.push([past[i], w]); }
    for (let it = 0; it < 12; it++) { const G = new Map(), Hs = new Map(); for (const [g, w] of use) { const p = lg((R.get(g.a) || 0) - (R.get(g.b) || 0)), e = w * (g.y - p), hh = w * p * (1 - p); G.set(g.a, (G.get(g.a) || 0) + e); G.set(g.b, (G.get(g.b) || 0) - e); Hs.set(g.a, (Hs.get(g.a) || 0) + hh); Hs.set(g.b, (Hs.get(g.b) || 0) + hh); }
      for (const [k, gg] of G) { const r = R.get(k) || 0; R.set(k, r + (gg - lam * r) / (Hs.get(k) + lam)); } } };
  for (const m of done) { const ds = m.date.slice(0, 10); while (gi < GAMES.length && GAMES[gi].ds < ds) past.push(GAMES[gi++]); if (ds < "2023-10-01") { X.set(m, 0); continue; }
    if (ds !== lastDs) { lastDs = ds; refit(ds); } X.set(m, (R.get(m.a) || 0) - (R.get(m.b) || 0)); }
  while (gi < GAMES.length) past.push(GAMES[gi++]); refit("2026-12-15"); return { X, now: new Map(R) }; }
const tBT = Date.now(); const BT = { 45: btRun(45), 60: btRun(60) }; console.log("BT done", Math.round((Date.now() - tBT) / 1000), "s");

// ================================================================ the common replay (site Elo + options), one pass per cross-region package
// C: { cx, kr, bonus, bset } ; intl favourite scale is applied after the replay (as m10)
function run(C) {
  const P = { ...P0, cx: C.cx, kr: C.kr }, BS = new Set(C.bset || []);
  const PLR = new Map(), SGc = new Map(), T = new Map(), REG = {}, D = makeDraft(), RC = 0.5;
  const team = (n, region) => { if (!T.has(n)) T.set(n, { name: n, r: 0, n: 0, season: null, region }); return T.get(n); };
  const bon = (A, B, cross) => (cross && C.bonus ? C.bonus * ((BS.has(A.region) ? 1 : 0) - (BS.has(B.region) ? 1 : 0)) : 0);
  const EH = DVARS.map(() => new Map()); // hero -> Map(ver -> {R, N, t})
  const ehOf = (vi, h, t, cv) => { const V = DVARS[vi], M0 = EH[vi].get(h); if (!M0) return 0; let R = 0, N = 0; for (const [ver, o] of M0) { const f = V.H === Infinity ? 1 : Math.pow(0.5, (t - o.t) / V.H), w = ver === cv || V.disc === 1 ? 1 : V.disc; R += w * o.R * f; N += w * o.N * f; } return R / (N + 40); };
  const ehAdd = (vi, h, t, cv, res) => { const V = DVARS[vi]; let M0 = EH[vi].get(h); if (!M0) EH[vi].set(h, (M0 = new Map())); const key = V.disc === 1 ? 0 : cv; let o = M0.get(key); if (!o) M0.set(key, (o = { R: 0, N: 0, t })); const f = V.H === Infinity ? 1 : Math.pow(0.5, (t - o.t) / V.H); o.R = o.R * f + res; o.N = o.N * f + 1; o.t = t; };
  const PF = new Map(); // player -> {r, n, t}, hl365 residual vs the Elo game chance
  const pfOf = (L, t) => { if (!L) return 0; let s = 0; for (const p of L) { const o = PF.get(p); if (!o) continue; const f = Math.pow(0.5, (t - o.t) / 365); s += (o.r * f) / (o.n * f + 4); } return s / 5; };
  const pfAdd = (L, t, res) => { if (!L) return; for (const p of L) { let o = PF.get(p); if (!o) PF.set(p, (o = { r: 0, n: 0, t })); const f = Math.pow(0.5, (t - o.t) / 365); o.r = o.r * f + res; o.n = o.n * f + 1; o.t = t; } };
  const SER = [], GAM = [], LASTL = new Map();
  for (const m of done) {
    const kind = m.kind, r0 = (n) => (kind === "cup" ? HOME0.get(n) || m.region : m.region);
    const A = team(m.a, r0(m.a)), B = team(m.b, r0(m.b)), season = m.page.split("/").slice(0, -1).join("/"), t = Date.parse(m.date) / DAY;
    for (const tm of [A, B]) { if (kind === "league" && tm.season && tm.season !== season) { tm.r *= P.carry; const L = lineupOf(tm.name, m.page); if (L && tm.lastL) { const same = L.filter((n) => tm.lastL.includes(n)).length; if (same <= 2) tm.r *= RC; } } if (kind === "league") { tm.season = season; tm.region = m.region; } }
    for (const tm of [A, B]) { const L = lineupOf(tm.name, m.page); if (L) tm.lastL = L; }
    const reg = (tm) => (REG[tm.region] || 0) * P.regW, LA = lineupOf(m.a, m.page), LB = lineupOf(m.b, m.page);
    if (LA) LASTL.set(m.a, LA); if (LB) LASTL.set(m.b, LB);
    const cross = A.region !== B.region, d = (A.r + reg(A) - (B.r + reg(B))) * (cross ? P.cx : 1) + bon(A, B, cross) + cwEdge(PLR, SGc, A, B, LA, LB, season);
    const warm = A.n >= 4 && B.n >= 4, y = m.score[0] > m.score[1] ? 1 : m.score[0] < m.score[1] ? 0 : null;
    const si = SER.length; SER.push({ m, d, warm, cross, regA: A.region, regB: B.region, nA: A.n, nB: B.n, y, pf: pfOf(LA, t) - pfOf(LB, t), bt45: BT[45].X.get(m) || 0, bt60: BT[60].X.get(m) || 0, g: [] });
    for (const g of m.games) {
      const yy = g.w === 1 ? 1 : 0, dd = (A.r + reg(A) - (B.r + reg(B))) * (cross ? P.cx : 1) + bon(A, B, cross) + cwEdge(PLR, SGc, A, B, LA, LB, season), p0 = lg(dd), e = D.edge(g.h1, g.h2);
      const full = g.h1.length === 5 && g.h2.length === 5 && g.h1.every(Boolean) && g.h2.every(Boolean);
      let Dv = null; if (full) Dv = DVARS.map((V, vi) => sum(g.h1.map((h) => ehOf(vi, h, t, verOf(h, m.date)))) - sum(g.h2.map((h) => ehOf(vi, h, t, verOf(h, m.date)))));
      const gr = { n: g.n, y: yy, dd, lay: P.wd * (e.hero * 0.2 + e.syn * 0.1 + e.cnt * 0.04), D: Dv, side: g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0, w: g.w };
      SER[si].g.push(gr); GAM.push([si, gr]);
      if (full) { const res = yy - p0; for (const [hs, sg] of [[g.h1, 1], [g.h2, -1]]) for (const h of hs) { const cv = verOf(h, m.date); for (let vi = 0; vi < DVARS.length; vi++) ehAdd(vi, h, t, cv, sg * res); } }
      pfAdd(LA, t, yy - p0); pfAdd(LB, t, p0 - yy);
      const k = P.k * (A.n < 6 || B.n < 6 ? 1.5 : 1), err = yy - p0; A.r += k * err; B.r -= k * err;
      if (m.kind === "intl" && A.region !== B.region && A.region !== "INTL" && B.region !== "INTL") { REG[A.region] = (REG[A.region] || 0) + P.kr * err; REG[B.region] = (REG[B.region] || 0) - P.kr * err; }
      for (const [L, won] of [[LA, yy], [LB, 1 - yy]]) if (L) for (const n of L) { const r = PLR.get(n) || PLR.set(n, { n: 0, w: 0 }).get(n); r.n++; r.w += won; }
      for (const tm of [A, B]) SGc.set(tm.name + "|" + season, (SGc.get(tm.name + "|" + season) || 0) + 1);
      D.learn(g, m.date);
    }
    A.n++; B.n++;
  }
  const tNow = Date.parse("2026-12-15") / DAY;
  return { SER, GAM, T, REG, P, C, pfNow: (team) => pfOf(LASTL.get(team), tNow) };
}

// ================================================================ DECISIONS 1 + 2 (joint)
const PKG = {
  A_cx01_PHIDMY03: { cx: 0.1, kr: 0.15, bonus: 0.3, bset: ["PH", "ID", "MY"], intl: 1, src: "m11 (bs2r2-m11-cx.json)" },
  B_noPull_PHID125: { cx: 1, kr: 0, bonus: 1.25, bset: ["PH", "ID"], intl: 1, src: "m01 (bs2r2-m01-pull.json: kT 1, tau 0, PH/ID bonus)" },
  C_cx05_intl05: { cx: 0.5, kr: 0.15, bonus: 0, bset: [], intl: 0.5, src: "m10 (bs2r2-m10-tests.json d3_intl 0.5)" },
  D_site_cx05: { cx: 0.5, kr: 0.15, bonus: 0, bset: [], intl: 1, src: "current site (model.mjs F18)" },
};
const RATING = { Elo: [], Elo_BT45: ["bt45"], Elo_BT60: ["bt60"], Elo_PF365: ["pf"], Elo_BT45_PF365: ["bt45", "pf"], Elo_BT60_PF365: ["bt60", "pf"] };
const RUNS = {}; for (const [k, C] of Object.entries(PKG)) { const t = Date.now(); RUNS[k] = run(C); console.log("replay", k, Math.round((Date.now() - t) / 1000), "s"); }
// a variant = package x rating; blend coefficients (Elo scale a, BT b, PF c) fitted on OLDER warm games by likelihood; Elo alone = site (a 1)
function makeVariant(pk, rt) { const R = RUNS[pk], feats = RATING[rt], intl = PKG[pk].intl; let coef = [1];
  if (feats.length) { const rows = []; for (const [si, g] of R.GAM) { const s = R.SER[si]; if (!s.warm || per(s.m.date) !== "older") continue; rows.push({ x: [g.dd, ...feats.map((f) => s[f])], y: g.y }); } coef = logfit(rows, 1 + feats.length); }
  const scale = (s) => (s.m.kind === "intl" ? intl : 1);
  const Ls = (s) => scale(s) * (coef[0] * s.d + feats.reduce((a, f, j) => a + coef[1 + j] * s[f], 0));
  const Lg = (s, g) => scale(s) * (coef[0] * g.dd + feats.reduce((a, f, j) => a + coef[1 + j] * s[f], 0));
  return { id: pk + "+" + rt, pk, rt, R, coef: coef.map(r4), feats, Ls, Lg }; }
const evalRows = (V) => V.R.SER.filter((s) => s.warm && s.y != null && per(s.m.date)).map((s) => { const pS = series(lg(V.Ls(s)), s.m.bo).win; return { id: s.m.id, p: per(s.m.date), fresh: isFresh(s.m.date), cross: s.cross, intl: s.m.kind === "intl", b: (pS - s.y) ** 2 }; });
const mB = (rows) => (rows.length ? sum(rows.map((r) => r.b)) / rows.length : null);
function seg(rows) { const o = {}; for (const [k, f] of [["older", (r) => r.p === "older"], ["newer", (r) => r.p === "newer"], ["fresh", (r) => r.fresh]]) { const a = rows.filter(f), c = a.filter((r) => r.cross); o[k] = { n: a.length, brierAll: r4(mB(a)), nCross: c.length, brierCross: r4(mB(c)), J: r4(mB(a) + (mB(c) ?? 0)) }; } return o; }
// paired diff (variant - base) with bootstrap, series clusters; metric = all, cross, or J (= all + cross, cross term weighted per its own n)
function pairedJ(rowsV, rowsB, sel) { const bm = new Map(rowsB.map((r) => [r.id, r])); const a = rowsV.filter((r) => sel(r) && bm.has(r.id)); const nA = a.length, nC = a.filter((r) => r.cross).length;
  const clAll = a.map((r) => [r.b - bm.get(r.id).b, 1]), clC = a.filter((r) => r.cross).map((r) => [r.b - bm.get(r.id).b, 1]);
  const clJ = a.map((r) => [(r.b - bm.get(r.id).b) / nA + (r.cross ? (r.b - bm.get(r.id).b) / Math.max(1, nC) : 0), 1 / nA]); // ratio = sum of both mean diffs
  return { n: nA, nCross: nC, dAll: r4(sum(clAll.map((c) => c[0])) / nA), dAllCI95: bootCI(clAll), dCross: nC ? r4(sum(clC.map((c) => c[0])) / nC) : null, dCrossCI95: bootCI(clC), dJ: r4(sum(clJ.map((c) => c[0]))), dJCI95: bootCI(clJ.map((c) => [c[0] * nA, 1])).map((x) => (x == null ? null : r4(x))) }; }
const V12 = []; for (const pk of Object.keys(PKG)) for (const rt of Object.keys(RATING)) { const V = makeVariant(pk, rt); V.rows = evalRows(V); V.seg = seg(V.rows); V12.push(V); }
const BASE12 = V12.find((v) => v.id === "D_site_cx05+Elo");
const rank12 = [...V12].sort((a, b) => a.seg.older.J - b.seg.older.J);
const desc12 = (V) => ({ id: V.id, source: PKG[V.pk].src, coef: Object.fromEntries(["eloScale", ...V.feats].map((f, i) => [f, V.coef[i]])), older: V.seg.older, newer: V.seg.newer, fresh: V.seg.fresh, newerVsSite: pairedJ(V.rows, BASE12.rows, (r) => r.p === "newer"), freshVsSite: pairedJ(V.rows, BASE12.rows, (r) => r.fresh), olderVsSite: pairedJ(V.rows, BASE12.rows, (r) => r.p === "older") });
const w12 = rank12[0], w12d = desc12(w12), fail12 = w12 !== BASE12 && w12d.newerVsSite.dJCI95[0] > 0;
const CH12 = fail12 ? BASE12 : w12;
const DEC = {};
DEC.d1d2_crossPackage_teamRating = { criterion: CRITERIA.d1d2_joint, variants: V12.length, winnerOnOlder: w12d, runnersUp: rank12.slice(1, 4).map(desc12), site: desc12(BASE12), failedConfirmation: fail12, adopted: CH12.id,
  table: rank12.map((v) => ({ id: v.id, olderJ: v.seg.older.J, olderAll: v.seg.older.brierAll, olderCross: v.seg.older.brierCross, newerJ: v.seg.newer.J, newerAll: v.seg.newer.brierAll, newerCross: v.seg.newer.brierCross, freshAll: v.seg.fresh.brierAll, coef: v.coef })) };
console.log("D12 winner", w12.id, JSON.stringify(w12d.older), "newer", JSON.stringify(w12d.newer), "vs site", JSON.stringify(w12d.newerVsSite), "fail", fail12);

// ================================================================ DECISION 3: hero term D (on the adopted rating)
const VR = CH12, RR = VR.R;
const G3 = RR.GAM.filter(([si, g]) => RR.SER[si].warm && g.D && per(RR.SER[si].m.date)).map(([si, g]) => { const s = RR.SER[si]; return { s, g, pre: VR.Lg(s, g), id: s.m.id, p: per(s.m.date), fresh: isFresh(s.m.date), cross: s.cross }; });
const fitD = (vi) => { const rows = G3.filter((x) => x.p === "older").map((x) => ({ x: [x.pre, x.g.D[vi]], y: x.g.y })); return logfit(rows, 2); };
const DCOEF = DVARS.map((_, vi) => fitD(vi));
const D3OPT = { layer_labOnly: () => (x) => lg(x.pre + x.g.lay) };
DVARS.forEach((V, vi) => { const [a, b] = DCOEF[vi], pD = (x) => lg(a * x.pre + b * x.g.D[vi]); D3OPT[V.id + "_all"] = () => pD; D3OPT[V.id + "_domesticOnly"] = () => (x) => (x.cross ? lg(x.pre + x.g.lay) : pD(x)); });
const gRows = (f) => G3.map((x) => ({ id: x.id, p: x.p, fresh: x.fresh, cross: x.cross, b: (f(x) - x.g.y) ** 2, hit: (f(x) >= 0.5) === (x.g.y === 1) ? 1 : 0 }));
function gSeg(rows) { const o = {}; for (const [k, f] of [["older", (r) => r.p === "older"], ["newer", (r) => r.p === "newer"], ["fresh", (r) => r.fresh]]) { const a = rows.filter(f); o[k] = { n: a.length, brier: r4(mB(a)), hit: r3(sum(a.map((r) => r.hit)) / Math.max(1, a.length)), domesticBrier: r4(mB(a.filter((r) => !r.cross))), crossBrier: r4(mB(a.filter((r) => r.cross))) }; } return o; }
// paired diff for game rows (series clusters)
function pairedG(rv, rb, sel) { const cl = new Map(); rv.forEach((r, i) => { if (!sel(r)) return; const c = cl.get(r.id) || cl.set(r.id, [0, 0]).get(r.id); c[0] += r.b - rb[i].b; c[1]++; }); const C = [...cl.values()]; const n = sum(C.map((c) => c[1])); return { nGames: n, nSeries: C.length, d: n ? r4(sum(C.map((c) => c[0])) / n) : null, ci95: bootCI(C) }; }
const V3 = Object.entries(D3OPT).map(([id, mk]) => { const rows = gRows(mk()); return { id, rows, seg: gSeg(rows) }; });
const B3 = V3.find((v) => v.id === "layer_labOnly"), rank3 = [...V3].sort((a, b) => a.seg.older.brier - b.seg.older.brier);
const desc3 = (v) => ({ id: v.id, older: v.seg.older, newer: v.seg.newer, fresh: v.seg.fresh, newerVsSite: pairedG(v.rows, B3.rows, (r) => r.p === "newer"), freshVsSite: pairedG(v.rows, B3.rows, (r) => r.fresh) });
const w3 = rank3[0], w3d = desc3(w3), fail3 = w3 !== B3 && w3d.newerVsSite.ci95[0] > 0, CH3 = fail3 ? B3 : w3;
DEC.d3_heroTermD = { criterion: CRITERIA.d3, variants: V3.length, fittedOnOlder: Object.fromEntries(DVARS.map((V, vi) => [V.id, { a: r4(DCOEF[vi][0]), b: r4(DCOEF[vi][1]), k: 40, halfLifeDays: V.H === Infinity ? "all-time" : V.H, prePatchWeight: V.disc }])), winnerOnOlder: w3d, runnersUp: rank3.slice(1, 4).map(desc3), site: desc3(B3), failedConfirmation: fail3, adopted: CH3.id };
console.log("D3 winner", w3.id, JSON.stringify(w3d.older), JSON.stringify(w3d.newerVsSite), "fail", fail3);

// ================================================================ DECISION 4: game-1 blue side (on the adopted rating)
const G4 = CH12.R.SER.filter((s) => s.warm && per(s.m.date)).map((s) => ({ s, g1: s.g.find((g) => g.n === 1) })).filter((x) => x.g1 && (x.g1.w === 1 || x.g1.w === 2) && x.g1.side);
const V4 = [0, 0.15, 0.2].map((sv) => { const rows = G4.map(({ s, g1 }) => { const p = lg(CH12.Ls(s) + sv * g1.side); return { id: s.m.id, p: per(s.m.date), fresh: isFresh(s.m.date), cross: s.cross, b: (p - g1.y) ** 2, hit: (p >= 0.5) === (g1.y === 1) ? 1 : 0 }; }); return { id: "g1Blue_" + sv, s: sv, rows, seg: gSeg(rows) }; });
const B4 = V4[0], rank4 = [...V4].sort((a, b) => a.seg.older.brier - b.seg.older.brier);
const desc4 = (v) => ({ id: v.id, older: v.seg.older, newer: v.seg.newer, fresh: v.seg.fresh, newerVsSite: pairedG(v.rows, B4.rows, (r) => r.p === "newer"), freshVsSite: pairedG(v.rows, B4.rows, (r) => r.fresh) });
const w4 = rank4[0], w4d = desc4(w4), fail4 = w4 !== B4 && w4d.newerVsSite.ci95[0] > 0, CH4 = fail4 ? B4 : w4;
DEC.d4_game1BlueSide = { criterion: CRITERIA.d4, variants: V4.length, nGame1WithSide: { older: B4.seg.older.n, newer: B4.seg.newer.n, fresh: B4.seg.fresh.n }, winnerOnOlder: w4d, runnersUp: rank4.slice(1).map(desc4), site: desc4(B4), failedConfirmation: fail4, adopted: CH4.id };
console.log("D4 winner", w4.id, JSON.stringify(w4d.older), JSON.stringify(w4d.newerVsSite), "fail", fail4);

// ================================================================ DECISIONS 5 + 6 + 7 (joint): series-score model x widening x Bo7 shrink
const S5 = CH12.R.SER.filter((s) => s.warm && s.y != null && per(s.m.date));
const L5 = (s, b7) => CH12.Ls(s) * (s.m.bo === 7 ? b7 : 1);
const WIDEN = { off: () => (p) => p, d0025_site: () => (p) => widenD(p, 0.025), band5pp_k40: (b7) => { const rows = S5.filter((s) => per(s.m.date) === "older").map((s) => { const p = series(lg(L5(s, b7)), s.m.bo).win; return { q: Math.max(p, 1 - p), y: (p >= 0.5) === (s.y === 1) ? 1 : 0 }; }); const f = bandFit(rows, 0.05, 40); const g = (p) => (p >= 0.5 ? f(p) : 1 - f(1 - p)); g.pts = f.pts; return g; } };
const BO7 = { off: 1, s07: 0.7, s06: 0.6, s075_site: 0.75 };
function rows567(sm, wd, b7k) { const b7 = BO7[b7k], W = WIDEN[wd](b7), SM = SCORE_MODELS[sm]; return S5.map((s) => { const L = L5(s, b7), bo = s.m.bo, raw = series(lg(L), bo).win, pW = W(raw), sc = s.m.score, o = { id: s.m.id, p: per(s.m.date), fresh: isFresh(s.m.date), cross: s.cross, intl: s.m.kind === "intl", bo, sw: (pW - s.y) ** 2 };
  if (LINE[bo]) { const D0 = SM(L, bo), need = Math.ceil(bo / 2), favA = raw >= 0.5, p2 = Object.entries(D0).filter(([k]) => { const [x, y] = k.split("-").map(Number); return favA ? x === need && x - y >= 2 : y === need && y - x >= 2; }).reduce((a, [, v]) => a + v, 0), over = Object.entries(D0).filter(([k]) => k.split("-").reduce((a, b) => +a + +b, 0) > LINE[bo]).reduce((a, [, v]) => a + v, 0), fm = favA ? sc[0] - sc[1] : sc[1] - sc[0];
    o.hc = (p2 - (fm >= 2 ? 1 : 0)) ** 2; o.tot = (over - (sc[0] + sc[1] > LINE[bo] ? 1 : 0)) ** 2; }
  return o; }); }
const segJ = (rows) => { const o = {}; for (const [k, f] of [["older", (r) => r.p === "older"], ["newer", (r) => r.p === "newer"], ["fresh", (r) => r.fresh]]) { const a = rows.filter(f), b3 = a.filter((r) => r.hc != null), sw = sum(a.map((r) => r.sw)) / Math.max(1, a.length), hc = sum(b3.map((r) => r.hc)) / Math.max(1, b3.length), tot = sum(b3.map((r) => r.tot)) / Math.max(1, b3.length), b7 = a.filter((r) => r.bo === 7);
  o[k] = { n: a.length, nBo3plus: b3.length, nBo7: b7.length, sw: r4(sw), hc: r4(hc), tot: r4(tot), J: r4(sw + hc + tot), swBo7: b7.length ? r4(sum(b7.map((r) => r.sw)) / b7.length) : null }; } return o; };
function pairedJ567(rv, rb, sel) { const ia = rv.filter(sel), ib = rb.filter(sel), n = ia.length, n3 = ia.filter((r) => r.hc != null).length;
  const cl = ia.map((r, i) => { const b = ib[i]; let v = (r.sw - b.sw) / n; if (r.hc != null) v += (r.hc - b.hc + r.tot - b.tot) / n3; return [v * n, 1]; });
  const sw = ia.map((r, i) => [r.sw - ib[i].sw, 1]), b3i = ia.map((r, i) => [r, ib[i]]).filter(([r]) => r.hc != null), hc = b3i.map(([r, b]) => [r.hc - b.hc, 1]), tot = b3i.map(([r, b]) => [r.tot - b.tot, 1]);
  const mean = (c) => (c.length ? r4(sum(c.map((x) => x[0])) / c.length) : null);
  return { n, nBo3plus: n3, dJ: mean(cl), dJCI95: bootCI(cl), dSW: mean(sw), dSWCI95: bootCI(sw), dHC: mean(hc), dHCCI95: bootCI(hc), dTOT: mean(tot), dTOTCI95: bootCI(tot) }; }
const V567 = []; for (const sm of Object.keys(SCORE_MODELS)) for (const wd of Object.keys(WIDEN)) for (const b7 of Object.keys(BO7)) { const rows = rows567(sm, wd, b7); V567.push({ id: `${sm}|${wd}|bo7_${b7}`, sm, wd, b7, rows, seg: segJ(rows) }); }
const B567 = V567.find((v) => v.id === "CUR_sweepSig|d0025_site|bo7_s075_site"), rank567 = [...V567].sort((a, b) => a.seg.older.J - b.seg.older.J);
const desc567 = (v) => ({ id: v.id, older: v.seg.older, newer: v.seg.newer, fresh: v.seg.fresh, newerVsSite: pairedJ567(v.rows, B567.rows, (r) => r.p === "newer"), freshVsSite: pairedJ567(v.rows, B567.rows, (r) => r.fresh) });
const w567 = rank567[0], w567d = desc567(w567), fail567 = w567 !== B567 && w567d.newerVsSite.dJCI95[0] > 0;
// per-part confirmation: if the joint winner fails, fall back to the site setting; also report each part's marginal
const CH567 = fail567 ? B567 : w567;
const marg = (key, vals) => Object.fromEntries(vals.map((v) => { const x = V567.filter((z) => z[key] === v).sort((a, b) => a.seg.older.J - b.seg.older.J)[0]; return [v, { bestWith: x.id, olderJ: x.seg.older.J, newerJ: x.seg.newer.J, freshJ: x.seg.fresh.J }]; }));
DEC.d5d6d7_scoreModel_widening_bo7 = { criterion: CRITERIA.d5d6d7_joint, variants: V567.length, winnerOnOlder: w567d, runnersUp: rank567.slice(1, 4).map(desc567), site: desc567(B567), failedConfirmation: fail567, adopted: CH567.id,
  marginals: { scoreModel: marg("sm", Object.keys(SCORE_MODELS)), widening: marg("wd", Object.keys(WIDEN)), bo7: marg("b7", Object.keys(BO7)) }, bandCalibratorPoints: WIDEN.band5pp_k40(BO7[CH567.b7]).pts, note: "band5pp_k40 is fitted on older series, so its older score is in-sample; d0025_site is the site's older-fitted d (bs2-m10-reverse.json bandWidenD)." };
console.log("D567 winner", w567.id, JSON.stringify(w567d.older), JSON.stringify(w567d.newerVsSite), "fail", fail567);

// ================================================================ PICKS (thresholds: 5b, 6b, 8, 9) on the adopted models
// cfg: { V (rating variant), side (G1 blue term), sm, wd, b7, t, hcT (null = reference only), totT, crossT (null = none), pickOn: "widened" | "raw" }
function picksOf(cfg) { const b7 = BO7[cfg.b7], W = WIDEN[cfg.wd](b7), SM = SCORE_MODELS[cfg.sm], out = [];
  for (const s of cfg.V.R.SER) { if (!s.warm || s.y == null || !per(s.m.date) || Math.min(s.nA, s.nB) < 6) continue; const L = cfg.V.Ls(s) * (s.m.bo === 7 ? b7 : 1), bo = s.m.bo, raw = series(lg(L), bo).win, pW = W(raw), tag = { id: s.m.id, pd: per(s.m.date), fresh: isFresh(s.m.date), cross: s.cross, intl: s.m.kind === "intl" };
    const thr = (mk) => Math.max(cfg.t, s.cross && cfg.crossT ? cfg.crossT : 0, mk === "TOT" ? cfg.totT ?? 0 : 0, mk === "HC" ? cfg.hcT ?? 9 : 0);
    const pSW = cfg.pickOn === "raw" ? raw : pW; out.push({ ...tag, mk: "SW", p: Math.min(0.9, Math.max(pSW, 1 - pSW)), said: Math.min(0.9, Math.max(pW, 1 - pW)), hit: (pW >= 0.5) === (s.y === 1) ? 1 : 0, thr: thr("SW") });
    const g1 = s.g.find((g) => g.n === 1); if (bo >= 2 && g1 && (g1.w === 1 || g1.w === 2)) { const pg = lg(L + (cfg.side || 0) * g1.side); out.push({ ...tag, mk: "G1", p: Math.min(0.9, Math.max(pg, 1 - pg)), said: Math.min(0.9, Math.max(pg, 1 - pg)), hit: (pg >= 0.5) === (g1.y === 1) ? 1 : 0, thr: thr("G1") }); }
    if (LINE[bo]) { const D0 = SM(L, bo), need = Math.ceil(bo / 2), favA = raw >= 0.5, sc = s.m.score, fm = favA ? sc[0] - sc[1] : sc[1] - sc[0], over = Object.entries(D0).filter(([k]) => k.split("-").reduce((a, b) => +a + +b, 0) > LINE[bo]).reduce((a, [, v]) => a + v, 0), p2 = Object.entries(D0).filter(([k]) => { const [x, y] = k.split("-").map(Number); return favA ? x === need && x - y >= 2 : y === need && y - x >= 2; }).reduce((a, [, v]) => a + v, 0);
      out.push({ ...tag, mk: "TOT", p: Math.min(0.85, Math.max(over, 1 - over)), said: Math.min(0.85, Math.max(over, 1 - over)), hit: (over >= 0.5) === (sc[0] + sc[1] > LINE[bo]) ? 1 : 0, thr: thr("TOT") });
      out.push({ ...tag, mk: "HC", p: Math.min(0.85, Math.max(p2, 1 - p2)), said: Math.min(0.85, Math.max(p2, 1 - p2)), hit: p2 >= 0.5 ? (fm >= 2 ? 1 : 0) : fm < 2 ? 1 : 0, thr: thr("HC") }); } }
  for (const r of out) r.pick = r.p >= r.thr; return out; }
function hitSeg(rows, sel) { const a = rows.filter((r) => r.pick && sel(r)), cl = new Map(); for (const r of a) { const c = cl.get(r.id) || cl.set(r.id, [0, 0]).get(r.id); c[0] += r.hit; c[1]++; } return { picks: a.length, hit: a.length ? r3(sum(a.map((r) => r.hit)) / a.length) : null, said: a.length ? r3(sum(a.map((r) => r.said)) / a.length) : null, ci95: bootCI([...cl.values()]) }; }
const PER = { older: (r) => r.pd === "older", newer: (r) => r.pd === "newer", fresh: (r) => r.fresh };
const hitAll = (rows, extra = () => true) => Object.fromEntries(Object.entries(PER).map(([k, f]) => [k, hitSeg(rows, (r) => f(r) && extra(r))]));
// added picks of option X over current C (same rows order): those picked by X and not by C
const added = (rx, rc, f) => rx.map((r, i) => ({ ...r, pick: r.pick && !rc[i].pick })).filter((r, i) => f(r));
const SITEPICK = { V: BASE12, side: 0, sm: "CUR_sweepSig", wd: "d0025_site", b7: "s075_site", t: 0.65, hcT: null, totT: 0.65, crossT: null, pickOn: "widened" };
const NEWPICK = { V: CH12, side: CH4.s, sm: CH567.sm, wd: CH567.wd, b7: CH567.b7, t: 0.65, hcT: null, totT: 0.65, crossT: null, pickOn: "widened" };
const TH = {};
// 9: pick threshold
{ const base = picksOf(NEWPICK), opts = { 0.6: picksOf({ ...NEWPICK, t: 0.6 }), 0.7: picksOf({ ...NEWPICK, t: 0.7 }) }, cur = hitAll(base, (r) => r.mk !== "HC");
  const raise = cur.older.ci95[1] != null && cur.older.ci95[1] < 0.7, add06 = hitSeg(added(opts[0.6], base, () => true), (r) => r.pd === "older" && r.mk !== "HC"), lower = add06.ci95[0] != null && add06.ci95[0] >= 0.7;
  const chosen = raise ? 0.7 : lower ? 0.6 : 0.65; TH.d9_pickThreshold = { rule: CRITERIA.thresholds, current: 0.65, t065: cur, t060: hitAll(opts[0.6], (r) => r.mk !== "HC"), t070: hitAll(opts[0.7], (r) => r.mk !== "HC"), addedPicksAt060Older: add06, chosen }; NEWPICK.t = chosen; }
// 5b: TOT threshold and HC publication
{ const base = picksOf(NEWPICK), tot = (r) => r.mk === "TOT", curT = hitAll(base, tot), raise = curT.older.ci95[1] != null && curT.older.ci95[1] < 0.7;
  const T70 = picksOf({ ...NEWPICK, totT: 0.7 }), T75 = picksOf({ ...NEWPICK, totT: 0.75 }); let totChosen = 0.65; if (raise) totChosen = hitSeg(T70, (r) => tot(r) && r.pd === "older").hit >= 0.7 ? 0.7 : 0.75;
  const hc = {}; for (const t of [0.7, 0.75]) { const R0 = picksOf({ ...NEWPICK, hcT: t }); hc[t] = hitAll(R0, (r) => r.mk === "HC"); }
  const hcOk = [0.7, 0.75].filter((t) => hc[t].older.picks >= 30 && hc[t].older.ci95[0] >= 0.7).sort((a, b) => hc[b].older.picks - hc[a].older.picks); const hcChosen = hcOk[0] ?? null;
  TH.d5b_hcTotThresholds = { rule: CRITERIA.thresholds, TOT: { current: 0.65, t065: curT, t070: hitAll(T70, tot), t075: hitAll(T75, tot), chosen: totChosen }, HC: { current: "reference only (not published)", t070: hc[0.7], t075: hc[0.75], chosen: hcChosen ?? "reference only" } };
  NEWPICK.totT = totChosen; NEWPICK.hcT = hcChosen; }
// 6b: pick on widened vs raw chance (only meaningful when widening is on)
{ if (NEWPICK.wd === "off") TH.d6b_pickOnWidened = { chosen: "n/a (no widening adopted)" }; else { const wdR = picksOf(NEWPICK), rawR = picksOf({ ...NEWPICK, pickOn: "raw" }), extra = hitSeg(added(wdR, rawR, () => true), (r) => r.pd === "older" && r.mk === "SW");
  const keep = !(extra.ci95[1] != null && extra.ci95[1] < 0.7); TH.d6b_pickOnWidened = { rule: CRITERIA.thresholds, current: "widened", picksOnlyBecauseOfWidening_older: extra, picksOnlyBecauseOfWidening_newer: hitSeg(added(wdR, rawR, () => true), (r) => r.pd === "newer" && r.mk === "SW"), widenedSW: hitAll(wdR, (r) => r.mk === "SW"), rawSW: hitAll(rawR, (r) => r.mk === "SW"), chosen: keep ? "widened" : "raw" }; NEWPICK.pickOn = keep ? "widened" : "raw"; } }
// 8: F1 cross threshold 0.70
{ const base = picksOf(NEWPICK), f1 = picksOf({ ...NEWPICK, crossT: 0.7 }), cr = (r) => r.cross && r.mk !== "HC", cur = hitAll(base, cr), need = cur.older.ci95[1] != null && cur.older.ci95[1] < 0.7;
  TH.d8_F1crossThreshold = { rule: CRITERIA.thresholds + " For F1: keep the 0.70 cross-region threshold only if cross-region picks at 0.65 have an older hit-rate CI entirely below 0.70.", note: "model.mjs has no cross-region threshold today (PICK_T 0.65 for every market).", cross065: cur, cross070_F1: hitAll(f1, cr), droppedByF1_older: hitSeg(added(base, f1, () => true), (r) => r.pd === "older" && cr(r)), droppedByF1_newer: hitSeg(added(base, f1, () => true), (r) => r.pd === "newer" && cr(r)), chosen: need ? "keep F1 (0.70 on cross-region picks)" : "drop F1" }; NEWPICK.crossT = need ? 0.7 : null; }
// confirmation of the combined threshold changes vs site thresholds on the same (new) model: hit rate on newer must not be clearly worse
{ const fin = picksOf(NEWPICK), sameModelSiteT = picksOf({ ...NEWPICK, t: 0.65, totT: 0.65, hcT: null, crossT: null, pickOn: "widened" }); TH.thresholdConfirm = { final: hitAll(fin, (r) => r.mk !== "HC" || NEWPICK.hcT != null), siteThresholdsSameModel: hitAll(sameModelSiteT, (r) => r.mk !== "HC") }; }

// ================================================================ final config + expected hit rate, calibration
const finalConfig = {
  crossRegion: { package: CH12.pk, cx: PKG[CH12.pk].cx, regionStep_kr: PKG[CH12.pk].kr, regionBonusLogit: PKG[CH12.pk].bonus, bonusRegions: PKG[CH12.pk].bset, intlFavouriteScale: PKG[CH12.pk].intl },
  teamRating: { variant: CH12.rt, gameLogit: "eloScale x EloLogit" + CH12.feats.map((f) => ` + ${f} coef x ${f === "pf" ? "playerForm365 (mean of 5 starters, residual vs Elo, shrink 4)" : f.toUpperCase() + " diff (decayed BT, ridge 1, refit daily)"}`).join(""), coef: Object.fromEntries(["eloScale", ...CH12.feats].map((f, i) => [f, CH12.coef[i]])), elo: { k: P0.k, carry: P0.carry, wd: P0.wd, regW: P0.regW } },
  heroTermD: (() => { const id = CH3.id; if (id === "layer_labOnly") return { published: "draft layer (D lab only)", D: "Dcur_hl365 shadow" }; const vi = DVARS.findIndex((V) => id.startsWith(V.id)); return { published: id.endsWith("_domesticOnly") ? "D on domestic games, draft layer on cross-region" : "D on all games", variant: DVARS[vi].id, a: r4(DCOEF[vi][0]), b: r4(DCOEF[vi][1]), k: 40, halfLifeDays: DVARS[vi].H === Infinity ? "all-time" : DVARS[vi].H, prePatchWeight: DVARS[vi].disc }; })(),
  game1BlueSide: CH4.s ? { logit: CH4.s, when: "game 1 only, side known" } : "off",
  seriesScoreModel: CH567.sm, seriesWidening: CH567.wd, bo7Shrink: BO7[CH567.b7] === 1 ? "off" : BO7[CH567.b7],
  picks: { threshold: NEWPICK.t, markets: ["SW", "G1", "TOT", ...(NEWPICK.hcT ? ["HC"] : [])], totThreshold: NEWPICK.totT, hcThreshold: NEWPICK.hcT ?? "reference only", crossRegionThresholdF1: NEWPICK.crossT ?? "none", pickOn: NEWPICK.pickOn, caps: { SW: 0.9, G1: 0.9, TOT: 0.85, HC: 0.85 }, minSeriesPerTeam: 6 },
};
const finR = picksOf(NEWPICK), siteR = picksOf(SITEPICK), counted = (cfg) => (r) => r.mk !== "HC" || cfg.hcT != null;
const BANDS = [[0.65, 0.7], [0.7, 0.75], [0.75, 0.8], [0.8, 0.85], [0.85, 1.01]];
const calib = (rows, sel) => BANDS.map(([lo, hi]) => { const a = rows.filter((r) => r.pick && sel(r) && r.said >= lo && r.said < hi); return { band: `${lo}-${Math.min(1, hi)}`, picks: a.length, stated: a.length ? r3(sum(a.map((r) => r.said)) / a.length) : null, real: a.length ? r3(sum(a.map((r) => r.hit)) / a.length) : null }; });
const shareAt065 = (rows, sel) => { const a = rows.filter(sel); return { calls: a.length, at065: a.filter((r) => r.p >= 0.65).length, share: r3(a.filter((r) => r.p >= 0.65).length / Math.max(1, a.length)) }; };
const expect = (rows, cfg) => { const c = counted(cfg); return Object.fromEntries(["newer", "fresh", "older"].map((k) => [k, { all: hitSeg(rows, (r) => PER[k](r) && c(r)), domestic: hitSeg(rows, (r) => PER[k](r) && c(r) && !r.intl), international: hitSeg(rows, (r) => PER[k](r) && c(r) && r.intl), crossRegion: hitSeg(rows, (r) => PER[k](r) && c(r) && r.cross), byMarket: Object.fromEntries(["SW", "G1", "TOT", "HC"].map((mk) => [mk, hitSeg(rows, (r) => PER[k](r) && r.mk === mk)])) }])); };
const expected = { final: expect(finR, NEWPICK), currentSite: expect(siteR, SITEPICK) };
const calibration = Object.fromEntries(["older", "newer", "fresh"].map((k) => [k, { final: calib(finR, (r) => PER[k](r) && counted(NEWPICK)(r)), currentSite: calib(siteR, (r) => PER[k](r) && counted(SITEPICK)(r)), shareOfCallsAt065_final: shareAt065(finR, (r) => PER[k](r) && counted(NEWPICK)(r)), shareOfCallsAt065_site: shareAt065(siteR, (r) => PER[k](r) && counted(SITEPICK)(r)) }]));

// ================================================================ M8 note: title chances, final vs current config (m09 format, fixed seed)
const M8J = JSON.parse(fs.readFileSync("G:/claude-work/oddssmash/pub/m8.json", "utf8"));
function m8Sim(V, cfg, NS = 20000) { const R = V.R, T = R.T, byLc = new Map([...T.keys()].map((k) => [k.toLowerCase(), k])), b7 = BO7[cfg.b7];
  const info = (t) => { if (!t.team) return { name: "TBD (" + t.via + ")", known: false }; const k = byLc.get(t.team.toLowerCase()); const x = k && T.get(k); return x ? { name: t.team, key: k, known: true, r: x.r, region: x.region } : { name: t.team, known: false }; };
  const BTn = V.feats.includes("bt45") ? BT[45].now : V.feats.includes("bt60") ? BT[60].now : null;
  const L = (A, B) => { const ea = A.known ? A.r + (R.REG[A.region] || 0) * R.P.regW : 0, eb = B.known ? B.r + (R.REG[B.region] || 0) * R.P.regW : 0, cross = !A.known || !B.known || A.region !== B.region, bs = new Set(R.C.bset || []);
    let E = (ea - eb) * (cross ? R.C.cx : 1) + (cross && R.C.bonus ? R.C.bonus * ((A.known && bs.has(A.region) ? 1 : 0) - (B.known && bs.has(B.region) ? 1 : 0)) : 0);
    let z = V.coef[0] * E; V.feats.forEach((f, j) => { const c = V.coef[1 + j]; if (f === "pf") z += c * ((A.known ? R.pfNow(A.key) : 0) - (B.known ? R.pfNow(B.key) : 0)); else z += c * ((A.known ? BTn.get(A.key) || 0 : 0) - (B.known ? BTn.get(B.key) || 0 : 0)); });
    return z * PKG[V.pk].intl; };
  const main = M8J.main.map(info), wild = M8J.wildcard.map(info), rnd = rng(909);
  const playBo = (A, B, bo) => { const p = lg(L(A, B) * (bo === 7 ? b7 : 1)), need = Math.ceil(bo / 2); let a = 0, b = 0; while (a < need && b < need) rnd() < p ? a++ : b++; return a === need ? A : B; };
  const shuffle = (x) => { const a = [...x]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const Cn = new Map(), bump = (t, k) => { const c = Cn.get(t.name) || Cn.set(t.name, { adv: 0, champ: 0, final: 0 }).get(t.name); c[k]++; };
  for (let s = 0; s < NS; s++) { const g = shuffle(wild), groups = [g.slice(0, 5), g.slice(5)], ru = [], qual = [];
    for (const G of groups) { const w = new Map(G.map((t) => [t, 0])); for (let i = 0; i < G.length; i++) for (let j = i + 1; j < G.length; j++) { const x = playBo(G[i], G[j], 1); w.set(x, w.get(x) + 1); } const o = [...G].sort((a, b) => w.get(b) - w.get(a) || rnd() - 0.5); qual.push(o[0]); ru.push(o[1]); }
    qual.push(playBo(ru[0], ru[1], 3)); for (const t of qual) bump(t, "adv");
    const field = [...main, ...qual], W_ = new Map(field.map((t) => [t, 0])), L_ = new Map(field.map((t) => [t, 0])), out = [];
    while (true) { const live = field.filter((t) => W_.get(t) < 3 && L_.get(t) < 3); if (!live.length) break; const byRec = new Map(); for (const t of shuffle(live)) { const k = W_.get(t) + "-" + L_.get(t); (byRec.get(k) || byRec.set(k, []).get(k)).push(t); }
      let played = 0; for (const [, ts] of byRec) for (let i = 0; i + 1 < ts.length; i += 2) { const a = ts[i], b = ts[i + 1], bo = W_.get(a) === 2 || L_.get(a) === 2 ? 3 : 1, x = playBo(a, b, bo), y = x === a ? b : a; played++; W_.set(x, W_.get(x) + 1); L_.set(y, L_.get(y) + 1); if (W_.get(x) === 3) out.push([x, L_.get(x)]); }
      if (!played) { for (const t of live) { L_.set(t, 3); } } }
    const ko = out.sort((a, b) => a[1] - b[1] || rnd() - 0.5).map((x) => x[0]).slice(0, 8); if (ko.length < 8) continue;
    const ub1 = [[0, 7], [3, 4], [1, 6], [2, 5]].map(([i, j]) => { const x = playBo(ko[i], ko[j], 5); return [x, x === ko[i] ? ko[j] : ko[i]]; });
    const ub2 = [[ub1[0][0], ub1[1][0]], [ub1[2][0], ub1[3][0]]].map(([a, b]) => { const x = playBo(a, b, 5); return [x, x === a ? b : a]; });
    const lb1 = [[ub1[0][1], ub1[1][1]], [ub1[2][1], ub1[3][1]]].map(([a, b]) => playBo(a, b, 3)), lb2 = [playBo(lb1[0], ub2[1][1], 5), playBo(lb1[1], ub2[0][1], 5)];
    const ubf = playBo(ub2[0][0], ub2[1][0], 5), ubl = ubf === ub2[0][0] ? ub2[1][0] : ub2[0][0], lb3 = playBo(lb2[0], lb2[1], 5), lbf = playBo(lb3, ubl, 5); bump(ubf, "final"); bump(lbf, "final"); bump(playBo(ubf, lbf, 7), "champ"); }
  return Object.fromEntries([...main, ...wild].map((t) => [t.name, { champion: r3((Cn.get(t.name)?.champ || 0) / NS), final: r3((Cn.get(t.name)?.final || 0) / NS), region: t.region || null, inData: t.known }])); }
const simCur = m8Sim(BASE12, { b7: "s075_site" }), simFin = m8Sim(CH12, { b7: CH567.b7 });
const m8rows = Object.keys(simCur).map((k) => ({ team: k, region: simCur[k].region, current: simCur[k].champion, final: simFin[k].champion, change: r3(simFin[k].champion - simCur[k].champion) })).sort((a, b) => b.final - a.final);
const regSum = (key) => { const o = {}; for (const r of m8rows) o[r.region || "?"] = r3((o[r.region || "?"] || 0) + r[key]); return o; };
const m8Note = { method: "M8 Monte Carlo, m09 format (wildcard 2x5 Bo1 RR + runners-up Bo3; 16-team Swiss to 3, Bo3 at 2W/2L; 8-team double elimination, GF Bo7); 20,000 runs, seed 909; ratings at the end of the common replay; cwEdge and archetype nudges left out", maxAbsChange: Math.max(...m8rows.map((r) => Math.abs(r.change))), teams: m8rows.slice(0, 12), byRegion: { current: regSum("current"), final: regSum("final") } };

// ================================================================ write
const nVariants = V12.length + V3.length + V4.length + V567.length + 3 + 4 + 1 + 2 + 1;
const OUT = { built: new Date().toISOString(), command: "node scripts/mlbb/decide-mlbb.mjs", pricesUsed: false, network: "none (published series read from the local copy of oddssmash.github.io data)", core: "bs2r2-m11-core.mjs + data fixes -> " + COREF, dataFixes: FIXLOG, undatedSeriesWarmUpOnly: NODATE, criteria: CRITERIA, cut: CUT, localEnd: LOCAL_END, siteP: P0,
  variantsTried: { total: nVariants, d1d2: V12.length, d3: V3.length, d4: V4.length, d5d6d7: V567.length, thresholds: 11 },
  decisions: DEC, thresholds: TH, finalConfig, expectedHitRate: expected, calibration, m8Note, runtimeSec: Math.round((Date.now() - T0) / 1000) };
const OUTF = path.join(ROOT, "data", "mlbb", "decide-mlbb.json");
fs.writeFileSync(OUTF, JSON.stringify(OUT, null, 1));
console.log("thresholds", JSON.stringify(Object.fromEntries(Object.entries(TH).map(([k, v]) => [k, v.chosen ?? v]))));
console.log("finalConfig", JSON.stringify(finalConfig));
console.log("expected newer", JSON.stringify(expected.final.newer.all), "fresh", JSON.stringify(expected.final.fresh.all), "site newer", JSON.stringify(expected.currentSite.newer.all));
console.log("m8", JSON.stringify(m8Note.teams.slice(0, 6)), "maxAbsChange", m8Note.maxAbsChange);
console.log("wrote", OUTF, "variants", nVariants, "in", OUT.runtimeSec, "s");
