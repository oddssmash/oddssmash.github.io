// DRAFT FORMULA research: does any draft model add accuracy ON TOP OF the live team/player strength model?
// Read-only over data/dota2/*.json. Writes data/dota2/draft-formula.json only. No network.
// Run: node scripts/dota2/draft-formula.mjs            (full grid, a few minutes)
//      node scripts/dota2/draft-formula.mjs --quick    (small grid, for a smoke test)
//
// Design (all walk-forward):
//  1. Strength baseline: re-implementation of the live model replay (same as rc-d4-replay.mjs, frozen params
//     K=0.1 H=730 w=1 r0=0 kb=2, side term) with NO draft term. g.base = pre-draft strength logit (radiant).
//  2. Draft models are regularised (L2 = Gaussian prior) logistic / Gaussian models fitted with the strength logit as
//     an input (so hero effects are learned ON TOP of strength, not confounded by who picks them). Refit every 14 days
//     (and at patch dates) on all older non-excluded pro games, time-decayed, newest 500 days. Blocks:
//       hero main effect + hero x patch-major deviation (patch reset), low-rank synergy/counter hero embeddings (FM),
//       player x hero comfort random effect, engineered comfort features, role-aware lane embeddings (gold model).
//     Auxiliary target: gold lead at 15 min (ga[0]), a Gaussian model with the same blocks.
//  3. Stage-2 blend: logistic y ~ base + draft parts (+ order/shape extras), weights fitted ONLY on the tune window
//     2026-03-24..2026-08-13. Selection by tune log loss (AIC-penalised). Then judged on 2026-08-14..11-29 (A) and
//     2026-09-14..11-29 (B), both teams warm (8+ games), against the strength-only model recalibrated the same way.
//  4. Meta + Draft-lab outputs, with split-half stability, each finding tagged predictive or descriptive.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const t00 = Date.now();
const QUICK = process.argv.includes("--quick");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(path.join(D, f), "utf8")); } catch { return fb; } };
const lg = (x) => 1 / (1 + Math.exp(-x)), DAY = 86400;
const r2 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100), r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const T = (s) => Date.parse(s) / 1000, iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
let seed = 12345; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

const G = rj("matches.json").matches.slice().sort((a, b) => a.t - b.t);
const LEAGUES = rj("leagues.json", {}), TEAMS = rj("teams.json", {}), HEROES = rj("heroes.json").heroes, PATCHES = rj("patches.json", { patches: [] }).patches;
const lname = (id) => LEAGUES[id]?.name || `league ${id}`, tname = (id) => TEAMS[id]?.name || `Team ${id}`, hname = (h) => HEROES[h]?.name || `hero ${h}`;
// exclusion rule = the profiles rule (Draft lab): streamer / party-to-play leagues and CJK-named amateur cups
const exRule = (id) => { const n = lname(id); return /streamer|party to play|ticu/i.test(n) || /[㐀-鿿]/.test(n); };
// patch majors (7.38 / 7.39 dates are approximate: not in patches.json, which starts at 7.39d)
const MAJOR = [["7.37", 0], ["7.38", T("2025-02-19T00:00:00Z")], ["7.39", T("2025-05-22T00:00:00Z")], ["7.40", T("2025-12-15T08:00:00Z")], ["7.41", T("2026-03-24T07:00:00Z")], ["7.42", T("2026-11-18T08:00:00Z")]];
const NP = MAJOR.length, majorOf = (t) => { let i = 0; for (let j = 0; j < NP; j++) if (t >= MAJOR[j][1]) i = j; return i; };
const TUNE0 = MAJOR[4][1], EVAL0 = T("2026-08-14T00:00:00Z"), EVALB = T("2026-09-14T00:00:00Z"), END = T("2026-11-30T00:00:00Z"), P742 = MAJOR[5][1];
const WARM = 8, NH = 160;

// ---------------------------------------------------------------- parse
for (const g of G) {
  g.pick = [[], []]; g.ban = [[], []]; g.order = [];
  for (const x of g.dr ? g.dr.split(",") : []) { const p = x[0] === "p", s = +x[1], h = +x.slice(3); (p ? g.pick : g.ban)[s].push(h); g.order.push({ p, s, h }); }
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot, , , , gpm] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero, gpm }); }
  if (g.pick[0].length !== 5) g.pick = [g.lines[0].map((l) => l.hero), g.lines[1].map((l) => l.hero)];
  g.acc = [g.lines[0].map((l) => l.acc), g.lines[1].map((l) => l.acc)];
  g.ex = exRule(g.lg);
  g.ok = [0, 1].every((s) => g.pick[s].length === 5 && g.lines[s].length === 5 && g.lines[s].every((l) => g.pick[s].includes(l.hero) && l.hero < NH));
  g.maj = majorOf(g.t); g.g15 = g.ga?.[0] ?? null;
  const picks = g.order.filter((o) => o.p); g.last = picks.length === 10 ? picks[9] : null;
  const fi = g.order.findIndex((o) => o.p); g.ban1 = [[], []]; if (fi > 0) g.order.slice(0, fi).forEach((o) => g.ban1[o.s].push(o.h));
}

// ---------------------------------------------------------------- 1. strength baseline (live model replay, no draft)
const BO = { 0: 1, 1: 3, 2: 5, 3: 2 }, SER = new Map();
for (const g of G) { const k = g.sid ? `s${g.sid}` : `g${g.id}`; if (!SER.has(k)) SER.set(k, { key: k, games: [], bo: BO[g.st] ?? 1 }); SER.get(k).games.push(g); g.skey = k; }
const series = [...SER.values()].map((s) => { s.games.sort((a, b) => a.t - b.t); s.t = s.games[0].t; return s; }).sort((a, b) => a.t - b.t);
{ let side = { n: 40, w: 20.8 }; for (const g of G) { g.sideL = Math.log(side.w / (side.n - side.w)); side.n++; side.w += g.rw; } }
const BASEP = { K: 0.1, H: 730, w: 1, r0: 0, kb: 2 };
const TR = new Map(), PRt = new Map();
{
  const P = BASEP;
  const decay = (x, t) => { const f = Math.exp(-(t - x.last) / (P.H * DAY)); x.r = P.r0 + (x.r - P.r0) * f; x.last = t; };
  const team = (id, t) => { let x = TR.get(id); if (!x) TR.set(id, (x = { r: P.r0, n: 0, last: t, lineup: null })); decay(x, t); return x; };
  const player = (acc, t) => { let x = PRt.get(acc); if (!x) PRt.set(acc, (x = { r: P.r0, n: 0, last: t })); decay(x, t); return x; };
  const strength = (Tm, accs, t) => (accs && accs.length === 5 ? accs.reduce((a, acc) => a + player(acc, t).r, 0) / 5 : Tm.r);
  for (const s of series) for (const g of s.games) {
    const R = team(g.r, g.t), Dd = team(g.d, g.t), [aR, aD] = g.acc;
    const sR = strength(R, aR.length === 5 ? aR : R.lineup, g.t), sD = strength(Dd, aD.length === 5 ? aD : Dd.lineup, g.t);
    g.base = sR - sD + g.sideL; g.nR = R.n; g.nD = Dd.n; g.sR = sR; g.sD = sD;
    const p = lg(g.base), err = g.rw - p, K = P.K, KB = P.kb;
    R.r += K * (1 + KB / (1 + R.n / 10)) * err; Dd.r -= K * (1 + KB / (1 + Dd.n / 10)) * err; R.n++; Dd.n++;
    const fr = (accs, sg) => { for (const acc of accs) { const x = player(acc, g.t); x.r += sg * K * (1 + KB / (1 + x.n / 10)) * err; x.n++; } };
    fr(aR, 1); fr(aD, -1);
    if (aR.length === 5) R.lineup = aR; if (aD.length === 5) Dd.lineup = aD;
  }
}

// ---------------------------------------------------------------- walk-forward engineered features (history only)
const PHI = new Map(); let nPH = 0; const phIdx = (acc, h) => { const k = acc * 256 + h; let i = PHI.get(k); if (i == null) PHI.set(k, (i = nPH++)); return i; };
{
  const TAUc = 180 * DAY, PH = new Map(), TH = new Map(), POS = new Map(), STY = new Map();
  const dec = (x, t, tau) => { const f = Math.exp(-(t - x.t) / tau); x.n *= f; if (x.r != null) x.r *= f; if (x.g != null) { x.g *= f; x.du *= f; x.ng *= f; } x.t = t; return x; };
  const pmap = (acc) => { let m = PH.get(acc); if (!m) PH.set(acc, (m = new Map())); return m; };
  const tmap = (id) => { let m = TH.get(id); if (!m) TH.set(id, (m = new Map())); return m; };
  const top3 = (acc, t) => { const m = PH.get(acc); if (!m) return []; return [...m.entries()].map(([h, x]) => [h, x.n * Math.exp(-(t - x.t) / TAUc)]).filter((e) => e[1] >= 3).sort((a, b) => b[1] - a[1]).slice(0, 3).map((e) => e[0]); };
  for (const g of G) {
    if (!g.ok) continue;
    const F = [0, 1].map((s) => {
      const L = g.lines[s], team = s ? g.d : g.r; let fam = 0, res = 0, off = 0, pool = 0, got = 0, thf = 0, act = 0;
      for (const l of L) {
        const m = PH.get(l.acc), x = m?.get(l.hero), n = x ? x.n * Math.exp(-(g.t - x.t) / TAUc) : 0, r = x ? x.r * Math.exp(-(g.t - x.t) / TAUc) : 0;
        fam += Math.log1p(n); res += r / (n + 5); off += n < 1 ? 1 : 0;
        if (m) { let c = 0, tot = 0; for (const y of m.values()) { const ny = y.n * Math.exp(-(g.t - y.t) / TAUc); tot += ny; if (ny >= 2) c++; } pool += c / 5; act += Math.log1p(tot) / 5; }
        if (top3(l.acc, g.t).includes(l.hero)) got++;
        const th = TH.get(team)?.get(l.hero); thf += th ? Math.log1p(th.n * Math.exp(-(g.t - th.t) / TAUc)) : 0;
      }
      const st = STY.get(team), sf = st ? Math.exp(-(g.t - st.t) / (120 * DAY)) : 0;
      const style = st ? (st.g * sf) / (st.ng * sf + 5) : 0, durS = st ? (st.du * sf) / (st.n * sf + 5) : 0;
      const pos = L.map((l) => { const h = POS.get(l.acc); if (!h || h.length < 5) return null; const c = [0, 0, 0, 0, 0, 0]; for (const p of h) c[p]++; let b = 1; for (let p = 2; p <= 5; p++) if (c[p] > c[b]) b = p; return b; });
      return { fam, res, off, pool, got, thf, act, style, durS, pos, comfort: new Set(L.flatMap((l) => top3(l.acc, g.t))) };
    });
    const deny = [0, 1].map((s) => g.ban[s].filter((h) => F[1 - s].comfort.has(h)).length), deny1 = [0, 1].map((s) => g.ban1[s].filter((h) => F[1 - s].comfort.has(h)).length);
    g.F = F; g.cf = { famD: F[0].fam - F[1].fam, resD: F[0].res - F[1].res, offD: F[0].off - F[1].off, poolD: F[0].pool - F[1].pool, gotD: F[0].got - F[1].got, thfD: F[0].thf - F[1].thf, actD: F[0].act - F[1].act, denyD: deny[0] - deny[1], deny1D: deny1[0] - deny1[1] };
    // lanes: modal GPM-rank positions; need unique pos1/2/3 on both sides
    const at = (s, p) => { const i = F[s].pos.reduce((a, v, j) => (v === p ? [...a, j] : a), []); return i.length === 1 ? g.lines[s][i[0]].hero : null; };
    const L1 = [[at(0, 1), at(1, 3)], [at(0, 3), at(1, 1)], [at(0, 2), at(1, 2)]]; g.lanes = L1.every((x) => x[0] != null && x[1] != null) ? L1 : null;
    g.ph = [0, 1].map((s) => g.lines[s].map((l) => phIdx(l.acc, l.hero)));
    g.h = [g.lines[0].map((l) => l.hero), g.lines[1].map((l) => l.hero)];
    if (g.ex) continue;
    // learn
    const pb = lg(g.base);
    for (const s of [0, 1]) {
      const ys = s ? 1 - g.rw : g.rw, ps = s ? 1 - pb : pb, team = s ? g.d : g.r;
      const rk = g.lines[s].slice().sort((a, b) => b.gpm - a.gpm);
      for (const l of g.lines[s]) {
        const m = pmap(l.acc); let x = m.get(l.hero); if (!x) m.set(l.hero, (x = { n: 0, r: 0, t: g.t })); dec(x, g.t, TAUc); x.n++; x.r += ys - ps;
        const tm = tmap(team); let y = tm.get(l.hero); if (!y) tm.set(l.hero, (y = { n: 0, t: g.t })); dec(y, g.t, TAUc); y.n++;
        let h = POS.get(l.acc); if (!h) POS.set(l.acc, (h = [])); h.push(rk.indexOf(l) + 1); if (h.length > 20) h.shift();
      }
      let st = STY.get(team); if (!st) STY.set(team, (st = { n: 0, g: 0, du: 0, ng: 0, t: g.t })); dec(st, g.t, 120 * DAY);
      st.n++; st.du += (g.dur || 0) / 60 - 40; if (g.g15 != null) { st.g += (s ? -g.g15 : g.g15) / 1000; st.ng++; }
    }
  }
}
const CFN = ["famD", "resD", "offD", "poolD", "thfD"]; // in-model comfort features (draft-time known)

// ---------------------------------------------------------------- 2. regularised draft model (logistic or Gaussian)
function layout(S) {
  const k = S.k || 0, kl = S.lane || 0, o = {}; let i = 0;
  o.c0 = i++; o.a = i++; o.cf = i; i += S.cf ? CFN.length : 0; o.b = i; i += NH; o.g = i; i += S.gam ? NP * NH : 0;
  o.U = i; i += k * NH; o.V = i; i += k * NH; o.W = i; i += k * NH; o.P = i; i += kl * NH; o.Q = i; i += kl * NH; o.d = i; i += S.ph ? nPH : 0; o.len = i;
  const lam = new Float64Array(i).fill(0); lam[o.c0] = 1e-3; lam[o.a] = 1e-3;
  for (let j = 0; j < (S.cf ? CFN.length : 0); j++) lam[o.cf + j] = 1;
  lam.fill(S.lb, o.b, o.b + NH); if (S.gam) lam.fill(S.lg, o.g, o.g + NP * NH); if (k) lam.fill(S.lf, o.U, o.W + k * NH); if (kl) lam.fill(S.ll, o.P, o.Q + kl * NH); if (S.ph) lam.fill(S.lp, o.d, o.d + nPH);
  return { o, k, kl, lam };
}
const sv = new Float64Array(64);
function score(S, Lo, th, g, gr, m) {
  const { o, k, kl } = Lo; let z = th[o.c0] + th[o.a] * g.base;
  if (gr) { gr[o.c0] += m; gr[o.a] += m * g.base; }
  if (S.cf) for (let j = 0; j < CFN.length; j++) { const x = g.cf[CFN[j]]; z += th[o.cf + j] * x; if (gr) gr[o.cf + j] += m * x; }
  for (let s = 0; s < 2; s++) { const sg = s ? -1 : 1, H = g.h[s];
    for (let i = 0; i < 5; i++) { const h = H[i]; z += sg * th[o.b + h]; if (gr) gr[o.b + h] += m * sg; if (S.gam) { const j = o.g + g.maj * NH + h; z += sg * th[j]; if (gr) gr[j] += m * sg; } }
    if (S.ph) for (let i = 0; i < 5; i++) { const j = o.d + g.ph[s][i]; z += sg * th[j]; if (gr) gr[j] += m * sg; } }
  if (k) {
    // sums: sv[0..k) U_R, [k..2k) U_D, [2k..3k) V_R, [3k..4k) W_R, [4k..5k) V_D, [5k..6k) W_D
    sv.fill(0, 0, 6 * k); let sqR = 0, sqD = 0;
    for (let s = 0; s < 2; s++) for (let i = 0; i < 5; i++) { const h = g.h[s][i];
      for (let f = 0; f < k; f++) { const u = th[o.U + h * k + f]; sv[s * k + f] += u; if (s) sqD += u * u; else sqR += u * u; sv[(2 + 2 * s) * k + f] += th[o.V + h * k + f]; sv[(3 + 2 * s) * k + f] += th[o.W + h * k + f]; } }
    let synR = -sqR, synD = -sqD, cnt = 0;
    for (let f = 0; f < k; f++) { synR += sv[f] * sv[f]; synD += sv[k + f] * sv[k + f]; cnt += sv[2 * k + f] * sv[5 * k + f] - sv[4 * k + f] * sv[3 * k + f]; }
    z += 0.5 * (synR - synD) + cnt;
    if (gr) for (let s = 0; s < 2; s++) { const sg = s ? -1 : 1; for (let i = 0; i < 5; i++) { const h = g.h[s][i];
      for (let f = 0; f < k; f++) { gr[o.U + h * k + f] += m * sg * (sv[s * k + f] - th[o.U + h * k + f]);
        if (!s) { gr[o.V + h * k + f] += m * sv[5 * k + f]; gr[o.W + h * k + f] -= m * sv[4 * k + f]; } else { gr[o.W + h * k + f] += m * sv[2 * k + f]; gr[o.V + h * k + f] -= m * sv[3 * k + f]; } } } }
  }
  if (kl && g.lanes) for (const [a, b] of g.lanes) for (let f = 0; f < kl; f++) {
    const pa = th[o.P + a * kl + f], qb = th[o.Q + b * kl + f], pb = th[o.P + b * kl + f], qa = th[o.Q + a * kl + f]; z += pa * qb - pb * qa;
    if (gr) { gr[o.P + a * kl + f] += m * qb; gr[o.Q + b * kl + f] += m * pa; gr[o.P + b * kl + f] -= m * qa; gr[o.Q + a * kl + f] -= m * pb; } }
  return z;
}
let SIG2 = 25;
function fit(S, games, wts, th0, epochs) {
  const Lo = S._Lo || (S._Lo = layout(S)), { o, lam } = Lo, n = Lo.o.len;
  const th = th0 ? Float64Array.from(th0) : new Float64Array(n);
  if (!th0) { th[o.a] = 1; for (let i = o.U; i < o.d; i++) th[i] = 0.03 * gauss(); }
  const gr = new Float64Array(n), mA = new Float64Array(n), vA = new Float64Array(n), lr0 = th0 ? 0.01 : 0.03;
  const ys = games.map((g) => (S.gold ? g.g15 / 1000 : g.rw));
  for (let ep = 1; ep <= epochs; ep++) {
    gr.fill(0);
    for (let i = 0; i < games.length; i++) { const g = games[i], z = score(S, Lo, th, g, null, 0); const d = S.gold ? (z - ys[i]) / SIG2 : lg(z) - ys[i]; score(S, Lo, th, g, gr, wts[i] * d); }
    if (S.gold) gr[o.a] += 0; // a is free (strength -> gold)
    const lr = lr0 * Math.pow(0.1, ep / epochs);
    for (let i = 0; i < n; i++) { const gi = gr[i] + 2 * lam[i] * th[i]; if (gi === 0 && th[i] === 0) continue; mA[i] = 0.9 * mA[i] + 0.1 * gi; vA[i] = 0.999 * vA[i] + 0.001 * gi * gi;
      th[i] -= (lr * (mA[i] / (1 - Math.pow(0.9, ep)))) / (Math.sqrt(vA[i] / (1 - Math.pow(0.999, ep))) + 1e-8); }
  }
  return th;
}
// draft-only part of a fitted model on one game (z minus intercept minus strength term)
const draftPart = (S, th, g) => score(S, S._Lo, th, g, null, 0) - th[S._Lo.o.c0] - th[S._Lo.o.a] * g.base;
const lastPickCounter = (S, th, g) => { // counter contribution of the last-picked hero vs the five enemies, radiant-signed
  const { o, k } = S._Lo; if (!k || !g.last) return 0; const s = g.last.s, h = g.last.h, E = g.h[1 - s]; let v = 0;
  for (let f = 0; f < k; f++) { let sV = 0, sW = 0; for (const e of E) { sV += th[o.V + e * k + f]; sW += th[o.W + e * k + f]; } v += th[o.V + h * k + f] * sW - sV * th[o.W + h * k + f]; }
  return s ? -v : v; };
const heroSum = (S, th, g, s) => { const { o } = S._Lo; let v = 0; for (const h of g.h[s]) v += th[o.b + h] + (S.gam ? th[o.g + g.maj * NH + h] : 0); return v; };

// ---------------------------------------------------------------- walk-forward refits
const POOL = G.filter((g) => g.ok && !g.ex);
{ const y = POOL.filter((g) => g.g15 != null).map((g) => g.g15 / 1000); const m = y.reduce((a, b) => a + b, 0) / y.length; SIG2 = y.reduce((a, b) => a + (b - m) ** 2, 0) / y.length; }
const REFITS = []; for (let t = TUNE0; t < END; t += 14 * DAY) REFITS.push(t);
for (const p of PATCHES) { const t = T(p.date); if (t > TUNE0 && t < END && !REFITS.some((x) => Math.abs(x - t) < 2 * DAY)) REFITS.push(t); }
REFITS.sort((a, b) => a - b);
const PRED = POOL.filter((g) => g.t >= TUNE0 && g.t < END);
const WIN = 500 * DAY;
function walk(S, tau, extra) {
  const out = new Map(); let th = null;
  for (let r = 0; r < REFITS.length; r++) {
    const t0 = REFITS[r], t1 = REFITS[r + 1] ?? END;
    const tr = POOL.filter((g) => g.t < t0 && g.t >= t0 - WIN && (!S.gold || g.g15 != null)), w = tr.map((g) => Math.exp(-(t0 - g.t) / tau));
    th = fit(S, tr, w, th, th ? (QUICK ? 25 : 60) : (QUICK ? 80 : 200));
    for (const g of PRED) if (g.t >= t0 && g.t < t1) out.set(g.id, { d: draftPart(S, th, g), ...(extra ? extra(S, th, g) : {}) });
  }
  return { out, th };
}
const CONFIGS = QUICK ? [
  { name: "W1_hero_patch", S: { lb: 30, gam: 1, lg: 60 }, tau: 180 },
  { name: "G1_gold_hero_patch", S: { gold: 1, lb: 30, gam: 1, lg: 60 }, tau: 180 },
] : [
  { name: "W0_hero", S: { lb: 30 }, tau: 180 },
  { name: "W1_hero_patch", S: { lb: 30, gam: 1, lg: 60 }, tau: 180 },
  { name: "W1_hero_patch_lb10", S: { lb: 10, gam: 1, lg: 30 }, tau: 180 },
  { name: "W1_hero_patch_lb100", S: { lb: 100, gam: 1, lg: 200 }, tau: 180 },
  { name: "W1_hero_patch_tau365", S: { lb: 30, gam: 1, lg: 60 }, tau: 365 },
  { name: "W1_hero_patch_tau90", S: { lb: 30, gam: 1, lg: 60 }, tau: 90 },
  { name: "W2_fm3", S: { lb: 30, gam: 1, lg: 60, k: 3, lf: 30 }, tau: 180 },
  { name: "W2_fm3_lf100", S: { lb: 30, gam: 1, lg: 60, k: 3, lf: 100 }, tau: 180 },
  { name: "W3_comfortFeats", S: { lb: 30, gam: 1, lg: 60, cf: 1 }, tau: 180 },
  { name: "W4_playerHero", S: { lb: 30, gam: 1, lg: 60, ph: 1, lp: 30 }, tau: 180 },
  { name: "G1_gold_hero_patch", S: { gold: 1, lb: 30, gam: 1, lg: 60 }, tau: 180 },
  { name: "G1_gold_hero_patch_lb10", S: { gold: 1, lb: 10, gam: 1, lg: 30 }, tau: 180 },
  { name: "G1_gold_tau365", S: { gold: 1, lb: 30, gam: 1, lg: 60 }, tau: 365 },
  { name: "G2_gold_fm3_lane2", S: { gold: 1, lb: 30, gam: 1, lg: 60, k: 3, lf: 30, lane: 2, ll: 30 }, tau: 180 },
  { name: "G3_gold_comfort_ph", S: { gold: 1, lb: 30, gam: 1, lg: 60, cf: 1, ph: 1, lp: 30 }, tau: 180 },
];
const RES = {};
for (const C of CONFIGS) {
  const t0 = Date.now();
  const ex = (S, th, g) => ({ lpc: lastPickCounter(S, th, g), sR: heroSum(S, th, g, 0), sD: heroSum(S, th, g, 1) });
  RES[C.name] = walk(C.S, C.tau * DAY, ex);
  console.log(`walk ${C.name} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

// ---------------------------------------------------------------- 3. stage-2 blend, selection on tune window only
const ROWS = PRED.filter((g) => g.nR >= WARM && g.nD >= WARM);
const tuneRows = ROWS.filter((g) => g.t < EVAL0), evalA = ROWS.filter((g) => g.t >= EVAL0), evalB = ROWS.filter((g) => g.t >= EVALB);
function logreg(X, y, l2 = 1e-4, it = 30) { // Newton
  const n = X.length, p = X[0].length, b = new Array(p).fill(0);
  for (let k = 0; k < it; k++) { const g = new Array(p).fill(0), H = Array.from({ length: p }, () => new Array(p).fill(0));
    for (let i = 0; i < n; i++) { let z = 0; for (let j = 0; j < p; j++) z += b[j] * X[i][j]; const q = lg(z), w = q * (1 - q);
      for (let j = 0; j < p; j++) { g[j] += (q - y[i]) * X[i][j]; for (let l = 0; l < p; l++) H[j][l] += w * X[i][j] * X[i][l]; } }
    for (let j = 0; j < p; j++) { g[j] += 2 * l2 * b[j]; H[j][j] += 2 * l2; }
    const st = solve(H, g); let mx = 0; for (let j = 0; j < p; j++) { b[j] -= st[j]; mx = Math.max(mx, Math.abs(st[j])); } if (mx < 1e-9) break; }
  return b; }
function solve(A, bb) { const n = bb.length, M = A.map((r, i) => [...r, bb[i]]);
  for (let c = 0; c < n; c++) { let pv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[pv][c])) pv = r; [M[c], M[pv]] = [M[pv], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } }
  return M.map((r, i) => r[n] / r[i]); }
const metrics = (ps, ys) => { let b = 0, ll = 0, hit = 0; for (let i = 0; i < ps.length; i++) { const p = Math.min(0.999, Math.max(0.001, ps[i])); b += (p - ys[i]) ** 2; ll -= ys[i] ? Math.log(p) : Math.log(1 - p); hit += (p >= 0.5) === (ys[i] === 1) ? 1 : 0; } const n = ps.length; return { n, brier: r4(b / n), logloss: r4(ll / n), hit: r3(hit / n) }; };
// feature builders (each returns a number per game; all known once the draft is locked)
const FEAT = {
  base: (g) => g.base,
  one: () => 1,
};
for (const C of CONFIGS) { const O = RES[C.name].out; FEAT[`D:${C.name}`] = (g) => O.get(g.id)?.d ?? 0; FEAT[`LPC:${C.name}`] = (g) => O.get(g.id)?.lpc ?? 0; }
for (const k of ["gotD", "denyD", "deny1D", "famD", "offD", "poolD", "resD", "thfD", "actD"]) FEAT[k] = (g) => g.cf[k];
const goldName = QUICK ? "G1_gold_hero_patch" : "G1_gold_hero_patch", winName = "W1_hero_patch";
const goldS = (g, s) => RES[goldName].out.get(g.id)?.[s ? "sD" : "sR"] ?? 0, winS = (g, s) => RES[winName].out.get(g.id)?.[s ? "sD" : "sR"] ?? 0;
// shape: early = gold-model hero sum (k gold); late = win-model hero sum minus 0.25 logit per 1k gold-at-15 (conversion estimated below)
let KAPPA = 0.25;
FEAT.earlyXlate = (g) => { const e = goldS(g, 0) - goldS(g, 1), l = winS(g, 0) - winS(g, 1) - KAPPA * e; return e * l; };
FEAT.styleFit = (g) => g.F[0].style * goldS(g, 0) - g.F[1].style * goldS(g, 1); // early-style team drafting early heroes
FEAT.durFit = (g) => -(g.F[0].durS / 10) * (goldS(g, 0)) + (g.F[1].durS / 10) * goldS(g, 1); // long-game team drafting early heroes (mismatch)
FEAT.lateVsEarly = (g) => { const eR = goldS(g, 0), eD = goldS(g, 1), lR = winS(g, 0) - KAPPA * eR, lD = winS(g, 1) - KAPPA * eD; return (lR - eR * KAPPA) - (lD - eD * KAPPA); };
{ // kappa: logit per 1k gold lead at 15 given strength, older games only (pre-tune)
  const rows = POOL.filter((g) => g.t < TUNE0 && g.t >= TUNE0 - 365 * DAY && g.g15 != null && g.nR >= WARM && g.nD >= WARM);
  const b = logreg(rows.map((g) => [1, g.base, g.g15 / 1000]), rows.map((g) => g.rw)); KAPPA = b[2];
}
const Xof = (rows, fs) => rows.map((g) => fs.map((f) => FEAT[f](g)));
function evalSet(fs, tr = tuneRows) { const b = logreg(Xof(tr, ["one", ...fs]), tr.map((g) => g.rw)); const pr = (rows) => Xof(rows, ["one", ...fs]).map((x) => lg(x.reduce((s, v, j) => s + v * b[j], 0)));
  const tP = pr(tr), yy = tr.map((g) => g.rw), tm = metrics(tP, yy); let ll = 0; tP.forEach((p, i) => { ll -= yy[i] ? Math.log(p) : Math.log(1 - p); }); return { fs, b, tune: tm, aic: r4(ll + fs.length + 1), pr }; }
const S0 = evalSet(["base"]);
// stage A: pre-draft context known before the draft (player activity / hero-pool depth) - a strength fix, NOT draft
const greedy = (start, pool, rounds, log) => { let cur = start; for (let round = 0; round < rounds; round++) { let imp = null;
  for (const e of pool) { if (cur.fs.includes(e)) continue; const c = evalSet([...cur.fs, e]); log.push({ round, fs: c.fs.join("+"), tuneLL: c.tune.logloss, aic: c.aic, prevAic: cur.aic }); if (c.aic < (imp?.aic ?? cur.aic)) imp = c; }
  if (!imp) break; cur = imp; } return cur; };
const preTries = [], PRE = greedy(S0, ["poolD", "actD"], 2, preTries);
// stage B: draft models on top of PRE
const nPre = PRE.fs.length, cand = [];
for (const C of CONFIGS) cand.push(evalSet([...PRE.fs, `D:${C.name}`]));
const bestW = cand.filter((c) => c.fs[nPre].startsWith("D:W")).sort((a, b) => a.aic - b.aic)[0], bestG = cand.filter((c) => c.fs[nPre].startsWith("D:G")).sort((a, b) => a.aic - b.aic)[0];
cand.push(evalSet([...PRE.fs, bestW.fs[nPre], bestG.fs[nPre]]));
let best = [PRE, ...cand].sort((a, b) => a.aic - b.aic)[0];
// greedy draft-dependent extras on top of the tune-best (must lower tune AIC)
const EXTRAS = ["gotD", "denyD", "deny1D", "famD", "offD", "resD", "thfD", "earlyXlate", "styleFit", "durFit", "lateVsEarly", ...CONFIGS.filter((c) => c.S.k && !c.S.gold).map((c) => `LPC:${c.name}`)];
const extraTries = [];
const structural = best; best = greedy(best, EXTRAS, 4, extraTries);
const comfortOnly = evalSet([...PRE.fs, ...best.fs.filter((f) => EXTRAS.includes(f))]);

// paired differences + cluster bootstrap on eval sets
function compare(A, B, rows) { // B minus A (negative = B better)
  const y = rows.map((g) => g.rw), pa = A.pr(rows), pb = B.pr(rows), n = rows.length;
  const dB = pa.map((_, i) => (pb[i] - y[i]) ** 2 - (pa[i] - y[i]) ** 2), cl = (p, yy) => -(yy ? Math.log(Math.min(0.999, Math.max(0.001, p))) : Math.log(1 - Math.min(0.999, Math.max(0.001, p))));
  const dL = pa.map((_, i) => cl(pb[i], y[i]) - cl(pa[i], y[i]));
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length, se = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1) / a.length); };
  const byS = new Map(); rows.forEach((g, i) => { if (!byS.has(g.skey)) byS.set(g.skey, []); byS.get(g.skey).push(i); }); const keys = [...byS.values()];
  const save = seed; seed = 777; const bsB = [], bsL = [];
  for (let r = 0; r < 2000; r++) { let sb = 0, sl = 0, c = 0; for (let k = 0; k < keys.length; k++) { const ix = keys[Math.floor(rnd() * keys.length)]; for (const i of ix) { sb += dB[i]; sl += dL[i]; c++; } } bsB.push(sb / c); bsL.push(sl / c); }
  seed = save; bsB.sort((a, b) => a - b); bsL.sort((a, b) => a - b);
  return { n, series: keys.length, A: metrics(pa, y), B: metrics(pb, y), dBrier: r4(mean(dB)), dBrierSE: r4(se(dB)), dLogloss: r4(mean(dL)), dLoglossSE: r4(se(dL)), tBrier: r2(mean(dB) / se(dB)),
    bootBrier95: [r4(bsB[50]), r4(bsB[1949])], bootLL95: [r4(bsL[50]), r4(bsL[1949])], bootShareBetter: r3(bsL.filter((v) => v < 0).length / 2000) }; }
const rawBase = { fs: ["raw"], pr: (rows) => rows.map((g) => lg(g.base)) };
const evalOut = (B, ref = PRE) => ({ A_0814: { draftGain_vsPreDraft: compare(ref, B, evalA), vsStrengthRecal: compare(S0, B, evalA), vsRawBase: compare(rawBase, B, evalA) }, B_0914: { draftGain_vsPreDraft: compare(ref, B, evalB), vsStrengthRecal: compare(S0, B, evalB), vsRawBase: compare(rawBase, B, evalB) },
  p742_descriptiveOnly: compare(ref, B, evalA.filter((g) => g.t >= P742)) });
const W_ = (c) => Object.fromEntries(["intercept", ...c.fs].map((f, j) => [f, r4(c.b[j])]));
const chosen = { features: best.fs, weights: W_(best), tune: best.tune, aic: best.aic, preDraft: { features: PRE.fs, weights: W_(PRE), tune: PRE.tune, aic: PRE.aic, eval: { A: compare(S0, PRE, evalA), B: compare(S0, PRE, evalB) } }, strengthTune: S0.tune, strengthAic: S0.aic, eval: evalOut(best),
  decomposition: { structuralOnly: { features: structural.fs, eval: evalOut(structural) }, comfortExtrasOnly: { features: comfortOnly.fs, eval: evalOut(comfortOnly) } } };
const allCands = [PRE, ...cand].map((c) => ({ features: c.fs.join("+"), weights: c.b.map(r4), tune: c.tune, aic: c.aic, eval_A_notUsedForSelection: compare(PRE, c, evalA), eval_B_notUsedForSelection: compare(PRE, c, evalB) }));
// diagnostics: does each draft part track the actual 15-min gold lead and the strength residual (y - p_base)?
const corrA = (a, b) => { const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n; let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; } return c / Math.sqrt(va * vb); };
const diag = Object.fromEntries(CONFIGS.map((C) => [C.name, Object.fromEntries([["tune", tuneRows], ["evalA", evalA]].map(([k, R]) => { const d = R.map(FEAT[`D:${C.name}`]), Rg = R.filter((g) => g.g15 != null);
  const sd = Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length - (d.reduce((s, v) => s + v, 0) / d.length) ** 2);
  return [k, { sd: r3(sd), corrGold15: r3(corrA(Rg.map(FEAT[`D:${C.name}`]), Rg.map((g) => g.g15))), corrStrengthResid: r3(corrA(d, R.map((g) => g.rw - lg(g.base)))), corrBase: r3(corrA(d, R.map((g) => g.base))) }]; }))]));
// calibration of the chosen model on eval A
const calibOf = (MODEL, ROWS) => { const ps = MODEL.pr(ROWS), y = ROWS.map((g) => g.rw), bands = {};
  ps.forEach((p, i) => { const q = Math.max(p, 1 - p), k = q < 0.55 ? "50-55" : q < 0.6 ? "55-60" : q < 0.65 ? "60-65" : q < 0.7 ? "65-70" : q < 0.8 ? "70-80" : "80+"; (bands[k] ||= { n: 0, said: 0, won: 0 }); bands[k].n++; bands[k].said += q; bands[k].won += (p >= 0.5) === (y[i] === 1) ? 1 : 0; });
  const sl = logreg(ps.map((p) => [1, Math.log(p / (1 - p))]), y);
  const b0 = PRE.pr(ROWS), sl0 = logreg(b0.map((p) => [1, Math.log(p / (1 - p))]), y);
  return { model: { slope: r3(sl[1]), intercept: r3(sl[0]), bands: Object.fromEntries(Object.entries(bands).sort().map(([k, v]) => [k, { n: v.n, said: r3(v.said / v.n), favWon: r3(v.won / v.n) }])) }, preDraftRecal: { slope: r3(sl0[1]), intercept: r3(sl0[0]) } }; };
const calib = { evalA_greedyChosen: calibOf(best, evalA), evalA_recommended: calibOf(structural, evalA), evalB_recommended: calibOf(structural, evalB) };

// ---------------------------------------------------------------- 4. final fit at data end + formula spec + meta
const finalOf = (name) => { const C = CONFIGS.find((c) => c.name === name); const tr = POOL.filter((g) => g.t < END && g.t >= END - WIN && (!C.S.gold || g.g15 != null)); const w = tr.map((g) => Math.exp(-(END - g.t) / (C.tau * DAY)));
  return { C, th: fit(C.S, tr, w, RES[name].th, QUICK ? 40 : 120), tr, w }; };
const usedModels = [...new Set(best.fs.filter((f) => f.startsWith("D:") || f.startsWith("LPC:")).map((f) => f.split(":")[1]))];
const recName = structural.fs.find((f) => f.startsWith("D:W"))?.slice(2) || winName; // tune-selected structural win model
const metaWin = finalOf(recName), metaGold = finalOf(goldName);
// approximate posterior SD of hero current-patch effect (diagonal Hessian of the penalised objective)
function heroTable(F) { const { C, th, tr, w } = F, { o } = C.S._Lo, cur = NP - 1, Hd = new Float64Array(NH), Hg = new Float64Array(NH), nAll = new Float64Array(NH), nCur = new Float64Array(NH), nW = new Float64Array(NH);
  for (let i = 0; i < tr.length; i++) { const g = tr[i], z = score(C.S, C.S._Lo, th, g, null, 0), q = C.S.gold ? 1 / SIG2 : lg(z) * (1 - lg(z));
    for (const s of [0, 1]) for (const h of g.h[s]) { Hd[h] += w[i] * q; if (g.maj === cur) Hg[h] += w[i] * q; nAll[h] += w[i]; if (g.maj === cur) nCur[h]++; if (g.t >= EVAL0) nW[h]++; } }
  const rows = []; for (let h = 1; h < NH; h++) { if (!HEROES[h]) continue; const e = th[o.b + h] + (C.S.gam ? th[o.g + cur * NH + h] : 0);
    const vb = 1 / (Hd[h] + 2 * C.S.lb), vg = C.S.gam ? 1 / (Hg[h] + 2 * C.S.lg) : 0, sd = Math.sqrt(vb + vg); rows.push({ h, e, sd, n742: nCur[h], nSince0814: nW[h], nDecayed: nAll[h] }); }
  return rows; }
const HW = heroTable(metaWin), HG = heroTable(metaGold);
const hgOf = new Map(HG.map((r) => [r.h, r]));
// pick/ban/contest stats: since 2026-08-14 and in 7.42
const PB = new Map(); const pbf = (h) => { let x = PB.get(h); if (!x) PB.set(h, (x = { pick: 0, ban: 0, ban1: 0, win: 0, pick742: 0, ban742: 0, win742: 0 })); return x; };
const W4 = POOL.filter((g) => g.t >= EVAL0 && g.t < END), N4 = W4.length, N742 = W4.filter((g) => g.t >= P742).length;
for (const g of W4) for (const s of [0, 1]) { const won = s ? 1 - g.rw : g.rw, c = g.t >= P742;
  for (const h of g.h[s]) { const x = pbf(h); x.pick++; x.win += won; if (c) { x.pick742++; x.win742 += won; } }
  for (const h of g.ban[s]) { const x = pbf(h); x.ban++; if (c) x.ban742++; } for (const h of g.ban1[s]) pbf(h).ban1++; }
const wil = (w, n) => { if (!n) return [null, null]; const z = 1.96, p = w / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n)); return [r3((c - m) / d), r3((c + m) / d)]; };
const heroMeta = HW.map((r) => { const gg = hgOf.get(r.h), pb = PB.get(r.h) || pbf(r.h), late = r.e - KAPPA * gg.e;
  return { hero: hname(r.h), id: r.h, winEffectLogit: r3(r.e), ci95: [r3(r.e - 1.96 * r.sd), r3(r.e + 1.96 * r.sd)], pctPtsVs50: r2(100 * (lg(r.e) - 0.5)), gold15Effect: Math.round(gg.e * 1000), gold15Ci95: [Math.round((gg.e - 1.96 * gg.sd) * 1000), Math.round((gg.e + 1.96 * gg.sd) * 1000)],
    lateEffectLogit: r3(late), n742: r.n742, nSince0814: r.nSince0814, nDecayedTrain: Math.round(r.nDecayed),
    pickRate4m: r3(pb.pick / N4), banRate4m: r3(pb.ban / N4), firstPhaseBanRate4m: r3(pb.ban1 / N4), contestRate4m: r3((pb.pick + pb.ban) / N4), wr4m: pb.pick ? r3(pb.win / pb.pick) : null, wr4mWilson: wil(pb.win, pb.pick),
    contestRate742: N742 ? r3((pb.pick742 + pb.ban742) / N742) : null, wr742: pb.pick742 ? r3(pb.win742 / pb.pick742) : null }; });
const tierOf = (x) => { const lo = x.ci95[0], hi = x.ci95[1]; if (lo > 0) return "S (interval above 0)"; if (x.winEffectLogit >= 0.08) return "A"; if (x.winEffectLogit >= 0.02) return "B"; if (hi < 0) return "D (interval below 0)"; if (x.winEffectLogit <= -0.05) return "C-"; return "C"; };
for (const x of heroMeta) x.tier = tierOf(x);
heroMeta.sort((a, b) => b.winEffectLogit - a.winEffectLogit);
// split-half stability of hero effects (odd vs even match id), same config, fit at data end
function splitFit(name, part) { const C = CONFIGS.find((c) => c.name === name); const tr = POOL.filter((g) => g.t < END && g.t >= END - WIN && (!C.S.gold || g.g15 != null) && (part === 2 ? g.t < (END + EVAL0) / 2 + 0 && g.t >= 0 : g.id % 2 === part));
  const w = tr.map((g) => Math.exp(-(END - g.t) / (C.tau * DAY))); const th = fit(C.S, tr, w, null, QUICK ? 80 : 200); const { o } = C.S._Lo;
  return (h) => th[o.b + h] + (C.S.gam ? th[o.g + (NP - 1) * NH + h] : 0); }
const corr = (a, b) => { const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n; let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; } return c / Math.sqrt(va * vb); };
const stab = {};
for (const nm of [recName, goldName]) { const A = splitFit(nm, 0), B = splitFit(nm, 1), hs = HW.filter((r) => r.nDecayed >= 40).map((r) => r.h);
  const top = (f) => new Set([...hs].sort((x, y) => f(y) - f(x)).slice(0, 15)); const ta = top(A), tb = top(B);
  stab[nm] = { heroes: hs.length, oddEvenR: r3(corr(hs.map(A), hs.map(B))), top15Overlap: [...ta].filter((h) => tb.has(h)).length }; }
// raw win-rate split-half for comparison (since 2026-08-14, heroes with 20+ picks in each half)
{ const half = [new Map(), new Map()]; for (const g of W4) for (const s of [0, 1]) for (const h of g.h[s]) { const m = half[g.id % 2]; const x = m.get(h) || { n: 0, w: 0 }; x.n++; x.w += s ? 1 - g.rw : g.rw; m.set(h, x); }
  const hs = [...half[0].keys()].filter((h) => half[0].get(h).n >= 20 && half[1].get(h)?.n >= 20); stab.rawWinRate4m = { heroes: hs.length, oddEvenR: r3(corr(hs.map((h) => half[0].get(h).w / half[0].get(h).n), hs.map((h) => half[1].get(h).w / half[1].get(h).n))) }; }

// team draft identity (descriptive), top teams by current strength with 15+ games since 2026-08-14
const TG = new Map(); for (const g of W4) for (const s of [0, 1]) { const id = s ? g.d : g.r; if (!TG.has(id)) TG.set(id, []); TG.get(id).push({ g, s }); }
const curStr = (id) => { const x = TR.get(id); const lu = x?.lineup; if (!lu) return -9; return lu.reduce((a, acc) => a + (PRt.get(acc)?.r ?? 0), 0) / 5; };
const cnt = (arr) => { const m = new Map(); for (const x of arr) m.set(x, (m.get(x) || 0) + 1); return m; };
const topN = (m, n, tot) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([h, c]) => ({ hero: hname(h), n: c, perGame: r3(c / tot) }));
const jacc = (a, b) => { const A = new Set(a), B = new Set(b); return [...A].filter((x) => B.has(x)).length / new Set([...A, ...B]).size; };
const MID = (EVAL0 + END) / 2, stabT = { comfort: [], bannedVs: [] };
const teams = [...TG.entries()].filter(([, L]) => L.length >= 15).map(([id, L]) => ({ id, L, str: curStr(id) })).sort((a, b) => b.str - a.str).slice(0, 16).map(({ id, L, str }) => {
  const n = L.length, wins = L.filter(({ g, s }) => (s ? 1 - g.rw : g.rw)).length;
  const picks = cnt(L.flatMap(({ g, s }) => g.h[s])), bannedVs = cnt(L.flatMap(({ g, s }) => g.ban[1 - s])), ownBan1 = cnt(L.flatMap(({ g, s }) => g.ban1[s]));
  const comfort = [...picks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([h, c]) => { const w = L.filter(({ g, s }) => g.h[s].includes(h) && (s ? 1 - g.rw : g.rw)).length; return { hero: hname(h), g: c, w, wr: r3(w / c) }; });
  const losses = L.filter(({ g, s }) => !(s ? 1 - g.rw : g.rw)), g15 = ({ g, s }) => (g.g15 == null ? null : s ? -g.g15 : g.g15);
  const lk = losses.filter((x) => g15(x) != null), early = lk.filter((x) => g15(x) <= -2000).length, ahead = lk.filter((x) => g15(x) >= 2000).length;
  const h1 = L.filter(({ g }) => g.t < MID), h2 = L.filter(({ g }) => g.t >= MID);
  if (h1.length >= 8 && h2.length >= 8) { const tp = (LL, f) => [...cnt(LL.flatMap(f)).entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map((e) => e[0]);
    stabT.comfort.push(jacc(tp(h1, ({ g, s }) => g.h[s]), tp(h2, ({ g, s }) => g.h[s]))); stabT.bannedVs.push(jacc(tp(h1, ({ g, s }) => g.ban[1 - s]), tp(h2, ({ g, s }) => g.ban[1 - s]))); }
  return { team: tname(id), id, games: n, wins, strengthLogit: r3(str), comfortHeroes: comfort, bannedAgainstThem: topN(bannedVs, 5, n), theirFirstPhaseBans: topN(ownBan1, 3, n),
    howTheyLose: { losses: losses.length, withGold15: lk.length, behind2kAt15: early, levelAt15: lk.length - early - ahead, ahead2kAt15ButLost: ahead, avgLossMinutes: r2(losses.reduce((a, { g }) => a + (g.dur || 0), 0) / Math.max(1, losses.length) / 60) },
    tag: "b (descriptive only)" };
});
const mean = (a) => (a.length ? r3(a.reduce((s, v) => s + v, 0) / a.length) : null);
const teamStab = { teamsChecked: stabT.comfort.length, top5ComfortJaccardHalves: mean(stabT.comfort), top5BannedVsJaccardHalves: mean(stabT.bannedVs) };

// predictive verdict for tagging
const vA = chosen.eval.A_0814.draftGain_vsPreDraft, vB = chosen.eval.B_0914.draftGain_vsPreDraft;
const passes = (E) => E.A_0814.draftGain_vsPreDraft.bootLL95[1] < 0 && E.A_0814.draftGain_vsPreDraft.dLogloss < 0 && E.B_0914.draftGain_vsPreDraft.dLogloss < 0;
const proven = chosen.features.length > PRE.fs.length && passes(chosen.eval);
const provenStructural = structural.fs.length > PRE.fs.length && passes(chosen.decomposition.structuralOnly.eval);
const tagPred = (cond) => (cond ? "a (proven to predict on newer games: tune-selected structural model, both eval windows; not in 7.42 alone, n=105)" : "b (descriptive only)");
const winInChosen = structural.fs.some((f) => f.startsWith("D:W")), goldInChosen = structural.fs.some((f) => f.startsWith("D:G"));

const meta = {
  asOf: iso(END - 1), currentPatch: "7.42 (+7.42a)", games7_42: N742, gamesSince0814: N4,
  heroTiers: { tag: tagPred(provenStructural && winInChosen), model: recName, note: "winEffectLogit = hero main + 7.42 deviation from the time-decayed regularised model fitted on top of team/player strength; 7.42 has few games so it leans on 7.41 (shrunk). ci95 = approx posterior interval. Tiers: S = interval above 0, A >= +0.08, B >= +0.02, C around 0, C- <= -0.05, D = interval below 0.",
    heroes: heroMeta.filter((x) => x.nSince0814 >= 10 || x.n742 >= 5) },
  pickBanPriority: { tag: "b (descriptive only)", note: "contest = picks + bans per game since 2026-08-14 (pro, non-excluded). Priority is what teams do, not proven value.",
    top20: [...heroMeta].sort((a, b) => b.contestRate4m - a.contestRate4m).slice(0, 20).map((x) => ({ hero: x.hero, contestRate4m: x.contestRate4m, firstPhaseBanRate4m: x.firstPhaseBanRate4m, pickRate4m: x.pickRate4m, contestRate742: x.contestRate742, winEffectLogit: x.winEffectLogit, tier: x.tier })),
    underratedByContest: heroMeta.filter((x) => x.ci95[0] > -0.02 && x.winEffectLogit >= 0.05 && x.contestRate4m < 0.15).slice(0, 8).map((x) => ({ hero: x.hero, winEffectLogit: x.winEffectLogit, ci95: x.ci95, contestRate4m: x.contestRate4m, nSince0814: x.nSince0814 })) },
  earlyVsLate: { tag: tagPred(provenStructural && goldInChosen), predictiveNote: "gold-model draft part tracks the real 15-min lead (corr ~0.17-0.27) but NOT wins after strength (corr with strength residual +0.03 tune, -0.06 eval): early-heavy drafts do not win more. Show as style, not as edge.", kappaLogitPer1kGold15: r3(KAPPA), note: "gold15Effect = hero's effect on the radiant-perspective gold lead at 15 min (on top of strength). lateEffect = win effect minus kappa x gold effect (what the hero adds after minute 15).",
    earlyHeroes: [...heroMeta].filter((x) => x.nSince0814 >= 15).sort((a, b) => b.gold15Effect - a.gold15Effect).slice(0, 12).map((x) => ({ hero: x.hero, gold15Effect: x.gold15Effect, gold15Ci95: x.gold15Ci95, lateEffectLogit: x.lateEffectLogit, nSince0814: x.nSince0814 })),
    lateHeroes: [...heroMeta].filter((x) => x.nSince0814 >= 15).sort((a, b) => b.lateEffectLogit - a.lateEffectLogit).slice(0, 12).map((x) => ({ hero: x.hero, lateEffectLogit: x.lateEffectLogit, gold15Effect: x.gold15Effect, nSince0814: x.nSince0814 })) },
  teamIdentity: { tag: "b (descriptive only)", window: "2026-08-14..2026-11-29", stability: teamStab, teams },
  stability: stab,
};

const formula = {
  strengthInput: "base = live strength logit (player-rating mean difference + side term), from the rc-d4 replay with no draft term",
  draftModels: Object.fromEntries(CONFIGS.filter((c) => usedModels.includes(c.name) || c.name === winName || c.name === goldName).map((c) => [c.name, { spec: { ...c.S, _Lo: undefined }, tauDays: c.tau, fitWindowDays: 500,
    penalty: "sum_w loss + sum lambda*theta^2 (lb hero main, lg hero x patch, lf embeddings, lp player x hero, ll lane); gold loss = squared/(2*SIG2), SIG2=" + r3(SIG2) }])),
  stage2_greedyChosen: chosen.weights, stage2_recommended: W_(structural), recommendedFeatures: structural.fs, provenStructural, kappa: r3(KAPPA),
  recommendedModelFinalFit: (() => { const { C, th } = metaWin, { o } = C.S._Lo; return { name: recName, c0: r4(th[o.c0]), strengthCoef: r4(th[o.a]), comfortCoefs: C.S.cf ? Object.fromEntries(CFN.map((f, j) => [f, r4(th[o.cf + j])])) : null, lambdas: { heroMain: C.S.lb, heroPatch: C.S.lg, comfort: 1 }, tauDays: C.tau, heroEffects: "metaSection.heroTiers.heroes[].winEffectLogit (= beta_h + gamma_{h,7.42})" }; })(),
  fmCheck: (() => { const C = CONFIGS.find((c) => c.name === "W2_fm3"); if (!C || !RES[C.name]) return null; const { o, k } = C.S._Lo, th = RES[C.name].th; let s = 0, m = 0; for (let i = o.U; i < o.W + k * NH; i++) { s += th[i] * th[i]; m = Math.max(m, Math.abs(th[i])); } return { embeddingL2: r4(Math.sqrt(s)), maxAbs: r4(m) }; })(),
  howToCompute: "p = logistic(intercept + w_base*base + sum_j w_j*feature_j). D:<model> = that model's draft-only logit (radiant hero sums incl. 7.42 deviation, minus dire, plus embedding terms) at the latest refit; refit every 14 days and at each patch.",
};

const OUT = {
  meta: { script: "scripts/dota2/draft-formula.mjs", quick: QUICK, runSeconds: Math.round((Date.now() - t00) / 1000), windows: { tune: `${iso(TUNE0)}..${iso(EVAL0 - 1)}`, evalA: `${iso(EVAL0)}..${iso(END - 1)}`, evalB: `${iso(EVALB)}..${iso(END - 1)}` },
    rows: { tune: tuneRows.length, evalA: evalA.length, evalB: evalB.length, eval742: evalA.filter((g) => g.t >= P742).length }, warmGate: WARM, refits: REFITS.map(iso), exclusion: "league name ~ /streamer|party to play|ticu/i or CJK characters", patchMajors: MAJOR.map(([p, t]) => `${p}@${iso(t)}`) },
  chosen, proven, provenStructural, recommended: { features: structural.fs, note: "stage-2 before greedy extras; picked by tune AIC like everything else. Dropping the greedy extras (deny1D, gotD) is a choice made AFTER seeing they fail on eval (comfortExtrasOnly), so treat the extras result as a failed test, not as tuning." }, diagnostics: diag, calibration: calib, candidates: allCands, preTries, extraTries, formula, metaSection: meta,
};
fs.writeFileSync(path.join(D, QUICK ? "draft-formula-quick.json" : "draft-formula.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ rows: OUT.meta.rows, chosen: { features: chosen.features, weights: chosen.weights, tune: chosen.tune, pre: chosen.preDraft, strengthTune: S0.tune, decomposition: { s: chosen.decomposition.structuralOnly.features, sA: chosen.decomposition.structuralOnly.eval.A_0814.draftGain_vsPreDraft, c: chosen.decomposition.comfortExtrasOnly.features, cA: chosen.decomposition.comfortExtrasOnly.eval.A_0814.draftGain_vsPreDraft } }, evalA: vA, evalB: vB, proven, stab, teamStab, kappa: KAPPA, sec: OUT.meta.runSeconds }, null, 1));
for (const c of allCands) console.log(c.features.padEnd(40), "tuneLL", c.tune.logloss, "aic", c.aic, "| A dLL", c.eval_A_notUsedForSelection.dLogloss, "dB", c.eval_A_notUsedForSelection.dBrier, "+-", c.eval_A_notUsedForSelection.dBrierSE, "| B dLL", c.eval_B_notUsedForSelection.dLogloss, "dB", c.eval_B_notUsedForSelection.dBrier);
