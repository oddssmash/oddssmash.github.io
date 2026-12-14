// rc-d2: WHY TEAMS WIN — reverse check on tier-1/tier-2 pro games.
// Usage: node scripts/dota2/rc-d2-why-teams-win.mjs
// Reads data/dota2/*.json only. Writes data/dota2/rc-d2-why-teams-win.json.
// NOTE: matches.json stores gold advantage only at minutes 15/30/45 (ga[0..2], see fetch.mjs
// radiant_gold_adv[16/31/46]). Gold at 10 and 20 minutes is NOT in the data; 15 and 30 are used.
// ob codes (fetch.mjs): F=first blood, T=tormentor, R=Roshan, W=tower, X=barracks; digit = side that
// got it (0 Radiant, 1 Dire). dr: p0/b0 = Radiant side, p1/b1 = Dire side (verified: p0 heroes == pl slots <128).
import fs from "node:fs";
const D = "E:/C-drive-relocated/Codex-projects-2026-11-05/nba-analyzer/data/dota2/";
const J = (f) => JSON.parse(fs.readFileSync(D + f, "utf8"));
const ALL = J("matches.json").matches, TEAMS = J("teams.json"), LEAGUES = J("leagues.json");
const PLAYERS = J("players.json").players, HEROES = J("heroes.json").heroes, TRAITS = J("herotraits.json").heroes;
const WS = Date.UTC(2026, 8, 14) / 1000, WE = Date.UTC(2026, 10, 30) / 1000, MID = Math.floor((WS + WE) / 2);
const OUTS = Date.UTC(2026, 2, 14) / 1000; // outside-window comparison: 6 months before window
const excluded = (lg) => { const n = LEAGUES[lg]?.name || ""; return /streamer|party to play/i.test(n) || /[\u3400-\u9fff]/.test(n); };
const hn = (h) => HEROES[h]?.name || "hero" + h, tn = (t) => TEAMS[t]?.name || "team" + t, pn = (a) => PLAYERS[a]?.name || "acc" + a;
const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10), pct = (w, n) => (n ? r1((100 * w) / n) : null);
const parsePl = (s) => (s ? s.split(",").map((q) => { const a = q.split(":").map(Number); return { acc: a[0], hero: a[1], side: a[2] < 128 ? 0 : 1, k: a[3], d: a[4], a: a[5], gpm: a[6], xpm: a[7] }; }) : []);
const parseOb = (s) => (s ? s.split(",").map((q) => ({ c: q[0], s: +q[1], t: +q.split(":")[1] })).sort((a, b) => a.t - b.t) : []);
const parseDr = (s) => (s ? s.split(",").map((q) => ({ k: q[0], s: +q[1], h: +q.split(":")[1] })) : []);
const durOf = (h) => TRAITS[h]?.dur, meanArr = (a) => { const v = a.filter((x) => x != null); return v.length ? v.reduce((p, c) => p + c, 0) / v.length : null; };

const pool = ALL.filter((m) => !excluded(m.lg) && m.r && m.d);
const win = pool.filter((m) => m.t >= WS && m.t < WE);
const outside = pool.filter((m) => m.t >= OUTS && m.t < WS);
const excludedCount = ALL.filter((m) => m.t >= WS && m.t < WE && excluded(m.lg)).length;

// per-team-game rows
function rows(ms) {
  const out = [];
  for (const m of ms) {
    const pl = parsePl(m.pl), ob = parseOb(m.ob), dr = parseDr(m.dr);
    const first = (c) => ob.find((o) => o.c === c);
    const fb = first("F"), ft = first("W"), fr = first("R"), ftm = first("T"), fx = first("X");
    const fpSide = dr.find((x) => x.k === "p")?.s;
    for (const s of [0, 1]) {
      const team = s ? m.d : m.r, opp = s ? m.r : m.d, won = (m.rw === 1) === (s === 0);
      const sg = s ? -1 : 1, g = (i) => (m.ga?.[i] == null ? null : sg * m.ga[i]);
      const mine = pl.filter((p) => p.side === s), theirs = pl.filter((p) => p.side !== s);
      const picks = dr.filter((x) => x.k === "p" && x.s === s).map((x) => x.h);
      const opicks = dr.filter((x) => x.k === "p" && x.s !== s).map((x) => x.h);
      const bans = dr.filter((x) => x.k === "b").map((x) => x.h);
      const myLate = meanArr((picks.length ? picks : mine.map((p) => p.hero)).map(durOf)), opLate = meanArr((opicks.length ? opicks : theirs.map((p) => p.hero)).map(durOf));
      const kills = mine.reduce((a, p) => a + p.k, 0), okills = theirs.reduce((a, p) => a + p.k, 0);
      const carry = mine.slice().sort((a, b) => b.gpm - a.gpm)[0];
      out.push({
        id: m.id, t: m.t, sid: m.sid, st: m.st, lg: m.lg, team, opp, side: s, won, dur: m.dur,
        g15: g(0), g30: g(1), g45: g(2),
        fb: fb ? fb.s === s : null, ft: ft ? ft.s === s : null, ftT: ft ? ft.t : null, fr: fr ? fr.s === s : null, frT: fr ? fr.t : null,
        ftm: ftm ? ftm.s === s : null, fx: fx ? fx.s === s : null,
        rosh: ob.filter((o) => o.c === "R" && o.s === s).length, orosh: ob.filter((o) => o.c === "R" && o.s !== s).length,
        towers: ob.filter((o) => o.c === "W" && o.s === s).length,
        firstPick: fpSide == null ? null : fpSide === s,
        picks: picks.length ? picks : mine.map((p) => p.hero), bans, players: mine.map((p) => ({ acc: p.acc, hero: p.hero, k: p.k, d: p.d, gpm: p.gpm })),
        myLate, opLate, kpm: (kills + okills) / (m.dur / 60), killShare: kills + okills ? kills / (kills + okills) : null,
        carryDeaths: carry ? carry.d : null, carryAcc: carry?.acc, topKillShare: kills ? Math.max(...mine.map((p) => p.k)) / kills : null,
        melee: mine.filter((p) => HEROES[p.hero]?.attack === "Melee").length,
      });
    }
  }
  return out;
}
const W = rows(win), O = rows(outside);
// series game number + series context
const bySeries = {};
for (const r of W.concat(O)) if (r.sid) (bySeries[r.sid + ":" + r.team] ||= []).push(r);
for (const arr of Object.values(bySeries)) { arr.sort((a, b) => a.t - b.t); arr.forEach((r, i) => { r.gno = i + 1; r.prevWon = i ? arr[i - 1].won : null; }); }

// team overall WR in window (opponent strength)
const teamGames = {};
for (const r of W) (teamGames[r.team] ||= []).push(r);
const teamWR = Object.fromEntries(Object.entries(teamGames).map(([t, a]) => [t, a.filter((r) => r.won).length / a.length]));
for (const r of W) r.oppStrong = (teamGames[r.opp]?.length || 0) >= 10 ? teamWR[r.opp] >= 0.5 : null;

// league hero pick rates for signature detection
const heroPicks = {}; for (const r of W) for (const h of r.picks) heroPicks[h] = (heroPicks[h] || 0) + 1;
const totalTeamGames = W.length;

// conditional win rate helper: rows filtered by predicate -> {n,w,wr}
const cw = (rs, f) => { const a = rs.filter(f); const w = a.filter((r) => r.won).length; return { n: a.length, wr: pct(w, a.length) }; };
const tri = (rsW, rsO, f) => {
  const h1 = rsW.filter((r) => r.t < MID), h2 = rsW.filter((r) => r.t >= MID);
  return { all: cw(rsW, f), h1: cw(h1, f), h2: cw(h2, f), out: cw(rsO, f) };
};
const avgOf = (rs, k) => r1(meanArr(rs.map((r) => r[k])));
const winLoss = (rs, k, sc = 1) => { const w = rs.filter((r) => r.won && r[k] != null), l = rs.filter((r) => !r.won && r[k] != null); return { win: r1(meanArr(w.map((r) => r[k] * sc))), nW: w.length, loss: r1(meanArr(l.map((r) => r[k] * sc))), nL: l.length }; };

// factor definitions (binary, from the team's view)
const FACTORS = {
  lead15: { pre: false, f: (r) => r.g15 != null && r.g15 > 0, valid: (r) => r.g15 != null && r.g15 !== 0 },
  lead30: { pre: false, f: (r) => r.g30 > 0, valid: (r) => r.g30 != null && r.g30 !== 0 },
  firstBlood: { pre: false, f: (r) => r.fb, valid: (r) => r.fb != null },
  firstTower: { pre: false, f: (r) => r.ft, valid: (r) => r.ft != null },
  firstRoshan: { pre: false, f: (r) => r.fr, valid: (r) => r.fr != null },
  firstTormentor: { pre: false, f: (r) => r.ftm, valid: (r) => r.ftm != null },
  firstBarracks: { pre: false, f: (r) => r.fx, valid: (r) => r.fx != null },
  radiant: { pre: true, f: (r) => r.side === 0, valid: () => true },
  firstPick: { pre: true, f: (r) => r.firstPick, valid: (r) => r.firstPick != null },
  laterDraft: { pre: true, f: (r) => r.myLate > r.opLate, valid: (r) => r.myLate != null && r.opLate != null && r.myLate !== r.opLate },
  moreMelee: { pre: true, f: (r) => r.melee >= 3, valid: () => true },
  seriesGame1: { pre: true, f: (r) => r.gno === 1, valid: (r) => r.gno != null },
  afterSeriesLoss: { pre: true, f: (r) => r.prevWon === false, valid: (r) => r.prevWon != null },
};

// league-wide: P(win | team had factor). Each game counted once (only the side that had it).
const league = {};
for (const [k, F] of Object.entries(FACTORS)) {
  const pick = (rs) => rs.filter((r) => F.valid(r) && F.f(r));
  const h1 = W.filter((r) => r.t < MID), h2 = W.filter((r) => r.t >= MID);
  const z = (rs) => { const a = pick(rs); const w = a.filter((r) => r.won).length; return { n: a.length, wr: pct(w, a.length) }; };
  league[k] = { pregame: F.pre, all: z(W), h1: z(h1), h2: z(h2), out: z(O) };
}
// continuous league-wide extras
const lw = (rs, f) => { const a = rs.filter(f); return { n: a.length, wr: pct(a.filter((r) => r.won).length, a.length) }; };
const leagueExtra = {
  lead15_ge5k: { all: lw(W, (r) => r.g15 >= 5000), out: lw(O, (r) => r.g15 >= 5000) },
  lead15_2to5k: { all: lw(W, (r) => r.g15 >= 2000 && r.g15 < 5000), out: lw(O, (r) => r.g15 >= 2000 && r.g15 < 5000) },
  lead15_0to2k: { all: lw(W, (r) => r.g15 > 0 && r.g15 < 2000), out: lw(O, (r) => r.g15 > 0 && r.g15 < 2000) },
  lead30_ge5k: { all: lw(W, (r) => r.g30 >= 5000), out: lw(O, (r) => r.g30 >= 5000) },
  comeback_behind5k_at15: { all: lw(W, (r) => r.g15 <= -5000), out: lw(O, (r) => r.g15 <= -5000) },
  comeback_behind5k_at30: { all: lw(W, (r) => r.g30 <= -5000), out: lw(O, (r) => r.g30 <= -5000) },
  roshDiff_pos: { all: lw(W, (r) => r.rosh > r.orosh), out: lw(O, (r) => r.rosh > r.orosh) },
  carryDeaths_le3: { all: lw(W, (r) => r.carryDeaths <= 3), out: lw(O, (r) => r.carryDeaths <= 3) },
  draftLateBy2min: { all: lw(W, (r) => r.myLate - r.opLate >= 120), out: lw(O, (r) => r.myLate - r.opLate >= 120) },
  strongerTeam_byWindowWR: { all: lw(W.filter((r) => (teamGames[r.team]?.length || 0) >= 15 && (teamGames[r.opp]?.length || 0) >= 15), (r) => teamWR[r.team] > teamWR[r.opp]) },
  bo1_radiant: { all: lw(W.filter((r) => r.st === 0), (r) => r.side === 0) },
  durBuckets_radiantWR: { lt30: lw(W.filter((r) => r.dur < 1800), (r) => r.side === 0), m30_45: lw(W.filter((r) => r.dur >= 1800 && r.dur < 2700), (r) => r.side === 0), ge45: lw(W.filter((r) => r.dur >= 2700), (r) => r.side === 0) },
};

// per-team profiles
const teamsSorted = Object.entries(teamGames).filter(([, a]) => a.length >= 15).sort((a, b) => b[1].length - a[1].length);
const profiles = [];
for (const [tid, rs] of teamsSorted) {
  const ro = O.filter((r) => r.team === +tid);
  const won = rs.filter((r) => r.won).length;
  const fac = {}; for (const [k, F] of Object.entries(FACTORS)) { fac[k] = { yes: tri(rs, ro, (r) => F.valid(r) && F.f(r)), no: tri(rs, ro, (r) => F.valid(r) && !F.f(r)) }; }
  // roster: most frequent 5 accounts
  const accN = {}; for (const r of rs) for (const p of r.players) accN[p.acc] = (accN[p.acc] || 0) + 1;
  const roster = Object.entries(accN).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a, n]) => ({ acc: +a, name: pn(a), n }));
  // player-hero results (n>=3)
  const ph = {}; for (const r of rs) for (const p of r.players) { const k = p.acc + ":" + p.hero; (ph[k] ||= { acc: p.acc, hero: p.hero, n: 0, w: 0 }); ph[k].n++; if (r.won) ph[k].w++; }
  const phl = Object.values(ph).filter((x) => x.n >= 3).map((x) => ({ player: pn(x.acc), hero: hn(x.hero), n: x.n, w: x.w, wr: pct(x.w, x.n) }));
  const bestPH = phl.slice().sort((a, b) => b.wr - a.wr || b.n - a.n).slice(0, 4), worstPH = phl.slice().sort((a, b) => a.wr - b.wr || b.n - a.n).slice(0, 4);
  // comfort heroes: top-5 picked; signature: lift vs league pick rate, n>=4
  const hp = {}; for (const r of rs) for (const h of r.picks) { (hp[h] ||= { n: 0, w: 0 }); hp[h].n++; if (r.won) hp[h].w++; }
  const comfort = Object.entries(hp).sort((a, b) => b[1].n - a[1].n).slice(0, 5).map(([h, x]) => ({ hero: hn(h), id: +h, n: x.n, wr: pct(x.w, x.n) }));
  const signature = Object.entries(hp).filter(([, x]) => x.n >= 4).map(([h, x]) => ({ hero: hn(h), n: x.n, wr: pct(x.w, x.n), teamRate: r1((100 * x.n) / rs.length), leagueRate: r1((100 * heroPicks[h]) / totalTeamGames), lift: r1(x.n / rs.length / (heroPicks[h] / totalTeamGames)) })).sort((a, b) => b.lift - a.lift).slice(0, 3);
  const cset = new Set(comfort.map((c) => c.id));
  const cb = (f) => tri(rs, ro, (r) => f(r.bans.filter((h) => cset.has(h)).length));
  const comfortBans = { zeroOrOne: cb((n) => n <= 1), twoPlus: cb((n) => n >= 2) };
  // draft style
  const lateIdx = r1(meanArr(rs.map((r) => r.myLate)) / 60), lateIdxLeague = r1(meanArr(W.map((r) => r.myLate)) / 60);
  // comeback / throw
  const comeback15 = tri(rs, ro, (r) => r.g15 != null && r.g15 <= -5000), comeback30 = tri(rs, ro, (r) => r.g30 != null && r.g30 <= -5000);
  const hold15 = tri(rs, ro, (r) => r.g15 >= 5000);
  // duration buckets
  const durB = { lt30: cw(rs, (r) => r.dur < 1800), m30_40: cw(rs, (r) => r.dur >= 1800 && r.dur < 2400), m40_50: cw(rs, (r) => r.dur >= 2400 && r.dur < 3000), ge50: cw(rs, (r) => r.dur >= 3000) };
  // opponent strength, series format
  const vsStrong = cw(rs, (r) => r.oppStrong === true), vsWeak = cw(rs, (r) => r.oppStrong === false);
  // who beats it
  const opp = {}; for (const r of rs) { (opp[r.opp] ||= { n: 0, w: 0 }); opp[r.opp].n++; if (r.won) opp[r.opp].w++; }
  const nemesis = Object.entries(opp).filter(([, x]) => x.n >= 3).map(([o, x]) => ({ opp: tn(o), n: x.n, w: x.w, l: x.n - x.w })).sort((a, b) => b.l - a.l || a.w - b.w).slice(0, 3);
  const L = rs.filter((r) => !r.won), Wn = rs.filter((r) => r.won);
  const howLost = {
    n: L.length,
    behindAt15Pct: pct(L.filter((r) => r.g15 < 0).length, L.filter((r) => r.g15 != null).length),
    aheadAt15ButLostPct: pct(L.filter((r) => r.g15 > 0).length, L.filter((r) => r.g15 != null).length),
    oppFirstRoshPct: pct(L.filter((r) => r.fr === false).length, L.filter((r) => r.fr != null).length),
    oppLaterDraftPct: pct(L.filter((r) => r.opLate > r.myLate).length, L.length),
    avgLossDurMin: r1(meanArr(L.map((r) => r.dur)) / 60), avgWinDurMin: r1(meanArr(Wn.map((r) => r.dur)) / 60),
  };
  profiles.push({
    team: tn(tid), id: +tid, n: rs.length, w: won, wr: pct(won, rs.length), nOutside: ro.length, wrOutside: pct(ro.filter((r) => r.won).length, ro.length),
    h1: cw(rs.filter((r) => r.t < MID), () => true), h2: cw(rs.filter((r) => r.t >= MID), () => true),
    roster, factors: fac,
    gold: { g15: winLoss(rs, "g15"), g30: winLoss(rs, "g30") },
    winLossMeans: { durMin: winLoss(rs, "dur", 1 / 60), kpm: winLoss(rs, "kpm"), carryDeaths: winLoss(rs, "carryDeaths"), topKillShare: winLoss(rs, "topKillShare"), rosh: winLoss(rs, "rosh"), towers: winLoss(rs, "towers"), firstTowerSec: winLoss(rs, "ftT"), firstRoshSec: winLoss(rs, "frT") },
    durBuckets: durB, comeback15, comeback30, hold15, playerHeroBest: bestPH, playerHeroWorst: worstPH, comfort, signature, comfortBans,
    draft: { lateIdxMin: lateIdx, leagueLateIdxMin: lateIdxLeague, lateWin: r1(meanArr(Wn.map((r) => r.myLate)) / 60), lateLoss: r1(meanArr(L.map((r) => r.myLate)) / 60) },
    vsStrong, vsWeak, nemesis, howLost,
  });
}

// stability score per factor across teams: how often the team-level split (yes WR - no WR) keeps sign in h1, h2, out
const stability = {};
for (const k of Object.keys(FACTORS)) {
  let agree = 0, tested = 0, bigN = 0;
  for (const p of profiles) {
    const y = p.factors[k].yes, n = p.factors[k].no; const d = (x, z) => (x.n >= 5 && z.n >= 5 ? x.wr - z.wr : null);
    const a = d(y.h1, n.h1), b = d(y.h2, n.h2), c = d(y.out, n.out);
    if (a != null && b != null) { tested++; if (Math.sign(a) === Math.sign(b) && (c == null || Math.sign(c) === Math.sign(a))) agree++; if (c != null) bigN++; }
  }
  stability[k] = { teamsTested: tested, signStableAllPeriods: agree, withOutsideData: bigN };
}

const out = {
  generated: new Date().toISOString(), script: "scripts/dota2/rc-d2-why-teams-win.mjs",
  window: { start: "2026-09-14", end: "2026-11-30 (exclusive)", mid: new Date(MID * 1000).toISOString().slice(0, 10), games: win.length, teamGames: W.length, excludedAmateurGames: excludedCount, outsideGames: outside.length, outsideRange: "2026-03-14..2026-09-13" },
  notes: ["gold advantage is stored only at 15/30/45 min; 10/20 min NOT TESTED", "small sample: n<10 flagged by reader; per-team split cells need n>=5"],
  league, leagueExtra, stability, profiles,
};
fs.writeFileSync(D + "rc-d2-why-teams-win.json", JSON.stringify(out, null, 1));
console.log("games", win.length, "teamGames", W.length, "excluded", excludedCount, "outside", outside.length, "teams", profiles.length);
