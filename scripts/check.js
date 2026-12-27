#!/usr/bin/env node
/**
 * LoadPulse Check Script
 * Validates: JS syntax, zero external runtime URLs, .nojekyll presence.
 * Run with: npm run check
 */

import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, extname, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

let errors = 0;
let warnings = 0;

function error(msg) {
  console.error(`  FAIL: ${msg}`);
  errors++;
}

function warn(msg) {
  console.warn(`  WARN: ${msg}`);
  warnings++;
}

function ok(msg) {
  console.log(`  ok: ${msg}`);
}

/* ---------- Collect all files ---------- */
function walk(dir, exts) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === '.git') continue;
      out.push(...walk(full, exts));
    } else if (exts.includes(extname(entry))) {
      out.push(full);
    }
  }
  return out;
}

/* ---------- Check 1: .nojekyll exists and is 0 bytes ---------- */
console.log('\n[1] .nojekyll check');
const nojekyllPath = join(ROOT, '.nojekyll');
if (!existsSync(nojekyllPath)) {
  error('.nojekyll file is missing');
} else {
  const stat = statSync(nojekyllPath);
  if (stat.size !== 0) {
    error(`.nojekyll must be 0 bytes, got ${stat.size}`);
  } else {
    ok('.nojekyll exists and is 0 bytes');
  }
}

/* ---------- Check 2: JS syntax via node --check ---------- */
console.log('\n[2] JS syntax check');
const jsFiles = walk(ROOT, ['.js']);
let syntaxOk = 0;
let syntaxFail = 0;

for (const file of jsFiles) {
  const rel = relative(ROOT, file);
  const content = readFileSync(file, 'utf-8');
  const isESM = content.includes('import ') || content.includes('export ');

  // Write to a temp .mjs file for ESM syntax checking
  const tmpFile = join(tmpdir(), `loadpulse-check-${process.pid}-${syntaxOk}-${syntaxFail}.mjs`);
  try {
    writeFileSync(tmpFile, content);
    execSync(`node --check "${tmpFile}"`, { stdio: 'pipe' });
    syntaxOk++;
  } catch (e) {
    const stderr = e.stderr ? e.stderr.toString() : e.message;
    error(`Syntax error in ${rel}: ${stderr.split('\n')[0]}`);
    syntaxFail++;
  } finally {
    try { unlinkSync(tmpFile); } catch { /* ignore */ }
  }
}
ok(`${syntaxOk}/${jsFiles.length} JS files passed syntax check`);

/* ---------- Check 3: Zero external runtime URLs ---------- */
console.log('\n[3] External URL scan');
const scanFiles = [
  ...walk(join(ROOT, 'js'), ['.js']),
  ...walk(join(ROOT, 'css'), ['.css']),
  join(ROOT, 'index.html'),
  join(ROOT, 'sw.js'),
].filter((f) => existsSync(f));

// Patterns that indicate actual external runtime dependencies.
// These look for URL-like patterns, not the word "CDN" in prose.
const EXTERNAL_PATTERNS = [
  { pattern: /https?:\/\/[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]/g, name: 'HTTP(S) URL' },
  { pattern: /src\s*=\s*["']https?:\/\/[a-zA-Z0-9]/gi, name: 'External script/src' },
  { pattern: /href\s*=\s*["']https?:\/\/[a-zA-Z0-9]/gi, name: 'External link/href' },
  { pattern: /@import\s+(?:url\()?['"]?https?:\/\/[a-zA-Z0-9]/gi, name: 'CSS @import from URL' },
  { pattern: /fetch\(\s*['"]https?:\/\/[a-zA-Z0-9]/gi, name: 'External fetch call' },
  { pattern: /import\s+.*from\s+['"]https?:\/\/[a-zA-Z0-9]/gi, name: 'External ES module import' },
  { pattern: /new\s+Worker\(\s*['"]https?:\/\/[a-zA-Z0-9]/gi, name: 'External worker' },
  { pattern: /XMLHttpRequest/u, name: 'XMLHttpRequest usage' },
];

// Allowed URL patterns (SVG/XML namespaces, doc references in comments, DOI citations)
const ALLOWED_URL_PREFIXES = [
  'http://www.w3.org/',
  'https://www.w3.org/',
  'http://localhost',
  'https://localhost',
  'http://127.0.0.1',
  'https://127.0.0.1',
  'https://doi.org/',
  'http://doi.org/',
  'http://creativecommons.org/',
  'https://creativecommons.org/',
  'https://spdx.org/',
  'http://spdx.org/',
  'https://licensebuttons.net/',
];

let urlIssues = 0;
for (const file of scanFiles) {
  const rel = relative(ROOT, file);
  const content = readFileSync(file, 'utf-8');
  const lines = content.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Skip pure comment lines (docs may reference URLs in prose)
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('<!--')) {
      continue;
    }

    for (const { pattern, name } of EXTERNAL_PATTERNS) {
      const matches = line.match(pattern);
      if (!matches) continue;

      const filtered = matches.filter((m) => {
        // Allow W3C namespace URLs (needed for SVG).
        // The regex may capture without trailing slash, so check both directions.
        for (const prefix of ALLOWED_URL_PREFIXES) {
          if (m.startsWith(prefix) || prefix.startsWith(m)) return false;
        }
        return true;
      });

      if (filtered.length > 0) {
        error(`${rel}:${i + 1}: ${name}: ${filtered.join(', ')}`);
        urlIssues++;
      }
    }
  }
}

if (urlIssues === 0) {
  ok(`Zero external runtime URLs across ${scanFiles.length} scanned files`);
}

/* ---------- Check 4: No /Users/ paths in source ---------- */
console.log('\n[4] Absolute path scan');
let pathIssues = 0;
for (const file of scanFiles) {
  const rel = relative(ROOT, file);
  const content = readFileSync(file, 'utf-8');
  if (content.includes('/Users/')) {
    error(`${rel}: contains /Users/ absolute path`);
    pathIssues++;
  }
}
if (pathIssues === 0) {
  ok('No /Users/ absolute paths in source files');
}

/* ---------- Check 5: Required files exist ---------- */
console.log('\n[5] Required files check');
const required = [
  'index.html',
  'package.json',
  'sw.js',
  'LICENSE',
  'css/styles.css',
  'js/main.js',
  'js/version.js',
  'js/engine/ewma.js',
  'js/engine/banister.js',
  'js/engine/injury-risk.js',
  'js/engine/ablation.js',
  'js/engine/datasets.js',
  'js/engine/csv.js',
  'js/engine/optimizer.js',
  'js/engine/compare.js',
  'js/engine/triage.js',
  'js/engine/plan-session.js',
  'js/taper.js',
  'js/rtp.js',
  'js/charts/charts.js',
  'js/charts/taper-chart.js',
  'js/charts/rtp-chart.js',
  'js/ui/theme.js',
  'js/ui/demo.js',
  'js/ui/export.js',
  'js/ui/share-link.js',
  'js/ui/print-sheet.js',
  'js/data/real-runners-summary.js',
  'js/data/multiseed-ablation.js',
  'js/data/wilson.js',
  'README.md',
  'DEVPOST_SUBMISSION_PACK.md',
];
for (const f of required) {
  if (existsSync(join(ROOT, f))) {
    ok(`${f} exists`);
  } else {
    error(`Missing required file: ${f}`);
  }
}

/* ---------- Summary ---------- */
console.log(`\n${'='.repeat(48)}`);
if (errors === 0) {
  console.log(`PASS: All checks passed${warnings > 0 ? ` (${warnings} warnings)` : ''}`);
  process.exit(0);
} else {
  console.error(`FAIL: ${errors} error(s), ${warnings} warning(s)`);
  process.exit(1);
}
