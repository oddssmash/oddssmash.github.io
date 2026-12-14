// Pre-tip teammate absences for the NBA props formula (2026-12-14, data/decide-nba.json finalConfig.absenceSource):
// official NBA injury report, the latest at or before tip-30min, status Out or Doubtful. Box-score "did not play" and box.inj
// are never used as pre-tip knowledge. Used by scripts/props-lab.mjs.
// Store: data/nba-t30-absences.json  { format, source, games: { gameId: { date, src, teams: { teamId: [playerId, ...] } } } }
//  - src "report-pdf": rebuilt from the parsed official report PDFs (decide-nba recipe) when the scratch archive is on this
//    machine (G:/claude-work/oddssmash/ir + bs2r2-nba-04/parsed); the CI build does not have it and keeps the stored entries.
//  - src "injuries.json": the build's own official entries (data/injuries.json, source "nba-injury-report") frozen at the last
//    run before tip-off (the last run before tip wins), for games the PDF archive does not cover.
// Games with no entry have no known pre-tip absences (teamMiss 0); they are counted in the lab output as "no report".
import fs from "node:fs";
import path from "node:path";
import { DATA, readJSON, writeJSON } from "./lib/util.mjs";

export const T30F = path.join(DATA, "nba-t30-absences.json");
const IR = "G:/claude-work/oddssmash/ir", PARSED = "G:/claude-work/oddssmash/bs2r2-nba-04/parsed";
const START = "2026-10-20";
const FLAG = (s) => /^(out|doubtful)$/i.test(String(s || "").trim());

// ---- report slot naming / ET helpers (copied from scripts/bs2-nba-06-fetch.mjs and scripts/decide-nba.mjs)
const etOff = (ms) => (ms < Date.parse("2026-11-01T06:00Z") ? -4 : -5);
const etDay = (ms) => new Date(ms + etOff(ms) * 3600e3).toISOString().slice(0, 10);
const mmdd = (d) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;
function slotName(ms) { const q = 15 * 60e3; ms = Math.floor(ms / q) * q; const d = new Date(ms + etOff(ms) * 3600e3), day = d.toISOString().slice(0, 10); let h = d.getUTCHours(); const m = d.getUTCMinutes();
  const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; return `Injury-Report_${day}_${String(h).padStart(2, "0")}_${String(m).padStart(2, "0")}${ap}`; }
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const flipName = (s) => { const i = s.indexOf(","); return i < 0 ? s : s.slice(i + 1).trim() + " " + s.slice(0, i).trim(); };

// Rebuild from the parsed report PDFs (decide-nba.mjs preTip(), T-30 only). games: completed box scores (names -> ids only).
function fromPdfArchive(games) {
  let INDEX; try { INDEX = JSON.parse(fs.readFileSync(`${IR}/index.json`, "utf8")); } catch { return null; }
  const TEAMS = readJSON(path.join(DATA, "teams.json"), []);
  const teamByName = (nm) => { const t = TEAMS.find((t) => nm === t.name) || TEAMS.find((t) => nm.endsWith(t.short)) || TEAMS.find((t) => nm.replace("LA ", "Los Angeles ") === t.name); return t ? String(t.id) : null; };
  const season = Math.max(...games.filter((g) => g.date.slice(0, 10) >= START).map((g) => g.season || 0));
  const nameIdx = {}; for (const g of games) if (g.season === season) for (const p of g.players || []) if (p.n) (nameIdx[String(p.t)] ||= {})[norm(p.n)] ??= String(p.id);
  const cache = new Map();
  const load = (name) => { if (cache.has(name)) return cache.get(name); let rows = null; try { rows = JSON.parse(fs.readFileSync(`${PARSED}/${name}.json`, "utf8")); } catch {}
    if (!Array.isArray(rows)) { cache.set(name, null); return null; } const m = {};
    for (const r of rows) { if (!r.team || !r.date) continue; const tid = teamByName(r.team); if (!tid) continue; const id = nameIdx[tid]?.[norm(flipName(r.player))]; if (id) (m[r.date + "|" + tid] ||= new Map()).set(id, r.status); }
    cache.set(name, m); return m; };
  const statusAt = (ms, tip, team) => { const ent = INDEX[slotName(ms)]; if (!ent || !ent.got) return null; const rep = load(ent.got); if (!rep) return null; return rep[mmdd(etDay(tip)) + "|" + team] || new Map(); };
  const out = {};
  for (const g of games) { if (g.season !== season || g.stype !== 2 || g.date.slice(0, 10) < START) continue; const tip = Date.parse(g.date), H = String(g.home), A = String(g.away);
    const sH = statusAt(tip - 30 * 60e3, tip, H), sA = statusAt(tip - 30 * 60e3, tip, A); if (!sH || !sA) continue;
    const teams = {}; for (const [t, s] of [[H, sH], [A, sA]]) teams[t] = [...s].filter(([, st]) => FLAG(st)).map(([id]) => id).sort();
    out[String(g.id)] = { date: g.date, src: "report-pdf", teams }; }
  return out;
}

// Load the store; refresh the PDF part when the archive is reachable. Returns Map(gameId -> Map(teamId -> Set(ids))).
export function loadT30(games) {
  const store = readJSON(T30F, null) || { format: 1, games: {} };
  const pdf = fromPdfArchive(games); let rebuilt = 0;
  if (pdf) for (const [gid, e] of Object.entries(pdf)) { store.games[gid] = e; rebuilt++; }
  store.source = "Official NBA injury report: latest at or before tip-30min (report-pdf) or the build's last official injuries.json entries before tip (injuries.json). Status Out or Doubtful. Never box-score did-not-play.";
  if (pdf) writeJSON(T30F, store);
  const map = new Map(); for (const [gid, e] of Object.entries(store.games)) map.set(gid, new Map(Object.entries(e.teams).map(([t, ids]) => [t, new Set(ids.map(String))])));
  return { map, store, rebuilt };
}

// Official Out/Doubtful from data/injuries.json (source "nba-injury-report" only).
export function officialFlagged(list) { return (list || []).filter((x) => x.source === "nba-injury-report" && FLAG(x.status)); }

// Freeze the official entries for upcoming games (tip in the future): the last run before tip-off wins. Never overwrites a
// report-pdf entry. upcoming: [{ gid, date, home, away }]
export function recordUpcoming(store, upcoming, list, now = Date.now()) {
  const off = officialFlagged(list); let n = 0;
  for (const u of upcoming) { if (!(Date.parse(u.date) > now)) continue; const cur = store.games[u.gid]; if (cur && cur.src === "report-pdf") continue;
    const teams = {}; for (const t of [String(u.home), String(u.away)]) teams[t] = off.filter((x) => String(x.team) === t).map((x) => String(x.id)).sort();
    store.games[u.gid] = { date: u.date, src: "injuries.json", frozen: new Date(now).toISOString(), reportTime: off.map((x) => x.reportTime).filter(Boolean).sort().pop() || null, teams }; n++; }
  for (const [gid, e] of Object.entries(store.games)) if (Date.parse(e.date) < now - 400 * 864e5) delete store.games[gid];
  writeJSON(T30F, store); return n;
}
