// bs2r2-nba-10-fetch: round-2 reviewer 10 (error analyst). Pulls the live published mainline log, ESPN box scores for any
// graded game without a local box, and the official NBA injury reports (T-90/T-60/T-30 before each graded tip) that the
// shared cache G:/claude-work/oddssmash/ir does not already hold (read-only use of that cache; new PDFs go to our scratch).
// Writes ONLY data/bs2r2-nba-10-log.json, data/bs2r2-nba-10-box.json and G:/claude-work/oddssmash/bs2r2-nba-10/ir/*.
// Network: oddssmash.github.io, site.api.espn.com, ak-static.cms.nba.com only.
// Usage: node scripts/bs2r2-nba-10-fetch.mjs
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCR = "G:/claude-work/oddssmash/bs2r2-nba-10", SHARED = "G:/claude-work/oddssmash/ir", PY = "G:/claude-work/oddssmash/venv/Scripts/python.exe";
fs.mkdirSync(`${SCR}/ir/pdf`, { recursive: true }); fs.mkdirSync(`${SCR}/ir/parsed`, { recursive: true });
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
const num = (x) => { const v = Number(x); return Number.isFinite(v) ? v : 0; };
const pair = (s) => String(s || "0-0").split("-").map(num);
const getJSON = async (u) => { const r = await fetch(u, { headers: { "user-agent": "nba-analyzer-research" } }); if (!r.ok) throw new Error(r.status + " " + u); return r.json(); };

const log = await getJSON("https://oddssmash.github.io/nba/data/mainline-log.json");
fs.writeFileSync(path.join(ROOT, "data", "bs2r2-nba-10-log.json"), JSON.stringify(log));
const missing = log.games.filter((g) => !fs.existsSync(path.join(ROOT, "data", "games", g.game + ".json")));
const out = [];
for (const lg of missing) {
  const s = await getJSON(`${ESPN}/summary?event=${lg.game}`);
  const c = s.header?.competitions?.[0], cp = (side) => c.competitors.find((x) => x.homeAway === side);
  const h = cp("home"), a = cp("away"), players = [];
  for (const side of s.boxscore?.players || []) { const st = side.statistics?.[0]; if (!st) continue; const k = st.keys, idx = (key) => k.indexOf(key);
    for (const at of st.athletes || []) { const v = at.stats || [], g = (key) => v[idx(key)];
      const [fgm, fga] = pair(g("fieldGoalsMade-fieldGoalsAttempted")), [tpm, tpa] = pair(g("threePointFieldGoalsMade-threePointFieldGoalsAttempted")), [ftm, fta] = pair(g("freeThrowsMade-freeThrowsAttempted"));
      players.push({ id: at.athlete.id, n: at.athlete.displayName, t: side.team.id, st: at.starter ? 1 : 0, dnp: at.didNotPlay || !v.length ? 1 : 0, why: at.reason || "", ej: at.ejected ? 1 : 0,
        min: num(g("minutes")), pts: num(g("points")), fgm, fga, tpm, tpa, ftm, fta, reb: num(g("rebounds")), oreb: num(g("offensiveRebounds")), dreb: num(g("defensiveRebounds")),
        ast: num(g("assists")), to: num(g("turnovers")), stl: num(g("steals")), blk: num(g("blocks")), pf: num(g("fouls")), pm: num(g("plusMinus")) }); } }
  out.push({ id: lg.game, date: c.date, season: s.header?.season?.year, stype: s.header?.season?.type, completed: !!c.status?.type?.completed, neutral: !!c.neutralSite,
    home: h.team.id, away: a.team.id, hs: num(h.score), as: num(a.score), periods: Math.max(4, ...c.competitors.map((x) => (x.linescores || []).length)), players, src: "ESPN summary (bs2r2-nba-10-fetch)" });
}
fs.writeFileSync(path.join(ROOT, "data", "bs2r2-nba-10-box.json"), JSON.stringify(out));

// ---------- official injury reports at T-90, T-60, T-30 (15-min floor, ET), stepping back up to 8 slots when a slot is missing
const etOff = (ms) => (ms < Date.parse("2026-11-01T06:00Z") ? -4 : -5);
const slotName = (ms) => { const q = 15 * 60e3; ms = Math.floor(ms / q) * q; const d = new Date(ms + etOff(ms) * 3600e3), day = d.toISOString().slice(0, 10);
  let h = d.getUTCHours(); const m = d.getUTCMinutes(), ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; return { ms, name: `Injury-Report_${day}_${String(h).padStart(2, "0")}_${String(m).padStart(2, "0")}${ap}` }; };
const SH_INDEX = JSON.parse(fs.readFileSync(`${SHARED}/index.json`, "utf8"));
const MY_INDEX_F = `${SCR}/ir/index.json`, MY = fs.existsSync(MY_INDEX_F) ? JSON.parse(fs.readFileSync(MY_INDEX_F, "utf8")) : {};
const tips = log.games.map((g) => Date.parse(g.date)).filter((t) => t < Date.now() - 3600e3);
const want = new Set(); for (const t of tips) for (const m of [90, 60, 30]) want.add(slotName(t - m * 60e3).ms);
let fetched = 0, reused = 0, failed = [];
for (const ms of [...want].sort()) {
  const key = slotName(ms).name;
  if (MY[key]) continue;
  if (SH_INDEX[key]?.got && fs.existsSync(`${SHARED}/parsed/${SH_INDEX[key].got}.json`)) { MY[key] = { ...SH_INDEX[key], dir: SHARED }; reused++; continue; }
  let ok = false;
  for (let k = 0; k < 8 && !ok; k++) { const s = slotName(ms - k * 15 * 60e3);
    for (const dir of [SHARED, SCR + "/ir"]) if (!ok && fs.existsSync(`${dir}/parsed/${s.name}.json`)) { MY[key] = { got: s.name, ms: s.ms, back: k, dir }; ok = true; }
    if (ok) break;
    const r = await fetch(`https://ak-static.cms.nba.com/referee/injury/${s.name}.pdf`).catch(() => null);
    if (r && r.ok) { const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 5000 && buf.slice(0, 4).toString() === "%PDF") {
      const pdf = `${SCR}/ir/pdf/${s.name}.pdf`; fs.writeFileSync(pdf, buf);
      const js = execFileSync(PY, ["-I", "-c", "import sys,json;sys.path.insert(0,'G:/claude-work/oddssmash');from irparse import parse_injury_pdf;print(json.dumps(parse_injury_pdf(sys.argv[1])))", pdf], { maxBuffer: 64e6 }).toString();
      fs.writeFileSync(`${SCR}/ir/parsed/${s.name}.json`, js); MY[key] = { got: s.name, ms: s.ms, back: k, dir: SCR + "/ir" }; fetched++; ok = true; } } }
  if (!ok) failed.push(key);
}
fs.writeFileSync(MY_INDEX_F, JSON.stringify(MY));
console.log(JSON.stringify({ logUpdated: log.updated, logGames: log.games.length, lastGame: log.games.map((g) => g.date).sort().pop(), missingBox: out.map((g) => ({ id: g.id, date: g.date, completed: g.completed })), irSlots: want.size, reused, fetched, failed }, null, 1));
