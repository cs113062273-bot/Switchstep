import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseLiveAlerts } from '../src/live.js';
import { checkTrips, liveImpact } from '../src/recovery.js';
import { stationList } from '../src/graph.js';
import { nativeGraph } from '../scripts/native.mjs';

// Three MBTA alerts in effect on 2026-12-07: JFK/UMass #831, Wonderland #702
// and Salem #997 (a commuter rail station outside the mapped pathways).
const fixture = JSON.parse(readFileSync(new URL('./live-alerts.fixture.json', import.meta.url), 'utf8'));
const at = Date.parse('2026-12-07T13:41:49Z') / 1000;
const { query } = nativeGraph(fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
const ids = stationList(query).map(station => station.id);

test('live alerts become one closure per elevator with the stops each alert names', () => {
  const { notices } = parseLiveAlerts(fixture, at);
  assert.deepEqual(notices.map(notice => notice.lift).sort(), ['702', '831', '997']);
  const jfk = notices.find(notice => notice.lift === '831');
  assert.equal(jfk.station, 'place-jfk');
  assert.deepEqual(jfk.stops, ['70095', '70096']);
  assert.ok(jfk.start <= at && jfk.updated >= jfk.start);
  assert.equal(parseLiveAlerts(fixture, Date.parse('2026-01-01T00:00:00Z') / 1000).notices.length, 0, 'alerts not yet in effect are skipped');
});

test('closures in effect now are applied in the graph and checked against the alert', () => {
  const { notices } = parseLiveAlerts(fixture, at);
  const { stations, unmapped } = liveImpact(query, ids, notices);
  assert.deepEqual(unmapped.map(notice => [notice.lift, notice.reason]), [['997', 'station']]);
  const jfk = stations.find(row => row.station === 'place-jfk');
  assert.deepEqual(jfk.stranded.map(row => row.platform).sort(), ['70085', '70086']);
  // The alert names the Braintree branch platforms; #831 serves the Ashmont branch.
  assert.deepEqual(jfk.lifts[0].missing.map(row => row.id).sort(), ['70085', '70086']);
  assert.deepEqual(jfk.lifts[0].namedInstead.map(row => row.id).sort(), ['70095', '70096']);
  const wonderland = stations.find(row => row.station === 'place-wondl');
  assert.equal(wonderland.lost, 0, 'other garage lifts carry every connection');
  assert.deepEqual(wonderland.lifts[0].missing, []);
});

test('saved trips are re-checked against the closures in effect now', () => {
  const { notices } = parseLiveAlerts(fixture, at);
  const [ashmont, braintree] = checkTrips(query, [
    { station: 'place-jfk', from: 'door-jfk-columbia', to: '70085' },
    { station: 'place-jfk', from: 'door-jfk-columbia', to: '70095' }
  ], notices);
  assert.equal(ashmont.status, 'cut');
  assert.deepEqual(ashmont.lifts, ['831']);
  assert.equal(braintree.status, 'ok');
  assert.equal(braintree.seconds, braintree.usualSeconds);
});
