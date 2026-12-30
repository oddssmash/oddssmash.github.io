// TEAM RATING (Dec 30 2026, replaces the Elo rating, the cross-region pull and the PH/ID/MY bonus).
// Every team has a skill (log-odds of a single game) and an uncertainty. A team starts at its region's level; regions are
// linked only by results between them, so a team's rating and its region's level are learned together (a Kalman filter with
// the full covariance, Bradley-Terry likelihood). Uncertainty grows with time, with a new season and with roster changes,
// and a chance between two teams we know little about, or whose regions rarely meet, is pulled toward 50% by exactly that
// uncertainty: logit = (skill A - skill B) x shrink, shrink = 1 / sqrt(1 + 0.5 x (variance of the gap + series noise)).
// Settings chosen on series before 2026-10-16 (all series + a quarter weight on international ones), checked on later ones.
// Every match is rated from earlier results only.
export const KF = { r0: 1.7, t0: 1, q: 0.0016, brk: 0.02, ss: 0.9, ros: 1, rev: 0.001, newT: -0.8, plug: 0.5 };
const DAY = 86400000, lg = (x) => 1 / (1 + Math.exp(-x));
const COUNTRY = { malaysia: "MY", laos: "LA", nepal: "SA", india: "SA", mongolia: "MN", russia: "CIS", "united states": "AMER", mexico: "AMER", brazil: "AMER", "dominican republic": "AMER", "saudi arabia": "MENA", indonesia: "ID", vietnam: "VN", turkey: "TR", "united kingdom": "EU", japan: "JP", philippines: "PH" };
const JOIN = { BR: "AMER", LATAM: "AMER" }; // Brazil and Latin America now play one Americas circuit
const FIXED = { "bushido wildcats": "TR" };
// rows: { date, league, page, kind, region, a, b, ga, gb, LA, LB } (LA/LB = lineup names); returns the state after all rows
export function homesOf(rows, countries = {}, extra = []) {
  const H = new Map(); for (const m of rows) if (m.kind !== "intl") for (const t of [m.a, m.b]) if (!H.has(t)) H.set(t, FIXED[t.toLowerCase()] || JOIN[m.region] || m.region);
  for (const m of [...rows, ...extra]) for (const t of [m.a, m.b]) if (!H.has(t)) H.set(t, COUNTRY[String(countries[t] || "").toLowerCase()] || (/MCT AMER/.test(m.league) ? "AMER" : /East Asia.*Korea/.test(m.page) ? "KR" : /East Asia.*Japan/.test(m.page) ? "JP" : /MCT EA/.test(m.league) ? "JP" : /Mahar/.test(m.league) ? "MM" : /BetBoom|EMEA/.test(m.league) ? "CIS" : /IESF/.test(m.league) ? "NAT" : "OTHER"));
  return H;
}
export function rate(rows, home, P = KF) {
  const n0 = home.size + new Set(home.values()).size + 40, V = new Float64Array(n0 * n0), M = new Float64Array(n0), id = new Map(), rid = new Map(), meta = []; let n = 0;
  const reg = (r) => { if (rid.has(r)) return rid.get(r); const i = n++; rid.set(r, i); V[i * n0 + i] = P.r0 ** 2; meta[i] = { reg: r }; return i; };
  const team = (t, d) => { let i = id.get(t); if (i != null) return i; const r = reg(home.get(t) || "OTHER"); i = n++; id.set(t, i);
    for (let j = 0; j < n; j++) { V[i * n0 + j] = V[r * n0 + j]; V[j * n0 + i] = V[j * n0 + r]; } V[i * n0 + i] = V[r * n0 + r] + P.t0 ** 2; M[i] = M[r] + P.newT; meta[i] = { r, t: d, n: 0 }; return i; };
  // time, new season and roster changes since the team's last series
  const age = (i, d, season, L) => { const x = meta[i], g = Math.min(300, Math.max(0, d - x.t)); x.t = Math.max(d, x.t); let add = P.q * g; if (season) { if (x.s && x.s !== season) add += P.brk; x.s = season; }
    if (L && L.length >= 5) { if (x.pl) add += (P.ros * Math.max(0, 5 - L.filter((p) => x.pl.includes(p)).length)) / 5; x.pl = L; }
    const k = Math.exp(-P.rev * g), r = x.r; if (k < 1 && add > 0) { M[i] = k * M[i] + (1 - k) * M[r]; for (let j = 0; j < n; j++) if (j !== i) { const c = k * V[i * n0 + j] + (1 - k) * V[r * n0 + j]; if (j !== r) V[i * n0 + j] = V[j * n0 + i] = c; else x.c = c; }
      const vir = V[i * n0 + r]; V[i * n0 + i] = k * k * V[i * n0 + i] + 2 * k * (1 - k) * vir + (1 - k) ** 2 * V[r * n0 + r] + (1 - k * k) * P.t0 ** 2 * 0.5; V[i * n0 + r] = V[r * n0 + i] = x.c; }
    V[i * n0 + i] += add; };
  const gap = (a, b) => ({ mu: M[a] - M[b], v: Math.max(1e-6, V[a * n0 + a] + V[b * n0 + b] - 2 * V[a * n0 + b]) }), shrink = (v) => 1 / Math.sqrt(1 + P.plug * (v + P.ss ** 2));
  const pre = new Map(), hist = new Map();
  for (const m of rows) { const d = Date.parse(m.date) / DAY, a = team(m.a, d), b = team(m.b, d), season = m.kind === "intl" ? null : m.page.split("/").slice(0, -1).join("/");
    age(a, d, season, m.LA); age(b, d, season, m.LB);
    const { mu, v } = gap(a, b), k = shrink(v); if (m.key) pre.set(m.key, { d: mu * k, k, mu, v, n: [meta[a].n, meta[b].n] }); meta[a].n++; meta[b].n++;
    const N = m.ga + m.gb; if (!N) continue; const vt = v + P.ss ** 2; let e = mu;
    for (let i = 0; i < 8; i++) { const p = lg(e); e += (m.ga - N * p - (e - mu) / vt) / (N * p * (1 - p) + 1 / vt); } // most likely gap in this series
    const p = lg(e), post = 1 / (N * p * (1 - p) + 1 / vt), dm = (e - mu) / vt, dv = (vt - post) / (vt * vt), K = new Float64Array(n);
    for (let j = 0; j < n; j++) K[j] = V[j * n0 + a] - V[j * n0 + b];
    for (let i = 0; i < n; i++) { const ki = K[i]; if (!ki) continue; M[i] += ki * dm; const o = i * n0, f = ki * dv; for (let j = 0; j < n; j++) V[o + j] -= f * K[j]; }
    for (const [t, i] of [[m.a, a], [m.b, b]]) (hist.get(t) || hist.set(t, []).get(t)).push([m.date, M[i]]);
  }
  // 1500 on the site = the average team that played in the last 180 days
  const end = rows.length ? Date.parse(rows.at(-1).date) / DAY : 0, live = [...id].filter(([, i]) => end - meta[i].t <= 180 && meta[i].n >= 3), mid = live.reduce((s, [, i]) => s + M[i], 0) / Math.max(1, live.length);
  return { pre, hist, mid, regions: Object.fromEntries([...rid].map(([r, i]) => [r, M[i] - mid])), names: [...id.keys()],
    has: (t) => id.has(t), n: (t) => (id.has(t) ? meta[id.get(t)].n : 0), mean: (t) => (id.has(t) ? M[id.get(t)] - mid : null), sd: (t) => { const i = id.get(t); return i == null ? null : Math.sqrt(V[i * n0 + i]); },
    // apply the time that passed (and a changed lineup) before an upcoming match, once
    age: (t, date, season, L) => { const i = id.get(t); if (i != null) age(i, Date.parse(date) / DAY, season, L); },
    // logit of a single game for a over b, already pulled toward 50% by the uncertainty
    pair: (a, b) => { const d = end, i = team(a, d), j = team(b, d), { mu, v } = gap(i, j), k = shrink(v); return { d: mu * k, k, mu, v }; } };
}
