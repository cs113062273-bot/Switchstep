// Independent verification of the Relate projection and every routing result
// the product shows. Run: npm run bench:verify
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import init, { RelateDb } from '@relate/relate-wasm';
import {
  HYBRID, archivedScenario, dependenceCypher, getStation, topologyCypher, ingestAlerts, ingestCatalog, ingestStation,
  searchWaypoints, setupGraph, stationAlerts
} from '../src/graph.js';
import { analyze, endpoints, stationImpact } from '../src/routing.js';
import { recoveryAnalysis } from '../src/recovery.js';
import { nativeGraph } from './native.mjs';
import { connectedPairs, distances, enumeratedMinimax, exhaustiveRestoration, fastestSeconds, places, rawEdges } from './oracle.mjs';

const read = name => JSON.parse(readFileSync(new URL(`../public/data/${name}`, import.meta.url), 'utf8'));
const snapshot = read('mbta.json');
const archive = read('mbta-alerts.json');
const started = Date.now();

// Two engines: the shipped single-file store through the native binding, and
// a WASM database rebuilt from JSON exactly as the browser worker does.
const native = nativeGraph(fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
const wasmDb = new RelateDb(false, HYBRID);
const timings = { native: new Map(), wasm: new Map() };
let measuring = false;
// Classify by statement so every product query issued during the run is timed.
const kind = statement => statement === topologyCypher ? 'station topology' : statement === dependenceCypher ? 'lift dependencies'
  : statement.includes('SEARCH w IN') ? 'hybrid search' : statement.includes('LiftNotice') ? 'archived notice replay' : null;
const record = (engine, statement, ms) => {
  const name = measuring && kind(statement);
  if (!name) return;
  if (!timings[engine].has(name)) timings[engine].set(name, []);
  timings[engine].get(name).push(ms);
};
const wasm = (statement, params) => {
  const result = JSON.parse(wasmDb.execute(statement, JSON.stringify(params || {})));
  if (result.error) throw new Error(JSON.stringify(result.error));
  record('wasm', statement, result.elapsed_ms);
  return result.rows;
};
const nativeQuery = (statement, params) => {
  const t = performance.now();
  const rows = native.query(statement, params);
  record('native', statement, performance.now() - t);
  return rows;
};
setupGraph(wasm);
ingestCatalog(wasm, snapshot.stations);
for (const station of snapshot.stations) ingestStation(wasm, station);
ingestAlerts(wasm, archive.notices);

const canon = rows => JSON.stringify(rows.map(row => Object.fromEntries(Object.entries(row).sort())));
measuring = true;
const report = { parity: {}, projection: {}, routing: {}, robust: {}, restoration: {}, impact: {}, latency: {} };

// 1. Projection and parity: every station read through both engines and from raw JSON.
let edgeRows = 0, projectionMismatch = 0, parityMismatch = 0, dependenceMismatch = 0;
const projected = new Map();
for (const raw of snapshot.stations) {
  const viaWasm = getStation(wasm, raw.id);
  const viaNative = getStation(nativeQuery, raw.id);
  if (canon(viaWasm.edges) !== canon(viaNative.edges) || canon(viaWasm.points) !== canon(viaNative.points)) parityMismatch++;
  const expected = new Map(rawEdges(raw).map(edge => [edge.id, edge]));
  for (const edge of viaWasm.edges) {
    edgeRows++;
    const want = expected.get(edge.id);
    if (!want || want.from !== edge.from || want.to !== edge.to || want.seconds !== edge.seconds ||
      (want.facility || null) !== (edge.facility || null)) projectionMismatch++;
    expected.delete(edge.id);
  }
  projectionMismatch += expected.size;
  if (canon(wasm(dependenceCypher, { station: raw.id })) !== canon(nativeQuery(dependenceCypher, { station: raw.id }))) dependenceMismatch++;
  projected.set(raw.id, viaWasm);
}
report.projection = { stations: snapshot.stations.length, edgeRows, mismatches: projectionMismatch };
report.parity.stations = { compared: snapshot.stations.length, topologyMismatches: parityMismatch, dependenceMismatches: dependenceMismatch };
let noticeMismatch = 0;
for (const notice of archive.notices) {
  const a = archivedScenario(wasm, notice.station, notice.entry).closed;
  const b = archivedScenario(nativeQuery, notice.station, notice.entry).closed;
  const independent = [...new Set(archive.notices.filter(n => n.station === notice.station && n.start <= notice.start && notice.start < n.end)
    .map(n => n.lift))].filter(id => snapshot.stations.find(s => s.id === notice.station).lifts.some(l => l.id === id)).sort();
  if (canon(a.map(id => ({ id }))) !== canon(b.map(id => ({ id }))) || a.join() !== independent.join()) noticeMismatch++;
}
report.parity.notices = { compared: archive.notices.length, mismatches: noticeMismatch };
const searches = ['South Station', 'Downtown Crossing', 'Revere Beach', 'Government Center', 'Copley', 'downtwn crossng',
  'govrnment cnter', 'rever beech', 'wonerland', 'copely', 'Franklin Street elevator Downtown Crossing',
  'Dewey Square elevator South Station', 'TD Garden passageway elevator', 'City Hall Plaza entrance',
  'Boston Common elevator Park Street', 'Old South Church entrance Copley'];
let searchMismatch = 0;
const key = hit => `${hit.station}/${hit.point}`;
for (const text of searches) {
  if (searchWaypoints(wasm, text).map(key).join() !== searchWaypoints(nativeQuery, text).map(key).join()) searchMismatch++;
}
report.parity.search = { queries: searches.length, rankingMismatches: searchMismatch };

// 2. Shortest routes, closures and reachability against the oracle.
const routing = { scenarios: 0, reachable: 0, unreachable: 0, timeMismatches: 0, reachabilityMismatches: 0,
  closedLiftUsed: 0, invalidPaths: 0 };
const robust = { pairs: 0, compared: 0, mismatches: 0, enumeratedPaths: 0, contingencyMismatches: 0, examples: [] };
const impact = { stations: 0, lifts: 0, mismatches: 0, matrixStates: 0, matrixMismatches: 0 };
// A returned route must start at the origin, end at the requested place, be
// connected, add up to its reported time and avoid every closed lift.
const validPath = (route, from, closed, to = route.end) => {
  let at = from, total = 0;
  for (const edge of route.edges) {
    if (edge.from !== at) return false;
    at = edge.to;
    total += edge.seconds;
  }
  return at === route.end && at === to && total === route.seconds && !route.edges.some(edge => edge.facility && closed.includes(edge.facility));
};
// Entrance/platform connectivity matrices (Impact view) recomputed from raw rows.
const matrixOf = (pairs, from, to) => from.map(a => to.map(b => Number(pairs.has(`${a}>${b}`))).join(''));
const checkConnectivity = (raw, production, closed) => {
  const choices = places(raw);
  const entrances = choices.filter(point => point.kind === 'Entrance').map(point => point.id);
  const platforms = choices.filter(point => point.kind === 'Platform').map(point => point.id);
  const c = production.connectivity;
  if (!entrances.length || !platforms.length) return c ? 1 : 0;
  if (!c || [...c.entrances].sort().join() !== [...entrances].sort().join() || [...c.platforms].sort().join() !== [...platforms].sort().join()) return 1;
  let bad = 0;
  const same = (matrices, shut) => {
    const pairs = connectedPairs(rawEdges(raw, shut), choices);
    return matrices.toPlatform.join() === matrixOf(pairs, c.entrances, c.platforms).join() &&
      matrices.toExit.join() === matrixOf(pairs, c.platforms, c.entrances).join();
  };
  if (!same(c.current, closed)) bad++;
  for (const lift of production.lifts) {
    const shut = closed.includes(lift.id) ? closed.filter(id => id !== lift.id) : [...closed, lift.id];
    if (!same(lift.connectivity, shut)) bad++;
  }
  return bad;
};
for (const raw of snapshot.stations) {
  const choices = places(raw);
  if (choices.length < 2) continue;
  const lifts = raw.lifts.map(lift => lift.id);
  for (const closure of [[], ...lifts.map(id => [id])]) {
    const station = closure.length ? getStation(wasm, raw.id, closure) : projected.get(raw.id);
    const edges = rawEdges(raw, closure);
    for (const origin of choices) {
      const tree = distances(edges, origin.id);
      for (const target of choices) {
        if (origin.id === target.id) continue;
        routing.scenarios++;
        const expected = tree.get(target.id) ?? null;
        const result = analyze(station, origin.id, target.id, 60);
        const route = result.fastest;
        if (!!route !== (expected !== null)) routing.reachabilityMismatches++;
        if (expected === null) { routing.unreachable++; continue; }
        routing.reachable++;
        if (!route) continue;
        if (route.seconds !== expected) routing.timeMismatches++;
        if (route.edges.some(edge => edge.facility && closure.includes(edge.facility))) routing.closedLiftUsed++;
        if (!validPath(route, origin.id, closure, target.id)) routing.invalidPaths++;
        if (closure.length || !lifts.length) continue;
        // 3. Minimax against exhaustive enumeration of simple paths within the 60 s budget.
        robust.pairs++;
        const oracle = enumeratedMinimax(edges, origin.id, target.id, 60);
        robust.enumeratedPaths += oracle.paths;
        robust.compared++;
        const produced = result.minimumRobust ?? null;
        if (produced !== oracle.best) {
          robust.mismatches++;
          if (robust.examples.length < 5) robust.examples.push({ station: raw.id, from: origin.id, to: target.id, produced, oracle: oracle.best });
        }
        for (const attempt of route.attempts || []) {
          const rest = distances(edges, target.id, { reverse: true, skip: e => e.facility === attempt.facility }).get(attempt.before);
          if ((rest === undefined ? null : attempt.prefix + rest) !== attempt.seconds) robust.contingencyMismatches++;
        }
      }
    }
  }
  // 4. Station impact counts against independent pair counting.
  if (lifts.length) {
    impact.stations++;
    const production = stationImpact(projected.get(raw.id), { includeConnectivity: true });
    impact.matrixStates += 1 + production.lifts.length;
    impact.matrixMismatches += checkConnectivity(raw, production, []);
    const open = rawEdges(raw);
    const base = connectedPairs(open, choices);
    if (production.baseline !== base.size) impact.mismatches++;
    for (const lift of production.lifts) {
      impact.lifts++;
      const after = connectedPairs(open.filter(edge => edge.facility !== lift.id), choices);
      if (lift.impact.count !== base.size - after.size) impact.mismatches++;
    }
  }
}
report.routing = routing;
report.robust = robust;
report.impact = impact;

// 5. Minimum restoration sets for multi-lift closures against exhaustive subsets.
let seed = 20261206;
const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 1442695041 >>> 0) / 2 ** 32);
const closureSets = [];
for (const notice of archive.notices) {
  const closed = archivedScenario(wasm, notice.station, notice.entry).closed;
  if (closed.length) closureSets.push({ station: notice.station, closed, source: 'archived' });
}
const candidates = snapshot.stations.filter(station => station.lifts.length >= 3);
for (let i = 0; i < 120; i++) {
  const station = candidates[Math.floor(random() * candidates.length)];
  const pool = station.lifts.map(lift => lift.id);
  const size = 2 + Math.floor(random() * Math.min(3, pool.length - 1));
  const closed = [];
  while (closed.length < size) {
    const id = pool[Math.floor(random() * pool.length)];
    if (!closed.includes(id)) closed.push(id);
  }
  closureSets.push({ station: station.id, closed: closed.sort(), source: 'random' });
}
const restoration = { closureSets: closureSets.length, archivedSets: closureSets.filter(s => s.source === 'archived').length,
  blockedPairs: 0, sizeMismatches: 0, timeMismatches: 0, certificateFailures: 0, sizes: {} };
// Pairs that stay connected under several closed lifts, and the doorways that
// still serve a blocked pair, against the same raw rows.
const multi = { reachablePairs: 0, timeMismatches: 0, invalidPaths: 0, alternatePairs: 0, alternateMismatches: 0 };
for (const { station: id, closed } of closureSets) {
  const raw = snapshot.stations.find(station => station.id === id);
  const station = getStation(wasm, id, closed);
  const open = rawEdges(raw);
  const shut = rawEdges(raw, closed);
  const production = stationImpact(station, { includeConnectivity: true });
  impact.matrixStates += 1 + production.lifts.length;
  impact.matrixMismatches += checkConnectivity(raw, production, closed);
  for (const origin of places(raw)) {
    const before = distances(open, origin.id);
    const after = distances(shut, origin.id);
    for (const target of places(raw)) {
      if (origin.id === target.id || !before.has(target.id)) continue;
      const result = analyze(station, origin.id, target.id, 60);
      if (after.has(target.id)) {
        multi.reachablePairs++;
        if (result.fastest?.seconds !== after.get(target.id)) multi.timeMismatches++;
        else if (!validPath(result.fastest, origin.id, closed, target.id)) multi.invalidPaths++;
        continue;
      }
      restoration.blockedPairs++;
      const oracle = exhaustiveRestoration(raw, closed, origin.id, target.id);
      const produced = result.restoration;
      restoration.sizes[oracle.size] = (restoration.sizes[oracle.size] || 0) + 1;
      if (produced?.facilities.length !== oracle.size) restoration.sizeMismatches++;
      else if (produced.seconds !== oracle.seconds) restoration.timeMismatches++;
      // Certificate: every returned lift was closed, the returned route is
      // valid with only those lifts reopened, and reopening exactly that set
      // gives the reported time.
      if (produced) {
        const keep = closed.filter(lift => !produced.facilities.includes(lift));
        const used = new Set(produced.edges.map(edge => edge.facility).filter(Boolean));
        if (!produced.facilities.every(lift => closed.includes(lift) && used.has(lift)) ||
          new Set(produced.facilities).size !== produced.facilities.length ||
          !validPath(produced, origin.id, keep, target.id) ||
          fastestSeconds(rawEdges(raw, keep), origin.id, target.id) !== produced.seconds) restoration.certificateFailures++;
      }
      // Alternate doorways for entrance/platform pairs.
      if (origin.kind !== target.kind) {
        multi.alternatePairs++;
        const forwards = origin.kind !== 'Entrance';
        const reach = forwards ? after : distances(shut, target.id, { reverse: true });
        const expected = places(raw).filter(point => point.kind === 'Entrance' && point.id !== (forwards ? target.id : origin.id) && reach.has(point.id))
          .map(point => `${point.id}:${reach.get(point.id)}`).sort().join();
        const got = (result.alternateEntrances || []).filter(item => validPath(item.route, forwards ? origin.id : item.point, closed, forwards ? item.point : target.id))
          .map(item => `${item.point}:${item.route.seconds}`).sort().join();
        if (got !== expected) multi.alternateMismatches++;
      }
    }
  }
}
report.restoration = restoration;
report.multiClosure = multi;

// 6. Latency of the queries the product issues, per engine.
const e2e = [];
for (const [station, from, to, closed, failure] of [['place-sstat', 'door-sstat-bus', 'NEC-2287-04', [], 'sstat-1850'],
  ['place-dwnxg', '70078', '70021', ['999']], ['place-gover', 'door-gover-main', '70040', ['720', '721']]]) {
  for (let i = 0; i < 20; i++) {
    const t = performance.now();
    recoveryAnalysis(wasm, { id: station, from, to, closed, failure, includeConnectivity: true });
    e2e.push(performance.now() - t);
  }
}
const pct = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(2));
};
const summary = values => values.length ? { samples: values.length, p50: pct(values, .5), p95: pct(values, .95), p99: pct(values, .99) } : null;
for (const engine of ['native', 'wasm']) {
  report.latency[engine] = Object.fromEntries(['station topology', 'lift dependencies', 'archived notice replay', 'hybrid search']
    .map(name => [name, summary(timings[engine].get(name) || [])]));
}
report.latency.endToEnd = summary(e2e);
report.latency.note = 'Milliseconds per query over every product query issued during verification. WASM times are Relate elapsed_ms; native times include the Node binding call. End-to-end is one full recoveryAnalysis call through WASM.';
report.environment = { node: process.version, platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0]?.model,
  relate: '1.5.0', data: snapshot.source.version, seconds: Math.round((Date.now() - started) / 1000) };

writeFileSync(new URL('../docs/verification.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
assert.equal(projectionMismatch + parityMismatch + dependenceMismatch + noticeMismatch + searchMismatch, 0, 'Projection or parity mismatch');
assert.equal(routing.timeMismatches + routing.reachabilityMismatches + routing.closedLiftUsed + routing.invalidPaths, 0, 'Routing mismatch');
assert.equal(robust.mismatches + robust.contingencyMismatches, 0, 'Minimax mismatch');
assert.equal(impact.mismatches + impact.matrixMismatches, 0, 'Impact mismatch');
assert.equal(restoration.sizeMismatches + restoration.timeMismatches + restoration.certificateFailures, 0, 'Restoration mismatch');
assert.equal(multi.timeMismatches + multi.invalidPaths + multi.alternateMismatches, 0, 'Multi-closure mismatch');
