// LIVE LAB: tests the in-game formulas on every stored game with play-by-play (data/pbp + data/games).
// Each game is replayed at five moments (end of Q1, half, end of Q3, 6:00 and 2:00 left in Q4) and the live formulas
// are graded against what really happened. Settings are chosen on the older 60% of games and judged on the newer 40%.
// No odds are used. Writes data/live-lab.json; the website's live engine (public/app.js liveModel / liveMC) uses the
// fitted numbers.
//
//   node scripts/live-lab.mjs
import fs from "node:fs";
import path from "node:path";
import { DATA, writeJSON } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

const pnorm = (z) => phi(z);
const G = [];
for (const f of fs.readdirSync(path.join(DATA, "pbp"))) {
  let p, g; try { p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", f), "utf8")); g = JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { continue; }
  if (p.np || p.gap || !g.completed || !(g.stype === 2 || g.stype === 3) || !p.sc?.length || !p.q?.[0]?.length) continue;
  G.push({ p, g });
}
G.sort((a, b) => a.g.date.localeCompare(b.g.date));

// walk-forward pre-game projection: each team's recent points for / against (EWMA), home edge
const TS = {}, LG = { pts: 113 }, HOME = 1.4, A = 0.1;
const ts = (t) => (TS[t] ||= { f: LG.pts, a: LG.pts, n: 0, pl: {} });
const rows = [], prow = [];
const MOM = [["Q1", 1, 0], ["half", 2, 0], ["Q3", 3, 0], ["Q4 6:00", 4, 360], ["Q4 2:00", 4, 120]];
const scoreAt = (sc, per, sec) => { let h = 0, a = 0; for (const r of sc) { if (r[0] < per || (r[0] === per && r[1] >= sec)) { h = r[2]; a = r[3]; } else break; } return [h, a]; };
for (const { p, g } of G) {
  const H = ts(g.home), Aw = ts(g.away), ready = H.n >= 5 && Aw.n >= 5;
  const preH = (H.f + Aw.a) / 2 + HOME, preA = (Aw.f + H.a) / 2 - HOME, preM = preH - preA, preT = preH + preA;
  const fm = g.hs - g.as, qh = p.q[0], qa = p.q[1];
  if (ready) {
    for (const [name, per, sec] of MOM) {
      const [h, a] = sec ? scoreAt(p.sc, per, sec) : [qh.slice(0, per).reduce((x, y) => x + y, 0), qa.slice(0, per).reduce((x, y) => x + y, 0)];
      const rem = per <= 4 ? ((4 - per) * 720 + sec) / 2880 : 0;
      const r = { date: g.date, name, rem, lead: h - a, tot: h + a, preM, preT, fm, ft: g.hs + g.as };
      // next quarter (for end-of-quarter moments)
      if (!sec && per < 4) { r.nqM = qh[per] - qa[per]; r.nqT = qh[per] + qa[per]; r.nq = per + 1; }
      rows.push(r);
    }
    // halftime player points (shots + free throws in periods 1-2) vs final
    const half = {}; for (const s of p.shots) if (s[2] <= 2 && s[8]) half[s[0]] = (half[s[0]] || 0) + s[7];
    for (const f of p.ft) if (f[2] <= 2 && f[4]) half[f[0]] = (half[f[0]] || 0) + 1;
    const leadH = qh[0] + qh[1] - qa[0] - qa[1];
    for (const pl of g.players) { if (pl.dnp) continue; const st = (pl.t === g.home ? H : Aw).pl[pl.id]; if (!st || st.n < 8 || st.min < 12) continue;
      prow.push({ date: g.date, pre: st.pts, min: st.min, sd: Math.sqrt(Math.max(1, st.v - st.pts * st.pts)), h1: half[pl.id] || 0, fin: pl.pts, myLead: pl.t === g.home ? leadH : -leadH, star: st.min >= 30 }); }
  }
  // update
  const up = (T, f, a) => { T.f += A * (f - T.f); T.a += A * (a - T.a); T.n++; };
  up(H, g.hs, g.as); up(Aw, g.as, g.hs); LG.pts += 0.02 * ((g.hs + g.as) / 2 - LG.pts);
  for (const pl of g.players) { if (pl.dnp || !pl.min) continue; const T = pl.t === g.home ? H : Aw; const s = (T.pl[pl.id] ||= { pts: pl.pts, min: pl.min, v: pl.pts * pl.pts, n: 0 }); s.pts += 0.15 * (pl.pts - s.pts); s.min += 0.15 * (pl.min - s.min); s.v += 0.15 * (pl.pts * pl.pts - s.v); s.n++; }
}
const cut = rows[Math.floor(rows.length * 0.6)].date, pcut = prow[Math.floor(prow.length * 0.6)].date;
const fit = rows.filter((r) => r.date < cut), test = rows.filter((r) => r.date >= cut);
const brier = (arr, f) => arr.reduce((s, r) => { const q = f(r); return s + (q - (r.fm > 0 ? 1 : 0)) ** 2; }, 0) / arr.length;

// 1. WIN CHANCE. Current site formula vs a fitted one.
const marg = (r, bE, bL) => { const el = 1 - r.rem; return r.lead + r.preM * r.rem + (el <= 0.3 ? bE : bL) * (r.lead - r.preM * el); };
const cur = (r) => 1 - pnorm((0 - marg(r, -0.2, -0.1)) / (1.5 + 13.5 * Math.sqrt(r.rem)));
let best = null;
for (const a of [0, 0.5, 1, 1.5, 2, 2.5]) for (const b of [10, 11, 12, 13, 13.5, 14, 15, 16]) for (const bE of [-0.3, -0.2, -0.1, 0]) for (const bL of [-0.2, -0.1, 0]) {
  const f = (r) => 1 - pnorm((0 - marg(r, bE, bL)) / (a + b * Math.sqrt(r.rem))), s = brier(fit, f); if (!best || s < best.s) best = { a, b, bE, bL, s }; }
const nw = (r) => 1 - pnorm((0 - marg(r, best.bE, best.bL)) / (best.a + best.b * Math.sqrt(r.rem)));
const byMom = (f) => Object.fromEntries(MOM.map(([n]) => { const t = test.filter((r) => r.name === n); return [n, { n: t.length, brier: +brier(t, f).toFixed(4), hit: +(t.filter((r) => (f(r) >= 0.5) === (r.fm > 0)).length / t.length).toFixed(3) }]; }));
const bands = (arr, f) => { const B = {}; for (const r of arr) { const q = f(r), c = Math.max(q, 1 - q), k = c >= 0.9 ? "90+" : c >= 0.8 ? "80-90" : c >= 0.7 ? "70-80" : c >= 0.6 ? "60-70" : "50-60"; (B[k] ||= { n: 0, hit: 0, said: 0 }); B[k].n++; B[k].said += c; if ((q >= 0.5) === (r.fm > 0)) B[k].hit++; } for (const k in B) { B[k].said = +(B[k].said / B[k].n).toFixed(3); B[k].rate = +(B[k].hit / B[k].n).toFixed(3); } return B; };

// 2. LIVE SPREAD: final-margin error spread by moment (sd that makes handicap chances honest)
const sdBy = (arr, f) => Math.sqrt(arr.reduce((s, r) => s + f(r) ** 2, 0) / arr.length);
const spread = Object.fromEntries(MOM.map(([n]) => { const t = rows.filter((r) => r.name === n); return [n, { n: t.length, rem: t[0].rem, sdMargin: +sdBy(t, (r) => r.fm - marg(r, best.bE, best.bL)).toFixed(2), sdTotal: +sdBy(t, (r) => r.ft - (r.tot + r.preT * r.rem)).toFixed(2), biasTotal: +(t.reduce((s, r) => s + r.ft - (r.tot + r.preT * r.rem), 0) / t.length).toFixed(2) }]; }));

// 3. NEXT QUARTER: margin and total; does the score so far tell us anything about the next quarter?
const Q = rows.filter((r) => r.nq), qf = Q.filter((r) => r.date < cut), qt = Q.filter((r) => r.date >= cut);
const surprise = (r) => r.lead - r.preM * (1 - r.rem);
let qb = null; for (const k of [-0.15, -0.1, -0.05, -0.02, 0, 0.02, 0.05]) { const e = qf.reduce((s, r) => s + (r.nqM - (r.preM / 4 + k * surprise(r))) ** 2, 0); if (!qb || e < qb.e) qb = { k, e }; }
const qShare = {}; for (const nq of [2, 3, 4]) { const t = Q.filter((r) => r.nq === nq); qShare[nq] = +(t.reduce((s, r) => s + r.nqT / r.preT, 0) / t.length).toFixed(4); }
const qSd = sdBy(qf, (r) => r.nqM - (r.preM / 4 + qb.k * surprise(r))), qSdT = sdBy(qf, (r) => r.nqT - r.preT * qShare[r.nq]);
const qPick = (arr, sd) => { let n = 0, hit = 0, said = 0, B = {}; for (const r of arr) { if (r.nqM === 0) continue; const m = r.preM / 4 + qb.k * surprise(r), q = 1 - pnorm(-m / sd), c = Math.max(q, 1 - q); n++; said += c; const ok = (q >= 0.5) === (r.nqM > 0); if (ok) hit++; const b = c >= 0.6 ? "60+" : c >= 0.55 ? "55-60" : "50-55"; (B[b] ||= { n: 0, hit: 0 }); B[b].n++; if (ok) B[b].hit++; } return { n, hit, rate: +(hit / n).toFixed(3), said: +(said / n).toFixed(3), bands: B }; };
// per-team per-minute noise that reproduces the quarter spreads in a simulation (margin sd = s*sqrt(2*12), total sd likewise)
const simSd = +(Math.sqrt(((qSd ** 2 + qSdT ** 2) / 2) / 2 / 12)).toFixed(3);

// 4. LIVE PLAYER POINTS FROM HALFTIME: rest = pre/2 (+ carry x gap), chance from his own spread x sqrt(share left)
const pf = prow.filter((r) => r.date < pcut), pt = prow.filter((r) => r.date >= pcut);
const restOf = (r, c, bo) => { const blow = Math.abs(r.myLead) >= 18 ? (r.star ? bo : 1.25) : 1; return r.pre / 2 * blow + c * (r.h1 - r.pre / 2); };
let pb = null; for (const c of [0, 0.05, 0.1, 0.15, 0.2]) for (const bo of [0.7, 0.8, 0.9, 1]) { const e = pf.reduce((s, r) => s + Math.abs(r.fin - r.h1 - restOf(r, c, bo)), 0) / pf.length; if (!pb || e < pb.e) pb = { c, bo, e }; }
// spread multiplier: how much wider the real rest-of-game spread is than his usual spread x sqrt(half left), on the older games
const pk = { m: +Math.sqrt(pf.reduce((t, r) => t + ((r.fin - r.h1 - restOf(r, pb.c, pb.bo)) / (r.sd * Math.SQRT1_2)) ** 2, 0) / pf.length).toFixed(2) }, CAP = 0.92;
const propTest = (() => { let n = 0, hit = 0, br = 0, B = {}; for (const r of pt) { const line = Math.round(r.pre - 0.5) + 0.5, need = line - r.h1; if (need <= 0) continue; const mu = restOf(r, pb.c, pb.bo), sd = Math.max(0.6, pk.m * r.sd * Math.SQRT1_2), q = Math.min(CAP, Math.max(1 - CAP, 1 - pnorm((need - mu) / sd))), c = Math.max(q, 1 - q), y = r.fin > line ? 1 : 0; n++; br += (q - y) ** 2; const ok = (q >= 0.5) === (y === 1); if (ok) hit++; const b = c >= 0.9 ? "90+" : c >= 0.8 ? "80-90" : c >= 0.7 ? "70-80" : c >= 0.6 ? "60-70" : "50-60"; (B[b] ||= { n: 0, hit: 0, said: 0 }); B[b].n++; B[b].said += c; if (ok) B[b].hit++; } for (const k in B) { B[k].rate = +(B[k].hit / B[k].n).toFixed(3); B[k].said = +(B[k].said / B[k].n).toFixed(3); } return { n, hit, brier: +(br / n).toFixed(4), bands: B }; })();

const out = {
  updated: new Date().toISOString(), games: G.length, moments: rows.length, split: { fitBefore: cut, testFrom: cut },
  win: { site: { brier: +brier(test, cur).toFixed(4), byMoment: byMom(cur), bands: bands(test, cur) }, fitted: { a: best.a, b: best.b, carryEarly: best.bE, carryLate: best.bL, brier: +brier(test, nw).toFixed(4), byMoment: byMom(nw), bands: bands(test, nw) } },
  spread,
  quarter: { surpriseCarry: qb.k, marginSd: +qSd.toFixed(2), totalSd: +qSdT.toFixed(2), share: qShare, simPerMinuteSd: simSd, sitePerMinuteSd: 1.75, test: qPick(qt, qSd) },
  props: { halftime: true, carry: pb.c, starBlowout: pb.bo, sdMult: pk.m, test: propTest, n: prow.length },
};
writeJSON(path.join(DATA, "live-lab.json"), out, true);
console.log(JSON.stringify(out, null, 1).slice(0, 6000));
