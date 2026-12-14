// rc-d3: reverse-check of hero combos, lane matchups, counters, player-on-hero and player-vs-hero.
// Read-only over data/dota2/*. Writes data/dota2/rc-d3-results.json only. No network.
// Outcomes richer than win/loss: team gold lead at 15:00 (ga[0]), team-adjusted; kill diff per minute; total kills per
// minute (tempo); game length; gold swing 15->30. Lane: end-of-game GPM and last-hits/min diff by GPM-rank position.
// NOTE: matches.json has ga = [15, 30, 45] min only (no 10-min gold) and pl field 8 is last hits, not XPM.
// Stability: buckets T0/T1 = long window time halves, P0/P1 = long window odd/even match id, R0/R1 = 3-month halves.
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1")), "..", "..");
const D = path.join(ROOT, "data", "dota2");
const rj = (f) => JSON.parse(fs.readFileSync(path.join(D, f), "utf8"));
const HEROES = rj("heroes.json").heroes, PLAYERS = rj("players.json").players, TEAMS = rj("teams.json"), LEAGUES = rj("leagues.json");
const hn = (h) => HEROES[h]?.name || `hero ${h}`, pn = (a) => PLAYERS[a]?.name || `player ${a}`, tn = (t) => TEAMS[t]?.name || `team ${t}`;
const r1 = (x) => Math.round(x * 10) / 10, r3 = (x) => Math.round(x * 1000) / 1000;

const LONG0 = Date.parse("2025-06-01T00:00:00Z") / 1000, REC0 = Date.parse("2026-09-14T00:00:00Z") / 1000, END = Date.parse("2026-11-30T00:00:00Z") / 1000;
const badLeague = (lg) => { const nm = LEAGUES[lg]?.name || ""; return /[　-鿿]/.test(nm) || /streamer|party to play/i.test(nm); };

// ------------------------------------------------------------- parse
const excluded = {}; const G = [];
for (const m of rj("matches.json").matches) {
  if (m.t < LONG0 || m.t >= END || !m.pl) continue;
  if (badLeague(m.lg)) { const nm = LEAGUES[m.lg]?.name; excluded[nm] = (excluded[nm] || 0) + 1; continue; }
  const lines = [[], []];
  for (const x of m.pl.split(",")) { const [acc, hero, slot, k, d, a, gpm, lh] = x.split(":").map(Number); lines[slot >= 128 ? 1 : 0].push({ acc, hero, k, d, a, gpm, lh }); }
  if (lines[0].length !== 5 || lines[1].length !== 5) continue;
  for (const L of lines) L.sort((a, b) => b.gpm - a.gpm).forEach((l, i) => (l.pos = i + 1)); // GPM-rank position
  const dm = m.dur / 60; if (dm < 10) continue;
  G.push({ id: m.id, t: m.t, dm, rw: m.rw, team: [m.r, m.d], lines, ga15: m.ga?.[0] ?? null, ga30: m.ga?.[1] ?? null, lg: m.lg, rec: m.t >= REC0 });
}
G.sort((a, b) => a.t - b.t);
const recent = G.filter((g) => g.rec), tMid = G[Math.floor(G.length / 2)].t, rMid = recent[Math.floor(recent.length / 2)].t;
// buckets: 0 F(long full) 1 T0 2 T1 3 P0 4 P1 5 RF(recent full) 6 R0 7 R1
const NB = 8, BN = ["F", "T0", "T1", "P0", "P1", "RF", "R0", "R1"];
const bucketsOf = (g) => { const b = [0, g.t < tMid ? 1 : 2, g.id % 2 ? 4 : 3]; if (g.rec) b.push(5, g.t < rMid ? 6 : 7); return b; };

// raw side metrics
const ANTI = new Set(["g15", "g15a", "win", "wina", "kdm", "swing"]); // antisymmetric between the two sides
function sideRaw(g, s) {
  const o = 1 - s, sg = s ? -1 : 1, K = (x) => g.lines[x].reduce((t, l) => t + l.k, 0);
  return { g15: g.ga15 == null ? null : sg * g.ga15, win: (g.rw === 1) === (s === 0) ? 0.5 : -0.5, kdm: (K(s) - K(o)) / g.dm, tpm: (K(s) + K(o)) / g.dm, dur: g.dm,
    swing: g.ga30 == null || g.ga15 == null ? null : sg * (g.ga30 - g.ga15) };
}
const shm = (x, k) => (x ? x.s / (x.n + k) : 0); // shrink toward 0
const add = (M, key, v) => { let x = M.get(key); if (!x) M.set(key, (x = { n: 0, s: 0 })); x.n++; x.s += v; };

// ------------------------------------------------------------- pass 1: baselines per bucket
const B = Array.from({ length: NB }, () => ({ team: { g15: new Map(), win: new Map() }, mu: {}, hero: {}, player: new Map(), role: new Map() }));
for (const g of G) for (const b of bucketsOf(g)) for (const s of [0, 1]) { const r = sideRaw(g, s); if (r.g15 != null) add(B[b].team.g15, g.team[s], r.g15); add(B[b].team.win, g.team[s], r.win); }
for (const g of G) { g.m = [0, 1].map(() => ({})); }
function sideMetrics(g, s, b) { // team-adjusted metrics in bucket b
  const r = sideRaw(g, s), T = B[b].team, my = g.team[s], op = g.team[1 - s];
  const g15a = r.g15 == null ? null : r.g15 - (shm(T.g15.get(my), 10) - shm(T.g15.get(op), 10));
  const wina = r.win - Math.max(-0.45, Math.min(0.45, shm(T.win.get(my), 10) - shm(T.win.get(op), 10)));
  return { g15: r.g15, g15a, win: r.win, wina, kdm: r.kdm, tpm: r.tpm, dur: r.dur, swing: r.swing };
}
const METS = ["g15", "g15a", "win", "wina", "kdm", "tpm", "dur", "swing"];
for (let b = 0; b < NB; b++) { const S = {}; for (const k of METS) S[k] = { n: 0, s: 0 }; B[b].sm = S; }
const SM = new Map(); // `${g.id}:${s}:${b}` -> centered metrics
for (const g of G) for (const b of bucketsOf(g)) for (const s of [0, 1]) { const m = sideMetrics(g, s, b); for (const k of METS) if (m[k] != null) { B[b].sm[k].n++; B[b].sm[k].s += m[k]; } SM.set(`${g.id}:${s}:${b}`, m); }
for (let b = 0; b < NB; b++) for (const k of METS) B[b].mu[k] = ANTI.has(k) ? 0 : B[b].sm[k].s / Math.max(1, B[b].sm[k].n);
const cm = (g, s, b) => { const m = SM.get(`${g.id}:${s}:${b}`), o = {}; for (const k of METS) o[k] = m[k] == null ? null : m[k] - B[b].mu[k]; return o; };
for (const g of G) for (const b of bucketsOf(g)) for (const s of [0, 1]) {
  const m = cm(g, s, b);
  for (const l of g.lines[s]) {
    for (const k of METS) if (m[k] != null) { (B[b].hero[k] ||= new Map()); add(B[b].hero[k], l.hero, m[k]); }
    let p = B[b].player.get(l.acc); if (!p) B[b].player.set(l.acc, (p = { n: 0, gpm: 0, win: 0, ka: 0, kda: 0, dpm: 0, g15a: 0, ng: 0, pos: [0, 0, 0, 0, 0, 0] }));
    p.n++; p.gpm += l.gpm; p.win += m.win; p.ka += (l.k + l.a) / g.dm; p.dpm += l.d / g.dm; p.pos[l.pos]++; if (m.g15a != null) { p.g15a += m.g15a; p.ng++; }
    let r = B[b].role.get(`${l.hero}@${l.pos}`); if (!r) B[b].role.set(`${l.hero}@${l.pos}`, (r = { n: 0, gpm: 0, lh: 0 })); r.n++; r.gpm += l.gpm; r.lh += l.lh / g.dm;
  }
}
const KH = 30; const hE = (b, k, h) => shm(B[b].hero[k]?.get(h), KH);
const pM = (b, a) => { const p = B[b].player.get(a); return { gpm: p.gpm / p.n, win: p.win / p.n, ka: p.ka / p.n, dpm: p.dpm / p.n, g15a: p.ng ? p.g15a / p.ng : 0 }; };
const roleM = (b, h, pos) => { const r = B[b].role.get(`${h}@${pos}`); return r ? { gpm: r.gpm / r.n, lh: r.lh / r.n } : { gpm: 0, lh: 0 }; };

// hero-level average of (player stat - player's own mean): what a typical player gains on this hero (removes hero effect)
for (const g of G) for (const b of bucketsOf(g)) for (const s of [0, 1]) for (const l of g.lines[s]) {
  const p = pM(b, l.acc), H = (B[b].hdev ||= new Map()); let x = H.get(l.hero); if (!x) H.set(l.hero, (x = { n: 0, gpm: 0, dpm: 0, ka: 0 }));
  x.n++; x.gpm += l.gpm - p.gpm; x.dpm += l.d / g.dm - p.dpm; x.ka += (l.k + l.a) / g.dm - p.ka;
}
const hDev = (b, h) => { const x = B[b].hdev.get(h); return { gpm: x.gpm / x.n, dpm: x.dpm / x.n, ka: x.ka / x.n }; };
// ------------------------------------------------------------- pass 2: families
const FAM = {}; const fam = (name) => (FAM[name] ||= new Map());
function obs(name, key, b, vals) { const M = fam(name); let x = M.get(key); if (!x) M.set(key, (x = Array.from({ length: NB }, () => ({})))); const c = x[b]; c.n = (c.n || 0) + 1; for (const k in vals) if (vals[k] != null) { c[k] = (c[k] || 0) + vals[k]; c["n_" + k] = (c["n_" + k] || 0) + 1; } }
const LIFT = ["g15a", "wina", "kdm", "tpm", "dur", "swing", "g15"];
for (const g of G) for (const b of bucketsOf(g)) for (const s of [0, 1]) {
  const m = cm(g, s, b), o = 1 - s, L = g.lines[s], E = g.lines[o];
  // hero main effects (for context) & pairs
  for (const l of L) { const v = {}; for (const k of LIFT) v[k] = m[k]; obs("hero", `${l.hero}`, b, v); }
  for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) {
    const [a, c] = [L[i].hero, L[j].hero].sort((x, y) => x - y), v = {};
    for (const k of LIFT) v[k] = m[k] == null ? null : m[k] - hE(b, k, a) - hE(b, k, c);
    obs("pair", `${a}-${c}`, b, v);
  }
  // counters: my hero A vs their hero B
  for (const x of L) for (const y of E) { const v = {}; for (const k of LIFT) v[k] = m[k] == null ? null : m[k] - hE(b, k, x.hero) + (ANTI.has(k) ? 1 : -1) * hE(b, k, y.hero); obs("counter", `${x.hero}>${y.hero}`, b, v); }
  // lanes (GPM-rank positions)
  const at = (LL, p) => LL.find((l) => l.pos === p);
  const lane = (name, a, c, extraSign = 1) => {
    const ra = roleM(b, a.hero, a.pos), rc = roleM(b, c.hero, c.pos);
    obs(name, `${a.hero}@${a.pos}>${c.hero}@${c.pos}`, b, { g15a: m.g15a == null ? null : extraSign * (m.g15a - hE(b, "g15a", a.hero) + hE(b, "g15a", c.hero)),
      gpmd: extraSign * ((a.gpm - c.gpm) - (ra.gpm - rc.gpm)), lhd: extraSign * ((a.lh - c.lh) / g.dm - (ra.lh - rc.lh)), wina: extraSign * (m.wina - hE(b, "wina", a.hero) + hE(b, "wina", c.hero)) });
  };
  lane("laneSafeCore", at(L, 1), at(E, 3)); // my pos1 vs their pos3
  const ma = at(L, 2), me = at(E, 2); if (ma.hero < me.hero) lane("laneMid", ma, me); // canonical direction, once per game
  const d1 = [at(L, 1).hero, at(L, 5).hero].sort((x, y) => x - y), d2 = [at(E, 3).hero, at(E, 4).hero].sort((x, y) => x - y);
  obs("laneDuo", `${d1.join("+")}>${d2.join("+")}`, b, { g15a: m.g15a == null ? null : m.g15a - hE(b, "g15a", d1[0]) - hE(b, "g15a", d1[1]) + hE(b, "g15a", d2[0]) + hE(b, "g15a", d2[1]) });
  // players
  for (const l of L) {
    const p = pM(b, l.acc), v = { gpmd: l.gpm - p.gpm, wind: m.win - p.win, kad: (l.k + l.a) / g.dm - p.ka, dpmd: l.d / g.dm - p.dpm, g15d: m.g15a == null ? null : m.g15a - p.g15a,
      k: l.k, d: l.d, a: l.a, gpm: l.gpm, w: m.win + 0.5 };
    { const hd = hDev(b, l.hero); v.gpmx = v.gpmd - hd.gpm; v.dpmx = v.dpmd - hd.dpm; v.kax = v.kad - hd.ka; }
    obs("playerHero", `${l.acc}:${l.hero}`, b, v);
    for (const y of E) obs("playerVsHero", `${l.acc}>${y.hero}`, b, { gpmd: v.gpmd, wind: v.wind, kad: v.kad, dpmd: v.dpmd, g15d: v.g15d, w: v.w, gpm: l.gpm, k: l.k, d: l.d, a: l.a, epos: y.pos, mypos: l.pos });
  }
}
// comfort angle: player's n-th game on hero (in long window, chronological) -> gpm/win delta vs player's F mean
const seen = new Map(), comfort = {};
for (const g of G) for (const s of [0, 1]) for (const l of g.lines[s]) { const k = `${l.acc}:${l.hero}`, c = (seen.get(k) || 0) + 1; seen.set(k, c); const bin = c <= 1 ? "1st" : c <= 3 ? "2-3" : c <= 9 ? "4-9" : "10+"; const p = pM(0, l.acc), m = sideRaw(g, s); const x = (comfort[bin] ||= { n: 0, gpmd: 0, wind: 0 }); x.n++; x.gpmd += l.gpm - p.gpm; x.wind += m.win - p.win; }

// ------------------------------------------------------------- stability
const mean = (c, k) => (c["n_" + k] ? c[k] / c["n_" + k] : null);
function corr(xs, ys) { const n = xs.length; if (n < 5) return null; const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n; let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; } return { r: r3(sxy / Math.sqrt(sxx * syy)), slope: r3(sxy / sxx), keys: n }; }
function stab(name, k, minN) {
  const o = {};
  for (const [lab, b0, b1] of [["time", 1, 2], ["oddEven", 3, 4], ["recentHalves", 6, 7]]) {
    const xs = [], ys = [];
    for (const [, x] of fam(name)) { const a = x[b0], c = x[b1]; if ((a["n_" + k] || 0) >= minN && (c["n_" + k] || 0) >= minN) { xs.push(mean(a, k)); ys.push(mean(c, k)); } }
    const cr = corr(xs, ys); let agree = 0, nullAgree = 0; xs.forEach((x, i) => { if (Math.sign(x) === Math.sign(ys[i])) agree++; if (Math.sign(x) === Math.sign(ys[(i * 7919 + 13) % ys.length])) nullAgree++; });
    o[lab] = cr ? { ...cr, signAgree: r3(agree / xs.length), nullSignAgree: r3(nullAgree / xs.length) } : { keys: xs.length, note: "too few keys" };
  }
  return o;
}
// pass rule: n>=minN in both time halves, same sign in both, pooled long-window shrunk |effect| ranks
function passing(name, k, minN, kShr, label, extra = () => ({})) {
  const out = [];
  for (const [key, x] of fam(name)) {
    const a = x[1], c = x[2], f = x[0], r = x[5];
    if ((a["n_" + k] || 0) < minN || (c["n_" + k] || 0) < minN) continue;
    const m1 = mean(a, k), m2 = mean(c, k); if (Math.sign(m1) !== Math.sign(m2)) continue;
    const pooled = f[k] / (f["n_" + k] + kShr);
    out.push({ key, label: label(key), n: f.n, nH1: a["n_" + k], nH2: c["n_" + k], H1: r1(m1), H2: r1(m2), shrunk: r1(pooled), recentN: r.n || 0, recentMean: r.n ? r1(mean(r, k)) : null, ...extra(f, r) });
  }
  return out.sort((p, q) => Math.abs(q.shrunk) - Math.abs(p.shrunk));
}
const famSizes = (name, minN) => { let k = 0, kr = 0; for (const [, x] of fam(name)) { if ((x[0].n || 0) >= minN) k++; if ((x[5].n || 0) >= minN) kr++; } return { keysLongNge: k, keysRecentNge: kr, minN }; };

const res = { generated: new Date().toISOString(), script: "scripts/dota2/rc-d3-combos.mjs",
  window: { long: "2025-06-01..2026-11-29", recent: "2026-09-14..2026-11-29", gamesLong: G.length, gamesRecent: recent.length, timeSplit: new Date(tMid * 1000).toISOString().slice(0, 10), recentSplit: new Date(rMid * 1000).toISOString().slice(0, 10), excludedLeagues: excluded },
  dataLimits: { ga: "only 15/30/45-minute team gold lead; no 10-minute value; no per-lane gold", pl8: "8th pl field is last hits (support values like 54 at 45 min), not XPM: XP diff not testable", positions: "inferred by end-of-game GPM rank within team" } };

// position reliability: share of games at a player's modal GPM-rank position (players with >=20 long-window games)
{ let tot = 0, mod = 0, np = 0; for (const [, p] of B[0].player) if (p.n >= 20) { np++; tot += p.n; mod += Math.max(...p.pos); } res.positionReliability = { players: np, modalShare: r3(mod / tot) }; }

res.stability = {};
for (const [name, mets, minN] of [["hero", ["g15a", "wina", "kdm", "tpm", "dur", "swing", "g15"], 40], ["pair", ["g15a", "wina", "kdm", "tpm", "dur", "swing", "g15"], 15], ["counter", ["g15a", "wina", "kdm", "tpm", "dur"], 15],
  ["laneSafeCore", ["g15a", "gpmd", "lhd", "wina"], 8], ["laneMid", ["g15a", "gpmd", "lhd", "wina"], 8], ["laneDuo", ["g15a"], 5],
  ["playerHero", ["gpmd", "gpmx", "wind", "kad", "kax", "dpmd", "dpmx", "g15d"], 5], ["playerVsHero", ["gpmd", "wind", "kad", "dpmd", "g15d"], 8]]) {
  res.stability[name] = { sizes: famSizes(name, minN) }; for (const k of mets) res.stability[name][k] = stab(name, k, minN);
}
// min-sample sweep for the families that matter (time split r for g15a / gpmd)
res.minSampleSweep = {};
for (const [name, k, Ns] of [["pair", "g15a", [10, 20, 30, 50]], ["pair", "tpm", [10, 20, 30, 50]], ["counter", "g15a", [10, 20, 30, 50]], ["laneMid", "gpmd", [5, 10, 20, 30]], ["laneSafeCore", "gpmd", [5, 10, 20, 30]], ["playerHero", "gpmd", [3, 5, 10, 20]], ["playerHero", "gpmx", [3, 5, 10, 20]], ["playerHero", "wind", [3, 5, 10, 20]], ["playerVsHero", "gpmd", [5, 10, 20]]])
  (res.minSampleSweep[`${name}.${k}`] ||= {}), Ns.forEach((n) => (res.minSampleSweep[`${name}.${k}`][n] = stab(name, k, n).time));

const pairLab = (k) => k.split("-").map(hn).join(" + "), ctrLab = (k) => k.split(">").map(hn).join(" vs "), laneLab = (k) => k.split(">").map((x) => { const [h, p] = x.split("@"); return `${hn(+h)} (pos${p})`; }).join(" vs ");
const wr = (f) => ({ games: f.n, winRate: r3(f.w / f.n) });
res.top = {
  combosTempo: passing("pair", "tpm", 20, 20, pairLab).slice(0, 15),
  combosGold15: passing("pair", "g15a", 20, 20, pairLab).slice(0, 15),
  combosDuration: passing("pair", "dur", 20, 20, pairLab).slice(0, 15),
  laneMidGpm: passing("laneMid", "gpmd", 10, 10, laneLab).slice(0, 15),
  laneSafeCoreGpm: passing("laneSafeCore", "gpmd", 10, 10, laneLab).slice(0, 15),
  countersGold15: passing("counter", "g15a", 20, 20, ctrLab).slice(0, 15),
  laneMidLh: passing("laneMid", "lhd", 10, 10, laneLab).slice(0, 15),
  playerHeroGpmVsHeroNorm: passing("playerHero", "gpmx", 8, 8, (k) => { const [a, h] = k.split(":"); return `${pn(+a)} on ${hn(+h)}`; }, (f, r) => ({ ...wr(f), kda: r1((f.k + f.a) / Math.max(1, f.d)), avgGpm: Math.round(f.gpm / f.n), gpmVsOwnAvg: r1(f.gpmd / f.n), recentGames: r.n || 0, recentGpmVsHeroNorm: r.n ? r1(r.gpmx / r.n) : null })).slice(0, 15),
  playerHeroGpm: passing("playerHero", "gpmd", 8, 8, (k) => { const [a, h] = k.split(":"); return `${pn(+a)} on ${hn(+h)}`; }, (f, r) => ({ ...wr(f), kda: r1((f.k + f.a) / Math.max(1, f.d)), avgGpm: Math.round(f.gpm / f.n), recentGames: r.n || 0 })).slice(0, 15),
  playerVsHeroGpm: passing("playerVsHero", "gpmd", 10, 10, (k) => { const [a, h] = k.split(">"); return `${pn(+a)} vs ${hn(+h)}`; }, (f) => ({ ...wr(f), kda: r1((f.k + f.a) / Math.max(1, f.d)) })).slice(0, 15),
};
// null pass rate: same rule with second-half values shuffled across keys (how many would pass by chance)
res.passVsNull = {};
for (const [name, k, minN] of [["pair", "tpm", 20], ["pair", "g15a", 20], ["pair", "dur", 20], ["counter", "g15a", 20], ["laneMid", "gpmd", 10], ["laneSafeCore", "gpmd", 10], ["playerHero", "gpmd", 8], ["playerHero", "gpmx", 8], ["playerHero", "wind", 8], ["laneMid", "lhd", 10], ["playerVsHero", "gpmd", 10]]) {
  const el = []; for (const [, x] of fam(name)) if ((x[1]["n_" + k] || 0) >= minN && (x[2]["n_" + k] || 0) >= minN) el.push([mean(x[1], k), mean(x[2], k)]);
  const pass = el.filter(([a, c]) => Math.sign(a) === Math.sign(c)).length, nul = el.filter(([a], i) => Math.sign(a) === Math.sign(el[(i * 7919 + 13) % el.length][1])).length;
  // "strong" pass: both halves beyond 1 SD of the H1 distribution
  const sd = Math.sqrt(el.reduce((t, [a]) => t + a * a, 0) / Math.max(1, el.length));
  const strong = el.filter(([a, c]) => Math.abs(a) > sd && Math.abs(c) > sd && Math.sign(a) === Math.sign(c)).length, strongNull = el.filter(([a], i) => { const c = el[(i * 7919 + 13) % el.length][1]; return Math.abs(a) > sd && Math.abs(c) > sd && Math.sign(a) === Math.sign(c); }).length;
  res.passVsNull[`${name}.${k}`] = { eligible: el.length, signPass: pass, signPassNull: nul, strongPass: strong, strongPassNull: strongNull };
}
res.comfort = Object.fromEntries(Object.entries(comfort).map(([k, x]) => [k, { n: x.n, gpmDelta: r1(x.gpmd / x.n), winDelta: r3(x.wind / x.n) }]));

// sample sentences (3-month window, raw history, real names)
const S = [];
{ const best = [...fam("playerHero")].filter(([, x]) => (x[5].n || 0) >= 6).map(([k, x]) => [k, x[5]]).sort((a, b) => b[1].n - a[1].n).slice(0, 4);
  for (const [k, f] of best) { const [a, h] = k.split(":"); S.push(`${pn(+a)} on ${hn(+h)} since 14 Sep: ${f.n} games, ${f.w}-${f.n - f.w}, KDA ${r1((f.k + f.a) / Math.max(1, f.d))}, ${Math.round(f.gpm / f.n)} GPM (${f.gpmd >= 0 ? "+" : ""}${Math.round(f.gpmd / f.n)} vs his own average).`); } }
{ const mids = [...fam("playerVsHero")].filter(([k, x]) => (x[5].n || 0) >= 5 && (x[5].mypos / x[5].n) < 2.5 && (x[5].mypos / x[5].n) > 1.5 && (x[5].epos / x[5].n) < 2.5 && (x[5].epos / x[5].n) > 1.5).map(([k, x]) => [k, x[5]]).sort((a, b) => b[1].n - a[1].n).slice(0, 3);
  for (const [k, f] of mids) { const [a, h] = k.split(">"); S.push(`${pn(+a)} (mid) against a mid ${hn(+h)} since 14 Sep: ${f.n} games, ${f.w}-${f.n - f.w}, ${Math.round(f.gpm / f.n)} GPM (${f.gpmd >= 0 ? "+" : ""}${Math.round(f.gpmd / f.n)} vs own avg) - history only, not a predictive edge.`); } }
res.sampleSentences = S;

// hero main-effect top lists for tempo/duration (context)
res.top.heroTempo = passing("hero", "tpm", 40, 40, (k) => hn(+k)).slice(0, 10);
res.top.heroDuration = passing("hero", "dur", 40, 40, (k) => hn(+k)).slice(0, 10);

fs.writeFileSync(path.join(D, "rc-d3-results.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify({ window: res.window, positionReliability: res.positionReliability }, null, 1));
for (const [f, o] of Object.entries(res.stability)) { console.log(`\n## ${f}`, JSON.stringify(o.sizes)); for (const [k, v] of Object.entries(o)) if (k !== "sizes") console.log(` ${k.padEnd(6)} time r=${v.time.r} slope=${v.time.slope} keys=${v.time.keys} agree=${v.time.signAgree}/${v.time.nullSignAgree} | oddEven r=${v.oddEven.r} keys=${v.oddEven.keys} | recent r=${v.recentHalves.r} keys=${v.recentHalves.keys}`); }
for (const [k, v] of Object.entries(res.minSampleSweep)) console.log("sweep", k, Object.entries(v).map(([n, x]) => `n>=${n}: r=${x.r} keys=${x.keys}`).join(" | "));
for (const [k, v] of Object.entries(res.passVsNull)) console.log("passVsNull", k, JSON.stringify(v));
console.log("\ncomfort", JSON.stringify(res.comfort));
