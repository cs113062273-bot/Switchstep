import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { archivedScenario, getStation, networkData } from '../src/graph.js';
import { alternateEntrances, endpoints } from '../src/routing.js';
import { bostonTime, buildNetwork, CHANGE_MARGIN, explainTimetable, planTimetable } from '../src/timetable.js';
import { followsAdvisory, reviewedExitDirections } from '../src/advisory-review.js';
import { nativeGraph } from './native.mjs';

const dataDir = process.argv[3] || fileURLToPath(new URL('../public/data/', import.meta.url));
const output = process.argv[4] || new URL('../docs/recovery-benchmark.json', import.meta.url);
const read = async name => JSON.parse(await readFile(resolve(dataDir, name), 'utf8'));
const [fixture, archive, timetable] = await Promise.all([read('mbta.json'), read('mbta-alerts.json'), read('mbta-timetable.json')]);
const database = nativeGraph(process.argv[2] || fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
const { query } = database;
const service = new Map(timetable.services.map(row => [row.id, new Set(row.dates)]));

function walkingClosure(edges, seeds, until = Infinity) {
  const best = new Map(seeds);
  let changes = true;
  while (changes) {
    changes = false;
    for (const edge of edges) {
      const time = (best.get(edge.from) ?? Infinity) + edge.seconds;
      if (time <= until && time < (best.get(edge.to) ?? Infinity)) {
        best.set(edge.to, time);
        changes = true;
      }
    }
  }
  return best;
}

function rawRailOracle(edges, from, goals, date, previous, start) {
  const until = start + 5400;
  const next = new Date(Date.parse(date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  let layer = walkingClosure(edges, [[from, start]], until);
  let best = Math.min(...[...goals].map(id => layer.get(id) ?? Infinity));
  for (let rides = 0; rides < 2; rides++) {
    const arrivals = new Map();
    for (const pattern of timetable.patterns) {
      const accesses = pattern.calls.filter(call => (call.flags & 1) && layer.has(call.point));
      if (!accesses.length) continue;
      for (const run of pattern.runs) {
        const dates = service.get(run.service);
        const offsets = dates.has(previous) ? [-86400] : [];
        if (dates.has(date)) offsets.push(0);
        if (dates.has(next)) offsets.push(86400);
        for (const offset of offsets) {
          for (const call of accesses) {
            const dep = run.dep[call.position] + offset;
            if (dep > until || dep < layer.get(call.point) + (rides ? CHANGE_MARGIN : 0)) continue;
            for (const stop of pattern.calls.slice(call.position + 1)) {
              const at = run.arr[stop.position] + offset;
              if ((stop.flags & 2) && stop.point !== call.point && at >= dep && at <= until && at < (arrivals.get(stop.point) ?? Infinity)) {
                arrivals.set(stop.point, at);
              }
            }
          }
        }
      }
    }
    if (!arrivals.size) break;
    layer = walkingClosure(edges, arrivals, until);
    best = Math.min(best, ...[...goals].map(id => layer.get(id) ?? Infinity));
  }
  return Number.isFinite(best) ? best : null;
}

const totals = { windows: archive.notices.length, disconnectedDoorPlatformPairs: 0, doorwayAlternatives: 0,
  platformWindowsWithoutExit: 0, restoredByRail: 0, windowsWithRail: 0 };
const recorded = [];
const agencyChecks = [];
for (const item of archive.notices) {
  const raw = fixture.stations.find(row => row.id === item.station);
  const scenario = archivedScenario(query, item.station, item.entry);
  const station = getStation(query, item.station, scenario.closed);
  const entrances = endpoints(station).filter(point => point.kind === 'Entrance');
  const platforms = endpoints(station).filter(point => point.kind === 'Platform');
  const activeEdges = raw.edges.filter(edge => !scenario.closed.includes(edge.facility));
  const checked = reviewedExitDirections.get(item.id);
  let recovered = false;
  let network, networkEdges, time;
  const allEntrances = new Set(entrances.map(point => point.id));
  const accessFrom = new Map(entrances.map(entrance => [entrance.id, walkingClosure(activeEdges, [[entrance.id, 0]])]));
  const originalAccessFrom = new Map(entrances.map(entrance => [entrance.id, walkingClosure(raw.edges, [[entrance.id, 0]])]));
  const cases = [];
  for (const platform of platforms) {
    const nominal = walkingClosure(raw.edges, [[platform.id, 0]]);
    const active = walkingClosure(activeEdges, [[platform.id, 0]]);
    for (const entrance of entrances) {
      const fromDoorNominal = originalAccessFrom.get(entrance.id);
      const fromDoorActive = accessFrom.get(entrance.id);
      for (const [from, to, blocked, oracle] of [
        [platform.id, entrance.id, nominal.has(entrance.id) && !active.has(entrance.id), point => active.get(point)],
        [entrance.id, platform.id, fromDoorNominal.has(platform.id) && !fromDoorActive.has(platform.id),
          point => accessFrom.get(point).get(platform.id)]
      ]) {
        if (!blocked) continue;
        totals.disconnectedDoorPlatformPairs++;
        const options = alternateEntrances(station, from, to);
        const expected = entrances.map(point => ({ point: point.id, seconds: oracle(point.id) })).filter(row => row.seconds !== undefined);
        assert.deepEqual(new Map(options.map(option => [option.point, option.route.seconds])), new Map(expected.map(row => [row.point, row.seconds])));
        if (options.length) totals.doorwayAlternatives++;
      }
    }
    const hadExit = entrances.some(entrance => nominal.has(entrance.id));
    const lostExit = hadExit && !entrances.some(entrance => active.has(entrance.id));
    const checkAgency = checked?.platform === platform.id;
    if (!lostExit && !checkAgency) continue;
    if (!network) {
      time = bostonTime(item.start);
      network = buildNetwork(networkData(query, time.date, time.previous, item.start, item.station, scenario.closed, .9));
      const closures = new Map();
      for (const notice of archive.notices) {
        if (notice.start <= item.start && item.start < notice.end) {
          if (!closures.has(notice.station)) closures.set(notice.station, new Set());
          closures.get(notice.station).add(notice.lift);
        }
      }
      networkEdges = fixture.stations.flatMap(row => row.edges.filter(edge => !closures.get(row.id)?.has(edge.facility)));
    }
    const plan = explainTimetable(planTimetable(network, platform.id, allEntrances, time.seconds), network.points);
    assert.equal(plan?.arrival ?? null, rawRailOracle(networkEdges, platform.id, allEntrances, time.date, time.previous, time.seconds));
    const rides = plan?.edges.filter(edge => edge.type === 'ride') || [];
    const via = rides.slice(0, -1).map(edge => edge.toPoint.stationName);
    if (lostExit) {
      totals.platformWindowsWithoutExit++;
      if (rides.length) {
        recovered = true;
        totals.restoredByRail++;
      }
      cases.push({ origin: platform.id, name: platform.name, via, exit: plan?.end || null, duration: plan?.seconds ?? null, rides: rides.length });
    }
    if (checkAgency) {
      const matched = followsAdvisory(plan, checked);
      const witness = matched ? plan : explainTimetable(planTimetable(network, platform.id, allEntrances, time.seconds, {
        turnAt: checked.turnAt, exitLift: checked.elevator
      }), network.points);
      if (witness) assert.ok(followsAdvisory(witness, checked));
      agencyChecks.push({ id: item.id, window: item.entry, station: raw.name, turnAt: checked.turnAt, expectedElevator: checked.elevator || null,
        via, matched, noStationExit: lostExit, recovered: !!rides.length, duration: plan?.seconds ?? null, exit: plan?.end || null,
        advisoryDuration: witness?.seconds ?? null, conflictingPathwayIds: scenario.selected.conflicts.map(finding => finding.pathway),
        legs: rides.map(({ fromPoint, toPoint, route, headsign, start, end }) => ({ from: fromPoint.stationName, to: toPoint.stationName, route, headsign, start, end })) });
    }
  }
  if (recovered) totals.windowsWithRail++;
  if (cases.length) recorded.push({ id: item.id, station: raw.name, cases });
}
assert.deepEqual(new Set(agencyChecks.map(row => row.id)), new Set(archive.notices.filter(row => reviewedExitDirections.has(row.id)).map(row => row.id)));
const result = { source: fixture.source, totals, agencyChecks, recorded };
await writeFile(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ feed: result.source.version, totals, agencyChecks: agencyChecks.map(({ legs, ...row }) => row) }, null, 2));
