# LoadPulse: Devpost Submission Pack

**Competition:** AQX Sports Analytics Data Bowl 5.0
**Project:** LoadPulse: Athlete Workload, EWMA ACWR and Banister Fitness-Fatigue Injury-Risk Workbench
**Live URL:** https://aariv.xyz/loadpulse/
**Demo Video:** https://youtu.be/OtZ-h6-V7yQ
**Repo URL:** https://github.com/draarivpatel-ui/loadpulse
**Deadline:** January 5, 2027

---

## Short Tagline (60 chars)

Zero-backend athlete workload and injury-risk workbench

---

## Elevator Pitch (280 chars)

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
- **Coupling bias chart**: zero-centered difference chart (coupled minus uncoupled) with a clear y=0 reference line. Negative values show exactly how much the coupled ratio understates danger during load spikes.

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
- **Auto-Suggest Taper**: binary-searches optimal daily loads to steer a red-zone athlete back into the 0.8 to 1.3 sweet spot (e.g., Varsity Basketball Guard tapers from 1.5233 to Day-7 ACWR 1.2328 in the sweet spot without overshooting into undertraining)
- **Daily ramps.** The 35% change limit applies to a draft load before the floor, cap and daily risk and ACWR limits take priority. Day 1 starts from the last logged load, using the chronic average instead if that load is zero or above 3x the average. After a forced cut below the floor, even a nonzero one, the next ramp starts at the floor. Baseball Pitcher goes from 93.8 AU on Day 5 to 304.4 AU on Day 6 because the 35% increase starts from 225.49 AU. Full rest follows the same rule.
- **Plan and board agree.** The board shows the Day 1 ceiling. Auto-Suggest recalculates each later ceiling from the preceding planned loads, so Day 7 can exceed tomorrow's ceiling. The separate ceiling table assumes the loads in its own earlier rows. Open Taper Plan preserves the coach's manual edits.
- **Danger zone.** While projected ACWR exceeds 1.5, the planner prevents increases above the ramp base before applying the floor and daily limits.
- **Non-degenerate close-call warnings**: flags borderline athletes within +/-0.05 of the 0.80 or 1.30 sweet-spot decision thresholds (e.g., Baseball Pitcher at 1.3071) while staying silent for clearly red-zone or clearly safe athletes
- **Zero-load trap fix**: after a full rest week, the rebuild starts from a sensible non-zero base load
- Targets the middle of the sweet spot when out of range, maintains current ACWR when in range
- The floor is 30% of the starting chronic load average, with a minimum of 1 AU. After each planned day, the next ramp base is the greater of that day's load and the floor.
- Validates every plan against the ACWR limits (1.30 and 1.50) and the 20% modeled daily risk target
- Fitness preservation check: confirms at least 85% of current fitness is retained
- **Highest Load Within Limits (AU).** A dense grid scan with local refinement searches up to 2.5x the starting chronic load average. The ceiling is the highest tested load in that range with predicted daily injury risk <= 20% and projected ACWR <= 1.30. For Track 800m Sprinter, 552 AU reflects the conservative search cap. Higher loads are untested. The engine rounds down to 0.1 AU and includes the penalized Fisher-information / delta-method upper 95% risk bound in the app and CSV and JSON exports.
- **When no load meets both limits** (`withinTarget: false`, e.g. after a tournament or very hard week): LoadPulse does not present a ceiling as safe. The board, planner and exports show an explicit rest / recovery warning with the risk and ACWR that remain at the minimum tested load and at full rest
- **Non-monotone risk.** Lower loads can still break the limits. The app lists these ranges below each ceiling.

### 5. Head-to-Head Athlete Comparison

- Dedicated "Compare Athletes" tab with two athlete selectors (includes uploaded CSV athletes of any season length)
- **Overlaid dual-athlete SVG trajectory chart**: ACWR (solid lines, left axis) and calibrated risk (dashed lines, right axis) for both athletes across the unified season timeline
- **Metric delta table**: ACWR, Foster Monotony, Training Strain, Banister Readiness, Calibrated Risk %, Close-Call flag with side-by-side values and deltas (with null-safe `N/A` formatting)
- **Plain-language Priority Action sentence**: explains which athlete needs load reduction first and why, based on zone severity, calibrated risk, and close-call status, with clean guards for identical or tied selections

### 6. Guided Judge Demo

A 6-step interactive walkthrough covers: (1) who needs action first, read from the live sideline triage board, (2) EWMA vs rolling ACWR with coupling bias, (3) Banister Fitness-Fatigue model, (4) injury-risk validation metrics, (5) 7-day taper planner and load ceiling, (6) data upload and export. Steps 2 to 6 deep-link to the relevant tab, and step 5 opens the flagged athlete's optimized taper. With the preset roster, the demo opens on the red-zone basketball guard for immediate danger-zone detection.

---

## Technical Architecture

| Layer | Technology | Notes |
|---|---|---|
| Frontend | Vanilla JS (ES modules) | Zero frameworks, zero build step |
| Charts | Hand-rolled SVG | Interactive tooltips, responsive viewBox |
| Styling | CSS custom properties | Light/dark theme, system preference detection |
| Offline | Service worker (cache-first) | Cache `loadpulse-v12`, 18 cached entries (17 files plus navigation root); cleanup scoped to loadpulse- prefix |
| Tests | node:test (built-in) | 597 deterministic unit tests |
| Checks | Custom Node script | Syntax, zero external URLs, .nojekyll |
| Hosting | GitHub Pages / static | .nojekyll for zero-config deployment |

### Zero External Runtime URLs

Verified by `npm run check`: no CDNs, no external fonts, no analytics, no tracking pixels, no third-party APIs. The only URLs in the codebase are W3C XML namespace identifiers (required for SVG) and documentation links in comments.

### Determinism

All computation is pure deterministic JavaScript. The synthetic data generator uses a seeded mulberry32 PRNG. The logistic regression uses deterministic batch gradient descent. Same inputs always produce byte-identical outputs. This makes every result reproducible and every test reliable.

---

## Testing

**Verified test count: 597 tests, 597 passed, 0 failed, 0 skipped.**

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
| ablation.js | 23 | Deterministic 4-variant feature ablation: exact feature vector shapes for all 4 variants, determinism (same input produces identical output), zero-future-leakage causality (perturbing test-period loads leaves training features bit-identical), exact known AUC values matching documented results, empirical invariants (fatigue hurts temporal, monotony helps LOAO, ACWR-only beats full on temporal, full beats ACWR-only on LOAO), fit-opt constants |
| csv.js | 111 | Quoted thousands, strict numeric cells, quoted fields, embedded commas, escaped quotes, CRLF/CR line endings, invalid rows, round-trip integrity, 35-row template validity, upload validator round-trip, sRPE mode (duration_min x rpe), rejection of negative, `NaN`, `Infinity` and overflowing loads, HTML escaping (`escapeHtml`) neutralizing XSS payloads in CSV date fields at HTML sinks with raw data arrays staying clean, character-by-character RFC 4180 parsing with quoted multi-line notes (P1-3), ISO date validation, ascending sort, same-day session merging, calendar gap filling with 0 load, notice strings (P1-3) |
| optimizer.js | 94 | Projection accuracy, taper constraints (floor, cap, target), smooth daily ramp caps, projected-day danger-zone monotonic reduction without undertraining overshoot, Varsity Basketball Guard sweet-spot taper, non-degenerate close-call detection, zero-load trap fix, plan validation (rule-based only when ungated, P0-2), determinism, fitness preservation, Highest Load Within Limits (dense grid scan + local refinement on non-monotonic monotony and U-shaped ACWR curves, joint risk <= targetRisk and ACWR <= 1.30, floor quantization, Varsity Basketball Guard red-zone regression, penalized Fisher-information / delta-method upper 95% CI, short histories including exact 28-day and 7-day histories with zero NaN, determinism, both model types), rule-based ceiling message honesty (P0-1) |
| datasets.js | 62 | PRNG determinism, uniform distribution, profile integrity, season generation, date consecutiveness, injury label validity, 7-day warm-up period, Foster (1998) causal monotony (`mean / SD`), causal 14-day fatigue EWMA, zero-future-leakage causality regression across days 67-111, ending-zone differentiation (red-zone > 1.5, sweet-spot 0.8-1.3, undertrained < 0.8, caution 1.3-1.5) |
| compare.js | 18 | Head-to-head metric deltas (ACWR, monotony, strain, readiness percentile, calibrated risk), priority action sentence generation, identical and tied selection guards, null calibratedRisk N/A formatting, mismatched season length handling (28d vs 112d), zone classification, close-call flags, determinism, red-zone priority detection |
| triage.js | 13 | 7-day risk compounding, training-prevalence baseline, roster ranking, lead numbers matching the engine exactly, reactivity to roster changes, zone-specific action wording, ceiling round-down, load flag vs risk model disagreement, short-log N/A handling |
| plan-session.js | 11 | Rest advice across redraws, sub-floor restarts, ceiling search cap, Tournament Week and Hard Week logs with no load on target (board, planner and export warnings), Day-1 plan never above the board figure, optimized taper after merely rendering the planner, coach-edit tracking and reset, preset tapers meeting both limits and ending in the sweet spot, non-monotone gaps below a ceiling |

---

## AI-Assisted Development Disclosure

This project was developed by a solo developer with AI coding assistants. The analytics engine, user interface, test suite, and documentation were authored collaboratively with AI tools under continuous human direction and review. An automated suite of 597 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated text, images, or code is presented as human-original work.

---

## What Makes LoadPulse Different

1. **Coupling bias made visible.** Most ACWR tools hide the mathematical coupling problem. LoadPulse shows coupled and uncoupled side by side with a dedicated zero-centered bias chart, educating coaches about why the choice of formula matters.

2. **Dual validation with uncertainty quantification, calibration metrics, and a deterministic feature ablation study, not just discrimination.** The injury-risk module validates with two complementary strategies: temporal held-out (fit on a pool of all athletes' post-warm-up days 7-66, test on each athlete's strictly future days 67-111 with zero leakage) and Leave-One-Athlete-Out CV (train on 3 athletes, test on the unseen 4th held out entirely). Both report 95% bootstrap confidence intervals, Brier Skill Score vs climatology, Expected Calibration Error, and automatic low-confidence warnings for small samples. A deterministic 4-variant ablation study computed live in the Validation panel isolates exactly which feature helps cross-athlete generalization (monotony) versus which hurts within-season forecasting (fatigue and monotony). A publication-grade dual-model reliability diagram makes calibration visually inspectable. A model that ranks well but predicts poorly calibrated probabilities, or that cannot generalize to unseen athletes, is dangerous in practice.

3. **Daily targets and limits.** The taper planner checks fitness preservation and applies daily risk and ACWR limits after the ramp rule. The Highest Load Within Limits searches up to 2.5x the starting chronic load average for the highest tested load with predicted injury risk <= 20% and projected ACWR <= 1.30. When no tested load meets both limits it calls for rest or recovery. Each figure carries a penalized Fisher-information / delta-method upper 95% CI.

4. **Head-to-head comparison for coach decision support.** Pick any two athletes and immediately see overlaid ACWR and calibrated risk trajectories, a metric delta table, and a plain-language priority action sentence explaining which athlete needs load reduction first and why.

5. **Judges can bring their own data.** CSV upload and template download mean any judge can test the engine with real athlete logs from their own program. The 35-day template passes the upload validator on round-trip.

6. **Truly zero backend.** Not "serverless" or "JAMstack." Zero server. Zero external requests. The service worker makes it work on an airplane with no WiFi, and cache cleanup is scoped to the loadpulse- prefix so it never interferes with other apps on the same domain.

---

## Validated Model Performance

Exact, unmanipulated per-athlete metrics (deterministic, reproducible) comparing the **ACWR-Only Baseline** (`[1, acwr-1, (acwr-1)^2]`) against the **Multi-Feature Workload Logistic Model** (`[1, acwr-1, (acwr-1)^2, causalFatigue14-1, max(0, causalMonotony7-1.5)]`):

### Temporal Held-Out (train post-warm-up days 7-66, test days 67-111)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.8226 (0.6313 to 0.9658) | 0.2257 (0.1437 to 0.3065) | 0.0213 | 0.1237 | 0.2306 | 14/45 |
| Soccer Midfielder | 0.4900 (0.1136 to 0.9318) | 0.1039 (0.0476 to 0.1739) | 0.0012 | 0.0720 | 0.1040 | 5/45 |
| Track 800m Sprinter | 0.5856 (0.3556 to 0.7838) | 0.1882 (0.1179 to 0.2724) | 0.0009 | 0.0606 | 0.1884 | 11/45 |
| Baseball Pitcher | 0.6429 (0.4646 to 0.8221) | 0.2303 (0.1461 to 0.3148) | 0.0014 | 0.1276 | 0.2306 | 14/45 |

ACWR-Only Temporal AUC range: 0.4900 to 0.8226

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.4101 (0.2331 to 0.6176) | 0.2415 (0.1523 to 0.3332) | -0.0471 | 0.1448 | 0.2306 | 14/45 |
| Soccer Midfielder | 0.5400 (0.2619 to 0.7622) | 0.1110 (0.0615 to 0.1740) | -0.0674 | 0.0929 | 0.1040 | 5/45 |
| Track 800m Sprinter | 0.3342 (0.1514 to 0.5401) | 0.2013 (0.1173 to 0.2980) | -0.0682 | 0.1095 | 0.1884 | 11/45 |
| Baseball Pitcher | 0.4839 (0.3065 to 0.6563) | 0.2262 (0.1519 to 0.3092) | 0.0193 | 0.1035 | 0.2306 | 14/45 |

Multi-Feature Temporal AUC range: 0.3342 to 0.5400

### Leave-One-Athlete-Out CV (post-warm-up days 7-111: train on 3 athletes, test on unseen 4th)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.6694 (0.5346 to 0.7965) | 0.1593 (0.1168 to 0.2053) | 0.1564 | 0.0733 | 0.1889 | 26/105 |
| Soccer Midfielder | 0.5622 (0.4207 to 0.7075) | 0.1359 (0.0945 to 0.1808) | 0.0274 | 0.0362 | 0.1397 | 17/105 |
| Track 800m Sprinter | 0.4015 (0.2528 to 0.5635) | 0.1511 (0.1069 to 0.1976) | -0.0098 | 0.0690 | 0.1497 | 19/105 |
| Baseball Pitcher | 0.5453 (0.4091 to 0.6677) | 0.1887 (0.1388 to 0.2432) | 0.0010 | 0.0723 | 0.1889 | 26/105 |

ACWR-Only LOAO AUC range: 0.4015 to 0.6694

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.6816 (0.5435 to 0.8141) | 0.1826 (0.1344 to 0.2324) | 0.0334 | 0.0703 | 0.1889 | 26/105 |
| Soccer Midfielder | 0.6858 (0.5565 to 0.7978) | 0.1356 (0.0975 to 0.1778) | 0.0293 | 0.0530 | 0.1397 | 17/105 |
| Track 800m Sprinter | 0.4119 (0.2547 to 0.5728) | 0.1535 (0.1032 to 0.2071) | -0.0256 | 0.0607 | 0.1497 | 19/105 |
| Baseball Pitcher | 0.5234 (0.3796 to 0.6547) | 0.1884 (0.1404 to 0.2401) | 0.0025 | 0.0587 | 0.1889 | 26/105 |

Multi-Feature LOAO AUC range: 0.4119 to 0.6858

**Causal BSS & Late-Season Regime Note:** Brier Skill Score is computed strictly against the causal training-set prevalence reference `p_train` (`BS_ref = mean((p_train - testY)^2)` excluding hard-coded zero-injury warm-up days 0-6) rather than an oracle future test-set base rate. Held-out days 67-111 deliberately span late-season ending regimes (tournament crunches and post-season shutdowns), so base-rate shift and small event counts naturally produce modest or negative BSS and wide bootstrap CIs.

### Feature Ablation Study (deterministic, 4 variants, live-computed in the Validation panel)

| Feature Set | Temporal AUC (mean) | Temporal Brier (mean) | LOAO AUC (mean) | LOAO Brier (mean) |
|---|---|---|---|---|
| ACWR-only `[1, x, x^2]` | **0.6352** | **0.1870** | 0.5446 | **0.1588** |
| ACWR + fatigue `[1, x, x^2, fatigue14-1]` | 0.4044 | 0.1915 | 0.5282 | 0.1648 |
| ACWR + monotony `[1, x, x^2, max(0, monotony7-1.5)]` | 0.4657 | 0.1931 | 0.5742 | 0.1651 |
| Full multi-feature `[1, x, x^2, fatigue14-1, max(0, monotony7-1.5)]` | 0.4421 | 0.1950 | **0.5757** | 0.1650 |

**Measured result:** Adding causal 14-day fatigue alone drops temporal mean AUC from 0.6352 to 0.4044 (the largest single-feature regression) and also slightly hurts LOAO (0.5446 to 0.5282), making fatigue a net negative on both splits. Adding Foster (1998) monotony alone drops temporal mean AUC to 0.4657 but lifts LOAO mean AUC to 0.5742 (above ACWR-only's 0.5446). The full model's LOAO advantage (0.5757 vs 0.5446) is entirely attributable to monotony, while its temporal deficit (0.4421 vs 0.6352) is driven by both extra features, with fatigue the worse offender. Monotony helps cross-athlete generalization but hurts within-season temporal forecasting; fatigue hurts both.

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
- **Demo video:** https://youtu.be/OtZ-h6-V7yQ
- **Source code:** https://github.com/draarivpatel-ui/loadpulse
- **Competition page:** https://aqxanalyticsfive.devpost.com/

---

## License

MIT. See [LICENSE](LICENSE) file.
