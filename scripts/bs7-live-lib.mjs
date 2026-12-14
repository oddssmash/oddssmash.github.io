// BS7 LIVE LAB helpers (brainstorm 7): rebuilds game states at fixed moments from data/pbp + data/games, walk-forward.
// Pure reads. Used by scripts/bs7-live-team.mjs and scripts/bs7-live-props.mjs. No network, no odds.
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./lib/util.mjs";
import { phi } from "./lib/stats.mjs";

export const pnorm = (z) => phi(z);
export const TEST_FROM = "2026-03-20T00:00Z"; // same split date as scripts/live-lab.mjs
export const QF = [1.036, 0.997, 1.01, 0.957]; // site quarter factors (public/app.js liveMC)
export const half = (v) => Math.round(v - 0.5) + 0.5;
const HEAVE = 65536;
export const elOf = (per, sec) => (per <= 4 ? (per - 1) * 720 + 720 - sec : 2880 + (per - 5) * 300 + 300 - sec);
const inBy = (per, sec, P, S) => per < P || (per === P && sec >= S);

export function loadGames() {
  const G = [];
  for (const f of fs.readdirSync(path.join(DATA, "pbp"))) {
    let p, g; try { p = JSON.parse(fs.readFileSync(path.join(DATA, "pbp", f), "utf8")); g = JSON.parse(fs.readFileSync(path.join(DATA, "games", f), "utf8")); } catch { continue; }
    if (p.np || p.gap || !g.completed || !(g.stype === 2 || g.stype === 3) || !p.sc?.length || !p.q?.[0]?.length) continue;
    G.push({ p, g });
  }
  G.sort((a, b) => a.g.date.localeCompare(b.g.date));
  return G;
}

// On-court stints per player, from substitutions plus shot / free-throw activity (who starts each period is inferred:
// a player whose first event in the period is not a sub-in was on the floor at the start).
export function stints(p) {
  const res = {}, nper = p.q[0].length;
  for (let per = 1; per <= nper; per++) {
    const len = per <= 4 ? 720 : 300, base = per <= 4 ? (per - 1) * 720 : 2880 + (per - 5) * 300;
    for (const side of [0, 1]) {
      const ev = [];
      for (const s of p.shots) if (s[2] === per && s[1] === side && s[0]) ev.push({ sec: s[3], k: "act", pid: s[0], o: 0 });
      for (const f of p.ft) if (f[2] === per && f[1] === side && f[0]) ev.push({ sec: f[3], k: "act", pid: f[0], o: 0 });
      for (const s of p.subs) if (s[0] === per && s[2] === side) { if (s[4]) ev.push({ sec: s[1], k: "out", pid: s[4], o: 1 }); if (s[3]) ev.push({ sec: s[1], k: "in", pid: s[3], o: 2 }); }
      ev.sort((a, b) => b.sec - a.sec || a.o - b.o);
      const first = {}; for (const e of ev) if (!(e.pid in first)) first[e.pid] = e.k;
      const start = {}; for (const pid in first) if (first[pid] !== "in") start[pid] = len;
      for (const e of ev) {
        if (e.k === "out" && e.pid in start) { (res[e.pid] ||= []).push([base + len - start[e.pid], base + len - e.sec]); delete start[e.pid]; }
        else if (e.k === "in" && !(e.pid in start)) start[e.pid] = e.sec;
      }
      for (const pid in start) (res[pid] ||= []).push([base + len - start[pid], base + len]);
    }
  }
  return res;
}
export const minAt = (st, T) => (st || []).reduce((s, [a, b]) => s + Math.max(0, Math.min(b, T) - a), 0) / 60;

// score (home, away) after everything up to elapsed second e (inclusive)
export function scoreAtEl(sc, e) { let h = 0, a = 0; for (const r of sc) { if (elOf(r[0], r[1]) <= e) { h = r[2]; a = r[3]; } else break; } return [h, a]; }

// team box so far at moment (P, S)
export function teamSoFar(p, P, S) {
  const z = () => ({ pts: 0, fga: 0, fgm: 0, tpa: 0, tpm: 0, fta: 0, ftm: 0, ptsPer: 0, ftaPer: 0, pl: {} });
  const T = [z(), z()];
  const pl = (t, id) => (t.pl[id] ||= { pts: 0, fga: 0, fta: 0, tpa: 0, tpm: 0 });
  for (const s of p.shots) {
    if (!inBy(s[2], s[3], P, S)) continue;
    const t = T[s[1]], heave = s[9] & HEAVE, x = pl(t, s[0]);
    if (!heave) { t.fga++; x.fga++; if (s[7] === 3) { t.tpa++; x.tpa++; } }
    if (s[8]) { t.fgm++; t.pts += s[7]; x.pts += s[7]; if (s[7] === 3) { t.tpm++; x.tpm++; } if (s[2] === P) t.ptsPer += s[7]; }
  }
  for (const f of p.ft) {
    if (!inBy(f[2], f[3], P, S)) continue;
    const t = T[f[1]], x = pl(t, f[0]); t.fta++; x.fta++; if (f[2] === P && f[6] === 0) t.ftaPer++;
    if (f[4]) { t.ftm++; t.pts++; x.pts++; if (f[2] === P) t.ptsPer++; }
  }
  return T;
}

// Walk-forward pre-game ratings (same EWMA as scripts/live-lab.mjs, plus per-quarter, bench and player rates)
export function makeRatings() {
  const TS = {}, LG = { pts: 113 }, HOME = 1.4, A = 0.1;
  const ts = (t) => (TS[t] ||= { f: LG.pts, a: LG.pts, n: 0, qf: [0, 0, 0, 0].map(() => LG.pts / 4), qa: [0, 0, 0, 0].map(() => LG.pts / 4), bN: 0, sN: 0, pl: {} });
  function pre(g) {
    const H = ts(g.home), Aw = ts(g.away);
    const preH = (H.f + Aw.a) / 2 + HOME, preA = (Aw.f + H.a) / 2 - HOME;
    const qM = [0, 1, 2, 3].map((q) => (H.qf[q] + Aw.qa[q]) / 2 - (Aw.qf[q] + H.qa[q]) / 2 + HOME / 2);
    const qT = [0, 1, 2, 3].map((q) => (H.qf[q] + Aw.qa[q]) / 2 + (Aw.qf[q] + H.qa[q]) / 2);
    return { ready: H.n >= 5 && Aw.n >= 5, preM: preH - preA, preT: preH + preA, qM, qT, H, Aw, benchRel: (H.bN - H.sN) - (Aw.bN - Aw.sN), benchDiff: H.bN - Aw.bN };
  }
  function update(g, p) {
    const H = ts(g.home), Aw = ts(g.away);
    const up = (T, f, a) => { T.f += A * (f - T.f); T.a += A * (a - T.a); T.n++; };
    up(H, g.hs, g.as); up(Aw, g.as, g.hs); LG.pts += 0.02 * ((g.hs + g.as) / 2 - LG.pts);
    for (let q = 0; q < 4; q++) { const h = p.q[0][q] ?? 0, a = p.q[1][q] ?? 0; H.qf[q] += A * (h - H.qf[q]); H.qa[q] += A * (a - H.qa[q]); Aw.qf[q] += A * (a - Aw.qf[q]); Aw.qa[q] += A * (h - Aw.qa[q]); }
    for (const T of [H, Aw]) {
      const mine = g.players.filter((x) => !x.dnp && x.min && x.t === (T === H ? g.home : g.away));
      const net = (arr) => { const m = arr.reduce((s, x) => s + x.min, 0); return m > 0 ? arr.reduce((s, x) => s + (x.pm || 0), 0) / m * 48 : 0; };
      T.bN += A * (net(mine.filter((x) => !x.st)) - T.bN); T.sN += A * (net(mine.filter((x) => x.st)) - T.sN);
    }
    for (const pl of g.players) {
      if (pl.dnp || !pl.min) continue; const T = pl.t === g.home ? H : Aw;
      const use = (pl.fga + 0.44 * pl.fta) / pl.min;
      const s = (T.pl[pl.id] ||= { pts: pl.pts, min: pl.min, v: pl.pts * pl.pts, tpm: pl.tpm, tpa: pl.tpa, use, ppu: pl.pts / Math.max(1, pl.fga + 0.44 * pl.fta), n: 0 });
      const k = 0.15; s.pts += k * (pl.pts - s.pts); s.min += k * (pl.min - s.min); s.v += k * (pl.pts * pl.pts - s.v); s.tpm += k * (pl.tpm - s.tpm); s.tpa += k * (pl.tpa - s.tpa); s.use += k * (use - s.use);
      if (pl.fga + pl.fta > 0) s.ppu += k * (pl.pts / (pl.fga + 0.44 * pl.fta) - s.ppu);
      s.n++;
    }
  }
  return { pre, update, ts };
}

// ---------- scoring helpers ----------
export function ols(X, y) { // normal equations with tiny ridge
  const k = X[0].length, A = Array.from({ length: k }, () => Array(k).fill(0)), b = Array(k).fill(0);
  for (let i = 0; i < X.length; i++) for (let a = 0; a < k; a++) { b[a] += X[i][a] * y[i]; for (let c = 0; c < k; c++) A[a][c] += X[i][a] * X[i][c]; }
  for (let a = 0; a < k; a++) A[a][a] += 1e-6;
  for (let i = 0; i < k; i++) { let m = i; for (let r = i + 1; r < k; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r; [A[i], A[m]] = [A[m], A[i]]; [b[i], b[m]] = [b[m], b[i]]; for (let r = 0; r < k; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c < k; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; } }
  const beta = b.map((v, i) => v / A[i][i]);
  const res = y.map((v, i) => v - X[i].reduce((s, x, j) => s + x * beta[j], 0)), s2 = res.reduce((s, r) => s + r * r, 0) / Math.max(1, y.length - k);
  // standard errors from (X'X)^-1 diag: recompute inverse cheaply via column solves
  const XtX = Array.from({ length: k }, () => Array(k).fill(0)); for (const r of X) for (let a = 0; a < k; a++) for (let c = 0; c < k; c++) XtX[a][c] += r[a] * r[c];
  const se = []; for (let j = 0; j < k; j++) { const e = Array(k).fill(0); e[j] = 1; se.push(Math.sqrt(s2 * solve(XtX, e)[j])); }
  return { beta, se, t: beta.map((v, i) => v / se[i]) };
}
function solve(M, v) { const k = v.length, A = M.map((r) => [...r]), b = [...v]; for (let i = 0; i < k; i++) A[i][i] += 1e-9; for (let i = 0; i < k; i++) { let m = i; for (let r = i + 1; r < k; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r; [A[i], A[m]] = [A[m], A[i]]; [b[i], b[m]] = [b[m], b[i]]; for (let r = 0; r < k; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c < k; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; } } return b.map((x, i) => x / A[i][i]); }

// grade binary probabilities: n, Brier, hit rate of calls at 55%+ and 60%+, calibration bands
export function grade(items) { // items: [{q, y}] with y in {0,1}
  const r = { n: items.length, brier: 0, c55: { n: 0, hit: 0 }, c60: { n: 0, hit: 0 }, bands: {} };
  for (const { q, y } of items) {
    r.brier += (q - y) ** 2; const c = Math.max(q, 1 - q), ok = (q >= 0.5) === (y === 1);
    if (c >= 0.55) { r.c55.n++; if (ok) r.c55.hit++; } if (c >= 0.6) { r.c60.n++; if (ok) r.c60.hit++; }
    const k = c >= 0.9 ? "90+" : c >= 0.8 ? "80-90" : c >= 0.7 ? "70-80" : c >= 0.6 ? "60-70" : c >= 0.55 ? "55-60" : "50-55";
    const B = (r.bands[k] ||= { n: 0, hit: 0, said: 0 }); B.n++; B.said += c; if (ok) B.hit++;
  }
  r.brier = +(r.brier / Math.max(1, r.n)).toFixed(4);
  for (const c of [r.c55, r.c60]) c.rate = c.n ? +(c.hit / c.n).toFixed(3) : null;
  for (const k in r.bands) { const B = r.bands[k]; B.said = +(B.said / B.n).toFixed(3); B.rate = +(B.hit / B.n).toFixed(3); }
  return r;
}
export const rmse = (a) => +Math.sqrt(a.reduce((s, x) => s + x * x, 0) / Math.max(1, a.length)).toFixed(3);
