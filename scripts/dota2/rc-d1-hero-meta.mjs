// RC-D1: hero strength and meta reverse-check. Reads data/dota2/*.json only, writes data/dota2/rc-d1-hero-meta.json.
// Run: node scripts/dota2/rc-d1-hero-meta.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const D = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "data/dota2", f), "utf8"));
const M = D("matches.json").matches, L = D("leagues.json"), H = D("heroes.json").heroes, P = D("patches.json").patches;
const hn = (id) => H[id]?.name || `hero${id}`;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);

const START = Date.parse("2026-09-14T00:00:00Z") / 1000;
const P742 = Date.parse(P.find((p) => p.patch === "7.42").date) / 1000;
const EXCL_NAME = [/BETBOOM Streamers Battle/i, /1win Streamers League/i, /Party To Play/i];
const T1 = new Set([19102, 20208, 20279, 20395]); // my label: BLAST SLAM VIII/IX, PGL Wallachia S9, PARI UNIVERSE main event
const MIN = 15, K = 20;

// ---------- team Elo over full history (pre-game expectation, used only as a confound control) ----------
const all = [...M].sort((a, b) => a.t - b.t);
const elo = new Map(), pre = new Map();
for (const m of all) {
  const ra = elo.get(m.r) ?? 1500, rd = elo.get(m.d) ?? 1500, e = 1 / (1 + 10 ** ((rd - ra) / 400));
  pre.set(m.id, e);
  elo.set(m.r, ra + 32 * (m.rw - e)); elo.set(m.d, rd - 32 * (m.rw - e));
}

// ---------- window + exclusions ----------
const winAll = M.filter((m) => m.t >= START);
const lgCountAll = {};
for (const m of winAll) lgCountAll[m.lg] = (lgCountAll[m.lg] || 0) + 1;
const isChinese = (s) => /[一-鿿]/.test(s || "");
const excluded = {};
const keepLg = (lg) => {
  const name = L[lg]?.name || "";
  if (EXCL_NAME.some((r) => r.test(name))) return false;
  if (isChinese(name) && lgCountAll[lg] < 10) return false;
  return true;
};
const G0 = winAll.filter((m) => { const k = keepLg(m.lg); if (!k) excluded[L[m.lg]?.name || m.lg] = (excluded[L[m.lg]?.name || m.lg] || 0) + 1; return k; });

// ---------- parse ----------
const parse = (m) => {
  const picks = [[], []], bans = [[], []], order = [];
  let pi = 0, bi = 0;
  for (const tok of (m.dr || "").split(",").filter(Boolean)) {
    const [k, h] = tok.split(":"); const side = +k[1], hero = +h;
    if (k[0] === "p") { picks[side].push(hero); order.push({ t: "p", side, hero, i: pi++ }); }
    else { bans[side].push(hero); order.push({ t: "b", side, hero, i: bi++ }); }
  }
  const pl = (m.pl || "").split(",").filter(Boolean).map((s) => { const [acc, hero, slot, k, d, a, gpm, xpm] = s.split(":").map(Number); return { acc, hero, side: slot < 128 ? 0 : 1, k, d, a, gpm, xpm }; });
  // position by GPM rank within team (1 = highest GPM)
  for (const s of [0, 1]) pl.filter((p) => p.side === s).sort((a, b) => b.gpm - a.gpm).forEach((p, i) => (p.pos = i + 1));
  const heroSide = new Map(pl.map((p) => [p.hero, p]));
  return { ...m, picks, bans, order, pl, heroSide, eR: pre.get(m.id), ga15: m.ga?.[0] ?? null };
};
const G = G0.map(parse).filter((g) => g.picks[0].length === 5 && g.picks[1].length === 5).sort((a, b) => a.t - b.t);
const midT = G[Math.floor(G.length / 2)].t;
const leaguesUsed = {};
for (const g of G) leaguesUsed[L[g.lg]?.name || g.lg] = (leaguesUsed[L[g.lg]?.name || g.lg] || 0) + 1;

// ---------- stats helpers ----------
const wilson = (w, n, z = 1.96) => { if (!n) return [null, null]; const p = w / n, d = 1 + z * z / n, c = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((c - s) / d), r3((c + s) / d)]; };
const shrink = (w, n) => (w + K / 2) / (n + K);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const spearman = (xs, ys) => { const rk = (v) => { const o = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]), r = []; o.forEach(([, i], j) => (r[i] = j)); return r; }; const a = rk(xs), b = rk(ys), ma = mean(a), mb = mean(b); let n = 0, da = 0, db = 0; for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return r3(n / Math.sqrt(da * db)); };

function heroTable(games, rwOverride) {
  const T = {};
  const get = (h) => (T[h] ??= { hero: +h, n: 0, w: 0, bans: 0, p1: 0, contest1: 0, resid: 0, ga15: [], short: [0, 0], long: [0, 0], mid: [0, 0], rad: [0, 0], dire: [0, 0], first: [0, 0], last: [0, 0], behind: [0, 0], pos: {}, teams: {}, dur: [], t1: [0, 0], t2: [0, 0] });
  games.forEach((g, gi) => {
    const rw = rwOverride ? rwOverride[gi] : g.rw;
    const pickOrder = g.order.filter((o) => o.t === "p");
    for (const s of [0, 1]) for (const h of g.picks[s]) {
      const x = get(h), win = (s === 0) === (rw === 1) ? 1 : 0, eTeam = s === 0 ? g.eR : 1 - g.eR;
      x.n++; x.w += win; x.resid += win - eTeam; x.dur.push(g.dur / 60);
      if (g.ga15 != null && g.ga15 !== 0) { const gl = s === 0 ? g.ga15 : -g.ga15; x.ga15.push(gl); if (gl <= -3000) { x.behind[0]++; x.behind[1] += win; } }
      const bucket = g.dur < 1800 ? x.short : g.dur > 2400 ? x.long : x.mid; bucket[0]++; bucket[1] += win;
      (s === 0 ? x.rad : x.dire)[0]++; (s === 0 ? x.rad : x.dire)[1] += win;
      const po = pickOrder.find((o) => o.hero === h);
      if (po && po.i <= 1) { x.p1++; x.first[0]++; x.first[1] += win; }
      if (po && po.i >= 8) { x.last[0]++; x.last[1] += win; }
      const tb = T1.has(g.lg) ? x.t1 : x.t2; tb[0]++; tb[1] += win;
      const p = g.heroSide.get(h); if (p) { (x.pos[p.pos] ??= [0, 0]); x.pos[p.pos][0]++; x.pos[p.pos][1] += win; }
      const team = s === 0 ? g.r : g.d; x.teams[team] = (x.teams[team] || 0) + 1;
    }
    for (const o of g.order) if (o.t === "b") { get(o.hero).bans++; }
    // first-phase contest: first 7 bans + first 2 picks
    const fp = new Set(g.order.filter((o) => (o.t === "b" && o.i < 7) || (o.t === "p" && o.i < 2)).map((o) => o.hero));
    for (const h of fp) get(h).contest1++;
  });
  return T;
}

const N = G.length;
const summarize = (T, n) => Object.values(T).map((x) => ({
  hero: hn(x.hero), id: x.hero, n: x.n, wins: x.w, wr: r3(x.w / x.n), wilson: wilson(x.w, x.n), shrunk: r3(shrink(x.w, x.n)),
  pickRate: r3(x.n / n), banRate: r3(x.bans / n), contestRate: r3((x.n + x.bans) / n), phase1Contest: r3(x.contest1 / n), firstPhasePicks: x.p1,
  eloResid: r3(x.resid / x.n), ga15: x.ga15.length ? Math.round(mean(x.ga15)) : null, ga15n: x.ga15.length,
  short: { n: x.short[0], wr: r3(x.short[1] / x.short[0]) }, long: { n: x.long[0], wr: r3(x.long[1] / x.long[0]) },
  radiant: { n: x.rad[0], wr: r3(x.rad[1] / x.rad[0]) }, dire: { n: x.dire[0], wr: r3(x.dire[1] / x.dire[0]) },
  firstPick: { n: x.first[0], wr: r3(x.first[1] / x.first[0]) }, lastPick: { n: x.last[0], wr: r3(x.last[1] / x.last[0]) },
  behind15: { n: x.behind[0], wr: r3(x.behind[1] / x.behind[0]) }, avgDur: r3(mean(x.dur)),
  tier1: { n: x.t1[0], wr: r3(x.t1[1] / x.t1[0]) }, tier2: { n: x.t2[0], wr: r3(x.t2[1] / x.t2[0]) },
  pos: Object.fromEntries(Object.entries(x.pos).map(([k, v]) => [k, { n: v[0], wr: r3(v[1] / v[0]) }])),
  topTeamShare: r3(Math.max(...Object.values(x.teams)) / x.n),
}));

const ALL = summarize(heroTable(G), N);
const Ga = G.filter((g) => g.t < midT), Gb = G.filter((g) => g.t >= midT);
const H1 = Object.fromEntries(summarize(heroTable(Ga), Ga.length).map((x) => [x.id, x]));
const H2 = Object.fromEntries(summarize(heroTable(Gb), Gb.length).map((x) => [x.id, x]));
const Gpre = G.filter((g) => g.t < P742), Gpost = G.filter((g) => g.t >= P742);
const PRE = Object.fromEntries(summarize(heroTable(Gpre), Gpre.length).map((x) => [x.id, x]));
const POST = Object.fromEntries(summarize(heroTable(Gpost), Gpost.length).map((x) => [x.id, x]));

const elig = ALL.filter((x) => x.n >= MIN);
const stab = (id) => { const a = H1[id], b = H2[id]; if (!a || !b || a.n < 7 || b.n < 7) return { h1: a ? [a.n, a.wr] : null, h2: b ? [b.n, b.wr] : null, verdict: "unstable (thin half)" }; const ok = a.wr > 0.5 && b.wr > 0.5; return { h1: [a.n, a.wr], h2: [b.n, b.wr], verdict: ok ? "stable" : "unstable" }; };
const patchSplit = (id) => ({ pre742: PRE[id] ? [PRE[id].n, PRE[id].wr] : null, post742: POST[id] ? [POST[id].n, POST[id].wr] : null });

const top20 = [...elig].sort((a, b) => b.shrunk - a.shrunk).slice(0, 20).map((x, i) => ({ rank: i + 1, hero: x.hero, n: x.n, wr: x.wr, wilson: x.wilson, shrunk: x.shrunk, eloResid: x.eloResid, pickRate: x.pickRate, banRate: x.banRate, contestRate: x.contestRate, ga15: x.ga15, topTeamShare: x.topTeamShare, stability: stab(x.id), patch: patchSplit(x.id), wilsonExcludes50: x.wilson[0] > 0.5 }));

// Q2 first-phase priority
const phase1 = [...ALL].sort((a, b) => b.phase1Contest - a.phase1Contest).slice(0, 15).map((x) => ({ hero: x.hero, phase1Contest: x.phase1Contest, contestRate: x.contestRate, n: x.n, wr: x.wr, shrunk: x.shrunk, firstPick: x.firstPick, h1: H1[x.id]?.phase1Contest ?? null, h2: H2[x.id]?.phase1Contest ?? null }));

// Q3 duration
const durEl = elig.filter((x) => x.short.n >= 10 && x.long.n >= 10).map((x) => ({ hero: x.hero, short: x.short, long: x.long, diff: r3(x.long.wr - x.short.wr), avgDur: x.avgDur }));
const durShift = { longerGames: [...durEl].sort((a, b) => b.diff - a.diff).slice(0, 8), shorterGames: [...durEl].sort((a, b) => a.diff - b.diff).slice(0, 8), eligible: durEl.length };
const durBase = { short: G.filter((g) => g.dur < 1800).length, mid: G.filter((g) => g.dur >= 1800 && g.dur <= 2400).length, long: G.filter((g) => g.dur > 2400).length };

// Q4 ga15
const gaEl = elig.filter((x) => x.ga15n >= MIN);
const ga15 = { top: [...gaEl].sort((a, b) => b.ga15 - a.ga15).slice(0, 10).map((x) => ({ hero: x.hero, ga15: x.ga15, n: x.ga15n, wr: x.wr, h1: H1[x.id]?.ga15, h2: H2[x.id]?.ga15 })), bottom: [...gaEl].sort((a, b) => a.ga15 - b.ga15).slice(0, 10).map((x) => ({ hero: x.hero, ga15: x.ga15, n: x.ga15n, wr: x.wr, h1: H1[x.id]?.ga15, h2: H2[x.id]?.ga15 })), corrGa15WithWr: spearman(gaEl.map((x) => x.ga15), gaEl.map((x) => x.wr)), gamesWithGa15: G.filter((g) => g.ga15 != null && g.ga15 !== 0).length };
const ga15Halves = gaEl.filter((x) => H1[x.id]?.ga15 != null && H2[x.id]?.ga15 != null);
ga15.halfRankCorr = spearman(ga15Halves.map((x) => H1[x.id].ga15), ga15Halves.map((x) => H2[x.id].ga15));

// Q5 position reliability + hero-by-position
const accPos = {};
for (const g of G) for (const p of g.pl) if (p.acc) (accPos[p.acc] ??= []).push(p.pos);
const regs = Object.values(accPos).filter((a) => a.length >= 10);
const modalShare = regs.map((a) => { const c = {}; a.forEach((p) => (c[p] = (c[p] || 0) + 1)); return Math.max(...Object.values(c)) / a.length; });
const byModal = {};
for (const a of regs) { const c = {}; a.forEach((p) => (c[p] = (c[p] || 0) + 1)); const mo = +Object.entries(c).sort((x, y) => y[1] - x[1])[0][0]; (byModal[mo] ??= []).push(c[mo] / a.length); }
const posRel = { playersWith10: regs.length, meanModalShare: r3(mean(modalShare)), byModalPos: Object.fromEntries(Object.entries(byModal).map(([k, v]) => [k, { players: v.length, meanShare: r3(mean(v)) }])) };
const posRows = [];
for (const x of ALL) for (const [p, v] of Object.entries(x.pos)) if (v.n >= MIN) posRows.push({ hero: x.hero, id: x.id, pos: +p, n: v.n, wr: v.wr, shrunk: r3(shrink(Math.round(v.wr * v.n), v.n)) });
const posBest = {};
for (const p of [1, 2, 3, 4, 5]) posBest[p] = posRows.filter((r) => r.pos === p).sort((a, b) => b.shrunk - a.shrunk).slice(0, 5).map((r) => { const a = H1[r.id]?.pos?.[p], b = H2[r.id]?.pos?.[p]; return { ...r, h1: a || null, h2: b || null, stable: !!(a && b && a.n >= 5 && b.n >= 5 && a.wr > 0.5 && b.wr > 0.5) }; });

// Q6 under/over-picked
const medPick = [...elig].map((x) => x.pickRate).sort((a, b) => a - b)[Math.floor(elig.length / 2)];
const under = elig.filter((x) => x.pickRate < medPick && x.shrunk >= 0.54).sort((a, b) => b.shrunk - a.shrunk).map((x) => ({ hero: x.hero, n: x.n, pickRate: x.pickRate, wr: x.wr, wilson: x.wilson, shrunk: x.shrunk, eloResid: x.eloResid, stability: stab(x.id) }));
const topPick = [...elig].sort((a, b) => b.pickRate - a.pickRate).slice(0, 25);
const overLose = topPick.filter((x) => x.shrunk < 0.48).map((x) => ({ hero: x.hero, n: x.n, pickRate: x.pickRate, wr: x.wr, wilson: x.wilson, shrunk: x.shrunk, eloResid: x.eloResid, stability: (() => { const a = H1[x.id], b = H2[x.id]; return { h1: a && [a.n, a.wr], h2: b && [b.n, b.wr], verdict: a && b && a.wr < 0.5 && b.wr < 0.5 ? "stable" : "unstable" }; })() }));

// ---------- extra angles ----------
const ang = {};
// A1 half-to-half rank stability of hero WR (is hero WR predictive at all?)
const both = elig.filter((x) => H1[x.id]?.n >= 10 && H2[x.id]?.n >= 10);
ang.A1_halfWrRankCorr = { heroes: both.length, spearmanRaw: spearman(both.map((x) => H1[x.id].wr), both.map((x) => H2[x.id].wr)), spearmanContest: spearman(both.map((x) => H1[x.id].contestRate), both.map((x) => H2[x.id].contestRate)) };
// A2 permutation noise floor: heroes whose Wilson CI excludes 50% under shuffled outcomes
let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const realSig = elig.filter((x) => x.wilson[0] > 0.5 || x.wilson[1] < 0.5).length;
const permCounts = [];
for (let it = 0; it < 200; it++) { const rw = G.map((g) => (rnd() < 0.5 ? 1 : 0)); const S = summarize(heroTable(G, rw), N).filter((x) => x.n >= MIN); permCounts.push(S.filter((x) => x.wilson[0] > 0.5 || x.wilson[1] < 0.5).length); }
permCounts.sort((a, b) => a - b);
ang.A2_permutation = { eligibleHeroes: elig.length, realSignificant: realSig, permMean: r3(mean(permCounts)), perm95th: permCounts[189], permMax: permCounts[199], realSignificantHeroes: elig.filter((x) => x.wilson[0] > 0.5 || x.wilson[1] < 0.5).map((x) => [x.hero, x.n, x.wr, x.wilson]) };
// A3 side
ang.A3_radiantWr = { n: N, wr: r3(mean(G.map((g) => g.rw))), wilson: wilson(G.reduce((s, g) => s + g.rw, 0), N) };
// A4 contest vs WR: does priority predict wins?
ang.A4_contestVsWr = { spearman: spearman(elig.map((x) => x.contestRate), elig.map((x) => x.wr)), spearmanPhase1: spearman(elig.map((x) => x.phase1Contest), elig.map((x) => x.wr)) };
// A5 Elo-adjusted: correlation between raw WR and team-strength residual; heroes whose edge vanishes
ang.A5_eloAdj = { spearmanWrVsResid: spearman(elig.map((x) => x.wr), elig.map((x) => x.eloResid)), eloHitRate: r3(mean(G.map((g) => ((g.eR >= 0.5) === (g.rw === 1) ? 1 : 0)))), top20EdgeVanishes: top20.filter((x) => x.eloResid <= 0.01).map((x) => [x.hero, x.wr, x.eloResid]) };
// A6 one-team heroes
ang.A6_oneTeamHeroes = elig.filter((x) => x.topTeamShare >= 0.3).map((x) => [x.hero, x.n, x.wr, x.topTeamShare]);
// A7 tier1 vs tier2
const tEl = elig.filter((x) => x.tier1.n >= 10 && x.tier2.n >= 10);
ang.A7_tierSplit = { tier1Games: G.filter((g) => T1.has(g.lg)).length, tier2Games: G.filter((g) => !T1.has(g.lg)).length, heroes: tEl.length, spearmanWr: spearman(tEl.map((x) => x.tier1.wr), tEl.map((x) => x.tier2.wr)) };
// A8 first pick / last pick aggregate
const fpAll = [0, 0], lpAll = [0, 0];
for (const g of G) { const po = g.order.filter((o) => o.t === "p"); for (const o of po) { const win = (o.side === 0) === (g.rw === 1) ? 1 : 0; if (o.i <= 1) { fpAll[0]++; fpAll[1] += win; } if (o.i >= 8) { lpAll[0]++; lpAll[1] += win; } } }
ang.A8_pickSlot = { firstPhasePicks: { n: fpAll[0], wr: r3(fpAll[1] / fpAll[0]) }, lastTwoPicks: { n: lpAll[0], wr: r3(lpAll[1] / lpAll[0]) } };
// A9 comeback heroes (team behind >=3k at 15)
ang.A9_comeback = { baselineWrWhenBehind3k: (() => { let n = 0, w = 0; for (const g of G) if (g.ga15 && Math.abs(g.ga15) >= 3000) { n++; w += (g.ga15 < 0) === (g.rw === 1) ? 1 : 0; } return { n, wr: r3(w / n) }; })(), heroes: elig.filter((x) => x.behind15.n >= 15).sort((a, b) => b.behind15.wr - a.behind15.wr).slice(0, 6).map((x) => [x.hero, x.behind15.n, x.behind15.wr]) };
// A10 patch predictiveness: pre-7.42 WR vs post-7.42 WR
const pp = elig.filter((x) => PRE[x.id]?.n >= 10 && POST[x.id]?.n >= 10);
ang.A10_patchCarryover = { preGames: Gpre.length, postGames: Gpost.length, heroes: pp.length, spearmanWr: spearman(pp.map((x) => PRE[x.id].wr), pp.map((x) => POST[x.id].wr)), spearmanPickRate: spearman(pp.map((x) => PRE[x.id].pickRate), pp.map((x) => POST[x.id].pickRate)), postRisers: pp.map((x) => [x.hero, PRE[x.id].pickRate, POST[x.id].pickRate, POST[x.id].n, POST[x.id].wr]).sort((a, b) => (b[2] - b[1]) - (a[2] - a[1])).slice(0, 6) };
// A11 side dependence (largest radiant/dire gaps)
ang.A11_sideGap = elig.filter((x) => x.radiant.n >= 10 && x.dire.n >= 10).map((x) => [x.hero, x.radiant.n, x.radiant.wr, x.dire.n, x.dire.wr, r3(x.radiant.wr - x.dire.wr)]).sort((a, b) => Math.abs(b[5]) - Math.abs(a[5])).slice(0, 5);
// A12 duo synergy count vs noise
const duo = {};
for (const g of G) for (const s of [0, 1]) { const p = [...g.picks[s]].sort((a, b) => a - b), win = (s === 0) === (g.rw === 1) ? 1 : 0; for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) { const k = p[i] + "-" + p[j]; (duo[k] ??= [0, 0]); duo[k][0]++; duo[k][1] += win; } }
const duos = Object.entries(duo).filter(([, v]) => v[0] >= MIN);
ang.A12_duos = { duosWith15: duos.length, wilsonExcludes50: duos.filter(([, v]) => { const w = wilson(v[1], v[0]); return w[0] > 0.5 || w[1] < 0.5; }).map(([k, v]) => [k.split("-").map((h) => hn(h)).join(" + "), v[0], r3(v[1] / v[0])]) };
// A13 hero-level duration influence
ang.A13_durCorr = { spearmanAvgDurVsLongMinusShort: spearman(durEl.map((x) => x.avgDur), durEl.map((x) => x.diff)) };
// A14 game counts per pos assignment sanity (heroes whose modal pos differs between halves)
const modalPos = (x) => (x ? +Object.entries(x.pos).sort((a, b) => b[1].n - a[1].n)[0]?.[0] : null);
const mp = elig.filter((x) => H1[x.id] && H2[x.id]);
ang.A14_heroPosConsistency = { heroes: mp.length, sameModalPosBothHalves: mp.filter((x) => modalPos(H1[x.id]) === modalPos(H2[x.id])).length, heroesShareModalPos: r3(mean(elig.map((x) => Math.max(...Object.values(x.pos).map((v) => v.n)) / x.n))) };

const out = {
  generatedBy: "scripts/dota2/rc-d1-hero-meta.mjs",
  window: { start: "2026-09-14", end: new Date(G[G.length - 1].t * 1000).toISOString(), games: N, gamesBeforeExclusion: winAll.length, halfSplit: new Date(midT * 1000).toISOString(), half1Games: Ga.length, half2Games: Gb.length, patch742: new Date(P742 * 1000).toISOString(), pre742Games: Gpre.length, post742Games: Gpost.length },
  leaguesUsed, excluded, tier1Label: [...T1].map((x) => L[x]?.name),
  heroesEligible: elig.length, minGames: MIN, shrinkK: K,
  top20, phase1, durBase, durShift, ga15, posRel, posBest, underPicked: under, overPickedLosing: overLose, medianPickRateEligible: medPick, angles: ang,
  allHeroes: ALL.sort((a, b) => b.n - a.n),
};
fs.writeFileSync(path.join(ROOT, "data/dota2/rc-d1-hero-meta.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ window: out.window, leaguesUsed, excluded, heroesEligible: elig.length }, null, 1));
console.log("TOP20"); for (const x of top20) console.log(x.rank, x.hero, x.n, x.wr, x.wilson.join("-"), x.shrunk, "resid", x.eloResid, "pr", x.pickRate, "br", x.banRate, "cr", x.contestRate, "ga15", x.ga15, "tts", x.topTeamShare, x.stability.verdict, JSON.stringify(x.stability.h1), JSON.stringify(x.stability.h2), "pre", JSON.stringify(x.patch.pre742), "post", JSON.stringify(x.patch.post742));
console.log("PHASE1", JSON.stringify(phase1.slice(0, 10).map((x) => [x.hero, x.phase1Contest, x.contestRate, x.wr, x.h1, x.h2])));
console.log("DUR", JSON.stringify(durBase), JSON.stringify(durShift.longerGames.slice(0, 5).map((x) => [x.hero, x.short, x.long])), JSON.stringify(durShift.shorterGames.slice(0, 5).map((x) => [x.hero, x.short, x.long])));
console.log("GA15", JSON.stringify(ga15.top.slice(0, 6).map((x) => [x.hero, x.ga15, x.n, x.wr, x.h1, x.h2])), JSON.stringify(ga15.bottom.slice(0, 5).map((x) => [x.hero, x.ga15, x.n, x.wr, x.h1, x.h2])), "corr", ga15.corrGa15WithWr, "halfcorr", ga15.halfRankCorr, "n", ga15.gamesWithGa15);
console.log("POSREL", JSON.stringify(posRel));
for (const p in posBest) console.log("POS" + p, JSON.stringify(posBest[p].slice(0, 3).map((r) => [r.hero, r.n, r.wr, r.shrunk, r.stable])));
console.log("UNDER", JSON.stringify(under.map((x) => [x.hero, x.n, x.pickRate, x.wr, x.shrunk, x.eloResid, x.stability.verdict])), "median", medPick);
console.log("OVERLOSE", JSON.stringify(overLose.map((x) => [x.hero, x.n, x.pickRate, x.wr, x.shrunk, x.eloResid, x.stability.verdict])));
console.log("ANGLES", JSON.stringify(ang, null, 0));
