// GosuGamers fill: pull finished MLBB pro series from GosuGamers' mobile-legends HTML pages, normalise them,
// map team names to ours, and flag series we already have (public results.json), with score agreement.
//
// Scope (owner-approved): only https://www.gosugamers.net/mobile-legends/... match and tournament pages.
// robots.txt is honoured; no /api/ calls, no login. One request every >= 3.5 s, descriptive user agent.
// Any 403/429/503 or challenge page stops the run at once (no retries around it).
//
// Limitation found 2026-12-14: the results list, tournament listings and tournament brackets on GosuGamers are
// loaded client-side; the server-rendered HTML only carries the 10 newest results (?pageNo is ignored for data).
// So each run sees at most the 10 latest finished series plus their match pages (for best-of).
//
// Run:  node scripts/mlbb/gosu-fill.mjs [--max-requests 60] [--no-match-pages] [--offline]
// Out:  data/mlbb/gosu/series.json, data/mlbb/gosu-fill-report.json
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MD = path.join(ROOT, "data", "mlbb"), OUTDIR = path.join(MD, "gosu");
const BASE = "https://www.gosugamers.net";
const UA = "ODDSSMASH-analyzer (statistical research)";
const PUB_RESULTS = "https://oddssmash.github.io/mlbb/data/results.json";
const GAP_MS = 3500;

const argv = process.argv.slice(2), arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const MAX_REQ = +arg("--max-requests", 60), OFFLINE = argv.includes("--offline"), MATCH_PAGES = !argv.includes("--no-match-pages");
const CACHE = process.env.GOSU_CACHE || (fs.existsSync("G:/") ? "G:/claude-work/oddssmash/gosu/cache" : path.join(os.tmpdir(), "gosu-cache"));
fs.mkdirSync(CACHE, { recursive: true }); fs.mkdirSync(OUTDIR, { recursive: true });

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const writeJSON = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 1) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- polite fetch ----------
const ALLOWED = /^https:\/\/www\.gosugamers\.net\/mobile-legends\/(matches|tournaments)(\/|\?|$)/;
const log = { requests: 0, cacheHits: 0, urls: [], blocked: null };
let last = 0;
class Blocked extends Error {}
async function gosu(url, { cacheKey, fresh = false } = {}) {
  if (!ALLOWED.test(url)) throw new Error("out of scope URL: " + url);
  const cf = cacheKey && path.join(CACHE, cacheKey + ".html");
  if (cf && (!fresh || OFFLINE) && fs.existsSync(cf)) { log.cacheHits++; return fs.readFileSync(cf, "utf8"); }
  if (OFFLINE) return null;
  if (log.requests >= MAX_REQ) throw new Blocked("request cap reached (" + MAX_REQ + ")");
  const wait = last + GAP_MS - Date.now(); if (wait > 0) await sleep(wait);
  last = Date.now(); log.requests++; log.urls.push(url);
  const r = await fetch(url, { headers: { "user-agent": UA, accept: "text/html" }, redirect: "follow" });
  const body = await r.text();
  if ([401, 403, 429, 503].includes(r.status)) throw new Blocked(`HTTP ${r.status} at ${url}`);
  if (/<title>\s*(Just a moment|Attention Required)|cf-chl-|challenge-platform|g-recaptcha"/i.test(body)) throw new Blocked("challenge page at " + url);
  if (!r.ok) return null;
  if (/<title>Page Not Found/i.test(body)) return null;
  if (cf) fs.writeFileSync(cf, body);
  return body;
}

// Next.js app-router pages stream their data as self.__next_f.push([1,"..."]) chunks.
function rsc(html) {
  let out = "";
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) out += JSON.parse('"' + m[1] + '"');
  return out;
}
function objAt(s, key) {
  const i = s.indexOf(key); if (i < 0) return null;
  const st = i + key.indexOf("{");
  let d = 0, inStr = false;
  for (let j = st; j < s.length; j++) {
    const c = s[j];
    if (inStr) { if (c === "\\") j++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === "{") d++; else if (c === "}" && !--d) return JSON.parse(s.slice(st, j + 1));
  }
  return null;
}

// ---------- name mapping ----------
const teamNames = readJSON(path.join(MD, "team-names.json"), {});
const teams = readJSON(path.join(ROOT, "public-mlbb", "data", "teams.json"), []);
let pub = null, pubSrc = null;
try { const r = await fetch(PUB_RESULTS, { headers: { "user-agent": UA } }); if (r.ok) { pub = await r.json(); pubSrc = PUB_RESULTS; } } catch {}
if (!pub) { pub = readJSON(path.join(ROOT, "public-mlbb", "data", "results.json"), []); pubSrc = "public-mlbb/data/results.json (local)"; }
const canon = new Map();
const addCanon = (n) => { if (n) canon.set(norm(n), n); };
function norm(s) { return String(s).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim(); }
for (const t of teams) addCanon(t.name);
for (const v of Object.values(teamNames)) addCanon(v);
for (const x of pub) { addCanon(x.a); addCanon(x.b); }
const aliasByKey = new Map(Object.entries(teamNames).filter(([, v]) => v).map(([k, v]) => [norm(k), v]));
function mapTeam(name, tag) {
  for (const c of [name, tag]) {
    if (!c) continue;
    const k = norm(c);
    if (canon.has(k)) return { ours: canon.get(k), via: c === name ? "name" : "tag" };
    if (aliasByKey.has(k)) return { ours: aliasByKey.get(k), via: c === name ? "alias" : "tag-alias" };
  }
  return { ours: null, via: null };
}

// ---------- event / stage mapping ----------
const LEAGUES = [
  [/^MLBB Championship Tour SEA (\d{4})/i, (m) => `MCT SEA ${m[1]}`],
  [/^MLBB Championship Tour (East Asia|EA) (\d{4})/i, (m) => `MCT EA ${m[2]}`],
  [/^MLBB Championship Tour (Americas|AMER) (\d{4})/i, (m) => `MCT AMER ${m[2]}`],
  [/^MPL (Myanmar|MM)\b/i, () => "MPL MM"], [/^MSL (Myanmar|MM)\b/i, () => "MSL MM"],
  [/^MPL (LATAM|Latin America)\b/i, () => "MPL LATAM"], [/^MPL (Brazil|Brasil|BR)\b/i, () => "MPL BR"],
  [/^MPL (Cambodia|KH)\b/i, () => "MPL KH"], [/^MPL (Indonesia|ID)\b/i, () => "MPL ID"], [/^MPL (Philippines|PH)\b/i, () => "MPL PH"],
  [/^MPL (Malaysia|MY)\b/i, () => "MPL MY"], [/^MPL (Singapore|SG)\b/i, () => "MPL SG"], [/^MPL MENA\b/i, () => "MPL MENA"],
  [/Mahar Cup.*(S|Season )3\b/i, () => "Mahar Cup S3"], [/GG Fest.*Women/i, () => "GG Fest 2026 Women"], [/GG Fest/i, () => "GG Fest 2026"],
  [/China Masters/i, () => "MLBB China Masters"], [/^M(\d+) World Championship/i, (m) => `M${m[1]}`],
];
const ourLeague = (n) => { for (const [re, f] of LEAGUES) { const m = n.match(re); if (m) return f(m); } return null; };
function ourStage(league, child) {
  if (/group/i.test(child)) return "Group Stage";
  if (/play-?in|last chance/i.test(child)) return "Play-in";
  if (/playoff|knockout|bracket|final/i.test(child)) return /^MCT/.test(league || "") ? "Knockout Stage" : "Playoffs";
  if (/regular|week|league/i.test(child)) return "Regular Season";
  return child || null;
}
const boFromScore = (a, b) => { const w = Math.max(a, b); return w <= 1 ? (a + b === 2 ? 2 : 1) : w * 2 - 1; };

// ---------- crawl ----------
const found = new Map();
const pagesSeen = [];
let blockedErr = null;
try {
  const html = await gosu(`${BASE}/mobile-legends/matches/results`, { cacheKey: "results-" + new Date().toISOString().slice(0, 10), fresh: true });
  if (html) {
    const dm = objAt(rsc(html), '"defaultMatches":{');
    pagesSeen.push({ page: "matches/results", paging: dm?.paging, n: dm?.matches?.length || 0 });
    for (const m of dm?.matches || []) found.set(m.matchId, { list: m });
  }
  if (MATCH_PAGES) for (const [id, rec] of found) {
    const m = rec.list;
    const url = `${BASE}/mobile-legends/tournaments/${m.parentId}-${m.parentUrlSafeName}/matches/${m.matchId}-${m.matchUrlSafeName}`;
    rec.url = url;
    const h = await gosu(url, { cacheKey: "match-" + id });
    if (h) rec.detail = objAt(rsc(h), '"match":{"matchId"');
  }
} catch (e) { if (e instanceof Blocked) blockedErr = e.message; else throw e; }
log.blocked = blockedErr;

// ---------- normalise ----------
const keep = readJSON(path.join(OUTDIR, "series.json"), { series: [] }).series || [];
const byId = new Map(keep.map((s) => [s.gosuMatchId, s]));
for (const [id, { list: m, detail: d, url }] of found) {
  const s1 = m.team1Score, s2 = m.team2Score;
  if (s1 == null || s2 == null) continue;
  const league = ourLeague(m.parentName);
  const A = mapTeam(m.team1Name, m.team1Tag), B = mapTeam(m.team2Name, m.team2Tag);
  const games = (d?.matchGames || []).map((g) => ({ n: g.gameNumber, winner: null }));
  byId.set(id, {
    gosuMatchId: id,
    date: new Date(m.startingAt).toISOString(),
    event: m.parentName, league, stageGosu: [m.stageName, m.childName, m.roundName].filter(Boolean).join(" / "),
    stage: ourStage(league, m.childName), round: m.roundName || null,
    teamA: m.team1Name, teamB: m.team2Name, a: A.ours, b: B.ours,
    score: [s1, s2],
    bo: d?.gamesPerMatch || boFromScore(s1, s2), boSource: d?.gamesPerMatch ? "match page" : "inferred from score",
    games: games.length ? games : null, perGameWinners: "not published on GosuGamers (gameResult is always 0)",
    source: url || `${BASE}/mobile-legends/tournaments/${m.parentId}-${m.parentUrlSafeName}/matches/${m.matchId}-${m.matchUrlSafeName}`,
    fetched: new Date().toISOString().slice(0, 10),
  });
}
const series = [...byId.values()].sort((x, y) => x.date.localeCompare(y.date));

// ---------- duplicates vs public results ----------
const H36 = 36 * 3600e3;
const dupes = [];
for (const s of series) {
  s.duplicate = null;
  if (!s.a || !s.b) continue;
  const t = Date.parse(s.date);
  const gap = (x) => Math.abs(Date.parse(x.date) - t);
  const hit = pub.filter((x) => gap(x) <= H36 && ((x.a === s.a && x.b === s.b) || (x.a === s.b && x.b === s.a))).sort((x, y) => gap(x) - gap(y))[0];
  if (!hit) continue;
  const ours = hit.a === s.a ? hit.score : [hit.score[1], hit.score[0]];
  const agree = ours[0] === s.score[0] && ours[1] === s.score[1];
  s.duplicate = { id: hit.id, league: hit.league, stage: hit.stage, date: hit.date, ourScore: ours, bo: hit.bo, scoreAgrees: agree, boAgrees: hit.bo === s.bo };
  dupes.push({ gosu: `${s.teamA} ${s.score.join("-")} ${s.teamB}`, ours: `${s.a} ${ours.join("-")} ${s.b}`, date: s.date.slice(0, 10), scoreAgrees: agree, boAgrees: hit.bo === s.bo });
}

// ---------- gaps ----------
const inRange = (s, a, b) => s.date >= a && s.date < b;
const gapDefs = [
  ["MPL MM 2026 / MSL MM", (s) => /^M[PS]L MM$/.test(s.league || "")],
  ["MPL LATAM 2026", (s) => s.league === "MPL LATAM"],
  ["MPL BR 2026", (s) => s.league === "MPL BR"],
  ["Mahar Cup S3 group stage (dates)", (s) => s.league === "Mahar Cup S3" && s.stage === "Group Stage"],
  ["GG Fest Women playoffs (dates)", (s) => s.league === "GG Fest 2026 Women" && s.stage === "Playoffs"],
  ["MPL KH playoffs (dates)", (s) => s.league === "MPL KH" && s.stage === "Playoffs"],
  ["China Masters S3 playoffs (dates)", (s) => s.league === "MLBB China Masters" && s.stage === "Playoffs"],
  ["MCT SEA 2026 group stage", (s) => s.league === "MCT SEA 2026" && s.stage === "Group Stage"],
  ["MCT EA 2026", (s) => s.league === "MCT EA 2026"],
  ["The MongolZ", (s) => s.a === "The MongolZ" || s.b === "The MongolZ"],
  ["Other tier-1/2, 2026-08-14..2026-12-14, not in our results", (s) => inRange(s, "2026-08-14", "2026-12-15") && !s.duplicate],
];
const gaps = gapDefs.map(([gap, f]) => {
  const xs = series.filter(f);
  return { gap, found: xs.length, first: xs[0]?.date || null, last: xs.at(-1)?.date || null, newSeries: xs.filter((s) => !s.duplicate).length };
});

const names = new Map();
for (const s of series) for (const [raw, ours] of [[s.teamA, s.a], [s.teamB, s.b]]) names.set(raw, ours);
const unmapped = [...names].filter(([, o]) => !o).map(([n]) => n);
const leaguesUnmapped = [...new Set(series.filter((s) => !s.league).map((s) => s.event))];

writeJSON(path.join(OUTDIR, "series.json"), { built: new Date().toISOString(), source: "GosuGamers mobile-legends HTML pages", n: series.length, series });
writeJSON(path.join(MD, "gosu-fill-report.json"), {
  built: new Date().toISOString(),
  command: "node scripts/mlbb/gosu-fill.mjs" + (argv.length ? " " + argv.join(" ") : ""),
  requests: log.requests, cacheHits: log.cacheHits, maxRequests: MAX_REQ, urls: log.urls, blocked: log.blocked,
  limitation: "GosuGamers renders only the 10 newest MLBB results server-side; full result lists, tournament listings and brackets load client-side (from /api/v6, robots-allowed but outside the approved page scope). ?pageNo is ignored for data. Per-game winners are not published (gameResult always 0).",
  pagesSeen, series: series.length,
  gaps,
  duplicates: { comparedWith: pubSrc, n: dupes.length, scoreAgree: dupes.filter((d) => d.scoreAgrees).length, boAgree: dupes.filter((d) => d.boAgrees).length,
    agreementRate: dupes.length ? +(dupes.filter((d) => d.scoreAgrees).length / dupes.length).toFixed(3) : null,
    disagreements: dupes.filter((d) => !d.scoreAgrees || !d.boAgrees), list: dupes },
  mapping: { teams: names.size, mapped: names.size - unmapped.length, unmapped, leaguesUnmapped },
});
console.log(`gosu-fill: ${log.requests} requests (${log.cacheHits} cached), ${series.length} series, ${dupes.length} duplicates (${dupes.filter((d) => d.scoreAgrees).length} agree), unmapped teams: ${unmapped.length}${log.blocked ? ", STOPPED: " + log.blocked : ""}`);
