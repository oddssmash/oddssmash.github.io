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
import { DATA, ROOT, readJSON, writeJSON } from "../lib/util.mjs";
import { EVENTS, ROLES } from "./events.mjs";
import { KF, homesOf, rate } from "./rating.mjs";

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
Object.assign(disp, { "pro esports": "PRO Esports", "navi junior": "NAVI Junior" }); // the teams' own spelling, so their page links never change
const canon = (n) => { const x = ALIAS[String(n).toLowerCase()] || n; return disp[String(x).toLowerCase()] || x; };
// DATA FIXES (decide-mlbb.json dataFixes, from the bs2-m05 roster audit, Dec 2026), applied exactly as the decider did:
// (1) splits: teams that only share a short name are never merged (Alter Ego CN is not Alter Ego ID; Bigetron Sons and
// Influence Chemin are not Bigetron Zeta / Influence Rage).
for (const k of ["alter ego cn", "bigetron sons", "influence chemin"]) delete ALIAS[k];
for (const m of all) { m.a = canon(m.a); m.b = canon(m.b); }
// (2) continuity merges: the same players moved as a unit, so the old team's games are read as the new team's, and the
// new team's own series from before the old team's last series stay apart as "<name> (early)" (knowable at the time).
const FIXLOG = { merged: [], skipped: [] };
{ const M05 = { "verso time": "team yandex", "virtus.pro": "aurevia team", "eternal fire": "bushido wildcats", "wonderer panda": "leon esports th", "level up": "nice try", "team max": "team flash kh" };
  const lc = (x) => String(x).toLowerCase(), dispOf = (n) => { for (const m of all) for (const x of [m.a, m.b]) if (lc(x) === n) return x; return null; };
  for (const [o, nw] of Object.entries(M05)) { const Do = dispOf(o), Dn = dispOf(nw); if (!Do || !Dn) { FIXLOG.skipped.push(o + " -> " + nw + ": not both in data"); continue; }
    const last = all.filter((m) => m.date && (lc(m.a) === o || lc(m.b) === o)).map((m) => m.date).sort().at(-1); let early = 0, moved = 0;
    for (const m of all) for (const k of ["a", "b"]) { if (lc(m[k]) === o) { m[k] = Dn; moved++; } else if (lc(m[k]) === nw && m.date && m.date <= last) { m[k] = Dn + " (early)"; early++; } }
    FIXLOG.merged.push({ from: Do, to: Dn, oldLast: last, oldSeriesMoved: moved, newSeriesBeforeHandOverKeptApart: early }); } }
console.log("data fixes", JSON.stringify(FIXLOG));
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
// (3) Bushido Wildcats' home region is TR (4 of 5 starters ex-Eternal Fire, MTC TR), not the CIS cup it plays in
{ const bw = [...HOME0.keys()].find((t) => t.toLowerCase() === "bushido wildcats"); if (bw) HOME0.set(bw, "TR"); FIXLOG.bushidoHome = bw ? "TR" : "not found"; }
const order = Object.fromEntries(EVENTS.map((e, i) => [e.page, i]));
const done = all.filter((m) => m.done && m.games.length && !m.walkover).sort((a, b) => (a.date || "").localeCompare(b.date || "") || order[a.page] - order[b.page]);
const upcoming = all.filter((m) => !m.done && m.date && Date.parse(m.date) > now - 6 * 3600000).sort((a, b) => a.date.localeCompare(b.date));
// OLDER / NEWER: the past three months of series are split 60/40 by date (as in rc-m3: cut 2026-10-18 on Dec 14). Model
// settings, the calibration and the draft term are fitted on everything before CUT and checked on the newer 40% only.
const WIN0 = new Date(now - 91 * DAY).toISOString(), CUT = process.env.MLBB_CUT || "2026-10-16T05:00:00.000Z" || (() => { const w = done.filter((m) => m.date >= WIN0); return w.length ? w[Math.floor(w.length * 0.6)].date : new Date(now).toISOString(); })();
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
// FINAL CONFIG (decide-mlbb.json finalConfig, the "Doctor Strange" decider, Dec 14 2026; chosen on older series, confirmed
// on newer). Copied from scripts/mlbb/decide-mlbb.mjs, not re-derived:
// (The Elo, cross-region and band calibrator lines describe the model before Dec 30 2026, kept only for the before/after check;
//  the live team rating is rating.mjs, and the band calibrator is off.)
//  - cross-region: cx 0.1 pull, region step kr 0.15, plus 0.3 logit for a PH/ID/MY team in a cross-region match
//  - team rating: Elo alone (k 0.1, carry 0.9, draft weight wd 0.5 kept for the reference layer)
//  - hero term D: per hero, sum of (won - chance before the draft) over all earlier pro games (no time fade), games on
//    an earlier hero version weighted x0.25, shrunk with k 40; published game chance after the draft = sigmoid(a s + b D)
//    on every game with both drafts (replaced Dec 18 2026, see SKILL FIRST below)
//  - game 1: +0.15 logit to the blue side when the side is known
//  - series: winner chance from the plain best-of math, then the band calibrator (5-point bands, k 40, fitted on older
//    series); exact scores, maps and map handicap from the V9 series-score model; no best-of-7 shrink
//  - picks: 65% on the widened chance (total maps 65%), handicap reference only, no extra cross-region threshold,
//    caps SW/G1 90%, TOT/HC 85%, 6+ series per team
const FINAL = { cx: 0.1, kr: 0.15, bonus: 0.3, bonusRegions: ["PH", "ID", "MY"], k: 0.1, carry: 0.9, wd: 0.5, D: { a: 1.0532, tf: 0.1391, tt: -1.6342, b: 1.2303, vs: 0.2805, cb: 0.3421, cap: 0.75, k: 40, prePatch: 0.25 }, g1Blue: 0.15, pickT: 0.65, totT: 0.65, caps: { SW: 0.9, G1: 0.9, TOT: 0.85, HC: 0.85 }, minSeries: 6 };
// SKILL FIRST (Dec 18 2026, owner's rule: always combine team/player skill with the draft, and skill must weigh more).
// Published game chance after the draft = sigmoid(S + d):
//   S (skill) = a x s + tf x (team form, side 1 minus side 2) + tt x (team tempo, side 1 minus side 2); s = the rating
//     logit before the draft. Both are read once, at the start of the series.
//   d (draft) = b x D + vs x (the 25 hero-against-hero edges) + cb x (the hero-pair edges), held to at most cap x |S|, so
//     the draft is never more than cap / (1 + cap) = 43% of a call
// Team form = sum of (won - chance before the draft), half-life 30 days, shrunk with k 4. Tempo = does the team beat its
// chance in long games (+) or short ones (-), half-life 180 days, k 15; the weight is negative: teams that win short games
// did better. Counters: half-life 240 days, k 30. Combos: no fade, k 30.
// Parts chosen in a search of 6,000 formulas (walk-forward, 1,000 resampled seasons, fake-result controls). All weights were
// fitted together on games before 2026-10-16 (3,207) and are fixed. This mix was also compared with others on the newer games
// (up to 2026-12-18), so those are not a clean holdout; it is not the search's top formula but a simpler one close to it. Player form was dropped: its weight came out at about
// zero once team form was in. The cap is the owner's rule, not a fit.
const BONUS_SET = new Set(FINAL.bonusRegions);
const bonusOf = (P, ra, rb) => (P.bonus && ra !== rb ? P.bonus * ((BONUS_SET.has(ra) ? 1 : 0) - (BONUS_SET.has(rb) ? 1 : 0)) : 0);
// hero versions for D: a hero's version = how many of its balance changes (Liquipedia patch list) came out by that date
// Hand-checked patch notes (config/mlbb-patches.json): an entry with supplement: true fills in heroes Liquipedia left out of the same
// patch, with a short note per hero. Cosmetic-only changes (role label, minimap icon) do not start a new hero version.
const MANUALP = readJSON(path.join(ROOT, "config", "mlbb-patches.json"), { patches: [] }).patches || [];
const COSMETIC = new Set(MANUALP.flatMap((p) => (p.cosmetic || []).map((h) => `${p.patch}|${h}`)));
function supplementPatches(list) {
  for (const m of MANUALP) { if (!m.supplement) continue; let p = list.find((x) => x.patch === m.patch); if (!p) list.push((p = { patch: m.patch, release: m.release, changes: [] }));
    const key = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, ""); if (m.system) p.system = m.system;
    for (const c of m.changes) { const o = p.changes.find((x) => key(x.hero) === key(c.hero)); if (o) o.note = c.note; else p.changes.push({ ...c }); } }
  return list;
}
const PATCHD = new Map(); { const LPJ = readJSON(path.join(MD, "heroes-lp.json"), { heroes: {}, patches: [] }), strip = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, ""), HKEY = new Map(Object.keys(LPJ.heroes).map((h) => [strip(h), h]));
  for (const p of supplementPatches(LPJ.patches || [])) for (const c of p.changes || []) { const h = HKEY.get(strip(c.hero)) || c.hero; if (COSMETIC.has(`${p.patch}|${h}`)) continue; (PATCHD.get(h) || PATCHD.set(h, []).get(h)).push(p.release); }
  for (const v of PATCHD.values()) v.sort(); }
const verOf = (h, date) => { const v = PATCHD.get(h); if (!v || !date) return 0; /* no date: oldest version, never the newest */ let n = 0; for (const d of v) if (d <= String(date).slice(0, 10)) n++; else break; return n; };
// D lookup for one hero at version cv (all-time, earlier versions x0.25, k 40); EH: hero -> Map(version -> {R, N, V, n})
const ehVal = (EH, h, cv) => { const M0 = EH.get(h); if (!M0) return 0; let R = 0, N = 0; for (const [ver, o] of M0) { const w = ver === cv ? 1 : FINAL.D.prePatch; R += w * o.R; N += w * o.N; } return R / (N + FINAL.D.k); };
// TEAM RATING (rating.mjs, Dec 30 2026): every finished series plus the older seasons in data/mlbb/old-results.json (used only to
// rate teams, never shown as matches), in date order. RT.pre holds each series' chance as it stood before that series.
const RT = (() => { const O = readJSON(path.join(MD, "old-results.json"), { rows: [], lineups: [] }); if (!O.rows.length) console.warn("WARNING: data/mlbb/old-results.json is missing: ratings are weaker"); const have = new Set(done.map((m) => m.page)), low = new Map(); for (const m of all) for (const t of [m.a, m.b]) low.set(t.toLowerCase(), t); const nm = (t) => low.get(t.toLowerCase()) || t, five = (t, p) => { const L = rosterFor(t, p).map((x) => String(x.player).toLowerCase()); return L.length ? L : null; };
  const old = O.rows.filter((r) => !have.has(r[2])).map((r) => ({ date: r[0], league: r[1], page: r[2], kind: r[3], region: r[4], a: nm(r[5]), b: nm(r[6]), ga: r[10], gb: r[11], LA: O.lineups[r[12]] || null, LB: O.lineups[r[13]] || null }));
  const cur = done.filter((m) => m.date).map((m) => ({ key: m, date: m.date, league: m.league, page: m.page, kind: m.kind, region: m.region, a: m.a, b: m.b, ga: m.games.filter((g) => g.w === 1).length, gb: m.games.filter((g) => g.w === 2).length, LA: five(m.a, m.page), LB: five(m.b, m.page) }));
  const rows = [...old, ...cur].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)), countries = readJSON(path.join(MD, "team-countries.json"), { teams: {} }).teams;
  const home = homesOf(rows, countries, upcoming), r = rate(rows, home, KF); console.log(`team rating: ${rows.length} series (${old.length} from older seasons), ${home.size} teams, regions ${JSON.stringify(Object.fromEntries(Object.entries(r.regions).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Math.round(v * 100) / 100])))}`); return Object.assign(r, { home, series: rows.length, older: old.length, five }); })();
{ const seen = new Set(); for (const m of upcoming) for (const t of [m.a, m.b]) { if (seen.has(t)) continue; seen.add(t); RT.age(t, m.date, m.kind === "intl" ? null : seasonOf(m.page), RT.five(t, m.page)); } }
function replay(P, record = false) {
  const PLR = new Map(), SGc = new Map();
  const T = new Map(), REG = {}, D = makeDraft(); // region offsets, created as regions appear
  const team = (n, region) => { if (!T.has(n)) T.set(n, { name: n, r: 0, n: 0, season: null, region, w: 0, l: 0, gw: 0, gl: 0, f: [] }); return T.get(n); };
  let sb = 0, sll = 0, sn = 0, sright = 0, gb = 0, gn = 0, gbD = 0, ib = 0, inn = 0; const log = [];
  // OLDER / NEWER split (see CUT): the settings are chosen on the older part only; the newer part checks them
  const O = { sb: 0, sn: 0, gbD: 0, gn: 0, ib: 0, inn: 0 }, N = { sb: 0, sn: 0, gbD: 0, gn: 0, ib: 0, inn: 0 };
  // HERO TERM D (decide-mlbb finalConfig.heroTermD, Dp25_all): e_h = R / (N + 40), R and N sums over ALL earlier games
  // (no time fade) of (won - chance before the draft) and picks, games on an earlier version of the hero weighted x0.25.
  // Built game by game from earlier games only.
  const EH = new Map(); let ehDate = null;
  const ehOf = (h, date) => ehVal(EH, h, verOf(h, date));
  for (const m of done) {
    // P.bbOld = the old reading (BetBoom RoL as a CIS league), kept only for the before/after check
    const kind = P.bbOld && m.league === "BetBoom RoL" ? "league" : m.kind, r0 = (n) => (kind === "cup" ? HOME0.get(n) || m.region : m.region);
    const A = team(m.a, r0(m.a)), B = team(m.b, r0(m.b)), season = m.page.split("/").slice(0, -1).join("/"), newer = m.date >= CUT, SP = newer ? N : O;
    for (const t of [A, B]) { if (kind === "league" && t.season && t.season !== season) { t.r *= P.carry; if (RC !== 1) { const L = lineupOf(t.name, m.page); if (L && t.lastL) { const same = L.filter((n) => t.lastL.includes(n)).length; if (same <= 2) t.r *= RC; } } } if (kind === "league") { t.season = season; t.region = m.region; } }
    if (RC !== 1) for (const t of [A, B]) { const L = lineupOf(t.name, m.page); if (L) t.lastL = L; }
    const reg = (t) => (REG[t.region] || 0) * P.regW;
    const LA = lineupOf(m.a, m.page), LB = lineupOf(m.b, m.page);
    const kf = P.kf ? RT.pre.get(m) : null, cross = P.kf ? RT.home.get(m.a) !== RT.home.get(m.b) : A.region !== B.region, bon = bonusOf(P, A.region, B.region), d = P.kf ? (kf?.d ?? 0) + cwEdge(PLR, SGc, A, B, LA, LB, season) : (A.r + reg(A) + formOf(A) - (B.r + reg(B) + formOf(B))) * (cross ? P.cx : 1) + bon + cwEdge(PLR, SGc, A, B, LA, LB, season), pg = lg(d), s = series(pg, m.bo), won = m.score[0] > m.score[1] ? 1 : 0;
    const warm = A.n >= 4 && B.n >= 4;
    if (warm && m.kind === "intl" && A.region !== B.region) { ib += (s.win - won) ** 2; inn++; SP.ib += (s.win - won) ** 2; SP.inn++; }
    if (warm) { sb += (s.win - won) ** 2; sll += -Math.log(Math.max(1e-6, won ? s.win : 1 - s.win)); sn++; if ((s.win >= 0.5) === !!won) sright++; SP.sb += (s.win - won) ** 2; SP.sn++; }
    log.push({ m, d, A: A.name, B: B.name, pg, pS: s.win, warm, nA: A.n, nB: B.n, cross, regA: A.region, regB: B.region, xgA: A.xg || 0, xgB: B.xg || 0 });
    // games: grade single games (team-only and with the draft layer), then learn
    let prevW = 0;
    for (const g of m.games) {
      const y = g.w === 1 ? 1 : 0, raw = P.kf ? d : (A.r + reg(A) - (B.r + reg(B))) * (cross ? P.cx : 1), dd = P.kf ? d : (A.r + reg(A) + formOf(A) - (B.r + reg(B) + formOf(B))) * (cross ? P.cx : 1) + bon + cwEdge(PLR, SGc, A, B, LA, LB, season), p0 = lg(dd), e = D.edge(g.h1, g.h2), p1 = lg(dd + P.wd * (e.hero * 0.2 + e.syn * 0.1 + e.cnt * 0.04));
      if (warm && D.games > 200) { gb += (p0 - y) ** 2; gbD += (p1 - y) ** 2; gn++; SP.gbD += (p1 - y) ** 2; SP.gn++; }
      const full = g.h1.length === 5 && g.h2.length === 5 && g.h1.every(Boolean) && g.h2.every(Boolean);
      let Dv = null; if (record && full) { ehDate = m.date; Dv = g.h1.reduce((a, h) => a + ehOf(h, m.date), 0) - g.h2.reduce((a, h) => a + ehOf(h, m.date), 0); }
      if (record && warm && prevW) MOM.push([dd, y, prevW]); prevW = y ? 1 : -1;
      if (record && warm) GDD.push([dd, y, g.h1, g.h2, m.date, m.league, m.score, g.n, m.bo]);
      if (record) ALLG.push({ base: dd + P.wd * (e.hero * 0.2 + e.syn * 0.1 + e.cnt * 0.04), y, g, m, warm: warm && D.games > 200, nA: A.n, nB: B.n, pre: dd, D: Dv, cross, dr: [P.wd * e.hero * 0.2, P.wd * e.syn * 0.1, P.wd * e.cnt * 0.04] }); // every game with the full pre-game logit, for the ideas test
      if (record && full) { const p = lg(dd), res = y - p; for (const [hs, sg] of [[g.h1, 1], [g.h2, -1]]) for (const h of hs) { const cv = verOf(h, m.date); let M0 = EH.get(h); if (!M0) EH.set(h, (M0 = new Map())); let v = M0.get(cv); if (!v) M0.set(cv, (v = { R: 0, N: 0, V: 0, n: 0 })); v.R += sg * res; v.N += 1; v.V += p * (1 - p); v.n++; } }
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
      }
  const gl = log.filter((x) => x.warm), late = gl.slice(Math.floor(gl.length * 0.7)), lateBrier = late.reduce((a, x) => a + (x.pS - (x.m.score[0] > x.m.score[1] ? 1 : 0)) ** 2, 0) / Math.max(1, late.length);
  const fin = (x) => ({ series: x.sn ? x.sb / x.sn : null, nSeries: x.sn, gamesDraft: x.gn ? x.gbD / x.gn : null, nGames: x.gn, intlCross: x.inn ? x.ib / x.inn : null, nIntl: x.inn });
  return { older: fin(O), newer: fin(N), EH, ehDate, lateBrier, lateN: late.length, T, REG, D, PLR, SGc, ibrier: inn ? ib / inn : 0, inn, brier: sb / sn, ll: sll / sn, acc: sright / sn, n: sn, gBrier: gb / gn, gBrierDraft: gbD / gn, gn, log };
}
// F18 ADOPTED (rc-m3, Dec 2026): region offsets learned from international events only, kr 0.15, cross-region pull cx 0.5
// (was kr 0.04, cx 0.1). In rc-m3 it lowered the newer-period series Brier by 0.0116 (bootstrap: better in 100% of draws).
// FINAL CONFIG (Dec 14 2026, decide-mlbb.json): the settings are no longer grid-searched here; the decider chose them on
// older series in one common replay and confirmed them on newer ones (cx 0.1 + PH/ID/MY bonus 0.3, Elo k 0.1, carry 0.9).
// Dec 30 2026: the rating itself is now rating.mjs (settings in KF); these Elo settings are kept only for the before/after check.
const ELO = { k: FINAL.k, carry: FINAL.carry, kr: FINAL.kr, regW: 1, wd: FINAL.wd, cx: FINAL.cx, bonus: FINAL.bonus };
const grid = [{ kf: KF, regW: 1, wd: FINAL.wd, k: 0, carry: 1, kr: 0, cx: 1, bonus: 0 }];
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
// BEFORE / AFTER CHECK: the Elo rating used until Dec 30 2026 (cross-region pull, PH/ID/MY bonus) against the new rating, on the
// same series. Settings were chosen on series before CUT; the newer ones were also looked at in earlier rounds, so they are a
// check, not a clean holdout.
const MODELCHECK = (() => { const pick = (r) => ({ older: r3(r.older.series), newer: r3(r.newer.series), newerGamesDraft: r3(r.newer.gamesDraft), newerCross: r.newer.intlCross == null ? null : r3(r.newer.intlCross), nNewer: r.newer.nSeries, nNewerCross: r.newer.nIntl });
  // the same graded series for both: winners called and Brier score, all of them and international ones only
  const b = replay(ELO), y = (x) => (x.m.score[0] > x.m.score[1] ? 1 : 0), side = (r, f) => { const v = r.log.filter((x) => x.warm && x.m.score[0] !== x.m.score[1] && x.m.date >= "2025-09-01" && f(x)); return { n: v.length, hit: v.length ? r3(v.filter((x) => (x.pS >= 0.5) === (y(x) === 1)).length / v.length) : null, brier: v.length ? Math.round((v.reduce((t, x) => t + (x.pS - y(x)) ** 2, 0) / v.length) * 10000) / 10000 : null }; };
  const old = (x) => x.m.date < CUT, intl = (x) => x.m.kind === "intl", cmp = (f) => ({ before: side(b, f), after: side(R, f) });
  const out = { cut: CUT, chosenOnOlder: P, before: { P: ELO, ...pick(b) }, after: pick(R), sameSeries: { older: cmp(old), olderInternational: cmp((x) => old(x) && intl(x)), newer: cmp((x) => !old(x)), newerInternational: cmp((x) => !old(x) && intl(x)) }, newerGain: Math.round((b.newer.series - R.newer.series) * 10000) / 10000 };
  console.log("model check", JSON.stringify(out)); return out; })();
// SERIES CALIBRATION (decide-mlbb finalConfig.seriesWidening "band5pp_k40", copied from decide-mlbb.mjs bandFit): the
// favourite's plain best-of chance q is mapped to how often favourites at that chance won on OLDER series: 5-point bands
// from 50%, each band's win rate pulled toward its mean chance with k 40, made non-decreasing (PAV), read off by linear
// interpolation and clamped to 2-98%. Fitted on warm decisive series from 2024-01-01 to CUT; the newer ones check it.
function pav(xs) { const B = []; for (const p of xs) { B.push({ x: p.x * p.w, y: p.y * p.w, w: p.w }); while (B.length > 1 && B.at(-2).y / B.at(-2).w >= B.at(-1).y / B.at(-1).w) { const b = B.pop(), a = B.at(-1); a.x += b.x; a.y += b.y; a.w += b.w; } } return B.map((b) => ({ x: b.x / b.w, y: b.y / b.w, w: b.w })); }
function interp(pts, q) { if (!pts.length) return q; if (q <= pts[0].x) return pts[0].y; if (q >= pts.at(-1).x) return pts.at(-1).y; for (let i = 1; i < pts.length; i++) if (q <= pts[i].x) { const a = pts[i - 1], b = pts[i]; return a.y + ((b.y - a.y) * (q - a.x)) / (b.x - a.x || 1); } return q; }
function bandFit(rows, w, k) { const bands = []; for (let lo = 0.5; lo < 1 - 1e-9; lo += w) { const hi = lo + w + 1e-9, in_ = rows.filter((r) => r.q >= lo && r.q < hi); const mq = in_.length ? in_.reduce((s0, r) => s0 + r.q, 0) / in_.length : lo + w / 2; const ys = in_.reduce((s0, r) => s0 + r.y, 0); bands.push({ x: mq, y: (ys + k * mq) / (in_.length + k), w: in_.length + k }); }
  const pts = pav(bands).map((b) => ({ x: b.x, y: Math.min(0.98, Math.max(0.02, b.y)) })); const f = (q) => interp(pts, q); f.pts = pts.map((p) => [r3(p.x), r3(p.y)]); return f; }
const BANDF = (() => { const rows = R.log.filter((x) => x.warm && x.m.date >= "2024-01-01" && x.m.date < CUT && x.m.score[0] !== x.m.score[1]).map((x) => ({ q: Math.max(x.pS, 1 - x.pS), y: (x.pS >= 0.5) === (x.m.score[0] > x.m.score[1]) ? 1 : 0 })); return bandFit(rows, 0.05, 40); })();
// Dec 30 2026: with the new rating the correction no longer helps (walk-forward on older series: plain 0.1718, corrected 0.1722),
// so the plain chance is published. BANDF is still computed and reported (accuracy.json) as a check.
const BAND_ON = false;
function widen(p) { return !BAND_ON ? p : p >= 0.5 ? BANDF(p) : 1 - BANDF(1 - p); }
const BANDW = (() => { const G = R.log.filter((x) => x.warm && x.m.score[0] !== x.m.score[1]), y = (x) => (x.m.score[0] > x.m.score[1] ? 1 : 0);
  const old = G.filter((x) => x.m.date >= "2024-01-01" && x.m.date < CUT), nw = G.filter((x) => x.m.date >= CUT);
  const bandW = (p) => (p >= 0.5 ? BANDF(p) : 1 - BANDF(1 - p)), br = (rows, f) => rows.reduce((a, x) => a + (f(x.pS) - y(x)) ** 2, 0) / Math.max(1, rows.length), id = (p) => p;
  const band = (rows) => { const b = rows.filter((x) => { const f = Math.max(x.pS, 1 - x.pS); return f >= 0.55 && f < 0.6; }); return { n: b.length, favWon: b.length ? r3(b.filter((x) => (x.pS >= 0.5) === (y(x) === 1)).length / b.length) : null, said: b.length ? r3(b.reduce((a, x) => a + Math.max(x.pS, 1 - x.pS), 0) / b.length) : null }; };
  const out = { published: BAND_ON, method: "band5pp_k40 (decide-mlbb.json finalConfig.seriesWidening)", points: BANDF.pts, fittedOn: `warm series 2024-01-01 to ${CUT}`, older: { base: r3(br(old, id)), widened: r3(br(old, bandW)), band55to60: band(old) }, newer: { base: Math.round(br(nw, id) * 10000) / 10000, widened: Math.round(br(nw, bandW) * 10000) / 10000, band55to60: band(nw) } };
  console.log("series calibration (band5pp_k40)", JSON.stringify(out)); return out; })();
// PUBLISHED GAME CHANCE AFTER THE DRAFT = sigmoid(S + d), see SKILL FIRST above. D = sum of e_h for side 1's heroes minus
// side 2's. The numbers are fixed; the newer games are only reported (against the old draft layer).
const DX = (() => { // team form, team tempo, counters and combos before every game (DX.of), and as of today for the Draft lab (DX.today)
  const table = (hl, k) => { const M = new Map(), w = (v, t) => (hl ? Math.pow(0.5, Math.max(0, t - v.t) / DAY / hl) : 1); return { M, get: (n, t) => { const v = M.get(n); if (!v) return 0; const q = w(v, t); return (v.R * q) / (v.N * q + k); }, add: (n, t, r) => { const v = M.get(n) || { R: 0, N: 0, t }, q = w(v, t); M.set(n, { R: v.R * q + r, N: v.N * q + 1, t: Math.max(t, v.t) }); } }; };
  const TF = table(30, 4), TT = table(180, 15), LEN = table(120, 5), VS = table(240, 30), CB = table(0, 30), of = new Map(), start = new Map(), a = FINAL.D;
  const vsAdd = (f) => (x, y) => (x < y ? f(`${x}>${y}`, 1) : f(`${y}>${x}`, -1)), duo = (x, y) => (x < y ? `${x}|${y}` : `${y}|${x}`), sec = (x) => { const [m, s] = String(x || "").split(":").map(Number); return m * 60 + (s || 0); };
  let last = Date.parse("2020-01-01");
  for (const x of ALLG) { const t = Date.parse(x.m.date) || last, A = x.m.a, B = x.m.b, h1 = x.g.h1, h2 = x.g.h2, full = x.D != null; last = Math.max(last, t);
    if (!start.has(x.m)) start.set(x.m, { tf: TF.get(A, t) - TF.get(B, t), tt: TT.get(A, t) - TT.get(B, t) }); // known before game 1
    let vs = 0, cb = 0; if (full) { for (const p of h1) for (const q of h2) vsAdd((k, s) => { vs += s * VS.get(k, t); })(p, q); for (const [hs, s] of [[h1, 1], [h2, -1]]) for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) cb += s * CB.get(duo(hs[i], hs[j]), t); }
    of.set(x, { ...start.get(x.m), vs, cb });
    const r = x.y - lg(x.pre); TF.add(A, t, r); TF.add(B, t, -r); if (!full) continue;
    const r2 = x.y - lg(1.1 * x.pre + 1.9 * x.D); for (const p of h1) for (const q of h2) vsAdd((k, s) => VS.add(k, t, s * r2))(p, q); for (const [hs, s] of [[h1, 1], [h2, -1]]) for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) CB.add(duo(hs[i], hs[j]), t, s * r2);
    const L = sec(x.g.len); if (!(L > 300 && L < 3000)) continue; const ly = Math.log(L / 870), c = (x.y - lg(1.1 * x.pre)) * (ly - LEN.get(x.m.league, t)) * 4; TT.add(A, t, c); TT.add(B, t, -c); LEN.add(x.m.league, t, ly); }
  const dump = (T, ok) => Object.fromEntries([...T.M.keys()].filter(ok).map((k) => [k, Math.round(T.get(k, now) * 1e4) / 1e4]).filter(([, v]) => v));
  return { of, today: (ok) => ({ tf: dump(TF, ok.team), tt: dump(TT, ok.team), vs: dump(VS, (k) => k.split(">").every(ok.hero)), cb: dump(CB, (k) => k.split("|").every(ok.hero)) }) }; })();
// the two parts of one published call: skill S and the capped draft part d (raw = the draft part before the cap)
const partsOf = (x) => { const q = DX.of.get(x), c = FINAL.D, S = c.a * x.pre + c.tf * q.tf + c.tt * q.tt, m = c.cap * Math.abs(S), raw = x.D == null ? 0 : c.b * x.D + c.vs * q.vs + c.cb * q.cb, d = Math.max(-m, Math.min(m, raw)); return { S, d, raw, share: Math.abs(S) + Math.abs(d) > 0 ? Math.abs(S) / (Math.abs(S) + Math.abs(d)) : 1 }; };
const DSHADOW = (() => { const rows = ALLG.filter((x) => x.warm && x.D != null), old = rows.filter((x) => x.m.date < CUT), nw = rows.filter((x) => x.m.date >= CUT);
  const a = FINAL.D.a, b = FINAL.D.b;
  const br = (xs, f) => xs.reduce((t, x) => t + (f(x) - x.y) ** 2, 0) / Math.max(1, xs.length), pD = (x) => { const q = partsOf(x); return lg(q.S + q.d); }, pA = (x) => lg(x.base), pre = (x) => lg(x.pre);
  const hit = (xs, f) => xs.filter((x) => (f(x) >= 0.5) === (x.y === 1)).length / Math.max(1, xs.length);
  const t = { n: nw.length, brierPA: Math.round(br(nw, pA) * 100000) / 100000, brierD: Math.round(br(nw, pD) * 100000) / 100000, brierPre: Math.round(br(nw, pre) * 100000) / 100000, hitPA: r3(hit(nw, pA)), hitD: r3(hit(nw, pD)), hitPre: r3(hit(nw, pre)), nOlder: old.length, olderBrierPA: Math.round(br(old, pA) * 100000) / 100000, olderBrierD: Math.round(br(old, pD) * 100000) / 100000,
    skillShare: r3((() => { const q = nw.map(partsOf), s = q.reduce((t, v) => t + Math.abs(v.S), 0), d = q.reduce((t, v) => t + Math.abs(v.d), 0); return s / Math.max(1e-9, s + d); })()), minSkillShare: r3(nw.reduce((t, x) => Math.min(t, partsOf(x).share), 1)) };
  const out = { a, b, tf: FINAL.D.tf, tt: FINAL.D.tt, vs: FINAL.D.vs, cb: FINAL.D.cb, cap: FINAL.D.cap, k: FINAL.D.k, halfLifeDays: "all-time", prePatchWeight: FINAL.D.prePatch, variant: "skill-first, team form and tempo, counters and combos", fittedOn: "older games, before 2026-10-16", test: t, adopted: true, published: "team rating + team form + team tempo + capped draft (heroes, counters, combos), on all games with both drafts" };
  console.log("hero term D (published)", JSON.stringify(out)); return out; })();
// published game chance with the draft known: D on every game with both drafts; without a full draft, the chance before it
const pAfter = (x) => { if (x.D == null) return lg(x.pre); const q = partsOf(x); return lg(q.S + q.d); };
// GAME TIME (Dec 18 2026): expected game length and how the win chance changes with it. Skill counts 60% and the draft 40%
// (owner's rule) in both. Walk-forward, from games with a length, a date and both drafts:
//   length  = league's recent average x exp(m0 + m1 x mix), mix = 0.6 x skill index + 0.4 x heroes' length habit
//             (skill index: the two teams' length habit, and mismatched teams finishing sooner)
//   timing  = win logit x (1 + h z) + g x tempo x z, z = how long the game ran against the league average (held to +-1.8);
//             tempo = 0.6 x team + 0.4 x heroes: do they win more than expected in long games or in short ones
// The numbers below were fitted once on games before 2026-10-16 and are fixed; newer games only report (GTIME.test).
const GTC = { ref: 870, m0: -0.01205, m1: 0.04823, c1: 0.009934, c2: -0.031188, sT: 0.043054, sH: 0.109275, sA: 0.571051, mA: 0.676168, ss: 0.034237, s1: 0.080144, s2: 0.102114, sdL: 0.246985, lo: -0.307807, hi: 0.339837, g: 0.15, h: -0.4, zmax: 1.8, skill: 0.6, draft: 0.4 };
const GTIME = (() => { const C = GTC, sec = (x) => { const [a, b] = String(x || "").split(":").map(Number); return a * 60 + (b || 0); };
  const table = (hl, k) => { const M = new Map(), w = (v, t) => Math.pow(0.5, Math.max(0, t - v.t) / DAY / hl); return { M, get: (n, t) => { const v = M.get(n); return v ? (v.R * w(v, t)) / (v.N * w(v, t) + k) : 0; }, add: (n, t, r) => { const v = M.get(n) || { R: 0, N: 0, t }, q = w(v, t); M.set(n, { R: v.R * q + r, N: v.N * q + 1, t: Math.max(t, v.t) }); } }; };
  const LG = table(120, 5), TL = table(180, 15), HL = table(365, 40), TT = table(180, 15), HT = table(365, 40), rows = [];
  const mean = (v) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length), sd = (v) => { const m = mean(v); return Math.sqrt(mean(v.map((x) => (x - m) ** 2))); };
  for (const x of ALLG) { const t = Date.parse(x.m.date), L = sec(x.g.len); if (!(t > 0) || !(L > 300 && L < 3000) || x.D == null) continue;
    const ly = Math.log(L / C.ref), base = LG.get(x.m.league, t), res = ly - base, q = partsOf(x), p = lg(q.S + q.d), A = x.m.a, B = x.m.b, all = [...x.g.h1, ...x.g.h2];
    const sk = (C.c1 * (TL.get(A, t) + TL.get(B, t))) / C.sT + (C.c2 * (Math.abs(q.S) - C.mA)) / C.sA, hl = all.reduce((a, h) => a + HL.get(h, t), 0);
    const est = base + C.m0 + C.m1 * ((C.skill * sk) / C.ss + (C.draft * hl) / C.sH), tm = (C.skill * (TT.get(A, t) - TT.get(B, t))) / C.s1 + (C.draft * (x.g.h1.reduce((a, h) => a + HT.get(h, t), 0) - x.g.h2.reduce((a, h) => a + HT.get(h, t), 0))) / C.s2;
    const z = Math.max(-C.zmax, Math.min(C.zmax, res / C.sdL));
    if (x.warm && x.m.date >= "2024-01-01") rows.push({ L, y: x.y, est, base, S: q.S, d: q.d, raw: q.raw, pt: lg((q.S + q.d) * (1 + C.h * z) + C.g * tm * z), p, newer: x.m.date >= CUT });
    LG.add(x.m.league, t, ly); TL.add(A, t, res); TL.add(B, t, res); for (const h of all) HL.add(h, t, res);
    const c = ((x.y - p) * res) / 0.25; TT.add(A, t, c); TT.add(B, t, -c); for (const h of x.g.h1) HT.add(h, t, c); for (const h of x.g.h2) HT.add(h, t, -c); }
  const hit = (R, v) => r3(mean(R.map((x) => ((v(x) > 0) === (x.y === 1) ? 1 : 0)))), br = (R, v) => Math.round(mean(R.map((x) => (v(x) - x.y) ** 2)) * 1e5) / 1e5, mae = (R, v) => Math.round(mean(R.map((x) => Math.abs(C.ref * Math.exp(v(x)) - x.L))) / 0.6) / 100;
  const rep = (R) => ({ n: R.length, skill: hit(R, (x) => x.S), draft: hit(R, (x) => x.raw), total: hit(R, (x) => x.S + x.d), lenErr: mae(R, (x) => x.est), lenErrAvg: mae(R, (x) => x.base), in80: r3(mean(R.map((x) => { const e = Math.log(x.L / C.ref) - x.est; return e >= C.lo && e <= C.hi ? 1 : 0; }))), brier: br(R, (x) => x.p), brierTimed: br(R, (x) => x.pt) });
  const test = { older: rep(rows.filter((x) => !x.newer)), newer: rep(rows.filter((x) => x.newer)) }, under9 = r3(mean(rows.map((x) => (x.L < 540 ? 1 : 0))));
  const now4 = (T) => Object.fromEntries([...T.M.keys()].map((k) => [k, Math.round(T.get(k, now) * 1e4) / 1e4]));
  console.log("game time", JSON.stringify(test), "under 9 min", under9);
  return { c: C, test, under9, sdS: r3(sd(rows.map((x) => x.S))), sdD: r3(sd(rows.map((x) => x.raw))), league: now4(LG), teamLen: now4(TL), heroLen: now4(HL), teamTempo: now4(TT), heroTempo: now4(HT) }; })();
// MOMENTUM: does the winner of the previous game in a series win the next one more often than the ratings (already
// updated after that game) expect? Fitted as one logit shift by maximum likelihood over every later game in a series.
const momFit = (() => { let best = { b: 0, ll: -Infinity }; for (let b = -0.6; b <= 0.6001; b += 0.02) { let ll = 0; for (const [d, y, s] of MOM) { const p = lg(d + b * s); ll += Math.log(y ? p : 1 - p); } if (ll > best.ll) best = { b: Math.round(b * 100) / 100, ll }; }
  let ll0 = 0; for (const [d, y] of MOM) { const p = lg(d); ll0 += Math.log(y ? p : 1 - p); } const same = MOM.filter(([, y, s]) => (y ? 1 : -1) === s).length;
  return { b: best.b, n: MOM.length, sameRate: Math.round((same / MOM.length) * 1000) / 1000, lrStat: Math.round(2 * (best.ll - ll0) * 10) / 10 }; })();
console.log("momentum", JSON.stringify(momFit));
// CALIBRATION TEST: pull single-game chances toward 50% (logit x T) overall, in playoffs, and in best-of-7, each fitted on
// the first 70% of graded series by date and judged on the last 30% (series Brier). Printed and saved for the learning page.
const CAL = (() => { const G = R.log.filter((x) => x.warm), cut = Math.floor(G.length * 0.7), won = (x) => (x.m.score[0] > x.m.score[1] ? 1 : 0);
  const big = (x) => /playoff|final|knockout|bracket|upper|lower|elimination/i.test(x.m.stage || "") || x.m.kind === "intl";
  const br = (rows, T) => rows.reduce((a2, x) => a2 + (series(lg(T * logit(Math.min(0.999, Math.max(0.001, x.pg)))), x.m.bo).win - won(x)) ** 2, 0) / Math.max(1, rows.length);
  const fitT = (rows) => { let best = 1, bv = Infinity; for (let T = 0.5; T <= 1.3001; T += 0.02) { const v = br(rows, T); if (v < bv) { bv = v; best = Math.round(T * 100) / 100; } } return best; };
  const test = (sel) => { const tr = G.slice(0, cut).filter(sel), te = G.slice(cut).filter(sel), T = fitT(tr); return { nTrain: tr.length, nTest: te.length, T, base: r3(br(te, 1) * 1000) / 1000, withT: r3(br(te, T) * 1000) / 1000, gain: Math.round((br(te, 1) - br(te, T)) * 10000) / 10000 }; };
  return { all: test(() => true), playoffs: test(big), regular: test((x) => !big(x)), bo7: test((x) => x.m.bo === 7) }; })();
console.log("calibration test", JSON.stringify(CAL));
// SWEEP TEST: a team's level on the day varies and holds for the whole series, so scores bunch into sweeps. Model it as a
// series-wide offset on the single-game logit, normal with spread SIG (Gauss-Hermite), fitted per format on the first 70%
// of graded series (likelihood of the exact score) and judged on the last 30%: exact-score log-loss and series Brier.
const GH = [[-2.0201828705, 0.0199532421], [-0.9585724646, 0.3936193232], [0, 0.9453087205], [0.9585724646, 0.3936193232], [2.0201828705, 0.0199532421]].map(([x, w]) => [x * Math.SQRT2, w / Math.sqrt(Math.PI)]);
function seriesShaped(pg, bo, sig) { const base = series(pg, bo); if (!sig) return base; const mix = seriesMix(pg, bo, sig), need = Math.ceil(bo / 2), fa = base.win / mix.win, fb = (1 - base.win) / (1 - mix.win), scores = {}; for (const [k, v] of Object.entries(mix.scores)) scores[k] = v * (+k.split("-")[0] === need ? fa : fb); return { win: base.win, scores }; }
function seriesMix(pg, bo, sig) { if (!sig) return series(pg, bo); const L = logit(Math.min(0.999, Math.max(0.001, pg))), out = {}; let win = 0; for (const [z, w] of GH) { const r = series(lg(L + sig * z), bo); win += w * r.win; for (const [k, v] of Object.entries(r.scores)) out[k] = (out[k] || 0) + w * v; } return { win, scores: out }; }
const SWEEP = (() => { const G = R.log.filter((x) => x.warm && [3, 5].includes(x.m.bo)), cut = Math.floor(G.length * 0.7), key = (x) => `${x.m.score[0]}-${x.m.score[1]}`, won = (x) => (x.m.score[0] > x.m.score[1] ? 1 : 0);
  const ll = (rows, sig) => rows.reduce((t, x) => t - Math.log(Math.max(1e-6, seriesMix(x.pg, x.m.bo, sig).scores[key(x)] || 1e-6)), 0) / Math.max(1, rows.length);
  const br = (rows, sig) => rows.reduce((t, x) => t + (seriesMix(x.pg, x.m.bo, sig).win - won(x)) ** 2, 0) / Math.max(1, rows.length);
  const sweepShare = (rows, sig) => { let pred = 0, act = 0; for (const x of rows) { const sc = seriesMix(x.pg, x.m.bo, sig).scores, need = Math.ceil(x.m.bo / 2); pred += (sc[`${need}-0`] || 0) + (sc[`0-${need}`] || 0); act += Math.min(...x.m.score) === 0 ? 1 : 0; } return { pred: r3(pred / rows.length), act: r3(act / rows.length) }; };
  const out = {}; for (const bo of [3, 5]) { const tr = G.slice(0, cut).filter((x) => x.m.bo === bo), te = G.slice(cut).filter((x) => x.m.bo === bo); let best = 0, bv = Infinity; for (let sg = 0; sg <= 2.0001; sg += 0.1) { const v = ll(tr, sg); if (v < bv) { bv = v; best = Math.round(sg * 10) / 10; } }
    const llS = (rows, sig) => rows.reduce((t, x) => t - Math.log(Math.max(1e-6, seriesShaped(x.pg, x.m.bo, sig).scores[key(x)] || 1e-6)), 0) / Math.max(1, rows.length);
    out["bo" + bo] = { nTrain: tr.length, nTest: te.length, sig: best, scoreLogLossShaped: r3(llS(te, best)), scoreLogLoss: { base: r3(ll(te, 0)), with: r3(ll(te, best)) }, seriesBrier: { base: r3(br(te, 0)), with: r3(br(te, best)) }, sweeps: { base: sweepShare(te, 0), with: sweepShare(te, best) } }; }
  return out; })();
console.log("sweep test", JSON.stringify(SWEEP));
// IDEAS TEST (run with IDEAS_TEST=<path to the research review-all-players.json>): the research session's model ideas,
// each built as a feature from games played BEFORE the one being predicted, added on top of the full pre-game logit
// (team ratings + draft layer). Each is fitted on the first 70% of games by date and judged on the last 30%; an idea is
// adopted only if it is clear in-sample (likelihood-ratio statistic > 3.84, about p < 0.05) AND lowers the held-out
// Brier score. Results go to derived/mlbb/ideas-test.json.
if (process.env.IDEAS_TEST) {
  const RV = JSON.parse(fs.readFileSync(process.env.IDEAS_TEST, "utf8")), ROLE = { EXP: 0, Jungle: 1, Mid: 2, Gold: 3, Roam: 4 };
  const lineup = (team, page) => { const out = []; for (const x of rosterFor(team, page)) if (ROLE[x.role] != null && out[ROLE[x.role]] == null) out[ROLE[x.role]] = String(palias(x.player) || x.player).toLowerCase(); return out.length === 5 && !out.includes(undefined) ? out : null; };
  const SHORT = readJSON(path.join(MD, "team-short.json"), {}), shortOf = (t) => SHORT[t] || Object.entries(SHORT).find(([k]) => k.toLowerCase() === String(t).toLowerCase())?.[1] || t;
  // per-game research rows: [league, match id, game, team, opp, player, hero, win, minutes, K, D, A, gold, damage, taken, tower, KP]
  const LANE = new Map(RV.season.map((p) => [String(p.p).toLowerCase(), p.lane])); // each player's main lane
  const RG = new Map(); for (const r of RV.log) { const k = `${r[0]}|${r[1]}|${r[2]}`; (RG.get(k) || RG.set(k, []).get(k)).push(r); }
  // join research games to ours: same league, same pair of team tags, k-th meeting of the pair, same game number
  const meet = new Map(); // match ids are numbers in ID/MY and text slugs ending in a date in PH (flcn-rora-20261025): order by number, else by that date
  const mOrd = (m) => (/^d+$/.test(m) ? +m : +(String(m).match(/(d{8})$/)?.[1] || 0));
  const rkeys = [...RG.keys()].sort((a, b) => { const [la, ma, ga] = a.split("|"), [lb, mb, gb] = b.split("|"); return la.localeCompare(lb) || mOrd(ma) - mOrd(mb) || ma.localeCompare(mb) || +ga - +gb; });
  const rOrder = new Map(); { const seen = new Map(); for (const k of rkeys) { const [l, mid] = k.split("|"), rows = RG.get(k), pair = [...new Set(rows.map((r) => r[3]))].sort().join("~"), pk = `${l}|${pair}`; if (!seen.has(pk)) seen.set(pk, []); const lst = seen.get(pk); if (!lst.includes(mid)) lst.push(mid); rOrder.set(k, `${pk}|${lst.indexOf(mid)}|${k.split("|")[2]}`); } }
  const byOrder = new Map([...rOrder].map(([k, o]) => [o, k]));
  // research team names are tags in ID/MY but full names in PH ("Team Falcons", "Smart Omega"): match each of our team names to one research name
  const RTAGS = {}; for (const r of RV.log) (RTAGS[r[0]] ||= new Set()).add(r[3]);
  const st = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, ""), wordsOf = (x) => String(x || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["team", "esports", "gaming", "pro"].includes(w)), inits = (x) => String(x || "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => w[0]).join("");
  const rtagMemo = new Map(), rtag = (lgk, name) => { const k = lgk + "|" + name; if (rtagMemo.has(k)) return rtagMemo.get(k); const sh = st(shortOf(name)), nm = st(name), W = wordsOf(name); let hit = null;
    for (const t of RTAGS[lgk] || []) { const tt = st(t); if (tt === sh || tt === nm || nm.startsWith(tt) || tt.startsWith(nm) || inits(name) === tt || wordsOf(t).some((w) => W.includes(w))) { hit = t; break; } } rtagMemo.set(k, hit); return hit; };
  const oSeen = new Map(); const ourKey = (x) => { if (!/Season 18$/.test(seasonOf(x.m.page)) || !["ID", "PH", "MY"].includes(x.m.region)) return null; const lgk = `${x.m.region} S18`, ta = rtag(lgk, x.m.a), tb = rtag(lgk, x.m.b); if (!ta || !tb || ta === tb) return null; const pair = [ta, tb].sort().join("~"), pk = `${x.m.region} S18|${pair}`; if (!oSeen.has(pk)) oSeen.set(pk, []); const lst = oSeen.get(pk); if (!lst.includes(x.m.id)) lst.push(x.m.id); return `${pk}|${lst.indexOf(x.m.id)}|${x.g.n}`; };
  // MENA S10 team-game rows (deaths come from the opponent's kills)
  const MG = RV.menaGames || []; const mSeen = new Map(), mOrder = new Map(); for (const g of [...MG].sort((a, b) => a.id - b.id)) { const pair = [g.L, g.R].sort().join("~"); if (!mSeen.has(pair)) mSeen.set(pair, 0); mOrder.set(`${pair}|${g.n}|${mSeen.get(pair)}`, g); if (g.n === 1) mSeen.set(pair, mSeen.get(pair) + 1); }
  // walk forward through every game, building features before learning from it
  const PH = new Map(), PL = new Map(), TF = new Map(), ARC = new Map(), ARM = new Map(), PS = new Map(), MD2 = new Map(), FEAT = { comfort: [], comfort70: [], familiar: [], experience: [], intlExp: [], careerWR: [], form10: [], archLane: [], menaDeaths: [], s16Prior: [], s16WinPrior: [], comfortDelta: [], comfortPicks: [], expBigStage: [], careerWRuncertain: [], archMix: [], seriesForm5: [] };
  // series-level form: wins minus our pre-series chance, summed over each team's last five finished series
  const SPS = new Map(R.log.map((l) => [l.m.id, l.pS])), SR = new Map(), sf5 = (t) => (SR.get(t) || []).slice(-5).reduce((a2, v) => a2 + v, 0);
  // recency-weighted records (half-life 240 days) for the comfort delta: the player on this hero against the player overall
  const HL = 240 * DAY, RW = new Map(), rw = (k, t) => { const r = RW.get(k); if (!r) return { n: 0, w: 0 }; const f = 0.5 ** ((t - r.t) / HL); return { n: r.n * f, w: r.w * f }; }, rwAdd = (k, t, won) => { const r = rw(k, t); RW.set(k, { n: r.n + 1, w: r.w + won, t }); };
  const SG = new Map(), ARM2 = new Map(), BIG = /playoff|final|knockout|bracket|upper|lower|elimination/i;
  // Season 16 lines (staff stat posts, derived/mlbb/career-ph.json): KDA percentile within the lane, and win rate shrunk to 50%
  const C16 = readJSON(path.join(ROOT, "derived", "mlbb", "career-ph.json"), { players: {} }).players, ck16 = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const byLane16 = {}; for (const p of Object.values(C16)) if (p.s16?.lane && p.s16.kda != null) (byLane16[p.s16.lane] ||= []).push(p.s16.kda);
  const pct16 = (p) => { const L = byLane16[p.s16.lane]; return L.filter((v) => v < p.s16.kda).length / Math.max(1, L.length - 1) - 0.5; };
  const s16Side = (L) => { if (!L) return null; const v = L.map((n) => C16[ck16(n)]).filter((p) => p?.s16?.lane && p.s16.g); return v.length >= 3 ? { k: v.reduce((a, p) => a + pct16(p), 0) / v.length, w: v.reduce((a, p) => a + (p.s16.w + 10) / (p.s16.g + 20) - 0.5, 0) / v.length } : null; };
  const get = (M, k, d) => M.get(k) || (M.set(k, d()), M.get(k));
  const prior = (M, k) => M.get(k) || { n: 0, w: 0 };
  let joined = 0, s18 = 0, mJoin = 0;
  const archOf = (pl) => { const s = PS.get(pl); if (!s || s.n < 3) return null; const m = (k) => s[k] / s.n, all = PS.get("*"), z = (k) => (m(k) - all[k] / all.n) / (all.sd?.[k] || 1);
    const sc = { "Hyper-carry": z("gpm") + z("dpm"), Finisher: z("k") + z("dpm"), Playmaker: z("kp") + z("a"), "Frontline anchor": z("tpm") + z("a") - z("gpm"), "Split-pusher": z("tow"), "Safe efficiency": -z("d") + z("kda"), "High-risk aggressor": z("k") + z("d") + z("kp") };
    const best = Object.entries(sc).sort((a, b) => b[1] - a[1])[0]; return best[1] > 0.5 ? best[0] : "Balanced"; };
  for (const x of ALLG) {
    const LA = lineup(x.m.a, x.m.page), LB = lineup(x.m.b, x.m.page), five = x.g.h1?.length === 5 && x.g.h2?.length === 5 && x.g.h1.every(Boolean) && x.g.h2.every(Boolean);
    const side = (L, H) => { if (!L) return null; let c = 0, c70 = 0, fam = 0, ex = 0, ix = 0, wr = 0; for (let i = 0; i < 5; i++) { const ph = five ? prior(PH, `${L[i]}|${H[i]}`) : { n: 0, w: 0 }, pl = prior(PL, L[i]); c += (ph.w + 2.5) / (ph.n + 5) - 0.5; if (ph.n >= 15 && ph.w / ph.n >= 0.7) c70++; fam += Math.log1p(ph.n); ex += Math.log1p(pl.n); ix += Math.log1p(pl.intl || 0); wr += (pl.w + 10) / (pl.n + 20) - 0.5; } return { c, c70, fam, ex: ex / 5, ix: ix / 5, wr: wr / 5 }; };
    const a = side(LA, x.g.h1), b = side(LB, x.g.h2), tms = Date.parse(x.m.date || 0) || 0;
    const cside = (L, H) => { if (!L || !five) return null; let dl = 0, cp = 0; for (let i = 0; i < 5; i++) { const ph = rw(`${L[i]}|${H[i]}`, tms), pl = rw(L[i], tms), dlt = (ph.w + 2.5) / (ph.n + 5) - (pl.w + 5) / (pl.n + 10); dl += dlt; if (ph.n >= 4 && dlt >= 0.1) cp++; } return { dl, cp }; };
    const ca = cside(LA, x.g.h1), cb = cside(LB, x.g.h2), sk = (t) => `${t}|${seasonOf(x.m.page)}`, unc = x.nA < 10 || x.nB < 10 || (SG.get(sk(x.m.a)) || 0) < 5 || (SG.get(sk(x.m.b)) || 0) < 5, big = BIG.test(x.m.stage || "") || x.m.kind === "intl";
    const tf = (t) => { const h = TF.get(t) || []; return h.slice(-10).reduce((s, v) => s + v, 0); };
    if (x.warm) {
      const row = (k, v) => FEAT[k].push([x.base, x.y, v, x.m.date, x.m.id + "|" + x.g.n]);
      if (a && b) { if (five) { row("comfort", a.c - b.c); row("comfort70", a.c70 - b.c70); row("familiar", a.fam - b.fam); } row("experience", a.ex - b.ex); row("intlExp", a.ix - b.ix); row("careerWR", a.wr - b.wr); }
      row("form10", tf(x.m.a) - tf(x.m.b));
      row("seriesForm5", sf5(x.m.a) - sf5(x.m.b));
      if (ca && cb) { row("comfortDelta", ca.dl - cb.dl); row("comfortPicks", ca.cp - cb.cp); }
      if (a && b) { row("expBigStage", big ? a.ex - b.ex : 0); row("careerWRuncertain", unc ? a.wr - b.wr : 0); }
      if (["MPL/Philippines/Season 17", "MPL/Philippines/Season 18"].includes(seasonOf(x.m.page))) { const sa = s16Side(LA), sb = s16Side(LB); if (sa && sb) { row("s16Prior", sa.k - sb.k); row("s16WinPrior", sa.w - sb.w); } }
    }
    // archetype lane matchups (Season 18 ID/PH/MY): archetypes from each player's earlier S18 games only
    const ok = ourKey(x), rk = ok && byOrder.get(ok);
    if (ok) s18++;
    if (rk) { joined++; const rows = RG.get(rk), tA = rtag(`${x.m.region} S18`, x.m.a);
      const byTeam = (t) => rows.filter((r) => r[3] === t);
      const LI = (r) => ROLE[LANE.get(r[5].toLowerCase())] ?? 9, byLane = (rs) => { const o = [...rs].sort((p, q) => LI(p) - LI(q)); return new Set(o.map(LI)).size === 5 && LI(o[4]) < 9 ? o : []; };
      const ra = byLane(byTeam(tA)), rb = byLane(rows.filter((r) => r[3] !== tA));
      if (x.warm && ra.length === 5 && rb.length === 5) { let f = 0, used = 0; for (let i = 0; i < 5; i++) { const p1 = ra[i][5].toLowerCase(), p2 = rb[i][5].toLowerCase(), A1 = archOf(p1), B1 = archOf(p2); if (A1 && B1) { const c = prior(ARM, `${A1}|${B1}`); f += (c.w + 5) / (c.n + 10) - 0.5; used++; } } if (used >= 3) FEAT.archLane.push([x.base, x.y, f, x.m.date, x.m.id + "|" + x.g.n]); }
      if (x.warm && ra.length === 5 && rb.length === 5) { const XA = ra.map((r) => archOf(r[5].toLowerCase())).filter(Boolean), XB = rb.map((r) => archOf(r[5].toLowerCase())).filter(Boolean); if (XA.length >= 3 && XB.length >= 3) { let f = 0; for (const p1 of XA) for (const p2 of XB) { const c = prior(ARM2, `${p1}|${p2}`); f += (c.w + 10) / (c.n + 20) - 0.5; } FEAT.archMix.push([x.base, x.y, f / Math.sqrt(XA.length * XB.length), x.m.date]); } }
      if (ra.length === 5 && rb.length === 5) { const XA = ra.map((r) => archOf(r[5].toLowerCase())).filter(Boolean), XB = rb.map((r) => archOf(r[5].toLowerCase())).filter(Boolean); for (const p1 of XA) for (const p2 of XB) { const c1 = get(ARM2, `${p1}|${p2}`, () => ({ n: 0, w: 0 })), c2 = get(ARM2, `${p2}|${p1}`, () => ({ n: 0, w: 0 })); c1.n++; c2.n++; if (x.y) c1.w++; else c2.w++; } }
      // learn: matchup table, then player stat sums
      if (ra.length === 5 && rb.length === 5) for (let i = 0; i < 5; i++) { const A1 = archOf(ra[i][5].toLowerCase()), B1 = archOf(rb[i][5].toLowerCase()); if (A1 && B1) { const c1 = get(ARM, `${A1}|${B1}`, () => ({ n: 0, w: 0 })), c2 = get(ARM, `${B1}|${A1}`, () => ({ n: 0, w: 0 })); c1.n++; c2.n++; if (x.y) c1.w++; else c2.w++; } }
      for (const r of rows) { const mins = r[8] || 1, v = { k: r[9], d: r[10], a: r[11], gpm: r[12] / mins, dpm: r[13] / mins, tpm: r[14] / mins, tow: r[15] / mins, kp: r[16], kda: Math.min(20, (r[9] + r[11]) / Math.max(1, r[10])) }; if (!isFinite(v.gpm) || !v.gpm) continue;
        for (const key of [r[5].toLowerCase(), "*"]) { const s = get(PS, key, () => ({ n: 0 })); s.n++; for (const [kk, vv] of Object.entries(v)) s[kk] = (s[kk] || 0) + vv; if (key === "*") { s.sq ||= {}; for (const [kk, vv] of Object.entries(v)) s.sq[kk] = (s.sq[kk] || 0) + vv * vv; s.sd = Object.fromEntries(Object.keys(v).map((kk) => [kk, Math.sqrt(Math.max(1e-9, s.sq[kk] / s.n - (s[kk] / s.n) ** 2))])); } } } }
    // MENA S10 deaths per game from earlier games
    if (seasonOf(x.m.page) === "MPL/MENA/Season 10") { const sa = shortOf(x.m.a), sb = shortOf(x.m.b), pair = [sa, sb].sort().join("~");
      const key = [...mOrder.keys()].find((k) => k.startsWith(pair + "|" + x.g.n + "|") && !mOrder.get(k).used);
      const mg = key && mOrder.get(key);
      if (x.warm) { const dA = MD2.get(sa), dB = MD2.get(sb); if (dA?.n >= 3 && dB?.n >= 3) FEAT.menaDeaths.push([x.base, x.y, dB.d / dB.n - dA.d / dA.n, x.m.date]); }
      if (mg) { mg.used = true; mJoin++; const [kL, kR] = mg.kills, dL = kR, dR = kL; for (const [t, d] of [[mg.L, dL], [mg.R, dR]]) { const s = get(MD2, t, () => ({ n: 0, d: 0 })); s.n++; s.d += d; } } }
    // learn from this game
    const res = (t, won) => get(TF, t, () => []).push(won - lg(t === x.m.a ? x.base : -x.base));
    res(x.m.a, x.y); res(x.m.b, 1 - x.y);
    if (x.g === x.m.games[x.m.games.length - 1] && SPS.has(x.m.id)) { const r0 = (x.m.score[0] > x.m.score[1] ? 1 : 0) - SPS.get(x.m.id); (SR.get(x.m.a) || SR.set(x.m.a, []).get(x.m.a)).push(r0); (SR.get(x.m.b) || SR.set(x.m.b, []).get(x.m.b)).push(-r0); }
    for (const t of [x.m.a, x.m.b]) SG.set(sk(t), (SG.get(sk(t)) || 0) + 1);
    if (five) for (const [L, H, won] of [[LA, x.g.h1, x.y], [LB, x.g.h2, 1 - x.y]]) if (L) for (let i = 0; i < 5; i++) { rwAdd(L[i], tms, won); rwAdd(`${L[i]}|${H[i]}`, tms, won); }
    for (const [L, H, won] of [[LA, x.g.h1, x.y], [LB, x.g.h2, 1 - x.y]]) if (L) for (let i = 0; i < 5; i++) { const pl = get(PL, L[i], () => ({ n: 0, w: 0, intl: 0 })); pl.n++; pl.w += won; if (x.m.kind === "intl") pl.intl++; if (five && H[i]) { const ph = get(PH, `${L[i]}|${H[i]}`, () => ({ n: 0, w: 0 })); ph.n++; ph.w += won; } }
  }
  const fit = (rows) => { let best = { b: 0, ll: -Infinity }; for (let b = -2; b <= 2.0001; b += 0.01) { let ll = 0; for (const [d, y, f] of rows) { const p = lg(d + b * f); ll += Math.log(y ? p : 1 - p); } if (ll > best.ll) best = { b, ll }; } let ll0 = 0; for (const [d, y] of rows) { const p = lg(d); ll0 += Math.log(y ? p : 1 - p); } return { b: Math.round(best.b * 100) / 100, lr: Math.round(2 * (best.ll - ll0) * 10) / 10 }; };
  const brier = (rows, b) => rows.reduce((s, [d, y, f]) => s + (lg(d + b * f) - y) ** 2, 0) / rows.length;
  const out = {};
  for (const [k, rows] of Object.entries(FEAT)) { const nz = rows.filter((r) => r[2] !== 0).length; if (rows.length < 40) { out[k] = { n: rows.length, verdict: "too few games to test" }; continue; }
    const cut = Math.floor(rows.length * 0.7), tr = rows.slice(0, cut), te = rows.slice(cut), all = fit(rows), t = fit(tr), b0 = brier(te, 0), b1 = brier(te, t.b);
    out[k] = { n: rows.length, nonzero: nz, b: all.b, lr: all.lr, test: { n: te.length, b: t.b, brierBase: r3(b0), brierWith: r3(b1), gain: Math.round((b0 - b1) * 10000) / 10000 }, verdict: all.lr > 3.84 && b1 < b0 ? "ADOPT" : all.lr > 3.84 ? "lead: clear in-sample, no held-out gain" : "reject: no clear effect" }; }
  { const parts = ["comfortDelta", "comfortPicks", "expBigStage", "careerWRuncertain", "careerWR", "experience"], byGame = new Map();
    for (const k of parts) { const rows = FEAT[k], cut = Math.floor(rows.length * 0.7), tr = rows.slice(0, cut), sd = Math.sqrt(tr.reduce((a2, r) => a2 + r[2] * r[2], 0) / Math.max(1, tr.length)) || 1, sg = Math.sign(fit(tr).b) || 0; for (const r of rows) { const key2 = r[3] + "|" + r[0]; const e = byGame.get(key2) || byGame.set(key2, [r[0], r[1], 0, r[3]]).get(key2); e[2] += sg * r[2] / sd / parts.length; } }
    const rows = [...byGame.values()], cut = Math.floor(rows.length * 0.7), tr = rows.slice(0, cut), te = rows.slice(cut), all = fit(rows), t = fit(tr), b0 = brier(te, 0), b1 = brier(te, t.b);
    out.contextScore = { n: rows.length, b: all.b, lr: all.lr, test: { n: te.length, b: t.b, brierBase: r3(b0), brierWith: r3(b1), gain: Math.round((b0 - b1) * 10000) / 10000 }, verdict: all.lr > 3.84 && b1 < b0 ? "ADOPT" : all.lr > 3.84 ? "lead: clear in-sample, no held-out gain" : "reject: no clear effect" }; }
  // FIXED SMALL NUDGES (the user wants these signals to count): cost of each at the exact small, capped weight used on the
  // site, on the held-out 30% of games (Brier change; positive = better, negative = worse)
  { const cl = (v, c) => Math.max(-c, Math.min(c, v)), ev2 = (rows, b, cap) => { const cut = Math.floor(rows.length * 0.7), te = rows.slice(cut); let b0 = 0, b1 = 0; for (const [d, y, f] of te) { b0 += (lg(d) - y) ** 2; b1 += (lg(d + cl(b * f, cap)) - y) ** 2; } return { n: te.length, gain: Math.round(((b0 - b1) / te.length) * 100000) / 100000 }; };
    out.nudges = { comfortPicks: { weight: 0.04, cap: 0.12, ...ev2(FEAT.comfortPicks, 0.04, 0.12) }, expBigStage: { weight: 0.05, cap: 0.06, ...ev2(FEAT.expBigStage, 0.05, 0.06) }, archMix: { weight: 0.3, cap: 0.06, ...ev2(FEAT.archMix, 0.3, 0.06) }, archLane: { weight: 0.3, cap: 0.06, ...ev2(FEAT.archLane, 0.3, 0.06) } }; }
  // SWITCH COMBINATIONS (the site's analysis settings) on every past game: winner calls and Brier with experience,
  // archetype and comfort nudges on or off at the site's exact weights and caps
  { const cl = (v, c) => Math.max(-c, Math.min(c, v)), by = (k) => new Map(FEAT[k].map((r) => [r[4], r[2]])), EX = by("expBigStage"), AR = by("archLane"), CF = by("comfortPicks");
    const base = FEAT.expBigStage.map((r) => ({ key: r[4], d: r[0], y: r[1] }));
    const run = (rows, e, a, c) => { let n = 0, right = 0, b = 0; for (const r of rows) { const L = r.d + (e ? cl(0.05 * (EX.get(r.key) || 0), 0.06) : 0) + (a ? cl(0.3 * (AR.get(r.key) || 0), 0.06) : 0) + (c ? cl(0.04 * (CF.get(r.key) || 0), 0.12) : 0), p = lg(L); n++; if ((p >= 0.5) === !!r.y) right++; b += (p - r.y) ** 2; } return { n, winner: r3(right / n), brier: Math.round((b / n) * 100000) / 100000 }; };
    const combos = []; for (const e of [0, 1]) for (const a of [0, 1]) for (const c of [0, 1]) combos.push({ exp: !!e, arch: !!a, comfort: !!c, all: run(base, e, a, c), archGames: run(base.filter((r) => AR.has(r.key)), e, a, c) });
    out.combos = combos; }
  out._joins = { s18Games: s18, s18Joined: joined, menaJoined: mJoin };
  console.log("IDEAS TEST", JSON.stringify(out, null, 1));
  writeJSON(path.join(ROOT, "derived", "mlbb", "ideas-test.json"), { built: new Date().toISOString(), results: out }, true);
}
// COMBINED TEST (run with R7_JSON=<R7 pro drafts file>, private): join R7's pick order to our games by both drafts,
// pool every source, and test the draft-order and series claims raw and after team ratings. Printed only.
if (process.env.R7_JSON) {
  const R7 = JSON.parse(fs.readFileSync(process.env.R7_JSON, "utf8")).games.filter((g) => g.hasDraft), key = (x) => String(x).toLowerCase().replace(/[^a-z]/g, "");
  const wil = (k, n) => { const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), r = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [((c - r) / d * 100).toFixed(1), ((c + r) / d * 100).toFixed(1)]; };
  const set = (hs) => hs.map(key).sort().join(",");
  const ours = new Map(GDD.filter((g) => g[2].length === 5 && g[3].length === 5).map((g) => [set(g[2]) + "|" + set(g[3]), g]));
  const joined = [], r7only = [];
  for (const g of R7) { const pf = g.picksFP.map((p) => p.split(":")[1].split("/")), ps = g.picksSP.map((p) => p.split(":")[1].split("/")), fpSet = set(pf.map((x) => x[0])), spSet = set(ps.map((x) => x[0]));
    const A = ours.get(fpSet + "|" + spSet), B = ours.get(spSet + "|" + fpSet), hit = A || B; const p1 = g.picksFP.find((p) => p.startsWith("P1:")), p10 = g.picksSP.find((p) => p.startsWith("P10:"));
    const rec = { p1role: p1?.split("/")[1] || null, p10role: p10?.split("/")[1] || null, fpWon: g.winner === g.teamFP };
    if (hit) { const ddFP = A ? hit[0] : -hit[0]; joined.push({ ...rec, ddFP, fpWonOurs: A ? !!hit[1] : !hit[1] }); } else r7only.push(rec); }
  console.log("combined: R7 drafted", R7.length, "| joined to our games (ratings known)", joined.length, "| R7-only", r7only.length, "| our drafted games", ours.size, "| union", ours.size + r7only.length);
  const agree = joined.filter((j) => j.fpWon === j.fpWonOurs).length; console.log("  winner agreement on joined games", agree + "/" + joined.length);
  const fit = (rows, feat) => { let best = { b: 0, ll: -Infinity }; for (let b = -0.8; b <= 0.8001; b += 0.01) { let ll = 0; for (const r of rows) { const p = lg(r.ddFP + b * feat(r)); ll += Math.log(r.fpWonOurs ? p : 1 - p); } if (ll > best.ll) best = { b: Math.round(b * 100) / 100, ll }; } let ll0 = 0; for (const r of rows) { const p = lg(r.ddFP); ll0 += Math.log(r.fpWonOurs ? p : 1 - p); } return { b: best.b, lr: Math.round(2 * (best.ll - ll0) * 10) / 10 }; };
  const all = joined.map((j) => ({ role: j.p1role, won: j.fpWonOurs, exp: lg(j.ddFP) })).concat(r7only.map((j) => ({ role: j.p1role, won: j.fpWon, exp: null })));
  const ORD = { note: "First-pick lane: which lane the very first pick of the draft was for, and how often that side won. Pick order from a community draft library joined to our Liquipedia games (winners checked); after ratings = the effect left once both teams' ratings are known.", games: all.length, joined: joined.length, roles: {} };
  for (const role of ["Roam", "Mid", "Jungle", "Gold", "EXP"]) { const rs = all.filter((x) => x.role === role), k = rs.filter((x) => x.won).length, ex = joined.filter((j) => j.p1role === role); const expAvg = ex.length ? (ex.reduce((a, j) => a + lg(j.ddFP), 0) / ex.length * 100).toFixed(1) : "-";
    const ft = fit(joined, (j) => (j.p1role === role ? 1 : 0)); { const ft2 = fit(joined, (j) => (j.p1role === role ? 1 : 0)), ci = wil(k, rs.length).map(Number); ORD.roles[role] = { n: rs.length, k, rate: Math.round(k / rs.length * 1000) / 1000, lo: ci[0] / 100, hi: ci[1] / 100, expected: ex.length ? Math.round(ex.reduce((a, j) => a + lg(j.ddFP), 0) / ex.length * 1000) / 1000 : null, b: ft2.b, lr: ft2.lr }; }
    console.log(`  first pick (P1) ${role}: ${rs.length} games, first-pick side wins ${(k / rs.length * 100).toFixed(1)}% (range ${wil(k, rs.length).join("-")}); ratings expected ${expAvg}%; after ratings logit ${ft.b} LR ${ft.lr}`); }
  for (const role of ["Roam", "Mid", "Jungle", "Gold", "EXP"]) { const rs = joined.concat(r7only).filter((x) => x.p10role === role), k = rs.filter((x) => !(x.fpWonOurs ?? x.fpWon)).length; if (rs.length > 20) console.log(`  last pick (P10) ${role}: ${rs.length} games, second-pick side wins ${(k / rs.length * 100).toFixed(1)}% (range ${wil(k, rs.length).join("-")})`); }
  writeJSON(path.join(path.dirname(path.resolve(process.env.R7_JSON)), "draft-order-summary.json"), ORD); // private: kept next to the R7 file, never in the repo
  // series claims on our full data (every source agrees on results): deciding games and the game after a loss
  let dk = 0, dn = 0, ddSum = 0; for (const g of GDD) { const [dd, y, , , , , score, n, bo] = g; if (!bo || bo < 3) continue; const need = Math.ceil(bo / 2); if (n === 2 * need - 1) { dn++; if (y) dk++; ddSum += lg(dd); } }
  console.log(`  deciding games: ${dn}, side A wins ${(dk / dn * 100).toFixed(1)}%, ratings expected ${(ddSum / dn * 100).toFixed(1)}%`);
  console.log("  momentum (after ratings), all our series games:", JSON.stringify(momFit));
}
// DAMAGE MIX TEST (run with DMG_CSV=<path to the Fandom hero data>): does the side with more physical heroes win more,
// and does that add anything once the team ratings are known? Printed only; nothing is written.
if (process.env.DMG_CSV) {
  const rows = fs.readFileSync(process.env.DMG_CSV, "utf8").split(/\r?\n/).filter(Boolean), head = rows[0].split(","), key = (x) => String(x).toLowerCase().replace(/[^a-z]/g, "");
  const DT = new Map(rows.slice(1).map((r) => { const c = r.split(","); return [key(c[0]), (c[head.indexOf("dmg_type")] || "").replace("Phyiscal", "Physical")]; }));
  const phys = (hs) => hs.filter((h) => DT.get(key(h)) === "Physical").length, known = (hs) => hs.every((h) => DT.has(key(h)));
  const wil = (k, n) => { const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), r = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [((c - r) / d * 100).toFixed(1), ((c + r) / d * 100).toFixed(1)]; };
  const G = GDD.filter(([, , a, b]) => a.length === 5 && b.length === 5 && known(a) && known(b)).map(([dd, y, a, b, date, lgN]) => ({ dd, y, d: phys(a) - phys(b), pa: phys(a), pb: phys(b), date, lgN }));
  const more = (gs) => { let k = 0, n = 0; for (const g of gs) { if (!g.d) continue; n++; if ((g.d > 0) === !!g.y) k++; } return { n, rate: n ? (k / n * 100).toFixed(1) : "-", ci: n ? wil(k, n) : null }; };
  const magic3 = (gs) => { let k = 0, n = 0; for (const g of gs) for (const [p, won] of [[g.pa, g.y], [g.pb, 1 - g.y]]) if (5 - p >= 3) { n++; if (won) k++; } return { n, rate: (k / n * 100).toFixed(1), ci: wil(k, n) }; };
  const fit = (gs, feat) => { let best = { b: 0, ll: -Infinity }; for (let b = -0.5; b <= 0.5001; b += 0.01) { let ll = 0; for (const g of gs) { const p = lg(g.dd + b * feat(g)); ll += Math.log(g.y ? p : 1 - p); } if (ll > best.ll) best = { b: Math.round(b * 100) / 100, ll }; } let ll0 = 0; for (const g of gs) { const p = lg(g.dd); ll0 += Math.log(g.y ? p : 1 - p); } return { b: best.b, lr: Math.round(2 * (best.ll - ll0) * 10) / 10 }; };
  const loss = (gs, b, feat) => gs.reduce((a, g) => { const p = lg(g.dd + b * feat(g)); return a - Math.log(g.y ? p : 1 - p); }, 0) / gs.length;
  const sign = (g) => Math.sign(g.d), lin = (g) => g.d;
  const mix = (gs) => { let n = 0, s2 = 0; for (const g of gs) if (g.d) { n++; s2 += g.d > 0 ? lg(g.dd) : 1 - lg(g.dd); } return n ? (s2 / n * 100).toFixed(1) : "-"; };
  console.log("damage-mix: games with both drafts typed", G.length, "of", GDD.length);
  console.log("  more physical wins:", JSON.stringify(more(G)), "| ratings alone expected the more-physical side to win", mix(G) + "%");
  console.log("  3+ magic/mixed heroes:", JSON.stringify(magic3(G)));
  for (const L of ["MPL MENA", "MCC", "MPL MY", "BetBoom RoL", "MPL PH", "MPL ID", "MTC TR", "MSL TH"]) { const gs = G.filter((g) => g.lgN === L); if (gs.length > 40) console.log("  ", L, JSON.stringify(more(gs)), "ratings expected", mix(gs) + "%"); }
  console.log("  after ratings (sign):", JSON.stringify(fit(G, sign)), "(linear):", JSON.stringify(fit(G, lin)), "| LR > 3.84 = 95%");
  const cut = "2026-06-01", tr = G.filter((g) => g.date < cut), te = G.filter((g) => g.date >= cut), fb = fit(tr, sign);
  console.log("  out of sample: fit before", cut, JSON.stringify(fb), "n", tr.length, "| test n", te.length, "log loss ratings only", loss(te, 0, sign).toFixed(4), "with damage mix", loss(te, fb.b, sign).toFixed(4), "| test more-physical", JSON.stringify(more(te)), "expected", mix(te) + "%");
}
console.log("learned", JSON.stringify(P), `series Brier ${R.brier.toFixed(4)} (latest 30%: ${R.lateBrier.toFixed(4)} on ${R.lateN}) log-loss ${R.ll.toFixed(4)} (cross-region ${r3(R.ibrier)} on ${R.inn}) winner ${(R.acc * 100).toFixed(1)}% (${R.n}); games Brier team-only ${R.gBrier.toFixed(4)} with draft ${R.gBrierDraft.toFixed(4)} (${R.gn})`, "regions", JSON.stringify(Object.fromEntries(Object.entries(RT.regions).map(([k, v]) => [k, r3(v)]))));

// ---------------------------------------------------------------- heroes, players, teams (from all history)
const D = R.D, HERO = [];
// only real heroes: names not on Liquipedia's hero list ("default", "unknown", team tags typed into ban slots) are left out
const LPSET = new Set(Object.keys(readJSON(path.join(MD, "heroes-lp.json"), { heroes: {} }).heroes));
const totalGames = done.reduce((a, m) => a + m.games.length, 0);
const raw = new Map(); // undecayed counts for display
for (const m of done) for (const g of m.games) { for (const [hs, bs, w] of [[g.h1, g.b1, g.w === 1], [g.h2, g.b2, g.w === 2]]) { hs.forEach((x, i) => { const v = raw.get(x) || { n: 0, w: 0, b: 0, roles: {} }; v.n++; if (w) v.w++; v.roles[ROLES[i]] = (v.roles[ROLES[i]] || 0) + 1; if (w) (v.rw ||= {})[ROLES[i]] = (v.rw?.[ROLES[i]] || 0) + 1; raw.set(x, v); }); bs.forEach((x) => { const v = raw.get(x) || { n: 0, w: 0, b: 0, roles: {} }; v.b++; raw.set(x, v); }); } }
const recent = new Map(); for (const m of done.filter((m) => Date.parse(m.date) > now - 150 * DAY)) for (const g of m.games) { for (const [hs, bs, w] of [[g.h1, g.b1, g.w === 1], [g.h2, g.b2, g.w === 2]]) { hs.forEach((x) => { const v = recent.get(x) || { n: 0, w: 0, b: 0 }; v.n++; if (w) v.w++; recent.set(x, v); }); bs.forEach((x) => { const v = recent.get(x) || { n: 0, w: 0, b: 0 }; v.b++; recent.set(x, v); }); } }
const recentGames = done.filter((m) => Date.parse(m.date) > now - 150 * DAY).reduce((a, m) => a + m.games.length, 0) || 1;
for (const [name, v] of raw) {
  if (!name || /^(none|-|tbd)$/i.test(name)) continue; // blank pick slots on a few match pages
  if (LPSET.size && !LPSET.has(name) && (v.n < 3 || !recent.get(name)?.n)) continue; // not a real hero (typo, placeholder or an unclear short form like "gs")
  const d = D.H.get(name) || { n: 0, w: 0, b: 0 }, rc = recent.get(name) || { n: 0, w: 0, b: 0 }, str = logit((d.w + 4) / (d.n + 8));
  const solo = (h) => { const s = D.H.get(h) || { n: 0, w: 0 }; return (s.w + 4) / (s.n + 8); };
  const syn = [...D.PAIR].filter(([k, x]) => k.split("|").includes(name) && x.n >= 3).map(([k, x]) => { const o = k.split("|").find((y) => y !== name), wr = (x.w + 3) / (x.n + 6); return { with: o, n: r1(x.n), wr: r3(wr), lift: r3(wr - (solo(name) + solo(o)) / 2) }; }).sort((a, b) => b.lift - a.lift);
  const cnt = [...D.VS].filter(([k, x]) => k.startsWith(name + ">") && x.n >= 3).map(([k, x]) => ({ vs: k.split(">")[1], n: r1(x.n), wr: r3((x.w + 3) / (x.n + 6)) })).sort((a, b) => b.wr - a.wr);
  const rk = rankedOf(name);
  HERO.push({ id: name, games: v.n, wins: v.w, wr: r3(v.w / Math.max(1, v.n)), bans: v.b, presence: r3((v.n + v.b) / totalGames), recent: { picks: rc.n, wr: rc.n ? r3(rc.w / rc.n) : null, bans: rc.b, presence: r3((rc.n + rc.b) / recentGames) }, strength: r3(str),
    roles: Object.entries(v.roles).sort((a, b) => b[1] - a[1]).map(([r, n]) => ({ r, n, w: v.rw?.[r] || 0 })), combos: syn.slice(0, 6), combosBad: syn.slice(-3).reverse(), counters: cnt.slice(0, 6), counteredBy: cnt.slice(-6).reverse(), ranked: rk ? { wr: rk.winRate, pick: rk.pickRate, ban: rk.banRate, tier: rk.tier } : null });
}
// ---------------------------------------------------------------- HERO TRAITS, early/late, patch
// Traits from Liquipedia's hero pages (role, specialties, crowd control counted from the skill text, base toughness);
// early and late from pro results: the hero's record in games under 14 minutes vs 18+ minutes (pulled toward 50%).
const LP = readJSON(path.join(MD, "heroes-lp.json"), { heroes: {}, patches: [] });
const secs = (x) => { const [a, b] = String(x || "").split(":").map(Number); return a * 60 + (b || 0); };
const sl = new Map(); // hero -> {s:[w,n], l:[w,n]}
for (const m of done) for (const g of m.games) { const L = secs(g.len); if (!L) continue; const k = L < 14 * 60 ? "s" : L >= 18 * 60 ? "l" : null; if (!k) continue;
  for (const [hs, w] of [[g.h1, g.w === 1], [g.h2, g.w === 2]]) for (const h of hs) { const v = sl.get(h) || { s: [0, 0], l: [0, 0] }; v[k][0] += w ? 1 : 0; v[k][1]++; sl.set(h, v); } }
const shr = (w, n, k = 8) => (w + k / 2) / (n + k);
const ROLE_T = { Tank: { tank: 1, cc: 0.35, dmg: 0.15, engage: 0.5, sustain: 0.3 }, Fighter: { tank: 0.6, dmg: 0.6, engage: 0.4, sustain: 0.35 }, Assassin: { burst: 0.7, dmg: 0.75, engage: 0.5, tank: 0.1 }, Mage: { burst: 0.55, dmg: 0.85, cc: 0.2, tank: 0.1 }, Marksman: { dmg: 1, push: 0.45, tank: 0.1, late: 0.15 }, Support: { sustain: 0.8, cc: 0.25, tank: 0.35, dmg: 0.25 } };
const SPEC_T = { "Crowd Control": { cc: 0.45 }, Control: { cc: 0.35 }, Initiator: { engage: 0.5, cc: 0.2 }, Charge: { engage: 0.4 }, Chase: { engage: 0.35, burst: 0.1 }, Burst: { burst: 0.45 }, Finisher: { burst: 0.35 }, Reap: { burst: 0.25, dmg: 0.15 }, Damage: { dmg: 0.25 }, "Magic Damage": { dmg: 0.2 }, "Mixed Damage": { dmg: 0.2 }, Push: { push: 0.6 }, Poke: { dmg: 0.15, push: 0.15 }, Regen: { sustain: 0.45, tank: 0.1 }, Guard: { sustain: 0.35, tank: 0.2 }, Support: { sustain: 0.35 } };
const TRAITS = ["cc", "burst", "tank", "dmg", "push", "engage", "sustain", "early", "late"];
function traitsOf(id) {
  const lp = LP.heroes[id] || LP.heroes[id.replace(/ & /g, " and ")] || null, t = Object.fromEntries(TRAITS.map((k) => [k, 0]));
  if (lp) { for (const [k, v] of Object.entries(ROLE_T[lp.role] || {})) t[k] += v; for (const [k, v] of Object.entries(ROLE_T[lp.role2] || {})) t[k] += v * 0.4; for (const sp of lp.spec) for (const [k, v] of Object.entries(SPEC_T[sp] || {})) t[k] += v;
    const c = lp.cc || {}, hard = (c.stun || 0) + (c.airborne || 0) + (c.knockback || 0) + (c.suppress || 0) * 1.5 + (c.immobilize || 0) + (c.taunt || 0) + (c.freeze || 0) + (c.petrify || 0) + (c.silence || 0) * 0.7 + (c.pull || 0) + (c.charm || 0); t.cc += Math.min(0.8, hard * 0.2 + (c.slow || 0) * 0.05); }
  const v = sl.get(id); if (v) { const ws = shr(...v.s), wl = shr(...v.l); t.early += Math.max(0, (ws - wl) * 4); t.late += Math.max(0, (wl - ws) * 4); }
  for (const k of TRAITS) t[k] = Math.round(Math.min(1.5, t[k]) * 100) / 100;
  return { t, lp, sl: v ? { short: v.s, long: v.l } : null };
}
// patches not on Liquipedia yet (config/mlbb-patches.json); Liquipedia's own entry wins once it exists
supplementPatches(LP.patches);
for (const p of MANUALP) if (!LP.patches.some((x) => x.patch === p.patch)) LP.patches.push({ patch: p.patch, release: p.release, changes: p.changes, manual: true });
LP.patches.sort((a, b) => (a.release || "").localeCompare(b.release || ""));
const lastPatch = [...LP.patches].reverse().find((p) => Date.parse(p.release) <= now) || null;
const patchHist = (id) => LP.patches.flatMap((p) => p.changes.filter((c) => c.hero === id && !COSMETIC.has(`${p.patch}|${c.hero}`)).map((c) => ({ patch: p.patch, release: p.release, type: c.type }))).slice(-4).reverse();
for (const h of HERO) { const x = traitsOf(h.id); h.traits = x.t; h.lp = x.lp ? { role: x.lp.role, role2: x.lp.role2, lane: x.lp.lane, spec: x.lp.spec, cc: x.lp.cc } : null; h.shortLong = x.sl; h.patches = patchHist(h.id);
  const since = lastPatch ? done.filter((m) => m.date >= lastPatch.release) : []; let pn = 0, pw = 0, pb = 0; for (const m of since) for (const g of m.games) { if (g.h1.includes(h.id)) { pn++; if (g.w === 1) pw++; } if (g.h2.includes(h.id)) { pn++; if (g.w === 2) pw++; } if (g.b1.includes(h.id) || g.b2.includes(h.id)) pb++; }
  h.thisPatch = lastPatch ? { patch: lastPatch.patch, picks: pn, wins: pw, bans: pb } : null; }
// TIMING CURVE: each hero's pro record in games under 14 minutes vs 18+ minutes (pulled toward 50%); the gap is its
// tempo (positive = early hero). Best lane for heroes played in more than one lane. Heroes changed in the last 90 days
// are flagged until they have 20 pro games since their own latest change, since their old record may not hold.
const TC = new Map(); for (const m of done) { if (!(Date.parse(m.date) > now - 365 * DAY)) continue; /* also skips matches without a date */ for (const g of m.games) { const L = secs(g.len); if (!L) continue; const k = L < 13 * 60 ? "s" : L >= 18 * 60 ? "l" : null; if (!k) continue;
  for (const [hs, w] of [[g.h1, g.w === 1], [g.h2, g.w === 2]]) for (const x of hs) { const v = TC.get(x) || { s: [0, 0], l: [0, 0] }; v[k][1]++; if (w) v[k][0]++; TC.set(x, v); } } }
for (const h of HERO) {
  const tc = TC.get(h.id); if (tc && tc.s[1] >= 10 && tc.l[1] >= 10) { const s = shr(tc.s[0], tc.s[1], 10), l = shr(tc.l[0], tc.l[1], 10); h.timing = { short: r3(s), long: r3(l), ns: tc.s[1], nl: tc.l[1], tempo: r3(s - l), label: s - l >= 0.08 ? "Early-game hero" : l - s >= 0.08 ? "Late-game hero" : "Even across game length" }; }
  const lanes = h.roles.filter((r) => r.n >= 15).map((r) => ({ r: r.r, n: r.n, w: r.w, wr: r3((r.w + 5) / (r.n + 10)) }));
  h.bestLane = lanes.length > 1 ? lanes.sort((a, b) => b.wr - a.wr) : null;
  const ch = h.patches?.find((p) => { const t = Date.parse(p.release); return t <= now && t > now - 90 * DAY; });
  h.sinceChange = ch ? { patch: ch.patch, type: ch.type, picks: done.filter((m) => Date.parse(m.date) >= Date.parse(ch.release)).reduce((s, m) => s + m.games.filter((g) => g.h1.includes(h.id) || g.h2.includes(h.id)).length, 0) } : null;
  h.untested = !!h.sinceChange && h.sinceChange.picks < 20; /* same 20-game line as the patch tracker */
}
const TR = Object.fromEntries(HERO.map((h) => [h.id, h.traits]));
// flex picks: share of pro games in each lane; ratings 0-10 (rank among heroes) from our traits (Teamfight, Pick-off, Objectives, Early-mid,
// Late, Damage, Survival, Push, Crowd control); ranked trend (none at present: mlbb.io gives no week-on-week change).
for (const h of HERO) { const tot = h.roles.reduce((a, r) => a + r.n, 0) || 1; h.laneSplit = h.roles.map((r) => ({ r: r.r, share: r3(r.n / tot) })); h.flex = h.laneSplit.length > 1 && h.laneSplit[1].share >= 0.25;
  const t = h.traits, sc = (x) => x;
  h.ratings = { Teamfight: sc((t.cc + t.tank * 0.6 + t.dmg * 0.4) / 1.4), "Pick-off": sc((t.burst + t.engage) / 1.3), Objectives: sc((t.push + t.dmg * 0.5 + t.tank * 0.3) / 1.0), "Early-mid": sc(0.5 + t.early - t.late * 0.5), Late: sc(0.4 + t.late - t.early * 0.4 + (h.lp?.role === "Marksman" ? 0.2 : 0)), Damage: sc(t.dmg / 1.1), Survival: sc((t.tank + t.sustain * 0.6) / 1.1), Push: sc(t.push / 0.8), "Crowd control": sc(t.cc / 1.1) };
  // timing scores from real pro results when there are enough games (40+ short and 40+ long); the kit description otherwise
  if (h.timing && h.timing.ns >= 40 && h.timing.nl >= 40) h.ratingsTiming = "games";
  if (h.ranked) h.rankedTrend = rankedOf(h.id)?.winRateDelta ?? null; }
// ranked (all players) counters from mlbb.io, a background layer kept apart from the pro numbers
{ const RC = readJSON(path.join(MD, "ranked-counters.json"), { heroes: {} }), key = (x) => String(x).toLowerCase().replace(/[^a-z]/g, "");
  const ids = new Map(HERO.map((h) => [key(h.id), h.id])), byKey = new Map(Object.values(RC.heroes).map((v) => [key(v.name), v]));
  for (const h of HERO) { const v = byKey.get(key(h.id)); if (v) h.rankedCounters = { by: v.by.map((x) => ({ h: ids.get(key(x.h)) || x.h, adv: x.adv })), into: v.into.map((x) => ids.get(key(x)) || x), at: v.fetched?.slice(0, 10) }; } }
// ratings as a rank among all heroes (0 = lowest, 10 = highest), so each scale spreads out
for (const k of Object.keys(HERO[0]?.ratings || {})) { const xs = HERO.map((h) => h.ratings[k]).sort((x, y) => x - y), n = xs.length - 1 || 1; for (const h of HERO) { const lo = xs.indexOf(h.ratings[k]), hi = xs.lastIndexOf(h.ratings[k]); h.ratings[k] = Math.round(((lo + hi) / 2 / n) * 100) / 10; } }
// Early-mid and Late for heroes with enough games: their rank among those heroes by real short-game and long-game win rate
{ const TH = HERO.filter((h) => h.ratingsTiming === "games"); for (const [k, f2] of [["Early-mid", "short"], ["Late", "long"]]) { const xs = TH.map((h) => h.timing[f2]).sort((x, y) => x - y), n = xs.length - 1 || 1; for (const h of TH) { const lo = xs.indexOf(h.timing[f2]), hi = xs.lastIndexOf(h.timing[f2]); h.ratings[k] = Math.round(((lo + hi) / 2 / n) * 100) / 10; } } }
// a lineup's profile: sum of its heroes' traits (5 heroes); the pro average lineup is the reference
const profileOf = (hs) => { const p = Object.fromEntries(TRAITS.map((k) => [k, 0])); for (const h of hs) for (const k of TRAITS) p[k] += TR[h]?.[k] || 0; return p; };
const avgLineup = (() => { const acc = Object.fromEntries(TRAITS.map((k) => [k, 0])); let n = 0; for (const m of done.slice(-600)) for (const g of m.games) for (const hs of [g.h1, g.h2]) { const p = profileOf(hs); for (const k of TRAITS) acc[k] += p[k]; n++; } for (const k of TRAITS) acc[k] = Math.round((acc[k] / Math.max(1, n)) * 100) / 100; return acc; })();
HERO.sort((a, b) => b.recent.presence - a.recent.presence);
const tier = (h) => (h.recent.presence >= 0.4 ? "S" : h.recent.presence >= 0.2 ? "A" : h.recent.presence >= 0.08 ? "B" : "C");
HERO.forEach((h) => (h.tier = tier(h)));

// players: hero by role from each game's pick order and that season's roster
// DATA FIX (bs2-m05 audit: Tenacity's Songjinwoo and Lordguyz had two player ids each): a roster entry whose Liquipedia page
// "does not exist" uses the real page when another season's roster links the same name to an existing page
const REALPAGE = new Set(); for (const r of Object.values(ROST)) for (const list of Object.values(r || {})) for (const x of list || []) if (x.page && !/does not exist/i.test(x.page)) REALPAGE.add(x.page);
const pageOf = (x) => { if (!x.page || !/does not exist/i.test(x.page)) return x.page; const bare = x.page.replace(/\s*\(page does not exist\)\s*$/i, ""); return REALPAGE.has(bare) ? bare : x.page; };
const PL = new Map();
for (const m of done) for (const g of m.games) for (const [team, hs, won] of [[m.a, g.h1, g.w === 1], [m.b, g.h2, g.w === 2]]) {
  const ro = rosterFor(team, m.page); if (!ro.length) continue;
  hs.forEach((hero, i) => { const pl = ro.find((x) => x.role === ROLES[i]); if (!pl) return; const al = palias(pl.page) || palias(pl.player), pg0 = pageOf(pl), k = al || pg0 || pl.player; let s = PL.get(k);
    if (!s) PL.set(k, (s = { id: safe(k), page: pg0 && !/does not exist/.test(pg0) ? pg0 : null, name: al || pl.player, role: pl.role, teams: {}, heroes: {}, games: 0, wins: 0, mvp: 0, last: null }));
    s.games++; if (won) s.wins++; s.teams[team] = (s.teams[team] || 0) + 1; s.team = team; s.role = pl.role; s.last = m.date;
    const hh = (s.heroes[hero] ||= { n: 0, w: 0 }); hh.n++; if (won) hh.w++; });
}
for (const m of done) if (m.mvp) { const s = [...PL.values()].find((x) => x.name.toLowerCase() === m.mvp.toLowerCase() && x.teams[m.a] + x.teams[m.b] > 0) || [...PL.values()].find((x) => x.name.toLowerCase() === m.mvp.toLowerCase()); if (s) s.mvp++; }
// official league stats (MPL PH Data tab, MPL ID Statistics tab): matched by name, letters and digits only
const nk = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const OFF = fs.readdirSync(MD).filter((f) => f.startsWith("official-")).map((f) => readJSON(path.join(MD, f)));
const offPlayer = new Map(), abbr = {};
for (const o of OFF) { const pools = Object.fromEntries(Object.entries(o.pools || {}).map(([k, v]) => [nk(k), v])); for (const p of o.players) offPlayer.set(nk(p.player), { ...p, league: o.league, season: o.season, pool: pools[nk(p.player)]?.slice(0, 12) || null }); }
// player archetype: his role plus what his heroes bring, his pool depth and (where published) his KDA profile
function playerArch(s) {
  const tot = Object.values(s.heroes).reduce((a, v) => a + v.n, 0) || 1, p = Object.fromEntries(TRAITS.map((k) => [k, 0]));
  for (const [h, v] of Object.entries(s.heroes)) for (const k of TRAITS) p[k] += (TR[h]?.[k] || 0) * v.n / tot;
  const A = { EXP: p.tank > 0.75 ? "Tank EXP laner" : p.push > 0.35 ? "Split-push EXP laner" : "Fighter EXP laner", Jungle: p.burst > 0.7 ? "Assassin jungler" : p.tank > 0.55 ? "Tank / fighter jungler" : "Carry jungler", Mid: p.cc > 0.55 ? "Control mage" : p.burst > 0.6 ? "Burst mage" : "Utility mid", Gold: p.late > 0.15 ? "Hypercarry marksman" : p.burst > 0.45 ? "Burst gold laner" : p.tank > 0.4 ? "Fighter gold laner" : "Damage marksman", Roam: p.tank > 0.8 && p.cc > 0.6 ? "Engage roamer" : p.sustain > 0.55 ? "Support roamer" : p.burst > 0.5 ? "Assassin roamer" : "Flex roamer" };
  const out = [A[s.role] || "Flex"]; const pool = Object.values(s.heroes).filter((v) => v.n >= 2).length, top = Math.max(...Object.values(s.heroes).map((v) => v.n)) / tot;
  if (pool >= 10) out.push("Deep hero pool"); else if (top >= 0.3 && tot >= 10) out.push("Specialist");
  return { labels: out, profile: Object.fromEntries(TRAITS.map((k) => [k, Math.round(p[k] * 100) / 100])) };
}
// per-game shares from the official MPL PH match pages (derived file; raw data kept private)
// Season 18 per-player numbers (MPL ID, PH, MY) derived from the MLBBHub scoreboard snapshot, with the real player in each game
const S18 = new Map(["s18-players.json", "mena-s10-players.json"].flatMap((f) => Object.values(readJSON(path.join(MD, f), { players: {} }).players)).map((p) => [nk(p.player), { ...p, heroes: p.heroes.slice(0, 12).map((h) => ({ h: h.h, n: h.n, w: h.w, wr: Math.round((h.w / h.n) * 1000) / 1000 })) }]));
// name matching for the Season 18 numbers: exact, then with repeated letters collapsed ("Morenooo" = "Moreno"), then a
// prefix of 3+ letters ("NETS" = "Netskie") only when the team also agrees (initials or a shared word)
const collapse = (x) => nk(x).replace(/(.)\1+/g, "$1"), S18C = new Map(); for (const p of S18.values()) { const c = collapse(p.player); (S18C.get(c) || S18C.set(c, []).get(c)).push(p); }
const teamWords = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean), initials = (t) => teamWords(t).map((w) => w[0]).join("");
const sameTeam = (a, b) => { const A = teamWords(a), B = teamWords(b), ia = initials(a), ib = initials(b), ja = A.join(""), jb = B.join(""); return A.some((w) => w.length > 2 && B.includes(w)) || ja.startsWith(jb) || jb.startsWith(ja) || ia === jb || ib === ja || ia.startsWith(jb) || ib.startsWith(ja); };
const KHL = readJSON(path.join(MD, "kh-s11-leaders.json"), { players: {} }).players; // MPL KH S11 season top-10 leaderboards (official league page)
const s18Of = (name, team) => { const e = S18.get(nk(name)); if (e) return e; const c = collapse(name), list = S18C.get(c) || [];
  if (list.length === 1) return list[0]; if (list.length > 1) return list.find((p) => sameTeam(p.team, team)) || null;
  if (c.length >= 3) { const hits = [...S18.values()].filter((p) => { const q = collapse(p.player); return q.length >= 3 && (q.startsWith(c) || c.startsWith(q)) && sameTeam(p.team, team); }); if (hits.length === 1) return hits[0]; }
  return null; };
const SH = new Map(Object.values(readJSON(path.join(MD, "shares-ph-s18.json"), { players: {} }).players).map((p) => [nk(p.player), p]));
const playersOut = [...PL.values()].map((s) => ({ page: s.page, arch: playerArch(s), official: offPlayer.get(nk(s.name)) || null, shares: SH.get(nk(s.name)) || null, s18: s18Of(s.name, s.team), leaders: (KHL[nk(s.name)] || Object.values(KHL).find((x) => collapse(x.player) === collapse(s.name)))?.ranks || null, id: s.id, name: s.name, role: s.role, team: s.team, games: s.games, wr: r3(s.wins / s.games), mvp: s.mvp, last: s.last,
  pool: Object.entries(s.heroes).map(([h, v]) => ({ h, n: v.n, wr: r3(v.w / v.n) })).sort((a, b) => b.n - a.n).slice(0, 12),
  signature: Object.entries(s.heroes).filter(([, v]) => v.n >= 4).map(([h, v]) => ({ h, n: v.n, wr: r3(v.w / v.n), score: (v.w + 2) / (v.n + 4) * Math.log(1 + v.n) })).sort((a, b) => b.score - a.score).slice(0, 3).map(({ score, ...x }) => x),
  teams: Object.entries(s.teams).map(([t, n]) => ({ t, n })) })).sort((a, b) => b.games - a.games);

// teams: profile from recent games (last 150 days, else all)
const teamGames = (name) => { const ms = done.filter((m) => m.a === name || m.b === name); const rec = ms.filter((m) => Date.parse(m.date) > now - 150 * DAY); return rec.length >= 3 ? rec : ms.slice(-12); };
const ARCH_T = (p, tempo) => { const r = (k) => p[k] / (avgLineup[k] || 1), out = [];
  if (r("early") > 1.25 || (tempo.short > 0.4)) out.push("Early aggression"); if (r("late") > 1.25 || tempo.long > 0.45) out.push("Late-game scaling");
  if (r("cc") > 1.12) out.push("Teamfight CC"); if (r("burst") > 1.12 && r("engage") > 1.05) out.push("Pick-off / burst"); if (r("push") > 1.2) out.push("Split push / objectives");
  if (r("tank") > 1.12) out.push("Frontline heavy"); if (r("sustain") > 1.2) out.push("Sustain"); return out.length ? out.slice(0, 3) : ["Balanced"]; };
function profile(name) {
  const ms = teamGames(name), picks = {}, bansFor = {}, bansVs = {}; let blue = [0, 0], red = [0, 0], early = [0, 0], late = [0, 0], g = 0;
  const secs = (s) => { const [a, b] = String(s || "").split(":").map(Number); return a * 60 + (b || 0); };
  for (const m of ms) for (const x of m.games) { const one = m.a === name, mine = one ? x.h1 : x.h2, myB = one ? x.b1 : x.b2, opB = one ? x.b2 : x.b1, won = (x.w === 1) === one, side = one ? x.side1 : x.side1 === "blue" ? "red" : x.side1 === "red" ? "blue" : null; g++;
    mine.forEach((h, i) => { const k = `${ROLES[i]}:${h}`; const v = (picks[k] ||= { role: ROLES[i], h, n: 0, w: 0 }); v.n++; if (won) v.w++; });
    myB.forEach((h) => (bansFor[h] = (bansFor[h] || 0) + 1)); opB.forEach((h) => (bansVs[h] = (bansVs[h] || 0) + 1));
    if (side === "blue") { blue[0] += won; blue[1]++; } else if (side === "red") { red[0] += won; red[1]++; }
    const L = secs(x.len); if (L) { if (L < 14 * 60) { early[0] += won; early[1]++; } else if (L >= 18 * 60) { late[0] += won; late[1]++; } } }
  const comfort = Object.values(picks).filter((v) => v.n >= 2).map((v) => ({ ...v, wr: r3(v.w / v.n), share: r3(v.n / g) })).sort((a, b) => b.n - a.n);
  const top = (o, k = 6) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k).map(([h, n]) => ({ h, n, share: r3(n / g) }));
  // their average draft profile and tempo (share of short and long games) -> team archetype
  const dp = Object.fromEntries(TRAITS.map((k) => [k, 0])); let dn = 0, sh = 0, lo = 0, lenSum = 0, lenN = 0;
  for (const m of ms) for (const x of m.games) { const mine = m.a === name ? x.h1 : x.h2, p = profileOf(mine); for (const k of TRAITS) dp[k] += p[k]; dn++; const L = secs(x.len); if (L) { lenSum += L; lenN++; if (L < 14 * 60) sh++; else if (L >= 18 * 60) lo++; } }
  for (const k of TRAITS) dp[k] = Math.round((dp[k] / Math.max(1, dn)) * 100) / 100;
  const tempo = { short: lenN ? sh / lenN : 0, long: lenN ? lo / lenN : 0, avgMin: lenN ? Math.round((lenSum / lenN / 60) * 10) / 10 : null };
  // SCOUTING EXTRAS
  const maps = {}, stage = {}, firstBans = {}, phase1 = {};
  for (const m of ms) { const sk = /Playoff|Knockout|Final/i.test(m.stage) ? "Playoffs" : m.kind === "intl" ? "International" : "Regular season"; const one = m.a === name;
    for (const x of m.games) { const won = (x.w === 1) === one; if (x.map) { const v = (maps[x.map.trim()] ||= [0, 0]); v[1]++; if (won) v[0]++; } const st2 = (stage[sk] ||= [0, 0]); st2[1]++; if (won) st2[0]++;
      const myB = one ? x.b1 : x.b2; if (myB[0]) firstBans[myB[0]] = (firstBans[myB[0]] || 0) + 1; myB.slice(0, 3).forEach((h) => (phase1[h] = (phase1[h] || 0) + 1)); } }
  const topN = (o, k = 5) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k).map(([h, n]) => ({ h, n }));
  const reg = ms.filter((m) => !/Playoff|Knockout|Final/i.test(m.stage) && m.kind !== "intl").sort((a, b) => (a.date || "").localeCompare(b.date || "")), lastPage = reg.at(-1)?.page;
  const season = reg.filter((m) => m.page === lastPage), half = Math.ceil(season.length / 2), halves = { first: [0, 0], second: [0, 0] };
  season.forEach((m, i) => { const one = m.a === name, v = i < half ? halves.first : halves.second; for (const x of m.games) { v[1]++; if ((x.w === 1) === one) v[0]++; } });
  return { halves: season.length >= 4 ? halves : null, maps, stages: stage, firstBan: topN(firstBans), phase1Bans: topN(phase1), games: g, draft: dp, tempo, archetype: ARCH_T(dp, tempo), comfort: comfort.slice(0, 15), bansTheyMake: top(bansFor), bansAgainstThem: top(bansVs), side: { blue: blue[1] ? { w: blue[0], n: blue[1] } : null, red: red[1] ? { w: red[0], n: red[1] } : null }, early: { w: early[0], n: early[1] }, late: { w: late[0], n: late[1] } };
}
// coaching staff (head coach, coaches, analysts) from the Staff tab of the newest season page that lists the team
const STAFF = {}; // page -> team (lower case) -> list
for (const f of fs.readdirSync(path.join(MD, "rosters"))) { const r = readJSON(path.join(MD, "rosters", f)); if (!r?.staff) continue; const by = (STAFF[r.page] ||= {}); for (const [t, list] of Object.entries(r.staff)) if (list.length) by[canon(t).toLowerCase()] = list; }
const staffFor = (name) => { const k = name.toLowerCase(), ms = [...done].reverse().filter((m) => m.a === name || m.b === name);
  for (const m of ms) for (const [pg, by] of Object.entries(STAFF)) if (by[k] && String(m.page || "").replace(/_/g, " ").startsWith(pg)) return { page: pg, list: by[k].map((x) => ({ name: x.name, role: x.role })) };
  return null; };
// signature hero effect: team record with vs without its most-played hero (shrunk), for "if it is banned"
function sigEffect(name, prof) {
  const top = prof.comfort[0]; if (!top) return null; const ms = teamGames(name); let wi = [0, 0], wo = [0, 0];
  for (const m of ms) for (const x of m.games) { const one = m.a === name, mine = one ? x.h1 : x.h2, won = (x.w === 1) === one; if (mine[ROLES.indexOf(top.role)] === top.h) { wi[0] += won; wi[1]++; } else { wo[0] += won; wo[1]++; } }
  return { hero: top.h, role: top.role, with: wi, without: wo, delta: r3((wi[0] + 2) / (wi[1] + 4) - (wo[0] + 2) / (wo[1] + 4)) };
}

// official team totals, matched through the players' teams (the sites use abbreviations like TLPH)
for (const p of playersOut) if (p.official) { const k = `${p.official.league}|${p.official.team}`; (abbr[k] ||= {})[p.team] = (abbr[k][p.team] || 0) + 1; }
const OFFNAME = { "MPL PH|ONIC": "ONIC Philippines", "MPL ID|BTR": "Bigetron by Vitality", "MPL ID|EVOS": "EVOS", "MPL ID|RRQ": "RRQ Hoshi", "MPL ID|ONIC": "ONIC", "MPL ID|AE": "Alter Ego", "MPL ID|GEEK": "Geek Fam ID", "MPL ID|DEWA": "Dewa United Esports", "MPL ID|TLID": "Team Liquid ID", "MPL ID|NAVI": "Natus Vincere" };
const OFFTEAMS = new Set(done.flatMap((m) => [m.a, m.b]));
const offTeam = new Map(); for (const o of OFF) for (const t of o.teams) { const fixed = OFFNAME[`${o.league}|${String(t.team).split(" ")[0]}`]; if (fixed && OFFTEAMS.has(fixed)) { offTeam.set(fixed, { ...t, league: o.league, season: o.season, fetched: o.fetched }); continue; } const cands = abbr[`${o.league}|${t.team}`]; const name = cands ? Object.entries(cands).sort((a, b) => b[1] - a[1])[0][0] : [...new Set(done.map((m) => m.a))].find((n) => nk(n) === nk(t.team)); if (name) offTeam.set(name, { ...t, league: o.league, season: o.season, fetched: o.fetched }); }
// games and minutes behind each official total (season games up to the day it was read, playoffs included)
for (const [name, o] of offTeam) { let g = 0, sc = 0; for (const m of done) if ((m.a === name || m.b === name) && m.league === o.league && String(m.page).includes(`Season ${o.season}`) && !(Date.parse(m.date) > Date.parse(o.fetched))) for (const x of m.games) { g++; const [a, b] = String(x.len || "").split(":").map(Number); sc += a ? a * 60 + (b || 0) : 0; } o.games = g; o.minutes = Math.round(sc / 60); }
// single-game logit for a over b from the team rating, already pulled toward 50% by how unsure we are of the two teams
const pairD = (a, b) => RT.pair(a, b).d;
const ratingOf = (name) => RT.mean(name) ?? 0;
for (const [n, t] of R.T) t.hist = (RT.hist.get(n) || []).map(([d, v]) => [d, v - RT.mid]); // rating after each series, for the learning page
// M8: a team that has never played a team from another region is rated only inside its own league
const LOWCONF = "less sure: no games against other regions in our match list";
// M8 (World Championship, cross-region): every chance is labelled low confidence (decide-mlbb.json m8Note: the M8 title
// chances moved by up to 27 points between two reasonable settings, and international picks hit about 61% in the back-test)
const M8LOW = (() => { const q = MODELCHECK.sameSeries, i = q.newerInternational.after, a = q.newer.after, dn = a.n - i.n; return `Low confidence: M8 World Championship. Teams from different regions rarely meet. Counting every series, not only 65%+ picks, our back-test since Oct 16 called ${Math.round(i.hit * 100)}% of ${i.n} international series, against ${Math.round((100 * (a.hit * a.n - i.hit * i.n)) / Math.max(1, dn))}% of ${dn} in domestic leagues.`; })();
// DATA FIX (bs2-m05 audit: MCT SEA and M8 pages list no lineups): a team's roster comes from its newest match page that has
// one, then from the owner-supplied fives (data/mlbb/rosters-supplied.json)
const SUPR = readJSON(path.join(MD, "rosters-supplied.json"), { teams: {} }).teams;
const rosterOfTeam = (name, page) => { const r0 = rosterFor(name, page); if (r0.length) return r0; for (const m of [...done].reverse()) if ((m.a === name || m.b === name) && m.page !== page) { const r = rosterFor(name, m.page); if (r.length) return r; }
  const k = Object.keys(SUPR).find((x) => x.toLowerCase() === name.toLowerCase()); return k ? SUPR[k].starters.filter((p) => p.role).map((p) => ({ player: p.player, page: p.page || null, role: p.role, sub: false })) : []; };
const teamsOut = [...R.T.values()].filter((t) => t.n >= 3).map((t) => { const prof = profile(t.name); const lastM = [...done].reverse().find((m) => m.a === t.name || m.b === t.name);
  return { id: safe(t.name), name: t.name, region: t.region, rating: r3(ratingOf(t.name)), elo: Math.round(1500 + ratingOf(t.name) * 173.7), series: [t.w, t.l], games: [t.gw, t.gl], crossGames: t.xg || 0, lowConf: t.xg ? null : LOWCONF, last: lastM?.date || null, league: lastM?.league || null, staff: staffFor(t.name), official: offTeam.get(t.name) || null, roster: rosterOfTeam(t.name, lastM?.page || "").map((x) => { const pk = palias(x.page) || palias(x.player) || pageOf(x) || x.player, pl = PL.get(pk); return { player: x.player, role: x.role, id: safe(pk), pool: pl ? Object.entries(pl.heroes).map(([h, v]) => ({ h, n: v.n, wr: r3(v.w / v.n) })).sort((a, b) => b.n - a.n).slice(0, 6) : [] }; }), profile: prof, signature: sigEffect(t.name, prof) }; })
  .sort((a, b) => b.rating - a.rating);
// RELATIVE ARCHETYPES: a team's labels are the traits where it stands out from other teams (z-score 0.75+ among teams
// with 10+ recent games); tempo uses its share of short and long games.
{
  const pool = teamsOut.filter((t) => t.profile.games >= 10), feats = { early: (t) => t.profile.draft.early + t.profile.tempo.short, late: (t) => t.profile.draft.late + t.profile.tempo.long, cc: (t) => t.profile.draft.cc, burst: (t) => t.profile.draft.burst + t.profile.draft.engage * 0.5, push: (t) => t.profile.draft.push, tank: (t) => t.profile.draft.tank, sustain: (t) => t.profile.draft.sustain };
  const LBL = { early: "Early aggression", late: "Late-game scaling", cc: "Teamfight CC", burst: "Pick-off / burst", push: "Split push / objectives", tank: "Frontline heavy", sustain: "Sustain" };
  const stat = Object.fromEntries(Object.entries(feats).map(([k, fn]) => { const v = pool.map(fn), m = v.reduce((a, x) => a + x, 0) / v.length, sd = Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / v.length) || 1; return [k, { m, sd }]; }));
  for (const t of teamsOut) { const z = Object.entries(feats).map(([k, fn]) => [k, (fn(t) - stat[k].m) / stat[k].sd]).sort((a, b) => b[1] - a[1]);
    t.profile.archetype = t.profile.games < 10 ? ["Not enough games yet"] : z.filter(([, v]) => v >= 0.75).slice(0, 3).map(([k]) => LBL[k]); if (!t.profile.archetype.length) t.profile.archetype = ["Balanced"];
    t.profile.traitZ = Object.fromEntries(z.map(([k, v]) => [k, Math.round(v * 100) / 100])); }
}
for (const t of teamsOut) writeJSON(path.join(OUT, "teams", `${t.id}.json`), { ...t, matches: done.filter((m) => m.a === t.name || m.b === t.name).slice(-30).reverse().map((m) => ({ date: m.date, league: m.league, stage: m.stage, opp: m.a === t.name ? m.b : m.a, score: m.a === t.name ? m.score : [m.score[1], m.score[0]] })) });
writeJSON(path.join(OUT, "teams.json"), teamsOut.map(({ profile, matches, ...t }) => ({ ...t, comfort: profile.comfort.slice(0, 3) })));
{
  const byRole = {}; for (const p of playersOut.filter((x) => x.games >= 15)) (byRole[p.role] ||= []).push(p.pool.filter((h) => h.n >= 2).length / Math.sqrt(p.games)); /* pool size for the games played, so long careers do not win by default */
  const below = (arr, x) => arr.filter((v) => v < x).length / arr.length, atMost = (arr, x) => arr.filter((v) => v <= x).length / arr.length;
  for (const p of playersOut) { p.arch.labels = p.arch.labels.filter((l) => l !== "Deep hero pool" && l !== "Specialist"); const arr = byRole[p.role] || [], n = p.pool.filter((h) => h.n >= 2).length / Math.sqrt(Math.max(1, p.games));
    if (p.games >= 15 && arr.length >= 8) { const srt = [...arr].sort((a, b) => a - b), pc = (x) => srt[Math.floor(x * (srt.length - 1))], med = pc(0.5); if (n >= pc(0.85) && n > med) p.arch.labels.push("Deep hero pool"); else if (n <= pc(0.15) && n < med) p.arch.labels.push("Narrow pool / specialist"); }
    if (p.official) { if (p.official.kda >= 5) p.arch.labels.push("Safe, high-KDA"); else if (p.official.kills >= 3 && p.official.deaths >= 2.5) p.arch.labels.push("High-risk playmaker"); } }
}
// MPL PH career context (S16 line, all-time record, M-series, top heroes) from derived/mlbb/career-ph.json, attached only to
// players who have played for a Philippine team, so a shared name in another region is never given a PH career
{ const CAR = readJSON(path.join(ROOT, "derived", "mlbb", "career-ph.json"), { players: {} }).players, ck = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9]/g, ""); let n = 0;
  for (const p of playersOut) { const c = CAR[ck(p.name)]; if (c && p.teams.some((t) => R.T.get(t.t)?.region === "PH")) { p.career = c; n++; } } console.log(`career context attached to ${n} players`); writeJSON(path.join(OUT, "career-ph.json"), { players: CAR }); }
// links between the Stats tab (scoreboard names) and the player pages (Liquipedia names), from the Season 18 name match
{ const LG = { "MPL ID": "id", "MPL PH": "ph", "MPL MY": "my", "MPL MENA": "mena" }, links = {};
  for (const p of playersOut) if (p.s18 && LG[p.s18.league]) { const sid2 = `${LG[p.s18.league]}-${String(p.s18.player).replace(/[^A-Za-z0-9]+/g, "_")}`.toLowerCase(); links[sid2] = { id: p.id, name: p.name }; p.statsId = sid2; }
  writeJSON(path.join(OUT, "pstats-links.json"), links); }
for (const p of playersOut) writeJSON(path.join(OUT, "players", `${p.id}.json`), p);
writeJSON(path.join(OUT, "players.json"), playersOut.map(({ pool, ...p }) => ({ ...p, top: pool.slice(0, 3) })));
// draft tables for the Draft lab (client-side): hero strength, combos and counters with 3+ games
// ORB EFFECT (anti-synergy between teammates, the user's term from Dota). Two levels.
//  Hero level: more than two farm-hungry heroes (damage + late-game traits 1.4 or more: marksmen and farming assassins) and a
//  split power curve (early and late heroes on one side: the smaller of the two pulls). Tested on our games: a one-factor
//  logistic on top of the full pre-game logit (ratings + draft layer), fitted on the first 70% of games by date, judged on the
//  last 30%, adopted only if more clash means a lower chance (the idea's direction) and it lowers the held-out Brier. The early/late traits use each hero's whole record, so the test is
//  slightly generous to the idea.
//  Player level: Season 18 per-player numbers (MLBBHub, MPL ID/PH/MY) for the five listed starters: fight involvement
//  (kills + deaths a game) and kill participation against other players in the same lane, in standard deviations
//  (+ aggressive, - passive). Pairs: Gold with Roam, Jungle with Roam, Mid with Jungle. Season averages include the games
//  they would predict and we have no game-by-game lineups, so this level cannot be tested fairly: shown, never counted.
const heroOrbM = (hs) => { if (!hs || hs.length !== 5 || !hs.every(Boolean)) return null; const t = hs.map((h) => TR[h] || {}), greedy = hs.filter((h, i) => (t[i].dmg || 0) + (t[i].late || 0) >= 1.4);
  const early = t.reduce((a, x) => a + (x.early || 0), 0), late = t.reduce((a, x) => a + (x.late || 0), 0);
  return { score: Math.max(0, greedy.length - 2) + Math.min(early, late), greedy, clash: r3(Math.min(early, late)), early: hs.filter((h, i) => (t[i].early || 0) >= 0.3), late: hs.filter((h, i) => (t[i].late || 0) >= 0.6) }; };
const ORBM = (() => { const rows = []; for (const x of ALLG) { if (!x.warm) continue; const a = heroOrbM(x.g.h1), b = heroOrbM(x.g.h2); if (a && b) rows.push({ b: x.base, f: a.score - b.score, y: x.y }); }
  const cut = Math.floor(rows.length * 0.7), tr = rows.slice(0, cut), te = rows.slice(cut); let w = 0;
  for (let it = 0; it < 500; it++) { let g = 0; for (const x of tr) g += (x.y - lg(x.b + w * x.f)) * x.f; w += (2 * (g - 5 * w)) / Math.max(1, tr.length); }
  const br = (ww) => te.reduce((a, x) => a + (lg(x.b + ww * x.f) - x.y) ** 2, 0) / Math.max(1, te.length), b0 = br(0), b1 = br(w);
  return { hero: { w: r3(w), adopted: w < 0 && b1 < b0 && te.length >= 200, sign: w < 0 ? "more clash, lower chance (as expected)" : "more clash went with slightly more wins (opposite of the idea)", brierBase: Math.round(b0 * 10000) / 10000, brierOrb: Math.round(b1 * 10000) / 10000, test: te.length, train: tr.length }, player: { tested: false } }; })();
console.log(`orb effect (heroes): w ${ORBM.hero.w}, held-out Brier ${ORBM.hero.brierBase} -> ${ORBM.hero.brierOrb} (${ORBM.hero.adopted ? "adopted" : "not adopted"}, ${ORBM.hero.test} games)`);
const ORB_LANES = ["EXP", "Jungle", "Mid", "Gold", "Roam"], ORB_PAIRS_M = [["Gold", "Roam"], ["Jungle", "Roam"], ["Mid", "Jungle"]];
const fiveOf = (team, page) => { const out = {}; for (const x of rosterFor(team, page)) if (ROLEI[x.role] != null && !out[x.role]) out[x.role] = x.player; return Object.keys(out).length === 5 ? out : null; };
const LASTPAGE = new Map(); for (const m of done) { LASTPAGE.set(m.a, m.page); LASTPAGE.set(m.b, m.page); }
const ORB_NORM = (() => { const acc = Object.fromEntries(ORB_LANES.map((l) => [l, []])); for (const [t, pg] of LASTPAGE) { const f = fiveOf(t, pg); if (!f) continue; for (const l of ORB_LANES) { const p = s18Of(f[l], t); if (p && p.games >= 8) acc[l].push([p.kills + p.deaths, p.kp]); } }
  const ms = (v) => { const m = v.reduce((a, x) => a + x, 0) / Math.max(1, v.length), sd = Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, v.length)) || 1; return [m, sd]; };
  return Object.fromEntries(ORB_LANES.map((l) => [l, { n: acc[l].length, a: ms(acc[l].map((x) => x[0])), k: ms(acc[l].map((x) => x[1])) }])); })();
const styleWordM = (x) => (x >= 0.5 ? "aggressive" : x <= -0.5 ? "passive, safe" : "balanced");
function orbM(team, page) { const f = fiveOf(team, page || LASTPAGE.get(team)); if (!f) return { score: null, pairs: [], why: "no listed five for this season" };
  const st = {}; for (const l of ORB_LANES) { const p = s18Of(f[l], team), N = ORB_NORM[l]; if (p && p.games >= 8 && N.n >= 8) st[l] = r3(Math.max(-3, Math.min(3, 0.5 * (p.kills + p.deaths - N.a[0]) / N.a[1] + 0.5 * (p.kp - N.k[0]) / N.k[1]))); }
  const pairs = ORB_PAIRS_M.filter(([x, y]) => st[x] != null && st[y] != null).map(([x, y]) => ({ la: x, lb: y, na: f[x], nb: f[y], sa: st[x], sb: st[y], wa: styleWordM(st[x]), wb: styleWordM(st[y]), gap: r3(Math.abs(st[x] - st[y])) }));
  return { score: pairs.length ? r3(pairs.reduce((a, x) => a + x.gap, 0) / pairs.length) : null, pairs, worst: [...pairs].sort((a, b) => b.gap - a.gap)[0] || null, missing: 3 - pairs.length, why: pairs.length ? null : "no Season 18 numbers (8+ games) for these players" }; }
const ORBM_TEAMS = Object.fromEntries([...LASTPAGE.keys()].map((t) => [t, orbM(t)]).filter(([, o]) => o.pairs.length));
{ const sc = Object.values(ORBM_TEAMS).map((o) => o.score).sort((a, b) => a - b); ORBM.typical = sc.length ? sc[Math.floor(sc.length / 2)] : null; }
// DRAFT LAB DATA (Dec 2026 rebuild): e_h per hero (as of the newest game, with an interval and its games), the formula
// p = sigmoid(a x s + b x D) and how it tested, and over the past three months: contest rate (picks + bans per game) and the
// strength-adjusted win edge (won - chance before the draft) with a 95% interval; S/D tier only when the interval clears 0.
const LAB = (() => {
  // e_h as of today (current hero version weight 1, earlier versions x0.25, no time fade): [e, se, games, weighted games, version]
  const eh = {}, today = new Date(now).toISOString().slice(0, 10);
  for (const [h, M0] of R.EH) { if (!LPSET.has(h)) continue; const cv = verOf(h, today); let Rr = 0, N = 0, V = 0, n = 0; for (const [ver, v] of M0) { const w = ver === cv ? 1 : FINAL.D.prePatch; Rr += w * v.R; N += w * v.N; V += w * w * v.V; n += v.n; }
    const e = Rr / (N + FINAL.D.k), se = Math.sqrt(V) / (N + FINAL.D.k); eh[h] = [Math.round(e * 10000) / 10000, Math.round(se * 10000) / 10000, n, r1(N), cv]; }
  const W = ALLG.filter((x) => x.m.date >= WIN0 && x.g.h1.length === 5 && x.g.h2.length === 5), H = {};
  const get = (h) => (H[h] ||= { p: 0, b: 0, res: 0, v: 0, w: 0 });
  for (const x of W) { const p = lg(x.pre); for (const [hs, sg, won] of [[x.g.h1, 1, x.y], [x.g.h2, -1, 1 - x.y]]) for (const h of hs) { const o = get(h); o.p++; o.w += won; o.res += sg * (x.y - p); o.v += p * (1 - p); } for (const h of [...(x.g.b1 || []), ...(x.g.b2 || [])]) if (h) get(h).b++; }
  const games = W.length, meta = {};
  for (const [h, o] of Object.entries(H)) { if (!LPSET.has(h)) continue; const adj = o.p ? o.res / o.p : null, se = o.p ? Math.sqrt(o.v) / o.p : null, lo = adj != null ? adj - 1.96 * se : null, hi = adj != null ? adj + 1.96 * se : null;
    meta[h] = { contest: r3((o.p + o.b) / Math.max(1, games)), picks: o.p, bans: o.b, wr: o.p ? r3(o.w / o.p) : null, adj: adj == null ? null : r3(adj), ci: adj == null ? null : [r3(lo), r3(hi)], tier: o.p >= 20 && lo > 0 ? "S" : o.p >= 20 && hi < 0 ? "D" : null }; }
  const lab = readJSON(path.join(MD, "draft-formula-lab.json"), null), patchFx = {};
  for (const x of lab?.meta?.patchFx || []) if (x.before && x.after) patchFx[String(x.hero).toLowerCase()] = { patch: x.patch, release: x.release, type: x.type, before: { picks: x.before.picks, pickRate: x.before.pickRate ?? null, banRate: x.before.banRate ?? null, wr: x.before.wr ?? null, games: x.before.games }, after: { picks: x.after.picks, pickRate: x.after.pickRate ?? null, banRate: x.after.banRate ?? null, wr: x.after.wr ?? null, games: x.after.games } };
  const flagged = Object.values(meta).filter((m) => m.tier).length, rated = Object.values(meta).filter((m) => m.picks >= 20).length;
  const tn = new Set(teamsOut.map((t) => t.name)), dx = DX.today({ team: (k) => tn.has(k), hero: (k) => LPSET.has(k) });
  const gt = { ...GTIME, official: Object.fromEntries([...offTeam].filter(([, o]) => o.games >= 10).map(([n, o]) => [n, { lg: o.league, g: o.games, min: o.minutes, k: o.kills, d: o.deaths, lord: o.lord, turtle: o.turtle, tower: o.towers }])) };
  return { eh, ...dx, gt, formula: DSHADOW, window: [WIN0.slice(0, 10), new Date(now).toISOString().slice(0, 10)], games, meta, tiers: { rated, flagged, expectedByChance: r1(rated * 0.05) }, patchFx, crossNote: "Different regions: these teams rarely meet, so the number is less certain and is pulled closer to even." };
})();
// hero skill kits for the Draft lab (descriptive: control skills, ultimate cooldowns); slot, name, tags, cooldown, control, area
const KITS = Object.fromEntries(HERO.map((h) => [h.id, (LP.heroes[h.id] || LP.heroes[h.id.replace(/ & /g, " and ")])?.kit]).filter(([, k]) => k?.length));
writeJSON(path.join(OUT, "draft.json"), { lab: LAB, kits: Object.keys(KITS).length ? KITS : null, kitsAt: Object.keys(KITS).length ? LP.fetched : null, orb: { ...ORBM, teams: ORBM_TEAMS }, traits: TR, avgLineup, shortLong: Object.fromEntries(HERO.filter((h) => h.shortLong).map((h) => [h.id, h.shortLong])), patch: lastPatch ? { patch: lastPatch.patch, release: lastPatch.release } : null, wd: P.wd, scale: { hero: 0.2, syn: 0.1, cnt: 0.04 }, heroes: Object.fromEntries([...D.H].map(([k, v]) => [k, [r1(v.n), r1(v.w)]])), pairs: Object.fromEntries([...D.PAIR].filter(([, v]) => v.n >= 3).map(([k, v]) => [k, [r1(v.n), r1(v.w)]])), vs: Object.fromEntries([...D.VS].filter(([, v]) => v.n >= 3).map(([k, v]) => [k, [r1(v.n), r1(v.w)]])) });
writeJSON(path.join(OUT, "heroes.json"), HERO);

// ---------------------------------------------------------------- projections: upcoming matches and any pairing
// MATCH CONTEXT shown on match pages: experience, career win rate and archetype mix of the listed lineups. Experience and
// archetypes are context only (they did not pass the ideas test); career win rate is in the prediction only while a team's
// rating is uncertain (CW above).
const PEXP = new Map(); { const BIG = /playoff|final|knockout|bracket|upper|lower|elimination/i; for (const m of done) { const big = BIG.test(m.stage || "") || m.kind === "intl"; for (const t of [m.a, m.b]) { const L = lineupOf(t, m.page); if (L) for (const n of L) { const e = PEXP.get(n) || PEXP.set(n, { g: 0, intl: 0, big: 0 }).get(n); e.g += m.games.length; if (m.kind === "intl") e.intl += m.games.length; if (big) e.big += m.games.length; } } } }
const PSI = readJSON(path.join(ROOT, "derived", "mlbb", "pstats", "index.json"), { players: [], archMatrix: [] }), ARCH = new Map();
for (const p of PSI.players) { const k = String(palias(p.p) || p.p).toLowerCase(); if (!ARCH.has(k) || ARCH.get(k).g < p.g) ARCH.set(k, { arch: String(p.arch || "").replace(/\s*\(.*\)$/, ""), conf: p.archConfLabel || null, g: p.g, lg: p.lg }); }
// SMALL NUDGES (the user asked for these signals to count): capped, and labelled on the site as not proven. Measured cost on
// held-out games at these weights: experience -0.00003 Brier, archetype lane matchups -0.0013 (97 games), so both are small.
const EXPW = 0.05, EXPCAP = 0.06, ARCW = 0.3, ARCCAP = 0.06, BIGST = /playoff|final|knockout|bracket|upper|lower|elimination/i, clampN = (v, c) => Math.max(-c, Math.min(c, v));
const cellOf = (a, b) => (PSI.archMatrix || []).find((r) => r.a === a && r.b === b) || null;
function nudgeOf(m, ctx) { if (!ctx) return { exp: 0, arch: 0, total: 0 }; const big = BIGST.test(m.stage || "") || m.kind === "intl", ml = (S) => S.players.reduce((x, q) => x + Math.log1p(q.g), 0) / 5;
  const exp = big ? clampN(EXPW * (ml(ctx.a) - ml(ctx.b)), EXPCAP) : 0; let av = 0; for (const l of ctx.lanes || []) if (l.n) av += (l.wp / 100 - 0.5) * l.n / (l.n + 100); const arch = clampN(ARCW * av, ARCCAP);
  return { exp: r3(exp), arch: r3(arch), total: r3(exp + arch) }; }
let rec0ctx = null;
// a team's last five series: our chance for it before each, the result, and how far it ran above or below our numbers
const formOfTeam = (t) => { const rows = R.log.filter((x) => (x.A === t || x.B === t) && x.warm).slice(-5).map((x) => { const isA = x.A === t, p = isA ? x.pS : 1 - x.pS, won = (x.m.score[0] > x.m.score[1]) === isA; return { date: x.m.date, opp: isA ? x.B : x.A, p: r3(Math.min(0.9, Math.max(0.1, p))), won, score: isA ? x.m.score : [x.m.score[1], x.m.score[0]], raw: p }; });
  return { rows: rows.map(({ raw, ...r }) => r), wins: rows.filter((r) => r.won).length, expected: r3(rows.reduce((a, r) => a + r.raw, 0)), diff: r3(rows.reduce((a, r) => a + (r.won ? 1 : 0) - r.raw, 0)) }; };
// each lineup player's most-played hero, with their record on it and without it (what a ban would take away)
const PO = new Map(playersOut.map((q) => [String(q.name).toLowerCase(), q]));
const sigOf = (n) => { const q = PO.get(n); const top = q?.pool?.[0]; if (!q || !top || top.n < 5 || !q.games) return null; const wAll = Math.round(q.wr * q.games), wTop = Math.round(top.wr * top.n), nOth = q.games - top.n; return { h: top.h, n: top.n, wr: r3(top.wr), other: nOth > 0 ? { n: nOth, wr: r3((wAll - wTop) / nOth) } : null }; };
function contextFor(m) {
  const side = (t) => { const L = lineupOf(t, m.page); if (!L) return null; const ro = rosterFor(t, m.page);
    const players = L.map((n, i) => { const e = PEXP.get(n) || { g: 0, intl: 0, big: 0 }, r = R.PLR.get(n) || { n: 0, w: 0 }, ar = ARCH.get(n); return { sig: sigOf(n), n: ro.find((x) => String(palias(x.player) || x.player).toLowerCase() === n)?.player || n, role: Object.keys(ROLEI)[i], g: e.g, intl: e.intl, big: e.big, wr: r.n ? r3((r.w + 10) / (r.n + 20)) : null, arch: ar?.arch || null }; });
    const mix = {}; for (const p of players) if (p.arch) mix[p.arch] = (mix[p.arch] || 0) + 1;
    return { players, g: players.reduce((x, p) => x + p.g, 0), intl: players.reduce((x, p) => x + p.intl, 0), big: players.reduce((x, p) => x + p.big, 0), wr: r3(careerWR(R.PLR, L) + 0.5), mix }; };
  const A = side(m.a), B = side(m.b); if (!A || !B) return null;
  const TA = R.T.get(m.a), TB = R.T.get(m.b), edge = TA && TB ? cwEdge(R.PLR, R.SGc, TA, TB, lineupOf(m.a, m.page), lineupOf(m.b, m.page), seasonOf(m.page)) : 0;
  const cells = []; for (const x of Object.keys(A.mix)) for (const y of Object.keys(B.mix)) { const c = (PSI.archMatrix || []).find((r) => r.a === x && r.b === y); if (c && c.n >= 20) cells.push({ a: x, b: y, wp: c.wp, n: c.n }); }
  cells.sort((p, q) => Math.abs(q.wp - 50) - Math.abs(p.wp - 50));
  const lanes = A.players.map((q, i) => { const o = B.players[i], c = q.arch && o.arch ? cellOf(q.arch, o.arch) : null; return { role: q.role, a: q.arch, aConf: ARCH.get(String(palias(q.n) || q.n).toLowerCase())?.conf || null, b: o.arch, bConf: ARCH.get(String(palias(o.n) || o.n).toLowerCase())?.conf || null, ...(c ? { wp: c.wp, lo: c.lo ?? null, hi: c.hi ?? null, n: c.n } : {}) }; });
  return { a: A, b: B, careerEdge: r3(edge), careerApplied: !!edge, cells: cells.slice(0, 4), lanes, form: { a: formOfTeam(m.a), b: formOfTeam(m.b) } };
}
// best-of-7: no shrink toward 50% any more (decide-mlbb finalConfig.bo7Shrink "off": the 0.75 pull lost in the joint test)
const BO7T = 1;
// SERIES-SCORE MODEL V9 (decide-mlbb finalConfig.seriesScoreModel, bs2r2-m03 candidate V9, copied from decide-mlbb.mjs
// scoreDistM03): each game's logit = T x L (x t1 in game 1) + a series-wide day-form offset (normal, sigma, Gauss-Hermite)
// + momentum x (+1 if side A won the previous game, -1 if lost); a deciding game is pulled toward 50% (decS). Used for exact
// scores, expected maps, total maps and the map handicap. The series winner chance stays the plain best-of math.
const GHX = [0, 0.8162878828589647, -0.8162878828589647, 1.6735516287674714, -1.6735516287674714, 2.6519613568352334, -2.6519613568352334];
const GHW = [0.4571428571428571, 0.2401231786050126, 0.2401231786050126, 0.0307571239675865, 0.0307571239675865, 0.0005482688559722, 0.0005482688559722];
const Q_V9 = { T: 1.4, sigma: 0.75, mom: 0.3, t1: 0.55, decS: 0.75 };
function scoreDistM03(Q, L, bo) { const k = Math.ceil(bo / 2), score = {}; const nodes = Q.sigma ? GHX.map((x, i) => [x, GHW[i]]) : [[0, 1]];
  for (const [z, w] of nodes) { const rec = (wa, wb, prev, pr) => { if (wa === k || wb === k) { const s0 = wa + "-" + wb; score[s0] = (score[s0] || 0) + pr; return; } const n = wa + wb + 1; let p = lg(Q.T * L * (n === 1 ? Q.t1 : 1) + Q.sigma * z + Q.mom * prev); if (wa === k - 1 && wb === k - 1) p = 0.5 + Q.decS * (p - 0.5); rec(wa + 1, wb, 1, pr * p); rec(wa, wb + 1, -1, pr * (1 - p)); }; rec(0, 0, 0, w); }
  return score; }
// series math used everywhere for publishing: { win (plain best-of), scores (V9 for best-of-3+, plain otherwise) }
const seriesV9 = (L, bo) => { const pg = lg(L), base = series(pg, bo); return bo >= 3 ? { win: base.win, scores: scoreDistM03(Q_V9, L, bo) } : base; };
const SWEEP_SIG = { 3: 0.8, 5: 0.5 }; // old day-form spread, kept only for the SWEEP TEST printout above
function project(a, b, bo, page, nudge = 0) {
  const TA = R.T.get(a), TB = R.T.get(b), L0 = (bo === 7 ? BO7T : 1) * (pairD(a, b) + (TA && TB ? cwEdge(R.PLR, R.SGc, TA, TB, lineupOf(a, page), lineupOf(b, page), seasonOf(page)) : 0) + nudge), pg = lg(L0), s = seriesV9(L0, bo), pa = profile(a), pb = profile(b), sa = sigEffect(a, pa), sb2 = sigEffect(b, pb), scen = [];
  // scenarios: signature hero banned, likely ban targets, side, early vs late games
  for (const [t, sig, other] of [[a, sa, b], [b, sb2, a]]) if (sig && sig.with[1] >= 3) { const pBan = (t === a ? pb : pa).bansTheyMake.find((x) => x.h === sig.hero); const adj = Math.max(-0.15, Math.min(0.15, -sig.delta * 0.5)); const p2 = Math.min(0.97, Math.max(0.03, pg + (t === a ? adj : -adj))); scen.push({ k: "sigban", team: t, hero: sig.hero, role: sig.role, text: `If ${other} bans ${t}'s ${sig.role} ${sig.hero} (${sig.with[0]}-${sig.with[1] - sig.with[0]} with it, ${sig.without[0]}-${sig.without[1] - sig.without[0]} without): ${a} wins a game ${Math.round(p2 * 100)}% (from ${Math.round(pg * 100)}%)`, pGame: r3(p2), pSeries: r3(series(p2, bo).win), banRate: pBan ? pBan.share : 0 }); }
  const sideTxt = (t, p) => p.side.blue && p.side.red ? `${t}: ${p.side.blue.w}-${p.side.blue.n - p.side.blue.w} on blue, ${p.side.red.w}-${p.side.red.n - p.side.red.w} on red` : null;
  const tempo = (t, p) => p.early.n + p.late.n >= 4 ? `${t}: ${p.early.w}-${p.early.n - p.early.w} in games under 14 min, ${p.late.w}-${p.late.n - p.late.w} in games of 18+ min` : null;
  const banTargets = (t, p) => p.comfort.slice(0, 3).map((c) => `${c.h} (${c.role}, ${c.n} games)`).join(", ");
  const exp = Object.entries(s.scores).reduce((acc, [k, v]) => acc + v * k.split("-").reduce((x, y) => +x + +y, 0), 0);
  return { pGame: r3(pg), pSeries: r3(Math.min(0.9, Math.max(0.1, widen(s.win)))), /* shown capped at 90%, as on Picks; band calibrator (BANDF) */ pSeriesRaw: r3(s.win), scores: Object.fromEntries(Object.entries(s.scores).map(([k, v]) => [k, r3(v)])), expMaps: r1(exp), mapsLine: bo === 3 ? 2.5 : bo === 5 ? 4.5 : bo === 7 ? 5.5 : null,
    over: bo >= 3 ? r3(Object.entries(s.scores).filter(([k]) => k.split("-").reduce((x, y) => +x + +y, 0) > (bo === 3 ? 2.5 : bo === 5 ? 4.5 : 5.5)).reduce((x, [, v]) => x + v, 0)) : null,
    scenarios: scen, sides: [sideTxt(a, pa), sideTxt(b, pb)].filter(Boolean), tempo: [tempo(a, pa), tempo(b, pb)].filter(Boolean), comfort: [banTargets(a, pa), banTargets(b, pb)], profiles: [pa, pb] };
}
const nA = (name) => R.T.get(name)?.n || 0;
// warnings: best-of-7, playoff favourites at 75%+, and leagues where our series Brier has been 0.245 or worse (30+ graded)
const LGB = (() => { const out = {}; for (const x of R.log) if (x.warm) { const v = (out[x.m.league] ||= { n: 0, b: 0 }); v.n++; v.b += (x.pS - (x.m.score[0] > x.m.score[1] ? 1 : 0)) ** 2; } for (const v of Object.values(out)) v.b = r3(v.b / v.n); return out; })();
// playoff favourites at 75%+ on our full history: how often they won against what we said
const PFAV = (() => { const rows = R.log.filter((x) => x.warm && (/playoff|final|knockout|bracket|upper|lower|elimination/i.test(x.m.stage || "") || x.m.kind === "intl") && Math.max(x.pS, 1 - x.pS) >= 0.75); const said = rows.reduce((a, x) => a + Math.max(x.pS, 1 - x.pS), 0) / Math.max(1, rows.length), won = rows.filter((x) => (x.pS >= 0.5) === (x.m.score[0] > x.m.score[1])).length / Math.max(1, rows.length); return { n: rows.length, said: r3(said), won: r3(won) }; })();
console.log("playoff favourites 75%+", JSON.stringify(PFAV));
const warningsFor = (m, pS) => { const w = [], big = /playoff|final|knockout|bracket|upper|lower|elimination/i.test(m.stage || ""), lb = LGB[m.league];
  if (m.bo === 7) w.push("Best-of-7: our weakest format so far (few series to test on)");
  if (/^M8\b/.test(m.league)) w.push(M8LOW);
  if (big && Math.max(pS, 1 - pS) >= 0.75 && PFAV.n >= 30 && PFAV.won < PFAV.said - 0.03) w.push(`Playoff favourite at 75%+: in our history these won ${Math.round(PFAV.won * 100)}% while we said ${Math.round(PFAV.said * 100)}% (${PFAV.n} series)`);
  if (lb && lb.n >= 30 && lb.b >= 0.245) w.push(`${m.league}: our numbers here have been near coin-flip quality (Brier ${lb.b.toFixed(3)} over ${lb.n} series)`);
  return w; };
const confOf0 = (p, n) => (n < 4 ? "low (thin record)" : Math.abs(p - 0.5) < 0.12 ? "low (near coin-flip)" : n < 10 ? "medium (fewer than 10 series for one side)" : Math.abs(p - 0.5) >= 0.25 ? "high" : "medium");
// confidence also looks at form against our numbers: a favourite 1.5+ wins below expectation over its last five, or an
// underdog 1+ above, lowers it one level
const confOf = (p, n, m) => { const c = confOf0(p, n); if (!m || /^low/.test(c)) return c; const fa = formOfTeam(p >= 0.5 ? m.a : m.b), fd = formOfTeam(p >= 0.5 ? m.b : m.a), why = fa.diff <= -1.5 ? `${p >= 0.5 ? m.a : m.b} has won ${Math.abs(fa.diff).toFixed(1)} fewer of its last five than we expected` : fd.diff >= 1 ? `${p >= 0.5 ? m.b : m.a} has won ${fd.diff.toFixed(1)} more of its last five than we expected` : null; return why ? `${/^high/.test(c) ? "medium" : "low"} (${why})` : c; };
// PICK RULE (t70-portfolio.mjs, provisional): publish a pick when our chance is 65% or more, on the series winner, game 1
// winner and total maps; the map handicap is shown for reference only (it tested weaker). Every pick carries the counts
// behind it. Sportsbook prices are never an input; they are only recorded next to a saved pick to grade it later.
const PICK_T = FINAL.pickT, PICK_RULE = "Published when our chance is 65% or more (series winner, game 1 winner, total maps). The map handicap is reference only. Chances between regions are pulled closer to 50% when few past results link them.";
const COUNTS = (() => { const g = new Map(), g120 = new Map(), intl = new Map(), h2h = new Map(), sr = new Map(), c120 = new Date(now - 120 * DAY).toISOString(), add = (M, k, v) => M.set(k, (M.get(k) || 0) + v);
  for (const m of done) { const n = m.games.length; for (const t of [m.a, m.b]) { add(g, t, n); add(sr, t, 1); if (m.date >= c120) add(g120, t, n); if (m.kind === "intl") add(intl, t, n); } add(h2h, [m.a, m.b].sort().join("|"), n); }
  return (a, b) => { const c = { gamesA: g.get(a) || 0, gamesB: g.get(b) || 0, games120A: g120.get(a) || 0, games120B: g120.get(b) || 0, intlGamesA: intl.get(a) || 0, intlGamesB: intl.get(b) || 0, h2hGames: h2h.get([a, b].sort().join("|")) || 0, seriesA: sr.get(a) || 0, seriesB: sr.get(b) || 0 }; return { basedOnGames: c.gamesA + c.gamesB, counts: c }; }; })();
const upOut = [], picks = [];
for (const m of upcoming) {
  rec0ctx = contextFor(m); const ndg = nudgeOf(m, rec0ctx); if (rec0ctx) rec0ctx.nudge = ndg;
  let warn0 = [];
  const pr = project(m.a, m.b, m.bo, m.page, ndg.total), n = Math.min(nA(m.a), nA(m.b)); warn0 = warningsFor(m, pr.pSeries);
  // the same prediction without the archetype nudge, for the site's archetype on/off switch
  const prN = ndg.arch ? project(m.a, m.b, m.bo, m.page, ndg.total - ndg.arch) : pr, noArch = { pGame: prN.pGame, pSeries: prN.pSeries, scores: prN.scores, expMaps: prN.expMaps };
  // the parts of the single-game chance (logits), so the site's analysis switches can rebuild the odds: ratings, career win
  // rate while ratings settle, big-stage experience, archetype matchups
  const TA0 = R.T.get(m.a), TB0 = R.T.get(m.b), parts = { base: Math.round(pairD(m.a, m.b) * 10000) / 10000, cw: TA0 && TB0 ? Math.round(cwEdge(R.PLR, R.SGc, TA0, TB0, lineupOf(m.a, m.page), lineupOf(m.b, m.page), seasonOf(m.page)) * 10000) / 10000 : 0, exp: ndg.exp, arch: ndg.arch };
  // game 1 with a known side: +0.15 logit to the blue side (decide-mlbb finalConfig.game1BlueSide); unknown side: no change
  const s1 = m.games?.[0]?.side1, sideA = s1 === "blue" ? 1 : s1 === "red" ? -1 : 0, pG1 = r3(lg(logit(Math.min(0.999, Math.max(0.001, pr.pGame))) + FINAL.g1Blue * sideA)), isM8 = /^M8\b/.test(m.league);
  const rec = { m8: isM8, m8Low: isM8 ? M8LOW : null, pGame1: pG1, game1Side: sideA ? (sideA > 0 ? m.a : m.b) + " on blue" : null, lowConf: [m.a, m.b].filter((t) => !R.T.get(t)?.xg), lowConfText: LOWCONF, orb: { a: orbM(m.a, m.page), b: orbM(m.b, m.page), typical: ORBM.typical, hero: ORBM.hero }, warn: warn0, context: rec0ctx, noArch, parts, id: m.id, date: m.date, timed: m.timed, league: m.league, stage: m.stage, bo: m.bo, a: m.a, b: m.b, ...pr, confidence: isM8 ? "low (M8 World Championship, cross-region)" : confOf(pr.pSeries, n, m), records: [R.T.get(m.a)?.w + "-" + R.T.get(m.a)?.l, R.T.get(m.b)?.w + "-" + R.T.get(m.b)?.l] };
  writeJSON(path.join(OUT, "matches", `${m.id}.json`), rec);
  upOut.push({ m8: isM8, lowConf: [m.a, m.b].filter((t) => !R.T.get(t)?.xg), warn: warn0, noArch: { pSeries: noArch.pSeries, pGame: noArch.pGame, expMaps: noArch.expMaps }, parts, id: m.id, date: m.date, timed: m.timed, league: m.league, stage: m.stage, bo: m.bo, a: m.a, b: m.b, pSeries: pr.pSeries, pGame: pr.pGame, expMaps: pr.expMaps, confidence: rec.confidence });
  { const base = { id: m.id, date: m.date, league: m.league, game: `${m.a} vs ${m.b}`, ...COUNTS(m.a, m.b), lowConf: [m.a, m.b].filter((t) => !R.T.get(t)?.xg), ...(isM8 ? { m8: true, m8Low: M8LOW } : {}) }, fav = pr.pSeries >= 0.5 ? m.a : m.b, g1 = pG1 >= 0.5 ? m.a : m.b, out = [];
    out.push({ ...base, kind: "series", market: "SW", side: fav, pick: `${fav} to win the ${m.bo === 1 ? "match" : "series"}`, p: r3(Math.min(0.9, Math.max(pr.pSeries, 1 - pr.pSeries))) });
    if (m.bo >= 2) out.push({ ...base, kind: "game1", market: "G1", side: g1, pick: `${g1} to win game 1`, p: r3(Math.min(0.9, Math.max(pG1, 1 - pG1))), ...(sideA ? { side1: rec.game1Side } : {}) });
    if (pr.over != null) out.push({ ...base, kind: "maps", market: "TOT", side: pr.over >= 0.5 ? "over" : "under", line: pr.mapsLine, pick: `${pr.over >= 0.5 ? "Over" : "Under"} ${pr.mapsLine} maps`, p: r3(Math.min(0.85, Math.max(pr.over, 1 - pr.over))) });
    if (m.bo >= 3) { const need = Math.ceil(m.bo / 2), favA = fav === m.a, p2 = Object.entries(pr.scores).filter(([k]) => { const [x, y] = k.split("-").map(Number); return favA ? x === need && x - y >= 2 : y === need && y - x >= 2; }).reduce((a2, [, v]) => a2 + v, 0), dog = fav === m.a ? m.b : m.a;
      out.push({ ...base, kind: "handicap", market: "HC", side: p2 >= 0.5 ? fav : dog, pick: p2 >= 0.5 ? `${fav} -1.5 maps` : `${dog} +1.5 maps`, p: r3(Math.min(0.85, Math.max(p2, 1 - p2))), noPick: true, provisional: true, why: "Map handicap: reference only (it tested weaker than the other markets)." }); }
    for (const x of out) { if (n < 6) { x.noPick = true; x.fewGames = true; x.why = `Not a pick: ${nA(m.a) < 6 ? m.a : m.b} has only ${Math.min(nA(m.a), nA(m.b))} series in our data (we need 6).`; } picks.push(x); } }
}
for (const p of picks) if (p.p < PICK_T && !p.noPick) { p.noPick = true; p.why = "Under 65%: below the tested pick rule."; }
// leagues where our series numbers have been near coin-flip quality: shown for reference, never counted as a pick
for (const p of picks) { const lb = LGB[p.league]; if (lb && lb.n >= 30 && lb.b >= 0.245) { p.noPick = true; p.weakLeague = true; p.why = `Reference only: our numbers in ${p.league} have been near coin-flip quality (Brier ${lb.b.toFixed(3)} over ${lb.n} series).`; } }
picks.sort((a, b) => b.p - a.p);
writeJSON(path.join(OUT, "upcoming.json"), upOut);
writeJSON(path.join(OUT, "picks.json"), { note: "Our own lines from the series math (game chance from team ratings). Capped at 90% (maps 85%) and only for teams with 6+ series in our data. No sportsbook data.", rule: PICK_RULE, threshold: PICK_T, picks });

// ---------------------------------------------------------------- DRAFT LIBRARY, counter matrix, maps, ban priority
// Every pro game with its draft, side, battlefield map, length and result, one file per league for the Library page.
{
  fs.mkdirSync(path.join(OUT, "library"), { recursive: true });
  const byL = {};
  const GX0 = new Map(ALLG.map((x) => [x.g, x])); // each game's own chances, saved before it was played (same as the series page)
  for (const m of done) for (const g of m.games) { const gx = GX0.get(g); (byL[m.league] ||= []).push([m.date?.slice(0, 10), m.stage, m.a, m.b, m.bo, g.n, g.w, g.side1, g.map, g.len, g.h1, g.h2, g.b1, g.b2, m.score, gx ? r3(lg(gx.pre)) : null, gx ? r3(lg(gx.base)) : null]); }
  const index = [];
  for (const [lgName, rows] of Object.entries(byL)) { const id = safe(lgName); writeJSON(path.join(OUT, "library", `${id}.json`), rows.reverse()); index.push({ id, league: lgName, games: rows.length, last: rows[0]?.[0] }); }
  writeJSON(path.join(OUT, "library.json"), index.sort((a, b) => (b.last || "").localeCompare(a.last || "")));
  // counter matrix: every hero pair with 4+ games against each other, graded like a coaching board
  const grade = (wr, n) => (n < 4 ? 0 : wr >= 0.65 ? 2 : wr >= 0.56 ? 1 : wr <= 0.35 ? -2 : wr <= 0.44 ? -1 : 0);
  const mx = {}; for (const [k, v] of D.VS) { if (v.n < 4) continue; const [a, b] = k.split(">"); const wr = (v.w + 3) / (v.n + 6), gr = grade(wr, v.n); if (gr) (mx[a] ||= {})[b] = [gr, Math.round(v.n), Math.round(wr * 100)]; }
  writeJSON(path.join(OUT, "matrix.json"), { note: "Hero vs hero in pro games, fading by half every 120 days, pulled toward 50%: hard counter 65%+, favoured 56%+, losing 44% or less, hard loss 35% or less; 4+ games needed.", lanes: Object.fromEntries(HERO.map((h) => [h.id, h.roles[0]?.r || null])), m: mx });
  // maps (annual map events): team and hero records per battlefield, and how often blue side wins there
  const MAPS = {}; for (const m of done) for (const g of m.games) if (g.map) { const M = (MAPS[g.map] ||= { games: 0, blue: 0, teams: {}, heroes: {} }); M.games++; if ((g.side1 === "blue" && g.w === 1) || (g.side1 === "red" && g.w === 2)) M.blue++;
    for (const [t, hs, won] of [[m.a, g.h1, g.w === 1], [m.b, g.h2, g.w === 2]]) { const T = (M.teams[t] ||= [0, 0]); T[1]++; if (won) T[0]++; for (const h of hs) { const H = (M.heroes[h] ||= [0, 0]); H[1]++; if (won) H[0]++; } } }
  writeJSON(path.join(OUT, "maps.json"), Object.fromEntries(Object.entries(MAPS).map(([k, v]) => [k, { games: v.games, blueWin: r3(v.blue / v.games), teams: v.teams, heroes: Object.fromEntries(Object.entries(v.heroes).filter(([, x]) => x[1] >= 5)) }])));
  // ban priority: share of each hero's bans that come in the first ban phase (bans 1-3) over the last 150 days
  const BP = {}; for (const m of done.filter((x) => Date.parse(x.date) > now - 150 * DAY)) for (const g of m.games) for (const bs of [g.b1, g.b2]) bs.forEach((h, i) => { const v = (BP[h] ||= [0, 0]); v[1]++; if (i < 3) v[0]++; });
  for (const h of HERO) { const v = BP[h.id]; h.firstPhaseBan = v && v[1] >= 5 ? r3(v[0] / v[1]) : null; }
  // LEAGUE META: each league has its own meta, so hero presence and win rate per league (last 150 days), how often
  // the first-pick (blue) side wins, and the opening bans: blue bans first, so blue's first ban is B1 and red's is B2.
  const LG = {}, cut = now - 150 * DAY, LEN = {};
  for (const m of done) { if (!(Date.parse(m.date) > cut) || m.kind === "intl") continue; /* also skips matches without a date */ const L = (LG[m.league] ||= { games: 0, blue: [0, 0], b1: {}, b2: {}, h: {} });
    for (const g of m.games) { L.games++; { const sec = secs(g.len); if (sec) (LEN[m.league] ||= []).push(sec / 60); } if (g.side1 === "blue" || g.side1 === "red") { L.blue[1]++; if ((g.side1 === "blue") === (g.w === 1)) L.blue[0]++;
        const [bb, rb] = g.side1 === "blue" ? [g.b1, g.b2] : [g.b2, g.b1]; if (bb[0]) L.b1[bb[0]] = (L.b1[bb[0]] || 0) + 1; if (rb[0]) L.b2[rb[0]] = (L.b2[rb[0]] || 0) + 1; }
      for (const [hs, bs, w] of [[g.h1, g.b1, g.w === 1], [g.h2, g.b2, g.w === 2]]) { for (const h of hs) { const v = (L.h[h] ||= { p: 0, w: 0, b: 0 }); v.p++; if (w) v.w++; } for (const h of bs) { const v = (L.h[h] ||= { p: 0, w: 0, b: 0 }); v.b++; } } } }
  const top5 = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([h, n]) => ({ h, n }));
  const med = (xs) => { if (!xs?.length) return null; const a = [...xs].sort((x, y) => x - y); return Math.round(a[Math.floor(a.length / 2)] * 10) / 10; };
  const leagues = Object.entries(LG).filter(([, L]) => L.games >= 20).map(([lg2, L]) => ({ league: lg2, games: L.games, medianMin: med(LEN[lg2]), blue: L.blue, b1: top5(L.b1), b2: top5(L.b2),
    top: Object.entries(L.h).map(([h, v]) => ({ h, pres: r3((v.p + v.b) / L.games), p: v.p, b: v.b, wr: v.p ? r3(v.w / v.p) : null })).sort((a, b) => b.pres - a.pres).slice(0, 12) })).sort((a, b) => b.games - a.games);
  const allBlue = Object.values(LG).reduce((a, L) => [a[0] + L.blue[0], a[1] + L.blue[1]], [0, 0]);
  writeJSON(path.join(OUT, "leagues.json"), { note: "Last 150 days of league games (international events left out). Blue side picks first.", blueAll: allBlue, leagues });
  for (const h of HERO) h.byLeague = leagues.map((L) => { const v = LG[L.league].h[h.id]; return v ? { league: L.league, pres: r3((v.p + v.b) / L.games), p: v.p, b: v.b, wr: v.p ? r3(v.w / v.p) : null } : null; }).filter((x) => x && x.pres >= 0.05).sort((a, b) => b.pres - a.pres);
  // lane matchups: the heroes in the same role on the two sides, last 365 days
  const LM = {}; for (const m of done) { if (!(Date.parse(m.date) > now - 365 * DAY)) continue; /* also skips matches without a date */ for (const g of m.games) for (let i = 0; i < 5; i++) { const a = g.h1[i], b = g.h2[i]; if (!a || !b) continue;
    for (const [x, y, w] of [[a, b, g.w === 1], [b, a, g.w === 2]]) { const v = ((LM[x] ||= {})[y] ||= [0, 0, ROLES[i]]); v[1]++; if (w) v[0]++; } } }
  for (const h of HERO) h.laneVs = Object.entries(LM[h.id] || {}).filter(([, v]) => v[1] >= 4).map(([o, v]) => ({ vs: o, role: v[2], w: v[0], n: v[1], wr: r3((v[0] + 2) / (v[1] + 4)) })).sort((a, b) => b.n - a.n).slice(0, 10);
  writeJSON(path.join(OUT, "heroes.json"), HERO);
  console.log(`leagues: ${leagues.length}, blue side ${allBlue[0]}-${allBlue[1] - allBlue[0]}`);
  console.log(`library: ${index.length} leagues · matrix: ${Object.values(mx).reduce((a, x) => a + Object.keys(x).length, 0)} graded pairs · maps: ${Object.keys(MAPS).length}`);
}
// ---------------------------------------------------------------- M8 field and Wildcard simulation
// Teams from Liquipedia's M8 qualification table. The Wildcard is two groups of five, best-of-one round robin, top
// team of each group advances. Groups are not drawn yet, so each run draws them at random; teams with no games in
// our data (and slots still to be decided) start at an average rating, which the page says.
{
  const M8 = readJSON(path.join(MD, "m8.json"));
  if (M8) {
    const known = (n) => (n ? [...R.T.keys()].find((k) => k.toLowerCase() === canon(n).toLowerCase()) : null);
    // starting fives supplied by the owner (data/mlbb/rosters-supplied.json) fill teams with no Liquipedia roster in our data
    const SUP = readJSON(path.join(MD, "rosters-supplied.json"), { teams: {} }).teams, supOf = (n) => { const k = Object.keys(SUP).find((x) => x.toLowerCase() === String(n || "").toLowerCase()); return k ? SUP[k].starters.map((p) => ({ player: p.player, role: p.role })) : []; };
    const row = (x) => { const k = known(x.team), t = k ? R.T.get(k) : null, ro0 = x.team ? rosterFor(canon(x.team), "M8 World Championship/Wildcard") : [], ro1 = ro0.length ? ro0 : x.team ? supOf(canon(x.team)) : [],
        /* data fix (bs2-m05 audit: every M8 roster was empty): the M8 page lists no lineups yet, so fall back to the owner-supplied five, then to the team's latest season roster in our data */
        ro = ro1.length ? ro1 : k && LASTPAGE.get(k) ? rosterFor(k, LASTPAGE.get(k)) : [];
      return { team: x.team ? canon(x.team) : null, via: x.via, inData: !!t, id: t ? safe(k) : null, rating: t ? r3(ratingOf(k)) : null, elo: t ? Math.round(1500 + ratingOf(k) * 173.7) : null, series: t ? [t.w, t.l] : null, region: t?.region || null, crossGames: t ? t.xg || 0 : 0, lowConf: !x.team ? null : !t ? "low confidence: no games in our data" : t.xg ? null : LOWCONF, roster: ro.map((p) => ({ player: p.player, role: p.role })) }; };
    // teams Liquipedia already lists on the M8 page but not yet in the qualification table fill the empty main-stage slots
    const listed = new Set([...M8.main, ...M8.wildcard].filter((x) => x.team).map((x) => canon(x.team).toLowerCase()));
    const extra = Object.keys(ROST["M8 World Championship"] || {}).map(canon).filter((t) => !listed.has(t.toLowerCase()));
    const routeRegions = (via) => (/Indonesia/.test(via) ? ["ID"] : /Philippines/.test(via) ? ["PH"] : /Malaysia/.test(via) ? ["MY"] : /MTC|Turkiye/.test(via) ? ["TR"] : /MENA/.test(via) ? ["MENA"] : /MCC/.test(via) ? ["CIS"] : /AMER/.test(via) ? ["BR", "LATAM", "AMER"] : /\bEA\b|East Asia/.test(via) ? ["EA", "CN", "JP"] : /SEA/.test(via) ? ["PH", "ID", "MY", "SG", "KH", "MM", "TH"] : []);
    const unplaced = [];
    for (const t of extra) { const reg = R.T.get([...R.T.keys()].find((k) => k.toLowerCase() === t.toLowerCase()) || "")?.region; const slot = M8.main.find((x) => !x.team && routeRegions(x.via).includes(reg)) || M8.wildcard.find((x) => !x.team && routeRegions(x.via).includes(reg)); if (slot) slot.team = t; else unplaced.push(t); }
    const main = M8.main.map(row), wild = M8.wildcard.map(row);
    // Wildcard simulation (seeded so a refresh without new data gives the same numbers)
    let seed = 777; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const field = wild.map((w, i) => ({ key: (w.team && known(w.team)) || w.team || `TBD (${w.via}) #${i + 1}`, r: w.rating ?? 0, reg: w.region || `?${i}`, adv: 0 }));
    // same pair chance as every projection; a slot still to be decided counts as an average team, with a wide pull toward 50%
    const memoP = new Map(), simP = (x, y) => { const k = x.key + "|" + y.key; if (!memoP.has(k)) memoP.set(k, lg(RT.has(x.key) && RT.has(y.key) ? pairD(x.key, y.key) : (x.r - y.r) * 0.6)); return memoP.get(k); };
    const N = 20000;
    for (let it = 0; it < N; it++) {
      const order = field.map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]); let runners = null;
      for (const grp of [order.slice(0, 5), order.slice(5, 10)]) {
        const wins = new Map(grp.map((x) => [x, 0]));
        for (let i = 0; i < grp.length; i++) for (let j = i + 1; j < grp.length; j++) { const p = simP(grp[i], grp[j]); if (rnd() < p) wins.set(grp[i], wins.get(grp[i]) + 1); else wins.set(grp[j], wins.get(grp[j]) + 1); }
        const ranked = [...grp].sort((a, b) => wins.get(b) - wins.get(a) || rnd() - 0.5); ranked[0].adv++; (runners ||= []).push([ranked[1], wins.get(ranked[1])]);
      }
      // third slot (Moonton: 3 of 10 advance): the stronger runner-up, as an approximation of the decider match
      const [r1x, r2x] = runners; const pR = simP(r1x[0], r2x[0]); (rnd() < pR ? r1x[0] : r2x[0]).adv++;
    }
    wild.forEach((w, i) => (w.pAdvance = r3(field[i].adv / N)));
    writeJSON(path.join(OUT, "m8.json"), { fetched: M8.fetched, format: M8.wildcardFormat, main, wildcard: wild, alsoListed: unplaced.map((t) => row({ team: t, via: "listed on Liquipedia's M8 page; qualifying slot not confirmed" })),
      lowConfidence: M8LOW, note: "Regions are linked by past international events (M5 to M8, MSC, ESL, Games of the Future, regional qualifiers), so ratings compare across regions, but less surely than inside one league: the fewer the links, the closer a chance is pulled to 50%. Ratings come from each team's games in our data. Slots still to be decided, and teams without games in our data, start at an average rating; Wildcard groups are drawn at random in each simulated run until the real draw is published." });
    console.log(`M8: main ${main.filter((x) => x.team).length}/${main.length}, wildcard ${wild.filter((x) => x.team).length}/${wild.length}`);
  }
}
// ---------------------------------------------------------------- results, accuracy, pre-tip ledger
// why a series was missed: how sure we were, the drafts in the games the favourite lost, its signature hero banned,
// a deciding game, a cross-region match
const SIG = new Map(teamsOut.filter((t) => t.signature).map((t) => [t.name, t.signature.hero]));
// shown series chances are capped at 90% (10% the other way), as on Picks; accuracy checks use the raw numbers
const capS = (p) => Math.min(0.9, Math.max(0.1, p));
// each team's series in date order (our chance for that team, and whether it won), for streaks and upset records in reviews
const poss = (n) => (/s$/i.test(String(n)) ? `${n}'` : `${n}'s`); // PRO Esports' / TNR's
const TEAMLOG = new Map(); R.log.forEach((x, i) => { x.i = i; const aWon = x.m.score[0] > x.m.score[1]; for (const [t, isA] of [[x.A, true], [x.B, false]]) (TEAMLOG.get(t) || TEAMLOG.set(t, []).get(t)).push({ i, p: isA ? x.pS : 1 - x.pS, won: aWon === isA }); });
const priorOf = (t, i) => (TEAMLOG.get(t) || []).filter((e) => e.i < i);
const ORDW = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"], ordw = (n) => ORDW[n] || `${n}th`;
// a lane where one hero won every game and another lost every game for the same team
function heroSwing(x, team, isA) { const won = x.m.games.filter((g) => (g.w === 1) === isA), lost = x.m.games.filter((g) => (g.w === 1) !== isA);
  for (let i = 0; i < 5; i++) { const W = won.map((g) => (isA ? g.h1 : g.h2)[i]).filter(Boolean), L = lost.map((g) => (isA ? g.h1 : g.h2)[i]).filter(Boolean);
    if (W.length >= 1 && L.length >= 2 && new Set(W).size === 1 && new Set(L).size === 1 && W[0] !== L[0]) return `${team} won ${W.length}-0 on ${cap1(W[0])} and lost 0-${L.length} on ${cap1(L[0])} in the ${ROLES[i] === "Jungle" ? "jungle" : ROLES[i] + " lane"}`; }
  return null; }
function whyMissed(x) {
  const aFav = x.pS >= 0.5, fav = aFav ? x.A : x.B, dog = aFav ? x.B : x.A, fp = Math.max(capS(x.pS), 1 - capS(x.pS)), out = [];
  out.push(fp <= 0.55 ? `close to a coin flip: we gave ${fav} only ${Math.round(fp * 100)}%` : fp < 0.6 ? `a narrow call: ${fav} were only ${Math.round(fp * 100)}% favourites` : fp >= 0.75 ? `a real upset: ${fav} were ${Math.round(fp * 100)}% favourites` : `${dog} won as the underdog (${Math.round((1 - fp) * 100)}%)`);
  const lost = x.m.games.filter((g) => (g.w === 1) !== aFav); let draftLost = 0, sigBanned = 0; const sig = SIG.get(fav);
  for (const g of lost) { const gx = GAMEX.get(g); if (gx && g.h1.every(Boolean) && g.h2.every(Boolean)) { const v = pAfter(gx) - lg(partsOf(gx).S); if ((aFav ? -v : v) >= 0.01) draftLost++; } /* the draft tables as they stood before that game */ if (sig && [...(aFav ? g.b2 : g.b1)].includes(sig)) sigBanned++; }
  if (draftLost) out.push(`our draft model favoured ${poss(dog)} picks in ${draftLost} of the ${lost.length} games ${fav} lost`);
  { let k = 0; for (const e of priorOf(fav, x.i).reverse()) { if (e.p >= 0.5 && !e.won) k++; else break; } if (k >= 1) out.push(`${poss(fav)} ${ordw(k + 1)} straight loss as favourite`); }
  { const last = priorOf(dog, x.i).slice(-7), w = last.filter((e) => e.p < 0.5 && e.won).length; if (w >= 1) out.push(`${poss(dog)} ${ordw(w + 1)} win as the underdog in its last ${last.length + 1} series`); }
  // the underdog took away the hero that beat it: banned it in later games it went on to win
  { const favPicks = (g) => (aFav ? g.h1 : g.h2), dogBans = (g) => (aFav ? g.b2 : g.b1), favWon = x.m.games.filter((g) => (g.w === 1) === aFav);
    for (const h of new Set(favWon.flatMap(favPicks).filter(Boolean))) { const firstWin = Math.min(...favWon.filter((g) => favPicks(g).includes(h)).map((g) => g.n)), later = x.m.games.filter((g) => g.n > firstWin && (g.w === 1) !== aFav && (dogBans(g) || []).includes(h)).map((g) => g.n);
      if (later.length >= 2) { out.push(`${dog} banned ${cap1(h)} in games ${later.length > 2 ? later.slice(0, -1).join(", ") + " and " + later.at(-1) : later.join(" and ")} after losing to it, and won them`); break; } } }
  { const sw = heroSwing(x, fav, aFav); if (sw) out.push(sw); }
  if (sigBanned) out.push(`${poss(fav)} signature ${cap1(sig)} was banned in ${sigBanned} of those games`);
  const [s1, s2] = x.m.score; if (x.m.bo > 1 && Math.abs(s1 - s2) === 1 && s1 + s2 === x.m.bo) out.push("lost the deciding game");
  if (x.m.kind === "intl" && R.T.get(x.A)?.region !== R.T.get(x.B)?.region) out.push("cross-region match: ratings between regions are less certain");
  return out.join("; ");
}
// each game's own pre-game win chance (ratings + draft, walk-forward: made before that game was played)
const GAMEP = new Map(ALLG.map((x) => [x.g, pAfter(x)])), GAMEX = new Map(ALLG.map((x) => [x.g, x]));
// one game, in plain words: ratings before the draft, what the drafts changed and why, the side, the length, and our call
const mmss = (t) => { if (!t) return null; /* length not recorded */ const [a, b] = String(t || "").split(":").map(Number); return isFinite(a) ? a + (b || 0) / 60 : null; };
function gameNotes(x, g) { const gx = GAMEX.get(g); if (!gx) return null; const A = x.A, B = x.B, pre = lg(gx.pre), post = pAfter(gx), sk = lg(partsOf(gx).S), wA = g.w === 1, notes = [];
  const drafted = g.h1?.every(Boolean) && g.h2?.every(Boolean);
  if (drafted) { const side = post >= sk ? A : B, parts = gx.D != null ? ["the picked heroes' past pro results, counters and combos"] : [];
    const mv = Math.round((post - sk) * 1000) / 10;
    notes.push(Math.abs(mv) < 1 ? "the drafts were about even" : `the drafts favoured ${side} (${mv > 0 ? "+" : ""}${mv} points for ${A})${parts.length ? `, from ${parts.join(" and ")}` : ""}`);
    if ((pre >= 0.5) !== (post >= 0.5)) notes.push(`recent form and finishing speed swung our call: ratings alone favoured ${pre >= 0.5 ? A : B}, with both added we favoured ${post >= 0.5 ? A : B}`);
    const sigW = SIG.get(wA ? A : B), sigL = SIG.get(wA ? B : A);
    if (sigW && (wA ? g.h1 : g.h2).includes(sigW)) notes.push(`${wA ? A : B} got their signature ${cap1(sigW)}`);
    if (sigL && (wA ? g.b1 : g.b2).includes(sigL)) notes.push(`${poss(wA ? B : A)} signature ${cap1(sigL)} was banned`);
  } else notes.push("no draft recorded for this game, so the call used ratings only");
  const len = mmss(g.len); if (len != null) notes.push(len < 12 ? `a fast game (${g.len}): early pressure decided it` : len >= 18 ? `a long game (${g.len}): it went to the late game` : `a mid-length game (${g.len})`);
  const hit = (post >= 0.5) === wA; notes.push(hit ? `our call held: ${post >= 0.5 ? A : B} at ${Math.round(Math.max(post, 1 - post) * 100)}%` : Math.max(post, 1 - post) < 0.56 ? `close to a coin flip (${Math.round(Math.max(post, 1 - post) * 100)}%), and it went the other way` : `an upset: ${post >= 0.5 ? A : B} were ${Math.round(Math.max(post, 1 - post) * 100)}% favourites for this game`);
  return { pre: r3(pre), post: r3(post), notes }; }
function whyHit(x) {
  const aFav = x.pS >= 0.5, fav = aFav ? x.A : x.B, dog = aFav ? x.B : x.A, fp = Math.max(capS(x.pS), 1 - capS(x.pS)), out = [];
  out.push(fp >= 0.75 ? `a clear favourite delivered: we gave ${fav} ${Math.round(fp * 100)}%` : fp >= 0.6 ? `${fav} won as the favourite (${Math.round(fp * 100)}%)` : `a close call went our way: ${fav} at ${Math.round(fp * 100)}%`);
  const won = x.m.games.filter((g) => (g.w === 1) === aFav); let draftWon = 0, sigPlayed = 0; const sig = SIG.get(fav);
  for (const g of won) { const pg = GAMEP.get(g); if (pg != null && (aFav ? pg : 1 - pg) > 0.5) draftWon++; if (sig && (aFav ? g.h1 : g.h2).includes(sig)) sigPlayed++; }
  if (draftWon) out.push(`our game-by-game picks (ratings plus both drafts) also favoured ${fav} in ${draftWon} of the ${won.length} games they won`);
  if (sigPlayed) out.push(`${fav} got their signature ${cap1(sig)} in ${sigPlayed} of those wins`);
  const [s1, s2] = x.m.score; if (x.m.bo > 1 && Math.min(s1, s2) === 0) out.push(`a clean sweep: ${dog} did not take a game`); else if (x.m.bo > 1 && Math.abs(s1 - s2) === 1 && s1 + s2 === x.m.bo) out.push("won the deciding game");
  return out.join("; ");
}
const results = R.log.map((x) => { const right = (x.pS >= 0.5) === (x.m.score[0] > x.m.score[1]); return { id: safe(x.m.id), date: x.m.date, league: x.m.league, stage: x.m.stage, bo: x.m.bo, a: x.A, b: x.B, score: x.m.score, pSeries: r3(capS(x.pS)), pGame: r3(x.pg), graded: x.warm, close: Math.max(x.pS, 1 - x.pS) < 0.6, right, mvp: x.m.mvp, ...(right ? { whyHit: whyHit(x) } : { why: whyMissed(x) }) }; }).reverse();
// HISTORY: every finished series, with every game (drafts, sides, length, winner) and our predictions before the series and
// before each game. history.json is the index; series/<id>.json holds one series.
{ fs.rmSync(path.join(OUT, "series"), { recursive: true, force: true }); fs.mkdirSync(path.join(OUT, "series"), { recursive: true });
  const idx = [];
  for (const x of R.log) { const id = safe(x.m.id), right = (x.pS >= 0.5) === (x.m.score[0] > x.m.score[1]);
    idx.push([id, x.m.date, x.m.league, x.m.stage, x.A, x.B, x.m.score[0], x.m.score[1], r3(capS(x.pS)), x.warm ? 1 : 0, right ? 1 : 0, Math.max(x.pS, 1 - x.pS) < 0.6 ? 1 : 0]);
    writeJSON(path.join(OUT, "series", id + ".json"), { id, date: x.m.date, league: x.m.league, stage: x.m.stage, bo: x.m.bo, a: x.A, b: x.B, score: x.m.score, pSeries: r3(capS(x.pS)), graded: x.warm, close: Math.max(x.pS, 1 - x.pS) < 0.6, right, mvp: x.m.mvp || null, why: right ? whyHit(x) : whyMissed(x),
      games: x.m.games.map((g) => { const pg = GAMEP.get(g), an = gameNotes(x, g), gx = GAMEX.get(g), pD = gx && gx.D != null ? r3(pAfter(gx)) : null; return { n: g.n, skill: gx && gx.D != null ? Math.round(partsOf(gx).share * 100) : null, w: g.w, len: g.len || null, map: g.map || null, side1: g.side1 || null, pA: pg == null ? null : r3(pg), pLayer: gx ? r3(lg(gx.base)) : null, pD, pre: an?.pre ?? null, notes: an?.notes || [], h1: g.h1, h2: g.h2, b1: g.b1, b2: g.b2 }; }) }); }
  writeJSON(path.join(OUT, "history.json"), idx.reverse()); }
writeJSON(path.join(OUT, "results.json"), results.slice(0, 400));
// LEARNING LEDGER (after every game and every refresh). Every finished game updates team ratings, the hero/combo/counter
// tables and player career records before the next game is predicted; every refresh re-tunes the settings on all history.
// The settings and accuracy are saved once a day in data/mlbb/learning-history.json (kept between runs), so the page can
// show how the model has moved over time.
{ const G = R.log.filter((x) => x.warm), wk = (d) => { const t = new Date(d); t.setUTCHours(0, 0, 0, 0); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const right = (x) => (x.pS >= 0.5) === (x.m.score[0] > x.m.score[1]), won = (x) => (x.m.score[0] > x.m.score[1] ? 1 : 0);
  const weeks = new Map(); for (const x of G) { if (!x.m.date) continue; const k = wk(x.m.date), w = weeks.get(k) || weeks.set(k, { week: k, n: 0, right: 0, brier: 0 }).get(k); w.n++; w.right += right(x) ? 1 : 0; w.brier += (x.pS - won(x)) ** 2; }
  let cn = 0, cr = 0; const timeline = [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)).map((w) => { cn += w.n; cr += w.right; return { week: w.week, n: w.n, acc: r3(w.right / w.n), brier: r3(w.brier / w.n), cumAcc: r3(cr / cn) }; }).slice(-60);
  const cal = [[0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 1.01]].map(([lo, hi]) => { const rows = G.map((x) => (x.pS >= 0.5 ? { p: x.pS, y: won(x) } : { p: 1 - x.pS, y: 1 - won(x) })).filter((r) => r.p >= lo && r.p < hi); return { bucket: `${Math.round(lo * 100)}-${Math.min(100, Math.round(hi * 100))}%`, n: rows.length, said: rows.length ? r3(rows.reduce((a, r) => a + r.p, 0) / rows.length) : null, won: rows.length ? r3(rows.reduce((a, r) => a + r.y, 0) / rows.length) : null }; });
  const byL = new Map(); for (const x of G) { const k = x.m.league, v = byL.get(k) || byL.set(k, { league: k, n: 0, right: 0, brier: 0, last: null }).get(k); v.n++; v.right += right(x) ? 1 : 0; v.brier += (x.pS - won(x)) ** 2; if (!v.last || x.m.date > v.last) v.last = x.m.date; }
  const leagues = [...byL.values()].filter((v) => v.n >= 10).map((v) => ({ league: v.league, n: v.n, acc: r3(v.right / v.n), brier: r3(v.brier / v.n), last: v.last })).sort((a, b) => (b.last || "").localeCompare(a.last || "")).slice(0, 14);
  const last = (days) => { const cut = new Date(now - days * DAY).toISOString(); const rows = G.filter((x) => x.m.date >= cut); return { n: rows.length, right: rows.filter(right).length }; };
  const moverCut = new Date(now - 7 * DAY).toISOString(), movers = [...R.T.values()].filter((t) => t.hist?.length && t.hist.at(-1)[0] >= moverCut).map((t) => { const before = [...t.hist].reverse().find(([d]) => d < moverCut)?.[1] ?? 0, after = t.hist.at(-1)[1]; return { team: t.name, region: t.region, from: Math.round(1500 + before * 173.7), to: Math.round(1500 + after * 173.7), change: Math.round((after - before) * 173.7) }; }).filter((x) => x.change).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 10);
  const lessons = results.filter((x) => x.graded && !x.right).slice(0, 10).map((x) => ({ date: x.date, league: x.league, a: x.a, b: x.b, score: x.score, pSeries: x.pSeries, why: x.why }));
  const today = new Date(now).toISOString().slice(0, 10), HF = path.join(MD, "learning-history.json"), hist = readJSON(HF, []).filter((h) => h.date !== today);
  hist.push({ date: today, rating: "kf", older: RT.older, wd: P.wd, cw: CW, series: R.n, games: R.gn, brier: r3(R.brier), acc: r3(R.acc), gBrier: r3(R.gBrierDraft), regions: Object.fromEntries(Object.entries(RT.regions).map(([k, v]) => [k, r3(v)])) });
  writeJSON(HF, hist.slice(-120));
  // teams running above or below our numbers: wins minus expected wins over their last 10 graded series in the last 60 days (6+)
  const cutOU = new Date(now - 60 * DAY).toISOString(), OU = []; { const per = new Map(); for (const x of G) { if (x.m.date < cutOU) continue; for (const [t, isA] of [[x.A, true], [x.B, false]]) { const p0 = isA ? x.pS : 1 - x.pS, w0 = (x.m.score[0] > x.m.score[1]) === isA ? 1 : 0; (per.get(t) || per.set(t, []).get(t)).push(w0 - p0); } }
    for (const [t, v] of per) { const l10 = v.slice(-10); if (l10.length >= 6) OU.push({ team: t, n: l10.length, diff: r3(l10.reduce((a, b) => a + b, 0)) }); } }
  const overrated = [...OU].sort((a, b) => a.diff - b.diff).slice(0, 6).filter((x) => x.diff <= -1), underrated = [...OU].sort((a, b) => b.diff - a.diff).slice(0, 6).filter((x) => x.diff >= 1);
  writeJSON(path.join(OUT, "learning.json"), { ratedOn: RT.series, overrated, underrated, built: new Date(now).toISOString(), series: R.n, games: R.gn, acc: r3(R.acc), brier: r3(R.brier), gBrier: r3(R.gBrierDraft), heroes: HERO.length, last7: last(7), last30: last(30), timeline, calibration: cal, leagues, movers, lessons, history: hist.slice(-30) }); }
const cal = Array.from({ length: 5 }, (_, i) => ({ lo: 50 + i * 10, hi: 60 + i * 10, n: 0, won: 0 }));
for (const x of R.log.filter((x) => x.warm)) { const p = Math.max(x.pS, 1 - x.pS), won = (x.pS >= 0.5) === (x.m.score[0] > x.m.score[1]), b = cal[Math.min(4, Math.floor((p - 0.5) * 10))]; b.n++; if (won) b.won++; }
const byL = {}; for (const x of R.log.filter((x) => x.warm)) { const c = (byL[x.m.league] ||= { league: x.m.league, n: 0, right: 0, bs: 0 }); c.n++; c.bs += (x.pS - (x.m.score[0] > x.m.score[1] ? 1 : 0)) ** 2; if ((x.pS >= 0.5) === (x.m.score[0] > x.m.score[1])) c.right++; }
const SF = (() => { const rows = R.log.filter((x) => x.warm && x.m.date >= FROZEN_AT && Math.max(x.pS, 1 - x.pS) >= 0.6); const right = rows.filter((x) => (x.pS >= 0.5) === (x.m.score[0] > x.m.score[1])).length; return { since: FROZEN_AT, n: rows.length, right, brier: rows.length ? r3(rows.reduce((a, x) => a + (x.pS - (x.m.score[0] > x.m.score[1] ? 1 : 0)) ** 2, 0) / rows.length) : null }; })();
writeJSON(path.join(OUT, "accuracy.json"), { finalConfig: FINAL, dataFixes: FIXLOG, modelCheck: MODELCHECK, bandWidening: BANDW, draftShadow: DSHADOW, backtest: true, sinceFreeze: SF, graded: R.n, brier: r3(R.brier), logloss: r3(R.ll), winner: r3(R.acc), games: { n: R.gn, brierTeam: r3(R.gBrier), brierDraft: r3(R.gBrierDraft) }, calibration: cal.map((b) => ({ ...b, rate: b.n ? r3(b.won / b.n) : null })),
  byLeague: Object.values(byL).map(({ bs, ...c }) => ({ ...c, winner: r3(c.right / c.n), brier: r3(bs / c.n), low: c.n < 20 })), learned: { ...P, regions: Object.fromEntries(Object.entries(RT.regions).map(([k, v]) => [k, r3(v)])), note: "kf = the team rating's settings (scripts/mlbb/rating.mjs): starting spread of regions and teams, drift per day, new season and roster-change uncertainty, series noise. regions = each region's level in log-odds. wd = weight of the reference draft layer." }, grid: grid.length,
  rule: "Each series is projected only from games before it, then graded. A series counts once both teams have 4+ series in our data." });
// ---------------------------------------------------------------- HIT RATE (hitrate.json) and the priced-pick ledger
// Walk-forward back-test of the pick rule over the past three months: every graded series and game, each chance made
// before it was played (series winner with the 55-60% widening, game 1 and later games before the draft, total maps and
// the reference-only map handicap from the series math). Only chances of 65%+ count as picks. priced155 = saved picks
// whose sportsbook price at save time was 1.55 or more (data/mlbb/books.json, written by
// ODDS_GAME=mlbb node scripts/dota2/odds.mjs); prices are recorded next to a pick, never used to make it.
{
  const rows = [], dec = (x) => x.m.score[0] !== x.m.score[1];
  // same rules as decide-mlbb.mjs picksOf: both teams 6+ series, SW on the calibrated chance, G1 with the blue-side term,
  // TOT and HC from the V9 score model, caps SW/G1 90%, TOT/HC 85%
  for (const x of R.log.filter((x) => x.warm && x.m.date >= WIN0 && dec(x) && Math.min(x.nA, x.nB) >= FINAL.minSeries)) { const m = x.m, aWon = m.score[0] > m.score[1], tag = { intl: m.kind === "intl", m8: /^M8\b/.test(m.league), cross: !!x.cross, date: m.date, newer: m.date >= CUT, sid: m.id };
    const pS = widen(x.pS); rows.push({ mk: "SW", p: Math.min(FINAL.caps.SW, Math.max(pS, 1 - pS)), hit: (pS >= 0.5) === aWon, ...tag });
    for (const g of m.games) { if (m.bo < 2) break; /* best of 1: game 1 is the series pick, never counted twice */ const gx = GAMEX.get(g); if (!gx || (g.w !== 1 && g.w !== 2)) continue; const sd = g.n === 1 ? (g.side1 === "blue" ? 1 : g.side1 === "red" ? -1 : 0) : 0, p = lg(gx.pre + FINAL.g1Blue * sd); rows.push({ mk: g.n === 1 ? "G1" : "GN", p: Math.min(FINAL.caps.G1, Math.max(p, 1 - p)), hit: (p >= 0.5) === (g.w === 1), ...tag }); }
    if (m.bo >= 3) { const sc = seriesV9(x.d, m.bo).scores, L = m.bo === 3 ? 2.5 : m.bo === 5 ? 4.5 : 5.5, tot = m.score[0] + m.score[1], over = Object.entries(sc).filter(([k]) => k.split("-").reduce((a2, b2) => +a2 + +b2, 0) > L).reduce((a2, [, v]) => a2 + v, 0);
      rows.push({ mk: "TOT", p: Math.min(FINAL.caps.TOT, Math.max(over, 1 - over)), hit: (over >= 0.5) === (tot > L), ...tag });
      const need = Math.ceil(m.bo / 2), favA = x.pS >= 0.5, p2 = Object.entries(sc).filter(([k]) => { const [a2, b2] = k.split("-").map(Number); return favA ? a2 === need && a2 - b2 >= 2 : b2 === need && b2 - a2 >= 2; }).reduce((a2, [, v]) => a2 + v, 0), favMargin = favA ? m.score[0] - m.score[1] : m.score[1] - m.score[0];
      rows.push({ mk: "HC", p: Math.min(FINAL.caps.HC, Math.max(p2, 1 - p2)), hit: p2 >= 0.5 ? favMargin >= 2 : favMargin < 2, ...tag }); } }
  // counted = the published markets only (series winner, game 1, total maps); later games (GN) and the handicap are reference
  const sel = rows.filter((r) => r.p >= (r.mk === "TOT" ? FINAL.totT : PICK_T)), counted = sel.filter((r) => ["SW", "G1", "TOT"].includes(r.mk)), hr = (xs) => ({ hit: xs.filter((r) => r.hit).length, rate: xs.length ? r3(xs.filter((r) => r.hit).length / xs.length) : null, n: xs.length, said: xs.length ? r3(xs.reduce((a2, r) => a2 + r.p, 0) / xs.length) : null });
  // 95% range by series-cluster bootstrap (B 2000, fixed seed): whole series are resampled, since picks in one series win or
  // lose together. Display only: it never changes which picks count.
  const boot = (xs, B = 2000, seed = 2026) => { if (!xs.length) return null; const cl = new Map(); for (const r of xs) { const c = cl.get(r.sid) || [0, 0]; c[0] += r.hit ? 1 : 0; c[1]++; cl.set(r.sid, c); }
    const C = [...cl.values()]; let z = seed >>> 0; const rnd = () => ((z = (z * 1664525 + 1013904223) >>> 0) / 4294967296); const v = [];
    for (let b = 0; b < B; b++) { let h = 0, nn = 0; for (let i = 0; i < C.length; i++) { const c = C[Math.floor(rnd() * C.length)]; h += c[0]; nn += c[1]; } v.push(h / nn); } v.sort((p, q) => p - q);
    return { ci95: [r3(v[Math.floor(0.025 * B)]), r3(v[Math.floor(0.975 * B) - 1])], series: C.length, B, seed }; };
  const hrb = (xs) => { const o = hr(xs), b = boot(xs); return b ? { ...o, ci95: b.ci95, series: b.series } : o; };
  const byMarket = {}; for (const mk of ["SW", "G1", "GN", "TOT", "HC"]) byMarket[mk] = { ...hr(sel.filter((r) => r.mk === mk)), ...(mk === "HC" ? { excluded: true, note: "reference only, not counted" } : mk === "GN" ? { excluded: true, note: "later games before the draft: not a published market, not counted" } : {}) };
  // forward ledger: picks saved before the match with any book price found at that time, graded after
  const LF = path.join(MD, "pick-ledger.json"), LED = readJSON(LF, { started: new Date(now).toISOString(), picks: {} }), BOOKS = readJSON(path.join(MD, "books.json"), { fixtures: [] });
  const nkb = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, ""), same = (a2, b2) => { const x = nkb(a2), y = nkb(b2); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
  const fixOf = (p, m) => (BOOKS.fixtures || []).find((fx) => Math.abs(Date.parse(fx.start) - Date.parse(p.date)) < 36 * 3600000 && ((same(fx.a, m.a) || same(fx.aShort, m.a)) && (same(fx.b, m.b) || same(fx.bShort, m.b)) || (same(fx.a, m.b) || same(fx.aShort, m.b)) && (same(fx.b, m.a) || same(fx.bShort, m.a))));
  const priceOf = (p, m) => { const fx = fixOf(p, m); if (!fx) return null; const isA = same(fx.a, p.side) || same(fx.aShort, p.side), L = (fx.lines || []).find((l) => (p.market === "SW" && l.kind === "winner") || (p.market === "G1" && l.kind === "mapWinner" && String(l.map) === "1") || (p.market === "TOT" && l.kind === "totalMaps" && Number(l.line) === p.line)); if (!L) return null;
    const o = p.market === "TOT" ? L.outcomes.find((x) => new RegExp(p.side, "i").test(x.name + " " + x.raw)) : L.outcomes[isA ? 0 : 1]; return o?.price ? { price: o.price, book: fx.book || BOOKS.bookmaker || null, at: fx.fetchedAt || BOOKS.fetched || null } : null; };
  for (const p of picks) { if (p.noPick || Date.parse(p.date) <= now) continue; const m = upcoming.find((u) => u.id === p.id); if (!m) continue; const k = `${p.id}|${p.market}`, prev = LED.picks[k], pr = priceOf(p, m);
    LED.picks[k] = { id: p.id, date: p.date, league: p.league, market: p.market, side: p.side, line: p.line ?? null, pick: p.pick, p: p.p, a: m.a, b: m.b, saved: prev?.saved || new Date(now).toISOString(), price: pr?.price ?? prev?.price ?? null, book: pr?.book ?? prev?.book ?? null }; }
  for (const x of Object.values(LED.picks)) if (x.hit == null) { const m = done.find((d) => d.id === x.id); if (!m) continue; const aWon = m.score[0] > m.score[1], tot = m.score[0] + m.score[1];
    x.hit = x.market === "SW" ? (x.side === m.a) === aWon : x.market === "G1" ? (m.games[0] ? (x.side === m.a) === (m.games[0].w === 1) : null) : x.market === "TOT" ? (x.side === "over") === (tot > x.line) : null; x.graded = new Date(now).toISOString(); }
  writeJSON(LF, LED);
  const fw = Object.values(LED.picks).filter((x) => x.hit === true || x.hit === false), priced = fw.filter((x) => x.price >= 1.55), fr = (xs) => ({ hit: xs.filter((x) => x.hit).length, rate: xs.length ? r3(xs.filter((x) => x.hit).length / xs.length) : null, n: xs.length });
  const sampleGames = R.log.filter((x) => x.warm && x.m.date >= WIN0).reduce((a2, x) => a2 + x.m.games.length, 0);
  writeJSON(path.join(OUT, "hitrate.json"), { all: hr(counted), priced155: { ...fr(priced), note: BOOKS.fixtures?.length ? "saved picks with a book price of 1.55+ at save time, graded" : "no sportsbook prices recorded yet (data/mlbb/books.json missing or empty)" },
    byMarket, domestic: hr(counted.filter((r) => !r.intl)), international: hr(counted.filter((r) => r.intl)), crossRegion: hr(counted.filter((r) => r.cross)), m8: { ...hr(counted.filter((r) => r.m8)), note: "M8 picks in the back-test so far (small sample)", lowConfidence: M8LOW }, forward: fr(fw),
    headline: (() => { const xs = counted.filter((r) => r.newer), o = hr(xs), b = boot(xs); return o.n ? { hits: o.hit, picks: o.n, rate: o.rate, from: CUT.slice(0, 10), to: new Date(now).toISOString().slice(0, 10), short: "Back-test, newer matches", label: "Picks after " + CUT.slice(0, 10) + ", the date the settings were chosen on (back-test)", notTrackRecord: true, ci95: b.ci95, ci95Method: "series-cluster bootstrap, " + b.B + " resamples, seed " + b.seed + ", " + b.series + " series" } : null; })(),
    newerOnly: { since: CUT.slice(0, 10), label: "newer matches, back-test (series after the settings cut)", all: hrb(counted.filter((r) => r.newer)), domestic: hrb(counted.filter((r) => r.newer && !r.intl)), international: hrb(counted.filter((r) => r.newer && r.intl)) },
    windows: { outOfSample: "series after " + CUT.slice(0, 10) + " (settings were chosen on older series); this build's own replay", whole: "whole window " + WIN0.slice(0, 10) + " onward, including the period the settings were chosen on (in-sample)" },
    decider: null, // the Dec 14 settings back-test described the previous rating, so it is no longer shown
    label: "back-test",
    window: [WIN0.slice(0, 10), new Date(now).toISOString().slice(0, 10)], sampleGames, sampleSeries: R.log.filter((x) => x.warm && x.m.date >= WIN0).length, threshold: PICK_T, rule: PICK_RULE,
    basis: "walk-forward: every chance was made before the game or series it grades. Settings were chosen on series before " + CUT.slice(0, 10) + ".", updated: new Date(now).toISOString(), note: "Statistical analysis only, not betting advice." });
  console.log("hit rate", JSON.stringify({ all: hr(counted), byMarket: Object.fromEntries(Object.entries(byMarket).map(([k, v]) => [k, [v.hit, v.n]])), intl: hr(counted.filter((r) => r.intl)), m8: hr(counted.filter((r) => r.m8)), priced155: fr(priced), forward: fr(fw), sampleGames }));
}
// ---------------------------------------------------------------- STATS WINDOWS: team and player profiles per window
// From data/mlbb/profiles (scripts/mlbb/profiles.mjs), trimmed for the site: public-mlbb/data/profiles/<window>/{teams,players}.json.
// These change the stats a page shows; the model's chances always use its own tested settings.
{
  const PD = path.join(MD, "profiles"), POUT = path.join(OUT, "profiles");
  if (fs.existsSync(path.join(PD, "teams.json"))) {
    const PT2 = readJSON(path.join(PD, "teams.json"), {}), PP2 = readJSON(path.join(PD, "players.json"), {}), PM = readJSON(path.join(PD, "meta.json"), {});
    fs.rmSync(POUT, { recursive: true, force: true });
    const LBL = { "3m": "Past 3 months", "4m": "Past 4 months", last10: "Last 10", last15: "Last 15", last20: "Last 20", last30: "Last 30", last50: "Last 50", all: "All-time (reference)" }, index = { windows: [], built: PM.built || null, dataEnd: PM.dataEnd || null, default: "3m" };
    for (const [w, T0] of Object.entries(PT2)) { fs.mkdirSync(path.join(POUT, w), { recursive: true });
      const teams = {}; for (const [k, t] of Object.entries(T0)) teams[k] = { team: t.team, from: t.from, to: t.to, leagues: t.leagues, games: t.games, series: t.series, bySide: t.bySide, lengthSec: t.lengthSec, draftedGames: t.draftedGames, comfortHeroes: t.comfortHeroes, bansFaced: t.bansFaced, bansMade: t.bansMade, whenComfortBanned: t.whenComfortBanned, game1: t.game1, decider: t.decider, markets: t.markets, afterLosingGame1: t.afterLosingGame1, international: { games: t.international?.games, series: t.international?.series }, form: { games: t.form?.games, record: t.form?.record, list: (t.form?.list || []).slice(0, 10).map((r) => ({ date: r.date, league: r.league, opp: r.opp, won: r.won, g: r.g })) }, m8: t.m8 };
      const players = {}; for (const [k, p] of Object.entries(PP2[w] || {})) players[k] = { player: p.player, team: p.team, role: p.role, from: p.from, to: p.to, g: p.g, w: p.w, l: p.l, wr: p.wr, leagues: p.leagues, heroPool: (p.heroPool || []).slice(0, 15), mvp: p.mvp?.games || 0, mvpUnaligned: p.mvp?.unalignedMentions || 0 };
      writeJSON(path.join(POUT, w, "teams.json"), teams); writeJSON(path.join(POUT, w, "players.json"), players);
      index.windows.push({ id: w, label: LBL[w] || w, teams: Object.keys(teams).length, players: Object.keys(players).length, from: PM.windows?.[w]?.from || null, last: PM.windows?.[w]?.last || null }); }
    writeJSON(path.join(POUT, "index.json"), index); console.log(`profiles: ${index.windows.map((x) => `${x.id} ${x.teams}t/${x.players}p`).join(", ")}`);
  } else console.log("profiles: data/mlbb/profiles missing (run node scripts/mlbb/profiles.mjs)");
}
const PT_FILE = path.join(MD, "pretip.json"), PT = readJSON(PT_FILE, { started: new Date().toISOString(), matches: {} });
for (const u of upOut) if (Date.parse(u.date) > now) { const prev = PT.matches[u.id]; PT.matches[u.id] = { ...u, saved: new Date().toISOString(), first: prev?.first || { pSeries: u.pSeries, pGame: u.pGame, saved: new Date().toISOString() } }; } // first = the number we first published
for (const [id, x] of Object.entries(PT.matches)) if (!x.score) { const m = done.find((d) => d.id === id); if (m) { x.score = m.score; x.right = (x.pSeries >= 0.5) === (m.score[0] > m.score[1]); if (x.first) x.rightFirst = (x.first.pSeries >= 0.5) === (m.score[0] > m.score[1]); } }
writeJSON(PT_FILE, PT);
const ptg = Object.values(PT.matches).filter((x) => x.score);
// only 60%+ calls count, as on Picks; too-close saved matches are listed but not counted
const pt60 = ptg.filter((x) => Math.max(x.pSeries, 1 - x.pSeries) >= 0.6), ptClose = ptg.length - pt60.length;
writeJSON(path.join(OUT, "pretip.json"), { calls: pt60.length, right: pt60.filter((x) => x.right).length, close: ptClose, started: PT.started, graded: ptg.length, waiting: Object.values(PT.matches).filter((x) => !x.score).length, winner: ptg.length ? r3(ptg.filter((x) => x.right).length / ptg.length) : null, winnerFirst: ptg.filter((x) => x.first).length ? r3(ptg.filter((x) => x.rightFirst).length / ptg.filter((x) => x.first).length) : null, matches: ptg.slice(-100).reverse() });
const nextEvents = all.filter((m) => !m.done && m.date && Date.parse(m.date) > now).map((m) => m.league);
// ---------------------------------------------------------------- PLAYBOOK and PATCH TRACKER
// Plain rules from our own Liquipedia games, each with its evidence: the rate, the games behind it and a 95% range
// (Wilson). SOLID = the range clears the reference (50%, or the other group); LEAD = it points that way but does not.
{
  const wil = (k, n) => { if (!n) return [0, 1]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), r = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((c - r) / d), r3((c + r) / d)]; };
  const ev = (k, n) => { const ci = wil(k, n); return { k, n, rate: n ? r3(k / n) : null, lo: ci[0], hi: ci[1], tag: ci[0] > 0.5 || ci[1] < 0.5 ? "solid" : "lead" }; };
  const yr = done.filter((m) => Date.parse(m.date) > now - 365 * DAY), rules = [];
  // sides
  let bw = 0, bn = 0; const byMap = {}, byLg = {};
  for (const m of yr) for (const g of m.games) { if (g.side1 !== "blue" && g.side1 !== "red") continue; const blueWon = (g.side1 === "blue") === (g.w === 1); bn++; if (blueWon) bw++;
    if (g.map) { const v = (byMap[g.map.trim()] ||= [0, 0]); v[1]++; if (blueWon) v[0]++; } if (m.kind === "league") { const v = (byLg[m.league] ||= [0, 0]); v[1]++; if (blueWon) v[0]++; } }
  const mapsE = Object.entries(byMap).filter(([, v]) => v[1] >= 30).map(([k, v]) => ({ name: k, ...ev(v[0], v[1]) })).sort((a, b) => b.rate - a.rate);
  const lgE = Object.entries(byLg).filter(([, v]) => v[1] >= 60).map(([k, v]) => ({ name: k, ...ev(v[0], v[1]) })).sort((a, b) => b.rate - a.rate);
  const all = ev(bw, bn);
  rules.push({ id: "sides", group: "Sides", title: all.tag === "solid" ? "First pick (blue side) is a real but small edge" : "First pick (blue side) is close to a coin flip overall",
    stats: [{ v: all.rate, l: `blue side, all games (${all.n})`, ...all }, ...(mapsE[0] ? [{ v: mapsE[0].rate, l: `on ${mapsE[0].name} (${mapsE[0].n})`, ...mapsE[0] }] : []), ...(lgE[0] ? [{ v: lgE[0].rate, l: `in ${lgE[0].name} (${lgE[0].n})`, ...lgE[0] }] : [])],
    tag: all.tag, use: "check the league and the map event before trusting a side edge; across all games it is small.", detail: { maps: mapsE, leagues: lgE } });
  // series
  let lt = 0, ltn = 0, same = 0, sn = 0;
  for (const m of yr) { const gs = m.games.filter((g) => g.w === 1 || g.w === 2); for (let i = 1; i < gs.length; i++) { const prev = gs[i - 1].w; sn++; if (gs[i].w === prev) same++; if (gs[i].side1 === "blue" || gs[i].side1 === "red") { ltn++; const loser = prev === 1 ? 2 : 1; if ((gs[i].side1 === "blue") === (loser === 1)) lt++; } } }
  const ltE = ev(lt, ltn), sameE = ev(same, sn), momPts = Math.round((lg(momFit.b) - 0.5) * 1000) / 10;
  rules.push({ id: "series", group: "Series", title: "The last winner usually wins again, mostly because it is the better team", stats: [{ v: ltE.rate, l: `loser takes first pick next game (${ltE.n})`, ...ltE }, { v: sameE.rate, l: `last winner wins the next game (${sameE.n})`, ...sameE }, { v: null, text: `+${momPts} pts`, l: "extra edge after team strength", tag: momFit.lrStat >= 3.84 ? "solid" : "lead" }],
    tag: "solid", use: "in a live series, update on the score but do not add much extra for momentum: the ratings already explain most of it." });
  // (no draft-order rule: pick order is not in our public data; the private R7 study stays private)
  // heroes: popular is not strong
  const rec = HERO.filter((h) => h.recent.picks >= 40 && h.recent.wr != null).map((h) => { const w = Math.round(h.recent.wr * h.recent.picks); return { h: h.id, pres: h.recent.presence, ...ev(w, h.recent.picks) }; });
  const popular = [...rec].sort((a, b) => b.pres - a.pres).slice(0, 15).sort((a, b) => a.rate - b.rate).slice(0, 3), /* the most contested heroes that win the least */ weak = [...rec].sort((a, b) => a.rate - b.rate).slice(0, 3), strong = [...rec].sort((a, b) => b.rate - a.rate).slice(0, 3);
  rules.push({ id: "popular", group: "Heroes", title: "Popular is not the same as strong", stats: popular.map((x) => ({ v: x.rate, l: `${cap1(x.h)}: ${Math.round(x.pres * 100)}% picked or banned, ${x.n} picks`, hero: x.h, ...x })), tag: popular.some((x) => x.tag === "solid") ? "solid" : "lead",
    use: "do not rate a draft higher just because it has the most contested heroes.", detail: { weak, strong } });
  // bans
  const top2 = [...HERO].sort((a, b) => b.recent.presence - a.recent.presence).slice(0, 2);
  rules.push({ id: "bans", group: "Heroes", title: `${cap1(top2[0]?.id)} and ${cap1(top2[1]?.id)} decide the ban phase`, stats: top2.map((h) => ({ v: h.recent.presence, l: `${cap1(h.id)} picked or banned (${h.recent.picks} picks, ${h.recent.bans} bans)`, hero: h.id, tag: "solid" })), tag: "solid", use: "if either gets through the bans, expect the draft chance to move." });
  // lanes
  const lanes = HERO.filter((h) => (h.recent?.picks || 0) >= 30 && h.bestLane && h.bestLane.length > 1 && h.bestLane[0].n >= 20 && h.bestLane[1].n >= 20 && /* still played: 30+ picks in the last 150 days */ h.bestLane[0].wr - h.bestLane[1].wr >= 0.05).map((h) => { const [a, b] = h.bestLane; const sep = wil(a.w, a.n)[0] > wil(b.w, b.n)[1]; return { h: h.id, a, b, tag: sep ? "solid" : "lead" }; }).sort((x, y) => (y.a.wr - y.b.wr) - (x.a.wr - x.b.wr)).slice(0, 4);
  if (lanes.length) rules.push({ id: "lanes", group: "Lanes", title: "Some flex heroes win more in one lane", stats: lanes.slice(0, 3).map((x) => ({ v: x.a.wr, l: `${cap1(x.h)} ${x.a.r}, ${x.a.n} games all-time (${x.b.r} ${Math.round(x.b.wr * 100)}% in ${x.b.n})`, hero: x.h, tag: x.tag })), tag: lanes.some((x) => x.tag === "solid") ? "solid" : "lead", use: "score a flex hero by the lane it is actually played in.", detail: { lanes } });
  // timing
  const tim = HERO.filter((h) => h.timing && h.timing.ns >= 30 && h.timing.nl >= 30), /* 30+ short and 30+ long games */ early = tim.filter((h) => h.timing.tempo >= 0.08).sort((a, b) => b.timing.tempo - a.timing.tempo).slice(0, 5), late = tim.filter((h) => h.timing.tempo <= -0.08).sort((a, b) => a.timing.tempo - b.timing.tempo).slice(0, 5);
  const lens = yr.flatMap((m) => m.games.map((g) => secs(g.len)).filter(Boolean)).sort((a, b) => a - b), median = lens.length ? Math.round(lens[Math.floor(lens.length / 2)] / 6) / 10 : null;
  writeJSON(path.join(OUT, "playbook.json"), { note: "Our own Liquipedia games, last 365 days (heroes: last 150 days). 95% ranges by the Wilson method.", games: yr.reduce((a, m) => a + m.games.length, 0), rules,
    timing: { median, early: early.map((h) => ({ h: h.id, short: h.timing.short, long: h.timing.long, ns: h.timing.ns, nl: h.timing.nl })), late: late.map((h) => ({ h: h.id, short: h.timing.short, long: h.timing.long, ns: h.timing.ns, nl: h.timing.nl })) },
    cannot: "Draft order (which lane to pick first) is not measured: Liquipedia lists each team's picks by role, not in the order they were made." });
  // patch tracker: watch list, did the last real patch change anything, risers and fallers by date
  const real = LP.patches.filter((p) => !p.manual && Date.parse(p.release) <= now), prevP = real.at(-1), cutP = prevP ? Date.parse(prevP.release) : now - 60 * DAY;
  const win2 = (h, from, to) => { let w = 0, n = 0; for (const m of done) { const t = Date.parse(m.date); if (!(t >= from && t < to)) continue; /* a match without a date belongs to neither side */ for (const g of m.games) { if (g.h1.includes(h)) { n++; if (g.w === 1) w++; } if (g.h2.includes(h)) { n++; if (g.w === 2) w++; } } } return [w, n]; };
  const changed = (prevP?.changes || []).filter((c) => !COSMETIC.has(`${prevP.patch}|${c.hero}`)).map((c) => { const b = win2(c.hero, cutP - 90 * DAY, cutP), a = win2(c.hero, cutP, now + DAY); return { h: c.hero, type: c.type, before: ev(b[0], b[1]), after: ev(a[0], a[1]) }; }).filter((x) => x.before.n + x.after.n > 0);
  const moves = HERO.map((h) => { const b = win2(h.id, cutP - 90 * DAY, cutP), a = win2(h.id, cutP, now + DAY); return { h: h.id, before: ev(b[0], b[1]), after: ev(a[0], a[1]) }; }).filter((x) => x.before.n >= 20 && x.after.n >= 20).map((x) => ({ ...x, d: r3(x.after.rate - x.before.rate) }));
  const sepd = (x) => x.after.lo > x.before.hi || x.after.hi < x.before.lo;
  writeJSON(path.join(OUT, "patch.json"), { heroIds: HERO.map((h) => h.id), cut: prevP ? { patch: prevP.patch, release: prevP.release } : null, current: lastPatch ? { patch: lastPatch.patch, release: lastPatch.release, manual: !!lastPatch.manual } : null,
    patches: LP.patches.slice(-6).reverse().map((p) => ({ patch: p.patch, release: p.release, manual: !!p.manual, system: p.system, changes: p.changes })),
    watch: HERO.filter((h) => h.untested || (lastPatch && h.patches?.some((p) => p.patch === lastPatch.patch))).map((h) => ({ h: h.id, picks: h.sinceChange ? h.sinceChange.picks : h.thisPatch?.picks || 0, patch: h.sinceChange?.patch || null, type: h.sinceChange?.type || h.patches.find((p) => p.patch === lastPatch.patch)?.type || "" })).sort((a, b) => (b.patch === lastPatch?.patch) - (a.patch === lastPatch?.patch)),
    changed, risers: moves.filter((x) => x.d > 0).sort((a, b) => b.d - a.d).slice(0, 5).map((x) => ({ ...x, tag: sepd(x) ? "solid" : "lead" })), fallers: moves.filter((x) => x.d < 0).sort((a, b) => a.d - b.d).slice(0, 5).map((x) => ({ ...x, tag: sepd(x) ? "solid" : "lead" })),
    note: "Before = 90 days before the patch date; after = since. Heroes need 20+ pro games on each side." });
}
{ const SHT = readJSON(path.join(MD, "team-short.json"), {}), out = {}; for (const t of teamsOut) { const s2 = SHT[t.name] || Object.entries(SHT).find(([k]) => k.toLowerCase() === t.name.toLowerCase())?.[1]; if (s2) out[t.name] = s2; } writeJSON(path.join(OUT, "short.json"), out); }
// Player Stats tab: derived files from scripts/mlbb/derive-pstats.mjs, copied as they are
{ const PS = path.join(ROOT, "derived", "mlbb", "pstats"); if (fs.existsSync(PS)) { fs.rmSync(path.join(OUT, "pstats"), { recursive: true, force: true }); fs.cpSync(PS, path.join(OUT, "pstats"), { recursive: true }); } }
// DATA GAPS: none known. Myanmar, Brazil and Latin America moved to new circuits in 2026 (MSL Myanmar, MCT Americas), which are followed.
const GAPS = [];
// how far each pair's chance is pulled toward even (100 = not at all), for Versus and the Draft lab: k[i][j], j < i
{ const t = teamsOut.map((x) => x.name); fs.writeFileSync(path.join(OUT, "pairs.json"), JSON.stringify({ t, k: t.map((a, i) => t.slice(0, i).map((b) => Math.round(RT.pair(a, b).k * 100))) })); }
writeJSON(path.join(OUT, "meta.json"), { gaps: GAPS, cx: 1, bonus: { logit: 0, regions: [] }, band: BAND_ON ? BANDF.pts : [], scoreModel: { id: "V9", ...Q_V9 }, bo7Shrink: BO7T, g1Blue: FINAL.g1Blue, momentum: momFit, patch: lastPatch ? { patch: lastPatch.patch, release: lastPatch.release, changes: lastPatch.changes } : null, patches: LP.patches.slice(-8).reverse().map((p) => ({ patch: p.patch, release: p.release, changes: p.changes.length })), built: new Date().toISOString(), series: done.length, games: totalGames, teams: teamsOut.length, players: playersOut.length, heroes: HERO.length, upcoming: upOut.length, leagues: [...new Set(EVENTS.map((e) => e.league))], ratingScale: "1500 = the average active team; 100 points = up to 64% in a single game, less when we are unsure of a team",
  roles: ROLES, source: "Liquipedia (CC-BY-SA) for matches, drafts and rosters; mlbb.io for ranked-game hero rates and counters. No betting data." });
// RANKED META CARD (Draft lab, test-mlcounters.json draftLabCard): the slice of the newest mlcounters.app snapshot the page
// needs (ranked solo-queue, all players, NOT pro play). Descriptive only: nothing here enters any chance above.
{ const MLC = path.join(MD, "mlcounters"), L0 = readJSON(path.join(MLC, "latest.json"), null), SN = L0?.file ? readJSON(path.join(MLC, L0.file), null) : null;
  if (SN?.heroes) {
    const st = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, ""), ours = new Map(HERO.map((h) => [st(h.id), h.id])), idOf = new Map();
    for (const [k, v] of Object.entries(SN.heroes)) idOf.set(k, ours.get(st(v.name)) || ours.get(st(k)) || String(v.name || k).toLowerCase());
    const mu = (xs) => (xs || []).map((x) => [idOf.get(x.key) || x.key, x.adv]);
    const heroes = {}; for (const [k, v] of Object.entries(SN.heroes)) { const lost = {}; for (const ln of Object.values(v.byLane || {})) for (const x of ln.losesTo || []) { const id = idOf.get(x.key) || x.key; if (lost[id] == null || x.adv < lost[id]) lost[id] = x.adv; }
      heroes[idOf.get(k)] = { name: v.name, url: v.url, wr: v.wr ?? null, pick: v.pick ?? null, ban: v.ban ?? null, arrow: v.patchLatest?.arrow ?? null, verdict: v.patchLatest?.verdict ?? null, patch: v.patchLatest?.version ?? null, trend7: v.trend7 ?? null, dMeta7: v.mover7?.dMeta ?? null, dWr7: v.mover7?.dWr ?? null, counteredBy: mu(v.counteredBy), strongAgainst: mu(v.strongAgainst), laneLosesTo: Object.entries(lost) }; }
    writeJSON(path.join(OUT, "ranked-meta.json"), { title: "Ranked meta (not pro)", label: "Descriptive only: ranked solo-queue data, not used in the pro prediction", source: "mlcounters.app", sourceUrl: "https://www.mlcounters.app", dataAsOf: SN.dataAsOf || L0.dataAsOf, fetchedAt: SN.fetchedAt || L0.fetchedAt, patchVersionCurrent: SN.patchVersionCurrent || null, staleAfterDays: 14, heroes });
    console.log(`ranked meta card: ${Object.keys(heroes).length} heroes, data as of ${SN.dataAsOf}`);
  } else console.log("ranked meta card: no mlcounters snapshot (data/mlbb/mlcounters/latest.json)");
}
console.log(`wrote ${upOut.length} upcoming, ${teamsOut.length} teams, ${playersOut.length} players, ${HERO.length} heroes, ${picks.length} picks`);
