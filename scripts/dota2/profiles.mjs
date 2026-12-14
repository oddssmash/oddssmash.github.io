// profiles.mjs: per-player and per-team Dota 2 profiles for tier-1/tier-2 pro play.
// Usage: node scripts/dota2/profiles.mjs
// Reads data/dota2/{matches,teams,players,heroes,leagues,rosters}.json only (no network).
// Writes data/dota2/profiles/players-<window>.json, teams-<window>.json, index.json, validation.json.
// Each file is { window, range, players|teams: { id: stats } }; together they form {window -> id -> stats}.
// Windows: 3m (default, 2026-09-14..data end), 4m (2026-08-14..data end), last10/15/20/30 (each team's or
// player's own last N games), all (everything, reference only).
// Field notes: pl = "acc:hero:slot:k:d:a:gpm:lastHits" (8th field is LAST HITS). ob codes: F first blood,
// W tower, R Roshan, X barracks, T tormentor; digit = side (0 Radiant, 1 Dire). ga = Radiant gold lead at
// 15/30/45 min. dr: p0/b0 = Radiant pick/ban. st (OpenDota series_type): 0 Bo1, 1 Bo3, 2 Bo5, 3 Bo2.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// repo-relative (was a hard-coded Windows path, which broke on the GitHub runner)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "dota2").replace(/\\/g, "/") + "/";
const OUT = ROOT + "profiles/";
const J = (f) => JSON.parse(fs.readFileSync(ROOT + f, "utf8"));
const ALL = J("matches.json").matches, TEAMS = J("teams.json"), LEAGUES = J("leagues.json");
const PLAYERS = J("players.json").players, HEROES = J("heroes.json").heroes, ROSTERS = J("rosters.json");

// ---- exclusions: streamer / amateur events -------------------------------------------------------------
const EXCL_RE = /streamer|party to play/i, CJK_RE = /[\u3400-\u9fff]/; // CJK-only names = Chinese amateur cups
const excluded = (lg) => { const n = LEAGUES[lg]?.name || ""; return EXCL_RE.test(n) || CJK_RE.test(n); };

// ---- helpers --------------------------------------------------------------------------------------------
const r1 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const ri = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x));
const pct = (w, n) => (n ? r1((100 * w) / n) : null);
const avg = (a) => { const v = a.filter((x) => x != null && Number.isFinite(x)); return v.length ? v.reduce((p, c) => p + c, 0) / v.length : null; };
const day = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const hn = (h) => HEROES[h]?.name || "hero" + h;
const tn = (t) => TEAMS[t]?.name || "team" + t;
const pn = (a) => PLAYERS[a]?.name || null;
const BO = { 0: "Bo1", 1: "Bo3", 2: "Bo5", 3: "Bo2" };
const ANON = 4294967295;

const parsePl = (s) => (s ? s.split(",").map((q) => { const a = q.split(":").map(Number); return { acc: a[0], hero: a[1], side: a[2] < 128 ? 0 : 1, k: a[3], d: a[4], a: a[5], gpm: a[6], lh: a[7] }; }) : []);
const parseOb = (s) => (s ? s.split(",").map((q) => ({ c: q[0], s: +q[1], t: +q.split(":")[1] })).sort((a, b) => a.t - b.t) : []);
const parseDr = (s) => (s ? s.split(",").map((q) => ({ k: q[0], s: +q[1], h: +q.split(":")[1] })) : []);

// ---- pool ------------------------------------------------------------------------------------------------
const pool = ALL.filter((m) => m.r && m.d && m.r !== m.d && !excluded(m.lg)).sort((a, b) => a.t - b.t || a.id - b.id);
const excludedGames = ALL.filter((m) => excluded(m.lg)).length;
const DATA_END = pool[pool.length - 1].t;
// rolling windows (2026-12-14): past 3 months = data end - 91 days, past 4 months = data end - 122 days (they were fixed dates)
const W3 = DATA_END - 91 * 86400, W4 = DATA_END - 122 * 86400, D0 = (t) => new Date(t * 1000).toISOString().slice(0, 10);

// ---- team-game rows and player-game rows ----------------------------------------------------------------
const teamRows = new Map(); // teamId -> [row]
const playerRows = new Map(); // acc -> [row]
for (const m of pool) {
  const pl = parsePl(m.pl), ob = parseOb(m.ob), dr = parseDr(m.dr);
  const first = (c) => ob.find((o) => o.c === c);
  const fb = first("F"), ft = first("W"), fr = first("R");
  for (const s of [0, 1]) {
    const team = s === 0 ? m.r : m.d, opp = s === 0 ? m.d : m.r;
    const won = (m.rw === 1) === (s === 0);
    const sign = s === 0 ? 1 : -1;
    const ga = (m.ga || []).map((g) => (g == null ? null : sign * g));
    const mine = pl.filter((p) => p.side === s), theirs = pl.filter((p) => p.side !== s);
    const row = {
      id: m.id, t: m.t, sid: m.sid, st: m.st, lg: m.lg, team, opp, side: s, won, dur: m.dur,
      ga15: ga[0] ?? null, ga30: ga[1] ?? null,
      fb: fb ? fb.s === s : null, ft: ft ? ft.s === s : null, fr: fr ? fr.s === s : null,
      picks: dr.filter((x) => x.k === "p" && x.s === s).map((x) => x.h),
      bans: dr.filter((x) => x.k === "b" && x.s === s).map((x) => x.h),
      bansFaced: dr.filter((x) => x.k === "b" && x.s !== s).map((x) => x.h),
      kills: mine.reduce((t, p) => t + (p.k || 0), 0), oppKills: theirs.reduce((t, p) => t + (p.k || 0), 0), hasKills: pl.length === 10,
      heroes: mine.map((p) => p.hero), accs: mine.map((p) => p.acc).filter((a) => a && a !== ANON),
    };
    if (!row.picks.length) row.picks = row.heroes; // drafts missing: fall back to played heroes
    if (!teamRows.has(team)) teamRows.set(team, []);
    teamRows.get(team).push(row);
    // farm rank by GPM within own team (1 = highest)
    const ranked = [...mine].sort((a, b) => b.gpm - a.gpm);
    for (const p of mine) {
      if (!p.acc || p.acc === ANON) continue;
      const pr = {
        id: m.id, t: m.t, team, opp, side: s, won, dur: m.dur, hero: p.hero, k: p.k, d: p.d, a: p.a, gpm: p.gpm, lh: p.lh,
        rank: ranked.indexOf(p) + 1, enemies: theirs.map((q) => q.hero),
      };
      if (!playerRows.has(p.acc)) playerRows.set(p.acc, []);
      playerRows.get(p.acc).push(pr);
    }
  }
}

// ---- windows ---------------------------------------------------------------------------------------------
const WINDOWS = {
  "3m": { label: `Default: past 3 months (${D0(W3)} to data end)`, pick: (rows) => rows.filter((r) => r.t >= W3) },
  "4m": { label: `Past 4 months (${D0(W4)} to data end)`, pick: (rows) => rows.filter((r) => r.t >= W4) },
  // last-N windows are capped at the 4m start (owner rule: at most 3-4 months); g < N means fewer games exist.
  last10: { label: `Own last 10 games, capped at ${D0(W4)}`, pick: (rows) => rows.filter((r) => r.t >= W4).slice(-10) },
  last15: { label: `Own last 15 games, capped at ${D0(W4)}`, pick: (rows) => rows.filter((r) => r.t >= W4).slice(-15) },
  last20: { label: `Own last 20 games, capped at ${D0(W4)}`, pick: (rows) => rows.filter((r) => r.t >= W4).slice(-20) },
  last30: { label: `Own last 30 games, capped at ${D0(W4)}`, pick: (rows) => rows.filter((r) => r.t >= W4).slice(-30) },
  last50: { label: `Own last 50 games, capped at ${D0(W4)}`, pick: (rows) => rows.filter((r) => r.t >= W4).slice(-50) },
  all: { label: `REFERENCE ONLY, NOT FOR PREDICTION: every game since 2024-09 (breaks the 3-4 month owner rule); only teams/players active in the past 4 months`, pick: (rows) => (rows.length && rows[rows.length - 1].t >= W4 ? rows : []) },
};

// ---- Liquipedia roster positions ------------------------------------------------------------------------
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const lpPosByAcc = new Map(), lpPosByName = new Map();
for (const tour of Object.values(ROSTERS.tours || {})) for (const t of Object.values(tour.teams || {})) for (const p of t.players || []) {
  if (p.acc && p.pos) lpPosByAcc.set(p.acc, p.pos);
  if (p.name && p.pos) lpPosByName.set(norm(p.name), p.pos);
}
for (const t of Object.values(ROSTERS.teams || {})) for (const p of t.players || []) if (p.name && p.pos) lpPosByName.set(norm(p.name), p.pos);
const lpTeam = (teamId) => { const n = norm(tn(teamId)); const k = Object.keys(ROSTERS.teams || {}).find((x) => norm(x) === n); return k ? { key: k, ...ROSTERS.teams[k] } : null; };

// ---- player profile ---------------------------------------------------------------------------------------
function wl(rows) { const w = rows.filter((r) => r.won).length; return { g: rows.length, w, l: rows.length - w, wr: pct(w, rows.length) }; }
function lineStats(rows) {
  const K = rows.reduce((s, r) => s + r.k, 0), D = rows.reduce((s, r) => s + r.d, 0), A = rows.reduce((s, r) => s + r.a, 0);
  return {
    ...wl(rows), kda: r2((K + A) / Math.max(1, D)), k: r1(K / rows.length), d: r1(D / rows.length), a: r1(A / rows.length),
    gpm: ri(avg(rows.map((r) => r.gpm))), lhpm: r2(avg(rows.map((r) => (r.dur ? r.lh / (r.dur / 60) : null)))),
  };
}
function inferPos(acc, rows) {
  const cnt = [0, 0, 0, 0, 0, 0];
  for (const r of rows) cnt[r.rank]++;
  let best = 1; for (let i = 1; i <= 5; i++) if (cnt[i] > cnt[best]) best = i;
  const share = rows.length ? cnt[best] / rows.length : 0;
  const farmPos = best;
  const lp = lpPosByAcc.get(acc) ?? lpPosByName.get(norm(pn(acc)));
  let reliability = rows.length < 5 ? "low" : share >= 0.7 ? "high" : share >= 0.5 ? "medium" : "low";
  const out = { pos: farmPos, method: "modal GPM rank within own team (1 = highest farm)", farmRankShare: r1(100 * share), farmRankCounts: cnt.slice(1), reliability };
  if (lp) {
    out.liquipediaPos = lp;
    out.pos = lp;
    out.method = "Liquipedia roster position, cross-checked with farm rank";
    const coreLp = lp <= 3, coreFarm = farmPos <= 3;
    out.reliability = lp === farmPos ? "high" : coreLp === coreFarm ? "medium-high" : "medium";
  }
  return out;
}
function heroLine(rows, myGpm) { const s = lineStats(rows); return { name: hn(rows[0].hero), g: s.g, w: s.w, l: s.l, wr: s.wr, kda: s.kda, gpm: s.gpm, gpmVsAvg: myGpm != null && s.gpm != null ? s.gpm - myGpm : null }; }
const groupBy = (rows, key) => { const m = new Map(); for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };

function playerProfile(acc, rows) {
  if (!rows.length) return null;
  const s = lineStats(rows);
  const teams = [...groupBy(rows, (r) => r.team)].map(([id, rr]) => ({ id, name: tn(id), ...wl(rr), first: day(rr[0].t), last: day(rr[rr.length - 1].t) })).sort((a, b) => b.g - a.g);
  // arrays (sorted by games) so order survives JSON; integer-keyed objects would be re-sorted by id
  const heroPool = [...groupBy(rows, (r) => r.hero)].sort((a, b) => b[1].length - a[1].length).map(([h, rr]) => ({ hero: h, ...heroLine(rr, s.gpm) }));
  const eligible = heroPool.filter((v) => v.g >= 5).sort((a, b) => b.wr - a.wr || b.kda - a.kda);
  const nBest = Math.min(3, Math.ceil(eligible.length / 2));
  const pickH = (v) => ({ hero: v.hero, name: v.name, g: v.g, w: v.w, l: v.l, wr: v.wr, kda: v.kda });
  const bestHeroes = eligible.slice(0, nBest).map(pickH);
  const worstHeroes = eligible.slice(nBest).reverse().slice(0, 3).map(pickH);
  const vsTeams = [...groupBy(rows, (r) => r.opp)].sort((a, b) => b[1].length - a[1].length).map(([id, rr]) => ({ id, name: tn(id), ...wl(rr) }));
  const enemy = new Map();
  for (const r of rows) for (const h of r.enemies) { const e = enemy.get(h) || { n: 0, w: 0 }; e.n++; if (r.won) e.w++; enemy.set(h, e); }
  const vsEnemyHeroes = [...enemy].sort((a, b) => b[1].n - a[1].n).map(([h, e]) => ({ hero: h, name: hn(h), n: e.n, w: e.w, l: e.n - e.w, wr: pct(e.w, e.n) }));
  const side = { radiant: wl(rows.filter((r) => r.side === 0)), dire: wl(rows.filter((r) => r.side === 1)) };
  const l5 = rows.slice(-5), l20 = rows.slice(-20);
  const tl = (rr) => { const x = lineStats(rr); return { g: x.g, wr: x.wr, kda: x.kda, gpm: x.gpm }; };
  return {
    name: pn(acc), firstGame: day(rows[0].t), lastGame: day(rows[rows.length - 1].t), teams, ...s,
    position: inferPos(acc, rows), heroPool,
    bestHeroes, worstHeroes, heroMinGamesForBestWorst: 5,
    vsTeams, vsEnemyHeroes, vsEnemyHeroesNote: "history only; small n is noise",
    side, trend: { last5: tl(l5), last20: tl(l20), wrDelta: l5.length && l20.length ? r1(tl(l5).wr - tl(l20).wr) : null },
  };
}

// ---- team profile -----------------------------------------------------------------------------------------
function seriesOf(rows) {
  const m = new Map();
  for (const r of rows) { const k = r.sid ? "s" + r.sid : "g" + r.id; if (!m.has(k)) m.set(k, { k, opp: r.opp, st: r.st, lg: r.lg, w: 0, l: 0, t: r.t }); const x = m.get(k); r.won ? x.w++ : x.l++; x.t = Math.max(x.t, r.t); }
  return [...m.values()];
}
function seriesRec(ss) { let w = 0, l = 0, d = 0; for (const s of ss) s.w > s.l ? w++ : s.l > s.w ? l++ : d++; return { n: ss.length, w, l, d }; }
function rateWin(rows, f) {
  const got = rows.filter((r) => f(r) === true), not = rows.filter((r) => f(r) === false);
  const known = got.length + not.length;
  return { known, rate: pct(got.length, known), wrWhenGot: wl(got).wr, gGot: got.length, wrWhenNot: wl(not).wr, gNot: not.length };
}
function heroCount(rows, field, n) {
  const m = new Map();
  for (const r of rows) for (const h of r[field]) { const e = m.get(h) || { g: 0, w: 0 }; e.g++; if (r.won) e.w++; m.set(h, e); }
  return [...m].sort((a, b) => b[1].g - a[1].g || b[1].w - a[1].w).slice(0, n).map(([h, e]) => ({ hero: h, name: hn(h), g: e.g, w: e.w, l: e.g - e.w, wr: pct(e.w, e.g) }));
}
function rosterInfo(teamId, allRows) {
  const last10 = allRows.slice(-10);
  const app = new Map();
  for (const r of last10) for (const a of r.accs) app.set(a, (app.get(a) || 0) + 1);
  const core = [...app].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a, n]) => {
    const mine = allRows.filter((r) => r.accs.includes(a));
    return { acc: a, name: pn(a), gamesInLast10: n, firstForTeam: day(mine[0].t), lastForTeam: day(mine[mine.length - 1].t), gamesForTeam: mine.length };
  });
  const coreSet = new Set(core.map((c) => c.acc));
  // every player seen for this team since the 4m window start, with dates
  const recent = allRows.filter((r) => r.t >= W4);
  const seen = new Map();
  for (const r of recent) for (const a of r.accs) { const x = seen.get(a) || { acc: a, name: pn(a), g: 0, first: r.t, last: r.t }; x.g++; x.last = r.t; seen.set(a, x); }
  const changes = [];
  for (const x of seen.values()) {
    const before = allRows.some((r) => r.t < W4 && r.accs.includes(x.acc));
    if (coreSet.has(x.acc) && !before && recent.length) changes.push({ type: "joined", acc: x.acc, name: x.name, date: day(x.first), games: x.g });
    if (!coreSet.has(x.acc)) changes.push({ type: x.g <= 3 ? "stand-in" : "left", acc: x.acc, name: x.name, from: day(x.first), lastGame: day(x.last), games: x.g });
  }
  changes.sort((a, b) => (a.date || a.lastGame).localeCompare(b.date || b.lastGame));
  const lp = lpTeam(teamId);
  return {
    coreFive: core, coreMethod: "5 most frequent players in the team's last 10 games (match data)",
    changesSince: D0(W4), changes,
    liquipedia: lp ? { key: lp.key, fetched: lp.fetched, players: lp.players, inactive: lp.inactive || [], standins: lp.standins || [] } : null,
  };
}
// market records over the window's games (2026-12-14): series and map winner, map handicap +-1.5, total maps, team kills.
// Series are rebuilt from the games in the window; a series counts for handicap / total maps only when it is complete inside
// the window (a Bo3 with a side on 2 wins, a Bo5 with a side on 3), so a last-N cut never invents a 1-0 result.
function marketRec(rows, ss) {
  const done = (s, need) => Math.max(s.w, s.l) === need, bo3 = ss.filter((s) => s.st === 1 && done(s, 2)), bo5 = ss.filter((s) => s.st === 2 && done(s, 3));
  const kr = rows.filter((r) => r.hasKills), n = kr.length;
  return {
    games: rows.length, mapWinner: wl(rows), seriesWinner: { ...seriesRec(ss.filter((s) => (s.st === 0 ? true : s.st === 3 ? s.w + s.l === 2 : s.st === 1 ? done(s, 2) : s.st === 2 ? done(s, 3) : false))), def: "series complete in the window" },
    handicap: { def: "Bo3 series complete in the window", n: bo3.length, minus15: bo3.filter((s) => s.w === 2 && s.l === 0).length, plus15: bo3.filter((s) => s.w >= 1).length, bo5n: bo5.length, bo5minus15: bo5.filter((s) => s.w === 3 && s.l <= 1).length, bo5plus15: bo5.filter((s) => s.w >= 2).length },
    totalMaps: { bo3: { line: 2.5, n: bo3.length, over: bo3.filter((s) => s.w + s.l === 3).length }, bo5: { line: 4.5, n: bo5.length, over: bo5.filter((s) => s.w + s.l === 5).length } },
    kills: { n, avgFor: n ? r1(avg(kr.map((r) => r.kills))) : null, avgAgainst: n ? r1(avg(kr.map((r) => r.oppKills))) : null, avgTotal: n ? r1(avg(kr.map((r) => r.kills + r.oppKills))) : null, moreKills: kr.filter((r) => r.kills > r.oppKills).length },
  };
}
function teamProfile(id, rows, roster) {
  if (!rows.length) return null;
  const ss = seriesOf(rows);
  const by = (f, lab) => { const o = {}; for (const [k, rr] of groupBy(rows, f)) o[lab(k)] = { ...wl(rr), series: seriesRec(seriesOf(rr)) }; return o; };
  const wins = rows.filter((r) => r.won), losses = rows.filter((r) => !r.won);
  const g15 = rows.filter((r) => r.ga15 != null), g30 = rows.filter((r) => r.ga30 != null);
  const trailed = rows.filter((r) => Math.min(r.ga15 ?? 0, r.ga30 ?? 0) <= -5000);
  const led = rows.filter((r) => Math.max(r.ga15 ?? 0, r.ga30 ?? 0) >= 5000);
  const vsOpp = [...groupBy(rows, (r) => r.opp)].sort((a, b) => b[1].length - a[1].length).map(([o, rr]) => ({ id: o, name: tn(o), ...wl(rr), series: seriesRec(seriesOf(rr)), last: day(rr[rr.length - 1].t) }));
  const res = rows.map((r) => (r.won ? "W" : "L")).join("");
  return {
    name: tn(id), firstGame: day(rows[0].t), lastGame: day(rows[rows.length - 1].t),
    record: { ...wl(rows), series: seriesRec(ss) },
    markets: marketRec(rows, ss),
    byLeagueTier: by((r) => LEAGUES[r.lg]?.tier || "unknown", (k) => k),
    byFormat: by((r) => r.st, (k) => BO[k] || "st" + k),
    bySide: { radiant: wl(rows.filter((r) => r.side === 0)), dire: wl(rows.filter((r) => r.side === 1)) }, // games only: sides alternate inside a series
    byLeague: by((r) => r.lg, (k) => LEAGUES[k]?.name || "league" + k),
    avgMinutes: { all: r1(avg(rows.map((r) => r.dur / 60))), wins: r1(avg(wins.map((r) => r.dur / 60))), losses: r1(avg(losses.map((r) => r.dur / 60))) },
    gold: {
      avgLead15: ri(avg(g15.map((r) => r.ga15))), n15: g15.length, aheadAt15: rateWin(g15, (r) => (r.ga15 > 0 ? true : r.ga15 < 0 ? false : null)),
      avgLead30: ri(avg(g30.map((r) => r.ga30))), n30: g30.length, aheadAt30: rateWin(g30, (r) => (r.ga30 > 0 ? true : r.ga30 < 0 ? false : null)),
    },
    firstBlood: rateWin(rows, (r) => r.fb), firstTower: rateWin(rows, (r) => r.ft), firstRoshan: rateWin(rows, (r) => r.fr),
    comeback: { def: "won after trailing by >=5000 gold at 15 or 30 min", trailedGames: trailed.length, wins: trailed.filter((r) => r.won).length, rate: pct(trailed.filter((r) => r.won).length, trailed.length) },
    thrown: { def: "lost after leading by >=5000 gold at 15 or 30 min", ledGames: led.length, losses: led.filter((r) => !r.won).length, rate: pct(led.filter((r) => !r.won).length, led.length) },
    comfortHeroes: heroCount(rows, "picks", 15), ownBans: heroCount(rows, "bans", 10), bansFaced: heroCount(rows, "bansFaced", 15),
    vsOpponents: vsOpp,
    form: { last5: res.slice(-5), last10: wl(rows.slice(-10)), last20: wl(rows.slice(-20)) },
    roster,
  };
}

// ---- build ------------------------------------------------------------------------------------------------
fs.mkdirSync(OUT, { recursive: true });
const index = { built: new Date().toISOString(), dataEnd: day(DATA_END), poolGames: pool.length, excludedGames, excludeRule: "league name matches /streamer|party to play/i or contains CJK characters (Chinese amateur cups)", windows: {}, files: {} };
const combined = {};
const rosterCache = new Map();
for (const [id, rows] of teamRows) rosterCache.set(id, rosterInfo(id, rows));
for (const [w, def] of Object.entries(WINDOWS)) {
  const teams = {}, players = {};
  for (const [id, rows] of teamRows) { const p = teamProfile(id, def.pick(rows), rosterCache.get(id)); if (p) teams[id] = p; }
  for (const [acc, rows] of playerRows) { const p = playerProfile(acc, def.pick(rows)); if (p) players[acc] = p; }
  const range = w === "3m" ? [day(W3), day(DATA_END)] : w === "all" ? [day(pool[0].t), day(DATA_END)] : [day(W4), day(DATA_END)];
  for (const [kind, data] of [["teams", teams], ["players", players]]) {
    const f = `${kind}-${w}.json`;
    const body = JSON.stringify({ window: w, label: def.label, range, [kind]: data });
    fs.writeFileSync(OUT + f, body);
    index.files[f] = Buffer.byteLength(body);
    (combined[kind] ||= {})[w] = body;
  }
  index.windows[w] = { label: def.label, range, teams: Object.keys(teams).length, players: Object.keys(players).length };
  console.log(w, "teams", Object.keys(teams).length, "players", Object.keys(players).length);
}

// combined {window -> {window,label,range,<kind>:{id -> stats}}} files, only when small enough to load at once
for (const [kind, parts] of Object.entries(combined)) {
  const size = Object.values(parts).reduce((s, b) => s + Buffer.byteLength(b) + 10, 0);
  const f = `${kind}.json`;
  if (size <= 25e6) { fs.writeFileSync(OUT + f, "{" + Object.entries(parts).map(([w, b]) => JSON.stringify(w) + ":" + b).join(",") + "}"); index.files[f] = fs.statSync(OUT + f).size; }
  else { if (fs.existsSync(OUT + f)) fs.unlinkSync(OUT + f); index.files[f] = `not written: ${size} bytes > 25 MB, use ${kind}-<window>.json`; }
}

// ---- validation: independent raw recount ----------------------------------------------------------------
let seed = 20261214; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const t3 = JSON.parse(fs.readFileSync(OUT + "teams-3m.json", "utf8")).teams;
const p3 = JSON.parse(fs.readFileSync(OUT + "players-3m.json", "utf8")).players;
// sample only from entities with >= 10 games in 3m so the check is meaningful
const tIds = Object.keys(t3).filter((k) => t3[k].record.g >= 10).sort((a, b) => a - b), pIds = Object.keys(p3).filter((k) => p3[k].g >= 10).sort((a, b) => a - b);
const pickN = (arr, n) => { const out = new Set(); while (out.size < Math.min(n, arr.length)) out.add(arr[Math.floor(rnd() * arr.length)]); return [...out]; };
const raw3 = ALL.filter((m) => m.t >= W3 && !excluded(m.lg) && m.r && m.d && m.r !== m.d);
const checks = [];
for (const id of [...pickN(tIds.filter((k) => k !== "9823272"), 3), ...(t3["9823272"] ? ["9823272"] : [])]) { // 3 random + Team Yandex (fixed)
  let g = 0, w = 0; for (const m of raw3) { if (m.r == id) { g++; if (m.rw === 1) w++; } else if (m.d == id) { g++; if (m.rw === 0) w++; } }
  const p = t3[id].record; checks.push({ kind: "team", id: +id, name: t3[id].name, raw: { g, w, l: g - w }, profile: { g: p.g, w: p.w, l: p.l }, match: g === p.g && w === p.w });
}
for (const acc of pickN(pIds, 5)) {
  let g = 0, w = 0;
  for (const m of raw3) for (const q of (m.pl || "").split(",")) { const a = q.split(":"); if (a[0] !== String(acc)) continue; g++; const rad = +a[2] < 128; if ((m.rw === 1) === rad) w++; }
  const p = p3[acc]; checks.push({ kind: "player", id: +acc, name: p.name, raw: { g, w, l: g - w }, profile: { g: p.g, w: p.w, l: p.l }, match: g === p.g && w === p.w });
}
const validation = { window: "3m", allMatch: checks.every((c) => c.match), checks };
fs.writeFileSync(OUT + "validation.json", JSON.stringify(validation, null, 1));
index.validation = { allMatch: validation.allMatch, n: checks.length };
fs.writeFileSync(OUT + "index.json", JSON.stringify(index, null, 1));
console.log("validation", JSON.stringify(validation));
console.log("files", JSON.stringify(index.files));
