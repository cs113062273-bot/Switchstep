// Journeys between stations, and what is reachable step-free across the network
// at a given time. The search is the same schedule-aware planner the station
// views use (planTimetable): walks are step-free pathways, rides are scheduled
// trips whose stops are all wheelchair-accessible, and a lift closed now removes
// every pathway that needs it, in any station.
import { networkData } from './graph.js';
import { bostonTime, buildNetwork, explainTimetable, planTimetable } from './timetable.js';

export const NETWORK_RIDES = 3;
export const NETWORK_HORIZON = 3 * 3600;

/**
 * Network for a moment. `closed` holds lift keys ("station/lift") in effect now.
 */
export function networkAt(query, at, closed = [], pace = .9, requireSchedule = true) {
  const { date, previous, seconds } = bostonTime(at);
  const data = networkData(query, date, previous, null, '', closed, pace, requireSchedule);
  return { network: buildNetwork(data), seconds, date, coverage: data.coverage };
}

// Points keyed by id, with their station, for naming each step.
export function pointInfo(network, id) {
  const point = network.points.get(id);
  return point ? { id, name: point.name, kind: point.kind, station: point.station, stationName: point.stationName } : { id, name: id };
}

export function describeLegs(network, path) {
  const legs = [];
  for (const step of path.edges) {
    if (step.type === 'ride') {
      legs.push({ type: 'ride', route: step.route, headsign: step.headsign, start: step.start, end: step.end,
        from: pointInfo(network, step.from), to: pointInfo(network, step.to) });
    } else {
      legs.push({ type: 'walk', start: step.start, end: step.end, seconds: step.seconds,
        from: pointInfo(network, step.from), to: pointInfo(network, step.to), lift: step.facility || null,
        station: network.points.get(step.from)?.station || null });
    }
  }
  return legs;
}

/**
 * Earliest step-free journey from `from` (a point id) to any point in `targets`
 * (a Set of point ids), departing at `seconds` (service-day seconds, Boston).
 */
export function journeyPlan(network, from, targets, seconds, { horizon = NETWORK_HORIZON, maxRides = NETWORK_RIDES } = {}) {
  const goals = new Set([...targets].filter(id => id !== from));
  if (!goals.size) return null;
  const path = planTimetable(network, from, goals, seconds, { maxRides, horizon });
  if (!path) return null;
  const legs = describeLegs(network, path);
  return {
    from: pointInfo(network, from), to: pointInfo(network, path.end), departure: seconds, arrival: path.arrival,
    seconds: path.seconds, rides: path.rides, legs
  };
}

/**
 * For every station other than the origin's, the earliest step-free time from
 * `from` to one of its street entrances, one entry per station reached.
 */
export function networkReach(network, from, seconds, { horizon = NETWORK_HORIZON, maxRides = NETWORK_RIDES } = {}) {
  const origin = network.points.get(from)?.station;
  const byStation = new Map();
  for (const [id, point] of network.points) {
    if (point.kind !== 'Entrance' || point.station === origin) continue;
    if (!byStation.has(point.station)) byStation.set(point.station, { name: point.stationName, entrances: new Set() });
    if (point.accessible) byStation.get(point.station).entrances.add(id);
  }
  const rows = [];
  for (const [station, { name, entrances }] of byStation) {
    const path = entrances.size ? planTimetable(network, from, entrances, seconds, { maxRides, horizon }) : null;
    rows.push({ station, name, status: entrances.size ? (path ? 'REACHABLE' : 'UNREACHABLE') : 'DATA_INCOMPLETE', reached: entrances.size ? !!path : null, seconds: path ? path.seconds : null,
      arrival: path ? path.arrival : null, rides: path ? path.rides : null, exit: path ? pointInfo(network, path.end) : null });
  }
  return rows.sort((a, b) => (a.seconds ?? Infinity) - (b.seconds ?? Infinity) || a.name.localeCompare(b.name));
}

