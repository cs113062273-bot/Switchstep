import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

// The history shown under "Elevators out now" comes from scripts/notice-history.py.
// Its totals must agree with each other and with the alert audit's period.
const history = JSON.parse(readFileSync(new URL('../public/data/notice-history.json', import.meta.url), 'utf8'));
const sum = rows => rows.reduce((total, row) => total + row.alerts, 0);

test('monthly and yearly notice counts add up to the distinct alerts in the archive', () => {
  assert.equal(sum(history.months), history.alerts);
  assert.equal(sum(history.years), history.alerts);
});

test('the monthly series has no gaps, so empty months show as zero', () => {
  const keys = history.months.map(row => row.month);
  for (let i = 1; i < keys.length; i++) {
    const [y, m] = keys[i - 1].split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    assert.equal(keys[i], next);
  }
  assert.equal(keys[0], history.period[0]);
  assert.equal(keys.at(-1), history.period[1]);
});

test('the busiest day is one of the recorded days and no larger than its month', () => {
  const month = history.months.find(row => row.month === history.busiestDay.day.slice(0, 7));
  assert.ok(month, 'busiest day falls outside the monthly series');
  assert.ok(history.busiestDay.alerts <= month.alerts);
  assert.ok(history.busiestDay.alerts <= Math.max(...history.months.map(row => row.alerts)));
});

test('every chronic elevator is named and has at least as many notices as the next one', () => {
  const counts = history.chronic.map(row => row.alerts);
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
  for (const row of history.chronic) assert.ok(row.name.includes(row.lift), `unnamed elevator #${row.lift}`);
});
