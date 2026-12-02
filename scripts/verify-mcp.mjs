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
  assert.deepEqual(recovered.closed, ['754']);
  assert.equal(recovered.from, failure.before);
  assert.equal(recovered.options[0].totalSeconds, 1004);
  assert.equal(recovered.frontier.find(row => row.extra === 19).worst, 426);
  console.log('South Station: fastest-route failure resolved from the discovered landing, with a reproducible time/risk comparison.');

  const copley = await call('inspect_station', { station: 'place-coecl' });
  const copleyEntry = copley.alerts.find(notice => notice.id === '1047601').entry;
  const conflict = await call('recover_step_free_journey', { station: copley.id, entry: copleyEntry, from: '70155', to: '@exit' });
  assert.equal(conflict.railStatus, 'no_scheduled_route');
  assert(conflict.notice.conflicts.some(row => row.facility === '976' && row.pathway === 'coecl-016'));
  assert.match(conflict.assistance.alerts, /mbta\.com/);
  console.log('Copley: conflicting archived advisory and GTFS records exposed with assistance links.');
} finally {
  await client.close();
}
