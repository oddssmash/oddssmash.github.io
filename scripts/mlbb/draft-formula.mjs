// draft-formula: does any draft formula add accuracy ON TOP of team strength? Walk-forward, strength-offset logistic.
// Reads data/mlbb (pages, heroes-lp, rosters, team-names) + G:/claude-work/oddssmash/pub/mlbb-series. Writes data/mlbb/draft-formula.json.
// Run: node scripts/mlbb/draft-formula.mjs   (deterministic; ~minutes)
// Protocol: weekly walk-forward refits from 2026-04-14 to 2026-12-13. Every hyper-parameter, feature group and the final blend
// weight is chosen ONLY on the tuning period 2026-04-14..2026-08-13 (tier-1 games). Evaluation periods (never used to choose):
// E1 = 2026-08-14..2026-12-13, E2 = 2026-09-14..2026-12-13, E2new = newer 40% of E2 by date.
import fs from "node:fs";
import path from "node:path";
import * as D from "./draft-formula-data.mjs";
const { sg, logit, clip, r3, r5, LP, NAME, ROLES } = D;

const TUNE0 = "2026-04-14", TUNE1 = "2026-08-14", E1 = "2026-08-14", E2 = "2026-09-14", END = "2026-12-14";
const t0 = Date.now();
const { series, info } = D.load();
// baseline variants: rc-m3 BASE (series-level logit, ratings fixed inside a series) and per-game refresh
D.strengthReplay(series, { refresh: true }); const Gr = D.games(series); const sRefresh = new Map(Gr.map((g) => [g.sid + "#" + g.n, g.s]));
D.strengthReplay(series, {}); const G = D.games(series);
G.forEach((g) => { g.sR = sRefresh.get(g.sid + "#" + g.n); });
G.sort((x, y) => x.t - y.t);
G.forEach((g, i) => { g.i = i; g.ds = g.date.slice(0, 10); });
const inP = (g, a, b) => g.ds >= a && g.ds < b;
const T1 = (g) => g.tier1;

// ---------------------------------------------------------------- patches: hero version index at a date
const PATCH = []; for (const p of LP.patches) for (const c of p.changes) PATCH.push({ h: D.HN(c.hero), d: p.release, type: c.type, patch: p.patch });
const version = (h, d) => PATCH.filter((c) => c.h === h && c.d <= d).length;
const VCACHE = new Map(); const ver = (h, d) => { const k = h + d; if (!VCACHE.has(k)) VCACHE.set(k, version(h, d)); return VCACHE.get(k); };
const roleOf = (h, r) => LP.heroes[h]?.role === r || LP.heroes[h]?.role2 === r;
const ccOf = (h) => Object.values(LP.heroes[h]?.cc || {}).reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------- online (strictly-before) scalar features
const lenPre = G.filter((g) => g.len && g.ds < TUNE0).map((g) => g.len); const LMU = lenPre.reduce((a, b) => a + b, 0) / lenPre.length, LSD = Math.sqrt(lenPre.reduce((a, b) => a + (b - LMU) ** 2, 0) / lenPre.length);
const SCAL = ["heroWR", "heroAdj", "heroAdjPatch", "regHeroAdj", "famTeam", "famPlayer", "teamHeroAdj", "playerHeroAdj", "denied", "deniedP1", "gotSig", "sigBanned", "flex", "tank", "support", "marksman", "mage", "assassin", "fighter", "cc", "late", "repeatAfterLoss", "repeatAfterWin", "prevW", "side"];
function online(HL) {
  const M = new Map();
  const get = (k, t) => { let o = M.get(k); if (!o) { o = { n: 0, w: 0, r: 0, x: 0, t }; M.set(k, o); } const f = Math.pow(0.5, (t - o.t) / HL); o.n *= f; o.w *= f; o.r *= f; o.x *= f; o.t = t; return o; };
  const out = new Map();
  for (const g of G) {
    const t = g.t, pE = sg(g.s), F = {};
    const side = (hs, team, L, reg, bansByOpp, opp) => {
      const o = {}; const tg = get("T|" + team, t);
      const adj = (st, k) => st.r / (st.n + k);
      o.heroWR = hs.reduce((s, h) => { const st = get("H|" + h, t); return s + logit((st.w + 10) / (st.n + 20)); }, 0);
      o.heroAdj = hs.reduce((s, h) => s + adj(get("H|" + h, t), 20), 0);
      o.heroAdjPatch = hs.reduce((s, h) => { const v = ver(h, g.ds); if (!v) return s + adj(get("H|" + h, t), 20); const cur = get("HV|" + h + "@" + v, t), prev = adj(get("H|" + h, t), 20) * 0.5; return s + (cur.r + 20 * prev) / (cur.n + 20); }, 0);
      o.regHeroAdj = hs.reduce((s, h) => { const st = get("RH|" + reg + "|" + h, t), gl = adj(get("H|" + h, t), 20); return s + (st.r + 20 * gl) / (st.n + 20) - gl; }, 0);
      o.famTeam = hs.reduce((s, h) => s + Math.log1p(get("TH|" + team + "|" + h, t).n), 0);
      o.famPlayer = L ? hs.reduce((s, h, i) => s + Math.log1p(get("PH|" + L[i] + "|" + h, t).n), 0) : null;
      o.teamHeroAdj = hs.reduce((s, h) => s + adj(get("TH|" + team + "|" + h, t), 10), 0);
      o.playerHeroAdj = L ? hs.reduce((s, h, i) => s + adj(get("PH|" + L[i] + "|" + h, t), 10), 0) : null;
      // team comfort: decayed pick share of each hero by this team
      const share = (h) => (tg.n > 0 ? get("TH|" + team + "|" + h, t).n / tg.n : 0);
      o.denied = bansByOpp.reduce((s, h) => s + share(h), 0);
      o.deniedP1 = bansByOpp.slice(0, 3).reduce((s, h) => s + share(h), 0);
      // signature heroes: up to 3 heroes with share >= 0.3 and team decayed games >= 5
      const pool = tg.n >= 5 ? sigOf(team, t, tg.n) : [];
      o.gotSig = pool.filter((h) => hs.includes(h)).length; o.sigBanned = pool.filter((h) => bansByOpp.includes(h)).length;
      o.flex = hs.filter((h) => { const ps = ROLES.map((_, i) => get("HP|" + h + "#" + i, t).n), n = ps.reduce((a, b) => a + b, 0); return n >= 10 && Math.max(...ps) / n < 0.7; }).length;
      for (const r of ["Tank", "Support", "Marksman", "Mage", "Assassin", "Fighter"]) o[r.toLowerCase()] = hs.filter((h) => roleOf(h, r)).length;
      o.cc = hs.reduce((s, h) => s + ccOf(h), 0) / 5;
      o.late = hs.reduce((s, h) => { const st = get("HL|" + h, t); return s + st.x / (st.n + 20); }, 0);
      return o;
    };
    // signature pool needs the team's hero keys: kept in a per-team set
    const A = side(g.h1, g.a, g.LA, g.regA, g.b2, g.b), B = side(g.h2, g.b, g.LB, g.regB, g.b1, g.a);
    for (const k of Object.keys(A)) F[k] = A[k] == null || B[k] == null ? 0 : A[k] - B[k];
    // series context
    const pg = g.prevGame;
    if (pg && pg.h1 && pg.h2) { const aLost = pg.w === 2; const rA = g.h1.filter((h) => pg.h1.includes(h)).length, rB = g.h2.filter((h) => pg.h2.includes(h)).length; F.repeatAfterLoss = (aLost ? rA : 0) - (!aLost ? rB : 0); F.repeatAfterWin = (!aLost ? rA : 0) - (aLost ? rB : 0); } else { F.repeatAfterLoss = 0; F.repeatAfterWin = 0; }
    F.prevW = g.prevW; F.side = g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0;
    out.set(g.i, F);
    // ---- update after the game
    for (const [hs, team, L, reg, won, pe] of [[g.h1, g.a, g.LA, g.regA, g.y, pE], [g.h2, g.b, g.LB, g.regB, 1 - g.y, 1 - pE]]) {
      const res = won - pe; const tg = get("T|" + team, t); tg.n++; tg.w += won;
      hs.forEach((h, i) => { for (const k of ["H|" + h, "RH|" + reg + "|" + h, "TH|" + team + "|" + h, "HV|" + h + "@" + ver(h, g.ds)]) { const st = get(k, t); st.n++; st.w += won; st.r += res; }
        if (L) { const st = get("PH|" + L[i] + "|" + h, t); st.n++; st.w += won; st.r += res; }
        get("HP|" + h + "#" + i, t).n++; if (g.len) { const st = get("HL|" + h, t); st.n++; st.x += (won ? 1 : -1) * (g.len - LMU) / LSD; }
        (TEAMPOOL.get(team) || TEAMPOOL.set(team, new Set()).get(team)).add(h); });
    }
  }
  function sigOf(team, t, n) { const out = []; for (const h of TEAMPOOL.get(team) || []) { const s = get("TH|" + team + "|" + h, t).n / n; if (s >= 0.3) out.push([h, s]); } return out.sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]); }
  return out;
}
const TEAMPOOL = new Map();
const ON = new Map(); for (const HL of [45, 90, 180]) { TEAMPOOL.clear(); ON.set(HL, online(HL)); }
// scalar scale: sd on games before the tuning period
const SD = {}; for (const HL of ON.keys()) { SD[HL] = {}; for (const k of SCAL) { const xs = G.filter((g) => g.ds < TUNE0).map((g) => ON.get(HL).get(g.i)[k]); const m = xs.reduce((a, b) => a + b, 0) / xs.length; SD[HL][k] = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length) || 1; } }

// ---------------------------------------------------------------- sparse learned features
const IDX = new Map(); const id = (k) => { let i = IDX.get(k); if (i == null) { i = IDX.size; IDX.set(k, i); } return i; };
const HEROES = [...new Set(G.flatMap((g) => [...g.h1, ...g.h2]))].sort(); const HI = new Map(HEROES.map((h, i) => [h, i]));
function sparse(g, groups) { // returns [[idx, val, group]]
  const e = []; const add = (k, v, grp) => e.push([id(k), v, grp]);
  for (const [hs, sgn, team, L, reg] of [[g.h1, 1, g.a, g.LA, g.regA], [g.h2, -1, g.b, g.LB, g.regB]]) hs.forEach((h, i) => {
    if (groups.hero) add("h:" + h, sgn, "hero");
    if (groups.heroPatch) { const v = ver(h, g.ds); if (v) add("hv:" + h + "@" + v, sgn, "heroPatch"); }
    if (groups.heroRole) add("hp:" + h + "#" + i, sgn, "heroRole");
    if (groups.teamHero) add("th:" + team + "|" + h, sgn, "teamHero");
    if (groups.playerHero && L) add("ph:" + L[i] + "|" + h, sgn, "playerHero");
    if (groups.regHero) add("rh:" + reg + "|" + h, sgn, "regHero");
  });
  if (groups.lane) for (let i = 0; i < 5; i++) { const a = g.h1[i], b = g.h2[i]; if (a === b) continue; if (a < b) add("ln:" + i + ":" + a + ">" + b, 1, "lane"); else add("ln:" + i + ":" + b + ">" + a, -1, "lane"); }
  return e;
}

// ---------------------------------------------------------------- model: z = alpha*s + sum theta*x + scalars + embeddings
// L-BFGS on weighted logistic loss + per-group L2.
function lbfgs(f, x0, iters = 80, m = 7) {
  let x = Float64Array.from(x0), [fx, gx] = f(x); const S = [], Y = [];
  for (let it = 0; it < iters; it++) {
    const q = Float64Array.from(gx), al = [];
    for (let k = S.length - 1; k >= 0; k--) { const rho = 1 / dot(Y[k], S[k]); const a = rho * dot(S[k], q); al[k] = a; axpy(q, Y[k], -a); }
    let gamma = S.length ? dot(S.at(-1), Y.at(-1)) / dot(Y.at(-1), Y.at(-1)) : 1 / Math.max(1, Math.sqrt(dot(gx, gx)));
    for (let i = 0; i < q.length; i++) q[i] *= gamma;
    for (let k = 0; k < S.length; k++) { const rho = 1 / dot(Y[k], S[k]); const b = rho * dot(Y[k], q); axpy(q, S[k], al[k] - b); }
    const gd = -dot(gx, q); if (gd >= 0) { S.length = 0; Y.length = 0; continue; }
    let step = 1, xn, fn, gn;
    for (let ls = 0; ls < 30; ls++) { xn = Float64Array.from(x); axpy(xn, q, -step); [fn, gn] = f(xn); if (fn <= fx + 1e-4 * step * gd) break; step *= 0.5; }
    const s = new Float64Array(x.length), y = new Float64Array(x.length); for (let i = 0; i < x.length; i++) { s[i] = xn[i] - x[i]; y[i] = gn[i] - gx[i]; }
    const sy = dot(s, y); if (sy > 1e-12) { S.push(s); Y.push(y); if (S.length > m) { S.shift(); Y.shift(); } }
    const done = Math.abs(fx - fn) < 1e-9 * Math.max(1, Math.abs(fx)); x = xn; fx = fn; gx = gn; if (done) break;
  }
  return x;
}
function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
function axpy(y, x, a) { for (let i = 0; i < y.length; i++) y[i] += a * x[i]; }

// config: { groups:{...}, lam:{group:λ}, scal:[names], HL (online), decay (training half-life days), emb:k, lamEmb, base:'s'|'sR', noStrength }
function makeModel(C) {
  const SC = C.scal || [], on = ON.get(C.HL || 90), sd = SD[C.HL || 90];
  const rows = G.map((g) => ({ g, e: sparse(g, C.groups || {}), x: SC.map((k) => on.get(g.i)[k] / sd[k]), s: C.noStrength ? 0 : g[C.base || "s"] }));
  const loc = new Map(); for (const r of rows) for (const e of r.e) if (!loc.has(e[0])) loc.set(e[0], loc.size);
  for (const r of rows) r.e = r.e.map(([i, v, grp]) => [loc.get(i), v, grp]);
  const NS = loc.size, K = C.emb || 0, NH = HEROES.length;
  // layout: [alpha, scalars(SC), sparse(NS), emb synergy u (NH*K), counter p (NH*K), counter q (NH*K)]
  const oSc = 1, oSp = 1 + SC.length, oE = oSp + NS, P = oE + 3 * NH * K;
  const lamV = new Float64Array(P); for (let j = 0; j < SC.length; j++) lamV[oSc + j] = C.lamScal ?? 1;
  for (const [k, gi] of IDX) { if (!loc.has(gi)) continue; const i = loc.get(gi); const grp = k.split(":")[0]; const map = { h: "hero", hv: "heroPatch", hp: "heroRole", th: "teamHero", ph: "playerHero", rh: "regHero", ln: "lane" }; lamV[oSp + i] = C.lam?.[map[grp]] ?? 10; }
  for (let i = oE; i < P; i++) lamV[i] = C.lamEmb ?? 10;
  const z = (th, r) => { let v = (C.noStrength ? 0 : th[0]) * r.s; for (let j = 0; j < SC.length; j++) v += th[oSc + j] * r.x[j]; for (const [i, val] of r.e) v += th[oSp + i] * val; if (K) v += embZ(th, r.g, null); return v; };
  function embZ(th, g, grad, c = 0) { // synergy + antisymmetric counter
    let v = 0; const sum = (hs, off) => { const s = new Float64Array(K); for (const h of hs) { const b = off + HI.get(h) * K; for (let k = 0; k < K; k++) s[k] += th[b + k]; } return s; };
    const oU = oE, oP = oE + NH * K, oQ = oE + 2 * NH * K;
    const UA = sum(g.h1, oU), UB = sum(g.h2, oU), PA = sum(g.h1, oP), PB = sum(g.h2, oP), QA = sum(g.h1, oQ), QB = sum(g.h2, oQ);
    const sq = (hs, off) => { let s = 0; for (const h of hs) { const b = off + HI.get(h) * K; for (let k = 0; k < K; k++) s += th[b + k] ** 2; } return s; };
    let dU = 0, dUB = 0; for (let k = 0; k < K; k++) { dU += UA[k] ** 2; dUB += UB[k] ** 2; }
    v += (dU - sq(g.h1, oU)) / 2 - (dUB - sq(g.h2, oU)) / 2;
    for (let k = 0; k < K; k++) v += PA[k] * QB[k] - PB[k] * QA[k];
    if (grad) { for (const h of g.h1) { const b = HI.get(h) * K; for (let k = 0; k < K; k++) { grad[oU + b + k] += c * (UA[k] - th[oU + b + k]); grad[oP + b + k] += c * QB[k]; grad[oQ + b + k] -= c * PB[k]; } }
      for (const h of g.h2) { const b = HI.get(h) * K; for (let k = 0; k < K; k++) { grad[oU + b + k] -= c * (UB[k] - th[oU + b + k]); grad[oP + b + k] -= c * QA[k]; grad[oQ + b + k] += c * PA[k]; } } }
    return v;
  }
  let theta = new Float64Array(P); theta[0] = 1; { let s = 99; for (let i = oE; i < P; i++) { s = (s * 1103515245 + 12345) % 2147483648; theta[i] = (s / 2147483648 - 0.5) * 0.02; } }
  function fit(train, Tref) {
    const W = train.map((r) => Math.pow(0.5, (Tref - r.g.t) / (C.decay || 180))); const Wsum = W.reduce((a, b) => a + b, 0);
    const f = (th) => { let L = 0; const gr = new Float64Array(P);
      train.forEach((r, n) => { const zz = z(th, r), p = sg(zz), y = r.g.y, w = W[n] / Wsum * train.length; L -= w * (y ? Math.log(clip(p)) : Math.log(clip(1 - p))); const c = w * (p - y);
        if (!C.noStrength) gr[0] += c * r.s; for (let j = 0; j < SC.length; j++) gr[oSc + j] += c * r.x[j]; for (const [i, val] of r.e) gr[oSp + i] += c * val; if (K) embZ(th, r.g, gr, c); });
      for (let i = 1; i < P; i++) { L += 0.5 * lamV[i] * th[i] ** 2; gr[i] += lamV[i] * th[i]; }
      return [L, gr]; };
    theta = lbfgs(f, theta, C.iters || 80);
    return theta;
  }
  const pred = (r) => sg(z(theta, r));
  const draftPart = (r) => z(theta, r) - (C.noStrength ? 0 : theta[0] * r.s);
  return { rows, fit, pred, draftPart, get theta() { return theta; }, layout: { oSc, oSp, oE, P, SC, K, loc } };
}

// walk-forward: weekly blocks from TUNE0 to END. Returns Map(gameIndex -> {p, d, alpha})
const BLOCKS = []; for (let d = Date.parse(TUNE0); d < Date.parse(END); d += 7 * 864e5) BLOCKS.push([new Date(d).toISOString().slice(0, 10), new Date(Math.min(d + 7 * 864e5, Date.parse(END))).toISOString().slice(0, 10)]);
function walk(C, upto = END) {
  const M = makeModel(C), out = new Map();
  for (const [b0, b1] of BLOCKS) { if (b0 >= upto) break;
    const test = M.rows.filter((r) => r.g.ds >= b0 && r.g.ds < b1); if (!test.length) continue;
    const train = M.rows.filter((r) => r.g.ds < b0 && r.g.ds >= "2025-01-01");
    M.fit(train, Date.parse(b0) / 864e5);
    for (const r of test) out.set(r.g.i, { p: M.pred(r), d: M.draftPart(r), alpha: M.theta[0] });
  }
  return { out, M };
}

// ---------------------------------------------------------------- metrics
const ll1 = (p, y) => -Math.log(clip(y ? p : 1 - p)), br1 = (p, y) => (p - y) ** 2;
const SETS = { tune: (g) => T1(g) && inP(g, TUNE0, TUNE1), E1: (g) => T1(g) && inP(g, E1, END), E2: (g) => T1(g) && inP(g, E2, END) };
const e2 = G.filter(SETS.E2), E2CUT = e2[Math.floor(e2.length * 0.6)].ds; SETS.E2new = (g) => T1(g) && inP(g, E2CUT, END); SETS.E2old = (g) => T1(g) && inP(g, E2, E2CUT);
SETS.E2cross = (g) => SETS.E2(g) && g.cross; SETS.E1cross = (g) => SETS.E1(g) && g.cross;
const sub = (name) => G.filter(SETS[name]);
function score(P, name) { const gs = sub(name).filter((g) => P(g) != null); if (!gs.length) return null; let b = 0, l = 0, a = 0; for (const g of gs) { const p = P(g); b += br1(p, g.y); l += ll1(p, g.y); a += (p >= 0.5) === (g.y === 1); } return { n: gs.length, brier: r5(b / gs.length), logloss: r5(l / gs.length), acc: r3(a / gs.length) }; }
// paired comparison, clustered by series: mean diff (model - base), cluster SE, cluster bootstrap 90/95% CI, P(better)
function paired(Pm, Pb, name, f = br1) {
  const gs = sub(name).filter((g) => Pm(g) != null && Pb(g) != null); const cl = new Map();
  for (const g of gs) { const d = f(Pm(g), g.y) - f(Pb(g), g.y); const c = cl.get(g.sid) || { s: 0, n: 0 }; c.s += d; c.n++; cl.set(g.sid, c); }
  const C = [...cl.values()], N = gs.length, mean = C.reduce((a, c) => a + c.s, 0) / N;
  const se = Math.sqrt(C.reduce((a, c) => a + (c.s - mean * c.n) ** 2, 0)) / N;
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const bs = [];
  for (let k = 0; k < 2000; k++) { let s = 0, n = 0; for (let j = 0; j < C.length; j++) { const c = C[Math.floor(rnd() * C.length)]; s += c.s; n += c.n; } bs.push(s / n); } bs.sort((a, b) => a - b);
  return { n: N, series: C.length, delta: r5(mean), se: r5(se), z: r3(mean / se), ci95: [r5(bs[50]), r5(bs[1949])], pBetter: r3(bs.filter((v) => v < 0).length / 2000) };
}
function calib(P, name, bins = [0, 0.2, 0.35, 0.45, 0.55, 0.65, 0.8, 1.0001]) {
  const gs = sub(name).filter((g) => P(g) != null); const rows = [];
  for (let i = 0; i < bins.length - 1; i++) { const x = gs.filter((g) => P(g) >= bins[i] && P(g) < bins[i + 1]); if (x.length) rows.push({ bin: `${bins[i]}-${Math.min(1, bins[i + 1])}`, n: x.length, meanP: r3(x.reduce((a, g) => a + P(g), 0) / x.length), winRate: r3(x.reduce((a, g) => a + g.y, 0) / x.length) }); }
  // calibration slope/intercept: logistic regression of y on logit(p)
  let a = 0, b = 1; for (let it = 0; it < 50; it++) { let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0; for (const g of gs) { const x = logit(clip(P(g))), p = sg(a + b * x), w = p * (1 - p); g0 += g.y - p; g1 += (g.y - p) * x; h00 += w; h01 += w * x; h11 += w * x * x; } const det = h00 * h11 - h01 * h01; a += (h11 * g0 - h01 * g1) / det; b += (h00 * g1 - h01 * g0) / det; }
  const ece = rows.reduce((s, r) => s + r.n * Math.abs(r.meanP - r.winRate), 0) / gs.length;
  return { n: gs.length, bins: rows, slope: r3(b), intercept: r3(a), ece: r3(ece) };
}

// ---------------------------------------------------------------- baselines
const baseRaw = (g) => sg(g.s), baseRawR = (g) => sg(g.sR);
const BL = walk({ groups: {}, scal: [] }); const BLR = walk({ groups: {}, scal: [], base: "sR" });
const pBL = (g) => BL.out.get(g.i)?.p, pBLR = (g) => BLR.out.get(g.i)?.p;
const baselines = {};
for (const [nm, P] of [["rcm3Raw", baseRaw], ["refreshRaw", baseRawR], ["rcm3Recal", pBL], ["refreshRecal", pBLR], ["coin", () => 0.5]]) baselines[nm] = Object.fromEntries(["tune", "E1", "E2", "E2new"].map((s) => [s, score(P, s)]));
const useR = score(pBLR, "tune").logloss < score(pBL, "tune").logloss; const BASEK = useR ? "sR" : "s"; const pBase = useR ? pBLR : pBL;
baselines.chosenOnTune = useR ? "refreshRecal" : "rcm3Recal";
// published per-game pA vs pre (ratings only) on the same games
const pubGames = (s) => sub(s).filter((g) => g.pA != null && g.pre != null);
const published = Object.fromEntries(["E1", "E2"].map((s) => { const gs = pubGames(s); const b = (f) => r5(gs.reduce((a, g) => a + br1(f(g), g.y), 0) / gs.length); return [s, { n: gs.length, pA_draftAdjusted: b((g) => g.pA), pre_ratingsOnly: b((g) => g.pre), ourBaseline: b(pBase) }]; }));
console.error("baselines", ((Date.now() - t0) / 1000).toFixed(0) + "s", JSON.stringify(baselines.chosenOnTune));

// ---------------------------------------------------------------- 1) single families, each tuned on the tuning period only
const FAMS = [
  { id: "A1 hero main effects (sparse, decayed)", grid: [1, 3, 10, 30].map((l) => ({ groups: { hero: 1 }, lam: { hero: l } })) },
  { id: "A2 hero + patch-version deltas (2.2.16 Bruno/Rafaela etc.)", grid: [[3, 10], [3, 30], [10, 30], [10, 100]].map(([a, b]) => ({ groups: { hero: 1, heroPatch: 1 }, lam: { hero: a, heroPatch: b } })) },
  { id: "A3 hero x role (position)", grid: [3, 10, 30].map((l) => ({ groups: { hero: 1, heroRole: 1 }, lam: { hero: 10, heroRole: l } })) },
  { id: "A4 team x hero comfort", grid: [3, 10, 30, 100].map((l) => ({ groups: { teamHero: 1 }, lam: { teamHero: l } })) },
  { id: "A5 player x hero comfort (roster role order)", grid: [3, 10, 30, 100].map((l) => ({ groups: { playerHero: 1 }, lam: { playerHero: l } })) },
  { id: "A6 role-aware lane matchups (heavy shrink)", grid: [10, 30, 100].map((l) => ({ groups: { lane: 1 }, lam: { lane: l } })) },
  { id: "A7 low-rank synergy/counter embeddings (k=2)", grid: [3, 10, 30].map((l) => ({ emb: 2, lamEmb: l, iters: 120 })) },
  { id: "A8 region x hero meta", grid: [3, 10, 30].map((l) => ({ groups: { hero: 1, regHero: 1 }, lam: { hero: 10, regHero: l } })) },
  { id: "B1 composition counts (tank/support/marksman/mage/assassin/fighter)", grid: [1, 10].map((l) => ({ scal: ["tank", "support", "marksman", "mage", "assassin", "fighter"], lamScal: l })) },
  { id: "B2 crowd control total", grid: [1].map((l) => ({ scal: ["cc"], lamScal: l })) },
  { id: "B3 early/late power (hero win-by-length index)", grid: [45, 90, 180].map((HL) => ({ scal: ["late"], HL })) },
  { id: "C1 opponent banned my comfort heroes (all bans / phase-1)", grid: [45, 90, 180].map((HL) => ({ scal: ["denied", "deniedP1"], HL })) },
  { id: "C2 signature heroes secured / banned", grid: [45, 90, 180].map((HL) => ({ scal: ["gotSig", "sigBanned"], HL })) },
  { id: "C3 flex picks", grid: [90].map((HL) => ({ scal: ["flex"], HL })) },
  { id: "D1 online hero strength scalars (raw WR / strength-adjusted / patch-aware)", grid: [45, 90, 180].flatMap((HL) => [["heroWR"], ["heroAdj"], ["heroAdjPatch"]].map((s) => ({ scal: s, HL }))) },
  { id: "D2 online region-specific hero residual", grid: [45, 90, 180].map((HL) => ({ scal: ["regHeroAdj"], HL })) },
  { id: "D3 online familiarity (team / player games on hero)", grid: [45, 90, 180].flatMap((HL) => [["famTeam"], ["famPlayer"], ["famTeam", "famPlayer"]].map((s) => ({ scal: s, HL }))) },
  { id: "D4 online comfort residual (team / player strength-adjusted WR on hero)", grid: [45, 90, 180].flatMap((HL) => [["teamHeroAdj"], ["playerHeroAdj"]].map((s) => ({ scal: s, HL }))) },
  { id: "E1 series context: repeat picks after loss/win", grid: [90].map((HL) => ({ scal: ["repeatAfterLoss", "repeatAfterWin"], HL })) },
  { id: "E2 series momentum (previous game winner) [not draft]", grid: [90].map((HL) => ({ scal: ["prevW"], HL })) },
  { id: "S side (blue) [not draft]", grid: [90].map((HL) => ({ scal: ["side"], HL })) },
];
const decays = [90, 365];
if (process.env.QUICK) FAMS.splice(+process.env.QUICK);
const famRes = []; const RUNS = new Map();
const tag = (C) => JSON.stringify(C);
for (const F of FAMS) {
  const tried = [];
  for (const c0 of F.grid) for (const decay of decays) { const C = { ...c0, decay, base: BASEK }; const R = walk(C); const P = (g) => R.out.get(g.i)?.p; RUNS.set(tag(C), R); tried.push({ C, P, tune: score(P, "tune") }); }
  const best = tried.reduce((a, b) => (b.tune.logloss < a.tune.logloss ? b : a));
  const row = { id: F.id, chosen: tag(best.C), tried: tried.map((t) => ({ c: tag(t.C), tuneLL: t.tune.logloss, tuneBrier: t.tune.brier })),
    tune: { model: best.tune, base: score(pBase, "tune"), dLL: r5(best.tune.logloss - score(pBase, "tune").logloss), dBrier: r5(best.tune.brier - score(pBase, "tune").brier) } };
  for (const s of ["E1", "E2", "E2new"]) row[s] = { model: score(best.P, s), base: score(pBase, s), brier: paired(best.P, pBase, s), logloss: paired(best.P, pBase, s, ll1) };
  row.keepOnTune = row.tune.dLL < 0;
  famRes.push(row); best.F = F; F.best = best;
  console.error(F.id.slice(0, 40).padEnd(40), "tune dLL", row.tune.dLL, "E2 dBrier", row.E2.brier.delta, "z", row.E2.brier.z, ((Date.now() - t0) / 1000).toFixed(0) + "s");
}

// ---------------------------------------------------------------- 2) greedy forward combination on the tuning period only
const merge = (a, b) => ({ ...a, ...b, groups: { ...(a.groups || {}), ...(b.groups || {}) }, lam: { ...(a.lam || {}), ...(b.lam || {}) }, scal: [...new Set([...(a.scal || []), ...(b.scal || [])])], HL: b.HL || a.HL, emb: b.emb || a.emb, lamEmb: b.lamEmb || a.lamEmb, iters: Math.max(a.iters || 80, b.iters || 80) });
const candF = FAMS.filter((F) => !/\[not draft\]/.test(F.id)).map((F) => ({ F, gain: -(score(F.best.P, "tune").logloss - score(pBase, "tune").logloss) })).filter((x) => x.gain > 0).sort((a, b) => b.gain - a.gain);
let cur = { groups: {}, scal: [], decay: 365, base: BASEK }, curLL = score(pBase, "tune").logloss, curP = pBase; const steps = [];
for (const c of candF) { const C = merge(cur, c.F.best.C); C.decay = steps.some((x) => x.kept) ? cur.decay : c.F.best.C.decay; const R = walk(C); const P = (g) => R.out.get(g.i)?.p; const ll = score(P, "tune").logloss; const keep = ll < curLL - 1e-5; steps.push({ add: c.F.id, tuneLL: ll, kept: keep }); if (keep) { cur = C; curLL = ll; curP = P; RUNS.set("combo", R); } console.error("combo", c.F.id.slice(0, 30), ll, keep); }
const comboRun = RUNS.get("combo");
// ---------------------------------------------------------------- 3) calibrated blend with strength: p = sg(a*s + b*draftPart); (a,b) fitted on tuning-period OOS predictions only
function fitBlend(R) { const gs = sub("tune").filter((g) => R.out.get(g.i)); let a = 1, b = 1; for (let it = 0; it < 100; it++) { let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0; for (const g of gs) { const o = R.out.get(g.i), x0 = g[BASEK], x1 = o.d, p = sg(a * x0 + b * x1), w = p * (1 - p); g0 += (g.y - p) * x0; g1 += (g.y - p) * x1; h00 += w * x0 * x0; h01 += w * x0 * x1; h11 += w * x1 * x1; } h00 += 1e-6; h11 += 1e-6; const det = h00 * h11 - h01 * h01; a += (h11 * g0 - h01 * g1) / det; b += (h00 * g1 - h01 * g0) / det; } return { a, b }; }
const final = {};
if (comboRun) {
  const bl = fitBlend(comboRun); const Pc = (g) => comboRun.out.get(g.i)?.p, Pb = (g) => { const o = comboRun.out.get(g.i); return o ? sg(bl.a * g[BASEK] + bl.b * o.d) : null; };
  final.config = tag(cur); final.steps = steps; final.blendWeights = { a: r3(bl.a), b: r3(bl.b), note: "p = sigmoid(a * strengthLogit + b * draftTerm), a and b fitted on 2026-04-14..08-13 out-of-sample predictions only" };
  for (const [nm, P] of [["combo", Pc], ["blend", Pb]]) { final[nm] = {}; for (const s of ["tune", "E1", "E2", "E2old", "E2new", "E2cross"]) final[nm][s] = { model: score(P, s), base: score(pBase, s), brier: paired(P, pBase, s), logloss: paired(P, pBase, s, ll1) }; }
  final.calibration = { blend_E2: calib(Pb, "E2"), base_E2: calib(pBase, "E2"), blend_E1: calib(Pb, "E1"), base_E1: calib(pBase, "E1") };
} else final.note = "no family improved the tuning-period log loss; final formula = strength only";
// draft alone (no strength) with the hero main-effects family, for reference
const DA = walk({ groups: { hero: 1 }, lam: { hero: 10 }, decay: 90, noStrength: true }); const pDA = (g) => DA.out.get(g.i)?.p;
const draftOnly = Object.fromEntries(["tune", "E1", "E2"].map((s) => [s, score(pDA, s)]));

// ---------------------------------------------------------------- 4) power check: what draft effect size could this test detect?
// simulate: add a true draft term d ~ N(0, sd) to the logit, see Brier gain of the oracle; compare to the paired SE on E2
const e2g = sub("E2"); const pw = [0.1, 0.2, 0.3, 0.5].map((sd) => { let seed = 3; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const nrm = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()); let gain = 0; for (const g of e2g) { const pb = pBase(g), d = sd * nrm(), pt = sg(logit(clip(pb)) + d); gain += (pb - pt) ** 2; } return { trueDraftLogitSD: sd, expectedOracleBrierGain: r5(gain / e2g.length) }; });

// ---------------------------------------------------------------- 5) final model fitted on all data to Dec 13 (spec / coefficients)
let spec = null;
{ const C = comboRun ? cur : { groups: { hero: 1 }, lam: { hero: 10 }, decay: 90, base: BASEK };
  const M = makeModel(C); const train = M.rows.filter((r) => r.g.ds < END && r.g.ds >= "2025-01-01"); M.fit(train, Date.parse(END) / 864e5); const th = M.theta, L = M.layout;
  const inv = [...IDX]; const coef = (pre) => inv.filter(([k, gi]) => k.startsWith(pre) && L.loc.has(gi)).map(([k, gi]) => [k, th[L.oSp + L.loc.get(gi)]]).filter(([, v]) => Math.abs(v) > 1e-4).sort((a, b) => b[1] - a[1]);
  const nm = (k) => k.replace(/^[a-z]+:/, "").split(/([|#@>:])/).map((x) => (LP.heroes[x] ? NAME(x) : x)).join("");
  spec = { trainedOn: "2025-01-01..2026-12-13 (all non-women leagues), decay half-life " + (C.decay || 180) + " days", config: tag(C), alpha_strength: r3(th[0]), scalars: Object.fromEntries(L.SC.map((k, j) => [k, { coefPerSD: r3(th[L.oSc + j]), sdUnits: r3(SD[C.HL || 90][k]) }])),
    groupsLambda: C.lam || {}, embK: C.emb || 0 };
  for (const [pre, label] of [["h:", "hero"], ["hv:", "heroPatchDelta"], ["hp:", "heroRole"], ["th:", "teamHero"], ["ph:", "playerHero"], ["rh:", "regionHero"], ["ln:", "lane"]]) { const c = coef(pre); if (c.length) spec[label] = { nonzero: c.length, top: c.slice(0, 10).map(([k, v]) => [nm(k), r3(v)]), bottom: c.slice(-10).map(([k, v]) => [nm(k), r3(v)]), sdOfCoef: r3(Math.sqrt(c.reduce((a, [, v]) => a + v * v, 0) / c.length)) }; }
}

// ---------------------------------------------------------------- 6) composition shape stability (raw and strength-residual), by period
function compStab() {
  const per = { pre: (g) => T1(g) && inP(g, "2025-09-01", TUNE0), tune: SETS.tune, E2a: SETS.E2old, E2b: SETS.E2new };
  const out = {};
  for (const r of ["Tank", "Support", "Marksman", "Mage", "Assassin", "Fighter"]) { out[r] = {}; for (const [pn, f] of Object.entries(per)) { let n = 0, w = 0, e = 0; for (const g of G.filter(f)) { const d = g.h1.filter((h) => roleOf(h, r)).length - g.h2.filter((h) => roleOf(h, r)).length; if (!d) continue; n++; const more = d > 0 ? g.y : 1 - g.y; w += more; e += d > 0 ? pBase(g) ?? sg(g[BASEK]) : 1 - (pBase(g) ?? sg(g[BASEK])); } out[r][pn] = { n, moreWr: r3(w / n), expectedFromStrength: r3(e / n), residual: r3((w - e) / n), z: r3((w - e) / Math.sqrt(n * 0.235)) }; } }
  return out;
}
const composition = compStab();

const OUT = { generated: "draft-formula " + new Date().toISOString(), command: "node scripts/mlbb/draft-formula.mjs", data: { ...info, draftedGames: G.length, tuneGames: sub("tune").length, E1games: sub("E1").length, E2games: sub("E2").length, E2newGames: sub("E2new").length, E2cut: E2CUT, E2crossGames: sub("E2cross").length, lenMean: r3(LMU), lenSd: r3(LSD) },
  protocol: { tuning: [TUNE0, TUNE1], E1: [E1, END], E2: [E2, END], E2new: [E2CUT, END], refit: "weekly walk-forward; train = all drafted games 2025-01-01..block start, weight 0.5^(age/decay)", scoredOn: "tier-1 leagues incl. MCT/M-series", selection: "family hyper-parameters, greedy combination and blend weights chosen on tuning-period log loss only" },
  baselines, published, families: famRes, final, draftOnly, power: { pairedSE_E2_reference: famRes[0]?.E2.brier.se, oracle: pw }, spec, composition, seconds: Math.round((Date.now() - t0) / 1000) };
fs.writeFileSync(path.join(D.MD, "draft-formula.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ data: OUT.data, baselines, published, final: { config: final.config, blendWeights: final.blendWeights, combo: final.combo && Object.fromEntries(Object.entries(final.combo).map(([k, v]) => [k, v.brier])), blendE: final.blend && Object.fromEntries(Object.entries(final.blend).filter(([k]) => k.startsWith("E") || k === "tune").map(([k, v]) => [k, v])) }, draftOnly, seconds: OUT.seconds }, null, 1));
