// bs2-nba-06-analyze.mjs — timing audit of availability info + pre-tip re-check simulation.
// Inputs: parsed official injury reports from bs2-nba-06-fetch.mjs, data/games boxes, picks logs, data/injuries.json.
// Writes data/bs2-nba-06.json. Run: node scripts/bs2-nba-06-analyze.mjs
import fs from 'node:fs';
import { slotName } from './bs2-nba-06-fetch.mjs';

const ROOT = 'E:/C-drive-relocated/Codex-projects-2026-11-05/nba-analyzer';
const IR = 'G:/claude-work/oddssmash/ir';
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const etOff = (ms) => (ms < Date.parse('2026-11-01T06:00Z') ? -4 : -5);
const etDay = (ms) => new Date(ms + etOff(ms) * 3600e3).toISOString().slice(0, 10);
const morningMs = (tip) => Date.parse(etDay(tip) + 'T11:00Z') - etOff(tip) * 3600e3;

// ---------- teams / names ----------
const TEAMS = J(`${ROOT}/data/teams.json`);
const teamByName = (nm) => { const t = TEAMS.find((t) => nm === t.name) || TEAMS.find((t) => nm.endsWith(t.short)) || TEAMS.find((t) => nm.replace('LA ', 'Los Angeles ') === t.name); return t ? t.id : null; };
const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
const flipName = (s) => { const i = s.indexOf(','); return i < 0 ? s : s.slice(i + 1).trim() + ' ' + s.slice(0, i).trim(); };

// ---------- boxes ----------
const BOX = new Map(); const nameIdx = {}; // team -> norm name -> id
for (const f of fs.readdirSync(`${ROOT}/data/games`)) {
  if (!f.endsWith('.json')) continue;
  const b = J(`${ROOT}/data/games/${f}`);
  if (b.season !== 2027 || b.stype === 1) continue;
  if (b.completed) BOX.set(b.id, b);
  for (const p of b.players || []) (nameIdx[p.t] ||= {})[norm(p.n)] = p.id;
  for (const p of b.inj || []) (nameIdx[p.t] ||= {})[norm(p.n)] ??= p.id;
}
const boxesByTeam = {};
for (const b of BOX.values()) for (const t of [b.home, b.away]) (boxesByTeam[t] ||= []).push(b);
for (const t in boxesByTeam) boxesByTeam[t].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
const profCache = new Map();
function priorProfile(team, date) { // same rotation definition as rc-n1-audit
  const k = team + '|' + date; if (profCache.has(k)) return profCache.get(k);
  const prior = (boxesByTeam[team] || []).filter((b) => Date.parse(b.date) < Date.parse(date));
  const pl = {};
  prior.forEach((b, idx) => { for (const p of b.players) if (p.t === team && p.min > 0) { const o = (pl[p.id] ||= { id: p.id, n: p.n, gp: 0, min: 0, last: -1 }); o.gp++; o.min += p.min; o.last = idx; } });
  for (const o of Object.values(pl)) { o.avg = o.min / o.gp; o.gamesSinceLast = prior.length - 1 - o.last; }
  const rot = Object.values(pl).filter((o) => o.gp >= 5 && o.avg >= 15 && o.gamesSinceLast <= 10);
  profCache.set(k, rot); return rot;
}

// ---------- reports ----------
const INDEX = J(`${IR}/index.json`);
const repCache = new Map(); const idAudit = { rows: 0, matched: 0, unmatched: new Map(), teamUnmatched: new Set(), errors: 0, timeStrings: new Set() };
function loadReport(name) {
  if (repCache.has(name)) return repCache.get(name);
  let rows = null; try { rows = J(`${IR}/parsed/${name}.json`); } catch {}
  if (!Array.isArray(rows)) { if (rows) idAudit.errors++; repCache.set(name, null); return null; }
  const m = {}; // 'MM/DD/YYYY|teamId' -> {ids: Map(id->status)}
  for (const r of rows) {
    if (!r.team || !r.date) continue;
    idAudit.timeStrings.add(r.time);
    const tid = teamByName(r.team); if (!tid) { idAudit.teamUnmatched.add(r.team); continue; }
    const key = r.date + '|' + tid; const e = (m[key] ||= { ids: new Map() });
    idAudit.rows++;
    const id = nameIdx[tid]?.[norm(flipName(r.player))];
    if (id) { idAudit.matched++; e.ids.set(id, r.status); } else idAudit.unmatched.set(r.player + ' (' + r.team + ')', r.status);
  }
  repCache.set(name, m); return m;
}
const mmddyyyy = (day) => `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`;
function statusAt(ms, tip, team) { // returns {have, submitted, get(id)} from the latest report at/before ms (floored)
  const ent = INDEX[slotName(ms).name];
  if (!ent || !ent.got) return null;
  const rep = loadReport(ent.got); if (!rep) return null;
  const e = rep[mmddyyyy(etDay(tip)) + '|' + team];
  return { reportMs: ent.ms, submitted: !!e, get: (id) => (e ? e.ids.get(id) || 'unlisted' : 'notInReport') };
}
const FLAG = (s) => s === 'Out' || s === 'Doubtful';

// ---------- A. catch rates for every rotation absence this season ----------
const SLOTS = [['morning', (tip) => morningMs(tip)], ['T-120', (t) => t - 120 * 60e3], ['T-60', (t) => t - 60 * 60e3], ['T-30', (t) => t - 30 * 60e3], ['T-15', (t) => t - 15 * 60e3], ['T-0', (t) => t]];
const absRows = []; const playedFlag = {}; const leak = { boxInjOut: 0, boxInjOutButPlayed: 0, boxInjOutNotFlaggedT0: 0, boxInjOutNotInReportT0: 0, absNotBoxOut_flaggedT0: 0 };
for (const b of BOX.values()) {
  const tip = Date.parse(b.date);
  const injMap = Object.fromEntries((b.inj || []).map((x) => [x.id, x.s]));
  for (const team of [b.home, b.away]) {
    const st = Object.fromEntries(SLOTS.map(([k, f]) => [k, statusAt(f(tip), tip, team)]));
    const played = new Set(b.players.filter((p) => p.t === team && p.min > 0).map((p) => p.id));
    for (const o of priorProfile(team, b.date)) {
      if (played.has(o.id)) continue;
      const row = { game: b.id, tip: b.date, team, id: o.id, n: o.n, avg: r3(o.avg), key: o.avg >= 28, newAbs: o.gamesSinceLast === 0, boxInj: injMap[o.id] || null };
      for (const [k] of SLOTS) row[k] = st[k] ? st[k].get(o.id) : 'noReport';
      row.surprise = row.newAbs && !(row.boxInj && /out/i.test(row.boxInj)); // rc-n1 definition (uses post-game ESPN list)
      absRows.push(row);
    }
    // false alarms / leakage at T-30 and T-0
    const s30 = st['T-30'], s0 = st['T-0'];
    if (s30?.submitted) for (const p of b.players.filter((p) => p.t === team)) {
      const s = s30.get(p.id); if (s === 'unlisted') continue;
      const o = (playedFlag[s] ||= { n: 0, played: 0 }); o.n++; if (p.min > 0) o.played++;
    }
    for (const x of (b.inj || []).filter((x) => x.t === team && /out/i.test(x.s))) {
      leak.boxInjOut++;
      if (b.players.some((p) => p.id === x.id && p.min > 0)) leak.boxInjOutButPlayed++;
      if (!s0) continue;
      const s = s0.get(x.id); if (s === 'notInReport') leak.boxInjOutNotInReportT0++; else if (!FLAG(s)) leak.boxInjOutNotFlaggedT0++;
    }
  }
}
for (const r of absRows) if (!(r.boxInj && /out/i.test(r.boxInj)) && FLAG(r['T-0'])) leak.absNotBoxOut_flaggedT0++;
const catchTab = (rows) => {
  const o = { n: rows.length };
  for (const [k] of SLOTS) {
    const have = rows.filter((r) => r[k] !== 'noReport' && r[k] !== 'notInReport');
    o[k] = { withReport: have.length, flaggedOutOrDoubtful: have.filter((r) => FLAG(r[k])).length, questionable: have.filter((r) => r[k] === 'Questionable').length,
      probableOrAvail: have.filter((r) => r[k] === 'Probable' || r[k] === 'Available').length, unlisted: have.filter((r) => r[k] === 'unlisted').length,
      flagRate: r3(have.filter((r) => FLAG(r[k])).length / (have.length || 1)), flagOrQRate: r3(have.filter((r) => FLAG(r[k]) || r[k] === 'Questionable').length / (have.length || 1)) };
  }
  return o;
};
const out = { made: new Date().toISOString(), defs: {
  rotation: 'rc-n1 definition: >=5 prior team games, avg >=15 min, played in team\'s last 10 games, 0 min this game. newAbs = played previous team game. surprise = newAbs and not Out in the box-score inj list (rc-n1).',
  flagged: 'official report status Out or Doubtful. Slot = latest report published at or before that time (15-min steps, ET). notInReport = team row absent (not yet submitted or parse miss).' } };
out.reports = { slotsWanted: Object.keys(INDEX).length, slotsFound: Object.values(INDEX).filter((x) => x.got).length, pdfs: new Set(Object.values(INDEX).map((x) => x.got).filter(Boolean)).size,
  steppedBack: Object.values(INDEX).filter((x) => x.back > 0).length, parseErrors: idAudit.errors };
out.A_catch = { allAbsences: catchTab(absRows), newAbsences: catchTab(absRows.filter((r) => r.newAbs)), surprise_rcn1: catchTab(absRows.filter((r) => r.surprise)),
  keyNewAbsences: catchTab(absRows.filter((r) => r.newAbs && r.key)) };
// information gain: new absences not flagged at morning but flagged later
const na = absRows.filter((r) => r.newAbs && !['noReport', 'notInReport'].includes(r.morning) && !['noReport', 'notInReport'].includes(r['T-0']));
out.A_gain_newAbs = { n: na.length, flaggedMorning: na.filter((r) => FLAG(r.morning)).length,
  firstFlagAfterMorning: Object.fromEntries(SLOTS.slice(1).map(([k]) => [k, na.filter((r) => !FLAG(r.morning) && FLAG(r[k])).length])),
  neverFlaggedByT0: na.filter((r) => !FLAG(r['T-0'])).length, neverFlaggedByT0_questionableAtT0: na.filter((r) => r['T-0'] === 'Questionable').length, neverFlaggedByT0_unlisted: na.filter((r) => r['T-0'] === 'unlisted').length };
out.A_playRateByT30Status = Object.fromEntries(Object.entries(playedFlag).map(([k, v]) => [k, { ...v, playRate: r3(v.played / v.n) }]));
out.B_leakage_boxInj = { ...leak, note: 'box.inj is the ESPN list saved with the final box (after tip). boxInjOutNotFlaggedT0 = Out in box.inj but not Out/Doubtful on the official report at tip -> information not knowable from the report before tip.' };

// ---------- C. id / parser audit ----------
out.C_idAudit = { reportRows: idAudit.rows, matchedToEspnId: idAudit.matched, matchRate: r3(idAudit.matched / idAudit.rows), unmatchedDistinct: idAudit.unmatched.size,
  unmatchedSample: [...idAudit.unmatched.keys()].slice(0, 15), teamNamesUnmatched: [...idAudit.teamUnmatched], gameTimeStrings: [...idAudit.timeStrings].slice(0, 12) };

// ---------- D. staleness of data/injuries.json vs latest official report ----------
{
  const I = J(`${ROOT}/data/injuries.json`);
  const nowMs = Date.now();
  let latest = null;
  for (let k = 0; k < 12 && !latest; k++) {
    const s = slotName(nowMs - k * 15 * 60e3); const f = `${IR}/pdf/${s.name}.pdf`;
    if (!fs.existsSync(f)) { try { const r = await fetch(`https://ak-static.cms.nba.com/referee/injury/${s.name}.pdf`); if (r.ok) { const buf = Buffer.from(await r.arrayBuffer()); if (buf.slice(0, 4).toString() === '%PDF') fs.writeFileSync(f, buf); } } catch {} }
    if (fs.existsSync(f)) latest = s;
  }
  const d = { injuriesFetched: I.fetched, injOfficialReportTime: I.officialReport?.time, injNotSubmittedTeams: I.officialReport?.notSubmitted?.length, listN: I.list.length,
    listWithoutId: I.list.filter((x) => !x.id).length, listOfficialSource: I.list.filter((x) => x.source === 'nba-injury-report').length,
    statusDisagreesWithEspn: I.list.filter((x) => x.espnStatus && x.status !== x.espnStatus).length, nowUTC: new Date(nowMs).toISOString(), latestReport: latest?.name || null };
  if (latest) {
    if (!fs.existsSync(`${IR}/parsed/${latest.name}.json`)) {
      const { execFileSync } = await import('node:child_process');
      execFileSync('G:/claude-work/oddssmash/venv/Scripts/python.exe', ['-I', '-c', `import sys, json\nsys.path.insert(0, 'G:/claude-work/oddssmash')\nfrom irparse import parse_injury_pdf\nopen('${IR}/parsed/${latest.name}.json','w').write(json.dumps(parse_injury_pdf('${IR}/pdf/${latest.name}.pdf')))`]);
    }
    const rows = J(`${IR}/parsed/${latest.name}.json`);
    const lat = new Map(); for (const r of rows) { const tid = teamByName(r.team || ''); const id = tid && nameIdx[tid]?.[norm(flipName(r.player))]; if (id) lat.set(id, r.status); }
    const day = I.officialReport?.time ? etDay(Date.parse(I.officialReport.time)) : null;
    const today = I.list.filter((x) => x.source === 'nba-injury-report' && x.reportGame?.date === (day ? mmddyyyy(day) : ''));
    d.latestRows = rows.length; d.injTodayRows = today.length;
    d.changedSinceInjSnapshot = today.filter((x) => lat.has(x.id) && lat.get(x.id) !== x.status).map((x) => `${x.n}: ${x.status} -> ${lat.get(x.id)}`);
    d.addedInLatest = [...lat.keys()].filter((id) => !I.list.some((x) => x.id === id)).length;
    d.reportAgeHoursAtNow = r3((nowMs - Date.parse(I.officialReport.time)) / 3600e3);
  }
  out.D_injuriesJsonStaleness = d;
}

// ---------- E. simulation: re-check picks at R minutes before tip ----------
const PL = J('G:/claude-work/oddssmash/pub/nba-picks-log.json').picks;
const LEDp = J(`${ROOT}/data/picks-ledger.json`);
const LED = Array.isArray(LEDp.picks) ? LEDp.picks : Object.values(LEDp.picks);
const seen = new Set(); const props = [];
for (const p of [...PL, ...LED]) {
  if (!p.player || !p.frozen || !['hit', 'miss', 'void'].includes(p.status)) continue;
  const k = [p.game, p.player.id, p.fam, p.side, p.line].join('|'); if (seen.has(k)) continue; seen.add(k);
  if (!BOX.has(p.game)) continue;
  props.push(p);
}
const freezeByGame = {}; for (const p of props) freezeByGame[p.game] = Math.max(freezeByGame[p.game] || 0, Date.parse(p.frozen));
const newsCache = new Map();
function news(game, team, F, R, thr) { // rotation players (avg>=thr) flagged at R but not at F
  const k = [game, team, F, R, thr].join('|'); if (newsCache.has(k)) return newsCache.get(k);
  const b = BOX.get(game), tip = Date.parse(b.date);
  let res = { min: 0, ids: [] , ok: false};
  if (F < R) {
    const sF = statusAt(F, tip, team), sR = statusAt(R, tip, team);
    if (sR && sR.reportMs > (sF?.reportMs ?? -1)) {
      res.ok = true;
      for (const o of priorProfile(team, b.date)) if (o.avg >= thr && FLAG(sR.get(o.id)) && !(sF && FLAG(sF.get(o.id)))) { res.min += o.avg; res.ids.push(o.id); }
    } else res.ok = true;
  } else res.ok = true;
  newsCache.set(k, res); return res;
}
const wilson = (h, n) => { if (!n) return [null, null]; const z = 1.96, p = h / n, d = 1 + z * z / n, c = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [r3((c - s) / d), r3((c + s) / d)]; };
let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
function bootDiff(items, keepFn) { // CI of (kept hit rate - all hit rate)
  const n = items.length; if (!n) return [null, null]; const ds = [];
  for (let b = 0; b < 2000; b++) { let h = 0, kh = 0, kn = 0; for (let i = 0; i < n; i++) { const x = items[Math.floor(rnd() * n)]; h += x.hit; if (keepFn(x)) { kn++; kh += x.hit; } } if (kn) ds.push(kh / kn - h / n); }
  ds.sort((a, b) => a - b); return [r3(ds[Math.floor(0.025 * ds.length)]), r3(ds[Math.floor(0.975 * ds.length)])];
}
const summarize = (items, keepFn) => {
  const n = items.length, h = items.filter((x) => x.hit).length; const k = items.filter(keepFn), kh = k.filter((x) => x.hit).length;
  const d = items.filter((x) => !keepFn(x)), dh = d.filter((x) => x.hit).length;
  return { n, hit: r3(h / (n || 1)), kept: k.length, keptHit: r3(kh / (k.length || 1)), keptWilson95: wilson(kh, k.length), dropped: d.length, droppedHit: d.length ? r3(dh / d.length) : null,
    excessHitsVsBase: r3(kh - k.length * (h / (n || 1))), diffCI95: bootDiff(items, keepFn) };
};
const median = (a) => { const s = [...a].sort(); return s[Math.floor(s.length / 2)]; };

// E1 props
const propItems = props.filter((p) => p.status !== 'void').map((p) => ({ ...p, hit: p.status === 'hit' ? 1 : 0 }));
const propSplit = median(propItems.map((p) => p.date));
const Rs = [60, 30, 15, 0], THR = [15, 20, 25, 28];
const propVariants = [];
for (const R of Rs) for (const thr of THR) for (const scope of ['team', 'opp', 'either']) for (const dir of ['all', 'over', 'under']) {
  const name = `R${R}_thr${thr}_${scope}_${dir}`;
  const drop = (p) => {
    const b = BOX.get(p.game), tip = Date.parse(b.date), F = Date.parse(p.frozen), Rm = tip - R * 60e3;
    const tm = p.player.t, opp = tm === b.home ? b.away : b.home;
    const tN = news(p.game, tm, F, Rm, thr), oN = news(p.game, opp, F, Rm, thr);
    const hitScope = scope === 'team' ? tN.min > 0 : scope === 'opp' ? oN.min > 0 : tN.min + oN.min > 0;
    return hitScope && (dir === 'all' || p.side === dir);
  };
  propVariants.push({ name, keep: (p) => !drop(p) });
}
const older = propItems.filter((p) => p.date < propSplit), newer = propItems.filter((p) => p.date >= propSplit);
const scored = propVariants.map((v) => ({ name: v.name, older: summarize(older, v.keep), keep: v.keep })).sort((a, b) => b.older.excessHitsVsBase - a.older.excessHitsVsBase || b.older.kept - a.older.kept);
out.E1_props = { n: propItems.length, voids: props.filter((p) => p.status === 'void').length, splitDate: propSplit, olderN: older.length, newerN: newer.length,
  freezeLeadMinutes: (() => { const l = props.map((p) => (Date.parse(BOX.get(p.game).date) - Date.parse(p.frozen)) / 60e3).sort((a, b) => a - b); const q = (f) => r3(l[Math.floor(f * (l.length - 1))]); return { q10: q(0.1), q25: q(0.25), q50: q(0.5), q75: q(0.75), q90: q(0.9), shareFrozenBeforeT30: r3(l.filter((x) => x > 30).length / l.length) }; })(),
  variantsTried: scored.length,
  best_and_runnersUp: scored.slice(0, 4).map((v) => ({ name: v.name, older: v.older, newer: summarize(newer, v.keep) })),
  selfFlaggedAfterFreeze_voidsAvoidable: (() => { const vs = props.filter((p) => p.status === 'void'); let c = 0; for (const p of vs) { const b = BOX.get(p.game), tip = Date.parse(b.date); const s = statusAt(tip - 30 * 60e3, tip, p.player.t); if (s && FLAG(s.get(p.player.id))) c++; } return { voids: vs.length, flaggedOutAtT30: c }; })() };

// E2 game lines (mainGraded); freeze = latest prop freeze for that game (same run). No freeze -> excluded.
const MG = Object.entries(LEDp.mainGraded).map(([game, v]) => ({ game, ...v })).filter((g) => BOX.has(g.game));
const lineItems = { ml: [], spread: [], total: [] };
let noFreeze = 0;
for (const g of MG) {
  const F = freezeByGame[g.game]; if (!F) { noFreeze++; continue; }
  if (g.ml?.status === 'hit' || g.ml?.status === 'miss') lineItems.ml.push({ game: g.game, date: g.date, F, pick: g.ml.pick, home: g.home, away: g.away, hit: g.ml.status === 'hit' ? 1 : 0 });
  if (g.spread?.status === 'hit' || g.spread?.status === 'miss') lineItems.spread.push({ game: g.game, date: g.date, F, pick: g.spread.pick, home: g.home, away: g.away, hit: g.spread.status === 'hit' ? 1 : 0 });
  if (g.total?.status === 'hit' || g.total?.status === 'miss') lineItems.total.push({ game: g.game, date: g.date, F, side: g.total.side, home: g.home, away: g.away, hit: g.total.status === 'hit' ? 1 : 0 });
}
out.E2_lines = { mainGradedGames: MG.length, excludedNoFreezeTime: noFreeze };
for (const mkt of ['ml', 'spread', 'total']) {
  const items = lineItems[mkt]; const split = median(items.map((x) => x.date));
  const old = items.filter((x) => x.date < split), nw = items.filter((x) => x.date >= split);
  const vs = [];
  for (const R of Rs) for (const thr of THR) for (const X of [1, 15, 25, 35]) {
    const netAgainst = (x) => { const tip = Date.parse(BOX.get(x.game).date), Rm = tip - R * 60e3;
      const h = news(x.game, x.home, x.F, Rm, thr).min, a = news(x.game, x.away, x.F, Rm, thr).min;
      if (mkt === 'total') return h + a; const pickHome = x.pick === x.home; return pickHome ? h - a : a - h; };
    vs.push({ name: `R${R}_thr${thr}_net${X}`, keep: (x) => netAgainst(x) < X, netAgainst });
  }
  const sc = vs.map((v) => ({ ...v, older: summarize(old, v.keep) })).sort((a, b) => b.older.excessHitsVsBase - a.older.excessHitsVsBase || b.older.kept - a.older.kept);
  const any = (x) => vs.find((v) => v.name === 'R0_thr15_net1').netAgainst(x);
  out.E2_lines[mkt] = { n: items.length, splitDate: split, olderN: old.length, newerN: nw.length, variantsTried: sc.length,
    gamesWithAnyNewsAgainstPickAtT0_thr15: items.filter((x) => any(x) >= 1).length,
    best_and_runnersUp: sc.slice(0, 4).map((v) => ({ name: v.name, older: v.older, newer: summarize(nw, v.keep) })) };
}
fs.writeFileSync(`${ROOT}/data/bs2-nba-06.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ reports: out.reports, A: out.A_catch.newAbsences['T-30'], gain: out.A_gain_newAbs, B: out.B_leakage_boxInj, C: out.C_idAudit.matchRate }, null, 1));
