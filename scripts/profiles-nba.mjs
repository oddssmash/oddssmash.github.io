// Builds per-player and per-team NBA profiles for every window the site selector offers.
//
//   node scripts/profiles-nba.mjs                 build + validate, write data/profiles-nba/
//   node scripts/profiles-nba.mjs --seed 7        pick different random players/teams to validate
//   node scripts/profiles-nba.mjs --sample "Scottie Barnes" --sample "Nikola Jokic"
//
// Reads only local files: data/games, data/pbp, data/teams.json, data/rosters.json,
// data/picks-ledger.json and (if present) G:/claude-work/oddssmash/pub/nba-mainline-log.json.
// No network. Notes on every definition: data/profiles-nba/README.md.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeShots, FL } from "./lib/zones.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const D = (...p) => path.join(ROOT, "data", ...p);
const OUT = D("profiles-nba");
const MAINLINE = process.env.ML_LOG || "G:/claude-work/oddssmash/pub/nba-mainline-log.json";
const SEASON_START = "2026-10-20";
const CURRENT_SEASON = 2027;
const WINDOWS = ["season", "all", "last10", "last15", "last20", "last30", "last50"];
const SPLIT_BYTES = 30 * 1024 * 1024;

const args = process.argv.slice(2);
const argVal = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const SEED = Number(argVal("--seed", 20261214));
const SAMPLES = args.flatMap((a, i) => (a === "--sample" ? [args[i + 1]] : []));
if (!SAMPLES.length) SAMPLES.push("Scottie Barnes", "Nikola Jokic", "Stephen Curry");

// ---------- helpers ----------
const readJSON = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const r = (x, d = 1) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const sum = (a, f) => a.reduce((s, x) => s + (f ? f(x) : x), 0);
const mean = (a, f) => (a.length ? sum(a, f) / a.length : null);
const sd = (a, f) => {
  if (a.length < 2) return 0;
  const m = mean(a, f);
  return Math.sqrt(sum(a, (x) => ((f ? f(x) : x) - m) ** 2) / (a.length - 1));
};
const pct = (m, a, d = 3) => (a ? r(m / a, d) : null);
// US day of a UTC tip time (tips are 23:00Z-04:00Z, so shift back 6 hours).
const usDay = (iso) => Math.floor((Date.parse(iso) - 6 * 3600e3) / 86400e3);
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const normPos = (p, fallback) => {
  const x = (p || "").toUpperCase();
  if (x === "G" || x === "PG" || x === "SG") return "G";
  if (x === "F" || x === "SF" || x === "PF") return "F";
  if (x === "C") return "C";
  return fallback ? normPos(fallback) : null;
};
const STATS = ["min", "pts", "fgm", "fga", "tpm", "tpa", "ftm", "fta", "reb", "oreb", "dreb", "ast", "to", "stl", "blk", "pf", "pm"];
const RATE = ["pts", "reb", "ast", "tpm", "stl", "blk", "to"];
const LINES = { pts: [0.5, 40.5], reb: [0.5, 16.5], ast: [0.5, 13.5], tpm: [0.5, 6.5], pra: [4.5, 60.5] };
const ZONE5 = ["rim", "shortMid", "longMid", "c3", "atb"];
const SHORT_MID_MAX_FT = 14;

// ---------- load ----------
const teamsList = readJSON(D("teams.json"));
const TEAM = Object.fromEntries(teamsList.map((t) => [t.id, t]));
const rosters = readJSON(D("rosters.json"));
const rosterPos = {};
for (const [tid, tr] of Object.entries(rosters)) for (const p of tr.players || []) rosterPos[p.id] = p.pos;

// Pre-game projections (team margins), keyed by game id.
const proj = {};
try {
  const led = readJSON(D("picks-ledger.json"));
  for (const [gid, x] of Object.entries(led.mainGraded || {})) if (x.proj) proj[gid] = x.proj;
} catch { /* optional */ }
let mainlineFound = false;
try {
  const ml = readJSON(MAINLINE);
  mainlineFound = true;
  for (const x of ml.games || []) if (x.proj && !proj[x.game]) proj[x.game] = x.proj;
} catch { /* optional */ }
// frozen pre-game projections (data/pretip.json) fill the rest
try { for (const [gid, x] of Object.entries(readJSON(D("pretip.json")).games || {})) if (!proj[gid] && x.hs != null && x.as != null) proj[gid] = { hs: x.hs, as: x.as }; } catch { /* optional */ }
// Sportsbook closing main lines (home spread, total), only to grade team records (never a model input):
// data/odds.json closing, then the main lines saved in the graded mainline scorecard.
const closeLine = {};
try { for (const [gid, x] of Object.entries(readJSON(D("odds.json")).closing || {})) closeLine[gid] = { spreadHome: Number.isFinite(x.spreadHome) ? x.spreadHome : null, total: Number.isFinite(x.total) ? x.total : null }; } catch { /* optional */ }
try {
  const add = (gid, x) => { const c = (closeLine[gid] ||= { spreadHome: null, total: null });
    if (c.spreadHome == null && x.spread?.line != null) c.spreadHome = String(x.spread.pick) === String(x.home) ? x.spread.line : -x.spread.line;
    if (c.total == null && x.total?.line != null) c.total = x.total.line; };
  for (const [gid, x] of Object.entries(readJSON(D("picks-ledger.json")).mainGraded || {})) add(gid, x);
  try { for (const x of readJSON(MAINLINE).games || []) add(String(x.game), x); } catch { /* optional */ }
} catch { /* optional */ }

const gameFiles = fs.readdirSync(D("games")).filter((f) => f.endsWith(".json"));
const allGames = [];
for (const f of gameFiles) {
  const g = readJSON(D("games", f));
  if (!g.completed || !TEAM[g.home] || !TEAM[g.away] || !(g.players || []).length) continue;
  allGames.push(g);
}
allGames.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

// Team rest days: from the team's previous game on disk (preseason included, so openers get real rest).
const lastDay = {};
const restOf = {}; // `${gid}|${tid}` -> days of rest (0 = back-to-back), null = first game on disk
for (const g of allGames) {
  const day = usDay(g.date);
  for (const t of [g.home, g.away]) {
    restOf[`${g.id}|${t}`] = lastDay[t] == null ? null : day - lastDay[t] - 1;
    lastDay[t] = day;
  }
}

// Games used by profiles: everything but preseason (stype 1).
const pool = allGames.filter((g) => g.stype !== 1);
const inSeason = (g) => g.season === CURRENT_SEASON && g.date.slice(0, 10) >= SEASON_START;

// ---------- per-game records ----------
const teamGames = {}; // tid -> [teamGame]
const playerGames = {}; // pid -> [playerGame]
const pName = {}, pPosRaw = {};

function teamTotals(g, tid) {
  const t = (g.teams || []).find((x) => x.id === tid);
  const ps = g.players.filter((p) => p.t === tid);
  const fromPlayers = { fga: sum(ps, (p) => p.fga || 0), oreb: sum(ps, (p) => p.oreb || 0), fta: sum(ps, (p) => p.fta || 0), to: sum(ps, (p) => p.to || 0), min: sum(ps, (p) => p.min || 0) };
  if (!t) return fromPlayers;
  const num = (v) => (v == null || v === "" ? null : Number(v));
  const fga = num(String(t["fieldGoalsMade-fieldGoalsAttempted"] || "").split("-")[1]);
  const fta = num(String(t["freeThrowsMade-freeThrowsAttempted"] || "").split("-")[1]);
  return {
    fga: fga ?? fromPlayers.fga, fta: fta ?? fromPlayers.fta,
    oreb: num(t.offensiveRebounds) ?? fromPlayers.oreb, to: num(t.totalTurnovers) ?? fromPlayers.to,
    min: fromPlayers.min,
  };
}
const possOf = (t) => t.fga - t.oreb + t.to + 0.44 * t.fta;

for (const g of pool) {
  const pbpFile = D("pbp", `${g.id}.json`);
  const pbp = fs.existsSync(pbpFile) ? readJSON(pbpFile) : null;
  // shots by player and by shooting team
  const shotByPid = {}, shotByTeam = { [g.home]: {}, [g.away]: {} };
  let hasShots = false;
  if (pbp && !pbp.np && (pbp.shots || []).length) {
    hasShots = true;
    for (const s of decodeShots(pbp)) {
      if (s.zone === "heave" || (s.fl & FL.HEAVE)) continue;
      const z = s.pts === 3 ? s.zone : s.zone === "rim" ? "rim" : s.dist <= SHORT_MID_MAX_FT ? "shortMid" : "longMid";
      for (const bucket of [s.pid ? (shotByPid[s.pid] ||= {}) : null, shotByTeam[s.tid]]) {
        if (!bucket) continue;
        const b = (bucket[z] ||= [0, 0]);
        b[0]++; b[1] += s.made ? 1 : 0;
      }
    }
  }
  const tot = { [g.home]: teamTotals(g, g.home), [g.away]: teamTotals(g, g.away) };
  const ot = Math.max(0, (g.periods || 4) - 4);
  const poss = (possOf(tot[g.home]) + possOf(tot[g.away])) / 2;
  const pace = (poss * 48) / (48 + 5 * ot);
  for (const [tid, oid, home] of [[g.home, g.away, true], [g.away, g.home, false]]) {
    const pf = home ? g.hs : g.as, pa = home ? g.as : g.hs;
    const played = g.players.filter((p) => p.t === tid && !p.dnp);
    const oppByPos = { G: { pts: 0, reb: 0, ast: 0, tpm: 0 }, F: { pts: 0, reb: 0, ast: 0, tpm: 0 }, C: { pts: 0, reb: 0, ast: 0, tpm: 0 } };
    for (const p of g.players) {
      if (p.t !== oid || p.dnp) continue;
      const pos = normPos(p.pos, rosterPos[p.id]);
      if (!pos) continue;
      for (const k of ["pts", "reb", "ast", "tpm"]) oppByPos[pos][k] += p[k] || 0;
    }
    let qFor = null, qAg = null;
    if (pbp && Array.isArray(pbp.q) && pbp.q.length === 2) {
      const hq = pbp.q[0], aq = pbp.q[1];
      const mine = home ? hq : aq, theirs = home ? aq : hq;
      const pack = (arr) => [arr[0] || 0, arr[1] || 0, arr[2] || 0, arr[3] || 0, sum(arr.slice(4))];
      if (sum(mine) === pf && sum(theirs) === pa) { qFor = pack(mine); qAg = pack(theirs); }
    }
    const pr = proj[g.id];
    const tg = {
      gid: g.id, date: g.date, day: usDay(g.date), season: inSeason(g), stype: g.stype, t: tid, opp: oid, home,
      pf, pa, win: pf > pa, ot, pace, poss, ortg: (100 * pf) / possOf(tot[tid]), drtg: (100 * pa) / possOf(tot[oid]),
      qFor, qAg, rest: restOf[`${g.id}|${tid}`],
      played: new Set(played.filter((p) => (p.min || 0) > 0).map((p) => p.id)),
      minBy: Object.fromEntries(played.map((p) => [p.id, p.min || 0])),
      oppByPos, oppZones: hasShots ? shotByTeam[oid] : null,
      tFGA: tot[tid].fga, tFTA: tot[tid].fta, tTO: tot[tid].to, tMin: tot[tid].min,
      projMargin: pr ? (home ? pr.hs - pr.as : pr.as - pr.hs) : null, projTotal: pr ? pr.hs + pr.as : null,
      lineSpread: closeLine[g.id]?.spreadHome != null ? (home ? closeLine[g.id].spreadHome : -closeLine[g.id].spreadHome) : null, lineTotal: closeLine[g.id]?.total ?? null,
    };
    (teamGames[tid] ||= []).push(tg);
    for (const p of played) {
      pName[p.id] = p.n; pPosRaw[p.id] = p.pos;
      const pg = { gid: g.id, date: g.date, season: tg.season, t: tid, opp: oid, home, st: p.st ? 1 : 0, rest: tg.rest, win: tg.win, tg };
      for (const k of STATS) pg[k] = p[k] || 0;
      pg.pra = pg.pts + pg.reb + pg.ast;
      pg.zones = hasShots ? shotByPid[p.id] || {} : null;
      (playerGames[p.id] ||= []).push(pg);
    }
  }
}

// ---------- windows ----------
const lastN = (k) => Number(k.slice(4));
function teamWindow(tid, w) {
  const gs = teamGames[tid] || [];
  if (w === "season") return gs.filter((x) => x.season);
  if (w === "all") return gs;
  return gs.slice(-lastN(w));
}
function playerWindow(pid, w) {
  const gs = playerGames[pid] || [];
  if (w === "season") return gs.filter((x) => x.season);
  if (w === "all") return gs;
  return gs.slice(-lastN(w));
}

// ---------- team profiles ----------
const wl = (gs) => ({ w: gs.filter((x) => x.win).length, l: gs.filter((x) => !x.win).length });
function teamProfile(tid, w) {
  const gs = teamWindow(tid, w);
  if (!gs.length) return null;
  const qs = gs.filter((x) => x.qFor);
  const qAvg = (k) => (qs.length ? [0, 1, 2, 3, 4].map((i) => r(mean(qs, (x) => x[k][i]))) : null);
  const allowedByPos = {};
  for (const pos of ["G", "F", "C"]) {
    allowedByPos[pos] = Object.fromEntries(["pts", "reb", "ast", "tpm"].map((k) => [k, r(mean(gs, (x) => x.oppByPos[pos][k]))]));
  }
  const zg = gs.filter((x) => x.oppZones);
  const allowedByZone = { n: zg.length };
  for (const z of ZONE5) {
    const a = sum(zg, (x) => x.oppZones[z]?.[0] || 0), m = sum(zg, (x) => x.oppZones[z]?.[1] || 0);
    allowedByZone[z] = { att: r(zg.length ? a / zg.length : null), pct: pct(m, a) };
  }
  // top 5 by minutes in this window
  const minTot = {};
  for (const x of gs) for (const [pid, m] of Object.entries(x.minBy)) minTot[pid] = (minTot[pid] || 0) + m;
  const top5 = Object.entries(minTot).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([pid, m]) => {
    const withG = gs.filter((x) => x.played.has(pid)), without = gs.filter((x) => !x.played.has(pid));
    return { id: pid, n: pName[pid], mpg: r(m / Math.max(1, withG.length)), with: wl(withG), without: wl(without) };
  });
  const atsG = gs.filter((x) => x.projMargin != null);
  const margins = gs.map((x) => x.pf - x.pa);
  return {
    g: gs.length, ...wl(gs),
    home: wl(gs.filter((x) => x.home)), away: wl(gs.filter((x) => !x.home)),
    ppg: r(mean(gs, (x) => x.pf)), oppg: r(mean(gs, (x) => x.pa)), margin: r(mean(margins)), marginSd: r(sd(margins)),
    pace: r(mean(gs, (x) => x.pace)), ortg: r(mean(gs, (x) => x.ortg)), drtg: r(mean(gs, (x) => x.drtg)),
    net: r(mean(gs, (x) => x.ortg - x.drtg)),
    quarters: { n: qs.length, for: qAvg("qFor"), against: qAvg("qAg") },
    allowedByPos, allowedByZone, top5,
    b2b: wl(gs.filter((x) => x.rest === 0)), rested: wl(gs.filter((x) => x.rest != null && x.rest >= 1)),
    close: { ...wl(gs.filter((x) => Math.abs(x.pf - x.pa) <= 5 || x.ot > 0)) },
    blowouts: { won15: margins.filter((m) => m >= 15).length, lost15: margins.filter((m) => m <= -15).length },
    ats: atsG.length
      ? {
          n: atsG.length,
          projMargin: r(mean(atsG, (x) => x.projMargin)),
          actMinusProj: r(mean(atsG, (x) => x.pf - x.pa - x.projMargin)),
          beat: atsG.filter((x) => x.pf - x.pa > x.projMargin).length,
          short: atsG.filter((x) => x.pf - x.pa < x.projMargin).length,
        }
      : null,
    markets: teamMarkets(gs),
  };
}
// Team market records in the window (moneyline, spread/handicap, total, quarters, halves). Sportsbook closing lines only
// grade the record; when a game has no stored line the record against our own pre-game projection is given separately.
function teamMarkets(gs) {
  const rec = (xs, f) => { let a = 0, b = 0, p = 0; for (const x of xs) { const v = f(x); if (v > 0) a++; else if (v < 0) b++; else p++; } return { n: xs.length, w: a, l: b, push: p }; };
  const qs = gs.filter((x) => x.qFor);
  return {
    ml: rec(gs, (x) => x.pf - x.pa),
    atsClosing: rec(gs.filter((x) => x.lineSpread != null), (x) => x.pf - x.pa + x.lineSpread),
    atsVsProjection: rec(gs.filter((x) => x.projMargin != null), (x) => x.pf - x.pa - x.projMargin),
    totalClosing: rec(gs.filter((x) => x.lineTotal != null), (x) => x.pf + x.pa - x.lineTotal),
    totalVsProjection: rec(gs.filter((x) => x.projTotal != null), (x) => x.pf + x.pa - x.projTotal),
    quarters: qs.length ? [0, 1, 2, 3].map((i) => rec(qs, (x) => x.qFor[i] - x.qAg[i])) : null,
    halves: qs.length ? [rec(qs, (x) => x.qFor[0] + x.qFor[1] - x.qAg[0] - x.qAg[1]), rec(qs, (x) => x.qFor[2] + x.qFor[3] - x.qAg[2] - x.qAg[3])] : null,
    quarterGames: qs.length,
  };
}

const teams = {};
for (const w of WINDOWS) {
  teams[w] = {};
  for (const t of teamsList) {
    const p = teamProfile(t.id, w);
    if (p) teams[w][t.id] = { abbr: t.abbr, ...p };
  }
  // position-defense ranks: 1 = fewest points allowed to that position
  for (const pos of ["G", "F", "C"]) {
    const ids = Object.keys(teams[w]).sort((a, b) => teams[w][a].allowedByPos[pos].pts - teams[w][b].allowedByPos[pos].pts);
    ids.forEach((id, i) => { teams[w][id].allowedByPos[pos].rank = i + 1; });
  }
}

// ---------- player profiles ----------
const avgBlock = (gs) => (gs.length
  ? { g: gs.length, min: r(mean(gs, (x) => x.min)), pts: r(mean(gs, (x) => x.pts)), reb: r(mean(gs, (x) => x.reb)), ast: r(mean(gs, (x) => x.ast)), tpm: r(mean(gs, (x) => x.tpm)), pra: r(mean(gs, (x) => x.pra)) }
  : { g: 0 });

function playerProfile(pid, w) {
  const gs = playerWindow(pid, w);
  if (!gs.length) return null;
  const last = gs[gs.length - 1];
  const tid = last.t;
  const pos = normPos(pPosRaw[pid], rosterPos[pid]);
  const tot = Object.fromEntries(STATS.map((k) => [k, sum(gs, (x) => x[k])]));
  const per = Object.fromEntries(RATE.map((k) => [k, r(tot[k] / gs.length)]));
  const per36 = Object.fromEntries(RATE.map((k) => [k, tot.min ? r((36 * tot[k]) / tot.min) : null]));
  const tFGA = sum(gs, (x) => x.tg.tFGA), tFTA = sum(gs, (x) => x.tg.tFTA), tTO = sum(gs, (x) => x.tg.tTO), tMin = sum(gs, (x) => x.tg.tMin);
  const usg = tot.min && tFGA ? r((100 * (tot.fga + 0.44 * tot.fta + tot.to) * (tMin / 5)) / (tot.min * (tFGA + 0.44 * tFTA + tTO))) : null;

  // key teammates: the team's top 3 by minutes in the same window (self excluded), player's games for that team
  const tgs = teamWindow(tid, w === "all" ? "all" : w === "season" ? "season" : w);
  const minTot = {};
  for (const x of tgs) for (const [id, m] of Object.entries(x.minBy)) if (id !== pid) minTot[id] = (minTot[id] || 0) + m;
  const mine = gs.filter((x) => x.t === tid);
  const mates = Object.entries(minTot).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => ({
    id, n: pName[id],
    with: avgBlock(mine.filter((x) => x.tg.played.has(id))), without: avgBlock(mine.filter((x) => !x.tg.played.has(id))),
  }));

  const vsOpp = {};
  for (const o of [...new Set(gs.map((x) => x.opp))]) vsOpp[o] = avgBlock(gs.filter((x) => x.opp === o));

  // opponent position-defense rank (season ranks for season/lastN windows, all-disk ranks for "all")
  const rankTable = teams[w === "all" ? "all" : "season"];
  const vsDef = { pos };
  if (pos) {
    const rk = (x) => rankTable[x.opp]?.allowedByPos[pos].rank;
    vsDef.top10 = avgBlock(gs.filter((x) => rk(x) && rk(x) <= 10));
    vsDef.mid = avgBlock(gs.filter((x) => rk(x) && rk(x) > 10 && rk(x) <= 20));
    vsDef.bottom10 = avgBlock(gs.filter((x) => rk(x) && rk(x) > 20));
  }

  const zg = gs.filter((x) => x.zones);
  const zones = { n: zg.length };
  for (const z of ZONE5) {
    const a = sum(zg, (x) => x.zones[z]?.[0] || 0), m = sum(zg, (x) => x.zones[z]?.[1] || 0);
    zones[z] = [a, m, pct(m, a)];
  }

  const hit = {};
  for (const [k, [lo, hi]] of Object.entries(LINES)) {
    const over = [];
    for (let L = lo; L <= hi + 1e-9; L += 1) over.push(gs.filter((x) => x[k] > L).length);
    hit[k] = over;
  }

  const l3 = gs.slice(-3), l10 = gs.slice(-10);
  const trend = { l3: avgBlock(l3), l10: avgBlock(l10) };

  return {
    n: pName[pid], t: tid, pos,
    g: gs.length, gs: sum(gs, (x) => x.st), first: gs[0].date.slice(0, 10), last: last.date.slice(0, 10),
    min: r(tot.min / gs.length), minSd: r(sd(gs, (x) => x.min)),
    tot, per, per36,
    shoot: {
      fg: pct(tot.fgm, tot.fga), tp: pct(tot.tpm, tot.tpa), ft: pct(tot.ftm, tot.fta),
      efg: pct(tot.fgm + 0.5 * tot.tpm, tot.fga), ts: pct(tot.pts, 2 * (tot.fga + 0.44 * tot.fta)),
      fga: r(tot.fga / gs.length), tpa: r(tot.tpa / gs.length), fta: r(tot.fta / gs.length),
    },
    usg,
    home: avgBlock(gs.filter((x) => x.home)), away: avgBlock(gs.filter((x) => !x.home)),
    b2b: avgBlock(gs.filter((x) => x.rest === 0)), rested: avgBlock(gs.filter((x) => x.rest != null && x.rest >= 1)),
    starter: avgBlock(gs.filter((x) => x.st)), bench: avgBlock(gs.filter((x) => !x.st)),
    mates, vsOpp, vsDef, zones, hit, trend,
  };
}

const players = {};
for (const w of WINDOWS) {
  players[w] = {};
  for (const pid of Object.keys(playerGames)) {
    const p = playerProfile(pid, w);
    if (p) players[w][pid] = p;
  }
}

// ---------- validation (independent pass over the raw box scores) ----------
const rand = rng(SEED);
const pick = (arr, n) => { const a = [...arr], out = []; while (out.length < n && a.length) out.push(a.splice(Math.floor(rand() * a.length), 1)[0]); return out; };
const validation = { seed: SEED, players: [], teams: [] };
{
  const raw = gameFiles.map((f) => readJSON(D("games", f)))
    .filter((g) => g.completed && g.stype !== 1 && g.season === CURRENT_SEASON && g.date.slice(0, 10) >= SEASON_START && TEAM[g.home] && TEAM[g.away]);
  for (const pid of pick(Object.keys(players.season).sort(), 5)) {
    const rawTot = Object.fromEntries(STATS.map((k) => [k, 0]));
    let games = 0, starts = 0;
    for (const g of raw) for (const p of g.players || []) {
      if (p.id !== pid || p.dnp) continue;
      games++; starts += p.st ? 1 : 0;
      for (const k of STATS) rawTot[k] += p[k] || 0;
    }
    const prof = players.season[pid];
    const diffs = STATS.filter((k) => rawTot[k] !== prof.tot[k]);
    if (games !== prof.g) diffs.push("g");
    if (starts !== prof.gs) diffs.push("gs");
    validation.players.push({ id: pid, n: prof.n, games, starts, pts: rawTot.pts, reb: rawTot.reb, ast: rawTot.ast, min: rawTot.min, match: diffs.length === 0, diffs });
  }
  for (const tid of pick(Object.keys(teams.season).sort(), 3)) {
    let w = 0, l = 0;
    for (const g of raw) {
      if (g.home !== tid && g.away !== tid) continue;
      const mine = g.home === tid ? g.hs : g.as, theirs = g.home === tid ? g.as : g.hs;
      if (mine > theirs) w++; else l++;
    }
    const prof = teams.season[tid];
    validation.teams.push({ id: tid, abbr: TEAM[tid].abbr, raw: `${w}-${l}`, profile: `${prof.w}-${prof.l}`, match: w === prof.w && l === prof.l });
  }
}

// ---------- write ----------
fs.mkdirSync(OUT, { recursive: true });
const meta = {
  built: new Date().toISOString(), seasonStart: SEASON_START, season: CURRENT_SEASON, windows: WINDOWS,
  games: { onDisk: gameFiles.length, used: pool.length, season: pool.filter(inSeason).length, preseasonSkipped: allGames.length - pool.length },
  projections: Object.keys(proj).length, mainlineLogFound: mainlineFound,
  lines: Object.fromEntries(Object.entries(LINES).map(([k, [lo, hi]]) => [k, { from: lo, to: hi, step: 1 }])),
};
const files = {};
function writeSet(name, data) {
  const whole = JSON.stringify({ _meta: meta, ...data });
  if (Buffer.byteLength(whole) <= SPLIT_BYTES) {
    fs.writeFileSync(path.join(OUT, `${name}.json`), whole);
    files[`${name}.json`] = Buffer.byteLength(whole);
    return;
  }
  const index = { _meta: { ...meta, split: true }, files: {} };
  for (const w of WINDOWS) {
    const s = JSON.stringify({ _meta: { ...meta, window: w }, [w]: data[w] });
    const fn = `${name}.${w}.json`;
    fs.writeFileSync(path.join(OUT, fn), s);
    files[fn] = Buffer.byteLength(s);
    index.files[w] = fn;
  }
  const s = JSON.stringify(index);
  fs.writeFileSync(path.join(OUT, `${name}.json`), s);
  files[`${name}.json`] = Buffer.byteLength(s);
}
writeSet("players", players);
writeSet("teams", teams);
const coverage = Object.fromEntries(WINDOWS.map((w) => [w, { players: Object.keys(players[w]).length, teams: Object.keys(teams[w]).length }]));
fs.writeFileSync(path.join(OUT, "validation.json"), JSON.stringify({ _meta: meta, coverage, validation, files }, null, 1));

// ---------- console report ----------
console.log("meta.games", JSON.stringify(meta.games), "meta.projections", meta.projections, "mainlineLogFound", mainlineFound);
console.log("coverage", JSON.stringify(coverage));
console.log("validation.players");
for (const v of validation.players) console.log(" ", JSON.stringify(v));
console.log("validation.teams");
for (const v of validation.teams) console.log(" ", JSON.stringify(v));
console.log("files (bytes)", JSON.stringify(files));
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
for (const name of SAMPLES) {
  const pid = Object.keys(players.season).find((id) => norm(players.season[id].n) === norm(name));
  if (!pid) { console.log(`sample ${name}: not found in season window`); continue; }
  const p = players.season[pid];
  const lineAt = (k, L) => `${L}:${p.hit[k][Math.round(L - LINES[k][0])]}/${p.g}`;
  console.log(`\nsample players.season.${pid} ${p.n} (${TEAM[p.t].abbr}, ${p.pos})`);
  console.log(`  g ${p.g} gs ${p.gs} min ${p.min}±${p.minSd} | per ${JSON.stringify(p.per)} | per36 pts ${p.per36.pts} reb ${p.per36.reb} ast ${p.per36.ast}`);
  console.log(`  shoot ${JSON.stringify(p.shoot)} usg ${p.usg}`);
  console.log(`  home ${JSON.stringify(p.home)} away ${JSON.stringify(p.away)}`);
  console.log(`  b2b ${JSON.stringify(p.b2b)} rested ${JSON.stringify(p.rested)}`);
  console.log(`  mates ${p.mates.map((m) => `${m.n}: with ${m.with.g}g ${m.with.pts}pts / without ${m.without.g}g ${m.without.pts ?? "-"}pts`).join("; ")}`);
  console.log(`  vsDef(${p.vsDef.pos}) top10 ${JSON.stringify(p.vsDef.top10)} bottom10 ${JSON.stringify(p.vsDef.bottom10)}`);
  console.log(`  zones ${ZONE5.map((z) => `${z} ${p.zones[z][1]}/${p.zones[z][0]}`).join(", ")}`);
  console.log(`  hit pts ${lineAt("pts", 15.5)} ${lineAt("pts", 20.5)} ${lineAt("pts", 25.5)} | reb ${lineAt("reb", 6.5)} | ast ${lineAt("ast", 4.5)} | tpm ${lineAt("tpm", 1.5)}`);
  console.log(`  trend l3 ${JSON.stringify(p.trend.l3)} l10 ${JSON.stringify(p.trend.l10)}`);
  const l10 = players.last10[pid];
  if (l10) console.log(`  last10 window: g ${l10.g} pts ${l10.per.pts} reb ${l10.per.reb} ast ${l10.per.ast}`);
}

// ---------- site copies: public/data/profiles/<window>/{teams,players}.json (slim; the stats-window switch reads these) ----------
{
  const PUBD = path.join(ROOT, "public", "data", "profiles");
  const LAD = Object.fromEntries(Object.entries(LINES).map(([k, [lo]]) => [k, lo]));
  for (const w of WINDOWS) {
    const dir = path.join(PUBD, w); fs.mkdirSync(dir, { recursive: true });
    const T = Object.fromEntries(Object.entries(teams[w]).map(([id, t]) => [id, { abbr: t.abbr, g: t.g, w: t.w, l: t.l, home: t.home, away: t.away, ppg: t.ppg, oppg: t.oppg, margin: t.margin, pace: t.pace, ortg: t.ortg, drtg: t.drtg, net: t.net, quarters: t.quarters, markets: t.markets, close: t.close, blowouts: t.blowouts }]));
    const P = Object.fromEntries(Object.entries(players[w]).map(([id, p]) => [id, { n: p.n, t: p.t, g: p.g, min: p.min, per: { ...p.per, pra: r((p.tot.pts + p.tot.reb + p.tot.ast) / p.g) }, shoot: { fg: p.shoot.fg, tp: p.shoot.tp, ft: p.shoot.ft }, first: p.first, last: p.last, hit: p.hit }]));
    const m = { built: meta.built, window: w, seasonStart: SEASON_START, ladderFrom: LAD, note: "hit[stat][i] = games over the line ladderFrom[stat] + i (step 1). Statistical analysis only, not betting advice." };
    fs.writeFileSync(path.join(dir, "teams.json"), JSON.stringify({ _meta: m, teams: T }));
    fs.writeFileSync(path.join(dir, "players.json"), JSON.stringify({ _meta: m, players: P }));
  }
  console.log("site profiles written: public/data/profiles/<" + WINDOWS.join("|") + ">/{teams,players}.json");
}
