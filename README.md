# LoadPulse v12

Athlete Workload, EWMA ACWR and Banister Fitness-Fatigue Injury-Risk Workbench

Built for the **AQX Sports Analytics Data Bowl 5.0**.

**Winning thesis:** "We tested the workload ratio on 74 real runners, found it barely predicts injury, and built a sideline planner that is honest about that."

- **Live app:** https://aariv.xyz/loadpulse/
- **Demo video:** https://youtu.be/OtZ-h6-V7yQ
- **Repository:** https://github.com/draarivpatel-ui/loadpulse
- **Competition:** https://aqxanalyticsfive.devpost.com/

## Real-World Benchmark (74 Competitive Runners, CC0)

LoadPulse v12 includes a precomputed benchmark from the CC0 weekly dataset at doi:10.34894/UWU9PV (Lovdal, Azzopardi, den Hartigh, "Injury Prediction in Competitive Runners With Machine Learning", Int. J. Sports Physiol. Perform., 2021).

| Metric | Value |
|--------|-------|
| Runners | 74 |
| Weekly rows | 42,798 |
| Injuries | 575 (1.34%) |
| Uncoupled ratio AUC | 0.530 (95% CI: 0.509 to 0.551) |
| Last-week km AUC | 0.536 (95% CI: 0.508 to 0.571) |

The uncoupled workload ratio (last week km / mean of prior 2 weeks km) barely predicts injury (AUC 0.530), and raw last-week km is no better (AUC 0.536). Empirical injury rates across ACWR bands barely move: 1.19% (<0.8), 1.46% (0.8-1.3), 1.33% (1.3-1.5), 1.60% (>1.5). This is the honest headline: on 74 real competitive runners, the workload ratio barely predicts injury.

Reproduce with `node scripts/build-real-runners.mjs`. Zero runtime network calls; the summary is precomputed into `js/data/real-runners-summary.js`.

## What It Does

LoadPulse is a zero-backend, offline-first static web app that puts four sports-science analytics engines in the browser:

1. **EWMA and Rolling ACWR** (Acute:Chronic Workload Ratio). Computes the Williams et al. 2017 exponentially weighted moving average ACWR (acute lambda = 2/(7+1) = 0.25, chronic lambda = 2/(28+1) approximately 0.069) alongside coupled and uncoupled rolling 7:28 formulations. A dedicated zero-centered coupling-bias chart shows how the coupled ratio understates load spikes (negative bias) because the acute window inflates its own denominator.

2. **Banister Impulse-Response Model.** Separates training load into Fitness (tau = 42 days, k1 = 1.0) and Fatigue (tau = 7 days, k2 = 2.0). Daily Readiness = 50 + Fitness - Fatigue. Shows the supercompensation curve that peaks after a taper.

3. **Dual Injury-Risk Models with Dual Validation.** Compares two deterministic L2-regularized logistic models side by side:
   - **ACWR-Only Baseline**: `[1, acwr - 1, (acwr - 1)^2]`.
   - **Multi-Feature Workload Logistic Model**: strictly causal observable daily-load features `[1, acwr - 1, (acwr - 1)^2, causalFatigue14 - 1, max(0, causalMonotony7 - 1.5)]`, combining EWMA ACWR, causal 14-day cumulative fatigue EWMA (normalized by expanding causal mean over days 0..d, zero future leakage), and causal trailing 7-day Foster (1998) Training Monotony (`mean / SD`).
   
   Two complementary validation strategies fit strictly on post-warm-up training splits and report honest out-of-sample metrics side by side:
   - **Temporal Held-Out Validation**: fits on a pool of all athletes' post-warm-up days 7-66 (excluding hard-coded zero-injury warm-up days 0-6), then evaluates each athlete's strictly future days 67-111. Zero future leakage, matching time-ordered validation best practices. This tests within-season forecasting with cross-athlete training data.
   - **Leave-One-Athlete-Out Cross-Validation (LOAO-CV)**: trains on post-warm-up days 7-111 of 3 athletes, tests on post-warm-up days 7-111 of the completely unseen 4th held out entirely. Tests pure cross-athlete generalization.
   
   Both report **95% 7-day block bootstrap confidence intervals** (1000 seeded iterations resampling contiguous 7-day blocks to respect daily autocorrelation, skipping single-class AUC resamples to avoid artificial 0.5 bias) for AUC and Brier score, **causal training-prevalence Brier Skill Score (BSS)**, and **Expected Calibration Error (ECE)**, with automatic **low-confidence warnings** when positive injury events fall below 10 or CI width exceeds 0.25. When an evaluation split has 0 injury events, AUC and BSS are reported as N/A (never a fake 0.5). Additional metrics include precision/recall/F1 at configurable alert thresholds (0.10, 0.20, 0.30), ROC curve, and a dual-model Reliability Diagram with an optional single-model 10-bin breakdown. Four deterministic synthetic multi-sport seasons provide a reproducible demonstration benchmark whose hazard incorporates non-quadratic ACWR thresholds, causal 14-day cumulative fatigue, causal 7-day Foster (1998) training monotony, seeded sleep/recovery variability, and a 7-day warm-up. Custom CSV upload supports both raw load and sRPE (duration x RPE) input modes.

4. **7-Day Load Taper Planner with Highest Load Within Limits.** Edit daily loads to see projected ACWR, or use Auto-Suggest Taper to aim for the 0.8 to 1.3 sweet spot. The planner checks whether Day 7 retains at least 85% of current fitness and validates each day against the ACWR and risk limits.

   **Daily ramps.** The planner first limits changes to 35% of the ramp base, subject to a floor of 30% of the starting chronic EWMA (at least 1 AU) and a cap of twice that EWMA. Day 1 uses the last logged load as its base unless it is zero or above 3x the chronic average, in which case it uses the chronic average. While projected ACWR exceeds 1.5, the draft load cannot increase above the ramp base. The day's risk and ACWR limits take priority and can force a larger cut, even below the floor. For Days 2 to 7 the ramp base is the greater of the previous planned load and the floor. This applies after **any** sub-floor day, including full rest. For Baseball Pitcher, Day 5 drops to 93.8 AU. Day 6 ramps from the 225.49 AU floor, so `225.49 x 1.35` rounds to 304.4 AU.

   **Ceiling search.** A dense grid scan with local refinement finds the highest tested load with modeled daily injury risk <= 20% and projected ACWR <= 1.30 **within a conservative search cap of 2.5x the starting chronic load average**. Higher loads are untested. For Track 800m Sprinter the search stops at 552.6 AU, displayed as 552 AU. If the chronic EWMA is below 1 AU, the base for ramps and searches falls back to the mean of positive loads or 100 AU if there are none. The engine rounds ceilings down to 0.1 AU and reports a penalized Fisher-information / delta-method upper 95% confidence bound on risk. CSV and JSON exports include these results.

   **Reading the plan.** The board shows tomorrow's Day 1 ceiling. Auto-Suggest recomputes each day's ceiling using the preceding planned loads, so the Day 7 target can exceed tomorrow's ceiling. The separate ceiling table assumes training at the listed loads and keeps the starting search cap for all seven days. Risk can rise at lower loads, so the app lists ranges below a ceiling that fail the limits. When no tested load qualifies, `withinTarget: false` flags rest or recovery and the board, planner and exports show the remaining risk and ACWR.

5. **Head-to-Head Athlete Comparison.** A dedicated "Compare Athletes" tab lets coaches pick any two roster athletes (including uploaded CSV athletes of any season length) and immediately see: an overlaid dual-athlete SVG trajectory chart (ACWR solid lines + calibrated risk dashed lines), a metric delta table (ACWR, Foster Monotony, Training Strain, Banister Readiness, Calibrated Risk %, Close-Call flag), and a plain-language "Priority Action" sentence explaining which athlete needs load reduction first and why (with clean tie and identical-selection handling).

6. **Publication-Grade Reliability Diagram.** A crisp responsive SVG reliability diagram paired beside the ROC Curve in the Model Validation panel plots predicted risk vs empirical injury rate for both the ACWR-Only and Multi-Feature models against the perfect-calibration diagonal (y = x), with bin count labels, interactive tooltips, and a collapsible single-model 10-bin breakdown. **Causal Brier Skill Score (BSS = 1 - Brier / BS_ref(p_train))** and **Expected Calibration Error (ECE)** are computed on strictly causal post-warm-up temporal holdout and LOAO-CV predictions for both models and displayed in the comparison table and stat cards.

A 6-step guided judge demo walks through every feature, opening on the red-zone basketball guard for immediate danger-zone detection.

## Technical Highlights

- **Zero external runtime dependencies.** No CDNs, no external fonts, no analytics, no tracking. Every asset is same-origin.
- **Offline-first.** A service worker (`sw.js`) caches all assets on first visit. The app works fully offline after that. The current cache is `loadpulse-v12`; older LoadPulse caches are deleted when it activates. Cleanup is scoped to the `loadpulse-` prefix only.
- **Pure deterministic engine.** All computation is deterministic JavaScript with zero external dependencies. Same inputs always produce same outputs.
- **Interactive SVG charts.** Hand-rolled SVG with hover tooltips: ACWR danger-zone band chart, zero-centered coupling-bias difference chart, Fitness-Fatigue-Readiness dual curve, ROC curve, calibration plot, publication-grade dual-model reliability diagram, head-to-head overlaid trajectory chart, roster risk matrix, and optimizer projection chart.
- **Light and dark theme.** CSS custom properties with system preference detection and localStorage persistence.
- **Responsive.** Zero horizontal overflow at 390px (mobile) and 1280px (desktop).
- **CSV and JSON export.** Download full analysis reports for offline review.
- **Custom CSV upload.** Drag and drop or file picker. Parses `date,load,injury,notes` format or sRPE mode `date,duration_min,rpe,injury,notes` (load = duration x RPE, Foster method) with full edge-case handling (quoted fields, embedded commas, CRLF). Rows with negative, infinite or non-numeric loads are skipped and reported. The downloadable template contains 35 days of sample data and passes the upload validator on round-trip.
- **Side-by-side athlete comparison.** Roster table shows all athletes with current ACWR, coupling bias, ACWR-Only vs. Multi-Feature temporal and LOAO AUC (95% CI) with Brier vs. base-rate Brier, and recommended action.
- **Head-to-head comparison mode.** Pick any two athletes for an overlaid trajectory chart, metric delta table, and plain-language priority action sentence.
- **Brier Skill Score and ECE.** Every validation split reports causal BSS (vs training-set prevalence `p_train`) and ECE alongside AUC and Brier, with a dual-model reliability diagram for visual calibration assessment.
- **Highest Load Within Limits.** The taper planner runs a deterministic dense grid scan plus local refinement to find the highest tested daily load (AU) within 2.5x the starting chronic load average for each of the next 7 days with predicted injury risk <= 20% and projected ACWR <= 1.30. When no load qualifies, it shows a warning with the remaining risk and ACWR instead of a ceiling. Includes a penalized Fisher-information / delta-method upper 95% CI, in the app and in exports.
- **Sideline triage board.** The Overview opens on the athlete to act on first, ranked by the same priority score as the head-to-head view (zone severity, calibrated daily risk, close-call flag). It shows EWMA and rolling uncoupled ACWR, 7-day injury risk, and tomorrow's load ceiling (or a rest / recovery warning when no load meets the limits), all recomputed when a CSV is loaded. 7-day risk is `1 - product(1 - p_day)` from the multi-feature model if the last 7 loads repeat, against the training prevalence compounded over the same 7 days; both treat days as conditionally independent. When the load flag and the risk model disagree, the board says so. **Open Taper Plan** opens an optimized plan for that athlete, and only a plan the coach edited by hand is kept.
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
│   │   ├── optimizer.js       # Tapering optimizer + safe load ceiling
│   │   ├── compare.js         # Head-to-head athlete comparison
│   │   ├── triage.js          # Roster ranking + sideline verdict
│   │   └── plan-session.js    # 7-day plan state + coach-edit tracking
│   ├── charts/
│   │   └── charts.js          # Interactive SVG chart library
│   └── ui/
│       ├── theme.js           # Light/dark toggle
│       ├── demo.js            # 6-step guided demo
│       └── export.js          # CSV/JSON report export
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
│   └── plan-session.test.js
└── scripts/
    └── check.js               # Syntax + zero-external-URL + .nojekyll check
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
npm test        # Run 597 deterministic unit tests (node --test)
npm run check   # Syntax + zero external URLs + .nojekyll validation
```

**Verified test count: 597 tests, 597 passed, 0 failed.**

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
- Deterministic 4-variant feature ablation study: exact feature vector shapes, determinism, zero-future-leakage causality, exact known AUC values, and empirical invariants (fatigue hurts temporal, monotony helps LOAO, ACWR-only beats full on temporal, full beats ACWR-only on LOAO)
- sRPE CSV mode (duration_min x rpe = load, Foster method)
- CSV template round-trip (35 rows, passes upload validator)
- Tapering optimizer constraints (floor, cap, target ACWR, fitness preservation, smooth daily ramps, projected-day danger-zone clamp without overshoot, non-degenerate close-call detection)
- Highest Load Within Limits (`computeSafeDailyLoadCeiling`): dense grid scan + local refinement on non-monotonic monotony and U-shaped ACWR curves, joint risk <= targetRisk and ACWR <= 1.30 enforcement, floor quantization, Varsity Basketball Guard red-zone regression, penalized Fisher-information / delta-method upper 95% CI, short histories (7, 14, 21, exact 28 days) with zero NaN, determinism, both model types
- Head-to-head comparison (`computeHeadToHead`): metric deltas, priority action sentence, identical/tied selection guards, null-risk N/A formatting, mismatched season lengths (28d vs 112d), zone classification, determinism
- Sideline verdict and plan session: Tournament Week and Hard Week logs where no load meets the limits, board and planner showing the same warning, Day-1 plan never above the board figure, non-monotone gaps below a ceiling, and optimized taper after merely rendering the planner
- Synthetic dataset determinism and ending-zone differentiation (red-zone, sweet-spot, undertrained, caution)

## Validated Model Performance

Exact, unmanipulated per-athlete metrics computed from the deterministic engine (seeded, reproducible) for both the **ACWR-Only Baseline** (`[1, acwr-1, (acwr-1)^2]`) and the **Multi-Feature Workload Logistic Model** (`[1, acwr-1, (acwr-1)^2, causalFatigue14-1, max(0, causalMonotony7-1.5)]`):

### Temporal Held-Out Validation (train post-warm-up days 7-66, test days 67-111)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.8226 (0.6313 to 0.9658) | 0.2257 (0.1437 to 0.3065) | 0.0213 | 0.1237 | 0.2306 | 14/45 |
| Soccer Midfielder | 0.4900 (0.1136 to 0.9318) | 0.1039 (0.0476 to 0.1739) | 0.0012 | 0.0720 | 0.1040 | 5/45 |
| Track 800m Sprinter | 0.5856 (0.3556 to 0.7838) | 0.1882 (0.1179 to 0.2724) | 0.0009 | 0.0606 | 0.1884 | 11/45 |
| Baseball Pitcher | 0.6429 (0.4646 to 0.8221) | 0.2303 (0.1461 to 0.3148) | 0.0014 | 0.1276 | 0.2306 | 14/45 |

ACWR-Only Temporal AUC range: **0.4900 to 0.8226**

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.4101 (0.2331 to 0.6176) | 0.2415 (0.1523 to 0.3332) | -0.0471 | 0.1448 | 0.2306 | 14/45 |
| Soccer Midfielder | 0.5400 (0.2619 to 0.7622) | 0.1110 (0.0615 to 0.1740) | -0.0674 | 0.0929 | 0.1040 | 5/45 |
| Track 800m Sprinter | 0.3342 (0.1514 to 0.5401) | 0.2013 (0.1173 to 0.2980) | -0.0682 | 0.1095 | 0.1884 | 11/45 |
| Baseball Pitcher | 0.4839 (0.3065 to 0.6563) | 0.2262 (0.1519 to 0.3092) | 0.0193 | 0.1035 | 0.2306 | 14/45 |

Multi-Feature Temporal AUC range: **0.3342 to 0.5400**

### Leave-One-Athlete-Out Cross-Validation (post-warm-up days 7-111: train on 3 athletes, test on unseen 4th)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.6694 (0.5346 to 0.7965) | 0.1593 (0.1168 to 0.2053) | 0.1564 | 0.0733 | 0.1889 | 26/105 |
| Soccer Midfielder | 0.5622 (0.4207 to 0.7075) | 0.1359 (0.0945 to 0.1808) | 0.0274 | 0.0362 | 0.1397 | 17/105 |
| Track 800m Sprinter | 0.4015 (0.2528 to 0.5635) | 0.1511 (0.1069 to 0.1976) | -0.0098 | 0.0690 | 0.1497 | 19/105 |
| Baseball Pitcher | 0.5453 (0.4091 to 0.6677) | 0.1887 (0.1388 to 0.2432) | 0.0010 | 0.0723 | 0.1889 | 26/105 |

ACWR-Only LOAO AUC range: **0.4015 to 0.6694**

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | Causal BSS | ECE | Causal Ref Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.6816 (0.5435 to 0.8141) | 0.1826 (0.1344 to 0.2324) | 0.0334 | 0.0703 | 0.1889 | 26/105 |
| Soccer Midfielder | 0.6858 (0.5565 to 0.7978) | 0.1356 (0.0975 to 0.1778) | 0.0293 | 0.0530 | 0.1397 | 17/105 |
| Track 800m Sprinter | 0.4119 (0.2547 to 0.5728) | 0.1535 (0.1032 to 0.2071) | -0.0256 | 0.0607 | 0.1497 | 19/105 |
| Baseball Pitcher | 0.5234 (0.3796 to 0.6547) | 0.1884 (0.1404 to 0.2401) | 0.0025 | 0.0587 | 0.1889 | 26/105 |

Multi-Feature LOAO AUC range: **0.4119 to 0.6858**

**Causal BSS & Late-Season Regime Note:** Brier Skill Score is computed strictly against the causal training-set prevalence reference `p_train` (`BS_ref = mean((p_train - testY)^2)` excluding hard-coded zero-injury warm-up days 0-6) rather than an oracle future test-set base rate. Held-out days 67-111 deliberately span late-season ending regimes (tournament crunches and post-season shutdowns), so base-rate shift and small event counts naturally produce modest or negative BSS and wide bootstrap CIs.

Low-confidence warnings are displayed when positive events fall below 10 or CI width exceeds 0.25.

### Feature Ablation Study (deterministic, 4 variants)

To diagnose exactly which feature helps or hurts on each validation split, LoadPulse computes a deterministic 4-variant ablation study live in the Validation panel. Both validation strategies are evaluated for each variant:

| Feature Set | Temporal AUC (mean) | Temporal Brier (mean) | LOAO AUC (mean) | LOAO Brier (mean) |
|---|---|---|---|---|
| ACWR-only `[1, x, x^2]` | **0.6352** | **0.1870** | 0.5446 | **0.1588** |
| ACWR + fatigue `[1, x, x^2, fatigue14-1]` | 0.4044 | 0.1915 | 0.5282 | 0.1648 |
| ACWR + monotony `[1, x, x^2, max(0, monotony7-1.5)]` | 0.4657 | 0.1931 | 0.5742 | 0.1651 |
| Full multi-feature `[1, x, x^2, fatigue14-1, max(0, monotony7-1.5)]` | 0.4421 | 0.1950 | **0.5757** | 0.1650 |

**Measured result (not hypothesis):** The ablation isolates the cause of the multi-feature model's temporal underperformance. Adding **causal 14-day fatigue alone drops temporal mean AUC from 0.6352 to 0.4044** (the largest single-feature regression) and also slightly hurts LOAO (0.5446 to 0.5282), making fatigue a net negative on both splits. Adding **Foster (1998) monotony alone drops temporal mean AUC to 0.4657** but **lifts LOAO mean AUC to 0.5742** (above ACWR-only's 0.5446). The full model's LOAO advantage (0.5757 vs 0.5446) is therefore entirely attributable to monotony, while its temporal deficit (0.4421 vs 0.6352) is driven by both extra features, with fatigue the worse offender. In short: monotony helps cross-athlete generalization but hurts within-season temporal forecasting; fatigue hurts both. This empirical decomposition replaces the earlier unverified overfitting hypothesis and directly operationalizes Impellizzeri et al. (2020)'s critique without overclaiming synthetic performance.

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

This project was developed by a solo developer with AI coding assistants. The analytics engine, UI, test suite, and documentation were authored collaboratively with AI tools under continuous human direction and review. An automated suite of 597 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated content is presented as human-original work in competition materials.

## License

MIT. See [LICENSE](LICENSE) file.

## Disclaimer

Synthetic data for demonstration purposes only. Not medical advice. Consult a qualified sports scientist before making real athlete training decisions.
