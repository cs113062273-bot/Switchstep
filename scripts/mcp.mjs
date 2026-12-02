import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { archivedScenario, dependenceCypher, getStation, searchWaypoints, stationAlerts } from '../src/graph.js';
import { analyze, endpoints, stationImpact } from '../src/routing.js';
import { archiveDetour } from '../src/timetable.js';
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

server.registerTool('find_waypoint', {
  title: 'Find station waypoints',
  description: 'Search the local GTFS snapshot for a station, entrance or platform. Results include station and waypoint IDs.',
  inputSchema: { text: z.string().min(2).max(100) },
  annotations: readOnly
}, ({ text }) => response({ hits: searchWaypoints(query, text) }));

server.registerTool('inspect_station', {
  title: 'Inspect station endpoints and lift dependencies',
  description: 'List potential transfer endpoints, mapped lifts and directed pathways attached to each lift.',
  inputSchema: { station: z.string().min(1) },
  annotations: readOnly
}, ({ station }) => {
  const data = getStation(query, station);
  return response({ source, id: station, name: data.name, points: endpoints(data), lifts: data.lifts, alerts: stationAlerts(query, station), dependencies: query(dependenceCypher, { station }) });
});

server.registerTool('replay_elevator_notice', {
  title: 'Replay an archived elevator closure notice',
  description: 'Apply all archived closure notice windows at the selected alert start and report station access impact. Pass an entry from inspect_station.',
  inputSchema: { station: z.string().min(1), entry: z.string().min(1) },
  annotations: readOnly
}, ({ station, entry }) => {
  const scenario = archivedScenario(query, station, entry);
  return response({ ...scenario, source, stationImpact: stationImpact(getStation(query, station, scenario.closed)) });
});

server.registerTool('plan_archived_rail_detour', {
  title: 'Find a dated rail detour under a recorded elevator closure',
  description: 'Find the earliest mapped route using up to two scheduled rapid-transit rides. Use an archived notice entry from inspect_station. Pass @exit to reach any mapped street exit in the same station.',
  inputSchema: {
    station: z.string().min(1), entry: z.string().min(1), from: z.string().min(1), to: z.string().min(1),
    pace: z.number().min(0.3).max(3).optional()
  },
  annotations: readOnly
}, ({ station, entry, from, to, pace }) => {
  const replay = archivedScenario(query, station, entry);
  const data = getStation(query, station, replay.closed, pace);
  return response({ notice: replay.selected, closed: replay.closed, model: 'Published GTFS departures and archived closure context',
    ...archiveDetour(query, data, from, to, replay.selected.start, replay.closed, pace, replay.selected) });
});

server.registerTool('plan_step_free_transfer', {
  title: 'Plan a step-free transfer and its single-lift detours',
  description: 'Compare the fastest station route, minimax backup within the time budget and one-closure outcomes. Uses a local GTFS snapshot with hypothetical lift conditions. Use @exit as a destination for any mapped exit.',
  inputSchema: {
    station: z.string().min(1),
    from: z.string().min(1),
    to: z.string().min(1),
    closed: z.array(z.string()).optional(),
    extraSeconds: z.number().int().min(0).max(900).optional(),
    pace: z.number().min(0.3).max(3).optional()
  },
  annotations: readOnly
}, ({ station, from, to, closed = [], extraSeconds = 60, pace = 0.9 }) => {
  const data = getStation(query, station, closed, pace);
  const unknown = closed.filter(id => !data.lifts.some(lift => lift.id === id));
  if (unknown.length) throw new Error(`Unknown lifts in this station: ${unknown.join(', ')}`);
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

await server.connect(new StdioServerTransport());
