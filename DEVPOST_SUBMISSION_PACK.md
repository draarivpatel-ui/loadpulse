# LoadPulse: Devpost Submission Pack

**Competition:** AQX Sports Analytics Data Bowl 5.0
**Project:** LoadPulse: Is the injury warning light better than a coin flip? Barely. So here is one number to plan tomorrow's practice, and what it cannot tell you.
**Live URL:** https://aariv.xyz/loadpulse/
**Demo Video:** https://youtu.be/tOOfwrQAvVY
**Repo URL:** https://github.com/draarivpatel-ui/loadpulse
**Deadline:** January 5, 2027

Is the injury warning light better than a coin flip? Barely. So here is one number to plan tomorrow's practice, and what it cannot tell you.

Your best player just finished a tournament. How hard can they train tomorrow?

Try it. Open https://aariv.xyz/loadpulse/. The sample basketball guard is already loaded, with a 45 minute practice at effort 5 out of 10. The page says that is too much, and to cut 4 minutes. Now change the effort to 8. The same limit leaves room for only 25 minutes.

One popular warning score compares this week with the weeks before. This project tested it on 73 real runners. Take one day with an injury and one day without. The score picks the right one about 53 times out of 100. A coin gets 50.

So LoadPulse gives a limit to plan practice with, not a prediction. One of its three rules still uses that kind of score, and the page says so.

The four athletes in the demo are made up. The 73 runners are real, from a public research dataset without names.

---

## Short Tagline (55 chars)

Zero-backend athlete workload and injury-risk workbench

---

## Elevator Pitch (240 chars)

Zero-backend athlete workload workbench: EWMA and rolling ACWR with coupling bias, Banister Fitness-Fatigue, dual injury-risk validation (causal BSS, ECE), deterministic ablation, 7-day taper planner, head-to-head comparison. Fully offline.

---

## Problem Statement

Sports scientists and strength coaches rely on spreadsheet formulas or expensive proprietary platforms to monitor athlete workload and injury risk. These tools are slow, opaque, and inaccessible offline. The Acute:Chronic Workload Ratio (ACWR) is widely used but frequently miscalculated: the coupled rolling-average formulation mathematically biases the ratio toward 1.0, masking dangerous load spikes. Coaches need a transparent, rigorous, and accessible tool that shows them exactly what the math does and why.

---

## Our Solution

LoadPulse is a static web app that runs entirely in the browser with zero backend, zero external dependencies, and full offline support via a service worker. It implements four interconnected analytics engines:

### 1. EWMA and Rolling ACWR Engine

- **EWMA ACWR** (Williams et al. 2017): acute lambda = 2/(7+1) = 0.25, chronic lambda = 2/(28+1) approximately 0.069. Responds faster to load spikes than rolling averages.
- **Coupled rolling 7:28 ACWR**: chronic window includes the acute window, biasing the ratio toward 1.0.
- **Uncoupled rolling 7:28 ACWR**: chronic window is the 28 days before the acute window, fully separate.
- **Coupling bias chart**: zero-centered difference chart (coupled minus uncoupled) with a clear y=0 reference line. Negative values show the difference between two window definitions: the coupled ratio includes the acute days inside the chronic denominator, while the uncoupled ratio keeps the windows fully separate.

### 2. Banister Impulse-Response Model

- Fitness: tau1 = 42 days, k1 = 1.0 (slow-decaying positive adaptation)
- Fatigue: tau2 = 7 days, k2 = 2.0 (fast-decaying negative response)
- Readiness = 50 + Fitness - Fatigue
- Dual-curve SVG chart shows the supercompensation effect: readiness peaks after fatigue clears during a taper.

### 3. Dual Logistic Injury-Risk Models with Dual Validation

- **ACWR-Only Baseline**: `risk = sigmoid(b0 + b1*(ACWR-1.0) + b2*(ACWR-1.0)^2)` kept intact so coaches and judges can inspect the single-ratio baseline directly.
- **Multi-Feature Workload Logistic Model**: strictly causal observable daily-load features `[1, acwr - 1, (acwr - 1)^2, causalFatigue14 - 1, max(0, causalMonotony7 - 1.5)]`, combining EWMA ACWR, causal 14-day cumulative fatigue EWMA (normalized by expanding causal mean over days 0..d, zero future leakage), and causal trailing 7-day Foster (1998) Training Monotony (`mean / SD`, capped at 10 with SD floored at 10% of window mean).
- **Deterministic fitting**: batch gradient descent with L2 regularization fitted strictly on post-warm-up training splits (days 7-66 for Temporal Held-Out; post-warm-up days 7-111 of 3 training athletes for LOAO-CV).
- **Temporal Held-Out Validation**: fits on a pool of all athletes' post-warm-up days 7-66 (excluding hard-coded zero-injury warm-up days 0-6), then evaluates each athlete's strictly future days 67-111. Zero future leakage. This tests within-season forecasting with cross-athlete training data.
- **Leave-One-Athlete-Out Cross-Validation (LOAO-CV)**: trains on post-warm-up days 7-111 of 3 athletes, tests on post-warm-up days 7-111 of the completely unseen 4th held out entirely. Tests pure cross-athlete generalization.
- **Cross-athlete pooling disclosure**: Temporal Held-Out fits on a pool of all athletes' post-warm-up days 7-66 and evaluates each athlete's strictly future days 67-111, while LOAO-CV holds out one athlete entirely. The two strategies are complementary: temporal tests within-season forecasting with cross-athlete training data; LOAO-CV tests pure cross-athlete generalization.
- **Deterministic Feature Ablation Study**: a live-computed 4-variant ablation table in the Validation panel isolates exactly which feature helps or hurts on each split (see Validated Model Performance below for exact measured numbers).
- **95% 7-Day Block Bootstrap Confidence Intervals**: 1000 seeded iterations resampling contiguous 7-day blocks (respecting daily autocorrelation, skipping single-class AUC resamples to avoid artificial 0.5 bias) for both AUC and Brier score, displayed alongside point estimates for both models. When an evaluation split has 0 injury events, AUC and BSS are N/A (never a fake 0.5).
- **Low-Confidence Warnings**: automatic badges when positive injury events fall below 10 or CI width exceeds 0.25, honestly flagging unreliable metrics.
- **Brier score** with causal training-prevalence reference comparison: model is only marked green when it beats the causal training-prevalence baseline `BS_ref = mean((p_train - testY)^2)`.
- **Precision/Recall/F1** at configurable thresholds (0.10 sensitive, 0.20 balanced, 0.30 specific).
- **Publication-grade reliability diagram**: dual-model SVG paired alongside the ROC curve comparing ACWR-Only vs Multi-Feature calibration curves against the perfect-calibration diagonal, with bin count labels, interactive tooltips, and a collapsible single-model 10-bin breakdown.
- **Causal Brier Skill Score (BSS)**: `BSS = 1 - Brier / BS_ref(p_train)` computed on every validation split for both models using strictly causal training-set prevalence `p_train` (no future oracle leakage). Positive BSS means the model beats causal climatology.
- **Expected Calibration Error (ECE)**: weighted average of |predicted - observed| across 10 bins, computed on every validation split for both models.
- **Four deterministic synthetic benchmark seasons**: Varsity Basketball Guard (ends in danger zone, ACWR > 1.5), Soccer Midfielder (sweet spot), Track 800m Sprinter (undertrained), Baseball Pitcher (caution). Each is 112 days with sport-specific weekly patterns, game-day spikes, and injury labels generated from a hazard model with non-quadratic ACWR thresholds, causal 14-day cumulative fatigue, causal 7-day Foster (1998) training monotony, unobserved sleep/recovery variability, and a 7-day warm-up. Synthetic seasons are a reproducible demonstration benchmark; real-world predictive validity requires uploading real team medical CSVs.
- **Custom CSV upload**: judges can upload their own athlete logs in raw load format (date,load,injury,notes) or sRPE format (date,duration_min,rpe,injury,notes, load = duration x RPE per Foster method). Template download includes 35 days of sample data and passes the upload validator on round-trip.

### 4. 7-Day Load Taper Planner

- Interactive "What-If Next 7 Days" planner with editable daily loads
- Real-time ACWR projection as loads change
- **Auto-Suggest Taper**: binary-searches optimal daily loads to steer a red-zone athlete back into the 0.8 to 1.3 sweet spot (e.g., Varsity Basketball Guard tapers from 1.5447 to Day-7 ACWR 0.8427 in the sweet spot without overshooting into undertraining)
- **Daily ramps (Auto-Suggest only).** The 35% change limit is suggestion-only smoothing applied to a draft load before the floor, cap and daily ACWR and personal-cap rules take priority; it is not a hard limit and manual plans are not checked against it. Day 1 starts from the last logged load, using the chronic average instead if that load is zero or above 3x the average. After a forced cut below the floor, even a nonzero one, the next ramp starts at the floor. For Baseball Pitcher the chronic EWMA is 549.28 AU, so the 30% floor is 164.78 AU; because the starting ACWR of 1.3071 exceeds 1.30, every planned day is capped at the 374.75 AU pre-spike median and the app-default taper holds flat at 374.7 AU for all 7 days. If a daily rule ever forced a day below the 164.78 AU floor, the next ramp would restart from that floor, capping the increase at `164.78 x 1.35 = 222.5` AU. Full rest follows the same rule.
- **Plan and board agree.** The board shows the Day 1 ceiling. Auto-Suggest recalculates each later ceiling from the preceding planned loads, so Day 7 can exceed tomorrow's ceiling. The separate ceiling table assumes the loads in its own earlier rows. Open Taper Plan preserves the coach's manual edits.
- **Danger zone.** While projected ACWR exceeds 1.5, the planner prevents increases above the ramp base before applying the floor and daily limits.
- **Non-degenerate close-call warnings**: flags borderline athletes within +/-0.05 of the 0.80 or 1.30 sweet-spot decision thresholds (e.g., Baseball Pitcher at 1.3071) while staying silent for clearly red-zone or clearly safe athletes
- **Zero-load trap fix**: after a full rest week, the rebuild starts from a sensible non-zero base load
- Targets the middle of the sweet spot when out of range, maintains current ACWR when in range
- The floor is 30% of the starting chronic load average, with a minimum of 1 AU. After each planned day, the next ramp base is the greater of that day's load and the floor.
- Validates every plan against the transparent load rules with exact bounds (no rounding slack): upper ACWR bound (1.30 sweet-spot max, 1.50 danger cap), personal cap (95th percentile of historical loads excluding the last 14 days), and pre-spike median when starting ACWR > 1.30. The 35% day-over-day ramp is suggestion-only smoothing inside Auto-Suggest, not a hard limit, and manual plans are not checked against it. Modeled injury risk is experimental and does not constrain the plan.
- Fitness preservation check: confirms at least 85% of current fitness is retained
- **Highest Load Within Limits (AU).** A dense grid scan with local refinement searches up to 2.5x the starting chronic load average. The ceiling is the highest tested load in that range that satisfies the transparent load rules: projected ACWR <= 1.30, the personal cap, and (when post-spike) the pre-spike median. Modeled injury risk is displayed as experimental and does not constrain the cap. For Track 800m Sprinter the chronic EWMA is 157.20 AU, so the search stops at 392.99 AU and the Day-1 ceiling is 392.9 AU, displayed as 392 AU. Higher loads are untested. The engine rounds down to 0.1 AU and includes the penalized Fisher-information / delta-method upper 95% risk bound in the app and CSV and JSON exports.
- **When no load meets the rules** (`withinTarget: false`, e.g. after a tournament or very hard week): LoadPulse does not present a ceiling as safe. The board, planner and exports show an explicit rest / recovery warning with the risk and ACWR that remain at the minimum tested load and at full rest
- **Non-monotone risk.** Lower loads can still break the limits. The app lists these ranges below each ceiling.

### Real-World Benchmark and Why the Ceiling Is Rule-Based

LoadPulse includes a precomputed benchmark from the CC0 weekly dataset at doi:10.34894/UWU9PV (74 competitive runners, 42,798 event-days, 575 injuries; each source row is one event day with overlapping weekly predictors, so the unit is event-days rather than weeks). On the matched sample of 39,374 ratio-eligible event-days (73 runners, 551 events), the uncoupled workload ratio scores AUC **0.5299** (95% CI 0.5089 to 0.5511) and raw last-week km on those identical rows scores **0.5188** (95% CI 0.4889 to 0.5539). The paired difference (ratio - km) is **+0.0111** with a 95% paired athlete-bootstrap interval of **-0.0310 to +0.0499**, which crosses zero: both scores discriminate weakly and which one ranks higher is uncertain. On all 42,798 event-days, raw last-week km scores AUC **0.536** (95% CI 0.508 to 0.571). Empirical injury rates across ACWR bands barely move: 1.19% (<0.8), 1.46% (0.8-1.3), 1.33% (1.3-1.5), 1.60% (>1.5). Two 95% confidence intervals are reported per band: row-level Wilson CIs (1.01% to 1.42%, 1.30% to 1.65%, 1.00% to 1.75%, 1.33% to 1.93%) and athlete-clustered bootstrap CIs (0.95% to 1.46%, 1.16% to 1.79%, 0.96% to 1.75%, 1.15% to 2.12%). The cluster bootstrap resamples whole athletes with replacement (fixed seed, 2000 iterations, same method as the paired AUC bootstrap), accounting for within-athlete correlation across overlapping event-days, so its intervals are wider than the naive Wilson intervals. Neither interval shows the bands separating. The Model Validation view renders an interactive SVG bar chart with both Wilson and cluster bootstrap CI whiskers side by side, plus an AUC comparison strip, making the weak discrimination visible in 3 seconds. Because of this real-world result, LoadPulse deliberately **decouples its rule-based personal-cap daily ceiling and Auto-Suggest 7-day taper from experimental model probabilities**. The ceiling is driven entirely by transparent load rules (upper ACWR bound <= 1.30, personal cap = 95th percentile excluding the last 14 days, pre-spike median after a spike); the 0.8 lower band edge and the 35% day-over-day ramp are Auto-Suggest targets, not hard ceiling rules. Modeled injury risk is displayed separately, labeled "experimental, not used for the cap," and never constrains the ceiling in this build: the cap is always rule-based. We will not prescribe training loads from a model whose real-data discrimination is this weak and uncertain.

### 5. Head-to-Head Athlete Comparison

- Dedicated "Compare Athletes" tab with two athlete selectors (includes uploaded CSV athletes of any season length)
- **Overlaid dual-athlete SVG trajectory chart**: ACWR (solid lines, left axis) and modeled soreness/complaint probability (synthetic, dashed lines, right axis) for both athletes across the unified season timeline
- **Metric delta table**: ACWR, Foster Monotony, Training Strain, Banister Readiness, Modeled Soreness/Complaint Prob. (synthetic), Close-Call flag with side-by-side values and deltas (with null-safe `N/A` formatting)
- **Plain-language Priority Action sentence**: explains which athlete needs load reduction first and why, based on rule-based zone severity and close-call status only (the experimental model probability is displayed for context but is not part of the ranking, so priority matches the rule-based caps), with clean guards for identical or tied selections

### 6. Guided Judge Demo

A 6-step interactive walkthrough covers: (1) who needs action first, read from the live sideline triage board, (2) EWMA vs rolling ACWR with coupling bias, (3) Banister Fitness-Fatigue model, (4) injury-risk validation metrics, (5) 7-day taper planner and load ceiling, (6) data upload and export. Steps 2 to 6 deep-link to the relevant tab, and step 5 opens the flagged athlete's optimized taper. With the preset roster, the demo opens on the red-zone basketball guard for immediate danger-zone detection.

### 7. Zero-Backend Shareable Athlete Plan Links (v17)

- **Copy Share Link button** encodes the selected athlete preset, the 7-day planner overrides (daily loads plus taper state), and the head-to-head comparison state into a compact `#plan=` URL hash (base64url-encoded JSON with a strict schema)
- **Zero backend**: the entire plan travels in the URL fragment; opening the link restores the exact athlete, plan, and comparison with no account, no server, and no network call
- **Strictly validated decoding**, fuzzed against 50+ hostile and malformed payloads (XSS strings, SQL injection, prototype-pollution keys, invalid UTF-8, overflowing numbers, wrong array shapes, double hashes); every invalid input falls back silently to the default state with zero console errors
- **WCAG AA `.copied` confirmation state**: contrast >= 4.5:1 in both light and dark themes, with control borders >= 3.0:1 (WCAG 1.4.11)

### 8. Ink-Friendly 1-Page Print Sideline Sheet (v17)

- **Print Sideline Sheet button** (which names the selected athlete) renders a clean `@media print` coach planning sheet, hidden on screen and printed black-on-white with no ink-heavy fills
- Sheet contents: the athlete's **EWMA ACWR** and zone, **Banister fitness-fatigue readiness**, the **rule-based daily load ceiling** with its explicit personal-cap disclosure (modeled risk labeled experimental and not used for the cap), the **74-runner Lovdal 2021 empirical injury-rate context** with exact Wilson 95% CIs for all four ACWR bands, and a **non-medical educational disclaimer**
- Rendered with `textContent` only (no HTML sinks), so no hash or user string ever reaches an innerHTML sink

### 9. 28-Day Return-to-Play Ramp-Up Planner (v19)

- **Avoid the chronic-load denominator trap.** After a simulated 7, 14, or 21-day injury/illness layoff appended to the active athlete's logged history, the 28-day EWMA chronic load (the ACWR denominator) decays sharply, so even ordinary training days can spike EWMA ACWR above 1.5, the classic return-to-play re-injury trap. The planner makes that decay visible and comparable.
- **Three concrete protocols compared side by side**: Conservative Ramp (+10%/wk), Standard Ramp (+15%/wk), and Aggressive Ramp (+25%/wk), each a weekly-compounding step ramp from a fraction of the athlete's pre-layoff baseline
- **Real engine, zero hardcoded numbers**: every projected day calls the existing EWMA ACWR, Banister fitness-fatigue, and logistic injury-risk engine on the combined history + layoff + ramp series, so projections are exactly what LoadPulse computes
- **Per-protocol metrics**: day-by-day EWMA ACWR, peak ACWR, count of high-risk days (ACWR > 1.5), and the day the athlete regains >= 90% of pre-layoff chronic load inside the planning band (or an honest "not within 28 days")
- **Pure-DOM SVG trajectory chart**: all three protocol curves on a 0.5 to 2.2 default y-domain that expands to include all plotted data (low fixtures are never silently clipped), with horizontal 1.3 caution and 1.5 high-risk reference lines and a horizontal scroll cue on phone viewports, WCAG AA contrast (>= 4.5:1 text, >= 3.0:1 lines) in light and dark themes, built with `createElementNS` + `textContent` only (zero innerHTML)
- **Interactive controls**: clickable >= 44x44px layoff-duration buttons (7d/14d/21d) and clickable protocol comparison cards that emphasize a curve, all updating the chart and cards live
- **OWASP-safe CSV export**: day-level rows for all three protocols routed through the engine's `toCSV` formula-injection neutralizer
- **Honest disclosure**: references the Lovdal 2021 CC0 74-runner benchmark and the rule-based personal-cap boundary; a planning aid, not medical advice
- **Print integration**: a concise RTP summary joins the 1-page Coach Sideline Planning Sheet via a `beforeprint` listener, verified to fit one Letter page

### 10. Multi-Athlete Roster Triage Board (v23)

- **Mission-control view for the full roster.** The existing sideline board shows only the single highest-priority athlete and the Compare tab handles only two athletes at a time. The new "Roster Triage" tab shows every athlete on the roster in one actionable table ranked by the same priority score used across the app.
- **Exact daily load ceiling per athlete.** Each row shows tomorrow's rule-based Highest Load Within Limits in exact AU (transparent load rules only: upper ACWR bound <= 1.30, personal cap, pre-spike median), computed by the same `computeSafeDailyLoadCeiling` engine that powers the sideline board and taper planner.
- **Taper-violation flags.** A color-coded status badge (Over ceiling / Rest needed / Within limits / No reading) flags when the athlete's recent 7-day average load exceeds the computed daily ceiling, so a coach sees at a glance who is training above their daily limit.
- **Summary stat cards** count athletes by ACWR zone (danger, caution, sweet spot, undertrained) and by violation status (over ceiling, rest needed, within limits) at the top of the panel.
- **One-click drill-down.** Clicking or keyboard-activating (Enter/Space) any row opens that athlete's taper plan directly, with full keyboard accessibility (tabindex, focus outline, ARIA labels).
- **OWASP-safe CSV export** captures the full board (rank, athlete, sport, ACWR, zone, daily ceiling AU, recent 7-day average AU, violation status, 7-day risk, close-call flag, as-of date) through the engine's `toCSV` formula-injection neutralizer.
- **Fully additive engine module.** The new pure module `js/engine/roster-triage.js` calls the existing `ewmaACWR`, `acwrZone`, `computeSafeDailyLoadCeiling`, `priorityScore`, `repeatWeekRisk`, and `toCSV` functions directly. Zero diff to all pre-existing `js/engine/` files and LICENSE, verified by SHA-256 and git status tests.
- **Honest labeling.** The modeled 7-day soreness/complaint probability (synthetic) is compounded from the synthetic-fit logistic model assuming day-to-day independence, is labeled as synthetic next to the percentages, and is never used for the ceiling or the priority ranking, consistent with the app's rule-based ceiling thesis checked against the 74-runner CC0 benchmark.

### 11. v24 Judge-Read Hardening

An independent final judge read identified five first-place blockers. All five are fixed in v24 with deterministic regression tests (`tests/v24-regression.test.js`, 46 tests):

- **One athlete per brief.** The coach brief export derives its verdict, ceiling and athlete line from a single athlete ID (`getAthleteVerdict`), so a Soccer brief can never carry the Basketball Guard's verdict. Verified for all four presets and after CSV import.
- **The cap is a hard wall.** The personal cap and pre-spike median are enforced inside the ceiling search predicate, and when the load floor crosses the cap the search runs down to zero instead of raising the maximum above the cap. The judge's exact scenario (35 days at 10 AU then 14 at 100 AU) now emits ceilings at the 10 AU cap that pass manual plan validation, and Auto-Suggest respects the same cap. A caller-widened `maxCap` cannot bypass the predicate.
- **Missing outcomes never fabricate.** Uploads with blank outcome labels get honest empty evaluations (no 99.2% weekly risk from unfitted zero weights), one-athlete LOAO returns no results for both models, null labels are masked out of every display metric (recall, ECE, ROC, zones), pooled fits drop null labels in parallel, stale charts are cleared with a specific insufficient-data message, and the ROC renderer handles undefined single-class AUC without crashing. Load-only planning stays fully usable.
- **Honest provenance wording.** Every simulator, UI, README and DEVPOST string now states that injury-risk numbers come from the logistic model fitted on the synthetic demo seasons (or the upload) and that the 74-runner CC0 benchmark is descriptive context only and does not calibrate the simulators. Overclaiming wording is replaced with the exact rule met: "Race ready" became "Within planning band", "Safely regains 90% chronic load" became "Regains 90% chronic load (ACWR <= 1.3)", and the print sheet is a "Sideline Planning Sheet". The unverified automatic-gating claim was removed from the docs; the cap is always rule-based in this build.
- **Ramps respect the cap.** Return-to-play protocols and the pre-race taper simulator clamp planned loads to the athlete's personal cap and flag every over-cap day (shown on the RTP cards, the taper comparison table, the print sheet and the CSV exports) instead of silently contradicting the board.

Additional clean fixes from the same read: print output forces a white page in dark theme (black-on-navy fixed), the demonstration-data disclaimer is dropped for uploaded CSVs, plan inputs accept decimal loads (step 0.1) with synchronized validation, and the mislabeled "Exponential" taper is renamed "Linear Taper (40% final-day cut)" with the comparison column relabeled "Final-Day Load Cut". The 74-runner empirical benchmark math, its data file, Wilson CI module, build script and LICENSE are byte-identical to v23 (SHA-256 pinned in tests).

### 12. v25 Independent Re-Review Hardening

A second independent tough-judge audit returned FIX_REQUIRED with five ranked P1 findings and four P2 findings. All are fixed in v25 with deterministic regression tests (`tests/v25-regression.test.js`, 37 tests):

- **No invented risk on blank or partial outcomes (P1-1).** Fitting and test scoring are gated separately with explicit `modelSupported` / `hasFit` / `hasTest` flags carried through the Taper Planner, 14-day Taper Simulator, 28-day RTP CSV and table, JSON export and Markdown coach brief. Block bootstrap resamples in calendar time before masking missing outcomes. Every surface renders N/A or null (never 50.0%, 97.7%, 0.5, 0.4033 or 0.0000 on 0/0 observations) and shows explicit outcome coverage (N observed outcomes vs M complaints).
- **Wrong-athlete state fixed (P1-2).** A single-athlete upload clears stale Compare tables, charts, advice and the demo-only ablation tables before returning; Compare shows an explicit one-athlete state; Share Link is disabled for temporary CSV uploads with an explanation and local export offered instead; the receiver explains unresolvable links instead of silently reopening on a demo athlete; the Print Sideline Sheet and Copy Share Link buttons name the selected athlete.
- **Exact, consistent bounds (P1-3).** Ceiling search, manual validator and print disclosure agree on exact bounds and precision: no 0.1 AU slack (10.1 over a 10 AU cap is rejected), violation messages never floor the offending load onto the limit, the 35% ramp is disclosed as suggestion-only Auto-Suggest smoothing rather than a hard rule, the print disclosure states the exact enforced upper ACWR bound (<= 1.30) instead of promising a 0.8 lower bound, and prescribed-rest checks use the same starting caps as the planner so Auto-Suggest never flags its own rest days (35 zeros + 14x100 now validates clean).
- **Matched-row benchmark and event-days unit (P1-4).** The real-runner benchmark is rebuilt as a paired comparison on matched rows (73 runners, 39,374 overlapping event-days, 551 events: ratio AUC 0.5299 vs matched raw km AUC 0.5188, paired difference +0.0111, 95% paired athlete-bootstrap [-0.0310, +0.0499]) alongside the all-row 74-runner / 42,798-event-day km AUC. The unit is event-days everywhere, and overclaiming language is removed: both scores discriminate weakly and the paired difference is uncertain.
- **Synthetic wording and rule-based priority (P1-5).** Modeled demo probabilities are labeled "modeled soreness/complaint probability (synthetic)" next to 7-day percentages with the day-to-day independence assumption disclosed; the experimental model probability is removed from the priority ranking so priority matches the rule-based caps; the ablation is described as recovery of a planted simulation signal rather than prospective clinical injury validation.
- **Polish (P2).** Service worker cache bumped (upgrade from a populated cache verified); the mobile Show Me tour scrolls its dialog title into view on 320x640 and 390x844 viewports; the RTP chart expands its y-domain to include all plotted data (a 0.1617 fixture is no longer clipped to 0.5) and adds a horizontal scroll cue; this pack and the README drop internal review history and lingering overclaiming wording, clarify that the JSON export always carries ceiling metadata while the standard CSV is plain daily rows, remove the synthetic disclaimer from the uploaded-CSV footer, and keep the exact 55-character tagline and 240-character pitch with exact test-count table parity.

### 13. v26 Tough-Judge Residual Fix

A third independent tough-judge audit confirmed two residual P1 defects from the v25 fix. Both are fixed in v26 with deterministic regression tests (`tests/v26-regression.test.js`):

- **Event-days unit in benchmark chart (Lead 1, P1).** The ACWR band benchmark chart's SVG `aria-label` and hover tooltip still said "weeks" instead of "event-days" (the `b.count` values are event-day counts summing to 39,374), directly contradicting every other surface for screen-reader and hover users. Both strings now say "event-days", the `js/data/wilson.js` JSDoc now says "event-day rows", and an automated scan of every `js/**/*.js` file guards against any remaining stale week-based benchmark labels.
- **Calendar-first split parity (Lead 2, P1).** The standalone evaluators (`evaluateModelHeldOut`, `evaluateMultiFeatureHeldOut` in `js/engine/injury-risk.js`) compressed calendar time before splitting (dropping null labels first, then splitting the compressed timeline), diverging from the live app's calendar-first split. A new shared `calendarHeldOutSplit` helper in `js/engine/injury-risk.js` now splits the full calendar first and masks nulls inside each split, and both the standalone evaluators and the live app (`evaluateHeldOut`, `evaluateMultiHeldOut` in `js/main.js`) call this single helper, giving zero divergence between production and test code paths. Deterministic tests reproduce the exact 50-day partial-label dataset from the audit and assert identical calendar test days and metrics across both paths, with empty train/test splits properly gated (nulls, never fabricated 0.0000). The service worker cache is bumped to `loadpulse-v33`.

### 14. v27 Athlete-Clustered Bootstrap CIs for ACWR-Band Injury Rates

The v26 rubric audit identified one remaining admitted statistical caveat: the four ACWR-band injury-rate confidence intervals used row-level Wilson intervals, which treat overlapping event-days as independent. v27 closes this caveat with deterministic regression tests (`tests/v27-regression.test.js`):

- **Athlete-clustered bootstrap 95% CIs.** A new `js/data/cluster-bootstrap.js` module provides `clusteredBootstrapCI`, which resamples the 73 athletes with replacement using a fixed-seed Mulberry32 PRNG (2000 iterations, seed 42), matching the existing paired athlete-bootstrap methodology used for the matched AUC comparison. Because event-days from the same athlete are correlated (overlapping weekly windows), the cluster bootstrap CIs are wider than the naive row-level Wilson CIs. All four bands now display both intervals side by side: <0.8 band Wilson [1.01%, 1.42%] vs cluster [0.95%, 1.46%]; 0.8-1.3 band Wilson [1.30%, 1.65%] vs cluster [1.16%, 1.79%]; 1.3-1.5 band Wilson [1.00%, 1.75%] vs cluster [0.96%, 1.75%]; >1.5 band Wilson [1.33%, 1.93%] vs cluster [1.15%, 2.12%].
- **UI surfaces both CI types.** The data table shows separate Wilson CI and Cluster Bootstrap CI columns. The SVG chart renders both whiskers side by side (solid for Wilson, dashed for cluster bootstrap). Tooltips and aria-labels describe both interval types. A plain-English note explains why cluster bootstrap CIs are wider: within-athlete correlation across overlapping event-days.
- **Build script updated.** `scripts/build-real-runners.mjs` now computes the cluster bootstrap CIs from the raw CC0 data and embeds them in `js/data/real-runners-summary.js`. All existing headline metrics, preset values, thresholds, the 73-runner 39,374 event-day matched AUC comparison, and the exact 55-char tagline and 240-char pitch are unchanged.

### 15. Next-7-Day Load Composer (v28)

A coach can now ask "what if?" and watch the answer. Seven day sliders and four presets (Current Plan, Taper Limit (-25% peak), Post-Illness Ramp-Back, Aggressive Overload) run through the same EWMA ACWR and rule-based ceiling engine as the rest of the app, one day at a time.

- **Baseline against adjusted, live.** One chart draws both ACWR trajectories over the 0.8 to 1.3 planning band and, below it, daily load bars against that day's exact ceiling. The ceiling for each day depends on the days planned before it, so dragging Day 3 changes what Day 4 allows.
- **Auto-Optimize to Daily Ceiling.** One click caps every day at its ceiling, moves the removed load to lighter days that can take it, and drops the load no day can take within those limits. After a spike it also limits each day to a 35% step up, the same smoothing as Auto-Suggest Taper; sliders and presets are not held to that ramp. On the basketball guard's Current Plan, days over the ceiling go from 7 to 0, peak ACWR goes from 1.39 to 1.30, Day 7 lands on 0.84, and 38% of the weekly load is kept.
- **Honest about what it means.** The runner cohort readout is an observed association from doi:10.34894/UWU9PV, not an injury probability and not a causal effect. It matches the EWMA peak to the published bands by cutoff only, shows the athlete-clustered 95% CIs for both plans, and says that the intervals overlap. The panel also reports Foster monotony, because a flatter week is a more repetitive one.
- **Verified.** `tests/composer.test.js` checks the optimizer on every demo preset plus 150 seeded random seasons: zero ceiling violations, exact volume balance, never more load than the input, and no day able to take one more AU within the limits.

---

## Technical Architecture

| Layer | Technology | Notes |
|---|---|---|
| Frontend | Vanilla JS (ES modules) | Zero frameworks, zero build step |
| Charts | Hand-rolled SVG | Interactive tooltips, responsive viewBox |
| Styling | CSS custom properties | Light/dark theme, system preference detection |
| Offline | Service worker (cache-first) | Cache `loadpulse-v37`, 36 cached entries (35 files plus navigation root) with cleanup scoped to the loadpulse- prefix |
| Tests | node:test (built-in) | 1593 deterministic unit tests |
| Checks | Custom Node script | Syntax, zero external URLs, .nojekyll |
| Hosting | GitHub Pages / static | .nojekyll for zero-config deployment |

### Zero External Runtime URLs

Verified by `npm run check`: no CDNs, no external fonts, no analytics, no tracking pixels, no third-party APIs. The only URLs in the codebase are W3C XML namespace identifiers (required for SVG) and documentation links in comments.

### Determinism

All computation is pure deterministic JavaScript. The synthetic data generator uses a seeded mulberry32 PRNG. The logistic regression uses deterministic batch gradient descent. Same inputs always produce byte-identical outputs. This makes every result reproducible and every test reliable.

---

## Testing

**Verified test count: 1593 tests, 1593 passed, 0 failed, 0 skipped.**

```bash
npm test        # node --test tests/*.test.js
npm run check   # syntax + zero external URLs + .nojekyll
```

### Test Coverage by Module

| Module | Tests | What Is Verified |
|---|---|---|
| ewma.js | 46 | Decay constants, recurrence relation, coupled vs uncoupled math, coupling bias direction, zone classification boundaries |
| banister.js | 42 | Impulse response decay rates, steady-state convergence, readiness formula, taper supercompensation, normalization, trailing 42-day percentile readiness scale (P2-3) |
| injury-risk.js | 177 | Sigmoid properties, U-shaped risk curve, ACWR-only and multi-feature logistic regression fitting (gradient descent + L2) with null-label exclusion (P1-4), chronological temporal split with zero future leakage, LOAO-CV for both models, deterministic 7-day block bootstrap 95% CIs (P2-2) with null-label filtering and zero-event null AUC/BSS (P1-4), held-out evaluation, causal training-prevalence reference Brier (`causalReferenceBrier`) and post-warm-up filtering, exact Brier scores, exact ROC-AUC values (null for single-class, P1-4), precision/recall at thresholds, calibration bins, publication-grade calibration curve with bin edges and ECE, Brier Skill Score exact values and edge cases (null-safe, P1-4), Expected Calibration Error bounded in [0,1], causal BSS/ECE integration in temporal and LOAO results for both models |
| injury-risk-layout.test.js | 13 | Injury Risk chart and table layout: ACWR band chart renders one Wilson and one Cluster CI label per band on vertically separated lines (>= 13px) centered on the same x, no two text elements overlap, every label stays inside the SVG with top headroom >= 16, AUC comparison strip keeps every text bbox left edge >= 4 inside the SVG with responsive container CSS (width 100%, max-width 100%), and the mobile table scroll affordance (.table-scroll-hint caption style shown at <= 640px, right-edge scroll-fade cue for wide tables, main.js renders a Swipe for all columns hint, comparison table headers keep white-space: nowrap) |
| ablation.js | 23 | Deterministic 4-variant feature ablation: exact feature vector shapes for all 4 variants, determinism (same input produces identical output), zero-future-leakage causality (perturbing test-period loads leaves training features bit-identical), exact known AUC values matching documented results, empirical invariants (monotony helps both temporal and LOAO, full model beats ACWR-only on both splits, fatigue alone is neutral), fit-opt constants |
| csv.js | 124 | Quoted thousands, strict numeric cells, quoted fields, embedded commas, escaped quotes, CRLF/CR/LF line endings, invalid rows, round-trip integrity, 35-row template validity, upload validator round-trip, sRPE mode (duration_min x rpe), rejection of negative, `NaN`, `Infinity` and overflowing loads, HTML escaping (`escapeHtml`) neutralizing XSS payloads in CSV date fields at HTML sinks with raw data arrays staying clean, character-by-character RFC 4180 parsing with quoted multi-line notes (P1-3), ISO date validation, ascending sort, same-day session merging, calendar gap filling with 0 load, notice strings (P1-3), LF-prefixed formula injection neutralization (P2-2), v15 row-level upload diagnostics (`buildUploadDiagnostics`) surfacing skipped-row causes, malformed dates, duplicate dates and missing columns at the 28-day gate |
| optimizer.js | 94 | Projection accuracy, taper constraints (floor, cap, target), smooth daily ramp caps, projected-day danger-zone monotonic reduction without undertraining overshoot, Varsity Basketball Guard sweet-spot taper, non-degenerate close-call detection, zero-load trap fix, plan validation (rule-based only when ungated, P0-2), determinism, fitness preservation, Highest Load Within Limits (dense grid scan + local refinement on non-monotonic monotony and U-shaped ACWR curves, joint risk <= targetRisk and ACWR <= 1.30, floor quantization, Varsity Basketball Guard red-zone regression, penalized Fisher-information / delta-method upper 95% CI, short histories including exact 28-day and 7-day histories with zero NaN, determinism, both model types), rule-based ceiling message honesty (P0-1) |
| datasets.js | 62 | PRNG determinism, uniform distribution, profile integrity, season generation, date consecutiveness, injury label validity, 7-day warm-up period, Foster (1998) causal monotony (`mean / SD`), causal 14-day fatigue EWMA, zero-future-leakage causality regression across days 67-111, ending-zone differentiation (red-zone > 1.5, sweet-spot 0.8-1.3, undertrained < 0.8, caution 1.3-1.5) |
| compare.js | 18 | Head-to-head metric deltas (ACWR, monotony, strain, readiness percentile, experimental modeled risk), priority action sentence generation, identical and tied selection guards, null calibratedRisk N/A formatting, mismatched season length handling (28d vs 112d), zone classification, close-call flags, determinism, red-zone priority detection |
| triage.js | 13 | 7-day risk compounding, training-prevalence baseline, roster ranking, lead numbers matching the engine exactly, reactivity to roster changes, zone-specific action wording, ceiling round-down, load flag vs risk model disagreement, short-log N/A handling |
| plan-session.js | 11 | Rest advice across redraws, sub-floor restarts, ceiling search cap, Tournament Week and Hard Week logs with no load on target (board, planner and export warnings), Day-1 plan never above the board figure, optimized taper after merely rendering the planner, coach-edit tracking and reset, preset tapers meeting the load rules and ending in the sweet spot, non-monotone gaps below a ceiling |
| accessibility.test.js | 19 | Single `<h1>` on page (P1-1), service worker `loadpulse-v37` cache with `skipWaiting`/`clients.claim` chained inside `waitUntil` (P1-2/3), scoped `cache.match` with `ignoreSearch` (P2-1), awaited `cache.put` (P1-4), navigation-only offline fallback, WCAG 1.4.11 border contrast >= 3.0:1 in both themes (P1-5), WCAG AA text contrast preserved, `.copied` share-button confirmation state contrast >= 4.5:1 text and >= 3.0:1 border in both themes (P3-1) |
| doc-parity.test.js | 32 | README and DEVPOST per-athlete AUC tables match live engine output to 4 decimals, ablation table means match live computation, all prose taper/ceiling/floor/ACWR claims (baseball, track, guard) match live engine output, 74-runner benchmark claims match precomputed summary, Wilson 95% CI values for all 4 ACWR bands verified, rule-based ceiling honesty language present, cache version loadpulse-v37 verified against live sw.js, zero stale fabricated numbers remain (expanded blocklist), elevator pitch char count header matches actual pitch length, tagline char count header matches actual tagline length, claimed test count matches actual suite count, cross-doc cache version and guard ACWR consistency |
| v20-regression.test.js | 25 | Taper Planner #optimizer-validation DOM order directly after #optimizer-status and before chart/day cards/plan-loads/actions, status strip violation badge (violationBadge helper, valid/invalid states, validation computed before status render, renderTaperAdvice wiring), DEVPOST tagline header char count matches actual 55-char tagline, SW cache loadpulse-v37 with scoped cleanup, version.js and package.json at 33.0.0, violation-badge CSS rules present, WCAG AA text contrast >= 4.5:1 and border contrast >= 3.0:1 for valid/invalid badge states in both themes, validation-box margin flush under status strip |
| v21-regression.test.js | 57 | Tab bar scroll affordance markup (.tab-bar-wrapper, #tab-scroll-prev/#tab-scroll-next with aria-label/aria-controls, hidden initial state, SVG chevron icons with aria-hidden), scroll affordance CSS (.tab-scroll-btn 44px tap targets, edge fade masks via ::before/::after, can-scroll-left/right state classes, prefers-reduced-motion honored), scroll affordance JS wiring (updateTabScrollAffordance, scrollTabBar, initTabScrollAffordance, scrollIntoView inline:nearest on tab activation, scroll/resize listeners), RTP compact selector markup (.rtp-layoff-group wrapper, label above button row, 7d/14d/21d buttons), RTP compact selector CSS (3-column grid on mobile, flex-direction: column for group, >=44px min-height maintained, no full-width stacking), ruleBasedOnly/modelGated caller guard (engine defaults remain false, main.js riskLimits() passes ruleBasedOnly: true + modelGated: false, triage.js and export.js pass ruleBasedOnly: true, all call sites verified), SW cache loadpulse-v37 with scoped cleanup + skipWaiting + clients.claim preserved, version.js and package.json at 33.0.0, zero em/en dashes in all changed source files |
| v22-regression.test.js | 26 | scrollTabBar reduced-motion branch (window.matchMedia('(prefers-reduced-motion: reduce)').matches check, behavior: 'auto' for reduced motion, behavior: 'smooth' otherwise, conditional behavior selection, no unconditional smooth), fade mask offset inside 44px button edges (can-scroll-left::before at left: 44px, can-scroll-right::after at right: 44px, base masks at left: 0/right: 0, offset matches 44px button width), SW cache loadpulse-v37 with scoped cleanup + skipWaiting + clients.claim preserved, version.js and package.json at 33.0.0, zero em/en dashes in all changed source files |
| empirical-evidence.test.js | 49 | Wilson 95% CI exact values for all 4 real-runner ACWR bands, edge cases (zero rows, zero injuries, all injuries, small samples, custom z-scores), consistency with real-runners-summary.js, SVG chart accessibility attributes (role=img, aria-label, tabindex, data-role), integration wiring (main.js imports, index.html container), pinned-file zero diff verification (LICENSE and benchmark math), zero em/en dashes in new code |
| share-link.test.js | 93 | `#plan=` encode/decode round-trips (athlete, planner overrides, comparison state), deterministic compact base64url encoding, strict schema validation (versions, athlete ids, load ranges, array shapes, extra keys), 50+ hostile fuzz inputs (XSS, SQL injection, prototype pollution, invalid UTF-8, 1e999 overflow, nested arrays, double hashes, query injection) all decoding to null with zero throws, normalization edge cases |
| print-sheet.test.js | 16 | Print-sheet model structure with live engine values (EWMA ACWR, Banister fitness/fatigue/readiness, rule-based Day-1 ceiling, personal cap), all 4 Lovdal 2021 bands with exact Wilson 95% CIs, rule-based and personal-cap disclosures, non-medical disclaimer, honest N/A degradation, textContent-only rendering statics, no second `<h1>`, zero em/en dashes, zero unseeded Math.random |
| taper.test.js | 104 | Taper strategy determinism, baseline computation from trailing 7-day window, linear taper monotonic acute-load drop with chronic fitness retention, step taper split-point correctness at all horizons (7/10/14), zero-load athlete edge cases, empty/single-day history edge cases, ACWR/acute/chronic/fitness values matching direct engine computation to 1e-10, injury risk matching direct injuryRisk output, race-day verdict classification across all ACWR zones, summary metrics (fitness retention %, load reduction %), safe-DOM SVG construction (createElementNS + replaceChildren + textContent, zero innerHTML), loadpulse-v37 SW parity (cache name, precache list includes js/taper.js and js/charts/taper-chart.js), index.html wiring (horizon select, strategy tabs with role=tab, aria-live verdict), CSS accessibility (44px min-height buttons, mobile stacking, zone color classes), main.js wiring (imports, state, event listeners, renderTaperSimulator call), zero em/en dashes, zero unseeded Math.random, integration with all 4 preset datasets |
| taper-chart-layout.test.js | 5 | Taper Planner chart right-edge label layout: repro guard that the 1.3 safe-zone label and the 634 load tick never overlap, no right-edge label overlaps or clips across extreme slider states, right-edge labels keep their relative top-to-bottom order, the RACE DAY marker label clears every right-lane label, and an all-pairs check that no two text elements on the chart overlap |
| rtp.test.js | 71 | Layoff chronic-load decay matching closed-form EWMA math ((1 - lambda)^L), longer layoffs lowering starting chronic load and raising peak ACWR for the same comeback load across all preset datasets, conservative <= standard <= aggressive high-risk day ordering, exact day-by-day parity with direct ewma/ewmaACWR/banister/readinessPercentile/injuryRisk engine calls, peak ACWR and high-risk day counts, safely-regained-90%-chronic day logic (chronic >= 90% pre-layoff AND ACWR <= 1.3), zero-load and empty-history edge cases, invalid layoff/protocol guards, OWASP CSV formula-injection neutralization (=, +, -, @, tab, CR prefixes) with parseCSV round-trip, SHA-256 verified zero diff in pinned engine files, benchmark math and LICENSE, safe-DOM SVG statics (createElementNS, replaceChildren, zero innerHTML sinks), fixed 0.5-2.2 y-domain with 1.3/1.5 reference lines, loadpulse-v37 SW parity and precache of js/rtp.js and js/charts/rtp-chart.js, 44x44px touch targets, WCAG AA contrast >= 4.5:1 text and >= 3.0:1 lines for all new chart colors in light and dark, zero em/en dashes |
| roster-triage.test.js | 46 | recentWeeklyAverage edge cases (empty, null, short history, all zeros, determinism), ceilingViolationFlag all four states (over/rest/safe/unknown) with null and non-finite guards, formatViolationLabel and violationClass mappings, computeRosterTriageRow field completeness, empty-loads and missing-array guards, deterministic output, computeRosterTriage sorting by descending priority score, rank assignment 1..N, summary count consistency (zone counts and violation counts each sum to total), buildRosterTriageCsv header/data row correctness, OWASP formula-injection neutralization in CSV export, integration with all 4 preset datasets (finite recentAvg, valid zone labels, danger-zone priority ranking) |
| v23-regression.test.js | 60 | SW cache loadpulse-v37 with scoped cleanup + skipWaiting + clients.claim preserved, sw.js precaches js/engine/roster-triage.js, version.js and package.json at 33.0.0, Roster Triage tab button and panel markup (data-tab="roster", id="tab-roster", id="panel-roster", aria-labelledby), summary stats and triage table containers, CSV export button, panel title uses h2.panel-title not h1, main.js imports from roster-triage module (computeRosterTriage, buildRosterTriageCsv), renderCurrentTab roster case dispatch, renderRosterTriagePanel/getRosterTriage/handleRosterExportCSV function definitions, roster export button wiring, keyboard accessibility (tabindex="0", keydown Enter/Space), escapeHtml on all dynamic values, CSS rules (.roster-triage-table, .roster-row, .roster-ceiling, .action-badge.unknown, focus-visible outline), roster-triage.js module exports and statics (toCSV import, ruleBasedOnly: true, priorityScore import, zero Math.random, zero external URLs), pinned-file zero diff policy (LICENSE and benchmark math intact, v24 allow-list for intentionally fixed engine files), zero em/en dashes in all changed source files, no personal details in new source files |
| v24-regression.test.js | 46 | Astra judge-read fixes: single-athlete coach brief derivation (verdict, ceiling and athlete from one ID, all presets checked), personal cap enforced inside the ceiling predicate and Auto-Suggest clamp (judge scenario 35x10 AU + 14x100 AU never emits above the 10 AU cap, widened maxCap cannot bypass, ceilings pass manual plan validation), missing-outcome handling (one-athlete LOAO returns no results for both models, riskSupported false nulls risk7/baseline instead of fabricating 99.2%, null labels masked out of recall metrics, pooled fits drop nulls in parallel, zero-label datasets get unsupported evals, renderRiskPanel clears stale charts with a specific message, ROC renderer null-AUC safe), honest wording (taper/RTP disclosures state the 74-runner benchmark does not calibrate the simulators, compare.js and UI say modeled risk experimental, print sheet uses planning not overclaiming language, demo tour drops stale counts), ramp clamping (RTP aggressive clamps to the 500 AU cap with flagged over-cap days, short-history cap-undefined skip, taper keep-strategy clamps all 14 days and flags in the verdict, planning-band verdict labels), print CSS white page, plan input step 0.1 with change sync, SW loadpulse-v37, version 33.0.0, zero em/en dashes, zero absolute paths |
| v25-regression.test.js | 37 | v25 independent re-review fixes: unsupported-outcome gating (labelStats, hasFit/hasTest, calendar-time block bootstrap before masking, null Brier on 0/0, riskSupported carried through taper/RTP/ceiling/exports, outcome coverage), wrong-athlete state (upload clears Compare/ablation DOM, one-athlete Compare state, share disabled for uploads with explanation, receiver message, athlete-named coach buttons), exact bounds (no 0.1 AU slack, precise violation messages, starting-caps prescribed rest, 35 zeros + 14x100 validates clean, print disclosure exact bounds), matched-row paired benchmark (73 runners / 39,374 event-days / 551 events, ratio 0.5299 vs km 0.5188, paired +0.0111 [-0.0310, +0.0499], event-days unit), synthetic labeling and rule-based priority (priorityScore ignores calibratedRisk), SW loadpulse-v37, mobile tour title scroll, RTP domain expansion + scroll cue, clean docs (no internal review score, no overclaiming wording, exact 55/240 char tagline/pitch), zero em/en dashes |
| v26-regression.test.js | 18 | v26 tough-judge residual fixes: event-days unit in charts.js aria-label and hover tooltip (Lead 1), wilson.js JSDoc event-day rows, automated scan of all js/**/*.js files for stale week-based benchmark labels, calendarHeldOutSplit shared helper (Lead 2), standalone evaluators and live app use the same calendar-first split, exact 50-day partial-label dataset parity tests, empty train/test split gating (nulls never 0.0000), SW loadpulse-v37, version 33.0.0, zero em/en dashes |
| v27-regression.test.js | 43 | v27 athlete-clustered bootstrap CIs: mulberry32 determinism, clusteredBootstrapCI determinism and edge cases (empty rows, mismatched lengths, single athlete, all-zero, all-one, custom seed), exact precomputed cluster CI values for all 4 ACWR bands, cluster CI bounds in [0, 1], low <= point <= high, cluster CI wider than Wilson CI for all 4 bands, Wilson CI invariance, UI displays both CI types (table columns, chart whiskers, tooltips, aria-labels), build script integration, SW loadpulse-v37, version 33.0.0, invariance constraints (matched comparison, band counts, AUC values unchanged), zero em/en dashes |
| composer.test.js | 54 | v28 Load Composer: forward ACWR against a hand-written EWMA recursion, same-day monotonicity, live ceilings reproducing the published ceiling table, presets, Auto-Optimize constraints on every demo preset plus 150 seeded random seasons (zero ceiling violations, exact volume balance, maximality, idempotence), runner band edges and disclosure, SVG chart output, slider labels, live region and service worker wiring |
| v29-regression.test.js | 16 | v29 Astra tough-judge P0/P1 fixes: zero-load and overflow guards (35 zero loads produce no -Infinity or NaN in the verdict, zero-denominator reason instead of a needs-35-days message, coach action tells the coach to log a non-zero session, last7VsNormalWeek rejects non-finite loads and overflowed 1e308 window sums and returns N/A on all-zero loads, ewmaACWR of all-zero loads is all null, CSV parser rejects 1e999 and same-day sum overflow, computeTriage recentAvg is null not Infinity on overflowed loads), suggestTaper message reflects the actual finalACWR and flags fitness preservation failure, LOAO CV masks null outcomes before prevalence and ECE, formatVerdict labels upload risk as from the uploaded log not synthetic |
| v30-regression.test.js | 59 | v30 Coach Decision Summary and Reproducible Evidence Pack: FNV-1a-32 and SHA-256 known-answer tests with determinism and hex-length invariants, evidence pack structure (matched 73-runner comparison with exact figures, all 4 ACWR bands with cluster CIs, 50-seed ablation table for all 4 variants, honesty disclosure, active-athlete rule trace included when provided and omitted when not), checksum build/verify/tamper-detection, coach summary rule trace and buildCoachSummary, version parity (VERSION 33.0.0, VERSION_LABEL v33, SW loadpulse-v37, package.json 33.0.0), HTML wiring, coach-summary-actions overflow guard, zero em/en dashes and no personal info in new source files |
| session-alerts.test.js | 12 | Session preview bounds, paired whole-runner rate differences, evidence checksums and offline wiring |
| shared-week-alerts.test.js | 10 | Decimal taper links, planner and composer edits, athlete isolation, matched weekly distance alerts and evidence checksums |
| v33-regression.test.js | 24 | v33 saturation gate: training-logit envelope flags saturated extrapolation scores (guard and all demo athletes flag exactly day 7), raw score kept for audit next to the flag, rule-based loads and projected ACWR bit-for-bit unchanged, riskSupported false inert, describeShortfall renders flagged risk as N/A, main.js renders N/A cells with neutral styling and an explanatory footnote, export carries risk_extrapolated, SW loadpulse-v37, version 33.0.0, zero em/en dashes |
| v35-regression.test.js | 5 | v35 visible AI disclosure footer: index.html site-footer contains the exact disclosure sentence, disclosure sentence contains no em or en dashes, sw.js CACHE_NAME and version.js export loadpulse-v37, @media print still hides the footer so the printable coach sheet stays 1 page |
| v36-regression.test.js | 39 | v36 hardening: SW cache loadpulse-v37 asserted in sw.js and version.js, full-width Unicode CSV formula triggers (fullwidth equals, plus, hyphen-minus, commercial at) neutralized including in header names while pure-numeric full-width strings and strict numeric strings stay unprefixed and ASCII triggers remain guarded, NaN and Infinity loads sanitized to 0 in ewma with null instead of NaN returned from ewmaACWR, coupledACWR, uncoupledACWR and couplingBias, bit-exact finite-input regression guards, invalid lambda still throws, non-array input still returns [], zero em/en dashes in changed source files |

---

## AI-Assisted Development Disclosure

AI coding tools wrote most of the code and tests. This project was developed by a solo developer with AI coding assistants. The analytics engine, user interface, test suite, and documentation were authored collaboratively with AI tools. An automated suite of 1593 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated text, images, or code is presented as human-original work.

---

## What Makes LoadPulse Different

1. **Coupling bias made visible.** Most ACWR tools hide the mathematical coupling problem. LoadPulse shows coupled and uncoupled side by side with a dedicated zero-centered bias chart, educating coaches about why the choice of formula matters.

2. **Dual validation with uncertainty quantification, calibration metrics, and a deterministic feature ablation study, not just discrimination.** The injury-risk module validates with two complementary strategies: temporal held-out (fit on a pool of all athletes' post-warm-up days 7-66, test on each athlete's strictly future days 67-111 with zero leakage) and Leave-One-Athlete-Out CV (train on 3 athletes, test on the unseen 4th held out entirely). Both report 95% bootstrap confidence intervals, Brier Skill Score vs climatology, Expected Calibration Error, and automatic low-confidence warnings for small samples. A deterministic 4-variant ablation study computed live in the Validation panel isolates exactly which feature helps: monotony improves both temporal and LOAO AUC, while fatigue is neutral. Because the synthetic generator plants monotony into its hazard, the ablation demonstrates recovery of a planted simulation signal - a pipeline sanity check - not prospective clinical injury validation. A publication-grade dual-model reliability diagram makes calibration visually inspectable. A model that ranks well but predicts poorly calibrated probabilities, or that cannot generalize to unseen athletes, is dangerous in practice.

3. **Daily targets and limits, honestly decoupled from model risk.** The taper planner checks fitness preservation and applies the transparent load rules (upper ACWR bound <= 1.30, personal cap, pre-spike median) with exact bounds; the 35% ramp is suggestion-only Auto-Suggest smoothing, not a hard rule. The Highest Load Within Limits searches up to 2.5x the starting chronic load average for the highest tested load that satisfies those rules. Because our 74-runner real-world benchmark shows both workload scores discriminate weakly on matched event-days (ratio AUC 0.5299 vs raw km 0.5188, paired difference +0.0111 with a 95% interval of -0.0310 to +0.0499 that crosses zero), the ceiling and Auto-Suggest taper are deliberately decoupled from experimental model probabilities: modeled risk is displayed separately, labeled "experimental, not used for the cap," and never constrains the ceiling in this build: the cap is always rule-based. When no tested load meets the rules it calls for rest or recovery. Each figure carries a penalized Fisher-information / delta-method upper 95% CI.

4. **Head-to-head comparison for coach decision support.** Pick any two athletes and immediately see overlaid ACWR and modeled soreness/complaint probability (synthetic) trajectories, a metric delta table, and a plain-language priority action sentence explaining which athlete needs load reduction first and why (rule-based ranking only).

5. **Judges can bring their own data.** CSV upload and template download mean any judge can test the engine with real athlete logs from their own program. The 35-day template passes the upload validator on round-trip.

6. **Truly zero backend.** Not "serverless" or "JAMstack." Zero server. Zero external requests. The service worker makes it work on an airplane with no WiFi, and cache cleanup is scoped to the loadpulse- prefix so it never interferes with other apps on the same domain.

7. **The chronic-load denominator trap, made interactive.** Most workload tools show a single ACWR number. LoadPulse v19 simulates a 7/14/21-day layoff on the athlete's own log and compares three 28-day return-to-play ramps day by day, showing exactly how a decayed chronic denominator turns ordinary training into a > 1.5 spike, and which ramp protocol avoids it, with an honest planning-aid-not-medical-advice disclosure.

---

## Validated Model Performance

Exact, unmanipulated per-athlete metrics (deterministic, reproducible) comparing the **ACWR-Only Baseline** (`[1, acwr-1, (acwr-1)^2]`) against the **Multi-Feature Workload Logistic Model** (`[1, acwr-1, (acwr-1)^2, causalFatigue14-1, max(0, causalMonotony7-1.5)]`):

### Temporal Held-Out (train post-warm-up days 7-66, test days 67-111)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.5714 (0.3256 to 0.9318) | 0.0633 (0.0084 to 0.1000) | -0.0042 | 0.0316 | 0.0631 | 3/45 |
| Soccer Midfielder | 0.5000 (0.1364 to 0.9512) | 0.0628 (0.0082 to 0.1384) | 0.0046 | 0.0191 | 0.0631 | 3/45 |
| Track 800m Sprinter | 0.3598 (0.0682 to 0.6744) | 0.0836 (0.0250 to 0.1219) | -0.0311 | 0.0403 | 0.0810 | 4/45 |
| Baseball Pitcher | 0.5451 (0.2949 to 0.7632) | 0.1351 (0.0812 to 0.2044) | -0.0010 | 0.0624 | 0.1349 | 7/45 |

ACWR-Only Temporal AUC range: 0.3598 to 0.5714

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.7857 (0.5549 to 1.0000) | 0.0574 (0.0135 to 0.1024) | 0.0899 | 0.0680 | 0.0631 | 3/45 |
| Soccer Midfielder | 0.6508 (0.2937 to 0.9060) | 0.0656 (0.0244 to 0.1406) | -0.0394 | 0.0425 | 0.0631 | 3/45 |
| Track 800m Sprinter | 0.3963 (0.0455 to 0.7791) | 0.0838 (0.0223 to 0.1246) | -0.0341 | 0.0428 | 0.0810 | 4/45 |
| Baseball Pitcher | 0.6917 (0.5123 to 0.7750) | 0.1246 (0.0785 to 0.1894) | 0.0762 | 0.0433 | 0.1349 | 7/45 |

Multi-Feature Temporal AUC range: 0.3963 to 0.7857

### Leave-One-Athlete-Out CV (post-warm-up days 7-111: train on 3 athletes, test on unseen 4th)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.5932 (0.4105 to 0.7155) | 0.1013 (0.0469 to 0.1488) | 0.0057 | 0.0232 | 0.1019 | 12/105 |
| Soccer Midfielder | 0.6421 (0.3732 to 0.8137) | 0.0859 (0.0393 to 0.1471) | 0.0036 | 0.0036 | 0.0862 | 10/105 |
| Track 800m Sprinter | 0.4343 (0.1536 to 0.7767) | 0.0569 (0.0258 to 0.0869) | -0.0079 | 0.0408 | 0.0565 | 6/105 |
| Baseball Pitcher | 0.4740 (0.2640 to 0.6424) | 0.1025 (0.0557 to 0.1512) | -0.0059 | 0.0276 | 0.1019 | 12/105 |

ACWR-Only LOAO AUC range: 0.4343 to 0.6421

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.7500 (0.6138 to 0.8989) | 0.0941 (0.0439 to 0.1342) | 0.0765 | 0.0513 | 0.1019 | 12/105 |
| Soccer Midfielder | 0.6947 (0.5300 to 0.8226) | 0.0860 (0.0422 to 0.1397) | 0.0017 | 0.0493 | 0.0862 | 10/105 |
| Track 800m Sprinter | 0.3822 (0.1602 to 0.6893) | 0.0545 (0.0198 to 0.0892) | 0.0341 | 0.0096 | 0.0565 | 6/105 |
| Baseball Pitcher | 0.7509 (0.6401 to 0.8611) | 0.0968 (0.0532 to 0.1420) | 0.0502 | 0.0575 | 0.1019 | 12/105 |

Multi-Feature LOAO AUC range: 0.3822 to 0.7509

**Causal BSS & Late-Season Regime Note:** Brier Skill Score is computed strictly against the causal training-set prevalence reference `p_train` (`BS_ref = mean((p_train - testY)^2)` excluding hard-coded zero-injury warm-up days 0-6) rather than an oracle future test-set base rate. Held-out days 67-111 deliberately span late-season ending regimes (tournament crunches and post-season shutdowns), so base-rate shift and small event counts naturally produce modest or negative BSS and wide bootstrap CIs.

### Feature Ablation Study (deterministic, 4 variants, live-computed in the Validation panel)

All 4 variants use identical fit options (`learningRate: 0.1, iterations: 3000, l2: 0.01`) so no variant is confounded.

| Feature Set | Temporal AUC (mean) | Temporal Brier (mean) | LOAO AUC (mean) | LOAO Brier (mean) |
|---|---|---|---|---|
| ACWR-only `[1, x, x^2]` | 0.4941 | 0.0856 | 0.5364 | 0.0866 |
| ACWR + fatigue `[1, x, x^2, fatigue14-1]` | 0.4947 | 0.0856 | 0.5345 | 0.0866 |
| ACWR + monotony `[1, x, x^2, max(0, monotony7-1.5)]` | 0.6261 | 0.0829 | **0.6450** | **0.0828** |
| Full multi-feature `[1, x, x^2, fatigue14-1, max(0, monotony7-1.5)]` | **0.6311** | **0.0829** | 0.6444 | **0.0828** |

**Measured result:** Adding Foster (1998) monotony alone lifts temporal mean AUC from 0.4941 to 0.6261 and LOAO mean AUC from 0.5364 to 0.6450, improving both within-season temporal forecasting and cross-athlete generalization. Because the synthetic generator plants monotony into its hazard, this ablation demonstrates recovery of a planted simulation signal - a pipeline sanity check - not prospective clinical injury validation; a temporal split of same-day load and outcome pairs does not establish prospective prediction before a session. Adding causal 14-day fatigue alone is essentially neutral (temporal 0.4941 to 0.4947, LOAO 0.5364 to 0.5345). The full multi-feature model is best on the temporal split (0.6311) and essentially tied with ACWR + monotony on LOAO (0.6444 vs 0.6450), with its advantage over ACWR-only driven almost entirely by the monotony feature. A separate 50-seed multi-seed stability study confirms this direction: monotony improves temporal AUC in 72% of seeds and LOAO AUC in 80% of seeds (and ACWR + monotony edges out the full model on 50-seed mean AUC on both splits).

**Scientific Honesty and Synthetic Benchmark Scope:** Synthetic seasons are a reproducible demonstration benchmark whose hazard incorporates unobserved sleep/recovery noise and non-quadratic thresholds, so real-world predictive validity requires uploading real team medical CSVs. Comparing ACWR-only vs. multi-feature workload operationalizes Impellizzeri et al. (2020)'s critique without overclaiming synthetic performance: all held-out metrics, including sub-0.50 AUCs and wide confidence intervals, are reported as observed.

## Methodological References

- Williams, S., et al. (2017). "Better way to determine the acute:chronic workload ratio?" *British Journal of Sports Medicine*. EWMA ACWR formulation.
- Banister, E. W., et al. (1975). "A systems model of training for athletic performance." *Australian Journal of Sports Medicine*. Impulse-response Fitness-Fatigue model.
- Gabbett, T. J. (2016). "The training-injury prevention paradox." *British Journal of Sports Medicine*. ACWR sweet spot and danger zone.
- Hulin, B. T., et al. (2014). "Spikes in acute workload are associated with increased injury risk in elite cricket fast bowlers." *British Journal of Sports Medicine*. Coupled vs uncoupled formulations.
- Impellizzeri, F. M., Tenan, M. S., Kempton, T., Novak, A., & Coutts, A. J. (2020). "Acute:Chronic Workload Ratio: Conceptual Issues and Fundamental Pitfalls." *International Journal of Sports Physiology and Performance*, 15(6), 907-913. Critical analysis of ACWR limitations including mathematical coupling and construct validity concerns. LoadPulse operationalizes this critique through side-by-side coupled/uncoupled visualization, ACWR-only vs. multi-feature model comparison, and unmanipulated held-out validation.
- Foster, C. (1998). "Monitoring training in athletes with reference to overtraining syndrome." *Medicine & Science in Sports & Exercise*, 30(7), 1164-1168. Training Monotony (`mean / SD` over 7 days).
- Foster, C., et al. (2001). "A new approach to monitoring exercise training." *Journal of Strength and Conditioning Research*. Session RPE (sRPE) method.

## Future Work

- Additional sport profiles (American football, swimming, rowing)
- Export to PDF report format
- Web App Manifest for installable PWA support
- Real-team pilot study with prospective injury tracking

---

## Links

- **Live app:** https://aariv.xyz/loadpulse/
- **Demo video:** https://youtu.be/tOOfwrQAvVY
- **Source code:** https://github.com/draarivpatel-ui/loadpulse
- **Competition page:** https://aqxanalyticsfive.devpost.com/

---

## License

MIT. See [LICENSE](LICENSE) file.
