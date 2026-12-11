// Minimax across a whole journey between stations.
//
// Model. A rider follows a journey and finds one of its elevators out on
// arriving at its landing, at the origin station, at a transfer or at the
// destination. From that landing, at that moment, the schedule-aware planner
// looks again with that elevator closed (walking back, another elevator, or
// riding out and back), allowed one train more than the journey's limit. The
// worst case of a journey is the latest of its own arrival and every such
// recovery arrival. Elevators that no journey from the entrance can avoid are
// reported as single points of failure and left out of the comparison, since
// no choice of journey changes them.
//
// Search. The resilient journey has the least worst case among journeys
// arriving within `maxExtra` of the earliest arrival (ties: the earlier
// arrival). Whether some journey has worst case <= B is decided by one
// earliest-arrival search that may take an elevator at time t only if the
// recovery from its landing at t arrives by B. Timetables are first-in
// first-out (leaving later never arrives earlier), so arriving earlier at a
// landing never makes its recovery later, and the earliest-arrival search
// with that rule finds a journey within B whenever one exists. A binary
// search over B then gives the optimum, exact for this model. A lower bound
// on the time left to the destination (fastest walks and runs, ignoring
// waits) prunes the search.
import { planTimetable } from './timetable.js';
import { describeLegs, NETWORK_HORIZON, NETWORK_RIDES, pointInfo } from './network-journey.js';

const reverseCache = new WeakMap();

// Each walk and each scheduled run between two stops, reversed, at its
// fastest time of the day.
function reverseGraph(network) {
  if (reverseCache.has(network)) return reverseCache.get(network);
  const reverse = new Map();
  const add = (from, to, seconds) => {
    if (!reverse.has(to)) reverse.set(to, []);
    reverse.get(to).push({ from, seconds });
  };
  for (const [from, walks] of network.walks) for (const walk of walks) add(from, walk.to, walk.seconds);
  for (const [from, options] of network.departures) {
    for (const { index, stops, runs } of options) {
      for (const stop of stops) {
        let best = Infinity;
        for (const run of runs) {
          const seconds = run.arr[stop.position] - run.dep[index];
          if (seconds >= 0 && seconds < best) best = seconds;
        }
        if (best < Infinity) add(from, stop.point, best);
      }
    }
  }
  reverseCache.set(network, reverse);
  return reverse;
}

// Lower bound on the seconds from each point to the nearest target.
function remainingBound(network, targets) {
  const reverse = reverseGraph(network);
  const bound = new Map();
  const heap = [];
  const push = (point, value) => {
    heap.push([value, point]);
    for (let i = heap.length - 1; i > 0;) {
      const parent = (i - 1) >> 1;
      if (heap[parent][0] <= heap[i][0]) break;
      [heap[parent], heap[i]] = [heap[i], heap[parent]];
      i = parent;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const left = 2 * i + 1, right = left + 1;
        let small = i;
        if (left < heap.length && heap[left][0] < heap[small][0]) small = left;
        if (right < heap.length && heap[right][0] < heap[small][0]) small = right;
        if (small === i) break;
        [heap[small], heap[i]] = [heap[i], heap[small]];
        i = small;
      }
    }
    return top;
  };
  for (const target of targets) push(target, 0);
  while (heap.length) {
    const [value, point] = pop();
    if (bound.has(point)) continue;
    bound.set(point, value);
    for (const edge of reverse.get(point) || []) if (!bound.has(edge.from)) push(edge.from, value + edge.seconds);
  }
  return bound;
}

function blocking(keys) {
  return keys.size ? (walk, time) => keys.has(walk.liftKey) ? null : time : undefined;
}

/**
 * @param network buildNetwork output for the moment of departure
 * @param from point id
 * @param targets Set of point ids
 * @param seconds service-day seconds of departure
 */
export function resilientJourney(network, from, targets, seconds, {
  horizon = NETWORK_HORIZON, maxRides = NETWORK_RIDES, maxExtra = 900
} = {}) {
  const until = seconds + horizon;
  const goals = new Set([...targets].filter(id => id !== from));
  if (!goals.size) return null;
  const fastestPath = planTimetable(network, from, goals, seconds, { maxRides, horizon });
  if (!fastestPath) return null;
  const memo = new Map();
  // Arrival after finding `liftKey` out at `point` at `time` with `rides` taken.
  const recover = (point, time, liftKey, rides) => {
    const key = `${liftKey}|${point}|${time}|${rides}`;
    if (!memo.has(key)) {
      const path = planTimetable(network, point, goals, time, {
        maxRides: maxRides + 1, ridesTaken: rides, horizon: until - time, walkStart: blocking(new Set([liftKey]))
      });
      memo.set(key, path || null);
    }
    return memo.get(key);
  };
  // Single points of failure: elevators of the earliest journey without which
  // no journey exists. Any journey uses them, so they cannot be avoided.
  const unavoidable = new Set();
  for (const key of new Set(fastestPath.edges.map(edge => edge.liftKey).filter(Boolean))) {
    if (!planTimetable(network, from, goals, seconds, { maxRides, horizon, walkStart: blocking(new Set([key])) })) unavoidable.add(key);
  }
  const bound = remainingBound(network, goals);
  const latest = Math.min(until, fastestPath.arrival + maxExtra);
  let checks = 0;
  const within = ceiling => {
    checks++;
    return planTimetable(network, from, goals, seconds, {
      maxRides, horizon: Math.min(latest, ceiling) - seconds,
      prune: (point, at) => at + (bound.get(point) ?? Infinity) > ceiling,
      walkStart: (walk, time, rides) => {
        if (!walk.liftKey || unavoidable.has(walk.liftKey)) return time;
        const recovery = recover(walk.from, time, walk.liftKey, rides);
        return recovery && recovery.arrival <= ceiling ? time : null;
      }
    });
  };
  const evaluate = path => {
    const attempts = [];
    let rides = 0;
    for (const step of path.edges) {
      if (step.type === 'ride') { rides++; continue; }
      if (!step.liftKey) continue;
      const recovery = recover(step.from, step.start, step.liftKey, rides);
      const point = network.points.get(step.from);
      attempts.push({
        liftKey: step.liftKey, lift: step.facility, station: point?.station, stationName: point?.stationName,
        landing: pointInfo(network, step.from), reachedAt: step.start, unavoidable: unavoidable.has(step.liftKey),
        arrival: recovery ? recovery.arrival : null, delay: recovery ? recovery.arrival - path.arrival : null,
        // More trains than the rest of the original journey: the recovery rides out and back.
        turnback: recovery ? recovery.rides > path.rides : false,
        recovery: recovery ? { arrival: recovery.arrival, rides: recovery.rides - rides, legs: describeLegs(network, recovery) } : null
      });
    }
    const counted = attempts.filter(item => !item.unavoidable);
    const stranded = attempts.some(item => item.arrival == null);
    return {
      path, attempts,
      worst: stranded ? null : Math.max(path.arrival, ...attempts.map(item => item.arrival)),
      avoidableStranded: counted.filter(item => item.arrival == null).length,
      // Worst case over the failures a choice of journey can avoid.
      worstAvoidable: counted.some(item => item.arrival == null) ? null : Math.max(path.arrival, ...counted.map(item => item.arrival))
    };
  };
  const fastest = evaluate(fastestPath);
  let resilient = fastest;
  let optimum = fastest.worstAvoidable;
  let feasible = true;
  // Upper end: the earliest journey's own worst case when it has one;
  // otherwise the latest time any recovery can arrive.
  let upper = fastest.worstAvoidable ?? until;
  let best = fastest.worstAvoidable == null ? within(upper) : fastestPath;
  if (!best) feasible = false;
  else {
    let lower = fastestPath.arrival;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      const found = within(middle);
      if (found) { upper = middle; best = found; } else lower = middle + 1;
    }
    resilient = evaluate(best);
    optimum = upper;
  }
  const signature = path => path.edges.map(edge => edge.type === 'ride' ? `${edge.route}@${edge.start}` : edge.id).join('>');
  const same = signature(resilient.path) === signature(fastestPath);
  const fastestLifts = new Set(fastestPath.edges.map(edge => edge.liftKey).filter(Boolean));
  const resilientLifts = new Set(resilient.path.edges.map(edge => edge.liftKey).filter(Boolean));
  const summary = item => ({
    departure: seconds, arrival: item.path.arrival, seconds: item.path.arrival - seconds, rides: item.path.rides, worst: item.worst,
    worstAvoidable: item.worstAvoidable, avoidableStranded: item.avoidableStranded, attempts: item.attempts,
    avoids: [...fastestLifts].filter(key => !resilientLifts.has(key)).map(key => key.split('/').pop()),
    from: pointInfo(network, from), to: pointInfo(network, item.path.end), legs: describeLegs(network, item.path)
  });
  return {
    method: feasible ? 'exact' : 'no_finite_solution', fastest: { ...summary(fastest), avoids: [] }, resilient: summary(resilient), same, feasible, optimum,
    maxExtra, checks, recoveries: memo.size, maxRides,
    singlePoints: [...unavoidable].map(key => {
      const attempt = fastest.attempts.find(item => item.liftKey === key);
      return { lift: attempt.lift, station: attempt.station, stationName: attempt.stationName, landing: attempt.landing };
    })
  };
}
