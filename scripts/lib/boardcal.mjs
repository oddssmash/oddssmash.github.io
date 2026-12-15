// BOARD MILESTONE CALIBRATION (2026-12-15): the high-confidence board's player overs (pts/reb/ast/tpm "N+") were stated
// too high in the walk-forward calibration. Each player-stat chance on the board is recalibrated before the 85% rule picks
// the strictest line:  logit q = a[stat] + b[stat] * logit p  (+ lowMin term, which may only be a penalty, <= 0).
//
// Version 2 (reopt-fix, 2026-12-15) replaces version 1 after QA:
// - ONE DNP basis for the board, its calibration and its grading: a player who did not play (DNP, 0 minutes or missing
//   from the box score) is a MISS for an over (a reader who takes the pick before tip-off loses unless the book voids it).
//   Version 1 was fitted with DNP = void and its projected-minutes term came out as a +1.075 logit boost.
// - Refit on that basis with the same split (cut 2026-04-11, 5-fold game-clustered CV on older games, confirmed on newer
//   games with a game-clustered bootstrap, 2000 draws, seed 20261215). CV preferred C3 (with lowMin = -0.84, a penalty),
//   but on newer games C3 was worse than plain per-market Platt C1 (log loss +0.0017, 95% +0.0007 to +0.0027), so by the
//   pre-registered rule C1 is adopted: lowMin = 0. C1 vs raw on newer games: log loss -0.0077 (95% -0.0102 to -0.0050),
//   Brier -0.0021 (95% -0.0028 to -0.0013), 477 games.
// - Range rule: calibration is only applied inside the fitted raw range 0.75-0.995. Raw < 0.75 keeps its raw chance (so it
//   is never on the 85% board); raw > 0.995 is calibrated at 0.995 (no extrapolation).
// Lab: G:/claude-work/oddssmash/reopt-fix (CRITERIA-dnp.md, fit-dnp.mjs, fit-dnp-out.json). Inputs are only the simulated
// chance and pre-game facts. No sportsbook data.
// Kept out of the engine hash (simulate.mjs ENGINE_SRC) on purpose: the board-table cache is versioned by BOARD_CAL_VERSION.
export const BOARD_CAL_VERSION = 2;
export const RAW_RANGE = [0.75, 0.995];
export const DNP_BASIS = "miss";
// production: refit on all 1588 walk-forward calibration games (2025-11 to 2026-12-13), 82650 calls, DNP = miss
export const COEF = { pts: { a: -0.4843, b: 1.0855 }, reb: { a: -0.358, b: 0.957 }, ast: { a: -0.5824, b: 1.0508 }, tpm: { a: -0.3483, b: 0.9635 }, lowMin: 0,
  form: "C1: per-market Platt (C3 projected-minutes term rejected on newer games)", fittedOn: "all 1588 walk-forward calibration games (2025-11 to 2026-12-13), 82650 calls, DNP = miss" };
// held-out check: the same form fitted on OLDER games only (before the cut); applied to games on/after the cut these are
// out-of-sample figures (the site shows them beside the in-sample production figures)
export const HELD_OUT = { cut: "2026-04-11T02:00Z", coef: { pts: { a: -0.4392, b: 1.0562 }, reb: { a: -0.3535, b: 0.9419 }, ast: { a: -0.5989, b: 1.0472 }, tpm: { a: -0.3695, b: 0.9802 }, lowMin: 0 } };
const logit = (p) => { const q = Math.min(0.9995, Math.max(0.0005, p)); return Math.log(q / (1 - q)); };
// f: { projMin }
export function boardFeatures(f) {
  return { lowMin: Math.max(0, 30 - (f.projMin || 0)) / 10 };
}
export function calibrateBoardP(stat, p, x, coef = COEF) {
  const c = coef[stat]; if (!c || !(p >= RAW_RANGE[0])) return p; // outside the fitted range: no calibration, not board-eligible
  const z = c.a + c.b * logit(Math.min(p, RAW_RANGE[1])) + Math.min(0, coef.lowMin || 0) * ((x && x.lowMin) || 0);
  return 1 / (1 + Math.exp(-z));
}
