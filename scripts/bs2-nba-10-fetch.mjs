// bs2-nba-10-fetch: download the live mainline log and any graded game whose box score is not in data/games.
// Writes ONLY data/bs2-nba-10-log.json and data/bs2-nba-10-box.json (array of compact box scores, same shape as data/games).
// Usage: node scripts/bs2-nba-10-fetch.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG_URL = "https://oddssmash.github.io/nba/data/mainline-log.json";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
const num = (x) => { const v = Number(x); return Number.isFinite(v) ? v : 0; };
const pair = (s) => String(s || "0-0").split("-").map(num);
const getJSON = async (u) => { const r = await fetch(u, { headers: { "user-agent": "nba-analyzer-research" } }); if (!r.ok) throw new Error(r.status + " " + u); return r.json(); };

const log = await getJSON(LOG_URL);
fs.writeFileSync(path.join(ROOT, "data", "bs2-nba-10-log.json"), JSON.stringify(log));
const missing = log.games.filter((g) => !fs.existsSync(path.join(ROOT, "data", "games", g.game + ".json")));
const out = [];
for (const lg of missing) {
  const s = await getJSON(`${ESPN}/summary?event=${lg.game}`);
  const c = s.header?.competitions?.[0], cp = (side) => c.competitors.find((x) => x.homeAway === side);
  const h = cp("home"), a = cp("away");
  const players = [];
  for (const side of s.boxscore?.players || []) { const st = side.statistics?.[0]; if (!st) continue; const k = st.keys, idx = (key) => k.indexOf(key);
    for (const at of st.athletes || []) { const v = at.stats || [], g = (key) => v[idx(key)];
      const [fgm, fga] = pair(g("fieldGoalsMade-fieldGoalsAttempted")), [tpm, tpa] = pair(g("threePointFieldGoalsMade-threePointFieldGoalsAttempted")), [ftm, fta] = pair(g("freeThrowsMade-freeThrowsAttempted"));
      players.push({ id: at.athlete.id, n: at.athlete.displayName, t: side.team.id, st: at.starter ? 1 : 0, dnp: at.didNotPlay || !v.length ? 1 : 0, why: at.reason || "", ej: at.ejected ? 1 : 0,
        min: num(g("minutes")), pts: num(g("points")), fgm, fga, tpm, tpa, ftm, fta, reb: num(g("rebounds")), oreb: num(g("offensiveRebounds")), dreb: num(g("defensiveRebounds")),
        ast: num(g("assists")), to: num(g("turnovers")), stl: num(g("steals")), blk: num(g("blocks")), pf: num(g("fouls")), pm: num(g("plusMinus")) }); } }
  const inj = []; for (const side of s.injuries || []) for (const i of side.injuries || []) inj.push({ t: side.team?.id, id: i.athlete?.id, n: i.athlete?.displayName, s: i.status || "" });
  out.push({ id: lg.game, date: c.date, season: s.header?.season?.year, stype: s.header?.season?.type, completed: !!c.status?.type?.completed, neutral: !!c.neutralSite,
    home: h.team.id, away: a.team.id, hs: num(h.score), as: num(a.score), periods: Math.max(4, ...c.competitors.map((x) => (x.linescores || []).length)), players, inj, src: "ESPN summary (bs2-nba-10-fetch)" });
}
fs.writeFileSync(path.join(ROOT, "data", "bs2-nba-10-box.json"), JSON.stringify(out));
console.log(JSON.stringify({ logUpdated: log.updated, logGames: log.games.length, missingBox: missing.map((g) => g.game), fetched: out.map((g) => ({ id: g.id, date: g.date, completed: g.completed, players: g.players.length, hs: g.hs, as: g.as })) }, null, 1));
