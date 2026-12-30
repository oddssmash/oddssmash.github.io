// EuroLeague results and schedule from Wikipedia's season articles (MediaWiki API, CC BY-SA 4.0, credited on the page).
// The official EuroLeague site and API are NOT used: their terms do not allow it. No betting data here.
// Finished seasons live in derived/euroleague/history.json (committed). A normal run reads only this season's pages, and
// only downloads them when their revision changed. `node scripts/euroleague/fetch.mjs history` rebuilds the old seasons.
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT, readJSON, writeJSON } from "../lib/util.mjs";
const D = path.join(DATA, "euroleague"), HF = path.join(ROOT, "derived", "euroleague", "history.json"), API = "https://en.wikipedia.org/w/api.php", UA = { "user-agent": "OddssmashAnalyzer/1.0 (https://oddssmash.github.io/)" };
fs.mkdirSync(D, { recursive: true }); fs.mkdirSync(path.dirname(HF), { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(q) { for (let i = 0; i < 3; i++) { try { const r = await fetch(API + "?" + new URLSearchParams({ action: "query", format: "json", redirects: "1", ...q }), { headers: UA, signal: AbortSignal.timeout(30000) }); if (r.ok) return await r.json(); await sleep(5000); } catch { await sleep(3000); } } return null; }
const seasonNow = (d = new Date()) => (d.getUTCMonth() >= 7 ? d.getUTCFullYear() : d.getUTCFullYear() - 1);
const pagesOf = (y) => [`${y}–${String(y + 1).slice(2)} EuroLeague regular season`, `${y + 1} EuroLeague Playoffs`, `${y + 1} EuroLeague Final Four`];
// one name per club, whatever its sponsor or article title was that season
const ALIAS = [[/crvena zvezda/i, "Crvena Zvezda"], [/partizan/i, "Partizan"], [/olimpia mila/i, "Olimpia Milano"], [/be[sş]ikta[sş]/i, "Besiktas"], [/virtus/i, "Virtus Bologna"], [/efes/i, "Anadolu Efes"], [/fenerbah/i, "Fenerbahce"], [/algiris/i, "Zalgiris Kaunas"], [/panathinaikos/i, "Panathinaikos"], [/olympiacos/i, "Olympiacos"], [/real madrid/i, "Real Madrid"], [/barcelona/i, "Barcelona"], [/baskonia/i, "Baskonia"], [/valencia/i, "Valencia"], [/bayern/i, "Bayern Munich"], [/alba berlin/i, "Alba Berlin"], [/asvel/i, "ASVEL"], [/monaco/i, "Monaco"], [/paris/i, "Paris"], [/maccabi/i, "Maccabi Tel Aviv"], [/hapoel/i, "Hapoel Tel Aviv"], [/dubai/i, "Dubai"], [/cska/i, "CSKA Moscow"], [/khimki/i, "Khimki"], [/zenit/i, "Zenit"], [/unics/i, "UNICS Kazan"], [/dar[uü][sş][sş]afaka/i, "Darussafaka"], [/galatasaray/i, "Galatasaray"], [/brose|bamberg/i, "Bamberg"], [/unicaja|m[aá]laga/i, "Unicaja"], [/budu[cć]nost/i, "Buducnost"], [/gran canaria/i, "Gran Canaria"]];
const strip = (s) => String(s || "").replace(/<!--[\s\S]*?-->/g, "").replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, "").replace(/'''?/g, "");
const link = (s) => { const m = strip(s).match(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/); return m ? { t: m[1].trim(), n: (m[2] || m[1]).trim() } : null; };
export const clubName = (n) => { const a = ALIAS.find(([re]) => re.test(n || "")); return a ? a[1] : String(n || ""); };
const club = (s) => { const l = link(s); if (!l) return null; const a = ALIAS.find(([re]) => re.test(l.t) || re.test(l.n)); return a ? a[1] : l.n; };
const MON = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
// Central European (summer) time to UTC: summer time runs from the last Sunday of March to the last Sunday of October
const lastSun = (y, m) => { const d = new Date(Date.UTC(y, m + 1, 0)); return d.getUTCDate() - d.getUTCDay(); };
const utc = (y, m, d, hh, mm) => { const t = Date.UTC(y, m, d, hh, mm), a = Date.UTC(y, 2, lastSun(y, 2), 2), b = Date.UTC(y, 9, lastSun(y, 9), 3); return new Date(t - (t >= a && t < b ? 2 : 1) * 3600000).toISOString(); };
export function parse(text, season, phase) {
  const out = [], re = /^=+\s*(Round\s*\d+)[^=]*=+|\{\{\s*basketballbox/gim; let m, round = null;
  while ((m = re.exec(text))) {
    if (m[1]) { round = +m[1].replace(/\D/g, ""); continue; }
    let d = 0, i = m.index; for (; i < text.length - 1; i++) { if (text[i] === "{" && text[i + 1] === "{") { d++; i++; } else if (text[i] === "}" && text[i + 1] === "}") { d--; i++; if (!d) break; } }
    const inner = text.slice(m.index + 2, i - 1), p = {}; let cur = "", b = 0, s = 0; const push = () => { const k = cur.indexOf("="); if (k > 0) p[cur.slice(0, k).trim().toLowerCase()] = cur.slice(k + 1).trim(); cur = ""; };
    for (let j = 0; j < inner.length; j++) { const c = inner[j], n = inner[j + 1]; if (c === "{" && n === "{") b++; if (c === "}" && n === "}") b--; if (c === "[" && n === "[") s++; if (c === "]" && n === "]") s--; if (c === "|" && b <= 0 && s <= 0) push(); else cur += c; } push();
    const a = club(p.teama), h = club(p.teamb), dm = strip(p.date).match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/); if (!a || !h || !dm) continue;
    const tm = strip(p.time).match(/(\d{1,2}):(\d{2})/), num = (x) => { const v = strip(x).match(/\d+/); return v ? +v[0] : null; }, sa = num(p.scorea), sb = num(p.scoreb), mo = MON.indexOf(dm[2].toLowerCase()); if (mo < 0) continue;
    const q = [1, 2, 3, 4].map((k) => (strip(p[`q${k}`]).match(/\d+/g) || []).map(Number)).map((x) => (x.length === 2 ? x : null)), ot = (strip(p.ot).match(/\d+/g) || []).length >= 2, played = sa != null && sb != null && sa + sb > 60;
    const forfeit = /postpon|cancel|forfeit|walkover|suspended/i.test(strip(p.time) + strip(p.report)) && !played;
    if (forfeit) continue;
    out.push({ id: `${season}-${phase[0]}-${a}-${h}-${dm[3]}${String(mo + 1).padStart(2, "0")}${dm[1].padStart(2, "0")}`.replace(/[^\w-]+/g, "_"), s: season, ph: phase, r: phase === "RS" ? round : null, d: utc(+dm[3], mo, +dm[1], tm ? +tm[1] : 19, tm ? +tm[2] : 0), tm: tm ? 1 : 0, a, b: h, na: link(p.teama).n, nb: link(p.teamb).n, sa: played ? sa : null, sb: played ? sb : null, q: played && q.every(Boolean) ? q : null, ot: ot ? 1 : 0, city: link(p.place)?.n || strip(p.place) || null });
  }
  return out;
}
const PH = ["RS", "PO", "FF"];
async function season(y, revs = {}) {
  const T = pagesOf(y), ids = await api({ prop: "revisions", rvprop: "ids", titles: T.join("|") }); if (!ids) return null; const now = Object.values(ids.query.pages).filter((p) => p.revisions).map((p) => `${p.title}:${p.revisions[0].revid}`).sort().join("|"); if (now === revs.key) return { same: true };
  const j = await api({ prop: "revisions", rvprop: "content", rvslots: "main", titles: T.join("|") }); if (!j) return null; const nm = Object.fromEntries([...(j.query.normalized || []), ...(j.query.redirects || [])].map((r) => [r.to, r.from])), games = [];
  for (const p of Object.values(j.query.pages)) { const t = p.revisions?.[0]?.slots?.main?.["*"]; if (!t) continue; const k = /regular season/i.test(p.title) ? 0 : /playoffs/i.test(p.title) ? 1 : 2; games.push(...parse(t, y, PH[k])); }
  const seen = new Set(); return { key: now, games: games.filter((g) => !seen.has(g.id) && seen.add(g.id)).sort((a, b) => a.d.localeCompare(b.d)) };
}
if (process.argv[1]?.endsWith("fetch.mjs")) {
  const Y = seasonNow();
  if (process.argv[2] === "history") { const all = []; for (let y = 2016; y < Y; y++) { const r = await season(y); if (!r?.games) { console.log(y, "failed"); process.exit(1); } const g = r.games.filter((x) => x.sa != null); console.log(y, r.games.length, "found,", g.length, "played", new Set(g.flatMap((x) => [x.a, x.b])).size, "clubs", g.filter((x) => !x.q).length, "without quarters"); all.push(...g); await sleep(500); }
    fs.writeFileSync(HF, "[\n" + all.map((g) => JSON.stringify(g)).join(",\n") + "\n]\n"); }
  const F = path.join(D, "season.json"), old = readJSON(F, {}), r = await season(Y, old.season === Y ? old : {});
  if (!r) console.log("EuroLeague: Wikipedia did not answer; keeping the last good copy"); else if (r.same) console.log("EuroLeague: no change");
  else if (old.season === Y && r.games.filter((g) => g.sa != null).length < old.games.filter((g) => g.sa != null).length - 5) console.log("EuroLeague: the page lost results (bad edit?); keeping the last good copy");
  else if (!r.games.length) console.log(`EuroLeague ${Y}: no games listed yet, keeping the ${old.season} file`);
  else { if (old.season && old.season !== Y) { const PF = path.join(D, "past.json"); writeJSON(PF, [...readJSON(PF, []).filter((g) => g.s !== old.season), ...old.games.filter((g) => g.sa != null)]); } // a finished season stays in the ratings
    writeJSON(F, { season: Y, key: r.key, fetched: new Date().toISOString(), games: r.games }); console.log(`EuroLeague ${Y}: ${r.games.length} games, ${r.games.filter((g) => g.sa != null).length} played`); }
}
