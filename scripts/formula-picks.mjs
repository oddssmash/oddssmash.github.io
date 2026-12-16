// Frozen steals/blocks formula (research 2026-12-15, G:\claude-work\oddssmash\props75\FINAL): applies the rule unchanged to
// upcoming DraftKings lines, freezes each qualifying line the first time it is seen before tip-off, and grades it after the final.
// Writes data/formula-ledger.json (kept between runs) and public/data/formula.json (for the Formula tab).
//
// THE RULE (do not tune it; a changed rule starts its record again from zero):
//   DraftKings steals or blocks main line at 1.5; UNDER; under price from 1.50 up to but not including 1.65 (first price seen);
//   the player had 0 or 1 of that stat in at least 7 of his last 10 played games (no preseason; needs 10 games).
//   Void if he does not play.
// SPORTSBOOK DATA: the line and price are used only to decide whether a line qualifies and to grade it (a filter), never as a
// model input. The player test uses box scores only. ESPN's feed lists the DraftKings main pair as over first, under second
// (checked three ways in the research).
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT, readJSON, writeJSON } from "./lib/util.mjs";

const LED = process.env.FORMULA_LEDGER || path.join(DATA, "formula-ledger.json"), OUT = process.env.FORMULA_OUT || path.join(ROOT, "public", "data", "formula.json");
const STATS = ["stl", "blk"], LINE = 1.5, P_MIN = 1.5, P_MAX = 1.65, NEED = 10, MAX01 = 7;
const START = "2026-12-16"; // the site log starts here; Dec 14 (4/5) is in the research files only
const now = Date.now();
const odds = readJSON(process.env.FORMULA_ODDS || path.join(DATA, "odds.json"), { games: {} }); // FORMULA_ODDS / FORMULA_LEDGER / FORMULA_OUT: test runs only
const inj = readJSON(path.join(DATA, "injuries.json"), { list: [] });
let led = readJSON(LED, null);
if (!led) { // the ledger lives in the build cache; if the cache was lost, start again from the published file
  // start empty only when the published file does not exist yet (404); on any other failure stop without writing, so the record is never wiped
  let r; try { r = await fetch("https://oddssmash.github.io/nba/data/formula.json", { headers: { "cache-control": "no-cache" } }); } catch (e) { console.error("formula picks: ledger missing and the published file could not be fetched; nothing written"); process.exit(1); }
  if (r.status === 404) led = { format: 1, picks: {} };
  else { const j = r.ok ? await r.json().catch(() => null) : null; if (!j) { console.error(`formula picks: restore failed (HTTP ${r.status}); nothing written`); process.exit(1); }
    led = { format: 1, picks: Object.fromEntries((j.picks || []).map((p) => [p.key, p])), seen: { ...(j.seen || {}), ...Object.fromEntries((j.picks || []).map((p) => [p.key, { under: p.price, at: p.frozenAt }])) } }; }
}

led.picks ||= {}; led.seen ||= {};
for (const [k, v] of Object.entries(led.seen)) if (!led.picks[k] && Date.parse(v.at) < now - 3 * 86400000) delete led.seen[k]; // old non-picks

// box scores: every completed non-preseason game, oldest first
const GDIR = path.join(DATA, "games"), games = [];
for (const f of fs.existsSync(GDIR) ? fs.readdirSync(GDIR) : []) { if (!f.endsWith(".json")) continue; const g = readJSON(path.join(GDIR, f)); if (g?.id) games.push(g); }
games.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
const byId = new Map(games.map((g) => [String(g.id), g]));
const played = (p) => p && !p.dnp && (p.min || 0) > 0;
function form(pid, stat, before) { // last 10 played games before `before`, preseason excluded
  const rows = [];
  for (let i = games.length - 1; i >= 0 && rows.length < NEED; i--) { const g = games[i]; if (!g.completed || g.stype === 1 || Date.parse(g.date) >= before) continue; const p = (g.players || []).find((x) => String(x.id) === pid); if (played(p)) rows.push(p[stat] || 0); }
  return rows.length < NEED ? null : { low: rows.filter((v) => v <= 1).length, last10: rows };
}
const outNow = (pid) => (inj.list || []).find((x) => String(x.id) === pid && /^out$/i.test(x.status || ""));
const nameOf = (pid) => { for (let i = games.length - 1; i >= 0; i--) { const p = (games[i].players || []).find((x) => String(x.id) === pid); if (p) return { n: p.n, t: p.t }; } return { n: pid, t: "" }; };

// 1) freeze new qualifying lines (upcoming games only, first price seen)
let added = 0;
for (const [gid, g] of Object.entries(odds.games || {})) {
  if (String(g.provider || "").replace(/\s/g, "").toLowerCase() !== "draftkings" || !(Date.parse(g.date) > now)) continue;
  for (const [pid, s] of Object.entries(g.props || {})) for (const stat of STATS) {
    const key = `${gid}|${pid}|${stat}`; if (led.picks[key] || s[stat] === undefined) continue;
    const pr = g.propPrices?.[pid]?.[stat]; if (!Array.isArray(pr) || pr.length !== 2) continue;
    // FIRST SIGHTING ONLY (rule: first price seen): a line is judged once, the first time the site sees it at 1.5 with both prices;
    // a line that moves into the price band later does not count
    led.seen ||= {}; if (led.seen[key]) continue; led.seen[key] = { line: s[stat], under: pr[1], at: new Date(now).toISOString() };
    const under = pr[1]; if (s[stat] !== LINE || !(under >= P_MIN && under < P_MAX)) continue; // not at 1.5 when first read = never a pick
    const f = form(pid, stat, Date.parse(g.date)); if (!f || f.low < MAX01) continue;
    const who = nameOf(pid), o = outNow(pid);
    led.picks[key] = { key, game: gid, date: g.date, home: g.home, away: g.away, player: { id: pid, n: who.n, t: who.t }, stat, line: LINE, side: "under", price: Math.round(under * 1000) / 1000, overPrice: pr[0], low: f.low, frozenAt: new Date(now).toISOString(), status: "pending", ...(o ? { note: "listed Out when frozen" } : {}) };
    added++;
  }
}
// 2) grade finished games
let graded = 0;
// pending picks: refresh the Out note every run (newest injury list)
for (const p of Object.values(led.picks)) if (p.status === "pending") { if (outNow(String(p.player.id))) p.note = "listed Out on the latest injury list"; else delete p.note; }
for (const p of Object.values(led.picks)) {
  if (p.status !== "pending") continue; const g = byId.get(String(p.game)); if (!g?.completed) continue;
  const b = (g.players || []).find((x) => String(x.id) === String(p.player.id));
  if (!played(b)) { p.status = "void"; p.result = null; } else { p.result = b[p.stat] || 0; p.status = p.result <= 1 ? "win" : "loss"; }
  p.gradedAt = new Date(now).toISOString(); graded++;
}
writeJSON(LED, led);

// 3) public file (newest first); the record counts only picks frozen on or after START
const all = Object.values(led.picks).filter((p) => p.date.slice(0, 10) >= START).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
const done = all.filter((p) => p.status === "win" || p.status === "loss"), wins = done.filter((p) => p.status === "win").length;
const avgP = done.length ? done.reduce((s, p) => s + p.price, 0) / done.length : null;
writeJSON(OUT, {
  format: 1, updated: new Date(now).toISOString(), start: START,
  rule: "DraftKings steals or blocks main line at 1.5, UNDER, under price 1.50 up to but not including 1.65 (first price seen), player had 0 or 1 of that stat in at least 7 of his last 10 played games (no preseason, needs 10). Void if he does not play.",
  backtest: { wins: 175, picks: 252, rate: 0.694, avgPrice: 1.556, breakEven: 0.643, rolling: { wins: 137, picks: 205 }, expectLow: 0.64, expectHigh: 0.68 },
  record: { wins, graded: done.length, voids: all.filter((p) => p.status === "void").length, pending: all.filter((p) => p.status === "pending").length, breakEven: avgP ? 1 / avgP : null },
  seen: led.seen, // first reads (pruned after 3 days), so a rebuilt ledger never judges a line twice
  picks: all, // all picks: the ledger is rebuilt from this file if the build cache is lost
});
console.log(`formula picks: ${added} new, ${graded} graded, record ${wins}/${done.length}`);
