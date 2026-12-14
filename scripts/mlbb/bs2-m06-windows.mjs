// bs2-m06-windows: which STATS WINDOW / DECAY predicts best, per market (team strength, player stats, hero leans), and patch shocks.
// Read-only. Uses scripts/mlbb/draft-formula-data.mjs (same loader, merge, hero names, rc-m3 Elo baseline s).
// Writes data/mlbb/bs2-m06-windows.json only. Run: node scripts/mlbb/bs2-m06-windows.mjs  (deterministic, seed 606)
// Protocol ("Doctor Strange"): every window / half-life is a grid point. Every grid point gets its coefficients fitted AND is
// ranked ONLY on the choose period CH = 2026-04-14..2026-08-13 (tier-1 games). Confirm periods, never used to choose:
// E1 = 2026-08-14..2026-12-13, E2 = 2026-09-14..2026-12-13. Features use strictly earlier games (pre-series for team strength).
import fs from "node:fs";
import path from "node:path";
import * as D from "./draft-formula-data.mjs";
const { sg, r3, r5, LP } = D;

const CH0 = "2026-04-14", CH1 = "2026-08-14", E1 = "2026-08-14", E2 = "2026-09-14", END = "2026-12-14";
const SEED = 606;
const t0 = Date.now();
const { series, info } = D.load();
D.strengthReplay(series, {}); // rc-m3 BASE: g.s = pre-series logit for team a
const lineup = D.rosters();
const day = (d) => Date.parse(d) / 864e5;
const per = (ds) => (ds >= CH0 && ds < CH1 ? "CH" : ds >= E1 && ds < END ? "E1" : null);

// flat games in order, grouped by series
const SER = series.map((m) => ({ m, ds: m.date.slice(0, 10), t: day(m.date), tier1: D.TIER1.has(m.league) || /^M8/.test(m.league), LA: lineup(m.a, m.seasonPage), LB: lineup(m.b, m.seasonPage) }));

// ---------------------------------------------------------------- tiny logistic fit (Newton, small ridge), rows: {x:[...], y}
function fit(rows, k) { let th = new Array(k).fill(0);
  for (let it = 0; it < 50; it++) { const g = new Array(k).fill(0), H = Array.from({ length: k }, () => new Array(k).fill(0));
    for (const r of rows) { const p = sg(r.x.reduce((s, v, j) => s + v * th[j], 0)); for (let i = 0; i < k; i++) { g[i] += (r.y - p) * r.x[i]; for (let j = 0; j < k; j++) H[i][j] += p * (1 - p) * r.x[i] * r.x[j]; } }
    for (let i = 0; i < k; i++) { g[i] -= 1e-3 * th[i]; H[i][i] += 1e-3; }
    const st = solve(H, g); th = th.map((v, i) => v + st[i]); if (Math.max(...st.map(Math.abs)) < 1e-9) break; }
  return th; }
function solve(A, b) { const n = b.length, M = A.map((r, i) => [...r, b[i]]); for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; const v = M[c][c] || 1e-12; for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / v; for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j]; } } return M.map((r, i) => r[n] / (r[i] || 1e-12)); }
const pr = (th, x) => Math.min(0.999, Math.max(0.001, sg(x.reduce((s, v, j) => s + v * th[j], 0))));
const LL = (rows, th) => rows.reduce((s, r) => { const p = pr(th, r.x); return s - (r.y ? Math.log(p) : Math.log(1 - p)); }, 0) / rows.length;
const BR = (rows, th) => rows.reduce((s, r) => s + (pr(th, r.x) - r.y) ** 2, 0) / rows.length;
const ACC = (rows, th) => rows.reduce((s, r) => s + ((pr(th, r.x) > 0.5) === !!r.y ? 1 : 0), 0) / rows.length;
let rs = SEED; const rnd = () => { rs |= 0; rs = (rs + 0x6d2b79f5) | 0; let t = Math.imul(rs ^ (rs >>> 15), 1 | rs); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// evaluate a set of candidates on a market. cand: {id, family, rows:[{x, y, ds, sid}]}, k = #coefs
function evaluate(market, cands, k) {
  const out = cands.map((c) => { const ch = c.rows.filter((r) => per(r.ds) === "CH"), e1 = c.rows.filter((r) => r.ds >= E1 && r.ds < END), e2 = c.rows.filter((r) => r.ds >= E2 && r.ds < END);
    const th = fit(ch, k); return { id: c.id, family: c.family, coef: th.map(r3), n: { CH: ch.length, E1: e1.length, E2: e2.length },
      CH: { ll: r5(LL(ch, th)), brier: r5(BR(ch, th)), acc: r3(ACC(ch, th)) }, E1: { ll: r5(LL(e1, th)), brier: r5(BR(e1, th)), acc: r3(ACC(e1, th)) }, E2: { ll: r5(LL(e2, th)), brier: r5(BR(e2, th)), acc: r3(ACC(e2, th)) }, _th: th, _rows: c.rows }; });
  out.sort((a, b) => a.CH.ll - b.CH.ll);
  const best = out[0];
  // series-cluster bootstrap on E1: delta logloss (cand - chosen); share of resamples where chosen is better
  const e1Best = best._rows.filter((r) => r.ds >= E1 && r.ds < END); const sids = [...new Set(e1Best.map((r) => r.sid))];
  rs = SEED; const draws = Array.from({ length: 1000 }, () => { const w = new Map(); for (let i = 0; i < sids.length; i++) { const s = sids[Math.floor(rnd() * sids.length)]; w.set(s, (w.get(s) || 0) + 1); } return w; });
  const lossBySid = (c) => { const M = new Map(); for (const r of c._rows) if (r.ds >= E1 && r.ds < END) { const p = pr(c._th, r.x); const l = -(r.y ? Math.log(p) : Math.log(1 - p)); const o = M.get(r.sid) || M.set(r.sid, [0, 0]).get(r.sid); o[0] += l; o[1]++; } return M; };
  const LB = lossBySid(best);
  for (const c of out) { const LC = lossBySid(c); let better = 0; const ds = [];
    for (const w of draws) { let a = 0, b = 0, n = 0; for (const [s, cnt] of w) { const x = LC.get(s), y = LB.get(s); if (!x || !y) continue; a += cnt * x[0]; b += cnt * y[0]; n += cnt * y[1]; } const d = (a - b) / n; ds.push(d); if (d > 0) better++; }
    ds.sort((x, y) => x - y); c.E1_vsChosen = { deltaLL: r5(c.E1.ll - best.E1.ll), ci90: [r5(ds[50]), r5(ds[949])], chosenBetterShare: r3(better / 1000) }; }
  const e1Rank = [...out].sort((a, b) => a.E1.ll - b.E1.ll).map((c) => c.id);
  const e2Rank = [...out].sort((a, b) => a.E2.ll - b.E2.ll).map((c) => c.id);
  out.forEach((c) => { c.rankCH = out.indexOf(c) + 1; c.rankE1 = e1Rank.indexOf(c.id) + 1; c.rankE2 = e2Rank.indexOf(c.id) + 1; delete c._th; delete c._rows; });
  console.log(`\n== ${market}  (chosen on CH; top 8 by CH + E1/E2)`);
  for (const c of out.slice(0, 8)) console.log(`${c.id.padEnd(34)} CH ${c.CH.ll}  E1 ${c.E1.ll} (#${c.rankE1})  E2 ${c.E2.ll} (#${c.rankE2})  n=${c.n.CH}/${c.n.E1}`);
  return { chosen: best.id, runnersUpCH: out.slice(1, 4).map((c) => c.id), bestOnE1_hindsight: e1Rank[0], bestOnE2_hindsight: e2Rank[0], table: out };
}

// ---------------------------------------------------------------- generic online store: per key history [{t, v, w, ver}]
const lg = (p) => Math.log(p / (1 - p));
const shr = (w, n, m) => (w + 0.5 * m) / (n + m);
// window spec: {type:'last',N} | {type:'days',D} | {type:'hl',H (days)} | {type:'hlg',H (games)} | {type:'all'}
function agg(hist, T, W, field = "v") { let w = 0, n = 0;
  if (W.type === "last") { for (let i = Math.max(0, hist.length - W.N); i < hist.length; i++) { w += hist[i][field]; n++; } }
  else if (W.type === "days") { for (let i = hist.length - 1; i >= 0 && T - hist[i].t <= W.D; i--) { w += hist[i][field]; n++; } }
  else if (W.type === "hl") { for (let i = hist.length - 1; i >= 0; i--) { const f = Math.pow(0.5, (T - hist[i].t) / W.H); if (f < 1e-3) break; w += f * hist[i][field]; n += f; } }
  else if (W.type === "hlg") { for (let i = hist.length - 1, j = 0; i >= 0; i--, j++) { const f = Math.pow(0.5, j / W.H); if (f < 1e-3) break; w += f * hist[i][field]; n += f; } }
  else for (const h of hist) { w += h[field]; n++; }
  return [w, n]; }
const WINS = [
  ...[5, 10, 15, 20, 30, 50].map((N) => ({ id: "last" + N, type: "last", N, family: "lastN games" })),
  ...[30, 60, 90, 120, 180, 365].map((Dd) => ({ id: "days" + Dd + (Dd === 90 ? " (3 months)" : Dd === 120 ? " (4 months)" : ""), type: "days", D: Dd, family: "calendar window" })),
  ...[15, 30, 45, 60, 90, 180, 365].map((H) => ({ id: "halfLife" + H + "d", type: "hl", H, family: "decay (days)" })),
  ...[5, 10, 20, 40].map((H) => ({ id: "halfLife" + H + "games", type: "hlg", H, family: "decay (games)" })),
  { id: "all-time", type: "all", family: "all-time" }];

// ---------------------------------------------------------------- MARKET 1: team strength (pre-series)
function teamMarket() {
  const cands = [];
  const prior = new Map(); { const H = new Map(); for (const S of SER) { prior.set(S, [(H.get(S.m.a) || 0), (H.get(S.m.b) || 0)]); for (const g of S.m.games) { H.set(S.m.a, (H.get(S.m.a) || 0) + 1); H.set(S.m.b, (H.get(S.m.b) || 0) + 1); } } }
  const evalOK = (S) => S.tier1 && per(S.ds) && prior.get(S)[0] >= 5 && prior.get(S)[1] >= 5;
  // A) raw win-rate windows (shrink m=4)
  for (const W of WINS) { const H = new Map(); const rows = []; const h = (k) => H.get(k) || H.set(k, []).get(k);
    for (const S of SER) { const { m } = S; if (evalOK(S)) { const [wa, na] = agg(h(m.a), S.t, W), [wb, nb] = agg(h(m.b), S.t, W); const x = lg(shr(wa, na, 4)) - lg(shr(wb, nb, 4)); for (const g of m.games) rows.push({ x: [x], y: g.y, ds: S.ds, sid: m.id }); }
      for (const g of m.games) { h(m.a).push({ t: S.t, v: g.y }); h(m.b).push({ t: S.t, v: 1 - g.y }); } }
    cands.push({ id: "WR " + W.id, family: "win rate / " + W.family, rows }); }
  // B) opponent-adjusted win-rate windows: mean residual (y - sg(s)) + Elo-free strength proxy = avg opponent-adjusted result
  for (const W of WINS) { const H = new Map(); const rows = []; const h = (k) => H.get(k) || H.set(k, []).get(k);
    for (const S of SER) { const { m } = S; if (evalOK(S)) { const [ra, na] = agg(h(m.a), S.t, W), [rb, nb] = agg(h(m.b), S.t, W); const x = ra / (na + 4) - rb / (nb + 4); for (const g of m.games) rows.push({ x: [x], y: g.y, ds: S.ds, sid: m.id }); }
      // residual vs opponent's *all-time shrunk WR* is circular; use per-game opponent strength from the Elo baseline: y - sg(s)
      for (const g of m.games) { const e = g.y - sg(g.s); h(m.a).push({ t: S.t, v: e }); h(m.b).push({ t: S.t, v: -e }); } }
    cands.push({ id: "ResidWR " + W.id, family: "Elo-residual form / " + W.family, rows }); }
  // C) decayed Bradley-Terry (opponent-adjusted), refit before each series date; uniform windows + half-lives
  const BTW = [...[30, 60, 90, 120, 180, 365].map((Dd) => ({ id: "BT days" + Dd, D: Dd })), ...[15, 30, 45, 60, 90, 180, 365, 730].map((Hh) => ({ id: "BT halfLife" + Hh + "d", H: Hh })), { id: "BT all-time", all: true }];
  const GAMES = []; for (const S of SER) for (const g of S.m.games) GAMES.push({ a: S.m.a, b: S.m.b, y: g.y, t: S.t, ds: S.ds });
  for (const lam of [1, 4]) for (const B of BTW) { const R = new Map(); const rows = []; let lastDs = null, gi = 0; const past = [];
    for (const S of SER) { while (gi < GAMES.length && GAMES[gi].ds < S.ds) past.push(GAMES[gi++]);
      if (!evalOK(S)) continue;
      if (S.ds !== lastDs) { lastDs = S.ds; const T = day(S.ds); const use = []; for (let i = past.length - 1; i >= 0; i--) { const age = T - past[i].t; let w; if (B.all) w = 1; else if (B.D) { if (age > B.D) break; w = 1; } else { w = Math.pow(0.5, age / B.H); if (w < 1e-3) break; } use.push([past[i], w]); }
        for (let it = 0; it < 12; it++) { const G = new Map(), Hs = new Map(); for (const [g, w] of use) { const p = sg((R.get(g.a) || 0) - (R.get(g.b) || 0)), e = w * (g.y - p), hh = w * p * (1 - p); G.set(g.a, (G.get(g.a) || 0) + e); G.set(g.b, (G.get(g.b) || 0) - e); Hs.set(g.a, (Hs.get(g.a) || 0) + hh); Hs.set(g.b, (Hs.get(g.b) || 0) + hh); }
          for (const [k, gg] of G) { const r = R.get(k) || 0; R.set(k, r + (gg - lam * r) / (Hs.get(k) + lam)); } } }
      const x = (R.get(S.m.a) || 0) - (R.get(S.m.b) || 0); for (const g of S.m.games) rows.push({ x: [x], y: g.y, ds: S.ds, sid: S.m.id }); }
    cands.push({ id: B.id + " lam" + lam, family: "Bradley-Terry / " + (B.D ? "calendar window" : B.H ? "decay (days)" : "all-time"), rows }); }
  // D) rc-m3 Elo replays with different K (K is an implicit exponential decay over games) and season carry
  for (const k of [0.05, 0.1, 0.16, 0.25, 0.4]) for (const carry of [0.6, 0.9, 1]) { D.strengthReplay(series, { k, carry }); const rows = [];
    for (const S of SER) if (evalOK(S)) for (const g of S.m.games) rows.push({ x: [g.s], y: g.y, ds: S.ds, sid: S.m.id });
    cands.push({ id: `Elo k${k} carry${carry}`, family: "Elo (implicit decay)", rows }); }
  D.strengthReplay(series, {}); // restore baseline s
  return evaluate("TEAM STRENGTH", cands, 1);
}

// ---------------------------------------------------------------- MARKET 2: player stats (season-roster starters, role order)
function playerMarket() {
  const standalone = [], increm = [];
  for (const W of WINS) { const H = new Map(); const HR = new Map(); const rowsS = [], rowsI = [], rowsR = []; const h = (M, k) => M.get(k) || M.set(k, []).get(k);
    for (const S of SER) { const { m, LA, LB } = S; const ok = LA && LB && S.tier1 && per(S.ds);
      for (const g of m.games) { if (ok) {
          const f = (L) => L.reduce((s, p) => { const [w, n] = agg(h(H, p), S.t, W); return s + lg(shr(w, n, 4)); }, 0) / 5;
          const fr = (L) => L.reduce((s, p) => { const [r, n] = agg(h(HR, p), S.t, W); return s + r / (n + 4); }, 0) / 5;
          const x = f(LA) - f(LB), xr = fr(LA) - fr(LB); rowsS.push({ x: [x], y: g.y, ds: S.ds, sid: m.id }); rowsI.push({ x: [g.s, xr], y: g.y, ds: S.ds, sid: m.id }); }
        // game-level update (later games in the series may use earlier ones: result is known before the next game starts)
        const e = g.y - sg(g.s);
        if (LA) for (const p of LA) { h(H, p).push({ t: S.t, v: g.y }); h(HR, p).push({ t: S.t, v: e }); }
        if (LB) for (const p of LB) { h(H, p).push({ t: S.t, v: 1 - g.y }); h(HR, p).push({ t: S.t, v: -e }); } } }
    standalone.push({ id: "playerWR " + W.id, family: W.family, rows: rowsS }); increm.push({ id: "playerResid+Elo " + W.id, family: W.family, rows: rowsI }); }
  // player-on-hero comfort residual, on top of Elo s (drafted games, hero i <-> roster role i)
  const comfort = [];
  for (const W of WINS) for (const m0 of [5, 20]) { const H = new Map(); const rows = []; const h = (k) => H.get(k) || H.set(k, []).get(k);
    for (const S of SER) { const { m, LA, LB } = S;
      for (const g of m.games) { if (!g.h1 || !g.h2 || !LA || !LB) continue;
        if (S.tier1 && per(S.ds)) { const f = (L, hs) => L.reduce((s, p, i) => { const [r, n] = agg(h(p + "|" + hs[i]), S.t, W); return s + r / (n + m0); }, 0); rows.push({ x: [g.s, f(LA, g.h1) - f(LB, g.h2)], y: g.y, ds: S.ds, sid: m.id }); }
        const e = g.y - sg(g.s); LA.forEach((p, i) => h(p + "|" + g.h1[i]).push({ t: S.t, v: e })); LB.forEach((p, i) => h(p + "|" + g.h2[i]).push({ t: S.t, v: -e })); } }
    comfort.push({ id: `playerHeroResid m${m0} ${W.id}`, family: W.family, rows }); }
  const nul = (rows) => ({ id: "Elo s only (no player term)", family: "baseline", rows: rows.map((r) => ({ ...r, x: [r.x[0], 0] })) });
  return { standalone: evaluate("PLAYER WR standalone", standalone, 1), incremental: evaluate("PLAYER residual on top of Elo", [...increm, nul(increm[0].rows)], 2), comfort: evaluate("PLAYER-ON-HERO comfort on top of Elo (drafted)", [...comfort, nul(comfort[0].rows)], 2) };
}

// ---------------------------------------------------------------- MARKET 3: hero leans (strength-adjusted hero residual), patch-aware variants
const PATCH = []; for (const p of LP.patches) for (const c of p.changes) PATCH.push({ h: D.HN(c.hero), d: p.release, type: String(c.type).toLowerCase(), patch: p.patch });
const VC = new Map(); const ver = (h, ds) => { const k = h + ds; if (!VC.has(k)) VC.set(k, PATCH.filter((c) => c.h === h && c.d <= ds).length); return VC.get(k); };
function heroMarket() {
  const cands = [];
  const HW = [...WINS.filter((W) => W.type !== "hlg"), ...[20, 50, 100].map((H) => ({ id: "halfLife" + H + "games", type: "hlg", H, family: "decay (games)" })), { id: "last100", type: "last", N: 100, family: "lastN games" }, { id: "halfLife730d", type: "hl", H: 730, family: "decay (days)" }];
  const variants = [...HW.map((W) => ({ W, patch: "none" })), ...[{ id: "halfLife365d", type: "hl", H: 365 }, { id: "halfLife180d", type: "hl", H: 180 }, { id: "all-time", type: "all" }].flatMap((W) => [{ W, patch: "sincePatch" }, { W, patch: "discount0.5" }, { W, patch: "discount0.25" }])];
  for (const V of variants) for (const m0 of [10, 30]) { const H = new Map(); const rows = []; const h = (k) => H.get(k) || H.set(k, []).get(k);
    for (const S of SER) { const { m } = S;
      for (const g of m.games) { if (!g.h1 || !g.h2) continue;
        if (S.tier1 && per(S.ds)) { const lean = (hs) => hs.reduce((s, hero) => { let hist = h(hero);
            if (V.patch !== "none") { const cv = ver(hero, S.ds); if (V.patch === "sincePatch") hist = hist.filter((e) => e.ver === cv); else { const d = V.patch === "discount0.5" ? 0.5 : 0.25; hist = hist.map((e) => (e.ver === cv ? e : { ...e, v: e.v * d, one: d })); } }
            const [r] = agg(hist, S.t, V.W), [, n] = agg(hist, S.t, V.W, "one"); return s + r / (n + m0); }, 0);
          rows.push({ x: [g.s, lean(g.h1) - lean(g.h2)], y: g.y, ds: S.ds, sid: m.id }); }
        const e = g.y - sg(g.s); for (const x of g.h1) h(x).push({ t: S.t, v: e, one: 1, ver: ver(x, S.ds) }); for (const x of g.h2) h(x).push({ t: S.t, v: -e, one: 1, ver: ver(x, S.ds) }); } }
    cands.push({ id: `hero m${m0} ${V.W.id}${V.patch === "none" ? "" : " " + V.patch}`, family: V.patch === "none" ? V.W.family || "lastN games" : "patch-aware", rows }); }
  cands.push({ id: "Elo s only (no hero term)", family: "baseline", rows: cands[0].rows.map((r) => ({ ...r, x: [r.x[0], 0] })) });
  return evaluate("HERO LEANS on top of Elo (drafted)", cands, 2);
}

// ---------------------------------------------------------------- PATCH SHOCKS: pick-rate and residual moves of changed heroes
function patchShocks() {
  const DG = []; for (const S of SER) for (const g of S.m.games) if (g.h1 && g.h2) DG.push({ ds: S.ds, t: S.t, g, e: g.y - sg(g.s) });
  const out = [];
  for (const p of LP.patches.filter((p) => p.release >= "2025-06-01" && p.changes.length >= 5)) {
    const T = day(p.release), before = DG.filter((x) => x.t >= T - 28 && x.t < T), after = DG.filter((x) => x.t >= T && x.t < T + 28); if (before.length < 40 || after.length < 40) continue;
    const stats = (arr) => { const M = new Map(); for (const x of arr) { for (const h of x.g.h1) { const o = M.get(h) || M.set(h, { n: 0, r: 0 }).get(h); o.n++; o.r += x.e; } for (const h of x.g.h2) { const o = M.get(h) || M.set(h, { n: 0, r: 0 }).get(h); o.n++; o.r -= x.e; } } return M; };
    const SB = stats(before), SA = stats(after), changed = new Map(p.changes.map((c) => [D.HN(c.hero), String(c.type).toLowerCase()]));
    const heroes = new Set([...SB.keys(), ...SA.keys(), ...changed.keys()]); const grp = { changed: [], unchanged: [] }, dir = { buff: [], nerf: [] };
    for (const h of heroes) { const pb = (SB.get(h)?.n || 0) / before.length, pa = (SA.get(h)?.n || 0) / after.length; (changed.has(h) ? grp.changed : grp.unchanged).push(Math.abs(pa - pb));
      const ty = changed.get(h); if ((ty === "buff" || ty === "nerf") && (SB.get(h)?.n || 0) >= 3) dir[ty].push(pa - pb); }
    const mean = (a) => (a.length ? r3(a.reduce((s, v) => s + v, 0) / a.length) : null);
    out.push({ patch: p.patch, release: p.release, gamesBefore: before.length, gamesAfter: after.length, nChanged: changed.size, meanAbsPickRateMove_changed: mean(grp.changed), meanAbsPickRateMove_unchanged: mean(grp.unchanged), meanPickRateMove_buffed: mean(dir.buff), meanPickRateMove_nerfed: mean(dir.nerf), nBuffed: dir.buff.length, nNerfed: dir.nerf.length }); }
  const pool = (k) => { const v = out.map((o) => o[k]).filter((x) => x != null); return r3(v.reduce((s, x) => s + x, 0) / v.length); };
  const summary = { patches: out.length, avgAbsMove_changed: pool("meanAbsPickRateMove_changed"), avgAbsMove_unchanged: pool("meanAbsPickRateMove_unchanged"), avgMove_buffed: pool("meanPickRateMove_buffed"), avgMove_nerfed: pool("meanPickRateMove_nerfed"), note: "pick rate = picks per drafted game (both sides), 28 days before vs after release; patches since 2025-06 with >=5 changes and >=40 drafted games each side" };
  console.log("\n== PATCH SHOCKS", JSON.stringify(summary));
  return { summary, perPatch: out };
}

const team = teamMarket();
const player = playerMarket();
const hero = heroMarket();
const shocks = patchShocks();
const slim = (r) => ({ ...r, table: r.table.map(({ id, family, coef, n, CH, E1, E2, rankCH, rankE1, rankE2, E1_vsChosen }) => ({ id, family, coef, n, CH, E1, E2, rankCH, rankE1, rankE2, E1_vsChosen })) });
const OUT = { script: "scripts/mlbb/bs2-m06-windows.mjs", built: new Date().toISOString(), seed: SEED, runSeconds: Math.round((Date.now() - t0) / 1000), info,
  protocol: { choose: `${CH0}..${CH1} tier-1 games (coefficients fitted AND ranked here only)`, confirmE1: `${E1}..2026-12-13`, confirmE2: `${E2}..2026-12-13`, metric: "log loss per game (lower is better); bootstrap = 1000 series-cluster resamples of E1, delta = candidate minus chosen", teamEvalSet: "tier-1 games, both teams >=5 earlier games; features frozen at series start", playerMap: "season-roster starters by role order (rc-m2 rule)", heroFeature: "sum over 5 picks of strength-adjusted residual r/(n+m) (y - sg(Elo s)), a minus b, fitted with Elo s" },
  team: slim(team), player: { standalone: slim(player.standalone), incremental: slim(player.incremental), comfort: slim(player.comfort) }, hero: slim(hero), patchShocks: shocks };
fs.writeFileSync(path.join(D.MD, "bs2-m06-windows.json"), JSON.stringify(OUT, null, 1));
console.log("\nwrote data/mlbb/bs2-m06-windows.json in", OUT.runSeconds, "s");
