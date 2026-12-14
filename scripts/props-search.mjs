// NBA PLAYER-PROPS SEARCH, ONE FORMULA PER MARKET (2026-12-14). Points, rebounds, assists, threes and the combos
// (points+rebounds+assists, points+rebounds, points+assists, rebounds+assists) each get their own search over thousands of
// formula variants, replayed day by day from the start of the 2026-27 regular season (Oct 20; last season warms up).
//
// Inputs per player-game, all from games played BEFORE it:
//   rate per minute (EWMA), expected minutes (starter / bench), opponent allowed per 48 for the stat, home,
//   minutes freed by teammates who are out, our past bias,
//   SHOT ZONES (from data/pbp shot locations): the player's share of shots at the rim (0-4 ft), short (5-13 ft), mid (14 ft+
//   twos) and threes, against the opponent's field-goal % allowed in each zone vs the league,
//   OPPONENT'S RIM PROTECTOR OUT: the opponent's regular with the most blocks a minute did not play tonight (injury list),
//   weighted by how much of the player's game is at the rim.
// Selection: older 60% of dates (synthetic lines at the player's recent average, thousands of props) by Brier; judged on the
// newer 40% and, for points/rebounds/assists/threes, on the real sportsbook main lines we graded (ML_LOG or
// public/data/mainline-log.json). A feature is adopted for a market only if it improves the newer games.
// Sources: StatMuse forbids scraping and NBA.com's site blocks AI crawlers, so zones come from our own play-by-play cache.
// Writes data/props-search.json.
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT, writeJSON } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

const SEASON_START = "2026-10-20", r3 = (x) => Math.round(x * 1000) / 1000, day = (d) => Date.parse(d.slice(0, 10));
const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date));
const pbpOf = (id) => { try { const p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", `${id}.json`), "utf8")); return p.np ? null : p; } catch { return null; } };
const ML = JSON.parse(fs.readFileSync(process.env.ML_LOG || path.join(ROOT, "public", "data", "mainline-log.json"), "utf8"));
const real = new Map(); for (const m of ML.games) for (const q of m.props || []) if (q.status === "hit" || q.status === "miss") real.set(`${m.game}:${q.player.id}:${q.fam}`, q);
const evalG = games.filter((g) => g.date >= SEASON_START && g.stype === 2), CUT = evalG[Math.floor(evalG.length * 0.6)].date;
const bookDates = ML.games.map((m) => m.date).sort(), BCUT = bookDates[Math.floor(bookDates.length * 0.6)];
const BASE = ["pts", "reb", "ast", "tpm"], MARKETS = { pts: ["pts"], reb: ["reb"], ast: ["ast"], tpm: ["tpm"], pra: ["pts", "reb", "ast"], pr: ["pts", "reb"], pa: ["pts", "ast"], ra: ["reb", "ast"] };
const ZONES = 4, zoneOf = (s) => (s[7] === 3 ? 3 : s[6] <= 4 ? 0 : s[6] <= 13 ? 1 : 2);

const RA = [0.05, 0.1, 0.2], MA = [0.1, 0.25];
const rowsBy = {};
for (const ra of RA) for (const ma of MA) {
  const P = new Map(), TA = new Map(), TZ = new Map(), LZ = { a: Array(ZONES).fill(1), m: Array(ZONES).fill(0.5) }, LGs = { pts: 0.48, reb: 0.21, ast: 0.12, tpm: 0.05 }, TM = new Map(), rows = [];
  const ew = (o, k, v, a) => { o[k] = o[k] == null ? v : o[k] + a * (v - o[k]); };
  for (const g of games) {
    const pbp = pbpOf(g.id), playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id)), dd = day(g.date), MISS = {}, ANCH = {};
    for (const t of [g.home, g.away]) { let m = 0, best = null; for (const [id, d] of TM.get(t) || []) { const q = P.get(id); if (!q || dd - d > 10 * 864e5) continue; if (!playing.has(id) && q.min >= 20) m += q.min; if (q.min >= 20 && (!best || q.blk > best.blk)) best = { id, blk: q.blk, n: q.name }; }
      MISS[t] = Math.min(0.4, m / 240); ANCH[t] = best && best.blk >= 0.035 && !playing.has(best.id) ? best : null; }
    if (g.date >= SEASON_START && g.stype === 2) for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id); if (!q || q.n < 10) continue;
      const opp = pl.t === g.home ? g.away : g.home, oa = TA.get(opp), oz = TZ.get(opp), minP = pl.st ? (q.sMin ?? q.min) : (q.bMin ?? q.min); if (minP < 14) continue;
      // zone matchup: his shot mix x (opponent FG% allowed in the zone / league FG% in the zone)
      const za = q.za || Array(ZONES).fill(0), zs = za.reduce((a, x) => a + x, 0); let zm = 1, rim = 0;
      if (zs > 0 && oz) { zm = 0; for (let z = 0; z < ZONES; z++) { const lg = LZ.m[z] / LZ.a[z], al = oz.a[z] > 0 ? oz.m[z] / oz.a[z] : lg; zm += (za[z] / zs) * (al / lg); } rim = za[0] / zs; }
      const anchorOut = ANCH[opp] ? 1 : 0;
      for (const [mk, parts] of Object.entries(MARKETS)) {
        const avg10 = q.last.slice(-10).reduce((a, x) => a + parts.reduce((s, k) => s + x[k], 0), 0) / Math.min(10, q.last.length); if (mk !== "pts" && avg10 < 1.5) continue;
        const rq = real.get(`${g.id}:${pl.id}:${mk}`), y = parts.reduce((s, k) => s + pl[k], 0);
        rows.push({ id: pl.id, n: pl.n, date: g.date, mk, comp: parts.map((k) => ({ k, rate: q.r[k], opp: oa ? oa[k] / (LGs[k] * 240) : 1 })), minP, home: pl.t === g.home ? 1 : -1, miss: MISS[pl.t], zm, rim, anchorOut, anchor: ANCH[opp]?.n, y, line: Math.floor(avg10) + 0.5, real: rq?.line ?? null }); } }
    // ---- updates (after the game)
    if (pbp?.shots) { const pz = new Map(), tz = { [g.home]: { a: Array(ZONES).fill(0), m: Array(ZONES).fill(0) }, [g.away]: { a: Array(ZONES).fill(0), m: Array(ZONES).fill(0) } };
      for (const s of pbp.shots) { if (s[9] & 65536) continue; const z = zoneOf(s), shooterTeam = s[1] === 0 ? g.home : g.away, defTeam = shooterTeam === g.home ? g.away : g.home;
        const a = pz.get(String(s[0])) || pz.set(String(s[0]), Array(ZONES).fill(0)).get(String(s[0])); a[z]++; tz[defTeam].a[z]++; if (s[8]) tz[defTeam].m[z]++; LZ.a[z] += 0.002 * (1 - LZ.a[z]) ; LZ.m[z] += 0.002 * ((s[8] ? 1 : 0) - LZ.m[z]); }
      for (const t of [g.home, g.away]) { const o = TZ.get(t) || TZ.set(t, { a: Array(ZONES).fill(0), m: Array(ZONES).fill(0) }).get(t); for (let z = 0; z < ZONES; z++) { o.a[z] = o.a[z] * 0.93 + tz[t].a[z]; o.m[z] = o.m[z] * 0.93 + tz[t].m[z]; } }
      for (const [id, a] of pz) { const q = P.get(id); if (!q) continue; q.za = (q.za || Array(ZONES).fill(0)).map((v, z) => v * 0.9 + a[z]); } }
    for (const t of [g.home, g.away]) { const o = TA.get(t) || TA.set(t, {}).get(t), opp = t === g.home ? g.away : g.home; for (const s of BASE) ew(o, s, g.players.filter((p) => p.t === opp && p.min).reduce((a, p) => a + p[s], 0), 0.05); }
    for (const s of BASE) { const tot = g.players.reduce((a, p) => a + (p.min ? p[s] : 0), 0), mins = g.players.reduce((a, p) => a + (p.min || 0), 0); if (mins) LGs[s] += 0.01 * (tot / mins - LGs[s]); }
    for (const pl of g.players) { if (!pl.min || pl.dnp) continue; const q = P.get(pl.id) || P.set(pl.id, { n: 0, r: {}, last: [], blk: 0, name: pl.n }).get(pl.id); q.n++; ew(q, "min", pl.min, ma); ew(q, pl.st ? "sMin" : "bMin", pl.min, ma); q.blk += 0.1 * ((pl.blk || 0) / pl.min - q.blk);
      for (const s of BASE) ew(q.r, s, pl[s] / pl.min, ra); q.last.push(pl); if (q.last.length > 20) q.last.shift(); (TM.get(pl.t) || TM.set(pl.t, new Map()).get(pl.t)).set(pl.id, dd); }
  }
  rowsBy[`${ra}|${ma}`] = rows;
}
// formula pieces
const OPPX = [0, 0.5, 1], OUTB = [0, 0.5, 1], BIAS = [0.94, 0.97, 1], DISP = [0.85, 1, 1.15, 1.3], ZX = [0, 0.5, 1, 1.5], AW = [0, 0.5, 1, 2];
const meanOf = (x, v) => { let m = 0; for (const c of x.comp) { let f = c.rate * x.minP * (v.ox ? Math.pow(Math.max(0.6, Math.min(1.6, c.opp)), v.ox * 0.6) : 1);
    if (c.k === "pts" || c.k === "tpm") f *= v.zx ? Math.pow(Math.max(0.8, Math.min(1.25, x.zm)), v.zx) : 1;
    if (x.anchorOut && v.aw && (c.k === "pts" || c.k === "reb")) f *= 1 + v.aw * (c.k === "pts" ? 0.15 * x.rim : 0.04);
    m += f; } return m * (1 + 0.012 * x.home) * (1 + v.ob * x.miss) * v.b; };
const DSP = {}; { const b = rowsBy["0.1|0.25"]; for (const mk of Object.keys(MARKETS)) { const r = b.filter((x) => x.mk === mk && x.date < CUT), mu = (x) => x.comp.reduce((a, c) => a + c.rate * x.minP, 0); DSP[mk] = r.reduce((a, x) => a + (x.y - mu(x)) ** 2, 0) / Math.max(1, r.reduce((a, x) => a + mu(x), 0)); } }
const pOver = (mu, line, mk, dm) => 1 - phi((line - mu) / Math.max(0.4, dm * Math.sqrt(Math.max(0.3, DSP[mk] * mu))));
const pVar = []; for (const ra of RA) for (const ma of MA) for (const ox of OPPX) for (const ob of OUTB) for (const b of BIAS) for (const dm of DISP) for (const zx of ZX) for (const aw of AW) pVar.push({ ra, ma, ox, ob, b, dm, zx, aw });
function score(v, mk, part, useReal) { let n = 0, br = 0, cN = 0, cHit = 0, aN = 0, aHit = 0;
  for (const x of rowsBy[`${v.ra}|${v.ma}`]) { if (x.mk !== mk) continue; const line = useReal ? x.real : x.line; if (line == null || (x.date < (useReal ? BCUT : CUT)) !== (part === "select")) continue;
    const q = pOver(meanOf(x, v), line, mk, v.dm), y = x.y > line ? 1 : 0; n++; br += (q - y) ** 2; const ok = (q >= 0.5) === (y === 1);
    if (Math.max(q, 1 - q) >= 0.6) { cN++; if (ok) cHit++; } if (x.anchorOut && x.rim >= 0.35 && mk !== "ast") { aN++; if (ok) aHit++; } }
  return { n, brier: n ? br / n : 1, calls60: cN, rate60: cN ? cHit / cN : 0, anchorCases: aN, anchorHit: aHit }; }
const out = {};
for (const mk of Object.keys(MARKETS)) {
  const ranked = pVar.map((v) => ({ v, s: score(v, mk, "select", false) })).sort((a, b) => a.s.brier - b.s.brier), best = ranked[0].v;
  const noZone = ranked.find((x) => x.v.zx === 0 && x.v.aw === 0).v; // best formula without the zone and rim-protector pieces
  const t = (v, r) => { const s = score(v, mk, "test", r); return { n: s.n, brier: r3(s.brier), calls60: s.calls60, rate60: r3(s.rate60), anchorCases: s.anchorCases, anchorHit: s.anchorHit }; };
  const hasReal = BASE.includes(mk);
  const bt = t(best, false), nt = t(noZone, false);
  out[mk] = { variants: pVar.length, best: { params: best, testSynthetic: bt, testReal: hasReal ? t(best, true) : null }, withoutZones: { params: noZone, testSynthetic: nt, testReal: hasReal ? t(noZone, true) : null },
    zonesAdopted: bt.brier < nt.brier - 0.0005, top5: ranked.slice(0, 5).map((x) => ({ ...x.v, selectBrier: r3(x.s.brier) })) };
  console.log(mk, JSON.stringify({ best, synth: bt, noZone: nt.brier, real: out[mk].best.testReal, realNoZone: out[mk].withoutZones.testReal, zonesAdopted: out[mk].zonesAdopted }));
}
// rim-protector-out cases on the newer games: does a rim scorer really score more? (raw check, no model)
const chk = rowsBy["0.1|0.25"].filter((x) => x.mk === "pts" && x.date >= CUT && x.rim >= 0.35), mu = (x) => x.comp[0].rate * x.minP;
const ratio = (arr) => arr.reduce((a, x) => a + x.y, 0) / Math.max(1, arr.reduce((a, x) => a + mu(x), 0));
out.rimProtectorCheck = { rimScorersVsAnchorOut: { n: chk.filter((x) => x.anchorOut).length, actualVsExpected: r3(ratio(chk.filter((x) => x.anchorOut))) }, rimScorersOtherwise: { n: chk.filter((x) => !x.anchorOut).length, actualVsExpected: r3(ratio(chk.filter((x) => !x.anchorOut))) } };
console.log("rim protector check", JSON.stringify(out.rimProtectorCheck));
writeJSON(path.join(DATA, "props-search.json"), { updated: new Date().toISOString(), seasonStart: SEASON_START, selectBefore: CUT, bookSelectBefore: BCUT, markets: out }, true);
