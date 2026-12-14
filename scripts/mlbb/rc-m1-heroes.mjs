// rc-m1: reverse-check of hero strength, combos, counters and lanes in pro MLBB (window 2026-09-14 .. data end).
// Reads data/mlbb/pages, heroes-lp.json, ranked-counters.json, official-MPL*.json. Writes data/mlbb/rc-m1-heroes.json.
// Run: node scripts/mlbb/rc-m1-heroes.mjs   (deterministic: seeded RNG for the permutation tests)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MD = path.join(ROOT, "data", "mlbb");
const J = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const ROLES = ["EXP", "Jungle", "Mid", "Gold", "Roam"];
const W0 = "2026-09-14", PREV0 = "2026-06-14";
const T1 = /^(MPL (PH|ID|MY|SG|KH|MENA|LATAM)|MSL TH|MTC TR|MCC|BetBoom RoL|MCT|MLBB China Masters)/;

// ---------- hero names (same matching as model.mjs)
const LP = J(path.join(MD, "heroes-lp.json"));
const strip = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
const byStrip = new Map(Object.keys(LP.heroes).map((h) => [strip(h), h]));
const SHORT = { matilda: "mathilda", paq: "paquito", yss: "yi sun-shin", yi: "yi sun-shin", yz: "yu zhong", yu: "yu zhong", dyr: "dyrroth", kag: "kagura", khu: "khufra", xb: "x.borg", zx: "zhuxin", bea: "beatrix", leo: "leomord", luo: "luo yi", wan: "wanwan", pove: "phoveus", tig: "tigreal", hel: "helcurt", jaw: "jawhead", bal: "balmond", sil: "silvanna", vale: "valentina", "wu zetian": "zetian" };
const memo = new Map();
const HN = (h) => { if (!h) return h; if (memo.has(h)) return memo.get(h); let x = h; if (SHORT[String(x).toLowerCase()]) x = SHORT[String(x).toLowerCase()]; const k = strip(x).replace(/and/g, ""); const r = byStrip.get(strip(x)) || [...byStrip].find(([s]) => s.replace(/and/g, "") === k)?.[1] || (k.length >= 4 ? [...byStrip].find(([s]) => s.startsWith(k))?.[1] : null) || x; memo.set(h, r); return r; };
const NAME = (h) => LP.heroes[h]?.name || h;

// ---------- games: Liquipedia pages + newer per-series files (SERIES_DIR), deduped by teams + game number + date within 36h
const SERIES_DIR = process.env.SERIES_DIR || "G:/claude-work/oddssmash/pub/mlbb-series";
const tk = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// region group by league (domestic) or INTL-* for international events
const GRP = (lgName) => { const L = String(lgName || "");
  const map = [[/^MPL PH/, "PH"], [/^MPL ID/, "ID"], [/^MPL MY/, "MY"], [/^MPL SG/, "SG"], [/^MPL KH/, "KH"], [/^(MPL MM|MSL MM)/, "MM"], [/^MSL TH/, "TH"], [/^MPL MENA/, "MENA"], [/^(MCC|BetBoom)/, "CIS"], [/^MTC/, "TR"], [/^(MPL LATAM|MPL BR)/, "LATAM"], [/China Masters/, "CN"], [/^MCT SEA/, "INTL-MCT-SEA"], [/^MCT EA/, "INTL-MCT-EA"], [/^MCT AMER/, "INTL-MCT-AMER"], [/^MSC/, "INTL-MSC"], [/^M7/, "INTL-M7"], [/^M8/, "INTL-M8"]];
  for (const [re, r] of map) if (re.test(L)) return r; return "OTHER"; };
const parseLen = (x) => { const [mm, ss] = String(x || "").split(":").map(Number); return Number.isFinite(mm) && Number.isFinite(ss) && ss < 60 ? mm + ss / 60 : null; };
const RAW = []; // every finished game, drafted or not
const pushGame = (src, m, g) => { if (g.w !== 1 && g.w !== 2) return; const full = g.h1?.filter(Boolean).length === 5 && g.h2?.filter(Boolean).length === 5;
  RAW.push({ src, full, id: m.id || `${src}:${m.date}:${m.a}:${m.b}`, league: m.league, grp: GRP(m.league), stage: m.stage, bo: m.bo, a: m.a, b: m.b, date: m.date, n: g.n, y: g.w === 1 ? 1 : 0, side1: g.side1, len: parseLen(g.len), h1: full ? g.h1.map(HN) : null, h2: full ? g.h2.map(HN) : null, b1: (g.b1 || []).map(HN).filter(Boolean), b2: (g.b2 || []).map(HN).filter(Boolean), score: m.score }); };
const undated = {}; // finished, drafted page games with no date (cannot be placed in the window)
for (const f of fs.readdirSync(path.join(MD, "pages")).sort()) for (const m of J(path.join(MD, "pages", f)).matches || []) { if (m.done && !m.walkover && !m.date) for (const g of m.games || []) if (g.h1?.filter(Boolean).length === 5) undated[m.league + " " + (m.season || "")] = (undated[m.league + " " + (m.season || "")] || 0) + 1; if (!m.done || m.walkover || !m.date) continue; for (const g of m.games || []) pushGame("pages", m, g); }
let seriesFiles = 0, seriesBad = 0;
if (fs.existsSync(SERIES_DIR)) for (const f of fs.readdirSync(SERIES_DIR).filter((x) => x.endsWith(".json")).sort()) { let s; try { s = J(path.join(SERIES_DIR, f)); } catch { seriesBad++; continue; } seriesFiles++; if (!s.date || !s.games) continue; (s.games || []).forEach((g, i) => pushGame("series", s, { ...g, n: g.n || i + 1 })); }
// dedupe: same unordered teams + game number + |date| <= 36h. Keep a drafted copy over an undrafted one, then pages over series.
const groups = new Map(); const dedupe = { raw: RAW.length, dropped: 0, seriesAddedDrafted: 0 };
for (const g of RAW) { const k = [tk(g.a), tk(g.b)].sort().join("|") + "#" + g.n; const arr = groups.get(k) || []; const t = Date.parse(g.date); const hit = arr.find((x) => Math.abs(Date.parse(x.date) - t) <= 36 * 3600e3);
  if (!hit) { arr.push(g); groups.set(k, arr); continue; } dedupe.dropped++;
  const better = (g.full && !hit.full) || (g.full === hit.full && g.src === "pages" && hit.src !== "pages"); if (better) { if (tk(g.a) !== tk(hit.a)) { /* same game, teams swapped */ } arr[arr.indexOf(hit)] = g; } }
const G = []; for (const arr of groups.values()) for (const g of arr) if (g.full) { G.push(g); if (g.src === "series") dedupe.seriesAddedDrafted++; }
G.sort((x, y) => x.date.localeCompare(y.date) || x.n - y.n);
const T1x = new RegExp(T1.source + "|^MSL MM");
const WIN = G.filter((g) => g.date >= W0 && T1x.test(g.league));
const NONT1 = {}; for (const g of G) if (g.date >= W0 && !T1x.test(g.league)) NONT1[g.league] = (NONT1[g.league] || 0) + 1;
const PREV = G.filter((g) => g.date >= PREV0 && g.date < W0);
const OLD = G.filter((g) => g.date < W0);
const mid = WIN[Math.floor(WIN.length / 2)].date;
const H1 = WIN.filter((g) => g.date < mid), H2 = WIN.filter((g) => g.date >= mid);

// ---------- stats helpers
const lg = (p) => Math.log(p / (1 - p)), sg = (x) => 1 / (1 + Math.exp(-x));
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const wilson = (w, n, z = 1.96) => { if (!n) return [null, null]; const p = w / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - h), r3(c + h)]; };
const shr = (w, n, k = 20) => (w + k / 2) / (n + k);
const pearson = (xs, ys) => { const n = xs.length; if (n < 3) return null; const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n; let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; } return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null; };
const rank = (a) => { const s = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = new Array(a.length); for (let i = 0; i < s.length;) { let j = i; while (j + 1 < s.length && s[j + 1][0] === s[i][0]) j++; for (let k = i; k <= j; k++) r[s[k][1]] = (i + j) / 2; i = j + 1; } return r; };
const spearman = (x, y) => pearson(rank(x), rank(y));
let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const shuffle = (a) => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const sides = (g, y = g.y) => [[g.h1, g.b1, y, g.side1 === "blue"], [g.h2, g.b2, 1 - y, g.side1 === "red"]];

// hero table for a set of games
function heroTab(games, ys) {
  const T = new Map(), get = (h) => T.get(h) || (T.set(h, { p: 0, w: 0, b: 0, pos: [0, 0, 0, 0, 0], posw: [0, 0, 0, 0, 0], blueP: 0, res: 0, lenSum: 0, lenN: 0 }), T.get(h));
  games.forEach((g, gi) => { const y = ys ? ys[gi] : g.y; for (const [hs, bs, w, blue] of sides(g, y)) { hs.forEach((h, i) => { const v = get(h); v.p++; v.w += w; v.pos[i]++; v.posw[i] += w; if (blue) v.blueP++; if (g.len) { v.lenSum += g.len; v.lenN++; } }); bs.forEach((h) => get(h).b++); } });
  return T;
}
const N = WIN.length;

// ---------- 0. data, leagues, patches, role mapping
const leagues = {}; for (const g of WIN) leagues[g.league] = (leagues[g.league] || 0) + 1;
const patches = LP.patches.filter((p) => p.release >= "2026-08-01").map((p) => p.patch + " " + p.release);
const pat = (d) => (d < "2026-09-16" ? "2.1.95a (pre 2.2.16)" : d < "2026-10-14" ? "2.2.16" : d < "2026-11-11" ? "2.2.16a" : "after 2026-11-11 (patch list not fetched; unknown)");
const patchSplit = {}; for (const g of WIN) patchSplit[pat(g.date)] = (patchSplit[pat(g.date)] || 0) + 1;
const roleMap = ROLES.map((r, i) => { let ok = 0, n = 0; for (const g of WIN) for (const hs of [g.h1, g.h2]) { const l = LP.heroes[hs[i]]?.lane; if (!l) continue; n++; if (l.toLowerCase() === r.toLowerCase()) ok++; } return { pos: i, role: r, laneMatch: r3(ok / n), n }; });
const unknownHeroes = [...new Set(WIN.flatMap((g) => [...g.h1, ...g.h2]).filter((h) => !LP.heroes[h]))];

// ---------- team-strength control (leave-one-match-out shrunk game win rate inside the window)
const TS = new Map(); for (const g of WIN) for (const [t, w] of [[g.a, g.y], [g.b, 1 - g.y]]) { const v = TS.get(t) || { n: 0, w: 0, m: new Map() }; v.n++; v.w += w; const mm = v.m.get(g.id) || [0, 0]; mm[0]++; mm[1] += w; v.m.set(g.id, mm); TS.set(t, v); }
const tstr = (t, id) => { const v = TS.get(t), mm = v.m.get(id); return (v.w - mm[1] + 5) / (v.n - mm[0] + 10); };
for (const g of WIN) g.pT = sg(lg(tstr(g.a, g.id)) - lg(tstr(g.b, g.id)));

// ---------- 1. hero rates
const HT = heroTab(WIN), HTa = heroTab(H1), HTb = heroTab(H2), HTp = heroTab(PREV), HTo = heroTab(OLD);
// team-adjusted residual: sum of (y - pT) for the hero's side
for (const g of WIN) for (const [hs, , w] of sides(g)) { const e = hs === g.h1 ? g.pT : 1 - g.pT; hs.forEach((h) => { HT.get(h).res += w - e; }); }
const heroRow = (h, v) => ({ hero: NAME(h), key: h, picks: v.p, bans: v.b, pickRate: r3(v.p / N), banRate: r3(v.b / N), contest: r3((v.p + v.b) / N), wr: r3(v.w / v.p), wilson: wilson(v.w, v.p), shrunk20: r3(shr(v.w, v.p)), teamAdj: r3(v.p ? v.res / v.p : null), mainRole: ROLES[v.pos.indexOf(Math.max(...v.pos))], posShare: v.pos.map((x) => r3(v.p ? x / v.p : 0)), blueShare: r3(v.p ? v.blueP / v.p : null), meanLen: r3(v.lenN ? v.lenSum / v.lenN : null), h1: { p: HTa.get(h)?.p || 0, shr: r3(HTa.get(h) ? shr(HTa.get(h).w, HTa.get(h).p) : null) }, h2: { p: HTb.get(h)?.p || 0, shr: r3(HTb.get(h) ? shr(HTb.get(h).w, HTb.get(h).p) : null) }, prev3m: { p: HTp.get(h)?.p || 0, shr: r3(HTp.get(h) ? shr(HTp.get(h).w, HTp.get(h).p) : null) } });
const heroes = [...HT].map(([h, v]) => heroRow(h, v)).sort((x, y) => y.contest - x.contest);
const top20 = heroes.filter((r) => r.picks >= 30).sort((x, y) => y.shrunk20 - x.shrunk20).slice(0, 20);

// stability of hero win rates: half vs half, window vs previous 3 months, raw and shrunk
function stab(A, B, min) { const xs = [], ys = [], xr = [], yr = []; for (const [h, v] of A) { const u = B.get(h); if (!u || v.p < min || u.p < min) continue; xs.push(shr(v.w, v.p)); ys.push(shr(u.w, u.p)); xr.push(v.p); yr.push(u.p); } return { heroes: xs.length, wrPearson: r3(pearson(xs, ys)), wrSpearman: r3(spearman(xs, ys)), pickSpearman: r3(spearman(xr, yr)) }; }
const pickStab = (A, B, nA, nB) => { const hs = [...new Set([...A.keys(), ...B.keys()])]; return r3(spearman(hs.map((h) => ((A.get(h)?.p || 0) + (A.get(h)?.b || 0)) / nA), hs.map((h) => ((B.get(h)?.p || 0) + (B.get(h)?.b || 0)) / nB))); };
// null for the half-vs-half win-rate correlation: shuffle outcomes inside the window, 200 times
const nullStab = []; for (let k = 0; k < 200; k++) { const ys = shuffle(WIN.map((g) => g.y)); const a = heroTab(H1, ys.slice(0, H1.length)), b = heroTab(H2, ys.slice(H1.length)); nullStab.push(stab(a, b, 20).wrPearson); }
nullStab.sort((a, b) => a - b);
const stability = { halfSplitDate: mid, h1Games: H1.length, h2Games: H2.length, prev3mGames: PREV.length, olderGames: OLD.length,
  halves_min20: stab(HTa, HTb, 20), window_vs_prev3m_min20: stab(HT, HTp, 20), window_vs_older_min30: stab(HT, HTo, 30),
  contestSpearman_halves: pickStab(HTa, HTb, H1.length, H2.length), contestSpearman_window_vs_prev3m: pickStab(HT, HTp, N, PREV.length),
  nullHalvesWrPearson_p95: r3(nullStab[189]), nullHalvesWrPearson_median: r3(nullStab[100]) };

// predictive test: hero strength fitted on H1 (shrunk), predicting H2 winners, with and without team strength
function predTest(train, test, k) { const T = heroTab(train), s = (h) => { const v = T.get(h); return v ? lg(shr(v.w, v.p, k)) : 0; }; let bb = 0, bd = 0, bt = 0, btd = 0, acc = 0, n = 0; const xs = [], ys = [];
  for (const g of test) { const d = g.h1.reduce((a, h) => a + s(h), 0) - g.h2.reduce((a, h) => a + s(h), 0); xs.push(d); ys.push(g.y); }
  // one scale factor fitted on train (in-sample) by grid
  const trainX = train.map((g) => g.h1.reduce((a, h) => a + s(h), 0) - g.h2.reduce((a, h) => a + s(h), 0));
  let best = 0, bl = Infinity; for (let c = 0; c <= 2; c += 0.05) { let l = 0; train.forEach((g, i) => { const p = sg(c * trainX[i]); l += (p - g.y) ** 2; }); if (l < bl) { bl = l; best = c; } }
  test.forEach((g, i) => { const p = sg(best * xs[i]); bb += 0.25; bd += (p - g.y) ** 2; if ((p > 0.5) === (g.y === 1)) acc++; const pt = g.pT ?? 0.5; bt += (pt - g.y) ** 2; btd += (sg(lg(pt) + best * xs[i] * 0.5) - g.y) ** 2; n++; });
  return { trainGames: train.length, testGames: n, scale: r3(best), brierCoin: r3(bb / n), brierDraft: r3(bd / n), accDraft: r3(acc / n), brierTeam: r3(bt / n), brierTeamPlusHalfDraft: r3(btd / n), corrDraftEdgeVsWin: r3(pearson(xs, ys)) }; }
const predictive = { h1_to_h2: predTest(H1, H2, 20), prev3m_to_window: predTest(PREV, WIN, 20), note: "In-sample scale on train; pT (team strength) is leave-one-match-out inside the window, so brierTeam is optimistic." };

// ---------- 2. strength by role (hero at position i)
const byRole = ROLES.map((r, i) => { const rows = []; for (const [h, v] of HT) if (v.pos[i] >= 20) rows.push({ hero: NAME(h), n: v.pos[i], wr: r3(v.posw[i] / v.pos[i]), shrunk20: r3(shr(v.posw[i], v.pos[i])), wilson: wilson(v.posw[i], v.pos[i]) }); rows.sort((a, b) => b.shrunk20 - a.shrunk20); return { role: r, heroesN20: rows.length, best: rows.slice(0, 5), worst: rows.slice(-3) }; });
// flex heroes: played at 2+ positions with >=20% share each
const flex = heroes.filter((r) => r.picks >= 30 && r.posShare.filter((x) => x >= 0.2).length >= 2).map((r) => ({ hero: r.hero, picks: r.picks, posShare: Object.fromEntries(ROLES.map((x, i) => [x, r.posShare[i]]).filter(([, v]) => v >= 0.05)), shrunk20: r.shrunk20 }));

// ---------- 3. regions
const ORDER = ["PH", "ID", "MY", "SG", "KH", "MM", "TH", "MENA", "CIS", "TR", "LATAM", "CN", "INTL-MCT-SEA", "INTL-MCT-EA", "INTL-MCT-AMER", "INTL-MSC", "INTL-M7", "INTL-M8", "OTHER"];
const REGS = [...new Set(WIN.map((g) => g.grp))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
const regMeta = {}; const regTabs = {};
for (const R of REGS) { const gs = WIN.filter((g) => g.grp === R), T = heroTab(gs); regTabs[R] = { T, n: gs.length, gs }; regMeta[R] = { games: gs.length, uniqueHeroesPicked: [...T].filter(([, v]) => v.p).length, topContest: [...T].map(([h, v]) => [NAME(h), r3((v.p + v.b) / gs.length)]).sort((a, b) => b[1] - a[1]).slice(0, 5), blueWr: (() => { let w = 0, n = 0; for (const g of gs) if (g.side1 === "blue" || g.side1 === "red") { n++; w += (g.side1 === "blue") === (g.y === 1) ? 1 : 0; } return { n, wr: r3(w / n), wilson: wilson(w, n) }; })() }; }
const allH = [...HT.keys()], vec = (T, n) => allH.map((h) => ((T.get(h)?.p || 0) + (T.get(h)?.b || 0)) / n);
const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return d / Math.sqrt(x * y); };
// within-region half-vs-half similarity (baseline) vs between-region similarity
const within = [], between = [];
for (const R of REGS) { const gs = regTabs[R].gs; if (gs.length < 60) continue; const m2 = gs[Math.floor(gs.length / 2)].date, a = gs.filter((g) => g.date < m2), b = gs.filter((g) => g.date >= m2); if (a.length < 25 || b.length < 25) continue; within.push([R, r3(cos(vec(heroTab(a), a.length), vec(heroTab(b), b.length)))]); }
for (let i = 0; i < REGS.length; i++) for (let j = i + 1; j < REGS.length; j++) if (regTabs[REGS[i]].n >= 40 && regTabs[REGS[j]].n >= 40) between.push([REGS[i] + "-" + REGS[j], r3(cos(vec(regTabs[REGS[i]].T, regTabs[REGS[i]].n), vec(regTabs[REGS[j]].T, regTabs[REGS[j]].n)))]);
const avg = (a) => r3(a.reduce((s, x) => s + x[1], 0) / a.length);
// win-rate heterogeneity across regions: chi-square per hero vs pooled, count p<0.05 (expect 5% by chance)
const chiP = (x, df) => { // upper tail of chi-square via Wilson-Hilferty
  if (df <= 0) return 1; const z = (Math.pow(x / df, 1 / 3) - (1 - 2 / (9 * df))) / Math.sqrt(2 / (9 * df)); return 0.5 * erfc(z / Math.SQRT2); };
function erfc(x) { const t = 1 / (1 + 0.5 * Math.abs(x)), r = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))); return x >= 0 ? r : 2 - r; }
let hetTested = 0, hetSig = 0; const hetList = [];
for (const [h, v] of HT) { if (v.p < 60) continue; const p0 = v.w / v.p; let chi = 0, df = -1; const per = []; for (const R of REGS) { const u = regTabs[R].T.get(h); if (!u || u.p < 10) continue; df++; const e = u.p * p0; chi += (u.w - e) ** 2 / (e * (1 - p0)); per.push([R, u.p, r3(u.w / u.p)]); } if (df < 2) continue; hetTested++; const p = chiP(chi, df); if (p < 0.05) { hetSig++; hetList.push({ hero: NAME(h), p: r3(p), per }); } }
const regions = { meta: regMeta, contestCosine_withinRegionHalves_mean: avg(within), contestCosine_betweenRegions_mean: avg(between), within, betweenLowest: between.sort((a, b) => a[1] - b[1]).slice(0, 5), betweenHighest: between.slice(-5), wrHeterogeneity: { heroesTested: hetTested, sigAt05: hetSig, expectedByChance: r3(hetTested * 0.05), list: hetList } };

// ---------- 4-6. pairs, counters, lanes with permutation nulls
function pairish(games, ys, kind) { // returns Map key -> {n, w, e}
  const T = heroTab(games, ys), s = (h) => lg(shr(T.get(h).w, T.get(h).p)), M = new Map();
  const add = (k, w, e) => { const v = M.get(k) || { n: 0, w: 0, e: 0, v: 0 }; v.n++; v.w += w; v.e += e; v.v += e * (1 - e); M.set(k, v); };
  games.forEach((g, gi) => { const y = ys ? ys[gi] : g.y;
    if (kind === "pair") for (const [hs, , w] of sides(g, y)) for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) { const [a, b] = [hs[i], hs[j]].sort(); add(a + "+" + b, w, sg(s(a) + s(b))); }
    if (kind === "vs") for (const a of g.h1) for (const b of g.h2) { if (a < b) add(a + ">" + b, y, sg(s(a) - s(b))); else add(b + ">" + a, 1 - y, sg(s(b) - s(a))); }
    if (kind === "lane") for (let i = 0; i < 5; i++) { const a = g.h1[i], b = g.h2[i]; if (a === b) continue; if (a < b) add(ROLES[i] + ":" + a + ">" + b, y, sg(s(a) - s(b))); else add(ROLES[i] + ":" + b + ">" + a, 1 - y, sg(s(b) - s(a))); }
  });
  return M; }
const zOf = (v) => (v.w - v.e) / Math.sqrt(Math.max(v.v, 1e-9));
function pairStudy(kind, mins) {
  const M = pairish(WIN, null, kind), Ma = pairish(H1, null, kind), Mb = pairish(H2, null, kind), Mp = pairish(PREV, null, kind);
  const out = { kind, distinct: M.size, byMin: {} };
  // permutation null: how many keys with n>=min reach |z|>=2.58 when outcomes are shuffled
  const PERM = 100, nullCounts = Object.fromEntries(mins.map((m) => [m, []]));
  for (let k = 0; k < PERM; k++) { const ys = shuffle(WIN.map((g) => g.y)), P = pairish(WIN, ys, kind); for (const m of mins) { let c = 0; for (const v of P.values()) if (v.n >= m && Math.abs(zOf(v)) >= 2.58) c++; nullCounts[m].push(c); } }
  for (const m of mins) { const keys = [...M].filter(([, v]) => v.n >= m); const sig = keys.filter(([, v]) => Math.abs(zOf(v)) >= 2.58); const nc = nullCounts[m].sort((a, b) => a - b);
    // half-vs-half: lift correlation where both halves have >= m/2
    const xs = [], ys2 = []; for (const [key] of keys) { const a = Ma.get(key), b = Mb.get(key); if (a && b && a.n >= m / 2 && b.n >= m / 2) { xs.push((a.w - a.e) / a.n); ys2.push((b.w - b.e) / b.n); } }
    const xp = [], yp = []; for (const [key, v] of keys) { const u = Mp.get(key); if (u && u.n >= m / 2) { xp.push((v.w - v.e) / v.n); yp.push((u.w - u.e) / u.n); } }
    out.byMin[m] = { keys: keys.length, observedSig258: sig.length, nullSig258_median: nc[Math.floor(PERM / 2)], nullSig258_p95: nc[Math.floor(PERM * 0.95)], liftCorr_halves: { n: xs.length, r: r3(pearson(xs, ys2)) }, liftCorr_window_vs_prev3m: { n: xp.length, r: r3(pearson(xp, yp)) } }; }
  // candidates: n>=minR, |z|>=2.58, same sign in both halves and in prev 3 months (if present)
  const minR = mins[mins.length - 1];
  const fmt = (key) => key.replace(/^([A-Za-z]+):/, "$1: ").split(/([+>])/).map((t) => (t === "+" || t === ">" ? (t === "+" ? " + " : " vs ") : NAME(t.replace(/^[A-Za-z]+: /, "")) )).join("");
  const rows = [...M].filter(([, v]) => v.n >= mins[0]).map(([key, v]) => { const a = Ma.get(key), b = Mb.get(key), p = Mp.get(key), L = (x) => (x ? r3((x.w - x.e) / x.n) : null); return { key, label: (kind === "lane" ? key.split(":")[0] + ": " : "") + key.replace(/^[A-Za-z]+:/, "").split(/[+>]/).map(NAME).join(kind === "pair" ? " + " : " vs "), n: v.n, wr: r3(v.w / v.n), expected: r3(v.e / v.n), lift: r3((v.w - v.e) / v.n), z: r3(zOf(v)), wilson: wilson(v.w, v.n), h1: a ? [a.n, L(a)] : null, h2: b ? [b.n, L(b)] : null, prev3m: p ? [p.n, L(p)] : null }; });
  const sgn = (x) => (x == null ? 0 : Math.sign(x));
  out.reliable = rows.filter((r) => r.n >= minR && Math.abs(r.z) >= 2.58 && r.h1 && r.h2 && sgn(r.h1[1]) === sgn(r.lift) && sgn(r.h2[1]) === sgn(r.lift) && (!r.prev3m || r.prev3m[0] < 5 || sgn(r.prev3m[1]) === sgn(r.lift)));
  out.topByZ = rows.filter((r) => r.n >= mins[0]).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 8);
  out.mostCommon = rows.sort((a, b) => b.n - a.n).slice(0, 5);
  void fmt; return out; }
const pairs = pairStudy("pair", [10, 20, 30]);
const counters = pairStudy("vs", [10, 20, 30]);
const lanes = pairStudy("lane", [8, 15, 25]);

// ranked counters vs pro: for ranked "by" lists (hero X is countered by Y), Y's pro record vs X
const RK = J(path.join(MD, "ranked-counters.json")).heroes, VS = pairish(WIN, null, "vs");
let rkN = 0, rkW = 0, rkE = 0, rkPairs = 0; const rkWr = [], proWr = [];
for (const v of Object.values(RK)) { const x = HN(v.name); for (const c of v.by || []) { const y = HN(c.h); const [k, flip] = x < y ? [x + ">" + y, true] : [y + ">" + x, false]; const r = VS.get(k); if (!r) continue; rkPairs++; rkN += r.n; const w = flip ? r.n - r.w : r.w, e = flip ? r.n - r.e : r.e; rkW += w; rkE += e; } const h = HT.get(x); if (h && h.p >= 30 && v.wr != null) { rkWr.push(v.wr); proWr.push(shr(h.w, h.p)); } }
const ranked = { counterPairsFoundInPro: rkPairs, games: rkN, counterWr: r3(rkW / rkN), expectedFromSingles: r3(rkE / rkN), wilson: wilson(rkW, rkN), heroWr_rankedVsPro_spearman: { n: rkWr.length, r: r3(spearman(rkWr, proWr)) } };

// ---------- 7. side
const sideStat = (gs) => { let w = 0, n = 0, wa = 0; for (const g of gs) { if (g.side1 !== "blue" && g.side1 !== "red") continue; n++; const blueWon = (g.side1 === "blue") === (g.y === 1); if (blueWon) w++; } return { n, blueWr: r3(w / n), wilson: wilson(w, n) }; };
const sideHero = []; { const T = new Map(); for (const g of WIN) for (const [hs, , w, blue] of sides(g)) hs.forEach((h) => { const v = T.get(h) || { bn: 0, bw: 0, rn: 0, rw: 0 }; if (blue) { v.bn++; v.bw += w; } else { v.rn++; v.rw += w; } T.set(h, v); });
  for (const [h, v] of T) if (v.bn >= 20 && v.rn >= 20) sideHero.push({ hero: NAME(h), blue: [v.bn, r3(v.bw / v.bn)], red: [v.rn, r3(v.rw / v.rn)], diff: r3(v.bw / v.bn - v.rw / v.rn), z: r3((v.bw / v.bn - v.rw / v.rn) / Math.sqrt(0.25 / v.bn + 0.25 / v.rn)) }); sideHero.sort((a, b) => Math.abs(b.z) - Math.abs(a.z)); }
const side = { window: sideStat(WIN), h1: sideStat(H1), h2: sideStat(H2), prev3m: sideStat(PREV), older: sideStat(OLD), heroSideSplit: { tested: sideHero.length, absZover196: sideHero.filter((r) => Math.abs(r.z) >= 1.96).length, expectedByChance: r3(sideHero.length * 0.05), top: sideHero.slice(0, 5) } };

// ---------- 8. game length
const lens = WIN.filter((g) => g.len).map((g) => g.len).sort((a, b) => a - b), q = (p) => r3(lens[Math.floor(p * (lens.length - 1))]);
const lenOf = (gs) => { const T = new Map(); let s = 0, c = 0; for (const g of gs) if (g.len) { s += g.len; c++; for (const hs of [g.h1, g.h2]) hs.forEach((h) => { const v = T.get(h) || { n: 0, s: 0, sw: 0, nw: 0, sl: 0, nl: 0 }; v.n++; v.s += g.len; T.set(h, v); }); } return { T, mean: s / c }; };
const LW = lenOf(WIN), La = lenOf(H1), Lb = lenOf(H2);
const lenRows = [...LW.T].filter(([, v]) => v.n >= 30).map(([h, v]) => ({ hero: NAME(h), n: v.n, meanLen: r3(v.s / v.n), delta: r3(v.s / v.n - LW.mean) })).sort((a, b) => b.delta - a.delta);
const lx = [], ly = []; for (const [h, v] of La.T) { const u = Lb.T.get(h); if (v.n >= 20 && u?.n >= 20) { lx.push(v.s / v.n - La.mean); ly.push(u.s / u.n - Lb.mean); } }
// short vs long hero win rate (<= q25 vs >= q75)
const sl = []; { const lo = q(0.25), hi = q(0.75), T = new Map(); for (const g of WIN) if (g.len) for (const [hs, , w] of sides(g)) hs.forEach((h) => { const v = T.get(h) || { sn: 0, sw: 0, ln: 0, lw: 0 }; if (g.len <= lo) { v.sn++; v.sw += w; } if (g.len >= hi) { v.ln++; v.lw += w; } T.set(h, v); });
  for (const [h, v] of T) if (v.sn >= 15 && v.ln >= 15) sl.push({ hero: NAME(h), short: [v.sn, r3(v.sw / v.sn)], long: [v.ln, r3(v.lw / v.ln)], lateMinusEarly: r3(v.lw / v.ln - v.sw / v.sn), z: r3((v.lw / v.ln - v.sw / v.sn) / Math.sqrt(0.25 / v.sn + 0.25 / v.ln)) }); sl.sort((a, b) => b.z - a.z); }
const length = { games: lens.length, meanMin: r3(LW.mean), q25: q(0.25), median: q(0.5), q75: q(0.75), meanH1: r3(La.mean), meanH2: r3(Lb.mean), meanPrev3m: r3(lenOf(PREV).mean), heroMeanLenDelta_halvesCorr: { n: lx.length, r: r3(pearson(lx, ly)) }, longestGames: lenRows.slice(0, 5), shortestGames: lenRows.slice(-5), earlyLateWr: { tested: sl.length, absZover196: sl.filter((r) => Math.abs(r.z) >= 1.96).length, expectedByChance: r3(sl.length * 0.05), lateStrong: sl.slice(0, 4), earlyStrong: sl.slice(-4) } };

// ---------- 9. first-pick priority proxies (pick order is not in the data)
const banSlot = new Map(); for (const g of WIN) for (const bs of [g.b1, g.b2]) bs.forEach((h, i) => { const v = banSlot.get(h) || { early: 0, late: 0 }; if (i < 3) v.early++; else v.late++; banSlot.set(h, v); });
const firstBan = [...banSlot].map(([h, v]) => ({ hero: NAME(h), earlyBans: v.early, lateBans: v.late, earlyShare: r3(v.early / (v.early + v.late)) })).filter((r) => r.earlyBans + r.lateBans >= 40).sort((a, b) => b.earlyBans - a.earlyBans);
const blueBias = heroes.filter((r) => r.picks >= 40).map((r) => ({ hero: r.hero, picks: r.picks, blueShare: r.blueShare, z: r3((r.blueShare - 0.5) / Math.sqrt(0.25 / r.picks)) })).sort((a, b) => b.z - a.z);
const fpA = new Map(heroTab(H1).entries()), fpB = heroTab(H2); const bx = [], by = []; for (const [h, v] of fpA) { const u = fpB.get(h); if (v.p >= 20 && u?.p >= 20) { bx.push(v.blueP / v.p); by.push(u.blueP / u.p); } }
const firstPick = { note: "No pick order in the data. Proxies: (a) bans listed in slots 1-3 (assumes Liquipedia lists bans in phase order, not tested), (b) share of a hero's picks made by the blue (first-pick) side.", earlyBanTop: firstBan.slice(0, 8), blueShareTop: blueBias.slice(0, 5), redShareTop: blueBias.slice(-5), blueShare_halvesCorr: { n: bx.length, r: r3(pearson(bx, by)) }, blueBias_absZover196: blueBias.filter((r) => Math.abs(r.z) >= 1.96).length, blueBiasTested: blueBias.length };

// ---------- 10. under-picked strong / over-picked losers
const med = heroes.filter((r) => r.picks >= 1).map((r) => r.pickRate).sort((a, b) => a - b); const medPick = med[Math.floor(med.length / 2)];
const under = heroes.filter((r) => r.picks >= 20 && r.wilson[0] > 0.5).sort((a, b) => a.pickRate - b.pickRate).map((r) => ({ hero: r.hero, picks: r.picks, pickRate: r.pickRate, contest: r.contest, wr: r.wr, wilson: r.wilson, h1: r.h1, h2: r.h2, prev3m: r.prev3m, teamAdj: r.teamAdj }));
const over = heroes.filter((r) => r.picks >= 40 && r.shrunk20 < 0.47).sort((a, b) => b.picks - a.picks).map((r) => ({ hero: r.hero, picks: r.picks, pickRate: r.pickRate, wr: r.wr, wilson: r.wilson, shrunk20: r.shrunk20, h1: r.h1, h2: r.h2, prev3m: r.prev3m, teamAdj: r.teamAdj }));

// ---------- extra angles
// A. patch-tagged heroes in 2.2.16 / 2.2.16a: pick rate and shrunk WR before (prev 3m) vs window
const patchHeroes = LP.patches.filter((p) => p.patch.startsWith("2.2.16")).flatMap((p) => p.changes.map((c) => ({ patch: p.patch, release: p.release, key: HN(c.hero), type: c.type })));
const patchFx = patchHeroes.map((c) => { const before = c.release === "2026-10-14" ? WIN.filter((g) => g.date < c.release) : PREV, after = WIN.filter((g) => g.date >= c.release); const tb = heroTab(before).get(c.key), ta = heroTab(after).get(c.key); return { hero: NAME(c.key), patch: c.patch, type: c.type, before: { games: before.length, pickRate: r3((tb?.p || 0) / before.length), banRate: r3((tb?.b || 0) / before.length), picks: tb?.p || 0, wr: tb?.p ? r3(tb.w / tb.p) : null }, after: { games: after.length, pickRate: r3((ta?.p || 0) / after.length), banRate: r3((ta?.b || 0) / after.length), picks: ta?.p || 0, wr: ta?.p ? r3(ta.w / ta.p) : null } }; });
// B. diversity by half / region (unique heroes picked, top-10 contest share)
const div = (gs) => { const T = heroTab(gs); const picks = [...T.values()].map((v) => v.p).filter(Boolean).sort((a, b) => b - a), tot = picks.reduce((a, b) => a + b, 0); return { games: gs.length, unique: picks.length, top10PickShare: r3(picks.slice(0, 10).reduce((a, b) => a + b, 0) / tot) }; };
const diversity = { window: div(WIN), h1: div(H1), h2: div(H2), prev3m: div(PREV) };
// C. team-adjusted vs raw: how much of hero WR is team strength
const adjCorr = (() => { const r = heroes.filter((x) => x.picks >= 30); return { n: r.length, rawVsTeamAdj_pearson: r3(pearson(r.map((x) => x.wr), r.map((x) => x.teamAdj))), rawSd: r3(Math.sqrt(r.reduce((a, x) => a + (x.wr - 0.5) ** 2, 0) / r.length)), teamAdjSd: r3(Math.sqrt(r.reduce((a, x) => a + x.teamAdj ** 2, 0) / r.length)), binomialSdAtMedianN: r3(Math.sqrt(0.25 / r.map((x) => x.picks).sort((a, b) => a - b)[Math.floor(r.length / 2)])) }; })();
// D. composition: count of Tank/Marksman/Mage by LP role, side with more tanks
const comp = (() => { const cnt = (hs, role) => hs.filter((h) => LP.heroes[h]?.role === role || LP.heroes[h]?.role2 === role).length; const out = {}; for (const role of ["Tank", "Marksman", "Mage", "Assassin", "Fighter", "Support"]) { let n = 0, w = 0; for (const g of WIN) { const d = cnt(g.h1, role) - cnt(g.h2, role); if (!d) continue; n++; if ((d > 0) === (g.y === 1)) w++; } out[role] = { gamesWithDiff: n, moreWr: r3(w / n), wilson: wilson(w, n) }; } return out; })();
// E. CC total difference (heroes-lp cc counts)
const ccOf = (hs) => hs.reduce((a, h) => a + Object.values(LP.heroes[h]?.cc || {}).reduce((x, y) => x + y, 0), 0);
const cc = (() => { let n = 0, w = 0; for (const g of WIN) { const d = ccOf(g.h1) - ccOf(g.h2); if (!d) continue; n++; if ((d > 0) === (g.y === 1)) w++; } return { gamesWithDiff: n, moreCcWr: r3(w / n), wilson: wilson(w, n) }; })();
// F. game 1 vs deciding games: hero picks
const decider = (g) => g.score && (g.n === g.bo) && g.bo > 1;
const gm = (() => { const g1 = WIN.filter((g) => g.n === 1), dc = WIN.filter(decider), T1g = heroTab(g1), Td = heroTab(dc); return { game1: g1.length, deciders: dc.length, topDeciderPick: [...Td].map(([h, v]) => ({ hero: NAME(h), dec: r3(v.p / dc.length), g1: r3((T1g.get(h)?.p || 0) / g1.length), n: v.p })).filter((r) => r.n >= 10).sort((a, b) => (b.dec - b.g1) - (a.dec - a.g1)).slice(0, 5) }; })();
// G. official MPL PH / ID pools vs Liquipedia counts for the same season
const offi = ["MPLPH", "MPLID"].map((k) => { const o = J(path.join(MD, `official-${k}.json`)); const L = o.league, S = "S" + o.season; const gs = G.filter((g) => g.league === L && (g.id || "").includes("Season_" + o.season + "_")); const T = heroTab(gs); const xs = [], ys = []; let diffs = 0; for (const r of o.heroes || []) { const h = HN(r.hero), v = T.get(h); xs.push(r.pick); ys.push(v?.p || 0); if ((v?.p || 0) !== r.pick) diffs++; } return { league: L, season: S, liquipediaGames: gs.length, officialHeroes: (o.heroes || []).length, pickCountPearson: r3(pearson(xs, ys)), heroesWithDifferentPickCount: diffs, officialPickTotal: xs.reduce((a, b) => a + b, 0), lpPickTotal: ys.reduce((a, b) => a + b, 0) }; });
// H. bans: does banning a high-WR hero matter? WR of the side that banned the window's top-5 shrunk hero
const top5 = new Set(top20.slice(0, 5).map((r) => r.key)); const banEff = (() => { let n = 0, w = 0; for (const g of WIN) { const a = g.b1.some((h) => top5.has(h)), b = g.b2.some((h) => top5.has(h)); if (a === b) continue; n++; if ((a && g.y === 1) || (b && g.y === 0)) w++; } return { games: n, sideThatBannedTop5Wr: r3(w / n), wilson: wilson(w, n) }; })();

// ---------- international events before the window (MSC 2026, M7) for comparison
// STABILITY/CONTEXT ONLY (older than the window, not used for reported facts)
const intlOlder = ["INTL-MSC", "INTL-M7", "INTL-M8"].map((R) => { const gs = G.filter((g) => g.grp === R); if (!gs.length) return { grp: R, games: 0 }; const T = heroTab(gs); return { grp: R, games: gs.length, from: gs[0].date.slice(0, 10), to: gs[gs.length - 1].date.slice(0, 10), blue: sideStat(gs), topContest: [...T].map(([h, v]) => [NAME(h), v.p + v.b, r3((v.p + v.b) / gs.length), v.p ? r3(v.w / v.p) : null]).sort((a, b) => b[1] - a[1]).slice(0, 8) }; });

// ---------- M8 teams
const M8F = process.env.M8_JSON || "G:/claude-work/oddssmash/pub/m8.json";
const M8 = fs.existsSync(M8F) ? J(M8F) : { main: [], wildcard: [], alsoListed: [] };
const TNAMES = J(path.join(MD, "team-names.json"));
// home region of every team: the domestic league group it plays most in (all data)
const HOME = new Map(); { const c = new Map(); for (const g of G) if (!g.grp.startsWith("INTL") && g.grp !== "OTHER") for (const t of [g.a, g.b]) { const k = tk(t), m = c.get(k) || {}; m[g.grp] = (m[g.grp] || 0) + 1; c.set(k, m); } for (const [k, m] of c) HOME.set(k, Object.entries(m).sort((a, b) => b[1] - a[1])[0][0]); }
const gTab = (gs) => { const T = heroTab(gs); return T; };
const winAll = G.filter((g) => g.date >= W0); // every drafted game in the window, any league, for team profiles
const WT = heroTab(WIN);
function teamProfile(entry, slot) {
  const name = entry.team; if (!name) return { slot, team: null, via: entry.via, note: "slot not decided in m8.json" };
  const keys = new Set([tk(name)]); for (const [k, v] of Object.entries(TNAMES)) if (tk(v) === tk(name)) keys.add(tk(k));
  const mine = (g) => keys.has(tk(g.a)) ? 1 : keys.has(tk(g.b)) ? 2 : 0;
  const gs = winAll.filter(mine).sort((x, y) => x.date.localeCompare(y.date) || x.n - y.n), prev = G.filter((g) => g.date >= PREV0 && g.date < W0 && mine(g));
  const P = new Map(), BF = new Map(), BM = new Map(); let w = 0; const leaguesT = {}, posTop = ROLES.map(() => new Map());
  for (const g of gs) { const s = mine(g), hs = s === 1 ? g.h1 : g.h2, won = s === 1 ? g.y : 1 - g.y; w += won; leaguesT[g.league] = (leaguesT[g.league] || 0) + 1;
    hs.forEach((h, i) => { const v = P.get(h) || { n: 0, w: 0 }; v.n++; v.w += won; P.set(h, v); posTop[i].set(h, (posTop[i].get(h) || 0) + 1); });
    for (const h of s === 1 ? g.b2 : g.b1) BF.set(h, (BF.get(h) || 0) + 1); for (const h of s === 1 ? g.b1 : g.b2) BM.set(h, (BM.get(h) || 0) + 1); }
  const last = gs.slice(-10), L10 = { games: last.length, wins: last.reduce((a, g) => a + (mine(g) === 1 ? g.y : 1 - g.y), 0), from: last[0]?.date.slice(0, 10) || null, to: last[last.length - 1]?.date.slice(0, 10) || null, picks: {}, bansFaced: {} };
  for (const g of last) { const s = mine(g); for (const h of s === 1 ? g.h1 : g.h2) L10.picks[NAME(h)] = (L10.picks[NAME(h)] || 0) + 1; for (const h of s === 1 ? g.b2 : g.b1) L10.bansFaced[NAME(h)] = (L10.bansFaced[NAME(h)] || 0) + 1; }
  const topN = (o, k) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, k); L10.picks = topN(L10.picks, 6); L10.bansFaced = topN(L10.bansFaced, 4);
  const PP = new Map(); for (const g of prev) { const s = mine(g); for (const h of s === 1 ? g.h1 : g.h2) PP.set(h, (PP.get(h) || 0) + 1); }
  const n = gs.length, glob = (h) => (WT.get(h)?.p || 0) / N;
  const comfort = [...P].filter(([, v]) => v.n >= 4).map(([h, v]) => ({ hero: NAME(h), picks: v.n, wins: v.w, teamRate: r3(v.n / n), tier1Rate: r3(glob(h)), over: r3(v.n / n - glob(h)), prev3mPicks: PP.get(h) || 0 })).sort((a, b) => b.over - a.over).slice(0, 5);
  return { slot, team: name, via: entry.via, m8Region: entry.region, homeRegion: [...keys].map((k) => HOME.get(k)).find(Boolean) || (entry.region === "INTL" && /MCT EA/.test(entry.via || "") ? "EA" : entry.region === "INTL" && /MCT SEA/.test(entry.via || "") ? "SEA-other" : entry.region) || null, windowGames: n, wins: w, wr: n ? r3(w / n) : null, wilson: wilson(w, n), leagues: leaguesT, prev3mGames: prev.length,
    uniqueHeroes: P.size, topPicks: [...P].sort((a, b) => b[1].n - a[1].n).slice(0, 8).map(([h, v]) => [NAME(h), v.n, v.w]),
    byRole: ROLES.map((r, i) => [r, [...posTop[i]].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([h, c]) => `${NAME(h)} ${c}`).join(", ")]),
    last10: L10, comfort, bansFaced: [...BF].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([h, c]) => [NAME(h), c]), bansMade: [...BM].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([h, c]) => [NAME(h), c]) };
}
const m8Teams = [...(M8.main || []).map((e) => teamProfile(e, "main")), ...(M8.wildcard || []).map((e) => teamProfile(e, "wildcard")), ...(M8.alsoListed || []).map((e) => teamProfile(e, "alsoListed"))];
// meta of each M8 region, from the M8 teams' own games (covers MM/KH/EA through MCT); contest = picks+bans by or against them / games
const m8Reg = {}; for (const t of m8Teams) if (t.team) { const R = t.homeRegion || t.m8Region || "?"; (m8Reg[R] ||= new Set()).add(t.team); }
const regPool = {}; for (const [R, set] of Object.entries(m8Reg)) { const keys = new Set([...set].map(tk)); const gs = winAll.filter((g) => keys.has(tk(g.a)) || keys.has(tk(g.b))); const T = heroTab(gs); regPool[R] = { teams: [...set], games: gs.length, T }; }
const crossMeta = {}; for (const [R, v] of Object.entries(regPool)) { if (v.games < 15) { crossMeta[R] = { teams: v.teams, games: v.games, note: "under 15 games: not tested" }; continue; }
  const others = Object.entries(regPool).filter(([k, u]) => k !== R && u.games >= 15); const oT = new Map(); let oN = 0; for (const [, u] of others) { oN += u.games; for (const [h, x] of u.T) { const z = oT.get(h) || { c: 0 }; z.c += x.p + x.b; oT.set(h, z); } }
  const rate = (h) => { const x = v.T.get(h); return x ? (x.p + x.b) / v.games : 0; }, orate = (h) => (oT.get(h)?.c || 0) / oN;
  const hs = [...new Set([...v.T.keys(), ...oT.keys()])];
  crossMeta[R] = { teams: v.teams, games: v.games, otherM8Games: oN, topContest: hs.map((h) => [NAME(h), r3(rate(h))]).sort((a, b) => b[1] - a[1]).slice(0, 6), muchMoreHere: hs.filter((h) => rate(h) >= 0.3 && rate(h) - orate(h) >= 0.2).map((h) => [NAME(h), r3(rate(h)), r3(orate(h))]).sort((a, b) => (b[1] - b[2]) - (a[1] - a[2])).slice(0, 5), muchLessHere: hs.filter((h) => orate(h) >= 0.3 && orate(h) - rate(h) >= 0.2).map((h) => [NAME(h), r3(rate(h)), r3(orate(h))]).sort((a, b) => (b[2] - b[1]) - (a[2] - a[1])).slice(0, 5) }; }
// region vs region results in international games (home region of each team), window and all data
const rvr = (gs) => { const M = {}; for (const g of gs) { const A = HOME.get(tk(g.a)), B = HOME.get(tk(g.b)); if (!A || !B || A === B) continue; const [x, y, wx] = A < B ? [A, B, g.y] : [B, A, 1 - g.y]; const k = `${x} v ${y}`; const v = M[k] || { n: 0, wFirst: 0 }; v.n++; v.wFirst += wx; M[k] = v; } return Object.entries(M).filter(([, v]) => v.n >= 5).map(([k, v]) => ({ pair: k, games: v.n, firstNamedWr: r3(v.wFirst / v.n), wilson: wilson(v.wFirst, v.n) })).sort((a, b) => b.games - a.games); };
const intlGames = G.filter((g) => g.grp.startsWith("INTL"));
const crossRegion = { m8RegionMeta: crossMeta, intlResultsWindow: rvr(intlGames.filter((g) => g.date >= W0)), intlResultsAllData_stabilityOnly: rvr(intlGames) };

// ---------- sample sentences (built from the numbers above)
const t0 = top20[0], u0 = under[0], o0 = over[0], rp = pairs.reliable[0], rc = counters.reliable[0];
const sentences = [
  `${t0.hero} is the strongest well-used hero since Sep 14: ${t0.picks} picks in ${N} tier-1 games, ${Math.round(t0.wr * 100)}% wins (95% range ${Math.round(t0.wilson[0] * 100)}-${Math.round(t0.wilson[1] * 100)}%).`,
  u0 ? `${u0.hero} is under-picked for its results: in ${u0.picks} games (${Math.round(u0.pickRate * 100)}% pick rate) it won ${Math.round(u0.wr * 100)}%.` : null,
  o0 ? `${o0.hero} is picked a lot but loses: ${o0.picks} picks, ${Math.round(o0.wr * 100)}% wins.` : null,
  `Blue side has won ${Math.round(side.window.blueWr * 100)}% of ${side.window.n} games in the window.`,
  rp ? `${rp.label} together won ${Math.round(rp.wr * 100)}% of ${rp.n} games, ${Math.round(rp.lift * 100)} points above what the two heroes alone would suggest.` : `No hero pair passes the reliability rule; pair win rates are noise at these sample sizes.`,
  rc ? `${rc.label}: ${Math.round(rc.wr * 100)}% over ${rc.n} games.` : `No counter passes the reliability rule; head-to-head hero win rates are noise at these sample sizes.`,
].filter(Boolean);

const OUT = { generated: "rc-m1", sources: { seriesDir: SERIES_DIR, seriesFiles, seriesBad, dedupe, undatedDraftedPageGamesExcluded: undated, ranAt: new Date().toISOString() }, window: { from: W0, to: WIN[WIN.length - 1].date, games: N, nonTier1InWindow: NONT1, leagues, patchSplit, patchesSince: patches, unknownHeroes },
  roleMapping: roleMap, stability, predictive, top20, byRole, flex, regions, pairs, counters, lanes, ranked, side, length, firstPick, underPickedStrong: under, overPickedLosers: over,
  intlOlder, m8Teams, crossRegion,
  extra: { patchFx, diversity, teamAdjustment: adjCorr, composition: comp, cc, gameNumber: gm, officialVsLiquipedia: offi, banTop5: banEff }, sentences, heroes };
fs.writeFileSync(path.join(MD, "rc-m1-heroes.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ window: OUT.window, roleMapping: roleMap, stability, predictive }, null, 0));
