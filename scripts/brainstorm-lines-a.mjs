// BRAINSTORM: NBA game-line formula ideas (moneyline, spread, total, Q1/H1), tested walk-forward.
// Every feature for a game is built only from games played before it. SELECT = older 60% of season dates, TEST = newer 40%.
// Book-graded markets (spread/total, and ML vs production) are split inside the book period (older 60% / newer 40%).
// Book lines are only used to grade, never as inputs. Writes data/brainstorm-lines-a.json.
//   BOOK=<ml-live.json> node scripts/brainstorm-lines-a.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data");
const BOOKF = process.env.BOOK || "D:/Temp/claude/ba54e4d192d4453a/ec4dd3c2-6aa7-4596-b7e0-a3ff356353ce/scratchpad/ml-live.json";
const SEASON_START = "2026-10-20";
const phi = (z) => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };
const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);
const day = (d) => Date.parse(d.slice(0, 10));

const games = fs.readdirSync(path.join(DATA, "games")).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { return null; } })
  .filter((g) => g && g.completed && (g.stype === 2 || g.stype === 3) && g.players?.length).sort((a, b) => a.date.localeCompare(b.date));
const PBP = new Map(); for (const g of games) { try { const p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", g.id + ".json"), "utf8")); if (p.q?.[0]?.length >= 4) PBP.set(g.id, p.q); } catch {} }
const BK = JSON.parse(fs.readFileSync(BOOKF, "utf8")); const BOOK = new Map(BK.games.map((m) => [m.game, m]));
const bookDates = BK.games.map((m) => m.date).sort(), BCUT = bookDates[Math.floor(bookDates.length * 0.6)];
const evalG = games.filter((g) => g.date >= SEASON_START && g.stype === 2), CUT = evalG[Math.floor(evalG.length * 0.6)].date;

// arena coords (lat, lon) and altitude flag by ESPN team id
const LOC = { 1: [33.757, -84.396], 2: [42.366, -71.062], 17: [40.683, -73.976], 30: [35.225, -80.839], 4: [41.881, -87.674], 5: [41.497, -81.688], 6: [32.79, -96.81], 7: [39.749, -105.008],
  8: [42.341, -83.055], 9: [37.768, -122.388], 10: [29.751, -95.362], 11: [39.764, -86.155], 12: [33.945, -118.343], 13: [34.043, -118.267], 29: [35.138, -90.051], 14: [25.781, -80.188],
  15: [43.045, -87.917], 16: [44.979, -93.276], 3: [29.949, -90.082], 18: [40.751, -73.993], 25: [35.463, -97.515], 19: [28.539, -81.384], 20: [39.901, -75.172], 21: [33.446, -112.071],
  22: [45.532, -122.667], 23: [38.58, -121.5], 24: [29.427, -98.438], 28: [43.643, -79.379], 26: [40.768, -111.901], 27: [38.898, -77.021] };
const km = (a, b) => { if (!a || !b) return 0; const R = 6371, toR = Math.PI / 180, dLa = (b[0] - a[0]) * toR, dLo = (b[1] - a[1]) * toR;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const ALT = new Set(["7", "26"]);

// ---------------------------------------------------------------- walk-forward state
const box = (g, t) => { const s = { fga: 0, fgm: 0, tpa: 0, tpm: 0, fta: 0, ftm: 0, oreb: 0, to: 0, pts: 0 }; for (const p of g.players) if (p.t === t && p.min) for (const k in s) s[k] += p[k] || 0; return s; };
function ewState(a, c, cap) { const S = new Map(), LG = { p: 113 }; let season = null;
  const st = (t) => S.get(t) || S.set(t, { o: 0, d: 0, sm: 0, sn: 0 }).get(t);
  return { feat(g) { if (g.season !== season) { season = g.season; for (const x of S.values()) { x.o *= c; x.d *= c; x.sm = 0; x.sn = 0; } }
      const H = st(g.home), A = st(g.away), sm = (X) => (X.sn ? (X.sm / X.sn) * X.sn / (X.sn + 5) + (X.o - X.d) * 5 / (X.sn + 5) : X.o - X.d);
      return { eH: LG.p + (H.o + A.d) / 2, eA: LG.p + (A.o + H.d) / 2, smH: sm(H), smA: sm(A), lg: LG.p }; },
    up(g, hs, as) { const H = st(g.home), A = st(g.away); let mg = hs - as; if (cap && Math.abs(mg) > cap) { const k = cap / Math.abs(mg); mg *= k; }
      const u = (X, f, al, m) => { X.o += a * (f - LG.p - X.o); X.d += a * (al - LG.p - X.d); X.sm += m; X.sn++; };
      u(H, hs, as, mg); u(A, as, hs, -mg); LG.p += 0.01 * ((hs + as) / 2 - LG.p); } };
}
const EW1 = ewState(0.03, 0.7), EW2 = ewState(0.05, 0), EWC = ewState(0.03, 0.7, 20), EWL = ewState(0.03, 0.7), EWF = ewState(0.12, 0.35);
const ELO = new Map(); let eloSeason = null; const elo = (t) => ELO.get(t) ?? 1500;
const SEASONG = [], PRIOR = new Map(); // this season's games for SRS
const LAST = new Map(), HIST = new Map(); // team -> last game {d, loc}; team -> recent dates
const L10 = new Map(); // team -> array of {m, tot}
const HOMER = new Map(); // team -> {s, n} home residual vs neutral rating
const PL = new Map(), ROST = new Map(); // player -> {min, gs, pm, n, last}; team -> Map(player -> lastDay)
const PACE = new Map(), LGP = { pace: 100, rtg: 113 }; // team -> {pace, o, d} per 100
const REF = new Map(); // official -> {s, n} residual of total
const QS = new Map(), LGQ = { q1: 57, h1: 115, share1: 0.25, shareH: 0.5 }; // team -> {q1f,q1a,h1f,h1a}
const lg3 = { p: 0.36 }, lgFT = { p: 0.78 };
const gs = (p) => p.pts + 0.4 * p.fgm - 0.7 * p.fga - 0.4 * (p.fta - p.ftm) + 0.7 * p.oreb + 0.3 * p.dreb + p.stl + 0.7 * p.ast + 0.7 * p.blk - 0.4 * p.pf - p.to;
function srs(list, decayRef, halfLife) { const r = new Map(), teams = new Set(list.flatMap((x) => [x.h, x.a])); for (const t of teams) r.set(t, PRIOR.get(t) || 0); let h = 2;
  for (let it = 0; it < 40; it++) { const num = new Map(), den = new Map(); let hn = 0, hd = 0;
    for (const x of list) { const w = halfLife ? Math.pow(0.5, (decayRef - x.d) / (halfLife * 864e5)) : 1, res = x.m - h;
      num.set(x.h, (num.get(x.h) || 0) + w * (res + r.get(x.a))); den.set(x.h, (den.get(x.h) || 0) + w);
      num.set(x.a, (num.get(x.a) || 0) + w * (-res + r.get(x.h))); den.set(x.a, (den.get(x.a) || 0) + w); hn += w * (x.m - r.get(x.h) + r.get(x.a)); hd += w; }
    for (const t of teams) r.set(t, ((num.get(t) || 0) + 4 * 0.5 * (PRIOR.get(t) || 0)) / ((den.get(t) || 0) + 4)); h = (hn + 2 * 10) / (hd + 10); }
  return { r, h }; }

const rows = []; let curSeason = null, srsCache = null, srsDate = null;
for (const g of games) {
  const t = day(g.date), H = g.home, A = g.away;
  if (g.season !== curSeason) { // season roll: SRS prior = last season's EW net ratings, Elo regress 25%
    if (curSeason != null) { const f = EW1; for (const tm of Object.keys(LOC)) { const x = f.feat({ season: curSeason, home: tm, away: tm }); PRIOR.set(tm, x.smH); } }
    curSeason = g.season; SEASONG.length = 0; for (const [k, v] of ELO) ELO.set(k, 1500 + 0.75 * (v - 1500)); }
  const f1 = EW1.feat(g), f2 = EW2.feat(g), fc = EWC.feat(g), fl = EWL.feat(g), ff = EWF.feat(g);
  const isEval = g.date >= SEASON_START && g.stype === 2;
  if (isEval) {
    if (srsDate !== g.date.slice(0, 10)) { srsDate = g.date.slice(0, 10); srsCache = { flat: srs(SEASONG, t, 0), dec: srs(SEASONG, t, 20) }; }
    const rest = (tm) => { const l = LAST.get(tm); return l ? Math.min(4, Math.round((t - l.d) / 864e5)) : 4; };
    const in4 = (tm) => (HIST.get(tm) || []).filter((d) => t - d <= 3.2 * 864e5).length; // games in prior 3 days
    const trav = (tm) => { const l = LAST.get(tm); return l ? km(l.loc, LOC[H]) / 1000 : 0; };
    const l10 = (tm) => { const a = (L10.get(tm) || []).slice(-10); return a.length ? { m: a.reduce((s, x) => s + x.m, 0) / a.length, tot: a.reduce((s, x) => s + x.tot, 0) / a.length, n: a.length } : { m: 0, tot: 226, n: 0 }; };
    const homeEdge = (tm) => { const x = HOMER.get(tm); return x ? x.s / (x.n + 25) : 0; };
    const playing = new Set(g.players.filter((p) => p.min && !p.dnp).map((p) => p.id)), out = new Set((g.inj || []).filter((x) => /out/i.test(x.s)).map((x) => x.id));
    const avail = (tm) => { let all = 0, inj = 0, pts = 0, pm = 0, full = 0; for (const [id, last] of ROST.get(tm) || []) { const q = PL.get(id); if (!q || q.n < 3 || t - last > 12 * 864e5 || q.min < 12) continue;
        const v = q.min * (q.gs / Math.max(1, q.min) - 0.27); full += v; if (!playing.has(id)) { all += v; pm += q.min * q.pm / (q.min + 8); pts += q.pts; if (out.has(id)) inj += v; } } return { all, inj, pts, pm, full }; };
    const pace = (tm) => PACE.get(tm) || { pace: 0, o: 0, d: 0 };
    const crew = (g.officials || []).map((o) => { const x = REF.get(o); return x ? x.s / (x.n + 15) : 0; }); const refT = crew.length ? crew.reduce((a, b) => a + b, 0) / crew.length : 0;
    const qs = (tm) => QS.get(tm) || { q1f: 0, q1a: 0, h1f: 0, h1a: 0 };
    rows.push({ g, sel: g.date < CUT, b: BOOK.get(g.id), bsel: g.date < BCUT, fm: g.hs - g.as, tot: g.hs + g.as, q: PBP.get(g.id),
      f1, f2, fc, fl, ff, elo: elo(H) - elo(A), srs: (srsCache.flat.r.get(H) ?? PRIOR.get(H) ?? 0) - (srsCache.flat.r.get(A) ?? PRIOR.get(A) ?? 0), srsH: srsCache.flat.h, srsD: (srsCache.dec.r.get(H) ?? PRIOR.get(H) ?? 0) - (srsCache.dec.r.get(A) ?? PRIOR.get(A) ?? 0), srsDH: srsCache.dec.h,
      b2b: (rest(H) <= 1 ? 1 : 0) - (rest(A) <= 1 ? 1 : 0), b2bSum: (rest(H) <= 1 ? 1 : 0) + (rest(A) <= 1 ? 1 : 0), restD: Math.min(3, rest(H)) - Math.min(3, rest(A)),
      in4: (in4(H) >= 2 ? 1 : 0) - (in4(A) >= 2 ? 1 : 0), trav: trav(H) - trav(A), travA: trav(A), alt: ALT.has(H) && !ALT.has(A) ? 1 : 0,
      l10H: l10(H), l10A: l10(A), hEdge: homeEdge(H), avH: avail(H), avA: avail(A), pH: pace(H), pA: pace(A), lgPace: LGP.pace, lgRtg: LGP.rtg, refT, nRef: crew.filter((x) => x).length,
      qH: qs(H), qA: qs(A), lgq: { ...LGQ } });
  }
  // ---- updates after the game
  const bH = box(g, H), bA = box(g, A); const poss = (b, o) => b.fga - b.oreb + b.to + 0.44 * b.fta;
  EW1.up(g, g.hs, g.as); EW2.up(g, g.hs, g.as); EWC.up(g, g.hs, g.as); EWF.up(g, g.hs, g.as);
  const luck = (b) => 0.5 * 3 * (b.tpm - b.tpa * lg3.p) + 0.5 * (b.ftm - b.fta * lgFT.p); EWL.up(g, g.hs - luck(bH), g.as - luck(bA));
  if (bH.tpa + bA.tpa > 0) lg3.p += 0.01 * ((bH.tpm + bA.tpm) / (bH.tpa + bA.tpa) - lg3.p); if (bH.fta + bA.fta > 0) lgFT.p += 0.01 * ((bH.ftm + bA.ftm) / (bH.fta + bA.fta) - lgFT.p);
  { const eH = elo(H) + 70, mg = g.hs - g.as, ex = 1 / (1 + Math.pow(10, (elo(A) - eH) / 400)), w = mg > 0 ? 1 : 0, mult = Math.log(Math.abs(mg) + 1) * 2.2 / ((w ? eH - elo(A) : elo(A) - eH) * 0.001 + 2.2);
    const d = 20 * mult * (w - ex); ELO.set(H, elo(H) + d); ELO.set(A, elo(A) - d); }
  SEASONG.push({ h: H, a: A, m: g.hs - g.as, d: t });
  { const base = (f1.smH - f1.smA); const res = (g.hs - g.as) - base - 2.5; for (const [tm, sg] of [[H, 1]]) { const x = HOMER.get(tm) || HOMER.set(tm, { s: 0, n: 0 }).get(tm); x.s += sg * res; x.n++; } }
  for (const tm of [H, A]) { LAST.set(tm, { d: t, loc: LOC[H] }); const h = HIST.get(tm) || HIST.set(tm, []).get(tm); h.push(t); if (h.length > 6) h.shift();
    const l = L10.get(tm) || L10.set(tm, []).get(tm); if (g.season === curSeason) l.push({ m: tm === H ? g.hs - g.as : g.as - g.hs, tot: g.hs + g.as }); if (l.length > 12) l.shift(); }
  { const pz = (poss(bH) + poss(bA)) / 2 * (48 / Math.max(48, g.periods * 12 - 48 + 48)); if (pz > 70) { const oH = 100 * g.hs / pz - LGP.rtg, oA = 100 * g.as / pz - LGP.rtg;
      for (const [tm, of, df] of [[H, oH, oA], [A, oA, oH]]) { const x = PACE.get(tm) || PACE.set(tm, { pace: 0, o: 0, d: 0 }).get(tm); x.pace += 0.05 * (pz - LGP.pace - x.pace); x.o += 0.05 * (of - x.o); x.d += 0.05 * (df - x.d); }
      LGP.pace += 0.02 * (pz - LGP.pace); LGP.rtg += 0.02 * ((100 * (g.hs + g.as) / 2 / pz) - LGP.rtg); } }
  { const pred = f2.eH + f2.eA; const res = g.hs + g.as - pred; for (const o of g.officials || []) { const x = REF.get(o) || REF.set(o, { s: 0, n: 0 }).get(o); if (g.season === curSeason) { x.s += res; x.n++; } } }
  { const q = PBP.get(g.id); if (q) { const q1h = q[0][0], q1a = q[1][0], h1h = q[0][0] + q[0][1], h1a = q[1][0] + q[1][1];
      for (const [tm, a1, b1, a2, b2] of [[H, q1h, q1a, h1h, h1a], [A, q1a, q1h, h1a, h1h]]) { const x = QS.get(tm) || QS.set(tm, { q1f: 0, q1a: 0, h1f: 0, h1a: 0 }).get(tm);
        x.q1f += 0.04 * (a1 - LGQ.q1 / 2 - x.q1f); x.q1a += 0.04 * (b1 - LGQ.q1 / 2 - x.q1a); x.h1f += 0.04 * (a2 - LGQ.h1 / 2 - x.h1f); x.h1a += 0.04 * (b2 - LGQ.h1 / 2 - x.h1a); }
      LGQ.q1 += 0.02 * (q1h + q1a - LGQ.q1); LGQ.h1 += 0.02 * (h1h + h1a - LGQ.h1); const reg = q[0].slice(0, 4).reduce((s, x) => s + x, 0) + q[1].slice(0, 4).reduce((s, x) => s + x, 0);
      LGQ.share1 += 0.02 * ((q1h + q1a) / reg - LGQ.share1); LGQ.shareH += 0.02 * ((h1h + h1a) / reg - LGQ.shareH); } }
  for (const p of g.players) { if (!p.min || p.dnp) continue; const q = PL.get(p.id) || PL.set(p.id, { min: p.min, gs: gs(p), pm: p.pm || 0, pts: p.pts, n: 0 }).get(p.id);
    q.min += 0.15 * (p.min - q.min); q.gs += 0.15 * (gs(p) - q.gs); q.pm += 0.15 * ((p.pm || 0) - q.pm); q.pts += 0.15 * (p.pts - q.pts); q.n++; (ROST.get(p.t) || ROST.set(p.t, new Map()).get(p.t)).set(p.id, t); }
}
console.log(`season games ${rows.length}, select before ${CUT}, book games ${BK.games.length}, book select before ${BCUT}, pbp ${rows.filter((r) => r.q).length}`);

// ---------------------------------------------------------------- margin ideas (home margin)
const base = (r) => (r.f1.smH - r.f1.smA) / 2 + 1 - (r.b2b); // formula-search best ML variant (a .03, c .7, w 1, h 1, r 1)
const shrinkBig = (m, T, s) => (Math.abs(m) <= T ? m : Math.sign(m) * (T + s * (Math.abs(m) - T)));
const IDEAS = {
  "B0 formula-search ML best": { m: (r) => base(r) },
  "I1 full net diff (no /2)": { m: (r, k) => k * (r.f1.smH - r.f1.smA) + 1 - r.b2b, grid: [0.5, 0.6, 0.7, 0.8, 0.9, 1] },
  "I2 Elo with MOV": { m: (r, k) => r.elo / k, grid: [20, 25, 28, 32, 40] },
  "I3 SRS ridge (opp-adjusted)": { m: (r, k) => k * (r.srs + r.srsH) - r.b2b, grid: [0.6, 0.7, 0.8, 0.9, 1] },
  "I4 SRS time-decay (20d half-life)": { m: (r, k) => k * (r.srsD + r.srsDH) - r.b2b, grid: [0.6, 0.7, 0.8, 0.9, 1] },
  "I5 capped margins +-20": { m: (r) => (r.fc.smH - r.fc.smA) / 2 + 1 - r.b2b },
  "I6 shooting-luck adjusted (3P/FT 50%)": { m: (r) => (r.fl.smH - r.fl.smA) / 2 + 1 - r.b2b },
  "I7 recent form L10 blend": { m: (r, k) => (1 - k) * base(r) + k * ((r.l10H.m - r.l10A.m) / 2 + 1 - r.b2b), grid: [0.1, 0.2, 0.3, 0.5] },
  "I8 availability GmSc (actual lineup)": { m: (r, k) => base(r) - k * (r.avH.all - r.avA.all), grid: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.7] },
  "I9 availability GmSc (pre-game inj Out only)": { m: (r, k) => base(r) - k * (r.avH.inj - r.avA.inj), grid: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.7] },
  "I10 availability on-court +/-": { m: (r, k) => base(r) - k * (r.avH.pm - r.avA.pm), grid: [0, 0.05, 0.1, 0.2, 0.3] },
  "I11 rest-day differential": { m: (r, k) => base(r) + k * r.restD, grid: [0, 0.5, 1, 1.5] },
  "I12 3-in-4 nights": { m: (r, k) => base(r) - k * r.in4, grid: [0, 0.5, 1, 2] },
  "I13 travel km (per 1000 km)": { m: (r, k) => base(r) - k * r.trav, grid: [0, 0.25, 0.5, 1] },
  "I14 altitude home (DEN/UTA)": { m: (r, k) => base(r) + k * r.alt, grid: [0, 1, 2, 3] },
  "I15 per-team home edge (shrunk n+25)": { m: (r, k) => base(r) + k * r.hEdge, grid: [0, 0.5, 1] },
  "I16 big-favorite regression |m|>8": { m: (r, k) => shrinkBig(base(r), 8, k), grid: [1, 0.8, 0.6, 0.4] },
  "I17 fast-form EW (a .12)": { m: (r, k) => (1 - k) * base(r) + k * ((r.ff.smH - r.ff.smA) / 2 + 1 - r.b2b), grid: [0.2, 0.4, 0.6] },
  "I18 ensemble EW+Elo+SRS": { m: (r) => (base(r) + r.elo / 28 + 0.8 * (r.srs + r.srsH) - r.b2b) / 3 },
  "I19 ensemble + availability GmSc 0.3": { m: (r) => (base(r) + r.elo / 28 + 0.8 * (r.srs + r.srsH) - r.b2b) / 3 - 0.3 * (r.avH.all - r.avA.all) },
  "I20 base + availability GmSc + travel (fit jointly by grid)": { m: (r, k) => base(r) - k[0] * (r.avH.all - r.avA.all) - k[1] * r.trav, grid: [0, 0.1, 0.2, 0.3].flatMap((a) => [0, 0.25, 0.5].map((b) => [a, b])) },
  "S0 formula-search spread best (a.05 c0, h2.5, x0.9)": { m: (r) => 0.9 * ((r.f2.smH - r.f2.smA) / 2 + 2.5) },
  "S1 S0 + availability GmSc": { m: (r, k) => 0.9 * ((r.f2.smH - r.f2.smA) / 2 + 2.5) - k * (r.avH.all - r.avA.all), grid: [0, 0.1, 0.2, 0.3, 0.4, 0.5] },
};
const fitK = (I) => { if (!I.grid) return null; let best = null; for (const k of I.grid) { let se = 0, n = 0; for (const r of rows) if (r.sel) { se += (I.m(r, k) - r.fm) ** 2; n++; } if (!best || se / n < best.mse) best = { k, mse: se / n }; } return best.k; };
const SD = 12.5;
function evalMargin(fn) {
  const out = {}; for (const part of ["select", "test"]) { let n = 0, hit = 0, br = 0, se = 0; const want = part === "select";
    for (const r of rows) { if (r.sel !== want || r.fm === 0) continue; const m = fn(r), p = phi(m / SD); n++; if ((m > 0) === (r.fm > 0)) hit++; br += (p - (r.fm > 0 ? 1 : 0)) ** 2; se += (m - r.fm) ** 2; }
    out[part] = { n, hit, rate: r3(hit / n), brier: r3(br / n), rmse: r3(Math.sqrt(se / n)) }; }
  // book period TEST (newer 40% of book dates): ML + spread gates, plus same-games production
  const bt = { n: 0, hit: 0, br: 0, sp: {}, spSel: {} }; for (const k of [0, 2, 3, 4]) { bt.sp[k] = [0, 0]; bt.spSel[k] = [0, 0]; }
  for (const r of rows) { if (!r.b) continue; const m = fn(r);
    if (!r.bsel && r.fm !== 0) { bt.n++; if ((m > 0) === (r.fm > 0)) bt.hit++; bt.br += (phi(m / SD) - (r.fm > 0 ? 1 : 0)) ** 2; }
    const hl = r.b.spread?.line == null ? null : (r.b.spread.pick === r.g.home ? -r.b.spread.line : r.b.spread.line); if (hl == null || r.fm === hl) continue;
    const e = m - hl, ok = (e > 0) === (r.fm > hl); for (const k of [0, 2, 3, 4]) if (Math.abs(e) >= k) { const s = r.bsel ? bt.spSel[k] : bt.sp[k]; s[0]++; if (ok) s[1]++; } }
  out.bookTest = { mlN: bt.n, mlHit: bt.hit, mlRate: r3(bt.hit / bt.n), mlBrier: r3(bt.br / bt.n), spreadTest: bt.sp, spreadSelect: bt.spSel };
  return out;
}
const marginRes = {}; for (const [name, I] of Object.entries(IDEAS)) { const k = fitK(I); marginRes[name] = { k, ...evalMargin((r) => I.m(r, k)) }; }

// production on book games
const prod = (() => { const o = { select: { ml: [0, 0], br: 0, sp: [0, 0], to: [0, 0], toMae: 0, mRmse: 0, nn: 0 }, test: { ml: [0, 0], br: 0, sp: [0, 0], to: [0, 0], toMae: 0, mRmse: 0, nn: 0 } };
  for (const r of rows) { if (!r.b) continue; const P = o[r.bsel ? "select" : "test"], b = r.b;
    if (b.ml?.status === "hit" || b.ml?.status === "miss") { P.ml[0]++; if (b.ml.status === "hit") P.ml[1]++; P.br += (b.proj.pHome - (r.fm > 0 ? 1 : 0)) ** 2; }
    if (b.spread?.status === "hit" || b.spread?.status === "miss") { P.sp[0]++; if (b.spread.status === "hit") P.sp[1]++; }
    if (b.total?.status === "hit" || b.total?.status === "miss") { P.to[0]++; if (b.total.status === "hit") P.to[1]++; }
    P.toMae += Math.abs(b.proj.hs + b.proj.as - r.tot); P.mRmse += (b.proj.hs - b.proj.as - r.fm) ** 2; P.nn++; }
  for (const P of Object.values(o)) { P.brier = r3(P.br / P.ml[0]); P.toMae = r3(P.toMae / P.nn); P.mRmse = r3(Math.sqrt(P.mRmse / P.nn)); delete P.br; } return o; })();
// production spread with a gate on |ours - book| (ours = production home margin)
const prodSpreadGate = (() => { const o = {}; for (const k of [0, 2, 3, 4]) o[k] = { select: [0, 0], test: [0, 0] };
  for (const r of rows) { const b = r.b; if (!b || !(b.spread?.status === "hit" || b.spread?.status === "miss")) continue; const hl = b.spread.pick === r.g.home ? -b.spread.line : b.spread.line, e = Math.abs(b.proj.hs - b.proj.as - hl);
    for (const k of [0, 2, 3, 4]) if (e >= k) { const s = o[k][r.bsel ? "select" : "test"]; s[0]++; if (b.spread.status === "hit") s[1]++; } } return o; })();

// ML no-call zones on the best margin formula
const noCall = (fn) => { const o = {}; for (const th of [0.5, 0.55, 0.6, 0.65, 0.7]) { const z = { select: [0, 0], test: [0, 0] };
    for (const r of rows) { if (r.fm === 0) continue; const m = fn(r), p = phi(m / SD); if (Math.max(p, 1 - p) < th) continue; const s = z[r.sel ? "select" : "test"]; s[0]++; if ((m > 0) === (r.fm > 0)) s[1]++; } o[th] = z; } return o; };

// ---------------------------------------------------------------- total ideas
const tBase = (r) => r.f2.eH + r.f2.eA; // formula-search total variant (a .05, c 0), bias fitted below
const TIDEAS = {
  "T0 formula-search total (EW a.05)": (r) => tBase(r),
  "T1 slow EW (a.03 c.7)": (r) => r.f1.eH + r.f1.eA,
  "T2 pace x efficiency per 100": (r) => { const pace = r.lgPace + r.pH.pace + r.pA.pace; return pace * (2 * r.lgRtg + r.pH.o + r.pA.d + r.pA.o + r.pH.d) / 100; },
  "T3 L10 team totals blend 30%": (r) => 0.7 * tBase(r) + 0.3 * (r.l10H.tot + r.l10A.tot) / 2,
  "T4 ref crew residual": (r) => tBase(r) + r.refT,
  "T5 b2b fatigue (-1.5 per tired team)": (r) => tBase(r) - 1.5 * r.b2bSum,
  "T6 availability (missing GmSc x0.5)": (r) => tBase(r) - 0.5 * (r.avH.all + r.avA.all),
  "T7 regress 30% to league mean": (r) => 0.7 * tBase(r) + 0.3 * 2 * r.f2.lg,
  "T8 shooting-luck adjusted EW": (r) => r.fl.eH + r.fl.eA,
  "T9 pace x eff + ref + avail": (r) => { const pace = r.lgPace + r.pH.pace + r.pA.pace; return pace * (2 * r.lgRtg + r.pH.o + r.pA.d + r.pA.o + r.pH.d) / 100 + r.refT - 0.5 * (r.avH.all + r.avA.all); },
  "T10 altitude total (+ at DEN/UTA)": (r) => tBase(r) + 2 * r.alt,
};
function evalTotal(fn) { let bs = 0, bn = 0; for (const r of rows) if (r.sel) { bs += r.tot - fn(r); bn++; } const bias = bs / bn; const o = { bias: r3(bias) };
  for (const part of ["select", "test"]) { let ae = 0, n = 0; for (const r of rows) if (r.sel === (part === "select")) { ae += Math.abs(fn(r) + bias - r.tot); n++; } o[part + "Mae"] = r3(ae / n); }
  const g = {}; for (const k of [0, 2, 3, 5]) g[k] = { select: [0, 0], test: [0, 0] };
  for (const r of rows) { const L = r.b?.total?.line; if (L == null || r.tot === L) continue; const e = fn(r) + bias - L; for (const k of [0, 2, 3, 5]) if (Math.abs(e) >= k) { const s = g[k][r.bsel ? "select" : "test"]; s[0]++; if ((e > 0) === (r.tot > L)) s[1]++; } }
  o.book = g; let ae = 0, n = 0; for (const r of rows) if (r.b && !r.bsel) { ae += Math.abs(fn(r) + bias - r.tot); n++; } o.bookTestMae = r3(ae / n); return o; }
const totalRes = {}; for (const [name, fn] of Object.entries(TIDEAS)) totalRes[name] = evalTotal(fn);
// "book under" check: always under / always over on book test, and ours-minus-book sign stats
const alwaysUnder = (() => { const o = { select: [0, 0], test: [0, 0] }; for (const r of rows) { const L = r.b?.total?.line; if (L == null || r.tot === L) continue; const s = o[r.bsel ? "select" : "test"]; s[0]++; if (r.tot < L) s[1]++; } return o; })();

// ---------------------------------------------------------------- quarter / half
const best = (r) => base(r);
const QF = {
  "Q1 winner: full margin x share (sign)": { per: "q1", m: (r) => best(r) * 0.25 },
  "Q1 winner: team Q1 EW ratings + 0.4 home": { per: "q1", m: (r) => (r.qH.q1f - r.qH.q1a - r.qA.q1f + r.qA.q1a) / 2 + 0.4 },
  "Q1 winner: blend 50/50 full x .25 and Q1 EW": { per: "q1", m: (r) => 0.5 * best(r) * 0.25 + 0.5 * ((r.qH.q1f - r.qH.q1a - r.qA.q1f + r.qA.q1a) / 2 + 0.4) },
  "Q1 winner: full x .25 minus starters-out GmSc x .1": { per: "q1", m: (r) => best(r) * 0.25 - 0.1 * (r.avH.all - r.avA.all) },
  "H1 winner: full margin x share": { per: "h1", m: (r) => best(r) * 0.5 },
  "H1 winner: team H1 EW + 0.8 home": { per: "h1", m: (r) => (r.qH.h1f - r.qH.h1a - r.qA.h1f + r.qA.h1a) / 2 + 0.8 },
  "H1 winner: blend 50/50": { per: "h1", m: (r) => 0.5 * best(r) * 0.5 + 0.5 * ((r.qH.h1f - r.qH.h1a - r.qA.h1f + r.qA.h1a) / 2 + 0.8) },
  "Q2 winner: full x .25": { per: "q2", m: (r) => best(r) * 0.25 }, "Q3 winner: full x .25": { per: "q3", m: (r) => best(r) * 0.25 }, "Q4 winner: full x .25": { per: "q4", m: (r) => best(r) * 0.25 },
};
const pm = (r, per) => { const q = r.q; if (!q) return null; if (per === "q1") return [q[0][0], q[1][0]]; if (per === "h1") return [q[0][0] + q[0][1], q[1][0] + q[1][1]]; const i = { q2: 1, q3: 2, q4: 3 }[per]; return [q[0][i], q[1][i]]; };
const qRes = {}; for (const [name, Q] of Object.entries(QF)) { const o = {}; for (const part of ["select", "test"]) { let n = 0, hit = 0, ties = 0; const conf = [0, 0];
    for (const r of rows) { if (r.sel !== (part === "select")) continue; const s = pm(r, Q.per); if (!s) continue; if (s[0] === s[1]) { ties++; continue; } const m = Q.m(r); n++; const ok = (m > 0) === (s[0] > s[1]); if (ok) hit++;
      if (Math.abs(m) >= (Q.per === "h1" ? 3 : 1.5)) { conf[0]++; if (ok) conf[1]++; } }
    o[part] = { n, hit, rate: r3(hit / n), ties, confident: { n: conf[0], hit: conf[1], rate: r3(conf[1] / Math.max(1, conf[0])) } }; } qRes[name] = o; }
const QT = {
  "Q1 total: full total x league Q1 share": { per: "q1", t: (r) => (tBase(r) - 4) * r.lgq.share1 },
  "Q1 total: league Q1 avg + team Q1 for/against": { per: "q1", t: (r) => r.lgq.q1 + r.qH.q1f + r.qH.q1a + r.qA.q1f + r.qA.q1a },
  "Q1 total: blend 50/50": { per: "q1", t: (r) => 0.5 * (tBase(r) - 4) * r.lgq.share1 + 0.5 * (r.lgq.q1 + r.qH.q1f + r.qH.q1a + r.qA.q1f + r.qA.q1a) },
  "H1 total: full total x league H1 share": { per: "h1", t: (r) => (tBase(r) - 4) * r.lgq.shareH },
  "H1 total: league H1 avg + team H1 for/against": { per: "h1", t: (r) => r.lgq.h1 + r.qH.h1f + r.qH.h1a + r.qA.h1f + r.qA.h1a },
  "H1 total: blend 50/50": { per: "h1", t: (r) => 0.5 * (tBase(r) - 4) * r.lgq.shareH + 0.5 * (r.lgq.h1 + r.qH.h1f + r.qH.h1a + r.qA.h1f + r.qA.h1a) },
};
const qtRes = {}; for (const [name, Q] of Object.entries(QT)) { let bs = 0, bn = 0; for (const r of rows) if (r.sel) { const s = pm(r, Q.per); if (s) { bs += s[0] + s[1] - Q.t(r); bn++; } } const bias = bs / bn; const o = { bias: r3(bias) };
  for (const part of ["select", "test"]) { let ae = 0, n = 0, calls = 0, hit = 0; for (const r of rows) { if (r.sel !== (part === "select")) continue; const s = pm(r, Q.per); if (!s) continue; const act = s[0] + s[1], pr = Q.t(r) + bias; ae += Math.abs(pr - act); n++;
      const line = Math.round(Q.per === "q1" ? r.lgq.q1 : r.lgq.h1) + 0.5; // synthetic neutral line = running league average
      if (Math.abs(pr - line) >= (Q.per === "q1" ? 2 : 3)) { calls++; if ((pr > line) === (act > line)) hit++; } }
    o[part] = { n, mae: r3(ae / n), callsVsLeagueLine: calls, hit, rate: r3(hit / Math.max(1, calls)) }; } qtRes[name] = o; }

const out = { updated: new Date().toISOString(), seasonStart: SEASON_START, selectBefore: CUT, bookSelectBefore: BCUT, games: rows.length, sdMargin: SD,
  production: { book: prod, spreadByGate: prodSpreadGate }, margin: marginRes, mlNoCall: { base: noCall((r) => IDEAS["B0 formula-search ML best"].m(r)), I19: noCall((r) => IDEAS["I19 ensemble + availability GmSc 0.3"].m(r)) },
  totals: totalRes, totalsAlwaysUnder: alwaysUnder, quarterWinner: qRes, quarterTotal: qtRes };
fs.writeFileSync(path.join(DATA, "brainstorm-lines-a.json"), JSON.stringify(out, null, 1));
const fmt = (s) => `${s[1]}/${s[0]}`;
console.log("PRODUCTION book", JSON.stringify(prod), JSON.stringify(prodSpreadGate));
for (const [k, v] of Object.entries(marginRes)) console.log(k.padEnd(46), "k", v.k, "SEL", v.select.rate, v.select.brier, v.select.rmse, "| TEST", v.test.hit + "/" + v.test.n, v.test.rate, v.test.brier, v.test.rmse,
  "| bookT ML", v.bookTest.mlHit + "/" + v.bookTest.mlN, v.bookTest.mlBrier, "sp0", fmt(v.bookTest.spreadTest[0]), "sp3", fmt(v.bookTest.spreadTest[3]), "sp4", fmt(v.bookTest.spreadTest[4]), "selsp3", fmt(v.bookTest.spreadSelect[3]));
console.log("noCall", JSON.stringify(out.mlNoCall));
for (const [k, v] of Object.entries(totalRes)) console.log(k.padEnd(40), "bias", v.bias, "MAE sel/test", v.selectMae, v.testMae, "bookTMae", v.bookTestMae, "g0", fmt(v.book[0].test), "g2", fmt(v.book[2].test), "g3", fmt(v.book[3].test), "g5", fmt(v.book[5].test), "| sel g3", fmt(v.book[3].select));
console.log("always under", JSON.stringify(alwaysUnder));
for (const [k, v] of Object.entries(qRes)) console.log(k.padEnd(50), JSON.stringify(v));
for (const [k, v] of Object.entries(qtRes)) console.log(k.padEnd(50), JSON.stringify(v));
