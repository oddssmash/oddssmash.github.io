// profiles: per-player and per-team MLBB profiles for every tier-1 pro team and player, for several windows.
// Read-only on data/mlbb, public-mlbb and the G: series folder. Writes data/mlbb/profiles/{players,teams,meta}.json only.
// Run: node scripts/mlbb/profiles.mjs
// Loader, name rules, cross-source dedupe and roster mapping are copied from scripts/mlbb/rc-m2-why-teams-win.mjs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const OUTDIR = path.join(MD, "profiles");
const rj = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const SERIES_DIR = process.env.PROFILES_SERIES_DIR || "G:/claude-work/oddssmash/pub/mlbb-series";
const M8_FILE = process.env.PROFILES_M8 || ["G:/claude-work/oddssmash/pub/m8.json", path.join(MD, "m8.json")].find((p) => fs.existsSync(p)) || "";
const WINDOWS = { "3m": { from: "2026-09-14", label: "default: from 2026-09-14" }, "4m": { from: "2026-08-14", label: "from 2026-08-14" },
  last10: { last: 10 }, last15: { last: 15 }, last20: { last: 20 }, last30: { last: 30 }, last50: { last: 50 }, all: { from: "0000", label: "REFERENCE ONLY: all history in the data, outside the owner's 3-4 month rule" } };
const DEFAULT_FROM = WINDOWS["3m"].from;

// tier 1 (owner list) plus the world events and older league names that only reach the 'all' window
const TIER1 = new Set(["MPL PH", "MPL ID", "MPL MY", "MPL SG", "MPL KH", "MPL MENA", "MPL LATAM", "MSL TH", "MSL MM", "MTC TR", "MCC", "BetBoom RoL",
  "MCT SEA 2026", "MCT EA 2026", "MCT AMER 2026", "MLBB China Masters", "M7", "MSC 2026", "MPL BR", "MPL MM"]);
const INTL = new Set(["M7", "MSC 2026", "MCT SEA 2026", "MCT AMER 2026", "MCT EA 2026"]);
const ROLES = ["EXP", "Jungle", "Mid", "Gold", "Roam"];
const r3 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 1000) / 1000);
const nk = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const rec = (a) => { const w = a.filter(Boolean).length; return { g: a.length, w, l: a.length - w, wr: a.length ? r3(w / a.length) : null }; };

// ---------- team names (same as rc-m2)
const TN = rj(path.join(MD, "team-names.json"));
const canonKey = (n) => { const l = String(n).toLowerCase().trim(); return (TN[l] || n).toLowerCase(); };
const dispCount = {};
const noteName = (n) => { const k = canonKey(n), full = TN[String(n).toLowerCase()] || n; (dispCount[k] ||= {})[full] = (dispCount[k][full] || 0) + 1; };
const disp = (k) => Object.entries(dispCount[k] || { [k]: 1 }).sort((a, b) => (/[A-Z]/.test(b[0]) - /[A-Z]/.test(a[0])) || b[1] - a[1])[0][0];

// ---------- load both sources (same as rc-m2)
const SEASON_PAGE = { "MPL KH": "MPL/Cambodia/Season 11", "MPL ID": "MPL/Indonesia/Season 18", "MPL MY": "MPL/Malaysia/Season 18", "MPL PH": "MPL/Philippines/Season 18", "MPL SG": "MPL/Singapore/Season 12", "MPL MENA": "MPL/MENA/Season 10", "MTC TR": "MTC Turkiye Championship/Season 8", "MCC": "MLBB Continental Championships/Season 8", "BetBoom RoL": "BetBoom Rise of Legends/Season 11", "MCT AMER 2026": "MCT/2026/Americas/Split 2", "MCT EA 2026": "MCT/2026/East Asia/Split 2", "MCT SEA 2026": "MCT/2026/Southeast Asia", "MLBB China Masters": "MLBB China Masters/Season 3", "MSL TH": "MLBB Super League/Thailand/Season 2", "MSL MM": "MSL/Myanmar/unknown" };
const ALLM = []; const drafted = (m) => (m.games || []).filter((g) => Array.isArray(g.h1) && g.h1.length === 5 && g.h1.every(Boolean)).length;
let pageFiles = 0, seriesFiles = 0;
for (const f of fs.readdirSync(path.join(MD, "pages"))) { if (!f.endsWith(".json")) continue; pageFiles++; for (const m of rj(path.join(MD, "pages", f)).matches || []) ALLM.push({ ...m, src: "pages" }); }
if (fs.existsSync(SERIES_DIR)) for (const f of fs.readdirSync(SERIES_DIR)) { if (!f.endsWith(".json")) continue; let s; try { s = rj(path.join(SERIES_DIR, f)); } catch { continue; } seriesFiles++;
  ALLM.push({ id: s.id, league: s.league, stage: s.stage, bo: s.bo, a: s.a, b: s.b, date: s.date, mvp: s.mvp, score: s.score, done: true, walkover: false, kind: INTL.has(s.league) ? "intl" : "league",
    page: `${SEASON_PAGE[s.league] || s.league}/${s.stage}`, src: "series", games: (s.games || []).map((g) => ({ n: g.n, w: g.w, side1: g.side1, len: g.len, map: g.map, h1: g.h1, h2: g.h2, b1: g.b1, b2: g.b2 })) }); }
{ const LPH = Object.keys(rj(path.join(MD, "heroes-lp.json")).heroes || {}), strip = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, ""), byStrip = new Map(LPH.map((h) => [strip(h), h])), memo = new Map();
  const SHORT = { matilda: "mathilda", paq: "paquito", yss: "yi sun-shin", yi: "yi sun-shin", yz: "yu zhong", yu: "yu zhong", dyr: "dyrroth", kag: "kagura", khu: "khufra", xb: "x.borg", zx: "zhuxin", bea: "beatrix", leo: "leomord", luo: "luo yi", wan: "wanwan", pove: "phoveus", tig: "tigreal", hel: "helcurt", jaw: "jawhead", bal: "balmond", sil: "silvanna", vale: "valentina", "wu zetian": "zetian", rafa: "rafaela" };
  const HN = (h) => { if (!h) return h; if (memo.has(h)) return memo.get(h); let x = SHORT[String(h).toLowerCase()] || h; const k = strip(x).replace(/and/g, ""); const r = byStrip.get(strip(x)) || [...byStrip].find(([s2]) => s2.replace(/and/g, "") === k)?.[1] || (k.length >= 4 ? [...byStrip].find(([s2]) => s2.startsWith(k))?.[1] : null) || x; memo.set(h, r); return r; };
  for (const m of ALLM) for (const g of m.games || []) for (const f of ["h1", "h2", "b1", "b2"]) if (Array.isArray(g[f])) g[f] = g[f].map(HN); }
// dedupe ONLY across sources (rc-m2 fix): two same-day series of one team pair inside one source are both kept
const DEDUP = new Map(); let dupes = 0; const dkey = (m) => m.date.slice(0, 10) + "|" + [canonKey(m.a), canonKey(m.b)].sort().join("|");
const score = (x) => drafted(x) * 100 + x.games.filter((g) => g.w).length; const ok = (m) => m.date && m.done && !m.walkover && (m.games || []).some((g) => g.w === 1 || g.w === 2);
for (const m of ALLM) if (m.src === "pages" && ok(m)) (DEDUP.get(dkey(m)) || DEDUP.set(dkey(m), []).get(dkey(m))).push(m);
for (const m of ALLM) { if (m.src !== "series" || !ok(m)) continue; const arr = DEDUP.get(dkey(m)) || DEDUP.set(dkey(m), []).get(dkey(m));
  const i = arr.findIndex((x) => x.src === "pages" && !x.claimed && (x.games.filter((g) => g.w).length === m.games.filter((g) => g.w).length || arr.filter((y) => y.src === "pages").length === 1));
  if (i < 0) { arr.push(m); continue; } dupes++; if (score(m) > score(arr[i])) arr[i] = { ...m, claimed: true }; else arr[i].claimed = true; }
const EVERY = [...DEDUP.values()].flat().sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
for (const m of EVERY) { noteName(m.a); noteName(m.b); }
const isWomen = (L) => /women|ladies|female|\bwsl\b|mwi/i.test(L);
const MATCHES = EVERY.filter((m) => TIER1.has(m.league) && !isWomen(m.league));
const excluded = {}; for (const m of EVERY) if (!MATCHES.includes(m)) excluded[m.league] = (excluded[m.league] || 0) + 1;
const dataEnd = MATCHES.at(-1).date.slice(0, 10);

// ---------- rosters (same as rc-m2, but keep the Liquipedia page as the player id)
const ROST = {}; for (const f of fs.readdirSync(path.join(MD, "rosters"))) { const r = rj(path.join(MD, "rosters", f)); ROST[r.page] = r.teams; }
const seasonOf = (page) => page.split("/").slice(0, -1).join("/");
// starting fives supplied by the owner (data/mlbb/rosters-supplied.json: Falcon Esports, Saigon Phantom), used for games from
// SUP_FROM on when the season roster does not list the team
const SUP_FROM = "2026-08-14", SUP = (() => { const p = path.join(MD, "rosters-supplied.json"); if (!fs.existsSync(p)) return {}; const o = {}; for (const [t, v] of Object.entries(rj(p).teams || {})) { const L = []; for (const x of v.starters || []) { const i = ROLES.indexOf(x.role); if (i >= 0) L[i] = { player: x.player, role: x.role, page: x.page || null, supplied: true }; } if (L.filter(Boolean).length === 5) o[canonKey(t)] = L; } return o; })();
const lineupOf = (teamKey, page, d) => {
  const sup = SUP[teamKey] && (!d || d >= SUP_FROM) ? { st: "ok", L: SUP[teamKey], supplied: true } : null;
  const R0 = ROST[seasonOf(page)]; if (!R0) return sup || { st: "no-roster-file" };
  const k = Object.keys(R0).find((x) => canonKey(x) === teamKey); if (!k) return sup || { st: "team-not-in-roster" };
  const out = []; for (const x of R0[k]) { if (x.sub || !x.role) continue; const i = ROLES.indexOf(x.role); if (i >= 0 && out[i] == null) out[i] = x; }
  return out.filter(Boolean).length === 5 ? { st: "ok", L: out } : sup || { st: "incomplete-roster" };
};
const pidOf = (x, teamDisp) => (x.page && !/page does not exist/i.test(x.page) ? x.page : `${x.player} (${teamDisp})`);

// ---------- team-game rows
const lenSec = (s) => { const m = /^(\d+):(\d+)$/.exec(String(s || "").trim()); return m ? +m[1] * 60 + +m[2] : null; };
const five = (h) => Array.isArray(h) && h.length === 5 && h.every(Boolean);
const rows = [];
for (const m of MATCHES) {
  const A = canonKey(m.a), B = canonKey(m.b); const played = m.games.filter((g) => g.w === 1 || g.w === 2);
  const wA = played.filter((g) => g.w === 1).length, wB = played.length - wA; let a = 0, b = 0;
  const bo = m.bo || null, intl = INTL.has(m.league);
  const mvpList = m.mvp ? String(m.mvp).split(",").map((x) => x.trim()).filter(Boolean) : []; const mvpAligned = mvpList.length === played.length;
  for (const [gi, g] of played.entries()) {
    for (const [t, o, won, hs, ohs, bOwn, bOpp, side, myS, opS, myW, opW] of [
      [A, B, g.w === 1, g.h1, g.h2, g.b1, g.b2, g.side1 || null, wA, wB, a, b],
      [B, A, g.w === 2, g.h2, g.h1, g.b2, g.b1, g.side1 ? (g.side1 === "blue" ? "red" : "blue") : null, wB, wA, b, a]]) {
      rows.push({ team: t, opp: o, won, league: m.league, stage: m.stage || null, date: m.date, d: m.date.slice(0, 10), mid: m.id, src: m.src, n: g.n, bo, intl, len: lenSec(g.len), side, page: m.page, mvpGame: mvpAligned ? mvpList[gi] : null, mvpUnaligned: mvpList.length && !mvpAligned ? mvpList : null,
        heroes: five(hs) ? hs.map((x) => String(x).toLowerCase()) : null, oppHeroes: five(ohs) ? ohs.map((x) => String(x).toLowerCase()) : null,
        bansOwn: (bOwn || []).filter(Boolean).map((x) => String(x).toLowerCase()), bansOpp: (bOpp || []).filter(Boolean).map((x) => String(x).toLowerCase()),
        seriesW: myS, seriesL: opS, before: [myW, opW] });
    }
    if (g.w === 1) a++; else b++;
  }
}
const ord = (x, y) => x.date.localeCompare(y.date) || String(x.mid).localeCompare(String(y.mid)) || x.n - y.n;
rows.sort(ord);

// ban semantics check (same test as rc-m2): whose list holds a team's own top-3 heroes?
const BANS = (() => { let own = 0, opp = 0; const pool = {};
  for (const r of rows) if (r.heroes && r.d >= DEFAULT_FROM) for (const h of r.heroes) ((pool[r.team] ||= {})[h] = (pool[r.team][h] || 0) + 1);
  for (const r of rows) { if (r.d < DEFAULT_FROM) continue; const top = Object.entries(pool[r.team] || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]); own += r.bansOwn.filter((h) => top.includes(h)).length; opp += r.bansOpp.filter((h) => top.includes(h)).length; }
  return { teamTop3InOwnList: own, teamTop3InOppList: opp, ownListIsBansMade: opp > own }; })();
for (const r of rows) { r.bansMade = BANS.ownListIsBansMade ? r.bansOwn : r.bansOpp; r.bansFaced = BANS.ownListIsBansMade ? r.bansOpp : r.bansOwn; }

// ---------- M8
const M8 = fs.existsSync(M8_FILE) ? rj(M8_FILE) : { main: [], wildcard: [], alsoListed: [] };
const M8FLAG = {}; for (const [slot, list] of [["main", M8.main], ["wildcard", M8.wildcard], ["alsoListed", M8.alsoListed || []]]) for (const e of list || []) if (e.team) M8FLAG[canonKey(e.team)] = { slot, via: e.via };

// ---------- windows
// last-N windows keep the 4-month cap: the last N games from 2026-08-14 on (fewer when a team or player has fewer)
const pick = (arr, w) => (w.last ? arr.filter((r) => r.d >= WINDOWS["4m"].from).slice(-w.last) : arr.filter((r) => r.d >= w.from));
const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, n);
const avg = (a) => (a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length) : null);
const med = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2); };
const seriesRec = (a) => { const byM = new Map(); for (const r of a) byM.set(r.mid, r); let w = 0, l = 0, d = 0; for (const r of byM.values()) { if (r.seriesW > r.seriesL) w++; else if (r.seriesW < r.seriesL) l++; else d++; } return { n: byM.size, w, l, d }; };
const both = (a) => ({ games: rec(a.map((r) => r.won)), series: seriesRec(a) });
const groupBy = (a, f) => { const o = {}; for (const r of a) { const k = f(r); if (k != null) (o[k] ||= []).push(r); } return o; };
const mapVals = (o, f) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]));
const isDecider = (r) => r.bo > 1 && r.bo % 2 === 1 && r.n === r.bo;
const formRow = (r) => ({ date: r.d, league: r.league, stage: r.stage, opp: disp(r.opp), g: r.n, bo: r.bo, won: r.won, side: r.side, len: r.len, heroes: r.heroes, oppHeroes: r.oppHeroes, bansMade: r.bansMade.length ? r.bansMade : undefined, bansFaced: r.bansFaced.length ? r.bansFaced : undefined });

function teamStats(key, a, w) {
  const P = { team: disp(key), m8: M8FLAG[key] || null, from: a[0]?.d || null, to: a.at(-1)?.d || null, leagues: [...new Set(a.map((r) => r.league))] };
  Object.assign(P, both(a));
  P.byLeague = mapVals(groupBy(a, (r) => r.league), both);
  P.byStage = mapVals(groupBy(a, (r) => `${r.league} | ${r.stage || "?"}`), both);
  P.byBo = mapVals(groupBy(a, (r) => (r.bo ? "Bo" + r.bo : "Bo?")), both);
  P.bySide = mapVals(groupBy(a, (r) => r.side || "unknown"), (x) => rec(x.map((r) => r.won)));
  const lw = a.filter((r) => r.won && r.len).map((r) => r.len), ll = a.filter((r) => !r.won && r.len).map((r) => r.len);
  P.lengthSec = { wins: { n: lw.length, avg: avg(lw), median: med(lw) }, losses: { n: ll.length, avg: avg(ll), median: med(ll) } };
  const hr = a.filter((r) => r.heroes); P.draftedGames = hr.length;
  const hc = {}; for (const r of hr) for (const h of r.heroes) (hc[h] ||= []).push(r.won);
  P.comfortHeroes = top(hc, 8).map(([h, xs]) => ({ hero: h, ...rec(xs) }));
  const bf = {}, bm = {}; for (const r of a) { for (const h of r.bansFaced) (bf[h] ||= []).push(r.won); for (const h of r.bansMade) (bm[h] ||= []).push(r.won); }
  P.gamesWithBans = a.filter((r) => r.bansFaced.length || r.bansMade.length).length;
  P.bansFaced = top(bf, 8).map(([h, xs]) => ({ hero: h, n: xs.length }));
  P.bansMade = top(bm, 8).map(([h, xs]) => ({ hero: h, n: xs.length }));
  const wb = a.filter((r) => r.bansFaced.length);
  P.whenComfortBanned = P.comfortHeroes.slice(0, 5).map((c) => ({ hero: c.hero, banned: rec(wb.filter((r) => r.bansFaced.includes(c.hero)).map((r) => r.won)), notBanned: rec(wb.filter((r) => !r.bansFaced.includes(c.hero)).map((r) => r.won)) }));
  P.vsOpponents = Object.fromEntries(Object.entries(groupBy(a, (r) => disp(r.opp))).sort((x, y) => y[1].length - x[1].length).map(([k, v]) => [k, both(v)]));
  P.game1 = rec(a.filter((r) => r.n === 1).map((r) => r.won));
  // MARKET RECORDS over the window (series from the last game of each series seen in it): series moneyline, map handicap
  // -1.5 (won by 2+ maps) and +1.5 (lost by at most one map), total maps over/under the usual line (2.5 / 4.5 / 5.5)
  { const byM = new Map(); for (const r of a) byM.set(r.mid, r); const ser = [...byM.values()].filter((r) => r.bo >= 3 && r.bo % 2 === 1 && r.seriesW !== r.seriesL), L = (bo) => (bo === 3 ? 2.5 : bo === 5 ? 4.5 : 5.5);
    const c = (xs, f) => { const y = xs.filter(f).length; return { w: y, l: xs.length - y, n: xs.length }; };
    P.markets = { seriesMoneyline: c([...byM.values()].filter((r) => r.seriesW !== r.seriesL), (r) => r.seriesW > r.seriesL), gameMoneyline: { w: a.filter((r) => r.won).length, l: a.filter((r) => !r.won).length, n: a.length },
      minus15: c(ser, (r) => r.seriesW - r.seriesL >= 2), plus15: c(ser, (r) => r.seriesL - r.seriesW <= 1), overMaps: c(ser, (r) => r.seriesW + r.seriesL > L(r.bo)), seriesBo3plus: ser.length }; }
  P.decider = rec(a.filter(isDecider).map((r) => r.won));
  const lg1 = a.filter((r) => r.n === 1 && !r.won && r.bo > 1 && r.bo % 2 === 1);
  P.afterLosingGame1 = { series: lg1.length, comebacks: lg1.filter((r) => r.seriesW > r.seriesL).length, rate: lg1.length ? r3(lg1.filter((r) => r.seriesW > r.seriesL).length / lg1.length) : null };
  const ia = a.filter((r) => r.intl); P.international = { ...both(ia), byEvent: mapVals(groupBy(ia, (r) => r.league), both) };
  const fr = w.last ? a : a.slice(-10);
  P.form = { games: fr.length, record: `${fr.filter((r) => r.won).length}-${fr.filter((r) => !r.won).length}`, list: fr.slice().reverse().map(formRow) };
  return P;
}

// ---------- players (roster starters by role order, as rc-m2; games/W-L from every mapped game, heroes from drafted games)
const lineCov = { teamGames: 0, ok: 0, "no-roster-file": 0, "team-not-in-roster": 0, "incomplete-roster": 0 };
const PR = {}; const PINFO = {};
for (const r of rows) {
  lineCov.teamGames++; const lu = lineupOf(r.team, r.page, r.d); lineCov[lu.st]++; if (lu.st !== "ok") continue;
  const td = disp(r.team);
  lu.L.forEach((x, i) => { const pid = pidOf(x, td); (PINFO[pid] ||= { names: new Set() }).names.add(x.player);
    (PR[pid] ||= []).push({ pid, player: x.player, role: ROLES[i], team: r.team, opp: r.opp, won: r.won, d: r.d, date: r.date, mid: r.mid, n: r.n, league: r.league, hero: r.heroes ? r.heroes[i] : null, mvpGame: r.mvpGame, mvpUnaligned: r.mvpUnaligned }); });
}
for (const a of Object.values(PR)) a.sort(ord);

// ---------- official / derived season stats (season-level, NOT window-specific)
const SS = []; // {key, league, src, data}
const addSS = (name, league, src, data) => SS.push({ key: nk(name), league, src, data });
for (const [file, L] of [["official-MPLPH.json", "MPL PH"], ["official-MPLID.json", "MPL ID"]]) { const p = path.join(MD, file); if (!fs.existsSync(p)) continue; const o = rj(p);
  for (const x of o.players || []) addSS(x.player, L, `${file} (${o.url}, season ${o.season}, per-game averages)`, { team: x.team, k: x.kills, d: x.deaths, a: x.assists, kda: x.kda, kp: x.kp, officialPool: (o.pools || {})[x.player] || undefined }); }
{ const p = path.join(MD, "s18-players.json"); if (fs.existsSync(p)) for (const x of Object.values(rj(p).players)) addSS(x.player, x.league, "s18-players.json (MLBBHub scoreboards, Season 18 totals: games/wins; per-game averages: k/d/a)", { team: x.team, games: x.games, wins: x.wins, k: x.kills, d: x.deaths, a: x.assists, kp: x.kp, gpm: x.gpm, dpm: x.dpm, goldShare: x.goldShare, dmgShare: x.dmgShare, heroes: x.heroes }); }
{ const p = path.join(MD, "shares-ph-s18.json"); if (fs.existsSync(p)) for (const x of Object.values(rj(p).players)) addSS(x.player, "MPL PH", "shares-ph-s18.json (ph-mpl.com per-match pages, Season 18, per-game averages and shares)", { team: x.team, games: x.games, k: x.kills, d: x.deaths, a: x.assists, kp: x.kp, dmgShare: x.dmgShare, goldShare: x.goldShare, takenShare: x.takenShare, towerShare: x.towerShare }); }
{ const p = path.join(MD, "mena-s10-players.json"); if (fs.existsSync(p)) for (const x of Object.values(rj(p).players)) addSS(x.player, "MPL MENA", "mena-s10-players.json (official MENA scoreboards, Season 10)", { team: x.team, games: x.games, wins: x.wins, k: x.kills, d: x.deaths, a: x.assists, kp: x.kp, gpm: x.gpm, goldShare: x.goldShare, heroes: x.heroes }); }
{ const p = path.join(MD, "kh-s11-leaders.json"); if (fs.existsSync(p)) for (const x of Object.values(rj(p).players)) addSS(x.player, "MPL KH", "kh-s11-leaders.json (MPL KH Season 11 regular-season top-10 leaderboards)", { ranks: x.ranks }); }
{ const p = path.join(ROOT, "public-mlbb", "data", "pstats", "index.json"); const LG = { ID: "MPL ID", PH: "MPL PH", MY: "MPL MY", MENA: "MPL MENA" };
  if (fs.existsSync(p)) for (const x of rj(p).players || []) addSS(x.p, LG[x.lg] || x.lg, "public-mlbb/data/pstats/index.json (derived season stats)", { team: x.t, lane: x.lane, games: x.g, wins: x.w, k: x.k, d: x.d, a: x.a, kda: x.kda, kp: x.kp, gpm: x.gpm, dpm: x.dpm, arch: x.arch }); }
const seasonStatsFor = (names, leagues) => { const ks = new Set([...names].map(nk)); const hit = SS.filter((s) => ks.has(s.key) && leagues.has(s.league));
  return hit.length ? { label: "SEASON TOTALS/AVERAGES from official or derived season files; not limited to this window; no per-game K/D/A exists", sources: hit.map((s) => ({ league: s.league, source: s.src, ...s.data })) } : null; };

function playerStats(pid, a, allLeagues) {
  const tc = groupBy(a, (r) => r.team), rc = groupBy(a, (r) => r.role);
  const mainTeam = Object.entries(tc).sort((x, y) => y[1].length - x[1].length)[0][0];
  const P = { player: a.at(-1).player, team: disp(mainTeam), teams: Object.keys(tc).length > 1 ? mapVals(tc, (x) => x.length) : undefined, role: Object.entries(rc).sort((x, y) => y[1].length - x[1].length)[0][0],
    roles: Object.keys(rc).length > 1 ? mapVals(rc, (x) => x.length) : undefined, from: a[0].d, to: a.at(-1).d, ...rec(a.map((r) => r.won)), leagues: [...new Set(a.map((r) => r.league))] };
  const hg = a.filter((r) => r.hero); P.gamesWithHero = hg.length;
  const hc = groupBy(hg, (r) => r.hero);
  P.heroPool = Object.entries(hc).sort((x, y) => y[1].length - x[1].length || x[0].localeCompare(y[0])).map(([h, xs]) => ({ hero: h, ...rec(xs.map((r) => r.won)) }));
  const q = P.heroPool.filter((h) => h.g >= 5);
  P.bestHeroes = q.slice().sort((x, y) => y.wr - x.wr || y.g - x.g).slice(0, Math.min(3, Math.ceil(q.length / 2)));
  P.worstHeroes = q.filter((h) => !P.bestHeroes.includes(h)).sort((x, y) => x.wr - y.wr || y.g - x.g).slice(0, 3);
  const names = new Set([...PINFO[pid].names].map(nk));
  const mg = a.filter((r) => r.mvpGame && names.has(nk(r.mvpGame))).length;
  const un = [...new Map(a.filter((r) => r.mvpUnaligned).map((r) => [r.mid, r.mvpUnaligned])).values()].reduce((s, L) => s + L.filter((x) => names.has(nk(x))).length, 0);
  P.mvp = { games: mg, unalignedMentions: un || undefined }; P.seriesPlayed = new Set(a.map((r) => r.mid)).size;
  P.seasonStats = seasonStatsFor(PINFO[pid].names, allLeagues);
  P.byOpponent = Object.fromEntries(Object.entries(groupBy(a, (r) => disp(r.opp))).sort((x, y) => y[1].length - x[1].length).map(([k, v]) => [k, rec(v.map((r) => r.won))]));
  return P;
}

// ---------- build
const teamRows = groupBy(rows, (r) => r.team);
const TEAMS = {}, PLAYERS = {};
for (const [wn, w] of Object.entries(WINDOWS)) {
  TEAMS[wn] = {}; PLAYERS[wn] = {};
  for (const [k, a] of Object.entries(teamRows)) { const s = pick(a, w); if (s.length) TEAMS[wn][k] = teamStats(k, s, w); }
  for (const [pid, a] of Object.entries(PR)) { const s = pick(a, w); if (s.length) PLAYERS[wn][pid] = playerStats(pid, s, new Set(a.map((r) => r.league))); }
}

// ---------- validation: direct count over the merged raw match list (not through rows/profiles)
const directTeam = (key, from) => { let g = 0, w = 0; for (const m of MATCHES) { if (m.date.slice(0, 10) < from) continue; const A = canonKey(m.a), B = canonKey(m.b); if (A !== key && B !== key) continue;
  for (const x of m.games) { if (x.w !== 1 && x.w !== 2) continue; g++; if ((x.w === 1) === (A === key)) w++; } } return { g, w, l: g - w }; };
const directPlayer = (pid, from) => { let g = 0, w = 0; for (const m of MATCHES) { if (m.date.slice(0, 10) < from) continue;
  for (const [t, side] of [[m.a, 1], [m.b, 2]]) { const lu = lineupOf(canonKey(t), m.page, m.date.slice(0, 10)); if (lu.st !== "ok" || !lu.L.some((x) => pidOf(x, disp(canonKey(t))) === pid)) continue;
    for (const x of m.games) { if (x.w !== 1 && x.w !== 2) continue; g++; if (x.w === side) w++; } } } return { g, w, l: g - w }; };
const VTEAMS = ["falcon esports", "team falcons ph", "selangor red giants"].filter((k) => teamRows[k]);
// one starter each from four M8 teams, plus the Guangzhou Gaming player with the fewest games (roster changed inside the window)
const VPLAY = [...Object.entries(PLAYERS["3m"]).sort((a, b) => b[1].g - a[1].g).filter(([, p]) => ["Team Falcons PH", "Selangor Red Giants", "Team Spirit", "The MongolZ"].includes(p.team))
  .reduce((acc, [id, p]) => (acc.some((x) => x.team === p.team) ? acc : [...acc, { id, team: p.team }]), []).map((x) => x.id),
  ...Object.entries(PLAYERS["3m"]).filter(([, p]) => p.team === "Guangzhou Gaming").sort((a, b) => a[1].g - b[1].g).slice(0, 1).map(([id]) => id)];
const validation = { method: "game count and W-L recounted by a separate loop over the merged, deduped raw match list (MATCHES), for the 3m and 4m windows", teams: [], players: [] };
for (const [wn, from] of [["3m", WINDOWS["3m"].from], ["4m", WINDOWS["4m"].from]]) {
  for (const k of VTEAMS) { const p = TEAMS[wn][k], d = directTeam(k, from); validation.teams.push({ window: wn, team: disp(k), profile: p ? [p.games.g, p.games.w, p.games.l] : [0, 0, 0], direct: [d.g, d.w, d.l], match: !!p && p.games.g === d.g && p.games.w === d.w }); }
  for (const id of VPLAY) { const p = PLAYERS[wn][id], d = directPlayer(id, from); validation.players.push({ window: wn, player: id, team: p?.team, profile: p ? [p.g, p.w, p.l] : [0, 0, 0], direct: [d.g, d.w, d.l], match: !!p && p.g === d.g && p.w === d.w }); }
}
validation.allMatch = [...validation.teams, ...validation.players].every((x) => x.match);

// ---------- coverage
const covWin = (wn) => { const w = WINDOWS[wn]; const rs = w.last ? [] : rows.filter((r) => r.d >= w.from); const g = rs.length / 2;
  return { matches: new Set(rs.map((r) => r.mid)).size, games: g, gamesWithBothDrafts: rs.filter((r) => r.heroes && r.oppHeroes).length / 2, gamesWithSide: rs.filter((r) => r.side).length / 2,
    gamesWithLength: rs.filter((r) => r.len).length / 2, gamesWithBans: rs.filter((r) => r.bansOwn.length || r.bansOpp.length).length / 2,
    teamGamesWithLineup: rs.filter((r) => lineupOf(r.team, r.page, r.d).st === "ok").length, teamGames: rs.length, teams: Object.keys(TEAMS[wn]).length, players: Object.keys(PLAYERS[wn]).length,
    playersWithSeasonStats: Object.values(PLAYERS[wn]).filter((p) => p.seasonStats).length, byLeague: mapVals(groupBy(rs, (r) => r.league), (x) => ({ games: x.length / 2, drafted: x.filter((r) => r.heroes && r.oppHeroes).length / 2, lineupTeamGames: x.filter((r) => lineupOf(r.team, r.page, r.d).st === "ok").length })) }; };
const m8cov = []; for (const [slot, list] of [["main", M8.main], ["wildcard", M8.wildcard], ["alsoListed", M8.alsoListed || []]]) for (const e of list || []) {
  if (!e.team) { m8cov.push({ slot, team: null, via: e.via, note: "slot not decided in m8.json" }); continue; }
  const k = canonKey(e.team), t3 = TEAMS["3m"][k], t4 = TEAMS["4m"][k], ta = TEAMS.all[k];
  const pl = Object.entries(PLAYERS["3m"]).filter(([, p]) => p.team === disp(k));
  m8cov.push({ slot, team: e.team, id: k, inProfiles: !!ta, games3m: t3?.games.g || 0, drafted3m: t3?.draftedGames || 0, games4m: t4?.games.g || 0, gamesAll: ta?.games.g || 0,
    players3m: pl.length, playersWithSeasonStats3m: pl.filter(([, p]) => p.seasonStats).length, playerIds3m: pl.map(([id]) => id),
    lineupMiss3m: t3 ? Object.entries(groupBy(rows.filter((r) => r.team === k && r.d >= DEFAULT_FROM), (r) => lineupOf(r.team, r.page, r.d).st)).map(([s, x]) => `${s}:${x.length}`).join(" ") : null });
}
const META = { script: "scripts/mlbb/profiles.mjs", built: new Date().toISOString(), dataEnd, windows: WINDOWS, tier1: [...TIER1], excludedLeagues: excluded,
  load: { pageFiles, seriesFiles, seriesDir: SERIES_DIR, duplicatesDroppedAcrossSources: dupes, tier1Matches: MATCHES.length, tier1Games: rows.length / 2 },
  banSemantics: { ...BANS, readAs: BANS.ownListIsBansMade ? "bX = bans made by team X (bansMade = own list, bansFaced = opponent's list)" : "bX = bans made against team X" },
  notes: ["player ids are Liquipedia page names from the season roster (or 'name (team)' when the page does not exist)", "players are mapped from season-roster starters by role order (EXP, Jungle, Mid, Gold, Roam), same rule as rc-m2 (validated 98.2% vs MLBBHub); substitutes are not seen", "player games/W-L count every game where the team's season roster resolved; heroPool uses only games with a full draft (gamesWithHero)", "mvp.games = games where the source's per-game MVP list (comma list in game order) names the player; when the list length does not match the games played, the mentions are counted in mvp.unalignedMentions instead", "seasonStats are season totals/averages from official or derived files, not window figures; per-game K/D/A per player does not exist", "lastN windows: a team's (or player's) last N games across all dates", "bestHeroes/worstHeroes need 5+ games and never overlap (best takes at most half of the qualifying heroes)", "decider = last possible game of an odd Bo3/Bo5/Bo7; afterLosingGame1 counts odd-length series only", "rates rounded to 3 decimals, lengths in whole seconds"],
  lineupCoverageAllDates: lineCov, coverage: { "3m": covWin("3m"), "4m": covWin("4m"), all: covWin("all") }, m8: m8cov, validation };

fs.mkdirSync(OUTDIR, { recursive: true });
fs.writeFileSync(path.join(OUTDIR, "teams.json"), JSON.stringify(TEAMS));
fs.writeFileSync(path.join(OUTDIR, "players.json"), JSON.stringify(PLAYERS));
fs.writeFileSync(path.join(OUTDIR, "meta.json"), JSON.stringify(META, null, 1));
const c3 = META.coverage["3m"];
console.log(JSON.stringify({ dataEnd, load: META.load, excluded, banSemantics: META.banSemantics.readAs, coverage3m: { ...c3, byLeague: undefined }, coverage4m: { ...META.coverage["4m"], byLeague: undefined }, coverageAll: { ...META.coverage.all, byLeague: undefined },
  m8: m8cov.map((x) => [x.team, x.slot, x.games3m, x.drafted3m, x.players3m, x.playersWithSeasonStats3m]), validationAllMatch: validation.allMatch, validation: [...validation.teams, ...validation.players].map((x) => `${x.window} ${x.player ? "player " + x.player + " (" + x.team + ")" : "team " + x.team} profile=${x.profile} direct=${x.direct} ${x.match ? "OK" : "MISMATCH"}`) }, null, 1));
