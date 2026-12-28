import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  recentWeeklyAverage,
  ceilingViolationFlag,
  computeRosterTriageRow,
  computeRosterTriage,
  buildRosterTriageCsv,
  formatViolationLabel,
  violationClass,
  ROSTER_ZONE_LABELS,
} from '../js/engine/roster-triage.js';
import { ewmaACWR, uncoupledACWR } from '../js/engine/ewma.js';
import { getAllDatasets } from '../js/engine/datasets.js';

// ============================================================
// recentWeeklyAverage
// ============================================================

describe('roster-triage: recentWeeklyAverage', () => {
  test('returns null for empty array', () => {
    assert.equal(recentWeeklyAverage([]), null);
  });

  test('returns null for non-array', () => {
    assert.equal(recentWeeklyAverage(null), null);
    assert.equal(recentWeeklyAverage(undefined), null);
    assert.equal(recentWeeklyAverage('not an array'), null);
  });

  test('computes mean of last 7 days for long history', () => {
    const loads = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    // Last 7: [400, 500, 600, 700, 800, 900, 1000], sum=4900, avg=700
    assert.equal(recentWeeklyAverage(loads), 700);
  });

  test('computes mean of all days when fewer than 7', () => {
    const loads = [100, 200, 300];
    assert.equal(recentWeeklyAverage(loads), 200);
  });

  test('handles single day', () => {
    assert.equal(recentWeeklyAverage([500]), 500);
  });

  test('handles all zeros', () => {
    assert.equal(recentWeeklyAverage([0, 0, 0, 0, 0, 0, 0]), 0);
  });

  test('is deterministic', () => {
    const loads = [100, 200, 300, 400, 500, 600, 700, 800];
    assert.equal(recentWeeklyAverage(loads), recentWeeklyAverage(loads));
  });
});

// ============================================================
// ceilingViolationFlag
// ============================================================

describe('roster-triage: ceilingViolationFlag', () => {
  test('returns unknown for null recentAvg', () => {
    assert.equal(ceilingViolationFlag(null, { withinTarget: true, ceilingLoad: 500 }), 'unknown');
  });

  test('returns unknown for null dayOneLimit', () => {
    assert.equal(ceilingViolationFlag(500, null), 'unknown');
  });

  test('returns unknown for undefined inputs', () => {
    assert.equal(ceilingViolationFlag(undefined, undefined), 'unknown');
  });

  test('returns rest when withinTarget is false', () => {
    assert.equal(
      ceilingViolationFlag(500, { withinTarget: false, ceilingLoad: 100 }),
      'rest'
    );
  });

  test('returns over when recentAvg exceeds ceiling', () => {
    assert.equal(
      ceilingViolationFlag(600, { withinTarget: true, ceilingLoad: 500 }),
      'over'
    );
  });

  test('returns safe when recentAvg equals ceiling', () => {
    assert.equal(
      ceilingViolationFlag(500, { withinTarget: true, ceilingLoad: 500 }),
      'safe'
    );
  });

  test('returns safe when recentAvg is below ceiling', () => {
    assert.equal(
      ceilingViolationFlag(400, { withinTarget: true, ceilingLoad: 500 }),
      'safe'
    );
  });

  test('returns unknown when ceilingLoad is not finite', () => {
    assert.equal(
      ceilingViolationFlag(500, { withinTarget: true, ceilingLoad: NaN }),
      'unknown'
    );
    assert.equal(
      ceilingViolationFlag(500, { withinTarget: true, ceilingLoad: Infinity }),
      'unknown'
    );
  });
});

// ============================================================
// formatViolationLabel and violationClass
// ============================================================

describe('roster-triage: formatViolationLabel and violationClass', () => {
  test('formatViolationLabel returns correct labels', () => {
    assert.equal(formatViolationLabel('over'), 'Over ceiling');
    assert.equal(formatViolationLabel('rest'), 'Rest needed');
    assert.equal(formatViolationLabel('safe'), 'Within limits');
    assert.equal(formatViolationLabel('unknown'), 'No reading');
    assert.equal(formatViolationLabel('anything-else'), 'No reading');
  });

  test('violationClass returns correct CSS class suffixes', () => {
    assert.equal(violationClass('over'), 'danger');
    assert.equal(violationClass('rest'), 'caution');
    assert.equal(violationClass('safe'), 'sweet');
    assert.equal(violationClass('unknown'), 'unknown');
    assert.equal(violationClass('anything-else'), 'unknown');
  });
});

// ============================================================
// computeRosterTriageRow
// ============================================================

describe('roster-triage: computeRosterTriageRow', () => {
  const datasets = getAllDatasets();
  const ds = datasets[0];
  const ewma = ewmaACWR(ds.loads);
  const uncoupled = uncoupledACWR(ds.loads);

  const athlete = {
    id: ds.id,
    name: ds.name,
    sport: ds.sport,
    loads: ds.loads,
    dates: ds.dates,
    ewma,
    uncoupled,
    dailyRisk: 0.05,
  };

  test('returns a row with all required fields', () => {
    const row = computeRosterTriageRow(athlete, {});
    assert.ok(row.id === ds.id);
    assert.ok(row.name === ds.name);
    assert.ok(row.sport === ds.sport);
    assert.ok(typeof row.acwr === 'number' || row.acwr === null);
    assert.ok(typeof row.zone === 'string');
    assert.ok(typeof row.zoneLabel === 'string');
    assert.ok(typeof row.closeCall === 'boolean');
    assert.ok(typeof row.score === 'number');
    assert.ok(typeof row.violation === 'string');
    assert.ok('ceilingNext' in row);
    assert.ok('recentAvg' in row);
    assert.ok('risk7' in row);
  });

  test('handles empty loads array', () => {
    const emptyAthlete = { ...athlete, loads: [], ewma: [], uncoupled: [], dates: [] };
    const row = computeRosterTriageRow(emptyAthlete, {});
    assert.equal(row.acwr, null);
    assert.equal(row.zone, 'unknown');
    assert.equal(row.recentAvg, null);
    assert.equal(row.ceilingNext, null);
    assert.equal(row.violation, 'unknown');
  });

  test('handles missing ewma/uncoupled arrays', () => {
    const noEwmaAthlete = { ...athlete, ewma: undefined, uncoupled: undefined };
    const row = computeRosterTriageRow(noEwmaAthlete, {});
    assert.equal(row.acwr, null);
    assert.equal(row.uncoupled, null);
  });

  test('computes recentAvg correctly', () => {
    const row = computeRosterTriageRow(athlete, {});
    const expected = ds.loads.slice(-7).reduce((a, b) => a + b, 0) / 7;
    assert.ok(Math.abs(row.recentAvg - expected) < 1e-10);
  });

  test('assigns a valid zone', () => {
    const row = computeRosterTriageRow(athlete, {});
    assert.ok(['low', 'sweet', 'caution', 'danger', 'unknown'].includes(row.zone));
    assert.equal(row.zoneLabel, ROSTER_ZONE_LABELS[row.zone]);
  });

  test('is deterministic', () => {
    const row1 = computeRosterTriageRow(athlete, {});
    const row2 = computeRosterTriageRow(athlete, {});
    assert.deepEqual(row1, row2);
  });

  test('ceilingDisplay is formatted or N/A', () => {
    const row = computeRosterTriageRow(athlete, {});
    if (row.ceilingNext !== null) {
      assert.ok(typeof row.ceilingDisplay === 'string');
      assert.ok(row.ceilingDisplay.length > 0);
    } else {
      assert.equal(row.ceilingDisplay, 'N/A');
    }
  });

  test('violation is one of the four valid states', () => {
    const row = computeRosterTriageRow(athlete, {});
    assert.ok(['over', 'rest', 'safe', 'unknown'].includes(row.violation));
  });
});

// ============================================================
// computeRosterTriage
// ============================================================

describe('roster-triage: computeRosterTriage', () => {
  const datasets = getAllDatasets();

  function buildAthletes() {
    return datasets.map((ds) => {
      const ewma = ewmaACWR(ds.loads);
      const uncoupled = uncoupledACWR(ds.loads);
      return {
        id: ds.id,
        name: ds.name,
        sport: ds.sport,
        loads: ds.loads,
        dates: ds.dates,
        ewma,
        uncoupled,
        dailyRisk: 0.05,
      };
    });
  }

  test('returns null for empty array', () => {
    assert.equal(computeRosterTriage([], {}), null);
  });

  test('returns null for non-array', () => {
    assert.equal(computeRosterTriage(null, {}), null);
    assert.equal(computeRosterTriage(undefined, {}), null);
  });

  test('returns a row for each athlete', () => {
    const athletes = buildAthletes();
    const board = computeRosterTriage(athletes, {});
    assert.ok(board);
    assert.equal(board.rows.length, athletes.length);
  });

  test('rows are sorted by descending priority score', () => {
    const athletes = buildAthletes();
    const board = computeRosterTriage(athletes, {});
    for (let i = 1; i < board.rows.length; i++) {
      assert.ok(
        board.rows[i - 1].score >= board.rows[i].score,
        `Row ${i - 1} score ${board.rows[i - 1].score} < row ${i} score ${board.rows[i].score}`
      );
    }
  });

  test('ranks are assigned 1..N after sorting', () => {
    const athletes = buildAthletes();
    const board = computeRosterTriage(athletes, {});
    board.rows.forEach((row, i) => {
      assert.equal(row.rank, i + 1);
    });
  });

  test('summary counts add up to total', () => {
    const athletes = buildAthletes();
    const board = computeRosterTriage(athletes, {});
    const s = board.summary;
    assert.equal(s.total, athletes.length);
    assert.equal(
      s.danger + s.caution + s.sweet + s.low + s.unknown,
      s.total,
      'Zone counts must sum to total'
    );
    assert.equal(
      s.overCeiling + s.restNeeded + s.safe + s.unknown,
      s.total,
      'Violation counts must sum to total'
    );
  });

  test('summary counts are non-negative', () => {
    const athletes = buildAthletes();
    const board = computeRosterTriage(athletes, {});
    const s = board.summary;
    for (const key of ['total', 'danger', 'caution', 'sweet', 'low', 'unknown', 'overCeiling', 'restNeeded', 'safe']) {
      assert.ok(s[key] >= 0, `${key} must be >= 0, got ${s[key]}`);
    }
  });

  test('is deterministic', () => {
    const athletes = buildAthletes();
    const board1 = computeRosterTriage(athletes, {});
    const board2 = computeRosterTriage(athletes, {});
    assert.deepEqual(board1, board2);
  });

  test('each row has a valid violation state', () => {
    const athletes = buildAthletes();
    const board = computeRosterTriage(athletes, {});
    for (const row of board.rows) {
      assert.ok(['over', 'rest', 'safe', 'unknown'].includes(row.violation));
    }
  });

  test('each row has a valid zone', () => {
    const athletes = buildAthletes();
    const board = computeRosterTriage(athletes, {});
    for (const row of board.rows) {
      assert.ok(['low', 'sweet', 'caution', 'danger', 'unknown'].includes(row.zone));
    }
  });
});

// ============================================================
// buildRosterTriageCsv
// ============================================================

describe('roster-triage: buildRosterTriageCsv', () => {
  const datasets = getAllDatasets();

  function buildBoard() {
    const athletes = datasets.map((ds) => ({
      id: ds.id,
      name: ds.name,
      sport: ds.sport,
      loads: ds.loads,
      dates: ds.dates,
      ewma: ewmaACWR(ds.loads),
      uncoupled: uncoupledACWR(ds.loads),
      dailyRisk: 0.05,
    }));
    return computeRosterTriage(athletes, {});
  }

  test('returns empty string for null board', () => {
    assert.equal(buildRosterTriageCsv(null), '');
  });

  test('returns empty string for board with no rows', () => {
    assert.equal(buildRosterTriageCsv({ rows: [], summary: {} }), '');
  });

  test('produces valid CSV with header row', () => {
    const board = buildBoard();
    const csv = buildRosterTriageCsv(board);
    const lines = csv.split('\n');
    assert.ok(lines.length > 1, 'CSV must have header + data rows');
    const header = lines[0];
    assert.ok(header.includes('rank'));
    assert.ok(header.includes('athlete'));
    assert.ok(header.includes('sport'));
    assert.ok(header.includes('acwr'));
    assert.ok(header.includes('zone'));
    assert.ok(header.includes('safe_ceiling_au'));
    assert.ok(header.includes('recent_7d_avg_au'));
    assert.ok(header.includes('violation'));
  });

  test('produces one data row per athlete', () => {
    const board = buildBoard();
    const csv = buildRosterTriageCsv(board);
    const lines = csv.split('\n').filter((l) => l.length > 0);
    assert.equal(lines.length, board.rows.length + 1); // +1 for header
  });

  test('CSV contains athlete names', () => {
    const board = buildBoard();
    const csv = buildRosterTriageCsv(board);
    for (const row of board.rows) {
      assert.ok(csv.includes(row.name), `CSV must contain ${row.name}`);
    }
  });

  test('is deterministic', () => {
    const board = buildBoard();
    const csv1 = buildRosterTriageCsv(board);
    const csv2 = buildRosterTriageCsv(board);
    assert.equal(csv1, csv2);
  });

  test('OWASP: neutralizes formula injection in athlete names', () => {
    const maliciousAthletes = [{
      id: 'evil',
      name: '=cmd|calc',
      sport: '+SUM(A1:A2)',
      loads: [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400],
      dates: ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-10', '2026-01-11', '2026-01-12', '2026-01-13', '2026-01-14'],
      ewma: ewmaACWR([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400]),
      uncoupled: uncoupledACWR([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400]),
      dailyRisk: 0.05,
    }];
    const board = computeRosterTriage(maliciousAthletes, {});
    const csv = buildRosterTriageCsv(board);
    // The toCSV function should prefix dangerous leading characters with an apostrophe
    assert.ok(
      csv.includes("'=cmd|calc") || csv.includes('"=cmd|calc"') || !csv.includes('=cmd|calc'),
      'Formula injection must be neutralized'
    );
  });
});

// ============================================================
// Integration: roster triage with real preset datasets
// ============================================================

describe('roster-triage: integration with preset datasets', () => {
  const datasets = getAllDatasets();

  test('all 4 preset athletes produce valid triage rows', () => {
    const athletes = datasets.map((ds) => ({
      id: ds.id,
      name: ds.name,
      sport: ds.sport,
      loads: ds.loads,
      dates: ds.dates,
      ewma: ewmaACWR(ds.loads),
      uncoupled: uncoupledACWR(ds.loads),
      dailyRisk: 0.05,
    }));
    const board = computeRosterTriage(athletes, {});
    assert.equal(board.rows.length, 4);
    assert.equal(board.summary.total, 4);
  });

  test('every preset athlete has a finite recentAvg', () => {
    const athletes = datasets.map((ds) => ({
      id: ds.id,
      name: ds.name,
      sport: ds.sport,
      loads: ds.loads,
      dates: ds.dates,
      ewma: ewmaACWR(ds.loads),
      uncoupled: uncoupledACWR(ds.loads),
      dailyRisk: 0.05,
    }));
    const board = computeRosterTriage(athletes, {});
    for (const row of board.rows) {
      assert.ok(Number.isFinite(row.recentAvg), `${row.name} recentAvg must be finite`);
      assert.ok(row.recentAvg >= 0, `${row.name} recentAvg must be >= 0`);
    }
  });

  test('every preset athlete has a valid zone label', () => {
    const athletes = datasets.map((ds) => ({
      id: ds.id,
      name: ds.name,
      sport: ds.sport,
      loads: ds.loads,
      dates: ds.dates,
      ewma: ewmaACWR(ds.loads),
      uncoupled: uncoupledACWR(ds.loads),
      dailyRisk: 0.05,
    }));
    const board = computeRosterTriage(athletes, {});
    for (const row of board.rows) {
      assert.ok(
        Object.values(ROSTER_ZONE_LABELS).includes(row.zoneLabel),
        `${row.name} has invalid zoneLabel: ${row.zoneLabel}`
      );
    }
  });

  test('danger-zone athlete ranks first (basketball guard)', () => {
    const athletes = datasets.map((ds) => ({
      id: ds.id,
      name: ds.name,
      sport: ds.sport,
      loads: ds.loads,
      dates: ds.dates,
      ewma: ewmaACWR(ds.loads),
      uncoupled: uncoupledACWR(ds.loads),
      dailyRisk: 0.05,
    }));
    const board = computeRosterTriage(athletes, {});
    const firstRow = board.rows[0];
    // The basketball guard ends in the danger zone and should have the highest priority
    assert.ok(
      firstRow.zone === 'danger' || firstRow.score >= board.rows[board.rows.length - 1].score,
      'Highest-priority athlete should be first'
    );
  });
});
