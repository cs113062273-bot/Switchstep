import { planTimetable } from '../src/timetable.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMbtaAlertSnapshot } from '../src/alert-snapshot.js';
import { archivedScenario, getStation, ingestAlerts, ingestCatalog, ingestStation, setupGraph } from '../src/graph.js';
import { analyze, ANY_EXIT, stationImpact } from '../src/routing.js';
import { recoveryAnalysis } from '../src/recovery.js';
import { nativeGraph } from '../scripts/native.mjs';

const point = (id, kind = 'Junction') => ({ id, name: id, kind, accessible: true, floor: 0, level: 'Ground' });
const edge = (id, from, to, seconds, facility = '') => ({
  id, from, to, seconds, facility, mode: facility ? 5 : 1, timingBasis: 'Fixture', slope: 0, sign: '', text: ''
});
const lift = id => ({ id, name: id, detail: '', inferred: false, url: '' });
const fixture = {
  id: 'station', name: 'Station', url: '',
  points: [point('Street', 'Entrance'), point('Platform', 'Platform'), point('Landing'), point('Other exit', 'Entrance')],
  lifts: [lift('L')],
  edges: [
    edge('street-landing', 'Street', 'Landing', 7), edge('landing-platform', 'Landing', 'Platform', 2, 'L'),
    edge('platform-landing', 'Platform', 'Landing', 2, 'L'), edge('reverse', 'Landing', 'Street', 7),
    edge('bypass', 'Street', 'Platform', 12), edge('other-exit', 'Platform', 'Other exit', 1)
  ]
};

test('planner compares the time from a failed landing against a route that avoids the lift', () => {
  const result = analyze(fixture, 'Street', 'Platform', 3);
  assert.equal(result.fastest.seconds, 9);
  assert.equal(result.fastest.worst, 26);
  assert.deepEqual(result.fastest.attempts[0].recovery.edges.map(e => e.id), ['reverse', 'bypass']);
  assert.equal(result.recommended.seconds, 12);
  assert.equal(result.recommended.worst, 12);
  assert.equal(analyze(fixture, 'Street', 'Platform', 2).recommended.seconds, 9);
  assert.equal(analyze(fixture, 'Street', ANY_EXIT).fastest.end, 'Other exit');
});

test('one archived notice removes every directed leg attached to that lift', () => {
  const { query } = nativeGraph();
  setupGraph(query);
  ingestCatalog(query, [fixture]);
  ingestStation(query, fixture);
  ingestAlerts(query, [{ entry: 'notice', id: '1', station: fixture.id, lift: 'L', start: 100, end: 200, title: 'Closure', basis: 'Fixture' }]);
  const { closed } = archivedScenario(query, fixture.id, 'notice');
  const covered = getStation(query, fixture.id, closed);
  assert.deepEqual(covered.edges.filter(e => e.closed).map(e => e.id), ['landing-platform', 'platform-landing']);
  const impact = stationImpact(covered, { includeConnectivity: true });
  assert.equal(impact.loss.count, 1);
  assert.deepEqual(impact.connectivity.entrances, ['Other exit', 'Street']);
  assert.deepEqual(impact.connectivity.current, { toPlatform: ['0', '1'], toExit: ['10'] });
  assert.deepEqual(impact.lifts[0].connectivity, { toPlatform: ['0', '1'], toExit: ['11'] });
  const restored = analyze(covered, 'Platform', 'Street');
  assert.equal(restored.fastest, null);
  assert.deepEqual(restored.restoration.facilities, ['L']);
});

test('an imported feed applies only elevator closures active at its timestamp', () => {
  const closure = (id, start, end, entities) => ({
    id, alert: {
      effect_detail: 'ELEVATOR_CLOSURE', active_period: [{ start, end }], informed_entity: entities,
      header_text: { translation: [{ language: 'en', text: 'Lift closure' }] }
    }
  });
  const snapshot = parseMbtaAlertSnapshot({
    header: { timestamp: 1000, incrementality: 'FULL_DATASET' },
    entity: [
      closure('first', 950, 1010, [{ facility_id: '976' }, { facility: ['976', '977'] }]),
      closure('expired', 500, 1000, [{ facility_id: '988' }]),
      closure('future', 1001, 2000, [{ facility_id: '999' }])
    ]
  });
  assert.deepEqual(snapshot.notices.map(item => item.lift), ['976', '977']);
});

test('unified recovery ranks mapped alternatives and reports the actual failure landing', () => {
  const { query } = nativeGraph();
  setupGraph(query);
  ingestCatalog(query, [fixture]);
  ingestStation(query, fixture);
  const request = { id: fixture.id, from: 'Street', to: 'Platform', failure: 'landing-platform' };
  const { recovery, frontier } = recoveryAnalysis(query, request);
  assert.equal(recovery.from, 'Landing');
  assert.deepEqual(recovery.closed, ['L']);
  assert.deepEqual(recovery.blockedLegs.map(row => row.leg), ['landing-platform', 'platform-landing']);
  assert.equal(recovery.options[0].route.seconds, 19);
  assert.equal(recovery.options[0].totalSeconds, 26);
  assert.deepEqual(frontier.map(({ extra, worst }) => [extra, worst]), [[0, 26], [3, 12]]);
  const alternate = recoveryAnalysis(query, { id: fixture.id, from: 'Platform', to: 'Street', closed: ['L'] });
  assert.deepEqual(alternate.recovery.options.map(({ kind, to, conditional }) => [kind, to, conditional]),
    [['exit', 'Other exit', true]]);
  assert.equal(alternate.recovery.railStatus, 'no_compatible_service_time');
});

test('timed lift traversal can wait for reopening and continuation preserves the ride limit', () => {
  const service = {
    call: { name: 'Line', headsign: 'Exit' }, index: 0,
    stops: [{ position: 1, point: 'exit' }],
    runs: [{ arr: [12, 22], dep: [12, 22] }, { arr: [30, 40], dep: [30, 40] }]
  };
  const network = {
    walks: new Map([['entrance', [{ from: 'entrance', to: 'platform', facility: 'lift', seconds: 5 }]]]),
    departures: new Map([['platform', [service]]])
  };
  const goals = new Set(['exit']);
  assert.equal(planTimetable(network, 'entrance', goals, 0).arrival, 22);
  const reopening = { walkStart: (edge, at) => edge.facility ? Math.max(at, 10) : at };
  const timed = planTimetable(network, 'entrance', goals, 0, reopening);
  assert.equal(timed.edges[0].start, 10);
  assert.equal(timed.arrival, 40);
  assert.equal(planTimetable(network, 'entrance', goals, 0, { walkStart: () => null }), null);
  assert.equal(planTimetable(network, 'entrance', goals, 0, { ...reopening, maxRides: 1, ridesTaken: 1 }), null);
});
