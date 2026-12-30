// EuroLeague ratings: the site's NBA idea (several rating systems learned game by game, then combined), using scores only.
// Every number for a game is computed from earlier games only.
import path from "node:path";
import { DATA, ROOT, readJSON } from "../lib/util.mjs";
export const loadGames = () => { const h = readJSON(path.join(ROOT, "derived", "euroleague", "history.json"), []), c = readJSON(path.join(DATA, "euroleague", "season.json"), { games: [] }).games, p = readJSON(path.join(DATA, "euroleague", "past.json"), []); h.push(...p.filter((g) => !h.some((x) => x.id === g.id))); const s = new Set(h.map((g) => g.id)); return [...h, ...c.filter((g) => !s.has(g.id))].sort((x, y) => x.d.localeCompare(y.d) || x.id.localeCompare(y.id)); };
export const DEF = { k: 20, carry: 0.7, cap: 25, lr: 0.09, lr2: 0.22, rc: 0.6, early: 1.5, hl: 40, hca: 4 };
export const KEYS = ["elo", "slow", "fast", "srs", "home", "away", "rest", "short", "first", "h2h"], TKEYS = ["tslow", "tfast", "tlg", "tpace"];
const DAY = 86400000, clip = (x, c) => Math.max(-c, Math.min(c, x));
export function replay(games, P = DEF, upto = null) {
  const T = new Map(), H2H = new Map(), rows = []; let mu = 80, lgT = 160, hc = P.hca, venues = new Map(), season = null;
  const team = (n) => { let t = T.get(n); if (!t) T.set(n, (t = { n, elo: 1500 - (rows.length > 200 ? 40 : 0), o: 0, d: 0, o2: 0, d2: 0, s: 0, sw: 0, g: 0, w: 0, l: 0, pf: 0, pa: 0, last: 0, ha: 0, first: 0, log: [] })); return t; };
  const isHome = (g) => { if (g.ph === "FF") return 0; const v = venues.get(g.a); if (!v || !g.city) return 1; const tot = [...v.values()].reduce((a, b) => a + b, 0), c = v.get(g.city) || 0; return tot >= 8 && c / tot < 0.08 ? 0 : 1; }; // a "home" game moved to another city has no home edge
  const feat = (g) => { const A = team(g.a), B = team(g.b), home = isHome(g), t = Date.parse(g.d), ra = A.last ? Math.min(8, (t - A.last) / DAY) : 7, rb = B.last ? Math.min(8, (t - B.last) / DAY) : 7, h = H2H.get([g.a, g.b].sort().join("|"));
    return { home, n: Math.min(A.g, B.g), x: { elo: (A.elo - B.elo) / 28, slow: A.o - A.d - (B.o - B.d), fast: A.o2 - A.d2 - (B.o2 - B.d2), srs: (A.sw ? A.s / (A.sw + 4) : 0) - (B.sw ? B.s / (B.sw + 4) : 0), home: home ? A.ha : 0, away: 0, rest: ra - rb, short: (rb < 2.6) - (ra < 2.6), first: A.first - B.first, h2h: h ? (h.a === g.a ? 1 : -1) * h.m / (h.n + 4) : 0 },
      t: { tslow: A.o + A.d + B.o + B.d, tfast: A.o2 + A.d2 + B.o2 + B.d2, tlg: lgT, tpace: g.ph === "RS" ? 0 : 1 } }; };
  for (const g of games) {
    if (g.s !== season) { season = g.s; for (const t of T.values()) { t.elo = 1500 + (t.elo - 1500) * P.carry; for (const k of ["o", "d", "o2", "d2", "ha"]) t[k] *= P.rc; t.s *= 0.3; t.sw *= 0.3; t.first *= 0.5; t.g = t.w = t.l = t.pf = t.pa = 0; t.last = 0; t.log = []; } }
    if (g.sa == null || (upto && g.d >= upto)) continue;
    const f = feat(g), m = g.sa - g.sb, tot = g.sa + g.sb, reg = g.ot && g.q ? g.q.reduce((a, q) => a + q[0] + q[1], 0) : tot; rows.push({ g, s: g.s, m, tot, y: m > 0 ? 1 : 0, ...f });
    const A = team(g.a), B = team(g.b), hh = f.home ? hc : 0;
    // Elo with the winning margin
    const ed = A.elo - B.elo + (f.home ? 28 * hc : 0), pe = 1 / (1 + 10 ** (-ed / 400)), mov = Math.log(Math.abs(m) + 1) * (2.2 / ((m > 0 ? ed : -ed) * 0.001 + 2.2)), de = P.k * mov * ((m > 0 ? 1 : 0) - pe); A.elo += de; B.elo -= de;
    // attack and defence in points (d = points allowed above average); overtime points are taken out
    const sc = reg / tot, pa = g.sa * sc, pb = g.sb * sc, e = f.n < 6 ? P.early : 1;
    for (const [o, d, lr] of [["o", "d", P.lr * e], ["o2", "d2", P.lr2]]) { const xa = clip(pa - (mu + hh / 2 + A[o] + B[d]), P.cap), xb = clip(pb - (mu - hh / 2 + B[o] + A[d]), P.cap); A[o] += lr * xa / 2; B[d] += lr * xa / 2; B[o] += lr * xb / 2; A[d] += lr * xb / 2; }
    const om = clip(m, P.cap) - hh, sA = A.sw ? A.s / (A.sw + 4) : 0, sB = B.sw ? B.s / (B.sw + 4) : 0, dc = 0.5 ** (1 / P.hl); A.s = A.s * dc + om + sB; A.sw = A.sw * dc + 1; B.s = B.s * dc - om + sA; B.sw = B.sw * dc + 1;
    A.ha += 0.04 * (clip(m, P.cap) - hh - (A.o - A.d - B.o + B.d)); if (g.q) { const h1 = g.q[0][0] + g.q[1][0] - g.q[0][1] - g.q[1][1]; A.first += 0.08 * (h1 - hh / 2 - A.first); B.first += 0.08 * (-h1 + hh / 2 - B.first); }
    if (f.home) hc += 0.004 * (clip(m, P.cap) - (A.o - A.d - B.o + B.d) - hc); mu += 0.01 * (reg / 2 - mu); lgT += 0.012 * (reg - lgT);
    const hk = [g.a, g.b].sort().join("|"), hx = H2H.get(hk) || { a: g.a, m: 0, n: 0 }; hx.m = hx.m * 0.85 + (hx.a === g.a ? 1 : -1) * (clip(m, P.cap) - hh); hx.n = hx.n * 0.85 + 1; H2H.set(hk, hx);
    const v = venues.get(g.a) || new Map(); v.set(g.city, (v.get(g.city) || 0) + 1); venues.set(g.a, v);
    for (const [t, op, my, th, ho, wn] of [[A, g.b, g.sa, g.sb, 1, m > 0], [B, g.a, g.sb, g.sa, 0, m < 0]]) { t.g++; wn ? t.w++ : t.l++; t.pf += my; t.pa += th; t.last = Date.parse(g.d); t.log.push({ d: g.d, op, ho, my, th, ot: g.ot }); }
  }
  return { rows, T, feat, H2H, hc: () => hc, lgT: () => lgT };
}
// ridge regression; column 0 = home court (1 at home, 0 at a neutral site), unpenalised
export function ridge(X, Y, lam, W = null) { const p = X[0].length, A = Array.from({ length: p }, (_, i) => { const a = Array(p + 1).fill(0); a[i] = i ? lam : 1e-6; return a; });
  for (let n = 0; n < X.length; n++) { const x = X[n], w = W ? W[n] : 1; for (let i = 0; i < p; i++) { A[i][p] += w * x[i] * Y[n]; for (let j = 0; j < p; j++) A[i][j] += w * x[i] * x[j]; } }
  for (let i = 0; i < p; i++) { const d = A[i][i]; for (let j = i; j <= p; j++) A[i][j] /= d; for (let k = 0; k < p; k++) if (k !== i) { const f = A[k][i]; if (f) for (let j = i; j <= p; j++) A[k][j] -= f * A[i][j]; } } return A.map((a) => a[p]); }
export const sdOf = (rows, get) => { const v = rows.map(get), m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1; };
export function fitMargin(rows, keys, lam) { const sd = keys.map((k) => sdOf(rows, (r) => r.x[k])), b = ridge(rows.map((r) => [r.home, ...keys.map((k, i) => r.x[k] / sd[i])]), rows.map((r) => clip(r.m, 30)), lam); const M = { keys, home: b[0], w: keys.map((k, i) => b[i + 1] / sd[i]) }; M.sd = Math.sqrt(rows.reduce((a, r) => a + (r.m - marginOf(M, r)) ** 2, 0) / rows.length); return M; }
export const marginOf = (M, r) => M.home * r.home + M.keys.reduce((s, k, i) => s + M.w[i] * r.x[k], 0);
export function fitTotal(rows, keys, lam) { const mean = {}, sd = {}; for (const k of keys) { mean[k] = rows.reduce((a, r) => a + r.t[k], 0) / rows.length; sd[k] = sdOf(rows, (r) => r.t[k]); } const base = rows.reduce((a, r) => a + r.tot - r.t.tlg, 0) / rows.length, K = keys.filter((k) => k !== "tlg"), b = ridge(rows.map((r) => [1, ...K.map((k) => (r.t[k] - mean[k]) / sd[k])]), rows.map((r) => r.tot - r.t.tlg - base), lam); const M = { keys: K, base: base + b[0], mean: K.map((k) => mean[k]), w: K.map((k, i) => b[i + 1] / sd[k]) }; M.sd = Math.sqrt(rows.reduce((a, r) => a + (r.tot - totalOf(M, r)) ** 2, 0) / rows.length); return M; }
export const totalOf = (M, r) => r.t.tlg + M.base + M.keys.reduce((s, k, i) => s + M.w[i] * (r.t[k] - M.mean[i]), 0);
export const Phi = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), q = 0.3989423 * Math.exp(-x * x / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - q : q; };
