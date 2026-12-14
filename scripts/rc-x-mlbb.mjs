// rc-x-mlbb.mjs — reverse-check X: why recent MLBB series picks were wrong, with region / international focus.
// Read-only. Inputs: newest site snapshot G:/claude-work/oddssmash/pub/{history,teams,m8}.json + pub/mlbb-series/*.json,
// falling back to public-mlbb/data/series/*.json; tournament rosters data/mlbb/rosters/*.json; patches public-mlbb/data/patch.json.
// Writes data/rc-x-mlbb.json only. No network.
//   node scripts/rc-x-mlbb.mjs            (PUB=<dir> to point at another snapshot)
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const PUB = process.env.PUB || "G:/claude-work/oddssmash/pub";
const rj = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const DAYMS = 864e5;

const HIST = rj(path.join(PUB, "history.json"));
const TEAMS = rj(path.join(PUB, "teams.json"));
const M8 = rj(path.join(PUB, "m8.json"));
const PATCHES = rj(path.join(ROOT, "public-mlbb/data/patch.json")).patches.map((p) => ({ patch: p.patch, t: Date.parse(p.release) })).sort((a, b) => a.t - b.t);
const SER_DIRS = [path.join(PUB, "mlbb-series"), path.join(ROOT, "public-mlbb/data/series")];
const loadSeries = (id) => { for (const d of SER_DIRS) { const f = path.join(d, id + ".json"); if (fs.existsSync(f)) { try { return rj(f); } catch { /* partial download */ } } } return null; };

const INTL = /^(M\d+$|MSC|MCT|GG Fest|MCC Mekong)/;
const LEAGUE_REGION = { "MPL PH": "PH", "MPL ID": "ID", "MPL MY": "MY", "MPL SG": "SG", "MPL KH": "KH", "MPL MENA": "MENA", "MTC TR": "TR", MCC: "CIS", "BetBoom RoL": "CIS",
  "MPL LATAM": "LATAM", "MPL BR": "BR", "MSL MM": "MM", "Mahar Cup S3": "MM", "MPL MM": "MM", "MSL TH": "TH", "MLBB China Masters": "CN", "SURGE EU S3": "EU", "GG Fest 2026 Women": "WOMEN" };
const tier = (lg) => (INTL.test(lg) ? "international" : /^MPL/.test(lg) ? "MPL" : "tier2");

// ---------- rows
const rows = HIST.filter((h) => h[1]).map((h) => ({ id: h[0], date: h[1], league: h[2], stage: h[3], a: h[4], b: h[5], sa: h[6], sb: h[7], p: h[8], graded: h[9] === 1 }))
  .sort((x, y) => x.date.localeCompare(y.date));
// region: the team's most frequent domestic league in history, else teams.json region
const domCount = new Map();
for (const r of rows) { const reg = LEAGUE_REGION[r.league]; if (!reg) continue; for (const t of [r.a, r.b]) { if (!domCount.has(t)) domCount.set(t, {}); const c = domCount.get(t); c[reg] = (c[reg] || 0) + 1; } }
const teamReg = new Map(TEAMS.map((t) => [t.name, t.region]));
const regionOf = (t) => { const c = domCount.get(t); if (c) return Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]; const r = teamReg.get(t); return r && r !== "INTL" ? r : "unknown"; };

// ---------- rosters per tournament (roster file whose name prefixes the series id)
const RDIR = path.join(ROOT, "data/mlbb/rosters");
const rosterFiles = fs.readdirSync(RDIR).map((f) => f.replace(/\.json$/, "")).sort((a, b) => b.length - a.length);
const rosterOf = new Map(rosterFiles.map((k) => [k, rj(path.join(RDIR, k + ".json")).teams || {}]));
const tourOf = (id) => rosterFiles.find((k) => id.startsWith(k + "_")) || null;
const tourStart = new Map();
for (const r of rows) { const k = tourOf(r.id); if (k && (!tourStart.has(k) || r.date < tourStart.get(k))) tourStart.set(k, r.date); }
const mains = (list) => new Set((list || []).filter((p) => !p.sub).map((p) => (p.player || p.name || "").toLowerCase()).filter(Boolean));
// players in the team's current tournament roster who were not in its previous tournament roster (null when unknown)
const rosterChange = (team, id) => { const k = tourOf(id); if (!k) return null; const cur = rosterOf.get(k)[team]; if (!cur) return null; const t0 = tourStart.get(k);
  const prev = [...tourStart.entries()].filter(([kk, d]) => kk !== k && d < t0 && rosterOf.get(kk)[team]).sort((a, b) => b[1].localeCompare(a[1]))[0];
  if (!prev) return null; const P = mains(rosterOf.get(prev[0])[team]); const C = mains(cur); if (C.size < 4 || P.size < 4) return null; return [...C].filter((x) => !P.has(x)).length; };
const patchAt = (t) => { let p = null; for (const x of PATCHES) if (x.t <= t) p = x; return p; };

// ---------- walk through time: prior record, form, h2h
const prev = new Map();
for (const r of rows) {
  const ha = prev.get(r.a) || [], hb = prev.get(r.b) || [];
  r.priorA = ha.length; r.priorB = hb.length; r.formA = ha.slice(-5); r.formB = hb.slice(-5);
  r.lastA = ha.at(-1)?.date; r.lastB = hb.at(-1)?.date;
  r.h2h = ha.filter((x) => x.opp === r.b && Date.parse(r.date) - Date.parse(x.date) < 180 * DAYMS);
  for (const [t, won, opp] of [[r.a, r.sa > r.sb, r.b], [r.b, r.sb > r.sa, r.a]]) { if (!prev.has(t)) prev.set(t, []); prev.get(t).push({ date: r.date, won, opp }); }
}
const enrich = (r) => {
  const favA = r.p >= 0.5, pf = favA ? r.p : 1 - r.p, y = favA ? r.sa > r.sb : r.sb > r.sa, fav = favA ? r.a : r.b, dog = favA ? r.b : r.a;
  const s = loadSeries(r.id);
  const o = { id: r.id, date: r.date.slice(0, 10), league: r.league, stage: r.stage, tier: tier(r.league), fav, dog, pf, y: y ? 1 : 0, score: favA ? [r.sa, r.sb] : [r.sb, r.sa],
    regFav: regionOf(fav), regDog: regionOf(dog), priorFav: favA ? r.priorA : r.priorB, priorDog: favA ? r.priorB : r.priorA,
    dogForm: favA ? r.formB : r.formA, favForm: favA ? r.formA : r.formB,
    restFav: (() => { const l = favA ? r.lastA : r.lastB; return l ? (Date.parse(r.date) - Date.parse(l)) / DAYMS : null; })(),
    h2hFavLost: r.h2h.filter((x) => (favA ? !x.won : x.won)).length,
    rcFav: rosterChange(fav, r.id), rcDog: rosterChange(dog, r.id), bo: s?.bo ?? null };
  const pt = patchAt(Date.parse(r.date)); o.patch = pt?.patch || null; o.daysIntoPatch = pt ? (Date.parse(r.date) - pt.t) / DAYMS : null;
  if (s?.games) o.games = s.games.map((g) => { const favSide = g.side1 ? (favA ? g.side1 : g.side1 === "blue" ? "red" : "blue") : null; const f = (v) => (v == null ? null : r3(favA ? v : 1 - v));
    return { n: g.n, favSide, won: (g.w === 1) === favA ? 1 : 0, len: g.len, pre: f(g.pre), post: f(g.pA), notes: g.notes || [] }; });
  return o;
};
const graded = rows.filter((r) => r.graded && r.sa !== r.sb).map(enrich);
const LAST = rows.at(-1).date.slice(0, 10), START90 = new Date(Date.parse(LAST) - 90 * DAYMS).toISOString().slice(0, 10);
const W90 = graded.filter((x) => x.date >= START90);

// ---------- stats
const stat = (arr) => { const n = arr.length; if (!n) return { n: 0 }; const hit = arr.reduce((a, x) => a + x.y, 0), said = arr.reduce((a, x) => a + x.pf, 0), v = arr.reduce((a, x) => a + x.pf * (1 - x.pf), 0);
  return { n, hit, rate: r3(hit / n), said: r3(said / n), resid: r3((hit - said) / n), z: r3((hit - said) / Math.sqrt(v || 1)), brier: r3(arr.reduce((a, x) => a + (x.pf - x.y) ** 2, 0) / n) }; };
const split = (arr, fn, minN = 1) => { const g = {}; for (const x of arr) { const k = fn(x); if (k == null) continue; (g[k] ||= []).push(x); } return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, stat(v)]).filter(([, v]) => v.n >= minN).sort((a, b) => a[1].resid - b[1].resid)); };
const band = (pf) => (pf < 0.6 ? "50-60" : pf < 0.7 ? "60-70" : pf < 0.8 ? "70-80" : pf < 0.9 ? "80-90" : "90+");
const contrast = (arr, fn, label) => { const T = arr.map((x) => ({ x, k: fn(x) })).filter((o) => o.k != null); const A = T.filter((o) => o.k).map((o) => o.x), B = T.filter((o) => !o.k).map((o) => o.x);
  const sa = stat(A), sb = stat(B); if (!sa.n || !sb.n) return { label, yes: sa, no: sb, note: "not enough data" };
  const va = A.reduce((a, x) => a + x.pf * (1 - x.pf), 0) / sa.n ** 2, vb = B.reduce((a, x) => a + x.pf * (1 - x.pf), 0) / sb.n ** 2;
  return { label, yes: sa, no: sb, residDiff: r3(sa.resid - sb.resid), zDiff: r3((sa.resid - sb.resid) / Math.sqrt(va + vb)) }; };

const out = { generated: "rc-x-mlbb.mjs", source: PUB, window: { start: START90, end: LAST }, counts: { gradedAll: graded.length, graded90: W90.length, withGames90: W90.filter((x) => x.games).length },
  caveat: "history p = walk-forward series chance from the site snapshot (settings tuned on the same history; capped 0.90). Not frozen pre-match picks." };
out.series90 = { overall: stat(W90), byBand: split(W90, (x) => band(x.pf)), byTier: split(W90, (x) => x.tier), byBo: split(W90, (x) => x.bo), byStage: split(W90, (x) => (/playoff|knockout|final/i.test(x.stage) ? "playoffs" : "groups/regular")), byPatch: split(W90, (x) => x.patch), byLeague: split(W90, (x) => x.league, 5) };
out.seriesAll = { overall: stat(graded), byBand: split(graded, (x) => band(x.pf)), byTier: split(graded, (x) => x.tier), byBo: split(graded, (x) => x.bo), byLeague: split(graded, (x) => x.league, 10) };

// ---------- region and international focus (all graded history, because internationals are few)
const intl = graded.filter((x) => x.tier === "international");
const cross = intl.filter((x) => x.regFav !== x.regDog && x.regFav !== "unknown" && x.regDog !== "unknown");
out.international = {
  byEvent: split(intl, (x) => x.league), crossVsSame: contrast(intl.filter((x) => x.regFav !== "unknown" && x.regDog !== "unknown"), (x) => x.regFav !== x.regDog, "cross-region"),
  crossByBand: split(cross, (x) => band(x.pf)), crossByFavRegion: split(cross, (x) => x.regFav), crossByDogRegion: split(cross, (x) => x.regDog),
  unknownRegionSeries: intl.filter((x) => x.regFav === "unknown" || x.regDog === "unknown").length,
};
// each region's international over/under-rating: actual minus expected wins, from that region's teams' side, cross-region series only
const regAgg = new Map();
for (const x of cross) for (const [reg, p, y] of [[x.regFav, x.pf, x.y], [x.regDog, 1 - x.pf, 1 - x.y]]) { if (!regAgg.has(reg)) regAgg.set(reg, { region: reg, n: 0, exp: 0, won: 0, v: 0 }); const a = regAgg.get(reg); a.n++; a.exp += p; a.won += y; a.v += p * (1 - p); }
out.international.regionRating = [...regAgg.values()].map((a) => ({ region: a.region, n: a.n, expectedWins: r3(a.exp), actualWins: a.won, perSeries: r3((a.won - a.exp) / a.n), z: r3((a.won - a.exp) / Math.sqrt(a.v || 1)) })).sort((a, b) => a.z - b.z);
// world championships only (M7, MSC 2026): truly cross-region fields
const world = intl.filter((x) => /^(M\d+|MSC 2026)$/.test(x.league));
const wAgg = new Map();
for (const x of world.filter((x) => x.regFav !== x.regDog)) for (const [reg, p, y] of [[x.regFav, x.pf, x.y], [x.regDog, 1 - x.pf, 1 - x.y]]) { if (!wAgg.has(reg)) wAgg.set(reg, { n: 0, e: 0, w: 0, v: 0 }); const a = wAgg.get(reg); a.n++; a.e += p; a.w += y; a.v += p * (1 - p); }
out.worldEvents = { overall: stat(world), crossRegion: stat(world.filter((x) => x.regFav !== x.regDog)), byBand: split(world, (x) => band(x.pf)), favGe65: stat(world.filter((x) => x.pf >= 0.65)),
  regionRating: [...wAgg.entries()].map(([r, a]) => ({ region: r, n: a.n, expectedWins: r3(a.e), actualWins: a.w, perSeries: r3((a.w - a.e) / a.n), z: r3((a.w - a.e) / Math.sqrt(a.v || 1)) })).sort((a, b) => a.z - b.z) };
out.international.favGe70 = stat(intl.filter((x) => x.pf >= 0.7));
out.international.favGe70List = intl.filter((x) => x.pf >= 0.7).map((x) => ({ date: x.date, league: x.league, fav: x.fav, regFav: x.regFav, dog: x.dog, regDog: x.regDog, pf: r3(x.pf), score: x.score }));
out.domesticByRegion = split(graded.filter((x) => x.tier !== "international"), (x) => LEAGUE_REGION[x.league] || null);
out.domesticByRegion90 = split(W90.filter((x) => x.tier !== "international"), (x) => LEAGUE_REGION[x.league] || null);
out.missesByRegion90 = Object.fromEntries(Object.entries(W90.filter((x) => !x.y).reduce((g, x) => { const k = x.tier === "international" ? "INTL:" + x.league : LEAGUE_REGION[x.league] || x.league; g[k] = (g[k] || 0) + 1; return g; }, {})).sort((a, b) => b[1] - a[1]));

// ---------- game level
const gr = (arr) => arr.filter((x) => x.games).flatMap((x) => x.games.map((g, i) => ({ ...g, pf: x.pf, y: g.won, prevWon: i ? x.games[i - 1].won : null })));
const gs = (a) => ({ n: a.length, favWon: a.reduce((s, x) => s + x.y, 0), rate: r3(a.reduce((s, x) => s + x.y, 0) / (a.length || 1)) });
const gsplit = (a, fn) => { const o = {}; for (const x of a) { const k = fn(x); if (k == null) continue; (o[k] ||= []).push(x); } return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, gs(v)])); };
const mk = (a, key) => { const b = a.filter((x) => x[key] != null && x[key] !== 0.5); const hit = b.filter((x) => (x[key] > 0.5) === (x.y === 1)).length; return { n: b.length, hit, rate: r3(hit / (b.length || 1)), brier: r3(b.reduce((s, x) => s + (x[key] - x.y) ** 2, 0) / (b.length || 1)) }; };
for (const [nm, arr] of [["games90", W90], ["gamesAll", graded]]) { const G = gr(arr); const fl = G.filter((g) => g.pre != null && g.post != null && (g.pre > 0.5) !== (g.post > 0.5));
  out[nm] = { all: gs(G), byGameNo: gsplit(G, (g) => g.n), byFavSide: gsplit(G, (g) => g.favSide), afterPrev: gsplit(G.filter((g) => g.prevWon != null), (g) => (g.prevWon ? "favWonPrev" : "favLostPrev")),
    gameMarketPreDraft: mk(G, "pre"), gameMarketPostDraft: mk(G, "post"), draftFlips: { n: fl.length, draftRight: fl.filter((g) => (g.post > 0.5) === (g.y === 1)).length } }; }

// ---------- hypotheses
const H = {
  H1_topBand_ge80: (x) => x.pf >= 0.8, H2_bo1: (x) => (x.bo == null ? null : x.bo === 1), H3_bo5plus: (x) => (x.bo == null ? null : x.bo >= 5),
  H4_international: (x) => x.tier === "international", H5_crossRegion: (x) => (x.regFav === "unknown" || x.regDog === "unknown" ? null : x.regFav !== x.regDog),
  H6_tier2League: (x) => x.tier === "tier2", H7_playoffs: (x) => /playoff|knockout|final/i.test(x.stage),
  H8_favRosterChanged_ge2: (x) => (x.rcFav == null ? null : x.rcFav >= 2), H9_dogRosterChanged_ge2: (x) => (x.rcDog == null ? null : x.rcDog >= 2),
  H10_dogLittleHistory_lt10: (x) => x.priorDog < 10, H11_favLittleHistory_lt10: (x) => x.priorFav < 10,
  H12_first14dOfPatch: (x) => (x.daysIntoPatch == null ? null : x.daysIntoPatch < 14), H13_dogHot_4of5: (x) => (x.dogForm.length < 5 ? null : x.dogForm.filter((f) => f.won).length >= 4),
  H14_favRested_gt30d: (x) => (x.restFav == null ? null : x.restFav > 30), H15_h2hFavLostRecently: (x) => x.h2hFavLost >= 1,
};
out.hypotheses90 = Object.fromEntries(Object.entries(H).map(([k, f]) => [k, contrast(W90, f, k)]));
out.hypothesesAll = Object.fromEntries(Object.entries(H).map(([k, f]) => [k, contrast(graded, f, k)]));

// ---------- biggest misses (last 90 days)
out.biggestMisses = W90.filter((x) => !x.y && x.pf >= 0.65).sort((a, b) => b.pf - a.pf).slice(0, 15).map((x) => ({ date: x.date, league: x.league, stage: x.stage, bo: x.bo, fav: x.fav, regFav: x.regFav, dog: x.dog, regDog: x.regDog, pf: r3(x.pf), score: x.score, patch: x.patch,
  rosterNewFav: x.rcFav, rosterNewDog: x.rcDog, priorSeriesDog: x.priorDog, dogLast5: x.dogForm.map((f) => (f.won ? "W" : "L")).join(""),
  games: (x.games || []).map((g) => ({ n: g.n, favSide: g.favSide, favWon: g.won, len: g.len, preDraftFav: g.pre, postDraftFav: g.post })) }));

out.calibration90 = split(W90, (x) => band(x.pf));
out.calibrationAll = split(graded, (x) => band(x.pf));
out.calibrationInternational = split(intl, (x) => band(x.pf));

// ---------- teams rated most wrongly (last 90 days; and M8 teams over the last 365 days)
const teamTable = (arr, minN) => { const m = new Map(); for (const x of arr) for (const [t, p, y] of [[x.fav, x.pf, x.y], [x.dog, 1 - x.pf, 1 - x.y]]) { if (!m.has(t)) m.set(t, { n: 0, e: 0, w: 0, v: 0 }); const a = m.get(t); a.n++; a.e += p; a.w += y; a.v += p * (1 - p); }
  return [...m.entries()].filter(([, a]) => a.n >= minN).map(([t, a]) => ({ team: t, region: regionOf(t), n: a.n, expectedWins: r3(a.e), actualWins: a.w, diff: r3(a.w - a.e), z: r3((a.w - a.e) / Math.sqrt(a.v || 1)) })); };
const t90 = teamTable(W90, 6);
out.teamsOverrated90 = [...t90].sort((a, b) => a.z - b.z).slice(0, 10);
out.teamsUnderrated90 = [...t90].sort((a, b) => b.z - a.z).slice(0, 10);
const m8names = new Set([...(M8.main || []), ...(M8.wildcard || [])].map((t) => t.team).filter(Boolean));
const y1 = new Date(Date.parse(LAST) - 365 * DAYMS).toISOString().slice(0, 10);
out.m8Teams365 = teamTable(graded.filter((x) => x.date >= y1), 1).filter((t) => m8names.has(t.team)).sort((a, b) => a.z - b.z);
out.m8TeamsIntl = teamTable(intl, 1).filter((t) => m8names.has(t.team)).sort((a, b) => a.z - b.z);

fs.writeFileSync(path.join(ROOT, "data/rc-x-mlbb.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ window: out.window, counts: out.counts, intl: intl.length, cross: cross.length }));
