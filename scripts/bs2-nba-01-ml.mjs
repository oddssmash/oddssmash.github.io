// bs2-nba-01-ml: Bayesian (partial pooling / MAP + Laplace) study of MONEYLINE win chance on top of the t70 game ensemble.
// Every feature is walk-forward (box scores before the game). Sportsbook data is never used (the log is used only to grade picks).
// Part G (all games): base = t70 form logit fitted on the PRIOR season only; current season (>= 2026-10-20) split by day 60/40.
//   Every variant is enumerated and scored on the OLDER 60% only (5-fold day-block CV log loss); best + runners-up confirmed on NEWER.
// Part L (graded log ML picks): t70 raw=(prodP+pEns)/2 vs raw=(prodP+pVariant)/2, Platt on log-older, threshold 0.55, judged on log-newer.
// Usage: node scripts/bs2-nba-01-ml.mjs   -> data/bs2-nba-01-ml.json
import fs from "node:fs";
import path from "node:path";
import { ROOT, rd, r3, sig, logit, loadGames, replay, fitLogit, fitOLS, candidatesFor } from "./t70-nba-lib.mjs";

const LOGF = path.join(ROOT, "data", "bs2-nba-01-log.json"); // fresh copy of https://oddssmash.github.io/nba/data/mainline-log.json
const LOG = rd(LOGF), LGM = new Map(LOG.games.map((g) => [String(g.game), g]));
const START = "2026-10-20", SEED = 20261214;
const games = loadGames();
const DAY = 864e5, dn = (d) => Date.parse(d.slice(0, 10));

// ---------- seeded RNG
let rs = SEED; const rnd = () => { rs = (rs * 1664525 + 1013904223) >>> 0; return rs / 4294967296; };

// ---------- MAP logistic with per-parameter Gaussian priors + Laplace covariance
function solve(A, b) { const n = b.length, M = A.map((r, i) => [...r, b[i]]); for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } } return M.map((r, i) => r[n] / r[i]); }
const inv = (A) => A.map((_, j) => solve(A, A.map((__, i) => (i === j ? 1 : 0)))).reduce((M, col, j) => { col.forEach((v, i) => (M[i][j] = v)); return M; }, A.map((r) => r.map(() => 0)));
function fitMAP(X, y, mu, sd) { const k = mu.length; let b = mu.slice(); let H;
  for (let it = 0; it < 60; it++) { const g = b.map((v, j) => -(v - mu[j]) / sd[j] ** 2); H = mu.map((_, j) => mu.map((__, l) => (j === l ? 1 / sd[j] ** 2 : 0)));
    for (let i = 0; i < X.length; i++) { const p = sig(X[i].reduce((s, x, j) => s + x * b[j], 0)), w = p * (1 - p); for (let j = 0; j < k; j++) { g[j] += (y[i] - p) * X[i][j]; for (let l = 0; l < k; l++) H[j][l] += w * X[i][j] * X[i][l]; } }
    const st = solve(H, g); for (let j = 0; j < k; j++) b[j] += st[j]; if (Math.max(...st.map(Math.abs)) < 1e-9) break; }
  const C = inv(H); return { b, sd: C.map((r, i) => Math.sqrt(r[i])) }; }

// ---------- base models on PRIOR season only (no current-season data)
const histPrior = [];
replay(games, (g, ctx) => { const day = g.date.slice(0, 10); if (day >= START || ![2, 3].includes(g.stype)) return;
  const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  const tf = ctx.team(String(g.home), String(g.away), day, g.season, (id) => !play.has(id)); if (tf.nH < 3 || tf.nA < 3) return;
  histPrior.push({ x: [1, tf.mNet, tf.eloD, tf.avD], y: g.hs > g.as ? 1 : 0, m: g.hs - g.as }); });
const mlB = fitLogit(histPrior.map((h) => h.x), histPrior.map((h) => h.y), 0), marB = fitOLS(histPrior.map((h) => h.x), histPrior.map((h) => h.m));

// ---------- walk-forward feature build over every game
const KS = [2, 5, 10, 20, 40, 80], NS = [10, 15, 20, 30, 50], NK = [0, 5, 10, 20], EWA = [0.05, 0.1, 0.2];
const RES = new Map(), SEAS = new Map(), EWR = new Map(), LAST = new Map(), PMIN = new Map(), SEASON = { s: null };
const resArr = (t) => RES.get(t) || RES.set(t, []).get(t);
const recs = [];
replay(games, (g, ctx) => {
  const day = g.date.slice(0, 10), H = String(g.home), A = String(g.away);
  if (g.season !== SEASON.s) { SEASON.s = g.season; SEAS.clear(); }
  const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  const tf = ctx.team(H, A, day, g.season, (id) => !play.has(id));
  const x = [1, tf.mNet, tf.eloD, tf.avD], L0 = x.reduce((s, v, j) => s + v * mlB[j], 0), mPred = x.reduce((s, v, j) => s + v * marB[j], 0);
  const rest = (t) => (LAST.has(t) ? (dn(day) - LAST.get(t)) / DAY : 9);
  const se = (t) => SEAS.get(t) || { s: 0, n: 0 };
  const f = {};
  for (const k of KS) f["bias_k" + k] = (se(H).s / (se(H).n + k) - se(A).s / (se(A).n + k)) / 10;
  for (const N of NS) for (const k of NK) { const w = (t) => { const a = resArr(t).slice(-N); return a.length ? a.reduce((s, v) => s + v, 0) / (a.length + k) : 0; }; f[`form_n${N}_k${k}`] = (w(H) - w(A)) / 10; }
  for (const a of EWA) { const e = (t) => { const v = EWR.get(t + ":" + a); return v ? v.m * v.n / (v.n + 5) : 0; }; f["ew_a" + a] = (e(H) - e(A)) / 10; }
  f.homeB2B = rest(H) <= 1.1 ? 1 : 0; f.awayB2B = rest(A) <= 1.1 ? 1 : 0; f.avD = tf.avD / 10;
  // availability certainty: rotation players (EW min >= 20) listed Day-To-Day/Questionable/Doubtful pre-game, per team
  const unc = { [H]: 0, [A]: 0 }; for (const q of g.inj || []) { const m = PMIN.get(String(q.id)); if (q.s && q.s !== "Out" && m != null && m >= 20 && unc[String(q.t)] != null) unc[String(q.t)]++; }
  if (g.season === 2027 && g.stype === 2 && day >= START && tf.nH >= 1 && tf.nA >= 1)
    recs.push({ id: String(g.id), day, H, A, y: g.hs > g.as ? 1 : 0, L0, mNet: tf.mNet, eloD: tf.eloD, f, uncH: unc[H], uncA: unc[A] });
  // ---- updates after the game (walk-forward)
  const r = g.hs - g.as - mPred;
  for (const [t, v] of [[H, r], [A, -r]]) { const a = resArr(t); a.push(v); if (a.length > 60) a.shift(); const s = se(t); SEAS.set(t, { s: s.s + v, n: s.n + 1 });
    for (const al of EWA) { const o = EWR.get(t + ":" + al) || { m: 0, n: 0 }; o.m += (o.n ? al : 1) * (v - o.m); o.n++; EWR.set(t + ":" + al, o); } }
  LAST.set(H, dn(day)); LAST.set(A, dn(day));
  for (const p of g.players) if (p.min && !p.dnp) { const id = String(p.id), m = PMIN.get(id); PMIN.set(id, m == null ? p.min : m + 0.2 * (p.min - m)); }
});

// ---------- split current season by day 60/40
const days = [...new Set(recs.map((r) => r.day))].sort(), CUT = days[Math.floor(days.length * 0.6)];
const older = recs.filter((r) => r.day < CUT), newer = recs.filter((r) => r.day >= CUT);
const nDays = (xs) => new Set(xs.map((r) => r.day)).size;

// ---------- variants: logit p = a + c*L0 + sum beta*f ; priors a~N(0,.3) c~N(1,.3) beta~N(0,.5) (features in 10-pt units / indicators)
const fam = { bias: KS.map((k) => "bias_k" + k), form: NS.flatMap((N) => NK.map((k) => `form_n${N}_k${k}`)), ew: EWA.map((a) => "ew_a" + a) };
const V = [{ name: "base", feats: [] }, { name: "homeB2B", feats: ["homeB2B"] }, { name: "b2bBoth", feats: ["homeB2B", "awayB2B"] }, { name: "avD", feats: ["avD"] }];
for (const ff of [...fam.bias, ...fam.form, ...fam.ew]) { V.push({ name: ff, feats: [ff] }); V.push({ name: ff + "+homeB2B", feats: [ff, "homeB2B"] }); }
for (const b of fam.bias) for (const fo of [...fam.form, ...fam.ew]) V.push({ name: b + "+" + fo, feats: [b, fo] });
const design = (r, v) => [1, r.L0, ...v.feats.map((k) => r.f[k])];
const priors = (v) => ({ mu: [0, 1, ...v.feats.map(() => 0)], sd: [0.3, 0.3, ...v.feats.map(() => 0.5)] });
const fitV = (v, xs) => { const P = priors(v); return fitMAP(xs.map((r) => design(r, v)), xs.map((r) => r.y), P.mu, P.sd); };
const pOf = (fit, v, r) => sig(design(r, v).reduce((s, x, j) => s + x * fit.b[j], 0));
const ll = (p, y) => -(y ? Math.log(p) : Math.log(1 - p));
const odays = [...new Set(older.map((r) => r.day))].sort(), FOLDS = 5, foldOf = new Map(odays.map((d, i) => [d, Math.floor((i * FOLDS) / odays.length)]));
function cvPreds(v) { const out = []; for (let k = 0; k < FOLDS; k++) { const tr = older.filter((r) => foldOf.get(r.day) !== k), te = older.filter((r) => foldOf.get(r.day) === k); const fit = fitV(v, tr); for (const r of te) out.push({ r, p: pOf(fit, v, r) }); } return out; }
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(m - w), r3(m + w)]; };
const picks = (P) => P.map((o) => ({ ...o, side: o.p >= 0.5 ? 1 : 0, cp: Math.max(o.p, 1 - o.p), hit: (o.p >= 0.5 ? 1 : 0) === o.r.y ? 1 : 0 }));
const FILT = {
  none: () => true,
  agreeAll: (o) => { const s = o.side ? 1 : -1; return s * o.r.L0 > 0 && s * o.r.eloD > 0 && s * o.r.mNet > 0; },
  certain: (o) => (o.side ? o.r.uncH : o.r.uncA) === 0,
  agreeAll_certain: (o) => FILT.agreeAll(o) && FILT.certain(o),
};
const THR = [0.55, 0.6, 0.65, 0.7];
const summ = (P, dcount) => { const n = P.length, ys = P.reduce((s, o) => s + o.r.y, 0); const pk = picks(P);
  const o = { n, logloss: r3(P.reduce((s, x) => s + ll(x.p, x.r.y), 0) / n), brier: r3(P.reduce((s, x) => s + (x.p - x.r.y) ** 2, 0) / n), hitAll: r3(pk.reduce((s, x) => s + x.hit, 0) / n), thresholds: {} };
  for (const f of Object.keys(FILT)) for (const t of THR) { const q = pk.filter((x) => x.cp >= t && FILT[f](x)), h = q.reduce((s, x) => s + x.hit, 0);
    o.thresholds[f + "@" + t] = { n: q.length, hit: h, rate: q.length ? r3(h / q.length) : null, ci95: wilson(h, q.length), meanCalP: q.length ? r3(q.reduce((s, x) => s + x.cp, 0) / q.length) : null, perDay: r3(q.length / dcount) }; }
  return o; };

// ---- score every variant on OLDER CV only
const scored = V.map((v) => { const P = cvPreds(v); return { v, cv: summ(P, nDays(older)) }; }).sort((a, b) => a.cv.logloss - b.cv.logloss);
const baseCV = scored.find((s) => s.v.name === "base").cv;
// ---- best + runners-up (distinct families), refit on full older, confirm on newer
const top = []; for (const s of scored) { const key = s.v.feats.map((f) => f.split("_")[0]).join("+") || "base"; if (!top.some((t) => t.key === key)) top.push({ ...s, key }); if (top.length >= 4) break; }
const show = [...top]; if (!show.some((t) => t.v.name === "base")) show.push({ ...scored.find((s) => s.v.name === "base"), key: "base" });
for (const n of ["homeB2B", "avD"]) if (!show.some((t) => t.v.name === n)) show.push({ ...scored.find((s) => s.v.name === n), key: n });
// day-cluster bootstrap of newer logloss difference vs base
const newerDays = [...new Set(newer.map((r) => r.day))].sort();
function bootDiff(pv, pb) { const byDay = new Map(); newer.forEach((r, i) => { const a = byDay.get(r.day) || []; a.push(ll(pv[i], r.y) - ll(pb[i], r.y)); byDay.set(r.day, a); });
  const D = newerDays.map((d) => byDay.get(d)); const stats = []; rs = SEED;
  for (let b = 0; b < 2000; b++) { let s = 0, n = 0; for (let i = 0; i < D.length; i++) { const a = D[Math.floor(rnd() * D.length)]; for (const v of a) { s += v; n++; } } stats.push(s / n); }
  stats.sort((a, b) => a - b); const all = D.flat(); return { meanDiff: r3(all.reduce((s, v) => s + v, 0) / all.length), ci95: [r3(stats[49]), r3(stats[1949])], note: "newer logloss(variant) - logloss(base); negative = better" }; }
const baseFit = fitV(V[0], older), pBaseNewer = newer.map((r) => pOf(baseFit, V[0], r));
const confirm = show.map((s) => { const fit = fitV(s.v, older), pn = newer.map((r) => pOf(fit, s.v, r));
  return { name: s.v.name, olderCV: { logloss: s.cv.logloss, brier: s.cv.brier, "none@0.6": s.cv.thresholds["none@0.6"], "none@0.55": s.cv.thresholds["none@0.55"] },
    posterior: Object.fromEntries(["a", "c_L0", ...s.v.feats].map((k, j) => [k, { mean: r3(fit.b[j]), ci95: [r3(fit.b[j] - 1.96 * fit.sd[j]), r3(fit.b[j] + 1.96 * fit.sd[j])] }])),
    newer: summ(newer.map((r, i) => ({ r, p: pn[i] })), nDays(newer)), newerVsBase: bootDiff(pn, pBaseNewer) }; });

// ---- publish rule chosen on OLDER CV only: for the best variant, filter x threshold maximizing Wilson lower bound with >= 1 pick/day
const best = top[0];
const ruleCands = Object.entries(best.cv.thresholds).filter(([, o]) => o.perDay >= 1).map(([k, o]) => ({ k, lb: wilson(o.hit, o.n)[0], o })).sort((a, b) => b.lb - a.lb);
const rule = ruleCands[0], bestConf = confirm.find((c) => c.name === best.v.name);
const ruleBase = Object.entries(baseCV.thresholds).filter(([, o]) => o.perDay >= 1).map(([k, o]) => ({ k, lb: wilson(o.hit, o.n)[0], o })).sort((a, b) => b.lb - a.lb)[0];

// ---- in-season team bias posterior (end of older), partial pooling: per-team residual mean shrunk by k chosen in CV family

// ---------- Part L: graded log ML picks, t70 setting (pEns from t70 fit on all history before log CUT)
const gdays = LOG.games.map((g) => g.date.slice(0, 10)).sort(), LCUT = gdays[Math.floor(gdays.length * 0.6)];
const histL = []; replay(games, (g, ctx) => { const day = g.date.slice(0, 10); if (day >= LCUT || ![2, 3].includes(g.stype)) return;
  const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id))); const tf = ctx.team(String(g.home), String(g.away), day, g.season, (id) => !play.has(id)); if (tf.nH < 3 || tf.nA < 3) return;
  histL.push({ x: [1, tf.mNet, tf.eloD, tf.avD], y: g.hs > g.as ? 1 : 0, m: g.hs - g.as }); });
const modelL = { mlB: fitLogit(histL.map((h) => h.x), histL.map((h) => h.y), 0), marB: fitOLS(histL.map((h) => h.x), histL.map((h) => h.m)) };
const ML = []; replay(games, (g, ctx) => { const lg = LGM.get(String(g.id)); if (!lg) return; const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  for (const c of candidatesFor(lg, ctx, (id) => !play.has(id), modelL, g.season)) if (c.mk === "ml" && c.y != null) ML.push(c); });
const recById = new Map(recs.map((r) => [r.id, r]));
const fitPreL = recs.filter((r) => r.day < LCUT);
function partL(v) { const fit = v ? fitV(v, fitPreL) : null; const rows = ML.map((c) => { const r = recById.get(c.game); const home = c.pick === c.home;
    let pv = c.pEns; if (v && r) { const ph = pOf(fit, v, r); pv = home ? ph : 1 - ph; } return { c, raw: (c.prodP + pv) / 2, half: c.day < LCUT ? "older" : "newer" }; });
  const o = rows.filter((x) => x.half === "older"), cal = fitLogit(o.map((x) => [1, logit(x.raw)]), o.map((x) => x.c.y), 2, [0, 1]);
  const out = { calib: cal.map(r3) }; for (const h of ["older", "newer"]) for (const t of [0.5, 0.55, 0.6, 0.65]) { const q = rows.filter((x) => x.half === h).map((x) => ({ ...x, cp: sig(cal[0] + cal[1] * logit(x.raw)) })).filter((x) => x.cp >= t), hh = q.reduce((s, x) => s + x.c.y, 0);
    out[h + "@" + t] = { n: q.length, hit: hh, rate: q.length ? r3(hh / q.length) : null, ci95: wilson(hh, q.length), meanCalP: q.length ? r3(q.reduce((s, x) => s + x.cp, 0) / q.length) : null }; }
  return out; }
const partLres = { logCut: LCUT, mlPicks: ML.length, t70_pEns: partL(null) };
for (const s of show) partLres[s.v.name] = partL(s.v);

const out = {
  made: new Date().toISOString(), seed: SEED, cutDay: CUT, logUpdated: LOG.updated,
  inputs: { priorSeasonRows: histPrior.length, currentSeasonGames: recs.length, older: older.length, newer: newer.length, olderDays: nDays(older), newerDays: nDays(newer), variantsEnumerated: V.length },
  priorSeasonModel: { mlB: mlB.map(r3), marB: marB.map(r3) },
  baseOlderCV: baseCV,
  rankingOlderCV_top15: scored.slice(0, 15).map((s) => ({ name: s.v.name, logloss: s.cv.logloss, brier: s.cv.brier, "none@0.6": s.cv.thresholds["none@0.6"] })),
  rankingOlderCV_selected: Object.fromEntries(["base", "homeB2B", "b2bBoth", "avD", "bias_k20", "form_n15_k0", "form_n30_k5", "ew_a0.1"].map((n) => { const s = scored.find((x) => x.v.name === n); return [n, { rank: scored.indexOf(s) + 1, logloss: s.cv.logloss }]; })),
  confirmNewer: confirm,
  publishRule: { chosenOnOlderCV: { variant: best.v.name, rule: rule.k, olderCV: rule.o }, newer: bestConf.newer.thresholds[rule.k], baseRuleOlderCV: { rule: ruleBase.k, olderCV: ruleBase.o }, baseRuleNewer: summ(newer.map((r, i) => ({ r, p: pBaseNewer[i] })), nDays(newer)).thresholds[ruleBase.k] },
  partL_loggedPicks: partLres,
};
fs.writeFileSync(path.join(ROOT, "data", "bs2-nba-01-ml.json"), JSON.stringify(out, null, 1));
const s = JSON.stringify; console.log("cut", CUT, s(out.inputs));
console.log("top", s(out.rankingOlderCV_top15.slice(0, 6).map((x) => [x.name, x.logloss])));
for (const c of confirm) console.log(c.name, "cv", c.olderCV.logloss, "newer ll", c.newer.logloss, s(c.newerVsBase), "@.6", s(c.newer.thresholds["none@0.6"]), "post", s(c.posterior));
console.log("rule", s(out.publishRule)); console.log("partL", s(partLres));
