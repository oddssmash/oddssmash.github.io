// BS2 round-2 reviewer 05 (calibration statistician).
// One calibration map per market (ml, spread, total, pts, reb, ast, tpm; combos have no published rows) chosen on OLDER
// published picks only, confirmed on NEWER. Variants: identity, fixed shrink-to-0.5 grid, and fitted maps (constant,
// Platt, intercept-shift, isotonic, each per-market or pooled across props / all markets). Fitted maps are scored on OLDER
// by 5-fold out-of-fold (fold = day index mod 5). Criterion declared up front: lowest OLDER Brier (tie: log-loss).
// Chosen map is refit on all OLDER and graded on NEWER with a day-clustered bootstrap (fixed seed).
// Also: overall honest hit rate (all published vs >=1.55 priced), and whether 70% is reachable without trimming.
// Inputs (read-only): data/bs2-nba-05-mainline-log.json (copy of https://oddssmash.github.io/nba/data/mainline-log.json),
// data/bs2-nba-08-sides.json (closing prices, used only to filter/grade), data/picks-ledger.json (consistency audit only).
// Writes data/bs2r2-nba-05-calib.json.   Run: node scripts/bs2r2-nba-05-calib.mjs
import path from "node:path";
import { DATA, readJSON, writeJSON } from "./lib/util.mjs";

const SEED = 20261214, B = 2000, OLDER_SHARE = 0.55;
const LOG = readJSON(path.join(DATA, "bs2-nba-05-mainline-log.json"));
const SIDES = readJSON(path.join(DATA, "bs2-nba-08-sides.json")).sides;
const LEDGER = readJSON(path.join(DATA, "picks-ledger.json"));
const r4 = (x) => (x == null || !Number.isFinite(x) ? x : +x.toFixed(4));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const clip = (q) => Math.min(0.995, Math.max(0.005, q));
const logit = (p) => Math.log(clip(p) / (1 - clip(p))), sig = (z) => 1 / (1 + Math.exp(-z));
const amToDec = (o) => (o == null ? null : o > 0 ? 1 + o / 100 : 1 + 100 / -o);
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// ---------- rows ----------
const priceIdx = new Map();
for (const s of SIDES) priceIdx.set(`${s.id}|${s.mk}|${s.side}`, s);
const rows = [];
for (const g of LOG.games) {
  const day = g.date.slice(0, 10);
  const add = (mk, o, price) => {
    if (!o || !["hit", "miss"].includes(o.status) || o.p == null) return;
    rows.push({ gid: g.game, day, mk, p: o.p, y: o.status === "hit" ? 1 : 0, price, side: o.side ?? null, line: o.line ?? null });
  };
  add("ml", g.ml, amToDec(g.ml?.odds));
  if (g.spread) {
    const side = g.spread.pick === g.home ? "home" : "away", s = priceIdx.get(`${g.game}|spread|${side}`);
    const lineOk = s && Math.abs(Math.abs(s.line) - Math.abs(g.spread.line)) < 0.01;
    add("spread", g.spread, lineOk ? s.odds : null);
  }
  if (g.total) {
    const s = priceIdx.get(`${g.game}|total|${g.total.side}`);
    add("total", g.total, s && Math.abs(s.line - g.total.line) < 0.01 ? s.odds : null);
  }
  for (const p of g.props || []) add(p.fam, p, null);
}
const days = [...new Set(LOG.games.map((g) => g.date.slice(0, 10)))].sort();
const gamesSorted = [...LOG.games].sort((a, b) => a.date.localeCompare(b.date));
const CUT = gamesSorted[Math.floor(gamesSorted.length * OLDER_SHARE)].date.slice(0, 10); // first NEWER day
const dayIdx = new Map(days.map((d, i) => [d, i]));
for (const r of rows) { r.older = r.day < CUT; r.fold = dayIdx.get(r.day) % 5; }
const MKS = ["ml", "spread", "total", "pts", "reb", "ast", "tpm"], PROPS = ["pts", "reb", "ast", "tpm"];

// ---------- fitters (each returns p -> q) ----------
function fitPlatt(rs, slope = true) {
  let a = 0, b = 1;
  for (let it = 0; it < 50; it++) {
    let ga = 0, gb = 0, haa = 1e-3, hab = 0, hbb = 1e-3 + (slope ? 0 : 1e9);
    for (const r of rs) {
      const x = logit(r.p), q = sig(a + b * x), w = q * (1 - q);
      ga += q - r.y; gb += (q - r.y) * x; haa += w; hab += w * x; hbb += w * x * x;
    }
    gb += 1e-3 * (b - 1); // tiny ridge to 1
    if (!slope) { a -= ga / haa; continue; }
    const det = haa * hbb - hab * hab; if (!det) break;
    a -= (hbb * ga - hab * gb) / det; b -= (haa * gb - hab * ga) / det;
  }
  return (p) => sig(a + b * logit(p));
}
function fitIso(rs) {
  const s = [...rs].sort((u, v) => u.p - v.p), bl = [];
  for (const r of s) { bl.push({ lo: r.p, hi: r.p, n: 1, y: r.y }); while (bl.length > 1 && bl[bl.length - 2].y / bl[bl.length - 2].n >= bl[bl.length - 1].y / bl[bl.length - 1].n) { const t = bl.pop(), u = bl[bl.length - 1]; u.hi = t.hi; u.n += t.n; u.y += t.y; } }
  return (p) => { let v = bl[0].y / bl[0].n; for (const b of bl) if (p >= b.lo) v = b.y / b.n; return clip((v * 20 + 0.5 * 1) / 21); }; // light shrink so no 0/1
}
function fitConst(rs) { const m = mean(rs.map((r) => r.y)); return () => m; }
function fitShrink(rs) { let best = 1, bb = 1e9; for (let k = 0; k <= 1.5001; k += 0.05) { const b = mean(rs.map((r) => (0.5 + k * (r.p - 0.5) - r.y) ** 2)); if (b < bb) { bb = b; best = k; } } return (p) => 0.5 + best * (p - 0.5); }
const brier = (rs, f) => mean(rs.map((r) => (f(r) - r.y) ** 2));
const ll = (rs, f) => mean(rs.map((r) => -(r.y ? Math.log(clip(f(r))) : Math.log(1 - clip(f(r))))));

// pool scopes for fitted variants
const scopeRows = (scope, mk, rs) => (scope === "own" ? rs.filter((r) => r.mk === mk) : scope === "props" ? rs.filter((r) => PROPS.includes(r.mk)) : rs);
const FITTERS = { const: fitConst, platt: (rs) => fitPlatt(rs, true), shift: (rs) => fitPlatt(rs, false), iso: fitIso, shrinkFit: fitShrink };

function variantsFor(mk) {
  const v = [{ name: "identity", fixed: (p) => p }];
  for (let k = 0; k <= 1.2001; k += 0.1) v.push({ name: `shrink_k${k.toFixed(1)}`, fixed: (p) => 0.5 + k * (p - 0.5) });
  const scopes = PROPS.includes(mk) ? ["own", "props", "all"] : ["own", "all"];
  for (const sc of scopes) for (const f of Object.keys(FITTERS)) v.push({ name: `${f}_${sc}`, fit: FITTERS[f], scope: sc });
  return v;
}
// OOF score on OLDER for a variant, evaluated on rows of mk
function olderScore(v, mk) {
  const older = rows.filter((r) => r.older), tgt = older.filter((r) => r.mk === mk);
  let preds;
  if (v.fixed) preds = tgt.map((r) => v.fixed(r.p));
  else preds = tgt.map((r) => null), [0, 1, 2, 3, 4].forEach((f) => {
    const tr = scopeRows(v.scope, mk, older.filter((r) => r.fold !== f)); if (tr.length < 10) return;
    const fn = v.fit(tr); tgt.forEach((r, i) => { if (r.fold === f) preds[i] = fn(r.p); });
  });
  const ok = tgt.map((r, i) => [r, preds[i]]).filter(([, q]) => q != null);
  return { n: ok.length, brier: mean(ok.map(([r, q]) => (q - r.y) ** 2)), logloss: mean(ok.map(([r, q]) => -(r.y ? Math.log(clip(q)) : Math.log(1 - clip(q))))) };
}
function finalMap(v, mk) {
  if (v.fixed) return v.fixed;
  return v.fit(scopeRows(v.scope, mk, rows.filter((r) => r.older)));
}
// day-clustered bootstrap of a statistic over rows
function clusterBoot(rs, stat, seed = SEED) {
  const byDay = new Map(); for (const r of rs) { if (!byDay.has(r.day)) byDay.set(r.day, []); byDay.get(r.day).push(r); }
  const ks = [...byDay.keys()], rand = rng(seed), out = [];
  for (let b = 0; b < B; b++) { const s = []; for (let i = 0; i < ks.length; i++) s.push(...byDay.get(ks[Math.floor(rand() * ks.length)])); const v = stat(s); if (v != null && Number.isFinite(v)) out.push(v); }
  out.sort((a, b) => a - b); return [r4(out[Math.floor(0.025 * out.length)]), r4(out[Math.floor(0.975 * out.length)])];
}
const BANDS = [[0, 0.55], [0.55, 0.6], [0.6, 0.65], [0.65, 0.7], [0.7, 0.8], [0.8, 1.01]];
function bands(rs, key) {
  const o = {};
  for (const [lo, hi] of BANDS) { const b = rs.filter((r) => r[key] >= lo && r[key] < hi); if (b.length) o[`${lo}-${hi > 1 ? 1 : hi}`] = { n: b.length, said: r4(mean(b.map((r) => r.p))), cal: r4(mean(b.map((r) => r.q))), hit: r4(mean(b.map((r) => r.y))) }; }
  return o;
}
const ece = (rs, key) => { let s = 0; for (const [lo, hi] of BANDS) { const b = rs.filter((r) => r[key] >= lo && r[key] < hi); if (b.length) s += b.length * Math.abs(mean(b.map((r) => r[key])) - mean(b.map((r) => r.y))); } return r4(s / rs.length); };

// ---------- per-market selection ----------
const markets = {}, chosenMap = {};
for (const mk of MKS) {
  const vs = variantsFor(mk).map((v) => ({ v, s: olderScore(v, mk) })).filter((x) => x.s.n > 0);
  vs.sort((a, b) => a.s.brier - b.s.brier || a.s.logloss - b.s.logloss);
  const newer = rows.filter((r) => !r.older && r.mk === mk), olderR = rows.filter((r) => r.older && r.mk === mk);
  const idS = vs.find((x) => x.v.name === "identity");
  const top = vs.slice(0, 4).map((x, i) => {
    const f = finalMap(x.v, mk), nr = newer.map((r) => ({ ...r, q: f(r.p) }));
    const diff = (s) => mean(s.map((r) => (r.q - r.y) ** 2 - (r.p - r.y) ** 2));
    return { rank: i + 1, name: x.v.name, fitted: !x.v.fixed, olderOOF: { n: x.s.n, brier: r4(x.s.brier), logloss: r4(x.s.logloss) },
      newer: { n: nr.length, brier: r4(mean(nr.map((r) => (r.q - r.y) ** 2))), meanCal: r4(mean(nr.map((r) => r.q))), ece: ece(nr, "q") },
      newerDiffVsStated: { diff: r4(diff(nr)), ci95: clusterBoot(nr, diff), holds: null } };
  });
  for (const t of top) t.newerDiffVsStated.holds = t.newerDiffVsStated.ci95[1] < 0;
  const ch = vs[0], f = finalMap(ch.v, mk); chosenMap[mk] = f;
  const nr = newer.map((r) => ({ ...r, q: f(r.p) })), orr = olderR.map((r) => ({ ...r, q: f(r.p) }));
  markets[mk] = {
    nVariants: vs.length, olderRows: olderR.length, newerRows: newer.length,
    stated: { olderBrier: r4(idS.s.brier), newerBrier: r4(mean(newer.map((r) => (r.p - r.y) ** 2))),
      older: { meanSaid: r4(mean(olderR.map((r) => r.p))), hit: r4(mean(olderR.map((r) => r.y))) },
      newer: { meanSaid: r4(mean(newer.map((r) => r.p))), hit: r4(mean(newer.map((r) => r.y))), gapSaidMinusHit: r4(mean(newer.map((r) => r.p)) - mean(newer.map((r) => r.y))),
        gapCi95: clusterBoot(newer, (s) => mean(s.map((r) => r.p - r.y))), ece: ece(newer.map((r) => ({ ...r })), "p") } },
    chosen: ch.v.name, top4: top,
    newerBandsByStated: bands(nr, "p"), olderBandsByStated: bands(orr, "p"),
  };
}

// ---------- overall honesty ----------
for (const r of rows) r.q = chosenMap[r.mk](r.p);
// OOF calibrated p on OLDER with the same chosen variant family (for threshold choice without in-sample leakage)
function oofQ(mk) {
  const ch = variantsFor(mk).find((v) => v.name === markets[mk].chosen), older = rows.filter((r) => r.older);
  for (const r of older.filter((r) => r.mk === mk)) {
    if (ch.fixed) { r.qOOF = ch.fixed(r.p); continue; }
    const tr = scopeRows(ch.scope, mk, older.filter((x) => x.fold !== r.fold)); r.qOOF = tr.length >= 10 ? ch.fit(tr)(r.p) : r.p;
  }
}
MKS.forEach(oofQ);
function summary(rs) {
  if (!rs.length) return { n: 0 };
  const hit = rs.reduce((s, r) => s + r.y, 0), pr = rs.filter((r) => r.price);
  return { n: rs.length, hit, rate: r4(hit / rs.length), ci95: clusterBoot(rs, (s) => mean(s.map((r) => r.y))), meanSaid: r4(mean(rs.map((r) => r.p))), meanCal: r4(mean(rs.map((r) => r.q))),
    days: new Set(rs.map((r) => r.day)).size, perDay: r4(rs.length / new Set(rs.map((r) => r.day)).size),
    ...(pr.length === rs.length ? { breakEven: r4(mean(rs.map((r) => 1 / r.price))), roi: r4(mean(rs.map((r) => (r.y ? r.price - 1 : -1)))), roiCi95: clusterBoot(rs, (s) => mean(s.map((r) => (r.y ? r.price - 1 : -1)))) } : {}) };
}
const sets = {
  allPublished: (r) => true,
  allPublished_noProps: (r) => !PROPS.includes(r.mk),
  propsOnly: (r) => PROPS.includes(r.mk),
  priced155: (r) => r.price != null && r.price >= 1.55,
  priced155_ml: (r) => r.mk === "ml" && r.price != null && r.price >= 1.55,
  priced155_spread: (r) => r.mk === "spread" && r.price != null && r.price >= 1.55,
  priced155_total: (r) => r.mk === "total" && r.price != null && r.price >= 1.55,
};
const overall = {};
for (const [k, f] of Object.entries(sets)) overall[k] = { older: summary(rows.filter((r) => r.older && f(r))), newer: summary(rows.filter((r) => !r.older && f(r))) };
const byMarketNewer = Object.fromEntries(MKS.map((mk) => [mk, summary(rows.filter((r) => !r.older && r.mk === mk))]));

// ---------- 70% target: threshold on calibrated p chosen on OLDER (OOF), confirmed NEWER ----------
function target70(f, minN = 30) {
  const olderS = rows.filter((r) => r.older && f(r)), newerS = rows.filter((r) => !r.older && f(r));
  const grid = [];
  for (let t = 0.5; t <= 0.9001; t += 0.01) {
    const o = olderS.filter((r) => r.qOOF >= t), n = newerS.filter((r) => r.q >= t);
    grid.push({ t: r4(t), olderN: o.length, olderRate: r4(mean(o.map((r) => r.y))), newerN: n.length, newerRate: r4(mean(n.map((r) => r.y))) });
  }
  const pick = grid.find((g) => g.olderN >= minN && g.olderRate >= 0.7);
  if (!pick) return { reachableOnOlder: false, grid: grid.filter((_, i) => i % 5 === 0) };
  const n = newerS.filter((r) => r.q >= pick.t);
  return { reachableOnOlder: true, chosenT: pick.t, olderN: pick.olderN, olderRate: pick.olderRate, olderKeptShare: r4(pick.olderN / olderS.length),
    newer: summary(n), newerKeptShare: r4(n.length / newerS.length), maxHonestUntrimmedNewer: r4(mean(newerS.map((r) => r.q))), grid: grid.filter((_, i) => i % 5 === 0) };
}
const target = { allPublished: target70(sets.allPublished), allPublished_noProps: target70(sets.allPublished_noProps, 20), priced155: target70(sets.priced155, 20) };

// ---------- side x high-band breakdown (BS-04 check) and declared reference maps on NEWER (reported, never used to choose) ----------
const sideBands = {};
for (const mk of MKS) for (const side of [...new Set(rows.filter((r) => r.mk === mk).map((r) => r.side ?? "pick"))]) {
  const f = (r) => r.mk === mk && (r.side ?? "pick") === side;
  sideBands[mk + "_" + side] = { older: summary(rows.filter((r) => r.older && f(r))), newer: summary(rows.filter((r) => !r.older && f(r))),
    olderP70: summary(rows.filter((r) => r.older && f(r) && r.p >= 0.7)), newerP70: summary(rows.filter((r) => !r.older && f(r) && r.p >= 0.7)) };
}
const refs = {};
for (const mk of MKS) {
  const nr = rows.filter((r) => !r.older && r.mk === mk); refs[mk] = {};
  for (const name of ["shrink_k0.8", "shrink_k0.5", "shrinkFit_all", "platt_all", PROPS.includes(mk) ? "shrinkFit_props" : null, PROPS.includes(mk) ? "platt_props" : null].filter(Boolean)) {
    const v = variantsFor(mk).find((x) => x.name === name), f = finalMap(v, mk), d = (s) => mean(s.map((r) => (f(r.p) - r.y) ** 2 - (r.p - r.y) ** 2));
    refs[mk][name] = { olderOOFBrier: r4(olderScore(v, mk).brier), newerDiffVsStated: r4(d(nr)), ci95: clusterBoot(nr, d), newerMeanCal: r4(mean(nr.map((r) => f(r.p)))) };
  }
}
// ---------- audit: public log vs ledger mainGraded ML ----------
const lg = new Map(LOG.games.map((g) => [g.game, g])); let same = 0, diffN = 0; const dd = [];
for (const [id, x] of Object.entries(LEDGER.mainGraded || {})) { const y = lg.get(id); if (!y || !x.ml) continue; if (y.ml.p === x.ml.p) same++; else { diffN++; dd.push(Math.abs(y.ml.p - x.ml.p)); } }
const audit = { overlapGames: same + diffN, mlPSame: same, mlPDiffer: diffN, meanAbsDiff: r4(mean(dd)), note: "picks-ledger.mainGraded ML p vs public mainline-log ML p for the same game ids" };

writeJSON(path.join(DATA, "bs2r2-nba-05-calib.json"), {
  made: new Date().toISOString(), seed: SEED, bootstrap: B, logUpdated: LOG.updated,
  rule: "choose per market on OLDER only by lowest Brier (fitted maps: 5-fold OOF by day inside OLDER); refit on all OLDER; confirm on NEWER; day-clustered bootstrap CIs",
  split: { cutFirstNewerDay: CUT, olderDays: days.filter((d) => d < CUT).length, newerDays: days.filter((d) => d >= CUT).length, olderRows: rows.filter((r) => r.older).length, newerRows: rows.filter((r) => !r.older).length },
  combos: "no combo picks in the published mainline log: no map can be chosen; inherit the pooled-props map",
  propsPriced: "props carry no price in the log: excluded from >=1.55 priced set",
  markets, overall, byMarketNewer, target70: target, sideBands, referenceMapsNewer: refs, audit,
}, true);
console.log("wrote data/bs2r2-nba-05-calib.json; cut", CUT);
for (const mk of MKS) console.log(mk, markets[mk].chosen, JSON.stringify(markets[mk].stated.newer), JSON.stringify(markets[mk].top4[0].newerDiffVsStated));
console.log(JSON.stringify(overall.allPublished.newer), "\n", JSON.stringify(overall.priced155.newer));
console.log(JSON.stringify({ ...target.allPublished, grid: undefined }), "\n", JSON.stringify({ ...target.priced155, grid: undefined }), JSON.stringify(audit));
