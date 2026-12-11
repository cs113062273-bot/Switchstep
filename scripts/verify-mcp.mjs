import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'switchstep-task-check', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('./mcp.mjs', import.meta.url))],
  stderr: 'inherit'
});
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  assert(!response.isError, JSON.stringify(response.content));
  return response.structuredContent;
}

await client.connect(transport);
try {
  const { hits } = await call('find_waypoint', { text: 'Revere Beach' });
  const station = hits.find(hit => hit.kind === 'Station').station;
  assert.equal(station, 'place-rbmnl');
  const inspection = await call('inspect_station', { station });
  const entry = inspection.alerts.find(notice => notice.id === '1047077').entry;
  const from = inspection.points.find(point => point.id === '70058').id;
  const replay = await call('replay_elevator_notice', { station, entry });
  const answer = await call('recover_step_free_journey', { station, entry, from, to: '@exit' });
  assert.deepEqual(answer.closed, replay.closed);
  assert.equal(answer.railStatus, 'available');
  const rail = answer.options[0];
  assert.equal(rail.kind, 'rail');
  assert.equal(rail.route.rides, 2);
  assert.equal(rail.route.seconds, 801);
  assert.equal(rail.route.edges.find(edge => edge.type === 'ride').toPoint.stationName, 'Wonderland');
  assert(rail.requiredLifts.includes('884'));
  assert.equal(rail.walkingSeconds + rail.waitingSeconds + rail.ridingSeconds, 801);
  assert.deepEqual(new Set(answer.blockedLegs.map(edge => edge.leg)),
    new Set(inspection.dependencies.filter(edge => replay.closed.includes(edge.facility)).map(edge => edge.leg)));
  console.log('Revere Beach: archived closure → blocked pathways → Wonderland → Revere Beach exit via #884 (801 s).');

  const fromBus = { station: 'place-sstat', from: 'door-sstat-bus', to: 'NEC-2287-04' };
  const planned = await call('plan_step_free_transfer', fromBus);
  const failure = planned.fastest.attempts.find(row => row.facility === '754');
  const recovered = await call('recover_step_free_journey', { ...fromBus, failure: failure.edge });
  assert.equal(planned.fastest.seconds, 407);
  assert.deepEqual(recovered.closed, ['754']);
  assert.equal(recovered.blockedLegs.length, 2);
  assert(recovered.blockedLegs.every(leg => leg.facility === '754'));
  assert.equal(recovered.from, failure.before);
  assert.equal(recovered.options[0].totalSeconds, 1004);
  assert(!recovered.options[0].requiredLifts.includes('754'));
  assert.equal(recovered.frontier.find(row => row.extra === 19).worst, 426);
  console.log('South Station: fastest-route failure resolved from the discovered landing, with a reproducible time/risk comparison.');

  const copley = await call('inspect_station', { station: 'place-coecl' });
  const copleyEntry = copley.alerts.find(notice => notice.id === '1047601').entry;
  const conflict = await call('recover_step_free_journey', { station: copley.id, entry: copleyEntry, from: '70155', to: '@exit' });
  assert.equal(conflict.railStatus, 'no_scheduled_route');
  assert(conflict.notice.conflicts.some(row => row.facility === '976' && row.pathway === 'coecl-016'));
  assert.match(conflict.assistance.alerts, /mbta\.com/);
  console.log('Copley: conflicting archived advisory and GTFS records exposed with assistance links.');

  // Live closures change every day, so this checks consistency, not figures.
  const now = await call('elevators_out_now', {});
  assert.match(now.source, /^(MBTA V3 API|Snapshot)/);
  assert(now.elevatorsOut >= now.stations.reduce((sum, row) => sum + row.closed.length, 0));
  for (const row of now.stations) for (const lift of row.lifts)
    assert(lift.reopeningFreesPlatforms.every(id => row.strandedPlatforms.some(item => item.platform === id)));
  const usual = await call('check_trip_now', { station: 'place-bway', from: 'Broadway', to: 'Alewife' });
  assert.equal(usual.station, 'place-brdwy');
  assert.match(usual.answer, /step-free|doorway|GTFS/i);
  // "place-asmn" is a prefix of Ashmont's ID, but the doorway, platform and
  // lifts are Assembly's: a guessed station must hold the whole trip.
  const assembly = await call('plan_step_free_transfer', { station: 'place-asmn', from: 'Revolution Dr', to: 'Oak Grove', closed: ['717', '718', '719'] });
  assert.equal(assembly.station, 'place-astao');
  assert.equal(assembly.status, 'UNREACHABLE');
  const exit = await call('plan_step_free_transfer', { station: 'Orient Heights', from: '15879', to: '@exit', closed: ['715'] });
  assert(exit.exit?.id && exit.answer.includes(exit.exit.name));
  // Across the network: the journey's legs chain station to station, and the
  // reach list covers the other stations once each.
  const network = await call('plan_network_journey', { from_station: 'Downtown Crossing', from_entrance: 'Washington St', to_station: 'Harvard' });
  assert.equal(network.toStation, 'place-harsq');
  if (network.status === 'found') {
    assert(network.rides >= 1 && network.legs.some(leg => leg.type === 'ride'));
    assert(network.legs.some(leg => leg.type === 'walk' && leg.seconds > 0));
    assert.match(network.answer, /^Mapped step-free route, /);
  } else if (network.status === 'SCHEDULE_UNAVAILABLE') {
    assert.match(network.answer, /timetable|schedule/i);
  } else {
    assert.equal(network.status, 'none');
    assert.deepEqual(network.legs, []);
    assert.equal(network.seconds, null);
    assert.match(network.answer, /^No mapped step-free journey/);
  }
  const reach = await call('network_reach', { from_station: 'Downtown Crossing', from_entrance: 'Washington St' });
  if (network.status === 'SCHEDULE_UNAVAILABLE') {
    assert.equal(reach.status, 'SCHEDULE_UNAVAILABLE');
  } else {
    assert.equal(reach.status, 'ok');
    const names = reach.reachable.map(row => row.station);
    assert.equal(new Set(names).size, names.length);
    assert(!names.includes('place-dwnxg'));
    assert(reach.reachable.every(row => row.reached ? row.minutes >= 0 : row.minutes === null));
  }
  console.log(`Across the network: Downtown Crossing to Harvard is ${network.status} (${network.answer}); ${reach.answer}`);
  console.log(`Elevators out now: ${now.elevatorsOut} closures, ${now.stations.length} mapped stations; a trip given a made-up station ID is read as Broadway and checked (${usual.status}); a prefix of Ashmont's ID with Assembly's doorway, platform and lifts is read as Assembly; @exit names the exit it chose (${exit.exit.name}).`);
} finally {
  await client.close();
}
