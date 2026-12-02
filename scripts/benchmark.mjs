import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { archivedScenario, getStation } from '../src/graph.js';
import { analyze, endpoints, stationImpact } from '../src/routing.js';
import { nativeGraph } from './native.mjs';

// Independent Bellman-Ford oracle, run against the input fixture instead of the Relate projection.
function distances(raw, target, closed = new Set()) {
  const distance = new Map([[target, 0]]);
  for (let iteration = 0; iteration < raw.points.length; iteration++) {
    let changed = false;
    for (const edge of raw.edges) {
      if (closed.has(edge.facility)) continue;
      const candidate = edge.seconds + (distance.get(edge.to) ?? Infinity);
      if (candidate >= (distance.get(edge.from) ?? Infinity)) continue;
      distance.set(edge.from, candidate);
      changed = true;
    }
    if (!changed) break;
  }
  return distance;
}

function checkRoute(path, from, to, rawById, oracle) {
  let cursor = from, elapsed = 0;
  const tests = new Map();
  for (const step of path.edges) {
    const raw = rawById.get(step.id);
    assert.equal(raw.from, cursor);
    assert.equal(raw.to, step.to);
    if (raw.facility && oracle) {
      const distance = oracle.get(raw.facility).get(cursor);
      const attempt = path.attempts.find(item => item.edge === step.id);
      assert.equal(attempt?.seconds, distance === undefined ? null : elapsed + distance);
      if (attempt.recovery) {
        checkRoute({ ...attempt.recovery, attempts: [] }, cursor, to, rawById, null);
        assert.ok(attempt.recovery.edges.every(edge => edge.facility !== raw.facility));
      }
      tests.set(raw.facility, Math.max(tests.get(raw.facility) ?? 0, elapsed + (distance ?? Infinity)));
    }
    elapsed += raw.seconds;
    cursor = raw.to;
  }
  assert.equal(cursor, to);
  assert.equal(elapsed, path.seconds);
  return tests;
}

const fixture = JSON.parse(await readFile(new URL('../public/data/mbta.json', import.meta.url), 'utf8'));
const archive = JSON.parse(await readFile(new URL('../public/data/mbta-alerts.json', import.meta.url), 'utf8'));
const graph = nativeGraph(process.argv[2] || fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
const started = performance.now();
const totals = {
  stations: fixture.stations.length, stationPairs: 0, reachablePairs: 0, reachablePairsAtLiftStations: 0, singleKnownScenarios: 0,
  knownStationWideOverblocks: 0, knownNewlyUnreachable: 0,
  facilityScenarios: 0, fastestStuck: 0, plannedStuck: 0, fastestProtectedPairs: 0, plannedProtectedPairs: 0,
  improvedPairs: 0, changedPrimary: 0, nominalAddedSeconds: [], worstSavedSeconds: []
};
const featured = [];
const budgets = [0, 30, 60, 120];
const frontier = Object.fromEntries(budgets.map(budget => [budget, { protectedPairs: 0, changedPrimary: 0, scenariosStuck: 0 }]));
for (const raw of fixture.stations) {
  const station = getStation(graph.query, raw.id);
  assert.equal(station.edges.length, raw.edges.length);
  const rawById = new Map(raw.edges.map(edge => [edge.id, edge]));
  const choices = endpoints(station);
  for (const to of choices) {
    const nominal = distances(raw, to.id);
    const oracle = new Map(raw.lifts.map(lift => [lift.id, distances(raw, to.id, new Set([lift.id]))]));
    for (const from of choices) {
      if (from.id === to.id) continue;
      totals.stationPairs++;
      const result = analyze(station, from.id, to.id, 60);
      assert.equal(result.fastest?.seconds, nominal.get(from.id));
      if (!result.fastest) continue;
      totals.reachablePairs++;
      if (!raw.lifts.length) continue;
      totals.reachablePairsAtLiftStations++;
      const chosen = result.recommended || result.fastest;
      const before = checkRoute(result.fastest, from.id, to.id, rawById, oracle);
      const after = checkRoute(chosen, from.id, to.id, rawById, oracle);
      totals.fastestProtectedPairs += Number(result.fastest.worst !== null);
      totals.plannedProtectedPairs += Number(chosen.worst !== null);
      const different = chosen.edges.map(edge => edge.id).join() !== result.fastest.edges.map(edge => edge.id).join();
      totals.changedPrimary += Number(different);
      if ((chosen.worst ?? Infinity) < (result.fastest.worst ?? Infinity)) {
        totals.improvedPairs++;
        totals.nominalAddedSeconds.push(chosen.seconds - result.fastest.seconds);
        if (result.fastest.worst !== null) totals.worstSavedSeconds.push(result.fastest.worst - chosen.worst);
        featured.push({ station: raw.name, id: raw.id, from: from.name, fromId: from.id,
          to: to.name, toId: to.id, fastest: result.fastest.seconds, planned: chosen.seconds, fastestWorst: result.fastest.worst,
          plannedWorst: chosen.worst, stuckLifts: [...before].filter(([, time]) => time === Infinity).map(([id]) => id) });
      }
      for (const [facility, distance] of oracle) {
        const impact = result.impacts.find(item => item.id === facility);
        assert.equal(impact.afterSeconds, distance.get(from.id) ?? null);
        totals.singleKnownScenarios++;
        totals.knownStationWideOverblocks += Number(distance.has(from.id));
        totals.knownNewlyUnreachable += Number(!distance.has(from.id));
        totals.facilityScenarios++;
        totals.fastestStuck += Number(before.get(facility) === Infinity);
        totals.plannedStuck += Number(after.get(facility) === Infinity);
      }
      for (const budget of budgets) {
        const arm = budget === 60 ? result : analyze(station, from.id, to.id, budget);
        const route = arm.recommended || arm.fastest;
        const seen = frontier[budget];
        seen.protectedPairs += Number(route.worst !== null);
        seen.changedPrimary += Number(route.edges.map(edge => edge.id).join() !== arm.fastest.edges.map(edge => edge.id).join());
        seen.scenariosStuck += new Set(route.attempts.filter(item => item.seconds === null).map(item => item.facility)).size;
      }
    }
  }
}

const recordedWindows = [];
for (const notice of archive.notices) {
  const raw = fixture.stations.find(item => item.id === notice.station);
  const replay = archivedScenario(graph.query, notice.station, notice.entry);
  const oracleClosures = new Set(archive.notices.filter(item =>
    item.station === notice.station && item.start <= notice.start && notice.start < item.end).map(item => item.lift));
  assert.deepEqual(new Set(replay.closed), oracleClosures);
  const station = getStation(graph.query, notice.station, replay.closed);
  const status = stationImpact(station);
  let baseline = 0, available = 0;
  for (const target of endpoints(raw)) {
    const before = distances(raw, target.id);
    const after = distances(raw, target.id, oracleClosures);
    for (const origin of endpoints(raw)) {
      if (origin.id === target.id) continue;
      baseline += Number(before.has(origin.id));
      available += Number(after.has(origin.id));
    }
  }
  assert.equal(status.baseline, baseline);
  assert.equal(status.available, available);
  recordedWindows.push({ id: notice.id, station: raw.name, closed: replay.closed, baseline, available, lost: status.loss.count, examples: status.loss.examples });
}

const showcase = [0.6, 0.9, 1.2].map(pace => {
  const station = getStation(graph.query, 'place-sstat', [], pace);
  const result = analyze(station, 'door-sstat-bus', 'NEC-2287-04');
  return { pace, fastest: result.fastest.seconds, fastestWorst: result.fastest.worst,
    planned: result.recommended?.seconds ?? null, plannedWorst: result.recommended?.worst ?? null };
});

function median(numbers) {
  if (!numbers.length) return null;
  const values = [...numbers].sort((a, b) => a - b);
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.ceil((values.length - 1) / 2)]) / 2;
}

const report = {
  feed: fixture.source.version, model: 'Station entrances/platforms, directed paths and physical lift closures. Injected outages.',
  totals: { ...totals, nominalAddedSeconds: median(totals.nominalAddedSeconds), finiteWorstSavedSeconds: median(totals.worstSavedSeconds) },
  frontier, showcasePaceSensitivity: showcase,
  archivedNotices: {
    windows: recordedWindows.length, stations: new Set(archive.notices.map(item => item.station)).size,
    windowsWithLostConnections: recordedWindows.filter(row => row.lost > 0).length,
    windowsWithSomeConnectionsRemaining: recordedWindows.filter(row => row.available > 0).length,
    windowsWithNoLostConnections: recordedWindows.filter(row => !row.lost).length,
    records: recordedWindows
  },
  featured: featured.sort((a, b) => Number(a.fastestWorst !== null) - Number(b.fastestWorst !== null) ||
    (b.fastestWorst ?? 0) - (a.fastestWorst ?? 0) || a.planned - b.planned).slice(0, 60),
  elapsedMs: Math.round(performance.now() - started)
};
delete report.totals.worstSavedSeconds;
await writeFile(new URL('../docs/benchmark.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report,
  archivedNotices: { ...report.archivedNotices, records: report.archivedNotices.records.slice(-4) },
  featured: report.featured.slice(0, 3) }, null, 2));
