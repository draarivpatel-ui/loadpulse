import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseCSV, rowsToLoadSeries, toCSV, csvTemplate, escapeHtml, isISODate, buildUploadDiagnostics } from '../js/engine/csv.js';

describe('parseCSV()', () => {
  test('parses simple CSV with header', () => {
    const text = 'date,load,injury\n2026-01-01,500,0\n2026-01-02,600,1';
    const { headers, rows, errors } = parseCSV(text);
    assert.deepEqual(headers, ['date', 'load', 'injury']);
    assert.equal(rows.length, 2);
    assert.equal(errors.length, 0);
  });

  test('empty string returns error', () => {
    const { rows, errors } = parseCSV('');
    assert.equal(rows.length, 0);
    assert.ok(errors.length > 0);
  });

  test('null input returns error', () => {
    const { rows, errors } = parseCSV(null);
    assert.equal(rows.length, 0);
    assert.ok(errors.length > 0);
  });

  test('non-string input returns error', () => {
    const { errors } = parseCSV(12345);
    assert.ok(errors.length > 0);
  });

  test('handles CRLF line endings', () => {
    const text = 'date,load\r\n2026-01-01,500\r\n2026-01-02,600';
    const { rows } = parseCSV(text);
    assert.equal(rows.length, 2);
  });

  test('handles CR line endings', () => {
    const text = 'date,load\r2026-01-01,500\r2026-01-02,600';
    const { rows } = parseCSV(text);
    assert.equal(rows.length, 2);
  });

  test('skips empty lines', () => {
    const text = 'date,load\n2026-01-01,500\n\n\n2026-01-02,600\n';
    const { rows } = parseCSV(text);
    assert.equal(rows.length, 2);
  });

  test('skips leading empty lines before header', () => {
    const text = '\n\n\ndate,load\n2026-01-01,500';
    const { headers, rows } = parseCSV(text);
    assert.deepEqual(headers, ['date', 'load']);
    assert.equal(rows.length, 1);
  });

  test('handles quoted fields with commas', () => {
    const text = 'date,load,notes\n2026-01-01,500,"hard, long session"';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].notes, 'hard, long session');
  });

  test('handles quoted fields with embedded quotes', () => {
    const text = 'date,load,notes\n2026-01-01,500,"said ""go hard"""';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].notes, 'said "go hard"');
  });

  test('handles quoted fields with newlines', () => {
    // Note: our parser processes line-by-line, so embedded newlines in quotes
    // are handled at the field level for the lines that contain them.
    const text = 'date,load,notes\n2026-01-01,500,"line1\nline2"\n2026-01-02,600,ok';
    const { rows } = parseCSV(text);
    // The quoted newline spans two physical lines; parser sees them as separate rows
    // This is a known limitation. We test that it doesn't crash.
    assert.ok(rows.length >= 1);
  });

  test('trims whitespace from headers', () => {
    const text = ' date , load \n2026-01-01,500';
    const { headers } = parseCSV(text);
    assert.deepEqual(headers, ['date', 'load']);
  });

  test('trims whitespace from values', () => {
    const text = 'date,load\n  2026-01-01  ,  500  ';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].date, '2026-01-01');
    assert.equal(rows[0].load, 500);
  });

  test('parses load as number', () => {
    const text = 'date,load\n2026-01-01,500.5';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].load, 500.5);
    assert.equal(typeof rows[0].load, 'number');
  });

  test('invalid load value produces error and skips row', () => {
    const text = 'date,load\n2026-01-01,abc\n2026-01-02,500';
    const { rows, errors } = parseCSV(text);
    assert.equal(rows.length, 1);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes('abc'));
  });

  test('missing load column does not error', () => {
    const text = 'date,notes\n2026-01-01,hello';
    const { rows, errors } = parseCSV(text);
    assert.equal(rows.length, 1);
    assert.equal(errors.length, 0);
  });

  test('handles missing trailing fields', () => {
    const text = 'date,load,injury,notes\n2026-01-01,500';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].date, '2026-01-01');
    assert.equal(rows[0].load, 500);
    assert.equal(rows[0].injury, '');
    assert.equal(rows[0].notes, '');
  });

  test('rejects extra fields beyond headers with a quoting hint (P1-1)', () => {
    const text = 'date,load\n2026-01-01,500,extra1,extra2';
    const { rows, errors } = parseCSV(text);
    assert.equal(rows.length, 0);
    assert.ok(errors.length > 0);
    assert.match(errors[0], /fields but only \d+ columns/);
    assert.match(errors[0], /double quotes/);
  });

  test('handles decimal loads', () => {
    const text = 'date,load\n2026-01-01,123.456';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].load, 123.456);
  });

  test('reads quoted thousands, decimals and exponents without truncation', () => {
    const { rows, errors } = parseCSV('date,load\na,"1,000"\nb,"12,345.5"\nc,"1,234,567"\nd,.5\ne,1e3');
    assert.deepEqual(errors, []);
    assert.deepEqual(rows.map((r) => r.load), [1000, 12345.5, 1234567, 0.5, 1000]);
  });

  test('validates the whole duration and RPE before multiplying', () => {
    const { rows, errors } = parseCSV('date,duration,rpe\na,60min,5\nb,60,5abc\nc,"1,000",2');
    assert.deepEqual(rowsToLoadSeries(rows).loads, [2000]);
    assert.match(errors[0], /^Row 2: invalid duration/);
    assert.match(errors[1], /^Row 3: invalid rpe/);
  });

  for (const bad of ['100abc', '"1,2"', '--5', '"12,34,567"', '1e', '0x10', '-100', '-0.5', 'Infinity', '-Infinity', 'NaN', '1e999', '']) {
    test(`rejects load "${bad}" with a row error and keeps the valid rows`, () => {
      const { rows, errors } = parseCSV(`date,load\n2026-01-01,${bad}\n2026-01-02,300`);
      assert.deepEqual(rows.map((r) => r.load), [300]);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /^Row 2: invalid load value .*finite number, 0 or more/);
      assert.deepEqual(rowsToLoadSeries(rows).loads, [300]);
    });
  }

  test('rejects negative, infinite and overflowing sRPE inputs', () => {
    const { rows, errors } = parseCSV(
      'date,duration_min,rpe\nd1,-60,-5\nd2,60,-5\nd3,Infinity,5\nd4,60,NaN\nd5,1e200,1e200\nd6,60,5'
    );
    assert.deepEqual(rowsToLoadSeries(rows).loads, [300]);
    assert.equal(errors.length, 5);
  });

  test('rowsToLoadSeries drops negative and infinite loads passed in directly', () => {
    const { loads, dates } = rowsToLoadSeries([
      { date: 'a', load: Infinity }, { date: 'b', load: -1 }, { date: 'c', load: NaN }, { date: 'd', load: 5 },
    ]);
    assert.deepEqual(loads, [5]);
    assert.deepEqual(dates, ['d']);
  });

  test('handles zero load', () => {
    const text = 'date,load\n2026-01-01,0';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].load, 0);
  });

  test('only whitespace text returns no header error', () => {
    const { errors } = parseCSV('   \n   \n   ');
    assert.ok(errors.length > 0);
  });

  test('case-insensitive load column detection', () => {
    const text = 'Date,LOAD,Injury\n2026-01-01,500,0';
    const { rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    assert.equal(rows[0].LOAD, 500);
  });

  test('empty quoted field', () => {
    const text = 'date,load,notes\n2026-01-01,500,""';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].notes, '');
  });

  test('unicode in fields', () => {
    const text = 'date,load,notes\n2026-01-01,500,Great session';
    const { rows } = parseCSV(text);
    assert.equal(rows[0].notes, 'Great session');
  });
});

describe('rowsToLoadSeries()', () => {
  test('extracts loads, injuries, and dates', () => {
    const rows = [
      { date: '2026-01-01', load: 500, injury: '0' },
      { date: '2026-01-02', load: 600, injury: '1' },
    ];
    const { loads, injuries, dates } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [500, 600]);
    assert.deepEqual(injuries, [0, 1]);
    assert.deepEqual(dates, ['2026-01-01', '2026-01-02']);
  });

  test('handles missing injury column (defaults to null)', () => {
    const rows = [
      { date: '2026-01-01', load: 500 },
      { date: '2026-01-02', load: 600 },
    ];
    const { injuries } = rowsToLoadSeries(rows);
    assert.deepEqual(injuries, [null, null]);
  });

  test('parses injury as 1 for "1", "true", "yes"', () => {
    const rows = [
      { date: 'd1', load: 100, injury: '1' },
      { date: 'd2', load: 100, injury: 'true' },
      { date: 'd3', load: 100, injury: 'yes' },
      { date: 'd4', load: 100, injury: 'TRUE' },
      { date: 'd5', load: 100, injury: 'Yes' },
    ];
    const { injuries } = rowsToLoadSeries(rows);
    assert.deepEqual(injuries, [1, 1, 1, 1, 1]);
  });

  test('parses injury as 0 for "0", "false", "no"', () => {
    const rows = [
      { date: 'd1', load: 100, injury: '0' },
      { date: 'd2', load: 100, injury: 'false' },
      { date: 'd3', load: 100, injury: 'no' },
    ];
    const { injuries } = rowsToLoadSeries(rows);
    assert.deepEqual(injuries, [0, 0, 0]);
  });

  test('parses injury as null for empty or unknown values', () => {
    const rows = [
      { date: 'd1', load: 100, injury: '' },
      { date: 'd2', load: 100, injury: 'random' },
      { date: 'd3', load: 100, injury: 'maybe' },
    ];
    const { injuries, unknownLabels } = rowsToLoadSeries(rows);
    assert.deepEqual(injuries, [null, null, null]);
    assert.equal(unknownLabels.length, 2); // 'random' and 'maybe' are unknown
  });

  test('handles string load values', () => {
    const rows = [{ date: 'd1', load: '450.5' }];
    const { loads } = rowsToLoadSeries(rows);
    assert.equal(loads[0], 450.5);
  });

  test('handles missing date column', () => {
    const rows = [{ load: 500 }];
    const { dates } = rowsToLoadSeries(rows);
    assert.equal(dates[0], '');
  });

  test('empty rows array returns empty series', () => {
    const { loads, injuries, dates } = rowsToLoadSeries([]);
    assert.deepEqual(loads, []);
    assert.deepEqual(injuries, []);
    assert.deepEqual(dates, []);
  });

  test('case-insensitive column matching', () => {
    const rows = [{ DATE: '2026-01-01', LOAD: 500, INJURY: '1' }];
    const { loads, injuries, dates } = rowsToLoadSeries(rows);
    assert.equal(loads[0], 500);
    assert.equal(injuries[0], 1);
    assert.equal(dates[0], '2026-01-01');
  });

  test('skips rows without load column', () => {
    const rows = [
      { date: 'd1', notes: 'no load here' },
      { date: 'd2', load: 500 },
    ];
    const { loads } = rowsToLoadSeries(rows);
    assert.equal(loads.length, 1);
    assert.equal(loads[0], 500);
  });

  test('direct string loads use the same parser and skip invalid cells without inventing rest days', () => {
    const rows = ['not-a-number', '100abc', '1,2', '1,000', '0'].map((load) => ({ load }));
    assert.deepEqual(rowsToLoadSeries(rows).loads, [1000, 0]);
  });
});

describe('toCSV()', () => {
  test('empty rows returns empty string', () => {
    assert.equal(toCSV([]), '');
  });

  test('converts objects to CSV with headers from keys', () => {
    const rows = [
      { date: '2026-01-01', load: 500 },
      { date: '2026-01-02', load: 600 },
    ];
    const csv = toCSV(rows);
    const lines = csv.split('\n');
    assert.equal(lines[0], 'date,load');
    assert.equal(lines[1], '2026-01-01,500');
    assert.equal(lines[2], '2026-01-02,600');
  });

  test('respects explicit headers order', () => {
    const rows = [{ a: 1, b: 2, c: 3 }];
    const csv = toCSV(rows, ['c', 'a', 'b']);
    const lines = csv.split('\n');
    assert.equal(lines[0], 'c,a,b');
    assert.equal(lines[1], '3,1,2');
  });

  test('escapes fields containing commas', () => {
    const rows = [{ notes: 'hard, long' }];
    const csv = toCSV(rows);
    assert.ok(csv.includes('"hard, long"'));
  });

  test('escapes fields containing quotes', () => {
    const rows = [{ notes: 'say "hi"' }];
    const csv = toCSV(rows);
    assert.ok(csv.includes('"say ""hi"""'));
  });

  test('escapes fields containing newlines', () => {
    const rows = [{ notes: 'line1\nline2' }];
    const csv = toCSV(rows);
    assert.ok(csv.includes('"line1\nline2"'));
  });

  test('handles null and undefined values', () => {
    const rows = [{ a: null, b: undefined, c: 'x' }];
    const csv = toCSV(rows);
    const lines = csv.split('\n');
    assert.equal(lines[1], ',,x');
  });

  test('handles numeric values', () => {
    const rows = [{ a: 42, b: 3.14 }];
    const csv = toCSV(rows);
    assert.ok(csv.includes('42,3.14'));
  });

  test('neutralizes a = formula-injection payload with a leading apostrophe', () => {
    const csv = toCSV([{ date: "=cmd|'/c calc'!A1", load: 100 }]);
    assert.equal(csv.split('\n')[1], "'=cmd|'/c calc'!A1,100");
  });

  test('neutralizes @, + and - formula prefixes in string cells', () => {
    for (const payload of ['@SUM(1+1)', '+cmd', '-2+3']) {
      const csv = toCSV([{ notes: payload }]);
      assert.ok(csv.includes("'" + payload), `expected apostrophe prefix for ${payload}`);
    }
  });

  test('neutralizes tab and CR prefixed payloads', () => {
    for (const payload of ['\t=1+1', '\r=1+1', '\t@SUM(1)']) {
      const csv = toCSV([{ notes: payload }]);
      assert.ok(csv.includes("'" + payload), `expected apostrophe prefix for ${JSON.stringify(payload)}`);
    }
  });

  test('P2-2: neutralizes LF-prefixed formula payloads', () => {
    for (const payload of ['\n=cmd', '\n=1+1', '\n@SUM(1)', '\n+cmd', '\n-1+1']) {
      const csv = toCSV([{ notes: payload }]);
      assert.ok(csv.includes("'" + payload), `expected apostrophe prefix for ${JSON.stringify(payload)}`);
    }
    // LF followed by formula char after other whitespace too
    const csv2 = toCSV([{ notes: ' \n=cmd' }]);
    assert.ok(csv2.includes("' \n=cmd"), 'expected apostrophe for space+LF+=cmd');
  }),

  test('neutralizes payloads hidden after leading whitespace', () => {
    for (const payload of ['  =1+1', ' \t@SUM(1)', '   +cmd']) {
      const csv = toCSV([{ notes: payload }]);
      assert.ok(csv.includes("'" + payload), `expected apostrophe prefix for ${JSON.stringify(payload)}`);
    }
  });

  test('leaves numeric values untouched, including negatives and zero', () => {
    const csv = toCSV([{ a: 42, b: -5, c: 3.14, d: 0 }]);
    assert.equal(csv.split('\n')[1], '42,-5,3.14,0');
  });

  test('leaves ordinary strings and numeric strings untouched', () => {
    const csv = toCSV([{ date: '2026-01-01', notes: 'hard session', load: '500' }]);
    assert.equal(csv.split('\n')[1], '2026-01-01,hard session,500');
  });

  test('P1-4: strict numeric strings like -533.50 stay numeric, formula strings are neutralized', () => {
    // Strict finite numeric strings matching /^-?\d+(\.\d+)?$/ skip the guard
    const csv1 = toCSV([{ readiness: '-533.50' }]);
    assert.equal(csv1.split('\n')[1], '-533.50');
    const csv2 = toCSV([{ readiness: '-5' }]);
    assert.equal(csv2.split('\n')[1], '-5');
    const csv3 = toCSV([{ val: '42' }]);
    assert.equal(csv3.split('\n')[1], '42');
    // Formula-like strings are still neutralized
    const csv4 = toCSV([{ notes: '-1+1' }]);
    assert.ok(csv4.includes("'-1+1"));
    const csv5 = toCSV([{ notes: '+1+1' }]);
    assert.ok(csv5.includes("'+1+1"));
    const csv6 = toCSV([{ notes: '=cmd' }]);
    assert.ok(csv6.includes("'=cmd"));
    const csv7 = toCSV([{ notes: '@SUM' }]);
    assert.ok(csv7.includes("'@SUM"));
    // Actual numbers (not strings) always pass through
    const csv8 = toCSV([{ a: -533.50, b: -5 }]);
    assert.equal(csv8.split('\n')[1], '-533.5,-5');
  });

  test('applies the apostrophe before RFC 4180 quoting', () => {
    const csv = toCSV([{ notes: '=1,2' }]);
    assert.equal(csv.split('\n')[1], '"\'=1,2"');
  });

  test('quotes cells containing a carriage return per RFC 4180', () => {
    const csv = toCSV([{ notes: 'a\rb' }]);
    assert.equal(csv.split('\n')[1], '"a\rb"');
  });

  test('neutralizes hostile header names too', () => {
    const csv = toCSV([{ '=evil': 1 }]);
    assert.equal(csv.split('\n')[0], "'=evil");
    assert.equal(csv.split('\n')[1], '1');
  });

  test('round-trip: parse(toCSV(rows)) preserves data', () => {
    const original = [
      { date: '2026-01-01', load: 500, injury: 0 },
      { date: '2026-01-02', load: 600, injury: 1 },
    ];
    const csv = toCSV(original);
    const { rows } = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].load, 500);
    assert.equal(rows[1].load, 600);
  });
});

describe('csvTemplate()', () => {
  test('returns a non-empty string', () => {
    const t = csvTemplate();
    assert.ok(t.length > 0);
  });

  test('template is parseable by parseCSV', () => {
    const t = csvTemplate();
    const { headers, rows, errors } = parseCSV(t);
    assert.equal(errors.length, 0);
    assert.ok(headers.includes('date'));
    assert.ok(headers.includes('load'));
    assert.ok(rows.length > 0);
  });

  test('template has expected columns', () => {
    const t = csvTemplate();
    const { headers } = parseCSV(t);
    assert.deepEqual(headers, ['date', 'load', 'injury', 'notes']);
  });

  test('template rows have numeric loads', () => {
    const t = csvTemplate();
    const { rows } = parseCSV(t);
    for (const row of rows) {
      assert.equal(typeof row.load, 'number');
    }
  });

  test('template includes at least one injury record', () => {
    const t = csvTemplate();
    const { loads, injuries } = rowsToLoadSeries(parseCSV(t).rows);
    assert.ok(injuries.includes(1));
  });

  test('template has exactly 35 rows (meets >=28 day upload requirement)', () => {
    const t = csvTemplate();
    const { rows } = parseCSV(t);
    assert.equal(rows.length, 35);
  });

  test('template round-trip: generated template passes upload validator (>=28 rows)', () => {
    const t = csvTemplate();
    const { rows, errors } = parseCSV(t);
    assert.equal(errors.length, 0, 'template should parse without errors');
    const { loads, injuries, dates } = rowsToLoadSeries(rows);
    // This mirrors the upload validation in main.js handleCSVUpload
    assert.ok(loads.length >= 28, `template has ${loads.length} rows, need >= 28`);
    assert.equal(loads.length, injuries.length);
    assert.equal(loads.length, dates.length);
  });

  test('template dates are consecutive', () => {
    const t = csvTemplate();
    const { dates } = rowsToLoadSeries(parseCSV(t).rows);
    for (let i = 1; i < dates.length; i++) {
      const prev = new Date(dates[i - 1] + 'T00:00:00Z');
      const cur = new Date(dates[i] + 'T00:00:00Z');
      const diff = (cur - prev) / 86400000;
      assert.equal(diff, 1, `gap between ${dates[i - 1]} and ${dates[i]}`);
    }
  });

  test('template loads are non-negative numbers', () => {
    const t = csvTemplate();
    const { loads } = rowsToLoadSeries(parseCSV(t).rows);
    for (const load of loads) {
      assert.equal(typeof load, 'number');
      assert.ok(load >= 0, `negative load: ${load}`);
    }
  });

  test('template is deterministic', () => {
    const t1 = csvTemplate();
    const t2 = csvTemplate();
    assert.equal(t1, t2);
  });
});

describe('sRPE mode (duration_min * rpe)', () => {
  test('parses CSV with duration_min and rpe columns', () => {
    const text = 'date,duration_min,rpe,injury\n2026-01-01,60,5,0\n2026-01-02,90,8,1';
    const { headers, rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    assert.equal(rows.length, 2);
    assert.deepEqual(headers, ['date', 'duration_min', 'rpe', 'injury']);
  });

  test('computes load = duration_min * rpe (Foster sRPE)', () => {
    const text = 'date,duration_min,rpe\n2026-01-01,60,5\n2026-01-02,90,8\n2026-01-03,45,3';
    const { rows } = parseCSV(text);
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [300, 720, 135]);
  });

  test('supports "duration" as alternative column name', () => {
    const text = 'date,duration,rpe\n2026-01-01,60,5\n2026-01-02,90,8';
    const { rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [300, 720]);
  });

  test('supports "minutes" as alternative column name', () => {
    const text = 'date,minutes,rpe\n2026-01-01,60,5';
    const { rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [300]);
  });

  test('supports "session_rpe" as alternative rpe column name', () => {
    const text = 'date,duration_min,session_rpe\n2026-01-01,60,5';
    const { rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [300]);
  });

  test('sRPE mode with injury column', () => {
    const text = 'date,duration_min,rpe,injury\n2026-01-01,60,5,0\n2026-01-02,90,8,1\n2026-01-03,45,3,0';
    const { rows } = parseCSV(text);
    const { loads, injuries, dates } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [300, 720, 135]);
    assert.deepEqual(injuries, [0, 1, 0]);
    assert.deepEqual(dates, ['2026-01-01', '2026-01-02', '2026-01-03']);
  });

  test('invalid duration produces error', () => {
    const text = 'date,duration_min,rpe\n2026-01-01,abc,5\n2026-01-02,60,8';
    const { rows, errors } = parseCSV(text);
    assert.equal(rows.length, 1);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes('abc'));
  });

  test('invalid rpe produces error', () => {
    const text = 'date,duration_min,rpe\n2026-01-01,60,xyz\n2026-01-02,60,8';
    const { rows, errors } = parseCSV(text);
    assert.equal(rows.length, 1);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes('xyz'));
  });

  test('raw load mode still works when load column present', () => {
    const text = 'date,load,injury\n2026-01-01,500,0\n2026-01-02,600,1';
    const { rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [500, 600]);
  });

  test('load column takes priority over sRPE columns when both present', () => {
    const text = 'date,load,duration_min,rpe\n2026-01-01,999,60,5';
    const { rows } = parseCSV(text);
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [999]);
  });

  test('case-insensitive sRPE column detection', () => {
    const text = 'Date,DURATION_MIN,RPE\n2026-01-01,60,5';
    const { rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [300]);
  });

  test('decimal duration and rpe values', () => {
    const text = 'date,duration_min,rpe\n2026-01-01,45.5,7.5';
    const { rows } = parseCSV(text);
    const { loads } = rowsToLoadSeries(rows);
    assert.ok(Math.abs(loads[0] - 341.25) < 1e-10);
  });

  test('rejects RPE > 10 (Borg CR10 scale maximum)', () => {
    const { rows, errors } = parseCSV(
      'date,duration_min,rpe\n2026-01-01,60,11\n2026-01-02,60,10\n2026-01-03,60,5'
    );
    assert.equal(rows.length, 2);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes('exceeds maximum 10'));
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [600, 300]);
  });

  test('zero duration gives zero load', () => {
    const text = 'date,duration_min,rpe\n2026-01-01,0,8';
    const { rows } = parseCSV(text);
    const { loads } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [0]);
  });
});

describe('escapeHtml()', () => {
  test('escapes all five HTML-special characters', () => {
    assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  });

  test('leaves safe strings unchanged', () => {
    assert.equal(escapeHtml('2026-01-05'), '2026-01-05');
    assert.equal(escapeHtml('Varsity Basketball Guard'), 'Varsity Basketball Guard');
    assert.equal(escapeHtml(''), '');
  });

  test('neutralizes an img onerror XSS payload in a CSV date field', () => {
    const payload = '<img src=x onerror=alert(1)>';
    const escaped = escapeHtml(payload);
    assert.equal(escaped, '&lt;img src=x onerror=alert(1)&gt;');
    assert.ok(!escaped.includes('<img'), 'escaped output must not contain a raw <img tag');
    assert.ok(!escaped.includes('<'), 'escaped output must not contain any raw < character');
  });

  test('neutralizes a script tag XSS payload', () => {
    const escaped = escapeHtml('<script>alert(1)</script>');
    assert.ok(!escaped.includes('<script'), 'must not contain a raw <script tag');
    assert.ok(escaped.includes('&lt;script&gt;'));
  });

  test('CSV with XSS payload in date column: raw data stays clean, escapeHtml neutralizes at sink', () => {
    // Raw data arrays must stay unmodified so CSV exports and analytics stay clean.
    // P1-1: both rows use non-ISO date strings so the file stays on the legacy
    // undated path (mixing dated and undated rows is now rejected upstream).
    const text = 'date,load,injury\n<img src=x onerror=alert(1)>,500,0\nnot-a-date,600,1';
    const { rows } = parseCSV(text);
    const { dates } = rowsToLoadSeries(rows);
    // Raw date string is preserved as-is (not mutated at the source)
    assert.equal(dates[0], '<img src=x onerror=alert(1)>');
    // But escapeHtml at the HTML sink neutralizes it
    const sunk = `<tr><td>${escapeHtml(dates[0])}</td></tr>`;
    assert.ok(sunk.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!sunk.includes('<img'), 'HTML sink must not contain a raw <img tag');
  });

  test('escapeHtml handles non-string inputs safely', () => {
    assert.equal(escapeHtml(null), 'null');
    assert.equal(escapeHtml(undefined), 'undefined');
    assert.equal(escapeHtml(42), '42');
    assert.equal(escapeHtml(0), '0');
  });

  test('double-escaping is idempotent-safe: already-escaped entities are re-escaped', () => {
    // escapeHtml escapes & first, so pre-escaped input gets & re-encoded.
    // This is correct behavior: the function is applied exactly once at each sink.
    const once = escapeHtml('<b>');
    assert.equal(once, '&lt;b&gt;');
    const twice = escapeHtml(once);
    assert.equal(twice, '&amp;lt;b&amp;gt;');
  });
});

// ============================================================
// P1-3: Full CSV date & multi-line handling
// ============================================================
describe('P1-3: character-by-character parsing and date handling', () => {
  test('quoted multi-line notes never split rows', () => {
    const text = 'date,load,notes\n2026-01-01,500,"line1\nline2\nline3"\n2026-01-02,600,ok';
    const { rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].notes, 'line1\nline2\nline3');
    assert.equal(rows[0].load, 500);
    assert.equal(rows[1].load, 600);
  });

  test('quoted multi-line notes with commas and quotes', () => {
    const text = 'date,load,notes\n2026-01-01,500,"hard, said ""go""\nthen rest"\n2026-01-02,600,fine';
    const { rows, errors } = parseCSV(text);
    assert.equal(errors.length, 0);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].notes, 'hard, said "go"\nthen rest');
  });

  test('newest-first CSV is reordered ascending', () => {
    const rows = [
      { date: '2026-01-03', load: 300 },
      { date: '2026-01-01', load: 100 },
      { date: '2026-01-02', load: 200 },
    ];
    const { loads, dates, reordered, notice } = rowsToLoadSeries(rows);
    assert.deepEqual(dates, ['2026-01-01', '2026-01-02', '2026-01-03']);
    assert.deepEqual(loads, [100, 200, 300]);
    assert.equal(reordered, true);
    assert.ok(notice.includes('reordered'));
  });

  test('omitted rest days are filled with 0 load', () => {
    const rows = [
      { date: '2026-01-01', load: 500 },
      { date: '2026-01-04', load: 600 },
    ];
    const { loads, dates, filledGapDays, notice } = rowsToLoadSeries(rows);
    assert.deepEqual(dates, ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']);
    assert.deepEqual(loads, [500, 0, 0, 600]);
    assert.equal(filledGapDays, 2);
    assert.ok(notice.includes('filled with 0 load'));
  });

  test('same-day double sessions are summed into one daily total', () => {
    const rows = [
      { date: '2026-01-01', load: 300, injury: '0' },
      { date: '2026-01-01', load: 200, injury: '0' },
      { date: '2026-01-02', load: 500, injury: '0' },
    ];
    const { loads, dates, mergedSameDayCount, notice } = rowsToLoadSeries(rows);
    assert.deepEqual(dates, ['2026-01-01', '2026-01-02']);
    assert.deepEqual(loads, [500, 500]);
    assert.equal(mergedSameDayCount, 1);
    assert.ok(notice.includes('merged'));
  });

  test('same-day merge: injury=1 wins over injury=0', () => {
    const rows = [
      { date: '2026-01-01', load: 300, injury: '0' },
      { date: '2026-01-01', load: 200, injury: '1' },
    ];
    const { injuries } = rowsToLoadSeries(rows);
    assert.deepEqual(injuries, [1]);
  });

  test('calendar days count for 28-day minimum (gap-filled)', () => {
    // 10 logged rows spanning 35 calendar days should pass the 28-day minimum
    const rows = [];
    for (let i = 0; i < 10; i++) {
      const d = new Date('2026-01-01T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + i * 4);
      rows.push({ date: d.toISOString().slice(0, 10), load: 500 });
    }
    const { loads, filledGapDays } = rowsToLoadSeries(rows);
    assert.ok(loads.length >= 28, `expected >= 28 calendar days, got ${loads.length}`);
    assert.ok(filledGapDays > 0);
  });

  test('non-ISO dates fall back to legacy sequential order', () => {
    const rows = [
      { date: 'day1', load: 100 },
      { date: 'day2', load: 200 },
    ];
    const { loads, dates, reordered, filledGapDays } = rowsToLoadSeries(rows);
    assert.deepEqual(loads, [100, 200]);
    assert.deepEqual(dates, ['day1', 'day2']);
    assert.equal(reordered, false);
    assert.equal(filledGapDays, 0);
  });

  test('isISODate validates format and real calendar dates', () => {
    assert.equal(isISODate('2026-01-15'), true);
    assert.equal(isISODate('2026-02-30'), false); // not a real date
    assert.equal(isISODate('01-15-2026'), false);
    assert.equal(isISODate('2026-1-5'), false);
    assert.equal(isISODate(''), false);
    assert.equal(isISODate(null), false);
  });
});

// ============================================================
// v15: buildUploadDiagnostics - row-level causes at the 28-day gate
// ============================================================
describe('buildUploadDiagnostics()', () => {
  test('reports valid-day count and minDays for a clean short file', () => {
    const text = 'date,load\n2026-01-01,500\n2026-01-02,600';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.equal(d.validDays, 2);
    assert.equal(d.minDays, 28);
    assert.equal(d.skippedRows, 0);
    assert.equal(d.invalidDateCount, 0);
    assert.equal(d.mergedSameDayCount, 0);
    assert.deepEqual(d.missingColumns, []);
    assert.ok(d.summary.includes('Need at least 28 calendar days'));
    assert.ok(d.summary.includes('got 2'));
  });

  test('surfaces row-level parse errors with row numbers and reasons', () => {
    const text = 'date,load\n2026-01-01,abc\n2026-01-02,-5\n2026-01-03,300';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.equal(d.skippedRows, 2);
    assert.equal(d.skippedDetails.length, 2);
    assert.ok(d.skippedDetails[0].includes('Row 2'));
    assert.ok(d.skippedDetails[0].includes('abc'));
    assert.ok(d.skippedDetails[1].includes('Row 3'));
    assert.ok(d.summary.includes('2 rows skipped'));
    assert.ok(d.summary.includes('Row 2'));
  });

  test('caps skippedDetails at 5 and notes the remainder', () => {
    const lines = ['date,load'];
    for (let i = 0; i < 8; i++) lines.push(`2026-01-0${i + 1},bad`);
    const parseResult = parseCSV(lines.join('\n'));
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.equal(d.skippedRows, 8);
    assert.equal(d.skippedDetails.length, 5);
    assert.ok(d.summary.includes('and 3 more'));
  });

  test('reports malformed (non-ISO) dates via invalidDateCount', () => {
    const text = 'date,load\n01/15/2026,500\n2026-01-02,600';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.equal(d.invalidDateCount, 1);
    assert.ok(d.summary.includes('malformed dates'));
    assert.ok(d.summary.includes('YYYY-MM-DD'));
  });

  test('reports duplicate dates via mergedSameDayCount', () => {
    const text = 'date,load\n2026-01-01,300\n2026-01-01,200\n2026-01-02,500';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.equal(d.mergedSameDayCount, 1);
    assert.ok(d.summary.includes('duplicate date'));
  });

  test('detects a missing date column', () => {
    const text = 'load,notes\n500,hello\n600,world';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.ok(d.missingColumns.includes('date'));
    assert.ok(d.summary.includes('Missing required column'));
    assert.ok(d.summary.includes('date'));
  });

  test('detects missing load column when no sRPE columns present', () => {
    const text = 'date,notes\n2026-01-01,hello\n2026-01-02,world';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.ok(d.missingColumns.some((c) => c.includes('load')));
    assert.ok(d.summary.includes('Missing required column'));
  });

  test('does not flag missing load when sRPE columns are present', () => {
    const text = 'date,duration_min,rpe\n2026-01-01,60,5\n2026-01-02,90,8';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.deepEqual(d.missingColumns, []);
  });

  test('valid CSV at or above 28 days produces no error components', () => {
    const t = csvTemplate();
    const parseResult = parseCSV(t);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.ok(d.validDays >= 28);
    assert.equal(d.skippedRows, 0);
    assert.equal(d.invalidDateCount, 0);
    assert.deepEqual(d.missingColumns, []);
    // Summary still states the requirement and the (sufficient) count
    assert.ok(d.summary.includes('Need at least 28 calendar days'));
  });

  test('summary is plain text with no HTML tags (safe for textContent)', () => {
    const text = 'date,load\n<script>alert(1)</script>,500\n2026-01-02,abc';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    // The summary may contain the raw string but must not contain raw HTML
    // tags that would be parsed if sinked via innerHTML. Since main.js uses
    // textContent, the raw string is displayed as-is (inert). We assert the
    // summary is a plain string with no markup introduced by the function.
    assert.equal(typeof d.summary, 'string');
    assert.ok(!d.summary.includes('<div'));
    assert.ok(!d.summary.includes('<span'));
  });

  test('handles null/undefined inputs gracefully', () => {
    const d = buildUploadDiagnostics(null, null, 28);
    assert.equal(d.validDays, 0);
    assert.equal(d.skippedRows, 0);
    assert.ok(d.summary.includes('got 0'));
  });

  test('combines multiple causes into one concise summary', () => {
    const text = 'date,load\n2026-01-01,abc\n01/02/2026,300\n2026-01-03,200\n2026-01-03,100';
    const parseResult = parseCSV(text);
    const seriesResult = rowsToLoadSeries(parseResult.rows);
    const d = buildUploadDiagnostics(parseResult, seriesResult, 28);
    assert.ok(d.summary.includes('Need at least 28'));
    assert.ok(d.summary.includes('row') && d.summary.includes('skipped'));
    assert.ok(d.summary.includes('malformed dates') || d.summary.includes('duplicate'));
  });
});
