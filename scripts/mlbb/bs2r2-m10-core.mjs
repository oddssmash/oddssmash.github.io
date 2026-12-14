// GENERATED copy of bs2-m10-core.mjs with replay exported (round 2). Every write is a no-op. Do not edit.
// MLBB model: the NBA/FIBA workflow, adapted to drafts.
//  1. Walk every finished series in date order. Before each one, project it from what was known then (team
//     ratings + a region offset that international events connect), then grade it, then learn from the games.
//  2. Draft layer, learned game by game from earlier games only: pro meta strength per hero, hero pairs on the same
//     side (combos) and hero-vs-hero results (counters). Used for the Draft lab and the scenario cards, and tested
//     walk-forward on every game once both drafts are known.
//  3. Learning: rating speed, region spread, season carry-over and the draft weight are chosen by replaying all
//     history and keeping the settings with the best Brier score; the last projection before each match is also
//     frozen (pre-tip record).
//  4. Upcoming: series win chance, exact scores, map count, scenarios (comfort heroes, likely bans, signature hero
//     banned, side, early vs late games) and our own lines. No sportsbook data is used.
// Reads data/mlbb/pages, data/mlbb/rosters, data/mlbb/heroes-ranked.json. Writes public-mlbb/data/.
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT, readJSON } from "../lib/util.mjs"; const writeJSON = () => {}; // bs2-m10: writes off
import { EVENTS, ROLES } from "./events.mjs";

const MD = path.join(DATA, "mlbb"), OUT = process.env.MLBB_OUT ? path.resolve(process.env.MLBB_OUT) : path.join(ROOT, "public-mlbb", "data");
for (const d of ["", "matches", "teams", "players"]) fs.mkdirSync(path.join(OUT, d), { recursive: true });
const DAY = 86400000, now = Date.now(), r1 = (x) => Math.round(x * 10) / 10, r3 = (x) => Math.round(x * 1000) / 1000;
const safe = (t) => String(t).replace(/[^A-Za-z0-9]+/g, "_");
const lg = (p) => 1 / (1 + Math.exp(-p)), logit = (p) => Math.log(p / (1 - p));
const cap1 = (x) => String(x || "").replace(/\b\w/g, (c) => c.toUpperCase()).replace(/ And /g, " and ");
// one player under two names (confirmed by the user): old handle -> current name
const PALIAS = { domengkite: "Domeng", flaptzy: "Flap", kyletzy: "Kyle" }, palias = (n) => PALIAS[String(n || "").toLowerCase().replace(/[^a-z0-9]/g, "")] || null;

// ---------------------------------------------------------------- load
const all = [];
for (const f of fs.readdirSync(path.join(MD, "pages"))) for (const m of readJSON(path.join(MD, "pages", f)).matches) all.push(m);

// ===== BS2-M10 INJECT: newest finished series from our published series files (page format) =====
{ const safe0 = (t) => String(t).replace(/[^A-Za-z0-9]+/g, "_"), byId = new Map(all.map((m) => [safe0(m.id), m]));
  const maxD = all.filter((m) => m.done && m.games?.length).reduce((a, m) => (m.date > a ? m.date : a), "");
  const pages = fs.readdirSync(path.join(MD, "pages")).map((f) => readJSON(path.join(MD, "pages", f)).page);
  const LI = {}; for (const m of all) LI[m.league] ||= { region: m.region, kind: m.kind };
  const LREG = { "GG Fest 2026": ["GGF", "intl"], "GG Fest 2026 Women": ["WOMEN", "women"], "MCT SEA 2026": ["SEA", "intl"], "MCT EA 2026": ["EA", "intl"], "MCT AMER 2026": ["AMER", "intl"], "Mahar Cup S3": ["MM", "cup"], "SURGE EU S3": ["EU", "league"], "BetBoom RoL": ["CIS", "league"], "MPL KH": ["KH", "league"] };
  let added = 0, patched = 0;
  for (const f of fs.readdirSync("G:/claude-work/oddssmash/pub/mlbb-series")) { const s = readJSON(path.join("G:/claude-work/oddssmash/pub/mlbb-series", f)); if (!s || s.date <= maxD || !s.games?.length) continue;
    const games = s.games.map((g) => ({ n: g.n, w: g.w, side1: g.side1 || null, len: g.len || null, map: g.map || null, h1: (g.h1 || []).filter(Boolean), h2: (g.h2 || []).filter(Boolean), b1: (g.b1 || []).filter(Boolean), b2: (g.b2 || []).filter(Boolean) }));
    const ex = byId.get(s.id);
    if (ex) { if (ex.done && ex.games?.length) continue; Object.assign(ex, { done: true, score: s.score, games, walkover: false, date: s.date }); ex.bs2fresh = true; patched++; continue; }
    const pre = s.id.replace(/_\d+$/, ""); let page = pages.find((p) => safe0(p) === pre);
    if (!page) { let best = null, bl = -1; for (const p of pages) { const sp = safe0(p); let k = 0; while (k < sp.length && sp[k] === pre[k]) k++; if (k > bl) { bl = k; best = p; } } const season = best && bl >= 12 ? best.split("/").slice(0, -1).join("/") : pre; page = season + "/" + (s.stage || "Stage"); }
    const [region, kind] = LI[s.league] ? [LI[s.league].region, LI[s.league].kind] : LREG[s.league] || ["INTL", "intl"];
    all.push({ id: s.id.replace(/_(\d+)$/, "-$1"), page, league: s.league, stage: s.stage, region, kind, bo: s.bo, a: s.a, b: s.b, date: s.date, timed: true, mvp: s.mvp || null, done: true, score: s.score, walkover: false, games, bs2fresh: true, pubP: s.pSeries });
    added++; }
  console.log("bs2-m10 inject: added", added, "patched", patched, "after", maxD); }

// One name per team: Liquipedia's team templates are case-insensitive ("aurora gaming ph" = "Aurora Gaming PH"),
// and a few teams use a different tag at international events.
const ALIAS = { "srg.og": "Selangor Red Giants", srg: "Selangor Red Giants" };
// Short template names ("bac", "kog", "Onic PH") expanded by Liquipedia (scripts/mlbb/teamnames.mjs). A short name is
// merged only when its full name is already used in the same league, so a name reused by another team elsewhere
// (for example "Alter Ego" in China and Indonesia) is never merged by mistake.
{ const TN = readJSON(path.join(MD, "team-names.json"), {}), inLeague = {};
  for (const m of all) for (const n of [m.a, m.b]) (inLeague[m.league] ||= new Set()).add(String(n).toLowerCase());
  for (const m of all) for (const k of ["a", "b"]) { const raw = String(m[k]).toLowerCase(), full = TN[raw]; if (full && full.toLowerCase() !== raw && !ALIAS[raw] && (inLeague[m.league]?.has(full.toLowerCase()) || /(male team)$/.test(raw))) ALIAS[raw] = full; } }
const cnt = {}; for (const m of all) for (const n of [m.a, m.b]) { const k = n.toLowerCase(); (cnt[k] ||= {})[n] = (cnt[k][n] || 0) + 1; }
for (const v of Object.values(ALIAS)) { const k = v.toLowerCase(); (cnt[k] ||= {})[v] = (cnt[k][v] || 0) + 1; }
const disp = Object.fromEntries(Object.entries(cnt).map(([k, v]) => [k, Object.entries(v).sort((a, b) => (/[A-Z]/.test(b[0]) - /[A-Z]/.test(a[0])) || b[1] - a[1])[0][0]])); // most common spelling that has capitals
// a name only ever written in lowercase ("vigor apex") takes Liquipedia's own spelling ("Vigor Apex") when it is the same name
{ const TN2 = readJSON(path.join(MD, "team-names.json"), {}); for (const [k, v] of Object.entries(disp)) if (!/[A-Z]/.test(v)) disp[k] = TN2[k] && TN2[k].toLowerCase() === k ? TN2[k] : v.split(" ").map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(" "); }
const canon = (n) => { const x = ALIAS[String(n).toLowerCase()] || n; return disp[String(x).toLowerCase()] || x; };
for (const m of all) { m.a = canon(m.a); m.b = canon(m.b); }
// MVP lists from match pages ("SryImFelix,SAA, Sivz, Sivz,Haruki"): one name each, no repeats
for (const m of all) if (m.mvp) m.mvp = [...new Set(String(m.mvp).split(",").map((x) => x.trim()).filter(Boolean))].join(", ");
// one name per hero: match every spelling ("gatot", "popol and kupa") to Liquipedia's hero names
{ const LPH = Object.keys(readJSON(path.join(MD, "heroes-lp.json"), { heroes: {} }).heroes), strip = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, ""), byStrip = new Map(LPH.map((h) => [strip(h), h])), memo = new Map();
  // short forms used on some Liquipedia match pages
  const SHORT = { matilda: "mathilda", paq: "paquito", yss: "yi sun-shin", yi: "yi sun-shin", yz: "yu zhong", yu: "yu zhong", dyr: "dyrroth", kag: "kagura", khu: "khufra", xb: "x.borg", zx: "zhuxin", bea: "beatrix", leo: "leomord", luo: "luo yi", wan: "wanwan", pove: "phoveus", tig: "tigreal", hel: "helcurt", jaw: "jawhead", bal: "balmond", sil: "silvanna", vale: "valentina", "wu zetian": "zetian" };
  const HN = (h) => { if (!h) return h; if (memo.has(h)) return memo.get(h); if (SHORT[String(h).toLowerCase()]) h = SHORT[String(h).toLowerCase()]; const k = strip(h).replace(/and/g, ""); let r = byStrip.get(strip(h)) || [...byStrip].find(([s2]) => s2.replace(/and/g, "") === k)?.[1] || (k.length >= 4 ? [...byStrip].find(([s2]) => s2.startsWith(k))?.[1] : null) || h; memo.set(h, r); return r; };
  for (const m of all) for (const g of m.games) { g.h1 = g.h1.map(HN); g.h2 = g.h2.map(HN); g.b1 = g.b1.map(HN); g.b2 = g.b2.map(HN); if (g.map) g.map = g.map.trim(); } }
// BETBOOM FIX (rc-m3 review, Dec 2026): BetBoom Rise of Legends is an open cup that Turkish teams (FUT Esports, Bushido
// Wildcats) also play. It was read as a CIS league, so those teams were labelled CIS. It is now a cross-region cup: it
// never sets a team's home region, and a team first seen there takes the region of its first league game.
for (const m of all) if (m.league === "BetBoom RoL") m.kind = "cup";
const HOME0 = new Map(); for (const m of [...all].filter((x) => x.kind === "league" && x.date).sort((a, b) => a.date.localeCompare(b.date))) for (const t of [m.a, m.b]) if (!HOME0.has(t)) HOME0.set(t, m.region);
const order = Object.fromEntries(EVENTS.map((e, i) => [e.page, i]));
const done = all.filter((m) => m.done && m.games.length && !m.walkover).sort((a, b) => (a.date || "").localeCompare(b.date || "") || order[a.page] - order[b.page]);
const upcoming = all.filter((m) => !m.done && m.date && Date.parse(m.date) > now - 6 * 3600000).sort((a, b) => a.date.localeCompare(b.date));
// OLDER / NEWER: the past three months of series are split 60/40 by date (as in rc-m3: cut 2026-10-18 on Dec 14). Model
// settings, the calibration and the draft term are fitted on everything before CUT and checked on the newer 40% only.
const WIN0 = new Date(now - 91 * DAY).toISOString(), CUT = process.env.MLBB_CUT || (() => { const w = done.filter((m) => m.date >= WIN0); return w.length ? w[Math.floor(w.length * 0.6)].date : new Date(now).toISOString(); })();
console.log(`older/newer cut ${CUT} (window from ${WIN0.slice(0, 10)})`);
// rosters by season page: team -> [{player, role, sub}]
const ROST = {}; const RD = path.join(MD, "rosters"); if (fs.existsSync(RD)) for (const f of fs.readdirSync(RD)) { const r = readJSON(path.join(RD, f)); ROST[r.page] = r.teams; }
const seasonOf = (page) => page.split("/").slice(0, -1).join("/");
const rosterFor = (team, page) => { const R0 = ROST[seasonOf(page)] || {}; const k = Object.keys(R0).find((x) => x.toLowerCase() === team.toLowerCase() || ALIAS[x.toLowerCase()] === team); return (k ? R0[k] : []).filter((x) => !x.sub && x.role); };
// ranked (all players) hero rates from mlbb.io, matched by name with punctuation and spaces removed
const RKM = new Map(Object.values(readJSON(path.join(MD, "ranked-counters.json"), { heroes: {} }).heroes).filter((v) => v.wr != null).map((v) => [String(v.name).toLowerCase().replace(/[^a-z]/g, ""), { winRate: v.wr, banRate: v.ban, pickRate: null, tier: v.tier, winRateDelta: null }]));
const rankedOf = (id) => RKM.get(String(id).toLowerCase().replace(/[^a-z]/g, "")) || null;
console.log(`MLBB: ${done.length} finished series (${done.reduce((a, m) => a + m.games.length, 0)} games), ${upcoming.length} upcoming`);

// series math: chance to win a best-of-n from a single-game chance
function series(p, bo) {
  const need = Math.ceil(bo / 2), out = {}; let win = 0;
  const C = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; };
  for (let l = 0; l < need; l++) { const pr = C(need - 1 + l, l) * p ** need * (1 - p) ** l; out[`${need}-${l}`] = pr; win += pr; }
  for (let w = 0; w < need; w++) out[`${w}-${need}`] = C(need - 1 + w, w) * (1 - p) ** need * p ** w;
  return { win, scores: out };
}

// ---------------------------------------------------------------- draft tables (walk-forward)
// hero: pro picks/wins/bans with time decay; pair (same side) and vs (opposing) records. Shrunk toward 50%.
const HL = 120; // days for the draft tables to fade by half (patches change the meta)
function makeDraft() {
  const H = new Map(), PAIR = new Map(), VS = new Map(); let games = 0, lastDate = null;
  const decayAll = (date) => { if (!lastDate || !date) { lastDate = date || lastDate; return; } const f = 0.5 ** (Math.max(0, (Date.parse(date) - Date.parse(lastDate)) / DAY) / HL); if (f > 0.9999) return; for (const m of [H, PAIR, VS]) for (const v of m.values()) { v.n *= f; v.w *= f; if (v.b != null) v.b *= f; } games *= f; lastDate = date; };
  const h = (k) => { if (!H.has(k)) H.set(k, { n: 0, w: 0, b: 0 }); return H.get(k); };
  const rec = (M, k) => { if (!M.has(k)) M.set(k, { n: 0, w: 0 }); return M.get(k); };
  const pk = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  return {
    H, PAIR, VS, get games() { return games; },
    // draft edge for side 1 in logits, from hero strength, combos and counters (all shrunk)
    edge(h1, h2) {
      const st = (x) => { const v = H.get(x); return v ? logit((v.w + 4) / (v.n + 8)) : 0; };
      let e = h1.reduce((a, x) => a + st(x), 0) - h2.reduce((a, x) => a + st(x), 0), syn = 0, cnt = 0;
      const pr = (a, b) => { const v = PAIR.get(pk(a, b)); return v ? logit((v.w + 3) / (v.n + 6)) : 0; };
      for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) syn += pr(h1[i], h1[j]) - pr(h2[i], h2[j]);
      for (const a of h1) for (const b of h2) { const v = VS.get(`${a}>${b}`); cnt += v ? logit((v.w + 3) / (v.n + 6)) : 0; }
      return { hero: e, syn, cnt };
    },
    learn(g, date) {
      decayAll(date); games++;
      const w1 = g.w === 1 ? 1 : 0;
      g.h1.forEach((x) => { const v = h(x); v.n++; v.w += w1; }); g.h2.forEach((x) => { const v = h(x); v.n++; v.w += 1 - w1; });
      [...g.b1, ...g.b2].forEach((x) => h(x).b++);
      for (const [hs, w] of [[g.h1, w1], [g.h2, 1 - w1]]) for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) { const v = rec(PAIR, pk(hs[i], hs[j])); v.n++; v.w += w; }
      for (const a of g.h1) for (const b of g.h2) { const v = rec(VS, `${a}>${b}`); v.n++; v.w += w1; const u = rec(VS, `${b}>${a}`); u.n++; u.w += 1 - w1; }
    },
  };
}

// ---------------------------------------------------------------- replay (team ratings + draft check)
const MOM = [], GDD = [], ALLG = []; // GDD: [team-rating logit before the game, result, picks A, picks B, date, league] // [team-rating logit before the game, result, +1 if side A won the previous game in the series else -1]
// FORM (ideas test, Nov 2026): surprise over a team's last 10 games, FW logit per game of surprise. Fitted walk-forward it
// helped single games slightly (Brier 0.2135 -> 0.2130) but made series slightly worse (0.1938 -> 0.1942) with the same
// winner rate, so it is OFF (FW 0). Re-test with FW=0.05 when more seasons are in.
const FW = process.env.FW != null ? +process.env.FW : 0, formOf = (t) => FW * (t.f || []).slice(-10).reduce((s, v) => s + v, 0);
// CAREER WIN RATE WHEN RATINGS ARE UNCERTAIN (ideas test, Nov 2026): while a team has under 10 series or under 5 games
// this season, the lineup's career win rate (shrunk to 50% with a 20-game prior, from our own games) adds CW logit per point.
const CW = process.env.CW != null ? +process.env.CW : 1, ROLEI = { EXP: 0, Jungle: 1, Mid: 2, Gold: 3, Roam: 4 };
const lineupOf = (team, page) => { const out = []; for (const x of rosterFor(team, page)) if (ROLEI[x.role] != null && out[ROLEI[x.role]] == null) out[ROLEI[x.role]] = String(palias(x.player) || x.player).toLowerCase(); return out.length === 5 && !out.includes(undefined) ? out : null; };
const careerWR = (PLR, L) => L.reduce((s, n) => { const r = PLR.get(n) || { n: 0, w: 0 }; return s + (r.w + 10) / (r.n + 20) - 0.5; }, 0) / 5;
const cwEdge = (PLR, SGc, A, B, LA, LB, season) => { if (!CW || !LA || !LB) return 0; const unc = A.n < 10 || B.n < 10 || (SGc.get(A.name + "|" + season) || 0) < 5 || (SGc.get(B.name + "|" + season) || 0) < 5; return unc ? CW * (careerWR(PLR, LA) - careerWR(PLR, LB)) : 0; };
// TESTS (Nov 2026, off unless set): KW shrinks rating moves in lopsided matchups (k x (1 - KW x |p - 0.5| x 2));
// RC multiplies a rating again at a new season when 3+ of the 5 starters changed
const KW = process.env.KW != null ? +process.env.KW : 0, RC = process.env.RC != null ? +process.env.RC : 0.5; // RC 0.5 ADOPTED: series Brier 0.1935 -> 0.1924, log-loss 0.5700 -> 0.5675, winners 70.0% -> 70.4%; KW made every check worse, so it stays 0
function replay(P, record = false) {
  const PLR = new Map(), SGc = new Map();
  const T = new Map(), REG = {}, D = makeDraft(); // region offsets, created as regions appear
  const team = (n, region) => { if (!T.has(n)) T.set(n, { name: n, r: 0, n: 0, season: null, region, w: 0, l: 0, gw: 0, gl: 0, f: [] }); return T.get(n); };
  let sb = 0, sll = 0, sn = 0, sright = 0, gb = 0, gn = 0, gbD = 0, ib = 0, inn = 0; const log = [];
  // OLDER / NEWER split (see CUT): the settings are chosen on the older part only; the newer part checks them
  const O = { sb: 0, sn: 0, gbD: 0, gn: 0, ib: 0, inn: 0 }, N = { sb: 0, sn: 0, gbD: 0, gn: 0, ib: 0, inn: 0 };
  // SHADOW DRAFT TERM D (draft-formula-check.json): e_h = R_h / (N_h + 40), R_h and N_h decayed sums (half-life 365 days)
  // of (won - chance before the draft) and picks over earlier games. Built game by game from earlier games only.
  const EH = new Map(); let ehDate = null; const ehDecay = (date) => { if (!ehDate) { ehDate = date; return; } const f = 0.5 ** (Math.max(0, (Date.parse(date) - Date.parse(ehDate)) / DAY) / 365); if (f > 0.99999) return; for (const v of EH.values()) { v.R *= f; v.N *= f; v.V *= f; } ehDate = date; };
  const ehOf = (h) => { const v = EH.get(h); return v ? v.R / (v.N + 40) : 0; };
  for (const m of done) {
    // P.bbOld = the old reading (BetBoom RoL as a CIS league), kept only for the before/after check
    const kind = P.bbOld && m.league === "BetBoom RoL" ? "league" : m.kind, r0 = (n) => (kind === "cup" ? HOME0.get(n) || m.region : m.region);
    const A = team(m.a, r0(m.a)), B = team(m.b, r0(m.b)), season = m.page.split("/").slice(0, -1).join("/"), newer = m.date >= CUT, SP = newer ? N : O;
    for (const t of [A, B]) { if (kind === "league" && t.season && t.season !== season) { t.r *= P.carry; if (RC !== 1) { const L = lineupOf(t.name, m.page); if (L && t.lastL) { const same = L.filter((n) => t.lastL.includes(n)).length; if (same <= 2) t.r *= RC; } } } if (kind === "league") { t.season = season; t.region = m.region; } }
    if (RC !== 1) for (const t of [A, B]) { const L = lineupOf(t.name, m.page); if (L) t.lastL = L; }
    const reg = (t) => (REG[t.region] || 0) * P.regW;
    const LA = lineupOf(m.a, m.page), LB = lineupOf(m.b, m.page);
    const cross = A.region !== B.region, d = (A.r + reg(A) + formOf(A) - (B.r + reg(B) + formOf(B))) * (cross ? P.cx : 1) + cwEdge(PLR, SGc, A, B, LA, LB, season), pg = lg(d), s = series(pg, m.bo), won = m.score[0] > m.score[1] ? 1 : 0;
    const warm = A.n >= 4 && B.n >= 4;
    if (warm && m.kind === "intl" && A.region !== B.region) { ib += (s.win - won) ** 2; inn++; SP.ib += (s.win - won) ** 2; SP.inn++; }
    if (warm) { sb += (s.win - won) ** 2; sll += -Math.log(Math.max(1e-6, won ? s.win : 1 - s.win)); sn++; if ((s.win >= 0.5) === !!won) sright++; SP.sb += (s.win - won) ** 2; SP.sn++; }
    log.push({ m, A: A.name, B: B.name, pg, pS: s.win, warm, nA: A.n, nB: B.n, cross, regA: A.region, regB: B.region, xgA: A.xg || 0, xgB: B.xg || 0 });
    // games: grade single games (team-only and with the draft layer), then learn
    let prevW = 0;
    for (const g of m.games) {
      const y = g.w === 1 ? 1 : 0, raw = (A.r + reg(A) - (B.r + reg(B))) * (cross ? P.cx : 1), dd = (A.r + reg(A) + formOf(A) - (B.r + reg(B) + formOf(B))) * (cross ? P.cx : 1) + cwEdge(PLR, SGc, A, B, LA, LB, season), p0 = lg(dd), e = D.edge(g.h1, g.h2), p1 = lg(dd + P.wd * (e.hero * 0.2 + e.syn * 0.1 + e.cnt * 0.04));
      if (warm && D.games > 200) { gb += (p0 - y) ** 2; gbD += (p1 - y) ** 2; gn++; SP.gbD += (p1 - y) ** 2; SP.gn++; }
      const full = g.h1.length === 5 && g.h2.length === 5 && g.h1.every(Boolean) && g.h2.every(Boolean);
      let Dv = null; if (record && full) { ehDecay(m.date); Dv = g.h1.reduce((a, h) => a + ehOf(h), 0) - g.h2.reduce((a, h) => a + ehOf(h), 0); }
      if (record && warm && prevW) MOM.push([dd, y, prevW]); prevW = y ? 1 : -1;
      if (record && warm) GDD.push([dd, y, g.h1, g.h2, m.date, m.league, m.score, g.n, m.bo]);
      if (record) ALLG.push({ base: dd + P.wd * (e.hero * 0.2 + e.syn * 0.1 + e.cnt * 0.04), y, g, m, warm: warm && D.games > 200, nA: A.n, nB: B.n, pre: dd, D: Dv, cross, dr: [P.wd * e.hero * 0.2, P.wd * e.syn * 0.1, P.wd * e.cnt * 0.04] }); // every game with the full pre-game logit, for the ideas test
      if (record && full) { const p = lg(dd), res = y - p; for (const [hs, sg] of [[g.h1, 1], [g.h2, -1]]) for (const h of hs) { const v = EH.get(h) || EH.set(h, { R: 0, N: 0, V: 0, n: 0 }).get(h); v.R += sg * res; v.N += 1; v.V += p * (1 - p); v.n++; } }
      if (cross) { A.xg = (A.xg || 0) + 1; B.xg = (B.xg || 0) + 1; }
      const k = P.k * (A.n < 6 || B.n < 6 ? 1.5 : 1) * (KW ? 1 - KW * Math.abs(p0 - 0.5) * 2 : 1), err = y - p0;
      A.r += k * err; B.r -= k * err; if (m.kind === "intl" && A.region !== B.region && A.region !== "INTL" && B.region !== "INTL") { REG[A.region] = (REG[A.region] || 0) + P.kr * err; REG[B.region] = (REG[B.region] || 0) - P.kr * err; }
      { const sp = y - lg(raw); A.f.push(sp); B.f.push(-sp); }
      for (const [L, won] of [[LA, y], [LB, 1 - y]]) if (L) for (const n of L) { const r = PLR.get(n) || PLR.set(n, { n: 0, w: 0 }).get(n); r.n++; r.w += won; }
      for (const t of [A, B]) SGc.set(t.name + "|" + season, (SGc.get(t.name + "|" + season) || 0) + 1); // surprise against the ratings alone (form excluded)
      if (y) { A.gw++; B.gl++; } else { B.gw++; A.gl++; }
      D.learn(g, m.date);
    }
    A.n++; B.n++; if (won) { A.w++; B.l++; } else { B.w++; A.l++; }
    if (record) for (const t of [A, B]) (t.hist ||= []).push([m.date, t.r + (REG[t.region] || 0) * P.regW]); // rating after each series, for the learning page
  }
  const gl = log.filter((x) => x.warm), late = gl.slice(Math.floor(gl.length * 0.7)), lateBrier = late.reduce((a, x) => a + (x.pS - (x.m.score[0] > x.m.score[1] ? 1 : 0)) ** 2, 0) / Math.max(1, late.length);
  const fin = (x) => ({ series: x.sn ? x.sb / x.sn : null, nSeries: x.sn, gamesDraft: x.gn ? x.gbD / x.gn : null, nGames: x.gn, intlCross: x.inn ? x.ib / x.inn : null, nIntl: x.inn });
  return { older: fin(O), newer: fin(N), EH, ehDate, lateBrier, lateN: late.length, T, REG, D, PLR, SGc, ibrier: inn ? ib / inn : 0, inn, brier: sb / sn, ll: sll / sn, acc: sright / sn, n: sn, gBrier: gb / gn, gBrierDraft: gbD / gn, gn, log };
}
// F18 ADOPTED (rc-m3, Dec 2026): region offsets learned from international events only, kr 0.15, cross-region pull cx 0.5
// (was kr 0.04, cx 0.1). In rc-m3 it lowered the newer-period series Brier by 0.0116 (bootstrap: better in 100% of draws).
const grid = []; for (const k of [0.1, 0.16, 0.24, 0.32]) for (const carry of [0.5, 0.7, 0.85, 0.9, 0.95, 1]) for (const kr of [0.15]) for (const cx of (process.env.CX ? [+process.env.CX] : [0.5])) for (const regW of [1]) for (const wd of [0, 0.5, 1, 1.5]) grid.push({ k, carry, kr, regW, wd, cx });
// FORMULA SWEEP (MLBB_SWEEP=1, a test run that changes nothing): each variant replays every series walk-forward; it is CHOSEN on
// the older 70% of graded series and JUDGED only on the newest 30% (lateBrier), against the current frozen settings.
if (process.env.MLBB_SWEEP) {
  const cur = readJSON(path.join(MD, "frozen-params.json"), null)?.P, rows = [];
  const run = (P) => { const r = replay(P), gl = r.log.filter((x) => x.warm), cut = Math.floor(gl.length * 0.7), y = (x) => (x.m.score[0] > x.m.score[1] ? 1 : 0), dec = gl.filter((x) => x.m.score[0] !== x.m.score[1]);
    const early = gl.slice(0, cut), late = gl.slice(cut), b = (xs) => xs.reduce((a, x) => a + (x.pS - y(x)) ** 2, 0) / Math.max(1, xs.length), hit = (xs) => { const d = xs.filter((x) => x.m.score[0] !== x.m.score[1]); return d.filter((x) => (x.pS >= 0.5) === (y(x) === 1)).length / Math.max(1, d.length); };
    const o = { P, early: b(early) + 0.5 * r.gBrierDraft, late: b(late), lateHit: hit(late), n: late.length, g: r.gBrierDraft }; rows.push(o); return o; };
  const base = run(cur); console.log("CURRENT", JSON.stringify(cur), "held-out series Brier", base.late.toFixed(4), "winners", (base.lateHit * 100).toFixed(1) + "%", "n", base.n, "games w/ draft", base.g.toFixed(4));
  for (const k of [0.06, 0.1, 0.13, 0.16, 0.2, 0.24, 0.32]) for (const carry of [0.5, 0.7, 0.85, 0.9, 0.95, 1]) for (const kr of [0.04, 0.08]) for (const cx of [0.1, 0.2, 0.3, 0.5]) for (const wd of [0, 0.5, 1, 1.5, 2]) run({ k, carry, kr, regW: 1, wd, cx });
  const pick = rows.slice(1).sort((a, b) => a.early - b.early)[0], top = [...rows].sort((a, b) => a.late - b.late).slice(0, 8);
  console.log("CHOSEN on older series", JSON.stringify(pick.P), "held-out series Brier", pick.late.toFixed(4), "winners", (pick.lateHit * 100).toFixed(1) + "%", "games w/ draft", pick.g.toFixed(4));
  console.log("best 8 on held-out (reference only):"); for (const t of top) console.log("  ", JSON.stringify(t.P), t.late.toFixed(4), (t.lateHit * 100).toFixed(1) + "%");
  console.log("variants tried", rows.length); process.exit(0);
}
// SETTINGS FREEZE: the grid search runs once a week (or with RETUNE=1). In between, the saved settings are reused, so a
// published chance only moves when a game is played, and games after the freeze are graded on settings that never saw them.
const FROZEN_FILE = path.join(MD, "frozen-params.json"), FZ = readJSON(FROZEN_FILE, null);
const fzOk = !!FZ && !process.env.RETUNE && now - Date.parse(FZ.date) < 7 * DAY && grid.some((g) => JSON.stringify(g) === JSON.stringify(FZ.P));
let best = null;
// chosen on the OLDER series only (before CUT): series Brier + half the game Brier (with drafts) + half the cross-region Brier
const olderScore = (r) => r.older.series + 0.5 * (r.older.gamesDraft ?? 0) + 0.5 * (r.older.intlCross ?? 0);
if (fzOk) best = { P: FZ.P }; else { for (const P of grid) { const r = replay(P); const score = olderScore(r); if (!best || score < best.score) best = { P, r, score }; } writeJSON(FROZEN_FILE, { date: new Date(now).toISOString(), chosenOn: `series before ${CUT}`, P: best.P, previous: FZ || null }); }
const FROZEN_AT = fzOk ? FZ.date : new Date(now).toISOString();
console.log(fzOk ? `settings frozen since ${FZ.date} (reused)` : "settings re-tuned and frozen for 7 days");
const P = best.P, R = replay(P, true);
// BEFORE / AFTER CHECK on the newer series (never used to choose): the old setup (BetBoom read as a CIS league, cx 0.1,
// kr 0.04, the settings frozen on Nov 21) against the new one. Also each change alone.
const MODELCHECK = (() => { const BEFORE = { k: 0.16, carry: 1, kr: 0.04, regW: 1, wd: 0.5, cx: 0.1 }, pick = (r) => ({ older: r3(r.older.series), newer: r3(r.newer.series), newerGamesDraft: r3(r.newer.gamesDraft), newerCross: r.newer.intlCross == null ? null : r3(r.newer.intlCross), nNewer: r.newer.nSeries, nNewerCross: r.newer.nIntl });
  const b = replay({ ...BEFORE, bbOld: true }), bbOnly = replay(BEFORE), f18Only = replay({ ...BEFORE, kr: 0.15, cx: 0.5, bbOld: true }), a = R;
  const out = { cut: CUT, chosenOnOlder: P, before: { P: BEFORE, ...pick(b) }, betboomFixOnly: pick(bbOnly), f18Only: pick(f18Only), after: pick(a), newerGain: Math.round((b.newer.series - a.newer.series) * 10000) / 10000 };
  console.log("model check (newer series Brier)", JSON.stringify(out)); return out; })();
// BAND WIDENING (rc-m3: published favourites at 55-60% won 75.9% of 29 series). A favourite's series chance near 55-60% is
// pushed outward by d: the full d on 55-60%, fading to 0 at 50% and at 70% (so the order of chances never changes).
// d is fitted on the older series only (0 to 0.08) and checked on the newer ones.
function widen(p, d) { if (d == null) d = BANDW.d; const f = Math.max(p, 1 - p), w = f < 0.55 ? (f - 0.5) / 0.05 : f <= 0.6 ? 1 : f < 0.7 ? (0.7 - f) / 0.1 : 0, f2 = f + d * Math.max(0, w); return p >= 0.5 ? f2 : 1 - f2; }
const BANDW = (() => { const G = R.log.filter((x) => x.warm && x.m.score[0] !== x.m.score[1]), y = (x) => (x.m.score[0] > x.m.score[1] ? 1 : 0);
  const old = G.filter((x) => x.m.date < CUT), nw = G.filter((x) => x.m.date >= CUT);
  const br = (rows, d) => rows.reduce((a, x) => a + (widen(x.pS, d) - y(x)) ** 2, 0) / Math.max(1, rows.length);
  let d = 0, bv = br(old, 0); for (let t = 0.005; t <= 0.0801; t += 0.005) { const v = br(old, t); if (v < bv - 1e-7) { bv = v; d = Math.round(t * 1000) / 1000; } }
  const band = (rows) => { const b = rows.filter((x) => { const f = Math.max(x.pS, 1 - x.pS); return f >= 0.55 && f < 0.6; }); return { n: b.length, favWon: b.length ? r3(b.filter((x) => (x.pS >= 0.5) === (y(x) === 1)).length / b.length) : null, said: b.length ? r3(b.reduce((a, x) => a + Math.max(x.pS, 1 - x.pS), 0) / b.length) : null }; };
  const out = { d, fittedOn: `series before ${CUT}`, older: { base: r3(br(old, 0)), widened: r3(br(old, d)), band55to60: band(old) }, newer: { base: Math.round(br(nw, 0) * 10000) / 10000, widened: Math.round(br(nw, d) * 10000) / 10000, band55to60: band(nw) } };
  console.log("55-60% band widening", JSON.stringify(out)); return out; })();
// DRAFT TERM SHADOW TEST: p = sigmoid(a x s + b x D), s = the production chance before the draft (logit), D from e_h above.
// a and b are fitted on the older games only (draft-formula-check.json found a 1.076, b 2.289), then judged on the newer
// games against the published game chance pA (ratings + the draft layer). D replaces pA only if it is better there.
const DSHADOW = (() => { const rows = ALLG.filter((x) => x.warm && x.D != null), old = rows.filter((x) => x.m.date < CUT), nw = rows.filter((x) => x.m.date >= CUT);
  let a = 1, b = 2; for (let it = 0; it < 50; it++) { let g1 = 0, g2 = 0, h11 = 0, h12 = 0, h22 = 0; for (const x of old) { const p = lg(a * x.pre + b * x.D), r = x.y - p, w = p * (1 - p); g1 += r * x.pre; g2 += r * x.D; h11 += w * x.pre * x.pre; h12 += w * x.pre * x.D; h22 += w * x.D * x.D; } const det = h11 * h22 - h12 * h12; if (!det) break; const da = (h22 * g1 - h12 * g2) / det, db = (h11 * g2 - h12 * g1) / det; a += da; b += db; if (Math.abs(da) + Math.abs(db) < 1e-7) break; }
  const br = (xs, f) => xs.reduce((t, x) => t + (f(x) - x.y) ** 2, 0) / Math.max(1, xs.length), pD = (x) => lg(a * x.pre + b * x.D), pA = (x) => lg(x.base), pre = (x) => lg(x.pre);
  const hit = (xs, f) => xs.filter((x) => (f(x) >= 0.5) === (x.y === 1)).length / Math.max(1, xs.length);
  const t = { n: nw.length, brierPA: Math.round(br(nw, pA) * 100000) / 100000, brierD: Math.round(br(nw, pD) * 100000) / 100000, brierPre: Math.round(br(nw, pre) * 100000) / 100000, hitPA: r3(hit(nw, pA)), hitD: r3(hit(nw, pD)), nOlder: old.length, olderBrierPA: Math.round(br(old, pA) * 100000) / 100000, olderBrierD: Math.round(br(old, pD) * 100000) / 100000 };
  const out = { a: r3(a), b: r3(b), k: 40, halfLifeDays: 365, fittedOn: `games before ${CUT}`, test: t, adopted: t.brierD < t.brierPA };
  console.log("draft term D shadow test", JSON.stringify(out)); return out; })();
// published game chance with the draft known: D when it passed the shadow test, else the draft layer as before
const pAfter = (x) => (DSHADOW.adopted && x.D != null ? lg(DSHADOW.a * x.pre + DSHADOW.b * x.D) : lg(x.base));
// MOMENTUM: does the winner of the previous game in a series win the next one more often than the ratings (already
// updated after that game) expect? Fitted as one logit shift by maximum likelihood over every later game in a series.
const GH = [[-2.0201828705, 0.0199532421], [-0.9585724646, 0.3936193232], [0, 0.9453087205], [0.9585724646, 0.3936193232], [2.0201828705, 0.0199532421]].map(([x, w]) => [x * Math.SQRT2, w / Math.sqrt(Math.PI)]);
function seriesShaped(pg, bo, sig) { const base = series(pg, bo); if (!sig) return base; const mix = seriesMix(pg, bo, sig), need = Math.ceil(bo / 2), fa = base.win / mix.win, fb = (1 - base.win) / (1 - mix.win), scores = {}; for (const [k, v] of Object.entries(mix.scores)) scores[k] = v * (+k.split("-")[0] === need ? fa : fb); return { win: base.win, scores }; }
function seriesMix(pg, bo, sig) { if (!sig) return series(pg, bo); const L = logit(Math.min(0.999, Math.max(0.001, pg))), out = {}; let win = 0; for (const [z, w] of GH) { const r = series(lg(L + sig * z), bo); win += w * r.win; for (const [k, v] of Object.entries(r.scores)) out[k] = (out[k] || 0) + w * v; } return { win, scores: out }; }
const BO7T = 0.75;
const SWEEP_SIG = { 3: 0.8, 5: 0.5 };

const GAMEX = new Map(ALLG.map((x) => [x.g, x]));
export { replay, R, P, done, CUT, WIN0, widen, BANDW, DSHADOW, pAfter, ALLG, GAMEX, seriesShaped, SWEEP_SIG, BO7T, series, lg, logit, lineupOf, seasonOf, rosterFor, FZ };
