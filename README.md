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

3. **Logistic Injury-Risk Model with Dual Validation.** A U-shaped logistic model maps ACWR to injury probability, fitted via deterministic gradient descent with L2 regularization. Two complementary validation strategies report honest generalization metrics side by side:
   - **Temporal Held-Out Validation**: trains on the earliest 60% of days (days 0-66), tests on the strictly future 40% (days 67-111). Zero future leakage, matching time-ordered validation best practices.
   - **Leave-One-Athlete-Out Cross-Validation (LOAO-CV)**: trains on 3 athletes, tests on the completely unseen 4th. Tests true cross-athlete generalization.
   
   Both report **95% bootstrap confidence intervals** (1000 seeded iterations) for AUC and Brier score, with automatic **low-confidence warnings** when positive injury events fall below 10 or CI width exceeds 0.25. Additional metrics include precision/recall/F1 at configurable alert thresholds (0.10, 0.20, 0.30), ROC curve, and 10-bin calibration plot. Four deterministic synthetic multi-sport seasons provide reproducible benchmark data generated with a confounder-rich hazard model (non-quadratic ACWR thresholds, 14-day cumulative fatigue, weekly monotony, seeded sleep/recovery variability, 7-day warm-up). Custom CSV upload supports both raw load and sRPE (duration x RPE) input modes.

4. **7-Day Load Taper Planner.** An interactive "What-If Next 7 Days" planner. Adjust any daily load and watch projected ACWR update in real time. Auto-Suggest Taper binary-searches daily loads to steer a red-zone athlete back into the 0.8 to 1.3 sweet spot while preserving at least 85% of current fitness. Daily load changes are capped at 35% day-over-day for smooth, realistic ramps. Every plan is validated against hard danger caps.

A 6-step guided judge demo walks through every feature, opening on the red-zone basketball guard for immediate danger-zone detection.

## Technical Highlights

- **Zero external runtime dependencies.** No CDNs, no external fonts, no analytics, no tracking. Every asset is same-origin.
- **Offline-first.** A service worker (`sw.js`) caches all assets on first visit. The app works fully offline after that. Cache cleanup is scoped to the `loadpulse-` prefix only.
- **Pure deterministic engine.** All computation is deterministic JavaScript with zero external dependencies. Same inputs always produce same outputs.
- **Interactive SVG charts.** Hand-rolled SVG with hover tooltips: ACWR danger-zone band chart, zero-centered coupling-bias difference chart, Fitness-Fatigue-Readiness dual curve, ROC curve, calibration plot, roster risk matrix, and optimizer projection chart.
- **Light and dark theme.** CSS custom properties with system preference detection and localStorage persistence.
- **Responsive.** Zero horizontal overflow at 390px (mobile) and 1280px (desktop).
- **CSV and JSON export.** Download full analysis reports for offline review.
- **Custom CSV upload.** Drag and drop or file picker. Parses `date,load,injury,notes` format or sRPE mode `date,duration_min,rpe,injury,notes` (load = duration x RPE, Foster method) with full edge-case handling (quoted fields, embedded commas, CRLF, invalid rows). The downloadable template contains 35 days of sample data and passes the upload validator on round-trip.
- **Side-by-side athlete comparison.** Roster table shows all athletes with current ACWR, coupling bias, forecast risk, temporal AUC with 95% CI, LOAO AUC with 95% CI, and recommended action.
- **Close-call warnings.** The taper optimizer flags when alternative target schedules project overlapping ACWR ranges, signaling that final decisions require coach judgment.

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
│   │   └── optimizer.js       # Tapering optimizer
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
│   └── datasets.test.js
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
npm test        # Run 364 deterministic unit tests (node --test)
npm run check   # Syntax + zero external URLs + .nojekyll validation
```

**Verified test count: 364 tests, 364 passed, 0 failed.**

Tests cover:
- EWMA recurrence relation and decay constants
- Coupled vs uncoupled ACWR math and coupling bias direction
- Banister impulse response and steady-state convergence
- Logistic regression fitting (gradient descent with L2 regularization)
- Chronological temporal train/test split with zero future leakage
- Leave-One-Athlete-Out Cross-Validation (LOAO-CV)
- Deterministic bootstrap 95% confidence intervals with low-confidence flags
- Held-out evaluation with base-rate Brier baseline comparison
- ROC-AUC and Brier score exact values
- CSV parser edge cases (quoted fields, embedded commas, CRLF, invalid rows)
- sRPE CSV mode (duration_min x rpe = load, Foster method)
- CSV template round-trip (35 rows, passes upload validator)
- Tapering optimizer constraints (floor, cap, target ACWR, fitness preservation, smooth daily ramps)
- Synthetic dataset determinism and ending-zone differentiation (red-zone, sweet-spot, undertrained, caution)

## Validated Model Performance

Exact per-athlete metrics computed from the deterministic engine (seeded, reproducible):

### Temporal Held-Out Validation (train days 0-66, test days 67-111)

| Athlete | AUC (95% CI) | Brier (95% CI) | Baseline Brier | Events |
|---|---|---|---|---|
| Varsity Basketball Guard | 0.9144 (0.7941 to 0.9924) | 0.1769 (0.1029 to 0.2597) | 0.1847 | 11/45 |
| Soccer Midfielder | 0.6341 (0.2558 to 1.0000) | 0.0818 (0.0321 to 0.1480) | 0.0810 | 4/45 |
| Track 800m Sprinter | 0.4037 (0.1926 to 0.6010) | 0.2014 (0.1158 to 0.3021) | 0.1847 | 11/45 |
| Baseball Pitcher | 0.5771 (0.3872 to 0.7895) | 0.1800 (0.0985 to 0.2766) | 0.1728 | 10/45 |

Temporal AUC range: **0.4037 to 0.9144**

### Leave-One-Athlete-Out Cross-Validation

| Athlete | AUC (95% CI) | Brier (95% CI) | Baseline Brier | Events |
|---|---|---|---|---|
| Varsity Basketball Guard | 0.6414 (0.4693 to 0.7912) | 0.1402 (0.0968 to 0.1908) | 0.1578 | 22/112 |
| Soccer Midfielder | 0.6292 (0.4167 to 0.8196) | 0.0902 (0.0543 to 0.1305) | 0.0886 | 11/112 |
| Track 800m Sprinter | 0.4066 (0.2566 to 0.5573) | 0.1592 (0.1069 to 0.2178) | 0.1523 | 21/112 |
| Baseball Pitcher | 0.5146 (0.3511 to 0.6549) | 0.1281 (0.0834 to 0.1766) | 0.1287 | 17/112 |

LOAO AUC range: **0.4066 to 0.6414**

Low-confidence warnings are displayed when positive events fall below 10 or CI width exceeds 0.25. These honest metrics reflect the confounder-rich synthetic hazard model: the ACWR-only logistic model cannot capture cumulative fatigue, monotony, or sleep variability, so performance varies by athlete and ending pattern.

### Synthetic Data Limitation

The four preset seasons are **reproducible synthetic benchmark data** generated by deterministic seeded algorithms. They differ from real team medical logs in that real injuries depend on contact events, prior injury history, biomechanics, playing surface, and other factors not modeled here. The synthetic hazard model incorporates non-quadratic ACWR thresholds, 14-day cumulative fatigue, weekly training monotony, and seeded sleep/recovery variability to avoid circular validation, but it remains a simplification. Coaches and judges are invited to upload real CSVs (raw load or sRPE format) to test the engine against their own data.

## Sports Science References

- Williams, S., et al. (2017). "Better way to determine the acute:chronic workload ratio?" *British Journal of Sports Medicine*. EWMA ACWR formulation with lambda = 2/(N+1).
- Banister, E. W., et al. (1975). "A systems model of training for athletic performance." *Australian Journal of Sports Medicine*. Impulse-response Fitness-Fatigue model.
- Gabbett, T. J. (2016). "The training-injury prevention paradox." *British Journal of Sports Medicine*. ACWR sweet spot (0.8 to 1.3) and danger zone (above 1.5).
- Hulin, B. T., et al. (2014). "Spikes in acute workload are associated with increased injury risk in elite cricket fast bowlers." *British Journal of Sports Medicine*. Coupled vs uncoupled rolling average formulations.
- Impellizzeri, F. M., Tenan, M. S., Kempton, T., Novak, A., & Coutts, A. J. (2020). "Acute:Chronic Workload Ratio: Conceptual Issues and Fundamental Pitfalls." *International Journal of Sports Physiology and Performance*, 15(6), 907-913. Methodological critique of ACWR: the ratio lacks a strong theoretical construct, introduces mathematical coupling, and can produce misleading interpretations. LoadPulse addresses these pitfalls by showing coupled and uncoupled formulations side by side and by validating with temporal and cross-athlete held-out strategies rather than relying on in-sample fit.
- Foster, C., et al. (2001). "A new approach to monitoring exercise training." *Journal of Strength and Conditioning Research*. Session RPE (sRPE) method: load = duration x RPE.

## AI-Assisted Development Disclosure

This project was developed by a solo developer with AI assistance from Mistral Vibe (Mistral AI coding agent). The analytics engine, UI, test suite, and documentation were authored collaboratively with the AI agent under continuous human direction and review. An automated suite of 364 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated content is presented as human-original work in competition materials.

## License

MIT. See [LICENSE](LICENSE) file.

## Disclaimer

Synthetic data for demonstration purposes only. Not medical advice. Consult a qualified sports scientist before making real athlete training decisions.
