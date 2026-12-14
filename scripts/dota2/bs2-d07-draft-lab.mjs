// BS2-D07: Draft-lab meta scout. Reads data/dota2/*.json only (no network), writes data/dota2/bs2-d07-draft-lab.json.
// Run: node scripts/dota2/bs2-d07-draft-lab.mjs
// Rule: every family enumerates a full variant grid, scores each on OLDER window A only, picks the best on A,
// then reports that pick (and 2-3 runner-ups) on NEWER window B. B is never used for choosing.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const D = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "data/dota2", f), "utf8"));
const M = D("matches.json").matches, L = D("leagues.json"), H = D("heroes.json").heroes, P = D("patches.json").patches;
const TEAMS = (() => { try { return D("teams.json"); } catch { return {}; } })();
const hn = (id) => H[id]?.name || `hero${id}`;
const tn = (id) => TEAMS?.[id]?.name || TEAMS?.teams?.[id]?.name || `team${id}`;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const DAY = 86400, ts = (s) => Date.parse(s) / 1000;
const A0 = ts("2026-08-14T00:00:00Z"), B0 = ts("2026-10-15T00:00:00Z"), END = ts("2026-12-01T00:00:00Z");
const MAJOR = P.filter((p) => /^\d+\.\d+$/.test(p.patch)).map((p) => ts(p.date)); // 7.40, 7.41, 7.42 major patch starts
const majorsBetween = (t1, t2) => MAJOR.filter((x) => x > t1 && x <= t2).length;

// ---------- seeded RNG ----------
const mulberry = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const SEED = 20261214, NB = 2000;

// ---------- exclusion (same rule as draft-formula/profiles) ----------
const lname = (id) => L[id]?.name || "";
const exRule = (id) => { const n = lname(id); return /streamer|party to play|ticu/i.test(n) || /[㐀-鿿]/.test(n); };

// ---------- parse all usable games (full history, for training lookbacks) ----------
const G = [];
for (const m of [...M].sort((a, b) => a.t - b.t)) {
  if (exRule(m.lg) || !m.dr || !m.pl) continue;
  const toks = m.dr.split(",").filter(Boolean); if (toks.length !== 24) continue;
  const picks = [[], []], bans = [[], []], ph1 = [[], []], ph1Ban = [[], []], ph1Pick = [[], []]; let pi = 0, bi = 0; const pickIdx = new Map();
  for (const tok of toks) {
    const [k, h] = tok.split(":"), s = +k[1], hero = +h;
    if (k[0] === "p") { picks[s].push(hero); pickIdx.set(hero, pi); if (pi < 2) { ph1[s].push(hero); ph1Pick[s].push(hero); } pi++; }
    else { bans[s].push(hero); if (bi < 7) { ph1[s].push(hero); ph1Ban[s].push(hero); } bi++; }
  }
  if (picks[0].length !== 5 || picks[1].length !== 5) continue;
  const pl = m.pl.split(",").filter(Boolean).map((s) => { const [acc, hero, slot, , , , gpm] = s.split(":").map(Number); return { acc, hero, side: slot < 128 ? 0 : 1, gpm }; });
  if (pl.length !== 10) continue;
  for (const s of [0, 1]) pl.filter((p) => p.side === s).sort((a, b) => b.gpm - a.gpm).forEach((p, i) => (p.pos = i + 1));
  G.push({ id: m.id, t: m.t, rw: m.rw, r: m.r, d: m.d, sid: m.sid || m.id, lg: m.lg, picks, bans, ph1, ph1Ban, ph1Pick, pickIdx, pl, ga15: m.ga?.[0] ?? null });
}
// pre-game Elo over full included history
{ const elo = new Map(); for (const g of G) { const ra = elo.get(g.r) ?? 1500, rd = elo.get(g.d) ?? 1500, e = 1 / (1 + 10 ** ((rd - ra) / 400)); g.e = e; elo.set(g.r, ra + 32 * (g.rw - e)); elo.set(g.d, rd - 32 * (g.rw - e)); } }
const win = (g, s) => (s === 0 ? g.rw : 1 - g.rw), eS = (g, s) => (s === 0 ? g.e : 1 - g.e), team = (g, s) => (s === 0 ? g.r : g.d);
const WA = G.filter((g) => g.t >= A0 && g.t < B0), WB = G.filter((g) => g.t >= B0 && g.t < END);
const before = (t, lb) => { // games in [t-lb, t)
  let lo = 0, hi = G.length; while (lo < hi) { const md = (lo + hi) >> 1; if (G[md].t < t - lb) lo = md + 1; else hi = md; }
  const out = []; for (let i = lo; i < G.length && G[i].t < t; i++) out.push(G[i]); return out;
};

// ---------- cluster bootstrap (series) ----------
function boot(rows, stat, seed = SEED, nb = NB) { // rows: [{c: clusterId, ...}], stat(rows)->number
  const cl = new Map(); for (const r of rows) { if (!cl.has(r.c)) cl.set(r.c, []); cl.get(r.c).push(r); }
  const keys = [...cl.keys()], rnd = mulberry(seed), vals = [];
  for (let b = 0; b < nb; b++) { const rs = []; for (let i = 0; i < keys.length; i++) rs.push(...cl.get(keys[Math.floor(rnd() * keys.length)])); const v = stat(rs); if (isFinite(v)) vals.push(v); }
  vals.sort((a, b) => a - b); return [r3(vals[Math.floor(0.025 * vals.length)]), r3(vals[Math.floor(0.975 * vals.length) - 1])];
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const meanKey = (k) => (rs) => mean(rs.map((r) => r[k]));
const corr = (xs, ys) => { const mx = mean(xs), my = mean(ys); let n = 0, a = 0, b = 0; for (let i = 0; i < xs.length; i++) { n += (xs[i] - mx) * (ys[i] - my); a += (xs[i] - mx) ** 2; b += (ys[i] - my) ** 2; } return n / Math.sqrt(a * b); };
const spearman = (xs, ys) => { const rk = (v) => { const o = v.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]), r = []; o.forEach(([, i], j) => (r[i] = j)); return r; }; return corr(rk(xs), rk(ys)); };
const summ = (rows, k) => ({ n: rows.length, mean: r3(mean(rows.map((r) => r[k]))), ci95: boot(rows, meanKey(k)) });
const rank = (vars, keyA) => [...vars].sort((a, b) => b[keyA] - a[keyA]);

// weighted counter from a game list
const topK = (cnt, k) => [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map((x) => x[0]);

// =====================================================================================
// 1. GLOBAL PHASE-1 PRIORITY LIST: can a rolling list predict the next game's phase-1 heroes (7 bans + 2 picks)?
// metric = hits of the game's 9 phase-1 heroes inside the list's top 10, per game.
// =====================================================================================
function p1List(t, v) {
  const cnt = new Map(); for (const g of before(t, v.lb * DAY)) { const w = v.tau ? Math.exp(-(t - g.t) / (v.tau * DAY)) : 1; const hs = v.src === "phase1" ? [...g.ph1[0], ...g.ph1[1]] : [...g.picks[0], ...g.picks[1], ...g.bans[0], ...g.bans[1]]; for (const h of hs) cnt.set(h, (cnt.get(h) || 0) + w); }
  return topK(cnt, 10);
}
function p1Score(W, v) { const cache = new Map(); return W.map((g) => { const day = Math.floor(g.t / DAY); if (!cache.has(day)) cache.set(day, new Set(p1List(day * DAY, v))); const L10 = cache.get(day); const hs = [...g.ph1[0], ...g.ph1[1]]; return { c: g.sid, hits: hs.filter((h) => L10.has(h)).length }; }); }
const P1V = []; for (const src of ["phase1", "anyContest"]) for (const lb of [7, 14, 30, 60, 120]) for (const tau of [0, lb / 2]) P1V.push({ src, lb, tau });
const p1Res = P1V.map((v) => { const a = p1Score(WA, v); return { v, a, A: mean(a.map((r) => r.hits)) }; });
const p1Rank = rank(p1Res, "A");
const p1Report = p1Rank.slice(0, 4).map((x, i) => ({ rank: i + 1, variant: x.v, older_A: summ(x.a, "hits"), newer_B: summ(p1Score(WB, x.v), "hits") }));
const p1Worst = { variant: p1Rank.at(-1).v, older_A_mean: r3(p1Rank.at(-1).A) };
// chance baseline: 9 phase-1 heroes, list of 10 drawn from ~126 heroes -> about 9*10/126
const p1Chance = r3(9 * 10 / Object.keys(H).length);

// =====================================================================================
// 2. TEAM PHASE-1 (own first 3-4 bans + first pick) and 3. BANS TARGETED AT A TEAM
// score = teamCount + m * globalShare (m=Inf -> pure global list). precision@5 vs pure global; diff per team-game.
// =====================================================================================
function teamLists(t, tm, lb) { // team own phase1 actions, bans against team in phase1, global phase1 share
  const own = new Map(), vs = new Map(), glob = new Map(); let nT = 0, nG = 0;
  for (const g of before(t, lb * DAY)) {
    nG++; for (const s of [0, 1]) for (const h of g.ph1[s]) glob.set(h, (glob.get(h) || 0) + 1);
    for (const s of [0, 1]) if (team(g, s) === tm) { nT++; for (const h of g.ph1[s]) own.set(h, (own.get(h) || 0) + 1); for (const h of g.ph1Ban[1 - s]) vs.set(h, (vs.get(h) || 0) + 1); }
  }
  return { own, vs, glob, nT, nG };
}
const blendTop = (tc, glob, nG, m, k = 5) => { const sc = new Map(); for (const [h, c] of glob) sc.set(h, (m === Infinity ? 0 : 0) + (m === Infinity ? c / nG : m * c / nG / 2)); if (m !== Infinity) for (const [h, c] of tc) sc.set(h, (sc.get(h) || 0) + c); return topK(sc, k); };
// player comfort (top-N heroes per player in prior lookback, needs >= 8 prior games)
const ccCache = new Map();
function comfortOf(t, accs, lb, topN) { // uses counts from games in [day-lb, day) (day-level cache), excludes the game's own day
  const day = Math.floor(t / DAY), key = day + "|" + lb;
  if (!ccCache.has(key)) { const per = new Map(); for (const g of before(day * DAY, lb * DAY)) for (const p of g.pl) { if (!per.has(p.acc)) per.set(p.acc, { n: 0, h: new Map() }); const x = per.get(p.acc); x.n++; x.h.set(p.hero, (x.h.get(p.hero) || 0) + 1); } ccCache.set(key, per); }
  const per = ccCache.get(key), out = new Map(); for (const a of accs) { const x = per.get(a); if (x && x.n >= 8) out.set(a, topK(x.h, topN)); } return out;
}
const MINT = 8; const g7 = new Map();
function teamScore(W, v, kind) {
  const rows = [], cache = new Map();
  for (const g of W) for (const s of [0, 1]) {
    const tm = team(g, s), key = `${tm}|${Math.floor(g.t / DAY)}|${v.lb}`;
    if (!cache.has(key)) cache.set(key, teamLists(g.t, tm, v.lb)); const T = cache.get(key); if (T.nT < MINT) continue;
    const actual = kind === "own" ? g.ph1[s] : g.ph1Ban[1 - s];
    let list;
    if (v.src === "comfort") { const cf = comfortOf(g.t, g.pl.filter((p) => p.side === s).map((p) => p.acc), 120, 3); const c = new Map(); for (const hs of cf.values()) hs.forEach((h, i) => c.set(h, (c.get(h) || 0) + (3 - i))); for (const [h, x] of T.glob) c.set(h, (c.get(h) || 0) + v.m * x / T.nG / 2); list = topK(c, 5); }
    else list = blendTop(kind === "own" ? T.own : T.vs, T.glob, T.nG, v.m);
    const globList = topK(T.glob, 5);
    const d7 = Math.floor(g.t / DAY); if (!g7.has(d7)) g7.set(d7, p1List(d7 * DAY, { src: "phase1", lb: 7, tau: 3.5 }).slice(0, 5)); const glob7 = g7.get(d7);
    const hit = actual.filter((h) => list.includes(h)).length, hitG = actual.filter((h) => globList.includes(h)).length, hit7 = actual.filter((h) => glob7.includes(h)).length;
    rows.push({ c: g.sid, prec: hit / 5, precG: hitG / 5, gain: (hit - hitG) / 5, prec7: hit7 / 5, gain7: (hit - hit7) / 5 });
  }
  return rows;
}
const TV = []; for (const lb of [60, 90, 180]) for (const m of [0, 2, 5, 10, 20]) TV.push({ src: "history", lb, m });
const TVvs = [...TV, ...[0, 5, 20].map((m) => ({ src: "comfort", lb: 90, m }))];
const famTeam = (kind, vars) => { const res = vars.map((v) => { const a = teamScore(WA, v, kind); return { v, a, A: mean(a.map((r) => r.gain)) }; }); const rk = rank(res, "A"); return { variantsTried: vars.length, top: rk.slice(0, 4).map((x, i) => { const b = teamScore(WB, x.v, kind); return { rank: i + 1, variant: x.v, older_A: { teamGames: x.a.length, precision5: summ(x.a, "prec").mean, globalPrecision5: summ(x.a, "precG").mean, gainVsGlobal: summ(x.a, "gain"), rolling7dGlobalPrecision5: summ(x.a, "prec7").mean, gainVsRolling7dGlobal: summ(x.a, "gain7") }, newer_B: { teamGames: b.length, precision5: summ(b, "prec").mean, globalPrecision5: summ(b, "precG").mean, gainVsGlobal: summ(b, "gain"), rolling7dGlobalPrecision5: summ(b, "prec7").mean, gainVsRolling7dGlobal: summ(b, "gain7") } }; }), worstOnA: { variant: rk.at(-1).v, gainA: r3(rk.at(-1).A) } }; };
const teamOwn = famTeam("own", TV);
const teamVs = famTeam("vs", TVvs);

// =====================================================================================
// 4. COMFORT DENIAL EFFECT: opponent bans that hit a team's player-comfort heroes -> does that team win less than Elo says?
// statistic = slope of (win - eloExpected) on number of comfort heroes denied (per team-side), and gold@15 diff.
// =====================================================================================
function denyRows(W, v) {
  const rows = [];
  for (const g of W) {
    const cf = comfortOf(g.t, g.pl.map((p) => p.acc), v.lb, v.topN);
    const den = [0, 1].map((s) => { const set = new Set(g.pl.filter((p) => p.side === s).flatMap((p) => cf.get(p.acc) || [])); const bans = v.scope === "phase1" ? g.ph1Ban[1 - s] : g.bans[1 - s]; return bans.filter((h) => set.has(h)).length; });
    const got = [0, 1].map((s) => g.pl.filter((p) => p.side === s && (cf.get(p.acc) || []).includes(p.hero)).length);
    rows.push({ c: g.sid, dd: den[0] - den[1], gd: got[0] - got[1], res: g.rw - g.e, ga: g.ga15 });
  }
  return rows;
}
const slope = (k) => (rs) => { const x = rs.map((r) => r[k]), y = rs.map((r) => r.res), mx = mean(x), my = mean(y); let n = 0, d = 0; for (let i = 0; i < x.length; i++) { n += (x[i] - mx) * (y[i] - my); d += (x[i] - mx) ** 2; } return n / d; };
const DV = []; for (const lb of [90, 180, 365]) for (const topN of [2, 3, 5]) for (const scope of ["phase1", "all"]) DV.push({ lb, topN, scope });
const dCache = new Map(); const dRows = (W, v, tag) => { const k = tag + JSON.stringify(v); if (!dCache.has(k)) dCache.set(k, denyRows(W, v)); return dCache.get(k); };
// choose on A by the deny slope most negative (the hypothesis: denying comfort hurts the denied team)
const dRes = DV.map((v) => { const a = dRows(WA, v, "A"); return { v, A: -slope("dd")(a) }; });
const dRank = rank(dRes, "A");
const denial = { variantsTried: DV.length, hypothesis: "more comfort heroes banned against you -> win below Elo expectation (negative slope)", top: dRank.slice(0, 4).map((x, i) => { const a = dRows(WA, x.v, "A"), b = dRows(WB, x.v, "B"); const gaA = a.filter((r) => r.ga), gaB = b.filter((r) => r.ga); const gslope = (rs) => { const x = rs.map((r) => r.dd), y = rs.map((r) => r.ga), mx = mean(x), my = mean(y); let n = 0, d = 0; for (let j = 0; j < x.length; j++) { n += (x[j] - mx) * (y[j] - my); d += (x[j] - mx) ** 2; } return n / d; };
  return { rank: i + 1, variant: x.v, older_A: { games: a.length, meanAbsDenyDiff: r3(mean(a.map((r) => Math.abs(r.dd)))), slopeWinResidPerDeny: r3(slope("dd")(a)), ci95: boot(a, slope("dd")), gold15PerDeny: r3(gslope(gaA)), gold15Ci95: boot(gaA, gslope) }, newer_B: { games: b.length, slopeWinResidPerDeny: r3(slope("dd")(b)), ci95: boot(b, slope("dd")), gold15PerDeny: r3(gslope(gaB)), gold15Ci95: boot(gaB, gslope) }, gotComfort: { A: { slope: r3(slope("gd")(a)), ci95: boot(a, slope("gd")) }, B: { slope: r3(slope("gd")(b)), ci95: boot(b, slope("gd")) } } }; }) };
// how often comfort heroes get banned at all (descriptive): share of phase-1 bans that hit opponent comfort (lb 180, top3)
const comfortBanShare = (W) => { let hit = 0, tot = 0; for (const g of W) { const cf = comfortOf(g.t, g.pl.map((p) => p.acc), 180, 3); for (const s of [0, 1]) { const set = new Set(g.pl.filter((p) => p.side === s).flatMap((p) => cf.get(p.acc) || [])); for (const h of g.ph1Ban[1 - s]) { tot++; if (set.has(h)) hit++; } } } return r3(hit / tot); };
denial.descriptive = { phase1BansHittingOpponentComfortTop3_A: comfortBanShare(WA), B: comfortBanShare(WB) };

// =====================================================================================
// 5. FLEX: hero role spread (GPM rank band). Stability of flex index older vs newer, and value of early flex picks / role swaps.
// =====================================================================================
const BANDS = { b3: (p) => (p === 1 ? 0 : p <= 3 ? 1 : 2), b2: (p) => (p <= 3 ? 0 : 1), b5: (p) => p - 1 };
function flexTable(games, band) { const T = new Map(); for (const g of games) for (const p of g.pl) { if (!T.has(p.hero)) T.set(p.hero, [0, 0, 0, 0, 0]); T.get(p.hero)[BANDS[band](p.pos)]++; } const out = new Map(); for (const [h, c] of T) { const n = c.reduce((x, y) => x + y, 0); out.set(h, { n, flex: 1 - Math.max(...c) / n, modal: c.indexOf(Math.max(...c)) }); } return out; }
function flexStability(band, minN) { const tA = flexTable(WA, band), tB = flexTable(WB, band); const hs = [...tA.keys()].filter((h) => tA.get(h).n >= minN && tB.get(h)?.n >= minN); const x = hs.map((h) => tA.get(h).flex), y = hs.map((h) => tB.get(h).flex); return { heroes: hs.length, spearmanAvsB: r3(spearman(x, y)), ci95: (() => { const rnd = mulberry(SEED), v = []; for (let b = 0; b < NB; b++) { const idx = hs.map(() => Math.floor(rnd() * hs.length)); v.push(spearman(idx.map((i) => x[i]), idx.map((i) => y[i]))); } v.sort((a, b) => a - b); return [r3(v[50]), r3(v[1949])]; })() }; }
function flexRows(W, v) { // training = previous 120d before each game (daily cache)
  const cache = new Map(), rows = [];
  for (const g of W) { const day = Math.floor(g.t / DAY); if (!cache.has(day)) cache.set(day, flexTable(before(day * DAY, 120 * DAY), v.band)); const T = cache.get(day);
    for (const s of [0, 1]) for (const p of g.pl.filter((q) => q.side === s)) { const x = T.get(p.hero); if (!x || x.n < 10) continue; const early = g.pickIdx.get(p.hero) < 2;
      rows.push({ c: g.sid, flexEarly: early ? (x.flex >= v.th ? 1 : 0) : null, early, swap: BANDS[v.band](p.pos) !== x.modal ? 1 : 0, res: win(g, s) - eS(g, s), pickIdx: g.pickIdx.get(p.hero), isFlex: x.flex >= v.th ? 1 : 0 }); } }
  return rows;
}
const diffStat = (k) => (rs) => { const a = rs.filter((r) => r[k] === 1), b = rs.filter((r) => r[k] === 0); return a.length && b.length ? mean(a.map((r) => r.res)) - mean(b.map((r) => r.res)) : NaN; };
const FV = []; for (const band of ["b2", "b3", "b5"]) for (const th of [0.15, 0.25, 0.35, 0.45]) FV.push({ band, th });
const fCache = new Map(); const fRows = (W, v, tag) => { const k = tag + JSON.stringify(v); if (!fCache.has(k)) fCache.set(k, flexRows(W, v)); return fCache.get(k); };
const earlyOnly = (rs) => rs.filter((r) => r.early);
const fRes = FV.map((v) => ({ v, A: diffStat("flexEarly")(earlyOnly(fRows(WA, v, "A"))) })).filter((x) => isFinite(x.A));
const fRank = rank(fRes, "A");
const flex = {
  variantsTried: FV.length,
  stability: Object.fromEntries(["b2", "b3", "b5"].map((b) => [b, flexStability(b, 15)])),
  earlyFlexPickValue: fRank.slice(0, 4).map((x, i) => { const a = earlyOnly(fRows(WA, x.v, "A")), b = earlyOnly(fRows(WB, x.v, "B")); return { rank: i + 1, variant: x.v, older_A: { earlyPicks: a.length, flexShare: r3(mean(a.map((r) => r.flexEarly))), residDiffFlexMinusNot: r3(diffStat("flexEarly")(a)), ci95: boot(a, diffStat("flexEarly")) }, newer_B: { earlyPicks: b.length, flexShare: r3(mean(b.map((r) => r.flexEarly))), residDiffFlexMinusNot: r3(diffStat("flexEarly")(b)), ci95: boot(b, diffStat("flexEarly")) } }; }),
  roleSwap: ["b2", "b3"].map((band) => { const v = { band, th: 0.25 }; const a = fRows(WA, v, "A"), b = fRows(WB, v, "B"); return { band, older_A: { heroGames: a.length, swapShare: r3(mean(a.map((r) => r.swap))), residDiffSwapMinusOnRole: r3(diffStat("swap")(a)), ci95: boot(a, diffStat("swap")) }, newer_B: { heroGames: b.length, swapShare: r3(mean(b.map((r) => r.swap))), residDiffSwapMinusOnRole: r3(diffStat("swap")(b)), ci95: boot(b, diffStat("swap")) } }; }),
  pickTiming: (() => { const v = { band: "b3", th: 0.25 }; const f = (rs) => ({ flexMeanPickIdx: r3(mean(rs.filter((r) => r.isFlex).map((r) => r.pickIdx))), nonFlexMeanPickIdx: r3(mean(rs.filter((r) => !r.isFlex).map((r) => r.pickIdx))), ci95FlexMinusNot: boot(rs, (q) => mean(q.filter((r) => r.isFlex).map((r) => r.pickIdx)) - mean(q.filter((r) => !r.isFlex).map((r) => r.pickIdx)), SEED, 500) }); return { variant: v, older_A: f(fRows(WA, v, "A")), newer_B: f(fRows(WB, v, "B")) }; })(),
};

// =====================================================================================
// 6. HERO LEANS WITH PATCH POOLING: lean_h = sum w*(win - elo) / (sum w + k). Weekly refit, predicts each game's residual.
// score = corr(leanDiff radiant-dire, rw - e) across window games. Also split-half reliability and CI width of leans.
// =====================================================================================
function fitLeans(t, v, games = null) {
  const S = new Map(), Wt = new Map(); const gs = games || before(t, v.lb * DAY);
  for (const g of gs) { const w = (v.tau ? Math.exp(-(t - g.t) / (v.tau * DAY)) : 1) * v.pd ** majorsBetween(g.t, t); for (const s of [0, 1]) { const r = win(g, s) - eS(g, s); for (const h of g.picks[s]) { S.set(h, (S.get(h) || 0) + w * r); Wt.set(h, (Wt.get(h) || 0) + w); } } }
  const out = new Map(); for (const [h, s] of S) out.set(h, s / (Wt.get(h) + v.k)); return { lean: out, wt: Wt };
}
function leanRows(W, v) { const cache = new Map(); return W.map((g) => { const wk = Math.floor((g.t - A0) / (7 * DAY)); if (!cache.has(wk)) cache.set(wk, fitLeans(A0 + wk * 7 * DAY, v).lean); const Lh = cache.get(wk); const ld = g.picks[0].reduce((a, h) => a + (Lh.get(h) || 0), 0) - g.picks[1].reduce((a, h) => a + (Lh.get(h) || 0), 0); return { c: g.sid, ld, res: g.rw - g.e }; }); }
const corrStat = (rs) => corr(rs.map((r) => r.ld), rs.map((r) => r.res));
const LV = []; for (const lb of [60, 120, 240, 365]) for (const tau of [0, 60, 120]) for (const k of [10, 30, 60]) for (const pd of [1, 0.5, 0.25]) LV.push({ lb, tau, k, pd });
const lRes = LV.map((v) => { const a = leanRows(WA, v); return { v, a, A: corrStat(a) }; });
const lRank = rank(lRes, "A");
const reliability = (v) => { const t = END, gs = before(t, v.lb * DAY); const odd = fitLeans(t, v, gs.filter((_, i) => i % 2)).lean, even = fitLeans(t, v, gs.filter((_, i) => !(i % 2))); const cnt = fitLeans(t, v, gs).wt; const hs = [...odd.keys()].filter((h) => even.lean.has(h) && (cnt.get(h) || 0) >= 10); return { heroes: hs.length, oddEvenR: r3(corr(hs.map((h) => odd.get(h)), hs.map((h) => even.lean.get(h)))) }; };
const leans = { variantsTried: LV.length, metric: "corr(sum hero lean radiant - dire, radiant win minus Elo expectation); weekly refit, training strictly before each week",
  top: lRank.slice(0, 4).map((x, i) => { const b = leanRows(WB, x.v); return { rank: i + 1, variant: x.v, older_A: { games: x.a.length, r: r3(x.A), ci95: boot(x.a, corrStat) }, newer_B: { games: b.length, r: r3(corrStat(b)), ci95: boot(b, corrStat) }, reliabilityAsOfEnd: reliability(x.v) }; }),
  baseline_60d_noPool: (() => { const v = { lb: 60, tau: 0, k: 30, pd: 1 }, a = lRes.find((x) => JSON.stringify(x.v) === JSON.stringify(v)), b = leanRows(WB, v); return { variant: v, rankOnA: lRank.indexOf(a) + 1, older_A: { r: r3(a.A), ci95: boot(a.a, corrStat) }, newer_B: { r: r3(corrStat(b)), ci95: boot(b, corrStat) }, reliabilityAsOfEnd: reliability(v) }; })(),
  worstOnA: { variant: lRank.at(-1).v, rA: r3(lRank.at(-1).A) } };
// current leans (as of END) with the A-chosen variant, CI by bootstrapping training games
const curLeans = (() => { const v = lRank[0].v, gs = before(END, v.lb * DAY), base = fitLeans(END, v, gs); const rnd = mulberry(SEED + 1), B = 400, samp = new Map();
  for (let b = 0; b < B; b++) { const rs = gs.map(() => gs[Math.floor(rnd() * gs.length)]); const f = fitLeans(END, v, rs).lean; for (const [h, x] of f) { if (!samp.has(h)) samp.set(h, []); samp.get(h).push(x); } }
  const rows = [...base.lean.entries()].filter(([h]) => base.wt.get(h) >= 15).map(([h, x]) => { const s = (samp.get(h) || []).sort((a, b) => a - b); return { hero: hn(h), id: h, leanPctPts: r3(x * 100), ci95PctPts: [r3(s[Math.floor(0.025 * s.length)] * 100), r3(s[Math.floor(0.975 * s.length) - 1] * 100)], weightedGames: r3(base.wt.get(h)) }; });
  rows.sort((a, b) => b.leanPctPts - a.leanPctPts); const ciExcl0 = rows.filter((r) => r.ci95PctPts[0] > 0 || r.ci95PctPts[1] < 0);
  return { variant: v, heroesWithWeight15: rows.length, ciExcludesZero: ciExcl0.length, medianCiWidthPctPts: r3([...rows].map((r) => r.ci95PctPts[1] - r.ci95PctPts[0]).sort((a, b) => a - b)[Math.floor(rows.length / 2)]), top10: rows.slice(0, 10), bottom10: rows.slice(-10).reverse() }; })();

// ---------- current descriptive cards (as of END) ----------
const v1 = p1Rank[0].v;
const curP1 = (() => { const gs = before(END, v1.lb * DAY), cnt = new Map(); for (const g of gs) for (const h of [...g.ph1[0], ...g.ph1[1]]) cnt.set(h, (cnt.get(h) || 0) + 1); return { variant: v1, games: gs.length, top10: topK(cnt, 10).map((h) => ({ hero: hn(h), phase1PerGame: r3(cnt.get(h) / gs.length) })) }; })();
const curTeams = (() => { const gs = before(END, 90 * DAY), n = new Map(); for (const g of gs) for (const s of [0, 1]) n.set(team(g, s), (n.get(team(g, s)) || 0) + 1);
  return [...n.entries()].filter(([, c]) => c >= 20).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([tm, c]) => { const T = teamLists(END, tm, 90); return { team: tn(tm), id: tm, games90d: c, ownPhase1Top5: topK(T.own, 5).map((h) => ({ hero: hn(h), perGame: r3(T.own.get(h) / T.nT) })), bannedVsThemPhase1Top5: topK(T.vs, 5).map((h) => ({ hero: hn(h), perGame: r3(T.vs.get(h) / T.nT) })) }; }); })();

const OUT = {
  meta: { script: "scripts/dota2/bs2-d07-draft-lab.mjs", run: "node scripts/dota2/bs2-d07-draft-lab.mjs", seed: SEED, bootstrap: `${NB} series-cluster resamples`, windows: { older_A: "2026-08-14..2026-10-14", newer_B: "2026-10-15..2026-11-30" }, games: { A: WA.length, B: WB.length },
    exclusion: "league name ~ /streamer|party to play|ticu/i or CJK characters; drafts with 24 actions and 10 players only", selectionRule: "every variant scored on A only; best on A reported on B with 2-3 runner-ups; B never used to choose", eloControl: "pre-game Elo (k=32) over full included history" },
  phase1Global: { variantsTried: P1V.length, metric: "hits of the game's 9 phase-1 heroes (7 bans+2 picks) in the list's top 10", chanceBaseline: p1Chance, top: p1Report, worstOnA: p1Worst },
  teamOwnPhase1: teamOwn, bansTargetedAtTeam: teamVs, comfortDenial: denial, flex, heroLeans: leans,
  cards: { currentPhase1List: curP1, currentHeroLeans: curLeans, teamPhase1Profiles: curTeams },
};
fs.writeFileSync(path.join(ROOT, "data/dota2/bs2-d07-draft-lab.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ games: OUT.meta.games, p1: p1Report.map((x) => [x.variant, x.older_A.mean, x.older_A.ci95, x.newer_B.mean, x.newer_B.ci95]), p1Chance,
  own: teamOwn.top.map((x) => [x.variant, x.older_A.gainVsGlobal, x.newer_B.gainVsGlobal, x.older_A.precision5, x.newer_B.precision5, x.older_A.gainVsRolling7dGlobal, x.newer_B.gainVsRolling7dGlobal, x.older_A.rolling7dGlobalPrecision5, x.newer_B.rolling7dGlobalPrecision5]),
  vs: teamVs.top.map((x) => [x.variant, x.older_A.gainVsGlobal, x.newer_B.gainVsGlobal, x.older_A.precision5, x.newer_B.precision5, x.older_A.gainVsRolling7dGlobal, x.newer_B.gainVsRolling7dGlobal, x.older_A.rolling7dGlobalPrecision5, x.newer_B.rolling7dGlobalPrecision5]),
  deny: denial.top.map((x) => [x.variant, x.older_A.slopeWinResidPerDeny, x.older_A.ci95, x.newer_B.slopeWinResidPerDeny, x.newer_B.ci95, x.gotComfort]), denyDesc: denial.descriptive,
  flex: { stab: flex.stability, early: flex.earlyFlexPickValue.map((x) => [x.variant, x.older_A, x.newer_B]), swap: flex.roleSwap, timing: flex.pickTiming },
  leans: { top: leans.top.map((x) => [x.variant, x.older_A, x.newer_B, x.reliabilityAsOfEnd]), base: leans.baseline_60d_noPool, worst: leans.worstOnA }, cur: { n: curLeans.heroesWithWeight15, excl0: curLeans.ciExcludesZero, w: curLeans.medianCiWidthPctPts, top: curLeans.top10.slice(0, 5) } }, null, 0));
