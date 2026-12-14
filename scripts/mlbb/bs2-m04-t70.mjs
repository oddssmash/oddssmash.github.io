// bs2-m04-t70: RED-TEAM of the t70 claim "rule t >= 0.65 hits 74.3% on newer picks" (data/mlbb/t70-portfolio.json).
// Runs scripts/mlbb/bs2-m04-t70core.mjs (verbatim copy of the t70 pick pipeline) under split variants and attacks the claim:
// forking paths (which threshold was pre-registered), calibration-vs-skill, cluster bootstrap by series (fixed seed),
// month / market / scope / league stability, leave-one-league-out, alternative windows and cut fractions, BetBoom RoL fix off.
// Writes data/mlbb/bs2-m04-t70.json. Run: node scripts/mlbb/bs2-m04-t70.mjs
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const MD = path.join(HERE, "..", "..", "data", "mlbb");
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const run = (env) => JSON.parse(execFileSync(process.execPath, [path.join(HERE, "bs2-m04-t70core.mjs")], { env: { ...process.env, ...env }, maxBuffer: 1 << 28 }).toString());
const hr = (ps) => (ps.length ? r3(ps.reduce((s, p) => s + p.hit, 0) / ps.length) : null);
const st = (ps) => (ps.length ? r3(ps.reduce((s, p) => s + p.pf, 0) / ps.length) : null);
function boot(ps, N = 4000, seed0 = 4242) { const g = new Map(); for (const p of ps) (g.get(p.id) || g.set(p.id, []).get(p.id)).push(p.hit); const cl = [...g.values()]; let seed = seed0; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); const v = [];
  for (let k = 0; k < N; k++) { let h = 0, n = 0; for (let i = 0; i < cl.length; i++) { const c = cl[Math.floor(rnd() * cl.length)]; h += c.reduce((s, x) => s + x, 0); n += c.length; } v.push(h / n); } v.sort((a, b) => a - b);
  return { series: cl.length, ci95: [r3(v[Math.floor(N * 0.025)]), r3(v[Math.floor(N * 0.975)])], pBelow70: r3(v.filter((x) => x < 0.7).length / N), designEffect: r3((() => { const n = ps.length, p = ps.reduce((s, x) => s + x.hit, 0) / n; const varB = v.reduce((s, x) => s + (x - p) ** 2, 0) / N; return varB / (p * (1 - p) / n); })()) }; }
const summ = (ps) => ({ n: ps.length, hit: hr(ps), stated: st(ps), gap: r3(hr(ps) - st(ps)) });
const at = (ps, t) => ps.filter((p) => p.pf >= t);
const group = (ps, f) => { const o = {}; for (const p of ps) (o[f(p)] ||= []).push(p); return Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, summ(v)])); };

const B = run({ WSTART: "2026-09-14", CUTFRAC: "0.6" });
const N65 = at(B.NEW, 0.65), O65 = at(B.OLD, 0.65);
// 1. reproduce + forking paths
const grid = []; for (let t = 0.55; t <= 0.9 + 1e-9; t += 0.005) { const o = at(B.OLD, t), n = at(B.NEW, t); grid.push({ t: r3(t), oldN: o.length, oldHit: hr(o), newN: n.length, newHit: hr(n) }); }
const targetFor65 = [0.7, 0.72, 0.74, 0.76, 0.78].map((tg) => ({ olderTarget: tg, t: grid.filter((g) => g.oldN >= 30 && g.oldHit >= tg).sort((a, b) => b.oldN - a.oldN)[0]?.t }));
const prereg = { targetOlder: 0.72, ruleT: B.rule.t, ruleK: B.rule.k, newer: summ(B.NEW.filter((p) => p.pf >= B.rule.t && p.ag >= B.rule.k)) };
const bestNewerN200 = grid.filter((g) => g.newN >= 200).sort((a, b) => b.newHit - a.newHit)[0];
const forking = { claimed: { t: 0.65, older: summ(O65), newer: summ(N65) }, preRegisteredRule: prereg, olderTargetNeededFor: targetFor65, bestThresholdOnNewer_n200: bestNewerN200, gridSize: grid.length,
  note: "t70-portfolio.mjs pre-registers TARGET_OLD 0.72 (rule t 0.595); 0.645/0.65 appear only as hand-added points in thresholdOnlyCurve" };
// 2. calibration vs skill + clustering
const cluster = { t65newer: boot(N65), t65older: boot(O65), picksPerSeries: r3(N65.length / new Set(N65.map((p) => p.id)).size) };
// 3. stability inside the newer period
const stability = { byMonth: group(N65, (p) => p.d.slice(0, 7)), byMarket: group(N65, (p) => p.mk), byScope: group(N65, (p) => p.sc), byLeague: Object.fromEntries(Object.entries(group(N65, (p) => p.lg)).filter(([, v]) => v.n >= 15)),
  leaveOneLeagueOut: (() => { const L = [...new Set(N65.map((p) => p.lg))]; const xs = L.map((l) => ({ l, ...summ(N65.filter((p) => p.lg !== l)) })); return { min: xs.reduce((a, b) => (b.hit < a.hit ? b : a)), max: xs.reduce((a, b) => (b.hit > a.hit ? b : a)) }; })(),
  dropTop2Leagues: (() => { const c = Object.entries(group(N65, (p) => p.lg)).sort((a, b) => b[1].n * b[1].hit - a[1].n * a[1].hit).slice(0, 2).map((x) => x[0]); return { dropped: c, ...summ(N65.filter((p) => !c.includes(p.lg))) }; })() };
// 4. permutation null: shuffle pf among NEW picks within market (fixed seed) -> hit of the >= 0.65 set (is the ranking informative at all?)
let seed = 99; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const permHits = []; for (let k = 0; k < 2000; k++) { const byMk = {}; for (const p of B.NEW) (byMk[p.mk] ||= []).push(p); let h = 0, n = 0; for (const xs of Object.values(byMk)) { const pf = xs.map((x) => x.pf); for (let i = pf.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pf[i], pf[j]] = [pf[j], pf[i]]; } xs.forEach((x, i) => { if (pf[i] >= 0.65) { n++; h += x.hit; } }); } permHits.push(h / n); }
permHits.sort((a, b) => a - b);
const permutation = { method: "shuffle calibrated chance within market among all newer candidate picks, 2000 draws, seed 99", nullMedian: r3(permHits[1000]), null99: r3(permHits[1980]), observed: hr(N65), pPerm: r3((permHits.filter((x) => x >= hr(N65)).length + 1) / 2001) };
// 5. split variants (window start x cut fraction) + RoL fix off
const variants = [];
for (const ws of ["2026-08-14", "2026-09-14", "2026-10-14"]) for (const cf of ["0.5", "0.6", "0.7"]) {
  const R = ws === "2026-09-14" && cf === "0.6" ? B : run({ WSTART: ws, CUTFRAC: cf }); const n65 = at(R.NEW, 0.65);
  variants.push({ wstart: ws, cutFrac: +cf, cut: R.cut, t65newer: summ(n65), t65newerCI: boot(n65).ci95, preRegRule: { t: R.rule.t, k: R.rule.k, newer: summ(R.NEW.filter((p) => p.pf >= R.rule.t && p.ag >= R.rule.k)) } });
}
const rolOff = run({ WSTART: "2026-09-14", CUTFRAC: "0.6", ROL: "league" });
const rol = { fixOn: { t65newer: summ(N65), allNewer: summ(B.NEW), rolPicksT65: summ(N65.filter((p) => p.lg === "BetBoom RoL")) }, fixOff: { tuned: rolOff.tuned, t65newer: summ(at(rolOff.NEW, 0.65)), allNewer: summ(rolOff.NEW), rolPicksT65: summ(at(rolOff.NEW, 0.65).filter((p) => p.lg === "BetBoom RoL")) } };
const OUT = { generated: "bs2-m04-t70 " + new Date().toISOString(), command: "node scripts/mlbb/bs2-m04-t70.mjs", base: { wstart: B.wstart, cut: B.cut, tuned: B.tuned, candidates: { older: B.OLD.length, newer: B.NEW.length } }, forking, cluster, stability, permutation, variants, rol, grid };
fs.writeFileSync(path.join(MD, "bs2-m04-t70.json"), JSON.stringify(OUT, null, 1));
console.log(JSON.stringify({ ...OUT, grid: undefined }, null, 1));
