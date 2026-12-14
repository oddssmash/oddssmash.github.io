// RC-N3: reverse-check of the LIVE in-game and quarter calls on THIS SEASON only (games from 2026-10-20, data/pbp + data/games).
// Replays every game at end of Q1, half, end of Q3, Q4 6:00 and Q4 2:00 (plus the 6:00 / 2:00 marks of Q1-Q3 for the
// live-quarter market) and grades:
//   - the current site formulas (public/app.js liveModel / liveExtras / livePlayerProps / liveMC, re-implemented here),
//   - the bs7 proposals with their FROZEN coefficients from data/bs7-live-team.json and data/bs7-live-props.json
//     (fitted on games before 2026-03-20, so this season is out of sample for them),
//   - the live-lab fitted win formula (data/live-lab.json win.fitted), which the site does not use yet,
//   - the pre-game quarter and half lines (site sd 7 per quarter, 9.5 per half).
// Plus 20 failure hypotheses (section "hyp"). Pre-game strength = walk-forward EWMA (same as live-lab / bs7), because the
// site's own frozen pre-game numbers exist for only part of the season (data/pretip.json; used as a sensitivity check).
// Pure reads, no network, no odds. Writes data/rc-n3-live.json.
//   node scripts/rc-n3-live.mjs
import fs from "node:fs";
import path from "node:path";
import { DATA, writeJSON, readJSON } from "./lib/util.mjs";
import { loadGames, makeRatings, stints, minAt, scoreAtEl, teamSoFar, elOf, pnorm, half, QF, ols, grade, rmse } from "./bs7-live-lib.mjs";

const FROM = "2026-10-20";
const BT = readJSON(path.join(DATA, "bs7-live-team.json")), BP = readJSON(path.join(DATA, "bs7-live-props.json")), LL = readJSON(path.join(DATA, "live-lab.json"));
const PRETIP = readJSON(path.join(DATA, "pretip.json"))?.games || {};
const ABBR = Object.fromEntries((readJSON(path.join(DATA, "teams.json")) || []).map((t) => [String(t.id), t.abbr]));
const ab = (id) => ABBR[id] || id;

const G = loadGames(), R = makeRatings();
const MAIN = ["Q1", "half", "Q3", "Q4 6:00", "Q4 2:00"];
const MOM = [["Q1", 1, 0], ["half", 2, 0], ["Q3", 3, 0], ["Q4 6:00", 4, 360], ["Q4 2:00", 4, 120],
  ["Q1 6:00", 1, 360], ["Q1 2:00", 1, 120], ["Q2 6:00", 2, 360], ["Q2 2:00", 2, 120], ["Q3 6:00", 3, 360], ["Q3 2:00", 3, 120]];
const r3 = (x) => (x == null || !Number.isFinite(x) ? x : +x.toFixed(3));

// ---------- liveMC replica (public/app.js liveMC), 10,000 runs, same seed ----------
function liveMC(gid, per, secLeft, hs, as, lsH, lsA, M) {
  const clk = secLeft / 60, remMin = Math.max(0.01, (per <= 4 ? (4 - per) * 12 : 0) + clk);
  const rH = Math.max(0, (M.projH - hs) / remMin), rA = Math.max(0, (M.projA - as) / remMin);
  const qH = lsH[per - 1] ?? null, qA = lsA[per - 1] ?? null, firstHalf = per <= 2;
  let seed = (Number(gid) || 7) ^ (hs * 131 + as * 17 + Math.round(clk * 60) + per * 7919);
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const nrm = () => { let u = 0, v = 0; while (!u) u = rnd(); v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const qf = (p) => (p <= 4 ? QF[p - 1] : 1), W = clk * qf(per) + [1, 2, 3, 4].filter((p) => p > per).reduce((t, p) => t + 12 * qf(p), 0), wS = remMin / Math.max(0.01, W);
  const lateSd = per <= 4 ? 7.4 * Math.sqrt(Math.max(0, 1 - remMin / 36)) : 7.4;
  const N = 10000; let homeWin = 0, ot = 0, qHw = 0, qAw = 0; const tot = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const pace = 1 + nrm() * 0.06 * Math.sqrt(remMin / 48); let h = hs, a = as;
    const late = nrm() * lateSd / 2 / Math.max(0.01, remMin);
    const seg = (mins, p) => { const f = p <= 4 ? qf(p) * wS : 1, eh = (rH * f + late) * mins * pace, ea = (rA * f + late) * mins * pace, sdv = 1.62 * Math.sqrt(mins); return [Math.max(0, Math.round(eh + nrm() * sdv)), Math.max(0, Math.round(ea + nrm() * sdv))]; };
    let [dh, da] = seg(clk, per); h += dh; a += da; const qh = dh, qa = da;
    for (let p = per + 1; p <= 4; p++) { [dh, da] = seg(12, p); h += dh; a += da; }
    let guard = 0; while (h === a && guard++ < 4) { ot++; [dh, da] = seg(5, 5); h += dh; a += da; if (h === a) h += rnd() < M.pHome ? 1 : 0, a += h === a ? 1 : 0; }
    if ((qH ?? 0) + qh > (qA ?? 0) + qa) qHw++; else if ((qH ?? 0) + qh < (qA ?? 0) + qa) qAw++;
    tot[i] = h + a; if (h > a) homeWin++;
  }
  return { pHome: homeWin / N, pOT: ot / N, qHome: qHw + qAw ? qHw / (qHw + qAw) : 0.5, over: (line) => { let c = 0; for (let i = 0; i < N; i++) if (tot[i] > line) c++; return c / N; } };
}

// ---------- replay ----------
const rows = [], prow = [], pre = [], AST = {}; let astChk = { n: 0, err: 0 };
for (const { p, g } of G) {
  const pr = R.pre(g);
  const season = g.date >= FROM;
  if (pr.ready && season) {
    const st = stints(p), { preM, preT } = pr, preH = (preT + preM) / 2, preA = preT - preH;
    const ot = p.q[0].length > 4, fm = g.hs - g.as, ftot = g.hs + g.as;
    // pre-game quarter projection (proxy of the model's quarter shares): each team's quarter-scoring EWMA shares x its projected points
    const shH = [0, 1, 2, 3].map((q) => (pr.H.qf[q] + pr.Aw.qa[q]) / 2), shA = [0, 1, 2, 3].map((q) => (pr.Aw.qf[q] + pr.H.qa[q]) / 2);
    const sH = shH.reduce((a, b) => a + b, 0), sA = shA.reduce((a, b) => a + b, 0);
    const qPH = shH.map((x) => preH * x / sH), qPA = shA.map((x) => preA * x / sA);
    const tLine = (q) => half(qPH[q] + qPA[q]);
    const pt = PRETIP[g.id];
    for (let q = 0; q < 4; q++) pre.push({ gid: g.id, q, mH: p.q[0][q] - p.q[1][q], tot: p.q[0][q] + p.q[1][q], prM: qPH[q] - qPA[q], prT: qPH[q] + qPA[q], flatM: preM / 4, flatT: preT / 4 * QF[q] });
    pre.push({ gid: g.id, q: "H1", mH: p.q[0][0] + p.q[0][1] - p.q[1][0] - p.q[1][1], tot: p.q[0][0] + p.q[0][1] + p.q[1][0] + p.q[1][1], prM: qPH[0] + qPH[1] - qPA[0] - qPA[1], prT: qPH[0] + qPH[1] + qPA[0] + qPA[1], flatM: preM / 2, flatT: preT / 4 * (QF[0] + QF[1]) });
    pre.push({ gid: g.id, q: "H2", mH: p.q[0][2] + p.q[0][3] - p.q[1][2] - p.q[1][3], tot: p.q[0][2] + p.q[0][3] + p.q[1][2] + p.q[1][3], prM: qPH[2] + qPH[3] - qPA[2] - qPA[3], prT: qPH[2] + qPH[3] + qPA[2] + qPA[3], flatM: preM / 2, flatT: preT / 4 * (QF[2] + QF[3]) });
    const starters = [0, 1].map((s) => g.players.filter((x) => x.st && !x.dnp && x.t === (s ? g.away : g.home)));
    for (const [name, P, S] of MOM) {
      const el = elOf(P, S), elapsed = el / 2880, rem = 1 - elapsed;
      const [h, a] = scoreAtEl(p.sc, el), lead = h - a, tot = h + a;
      const [h4, a4] = scoreAtEl(p.sc, el - 240);
      const T = teamSoFar(p, P, S), [tH, tA] = T;
      const bM = elapsed <= 0.3 ? -0.2 : -0.1, margin = lead + preM * rem + bM * (lead - preM * elapsed), sd = 1.5 + 13.5 * Math.sqrt(rem);
      const closeLate = P >= 4 && Math.abs(lead) <= 6 && rem < 0.15, restTot = preT * rem + (closeLate ? 3 : 0);
      const r = { gid: g.id, date: g.date, home: g.home, away: g.away, ot, name, P, S, rem, lead, tot, preM, preT, fm, ftot, siteM: margin, siteSd: sd, siteT: tot + restTot, siteTsd: Math.sqrt(41 + 305 * rem), restTot, pt: pt ? { preM: pt.hs - pt.as, preT: pt.hs + pt.as } : null };
      const qi = S === 0 ? P : P - 1;
      if (qi <= 3) {
        const sh = S === 0 ? 1 : S / 720, W = QF.slice(qi + 1).reduce((s, x) => s + x, 0) + sh * QF[qi];
        const [h0, a0] = S === 0 ? [h, a] : scoreAtEl(p.sc, (P - 1) * 720);
        const soM = (h - h0) - (a - a0), soT = (h - h0) + (a - a0);
        r.q = { qi, sh, live: S > 0, mar: p.q[0][qi] - p.q[1][qi], tot: p.q[0][qi] + p.q[1][qi], siteM: soM + (margin - lead) * sh * QF[qi] / W, siteT: soT + restTot * sh * QF[qi] / W, sdM: S ? 0.4 + 8.2 * Math.sqrt(sh) : 8.2, sdT: S ? 0.6 + 8.6 * Math.sqrt(sh) : 8.6, soM, soT, tLine: tLine(qi) };
      }
      const exp3 = 0.36, exp2 = 0.53, expF = 0.78;
      const l3 = (t) => 3 * (t.tpm - exp3 * t.tpa), l2 = (t) => 2 * ((t.fgm - t.tpm) - exp2 * (t.fga - t.tpa)), lf = (t) => t.ftm - expF * t.fta;
      const stMin = (s) => starters[s].reduce((acc, x) => { const pp = (s ? pr.Aw : pr.H).pl[x.id]; return acc + (pp ? minAt(st[Number(x.id)], el) - pp.min * elapsed : 0); }, 0);
      r.f = {
        run4: lead - (h4 - a4), luck3: l3(tH) - l3(tA), luck2: l2(tH) - l2(tA), luckFT: lf(tH) - lf(tA), ftaDiff: tH.fta - tA.fta, fgaDiff: tH.fga - tA.fga,
        blow: Math.sign(lead) * Math.max(0, Math.abs(lead) - 15), startMin: stMin(0) - stMin(1),
        qPatM: r.q ? pr.qM[r.q.qi] - preM / 4 : 0, benchQ: r.q && (r.q.qi === 1 || r.q.qi === 3) ? pr.benchRel : 0,
        paceShots: (tH.fga + tA.fga + 0.44 * (tH.fta + tA.fta)) / (el / 60), ptsPace: tot / Math.max(0.02, elapsed) - preT, luckTot: l3(tH) + l3(tA) + l2(tH) + l2(tA) + lf(tH) + lf(tA),
        ftaPer: S ? tH.ftaPer + tA.ftaPer : 0, qPatT: r.q ? pr.qT[r.q.qi] - preT / 4 * QF[r.q.qi] : 0, absLead: Math.abs(lead), close: Math.abs(lead) <= 6 ? 1 : 0,
        threeRate: (tH.tpa + tA.tpa) / Math.max(1, tH.fga + tA.fga),
      };
      if (MAIN.includes(name)) {
        const lsH = p.q[0].slice(0, P), lsA = p.q[1].slice(0, P); // line score so far (current quarter partial)
        if (S) { lsH[P - 1] = h - p.q[0].slice(0, P - 1).reduce((x, y) => x + y, 0); lsA[P - 1] = a - p.q[1].slice(0, P - 1).reduce((x, y) => x + y, 0); }
        const restH = (restTot + (margin - lead)) / 2, mc = liveMC(g.id, P, S, h, a, lsH, lsA, { projH: h + restH, projA: a + (restTot - restH), pHome: 1 - pnorm(-margin / sd) });
        r.mc = { pHome: mc.pHome, pOT: mc.pOT, qHome: mc.qHome, overPre: mc.over(half(preT)) };
      }
      // star foul trouble proxy (final box fouls, hindsight): starters with 5+ fouls per side
      r.pf5 = [0, 1].map((s) => starters[s].filter((x) => (x.pf || 0) >= 5).length);
      rows.push(r);
    }
    // ---------- players at half / after Q3 ----------
    for (const [name, P] of [["half", 2], ["Q3", 3]]) {
      const el = elOf(P, 0), elapsed = el / 2880, [h, a] = scoreAtEl(p.sc, el), T = teamSoFar(p, P, 0);
      const astNow = {}; for (const s of p.shots) if (s[8] && s[10] && s[2] <= P) astNow[s[10]] = (astNow[s[10]] || 0) + 1;
      for (const pl of g.players) {
        if (pl.dnp) continue; const home = pl.t === g.home, s = (home ? pr.H : pr.Aw).pl[pl.id];
        if (!s || s.n < 8 || s.min < 12) continue;
        const c = T[home ? 0 : 1].pl[Number(pl.id)] || { pts: 0, fga: 0, fta: 0, tpa: 0, tpm: 0 }, pa = AST[pl.id];
        prow.push({ gid: g.id, n: pl.n, date: g.date, name, elapsed, rem: 1 - elapsed, myLead: home ? h - a : a - h,
          pre: s.pts, preMin: s.min, sd: Math.sqrt(Math.max(1, s.v - s.pts * s.pts)), preUse: s.use, ppu: s.ppu,
          cur: c.pts, curMin: minAt(st[Number(pl.id)], el), curUse: c.fga + 0.44 * c.fta, fin: pl.pts, finMin: pl.min, pf: pl.pf || 0, st: pl.st,
          preAst: pa ? pa.ast : null, curAst: astNow[Number(pl.id)] || 0, finAst: pl.ast });
      }
    }
    // pbp assist rebuild vs box (consistency)
    const tot = {}; for (const s of p.shots) if (s[8] && s[10]) tot[s[10]] = (tot[s[10]] || 0) + 1;
    for (const pl of g.players) if (!pl.dnp && pl.min) { astChk.n++; astChk.err += Math.abs((tot[Number(pl.id)] || 0) - pl.ast); }
  }
  R.update(g, p);
  for (const pl of g.players) { if (pl.dnp || !pl.min) continue; const s = (AST[pl.id] ||= { ast: pl.ast, n: 0 }); s.ast += 0.15 * (pl.ast - s.ast); s.n++; }
}

// ---------- model variants ----------
const MK = BT.markets;
const bs7mu = (mk, r, siteMu, siteSd) => { const C = MK[mk].combo; const mu = siteMu + (C.intercepts[r.name] ?? 0) + C.feats.reduce((s, f) => s + C.beta[f] * (r.f[f] - C.mean[f]), 0); return { mu, sd: siteSd * (C.sdScale[r.name] ?? 1) }; };
const W = LL.win.fitted;
const llWin = (r) => { const el = 1 - r.rem, m = r.lead + r.preM * r.rem + (el <= 0.3 ? W.carryEarly : W.carryLate) * (r.lead - r.preM * el); return 1 - pnorm(-m / (W.a + W.b * Math.sqrt(r.rem))); };
const g2 = (items) => { const x = grade(items); return { n: x.n, brier: x.brier, hit: r3(items.filter((i) => (i.q >= 0.5) === (i.y === 1)).length / Math.max(1, items.length)), c55: x.c55, c60: x.c60, bands: x.bands }; };
const by = (rs, f) => Object.fromEntries([...new Set(rs.map((r) => r.name))].map((m) => [m, f(rs.filter((r) => r.name === m))]));
const out = { updated: new Date().toISOString(), season: { from: FROM, games: new Set(rows.map((r) => r.gid)).size, rows: rows.length, playerRows: prow.length, otGames: new Set(rows.filter((r) => r.ot).map((r) => r.gid)).size }, notes: [], markets: {}, pregame: {}, props: {}, hyp: {}, misses: {} };
out.notes.push("Pre-game strength is the walk-forward EWMA used by live-lab/bs7 (site's real g.pred is in data/pretip.json for part of the season only: see hyp.H20).",
  "Site quarter projections use QF shares (bs7 convention); the site splits by the model's team quarter shares, not stored historically.",
  "Rebounds: NOT TESTED (data/pbp has no rebounder ids, so rebounds at half / after Q3 cannot be rebuilt).",
  "Foul trouble: no foul time stamps; final-box fouls used only as a hindsight proxy (hyp.H5).",
  "bs7 coefficients are applied frozen from data/bs7-live-team.json / bs7-live-props.json (fitted before 2026-03-20).");

// A. game winner
const main = rows.filter((r) => MAIN.includes(r.name));
const winItems = (rs, f) => rs.map((r) => ({ q: f(r), y: r.fm > 0 ? 1 : 0 }));
const site = (r) => 1 - pnorm(-r.siteM / r.siteSd), bs7W = (r) => { const m = bs7mu("gameMargin", r, r.siteM, r.siteSd); return 1 - pnorm(-m.mu / m.sd); };
out.markets.gameWinner = {
  site: { all: g2(winItems(main, site)), byMoment: by(main, (rs) => g2(winItems(rs, site))) },
  mc: { all: g2(winItems(main, (r) => r.mc.pHome)), byMoment: by(main, (rs) => g2(winItems(rs, (r) => r.mc.pHome))) },
  bs7: { all: g2(winItems(main, bs7W)), byMoment: by(main, (rs) => g2(winItems(rs, bs7W))) },
  liveLabFitted: { params: { a: W.a, b: W.b, bE: W.carryEarly, bL: W.carryLate }, all: g2(winItems(main, llWin)), byMoment: by(main, (rs) => g2(winItems(rs, llWin))) },
  marginRmse: { site: by(main, (rs) => rmse(rs.map((r) => r.fm - r.siteM))), bs7: by(main, (rs) => rmse(rs.map((r) => r.fm - bs7mu("gameMargin", r, r.siteM, r.siteSd).mu))) },
};
// B. game total vs the pre-game line (what the site shows as pOverPre)
const totItems = (rs, f) => rs.map((r) => ({ q: f(r), y: r.ftot > half(r.preT) ? 1 : 0 }));
const siteO = (r) => (r.tot > half(r.preT) ? 1 : 1 - pnorm((half(r.preT) - r.siteT) / r.siteTsd));
const bs7O = (r) => { if (r.tot > half(r.preT)) return 1; const m = bs7mu("gameTotal", r, r.siteT, r.siteTsd); return 1 - pnorm((half(r.preT) - m.mu) / m.sd); };
const notOver = main.filter((r) => r.tot <= half(r.preT));
out.markets.gameTotalVsPregameLine = {
  site: { all: g2(totItems(notOver, siteO)), byMoment: by(notOver, (rs) => g2(totItems(rs, siteO))) },
  mc: { all: g2(totItems(notOver, (r) => r.mc.overPre)), byMoment: by(notOver, (rs) => g2(totItems(rs, (r) => r.mc.overPre))) },
  bs7: { all: g2(totItems(notOver, bs7O)), byMoment: by(notOver, (rs) => g2(totItems(rs, bs7O))) },
  rmse: { site: by(main, (rs) => rmse(rs.map((r) => r.ftot - r.siteT))), bs7: by(main, (rs) => rmse(rs.map((r) => r.ftot - bs7mu("gameTotal", r, r.siteT, r.siteTsd).mu))) },
  bias: by(main, (rs) => r3(rs.reduce((s, r) => s + r.ftot - r.siteT, 0) / rs.length)),
};
// C/D. quarter markets
function qMarket(rs, mkM, mkT) {
  const wq = rs.filter((r) => r.q.mar !== 0), tq = rs.filter((r) => r.q.soT <= r.q.tLine);
  const sW = (r) => 1 - pnorm(-r.q.siteM / r.q.sdM), bW = (r) => { const m = bs7mu(mkM, r, r.q.siteM, r.q.sdM); return 1 - pnorm(-m.mu / m.sd); };
  const sO = (r) => 1 - pnorm((r.q.tLine - r.q.siteT) / r.q.sdT), bO = (r) => { const m = bs7mu(mkT, r, r.q.siteT, r.q.sdT); return 1 - pnorm((r.q.tLine - m.mu) / m.sd); };
  const wi = (f) => (xs) => xs.map((r) => ({ q: f(r), y: r.q.mar > 0 ? 1 : 0 })), ti = (f) => (xs) => xs.map((r) => ({ q: f(r), y: r.q.tot > r.q.tLine ? 1 : 0 }));
  const o = {
    winner: { site: { all: g2(wi(sW)(wq)), byMoment: by(wq, (x) => g2(wi(sW)(x))) }, bs7: { all: g2(wi(bW)(wq)), byMoment: by(wq, (x) => g2(wi(bW)(x))) } },
    totalVsPregameQuarterLine: { site: { all: g2(ti(sO)(tq)), byMoment: by(tq, (x) => g2(ti(sO)(x))) }, bs7: { all: g2(ti(bO)(tq)), byMoment: by(tq, (x) => g2(ti(bO)(x))) } },
    rmse: { siteM: rmse(rs.map((r) => r.q.mar - r.q.siteM)), bs7M: rmse(rs.map((r) => r.q.mar - bs7mu(mkM, r, r.q.siteM, r.q.sdM).mu)), siteT: rmse(rs.map((r) => r.q.tot - r.q.siteT)), bs7T: rmse(rs.map((r) => r.q.tot - bs7mu(mkT, r, r.q.siteT, r.q.sdT).mu)) },
    biasT: by(rs, (x) => r3(x.reduce((s, r) => s + r.q.tot - r.q.siteT, 0) / x.length)),
  };
  const mcR = wq.filter((r) => r.mc && r.q.live);
  if (mcR.length) o.winner.mc = { all: g2(mcR.map((r) => ({ q: r.mc.qHome, y: r.q.mar > 0 ? 1 : 0 }))), byMoment: by(mcR, (x) => g2(x.map((r) => ({ q: r.mc.qHome, y: r.q.mar > 0 ? 1 : 0 })))) };
  return o;
}
out.markets.nextQuarter = qMarket(rows.filter((r) => r.q && !r.q.live), "nextQuarterMargin", "nextQuarterTotal");
out.markets.liveQuarterQ4 = qMarket(rows.filter((r) => r.q && r.q.live && r.P === 4), "liveQuarterMargin", "liveQuarterTotal");
out.markets.liveQuarterAll = qMarket(rows.filter((r) => r.q && r.q.live), "liveQuarterMargin", "liveQuarterTotal");

// E. pre-game quarter and half lines
{
  const sdOf = (k) => (k === "H1" || k === "H2" ? 9.5 : 7);
  const res = {};
  for (const k of [0, 1, 2, 3, "H1", "H2"]) {
    const rs = pre.filter((r) => r.q === k), w = rs.filter((r) => r.mH !== 0);
    const empSd = Math.sqrt(w.reduce((s, r) => s + (r.mH - r.prM) ** 2, 0) / w.length);
    res[typeof k === "number" ? `Q${k + 1}` : k] = { n: rs.length, ties: rs.length - w.length,
      winnerSite: g2(w.map((r) => ({ q: 1 - pnorm(-r.prM / sdOf(k)), y: r.mH > 0 ? 1 : 0 }))), winnerFlatSplit: g2(w.map((r) => ({ q: 1 - pnorm(-r.flatM / sdOf(k)), y: r.mH > 0 ? 1 : 0 }))),
      marginRmse: r3(empSd), siteSd: sdOf(k), totalMae: r3(rs.reduce((s, r) => s + Math.abs(r.tot - r.prT), 0) / rs.length), totalMaeFlatQF: r3(rs.reduce((s, r) => s + Math.abs(r.tot - r.flatT), 0) / rs.length),
      totalBias: r3(rs.reduce((s, r) => s + r.tot - r.prT, 0) / rs.length), overRateAtLine: r3(rs.filter((r) => r.tot > half(r.prT)).length / rs.length) };
  }
  out.pregame = res;
  // quarter shares this season vs site QF
  const g4 = pre.filter((r) => typeof r.q === "number"), totG = {}; for (const r of g4) totG[r.gid] = (totG[r.gid] || 0) + r.tot;
  out.pregame.qfThisSeason = [0, 1, 2, 3].map((q) => r3(g4.filter((r) => r.q === q).reduce((s, r) => s + r.tot / totG[r.gid] * 4, 0) / g4.filter((r) => r.q === q).length));
  out.pregame.qfSite = QF;
}

// F. player props: points (site vs bs7 combo), assists (site vs bs7 minutes model)
const SITE = { site: 1, wK: 0.9, wCap: 0.65, c: null, u: 0, m: 1.2, cap: 0.92 };
function restMinOf(r, P) {
  const shPre = Math.min(1, r.preMin / 48), shNow = Math.min(1, r.curMin / Math.max(1, r.elapsed * 48));
  const w = r.curMin > 0 ? Math.min(P.wCap, r.elapsed * P.wK) : 0;
  let m = r.rem * 48 * ((1 - w) * shPre + w * shNow);
  if (r.curMin === 0 && r.elapsed > 0.45) return 0;
  const lead = Math.abs(r.myLead);
  if (P.site) { if (r.name === "half" && lead >= 18) m *= r.preMin >= 30 ? 0.7 : 1.25; if (r.name === "Q3" && lead >= 24) m *= r.preMin >= 26 ? 0.45 : 1.6; }
  else if (lead >= P.L) m *= r.preMin >= 26 ? P.bS : P.bB;
  return m;
}
function qPts(r, P) {
  const line = half(r.pre); if (r.cur > line) return null;
  const restMin = restMinOf(r, P), y = r.fin > line ? 1 : 0; if (restMin === 0) return { q: 0.08, y, r, restMin, proj: r.cur, zero: 1 };
  const useNow = r.curMin >= 4 ? r.curUse / r.curMin : r.preUse, rate = r.pre / Math.max(1, r.preMin) + P.u * (useNow - r.preUse) * r.ppu;
  const c = P.c ?? (r.elapsed <= 0.55 ? 0.1 : 0.05), proj = Math.max(r.cur, r.cur + rate * restMin + c * (r.cur - r.pre * r.elapsed));
  const sd = P.m * Math.max(0.6, r.sd * Math.sqrt(Math.max(0.01, restMin / Math.max(1, r.preMin))));
  return { q: Math.min(P.cap, Math.max(1 - P.cap, 1 - pnorm((line - proj) / sd))), y, r, restMin, proj };
}
function qAst(r, P) {
  if (r.preAst == null || r.preAst < 1) return null; const line = half(r.preAst); if (r.curAst > line) return null;
  const restMin = restMinOf(r, P), y = r.finAst > line ? 1 : 0; if (restMin === 0) return { q: 0.08, y, r, restMin, proj: r.curAst, zero: 1 };
  const frac = Math.sqrt(Math.max(0.01, restMin / Math.max(1, r.preMin))), proj = r.curAst + r.preAst / Math.max(1, r.preMin) * restMin;
  const sd = 1.2 * Math.max(0.35, 1.2 * Math.sqrt(Math.max(0.5, r.preAst)) * frac);
  return { q: Math.min(P.cap, Math.max(1 - P.cap, 1 - pnorm((line - proj) / sd))), y, r, restMin, proj };
}
const items = (rs, f, P) => rs.map((r) => f(r, P)).filter(Boolean);
for (const mom of ["half", "Q3"]) {
  const rs = prow.filter((r) => r.name === mom), C = { ...BP.byMoment[mom].combo.params, site: 0 };
  const sP = items(rs, qPts, SITE), bP = items(rs, qPts, C), sA = items(rs, qAst, SITE), bA = items(rs, qAst, { ...SITE, ...C, m: 1.2, cap: 0.92 });
  const mae = (it, k) => r3(it.reduce((s, x) => s + Math.abs((k === "a" ? x.r.finAst : x.r.fin) - x.proj), 0) / it.length);
  out.props[mom] = { rows: rs.length, bs7Params: C,
    points: { site: g2(sP), bs7: g2(bP), maeSite: mae(sP), maeBs7: mae(bP), restZero: { n: sP.filter((x) => x.zero).length, wentOver: sP.filter((x) => x.zero && x.y).length } },
    assists: { site: g2(sA), bs7Minutes: g2(bA), maeSite: mae(sA, "a"), maeBs7: mae(bA, "a") },
    rebounds: "not tested (no rebounder ids in data/pbp)" };
}
out.props.assistRebuildMAEvsBox = r3(astChk.err / astChk.n);

// ---------- hypotheses ----------
const H = out.hyp, mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const trailing = (rs, f) => { const it = rs.map((r) => { const q = f(r); const lead = r.lead; return { said: lead > 0 ? 1 - q : q, won: lead > 0 ? (r.fm < 0 ? 1 : 0) : (r.fm > 0 ? 1 : 0) }; }); return { n: it.length, saidTrailWin: r3(mean(it.map((x) => x.said))), actualTrailWin: r3(mean(it.map((x) => x.won))) }; };
// H1 comebacks under-rated (lead 10-19), H2 big leads 20+
for (const [k, lo, hi] of [["H1_lead10to19", 10, 19], ["H2_lead20plus", 20, 99]]) H[k] = Object.fromEntries(MAIN.map((m) => { const rs = main.filter((r) => r.name === m && Math.abs(r.lead) >= lo && Math.abs(r.lead) <= hi); return [m, { site: trailing(rs, site), mc: trailing(rs, (r) => r.mc.pHome), bs7: trailing(rs, bs7W), liveLab: trailing(rs, llWin) }]; }));
// H3 intentional fouling: rest-of-game total residual at Q4 2:00 and 6:00, close vs not (site adds +3 when |lead|<=6, rem<0.15)
H.H3_lateFouling = Object.fromEntries(["Q4 6:00", "Q4 2:00"].map((m) => { const rs = main.filter((r) => r.name === m); const seg = (x) => ({ n: x.length, meanResid: r3(mean(x.map((r) => r.ftot - r.siteT))), meanRestActual: r3(mean(x.map((r) => r.ftot - r.tot))), meanRestSite: r3(mean(x.map((r) => r.restTot))) }); return [m, { close6: seg(rs.filter((r) => Math.abs(r.lead) <= 6)), close3: seg(rs.filter((r) => Math.abs(r.lead) <= 3)), notClose: seg(rs.filter((r) => Math.abs(r.lead) > 6)), notCloseNoOT: seg(rs.filter((r) => Math.abs(r.lead) > 6 && !r.ot)), close6NoOT: seg(rs.filter((r) => Math.abs(r.lead) <= 6 && !r.ot)) }]; }));
// H4 overtime: pOT calibration and total residual in OT games
H.H4_overtime = { otGames: out.season.otGames, games: out.season.games, byMoment: Object.fromEntries(["Q3", "Q4 6:00", "Q4 2:00"].map((m) => { const rs = main.filter((r) => r.name === m); return [m, { sumPotSite: r3(rs.reduce((s, r) => s + pnorm((0.5 - r.siteM) / r.siteSd) - pnorm((-0.5 - r.siteM) / r.siteSd), 0)), sumPotMC: r3(rs.reduce((s, r) => s + r.mc.pOT, 0)), actualOT: rs.filter((r) => r.ot).length, totalResidOT: r3(mean(rs.filter((r) => r.ot).map((r) => r.ftot - r.siteT))), totalResidReg: r3(mean(rs.filter((r) => !r.ot).map((r) => r.ftot - r.siteT))) }]; })) };
// H5 star foul trouble (hindsight proxy): props residual for players who ended with 5+ fouls
H.H5_foulTrouble = Object.fromEntries(["half", "Q3"].map((m) => { const it = items(prow.filter((r) => r.name === m), qPts, SITE); const seg = (x) => ({ n: x.length, said: r3(mean(x.map((i) => i.q))), overRate: r3(mean(x.map((i) => i.y))), resid: r3(mean(x.map((i) => i.r.fin - i.proj))), minResid: r3(mean(x.map((i) => i.r.finMin - i.r.curMin - i.restMin))) }); return [m, { pf5plus: seg(it.filter((i) => i.r.pf >= 5)), pf4: seg(it.filter((i) => i.r.pf === 4)), pf0to3: seg(it.filter((i) => i.r.pf <= 3)) }]; }));
// team-level: starters fouling out (5+) vs game margin residual at half
H.H5_teamStarPf5 = (() => { const rs = main.filter((r) => r.name === "half"); const d = rs.map((r) => ({ x: r.pf5[0] - r.pf5[1], e: r.fm - r.siteM })); const f = ols(d.map((v) => [1, v.x]), d.map((v) => v.e)); return { n: d.length, slopePerStarterPf5: r3(f.beta[1]), t: r3(f.t[1]) }; })();
// H6 starters rest in Q4 blowouts / H18 bench in blowouts (Q3 rows)
const blowSeg = (it, pred) => { const x = it.filter(pred); return { n: x.length, said: r3(mean(x.map((i) => i.q))), overRate: r3(mean(x.map((i) => i.y))), ptsResid: r3(mean(x.map((i) => i.r.fin - i.proj))), minResid: r3(mean(x.map((i) => i.r.finMin - i.r.curMin - i.restMin))) }; };
for (const [k, mom] of [["H6_blowoutHalf", "half"], ["H6_blowoutQ3", "Q3"]]) {
  const rs = prow.filter((r) => r.name === mom), C = { ...BP.byMoment[mom].combo.params, site: 0 }, s = items(rs, qPts, SITE), b = items(rs, qPts, C);
  H[k] = Object.fromEntries([["lead15to23_regular", (i) => Math.abs(i.r.myLead) >= 15 && Math.abs(i.r.myLead) < 24 && i.r.preMin >= 26], ["lead24plus_regular", (i) => Math.abs(i.r.myLead) >= 24 && i.r.preMin >= 26], ["lead15to23_bench", (i) => Math.abs(i.r.myLead) >= 15 && Math.abs(i.r.myLead) < 24 && i.r.preMin < 26], ["lead24plus_bench", (i) => Math.abs(i.r.myLead) >= 24 && i.r.preMin < 26], ["lead18plus_regular30", (i) => Math.abs(i.r.myLead) >= 18 && i.r.preMin >= 30]].map(([lab, f]) => [lab, { site: blowSeg(s, f), bs7: blowSeg(b, f) }]));
}
// H7 team Q4 collapses: per-team Q4 margin residual (vs site next-quarter mean at Q3), split-half reliability
{
  const rs = rows.filter((r) => r.name === "Q3"), T = {};
  rs.forEach((r) => { const e = r.q.mar - r.q.siteM; for (const [t, s] of [[r.home, 1], [r.away, -1]]) (T[t] ||= []).push(s * e); });
  const teams = Object.keys(T).filter((t) => T[t].length >= 8), odd = teams.map((t) => mean(T[t].filter((_, i) => i % 2 === 0))), even = teams.map((t) => mean(T[t].filter((_, i) => i % 2 === 1)));
  const corr = (a, b) => { const ma = mean(a), mb = mean(b); let n = 0, da = 0, db = 0; for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return n / Math.sqrt(da * db); };
  const list = teams.map((t) => ({ t: ab(t), n: T[t].length, q4resid: r3(mean(T[t])) })).sort((a, b) => a.q4resid - b.q4resid);
  H.H7_teamQ4 = { teams: teams.length, splitHalfCorr: r3(corr(odd, even)), worst5: list.slice(0, 5), best5: list.slice(-5), sdOfTeamMeans: r3(Math.sqrt(mean(list.map((x) => x.q4resid ** 2)))), noiseSdExpected: r3(rmse(rs.map((r) => r.q.mar - r.q.siteM)) / Math.sqrt(mean(teams.map((t) => T[t].length)))) };
}
// slope tests on this season (residual vs site, per-moment dummies + feature)
const slope = (rs, yFn, feat) => { const moms = [...new Set(rs.map((r) => r.name))]; const X = rs.map((r) => [...moms.map((m) => (r.name === m ? 1 : 0)), r.f[feat]]); const f = ols(X, rs.map(yFn)); const k = moms.length; return { n: rs.length, beta: r3(f.beta[k]), t: r3(f.t[k]) }; };
const nq = rows.filter((r) => r.q && !r.q.live), lq = rows.filter((r) => r.q && r.q.live);
const bs7b = (mk, f) => MK[mk].combo.beta[f] ?? null;
H.H8_paceAfterHalf = { halfOnly_ptsPace_gameTotal: slope(main.filter((r) => r.name === "half"), (r) => r.ftot - r.siteT, "ptsPace"), halfOnly_paceShots_gameTotal: slope(main.filter((r) => r.name === "half"), (r) => r.ftot - r.siteT, "paceShots"), gameTotal_paceShots_allMain: { ...slope(main, (r) => r.ftot - r.siteT, "paceShots"), bs7beta: bs7b("gameTotal", "paceShots") }, gameTotal_ptsPace_allMain: { ...slope(main, (r) => r.ftot - r.siteT, "ptsPace"), bs7beta: bs7b("gameTotal", "ptsPace") }, gameTotal_absLead: { ...slope(main, (r) => r.ftot - r.siteT, "absLead"), bs7beta: bs7b("gameTotal", "absLead") } };
H.H9_luck3_gameMargin = { ...slope(main, (r) => r.fm - r.siteM, "luck3"), bs7beta: bs7b("gameMargin", "luck3") };
H.H9b_luck2_gameMargin = { ...slope(main, (r) => r.fm - r.siteM, "luck2"), bs7beta: bs7b("gameMargin", "luck2") };
H.H9c_blow_gameMargin = { ...slope(main, (r) => r.fm - r.siteM, "blow"), bs7beta: bs7b("gameMargin", "blow") };
H.H9d_startMin_gameMargin = { ...slope(main, (r) => r.fm - r.siteM, "startMin"), bs7beta: bs7b("gameMargin", "startMin") };
H.H10_ftaPer_liveQuarterTotal = { ...slope(lq, (r) => r.q.tot - r.q.siteT, "ftaPer"), bs7beta: bs7b("liveQuarterTotal", "ftaPer") };
H.H10b_close_liveQuarterTotal = { ...slope(lq, (r) => r.q.tot - r.q.siteT, "close"), bs7beta: bs7b("liveQuarterTotal", "close") };
H.H10c_paceShots_liveQuarterTotal = { ...slope(lq, (r) => r.q.tot - r.q.siteT, "paceShots"), bs7beta: bs7b("liveQuarterTotal", "paceShots") };
H.H11_paceShots_nextQuarterTotal = { ...slope(nq, (r) => r.q.tot - r.q.siteT, "paceShots"), bs7beta: bs7b("nextQuarterTotal", "paceShots") };
H.H11b_qPatT_nextQuarterTotal = { ...slope(nq, (r) => r.q.tot - r.q.siteT, "qPatT"), bs7beta: bs7b("nextQuarterTotal", "qPatT") };
H.H12_startMin_nextQuarterMargin = { ...slope(nq, (r) => r.q.mar - r.q.siteM, "startMin"), bs7beta: bs7b("nextQuarterMargin", "startMin") };
H.H12b_benchQ_nextQuarterMargin = { ...slope(nq, (r) => r.q.mar - r.q.siteM, "benchQ"), bs7beta: bs7b("nextQuarterMargin", "benchQ") };
H.H13_quarterShares = { thisSeason: out.pregame.qfThisSeason, site: QF };
// H14 early-season drift and home bias
H.H14_drift = Object.fromEntries([["oct_nov", (r) => r.date < "2026-12-01"], ["dec", (r) => r.date >= "2026-12-01"]].map(([k, f]) => { const rs = main.filter(f); return [k, { n: rs.length, brierSite: g2(winItems(rs, site)).brier, homeMarginBias: r3(mean(rs.map((r) => r.fm - r.siteM))), totalBias: r3(mean(rs.map((r) => r.ftot - r.siteT))) }]; }));
H.H14_homeMarginBiasByMoment = by(main, (rs) => r3(mean(rs.map((r) => r.fm - r.siteM))));
H.H15_run4_nextQuarterMargin = slope(nq, (r) => r.q.mar - r.q.siteM, "run4");
H.H15b_run4_gameMargin = slope(main, (r) => r.fm - r.siteM, "run4");
// H16 clutch calibration at Q4 2:00
H.H16_clutch = Object.fromEntries([["lead0to3", 0, 3], ["lead4to6", 4, 6], ["lead7to10", 7, 10]].map(([k, lo, hi]) => { const rs = main.filter((r) => r.name === "Q4 2:00" && Math.abs(r.lead) >= lo && Math.abs(r.lead) <= hi); return [k, { site: g2(winItems(rs, site)), mc: g2(winItems(rs, (r) => r.mc.pHome)), bs7: g2(winItems(rs, bs7W)), liveLab: g2(winItems(rs, llWin)) }]; }));
// H17 blowout totals (absLead >= 20) residual
H.H17_blowoutTotal = by(main, (rs) => ({ n: rs.filter((r) => Math.abs(r.lead) >= 20).length, resid: r3(mean(rs.filter((r) => Math.abs(r.lead) >= 20).map((r) => r.ftot - r.siteT))), residOthers: r3(mean(rs.filter((r) => Math.abs(r.lead) < 20).map((r) => r.ftot - r.siteT))) }));
// H19 prop calibration by line size
H.H19_propsByLine = Object.fromEntries(["half", "Q3"].map((m) => { const it = items(prow.filter((r) => r.name === m), qPts, SITE); const seg = (f) => { const x = it.filter(f); return { n: x.length, said: r3(mean(x.map((i) => i.q))), overRate: r3(mean(x.map((i) => i.y))), brier: g2(x).brier }; }; return [m, { lineUnder8: seg((i) => i.r.pre < 8), line8to15: seg((i) => i.r.pre >= 8 && i.r.pre < 15), line15to22: seg((i) => i.r.pre >= 15 && i.r.pre < 22), line22plus: seg((i) => i.r.pre >= 22) }]; }));
// H20 real site pre-game numbers (pretip) vs EWMA proxy for the live win chance
{
  const rs = main.filter((r) => r.pt), siteReal = (r) => { const el = 1 - r.rem, bM = el <= 0.3 ? -0.2 : -0.1, m = r.lead + r.pt.preM * r.rem + bM * (r.lead - r.pt.preM * el); return 1 - pnorm(-m / r.siteSd); };
  H.H20_pretipVsEwma = { n: rs.length, games: new Set(rs.map((r) => r.gid)).size, brierEwma: g2(winItems(rs, site)).brier, brierPretip: g2(winItems(rs, siteReal)).brier, byMoment: by(rs, (x) => ({ ewma: g2(winItems(x, site)).brier, pretip: g2(winItems(x, siteReal)).brier })), totalRmseEwma: rmse(rs.map((r) => r.ftot - r.siteT)), totalRmsePretip: rmse(rs.map((r) => r.ftot - (r.siteT + (r.pt.preT - r.preT) * r.rem))), meanAbsPreMDiff: r3(mean(rs.map((r) => Math.abs(r.pt.preM - r.preM)))), meanAbsPreTDiff: r3(mean(rs.map((r) => Math.abs(r.pt.preT - r.preT)))), totalBiasEwma: r3(mean(rs.map((r) => r.ftot - r.siteT))), totalBiasPretip: r3(mean(rs.map((r) => r.ftot - r.siteT - (r.pt.preT - r.preT) * r.rem))) };
}
// H21 "not played by half -> out" rule and restMin=0 rows
H.H21_restZero = Object.fromEntries(["half", "Q3"].map((m) => [m, out.props[m].points.restZero]));

// ---------- biggest misses ----------
const conf = (q) => Math.max(q, 1 - q);
const why = (r) => { const t = []; if (r.ot) t.push("overtime"); const trail = r.lead > 0 ? -1 : 1; if (Math.sign(r.fm) !== Math.sign(r.lead) && r.lead !== 0) t.push(`comeback from ${Math.abs(r.lead)} down`); if (Math.abs(r.f.luck3) >= 6) t.push(`3PT luck so far ${r.f.luck3 > 0 ? "home" : "away"} +${Math.abs(r.f.luck3).toFixed(1)}`); if (r.pf5[0] + r.pf5[1]) t.push(`starters with 5+ fouls: home ${r.pf5[0]}, away ${r.pf5[1]}`); void trail; return t; };
out.misses.gameWinner = main.filter((r) => (site(r) >= 0.5) !== (r.fm > 0)).sort((a, b) => conf(site(b)) - conf(site(a))).slice(0, 12).map((r) => ({ gid: r.gid, date: r.date.slice(0, 10), game: `${ab(r.away)}@${ab(r.home)}`, moment: r.name, lead: r.lead, siteHome: r3(site(r)), mcHome: r3(r.mc.pHome), bs7Home: r3(bs7W(r)), final: r.fm, cause: why(r) }));
out.misses.nextQuarter = rows.filter((r) => r.q && !r.q.live && r.q.mar !== 0).map((r) => ({ r, q: 1 - pnorm(-r.q.siteM / r.q.sdM) })).filter((x) => (x.q >= 0.5) !== (x.r.q.mar > 0)).sort((a, b) => conf(b.q) - conf(a.q)).slice(0, 5).map(({ r, q }) => ({ gid: r.gid, game: `${ab(r.away)}@${ab(r.home)}`, quarter: r.q.qi + 1, leadBefore: r.lead, siteHome: r3(q), qMargin: r.q.mar }));
out.misses.props = ["half", "Q3"].flatMap((m) => items(prow.filter((r) => r.name === m), qPts, SITE).filter((i) => (i.q >= 0.5) !== (i.y === 1)).sort((a, b) => conf(b.q) - conf(a.q)).slice(0, 6).map((i) => ({ moment: m, gid: i.r.gid, player: i.r.n, line: half(i.r.pre), cur: i.r.cur, proj: r3(i.proj), pOver: r3(i.q), fin: i.r.fin, myLead: i.r.myLead, curMin: r3(i.r.curMin), finMin: i.r.finMin, pf: i.r.pf })));

// ---------- paired Brier differences (proposal minus site; negative = proposal better), SE clustered by game ----------
function paired(rs, fA, fB, yFn) {
  const per = {}; let n = 0, sum = 0;
  for (const r of rs) { const a = fA(r), b = fB(r); if (a == null || b == null) continue; const y = yFn(r), d = (b - y) ** 2 - (a - y) ** 2; (per[r.gid] ||= [0])[0] += d; sum += d; n++; }
  const gs = Object.values(per).map((x) => x[0]), m = sum / n, G = gs.length, gm = sum / G;
  const se = Math.sqrt(gs.reduce((s, x) => s + (x - gm) ** 2, 0) / (G - 1) / G) * G / n;
  return { n, games: G, diff: +m.toFixed(5), se: +se.toFixed(5), z: +(m / se).toFixed(2) };
}
const yW = (r) => (r.fm > 0 ? 1 : 0), yT = (r) => (r.ftot > half(r.preT) ? 1 : 0);
const nqW = nq.filter((r) => r.q.mar !== 0), nqT = nq.filter((r) => r.q.soT <= r.q.tLine), q4 = lq.filter((r) => r.P === 4), q4W = q4.filter((r) => r.q.mar !== 0), q4T = q4.filter((r) => r.q.soT <= r.q.tLine);
const qW = (mk) => (r) => { const m = bs7mu(mk, r, r.q.siteM, r.q.sdM); return 1 - pnorm(-m.mu / m.sd); }, qO = (mk) => (r) => { const m = bs7mu(mk, r, r.q.siteT, r.q.sdT); return 1 - pnorm((r.q.tLine - m.mu) / m.sd); };
const sQW = (r) => 1 - pnorm(-r.q.siteM / r.q.sdM), sQO = (r) => 1 - pnorm((r.q.tLine - r.q.siteT) / r.q.sdT);
const pp = (mom, f, P) => prow.filter((r) => r.name === mom).map((r) => { const a = f(r, SITE), b = f(r, P); return a && b ? { gid: r.gid, a: a.q, b: b.q, y: a.y } : null; }).filter(Boolean);
out.paired = {
  gameWinner_bs7: paired(main, site, bs7W, yW), gameWinner_liveLab: paired(main, site, llWin, yW), gameWinner_mc: paired(main, site, (r) => r.mc.pHome, yW),
  gameWinner_bs7_byMoment: by(main, (rs) => paired(rs, site, bs7W, yW)), gameWinner_liveLab_byMoment: by(main, (rs) => paired(rs, site, llWin, yW)),
  gameTotal_bs7: paired(notOver, siteO, bs7O, yT), gameTotal_bs7_byMoment: by(notOver, (rs) => paired(rs, siteO, bs7O, yT)),
  nextQWinner_bs7: paired(nqW, sQW, qW("nextQuarterMargin"), (r) => (r.q.mar > 0 ? 1 : 0)), nextQTotal_bs7: paired(nqT, sQO, qO("nextQuarterTotal"), (r) => (r.q.tot > r.q.tLine ? 1 : 0)),
  nextQTotal_bs7_byMoment: by(nqT, (rs) => paired(rs, sQO, qO("nextQuarterTotal"), (r) => (r.q.tot > r.q.tLine ? 1 : 0))),
  liveQ4Winner_bs7: paired(q4W, sQW, qW("liveQuarterMargin"), (r) => (r.q.mar > 0 ? 1 : 0)), liveQ4Total_bs7: paired(q4T, sQO, qO("liveQuarterTotal"), (r) => (r.q.tot > r.q.tLine ? 1 : 0)),
  liveQ4Winner_mc: paired(q4W.filter((r) => r.mc), sQW, (r) => r.mc.qHome, (r) => (r.q.mar > 0 ? 1 : 0)),
};
// is the bs7 next-quarter / game total gain only a bias shift? frozen bs7 intercepts-only fit (no features)
{
  const io = (mk, r, mu, sd) => { const C = MK[mk].interceptsOnly; return { mu: mu + (C.intercepts[r.name] ?? 0), sd: sd * (C.sdScale[r.name] ?? 1) }; };
  out.paired.nextQTotal_bs7InterceptsOnly = paired(nqT, sQO, (r) => { const m = io("nextQuarterTotal", r, r.q.siteT, r.q.sdT); return 1 - pnorm((r.q.tLine - m.mu) / m.sd); }, (r) => (r.q.tot > r.q.tLine ? 1 : 0));
  out.paired.gameTotal_bs7InterceptsOnly = paired(notOver, siteO, (r) => { if (r.tot > half(r.preT)) return 1; const m = io("gameTotal", r, r.siteT, r.siteTsd); return 1 - pnorm((half(r.preT) - m.mu) / m.sd); }, yT);
  // Q4 projected from Q3 with this season's quarter share (Q4 0.971 vs site 0.957 is NOT the issue: see biasT); site Q4 next-quarter bias:
  out.paired.nextQ4Total_bs7 = paired(nqT.filter((r) => r.name === "Q3"), sQO, qO("nextQuarterTotal"), (r) => (r.q.tot > r.q.tLine ? 1 : 0));
  // H20 paired: live win chance from the site's real frozen pre-game numbers (pretip) minus EWMA proxy
  const real = (r) => { const el = 1 - r.rem, bM = el <= 0.3 ? -0.2 : -0.1, m = r.lead + r.pt.preM * r.rem + bM * (r.lead - r.pt.preM * el); return 1 - pnorm(-m / r.siteSd); };
  out.paired.H20_pretipMinusEwma = paired(main.filter((r) => r.pt), site, real, yW);
}
for (const mom of ["half", "Q3"]) {
  const C = { ...BP.byMoment[mom].combo.params, site: 0 };
  const P1 = pp(mom, qPts, C), P2 = pp(mom, qAst, { ...SITE, ...C, m: 1.2, cap: 0.92 });
  out.paired[`props_pts_${mom}`] = paired(P1.map((x, i) => ({ ...x, i })), (x) => x.a, (x) => x.b, (x) => x.y);
  out.paired[`props_ast_${mom}`] = paired(P2.map((x, i) => ({ ...x, i })), (x) => x.a, (x) => x.b, (x) => x.y);
  // blowout rule alone (bs7 single "blowout" params) on top of the site formula
  const B = { ...SITE, c: mom === "half" ? 0.1 : 0.05, site: 0, ...BP.byMoment[mom].single.blowout.params };
  out.paired[`props_pts_${mom}_blowoutOnly`] = { params: BP.byMoment[mom].single.blowout.params, ...paired(pp(mom, qPts, B), (x) => x.a, (x) => x.b, (x) => x.y) };
}
writeJSON(path.join(DATA, "rc-n3-live.json"), out, true);
console.log(JSON.stringify(out.paired));
const s = (x) => x && [x.n, x.brier, x.hit];
console.log(JSON.stringify({ season: out.season,
  gameWinner: Object.fromEntries(["site", "mc", "bs7", "liveLabFitted"].map((k) => [k, s(out.markets.gameWinner[k].all)])),
  gameTotal: Object.fromEntries(["site", "mc", "bs7"].map((k) => [k, s(out.markets.gameTotalVsPregameLine[k].all)])),
  nextQ: { w: [s(out.markets.nextQuarter.winner.site.all), s(out.markets.nextQuarter.winner.bs7.all)], t: [s(out.markets.nextQuarter.totalVsPregameQuarterLine.site.all), s(out.markets.nextQuarter.totalVsPregameQuarterLine.bs7.all)] },
  liveQ4: { w: [s(out.markets.liveQuarterQ4.winner.site.all), s(out.markets.liveQuarterQ4.winner.bs7.all), s(out.markets.liveQuarterQ4.winner.mc?.all)], t: [s(out.markets.liveQuarterQ4.totalVsPregameQuarterLine.site.all), s(out.markets.liveQuarterQ4.totalVsPregameQuarterLine.bs7.all)] },
  props: Object.fromEntries(["half", "Q3"].map((m) => [m, { pts: [s(out.props[m].points.site), s(out.props[m].points.bs7)], ast: [s(out.props[m].assists.site), s(out.props[m].assists.bs7Minutes)] }])) }));
