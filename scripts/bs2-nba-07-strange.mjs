// BS2-NBA-07 "Doctor Strange" pass: enumerate ALL reasonable variants per live / quarter / half market (every grid point,
// model form, window), score each on the OLDER 60% of season games only, choose on OLDER only, then confirm the choice on the
// NEWER 40%. Fixed-form variants (grid points) are scored directly on OLDER; variants with fitted parameters (Platt, isotonic,
// empirical sd, per-moment intercepts, base rate) are scored by 5-fold out-of-fold predictions inside OLDER (folds = game index
// mod 5), so every variant is scored on the same OLDER rows. The chosen variant is then refit on all OLDER and graded on NEWER.
// Reports per market: the site, the best on OLDER, and the next 3 runner-ups, with OLDER score and NEWER Brier + paired diff
// vs site with a 95% game-cluster bootstrap (2000 draws, fixed seed). The NEWER set is never used to choose.
// Pure reads, no network. Writes data/bs2-nba-07-strange.json.
//   node scripts/bs2-nba-07-strange.mjs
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


// ---------- tournament machinery ----------
const gIdx = new Map(gidOrder.map((g, i) => [g, i]));
const fold = (r) => gIdx.get(r.gid) % 5;
const rng1 = (a, b, st) => { const o = []; for (let x = a; x <= b + 1e-9; x += st) o.push(+x.toFixed(4)); return o; };
function tournament(label, rows, yFn, variants, siteName) {
  const older = rows.filter(isFit), newer = rows.filter(isTest);
  const scoreOlder = (v) => {
    if (v.fixed) return brierOf(older.map((r) => ({ q: v.fixed(r), y: yFn(r) })));
    let s = 0; for (let k = 0; k < 5; k++) { const tr = older.filter((r) => fold(r) !== k), te = older.filter((r) => fold(r) === k), f = v.fit(tr); for (const r of te) s += (f(r) - yFn(r)) ** 2; }
    return s / older.length;
  };
  const scored = variants.map((v) => ({ v, older: scoreOlder(v) })).sort((a, b) => a.older - b.older);
  const site = variants.find((v) => v.name === siteName), siteF = site.fixed;
  const final = (v) => v.fixed || v.fit(older);
  const report = (x, i) => { const f = final(x.v); return { rank: i + 1, name: x.v.name, fitted: !x.v.fixed, olderBrier: r4(x.older), newerBrier: r4(brierOf(newer.map((r) => ({ q: f(r), y: yFn(r) })))), newerVsSite: x.v.name === siteName ? null : pairedCI(newer, siteF, f, yFn, label + x.v.name) }; };
  const siteRank = scored.findIndex((x) => x.v.name === siteName);
  return { nVariants: variants.length, olderRows: older.length, newerRows: newer.length,
    site: { rank: siteRank + 1, olderBrier: r4(scored[siteRank].older), newerBrier: r4(brierOf(newer.map((r) => ({ q: siteF(r), y: yFn(r) })))) },
    chosen: scored[0].v.name, top4: scored.slice(0, 4).map(report) };
}
const platt = (base, yFn) => (tr) => { const P = fitPlatt(tr.map((r) => ({ q: base(r), y: yFn(r) }))); return (r) => P.f(base(r)); };
const iso = (base, yFn) => (tr) => { const I = fitIso(tr.map((r) => ({ q: base(r), y: yFn(r) }))); return (r) => I.f(base(r)); };
const out = { updated: new Date().toISOString(), rule: "choose on OLDER only (fixed variants: OLDER Brier; fitted: 5-fold OOF inside OLDER); confirm on NEWER", split: { games: gidOrder.length, older: nFit, newer: gidOrder.length - nFit }, seed: SEED, bootstrap: B, markets: {} };
const M = out.markets;

// 1. pre-game quarter / half winner: blend of share split and flat split (w), sd scale (s), coin, Platt, isotonic, empirical sd
for (const k of ["Q1", "Q2", "Q3", "Q4", "H1", "H2"]) {
  const w = pre.filter((r) => r.k === k && r.mH !== 0), sd0 = k[0] === "H" ? 9.5 : 7, y = (r) => (r.mH > 0 ? 1 : 0);
  const mu = (r, a) => a * r.prM + (1 - a) * r.flatM, V = [];
  for (const a of [0, 0.25, 0.5, 0.75, 1]) for (const s of rng1(0.8, 3.0, 0.1)) V.push({ name: `w${a}_s${s}`, fixed: (r) => 1 - pnorm(-mu(r, a) / (sd0 * s)) });
  const site = (r) => 1 - pnorm(-r.prM / sd0);
  V.push({ name: "coin", fixed: () => 0.5 }, { name: "platt_site", fit: platt(site, y) }, { name: "iso_site", fit: iso(site, y) });
  for (const a of [0, 1]) V.push({ name: `empSd_w${a}`, fit: (tr) => { const sd = Math.sqrt(mean(tr.map((r) => (r.mH - mu(r, a)) ** 2))); return (r) => 1 - pnorm(-mu(r, a) / sd); } });
  M[`pre_${k}_winner`] = tournament("pw" + k, w, y, V, "w1_s1");
  // totals vs the model's own line half(prT)
  const rs = pre.filter((r) => r.k === k), yo = (r) => (r.tot > half(r.prT) ? 1 : 0), sds = k[0] === "H" ? [9, 10.5, 12, 13.5, 15] : [6, 7, 8, 9, 10], sdMid = k[0] === "H" ? 12 : 8, T = [];
  const muT = (r, a) => a * r.prT + (1 - a) * r.flatT;
  for (const a of [0, 0.5, 1]) for (const b of rng1(-3, 1, 0.25)) for (const sd of sds) T.push({ name: `w${a}_b${b}_sd${sd}`, fixed: (r) => 1 - pnorm((half(r.prT) - muT(r, a) - b) / sd) });
  T.push({ name: "coin", fixed: () => 0.5 }, { name: "biasSdFit_w1", fit: (tr) => { const b = mean(tr.map((r) => r.tot - r.prT)), sd = Math.sqrt(mean(tr.map((r) => (r.tot - r.prT - b) ** 2))); return (r) => 1 - pnorm((half(r.prT) - r.prT - b) / sd); } },
    { name: "overRateFit", fit: (tr) => { const p = mean(tr.map(yo)); return () => p; } });
  M[`pre_${k}_total`] = tournament("pt" + k, rs, yo, T, `w1_b0_sd${sdMid}`);
}

// 2. live next-quarter (end Q1/half/Q3) and live in-quarter (Q1-Q4 6:00/2:00): winner and total
const yQW = (r) => (r.q.mar > 0 ? 1 : 0), yQO = (r) => (r.q.tot > r.q.tLine ? 1 : 0);
const qWin = (r, s = 1, d = 0) => 1 - pnorm(-(r.q.siteM + d) / (r.q.sdM * s));
const qOver = (r, s = 1, d = 0) => 1 - pnorm((r.q.tLine - r.q.siteT - d) / (r.q.sdT * s));
const byMomMean = (tr, f) => { const o = {}; for (const m of new Set(tr.map((r) => r.name))) o[m] = mean(tr.filter((r) => r.name === m).map(f)); return o; };
for (const [lab, rows] of [["nextQuarter", nq], ["liveInQuarter", lq], ["nextQ4only", nq.filter((r) => r.name === "Q3")], ["liveQ4only", lq.filter((r) => r.P === 4)]]) {
  const w = rows.filter((r) => r.q.mar !== 0), V = [];
  for (const s of rng1(0.8, 1.6, 0.04)) for (const d of rng1(-1, 1, 0.25)) V.push({ name: `s${s}_d${d}`, fixed: (r) => qWin(r, s, d) });
  V.push({ name: "platt", fit: platt((r) => qWin(r), yQW) }, { name: "iso", fit: iso((r) => qWin(r), yQW) }, { name: "momIntercept", fit: (tr) => { const ic = byMomMean(tr, (r) => r.q.mar - r.q.siteM); return (r) => qWin(r, 1, ic[r.name] ?? 0); } });
  M[`${lab}_winner`] = tournament("qw" + lab, w, yQW, V, "s1_d0");
  const t = rows.filter((r) => r.q.soT <= r.q.tLine), T = [];
  for (const s of rng1(0.8, 1.6, 0.05)) for (const d of rng1(-3, 1, 0.25)) T.push({ name: `s${s}_d${d}`, fixed: (r) => qOver(r, s, d) });
  T.push({ name: "platt", fit: platt((r) => qOver(r), yQO) }, { name: "iso", fit: iso((r) => qOver(r), yQO) },
    { name: "momIntercept", fit: (tr) => { const ic = byMomMean(tr, (r) => r.q.tot - r.q.siteT); return (r) => qOver(r, 1, ic[r.name] ?? 0); } },
    { name: "momInterceptEmpSd", fit: (tr) => { const ic = byMomMean(tr, (r) => r.q.tot - r.q.siteT), sc = Math.sqrt(mean(tr.map((r) => ((r.q.tot - r.q.siteT - (ic[r.name] ?? 0)) / r.q.sdT) ** 2))); return (r) => qOver(r, sc, ic[r.name] ?? 0); } });
  M[`${lab}_total`] = tournament("qt" + lab, t, yQO, T, "s1_d0");
}

// 3. team Q4-collapse adjustment at end of Q3 (walk-forward team Q4 residual; shrink n0, scale c, window, sd scale s)
{
  const rs = nq.filter((r) => r.name === "Q3"), hist = {};
  for (const r of rs) { r.th = [...(hist[r.home] || [])]; r.ta = [...(hist[r.away] || [])]; const e = r.q.mar - r.q.siteM; (hist[r.home] ||= []).push(e); (hist[r.away] ||= []).push(-e); }
  const adj = (r, n0, win) => { const h = win ? r.th.slice(-win) : r.th, a = win ? r.ta.slice(-win) : r.ta; return h.reduce((s, x) => s + x, 0) / (h.length + n0) - a.reduce((s, x) => s + x, 0) / (a.length + n0); };
  const w = rs.filter((r) => r.q.mar !== 0), V = [];
  for (const s of [0.9, 1, 1.1, 1.2, 1.3]) { V.push({ name: `c0_s${s}`, fixed: (r) => qWin(r, s) }); for (const n0 of [2, 5, 10, 20, 40, 80]) for (const win of [0, 10, 20]) for (const c of rng1(0.1, 1.5, 0.1)) V.push({ name: `n0${n0}_win${win || "all"}_c${c}_s${s}`, fixed: (r) => qWin(r, s, c * adj(r, n0, win)) }); }
  V.push({ name: "flatInterceptFit", fit: (tr) => { const ic = mean(tr.map((r) => r.q.mar - r.q.siteM)); return (r) => qWin(r, 1, ic); } });
  M.teamQ4collapse_nextQ4winner = tournament("tq", w, yQW, V, "c0_s1");
}

// 4. overtime chance (end Q3, Q4 6:00, Q4 2:00) and OT-aware total
{
  const moms = ["Q3", "Q4 6:00", "Q4 2:00"], rs = main.filter((r) => moms.includes(r.name)), y = (r) => (r.ot ? 1 : 0);
  const pOT = (r, s = 1) => pnorm((0.5 - r.siteM) / (r.siteSd * s)) - pnorm((-0.5 - r.siteM) / (r.siteSd * s)), V = [];
  for (const k of rng1(0.5, 3, 0.1)) for (const s of [0.8, 0.9, 1, 1.1, 1.2, 1.4]) V.push({ name: `k${k}_s${s}`, fixed: (r) => Math.min(0.9, k * pOT(r, s)) });
  V.push({ name: "baseRateByMoment", fit: (tr) => { const p = byMomMean(tr, y); return (r) => p[r.name]; } },
    { name: "plattByMoment", fit: (tr) => { const P = Object.fromEntries(moms.map((m) => [m, fitPlatt(tr.filter((r) => r.name === m).map((r) => ({ q: pOT(r), y: y(r) })))])); return (r) => P[r.name].f(pOT(r)); } });
  M.overtime_chance = tournament("ot", rs, y, V, "k1_s1");
  const nO = rs.filter((r) => r.tot <= half(r.preT)), yT = (r) => (r.ftot > half(r.preT) ? 1 : 0), T = [];
  for (const c of rng1(0, 30, 2)) for (const s of [0.9, 1, 1.1]) T.push({ name: `c${c}_tsd${s}`, fixed: (r) => 1 - pnorm((half(r.preT) - r.siteT - c * pOT(r)) / (r.siteTsd * s)) });
  M.overtime_awareGameTotal = tournament("ott", nO, yT, T, "c0_tsd1");
}

// 5. live game winner (Q1, half, Q3, Q4 6:00, Q4 2:00)
{
  const y = (r) => (r.fm > 0 ? 1 : 0), base = (r) => 1 - pnorm(-r.siteM / r.siteSd), V = [];
  for (const s of rng1(0.8, 1.4, 0.02)) V.push({ name: `s${s}`, fixed: (r) => 1 - pnorm(-r.siteM / (r.siteSd * s)) });
  V.push({ name: "platt", fit: platt(base, y) }, { name: "iso", fit: iso(base, y) },
    { name: "plattByMoment", fit: (tr) => { const P = {}; for (const m of new Set(tr.map((r) => r.name))) P[m] = fitPlatt(tr.filter((r) => r.name === m).map((r) => ({ q: base(r), y: y(r) }))); return (r) => P[r.name].f(base(r)); } });
  M.live_gameWinner = tournament("gw", main, y, V, "s1");
}

writeJSON(path.join(DATA, "bs2-nba-07-strange.json"), out, true);
console.log(JSON.stringify({ split: out.split, m: Object.fromEntries(Object.entries(M).map(([k, v]) => [k, { n: v.nVariants, site: [v.site.rank, v.site.olderBrier, v.site.newerBrier], top: v.top4.map((t) => [t.name, t.olderBrier, t.newerBrier, t.newerVsSite && [t.newerVsSite.diff, t.newerVsSite.ci95]]) }])) }));
