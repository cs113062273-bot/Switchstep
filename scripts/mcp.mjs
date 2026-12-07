import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { archivedScenario, dependenceCypher, getStation, searchWaypoints, stationAlerts, stationList } from '../src/graph.js';
import { analyze, endpoints, stationImpact } from '../src/routing.js';
import { archiveDetour } from '../src/timetable.js';
import { networkImpact, recoveryAnalysis } from '../src/recovery.js';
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

server.registerTool('rank_network_lifts', {
  title: 'Rank every mapped lift in the network',
  description: 'Across all mapped stations, rank lifts by the directed entrance/platform connections their closure alone would cut, and list platforms left with no step-free entrance or exit. Counts are topological and carry no rider demand.',
  inputSchema: { limit: z.number().int().min(1).max(250).optional().describe('How many lifts to return, highest impact first. Default 20.') },
  annotations: readOnly
}, ({ limit = 20 }) => {
  const rows = networkImpact(query, stationList(query).map(station => station.id));
  return response({ source, liftsRanked: rows.length, liftsIsolatingPlatforms: rows.filter(row => row.isolated.length).length,
    lifts: rows.slice(0, limit), outputIsModeled: true });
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
  description: 'Answer whether a step-free trip is possible now under the given lift closures, and how long it takes. Read status and answer first: status is REACHABLE or UNREACHABLE, decided by the graph; currentSeconds is null when UNREACHABLE. Only the current situation is returned: for what a repair would restore call plan_after_repair, for other doorways or rail detours call recover_step_free_journey. When reachable, fastest.attempts gives the detour if a lift on the route fails on arrival, and recommended the minimax backup within the time budget. Use @exit as a destination for any mapped exit.',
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
  // The graph decides reachability; the answer line states it so an agent
  // never has to infer it, and the repaired time is kept apart from it.
  const reachable = !!result.fastest;
  const lifts = list => list.map(id => `#${id}`).join(', ');
  // No times from other situations (repairs, other doorways, other closures)
  // appear here, so none can be mistaken for the current travel time.
  return response({
    status: reachable ? 'REACHABLE' : 'UNREACHABLE',
    answer: reachable
      ? `Step-free trip possible now${closed.length ? ` with ${lifts(closed)} closed` : ''}: ${result.fastest.seconds} seconds.`
      : `No step-free trip now${closed.length ? ` with ${lifts(closed)} closed` : ''}. There is no current travel time.`,
    currentSeconds: reachable ? result.fastest.seconds : null,
    source, station, from, to, extraSeconds, pace, closed,
    fastest: route(result.fastest), recommended: route(result.recommended), outputIsModeled: true
  });
});

server.registerTool('plan_after_repair', {
  title: 'What a lift repair would restore (hypothetical)',
  description: 'Hypothetical only: with the given lifts closed, which closed lifts must reopen to make the step-free trip possible, and how long it would take after they reopen. Never a current travel time; for the current situation call plan_step_free_transfer. status is NO_REPAIR_NEEDED, RESTORED_AFTER_REPAIR or NEVER_REACHABLE (no step-free route even with every lift working).',
  inputSchema: { station: stationParam, from: placeParam('Starting'),
    to: placeParam('Destination').describe('Destination entrance or platform ID, its exact name, or @exit for any street exit of this station.'),
    closed: closedParam, pace: paceParam },
  annotations: readOnly
}, ({ station: input, from: fromInput, to: toInput, closed: requested = [], pace = 0.9 }) => {
  const { station, closed, from, to } = journey(input, fromInput, toInput, requested, pace);
  const result = analyze(getStation(query, station, closed, pace), from, to);
  if (result.fastest) return response({ hypothetical: true, station, from, to, closed, status: 'NO_REPAIR_NEEDED', reopen: [],
    answer: 'The trip is already possible now; no repair is needed.' });
  const repair = result.restoration;
  if (!repair) return response({ hypothetical: true, station, from, to, closed, status: 'NEVER_REACHABLE', reopen: [],
    answer: 'No repair restores this trip: GTFS maps no step-free route between these places even with every lift working.' });
  return response({ hypothetical: true, station, from, to, closed, status: 'RESTORED_AFTER_REPAIR', reopen: repair.facilities,
    secondsAfterReopening: repair.seconds,
    answer: `Hypothetical: after ${repair.facilities.map(id => `#${id}`).join(' and ')} reopen${repair.facilities.length > 1 ? '' : 's'}, the trip would take ${repair.seconds} seconds. It is not possible now.` });
});

// Shared setup for the journey tools below.
function journey(input, fromInput, toInput, requested, pace) {
  const station = stationId(input);
  const open = getStation(query, station, [], pace);
  const closed = liftIds(open, requested);
  const from = placeId(open, fromInput, 'from'), to = placeId(open, toInput, 'to');
  if (from === to) throw new Error('from and to are the same place. Pass two different entrance or platform IDs.');
  const reachableWith = lifts => !!analyze(getStation(query, station, lifts, pace), from, to).fastest;
  return { station, open, closed, from, to, reachableWith };
}

server.registerTool('choose_lift_repair', {
  title: 'Choose which closed lift to reopen',
  description: 'With several lifts closed and a trip blocked, test each closed lift: which one, reopened on its own, makes the step-free trip possible again? Decided by the graph; read answer and restoringLifts.',
  inputSchema: { station: stationParam, from: placeParam('Starting'),
    to: placeParam('Destination').describe('Destination entrance or platform ID, its exact name, or @exit for any street exit of this station.'),
    closed: z.array(z.string()).min(1).describe('Lift IDs currently out of service, such as ["754", "926"].'), pace: paceParam },
  annotations: readOnly
}, ({ station: input, from: fromInput, to: toInput, closed: requested, pace = 0.9 }) => {
  const { station, closed, from, to, reachableWith } = journey(input, fromInput, toInput, requested, pace);
  if (reachableWith(closed)) return response({ station, from, to, closed, status: 'REACHABLE', restoringLifts: [],
    answer: 'The trip is already possible with these lifts closed; no repair is needed.' });
  if (!reachableWith([])) return response({ station, from, to, closed, status: 'NEVER_REACHABLE', restoringLifts: [],
    answer: 'No repair restores this trip: GTFS maps no step-free route between these places even with every lift working.' });
  const restoringLifts = closed.filter(id => reachableWith(closed.filter(other => other !== id)));
  return response({ station, from, to, closed, status: 'UNREACHABLE', restoringLifts,
    answer: restoringLifts.length ? `Reopening any one of ${restoringLifts.map(id => `#${id}`).join(', ')} restores the trip.`
      : 'No single reopened lift restores the trip; more than one must reopen.' });
});

server.registerTool('list_essential_lifts', {
  title: 'List the lifts a trip cannot do without',
  description: 'Which lifts, each failing on its own (on top of any lifts already closed), would make the step-free trip impossible? Decided by the graph; read answer and essentialLifts (empty when every lift has a way around).',
  inputSchema: { station: stationParam, from: placeParam('Starting'),
    to: placeParam('Destination').describe('Destination entrance or platform ID, its exact name, or @exit for any street exit of this station.'),
    closed: closedParam, pace: paceParam },
  annotations: readOnly
}, ({ station: input, from: fromInput, to: toInput, closed: requested = [], pace = 0.9 }) => {
  const { station, open, closed, from, to, reachableWith } = journey(input, fromInput, toInput, requested, pace);
  if (!reachableWith(closed)) return response({ station, from, to, closed, status: 'UNREACHABLE', essentialLifts: [],
    answer: 'The trip is already impossible with these lifts closed, so no single further outage changes it.' });
  const essentialLifts = open.lifts.map(lift => lift.id).filter(id => !closed.includes(id) && !reachableWith([...closed, id]));
  return response({ station, from, to, closed, status: 'REACHABLE', essentialLifts,
    answer: essentialLifts.length ? `The trip fails if any one of ${essentialLifts.map(id => `#${id}`).join(', ')} goes out.`
      : 'No single lift outage blocks this trip.' });
});

server.registerTool('recover_step_free_journey', {
  title: 'Recover a disrupted step-free journey',
  description: 'Rank station reroutes, replacement doorways, dated rail detours and, for archived notices, a wait-and-replan replay that checks lift status each minute (kind "wait"; the reopening comes from the archive and is not used in planning). Pass an archived entry from inspect_station or simulated lift IDs. For a surprise outage pass the failed directed edge from plan_step_free_transfer. Returns blocked pathways, mapped options, timing trade-offs and official assistance links.',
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
  const { recheck, ...rest } = recovery;
  return response({ source, station, from, to, ...rest, recheckPlans: recheck ? { plans: recheck.plans, discoveries: recheck.discoveries } : null, stationImpact,
    frontier: frontier.map(({ extra, worst, seconds, edges }) => ({ extra, worst, seconds, legIds: edges.map(edge => edge.id) })),
    outputIsModeled: true });
});

await server.connect(new StdioServerTransport());
