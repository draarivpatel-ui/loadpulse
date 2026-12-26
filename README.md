# LoadPulse

Athlete Workload, EWMA ACWR and Banister Fitness-Fatigue Injury-Risk Workbench

Built for the **AQX Sports Analytics Data Bowl 5.0**.

- **Live app:** https://aariv.xyz/loadpulse/
- **Demo video:** https://youtu.be/q8RRN8pwp84
- **Repository:** https://github.com/draarivpatel-ui/loadpulse
- **Competition:** https://aqxanalyticsfive.devpost.com/

## What It Does

LoadPulse is a zero-backend, offline-first static web app that puts four sports-science analytics engines in the browser:

1. **EWMA and Rolling ACWR** (Acute:Chronic Workload Ratio). Computes the Williams et al. 2017 exponentially weighted moving average ACWR (acute lambda = 2/(7+1) = 0.25, chronic lambda = 2/(28+1) approximately 0.069) alongside coupled and uncoupled rolling 7:28 formulations. A dedicated zero-centered coupling-bias chart shows how the coupled ratio understates load spikes (negative bias) because the acute window inflates its own denominator.

2. **Banister Impulse-Response Model.** Separates training load into Fitness (tau = 42 days, k1 = 1.0) and Fatigue (tau = 7 days, k2 = 2.0). Daily Readiness = 50 + Fitness - Fatigue. Shows the supercompensation curve that peaks after a taper.

3. **Dual Injury-Risk Models with Dual Validation.** Compares two deterministic L2-regularized logistic models side by side:
   - **ACWR-Only Baseline**: `[1, acwr - 1, (acwr - 1)^2]`.
   - **Multi-Feature Workload Logistic Model**: strictly causal observable daily-load features `[1, acwr - 1, (acwr - 1)^2, causalFatigue14 - 1, max(0, causalMonotony7 - 1.5)]`, combining EWMA ACWR, causal 14-day cumulative fatigue EWMA (normalized by expanding causal mean over days 0..d, zero future leakage), and causal trailing 7-day Foster (1998) Training Monotony (`mean / SD`).
   
   Two complementary validation strategies fit strictly on training splits and report honest out-of-sample metrics side by side:
   - **Temporal Held-Out Validation**: trains on the earliest 60% of days (days 0-66), tests on the strictly future 40% (days 67-111). Zero future leakage, matching time-ordered validation best practices.
   - **Leave-One-Athlete-Out Cross-Validation (LOAO-CV)**: trains on 3 athletes, tests on the completely unseen 4th. Tests true cross-athlete generalization.
   
   Both report **95% bootstrap confidence intervals** (1000 seeded iterations, skipping single-class AUC resamples to avoid artificial 0.5 bias) for AUC and Brier score, with automatic **low-confidence warnings** when positive injury events fall below 10 or CI width exceeds 0.25. Additional metrics include precision/recall/F1 at configurable alert thresholds (0.10, 0.20, 0.30), ROC curve, and 10-bin calibration plot. Four deterministic synthetic multi-sport seasons provide a reproducible demonstration benchmark whose hazard incorporates non-quadratic ACWR thresholds, causal 14-day cumulative fatigue, causal 7-day Foster (1998) training monotony, seeded sleep/recovery variability, and a 7-day warm-up. Custom CSV upload supports both raw load and sRPE (duration x RPE) input modes.

4. **7-Day Load Taper Planner with Safe Daily Load Ceiling.** An interactive "What-If Next 7 Days" planner. Adjust any daily load and watch projected ACWR update in real time. Auto-Suggest Taper binary-searches daily loads to steer a red-zone athlete back into the 0.8 to 1.3 sweet spot while preserving at least 85% of current fitness. Daily load changes are capped at 35% day-over-day for smooth, realistic ramps, and monotonic load reduction applies while the current projected day remains above the 1.5 danger threshold so red-zone tapers settle inside the sweet spot instead of overshooting into undertraining. Every plan is validated against hard danger caps. The **Safe Daily Load Ceiling (AU)** prescribes the maximum daily load for each of the next 7 days that keeps model-predicted injury risk at or below a 20% target threshold, with an upper 95% bootstrap CI on the risk estimate. Ceiling values are included in CSV and JSON exports.

5. **Head-to-Head Athlete Comparison.** A dedicated "Compare Athletes" tab lets coaches pick any two roster athletes (including uploaded CSV athletes) and immediately see: an overlaid dual-athlete SVG trajectory chart (ACWR solid lines + calibrated risk dashed lines), a metric delta table (ACWR, Foster Monotony, Training Strain, Banister Readiness, Calibrated Risk %, Close-Call flag), and a plain-language "Priority Action" sentence explaining which athlete needs load reduction first and why.

6. **Publication-Grade Reliability Diagram.** A crisp responsive SVG reliability diagram in the Model Validation panel plots predicted risk vs empirical injury rate for both the ACWR-Only and Multi-Feature models against the perfect-calibration diagonal (y = x), with bin count labels and interactive tooltips. **Brier Skill Score (BSS = 1 - Brier/climatologyBrier)** and **Expected Calibration Error (ECE)** are computed on strictly causal temporal holdout and LOAO-CV predictions for both models and displayed in the comparison table and stat cards.

A 6-step guided judge demo walks through every feature, opening on the red-zone basketball guard for immediate danger-zone detection.

## Technical Highlights

- **Zero external runtime dependencies.** No CDNs, no external fonts, no analytics, no tracking. Every asset is same-origin.
- **Offline-first.** A service worker (`sw.js`) caches all assets on first visit. The app works fully offline after that. Cache cleanup is scoped to the `loadpulse-` prefix only.
- **Pure deterministic engine.** All computation is deterministic JavaScript with zero external dependencies. Same inputs always produce same outputs.
- **Interactive SVG charts.** Hand-rolled SVG with hover tooltips: ACWR danger-zone band chart, zero-centered coupling-bias difference chart, Fitness-Fatigue-Readiness dual curve, ROC curve, calibration plot, publication-grade dual-model reliability diagram, head-to-head overlaid trajectory chart, roster risk matrix, and optimizer projection chart.
- **Light and dark theme.** CSS custom properties with system preference detection and localStorage persistence.
- **Responsive.** Zero horizontal overflow at 390px (mobile) and 1280px (desktop).
- **CSV and JSON export.** Download full analysis reports for offline review.
- **Custom CSV upload.** Drag and drop or file picker. Parses `date,load,injury,notes` format or sRPE mode `date,duration_min,rpe,injury,notes` (load = duration x RPE, Foster method) with full edge-case handling (quoted fields, embedded commas, CRLF, invalid rows). The downloadable template contains 35 days of sample data and passes the upload validator on round-trip.
- **Side-by-side athlete comparison.** Roster table shows all athletes with current ACWR, coupling bias, ACWR-Only vs. Multi-Feature temporal and LOAO AUC (95% CI) with Brier vs. base-rate Brier, and recommended action.
- **Head-to-head comparison mode.** Pick any two athletes for an overlaid trajectory chart, metric delta table, and plain-language priority action sentence.
- **Brier Skill Score and ECE.** Every validation split reports BSS (vs climatology) and ECE alongside AUC and Brier, with a dual-model reliability diagram for visual calibration assessment.
- **Safe Daily Load Ceiling.** The taper planner prescribes explicit maximum daily loads (AU) for the next 7 days that keep predicted injury risk below a 20% target, with upper 95% bootstrap CI shown and included in exports.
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
│   └── styles.css             # Light/dark editorial theme
├── js/
│   ├── main.js                # App controller
│   ├── engine/
│   │   ├── ewma.js            # EWMA and rolling ACWR
│   │   ├── banister.js        # Fitness-Fatigue model
│   │   ├── injury-risk.js     # Logistic risk + calibration + fitting
│   │   ├── datasets.js        # 4 synthetic seasons (seeded PRNG)
│   │   ├── csv.js             # CSV parser and formatter
│   │   ├── optimizer.js       # Tapering optimizer + safe load ceiling
│   │   └── compare.js         # Head-to-head athlete comparison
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
│   ├── csv.test.js
│   ├── optimizer.test.js
│   ├── datasets.test.js
│   └── compare.test.js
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
npm test        # Run 463 deterministic unit tests (node --test)
npm run check   # Syntax + zero external URLs + .nojekyll validation
```

**Verified test count: 463 tests, 463 passed, 0 failed.**

Tests cover:
- EWMA recurrence relation and decay constants
- Coupled vs uncoupled ACWR math and coupling bias direction
- Banister impulse response and steady-state convergence
- Foster (1998) Training Monotony (`mean / SD` over causal trailing 7-day window: uniform loads -> high monotony, varied hard/easy loads -> low monotony)
- Causal 14-day fatigue EWMA and strict zero-future-leakage regression tests (perturbing days 67-111 leaves days 0-66 `fatigueEWMA`, `weeklyMonotony`, and injury labels bit-identical)
- ACWR-only baseline and multi-feature workload logistic regression fitting (L2-regularized gradient descent)
- Chronological temporal train/test split with zero future leakage
- Leave-One-Athlete-Out Cross-Validation (LOAO-CV) for both models
- Deterministic bootstrap 95% confidence intervals (skipping single-class AUC resamples) with low-confidence flags
- Held-out evaluation with base-rate Brier baseline comparison
- ROC-AUC and Brier score exact values
- Publication-grade calibration curve (`computeCalibrationCurve`) with bin edges, counts, and ECE
- Brier Skill Score (`brierSkillScore = 1 - brier/climatologyBrier`) exact values and edge cases
- Expected Calibration Error (`expectedCalibrationError`) bounded in [0, 1] with perfect-calibration zero
- BSS/ECE integration in temporal held-out and LOAO-CV results for both models
- CSV parser edge cases (quoted fields, embedded commas, CRLF, invalid rows)
- sRPE CSV mode (duration_min x rpe = load, Foster method)
- CSV template round-trip (35 rows, passes upload validator)
- Tapering optimizer constraints (floor, cap, target ACWR, fitness preservation, smooth daily ramps, projected-day danger-zone clamp without overshoot, non-degenerate close-call detection)
- Safe Daily Load Ceiling (`computeSafeDailyLoadCeiling`): binary-search ceilings, risk target compliance, upper 95% bootstrap CI, floor/cap respect, determinism, both model types
- Head-to-head comparison (`computeHeadToHead`): metric deltas, priority action sentence, zone classification, determinism
- Synthetic dataset determinism and ending-zone differentiation (red-zone, sweet-spot, undertrained, caution)

## Validated Model Performance

Exact, unmanipulated per-athlete metrics computed from the deterministic engine (seeded, reproducible) for both the **ACWR-Only Baseline** (`[1, acwr-1, (acwr-1)^2]`) and the **Multi-Feature Workload Logistic Model** (`[1, acwr-1, (acwr-1)^2, causalFatigue14-1, max(0, causalMonotony7-1.5)]`):

### Temporal Held-Out Validation (train days 0-66, test days 67-111)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | BSS | ECE | Baseline Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.8456 (0.6875 to 0.9712) | 0.2306 (0.1438 to 0.3160) | -0.0760 | 0.1426 | 0.2143 | 14/45 |
| Soccer Midfielder | 0.5950 (0.2700 to 0.8409) | 0.1016 (0.0419 to 0.1761) | -0.0285 | 0.0532 | 0.0988 | 5/45 |
| Track 800m Sprinter | 0.6043 (0.4101 to 0.8083) | 0.1898 (0.1159 to 0.2774) | -0.0278 | 0.0761 | 0.1847 | 11/45 |
| Baseball Pitcher | 0.4585 (0.2727 to 0.6481) | 0.2359 (0.1465 to 0.3256) | -0.1008 | 0.1467 | 0.2143 | 14/45 |

ACWR-Only Temporal AUC range: **0.4585 to 0.8456**

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | BSS | ECE | Baseline Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.4516 (0.2740 to 0.6544) | 0.2421 (0.1505 to 0.3368) | -0.1298 | 0.1560 | 0.2143 | 14/45 |
| Soccer Midfielder | 0.5400 (0.2619 to 0.7622) | 0.1108 (0.0599 to 0.1759) | -0.1221 | 0.0842 | 0.0988 | 5/45 |
| Track 800m Sprinter | 0.3369 (0.1457 to 0.5441) | 0.2062 (0.1177 to 0.3084) | -0.1163 | 0.1286 | 0.1847 | 11/45 |
| Baseball Pitcher | 0.4816 (0.3081 to 0.6587) | 0.2286 (0.1529 to 0.3140) | -0.0664 | 0.1114 | 0.2143 | 14/45 |

Multi-Feature Temporal AUC range: **0.3369 to 0.5400**

### Leave-One-Athlete-Out Cross-Validation (train on 3 athletes, test on unseen 4th)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | BSS | ECE | Baseline Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.6547 (0.5155 to 0.7995) | 0.1530 (0.1144 to 0.1968) | 0.1419 | 0.0478 | 0.1783 | 26/112 |
| Soccer Midfielder | 0.5523 (0.4066 to 0.7051) | 0.1289 (0.0905 to 0.1685) | -0.0009 | 0.0421 | 0.1287 | 17/112 |
| Track 800m Sprinter | 0.3939 (0.2299 to 0.5547) | 0.1434 (0.1000 to 0.1887) | -0.0180 | 0.0614 | 0.1409 | 19/112 |
| Baseball Pitcher | 0.5519 (0.4180 to 0.6753) | 0.1801 (0.1297 to 0.2297) | -0.0102 | 0.0688 | 0.1783 | 26/112 |

ACWR-Only LOAO AUC range: **0.3939 to 0.6547**

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | BSS | ECE | Baseline Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.6695 (0.5399 to 0.7808) | 0.1740 (0.1306 to 0.2251) | 0.0239 | 0.0692 | 0.1783 | 26/112 |
| Soccer Midfielder | 0.7115 (0.6031 to 0.8192) | 0.1274 (0.0915 to 0.1626) | 0.0107 | 0.0552 | 0.1287 | 17/112 |
| Track 800m Sprinter | 0.4188 (0.2507 to 0.5880) | 0.1463 (0.0957 to 0.2017) | -0.0384 | 0.0597 | 0.1409 | 19/112 |
| Baseball Pitcher | 0.5957 (0.4505 to 0.7159) | 0.1780 (0.1308 to 0.2260) | 0.0012 | 0.0507 | 0.1783 | 26/112 |

Multi-Feature LOAO AUC range: **0.4188 to 0.7115**

Low-confidence warnings are displayed when positive events fall below 10 or CI width exceeds 0.25. Notice the honest contrast: across full-season cross-athlete generalization (LOAO-CV), adding causal 14-day fatigue and Foster (1998) monotony lifts AUC on all four athletes (e.g., Soccer Midfielder from 0.5523 to 0.7115), yet on the short temporal split (days 0-66 before late-season tournament spikes or shutdowns), the extra parameters overfit early-season monotony/warm-up patterns and underperform the simpler ACWR baseline (including sub-0.50 AUCs and wide CIs). Comparing ACWR-only vs. multi-feature workload directly operationalizes Impellizzeri et al. (2020)'s critique without overclaiming synthetic performance.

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

This project was developed by a solo developer with AI assistance from Mistral Vibe (Mistral AI coding agent). The analytics engine, UI, test suite, and documentation were authored collaboratively with the AI agent under continuous human direction and review. An automated suite of 463 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated content is presented as human-original work in competition materials.

## License

MIT. See [LICENSE](LICENSE) file.

## Disclaimer

Synthetic data for demonstration purposes only. Not medical advice. Consult a qualified sports scientist before making real athlete training decisions.
