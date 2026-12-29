// EuroLeague coverage check (BALLDONTLIE, free endpoints only): how many past seasons are available.
// The key is read from the BALLDONTLIE_KEY environment variable only and is never printed. Prints counts, no data is kept.
const KEY = process.env.BALLDONTLIE_KEY, API = "https://api.balldontlie.io/euroleague/v1/";
const note = (t) => console.log(`::notice title=EuroLeague coverage::${t}`);
if (!KEY) { note("BALLDONTLIE_KEY is not saved yet"); process.exit(0); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(p) {
  for (let i = 0; i < 3; i++) {
    await sleep(13000); // free plan: 5 requests a minute
    try { const r = await fetch(API + p, { headers: { Authorization: KEY }, signal: AbortSignal.timeout(30000) });
      if (r.status === 429) { await sleep(60000); continue; } if (!r.ok) return { err: r.status }; const d = (await r.json()).data || []; return { n: d.length, g: Math.round(d.reduce((x, t) => x + (t.games_played || 0), 0) / 2) }; } catch { /* retry */ }
  }
  return { err: "no answer" };
}
const out = [];
for (let y = 2026; y >= 2016; y--) { const t = await get(`teams?season=${y}&per_page=100`), s = await get(`standings?season=${y}&per_page=100`); out.push(`${y}: teams ${t.err ? `error ${t.err}` : t.n}, standings ${s.err ? `error ${s.err}` : `${s.n} rows, about ${s.g} games`}`); if (t.err === 401) break; }
note(out.join(" | "));
