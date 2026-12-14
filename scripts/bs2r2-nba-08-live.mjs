// BS2R2-NBA-08 (round-2 reviewer 08, LIVE lens, 2026-12-14). Re-grades the live fixes now in public/app.js and the pre-game
// quarter/half total "under-bias" (BS-10) under Doctor Strange: OLDER = this season 2026-10-20..2026-11-30, NEWER = 2026-12-01+.
// The replay below is copied unchanged from scripts/n3-live-apply.mjs (itself from rc-n3-live.mjs), except: player rows are also
// taken at Q4 6:00 (points only) to test the app's use of the Q3 settings for the rest of the game. Its writeJSON was removed.
// Adds: date-clustered bootstrap 95% intervals (seed 20261214, 2000 draws), older/newer split, the app's untested assist
// settings after Q3 (m 1.3, cap 0.95), and the pre-game segment totals check. No network, no odds. Writes
// data/bs2r2-nba-08-live.json.   node scripts/bs2r2-nba-08-live.mjs
// N3-LIVE-APPLY (2026-12-14): checks each live fix from RC-N3 on this season before it goes into public/app.js, and keeps
// only the ones that do not get worse on the NEWER games (December, after anything fitted here). Fits needed here (the
// not-yet-played floor, the overtime factor) use October-November only. bs7 coefficients stay frozen (fitted before
// 2026-03-20). The replay below is copied from scripts/rc-n3-live.mjs. Writes data/n3-live-apply.json.
//   node scripts/n3-live-apply.mjs
// --- copied header of RC-N3 follows ---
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
    for (const [name, P, S0] of [["half", 2, 0], ["Q3", 3, 0], ["Q4 6:00", 4, 360]]) {
      const el = elOf(P, S0), elapsed = el / 2880, [h, a] = scoreAtEl(p.sc, el), T = teamSoFar(p, P, S0);
      const astNow = {}; for (const s of p.shots) if (s[8] && s[10] && s[2] <= P) astNow[s[10]] = (astNow[s[10]] || 0) + 1;
      for (const pl of g.players) {
        if (pl.dnp) continue; const home = pl.t === g.home, s = (home ? pr.H : pr.Aw).pl[pl.id];
        if (!s || s.n < 8 || s.min < 12) continue;
        const c = T[home ? 0 : 1].pl[Number(pl.id)] || { pts: 0, fga: 0, fta: 0, tpa: 0, tpm: 0 }, pa = AST[pl.id];
        prow.push({ gid: g.id, n: pl.n, date: g.date, name, elapsed, rem: 1 - elapsed, myLead: home ? h - a : a - h,
          pre: s.pts, preMin: s.min, sd: Math.sqrt(Math.max(1, s.v - s.pts * s.pts)), preUse: s.use, ppu: s.ppu,
          cur: c.pts, curMin: minAt(st[Number(pl.id)], el), curUse: c.fga + 0.44 * c.fta, fin: pl.pts, finMin: pl.min, pf: pl.pf || 0, st: pl.st,
          preAst: pa && !S0 ? pa.ast : null, curAst: astNow[Number(pl.id)] || 0, finAst: pl.ast });
      }
    }
    // pbp assist rebuild vs box (consistency)
    const tot = {}; for (const s of p.shots) if (s[8] && s[10]) tot[s[10]] = (tot[s[10]] || 0) + 1;
    for (const pl of g.players) if (!pl.dnp && pl.min) { astChk.n++; astChk.err += Math.abs((tot[Number(pl.id)] || 0) - pl.ast); }
  }
  R.update(g, p);
  for (const pl of g.players) { if (pl.dnp || !pl.min) continue; const s = (AST[pl.id] ||= { ast: pl.ast, n: 0 }); s.ast += 0.15 * (pl.ast - s.ast); s.n++; }
}


// ======================================================================= checks
const MK = BT.markets, NEWER = "2026-12-01";
const isNew = (r) => r.date >= NEWER;
const bs7mu = (mk, r, mu, sd, io = false) => { const C = io ? MK[mk].interceptsOnly : MK[mk].combo; return { mu: mu + (C.intercepts[r.name] ?? 0) + (C.feats || []).reduce((s, f) => s + C.beta[f] * (r.f[f] - C.mean[f]), 0), sd: sd * (C.sdScale[r.name] ?? 1) }; };
const SEED = 20261214, B = 2000;
const rng0 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const dayOf = (r) => String(r.date).slice(0, 10);
// date-clustered bootstrap of a ratio sum(num)/sum(den) over days
function bootDays(byDay, seed = SEED) { const ds = Object.values(byDay); if (ds.length < 2) return null; const rnd = rng0(seed), out = [];
  for (let b = 0; b < B; b++) { let nu = 0, de = 0; for (let i = 0; i < ds.length; i++) { const d = ds[Math.floor(rnd() * ds.length)]; nu += d[0]; de += d[1]; } out.push(de ? nu / de : 0); }
  out.sort((x, y) => x - y); return [+out[Math.floor(0.025 * B)].toFixed(5), +out[Math.floor(0.975 * B)].toFixed(5)]; }
function paired(rs, fA, fB, yFn) { const per = {}, byDay = {}; let n = 0, sum = 0;
  for (const r of rs) { const a = fA(r), b = fB(r); if (a == null || b == null) continue; const y = yFn(r), d = (b - y) ** 2 - (a - y) ** 2; (per[r.gid] ||= [0])[0] += d; const k = dayOf(r); (byDay[k] ||= [0, 0])[0] += d; byDay[k][1]++; sum += d; n++; }
  const gs = Object.values(per).map((x) => x[0]), m = sum / Math.max(1, n), G = gs.length, gm = sum / Math.max(1, G);
  const se = G > 1 ? Math.sqrt(gs.reduce((s, x) => s + (x - gm) ** 2, 0) / (G - 1) / G) * G / n : 0;
  const ci = bootDays(byDay); const proven = ci ? ci[1] < 0 : false;
  return { n, games: G, days: Object.keys(byDay).length, diff: +m.toFixed(5), ci95DateBoot: ci, z: se ? +(m / se).toFixed(2) : null, verdict: m <= 0 ? (proven ? "better (CI below 0)" : "not worse, not proven") : "worse" }; }
const both = (rs, fA, fB, yFn) => ({ older: paired(rs.filter((r) => !isNew(r)), fA, fB, yFn), newer: paired(rs.filter(isNew), fA, fB, yFn), season: paired(rs, fA, fB, yFn) });
const main = rows.filter((r) => MAIN.includes(r.name)), nq = rows.filter((r) => r.q && !r.q.live), lq = rows.filter((r) => r.q && r.q.live && r.P === 4);
const out = { updated: new Date().toISOString(), newerFrom: NEWER, season: FROM, games: new Set(rows.map((r) => r.gid)).size, newerGames: new Set(rows.filter(isNew).map((r) => r.gid)).size, checks: {} };
const C = out.checks;
// 1. next-quarter total: frozen bs7 intercepts (the site over-projects the next quarter, most of all Q4: bias -2.2 at Q3)
{ const nqT = nq.filter((r) => r.q.soT <= r.q.tLine), y = (r) => (r.q.tot > r.q.tLine ? 1 : 0), s = (r) => 1 - pnorm((r.q.tLine - r.q.siteT) / r.q.sdT);
  const f = (io) => (r) => { const m = bs7mu("nextQuarterTotal", r, r.q.siteT, r.q.sdT, io); return 1 - pnorm((r.q.tLine - m.mu) / m.sd); };
  C.nextQuarterTotal_intercepts = both(nqT, s, f(true), y); C.nextQuarterTotal_paceShots_qPatT = both(nqT, s, f(false), y);
  C.nextQ4Total_intercepts = both(nqT.filter((r) => r.name === "Q3"), s, f(true), y); }
// 2. live Q4 total: intercepts only (the full bs7 version needs this-quarter free throws, which the live box does not give)
{ const t = lq.filter((r) => r.q.soT <= r.q.tLine), y = (r) => (r.q.tot > r.q.tLine ? 1 : 0), s = (r) => 1 - pnorm((r.q.tLine - r.q.siteT) / r.q.sdT);
  C.liveQ4Total_intercepts = both(t, s, (r) => { const m = bs7mu("liveQuarterTotal", r, r.q.siteT, r.q.sdT, true); return 1 - pnorm((r.q.tLine - m.mu) / m.sd); }, y); }
// 3. game total: shot pace (FGA + 0.44 FTA a minute), points pace and lead terms (bs7 gameTotal combo)
{ const notOver = main.filter((r) => r.tot <= half(r.preT)), y = (r) => (r.ftot > half(r.preT) ? 1 : 0), s = (r) => 1 - pnorm((half(r.preT) - r.siteT) / r.siteTsd);
  C.gameTotal_paceShots = both(notOver, s, (r) => { const m = bs7mu("gameTotal", r, r.siteT, r.siteTsd); return 1 - pnorm((half(r.preT) - m.mu) / m.sd); }, y); }
// 4. overtime chance: the normal-margin chance of a tie is too low (16 OT games vs ~10 said). Factor fitted on Oct-Nov.
{ const rs = main.filter((r) => ["Q3", "Q4 6:00", "Q4 2:00"].includes(r.name)), pot = (r) => pnorm((0.5 - r.siteM) / r.siteSd) - pnorm((-0.5 - r.siteM) / r.siteSd), y = (r) => (r.ot ? 1 : 0);
  const old = rs.filter((r) => !isNew(r)); let best = 1, bb = Infinity; for (let k = 1; k <= 2.51; k += 0.1) { const b = old.reduce((s, r) => s + (Math.min(0.6, k * pot(r)) - y(r)) ** 2, 0); if (b < bb) { bb = b; best = +k.toFixed(1); } }
  C.overtime = { factor: best, sumSaidNewerOld: r3(rs.filter(isNew).reduce((s, r) => s + pot(r), 0)), sumSaidNewerNew: r3(rs.filter(isNew).reduce((s, r) => s + Math.min(0.6, best * pot(r)), 0)), actualNewer: rs.filter((r) => isNew(r) && r.ot).length, ...both(rs, pot, (r) => Math.min(0.6, best * pot(r)), y) }; }
// 5-7. player points / assists at half and after Q3
const SITE = { site: 1, wK: 0.9, wCap: 0.65, c: null, u: 0, m: 1.2, cap: 0.92, z: 0 };
function restMinOf(r, P) {
  const shPre = Math.min(1, r.preMin / 48), shNow = Math.min(1, r.curMin / Math.max(1, r.elapsed * 48)), w = r.curMin > 0 ? Math.min(P.wCap, r.elapsed * P.wK) : 0;
  let m = r.rem * 48 * ((1 - w) * shPre + w * shNow);
  if (r.curMin === 0 && r.elapsed > 0.45) { if (!P.z) return 0; return r.rem * 48 * shPre * P.z; }
  const lead = Math.abs(r.myLead);
  if (P.site) { if (r.name === "half" && lead >= 18) m *= r.preMin >= 30 ? 0.7 : 1.25; if (r.name === "Q3" && lead >= 24) m *= r.preMin >= 26 ? 0.45 : 1.6; }
  else if (lead >= P.L) m *= r.preMin >= 26 ? P.bS : P.bB;
  return m; }
function qPts(r, P) { const line = half(r.pre); if (r.cur > line) return null; const restMin = restMinOf(r, P), y = r.fin > line ? 1 : 0; if (restMin === 0) return { q: 0, y };
  const rate = r.pre / Math.max(1, r.preMin), c = P.c ?? (r.elapsed <= 0.55 ? 0.1 : 0.05), proj = Math.max(r.cur, r.cur + rate * restMin + c * (r.cur - r.pre * r.elapsed));
  const sd = P.m * Math.max(0.6, r.sd * Math.sqrt(Math.max(0.01, restMin / Math.max(1, r.preMin)))); return { q: Math.min(P.cap, Math.max(1 - P.cap, 1 - pnorm((line - proj) / sd))), y }; }
function qAst(r, P) { if (r.preAst == null || r.preAst < 1) return null; const line = half(r.preAst); if (r.curAst > line) return null; const restMin = restMinOf(r, P), y = r.finAst > line ? 1 : 0; if (restMin === 0) return { q: 0, y };
  const frac = Math.sqrt(Math.max(0.01, restMin / Math.max(1, r.preMin))), proj = r.curAst + r.preAst / Math.max(1, r.preMin) * restMin, sd = 1.2 * Math.max(0.35, 1.2 * Math.sqrt(Math.max(0.5, r.preAst)) * frac);
  return { q: Math.min(P.cap, Math.max(1 - P.cap, 1 - pnorm((line - proj) / sd))), y }; }
const pp = (rs, f, A, B) => rs.map((r) => { const a = f(r, A), b = f(r, B); return a && b ? { gid: r.gid, date: r.date, a: a.q, b: b.q, y: a.y } : null; }).filter(Boolean);
const pb = (xs) => ({ older: paired(xs.filter((r) => !isNew(r)), (x) => x.a, (x) => x.b, (x) => x.y), newer: paired(xs.filter(isNew), (x) => x.a, (x) => x.b, (x) => x.y), season: paired(xs, (x) => x.a, (x) => x.b, (x) => x.y) });
// not-used-by-half floor, fitted on Oct-Nov
let Z = 0; { let bb = Infinity; for (const z of [0, 0.1, 0.2, 0.3, 0.4, 0.5]) { const xs = prow.filter((r) => !isNew(r) && (r.name === "half" || r.name === "Q3")).map((r) => qPts(r, { ...SITE, z })).filter(Boolean); const b = xs.reduce((s, x) => s + (x.q - x.y) ** 2, 0); if (b < bb) { bb = b; Z = z; } } }
for (const mom of ["half", "Q3"]) {
  const rs = prow.filter((r) => r.name === mom), comb = { ...BP.byMoment[mom].combo.params, site: 0, z: 0 }, blow = { ...SITE, site: 0, c: mom === "half" ? 0.1 : 0.05, ...BP.byMoment[mom].single.blowout.params };
  C[`props_${mom}_blowoutRule`] = { params: BP.byMoment[mom].single.blowout.params, ...pb(pp(rs, qPts, SITE, blow)) };
  C[`props_${mom}_bs7Combo_pts`] = { params: comb, ...pb(pp(rs, qPts, SITE, comb)) };
  C[`props_${mom}_bs7Combo_ast`] = pb(pp(rs, qAst, SITE, { ...SITE, ...comb, m: 1.2, cap: 0.92 }));
  C[`props_${mom}_notPlayedFloor`] = { z: Z, ...pb(pp(rs, qPts, SITE, { ...SITE, z: Z })) };
  C[`props_${mom}_all`] = pb(pp(rs, qPts, SITE, { ...comb, z: Z }));
}

// ======================================================================= BS2R2-NBA-08 additions
// (a) next-quarter total fix by moment (the app applies the frozen bs7 combo at the end of Q1, the half and Q3)
{ const nqT = nq.filter((r) => r.q.soT <= r.q.tLine), y = (r) => (r.q.tot > r.q.tLine ? 1 : 0), s = (r) => 1 - pnorm((r.q.tLine - r.q.siteT) / r.q.sdT);
  const f = (r) => { const m = bs7mu("nextQuarterTotal", r, r.q.siteT, r.q.sdT, false); return 1 - pnorm((r.q.tLine - m.mu) / m.sd); };
  for (const mom of ["Q1", "half", "Q3"]) C[`nextQuarterTotal_combo_at_${mom}`] = both(nqT.filter((r) => r.name === mom), s, f, y);
  // site next-quarter projection bias (actual - site) by moment, for the record
  C.nextQuarterTotal_siteBias = Object.fromEntries(["Q1", "half", "Q3"].map((mom) => { const xs = nqT.filter((r) => r.name === mom);
    const sp = (a) => { const byDay = {}; for (const r of a) { const k = dayOf(r); (byDay[k] ||= [0, 0])[0] += r.q.tot - r.q.siteT; byDay[k][1]++; } return { n: a.length, mean: +(a.reduce((t, r) => t + r.q.tot - r.q.siteT, 0) / Math.max(1, a.length)).toFixed(3), ci95DateBoot: bootDays(byDay) }; };
    return [mom, { older: sp(xs.filter((r) => !isNew(r))), newer: sp(xs.filter(isNew)) }]; })); }
// (b) the app's assist settings after Q3 differ from what n3-live-apply tested (tested m 1.2 / cap 0.92; app uses p.sM 1.3 / cap 0.95)
function qAstM(r, P) { if (r.preAst == null || r.preAst < 1) return null; const line = half(r.preAst); if (r.curAst > line) return null; const restMin = restMinOf(r, P), y = r.finAst > line ? 1 : 0; if (restMin === 0) return { q: 0, y };
  const frac = Math.sqrt(Math.max(0.01, restMin / Math.max(1, r.preMin))), proj = r.curAst + r.preAst / Math.max(1, r.preMin) * restMin, sd = P.m * Math.max(0.35, 1.2 * Math.sqrt(Math.max(0.5, r.preAst)) * frac);
  return { q: Math.min(P.cap, Math.max(1 - P.cap, 1 - pnorm((line - proj) / sd))), y }; }
for (const mom of ["half", "Q3"]) { const rs = prow.filter((r) => r.name === mom), comb = { ...BP.byMoment[mom].combo.params, site: 0, z: Z };
  C[`props_${mom}_ast_asShippedInApp`] = { params: { m: comb.m, cap: comb.cap, z: Z }, ...pb(pp(rs, qAstM, SITE, comb)) };
  C[`props_${mom}_ast_shipped_vs_tested`] = pb(pp(rs, qAstM, { ...comb, m: 1.2, cap: 0.92 }, comb)); }
// (c) the app keeps the Q3 settings for the rest of the game (elapsed >= 0.7) but they were tested at the end of Q3 only: Q4 6:00 points
{ const rs = prow.filter((r) => r.name === "Q4 6:00"), comb = { ...BP.byMoment.Q3.combo.params, site: 0, z: Z };
  C.props_Q4_6min_pts_Q3settings = { note: "old site approximated without its late blowout branch", ...pb(pp(rs, qPts, SITE, comb)) }; }

// (d) PRE-GAME segment totals (BS-10: "only pre-game 1Q and 1H total under-bias held")
const DATE = Object.fromEntries(G.map(({ g }) => [g.id, g.date]));
const SEGS = [["Q1", [0]], ["Q2", [1]], ["Q3", [2]], ["Q4", [3]], ["H1", [0, 1]], ["H2", [2, 3]], ["FG", [0, 1, 2, 3]]];
const byG = {}; for (const r of pre) if (typeof r.q === "number") (byG[r.gid] ||= [])[r.q] = r;
const segRows = [];
for (const [gid, qs] of Object.entries(byG)) { if (!qs || qs.filter(Boolean).length !== 4) continue; const date = DATE[gid], pt = PRETIP[gid];
  const siteOk = pt && pt.hs && pt.as && (!pt.frozen || pt.frozen <= String(date).replace(" ", "T")), siteT = siteOk ? pt.hs + pt.as : null;
  const fg = { tot: qs.reduce((t, x) => t + x.tot, 0), prT: qs.reduce((t, x) => t + x.prT, 0), flatT: qs.reduce((t, x) => t + x.flatT, 0) };
  for (const [seg, idx] of SEGS) { const tot = idx.reduce((t, i) => t + qs[i].tot, 0), prT = idx.reduce((t, i) => t + qs[i].prT, 0), flatT = idx.reduce((t, i) => t + qs[i].flatT, 0);
    const site = siteT == null ? null : siteT / 4 * idx.reduce((t, i) => t + QF[i], 0);
    segRows.push({ gid, date, seg, tot, proj: { ewmaShares: prT, ewmaFlatQF: flatT, siteRealQF: site }, fg: { tot: fg.tot, proj: { ewmaShares: fg.prT, ewmaFlatQF: fg.flatT, siteRealQF: siteT } } }); } }
const SD = { Q1: 7, Q2: 7, Q3: 7, Q4: 7, H1: 9.5, H2: 9.5, FG: 13.5 };
function segStats(rs, v) { const xs = rs.filter((r) => r.proj[v] != null); if (!xs.length) return { n: 0 };
  const agg = (fn) => { const byDay = {}; let s = 0; for (const r of xs) { const k = dayOf(r), val = fn(r); (byDay[k] ||= [0, 0])[0] += val; byDay[k][1]++; s += val; } return { mean: +(s / xs.length).toFixed(3), ci95DateBoot: bootDays(byDay) }; };
  return { n: xs.length, days: new Set(xs.map(dayOf)).size,
    meanResid: agg((r) => r.tot - r.proj[v]),
    underRateAtHalfLine: agg((r) => (r.tot < half(r.proj[v]) ? 1 : 0)),
    residBeyondGameLevel: agg((r) => (r.tot - r.proj[v]) - (r.proj[v] / r.fg.proj[v]) * (r.fg.tot - r.fg.proj[v])) }; }
const PRE = { criterion: "HOLDS = OLDER (Oct 20-Nov 30) under-rate at the half-point line has date-bootstrap 95% lower bound > 0.5, AND NEWER (Dec 1+) under-rate > 0.5 and mean residual < 0. PROVEN = HOLDS and NEWER lower bound > 0.5. A shift fitted on OLDER only is graded on NEWER (Brier of P(over), site sd).", bySeg: {} };
for (const v of ["ewmaShares", "ewmaFlatQF", "siteRealQF"]) { PRE.bySeg[v] = {};
  for (const [seg] of SEGS) { const rs = segRows.filter((r) => r.seg === seg), O = segStats(rs.filter((r) => !isNew(r)), v), N = segStats(rs.filter(isNew), v);
    const holds = O.n && N.n ? O.underRateAtHalfLine.ci95DateBoot?.[0] > 0.5 && N.underRateAtHalfLine.mean > 0.5 && N.meanResid.mean < 0 : null;
    const proven = holds && N.underRateAtHalfLine.ci95DateBoot?.[0] > 0.5;
    let shift = null; if (O.n && N.n) { const sh = O.meanResid.mean, sd = SD[seg], ys = rs.filter((r) => isNew(r) && r.proj[v] != null);
      shift = { fittedOnOlder: sh, newer: paired(ys, (r) => 1 - pnorm((half(r.proj[v]) - r.proj[v]) / sd), (r) => 1 - pnorm((half(r.proj[v]) - r.proj[v] - sh) / sd), (r) => (r.tot > half(r.proj[v]) ? 1 : 0)) }; }
    PRE.bySeg[v][seg] = { older: O, newer: N, holds, proven, shiftCorrection: shift }; } }
const OUT = { made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-08-live.mjs", olderFrom: FROM, newerFrom: NEWER, seed: SEED, bootDraws: B,
  games: out.games, newerGames: out.newerGames, notPlayedFloorZ_fitOlder: Z, liveChecks: C, pregameSegments: PRE };
writeJSON(path.join(DATA, "bs2r2-nba-08-live.json"), OUT, true);
const sm = (v) => v && v.n != null ? [v.n, v.diff, v.ci95DateBoot, v.verdict] : v;
for (const [k, v] of Object.entries(C)) if (v.older) console.log(k.padEnd(40), JSON.stringify({ o: sm(v.older), nw: sm(v.newer) }));
for (const [v, segs] of Object.entries(PRE.bySeg)) for (const [s, x] of Object.entries(segs)) console.log(v, s, JSON.stringify({ oN: x.older.n, oRes: x.older.meanResid?.mean, oU: x.older.underRateAtHalfLine, nN: x.newer.n, nRes: x.newer.meanResid, nU: x.newer.underRateAtHalfLine, beyond: x.newer.residBeyondGameLevel?.mean, holds: x.holds, proven: x.proven, sh: x.shiftCorrection && sm(x.shiftCorrection.newer) }));
