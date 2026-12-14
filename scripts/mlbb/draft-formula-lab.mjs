// draft-formula-lab: descriptive Draft lab + meta section + M8 draft identities, each finding tagged
//   (a) proven to predict on newer games (from data/mlbb/draft-formula.json walk-forward tests), or (b) descriptive only.
// Reads the same inputs as draft-formula.mjs plus data/mlbb/draft-formula.json and G:/claude-work/oddssmash/pub/m8.json.
// Writes data/mlbb/draft-formula-lab.json. Run: node scripts/mlbb/draft-formula-lab.mjs  (deterministic)
import fs from "node:fs";
import path from "node:path";
import * as D from "./draft-formula-data.mjs";
const { sg, logit, clip, r3, LP, NAME, ROLES } = D;

const W0 = process.env.W0 || "2026-09-14", END = "2026-12-14", PATCH0 = "2026-09-16", PATCHA = "2026-10-14";
const { series, info } = D.load(); D.strengthReplay(series, { refresh: true }); // per-game strength (the baseline chosen on the tuning period)
const ALL = D.games(series).sort((a, b) => a.t - b.t); ALL.forEach((g) => { g.ds = g.date.slice(0, 10); g.pB = sg(g.s); });
const WIN = ALL.filter((g) => g.tier1 && g.ds >= W0 && g.ds < END), N = WIN.length;
const PAT = WIN.filter((g) => g.ds >= PATCH0);
const mid = WIN[Math.floor(N / 2)].ds, H1 = WIN.filter((g) => g.ds < mid), H2 = WIN.filter((g) => g.ds >= mid);
const DF = D.rj(path.join(D.MD, "draft-formula.json"), null), DC = D.rj(path.join(D.MD, "draft-formula-check.json"), null);
const wilson = (w, n, z = 1.96) => { if (!n) return [null, null]; const p = w / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(c - h), r3(c + h)]; };
const pearson = (xs, ys) => { const n = xs.length; if (n < 3) return null; const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n; let a = 0, b = 0, c = 0; for (let i = 0; i < n; i++) { a += (xs[i] - mx) * (ys[i] - my); b += (xs[i] - mx) ** 2; c += (ys[i] - my) ** 2; } return b && c ? a / Math.sqrt(b * c) : null; };
const rank = (a) => { const s = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = new Array(a.length); for (let i = 0; i < s.length;) { let j = i; while (j + 1 < s.length && s[j + 1][0] === s[i][0]) j++; for (let k = i; k <= j; k++) r[s[k][1]] = (i + j) / 2; i = j + 1; } return r; };
const spearman = (x, y) => pearson(rank(x), rank(y));
let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const sides = (g, y = g.y, p = g.pB) => [[g.h1, g.b1, g.b2, y, p, g.a, g.side1 === "blue"], [g.h2, g.b2, g.b1, 1 - y, 1 - p, g.b, g.side1 === "red"]];

// ---------- predictive verdicts from draft-formula.json (E2 = 2026-09-14..12-13, E2new = newer 40%)
const fam = (prefix) => DF?.families?.find((f) => f.id.startsWith(prefix));
const verdict = (prefix) => { const f = fam(prefix); if (!f) return { tag: "b", why: "draft-formula.json missing" }; const e = f.E2.brier, n = f.E2new.brier; const ok = f.keepOnTune && e.delta < 0 && e.ci95[1] < 0 && n.delta < 0;
  return { tag: ok ? "a" : "b", family: f.id, tuneDLL: f.tune.dLL, E2dBrier: e.delta, E2ci95: e.ci95, E2z: e.z, E2newDBrier: n.delta, rule: "(a) only if it helped on the tuning period AND lowered Brier on 2026-09-14..12-13 with the 95% cluster-bootstrap CI below 0 AND on the newer 40%" }; };

// ---------- hero table (strength-adjusted)
function heroTab(gs, ysh) { const T = new Map(); const get = (h) => T.get(h) || (T.set(h, { p: 0, w: 0, b: 0, b1: 0, res: 0, v: 0, pos: [0, 0, 0, 0, 0], lx: 0, ln: 0, blue: 0 }), T.get(h));
  gs.forEach((g, gi) => { const y = ysh ? ysh[gi] : g.y; for (const [hs, bans, , w, pe, , blue] of sides(g, y)) { hs.forEach((h, i) => { const v = get(h); v.p++; v.w += w; v.res += w - pe; v.v += pe * (1 - pe); v.pos[i]++; if (blue) v.blue++; if (g.len) { v.lx += (w ? 1 : -1) * g.len; v.ln++; } }); bans.forEach((h, i) => { const v = get(h); v.b++; if (i < 3) v.b1++; }); } });
  return T; }
const adjEff = (v, k = 20) => (v.p ? v.res / (v.p + k) : 0);
const HT = heroTab(PAT), HA = heroTab(H1), HB = heroTab(H2);
// stability of the strength-adjusted hero effect across halves, vs a shuffled null
const stabAdj = (A, B, min) => { const xs = [], ys = []; for (const [h, v] of A) { const u = B.get(h); if (v.p >= min && u?.p >= min) { xs.push(adjEff(v)); ys.push(adjEff(u)); } } return { heroes: xs.length, r: r3(pearson(xs, ys)) }; };
const nullR = []; for (let k = 0; k < 200; k++) { const ys = WIN.map((g) => (rnd() < g.pB ? 1 : 0)); nullR.push(stabAdj(heroTab(H1, ys.slice(0, H1.length)), heroTab(H2, ys.slice(H1.length)), 20).r); } nullR.sort((a, b) => a - b);
const heroStability = { halves: stabAdj(HA, HB, 20), nullFromStrengthOnly_p95: r3(nullR[189]), contestSpearmanHalves: r3((() => { const hs = [...new Set([...HA.keys(), ...HB.keys()])]; return spearman(hs.map((h) => ((HA.get(h)?.p || 0) + (HA.get(h)?.b || 0)) / H1.length), hs.map((h) => ((HB.get(h)?.p || 0) + (HB.get(h)?.b || 0)) / H2.length)); })()) };
const NP = PAT.length;
const tierOf = (lo, hi, eff) => (lo > 0 ? "S (adjusted win edge, interval above 0)" : hi < 0 ? "D (adjusted loss, interval below 0)" : eff >= 0.03 ? "A (leaning strong)" : eff <= -0.03 ? "C (leaning weak)" : "B (neutral)");
const heroRows = [...HT].filter(([, v]) => v.p + v.b >= 10).map(([h, v]) => { const eff = v.p ? v.res / v.p : 0, se = v.p ? Math.sqrt(v.v) / v.p : null, sh = adjEff(v); const lo = eff - 1.96 * se, hi = eff + 1.96 * se;
  return { hero: NAME(h), key: h, picks: v.p, bans: v.b, phase1Bans: v.b1, contest: r3((v.p + v.b) / NP), pickRate: r3(v.p / NP), banRate: r3(v.b / NP), wr: v.p ? r3(v.w / v.p) : null, wilson: wilson(v.w, v.p), adjEdge: r3(eff), adjEdge95: v.p >= 10 ? [r3(lo), r3(hi)] : null, adjShrunk20: r3(sh), tier: v.p >= 20 ? tierOf(lo, hi, sh) : "unrated (<20 picks)", mainRole: ROLES[v.pos.indexOf(Math.max(...v.pos))], h1: HA.get(h) ? { p: HA.get(h).p, adj: r3(adjEff(HA.get(h))) } : null, h2: HB.get(h) ? { p: HB.get(h).p, adj: r3(adjEff(HB.get(h))) } : null }; }).sort((a, b) => b.contest - a.contest);
const rated = heroRows.filter((r) => r.picks >= 20);
const heroTiers = { multipleTesting: { rated: rated.length, flaggedSorD: rated.filter((r) => /^[SD]/.test(r.tier)).length, expectedByChanceAt95: r3(rated.length * 0.05) }, window: [PATCH0, END], games: NP, provenFormulaHeroEffects: DC ? { tag: "a", note: "e_h from draft-formula-check.json (k=40, half-life 365 d, as of 2026-12-13): the model term that lowered Brier on newer games; single-hero values are still noisy, show with picks", top: DC.heroEffects_2026_12_13.slice(0, 12), bottom: DC.heroEffects_2026_12_13.slice(-12).reverse() } : null, note: "adjEdge = mean(win - strength-expected win) when picked; tier needs >= 20 picks; 95% interval is a normal approx from strength-expected variance", stability: heroStability, predictive: verdict("D1 "), predictiveSparseHero: verdict("A1 "), predictivePatchAware: verdict("A2 "), predictiveOnline: verdict("D1 "),
  S: heroRows.filter((r) => r.tier.startsWith("S")), A: heroRows.filter((r) => r.tier.startsWith("A")).slice(0, 12), C: heroRows.filter((r) => r.tier.startsWith("C")).slice(0, 12), D: heroRows.filter((r) => r.tier.startsWith("D")), table: heroRows };
// patch changes: before/after 2.2.16 and 2.2.16a for changed heroes
const patchFx = LP.patches.filter((p) => p.patch.startsWith("2.2.16")).flatMap((p) => p.changes.map((c) => { const h = D.HN(c.hero), before = ALL.filter((g) => g.tier1 && g.ds < p.release && g.ds >= (p.release === PATCHA ? PATCH0 : "2026-07-16")), after = ALL.filter((g) => g.tier1 && g.ds >= p.release && g.ds < END); const tb = heroTab(before).get(h), ta = heroTab(after).get(h);
  const row = (T, n) => (T ? { games: n, pickRate: r3(T.p / n), banRate: r3(T.b / n), picks: T.p, wr: T.p ? r3(T.w / T.p) : null, adjEdge: T.p ? r3(T.res / T.p) : null, wilson: wilson(T.w, T.p) } : { games: n, picks: 0 });
  return { hero: NAME(h), patch: p.patch, release: p.release, type: c.type, before: row(tb, before.length), after: row(ta, after.length), tag: "b" }; }));

// ---------- pick/ban priority
const priority = { tag: "b", note: "Priority is very stable but describes choices, not results. contest = (picks + bans) / games; phase1 = bans in the first three slots of a team's list (assumes Liquipedia phase order, rc-m1)", contestSpearmanHalves: heroStability.contestSpearmanHalves,
  top: heroRows.slice(0, 15).map((r) => ({ hero: r.hero, contest: r.contest, pickRate: r.pickRate, banRate: r.banRate, phase1BanShare: r.bans ? r3(r.phase1Bans / r.bans) : null, adjEdge: r.adjEdge, picks: r.picks })) };

// ---------- early vs late heroes: does the hero's team win short or long games? (window, z vs no length dependence)
const lens = WIN.filter((g) => g.len).map((g) => g.len).sort((a, b) => a - b), q25 = lens[Math.floor(lens.length * 0.25)], q75 = lens[Math.floor(lens.length * 0.75)];
function shortLong(gs) { const T = new Map(); for (const g of gs) if (g.len) for (const [hs, , , w] of sides(g)) hs.forEach((h) => { const v = T.get(h) || { sn: 0, sw: 0, ln: 0, lw: 0 }; if (g.len <= q25) { v.sn++; v.sw += w; } if (g.len >= q75) { v.ln++; v.lw += w; } T.set(h, v); }); return T; }
const SL = shortLong(WIN), SLa = shortLong(H1), SLb = shortLong(H2);
const slRows = [...SL].filter(([, v]) => v.sn >= 15 && v.ln >= 15).map(([h, v]) => ({ hero: NAME(h), short: [v.sn, r3(v.sw / v.sn)], long: [v.ln, r3(v.lw / v.ln)], lateMinusEarly: r3(v.lw / v.ln - v.sw / v.sn), z: r3((v.lw / v.ln - v.sw / v.sn) / Math.sqrt(0.25 / v.sn + 0.25 / v.ln)) })).sort((a, b) => b.z - a.z);
const slx = [], sly = []; for (const [h, v] of SLa) { const u = SLb.get(h); if (v.sn >= 6 && v.ln >= 6 && u?.sn >= 6 && u?.ln >= 6) { slx.push(v.lw / v.ln - v.sw / v.sn); sly.push(u.lw / u.ln - u.sw / u.sn); } }
const earlyLate = { tag: "b", predictive: verdict("B3 "), shortMax: r3(q25), longMin: r3(q75), tested: slRows.length, absZ196: slRows.filter((r) => Math.abs(r.z) >= 1.96).length, expectedByChance: r3(slRows.length * 0.05), halvesCorr: { heroes: slx.length, r: r3(pearson(slx, sly)) },
  late: slRows.slice(0, 6), early: slRows.slice(-6).reverse(), checked: Object.fromEntries(["nolan", "carmilla"].map((h) => [NAME(h), slRows.find((r) => r.hero === NAME(h)) || null])) };

// ---------- region meta and transfer
const regOfGame = (g) => (g.cross ? "INTL" : g.regA);
const REGS = {}; for (const g of WIN) (REGS[regOfGame(g)] ||= []).push(g);
const allH = [...heroTab(WIN).keys()]; const vec = (gs) => { const T = heroTab(gs); return allH.map((h) => ((T.get(h)?.p || 0) + (T.get(h)?.b || 0)) / gs.length); };
const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return r3(d / Math.sqrt(x * y)); };
const regRows = Object.entries(REGS).filter(([, gs]) => gs.length >= 25).map(([R, gs]) => { const T = heroTab(gs); const m2 = gs[Math.floor(gs.length / 2)].ds; const a = gs.filter((g) => g.ds < m2), b = gs.filter((g) => g.ds >= m2);
  return { region: R, games: gs.length, selfHalvesCosine: a.length >= 12 && b.length >= 12 ? cos(vec(a), vec(b)) : null, vsGlobalCosine: cos(vec(gs), vec(WIN)), vsIntlCosine: REGS.INTL?.length >= 25 && R !== "INTL" ? cos(vec(gs), vec(REGS.INTL)) : null,
    topContest: [...T].map(([h, v]) => [NAME(h), r3((v.p + v.b) / gs.length)]).sort((x, y) => y[1] - x[1]).slice(0, 6) }; }).sort((a, b) => b.games - a.games);
// transfer: in cross-region games, did the team whose home region rated its heroes higher win more (after strength)?
const transfer = (() => { const pre = ALL.filter((g) => g.tier1 && g.ds < END); const Rst = new Map(); let n = 0, w = 0, e = 0; const xs = [], ys = [];
  for (const g of pre) { if (g.cross && g.ds >= W0) { const sc = (hs, reg) => hs.reduce((s, h) => { const v = Rst.get(reg + "|" + h); return s + (v ? v.r / (v.n + 20) : 0); }, 0); const d = sc(g.h1, g.regA) - sc(g.h2, g.regB); if (d) { n++; const fav = d > 0 ? g.y : 1 - g.y; w += fav; e += d > 0 ? g.pB : 1 - g.pB; xs.push(d); ys.push(g.y - g.pB); } }
    if (!g.cross) for (const [hs, , , y, pe] of sides(g)) for (const h of hs) { const k = g.regA + "|" + h, v = Rst.get(k) || { n: 0, r: 0 }; v.n++; v.r += y - pe; Rst.set(k, v); } }
  return { tag: "b", predictive: verdict("D2 "), predictiveRegionHero: verdict("A8 "), crossGames: n, homeMetaFavouredWins: w, expectedFromStrength: r3(e), residualPerGame: n ? r3((w - e) / n) : null, corrScoreVsResidual: r3(pearson(xs, ys)), note: "home-region hero residuals learned from domestic games only, applied to each team in international games (window)" }; })();
const regionMeta = { tag: "b", regions: regRows, transfer };

// ---------- composition shape
const compo = DF?.composition || null;

// ---------- M8 teams
const M8 = D.rj(path.join(D.PUB, "m8.json")); const m8 = [...M8.main.map((t) => ({ ...t, slot: "main" })), ...M8.wildcard.map((t) => ({ ...t, slot: "wildcard" })), ...(M8.alsoListed || []).map((t) => ({ ...t, slot: "alsoListed" }))].filter((t) => t.team);
const glob = heroTab(WIN);
function ident(t) {
  const k = D.key(t.team); const gs = ALL.filter((g) => (g.a === k || g.b === k) && g.ds >= W0 && g.ds < END); const gs4 = ALL.filter((g) => (g.a === k || g.b === k) && g.ds >= "2026-08-14" && g.ds < END);
  const n = gs.length; if (!n) return { team: t.team, slot: t.slot, games: 0, note: "no drafted games in the window" };
  const P = new Map(), BF = new Map(), BF1 = new Map(), BM = new Map(); let w = 0, exp = 0;
  const mine = (g) => (g.a === k ? { hs: g.h1, ban: g.b1, faced: g.b2, y: g.y, p: g.pB } : { hs: g.h2, ban: g.b2, faced: g.b1, y: 1 - g.y, p: 1 - g.pB });
  for (const g of gs) { const s = mine(g); w += s.y; exp += s.p; s.hs.forEach((h) => { const v = P.get(h) || { n: 0, w: 0 }; v.n++; v.w += s.y; P.set(h, v); }); s.faced.forEach((h, i) => { BF.set(h, (BF.get(h) || 0) + 1); if (i < 3) BF1.set(h, (BF1.get(h) || 0) + 1); }); s.ban.forEach((h) => BM.set(h, (BM.get(h) || 0) + 1)); }
  const gl = (h) => (glob.get(h)?.p || 0) / N;
  const comfort = [...P].filter(([h, v]) => v.n >= 4 && v.n / n - gl(h) > 0).map(([h, v]) => ({ hero: NAME(h), key: h, picks: v.n, share: r3(v.n / n), tier1Share: r3(gl(h)), over: r3(v.n / n - gl(h)), wins: v.w })).sort((a, b) => b.picks - a.picks || b.over - a.over).slice(0, 5);
  // record when the top comfort hero (and any of top-3) is banned by the opponent vs not
  const top1 = comfort[0]?.key, top3 = comfort.slice(0, 3).map((c) => c.key);
  const rec = (f) => { const xs = gs.filter(f).map(mine); const ww = xs.reduce((a, s) => a + s.y, 0), ee = xs.reduce((a, s) => a + s.p, 0); return { games: xs.length, wins: ww, wr: xs.length ? r3(ww / xs.length) : null, wilson: wilson(ww, xs.length), expectedFromStrength: xs.length ? r3(ee / xs.length) : null }; };
  const topN = (M, k) => [...M].sort((a, b) => b[1] - a[1]).slice(0, k).map(([h, c]) => [NAME(h), c]);
  const last20 = gs.slice(-20).map(mine), LB = new Map(); for (const s of last20) s.faced.slice(0, 3).forEach((h) => LB.set(h, (LB.get(h) || 0) + 1));
  return { team: t.team, slot: t.slot, region: t.region, games: n, games4m: gs4.length, wins: w, wr: r3(w / n), expectedFromStrength: r3(exp / n), uniqueHeroes: P.size,
    comfort: comfort.map(({ key, ...c }) => c), bansFaced: topN(BF, 6), phase1BansFaced: topN(BF1, 5), bansMade: topN(BM, 6), likelyBansAgainst_last20_phase1: topN(LB, 4),
    top1Comfort: top1 ? NAME(top1) : null, whenTop1Banned: top1 ? rec((g) => mine(g).faced.includes(top1)) : null, whenTop1Available: top1 ? rec((g) => !mine(g).faced.includes(top1)) : null, whenAnyTop3Banned: rec((g) => top3.some((h) => mine(g).faced.includes(h))), whenNoTop3Banned: rec((g) => !top3.some((h) => mine(g).faced.includes(h))),
    confidence: n >= 40 ? "medium" : n >= 20 ? "low" : "very low", tag: "b" };
}
const m8Teams = m8.map(ident);
// pooled across M8 teams: comfort-banned effect after strength
const pooled = (() => { let a = { n: 0, w: 0, e: 0 }, b = { n: 0, w: 0, e: 0 }; for (const t of m8Teams) if (t.whenAnyTop3Banned) { const x = t.whenAnyTop3Banned, y = t.whenNoTop3Banned; a.n += x.games; a.w += x.wins; a.e += (x.expectedFromStrength || 0) * x.games; b.n += y.games; b.w += y.wins; b.e += (y.expectedFromStrength || 0) * y.games; } return { top3Banned: { games: a.n, wr: r3(a.w / a.n), exp: r3(a.e / a.n), residual: r3((a.w - a.e) / a.n) }, noneBanned: { games: b.n, wr: r3(b.w / b.n), exp: r3(b.e / b.n), residual: r3((b.w - b.e) / b.n) }, predictive: verdict("C2 "), predictiveDenied: verdict("C1 ") }; })();

// ---------- what to show / hide in the Draft lab
const show = [
  { item: "Pick/ban priority (contest, ban share, phase-1 bans)", n: NP, confidence: "high (rank stable across halves)", tag: "b" },
  { item: "Draft edge from hero strength (formula p = sigmoid(a*s + b*D)) as a small adjustment, with the hero effects e_h and their picks", confidence: "proven on newer games, but small: about 0.0035 Brier; typical shift 0.23 logit (about 5-6 points of win chance)", tag: heroTiers.predictive.tag },
  { item: "Hero tiers S and D (adjusted interval excludes 0), with n and interval", n: heroTiers.S.length + heroTiers.D.length, confidence: "medium; individual tiers are descriptive, flagged count vs chance shown", tag: "b" },
  { item: "Patch before/after for 2.2.16 / 2.2.16a heroes (pick and ban rates)", confidence: "high for rates, low for win rates", tag: "b" },
  { item: "M8 team identities: comfort heroes, bans faced/made, likely phase-1 bans", confidence: "per-team n shown; medium when >= 40 games", tag: "b" },
  { item: "Region contest profiles and similarity", confidence: "high for rates", tag: "b" },
];
const hide = [
  { item: "Hero pair (synergy) and head-to-head counter win rates", why: "split-half r ~ 0 (rc-m1); low-rank embeddings did not help walk-forward", tag: "b" },
  { item: "Lane matchup win rates", why: "noise at these sample sizes; lane family did not help walk-forward", tag: "b" },
  { item: "Composition rules (more supports / more tanks), CC totals, flex counts, ban-denial and signature-hero effects as win predictors", why: "did not lower Brier on newer games (draft-formula.json families B1, B2, C1-C3)", tag: "b" },
  { item: "Player x hero / team x hero win rates as predictions", why: "shown as comfort (usage) only; win-rate versions did not predict", tag: "b" },
  { item: "Early/late hero labels unless |z| >= 2.5 and same sign in both halves", why: "few heroes pass; split-half r shown", tag: "b" },
];

const OUT = { generated: "draft-formula-lab " + new Date().toISOString(), command: "node scripts/mlbb/draft-formula-lab.mjs", window: [W0, END], currentPatchWindow: [PATCH0, END], data: { ...info, windowGames: N, patchGames: NP, halfSplit: mid },
  meta: { heroTiers, patchFx, priority, earlyLate, regionMeta, composition: compo ? { tag: "b", predictive: verdict("B1 "), byPeriod: compo } : null, m8DraftIdentity: m8Teams, m8ComfortBannedPooled: pooled }, draftLab: { show, hide } };
fs.writeFileSync(path.join(D.MD, "draft-formula-lab.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ data: OUT.data, stability: heroStability, S: heroTiers.S.map((r) => [r.hero, r.picks, r.adjEdge, r.adjEdge95]), D: heroTiers.D.map((r) => [r.hero, r.picks, r.adjEdge, r.adjEdge95]), earlyLate: { tested: earlyLate.tested, sig: earlyLate.absZ196, exp: earlyLate.expectedByChance, r: earlyLate.halvesCorr, checked: earlyLate.checked }, transfer, pooled }, null, 1));
