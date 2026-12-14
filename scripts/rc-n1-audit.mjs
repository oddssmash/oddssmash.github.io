// rc-n1-audit.mjs — full audit of graded game-line picks (ML, spread, total).
// Read-only on inputs; writes data/rc-n1-audit.json. Run: node scripts/rc-n1-audit.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'E:/C-drive-relocated/Codex-projects-2026-11-05/nba-analyzer';
const PUB = 'G:/claude-work/oddssmash/pub';
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);

const LOG = J(`${PUB}/nba-mainline-log.json`);
const RESULTS = J(`${PUB}/nba-results.json`);
const PICKSLOG = J(`${PUB}/nba-picks-log.json`);
const TEAMS = J(`${ROOT}/data/teams.json`);
const ABBR = Object.fromEntries(TEAMS.map((t) => [t.id, t.abbr]));
const COORD = {
  ATL: [33.757, -84.396], BOS: [42.366, -71.062], BKN: [40.683, -73.976], CHA: [35.225, -80.839], CHI: [41.881, -87.674],
  CLE: [41.496, -81.688], DAL: [32.790, -96.810], DEN: [39.749, -105.008], DET: [42.341, -83.055], GS: [37.768, -122.388],
  HOU: [29.751, -95.362], IND: [39.764, -86.155], LAC: [33.945, -118.343], LAL: [34.043, -118.267], MEM: [35.138, -90.051],
  MIA: [25.781, -80.187], MIL: [43.045, -87.917], MIN: [44.979, -93.276], NO: [29.949, -90.082], NY: [40.751, -73.993],
  OKC: [35.463, -97.515], ORL: [28.539, -81.384], PHI: [39.901, -75.172], PHX: [33.446, -112.071], POR: [45.532, -122.667],
  SAC: [38.580, -121.500], SA: [29.427, -98.437], TOR: [43.643, -79.379], UTAH: [40.768, -111.901], WSH: [38.898, -77.021],
};
for (const a of Object.values(ABBR)) if (!COORD[a]) throw new Error('no coord ' + a);
const km = (a, b) => {
  const R = 6371, toR = Math.PI / 180;
  const dLat = (b[0] - a[0]) * toR, dLon = (b[1] - a[1]) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
};
const etDay = (d) => new Date(Date.parse(d) - 5 * 3600e3).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400e3);
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ---------- stats helpers ----------
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const sd = (a) => { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const se = (a) => (a.length < 2 ? null : sd(a) / Math.sqrt(a.length));
const rec = (arr) => { // arr of {hit:bool, p?, u?}
  const n = arr.length, h = arr.filter((x) => x.hit).length;
  const o = { n, hit: h, rate: n ? r3(h / n) : null, se: n ? r3(Math.sqrt((h / n) * (1 - h / n) / n)) : null };
  const ps = arr.filter((x) => x.p != null).map((x) => x.p);
  if (ps.length) o.meanP = r3(mean(ps));
  const us = arr.filter((x) => x.u != null).map((x) => x.u);
  if (us.length) o.units = r3(us.reduce((s, x) => s + x, 0)), o.roi = r3(o.units / us.length);
  return o;
};
const ols = (xs, ys) => {
  const n = xs.length; if (n < 3) return null;
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  const b = sxy / sxx, a = my - b * mx;
  let sse = 0; for (let i = 0; i < n; i++) sse += (ys[i] - a - b * xs[i]) ** 2;
  const seB = Math.sqrt(sse / (n - 2) / sxx);
  return { n, slope: r3(b), slopeSE: r3(seB), intercept: r3(a) };
};
const group = (items, keyFn, valFn = (x) => x) => {
  const g = {};
  for (const it of items) { const k = keyFn(it); if (k == null) continue; (g[k] ||= []).push(valFn(it)); }
  return g;
};
const recBy = (items, keyFn) => Object.fromEntries(Object.entries(group(items, keyFn)).sort().map(([k, v]) => [k, rec(v)]));
const amUnits = (odds, hit) => (odds == null ? null : hit ? (odds > 0 ? odds / 100 : 100 / -odds) : -1);
const impl = (odds) => (odds == null ? null : odds < 0 ? -odds / (-odds + 100) : 100 / (odds + 100));

// ---------- schedule (rest/travel) from results + boxes ----------
const sched = new Map(); // id -> {date, home, away, neutral}
for (const r of RESULTS) if (/^2026-27 (Regular|Pre)/.test(r.phase)) sched.set(r.id, { date: r.date, home: r.home, away: r.away, pre: /Pre/.test(r.phase) });
const BOX = new Map();
for (const f of fs.readdirSync(`${ROOT}/data/games`)) {
  if (!f.endsWith('.json')) continue;
  const b = J(`${ROOT}/data/games/${f}`);
  if (b.season !== 2027) continue;
  BOX.set(b.id, b);
  if (!sched.has(b.id)) sched.set(b.id, { date: b.date, home: b.home, away: b.away, pre: b.stype === 1 });
  else sched.get(b.id).neutral = b.neutral;
}
for (const g of LOG.games) if (!sched.has(g.game)) sched.set(g.game, { date: g.date, home: g.home, away: g.away });
const teamGames = {}; // team -> sorted [{id,date,venueTeam}]
for (const [id, s] of sched) {
  if (s.pre) continue;
  for (const t of [s.home, s.away]) (teamGames[t] ||= []).push({ id, date: s.date, venue: s.home });
}
for (const t in teamGames) teamGames[t].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
const prevGame = (t, id) => { const a = teamGames[t] || []; const i = a.findIndex((x) => x.id === id); return i > 0 ? a[i - 1] : null; };

// ---------- player minutes history (season 2027 regular season boxes) ----------
const boxesByTeam = {}; // team -> sorted boxes
for (const b of BOX.values()) {
  if (b.stype !== 2 && b.stype !== 3 && b.stype !== 6) { if (b.stype === 1) continue; }
  for (const t of [b.home, b.away]) (boxesByTeam[t] ||= []).push(b);
}
for (const t in boxesByTeam) boxesByTeam[t].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
function priorProfile(team, date) {
  const prior = (boxesByTeam[team] || []).filter((b) => Date.parse(b.date) < Date.parse(date));
  const pl = {};
  prior.forEach((b, idx) => {
    for (const p of b.players) if (p.t === team && p.min > 0) {
      const o = (pl[p.id] ||= { id: p.id, n: p.n, gp: 0, min: 0, last: -1 });
      o.gp++; o.min += p.min; o.last = idx;
    }
  });
  const nPrior = prior.length;
  for (const o of Object.values(pl)) { o.avg = o.min / o.gp; o.gamesSinceLast = nPrior - 1 - o.last; }
  return { pl, nPrior, prevBox: prior[prior.length - 1] || null };
}
// pace (possessions) from a box team stat line
function poss(ts) {
  const fg = String(ts['fieldGoalsMade-fieldGoalsAttempted'] || '0-0').split('-').map(Number);
  const ft = String(ts['freeThrowsMade-freeThrowsAttempted'] || '0-0').split('-').map(Number);
  return fg[1] - Number(ts.offensiveRebounds || 0) + Number(ts.totalTurnovers || ts.turnovers || 0) + 0.44 * ft[1];
}
function priorPace(team, date) {
  const prior = (boxesByTeam[team] || []).filter((b) => Date.parse(b.date) < Date.parse(date) && b.teams?.length === 2);
  const v = prior.map((b) => { const p = (poss(b.teams[0]) + poss(b.teams[1])) / 2; return p * 48 / (48 + 5 * Math.max(0, (b.periods || 4) - 4)); });
  return v.length >= 3 ? mean(v) : null;
}

// ---------- history snapshots (model's projected lineup before tip) ----------
const snaps = fs.readdirSync(`${ROOT}/data/history`).filter((f) => f.endsWith('.json')).map((f) => J(`${ROOT}/data/history/${f}`));
function latestSnap(id, tip) {
  let best = null;
  for (const s of snaps) {
    if (Date.parse(s.run) >= Date.parse(tip)) continue;
    if (Date.parse(tip) - Date.parse(s.run) > 30 * 3600e3) continue; // only same-day snapshots count as "pre-tip"
    const g = s.games.find((x) => x.id === id);
    if (g && (!best || Date.parse(s.run) > Date.parse(best.run))) best = { run: s.run, g };
  }
  return best;
}

// ---------- build per-game rows ----------
const games = [...LOG.games].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
const half = Math.floor(games.length / 2);
const rows = games.map((g, i) => {
  const box = BOX.get(g.game) || null;
  let pbp = null; try { pbp = J(`${ROOT}/data/pbp/${g.game}.json`); } catch {}
  const projM = g.proj.hs - g.proj.as, projT = g.proj.hs + g.proj.as;
  const actM = g.hs - g.as, actT = g.hs + g.as;
  const row = { id: g.game, date: g.date, day: etDay(g.date), idx: i, newer: i >= half, home: g.home, away: g.away,
    projM, projT, actM, actT, resM: actM - projM, resT: actT - projT, pHome: g.proj.pHome };
  row.dow = DOW[new Date(row.day + 'T12:00Z').getUTCDay()];
  row.ot = box ? Math.max(0, (box.periods || 4) - 4) : pbp ? Math.max(0, pbp.q[0].length - 4) : 0;
  row.neutral = !!box?.neutral;
  // rest/travel
  for (const side of ['home', 'away']) {
    const t = g[side], pg = prevGame(t, g.game);
    row[side + 'Rest'] = pg ? dayDiff(etDay(pg.date) + 'T00:00Z', row.day + 'T00:00Z') : null;
    row[side + 'Km'] = pg ? km(COORD[ABBR[pg.venue]], COORD[ABBR[g.home]]) : null;
  }
  // ML
  const ml = g.ml; const mlPickHome = ml.pick === g.home;
  row.ml = { pick: ml.pick, pickHome: mlPickHome, p: ml.p, odds: ml.odds, hit: ml.status === 'hit', fav: ml.odds == null ? null : ml.odds < 0,
    impl: impl(ml.odds), u: amUnits(ml.odds, ml.status === 'hit'), stated: ml.status };
  // spread
  if (g.spread && g.spread.status) {
    const s = g.spread, pickHome = s.pick === g.home;
    const bookM = pickHome ? -s.line : s.line; // book's expected home margin
    const pickMargin = pickHome ? actM : -actM;
    const recomputed = pickMargin + s.line > 0;
    row.sp = { pickHome, line: s.line, bookM, ours: s.ours, p: s.p, hit: s.status === 'hit', recomputedHit: recomputed,
      edge: (s.ours - bookM) * (pickHome ? 1 : -1), dog: s.line > 0, u: s.status === 'hit' ? 100 / 110 : -1 };
    row.oursVsProj = r3(s.ours - projM);
    if (pbp && pbp.q) { // Q3-end margin
      const h3 = pbp.q[0].slice(0, 3).reduce((a, b) => a + b, 0), a3 = pbp.q[1].slice(0, 3).reduce((a, b) => a + b, 0);
      row.q3M = h3 - a3;
      row.sp.q3Hit = ((pickHome ? row.q3M : -row.q3M) + s.line) > 0;
      const reg = pbp.q[0].slice(0, 4).reduce((a, b) => a + b, 0) + pbp.q[1].slice(0, 4).reduce((a, b) => a + b, 0);
      row.regT = reg;
    }
  }
  if (g.total && g.total.status) {
    const t = g.total;
    row.tot = { side: t.side, line: t.line, ours: t.ours, p: t.p, hit: t.status === 'hit', edge: Math.abs(t.ours - t.line), u: t.status === 'hit' ? 100 / 110 : -1,
      recomputedHit: t.side === 'over' ? actT > t.line : actT < t.line };
    if (row.regT != null) row.tot.regHit = t.side === 'over' ? row.regT > t.line : row.regT < t.line;
  }
  // absences
  row.abs = { home: [], away: [] };
  if (box) {
    const injMap = Object.fromEntries((box.inj || []).map((x) => [x.id, x.s]));
    const snap = latestSnap(g.game, g.date);
    row.snap = snap ? snap.run : null;
    for (const side of ['home', 'away']) {
      const t = g[side], prof = priorProfile(t, g.date);
      const played = new Set(box.players.filter((p) => p.t === t && p.min > 0).map((p) => p.id));
      const snapIdx = side === 'home' ? 0 : 1;
      const snapPlayers = snap ? new Set((snap.g.players?.[snapIdx] || []).map((x) => x[0])) : null;
      const snapOut = snap ? new Set(snap.g.out?.[snapIdx] || []) : null;
      for (const o of Object.values(prof.pl)) {
        if (o.gp < 5 || o.avg < 15) continue; // rotation only
        if (o.gamesSinceLast > 10) continue; // long gone (traded / season-ending), not a game-level event
        if (played.has(o.id)) continue;
        const s = injMap[o.id] || null;
        row.abs[side].push({ id: o.id, n: o.n, avg: r3(o.avg), key: o.avg >= 28, newAbs: o.gamesSinceLast === 0,
          inj: s, listedOut: !!s && /out/i.test(s), listedAny: !!s,
          snapExpectedToPlay: snapPlayers ? snapPlayers.has(o.id) : null, snapOut: snapOut ? snapOut.has(o.id) : null });
      }
    }
  }
  return row;
});

// sanity: recomputed grading equals stated grading
const sanity = {
  spreadMismatch: rows.filter((r) => r.sp && r.sp.hit !== r.sp.recomputedHit).map((r) => r.id),
  totalMismatch: rows.filter((r) => r.tot && r.tot.hit !== r.tot.recomputedHit).map((r) => r.id),
  spreadPickConsistentWithOurs: rows.filter((r) => r.sp).every((r) => (r.sp.ours > r.sp.bookM) === r.sp.pickHome),
  oursEqualsProjMargin_maxAbsDiff: r3(Math.max(...rows.filter((r) => r.sp).map((r) => Math.abs(r.oursVsProj)))),
  totalSideConsistent: rows.filter((r) => r.tot).every((r) => (r.tot.ours > r.tot.line) === (r.tot.side === 'over')),
  boxes: rows.filter((r) => BOX.has(r.id)).length, games: rows.length,
  halfSplitDate: rows[half].date,
};

const ML = rows.map((r) => ({ ...r.ml, r }));
const SP = rows.filter((r) => r.sp).map((r) => ({ ...r.sp, r }));
const TO = rows.filter((r) => r.tot).map((r) => ({ ...r.tot, r }));
const band = (p, cuts) => { for (let i = cuts.length - 1; i >= 0; i--) if (p >= cuts[i]) return `${cuts[i]}+`; return `<${cuts[0]}`; };
const out = { generated: new Date().toISOString(), inputs: { log: `${PUB}/nba-mainline-log.json`, logUpdated: LOG.updated }, sanity };
out.overall = { ml: rec(ML), mlWithOdds: rec(ML.filter((x) => x.odds != null)), spread: rec(SP), total: rec(TO) };

// H01 calibration by confidence band
out.H01_calibration = {
  ml: recBy(ML, (x) => band(x.p, [0.5, 0.55, 0.6, 0.65, 0.7, 0.8])),
  spread: recBy(SP, (x) => band(x.p, [0.5, 0.55, 0.6, 0.65, 0.7])),
  total: recBy(TO, (x) => band(x.p, [0.5, 0.55, 0.6, 0.65])),
  mlBrier_ours: r3(mean(ML.map((x) => (x.p - (x.hit ? 1 : 0)) ** 2))),
  mlBrier_bookImplied_pickedSide: r3(mean(ML.filter((x) => x.impl != null).map((x) => (x.impl - (x.hit ? 1 : 0)) ** 2))),
  mlBrier_ours_sameGames: r3(mean(ML.filter((x) => x.impl != null).map((x) => (x.p - (x.hit ? 1 : 0)) ** 2))),
};
// H02 home vs away pick
out.H02_homeAway = { ml: recBy(ML, (x) => (x.pickHome ? 'home' : 'away')), spread: recBy(SP, (x) => (x.pickHome ? 'home' : 'away')) };
// H03 favourite vs dog
out.H03_favDog = { ml: recBy(ML.filter((x) => x.odds != null), (x) => (x.fav ? 'fav' : 'dog')), spread: recBy(SP, (x) => (x.dog ? 'takingPoints' : 'layingPoints')),
  mlValueDog_ourP_gt_impl: rec(ML.filter((x) => x.impl != null && x.p > x.impl)), mlOurP_lt_impl: rec(ML.filter((x) => x.impl != null && x.p <= x.impl)) };
// H04 odds band
out.H04_oddsBand = recBy(ML.filter((x) => x.odds != null), (x) => (x.odds <= -300 ? 'a:<=-300' : x.odds <= -200 ? 'b:-299..-200' : x.odds <= -130 ? 'c:-199..-130' : x.odds < 0 ? 'd:-129..-100' : x.odds <= 150 ? 'e:+100..+150' : 'f:>+150'));
out.H04_spreadLineSize = recBy(SP, (x) => { const a = Math.abs(x.line); return a < 4 ? 'a:<4' : a < 8 ? 'b:4-7.5' : a < 12 ? 'c:8-11.5' : 'd:12+'; });
// H05/H06 rest
const pickRest = (x, pickHome) => ({ my: pickHome ? x.r.homeRest : x.r.awayRest, opp: pickHome ? x.r.awayRest : x.r.homeRest });
const restKey = (x, ph) => { const { my, opp } = pickRest(x, ph); if (my == null || opp == null) return null; return my === 1 && opp > 1 ? 'pickB2B_oppRested' : opp === 1 && my > 1 ? 'oppB2B_pickRested' : my === 1 && opp === 1 ? 'bothB2B' : 'neitherB2B'; };
out.H05_backToBack = { ml: recBy(ML, (x) => restKey(x, x.pickHome)), spread: recBy(SP, (x) => restKey(x, x.pickHome)), total: recBy(TO, (x) => (x.r.homeRest === 1 || x.r.awayRest === 1 ? 'anyB2B' : 'noB2B')),
  resM_byHomeB2B: Object.fromEntries(Object.entries(group(rows, (r) => (r.homeRest === 1 ? 'homeB2B' : r.awayRest === 1 ? 'awayB2B' : 'none'), (r) => r.resM)).map(([k, v]) => [k, { n: v.length, meanHomeResid: r3(mean(v)), se: r3(se(v)) }])) };
const gapKey = (x, ph) => { const { my, opp } = pickRest(x, ph); if (my == null || opp == null) return null; const d = Math.min(my, 4) - Math.min(opp, 4); return d > 0 ? 'pickMoreRest' : d < 0 ? 'pickLessRest' : 'equal'; };
out.H06_restGap = { ml: recBy(ML, (x) => gapKey(x, x.pickHome)), spread: recBy(SP, (x) => gapKey(x, x.pickHome)),
  homeResidVsRestDiff: ols(rows.filter((r) => r.homeRest != null && r.awayRest != null).map((r) => Math.min(r.homeRest, 4) - Math.min(r.awayRest, 4)), rows.filter((r) => r.homeRest != null && r.awayRest != null).map((r) => r.resM)) };
// H07 travel (away team km since previous game)
out.H07_travel = {
  spreadByAwayTravel: recBy(SP, (x) => (x.r.awayKm == null ? null : x.r.awayKm > 1500 ? (x.pickHome ? 'longTrip_pickHome' : 'longTrip_pickAway') : 'shortTrip')),
  homeResidVsAwayKm: ols(rows.filter((r) => r.awayKm != null).map((r) => r.awayKm / 1000), rows.filter((r) => r.awayKm != null).map((r) => r.resM)),
};
// H08 day of week
out.H08_dayOfWeek = { ml: recBy(ML, (x) => x.r.dow), spread: recBy(SP, (x) => x.r.dow), total: recBy(TO, (x) => x.r.dow) };
// H09 early vs recent
out.H09_olderVsNewer = { ml: recBy(ML, (x) => (x.r.newer ? 'newer' : 'older')), spread: recBy(SP, (x) => (x.r.newer ? 'newer' : 'older')), total: recBy(TO, (x) => (x.r.newer ? 'newer' : 'older')),
  byWeek: { spread: recBy(SP, (x) => x.r.day.slice(0, 8) + (Number(x.r.day.slice(8)) <= 7 ? '01-07' : Number(x.r.day.slice(8)) <= 14 ? '08-14' : Number(x.r.day.slice(8)) <= 21 ? '15-21' : '22-31')), total: recBy(TO, (x) => x.r.day.slice(0, 8) + (Number(x.r.day.slice(8)) <= 7 ? '01-07' : Number(x.r.day.slice(8)) <= 14 ? '08-14' : Number(x.r.day.slice(8)) <= 21 ? '15-21' : '22-31')) } };

// H10 per-team error: our margin vs actual (team perspective), and book's
function teamErr(list) {
  const t = {};
  for (const r of list) {
    for (const side of ['home', 'away']) {
      const team = side === 'home' ? r.home : r.away, sgn = side === 'home' ? 1 : -1;
      const o = (t[team] ||= { ours: [], book: [], pts: [] });
      o.ours.push(sgn * r.resM);
      if (r.bookM != null) o.book.push(sgn * (r.actM - r.bookM));
      if (r.teamPtsRes) o.pts.push(r.teamPtsRes[side]);
    }
  }
  return Object.entries(t).map(([id, o]) => ({ team: ABBR[id], n: o.ours.length, meanErr: r3(mean(o.ours)), se: r3(se(o.ours)), z: o.ours.length > 1 ? r3(mean(o.ours) / se(o.ours)) : null,
    bookN: o.book.length, bookMeanErr: r3(mean(o.book)), ptsN: o.pts.length, ptsMeanErr: r3(mean(o.pts)) })).sort((a, b) => a.meanErr - b.meanErr);
}
for (const r of rows) { r.bookM = r.sp ? r.sp.bookM : null; r.teamPtsRes = { home: (r.actM + r.actT) / 2 - (r.projM + r.projT) / 2, away: (r.actT - r.actM) / 2 - (r.projT - r.projM) / 2 }; }
const res2627 = RESULTS.filter((x) => x.phase === '2026-27 Regular Season' && x.pred && x.act).map((x) => ({ id: x.id, date: x.date, home: x.home, away: x.away,
  projM: x.pred.hs - x.pred.as, projT: x.pred.hs + x.pred.as, actM: x.act.hs - x.act.as, actT: x.act.hs + x.act.as, resM: (x.act.hs - x.act.as) - (x.pred.hs - x.pred.as),
  teamPtsRes: { home: x.act.hs - x.pred.hs, away: x.act.as - x.pred.as }, pHome: x.pred.pHome, correct: x.correct }));
const logIds = new Set(rows.map((r) => r.id));
out.H10_teamError = {
  note: 'meanErr = mean(actual margin - our projected margin) from the team\'s side. Negative = we OVERRATE the team; positive = we UNDERRATE. bookMeanErr is the same for the book line (log games with a line). ptsMeanErr = team points actual - projected.',
  logGames: teamErr(rows),
  allResults2026_27: teamErr(res2627),
  predMatchesLog: (() => { const m = res2627.filter((x) => logIds.has(x.id)); const d = m.map((x) => Math.abs(x.projM - rows.find((r) => r.id === x.id).projM)); return { n: m.length, maxAbsDiff: r3(Math.max(...d)) }; })(),
};
// Out-of-sample check of team bias: fit on 2026-27 results before split date, apply to newer-half log games
const splitDate = Date.parse(rows[half].date);
const teamBiasFrom = (list, shrinkK) => {
  const t = {}; for (const r of list) { (t[r.home] ||= []).push(r.resM); (t[r.away] ||= []).push(-r.resM); }
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, (v.reduce((s, x) => s + x, 0)) / (v.length + shrinkK)]));
};

// H11-H13 absences
const absRows = rows.filter((r) => BOX.has(r.id));
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
for (const r of absRows) {
  r.absMin = {}; for (const side of ['home', 'away']) {
    const a = r.abs[side];
    r.absMin[side] = { all: sum(a, (x) => x.avg), known: sum(a.filter((x) => x.listedOut), (x) => x.avg), unlisted: sum(a.filter((x) => !x.listedAny), (x) => x.avg),
      questionable: sum(a.filter((x) => x.listedAny && !x.listedOut), (x) => x.avg), newAbs: sum(a.filter((x) => x.newAbs), (x) => x.avg),
      surprise: sum(a.filter((x) => x.newAbs && !x.listedOut), (x) => x.avg), keyAny: a.filter((x) => x.key).length, keySurprise: a.filter((x) => x.key && x.newAbs && !x.listedOut).length,
      keyKnown: a.filter((x) => x.key && x.listedOut).length };
  }
}
const absCounts = { rotationAbsences: 0, listedOut: 0, listedQuestionableOrDTD: 0, unlisted: 0, newAbsences: 0, newAndNotListedOut: 0, keyAbsences: 0, keyNewNotListedOut: 0, snapCovered: 0, snapExpectedToPlayButAbsent: 0, snapExpectedKey: 0 };
const absList = [];
for (const r of absRows) for (const side of ['home', 'away']) for (const a of r.abs[side]) {
  absCounts.rotationAbsences++; if (a.listedOut) absCounts.listedOut++; else if (a.listedAny) absCounts.listedQuestionableOrDTD++; else absCounts.unlisted++;
  if (a.newAbs) absCounts.newAbsences++; if (a.newAbs && !a.listedOut) absCounts.newAndNotListedOut++;
  if (a.key) absCounts.keyAbsences++; if (a.key && a.newAbs && !a.listedOut) absCounts.keyNewNotListedOut++;
  if (a.snapExpectedToPlay != null) { absCounts.snapCovered++; if (a.snapExpectedToPlay) { absCounts.snapExpectedToPlayButAbsent++; if (a.key) absCounts.snapExpectedKey++; } }
  if (a.key) absList.push({ game: r.id, day: r.day, team: ABBR[side === 'home' ? r.home : r.away], player: a.n, avgMin: a.avg, inj: a.inj, newAbs: a.newAbs, snapExpectedToPlay: a.snapExpectedToPlay });
}
const pickSide = (x) => (x.pickHome ? 'home' : 'away'), oppSide = (x) => (x.pickHome ? 'away' : 'home');
const absKey = (x, kind) => { const r = x.r; if (!r.absMin) return null; const m = r.absMin[pickSide(x)][kind] >= 15, o = r.absMin[oppSide(x)][kind] >= 15; return m && o ? 'both' : m ? 'pickTeamMissing' : o ? 'oppMissing' : 'neither'; };
out.H11_absences = {
  definition: 'rotation player = >=5 prior games for the team at >=15 avg min, played within the team\'s last 10 games, did not log minutes in this game. key = avg >= 28 min. listedOut = in box-score inj list with status Out. new = played the team\'s previous game. surprise = new AND not listed Out. Groups use >=15 missing avg-minutes.',
  counts: absCounts,
  spread_anyMissing: recBy(SP, (x) => absKey(x, 'all')),
  spread_surprise: recBy(SP, (x) => absKey(x, 'surprise')),
  spread_known: recBy(SP, (x) => absKey(x, 'known')),
  ml_surprise: recBy(ML, (x) => absKey(x, 'surprise')),
  ml_anyMissing: recBy(ML, (x) => absKey(x, 'all')),
  // residual regression: home residual vs net missing minutes (away - home) by type
  residVsNetMissing: Object.fromEntries(['all', 'known', 'unlisted', 'questionable', 'surprise', 'newAbs'].map((k) => [k, ols(absRows.map((r) => (r.absMin.away[k] - r.absMin.home[k]) / 10), absRows.map((r) => r.resM))])),
  bookResidVsNetMissing: Object.fromEntries(['all', 'known', 'surprise'].map((k) => { const rr = absRows.filter((r) => r.bookM != null); return [k, ols(rr.map((r) => (r.absMin.away[k] - r.absMin.home[k]) / 10), rr.map((r) => r.actM - r.bookM))]; })),
  totalResidVsMissing: Object.fromEntries(['all', 'known', 'surprise'].map((k) => [k, ols(absRows.map((r) => (r.absMin.away[k] + r.absMin.home[k]) / 10), absRows.map((r) => r.resT))])),
  keyAbsenceList: absList,
};
// H12 late scratch cost: spread misses where picked team had a surprise rotation absence
const lateHurt = SP.filter((x) => x.r.absMin && x.r.absMin[pickSide(x)].surprise > 0);
const lateHelp = SP.filter((x) => x.r.absMin && x.r.absMin[oppSide(x)].surprise > 0);
out.H12_lateScratchCost = {
  spreadPickTeamHadSurprise: rec(lateHurt), spreadOppHadSurprise: rec(lateHelp),
  spreadNoSurpriseEitherSide: rec(SP.filter((x) => x.r.absMin && x.r.absMin.home.surprise === 0 && x.r.absMin.away.surprise === 0)),
  pickPerspectiveResid_pickSurprise: (() => { const v = lateHurt.map((x) => (x.pickHome ? 1 : -1) * x.r.resM); return { n: v.length, mean: r3(mean(v)), se: r3(se(v)) }; })(),
  pickPerspectiveResid_noSurprise: (() => { const v = SP.filter((x) => x.r.absMin && x.r.absMin[pickSide(x)].surprise === 0).map((x) => (x.pickHome ? 1 : -1) * x.r.resM); return { n: v.length, mean: r3(mean(v)), se: r3(se(v)) }; })(),
  ml_pickTeamSurprise: rec(ML.filter((x) => x.r.absMin && x.r.absMin[pickSide(x)].surprise > 0)),
  snapshotCheck: 'see H11.counts.snapCovered / snapExpectedToPlayButAbsent (model history snapshots only cover a few dates)',
};

// H13 our projection vs the book
const dis = SP.map((x) => ({ x, d: Math.abs(x.ours - x.bookM) }));
out.H13_vsBook = {
  spreadByDisagreement: recBy(SP, (x) => { const d = Math.abs(x.ours - x.bookM); return d < 2 ? 'a:<2' : d < 4 ? 'b:2-4' : d < 6 ? 'c:4-6' : 'd:6+'; }),
  totalByDisagreement: recBy(TO, (x) => (x.edge < 2 ? 'a:<2' : x.edge < 4 ? 'b:2-4' : x.edge < 6 ? 'c:4-6' : 'd:6+')),
  marginMAE: { ours: r3(mean(SP.map((x) => Math.abs(x.r.actM - x.ours)))), book: r3(mean(SP.map((x) => Math.abs(x.r.actM - x.bookM)))), n: SP.length },
  marginRMSE: { ours: r3(Math.sqrt(mean(SP.map((x) => (x.r.actM - x.ours) ** 2)))), book: r3(Math.sqrt(mean(SP.map((x) => (x.r.actM - x.bookM) ** 2)))) },
  totalMAE: { ours: r3(mean(TO.map((x) => Math.abs(x.r.actT - x.ours)))), book: r3(mean(TO.map((x) => Math.abs(x.r.actT - x.line)))), n: TO.length },
  // actual - book = b*(ours - book): b=0 book right, b=1 ours right
  marginBlendSlope: ols(SP.map((x) => x.ours - x.bookM), SP.map((x) => x.r.actM - x.bookM)),
  totalBlendSlope: ols(TO.map((x) => x.ours - x.line), TO.map((x) => x.r.actT - x.line)),
  marginBlendSlope_older: ols(SP.filter((x) => !x.r.newer).map((x) => x.ours - x.bookM), SP.filter((x) => !x.r.newer).map((x) => x.r.actM - x.bookM)),
  marginBlendSlope_newer: ols(SP.filter((x) => x.r.newer).map((x) => x.ours - x.bookM), SP.filter((x) => x.r.newer).map((x) => x.r.actM - x.bookM)),
  whoCloser_byDisagreement: Object.fromEntries(Object.entries(group(dis, ({ d }) => (d < 2 ? 'a:<2' : d < 4 ? 'b:2-4' : d < 6 ? 'c:4-6' : 'd:6+'))).sort().map(([k, v]) => [k, { n: v.length, oursCloser: v.filter(({ x }) => Math.abs(x.r.actM - x.ours) < Math.abs(x.r.actM - x.bookM)).length }])),
};
// H14 projection compression & home bias
out.H14_compression = {
  actualOnProj_margin_log: ols(rows.map((r) => r.projM), rows.map((r) => r.actM)),
  actualOnProj_margin_all2627: ols(res2627.map((r) => r.projM), res2627.map((r) => r.actM)),
  actualOnBook_margin: ols(SP.map((x) => x.bookM), SP.map((x) => x.r.actM)),
  homeResidMean_log: { n: rows.length, mean: r3(mean(rows.map((r) => r.resM))), se: r3(se(rows.map((r) => r.resM))) },
  homeResidMean_all2627: { n: res2627.length, mean: r3(mean(res2627.map((r) => r.resM))), se: r3(se(res2627.map((r) => r.resM))) },
  totalResidMean_log: { n: rows.length, mean: r3(mean(rows.map((r) => r.resT))), se: r3(se(rows.map((r) => r.resT))) },
  totalResidMean_all2627: { n: res2627.length, mean: r3(mean(res2627.map((r) => r.actT - r.projT))), se: r3(se(res2627.map((r) => r.actT - r.projT))) },
  bookTotalResidMean: { n: TO.length, mean: r3(mean(TO.map((x) => x.r.actT - x.line))), se: r3(se(TO.map((x) => x.r.actT - x.line))) },
  mlStraightUp_all2627_byPHomeBand: recBy(res2627.map((r) => ({ hit: r.correct, p: Math.max(r.pHome, 1 - r.pHome) })), (x) => band(x.p, [0.5, 0.6, 0.7, 0.8])),
};
// H22 our margins compressed vs the book -> we take the dog most of the time
out.H22_compressionVsBook = {
  meanAbsOurs: r3(mean(SP.map((x) => Math.abs(x.ours)))), meanAbsBook: r3(mean(SP.map((x) => Math.abs(x.bookM)))),
  oursOnBook: ols(SP.map((x) => x.bookM), SP.map((x) => x.ours)),
  shareDogPicks: r3(SP.filter((x) => x.dog).length / SP.length),
  dogPickWhenBookAbs8plus: rec(SP.filter((x) => x.dog && Math.abs(x.bookM) >= 8)),
  dogPickWhenBookAbsLt8: rec(SP.filter((x) => x.dog && Math.abs(x.bookM) < 8)),
};
// H23 snapshot-confirmed late scratches (model's own same-day projection expected the player; he did not play)
{
  const cov = SP.filter((x) => x.r.snap);
  const scr = (x, side) => (x.r.abs[side] || []).filter((a) => a.snapExpectedToPlay).reduce((s, a) => s + a.avg, 0);
  out.H23_snapshotLateScratch = {
    spreadGamesWithSameDaySnapshot: cov.length,
    pickTeamLateScratch: rec(cov.filter((x) => scr(x, pickSide(x)) > 0)),
    oppLateScratch: rec(cov.filter((x) => scr(x, oppSide(x)) > 0 && scr(x, pickSide(x)) === 0)),
    noLateScratch: rec(cov.filter((x) => scr(x, 'home') === 0 && scr(x, 'away') === 0)),
    homeResidVsNetLateScratchMin: ols(cov.map((x) => (scr(x, 'away') - scr(x, 'home')) / 10), cov.map((x) => x.r.resM)),
  };
}
// H15 blowouts / garbage time
out.H15_blowouts = {
  spreadByFinalMargin: recBy(SP, (x) => { const a = Math.abs(x.r.actM); return a >= 20 ? 'c:20+' : a >= 12 ? 'b:12-19' : 'a:<12'; }),
  blowoutShare: { n: rows.length, ge15: rows.filter((r) => Math.abs(r.actM) >= 15).length, ge20: rows.filter((r) => Math.abs(r.actM) >= 20).length },
  absResidByBlowout: Object.fromEntries(Object.entries(group(rows, (r) => (Math.abs(r.actM) >= 15 ? 'ge15' : 'lt15'), (r) => Math.abs(r.resM))).map(([k, v]) => [k, { n: v.length, meanAbsResid: r3(mean(v)) }])),
  q4Flips: (() => {
    const s = SP.filter((x) => x.q3Hit != null);
    const big = s.filter((x) => Math.abs(x.r.q3M) >= 15);
    return { withPbp: s.length, flippedInQ4: s.filter((x) => x.q3Hit !== x.hit).length, flipsHurtUs: s.filter((x) => x.q3Hit && !x.hit).length, flipsHelpedUs: s.filter((x) => !x.q3Hit && x.hit).length,
      q3Lead15plus: big.length, q3Lead15_flipsHurt: big.filter((x) => x.q3Hit && !x.hit).length, q3Lead15_flipsHelped: big.filter((x) => !x.q3Hit && x.hit).length,
      q3Lead15_q4MarginShrinkMean: r3(mean(big.map((x) => Math.abs(x.r.q3M) - Math.abs(x.r.actM)))) };
  })(),
  pickedSideWasBigFavInBlowoutLoss: rec(SP.filter((x) => Math.abs(x.r.actM) >= 15 && !x.dog)),
  pickedDogInBlowouts: rec(SP.filter((x) => Math.abs(x.r.actM) >= 15 && x.dog)),
};
// H16 totals: pace, side, OT, refs, level
for (const r of rows) { const a = priorPace(r.home, r.date), b = priorPace(r.away, r.date); r.prePace = a != null && b != null ? (a + b) / 2 : null; }
const paceVals = rows.filter((r) => r.prePace != null).map((r) => r.prePace).sort((a, b) => a - b);
const pT1 = paceVals[Math.floor(paceVals.length / 3)], pT2 = paceVals[Math.floor(2 * paceVals.length / 3)];
out.H16_totals = {
  bySide: recBy(TO, (x) => x.side),
  byPreGamePaceTercile: { cuts: [r3(pT1), r3(pT2)], record: recBy(TO, (x) => (x.r.prePace == null ? null : x.r.prePace < pT1 ? 'a:slow' : x.r.prePace < pT2 ? 'b:mid' : 'c:fast')),
    resid: Object.fromEntries(Object.entries(group(rows, (r) => (r.prePace == null ? null : r.prePace < pT1 ? 'a:slow' : r.prePace < pT2 ? 'b:mid' : 'c:fast'), (r) => r.resT)).sort().map(([k, v]) => [k, { n: v.length, meanResid: r3(mean(v)), se: r3(se(v)) }])) },
  sideByPace: recBy(TO, (x) => (x.r.prePace == null ? null : (x.r.prePace < pT1 ? 'slow' : x.r.prePace < pT2 ? 'mid' : 'fast') + '_' + x.side)),
  byLineLevel: recBy(TO, (x) => (x.line < 220 ? 'a:<220' : x.line < 230 ? 'b:220-229.5' : 'c:230+')),
  overtime: { games: rows.filter((r) => r.ot > 0).length, totalPicksInOT: rec(TO.filter((x) => x.r.ot > 0)), otCostUs: TO.filter((x) => x.r.ot > 0 && x.regHit === true && !x.hit).length, otHelpedUs: TO.filter((x) => x.r.ot > 0 && x.regHit === false && x.hit).length,
    totalResidOT: r3(mean(rows.filter((r) => r.ot > 0).map((r) => r.resT))), totalResidReg: r3(mean(rows.filter((r) => r.ot === 0).map((r) => r.resT))) },
};
// refs
const refRes = {}; for (const r of rows) { const b = BOX.get(r.id); if (!b?.officials) continue; for (const o of b.officials) (refRes[o] ||= []).push({ resT: r.resT, newer: r.newer, bookRes: r.tot ? r.actT - r.tot.line : null }); }
const refTable = Object.entries(refRes).filter(([, v]) => v.length >= 5).map(([k, v]) => ({ ref: k, n: v.length, meanTotalResid: r3(mean(v.map((x) => x.resT))), se: r3(se(v.map((x) => x.resT))) })).sort((a, b) => b.meanTotalResid - a.meanTotalResid);
// predictive test: ref mean residual on older half vs crew residual on newer half
const refOld = {}; for (const [k, v] of Object.entries(refRes)) { const o = v.filter((x) => !x.newer).map((x) => x.resT); if (o.length >= 3) refOld[k] = mean(o); }
const crewPred = [], crewAct = [];
for (const r of rows.filter((r) => r.newer)) { const b = BOX.get(r.id); if (!b?.officials) continue; const v = b.officials.filter((o) => refOld[o] != null).map((o) => refOld[o]); if (v.length) { crewPred.push(mean(v)); crewAct.push(r.resT); } }
out.H17_referees = { refsWith5plus: refTable.length, top3: refTable.slice(0, 3), bottom3: refTable.slice(-3), anyRefAbsZgt2: refTable.filter((x) => x.se && Math.abs(x.meanTotalResid / x.se) > 2).length,
  oldHalfRefMean_predicts_newHalfTotalResid: ols(crewPred, crewAct) };

// H18 others: start time
out.H18_tipTimeUTC = { spread: recBy(SP, (x) => (Number(x.r.date.slice(11, 13)) < 1 || Number(x.r.date.slice(11, 13)) >= 20 ? 'early(<=7pmET)' : 'late')), total: recBy(TO, (x) => (Number(x.r.date.slice(11, 13)) < 1 || Number(x.r.date.slice(11, 13)) >= 20 ? 'early(<=7pmET)' : 'late')) };
// H19 ML and spread disagree with each other (our ML pick team != our spread pick team)
out.H19_mlSpreadConsistency = { spreadWhenSameTeamAsML: rec(SP.filter((x) => (x.pickHome) === x.r.ml.pickHome)), spreadWhenOppositeOfML: rec(SP.filter((x) => (x.pickHome) !== x.r.ml.pickHome)) };
// H20 wider history: alt-line picks in nba-picks-log
const alt = (PICKSLOG.picks || []).filter((p) => ['spread', 'total', 'teamTotal'].includes(p.fam) && (p.status === 'hit' || p.status === 'miss'));
out.H20_altLinePicksLog = { byFam: recBy(alt.map((p) => ({ fam: p.fam, hit: p.status === 'hit', p: p.p })), (x) => x.fam),
  byFamBand: recBy(alt.map((p) => ({ fam: p.fam, hit: p.status === 'hit', p: p.p })), (x) => x.fam + '_' + band(x.p, [0.6, 0.7, 0.8, 0.9])) };

// ---------- H21 rules: fit on older half, test on newer half ----------
const OLD = (a) => a.filter((x) => !x.r.newer), NEW = (a) => a.filter((x) => x.r.newer);
const rules = [];
const addRule = (market, name, fn) => rules.push({ market, name, fn }); // fn(list) -> array of {hit,u}
// spread
addRule('spread', 'baseline(all our picks)', (l) => l);
for (const X of [1, 2, 3, 4, 5, 6]) addRule('spread', `edge>=${X}`, (l) => l.filter((x) => Math.abs(x.ours - x.bookM) >= X));
for (const X of [1, 2, 3]) addRule('spread', `edge<${X}`, (l) => l.filter((x) => Math.abs(x.ours - x.bookM) < X));
addRule('spread', 'fade all', (l) => l.map((x) => ({ ...x, hit: !x.hit, u: !x.hit ? 100 / 110 : -1 })));
addRule('spread', 'home picks only', (l) => l.filter((x) => x.pickHome));
addRule('spread', 'away picks only', (l) => l.filter((x) => !x.pickHome));
addRule('spread', 'dog (taking points) only', (l) => l.filter((x) => x.dog));
addRule('spread', 'fav (laying) only', (l) => l.filter((x) => !x.dog));
addRule('spread', 'p>=0.55', (l) => l.filter((x) => x.p >= 0.55));
addRule('spread', 'p>=0.6', (l) => l.filter((x) => x.p >= 0.6));
addRule('spread', 'always home', (l) => l.map((x) => { const hit = x.r.actM + (-x.bookM) > 0; return { ...x, hit, u: hit ? 100 / 110 : -1 }; }));
addRule('spread', 'always dog', (l) => l.map((x) => { const homeDog = x.bookM < 0; const hit = homeDog ? x.r.actM - x.bookM > 0 : -(x.r.actM - x.bookM) > 0; return { ...x, hit, u: hit ? 100 / 110 : -1 }; }));
addRule('spread', 'skip when pick team has surprise absence', (l) => l.filter((x) => !(x.r.absMin && x.r.absMin[pickSide(x)].surprise > 0)));
addRule('spread', 'skip when any rotation absence >=15min either side', (l) => l.filter((x) => !(x.r.absMin && (x.r.absMin.home.all >= 15 || x.r.absMin.away.all >= 15))));
addRule('spread', 'skip B2B games', (l) => l.filter((x) => x.r.homeRest !== 1 && x.r.awayRest !== 1));
// total
addRule('total', 'baseline(all our picks)', (l) => l);
for (const X of [1, 2, 3, 4, 5]) addRule('total', `edge>=${X}`, (l) => l.filter((x) => x.edge >= X));
addRule('total', 'fade all', (l) => l.map((x) => ({ ...x, hit: !x.hit, u: !x.hit ? 100 / 110 : -1 })));
addRule('total', 'unders only', (l) => l.filter((x) => x.side === 'under'));
addRule('total', 'overs only', (l) => l.filter((x) => x.side === 'over'));
addRule('total', 'always over', (l) => l.map((x) => { const hit = x.r.actT > x.line; return { ...x, hit, u: hit ? 100 / 110 : -1 }; }));
addRule('total', 'always under', (l) => l.map((x) => { const hit = x.r.actT < x.line; return { ...x, hit, u: hit ? 100 / 110 : -1 }; }));
addRule('total', 'p>=0.55', (l) => l.filter((x) => x.p >= 0.55));
// ml
addRule('ml', 'baseline(all our picks)', (l) => l.filter((x) => x.odds != null));
for (const t of [0.55, 0.6, 0.65, 0.7]) addRule('ml', `p>=${t}`, (l) => l.filter((x) => x.odds != null && x.p >= t));
addRule('ml', 'favourites only', (l) => l.filter((x) => x.odds != null && x.fav));
addRule('ml', 'dogs only', (l) => l.filter((x) => x.odds != null && !x.fav));
addRule('ml', 'value only (our p > implied)', (l) => l.filter((x) => x.impl != null && x.p > x.impl));
addRule('ml', 'value >= 3pts', (l) => l.filter((x) => x.impl != null && x.p - x.impl >= 0.03));
addRule('ml', 'value >= 6pts', (l) => l.filter((x) => x.impl != null && x.p - x.impl >= 0.06));
addRule('ml', 'odds >= -200 only', (l) => l.filter((x) => x.odds != null && x.odds >= -200));
const MK = { spread: SP, total: TO, ml: ML };
const ruleRes = rules.map((ru) => {
  const o = ru.fn(OLD(MK[ru.market])), n = ru.fn(NEW(MK[ru.market]));
  return { market: ru.market, rule: ru.name, older: rec(o), newer: rec(n) };
});
const best = {};
for (const m of ['spread', 'total', 'ml']) {
  const cand = ruleRes.filter((x) => x.market === m && x.older.n >= 15);
  const key = m === 'ml' ? (x) => x.older.roi : (x) => x.older.rate;
  cand.sort((a, b) => key(b) - key(a));
  const base = ruleRes.find((x) => x.market === m && x.rule.startsWith('baseline'));
  best[m] = { chosenOnOlder: cand[0], baselineNewer: base.newer, gainNewer_rate: r3(cand[0].newer.rate - base.newer.rate), gainNewer_roi: r3((cand[0].newer.roi ?? 0) - (base.newer.roi ?? 0)) };
}
// model adjustments fit on older half
const shiftTest = (list, adj, isTotal) => list.map((x) => {
  if (isTotal) { const t = x.ours + adj(x); const over = t > x.line; if (t === x.line) return null; const hit = over ? x.r.actT > x.line : x.r.actT < x.line; return { hit, u: hit ? 100 / 110 : -1, r: x.r }; }
  const m = x.ours + adj(x); if (m === x.bookM) return null; const home = m > x.bookM; const hit = home ? x.r.actM - x.bookM > 0 : x.r.actM - x.bookM < 0; return { hit, u: hit ? 100 / 110 : -1, r: x.r };
}).filter(Boolean);
const oldSP = OLD(SP), newSP = NEW(SP), oldTO = OLD(TO), newTO = NEW(TO);
const cHome = mean(oldSP.map((x) => x.r.actM - x.ours));
const cTot = mean(oldTO.map((x) => x.r.actT - x.ours));
const bOld = ols(oldSP.map((x) => x.ours - x.bookM), oldSP.map((x) => x.r.actM - x.bookM));
const tBias = teamBiasFrom(res2627.filter((r) => Date.parse(r.date) < splitDate), 10);
const absSlope = ols(absRows.filter((r) => !r.newer).map((r) => (r.absMin.away.surprise - r.absMin.home.surprise) / 10), absRows.filter((r) => !r.newer).map((r) => r.resM));
out.H21_rules = {
  split: { olderN: { spread: oldSP.length, total: oldTO.length, ml: OLD(ML).length }, newerN: { spread: newSP.length, total: newTO.length, ml: NEW(ML).length }, newerFrom: rows[half].date },
  all: ruleRes, bestByOlder: best,
  modelAdjustments: {
    homeShift: { fitOld: r3(cHome), newer: rec(shiftTest(newSP, () => cHome)), newerBaseline: rec(newSP) },
    totalShift: { fitOld: r3(cTot), newer: rec(shiftTest(newTO, () => cTot, true)), newerBaseline: rec(newTO) },
    teamBias_k10_fromResultsBeforeSplit: { newer: rec(shiftTest(newSP, (x) => (tBias[x.r.home] || 0) - (tBias[x.r.away] || 0))) },
    surpriseAbsenceSlope_fitOld: { slopePer10min: absSlope?.slope, newer: rec(shiftTest(newSP, (x) => (x.r.absMin ? (x.r.absMin.away.surprise - x.r.absMin.home.surprise) / 10 * (absSlope?.slope || 0) : 0))) },
    blendTowardBook_fitOld: { b: bOld?.slope, note: 'blend changes pick side only via intercept; side = sign(intercept + b*(ours-book))', newer: rec(newSP.map((x) => { const pred = bOld.intercept + bOld.slope * (x.ours - x.bookM); const home = pred > 0; const hit = home ? x.r.actM - x.bookM > 0 : x.r.actM - x.bookM < 0; return { hit, u: hit ? 100 / 110 : -1 }; })) },
  },
};

// ranked misses: list each spread miss with flags for context
out.spreadMissDetail = SP.filter((x) => !x.hit).map((x) => ({ id: x.r.id, day: x.r.day, pick: ABBR[x.pickHome ? x.r.home : x.r.away], line: x.line, edge: r3(Math.abs(x.ours - x.bookM)),
  pickPerspResid: r3((x.pickHome ? 1 : -1) * x.r.resM), finalMargin: x.r.actM, blowout: Math.abs(x.r.actM) >= 15, q4Flip: x.q3Hit === true,
  pickSurpriseMin: x.r.absMin ? r3(x.r.absMin[pickSide(x)].surprise) : null, pickMissingMin: x.r.absMin ? r3(x.r.absMin[pickSide(x)].all) : null, oppMissingMin: x.r.absMin ? r3(x.r.absMin[oppSide(x)].all) : null }));
// attribution of misses (non-exclusive flags)
const misses = out.spreadMissDetail;
out.missAttribution_spread = { misses: misses.length, missBy10plus: misses.filter((m) => m.pickPerspResid <= -10).length, blowout: misses.filter((m) => m.blowout).length, q4Flip: misses.filter((m) => m.q4Flip).length,
  pickTeamSurpriseAbsence: misses.filter((m) => m.pickSurpriseMin > 0).length, pickTeamAnyAbsence15: misses.filter((m) => m.pickMissingMin >= 15).length, smallEdgeLt2: misses.filter((m) => m.edge < 2).length };
const hits = SP.filter((x) => x.hit);
out.missAttribution_spread.compare_hits = { hits: hits.length, pickTeamSurpriseAbsence: hits.filter((x) => x.r.absMin && x.r.absMin[pickSide(x)].surprise > 0).length, pickTeamAnyAbsence15: hits.filter((x) => x.r.absMin && x.r.absMin[pickSide(x)].all >= 15).length, smallEdgeLt2: hits.filter((x) => Math.abs(x.ours - x.bookM) < 2).length, blowout: hits.filter((x) => Math.abs(x.r.actM) >= 15).length };

fs.writeFileSync(`${ROOT}/data/rc-n1-audit.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ sanity: out.sanity, overall: out.overall, best: out.H21_rules.bestByOlder }, null, 1));
