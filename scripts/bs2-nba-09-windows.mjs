// bs2-nba-09-windows: which stats window predicts best (time-series lens).
// Walk forward through this season (2027). Before each game, predict player pts/reb/ast/tpm and team margin/total
// from each window alone (L10/15/20/30/50, season, all), exponential decay (EW, per-market fitted alpha),
// a simplex blend of the site windows (fitted on the older 60% only), and the t70 formula (baseline).
// Score on the newer 40%: MAE, and log-loss at the real lines in the mainline log (data/bs2-nba-09-mainline-log.json,
// a copy of https://oddssmash.github.io/nba/data/mainline-log.json; the G: copy was a GitHub 404 page).
// Also: regime subsets (team change, role change, return from absence), drift, and early-season carry-over.
// Run: node scripts/bs2-nba-09-windows.mjs   -> data/bs2-nba-09-windows.json
import fs from "node:fs";
import path from "node:path";
import { ROOT, rd, r3, phi, pOver, loadGames, replay, STATS } from "./t70-nba-lib.mjs";

const CUR = 2027, WIN = ["L10", "L15", "L20", "L30", "L50", "season", "all"], NS = { L10: 10, L15: 15, L20: 20, L30: 30, L50: 50 };
const ALPHAS = [0.01, 0.02, 0.03, 0.04, 0.06, 0.08, 0.1, 0.13, 0.16, 0.2, 0.25, 0.3, 0.4];
const MK = [...STATS, "margin", "total"];
const DAY = 864e5, dn = (d) => Date.parse(d.slice(0, 10));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const ewMean = (vals, a) => { let s = 0, w = 0, k = 1; for (let i = vals.length - 1; i >= 0; i--) { s += k * vals[i]; w += k; k *= 1 - a; } return w ? s / w : null; };

// window predictions from a chronological list of values (+ season tags)
function winPreds(hist, key, season) {
  const v = hist.map((h) => h[key]), out = {};
  for (const w of WIN) {
    if (NS[w]) out[w] = v.length ? mean(v.slice(-NS[w])) : null;
    else if (w === "season") { const s = hist.filter((h) => h.season === season).map((h) => h[key]); out[w] = s.length ? mean(s) : null; }
    else out[w] = mean(v);
  }
  for (const a of ALPHAS) out["ew" + a] = v.length ? ewMean(v, a) : null;
  return out;
}

const games = loadGames();
const PH = new Map(), TH = new Map(); // player / team histories
const rows = { pts: [], reb: [], ast: [], tpm: [], margin: [], total: [] };
let hcaS = 0, hcaN = 0;

replay(games, (g, ctx) => {
  const day = g.date.slice(0, 10), H = String(g.home), A = String(g.away);
  if (g.season === CUR) {
    // players
    for (const pl of g.players) {
      if (!pl.min || pl.dnp) continue; const id = String(pl.id), hist = PH.get(id) || []; if (!hist.length) continue;
      const nS = hist.filter((h) => h.season === CUR).length, last = hist[hist.length - 1];
      const teamChange = hist.slice(-10).some((h) => h.t !== String(pl.t));
      const since = []; for (let i = hist.length - 1; i >= 0 && hist[i].t === String(pl.t); i--) since.unshift(hist[i]);
      const m5 = mean(hist.slice(-5).map((h) => h.min)), m30 = mean(hist.slice(-30).map((h) => h.min));
      const gap = (dn(day) - dn(last.date)) / DAY;
      const prevSeason = hist.filter((h) => h.season === CUR - 1);
      for (const s of STATS) {
        const p = winPreds(hist, s, CUR);
        p.sinceTeam = since.length ? mean(since.slice(-30).map((h) => h[s])) : p.L10;
        const t70 = ctx.player(id, s, 0.5, "over", 0, day, CUR); p.t70 = t70 ? t70.refMean : null;
        rows[s].push({ game: String(g.id), day, pid: id, y: pl[s] || 0, n: hist.length, nS, teamChange, gap, role: m30 ? Math.abs(m5 - m30) / m30 : 0,
          prevAvg: prevSeason.length ? mean(prevSeason.map((h) => h[s])) : null, nPrev: prevSeason.length, sumS: hist.filter((h) => h.season === CUR).reduce((a, h) => a + h[s], 0), p });
      }
    }
    // teams
    const hH = TH.get(H) || [], hA = TH.get(A) || [];
    if (hH.length && hA.length) {
      const hca = hcaN ? hcaS / hcaN : 2;
      const nH = winPreds(hH, "net", CUR), nA = winPreds(hA, "net", CUR), tH = winPreds(hH, "tot", CUR), tA = winPreds(hA, "tot", CUR);
      const pm = {}, pt = {};
      for (const k of Object.keys(nH)) { pm[k] = nH[k] == null || nA[k] == null ? null : (nH[k] - nA[k]) / 2 + hca; pt[k] = tH[k] == null || tA[k] == null ? null : (tH[k] + tA[k]) / 2; }
      pm.t70 = ctx.team(H, A, day, CUR, () => false).mNet; pt.t70 = null;
      const nSH = hH.filter((h) => h.season === CUR).length, nSA = hA.filter((h) => h.season === CUR).length;
      const prev = (h, k) => { const q = h.filter((x) => x.season === CUR - 1); return q.length ? mean(q.map((x) => x[k])) : null; };
      const sumS = (h, k) => h.filter((x) => x.season === CUR).reduce((a, x) => a + x[k], 0);
      const base = { game: String(g.id), day, n: Math.min(hH.length, hA.length), nS: Math.min(nSH, nSA), hca, ear: { nSH, nSA, H: { net: [sumS(hH, "net"), prev(hH, "net")], tot: [sumS(hH, "tot"), prev(hH, "tot")] }, A: { net: [sumS(hA, "net"), prev(hA, "net")], tot: [sumS(hA, "tot"), prev(hA, "tot")] } } };
      rows.margin.push({ ...base, y: g.hs - g.as, p: pm }); rows.total.push({ ...base, y: g.hs + g.as, p: pt });
    }
  }
  // update own state after predicting
  for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const id = String(pl.id); const h = PH.get(id) || PH.set(id, []).get(id);
    h.push({ date: day, season: g.season, t: String(pl.t), min: pl.min, ...Object.fromEntries(STATS.map((s) => [s, pl[s] || 0])) }); }
  for (const [t, f, a] of [[H, g.hs, g.as], [A, g.as, g.hs]]) (TH.get(t) || TH.set(t, []).get(t)).push({ date: day, season: g.season, net: f - a, tot: f + a });
  if (!g.neutral) { hcaS += g.hs - g.as; hcaN++; }
});

// ---------- split: older 60% / newer 40% of this season's game dates
const curGames = games.filter((g) => g.season === CUR).map((g) => g.date.slice(0, 10)).sort();
const SPLIT = curGames[Math.floor(curGames.length * 0.6)];
const isOld = (r) => r.day < SPLIT;

// ---------- simplex-constrained least squares (projected gradient)
function projSimplex(v) { const u = [...v].sort((a, b) => b - a); let c = 0, th = 0; for (let i = 0; i < u.length; i++) { c += u[i]; const t = (c - 1) / (i + 1); if (u[i] - t > 0) th = t; } return v.map((x) => Math.max(0, x - th)); }
function fitSimplex(X, y) { const k = X[0].length, G = Array.from({ length: k }, () => new Array(k).fill(0)), b = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) for (let j = 0; j < k; j++) { b[j] += X[i][j] * y[i]; for (let l = 0; l < k; l++) G[j][l] += X[i][j] * X[i][l]; }
  const L = Math.max(...G.map((r) => r.reduce((s, x) => s + Math.abs(x), 0))); let w = new Array(k).fill(1 / k);
  for (let it = 0; it < 20000; it++) { const gr = G.map((r, j) => r.reduce((s, x, l) => s + x * w[l], 0) - b[j]); w = projSimplex(w.map((x, j) => x - gr[j] / L)); }
  return w; }

// ---------- metrics
const mae = (rs, key) => mean(rs.map((r) => Math.abs(r.y - r.p[key])));
function bootDiff(rs, a, b, B = 1000) { // cluster bootstrap by game, MAE(a) - MAE(b)
  const byG = new Map(); for (const r of rs) (byG.get(r.game) || byG.set(r.game, []).get(r.game)).push(Math.abs(r.y - r.p[a]) - Math.abs(r.y - r.p[b]));
  const gs = [...byG.values()], d = []; let seed = 9;
  const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; // mulberry32
  for (let i = 0; i < B; i++) { let s = 0, n = 0; for (let j = 0; j < gs.length; j++) { const x = gs[Math.floor(rnd() * gs.length)]; for (const v of x) { s += v; n++; } } d.push(s / n); }
  d.sort((x, y) => x - y); const all = gs.flat(); return { diff: r3(mean(all)), lo: r3(d[Math.floor(B * 0.025)]), hi: r3(d[Math.floor(B * 0.975)]), games: gs.length }; }

const out = { _meta: { built: new Date().toISOString(), split: SPLIT, curSeason: CUR, windows: WIN, alphas: ALPHAS,
  note: "MAE and log-loss on the newer 40% (game date >= split). Blend weights and EW alpha fitted on older rows only. Main set: player has >=5 prior games and >=1 this season; teams >=1 this season each." }, markets: {} };

// ---------- lines from mainline log
const ML = rd(path.join(ROOT, "data", "bs2-nba-09-mainline-log.json")).games;
const lineIdx = { prop: new Map(), spread: new Map(), total: new Map() };
for (const lg of ML) { const H = String(lg.home);
  if (lg.spread?.line != null && lg.hs != null) lineIdx.spread.set(String(lg.game), String(lg.spread.pick) === H ? lg.spread.line : -lg.spread.line);
  if (lg.total?.line != null) lineIdx.total.set(String(lg.game), lg.total.line);
  for (const p of lg.props || []) { const k = lg.game + ":" + p.player.id; (lineIdx.prop.get(k) || lineIdx.prop.set(k, []).get(k)).push({ fam: p.fam, line: p.line }); } }
out._meta.lines = { mlGames: ML.length, first: ML.map((x) => x.date).sort()[0], last: ML.map((x) => x.date).sort().pop(), props: [...lineIdx.prop.values()].flat().length };
const clip = (p) => Math.min(0.99, Math.max(0.01, p));

for (const mk of MK) {
  const isP = STATS.includes(mk), R = rows[mk];
  const main = R.filter((r) => r.nS >= 1 && (isP ? r.n >= 5 : true) && WIN.every((w) => r.p[w] != null) && (mk === "total" || r.p.t70 != null));
  const old = main.filter(isOld), neu = main.filter((r) => !isOld(r));
  // EW alpha fitted on older
  const ewFit = ALPHAS.map((a) => ({ a, mae: mae(old, "ew" + a) })).sort((x, y) => x.mae - y.mae); const bestA = ewFit[0].a;
  // blend on older (site windows only), and blend + EW
  const w = fitSimplex(old.map((r) => WIN.map((k) => r.p[k])), old.map((r) => r.y));
  for (const r of main) { r.p.blend = WIN.reduce((s, k, j) => s + w[j] * r.p[k], 0); r.p.ew = r.p["ew" + bestA]; }
  const cands = [...WIN, ...ALPHAS.map((a) => "ew" + a), "ew", "blend", ...(main[0]?.p.t70 != null ? ["t70"] : [])];
  const res = {};
  // dispersion / sd fitted on older, per candidate
  for (const c of cands) {
    let disp = null, sd = null;
    if (isP) { let num = 0, den = 0; for (const r of old) { const m = Math.max(0.05, r.p[c]); num += (r.y - m) ** 2 - m; den += m * m; } disp = Math.max(0.01, num / den); }
    else sd = Math.sqrt(mean(old.map((r) => (r.y - r.p[c]) ** 2)));
    // log-loss at real lines (newer only)
    let ll = 0, nl = 0, llAll = 0, nAll = 0;
    for (const r of main) {
      let items = [];
      if (isP) items = (lineIdx.prop.get(r.game + ":" + r.pid) || []).filter((x) => x.fam === mk).map((x) => ({ p: pOver(Math.max(0.05, r.p[c]), x.line, disp), o: r.y > x.line ? 1 : 0 }));
      else if (mk === "margin" && lineIdx.spread.has(r.game)) { const hl = lineIdx.spread.get(r.game); if (r.y + hl !== 0) items = [{ p: 1 - phi((-hl - r.p[c]) / sd), o: r.y + hl > 0 ? 1 : 0 }]; }
      else if (mk === "total" && lineIdx.total.has(r.game)) { const L = lineIdx.total.get(r.game); if (r.y !== L) items = [{ p: 1 - phi((L - r.p[c]) / sd), o: r.y > L ? 1 : 0 }]; }
      for (const it of items) { const l = -(it.o ? Math.log(clip(it.p)) : Math.log(1 - clip(it.p))); llAll += l; nAll++; if (!isOld(r)) { ll += l; nl++; } }
    }
    res[c] = { maeOld: r3(mae(old, c)), maeNew: r3(mae(neu, c)), biasNew: r3(mean(neu.map((r) => r.y - r.p[c]))), logLossNew: nl ? r3(ll / nl) : null, nLinesNew: nl, logLossAllLines: nAll ? r3(llAll / nAll) : null, nLinesAll: nAll, disp: r3(disp), sd: r3(sd) };
  }
  const variants = cands.filter((c) => c !== "ew").map((c) => [c, res[c].maeOld, res[c].maeNew, res[c].logLossNew]).sort((a, b) => a[1] - b[1]);
  const single = WIN.map((k) => [k, res[k].maeNew]).sort((a, b) => a[1] - b[1]);
  const singleLL = WIN.filter((k) => res[k].logLossNew != null).map((k) => [k, res[k].logLossNew]).sort((a, b) => a[1] - b[1]);
  const singleOld = WIN.map((k) => [k, res[k].maeOld]).sort((a, b) => a[1] - b[1]);
  const ci = { blend_vs_bestSingleOld: bootDiff(neu, "blend", singleOld[0][0]), blend_vs_L10: bootDiff(neu, "blend", "L10"), ew_vs_L10: bootDiff(neu, "ew", "L10"),
    bestSingleOld_vs_L10: bootDiff(neu, singleOld[0][0], "L10"), blend_vs_ew: bootDiff(neu, "blend", "ew") };
  if (cands.includes("t70")) { ci.blend_vs_t70 = bootDiff(neu, "blend", "t70"); ci.ew_vs_t70 = bootDiff(neu, "ew", "t70"); }
  out.markets[mk] = { variantsByOldMAE_old_new_llNew: variants, chosenOnOld: variants[0][0], nOld: old.length, nNew: neu.length, bestSingleNewMAE: single[0], bestSingleOldMAE: singleOld[0], rankNewMAE: single, rankNewLogLoss: singleLL,
    blendWeights: Object.fromEntries(WIN.map((k, j) => [k, r3(w[j])])), ewAlphaOld: bestA, ewHalfLifeGames: r3(Math.log(0.5) / Math.log(1 - bestA)), ewCurveOld: ewFit.map((x) => [x.a, r3(x.mae)]).sort((a, b) => a[0] - b[0]), res, ci };

  // ---------- regimes (descriptive, all season rows with n >= 10, both splits)
  if (isP) {
    const base = R.filter((r) => r.n >= 10 && r.nS >= 1 && WIN.every((k) => r.p[k] != null));
    for (const r of base) r.p.ew = r.p["ew" + bestA];
    const reg = { teamChangeLast10: base.filter((r) => r.teamChange), roleShift25: base.filter((r) => r.role > 0.25), returnGap10d: base.filter((r) => r.gap >= 10), stable: base.filter((r) => !r.teamChange && r.role <= 0.1 && r.gap < 5) };
    const rk = ["L10", "L20", "L30", "L50", "season", "all", "ew", "sinceTeam", "ew0.2", "ew0.06"];
    out.markets[mk].regimes = Object.fromEntries(Object.entries(reg).map(([k, rs]) => [k, { n: rs.length, mae: Object.fromEntries(rk.map((c) => [c, r3(mae(rs, c))])),
      best: rk.map((c) => [c, mae(rs, c)]).sort((a, b) => a[1] - b[1])[0]?.[0] }]));
    if (reg.teamChangeLast10.length) out.markets[mk].regimes.teamChangeLast10.ci_sinceTeam_vs_L10 = bootDiff(reg.teamChangeLast10, "sinceTeam", "L10");
    if (reg.roleShift25.length) out.markets[mk].regimes.roleShift25.ci_ew02_vs_season = bootDiff(reg.roleShift25, "ew0.2", "season");
  }
  // ---------- drift: mean residual by 2-week block, season vs all vs ew
  const blocks = {}; for (const r of main) { const b = new Date(Math.floor(dn(r.day) / (14 * DAY)) * 14 * DAY).toISOString().slice(0, 10); (blocks[b] || (blocks[b] = [])).push(r); }
  out.markets[mk].drift = Object.fromEntries(Object.entries(blocks).sort().map(([b, rs]) => [b, { n: rs.length, actual: r3(mean(rs.map((r) => r.y))), resSeason: r3(mean(rs.map((r) => r.y - r.p.season))), resAll: r3(mean(rs.map((r) => r.y - r.p.all))), resEw: r3(mean(rs.map((r) => r.y - r.p.ew))) }]));

  // ---------- early season: nS 1..9; season-only vs carry-over shrink (fit k on early rows before EARLY_SPLIT)
  const EARLY_SPLIT = "2026-11-01";
  if (isP) {
    const E = R.filter((r) => r.nS >= 1 && r.nS < 10 && r.prevAvg != null && r.nPrev >= 10);
    const shr = (r, k) => (r.sumS + k * r.prevAvg) / (r.nS + k);
    const Eo = E.filter((r) => r.day < EARLY_SPLIT), En = E.filter((r) => r.day >= EARLY_SPLIT);
    const ks = [0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30].map((k) => [k, mean(Eo.map((r) => Math.abs(r.y - shr(r, k))))]).sort((a, b) => a[1] - b[1]); const kb = ks[0][0];
    for (const r of E) r.p.carry = shr(r, kb);
    out.markets[mk].early = { nFit: Eo.length, nTest: En.length, kFit: kb, kCurve: ks.map(([k, m]) => [k, r3(m)]).sort((a, b) => a[0] - b[0]),
      maeTest: Object.fromEntries(["season", "carry", "L10", "L20", "all", "ew"].map((c) => [c, r3(mae(En, c === "ew" ? "ew" + bestA : c))])),
      maeFit: Object.fromEntries(["season", "carry", "L10"].map((c) => [c, r3(mae(Eo, c))])),
      ci_carry_vs_season_test: En.length ? bootDiff(En, "carry", "season") : null, ci_carry_vs_season_fit: bootDiff(Eo, "carry", "season") };
    // nS == 0 (first game of season): only carry-over windows exist
    const Z = R.filter((r) => r.nS === 0 && r.n >= 10);
    out.markets[mk].firstGameOfSeason = { n: Z.length, mae: Object.fromEntries(["L10", "L20", "L50", "all"].map((c) => [c, r3(mae(Z, c))])) };
  } else {
    const E = R.filter((r) => r.nS >= 1 && r.nS < 10 && r.ear.H[mk === "margin" ? "net" : "tot"][1] != null && r.ear.A[mk === "margin" ? "net" : "tot"][1] != null);
    const key = mk === "margin" ? "net" : "tot";
    const sh = (r, k) => { const f = (s, n) => (s[0] + k * s[1]) / (n + k); const h = f(r.ear.H[key], r.ear.nSH), a = f(r.ear.A[key], r.ear.nSA); return mk === "margin" ? (h - a) / 2 + r.hca : (h + a) / 2; };
    const Eo = E.filter((r) => r.day < EARLY_SPLIT), En = E.filter((r) => r.day >= EARLY_SPLIT);
    const ks = [0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30].map((k) => [k, mean(Eo.map((r) => Math.abs(r.y - sh(r, k))))]).sort((a, b) => a[1] - b[1]); const kb = ks[0][0];
    for (const r of E) r.p.carry = sh(r, kb);
    out.markets[mk].early = { nFit: Eo.length, nTest: En.length, kFit: kb, kCurve: ks.map(([k, m]) => [k, r3(m)]).sort((a, b) => a[0] - b[0]),
      maeTest: Object.fromEntries(["season", "carry", "L10", "all"].map((c) => [c, r3(mae(En, c))])), maeFit: Object.fromEntries(["season", "carry", "L10"].map((c) => [c, r3(mae(Eo, c))])),
      ci_carry_vs_season_test: En.length ? bootDiff(En, "carry", "season") : null, ci_carry_vs_season_fit: bootDiff(Eo, "carry", "season") };
  }
}
// league scoring drift: avg game total by month, last season vs this
const lg = {}; for (const g of games) { const k = g.season + ":" + g.date.slice(0, 7); (lg[k] || (lg[k] = [])).push(g.hs + g.as); }
out.leagueTotalByMonth = Object.fromEntries(Object.entries(lg).sort().map(([k, v]) => [k, [v.length, r3(mean(v))]]));
fs.writeFileSync(path.join(ROOT, "data", "bs2-nba-09-windows.json"), JSON.stringify(out, null, 1));
for (const mk of MK) { const m = out.markets[mk]; console.log(mk, "n", m.nOld, m.nNew, "bestNew", m.bestSingleNewMAE, "bestOld", m.bestSingleOldMAE, "ewA", m.ewAlphaOld,
  "blend", m.res.blend.maeNew, "ew", m.res.ew.maeNew, "L10", m.res.L10.maeNew, "t70", m.res.t70?.maeNew, "LL", JSON.stringify(m.rankNewLogLoss.slice(0, 3)), "w", JSON.stringify(m.blendWeights)); }
console.log("split", SPLIT, JSON.stringify(out._meta.lines));
