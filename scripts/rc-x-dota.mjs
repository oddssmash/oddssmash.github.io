// rc-x-dota.mjs — reverse-check X: why recent Dota 2 series picks were wrong.
// Read-only audit of the site's own published walk-forward predictions (public-dota2/data/history.json, results.json,
// series/*.json, data/dota2/lines.json, data/dota2/pretip.json) joined to the raw games in data/dota2/matches.json.
// Writes data/rc-x-dota.json only. No network.
//   node scripts/rc-x-dota.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const rd = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const DAY = 86400;

const HIST = rd("public-dota2/data/history.json");
const M = rd("data/dota2/matches.json").matches;
const TEAMS = rd("data/dota2/teams.json");
const LEAGUES = rd("data/dota2/leagues.json");
const PATCHES = rd("data/dota2/patches.json").patches.map((p) => ({ patch: p.patch, t: Date.parse(p.date) / 1000 })).sort((a, b) => a.t - b.t);
const LINES = rd("data/dota2/lines.json");
const PRETIP = rd("data/dota2/pretip.json");
const tname = (id) => TEAMS[id]?.name || `Team ${id}`;
const leagueByName = new Map(Object.values(LEAGUES).map((l) => [l.name, l]));

// ---------- rebuild series exactly as model.mjs does (team a = Radiant of game 1, date = first game)
const BO = { 0: 1, 1: 3, 2: 5, 3: 2 };
const SER = new Map();
for (const g of M) {
  g.team = [g.r, g.d];
  g.lineup = { r: [], d: [] };
  for (const p of (g.pl || "").split(",")) { const [acc, hero, slot] = p.split(":"); if (!acc) continue; (+slot < 128 ? g.lineup.r : g.lineup.d).push(+acc); }
  g.kills = (g.pl || "").split(",").reduce((a, p) => a + (+p.split(":")[3] || 0), 0);
  const k = g.sid ? `s${g.sid}` : `g${g.id}`;
  if (!SER.has(k)) SER.set(k, { key: k, games: [], bo: BO[g.st] ?? 1, lg: g.lg });
  SER.get(k).games.push(g);
}
const serByJoin = new Map();
for (const s of SER.values()) {
  s.games.sort((a, b) => a.t - b.t); s.a = s.games[0].r; s.b = s.games[0].d; s.t = s.games[0].t;
  if (s.games.some((g) => !g.team.includes(s.a) || !g.team.includes(s.b))) continue;
  const wa = s.games.filter((g) => (g.rw ? g.r : g.d) === s.a).length;
  const key = [new Date(s.t * 1000).toISOString().slice(0, 10), tname(s.a), tname(s.b), wa, s.games.length - wa].join("|");
  serByJoin.set(key, serByJoin.has(key) ? "DUP" : s);
}

// ---------- per-team game timeline (for roster / stand-in checks and inactivity)
const teamGames = new Map();
for (const g of [...M].sort((a, b) => a.t - b.t)) for (const side of ["r", "d"]) {
  const id = g[side]; if (!teamGames.has(id)) teamGames.set(id, []); teamGames.get(id).push({ t: g.t, lu: g.lineup[side] });
}
// players in this series' first game that are NOT in the team's usual five (most frequent accounts over the prior 60 days, needs 5+ games)
const newPlayers = (teamId, t, lineup) => {
  const prior = (teamGames.get(teamId) || []).filter((x) => x.t < t - 3600 && x.t > t - 60 * DAY);
  if (prior.length < 5 || !lineup || lineup.length < 5) return null;
  const cnt = new Map(); for (const x of prior) for (const a of x.lu) cnt.set(a, (cnt.get(a) || 0) + 1);
  const core = new Set([...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map((x) => x[0]));
  return lineup.filter((a) => !core.has(a)).length;
};
const patchAt = (t) => { let p = null; for (const x of PATCHES) if (x.t <= t) p = x; return p; };

// ---------- join history to series
const rows = HIST.map((h, i) => ({ date: h[0], league: h[1], a: h[2], b: h[3], sa: h[4], sb: h[5], p: h[6], graded: h[7] === 1, sid: h[8], idx: i }));
rows.sort((x, y) => x.date.localeCompare(y.date) || y.idx - x.idx);
const prevByTeam = new Map(); // name -> list of {date, won, opp}
let joined = 0;
for (const r of rows) {
  const s = serByJoin.get([r.date, r.a, r.b, r.sa, r.sb].join("|"));
  r.s = s && s !== "DUP" ? s : null; if (r.s) joined++;
  const ha = prevByTeam.get(r.a) || [], hb = prevByTeam.get(r.b) || [];
  r.priorA = ha.length; r.priorB = hb.length;
  r.lastA = ha.at(-1)?.date || null; r.lastB = hb.at(-1)?.date || null;
  r.formA = ha.slice(-5); r.formB = hb.slice(-5);
  r.h2h = ha.filter((x) => x.opp === r.b && Date.parse(r.date) - Date.parse(x.date) < 180 * DAY * 1000);
  if (!prevByTeam.has(r.a)) prevByTeam.set(r.a, []); if (!prevByTeam.has(r.b)) prevByTeam.set(r.b, []);
  prevByTeam.get(r.a).push({ date: r.date, won: r.sa > r.sb, draw: r.sa === r.sb, opp: r.b });
  prevByTeam.get(r.b).push({ date: r.date, won: r.sb > r.sa, draw: r.sa === r.sb, opp: r.a });
}

const LAST = rows.at(-1).date;
const START90 = new Date(Date.parse(LAST) - 90 * DAY * 1000).toISOString().slice(0, 10);

// ---------- enrich graded series from the favourite's point of view
const enrich = (r) => {
  const favA = r.p >= 0.5, pf = favA ? r.p : 1 - r.p, y = favA ? r.sa > r.sb : r.sb > r.sa;
  const fav = favA ? r.a : r.b, dog = favA ? r.b : r.a;
  const o = { date: r.date, league: r.league, fav, dog, pf, y: y ? 1 : 0, score: favA ? [r.sa, r.sb] : [r.sb, r.sa], sid: r.sid,
    tier: leagueByName.get(r.league)?.tier || "unknown", priorFav: favA ? r.priorA : r.priorB, priorDog: favA ? r.priorB : r.priorA,
    restFav: (() => { const l = favA ? r.lastA : r.lastB; return l ? (Date.parse(r.date) - Date.parse(l)) / 864e5 : null; })(),
    dogForm: (favA ? r.formB : r.formA), favForm: (favA ? r.formA : r.formB),
    h2hFavLost: r.h2h.length ? r.h2h.filter((x) => (favA ? !x.won && !x.draw : x.won)).length : 0, h2hN: r.h2h.length };
  if (r.s) {
    const s = r.s, favId = favA ? s.a : s.b, dogId = favA ? s.b : s.a, g0 = s.games[0];
    o.bo = s.bo; o.favId = favId; o.dogId = dogId;
    const pt = patchAt(s.t); o.patch = pt?.patch || null; o.daysIntoPatch = pt ? (s.t - pt.t) / DAY : null;
    o.newFav = newPlayers(favId, s.t, g0.r === favId ? g0.lineup.r : g0.lineup.d);
    o.newDog = newPlayers(dogId, s.t, g0.r === dogId ? g0.lineup.r : g0.lineup.d);
    o.games = s.games.map((g, i) => { const favRad = g.r === favId, won = (g.rw ? g.r : g.d) === favId; const ga = (g.ga || []).map((v) => (v == null ? null : favRad ? v : -v));
      return { n: i + 1, favSide: favRad ? "Radiant" : "Dire", won: won ? 1 : 0, min: Math.round(g.dur / 60), ga15: ga[0] ?? null, ga30: ga[1] ?? null, ga45: ga[2] ?? null, id: g.id, kills: g.kills }; });
  }
  return o;
};
const graded = rows.filter((r) => r.graded && r.sa !== r.sb).map(enrich);
const W90 = graded.filter((x) => x.date >= START90);

// ---------- stats helpers
const stat = (arr) => { const n = arr.length; if (!n) return { n: 0 };
  const hit = arr.reduce((a, x) => a + x.y, 0), said = arr.reduce((a, x) => a + x.pf, 0), v = arr.reduce((a, x) => a + x.pf * (1 - x.pf), 0);
  const brier = arr.reduce((a, x) => a + (x.pf - x.y) ** 2, 0) / n;
  return { n, hit, rate: r3(hit / n), said: r3(said / n), resid: r3((hit - said) / n), z: r3((hit - said) / Math.sqrt(v || 1)), brier: r3(brier) }; };
const split = (arr, fn) => { const g = {}; for (const x of arr) { const k = fn(x); if (k == null) continue; (g[k] ||= []).push(x); } return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, stat(v)])); };
const band = (pf) => (pf < 0.6 ? "50-60" : pf < 0.7 ? "60-70" : pf < 0.8 ? "70-80" : pf < 0.9 ? "80-90" : "90+");
// two-group test on residual (actual - stated): difference and z
const contrast = (arr, fn, label) => { const A = arr.filter((x) => fn(x) === true), B = arr.filter((x) => fn(x) === false);
  const sa = stat(A), sb = stat(B); if (!sa.n || !sb.n) return { label, yes: sa, no: sb, note: "not enough data" };
  const va = A.reduce((a, x) => a + x.pf * (1 - x.pf), 0) / sa.n ** 2, vb = B.reduce((a, x) => a + x.pf * (1 - x.pf), 0) / sb.n ** 2;
  return { label, yes: sa, no: sb, residDiff: r3(sa.resid - sb.resid), zDiff: r3((sa.resid - sb.resid) / Math.sqrt(va + vb)) }; };

const out = { generated: "rc-x-dota.mjs", window: { start: START90, end: LAST }, joinRate: { joined, history: rows.length },
  counts: { gradedAll: graded.length, graded90: W90.length, graded90WithGames: W90.filter((x) => x.games).length },
  caveat: "history.json p = walk-forward series chance (ratings only use earlier games) but K/H/calibration were tuned on the same history; headline capped at 0.90. Only data/dota2/pretip.json entries are truly frozen before the match." };

// 1. hit rates
const slices = (arr) => ({
  overall: stat(arr),
  byBand: split(arr, (x) => band(x.pf)),
  byTier: split(arr, (x) => x.tier),
  byBo: split(arr, (x) => x.bo ?? null),
  byPatch: split(arr, (x) => x.patch ?? null),
  byLeague: Object.fromEntries(Object.entries(split(arr, (x) => x.league)).filter(([, v]) => v.n >= 8).sort((a, b) => a[1].resid - b[1].resid)),
});
out.series90 = slices(W90);
out.seriesAll = { overall: stat(graded), byBand: split(graded, (x) => band(x.pf)), byBo: split(graded, (x) => x.bo ?? null), byTier: split(graded, (x) => x.tier) };

// game level: did the series favourite win each game, by game number and side
const gameRows = (arr) => arr.filter((x) => x.games).flatMap((x) => x.games.map((g) => ({ ...g, pf: x.pf, bo: x.bo, y: g.won, prevWon: g.n > 1 ? x.games[g.n - 2].won : null })));
const G90 = gameRows(W90), GALL = gameRows(graded);
const gstat = (arr) => ({ n: arr.length, favWon: arr.reduce((a, x) => a + x.y, 0), rate: r3(arr.reduce((a, x) => a + x.y, 0) / (arr.length || 1)), seriesP: r3(arr.reduce((a, x) => a + x.pf, 0) / (arr.length || 1)) });
const gsplit = (arr, fn) => { const o = {}; for (const x of arr) { const k = fn(x); if (k == null) continue; (o[k] ||= []).push(x); } return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, gstat(v)])); };
out.games90 = { all: gstat(G90), byGameNo: gsplit(G90, (x) => x.n), byFavSide: gsplit(G90, (x) => x.favSide), afterFavWonPrev: gsplit(G90.filter((x) => x.n > 1), (x) => (x.prevWon ? "favWonPrev" : "favLostPrev")) };
out.gamesAll = { all: gstat(GALL), byGameNo: gsplit(GALL, (x) => x.n), byFavSide: gsplit(GALL, (x) => x.favSide), afterFavWonPrev: gsplit(GALL.filter((x) => x.n > 1), (x) => (x.prevWon ? "favWonPrev" : "favLostPrev")) };
// throws: games the favourite led at 15 / 30 by 3k+ but lost
const leadConv = (arr, k) => { const led = arr.filter((g) => g[k] != null && g[k] >= 3000); const trail = arr.filter((g) => g[k] != null && g[k] <= -3000);
  return { led3k: led.length, ledWon: r3(led.reduce((a, g) => a + g.y, 0) / (led.length || 1)), trail3k: trail.length, trailWon: r3(trail.reduce((a, g) => a + g.y, 0) / (trail.length || 1)) }; };
out.goldConversion = { at15_90: leadConv(G90, "ga15"), at30_90: leadConv(G90, "ga30"), at15_all: leadConv(GALL, "ga15") };

// map-winner market from series pages (game chance before draft pA and after draft pDraftA)
const SDIR = path.join(ROOT, "public-dota2/data/series");
const maps = [];
for (const f of fs.readdirSync(SDIR)) { const s = JSON.parse(fs.readFileSync(path.join(SDIR, f), "utf8")); if (!s.graded) continue;
  for (const g of s.games || []) { if (g.pA == null) continue; maps.push({ date: s.date.slice(0, 10), pA: g.pA, pD: g.pDraftA, winA: g.winA ? 1 : 0, aSide: g.aSide }); } }
const mstat = (arr, key) => { const a = arr.filter((x) => x[key] != null); const hit = a.filter((x) => (x[key] >= 0.5) === (x.winA === 1)).length;
  return { n: a.length, hit, rate: r3(hit / (a.length || 1)), brier: r3(a.reduce((s, x) => s + (x[key] - x.winA) ** 2, 0) / (a.length || 1)) }; };
const flips = maps.filter((x) => x.pD != null && (x.pA >= 0.5) !== (x.pD >= 0.5));
out.mapMarket = { preDraft: mstat(maps, "pA"), postDraft: mstat(maps, "pD"), draftFlipsFav: { n: flips.length, draftRight: flips.filter((x) => (x.pD >= 0.5) === (x.winA === 1)).length },
  byASide: { Radiant: mstat(maps.filter((x) => x.aSide === "Radiant"), "pA"), Dire: mstat(maps.filter((x) => x.aSide === "Dire"), "pA") },
  radiantWinRate: r3(maps.filter((x) => (x.aSide === "Radiant") === (x.winA === 1)).length / maps.length) };

// saved lines (series ML / map handicap / map total) and game markets graded from matches.json
const lr = { ml: [], hcap: [], total: [] }, gm = { winner: [], totalKills: [], duration: [], killsA: [], killsB: [], killHcap: [] };
const idsByName = new Map(); for (const [id, t] of Object.entries(TEAMS)) { if (!idsByName.has(t.name)) idsByName.set(t.name, []); idsByName.get(t.name).push(+id); }
for (const m of Object.values(LINES.matches)) {
  for (const k of ["ml", "hcap", "total"]) if (m.picks?.[k]?.result) lr[k].push({ p: m.picks[k].p, won: m.picks[k].result.won ? 1 : 0 });
  const ia = idsByName.get(m.a) || [], ib = idsByName.get(m.b) || [], t0 = Date.parse(m.date) / 1000;
  const s = [...SER.values()].find((s) => s.t && Math.abs(s.t - t0) < 1.5 * DAY && ((ia.includes(s.a) && ib.includes(s.b)) || (ia.includes(s.b) && ib.includes(s.a))));
  if (!s) continue; const aId = ia.includes(s.a) ? s.a : s.b;
  for (const [n, G] of Object.entries(m.games || {})) { const g = s.games[+n - 1]; if (!g) continue;
    const aRad = g.r === aId, aWon = (g.rw ? g.r : g.d) === aId; let kA = 0, kB = 0;
    for (const p of g.pl.split(",")) { const [, , slot, k] = p.split(":"); if ((+slot < 128) === aRad) kA += +k; else kB += +k; }
    gm.winner.push({ p: G.p, won: (G.side === "a") === aWon ? 1 : 0 });
    const mk = G.markets || {};
    if (mk.totalKills) gm.totalKills.push({ p: mk.totalKills.p, won: (kA + kB > mk.totalKills.line) === mk.totalKills.over ? 1 : 0 });
    if (mk.duration) gm.duration.push({ p: mk.duration.p, won: (g.dur / 60 > mk.duration.line) === mk.duration.over ? 1 : 0 });
    if (mk.killsA) gm.killsA.push({ p: mk.killsA.p, won: (kA > mk.killsA.line) === mk.killsA.over ? 1 : 0 });
    if (mk.killsB) gm.killsB.push({ p: mk.killsB.p, won: (kB > mk.killsB.line) === mk.killsB.over ? 1 : 0 });
    if (mk.killHcap) { const fm = mk.killHcap.fav === "a" ? kA - kB : kB - kA; gm.killHcap.push({ p: mk.killHcap.p, won: (fm > mk.killHcap.line) === mk.killHcap.takeFav ? 1 : 0 }); } } }
const ps = (a) => ({ n: a.length, won: a.reduce((s, x) => s + x.won, 0), rate: r3(a.reduce((s, x) => s + x.won, 0) / (a.length || 1)), said: r3(a.reduce((s, x) => s + x.p, 0) / (a.length || 1)) });
out.savedLines = { note: "data/dota2/lines.json picks; game markets graded here against matches.json (kills = sum of player kills)", seriesML: ps(lr.ml), mapHcap: ps(lr.hcap), mapTotal: ps(lr.total), ...Object.fromEntries(Object.entries(gm).map(([k, v]) => ["game_" + k, ps(v)])) };
const pt = Object.values(PRETIP.entries).filter((e) => e.result && e.result.score && !e.result.draw);
out.pretipFrozen = { n: pt.length, right: pt.filter((e) => e.result.right).length, said: r3(pt.reduce((a, e) => a + Math.max(e.p, 1 - e.p), 0) / (pt.length || 1)) };

// 2. hypotheses (each tested on last-90 and on all graded series, residual = actual fav win rate - stated)
const H = {
  H1_overconfidentTopBand: (x) => x.pf >= 0.8,
  H2_bo1: (x) => (x.bo == null ? null : x.bo === 1),
  H3_bo5: (x) => (x.bo == null ? null : x.bo === 5),
  H4_premiumTier: (x) => x.tier === "premium",
  H5_favStandIn: (x) => (x.newFav == null ? null : x.newFav >= 1),
  H6_dogStandIn: (x) => (x.newDog == null ? null : x.newDog >= 1),
  H7_dogLittleHistory_lt15: (x) => x.priorDog < 15,
  H8_favLittleHistory_lt15: (x) => x.priorFav < 15,
  H9_first14dOfPatch: (x) => (x.daysIntoPatch == null ? null : x.daysIntoPatch < 14),
  H10_favRested_gt21d: (x) => (x.restFav == null ? null : x.restFav > 21),
  H11_dogHot_4of5: (x) => (x.dogForm.length < 5 ? null : x.dogForm.filter((f) => f.won).length >= 4),
  H12_favCold_le2of5: (x) => (x.favForm.length < 5 ? null : x.favForm.filter((f) => f.won).length <= 2),
  H13_h2hFavLostRecently: (x) => x.h2hFavLost >= 1,
  H14_bigFavInProTier: (x) => x.tier === "professional" && x.pf >= 0.75,
  H15_favIsTeamB_direGame1: (x) => (x.games ? x.games[0].favSide === "Dire" : null),
};
const run = (arr) => Object.fromEntries(Object.entries(H).map(([k, fn]) => [k, contrast(arr.map((x) => ({ ...x, _k: fn(x) })).filter((x) => x._k != null), (x) => x._k, k)]));
out.hypotheses90 = run(W90);
out.hypothesesAll = run(graded);

// 3. biggest misses (confident picks that lost), last 90 days
const sfile = (sid) => { try { return JSON.parse(fs.readFileSync(path.join(SDIR, `${sid}.json`), "utf8")); } catch { return null; } };
out.biggestMisses = W90.filter((x) => x.y === 0 && x.pf >= 0.65).sort((a, b) => b.pf - a.pf).slice(0, 15).map((x) => {
  const sp = x.sid ? sfile(x.sid) : null;
  return { date: x.date, league: x.league, bo: x.bo, fav: x.fav, dog: x.dog, pf: r3(x.pf), score: x.score, patch: x.patch, newPlayersFav: x.newFav, newPlayersDog: x.newDog, priorSeriesDog: x.priorDog, favRestDays: x.restFav == null ? null : Math.round(x.restFav),
    dogLast5: x.dogForm.map((f) => (f.won ? "W" : "L")).join(""),
    games: (x.games || []).map((g) => ({ n: g.n, favSide: g.favSide, favWon: g.won, min: g.min, favNW15: g.ga15, favNW30: g.ga30 })),
    draft: sp ? sp.games.map((g) => { const favIsA = sp.a === x.fav; const f = (v) => (v == null ? null : r3(favIsA ? v : 1 - v)); return { preDraftFav: f(g.pA), postDraftFav: f(g.pDraftA) }; }) : "no series page" }; });

// 4. calibration
out.calibration90 = split(W90, (x) => band(x.pf));
out.calibrationAll = split(graded, (x) => band(x.pf));

// 5. teams the model rates most wrongly (last 90 days, from each team's own side)
const tm = new Map();
for (const x of W90) for (const [team, p, y] of [[x.fav, x.pf, x.y], [x.dog, 1 - x.pf, 1 - x.y]]) { if (!tm.has(team)) tm.set(team, { team, n: 0, exp: 0, won: 0, v: 0 }); const t = tm.get(team); t.n++; t.exp += p; t.won += y; t.v += p * (1 - p); }
const tl = [...tm.values()].filter((t) => t.n >= 6).map((t) => ({ team: t.team, n: t.n, expectedWins: r3(t.exp), actualWins: t.won, diff: r3(t.won - t.exp), z: r3((t.won - t.exp) / Math.sqrt(t.v || 1)) }));
out.teamsOverrated90 = [...tl].sort((a, b) => a.z - b.z).slice(0, 10);
out.teamsUnderrated90 = [...tl].sort((a, b) => b.z - a.z).slice(0, 10);

fs.writeFileSync(path.join(ROOT, "data/rc-x-dota.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ window: out.window, joinRate: out.joinRate, counts: out.counts }, null, 0));
