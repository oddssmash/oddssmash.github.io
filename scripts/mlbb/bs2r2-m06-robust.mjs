// bs2r2-m06-robust: round-2 re-selection of decay half-lives with DECLARED robustness rules (older data only), the
// BT-vs-site-Elo challenge (incl. cross-region games), and one combined model. Read-only; writes data/mlbb/bs2r2-m06-robust.json.
// Run: node scripts/mlbb/bs2r2-m06-robust.mjs   (deterministic, no randomness)
// Rules, declared before looking at E1/E2 (all computed on CH = 2026-04-14..2026-08-13 tier-1 only):
//   R0 argmin CH log loss (round-1 rule)
//   R1 smoothest neighbourhood: min of mean CH log loss over the candidate and its grid neighbours (ordered half-life grid)
//   R2 one-SE, longest memory: longest half-life whose CH loss is within 1 series-cluster SE of the CH best
//   R3 fold stability: min mean rank over the 4 monthly CH folds (coefs fitted on full CH)
// Confirm on E1 = 2026-08-14..2026-12-13 and E2 = 2026-09-14..2026-12-13 (never used to choose).
import fs from "node:fs";
import path from "node:path";
import * as D from "./draft-formula-data.mjs";
const { sg, r5, LP } = D;
const CH0 = "2026-04-14", CH1 = "2026-08-14", E1 = "2026-08-14", E2 = "2026-09-14", END = "2026-12-14";
const FOLDS = ["2026-04-14", "2026-05-14", "2026-06-14", "2026-07-14", "2026-08-14"];
const t0 = Date.now();
const { series } = D.load();
const lineup = D.rosters();
const day = (d) => Date.parse(d) / 864e5;
const SER = series.map((m) => ({ m, ds: m.date.slice(0, 10), t: day(m.date), tier1: D.TIER1.has(m.league) || /^M8/.test(m.league), LA: lineup(m.a, m.seasonPage), LB: lineup(m.b, m.seasonPage) }));
const key = (S, g) => S.m.id + "#" + g.n;

// Elo baselines: default rc-m3 (residual base for player/hero features) and the site's frozen F18 params
D.strengthReplay(series, { k: 0.1, carry: 0.9, kr: 0.15, cx: 0.5 }); const ELO_SITE = new Map(); for (const S of SER) for (const g of S.m.games) ELO_SITE.set(key(S, g), g.s);
D.strengthReplay(series, {}); const ELO = new Map(), CROSS = new Map(); for (const S of SER) for (const g of S.m.games) { ELO.set(key(S, g), g.s); CROSS.set(key(S, g), S.m.cross ? 1 : 0); }

// eval keys: tier-1, both teams >=5 earlier games, in CH or E1
const prior = new Map(); { const H = new Map(); for (const S of SER) { prior.set(S, [H.get(S.m.a) || 0, H.get(S.m.b) || 0]); for (const g of S.m.games) { H.set(S.m.a, (H.get(S.m.a) || 0) + 1); H.set(S.m.b, (H.get(S.m.b) || 0) + 1); } } }
const inEval = (S) => S.tier1 && S.ds >= CH0 && S.ds < END && prior.get(S)[0] >= 5 && prior.get(S)[1] >= 5;
const META = new Map(); for (const S of SER) if (inEval(S)) for (const g of S.m.games) META.set(key(S, g), { y: g.y, ds: S.ds, sid: S.m.id, drafted: !!(g.h1 && g.h2), lineups: !!(S.LA && S.LB) });

// ---- BT decayed ratings, pre-series, refit per date
const GAMES = []; for (const S of SER) for (const g of S.m.games) GAMES.push({ a: S.m.a, b: S.m.b, y: g.y, t: S.t, ds: S.ds });
function bt(H, lam = 1) { const R = new Map(), X = new Map(); let lastDs = null, gi = 0; const past = [];
  for (const S of SER) { while (gi < GAMES.length && GAMES[gi].ds < S.ds) past.push(GAMES[gi++]); if (!inEval(S)) continue;
    if (S.ds !== lastDs) { lastDs = S.ds; const T = day(S.ds), use = []; for (let i = past.length - 1; i >= 0; i--) { const w = H === Infinity ? 1 : Math.pow(0.5, (T - past[i].t) / H); if (w < 1e-3) break; use.push([past[i], w]); }
      for (let it = 0; it < 12; it++) { const G = new Map(), Hs = new Map(); for (const [g, w] of use) { const p = sg((R.get(g.a) || 0) - (R.get(g.b) || 0)), e = w * (g.y - p), hh = w * p * (1 - p); G.set(g.a, (G.get(g.a) || 0) + e); G.set(g.b, (G.get(g.b) || 0) - e); Hs.set(g.a, (Hs.get(g.a) || 0) + hh); Hs.set(g.b, (Hs.get(g.b) || 0) + hh); }
        for (const [k, gg] of G) { const r = R.get(k) || 0; R.set(k, r + (gg - lam * r) / (Hs.get(k) + lam)); } } }
    const x = (R.get(S.m.a) || 0) - (R.get(S.m.b) || 0); for (const g of S.m.games) X.set(key(S, g), x); }
  return X; }
// ---- decayed aggregate helper
function aggHL(hist, T, H, field = "v") { let w = 0, n = 0; for (let i = hist.length - 1; i >= 0; i--) { const f = H === Infinity ? 1 : Math.pow(0.5, (T - hist[i].t) / H); if (f < 1e-3) break; w += f * hist[i][field]; n += f * (hist[i].one ?? 1); } return [w, n]; }
// ---- player residual (mean over 5 starters, shrink 4), pre-game
function playerRes(H) { const HR = new Map(), X = new Map(); const h = (k) => HR.get(k) || HR.set(k, []).get(k);
  for (const S of SER) { const { m, LA, LB } = S; for (const g of m.games) { if (LA && LB && META.has(key(S, g))) { const fr = (L) => L.reduce((s, p) => { const [r, n] = aggHL(h(p), S.t, H); return s + r / (n + 4); }, 0) / 5; X.set(key(S, g), fr(LA) - fr(LB)); }
      const e = g.y - sg(g.s); if (LA) for (const p of LA) h(p).push({ t: S.t, v: e }); if (LB) for (const p of LB) h(p).push({ t: S.t, v: -e }); } }
  return X; }
// ---- hero lean, pre-patch weight 0.25, m30
const PATCH = []; for (const p of LP.patches) for (const c of p.changes) PATCH.push({ h: D.HN(c.hero), d: p.release });
const VC = new Map(); const ver = (h, ds) => { const k = h + ds; if (!VC.has(k)) VC.set(k, PATCH.filter((c) => c.h === h && c.d <= ds).length); return VC.get(k); };
function heroLean(H, disc = 0.25, m0 = 30) { const HH = new Map(), X = new Map(); const h = (k) => HH.get(k) || HH.set(k, []).get(k);
  for (const S of SER) { const { m } = S; for (const g of m.games) { if (!g.h1 || !g.h2) continue;
      if (META.has(key(S, g))) { const lean = (hs) => hs.reduce((s, hero) => { const cv = ver(hero, S.ds); const hist = h(hero).map((e) => (e.ver === cv ? e : { ...e, v: e.v * disc, one: disc })); const [r, n] = aggHL(hist, S.t, H); return s + r / (n + m0); }, 0); X.set(key(S, g), lean(g.h1) - lean(g.h2)); }
      const e = g.y - sg(g.s); for (const x of g.h1) h(x).push({ t: S.t, v: e, one: 1, ver: ver(x, S.ds) }); for (const x of g.h2) h(x).push({ t: S.t, v: -e, one: 1, ver: ver(x, S.ds) }); } }
  return X; }

// ---- logistic fit
function solve(A, b) { const n = b.length, M = A.map((r, i) => [...r, b[i]]); for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; [M[c], M[p]] = [M[p], M[c]]; const v = M[c][c] || 1e-12; for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / v; for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j]; } } return M.map((r, i) => r[n] / (r[i] || 1e-12)); }
function fit(rows) { const k = rows[0].x.length; let th = new Array(k).fill(0); for (let it = 0; it < 50; it++) { const g = new Array(k).fill(0), H = Array.from({ length: k }, () => new Array(k).fill(0)); for (const r of rows) { const p = sg(r.x.reduce((s, v, j) => s + v * th[j], 0)); for (let i = 0; i < k; i++) { g[i] += (r.y - p) * r.x[i]; for (let j = 0; j < k; j++) H[i][j] += p * (1 - p) * r.x[i] * r.x[j]; } } for (let i = 0; i < k; i++) { g[i] -= 1e-3 * th[i]; H[i][i] += 1e-3; } const st = solve(H, g); th = th.map((v, i) => v + st[i]); if (Math.max(...st.map(Math.abs)) < 1e-9) break; } return th; }
const loss = (th, r) => { const p = Math.min(0.999, Math.max(0.001, sg(r.x.reduce((s, v, j) => s + v * th[j], 0)))); return -(r.y ? Math.log(p) : Math.log(1 - p)); };
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const inCH = (r) => r.ds >= CH0 && r.ds < CH1, inE1 = (r) => r.ds >= E1 && r.ds < END, inE2 = (r) => r.ds >= E2 && r.ds < END;

// grid = ordered [{id, H, rows}] on the SAME keys
function select(name, grid) {
  for (const c of grid) { const ch = c.rows.filter(inCH); c.th = fit(ch); c.lCH = ch.map((r) => loss(c.th, r)); c.CH = mean(c.lCH); c.E1 = mean(c.rows.filter(inE1).map((r) => loss(c.th, r))); c.E2 = mean(c.rows.filter(inE2).map((r) => loss(c.th, r)));
    c.fold = FOLDS.slice(0, -1).map((f, i) => mean(c.rows.filter((r) => r.ds >= f && r.ds < FOLDS[i + 1]).map((r) => loss(c.th, r)))); }
  const best = grid.reduce((a, b) => (b.CH < a.CH ? b : a)); const chRows = best.rows.filter(inCH);
  for (const c of grid) { const Dm = new Map(); chRows.forEach((r, i) => Dm.set(r.sid, (Dm.get(r.sid) || 0) + c.lCH[i] - best.lCH[i])); const v = [...Dm.values()], mu = mean(v); c.seVsBest = Math.sqrt(v.length * mean(v.map((x) => (x - mu) ** 2))) / chRows.length; }
  grid.forEach((c, i) => { const nb = grid.slice(Math.max(0, i - 1), i + 2); c.nbr = mean(nb.map((x) => x.CH)); });
  const rk = FOLDS.slice(0, -1).map((_, f) => [...grid].sort((a, b) => a.fold[f] - b.fold[f]).map((c) => c.id)); grid.forEach((c) => { c.foldRank = mean(rk.map((r) => r.indexOf(c.id) + 1)); });
  const pick = { R0_argmin: best.id, R1_neighbourhood: grid.reduce((a, b) => (b.nbr < a.nbr ? b : a)).id, R2_oneSE_longest: [...grid].reverse().find((c) => c.CH - best.CH <= c.seVsBest).id, R3_foldRank: grid.reduce((a, b) => (b.foldRank < a.foldRank ? b : a)).id };
  const e1Rank = [...grid].sort((a, b) => a.E1 - b.E1).map((c) => c.id), e2Rank = [...grid].sort((a, b) => a.E2 - b.E2).map((c) => c.id);
  const table = grid.map((c) => ({ id: c.id, CH: r5(c.CH), nbrCH: r5(c.nbr), seVsBestCH: r5(c.seVsBest), foldRank: c.foldRank, E1: r5(c.E1), E2: r5(c.E2), rankE1: e1Rank.indexOf(c.id) + 1, rankE2: e2Rank.indexOf(c.id) + 1, coef: c.th.map(r5) }));
  console.log(`\n== ${name}  picks ${JSON.stringify(pick)}`); for (const t of table) console.log(`${t.id.padEnd(14)} CH ${t.CH} nbr ${t.nbrCH} se ${t.seVsBestCH} fold ${t.foldRank} | E1 ${t.E1} #${t.rankE1}  E2 ${t.E2} #${t.rankE2}`);
  return { picks: pick, n: { CH: best.rows.filter(inCH).length, E1: best.rows.filter(inE1).length, E2: best.rows.filter(inE2).length }, table };
}
const rowsOf = (keys, fx) => keys.map((k) => ({ x: fx(k), y: META.get(k).y, ds: META.get(k).ds, sid: META.get(k).sid }));

const HLS = [15, 30, 45, 60, 90, 120, 180, 365, 730, Infinity], lab = (H) => (H === Infinity ? "all-time" : "hl" + H + "d");
const ALL = [...META.keys()];
const BT = new Map(HLS.map((H) => [H, bt(H)]));
const OUT = { script: "scripts/mlbb/bs2r2-m06-robust.mjs", built: new Date().toISOString(), rules: { R0: "argmin CH", R1: "min mean CH loss over self + grid neighbours", R2: "longest half-life within 1 series-cluster SE of CH best", R3: "min mean rank across 4 monthly CH folds" } };
OUT.team = select("TEAM BT half-life", HLS.map((H) => ({ id: lab(H), H, rows: rowsOf(ALL, (k) => [BT.get(H).get(k)]) })));
const PK = ALL.filter((k) => META.get(k).lineups); const PR = new Map(HLS.map((H) => [H, playerRes(H)]));
OUT.player = select("PLAYER residual on top of Elo", HLS.map((H) => ({ id: lab(H), H, rows: rowsOf(PK, (k) => [ELO.get(k), PR.get(H).get(k)]) })));
const HK = ALL.filter((k) => META.get(k).drafted); const HL = new Map(HLS.map((H) => [H, heroLean(H)]));
OUT.hero = select("HERO lean x0.25 pre-patch, on top of Elo", HLS.map((H) => ({ id: lab(H), H, rows: rowsOf(HK, (k) => [ELO.get(k), HL.get(H).get(k)]) })));

// ---- head-to-head: strength bases on the same keys, all + cross-region subset (coef fitted on CH; cross gets its own slope)
const pickH = (sec) => HLS.find((H) => lab(H) === OUT[sec].picks.R1_neighbourhood);
const Ht = pickH("team"), Hp = pickH("player"), Hh = pickH("hero");
function h2h(name, keys, fx) { const rows = rowsOf(keys, fx); const th = fit(rows.filter(inCH)); const ev = (f, sub) => { const rr = rows.filter((r, i) => f(r) && (!sub || CROSS.get(keys[i]))); return rr.length ? { n: rr.length, ll: r5(mean(rr.map((r) => loss(th, r)))) } : null; };
  return { name, coef: th.map(r5), CH: ev(inCH), E1: ev(inE1), E2: ev(inE2), E1cross: ev(inE1, true), CHcross: ev(inCH, true) }; }
const cx = (k) => CROSS.get(k);
const CK = ALL.filter((k) => META.get(k).drafted && META.get(k).lineups);
OUT.combined = { keys: "tier-1 drafted games with both lineups, both teams >=5 earlier games", halfLives: { team: lab(Ht), player: lab(Hp), hero: lab(Hh) }, note: "player/hero residuals are vs rc-m3 default Elo s; cross games get a separate slope on the strength term (fitted on CH)",
  models: [
    h2h("Elo default (rc-m3)", CK, (k) => [ELO.get(k)]),
    h2h("Elo site F18 (k.1 carry.9 kr.15 cx.5)", CK, (k) => [ELO_SITE.get(k)]),
    h2h("BT " + lab(Ht), CK, (k) => [BT.get(Ht).get(k)]),
    h2h("BT " + lab(Ht) + " + cross slope", CK, (k) => [BT.get(Ht).get(k) * (1 - cx(k)), BT.get(Ht).get(k) * cx(k)]),
    h2h("Elo site + cross slope", CK, (k) => [ELO_SITE.get(k) * (1 - cx(k)), ELO_SITE.get(k) * cx(k)]),
    h2h("Elo site + BT (both)", CK, (k) => [ELO_SITE.get(k), BT.get(Ht).get(k)]),
    h2h("Elo site + player + hero", CK, (k) => [ELO_SITE.get(k), PR.get(Hp).get(k), HL.get(Hh).get(k)]),
    h2h("BT + cross slope + player + hero", CK, (k) => [BT.get(Ht).get(k) * (1 - cx(k)), BT.get(Ht).get(k) * cx(k), PR.get(Hp).get(k), HL.get(Hh).get(k)]),
    h2h("Elo site + BT + player + hero", CK, (k) => [ELO_SITE.get(k), BT.get(Ht).get(k), PR.get(Hp).get(k), HL.get(Hh).get(k)]),
  ] };
console.log("\n== COMBINED (half-lives by R1)", JSON.stringify(OUT.combined.halfLives)); for (const m of OUT.combined.models) console.log(m.name.padEnd(40), "CH", m.CH.ll, "E1", m.E1.ll, "E2", m.E2.ll, "E1cross", m.E1cross?.ll, "n", m.E1cross?.n, "CHcross n", m.CHcross?.n, "coef", JSON.stringify(m.coef));
OUT.runSeconds = Math.round((Date.now() - t0) / 1000);
fs.writeFileSync(path.join(D.MD, "bs2r2-m06-robust.json"), JSON.stringify(OUT, null, 1));
console.log("wrote data/mlbb/bs2r2-m06-robust.json in", OUT.runSeconds, "s");
