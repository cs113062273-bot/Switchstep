import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { archivedScenario, dependenceCypher, getStation, searchWaypoints, stationAlerts, stationList } from '../src/graph.js';
import { analyze, endpoints, stationImpact } from '../src/routing.js';
import { archiveDetour } from '../src/timetable.js';
import { recoveryAnalysis } from '../src/recovery.js';
import { nativeGraph } from './native.mjs';

const path = process.argv[2] || fileURLToPath(new URL('../store/mbta.rl', import.meta.url));
const { query } = nativeGraph(path, true);
const server = new McpServer({ name: 'switchstep', version: '0.1.0' });
const response = value => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
  structuredContent: value
});
const readOnly = { readOnlyHint: true, openWorldHint: false, idempotentHint: true };
const source = query('MATCH (s:DataSource) RETURN properties(s) AS metadata')[0]?.metadata || {};

// Agents often pass names where IDs are expected. Resolve exact names and
// otherwise fail with the valid choices so the next call can succeed.
const stations = stationList(query);
const fold = text => String(text).toLowerCase().replace(/\bstation\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function stationId(input) {
  if (stations.some(item => item.id === input)) return input;
  const bare = fold(String(input).replace(/^place-/i, ''));
  for (const test of [item => fold(item.name) === bare, item => item.id.startsWith(`place-${bare}`), item => fold(item.name).startsWith(bare)]) {
    const found = bare.length >= 3 ? stations.filter(test) : [];
    if (found.length === 1) return found[0].id;
  }
  const hint = [...new Set(searchWaypoints(query, bare || input).map(hit => hit.station))].slice(0, 3)
    .map(id => `${id} (${stations.find(item => item.id === id)?.name})`);
  throw new Error(`Unknown station "${input}". Pass a station ID${hint.length ? `, such as ${hint.join(', ')}` : ''}.`);
}
const placeList = data => endpoints(data).map(point => `${point.id} = ${point.name} (${point.kind})`).join('; ');
function placeId(data, input, role) {
  if (input === '@exit' && role === 'to') return input;
  const places = endpoints(data);
  if (places.some(point => point.id === input)) return input;
  const named = places.filter(point => fold(point.name) === fold(input));
  if (named.length === 1) return named[0].id;
  throw new Error(`"${input}" is not ${named.length ? 'a unique' : 'an'} entrance or platform at ${data.name}. Pass one of these IDs as ${role}: ${placeList(data)}`);
}
function liftIds(data, closed) {
  const ids = closed.map(id => String(id).replace(/^#/, ''));
  const unknown = ids.filter(id => !data.lifts.some(lift => lift.id === id));
  if (unknown.length) throw new Error(`Unknown lifts at ${data.name}: ${unknown.join(', ')}. Lifts here: ${data.lifts.map(lift => lift.id).join(', ')}`);
  return ids;
}
const stationParam = z.string().min(1).describe('Station ID exactly as returned by find_waypoint (for example place-sstat for South Station), or the station name.');
const placeParam = role => z.string().min(1).describe(`${role} entrance or platform: a point ID from find_waypoint or inspect_station in this station, or its exact name.`);
const closedParam = z.array(z.string()).optional().describe('Lift IDs to treat as out of service, such as ["754"]. Omit for none.');
const paceParam = z.number().min(0.3).max(3).optional().describe('Walking speed in metres per second. Omit to use the default 0.9.');

server.registerTool('find_waypoint', {
  title: 'Find station waypoints',
  description: 'Search the local GTFS snapshot for a station, entrance or platform. Results include station and waypoint IDs. Many stations share platform names such as "Copley & West", so pass station to search inside one station.',
  inputSchema: {
    text: z.string().min(2).max(100).describe('Name to search for; misspellings are tolerated.'),
    station: stationParam.optional()
  },
  annotations: readOnly
}, ({ text, station }) => {
  let id;
  try { id = station && stationId(station); } catch (error) {
    return response({ note: `${error.message} Showing matches from all stations.`, hits: searchWaypoints(query, text) });
  }
  if (!id) return response({ hits: searchWaypoints(query, text) });
  const data = getStation(query, id);
  const hits = searchWaypoints(query, `${data.name} ${text}`).filter(hit => hit.station === id && hit.point);
  return response({ station: id, name: data.name, hits, places: endpoints(data).map(({ id: point, name, kind }) => ({ point, name, kind })) });
});

server.registerTool('inspect_station', {
  title: 'Inspect station endpoints and lift dependencies',
  description: 'List potential transfer endpoints, mapped lifts and directed pathways attached to each lift.',
  inputSchema: { station: stationParam },
  annotations: readOnly
}, ({ station: input }) => {
  const station = stationId(input);
  const data = getStation(query, station);
  return response({ source, id: station, name: data.name, points: endpoints(data), lifts: data.lifts, alerts: stationAlerts(query, station), dependencies: query(dependenceCypher, { station }) });
});

server.registerTool('rank_critical_lifts', {
  title: 'Rank lifts by the step-free connections they carry',
  description: 'For one station, count the directed entrance/platform connections that each lift closure would cut (or reopening would restore) under the given closures. Highest impact first.',
  inputSchema: { station: stationParam, closed: closedParam },
  annotations: readOnly
}, ({ station: input, closed: requested = [] }) => {
  const station = stationId(input);
  const closed = liftIds(getStation(query, station), requested);
  const data = getStation(query, station, closed);
  const impact = stationImpact(data);
  const name = new Map(data.lifts.map(lift => [lift.id, lift.name]));
  return response({ source, station, name: data.name, closed, connectedPairs: impact.available, allPairs: impact.baseline,
    lifts: impact.lifts.map(lift => ({ id: lift.id, name: name.get(lift.id), closed: lift.closed,
      [lift.closed ? 'restoredIfReopened' : 'lostIfClosed']: lift.impact.count }))
      .sort((a, b) => (b.lostIfClosed ?? b.restoredIfReopened) - (a.lostIfClosed ?? a.restoredIfReopened)),
    outputIsModeled: true });
});

server.registerTool('replay_elevator_notice', {
  title: 'Replay an archived elevator closure notice',
  description: 'Apply all archived closure notice windows at the selected alert start and report station access impact. Pass an entry from inspect_station.',
  inputSchema: { station: stationParam, entry: z.string().min(1).describe('Archived notice entry from inspect_station alerts.') },
  annotations: readOnly
}, ({ station: input, entry }) => {
  const station = stationId(input);
  const scenario = archivedScenario(query, station, entry);
  return response({ ...scenario, source, stationImpact: stationImpact(getStation(query, station, scenario.closed)) });
});

server.registerTool('plan_archived_rail_detour', {
  title: 'Find a dated rail detour under a recorded elevator closure',
  description: 'Find the earliest mapped route using up to two scheduled rapid-transit rides. Use an archived notice entry from inspect_station. Pass @exit to reach any mapped street exit in the same station.',
  inputSchema: {
    station: stationParam, entry: z.string().min(1).describe('Archived notice entry from inspect_station alerts.'),
    from: placeParam('Starting'), to: placeParam('Destination').describe('Destination entrance or platform ID, its exact name, or @exit for any street exit of this station.'),
    pace: paceParam
  },
  annotations: readOnly
}, ({ station: input, entry, from: fromInput, to: toInput, pace }) => {
  const station = stationId(input);
  const replay = archivedScenario(query, station, entry);
  const data = getStation(query, station, replay.closed, pace);
  const from = placeId(data, fromInput, 'from'), to = placeId(data, toInput, 'to');
  return response({ notice: replay.selected, closed: replay.closed, model: 'Published GTFS departures and archived closure context',
    ...archiveDetour(query, data, from, to, replay.selected.start, replay.closed, pace, replay.selected) });
});

server.registerTool('plan_step_free_transfer', {
  title: 'Plan a step-free transfer and its single-lift detours',
  description: 'Compare the fastest station route, minimax backup within the time budget and one-closure outcomes. Uses a local GTFS snapshot with hypothetical lift conditions. fastest is null when no step-free route exists under the closures; restoration then lists the fewest closed lifts whose reopening restores the trip. Use @exit as a destination for any mapped exit.',
  inputSchema: {
    station: stationParam,
    from: placeParam('Starting'),
    to: placeParam('Destination').describe('Destination entrance or platform ID, its exact name, or @exit for any street exit of this station.'),
    closed: closedParam,
    extraSeconds: z.number().int().min(0).max(900).optional().describe('Extra normal travel time allowed for a backup route that is safer if a lift fails. Default 60.'),
    pace: paceParam
  },
  annotations: readOnly
}, ({ station: input, from: fromInput, to: toInput, closed: requested = [], extraSeconds = 60, pace = 0.9 }) => {
  const station = stationId(input);
  const open = getStation(query, station, [], pace);
  const closed = liftIds(open, requested);
  const from = placeId(open, fromInput, 'from'), to = placeId(open, toInput, 'to');
  if (from === to) throw new Error('from and to are the same place. Pass two different entrance or platform IDs.');
  const data = getStation(query, station, closed, pace);
  const result = analyze(data, from, to, extraSeconds);
  const route = path => path && {
    seconds: path.seconds, worst: path.worst, end: path.end,
    legs: path.edges.map(({ id, from, to, seconds, facility, timingBasis }) => ({ id, from, to, seconds, facility, timingBasis })),
    attempts: path.attempts?.map(({ facility, edge, before, prefix, seconds, recovery }) => ({
      facility, edge, before, prefix, seconds, recovery: route(recovery)
    }))
  };
  return response({
    source, station, from, to, extraSeconds, pace, closed,
    fastest: route(result.fastest), recommended: route(result.recommended),
    alternateEntrances: result.alternateEntrances?.map(item => ({ ...item, route: route(item.route) })) || [],
    restoration: result.restoration ? { ...route(result.restoration), facilities: result.restoration.facilities } : null,
    liftImpacts: result.impacts, outputIsModeled: true
  });
});

server.registerTool('recover_step_free_journey', {
  title: 'Recover a disrupted step-free journey',
  description: 'Rank station reroutes, replacement doorways and dated rail detours. Pass an archived entry from inspect_station or simulated lift IDs. For a surprise outage pass the failed directed edge from plan_step_free_transfer. Returns blocked pathways, mapped options, timing trade-offs and official assistance links.',
  inputSchema: {
    station: stationParam, from: placeParam('Starting'),
    to: placeParam('Destination').describe('Destination entrance or platform ID, its exact name, or @exit for any street exit of this station.'),
    entry: z.string().min(1).optional().describe('Archived notice entry from inspect_station alerts.'),
    failure: z.string().min(1).optional().describe('Directed pathway ID that failed on arrival, from plan_step_free_transfer attempts.'),
    closed: closedParam, extraSeconds: z.number().int().min(0).max(300).optional().describe('Backup time budget in seconds.'),
    pace: paceParam
  },
  annotations: readOnly
}, ({ station: input, from: fromInput, to: toInput, entry, failure, closed: requested, extraSeconds, pace }) => {
  const station = stationId(input);
  const open = getStation(query, station);
  const from = placeId(open, fromInput, 'from'), to = placeId(open, toInput, 'to');
  const closed = requested && liftIds(open, requested);
  const { recovery, frontier, stationImpact } = recoveryAnalysis(query, {
    id: station, from, to, entry, failure, closed, budget: extraSeconds, pace, rail: true, mbta: source.name === 'MassDOT / MBTA'
  });
  return response({ source, station, from, to, ...recovery, stationImpact,
    frontier: frontier.map(({ extra, worst, seconds, edges }) => ({ extra, worst, seconds, legIds: edges.map(edge => edge.id) })),
    outputIsModeled: true });
});

await server.connect(new StdioServerTransport());
