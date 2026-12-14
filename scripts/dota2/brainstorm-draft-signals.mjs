// Brainstorm: draft-analysis signals for the Dota 2 Draft lab, tested walk-forward.
// Read-only over data/dota2/*. Writes data/dota2/brainstorm-draft-results.json only.
//  Part A (prediction): every signal is built game by game from EARLIER games only. A pre-draft base (team + player
//    ratings, side) is fitted on the older 60% of games; each signal is added on top and judged on the newer 40%.
//  Part B (descriptive): split-half stability of each fact (first half vs second half), with minimum-sample rules.
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1")), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f) => JSON.parse(fs.readFileSync(path.join(D, f), "utf8"));
const M = rj("matches.json").matches.slice().sort((a, b) => a.t - b.t);
const HEROES = rj("heroes.json").heroes, TRAITS = rj("herotraits.json").heroes, ITEMT = rj("itemtimings.json").heroes;
const TEAMS = rj("teams.json"), PLAYERS = rj("players.json").players, PATCHES = rj("patches.json").patches;
const lg = (x) => 1 / (1 + Math.exp(-x)), logit = (p) => Math.log(p / (1 - p)), DAY = 86400;
const shr = (w, n, k = 10) => (w + k / 2) / (n + k);
const r3 = (x) => Math.round(x * 1000) / 1000, r4 = (x) => Math.round(x * 10000) / 10000;
const hn = (h) => HEROES[h]?.name || `hero ${h}`, tn = (t) => TEAMS[t]?.name || `team ${t}`, pn = (a) => PLAYERS[a]?.name || `player ${a}`;
const PT = PATCHES.map((p) => ({ name: p.patch, t: Date.parse(p.date) / 1000, major: p.patch.replace(/[a-z]$/, "") }));
const patchOf = (t) => { let p = { name: "pre", major: "pre", t: 0 }; for (const x of PT) if (x.t <= t) p = x; return p; };

// ---------------------------------------------------------------- parse
const G = [];
for (const m of M) {
  if (!m.dr || !m.pl) continue;
  const g = { ...m, pick: [[], []], ban: [[], []], order: [], lines: [[], []] };
  for (const x of m.dr.split(",")) { const p = x[0] === "p", s = +x[1], h = +x.slice(3); (p ? g.pick : g.ban)[s].push(h); g.order.push([p, s, h]); }
  for (const x of m.pl.split(",")) { const [acc, hero, slot, k, d, a, gpm, lh] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero, k, d, a, gpm, lh }); }
  if (g.pick[0].length !== 5 || g.pick[1].length !== 5 || g.lines[0].length !== 5 || g.lines[1].length !== 5) continue;
  // heroes in lines must match picks
  const ok = [0, 1].every((s) => g.lines[s].every((l) => g.pick[s].includes(l.hero))); if (!ok) continue;
  g.team = [g.r, g.d]; g.patch = patchOf(g.t);
  const picks = g.order.filter((o) => o[0]); g.firstPick = picks[0][1]; g.lastPick = picks[picks.length - 1][1]; g.lastHero = picks[picks.length - 1][2];
  const fi = g.order.findIndex((o) => o[0]); g.phase1Ban = [[], []]; g.order.slice(0, fi).forEach((o) => g.phase1Ban[o[1]].push(o[2]));
  // actual positions this game (post-game, for learning only): rank by gpm
  g.pos = [0, 1].map((s) => { const L = g.lines[s].slice().sort((a, b) => b.gpm - a.gpm); const o = {}; L.forEach((l, i) => (o[l.acc] = i + 1)); return o; });
  g.ga15 = m.ga?.[0] ?? null;
  G.push(g);
}
console.log("games with full draft + lines:", G.length);

// ---------------------------------------------------------------- decayed counters
function DM(tau) { const M = new Map(); let clock = 0;
  const get = (k) => { let x = M.get(k); if (!x) M.set(k, (x = { n: 0, w: 0, s: 0, t: clock })); const f = tau ? Math.exp(-(clock - x.t) / tau) : 1; x.n *= f; x.w *= f; x.s *= f; x.t = clock; return x; };
  const peek = (k) => { const x = M.get(k); if (!x) return { n: 0, w: 0, s: 0 }; const f = tau ? Math.exp(-(clock - x.t) / tau) : 1; return { n: x.n * f, w: x.w * f, s: x.s * f }; };
  return { get, peek, set: (t) => (clock = t), M }; }
const TAU = 120 * DAY;
const H = DM(TAU), PR = DM(TAU), VS = DM(TAU), SH = DM(TAU), LO = DM(TAU), HP = DM(TAU); // hero, pair, vs, short, long, hero@pos
const LANE = DM(TAU); // lane matchup heroA@posA vs heroB@posB : w + ga15 sum
const PHC = DM(0), PAc = DM(0); // player-hero (no decay), player overall
const TH = DM(180 * DAY), TS = DM(365 * DAY), TB = DM(90 * DAY), CONT = DM(30 * DAY), PATCHH = DM(0);
let contestGames = 0, cgT = 0; const contestDecay = (t) => { contestGames *= Math.exp(-(t - cgT) / (30 * DAY)); cgT = t; };
const posHist = new Map(); // acc -> last 20 ranks
const teamGames = new Map(); // team -> last 25 picks list (array of hero arrays)
const elo = { T: new Map(), P: new Map() }; const teamN = new Map();

// trait z
const TK = ["stuns", "tf", "td", "heal", "hd"]; const TST = {};
for (const k of TK) { const v = Object.values(TRAITS).map((t) => t[k]).filter((x) => x != null); const m = v.reduce((a, b) => a + b, 0) / v.length; const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1; TST[k] = [m, sd]; }
const tz = (h, k) => { const x = TRAITS[h]?.[k]; return x == null ? 0 : Math.max(-3, Math.min(3, (x - TST[k][0]) / TST[k][1])); };
const bkb = (h) => { const b = ITEMT[h]?.black_king_bar; return b && b.n >= 20 ? b.min : null; };
const BKBM = (() => { const v = Object.keys(ITEMT).map(bkb).filter((x) => x != null); return v.reduce((a, b) => a + b, 0) / v.length; })();

const usualPos = (acc) => { const h = posHist.get(acc); if (!h || h.length < 3) return 3; return h.reduce((a, b) => a + b, 0) / h.length; };
const predPos = (L) => { const s = L.map((l) => ({ l, u: usualPos(l.acc) })).sort((a, b) => a.u - b.u); const o = {}; s.forEach((x, i) => (o[x.l.acc] = i + 1)); return o; };
const heroAt = (L, pos, p) => L.find((l) => pos[l.acc] === p)?.hero;
const pk = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
const hl = (h) => { const s = H.peek(h); return logit(shr(s.w, s.n, 20)); };
const LANES = [[1, 3], [5, 4], [2, 2], [3, 1], [4, 5]]; // my pos vs their pos (safe lane vs offlane, mid)

// ---------------------------------------------------------------- feature builder (pre-game, prior info only)
function features(g) {
  const f = {}; const R = g.pick[0], Dd = g.pick[1], side = [R, Dd];
  // reference draft (hero + 0.5 combos/counters)
  let h = 0, cmb = 0, cnt = 0;
  for (const x of R) h += hl(x); for (const x of Dd) h -= hl(x);
  for (const [S, sg] of [[R, 1], [Dd, -1]]) for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) { const s = PR.peek(pk(S[i], S[j])); cmb += sg * logit(shr(s.w, s.n, 30)); }
  for (const x of R) for (const y of Dd) { const s = VS.peek(`${x}>${y}`); cnt += logit(shr(s.w, s.n, 30)); }
  f.heroWR = h; f.combo = cmb; f.counter = cnt; f.refDraft = h + 0.5 * (cmb + cnt);
  // positions (predicted from players' usual farm rank)
  const pp = [predPos(g.lines[0]), predPos(g.lines[1])];
  // hero at position
  let hp = 0; for (const s of [0, 1]) for (const l of g.lines[s]) { const x = HP.peek(`${l.hero}@${pp[s][l.acc]}`), b = H.peek(l.hero); hp += (s ? -1 : 1) * (logit(shr(x.w, x.n, 20)) - 0 * logit(shr(b.w, b.n, 20))); }
  f.posHero = hp;
  // lane matchups (win and ga15)
  let lw = 0, lgold = 0;
  for (const s of [0, 1]) for (const [a, b] of LANES) { const ha = heroAt(g.lines[s], pp[s], a), hb = heroAt(g.lines[1 - s], pp[1 - s], b); if (!ha || !hb) continue; const x = LANE.peek(`${ha}@${a}>${hb}@${b}`); const sg = s ? -1 : 1; lw += sg * logit(shr(x.w, x.n, 16)); lgold += sg * (x.n ? x.s / (x.n + 5) : 0) / 1000; }
  f.laneWin = lw / 2; f.laneGold = lgold / 2;
  // pick order
  f.lastPick = g.lastPick === 0 ? 1 : -1; f.firstPick = g.firstPick === 0 ? 1 : -1;
  { const lh = g.lastHero, enemy = side[1 - g.lastPick]; let c = 0; for (const y of enemy) { const s = VS.peek(`${lh}>${y}`); c += logit(shr(s.w, s.n, 30)); } f.lastPickCounter = (g.lastPick === 0 ? 1 : -1) * c; }
  // signature denial: team's top-3 picked heroes (last 25 games) banned or taken by the opponent
  const sig = (team) => { const gs = teamGames.get(team) || []; const c = {}; for (const p of gs) for (const x of p) c[x] = (c[x] || 0) + 1; return gs.length >= 8 ? Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([x]) => +x) : null; };
  const den = (s) => { const S = sig(g.team[s]); if (!S) return 0; const opp = new Set([...g.ban[1 - s], ...g.pick[1 - s]]); return S.filter((x) => opp.has(x)).length; };
  f.sigDenied = -(den(0) - den(1)); g._den = [den(0), den(1)]; g._sig = [sig(g.team[0]), sig(g.team[1])];
  // team comfort (team-hero games, 180d decay) and team-hero wr
  let tc = 0, tw = 0; for (const s of [0, 1]) for (const x of side[s]) { const q = TH.peek(`${g.team[s]}|${x}`); tc += (s ? -1 : 1) * Math.log1p(q.n); tw += (s ? -1 : 1) * logit(shr(q.w, q.n, 10)); }
  f.teamComfort = tc; f.teamHeroWR = tw;
  // player-hero experience: games (log), win-rate edge vs player's own average, unfamiliar picks
  let pe = 0, pw = 0, unf = 0;
  for (const s of [0, 1]) for (const l of g.lines[s]) { const q = PHC.peek(`${l.acc}:${l.hero}`), a = PAc.peek(l.acc); const sg = s ? -1 : 1; pe += sg * Math.log1p(q.n); pw += sg * (logit(shr(q.w + 5 * shr(a.w, a.n, 10), q.n + 5, 0.0001)) - logit(shr(a.w, a.n, 10))); if (a.n >= 30 && q.n === 0) unf += sg; }
  f.playerHeroGames = pe; f.playerHeroWR = pw; f.unfamiliar = -unf;
  // tempo: short-game minus long-game hero win rate, and its interaction with team's early-gold tendency
  const tempo = (x) => { const a = SH.peek(x), b = LO.peek(x); return 4 * (shr(a.w, a.n, 16) - shr(b.w, b.n, 16)); };
  f.tempo = R.reduce((t, x) => t + tempo(x), 0) - Dd.reduce((t, x) => t + tempo(x), 0);
  // patch-specific hero rate (this major patch only), shrunk to the decayed rate
  let ph = 0; for (const [S, sg] of [[R, 1], [Dd, -1]]) for (const x of S) { const q = PATCHH.peek(`${g.patch.major}|${x}`), b = H.peek(x); ph += sg * logit(shr(q.w + 20 * shr(b.w, b.n, 20), q.n + 20, 0.0001)); }
  f.patchHero = ph;
  // composition from herotraits
  for (const k of TK) f["trait_" + k] = R.reduce((t, x) => t + tz(x, k), 0) - Dd.reduce((t, x) => t + tz(x, k), 0);
  // BKB timing (static aggregate; fewer minutes = earlier)
  f.bkbEarly = [R, Dd].map((S) => S.map(bkb).filter((x) => x != null).reduce((t, x) => t + (BKBM - x), 0)).reduce((a, b) => a - b) / 5;
  // team side record vs team overall
  const sdev = (team, s) => { const a = TS.peek(`${team}|${s}`), o = TS.peek(`${team}|all`); return logit(shr(a.w, a.n, 20)) - logit(shr(o.w, o.n, 20)); };
  f.teamSide = sdev(g.team[0], 0) - sdev(g.team[1], 1);
  // what beat this team recently: opponents' heroes vs this team (90d), relative to the hero's general rate
  const adv = (team, x) => { const q = TB.peek(`${team}|${x}`); return logit(shr(q.w, q.n, 8)) - hl(x) * 0; };
  f.beatTeam = R.reduce((t, x) => t + adv(g.team[1], x), 0) - Dd.reduce((t, x) => t + adv(g.team[0], x), 0);
  // meta contest (pick+ban share, 30d)
  const ct = (x) => (contestGames > 0 ? CONT.peek(x).n / contestGames : 0);
  f.metaContest = R.reduce((t, x) => t + ct(x), 0) - Dd.reduce((t, x) => t + ct(x), 0);
  // pool depth: distinct heroes in last 25 team games
  const depth = (team) => new Set((teamGames.get(team) || []).flat()).size;
  f.poolDepth = (depth(g.team[0]) - depth(g.team[1])) / 10;
  return f;
}

function learn(g) {
  for (const X of [H, PR, VS, SH, LO, HP, LANE, PHC, PAc, TH, TS, TB, CONT, PATCHH]) X.set(g.t);
  contestDecay(g.t);
  const rw = g.rw, side = g.pick;
  for (const [S, won] of [[side[0], rw], [side[1], 1 - rw]]) { for (const x of S) { const s = H.get(x); s.n++; s.w += won; } for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) { const s = PR.get(pk(S[i], S[j])); s.n++; s.w += won; } }
  for (const x of side[0]) for (const y of side[1]) { const a = VS.get(`${x}>${y}`); a.n++; a.w += rw; const b = VS.get(`${y}>${x}`); b.n++; b.w += 1 - rw; }
  if (g.dur < 30 * 60 || g.dur >= 40 * 60) { const X = g.dur < 1800 ? SH : LO; for (const [S, won] of [[side[0], rw], [side[1], 1 - rw]]) for (const x of S) { const s = X.get(x); s.n++; s.w += won; } }
  for (const s of [0, 1]) { const won = s ? 1 - rw : rw;
    for (const l of g.lines[s]) { const p = g.pos[s][l.acc]; const q = HP.get(`${l.hero}@${p}`); q.n++; q.w += won; const ph = PHC.get(`${l.acc}:${l.hero}`); ph.n++; ph.w += won; const pa = PAc.get(l.acc); pa.n++; pa.w += won; const h = posHist.get(l.acc) || []; h.push(p); if (h.length > 20) h.shift(); posHist.set(l.acc, h); }
    for (const [a, b] of LANES) { const ha = heroAt(g.lines[s], g.pos[s], a), hb = heroAt(g.lines[1 - s], g.pos[1 - s], b); const q = LANE.get(`${ha}@${a}>${hb}@${b}`); q.n++; q.w += won; if (g.ga15 != null) q.s += (s ? -1 : 1) * g.ga15; }
    for (const x of side[s]) { const q = TH.get(`${g.team[s]}|${x}`); q.n++; q.w += won; }
    for (const k of [`${g.team[s]}|${s}`, `${g.team[s]}|all`]) { const q = TS.get(k); q.n++; q.w += won; }
    for (const x of side[1 - s]) { const q = TB.get(`${g.team[s]}|${x}`); q.n++; q.w += 1 - won; }
    const tg = teamGames.get(g.team[s]) || []; tg.push(side[s]); if (tg.length > 25) tg.shift(); teamGames.set(g.team[s], tg);
    for (const x of side[s]) { const q = PATCHH.get(`${g.patch.major}|${x}`); q.n++; q.w += won; }
  }
  contestGames++; for (const x of [...side[0], ...side[1], ...g.ban[0], ...g.ban[1]]) CONT.get(x).n++;
}

// ---------------------------------------------------------------- pre-draft base: team + player ratings, side
function baseOf(g) { const t = g.team.map((x) => elo.T.get(x) || 0), p = [0, 1].map((s) => g.lines[s].reduce((a, l) => a + (elo.P.get(l.acc) || 0), 0) / 5); return [t[0] - t[1], p[0] - p[1]]; }
function eloLearn(g) { const [dt, dp] = baseOf(g), pr = lg(0.8 * dt + 0.8 * dp + 0.1), e = g.rw - pr;
  for (const s of [0, 1]) { const sg = s ? -1 : 1; elo.T.set(g.team[s], (elo.T.get(g.team[s]) || 0) + 0.12 * sg * e); teamN.set(g.team[s], (teamN.get(g.team[s]) || 0) + 1); for (const l of g.lines[s]) elo.P.set(l.acc, (elo.P.get(l.acc) || 0) + 0.06 * sg * e); } }

// ---------------------------------------------------------------- replay
const rows = [];
const WARM_T = Date.parse("2025-01-01") / 1000;
for (const g of G) {
  if (g.t >= WARM_T && (teamN.get(g.r) || 0) >= 10 && (teamN.get(g.d) || 0) >= 10) { const f = features(g); rows.push({ g, b: baseOf(g), f, y: g.rw }); }
  eloLearn(g); learn(g);
}
console.log("eval rows:", rows.length);

// ---------------------------------------------------------------- logistic fit (IRLS with ridge)
function solve(A, b) { const n = b.length, M = A.map((r, i) => [...r, b[i]]); for (let i = 0; i < n; i++) { let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r; [M[i], M[p]] = [M[p], M[i]]; for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c]; } } return M.map((r, i) => r[n] / r[i]); }
function fit(X, y, ridge = 1) { const k = X[0].length; let w = new Array(k).fill(0);
  for (let it = 0; it < 25; it++) { const A = Array.from({ length: k }, () => new Array(k).fill(0)), g = new Array(k).fill(0);
    for (let i = 0; i < X.length; i++) { const p = lg(X[i].reduce((t, x, j) => t + x * w[j], 0)), s = p * (1 - p); for (let a = 0; a < k; a++) { g[a] += (y[i] - p) * X[i][a]; for (let b = 0; b < k; b++) A[a][b] += s * X[i][a] * X[i][b]; } }
    for (let a = 1; a < k; a++) { A[a][a] += ridge; g[a] -= ridge * w[a]; } const d = solve(A, g); w = w.map((x, j) => x + d[j]); if (d.every((x) => Math.abs(x) < 1e-7)) break; }
  return w; }
const score = (X, y, w) => { let b = 0, ll = 0, acc = 0; for (let i = 0; i < X.length; i++) { const p = Math.min(1 - 1e-6, Math.max(1e-6, lg(X[i].reduce((t, x, j) => t + x * w[j], 0)))); b += (p - y[i]) ** 2; ll -= y[i] ? Math.log(p) : Math.log(1 - p); if ((p >= 0.5) === (y[i] === 1)) acc++; } return { brier: b / X.length, ll: ll / X.length, acc: acc / X.length }; };

const cut = Math.floor(rows.length * 0.6), TR = rows.slice(0, cut), TE = rows.slice(cut);
const Y = (R) => R.map((r) => r.y);
const sdOf = (k) => { const v = TR.map((r) => r.f[k]); const m = v.reduce((a, b) => a + b, 0) / v.length; return [m, Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1]; };
const SIGS = Object.keys(rows[0].f).filter((k) => !k.startsWith("trait_")).concat(["traits"]);
const featOf = (r, k, S) => (k === "traits" ? TK.map((t) => (r.f["trait_" + t] - S[t][0]) / S[t][1]) : [(r.f[k] - S[k][0]) / S[k][1]]);
const STATS = {}; for (const k of Object.keys(rows[0].f)) STATS[k] = sdOf(k); for (const t of TK) STATS[t] = STATS["trait_" + t];
const design = (R, keys) => R.map((r) => [1, r.b[0], r.b[1], ...keys.flatMap((k) => featOf(r, k, STATS))]);
const run = (keys) => { const w = fit(design(TR, keys), Y(TR)); return { w, te: score(design(TE, keys), Y(TE), w), tr: score(design(TR, keys), Y(TR), w) }; };
const base = run([]), ref = run(["refDraft"]), refExp = run(["refDraft", "playerHeroGames"]);
// recent subset of test (last 282 games, as in the formula search)
const TEr = TE.slice(-282);
const scoreRecent = (keys, w) => score(design(TEr, keys), Y(TEr), w);
const pred = {};
for (const k of SIGS) {
  if (k === "refDraft") continue;
  const a = run([k]), b = run(["refDraft", "playerHeroGames", ...(k === "playerHeroGames" ? [] : [k])]);
  // standalone univariate: does the sign hold in both train and test? (agreement of signal sign with winner, games where |signal| in top half)
  const uni = (R) => { const v = R.map((r) => featOf(r, k, STATS).reduce((t, x, j) => t + x * (k === "traits" ? a.w[3 + j] : Math.sign(a.w[3] || 1)), 0)); const thr = v.map(Math.abs).sort((x, y) => x - y)[Math.floor(v.length / 2)]; let n = 0, h = 0; R.forEach((r, i) => { if (Math.abs(v[i]) >= thr && v[i] !== 0) { n++; if ((v[i] > 0) === (r.y === 1)) h++; } }); return { n, hit: r3(h / Math.max(1, n)) }; };
  pred[k] = { coef: a.w.slice(3).map(r3), vsBase: { dBrier: r4(a.te.brier - base.te.brier), dLL: r4(a.te.ll - base.te.ll), dAcc: r3(a.te.acc - base.te.acc) },
    onTopOfDraftAndExp: { dBrier: r4(b.te.brier - refExp.te.brier), dAcc: r3(b.te.acc - refExp.te.acc), recentAcc: r3(scoreRecent(["refDraft", "playerHeroGames", ...(k === "playerHeroGames" ? [] : [k])], b.w).acc) },
    halfSplitHit: { train: uni(TR), test: uni(TE) } };
}
const summary = { rows: rows.length, train: TR.length, test: TE.length, testFrom: new Date(TE[0].g.t * 1000).toISOString().slice(0, 10),
  base: { brier: r4(base.te.brier), acc: r3(base.te.acc), recentAcc: r3(scoreRecent([], base.w).acc) },
  refDraft: { brier: r4(ref.te.brier), acc: r3(ref.te.acc), recentAcc: r3(scoreRecent(["refDraft"], ref.w).acc) },
  refDraftExp: { brier: r4(refExp.te.brier), acc: r3(refExp.te.acc), recentAcc: r3(scoreRecent(["refDraft", "playerHeroGames"], refExp.w).acc) },
  draftOnlyAcc: r3(TE.filter((r) => (r.f.refDraft > 0) === (r.y === 1)).length / TE.length) };
// greedy forward selection on train (inner split 70/30 of the train part), judged once on test
{ const inner = Math.floor(TR.length * 0.7), A = TR.slice(0, inner), B = TR.slice(inner); let cur = ["refDraft"], best = score(design(B, cur), Y(B), fit(design(A, cur), Y(A))).brier; const pool = SIGS.filter((k) => k !== "refDraft");
  for (;;) { let pick = null; for (const k of pool.filter((k) => !cur.includes(k))) { const s = score(design(B, [...cur, k]), Y(B), fit(design(A, [...cur, k]), Y(A))).brier; if (s < best - 0.0002) { best = s; pick = k; } } if (!pick) break; cur.push(pick); }
  const fin = run(cur); summary.greedy = { picked: cur, testBrier: r4(fin.te.brier), testAcc: r3(fin.te.acc), recentAcc: r3(scoreRecent(cur, fin.w).acc), dBrierVsRefDraft: r4(fin.te.brier - ref.te.brier) }; }

// ---------------------------------------------------------------- Part B: descriptive split-half stability
const corr = (a, b) => { const n = a.length; if (n < 5) return null; const ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n; let s = 0, sa = 0, sb = 0; for (let i = 0; i < n; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return r3(s / Math.sqrt(sa * sb)); };
function halves(from) { const S = G.filter((g) => g.t >= from); const mid = Math.floor(S.length / 2); return [S.slice(0, mid), S.slice(mid)]; }
// generic: agg(games) -> Map key -> {n, v}; compare halves for keys with n>=min in both
function stab(name, agg, mins, from) { const [A, B] = halves(from); const a = agg(A), b = agg(B), out = {};
  for (const mn of mins) { const xs = [], ys = []; let same = 0; for (const [k, x] of a) { const y = b.get(k); if (!y || x.n < mn || y.n < mn) continue; xs.push(x.v); ys.push(y.v); if (Math.sign(x.v) === Math.sign(y.v)) same++; } out[`n>=${mn}`] = { keys: xs.length, r: corr(xs, ys), signAgree: xs.length ? r3(same / xs.length) : null }; }
  return out; }
const wrMap = (games, keyFn, rel) => { const m = new Map(); for (const g of games) for (const s of [0, 1]) { const won = s ? 1 - g.rw : g.rw; for (const k of keyFn(g, s)) { const x = m.get(k) || { n: 0, w: 0 }; x.n++; x.w += won; m.set(k, x); } } const o = new Map(); for (const [k, x] of m) o.set(k, { n: x.n, v: x.w / x.n - (rel ? rel(k, m) : 0.5) }); return o; };
const DESC = {}; const Y1 = Date.parse("2025-11-29") / 1000, ALL = 0;
for (const [tag, from] of [["last365", Y1], ["all", ALL]]) {
  const o = (DESC[tag] = {});
  o.heroWR = stab("heroWR", (gs) => wrMap(gs, (g, s) => g.pick[s]), [20, 40], from);
  o.heroAtPosWR = stab("heroAtPos", (gs) => wrMap(gs, (g, s) => g.lines[s].map((l) => `${l.hero}@${g.pos[s][l.acc]}`)), [15, 30], from);
  // player on hero vs his own average
  o.playerHeroVsOwn = stab("ph", (gs) => { const pa = wrMap(gs, (g, s) => g.lines[s].map((l) => l.acc)); const ph = wrMap(gs, (g, s) => g.lines[s].map((l) => `${l.acc}:${l.hero}`)); const m = new Map(); for (const [k, x] of ph) m.set(k, { n: x.n, v: x.v - pa.get(+k.split(":")[0]).v }); return m; }, [5, 10, 15], from);
  // player hero pool share (games on hero / player games)
  o.playerHeroShare = stab("phs", (gs) => { const c = new Map(), t = new Map(); for (const g of gs) for (const s of [0, 1]) for (const l of g.lines[s]) { c.set(`${l.acc}:${l.hero}`, (c.get(`${l.acc}:${l.hero}`) || 0) + 1); t.set(l.acc, (t.get(l.acc) || 0) + 1); } const m = new Map(); for (const [k, n] of c) { const T = t.get(+k.split(":")[0]); m.set(k, { n: T, v: n / T - 0.05 }); } return m; }, [20, 40], from);
  // player performance on hero: kills+assists per minute vs own average
  o.playerHeroKA = stab("phka", (gs) => { const P = new Map(), PH = new Map(); for (const g of gs) for (const s of [0, 1]) for (const l of g.lines[s]) { const v = (l.k + l.a) / (g.dur / 60); for (const [M, k] of [[P, l.acc], [PH, `${l.acc}:${l.hero}`]]) { const x = M.get(k) || { n: 0, s: 0 }; x.n++; x.s += v; M.set(k, x); } } const m = new Map(); for (const [k, x] of PH) { const p = P.get(+k.split(":")[0]); m.set(k, { n: x.n, v: x.s / x.n - p.s / p.n }); } return m; }, [5, 10], from);
  // team hero pick share
  o.teamHeroShare = stab("ths", (gs) => { const c = new Map(), t = new Map(); for (const g of gs) for (const s of [0, 1]) { t.set(g.team[s], (t.get(g.team[s]) || 0) + 1); for (const x of g.pick[s]) c.set(`${g.team[s]}|${x}`, (c.get(`${g.team[s]}|${x}`) || 0) + 1); } const m = new Map(); for (const [k, n] of c) { const T = t.get(+k.split("|")[0]); m.set(k, { n: T, v: n / T - 0.04 }); } return m; }, [15, 30], from);
  o.teamPhase1BanShare = stab("tb", (gs) => { const c = new Map(), t = new Map(); for (const g of gs) for (const s of [0, 1]) { t.set(g.team[s], (t.get(g.team[s]) || 0) + 1); for (const x of g.phase1Ban[s]) c.set(`${g.team[s]}|${x}`, (c.get(`${g.team[s]}|${x}`) || 0) + 1); } const m = new Map(); for (const [k, n] of c) { const T = t.get(+k.split("|")[0]); m.set(k, { n: T, v: n / T - 0.05 }); } return m; }, [15, 30], from);
  o.bansAgainstTeamShare = stab("bat", (gs) => { const c = new Map(), t = new Map(); for (const g of gs) for (const s of [0, 1]) { t.set(g.team[s], (t.get(g.team[s]) || 0) + 1); for (const x of g.ban[1 - s]) c.set(`${g.team[s]}|${x}`, (c.get(`${g.team[s]}|${x}`) || 0) + 1); } const m = new Map(); for (const [k, n] of c) { const T = t.get(+k.split("|")[0]); m.set(k, { n: T, v: n / T - 0.07 }); } return m; }, [15, 30], from);
  o.teamHeroWRvsTeam = stab("thw", (gs) => { const tw = wrMap(gs, (g, s) => [g.team[s]]); const th = wrMap(gs, (g, s) => g.pick[s].map((x) => `${g.team[s]}|${x}`)); const m = new Map(); for (const [k, x] of th) m.set(k, { n: x.n, v: x.v - tw.get(+k.split("|")[0]).v }); return m; }, [8, 15], from);
  o.teamSideGap = stab("side", (gs) => { const a = wrMap(gs, (g, s) => [`${g.team[s]}|${s}`]); const m = new Map(); for (const [k, x] of a) { const [t, s] = k.split("|"); if (s !== "0") continue; const y = a.get(`${t}|1`); if (!y) continue; m.set(t, { n: Math.min(x.n, y.n), v: x.v - y.v }); } return m; }, [10, 20], from);
  o.teamAvgDuration = stab("dur", (gs) => { const m0 = new Map(); for (const g of gs) for (const s of [0, 1]) { const x = m0.get(g.team[s]) || { n: 0, s: 0 }; x.n++; x.s += g.dur / 60; m0.set(g.team[s], x); } const all = gs.reduce((t, g) => t + g.dur / 60, 0) / gs.length; const m = new Map(); for (const [k, x] of m0) m.set(k, { n: x.n, v: x.s / x.n - all }); return m; }, [10, 20], from);
  o.teamGa15 = stab("ga15", (gs) => { const m0 = new Map(); for (const g of gs) { if (g.ga15 == null) continue; for (const s of [0, 1]) { const x = m0.get(g.team[s]) || { n: 0, s: 0 }; x.n++; x.s += (s ? -1 : 1) * g.ga15; m0.set(g.team[s], x); } } const m = new Map(); for (const [k, x] of m0) m.set(k, { n: x.n, v: x.s / x.n }); return m; }, [10, 20], from);
  o.teamWinWhenSigDenied = (() => { /* needs replay flags: computed below from rows */ return null; })();
  o.laneMatchWR = stab("lane", (gs) => wrMap(gs, (g, s) => LANES.slice(0, 3).map(([a, b]) => `${heroAt(g.lines[s], g.pos[s], a)}@${a}>${heroAt(g.lines[1 - s], g.pos[1 - s], b)}@${b}`)), [8, 15], from);
  o.laneMatchGa15 = stab("laneg", (gs) => { const m0 = new Map(); for (const g of gs) { if (g.ga15 == null) continue; for (const s of [0, 1]) for (const [a, b] of LANES.slice(0, 3)) { const k = `${heroAt(g.lines[s], g.pos[s], a)}@${a}>${heroAt(g.lines[1 - s], g.pos[1 - s], b)}@${b}`; const x = m0.get(k) || { n: 0, s: 0 }; x.n++; x.s += (s ? -1 : 1) * g.ga15; m0.set(k, x); } } const m = new Map(); for (const [k, x] of m0) m.set(k, { n: x.n, v: x.s / x.n }); return m; }, [8, 15], from);
  o.heroGa15 = stab("hg", (gs) => { const m0 = new Map(); for (const g of gs) { if (g.ga15 == null) continue; for (const s of [0, 1]) for (const x of g.pick[s]) { const q = m0.get(x) || { n: 0, s: 0 }; q.n++; q.s += (s ? -1 : 1) * g.ga15; m0.set(x, q); } } const m = new Map(); for (const [k, x] of m0) m.set(k, { n: x.n, v: x.s / x.n }); return m; }, [30, 60], from);
  o.comboWR = stab("pair", (gs) => { const hw = wrMap(gs, (g, s) => g.pick[s]); const pw = wrMap(gs, (g, s) => { const S = g.pick[s], o2 = []; for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) o2.push(pk(S[i], S[j])); return o2; }); const m = new Map(); for (const [k, x] of pw) { const [a, b] = k.split("-").map(Number); m.set(k, { n: x.n, v: x.v - hw.get(a).v - hw.get(b).v }); } return m; }, [10, 20], from);
  o.counterWR = stab("vs", (gs) => { const hw = wrMap(gs, (g, s) => g.pick[s]); const m0 = new Map(); for (const g of gs) for (const x of g.pick[0]) for (const y of g.pick[1]) for (const [a, b, w] of [[x, y, g.rw], [y, x, 1 - g.rw]]) { const k = `${a}>${b}`; const q = m0.get(k) || { n: 0, w: 0 }; q.n++; q.w += w; m0.set(k, q); } const m = new Map(); for (const [k, x] of m0) { const [a, b] = k.split(">").map(Number); m.set(k, { n: x.n, v: x.w / x.n - 0.5 - (hw.get(a).v - hw.get(b).v) / 2 }); } return m; }, [10, 20], from);
  o.heroTempo = stab("tempo", (gs) => { const s0 = wrMap(gs.filter((g) => g.dur < 1800), (g, s) => g.pick[s]), l0 = wrMap(gs.filter((g) => g.dur >= 2400), (g, s) => g.pick[s]); const m = new Map(); for (const [k, x] of s0) { const y = l0.get(k); if (y) m.set(k, { n: Math.min(x.n, y.n), v: x.v - y.v }); } return m; }, [15, 30], from);
  o.heroesBeatingTeam = stab("bt", (gs) => { const hw = wrMap(gs, (g, s) => g.pick[s]); const m0 = wrMap(gs, (g, s) => g.pick[s].map((x) => `${g.team[1 - s]}|${x}`)); const m = new Map(); for (const [k, x] of m0) m.set(k, { n: x.n, v: x.v - hw.get(+k.split("|")[1]).v }); return m; }, [6, 10], from);
  // global facts per half
  const [A, B] = halves(from), fact = (gs) => ({ games: gs.length, radiant: r3(gs.reduce((t, g) => t + g.rw, 0) / gs.length), firstPickWin: r3(gs.filter((g) => (g.firstPick === 0) === (g.rw === 1)).length / gs.length), lastPickWin: r3(gs.filter((g) => (g.lastPick === 0) === (g.rw === 1)).length / gs.length), lastPickSide0: r3(gs.filter((g) => g.lastPick === 0).length / gs.length) });
  o.globalFacts = { firstHalf: fact(A), secondHalf: fact(B) };
}
// post-patch Radiant
{ const p = PT[PT.length - 2]; const gs = G.filter((g) => g.t >= p.t); DESC.since742 = { games: gs.length, radiant: r3(gs.reduce((t, g) => t + g.rw, 0) / gs.length) }; }
// signature denial: win rate of team when 0 / 1 / 2+ of its top-3 heroes were denied, halves of eval rows
{ const tab = (R) => { const o = { 0: [0, 0], 1: [0, 0], 2: [0, 0] }; for (const r of R) for (const s of [0, 1]) { if (!r.g._sig[s]) continue; const d = Math.min(2, r.g._den[s]); const won = s ? 1 - r.y : r.y; const p = lg(0.8 * (s ? -1 : 1) * (r.b[0] + r.b[1])); o[d][0]++; o[d][1] += won - p; } return Object.fromEntries(Object.entries(o).map(([k, [n, e]]) => [k, { n, winVsExpected: r3(e / Math.max(1, n)) }])); };
  DESC.signatureDenied = { firstHalf: tab(rows.slice(0, rows.length >> 1)), secondHalf: tab(rows.slice(rows.length >> 1)) }; }

// ---------------------------------------------------------------- sample sentences for the most recent match between two well-known teams
const recent = G.filter((g) => (teamN.get(g.r) || 0) >= 30 && (teamN.get(g.d) || 0) >= 30 && TEAMS[g.r] && TEAMS[g.d]).slice(-1)[0];
const samples = [];
if (recent) {
  const prior = G.filter((g) => g.t < recent.t), p742 = PT.find((p) => p.name === "7.42").t;
  for (const s of [0, 1]) for (const l of recent.lines[s]) { const gs = prior.filter((g) => g.lines[0].concat(g.lines[1]).some((x) => x.acc === l.acc)); const own = gs.filter((g) => g.lines[0].concat(g.lines[1]).some((x) => x.acc === l.acc && x.hero === l.hero)); const won = (g) => { const sd = g.lines[0].some((x) => x.acc === l.acc) ? 0 : 1; return sd ? 1 - g.rw : g.rw; };
    if (own.length >= 5) samples.push(`${pn(l.acc)} (${tn(recent.team[s])}, pos ${recent.pos[s][l.acc]}) has ${own.length} pro games on ${hn(l.hero)} in our data, ${Math.round(100 * own.filter(won).length / own.length)}% wins, vs ${Math.round(100 * gs.filter(won).length / gs.length)}% on all heroes (${gs.length} games).`); }
  for (const s of [0, 1]) { const T = recent.team[s], gs = prior.filter((g) => g.team.includes(T) && g.t >= recent.t - 120 * DAY); const c = {}; for (const g of gs) for (const x of g.phase1Ban[g.team.indexOf(T)]) c[x] = (c[x] || 0) + 1; const top = Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 3); samples.push(`${tn(T)} first-phase bans, last 120 days (${gs.length} games): ${top.map(([h, n]) => `${hn(+h)} ${n} (${Math.round(100 * n / gs.length)}%)`).join(", ")}.`);
    const ba = {}; for (const g of gs) for (const x of g.ban[1 - g.team.indexOf(T)]) ba[x] = (ba[x] || 0) + 1; const tb = Object.entries(ba).sort((a, b) => b[1] - a[1]).slice(0, 3); samples.push(`Opponents ban against ${tn(T)}: ${tb.map(([h, n]) => `${hn(+h)} ${n}/${gs.length}`).join(", ")}.`);
    const dur = gs.reduce((t, g) => t + g.dur, 0) / Math.max(1, gs.length) / 60, g15 = gs.filter((g) => g.ga15 != null); samples.push(`${tn(T)} average game ${dur.toFixed(1)} min; average gold lead at 15:00 ${Math.round(g15.reduce((t, g) => t + (g.team.indexOf(T) ? -1 : 1) * g.ga15, 0) / Math.max(1, g15.length))} (${g15.length} games).`); }
  // lane matchup
  for (const [a, b] of [[1, 3], [2, 2]]) { const ha = heroAt(recent.lines[0], recent.pos[0], a), hb = heroAt(recent.lines[1], recent.pos[1], b); const gs = prior.filter((g) => [0, 1].some((s) => heroAt(g.lines[s], g.pos[s], a) === ha && heroAt(g.lines[1 - s], g.pos[1 - s], b) === hb)); samples.push(`Lane ${hn(ha)} (pos ${a}) vs ${hn(hb)} (pos ${b}): ${gs.length} earlier pro games.`); }
  samples.unshift(`Match ${recent.id} ${new Date(recent.t * 1000).toISOString().slice(0, 10)}: ${tn(recent.r)} (Radiant) vs ${tn(recent.d)}; Radiant ${recent.pick[0].map(hn).join(", ")} | Dire ${recent.pick[1].map(hn).join(", ")}; winner ${recent.rw ? "Radiant" : "Dire"}.`);
}

const out = { generated: new Date().toISOString(), summary, prediction: pred, descriptive: DESC, samples };
fs.writeFileSync(path.join(D, "brainstorm-draft-results.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(summary, null, 1));
for (const [k, v] of Object.entries(pred)) console.log(k.padEnd(18), JSON.stringify(v.vsBase), JSON.stringify(v.onTopOfDraftAndExp), JSON.stringify(v.halfSplitHit), v.coef.join(","));
console.log(JSON.stringify(DESC, null, 0));
console.log(samples.join("\n"));
