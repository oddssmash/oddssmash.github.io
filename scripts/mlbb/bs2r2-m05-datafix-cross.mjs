// bs2r2-m05: do the round-1 data faults distort the cross-region choice and M8 ratings?
// Same loader/replay shape as rc-m3 (pages + published series, dedupe, home region from latest league, BetBoom RoL = cup).
// Variant FIX applies the faults found in bs2-m05: (1) Alter Ego CN kept apart from Alter Ego (ID); (2) Verso Time rating
// handed to Team Yandex and Virtus.pro rating to Aurevia Team after the old team's last series (same players); (3) Bushido
// Wildcats home TR (4 of 5 starters ex-Eternal Fire TR). cx and region step chosen on OLDER cross series (before 2026-08-14,
// incl. M7, MSC, MCT AMER S1), judged on NEWER. Writes data/mlbb/bs2r2-m05-datafix-cross.json only.
import fs from "node:fs";
import path from "node:path";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb"), PUB = "G:/claude-work/oddssmash/pub";
const rj = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const r5 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1e5) / 1e5);
const lg = (x) => 1 / (1 + Math.exp(-x)), clip = (p) => Math.min(0.999, Math.max(0.001, p));
const SPLIT = "2026-08-14", WEND = "2026-12-14";
const TN = rj(path.join(MD, "team-names.json"));
const ALIAS = { "srg.og": "selangor red giants", srg: "selangor red giants" };
const key0 = (n) => { const l = String(n || "").trim().toLowerCase(); return ALIAS[l] || (TN[l] ? TN[l].toLowerCase() : l); };
const LREG = { "BetBoom RoL": ["CIS", "cup"], MCC: ["CIS", "league"], "MSL MM": ["MM", "league"], "MSL TH": ["TH", "league"], "MPL KH": ["KH", "league"], "MPL ID": ["ID", "league"], "MPL MY": ["MY", "league"], "MPL MENA": ["MENA", "league"], "MPL PH": ["PH", "league"], "MPL SG": ["SG", "league"], "MTC TR": ["TR", "league"], "SURGE EU S3": ["EU", "league"], "Mahar Cup S3": ["MM", "cup"], "GG Fest 2026": ["GGF", "intl"], "MCT AMER 2026": ["AMER", "intl"], "MCT EA 2026": ["EA", "intl"], "MCT SEA 2026": ["SEA", "intl"] };
function load(FIX) {
  const key = (n) => { const l = String(n || "").trim().toLowerCase(); if (FIX && l === "alter ego cn") return "alter ego cn"; return key0(n); };
  const all = [];
  for (const f of fs.readdirSync(path.join(MD, "pages"))) for (const m of rj(path.join(MD, "pages", f)).matches || []) { if (!m.done || !m.games?.length || m.walkover || !m.date) continue; const season = (m.page || "").split("/").slice(0, -1).join("/"); all.push({ id: m.id, date: m.date, league: m.league, bo: m.bo, a: key(m.a), b: key(m.b), score: m.score, kind: m.league === "BetBoom RoL" ? "cup" : m.kind, evRegion: m.region, season, games: m.games.map((g) => g.w) }); }
  const byPair = new Map(); for (const m of all) { const k = [m.a, m.b].sort().join("~"); (byPair.get(k) || byPair.set(k, []).get(k)).push(m); }
  for (const f of fs.readdirSync(path.join(PUB, "mlbb-series"))) { const s = rj(path.join(PUB, "mlbb-series", f)); if (/Women/.test(s.league)) continue; const [evRegion, kind] = LREG[s.league] || ["?", "intl"]; const x = { id: s.id, date: s.date, league: s.league, bo: s.bo, a: key(s.a), b: key(s.b), score: s.score, kind, evRegion, season: s.id.replace(/_\d+$/, ""), games: (s.games || []).map((g) => g.w) }; const k = [x.a, x.b].sort().join("~"); const c = (byPair.get(k) || []).find((m) => !m.hit && Math.abs(Date.parse(m.date) - Date.parse(x.date)) < 36 * 3600e3 && m.score[0] + m.score[1] === x.score[0] + x.score[1]); if (c) c.hit = 1; else all.push(x); }
  const done = all.filter((m) => m.kind !== "women" && !/Women/.test(m.league)).sort((a, b) => a.date.localeCompare(b.date));
  if (FIX) { // rating hand-over after the old team's last series (knowable at that time: same players moved as a unit)
    const last = (t) => done.filter((m) => m.a === t || m.b === t).at(-1)?.date;
    for (const [oldT, newT] of [["verso time", "team yandex"], ["virtus.pro", "aurevia team"]]) { const L = last(oldT); for (const m of done) if (m.date > L) { if (m.a === newT) m.a = oldT + "=>" + newT; if (m.b === newT) m.b = oldT + "=>" + newT; } for (const m of done) { if (m.a === oldT) m.a = oldT + "=>" + newT; if (m.b === oldT) m.b = oldT + "=>" + newT; } }
  }
  return done;
}
const seriesP = (pg, bo) => { if (bo === 2) return null; const need = Math.ceil(bo / 2), memo = new Map(); const f = (a, b) => { if (a === need) return 1; if (b === need) return 0; const k = a * 10 + b; if (memo.has(k)) return memo.get(k); const v = pg * f(a + 1, b) + (1 - pg) * f(a, b + 1); memo.set(k, v); return v; }; return f(0, 0); };
const HOMEFIX = { "bushido wildcats": "TR" };
function replay(done, P, FIX) {
  const T = new Map(), REG = {}, out = [];
  const team = (n, r) => { if (!T.has(n)) T.set(n, { r: 0, n: 0, season: null, region: FIX && HOMEFIX[n] ? HOMEFIX[n] : r }); return T.get(n); };
  for (const m of done) {
    const r0 = m.kind === "intl" ? "~" + m.evRegion : m.evRegion, A = team(m.a, r0), B = team(m.b, r0);
    for (const t of [A, B]) if (m.kind === "league") { t.season = m.season; t.region = m.evRegion; }
    const cl = (r) => String(r).replace(/^~/, ""), cross = cl(A.region) !== cl(B.region);
    const d0 = (A.r + (REG[A.region] || 0) - B.r - (REG[B.region] || 0)) * (cross ? P.cx : 1);
    const y = m.score[0] > m.score[1] ? 1 : m.score[0] < m.score[1] ? 0 : null, pS = seriesP(lg(d0), m.bo);
    if (cross && y != null && pS != null) out.push({ m, pS, y, pg: lg(d0), regA: A.region, regB: B.region, gw: m.games });
    for (const w of m.games) { const yy = w === 1 ? 1 : 0, err = yy - lg(d0); A.r += P.k * err; B.r -= P.k * err; if (cross && (m.kind === "intl" || m.kind === "cup") && !A.region.startsWith("~") && !B.region.startsWith("~")) { REG[A.region] = (REG[A.region] || 0) + P.kr * err; REG[B.region] = (REG[B.region] || 0) - P.kr * err; } }
    A.n++; B.n++;
  }
  return { T, REG, out };
}
const brier = (xs) => (xs.length ? xs.reduce((s, x) => s + (x.pS - x.y) ** 2, 0) / xs.length : null);
const gll = (xs) => { let s = 0, n = 0; for (const x of xs) for (const w of x.gw) { s -= Math.log(clip(w === 1 ? x.pg : 1 - x.pg)); n++; } return n ? s / n : null; };
const res = {};
for (const FIX of [false, true]) {
  const done = load(FIX); const rows = [];
  for (const cx of [0.1, 0.2, 0.3, 0.45, 0.5, 0.75, 1]) for (const kr of [0.04, 0.15]) { const R = replay(done, { k: 0.16, cx, kr }, FIX); const old = R.out.filter((x) => x.m.date < SPLIT), nw = R.out.filter((x) => x.m.date >= SPLIT && x.m.date < WEND); rows.push({ cx, kr, nOld: old.length, nNew: nw.length, olderBrier: r5(brier(old)), newerBrier: r5(brier(nw)), olderGameLL: r5(gll(old)), newerGameLL: r5(gll(nw)), R }); }
  const best = rows.reduce((a, b) => (b.olderBrier < a.olderBrier ? b : a)), bestLL = rows.reduce((a, b) => (b.olderGameLL < a.olderGameLL ? b : a));
  const M8 = ["aurora gaming ph", "team falcons ph", "bigetron by vitality", "natus vincere", "selangor red giants", "team rey", "falcon esports", "vigor apex", "the mongolz", "dreammax e-sports", "team falcons", "aurora gaming", "team spirit", "tenacity", "dianfengyaoguai", "guangzhou gaming", "lyon", "titan esports club ar", "fut esports", "aurevia team", "team yandex", "leon esports th", "alter ego", "alter ego cn", "bushido wildcats"];
  const T = best.R.T; const find = (k) => [...T].find(([n]) => n.endsWith("=>" + k))?.[1] || T.get(k);
  res[FIX ? "fixed" : "asIs"] = { crossSeriesTotal: best.R.out.length, chosenByOlderBrier: { cx: best.cx, kr: best.kr, older: best.olderBrier, newer: best.newerBrier }, chosenByOlderGameLL: { cx: bestLL.cx, kr: bestLL.kr, older: bestLL.olderGameLL, newer: bestLL.newerGameLL }, grid: rows.map(({ R, ...x }) => x), m8RatingsAtChosen: Object.fromEntries(M8.map((k) => { const t = find(k); return [k, t ? { r: r5(t.r), n: t.n, region: t.region } : null]; })), regOffsets: Object.fromEntries(Object.entries(best.R.REG).map(([k, v]) => [k, r5(v)])) };
}
// which cross series change label between variants (same cx/kr)
const idsOf = (FIX) => new Set(replay(load(FIX), { k: 0.16, cx: 0.5, kr: 0.04 }, FIX).out.map((x) => x.m.id));
const A0 = idsOf(false), A1 = idsOf(true);
res.crossLabelChanges = { onlyAsIs: [...A0].filter((x) => !A1.has(x)), onlyFixed: [...A1].filter((x) => !A0.has(x)) };
res.meta = { script: "scripts/mlbb/bs2r2-m05-datafix-cross.mjs", built: new Date().toISOString(), split: SPLIT };
fs.writeFileSync(path.join(MD, "bs2r2-m05-datafix-cross.json"), JSON.stringify(res, null, 1));
const brief = (v) => ({ total: v.crossSeriesTotal, byBrier: v.chosenByOlderBrier, byLL: v.chosenByOlderGameLL, yandex: v.m8RatingsAtChosen["team yandex"], aurevia: v.m8RatingsAtChosen["aurevia team"], alterEgo: v.m8RatingsAtChosen["alter ego"], alterEgoCN: v.m8RatingsAtChosen["alter ego cn"], bushido: v.m8RatingsAtChosen["bushido wildcats"] });
console.log(JSON.stringify({ asIs: brief(res.asIs), fixed: brief(res.fixed), changes: { onlyAsIs: res.crossLabelChanges.onlyAsIs.length, onlyFixed: res.crossLabelChanges.onlyFixed.length, list: res.crossLabelChanges } }, null, 1));
