import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { nativeGraph } from '../scripts/native.mjs';
import { getStation, stationList } from '../src/graph.js';
import { journeyPlan, networkAt, networkReach } from '../src/network-journey.js';
import { turnbacks } from '../src/network-view.js';

const ride = (route, from, to) => ({ type: 'ride', route, from: { station: from, stationName: from }, to: { station: to, stationName: to } });

test('a ride out and back on the same line is reported as a turnback', () => {
  const found = turnbacks([ride('Orange Line', 'DC', 'Back Bay'), ride('Orange Line', 'Back Bay', 'DC')]);
  assert.deepEqual(found, [{ route: 'Orange Line', station: 'DC' }]);
  assert.deepEqual(turnbacks([ride('Orange Line', 'DC', 'Back Bay'), ride('Red Line', 'Back Bay', 'DC')]), []);
});

test('a journey on the real schedule chains its legs and never boards before it alights', () => {
  const { query } = nativeGraph(fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
  const stations = stationList(query);
  const dwntwn = stations.find(item => item.name === 'Downtown Crossing').id;
  const harvard = stations.find(item => item.name === 'Harvard').id;
  const entrance = getStation(query, dwntwn).points.find(point => point.kind === 'Entrance' && point.accessible).id;
  const exits = new Set(getStation(query, harvard).points.filter(point => point.kind === 'Entrance' && point.accessible).map(point => point.id));
  const at = Math.floor(Date.parse('2026-12-08T12:00:00-05:00') / 1000);
  const { network, seconds } = networkAt(query, at, []);
  const plan = journeyPlan(network, entrance, exits, seconds);
  assert(plan, 'Downtown Crossing to Harvard has a step-free journey on the 2026-12-08 schedule');
  assert.equal(plan.arrival - plan.departure, plan.seconds);
  let clock = plan.departure;
  for (const leg of plan.legs) {
    assert(leg.start == null || leg.start >= clock - 1e-9, 'a leg starts before the previous one ends');
    clock = leg.end;
    if (leg.type === 'walk') assert.equal(leg.end - leg.start, leg.seconds);
  }
  assert.equal(clock, plan.arrival);
  assert(exits.has(plan.to.id), 'the journey ends at a street exit of the destination');
  const reach = networkReach(network, entrance, seconds);
  assert(!reach.some(row => row.station === dwntwn), 'the origin station is not listed as a destination');
  assert.equal(new Set(reach.map(row => row.station)).size, reach.length);
});
