// BS2-D02 (brainstorm round 1, ML-engineer lens): can a regularised feature-rich model beat W3 + strength?
// Copies the W3 pipeline from scripts/dota2/draft-formula.mjs (lines 23-211, unchanged logic: strength replay,
// walk-forward comfort features, W3_comfortFeats refits every 14 days + patch dates) and adds new walk-forward features.
// Read-only over data/dota2/*.json. Writes data/dota2/bs2-d02-combo.json only. No network. Prices never used.
// Run: node scripts/dota2/bs2-d02-combo.mjs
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

// ================================================================ BS2-D02 additions
// ---------------------------------------------------------------- W3 walk (the verified draft formula block)
const W3 = { name: "W3_comfortFeats", S: { lb: 30, gam: 1, lg: 60, cf: 1 }, tau: 180 };
{ const t0 = Date.now(); RES_W3 = walk(W3.S, W3.tau * DAY).out; console.log(`walk W3 ${((Date.now() - t0) / 1000).toFixed(1)}s`); }
var RES_W3;
const ROWS = PRED.filter((g) => g.nR >= WARM && g.nD >= WARM);
for (const g of ROWS) g.w3 = RES_W3.get(g.id)?.d ?? 0;

function logreg(X, y, l2v, it = 40) { // Newton; l2v = per-coefficient penalty array
  const n = X.length, p = X[0].length, b = new Array(p).fill(0);
  for (let k = 0; k < it; k++) { const gr = new Array(p).fill(0), H = Array.from({ length: p }, () => new Array(p).fill(0));
    for (let i = 0; i < n; i++) { let z = 0; for (let j = 0; j < p; j++) z += b[j] * X[i][j]; const q = lg(z), w = q * (1 - q);
      for (let j = 0; j < p; j++) { gr[j] += (q - y[i]) * X[i][j]; for (let l = 0; l < p; l++) H[j][l] += w * X[i][j] * X[i][l]; } }
    for (let j = 0; j < p; j++) { gr[j] += 2 * l2v[j] * b[j]; H[j][j] += 2 * l2v[j]; }
    const st = solve(H, gr); let mx = 0; for (let j = 0; j < p; j++) { b[j] -= st[j]; mx = Math.max(mx, Math.abs(st[j])); } if (mx < 1e-9) break; }
  return b; }
function solve(A, bb) { const n = bb.length, M = A.map((r, i) => [...r, bb[i]]);
  for (let c = 0; c < n; c++) { let pv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[pv][c])) pv = r; [M[c], M[pv]] = [M[pv], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; } }
  return M.map((r, i) => r[n] / r[i]); }
const clip = (p) => Math.min(0.999, Math.max(0.001, p));
const metrics = (ps, ys) => { let b = 0, ll = 0, hit = 0; for (let i = 0; i < ps.length; i++) { const p = clip(ps[i]); b += (p - ys[i]) ** 2; ll -= ys[i] ? Math.log(p) : Math.log(1 - p); hit += (p >= 0.5) === (ys[i] === 1) ? 1 : 0; } const n = ps.length; return { n, brier: r4(b / n), logloss: r4(ll / n), hit: r3(hit / n) }; };

// kappa (logit per 1k gold at 15 given strength), pre-tune games only, as in draft-formula
let KAPPA; { const rows = POOL.filter((g) => g.t < TUNE0 && g.t >= TUNE0 - 365 * DAY && g.g15 != null && g.nR >= WARM && g.nD >= WARM);
  KAPPA = logreg(rows.map((g) => [1, g.base, g.g15 / 1000]), rows.map((g) => g.rw), [1e-4, 1e-4, 1e-4])[2]; }

// ---------------------------------------------------------------- new walk-forward features (history strictly before the game)
{
  const PF = new Map(), TF = new Map(), TG = new Map(), CV = new Map(), H2H = new Map(), LAST = new Map(), TP = new Map(), HR = new Map(), PRC = new Map(), ROST = new Map();
  const dget = (M, k, t, tau) => { const x = M.get(k); if (!x) return { n: 0, r: 0 }; const f = Math.exp(-(t - x.t) / tau); return { n: x.n * f, r: x.r * f }; };
  const dadd = (M, k, t, tau, v) => { let x = M.get(k); if (!x) M.set(k, (x = { n: 0, r: 0, t })); const f = Math.exp(-(t - x.t) / tau); x.n = x.n * f + 1; x.r = x.r * f + v; x.t = t; };
  const D30 = 30 * DAY, D14 = 14 * DAY, D60 = 60 * DAY, D180 = 180 * DAY;
  for (const g of G) {
    if (!g.ok) continue;
    const teams = [g.r, g.d], cur = g.maj;
    const S = [0, 1].map((s) => {
      const L = g.lines[s], tm = teams[s], op = teams[1 - s];
      let pform = 0, roleH = 0, roleFam = 0, stab = 0;
      L.forEach((l, i) => {
        const pf = dget(PF, l.acc, g.t, D30); pform += pf.r / (pf.n + 3) / 5;
        const mp = g.F[s].pos[i];
        if (mp) { const hr = dget(HR, l.hero * 8 + mp, g.t, D180); roleH += hr.r / (hr.n + 20); const pr = dget(PRC, `${l.acc}:${l.hero}:${mp}`, g.t, D180); roleFam += Math.log1p(pr.n); }
        const ro = dget(ROST, `${tm}:${l.acc}`, g.t, D60); stab += ro.n >= 3 ? 0.2 : 0;
      });
      const tf = dget(TF, tm, g.t, D14), tg = dget(TG, tm, g.t, D60), cv = dget(CV, tm, g.t, D60), tp = dget(TP, `${tm}:${cur}`, g.t, 3650 * DAY);
      const hh = dget(H2H, `${tm}:${op}`, g.t, 365 * DAY), last = LAST.get(tm);
      return { pform, roleH, roleFam, stab, tform: tf.r / (tf.n + 5), g15t: tg.r / (tg.n + 5), conv: cv.r / (cv.n + 5), patchForm: tp.r / (tp.n + 10), h2h: hh.r / (hh.n + 3),
        rest: last == null ? 2 : Math.min(3, Math.log1p((g.t - last) / DAY)) };
    });
    // series momentum: previous game of this series (pre-game known), radiant-signed
    const sg = SER.get(g.skey).games, idx = sg.indexOf(g), prev = idx > 0 ? sg[idx - 1] : null;
    let prevW = 0; if (prev) { const w = prev.rw ? prev.r : prev.d; prevW = w === g.r ? 1 : w === g.d ? -1 : 0; }
    const inv = 1 / (1 + Math.min(g.nR, g.nD) / 20);
    g.nf = {
      pformD: S[0].pform - S[1].pform, tformD: S[0].tform - S[1].tform, patchFormD: S[0].patchForm - S[1].patchForm,
      roleHeroD: S[0].roleH - S[1].roleH, roleFamD: S[0].roleFam - S[1].roleFam, stabD: S[0].stab - S[1].stab,
      g15tD: S[0].g15t - S[1].g15t, convD: S[0].conv - S[1].conv, clash: S[0].g15t * S[1].conv - S[1].g15t * S[0].conv,
      h2hD: (S[0].h2h - S[1].h2h) / 2, restD: S[0].rest - S[1].rest, prevGame: prevW, gameNo: idx, baseXunc: g.base * inv,
    };
    if (g.ex) continue;
    // learn (after the game)
    const pb = lg(g.base);
    for (const s of [0, 1]) {
      const ys = s ? 1 - g.rw : g.rw, res = ys - (s ? 1 - pb : pb), tm = teams[s], op = teams[1 - s];
      const rk = g.lines[s].slice().sort((a, b) => b.gpm - a.gpm);
      for (const l of g.lines[s]) { dadd(PF, l.acc, g.t, D30, res); const pos = rk.indexOf(l) + 1; dadd(HR, l.hero * 8 + pos, g.t, D180, res); dadd(PRC, `${l.acc}:${l.hero}:${pos}`, g.t, D180, 0); dadd(ROST, `${tm}:${l.acc}`, g.t, D60, 0); }
      dadd(TF, tm, g.t, D14, res); dadd(TP, `${tm}:${g.maj}`, g.t, 3650 * DAY, res); dadd(H2H, `${tm}:${op}`, g.t, 365 * DAY, res);
      if (g.g15 != null) { const gs = (s ? -g.g15 : g.g15) / 1000; dadd(TG, tm, g.t, D60, gs); const pz = lg((s ? -g.base : g.base) + KAPPA * gs); dadd(CV, tm, g.t, D60, ys - pz); }
      LAST.set(tm, g.t);
    }
  }
}

// ---------------------------------------------------------------- design
const NEW = ["pformD", "tformD", "patchFormD", "roleHeroD", "roleFamD", "stabD", "g15tD", "convD", "clash", "h2hD", "restD", "prevGame", "gameNo", "baseXunc"];
const FEAT = { base: (g) => g.base, poolD: (g) => g.cf.poolD, W3: (g) => g.w3 };
for (const k of NEW) FEAT[k] = k === "gameNo" ? (g) => 0 : (g) => g.nf[k]; // gameNo is side-symmetric (no radiant sign) -> dropped as a main effect
FEAT.gameNoXbase = (g) => g.nf.gameNo * g.base; // instead: does strength matter more later in a series
const NEWF = NEW.filter((k) => k !== "gameNo").concat(["gameNoXbase"]);
const tuneRows = ROWS.filter((g) => g.t < EVAL0), evalRows = ROWS.filter((g) => g.t >= EVAL0);
const BASEF = ["base", "poolD", "W3"]; // = draft-formula "recommended" (W3 + strength)
const PREF = ["base", "poolD"];

function makeModel(fs, rowsTr, lam) { // standardise on train rows; base/poolD/W3 unpenalised-ish (1e-4), new feats penalised by lam
  const mu = fs.map((f) => rowsTr.reduce((a, g) => a + FEAT[f](g), 0) / rowsTr.length);
  const sd = fs.map((f, j) => Math.sqrt(rowsTr.reduce((a, g) => a + (FEAT[f](g) - mu[j]) ** 2, 0) / rowsTr.length) || 1);
  const X = (rows) => rows.map((g) => [1, ...fs.map((f, j) => (FEAT[f](g) - mu[j]) / sd[j])]);
  const pen = [1e-4, ...fs.map((f) => (BASEF.includes(f) ? 1e-4 : lam))];
  const b = logreg(X(rowsTr), rowsTr.map((g) => g.rw), pen);
  const pr = (rows) => X(rows).map((x) => lg(x.reduce((s, v, j) => s + v * b[j], 0)));
  // raw-scale weights for the printed formula
  const raw = { intercept: b[0] - fs.reduce((a, f, j) => a + (b[j + 1] * mu[j]) / sd[j], 0) }; fs.forEach((f, j) => (raw[f] = b[j + 1] / sd[j]));
  return { fs, b, mu, sd, pr, raw, std: Object.fromEntries(fs.map((f, j) => [f, r4(b[j + 1])])) };
}
const ll = (ps, rows) => metrics(ps, rows.map((g) => g.rw)).logloss;
// inner walk-forward CV on the tune window only: monthly folds, train on everything earlier in tune
const MONTHS = []; for (let t = TUNE0 + 30 * DAY; t < EVAL0; t += 30 * DAY) MONTHS.push(t);
function innerCV(fs, lam) { let s = 0, n = 0; for (let i = 0; i < MONTHS.length; i++) { const t0 = MONTHS[i], t1 = MONTHS[i + 1] ?? EVAL0;
  const tr = tuneRows.filter((g) => g.t < t0), te = tuneRows.filter((g) => g.t >= t0 && g.t < t1); if (tr.length < 200 || !te.length) continue;
  const m = makeModel(fs, tr, lam), p = m.pr(te); s += ll(p, te) * te.length; n += te.length; } return { ll: s / n, n }; }

// compare B vs A on rows, series bootstrap (seed fixed)
function compare(pa, pb, rows) { const y = rows.map((g) => g.rw), cl = (p, yy) => -(yy ? Math.log(clip(p)) : Math.log(1 - clip(p)));
  const dL = pa.map((_, i) => cl(pb[i], y[i]) - cl(pa[i], y[i])), dB = pa.map((_, i) => (pb[i] - y[i]) ** 2 - (pa[i] - y[i]) ** 2);
  const byS = new Map(); rows.forEach((g, i) => { if (!byS.has(g.skey)) byS.set(g.skey, []); byS.get(g.skey).push(i); }); const keys = [...byS.values()];
  const save = seed; seed = 777; const bs = [];
  for (let r = 0; r < 2000; r++) { let sl = 0, c = 0; for (let k = 0; k < keys.length; k++) { const ix = keys[Math.floor(rnd() * keys.length)]; for (const i of ix) { sl += dL[i]; c++; } } bs.push(sl / c); }
  seed = save; bs.sort((a, b) => a - b); const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  return { n: rows.length, series: keys.length, A: metrics(pa, y), B: metrics(pb, y), dLogloss: r4(mean(dL)), dLogloss95: [r4(bs[50]), r4(bs[1949])], dBrier: r4(mean(dB)), shareBetter: r3(bs.filter((v) => v < 0).length / 2000) }; }

// ---------------------------------------------------------------- 1. lambda by inner CV (tune only)
const LAMS = [1, 3, 10, 30, 100, 300, 1000];
const FULLF = [...BASEF, ...NEWF], FULLPRE = [...PREF, ...NEWF];
const cvBase = innerCV(BASEF, 1e-4), cvPre = innerCV(PREF, 1e-4);
const lamGrid = LAMS.map((l) => ({ lam: l, full: r4(innerCV(FULLF, l).ll), pre: r4(innerCV(FULLPRE, l).ll) }));
const lamFull = lamGrid.slice().sort((a, b) => a.full - b.full)[0].lam, lamPre = lamGrid.slice().sort((a, b) => a.pre - b.pre)[0].lam;
console.log("lambda", lamFull, lamPre);

// ---------------------------------------------------------------- 2. feature importance (tune-only: drop-column inner CV; eval permutation = descriptive)
const cvFull = innerCV(FULLF, lamFull);
const dropCol = NEWF.map((f) => ({ f, dLL_whenDropped: r4(innerCV(FULLF.filter((x) => x !== f), lamFull).ll - cvFull.ll) })).sort((a, b) => b.dLL_whenDropped - a.dLL_whenDropped);
// single-add on top of W3+strength (tune inner CV)
const singleAdd = NEWF.map((f) => ({ f, dLL_vsBase: r4(innerCV([...BASEF, f], 1e-4).ll - cvBase.ll) })).sort((a, b) => a.dLL_vsBase - b.dLL_vsBase);

// ---------------------------------------------------------------- 3. distilled formula: greedy forward on tune inner CV (unpenalised small model), stop when gain < 0.0005
let DIST = [...BASEF], distLog = [], curLL = cvBase.ll;
for (let round = 0; round < 4; round++) { let best = null;
  for (const f of NEWF) if (!DIST.includes(f)) { const v = innerCV([...DIST, f], 1e-4).ll; if (!best || v < best.v) best = { f, v }; }
  distLog.push({ round, add: best.f, cvLL: r4(best.v), gain: r4(curLL - best.v) }); if (curLL - best.v < 0.0005) break; DIST.push(best.f); curLL = best.v; }

// ---------------------------------------------------------------- 4. evaluation: static (fit on full tune) and rolling (monthly refit on all rows before)
const EVM = []; for (let t = EVAL0; t < END; t += 30 * DAY) EVM.push(t);
function rolling(fs, lam) { const out = new Map(); for (let i = 0; i < EVM.length; i++) { const t0 = EVM[i], t1 = EVM[i + 1] ?? END;
  const tr = ROWS.filter((g) => g.t < t0), te = evalRows.filter((g) => g.t >= t0 && g.t < t1); const m = makeModel(fs, tr, lam); m.pr(te).forEach((p, j) => out.set(te[j].id, p)); } return out; }
const MODELS = { strengthOnly: [["base"], 1e-4], preDraft_basePool: [PREF, 1e-4], W3_strength: [BASEF, 1e-4], preDraft_full: [FULLPRE, lamPre], combined_full: [FULLF, lamFull], distilled: [DIST, 1e-4] };
const ST = {}, RO = {}, FIT = {};
for (const [k, [fs, lam]] of Object.entries(MODELS)) { const m = makeModel(fs, tuneRows, lam); FIT[k] = m; const p = m.pr(evalRows); ST[k] = new Map(evalRows.map((g, i) => [g.id, p[i]])); RO[k] = rolling(fs, lam); }
const midT = evalRows[Math.floor(evalRows.length / 2)].t;
const SPLITS = { all: evalRows, older: evalRows.filter((g) => g.t < midT), newer: evalRows.filter((g) => g.t >= midT), p742: evalRows.filter((g) => g.t >= P742) };
const res = {};
for (const mode of ["static", "rolling"]) { const P = mode === "static" ? ST : RO; res[mode] = {};
  for (const k of Object.keys(MODELS)) { if (k === "W3_strength") continue; res[mode][k] = {};
    for (const [sn, rows] of Object.entries(SPLITS)) res[mode][k][sn] = compare(rows.map((g) => P.W3_strength.get(g.id)), rows.map((g) => P[k].get(g.id)), rows); }
  res[mode].W3_strength_metrics = Object.fromEntries(Object.entries(SPLITS).map(([sn, rows]) => [sn, metrics(rows.map((g) => P.W3_strength.get(g.id)), rows.map((g) => g.rw))])); }
// eval permutation importance (descriptive only, static combined model)
const permEval = NEWF.map((f) => { const m = FIT.combined_full, j = m.fs.indexOf(f); const save = seed; seed = 4242;
  const vals = evalRows.map((g) => FEAT[f](g)); for (let i = vals.length - 1; i > 0; i--) { const k = Math.floor(rnd() * (i + 1)); [vals[i], vals[k]] = [vals[k], vals[i]]; } seed = save;
  const ps = evalRows.map((g, i) => { let z = m.b[0]; m.fs.forEach((ff, q) => (z += m.b[q + 1] * (((ff === f ? vals[i] : FEAT[ff](g)) - m.mu[q]) / m.sd[q]))); return lg(z); });
  return { f, dLL_permuted: r4(ll(ps, evalRows) - ll(m.pr(evalRows), evalRows)) }; }).sort((a, b) => b.dLL_permuted - a.dLL_permuted);
// overfit gap: tune in-sample vs inner-CV vs eval
const gap = Object.fromEntries(Object.keys(MODELS).map((k) => [k, { tuneInSample: ll(FIT[k].pr(tuneRows), tuneRows), eval: ll(FIT[k].pr(evalRows), evalRows) }]));

// ---------------------------------------------------------------- 5. "Doctor Strange" enumeration: every variant scored on OLDER eval half only, confirmed on NEWER
function rollingW(fs, lam, winDays) { const out = new Map(); for (let i = 0; i < EVM.length; i++) { const t0 = EVM[i], t1 = EVM[i + 1] ?? END;
  const tr = ROWS.filter((g) => g.t < t0 && (!winDays || g.t >= t0 - winDays * DAY)), te = evalRows.filter((g) => g.t >= t0 && g.t < t1); const m = makeModel(fs, tr, lam); m.pr(te).forEach((p, j) => out.set(te[j].id, p)); } return out; }
const VAR = [];
const addV = (name, fs, lam) => { for (const win of [0, 240, 150]) VAR.push({ name: `${name}|lam${lam}|win${win || "all"}`, fs, lam, win }); };
addV("W3_strength", BASEF, 1e-4); addV("preDraft_basePool", PREF, 1e-4); addV("strengthOnly", ["base"], 1e-4);
for (const l of LAMS) { addV("combined_full", FULLF, l); addV("preDraft_full", FULLPRE, l); }
for (const f of NEWF) addV(`W3+${f}`, [...BASEF, f], 1e-4);
for (let k = 1; k <= distLog.length; k++) { const fsK = [...BASEF, ...distLog.slice(0, k).map((d) => d.add)]; addV(`greedy${k}`, fsK, 1e-4); }
// pairs of the 6 best single-adds (by tune CV) as extra forms
const top6 = singleAdd.slice(0, 6).map((x) => x.f); for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) addV(`W3+${top6[i]}+${top6[j]}`, [...BASEF, top6[i], top6[j]], 1e-4);
const refW3 = rollingW(BASEF, 1e-4, 0);
for (const v of VAR) { const P = v.name.startsWith("W3_strength|lam0.0001|winall") ? refW3 : rollingW(v.fs, v.lam, v.win);
  v.olderLL = ll(SPLITS.older.map((g) => P.get(g.id)), SPLITS.older); v.P = P; }
VAR.sort((a, b) => a.olderLL - b.olderLL);
const refName = "W3_strength|lam0.0001|winall";
const enumTop = VAR.slice(0, 4).map((v) => ({ variant: v.name, features: v.fs, olderLL: r4(v.olderLL),
  older_vsW3: compare(SPLITS.older.map((g) => refW3.get(g.id)), SPLITS.older.map((g) => v.P.get(g.id)), SPLITS.older),
  newer_vsW3: compare(SPLITS.newer.map((g) => refW3.get(g.id)), SPLITS.newer.map((g) => v.P.get(g.id)), SPLITS.newer) }));
const enumAll = VAR.map((v) => ({ variant: v.name, olderLL: r4(v.olderLL), newerLL_confirmOnly: r4(ll(SPLITS.newer.map((g) => v.P.get(g.id)), SPLITS.newer)) }));
const refRank = VAR.findIndex((v) => v.name === refName) + 1;
console.log("enum", VAR.length, "W3 rank", refRank, JSON.stringify(enumTop.map((e) => [e.variant, e.olderLL, e.older_vsW3.dLogloss, e.newer_vsW3.dLogloss, e.newer_vsW3.dLogloss95])));

const OUT = {
  meta: { script: "scripts/dota2/bs2-d02-combo.mjs", seeds: { rng: 12345, bootstrap: 777, permutation: 4242 }, runSeconds: Math.round((Date.now() - t00) / 1000),
    windows: { tune: "2026-03-24..2026-08-13", eval: "2026-08-14..2026-11-29", evalSplitAt: iso(midT) }, rows: { tune: tuneRows.length, eval: evalRows.length, older: SPLITS.older.length, newer: SPLITS.newer.length, p742: SPLITS.p742.length },
    exclusion: "league name ~ /streamer|party to play|ticu/i or CJK (same as draft-formula)", warmGate: WARM, pricesUsed: false,
    baseline: "W3_strength = logistic(base, poolD, W3 draftPart), = draft-formula 'recommended'; refit here the same way", kappa: r4(KAPPA),
    newFeatures: { pformD: "player residual form, tau 30d", tformD: "team residual form, tau 14d", patchFormD: "team residual this patch major", roleHeroD: "hero x modal-role residual (all players), tau 180d", roleFamD: "player games on hero in that role", stabD: "players with 3+ recent games for this team", g15tD: "team gold@15 tendency, tau 60d", convD: "team win residual given gold@15 (comeback/convert)", clash: "early team vs opponent conversion", h2hD: "head-to-head residual", restD: "log rest days", prevGame: "won previous game of this series", baseXunc: "strength x low-sample", gameNoXbase: "strength x game number in series" } },
  innerCV: { W3_strength: r4(cvBase.ll), preDraft_basePool: r4(cvPre.ll), lamGrid, lamFull, lamPre, combinedAtLam: r4(cvFull.ll) },
  importance: { dropColumn_tuneCV: dropCol, singleAdd_tuneCV: singleAdd, standardisedCoef_combined: FIT.combined_full.std, permutation_eval_descriptive: permEval },
  distilled: { features: DIST, log: distLog, weights: Object.fromEntries(Object.entries(FIT.distilled.raw).map(([k, v]) => [k, r4(v)])) },
  combinedRawWeights: Object.fromEntries(Object.entries(FIT.combined_full.raw).map(([k, v]) => [k, r4(v)])),
  overfitGap: gap, eval_vs_W3_strength: res,
  enumeration: { rule: "all variants scored on OLDER eval half (rolling monthly refit), chosen there only; NEWER half is confirmation", nVariants: VAR.length, W3_rankOnOlder: refRank, top4: enumTop, all: enumAll },
};
fs.writeFileSync(path.join(D, "bs2-d02-combo.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ innerCV: OUT.innerCV, distilled: OUT.distilled, static_all: Object.fromEntries(Object.entries(res.static).filter(([k]) => k !== "W3_strength_metrics").map(([k, v]) => [k, [v.all.dLogloss, v.all.dLogloss95, v.older.dLogloss, v.newer.dLogloss]])), rolling_all: Object.fromEntries(Object.entries(res.rolling).filter(([k]) => k !== "W3_strength_metrics").map(([k, v]) => [k, [v.all.dLogloss, v.all.dLogloss95, v.older.dLogloss, v.newer.dLogloss]])) }, null, 0));
