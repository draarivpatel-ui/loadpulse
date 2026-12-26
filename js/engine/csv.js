/**
 * CSV Parser and Formatter
 * Handles athlete workload log CSVs with edge-case handling.
 * Supports both raw load values and session RPE (sRPE) input mode
 * where load = duration_min * rpe (Foster et al. 2001).
 * Pure deterministic JS. Zero external dependencies.
 */

/**
 * Find a header key case-insensitively from a list of candidate names.
 * @param {string[]} headers
 * @param {string[]} candidates
 * @returns {string|undefined}
 */
function findHeader(headers, candidates) {
  for (const c of candidates) {
    const found = headers.find((h) => h.toLowerCase() === c.toLowerCase());
    if (found) return found;
  }
  return undefined;
}

/**
 * Parse a load, duration or RPE cell. Loads are physical quantities, so NaN,
 * Infinity (including overflow such as 1e999) and negatives are all invalid.
 * @param {*} raw
 * @returns {number|null} finite value >= 0, or null
 */
function parseQuantity(raw) {
  // Validate the entire cell before stripping thousands separators.
  const token = String(raw).trim();
  if (!/^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) return null;
  const v = Number(token.replaceAll(',', ''));
  // v >= 0 already excludes negatives; -0 passes and is correctly returned as -0 (== 0).
  return Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * Escape a string for safe insertion into HTML.
 * Prevents XSS when user-supplied CSV strings (dates, notes, athlete names)
 * flow into innerHTML sinks. Applied at HTML sinks, not on raw data arrays,
 * so CSV exports and analytics stay clean.
 * @param {*} s
 * @returns {string}
 */
export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

/**
 * Parse a CSV string into an array of objects.
 * Handles quoted fields, embedded commas, embedded newlines, and escaped quotes.
 *
 * Expected columns (two modes):
 *   Raw load mode:  date, load, (optional) injury, (optional) notes
 *   sRPE mode:      date, duration_min (or duration), rpe, (optional) injury, (optional) notes
 *                   load is computed as duration_min * rpe (Foster sRPE method)
 *
 * @param {string} text - raw CSV text
 * @returns {{headers: string[], rows: object[], errors: string[]}}
 */
export function parseCSV(text) {
  const errors = [];
  if (!text || typeof text !== 'string') {
    return { headers: [], rows: [], errors: ['Empty or invalid CSV input'] };
  }

  // Normalize line endings
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  // Parse a single line into fields, handling quotes
  function parseLine(line) {
    const fields = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < line.length && line[i + 1] === '"') {
            cur += '"';
            i++; // skip escaped quote
          } else {
            inQuotes = false;
          }
        } else {
          cur += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          fields.push(cur);
          cur = '';
        } else {
          cur += ch;
        }
      }
    }
    fields.push(cur);
    return fields;
  }

  // Find header line (first non-empty line)
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().length > 0) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) {
    return { headers: [], rows: [], errors: ['No header row found'] };
  }

  const headers = parseLine(lines[headerIdx]).map((h) => h.trim());
  const rows = [];

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().length === 0) continue;
    const fields = parseLine(line);
    const row = {};
    let hasError = false;
    for (let j = 0; j < headers.length; j++) {
      const key = headers[j];
      const val = j < fields.length ? fields[j].trim() : '';
      row[key] = val;
    }
    // Validate: must have either a parseable load value OR valid sRPE columns
    const loadKey = findHeader(headers, ['load']);
    const durationKey = findHeader(headers, ['duration_min', 'duration', 'duration_minutes', 'minutes']);
    const rpeKey = findHeader(headers, ['rpe', 'session_rpe', 'srpe']);

    if (loadKey) {
      const lv = parseQuantity(row[loadKey]);
      if (lv === null) {
        errors.push(`Row ${i + 1}: invalid load value "${row[loadKey]}" (needs a finite number, 0 or more)`);
        hasError = true;
      } else {
        row[loadKey] = lv;
      }
    } else if (durationKey && rpeKey) {
      // sRPE mode: compute load = duration * rpe (Foster method)
      const dur = parseQuantity(row[durationKey]);
      const rpe = parseQuantity(row[rpeKey]);
      if (dur === null) {
        errors.push(`Row ${i + 1}: invalid duration value "${row[durationKey]}" (needs a finite number, 0 or more)`);
        hasError = true;
      } else if (rpe === null) {
        errors.push(`Row ${i + 1}: invalid rpe value "${row[rpeKey]}" (needs a finite number, 0 or more)`);
        hasError = true;
      } else if (rpe > 10) {
        // P1-1: Reject RPE > 10 (Borg CR10 scale maxes at 10)
        errors.push(`Row ${i + 1}: rpe value ${rpe} exceeds maximum 10 (Borg CR10 scale)`);
        hasError = true;
      } else if (!Number.isFinite(dur * rpe)) {
        errors.push(`Row ${i + 1}: duration x rpe is too large`);
        hasError = true;
      } else {
        row._computedLoad = dur * rpe;
      }
    }
    if (!hasError) rows.push(row);
  }

  return { headers, rows, errors };
}

/**
 * Parse an injury label cell. Returns 1, 0, or null (missing/unknown).
 * Accepts: 1/0/y/yes/n/no/true/false/injured/healthy/1.0/0.0 (case-insensitive).
 * Unknown values return null and should be warned about by the caller.
 *
 * @param {*} raw
 * @returns {number|null} 1, 0, or null
 */
export function parseInjuryLabel(raw) {
  if (raw === null || raw === undefined) return null;
  const v = String(raw).trim().toLowerCase();
  if (v === '') return null;
  if (v === '1' || v === '1.0' || v === 'y' || v === 'yes' || v === 'true' || v === 'injured') return 1;
  if (v === '0' || v === '0.0' || v === 'n' || v === 'no' || v === 'false' || v === 'healthy') return 0;
  return null; // unknown value
}

/**
 * Convert parsed CSV rows into a load array and optional injury labels.
 * Expects rows with 'date' and either 'load' or sRPE columns
 * (duration_min/duration + rpe). When sRPE columns are present,
 * load = duration_min * rpe (Foster session RPE method).
 *
 * P1-2: Missing injury labels are stored as null (not coerced to 0).
 * Null labels are excluded from model fitting.
 *
 * @param {object[]} rows - parsed rows from parseCSV
 * @returns {{loads: number[], injuries: (number|null)[], dates: string[], unknownLabels: string[]}}
 */
export function rowsToLoadSeries(rows) {
  const loads = [];
  const injuries = [];
  const dates = [];
  const unknownLabels = [];
  for (const row of rows) {
    const loadKey = Object.keys(row).find((k) => k.toLowerCase() === 'load');
    const injuryKey = Object.keys(row).find((k) => k.toLowerCase() === 'injury');
    const dateKey = Object.keys(row).find((k) => k.toLowerCase() === 'date');

    let loadValue;
    if (loadKey) {
      loadValue = parseQuantity(row[loadKey]);
    } else if (row._computedLoad !== undefined) {
      // sRPE mode: load was computed during parse as duration * rpe
      loadValue = row._computedLoad;
    } else {
      continue;
    }
    if (!Number.isFinite(loadValue) || loadValue < 0) continue;

    loads.push(loadValue);
    if (injuryKey) {
      const rawLabel = row[injuryKey];
      const parsed = parseInjuryLabel(rawLabel);
      if (parsed === null && String(rawLabel).trim() !== '') {
        unknownLabels.push(String(rawLabel));
      }
      injuries.push(parsed);
    } else {
      injuries.push(null); // P1-2: missing injury column = null, not 0
    }
    dates.push(dateKey ? String(row[dateKey]) : '');
  }
  return { loads, injuries, dates, unknownLabels };
}

/**
 * Format an array of objects as a CSV string.
 * @param {object[]} rows
 * @param {string[]} [headers] - if omitted, uses keys of first row
 * @returns {string}
 */
export function toCSV(rows, headers) {
  if (!rows.length) return '';
  const cols = headers || Object.keys(rows[0]);
  const escape = (v) => {
    let s = String(v ?? '');
    // Neutralize spreadsheet formula injection (OWASP CSV Injection): a string
    // cell whose first non-whitespace character is =, +, -, @, tab or CR would
    // execute as a formula when the export is opened in Excel, Numbers or
    // Google Sheets. Prefix a leading apostrophe so it stays text.
    // P1-4: Skip the guard ONLY for strict finite numeric strings matching
    // /^-?\d+(\.\d+)?$/ so negative readiness values like -533.50 stay numeric
    // while strings like =cmd, +1+1, -1+1, @SUM are still neutralized.
    if (typeof v === 'string' && /^\s*[=+\-@\t\r]/.test(s)) {
      if (!/^-?\d+(\.\d+)?$/.test(s.trim())) {
        s = "'" + s;
      }
    }
    if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  };
  const headerLine = cols.map(escape).join(',');
  const lines = rows.map((r) => cols.map((c) => escape(r[c])).join(','));
  return [headerLine, ...lines].join('\n');
}

/**
 * Generate a CSV template string for download.
 * Produces 35 days of sample data so the template meets the minimum
 * 28-day upload requirement and can be round-tripped immediately.
 * @returns {string}
 */
export function csvTemplate() {
  const lines = ['date,load,injury,notes'];
  const startDate = new Date('2026-01-05T00:00:00Z');
  const notes = [
    'Morning practice', 'Scrimmage', 'Rest day', 'Game day',
    'Recovery', 'Practice', 'Team drill', 'Strength training',
    'Film session', 'Light practice', 'Game day', 'Recovery',
    'Practice', 'Scrimmage', 'Rest day', 'Morning practice',
    'Team drill', 'Game day', 'Recovery', 'Practice',
    'Strength training', 'Light practice', 'Game day', 'Recovery',
    'Practice', 'Team drill', 'Rest day', 'Morning practice',
    'Scrimmage', 'Game day', 'Recovery', 'Practice',
    'Light practice', 'Team drill', 'Injured during drill',
  ];
  // Deterministic pseudo-random loads using a simple LCG for variety
  let seed = 42;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  for (let d = 0; d < 35; d++) {
    const date = new Date(startDate.getTime() + d * 86400000);
    const dateStr = date.toISOString().slice(0, 10);
    const dow = d % 7;
    let load;
    if (dow === 6) {
      load = 0; // rest day
    } else if (dow === 4 || dow === 5) {
      load = Math.round(700 + rand() * 300); // game days
    } else {
      load = Math.round(400 + rand() * 400); // practice days
    }
    const injury = d === 34 ? 1 : 0; // one injury on the last day
    const note = notes[d % notes.length];
    lines.push(`${dateStr},${load},${injury},${note}`);
  }
  return lines.join('\n');
}
