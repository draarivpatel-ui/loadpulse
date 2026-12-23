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

3. **Logistic Injury-Risk Model with Held-Out Calibration Validation.** A U-shaped logistic model maps ACWR to injury probability. The model is fitted via deterministic gradient descent with L2 regularization on a pooled multi-athlete training set (interleaved 60% split), then evaluated out-of-sample on the held-out 40%. Metrics include Brier score (with base-rate baseline comparison), ROC-AUC, precision/recall/F1 at configurable alert thresholds (0.10, 0.20, 0.30), ROC curve, and 10-bin calibration plot. Four deterministic synthetic multi-sport seasons (Varsity Basketball Guard, Soccer Midfielder, Track 800m Sprinter, Baseball Pitcher) provide Synthetic Physiological Benchmark Data. Custom CSV upload and template download let judges test their own athlete logs.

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
- **Custom CSV upload.** Drag and drop or file picker. Parses `date,load,injury,notes` format with full edge-case handling (quoted fields, embedded commas, CRLF, invalid rows). The downloadable template contains 35 days of sample data and passes the upload validator on round-trip.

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
npm test        # Run 328 deterministic unit tests (node --test)
npm run check   # Syntax + zero external URLs + .nojekyll validation
```

**Verified test count: 328 tests, 328 passed, 0 failed.**

Tests cover:
- EWMA recurrence relation and decay constants
- Coupled vs uncoupled ACWR math and coupling bias direction
- Banister impulse response and steady-state convergence
- Logistic regression fitting (gradient descent with L2 regularization)
- Held-out evaluation with base-rate Brier baseline comparison
- ROC-AUC and Brier score exact values
- CSV parser edge cases (quoted fields, embedded commas, CRLF, invalid rows)
- CSV template round-trip (35 rows, passes upload validator)
- Tapering optimizer constraints (floor, cap, target ACWR, fitness preservation, smooth daily ramps)
- Synthetic dataset determinism and ending-zone differentiation (red-zone, sweet-spot, undertrained, caution)

## Sports Science References

- Williams, S., et al. (2017). "Better way to determine the acute:chronic workload ratio?" *British Journal of Sports Medicine*. EWMA ACWR formulation with lambda = 2/(N+1).
- Banister, E. W., et al. (1975). "A systems model of training for athletic performance." *Australian Journal of Sports Medicine*. Impulse-response Fitness-Fatigue model.
- Gabbett, T. J. (2016). "The training-injury prevention paradox." *British Journal of Sports Medicine*. ACWR sweet spot (0.8 to 1.3) and danger zone (above 1.5).
- Hulin, B. T., et al. (2014). "Spikes in acute workload are associated with increased injury risk in elite cricket fast bowlers." *British Journal of Sports Medicine*. Coupled vs uncoupled rolling average formulations.

## AI-Assisted Development Disclosure

This project was developed by a solo developer with AI assistance from Mistral Vibe (Mistral AI coding agent). The analytics engine, UI, test suite, and documentation were authored collaboratively with the AI agent under continuous human direction and review. An automated suite of 328 deterministic unit tests verifies the mathematical correctness of every engine module. All synthetic data is generated by deterministic seeded algorithms written for this project. No AI-generated content is presented as human-original work in competition materials.

## License

MIT. See [LICENSE](LICENSE) file.

## Disclaimer

Synthetic data for demonstration purposes only. Not medical advice. Consult a qualified sports scientist before making real athlete training decisions.
