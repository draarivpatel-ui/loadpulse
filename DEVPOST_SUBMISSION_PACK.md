# LoadPulse: Devpost Submission Pack

**Competition:** AQX Sports Analytics Data Bowl 5.0
**Project:** LoadPulse: Athlete Workload, EWMA ACWR and Banister Fitness-Fatigue Injury-Risk Workbench
**Live URL:** https://aariv.xyz/loadpulse/
**Demo Video:** https://youtu.be/q8RRN8pwp84
**Repo URL:** https://github.com/draarivpatel-ui/loadpulse
**Deadline:** January 5, 2027

---

## Short Tagline (60 chars)

Zero-backend athlete workload and injury-risk workbench

---

## Elevator Pitch (280 chars)

LoadPulse puts four sports-science engines in your browser: EWMA and rolling ACWR with coupling-bias visualization, Banister Fitness-Fatigue modeling, dual ACWR-only vs. causal multi-feature logistic injury-risk validation with temporal and LOAO-CV bootstrap CIs plus Brier Skill Score and ECE with a publication-grade reliability diagram, a 7-day taper optimizer with Safe Daily Load Ceiling prescription, and head-to-head athlete comparison. Zero backend, zero CDN, fully offline. 463 unit tests verify every formula.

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
- **Deterministic fitting**: batch gradient descent with L2 regularization fitted strictly on training splits (days 0-66 for Temporal Held-Out; 3 training athletes for LOAO-CV).
- **Temporal Held-Out Validation**: trains on the earliest 60% of days (days 0-66), tests on the strictly future 40% (days 67-111). Zero future leakage, matching time-ordered validation best practices.
- **Leave-One-Athlete-Out Cross-Validation (LOAO-CV)**: trains on 3 athletes, tests on the completely unseen 4th. Tests true cross-athlete generalization.
- **95% Bootstrap Confidence Intervals**: 1000 seeded bootstrap iterations (skipping single-class AUC resamples to avoid artificial 0.5 bias) for both AUC and Brier score, displayed alongside point estimates for both models.
- **Low-Confidence Warnings**: automatic badges when positive injury events fall below 10 or CI width exceeds 0.25, honestly flagging unreliable metrics.
- **Brier score** with base-rate baseline comparison: model is only marked green when it beats the baseline.
- **Precision/Recall/F1** at configurable thresholds (0.10 sensitive, 0.20 balanced, 0.30 specific).
- **Calibration plot**: 10-bin reliability diagram comparing predicted vs observed frequency.
- **Publication-grade reliability diagram**: dual-model SVG comparing ACWR-Only vs Multi-Feature calibration curves against the perfect-calibration diagonal, with bin count labels and interactive tooltips.
- **Brier Skill Score (BSS)**: `BSS = 1 - Brier/climatologyBrier` computed on every validation split for both models. Positive BSS means the model beats climatology.
- **Expected Calibration Error (ECE)**: weighted average of |predicted - observed| across 10 bins, computed on every validation split for both models.
- **Four deterministic synthetic benchmark seasons**: Varsity Basketball Guard (ends in danger zone, ACWR > 1.5), Soccer Midfielder (sweet spot), Track 800m Sprinter (undertrained), Baseball Pitcher (caution). Each is 112 days with sport-specific weekly patterns, game-day spikes, and injury labels generated from a hazard model with non-quadratic ACWR thresholds, causal 14-day cumulative fatigue, causal 7-day Foster (1998) training monotony, unobserved sleep/recovery variability, and a 7-day warm-up. Synthetic seasons are a reproducible demonstration benchmark; real-world predictive validity requires uploading real team medical CSVs.
- **Custom CSV upload**: judges can upload their own athlete logs in raw load format (date,load,injury,notes) or sRPE format (date,duration_min,rpe,injury,notes, load = duration x RPE per Foster method). Template download includes 35 days of sample data and passes the upload validator on round-trip.

### 4. 7-Day Load Taper Planner

- Interactive "What-If Next 7 Days" planner with editable daily loads
- Real-time ACWR projection as loads change
- **Auto-Suggest Taper**: binary-searches optimal daily loads to steer a red-zone athlete back into the 0.8 to 1.3 sweet spot (e.g., Varsity Basketball Guard tapers from 1.5233 to Day-7 ACWR 1.2328 in the sweet spot without overshooting into undertraining)
- **Smooth daily ramps**: day-over-day load changes capped at 35% to prevent jarring jumps
- **Projected-day danger-zone monotonic reduction**: while the current projected day's ACWR exceeds 1.5, the plan never increases load day-over-day; once projected ACWR re-enters safe bounds, load stabilizes inside the sweet spot
- **Non-degenerate close-call warnings**: flags borderline athletes within +/-0.05 of the 0.80 or 1.30 sweet-spot decision thresholds (e.g., Baseball Pitcher at 1.3071) while staying silent for clearly red-zone or clearly safe athletes
- **Zero-load trap fix**: after a full rest week, the rebuild starts from a sensible non-zero base load
- Targets the middle of the sweet spot when out of range, maintains current ACWR when in range
- Enforces minimum load floor (30% of recent average) to prevent fitness decay
- Validates every plan against hard danger caps (ACWR above 1.5)
- Fitness preservation check: confirms at least 85% of current fitness is retained
- **Safe Daily Load Ceiling (AU)**: binary-searches the maximum daily load for each of the next 7 days that keeps model-predicted injury risk at or below a 20% target threshold, with upper 95% bootstrap CI shown. Included in CSV and JSON exports.

### 5. Head-to-Head Athlete Comparison

- Dedicated "Compare Athletes" tab with two athlete selectors (includes uploaded CSV athletes)
- **Overlaid dual-athlete SVG trajectory chart**: ACWR (solid lines, left axis) and calibrated risk (dashed lines, right axis) for both athletes across the full season
- **Metric delta table**: ACWR, Foster Monotony, Training Strain, Banister Readiness, Calibrated Risk %, Close-Call flag with side-by-side values and deltas
- **Plain-language Priority Action sentence**: explains which athlete needs load reduction first and why, based on zone severity, calibrated risk, and close-call status

### 6. Guided Judge Demo

### 6. Guided Judge Demo

A 6-step interactive walkthrough covers: (1) welcome and offline architecture, (2) EWMA vs rolling ACWR with coupling bias, (3) Banister Fitness-Fatigue model, (4) injury-risk validation metrics, (5) tapering optimizer, (6) data upload and export. Each step can deep-link to the relevant tab. The demo opens on the red-zone basketball guard for immediate danger-zone detection.

---

## Technical Architecture

| Layer | Technology | Notes |
|---|---|---|
| Frontend | Vanilla JS (ES modules) | Zero frameworks, zero build step |
| Charts | Hand-rolled SVG | Interactive tooltips, responsive viewBox |
| Styling | CSS custom properties | Light/dark theme, system preference detection |
| Offline | Service worker (cache-first) | All 15 assets cached; cleanup scoped to loadpulse- prefix |
| Tests | node:test (built-in) | 463 deterministic unit tests |
| Checks | Custom Node script | Syntax, zero external URLs, .nojekyll |
| Hosting | GitHub Pages / static | .nojekyll for zero-config deployment |

### Zero External Runtime URLs

Verified by `npm run check`: no CDNs, no external fonts, no analytics, no tracking pixels, no third-party APIs. The only URLs in the codebase are W3C XML namespace identifiers (required for SVG) and documentation links in comments.

### Determinism

All computation is pure deterministic JavaScript. The synthetic data generator uses a seeded mulberry32 PRNG. The logistic regression uses deterministic batch gradient descent. Same inputs always produce byte-identical outputs. This makes every result reproducible and every test reliable.

---

## Testing

**Verified test count: 463 tests, 463 passed, 0 failed, 0 skipped.**

```bash
npm test        # node --test tests/
npm run check   # syntax + zero external URLs + .nojekyll
```

### Test Coverage by Module

| Module | Tests | What Is Verified |
|---|---|---|
| ewma.js | 46 | Decay constants, recurrence relation, coupled vs uncoupled math, coupling bias direction, zone classification boundaries |
| banister.js | 33 | Impulse response decay rates, steady-state convergence, readiness formula, taper supercompensation, normalization |
| injury-risk.js | 162 | Sigmoid properties, U-shaped risk curve, ACWR-only and multi-feature logistic regression fitting (gradient descent + L2), chronological temporal split with zero future leakage, LOAO-CV for both models, deterministic bootstrap 95% CIs (skipping single-class AUC resamples) with low-confidence flags, held-out evaluation, base-rate Brier baseline, exact Brier scores, exact ROC-AUC values, precision/recall at thresholds, calibration bins, publication-grade calibration curve with bin edges and ECE, Brier Skill Score exact values and edge cases, Expected Calibration Error bounded in [0,1], BSS/ECE integration in temporal and LOAO results for both models |
| csv.js | 67 | Quoted fields, embedded commas, escaped quotes, CRLF/CR line endings, invalid rows, round-trip integrity, 35-row template validity, upload validator round-trip, sRPE mode (duration_min x rpe) |
| optimizer.js | 79 | Projection accuracy, taper constraints (floor, cap, target), smooth daily ramp caps, projected-day danger-zone monotonic reduction without undertraining overshoot, Varsity Basketball Guard sweet-spot taper, non-degenerate close-call detection, zero-load trap fix, plan validation, determinism, fitness preservation, Safe Daily Load Ceiling (binary-search ceilings, risk target compliance, upper 95% bootstrap CI, floor/cap respect, determinism, both model types) |
| datasets.js | 62 | PRNG determinism, uniform distribution, profile integrity, season generation, date consecutiveness, injury label validity, 7-day warm-up period, Foster (1998) causal monotony (`mean / SD`), causal 14-day fatigue EWMA, zero-future-leakage causality regression across days 67-111, ending-zone differentiation (red-zone > 1.5, sweet-spot 0.8-1.3, undertrained < 0.8, caution 1.3-1.5) |
| compare.js | 14 | Head-to-head metric deltas (ACWR, monotony, strain, readiness, calibrated risk), priority action sentence generation, zone classification, close-call flags, determinism, red-zone priority detection |

---

## AI-Assisted Development Disclosure

This project was developed by a solo developer with AI assistance from Mistral Vibe (Mistral AI coding agent). The analytics engine, user interface, test suite, and documentation were authored collaboratively with the AI agent under continuous human direction and review. An automated suite of 463 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated text, images, or code is presented as human-original work.

---

## What Makes LoadPulse Different

1. **Coupling bias made visible.** Most ACWR tools hide the mathematical coupling problem. LoadPulse shows coupled and uncoupled side by side with a dedicated zero-centered bias chart, educating coaches about why the choice of formula matters.

2. **Dual validation with uncertainty quantification and calibration metrics, not just discrimination.** The injury-risk module validates with two complementary strategies: temporal held-out (train on past, test on strictly future days with zero leakage) and Leave-One-Athlete-Out CV (train on 3 athletes, test on the unseen 4th). Both report 95% bootstrap confidence intervals, Brier Skill Score vs climatology, Expected Calibration Error, and automatic low-confidence warnings for small samples. A publication-grade dual-model reliability diagram makes calibration visually inspectable. A model that ranks well but predicts poorly calibrated probabilities, or that cannot generalize to unseen athletes, is dangerous in practice.

3. **Optimizer with constraints and explicit safe ceilings, not just alerts.** The tapering optimizer does not just warn about red-zone athletes. It computes actionable daily load targets that respect fitness preservation floors, hard safety caps, and smooth day-over-day ramp limits. The Safe Daily Load Ceiling prescribes the exact maximum AU per day for the next 7 days that keeps predicted injury risk below a 20% target, with upper 95% bootstrap CI.

4. **Head-to-head comparison for coach decision support.** Pick any two athletes and immediately see overlaid ACWR and calibrated risk trajectories, a metric delta table, and a plain-language priority action sentence explaining which athlete needs load reduction first and why.

5. **Judges can bring their own data.** CSV upload and template download mean any judge can test the engine with real athlete logs from their own program. The 35-day template passes the upload validator on round-trip.

6. **Truly zero backend.** Not "serverless" or "JAMstack." Zero server. Zero external requests. The service worker makes it work on an airplane with no WiFi, and cache cleanup is scoped to the loadpulse- prefix so it never interferes with other apps on the same domain.

---

## Validated Model Performance

Exact, unmanipulated per-athlete metrics (deterministic, reproducible) comparing the **ACWR-Only Baseline** (`[1, acwr-1, (acwr-1)^2]`) against the **Multi-Feature Workload Logistic Model** (`[1, acwr-1, (acwr-1)^2, causalFatigue14-1, max(0, causalMonotony7-1.5)]`):

### Temporal Held-Out (train days 0-66, test days 67-111)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | BSS | ECE | Baseline Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.8456 (0.6875 to 0.9712) | 0.2306 (0.1438 to 0.3160) | -0.0760 | 0.1426 | 0.2143 | 14/45 |
| Soccer Midfielder | 0.5950 (0.2700 to 0.8409) | 0.1016 (0.0419 to 0.1761) | -0.0285 | 0.0532 | 0.0988 | 5/45 |
| Track 800m Sprinter | 0.6043 (0.4101 to 0.8083) | 0.1898 (0.1159 to 0.2774) | -0.0278 | 0.0761 | 0.1847 | 11/45 |
| Baseball Pitcher | 0.4585 (0.2727 to 0.6481) | 0.2359 (0.1465 to 0.3256) | -0.1008 | 0.1467 | 0.2143 | 14/45 |

ACWR-Only Temporal AUC range: 0.4585 to 0.8456

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | BSS | ECE | Baseline Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.4516 (0.2740 to 0.6544) | 0.2421 (0.1505 to 0.3368) | -0.1298 | 0.1560 | 0.2143 | 14/45 |
| Soccer Midfielder | 0.5400 (0.2619 to 0.7622) | 0.1108 (0.0599 to 0.1759) | -0.1221 | 0.0842 | 0.0988 | 5/45 |
| Track 800m Sprinter | 0.3369 (0.1457 to 0.5441) | 0.2062 (0.1177 to 0.3084) | -0.1163 | 0.1286 | 0.1847 | 11/45 |
| Baseball Pitcher | 0.4816 (0.3081 to 0.6587) | 0.2286 (0.1529 to 0.3140) | -0.0664 | 0.1114 | 0.2143 | 14/45 |

Multi-Feature Temporal AUC range: 0.3369 to 0.5400

### Leave-One-Athlete-Out CV (train on 3 athletes, test on unseen 4th)

#### ACWR-Only Baseline

| Athlete | AUC (95% CI) | Brier (95% CI) | BSS | ECE | Baseline Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.6547 (0.5155 to 0.7995) | 0.1530 (0.1144 to 0.1968) | 0.1419 | 0.0478 | 0.1783 | 26/112 |
| Soccer Midfielder | 0.5523 (0.4066 to 0.7051) | 0.1289 (0.0905 to 0.1685) | -0.0009 | 0.0421 | 0.1287 | 17/112 |
| Track 800m Sprinter | 0.3939 (0.2299 to 0.5547) | 0.1434 (0.1000 to 0.1887) | -0.0180 | 0.0614 | 0.1409 | 19/112 |
| Baseball Pitcher | 0.5519 (0.4180 to 0.6753) | 0.1801 (0.1297 to 0.2297) | -0.0102 | 0.0688 | 0.1783 | 26/112 |

ACWR-Only LOAO AUC range: 0.3939 to 0.6547

#### Multi-Feature Workload Logistic Model

| Athlete | AUC (95% CI) | Brier (95% CI) | BSS | ECE | Baseline Brier | Events |
|---|---|---|---|---|---|---|
| Varsity Basketball Guard | 0.6695 (0.5399 to 0.7808) | 0.1740 (0.1306 to 0.2251) | 0.0239 | 0.0692 | 0.1783 | 26/112 |
| Soccer Midfielder | 0.7115 (0.6031 to 0.8192) | 0.1274 (0.0915 to 0.1626) | 0.0107 | 0.0552 | 0.1287 | 17/112 |
| Track 800m Sprinter | 0.4188 (0.2507 to 0.5880) | 0.1463 (0.0957 to 0.2017) | -0.0384 | 0.0597 | 0.1409 | 19/112 |
| Baseball Pitcher | 0.5957 (0.4505 to 0.7159) | 0.1780 (0.1308 to 0.2260) | 0.0012 | 0.0507 | 0.1783 | 26/112 |

Multi-Feature LOAO AUC range: 0.4188 to 0.7115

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
- **Demo video:** https://youtu.be/q8RRN8pwp84
- **Source code:** https://github.com/draarivpatel-ui/loadpulse
- **Competition page:** https://aqxanalyticsfive.devpost.com/

---

## License

MIT. See [LICENSE](LICENSE) file.
