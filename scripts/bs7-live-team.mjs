// BS7 LIVE TEAM LAB: tests live signals for quarter moneyline / spread / total and live game moneyline / spread / total.
// Replays every stored game (data/pbp + data/games) at fixed moments; walk-forward ratings; signals chosen on games
// before 2026-03-20 (TRAIN), judged once on later games (TEST). No odds. Writes data/bs7-live-team.json.
//   node scripts/bs7-live-team.mjs
import path from "node:path";
import { DATA, writeJSON } from "./lib/util.mjs";
import { loadGames, makeRatings, stints, minAt, scoreAtEl, teamSoFar, elOf, pnorm, half, QF, TEST_FROM, ols, grade, rmse } from "./bs7-live-lib.mjs";

const G = loadGames(), R = makeRatings();
const MOM = [["Q1", 1, 0], ["half", 2, 0], ["Q3", 3, 0], ["Q4 6:00", 4, 360], ["Q4 2:00", 4, 120],
  ["Q1 6:00", 1, 360], ["Q1 2:00", 1, 120], ["Q2 6:00", 2, 360], ["Q2 2:00", 2, 120], ["Q3 6:00", 3, 360], ["Q3 2:00", 3, 120]];
const rows = []; let minErr = 0, minN = 0;
for (const { p, g } of G) {
  const pr = R.pre(g);
  if (pr.ready) {
    const st = stints(p), box = Object.fromEntries(g.players.filter((x) => !x.dnp).map((x) => [Number(x.id), x]));
    for (const id in box) if (box[id].min) { minErr += Math.abs(minAt(st[id], 99999) - box[id].min); minN++; }
    const starters = [0, 1].map((s) => g.players.filter((x) => x.st && !x.dnp && x.t === (s ? g.away : g.home)));
    for (const [name, P, S] of MOM) {
      const el = elOf(P, S), elapsed = el / 2880, rem = 1 - elapsed;
      const [h, a] = scoreAtEl(p.sc, el), lead = h - a, tot = h + a;
      const [h4, a4] = scoreAtEl(p.sc, el - 240);
      const T = teamSoFar(p, P, S), [tH, tA] = T;
      const { preM, preT } = pr;
      const bM = elapsed <= 0.3 ? -0.2 : -0.1, margin = lead + preM * rem + bM * (lead - preM * elapsed), sd = 1.5 + 13.5 * Math.sqrt(rem);
      const closeLate = P >= 4 && Math.abs(lead) <= 6 && rem < 0.15, restTot = preT * rem + (closeLate ? 3 : 0);
      const r = { date: g.date, test: g.date >= TEST_FROM, name, P, S, rem, lead, tot, preM, preT, fm: g.hs - g.as, ftot: g.hs + g.as, siteM: margin, siteSd: sd, siteT: tot + restTot, siteTsd: Math.sqrt(41 + 305 * rem) };
      // quarter target: next quarter at an end-of-quarter moment, current quarter mid-quarter
      const qi = S === 0 ? P : P - 1;
      if (qi <= 3) {
        const sh = S === 0 ? 1 : S / 720, W = QF.slice(qi + 1).reduce((s, x) => s + x, 0) + sh * QF[qi];
        const [h0, a0] = S === 0 ? [h, a] : scoreAtEl(p.sc, (P - 1) * 720);
        const soM = (h - h0) - (a - a0), soT = (h - h0) + (a - a0);
        r.q = { qi, sh, live: S > 0, mar: p.q[0][qi] - p.q[1][qi], tot: p.q[0][qi] + p.q[1][qi], siteM: soM + (margin - lead) * sh * QF[qi] / W, siteT: soT + restTot * sh * QF[qi] / W, sdM: S ? 0.4 + 8.2 * Math.sqrt(sh) : 8.2, sdT: S ? 0.6 + 8.6 * Math.sqrt(sh) : 8.6, soM, soT };
      }
      const exp3 = 0.36, exp2 = 0.53, expF = 0.78;
      const l3 = (t) => 3 * (t.tpm - exp3 * t.tpa), l2 = (t) => 2 * ((t.fgm - t.tpm) - exp2 * (t.fga - t.tpa)), lf = (t) => t.ftm - expF * t.fta;
      const stMin = (s) => starters[s].reduce((acc, x) => { const pre = (s ? pr.Aw : pr.H).pl[x.id]; return acc + (pre ? minAt(st[Number(x.id)], el) - pre.min * elapsed : 0); }, 0);
      r.f = {
        run4: lead - (h4 - a4), luck3: l3(tH) - l3(tA), luck2: l2(tH) - l2(tA), luckFT: lf(tH) - lf(tA), ftaDiff: tH.fta - tA.fta, fgaDiff: tH.fga - tA.fga,
        blow: Math.sign(lead) * Math.max(0, Math.abs(lead) - 15), startMin: stMin(0) - stMin(1),
        qPatM: r.q ? pr.qM[r.q.qi] - preM / 4 : 0, benchQ: r.q && (r.q.qi === 1 || r.q.qi === 3) ? pr.benchRel : 0,
        // totals
        paceShots: (tH.fga + tA.fga + 0.44 * (tH.fta + tA.fta)) / (el / 60), ptsPace: tot / Math.max(0.02, elapsed) - preT, luckTot: l3(tH) + l3(tA) + l2(tH) + l2(tA) + lf(tH) + lf(tA),
        ftaPer: S ? tH.ftaPer + tA.ftaPer : 0, qPatT: r.q ? pr.qT[r.q.qi] - preT / 4 * QF[r.q.qi] : 0, absLead: Math.abs(lead), close: Math.abs(lead) <= 6 ? 1 : 0,
        threeRate: (tH.tpa + tA.tpa) / Math.max(1, tH.fga + tA.fga),
      };
      rows.push(r);
    }
  }
  R.update(g, p);
}

const MARGIN_F = ["run4", "luck3", "luck2", "luckFT", "ftaDiff", "fgaDiff", "blow", "startMin", "qPatM", "benchQ"];
const TOTAL_F = ["paceShots", "ptsPace", "luckTot", "ftaPer", "qPatT", "absLead", "close", "threeRate"];

// market definitions: rows, outcome, site mean, site sd, moment groups
const markets = {
  nextQuarterMargin: { rows: rows.filter((r) => r.q && !r.q.live), y: (r) => r.q.mar, mu: (r) => r.q.siteM, sd: (r) => r.q.sdM, kind: "margin", F: MARGIN_F },
  nextQuarterTotal: { rows: rows.filter((r) => r.q && !r.q.live), y: (r) => r.q.tot, mu: (r) => r.q.siteT, sd: (r) => r.q.sdT, kind: "total", F: TOTAL_F },
  liveQuarterMargin: { rows: rows.filter((r) => r.q && r.q.live), y: (r) => r.q.mar, mu: (r) => r.q.siteM, sd: (r) => r.q.sdM, kind: "margin", F: MARGIN_F },
  liveQuarterTotal: { rows: rows.filter((r) => r.q && r.q.live), y: (r) => r.q.tot, mu: (r) => r.q.siteT, sd: (r) => r.q.sdT, kind: "total", F: TOTAL_F },
  gameMargin: { rows: rows.filter((r) => ["Q1", "half", "Q3", "Q4 6:00", "Q4 2:00"].includes(r.name)), y: (r) => r.fm, mu: (r) => r.siteM, sd: (r) => r.siteSd, kind: "margin", F: MARGIN_F.filter((f) => !["qPatM", "benchQ"].includes(f)) },
  gameTotal: { rows: rows.filter((r) => ["Q1", "half", "Q3", "Q4 6:00", "Q4 2:00"].includes(r.name)), y: (r) => r.ftot, mu: (r) => r.siteT, sd: (r) => r.siteTsd, kind: "total", F: TOTAL_F.filter((f) => !["ftaPer", "qPatT"].includes(f)) },
};

// grade a mean/sd model on rows. margin markets: winner (y>0) and spread vs line half(site mean). total: over half(site mean).
function gradeAll(rs, mk, muF, sdF) {
  const win = [], line = [];
  for (const r of rs) {
    const y = mk.y(r), mu = muF(r), sd = sdF(r), L = half(mk.mu(r));
    if (mk.kind === "margin" && y !== 0) win.push({ q: 1 - pnorm(-mu / sd), y: y > 0 ? 1 : 0 });
    line.push({ q: 1 - pnorm((L - mu) / sd), y: y > L ? 1 : 0 });
  }
  return { rmse: rmse(rs.map((r) => mk.y(r) - muF(r))), ...(mk.kind === "margin" ? { winner: grade(win) } : {}), vsSiteLine: grade(line) };
}
const momNames = (rs) => [...new Set(rs.map((r) => r.name))];
function fitModel(mk, feats) {
  const tr = mk.rows.filter((r) => !r.test), te = mk.rows.filter((r) => r.test), moms = momNames(mk.rows);
  const mean = Object.fromEntries(feats.map((f) => [f, tr.reduce((s, r) => s + r.f[f], 0) / tr.length]));
  const x = (r) => [...moms.map((m) => (r.name === m ? 1 : 0)), ...feats.map((f) => r.f[f] - mean[f])];
  const fit = ols(tr.map(x), tr.map((r) => mk.y(r) - mk.mu(r)));
  const mu = (r) => mk.mu(r) + x(r).reduce((s, v, j) => s + v * fit.beta[j], 0);
  // sd scale per moment from TRAIN residuals relative to the site sd
  const scale = Object.fromEntries(moms.map((m) => { const t = tr.filter((r) => r.name === m); return [m, Math.sqrt(t.reduce((s, r) => s + ((mk.y(r) - mu(r)) / mk.sd(r)) ** 2, 0) / t.length)]; }));
  const sd = (r) => mk.sd(r) * scale[r.name];
  return { feats, intercepts: Object.fromEntries(moms.map((m, i) => [m, +fit.beta[i].toFixed(3)])), beta: Object.fromEntries(feats.map((f, i) => [f, +fit.beta[moms.length + i].toFixed(4)])), tTrain: Object.fromEntries(feats.map((f, i) => [f, +fit.t[moms.length + i].toFixed(2)])), mean: Object.fromEntries(feats.map((f) => [f, +mean[f].toFixed(3)])), sdScale: Object.fromEntries(moms.map((m) => [m, +scale[m].toFixed(3)])), train: gradeAll(tr, mk, mu, sd), test: gradeAll(te, mk, mu, sd) };
}
const out = { updated: new Date().toISOString(), games: G.length, rows: rows.length, testFrom: TEST_FROM, minutesRebuildMAE: +(minErr / minN).toFixed(2), markets: {} };
for (const [k, mk] of Object.entries(markets)) {
  const tr = mk.rows.filter((r) => !r.test), te = mk.rows.filter((r) => r.test);
  const M = { nTrain: tr.length, nTest: te.length, moments: momNames(mk.rows), site: { train: gradeAll(tr, mk, mk.mu, mk.sd), test: gradeAll(te, mk, mk.mu, mk.sd) } };
  M.interceptsOnly = fitModel(mk, []);
  M.single = Object.fromEntries(mk.F.map((f) => { const m = fitModel(mk, [f]); return [f, { beta: m.beta[f], tTrain: m.tTrain[f], trainRmse: m.train.rmse, testRmse: m.test.rmse, test: { brierWin: m.test.winner?.brier, brierLine: m.test.vsSiteLine.brier, c55: m.test.vsSiteLine.c55, c60: m.test.vsSiteLine.c60 } }]; }));
  // combo: chosen on TRAIN only (|t| >= 2.5 in the single fits), then fitted jointly on TRAIN, graded on TEST
  const pick = mk.F.filter((f) => Math.abs(M.single[f].tTrain) >= 2.5);
  M.combo = fitModel(mk, pick);
  out.markets[k] = M;
}
writeJSON(path.join(DATA, "bs7-live-team.json"), out, true);
const brief = Object.fromEntries(Object.entries(out.markets).map(([k, M]) => [k, { n: [M.nTrain, M.nTest], site: { rmse: M.site.test.rmse, win: M.site.test.winner && [M.site.test.winner.brier, M.site.test.winner.c55, M.site.test.winner.c60], line: [M.site.test.vsSiteLine.brier, M.site.test.vsSiteLine.c55, M.site.test.vsSiteLine.c60] }, single: Object.fromEntries(Object.entries(M.single).map(([f, s]) => [f, [s.beta, s.tTrain, s.trainRmse, s.testRmse]])), combo: { pick: M.combo.feats, beta: M.combo.beta, intercepts: M.combo.intercepts, rmse: M.combo.test.rmse, win: M.combo.test.winner && [M.combo.test.winner.brier, M.combo.test.winner.c55, M.combo.test.winner.c60], line: [M.combo.test.vsSiteLine.brier, M.combo.test.vsSiteLine.c55, M.combo.test.vsSiteLine.c60] }, icptOnly: { rmse: M.interceptsOnly.test.rmse, win: M.interceptsOnly.test.winner?.brier, line: M.interceptsOnly.test.vsSiteLine.brier } }]));
console.log("minutes rebuild MAE", out.minutesRebuildMAE, "games", out.games, "rows", out.rows);
console.log(JSON.stringify(brief));
