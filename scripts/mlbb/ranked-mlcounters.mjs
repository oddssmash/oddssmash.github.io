// ranked-mlcounters: weekly snapshot of RANKED (all players, not pro) hero meta from mlcounters.app.
// Owner-approved source. robots.txt welcomes AI crawlers but disallows /counter-index?, /api/, /static/css/, /static/js/:
// none of those are requested. One request every 2.2 s, descriptive user agent, only the pages below:
//   /llms.txt (page index), /meta-ranking (all heroes, meta score, patch arrow), /meta-movers and /meta-movers?days=30
//   (rising/falling), /patch and /patch/<v> (buff/nerf lists), /meta-report/<month> (fixed monthly snapshots, fetched
//   once and then kept in data/mlbb/mlcounters/meta-report-<yyyy-mm>.json), /hero/<slug> (ranked win/pick/ban + counters).
// Writes data/mlbb/mlcounters/<YYYY-MM-DD>.json (dated by the site's "Data as of") and data/mlbb/mlcounters/latest.json.
// Run: node scripts/mlbb/ranked-mlcounters.mjs   (env MLC_CACHE=<dir> re-uses same-day pages already on disk; for dev only)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
const OUTD = path.join(ROOT, "data", "mlbb", "mlcounters");
const BASE = "https://www.mlcounters.app", UA = "ODDSSMASH-analyzer (statistical research)", GAP = 2200;
const T0 = Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUTD, { recursive: true });

// ---------- polite fetch ----------
const DISALLOW = [/^\/counter-index\?/, /^\/api\//, /^\/static\/css\//, /^\/static\/js\//];
let last = 0, requests = 0, cacheHits = 0; const pages = [], failed = [];
const CACHE = process.env.MLC_CACHE ? path.join(process.env.MLC_CACHE, new Date().toISOString().slice(0, 10)) : null;
async function get(p) {
  if (DISALLOW.some((r) => r.test(p))) throw new Error("robots.txt disallows " + p);
  const cf = CACHE && path.join(CACHE, p.replace(/[^A-Za-z0-9.-]+/g, "_") + ".html");
  if (cf && fs.existsSync(cf)) { cacheHits++; pages.push(BASE + p); return fs.readFileSync(cf, "utf8"); }
  for (let i = 0; i < 3; i++) {
    const wait = last + GAP * (i + 1) - Date.now(); if (wait > 0) await sleep(wait);
    last = Date.now(); requests++;
    try {
      const r = await fetch(BASE + p, { headers: { "User-Agent": UA, Accept: "text/html,text/plain" } });
      if (r.status === 404) { failed.push({ p, status: 404 }); return null; }
      if (!r.ok) throw new Error("HTTP " + r.status);
      const t = await r.text(); pages.push(BASE + p);
      if (cf) { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(cf, t); }
      return t;
    } catch (e) { if (i === 2) { failed.push({ p, error: String(e.message || e) }); return null; } }
  }
}

// ---------- html helpers ----------
const ent = (s) => s.replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
const txt = (s) => ent(String(s).replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const num = (s) => { const m = String(s).match(/[-+]?\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };
const slugOf = (s) => (String(s).match(/href="\/hero\/([a-z0-9-]+)"/) || [])[1] || null;
const rows = (html) => [...html.matchAll(/<tr[\s>][\s\S]*?<\/tr>/g)].map((m) => m[0]);
const cells = (tr) => [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);

// ---------- hero key mapping (our keys = Liquipedia names in data/mlbb/heroes-lp.json) ----------
const LP = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, "data", "mlbb", "heroes-lp.json"), "utf8")).heroes);
const strip = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
const BY = new Map(LP.map((k) => [strip(k), k]));
const unmapped = new Set();
const keyOf = (name, slug) => { const k = BY.get(strip(name)) || (slug && BY.get(strip(slug))) || null; if (!k) unmapped.add(name || slug); return k; };

// ---------- 1. page index ----------
const llms = await get("/llms.txt");
if (!llms) throw new Error("llms.txt not reachable");
const asOf = (llms.match(/Data as of:\s*(\d{4}-\d{2}-\d{2})/) || [])[1] || new Date().toISOString().slice(0, 10);
const reportLinks = [...llms.matchAll(/\]\(https:\/\/www\.mlcounters\.app(\/meta-report\/([a-z]+)-(\d{4}))\)/g)].map((m) => ({ p: m[1], mon: m[2], yr: m[3] }));
const patchLinks = [...llms.matchAll(/\[Patch ([\d.]+) buffs and nerfs\]\(https:\/\/www\.mlcounters\.app(\/patch[^)]*)\):\s*(\d{4}-\d{2}-\d{2})/g)].map((m) => ({ version: m[1], p: m[2], date: m[3] }));
const heroSlugsLlms = [...new Set([...llms.matchAll(/\(https:\/\/www\.mlcounters\.app\/hero\/([a-z0-9-]+)\):\s*rank/g)].map((m) => m[1]))];

// ---------- 2. meta ranking: every hero, meta score, rank, patch arrow ----------
const MR = await get("/meta-ranking");
const ranking = {}; let patchVersionCurrent = null;
for (const tr of rows(MR || "")) {
  const slug = slugOf(tr); if (!slug) continue; const c = cells(tr); if (c.length < 3) continue;
  const name = txt((tr.match(/<a href="\/hero\/[^"]+"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/) || [])[1] || slug);
  const pm = tr.match(/data-patch="([a-z]+)"/), pt = tr.match(/title="(?:Buffed|Nerfed|Adjusted) in patch ([\d.]+)"/);
  if (pt) patchVersionCurrent = pt[1];
  ranking[slug] = { name, rank: num(txt(c[0])), metaScore: num(txt(c[c.length - 1])), gameLength: (txt(c[2]).match(/Early|Flat|Late/) || [])[0] || null, glenSlope: num(txt(c[2]).replace(/Early|Flat|Late/, "")), patchCurrent: pm && pm[1] !== "none" && pm[1] !== "all" ? pm[1] : null };
}

// ---------- 3. meta movers (7 and 30 days) ----------
async function movers(p) {
  const h = await get(p); if (!h) return null;
  const cap = (h.match(/hero meta movement from (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/) || []);
  const tb = (h.match(/<table class="movers-table">[\s\S]*?<\/table>/) || [""])[0], out = {};
  for (const tr of rows(tb)) { const slug = slugOf(tr); if (!slug) continue; const c = cells(tr).map(txt); if (c.length < 8) continue;
    out[slug] = { metaScore: num(c[1]), dMeta: num(c[2]), rank: num(c[3]), dRank: /#\d+\s+[-+]\d+/.test(c[3]) ? num(c[3].replace(/^#\d+\s+/, "")) : 0, dWr: num(c[4]), dPick: num(c[5]), dBan: num(c[6]), driver: c[7] }; }
  const hist = (h.match(/Days of history\s*<[^>]*>?\s*(\d+)/) || [])[1];
  return { url: BASE + p, from: cap[1] || null, to: cap[2] || null, historyDays: num(txt(h).match(/Days of history (\d+)/)?.[1] ?? hist), historySince: (txt(h).match(/since (\d{4}-\d{2}-\d{2})/) || [])[1] || null, heroes: out };
}
const mv7 = await movers("/meta-movers"), mv30 = await movers("/meta-movers?days=30");

// ---------- 4. patches ----------
const patches = [];
for (const L of patchLinks) {
  const h = await get(L.p); if (!h) continue; const t = txt(h);
  const list = (lab) => { const m = t.match(new RegExp(lab + ": ([^.]+)\\.")); return m ? m[1].split(/,\s*/).map((s) => s.trim()).filter(Boolean) : []; };
  const pre = {}; // win rate on the last recorded day BEFORE the patch ("was" column): time-appropriate for that date
  for (const tr of rows(h)) { const slug = slugOf(tr); if (!slug) continue; const c = txt(tr), w = c.match(/(\d+\.\d+)% [-+]\d+\.\d+ pts was (\d+\.\d+)%/); if (w) pre[slug] = { wrNow: Number(w[1]), wrBefore: Number(w[2]) }; }
  const mk = (names) => names.map((n) => ({ name: n, key: keyOf(n) }));
  patches.push({ version: L.version, releaseDate: L.date, url: BASE + L.p, buffed: mk(list("Buffed")), nerfed: mk(list("Nerfed")), adjusted: mk(list("Adjusted")),
    wrBeforePatch: Object.fromEntries(Object.entries(pre).map(([s, v]) => [keyOf(ranking[s]?.name || s, s) || s, v])), note: "wrBefore = site's last recorded day before the release date; wrNow = as of this snapshot (post-hoc, not for back-tests)" });
}

// ---------- 5. monthly reports (fixed; fetched once, then kept) ----------
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const reports = [];
for (const L of reportLinks) {
  const ym = `${L.yr}-${String(MONTHS.indexOf(L.mon) + 1).padStart(2, "0")}`, f = path.join(OUTD, `meta-report-${ym}.json`);
  if (fs.existsSync(f)) { reports.push(JSON.parse(fs.readFileSync(f, "utf8"))); continue; }
  const h = await get(L.p); if (!h) continue; const t = txt(h);
  const tables = [...h.matchAll(/<table>[\s\S]*?<\/table>/g)].map((m) => m[0]);
  const parseT = (tb) => rows(tb).map((tr) => { const slug = slugOf(tr); if (!slug) return null; const c = cells(tr).map(txt); if (c.length < 6) return null;
    const nm = ent((tr.match(/alt="([^"]+)"/) || [])[1] || slug), wr = c[2].match(/(\d+\.\d+)% from (\d+\.\d+)%/), pk = c[4].match(/(\d+\.\d+)% from (\d+\.\d+)%/), rk = c[5].match(/#(\d+)\s+(?:up|down|held)?\s*\d*\s*(?:from #(\d+))?/);
    return { key: keyOf(nm, slug), name: nm, wrEnd: wr ? Number(wr[1]) : null, wrStart: wr ? Number(wr[2]) : null, dWr: num(c[3]), pickEnd: pk ? Number(pk[1]) : null, pickStart: pk ? Number(pk[2]) : null, rankEnd: rk ? Number(rk[1]) : null, rankStart: rk && rk[2] ? Number(rk[2]) : rk ? Number(rk[1]) : null };
  }).filter(Boolean);
  const lists = {}; for (const m of h.matchAll(/<h3>([^<]+)<\/h3>\s*<ol>([\s\S]*?)<\/ol>/g)) lists[txt(m[1])] = [...m[2].matchAll(/<li><a href="\/hero\/([a-z0-9-]+)">([^<]+)<\/a><span>([\d.]+)%<\/span><\/li>/g)].map((x) => ({ key: keyOf(ent(x[2]), x[1]), name: ent(x[2]), value: Number(x[3]) }));
  const pub = (h.match(/"datePublished":\s*"(\d{4}-\d{2}-\d{2})"/) || [])[1] || null, per = t.match(/(\d{1,2} \w+ \d{4}) to (\d{1,2} \w+ \d{4})/);
  const rep = { month: ym, url: BASE + L.p, published: pub, period: per ? [per[1], per[2]] : null, method: "wrEnd/wrStart = average ranked win rate over the last/first 7 days of the month; lists = whole-month averages. Fixed after publication.",
    risers: parseT(tables[0] || ""), fallers: parseT(tables[1] || ""), mostBanned: lists["Most banned heroes"] || [], mostPicked: lists["Most picked heroes"] || [], highestWr: lists["Highest win rate"] || [],
    leakageNote: "The report's 'Countered by (today)' column is the counter data on the day the page is read, not of that month: not stored, never used for back-tests." };
  fs.writeFileSync(f, JSON.stringify(rep, null, 1)); reports.push(rep);
}

// ---------- 6. hero pages: ranked win/pick/ban, counters, teammates ----------
const slugs = [...new Set([...Object.keys(ranking), ...heroSlugsLlms])];
const heroes = {};
for (const slug of slugs) {
  const h = await get("/hero/" + slug); if (!h) continue;
  const name = ent((h.match(/<h1>([^<]+)<\/h1>/) || [])[1] || ranking[slug]?.name || slug), key = keyOf(name, slug);
  const stat = (lab) => num((h.match(new RegExp(`stat-value[^"]*">([^<]+)<\\/div>\\s*<div class="stat-label">${lab}<`)) || [])[1]);
  const sections = [...h.matchAll(/<h2 class="(positive|negative)"><i[^>]*><\/i>\s*([^<]+)<\/h2>\s*<div class="data-list">([\s\S]*?)<\/div>\s*<\/div>/g)].map((m) => ({ title: txt(m[2]),
    items: [...m[3].matchAll(/<a href="\/hero\/([a-z0-9-]+)">[\s\S]*?<span class="data-name">([^<]+)<\/span>[\s\S]*?<span class="data-score[^"]*">([^<]+)<\/span>/g)].map((x) => ({ key: keyOf(ent(x[2]), x[1]), adv: num(x[3]) })) }));
  const sec = (re) => sections.filter((s) => re.test(s.title));
  const lane = {}; for (const s of sections) { const m = s.title.match(/^Beats .+ in (.+)$/) || s.title.match(/Wins the (.+) Against$/); if (m) (lane[m[1]] ||= {})[/^Beats/.test(s.title) ? "losesTo" : "beats"] = s.items; }
  const R = ranking[slug] || {};
  heroes[key || slug] = { name, slug, url: `${BASE}/hero/${slug}`, role: txt((h.match(/<span class="hero-role[^"]*">([^<]+)<\/span>/) || [])[1] || "") || null,
    lanes: [...h.matchAll(/<span class="hero-lane[^"]*">([^<]+)<\/span>/g)].map((m) => m[1].trim()),
    wr: stat("Win Rate"), pick: stat("Pick Rate"), ban: stat("Ban Rate"), metaScore: num((h.match(/meta-score-value">([^<]+)</) || [])[1]) ?? R.metaScore ?? null, rank: num((h.match(/Ranked <span>#(\d+)/) || [])[1]) ?? R.rank ?? null,
    gameLength: R.gameLength || null, updated: (txt(h).match(/Stats last updated: (\d{4}-\d{2}-\d{2})/) || [])[1] || null,
    // adv = this hero's ranked win-rate edge in points against the other hero (negative: the other hero counters it)
    counteredBy: (sec(/^How to Counter/)[0] || { items: [] }).items, strongAgainst: (sec(/is Strong Against$/)[0] || { items: [] }).items, byLane: lane,
    bestTeammates: (sec(/^Best Teammates$/)[0] || { items: [] }).items, worstTeammates: (sec(/^Worst Teammates$/)[0] || { items: [] }).items };
}

// ---------- 7. join: patch flags + movers per hero ----------
const latestPatch = [...patches].sort((a, b) => b.releaseDate.localeCompare(a.releaseDate))[0] || null;
const verdictOf = (P, k) => (P.buffed.some((x) => x.key === k) ? "buff" : P.nerfed.some((x) => x.key === k) ? "nerf" : P.adjusted.some((x) => x.key === k) ? "adjust" : null);
const TREND = 0.5; // meta-score points over the window that count as rising / falling
for (const [k, H] of Object.entries(heroes)) {
  H.patch = Object.fromEntries(patches.map((P) => [P.version, verdictOf(P, k)]));
  H.patchLatest = latestPatch ? { version: latestPatch.version, verdict: verdictOf(latestPatch, k), arrow: { buff: "up", nerf: "down", adjust: "tilde" }[verdictOf(latestPatch, k)] || null } : null;
  const a = mv7?.heroes[H.slug], b = mv30?.heroes[H.slug];
  H.mover7 = a || null; H.mover30 = b || null;
  H.trend7 = a ? (a.dMeta >= TREND ? "rising" : a.dMeta <= -TREND ? "falling" : "flat") : null;
  H.trend30 = b ? (b.dMeta >= TREND ? "rising" : b.dMeta <= -TREND ? "falling" : "flat") : null;
}
const top = (mv, s) => (mv ? Object.entries(mv.heroes).map(([slug, v]) => ({ key: Object.keys(heroes).find((k) => heroes[k].slug === slug) || slug, dMeta: v.dMeta, dWr: v.dWr, dBan: v.dBan, driver: v.driver })).sort((x, y) => s * (y.dMeta - x.dMeta)).slice(0, 10) : []);

const ourKeys = new Set(LP), got = new Set(Object.keys(heroes));
const snap = {
  source: "mlcounters.app (ranked play, all players; NOT pro play)", dataAsOf: asOf, fetchedAt: new Date().toISOString(), userAgent: UA, politeGapMs: GAP,
  runSeconds: null, requests, cacheHits, pagesFetched: pages.length, failed, robots: "respected: /counter-index?, /api/, /static/css/, /static/js/ never requested",
  sourceUrls: { index: BASE + "/llms.txt", ranking: BASE + "/meta-ranking", movers7: mv7?.url || null, movers30: mv30?.url || null, patches: patches.map((p) => p.url), reports: reports.map((r) => r.url), heroPages: `${BASE}/hero/<slug> x ${Object.keys(heroes).length}` },
  mapping: { mapped: Object.keys(heroes).filter((k) => ourKeys.has(k)).length, siteHeroes: slugs.length, unmappedSiteNames: [...unmapped], ourHeroesMissingOnSite: LP.filter((k) => !got.has(k)) },
  patchVersionCurrent: patchVersionCurrent || latestPatch?.version || null, patches,
  movers: { rule: `rising/falling = meta score change >= +${TREND} / <= -${TREND} over the window`, d7: mv7 && { from: mv7.from, to: mv7.to, historyDays: mv7.historyDays, historySince: mv7.historySince, rising: top(mv7, 1), falling: top(mv7, -1) }, d30: mv30 && { from: mv30.from, to: mv30.to, rising: top(mv30, 1), falling: top(mv30, -1) } },
  monthlyReports: reports.map((r) => ({ month: r.month, file: `data/mlbb/mlcounters/meta-report-${r.month}.json`, url: r.url, published: r.published, nHeroesWithWr: new Set([...r.risers, ...r.fallers, ...r.highestWr].map((x) => x.key)).size })),
  historyAvailability: "Full per-hero daily history is NOT published as pages: /meta-movers shows only 7/14/30-day windows ending today (plus 6 top-mover sparklines). Time-appropriate history = the fixed monthly reports (~25 heroes each) and the patch pages' pre-patch win rates.",
  heroes,
};
snap.runSeconds = Math.round((Date.now() - T0) / 100) / 10;
const OUTF = path.join(OUTD, `${asOf}.json`);
fs.writeFileSync(OUTF, JSON.stringify(snap, null, 1));
fs.writeFileSync(path.join(OUTD, "latest.json"), JSON.stringify({ file: path.basename(OUTF), dataAsOf: asOf, fetchedAt: snap.fetchedAt }, null, 1));
console.log(`mlcounters ${asOf}: ${Object.keys(heroes).length} heroes (${snap.mapping.mapped} mapped), unmapped ${JSON.stringify(snap.mapping.unmappedSiteNames)}, ${requests} requests (+${cacheHits} cached), ${failed.length} failed, ${snap.runSeconds}s -> ${OUTF}`);
