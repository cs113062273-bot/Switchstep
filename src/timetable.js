import { networkData } from './graph.js';
import { ANY_EXIT, endpoints } from './routing.js';
import { followsAdvisory, reviewedExitDirections } from './advisory-review.js';

const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
export const CHANGE_MARGIN = 30;

export function bostonTime(epoch) {
  const fields = Object.fromEntries(clock.formatToParts(epoch * 1000).map(({ type, value }) => [type, value]));
  const date = `${fields.year}-${fields.month}-${fields.day}`;
  const before = new Date(`${date}T00:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  return { date, previous: before.toISOString().slice(0, 10),
    seconds: Number(fields.hour) * 3600 + Number(fields.minute) * 60 + Number(fields.second) };
}

function indexBy(rows, key) {
  const result = new Map();
  for (const row of rows) {
    if (!result.has(row[key])) result.set(row[key], []);
    result.get(row[key]).push(row);
  }
  return result;
}

function firstDepartureAfter(runList, at, position) {
  let lower = 0;
  let upper = runList.length;
  while (lower < upper) {
    const index = (lower + upper) >>> 1;
    if (runList[index].dep[position] < at) lower = index + 1;
    else upper = index;
  }
  return lower;
}

export function buildNetwork(graph) {
  const walks = indexBy(graph.edges, 'from');
  const points = new Map(graph.points.map(point => [point.id, point]));
  const patterns = indexBy(graph.patterns, 'pattern');
  const schedule = indexBy(graph.active, 'pattern');
  const departures = new Map();
  for (const [id, calls] of patterns) {
    const records = schedule.get(id) || [];
    const size = calls.length;
    if (!records.length || !size) continue;
    const runs = [];
    for (const record of records) {
      for (let index = 0; index < record.arrival.length; index += size) {
        runs.push({ arr: record.arrival.slice(index, index + size).map(value => value + record.offset),
          dep: record.departure.slice(index, index + size).map(value => value + record.offset) });
      }
    }
    for (let i = 0; i < calls.length - 1; i++) {
      const call = calls[i];
      if (!(call.flags & 1)) continue;
      if (!departures.has(call.point)) departures.set(call.point, []);
      departures.get(call.point).push({ call, index: i, stops: calls.slice(i + 1).filter(stop => stop.flags & 2),
        runs: [...runs].sort((a, b) => a.dep[i] - b.dep[i]) });
    }
  }
  return { walks, points, departures };
}

// A boarding relaxes every downstream stop served by its trip, so staying on
// a train through several stops consumes one ride and never invents a transfer.
export function planTimetable(network, from, target, departure, {
  maxRides = 2, horizon = 5400, turnAt = null, exitLift = null, ridesTaken = 0, walkStart, prune
} = {}) {
  const until = departure + horizon;
  const key = (point, rides, usedLift) => `${rides}:${usedLift ? 1 : 0}:${point}`;
  const first = { point: from, rides: ridesTaken, at: departure, usedLift: false, key: key(from, ridesTaken, false) };
  const open = new Map([[first.key, first]]);
  const best = new Map(open);
  const settled = new Set();
  function offer(point, rides, at, previous, step, usedLift = previous.usedLift) {
    const id = key(point, rides, usedLift);
    if (at > until || settled.has(id) || at >= (best.get(id)?.at ?? Infinity) || prune?.(point, at)) return;
    const item = { point, rides, at, previous, step, usedLift, key: id };
    open.set(id, item);
    best.set(id, item);
  }
  while (open.size) {
    let here;
    for (const candidate of open.values()) {
      if (!here || candidate.at < here.at || (candidate.at === here.at && candidate.rides < here.rides)) here = candidate;
    }
    open.delete(here.key);
    settled.add(here.key);
    if (target.has(here.point) && (!turnAt || here.rides === 2) && (!exitLift || here.usedLift)) {
      const edges = [];
      for (let end = here; end.previous; end = end.previous) edges.push(end.step);
      return { from, end: here.point, departure, arrival: here.at, seconds: here.at - departure, rides: here.rides, edges: edges.reverse() };
    }
    for (const walk of network.walks.get(here.point) || []) {
      const usedLift = here.usedLift || (exitLift && walk.facility === exitLift && here.rides === 2);
      const start = walkStart ? walkStart(walk, here.at, here.rides) : here.at;
      if (start == null) continue;
      const end = start + walk.seconds;
      offer(walk.to, here.rides, end, here, { ...walk, type: 'walk', start, end }, !!usedLift);
    }
    if (here.rides >= maxRides) continue;
    for (const option of network.departures.get(here.point) || []) {
      const { call, index, stops, runs } = option;
      const first = firstDepartureAfter(runs, here.at + (here.rides ? CHANGE_MARGIN : 0), index);
      for (let i = first; i < runs.length && runs[i].dep[index] <= until; i++) {
        const run = runs[i];
        for (const stop of stops) {
          if (turnAt && here.rides === 0 && !turnAt.includes(network.points.get(stop.point)?.stationName)) continue;
          const arrive = run.arr[stop.position];
          if (arrive < run.dep[index] || stop.point === here.point) continue;
          offer(stop.point, here.rides + 1, arrive, here, {
            type: 'ride', from: here.point, to: stop.point, route: call.name, headsign: call.headsign,
            start: run.dep[index], end: arrive
          });
        }
      }
    }
  }
  return null;
}

export function explainTimetable(path, points) {
  if (!path) return null;
  return { ...path, edges: path.edges.map(edge => ({ ...edge, fromPoint: points.get(edge.from), toPoint: points.get(edge.to) })) };
}

export function archiveDetour(query, station, from, to, at, closed, pace = 0.9, notice = null) {
  const choices = endpoints(station);
  const goals = new Set(to === ANY_EXIT
    ? choices.filter(point => point.kind === 'Entrance' && point.id !== from).map(point => point.id)
    : choices.filter(point => point.id === to && point.id !== from).map(point => point.id));
  if (!station.points.some(point => point.id === from) || !goals.size) throw new Error('Choose mapped points for the rail detour.');
  const { date, previous, seconds } = bostonTime(at);
  const network = buildNetwork(networkData(query, date, previous, at, station.id, closed, pace));
  const plan = explainTimetable(planTimetable(network, from, goals, seconds), network.points);
  const review = reviewedExitDirections.get(notice?.id);
  if (!review || review.platform !== from || (to !== ANY_EXIT && !choices.some(point => point.id === to && point.kind === 'Entrance'))) {
    return { date, plan, agency: null };
  }
  const matchesFastest = followsAdvisory(plan, review);
  const witness = matchesFastest ? plan : explainTimetable(planTimetable(network, from, goals, seconds, {
    turnAt: review.turnAt, exitLift: review.elevator
  }), network.points);
  return { date, plan, agency: { ...review, matchesFastest, witness, conflicts: notice.conflicts || [] } };
}

export const RECHECK_SECONDS = 60;

/**
 * Replays the "wait and replan" policy over an archived disruption. The rider
 * plans with the lift states visible at that moment, follows the plan, and
 * replans from the current point when a planned lift is found closed. With no
 * route, the rider waits and checks again every `poll` seconds. Planning never
 * reads a notice end time: only the outcome of the replay depends on when the
 * archive says a lift reopened. Closures in `closed` are treated as lasting
 * through the whole horizon.
 */
export function recheckJourney(query, station, from, to, at, closed, pace = 0.9,
  { poll = RECHECK_SECONDS, horizon = 5400, maxRides = 2 } = {}) {
  const choices = endpoints(station);
  const goals = new Set(to === ANY_EXIT
    ? choices.filter(point => point.kind === 'Entrance' && point.id !== from).map(point => point.id)
    : choices.filter(point => point.id === to && point.id !== from).map(point => point.id));
  if (!station.points.some(point => point.id === from) || !goals.size) throw new Error('Choose mapped points for the recheck replay.');
  const { date, previous, seconds } = bostonTime(at);
  const data = networkData(query, date, previous, null, station.id, closed, pace);
  const network = buildNetwork(data);
  const cache = new Map();
  const observedAt = local => {
    if (!cache.has(local)) {
      const epoch = at + local - seconds;
      cache.set(local, new Set(data.notices.filter(notice => notice.start <= epoch && epoch < notice.end).map(notice => notice.key)));
    }
    return cache.get(local);
  };
  const end = seconds + horizon;
  const steps = [];
  let rider = { point: from, at: seconds, rides: 0 };
  let impossible = null;
  let plans = 0;
  let discoveries = 0;
  const wait = (point, start, stop) => {
    const last = steps.at(-1);
    if (last?.type === 'wait' && last.from === point && last.end === start) last.end = stop;
    else steps.push({ type: 'wait', from: point, to: point, start, end: stop });
  };
  while (rider.at < end) {
    const closures = observedAt(rider.at);
    const signature = [...closures].sort().join('|');
    // A later departure with the same visible state cannot find a train the
    // previous search missed, because both share the same absolute horizon.
    if (!impossible || impossible.point !== rider.point || impossible.rides !== rider.rides || impossible.signature !== signature) {
      const route = planTimetable(network, rider.point, goals, rider.at, {
        maxRides, ridesTaken: rider.rides, horizon: end - rider.at,
        walkStart: (walk, time) => closures.has(walk.liftKey) ? null : time
      });
      plans++;
      if (route) {
        let blocked = null;
        let rides = rider.rides;
        for (const step of route.edges) {
          if (step.type !== 'ride' && step.liftKey && observedAt(step.start).has(step.liftKey)) {
            blocked = step;
            break;
          }
          if (step.type === 'ride') rides++;
          steps.push(step);
        }
        if (!blocked) {
          const arrival = route.arrival;
          const edges = explainTimetable({ edges: steps }, network.points).edges;
          const waits = edges.filter(step => step.type === 'wait').map(step => ({
            ...step, reopened: [...observedAt(step.start)].filter(key => !observedAt(step.end).has(key))
          }));
          return { from, end: route.end, departure: seconds, arrival, seconds: arrival - seconds, rides, plans, discoveries,
            waitingSeconds: waits.reduce((sum, step) => sum + step.end - step.start, 0), waits,
            edges: edges.map(step => step.type === 'wait' ? waits.find(item => item.start === step.start) : step), date };
        }
        discoveries++;
        rider = { point: blocked.from, at: blocked.start, rides };
        impossible = null;
        continue;
      }
      impossible = { point: rider.point, rides: rider.rides, signature };
    }
    const next = Math.min(end, rider.at + poll);
    wait(rider.point, rider.at, next);
    rider = { ...rider, at: next };
  }
  return { from, departure: seconds, seconds: null, plans, discoveries, date };
}

export function serviceClock(seconds) {
  const day = 86400;
  const local = (seconds % day + day) % day;
  const h = Math.floor(local / 3600);
  return `${h % 12 || 12}:${String(Math.floor(local / 60) % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}${seconds >= day ? ' +1 day' : ''}`;
}

