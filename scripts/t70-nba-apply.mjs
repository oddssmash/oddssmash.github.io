// t70-nba-apply: apply the stored T70 portfolio rules to one day's mainline-log candidates.
// State is built only from box scores before that day; absences come from data/injuries.json "Out" entries (pre-game).
// Usage: node scripts/t70-nba-apply.mjs [YYYY-MM-DD] [A|B]   (A = all markets, B = owner odds floor >= 1.55)
import path from "node:path";
import { ROOT, LOGF, RULESF, rd, r3, loadGames, replay, candidatesFor, publish, oddsFor, ODDS_FLOOR } from "./t70-nba-lib.mjs";

const day = process.argv[2] || new Date().toISOString().slice(0, 10), which = (process.argv[3] || "A").toUpperCase();
const R = rd(RULESF).rules, rules = { calib: R.calib, portfolio: which === "B" ? R.portfolioB || {} : R.portfolioA };
const LOG = rd(LOGF), CLOSING = rd(path.join(ROOT, "data", "odds.json")).closing || {};
let OUT = new Set(); try { OUT = new Set(rd(path.join(ROOT, "data", "injuries.json")).list.filter((x) => /^out$/i.test(x.status)).map((x) => String(x.id))); } catch {}
const ctx = replay(loadGames(), null, day);
const picks = [];
for (const lg of LOG.games.filter((g) => g.date.slice(0, 10) === day))
  for (const c of candidatesFor(lg, ctx, (id) => OUT.has(id), R.model, ctx.season)) {
    c.odds = oddsFor(c, lg, CLOSING);
    if (which === "B" && !(c.odds != null && c.odds >= ODDS_FLOOR)) continue;
    if (publish(c, rules)) picks.push({ game: c.game, market: c.seg, pick: c.pick ?? c.name, side: c.side, line: c.line, calibratedP: r3(c.calP), formulasAgree: c.agree + "/" + c.agreeMax, odds: r3(c.odds), basedOn: c.sample, status: c.y == null ? "pending" : c.y ? "hit" : "miss" });
  }
console.log(JSON.stringify({ day, portfolio: which, n: picks.length, picks }, null, 1));
