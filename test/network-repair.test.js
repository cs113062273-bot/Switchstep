import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { nativeGraph } from '../scripts/native.mjs';
import { getStation, stationList } from '../src/graph.js';
import { journeyPlan, networkAt } from '../src/network-journey.js';
import { repairPlan, servedPlatformIds, servedPlatforms } from '../src/network-repair.js';

const { query } = nativeGraph(fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
const stations = stationList(query);
const lifts = query('MATCH (f:Lift) RETURN f.key AS key ORDER BY key').map(row => row.key);
const at = Math.floor(Date.parse('2026-12-08T12:00:00-05:00') / 1000);
const closed = [lifts[3], lifts[40], lifts[90], lifts[150]];

test('the repair order is consistent with the structural measure on the real store', () => {
  const open = networkAt(query, at, []).network;
  const shut = new Set(closed);
  const current = servedPlatforms(open, shut);
  const all = servedPlatforms(open, new Set());
  assert(all >= current && current > 0 && all > current, 'Reopening every lift can only add served platforms');
  const plan = repairPlan(open, closed, { budget: 2 });
  assert.equal(plan.current, current);
  assert.equal(plan.allOpen, all);
  assert.equal(plan.plan.budget, 2);
  assert(plan.plan.reopen.length <= 2, 'The plan stays within the budget');
  assert(plan.plan.reopen.every(key => shut.has(key)), 'Only closed lifts can be reopened');
  assert.equal(plan.plan.served, servedPlatforms(open, new Set(closed.filter(key => !plan.plan.reopen.includes(key)))));
  assert.equal(plan.restoredByPlan, plan.plan.served - current);
  assert(plan.plan.served >= current);
  for (let i = 1; i < plan.ranking.length; i++) assert(plan.ranking[i - 1].restored >= plan.ranking[i].restored);
  // Exhaustive search: no two lifts together restore more than the plan.
  for (let a = 0; a < closed.length; a++) for (let b = a + 1; b < closed.length; b++) {
    const served = servedPlatforms(open, new Set(closed.filter((_, index) => index !== a && index !== b)));
    assert(served <= plan.plan.served, `Pair ${a},${b} restores more than the plan`);
  }
});

test('a platform a walk-only timed journey reaches from its own station entrance is counted as served', () => {
  const open = networkAt(query, at, []).network;
  const { network: timed, seconds } = networkAt(query, at, closed);
  const served = servedPlatformIds(open, new Set(closed));
  let checked = 0;
  for (const station of stations) {
    const points = getStation(query, station.id).points;
    const platforms = new Set(points.filter(point => point.kind === 'Platform').map(point => point.id));
    const origin = points.find(point => point.kind === 'Entrance' && point.accessible)?.id;
    if (!platforms.size || !origin) continue;
    const plan = journeyPlan(timed, origin, platforms, seconds, { maxRides: 0 });
    if (!plan) continue;
    checked++;
    assert(served.has(plan.to.id), `${plan.to.name} is reached on foot but not counted as served`);
  }
  assert(checked > 0, 'Some platforms were reached on foot');
});
