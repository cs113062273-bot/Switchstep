import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { networkData } from '../src/graph.js';
import { bostonTime, buildNetwork, planTimetable } from '../src/timetable.js';
import { recoveryAnalysis } from '../src/recovery.js';
import { ANY_EXIT } from '../src/routing.js';
import { nativeGraph } from './native.mjs';

const read = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const [feed, archive, reference] = await Promise.all([
  read('../public/data/mbta.json'), read('../public/data/mbta-alerts.json'), read('../docs/recovery-benchmark.json')
]);
const store = fileURLToPath(new URL('../store/mbta.rl', import.meta.url));
const { query } = nativeGraph(store, true);
const POLL = 60;
const HORIZON = 90 * 60;
const MAX_RIDES = 2;
const stations = new Map(feed.stations.map(station => [station.id, station]));
const liftKey = (station, lift) => `${station}/${lift}`;
const noticesByLift = new Map();
for (const notice of archive.notices) {
  const id = liftKey(notice.station, notice.lift);
  if (!noticesByLift.has(id)) noticesByLift.set(id, []);
  noticesByLift.get(id).push(notice);
}
for (const notices of noticesByLift.values()) notices.sort((a, b) => a.start - b.start);

const walks = new Map();
for (const station of stations.values()) {
  for (const edge of station.edges) {
    if (!walks.has(edge.from)) walks.set(edge.from, []);
    walks.get(edge.from).push({
      ...edge, seconds: edge.meters > 0 ? Math.ceil(edge.meters / .9) : edge.seconds,
      liftKey: edge.facility ? liftKey(station.id, edge.facility) : null
    });
  }
}

function observedClosures(at) {
  return new Set([...noticesByLift].filter(([, notices]) =>
    notices.some(notice => notice.start <= at && at < notice.end)).map(([id]) => id));
}

function firstUnblocked(id, at) {
  let start = at;
  for (const notice of noticesByLift.get(id) || []) {
    if (notice.start > start) break;
    if (notice.end > start) start = notice.end;
  }
  return start;
}

function execute(path, ridesTaken, observedAt) {
  let rides = ridesTaken;
  for (const step of path.edges) {
    if (step.type === 'ride') rides++;
    else if (step.liftKey && observedAt(step.start).has(step.liftKey)) {
      return { point: step.from, at: step.start, rides };
    }
  }
  return { point: path.end, at: path.arrival, rides, complete: true };
}

function replay(network, goals, origin, start, observedAt, policy, maxRides = MAX_RIDES) {
  const end = start + HORIZON;
  let rider = { point: origin, at: start, rides: 0 };
  let impossible;
  let plans = 0;
  let discoveries = 0;
  while (rider.at < end) {
    const closures = observedAt(rider.at);
    const signature = [...closures].join('|');
    // If a later departure has the same closure state, the preceding search
    // already considered all of its trains within the common absolute horizon.
    const shouldPlan = !impossible || impossible.point !== rider.point ||
      impossible.rides !== rider.rides || impossible.signature !== signature;
    if (shouldPlan) {
      const route = planTimetable(network, rider.point, goals, rider.at, {
        maxRides, ridesTaken: rider.rides, horizon: end - rider.at,
        walkStart: (walk, at) => closures.has(walk.liftKey) ? null : at
      });
      plans++;
      if (route) {
        rider = execute(route, rider.rides, observedAt);
        if (rider.complete) return { seconds: rider.at - start, rides: rider.rides, plans, discoveries };
        discoveries++;
        if (policy === 'freeze') break;
        continue;
      }
      impossible = { point: rider.point, rides: rider.rides, signature };
    }
    if (policy === 'freeze') break;
    rider.at += POLL;
  }
  return { seconds: null, rides: null, plans, discoveries };
}

const seeded = reference.recorded.map(recorded => {
  const candidates = archive.notices.filter(notice => notice.id === recorded.id &&
    stations.get(notice.station)?.name === recorded.station);
  assert.equal(candidates.length, 1, `The published reference must identify one archive window for ${recorded.id}`);
  const [notice] = candidates;
  const available = observedClosures(notice.start);
  assert.deepEqual([...available].filter(id => id.startsWith(notice.station + '/')).sort(),
    recorded.closedAtOrigin.map(lift => liftKey(notice.station, lift)).sort());
  return { notice, station: stations.get(notice.station), recorded };
});
const cases = [];
let staticPlans = 0;
const productMs = [];
const productMismatches = [];
let productInvalid = 0;
for (const { notice, station, recorded } of seeded) {
  const { date, previous, seconds } = bostonTime(notice.start);
  const base = buildNetwork(networkData(query, date, previous, notice.start, station.id, [], .9));
  const network = { ...base, walks };
  const goals = new Set(station.points.filter(point => point.kind === 'Entrance' && point.accessible).map(point => point.id));
  const snapshotCache = new Map();
  const epoch = at => notice.start + at - seconds;
  const observedAt = at => {
    if (!snapshotCache.has(at)) snapshotCache.set(at, observedClosures(epoch(at)));
    return snapshotCache.get(at);
  };
  for (const expected of recorded.cases) {
    const closures = observedAt(seconds);
    const frozenPlan = planTimetable(network, expected.origin, goals, seconds, {
      maxRides: MAX_RIDES, horizon: HORIZON, walkStart: (walk, at) => closures.has(walk.liftKey) ? null : at
    });
    assert.equal(frozenPlan?.seconds ?? null, expected.duration, `${notice.entry} ${expected.origin} baseline parity`);
    staticPlans += Number(Boolean(frozenPlan));
    const freeze = replay(network, goals, expected.origin, seconds, observedAt, 'freeze');
    const recheck = replay(network, goals, expected.origin, seconds, observedAt, 'recheck');
    const stationOnly = replay(network, goals, expected.origin, seconds, observedAt, 'recheck', 0);
    const oracle = planTimetable(network, expected.origin, goals, seconds, {
      maxRides: MAX_RIDES, horizon: HORIZON,
      walkStart: (walk, at) => seconds + firstUnblocked(walk.liftKey, epoch(at)) - notice.start
    });
    for (const reached of [freeze, recheck, stationOnly]) {
      if (reached.seconds != null) assert(oracle && oracle.seconds <= reached.seconds);
    }
    // The shipped product path: Relate store -> recoveryAnalysis, which the
    // browser worker and MCP server both call. It must reproduce this
    // reference replay, which reads walks and notices from the raw JSON.
    const t = performance.now();
    const product = recoveryAnalysis(query, { id: station.id, from: expected.origin, to: ANY_EXIT, entry: notice.entry,
      closed: recorded.closedAtOrigin, rail: true });
    productMs.push(performance.now() - t);
    const productRail = product.recovery.options.find(option => option.kind === 'rail' && !option.followsAdvisory) ||
      product.recovery.options.find(option => option.kind === 'rail');
    const productRecheck = product.recovery.recheck;
    if ((productRail?.route.seconds ?? null) !== (frozenPlan?.seconds ?? null) || productRecheck?.seconds !== recheck.seconds) {
      productMismatches.push({ entry: notice.entry, origin: expected.origin, rail: productRail?.route.seconds ?? null,
        frozen: frozenPlan?.seconds ?? null, recheck: productRecheck?.seconds ?? null, reference: recheck.seconds });
    }
    if (productRecheck?.seconds != null) {
      // The returned itinerary must be contiguous in time and place, and never
      // enter a lift while the archive or a lasting closure has it closed.
      let at = productRecheck.departure, point = expected.origin;
      for (const step of productRecheck.edges) {
        if (step.from !== point || step.start < at || (step.type === 'wait' && step.start !== at)) { productInvalid++; break; }
        if (step.type === 'walk' && step.liftKey && observedAt(step.start).has(step.liftKey)) { productInvalid++; break; }
        at = step.end;
        point = step.to;
      }
      if (point !== productRecheck.end || at !== productRecheck.arrival) productInvalid++;
    }
    cases.push({ entry: notice.entry, station: station.name, origin: expected.origin,
      frozenPlan: frozenPlan?.seconds ?? null, freeze, recheck, stationOnly, oracle: oracle?.seconds ?? null,
      productOptions: product.recovery.options.map(option => ({ kind: option.kind, seconds: option.route.seconds, waiting: option.waitingSeconds ?? 0 })) });
  }
}
assert.equal(cases.length, reference.totals.platformWindowsWithoutExit);
assert.equal(staticPlans, reference.totals.restoredByRail);

const summarize = policy => {
  const successes = cases.map(row => typeof row[policy] === 'object' && row[policy] !== null ? row[policy].seconds : row[policy])
    .filter(seconds => seconds != null).sort((a, b) => a - b);
  const middle = Math.floor(successes.length / 2);
  const medianSeconds = successes.length ? (successes[middle] + successes[Math.floor((successes.length - 1) / 2)]) / 2 : null;
  return { arrived: successes.length, medianSeconds };
};
const report = {
  source: feed.source.version, noticeWindows: archive.notices.length, casesEvaluated: cases.length,
  horizonSeconds: HORIZON, pollSeconds: POLL, maxRides: MAX_RIDES, staticPlans,
  freeze: summarize('freeze'), recheck: summarize('recheck'), stationOnly: summarize('stationOnly'), oracle: summarize('oracle'),
  recheckOnlyArrivals: cases.filter(row => row.freeze.seconds == null && row.recheck.seconds != null).length,
  newArrivalsAlsoReachableWithStationOnly: cases.filter(row =>
    row.freeze.seconds == null && row.recheck.seconds != null && row.stationOnly.seconds != null).length,
  product: { cases: productMs.length, mismatches: productMismatches, invalidItineraries: productInvalid,
    medianMs: Number([...productMs].sort((a, b) => a - b)[Math.floor(productMs.length / 2)].toFixed(1)),
    maxMs: Number(Math.max(...productMs).toFixed(1)) },
  recheckFasterForSharedArrivals: cases.filter(row => row.freeze.seconds != null && row.recheck.seconds != null &&
    row.recheck.seconds < row.freeze.seconds).length,
  cases
};
const output = process.argv[2] || new URL('../docs/temporal-benchmark.json', import.meta.url);
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, cases: undefined }, null, 2));
assert.equal(productMismatches.length + productInvalid, 0, 'The shipped recovery analysis disagrees with the reference replay');
