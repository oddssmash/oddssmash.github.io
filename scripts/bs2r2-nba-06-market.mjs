// bs2r2-nba-06-market (round-2 reviewer 06, MARKET ANALYST lens). Read-only on existing files; writes data/bs2r2-nba-06-market.json.
// Prices are ONLY a filter (>= 1.55) and a grade (ROI at the stored closing price). Never a model input.
// Inputs: mainline log (data/bs2-nba-09-mainline-log.json, copy of oddssmash.github.io/nba/data/mainline-log.json),
//   closing prices data/bs2-nba-08-snapshot.json (ESPN/DraftKings) + data/odds.json closing, box scores data/games/*.json,
//   published ledger data/t70-ledger.json.
// Rotation absences are HINDSIGHT (player played 0 min in the final box) = BS-10's definition; an upper bound on what was knowable pre-tip.
// Doctor Strange: enumerate counted-set variants (decisions 1, 2, totals, p floor), choose on OLDER days only with the declared
// criterion (max older lower-95 of hitRate - breakEven, cluster bootstrap by game day, n >= 25), confirm on NEWER; seed 20261214.
// Usage: node scripts/bs2r2-nba-06-market.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rd = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"));
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const dec = (am) => (am == null ? null : am > 0 ? 1 + am / 100 : 1 + 100 / -am);
const FLOOR = 1.55, SEED = 20261214, B = 2000;

const LOG = rd("data/bs2-nba-09-mainline-log.json"), SNAP = rd("data/bs2-nba-08-snapshot.json"), ODDS = rd("data/odds.json");
const closingOf = (id) => SNAP.closing?.[id] || ODDS.closing?.[id] || null;

// ---------- rotation absences from box scores (hindsight): >=5 prior team games this season, avg >=15 min, played in team's last 10 games, 0 min now
const GD = path.join(ROOT, "data", "games");
const games = fs.readdirSync(GD).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(GD, f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && g.players?.length && [2, 3, 5].includes(g.stype)).sort((a, b) => a.date.localeCompare(b.date));
const TH = new Map(); // team:season -> [{id, played: Map(pid->min)}]
const ABS = new Map(); // gameId -> { [team]: {n, newN, newMin, names} }
for (const g of games) {
  const res = {};
  for (const t of [String(g.home), String(g.away)]) {
    const key = t + ":" + g.season, hist = TH.get(key) || [];
    const cnt = new Map(), mins = new Map();
    for (const h of hist) for (const [pid, m] of h.played) { cnt.set(pid, (cnt.get(pid) || 0) + 1); mins.set(pid, (mins.get(pid) || 0) + m); }
    const last10 = new Set(hist.slice(-10).flatMap((h) => [...h.played.keys()])), prev = hist.length ? hist[hist.length - 1].played : new Map();
    const nowPlayed = new Map(g.players.filter((p) => String(p.t) === t && p.min > 0 && !p.dnp).map((p) => [String(p.id), p.min]));
    let n = 0, newN = 0, newMin = 0; const names = [];
    for (const [pid, c] of cnt) { const avg = mins.get(pid) / hist.length; if (c < 5 || avg < 15 || !last10.has(pid) || nowPlayed.has(pid)) continue;
      n++; names.push(pid); if (prev.has(pid)) { newN++; newMin += mins.get(pid) / c; } }
    res[t] = { n, newN, newMin };
    hist.push({ id: g.id, played: nowPlayed }); TH.set(key, hist);
  }
  ABS.set(String(g.id), res);
}

// ---------- one row per graded main-line pick (ml, spread, total) with its stored closing price
const rows = [];
let propRows = 0, propPriced = 0;
for (const g of LOG.games) {
  const cl = closingOf(g.game), day = g.date.slice(0, 10), ab = ABS.get(String(g.game));
  propRows += (g.props || []).length; // props carry no price anywhere (log, odds.json closing propPrices empty)
  const base = { game: g.game, day, home: String(g.home), away: String(g.away) };
  if (g.ml && g.ml.status && g.ml.status !== "push") {
    const pick = String(g.ml.pick), opp = pick === base.home ? base.away : base.home;
    rows.push({ ...base, mk: "ml", p: g.ml.p, price: r3(dec(g.ml.odds)), y: g.ml.status === "hit" ? 1 : 0, fav: g.ml.odds < 0,
      oppOut: ab?.[opp]?.n ?? null, netNewMin: ab ? (ab[pick]?.newMin ?? 0) - (ab[opp]?.newMin ?? 0) : null });
  }
  if (g.spread && g.spread.status && g.spread.status !== "push" && cl) {
    const home = String(g.spread.pick) === String(cl.home), lnH = home ? g.spread.line : -g.spread.line;
    const price = Math.abs(lnH - cl.spreadHome) < 0.01 ? dec(home ? cl.spreadOddsHome : cl.spreadOddsAway) : null;
    rows.push({ ...base, mk: "spread", p: g.spread.p, price: r3(price), y: g.spread.status === "hit" ? 1 : 0, dog: g.spread.line > 0, gap: Math.abs(g.spread.line + g.spread.ours) });
  }
  if (g.total && g.total.status && g.total.status !== "push" && cl) {
    const price = Math.abs(g.total.line - cl.total) < 0.01 ? dec(g.total.side === "over" ? cl.overOdds : cl.underOdds) : null;
    rows.push({ ...base, mk: "total", p: g.total.p, price: r3(price), y: g.total.status === "hit" ? 1 : 0, side: g.total.side });
  }
}
const days = [...new Set(rows.map((r) => r.day))].sort(), CUT = days[Math.floor(days.length / 2)];

// ---------- stats with day-clustered bootstrap (fixed seed)
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function stat(xs, seed = SEED) {
  const n = xs.length; if (!n) return { n: 0 };
  const hit = xs.filter((r) => r.y).length, be = xs.reduce((a, r) => a + 1 / r.price, 0) / n, roi = xs.reduce((a, r) => a + (r.y ? r.price - 1 : -1), 0) / n;
  const byDay = new Map(); for (const r of xs) (byDay.get(r.day) || byDay.set(r.day, []).get(r.day)).push(r);
  const D = [...byDay.values()], R = rng(seed), hr = [], mg = [], ro = [];
  for (let b = 0; b < B; b++) { let h = 0, k = 0, s = 0, u = 0; for (let i = 0; i < D.length; i++) { const d = D[Math.floor(R() * D.length)]; for (const r of d) { k++; h += r.y; s += 1 / r.price; u += r.y ? r.price - 1 : -1; } }
    if (k) { hr.push(h / k); mg.push(h / k - s / k); ro.push(u / k); } }
  const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return r3(s[Math.floor(p * (s.length - 1))]); };
  return { n, hit, rate: r3(hit / n), ci95: [q(hr, 0.025), q(hr, 0.975)], breakEven: r3(be), margin: r3(hit / n - be), marginLo95: q(mg, 0.025), roi: r3(roi), roiCi95: [q(ro, 0.025), q(ro, 0.975)], days: D.length };
}
const priced = (xs) => xs.filter((r) => r.price != null && r.price >= FLOOR);
const split = (xs) => ({ older: stat(xs.filter((r) => r.day < CUT)), newer: stat(xs.filter((r) => r.day >= CUT)), all: stat(xs) });

// ---------- decision rules (applied to the counted >= 1.55 set)
const D1 = { current: () => true, dogOnly: (r) => r.dog, keepOut: () => false, gap3: (r) => r.gap >= 3 };
const D2 = { none: () => true, bs10_oppGt3: (r) => !(r.oppOut > 3), bs06_ownNet15: (r) => !(r.netNewMin >= 15), both: (r) => !(r.oppOut > 3) && !(r.netNewMin >= 15) };
const keep = (r, d1, d2, tot, pmin) => r.p >= pmin && (r.mk === "ml" ? D2[d2](r) : r.mk === "spread" ? D1[d1](r) : tot);

const baseline = priced(rows);
const out = {
  made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-06-market.mjs", seed: SEED, bootstrap: B,
  inputs: { log: "data/bs2-nba-09-mainline-log.json", logUpdated: LOG.updated, logGames: LOG.games.length, firstDay: days[0], lastDay: days[days.length - 1], cutDay: CUT,
    priceSource: "ML: mainline-log odds (pre-tip main line). Spread/total: closing DraftKings via ESPN (bs2-nba-08-snapshot / odds.json), only when the closing line equals the graded line.",
    absenceNote: "Rotation absences are hindsight (0 min in the final box, BS-10 definition). Real pre-tip knowledge is weaker (BS-06: 64% caught by T-30), so ML-skip effects here are an UPPER bound." },
  coverage: { gameMarketRows: rows.length, pricedRows: rows.filter((r) => r.price != null).length, atFloor: baseline.length,
    atFloorByMarket: Object.fromEntries(["ml", "spread", "total"].map((m) => [m, `${baseline.filter((r) => r.mk === m).length}/${rows.filter((r) => r.mk === m).length}`])),
    props: { graded: propRows, priced: propPriced, note: "No prop has a stored price (mainline log has none; data/odds.json closing propPrices exists for 0 games). Decisions 3, 4, 5, 6 cannot change the >= 1.55 count at all today." } },
  baselineAtFloor: { allMarkets: split(baseline), ml: split(baseline.filter((r) => r.mk === "ml")), spread: split(baseline.filter((r) => r.mk === "spread")), total: split(baseline.filter((r) => r.mk === "total")) },
  mlPriceVsChance: (() => { const ml = rows.filter((r) => r.mk === "ml"); return ["0.5-0.6", "0.6-0.7", "0.7-1"].map((b) => { const [lo, hi] = b.split("-").map(Number), xs = ml.filter((r) => r.p >= lo && r.p < hi);
    return { band: b, n: xs.length, atFloor: priced(xs).length, meanPrice: r3(xs.reduce((a, r) => a + r.price, 0) / Math.max(1, xs.length)), all: stat(xs), atFloorStat: stat(priced(xs)) }; }); })(),
  decisions: {},
};

// per-decision shift on the >= 1.55 counted set (others held at current)
const shift = (name, f) => { const xs = baseline.filter(f); out.decisions[name] = { ...split(xs), deltaN: xs.length - baseline.length, deltaRate: r3(xs.filter((r) => r.y).length / Math.max(1, xs.length) - baseline.filter((r) => r.y).length / baseline.length) }; };
for (const d1 of Object.keys(D1)) shift("D1_spread_" + d1, (r) => r.mk !== "spread" || D1[d1](r));
for (const d2 of Object.keys(D2)) shift("D2_mlSkip_" + d2, (r) => r.mk !== "ml" || D2[d2](r));
shift("totalsOut", (r) => r.mk !== "total");
out.decisions.D3_D6_props = { deltaN: 0, note: "props unpriced: 0 of " + propRows + " graded props can enter the >= 1.55 count" };
// what the skip rules drop (all ML, priced or not), to see the hit rate of dropped picks
out.mlSkipDropped = Object.fromEntries(Object.keys(D2).filter((k) => k !== "none").map((k) => { const ml = rows.filter((r) => r.mk === "ml"), dr = ml.filter((r) => !D2[k](r)); return [k, { droppedAll: stat(dr), droppedAtFloor: stat(priced(dr)) }]; }));

// ---------- Doctor Strange over the counted-set variants
const V = [];
for (const d1 of Object.keys(D1)) for (const d2 of Object.keys(D2)) for (const tot of [true, false]) for (const pmin of [0.5, 0.55, 0.6]) {
  const xs = baseline.filter((r) => keep(r, d1, d2, tot, pmin)); const o = stat(xs.filter((r) => r.day < CUT)), nw = stat(xs.filter((r) => r.day >= CUT));
  V.push({ rule: `spread:${d1} | mlSkip:${d2} | totals:${tot ? "in" : "out"} | p>=${pmin}`, older: o, newer: nw });
}
const eligible = V.filter((v) => v.older.n >= 25).sort((a, b) => b.older.marginLo95 - a.older.marginLo95 || b.older.n - a.older.n);
out.strange = { criterion: "max OLDER marginLo95 (day-clustered bootstrap 2.5% of hitRate - mean(1/price)), older n >= 25; ties by larger n. Newer is looked at once.",
  variants: V.length, eligible: eligible.length, best: eligible[0], runnersUp: eligible.slice(1, 4),
  currentRuleEquivalent: V.find((v) => v.rule === "spread:current | mlSkip:none | totals:in | p>=0.5") };

// ---------- published vs counted: does the published set ever reach the counted set?
const LED = rd("data/t70-ledger.json"), lp = Object.values(LED.picks).filter((p) => p.status === "hit" || p.status === "miss");
const hasPrice = (p) => (p.player ? Array.isArray(p.prices) && p.prices.length === 2 : p.odds != null);
const isPriced = (p) => (p.player ? hasPrice(p) && Math.min(...p.prices) >= FLOOR : p.odds != null && p.odds >= FLOOR);
const mlL = lp.filter((p) => p.market === "ml");
out.publishedVsCounted = { gradedPublished: lp.length, hit: lp.filter((p) => p.status === "hit").length, withAnyPrice: lp.filter(hasPrice).length, countedAt155: lp.filter(isPriced).length,
  countedHit: lp.filter(isPriced).filter((p) => p.status === "hit").length, mlPublished: mlL.length, mlMeanPrice: r3(mlL.reduce((a, p) => a + p.odds, 0) / Math.max(1, mlL.length)),
  mlMeanCalP: r3(mlL.reduce((a, p) => a + p.calP, 0) / Math.max(1, mlL.length)), mlRoiAtStoredPrice: r3(mlL.reduce((a, p) => a + (p.status === "hit" ? p.odds - 1 : -1), 0) / Math.max(1, mlL.length)),
  props: lp.filter((p) => p.player).length, propsWithPrice: lp.filter((p) => p.player && hasPrice(p)).length,
  overlapWithLogFloorSet: (() => { const ks = new Set(baseline.map((r) => r.game + "|" + r.mk)); return lp.filter((p) => ks.has(p.game + "|" + (p.market === "ml" ? "ml" : p.market))).length; })(),
  note: "Published picks are high-chance favourites and unpriced props; the >= 1.55 filter selects underdogs/near-even sides. The two sets barely intersect." };

fs.writeFileSync(path.join(ROOT, "data", "bs2r2-nba-06-market.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ coverage: out.coverage, base: out.baselineAtFloor.allMarkets, decisions: Object.fromEntries(Object.entries(out.decisions).map(([k, v]) => [k, v.all ? `${v.all.hit}/${v.all.n} ${v.all.rate} roi ${v.all.roi} dN ${v.deltaN}` : v.note])), best: out.strange.best, pub: out.publishedVsCounted }, null, 1));
