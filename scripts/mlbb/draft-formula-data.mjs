// draft-formula-data: shared loader for the draft-formula study. Read-only.
// Merge = rc-m3 rule (series level: same two teams, |date| < 36h, same games total, only ACROSS sources, pages kept),
// hero names = rc-m1/model.mjs rule (HN), strength baseline = rc-m3 BASE walk-forward replay (Elo-like, region offsets,
// season carry, roster-change reset), giving a pre-game logit for every game using only earlier games.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MD = path.join(ROOT, "data", "mlbb");
export const PUB = "G:/claude-work/oddssmash/pub";
export const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { if (d !== undefined) return d; throw new Error("read " + f); } };
export const ROLES = ["EXP", "Jungle", "Mid", "Gold", "Roam"];
export const sg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p));
export const clip = (p) => Math.min(0.999, Math.max(0.001, p));
export const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
export const r5 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1e5) / 1e5);

// ---------- hero names (rc-m1 / model.mjs rule)
export const LP = rj(path.join(MD, "heroes-lp.json"));
const strip = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
const byStrip = new Map(Object.keys(LP.heroes).map((h) => [strip(h), h]));
const SHORT = { matilda: "mathilda", paq: "paquito", yss: "yi sun-shin", yi: "yi sun-shin", yz: "yu zhong", yu: "yu zhong", dyr: "dyrroth", kag: "kagura", khu: "khufra", xb: "x.borg", zx: "zhuxin", bea: "beatrix", leo: "leomord", luo: "luo yi", wan: "wanwan", pove: "phoveus", tig: "tigreal", hel: "helcurt", jaw: "jawhead", bal: "balmond", sil: "silvanna", vale: "valentina", valen: "valentina", "wu zetian": "zetian", gatot: "gatotkaca", rafa: "rafaela" };
const memo = new Map();
export const HN = (h) => { if (!h) return h; if (memo.has(h)) return memo.get(h); let x = h; if (SHORT[String(x).toLowerCase()]) x = SHORT[String(x).toLowerCase()]; const k = strip(x).replace(/and/g, ""); const r = byStrip.get(strip(x)) || [...byStrip].find(([s]) => s.replace(/and/g, "") === k)?.[1] || (k.length >= 4 ? [...byStrip].find(([s]) => s.startsWith(k))?.[1] : null) || x; memo.set(h, r); return r; };
export const NAME = (h) => LP.heroes[h]?.name || h;

// ---------- team names (rc-m3 rule)
const TN = rj(path.join(MD, "team-names.json"), {});
const ALIAS = { "srg.og": "selangor red giants", srg: "selangor red giants" };
export const key = (n) => { const l = String(n || "").trim().toLowerCase(); return ALIAS[l] || (TN[l] ? TN[l].toLowerCase() : l); };
export const DISP = new Map();
const seeName = (n) => { const k = key(n); const full = TN[String(n).toLowerCase()] || n; const cur = DISP.get(k); if (!cur || (!/[A-Z]/.test(cur) && /[A-Z]/.test(full))) DISP.set(k, full); return k; };

const parseLen = (x) => { const [mm, ss] = String(x || "").split(":").map(Number); return Number.isFinite(mm) && Number.isFinite(ss) && ss < 60 ? mm + ss / 60 : null; };
const hs5 = (a) => (Array.isArray(a) && a.length === 5 && a.every(Boolean) ? a.map(HN) : null);
const bans = (a) => (a || []).filter(Boolean).map(HN);
const mapG = (g) => ({ n: g.n, w: g.w, side1: g.side1 || null, len: parseLen(g.len), h1: hs5(g.h1), h2: hs5(g.h2), b1: bans(g.b1), b2: bans(g.b2), pA: g.pA ?? null, pre: g.pre ?? null });

// season page for series files (rc-m2 map), for roster lookup
const SEASON_PAGE = { "MPL KH": "MPL/Cambodia/Season 11", "MPL ID": "MPL/Indonesia/Season 18", "MPL MY": "MPL/Malaysia/Season 18", "MPL PH": "MPL/Philippines/Season 18", "MPL SG": "MPL/Singapore/Season 12", "MPL MENA": "MPL/MENA/Season 10", "MTC TR": "MTC Turkiye Championship/Season 8", "MCC": "MLBB Continental Championships/Season 8", "BetBoom RoL": "BetBoom Rise of Legends/Season 11", "MCT AMER 2026": "MCT/2026/Americas/Split 2", "MCT EA 2026": "MCT/2026/East Asia/Split 2", "MCT SEA 2026": "MCT/2026/Southeast Asia", "MLBB China Masters": "MLBB China Masters/Season 3", "MSL TH": "MLBB Super League/Thailand/Season 2" };
const LREG = { "BetBoom RoL": ["CIS", "cup"], MCC: ["CIS", "league"], "MSL MM": ["MM", "league"], "MSL TH": ["TH", "league"], "MPL KH": ["KH", "league"], "MPL ID": ["ID", "league"], "MPL MY": ["MY", "league"], "MPL MENA": ["MENA", "league"], "MPL PH": ["PH", "league"], "MPL SG": ["SG", "league"], "MTC TR": ["TR", "league"], "SURGE EU S3": ["EU", "league"], "Mahar Cup S3": ["MM", "cup"], "GG Fest 2026": ["GGF", "intl"], "GG Fest 2026 Women": ["WOMEN", "women"], "MCT AMER 2026": ["AMER", "intl"], "MCT EA 2026": ["EA", "intl"], "MCT SEA 2026": ["SEA", "intl"] };
export const TIER1 = new Set(["MPL PH", "MPL ID", "MPL MY", "MPL SG", "MPL KH", "MPL MENA", "MPL LATAM", "MSL TH", "MSL MM", "MTC TR", "MCC", "BetBoom RoL", "MCT SEA 2026", "MCT EA 2026", "MCT AMER 2026", "MLBB China Masters", "M7", "MSC 2026", "MPL BR", "MPL MM", "M8"]);

export function load() {
  const all = [];
  for (const f of fs.readdirSync(path.join(MD, "pages"))) {
    const p = rj(path.join(MD, "pages", f));
    for (const m of p.matches || []) {
      if (!m.done || !m.games?.length || m.walkover || !m.date) continue;
      const season = (m.page || "").split("/").slice(0, -1).join("/");
      const seasonKey = season.replace(/[\/ ]+/g, "_");
      all.push({ src: "page", id: m.id, date: m.date, league: m.league, stage: m.stage, bo: m.bo, a: seeName(m.a), b: seeName(m.b), score: m.score, kind: m.league === "BetBoom RoL" ? "cup" : m.kind, evRegion: m.region, season: seasonKey, seasonPage: season, games: m.games.filter((g) => g.w === 1 || g.w === 2).map(mapG) });
    }
  }
  const SD = path.join(PUB, "mlbb-series"); let pubN = 0;
  const byPair = new Map(); for (const m of all) { const k = [m.a, m.b].sort().join("~"); (byPair.get(k) || byPair.set(k, []).get(k)).push(m); }
  let merged = 0, draftsFilled = 0;
  for (const f of fs.readdirSync(SD).filter((x) => x.endsWith(".json")).sort()) {
    const s = rj(path.join(SD, f)); pubN++; const [evRegion, kind] = LREG[s.league] || ["?", "intl"];
    const a = seeName(s.a), b = seeName(s.b);
    const games = (s.games || []).filter((g) => g.w === 1 || g.w === 2).map(mapG);
    const k = [a, b].sort().join("~");
    const cand = (byPair.get(k) || []).find((m) => m.src === "page" && !m.pub && Math.abs(Date.parse(m.date) - Date.parse(s.date)) < 36 * 3600e3 && m.score[0] + m.score[1] === s.score[0] + s.score[1]);
    if (cand) { merged++; const flip = cand.a !== a; cand.pub = { id: s.id, graded: !!s.graded, pSeries: s.pSeries == null ? null : flip ? 1 - s.pSeries : s.pSeries };
      cand.games.forEach((g, i) => { const q = games[i]; if (!q) return; g.pA = q.pA == null ? null : flip ? 1 - q.pA : q.pA; g.pre = q.pre == null ? null : flip ? 1 - q.pre : q.pre;
        if (!g.h1 && q.h1) { draftsFilled++; g.h1 = flip ? q.h2 : q.h1; g.h2 = flip ? q.h1 : q.h2; g.b1 = flip ? q.b2 : q.b1; g.b2 = flip ? q.b1 : q.b2; if (!g.side1 && q.side1) g.side1 = flip ? (q.side1 === "blue" ? "red" : "blue") : q.side1; }
        if (g.len == null && q.len != null) g.len = q.len; });
    } else {
      const season = s.id.replace(/_\d+$/, "").replace(/_(Regular_Season|Playoffs|Group_Stage|Play_in|Swiss_Stage|Knockout_Stage|Wildcard|Men_Playoffs|Women_Group_Stage)$/, "");
      all.push({ src: "pub", id: s.id, date: s.date, league: s.league, stage: s.stage, bo: s.bo, a, b, score: s.score, kind, evRegion, season, seasonPage: SEASON_PAGE[s.league] || null, games, pub: { id: s.id, graded: !!s.graded, pSeries: s.pSeries } });
    }
  }
  const series = all.filter((m) => m.kind !== "women" && m.games.length).sort((x, y) => x.date.localeCompare(y.date) || String(x.id).localeCompare(String(y.id)));
  return { series, info: { pageSeries: all.filter((m) => m.src === "page").length, pubFiles: pubN, mergedPubIntoPage: merged, pubDraftsFilledIntoPage: draftsFilled, seriesNoWomen: series.length } };
}

// ---------- rosters: season page -> team key -> [player by role index]
export function rosters() {
  const R = {};
  for (const f of fs.readdirSync(path.join(MD, "rosters"))) { const r = rj(path.join(MD, "rosters", f)); const T = {}; for (const [t, ps] of Object.entries(r.teams || {})) { const out = []; for (const x of ps) { if (x.sub || !x.role) continue; const i = ROLES.indexOf(x.role); if (i >= 0 && out[i] == null) out[i] = String(x.page || x.player).toLowerCase(); } if (out.filter(Boolean).length === 5) T[key(t)] = out; } R[r.page] = T; }
  return (teamKey, seasonPage) => (seasonPage && R[seasonPage] ? R[seasonPage][teamKey] || null : null);
}

// ---------- strength baseline: rc-m3 BASE replay. Emits, per game, s = pre-game logit for team a.
// refresh=true recomputes the logit from current ratings before every game (ratings move after each game anyway in rc-m3).
export function strengthReplay(series, opts = {}) {
  const P = { k: 0.16, kNew: 1.5, nNew: 6, carry: 1, RC: 0.5, kr: 0.04, cx: 0.1, refresh: false, ...opts };
  const lineup = rosters();
  const T = new Map(), REG = {};
  const team = (n, r) => { if (!T.has(n)) T.set(n, { r: 0, n: 0, season: null, region: r, lastL: null }); return T.get(n); };
  const cleanReg = (r) => String(r).replace(/^~/, "");
  for (const m of series) {
    const r0 = m.kind === "intl" ? "~" + m.evRegion : m.evRegion, A = team(m.a, r0), B = team(m.b, r0);
    for (const [t, nm] of [[A, m.a], [B, m.b]]) if (m.kind === "league") { if (t.season && t.season !== m.season) { t.r *= P.carry; const L = lineup(nm, m.seasonPage); if (L && t.lastL && L.filter((x) => t.lastL.includes(x)).length <= 2) t.r *= P.RC; } t.season = m.season; t.region = m.evRegion; const L = lineup(nm, m.seasonPage); if (L) t.lastL = L; }
    const cross = cleanReg(A.region) !== cleanReg(B.region);
    m.cross = cross; m.regA = cleanReg(A.region); m.regB = cleanReg(B.region); m.nA = A.n; m.nB = B.n;
    const dOf = () => (A.r + (REG[A.region] || 0) - (B.r + (REG[B.region] || 0))) * (cross ? P.cx : 1);
    const d0 = dOf();
    let wa = 0, wb = 0, prevW = 0;
    for (const g of m.games) {
      const yy = g.w === 1 ? 1 : 0;
      g.s = P.refresh ? dOf() : d0; g.y = yy; g.scoreBefore = [wa, wb]; g.prevW = prevW; // prevW: 1 if a won previous game, -1 if b, 0 first
      const k = P.k * (A.n < P.nNew || B.n < P.nNew ? P.kNew : 1), err = yy - sg(d0);
      A.r += k * err; B.r -= k * err;
      if ((m.kind === "intl" || m.kind === "cup") && cross && !A.region.startsWith("~") && !B.region.startsWith("~")) { REG[A.region] = (REG[A.region] || 0) + P.kr * err; REG[B.region] = (REG[B.region] || 0) - P.kr * err; }
      if (yy) wa++; else wb++; prevW = yy ? 1 : -1;
    }
    A.n++; B.n++;
  }
  return { T, REG };
}

// flatten to drafted games with context
export function games(series) {
  const lineup = rosters(); const out = [];
  for (const m of series) m.games.forEach((g, i) => {
    if (!g.h1 || !g.h2) return;
    out.push({ m, sid: m.id, date: m.date, t: Date.parse(m.date) / 864e5 + g.n * 0.01, league: m.league, tier1: TIER1.has(m.league) || /^M8/.test(m.league), kind: m.kind, cross: m.cross, regA: m.regA, regB: m.regB, a: m.a, b: m.b, bo: m.bo, n: g.n, y: g.y, s: g.s, side1: g.side1, len: g.len, h1: g.h1, h2: g.h2, b1: g.b1, b2: g.b2, pA: g.pA, pre: g.pre, scoreBefore: g.scoreBefore, prevW: g.prevW, prevGame: i > 0 ? m.games[i - 1] : null, LA: lineup(m.a, m.seasonPage), LB: lineup(m.b, m.seasonPage) });
  });
  return out;
}
