import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { archivedScenario, dependenceCypher, getStation, searchWaypoints, stationAlerts, stationList } from '../src/graph.js';
import { analyze, endpoints, stationImpact } from '../src/routing.js';
import { archiveDetour, bostonTime, serviceClock } from '../src/timetable.js';
import { journeyPlan, networkAt, networkReach, pointInfo } from '../src/network-journey.js';
import { repairPlan } from '../src/network-repair.js';
import { checkTrips, liveImpact, networkImpact, recoveryAnalysis } from '../src/recovery.js';
import { fetchLiveAlerts, LIVE_ALERTS_PAGE } from '../src/live.js';
import { nativeGraph } from './native.mjs';
import { resilientJourney } from '../src/network-resilience.js';
import { annotateJourneyEvents, applyAction, finishState, planFrom, startJourney } from '../src/live-journey.js';

const path = process.argv[2] || fileURLToPath(new URL('../store/mbta.rl', import.meta.url));
const store = nativeGraph(path, true);
const { query } = store;
const server = new McpServer({ name: 'switchstep', version: '0.1.0' });
const response = value => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
  structuredContent: value
});
const readOnly = { readOnlyHint: true, openWorldHint: false, idempotentHint: true };
const register = server.registerTool.bind(server);
server.registerTool = (name, config, handler) => register(name, config, async (args, extra) => {
  readAs = [];
  const result = await handler(args, extra);
  if (!readAs.length || !result.structuredContent) return result;
  return response({ inputReadAs: readAs, ...result.structuredContent });
});
const source = query('MATCH (s:DataSource) RETURN properties(s) AS metadata')[0]?.metadata || {};
const scheduleSource = query('MATCH (t:TimetableSource) RETURN t.from AS from, t.through AS through')[0] || null;

// Agents often pass names where IDs are expected, or make up an ID from the
// station name (place-bway for Broadway). Exact IDs and names are used as
// given. Anything else is read only when one reading is clear: the station
// must resemble the input and be the only such station that has the trip's
// from and to places, or, failing that, the only station in the network with
// both places. Without a trip, the error asks for the station's name. Each
// reading is reported in the answer as inputReadAs; otherwise the error
// lists the closest stations or places.
const stations = stationList(query);
const fold = text => String(text).toLowerCase().replace(/\bstation\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const compact = text => fold(text).replace(/ /g, '');
const generic = new Set(['platform', 'platforms', 'entrance', 'entrances', 'the', 'stop', 'side', 'door', 'place', 'at', 'to', 'from', 'mbta']);
const words = text => fold(text).split(' ').filter(word => word && !generic.has(word));
const subsequence = (short, long) => { let at = 0; for (const char of long) if (char === short[at]) at++; return short.length > 1 && at === short.length; };
const bigrams = text => new Set([...text].slice(1).map((char, index) => text[index] + char));
const dice = (a, b) => { const x = bigrams(a), y = bigrams(b); return x.size && y.size ? 2 * [...x].filter(gram => y.has(gram)).length / (x.size + y.size) : 0; };
let readAs = [];
const placesAt = new Map();
const stationPlaces = id => placesAt.get(id) || placesAt.set(id, endpoints(getStation(query, id))).get(id);
const liftsAt = new Map();
const stationLifts = id => liftsAt.get(id) || liftsAt.set(id, new Set(getStation(query, id).lifts.map(lift => lift.id))).get(id);

function matchPlaces(places, input, stationName = '') {
  if (places.some(point => point.id === input)) return [places.find(point => point.id === input)];
  const named = places.filter(point => fold(point.name) === fold(input));
  if (named.length) return named;
  const ids = String(input).split(/[\s:|,]+/).map(part => part.replace(/^(platform|entrance|door|stop)-/i, ''));
  const byId = places.filter(point => ids.includes(point.id));
  if (byId.length) return byId;
  const own = new Set(words(stationName));
  const wanted = words(input).filter(word => !own.has(word));
  if (!wanted.some(word => /[a-z]{3}/.test(word))) return [];
  const kind = /\b(platform|track)/i.test(input) ? 'Platform' : /\b(entrance|door|exit)/i.test(input) ? 'Entrance' : '';
  return places.filter(point => (!kind || point.kind === kind) && (() => { const have = new Set([...words(point.name), ...fold(point.id).split(' ')]); return wanted.every(word => have.has(word)); })());
}
function placeId(data, input, role) {
  if (input === '@exit' && role === 'to') return input;
  const places = endpoints(data);
  const found = matchPlaces(places, input, data.name);
  if (found.length === 1) {
    if (found[0].id !== input && fold(found[0].name) !== fold(input)) readAs.push(`${role} "${input}" read as ${found[0].id} (${found[0].name})`);
    return found[0].id;
  }
  throw new Error(`"${input}" is not ${found.length ? 'a unique' : 'an'} entrance or platform at ${data.name}. Pass one of these IDs as ${role}: ${(found.length ? found : places).map(point => `${point.id} = ${point.name} (${point.kind})`).join('; ')}`);
}
// A guessed station (a prefix or a near spelling, never an exact ID or name)
// must hold every named trip place and every closed lift, so "place-asmn" for
// Assembly is not read as Ashmont when the trip and lifts are Assembly's.
function stationId(input, trip = [], closed = []) {
  if (stations.some(item => item.id === input)) return input;
  const bare = fold(String(input).replace(/^place-/i, ''));
  const named = trip.filter(text => text && text !== '@exit');
  const lifts = (closed || []).map(id => String(id).replace(/^#/, ''));
  const fits = item => named.every(text => matchPlaces(stationPlaces(item.id), text, item.name).length === 1) && lifts.every(id => stationLifts(item.id).has(id));
  for (const [index, test] of [item => fold(item.name) === bare, item => item.id.startsWith(`place-${bare}`), item => fold(item.name).startsWith(bare)].entries()) {
    const found = bare.length >= 3 ? stations.filter(test) : [];
    if (found.length === 1 && (index === 0 || fits(found[0]))) return note(input, found[0]);
  }
  const key = bare.replace(/ /g, '');
  const ranked = stations.map(item => {
    const id = item.id.replace(/^place-/, ''), name = compact(item.name);
    const like = Math.max(dice(key, id), dice(key, name)) + (subsequence(key, id) || subsequence(key, name) ? .5 : 0);
    return { item, like };
  }).sort((a, b) => b.like - a.like);
  const likely = ranked.filter(row => row.like >= .5);
  let fitting = named.length || lifts.length ? likely.filter(row => fits(row.item)) : [];
  if (!fitting.length && (named.length === 2 || (named.length && lifts.length))) fitting = ranked.filter(row => fits(row.item));
  if (fitting.length === 1) return note(input, fitting[0].item);
  const hint = (fitting.length ? fitting : ranked).slice(0, 4).map(({ item }) => `${item.id} (${item.name})`);
  throw new Error(`Unknown station "${input}". Station IDs cannot be guessed: pass the station's name as written in the question (for example "${stations[0].name}"), or an ID returned by find_waypoint. Closest IDs: ${hint.join(', ')}.`);
}
function note(input, item) {
  if (fold(input) !== fold(item.name)) readAs.push(`station "${input}" read as ${item.id} (${item.name})`);
  return item.id;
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
  const station = stationId(input, [fromInput, toInput]);
  const replay = archivedScenario(query, station, entry);
  const data = getStation(query, station, replay.closed, pace);
  const from = placeId(data, fromInput, 'from'), to = placeId(data, toInput, 'to');
  try {
    return response({ notice: replay.selected, closed: replay.closed, model: 'Published GTFS departures and archived closure context',
      ...archiveDetour(query, data, from, to, replay.selected.start, replay.closed, pace, replay.selected) });
  } catch (error) {
    if (error.code !== 'SCHEDULE_UNAVAILABLE') throw error;
    return response({ status: 'SCHEDULE_UNAVAILABLE', answer: error.message, notice: replay.selected, scheduleSource });
  }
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
  const station = stationId(input, [fromInput, toInput], requested);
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
  // With @exit the graph picks the nearest exit; the answer names it, since a
  // rider (or agent) asking about one particular exit needs to see it differs.
  const exit = to === '@exit' && reachable ? stationPlaces(station).find(place => place.id === result.fastest.end) : null;
  // No times from other situations (repairs, other doorways, other closures)
  // appear here, so none can be mistaken for the current travel time.
  return response({
    status: reachable ? 'REACHABLE' : 'UNREACHABLE',
    answer: reachable
      ? `Step-free trip possible now${closed.length ? ` with ${lifts(closed)} closed` : ''}: ${result.fastest.seconds} seconds${exit ? ` to the nearest exit, ${exit.name} (${exit.id}). For a particular exit, pass its name as to` : ''}.`
      : `No step-free trip now${closed.length ? ` with ${lifts(closed)} closed` : ''}${to === '@exit' ? ' to any exit' : ''}. There is no current travel time.`,
    currentSeconds: reachable ? result.fastest.seconds : null,
    ...(exit ? { exit: { id: exit.id, name: exit.name } } : {}),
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
  const station = stationId(input, [fromInput, toInput], requested);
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
    closed: z.array(z.string()).describe('Lift IDs currently out of service, such as ["754", "926"].'), pace: paceParam },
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
  const station = stationId(input, [fromInput, toInput], requested);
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

// Elevator closures in effect now, from the MBTA V3 API; the snapshot saved by
// npm run data:live answers when the API cannot be reached.
const liveOnly = { readOnlyHint: true, openWorldHint: true, idempotentHint: false };
const snapshotFile = fileURLToPath(new URL('../public/data/live-alerts.json', import.meta.url));
const liveNotices = () => fetchLiveAlerts('snapshot', (url, options) => url === 'snapshot'
  ? Promise.resolve({ ok: true, json: async () => JSON.parse(readFileSync(snapshotFile, 'utf8')) }) : fetch(url, options));
const iso = seconds => new Date(seconds * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
const liveSource = live => live.live ? `MBTA V3 API, read ${iso(live.at)}` : `Snapshot of ${iso(live.at)}; the MBTA API could not be reached (${live.reason})`;
const minutes = value => value == null ? null : `${Math.floor(value / 60)}m ${String(Math.round(value % 60)).padStart(2, '0')}s`;

server.registerTool('elevators_out_now', {
  title: 'Elevators out of service now, applied to the graph',
  description: 'Read the MBTA elevator closures in effect now and apply them to the pathway graph: per station, the platforms left with no step-free way in or out, connections lost, days each elevator has been out, what reopening it restores, and where the alert\'s stop list leaves out a platform the closure strands. Pass station to see one station.',
  inputSchema: { station: stationParam.optional() },
  annotations: liveOnly
}, async ({ station: input }) => {
  const live = await liveNotices();
  const impact = liveImpact(query, stations.map(item => item.id), live.notices);
  const id = input && stationId(input);
  const rows = id ? impact.stations.filter(row => row.station === id) : impact.stations;
  const days = value => value ? Math.floor((live.at - value) / 86400) : null;
  const stranded = rows.reduce((sum, row) => sum + row.stranded.length, 0);
  const leftOut = rows.flatMap(row => row.lifts.filter(lift => lift.missing.length).map(lift => `#${lift.lift} at ${row.name}`));
  return response({
    source: liveSource(live), statusPage: LIVE_ALERTS_PAGE, elevatorsOut: live.notices.length,
    answer: id && !rows.length ? `No elevator closure in effect at ${stations.find(item => item.id === id)?.name} affects its mapped pathways.`
      : `${live.notices.length} elevators are out. At the ${rows.length} mapped station${rows.length === 1 ? '' : 's'} shown, ${stranded} platform${stranded === 1 ? ' has' : 's have'} no step-free way in or out.`
        + (leftOut.length ? ` The alert for ${leftOut.join(', ')} leaves out a platform the closure strands.` : ''),
    stations: rows.map(row => ({
      station: row.station, name: row.name, closed: row.closed, connectionsLost: row.lost, connectionsBefore: row.baseline,
      strandedPlatforms: row.stranded.map(({ platform, name, noEntry, noExit }) => ({ platform, name, noEntry, noExit })),
      lifts: row.lifts.map(lift => ({ lift: lift.lift, name: lift.name, alert: lift.alert, title: lift.title,
        daysOut: days(lift.start), daysSinceUpdate: days(lift.updated), reopeningRestores: lift.restores,
        reopeningFreesPlatforms: lift.frees, reopeningRestoresDirections: lift.directionsRestored, alerts: lift.alerts, alertLeavesOut: lift.missing, alertNamesInstead: lift.namedInstead }))
    })),
    outsideMappedPathways: id ? [] : impact.unmapped.map(({ lift, station, title, reason }) => ({ lift, station, title,
      reason: reason === 'station' ? 'station not in the mapped pathways' : 'elevator not in the mapped pathways' }))
  });
});

server.registerTool('check_trip_now', {
  title: 'Check a step-free trip against the elevators out now',
  description: 'Is a usual step-free trip still possible with the elevator closures in effect now? status: ok (as usual), slower (a longer route inside the station), detour (only another doorway works; see alternative), cut (no step-free route), none (no step-free route even with every elevator working). Decided by the graph; read answer.',
  inputSchema: { station: stationParam, from: placeParam('Starting'), to: placeParam('Destination'), pace: paceParam },
  annotations: liveOnly
}, async ({ station: input, from: fromInput, to: toInput, pace = 0.9 }) => {
  const station = stationId(input, [fromInput, toInput]);
  const data = getStation(query, station, [], pace);
  const from = placeId(data, fromInput, 'from'), to = placeId(data, toInput, 'to');
  if (from === to) throw new Error('from and to are the same place. Pass two different entrance or platform IDs.');
  const live = await liveNotices();
  const [trip] = checkTrips(query, [{ station, from, to }], live.notices, pace);
  if (trip.status === 'error') throw new Error(trip.error);
  const name = point => endpoints(data).find(item => item.id === point)?.name || point;
  const out = trip.lifts.map(id => `#${id}`).join(', ');
  const answer = {
    ok: `Step-free as usual: ${minutes(trip.seconds)}.`,
    slower: `Still step-free inside the station, but ${minutes(trip.seconds)} instead of ${minutes(trip.usualSeconds)}${out ? ` because ${out} is out` : ''}.`,
    detour: `The usual route is cut${out ? ` by ${out}` : ''}. Another doorway still works: ${name(trip.alternative?.from)} to ${name(trip.alternative?.to)}, ${minutes(trip.alternative?.seconds)}.`,
    cut: `No step-free route now${out ? `: ${out} is out` : ''} and no other doorway reaches it.`,
    none: 'GTFS maps no step-free route for this trip even with every elevator working.',
    unknown: `Access cannot be confirmed: closed ${trip.unmappedLifts.map(id => `#${id}`).join(', ')} ${trip.unmappedLifts.length === 1 ? 'is' : 'are'} not mapped to pathways at this station.`
  }[trip.status];
  return response({ source: liveSource(live), statusPage: LIVE_ALERTS_PAGE, station, from, to, status: trip.status, answer,
    usualSeconds: trip.usualSeconds, seconds: trip.seconds, closedOnUsualRoute: trip.lifts, closedAtStation: trip.closed, unmappedClosedLifts: trip.unmappedLifts, mappedStatus: trip.mappedStatus,
    alternative: trip.alternative, alerts: live.notices.filter(notice => notice.station === station).map(({ id, lift, title }) => ({ id, lift, title })) });
});

// Journeys across the network. Closures are lift keys ("station/lift") for every
// station; the network is rebuilt only when the service day or the closures change.
let owners = null;
const liftOwners = () => owners ||= new Map(stations.flatMap(item => getStation(query, item.id).lifts.map(lift => [lift.id, item.id])));
let networkMemo = null;
function networkNow(notices) {
  const owner = liftOwners();
  const closed = [...new Set(notices.filter(notice => owner.has(notice.lift)).map(notice => `${owner.get(notice.lift)}/${notice.lift}`))].sort();
  const at = Math.floor(Date.now() / 1000);
  const { date, seconds } = bostonTime(at);
  const key = `${date}|${closed.join(',')}`;
  if (networkMemo?.key !== key) {
    try { networkMemo = { key, network: networkAt(query, at, closed).network, closed, date }; }
    catch (error) { if (error.code === 'SCHEDULE_UNAVAILABLE') return { unavailable: error.message, date, closed }; throw error; }
  }
  const unmapped = [...new Set(notices.filter(notice => !owner.has(notice.lift)).map(notice => notice.lift))];
  return { ...networkMemo, seconds, unmapped };
}
const clock = seconds => serviceClock(seconds);
const scope = `Rapid transit, light rail and the Silver Line on the MBTA schedule, wheelchair-accessible trips only. Bus routes and commuter rail are not modelled. ${scheduleSource ? `Bundled timetable: ${scheduleSource.from} to ${scheduleSource.through}.` : 'Timetable coverage is unknown.'}`;

server.registerTool('plan_network_journey', {
  title: 'Step-free journey from one station to another, now',
  description: `Earliest step-free journey from an entrance in one station to a street exit of another, departing now, with the elevators out now left out everywhere. ${scope} status: found or none. Decided by the graph; read answer.`,
  inputSchema: { from_station: stationParam, from_entrance: placeParam('Starting'), to_station: stationParam },
  annotations: liveOnly
}, async ({ from_station: fromInput, from_entrance: entranceInput, to_station: toInput }) => {
  const fromStation = stationId(fromInput, [entranceInput]);
  const toStation = stationId(toInput);
  const from = placeId(getStation(query, fromStation), entranceInput, 'from');
  const live = await liveNotices();
  const { network, seconds, closed, date, unavailable, unmapped } = networkNow(live.notices);
  if (unavailable) return response({ status: 'SCHEDULE_UNAVAILABLE', answer: unavailable, scheduleDate: date, scope, fromStation, from, toStation, closedNow: closed });
  const exits = new Set(getStation(query, toStation).points.filter(point => point.accessible && point.kind === 'Entrance').map(point => point.id));
  if (!exits.size) return response({ status: 'DATA_INCOMPLETE', answer: `No entrance at ${toStation} is marked accessible in the mapped data; this does not establish inaccessibility.`, scheduleDate: date, scheduleSource, scope, fromStation, from, toStation });
  const journey = journeyPlan(network, from, exits, seconds);
  const closedText = closed.length ? `${closed.length} ${closed.length === 1 ? 'lift' : 'lifts'} closed now applied` : 'no lift closed now';
  const answer = journey
    ? `Mapped step-free route, ${minutes(journey.seconds)}: leave ${clock(journey.departure)}, arrive ${clock(journey.arrival)} at ${journey.to.name}, ${journey.rides} ${journey.rides === 1 ? 'train' : 'trains'} (${closedText}).${unmapped?.length ? ' Some reported closures are outside the mapped network; their impact is unknown.' : ''}`
    : `No mapped step-free journey to ${toStation} within three hours and three trains (${closedText}).`;
  const legs = journey?.legs.map(leg => leg.type === 'ride'
    ? { type: 'ride', route: leg.route, headsign: leg.headsign, from: leg.from.stationName, to: leg.to.stationName, leave: clock(leg.start), arrive: clock(leg.end) }
    : { type: 'walk', from: leg.from.name, to: leg.to.name, seconds: leg.seconds, lift: leg.lift, station: leg.station });
  return response({ source: liveSource(live), statusPage: LIVE_ALERTS_PAGE, scheduleDate: date, scope, fromStation, from, toStation,
    status: journey ? 'found' : 'none', routeStatus: unmapped?.length ? 'DATA_INCOMPLETE' : journey ? 'REACHABLE' : 'UNREACHABLE', answer, seconds: journey?.seconds ?? null, rides: journey?.rides ?? null, legs: legs ?? [],
    closedNow: closed, unmappedClosures: unmapped, dataIncomplete: !!unmapped?.length });
});

server.registerTool('network_reach', {
  title: 'Stations reachable step-free from an entrance, now',
  description: `For each other station, the earliest step-free arrival at one of its street exits from the given entrance, departing now, within three hours and three trains, with the elevators out now left out. ${scope} Decided by the graph; read answer.`,
  inputSchema: { from_station: stationParam, from_entrance: placeParam('Starting') },
  annotations: liveOnly
}, async ({ from_station: fromInput, from_entrance: entranceInput }) => {
  const fromStation = stationId(fromInput, [entranceInput]);
  const from = placeId(getStation(query, fromStation), entranceInput, 'from');
  const live = await liveNotices();
  const { network, seconds, closed, date, unavailable, unmapped } = networkNow(live.notices);
  if (unavailable) return response({ status: 'SCHEDULE_UNAVAILABLE', answer: unavailable, scheduleDate: date, scope, fromStation, from, closedNow: closed });
  const rows = networkReach(network, from, seconds);
  const reached = rows.filter(row => row.reached);
  const within = limit => reached.filter(row => row.seconds <= limit * 60).length;
  const unknown = rows.filter(row => row.status === 'DATA_INCOMPLETE').length;
  const answer = `${reached.length} of ${rows.length} stations reachable on mapped step-free routes within three hours; ${within(30)} within 30 minutes and ${within(60)} within an hour (${closed.length} ${closed.length === 1 ? 'lift' : 'lifts'} closed now applied).${unknown ? ` ${unknown} stations lack a confirmed accessible entrance in the data.` : ''}${unmapped?.length ? ' Some reported closures are not mapped.' : ''}`;
  return response({ source: liveSource(live), statusPage: LIVE_ALERTS_PAGE, scheduleDate: date, scope, fromStation, from, status: 'ok', answer,
    closedNow: closed, unmappedClosures: unmapped, dataIncomplete: !!unmapped?.length || unknown > 0, reachable: rows.map(row => ({ station: row.station, name: row.name, reached: row.reached, status: row.status,
      minutes: row.seconds == null ? null : Math.round(row.seconds / 6) / 10, rides: row.rides, arrival: row.arrival == null ? null : clock(row.arrival) })) });
});

// Which closed lifts to reopen first. The network is built with every lift open once
// per service day; the closures in effect now are applied as a filter on walks.
let openMemo = null;
server.registerTool('plan_network_repairs', {
  title: 'Which closed elevators to repair first, across the network',
  description: `For mapped elevators out now, choose repairs to restore platforms with a mapped step-free way in and out, using station pathways and ignoring the clock. Exact for small searches; bounded approximate for larger searches. ${scope} Check a particular trip with plan_network_journey.`,
  inputSchema: { budget: z.number().int().min(1).max(5).optional().describe('How many lifts can be reopened together. Default 3.') },
  annotations: liveOnly
}, async ({ budget = 3 }) => {
  const live = await liveNotices();
  const owner = liftOwners();
  const closed = [...new Set(live.notices.filter(notice => owner.has(notice.lift)).map(notice => `${owner.get(notice.lift)}/${notice.lift}`))].sort();
  const unmapped = [...new Set(live.notices.filter(notice => !owner.has(notice.lift)).map(notice => notice.lift))];
  const at = Math.floor(Date.now() / 1000);
  const { date } = bostonTime(at);
  if (openMemo?.date !== date) openMemo = { date, network: networkAt(query, at, [], .9, false).network };
  const name = key => stations.find(item => item.id === key.split('/')[0])?.name || key.split('/')[0];
  const lift = key => `#${key.split('/')[1]} at ${name(key)}`;
  const plan = repairPlan(openMemo.network, closed, { budget });
  const lost = plan.allOpen - plan.current;
  const restored = plan.restoredByPlan;
  const stranded = plan.stranded.map(row => `${row.name} at ${row.station}`);
  const strandedText = stranded.length ? ` Stranded now: ${stranded.join('; ')}.` : '';
  const reopenText = plan.plan.reopen.length
    ? `Reopening ${plan.plan.reopen.map(lift).join(' and ')} restores ${restored} of them${plan.plan.method === 'exact' && plan.plan.reopen.length < plan.plan.budget ? ', the fewest lifts that restore the most' : ''}.${plan.plan.method !== 'exact' ? ' This is a bounded approximate search, not a proven optimum.' : ''}`
    : plan.plan.method === 'exact' ? 'No combination within the budget restores any of them.' : 'The bounded approximate search found no restoring combination; an unsearched combination may help.';
  const answer = closed.length === 0
    ? 'No elevator is out now, so there is nothing to repair.'
    : `${closed.length} ${closed.length === 1 ? 'elevator is' : 'elevators are'} out now, leaving ${lost} platform${lost === 1 ? '' : 's'} with no step-free way in or out.${strandedText} ${reopenText}`;
  return response({ source: liveSource(live), statusPage: LIVE_ALERTS_PAGE, scheduleDate: date, scope, status: 'ok', answer,
    closedNow: closed, unmappedClosures: unmapped, dataIncomplete: !!unmapped.length, platformsServedAllOpen: plan.allOpen, platformsServedNow: plan.current, platformsStrandedNow: lost,
    plan: { budget: plan.plan.budget, reopen: plan.plan.reopen.map(key => ({ lift: key, label: lift(key) })), method: plan.plan.method,
      platformsServed: plan.plan.served, restored },
    stranded: plan.stranded.map(row => ({ platform: row.name, station: row.station, stationId: row.station_id })),
    singleLiftOrder: plan.ranking.map(row => ({ lift: row.lift, label: lift(row.lift), restored: row.restored })) });
});

server.registerTool('plan_resilient_network_journey', {
  title: 'Step-free journey between stations that holds up if an elevator fails',
  description: `Like plan_network_journey, but each elevator on the journey is assumed out when the rider reaches it, at origin, transfer or destination; from that landing at that time the planner looks again (walking back, another elevator, or riding out and back). Returns the journey with the earliest worst case among all journeys (at most three trains) arriving within 15 minutes of the earliest: exact minimax for that model, by binary search over the worst case with a constrained earliest-arrival search. Elevators that every journey from the entrance needs are reported as single points of failure and left out of the comparison. ${scope} Decided by the graph; read answer.`,
  inputSchema: { from_station: stationParam, from_entrance: placeParam('Starting'), to_station: stationParam },
  annotations: liveOnly
}, async ({ from_station: fromInput, from_entrance: entranceInput, to_station: toInput }) => {
  const fromStation = stationId(fromInput, [entranceInput]);
  const toStation = stationId(toInput);
  const from = placeId(getStation(query, fromStation), entranceInput, 'from');
  const live = await liveNotices();
  const { network, seconds, closed, date, unavailable, unmapped } = networkNow(live.notices);
  if (unavailable) return response({ status: 'SCHEDULE_UNAVAILABLE', answer: unavailable, scheduleDate: date, scope, fromStation, from, toStation, closedNow: closed });
  const exits = new Set(getStation(query, toStation).points.filter(point => point.accessible && point.kind === 'Entrance').map(point => point.id));
  if (!exits.size) return response({ status: 'DATA_INCOMPLETE', answer: `No entrance at ${toStation} is marked accessible in the mapped data; this does not establish inaccessibility.`, scheduleDate: date, scheduleSource, scope, fromStation, from, toStation });
  const result = resilientJourney(network, from, exits, seconds);
  if (!result) {
    return response({ source: liveSource(live), scheduleDate: date, scope, fromStation, from, toStation, status: 'none',
      answer: `No mapped step-free journey to ${toStation} within three hours and three trains.`, closedNow: closed, unmappedClosures: unmapped, dataIncomplete: !!unmapped?.length });
  }
  const view = route => ({
    leave: clock(route.departure), arrive: clock(route.arrival), minutes: Math.round(route.seconds / 6) / 10, rides: route.rides,
    worstArrival: route.worst == null ? null : clock(route.worst), avoids: route.avoids,
    ifElevatorOut: route.attempts.map(item => ({ lift: item.lift, station: item.stationName, reached: clock(item.reachedAt),
      arrival: item.arrival == null ? null : clock(item.arrival), delayMinutes: item.delay == null ? null : Math.round(item.delay / 6) / 10,
      ridesOutAndBack: item.turnback, everyJourneyNeedsIt: !!item.unavoidable }))
  });
  const chosen = result.resilient;
  const worst = route => route.worst == null ? 'a failure there leaves no step-free way on' : `worst case arrival ${clock(route.worst)}`;
  const single = result.singlePoints.map(item => `#${item.lift} at ${item.stationName}`);
  const answer = (!result.feasible
    ? `No journey within 15 minutes of the earliest has a finite recovery for every avoidable elevator failure in this model. The earliest arrives ${clock(result.fastest.arrival)}; it is shown as a reference, not a resilient optimum.`
    : result.same
    ? `The earliest journey is also the resilient one: no journey within 15 minutes of it has a smaller worst case. Arrive ${clock(chosen.arrival)}, ${worst(chosen)}.`
    : `Take the resilient journey${chosen.avoids.length ? ` that skips #${chosen.avoids.join(', #')}` : ''}: arrive ${clock(chosen.arrival)} (earliest ${clock(result.fastest.arrival)}); with one avoidable elevator out on arrival, worst ${chosen.worstAvoidable == null ? 'stranded' : clock(chosen.worstAvoidable)} against ${result.fastest.worstAvoidable == null ? 'stranded' : clock(result.fastest.worstAvoidable)}.`)
    + (single.length ? ` Single point of failure: ${single.join(', ')}; check it before leaving.` : '');
  return response({ source: liveSource(live), statusPage: LIVE_ALERTS_PAGE, scheduleDate: date, scope, fromStation, from, toStation,
    status: result.feasible ? 'found' : 'no_finite_resilient_journey', answer, resilient: result.feasible ? view(chosen) : null, earliest: view(result.fastest), sameJourney: result.same, feasible: result.feasible,
    singlePointsOfFailure: result.singlePoints.map(item => ({ lift: item.lift, station: item.stationName })),
    method: result.feasible ? 'exact minimax over journeys within 15 minutes of the earliest' : 'no finite avoidable-failure recovery found within the search bounds', boundedSearches: result.checks, closedNow: closed, unmappedClosures: unmapped, dataIncomplete: !!unmapped?.length });
});

// A journey through one station, walked step by step. The journey is written
// into an isolated temporary copy, in a transaction that is rolled back.
// The child process exits before the copy is removed, including on Windows
// where the native binding keeps database handles open until process exit.
function journeyContext(graph, state, plan) {
  const directory = mkdtempSync(join(tmpdir(), 'switchstep-journey-'));
  try {
    const copy = join(directory, 'station.rl');
    copyFileSync(path, copy);
    if (existsSync(`${path}.wal`)) copyFileSync(`${path}.wal`, `${copy}.wal`);
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('./journey-context-temp.mjs', import.meta.url)), copy], {
      input: JSON.stringify({ graph, state, plan }), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024
    });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error(`Could not read temporary journey context: ${(child.stderr || '').trim() || child.signal || child.status}`);
    return JSON.parse(child.stdout);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
const actionSchema = z.object({
  type: z.enum(['step', 'lift', 'finish', 'move', 'relocate', 'back', 'fail', 'arm', 'reopen', 'retarget', 'choose', 'fallback'])
    .describe('step: one pathway; lift: to the next elevator landing (or ride it and go on); finish: to the destination; move: walk to point over open step-free pathways (refused if there is none); relocate: correct the position to point without walking; back: undo one pathway; fail: elevator out now; arm: elevator fails when reached; reopen; retarget: new destination; choose: resilient or fastest; fallback: take fallback number index'),
  lift: z.string().optional(), point: z.string().optional(), to: z.string().optional(),
  choice: z.enum(['resilient', 'fastest']).optional(), index: z.number().int().optional()
});
server.registerTool('walk_station_journey', {
  title: 'Walk a journey through a station, with elevators failing on the way',
  description: 'Starts at an entrance or platform and applies the actions in order. After each action the plan is solved again from where the rider stands (minimax: least worst case if an elevator ahead fails on arrival), keeping the pathways already walked and every elevator reported out. Returns the timeline, where the rider is, the plan from there, fallbacks when no step-free route is left, and the context graph of each elevator out (pathways needing it, places it cuts, routes at those platforms, recorded notices). Decided by the graph; read answer.',
  inputSchema: { station: stationParam, from: placeParam('Starting'), to: placeParam('Destination'),
    actions: z.array(actionSchema).max(40).describe('Actions in order.'), choice: z.enum(['resilient', 'fastest']).optional(),
    closed: z.array(z.string()).optional().describe('Lift IDs already out when the journey starts.') },
  annotations: readOnly
}, async ({ station: stationInput, from: fromInput, to: toInput, actions, choice = 'resilient', closed = [] }) => {
  const station = stationId(stationInput, [fromInput, toInput]);
  const data = getStation(query, station);
  const from = placeId(data, fromInput, 'from');
  const to = placeId(data, toInput, 'to');
  const lifts = stationLifts(station);
  closed = liftIds(data, closed);
  let state = startJourney({ station, from, to, choice, closed });
  const refused = [];
  const read = current => getStation(query, station, current.closed, current.pace);
  annotateJourneyEvents(read, null, state, planFrom(read(state), state));
  for (const requested of actions) {
    const action = { ...requested };
    if (action.lift) action.lift = liftIds(data, [action.lift])[0];
    if (action.to) action.to = placeId(data, action.to, 'to');
    if (action.point) {
      const matches = data.points.filter(point => point.id === action.point || fold(point.name) === fold(action.point));
      if (matches.length !== 1) throw new Error(`Point "${action.point}" is ${matches.length ? 'ambiguous' : 'not mapped'} at ${data.name}; provide a unique point ID.`);
      action.point = matches[0].id;
    }
    if (action.lift && !lifts.has(action.lift)) throw new Error(`Unknown lift at ${data.name}: ${action.lift}. Lifts: ${[...lifts].join(', ')}`);
    const graph = read(state);
    const next = applyAction(graph, state, planFrom(graph, state), action);
    if (next.notice?.kind === 'unreachable') refused.push({ action: action.type, point: next.notice.point, reason: 'no open step-free pathway from the current position' });
    finishState(read(next), next);
    annotateJourneyEvents(read, state, next, planFrom(read(next), next));
    state = next;
  }
  const graph = read(state);
  const plan = planFrom(graph, state);
  const context = journeyContext(graph, state, plan);
  const name = id => data.points.find(point => point.id === id)?.name || id;
  const remaining = plan.route?.seconds;
  const answer = state.arrived ? `Arrived at ${name(state.position)} after ${minutes(state.elapsed)}.`
    : plan.route ? `At ${name(state.position)} after ${minutes(state.elapsed)}; ${minutes(remaining)} to go on the ${state.choice} plan${plan.route.worst == null ? ', and an elevator ahead failing would leave no step-free way on' : plan.route.worst > remaining ? `, ${minutes(plan.route.worst)} if an elevator ahead fails` : ''}.`
    : `At ${name(state.position)}: no mapped step-free route to ${name(state.to)} from here. ${plan.options.length ? `Fallbacks: ${plan.options.map((option, index) => `${index}: ${option.kind === 'exit' ? `leave by ${name(option.to)}` : `re-enter at ${name(option.from)}`}`).join('; ')}.` : 'No other doorway is mapped as reachable step-free.'}${plan.restoration ? ` Reopening #${plan.restoration.facilities.join(' and #')} would reconnect it.` : ''}`;
  return response({ station, status: state.arrived ? 'arrived' : plan.route ? 'on_route' : 'cut', answer,
    position: { id: state.position, name: name(state.position) }, elapsedSeconds: state.elapsed, closed: state.closed,
    timeline: state.events.map(item => ({ kind: item.kind, at: item.at, lift: item.lift, place: name(item.to || item.position),
      remainingBefore: item.remainingBefore, remainingAfter: item.remainingAfter, worstBefore: item.worstBefore, worstAfter: item.worstAfter, discovered: item.discovered, destination: item.to })),
    plan: plan.route ? { seconds: remaining, worstSeconds: plan.route.worst, lifts: [...new Set(plan.route.edges.map(edge => edge.facility).filter(Boolean))],
      steps: plan.route.edges.map(edge => ({ to: name(edge.to), seconds: edge.seconds, lift: edge.facility || null })) } : null,
    alternatives: plan.frontier.map(row => ({ seconds: row.seconds, worstSeconds: row.worst, lifts: row.lifts })),
    fallbacks: plan.options.map((option, index) => ({ index, kind: option.kind, place: name(option.kind === 'exit' ? option.to : option.from), seconds: option.seconds })),
    refused, context: context.lifts, connectedContext: context });
});

await server.connect(new StdioServerTransport());
