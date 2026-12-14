// BS2-NBA-07 (brainstormer 7, round 1): LIVE / QUARTER / HALF markets through a CALIBRATION lens.
// Season games from 2026-10-20 (data/pbp + data/games). Chronological split: older 60% of games = FIT, newer 40% = TEST.
// Every variant is fitted on FIT only and graded on TEST against the site formula (re-implemented as in scripts/rc-n3-live.mjs).
// Tests the items RC-N3 left open:
//   A. wider quarter / half sd (pre-game quarter + half winner; live next-quarter and in-quarter winner and total)
//   B. team Q4-collapse adjustment (walk-forward shrunk team Q4 residual, applied at end of Q3)
//   C. overtime probability model (pOT scale) + OT-aware game total
//   D. pre-game 1Q / 1H winner and totals (share split vs flat split, sd, bias)
// Calibration tools: reliability tables, ECE, sharpness, Platt (logit) and isotonic (PAV) recalibration, sd grid tuning.
// Paired TEST Brier differences (variant minus site; negative = better) with a 95% game-cluster bootstrap (2000 draws, seed 20261214).
// Pure reads, no network. Writes data/bs2-nba-07-calib.json.
//   node scripts/bs2-nba-07-calib.mjs
import path from "node:path";
import { DATA, writeJSON } from "./lib/util.mjs";
import { loadGames, makeRatings, scoreAtEl, elOf, pnorm, half, QF, rmse } from "./bs7-live-lib.mjs";

const FROM = "2026-10-20", SEED = 20261214, B = 2000;
const r4 = (x) => (x == null || !Number.isFinite(x) ? x : +x.toFixed(4));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const clip = (q) => Math.min(0.995, Math.max(0.005, q));

// ---------- replay ----------
const G = loadGames(), R = makeRatings();
const pre = [], nq = [], lq = [], main = [];
const MOM = [["Q1", 1, 0], ["half", 2, 0], ["Q3", 3, 0], ["Q4 6:00", 4, 360], ["Q4 2:00", 4, 120],
  ["Q1 6:00", 1, 360], ["Q1 2:00", 1, 120], ["Q2 6:00", 2, 360], ["Q2 2:00", 2, 120], ["Q3 6:00", 3, 360], ["Q3 2:00", 3, 120]];
const gidOrder = [];
for (const { p, g } of G) {
  const pr = R.pre(g);
  if (pr.ready && g.date >= FROM) {
    gidOrder.push(g.id);
    const { preM, preT } = pr, preH = (preT + preM) / 2, preA = preT - preH;
    const ot = p.q[0].length > 4, fm = g.hs - g.as, ftot = g.hs + g.as;
    const shH = [0, 1, 2, 3].map((q) => (pr.H.qf[q] + pr.Aw.qa[q]) / 2), shA = [0, 1, 2, 3].map((q) => (pr.Aw.qf[q] + pr.H.qa[q]) / 2);
    const sH = shH.reduce((a, b) => a + b, 0), sA = shA.reduce((a, b) => a + b, 0);
    const qPH = shH.map((x) => preH * x / sH), qPA = shA.map((x) => preA * x / sA);
    for (const [k, qs] of [["Q1", [0]], ["Q2", [1]], ["Q3", [2]], ["Q4", [3]], ["H1", [0, 1]], ["H2", [2, 3]]]) {
      const sum = (arr) => qs.reduce((s, q) => s + arr[q], 0);
      pre.push({ gid: g.id, k, mH: sum(p.q[0]) - sum(p.q[1]), tot: sum(p.q[0]) + sum(p.q[1]), prM: sum(qPH) - sum(qPA), prT: sum(qPH) + sum(qPA), flatM: preM * qs.length / 4, flatT: preT / 4 * qs.reduce((s, q) => s + QF[q], 0) });
    }
    for (const [name, P, S] of MOM) {
      const el = elOf(P, S), elapsed = el / 2880, rem = 1 - elapsed;
      const [h, a] = scoreAtEl(p.sc, el), lead = h - a, tot = h + a;
      const bM = elapsed <= 0.3 ? -0.2 : -0.1, margin = lead + preM * rem + bM * (lead - preM * elapsed), sd = 1.5 + 13.5 * Math.sqrt(rem);
      const closeLate = P >= 4 && Math.abs(lead) <= 6 && rem < 0.15, restTot = preT * rem + (closeLate ? 3 : 0);
      const r = { gid: g.id, date: g.date, home: g.home, away: g.away, ot, name, P, S, rem, lead, tot, preM, preT, fm, ftot, siteM: margin, siteSd: sd, siteT: tot + restTot, siteTsd: Math.sqrt(41 + 305 * rem) };
      const qi = S === 0 ? P : P - 1;
      if (qi <= 3) {
        const sh = S === 0 ? 1 : S / 720, W = QF.slice(qi + 1).reduce((s, x) => s + x, 0) + sh * QF[qi];
        const [h0, a0] = S === 0 ? [h, a] : scoreAtEl(p.sc, (P - 1) * 720);
        const soM = (h - h0) - (a - a0), soT = (h - h0) + (a - a0);
        const tLine = half(qPH[qi] + qPA[qi]);
        r.q = { qi, sh, live: S > 0, mar: p.q[0][qi] - p.q[1][qi], tot: p.q[0][qi] + p.q[1][qi], siteM: soM + (margin - lead) * sh * QF[qi] / W, siteT: soT + restTot * sh * QF[qi] / W, sdM: S ? 0.4 + 8.2 * Math.sqrt(sh) : 8.2, sdT: S ? 0.6 + 8.6 * Math.sqrt(sh) : 8.6, soM, soT, tLine };
        (S ? lq : nq).push(r);
      }
      if (["Q1", "half", "Q3", "Q4 6:00", "Q4 2:00"].includes(name)) main.push(r);
    }
  }
  R.update(g, p);
}
const nFit = Math.round(gidOrder.length * 0.6), FIT = new Set(gidOrder.slice(0, nFit)), TEST = new Set(gidOrder.slice(nFit));
const isFit = (r) => FIT.has(r.gid), isTest = (r) => TEST.has(r.gid);

// ---------- calibration tools ----------
function metrics(items) { // items [{q,y}]
  const n = items.length; if (!n) return { n: 0 };
  let br = 0, ll = 0, sh = 0, hit = 0, c60 = 0, h60 = 0;
  for (const { q, y } of items) { br += (q - y) ** 2; const c = clip(q); ll -= y ? Math.log(c) : Math.log(1 - c); sh += Math.abs(q - 0.5); const ok = (q >= 0.5) === (y === 1); if (ok) hit++; if (Math.max(q, 1 - q) >= 0.6) { c60++; if (ok) h60++; } }
  return { n, brier: r4(br / n), logloss: r4(ll / n), ece: r4(ece(items)), sharp: r4(sh / n), hit: r4(hit / n), c60: { n: c60, rate: c60 ? r4(h60 / c60) : null } };
}
function ece(items) { const bins = Array.from({ length: 10 }, () => ({ n: 0, q: 0, y: 0 })); for (const { q, y } of items) { const b = bins[Math.min(9, Math.floor(q * 10))]; b.n++; b.q += q; b.y += y; } return bins.reduce((s, b) => s + Math.abs(b.q - b.y), 0) / items.length; }
function reliability(items) { // 'said' confidence on the favoured side vs hit rate, 5 bands
  const bands = [[0.5, 0.55], [0.55, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 1.01]], out = {};
  for (const [lo, hi] of bands) { const x = items.filter((i) => { const c = Math.max(i.q, 1 - i.q); return c >= lo && c < hi; }); if (!x.length) continue; out[`${lo}-${Math.min(1, hi)}`] = { n: x.length, said: r4(mean(x.map((i) => Math.max(i.q, 1 - i.q)))), hit: r4(mean(x.map((i) => ((i.q >= 0.5) === (i.y === 1) ? 1 : 0)))) }; }
  return out;
}
const logit = (q) => Math.log(clip(q) / (1 - clip(q)));
function fitPlatt(items) { // y ~ sigmoid(a + b*logit(q)), Newton
  let a = 0, b = 1;
  for (let it = 0; it < 50; it++) {
    let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0;
    for (const { q, y } of items) { const x = logit(q), p = 1 / (1 + Math.exp(-(a + b * x))), w = p * (1 - p); g0 += p - y; g1 += (p - y) * x; h00 += w; h01 += w * x; h11 += w * x * x; }
    h00 += 1e-6; h11 += 1e-6; const det = h00 * h11 - h01 * h01; a -= (h11 * g0 - h01 * g1) / det; b -= (h00 * g1 - h01 * g0) / det;
  }
  return { a: r4(a), b: r4(b), f: (q) => 1 / (1 + Math.exp(-(a + b * logit(q)))) };
}
function fitIso(items) { // PAV, then linear interpolation between block centres; clamp to [0.02, 0.98]
  const s = [...items].sort((u, v) => u.q - v.q), bl = [];
  for (const { q, y } of s) { bl.push({ w: 1, y, q }); while (bl.length > 1 && bl[bl.length - 2].y / bl[bl.length - 2].w >= bl[bl.length - 1].y / bl[bl.length - 1].w) { const t = bl.pop(), u = bl[bl.length - 1]; u.q = (u.q * u.w + t.q * t.w) / (u.w + t.w); u.y += t.y; u.w += t.w; } }
  const pts = bl.map((b) => [b.q, b.y / b.w]);
  return { blocks: pts.length, f: (q) => { let v; if (q <= pts[0][0]) v = pts[0][1]; else if (q >= pts[pts.length - 1][0]) v = pts[pts.length - 1][1]; else { let i = 1; while (pts[i][0] < q) i++; const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; v = y0 + (y1 - y0) * (q - x0) / (x1 - x0); } return Math.min(0.98, Math.max(0.02, v)); } };
}
function gridBest(fn, lo, hi, step) { let best = null; for (let x = lo; x <= hi + 1e-9; x += step) { const v = fn(x); if (!best || v < best.v) best = { x: +x.toFixed(4), v }; } return best.x; }
const brierOf = (items) => mean(items.map(({ q, y }) => (q - y) ** 2));

// seeded bootstrap of paired Brier difference, clustered by game
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function pairedCI(rows, fBase, fVar, yFn, tag) {
  const per = new Map(); let n = 0, sum = 0;
  for (const r of rows) { const a = fBase(r), b = fVar(r); if (a == null || b == null) continue; const y = yFn(r), d = (b - y) ** 2 - (a - y) ** 2; const e = per.get(r.gid) || [0, 0]; e[0] += d; e[1]++; per.set(r.gid, e); sum += d; n++; }
  const gs = [...per.values()], rnd = rng(SEED + tag.length * 7919 + tag.charCodeAt(0)), draws = [];
  for (let b = 0; b < B; b++) { let s = 0, c = 0; for (let i = 0; i < gs.length; i++) { const x = gs[Math.floor(rnd() * gs.length)]; s += x[0]; c += x[1]; } draws.push(s / c); }
  draws.sort((u, v) => u - v);
  return { n, games: gs.length, diff: +(sum / n).toFixed(5), ci95: [+draws[Math.floor(0.025 * B)].toFixed(5), +draws[Math.floor(0.975 * B)].toFixed(5)], holds: draws[Math.floor(0.975 * B)] < 0 };
}

// generic study: base prob fn + sd-scale variant + Platt + isotonic, fitted on FIT, graded on TEST
function study(rows, yFn, baseF, sdF, tag, extra = {}) {
  const fitR = rows.filter(isFit), testR = rows.filter(isTest);
  const it = (rs, f) => rs.map((r) => ({ q: f(r), y: yFn(r) }));
  const k = sdF ? gridBest((s) => brierOf(it(fitR, (r) => sdF(r, s))), 0.7, 4.0, 0.02) : null;
  const P = fitPlatt(it(fitR, baseF)), I = fitIso(it(fitR, baseF));
  const V = { site: baseF, ...(sdF ? { sdScaled: (r) => sdF(r, k) } : {}), platt: (r) => P.f(baseF(r)), isotonic: (r) => I.f(baseF(r)), ...extra };
  const o = { fitGames: new Set(fitR.map((r) => r.gid)).size, testGames: new Set(testR.map((r) => r.gid)).size, sdScaleFit: k, platt: { a: P.a, b: P.b }, isoBlocks: I.blocks, fit: {}, test: {}, testReliability: {}, pairedTest: {} };
  for (const [name, f] of Object.entries(V)) {
    o.fit[name] = metrics(it(fitR, f)); o.test[name] = metrics(it(testR, f)); o.testReliability[name] = reliability(it(testR, f));
    if (name !== "site") o.pairedTest[name] = pairedCI(testR, baseF, f, yFn, tag + name);
  }
  return o;
}

const out = { updated: new Date().toISOString(), split: { games: gidOrder.length, fit: nFit, test: gidOrder.length - nFit, fitThrough: G.find((x) => x.g.id === gidOrder[nFit - 1])?.g.date?.slice(0, 10), testFrom: G.find((x) => x.g.id === gidOrder[nFit])?.g.date?.slice(0, 10) }, seed: SEED, bootstrap: B, A: {}, B: {}, C: {}, D: {}, E: {} };

// ---------- A + D. pre-game quarter / half winner (site sd 7 / 9.5, share split prM) and totals ----------
for (const k of ["Q1", "Q2", "Q3", "Q4", "H1", "H2"]) {
  const rs = pre.filter((r) => r.k === k), w = rs.filter((r) => r.mH !== 0), sd0 = k[0] === "H" ? 9.5 : 7, yW = (r) => (r.mH > 0 ? 1 : 0);
  const fitW = w.filter(isFit);
  const sdFlat = gridBest((s) => brierOf(fitW.map((r) => ({ q: 1 - pnorm(-r.flatM / (sd0 * s)), y: yW(r) }))), 0.7, 2.0, 0.02);
  const winner = study(w, yW, (r) => 1 - pnorm(-r.prM / sd0), (r, s) => 1 - pnorm(-r.prM / (sd0 * s)), "pw" + k,
    { sdEmpiricalFit: (r) => 1 - pnorm(-r.prM / Math.sqrt(mean(fitW.map((x) => (x.mH - x.prM) ** 2)))), flatSplit: (r) => 1 - pnorm(-r.flatM / sd0), flatSplitSdScaled: (r) => 1 - pnorm(-r.flatM / (sd0 * sdFlat)) });
  winner.flatSdScaleFit = sdFlat;
  winner.empiricalMarginSd = { fit: r4(Math.sqrt(mean(fitW.map((r) => (r.mH - r.prM) ** 2)))), test: r4(Math.sqrt(mean(w.filter(isTest).map((r) => (r.mH - r.prM) ** 2)))) };
  // totals: line = half(prT) (model's own line). Site has no stored pre-game quarter-total chance, so base = no-bias normal with the
  // FIT empirical sd; variant = + FIT bias. Also MAE of the point projection, and flat-QF split.
  const fitR = rs.filter(isFit), testR = rs.filter(isTest), yO = (r) => (r.tot > half(r.prT) ? 1 : 0);
  const bias = mean(fitR.map((r) => r.tot - r.prT)), sdT = Math.sqrt(mean(fitR.map((r) => (r.tot - r.prT - bias) ** 2)));
  const base = (r) => 1 - pnorm((half(r.prT) - r.prT) / sdT), biased = (r) => 1 - pnorm((half(r.prT) - r.prT - bias) / sdT);
  const totals = { fitBias: r4(bias), fitSd: r4(sdT), testBias: r4(mean(testR.map((r) => r.tot - r.prT))), testOverRateAtLine: r4(mean(testR.map(yO))),
    maeTest: { shareSplit: r4(mean(testR.map((r) => Math.abs(r.tot - r.prT)))), shareSplitBiasFixed: r4(mean(testR.map((r) => Math.abs(r.tot - r.prT - bias)))), flatQF: r4(mean(testR.map((r) => Math.abs(r.tot - r.flatT)))) },
    test: { noBias: metrics(testR.map((r) => ({ q: base(r), y: yO(r) }))), fitBias: metrics(testR.map((r) => ({ q: biased(r), y: yO(r) }))), coin: metrics(testR.map((r) => ({ q: 0.5, y: yO(r) }))) },
    pairedTest_fitBias_vs_noBias: pairedCI(testR, base, biased, yO, "pt" + k) };
  out[k[0] === "H" ? "D" : "A"][k] = { winner, totals };
}

// ---------- A. live next-quarter (end Q1 / half / end Q3) and live in-quarter (6:00 / 2:00) winner + total ----------
const yQW = (r) => (r.q.mar > 0 ? 1 : 0), yQO = (r) => (r.q.tot > r.q.tLine ? 1 : 0);
const qWin = (r, s = 1, dM = 0) => 1 - pnorm(-(r.q.siteM + dM) / (r.q.sdM * s));
const qOver = (r, s = 1, dT = 0) => 1 - pnorm((r.q.tLine - r.q.siteT - dT) / (r.q.sdT * s));
for (const [lab, rows] of [["nextQuarter", nq], ["liveInQuarter", lq]]) {
  const w = rows.filter((r) => r.q.mar !== 0), t = rows.filter((r) => r.q.soT <= r.q.tLine);
  out.A[lab] = { empiricalSd: { marginFit: r4(Math.sqrt(mean(w.filter(isFit).map((r) => (r.q.mar - r.q.siteM) ** 2)))), siteSdM: lab === "nextQuarter" ? 8.2 : "0.4+8.2*sqrt(share)" } };
  out.A[lab].winner = study(w, yQW, (r) => qWin(r), (r, s) => qWin(r, s), "qw" + lab);
  // totals: intercept by moment (fit) then sd scale (fit), the N3 intercept fix combined with sd tuning
  const fitT = t.filter(isFit), moms = [...new Set(t.map((r) => r.name))];
  const ic = Object.fromEntries(moms.map((m) => [m, mean(fitT.filter((r) => r.name === m).map((r) => r.q.tot - r.q.siteT))]));
  const sT = gridBest((s) => brierOf(fitT.map((r) => ({ q: qOver(r, s, ic[r.name]), y: yQO(r) }))), 0.7, 2.0, 0.02);
  out.A[lab].total = study(t, yQO, (r) => qOver(r), (r, s) => qOver(r, s), "qt" + lab,
    { interceptOnly: (r) => qOver(r, 1, ic[r.name]), interceptPlusSd: (r) => qOver(r, sT, ic[r.name]) });
  out.A[lab].total.interceptsFit = Object.fromEntries(Object.entries(ic).map(([m, v]) => [m, r4(v)])); out.A[lab].total.interceptPlusSdScale = sT;
}

// ---------- B. team Q4-collapse adjustment (walk-forward) at end of Q3 ----------
{
  const rs = nq.filter((r) => r.name === "Q3"); // date order
  const hist = {}; // team -> [sum, n] of prior Q4 residuals (team perspective) vs site next-quarter mean
  for (const r of rs) {
    const gH = hist[r.home] || [0, 0], gA = hist[r.away] || [0, 0];
    r.tq = { sH: gH[0], nH: gH[1], sA: gA[0], nA: gA[1] };
    const e = r.q.mar - r.q.siteM; (hist[r.home] ||= [0, 0])[0] += e; hist[r.home][1]++; (hist[r.away] ||= [0, 0])[0] -= e; hist[r.away][1]++;
  }
  const adj = (r, n0) => r.tq.sH / (r.tq.nH + n0) - r.tq.sA / (r.tq.nA + n0);
  const w = rs.filter((r) => r.q.mar !== 0), fitW = w.filter(isFit), testW = w.filter(isTest);
  let best = null; for (const n0 of [2, 5, 10, 20, 40, 80]) for (let c = 0; c <= 1.5 + 1e-9; c += 0.1) { const v = brierOf(fitW.map((r) => ({ q: qWin(r, 1, c * adj(r, n0)), y: yQW(r) }))); if (!best || v < best.v) best = { n0, c: +c.toFixed(2), v }; }
  // reference: the site's flat Q4 bias (team-blind intercept) fitted on FIT, plus sd scale — so the team term is tested beyond a plain intercept
  const ic = mean(fitW.map((r) => r.q.mar - r.q.siteM));
  const sdK = gridBest((s) => brierOf(fitW.map((r) => ({ q: qWin(r, s), y: yQW(r) }))), 0.7, 2.0, 0.02);
  const sdK2 = gridBest((s) => brierOf(fitW.map((r) => ({ q: qWin(r, s, best.c * adj(r, best.n0)), y: yQW(r) }))), 0.7, 2.0, 0.02);
  const V = { teamAdj: (r) => qWin(r, 1, best.c * adj(r, best.n0)), sdOnly: (r) => qWin(r, sdK), teamAdjPlusSd: (r) => qWin(r, sdK2, best.c * adj(r, best.n0)), flatIntercept: (r) => qWin(r, 1, ic) };
  out.B = { rows: w.length, fitBest: { n0: best.n0, scale: best.c }, sdScale: sdK, sdScaleWithTeam: sdK2, flatInterceptFit: r4(ic),
    marginRmseTest: { site: rmse(testW.map((r) => r.q.mar - r.q.siteM)), teamAdj: rmse(testW.map((r) => r.q.mar - r.q.siteM - best.c * adj(r, best.n0))) },
    test: { site: metrics(testW.map((r) => ({ q: qWin(r), y: yQW(r) }))), ...Object.fromEntries(Object.entries(V).map(([k, f]) => [k, metrics(testW.map((r) => ({ q: f(r), y: yQW(r) })))])) },
    pairedTest: Object.fromEntries(Object.entries(V).map(([k, f]) => [k, pairedCI(testW, (r) => qWin(r), f, yQW, "tq" + k)])),
    // does a team's FIT-period Q4 residual predict its TEST-period residual? (persistence check)
    persistence: (() => { const T = {}; for (const r of rs) { const e = r.q.mar - r.q.siteM, part = isFit(r) ? 0 : 1; for (const [t, s] of [[r.home, 1], [r.away, -1]]) { (T[t] ||= [[], []])[part].push(s * e); } } const teams = Object.keys(T).filter((t) => T[t][0].length >= 5 && T[t][1].length >= 5); const a = teams.map((t) => mean(T[t][0])), b = teams.map((t) => mean(T[t][1])); const ma = mean(a), mb = mean(b); let n = 0, da = 0, db = 0; for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return { teams: teams.length, corrFitVsTest: r4(n / Math.sqrt(da * db)) }; })() };
}

// ---------- C. overtime probability + OT-aware total ----------
{
  const moms = ["Q3", "Q4 6:00", "Q4 2:00"], rs = main.filter((r) => moms.includes(r.name)), yOT = (r) => (r.ot ? 1 : 0);
  const pOT = (r, s = 1) => pnorm((0.5 - r.siteM) / (r.siteSd * s)) - pnorm((-0.5 - r.siteM) / (r.siteSd * s));
  const fitR = rs.filter(isFit), testR = rs.filter(isTest);
  // variant 1: multiply pOT by k (fit by Brier); variant 2: per-moment Platt on logit(pOT)
  const k = gridBest((x) => brierOf(fitR.map((r) => ({ q: Math.min(0.9, x * pOT(r)), y: yOT(r) }))), 0.5, 3.0, 0.05);
  const pl = Object.fromEntries(moms.map((m) => [m, fitPlatt(fitR.filter((r) => r.name === m).map((r) => ({ q: pOT(r), y: yOT(r) })))]));
  const V = { scaled: (r) => Math.min(0.9, k * pOT(r)), plattByMoment: (r) => pl[r.name].f(pOT(r)) };
  out.C = { otGames: { fit: new Set(fitR.filter((r) => r.ot).map((r) => r.gid)).size, test: new Set(testR.filter((r) => r.ot).map((r) => r.gid)).size }, scaleFit: k, plattFit: Object.fromEntries(moms.map((m) => [m, { a: pl[m].a, b: pl[m].b }])), byMoment: {} };
  for (const m of moms) {
    const tr = testR.filter((r) => r.name === m), fr = fitR.filter((r) => r.name === m);
    out.C.byMoment[m] = { fit: { sumSite: r4(fr.reduce((s, r) => s + pOT(r), 0)), actual: fr.filter((r) => r.ot).length }, test: { n: tr.length, sumSite: r4(tr.reduce((s, r) => s + pOT(r), 0)), sumScaled: r4(tr.reduce((s, r) => s + V.scaled(r), 0)), sumPlatt: r4(tr.reduce((s, r) => s + V.plattByMoment(r), 0)), actual: tr.filter((r) => r.ot).length,
      brier: { site: metrics(tr.map((r) => ({ q: pOT(r), y: yOT(r) }))).brier, scaled: metrics(tr.map((r) => ({ q: V.scaled(r), y: yOT(r) }))).brier, platt: metrics(tr.map((r) => ({ q: V.plattByMoment(r), y: yOT(r) }))).brier, baseRateFit: brierOf(tr.map((r) => ({ q: fr.filter((x) => x.ot).length / fr.length, y: yOT(r) }))) } } };
  }
  out.C.pairedTest = Object.fromEntries(Object.entries(V).map(([n, f]) => [n, pairedCI(testR, (r) => pOT(r), f, yOT, "ot" + n)]));
  // OT-aware total: final total += c * pOT (c fit by least squares on FIT), graded by RMSE and over-pre-line Brier on TEST
  const c = (() => { let num = 0, den = 0; for (const r of fitR) { const x = pOT(r), e = r.ftot - r.siteT; num += x * e; den += x * x; } return num / den; })();
  const yT = (r) => (r.ftot > half(r.preT) ? 1 : 0), nO = testR.filter((r) => r.tot <= half(r.preT));
  const oS = (r) => 1 - pnorm((half(r.preT) - r.siteT) / r.siteTsd), oC = (r) => 1 - pnorm((half(r.preT) - r.siteT - c * pOT(r)) / r.siteTsd);
  out.C.total = { cFit: r4(c), rmseTest: { site: rmse(testR.map((r) => r.ftot - r.siteT)), otAware: rmse(testR.map((r) => r.ftot - r.siteT - c * pOT(r))) }, biasTest: { site: r4(mean(testR.map((r) => r.ftot - r.siteT))), otAware: r4(mean(testR.map((r) => r.ftot - r.siteT - c * pOT(r)))) },
    overPreLine: { site: metrics(nO.map((r) => ({ q: oS(r), y: yT(r) }))), otAware: metrics(nO.map((r) => ({ q: oC(r), y: yT(r) }))), paired: pairedCI(nO, oS, oC, yT, "otTot") } };
}

// ---------- E. live game winner (already ~79%): calibration only ----------
{
  const yW = (r) => (r.fm > 0 ? 1 : 0), base = (r) => 1 - pnorm(-r.siteM / r.siteSd);
  out.E.all = study(main, yW, base, (r, s) => 1 - pnorm(-r.siteM / (r.siteSd * s)), "gw");
  out.E.byMomentTestBrier = Object.fromEntries(["Q1", "half", "Q3", "Q4 6:00", "Q4 2:00"].map((m) => [m, metrics(main.filter((r) => r.name === m && isTest(r)).map((r) => ({ q: base(r), y: yW(r) })))]));
}

writeJSON(path.join(DATA, "bs2-nba-07-calib.json"), out, true);
// console summary
const sm = (o) => Object.fromEntries(Object.entries(o.pairedTest).map(([k, v]) => [k, [v.diff, v.ci95, v.holds]]));
console.log(JSON.stringify({ split: out.split,
  A_pre: Object.fromEntries(["Q1", "Q2", "Q3", "Q4"].map((k) => [k, { sd: out.A[k].winner.sdScaleFit, sdFlat: out.A[k].winner.flatSdScaleFit, testBrier: Object.fromEntries(Object.entries(out.A[k].winner.test).map(([n, v]) => [n, v.brier])), paired: sm(out.A[k].winner) }])),
  D_half: Object.fromEntries(["H1", "H2"].map((k) => [k, { sd: out.D[k].winner.sdScaleFit, testBrier: Object.fromEntries(Object.entries(out.D[k].winner.test).map(([n, v]) => [n, v.brier])), paired: sm(out.D[k].winner), tot: out.D[k].totals.pairedTest_fitBias_vs_noBias }])),
  A_tot: Object.fromEntries(["Q1", "Q2", "Q3", "Q4"].map((k) => [k, [out.A[k].totals.fitBias, out.A[k].totals.testBias, out.A[k].totals.pairedTest_fitBias_vs_noBias.diff, out.A[k].totals.pairedTest_fitBias_vs_noBias.ci95]])),
  A_nq: { w: [out.A.nextQuarter.winner.sdScaleFit, sm(out.A.nextQuarter.winner)], t: [out.A.nextQuarter.total.sdScaleFit, sm(out.A.nextQuarter.total)] },
  A_lq: { w: [out.A.liveInQuarter.winner.sdScaleFit, sm(out.A.liveInQuarter.winner)], t: [out.A.liveInQuarter.total.sdScaleFit, sm(out.A.liveInQuarter.total)] },
  B: { best: out.B.fitBest, persist: out.B.persistence, paired: Object.fromEntries(Object.entries(out.B.pairedTest).map(([k, v]) => [k, [v.diff, v.ci95, v.holds]])) },
  C: { k: out.C.scaleFit, ot: out.C.otGames, mom: out.C.byMoment, paired: Object.fromEntries(Object.entries(out.C.pairedTest).map(([k, v]) => [k, [v.diff, v.ci95]])), total: out.C.total },
  E: { sd: out.E.all.sdScaleFit, test: Object.fromEntries(Object.entries(out.E.all.test).map(([k, v]) => [k, [v.brier, v.ece, v.sharp]])), paired: sm(out.E.all) } }, null, 0));
