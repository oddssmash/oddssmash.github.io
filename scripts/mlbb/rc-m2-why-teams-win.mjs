// rc-m2: reverse-check brainstorm M2. Why teams win, player on hero, player vs hero, tier-1 MLBB, 2026-09-14 to data end.
// Read-only on data/mlbb. Writes data/mlbb/rc-m2-why-teams-win.json only.
// Run: node scripts/mlbb/rc-m2-why-teams-win.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const rj = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const START = "2026-09-14";
const LEAGUES = new Set(["MPL PH", "MPL ID", "MPL MY", "MPL SG", "MPL KH", "MPL MENA", "MPL LATAM", "MSL TH", "MTC TR", "MCC", "BetBoom RoL", "MCT AMER 2026", "MCT EA 2026", "MLBB China Masters"]);
const ROLES = ["EXP", "Jungle", "Mid", "Gold", "Roam"];
const r3 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 1000) / 1000);
const nk = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const wr = (a) => (a.length ? r3(a.filter(Boolean).length / a.length) : null);
const rec = (a) => ({ n: a.length, w: a.filter(Boolean).length, wr: wr(a) });
const wilsonLo = (k, n, z = 1.96) => { if (!n) return null; const p = k / n, d = 1 + z * z / n; return r3((p + z * z / (2 * n) - z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d); };

// ---------- team names: Liquipedia short-name table, then case-insensitive
const TN = rj(path.join(MD, "team-names.json"));
const canonKey = (n) => { const l = String(n).toLowerCase().trim(); return (TN[l] || n).toLowerCase(); };
const dispCount = {};
const noteName = (n) => { const k = canonKey(n), full = TN[String(n).toLowerCase()] || n; (dispCount[k] ||= {})[full] = (dispCount[k][full] || 0) + 1; };
const disp = (k) => Object.entries(dispCount[k] || { [k]: 1 }).sort((a, b) => (/[A-Z]/.test(b[0]) - /[A-Z]/.test(a[0])) || b[1] - a[1])[0][0];

// ---------- load: data/mlbb/pages (all dates) + newer per-series files (G:/claude-work/oddssmash/pub/mlbb-series), deduped by day + team pair
const SERIES_DIR = process.env.RC_SERIES_DIR || "G:/claude-work/oddssmash/pub/mlbb-series";
const M8_FILE = process.env.RC_M8 || "G:/claude-work/oddssmash/pub/m8.json";
// series files carry no Liquipedia page; season page per league (window only) so rosters can be looked up
const SEASON_PAGE = { "MPL KH": "MPL/Cambodia/Season 11", "MPL ID": "MPL/Indonesia/Season 18", "MPL MY": "MPL/Malaysia/Season 18", "MPL PH": "MPL/Philippines/Season 18", "MPL SG": "MPL/Singapore/Season 12", "MPL MENA": "MPL/MENA/Season 10", "MTC TR": "MTC Turkiye Championship/Season 8", "MCC": "MLBB Continental Championships/Season 8", "BetBoom RoL": "BetBoom Rise of Legends/Season 11", "MCT AMER 2026": "MCT/2026/Americas/Split 2", "MCT EA 2026": "MCT/2026/East Asia/Split 2", "MCT SEA 2026": "MCT/2026/Southeast Asia", "MLBB China Masters": "MLBB China Masters/Season 3", "MSL TH": "MLBB Super League/Thailand/Season 2", "MSL MM": "MSL/Myanmar/unknown" };
const INTL = new Set(["M7", "MSC 2026", "MCT SEA 2026", "MCT AMER 2026", "MCT EA 2026"]);
LEAGUES.add("MCT SEA 2026"); LEAGUES.add("MSL MM"); // owner update: MM region and MCT SEA qualifiers
const ALLM = []; const drafted = (m) => (m.games || []).filter((g) => Array.isArray(g.h1) && g.h1.length === 5 && g.h1.every(Boolean)).length;
for (const f of fs.readdirSync(path.join(MD, "pages"))) { if (!f.endsWith(".json")) continue; for (const m of rj(path.join(MD, "pages", f)).matches || []) ALLM.push({ ...m, src: "pages" }); }
let seriesFiles = 0;
if (fs.existsSync(SERIES_DIR)) for (const f of fs.readdirSync(SERIES_DIR)) { if (!f.endsWith(".json")) continue; let s; try { s = rj(path.join(SERIES_DIR, f)); } catch { continue; } seriesFiles++;
  ALLM.push({ id: s.id, league: s.league, stage: s.stage, bo: s.bo, a: s.a, b: s.b, date: s.date, mvp: s.mvp, score: s.score, done: true, walkover: false, kind: INTL.has(s.league) ? "intl" : "league",
    page: `${SEASON_PAGE[s.league] || s.league}/${s.stage}`, src: "series", games: (s.games || []).map((g) => ({ n: g.n, w: g.w, side1: g.side1, len: g.len, map: g.map, h1: g.h1, h2: g.h2, b1: g.b1, b2: g.b2 })) }); }
// one name per hero (same rule as model.mjs): short forms, then Liquipedia names with punctuation removed
{ const LPH = Object.keys(rj(path.join(MD, "heroes-lp.json")).heroes || {}), strip = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, ""), byStrip = new Map(LPH.map((h) => [strip(h), h])), memo = new Map();
  const SHORT = { matilda: "mathilda", paq: "paquito", yss: "yi sun-shin", yi: "yi sun-shin", yz: "yu zhong", yu: "yu zhong", dyr: "dyrroth", kag: "kagura", khu: "khufra", xb: "x.borg", zx: "zhuxin", bea: "beatrix", leo: "leomord", luo: "luo yi", wan: "wanwan", pove: "phoveus", tig: "tigreal", hel: "helcurt", jaw: "jawhead", bal: "balmond", sil: "silvanna", vale: "valentina", "wu zetian": "zetian", rafa: "rafaela" };
  const HN = (h) => { if (!h) return h; if (memo.has(h)) return memo.get(h); let x = SHORT[String(h).toLowerCase()] || h; const k = strip(x).replace(/and/g, ""); const r = byStrip.get(strip(x)) || [...byStrip].find(([s2]) => s2.replace(/and/g, "") === k)?.[1] || (k.length >= 4 ? [...byStrip].find(([s2]) => s2.startsWith(k))?.[1] : null) || x; memo.set(h, r); return r; };
  for (const m of ALLM) for (const g of m.games || []) for (const f of ["h1", "h2", "b1", "b2"]) if (Array.isArray(g[f])) g[f] = g[f].map(HN); }
// dedupe only ACROSS sources: two series between the same teams on one day inside one source are both kept (e.g. MCT EA group, GZG vs The MongolZ on 2026-10-29)
const DEDUP = new Map(); let dupes = 0; const dkey = (m) => m.date.slice(0, 10) + "|" + [canonKey(m.a), canonKey(m.b)].sort().join("|");
const score = (x) => drafted(x) * 100 + x.games.filter((g) => g.w).length; const ok = (m) => m.date && m.done && !m.walkover && (m.games || []).some((g) => g.w === 1 || g.w === 2);
for (const m of ALLM) if (m.src === "pages" && ok(m)) (DEDUP.get(dkey(m)) || DEDUP.set(dkey(m), []).get(dkey(m))).push(m);
for (const m of ALLM) { if (m.src !== "series" || !ok(m)) continue; const arr = DEDUP.get(dkey(m)) || DEDUP.set(dkey(m), []).get(dkey(m));
  const i = arr.findIndex((x) => x.src === "pages" && !x.claimed && (x.games.filter((g) => g.w).length === m.games.filter((g) => g.w).length || arr.filter((y) => y.src === "pages").length === 1));
  if (i < 0) { arr.push(m); continue; } dupes++; if (score(m) > score(arr[i])) arr[i] = { ...m, claimed: true }; else arr[i].claimed = true; }
const EVERY = [...DEDUP.values()].flat().sort((a, b) => a.date.localeCompare(b.date));
const matches = EVERY.filter((m) => LEAGUES.has(m.league) && m.date >= START);
for (const m of EVERY) { noteName(m.a); noteName(m.b); }
const dataEnd = matches.at(-1).date.slice(0, 10);
const loadInfo = { seriesDir: SERIES_DIR, seriesFiles, duplicatesDropped: dupes, windowMatchesFromSeries: matches.filter((m) => m.src === "series").length, windowMatchesFromPages: matches.filter((m) => m.src === "pages").length,
  excludedNonTier1InSeries: [...new Set(ALLM.filter((m) => m.src === "series" && !LEAGUES.has(m.league)).map((m) => m.league))] };

// ---------- rosters (starters, by season page)
const ROST = {};
for (const f of fs.readdirSync(path.join(MD, "rosters"))) { const r = rj(path.join(MD, "rosters", f)); ROST[r.page] = r.teams; }
const seasonOf = (page) => page.split("/").slice(0, -1).join("/");
const lineupOf = (teamKey, page) => {
  const R0 = ROST[seasonOf(page)]; if (!R0) return { st: "no-roster-file" };
  const k = Object.keys(R0).find((x) => canonKey(x) === teamKey); if (!k) return { st: "team-not-in-roster" };
  const out = []; for (const x of R0[k]) { if (x.sub || !x.role) continue; const i = ROLES.indexOf(x.role); if (i >= 0 && out[i] == null) out[i] = x.player; }
  return out.filter(Boolean).length === 5 ? { st: "ok", L: out } : { st: "incomplete-roster" };
};

// ---------- team-game rows
const lenSec = (s) => { const m = /^(\d+):(\d+)$/.exec(String(s || "").trim()); return m ? +m[1] * 60 + +m[2] : null; };
const rows = []; const games = [];
for (const m of matches) {
  const A = canonKey(m.a), B = canonKey(m.b);
  const played = m.games.filter((g) => g.w === 1 || g.w === 2);
  let wa = 0, wb = 0;
  for (const g of played) {
    const five = (h) => Array.isArray(h) && h.length === 5 && h.every(Boolean);
    const G = { mid: m.id, league: m.league, date: m.date, n: g.n, bo: m.bo, len: lenSec(g.len), map: g.map || null, side1: g.side1 || null, hasHeroes: five(g.h1) && five(g.h2) };
    games.push(G);
    for (const [t, o, won, hs, ohs, bOwn, bOpp, side, lineupPage, myW, opW] of [
      [A, B, g.w === 1, g.h1, g.h2, g.b1, g.b2, g.side1, m.page, wa, wb],
      [B, A, g.w === 2, g.h2, g.h1, g.b2, g.b1, g.side1 ? (g.side1 === "blue" ? "red" : "blue") : null, m.page, wb, wa],
    ]) {
      rows.push({ team: t, opp: o, won, league: m.league, date: m.date, mid: m.id, n: g.n, bo: m.bo, len: G.len, map: G.map, side,
        heroes: five(hs) ? hs.map((x) => String(x).toLowerCase()) : null, oppHeroes: five(ohs) ? ohs.map((x) => String(x).toLowerCase()) : null,
        bansOwn: (bOwn || []).map((x) => String(x).toLowerCase()), bansOpp: (bOpp || []).map((x) => String(x).toLowerCase()),
        scoreBefore: [myW, opW], page: m.page });
    }
    if (g.w === 1) wa++; else wb++;
  }
}
// halves split at the median game date
const gd = games.map((g) => g.date).sort(); const SPLIT = gd[Math.floor(gd.length / 2)];
const half = (d) => (d < SPLIT ? "h1" : "h2");
const byHalf = (arr, f) => ({ all: f(arr), h1: f(arr.filter((x) => half(x.date) === "h1")), h2: f(arr.filter((x) => half(x.date) === "h2")) });
const stableDir = (o, base, key = "wr") => o.h1[key] != null && o.h2[key] != null && Math.sign(o.h1[key] - base) === Math.sign(o.h2[key] - base) && o.h1[key] !== base;

// ---------- coverage
const cov = { matches: matches.length, games: games.length, gamesWithBothDrafts: games.filter((g) => g.hasHeroes).length, gamesWithSide: games.filter((g) => g.side1).length,
  gamesWithLength: games.filter((g) => g.len).length, gamesWithMap: games.filter((g) => g.map).length, split: SPLIT, dataStart: matches[0].date.slice(0, 10), dataEnd,
  byLeague: {} };
for (const g of games) { const x = (cov.byLeague[g.league] ||= { games: 0, drafts: 0 }); x.games++; if (g.hasHeroes) x.drafts++; }

// ---------- league-wide baselines
const blueRows = rows.filter((r) => r.side === "blue");
const baseline = {
  blueSideWR: byHalf(blueRows, (a) => rec(a.map((r) => r.won))),
  blueSideByLeague: Object.fromEntries([...new Set(rows.map((r) => r.league))].map((L) => [L, rec(blueRows.filter((r) => r.league === L).map((r) => r.won))])),
  medianLenSec: (() => { const l = games.map((g) => g.len).filter(Boolean).sort((a, b) => a - b); return l[Math.floor(l.length / 2)]; })(),
};
const MEDLEN = baseline.medianLenSec;

// bans: are b1 bans made BY team a? If so, a team's own most-picked heroes should show up more in the opponent's ban list.
{ let own = 0, opp = 0;
  const pool = {}; for (const r of rows) if (r.heroes) for (const h of r.heroes) ((pool[r.team] ||= {})[h] = (pool[r.team][h] || 0) + 1);
  for (const r of rows) { const top = Object.entries(pool[r.team] || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]); own += r.bansOwn.filter((h) => top.includes(h)).length; opp += r.bansOpp.filter((h) => top.includes(h)).length; }
  baseline.banSemantics = { teamTop3InOwnBanList: own, teamTop3InOppBanList: opp, readAs: opp > own ? "b1 = bans made by team a (they target the opponent's pool)" : "unclear" }; }

// game 2 winner in bo3 game 3 (momentum), and G1 loser comeback
{ const g3 = rows.filter((r) => r.bo === 3 && r.n === 3); const prevWinner = [];
  for (const r of g3) { const g2 = rows.find((x) => x.mid === r.mid && x.n === 2 && x.team === r.team); if (g2) prevWinner.push(g2.won === r.won); }
  baseline.bo3Game3_G2winnerWins = byHalf(g3.filter((r) => rows.find((x) => x.mid === r.mid && x.n === 2 && x.team === r.team)?.won), (a) => rec(a.map((r) => r.won)));
  const g1 = rows.filter((r) => r.n === 1);
  baseline.game1WinnerWinsSeries = (() => { const out = []; for (const r of g1.filter((x) => x.won)) { const all = rows.filter((x) => x.mid === r.mid && x.team === r.team); const w = all.filter((x) => x.won).length, l = all.length - w; out.push(w > l); } return rec(out); })();
}

// ---------- teams
const teamRows = {}; for (const r of rows) (teamRows[r.team] ||= []).push(r);
const teamsAll = Object.entries(teamRows).filter(([, a]) => a.length >= 10).sort((a, b) => b[1].length - a[1].length);
const HEROPICKS = {}; for (const r of rows) if (r.heroes) for (const h of r.heroes) HEROPICKS[h] = (HEROPICKS[h] || 0) + 1;
const META = new Set(Object.entries(HEROPICKS).sort((a, b) => b[1] - a[1]).slice(0, 20).map((x) => x[0]));

function teamProfile(key, a) {
  const base = wr(a.map((r) => r.won));
  const P = { team: disp(key), leagues: [...new Set(a.map((r) => r.league))], games: a.length, record: byHalf(a, (x) => rec(x.map((r) => r.won))) };
  const sideR = a.filter((r) => r.side);
  P.blue = byHalf(sideR.filter((r) => r.side === "blue"), (x) => rec(x.map((r) => r.won)));
  P.red = byHalf(sideR.filter((r) => r.side === "red"), (x) => rec(x.map((r) => r.won)));
  P.blueMinusRed = { all: r3(P.blue.all.wr - P.red.all.wr), h1: r3(P.blue.h1.wr - P.red.h1.wr), h2: r3(P.blue.h2.wr - P.red.h2.wr) };
  const lr = a.filter((r) => r.len);
  P.shortGames = byHalf(lr.filter((r) => r.len < MEDLEN), (x) => rec(x.map((r) => r.won)));
  P.longGames = byHalf(lr.filter((r) => r.len >= MEDLEN), (x) => rec(x.map((r) => r.won)));
  const avg = (x) => (x.length ? Math.round(x.reduce((s, r) => s + r.len, 0) / x.length) : null);
  P.avgLenWinSec = avg(lr.filter((r) => r.won)); P.avgLenLossSec = avg(lr.filter((r) => !r.won));
  // comfort heroes
  const hr = a.filter((r) => r.heroes); const hc = {};
  for (const r of hr) for (const h of r.heroes) (hc[h] ||= []).push(r);
  P.draftGames = hr.length;
  P.comfort = Object.entries(hc).sort((x, y) => y[1].length - x[1].length).slice(0, 6).map(([h, xs]) => ({ hero: h, ...byHalf(xs, (z) => rec(z.map((r) => r.won))) }));
  P.poolBreadth = { uniqueHeroes: Object.keys(hc).length, perGame: r3(Object.keys(hc).length / Math.max(1, hr.length)) };
  P.metaShare = r3(hr.reduce((s, r) => s + r.heroes.filter((h) => META.has(h)).length, 0) / Math.max(1, hr.length * 5));
  P.metaShareWins = r3(hr.filter((r) => r.won).reduce((s, r) => s + r.heroes.filter((h) => META.has(h)).length, 0) / Math.max(1, hr.filter((r) => r.won).length * 5));
  P.metaShareLosses = r3(hr.filter((r) => !r.won).reduce((s, r) => s + r.heroes.filter((h) => META.has(h)).length, 0) / Math.max(1, hr.filter((r) => !r.won).length * 5));
  // pocket picks: hero this team had not picked earlier in the window
  const seen = new Set(), pocket = [], known = [];
  for (const r of hr) { const isP = r.heroes.some((h) => !seen.has(h)); (isP ? pocket : known).push(r); r.heroes.forEach((h) => seen.add(h)); }
  P.withNewHero = rec(pocket.slice(5).map((r) => r.won)); P.withoutNewHero = rec(known.slice(0).map((r) => r.won)); // first 5 drafts excluded from 'new'
  // which bans hurt: for top-5 comfort heroes, WR when the opponent banned it vs not
  P.bansAgainst = P.comfort.slice(0, 5).map((c) => { const ban = hr.filter((r) => r.bansOpp.includes(c.hero)), nob = hr.filter((r) => !r.bansOpp.includes(c.hero));
    return { hero: c.hero, banned: byHalf(ban, (z) => rec(z.map((r) => r.won))), notBanned: rec(nob.map((r) => r.won)) }; });
  // game 1 vs decider; after losing G1
  P.game1 = byHalf(a.filter((r) => r.n === 1), (x) => rec(x.map((r) => r.won)));
  P.decider = byHalf(a.filter((r) => r.bo > 1 && r.n === r.bo), (x) => rec(x.map((r) => r.won)));
  P.afterLosingG1_seriesWon = (() => { const out = []; for (const r of a.filter((x) => x.n === 1 && !x.won && x.bo > 1)) { const s = a.filter((x) => x.mid === r.mid); const w = s.filter((x) => x.won).length; out.push(w > s.length - w); } return rec(out); })();
  P.bo1 = rec(a.filter((r) => r.bo === 1).map((r) => r.won));
  // who beats them
  const vs = {}; for (const r of a) (vs[r.opp] ||= []).push(r.won);
  P.opponents = Object.entries(vs).map(([o, xs]) => ({ opp: disp(o), n: xs.length, w: xs.filter(Boolean).length })).sort((x, y) => (x.w / x.n - y.w / y.n) || y.n - x.n).slice(0, 4);
  // enemy heroes they do worst against (n>=5)
  const eh = {}; for (const r of hr) for (const h of r.oppHeroes) (eh[h] ||= []).push(r);
  P.worstEnemyHeroes = Object.entries(eh).filter(([, xs]) => xs.length >= 5).map(([h, xs]) => ({ hero: h, ...byHalf(xs, (z) => rec(z.map((r) => r.won))) }))
    .sort((x, y) => x.all.wr - y.all.wr).slice(0, 3);
  P.baseWR = base;
  return P;
}
const TEAMS = teamsAll.map(([k, a]) => teamProfile(k, a));

// ---------- regions: a team's region = league of most of its home (non-international) games in all history
const LREG = { "MPL PH": "PH", "MPL ID": "ID", "MPL MY": "MY", "MPL SG": "SG", "MPL KH": "KH", "MPL MM": "MM", "MSL MM": "MM", "MSL TH": "TH", "MPL MENA": "MENA", "MCC": "CIS", "BetBoom RoL": "CIS", "MTC TR": "TR", "MPL LATAM": "LATAM/AMER", "MPL BR": "LATAM/AMER", "MLBB China Masters": "EA/CN" };
const EVREG = { "MCT AMER 2026": "LATAM/AMER", "MCT EA 2026": "EA/CN" }; // fallback for teams seen only at their regional MCT
const regCount = {};
for (const m of EVERY) for (const t of [m.a, m.b]) { const k = canonKey(t), R = LREG[m.league] || (EVREG[m.league] ? "~" + EVREG[m.league] : null); if (R) ((regCount[k] ||= {})[R] = (regCount[k][R] || 0) + m.games.length); }
const regionOf = (k) => { const c = regCount[k]; if (!c) return null; const home = Object.entries(c).filter(([r]) => !r.startsWith("~")).sort((a, b) => b[1] - a[1]); return home.length ? home[0][0] : Object.entries(c).sort((a, b) => b[1] - a[1])[0][0].slice(1); };
for (const t of TEAMS) t.region = regionOf(canonKey(t.team));
const REGION_ORDER = ["PH", "ID", "MY", "SG", "KH", "MM", "TH", "MENA", "CIS", "TR", "LATAM/AMER", "EA/CN"];
const BY_REGION = Object.fromEntries(REGION_ORDER.map((R) => [R, TEAMS.filter((t) => t.region === R).map((t) => ({ team: t.team, games: t.games, wr: t.baseWR }))]));

// ---------- M8: every listed team, any sample size
const M8 = fs.existsSync(M8_FILE) ? rj(M8_FILE) : null;
const M8PROF = [];
if (M8) for (const [slot, list] of [["main", M8.main], ["wildcard", M8.wildcard], ["alsoListed", M8.alsoListed || []]]) for (const e of list || []) {
  if (!e.team) { M8PROF.push({ slot, team: null, via: e.via, note: "slot not decided in m8.json" }); continue; }
  const k = canonKey(e.team), a = teamRows[k] || [];
  const last = a.slice().sort((x, y) => y.date.localeCompare(x.date) || y.n - x.n).slice(0, 10);
  M8PROF.push({ slot, via: e.via, m8Region: e.region, region: regionOf(k), small: a.length < 10, ...(a.length ? teamProfile(k, a) : { team: e.team, games: 0 }),
    last10: { record: `${last.filter((r) => r.won).length}-${last.filter((r) => !r.won).length}`, games: last.map((r) => ({ date: r.date.slice(0, 10), league: r.league, opp: disp(r.opp), game: r.n, won: r.won, side: r.side, heroes: r.heroes, oppHeroes: r.oppHeroes })) } });
}

// ---------- international vs home-league ratings (Elo learned only from home-league games; each region centred at 1500)
const INTLREP = (() => {
  const ELO = {}, HG = {}, K = 20; const get = (k) => ELO[k] ?? 1500; const exp = (ra, rb) => 1 / (1 + 10 ** ((rb - ra) / 400));
  const recs = [];
  for (const m of EVERY) { const A = canonKey(m.a), B = canonKey(m.b);
    for (const g of m.games) { if (g.w !== 1 && g.w !== 2) continue; const y = g.w === 1 ? 1 : 0;
      if (LREG[m.league] && m.kind !== "intl") { const e = exp(get(A), get(B)); ELO[A] = get(A) + K * (y - e); ELO[B] = get(B) - K * (y - e); HG[A] = (HG[A] || 0) + 1; HG[B] = (HG[B] || 0) + 1; continue; }
      if (!INTL.has(m.league)) continue; const RA = regionOf(A), RB = regionOf(B);
      if (!RA || !RB || RA === RB || (HG[A] || 0) < 10 || (HG[B] || 0) < 10) continue;
      const e = exp(get(A), get(B)); recs.push({ date: m.date, ev: m.league, R: RA, opp: RB, y, e, t: disp(A) }, { date: m.date, ev: m.league, R: RB, opp: RA, y: 1 - y, e: 1 - e, t: disp(B) }); } }
  const ds = recs.map((r) => r.date).sort(), split = ds[Math.floor(ds.length / 2)];
  const sum = (a) => ({ n: a.length, actualWR: r3(a.reduce((s, r) => s + r.y, 0) / a.length), expectedWR: r3(a.reduce((s, r) => s + r.e, 0) / a.length), overUnder: r3(a.reduce((s, r) => s + r.y - r.e, 0) / a.length) });
  const out = { dataWindowLabel: "OLDER DATA, outside the 2026-09-14 window: M7 (Jan 2026), MSC 2026 (Jul 2026) and home-league Elo from all history; region-level context only, not a team or player fact", note: "overUnder = actual minus expected, where expected treats every home league as equal strength; positive = region better internationally than its home ratings imply", crossRegionGames: recs.length / 2, split, regions: {} };
  for (const R of REGION_ORDER) { const a = recs.filter((r) => r.R === R); if (!a.length) { out.regions[R] = { n: 0 }; continue; }
    out.regions[R] = { ...sum(a), h1: sum(a.filter((r) => r.date < split)), h2: a.some((r) => r.date >= split) ? sum(a.filter((r) => r.date >= split)) : { n: 0 }, byEvent: Object.fromEntries([...new Set(a.map((r) => r.ev))].map((ev) => [ev, sum(a.filter((r) => r.ev === ev))])), teams: [...new Set(a.map((r) => r.t))] }; }
  return out;
})();

// ---------- players (roster starters, hero by role index)
const lineCov = { teamGames: 0, ok: 0, "no-roster-file": 0, "team-not-in-roster": 0, "incomplete-roster": 0, noDraft: 0 };
const PH = {}; // player -> rows
for (const r of rows) {
  lineCov.teamGames++; if (!r.heroes) { lineCov.noDraft++; continue; }
  const lu = lineupOf(r.team, r.page); lineCov[lu.st]++; if (lu.st !== "ok") continue;
  const olu = lineupOf(r.opp, r.page);
  r.lineup = lu.L;
  lu.L.forEach((p, i) => (PH[`${p}|${disp(r.team)}`] ||= []).push({ hero: r.heroes[i], role: ROLES[i], won: r.won, date: r.date, laneOppHero: r.oppHeroes[i], laneOpp: olu.st === "ok" ? olu.L[i] : null, oppHeroes: r.oppHeroes }));
}
let gamesBothMapped = 0; { const byG = {}; for (const r of rows) if (r.lineup) byG[r.mid + "|" + r.n] = (byG[r.mid + "|" + r.n] || 0) + 1; gamesBothMapped = Object.values(byG).filter((v) => v === 2).length; }
lineCov.gamesBothSidesMapped = gamesBothMapped;

// validation of the roster mapping against MLBBHub scoreboards (actual hero per player, MPL ID/PH/MY S18, full season)
const VAL = (() => {
  const S = rj(path.join(MD, "s18-players.json")).players; const inferred = {};
  const leagues = { "MPL ID": "MPL/Indonesia/Season 18", "MPL PH": "MPL/Philippines/Season 18", "MPL MY": "MPL/Malaysia/Season 18" };
  for (const f of fs.readdirSync(path.join(MD, "pages"))) for (const m of rj(path.join(MD, "pages", f)).matches || []) {
    if (!Object.values(leagues).includes(seasonOf(m.page)) || !m.done) continue;
    for (const g of m.games || []) for (const [t, hs] of [[m.a, g.h1], [m.b, g.h2]]) { if (!hs || hs.length !== 5) continue; const lu = lineupOf(canonKey(t), m.page); if (lu.st !== "ok") continue;
      lu.L.forEach((p, i) => { const o = (inferred[nk(p)] ||= {}); const h = String(hs[i]).toLowerCase(); o[h] = (o[h] || 0) + 1; }); }
  }
  let match = 0, tot = 0, players = 0; const per = [];
  for (const [k, p] of Object.entries(S)) { const inf = inferred[k]; if (!inf || !p.heroes) continue; players++; let mm = 0, tt = 0;
    for (const h of p.heroes) { tt += h.n; mm += Math.min(h.n, inf[h.h.toLowerCase()] || 0); } match += mm; tot += tt; per.push({ p: p.player, actual: tt, overlap: mm }); }
  return { players, actualHeroGames: tot, overlapHeroGames: match, overlapShare: r3(match / tot), worst: per.filter((x) => x.actual >= 10).sort((a, b) => a.overlap / a.actual - b.overlap / b.actual).slice(0, 5) };
})();

// player hero pools + stability rule
const RULE = { minN: 10, minPerHalf: 4, note: "fact passes if n>=10 overall, >=4 games in each half, and the WR is on the same side of the player's own overall WR in both halves (for 'strong'/'weak' hero claims), or on the same side of 50% in both halves for pool-only claims" };
const PLAYERS = []; const PHFACTS = [];
for (const [pk, xs] of Object.entries(PH)) {
  const [player, team] = pk.split("|"); const base = wr(xs.map((x) => x.won));
  const hc = {}; for (const x of xs) (hc[x.hero] ||= []).push(x);
  const pool = Object.entries(hc).sort((a, b) => b[1].length - a[1].length).map(([h, ys]) => ({ hero: h, ...byHalf(ys, (z) => rec(z.map((y) => y.won))) }));
  PLAYERS.push({ player, team, role: xs[0].role, games: xs.length, wr: base, uniqueHeroes: pool.length, top: pool.slice(0, 4) });
  for (const h of pool) if (h.all.n >= RULE.minN && h.h1.n >= RULE.minPerHalf && h.h2.n >= RULE.minPerHalf) {
    const diff = r3(h.all.wr - base); const st = stableDir(h, base);
    PHFACTS.push({ player, team, hero: h.hero, n: h.all.n, wr: h.all.wr, h1: `${h.h1.w}/${h.h1.n}`, h2: `${h.h2.w}/${h.h2.n}`, playerWR: base, diff, stableVsOwnWR: st, bothHalvesOver50: h.h1.wr > 0.5 && h.h2.wr > 0.5, bothHalvesUnder50: h.h1.wr < 0.5 && h.h2.wr < 0.5, wilsonLo: wilsonLo(h.all.w, h.all.n) });
  }
}
PLAYERS.sort((a, b) => b.games - a.games); PHFACTS.sort((a, b) => b.n - a.n);
// lane matchup: player vs the enemy hero in his own lane (same role index), and vs any enemy hero
const LANE = []; const VSANY = [];
for (const [pk, xs] of Object.entries(PH)) {
  const [player, team] = pk.split("|"); const base = wr(xs.map((x) => x.won));
  const lc = {}; for (const x of xs) (lc[x.laneOppHero] ||= []).push(x);
  for (const [h, ys] of Object.entries(lc)) if (ys.length >= 6) { const o = byHalf(ys, (z) => rec(z.map((y) => y.won))); LANE.push({ player, team, vsLaneHero: h, n: o.all.n, wr: o.all.wr, h1: `${o.h1.w}/${o.h1.n}`, h2: `${o.h2.w}/${o.h2.n}`, playerWR: base, stable: o.h1.n >= 2 && o.h2.n >= 2 && stableDir(o, base) }); }
  const ac = {}; for (const x of xs) for (const h of x.oppHeroes) (ac[h] ||= []).push(x);
  for (const [h, ys] of Object.entries(ac)) if (ys.length >= 8) { const o = byHalf(ys, (z) => rec(z.map((y) => y.won))); const d = o.all.wr - base; if (Math.abs(d) >= 0.2) VSANY.push({ player, team, vsHero: h, n: o.all.n, wr: o.all.wr, h1: `${o.h1.w}/${o.h1.n}`, h2: `${o.h2.w}/${o.h2.n}`, playerWR: base, stable: o.h1.n >= 3 && o.h2.n >= 3 && stableDir(o, base) }); }
}
LANE.sort((a, b) => Math.abs(b.wr - b.playerWR) - Math.abs(a.wr - a.playerWR));
VSANY.sort((a, b) => Math.abs(b.wr - b.playerWR) - Math.abs(a.wr - a.playerWR));

// ---------- extra angles (league-wide)
const ANG = {};
// A1 pool breadth vs win rate across teams
{ const xs = TEAMS.filter((t) => t.draftGames >= 10).map((t) => [t.poolBreadth.perGame, t.baseWR]); const mx = xs.reduce((s, x) => s + x[0], 0) / xs.length, my = xs.reduce((s, x) => s + x[1], 0) / xs.length;
  const c = xs.reduce((s, x) => s + (x[0] - mx) * (x[1] - my), 0) / Math.sqrt(xs.reduce((s, x) => s + (x[0] - mx) ** 2, 0) * xs.reduce((s, x) => s + (x[1] - my) ** 2, 0)); ANG.poolBreadthPerGame_vs_WR_corr = { teams: xs.length, r: r3(c) }; }
// A2 team WR stability between halves (how much of a team's record carries over)
{ const xs = TEAMS.filter((t) => t.record.h1.n >= 5 && t.record.h2.n >= 5).map((t) => [t.record.h1.wr, t.record.h2.wr]); const mx = xs.reduce((s, x) => s + x[0], 0) / xs.length, my = xs.reduce((s, x) => s + x[1], 0) / xs.length;
  ANG.teamWR_half1_vs_half2_corr = { teams: xs.length, r: r3(xs.reduce((s, x) => s + (x[0] - mx) * (x[1] - my), 0) / Math.sqrt(xs.reduce((s, x) => s + (x[0] - mx) ** 2, 0) * xs.reduce((s, x) => s + (x[1] - my) ** 2, 0))) }; }
// A3 side effect per team: is blue-minus-red the same sign in both halves more often than chance?
{ const xs = TEAMS.filter((t) => t.blue.h1.n >= 4 && t.red.h1.n >= 4 && t.blue.h2.n >= 4 && t.red.h2.n >= 4); ANG.teamSideEdgeSameSignBothHalves = { teams: xs.length, same: xs.filter((t) => Math.sign(t.blueMinusRed.h1) === Math.sign(t.blueMinusRed.h2) && t.blueMinusRed.h1 !== 0).length }; }
// A4 comfort #1 hero banned: pooled across teams
{ const ban = [], nob = []; for (const t of TEAMS) { const b = t.bansAgainst[0]; if (!b) continue; for (let i = 0; i < b.banned.all.n; i++) ban.push(i < b.banned.all.w); for (let i = 0; i < b.notBanned.n; i++) nob.push(i < b.notBanned.w); } ANG.top1ComfortBanned_pooled = { banned: rec(ban), notBanned: rec(nob) }; }
// A5 new-hero (pocket) drafts pooled
{ let pw = 0, pn = 0, kw = 0, kn = 0; for (const t of TEAMS) { pw += t.withNewHero.w; pn += t.withNewHero.n; kw += t.withoutNewHero.w; kn += t.withoutNewHero.n; } ANG.draftWithHeroNewToTeam_pooled = { withNew: { n: pn, wr: r3(pw / pn) }, without: { n: kn, wr: r3(kw / kn) } }; }
// A6 meta share in wins vs losses pooled
{ const hr = rows.filter((r) => r.heroes); const ms = (a) => r3(a.reduce((s, r) => s + r.heroes.filter((h) => META.has(h)).length, 0) / (a.length * 5)); ANG.metaTop20Share = { wins: ms(hr.filter((r) => r.won)), losses: ms(hr.filter((r) => !r.won)), byHalf: { h1w: ms(hr.filter((r) => r.won && half(r.date) === "h1")), h1l: ms(hr.filter((r) => !r.won && half(r.date) === "h1")), h2w: ms(hr.filter((r) => r.won && half(r.date) === "h2")), h2l: ms(hr.filter((r) => !r.won && half(r.date) === "h2")) } }; }
// A7 rematch: loser of the previous meeting in the window wins the next game between the two?
{ const out = []; const last = {}; for (const r of rows.slice().sort((a, b) => a.date.localeCompare(b.date) || a.n - b.n)) { const k = r.team + "|" + r.opp; const prevMid = last[k]; if (prevMid && prevMid.mid !== r.mid && r.n === 1) out.push({ prevLost: !prevMid.seriesWon, won: r.won, date: r.date }); if (r.n === 1) { const s = rows.filter((x) => x.mid === r.mid && x.team === r.team); last[k] = { mid: r.mid, seriesWon: s.filter((x) => x.won).length > s.length / 2 }; } }
  ANG.rematchG1_previousSeriesLoser = byHalf(out.filter((x) => x.prevLost), (a) => rec(a.map((x) => x.won))); }
// A8 map effect on blue side (maps where recorded)
{ const m = {}; for (const r of blueRows) if (r.map) (m[r.map] ||= []).push(r.won); ANG.blueWRbyMap = Object.fromEntries(Object.entries(m).filter(([, a]) => a.length >= 20).map(([k, a]) => [k, rec(a)])); }
// A9 long-game specialists: teams whose WR in long games beats short games in both halves
ANG.longGameTeamsStable = TEAMS.filter((t) => t.longGames.h1.n >= 4 && t.shortGames.h1.n >= 4 && t.longGames.h2.n >= 4 && t.shortGames.h2.n >= 4).map((t) => ({ team: t.team, longMinusShort: { h1: r3(t.longGames.h1.wr - t.shortGames.h1.wr), h2: r3(t.longGames.h2.wr - t.shortGames.h2.wr) } }))
  .filter((t) => Math.sign(t.longMinusShort.h1) === Math.sign(t.longMinusShort.h2) && Math.abs(t.longMinusShort.h1) >= 0.15 && Math.abs(t.longMinusShort.h2) >= 0.15);
// A10 player hero facts that pass stability, count vs tested
ANG.playerHeroFactsTested = PHFACTS.length; ANG.playerHeroFactsStableVsOwnWR = PHFACTS.filter((f) => f.stableVsOwnWR).length;
// A11 MVP counts in window (match-level MVP names)
{ const c = {}; for (const m of matches) if (m.mvp) for (const p of String(m.mvp).split(",").map((x) => x.trim()).filter(Boolean)) c[p] = (c[p] || 0) + 1; ANG.mvpTop = Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 10); ANG.matchesWithMvp = matches.filter((m) => m.mvp).length; }
// A12 first pick == blue side assumption (no pick order in data)
ANG.firstPickNote = "pages carry no pick order; MLBB blue side picks first, so first-pick vs counter-pick is read as blue vs red. Not separately tested.";

const OUT = { meta: { script: "scripts/mlbb/rc-m2-why-teams-win.mjs", window: [START, dataEnd], leagues: [...LEAGUES], medianLenSec: MEDLEN, metaTop20: [...META], rule: RULE },
  load: loadInfo, coverage: cov, byRegion: BY_REGION, m8: M8PROF, intlVsHome: INTLREP, lineupCoverage: lineCov, rosterMappingValidation: VAL, baseline, angles: ANG,
  teams: TEAMS, top20: TEAMS.slice(0, 20).map((t) => t.team), players: PLAYERS, playerHeroFacts: PHFACTS, laneMatchups: LANE.slice(0, 60), vsAnyEnemyHero: VSANY.slice(0, 60) };
fs.writeFileSync(path.join(MD, "rc-m2-why-teams-win.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ loadInfo, coverage: cov, lineCov, VAL: { ...VAL, worst: undefined }, split: SPLIT, teams: TEAMS.length, phTested: PHFACTS.length, phStable: ANG.playerHeroFactsStableVsOwnWR }, null, 0));
