// BS2R2-NBA-08 (round-2 reviewer 08): checks the live-replay inputs (data/pbp rebuilt by bs7-live-lib) against ESPN's own
// play-by-play for recent December games: score, FGA and FTA at the end of Q1, the half and Q3 (the inputs of the app's
// next-quarter total fix: shot pace = (FGA + 0.44 FTA) / minutes, points pace). Network: ESPN summary API only.
// Raw responses cached in G:/claude-work/oddssmash/bs2r2-nba-08/espn/. Writes data/bs2r2-nba-08-espn.json.
//   node scripts/bs2r2-nba-08-espn.mjs [maxGames=12]
import fs from "node:fs";
import path from "node:path";
import { DATA, writeJSON } from "./lib/util.mjs";
import { loadGames, teamSoFar, scoreAtEl, elOf } from "./bs7-live-lib.mjs";
const CACHE = "G:/claude-work/oddssmash/bs2r2-nba-08/espn"; fs.mkdirSync(CACHE, { recursive: true });
const MAX = Number(process.argv[2] || 12);
const G = loadGames().filter(({ g }) => g.date >= "2026-12-08");
// spread the sample over days: every k-th game, fixed
const step = Math.max(1, Math.floor(G.length / MAX)), pick = G.filter((_, i) => i % step === 0).slice(0, MAX);
const rows = [];
for (const { p, g } of pick) {
  const f = path.join(CACHE, `${g.id}.json`); let j;
  if (fs.existsSync(f)) j = JSON.parse(fs.readFileSync(f, "utf8"));
  else { const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${g.id}`); if (!r.ok) { rows.push({ gid: g.id, err: r.status }); continue; } j = await r.json(); fs.writeFileSync(f, JSON.stringify(j)); }
  const comp = j.header?.competitions?.[0], homeId = comp?.competitors?.find((c) => c.homeAway === "home")?.id;
  const plays = j.plays || [];
  for (const [name, P] of [["Q1", 1], ["half", 2], ["Q3", 3]]) {
    const upto = plays.filter((x) => (x.period?.number || 0) <= P);
    const box = [0, 1].map((s) => { const mine = upto.filter((x) => (x.team?.id === homeId) === (s === 0) && x.team?.id);
      const fta = mine.filter((x) => /free throw/i.test(x.type?.text || "")).length, fga = mine.filter((x) => x.shootingPlay && !/free throw/i.test(x.type?.text || "")).length; return { fga, fta }; });
    const last = upto.at(-1) || {}, esc = [Number(last.homeScore), Number(last.awayScore)];
    const T = teamSoFar(p, P, 0), rs = scoreAtEl(p.sc, elOf(P, 0)), mins = P * 12;
    const paceE = (box[0].fga + box[1].fga + 0.44 * (box[0].fta + box[1].fta)) / mins, paceR = (T[0].fga + T[1].fga + 0.44 * (T[0].fta + T[1].fta)) / mins;
    rows.push({ gid: g.id, date: g.date, name, espn: { score: esc, fga: box.map((b) => b.fga), fta: box.map((b) => b.fta), paceShots: +paceE.toFixed(4) }, replay: { score: rs, fga: [T[0].fga, T[1].fga], fta: [T[0].fta, T[1].fta], paceShots: +paceR.toFixed(4) },
      scoreMatch: esc[0] === rs[0] && esc[1] === rs[1], paceDiff: +(paceE - paceR).toFixed(4), nextQtrEffectPts: +(1.8578 * (paceE - paceR)).toFixed(3) });
  }
}
const ok = rows.filter((r) => !r.err), pd = ok.map((r) => Math.abs(r.paceDiff)).sort((a, b) => a - b);
const out = { made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-08-espn.mjs " + MAX, games: new Set(ok.map((r) => r.gid)).size, moments: ok.length,
  scoreMatchRate: +(ok.filter((r) => r.scoreMatch).length / Math.max(1, ok.length)).toFixed(3), absPaceDiff: { median: pd[Math.floor(pd.length / 2)], max: pd.at(-1) },
  maxNextQtrEffectPts: Math.max(...ok.map((r) => Math.abs(r.nextQtrEffectPts))), note: "paceDiff = ESPN-play-count shot pace minus replay shot pace (replay drops end-of-quarter heaves); nextQtrEffectPts = how far that moves the app's next-quarter total (beta 1.8578).", rows };
writeJSON(path.join(DATA, "bs2r2-nba-08-espn.json"), out, true);
console.log(JSON.stringify({ games: out.games, moments: out.moments, scoreMatchRate: out.scoreMatchRate, absPaceDiff: out.absPaceDiff, maxNextQtrEffectPts: out.maxNextQtrEffectPts }));
for (const r of ok.filter((r) => !r.scoreMatch || Math.abs(r.paceDiff) > 0.05).slice(0, 10)) console.log(JSON.stringify(r));
