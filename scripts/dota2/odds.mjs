// Dota 2 (default) or MLBB (ODDS_GAME=mlbb) sportsbook main lines from OddsPapi (oddspapi.io, v4 REST, key in the ODDSPAPI_KEY repository secret).
// FOR DISPLAY AND GRADING ONLY: a book's line chooses which line our pick is tested at; its prices never feed a projection.
// Quota-aware: the monthly allowance is read from /v4/account (unmetered) and the run spends at most its fair share. Sports,
// markets and tournaments are cached; one odds-by-tournaments call per run returns every upcoming Dota 2 fixture with odds.
// The key is read from the environment only and never logged or written. Writes data/dota2/books.json and odds-status.json.
import path from "node:path";
import { DATA, readJSON, writeJSON } from "../lib/util.mjs";
import { planOf, allowance } from "../lib/oddsquota.mjs";

const KEY = process.env.ODDSPAPI_KEY, GAME = ["mlbb", "euroleague"].includes(process.env.ODDS_GAME) ? process.env.ODDS_GAME : "dota2", EURO = GAME === "euroleague", D = path.join(DATA, GAME), API = "https://api.oddspapi.io/v4/";
const SPORT_RE = GAME === "mlbb" ? /mobile.?legends|mlbb/i : /dota/i, LABEL = EURO ? "EuroLeague" : GAME === "mlbb" ? "MLBB" : "Dota 2";
const UPCOMING_F = GAME !== "dota2" ? path.join(path.dirname(DATA), `public-${GAME}`, "data", "upcoming.json") : path.join(D, "upcoming.json");
const STATUS_F = path.join(D, "odds-status.json"), META_F = path.join(D, "oddspapi.json"), BOOKS_F = path.join(D, "books.json");
const status = { run: new Date().toISOString(), ok: false, calls: 0, note: "" };
const done = (note) => { status.note = note; writeJSON(STATUS_F, status); console.log(`OddsPapi: ${note}`); process.exit(0); };
if (!KEY) done("no key in this environment (set the ODDSPAPI_KEY secret); estimated lines only");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0, budget = 0;
async function get(p, params = {}, metered = true) {
  if (metered && status.calls >= budget) { status.capped = true; return null; } // never past this game's share of the month
  const wait = lastCall + 2100 - Date.now(); if (wait > 0) await sleep(wait); lastCall = Date.now();
  const u = API + p + "?" + new URLSearchParams({ ...params, apiKey: KEY });
  try { const r = await fetch(u, { headers: { "user-agent": "OddssmashAnalyzer/1.0 (https://oddssmash.github.io/)" } }); if (metered) { status.calls++; meta.month.calls++; }
    if (r.status === 429) { status.limited = true; return null; } if (!r.ok) { (status.errors ||= []).push(`${p} HTTP ${r.status}`); return null; } return await r.json(); }
  catch (e) { (status.errors ||= []).push(`${p} ${e.message.replace(KEY, "***")}`); return null; }
}
const meta = readJSON(META_F, {}), DAY = 86400000, now = Date.now();
// Pace: the site refreshes every 20-60 minutes, more often than the odds need, so the book is asked at most every 6 hours
// when a match starts within 12 hours, otherwise once a day (and never past this game's share of the month, lib/oddsquota.mjs), and nothing for 12 hours after a "too many requests"
// reply. The free plan has 250 requests a month for all games together. The previous status file is kept when a run is skipped.
{ const up = (() => { const u = readJSON(UPCOMING_F, { matches: [] }); return Array.isArray(u) ? u : u.matches || u.games || []; })(), soon = up.some((m) => { const t = Date.parse(m.date); return t > now - 3 * 3600000 && t < now + 12 * 3600000; });
  const last = Date.parse(meta.lastOddsAt || 0) || 0, gap = soon ? 6 * 3600000 : 24 * 3600000;
  if (meta.pauseUntil && Date.parse(meta.pauseUntil) > now) { console.log(`OddsPapi: paused after a rate-limit reply until ${meta.pauseUntil}`); process.exit(0); }
  if (now - last < gap - 120000) { console.log(`OddsPapi: not due (last call ${Math.round((now - last) / 60000)} min ago, every ${gap / 3600000} h now)`); process.exit(0); } }
meta.lastOddsAt = new Date(now).toISOString();
// 1) quota (unmetered)
const acct = await get("account", {}, false);
const plan = planOf(acct); budget = allowance(GAME, plan, meta, now);
const limit = plan?.limit ?? null, used = plan?.used ?? null, runBudget = Math.min(budget, 3);
status.quota = { limit, used }; status.runBudget = budget; writeJSON(META_F, meta);
if (!plan) done("the plan's limit could not be read: no request made");
if (used >= limit) done(`monthly limit used up (${used}/${limit}); prices start again when it resets on the 1st`);
if (budget < 1) done(`${LABEL}'s share is used for now (${meta.month.calls} this month; ${used}/${limit} on the plan)`);
// 2) cached sport id, markets and tournaments
if (EURO) { meta.sportId = 11; meta.sportsAt = new Date(now).toISOString(); } // basketball
if (!meta.sportId || now - Date.parse(meta.sportsAt || 0) > 45 * DAY) { const sp = await get("sports"); const ds = (sp || []).find((x) => SPORT_RE.test(`${x.sportName} ${x.slug}`)); if (ds) { meta.sportId = ds.sportId; meta.sportsAt = new Date().toISOString(); } }
if (!meta.sportId) { writeJSON(META_F, meta); done(`${LABEL} not found in /v4/sports`); }
if (!meta.markets || now - Date.parse(meta.marketsAt || 0) > 45 * DAY) { const mk = await get("markets"); if (Array.isArray(mk)) { meta.markets = Object.fromEntries(mk.filter((x) => x.sportId === meta.sportId).map((x) => [x.marketId, { name: x.marketName, type: x.marketType, line: x.handicap, period: x.period, outcomes: Object.fromEntries((x.outcomes || []).map((o) => [o.outcomeId, o.outcomeName])) }])); meta.marketsAt = new Date().toISOString(); } }
if (!meta.tours || now - Date.parse(meta.toursAt || 0) > 3 * DAY) { const tt = await get("tournaments", { sportId: meta.sportId }); if (Array.isArray(tt)) { meta.tours = tt.filter((t) => (!EURO || (/^euro.?league$/i.test(t.tournamentName || "") || (/euro.?league/i.test(t.tournamentName || "") && !/women|u18|next gen|junior/i.test(t.tournamentName)))) && (t.upcomingFixtures || 0) + (t.liveFixtures || 0) > 0).map((t) => ({ id: t.tournamentId, name: t.tournamentName })); meta.toursAt = new Date().toISOString(); } }
writeJSON(META_F, meta);
status.sportId = meta.sportId; status.markets = Object.keys(meta.markets || {}).length; status.tournaments = (meta.tours || []).length;
if (!meta.tours?.length) done(`no ${LABEL} tournament with upcoming fixtures`);
if (status.calls >= budget) done(`${LABEL}'s share is used for now (${used}/${limit} on the plan)`);
// 3) odds for every upcoming fixture of those tournaments, one bookmaker (Pinnacle first; another is tried on a later run if empty)
const BOOKS = (process.env.ODDSPAPI_BOOKMAKERS || (EURO ? "bet365,1xbet,draftkings,tipico" : "pinnacle+30,ggbet,1xbet,bet365,betway,unibet")).split(","), bk = (meta.book === "pinnacle" ? "pinnacle+30" : meta.book) || BOOKS[meta.bookTry || 0] || BOOKS[0]; // plain "pinnacle" is refused on this plan
// the API takes at most 5 tournament ids per call (more returns an error); prices come back decimal by default
const ids = meta.tours.map((t) => t.id), fixtures = [], calls = Math.max(1, Math.min(Math.ceil(ids.length / 5), runBudget || 1, 3));
for (let i = 0; i < calls; i++) { const chunk = ids.slice(i * 5, i * 5 + 5); if (!chunk.length) break;
  const res = await get("odds-by-tournaments", { bookmaker: bk, tournamentIds: chunk.join(",") });
  fixtures.push(...(Array.isArray(res) ? res : res?.fixtures || [])); }
// 4) parse each fixture's markets into main lines
const kindEuro = (m) => { const n = `${m.name || ""} ${m.type || ""}`.toLowerCase(), per = String(m.period || "").toLowerCase(); // whole game only, no team, player or part-of-game markets
  if (/quarter|half|1st|2nd|3rd|4th|player|team|odd|even|race|margin/.test(n) || /quarter|half|p\d|q\d|^[1-4]$/.test(per)) return null;
  if (/handicap|spread/.test(n)) return { kind: "handicap" }; if (/total|over|under/.test(n)) return { kind: "total" }; if (/winner|moneyline|match result|^12\b|home.?away/.test(n) || m.type === "12") return { kind: "winner" }; return null; };
const kindOf = (m) => { if (EURO) return kindEuro(m); const n = `${m.name || ""} ${m.type || ""}`.toLowerCase(), map = /map\s*(\d)/.exec(n)?.[1] || (/(1st|first) map/.test(n) ? "1" : null);
  if (/kill/.test(n)) return { kind: /handicap|spread/.test(n) ? "killHcap" : /team|home|away|player/.test(n) && !/total kills/.test(n) ? "teamKills" : "totalKills", map };
  if (/duration|length|time/.test(n)) return { kind: "duration", map };
  if (/handicap|spread/.test(n) && !map) return { kind: "mapHcap" }; if (/total|over|under/.test(n) && /map/.test(n) && !map) return { kind: "totalMaps" };
  if ((/winner|1x2|moneyline|match result|^12/.test(n) || m.type === "12" || m.type === "1x2") && !map) return { kind: "winner" }; if (/winner/.test(n) && map) return { kind: "mapWinner", map }; return null; };
const out = [];
for (const f of fixtures) { const B = f.bookmakerOdds?.[bk] || f.bookmakerOdds?.[bk.split("+")[0]]; if (!B?.markets) continue; const lines = [];
  for (const [mid, mk] of Object.entries(B.markets)) { const def = meta.markets?.[mid] || {}, k = kindOf(def); if (!k || mk.marketActive === false) continue;
    const outs = Object.entries(mk.outcomes || {}).map(([oid, o]) => { const pl = o.players?.["0"] || Object.values(o.players || {})[0] || {}; return { id: oid, name: def.outcomes?.[oid] || pl.bookmakerOutcomeId || oid, price: +pl.price || null, main: !!pl.mainLine, raw: pl.bookmakerOutcomeId || "" }; }).filter((o) => o.price > 1);
    if (outs.length < 2 || (EURO && outs.length !== 2)) continue; if (EURO) outs.sort((x, y) => /^(2|away|under)/i.test(x.name) - /^(2|away|under)/i.test(y.name)); const inv = outs.reduce((a, o) => a + 1 / o.price, 0);
    lines.push({ ...k, marketId: +mid, name: def.name || null, line: def.line ?? null, main: outs.some((o) => o.main), outcomes: outs.map((o) => ({ name: o.name, raw: o.raw, price: o.price, p: Math.round((1 / o.price / inv) * 1000) / 1000 })) }); }
  // keep the main line per kind (flagged by the book, else the line priced closest to even)
  const best = {}; for (const l of lines) { const key = `${l.kind}|${l.map || ""}`, even = Math.abs((l.outcomes[0]?.p ?? 0.5) - 0.5); const cur = best[key]; if (!cur || (l.main && !cur.main) || (l.main === cur.main && even < cur.even)) best[key] = { ...l, even }; }
  if (Object.keys(best).length) out.push({ fixtureId: f.fixtureId, a: f.participant1Name, b: f.participant2Name, aShort: f.participant1ShortName || f.participant1Abbr || null, bShort: f.participant2ShortName || f.participant2Abbr || null, start: f.startTime, tournament: f.tournamentName, lines: Object.values(best).map(({ even, ...l }) => l) }); }
if (status.limited) meta.pauseUntil = new Date(now + 12 * 3600000).toISOString();
if (!out.length) { meta.bookTry = ((meta.bookTry || 0) + 1) % BOOKS.length; delete meta.book; writeJSON(META_F, meta); }
else { meta.book = bk; writeJSON(META_F, meta); }
const store = readJSON(BOOKS_F, { fixtures: [] }), keep = store.fixtures.filter((x) => Date.parse(x.start) > now - 2 * DAY && !out.some((y) => y.fixtureId === x.fixtureId));
writeJSON(BOOKS_F, { source: "OddsPapi (oddspapi.io)", bookmaker: out.length ? bk : store.bookmaker || null, fetched: out.length ? new Date().toISOString() : store.fetched || null, fixtures: [...keep, ...out.map((x) => ({ ...x, book: bk, fetchedAt: new Date().toISOString() }))] });
status.ok = true; status.bookmaker = bk; status.fixtures = fixtures.length; status.withLines = out.length; status.kinds = [...new Set(out.flatMap((x) => x.lines.map((l) => l.kind)))];
done(`${bk}: ${out.length} of ${fixtures.length} fixtures with main lines (${status.kinds.join(", ") || "none"}); quota ${used}/${limit || "?"} before this run, ${status.calls} metered calls`);
