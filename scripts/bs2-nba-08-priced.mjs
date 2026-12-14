// bs2-nba-08-priced: market-analyst look at picks priced >= 1.55 decimal (owner's counting rule).
// For EVERY game with a stored closing price, every side (ML home/away, spread home/away, over/under) gets OUR chance from
// walk-forward box-score formulas (t70 replay state). Prices are used ONLY to filter (>= 1.55, edge vs break-even) and to grade ROI.
// Primary chances are calibrated on box-score history only (no lines, no prices); a Platt variant fitted on the OLDER 60% of
// priced games (blend with the product projection where the mainline log has it) is a secondary check.
// Usage: node scripts/bs2-nba-08-priced.mjs   (fetches oddssmash.github.io odds + mainline log, keeps a snapshot)
import fs from "node:fs";
import path from "node:path";
import { ROOT, r3, sig, logit, phi, loadGames, replay, fitLogit, fitOLS } from "./t70-nba-lib.mjs";

const SNAP = path.join(ROOT, "data", "bs2-nba-08-snapshot.json"), OUT = path.join(ROOT, "data", "bs2-nba-08-priced.json");
const SITE = "https://oddssmash.github.io/nba/data";
async function getJ(u) { const r = await fetch(u); if (!r.ok) throw new Error(u + " " + r.status); return r.json(); }
let snap;
try { const [odds, log] = await Promise.all([getJ(SITE + "/odds.json"), getJ(SITE + "/mainline-log.json")]);
  snap = { fetched: new Date().toISOString(), closing: odds.closing, propsNote: odds.note, propsStored: odds.props, log: { updated: log.updated, games: log.games.map(({ props, ...g }) => g) } };
  fs.writeFileSync(SNAP, JSON.stringify(snap)); } catch (e) { console.log("fetch failed, using snapshot:", e.message); snap = JSON.parse(fs.readFileSync(SNAP, "utf8")); }

const CL = snap.closing, LOGG = new Map(snap.log.games.map((g) => [String(g.game), g]));
const dec = (am) => (am == null ? null : am > 0 ? 1 + am / 100 : 1 + 100 / -am);
const games = loadGames(), byId = new Map(games.map((g) => [String(g.id), g]));
const pricedIds = Object.keys(CL).filter((id) => byId.get(id)?.completed);
const pdays = pricedIds.map((id) => byId.get(id).date.slice(0, 10)).sort(), CUT = pdays[Math.floor(pdays.length * 0.6)];
const FLOOR = 1.55;

// ---- own small team-scoring state (EW points for/against) + rest + last margin, updated after each game
const TS = new Map(), LAST = new Map(); let season = null;
const ts = (t) => TS.get(t) || TS.set(t, { pf: 113, pa: 113, n: 0 }).get(t);
const predTotal = (h, a) => { const H = ts(h), A = ts(a); return (H.pf + A.pa) / 2 + (A.pf + H.pa) / 2; };
const ctxExtra = (t, day) => { const l = LAST.get(t); return { rest: l ? (Date.parse(day) - Date.parse(l.day)) / 864e5 : 4, lastMargin: l ? l.margin : null }; };

// ---- pass 1: history rows (box scores before CUT) for game models: win logit, margin OLS, total OLS; residual SDs
const hist = [];
const pre1 = (g, ctx) => { const day = g.date.slice(0, 10), H = String(g.home), A = String(g.away);
  if (g.season !== season) { season = g.season; for (const x of TS.values()) { x.pf = 113 + 0.6 * (x.pf - 113); x.pa = 113 + 0.6 * (x.pa - 113); x.n = 0; } }
  const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  const tf = ctx.team(H, A, day, g.season, (id) => !play.has(id));
  const row = { id: String(g.id), day, H, A, x: [1, tf.mNet, tf.eloD, tf.avD], pt: predTotal(H, A), nH: tf.nH, nA: tf.nA, eH: ctxExtra(H, day), eA: ctxExtra(A, day), hs: g.hs, as: g.as, season: g.season, stype: g.stype };
  hist.push(row);
  const a = 0.08; for (const [t, f, ag] of [[H, g.hs, g.as], [A, g.as, g.hs]]) { const x = ts(t); x.pf += a * (f - x.pf); x.pa += a * (ag - x.pa); x.n++; }
  LAST.set(H, { day, margin: g.hs - g.as }); LAST.set(A, { day, margin: g.as - g.hs }); };
replay(games, pre1);
const train = hist.filter((r) => r.day < CUT && [2, 3].includes(r.stype) && r.nH >= 3 && r.nA >= 3);
const mlB = fitLogit(train.map((r) => r.x), train.map((r) => (r.hs > r.as ? 1 : 0)), 0), marB = fitOLS(train.map((r) => r.x), train.map((r) => r.hs - r.as));
const totB = fitOLS(train.map((r) => [1, r.pt]), train.map((r) => r.hs + r.as));
const dot = (x, b) => x.reduce((s, v, j) => s + v * b[j], 0);
const sdOf = (f) => Math.sqrt(train.reduce((s, r) => s + f(r) ** 2, 0) / train.length);
const sdM = sdOf((r) => r.hs - r.as - dot(r.x, marB)), sdT = sdOf((r) => r.hs + r.as - dot([1, r.pt], totB));

// ---- candidates: every side of every priced game
const H = new Map(hist.map((r) => [r.id, r])), C = [];
let pushes = 0;
for (const id of pricedIds) { const r = H.get(id), x = CL[id], g = byId.get(id); if (!r || r.nH < 3 || r.nA < 3) continue;
  const half = r.day < CUT ? "older" : "newer", pH = sig(dot(r.x, mlB)), mH = dot(r.x, marB), tH = dot([1, r.pt], totB), lg = LOGG.get(id);
  const prodPH = lg?.proj?.pHome ?? null, prodM = lg?.proj ? lg.proj.hs - lg.proj.as : null, prodT = lg?.proj ? lg.proj.hs + lg.proj.as : null;
  const margin = g.hs - g.as, total = g.hs + g.as, base = { id, day: r.day, half, home: r.H, away: r.A };
  const ctxSide = (home) => { const me = home ? r.eH : r.eA, op = home ? r.eA : r.eH; return { restAdv: Math.min(me.rest, 4) - Math.min(op.rest, 4), meB2B: me.rest <= 1.1, opB2B: op.rest <= 1.1, myLastMargin: me.lastMargin }; };
  if (x.mlHome != null && x.mlAway != null) { const ih = 1 / dec(x.mlHome), ia = 1 / dec(x.mlAway);
    for (const home of [true, false]) { const odds = dec(home ? x.mlHome : x.mlAway), oOpen = x.open ? dec(home ? x.open.mlHome : x.open.mlAway) : null;
      C.push({ ...base, mk: "ml", side: home ? "home" : "away", odds, fair: (home ? ih : ia) / (ih + ia), p: home ? pH : 1 - pH, pBlendRaw: prodPH == null ? null : (home ? (prodPH + pH) / 2 : 1 - (prodPH + pH) / 2),
        dog: odds > dec(home ? x.mlAway : x.mlHome), moveTo: oOpen ? Math.sign(oOpen - odds) : 0, ...ctxSide(home), y: (home ? margin > 0 : margin < 0) ? 1 : 0 }); } }
  if (x.spreadHome != null && x.spreadOddsHome != null && x.spreadOddsAway != null) { const cov = margin + x.spreadHome; if (cov === 0) pushes++;
    for (const home of [true, false]) { const gap = home ? mH + x.spreadHome : -(mH + x.spreadHome), ih = 1 / dec(x.spreadOddsHome), ia = 1 / dec(x.spreadOddsAway);
      C.push({ ...base, mk: "spread", side: home ? "home" : "away", line: home ? x.spreadHome : -x.spreadHome, odds: dec(home ? x.spreadOddsHome : x.spreadOddsAway), fair: (home ? ih : ia) / (ih + ia),
        p: phi(gap / sdM), gap, gapBlend: prodM == null ? null : (home ? 1 : -1) * ((mH + prodM) / 2 + x.spreadHome), dog: (home ? x.spreadHome : -x.spreadHome) > 0,
        moveTo: x.open?.spreadHome != null ? Math.sign((home ? 1 : -1) * (x.spreadHome - x.open.spreadHome)) : 0, ...ctxSide(home), y: cov === 0 ? null : (home ? cov > 0 : cov < 0) ? 1 : 0 }); } }
  if (x.total != null && x.overOdds != null && x.underOdds != null) { if (total === x.total) pushes++;
    const lastBlow = Math.max(Math.abs(r.eH.lastMargin ?? 0), Math.abs(r.eA.lastMargin ?? 0)) >= 20, bothB2B = r.eH.rest <= 1.1 || r.eA.rest <= 1.1;
    for (const over of [true, false]) { const gap = over ? tH - x.total : x.total - tH, io = 1 / dec(x.overOdds), iu = 1 / dec(x.underOdds);
      C.push({ ...base, mk: "total", side: over ? "over" : "under", line: x.total, odds: dec(over ? x.overOdds : x.underOdds), fair: (over ? io : iu) / (io + iu), p: phi(gap / sdT), gap,
        gapBlend: prodT == null ? null : over ? (tH + prodT) / 2 - x.total : x.total - (tH + prodT) / 2, lastBlow, anyB2B: bothB2B,
        moveTo: x.open?.total != null ? Math.sign((over ? -1 : 1) * (x.total - x.open.total)) : 0, y: total === x.total ? null : (over ? total > x.total : total < x.total) ? 1 : 0 }); } } }
const G = C.filter((c) => c.y != null);

// ---- secondary: Platt calibration on the OLDER half only (blend with product projection where present, else own formula)
const platt = {}; const cx = (c) => c.mk === "ml" ? [1, logit(c.pBlendRaw ?? c.p)] : [1, c.gapBlend ?? c.gap];
for (const mk of ["ml", "spread", "total"]) { const xs = G.filter((c) => c.mk === mk && c.half === "older"); platt[mk] = fitLogit(xs.map(cx), xs.map((c) => c.y), 2, mk === "ml" ? [0, 1] : [0, 0.05]); }
for (const c of C) c.pPlatt = sig(dot(cx(c), platt[c.mk]));

// ---- stats
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(m - w), r3(m + w)]; };
const st = (xs) => { const n = xs.length, h = xs.reduce((a, c) => a + c.y, 0), be = n ? xs.reduce((a, c) => a + 1 / c.odds, 0) / n : null;
  const roi = n ? xs.reduce((a, c) => a + (c.y ? c.odds - 1 : -1), 0) / n : null;
  // ROI 95% interval (normal approx on per-pick profit)
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, c) => a + ((c.y ? c.odds - 1 : -1) - roi) ** 2, 0) / (n - 1)) : null;
  return { n, hit: h, rate: n ? r3(h / n) : null, ci95: wilson(h, n), breakEven: r3(be), marginVsBreakEven: n ? r3(h / n - be) : null, roi: r3(roi), roiCi95: sd ? [r3(roi - 1.96 * sd / Math.sqrt(n)), r3(roi + 1.96 * sd / Math.sqrt(n))] : null,
    meanOurP: n ? r3(xs.reduce((a, c) => a + c.p, 0) / n) : null, meanOdds: n ? r3(xs.reduce((a, c) => a + c.odds, 0) / n) : null }; };
const split = (xs) => ({ older: st(xs.filter((c) => c.half === "older")), newer: st(xs.filter((c) => c.half === "newer")), all: st(xs) });
const at = G.filter((c) => c.odds >= FLOOR);
const DAYS = { older: new Set(G.filter((c) => c.half === "older").map((c) => c.day)).size, newer: new Set(G.filter((c) => c.half === "newer").map((c) => c.day)).size };

// calibration check of our own chance on all sides at >= 1.55 (how honest is p?)
const calib = (key) => Object.fromEntries([[0, 0.4], [0.4, 0.5], [0.5, 0.55], [0.55, 0.6], [0.6, 0.65], [0.65, 0.7], [0.7, 1.01]].map(([a, b]) => { const q = at.filter((c) => c[key] >= a && c[key] < b);
  return [a + "-" + Math.min(b, 1), { n: q.length, stated: q.length ? r3(q.reduce((s, c) => s + c[key], 0) / q.length) : null, real: q.length ? r3(q.reduce((s, c) => s + c.y, 0) / q.length) : null, priceFair: q.length ? r3(q.reduce((s, c) => s + c.fair, 0) / q.length) : null }]; }));

// ---- rule grid: market x probability source x edge-over-break-even margin (also absolute chance floors). Chosen on OLDER only.
const MKS = { all: () => true, ml: (c) => c.mk === "ml", spread: (c) => c.mk === "spread", total: (c) => c.mk === "total", mlShortFav: (c) => c.mk === "ml" && !c.dog && c.odds < 1.8, mlDog: (c) => c.mk === "ml" && c.dog };
const grid = [];
for (const [mkName, mf] of Object.entries(MKS)) for (const src of ["p", "pPlatt"]) {
  for (const m of [0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.15]) { const q = at.filter((c) => mf(c) && c[src] - 1 / c.odds >= m); grid.push({ rule: `${mkName}|${src}|edge>=${m}`, ...split(q) }); }
  for (const T of [0.6, 0.65, 0.7, 0.75]) { const q = at.filter((c) => mf(c) && c[src] >= T && c[src] > 1 / c.odds); grid.push({ rule: `${mkName}|${src}|p>=${T}&beatsBE`, ...split(q) }); } }
const eligible = grid.filter((g) => g.older.n >= 15);
const bestOlderRoi = eligible.slice().sort((a, b) => b.older.roi - a.older.roi)[0];
const bestOlderHit = eligible.slice().sort((a, b) => b.older.rate - a.older.rate)[0];
const reach65 = grid.filter((g) => g.older.n >= 10 && g.older.rate >= 0.65).map((g) => ({ rule: g.rule, older: [g.older.n, g.older.rate], newer: [g.newer.n, g.newer.rate, g.newer.ci95, g.newer.roi] }));

// ---- market-analyst slices (no model; price + context only), all at >= 1.55
const slices = {
  ml_price_1p55_1p8: (c) => c.mk === "ml" && c.odds < 1.8, ml_price_1p8_2p2: (c) => c.mk === "ml" && c.odds >= 1.8 && c.odds < 2.2, ml_price_2p2_3: (c) => c.mk === "ml" && c.odds >= 2.2 && c.odds < 3, ml_price_3plus: (c) => c.mk === "ml" && c.odds >= 3,
  ml_homeDog: (c) => c.mk === "ml" && c.dog && c.side === "home", ml_roadDog: (c) => c.mk === "ml" && c.dog && c.side === "away", ml_shortFav: (c) => c.mk === "ml" && !c.dog,
  ml_dog_restAdv: (c) => c.mk === "ml" && c.dog && c.restAdv > 0, ml_dog_oppB2B: (c) => c.mk === "ml" && c.dog && c.opB2B && !c.meB2B, ml_steamSide: (c) => c.mk === "ml" && c.moveTo > 0, ml_driftSide: (c) => c.mk === "ml" && c.moveTo < 0,
  sp_homeDog: (c) => c.mk === "spread" && c.dog && c.side === "home", sp_roadDog: (c) => c.mk === "spread" && c.dog && c.side === "away", sp_fav: (c) => c.mk === "spread" && !c.dog,
  sp_bigDog9plus: (c) => c.mk === "spread" && c.line >= 9, sp_restAdv: (c) => c.mk === "spread" && c.restAdv > 0, sp_afterBlowoutLoss: (c) => c.mk === "spread" && c.myLastMargin != null && c.myLastMargin <= -20,
  sp_steamSide: (c) => c.mk === "spread" && c.moveTo > 0,
  tot_over: (c) => c.mk === "total" && c.side === "over", tot_under: (c) => c.mk === "total" && c.side === "under", tot_under_afterBlowout: (c) => c.mk === "total" && c.side === "under" && c.lastBlow,
  tot_over_afterBlowout: (c) => c.mk === "total" && c.side === "over" && c.lastBlow, tot_under_anyB2B: (c) => c.mk === "total" && c.side === "under" && c.anyB2B, tot_steamSide: (c) => c.mk === "total" && c.moveTo > 0,
};
const sliceOut = Object.fromEntries(Object.entries(slices).map(([k, f]) => { const q = at.filter(f); return [k, { ...split(q), withOurEdge: split(q.filter((c) => c.p > 1 / c.odds)) }]; }));

const coverage = { pricedGames: pricedIds.length, gamesWithModel: new Set(C.map((c) => c.id)).size, sides: C.length, gradedSides: G.length, pushes, sidesAtFloor: at.length,
  atFloorByMarket: Object.fromEntries(["ml", "spread", "total"].map((m) => [m, at.filter((c) => c.mk === m).length])), gamesWithProductProjection: new Set(C.filter((c) => c.pBlendRaw != null || c.gapBlend != null).map((c) => c.id)).size,
  props: { testable: false, reason: "odds.json stores only prop LINES for games in the next 30 hours (no over/under price, no closing history), so props cannot be filtered at >= 1.55 or graded for ROI yet.", storedNow: snap.propsStored } };
const out = { made: new Date().toISOString(), snapshotFetched: snap.fetched, cutDay: CUT, days: DAYS, floor: FLOOR, coverage,
  models: { trainRows: train.length, mlLogit: mlB.map(r3), marginOLS: marB.map(r3), totalOLS: totB.map(r3), sdMargin: r3(sdM), sdTotal: r3(sdT), plattOlder: Object.fromEntries(Object.entries(platt).map(([k, v]) => [k, v.map(r3)])) },
  baselineAllSidesAtFloor: split(at), byMarketAtFloor: Object.fromEntries(["ml", "spread", "total"].map((m) => [m, split(at.filter((c) => c.mk === m))])),
  calibrationAtFloor: { ownP: calib("p"), plattP: calib("pPlatt") },
  ruleGrid: grid, chosenOnOlder: { bestRoi: bestOlderRoi, bestHit: bestOlderHit }, rulesReaching65onOlder: reach65, marketSlices: sliceOut,
  volume: { sidesAtFloorPerDay: { older: r3(at.filter((c) => c.half === "older").length / DAYS.older), newer: r3(at.filter((c) => c.half === "newer").length / DAYS.newer) } } };
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
const s = JSON.stringify;
console.log("cut", CUT, s(DAYS), s(coverage.atFloorByMarket), "sides", G.length, "atFloor", at.length, "pushes", pushes, "sdM", r3(sdM), "sdT", r3(sdT));
console.log("baseline", s(out.baselineAllSidesAtFloor)); for (const m of ["ml", "spread", "total"]) console.log(m, s(out.byMarketAtFloor[m]));
console.log("calib own", s(out.calibrationAtFloor.ownP)); console.log("calib platt", s(out.calibrationAtFloor.plattP));
console.log("bestRoi", s(bestOlderRoi)); console.log("bestHit", s(bestOlderHit)); console.log("reach65", s(reach65));
for (const g of grid) console.log(g.rule.padEnd(36), "O", s([g.older.n, g.older.rate, g.older.roi]), "N", s([g.newer.n, g.newer.rate, g.newer.ci95, g.newer.roi]));
for (const [k, v] of Object.entries(sliceOut)) console.log(k.padEnd(24), "O", s([v.older.n, v.older.rate, v.older.breakEven, v.older.roi]), "N", s([v.newer.n, v.newer.rate, v.newer.breakEven, v.newer.roi, v.newer.ci95]), "edge N", s([v.withOurEdge.newer.n, v.withOurEdge.newer.rate, v.withOurEdge.newer.roi]));

// ---- sensitivity of the two market slices that looked best (decided after seeing the slice table, so treat as exploratory)
const sens = { spreadDogLineAtLeast: {}, spreadDogPlusOurModel: {}, mlPriceAtLeast: {} };
for (const k of [1, 3, 5, 7, 8, 9, 10, 11, 12]) sens.spreadDogLineAtLeast[k] = split(at.filter((c) => c.mk === "spread" && c.line >= k));
for (const k of [5, 7, 9]) { sens.spreadDogPlusOurModel["line>=" + k + "&ourGap>0"] = split(at.filter((c) => c.mk === "spread" && c.line >= k && c.gap > 0));
  sens.spreadDogPlusOurModel["line>=" + k + "&ourGap<=0"] = split(at.filter((c) => c.mk === "spread" && c.line >= k && c.gap <= 0)); }
for (const k of [2.5, 3, 4, 5]) sens.mlPriceAtLeast[k] = split(at.filter((c) => c.mk === "ml" && c.odds >= k));
const pBin = (h, n, p) => { let s = 0, t = Math.pow(1 - p, n); for (let i = 0; i <= n; i++) { if (i >= h) s += t; t *= ((n - i) / (i + 1)) * (p / (1 - p)); } return r3(s); }; // P(X >= h | break-even)
sens.oneSidedP_vsBreakEven = Object.fromEntries(Object.entries(sens.spreadDogLineAtLeast).map(([k, v]) => [k, { all: pBin(v.all.hit, v.all.n, v.all.breakEven), newer: pBin(v.newer.hit, v.newer.n, v.newer.breakEven) }]));
out.sensitivity = sens; fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
for (const [g, o] of Object.entries(sens)) for (const [k, v] of Object.entries(o)) console.log("sens", g, k, v.older ? s({ O: [v.older.n, v.older.rate, v.older.roi], N: [v.newer.n, v.newer.rate, v.newer.ci95, v.newer.roi], A: [v.all.n, v.all.rate, v.all.ci95, v.all.roi] }) : s(v));

// ---- dump graded sides for the variant sweep (scripts/bs2-nba-08-strange.mjs)
fs.writeFileSync(path.join(ROOT, "data", "bs2-nba-08-sides.json"), JSON.stringify({ cutDay: CUT, days: DAYS, sides: G.map((c) => ({ id: c.id, day: c.day, half: c.half, mk: c.mk, side: c.side, line: c.line ?? null, odds: r3(c.odds), p: r3(c.p), pPlatt: r3(c.pPlatt), dog: c.dog, restAdv: c.restAdv ?? null, moveTo: c.moveTo, y: c.y })) }));
