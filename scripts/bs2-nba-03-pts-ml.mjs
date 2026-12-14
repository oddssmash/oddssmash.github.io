// bs2-nba-03: POINTS props, ML-engineer lens. Walk-forward GBDT + elastic-net vs the t70 formula baseline.
// Inputs: box scores only (data/games), all features from games BEFORE the row's game. Lines/prices never enter a model;
// lines from the published mainline log are used only to grade. Fixed seeds. Output: data/bs2-nba-03-pts-ml.json
import fs from "node:fs";
import path from "node:path";
import { ROOT, loadGames, replay, pOver, r3, sig, logit, fitLogit } from "./t70-nba-lib.mjs";

const SEASON = 2027, CUT = "2026-12-02", FIRST_TEST = "2026-11-10", STEP_DAYS = 7, MIN_PRIOR = 5;
const LOG = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bs2-nba-03-log.json"), "utf8"));
const OUT = path.join(ROOT, "data", "bs2-nba-03-pts-ml.json");
const DAY = 864e5, dn = (d) => Date.parse(d.slice(0, 10)), addDays = (d, k) => new Date(dn(d) + k * DAY).toISOString().slice(0, 10);
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const lastAvg = (a, n, k) => avg(a.slice(-n).map((r) => r[k]));

// ---------------- 1. build rows (walk-forward features) ----------------
const games = loadGames();
const PS = new Map();               // player state (cross-season log of games)
const TEAMG = new Map();            // team -> list of {day, players:Set}
const DEF = new Map();              // opp:pos -> EW residual of pts vs formula baseline
let lgResid = 0;
const rows = [];
replay(games, (g, ctx) => {
  const day = g.date.slice(0, 10), played = new Set(g.players.filter((p) => p.min > 0 && !p.dnp).map((p) => String(p.id)));
  const isAbsent = (id) => !played.has(String(id));
  const T = ctx.team(String(g.home), String(g.away), day, g.season, isAbsent);
  const cur = g.season === SEASON && g.stype === 2;
  const pend = [];
  for (const pl of g.players) {
    if (!pl.min || pl.dnp) continue;
    const id = String(pl.id), t = String(pl.t), home = t === String(g.home), opp = home ? String(g.away) : String(g.home);
    const st = PS.get(id);
    const ref = ctx.player(id, "pts", 10.5, "over", home ? T.missH : T.missA, day, g.season);
    if (!ref) continue;
    const pos = (pl.pos || "F")[0];
    const dk = opp + ":" + pos;
    pend.push({ dk, ref: ref.refMean, y: pl.pts });
    if (!cur || !st) continue;
    const S = st.log.filter((r) => r.season === SEASON);
    if (S.length < MIN_PRIOR) continue;
    // absences: team regulars (>=15 EW min, seen in team's last 12 days) not in this box
    let outUsg = 0, outMin = 0, outPts = 0, nOut = 0;
    for (const [oid, q] of PS) { if (oid === id || q.team !== t || q.nS < 3 || dn(day) - dn(q.lastDay) > 12 * DAY || q.ewMin < 15 || q.season !== SEASON) continue;
      if (isAbsent(oid)) { outUsg += q.ewUsg; outMin += q.ewMin; outPts += q.ewPts; nOut++; } }
    const usgS = avg(S.map((r) => r.usg)), minS = avg(S.map((r) => r.min)), ptsS = avg(S.map((r) => r.pts));
    const m5 = S.slice(-5).map((r) => r.min), m5a = avg(m5), m5sd = Math.sqrt(avg(m5.map((x) => (x - m5a) ** 2)));
    const restD = Math.min(5, (dn(day) - dn(st.lastDay)) / DAY);
    const mNet = home ? T.mNet : -T.mNet;
    const f = {
      ref: ref.refMean, ewMin: st.ewMin, minS, min3: lastAvg(S, 3, "min"), min10: lastAvg(S, 10, "min"), m5sd, startFr5: lastAvg(S, 5, "st"),
      minTrend: lastAvg(S, 3, "min") - lastAvg(S, 10, "min"), gpS: S.length,
      ptsS, pts5: lastAvg(st.log, 5, "pts"), pts10: lastAvg(st.log, 10, "pts"), pts15: lastAvg(st.log, 15, "pts"), pts20: lastAvg(st.log, 20, "pts"),
      pts30: lastAvg(st.log, 30, "pts"), pts50: lastAvg(st.log, 50, "pts"), ppmS: ptsS / Math.max(minS, 1), ppm10: lastAvg(S, 10, "pts") / Math.max(lastAvg(S, 10, "min"), 1),
      usgS: usgS / Math.max(minS, 1), ftaR: avg(S.map((r) => r.fta)) / Math.max(minS, 1), tpaR: avg(S.map((r) => r.tpa)) / Math.max(minS, 1),
      ptsSd10: Math.sqrt(avg(S.slice(-10).map((r) => (r.pts - lastAvg(S, 10, "pts")) ** 2))),
      outUsg, outMin, outPts, nOut, usgXout: (usgS / Math.max(minS, 1)) * outUsg,
      defPos: DEF.get(dk) ?? 0, defAll: avg(["G", "F", "C"].map((p) => DEF.get(opp + ":" + p) ?? 0)),
      mNet, absNet: Math.abs(mNet), home: home ? 1 : 0, restD, b2b: restD <= 1.1 ? 1 : 0,
    };
    rows.push({ game: String(g.id), day, pid: id, name: pl.n, team: t, y: pl.pts, min: pl.min, f });
  }
  // updates AFTER features for this game
  for (const d of pend) { const e = d.y - d.ref; lgResid += 0.01 * (e - lgResid); const o = DEF.get(d.dk) ?? 0; DEF.set(d.dk, o + 0.05 * (e - lgResid - o)); }
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const id = String(pl.id);
    const st = PS.get(id) || { log: [], ewMin: pl.min, ewUsg: 0, ewPts: 0, nS: 0, season: null };
    if (st.season !== g.season) { st.season = g.season; st.nS = 0; }
    const usg = (pl.fga || 0) + 0.44 * (pl.fta || 0) + (pl.to || 0);
    st.log.push({ season: g.season, pts: pl.pts || 0, min: pl.min, usg, fta: pl.fta || 0, tpa: pl.tpa || 0, st: pl.st ? 1 : 0 }); if (st.log.length > 60) st.log.shift();
    st.ewMin += 0.25 * (pl.min - st.ewMin); st.ewUsg += 0.25 * (usg - st.ewUsg); st.ewPts += 0.25 * ((pl.pts || 0) - st.ewPts);
    st.nS++; st.lastDay = day; st.team = String(pl.t); PS.set(id, st); }
});
const FEATS = Object.keys(rows[0].f);

// ---------------- 2. models ----------------
function binsFor(X, j, nb = 24) { const v = X.map((x) => x[j]).sort((a, b) => a - b), out = []; for (let i = 1; i < nb; i++) { const q = v[Math.floor((i * v.length) / nb)]; if (!out.length || q > out[out.length - 1]) out.push(q); } return out; }
function gbdt(X, y, { rounds = 250, lr = 0.04, depth = 3, minLeaf = 40, sub = 0.8, seed = 7 } = {}) {
  const R = rng(seed), k = X[0].length, n = y.length, B = Array.from({ length: k }, (_, j) => binsFor(X, j)), base = avg(y), pred = new Array(n).fill(base), trees = [], gain = new Array(k).fill(0);
  const XB = X.map((x) => x.map((v, j) => { const b = B[j]; let lo = 0, hi = b.length; while (lo < hi) { const md = (lo + hi) >> 1; if (v <= b[md]) hi = md; else lo = md + 1; } return lo; }));
  function build(idx, res, d) {
    let sum = 0; for (const i of idx) sum += res[i]; if (d === depth || idx.length < 2 * minLeaf) return { v: sum / idx.length };
    let best = null;
    for (let j = 0; j < k; j++) { const nb = B[j].length + 1, hs = new Float64Array(nb), hn = new Int32Array(nb); for (const i of idx) { const b = XB[i][j]; hs[b] += res[i]; hn[b]++; }
      let sl = 0, nl = 0; for (let b = 0; b < nb - 1; b++) { sl += hs[b]; nl += hn[b]; const nr = idx.length - nl; if (nl < minLeaf || nr < minLeaf) continue; const sr = sum - sl, gn = (sl * sl) / nl + (sr * sr) / nr - (sum * sum) / idx.length;
        if (!best || gn > best.gn) best = { j, b, thr: B[j][b], gn }; } }
    if (!best || best.gn <= 0) return { v: sum / idx.length };
    gain[best.j] += best.gn;
    const L = idx.filter((i) => XB[i][best.j] <= best.b), Rr = idx.filter((i) => XB[i][best.j] > best.b);
    return { j: best.j, thr: best.thr, l: build(L, res, d + 1), r: build(Rr, res, d + 1) };
  }
  const ev = (t, x) => (t.v !== undefined ? t.v : x[t.j] <= t.thr ? ev(t.l, x) : ev(t.r, x));
  for (let m = 0; m < rounds; m++) { const res = y.map((v, i) => v - pred[i]), idx = []; for (let i = 0; i < y.length; i++) if (R() < sub) idx.push(i);
    const t = build(idx, res, 0); trees.push(t); for (let i = 0; i < y.length; i++) pred[i] += lr * ev(t, X[i]); }
  return { predict: (x) => trees.reduce((s, t) => s + lr * ev(t, x), base), gain };
}
function enet(X, y, { lambda = 0.05, l1 = 0.5, iters = 300 } = {}) {
  const k = X[0].length, n = X.length, mu = [], sd = [];
  for (let j = 0; j < k; j++) { const c = X.map((x) => x[j]), m = avg(c); mu.push(m); sd.push(Math.sqrt(avg(c.map((v) => (v - m) ** 2))) || 1); }
  const Z = X.map((x) => x.map((v, j) => (v - mu[j]) / sd[j])), ym = avg(y), b = new Array(k).fill(0), r = y.map((v) => v - ym);
  for (let it = 0; it < iters; it++) { let mx = 0; for (let j = 0; j < k; j++) { let rho = 0; for (let i = 0; i < n; i++) rho += Z[i][j] * (r[i] + Z[i][j] * b[j]); rho /= n;
      const nb = Math.sign(rho) * Math.max(0, Math.abs(rho) - lambda * l1) / (1 + lambda * (1 - l1)); const d = nb - b[j]; if (d) { for (let i = 0; i < n; i++) r[i] -= d * Z[i][j]; b[j] = nb; mx = Math.max(mx, Math.abs(d)); } }
    if (mx < 1e-6) break; }
  return { predict: (x) => ym + x.reduce((s, v, j) => s + b[j] * (v - mu[j]) / sd[j], 0), coef: Object.fromEntries(FEATS.map((f, j) => [f, r3(b[j])])) };
}
function ols(X, y, ridge = 1e-6) { const k = X[0].length, A = Array.from({ length: k }, () => new Array(k).fill(0)), v = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) for (let j = 0; j < k; j++) { v[j] += X[i][j] * y[i]; for (let l = 0; l < k; l++) A[j][l] += X[i][j] * X[i][l]; }
  for (let j = 1; j < k; j++) A[j][j] += ridge;
  const M = A.map((r, i) => [...r, v[i]]); for (let c = 0; c < k; c++) { let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < k; r++) if (r !== c) { const fct = M[r][c] / M[c][c]; for (let q = c; q <= k; q++) M[r][q] -= fct * M[c][q]; } } return M.map((r, i) => r[k] / r[i]); }
const dispFit = (m, y) => { let num = 0, den = 0; for (let i = 0; i < m.length; i++) { num += (y[i] - m[i]) ** 2 - m[i]; den += m[i] * m[i]; } return Math.max(0.01, num / den); };

// simple formulas (searched later): blend of ref and lastN, with an outUsg bump
const SIMPLE_N = ["pts10", "pts15", "pts20", "pts30", "pts50", "ptsS"];
const ENET_L = [0.01, 0.03, 0.1, 0.3], ENET_A = [0.2, 0.5, 0.9], GB_R = [80, 250], GB_D = [2, 3], GB_LR = [0.02, 0.05];
const DISP_MULT = [1, 1.25, 1.5, 2, 2.5], THRS = [0.5, 0.55, 0.6, 0.65, 0.7];
// ---------------- 3. walk-forward ----------------
const xOf = (r) => FEATS.map((k) => r.f[k]);
const preds = new Map(); const gainTot = new Array(FEATS.length).fill(0); let enCoefs = null, folds = 0;
const lastDay = rows[rows.length - 1].day;
for (let s = FIRST_TEST; s <= lastDay; s = addDays(s, STEP_DAYS)) {
  const e = addDays(s, STEP_DAYS), tr = rows.filter((r) => r.day < s), te = rows.filter((r) => r.day >= s && r.day < e); if (!te.length) continue;
  const X = tr.map(xOf), y = tr.map((r) => r.y);
  const G = gbdt(X, y, { seed: 7 }), E = enet(X, y);
  G.gain.forEach((v, j) => (gainTot[j] += v)); enCoefs = E.coef; folds++;
  const mG = tr.map((r, i) => G.predict(X[i])), mE = tr.map((r, i) => E.predict(X[i])), mR = tr.map((r) => r.f.ref);
  // simple formulas fitted on train: y = a*ref + b*lastN + c*outUsgShare, per N (no intercept-free hacks: intercept included)
  const simp = {};
  for (const N of SIMPLE_N) { const Xs = tr.map((r) => [1, r.f.ref, r.f[N]]), b = ols(Xs, y); simp[N] = b; }
  const Xs2 = tr.map((r) => [1, r.f.ref, r.f.pts20, r.f.usgXout, r.f.defPos, r.f.minTrend]), b2 = ols(Xs2, y);
  const mS2 = tr.map((r) => b2[0] + b2[1] * r.f.ref + b2[2] * r.f.pts20 + b2[3] * r.f.usgXout + b2[4] * r.f.defPos + b2[5] * r.f.minTrend);
  const disp = { ref: dispFit(mR, y), gbdt: dispFit(mG.map((v) => Math.max(0.5, v)), y), enet: dispFit(mE.map((v) => Math.max(0.5, v)), y), simple: dispFit(mS2.map((v) => Math.max(0.5, v)), y) };
  // variant grid (Doctor Strange sweep): every enet and gbdt grid point, fitted on train only
  const VAR = new Map(), vDisp = {};
  for (const lambda of ENET_L) for (const l1 of ENET_A) VAR.set(`enet_l${lambda}_a${l1}`, enet(X, y, { lambda, l1 }));
  for (const rounds of GB_R) for (const depth of GB_D) for (const lr of GB_LR) VAR.set(`gbdt_r${rounds}_d${depth}_lr${lr}`, gbdt(X, y, { rounds, depth, lr, seed: 7 }));
  for (const [nm, V] of VAR) vDisp[nm] = dispFit(X.map((x) => Math.max(0.5, V.predict(x))), y);
  for (const r of te) { const x = xOf(r);
    const m = { ref: r.f.ref, gbdt: Math.max(0.5, G.predict(x)), enet: Math.max(0.5, E.predict(x)), simple: Math.max(0.5, b2[0] + b2[1] * r.f.ref + b2[2] * r.f.pts20 + b2[3] * r.f.usgXout + b2[4] * r.f.defPos + b2[5] * r.f.minTrend) };
    for (const N of SIMPLE_N) { const b = simp[N]; m["blend_" + N] = Math.max(0.5, b[0] + b[1] * r.f.ref + b[2] * r.f[N]); }
    for (const [nm, V] of VAR) m[nm] = Math.max(0.5, V.predict(x));
    for (const [nm, d] of Object.entries(vDisp)) disp[nm] = d;
    for (const N of SIMPLE_N) disp["blend_" + N] = disp.simple;
    preds.set(r.game + ":" + r.pid, { m, disp, day: r.day, y: r.y, name: r.name, min: r.min, f: r.f }); }
}

// ---------------- 4. evaluation ----------------
const MODELS = ["ref", "gbdt", "enet", "simple", ...SIMPLE_N.map((n) => "blend_" + n)];
const period = (d) => (d < CUT ? "older" : "newer");
const reg = {};
for (const P of ["older", "newer", "all"]) { reg[P] = {}; const L = [...preds.values()].filter((p) => P === "all" || period(p.day) === P);
  for (const M of MODELS) { const e = L.map((p) => p.y - p.m[M]); reg[P][M] = { n: L.length, mae: r3(avg(e.map(Math.abs))), rmse: r3(Math.sqrt(avg(e.map((v) => v * v)))), bias: r3(avg(e)) }; } }

// line-graded: published pts props
const props = []; for (const g of LOG.games) for (const p of g.props || []) if (p.fam === "pts" && (p.status === "hit" || p.status === "miss")) {
  const q = preds.get(String(g.game) + ":" + String(p.player.id)); props.push({ g: String(g.game), day: g.date.slice(0, 10), pid: String(p.player.id), line: p.line, side: p.side, pPub: p.p, actual: p.actual, pubHit: p.status === "hit" ? 1 : 0, q }); }
const graded = props.filter((x) => x.q);
function boot(vals, B = 2000, seed = 11) { const R = rng(seed), n = vals.length, s = []; if (!n) return [null, null]; for (let b = 0; b < B; b++) { let t = 0; for (let i = 0; i < n; i++) t += vals[Math.floor(R() * n)]; s.push(t / n); } s.sort((a, b) => a - b); return [r3(s[Math.floor(0.025 * B)]), r3(s[Math.floor(0.975 * B)])]; }
function gradeModel(M, list, thr) {
  const picks = []; for (const x of list) { const mu = x.q.m[M] ?? x.q.m.ref, d = x.q.disp[M] ?? x.q.disp.ref, po = pOver(mu, x.line, d);
    const side = po >= 0.5 ? "over" : "under", p = Math.max(po, 1 - po); if (p < thr) continue; const hit = side === "over" ? (x.actual > x.line ? 1 : 0) : (x.actual < x.line ? 1 : 0); picks.push({ p, hit, side }); }
  const hits = picks.map((z) => z.hit); return { n: picks.length, hit: r3(avg(hits)), said: r3(avg(picks.map((z) => z.p))), ci95: boot(hits), overs: picks.filter((z) => z.side === "over").length, brier: r3(avg(picks.map((z) => (z.p - z.hit) ** 2))) };
}
const lineGraded = { nGraded: graded.length, nPublished: props.length };
for (const P of ["older", "newer", "all"]) { const L = graded.filter((x) => P === "all" || period(x.day) === P); lineGraded[P] = { published: { n: L.length, hit: r3(avg(L.map((x) => x.pubHit))), said: r3(avg(L.map((x) => x.pPub))), ci95: boot(L.map((x) => x.pubHit)) } };
  for (const M of ["ref", "gbdt", "enet", "simple", "blend_pts20"]) { lineGraded[P][M] = {}; for (const thr of [0.5, 0.55, 0.6, 0.65]) lineGraded[P][M]["p" + thr] = gradeModel(M, L, thr); } }

// paired: same published prop, published side; does the model agree? hit rate where model agrees vs disagrees
const agree = {}; for (const M of ["ref", "gbdt", "simple"]) { const A = { agree: [], disagree: [] };
  for (const x of graded) { const po = pOver(x.q.m[M], x.line, x.q.disp[M]); const ms = po >= 0.5 ? "over" : "under"; (ms === x.side ? A.agree : A.disagree).push(x.pubHit); }
  agree[M] = { agree: { n: A.agree.length, hit: r3(avg(A.agree)), ci95: boot(A.agree) }, disagree: { n: A.disagree.length, hit: r3(avg(A.disagree)), ci95: boot(A.disagree) } }; }

// line-free calibration on every player-game: thresholds at round(ref)+-{0.5,3.5} (ref-centred, never a book line)
const calib = {}; for (const M of ["ref", "gbdt", "simple"]) { calib[M] = {}; for (const P of ["older", "newer"]) { const bands = {};
  for (const p of preds.values()) { if (period(p.day) !== P) continue; for (const o of [-3.5, -0.5, 0.5, 3.5]) { const L = Math.round(p.f.ref) + o; if (L < 3) continue; const po = pOver(p.m[M], L, p.disp[M]), side = po >= 0.5, pp = side ? po : 1 - po, hit = side ? (p.y > L ? 1 : 0) : (p.y < L ? 1 : 0);
      const b = pp < 0.55 ? "50-55" : pp < 0.6 ? "55-60" : pp < 0.65 ? "60-65" : pp < 0.7 ? "65-70" : "70+"; (bands[b] ||= { n: 0, h: 0, s: 0 }); bands[b].n++; bands[b].h += hit; bands[b].s += pp; } }
  calib[M][P] = Object.fromEntries(Object.entries(bands).sort().map(([k, v]) => [k, { n: v.n, rate: r3(v.h / v.n), said: r3(v.s / v.n) }])); } }

// ---------------- 5. Doctor Strange sweep: score every variant on OLDER only, confirm on NEWER ----------------
const ALLM = Object.keys([...preds.values()][0].m);
const wilsonLo = (h, n) => { if (!n) return 0; const p = h / n, z = 1.96, d = 1 + (z * z) / n; return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d; };
function lineFreeEce(M, mult, P) { let tot = 0, err = 0; const B = {};
  for (const p of preds.values()) { if (period(p.day) !== P) continue; for (const o of [-3.5, -0.5, 0.5, 3.5]) { const L = Math.round(p.f.ref) + o; if (L < 3) continue;
      const po = pOver(p.m[M], L, p.disp[M] * mult), sd = po >= 0.5, pp = sd ? po : 1 - po, hit = sd ? (p.y > L ? 1 : 0) : (p.y < L ? 1 : 0), b = Math.min(9, Math.floor((pp - 0.5) * 20));
      (B[b] ||= { n: 0, h: 0, s: 0 }); B[b].n++; B[b].h += hit; B[b].s += pp; tot++; } }
  for (const v of Object.values(B)) err += Math.abs(v.h - v.s); return r3(err / tot); }
function lineGrade(M, mult, thr, P) { let n = 0, h = 0, s = 0, ov = 0; const hits = [];
  for (const x of graded) { if (period(x.day) !== P) continue; const po = pOver(x.q.m[M], x.line, x.q.disp[M] * mult), side = po >= 0.5 ? "over" : "under", p = Math.max(po, 1 - po); if (p < thr) continue;
    const hit = side === "over" ? (x.actual > x.line ? 1 : 0) : (x.actual < x.line ? 1 : 0); n++; h += hit; s += p; ov += side === "over"; hits.push(hit); }
  return { n, hit: n ? r3(h / n) : null, said: n ? r3(s / n) : null, overs: ov, wilsonLo: r3(wilsonLo(h, n)), ci95: boot(hits) }; }
const regOlder = ALLM.map((M) => { const L = [...preds.values()].filter((p) => period(p.day) === "older"); return { M, olderMae: r3(avg(L.map((p) => Math.abs(p.y - p.m[M])))) }; }).sort((a, b) => a.olderMae - b.olderMae);
const sweepProj = regOlder.slice(0, 4).map((v) => { const L = [...preds.values()].filter((p) => period(p.day) === "newer"); return { ...v, newerMae: r3(avg(L.map((p) => Math.abs(p.y - p.m[v.M])))) }; });
const refNewerMae = reg.newer.ref.mae, refOlderMae = reg.older.ref.mae;
const calVar = []; for (const M of ALLM) for (const mult of DISP_MULT) calVar.push({ M, mult, olderEce: lineFreeEce(M, mult, "older") });
calVar.sort((a, b) => a.olderEce - b.olderEce);
const sweepCalib = calVar.slice(0, 4).map((v) => ({ ...v, newerEce: lineFreeEce(v.M, v.mult, "newer") }));
const refCalib = DISP_MULT.map((mult) => ({ mult, olderEce: lineFreeEce("ref", mult, "older"), newerEce: lineFreeEce("ref", mult, "newer") }));
const pickVar = []; for (const M of ALLM) for (const mult of DISP_MULT) for (const thr of THRS) { const o = lineGrade(M, mult, thr, "older"); if (o.n >= 20) pickVar.push({ M, mult, thr, older: o }); }
pickVar.sort((a, b) => b.older.wilsonLo - a.older.wilsonLo || b.older.n - a.older.n);
const sweepPicks = pickVar.slice(0, 4).map((v) => ({ ...v, newer: lineGrade(v.M, v.mult, v.thr, "newer") }));
const maeDiff = {}; for (const M of [regOlder[0].M, "simple", "blend_pts50", "gbdt"]) { maeDiff[M] = {};
  for (const P of ["older", "newer"]) { const d = [...preds.values()].filter((p) => period(p.day) === P).map((p) => Math.abs(p.y - p.m[M]) - Math.abs(p.y - p.m.ref)); maeDiff[M][P] = { n: d.length, diffVsRef: r3(avg(d)), ci95: boot(d) }; } }
const sweep = { maeDiff, nVariantsModel: ALLM.length, nVariantsCalib: calVar.length, nVariantsPick: pickVar.length, selection: "older only; projection by MAE, calibration by line-free ECE, picks by Wilson lower bound with n>=20",
  projection: { refOlderMae, refNewerMae, top4: sweepProj }, calibration: { ref: refCalib, top4: sweepCalib }, picks: { top4: sweepPicks,
    refBaseline: Object.fromEntries(THRS.map((t) => [t, { older: lineGrade("ref", 1, t, "older"), newer: lineGrade("ref", 1, t, "newer") }])) } };

const totGain = gainTot.reduce((a, b) => a + b, 0);
const importance = Object.fromEntries(FEATS.map((f, j) => [f, r3(gainTot[j] / totGain)]).sort((a, b) => b[1] - a[1]));
// final simple formula coefficients on all rows (for the proposal)
const Xf = rows.map((r) => [1, r.f.ref, r.f.pts20, r.f.usgXout, r.f.defPos, r.f.minTrend]); const bf = ols(Xf, rows.map((r) => r.y));
const out = { made: new Date().toISOString(), cmd: "node scripts/bs2-nba-03-pts-ml.mjs", season: SEASON, cut: CUT, firstTest: FIRST_TEST, stepDays: STEP_DAYS, folds, rows: rows.length, testRows: preds.size,
  logUpdated: LOG.updated, features: FEATS, gbdtParams: { rounds: 250, lr: 0.04, depth: 3, minLeaf: 40, sub: 0.8, seed: 7 }, enetParams: { lambda: 0.05, l1: 0.5 },
  sweep, regression: reg, lineGraded, agree, calibLineFree: calib, gbdtImportance: importance, enetCoefLastFold: enCoefs,
  simpleFormulaAllRows: { form: "pts = a + b*ref + c*pts20 + d*usgXout + e*defPos + f*minTrend", coef: bf.map(r3) } };
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ sweep, importance: Object.entries(importance).slice(0, 10), simple: out.simpleFormulaAllRows }, null, 0));
