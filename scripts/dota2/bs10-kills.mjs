// BRAINSTORM 10 (test run, changes nothing in the model): Dota 2 total kills, team kills, kill handicap and game duration.
// Every feature is built walk-forward (state before each game only). Lines = median of the 60 days before each game, x.5.
// Evaluation from EVAL_START (Oct 9 2026, as formula-search.json). SELECT = older 60% of eval games, TEST = newer 40%.
// Each idea is a logistic regression P(over line) on features relative to the line, fitted on the 365 days before the
// block start (SELECT: before EVAL_START; TEST: before the SELECT/TEST cut). Features chosen by greedy forward selection on
// SELECT Brier only; TEST is touched once per final model. Deterministic: no randomness.
// Reads data/dota2/matches.json (+ formula-search.json for the eval start/cut). Writes data/dota2/bs10-kills.json only.
import path from "node:path";
import { DATA, readJSON, writeJSON } from "../lib/util.mjs";

const D = path.join(DATA, "dota2"), DAY = 86400;
const lg = (x) => 1 / (1 + Math.exp(-x)), r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
const FS = readJSON(path.join(D, "formula-search.json"), {});
const EVAL_START = Date.parse(FS.evalStart || "2026-10-09T08:07:17Z") / 1000;
const G = readJSON(path.join(D, "matches.json"), { matches: [] }).matches;
for (const g of G) {
  g.pick = [[], []];
  for (const x of g.dr ? g.dr.split(",") : []) if (x[0] === "p") g.pick[+x[1]].push(+x.slice(3));
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot, k] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero, k }); }
  if (g.pick[0].length !== 5) g.pick = [g.lines[0].map((l) => l.hero), g.lines[1].map((l) => l.hero)];
  g.fo = {}; for (const x of g.ob ? g.ob.split(",") : []) { const [k, t] = x.split(":"); if (!(k[0] in g.fo)) g.fo[k[0]] = { side: +k[1], t: +t }; }
}
const kOf = (g, s) => g.lines[s].reduce((a, l) => a + (l.k || 0), 0);
const KG = G.filter((g) => g.lines[0].length === 5 && g.lines[1].length === 5 && g.dur > 600), N = KG.length;
const CUT_T = FS.selectTestCut ? Date.parse(FS.selectTestCut) / 1000 : null;
const evalIdx = []; for (let i = 0; i < N; i++) if (KG[i].t >= EVAL_START) evalIdx.push(i);
const cutT = CUT_T ?? KG[evalIdx[Math.floor(evalIdx.length * 0.6)]].t;
console.log(`${N} games with full lines; ${evalIdx.length} eval games; cut ${new Date(cutT * 1000).toISOString()}`);

// series: game number and previous game in the same series
const bySer = new Map(); for (let i = 0; i < N; i++) { const g = KG[i]; if (!g.sid) continue; if (!bySer.has(g.sid)) bySer.set(g.sid, []); bySer.get(g.sid).push(i); }
const gameNo = new Int8Array(N).fill(1), prevI = new Int32Array(N).fill(-1);
for (const arr of bySer.values()) arr.forEach((i, k) => { gameNo[i] = k + 1; if (k) prevI[i] = arr[k - 1]; });

// ---------------------------------------------------------------- walk-forward feature build
const F = []; // per game feature object
{
  const T = new Map(), glob = { k: 26, d: 38 * 60 }, A0 = 0.15, K0 = 3; // production pace
  const team = (id) => T.get(id) || T.set(id, { kf: glob.k / 2, ka: glob.k / 2, d: glob.d, n: 0, dW: glob.d, dL: glob.d, nW: 0, nL: 0, r: 0, ng: 0, ft: 0, fr: 0, nft: 0, nfr: 0, kfr: 0, kar: 0 }).get(id);
  const LG = new Map(), H2 = new Map(), HM = new Map(), tau = 120 * DAY;
  let gft = 14 * 60, gfr = 22 * 60; // global first tower / first Roshan time
  const hero = (h, t) => { let x = HM.get(h); if (!x) HM.set(h, (x = { n: 0, sk: 0, sd: 0, skf: 0, w: 0, sN: 0, sW: 0, lN: 0, lW: 0, t })); const f = Math.exp(-(t - x.t) / tau); for (const k of ["n", "sk", "sd", "skf", "w", "sN", "sW", "lN", "lW"]) x[k] *= f; x.t = t; return x; };
  // sliding 60-day histograms for medians; sliding sums for 14/30/60-day means; residual sums
  const histT = new Int32Array(200), histD = new Int32Array(200); let lo60 = 0, lo14 = 0, lo30 = 0;
  const cum = { tot: [0], dur: [0], resT: [0], resD: [0] };
  const tot = (j) => kOf(KG[j], 0) + kOf(KG[j], 1);
  const medH = (h, n) => { let c = 0; const want = Math.floor(n / 2); for (let v = 0; v < h.length; v++) { c += h[v]; if (c > want) return v; } return 0; };
  let patchStart = 0; const PATCH = (readJSON(path.join(D, "patches.json"), { patches: [] }).patches || []).map((p) => Date.parse(p.date) / 1000).sort((a, b) => a - b);
  const prodRes = { t: new Float64Array(N), d: new Float64Array(N) };
  for (let i = 0; i < N; i++) {
    const g = KG[i], t = g.t;
    while (KG[lo60].t < t - 60 * DAY) { histT[Math.min(199, tot(lo60))]--; histD[Math.min(199, Math.floor(KG[lo60].dur / 60))]--; lo60++; }
    while (KG[lo14].t < t - 14 * DAY) lo14++; while (KG[lo30].t < t - 30 * DAY) lo30++;
    const n60 = i - lo60, n14 = i - lo14, n30 = i - lo30;
    const mean = (arr, lo) => (i - lo ? (arr[i] - arr[lo]) / (i - lo) : 0);
    let pS = 0; for (const p of PATCH) if (p <= t) pS = p; if (pS !== patchStart) patchStart = pS;
    let loP = i; while (loP > 0 && KG[loP - 1].t >= patchStart) loP--; // games since patch
    const A = team(g.r), B = team(g.d), wA = A.n / (A.n + K0), wB = B.n / (B.n + K0), half = glob.k / 2;
    const eA = half + (wA * (A.kf - half)) / 2 + (wB * (B.ka - half)) / 2, eB = half + (wB * (B.kf - half)) / 2 + (wA * (A.ka - half)) / 2, eD = glob.d + (wA * (A.d - glob.d) + wB * (B.d - glob.d)) / 2;
    const l = A.r - B.r, p = lg(l);
    const sh = (v, n, k, base) => base + (n / (n + k)) * (v - base);
    const dWl = p * (sh(A.dW, A.nW, 4, glob.d) + sh(B.dL, B.nL, 4, glob.d)) / 2 + (1 - p) * (sh(B.dW, B.nW, 4, glob.d) + sh(A.dL, A.nL, 4, glob.d)) / 2;
    const L = LG.get(g.lg) || { k: 0, d: 0, n: 0 }, hk2 = [g.r, g.d].sort((x, y) => x - y).join("-"), H = H2.get(hk2) || { k: 0, d: 0, n: 0 };
    // heroes (post-draft)
    const hs = [g.pick[0], g.pick[1]], late = [0, 0], hkf = [0, 0], hwr = [0, 0]; let hk = 0, hd = 0;
    hs.forEach((side, s) => { for (const h of side) { const x = hero(h, t); hk += x.sk / (x.n + 20); hd += x.sd / (x.n + 20); hkf[s] += x.skf / (x.n + 20);
      hwr[s] += Math.log((x.w + 10) / (x.n - x.w + 10)); late[s] += (x.lW + 3) / (x.lN + 6) - (x.sW + 3) / (x.sN + 6); } });
    const ftT = (X) => sh(X.ft, X.nft, 5, gft), frT = (X) => sh(X.fr, X.nfr, 5, gfr);
    const pv = prevI[i];
    const f = {
      t, lineTot: n60 ? medH(histT, n60) + 0.5 : 26.5, lineDur: n60 ? medH(histD, n60) + 0.5 : 37.5, n60,
      m60Tot: mean(cum.tot, lo60), m60Dur: mean(cum.dur, lo60), m14Tot: mean(cum.tot, lo14), m14Dur: mean(cum.dur, lo14),
      mPTot: i - loP >= 40 ? mean(cum.tot, loP) : null, mPDur: i - loP >= 40 ? mean(cum.dur, loP) : null,
      bias30T: mean(cum.resT, lo30), bias30D: mean(cum.resD, lo30), n30,
      eA, eB, eD: eD / 60, dWl: dWl / 60, l, p, nA: A.ng, nB: B.ng,
      lgK: (L.n / (L.n + 30)) * L.k, lgD: (L.n / (L.n + 30)) * L.d, h2K: (H.n / (H.n + 3)) * H.k, h2D: (H.n / (H.n + 3)) * H.d,
      kpm: ((A.kf + A.ka) / A.d + (B.kf + B.ka) / B.d) / 2 * 60, ft: (ftT(A) + ftT(B)) / 2 / 60 - gft / 60, fr: (frT(A) + frT(B)) / 2 / 60 - gfr / 60,
      kfrA: sh(A.kfr, A.ng, 5, 0), kfrB: sh(B.kfr, B.ng, 5, 0), karA: sh(A.kar, A.ng, 5, 0), karB: sh(B.kar, B.ng, 5, 0),
      gameNo: gameNo[i], decider: (g.st === 1 && gameNo[i] === 3) || (g.st === 2 && gameNo[i] === 5) ? 1 : 0, bo: g.st,
      prevDur: pv >= 0 ? KG[pv].dur / 60 : null, prevTot: pv >= 0 ? tot(pv) : null,
      hk, hd, lateA: late[0], lateB: late[1], hkfA: hkf[0], hkfB: hkf[1], dd: hwr[0] - hwr[1],
      ka: kOf(g, 0), kb: kOf(g, 1), dur: g.dur / 60, rw: g.rw,
    };
    F.push(f);
    // ---- learn from the game
    const ka = f.ka, kb = f.kb, T0 = ka + kb, mins = g.dur / 60;
    prodRes.t[i] = T0 - eA - eB; prodRes.d[i] = mins - eD / 60;
    cum.tot.push(cum.tot[i] + T0); cum.dur.push(cum.dur[i] + mins); cum.resT.push(cum.resT[i] + prodRes.t[i]); cum.resD.push(cum.resD[i] + prodRes.d[i]);
    histT[Math.min(199, T0)]++; histD[Math.min(199, Math.floor(mins))]++;
    const yA = g.rw ? 1 : 0;
    for (const [X, kf, ka2, won] of [[A, ka, kb, yA], [B, kb, ka, 1 - yA]]) { X.kf += A0 * (kf - X.kf); X.ka += A0 * (ka2 - X.ka); X.d += A0 * (g.dur - X.d); X.n++; X.ng++;
      X.kfr += 0.1 * (kf - glob.k / 2 - X.kfr); X.kar += 0.1 * (ka2 - glob.k / 2 - X.kar);
      if (won) { X.dW += 0.15 * (g.dur - X.dW); X.nW++; } else { X.dL += 0.15 * (g.dur - X.dL); X.nL++; }
      if (g.fo.W) { X.ft += 0.15 * (g.fo.W.t - X.ft); X.nft++; } if (g.fo.R) { X.fr += 0.15 * (g.fo.R.t - X.fr); X.nfr++; } }
    if (!A.nft) A.ft = gft; if (!B.nft) B.ft = gft; if (!A.nfr) A.fr = gfr; if (!B.nfr) B.fr = gfr;
    const ex = lg(l), K = 0.12 + 0.3 / (1 + Math.min(A.ng, B.ng) / 5); A.r += K * (yA - ex); B.r -= K * (yA - ex);
    L.k += 0.05 * (T0 - glob.k - L.k); L.d += 0.05 * (mins - glob.d / 60 - L.d); L.n++; LG.set(g.lg, L);
    H.k += 0.3 * (T0 - glob.k - H.k); H.d += 0.3 * (mins - glob.d / 60 - H.d); H.n++; H2.set(hk2, H);
    if (g.fo.W) gft += 0.01 * (g.fo.W.t - gft); if (g.fo.R) gfr += 0.01 * (g.fo.R.t - gfr);
    hs.forEach((side, s) => { const won = s === 0 ? yA : 1 - yA, kf = s === 0 ? ka : kb; for (const h of side) { const x = hero(h, t); x.n++; x.sk += T0 - glob.k; x.sd += mins - glob.d / 60; x.skf += kf - glob.k / 2; x.w += won;
      if (mins < 33) { x.sN++; x.sW += won; } else if (mins > 42) { x.lN++; x.lW += won; } } });
    glob.k += 0.01 * (T0 - glob.k); glob.d += 0.01 * (g.dur - glob.d);
  }
  F.prodRes = prodRes;
}
console.log("features built");

// ---------------------------------------------------------------- markets: rows with features relative to the line
const nz = (x, d = 0) => (x == null || !Number.isFinite(x) ? d : x);
// kill-margin slope KB: margin residual on rating logit, fitted on the 365 days before EVAL_START
const KB = (() => { let sxy = 0, sxx = 0; for (let i = 0; i < N; i++) { const f = F[i]; if (f.t >= EVAL_START || f.t < EVAL_START - 365 * DAY) continue; sxy += f.l * (f.ka - f.kb - (f.eA - f.eB)); sxx += f.l * f.l; } return sxy / sxx; })();
const MK = {
  duration: {
    y: (f) => (f.dur > f.lineDur ? 1 : 0),
    prodFeat: "prodGap",
    feats: {
      prodGap: (f) => f.eD - f.lineDur, wlGap: (f) => f.dWl - f.lineDur, bias30: (f) => f.bias30D, absGap: (f) => Math.abs(f.l), shift14: (f) => f.m14Dur - f.m60Dur,
      patch: (f) => nz(f.mPDur, f.m60Dur) - f.m60Dur, mean60: (f) => f.m60Dur - f.lineDur, league: (f) => f.lgD, h2h: (f) => f.h2D, objTower: (f) => f.ft, objRosh: (f) => f.fr,
      kpm: (f) => f.kpm - 0.7, gameNo: (f) => f.gameNo, decider: (f) => f.decider, prevGame: (f) => (f.prevDur == null ? 0 : f.prevDur - f.lineDur), bo3: (f) => (f.bo === 1 ? 1 : 0),
      // post-draft
      heroDur: (f) => f.hd, lateSum: (f) => f.lateA + f.lateB, lateGap: (f) => Math.abs(f.lateA - f.lateB), favLate: (f) => (f.l >= 0 ? f.lateA - f.lateB : f.lateB - f.lateA), postGap: (f) => Math.abs(f.l + f.dd * 0.3),
    },
    post: ["heroDur", "lateSum", "lateGap", "favLate", "postGap"],
  },
  totalKills: {
    y: (f) => (f.ka + f.kb > f.lineTot ? 1 : 0),
    prodFeat: "prodGap",
    feats: {
      prodGap: (f) => f.eA + f.eB - f.lineTot, bias30: (f) => f.bias30T, absGap: (f) => Math.abs(f.l), shift14: (f) => f.m14Tot - f.m60Tot, patch: (f) => nz(f.mPTot, f.m60Tot) - f.m60Tot,
      mean60: (f) => f.m60Tot - f.lineTot, league: (f) => f.lgK, h2h: (f) => f.h2K, kpmXdur: (f) => f.kpm * f.eD - f.lineTot, wlDur: (f) => f.dWl - f.lineDur, objTower: (f) => f.ft,
      style: (f) => f.kfrA + f.kfrB + f.karA + f.karB, gameNo: (f) => f.gameNo, prevGame: (f) => (f.prevTot == null ? 0 : f.prevTot - f.lineTot), bo3: (f) => (f.bo === 1 ? 1 : 0),
      heroKill: (f) => f.hk, heroDur: (f) => f.hd, lateSum: (f) => f.lateA + f.lateB, postGap: (f) => Math.abs(f.l + f.dd * 0.3),
    },
    post: ["heroKill", "heroDur", "lateSum", "postGap"],
  },
};
// team kills: two rows per game; s = 0 Radiant team, 1 Dire team
const lineTeam = (f) => Math.floor(f.lineTot / 2) + 0.5;
const TK = {
  y: (f, s) => ((s ? f.kb : f.ka) > lineTeam(f) ? 1 : 0), prodFeat: "prodGap",
  feats: {
    prodGap: (f, s) => (s ? f.eB : f.eA) - lineTeam(f), rating: (f, s) => (s ? -f.l : f.l), radiant: (f, s) => (s ? 0 : 1), bias30: (f) => f.bias30T / 2, shift14: (f) => (f.m14Tot - f.m60Tot) / 2,
    patch: (f) => (nz(f.mPTot, f.m60Tot) - f.m60Tot) / 2, totGap: (f) => f.eA + f.eB - f.lineTot, league: (f) => f.lgK / 2, style: (f, s) => (s ? f.kfrB + f.karA : f.kfrA + f.karB), wlDur: (f) => f.dWl - f.lineDur,
    prevGame: (f) => (f.prevTot == null ? 0 : f.prevTot - f.lineTot), absGap: (f) => Math.abs(f.l),
    heroKillFor: (f, s) => (s ? f.hkfB : f.hkfA), heroKill: (f) => f.hk / 2, draft: (f, s) => (s ? -f.dd : f.dd), heroLate: (f, s) => (s ? f.lateB - f.lateA : f.lateA - f.lateB),
  },
  post: ["heroKillFor", "heroKill", "draft", "heroLate"],
};
// kill handicap: favourite by the pre-game rating; line floor(|KB l|) + 0.5 (production rule); y = favourite covers
const hcLine = (f) => Math.floor(Math.abs(KB * f.l)) + 0.5;
const HC = {
  y: (f) => { const m = f.l >= 0 ? f.ka - f.kb : f.kb - f.ka; return m > hcLine(f) ? 1 : 0; }, prodFeat: "prodGap",
  feats: {
    prodGap: (f) => (f.l >= 0 ? 1 : -1) * (f.eA - f.eB) + KB * Math.abs(f.l) - hcLine(f), round: (f) => KB * Math.abs(f.l) - hcLine(f), absGap: (f) => Math.abs(f.l), line: (f) => hcLine(f),
    favRadiant: (f) => (f.l >= 0 ? 1 : 0), totGap: (f) => f.eA + f.eB - f.lineTot, favStyle: (f) => (f.l >= 0 ? f.kfrA - f.kfrB : f.kfrB - f.kfrA), wlDur: (f) => f.dWl - f.lineDur, gameNo: (f) => f.gameNo,
    exp: (f) => Math.min(f.nA, f.nB) < 10 ? 1 : 0, bias30: (f) => f.bias30T,
    draft: (f) => (f.l >= 0 ? f.dd : -f.dd), favLate: (f) => (f.l >= 0 ? f.lateA - f.lateB : f.lateB - f.lateA), heroKill: (f) => f.hk, favHeroKill: (f) => (f.l >= 0 ? f.hkfA - f.hkfB : f.hkfB - f.hkfA),
  },
  post: ["draft", "favLate", "heroKill", "favHeroKill"],
};
MK.teamKills = TK; MK.killHandicap = HC;

// ---------------------------------------------------------------- logistic regression (ridge, IRLS) on standardized features
function fitLR(X, y, lambda = 1) {
  const n = X.length, k = X[0]?.length || 0, mu = new Array(k).fill(0), sd = new Array(k).fill(1);
  for (let j = 0; j < k; j++) { let s = 0, s2 = 0; for (const r of X) { s += r[j]; s2 += r[j] * r[j]; } mu[j] = s / n; sd[j] = Math.sqrt(Math.max(1e-9, s2 / n - mu[j] ** 2)); }
  const Z = X.map((r) => [1, ...r.map((v, j) => (v - mu[j]) / sd[j])]), m = k + 1; let w = new Array(m).fill(0);
  for (let it = 0; it < 25; it++) {
    const Hm = Array.from({ length: m }, () => new Array(m).fill(0)), gr = new Array(m).fill(0);
    for (let i = 0; i < n; i++) { const z = Z[i]; let s = 0; for (let a = 0; a < m; a++) s += w[a] * z[a]; const p = lg(s), q = p * (1 - p);
      for (let a = 0; a < m; a++) { gr[a] += (y[i] - p) * z[a]; for (let b = a; b < m; b++) Hm[a][b] += q * z[a] * z[b]; } }
    for (let a = 1; a < m; a++) { gr[a] -= lambda * w[a]; Hm[a][a] += lambda; }
    for (let a = 0; a < m; a++) for (let b = 0; b < a; b++) Hm[a][b] = Hm[b][a];
    const step = solve(Hm, gr); let mx = 0; for (let a = 0; a < m; a++) { w[a] += step[a]; mx = Math.max(mx, Math.abs(step[a])); } if (mx < 1e-7) break;
  }
  const fn = (r) => { let s = w[0]; for (let j = 0; j < k; j++) s += (w[j + 1] * (r[j] - mu[j])) / sd[j]; return lg(s); };
  fn.raw = (() => { let b0 = w[0]; const b = []; for (let j = 0; j < k; j++) { b.push(w[j + 1] / sd[j]); b0 -= (w[j + 1] * mu[j]) / sd[j]; } return { intercept: Math.round(b0 * 10000) / 10000, coef: b.map((x) => Math.round(x * 10000) / 10000) }; })();
  return fn;
}
function solve(A, b) { const n = b.length, M = A.map((r, i) => [...r, b[i]]); for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; const v = M[c][c] || 1e-12; for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / v; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } } return M.map((r, i) => r[n] / (r[i] || 1e-12)); }
const score = (P, Y) => { let b = 0, hit = 0, c = 0, ch = 0, c60 = 0, h60 = 0, over = 0; for (let i = 0; i < P.length; i++) { const p = P[i], y = Y[i]; b += (p - y) ** 2; const call = p >= 0.5 ? 1 : 0; if (call === y) hit++; const conf = Math.max(p, 1 - p); if (conf >= 0.55) { c++; if (call === y) ch++; if (call) over++; } if (conf >= 0.6) { c60++; if (call === y) h60++; } }
  return { n: P.length, brier: r4(b / P.length), hitRate: r3(hit / P.length), calls55: c, hit55: c ? r3(ch / c) : null, overShareOfCalls55: c ? r3(over / c) : null, calls60: c60, hit60: c60 ? r3(h60 / c60) : null, baseRateOver: r3(Y.reduce((a, b) => a + b, 0) / Y.length) }; };

// rows for a market: [gameIndex, s]
const rowsOf = (name, from, to) => { const out = []; for (let i = 0; i < N; i++) { const f = F[i]; if (f.t < from || f.t >= to || f.n60 < 100) continue; if (name === "teamKills") out.push([i, 0], [i, 1]); else out.push([i, 0]); } return out; };
const blocks = { SELECT: { trainFrom: EVAL_START - 365 * DAY, trainTo: EVAL_START, from: EVAL_START, to: cutT }, TEST: { trainFrom: cutT - 365 * DAY, trainTo: cutT, from: cutT, to: Infinity } };

// production replica: production pace + empirical tail of the last 60 days of real errors (model.mjs gameMarkets)
function productionP(name, i, s) {
  const f = F[i], lo = (() => { let j = i; while (j > 0 && F[j - 1].t >= f.t - 60 * DAY) j--; return j; })(), R = F.prodRes; let c = 0, n = 0;
  if (name === "duration") { for (let j = lo; j < i; j++) { n++; if (f.eD + R.d[j] > f.lineDur) c++; } return (c + 0.5) / (n + 1); }
  if (name === "totalKills") { for (let j = lo; j < i; j++) { n++; if (f.eA + f.eB + R.t[j] > f.lineTot) c++; } return (c + 0.5) / (n + 1); }
  if (name === "teamKills") { const mu = s ? f.eB : f.eA, L = lineTeam(f); for (let j = lo; j < i; j++) { const fj = F[j]; for (const r of [fj.ka - fj.eA, fj.kb - fj.eB]) { n++; if (mu + r > L) c++; } } return (c + 0.5) / (n + 1); }
  return null;
}
// production handicap: normal with fixed SD of margin residuals (training block)
const sdMar = (() => { let a = 0, n = 0; for (let i = 0; i < N; i++) { const f = F[i]; if (f.t >= EVAL_START || f.t < EVAL_START - 365 * DAY) continue; a += (f.eA - f.eB + KB * f.l - (f.ka - f.kb)) ** 2; n++; } return Math.sqrt(a / n); })();
const Phi = (z) => 0.5 * (1 + Math.tanh(0.7978845608 * (z + 0.044715 * z ** 3)));
const prodHC = (i) => { const f = F[i], mar = f.eA - f.eB + KB * f.l, L = hcLine(f); return f.l >= 0 ? 1 - Phi((L - mar) / sdMar) : Phi((-L - mar) / sdMar); };

const OUT = { generated: new Date().toISOString(), note: "Brainstormer 10 walk-forward test. Nothing in the model was changed.", evalStart: new Date(EVAL_START * 1000).toISOString(), cut: new Date(cutT * 1000).toISOString(), dataEnd: new Date(KG.at(-1).t * 1000).toISOString(), KB: r4(KB), sdMar: r4(sdMar), markets: {}, diagnostics: {} };

for (const [name, M] of Object.entries(MK)) {
  const names = Object.keys(M.feats), pre = names.filter((k) => !M.post.includes(k));
  const data = {}; for (const [bk, b] of Object.entries(blocks)) { const tr = rowsOf(name, b.trainFrom, b.trainTo), ev = rowsOf(name, b.from, b.to);
    const mat = (rows) => ({ X: rows.map(([i, s]) => names.map((k) => nz(M.feats[k](F[i], s)))), Y: rows.map(([i, s]) => M.y(F[i], s)), rows });
    data[bk] = { tr: mat(tr), ev: mat(ev) }; }
  const col = (X, idx) => X.map((r) => idx.map((j) => r[j]));
  const run = (bk, set) => { const idx = set.map((k) => names.indexOf(k)), d = data[bk]; if (!idx.length) { const p0 = d.tr.Y.reduce((a, b) => a + b, 0) / d.tr.Y.length; return d.ev.Y.map(() => p0); } const fn = fitLR(col(d.tr.X, idx), d.tr.Y); return col(d.ev.X, idx).map(fn); };
  const res = { features: names, postDraftFeatures: M.post, trainRows: { SELECT: data.SELECT.tr.Y.length, TEST: data.TEST.tr.Y.length } };
  // production
  const prodP = (bk) => data[bk].ev.rows.map(([i, s]) => (name === "killHandicap" ? prodHC(i) : productionP(name, i, s)));
  res.productionReplica = { SELECT: score(prodP("SELECT"), data.SELECT.ev.Y), TEST: score(prodP("TEST"), data.TEST.ev.Y) };
  res.productionReplica.TESTse55 = res.productionReplica.TEST.calls55 ? r3(Math.sqrt(res.productionReplica.TEST.hit55 * (1 - res.productionReplica.TEST.hit55) / res.productionReplica.TEST.calls55)) : null;
  res.baseRateOnly = { SELECT: score(run("SELECT", []), data.SELECT.ev.Y), TEST: score(run("TEST", []), data.TEST.ev.Y) };
  res.prodGapLogistic = { SELECT: score(run("SELECT", [M.prodFeat]), data.SELECT.ev.Y), TEST: score(run("TEST", [M.prodFeat]), data.TEST.ev.Y) };
  // single-feature screen (each idea alone) on SELECT and TEST (TEST shown for information only, not used to choose)
  res.singleFeature = Object.fromEntries(names.map((k) => [k, { post: M.post.includes(k), SELECT: score(run("SELECT", [k]), data.SELECT.ev.Y), TEST: score(run("TEST", [k]), data.TEST.ev.Y) }]));
  // greedy forward selection on SELECT Brier (needs -0.0005 to add a feature)
  const greedy = (pool) => { let set = [], best = score(run("SELECT", []), data.SELECT.ev.Y).brier, trace = [];
    for (;;) { let cand = null; for (const k of pool) { if (set.includes(k)) continue; const b = score(run("SELECT", [...set, k]), data.SELECT.ev.Y).brier; if (!cand || b < cand.b) cand = { k, b }; }
      if (!cand || cand.b > best - 0.0005) break; set.push(cand.k); best = cand.b; trace.push({ add: cand.k, selectBrier: cand.b }); }
    const P = run("TEST", set), Y = data.TEST.ev.Y, rows = data.TEST.ev.rows, p742 = Date.parse("2026-11-18T08:00:00Z") / 1000, half = (cond) => { const ix = rows.map((r, j) => j).filter((j) => cond(F[rows[j][0]].t)); return score(ix.map((j) => P[j]), ix.map((j) => Y[j])); };
    const T = score(P, Y), se55 = T.calls55 ? r3(Math.sqrt(T.hit55 * (1 - T.hit55) / T.calls55)) : null;
    const idx = set.map((k) => names.indexOf(k)), fitT = set.length ? fitLR(data.TEST.tr.X.map((r) => idx.map((j) => r[j])), data.TEST.tr.Y) : null;
    return { set, trace, SELECT: score(run("SELECT", set), data.SELECT.ev.Y), TEST: T, TESTse55: se55, TESTbefore742: half((t) => t < p742), TESTafter742: half((t) => t >= p742), formulaFittedBeforeTEST: fitT ? { features: set, ...fitT.raw } : null, allFeaturesTEST: score(run("TEST", pool), data.TEST.ev.Y) }; };
  res.preDraft = greedy(pre); res.postDraft = greedy(names);
  res.candidatesTried = { preDraft: pre.length, postDraft: names.length };
  OUT.markets[name] = res;
  console.log(name, "prod TEST", JSON.stringify(res.productionReplica.TEST), "\n  pre", res.preDraft.set.join("+"), JSON.stringify(res.preDraft.TEST), "\n  post", res.postDraft.set.join("+"), JSON.stringify(res.postDraft.TEST));
}

// ---------------------------------------------------------------- duration diagnostics (why it fails)
{ const seg = (from, to) => { const ix = []; for (let i = 0; i < N; i++) if (F[i].t >= from && F[i].t < to) ix.push(i); return ix; };
  const corr = (a, b) => { const n = a.length, ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n; let s = 0, sa = 0, sb = 0; for (let i = 0; i < n; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return s / Math.sqrt(sa * sb); };
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const d = {};
  for (const [lab, from, to] of [["history365BeforeEval", EVAL_START - 365 * DAY, EVAL_START], ["SELECT", EVAL_START, cutT], ["TEST", cutT, Infinity]]) { const ix = seg(from, to);
    d[lab] = { n: ix.length, medianMinutes: r3(med(ix.map((i) => F[i].dur))), meanMinutes: r3(ix.reduce((a, i) => a + F[i].dur, 0) / ix.length), meanLine: r3(ix.reduce((a, i) => a + F[i].lineDur, 0) / ix.length), overRate: r3(ix.filter((i) => F[i].dur > F[i].lineDur).length / ix.length),
      corrProdGapVsResult: r3(corr(ix.map((i) => F[i].eD - F[i].lineDur), ix.map((i) => F[i].dur - F[i].lineDur))), corrWinLoseGapVsResult: r3(corr(ix.map((i) => F[i].dWl - F[i].lineDur), ix.map((i) => F[i].dur - F[i].lineDur))),
      corrAbsRatingGapVsResult: r3(corr(ix.map((i) => Math.abs(F[i].l)), ix.map((i) => F[i].dur))), corrHeroDurVsResult: r3(corr(ix.map((i) => F[i].hd), ix.map((i) => F[i].dur - F[i].lineDur))),
      corrTotalKillsProdGapVsResult: r3(corr(ix.map((i) => F[i].eA + F[i].eB - F[i].lineTot), ix.map((i) => F[i].ka + F[i].kb - F[i].lineTot))) }; }
  // patch 7.42 split inside TEST
  const p742 = Date.parse("2026-11-18T08:00:00Z") / 1000;
  for (const [lab, from, to] of [["TESTbefore742", cutT, p742], ["TESTafter742", p742, Infinity]]) { const ix = seg(from, to); d[lab] = { n: ix.length, medianMinutes: r3(med(ix.map((i) => F[i].dur))), meanLine: r3(ix.reduce((a, i) => a + F[i].lineDur, 0) / ix.length), overRate: r3(ix.filter((i) => F[i].dur > F[i].lineDur).length / ix.length), medianTotalKills: med(ix.map((i) => F[i].ka + F[i].kb)), meanTotLine: r3(ix.reduce((a, i) => a + F[i].lineTot, 0) / ix.length), totOverRate: r3(ix.filter((i) => F[i].ka + F[i].kb > F[i].lineTot).length / ix.length) }; }
  OUT.diagnostics.duration = d; }

writeJSON(path.join(D, "bs10-kills.json"), OUT, true);
console.log("wrote data/dota2/bs10-kills.json");
