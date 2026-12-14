// bs2r2-m10-tests: round 2, error-analyst lens. Tests the open decisions on the final-rules replay (bs2r2-m10-core.mjs =
// bs2-m10-core.mjs with replay exported; newest published series injected). CHOOSE on series before CUT (2026-10-16,
// includes M7 Jan-2026 and MSC Jul-2026); CONFIRM on mid (CUT..2026-11-11) and fresh (after 2026-11-11) only.
// Writes only data/mlbb/bs2r2-m10-tests.json. Run: node scripts/mlbb/bs2r2-m10-tests.mjs  (run bs2-m10-reverse.mjs first)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "..", "..");
process.env.MLBB_OUT = "G:/claude-work/oddssmash/bs2r2-m10-out"; fs.mkdirSync(process.env.MLBB_OUT, { recursive: true });
process.env.MLBB_CUT = process.env.MLBB_CUT || "2026-10-16T05:00:00.000Z";
const M = await import(pathToFileURL(path.join(HERE, "bs2r2-m10-core.mjs")).href);
const { replay, R, P, CUT, ALLG, DSHADOW, BANDW, seriesShaped, SWEEP_SIG, series, lg, logit } = M;
const LOCAL_END = "2026-11-11T16:30:00.000Z", r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000), r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000);
const split = (d) => (d < CUT ? "choose" : d <= LOCAL_END ? "mid" : "fresh");
const LINE = { 3: 2.5, 5: 4.5, 7: 5.5 }, MAIN = new Set(["PH", "ID", "MY"]);
function widenD(p, d) { const f = Math.max(p, 1 - p), w = f < 0.55 ? (f - 0.5) / 0.05 : f <= 0.6 ? 1 : f < 0.7 ? (0.7 - f) / 0.1 : 0, f2 = f + d * Math.max(0, w); return p >= 0.5 ? f2 : 1 - f2; }
// V: { intl: favourite scale on intl games, bo7: scale on Bo7, bonus: PH/ID/MY logit bonus in cross games, d: widening,
//      tCross: threshold for cross-region picks, tTot: threshold for total maps }
function grade(log, V) {
  const acc = {}; const S = (k) => (acc[k] ||= { picks: 0, hits: 0, crossPicks: 0, crossHits: 0, sb: 0, sn: 0, cb: 0, cn: 0, said: 0 });
  for (const x of log) { const m = x.m; if (!x.warm || m.score[0] === m.score[1] || m.date < "2024-01-01") continue;
    let L = logit(Math.min(0.999, Math.max(0.001, x.pg)));
    if (x.cross && V.bonus) L += V.bonus * ((MAIN.has(x.regA) ? 1 : 0) - (MAIN.has(x.regB) ? 1 : 0));
    if (m.kind === "intl") L *= V.intl ?? 1; if (m.bo === 7) L *= V.bo7 ?? 1;
    const pg = lg(L), aWon = m.score[0] > m.score[1], won = aWon ? 1 : 0, s = S(split(m.date));
    const pS = widenD(series(pg, m.bo).win, V.d ?? BANDW.d);
    s.sb += (pS - won) ** 2; s.sn++; if (x.cross) { s.cb += (pS - won) ** 2; s.cn++; }
    const cand = [{ mk: "SW", p: Math.max(pS, 1 - pS), hit: (pS >= 0.5) === aWon }];
    const g1 = m.games.find((g) => g.n === 1); if (g1 && (g1.w === 1 || g1.w === 2)) cand.push({ mk: "G1", p: Math.max(pg, 1 - pg), hit: (pg >= 0.5) === (g1.w === 1) });
    if (m.bo >= 3) { const sc = seriesShaped(pg, m.bo, SWEEP_SIG[m.bo] || 0).scores, Ln = LINE[m.bo], over = Object.entries(sc).filter(([k]) => k.split("-").reduce((a, b) => +a + +b, 0) > Ln).reduce((a, [, v]) => a + v, 0); cand.push({ mk: "TOT", p: Math.max(over, 1 - over), hit: (over >= 0.5) === (m.score[0] + m.score[1] > Ln) }); }
    for (const c of cand) { const t = Math.max(0.65, x.cross ? V.tCross ?? 0.65 : 0.65, c.mk === "TOT" ? V.tTot ?? 0.65 : 0.65); if (c.p < t) continue; s.picks++; s.said += c.p; if (c.hit) s.hits++; if (x.cross) { s.crossPicks++; if (c.hit) s.crossHits++; } } }
  const out = {}; for (const [k, s] of Object.entries(acc)) out[k] = { picks: s.picks, hitRate: r3(s.hits / s.picks), said: r3(s.said / s.picks), crossPicks: s.crossPicks, crossHitRate: s.crossPicks ? r3(s.crossHits / s.crossPicks) : null, seriesBrier: r4(s.sb / s.sn), crossBrier: s.cn ? r4(s.cb / s.cn) : null, nCross: s.cn };
  return out;
}
const res = {};
// 1. cross-region pull cx (full replay per value)
const LOGS = {}; for (const cx of [0.1, 0.3, 0.5, 0.75]) { LOGS[cx] = cx === P.cx ? R.log : replay({ ...P, cx }).log; }
res.d1_cx = Object.fromEntries(Object.entries(LOGS).map(([cx, lgx]) => [cx, grade(lgx, {})]));
// 2-6 post-hoc on the cx 0.5 (final) log
const G = (V) => grade(R.log, V);
res.d2_bonus = Object.fromEntries([0, 0.15, 0.3].map((b) => [b, G({ bonus: b })]));
res.d3_intl = Object.fromEntries([1, 0.75, 0.5, 0.3].map((s) => [s, G({ intl: s })]));
res.d3_bo7 = Object.fromEntries([1, 0.75, 0.6].map((s) => [s, G({ bo7: s })]));
res.d4_tCross = Object.fromEntries([0.65, 0.7, 0.75].map((t) => [t, G({ tCross: t })]));
res.d5_tTot = Object.fromEntries([0.65, 0.7].map((t) => [t, G({ tTot: t })]));
res.d6_widen = Object.fromEntries([0, 0.025, 0.05].map((d) => [d, G({ d })]));
// combos: intl shrink makes cross picks rarer, so check whether F1 is still needed on top
res.combo = { intl05_tCross70: G({ intl: 0.5, tCross: 0.7 }), intl05: G({ intl: 0.5 }), tCross70: G({ tCross: 0.7 }), intl05_tCross70_tTot70: G({ intl: 0.5, tCross: 0.7, tTot: 0.7 }), cx01_tCross70: grade(LOGS[0.1], { tCross: 0.7 }) };
// 10. draft D vs the draft layer, game level (D's a,b were fitted on games before CUT: "choose" is in-sample for D)
{ const acc = {}; for (const x of ALLG) { if (!x.warm || x.D == null) continue; const k = split(x.m.date), a = (acc[k] ||= { n: 0, bL: 0, bD: 0, bPre: 0, rL: 0, rD: 0, crossN: 0, cbL: 0, cbD: 0 }), pL = lg(x.base), pD = lg(DSHADOW.a * x.pre + DSHADOW.b * x.D), pP = lg(x.pre);
    a.n++; a.bL += (pL - x.y) ** 2; a.bD += (pD - x.y) ** 2; a.bPre += (pP - x.y) ** 2; a.rL += (pL >= 0.5) === (x.y === 1); a.rD += (pD >= 0.5) === (x.y === 1); if (x.cross) { a.crossN++; a.cbL += (pL - x.y) ** 2; a.cbD += (pD - x.y) ** 2; } }
  res.d10_D = Object.fromEntries(Object.entries(acc).map(([k, a]) => [k, { n: a.n, brierPre: r4(a.bPre / a.n), brierLayer: r4(a.bL / a.n), brierD: r4(a.bD / a.n), hitLayer: r3(a.rL / a.n), hitD: r3(a.rD / a.n), crossN: a.crossN, crossBrierLayer: a.crossN ? r4(a.cbL / a.crossN) : null, crossBrierD: a.crossN ? r4(a.cbD / a.crossN) : null }])); }
const OUTF = path.join(ROOT, "data", "mlbb", "bs2r2-m10-tests.json");
fs.writeFileSync(OUTF, JSON.stringify({ built: new Date().toISOString(), cut: CUT, localEnd: LOCAL_END, P, method: "choose on 'choose' (before CUT, incl. M7/MSC), confirm on 'mid' and 'fresh'. Picks: p >= 0.65 on SW/G1/TOT (no HC).", ...res }, null, 1));
const line = (k, v) => console.log(k.padEnd(30), ["choose", "mid", "fresh"].map((s) => { const o = v[s] || {}; return `${s} pk ${o.picks} ${o.hitRate} xpk ${o.crossPicks} ${o.crossHitRate} sB ${o.seriesBrier} xB ${o.crossBrier}`; }).join(" | "));
for (const [d, o] of Object.entries(res)) if (d !== "d10_D") for (const [k, v] of Object.entries(o)) line(`${d}.${k}`, v);
console.log("d10_D", JSON.stringify(res.d10_D)); console.log("wrote", OUTF);
