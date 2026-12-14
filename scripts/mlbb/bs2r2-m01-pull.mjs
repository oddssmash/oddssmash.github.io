// bs2r2-m01: round-2 reconciliation of the cross-region pull (m04 cx vs m09 c vs m11 s/bonus) in ONE parameterisation.
// logit = kT^[cross]*(a_A - a_B) + kR^[cross]*(mu_rA - mu_rB); mu_r ~ N(b_r, tau^2), b_r = bonus for PH/ID/MY else 0.
//   kT = pull of within-region rating gaps across regions (m04 cx, m09 c, m11 s when kR=kT); tau = learned region gaps; bonus = m11 fixed PH/ID/MY prior.
//   form "all": kR = kT (round-1 kappa / site cx scales everything). form "teamOnly": kR = 1 (region gaps are not shrunk).
// OLDER (choice) = every cross-region game 2025-12-01 .. 2026-11-02 (M7, MCT AMER S1, MSC 2026, Aug-Oct 2026). NEWER (confirm) = 2026-11-02 .. 12-14.
// Loader copied from rc-m3/bs2-m01 (read-only). Writes data/mlbb/bs2r2-m01-pull.json only. Run: node scripts/mlbb/bs2r2-m01-pull.mjs
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb");
const PUB = "G:/claude-work/oddssmash/pub";
const WSTART = process.env.WSTART || "2026-09-14", WEND = "2026-12-14";
const rj = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { if (d !== undefined) return d; throw new Error("read " + f); } };
const r5 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1e5) / 1e5);
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const clip = (p) => Math.min(0.999, Math.max(0.001, p));

// ---------------------------------------------------------------- names
const TN = rj(path.join(MD, "team-names.json"), {});
const ALIAS = { "srg.og": "selangor red giants", srg: "selangor red giants", "rakuzan": "rakuzan", "hard grind": "hard grind" };
const key = (n) => { const l = String(n || "").trim().toLowerCase(); const a = ALIAS[l] || (TN[l] ? TN[l].toLowerCase() : l); return a; };
const DISP = new Map(); const seeName = (n) => { const k = key(n); const cur = DISP.get(k); if (!cur || (!/[A-Z]/.test(cur) && /[A-Z]/.test(n))) DISP.set(k, TN[String(n).toLowerCase()] && /[A-Z]/.test(TN[String(n).toLowerCase()]) && !/[A-Z]/.test(n) ? TN[String(n).toLowerCase()] : n); return k; };
const HSHORT = { matilda: "mathilda", paq: "paquito", yss: "yi sun-shin", yi: "yi sun-shin", yz: "yu zhong", yu: "yu zhong", dyr: "dyrroth", kag: "kagura", khu: "khufra", xb: "x.borg", zx: "zhuxin", bea: "beatrix", leo: "leomord", luo: "luo yi", wan: "wanwan", pove: "phoveus", tig: "tigreal", hel: "helcurt", jaw: "jawhead", bal: "balmond", sil: "silvanna", vale: "valentina", valen: "valentina", "wu zetian": "zetian", gatot: "gatotkaca", "popol and kupa": "popol & kupa" }; // same short forms model.mjs expands
const hk = (h) => { const l = String(h || "").trim().toLowerCase(); return HSHORT[l] || l; };

// ---------------------------------------------------------------- load pages
const PAGEKIND = {}; const all = [];
for (const f of fs.readdirSync(path.join(MD, "pages"))) {
  const p = rj(path.join(MD, "pages", f));
  for (const m of p.matches || []) {
    if (!m.done || !m.games?.length || m.walkover || !m.date) continue;
    const season = (m.page || "").split("/").slice(0, -1).join("/").replace(/[\/ ]+/g, "_").replace(/_Regular_Season$|_Group_Stage$/, "");
    all.push({ src: "page", id: m.id, date: m.date, league: m.league, stage: m.stage, bo: m.bo, a: seeName(m.a), b: seeName(m.b), score: m.score, kind: m.league === "BetBoom RoL" ? "cup" : m.kind, evRegion: m.region, season, // BetBoom RoL is an open CIS cup with Turkish teams (FUT, Bushido Wildcats): not their home league
      games: m.games.map((g) => ({ n: g.n, w: g.w, side1: g.side1 || null, h1: (g.h1 || []).map(hk).filter(Boolean), h2: (g.h2 || []).map(hk).filter(Boolean), b1: (g.b1 || []).map(hk).filter(Boolean), b2: (g.b2 || []).map(hk).filter(Boolean) })) });
  }
}
// ---------------------------------------------------------------- load published series (newer, to Dec 13)
const LREG = { "BetBoom RoL": ["CIS", "cup"], MCC: ["CIS", "league"], "MSL MM": ["MM", "league"], "MSL TH": ["TH", "league"], "MPL KH": ["KH", "league"], "MPL ID": ["ID", "league"], "MPL MY": ["MY", "league"], "MPL MENA": ["MENA", "league"], "MPL PH": ["PH", "league"], "MPL SG": ["SG", "league"], "MTC TR": ["TR", "league"], "SURGE EU S3": ["EU", "league"], "Mahar Cup S3": ["MM", "cup"], "GG Fest 2026": ["GGF", "intl"], "GG Fest 2026 Women": ["WOMEN", "women"], "MCT AMER 2026": ["AMER", "intl"], "MCT EA 2026": ["EA", "intl"], "MCT SEA 2026": ["SEA", "intl"] };
const SD = path.join(PUB, "mlbb-series"); const pubS = [];
for (const f of fs.readdirSync(SD)) {
  const s = rj(path.join(SD, f)); const [evRegion, kind] = LREG[s.league] || ["?", "intl"];
  const season = s.id.replace(/_\d+$/, "").replace(/_(Regular_Season|Playoffs|Group_Stage|Play_in|Swiss_Stage|Knockout_Stage|Wildcard|Men_Playoffs|Women_Group_Stage)$/, "");
  pubS.push({ src: "pub", id: s.id, date: s.date, league: s.league, stage: s.stage, bo: s.bo, a: seeName(s.a), b: seeName(s.b), score: s.score, kind, evRegion, season, pSeries: s.pSeries, graded: !!s.graded,
    games: (s.games || []).map((g) => ({ n: g.n, w: g.w, side1: g.side1 || null, pA: g.pA, pre: g.pre, h1: (g.h1 || []).map(hk).filter(Boolean), h2: (g.h2 || []).map(hk).filter(Boolean), b1: (g.b1 || []).map(hk).filter(Boolean), b2: (g.b2 || []).map(hk).filter(Boolean) })) });
}
// ---------------------------------------------------------------- merge + dedupe (date within 36h + same two teams + same game total)
const byPair = new Map(); for (const m of all) { const k = [m.a, m.b].sort().join("~"); (byPair.get(k) || byPair.set(k, []).get(k)).push(m); }
let merged = 0, flipped = 0;
for (const s of pubS) {
  const k = [s.a, s.b].sort().join("~"), cand = (byPair.get(k) || []).find((m) => !m.pub && Math.abs(Date.parse(m.date) - Date.parse(s.date)) < 36 * 3600e3 && m.score[0] + m.score[1] === s.score[0] + s.score[1]);
  if (cand) { merged++; const flip = cand.a !== s.a; if (flip) flipped++; cand.pub = { pSeries: flip ? 1 - s.pSeries : s.pSeries, graded: s.graded, id: s.id, league: s.league, pA: s.games.map((g) => (g.pA == null ? null : flip ? 1 - g.pA : g.pA)), pre: s.games.map((g) => (g.pre == null ? null : flip ? 1 - g.pre : g.pre)) }; cand.league2 = s.league;
    // published draft may exist where page lacks it
    cand.games.forEach((g, i) => { const sg = s.games[i]; if (sg && !g.h1.length && sg.h1.length) { g.h1 = flip ? sg.h2 : sg.h1; g.h2 = flip ? sg.h1 : sg.h2; g.b1 = flip ? sg.b2 : sg.b1; g.b2 = flip ? sg.b1 : sg.b2; } });
  } else { s.pub = { pSeries: s.pSeries, graded: s.graded, id: s.id, league: s.league, pA: s.games.map((g) => g.pA ?? null), pre: s.games.map((g) => g.pre ?? null) }; all.push(s); }
}
const done = all.filter((m) => m.kind !== "women").sort((a, b) => a.date.localeCompare(b.date));
const women = all.filter((m) => m.kind === "women");
const inWin = (m) => m.date >= WSTART && m.date < WEND;

// ---------------------------------------------------------------- team home region: region of most recent league match (else first event region)
const HOME = new Map(); for (const m of done) for (const t of [m.a, m.b]) { if (m.kind === "league") HOME.set(t, m.evRegion); else if (!HOME.has(t)) HOME.set(t, m.kind === "cup" ? m.evRegion : "~" + m.evRegion); }
// "~X" means no home league in data (event region only); treat as its own pseudo-region
const regOf = (t) => HOME.get(t) || "?";
const cleanReg = (r) => String(r).replace(/^~/, "");
// ---------------------------------------------------------------- series math with optional decider shrink
function seriesP(pg, bo, decS = 1, longMul = 1) {
  if (bo === 2) return null;
  if (longMul !== 1 && bo >= 5) pg = lg(logit(clip(pg)) * longMul);
  const need = Math.ceil(bo / 2); const memo = new Map();
  const f = (a, b) => { if (a === need) return 1; if (b === need) return 0; const k = a * 10 + b; if (memo.has(k)) return memo.get(k); const dec = a === need - 1 && b === need - 1 && bo > 1; const p = dec ? 0.5 + decS * (pg - 0.5) : pg; const v = p * f(a + 1, b) + (1 - p) * f(a, b + 1); memo.set(k, v); return v; };
  return f(0, 0);
}
const won = (m) => (m.score[0] > m.score[1] ? 1 : m.score[0] < m.score[1] ? 0 : null);

// ================================================================ bs2-m01 code
const EV_START = "2026-08-14"; // owner max: last 4 months; everything earlier is warm-up only
const inEv = (m) => m.date >= EV_START && m.date < WEND;
const DIAG_START = "2025-12-01"; // pre-window cross-region games (M7, MCT S1, MSC 2026): DIAGNOSTIC ONLY, never used to choose
const M8 = rj(path.join(PUB, "m8.json"), { main: [], wildcard: [] });
const M8REG = {}; for (const t of [...(M8.main || []), ...(M8.wildcard || [])]) if (t.team && t.region) M8REG[key(t.team)] = t.region;
// region of a team: home league region; event-only teams grouped by their event region, except mixed events (INTL/GGF) -> own singleton region
const MIXED = new Set(["INTL", "GGF", "?"]);
const REGION = (t) => { const h = HOME.get(t); if (h && !h.startsWith("~")) return h; if (M8REG[t]) return M8REG[t]; const c = cleanReg(h || "?"); return MIXED.has(c) ? "solo:" + t : c; };
// Gauss-Hermite (probabilists', 9 points) for E[f(x)], x ~ N(m, v)
const GH_X = [-4.512745863399783, -3.20542900285647, -2.07684797867783, -1.02325566378913, 0, 1.02325566378913, 2.07684797867783, 3.20542900285647, 4.512745863399783];
const GH_W = [2.23458440077466e-5, 0.00278914132123177, 0.0499164067652179, 0.244097502894939, 0.406349206349206, 0.244097502894939, 0.0499164067652179, 0.00278914132123177, 2.23458440077466e-5];
const DAY = 86400e3;
const CUT = "2026-11-02T15:00:00.000Z"; // same cut as round 1 (median date of window cross series)
const OLD0 = "2025-12-01";
const BONUS_R = new Set(["PH", "ID", "MY"]);
function run(P) {
  const T = new Map(), R = new Map(); const out = [];
  const tm = (n, t) => { let s = T.get(n); if (!s) { s = { m: 0, v: P.s0 * P.s0, t }; T.set(n, s); } else { s.v += P.qT * P.qT * Math.max(0, t - s.t) / (30 * DAY); s.t = t; } return s; };
  const rg = (r) => { let s = R.get(r); if (!s) { s = { m: (P.bset === "PHID" ? r === "PH" || r === "ID" : BONUS_R.has(r)) ? P.bonus : 0, v: P.tau * P.tau }; R.set(r, s); } return s; };
  for (const m of done) {
    const t = Date.parse(m.date), A = tm(m.a, t), B = tm(m.b, t);
    const ra = REGION(m.a), rb = REGION(m.b), cross = ra !== rb;
    const kT = cross ? P.kT : 1, kR = P.form === "all" ? P.kT : 1;
    const comps = [[A, kT], [B, -kT]]; if (cross) comps.push([rg(ra), kR], [rg(rb), -kR]);
    const mean = () => comps.reduce((s, [c, w]) => s + w * c.m, 0), varr = () => comps.reduce((s, [c, w]) => s + w * w * c.v, 0);
    const m0 = mean(), v0 = varr(); let pg = 0; for (let i = 0; i < 9; i++) pg += GH_W[i] * lg(m0 + Math.sqrt(v0) * GH_X[i]);
    if (cross && m.date >= OLD0 && m.date < WEND) out.push({ m, pg, games: m.games.map((g) => (g.w === 1 ? 1 : 0)), ra, rb });
    for (const g of m.games) { // Laplace rank-1 update along the prediction direction (kT on teams, kR on regions)
      const y = g.w === 1 ? 1 : 0, mu = mean(), v = varr(), p = lg(mu), h = p * (1 - p), den = 1 + h * v;
      for (const [c, w] of comps) { if (c.v <= 0) continue; c.m += w * c.v * (y - p) / den; c.v -= w * w * c.v * c.v * h / den; }
    }
  }
  return { out, R, T };
}
const LL = (p, y) => -Math.log(clip(y ? p : 1 - p));
const SL = { older: (x) => x.m.date < CUT, newer: (x) => x.m.date >= CUT, M7MSC: (x) => x.m.date < "2026-08-14" && /M7|MSC/i.test(x.m.league + " " + x.m.season), winOlder: (x) => x.m.date >= "2026-08-14" && x.m.date < CUT };
function score(R) { const o = {}; for (const [k, f] of Object.entries(SL)) { let s = 0, n = 0, h = 0; for (const x of R.out.filter(f)) for (const y of x.games) { s += LL(x.pg, y); n++; h += (x.pg >= 0.5) === (y === 1) ? 1 : 0; } o[k] = { ll: n ? r5(s / n) : null, hit: n ? r3(h / n) : null, n }; } return o; }
function boot(a, b, f, N = 2000) { const rows = []; for (let i = 0; i < a.out.length; i++) { const x = a.out[i], z = b.out[i]; if (!f(x)) continue; let d = 0; for (const y of x.games) d += LL(x.pg, y) - LL(z.pg, y); rows.push([d, x.games.length]); }
  let seed = 20261214; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const ms = [];
  for (let k = 0; k < N; k++) { let s = 0, n = 0; for (let i = 0; i < rows.length; i++) { const r = rows[Math.floor(rnd() * rows.length)]; s += r[0]; n += r[1]; } ms.push(s / n); } ms.sort((p, q) => p - q);
  return { meanDiff: r5(rows.reduce((s, r) => s + r[0], 0) / rows.reduce((s, r) => s + r[1], 0)), lo90: r5(ms[Math.floor(N * 0.05)]), hi90: r5(ms[Math.floor(N * 0.95)]), pFirstBetter: r3(ms.filter((v) => v < 0).length / N), nSeries: rows.length }; }

const GRID = { form: ["all", "teamOnly"], kT: [0, 0.1, 0.25, 0.45, 0.5, 0.75, 1], tau: [0, 0.25, 0.5, 1], bonus: [0, 0.15, 0.3, 0.5, 0.75, 1, 1.25, 1.5, 2], bset: ["PHIDMY", "PHID"], qT: [0.2, 0.3, 0.4], s0: [1] };
let V = [{}]; for (const [k, vals] of Object.entries(GRID)) V = V.flatMap((v) => vals.map((x) => ({ ...v, [k]: x })));
const t0 = Date.now(); const rows = V.map((P) => { const R = run(P); return { P, S: score(R) }; });
const ord = rows.slice().sort((a, b) => a.S.older.ll - b.S.older.ll); const best = ord[0];
const fmt = (r) => ({ params: r.P, ...r.S });
const pick = (f) => ord.find(f);
// reference points from the three round-1 agents, at the chosen team knobs
const at = (o) => pick((r) => Object.entries(o).every(([k, v]) => r.P[k] === v) && r.P.qT === best.P.qT && r.P.bset === "PHIDMY");
const refs = { site_cx01_all: at({ form: "all", kT: 0.1, tau: 0, bonus: 0 }), m04_cx01_offsets: at({ form: "all", kT: 0.1, tau: 0.25, bonus: 0 }), m09_c045_noOffset: at({ form: "all", kT: 0.45, tau: 0, bonus: 0 }), m11_s0_bonus05: at({ form: "all", kT: 0, tau: 0, bonus: 0.5 }), m01_r1_kappa1_tau025: at({ form: "all", kT: 1, tau: 0.25, bonus: 0 }) };
const Rb = run(best.P); const bootVs = Object.fromEntries(Object.entries(refs).filter(([, r]) => r && r !== best).map(([k, r]) => { const Rr = run(r.P); return [k, { newer: boot(Rb, Rr, SL.newer), olderM7MSC: boot(Rb, Rr, SL.M7MSC) }]; }));
const fam = (k) => GRID[k].map((v) => { const r = pick((x) => x.P[k] === v); return { value: v, best: r.P, older: r.S.older.ll, newer: r.S.newer.ll, M7MSC: r.S.M7MSC.ll, winOlder: r.S.winOlder.ll }; });
const kTcurve = (form) => GRID.kT.map((v) => { const r = pick((x) => x.P.form === form && x.P.kT === v); return { kT: v, tau: r.P.tau, bonus: r.P.bonus, older: r.S.older.ll, newer: r.S.newer.ll, M7MSC: r.S.M7MSC.ll, winOlder: r.S.winOlder.ll }; });
const regPost = [...Rb.R.entries()].filter(([r]) => !r.startsWith("solo:")).map(([r, s]) => ({ region: r, mean: r3(s.m), sd: r3(Math.sqrt(s.v)) })).sort((a, b) => b.mean - a.mean);
// M8 illustration: per-game P for top-two M8 main teams vs each wildcard under the chosen setting (posterior mean, GH over both variances)
const M8T = [...(M8.main || []), ...(M8.wildcard || []).map((t) => ({ ...t, wc: true }))].filter((t) => t.team && Rb.T.get(key(t.team)));
const pv = (x, y) => { const sx = Rb.T.get(key(x.team)), sy = Rb.T.get(key(y.team)), rx = Rb.R.get(REGION(key(x.team))), ry = Rb.R.get(REGION(key(y.team))); const kR = best.P.form === "all" ? best.P.kT : 1;
  const m = best.P.kT * (sx.m - sy.m) + kR * ((rx?.m || 0) - (ry?.m || 0)), v = best.P.kT ** 2 * (sx.v + sy.v) + kR ** 2 * ((rx?.v || 0) + (ry?.v || 0)); let p = 0; for (let i = 0; i < 9; i++) p += GH_W[i] * lg(m + Math.sqrt(v) * GH_X[i]); return r3(p); };
const mains = M8T.filter((t) => !t.wc), wcs = M8T.filter((t) => t.wc);
const m8 = ["Aurora Gaming PH", "Team Falcons PH", "Team Spirit"].map((n) => mains.find((t) => t.team === n)).filter(Boolean).map((t) => ({ team: t.team, vs: wcs.map((w) => [w.team, pv(t, w)]) }));
const res = { generated: "bs2r2-m01 2026-12-14", command: "node scripts/mlbb/bs2r2-m01-pull.mjs", olderRange: [OLD0, CUT], newerRange: [CUT, WEND], nVariants: rows.length, runtimeSec: Math.round((Date.now() - t0) / 1000),
  chosen: fmt(best), runnersUp: ord.slice(1, 6).map(fmt), newerRankOfChosen: rows.slice().sort((a, b) => a.S.newer.ll - b.S.newer.ll).indexOf(best) + 1,
  refs: Object.fromEntries(Object.entries(refs).map(([k, r]) => [k, r ? fmt(r) : null])), bootChosenMinusRef: bootVs,
  kTcurve_all: kTcurve("all"), kTcurve_teamOnly: kTcurve("teamOnly"), families: { form: fam("form"), tau: fam("tau"), bonus: fam("bonus"), bset: fam("bset"), qT: fam("qT") }, regionPosterior: regPost, m8PerGame: m8 };
fs.writeFileSync(path.join(MD, "bs2r2-m01-pull.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify({ chosen: res.chosen, newerRank: res.newerRankOfChosen, runnersUp: res.runnersUp, refs: res.refs, boot: bootVs, kTall: res.kTcurve_all, kTteam: res.kTcurve_teamOnly, fam: res.families, reg: regPost, m8 }));
