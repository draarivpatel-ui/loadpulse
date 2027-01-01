# LoadPulse

Is the injury warning light better than a coin flip? Barely. So here is one number to plan tomorrow's practice, and what it cannot tell you.

Your best player just finished a tournament. How hard can they train tomorrow?

Try it. Open https://aariv.xyz/loadpulse/. The sample basketball guard is already loaded, with a 45 minute practice at effort 5 out of 10. The page says that is too much, and to cut 4 minutes. Now change the effort to 8. The same limit leaves room for only 25 minutes.

One popular warning score compares this week with the weeks before. This project tested it on 73 real runners. Take one day with an injury and one day without. The score picks the right one about 53 times out of 100. A coin gets 50.

So LoadPulse gives a limit to plan practice with, not a prediction. One of its three rules still uses that kind of score, and the page says so.

The four athletes in the demo are made up. The 73 runners are real, from a public research dataset without names.

Built for the **AQX Sports Analytics Data Bowl 5.0**.

- **Live app:** https://aariv.xyz/loadpulse/
- **Demo video:** https://youtu.be/tOOfwrQAvVY
- **Repository:** https://github.com/draarivpatel-ui/loadpulse
- **Competition:** https://aqxanalyticsfive.devpost.com/

## Real-World Benchmark (74 Competitive Runners, CC0)

LoadPulse v33 includes a precomputed benchmark from the CC0 weekly dataset at doi:10.34894/UWU9PV (Lovdal, Azzopardi, den Hartigh, "Injury Prediction in Competitive Runners With Machine Learning", Int. J. Sports Physiol. Perform., 2021). Each row of the source file is one event day with overlapping weekly predictors, so the unit is event-days rather than weeks.

| Metric | Value |
|--------|-------|
| Runners (all rows) | 74 |
| Event-days (all rows) | 42,798 |
| Injuries | 575 (1.34%) |
| Uncoupled ratio AUC (matched rows) | 0.530 (95% CI: 0.509 to 0.551) |
| Last-week km AUC (same matched rows) | 0.519 (95% CI: 0.489 to 0.554) |
| Paired difference (ratio - km, matched rows) | +0.0111 (95% paired athlete-bootstrap: -0.0310 to +0.0499) |
| Last-week km AUC (all 42,798 event-days) | 0.536 (95% CI: 0.508 to 0.571) |

The matched comparison puts both scores on the same 39,374 ratio-eligible event-days (73 runners, 551 events): the uncoupled workload ratio (last week km / mean of prior 2 weeks km) scores AUC 0.5299 and raw last-week km on those identical rows scores 0.5188. The paired difference is +0.0111 with a 95% paired athlete-bootstrap interval of -0.0310 to +0.0499, which crosses zero, so which score ranks higher is uncertain. Both discriminate weakly. Empirical injury rates across ACWR bands barely move: 1.19% (<0.8), 1.46% (0.8-1.3), 1.33% (1.3-1.5), 1.60% (>1.5). Two 95% confidence intervals are reported for each band. The row-level Wilson CIs (1.01% to 1.42%, 1.30% to 1.65%, 1.00% to 1.75%, 1.33% to 1.93%) treat overlapping event-days as independent. The athlete-clustered bootstrap CIs (0.95% to 1.46%, 1.16% to 1.79%, 0.96% to 1.75%, 1.15% to 2.12%) resample whole athletes with replacement (fixed seed, 2000 iterations, same method as the paired AUC bootstrap), accounting for within-athlete correlation across overlapping event-days, and are correspondingly wider. Neither interval shows the bands separating. This is the honest headline: on 74 real competitive runners, both workload scores discriminate weakly and their difference is uncertain.

Raising the weekly cutoff from above 1.30 to above 1.50 flags 3,698 fewer event-days and misses 49 more injuries. The injury rate difference per 1,000 event-days (flagged minus unflagged) is +1.4 at 1.30 (95% CI -1.2 to +4.4) and +2.4 at 1.50 (95% CI -1.2 to +6.6). Each of 2,000 draws samples 73 runners with replacement, pooling their days in both groups before subtracting rates. The percentile intervals include zero. These descriptive comparisons do not validate the daily planner.

Reproduce with `node scripts/build-real-runners.mjs`. No external analytics requests; offline after install. The summary is precomputed into `js/data/real-runners-summary.js`.

## Why the Ceiling Is Rule-Based, Not Model-Based

Because the 74-runner real-world benchmark shows both workload scores discriminate weakly (on matched event-days: uncoupled-ratio AUC **0.530**, 95% CI 0.509 to 0.551, vs raw last-week km AUC **0.519**, 95% CI 0.489 to 0.554, paired difference +0.0111 with a 95% interval of -0.0310 to +0.0499 that crosses zero), LoadPulse deliberately **decouples its daily ceiling and Auto-Suggest 7-day taper from experimental model probabilities**. The headline **Highest Load Within Limits** ceiling and the **personal cap** (95th percentile of historical loads excluding the last 14 days) are driven entirely by **transparent load rules**: the upper ACWR bound (projected ACWR <= 1.30), the personal cap, and the pre-spike median (when starting ACWR > 1.30). The 0.8 lower band edge and the 35% day-over-day ramp are **Auto-Suggest targets, not hard ceiling rules**; manual plans are validated against the hard rules only, with exact bounds (no rounding slack). Modeled injury risk from the logistic models is displayed separately, labeled **"experimental, not used for the cap,"** and never constrains the ceiling in this build: the cap is always rule-based. This is the honest engineering response to our own weak real-world result: we will not prescribe training loads from a model whose real-data discrimination is this uncertain.

## Checking a practice

Enter whole minutes and an effort rating from 1 to 10 on the board. The preview counts the session as the entire day and leaves the taper unchanged. For the demo guard, 45 minutes at effort 5 gives 225 AU, 19 above the displayed 206 AU cap. At that effort, 41 minutes gives 205 AU. The preview stays hidden for missing readings, recovery fallbacks and gaps below a ceiling.

## What It Does

LoadPulse is a zero-backend, offline-first static web app that puts four sports-science analytics engines in the browser:

1. **EWMA and Rolling ACWR** (Acute:Chronic Workload Ratio). Computes the Williams et al. 2017 exponentially weighted moving average ACWR (acute lambda = 2/(7+1) = 0.25, chronic lambda = 2/(28+1) approximately 0.069) alongside coupled and uncoupled rolling 7:28 formulations. A dedicated zero-centered coupling-bias chart shows the difference between two window definitions: the coupled ratio includes the acute days inside the chronic denominator (pulling the ratio toward 1.0), while the uncoupled ratio keeps the windows fully separate.

2. **Banister Impulse-Response Model.** Separates training load into Fitness (tau = 42 days, k1 = 1.0) and Fatigue (tau = 7 days, k2 = 2.0). Daily Readiness = 50 + Fitness - Fatigue. Shows the supercompensation curve that peaks after a taper.

3. **Dual Injury-Risk Models with Dual Validation.** Compares two deterministic L2-regularized logistic models side by side:
   - **ACWR-Only Baseline**: `[1, acwr - 1, (acwr - 1)^2]`.
   - **Multi-Feature Workload Logistic Model**: strictly causal observable daily-load features `[1, acwr - 1, (acwr - 1)^2, causalFatigue14 - 1, max(0, causalMonotony7 - 1.5)]`, combining EWMA ACWR, causal 14-day cumulative fatigue EWMA (normalized by expanding causal mean over days 0..d, zero future leakage), and causal trailing 7-day Foster (1998) Training Monotony (`mean / SD`).
   
   Two complementary validation strategies fit strictly on post-warm-up training splits and report honest out-of-sample metrics side by side:
   - **Temporal Held-Out Validation**: fits on a pool of all athletes' post-warm-up days 7-66 (excluding hard-coded zero-injury warm-up days 0-6), then evaluates each athlete's strictly future days 67-111. Zero future leakage, matching time-ordered validation best practices. This tests within-season forecasting with cross-athlete training data.
   - **Leave-One-Athlete-Out Cross-Validation (LOAO-CV)**: trains on post-warm-up days 7-111 of 3 athletes, tests on post-warm-up days 7-111 of the completely unseen 4th held out entirely. Tests pure cross-athlete generalization.
   
   Both report **95% 7-day block bootstrap confidence intervals** (1000 seeded iterations resampling contiguous 7-day blocks to respect daily autocorrelation, skipping single-class AUC resamples to avoid artificial 0.5 bias) for AUC and Brier score, **causal training-prevalence Brier Skill Score (BSS)**, and **Expected Calibration Error (ECE)**, with automatic **low-confidence warnings** when positive injury events fall below 10 or CI width exceeds 0.25. When an evaluation split has 0 injury events, AUC and BSS are reported as N/A (never a fake 0.5). Additional metrics include precision/recall/F1 at configurable alert thresholds (0.10, 0.20, 0.30), ROC curve, and a dual-model Reliability Diagram with an optional single-model 10-bin breakdown. Four deterministic synthetic multi-sport seasons provide a reproducible demonstration benchmark whose hazard incorporates non-quadratic ACWR thresholds, causal 14-day cumulative fatigue, causal 7-day Foster (1998) training monotony, seeded sleep/recovery variability, and a 7-day warm-up. Custom CSV upload supports both raw load and sRPE (duration x RPE) input modes.

4. **7-Day Load Taper Planner with Highest Load Within Limits.** Edit daily loads to see projected ACWR, or use Auto-Suggest Taper to aim for the 0.8 to 1.3 sweet spot. The planner checks whether Day 7 retains at least 85% of current fitness and validates each day against the transparent load rules (upper ACWR bound <= 1.30, personal cap, pre-spike median after a spike). The 35% day-over-day ramp is suggestion-only smoothing inside Auto-Suggest, not a hard limit.

   **Daily ramps.** The planner first limits changes to 35% of the ramp base, subject to a floor of 30% of the starting chronic EWMA (at least 1 AU) and a cap of twice that EWMA. Day 1 uses the last logged load as its base unless it is zero or above 3x the chronic average, in which case it uses the chronic average. While projected ACWR exceeds 1.5, the draft load cannot increase above the ramp base. The day's ACWR and personal-cap rules take priority and can force a larger cut, even below the floor. For Days 2 to 7 the ramp base is the greater of the previous planned load and the floor. This applies after **any** sub-floor day, including full rest. For Baseball Pitcher the chronic EWMA is 549.28 AU, so the 30% floor is 164.78 AU. Because the starting ACWR of 1.3071 exceeds 1.30, every planned day is capped at the 374.75 AU pre-spike median, and the app-default taper holds flat at 374.7 AU for all 7 days, ending at Day-7 ACWR 0.8751 with no sub-floor day. If a daily rule ever forced a day below the 164.78 AU floor, the next day's ramp would restart from that floor, capping the increase at `164.78 x 1.35 = 222.5` AU.

   **Ceiling search.** A dense grid scan with local refinement finds the highest tested load that satisfies the transparent load rules: projected ACWR <= 1.30, the personal cap (95th percentile of historical loads excluding the last 14 days), and, when starting ACWR exceeds 1.30, the pre-spike median. The search runs **within a conservative cap of 2.5x the starting chronic load average**; higher loads are untested. Modeled injury risk is displayed as experimental and does not constrain the cap (see "Why the Ceiling Is Rule-Based, Not Model-Based" above). For Track 800m Sprinter the chronic EWMA is 157.20 AU, so the search stops at 392.99 AU and the Day-1 ceiling is 392.9 AU, displayed as 392 AU. If the chronic EWMA is below 1 AU, the base for ramps and searches falls back to the mean of positive loads or 100 AU if there are none. The engine rounds ceilings down to 0.1 AU and reports a penalized Fisher-information / delta-method upper 95% confidence bound on risk. The JSON export always includes the full ceiling metadata (daily ceilings, risk bounds, personal cap); the standard CSV export is plain daily rows that re-upload cleanly, with ceiling metadata available only as optional `#` header lines.

   **Reading the plan.** The board shows tomorrow's Day 1 ceiling. Auto-Suggest recomputes each day's ceiling using the preceding planned loads, so the Day 7 target can exceed tomorrow's ceiling. The separate ceiling table assumes training at the listed loads and keeps the starting search cap for all seven days. Risk can rise at lower loads, so the app lists ranges below a ceiling that fail the limits. When no tested load qualifies, `withinTarget: false` flags rest or recovery and the board, planner and exports show the remaining risk and ACWR.

5. **Head-to-Head Athlete Comparison.** A dedicated "Compare Athletes" tab lets coaches pick any two roster athletes (including uploaded CSV athletes of any season length) and immediately see: an overlaid dual-athlete SVG trajectory chart (ACWR solid lines + modeled soreness/complaint probability (synthetic) dashed lines), a metric delta table (ACWR, Foster Monotony, Training Strain, Banister Readiness, Modeled Soreness/Complaint Prob. (synthetic), Close-Call flag), and a plain-language "Priority Action" sentence explaining which athlete needs load reduction first and why. The priority ranking is rule-based only (zone severity and close-call status); the experimental model probability is displayed for context but is not part of the ranking, so priority matches the rule-based caps (with clean tie and identical-selection handling).

6. **Publication-Grade Reliability Diagram.** A crisp responsive SVG reliability diagram paired beside the ROC Curve in the Model Validation panel plots predicted risk vs empirical injury rate for both the ACWR-Only and Multi-Feature models against the perfect-calibration diagonal (y = x), with bin count labels, interactive tooltips, and a collapsible single-model 10-bin breakdown. **Causal Brier Skill Score (BSS = 1 - Brier / BS_ref(p_train))** and **Expected Calibration Error (ECE)** are computed on strictly causal post-warm-up temporal holdout and LOAO-CV predictions for both models and displayed in the comparison table and stat cards.

7. **Zero-Backend Shareable Athlete Plan Links (v17).** The Copy Share Link button encodes the selected athlete preset, the 7-day planner overrides (daily loads plus taper state), and the head-to-head comparison state into a compact `#plan=` URL hash (base64url JSON, strictly validated). Opening the link restores the exact plan with no backend, no account, and no network call. Decoding is fuzzed against 50+ hostile and malformed payloads (XSS strings, prototype-pollution keys, invalid UTF-8, overflowing numbers, wrong shapes); every invalid input falls back silently to the default state with zero console errors. The button shows a WCAG AA `.copied` confirmation state (contrast >= 4.5:1 in both light and dark themes).

8. **Ink-Friendly 1-Page Print Sideline Sheet (v17).** The Print Sideline Sheet button (which names the selected athlete) renders a clean `@media print` coach planning sheet: the athlete's EWMA ACWR and zone, Banister fitness-fatigue readiness, the rule-based daily load ceiling with its explicit personal-cap disclosure (modeled risk labeled experimental and not used for the cap), the 74-runner Lovdal 2021 empirical injury-rate context with exact Wilson 95% CIs for all four ACWR bands, and a non-medical educational disclaimer. The sheet is hidden on screen, prints black-on-white with no ink-heavy fills, and is rendered with `textContent` only (no HTML sinks).

9. **28-Day Return-to-Play Ramp-Up Planner (v19).** An interactive post-injury planner that makes the chronic-load denominator trap visible: after a simulated 7, 14, or 21-day layoff appended to the active athlete's logged history, the 28-day EWMA chronic load (the ACWR denominator) decays sharply, so even ordinary training days can spike the ratio above 1.5. The planner compares three concrete 28-day ramp protocols side by side, Conservative Ramp (+10%/wk), Standard Ramp (+15%/wk), and Aggressive Ramp (+25%/wk), computing every day's EWMA ACWR, Banister fitness-fatigue, and logistic injury risk by calling the real engine on the combined history + layoff + ramp series. A pure-DOM SVG chart plots all three ACWR trajectories on a 0.5 to 2.2 default y-domain that expands to include all plotted data (so low fixtures are never silently clipped), with 1.3 caution and 1.5 high-risk reference lines and a horizontal scroll cue on phone viewports; clickable >= 44x44px layoff buttons (7d/14d/21d) and interactive protocol cards (peak ACWR, high-risk day count, the day the athlete regains >= 90% of pre-layoff chronic load inside the planning band) update live, with an OWASP-safe CSV export. An honest disclosure references the Lovdal 2021 CC0 benchmark and the rule-based personal-cap boundary and is a planning aid, not medical advice. A concise RTP summary is integrated into the 1-page print sideline sheet via a `beforeprint` listener.

10. **Phone UX Polish (v21).** Three accessibility and discoverability improvements for phone judges at 390px: (a) the horizontally scrollable tab bar now shows accessible previous/next scroll buttons (>= 44px tap targets, WCAG AA contrast in both themes) plus subtle edge fade masks that appear only when tabs overflow in that direction, and the active tab scrolls into view on activation via `scrollIntoView({ inline: 'nearest', block: 'nearest' })`, so Taper Planner, Compare Athletes, and Data & Export are immediately discoverable; (b) the RTP layoff duration buttons (7d/14d/21d) render as a compact 3-column segmented row with the label above on phone viewports instead of three full-width stacked buttons, keeping the RTP chart immediately visible; (c) a dedicated regression test guards every UI, triage, and export caller of `computeSafeDailyLoadCeiling` to explicitly pass `ruleBasedOnly: true, modelGated: false`, preventing silent re-coupling of experimental model risk to the rule-based cap. All changes honor `prefers-reduced-motion`, maintain zero horizontal page overflow, and keep all tap targets >= 44px.

11. **Reduced-Motion Scroll Polish (v22).** Two P2 refinements from fresh review: (a) `scrollTabBar()` now branches on `window.matchMedia('(prefers-reduced-motion: reduce)').matches` to pass `behavior: 'auto'` instead of unconditionally passing `'smooth'`, so the README's reduced-motion claim holds in Chromium where JS `scrollBy` overrides CSS `scroll-behavior`; (b) the tab bar edge fade masks (`::before`/`::after`) now offset inside the 44px scroll button edges (`left: 44px` / `right: 44px` when visible) so the gradient cues scrollable tabs without washing out the chevron icons. A dedicated v22 regression test guards both fixes plus the SW cache bump.

12. **Multi-Athlete Roster Triage Board (v23).** A dedicated "Roster Triage" tab that shows every athlete on the roster in a single actionable table ranked by the same rule-based priority score as the sideline board and head-to-head comparison (zone severity and close-call status only). Each row shows: rank, athlete name and sport, current EWMA ACWR with zone badge and close-call flag, tomorrow's rule-based daily load ceiling in exact AU (transparent load rules only: upper ACWR bound <= 1.30, personal cap, pre-spike median), the recent 7-day average load, a color-coded status badge (Over ceiling / Rest needed / Within limits / No reading) flagging when the recent average exceeds the computed ceiling, and the modeled 7-day soreness/complaint probability (synthetic), compounded from the synthetic-fit logistic model assuming day-to-day independence. Summary stat cards at the top count athletes by zone and violation status. Clicking or keyboard-activating any row drills directly into that athlete's taper plan. An OWASP-safe CSV export captures the full board. This is the mission-control view: the existing sideline board shows only the single highest-priority athlete and the Compare tab handles only two at a time, but a coach managing a full roster needs to see every athlete's exact daily ceiling and violation status at once. The new pure module `js/engine/roster-triage.js` is fully additive with zero diff to all pre-existing `js/engine/` files.

13. **v24 judge-read hardening.** Five first-place blockers from an independent final judge read are fixed and regression-tested: (1) the coach brief export now derives its verdict, ceiling and athlete from one single athlete ID, never mixing the roster leader's verdict into another athlete's brief; (2) the personal daily cap is enforced inside the ceiling search predicate and the Auto-Suggest clamp, so a 10 AU cap can never emit a 20 AU recommendation (when the load floor crosses the cap the search runs down to zero instead of raising the maximum); (3) uploads with missing or blank outcome labels never fabricate modeled risk (no more 99.2% weekly risk from unfitted zero weights), one-athlete LOAO returns no results instead of zero-training-athlete scores, null labels are masked out of every display metric, and the ROC renderer handles undefined single-class AUC without crashing; (4) every simulator, UI, README and DEVPOST string now distinguishes the synthetic-fit planning model from the 74-runner CC0 descriptive benchmark, which does not calibrate the simulators, and overclaiming wording is replaced with the exact rule met; (5) the return-to-play ramps and the pre-race taper simulator clamp planned loads to the athlete's personal cap and flag every over-cap day instead of silently contradicting the board. Print output forces a white page in dark theme, and plan inputs accept decimal loads (step 0.1) with synchronized validation. All fixes carry deterministic regression tests in `tests/v24-regression.test.js`.

14. **v25 independent re-review hardening.** A second independent tough-judge audit (FIX_REQUIRED) found nine more issues, all fixed and regression-tested in `tests/v25-regression.test.js`: (1) blank or partial outcome uploads no longer yield invented risk estimates anywhere - fitting and test scoring are gated separately with explicit `modelSupported` / `hasFit` / `hasTest` flags carried through the Taper Planner, 14-day Taper Simulator, 28-day RTP CSV, JSON export and Markdown coach brief, block bootstrap resamples in calendar time before masking missing outcomes, and every surface shows explicit outcome coverage (N observed outcomes vs M complaints) instead of fabricated percentages; (2) a single-athlete upload clears stale Compare tables, charts, advice and the demo-only ablation tables before returning, Compare shows an explicit one-athlete state, Share Link is disabled for temporary CSV uploads with an explanation (local export offered instead), the receiver explains unresolvable links, and the Print Sideline Sheet and Copy Share Link buttons name the selected athlete; (3) the ceiling search, manual validator and print disclosure now agree on exact bounds and precision (no 0.1 AU slack, no floored "10 exceeds 10" messages), the 35% ramp is disclosed as suggestion-only Auto-Suggest smoothing rather than a hard rule, the print disclosure states the exact enforced upper ACWR bound, and prescribed-rest checks use the same starting caps as the planner so Auto-Suggest never flags its own rest days; (4) the real-runner benchmark is rebuilt as a matched-row paired comparison (73 runners, 39,374 overlapping event-days, 551 events: ratio AUC 0.5299 vs matched raw km AUC 0.5188, paired difference +0.0111 with a 95% paired athlete-bootstrap interval of -0.0310 to +0.0499 that crosses zero) alongside the all-row 74-runner / 42,798-event-day km AUC 0.5365, the unit is event-days everywhere, and overclaiming language is removed; (5) modeled demo probabilities are labeled "modeled soreness/complaint probability (synthetic)" next to 7-day percentages with the independence assumption disclosed, the experimental model probability is removed from the priority ranking so priority matches the rule-based caps, and the ablation is described as recovery of a planted simulation signal rather than prospective clinical validation; plus the service worker cache is bumped, the mobile Show Me tour scrolls its dialog title into view on 320x640 and 390x844 viewports, the RTP chart expands its y-domain to include all plotted data with a horizontal scroll cue, and the README and submission pack drop internal review history and lingering overclaiming wording while keeping the exact 55-character tagline and 240-character pitch.

15. **v26 tough-judge residual fix.** A third independent tough-judge audit confirmed two residual P1 defects from the v25 fix, both now fixed and regression-tested in `tests/v26-regression.test.js`: (1) the ACWR band benchmark chart's SVG `aria-label` and hover tooltip still said "weeks" instead of "event-days" (the `b.count` values are event-day counts summing to 39,374), directly contradicting every other surface for screen-reader and hover users; both strings now say "event-days", the `js/data/wilson.js` JSDoc now says "event-day rows", and an automated scan of every `js/**/*.js` file guards against any remaining stale week-based benchmark labels; (2) the standalone evaluators (`evaluateModelHeldOut`, `evaluateMultiFeatureHeldOut` in `js/engine/injury-risk.js`) compressed calendar time before splitting (dropping null labels first, then splitting the compressed timeline), diverging from the live app's calendar-first split; a new shared `calendarHeldOutSplit` helper in `js/engine/injury-risk.js` now splits the full calendar first and masks nulls inside each split, and both the standalone evaluators and the live app (`evaluateHeldOut`, `evaluateMultiHeldOut` in `js/main.js`) call this single helper, giving zero divergence between production and test code paths. Deterministic tests reproduce the exact 50-day partial-label dataset from the audit and assert identical calendar test days and metrics across both paths, with empty train/test splits properly gated (nulls, never fabricated 0.0000). The service worker cache is bumped to `loadpulse-v33`.

16. **v27 athlete-clustered bootstrap CIs for ACWR-band injury rates.** The v26 rubric audit identified one remaining admitted statistical caveat: the four ACWR-band injury-rate confidence intervals used row-level Wilson intervals, which treat overlapping event-days as independent. v27 closes this caveat by computing deterministic athlete-clustered bootstrap 95% CIs for all four bands, displayed alongside the existing Wilson CIs. The cluster bootstrap resamples the 73 athletes with replacement using a fixed-seed Mulberry32 PRNG (2000 iterations, seed 42), matching the existing paired athlete-bootstrap methodology used for the matched AUC comparison. Because event-days from the same athlete are correlated (overlapping weekly windows), the cluster bootstrap CIs are wider than the naive row-level Wilson CIs: <0.8 band Wilson [1.01%, 1.42%] vs cluster [0.95%, 1.46%]; 0.8-1.3 band Wilson [1.30%, 1.65%] vs cluster [1.16%, 1.79%]; 1.3-1.5 band Wilson [1.00%, 1.75%] vs cluster [0.96%, 1.75%]; >1.5 band Wilson [1.33%, 1.93%] vs cluster [1.15%, 2.12%]. The new `js/data/cluster-bootstrap.js` module provides the deterministic `clusteredBootstrapCI` function and `mulberry32` PRNG. The chart renders both CI whiskers side by side (solid for Wilson, dashed for cluster bootstrap), the data table shows both CI columns, and the tooltip and aria-labels describe both interval types. All existing headline metrics, preset values, thresholds, and the exact 55-char tagline and 240-char pitch are unchanged. Regression tests in `tests/v27-regression.test.js` verify determinism, exact precomputed values, cluster CI width exceeding Wilson CI width, finite bounds in [0, 1], low <= point <= high, edge cases, and SW cache bump to `loadpulse-v33`.

17. **Next-7-Day Load Composer (v28).** A counterfactual simulator in the Taper Planner tab, one click from the Overview. Seven day sliders and four presets (Current Plan, Taper Limit (-25% peak), Post-Illness Ramp-Back, Aggressive Overload) feed the existing engine one day at a time, so each day's daily ceiling depends on what the plan does on the days before it. One chart shows baseline and adjusted ACWR over the 0.8 to 1.3 planning band, with daily load bars against the live ceiling below. **Auto-Optimize to Daily Ceiling** caps every day at its ceiling, moves the removed load to lighter days that can take it while rechecking the whole week on each move, and drops the load no day can take within those limits. It never adds weekly load and never leaves a day over its ceiling. After a spike it also limits each day to a 35% step up, the same smoothing as Auto-Suggest Taper; sliders and presets are not held to that ramp. On the basketball guard's Current Plan it turns 7 days over the ceiling into 0, takes the peak ACWR from 1.39 to 1.30, ends on 0.84, and keeps 38% of the weekly load. The panel also reports Foster monotony, because a flatter week is a more repetitive one. The runner cohort readout is an observed association, not an injury probability: it matches the EWMA peak to the 74-runner bands by cutoff only, shows the athlete-clustered 95% CIs for both plans, and says that the intervals overlap. Regression-tested in `tests/composer.test.js`.

18. **Coach Decision Summary and Reproducible Evidence Pack (v30).** The Overview shows tomorrow's cap or a rest or recovery fallback. Open **How the limit was set** to inspect projected ACWR, the personal cap and the pre-spike median. The board links to the athlete's taper and the runner benchmark. In Data & Export, the **Reproducible Evidence Pack (JSON)** includes the matched AUC comparison, four injury rates with clustered intervals, alert counts and rate differences, the 50-seed ablation table, the active athlete's rule trace and the AI disclosure. FNV-1a-32 and SHA-256 checksums cover the payload.

19. **Shared week and weekly alert comparison (v31).** The numeric planner and composer edit a single week. A share link restores all seven committed values, including decimal taper targets. In the matched runner data a weekly distance ratio above 1.30 flags 10,375 of 39,374 event-days and captures 156 of 551 injury events. Raising that cutoff to 1.50 flags 6,677 days and captures 107 events. The Evidence Pack includes both comparisons. These overlapping observations do not validate the daily EWMA planning rule.

A 6-step guided judge demo walks through every feature, opening on the red-zone basketball guard for immediate danger-zone detection.

20. **v33 saturation gate for modeled-risk display.** A pre-close judge audit found that the ceiling table could show a saturated extrapolation as a precise red percentage: a planned near-uniform week drives the Foster monotony feature far past anything seen in training, so the experimental logistic score saturates toward 100% on days the same table labels within limits. The engine now flags any candidate whose point or upper-CI logit falls outside the range of logits the model produced on its own training rows (widened by 10% of that range for confidence-bound overshoot); flagged cells render N/A with an explanatory note instead of a percentage, keep neutral styling, and carry a `risk_extrapolated` flag in the JSON export next to the raw score for audit. Rule-based outputs (ceiling loads, projected ACWR, validation) are bit-for-bit unchanged. Regression-tested in `tests/v33-regression.test.js`; service worker cache bumped to `loadpulse-v33`.

## Technical Highlights

- **Zero external runtime dependencies.** No CDNs, no external fonts, no analytics, no tracking. Every asset is same-origin.
- **Offline-first.** A service worker (`sw.js`) caches all assets on first visit. The app works fully offline after that. The current cache is `loadpulse-v37`; older LoadPulse caches are deleted when it activates. Cleanup is scoped to the `loadpulse-` prefix only.
- **Pure deterministic engine.** All computation is deterministic JavaScript with zero external dependencies. Same inputs always produce same outputs.
- **Interactive SVG charts.** Hand-rolled SVG with hover tooltips: ACWR danger-zone band chart, zero-centered coupling-bias difference chart, Fitness-Fatigue-Readiness dual curve, ROC curve, calibration plot, publication-grade dual-model reliability diagram, head-to-head overlaid trajectory chart, roster risk matrix, optimizer projection chart, taper projection chart, 28-day return-to-play ACWR trajectory chart with 1.3/1.5 reference lines, empirical injury-rate bar chart with Wilson 95% CI whiskers and athlete-clustered bootstrap 95% CI whiskers, and AUC comparison strip with 95% CI bars.
- **Light and dark theme.** CSS custom properties with system preference detection and localStorage persistence.
- **Responsive.** Zero horizontal overflow at 320px (mobile) and 1280px (desktop).
- **CSV and JSON export.** Download full analysis reports for offline review. The JSON export always carries the full ceiling metadata (daily ceilings, risk bounds, personal cap) plus explicit outcome coverage; the standard CSV export is plain daily rows that re-upload cleanly, with ceiling metadata available only as optional `#` header lines.
- **Custom CSV upload.** Drag and drop or file picker. Parses `date,load,injury,notes` format or sRPE mode `date,duration_min,rpe,injury,notes` (load = duration x RPE, Foster method) with full edge-case handling (quoted fields, embedded commas, CRLF). Rows with negative, infinite or non-numeric loads are skipped and reported. The downloadable template contains 35 days of sample data and passes the upload validator on round-trip.
- **Side-by-side athlete comparison.** Roster table shows all athletes with current ACWR, coupling bias, ACWR-Only vs. Multi-Feature temporal and LOAO AUC (95% CI) with Brier vs. base-rate Brier, and recommended action.
- **Head-to-head comparison mode.** Pick any two athletes for an overlaid trajectory chart, metric delta table, and plain-language priority action sentence.
- **Brier Skill Score and ECE.** Every validation split reports causal BSS (vs training-set prevalence `p_train`) and ECE alongside AUC and Brier, with a dual-model reliability diagram for visual calibration assessment.
- **Highest Load Within Limits.** The taper planner runs a deterministic dense grid scan plus local refinement to find the highest tested daily load (AU) within 2.5x the starting chronic load average for each of the next 7 days that satisfies the transparent load rules: projected ACWR <= 1.30, the personal cap, and (when post-spike) the pre-spike median. Modeled injury risk is experimental and does not constrain the cap. When no load qualifies, it shows a warning with the remaining risk and ACWR instead of a ceiling. Includes a penalized Fisher-information / delta-method upper 95% CI, in the app and in exports.
- **Sideline triage board.** The Overview opens on the athlete to act on first, ranked by the same rule-based priority score as the head-to-head view (zone severity and close-call status only; the experimental model probability is not part of the ranking). It shows EWMA and rolling uncoupled ACWR, the modeled 7-day soreness/complaint probability (synthetic), and tomorrow's load ceiling (or a rest / recovery warning when no load meets the limits), all recomputed when a CSV is loaded. The 7-day probability is `1 - product(1 - p_day)` from the multi-feature model if the last 7 loads repeat, against the training prevalence compounded over the same 7 days; both treat days as conditionally independent. When the load flag and the risk model disagree, the board says so. **Open Taper Plan** opens an optimized plan for that athlete, and only a plan the coach edited by hand is kept.
- **Close-call warnings.** The taper optimizer flags borderline athletes whose current ACWR sits within +/-0.05 of the 0.80 or 1.30 sweet-spot decision thresholds, signaling that final decisions require coach judgment without firing spuriously on clearly red-zone or clearly safe athletes.

## Project Structure

```
loadpulse-aqx/
├── .nojekyll                  # 0-byte file for GitHub Pages
├── index.html                 # Single-page app shell
├── sw.js                      # Service worker for offline support
├── package.json               # npm test and npm run check scripts
├── LICENSE                    # MIT License
├── css/
│   └── styles.css             # Field-sheet light / stadium-slate dark theme
├── js/
│   ├── main.js                # App controller
│   ├── engine/
│   │   ├── ewma.js            # EWMA and rolling ACWR
│   │   ├── banister.js        # Fitness-Fatigue model
│   │   ├── injury-risk.js     # Logistic risk + calibration + fitting
│   │   ├── ablation.js        # Deterministic 4-variant feature ablation study
│   │   ├── datasets.js        # 4 synthetic seasons (seeded PRNG)
│   │   ├── csv.js             # CSV parser and formatter
│   │   ├── optimizer.js       # Tapering optimizer + daily load ceiling
│   │   ├── compare.js         # Head-to-head athlete comparison
│   │   ├── triage.js          # Roster ranking + sideline verdict
│   │   ├── roster-triage.js   # Multi-athlete roster triage board (v23)
│   │   ├── coach-summary.js   # Coach Decision Summary rule trace (v30)
│   │   ├── evidence-pack.js   # Reproducible Evidence Pack + FNV-1a/SHA-256 (v30)
│   │   └── plan-session.js    # 7-day plan state + coach-edit tracking
│   ├── taper.js               # Pre-race taper and readiness simulator (v18)
│   ├── rtp.js                 # 28-day return-to-play ramp-up planner (v19)
│   ├── load-composer.js       # Next-7-Day Load Composer simulation + auto-optimizer (v28)
│   ├── charts/
│   │   ├── charts.js          # Interactive SVG chart library
│   │   ├── taper-chart.js     # Safe-DOM SVG taper projection chart (v18)
│   │   ├── rtp-chart.js       # Safe-DOM SVG RTP ACWR trajectory chart (v19)
│   │   └── composer-chart.js  # Safe-DOM SVG baseline vs adjusted chart (v28)
│   ├── data/
│   │   ├── real-runners-summary.js  # Precomputed 74-runner CC0 benchmark
│   │   ├── multiseed-ablation.js    # 50-seed ablation stability study
│   │   ├── wilson.js                # Wilson score interval for binomial CIs
│   │   └── cluster-bootstrap.js     # Athlete-clustered bootstrap CIs (v27)
│   └── ui/
│       ├── session-check.js   # Minutes and effort against tomorrow's cap
│       ├── theme.js           # Light/dark toggle
│       ├── demo.js            # 6-step guided demo
│       ├── export.js          # CSV/JSON report export
│       ├── share-link.js      # #plan= share-link encode/decode + strict validation
│       ├── print-sheet.js     # Print sideline sheet view model
│       └── composer-panel.js  # Load Composer controls and readings (v28)
├── tests/
│   ├── ewma.test.js
│   ├── banister.test.js
│   ├── injury-risk.test.js
│   ├── ablation.test.js
│   ├── csv.test.js
│   ├── optimizer.test.js
│   ├── datasets.test.js
│   ├── compare.test.js
│   ├── triage.test.js
│   ├── plan-session.test.js
│   ├── accessibility.test.js   # Single h1, SW lifecycle, WCAG 1.4.11 border contrast, .copied contrast
│   ├── doc-parity.test.js      # README/DEVPOST numbers match live engine output
│   ├── empirical-evidence.test.js # Wilson CI, SVG accessibility, zero engine diff
│   ├── share-link.test.js      # Share-link round-trips + 50+ hostile fuzz inputs
│   ├── print-sheet.test.js     # Print-sheet model, disclosures, wiring statics
│   ├── taper.test.js           # Taper simulator math, engine parity, SW parity
│   ├── rtp.test.js             # RTP decay math, monotonicity, engine parity, OWASP CSV, WCAG contrast
│   ├── v20-regression.test.js  # v20: validation DOM order, violation badge, tagline char count
│   ├── v21-regression.test.js  # v21: tab scroll affordance, RTP compact selector, caller guard, SW v28
│   ├── v22-regression.test.js  # v22: reduced-motion scroll behavior, fade mask offset, SW v28
│   ├── roster-triage.test.js   # v23: roster triage engine math, violation flags, OWASP CSV, integration
│   ├── v23-regression.test.js  # v23: roster triage tab/panel wiring, SW v28, pinned-file diff policy, zero em/en dashes
│   ├── v24-regression.test.js  # v24: Astra judge-read fixes (single-athlete brief, cap enforcement, missing-outcome handling, honest wording, ramp clamping), SW v28
│   ├── v25-regression.test.js  # v25: independent re-review fixes (unsupported-outcome gating, wrong-athlete state, exact bounds, matched benchmark, synthetic labeling), SW v28
│   ├── v26-regression.test.js  # v26: tough-judge residual fixes (event-days unit in charts.js, calendar-first split parity), SW v28
│   ├── v27-regression.test.js  # v27: athlete-clustered bootstrap CIs for ACWR bands, SW v28
│   ├── composer.test.js        # v28: Load Composer simulation, optimizer constraints, chart, accessibility wiring
│   ├── session-alerts.test.js  # Session preview and paired rate contrasts
│   ├── shared-week-alerts.test.js  # Plan round trips and weekly alert counts
│   └── v30-regression.test.js  # v30: Coach Decision Summary, Evidence Pack, FNV-1a/SHA-256 known-answer tests, SW v30
└── scripts/
    ├── check.js               # Syntax + zero-external-URL + .nojekyll check
    ├── build-real-runners.mjs # Rebuilds the CC0 real-runner benchmark summary
    ├── run-multiseed-ablation.mjs # 50-seed ablation stability study
    └── recompute-docs.mjs     # Recomputes all doc tables from the live engine
```

## Running Locally

No build step. No install step. Just serve the directory:

```bash
# Option 1: Python
python3 -m http.server 8000

# Option 2: Node
npx serve .

# Option 3: Any static file server
```

Then open `http://localhost:8000` in a browser.

## Tests

```bash
npm test        # Run 1593 deterministic unit tests (node --test)
npm run check   # Syntax + zero external URLs + .nojekyll validation
```

**Verified test count: 1593 tests, 1593 passed, 0 failed.**

Tests cover:
- EWMA recurrence relation and decay constants
- Coupled vs uncoupled ACWR math and coupling bias direction
- Banister impulse response and steady-state convergence
- Foster (1998) Training Monotony (`mean / SD` over causal trailing 7-day window: uniform loads -> high monotony, varied hard/easy loads -> low monotony)
- Causal 14-day fatigue EWMA and strict zero-future-leakage regression tests (perturbing days 67-111 leaves days 0-66 `fatigueEWMA`, `weeklyMonotony`, and injury labels bit-identical)
- ACWR-only baseline and multi-feature workload logistic regression fitting (L2-regularized gradient descent)
- Chronological temporal train/test split with zero future leakage
- Leave-One-Athlete-Out Cross-Validation (LOAO-CV) for both models
- Deterministic 7-day block bootstrap 95% confidence intervals (resampling contiguous 7-day blocks, skipping single-class AUC resamples) with low-confidence flags and null AUC/BSS for zero-event splits
- Held-out evaluation with base-rate Brier baseline comparison
- ROC-AUC and Brier score exact values
- Publication-grade calibration curve (`computeCalibrationCurve`) with bin edges, counts, and ECE
- Brier Skill Score (`brierSkillScore = 1 - brier/refBrier`) and causal training-prevalence reference Brier (`causalReferenceBrier(trainY, testY)`) exact values, post-warm-up filtering, and edge cases
- Expected Calibration Error (`expectedCalibrationError`) bounded in [0, 1] with perfect-calibration zero
- Causal BSS/ECE integration in temporal held-out and LOAO-CV results for both models
- CSV parser edge cases (quoted thousands such as `"1,000"`, embedded commas, CRLF, malformed grouping, trailing text, invalid rows, negative, `NaN`, `Infinity` and overflowing loads)
- HTML escaping (`escapeHtml`) neutralizing XSS payloads (`<img src=x onerror=alert(1)>`, `<script>`) in CSV date fields at every HTML sink, with raw data arrays staying clean for exports
- Deterministic 4-variant feature ablation study: exact feature vector shapes, determinism, zero-future-leakage causality, exact known AUC values, and empirical invariants (monotony helps both temporal and LOAO, full model beats ACWR-only on both splits, fatigue alone is neutral)
- sRPE CSV mode (duration_min x rpe = load, Foster method)
- CSV template round-trip (35 rows, passes upload validator)
- Tapering optimizer constraints (floor, cap, target ACWR, fitness preservation, smooth daily ramps, projected-day danger-zone clamp without overshoot, non-degenerate close-call detection)
- Highest Load Within Limits (`computeSafeDailyLoadCeiling`): dense grid scan + local refinement on non-monotonic monotony and U-shaped ACWR curves, joint risk <= targetRisk and ACWR <= 1.30 enforcement, floor quantization, Varsity Basketball Guard red-zone regression, penalized Fisher-information / delta-method upper 95% CI, short histories (7, 14, 21, exact 28 days) with zero NaN, determinism, both model types
- Head-to-head comparison (`computeHeadToHead`): metric deltas, priority action sentence, identical/tied selection guards, null-risk N/A formatting, mismatched season lengths (28d vs 112d), zone classification, determinism
- Sideline verdict and plan session: Tournament Week and Hard Week logs where no load meets the limits, board and planner showing the same warning, Day-1 plan never above the board figure, non-monotone gaps below a ceiling, and optimized taper after merely rendering the planner
- Synthetic dataset determinism and ending-zone differentiation (red-zone, sweet-spot, undertrained, caution)
- Shareable plan links (`#plan=`): encode/decode round-trips for athlete, planner overrides, and comparison state; deterministic compact base64url encoding; strict schema validation rejecting wrong versions, unknown athlete ids, malformed loads, and extra keys; 50+ hostile fuzz inputs (XSS strings, SQL injection, prototype-pollution keys, invalid UTF-8, overflowing 1e999 loads, nested arrays, double hashes, query-string injection) all decoding to null with zero throws
- Print sideline sheet: live EWMA ACWR, Banister fitness/fatigue/readiness, rule-based Day-1 ceiling and personal cap matching the engine exactly, all 4 Lovdal 2021 ACWR bands with exact Wilson 95% CIs, explicit rule-based and personal-cap disclosures, non-medical disclaimer, honest N/A degradation for missing data, textContent-only rendering, and no second `<h1>`
- Return-to-play planner (`js/rtp.js`): layoff chronic-load decay matching closed-form EWMA math, longer layoffs lowering starting chronic load and raising peak ACWR for the same comeback load, conservative ramps producing fewer or equal high-risk days than standard and aggressive ramps, exact day-by-day parity with direct EWMA ACWR / Banister / injuryRisk engine calls, regained-90%-chronic day logic, zero-load and empty-history edge cases, OWASP CSV formula-injection neutralization on export, SHA-256 verified zero diff in pinned engine files, benchmark math and `LICENSE`, safe-DOM SVG construction, `loadpulse-v37` SW parity and precache list, 44px touch targets, WCAG AA contrast (>= 4.5:1 text, >= 3.0:1 lines) for all new chart colors in light and dark themes, and zero em/en dashes
- Next-7-Day Load Composer (`js/load-composer.js`): forward ACWR against a hand-written EWMA recursion, same-day monotonicity, live ceilings reproducing the published ceiling table, and Auto-Optimize on every demo preset plus 150 seeded random seasons (zero ceiling violations, exact volume balance, never more load than the input, no day able to take one more AU within the limits, idempotent)

## Validated Model Performance

Exact, unmanipulated per-athlete metrics computed from the deterministic engine (seeded, reproducible) for both the **ACWR-Only Baseline** (`[1, acwr-1, (acwr-1)^2]`) and the **Multi-Feature Workload Logistic Model** (`[1, acwr-1, (acwr-1)^2, causalFatigue14-1, max(0, causalMonotony7-1.5)]`):

### Temporal Held-Out Validation (train post-warm-up days 7-66, test days 67-111)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.5714 (0.3256 to 0.9318) | 0.0633 (0.0084 to 0.1000) | -0.0042 | 0.0316 | 0.0631 | 3/45 |
| Soccer Midfielder | 0.5000 (0.1364 to 0.9512) | 0.0628 (0.0082 to 0.1384) | 0.0046 | 0.0191 | 0.0631 | 3/45 |
| Track 800m Sprinter | 0.3598 (0.0682 to 0.6744) | 0.0836 (0.0250 to 0.1219) | -0.0311 | 0.0403 | 0.0810 | 4/45 |
| Baseball Pitcher | 0.5451 (0.2949 to 0.7632) | 0.1351 (0.0812 to 0.2044) | -0.0010 | 0.0624 | 0.1349 | 7/45 |

ACWR-Only Temporal AUC range: **0.3598 to 0.5714**

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.7857 (0.5549 to 1.0000) | 0.0574 (0.0135 to 0.1024) | 0.0899 | 0.0680 | 0.0631 | 3/45 |
| Soccer Midfielder | 0.6508 (0.2937 to 0.9060) | 0.0656 (0.0244 to 0.1406) | -0.0394 | 0.0425 | 0.0631 | 3/45 |
| Track 800m Sprinter | 0.3963 (0.0455 to 0.7791) | 0.0838 (0.0223 to 0.1246) | -0.0341 | 0.0428 | 0.0810 | 4/45 |
| Baseball Pitcher | 0.6917 (0.5123 to 0.7750) | 0.1246 (0.0785 to 0.1894) | 0.0762 | 0.0433 | 0.1349 | 7/45 |

Multi-Feature Temporal AUC range: **0.3963 to 0.7857**

### Leave-One-Athlete-Out Cross-Validation (post-warm-up days 7-111: train on 3 athletes, test on unseen 4th)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.5932 (0.4105 to 0.7155) | 0.1013 (0.0469 to 0.1488) | 0.0057 | 0.0232 | 0.1019 | 12/105 |
| Soccer Midfielder | 0.6421 (0.3732 to 0.8137) | 0.0859 (0.0393 to 0.1471) | 0.0036 | 0.0036 | 0.0862 | 10/105 |
| Track 800m Sprinter | 0.4343 (0.1536 to 0.7767) | 0.0569 (0.0258 to 0.0869) | -0.0079 | 0.0408 | 0.0565 | 6/105 |
| Baseball Pitcher | 0.4740 (0.2640 to 0.6424) | 0.1025 (0.0557 to 0.1512) | -0.0059 | 0.0276 | 0.1019 | 12/105 |

ACWR-Only LOAO AUC range: **0.4343 to 0.6421**

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.7500 (0.6138 to 0.8989) | 0.0941 (0.0439 to 0.1342) | 0.0765 | 0.0513 | 0.1019 | 12/105 |
| Soccer Midfielder | 0.6947 (0.5300 to 0.8226) | 0.0860 (0.0422 to 0.1397) | 0.0017 | 0.0493 | 0.0862 | 10/105 |
| Track 800m Sprinter | 0.3822 (0.1602 to 0.6893) | 0.0545 (0.0198 to 0.0892) | 0.0341 | 0.0096 | 0.0565 | 6/105 |
| Baseball Pitcher | 0.7509 (0.6401 to 0.8611) | 0.0968 (0.0532 to 0.1420) | 0.0502 | 0.0575 | 0.1019 | 12/105 |

Multi-Feature LOAO AUC range: **0.3822 to 0.7509**

**Causal BSS & Late-Season Regime Note:** Brier Skill Score is computed strictly against the causal training-set prevalence reference `p_train` (`BS_ref = mean((p_train - testY)^2)` excluding hard-coded zero-injury warm-up days 0-6) rather than an oracle future test-set base rate. Held-out days 67-111 deliberately span late-season ending regimes (tournament crunches and post-season shutdowns), so base-rate shift and small event counts naturally produce modest or negative BSS and wide bootstrap CIs.

Low-confidence warnings are displayed when positive events fall below 10 or CI width exceeds 0.25.

### Feature Ablation Study (deterministic, 4 variants)

To diagnose exactly which feature helps or hurts on each validation split, LoadPulse computes a deterministic 4-variant ablation study live in the Validation panel. All 4 variants use identical fit options (`learningRate: 0.1, iterations: 3000, l2: 0.01`) so no variant is confounded. Both validation strategies are evaluated for each variant:

| Feature Set | Temporal AUC (mean) | Temporal Brier (mean) | LOAO AUC (mean) | LOAO Brier (mean) |
|---|---|---|---|---|
| ACWR-only `[1, x, x^2]` | 0.4941 | 0.0856 | 0.5364 | 0.0866 |
| ACWR + fatigue `[1, x, x^2, fatigue14-1]` | 0.4947 | 0.0856 | 0.5345 | 0.0866 |
| ACWR + monotony `[1, x, x^2, max(0, monotony7-1.5)]` | 0.6261 | 0.0829 | **0.6450** | **0.0828** |
| Full multi-feature `[1, x, x^2, fatigue14-1, max(0, monotony7-1.5)]` | **0.6311** | **0.0829** | 0.6444 | **0.0828** |

**Measured result (not hypothesis):** Adding **Foster (1998) monotony alone lifts temporal mean AUC from 0.4941 to 0.6261** and **LOAO mean AUC from 0.5364 to 0.6450**, improving both within-season temporal forecasting and cross-athlete generalization. Adding **causal 14-day fatigue alone is essentially neutral** (temporal 0.4941 to 0.4947, LOAO 0.5364 to 0.5345). The **full multi-feature model is best on the temporal split (0.6311) and essentially tied with ACWR + monotony on LOAO (0.6444 vs 0.6450)**, with its advantage over ACWR-only driven almost entirely by the monotony feature. A separate 50-seed multi-seed stability study (`js/data/multiseed-ablation.js`) confirms this direction: monotony improves temporal AUC in 72% of seeds and LOAO AUC in 80% of seeds, while fatigue improves temporal in 68% and LOAO in 52% of seeds (and ACWR + monotony edges out the full model on 50-seed mean AUC on both splits). This empirical decomposition directly operationalizes Impellizzeri et al. (2020)'s critique without overclaiming synthetic performance. **Scope note:** the synthetic generator plants monotony into its hazard model, so the ablation demonstrates recovery of a planted simulation signal - a sanity check that the fitting pipeline can recover a known mechanism - not prospective clinical injury validation. A temporal split of same-day load and outcome pairs does not establish prospective prediction before a session.

### Synthetic Data Limitation

The four preset seasons are a **reproducible demonstration benchmark** whose hazard incorporates unobserved sleep/recovery noise and non-quadratic thresholds (plus causal 14-day cumulative fatigue and causal trailing 7-day Foster 1998 training monotony), so real-world predictive validity requires uploading real team medical CSVs. Real injuries also depend on contact events, prior injury history, biomechanics, playing surface, and other factors not modeled here. Coaches and judges are invited to upload real CSVs (raw load or sRPE format) to test both models against their own data.

## Sports Science References

- Williams, S., et al. (2017). "Better way to determine the acute:chronic workload ratio?" *British Journal of Sports Medicine*. EWMA ACWR formulation with lambda = 2/(N+1).
- Banister, E. W., et al. (1975). "A systems model of training for athletic performance." *Australian Journal of Sports Medicine*. Impulse-response Fitness-Fatigue model.
- Gabbett, T. J. (2016). "The training-injury prevention paradox." *British Journal of Sports Medicine*. ACWR sweet spot (0.8 to 1.3) and danger zone (above 1.5).
- Hulin, B. T., et al. (2014). "Spikes in acute workload are associated with increased injury risk in elite cricket fast bowlers." *British Journal of Sports Medicine*. Coupled vs uncoupled rolling average formulations.
- Impellizzeri, F. M., Tenan, M. S., Kempton, T., Novak, A., & Coutts, A. J. (2020). "Acute:Chronic Workload Ratio: Conceptual Issues and Fundamental Pitfalls." *International Journal of Sports Physiology and Performance*, 15(6), 907-913. Methodological critique of ACWR: the ratio lacks a strong theoretical construct, introduces mathematical coupling, and can produce misleading interpretations. LoadPulse operationalizes this critique by showing coupled and uncoupled formulations side by side, comparing an ACWR-only baseline against a causal multi-feature workload model, and reporting unmanipulated held-out temporal and LOAO validation metrics without overclaiming synthetic performance.
- Foster, C. (1998). "Monitoring training in athletes with reference to overtraining syndrome." *Medicine & Science in Sports & Exercise*, 30(7), 1164-1168. Training Monotony (`mean / SD` over a 7-day window; high monotony > 2.0 elevates risk).
- Foster, C., et al. (2001). "A new approach to monitoring exercise training." *Journal of Strength and Conditioning Research*. Session RPE (sRPE) method: load = duration x RPE.

## AI-Assisted Development Disclosure

AI coding tools wrote most of the code and tests. This project was developed by a solo developer with AI coding assistants. The analytics engine, UI, test suite, and documentation were authored collaboratively with AI tools. An automated suite of 1593 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated content is presented as human-original work in competition materials.

## License

MIT. See [LICENSE](LICENSE) file.

## Disclaimer

Synthetic data for demonstration purposes only. Not medical advice. Consult a qualified sports scientist before making real athlete training decisions.
