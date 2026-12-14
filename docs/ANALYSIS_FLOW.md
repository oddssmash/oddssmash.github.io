# ODDSSMASH analysis flow (updated 2026-12-14)

One flow for every sport (NBA, FIBA, MLBB, Dota 2). A step or factor is used only if it is proven on games the model had not seen.
Statistical analysis only, not betting advice. Sportsbook lines are used only to grade picks, never as a model input.

## Why a new flow: what the records show (live data, 14 Dec 2026)

| Sport / market | Record | What it means |
|---|---|---|
| NBA Picks tab (all) | 3917/4412, 89% | Mostly safe alternate lines (e.g. "15+ points" for a 20-point scorer). Accurate, but it hides the real problem below. |
| NBA moneyline at the sportsbook main line | 70/122, 57% | Calls at 50-60%: 37/76 (49%, coin flip). Calls at 60%+: 33/46 (72%). |
| NBA player props at the main line | 493/882, 56% | Our chance doesn't track results: picks at 80-85% hit 17/39 (44%), picks at 60-65% hit 62%. Rebounds under 67% and threes over 60% are best; assists 52%. |
| NBA spread / total at the main line | 50% / 47% | Coin flips except spread calls at 65%+ (13/17). |
| FIBA player props | 7 days 26/54 (48%) | Not working this week. |
| FIBA totals | 30 days 53/109 (49%) | Coin flip. |
| Dota 2 duration / total kills | 30 days 42% / 50% | Worse than a coin flip. |
| Dota 2 Draft lab | Draft layer judged on 3,978 held-out games: Brier 0.2209 vs ratings alone 0.2230, winners 54.6% | The draft adds almost nothing, but the Draft lab shows its swings as if they were sure. |
| Dota 2 series winner / total maps / kill handicap | 68% / 65% / 63% | Working. |
| MLBB series winner (60%+) | 11/14 (79%) | Working, but a small sample. |

Shurzy.com: its robots.txt blocks AI crawlers (ClaudeBot, anthropic-ai), so it isn't used.

## The flow: 7 steps, every game, every sport

1. **Data gate.** A game is projected only when its inputs are fresh: lineup or roster confirmed within 6 hours (NBA/FIBA), or both teams' rosters known (esports). Otherwise it shows "waiting for lineups" and makes no pick.
2. **Base strength.** Walk-forward team ratings (offence, defence, pace, home court / side), recent games counting more. This is the only always-on layer.
3. **Availability.** Expected minutes per player from injury reports and recent rotation. A missing starter moves the team rating by that player's on/off value. For esports: roster changes and stand-ins.
4. **Extra layers, on probation.** Matchup, form, head-to-head, draft, travel, rest. Each layer is re-tested on every run on the newest 40% of games and stays on only while it beats step 2+3 on both Brier score and winners. Today's results: NBA matchup layer on; head-to-head and form off in all sports; Dota/MLBB draft layer barely helps, so it is shrunk to its tested size.
5. **Calibration per market.** The raw chance is mapped to what actually happened at that chance in held-out games, per sport and per market (moneyline, spread, total, each prop stat, each Dota line). Example: an NBA prop "80%" becomes about 55%. Shown chances are always the calibrated ones.
6. **Pick gate.** A line becomes a **Pick** only if its market has a held-out record of 58%+ on 50+ games at that calibrated level. Otherwise it is shown as a **Lean** (or not shown) and isn't counted in the record. Starting rules from today's data:
   - NBA moneyline: pick at 60%+ only. 50-60% is a lean.
   - NBA props at the main line: only the stats and sides that pass (now: rebounds under, threes over). Others are leans until they pass.
   - NBA spread: 65%+ only. Totals: no picks until a version passes.
   - FIBA totals and props: leans only until they pass again.
   - Dota 2 duration and total kills: leans only. Series winner, total maps and kill handicap stay picks.
   - Alternate safe lines ("15+ points") stay on a separate **Safe lines** list with their own record, not mixed into the headline.
7. **Honest grading and re-test.** Every pick is frozen before start and graded after the final. The headline record is against the sportsbook main line where one exists. Each run re-checks steps 4-6: a market that drops below 55% over its last 50 picks is demoted to lean, and one that reaches 58%+ over 50 is promoted.

### Draft lab (Dota 2 and MLBB)
- Show the draft's effect at its tested size (step 4), with a "how much the draft really matters" note: on held-out Dota games the draft moves the winner call by about 0.1 points.
- Add the missing analysis: per pick, the hero's patch win rate and game count, best and worst counters with game counts, combo partners, and a reliability tag (few games = shown faded).
- Grade Draft lab calls against finished pro drafts (draft at lock to result) and show that record on the Draft lab page.

## Order of work (each step tested, then pushed)
1. Pick gate and calibration for the NBA moneyline and props, plus the headline record against the main line (biggest gap).
2. Dota 2 duration/kills and FIBA totals/props demoted to leans; promote and demote rules running every update.
3. Draft lab: tested-size draft effect, extra hero, counter and combo detail, Draft lab record.
4. Same calibration and gate for MLBB and FIBA winners.

## Built and tested (2026-12-14)

**NBA player props: its own formula** (`scripts/props-lab.mjs`, runs on every refresh)
- Expected stat = per-minute rate (recent games count more) × expected minutes (starter or bench) × what the opponent allows per 48 × home, plus minutes freed by teammates who are out (×0.5 for points and rebounds), corrected for our past over-projection (3–4%). Chance from the player's own spread of results (negative binomial).
- Chosen on the older 60% of ~1,800 box scores and judged on the newer 40%. It beats last-10 average, season average and plain rate × minutes on every stat.
- Against 860 real sportsbook main-line props: Brier 0.2725 → 0.247. Calls at 60%+ after calibration: overs 34/54 (63%), unders 32/48 (67%). The old formula hit 55–56% whatever it said.
- Tested and not added (no gain): opponent defense by position, back-to-back minutes, recent minutes trend.
- Per-prediction QA: 15+ games, 20+ minutes a game, line within the player's range, played in the last 10 days, not questionable. A prop is a Pick only at a calibrated 60%+ with every check passed.
- Top 10 props tab: Picks only, one per player, both sportsbook prices 1.70 or more, so the picked side pays at least 1.70. Prices filter the list only.

**Dota 2 Draft lab**
- Player-hero experience (each player's decayed pro games on the hero he plays) is adopted. Held-out 6,152 games: Brier 0.2249 → 0.2239, winners 63.3% → 63.6%. It is re-tested every run and kept only if it helps. A player's win rate on the hero added nothing.
- The draft-alone chance is sized to its tested effect (×0.7). Draft-only calls win 54% of pro games.
- Each pick shows the roster's pro games on that hero, and heroes with fewer than 10 recent pro games are flagged.

## Round 2 decisions (Doctor Strange rule, 2026-12-14)
Each open choice was settled the same way. We listed the variants and wrote the rule for choosing before scoring anything. The winner was chosen on older games only, then confirmed on newer games, with the bootstrap clustered by series or date.

**Dota 2** (`scripts/dota2/decide-dota.mjs`, `data/dota2/decide-dota.json`)
- Kills picks stay counted. No one-pick-per-series cap: the cap made the record less honest and cut the hit rate.
- The stated chance uses a separate Platt calibration per market instead of the trim (k 0.75). On older games the two tie.
- Series model: ±0.07 carry-over plus a pooled shock (SD 0.4). Elo fade uses a 1,460-day half-life, with no K boost after patches.
- W3 is the published chance after the draft.
- Headline: out-of-sample 71.8% (95% range 67.0–76.7%), 607 picks in 220 series, 2026-11-07 to 2026-12-13. This is a back-test and replaces the old 72.2%.

**MLBB** (`scripts/mlbb/decide-mlbb.mjs`, `data/mlbb/decide-mlbb.json`)
- Cross-region pull 0.1, plus a 0.3 bonus for PH, ID and MY. Team rating is Elo alone.
- The hero term counts games from before the current patch at ×0.25.
- Game 1 gives the blue side +0.15.
- Series score uses V9 with a 5-point widening band.
- A pick needs a widened chance of 65% or more.
- Back-test hit rate: domestic about 81%, international about 61% (small sample). M8 chances are marked low confidence.
- mlcounters.app ranked data appears in the Draft lab as context only, labelled "Ranked meta (not pro)". It did not improve the forecast on newer games.

**NBA**
- Pre-game absences come only from the official injury report 30 minutes before tip. Using "did not play" from the box score is hindsight and has been removed from back-tests.
- Spreads stay out of picks. Totals are shown as leans only.
- The assists setting after Q3 is corrected to the tested values (1.2 / 0.92; points keep 1.3 / 0.95).
- Decider: `scripts/decide-nba.mjs`, `data/decide-nba.json`.
  - Moneyline chances are shrunk toward 50% (logit ×0.85).
  - Teammate-out boost is 0.25 for minutes, rebounds and assists; points keep 0.5.
  - The spread of points outcomes is widened ×2.
  - Combos are priced by a correlated simulation, never by adding the stats as if independent. This is not proven yet.
  - Assist overs stated at 70% or more are dropped.
  - The pre-game Q1 share is lowered. Quarter factors are 0.9975, 1.01, 1.0231 and 0.9694.
  - No moneyline skip rules.
- Top picks back-test, from 2026-12-03 to 2026-12-14 with injuries as known 30 minutes before tip: 31/42 (73.8%, 95% range 58.9–84.7%). This replaces 31/43, which used who actually played.
- Every logged main-line pick: 675/1236 (54.6%).
- Picks priced 1.55 or more: 41/80 (51.3%), against a break-even of about 54%.
- Samples are small (14 newer days), so these are back-tests, not a track record.

**Sources:** StatMuse's terms forbid scraping and building databases. NBA.com's robots.txt blocks AI crawlers. Shurzy blocks AI crawlers. Position and shot-zone data come from box scores and play-by-play already stored.
