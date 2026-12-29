// One-time check of what the OddsPapi key gives for EuroLeague: plan limits, fixtures, one score, one free odds history.
// Prints counts and limits only. The key comes from the ODDSPAPI_KEY environment variable and is never printed. At most 4 metered calls.
const KEY = process.env.ODDSPAPI_KEY, API = "https://api.oddspapi.io/v4/", out = [];
const say = (t) => { out.push(String(t).split(KEY || "\u0000").join("***")); }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flush = () => out.forEach((t, i) => console.log(`::notice title=EuroLeague probe ${i + 1}::${t.replace(/\r?\n/g, " ").slice(0, 3000)}`));
if (!KEY) { say("no key"); flush(); process.exit(0); }
async function get(p, q = {}) { await sleep(3500); try { const r = await fetch(API + p + "?" + new URLSearchParams({ ...q, apiKey: KEY }), { signal: AbortSignal.timeout(40000) }); const j = await r.json().catch(() => null); if (!r.ok) { say(`${p}: HTTP ${r.status} ${j?.error?.code || j?.code || ""}`); return null; } return j; } catch (e) { say(`${p}: ${e.name}`); return null; } }
try {
  const a = await get("account"), subs = (a?.subscriptions || []).filter((s) => s.is_active), s = subs.find((x) => x.subscription_id === a.current_subscription_id) || subs[0];
  if (s) say(`plan: used ${s.request_count} of ${s.request_limit}; sports ${Array.isArray(s.sport_ids) ? s.sport_ids.length + (s.sport_ids.includes(11) ? " with basketball" : " WITHOUT basketball") : "?"}; books ${Object.keys(s.bookmakers || {}).length}: ${Object.entries(s.bookmakers || {}).slice(0, 60).map(([k, v]) => k + (v.has_live_odds ? "+live" : "") + (v.has_player_props ? "+props" : "")).join(", ")}`);
  if (s && s.request_limit - s.request_count >= 6) {
    const t = await get("tournaments", { sportId: 11 }), eu = (Array.isArray(t) ? t : []).filter((x) => /euro.?league/i.test(x.tournamentName || x.name || "")); say(`tournaments: ${JSON.stringify(eu).slice(0, 700)}`);
    const id = (eu.find((x) => !/women|u18|next gen/i.test(JSON.stringify(x))) || eu[0])?.tournamentId;
    if (id) { const f = await get("fixtures", { tournamentId: id }), L = Array.isArray(f) ? f : f?.fixtures || [], fin = L.filter((x) => x.statusId === 2).sort((x, y) => x.startTime.localeCompare(y.startTime));
      say(`fixtures: ${L.length}, finished ${fin.length}, from ${L.map((x) => x.startTime).sort()[0]} to ${L.map((x) => x.startTime).sort().at(-1)}; seasons ${[...new Set(L.map((x) => x.seasonId))].join(",")}; finished with odds ${fin.filter((x) => x.hasOdds).length}; fields ${Object.keys(L[0] || {}).join(",")}`);
      const g = fin.at(-1); if (g) { const sc = await get("scores", { fixtureId: g.fixtureId }); say(`one score: ${JSON.stringify(sc?.scores).slice(0, 500)}`);
        const bk = Object.keys(s.bookmakers || {}), want = ["pinnacle+30", "bet365", "1xbet"].filter((b) => !bk.length || bk.includes(b)); const h = await get("historical-odds", { fixtureId: g.fixtureId, bookmakers: (want.length ? want : bk.slice(0, 3)).join(",") });
        for (const [b, v] of Object.entries(h?.bookmakers || {})) { const tm = []; let n = 0; for (const m of Object.values(v.markets || {})) for (const o of Object.values(m.outcomes || {})) for (const p of Object.values(o.players || {})) for (const r of p) { n++; tm.push(r.createdAt); } tm.sort(); say(`history ${b}: markets ${Object.keys(v.markets || {}).length}, prices ${n}, first ${tm[0]}, last ${tm.at(-1)}, tip-off ${g.startTime}, after tip-off ${tm.filter((x) => Date.parse(x) > Date.parse(g.startTime) + 600000).length}`); } } } }
} catch (e) { say(`stopped: ${e.name} ${e.message}`); }
flush();
