// bs2-m05: DATA AUDITOR - rosters, players, stand-ins, region labels (every team, every player) + roster-aware strength test.
// Read-only on existing files. Network: only https://oddssmash.github.io (published teams.json / players.json).
// Writes data/mlbb/bs2-m05-roster-audit.json only.
// Run: node scripts/mlbb/bs2-m05-roster-audit.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const PUB = "G:/claude-work/oddssmash/pub";
const OUT = path.join(MD, "bs2-m05-roster-audit.json");
const WSTART = "2026-09-14", WEND = "2026-12-14";
const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { if (d !== undefined) return d; throw new Error("read " + f); } };
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const r5 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1e5) / 1e5);
const lg = (x) => 1 / (1 + Math.exp(-x)), clip = (p) => Math.min(0.999, Math.max(0.001, p));

// ------------------------------------------------------------ published data (network: oddssmash.github.io only)
const BASEURL = "https://oddssmash.github.io/mlbb/data/";
const get = async (f) => { const r = await fetch(BASEURL + f); if (!r.ok) throw new Error(f + " " + r.status); return r.json(); };
const [PT, PP] = await Promise.all([get("teams.json"), get("players.json")]);

// ------------------------------------------------------------ names
const TN = rj(path.join(MD, "team-names.json"), {});
const ALIAS = { "srg.og": "selangor red giants", srg: "selangor red giants" };
const key = (n) => { const l = String(n || "").trim().toLowerCase(); return ALIAS[l] || (TN[l] ? TN[l].toLowerCase() : l); };
const norm = (n) => String(n || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
const PALIAS = { domengkite: "domeng", flaptzy: "flap", kyletzy: "kyle" };
const pid = (x) => { const raw = String(x.page || x.player || "").replace(/ \(page does not exist\)$/, ""); const n = norm(raw); return PALIAS[n] || n; };

// ------------------------------------------------------------ league -> home region
const LREG = { "MPL PH": "PH", "MPL ID": "ID", "MPL MY": "MY", "MPL SG": "SG", "MPL KH": "KH", "MPL MENA": "MENA", "MPL LATAM": "LATAM", "MPL BR": "BR", "MSL TH": "TH", "MPL MM": "MM", "MSL MM": "MM", "MTC TR": "TR", MCC: "CIS", "MLBB China Masters": "CN", "SURGE EU S3": "EU" };
const CUP = new Set(["BetBoom RoL", "Mahar Cup S3"]); // open cups: not a home league
const INTL = new Set(["M7", "MSC 2026", "MCT AMER 2026", "MCT EA 2026", "MCT SEA 2026", "GG Fest 2026", "MCC Mekong S7"]);

// ------------------------------------------------------------ matches: pages + published series (dedupe like rc-m3)
const all = [];
for (const f of fs.readdirSync(path.join(MD, "pages"))) {
  const p = rj(path.join(MD, "pages", f));
  for (const m of p.matches || []) { if (!m.done || !m.games?.length || m.walkover || !m.date) continue; all.push({ src: "page", id: m.id, date: m.date, league: m.league, stage: m.stage, bo: m.bo, aRaw: m.a, bRaw: m.b, a: key(m.a), b: key(m.b), score: m.score, games: m.games.map((g) => g.w) }); }
}
const pubS = []; for (const f of fs.readdirSync(path.join(PUB, "mlbb-series"))) { const s = rj(path.join(PUB, "mlbb-series", f)); pubS.push({ src: "pub", id: s.id, date: s.date, league: s.league, stage: s.stage, bo: s.bo, aRaw: s.a, bRaw: s.b, a: key(s.a), b: key(s.b), score: s.score, games: (s.games || []).map((g) => g.w) }); }
const byPair = new Map(); for (const m of all) { const k = [m.a, m.b].sort().join("~"); (byPair.get(k) || byPair.set(k, []).get(k)).push(m); }
let merged = 0; for (const s of pubS) { const k = [s.a, s.b].sort().join("~"); const c = (byPair.get(k) || []).find((m) => !m.hit && Math.abs(Date.parse(m.date) - Date.parse(s.date)) < 36 * 3600e3 && m.score[0] + m.score[1] === s.score[0] + s.score[1]); if (c) { c.hit = 1; merged++; } else all.push(s); }
const done = all.filter((m) => !/Women/i.test(m.league) && m.league !== "GG Fest 2026 Women").sort((a, b) => a.date.localeCompare(b.date));
const DATAEND = done.at(-1).date;

// ------------------------------------------------------------ local season rosters
const RF = {}; // fileKey -> {fetched, teams: key -> {raw, starters:[ids], names:[], subs:[ids], all:n}}
for (const f of fs.readdirSync(path.join(MD, "rosters"))) {
  const r = rj(path.join(MD, "rosters", f)); const fk = f.replace(/\.json$/, ""); RF[fk] = { fetched: r.fetched, page: r.page, teams: {} };
  for (const [t, ps] of Object.entries(r.teams || {})) { const st = ps.filter((x) => !x.sub && x.role); RF[fk].teams[key(t)] = { raw: t, starters: st.map(pid), names: st.map((x) => x.player), roles: st.map((x) => x.role), subs: ps.filter((x) => x.sub).map(pid), n: ps.length }; }
}
const rfKeys = Object.keys(RF).sort((a, b) => b.length - a.length);
const seasonOfId = (id) => rfKeys.find((k) => String(id).startsWith(k)) || null;
// season date span from matches
const SSPAN = {}; for (const m of done) { const s = seasonOfId(m.id); if (!s) continue; const x = (SSPAN[s] ||= { from: m.date, to: m.date, teams: new Set() }); if (m.date < x.from) x.from = m.date; if (m.date > x.to) x.to = m.date; x.teams.add(m.a); x.teams.add(m.b); }

// ------------------------------------------------------------ A. TEAMS (every published team)
const teamRows = []; const idSeen = new Map(), nameSeen = new Map(), keySeen = new Map();
for (const t of PT) { (idSeen.get(t.id) || idSeen.set(t.id, []).get(t.id)).push(t.name); (nameSeen.get(norm(t.name)) || nameSeen.set(norm(t.name), []).get(norm(t.name))).push(t.name); (keySeen.get(key(t.name)) || keySeen.set(key(t.name), []).get(key(t.name))).push(t.name); }
const dupTeamIds = [...idSeen].filter(([, v]) => v.length > 1).map(([id, v]) => ({ id, names: v }));
const dupTeamNorm = [...nameSeen].filter(([, v]) => v.length > 1).map(([n, v]) => ({ norm: n, names: v }));
const dupTeamKey = [...keySeen].filter(([, v]) => v.length > 1).map(([k, v]) => ({ key: k, names: v }));
// near-duplicates: one normalized name is the other plus a country/region suffix or 'esports'
const SUFX = /(ph|id|my|sg|kh|mm|th|tr|ar|br|cis|mena|esports|esport|gaming|team|academy|club)$/;
const stem = (n) => { let s = norm(n).replace(/^team/, ""); for (let i = 0; i < 3; i++) s = s.replace(SUFX, ""); return s; };
const stemG = new Map(); for (const t of PT) (stemG.get(stem(t.name)) || stemG.set(stem(t.name), []).get(stem(t.name))).push(t);
const nearDupTeams = [...stemG].filter(([s, v]) => v.length > 1 && s.length >= 3).map(([s, v]) => ({ stem: s, teams: v.map((t) => `${t.name} [${t.region}, ${t.league}, last ${String(t.last).slice(0, 10)}]`), sharedPlayers: (() => { const ids = v.map((t) => new Set((t.roster || []).map((r) => norm(r.id)))); let n = 0; for (const x of ids[0]) if (ids.slice(1).some((s) => s.has(x))) n++; return n; })() }));

// match-derived facts per team key
const TM = new Map(); for (const m of done) for (const [k, raw] of [[m.a, m.aRaw], [m.b, m.bRaw]]) { const x = TM.get(k) || TM.set(k, { raws: new Set(), leagues: new Map(), lastLeague: null, lastHome: null, last: null, n: 0, inWin: 0 }).get(k); x.raws.add(raw); x.n++; if (m.date >= WSTART) x.inWin++; x.leagues.set(m.league, (x.leagues.get(m.league) || 0) + 1); x.last = m.date; x.lastLeague = m.league; if (LREG[m.league]) x.lastHome = { league: m.league, region: LREG[m.league], date: m.date }; }

// published roster player -> teams
const rosterOwners = new Map(); for (const t of PT) for (const r of t.roster || []) { const k = norm(r.id); (rosterOwners.get(k) || rosterOwners.set(k, []).get(k)).push(t.name); }

for (const t of PT) {
  const k = key(t.name), mt = TM.get(k), ros = t.roster || [];
  const issues = [];
  if (ros.length < 5) issues.push(ros.length === 0 ? "NO_ROSTER" : `SHORT_ROSTER_${ros.length}`);
  const roles = ros.map((r) => r.role); if (ros.length && new Set(roles).size !== roles.length) issues.push("DUP_ROLE:" + roles.join("/"));
  const unver = ros.filter((r) => /page_does_not_exist/.test(r.id)); if (unver.length) issues.push(`UNVERIFIED_PLAYER_PAGE_${unver.length}`);
  const shared = ros.filter((r) => (rosterOwners.get(norm(r.id)) || []).length > 1); if (shared.length) issues.push("PLAYER_ON_2+_ROSTERS:" + shared.map((r) => r.id + "=" + rosterOwners.get(norm(r.id)).join("|")).join("; "));
  const exp = mt?.lastHome?.region || null;
  if (!mt) issues.push("NO_MATCHES_UNDER_KEY");
  if (exp && t.region !== exp && t.region !== "WOMEN") issues.push(`REGION_${t.region}_BUT_HOME_LEAGUE_${mt.lastHome.league}=${exp}`);
  if (!exp && ["INTL", "AMER", "EA"].includes(t.region)) issues.push(`REGION_${t.region}_IS_EVENT_NOT_HOME (no home league in data)`);
  if (CUP.has(t.league) && !exp) issues.push(`REGION_FROM_OPEN_CUP_${t.league}`);
  if (mt && new Set([...mt.raws].map(norm)).size > 1) issues.push("NAMES_IN_MATCHES:" + [...mt.raws].join("|") + " leagues:" + [...mt.leagues.keys()].join("|"));
  if (t.last && t.last.slice(0, 10) < WSTART) issues.push("STALE_LAST_" + t.last.slice(0, 10));
  teamRows.push({ name: t.name, id: t.id, region: t.region, league: t.league, last: t.last?.slice(0, 10), roster: ros.map((r) => r.player), matches: mt?.n || 0, inWindow: mt?.inWin || 0, homeLeagueRegion: exp, issues });
}
// match teams in window with no published entry
const pubKeys = new Set(PT.map((t) => key(t.name)));
const windowTeamsMissingFromPublished = [...TM].filter(([k, x]) => x.inWin > 0 && !pubKeys.has(k)).map(([k, x]) => ({ key: k, names: [...x.raws], windowSeries: x.inWin, leagues: [...x.leagues.keys()] }));

// pairs of published teams sharing 3+ roster players (rename, acquisition, or parse copy): ratings split across two ids
const sharedCore = []; for (let i = 0; i < PT.length; i++) for (let j = i + 1; j < PT.length; j++) { const A = new Set((PT[i].roster || []).map((r) => norm(r.id))); const sh = (PT[j].roster || []).filter((r) => A.has(norm(r.id))).map((r) => r.player); if (sh.length >= 3) { const [o, n] = String(PT[i].last) < String(PT[j].last) ? [PT[i], PT[j]] : [PT[j], PT[i]]; sharedCore.push({ shared: sh.length, players: sh, older: `${o.name} [${o.region}, ${o.league}, last ${String(o.last).slice(0, 10)}, series ${o.series}]`, newer: `${n.name} [${n.region}, ${n.league}, last ${String(n.last).slice(0, 10)}, series ${n.series}]` }); } }
// key collisions: published names that the alias table folds into one rating key, with the leagues seen under each raw name
const keyCollisions = dupTeamKey.map((d) => ({ ...d, rawInMatches: [...new Set(done.filter((m) => m.a === d.key || m.b === d.key).map((m) => (m.a === d.key ? m.aRaw : m.bRaw) + " @ " + m.league))] }));
// ------------------------------------------------------------ B. PLAYERS (every published player)
const pIdSeen = new Map(), pNorm = new Map(); for (const p of PP) { (pIdSeen.get(p.id) || pIdSeen.set(p.id, []).get(p.id)).push(p.team); (pNorm.get(norm(p.name)) || pNorm.set(norm(p.name), []).get(norm(p.name))).push(p); }
const dupPlayerIds = [...pIdSeen].filter(([, v]) => v.length > 1).map(([id, v]) => ({ id, teams: v }));
const sameNameDiffId = [...pNorm].filter(([, v]) => new Set(v.map((p) => p.id)).size > 1).map(([n, v]) => ({ name: n, entries: v.map((p) => `${p.id} (${p.team}, ${p.role}, ${p.games}g, last ${String(p.last).slice(0, 10)})`) }));
const sameTeamDupPlayers = [...pNorm].map(([n, v]) => { const byT = {}; for (const p of v) (byT[p.team] ||= []).push(p); return Object.entries(byT).filter(([, ps]) => ps.length > 1).map(([t, ps]) => ({ name: n, team: t, ids: ps.map((p) => `${p.id} (${p.games}g, last ${String(p.last).slice(0, 10)})`) })); }).flat();
// also names that differ only by suffix like _page_does_not_exist_ / _Burmese_player_ on the same team
const baseName = (id) => norm(String(id).replace(/_?\(?[A-Za-z]+_player\)?_?|_?page_does_not_exist_?/g, ""));
const bn = new Map(); for (const p of PP) { const k2 = baseName(p.id) + "|" + p.team; (bn.get(k2) || bn.set(k2, []).get(k2)).push(p.id); }
const sameTeamDupIds = [...bn].filter(([, v]) => v.length > 1).map(([k2, v]) => ({ key: k2, ids: v }));
const PT_BYNAME = new Map(PT.map((t) => [t.name, t]));
const playerRows = []; let pNoRoster = 0, pTeamMismatch = 0, pMulti = 0, pUnver = 0, pNoTeamEntry = 0;
for (const p of PP) {
  const iss = []; const owners = rosterOwners.get(norm(p.id)) || [];
  if (!PT_BYNAME.has(p.team)) { iss.push("TEAM_NOT_IN_TEAMS_JSON:" + p.team); pNoTeamEntry++; }
  if (!owners.length) { iss.push("ON_NO_PUBLISHED_ROSTER"); pNoRoster++; }
  else if (!owners.includes(p.team)) { iss.push("TEAM_FIELD_" + p.team + "_BUT_ROSTER_" + owners.join("|")); pTeamMismatch++; }
  if ((p.teams || []).length > 1) { pMulti++; iss.push("PLAYED_FOR:" + p.teams.map((x) => x.t + "(" + x.n + ")").join("|")); }
  if (/page_does_not_exist/.test(p.id)) { pUnver++; iss.push("UNVERIFIED_PAGE"); }
  if (iss.length) playerRows.push({ id: p.id, name: p.name, team: p.team, role: p.role, games: p.games, last: String(p.last).slice(0, 10), issues: iss });
}

// ------------------------------------------------------------ C. ROSTER CHANGES across local season files (per team, chronological)
const teamSeasons = new Map(); for (const [fk, R] of Object.entries(RF)) for (const [k, v] of Object.entries(R.teams)) { if (v.starters.length < 5) continue; (teamSeasons.get(k) || teamSeasons.set(k, []).get(k)).push({ season: fk, from: SSPAN[fk]?.from || R.fetched, L: v.starters.slice(0, 5), names: v.names.slice(0, 5) }); }
const rosterChanges = []; for (const [k, ss] of teamSeasons) { ss.sort((a, b) => a.from.localeCompare(b.from)); for (let i = 1; i < ss.length; i++) { const a = ss[i - 1], b = ss[i]; const kept = b.L.filter((x) => a.L.includes(x)).length; if (kept < 5) rosterChanges.push({ team: k, from: a.season, to: b.season, kept, out: a.names.filter((_, j) => !b.L.includes(a.L[j])), in: b.names.filter((_, j) => !a.L.includes(b.L[j])) }); } }
// published current roster vs latest local season roster
const pubVsLocal = []; for (const t of PT) { const ss = teamSeasons.get(key(t.name)); if (!ss?.length || !(t.roster || []).length) continue; const last = ss.sort((a, b) => a.from.localeCompare(b.from)).at(-1); const P = t.roster.map((r) => norm(r.id)); const kept = last.L.filter((x) => P.includes(x)).length; if (kept < 5) pubVsLocal.push({ team: t.name, localSeason: last.season, kept, local: last.names, published: t.roster.map((r) => r.player) }); }
// player moves across teams (season rosters): player id -> list of (season, team)
const pMoves = new Map(); for (const [k, ss] of teamSeasons) for (const s of ss) s.L.forEach((id, j) => (pMoves.get(id) || pMoves.set(id, []).get(id)).push({ team: k, season: s.season, from: s.from, name: s.names[j] }));
const movers = [...pMoves].map(([id, v]) => ({ id, teams: [...new Set(v.map((x) => x.team))], v })).filter((x) => x.teams.length > 1);
// a player listed as starter for 2+ teams in the SAME season file
const sameSeasonDup = []; for (const [fk, R] of Object.entries(RF)) { const seen = new Map(); for (const [k, v] of Object.entries(R.teams)) for (const id of v.starters) (seen.get(id) || seen.set(id, []).get(id)).push(k); for (const [id, ts] of seen) if (ts.length > 1) sameSeasonDup.push({ season: fk, player: id, teams: ts }); }

// ------------------------------------------------------------ D. STAND-INS / SUBS and season coverage (matched team has a roster?)
const coverage = []; for (const [fk, sp] of Object.entries(SSPAN)) { const R = RF[fk]; const miss = [...sp.teams].filter((k) => !(R.teams[k]?.starters.length >= 5)); coverage.push({ season: fk, fetched: R.fetched?.slice(0, 10), from: sp.from.slice(0, 10), to: sp.to.slice(0, 10), teams: sp.teams.size, missing5: miss.length, missingTeams: miss, rosterFileTeamsNotInMatches: Object.keys(R.teams).filter((k) => !sp.teams.has(k)) }); }
const subsBySeason = Object.fromEntries(Object.entries(RF).map(([fk, R]) => [fk, Object.values(R.teams).reduce((s, v) => s + v.subs.length, 0)]));
const sixPlus = []; for (const [fk, R] of Object.entries(RF)) for (const [k, v] of Object.entries(R.teams)) if (v.starters.length > 5) sixPlus.push({ season: fk, team: k, starters: v.names });
// what was knowable when: season files fetched 2026-11-12; matches dated before fetch use a roster that may include later changes
const knowable = { rosterFetchDates: [...new Set(Object.values(RF).map((r) => r.fetched?.slice(0, 10)))], windowMatchesAfterLatestFetch: done.filter((m) => m.date >= WSTART && m.date > "2026-11-12T03").length, windowMatchesWithSeasonRoster: done.filter((m) => m.date >= WSTART && seasonOfId(m.id)).length, windowMatches: done.filter((m) => m.date >= WSTART).length };
// junk keys in roster files (parse artifacts)
const junkRosterKeys = []; for (const [fk, R] of Object.entries(RF)) for (const v of Object.values(R.teams)) if (/page does not exist|\//.test(v.raw)) junkRosterKeys.push({ season: fk, key: v.raw });

// ------------------------------------------------------------ E. MCT SEA + M8
const SEA = done.filter((m) => m.league === "MCT SEA 2026"); const seaTeams = [...new Set(SEA.flatMap((m) => [m.a, m.b]))];
const LPROF = rj(path.join(MD, "profiles", "players.json"), {}); const profTeams = new Set(Object.values(LPROF["3m"] || {}).map((p) => key(p.team)));
const SUP = rj(path.join(MD, "rosters-supplied.json"), { teams: {} });
const mctSea = seaTeams.map((k) => { const t = PT.find((x) => key(x.name) === k); const sup = SUP.teams[Object.keys(SUP.teams).find((n) => key(n) === k)]; const supL = sup?.starters?.map((s) => norm(s.page || s.player)); const pubL = (t?.roster || []).map((r) => norm(r.id)); return { team: k, series: SEA.filter((m) => m.a === k || m.b === k).length, published: !!t, pubRegion: t?.region, pubRoster: (t?.roster || []).map((r) => r.player), localSeasonRoster: RF["MCT_2026_Southeast_Asia"]?.teams[k]?.starters.length ?? null, localPlayerProfiles3m: profTeams.has(k), suppliedMatchesPublished: supL ? supL.filter((x) => pubL.includes(x)).length + "/5" : null, otherLeagues: [...(TM.get(k)?.leagues.keys() || [])].filter((l) => l !== "MCT SEA 2026") }; });
const M8L = rj(path.join(MD, "m8.json"), {}), M8P = rj(path.join(PUB, "m8.json"), {});
const m8 = ["main", "wildcard"].flatMap((g) => (M8P[g] || []).map((s, i) => { const t = s.team ? PT.find((x) => key(x.name) === key(s.team)) : null; const iss = []; if (!s.team) iss.push("SLOT_UNFILLED"); else if (!t) iss.push("NOT_IN_TEAMS_JSON"); if (t && (t.roster || []).length < 5) iss.push("TEAMS_JSON_ROSTER_" + (t.roster || []).length); if ((s.roster || []).length < 5) iss.push("M8_JSON_ROSTER_" + (s.roster || []).length); if (t && t.last?.slice(0, 10) < WSTART) iss.push("LAST_GAME_" + t.last.slice(0, 10)); const lt = M8L[g]?.[i]?.team; if (lt !== s.team) iss.push(`LOCAL_M8_SAYS_${lt}`); return { group: g, slot: i + 1, via: s.via, team: s.team, region: t?.region, league: t?.league, last: t?.last?.slice(0, 10), roster: (t?.roster || []).map((r) => r.player), issues: iss }; }));

// ------------------------------------------------------------ F. ROSTER-AWARE vs TEAM-ONLY strength (walk-forward)
// lineup for a match: that season's roster file starters; for events with no own roster (intl/cups without file or empty):
// the team's latest season roster whose season STARTED before the match (knowable). Players carry ratings across teams.
const lineupAt = (k, m) => { const s = seasonOfId(m.id); const own = s && RF[s].teams[k]; if (own && own.starters.length >= 5) return { L: own.starters.slice(0, 5), how: "season" }; const ss = (teamSeasons.get(k) || []).filter((x) => x.from < m.date).sort((a, b) => a.from.localeCompare(b.from)); return ss.length ? { L: ss.at(-1).L, how: "prior" } : null; };
const won = (m) => (m.score[0] > m.score[1] ? 1 : m.score[0] < m.score[1] ? 0 : null);
function seriesP(pg, bo) { if (bo === 2) return null; const need = Math.ceil(bo / 2), memo = new Map(); const f = (a, b) => { if (a === need) return 1; if (b === need) return 0; const k = a * 10 + b; if (memo.has(k)) return memo.get(k); const v = pg * f(a + 1, b) + (1 - pg) * f(a, b + 1); memo.set(k, v); return v; }; return f(0, 0); }
const PREV = new Map(); // previous lineup per team (for change flag)
function run(P) {
  const T = new Map(), PL = new Map(), out = []; PREV.clear();
  const tr = (k) => T.get(k) ?? 0;
  for (const m of done) {
    const LA = lineupAt(m.a, m), LB = lineupAt(m.b, m);
    // new player prior: their current team's rating (knowable), else 0
    const pr = (id, k) => (PL.has(id) ? PL.get(id) : P.newP === "team" ? tr(k) : 0);
    const str = (k, Lx) => { if (!Lx || P.alpha === 0) return tr(k); const pm = Lx.L.reduce((s, id) => s + pr(id, k), 0) / 5; return (1 - P.alpha) * tr(k) + P.alpha * pm; };
    const d = str(m.a, LA) - str(m.b, LB), pg = lg(d), pS = seriesP(pg, m.bo), y = won(m);
    const chg = (k, Lx) => { const p = PREV.get(k); return Lx && p ? Lx.L.filter((x) => p.includes(x)).length : null; };
    const kA = chg(m.a, LA), kB = chg(m.b, LB);
    const moved = (Lx, k) => Lx ? Lx.L.filter((id) => P.lastTeam.get(id) && P.lastTeam.get(id) !== k).length : 0;
    if (m.date >= WSTART && m.date < WEND && y != null && pS != null) out.push({ m, pS, y, nPrior: [LA, LB].filter((x) => x && x.how === "prior").length, both: !!(LA && LB), change: (kA != null && kA <= 3) || (kB != null && kB <= 3), mover: moved(LA, m.a) + moved(LB, m.b) > 0 });
    for (const w of m.games) { const yy = w === 1 ? 1 : 0; const dd = str(m.a, LA) - str(m.b, LB); const err = yy - lg(dd); T.set(m.a, tr(m.a) + P.k * err); T.set(m.b, tr(m.b) - P.k * err); if (P.alpha > 0) { if (LA) for (const id of LA.L) PL.set(id, pr(id, m.a) + P.kp * err); if (LB) for (const id of LB.L) PL.set(id, pr(id, m.b) - P.kp * err); } }
    for (const [Lx, k] of [[LA, m.a], [LB, m.b]]) if (Lx) { PREV.set(k, Lx.L); for (const id of Lx.L) P.lastTeam.set(id, k); }
  }
  return out;
}
const brier = (xs) => (xs.length ? xs.reduce((s, x) => s + (x.pS - x.y) ** 2, 0) / xs.length : null);
const ll = (xs) => (xs.length ? xs.reduce((s, x) => s - Math.log(clip(x.y ? x.pS : 1 - x.pS)), 0) / xs.length : null);
const acc = (xs) => (xs.length ? xs.filter((x) => (x.pS >= 0.5) === (x.y === 1)).length / xs.length : null);
const mkP = (o) => ({ k: 0.16, kp: 0.16, alpha: 0, newP: "team", ...o, lastTeam: new Map() });
const base0 = run(mkP({})); const cut = base0[Math.floor(base0.length * 0.6)].m.date;
const split = (xs) => ({ old: xs.filter((x) => x.m.date < cut), nw: xs.filter((x) => x.m.date >= cut) });
const grid = []; for (const k of [0.1, 0.16, 0.24]) for (const alpha of [0, 0.25, 0.5, 0.75, 1]) for (const kp of alpha ? [0.08, 0.16, 0.24] : [0]) for (const newP of alpha ? ["team", "zero"] : ["team"]) { const o = run(mkP({ k, alpha, kp, newP })); const s = split(o); grid.push({ k, alpha, kp, newP, old: r5(brier(s.old)), nw: r5(brier(s.nw)), o }); }
const bestTeam = grid.filter((g) => g.alpha === 0).reduce((a, b) => (b.old < a.old ? b : a));
const bestRoster = grid.filter((g) => g.alpha > 0).reduce((a, b) => (b.old < a.old ? b : a));
function boot(a, b, N = 2000) { let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const d = a.map((x, i) => (x.pS - x.y) ** 2 - (b[i].pS - b[i].y) ** 2); const n = d.length; const ms = []; for (let k = 0; k < N; k++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(rnd() * n)]; ms.push(s / n); } ms.sort((x, y) => x - y); return { n, meanDiff: r5(d.reduce((s, v) => s + v, 0) / n), lo90: r5(ms[Math.floor(N * 0.05)]), hi90: r5(ms[Math.floor(N * 0.95)]), pRosterBetter: r3(ms.filter((v) => v < 0).length / N) }; }
const sub = (o, f) => o.filter(f);
const report = (o) => { const s = split(o); return { nOld: s.old.length, nNew: s.nw.length, brierOld: r5(brier(s.old)), brierNew: r5(brier(s.nw)), llNew: r5(ll(s.nw)), accNew: r3(acc(s.nw)), newChanged: { n: sub(s.nw, (x) => x.change).length, brier: r5(brier(sub(s.nw, (x) => x.change))) }, newMover: { n: sub(s.nw, (x) => x.mover).length, brier: r5(brier(sub(s.nw, (x) => x.mover))) }, newBothLineups: { n: sub(s.nw, (x) => x.both).length, brier: r5(brier(sub(s.nw, (x) => x.both))) }, newNoLineup: { n: sub(s.nw, (x) => !x.both).length, brier: r5(brier(sub(s.nw, (x) => !x.both))) } }; };
const tNew = split(bestTeam.o).nw, rNew = split(bestRoster.o).nw;
// switch: roster model only when both lineups are known, team-only otherwise (choice of the two models made on OLDER above)
const sw = bestRoster.o.map((x, i) => (x.both ? x : bestTeam.o[i])); const swS = split(sw);
const switchModel = { brierOld: r5(brier(swS.old)), brierNew: r5(brier(swS.nw)), llNew: r5(ll(swS.nw)), accNew: r3(acc(swS.nw)), bootstrapNewerVsTeamOnly: boot(swS.nw, tNew) };
const priorSub = (o) => split(o).nw.filter((x) => x.nPrior > 0);
const rosterTest = {
  method: "walk-forward per-game logistic ratings, no region offsets in either model; series Brier on window " + WSTART + ".." + WEND + "; settings chosen on OLDER 60% only, judged on NEWER 40% (cut " + cut.slice(0, 10) + "). Roster model: strength = (1-alpha)*team + alpha*mean(5 starter ratings); player ratings carry across teams.",
  lineupSource: { windowSeries: base0.length, withBothLineups: base0.filter((x) => x.both).length },
  teamOnly: { params: { k: bestTeam.k }, ...report(bestTeam.o) },
  rosterAware: { params: { k: bestRoster.k, alpha: bestRoster.alpha, kp: bestRoster.kp, newP: bestRoster.newP }, ...report(bestRoster.o) },
  bootstrapNewer: boot(rNew, tNew), bootstrapNewerChanged: boot(rNew.filter((x, i) => tNew[i].change || x.change), tNew.filter((x, i) => x.change || rNew[i].change)), bootstrapNewerMover: boot(rNew.filter((x, i) => x.mover || tNew[i].mover), tNew.filter((x, i) => x.mover || rNew[i].mover)),
  switchModel, newerUsingPriorLineup: { n: priorSub(bestTeam.o).length, teamOnly: r5(brier(priorSub(bestTeam.o))), roster: r5(brier(priorSub(bestRoster.o))), sw: r5(brier(priorSub(sw))) },
  grid: grid.map(({ o, ...g }) => g),
};

// ------------------------------------------------------------ summary
const flagged = teamRows.filter((t) => t.issues.length);
const issueCount = {}; for (const t of teamRows) for (const i of t.issues) { const k = i.replace(/[:_](?=[A-Z0-9|].*)[^]*$/, "").replace(/_\d+$/, ""); const kk = i.split(":")[0].replace(/_[A-Z]*\d[\d-]*$|_\d+$/, "").replace(/^REGION_.*_BUT_HOME_LEAGUE.*$/, "REGION_MISMATCH").replace(/^REGION_.*_IS_EVENT_NOT_HOME.*$/, "REGION_IS_EVENT_LABEL").replace(/^STALE_LAST.*$/, "STALE_LAST").replace(/^REGION_FROM_OPEN_CUP.*$/, "REGION_FROM_OPEN_CUP"); issueCount[kk] = (issueCount[kk] || 0) + 1; }
const out = {
  meta: { script: "scripts/mlbb/bs2-m05-roster-audit.mjs", built: new Date().toISOString(), published: { url: BASEURL, teams: PT.length, players: PP.length }, matches: done.length, pubMergedIntoPages: merged, dataEnd: DATAEND, window: [WSTART, WEND] },
  summary: { teamsChecked: PT.length, teamsFlagged: flagged.length, issueCount, dupTeamIds: dupTeamIds.length, dupTeamNorm: dupTeamNorm.length, dupTeamKey: dupTeamKey.length, nearDupTeams: nearDupTeams.length, windowTeamsMissingFromPublished: windowTeamsMissingFromPublished.length,
    playersChecked: PP.length, dupPlayerIds: dupPlayerIds.length, sameNameDiffId: sameNameDiffId.length, playersOnNoRoster: pNoRoster, playersTeamFieldMismatch: pTeamMismatch, playersMultiTeam: pMulti, playersUnverifiedPage: pUnver, playersTeamMissing: pNoTeamEntry,
    rosterChangesBetweenSeasons: rosterChanges.length, rosterChanges3plus: rosterChanges.filter((r) => r.kept <= 2).length, publishedVsLatestLocalDiffer: pubVsLocal.length, movers: movers.length, sameSeasonDupStarters: sameSeasonDup.length, seasonsWithMissingRosters: coverage.filter((c) => c.missing5).length, sixPlusStarters: sixPlus.length, junkRosterKeys: junkRosterKeys.length,
    sharedCorePairs: sharedCore.length, sameTeamDupPlayers: sameTeamDupPlayers.length, sameTeamDupIds: sameTeamDupIds.length, mctSeaTeams: mctSea.length, mctSeaNoLocalProfiles: mctSea.filter((x) => !x.localPlayerProfiles3m).length, m8Slots: m8.length, m8Flagged: m8.filter((x) => x.issues.length).length },
  knowable, dupTeamIds, dupTeamNorm, keyCollisions, sharedCore, sameTeamDupPlayers, sameTeamDupIds, nearDupTeams, windowTeamsMissingFromPublished, flaggedTeams: flagged, mctSea, m8, rosterChanges, pubVsLocal, sameSeasonDup, coverage: coverage.sort((a, b) => b.missing5 - a.missing5), subsBySeason, sixPlus, junkRosterKeys,
  dupPlayerIds, sameNameDiffId, movers: movers.map((x) => ({ id: x.id, path: x.v.sort((a, b) => a.from.localeCompare(b.from)).map((y) => y.season + ":" + y.team) })), flaggedPlayers: playerRows,
  rosterTest,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ summary: out.summary, knowable, rosterTest: { ...rosterTest, grid: undefined } }, null, 1));
