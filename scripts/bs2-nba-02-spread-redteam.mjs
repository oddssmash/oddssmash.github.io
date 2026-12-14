// bs2-nba-02-spread-redteam.mjs — brainstormer 2 (SPREAD), red-team lens + "Doctor Strange" full-grid selection.
// Inputs are frozen snapshots (G:/claude-work/oddssmash/bs2/*), fetched 2026-12-14 from https://oddssmash.github.io/nba/data/
// (odds.json, mainline-log.json, pretip.json saved as pretip-site.json) plus pub/nba-results.json (same bytes as site results.json).
// Sportsbook closing spreads only decide which line is graded and may filter picks; our margin comes from the frozen pre-tip
// projection (pretip.json, frozen before tip). Writes data/bs2-nba-02-spread-redteam.json. Fixed seed. Run:
//   node scripts/bs2-nba-02-spread-redteam.mjs
import fs from 'node:fs';
import crypto from 'node:crypto';

const ROOT = 'E:/C-drive-relocated/Codex-projects-2026-11-05/nba-analyzer';
const SNAP = 'G:/claude-work/oddssmash/bs2';
const FILES = { odds: `${SNAP}/odds.json`, pretip: `${SNAP}/pretip-site.json`, results: `${SNAP}/nba-results.json`, log: `${SNAP}/nba-mainline-log.json` };
const raw = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, fs.readFileSync(f)]));
const J = Object.fromEntries(Object.entries(raw).map(([k, b]) => [k, JSON.parse(b.toString('utf8'))]));
const sha = Object.fromEntries(Object.entries(raw).map(([k, b]) => [k, crypto.createHash('sha256').update(b).digest('hex').slice(0, 16)]));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const SEED = 20261214;
const rng = (s) => () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const BE = 110 / 210; // break-even at -110

// ---------- stats ----------
const wilson = (h, n, z = 1.96) => { if (!n) return [null, null]; const p = h / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((c - m) / d), r3((c + m) / d)]; };
const lgam = (x) => { const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5]; let y = x, t = x + 5.5; t -= (x + 0.5) * Math.log(t); let s = 1.000000000190015; for (const q of c) s += q / ++y; return -t + Math.log(2.5066282746310005 * s / x); };
const binomUpper = (h, n, p) => { let s = 0; for (let k = h; k <= n; k++) s += Math.exp(lgam(n + 1) - lgam(k + 1) - lgam(n - k + 1) + k * Math.log(p) + (n - k) * Math.log(1 - p)); return Math.min(1, s); };
const units = (rows) => rows.reduce((s, r) => s + (r.hit ? r.win : -1), 0);
const rec = (rows) => { const n = rows.length, h = rows.filter((r) => r.hit).length; return { n, hit: h, rate: n ? r3(h / n) : null, ci95: wilson(h, n), units: r3(units(rows)), roi: n ? r3(units(rows) / n) : null, pBeatBE: n ? r3(binomUpper(h, n, BE)) : null }; };
const ols = (xs, ys) => { const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n; let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; } const b = sxy / sxx, a = my - b * mx; let e = 0; for (let i = 0; i < n; i++) e += (ys[i] - a - b * xs[i]) ** 2; return { n, slope: r3(b), slopeSE: r3(Math.sqrt(e / (n - 2) / sxx)), intercept: r3(a) }; };
const holm = (ps) => { const idx = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]); const out = Array(ps.length); let run = 0; idx.forEach(([p, i], k) => { run = Math.max(run, Math.min(1, p * (ps.length - k))); out[i] = r3(run); }); return out; };

// ---------- build the season sample: every game with a closing spread, a frozen pre-tip projection and a final ----------
const C = J.odds.closing, P = Array.isArray(J.pretip.games) ? Object.fromEntries(J.pretip.games.map((x) => [String(x.id), x])) : J.pretip.games;
const RES = new Map(J.results.filter((r) => /^2026-27/.test(r.phase)).map((r) => [String(r.id), r]));
const etDay = (d) => new Date(Date.parse(d) - 5 * 3600e3).toISOString().slice(0, 10);
const dayN = (d) => Math.round(Date.parse(etDay(d)) / 86400e3);
// schedule for rest (regular season + preseason, every game, line or not)
const teamDays = {};
for (const r of RES.values()) for (const t of [r.home, r.away]) (teamDays[t] ||= []).push(dayN(r.date));
for (const t in teamDays) teamDays[t] = [...new Set(teamDays[t])].sort((a, b) => a - b);
const restOf = (t, d) => { const a = teamDays[t] || [], i = a.indexOf(d); return i > 0 ? Math.min(a[i] - a[i - 1], 4) : null; };
const oddsWin = (o) => (o == null ? 100 / 110 : o > 0 ? o / 100 : 100 / -o);

const all = []; const drop = { noSpread: 0, noFinal: 0, noPretip: 0, frozenAfterTip: 0, push: 0 };
for (const [id, c] of Object.entries(C)) {
  if (!Number.isFinite(c.spreadHome)) { drop.noSpread++; continue; }
  const r = RES.get(id), pt = P[id];
  const act = r?.act || pt?.act; if (!act || act.hs == null) { drop.noFinal++; continue; }
  const margin = act.hs - act.as; const coverRes = margin + c.spreadHome; // >0 home covers
  const base = { id, date: c.date, home: String(c.home), away: String(c.away), spreadHome: c.spreadHome, bookM: -c.spreadHome, margin, coverRes,
    oddsHome: c.spreadOddsHome, oddsAway: c.spreadOddsAway, day: dayN(c.date) };
  base.homeRest = restOf(base.home, base.day); base.awayRest = restOf(base.away, base.day);
  if (!pt) { drop.noPretip++; all.push({ ...base, ours: null }); continue; }
  if (Date.parse(pt.frozen) >= Date.parse(c.date)) { drop.frozenAfterTip++; continue; }
  all.push({ ...base, ours: pt.hs - pt.as, version: pt.version, frozenLeadH: r3((Date.parse(c.date) - Date.parse(pt.frozen)) / 3600e3) });
}
all.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

// ---------- team ATS history (all closing games, regardless of projection) for last-N form; strictly earlier days only ----------
const atsHist = {}; // team -> [{day, cov}]
for (const g of all) { if (g.coverRes === 0) continue; (atsHist[g.home] ||= []).push({ day: g.day, cov: g.coverRes > 0 }); (atsHist[g.away] ||= []).push({ day: g.day, cov: g.coverRes < 0 }); }
const atsForm = (t, day, N) => { const h = (atsHist[t] || []).filter((x) => x.day < day).slice(-N); return h.length >= Math.min(N, 5) ? { n: h.length, rate: h.filter((x) => x.cov).length / h.length } : null; };

// ---------- grading a variant ----------
// k scales our margin (de-compression), side = home if k*ours > bookM. Filters use only pre-game info.
const grade = (g, k) => {
  const m = k * g.ours; if (m === g.bookM || g.coverRes === 0) return null;
  const pickHome = m > g.bookM; const hit = pickHome ? g.coverRes > 0 : g.coverRes < 0;
  const line = pickHome ? g.spreadHome : -g.spreadHome; // picked team's line
  return { pickHome, hit, dog: line > 0, line, gap: Math.abs(m - g.bookM), gapRaw: Math.abs(g.ours - g.bookM), win: oddsWin(pickHome ? g.oddsHome : g.oddsAway),
    pickRest: pickHome ? g.homeRest : g.awayRest, oppRest: pickHome ? g.awayRest : g.homeRest, pickT: pickHome ? g.home : g.away, oppT: pickHome ? g.away : g.home, g };
};
const S = all.filter((g) => g.ours != null);
const half = Math.floor(S.length / 2);
const OLD = S.slice(0, half), NEW = S.slice(half);
const splitDate = NEW[0].date;
// sanity vs the published graded log
const LOGG = new Map(J.log.games.filter((g) => g.spread && g.spread.status).map((g) => [String(g.game), g]));
let logMatch = 0, logMis = []; for (const g of S) { const L = LOGG.get(g.id); if (!L || L.spread.status === 'push') continue; const x = grade(g, 1); if (!x) continue; (x.hit === (L.spread.status === 'hit') && (x.pickHome === (String(L.spread.pick) === g.home)) ? logMatch++ : logMis.push(g.id)); }

// ---------- variant grid (Doctor Strange): k x gap x side x lineSize x rest x form ----------
const KS = [0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.575, 1.8, 2.2];
const GAPS = [0, 1, 2, 3, 4, 5, 6];
const SIDES = ['all', 'dogOnly', 'favOnly'];
const LINES = ['any', 'abs<10', 'abs>=6', 'abs<6'];
const RESTS = ['any', 'skipPickB2B', 'pickRestGE'];
const FORMS = ['none', ...[5, 10, 15, 20, 30, 50].flatMap((N) => [`ats${N}:pick>=opp`, `ats${N}:pick<opp`])];
const lineOk = (x, L) => L === 'any' || (L === 'abs<10' ? Math.abs(x.line) < 10 : L === 'abs>=6' ? Math.abs(x.line) >= 6 : Math.abs(x.line) < 6);
const restOk = (x, R) => R === 'any' || (R === 'skipPickB2B' ? x.pickRest !== 1 : x.pickRest != null && x.oppRest != null && x.pickRest >= x.oppRest);
const formCache = new Map();
const formOk = (x, F) => { if (F === 'none') return true; const [a, b] = F.split(':'); const N = +a.slice(3); const key = x.g.id + x.pickT + N; let v = formCache.get(key);
  if (v === undefined) { const p = atsForm(x.pickT, x.g.day, N), o = atsForm(x.oppT, x.g.day, N); v = p && o ? p.rate - o.rate : null; formCache.set(key, v); }
  if (v == null) return false; return b === 'pick>=opp' ? v >= 0 : v < 0; };
const variants = [];
for (const k of KS) for (const gp of GAPS) for (const sd of SIDES) for (const L of LINES) for (const R of RESTS) for (const F of FORMS) variants.push({ k, gap: gp, side: sd, line: L, rest: R, form: F });
const pre = (set, k) => set.map((g) => grade(g, k)).filter(Boolean);
const applyV = (graded, v) => graded.filter((x) => x.gap >= v.gap && (v.side === 'all' || (v.side === 'dogOnly' ? x.dog : !x.dog)) && lineOk(x, v.line) && restOk(x, v.rest) && formOk(x, v.form));
const MINN = 20;
const scoreSet = (OLDg, NEWg, withNewer) => variants.map((v) => { const o = applyV(OLDg[v.k], v); const h = o.filter((x) => x.hit).length; const res = { v, oldN: o.length, oldHit: h, lb: o.length >= MINN ? wilson(h, o.length)[0] : -1 };
  if (withNewer) res.newer = rec(applyV(NEWg[v.k], v)), res.older = rec(o); return res; });
const gradedBy = (set) => Object.fromEntries(KS.map((k) => [k, pre(set, k)]));
const OLDg = gradedBy(OLD), NEWg = gradedBy(NEW);
const scored = scoreSet(OLDg, NEWg, true);
const vname = (v) => `k=${v.k} gap>=${v.gap} ${v.side} line:${v.line} rest:${v.rest} form:${v.form}`;
const ranked = scored.filter((s) => s.lb >= 0).sort((a, b) => b.lb - a.lb || b.oldN - a.oldN);
const baselineV = scored.find((s) => s.v.k === 1 && s.v.gap === 0 && s.v.side === 'all' && s.v.line === 'any' && s.v.rest === 'any' && s.v.form === 'none');
const top = ranked.slice(0, 4).map((s) => ({ variant: vname(s.v), olderWilsonLB: s.lb, older: s.older, newer: s.newer }));

// selection-adjusted null: replace every cover outcome with a fair coin (seeded), rerun the whole older-only selection.
// Gives how high the best older Wilson LB gets with zero signal, and how the chosen variant then does on newer.
const NPERM = 100; const R1 = rng(SEED); const nullBestLB = [], nullNewRate = [];
for (let it = 0; it < NPERM; it++) {
  const flip = new Map(S.map((g) => [g.id, R1() < 0.5 ? 1 : -1]));
  const mk = (set) => set.map((g) => ({ ...g, coverRes: g.coverRes === 0 ? 0 : flip.get(g.id) * Math.abs(g.coverRes) }));
  const O2 = gradedBy(mk(OLD)), N2 = gradedBy(mk(NEW));
  formCache.clear(); // form uses real ATS history (pre-game info); keep it real, but cache keys are per-game so clearing is only hygiene
  const sc = scoreSet(O2, N2, false).filter((s) => s.lb >= 0).sort((a, b) => b.lb - a.lb || b.oldN - a.oldN)[0];
  nullBestLB.push(sc.lb); const nn = applyV(N2[sc.v.k], sc.v); nullNewRate.push(nn.length ? nn.filter((x) => x.hit).length / nn.length : null);
}
formCache.clear();
const q = (a, p) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return r3(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };

// ---------- red-team the verified claims ----------
const allG = pre(S, 1);
const permDiff = (rows, inA, iters, seed) => { // two-sided permutation p for hit-rate difference A vs not-A
  const R = rng(seed); const hits = rows.map((x) => x.hit); const a = rows.map(inA); const nA = a.filter(Boolean).length; if (!nA || nA === rows.length) return null;
  const d0 = Math.abs(hits.filter((h, i) => h && a[i]).length / nA - hits.filter((h, i) => h && !a[i]).length / (rows.length - nA)); let ge = 0; const h2 = hits.slice();
  for (let it = 0; it < iters; it++) { for (let i = h2.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [h2[i], h2[j]] = [h2[j], h2[i]]; }
    const d = Math.abs(h2.filter((h, i) => h && a[i]).length / nA - h2.filter((h, i) => h && !a[i]).length / (rows.length - nA)); if (d >= d0 - 1e-12) ge++; }
  return r3((ge + 1) / (iters + 1)); };
const maxTPerm = (rows, iters, seed) => { // gap threshold searched over 1..6: max-statistic permutation p
  const R = rng(seed); const stat = (h) => Math.max(...[1, 2, 3, 4, 5, 6].map((t) => { const A = rows.map((x, i) => [x.gapRaw >= t, h[i]]); const a = A.filter((z) => z[0]), b = A.filter((z) => !z[0]); return a.length >= 8 && b.length >= 8 ? a.filter((z) => z[1]).length / a.length - b.filter((z) => z[1]).length / b.length : -1; }));
  const h0 = rows.map((x) => x.hit); const s0 = stat(h0); let ge = 0; const h2 = h0.slice();
  for (let it = 0; it < iters; it++) { for (let i = h2.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [h2[i], h2[j]] = [h2[j], h2[i]]; } if (stat(h2) >= s0 - 1e-12) ge++; }
  return { stat: r3(s0), p: r3((ge + 1) / (iters + 1)) }; };
const folds = (rows, f) => { const n = rows.length, out = []; for (let i = 0; i < 4; i++) { const part = rows.slice(Math.floor(i * n / 4), Math.floor((i + 1) * n / 4)); out.push({ from: part[0]?.g.date.slice(0, 10), ...rec(part.filter(f)) }); } return out; };
const inLog = (x) => LOGG.has(x.g.id);
const claims = {
  C1_layingPoints_bad: { log: rec(allG.filter((x) => inLog(x) && !x.dog)), logDog: rec(allG.filter((x) => inLog(x) && x.dog)), notInLog_fav: rec(allG.filter((x) => !inLog(x) && !x.dog)), notInLog_dog: rec(allG.filter((x) => !inLog(x) && x.dog)),
    season_fav: rec(allG.filter((x) => !x.dog)), season_dog: rec(allG.filter((x) => x.dog)), permP_favVsDog_season: permDiff(allG, (x) => !x.dog, 5000, SEED + 1), folds_fav: folds(allG, (x) => !x.dog), folds_dog: folds(allG, (x) => x.dog) },
  C2_gapGE3: { season_ge3: rec(allG.filter((x) => x.gapRaw >= 3)), season_lt3: rec(allG.filter((x) => x.gapRaw < 3)), notInLog_ge3: rec(allG.filter((x) => !inLog(x) && x.gapRaw >= 3)), notInLog_lt3: rec(allG.filter((x) => !inLog(x) && x.gapRaw < 3)),
    permP_ge3VsLt3: permDiff(allG, (x) => x.gapRaw >= 3, 5000, SEED + 2), thresholdSearchMaxStat: maxTPerm(allG, 2000, SEED + 3), folds_ge3: folds(allG, (x) => x.gapRaw >= 3), folds_lt3: folds(allG, (x) => x.gapRaw < 3),
    gapLtMinus2: rec(allG.filter((x) => x.gapRaw < 2)) },
  C3_compression: { oursOnBook: ols(S.map((g) => g.bookM), S.map((g) => g.ours)), actualOnOurs: ols(S.map((g) => g.ours), S.map((g) => g.margin)), actualOnBook: ols(S.map((g) => g.bookM), S.map((g) => g.margin)),
    residOnGap_actualMinusBook_on_oursMinusBook: ols(S.map((g) => g.ours - g.bookM), S.map((g) => g.margin - g.bookM)),
    byK_season: Object.fromEntries(KS.map((k) => [k, rec(pre(S, k))])),
    flippedVsK1: Object.fromEntries(KS.filter((k) => k !== 1).map((k) => { const fl = (set) => set.map((g) => [grade(g, 1), grade(g, k)]).filter(([a, b]) => a && b && a.pickHome !== b.pickHome).map(([, b]) => b); return [k, { older: rec(fl(OLD)), newer: rec(fl(NEW)), flippedToDogShare: r3(fl(S).filter((x) => x.dog).length / Math.max(1, fl(S).length)) }]; })),
    dogBiasCheck_k1_lineAbs6plus: { older: rec(OLDg[1].filter((x) => Math.abs(x.line) >= 6 && x.dog)), newer: rec(NEWg[1].filter((x) => Math.abs(x.line) >= 6 && x.dog)) },
    alwaysDog: { older: rec(OLD.filter((g) => g.coverRes !== 0 && g.spreadHome !== 0).map((g) => { const home = g.spreadHome > 0; return { hit: home ? g.coverRes > 0 : g.coverRes < 0, win: oddsWin(home ? g.oddsHome : g.oddsAway) }; })), newer: rec(NEW.filter((g) => g.coverRes !== 0 && g.spreadHome !== 0).map((g) => { const home = g.spreadHome > 0; return { hit: home ? g.coverRes > 0 : g.coverRes < 0, win: oddsWin(home ? g.oddsHome : g.oddsAway) }; })) },
    alwaysDog_absLine6plus: { older: rec(OLD.filter((g) => g.coverRes !== 0 && Math.abs(g.spreadHome) >= 6).map((g) => { const home = g.spreadHome > 0; return { hit: home ? g.coverRes > 0 : g.coverRes < 0, win: oddsWin(home ? g.oddsHome : g.oddsAway) }; })), newer: rec(NEW.filter((g) => g.coverRes !== 0 && Math.abs(g.spreadHome) >= 6).map((g) => { const home = g.spreadHome > 0; return { hit: home ? g.coverRes > 0 : g.coverRes < 0, win: oddsWin(home ? g.oddsHome : g.oddsAway) }; })) }, byK_older: Object.fromEntries(KS.map((k) => [k, rec(OLDg[k])])), byK_newer: Object.fromEntries(KS.map((k) => [k, rec(NEWg[k])])) },
  C4_blowouts: { note: 'final margin is known only after the game: any "blowout" split is look-ahead. Pre-game proxies below.',
    expost_finalAbs15plus: rec(allG.filter((x) => Math.abs(x.g.margin) >= 15)), expost_finalAbsLt15: rec(allG.filter((x) => Math.abs(x.g.margin) < 15)),
    pregame_absLine10plus: rec(allG.filter((x) => Math.abs(x.line) >= 10)), pregame_absLineLt10: rec(allG.filter((x) => Math.abs(x.line) < 10)), permP_absLine10: permDiff(allG, (x) => Math.abs(x.line) >= 10, 5000, SEED + 4),
    pregame_absOurs10plus: rec(allG.filter((x) => Math.abs(x.g.ours) >= 10)) },
  C5_rest: { pickB2B: rec(allG.filter((x) => x.pickRest === 1)), pickNotB2B: rec(allG.filter((x) => x.pickRest != null && x.pickRest !== 1)), pickMoreRest: rec(allG.filter((x) => x.pickRest > x.oppRest)), pickLessRest: rec(allG.filter((x) => x.pickRest < x.oppRest)), permP_pickB2B: permDiff(allG.filter((x) => x.pickRest != null), (x) => x.pickRest === 1, 5000, SEED + 5) },
  C6_atsForm: Object.fromEntries([5, 10, 15, 20, 30, 50].map((N) => { const rows = allG.map((x) => { const p = atsForm(x.pickT, x.g.day, N), o = atsForm(x.oppT, x.g.day, N); return p && o ? { ...x, d: p.rate - o.rate, nHist: Math.min(p.n, o.n) } : null; }).filter(Boolean);
    return [`N${N}`, { n: rows.length, medianHistory: q(rows.map((r) => r.nHist), 0.5), maxHistory: Math.max(0, ...rows.map((r) => r.nHist)), pickFormBetter: rec(rows.filter((r) => r.d >= 0)), pickFormWorse: rec(rows.filter((r) => r.d < 0)), permP: rows.length > 20 ? permDiff(rows, (r) => r.d >= 0, 3000, SEED + 10 + N) : null }]; })),
};
// teams' own ATS form predicting the team's own cover (independent of our pick): home cover rate by home-form minus away-form
const pList = [['C1 fav vs dog', claims.C1_layingPoints_bad.permP_favVsDog_season], ['C2 gap>=3 vs <3', claims.C2_gapGE3.permP_ge3VsLt3], ['C2 threshold search', claims.C2_gapGE3.thresholdSearchMaxStat.p], ['C4 |line|>=10', claims.C4_blowouts.permP_absLine10], ['C5 pick B2B', claims.C5_rest.permP_pickB2B],
  ...Object.entries(claims.C6_atsForm).map(([k, v]) => [`C6 ${k}`, v.permP])].filter(([, p]) => p != null);
const holmP = holm(pList.map(([, p]) => p));

const out = {
  generated: new Date().toISOString(), seed: SEED, inputs: FILES, sha256_16: sha,
  sample: { gamesWithClosingSpread: Object.values(C).filter((c) => Number.isFinite(c.spreadHome)).length, withFrozenProjection: S.length, dropped: drop, first: S[0].date, last: S.at(-1).date,
    pretipVersions: S.reduce((o, g) => ((o[g.version] = (o[g.version] || 0) + 1), o), {}), frozenLeadHours_min: Math.min(...S.map((g) => g.frozenLeadH)), frozenLeadHours_median: q(S.map((g) => g.frozenLeadH), 0.5),
    split: { olderN: OLD.length, newerN: NEW.length, newerFrom: splitDate }, logCrossCheck: { matched: logMatch, mismatched: logMis } },
  baseline: { season: rec(allG), older: baselineV.older, newer: baselineV.newer },
  claims, multipleTesting: { tests: pList.map(([n, p], i) => ({ test: n, p, holm: holmP[i] })) },
  doctorStrange: { nVariants: variants.length, minOlderN: MINN, criterion: 'max Wilson 95% lower bound of older hit rate (older only); newer shown only for confirmation',
    best: top[0], runnersUp: top.slice(1), baselineNewer: baselineV.newer,
    selectionNull: { perms: NPERM, method: 'cover outcomes replaced by seeded fair coins, full older-only selection rerun', bestOlderLB_median: q(nullBestLB, 0.5), bestOlderLB_p95: q(nullBestLB, 0.95), realBestOlderLB: top[0]?.olderWilsonLB,
      realLBexceedsNullShare: r3(nullBestLB.filter((x) => x >= top[0].olderWilsonLB).length / NPERM), nullChosenNewerRate_median: q(nullNewRate, 0.5), nullChosenNewerRate_p95: q(nullNewRate, 0.95) },
    simpleRulesOlderToNewer: ['k=1 gap>=0 all', 'k=1 gap>=3 all', 'k=1 gap>=0 dogOnly', 'k=1 gap>=3 dogOnly', 'k=1.575 gap>=0 all'].map((nm) => { const [kk, gg, sd] = nm.split(' '); const s = scored.find((x) => x.v.k === +kk.slice(2) && x.v.gap === +gg.slice(5) && x.v.side === sd && x.v.line === 'any' && x.v.rest === 'any' && x.v.form === 'none');
      return { rule: nm, older: s.older, newer: s.newer }; }) },
};
fs.writeFileSync(`${ROOT}/data/bs2-nba-02-spread-redteam.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ sample: out.sample, baseline: out.baseline, best: out.doctorStrange.best, runnersUp: out.doctorStrange.runnersUp, selectionNull: out.doctorStrange.selectionNull, mt: out.multipleTesting }, null, 1));
