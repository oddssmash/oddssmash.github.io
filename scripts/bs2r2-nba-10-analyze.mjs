// bs2r2-nba-10-analyze: round-2 reviewer 10 (error analyst, freshest games).
// Universe = every graded pick in the PUBLISHED mainline log (data/bs2r2-nba-10-log.json, from bs2r2-nba-10-fetch).
// Pre-tip knowledge only: official NBA injury report at T-90/T-60/T-30 (Out/Doubtful), rotation profiles and rest from
// box scores played BEFORE the game, and the log's own pre-game numbers (p, proj). Box scores of the graded game are used
// only to describe what happened (reverse analysis) and, labelled "hindsight", to show how much round-1 relied on them.
// Doctor Strange: variants enumerated, the pick made on OLDER days (ET day < FRESH) with the declared criterion, then
// confirmed on FRESH days; date-clustered bootstrap (2000 draws, seed 20261214) for kept-minus-all hit-rate differences.
// Sportsbook lines are only used for grading and side filters (fav/dog), never as model input.
// Writes ONLY data/bs2r2-nba-10-analyze.json. Usage: node scripts/bs2r2-nba-10-analyze.mjs [fresh=2026-12-08]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCR = "G:/claude-work/oddssmash/bs2r2-nba-10";
const FRESH = process.argv[2] || "2026-12-08";
const J = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const LOG = J(path.join(ROOT, "data", "bs2r2-nba-10-log.json"));
const TEAMS = J(path.join(ROOT, "data", "teams.json"));

// ---------- boxes (season 2027, non-preseason)
const BOX = new Map(), nameIdx = {};
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const flip = (s) => { const i = s.indexOf(","); return i < 0 ? s : s.slice(i + 1).trim() + " " + s.slice(0, i).trim(); };
const addBox = (b) => { if (b.season !== 2027 || b.stype === 1) return; if (b.completed) BOX.set(String(b.id), b);
  for (const p of b.players || []) (nameIdx[p.t] ||= {})[norm(p.n)] = String(p.id); for (const p of b.inj || []) (nameIdx[p.t] ||= {})[norm(p.n)] ??= String(p.id); };
for (const f of fs.readdirSync(path.join(ROOT, "data", "games"))) if (f.endsWith(".json")) { try { addBox(J(path.join(ROOT, "data", "games", f))); } catch {} }
for (const b of J(path.join(ROOT, "data", "bs2r2-nba-10-box.json"))) addBox(b);
const byTeam = {}; for (const b of BOX.values()) for (const t of [b.home, b.away]) (byTeam[t] ||= []).push(b);
for (const t in byTeam) byTeam[t].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
const etOff = (ms) => (ms < Date.parse("2026-11-01T06:00Z") ? -4 : -5);
const etDay = (ms) => new Date(ms + etOff(ms) * 3600e3).toISOString().slice(0, 10);
function prior(team, tipMs) { // rotation (BS-06 rc-n1 definition) + per-player minutes history, all strictly before tip
  const pr = (byTeam[team] || []).filter((b) => Date.parse(b.date) < tipMs - 3600e3), pl = {};
  pr.forEach((b, i) => { for (const p of b.players) if (p.t === team && p.min > 0) { const o = (pl[p.id] ||= { id: String(p.id), n: p.n, gp: 0, min: 0, last: -1, mins: [] }); o.gp++; o.min += p.min; o.last = i; o.mins.push(p.min); } });
  for (const o of Object.values(pl)) { o.avg = o.min / o.gp; o.since = pr.length - 1 - o.last; }
  const rot = Object.values(pl).filter((o) => o.gp >= 5 && o.avg >= 15 && o.since <= 10);
  const last = pr[pr.length - 1]; const b2b = last ? etDay(tipMs) !== etDay(Date.parse(last.date)) && (Date.parse(etDay(tipMs)) - Date.parse(etDay(Date.parse(last.date)))) === 864e5 : false;
  return { rot, pl, b2b, nPrior: pr.length };
}
// ---------- official injury report lookup
const IDX = J(`${SCR}/ir/index.json`), repCache = new Map();
const teamByName = (nm) => { const t = TEAMS.find((t) => nm === t.name) || TEAMS.find((t) => nm.endsWith(t.short)) || TEAMS.find((t) => nm.replace("LA ", "Los Angeles ") === t.name); return t ? t.id : null; };
const slotName = (ms) => { const q = 15 * 60e3; ms = Math.floor(ms / q) * q; const d = new Date(ms + etOff(ms) * 3600e3), day = d.toISOString().slice(0, 10);
  let h = d.getUTCHours(); const m = d.getUTCMinutes(), ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; return `Injury-Report_${day}_${String(h).padStart(2, "0")}_${String(m).padStart(2, "0")}${ap}`; };
const audit = { rows: 0, matched: 0 };
function report(name) { const e = IDX[name]; if (!e) return null; const k = e.dir + "/" + e.got; if (repCache.has(k)) return repCache.get(k);
  let rows; try { rows = J(`${e.dir}/parsed/${e.got}.json`); } catch { rows = null; } const m = {};
  for (const r of rows || []) { if (!r.team || !r.date) continue; const tid = teamByName(r.team); if (!tid) continue; const key = r.date + "|" + tid; const x = (m[key] ||= new Map()); audit.rows++;
    const id = nameIdx[tid]?.[norm(flip(r.player))]; if (id) { audit.matched++; x.set(id, r.status); } }
  repCache.set(k, m); return m; }
const mmdd = (day) => `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`;
const statusAt = (tipMs, minsBefore, team) => { const rep = report(slotName(tipMs - minsBefore * 60e3)); if (!rep) return null; const e = rep[mmdd(etDay(tipMs)) + "|" + team]; return (id) => (e ? e.get(id) || "unlisted" : "notInReport"); };
const FLAG = (s) => s === "Out" || s === "Doubtful";

// ---------- per-game pre-tip features
const SLOTS = [90, 60, 30];
function teamFeat(g, team, tipMs) {
  const P = prior(team, tipMs), box = BOX.get(String(g.game)), f = { b2b: P.b2b };
  const lastBox = (byTeam[team] || []).filter((b) => Date.parse(b.date) < tipMs - 3600e3).pop();
  const playedLast = new Set(lastBox ? lastBox.players.filter((p) => p.t === team && p.min > 0).map((p) => String(p.id)) : []);
  for (const S of SLOTS) { const st = statusAt(tipMs, S, team); const out = st ? P.rot.filter((o) => FLAG(st(o.id))) : [];
    f["T" + S] = { have: !!st, outN: out.length, outMin: r3(out.reduce((s, o) => s + o.avg, 0)), newOutMin: r3(out.filter((o) => playedLast.has(o.id)).reduce((s, o) => s + o.avg, 0)), out: out.map((o) => o.n) }; }
  if (box) { const played = new Set(box.players.filter((p) => p.t === team && p.min > 0).map((p) => String(p.id))); const hout = P.rot.filter((o) => !played.has(o.id));
    f.hind = { outN: hout.length, outMin: r3(hout.reduce((s, o) => s + o.avg, 0)), out: hout.map((o) => o.n) }; }
  f._P = P; return f;
}
const items = { ml: [], spread: [], prop: [] }, voids = [];
for (const g of LOG.games) {
  const tip = Date.parse(g.date), day = etDay(tip), H = String(g.home), A = String(g.away), box = BOX.get(String(g.game));
  const fH = teamFeat(g, H, tip), fA = teamFeat(g, A, tip), pm = g.proj ? g.proj.hs - g.proj.as : 0, margin = g.hs - g.as;
  const side = (t) => (t === H ? { own: fH, opp: fA, exp: pm, act: margin } : { own: fA, opp: fH, exp: -pm, act: -margin });
  for (const mk of ["ml", "spread"]) { const x = g[mk]; if (!x || !["hit", "miss"].includes(x.status)) continue; const s = side(String(x.pick));
    const it = { mk, game: g.game, day, tip, pick: String(x.pick), p: x.p, y: x.status === "hit" ? 1 : 0, line: x.line ?? null, ours: x.ours ?? null, expMargin: r3(s.exp), actMargin: s.act, b2bOwn: s.own.b2b, b2bOpp: s.opp.b2b };
    for (const S of SLOTS) { it["ownOutN" + S] = s.own["T" + S].outN; it["oppOutN" + S] = s.opp["T" + S].outN; it["ownNew" + S] = s.own["T" + S].newOutMin; it["oppNew" + S] = s.opp["T" + S].newOutMin; it["ownOutMin" + S] = s.own["T" + S].outMin; it["oppOutMin" + S] = s.opp["T" + S].outMin; it["irHave" + S] = s.own["T" + S].have && s.opp["T" + S].have; }
    it.ownOut60 = s.own.T60.out; it.oppOut60 = s.opp.T60.out;
    if (s.own.hind) { it.ownOutNHind = s.own.hind.outN; it.oppOutNHind = s.opp.hind.outN; it.ownOutHind = s.own.hind.out; it.oppOutHind = s.opp.hind.out; }
    items[mk].push(it); }
  for (const pr of g.props || []) {
    const t = String(pr.player.t), s = side(t), id = String(pr.player.id), hist = s.own._P.pl[id], bx = box?.players.find((q) => String(q.id) === id);
    const mins = hist ? hist.mins.slice(-10) : [], avgMin = mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : null;
    const sd = mins.length > 1 ? Math.sqrt(mins.reduce((a, b) => a + (b - avgMin) ** 2, 0) / (mins.length - 1)) : null;
    const st = {}; for (const S of SLOTS) { const f = statusAt(tip, S, t); st[S] = f ? f(id) : "noReport"; }
    const it = { mk: "prop", game: g.game, day, tip, name: pr.player.n, pid: id, team: t, fam: pr.fam, side: pr.side, line: pr.line, p: pr.p, actual: pr.actual ?? null, status: pr.status,
      y: pr.status === "hit" ? 1 : pr.status === "miss" ? 0 : null, expTeamMargin: r3(s.exp), actTeamMargin: s.act, b2b: s.own.b2b, priorGames: mins.length, avgMin10: r3(avgMin), sdMin10: r3(sd),
      st90: st[90], st60: st[60], st30: st[30], teamOut60: s.own.T60.outN, oppOut60: s.opp.T60.outN, min: bx ? bx.min : 0, dnp: !bx || !bx.min };
    if (pr.status === "void") voids.push(it); else if (it.y != null) items.prop.push(it);
  }
}
// ---------- stats helpers
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((m - s) / d), r3((m + s) / d)]; };
const rate = (xs) => { const h = xs.filter((c) => c.y).length; return { n: xs.length, hit: h, rate: xs.length ? r3(h / xs.length) : null, wilson95: wilson(h, xs.length) }; };
const mulberry = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function bootDiff(xs, keep, B = 2000, seed = 20261214) { // date-clustered: resample ET days; stat = kept rate - all rate
  const days = [...new Set(xs.map((x) => x.day))], byD = new Map(days.map((d) => [d, xs.filter((x) => x.day === d)])), rnd = mulberry(seed), ds = [];
  for (let b = 0; b < B; b++) { let n = 0, h = 0, kn = 0, kh = 0; for (let i = 0; i < days.length; i++) { const d = byD.get(days[Math.floor(rnd() * days.length)]); for (const x of d) { n++; h += x.y; if (keep(x)) { kn++; kh += x.y; } } }
    if (n && kn) ds.push(kh / kn - h / n); }
  ds.sort((a, b) => a - b); return ds.length ? [r3(ds[Math.floor(0.025 * ds.length)]), r3(ds[Math.floor(0.975 * ds.length)])] : null; }
function bootRate(xs, B = 2000, seed = 20261214) { const days = [...new Set(xs.map((x) => x.day))], byD = new Map(days.map((d) => [d, xs.filter((x) => x.day === d)])), rnd = mulberry(seed), ds = [];
  for (let b = 0; b < B; b++) { let n = 0, h = 0; for (let i = 0; i < days.length; i++) for (const x of byD.get(days[Math.floor(rnd() * days.length)])) { n++; h += x.y; } if (n) ds.push(h / n); }
  ds.sort((a, b) => a - b); return ds.length ? [r3(ds[Math.floor(0.025 * ds.length)]), r3(ds[Math.floor(0.975 * ds.length)])] : null; }
const isOld = (x) => x.day < FRESH, isFresh = (x) => x.day >= FRESH;
const summ = (xs, keep) => { const k = xs.filter(keep), d = xs.filter((x) => !keep(x)); return { all: rate(xs), kept: rate(k), dropped: rate(d), keptShare: r3(k.length / (xs.length || 1)), diffBootCI95_dateClustered: bootDiff(xs, keep) }; };
// declared criterion for skip/filter rules: maximise Wilson-95 lower bound of the kept hit rate on OLDER, keeping >= 50% of older volume; tie -> more kept
function strange(pool, variants, { minShare = 0.5, eligible = () => true } = {}) {
  const old = pool.filter(isOld), fr = pool.filter(isFresh);
  const sc = variants.map((v) => { const k = old.filter(v.keep); const r = rate(k); return { name: v.name, eligible: eligible(v), lb: k.length >= minShare * old.length ? r.wilson95[0] ?? -1 : -1, keptN: k.length, v }; });
  const ranked = sc.filter((s) => s.eligible).sort((a, b) => b.lb - a.lb || b.keptN - a.keptN);
  const show = (s) => ({ name: s.name, olderLB: s.lb, older: summ(old, s.v.keep), fresh: summ(fr, s.v.keep) });
  return { criterion: "max Wilson95 lower bound of kept hit rate on older days, kept >= " + minShare * 100 + "% of older volume", olderN: old.length, freshN: fr.length, variantsTried: variants.length,
    best: show(ranked[0]), runnersUp: ranked.slice(1, 4).map(show), named: Object.fromEntries(sc.filter((s) => s.v.report).map((s) => [s.name, show(s)])) };
}

// ---------- CHALLENGE 1: ML short-handed skip (decision 2 + 11), pre-tip report vs hindsight box absences
const ml = items.ml.filter((x) => x.irHave60), mlV = [{ name: "none", keep: () => true, report: 1 }];
for (const S of SLOTS) {
  for (const K of [1, 2, 3, 4]) mlV.push({ name: `BS10_oppOut>${K}_T${S}`, keep: (x) => !(x["oppOutN" + S] > K), report: K === 3 && S === 60 });
  for (const X of [10, 15, 20, 25]) { mlV.push({ name: `BS06_ownNetNewMin>=${X}_T${S}`, keep: (x) => !(x["ownNew" + S] - x["oppNew" + S] >= X), report: X === 15 && S === 30 });
    mlV.push({ name: `own_outMin>=${X + 20}_T${S}`, keep: (x) => !(x["ownOutMin" + S] >= X + 20) }); }
  mlV.push({ name: `both_BS10k3_BS06x15_T${S}`, keep: (x) => !(x["oppOutN" + S] > 3) && !(x["ownNew" + S] - x["oppNew" + S] >= 15), report: S === 60 });
}
for (const K of [1, 2, 3]) mlV.push({ name: `HINDSIGHT_BS10_oppOut>${K}_box`, keep: (x) => !(x.oppOutNHind > K), hind: 1, report: K === 3 });
const C1 = strange(ml, mlV, { eligible: (v) => !v.hind });
C1.leanSubset_p55 = strange(ml.filter((x) => x.p >= 0.55), mlV, { eligible: (v) => !v.hind });
C1.agreement_preVsHind = (() => { const a = ml.filter((x) => x.oppOutNHind != null); const pre = (x) => x.oppOutN60 > 3, hi = (x) => x.oppOutNHind > 3;
  return { n: a.length, hindFlag: a.filter(hi).length, preFlagT60: a.filter(pre).length, both: a.filter((x) => pre(x) && hi(x)).length, oppOutMeanHind: r3(a.reduce((s, x) => s + x.oppOutNHind, 0) / a.length), oppOutMeanT60: r3(a.reduce((s, x) => s + x.oppOutN60, 0) / a.length) }; })();
C1.irMatch = { rows: audit.rows, matched: audit.matched };

// ---------- CHALLENGE 2: spreads (decision 1) and ML calibration shrink (decision 9) on the published log
const sp = items.spread;
const spV = [{ name: "current_all", keep: () => true, report: 1 }, { name: "dogSideOnly", keep: (x) => x.line > 0, report: 1 }, { name: "favSideOnly", keep: (x) => x.line < 0, report: 1 }];
for (const G of [1, 2, 3, 5]) { spV.push({ name: `gap>=${G}`, keep: (x) => x.ours + x.line >= G, report: G === 3 }); spV.push({ name: `dog_gap>=${G}`, keep: (x) => x.line > 0 && x.ours + x.line >= G }); }
for (const X of [10, 15, 20, 25]) { spV.push({ name: `dog_and_BS06_ownNetNewMin<${X}_T30`, keep: (x) => x.line > 0 && !(x.ownNew30 - x.oppNew30 >= X), report: X === 15 });
  spV.push({ name: `dog_and_ownOutMin<${X + 20}_T60`, keep: (x) => x.line > 0 && !(x.ownOutMin60 >= X + 20) }); }
const C2spread = strange(sp, spV, { minShare: 0.2 });
C2spread.breakEven_110 = 0.524;
C2spread.bySide = { older: { dog: rate(sp.filter((x) => isOld(x) && x.line > 0)), fav: rate(sp.filter((x) => isOld(x) && x.line < 0)) }, fresh: { dog: rate(sp.filter((x) => isFresh(x) && x.line > 0)), fav: rate(sp.filter((x) => isFresh(x) && x.line < 0)) },
  freshDogRateBootCI95: bootRate(sp.filter((x) => isFresh(x) && x.line > 0)), olderDogRateBootCI95: bootRate(sp.filter((x) => isOld(x) && x.line > 0)) };
const brier = (xs, s) => r3(xs.reduce((a, x) => a + (0.5 + s * (x.p - 0.5) - x.y) ** 2, 0) / xs.length);
const mlAll = items.ml, mlOld = mlAll.filter(isOld), mlFr = mlAll.filter(isFresh), shrinks = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
const shrinkTab = shrinks.map((s) => ({ s, olderBrier: brier(mlOld, s), freshBrier: brier(mlFr, s) })), bestS = [...shrinkTab].sort((a, b) => a.olderBrier - b.olderBrier || b.s - a.s)[0];
const calBucket = (xs) => [[0.5, 0.6], [0.6, 0.7], [0.7, 1.01]].map(([a, b]) => { const z = xs.filter((x) => x.p >= a && x.p < b); return { bucket: a + "-" + b, n: z.length, meanP: z.length ? r3(z.reduce((s, x) => s + x.p, 0) / z.length) : null, hitRate: rate(z).rate }; });
const C2ml = { criterion: "shrink s in p'=0.5+s(p-0.5) minimising Brier on older days", table: shrinkTab, chosenOnOlder: bestS, freshAtChosen: brier(mlFr, bestS.s), freshAtNoShrink: brier(mlFr, 1),
  meanStatedVsHit: { older: { meanP: r3(mlOld.reduce((s, x) => s + x.p, 0) / mlOld.length), hit: rate(mlOld).rate }, fresh: { meanP: r3(mlFr.reduce((s, x) => s + x.p, 0) / mlFr.length), hit: rate(mlFr).rate } },
  buckets: { older: calBucket(mlOld), fresh: calBucket(mlFr) } };

// ---------- CHALLENGE 3: props — pre-tip filters vs fresh misses (decisions 3, 4, 7)
const pr = items.prop;
const prV = [{ name: "none", keep: () => true, report: 1 }, { name: "drop_ast_over_p>=0.70 (BS-04)", keep: (x) => !(x.fam === "ast" && x.side === "over" && x.p >= 0.7), report: 1 },
  { name: "drop_player_Questionable_T60", keep: (x) => x.st60 !== "Questionable", report: 1 }, { name: "drop_player_QorWorse_T90", keep: (x) => !["Questionable", "Doubtful", "Out"].includes(x.st90) },
  { name: "drop_overs_b2b", keep: (x) => !(x.side === "over" && x.b2b) }, { name: "drop_overs_sdMin10>6", keep: (x) => !(x.side === "over" && x.sdMin10 > 6) }];
for (const B of [8, 10, 12, 15]) prV.push({ name: `drop_overs_|expMargin|>=${B}`, keep: (x) => !(x.side === "over" && Math.abs(x.expTeamMargin) >= B), report: B === 10 });
for (const P of [0.6, 0.65, 0.7]) prV.push({ name: `only_p>=${P}`, keep: (x) => x.p >= P });
for (const N of [3, 4, 5]) prV.push({ name: `drop_overs_teamOut60>=${N}`, keep: (x) => !(x.side === "over" && x.teamOut60 >= N) });
const C3 = strange(pr, prV);
const famSide = {}; for (const x of pr) { const k = x.fam + "_" + x.side; (famSide[k] ||= { older: [], fresh: [] })[isOld(x) ? "older" : "fresh"].push(x); }
C3.byFamSide = Object.fromEntries(Object.entries(famSide).map(([k, v]) => [k, { older: rate(v.older), fresh: rate(v.fresh), olderMeanP: r3(v.older.reduce((s, x) => s + x.p, 0) / (v.older.length || 1)), freshMeanP: r3(v.fresh.reduce((s, x) => s + x.p, 0) / (v.fresh.length || 1)) }]));
C3.overallCalib = { older: { meanP: r3(pr.filter(isOld).reduce((a, x) => a + x.p, 0) / pr.filter(isOld).length), hit: rate(pr.filter(isOld)).rate }, fresh: { meanP: r3(pr.filter(isFresh).reduce((a, x) => a + x.p, 0) / pr.filter(isFresh).length), hit: rate(pr.filter(isFresh)).rate } };
C3.ptsCalib = { older: calBucket(pr.filter((x) => isOld(x) && x.fam === "pts")), fresh: calBucket(pr.filter((x) => isFresh(x) && x.fam === "pts")) };
C3.voids = { n: voids.length, flaggedOutOrDoubtful: { T90: voids.filter((v) => FLAG(v.st90)).length, T60: voids.filter((v) => FLAG(v.st60)).length, T30: voids.filter((v) => FLAG(v.st30)).length },
  list: voids.map((v) => ({ day: v.day, name: v.name, fam: v.fam, side: v.side, st90: v.st90, st60: v.st60, st30: v.st30 })) };
C3.dnpGraded = pr.filter((x) => x.dnp).map((x) => ({ day: x.day, name: x.name, fam: x.fam, side: x.side, y: x.y, st60: x.st60, st30: x.st30 }));

// ---------- REVERSE ANALYSIS of fresh misses: what was known pre-tip, what happened, which proposed rule catches it
const RULES = {
  ml_BS10_oppOut3_T60: (x) => x.mk === "ml" && x.oppOutN60 > 3,
  ml_BS06_net15_T30: (x) => x.mk === "ml" && x.ownNew30 - x.oppNew30 >= 15,
  spread_dogOnly: (x) => x.mk === "spread" && x.line < 0,
  spread_keepOut: (x) => x.mk === "spread",
  prop_ast_over_p70: (x) => x.mk === "prop" && x.fam === "ast" && x.side === "over" && x.p >= 0.7,
  prop_Q_T60: (x) => x.mk === "prop" && x.st60 === "Questionable",
  prop_over_blowout10: (x) => x.mk === "prop" && x.side === "over" && Math.abs(x.expTeamMargin) >= 10,
  prop_voidOutT30: (x) => x.mk === "prop" && FLAG(x.st30),
};
function happened(x) {
  if (x.mk === "prop") { if (x.dnp) return "playerDNP"; const r = x.avgMin10 ? x.min / x.avgMin10 : null;
    if (x.side === "over" && r != null && r < 0.8) return Math.abs(x.actTeamMargin) >= 18 ? "minutesCut_blowout" : "minutesShort";
    if (x.side === "under" && r != null && r > 1.2) return "minutesLong";
    const by = x.side === "over" ? x.line - x.actual : x.actual - x.line; return by <= (x.fam === "pts" ? 2.5 : 1) ? "nearMiss" : "rateMiss"; }
  const m = x.mk === "ml" ? x.actMargin : x.actMargin + x.line; return m >= -5 ? "closeGame" : m <= -15 ? "beatenBy15plus" : "beatenBy6to15"; }
const freshAll = [...items.ml, ...items.spread, ...items.prop].filter(isFresh), freshMiss = freshAll.filter((x) => !x.y);
const reverse = freshMiss.map((x) => ({ day: x.day, game: x.game, mk: x.mk, pick: x.mk === "prop" ? `${x.name} ${x.fam} ${x.side} ${x.line}` : x.pick, line: x.line, p: x.p,
  preTip: x.mk === "prop" ? { st60: x.st60, st30: x.st30, b2b: x.b2b, avgMin10: x.avgMin10, sdMin10: x.sdMin10, expTeamMargin: x.expTeamMargin, teamOut60: x.teamOut60 }
    : { ownOutT60: x.ownOut60, oppOutT60: x.oppOut60, ownNewMinT30: x.ownNew30, oppNewMinT30: x.oppNew30, expMargin: x.expMargin, b2bOwn: x.b2bOwn, b2bOpp: x.b2bOpp },
  happened: happened(x), outcome: x.mk === "prop" ? { actual: x.actual, min: x.min } : { margin: x.actMargin, hindOwnOut: x.ownOutHind, hindOppOut: x.oppOutHind },
  caughtBy: Object.entries(RULES).filter(([, f]) => f(x)).map(([k]) => k) }));
const ruleLedger = Object.fromEntries(Object.entries(RULES).map(([k, f]) => { const fr = freshAll.filter(f), od = [...items.ml, ...items.spread, ...items.prop].filter(isOld).filter(f);
  return [k, { fresh_flagged: fr.length, fresh_missesCaught: fr.filter((x) => !x.y).length, fresh_hitsLost: fr.filter((x) => x.y).length, older_flagged: od.length, older_missesCaught: od.filter((x) => !x.y).length, older_hitsLost: od.filter((x) => x.y).length }]; }));
const happenedTally = {}; for (const r of reverse) { const k = r.mk + ":" + r.happened; happenedTally[k] = (happenedTally[k] || 0) + 1; }
const uncaught = reverse.filter((r) => !r.caughtBy.filter((c) => c !== "spread_keepOut").length).length;

const res = { made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-10-fetch.mjs && node scripts/bs2r2-nba-10-analyze.mjs " + FRESH,
  inputs: { logUpdated: LOG.updated, logGames: LOG.games.length, freshFrom: FRESH, freshDays: [...new Set(freshAll.map((x) => x.day))].sort(), olderDays: [...new Set([...items.ml].filter(isOld).map((x) => x.day))].length,
    counts: { ml: items.ml.length, mlWithIR: ml.length, spread: sp.length, prop: pr.length, voids: voids.length } },
  freshRecord: { ml: rate(items.ml.filter(isFresh)), spread: rate(sp.filter(isFresh)), prop: rate(pr.filter(isFresh)) }, olderRecord: { ml: rate(mlOld), spread: rate(sp.filter(isOld)), prop: rate(pr.filter(isOld)) },
  C1_mlShortHandedSkip: C1, C2_spreads: C2spread, C2_mlShrink: C2ml, C3_props: C3,
  reverse: { freshMisses: reverse.length, happenedTally, missesNoProposedRuleCatches_exclKeepOut: uncaught, ruleLedger, list: reverse } };
fs.writeFileSync(path.join(ROOT, "data", "bs2r2-nba-10-analyze.json"), JSON.stringify(res, null, 1));
const brief = (s) => s && ({ name: s.name, olderLB: s.olderLB, olderKept: s.older.kept, olderAll: s.older.all.rate, olderDiffCI: s.older.diffBootCI95_dateClustered, freshKept: s.fresh.kept, freshAll: s.fresh.all.rate, freshDiffCI: s.fresh.diffBootCI95_dateClustered });
console.log(JSON.stringify({ inputs: res.inputs, freshRecord: res.freshRecord, olderRecord: res.olderRecord,
  C1: { best: brief(C1.best), runnersUp: C1.runnersUp.map(brief), named: Object.values(C1.named).map(brief), agree: C1.agreement_preVsHind, irMatch: C1.irMatch, lean: brief(C1.leanSubset_p55.best) },
  C2spread: { best: brief(C2spread.best), runnersUp: C2spread.runnersUp.map(brief), named: Object.values(C2spread.named).map(brief), bySide: C2spread.bySide }, C2ml: { chosen: C2ml.chosenOnOlder, freshAtChosen: C2ml.freshAtChosen, freshAtNoShrink: C2ml.freshAtNoShrink, mean: C2ml.meanStatedVsHit },
  C3: { best: brief(C3.best), runnersUp: C3.runnersUp.map(brief), named: Object.values(C3.named).map(brief), voids: C3.voids.flaggedOutOrDoubtful, voidN: C3.voids.n, dnpGraded: C3.dnpGraded.length },
  reverse: { n: reverse.length, happenedTally, uncaught, ruleLedger } }, null, 1));
