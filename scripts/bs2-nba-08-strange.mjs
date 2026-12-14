// bs2-nba-08-strange: "Doctor Strange" sweep. Enumerate every rule variant for picks priced >= 1.55, score on OLDER only,
// choose on OLDER only (three pre-declared objectives), then report the chosen rule + 3 runner-ups on NEWER. Newer never used to choose.
// Needs data/bs2-nba-08-sides.json from scripts/bs2-nba-08-priced.mjs. Usage: node scripts/bs2-nba-08-strange.mjs
import fs from "node:fs";
import path from "node:path";
import { ROOT, r3 } from "./t70-nba-lib.mjs";
const D = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bs2-nba-08-sides.json"), "utf8"));
const S = D.sides.filter((c) => c.odds >= 1.55);
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(m - w), r3(m + w)]; };
const st = (xs, half) => { const n = xs.length; if (!n) return { n: 0 }; const h = xs.reduce((a, c) => a + c.y, 0), be = xs.reduce((a, c) => a + 1 / c.odds, 0) / n, pr = xs.map((c) => (c.y ? c.odds - 1 : -1)), roi = pr.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(pr.reduce((a, b) => a + (b - roi) ** 2, 0) / (n - 1)) : 0, ci = wilson(h, n);
  return { n, hit: h, rate: r3(h / n), ci95: ci, breakEven: r3(be), margin: r3(h / n - be), lowerMargin: r3(ci[0] - be), roi: r3(roi), roiCi95: [r3(roi - 1.96 * sd / Math.sqrt(n)), r3(roi + 1.96 * sd / Math.sqrt(n))], perDay: r3(n / D.days[half]) }; };
// ---- grid
const MARKET = { all: () => true, ml: (c) => c.mk === "ml", mlDog: (c) => c.mk === "ml" && c.dog, mlFav: (c) => c.mk === "ml" && !c.dog, spread: (c) => c.mk === "spread", spreadDog: (c) => c.mk === "spread" && c.dog,
  spreadFav: (c) => c.mk === "spread" && !c.dog, total: (c) => c.mk === "total", over: (c) => c.mk === "total" && c.side === "over", under: (c) => c.mk === "total" && c.side === "under" };
const PRICE = { any: () => true, "1.55-1.8": (c) => c.odds < 1.8, "1.8-2.2": (c) => c.odds >= 1.8 && c.odds < 2.2, "2.2-3": (c) => c.odds >= 2.2 && c.odds < 3, "3+": (c) => c.odds >= 3 };
const LINE = { any: () => true, ...Object.fromEntries([3, 5, 7, 9, 11].map((k) => ["spreadLine>=" + k, (c) => c.mk === "spread" && c.line >= k])), ...Object.fromEntries([3, 5, 7, 9].map((k) => ["spreadLine<=-" + k, (c) => c.mk === "spread" && c.line <= -k])) };
const CTX = { any: () => true, restAdv: (c) => c.restAdv > 0, steam: (c) => c.moveTo > 0, drift: (c) => c.moveTo < 0, home: (c) => c.side === "home", away: (c) => c.side === "away" };
const SRC = ["none", "p", "pPlatt"], EDGE = [null, 0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.15], FLOORP = [null, 0.5, 0.55, 0.6, 0.65, 0.7];
const V = []; const seen = new Set();
for (const [mn, mf] of Object.entries(MARKET)) for (const [pn, pf] of Object.entries(PRICE)) for (const [ln, lf] of Object.entries(LINE)) for (const [cn, cf] of Object.entries(CTX)) for (const src of SRC)
  for (const e of src === "none" ? [null] : EDGE) for (const fp of src === "none" ? [null] : FLOORP) { if (src !== "none" && e == null && fp == null) continue;
    const f = (c) => mf(c) && pf(c) && lf(c) && cf(c) && (src === "none" || ((e == null || c[src] - 1 / c.odds >= e) && (fp == null || c[src] >= fp)));
    const o = S.filter((c) => c.half === "older" && f(c)); if (o.length < 20) continue;
    const key = o.map((c) => c.id + c.mk + c.side).join("|"); if (seen.has(key)) continue; seen.add(key); // identical older pick sets = one variant
    V.push({ rule: [mn, "price " + pn, ln, "ctx " + cn, src, e == null ? "" : "edge>=" + e, fp == null ? "" : "p>=" + fp].filter(Boolean).join(" | "), f, older: st(o, "older") }); }
// ---- three objectives declared before looking at newer; ties broken by older n
const OBJ = { maxOlderROI: (v) => v.older.roi, maxOlderLowerMargin: (v) => v.older.lowerMargin, maxOlderHit: (v) => v.older.rate };
const res = {}; for (const [k, fn] of Object.entries(OBJ)) { const top = V.slice().sort((a, b) => fn(b) - fn(a) || b.older.n - a.older.n).slice(0, 4);
  res[k] = top.map((v, i) => ({ rank: i === 0 ? "chosen" : "runnerUp" + i, rule: v.rule, older: v.older, newer: st(S.filter((c) => c.half === "newer" && v.f(c)), "newer") })); }
// how often does the older winner pattern survive? share of the top-50 older variants (by lowerMargin) that stay above break-even on newer
const top50 = V.slice().sort((a, b) => b.older.lowerMargin - a.older.lowerMargin).slice(0, 50).map((v) => st(S.filter((c) => c.half === "newer" && v.f(c)), "newer"));
const reach65 = V.filter((v) => v.older.rate >= 0.65).map((v) => ({ v, nw: st(S.filter((c) => c.half === "newer" && v.f(c)), "newer") }));
const out = { made: new Date().toISOString(), cutDay: D.cutDay, days: D.days, variantsScored: V.length, minOlderN: 20, objectives: res,
  top50ByOlderLowerMargin_newer: { n: top50.length, positiveNewerROI: top50.filter((x) => x.n && x.roi > 0).length, newerHitAtLeast65: top50.filter((x) => x.n && x.rate >= 0.65).length },
  olderHit65plus: { variants: reach65.length, newerHit65plus: reach65.filter((x) => x.nw.n >= 10 && x.nw.rate >= 0.65).length, newerMedianHit: r3(reach65.map((x) => x.nw.rate ?? 0).sort((a, b) => a - b)[Math.floor(reach65.length / 2)] ?? null) } };
fs.writeFileSync(path.join(ROOT, "data", "bs2-nba-08-strange.json"), JSON.stringify(out, null, 1));
console.log("variants", V.length, "cut", D.cutDay);
for (const [k, arr] of Object.entries(res)) { console.log("==", k); for (const r of arr) console.log(r.rank, "|", r.rule, "\n   O", JSON.stringify([r.older.n, r.older.rate, r.older.ci95, r.older.breakEven, r.older.roi]), "N", JSON.stringify([r.newer.n, r.newer.rate, r.newer.ci95, r.newer.breakEven, r.newer.roi, r.newer.roiCi95, r.newer.perDay])); }
console.log("top50", JSON.stringify(out.top50ByOlderLowerMargin_newer), "hit65", JSON.stringify(out.olderHit65plus));
