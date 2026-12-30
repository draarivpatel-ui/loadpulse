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
 * Check if a string is a valid ISO date (YYYY-MM-DD).
 * @param {string} s
 * @returns {boolean}
 */
export function isISODate(s) {
  if (typeof s !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Parse a CSV string into an array of objects.
 * Parses character-by-character per RFC 4180 so quoted fields with embedded
 * newlines, commas, and escaped quotes never split rows incorrectly.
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

  // Character-by-character RFC 4180 parser. Returns array of records, where
  // each record is an array of field strings. Quoted fields may contain
  // commas, newlines, and escaped quotes ("" -> ").
  function parseRecords(input) {
    const records = [];
    let field = '';
    let record = [];
    let inQuotes = false;
    let fieldWasQuoted = false;
    let i = 0;
    const n = input.length;

    while (i < n) {
      const ch = input[i];
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < n && input[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          inQuotes = false;
          i++;
          continue;
        }
        field += ch;
        i++;
        continue;
      }
      if (ch === '"') {
        inQuotes = true;
        fieldWasQuoted = true;
        i++;
        continue;
      }
      if (ch === ',') {
        record.push(field);
        field = '';
        fieldWasQuoted = false;
        i++;
        continue;
      }
      if (ch === '\n') {
        record.push(field);
        const isEmpty = record.length === 1 && record[0].trim() === '' && !fieldWasQuoted;
        if (!isEmpty) records.push(record);
        record = [];
        field = '';
        fieldWasQuoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
    }
    // Flush trailing field/record
    if (field.length > 0 || record.length > 0 || fieldWasQuoted) {
      record.push(field);
      const isEmpty = record.length === 1 && record[0].trim() === '' && !fieldWasQuoted;
      if (!isEmpty) records.push(record);
    }
    return records;
  }

  const records = parseRecords(normalized);
  if (records.length === 0) {
    return { headers: [], rows: [], errors: ['No header row found'] };
  }

  const headers = records[0].map((h) => h.trim());

  // P1-1: reject duplicate headers (ambiguous column mapping).
  const seenHeaders = new Set();
  const duplicateHeaders = [];
  for (const h of headers) {
    const key = h.toLowerCase();
    if (seenHeaders.has(key)) duplicateHeaders.push(h);
    seenHeaders.add(key);
  }
  if (duplicateHeaders.length > 0) {
    return {
      headers,
      rows: [],
      errors: [`Duplicate column header(s): ${[...new Set(duplicateHeaders)].join(', ')}. Each column name must be unique.`],
    };
  }

  const rows = [];

  // Pre-resolve column keys once
  const loadKey = findHeader(headers, ['load']);
  const durationKey = findHeader(headers, ['duration_min', 'duration', 'duration_minutes', 'minutes']);
  const rpeKey = findHeader(headers, ['rpe', 'session_rpe', 'srpe']);

  for (let r = 1; r < records.length; r++) {
    const fields = records[r];
    // P1-1: reject rows with more fields than headers (surplus columns).
    // Common cause: unquoted thousands separators like "1,200" split into two
    // fields. Quote such values: "1,200".
    if (fields.length > headers.length) {
      errors.push(`Row ${r + 1}: ${fields.length} fields but only ${headers.length} columns. If a value contains a comma (e.g. thousands separator like 1,200), wrap it in double quotes: "1,200".`);
      continue;
    }
    const row = {};
    let hasError = false;
    for (let j = 0; j < headers.length; j++) {
      const key = headers[j];
      const val = j < fields.length ? fields[j].trim() : '';
      row[key] = val;
    }
    // Validate: must have either a parseable load value OR valid sRPE columns
    if (loadKey) {
      const lv = parseQuantity(row[loadKey]);
      if (lv === null) {
        errors.push(`Row ${r + 1}: invalid load value "${row[loadKey]}" (needs a finite number, 0 or more)`);
        hasError = true;
      } else {
        row[loadKey] = lv;
      }
    } else if (durationKey && rpeKey) {
      // sRPE mode: compute load = duration * rpe (Foster method)
      const dur = parseQuantity(row[durationKey]);
      const rpe = parseQuantity(row[rpeKey]);
      if (dur === null) {
        errors.push(`Row ${r + 1}: invalid duration value "${row[durationKey]}" (needs a finite number, 0 or more)`);
        hasError = true;
      } else if (rpe === null) {
        errors.push(`Row ${r + 1}: invalid rpe value "${row[rpeKey]}" (needs a finite number, 0 or more)`);
        hasError = true;
      } else if (rpe > 10) {
        errors.push(`Row ${r + 1}: rpe value ${rpe} exceeds maximum 10 (Borg CR10 scale)`);
        hasError = true;
      } else if (!Number.isFinite(dur * rpe)) {
        errors.push(`Row ${r + 1}: duration x rpe is too large`);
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
 * Convert parsed CSV rows into a daily load series with full date handling.
 *
 * P1-3 date handling:
 *   - Requires ISO dates (YYYY-MM-DD) when a date column is present
 *   - Sorts rows ascending by date
 *   - Sums same-day sessions into one daily total
 *   - Fills missing calendar dates with 0 load (rest days)
 *   - Returns notice fields: filledGapDays, mergedSameDayCount, reordered, notice
 *
 * P1-4 null handling:
 *   - Missing injury labels are stored as null (not coerced to 0).
 *   - Null labels are excluded from model fitting by the caller.
 *
 * P1-1 (v29): mixed dated/undated logs are REJECTED (no silent fallback to
 * row order). The date span is bounded BEFORE allocation. Observed days
 * (rows actually present) are reported separately from elapsed days (calendar
 * span including imputed rest zeros). Gap filling sets needsImputationConfirmation
 * so the caller must obtain explicit user confirmation before treating missing
 * dates as rest.
 *
 * @param {object[]} rows - parsed rows from parseCSV
 * @returns {{loads: number[], injuries: (number|null)[], dates: string[], unknownLabels: string[],
 *   filledGapDays: number, mergedSameDayCount: number, reordered: boolean,
 *   invalidDateCount: number, notice: string, observedDays: number, elapsedDays: number,
 *   needsImputationConfirmation: boolean, error: string|null}}
 */
export function rowsToLoadSeries(rows) {
  // First pass: extract raw entries with dates
  const entries = [];
  const unknownLabels = [];
  let invalidDateCount = 0;

  for (const row of rows) {
    const loadKey = Object.keys(row).find((k) => k.toLowerCase() === 'load');
    const injuryKey = Object.keys(row).find((k) => k.toLowerCase() === 'injury');
    const dateKey = Object.keys(row).find((k) => k.toLowerCase() === 'date');

    let loadValue;
    if (loadKey) {
      loadValue = parseQuantity(row[loadKey]);
    } else if (row._computedLoad !== undefined) {
      loadValue = row._computedLoad;
    } else {
      continue;
    }
    if (!Number.isFinite(loadValue) || loadValue < 0) continue;

    const rawDate = dateKey ? String(row[dateKey]).trim() : '';
    const date = isISODate(rawDate) ? rawDate : null;
    if (dateKey && rawDate && !date) invalidDateCount++;

    let injury = null;
    if (injuryKey) {
      const rawLabel = row[injuryKey];
      const parsed = parseInjuryLabel(rawLabel);
      if (parsed === null && String(rawLabel).trim() !== '') {
        unknownLabels.push(String(rawLabel));
      }
      injury = parsed;
    }

    entries.push({ date, rawDate, load: loadValue, injury, hasDateColumn: Boolean(dateKey) });
  }

  // P1-1: reject mixed dated/undated logs. When a date column exists, EVERY
  // row must have a valid ISO date. A blank date mixed into dated rows must
  // not silently fall back to row order (which can manufacture a training
  // history from ambiguous data).
  const hasAnyDateColumn = entries.some((e) => e.hasDateColumn);
  if (hasAnyDateColumn) {
    const undatedCount = entries.filter((e) => e.date === null).length;
    if (undatedCount > 0 && undatedCount < entries.length) {
      return {
        loads: [], injuries: [], dates: [], unknownLabels,
        filledGapDays: 0, mergedSameDayCount: 0, reordered: false,
        invalidDateCount, notice: '',
        observedDays: 0, elapsedDays: 0,
        needsImputationConfirmation: false,
        error: `${undatedCount} of ${entries.length} rows have a blank or invalid date while others have valid ISO dates. Mixing dated and undated rows is ambiguous: either provide a valid YYYY-MM-DD date for every row, or remove the date column entirely for an explicitly undated daily series.`,
      };
    }
  }

  // P1-3: Only do full calendar date processing when EVERY entry has a valid
  // ISO date. Otherwise fall back to legacy sequential order (preserves
  // backward compatibility for callers passing non-ISO or missing dates).
  const allISO = entries.length > 0 && entries.every((e) => e.date !== null);

  if (!allISO) {
    // Legacy path: original order, original date strings, no gap filling.
    // Only reached when NO row has a date column, or ALL rows lack valid dates.
    const loads = entries.map((e) => e.load);
    const injuries = entries.map((e) => e.injury);
    const dates = entries.map((e) => e.rawDate);
    const notice = invalidDateCount > 0
      ? `${invalidDateCount} ${invalidDateCount === 1 ? 'row' : 'rows'} with non-ISO dates kept in original order.`
      : '';
    return {
      loads, injuries, dates, unknownLabels,
      filledGapDays: 0, mergedSameDayCount: 0, reordered: false,
      invalidDateCount, notice,
      observedDays: entries.length, elapsedDays: entries.length,
      needsImputationConfirmation: false, error: null,
    };
  }

  // Full ISO date processing: sort, merge same-day, fill calendar gaps
  const dated = entries;

  // Sort ascending by date
  const originalOrder = dated.map((e) => e.date);
  dated.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const reordered = dated.some((e, i) => e.date !== originalOrder[i]);

  // Merge same-day sessions: sum loads, OR injuries (1 wins)
  const byDate = new Map();
  let mergedSameDayCount = 0;
  for (const e of dated) {
    const existing = byDate.get(e.date);
    if (existing) {
      // P1-2: guard against overflow when summing same-day loads.
      const summed = existing.load + e.load;
      if (!Number.isFinite(summed)) {
        return {
          loads: [], injuries: [], dates: [], unknownLabels,
          filledGapDays: 0, mergedSameDayCount: 0, reordered: false,
          invalidDateCount, notice: '',
          observedDays: 0, elapsedDays: 0,
          needsImputationConfirmation: false,
          error: `Same-day load sum overflows to Infinity on ${e.date}. Individual loads are too large; check for data-entry errors.`,
        };
      }
      existing.load = summed;
      if (e.injury === 1) existing.injury = 1;
      else if (existing.injury === null && e.injury !== null) existing.injury = e.injury;
      mergedSameDayCount++;
    } else {
      byDate.set(e.date, { date: e.date, load: e.load, injury: e.injury });
    }
  }

  const sortedDates = [...byDate.keys()].sort();
  const observedDays = sortedDates.length;

  // Fill calendar gaps with 0-load rest days
  const loads = [];
  const injuries = [];
  const dates = [];
  let filledGapDays = 0;

  if (sortedDates.length > 0) {
    const start = new Date(sortedDates[0] + 'T00:00:00Z');
    const end = new Date(sortedDates[sortedDates.length - 1] + 'T00:00:00Z');
    const dayMs = 86400000;
    const totalDays = Math.round((end - start) / dayMs) + 1;

    // P1-1: bound the date span BEFORE allocation. A file spanning decades
    // would otherwise allocate millions of array slots for imputed rest days.
    const MAX_SPAN_DAYS = 3660; // ~10 years
    if (totalDays > MAX_SPAN_DAYS) {
      return {
        loads: [], injuries: [], dates: [], unknownLabels,
        filledGapDays: 0, mergedSameDayCount: 0, reordered: false,
        invalidDateCount, notice: '',
        observedDays, elapsedDays: totalDays,
        needsImputationConfirmation: false,
        error: `Date span of ${totalDays} days (from ${sortedDates[0]} to ${sortedDates[sortedDates.length - 1]}) exceeds the maximum of ${MAX_SPAN_DAYS} days. Check for date-entry errors (e.g. wrong year).`,
      };
    }

    for (let d = 0; d < totalDays; d++) {
      const cur = new Date(start.getTime() + d * dayMs);
      const dateStr = cur.toISOString().slice(0, 10);
      const entry = byDate.get(dateStr);
      if (entry) {
        loads.push(entry.load);
        injuries.push(entry.injury);
        dates.push(dateStr);
      } else {
        loads.push(0);
        injuries.push(null);
        dates.push(dateStr);
        filledGapDays++;
      }
    }
  }

  const elapsedDays = loads.length;

  // Build notice string
  const notices = [];
  if (reordered) notices.push('rows reordered into date order');
  if (mergedSameDayCount > 0) notices.push(`${mergedSameDayCount} same-day ${mergedSameDayCount === 1 ? 'session' : 'sessions'} merged into daily totals`);
  if (filledGapDays > 0) notices.push(`${filledGapDays} missing ${filledGapDays === 1 ? 'day' : 'days'} filled with 0 load`);
  const notice = notices.length > 0 ? notices.join('; ') + '.' : '';

  return {
    loads, injuries, dates, unknownLabels,
    filledGapDays, mergedSameDayCount, reordered, invalidDateCount, notice,
    observedDays, elapsedDays,
    // P1-1: when calendar gaps were filled with rest zeros, the caller must
    // obtain explicit user confirmation before treating missing dates as rest.
    needsImputationConfirmation: filledGapDays > 0,
    error: null,
  };
}

/**
 * Build a concise, actionable diagnostic summary for the CSV upload 28-day
 * gate. When a file fails the minimum-day requirement, this surfaces the
 * row-level causes (malformed dates, invalid loads, duplicate dates, missing
 * columns) so the user can fix the file instead of guessing.
 *
 * Pure deterministic JS. All output is plain text intended for textContent
 * sinks (never innerHTML), so no escaping is needed here.
 *
 * @param {object} parseResult - {headers, rows, errors} from parseCSV
 * @param {object} seriesResult - result from rowsToLoadSeries(parseResult.rows)
 * @param {number} minDays - minimum required calendar days (default 28)
 * @returns {{validDays: number, minDays: number, skippedRows: number,
 *   skippedDetails: string[], invalidDateCount: number, mergedSameDayCount: number,
 *   missingColumns: string[], summary: string}}
 */
export function buildUploadDiagnostics(parseResult, seriesResult, minDays = 28) {
  const { headers = [], errors = [] } = parseResult || {};
  const {
    loads = [], invalidDateCount = 0, mergedSameDayCount = 0,
  } = seriesResult || {};

  const validDays = loads.length;
  const skippedRows = errors.length;
  const skippedDetails = errors.slice(0, 5);

  // Detect missing required columns
  const missingColumns = [];
  const hasDate = headers.some((h) => h.toLowerCase() === 'date');
  const hasLoad = headers.some((h) => h.toLowerCase() === 'load');
  const hasDuration = headers.some((h) => ['duration_min', 'duration', 'duration_minutes', 'minutes'].includes(h.toLowerCase()));
  const hasRpe = headers.some((h) => ['rpe', 'session_rpe', 'srpe'].includes(h.toLowerCase()));
  if (!hasDate) missingColumns.push('date');
  if (!hasLoad && !(hasDuration && hasRpe)) missingColumns.push('load (or duration_min + rpe)');

  // Build concise summary parts
  const parts = [];
  parts.push(`Need at least ${minDays} calendar days of data, got ${validDays}.`);

  if (missingColumns.length > 0) {
    parts.push(`Missing required column(s): ${missingColumns.join(', ')}.`);
  }
  if (skippedRows > 0) {
    const detailText = skippedDetails.join('; ');
    const more = skippedRows > skippedDetails.length ? ` (and ${skippedRows - skippedDetails.length} more)` : '';
    parts.push(`${skippedRows} ${skippedRows === 1 ? 'row' : 'rows'} skipped: ${detailText}${more}.`);
  }
  if (invalidDateCount > 0) {
    parts.push(`${invalidDateCount} ${invalidDateCount === 1 ? 'row' : 'rows'} with malformed dates (use YYYY-MM-DD).`);
  }
  if (mergedSameDayCount > 0) {
    parts.push(`${mergedSameDayCount} duplicate ${mergedSameDayCount === 1 ? 'date' : 'dates'} merged into single days.`);
  }

  return {
    validDays,
    minDays,
    skippedRows,
    skippedDetails,
    invalidDateCount,
    mergedSameDayCount,
    missingColumns,
    summary: parts.join(' '),
  };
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
    // cell whose first non-whitespace character is =, +, -, @, tab, CR or LF
    // would execute as a formula when the export is opened in Excel, Numbers
    // or Google Sheets. Prefix a leading apostrophe so it stays text.
    // P1-4: Skip the guard ONLY for strict finite numeric strings matching
    // /^-?\d+(\.\d+)?$/ so negative readiness values like -533.50 stay numeric
    // while strings like =cmd, +1+1, -1+1, @SUM are still neutralized.
    // P2-2: LF (0x0A) included in the leading-whitespace character class.
    // P2-5 (v36): Full-width Unicode variants U+FF1D (=), U+FF0B (+), U+FF0D (-),
    // U+FF20 (@) are also formula triggers in Excel/Numbers/Sheets and must be
    // neutralized the same way as their ASCII counterparts.
    if (typeof v === 'string' && /^\s*[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/.test(s)) {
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
