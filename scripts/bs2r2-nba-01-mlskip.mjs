// bs2r2-nba-01-mlskip: round-2 moneyline review (decisions 2 and 9), PRE-TIP information only.
// Absence = official NBA injury report status Out/Doubtful at T-30 (latest report at/before tip-30min, parsed PDFs in
// G:/claude-work/oddssmash/ir). box.inj is never read for status; box "did not play" is used ONLY for (a) fitting the
// prior-season model (training labels, < 2026-10-20) and (b) a clearly-labelled hindsight contrast that is never selectable.
// U1 = every current-season game with a T-30 report: pick = side the walk-forward model favours (model fit on prior season).
// U2 = graded logged ML picks (mainline log) that t70 would publish (calP >= 0.55), recomputed with T-30 absences.
// Doctor Strange: variants enumerated; chosen on OLDER only (declared criterion below); confirmed on NEWER;
// day-clustered bootstrap (seed fixed). Sportsbook data: grading (log status) only.
// Usage: node scripts/bs2r2-nba-01-mlskip.mjs  -> data/bs2r2-nba-01-ml.json
import fs from "node:fs";
import path from "node:path";
import { ROOT, RULESF, rd, r3, sig, logit, loadGames, replay, fitLogit, candidatesFor, calP } from "./t70-nba-lib.mjs";
import { slotName } from "./bs2-nba-06-fetch.mjs";

const IR = "G:/claude-work/oddssmash/ir", SCR = "G:/claude-work/oddssmash/bs2r2-nba-01";
fs.mkdirSync(SCR, { recursive: true });
const START = "2026-10-20", CUT_U1 = "2026-11-22", SEED = 20261214;
const R = rd(RULESF), RULES = R.rules, CUT_U2 = R.cutDay; // t70 calib fitted on log days < CUT_U2
const LOG = rd(path.join(ROOT, "data", "bs2-nba-01-log.json")), LG = new Map(LOG.games.map((g) => [String(g.game), g]));
const games = loadGames();

// ---------- official report access (same mapping as bs2-nba-06-analyze, status only from the PDF)
const etOff = (ms) => (ms < Date.parse("2026-11-01T06:00Z") ? -4 : -5);
const etDay = (ms) => new Date(ms + etOff(ms) * 3600e3).toISOString().slice(0, 10);
const morningMs = (tip) => Date.parse(etDay(tip) + "T11:00Z") - etOff(tip) * 3600e3;
const TEAMS = rd(path.join(ROOT, "data", "teams.json"));
const teamByName = (nm) => { const t = TEAMS.find((t) => nm === t.name) || TEAMS.find((t) => nm.endsWith(t.short)) || TEAMS.find((t) => nm.replace("LA ", "Los Angeles ") === t.name); return t ? t.id : null; };
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const flipName = (s) => { const i = s.indexOf(","); return i < 0 ? s : s.slice(i + 1).trim() + " " + s.slice(0, i).trim(); };
const nameIdx = {}; // names only (id lookup), from box player lists
for (const g of games) for (const p of g.players || []) if (p.n) (nameIdx[p.t] ||= {})[norm(p.n)] ??= String(p.id);
const INDEX = rd(`${IR}/index.json`), repCache = new Map();
function loadReport(name) {
  if (repCache.has(name)) return repCache.get(name);
  let rows = null; try { rows = rd(`${IR}/parsed/${name}.json`); } catch {}
  const m = {}; if (Array.isArray(rows)) for (const r of rows) { if (!r.team || !r.date) continue; const tid = teamByName(r.team); if (!tid) continue;
    const id = nameIdx[tid]?.[norm(flipName(r.player))]; if (id) ((m[r.date + "|" + tid] ||= new Map())).set(id, r.status); }
  repCache.set(name, Array.isArray(rows) ? m : null); return repCache.get(name);
}
const mmdd = (d) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;
function statusAt(ms, tip, team) { const ent = INDEX[slotName(ms).name]; if (!ent || !ent.got) return null; const rep = loadReport(ent.got); if (!rep) return null;
  const e = rep[mmdd(etDay(tip)) + "|" + team]; return { submitted: !!e, get: (id) => (e ? e.get(id) || "unlisted" : "notInReport") }; }
const FLAG = (s) => s === "Out" || s === "Doubtful";

// ---------- rotation profile (bs2-nba-06 definition; box minutes before this game only)
const byTeam = {}; for (const g of games) if (g.season === 2027 && g.stype !== 1) for (const t of [String(g.home), String(g.away)]) (byTeam[t] ||= []).push(g);
function rotation(team, date) { const prior = (byTeam[team] || []).filter((b) => Date.parse(b.date) < Date.parse(date)), pl = {};
  prior.forEach((b, i) => { for (const p of b.players) if (String(p.t) === team && p.min > 0) { const o = (pl[p.id] ||= { id: String(p.id), gp: 0, min: 0, last: -1 }); o.gp++; o.min += p.min; o.last = i; } });
  return Object.values(pl).map((o) => ({ ...o, avg: o.min / o.gp, since: prior.length - 1 - o.last })).filter((o) => o.gp >= 5 && o.avg >= 15 && o.since <= 10); }

// ---------- prior-season ML model (same recipe as bs2-nba-01: logit on [1,mNet,eloD,avD], days < START)
const hist = [];
replay(games, (g, ctx) => { const day = g.date.slice(0, 10); if (day >= START || ![2, 3].includes(g.stype)) return;
  const play = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  const tf = ctx.team(String(g.home), String(g.away), day, g.season, (id) => !play.has(String(id))); if (tf.nH < 3 || tf.nA < 3) return;
  hist.push({ x: [1, tf.mNet, tf.eloD, tf.avD], y: g.hs > g.as ? 1 : 0 }); });
const mlB = fitLogit(hist.map((h) => h.x), hist.map((h) => h.y), 0);

// ---------- walk-forward build, current season
const U1 = [], U2 = [], audit = { games: 0, noT30: 0, teamsNotSubmittedT30: 0, t30FlagsRotation: 0 };
replay(games, (g, ctx) => {
  const day = g.date.slice(0, 10); if (day < START || g.stype !== 2) return; audit.games++;
  const H = String(g.home), A = String(g.away), tip = Date.parse(g.date);
  const s30 = { [H]: statusAt(tip - 30 * 60e3, tip, H), [A]: statusAt(tip - 30 * 60e3, tip, A) };
  const sM = { [H]: statusAt(morningMs(tip), tip, H), [A]: statusAt(morningMs(tip), tip, A) };
  if (!s30[H] || !s30[A]) { audit.noT30++; return; }
  audit.teamsNotSubmittedT30 += (!s30[H].submitted) + (!s30[A].submitted);
  const flag30 = new Set(); for (const t of [H, A]) for (const p of [...rotation(t, g.date), ...g.players.filter((q) => String(q.t) === t).map((q) => ({ id: String(q.id) }))]) if (FLAG(s30[t].get(p.id))) flag30.add(p.id);
  // also players absent from this box but on the report (not in box players list): scan roster via name index is not needed; ROST in ctx covers prior players.
  for (const t of [H, A]) for (const id of Object.values(nameIdx[t] || {})) if (FLAG(s30[t].get(id))) flag30.add(id);
  const played = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => String(p.id)));
  const tfP = ctx.team(H, A, day, g.season, (id) => flag30.has(String(id)));          // PRE-TIP
  const tfB = ctx.team(H, A, day, g.season, (id) => !played.has(String(id)));         // hindsight contrast only
  if (tfP.nH < 3 || tfP.nA < 3) return;
  const pH = sig([1, tfP.mNet, tfP.eloD, tfP.avD].reduce((s, x, j) => s + x * mlB[j], 0));
  const pHb = sig([1, tfB.mNet, tfB.eloD, tfB.avD].reduce((s, x, j) => s + x * mlB[j], 0));
  const news = (t, thr, ref) => { let m = 0; for (const o of rotation(t, g.date)) { if (o.avg < thr || !FLAG(s30[t].get(o.id))) continue;
      if (ref === "prev" ? o.since === 0 : !(sM[t] && FLAG(sM[t].get(o.id)))) m += o.avg; } return m; };
  const feat = (pick) => { const own = pick === H ? H : A, opp = pick === H ? A : H, F = {};
    F.oppOutN = (pick === H ? tfP.outA : tfP.outH).length; F.ownOutN = (pick === H ? tfP.outH : tfP.outA).length;
    F.oppOutNbox = (pick === H ? tfB.outA : tfB.outH).length;
    for (const thr of [15, 20]) for (const ref of ["prev", "morning"]) { F[`own_${ref}_${thr}`] = news(own, thr, ref); F[`opp_${ref}_${thr}`] = news(opp, thr, ref); }
    return F; };
  const homeWin = g.hs > g.as ? 1 : 0;
  { const pick = pH >= 0.5 ? H : A, p = pick === H ? pH : 1 - pH; U1.push({ day, game: String(g.id), pick, p, pBox: pick === H ? pHb : 1 - pHb, y: pick === H ? homeWin : 1 - homeWin, ...feat(pick) }); }
  const lg = LG.get(String(g.id));
  if (lg) for (const c of candidatesFor(lg, ctx, (id) => flag30.has(String(id)), RULES.model, g.season)) {
    if (c.mk !== "ml" || c.y == null) continue; c.calP = calP(c, { calib: RULES.calib }); if (c.calP < RULES.portfolioA.ml.threshold) continue;
    U2.push({ day: c.day, game: c.game, pick: c.pick, p: c.calP, y: c.y, ...feat(c.pick) }); }
});
fs.writeFileSync(`${SCR}/u1.json`, JSON.stringify(U1)); fs.writeFileSync(`${SCR}/u2.json`, JSON.stringify(U2));

// ---------- stats helpers
let rs = SEED; const rnd = () => { rs = (rs * 1664525 + 1013904223) >>> 0; return rs / 4294967296; };
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, m = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((m - s) / d), r3((m + s) / d)]; };
const byDay = (xs) => { const m = new Map(); for (const x of xs) (m.get(x.day) || m.set(x.day, []).get(x.day)).push(x); return [...m.values()]; };
function dayBoot(xs, stat, B = 2000) { rs = SEED; const D = byDay(xs), v = []; for (let b = 0; b < B; b++) { const s = []; for (let i = 0; i < D.length; i++) s.push(...D[Math.floor(rnd() * D.length)]); const r = stat(s); if (r != null && Number.isFinite(r)) v.push(r); }
  v.sort((a, b) => a - b); return [r3(v[Math.floor(0.025 * v.length)]), r3(v[Math.floor(0.975 * v.length)])]; }
const rate = (xs) => { const h = xs.filter((x) => x.y).length; return { n: xs.length, hit: h, rate: xs.length ? r3(h / xs.length) : null, ci95: wilson(h, xs.length), meanP: xs.length ? r3(xs.reduce((s, x) => s + x.p, 0) / xs.length) : null }; };
const excess = (xs, keep) => { const n = xs.length; if (!n) return null; const base = xs.filter((x) => x.y).length / n, k = xs.filter(keep); return k.filter((x) => x.y).length - k.length * base; };
const diffKept = (keep) => (xs) => { const k = xs.filter(keep); if (!k.length || !xs.length) return null; return k.filter((x) => x.y).length / k.length - xs.filter((x) => x.y).length / xs.length; };
const summ = (xs, keep) => { const k = xs.filter(keep), d = xs.filter((x) => !keep(x)); return { all: rate(xs), kept: rate(k), dropped: { n: d.length, hit: d.filter((x) => x.y).length, rate: d.length ? r3(d.filter((x) => x.y).length / d.length) : null },
  excessHits: r3(excess(xs, keep)), keptMinusAll_dayBoot95: dayBoot(xs, diffKept(keep)) }; };

// ---------- Decision 2: enumerate skip rules (all pre-tip T-30)
const V = [{ name: "none", keep: () => true, sel: true }];
for (const k of [1, 2, 3, 4, 5]) V.push({ name: `BS10_oppOut>${k}`, keep: (x) => x.oppOutN <= k, sel: true });
for (const k of [1, 2, 3, 4, 5]) V.push({ name: `ownOut>${k}`, keep: (x) => x.ownOutN <= k, sel: true });
for (const ref of ["prev", "morning"]) for (const thr of [15, 20]) for (const X of [1, 15, 25, 35]) {
  V.push({ name: `BS06_net_${ref}_thr${thr}_ge${X}`, keep: (x) => x[`own_${ref}_${thr}`] - x[`opp_${ref}_${thr}`] < X, sel: true });
  V.push({ name: `BS06_own_${ref}_thr${thr}_ge${X}`, keep: (x) => x[`own_${ref}_${thr}`] < X, sel: true }); }
const base6 = V.filter((v) => v.name.startsWith("BS06")), base10 = V.filter((v) => v.name.startsWith("BS10"));
for (const a of base10) for (const b of base6) V.push({ name: `BOTH[${a.name}|${b.name}]`, keep: (x) => a.keep(x) && b.keep(x), sel: true });
for (const k of [2, 3, 4]) V.push({ name: `HINDSIGHT_box_oppOut>${k}`, keep: (x) => x.oppOutNbox <= k, sel: false });
const CRIT = "max excess hits on OLDER (kept hits - kept*olderBaseRate), dropped>=3; tie -> fewer dropped. 'none' scores 0.";
function decide(U, cut, label) {
  const old = U.filter((x) => x.day < cut), nw = U.filter((x) => x.day >= cut);
  const sc = V.map((v) => { const dr = old.filter((x) => !v.keep(x)).length; return { v, dr, ex: v.name === "none" ? 0 : dr >= 3 ? excess(old, v.keep) : -Infinity }; })
    .filter((s) => s.v.sel).sort((a, b) => b.ex - a.ex || a.dr - b.dr);
  const show = (v) => ({ name: v.name, older: summ(old, v.keep), newer: summ(nw, v.keep) });
  const named = ["BS10_oppOut>3", "BS06_net_morning_thr20_ge15", "BS06_net_prev_thr15_ge15", "BS06_own_prev_thr15_ge15", "BOTH[BS10_oppOut>3|BS06_net_morning_thr20_ge15]", "HINDSIGHT_box_oppOut>3"];
  const rankOf = (nm) => sc.findIndex((s) => s.v.name === nm) + 1 || null;
  return { label, cut, olderN: old.length, newerN: nw.length, olderDays: byDay(old).length, newerDays: byDay(nw).length, variantsSelectable: sc.length,
    best_and_runnersUp: sc.slice(0, 4).map((s) => ({ olderRank: rankOf(s.v.name), ...show(s.v) })),
    named: Object.fromEntries(named.map((nm) => { const v = V.find((q) => q.name === nm); return [nm, { olderRank: v.sel ? rankOf(nm) : "not selectable (hindsight)", ...show(v) }]; })),
    shareBeatingNoneOnOlder: r3(sc.filter((s) => s.ex > 0).length / sc.length) };
}

// ---------- Decision 9: calibration shrink p' = sig(s*logit(p)) and linear p' = .5 + s(p-.5)
const S = [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0, 1.1];
const shr = (kind, s) => (p) => kind === "logit" ? sig(s * logit(p)) : Math.min(0.995, Math.max(0.005, 0.5 + s * (p - 0.5)));
const LL = (xs, f) => xs.reduce((a, x) => { const q = f(x.p); return a - (x.y ? Math.log(q) : Math.log(1 - q)); }, 0) / (xs.length || 1);
const BR = (xs, f) => xs.reduce((a, x) => a + (f(x.p) - x.y) ** 2, 0) / (xs.length || 1);
const bucket = (xs, f, lo) => { const k = xs.filter((x) => f(x.p) >= lo); return { n: k.length, hitRate: k.length ? r3(k.filter((x) => x.y).length / k.length) : null, meanStated: k.length ? r3(k.reduce((a, x) => a + f(x.p), 0) / k.length) : null }; };
function shrinkStudy(Ufit, Uconf, cut, label) {
  const old = Ufit.filter((x) => x.day < cut), nw = Uconf.filter((x) => x.day >= cut);
  const V9 = []; for (const kind of ["logit", "linear"]) for (const s of S) V9.push({ name: `${kind}_s${s}`, f: shr(kind, s) });
  const sc = V9.map((v) => ({ ...v, oldLL: LL(old, v.f) })).sort((a, b) => a.oldLL - b.oldLL), id = V9.find((v) => v.name === "logit_s1");
  const show = (v) => ({ name: v.name, older: { logloss: r3(v.oldLL ?? LL(old, v.f)), brier: r3(BR(old, v.f)) },
    newer: { n: nw.length, logloss: r3(LL(nw, v.f)), brier: r3(BR(nw, v.f)), stated60plus: bucket(nw, v.f, 0.6), stated65plus: bucket(nw, v.f, 0.65), stated70plus: bucket(nw, v.f, 0.7),
      llMinusIdentity_dayBoot95: dayBoot(nw, (xs) => LL(xs, v.f) - LL(xs, id.f)) } });
  return { label, criterion: "min logloss on OLDER", olderN: old.length, newerN: nw.length, best_and_runnersUp: sc.slice(0, 4).map(show), identity: show(id) };
}
// U2 refit check: Platt on U2 older is in-sample for t70 calib, so U2 is confirm-only using U1's chosen s.
const d9U1 = shrinkStudy(U1, U1, CUT_U1, "U1 model ML, all games");
const sBest = d9U1.best_and_runnersUp[0].name, [kB, sB] = [sBest.split("_s")[0], +sBest.split("_s")[1]];
const u2new = U2.filter((x) => x.day >= CUT_U2), fB = shr(kB, sB), fI = (p) => p;
const d9U2 = { label: "U2 t70-published logged ML picks, days >= " + CUT_U2 + " (calib out-of-sample); shrink chosen on U1 older", chosen: sBest,
  identity: { logloss: r3(LL(u2new, fI)), brier: r3(BR(u2new, fI)), stated: bucket(u2new, fI, 0) }, shrunk: { logloss: r3(LL(u2new, fB)), brier: r3(BR(u2new, fB)), stated: bucket(u2new, fB, 0) },
  llDiff_dayBoot95: dayBoot(u2new, (xs) => LL(xs, fB) - LL(xs, fI)) };

const res = { made: new Date().toISOString(), cmd: "node scripts/bs2r2-nba-01-mlskip.mjs", seed: SEED, absenceSource: "official injury report Out/Doubtful at T-30 (G:/claude-work/oddssmash/ir); box.inj not read",
  audit: { ...audit, U1: U1.length, U2: U2.length, priorSeasonFitRows: hist.length, mlB: mlB.map(r3),
    hindsightVsPretipPickFlips: U1.filter((x) => x.pBox < 0.5).length, oppOutN_pretip_mean: r3(U1.reduce((a, x) => a + x.oppOutN, 0) / U1.length), oppOutN_box_mean: r3(U1.reduce((a, x) => a + x.oppOutNbox, 0) / U1.length) },
  decision2: { criterion: CRIT, variantsEnumerated: V.length, U1: decide(U1, CUT_U1, "U1 model ML picks, all games with T-30 report"), U2: decide(U2, CUT_U2, "U2 t70-published logged ML picks") },
  decision9: { U1: d9U1, U2: d9U2 } };
fs.writeFileSync(path.join(ROOT, "data", "bs2r2-nba-01-ml.json"), JSON.stringify(res, null, 1));
console.log(JSON.stringify({ audit: res.audit, d2U1: res.decision2.U1.best_and_runnersUp.map((b) => [b.name, b.older.excessHits, b.newer.kept, b.newer.dropped, b.newer.keptMinusAll_dayBoot95]) }, null, 0));
