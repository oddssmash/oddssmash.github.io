// t70-nba-publish (2026-12-14): the published NBA Top picks. Applies the stored T70 calibration and portfolio A
// (data/t70-nba-portfolio.json rules.portfolioA) to the upcoming games, with the owner's audit rules on top:
//   - totals dropped (portfolio A totals went 2/6 on the newer games; RC-N1 found no total edge),
//   - spreads only when |our margin - book line| >= 3 (RC-N1: lay-points 7/25); portfolio A excludes spreads anyway,
//   - props: projection within 30% of the line, and no overs on cold-form players (RC-N2: chances overconfident),
//   - never a calibrated chance under 50% (portfolio A lets assists overs through at any chance; none of the newer test picks were under 50%).
// Then freezes each pick at the last run before tip-off, grades it from the box score and writes:
//   public/data/top-picks.json  (today's picks, calibrated chance, "based on N games")
//   public/data/hitrate.json    ({ all, priced155, byMarket, window, sampleGames, updated })
//   data/t70-ledger.json        (kept between runs)
// Sportsbook data is never a model input: lines only choose what is graded; prices only filter the 1.55 count and are shown.
// Pre-tip void rule (re-checked every run from T-60 to T-30; CI runs every 10 minutes within 45 minutes of a tip): a pending
// published player prop whose player is listed Out on the newest official NBA injury report before tip-off (injuries.json entry
// with source "nba-injury-report" for that game's ET date) is voided and taken off the
// page (status "void", voidReason). If a newer report clears the player before tip-off, the pick comes back. Voids are never graded.
// Absences used by the back-test (--check, --seed, --refit) are pre-tip only: Out / Doubtful on the official report at T-30
// (data/nba-t30-absences.json, shared with the props formula); a game with no report there has unknown absences (no one out). Never the box score.
// Runs after props-lab.mjs and picks-ledger.mjs. Usage: node scripts/t70-nba-publish.mjs   (--check: newer-games test of the extra rules;
// --check --seed: store that test as the ledger's starting record; --refit: re-fit the game model's avD term and the moneyline
// calibration with pre-tip absences and print before/after (add --save to write them into data/t70-nba-portfolio.json rules; NOT
// applied 2026-12-14: the decider, data/decide-nba.json finalConfig.t70, keeps the stored rules and adds the 0.85 ML logit shrink); --check and --refit need the mainline log, ML_LOG)
import fs from "node:fs";
import path from "node:path";
import { ROOT, LOGF, RULESF, rd, r3, sig, loadGames, replay, candidatesFor, calP, calX, PRIOR, fitLogit, fitOLS, FILTERS, decOf, ODDS_FLOOR } from "./t70-nba-lib.mjs";

const DATA = path.join(ROOT, "data"), PUB = path.join(ROOT, "public", "data");
const read = (f, d = null) => { try { return rd(f); } catch { return d; } };
const write = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + ".tmp"; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };
const SEASON_START = "2026-10-20";
const R = rd(RULESF), RULES = R.rules;
// portfolio A without totals (and spreads stay excluded)
const PORT = { ...RULES.portfolioA, total: { exclude: true, why: "dropped: 2/6 on newer games, no total edge in RC-N1" } };
const guards = (c) => {
  if (c.mk === "total") return false;
  if (c.mk === "spread") return false; // spreads: reference only, never a published pick (BS-02 / decider)
  if (c.mk === "prop") return FILTERS.gap30(c) && FILTERS.notCold(c);
  return true;
};
const pass = (c) => { const o = PORT[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, { calib: RULES.calib }); return c.calP != null && c.calP >= Math.max(0.5, o.threshold) && FILTERS[o.filter](c) && guards(c); }; // never publish a side we rate under 50%
const testedN = (seg) => { const o = RULES.portfolioA[seg]; const nw = R.A_allMarkets?.perMarketNewer?.[seg]; return { olderPicks: o?.olderN ?? null, olderHit: o?.olderHit ?? null, newerPicks: nw?.n ?? null, newerHit: nw?.hit ?? null }; };
// 95% RANGE BY GAME (Gambling Lord QA 2026-12-15, item 6): picks on the same game tend to win or lose together, so the
// back-test range resamples whole games (cluster bootstrap, 2000 resamples, fixed seed) instead of treating picks as
// independent (Wilson). rows = [[gameId, 1 hit / 0 miss], ...]. Display only: it never changes which picks are selected.
const BOOT_N = 2000, BOOT_SEED = 20261215, CI_METHOD = `resampled by game (cluster bootstrap, ${BOOT_N} resamples, seed ${BOOT_SEED})`;
function clusterCI(rows) {
  if (!rows?.length) return [null, null];
  const by = new Map(); for (const [g, y] of rows) { const a = by.get(String(g)) || [0, 0]; a[0] += y ? 1 : 0; a[1]++; by.set(String(g), a); }
  const G = [...by.values()], k = G.length; let s = BOOT_SEED >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const rates = []; for (let b = 0; b < BOOT_N; b++) { let h = 0, n = 0; for (let i = 0; i < k; i++) { const c = G[Math.floor(rnd() * k)]; h += c[0]; n += c[1]; } rates.push(h / n); }
  rates.sort((a, b) => a - b); return [r3(rates[Math.floor(0.025 * BOOT_N)]), r3(rates[Math.ceil(0.975 * BOOT_N) - 1])];
}
const MK = { ml: "Moneyline", spread: "Spread", total: "Total", prop_pts_over: "Points over", prop_pts_under: "Points under", prop_reb_over: "Rebounds over", prop_ast_over: "Assists over", prop_tpm_over: "Threes over", prop_other_under: "Rebounds/assists/threes under" };

// ---------------------------------------------------------------- pre-tip absences (official report at T-30)
// one shared source with the props formula: data/nba-t30-absences.json (scripts/props-t30.mjs), Out / Doubtful at T-30
const PRETIP = read(path.join(DATA, "nba-t30-absences.json"), { games: {} }).games || {};
function preTipAbsent(gid) { const t = PRETIP[String(gid)]?.teams; if (!t) return () => false; // no report: unknown, no one out
  const s = new Set(Object.values(t).flat().map(String)); return (id) => s.has(String(id)); }

// ---------------------------------------------------------------- --refit: game-model avD term and ML calibration on pre-tip absences
// Same rows as t70-nba-portfolio.mjs (history before the cut day for the game model; graded log games before the cut for the ML
// calibration), with the absence test switched from "not in tonight's box" (known only after tip-off) to the T-30 report.
if (process.argv.includes("--refit")) {
  const LOG = rd(LOGF), LG = new Map(LOG.games.map((g) => [String(g.game), g])), CUT = R.cutDay, games = loadGames();
  const fitGame = (absOf) => { const hist = []; replay(games, (g, ctx) => { const day = g.date.slice(0, 10); if (day >= CUT || ![2, 3].includes(g.stype)) return;
      const tf = ctx.team(String(g.home), String(g.away), day, g.season, absOf(g)); if (tf.nH < 3 || tf.nA < 3) return; hist.push({ x: [1, tf.mNet, tf.eloD, tf.avD], y: g.hs > g.as ? 1 : 0, m: g.hs - g.as }); });
    return { mlB: fitLogit(hist.map((h) => h.x), hist.map((h) => h.y), 0), marB: fitOLS(hist.map((h) => h.x), hist.map((h) => h.m)), rows: hist.length, rowsWithAbs: hist.filter((h) => h.x[3] !== 0).length }; };
  const boxAbs = (g) => { const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id))); return (id) => !play.has(String(id)); };
  const preAbs = (g) => preTipAbsent(g.id);
  const old = { model: RULES.modelBoxAbsence || RULES.model, calibMl: RULES.calibMlBoxAbsence || RULES.calib.ml };
  const refit = fitGame(preAbs), refitBox = fitGame(boxAbs);
  const mlCands = (model, absOf) => { const C = []; replay(games, (g, ctx) => { const lg = LG.get(String(g.id)); if (!lg) return;
      for (const c of candidatesFor(lg, ctx, absOf(g), model, g.season)) if (c.mk === "ml" && c.y != null) C.push(c); }); return C; };
  const Cpre = mlCands({ mlB: refit.mlB, marB: refit.marB }, preAbs), olderPre = Cpre.filter((c) => c.day < CUT);
  const calibMl = fitLogit(olderPre.map(calX), olderPre.map((c) => c.y), 2, PRIOR("ml"));
  const Cold = mlCands(old.model, boxAbs), ColdPre = mlCands(old.model, preAbs);
  const o = RULES.portfolioA.ml, thr = o && !o.exclude ? o.threshold : 0.55;
  const score = (C, b) => { const res = {}; for (const h of ["older", "newer"]) { const xs = C.filter((c) => (c.day < CUT) === (h === "older")).map((c) => ({ ...c, calP: sig(calX(c).reduce((a, v, j) => a + v * b[j], 0)) }));
      const k = xs.filter((c) => c.calP >= Math.max(0.5, thr)), n = xs.length, brier = n ? xs.reduce((a, c) => a + (c.calP - c.y) ** 2, 0) / n : null;
      res[h] = { candidates: n, brier: r3(brier), statedMean: n ? r3(xs.reduce((a, c) => a + c.calP, 0) / n) : null, realMean: n ? r3(xs.reduce((a, c) => a + c.y, 0) / n) : null, picks: k.length, hit: k.filter((c) => c.y).length, rate: k.length ? r3(k.filter((c) => c.y).length / k.length) : null }; } return res; };
  const report = { made: new Date().toISOString(), cutDay: CUT, preTipGames: Object.values(PRETIP).filter((x) => x.t30).length,
    gameModel: { before_boxAbsence: { mlB: old.model.mlB.map(r3), marB: old.model.marB.map(r3) }, refit_boxAbsence_sameCode: { mlB: refitBox.mlB.map(r3), marB: refitBox.marB.map(r3), rows: refitBox.rows, rowsWithAbs: refitBox.rowsWithAbs },
      after_preTipT30: { mlB: refit.mlB.map(r3), marB: refit.marB.map(r3), rows: refit.rows, rowsWithAbs: refit.rowsWithAbs }, order: "intercept, mNet, eloD, avD" },
    mlCalibration: { before: old.calibMl.map(r3), after: calibMl.map(r3) },
    mlPortfolio: { threshold: thr, before_boxAbsence: score(Cold, old.calibMl), oldModel_preTipAbsence: score(ColdPre, old.calibMl), after_preTip: score(Cpre, calibMl) } };
  console.log(JSON.stringify(report, null, 1));
  if (process.argv.includes("--save")) { const full = rd(RULESF); full.rules.modelBoxAbsence ||= full.rules.model; full.rules.calibMlBoxAbsence ||= full.rules.calib.ml;
    full.rules.model = { mlB: refit.mlB, marB: refit.marB }; full.rules.calib.ml = calibMl; full.preTipRefit = report; fs.writeFileSync(RULESF + ".tmp", JSON.stringify(full, null, 1)); fs.renameSync(RULESF + ".tmp", RULESF); console.log("saved rules.model and rules.calib.ml (old values kept in rules.modelBoxAbsence / rules.calibMlBoxAbsence)"); }
  process.exit(0);
}

// ---------------------------------------------------------------- --check: do the extra guards hurt on the newer games?
if (process.argv.includes("--check")) {
  const LOG = rd(LOGF), LG = new Map(LOG.games.map((g) => [String(g.game), g]));
  const C = []; replay(loadGames(), (g, ctx) => { const lg = LG.get(String(g.id)); if (!lg) return;
    for (const c of candidatesFor(lg, ctx, preTipAbsent(g.id), RULES.model, g.season)) if (c.y != null && c.day >= R.cutDay) C.push(c); });
  const base = C.filter((c) => { const o = RULES.portfolioA[c.seg]; if (!o || o.exclude) return false; c.calP = calP(c, { calib: RULES.calib }); return c.calP >= o.threshold && FILTERS[o.filter](c); });
  const rate = (xs) => ({ n: xs.length, hit: xs.filter((c) => c.y).length, rate: r3(xs.filter((c) => c.y).length / Math.max(1, xs.length)) });
  const noTot = base.filter((c) => c.mk !== "total"), full = base.filter(guards);
  // --seed: store these out-of-sample graded picks (the exact published rules on the newer 40%) as the ledger's starting record
  if (process.argv.includes("--seed")) { const LEDF = path.join(DATA, "t70-ledger.json"), led = read(LEDF, { format: 1, picks: {} });
    for (const k of Object.keys(led.picks)) if (led.picks[k].src === "walk-forward test") delete led.picks[k];
    const odd = rd(path.join(DATA, "odds.json")).closing || {};
    for (const c of full) { const o = c.mk === "ml" ? decOf(LG.get(c.game)?.ml?.odds ?? null) : null, s = c.sample || {};
      led.picks["seed|" + [c.game, c.mk, c.pid || "game", c.fam || "", c.side || "", c.line ?? ""].join("|")] = { game: c.game, date: c.day + "T00:00Z", home: c.home, away: c.away, market: c.seg, pick: c.mk === "prop" ? c.name : c.pick,
        player: c.mk === "prop" ? { id: c.pid, n: c.name, t: c.team } : null, fam: c.fam || (c.mk === "ml" ? "winner" : c.mk), side: c.side || null, line: c.line ?? null, calP: r3(c.calP), formulasAgree: `${c.agree}/${c.agreeMax}`,
        basedOnGames: c.mk === "prop" ? s.playerGamesThisSeason : Math.min(s.homeTeamGames ?? 0, s.awayTeamGames ?? 0), actual: c.actual ?? null, status: c.y ? "hit" : "miss",
        odds: o != null ? r3(o) : null, prices: c.mk === "prop" ? odd[c.game]?.propPrices?.[c.pid]?.[c.fam] || null : null, priceSrc: o != null ? "closing (mainline log)" : null, src: "walk-forward test" }; }
    const wil = (h, n) => { if (!n) return [null, null]; const z = 1.96, q = h / n, d = 1 + z * z / n, m = (q + z * z / (2 * n)) / d, w = (z * Math.sqrt(q * (1 - q) / n + z * z / (4 * n * n))) / d; return [r3(m - w), r3(m + w)]; };
    led.seeded = { from: R.cutDay, rulesMade: R.made, picks: full.length, asFitted: { ...rate(base), ci95: wil(rate(base).hit, rate(base).n) }, minusTotals: { ...rate(noTot), ci95: wil(rate(noTot).hit, rate(noTot).n) }, note: "asFitted = portfolio A exactly as fitted before " + R.cutDay + ". The totals drop was decided after seeing these same days, so the current-rules figure is optimistic; asFitted is the honest headline." }; write(LEDF, led); console.log("seeded", full.length); }
  // --cluster: store the per-game rows of the as-fitted and minus-totals back-tests in the ledger (picks untouched), so every
  // publish run can resample them by game for the 95% range
  if (process.argv.includes("--cluster")) { const LEDF = path.join(DATA, "t70-ledger.json"), led = read(LEDF, { format: 1, picks: {} });
    if (!led.seeded) { console.log("no seeded back-test in the ledger; run --check --seed first"); process.exit(1); }
    const rowsOf = (xs) => xs.map((c) => [String(c.game), c.y ? 1 : 0]);
    led.seeded.asFittedRows = rowsOf(base); led.seeded.minusTotalsRows = rowsOf(noTot);
    led.seeded.asFitted.ci95Wilson = led.seeded.asFitted.ci95Wilson || led.seeded.asFitted.ci95; led.seeded.asFitted.ci95 = clusterCI(led.seeded.asFittedRows); led.seeded.asFitted.ci95Method = CI_METHOD;
    led.seeded.minusTotals.ci95Wilson = led.seeded.minusTotals.ci95Wilson || led.seeded.minusTotals.ci95; led.seeded.minusTotals.ci95 = clusterCI(led.seeded.minusTotalsRows); led.seeded.minusTotals.ci95Method = CI_METHOD;
    write(LEDF, led); console.log("cluster rows stored:", base.length, "as fitted on", new Set(base.map((c) => c.game)).size, "games; 95%", led.seeded.asFitted.ci95, "(Wilson", led.seeded.asFitted.ci95Wilson + ")"); }
  console.log(JSON.stringify({ newerFrom: R.cutDay, portfolioA: rate(base), minusTotals: rate(noTot), minusTotalsPlusPropGuards: rate(full), droppedByGuards: noTot.filter((c) => !guards(c)).map((c) => ({ seg: c.seg, name: c.name, y: c.y })) }, null, 1));
  process.exit(0);
}

// ---------------------------------------------------------------- upcoming candidates
const now = Date.now();
const UP = read(path.join(PUB, "upcoming.json"), []), ODD = read(path.join(DATA, "odds.json"), { games: {}, closing: {} }), PTOP = read(path.join(PUB, "props-top.json"), null);
// ML calibration (data/decide-nba.json finalConfig.mlCalibration): the shown ML chance is sig(0.85 x logit(calibrated chance)).
// Selection keeps the stored, tested rules (threshold on the calibrated chance, as in the 31/42 back-test); only the stated chance moves.
const ML_SHRINK = 0.85, shrink = (p) => { const q = Math.min(0.999, Math.max(0.001, p)); return 1 / (1 + Math.exp(-ML_SHRINK * Math.log(q / (1 - q)))); };
const etDay = (iso) => new Date(Date.parse(iso) - 5 * 3600e3).toISOString().slice(0, 10);
const repDay = (d) => { const m = String(d || "").match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[1]}-${m[2]}` : ""; };
const INJ = read(path.join(DATA, "injuries.json"), { list: [] }).list || [];
// absences for upcoming games: Out / Doubtful on the injury list (official report entries win over ESPN, scripts/fetch.mjs)
const OUT = new Set(INJ.filter((x) => /^(out|doubtful)$/i.test(x.status)).map((x) => String(x.id)));
// official report status of a player for one game (newest report before tip-off): the injuries.json report entry for that ET date
function officialStatus(pid, gid, dateIso) { void gid;
  const e = INJ.find((x) => String(x.id) === String(pid) && x.source === "nba-injury-report" && repDay(x.reportGame?.date) === etDay(dateIso));
  return e && Date.parse(e.reportTime || 0) < Date.parse(dateIso) ? { status: e.status, at: e.reportTime } : null;
}
const games = loadGames(), ctx = replay(games, null);
// games this season and games with his current team (player picks), for the "based on N games (M with current team)" label
const seasonBoxes = games.filter((g) => g.date.slice(0, 10) >= SEASON_START && [2, 3, 5].includes(g.stype));
const gamesOf = (pid, tid) => { let n = 0, m = 0; for (const g of seasonBoxes) { const p = g.players.find((x) => String(x.id) === String(pid) && x.min > 0); if (p) { n++; if (String(p.t) === String(tid)) m++; } } return { n, withTeam: m }; };
const lgs = new Map();
for (const u of UP) { if (!u?.pred || Date.parse(u.date) <= now || Date.parse(u.date) > now + 2 * 864e5) continue; const ph = u.pred.pHomeUnshrunk ?? u.pred.pHome, home = String(u.home), away = String(u.away), o = ODD.games?.[u.id];
  const lg = { game: String(u.id), date: u.date, home, away, ml: { pick: ph >= 0.5 ? home : away, p: Math.max(ph, 1 - ph), odds: o ? (ph >= 0.5 ? o.mlHome : o.mlAway) : null }, props: [] };
  if (o && Number.isFinite(o.spreadHome)) { const pm = u.pred.hs - u.pred.as, hc = pm + o.spreadHome > 0; lg.spread = { pick: hc ? home : away, line: hc ? o.spreadHome : -o.spreadHome, ours: r3(hc ? pm : -pm) }; }
  lgs.set(lg.game, lg); }
const pricesOf = new Map();
for (const x of PTOP?.all || []) { const lg = lgs.get(String(x.game)); if (!lg) continue; lg.props.push({ player: { id: String(x.player.id), n: x.player.n, t: String(x.player.t) }, fam: x.fam, line: x.line, side: x.side, p: x.p });
  pricesOf.set([x.game, x.player.id, x.fam].join("|"), { prices: x.prices || null, qa: x.qa?.pass ?? null, mean: x.mean }); }
const picks = [];
for (const lg of lgs.values()) for (const c of candidatesFor(lg, ctx, (id) => OUT.has(String(id)), RULES.model, ctx.season)) {
  if (!pass(c)) continue;
  if (c.mk === "prop" && OUT.has(String(c.pid))) continue; // listed Out / Doubtful: no prop on him
  const pr = c.mk === "prop" ? pricesOf.get([c.game, c.pid, c.fam].join("|")) : null;
  if (c.mk === "prop" && pr && pr.qa === false) continue; // props-lab data checks (games, minutes, line range, fresh, not questionable)
  const s = c.sample || {}, basedOn = c.mk === "prop" ? s.playerGamesThisSeason : Math.min(s.homeTeamGames ?? 0, s.awayTeamGames ?? 0);
  const gw = c.mk === "prop" ? gamesOf(c.pid, c.team) : null;
  picks.push({ key: [c.game, c.mk, c.pid || "game", c.fam || "", c.side || "", c.line ?? ""].join("|"), game: c.game, date: lg.date, home: c.home, away: c.away, market: c.seg, marketLabel: MK[c.seg] || c.seg,
    pick: c.mk === "prop" ? c.name : c.pick, player: c.mk === "prop" ? { id: c.pid, n: c.name, t: c.team } : null, fam: c.fam || (c.mk === "ml" ? "winner" : c.mk), side: c.side || null, line: c.line ?? null,
    calP: r3(c.mk === "ml" ? shrink(c.calP) : c.calP), calPUnshrunk: c.mk === "ml" ? r3(c.calP) : undefined, formulasAgree: `${c.agree}/${c.agreeMax}`, basedOnGames: basedOn ?? null,
    windowLabel: "This season", gamesWithTeam: gw ? gw.withTeam : null, sample: s, tested: testedN(c.seg),
    odds: c.mk === "ml" ? r3(decOf(lg.ml.odds)) : null, prices: pr?.prices || null, projection: pr?.mean ?? null });
}
picks.sort((a, b) => a.date.localeCompare(b.date) || b.calP - a.calP);

// ---------------------------------------------------------------- ledger: freeze before tip, void Out players, grade after
const LEDF = path.join(DATA, "t70-ledger.json"), led = read(LEDF, { format: 1, picks: {} });
const officialVoid = (p) => p.status === "void" && /^official/.test(p.voidReason || "");
// DNP void: the player was missing from the box score or played 0 minutes (graded after the final). Counted and listed apart from
// the official-report voids so the published record shows them (hitrate.json published.voidedDnp / voidedDnpList).
const dnpVoid = (p) => p.status === "void" && p.voidReason === "did not play";
for (const p of picks) { const prev = led.picks[p.key]; if (prev && prev.status !== "pending" && !(officialVoid(prev) && Date.parse(prev.date) > now)) continue; led.picks[p.key] = { ...p, status: "pending", frozen: new Date(now).toISOString(), src: "published" }; }
const onList = new Set(picks.map((p) => p.key));
let voided = 0;
for (const [k, p] of Object.entries(led.picks)) {
  if (p.src !== "published" || Date.parse(p.date) <= now) continue;
  // VOID RULE: a pending player pick whose player is Out on the newest official report before tip-off is voided and hidden
  if (p.player && (p.status === "pending" || officialVoid(p))) { const st = officialStatus(p.player.id, p.game, p.date);
    if (st && st.status === "Out") { if (p.status !== "void") voided++; p.status = "void"; p.voidReason = `official injury report ${st.at}: Out`; p.voidedAt ||= new Date(now).toISOString(); continue; } }
  if (p.status === "pending" && !onList.has(k)) delete led.picks[k];
}
const box = (id) => read(path.join(DATA, "games", `${id}.json`), null);
for (const p of Object.values(led.picks)) {
  if (p.status !== "pending") continue; const g = box(p.game); if (!g?.completed) continue;
  // DNP void (as most books settle): counted apart as published.voidedDnp; the 85% board counts the same case as a miss
  if (p.player) { const pl = (g.players || []).find((x) => String(x.id) === String(p.player.id)); if (!pl || pl.dnp || !pl.min) { p.status = "void"; p.voidReason = "did not play"; p.voidedAt ||= new Date(now).toISOString(); continue; } p.actual = pl[p.fam] ?? 0; p.status = p.actual === p.line ? "push" : (p.actual > p.line) === (p.side === "over") ? "hit" : "miss"; }
  else if (p.market === "ml") { const m = g.hs - g.as; p.actual = m; p.status = (m > 0) === (String(p.pick) === String(g.home)) ? "hit" : "miss"; }
  else if (p.market === "spread") { const m = (String(p.pick) === String(g.home) ? 1 : -1) * (g.hs - g.as) + p.line; p.status = m === 0 ? "push" : m > 0 ? "hit" : "miss"; }
  // prices at the close (filter for the 1.55 count only, stored with the pick so the priced count can grow; never a model input)
  const cl = ODD.closing?.[p.game];
  if (p.market === "ml" && cl) { const am = String(p.pick) === String(cl.home) ? cl.mlHome : cl.mlAway; if (am != null) { p.odds = r3(decOf(am)); p.priceSrc = "closing"; } }
  if (p.market === "spread" && cl && cl.spreadHome != null) { const home = String(p.pick) === String(cl.home); if (Math.abs((home ? p.line : -p.line) - cl.spreadHome) < 0.01) { p.odds = r3(decOf(home ? cl.spreadOddsHome : cl.spreadOddsAway)); p.priceSrc = "closing"; } }
  if (p.player) { const pp = cl?.propPrices?.[p.player.id]?.[p.fam]; if (Array.isArray(pp) && pp.length === 2) { p.prices = pp; p.priceSrc = "closing"; } else if (p.prices?.length === 2) p.priceSrc = "last pre-tip"; }
  p.gradedAt = new Date(now).toISOString();
}
write(LEDF, led);

// ---------------------------------------------------------------- every logged main-line pick (kept between runs)
// public/data/mainline-log.json only holds the last 21 days, so its graded games are merged into data/nba-mainline-graded.json
// (seeded once from the full published log). The closing price of each graded pick is stored with it when grading, so the 1.55+
// count can grow: ML from the log, spread / total from data/odds.json closing when the line matches, props when both closing prop
// prices are stored. Prices are data only, never a model input.
const MGF = path.join(DATA, "nba-mainline-graded.json"), MG = read(MGF, { format: 1, games: {} });
const seedLog = process.env.ML_SEED_LOG ? read(process.env.ML_SEED_LOG, null) : null;
const graded = (x) => x && (x.status === "hit" || x.status === "miss");
for (const g of [...(seedLog?.games || []), ...(read(path.join(PUB, "mainline-log.json"), { games: [] }).games || [])]) {
  const nG = (x) => (x ? [x.ml, x.spread, x.total, ...(x.props || [])].filter(graded).length : 0);
  if (!nG(g) || nG(g) < nG(MG.games[g.game])) continue; // never replace a stored game with a copy that has fewer graded picks
  const prev = MG.games[g.game], cl = ODD.closing?.[g.game], keep = (a, b) => (b && b.dec != null ? b.dec : a);
  const x = JSON.parse(JSON.stringify(g));
  if (x.ml) x.ml.dec = keep(x.ml.odds != null ? r3(decOf(x.ml.odds)) : null, prev?.ml);
  if (x.spread) { let d = null; if (cl && cl.spreadHome != null) { const home = String(x.spread.pick) === String(x.home); if (Math.abs((home ? x.spread.line : -x.spread.line) - cl.spreadHome) < 0.01) d = r3(decOf(home ? cl.spreadOddsHome : cl.spreadOddsAway)); } x.spread.dec = d ?? keep(null, prev?.spread); }
  if (x.total) { let d = null; if (cl && cl.total != null && Math.abs(cl.total - x.total.line) < 0.01) d = r3(decOf(x.total.side === "over" ? cl.overOdds : cl.underOdds)); x.total.dec = d ?? keep(null, prev?.total); }
  for (const q of x.props || []) { const pp = cl?.propPrices?.[q.player?.id]?.[q.fam], old = (prev?.props || []).find((o) => o.player?.id === q.player?.id && o.fam === q.fam && o.line === q.line); q.prices = Array.isArray(pp) && pp.length === 2 ? pp : old?.prices || null; }
  MG.games[g.game] = x;
}
MG.updated = new Date(now).toISOString(); MG.note = "Every graded main-line pick logged before tip-off (public/data/mainline-log.json, merged run by run; seeded from the full published log). dec / prices = stored closing prices, for the 1.55+ count only.";
write(MGF, MG);
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [r3(m - w), r3(m + w)]; };
const rec = (xs) => { const h = xs.filter((x) => x.y).length; return { hit: h, n: xs.length, rate: xs.length ? r3(h / xs.length) : null, ci95: wilson(h, xs.length) }; };
const mlRows = []; for (const g of Object.values(MG.games)) { for (const [mk, x] of [["ml", g.ml], ["spread", g.spread], ["total", g.total]]) if (graded(x)) mlRows.push({ mk, y: x.status === "hit", dec: x.dec ?? null });
  for (const q of g.props || []) if (graded(q)) mlRows.push({ mk: "prop", y: q.status === "hit", dec: Array.isArray(q.prices) && q.prices.length === 2 ? Math.min(...q.prices) : null }); }
const pricedRows = mlRows.filter((r) => r.dec != null && r.dec >= ODDS_FLOOR);
const breakEven = (xs) => (xs.length ? r3(xs.reduce((a, r) => a + 1 / r.dec, 0) / xs.length) : null);
const mainline = { all: rec(mlRows), priced155: { ...rec(pricedRows), breakEven: breakEven(pricedRows) }, games: Object.keys(MG.games).length,
  byMarket: Object.fromEntries(["ml", "spread", "total", "prop"].map((m) => { const a = mlRows.filter((r) => r.mk === m), b = pricedRows.filter((r) => r.mk === m); return [m, { all: rec(a), priced155: { ...rec(b), breakEven: breakEven(b) } }]; })),
  note: "Every graded main-line pick we logged before tip-off (moneyline, spread, total, player props at the main line). Priced 1.55+ = the stored closing price was 1.55 or more (props: both prices); break-even = the hit rate those prices need to break even (average of 1 / price). Pushes left out." };

// ---------------------------------------------------------------- Top picks hit rates
const gradedTop = Object.values(led.picks).filter((p) => p.status === "hit" || p.status === "miss");
const priced = (p) => (p.player ? Array.isArray(p.prices) && p.prices.length === 2 && Math.min(...p.prices) >= ODDS_FLOOR : p.odds != null && p.odds >= ODDS_FLOOR);
const priceOf = (p) => (p.player ? Math.min(...p.prices) : p.odds);
const tally = (xs) => { const h = xs.filter((p) => p.status === "hit").length; return { hit: h, n: xs.length, rate: xs.length ? r3(h / xs.length) : null, ci95: wilson(h, xs.length) }; };
const byMarket = {}; for (const p of gradedTop) { const m = (byMarket[p.market] ||= { label: MK[p.market] || p.market, all: { hit: 0, n: 0 }, priced155: { hit: 0, n: 0 }, noPrice: 0 }); m.all.n++; if (p.status === "hit") m.all.hit++; if (priced(p)) { m.priced155.n++; if (p.status === "hit") m.priced155.hit++; } else if (!(p.player ? p.prices?.length === 2 : p.odds != null)) m.noPrice++; }
const seasonGames = seasonBoxes.length;
const wf = gradedTop.filter((p) => p.src === "walk-forward test"), pub = gradedTop.filter((p) => p.src === "published"), pricedTop = gradedTop.filter(priced);
const MIN_PRICED = 20, wfDays = wf.map((p) => p.date.slice(0, 10)).sort();
// 95% ranges for the back-test figures, resampled by game (clusterCI above); the Wilson range is kept beside it for reference
const byGame = (xs) => clusterCI(xs.map((p) => [p.game, p.status === "hit" ? 1 : 0]));
const asF = led.seeded?.asFitted, asFRows = led.seeded?.asFittedRows;
const asFCI = asFRows?.length === asF?.n ? clusterCI(asFRows) : null; // rows stored by --check --cluster; else the stored Wilson range, labelled
const btT = tally(wf), btGames = new Set(wf.map((p) => p.game)).size;
const hr = { updated: new Date(now).toISOString(), all: tally(gradedTop),
  priced155: { ...tally(pricedTop), breakEven: pricedTop.length ? r3(pricedTop.reduce((a, p) => a + 1 / priceOf(p), 0) / pricedTop.length) : null, minToShow: MIN_PRICED, enough: pricedTop.length >= MIN_PRICED,
    label: pricedTop.length >= MIN_PRICED ? null : `too few priced picks yet (${wf.filter(priced).length} in the back-test, ${pub.filter(priced).length} published and graded; ${MIN_PRICED} needed)`,
    backTest: tally(wf.filter(priced)), published: tally(pub.filter(priced)) },
  headline: asF?.n ? { hits: asF.hit, picks: asF.n, rate: asF.rate, ci95: asFCI || asF.ci95Wilson || asF.ci95, ci95Method: asFCI ? CI_METHOD : "Wilson (picks treated as independent; per-game rows not stored)", ci95Wilson: asF.ci95Wilson || null,
    games: asFRows ? new Set(asFRows.map((r) => r[0])).size : null, from: wfDays[0] || null, to: wfDays.at(-1) || null,
    label: "Top picks back-test, rules exactly as fitted (walk-forward, injuries as known 30 min before tip)", notTrackRecord: true } : null,
  backTestAsFitted: asF ? { n: asF.n, hit: asF.hit, rate: asF.rate, ci95: asFCI || asF.ci95Wilson || asF.ci95, ci95Method: asFCI ? CI_METHOD : "Wilson", ci95Wilson: asF.ci95Wilson || null } : null,
  backTest: { ...btT, ci95: byGame(wf), ci95Method: CI_METHOD, ci95Wilson: btT.ci95, games: btGames, from: wfDays[0] || null, to: wfDays.at(-1) || null, optimistic: "Current rules. Totals were dropped after seeing these same days, so this figure flatters the rules; the as-fitted figure is the honest one.",
    label: `Top picks back-test (walk-forward, ${wfDays[0] || "-"} to ${wfDays.at(-1) || "-"}, injuries as known 30 min before tip)`, absences: "official injury report at T-30 (Out / Doubtful); no box-score absences" },
  published: { ...tally(pub), pending: Object.values(led.picks).filter((p) => p.src === "published" && p.status === "pending").length, voidedOut: Object.values(led.picks).filter((p) => p.src === "published" && officialVoid(p)).length,
    voidedDnp: Object.values(led.picks).filter((p) => p.src === "published" && dnpVoid(p)).length,
    voidedDnpList: Object.values(led.picks).filter((p) => p.src === "published" && dnpVoid(p)).sort((a, b) => a.date.localeCompare(b.date)).map((p) => ({ game: p.game, date: p.date, player: p.player?.n || null, fam: p.fam, side: p.side, line: p.line, calP: p.calP })) },
  byMarket, bySource: { walkForwardTest: tally(wf), published: tally(pub) }, mainline,
  window: { label: "This season", seasonStart: SEASON_START, picksFrom: wfDays[0] || null, note: "Graded Top picks only (calibrated portfolio A without totals). Picks before the first published day are the walk-forward back-test (newer 40% of graded main lines, injuries as known 30 minutes before tip-off); later picks are frozen before tip-off and graded after the final. A back-test, not a track record." },
  sampleGames: seasonGames,
  voidRule: "From 60 to 30 minutes before tip-off the site refreshes every 10 minutes. A pending player pick whose player is listed Out on the newest official NBA injury report before tip-off is voided and taken off the page; if a newer report clears the player before tip-off it comes back. A player who did not play is also voided (as most books do); the 85% board counts these as misses. Voids are not graded.",
  priceRule: "priced155 counts graded picks priced 1.55 or more. Moneyline and spread prices: data/odds.json closing. Props: closing propPrices, counted only when BOTH prices are 1.55+ (ESPN's feed does not label over and under). Picks with no stored price are left out of priced155. Prices filter the count only; they are never a model input.",
  note: "Statistical analysis only, not betting advice." };
write(path.join(PUB, "hitrate.json"), hr);
// live check of the 85% board (tracked source in data/, written by the reopt grader); the page falls back to a plain caveat if missing
try { const lc = path.join(DATA, "nba-live-check.json"); if (fs.existsSync(lc)) fs.copyFileSync(lc, path.join(PUB, "live-check.json")); } catch (e) { console.log("::warning::live-check copy failed: " + e.message); }
write(path.join(PUB, "top-picks.json"), { updated: new Date(now).toISOString(), rules: { source: "data/t70-nba-portfolio.json rules.portfolioA (fitted on graded main lines before " + R.cutDay + ")", dropped: ["totals (no total edge; shown as leans only)", "spreads (reference only, never a pick)", "props 30%+ from the line", "overs on cold-form players", "props on players listed Out / Doubtful"], portfolio: PORT, mlShrink: ML_SHRINK,
    newerTest: { from: R.cutDay, ...tally(wf) } },
  modelNote: "Chances use the tested window (walk-forward, all games before tip-off); the stats-window switch does not change them. Moneyline chances are pulled toward 50% (logit x 0.85) because stated chances ran high on newer games.", picks, hitrate: { all: hr.all, priced155: hr.priced155, backTest: hr.backTest }, note: "Statistical analysis only, not betting advice." });
console.log(`t70 publish: ${picks.length} top picks on ${lgs.size} upcoming games; voided (Out) ${voided}; voided (did not play) ${hr.published.voidedDnp}; ledger ${gradedTop.length} graded, back-test ${hr.backTest.hit}/${hr.backTest.n}, priced 1.55+ ${hr.priced155.hit}/${hr.priced155.n}; main lines ${mainline.all.hit}/${mainline.all.n} (priced ${mainline.priced155.hit}/${mainline.priced155.n}, break-even ${mainline.priced155.breakEven}); season games ${seasonGames}`);
