// BS7 LIVE PROPS LAB: live player points and threes at halftime and after Q3.
// Current = public/app.js liveModel + livePlayerProps logic (minutes blend, 10% / 5% carry, fallback blowout rules,
// sd x1.2, cap 92%), with the player's spread taken from his walk-forward EWMA (the site uses its hi/lo range).
// Signals tested: minutes pace so far (rebuilt from substitutions), usage so far, score carry, blowout, 3PA pace.
// Foul trouble is NOT testable: data/pbp keeps fouls only as game totals per player (no time stamps).
// Parameters chosen on games before 2026-03-20 (TRAIN), judged once on later games (TEST). Writes data/bs7-live-props.json.
//   node scripts/bs7-live-props.mjs
import path from "node:path";
import { DATA, writeJSON } from "./lib/util.mjs";
import { loadGames, makeRatings, stints, minAt, scoreAtEl, teamSoFar, elOf, pnorm, half, TEST_FROM, grade } from "./bs7-live-lib.mjs";

const G = loadGames(), R = makeRatings(), rows = [];
for (const { p, g } of G) {
  const pr = R.pre(g);
  if (pr.ready) {
    const st = stints(p);
    for (const [name, P] of [["half", 2], ["Q3", 3]]) {
      const el = elOf(P, 0), elapsed = el / 2880, [h, a] = scoreAtEl(p.sc, el), T = teamSoFar(p, P, 0);
      for (const pl of g.players) {
        if (pl.dnp) continue; const home = pl.t === g.home, s = (home ? pr.H : pr.Aw).pl[pl.id];
        if (!s || s.n < 8 || s.min < 12) continue;
        const c = T[home ? 0 : 1].pl[Number(pl.id)] || { pts: 0, fga: 0, fta: 0, tpa: 0, tpm: 0 };
        rows.push({ date: g.date, test: g.date >= TEST_FROM, name, elapsed, rem: 1 - elapsed, myLead: home ? h - a : a - h,
          pre: s.pts, preMin: s.min, sd: Math.sqrt(Math.max(1, s.v - s.pts * s.pts)), preUse: s.use, ppu: s.ppu, preTpm: s.tpm, preTpa: s.tpa,
          cur: c.pts, curMin: minAt(st[Number(pl.id)], el), curUse: c.fga + 0.44 * c.fta, curTpa: c.tpa, curTpm: c.tpm, fin: pl.pts, finTpm: pl.tpm, st: pl.st });
      }
    }
  }
  R.update(g, p);
}

const SITE = { site: 1, wK: 0.9, wCap: 0.65, c: null, u: 0, m: 1.2, cap: 0.92, L: 18, bS: 0.7, bB: 1.25, k3: 0, m3: 1.2 };
function restMinOf(r, P) {
  const shPre = Math.min(1, r.preMin / 48), shNow = Math.min(1, r.curMin / Math.max(1, r.elapsed * 48));
  const w = r.curMin > 0 ? Math.min(P.wCap, r.elapsed * P.wK) : 0;
  let m = r.rem * 48 * ((1 - w) * shPre + w * shNow);
  if (r.curMin === 0 && r.elapsed > 0.45) return 0;
  const lead = Math.abs(r.myLead);
  if (P.site) { // public/app.js fallback rules (no scenario history in the lab)
    if (r.name === "half" && lead >= 18) m *= r.preMin >= 30 ? 0.7 : 1.25;
    if (r.name === "Q3" && lead >= 24) m *= r.preMin >= 26 ? 0.45 : 1.6;
  } else if (lead >= P.L) m *= r.preMin >= 26 ? P.bS : P.bB;
  return m;
}
function qPts(r, P) {
  const line = half(r.pre); if (r.cur > line) return null;
  const restMin = restMinOf(r, P); if (restMin === 0) return { q: 0.08, y: r.fin > line ? 1 : 0 }; // site floor is 8%
  const useNow = r.curMin >= 4 ? r.curUse / r.curMin : r.preUse;
  const rate = r.pre / Math.max(1, r.preMin) + P.u * (useNow - r.preUse) * r.ppu;
  const c = P.c ?? (r.elapsed <= 0.55 ? 0.1 : 0.05), carry = c * (r.cur - r.pre * r.elapsed);
  const proj = Math.max(r.cur, r.cur + rate * restMin + carry);
  const sd = P.m * Math.max(0.6, r.sd * Math.sqrt(Math.max(0.01, restMin / Math.max(1, r.preMin))));
  return { q: Math.min(P.cap, Math.max(1 - P.cap, 1 - pnorm((line - proj) / sd))), y: r.fin > line ? 1 : 0 };
}
function qTpm(r, P) {
  if (r.preTpm < 1) return null; const line = half(r.preTpm); if (r.curTpm > line) return null;
  const restMin = restMinOf(r, P); if (restMin === 0) return { q: 0.08, y: r.finTpm > line ? 1 : 0 };
  const paNow = r.curMin >= 4 ? r.curTpa / r.curMin : r.preTpa / r.preMin, pct = r.preTpa > 0 ? r.preTpm / r.preTpa : 0.35;
  const rate = r.preTpm / Math.max(1, r.preMin) + P.k3 * (paNow - r.preTpa / Math.max(1, r.preMin)) * pct;
  const proj = r.curTpm + rate * restMin, frac = Math.sqrt(Math.max(0.01, restMin / Math.max(1, r.preMin)));
  const sd = P.m3 * Math.max(0.35, 1.1 * Math.sqrt(Math.max(0.5, r.preTpm)) * frac);
  return { q: Math.min(P.cap, Math.max(1 - P.cap, 1 - pnorm((line - proj) / sd))), y: r.finTpm > line ? 1 : 0 };
}
const items = (rs, f, P) => rs.map((r) => f(r, P)).filter(Boolean);
const brier = (it) => it.reduce((s, x) => s + (x.q - x.y) ** 2, 0) / it.length;

const GRID = { wK: [0.2, 0.4, 0.6, 0.9, 1.2, 1.5, 2], wCap: [0.2, 0.35, 0.5, 0.65, 0.8, 0.95], c: [0, 0.05, 0.1, 0.15, 0.2], u: [0, 0.1, 0.2, 0.3, 0.5], L: [12, 15, 18, 20, 24, 28], bS: [0.3, 0.38, 0.45, 0.6, 0.7, 0.8, 0.9, 1], bB: [0.85, 1, 1.15, 1.25, 1.4, 1.6], m: [1, 1.1, 1.2, 1.3, 1.4, 1.5], cap: [0.9, 0.92, 0.95, 0.97] };
const out = { updated: new Date().toISOString(), testFrom: TEST_FROM, rows: rows.length, note: "foul trouble not tested: no foul time stamps in data/pbp", byMoment: {} };
for (const mom of ["half", "Q3"]) {
  const tr = rows.filter((r) => r.name === mom && !r.test), te = rows.filter((r) => r.name === mom && r.test);
  const res = { nTrainRows: tr.length, nTestRows: te.length };
  res.site = { train: grade(items(tr, qPts, SITE)), test: grade(items(te, qPts, SITE)) };
  // one signal at a time on top of the site formula (site blowout rules replaced only in the blowout test)
  const siteC = { ...SITE, c: mom === "half" ? 0.1 : 0.05 };
  const one = (keys) => { let P = { ...siteC }; for (const k of keys) { let best = null; for (const v of GRID[k]) { const Q = { ...P, [k]: v, ...(["L", "bS", "bB"].includes(k) ? { site: 0 } : {}) }; const b = brier(items(tr, qPts, Q)); if (!best || b < best.b) best = { b, Q }; } P = best.Q; } return P; };
  res.single = {};
  for (const [lab, keys] of [["minutesPace", ["wK", "wCap"]], ["scoreCarry", ["c"]], ["usageSoFar", ["u"]], ["blowout", ["L", "bS", "bB", "L", "bS", "bB"]], ["spreadAndCap", ["m", "cap"]]]) {
    const P = one(keys); res.single[lab] = { params: Object.fromEntries(keys.map((k) => [k, P[k]])), trainBrier: +brier(items(tr, qPts, P)).toFixed(4), test: grade(items(te, qPts, P)) };
  }
  // all together: coordinate descent on TRAIN Brier, 3 sweeps
  let P = { ...siteC, site: 0 };
  for (let sweep = 0; sweep < 3; sweep++) for (const k of Object.keys(GRID)) { let best = null; for (const v of GRID[k]) { const Q = { ...P, [k]: v }; const b = brier(items(tr, qPts, Q)); if (!best || b < best.b) best = { b, Q }; } P = best.Q; }
  res.combo = { params: Object.fromEntries(Object.keys(GRID).map((k) => [k, P[k]])), train: grade(items(tr, qPts, P)), test: grade(items(te, qPts, P)) };
  // threes: site vs 3PA-pace carry + sd multiplier (same minutes model as the combo)
  res.threes = { site: grade(items(te, qTpm, SITE)) };
  let P3 = { ...P }; for (const k of ["k3", "m3", "k3", "m3"]) { let best = null; for (const v of k === "k3" ? [0, 0.1, 0.2, 0.3, 0.5] : [1, 1.1, 1.2, 1.3, 1.4]) { const Q = { ...P3, [k]: v }; const b = brier(items(tr, qTpm, Q)); if (!best || b < best.b) best = { b, Q }; } P3 = best.Q; }
  res.threes.new = { params: { k3: P3.k3, m3: P3.m3 }, test: grade(items(te, qTpm, P3)) };
  out.byMoment[mom] = res;
}
writeJSON(path.join(DATA, "bs7-live-props.json"), out, true);
const s = (g) => [g.n, g.brier, g.c55.n, g.c55.rate, g.c60.n, g.c60.rate];
console.log(JSON.stringify(Object.fromEntries(Object.entries(out.byMoment).map(([k, v]) => [k, { site: s(v.site.test), single: Object.fromEntries(Object.entries(v.single).map(([a, b]) => [a, [b.params, b.trainBrier, ...s(b.test)]])), combo: [v.combo.params, ...s(v.combo.test)], threesSite: s(v.threes.site), threesNew: [v.threes.new.params, ...s(v.threes.new.test)] }]))));
