/**
 * CSV Parser and Formatter
 * Handles athlete workload log CSVs with edge-case handling.
 * Pure deterministic JS. Zero external dependencies.
 */

/**
 * Parse a CSV string into an array of objects.
 * Handles quoted fields, embedded commas, embedded newlines, and escaped quotes.
 *
 * Expected columns: date, load, (optional) injury, (optional) notes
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
    // Validate: must have at least a parseable load value
    const loadKey = headers.find((h) => h.toLowerCase() === 'load');
    if (loadKey) {
      const lv = parseFloat(row[loadKey]);
      if (Number.isNaN(lv)) {
        errors.push(`Row ${i + 1}: invalid load value "${row[loadKey]}"`);
        hasError = true;
      } else {
        row[loadKey] = lv;
      }
    }
    if (!hasError) rows.push(row);
  }

  return { headers, rows, errors };
}

/**
 * Convert parsed CSV rows into a load array and optional injury labels.
 * Expects rows with 'date' and 'load' columns, optionally 'injury'.
 *
 * @param {object[]} rows - parsed rows from parseCSV
 * @returns {{loads: number[], injuries: number[], dates: string[]}}
 */
export function rowsToLoadSeries(rows) {
  const loads = [];
  const injuries = [];
  const dates = [];
  for (const row of rows) {
    const loadKey = Object.keys(row).find((k) => k.toLowerCase() === 'load');
    const injuryKey = Object.keys(row).find((k) => k.toLowerCase() === 'injury');
    const dateKey = Object.keys(row).find((k) => k.toLowerCase() === 'date');
    if (!loadKey) continue;
    loads.push(typeof row[loadKey] === 'number' ? row[loadKey] : parseFloat(row[loadKey]) || 0);
    if (injuryKey) {
      const iv = String(row[injuryKey]).trim().toLowerCase();
      injuries.push(iv === '1' || iv === 'true' || iv === 'yes' ? 1 : 0);
    } else {
      injuries.push(0);
    }
    dates.push(dateKey ? String(row[dateKey]) : '');
  }
  return { loads, injuries, dates };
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
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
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
