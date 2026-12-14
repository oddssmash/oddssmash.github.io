// bs2-d05 (brainstormer 5, DATA AUDITOR): rosters, stand-ins, new players, comfort.
// Read-only over data/dota2/*.json. Writes data/dota2/bs2-d05-roster-audit.json only. No network. Fixed seeds.
// Run: node scripts/dota2/bs2-d05-roster-audit.mjs
//  1. id audit: duplicate team ids (same 5-man core under 2+ ids), player aliases (same name, 2+ accounts, never together).
//  2. lineup knowability: how often the 5 who played were NOT the 5 of the team's previous game (pre-match unknowable).
//  3. position inference: old (modal GPM rank) vs new (per-game hero-prior assignment) against Liquipedia acc-labelled positions;
//     variants chosen on a seeded half of the labels, confirmed on the other half.
//  4. "Doctor Strange" grid: every cleaning x comfort variant, logistic y ~ base + feats fitted on tune 2026-03-24..08-13,
//     scored on OLDER 2026-08-14..10-14, best chosen on older only, confirmed on NEWER 2026-10-15..11-29 (series bootstrap CI).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f) => JSON.parse(fs.readFileSync(path.join(D, f), "utf8"));
const lg = (x) => 1 / (1 + Math.exp(-x)), DAY = 86400, T = (s) => Date.parse(s) / 1000;
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const mkRnd = (s0) => { let seed = s0; return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const G = rj("matches.json").matches.slice().sort((a, b) => a.t - b.t || a.id - b.id);
const LEAGUES = rj("leagues.json"), TEAMS = rj("teams.json"), PLAYERS = rj("players.json").players, ROSTERS = rj("rosters.json");
const lname = (id) => LEAGUES[id]?.name || "", tname = (id) => TEAMS[id]?.name || `team${id}`, pname = (a) => PLAYERS[a]?.name || null;
const exRule = (id) => { const n = lname(id); return /streamer|party to play|ticu/i.test(n) || /[㐀-鿿]/.test(n); };
const TUNE0 = T("2026-03-24T07:00:00Z"), OLD0 = T("2026-08-14T00:00:00Z"), NEW0 = T("2026-10-15T00:00:00Z"), END = T("2026-11-30T00:00:00Z"), A0 = T("2026-03-24T00:00:00Z");
const WARM = 8, NH = 160;

for (const g of G) {
  g.pick = [[], []];
  for (const x of g.dr ? g.dr.split(",") : []) if (x[0] === "p") g.pick[+x[1]].push(+x.slice(3));
  g.lines = [[], []];
  for (const x of g.pl ? g.pl.split(",") : []) { const [acc, hero, slot, , , , gpm] = x.split(":").map(Number); g.lines[slot >= 128 ? 1 : 0].push({ acc, hero, gpm }); }
  if (g.pick[0].length !== 5) g.pick = [g.lines[0].map((l) => l.hero), g.lines[1].map((l) => l.hero)];
  g.ex = exRule(g.lg);
  g.ok = [0, 1].every((s) => g.pick[s].length === 5 && g.lines[s].length === 5 && g.lines[s].every((l) => g.pick[s].includes(l.hero) && l.hero < NH));
  for (const s of [0, 1]) { const rk = g.lines[s].slice().sort((a, b) => b.gpm - a.gpm); g.lines[s].forEach((l) => (l.rank = rk.indexOf(l) + 1)); }
}
const pro = G.filter((g) => !g.ex && g.r && g.d && g.r !== g.d);

// ================================================================ 1a. team-id audit
const teamGames = new Map();
for (const g of pro) if (g.t >= A0) for (const s of [0, 1]) { const id = s ? g.d : g.r; if (!teamGames.has(id)) teamGames.set(id, []); teamGames.get(id).push({ t: g.t, accs: g.lines[s].map((l) => l.acc) }); }
const core = (rows) => { const c = new Map(); for (const r of rows) for (const a of r.accs) c.set(a, (c.get(a) || 0) + 1); return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map((e) => e[0]); };
const tinfo = [...teamGames.entries()].filter(([, r]) => r.length >= 3).map(([id, r]) => ({ id, n: r.length, t0: r[0].t, t1: r[r.length - 1].t, coreFirst: new Set(core(r.slice(0, 10))), coreLast: new Set(core(r.slice(-10))), core: new Set(core(r)) }));
const teamPairs = [];
for (let i = 0; i < tinfo.length; i++) for (let j = i + 1; j < tinfo.length; j++) {
  const a = tinfo[i], b = tinfo[j];
  const concurrent = a.t0 <= b.t1 && b.t0 <= a.t1;
  let ov;
  if (concurrent) ov = [...a.core].filter((x) => b.core.has(x)).length;
  else { const [e, l] = a.t1 < b.t0 ? [a, b] : [b, a]; ov = [...e.coreLast].filter((x) => l.coreFirst.has(x)).length; }
  if (ov < 3) continue;
  const sameName = norm(tname(a.id)) !== "" && norm(tname(a.id)) === norm(tname(b.id));
  const gap = concurrent ? 0 : Math.round((Math.max(a.t0, b.t0) - Math.min(a.t1, b.t1)) / DAY);
  teamPairs.push({ a: a.id, b: b.id, nameA: tname(a.id), nameB: tname(b.id), gamesA: a.n, gamesB: b.n, overlap: ov, concurrent, gapDays: gap, sameName,
    kind: concurrent ? (sameName ? "duplicate-id (same name, same core, both active)" : "shared core, both active (loan/mix or duplicate)") : (gap <= 60 ? "succession (core moved to new id)" : "succession, long gap") });
}
// union-find over pair sets
const mkUF = () => { const p = new Map(); const f = (x) => { while (p.has(x) && p.get(x) !== x) x = p.get(x); return x; }; return { f, u: (a, b) => { const ra = f(a), rb = f(b); if (ra !== rb) p.set(rb, ra); } }; };
const TMERGE = { none: () => (x) => x };
TMERGE.dup = () => { const U = mkUF(); for (const p of teamPairs) if (p.concurrent && p.overlap >= 4) U.u(p.a, p.b); return U.f; };
TMERGE.dupSucc = () => { const U = mkUF(); for (const p of teamPairs) if ((p.concurrent && p.overlap >= 4) || (!p.concurrent && p.gapDays <= 60 && p.overlap >= 3)) U.u(p.a, p.b); return U.f; };
const yandex = Object.entries(TEAMS).filter(([, v]) => /yandex/i.test(v.name)).map(([k]) => +k);

// ================================================================ 1b. player-id audit
const accSeen = new Map(); // acc -> {n, t0, t1, teams:set, games:set}
for (const g of pro) for (const s of [0, 1]) for (const l of g.lines[s]) { let x = accSeen.get(l.acc); if (!x) accSeen.set(l.acc, (x = { n: 0, t0: g.t, t1: g.t, teams: new Set(), games: new Set() })); x.n++; x.t1 = g.t; x.teams.add(s ? g.d : g.r); x.games.add(g.id); }
const byName = new Map();
for (const [acc, p] of Object.entries(PLAYERS)) { const n = norm(p.name); if (n.length < 2) continue; if (!byName.has(n)) byName.set(n, []); byName.get(n).push(+acc); }
const rosterNames = new Map(); // norm name -> set(acc) from Liquipedia tour lists
for (const tour of Object.values(ROSTERS.tours || {})) for (const tm of Object.values(tour.teams || {})) for (const p of tm.players || []) if (p.acc) { const n = norm(p.name); if (!rosterNames.has(n)) rosterNames.set(n, new Set()); rosterNames.get(n).add(p.acc); }
const playerAliases = [];
for (const [n, accs] of byName) {
  const act = accs.filter((a) => accSeen.has(a)); if (act.length < 2) continue;
  for (let i = 0; i < act.length; i++) for (let j = i + 1; j < act.length; j++) {
    const A = accSeen.get(act[i]), B = accSeen.get(act[j]);
    const together = [...A.games].some((x) => B.games.has(x)), sharedTeam = [...A.teams].some((x) => B.teams.has(x));
    playerAliases.push({ name: n, a: act[i], b: act[j], gamesA: A.n, gamesB: B.n, playedTogether: together, sharedTeam, mergeable: !together });
  }
}
// name-match hazard of the profiles position lookup: Liquipedia name -> players.json name collisions
const lpNamePos = new Map(); // norm -> set(pos)
for (const tour of Object.values(ROSTERS.tours || {})) for (const tm of Object.values(tour.teams || {})) for (const p of tm.players || []) if (p.pos) { const n = norm(p.name); if (!lpNamePos.has(n)) lpNamePos.set(n, new Set()); lpNamePos.get(n).add(p.pos); }
for (const tm of Object.values(ROSTERS.teams || {})) for (const p of tm.players || []) if (p.pos) { const n = norm(p.name); if (!lpNamePos.has(n)) lpNamePos.set(n, new Set()); lpNamePos.get(n).add(p.pos); }
const lpByAcc = new Map();
for (const tour of Object.values(ROSTERS.tours || {})) for (const tm of Object.values(tour.teams || {})) for (const p of tm.players || []) if (p.acc && p.pos) lpByAcc.set(p.acc, p.pos);
let nameChecked = 0, nameWrong = 0, nameMissing = 0;
for (const [acc, pos] of lpByAcc) { const n = norm(pname(acc)); if (!n) { nameMissing++; continue; } const s = lpNamePos.get(n); if (!s) { nameMissing++; continue; } nameChecked++; if (!s.has(pos) || s.size > 1) nameWrong++; }
const nameAuditOut = { liquipediaAccLabels: lpByAcc.size, nameLookupFound: nameChecked, nameLookupMissing: nameMissing, nameLookupWrongOrAmbiguous: nameWrong,
  namesWithConflictingPositions: [...lpNamePos.values()].filter((s) => s.size > 1).length, playersJsonNamesWithMultipleAccs: [...byName.values()].filter((a) => a.length > 1).length };

const PMERGE = { none: () => (a) => a, alias: () => { const U = mkUF(); for (const p of playerAliases) if (p.mergeable) U.u(p.a, p.b); return U.f; } };

// ================================================================ 2. lineup knowability (pre-match)
function lineupAudit(tf, pf) {
  const last = new Map(), seen = new Set(); const C = { gamesSides: 0, series1: { n: 0, same: 0, one: 0, twoPlus: 0, noHistory: 0, hasNewPlayer: 0 }, laterGames: { n: 0, changedVsPrevGameInSeries: 0 } };
  const ser = new Map();
  for (const g of G) {
    if (g.ex || !g.r || !g.d) { for (const s of [0, 1]) for (const l of g.lines[s]) seen.add(pf(l.acc)); continue; }
    const inWin = g.t >= OLD0 && g.t < END && g.lines[0].length === 5 && g.lines[1].length === 5;
    for (const s of [0, 1]) {
      const id = tf(s ? g.d : g.r), accs = g.lines[s].map((l) => pf(l.acc)), key = `${g.sid || g.id}:${id}`;
      if (inWin) {
        C.gamesSides++;
        const first = !ser.has(key);
        if (first) {
          C.series1.n++; const prev = last.get(id);
          if (!prev) C.series1.noHistory++; else { const d = accs.filter((a) => !prev.includes(a)).length; if (d === 0) C.series1.same++; else if (d === 1) C.series1.one++; else C.series1.twoPlus++; }
          if (accs.some((a) => !seen.has(a))) C.series1.hasNewPlayer++;
        } else { C.laterGames.n++; if (accs.some((a) => !ser.get(key).includes(a))) C.laterGames.changedVsPrevGameInSeries++; }
      }
      ser.set(key, accs); if (accs.length === 5) last.set(id, accs);
    }
    for (const s of [0, 1]) for (const l of g.lines[s]) seen.add(pf(l.acc));
  }
  const s1 = C.series1, rate = (k) => r3(s1[k] / s1.n);
  return { ...C, series1Rates: { same5: rate("same"), oneChange: rate("one"), twoPlusChanges: rate("twoPlus"), noHistoryForTeamId: rate("noHistory"), withPlayerNeverSeenBefore: rate("hasNewPlayer"), unknowable: r3((s1.one + s1.twoPlus + s1.noHistory) / s1.n) } };
}

// ================================================================ 3. position inference
// hero prior: walk-forward share of each GPM rank per hero (non-excluded games). Per-game assignment = best permutation of
// sum log Phero(h,k) + lam*[gpm rank == k] (descriptive) or sum log Phero + log Pplayer (draft-time, no in-game GPM).
const PERMS = []; (function perm(a, r) { if (!r.length) PERMS.push(a); for (let i = 0; i < r.length; i++) perm([...a, r[i]], [...r.slice(0, i), ...r.slice(i + 1)]); })([], [1, 2, 3, 4, 5]);
const heroCnt = new Map(); const hp = (h, k) => { const c = heroCnt.get(h); const n = c ? c.reduce((a, b) => a + b, 0) : 0; return Math.log(((c ? c[k] : 0) + 0.5) / (n + 2.5)); };
const posHist = { gpm: new Map(), asg: new Map() };
function bestPerm(score) { let b = null, bs = -Infinity; for (const p of PERMS) { let s = 0; for (let i = 0; i < 5; i++) s += score(i, p[i]); if (s > bs) { bs = s; b = p; } } return b; }
const POSVAR = [];
for (const lam of [0, 0.5, 1, 2, 4]) for (const win of [20, 40]) POSVAR.push({ name: `asg_lam${lam}_w${win}`, lam, win });
const posStore = new Map(POSVAR.map((v) => [v.name, new Map()]));
const pushH = (m, acc, k, cap) => { let h = m.get(acc); if (!h) m.set(acc, (h = [])); h.push(k); if (h.length > cap) h.shift(); };
const modal = (h) => { if (!h || !h.length) return null; const c = [0, 0, 0, 0, 0, 0]; for (const k of h) c[k]++; let b = 1; for (let k = 2; k <= 5; k++) if (c[k] > c[b]) b = k; return b; };
for (const g of pro) { if (!g.ok || g.t < A0) continue;
  for (const s of [0, 1]) { const L = g.lines[s];
    for (const l of L) pushH(posHist.gpm, l.acc, l.rank, 40);
    for (const v of POSVAR) { const p = bestPerm((i, k) => hp(L[i].hero, k) + v.lam * (L[i].rank === k ? 1 : 0)); L.forEach((l, i) => pushH(posStore.get(v.name), l.acc, p[i], v.win)); }
    for (const l of L) { let c = heroCnt.get(l.hero); if (!c) heroCnt.set(l.hero, (c = [0, 0, 0, 0, 0, 0])); c[l.rank]++; } } }
const labels = [...lpByAcc.entries()].filter(([a]) => accSeen.has(a));
const rndL = mkRnd(505); const half = new Map(labels.map(([a]) => [a, rndL() < 0.5 ? "A" : "B"]));
const acc = (pred) => { const o = {}; for (const h of ["A", "B", "all"]) { const L = labels.filter(([a]) => h === "all" || half.get(a) === h); const ok = L.filter(([a, p]) => pred(a) === p).length, core = L.filter(([a, p]) => pred(a) != null && (pred(a) <= 3) === (p <= 3)).length; o[h] = { n: L.length, exact: r3(ok / L.length), coreVsSupport: r3(core / L.length) }; } return o; };
const posResults = [{ name: "old_modalGpmRank_w20", ...acc((a) => modal(posHist.gpm.get(a)?.slice(-20))) }, { name: "old_modalGpmRank_w40", ...acc((a) => modal(posHist.gpm.get(a))) },
  ...POSVAR.map((v) => ({ name: v.name, ...acc((a) => modal(posStore.get(v.name).get(a))) }))];
const posRanked = posResults.slice().sort((a, b) => b.A.exact - a.A.exact || b.A.coreVsSupport - a.A.coreVsSupport);

// ================================================================ 4. strength + comfort features per variant
const BO = new Map(); for (const g of G) { const k = g.sid ? `s${g.sid}` : `g${g.id}`; g.skey = k; }
{ let side = { n: 40, w: 20.8 }; for (const g of G) { g.sideL = Math.log(side.w / (side.n - side.w)); side.n++; side.w += g.rw; } }
function strength(tf, pf) { // live replay K=0.1 H=730 kb=2, per game (series order == time order here)
  const P = { K: 0.1, H: 730, r0: 0, kb: 2 }, TR = new Map(), PR = new Map(), out = new Map();
  const dec = (x, t) => { const f = Math.exp(-(t - x.last) / (P.H * DAY)); x.r *= f; x.last = t; };
  const get = (M, id, t) => { let x = M.get(id); if (!x) M.set(id, (x = { r: 0, n: 0, last: t })); dec(x, t); return x; };
  for (const g of G) {
    const ir = tf(g.r), id = tf(g.d), R = get(TR, ir, g.t), Dd = get(TR, id, g.t), aR = g.lines[0].map((l) => pf(l.acc)), aD = g.lines[1].map((l) => pf(l.acc));
    const st = (Tm, a) => { const u = a.length === 5 ? a : Tm.lineup; return u && u.length === 5 ? u.reduce((s, x) => s + get(PR, x, g.t).r, 0) / 5 : Tm.r; };
    const base = st(R, aR) - st(Dd, aD) + g.sideL; out.set(g.id, { base, nR: R.n, nD: Dd.n });
    const err = g.rw - lg(base), K = P.K;
    R.r += K * (1 + P.kb / (1 + R.n / 10)) * err; Dd.r -= K * (1 + P.kb / (1 + Dd.n / 10)) * err; R.n++; Dd.n++;
    for (const [a, sg] of [[aR, 1], [aD, -1]]) for (const x of a) { const p = get(PR, x, g.t); p.r += sg * K * (1 + P.kb / (1 + p.n / 10)) * err; p.n++; }
    if (aR.length === 5) R.lineup = aR; if (aD.length === 5) Dd.lineup = aD;
  }
  return out;
}
function comfort(pf, tauD, posName) { // off at thresholds, pool, roleD (draft-time assignment vs usual pos)
  const tau = tauD * DAY, PH = new Map(), out = new Map(), PP = new Map(), HC = new Map();
  const hpw = (h, k) => { const c = HC.get(h); const n = c ? c.reduce((a, b) => a + b, 0) : 0; return Math.log(((c ? c[k] : 0) + 0.5) / (n + 2.5)); };
  for (const g of G) {
    if (!g.ok) continue;
    const F = [0, 1].map((s) => {
      let off05 = 0, off1 = 0, off2 = 0, pool = 0, role = 0;
      const L = g.lines[s];
      for (const l of L) { const a = pf(l.acc), m = PH.get(a), x = m?.get(l.hero), n = x ? x.n * Math.exp(-(g.t - x.t) / tau) : 0;
        off05 += n < 0.5 ? 1 : 0; off1 += n < 1 ? 1 : 0; off2 += n < 2 ? 1 : 0;
        if (m) { let c = 0; for (const y of m.values()) if (y.n * Math.exp(-(g.t - y.t) / tau) >= 2) c++; pool += c / 5; } }
      // draft-time role: assignment by hero prior + player usual-pos prior (no in-game GPM); off-role = assigned != usual
      const usual = L.map((l) => modal(PP.get(pf(l.acc))));
      const p = bestPerm((i, k) => hpw(L[i].hero, k) + (usual[i] == null ? 0 : usual[i] === k ? 1.5 : 0));
      L.forEach((l, i) => { if (usual[i] != null && usual[i] !== p[i]) role++; });
      return { off05, off1, off2, pool, role };
    });
    out.set(g.id, { off05D: F[0].off05 - F[1].off05, offD: F[0].off1 - F[1].off1, off2D: F[0].off2 - F[1].off2, poolD: F[0].pool - F[1].pool, roleD: F[0].role - F[1].role });
    if (g.ex) continue;
    for (const s of [0, 1]) { const L = g.lines[s];
      const p = posName === "gpm" ? L.map((l) => l.rank) : bestPerm((i, k) => hpw(L[i].hero, k) + 1 * (L[i].rank === k ? 1 : 0));
      L.forEach((l, i) => { const a = pf(l.acc); let m = PH.get(a); if (!m) PH.set(a, (m = new Map())); let x = m.get(l.hero); if (!x) m.set(l.hero, (x = { n: 0, t: g.t })); x.n = x.n * Math.exp(-(g.t - x.t) / tau) + 1; x.t = g.t; pushH(PP, a, p[i], 20); });
      for (const l of L) { let c = HC.get(l.hero); if (!c) HC.set(l.hero, (c = [0, 0, 0, 0, 0, 0])); c[l.rank]++; } }
  }
  return out;
}

// logistic fit (Newton, tiny ridge), columns: 1, base, feats
function fit(rows, cols) {
  const k = cols.length + 2; let w = new Array(k).fill(0); w[1] = 1;
  for (let it = 0; it < 30; it++) {
    const H = Array.from({ length: k }, () => new Array(k).fill(0)), gr = new Array(k).fill(0);
    for (const r of rows) { const x = [1, r.base, ...cols.map((c) => r[c])]; const p = lg(x.reduce((s, v, i) => s + v * w[i], 0)), e = r.y - p, q = p * (1 - p);
      for (let i = 0; i < k; i++) { gr[i] += e * x[i]; for (let j = 0; j < k; j++) H[i][j] += q * x[i] * x[j]; } }
    for (let i = 0; i < k; i++) { H[i][i] += 1e-3; gr[i] -= 1e-3 * w[i]; }
    // solve H d = gr
    const A = H.map((r, i) => [...r, gr[i]]);
    for (let i = 0; i < k; i++) { let p = i; for (let j = i + 1; j < k; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j; [A[i], A[p]] = [A[p], A[i]]; for (let j = i + 1; j < k; j++) { const f = A[j][i] / A[i][i]; for (let c = i; c <= k; c++) A[j][c] -= f * A[i][c]; } }
    const d = new Array(k).fill(0); for (let i = k - 1; i >= 0; i--) { let s = A[i][k]; for (let j = i + 1; j < k; j++) s -= A[i][j] * d[j]; d[i] = s / A[i][i]; }
    w = w.map((v, i) => v + d[i]); if (Math.max(...d.map(Math.abs)) < 1e-8) break;
  }
  return w;
}
const pred = (w, cols, r) => lg([1, r.base, ...cols.map((c) => r[c])].reduce((s, v, i) => s + v * w[i], 0));
const ll = (p, y) => -(y * Math.log(Math.max(p, 1e-12)) + (1 - y) * Math.log(Math.max(1 - p, 1e-12)));

const FEATSETS = { base: [], off_pool: ["offD", "poolD"], off05_pool: ["off05D", "poolD"], off2_pool: ["off2D", "poolD"], off_pool_role: ["offD", "poolD", "roleD"], off: ["offD"], pool: ["poolD"], role: ["roleD"] };
const STR = new Map(), CMF = new Map(), variants = [];
for (const tm of ["none", "dup", "dupSucc"]) for (const pm of ["none", "alias"]) {
  const tf = TMERGE[tm](), pf = PMERGE[pm](); const sk = `${tm}|${pm}`; STR.set(sk, strength(tf, pf));
  for (const tau of [90, 180]) for (const pos of ["gpm", "asg"]) { const ck = `${pm}|${tau}|${pos}`; if (!CMF.has(ck)) CMF.set(ck, comfort(pf, tau, pos));
    for (const [fsn, cols] of Object.entries(FEATSETS)) {
      if (fsn === "base" && (tau !== 180 || pos !== "gpm")) continue; // base does not depend on comfort settings
      if (!cols.includes("roleD") && pos !== "gpm") continue; // pos only matters for roleD
      variants.push({ name: `team=${tm} player=${pm} tau=${tau} pos=${pos} feats=${fsn}`, tm, pm, tau, pos, fsn, cols, sk, ck }); } }
}
const rowsFor = (v, lo, hi) => { const S = STR.get(v.sk), C = CMF.get(v.ck), out = [];
  for (const g of G) { if (g.t < lo || g.t >= hi || g.ex || !g.ok) continue; const s = S.get(g.id), c = C.get(g.id); if (!s || !c || s.nR < WARM || s.nD < WARM) continue; out.push({ id: g.id, sk: g.skey, y: g.rw, base: s.base, ...c }); }
  return out; };
// common evaluation set: games warm under the RAW ids (so every variant is graded on identical games)
const commonIds = (lo, hi) => new Set(rowsFor({ sk: "none|none", ck: "none|180|gpm" }, lo, hi).map((r) => r.id));
const SETS = { tune: [TUNE0, OLD0], older: [OLD0, NEW0], newer: [NEW0, END] }, COMMON = { older: commonIds(...SETS.older), newer: commonIds(...SETS.newer) };
for (const v of variants) {
  const tr = rowsFor(v, ...SETS.tune); v.w = fit(tr, v.cols); v.nTune = tr.length;
  for (const k of ["older", "newer"]) { const R = rowsFor(v, ...SETS[k]).filter((r) => COMMON[k].has(r.id)); v[k] = { n: R.length, ll: R.reduce((s, r) => s + ll(pred(v.w, v.cols, r), r.y), 0) / R.length, acc: R.filter((r) => (pred(v.w, v.cols, r) > 0.5) === (r.y === 1)).length / R.length, rows: R }; }
}
const ranked = variants.slice().sort((a, b) => a.older.ll - b.older.ll);
const REF = variants.find((v) => v.tm === "none" && v.pm === "none" && v.tau === 180 && v.pos === "gpm" && v.fsn === "off_pool"); // current offD/poolD input
const BASE = variants.find((v) => v.tm === "none" && v.pm === "none" && v.fsn === "base");
function boot(v, ref, k, seed = 2026) { // paired series bootstrap of mean log-loss difference (v - ref); negative = v better
  const R1 = new Map(v[k].rows.map((r) => [r.id, ll(pred(v.w, v.cols, r), r.y)])), R0 = new Map(ref[k].rows.map((r) => [r.id, ll(pred(ref.w, ref.cols, r), r.y)]));
  const bySer = new Map(); for (const r of v[k].rows) if (R0.has(r.id)) { if (!bySer.has(r.sk)) bySer.set(r.sk, []); bySer.get(r.sk).push(R1.get(r.id) - R0.get(r.id)); }
  const S = [...bySer.values()], rnd = mkRnd(seed), est = [];
  const tot = (pick) => { let s = 0, n = 0; for (const a of pick) for (const d of a) { s += d; n++; } return s / n; };
  for (let b = 0; b < 2000; b++) { const pick = []; for (let i = 0; i < S.length; i++) pick.push(S[Math.floor(rnd() * S.length)]); est.push(tot(pick)); }
  est.sort((a, b) => a - b); return { delta: r4(tot(S)), ci95: [r4(est[49]), r4(est[1949])], series: S.length };
}
const summ = (v) => ({ name: v.name, coefs: Object.fromEntries(["c0", "base", ...v.cols].map((c, i) => [c, r4(v.w[i])])), nTune: v.nTune,
  older: { n: v.older.n, logloss: r4(v.older.ll), acc: r3(v.older.acc), vsCurrentOffPool: boot(v, REF, "older"), vsBaseOnly: boot(v, BASE, "older") },
  newer: { n: v.newer.n, logloss: r4(v.newer.ll), acc: r3(v.newer.acc), vsCurrentOffPool: boot(v, REF, "newer"), vsBaseOnly: boot(v, BASE, "newer") } });
// cleaning effect holding features fixed at off_pool (what the task asks: does a cleaned input help offD/poolD?)
const cleanOnly = variants.filter((v) => v.fsn === "off_pool" && v.tau === 180).sort((a, b) => a.older.ll - b.older.ll);

const OUT = {
  meta: { script: "scripts/dota2/bs2-d05-roster-audit.mjs", seeds: { labelsHalf: 505, bootstrap: 2026, bootReps: 2000 }, windows: { tune: "2026-03-24..2026-08-13", older: "2026-08-14..2026-10-14", newer: "2026-10-15..2026-11-29" }, warmGate: WARM, exclusion: "league ~ /streamer|party to play|ticu/i or CJK", rule: "all variants scored on older; best chosen on older only; newer is confirmation", nVariants: variants.length, gradingSet: "games warm under raw ids (identical for every variant)" },
  teamIdAudit: { pairsCoreOverlap3plus: teamPairs.length, byKind: teamPairs.reduce((o, p) => ((o[p.kind] = (o[p.kind] || 0) + 1), o), {}), yandexIds: yandex, yandexPairs: teamPairs.filter((p) => yandex.includes(p.a) || yandex.includes(p.b)),
    sameNameIdsTotal: Object.values(Object.entries(TEAMS).reduce((o, [k, v]) => { const n = norm(v.name); if (n) (o[n] = o[n] || []).push(k); return o; }, {})).filter((a) => a.length > 1).length,
    pairs: teamPairs.sort((a, b) => b.gamesA + b.gamesB - a.gamesA - a.gamesB).slice(0, 40) },
  playerIdAudit: { aliasPairs: playerAliases.length, mergeable: playerAliases.filter((p) => p.mergeable).length, mergeableSharedTeam: playerAliases.filter((p) => p.mergeable && p.sharedTeam).length, pairs: playerAliases, positionNameLookup: nameAuditOut },
  lineupKnowability: { rawIds: lineupAudit((x) => x, (a) => a), cleanedIds: lineupAudit(TMERGE.dupSucc(), PMERGE.alias()) },
  positionInference: { labels: labels.length, chooseOn: "half A (seed 505)", confirmOn: "half B", ranked: posRanked, best: posRanked[0].name },
  comfortGrid: { best: summ(ranked[0]), runnersUp: ranked.slice(1, 4).map(summ), currentOffPool: summ(REF), baseOnly: summ(BASE), cleaningOnly_offPool_tau180: cleanOnly.map(summ),
    allRankedOnOlder: ranked.map((v) => ({ name: v.name, olderLL: r4(v.older.ll), newerLL: r4(v.newer.ll) })) },
};
fs.writeFileSync(path.join(D, "bs2-d05-roster-audit.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ teamIdAudit: { pairs: OUT.teamIdAudit.pairsCoreOverlap3plus, byKind: OUT.teamIdAudit.byKind, yandex: OUT.teamIdAudit.yandexPairs }, playerIdAudit: { ...OUT.playerIdAudit, pairs: undefined }, lineup: { raw: OUT.lineupKnowability.rawIds.series1Rates, rawLater: OUT.lineupKnowability.rawIds.laterGames, clean: OUT.lineupKnowability.cleanedIds.series1Rates }, pos: posRanked.slice(0, 4).concat(posResults.slice(0, 2)), best: OUT.comfortGrid.best, runnersUp: OUT.comfortGrid.runnersUp, current: OUT.comfortGrid.currentOffPool, base: OUT.comfortGrid.baseOnly }, null, 1));
