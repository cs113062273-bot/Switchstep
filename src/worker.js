import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import { parseFeed } from './feed.js';
import { HYBRID, archivedScenario, getStation, ingestAlerts, ingestCatalog, ingestStation, timetableBatches, resolveAlertSnapshot, searchWaypoints, setupGraph, stationAlerts, stationList } from './graph.js';
import { endpoints } from './routing.js';
import { checkTrips, liveImpact, networkImpact, recoveryAnalysis } from './recovery.js';
import { bostonTime } from './timetable.js';
import { journeyPlan, networkAt, networkReach } from './network-journey.js';
import { repairPlan } from './network-repair.js';
import { decide } from './agent-decisions.js';
import { annotateJourneyEvents, applyAction, finishState, planFrom, startJourney } from './live-journey.js';
import { contextGraph, writeJourney } from './journey-context.js';
import { resilientJourney } from './network-resilience.js';
import { planTimetable } from './timetable.js';
import { parseMbtaAlertSnapshot } from './alert-snapshot.js';

const ready = init({ module_or_path: wasmUrl });
let db;
let snapshot;
let archive;
let seeded;
let networkSource;
let networkReady;
let networkLoaded = false;
let loadedStatus;
let liveStatus;
const execute = (engine, statement, params) => {
  const result = JSON.parse(engine.execute(statement, JSON.stringify(params || {})));
  if (result.error) throw new Error(typeof result.error === 'string' ? result.error : JSON.stringify(result.error));
  return result;
};
const dbQuery = (engine, statement, params) => execute(engine, statement, params).rows;

// Records every Cypher statement Relate executes for one analysis. Calls are
// grouped by statement for the summary, and each call keeps its own complete
// parameters, row count, time and the analysis step that issued it.
function traced() {
  const groups = new Map();
  let step = 'Analysis';
  const run = (statement, params) => {
    const result = execute(db, statement, params);
    const cypher = statement.trim().replace(/\n\s+/g, '\n  ');
    if (!groups.has(cypher)) groups.set(cypher, { cypher, calls: 0, rows: 0, ms: 0, cached: 0, runs: [] });
    const group = groups.get(cypher);
    const ms = result.elapsed_ms || 0;
    group.calls++;
    group.rows += result.rows.length;
    group.ms += ms;
    if (result.plan_cache === 'hit') group.cached++;
    group.runs.push({ step, params: params || {}, rows: result.rows.length, ms: Math.round(ms * 1000) / 1000,
      cached: result.plan_cache === 'hit' });
    return result.rows;
  };
  run.step = label => { step = label; };
  return { run, log: () => [...groups.values()].map(group => ({ ...group, ms: Math.round(group.ms * 100) / 100 })) };
}
const query = (statement, params) => dbQuery(db, statement, params);

async function open(data, alerts = null, timetableUrl = '') {
  await ready;
  const next = new RelateDb(false, HYBRID);
  const run = (statement, params) => dbQuery(next, statement, params);
  try {
    setupGraph(run);
    ingestCatalog(run, data.stations);
  } catch (error) {
    next.free();
    throw error;
  }
  db?.free();
  db = next;
  snapshot = data;
  archive = alerts;
  networkSource = timetableUrl;
  networkReady = null;
  networkLoaded = false;
  networkCache = null;
  openNetwork = null;
  loadedStatus = null;
  seeded = new Set();
  return { source: data.source, archive: alerts?.source, stations: stationList(query) };
}

function seedStation(id) {
  if (seeded.has(id)) return;
  const station = snapshot.stations.find(station => station.id === id);
  if (!station) throw new Error('This station is absent from the loaded feed.');
  ingestStation(query, station);
  if (archive) ingestAlerts(query, archive.notices.filter(item => item.station === id));
  seeded.add(id);
}

function stationData(id, closed = [], pace = 0.9) {
  seedStation(id);
  return getStation(query, id, closed, pace);
}

async function prepareNetwork() {
  if (!networkSource) throw new Error('A published timetable is available for the supplied Boston snapshot.');
  if (!networkReady) {
    const owner = db;
    networkReady = (async () => {
      const response = await fetch(networkSource);
      if (!response.ok) throw new Error('The bundled MBTA timetable could not be loaded.');
      const data = await response.json();
      if (owner !== db) throw new Error('The loaded station feed changed.');
      const ids = new Set(data.patterns.flatMap(pattern => pattern.calls.map(call => call.station)));
      // Station operations can run between complete graph writes. Timetable
      // queries still await the shared network promise.
      const yieldNetwork = async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (owner !== db) throw new Error('The loaded station feed changed.');
      };
      for (const id of ids) {
        if (seeded.has(id)) continue;
        seedStation(id);
        await yieldNetwork();
      }
      try {
        for (const [statement, params] of timetableBatches(data)) {
          query(statement, params);
          await yieldNetwork();
        }
      } catch (error) {
        if (owner === db) {
          try {
            for (const label of ['DepartureTable', 'ServicePattern', 'ServiceCalendar', 'TimetableSource']) query(`MATCH (n:${label}) DETACH DELETE n`);
          } catch (cleanup) {
            // Do not retry a partial import when cleanup cannot be guaranteed.
            error.importCleanupFailed = true;
            throw new Error(`Timetable import failed and could not be reset; reload the app: ${cleanup.message}`, { cause: error });
          }
        }
        throw error;
      }
      networkLoaded = true;
    })().catch(error => {
      if (owner === db && !error.cause?.importCleanupFailed) networkReady = null;
      throw error;
    });
  }
  return networkReady;
}

// Lift keys ("station/lift") of the closures in effect now, for the whole network.
function closedLifts(notices) {
  const owner = new Map(snapshot.stations.flatMap(station => station.lifts.map(lift => [lift.id, station.id])));
  return [...new Set(notices.filter(notice => owner.has(notice.lift)).map(notice => `${owner.get(notice.lift)}/${notice.lift}`))].sort();
}

// The timetable network changes with the service day and the closures in effect,
// not with the clock, so consecutive journey and reach requests share one build.
let networkCache = null;
function networkNow(run, at, notices) {
  const closed = closedLifts(notices);
  const { date, seconds } = bostonTime(at);
  const key = `${date}|${closed.join(',')}`;
  if (networkCache?.key !== key) { const projected = networkAt(run, at, closed); networkCache = { key, network: projected.network, coverage: projected.coverage, closed, date }; }
  const mapped = new Set(snapshot.stations.flatMap(station => station.lifts.map(lift => lift.id)));
  const unmapped = [...new Set(notices.filter(notice => !mapped.has(notice.lift)).map(notice => notice.lift))];
  return { ...networkCache, seconds, unmapped };
}

// Every lift open, for the service day: the repair order filters the closures on it.
let openNetwork = null;
function openNow(run, at) {
  const { date } = bostonTime(at);
  if (openNetwork?.date !== date) openNetwork = { date, network: networkAt(run, at, [], .9, false).network };
  return openNetwork.network;
}

const tasks = {
  async sample({ url, archiveUrl, timetableUrl }) {
    const read = async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error('The bundled MBTA snapshot could not be loaded.');
      return response.json();
    };
    const [data, alerts] = await Promise.all([read(url), read(archiveUrl)]);
    return open(data, alerts, timetableUrl);
  },
  import: ({ bytes }) => open(parseFeed(new Uint8Array(bytes))),
  // A prebuilt region snapshot (scripts/build-region.mjs), loaded like an imported feed.
  async region({ url }) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('The region snapshot could not be loaded.');
    return open(await response.json());
  },
  station({ id }) {
    const station = stationData(id);
    return { ...station, choices: endpoints(station), alerts: stationAlerts(query, id) };
  },
  archive({ id, entry }) {
    stationData(id);
    return archivedScenario(query, id, entry);
  },
  alertSnapshot({ id, json }) {
    if (snapshot.source.name !== 'MassDOT / MBTA') throw new Error('The loaded station layout must be from MBTA.');
    const next = parseMbtaAlertSnapshot(JSON.parse(json));
    const day = bostonTime(next.at).date.replaceAll('-', '');
    if ((next.version && next.version !== snapshot.source.version) ||
      (snapshot.source.from && day < snapshot.source.from) || (snapshot.source.through && day > snapshot.source.through)) {
      throw new Error('This alert timestamp or feed version falls outside the loaded MBTA layout. Load the matching GTFS ZIP first.');
    }
    seedStation(id);
    const notices = resolveAlertSnapshot(query, id, next.notices);
    loadedStatus = next;
    return { at: next.at, notices };
  },
  statusStation({ id, live = false }) {
    seedStation(id);
    const status = live ? liveStatus : loadedStatus;
    return { at: status.at, notices: resolveAlertSnapshot(query, id, status.notices) };
  },
  async plan(payload, signal) {
    seedStation(payload.id);
    if (payload.rail) await prepareNetwork();
    signal.throwIfAborted();
    const trace = traced();
    const result = recoveryAnalysis(trace.run, { ...payload, mbta: snapshot.source.name === 'MassDOT / MBTA' });
    return { ...result, queries: trace.log() };
  },
  search: ({ text }) => searchWaypoints(query, text),
  // Closures in effect now, from the MBTA API or the snapshot captured at build.
  // A station opened from the Today view applies them like an imported alert
  // file (statusStation with live).
  live({ at, notices, trips = [] }) {
    const ids = snapshot.stations.map(station => station.id);
    for (const id of new Set([...notices.map(notice => notice.station), ...trips.map(trip => trip.station)])) {
      if (ids.includes(id)) seedStation(id);
    }
    liveStatus = { at, notices };
    const trace = traced();
    trace.run.step('Elevator closures in effect now');
    const impact = liveImpact(trace.run, ids, notices);
    trace.run.step('Saved trips under the closures in effect now');
    return { ...impact, trips: checkTrips(trace.run, trips, notices), queries: trace.log() };
  },
  // Re-runs the graph decisions of a recorded agent run with Relate WASM.
  agentRun({ calls }) {
    const trace = traced();
    const results = calls.map(call => {
      if (!call.decision || !call.resolved) return null;
      seedStation(call.resolved.station);
      trace.run.step(`Agent call ${call.tool}`);
      const started = performance.now();
      const decision = decide(trace.run, call.tool, { ...call.resolved, pace: call.pace });
      return { decision, ms: Math.round((performance.now() - started) * 10) / 10 };
    });
    return { results, queries: trace.log() };
  },
  // Step-free journeys across the network (rapid transit, light rail, Silver Line).
  async networkEntrances({ station }) {
    await prepareNetwork();
    seedStation(station);
    return getStation(query, station).points.filter(point => point.accessible && point.kind === 'Entrance');
  },
  async networkJourney({ from, station, at, notices = [] }, signal) {
    await prepareNetwork();
    signal.throwIfAborted();
    seedStation(station);
    const trace = traced();
    const { network, seconds, closed, date, coverage, unmapped } = networkNow(trace.run, at, notices);
    const exits = new Set(getStation(trace.run, station).points.filter(point => point.accessible && point.kind === 'Entrance').map(point => point.id));
    if (!exits.size) return { status: 'DATA_INCOMPLETE', journey: null, closed, unmapped, date, coverage, queries: trace.log() };
    const journey = journeyPlan(network, from, exits, seconds);
    return { status: journey ? 'REACHABLE' : 'UNREACHABLE', journey, closed, unmapped, date, coverage, queries: trace.log() };
  },
  async networkReach({ from, at, notices = [] }, signal) {
    await prepareNetwork();
    signal.throwIfAborted();
    const trace = traced();
    const { network, seconds, closed, date } = networkNow(trace.run, at, notices);
    return { rows: networkReach(network, from, seconds), closed, date, queries: trace.log() };
  },
  // One action of a live journey: apply it, replan from where the rider now
  // stands, write the journey into the graph and read its context back.
  async journey({ id, state, action, focus = '' }, signal) {
    // Capture the initial graph only after the bundled timetable is ready,
    // so its looping snapshot does not change when loading finishes later.
    if ((!state || action.type === 'start') && networkSource && !networkLoaded) {
      try { await prepareNetwork(); } catch { /* the journey remains usable without timetable data */ }
      signal.throwIfAborted();
    }
    seedStation(id);
    const trace = traced();
    const read = current => getStation(trace.run, id, current.closed, current.pace);
    let next;
    let previous = null;
    if (action.type === 'start' || !state) {
      trace.run.step('Journey started');
      next = startJourney({ station: id, from: action.from, to: action.to, budget: action.budget, pace: action.pace, armed: action.armed,
        choice: action.choice, closed: action.closed || [] });
    } else {
      trace.run.step('Plan from where the rider stands');
      const graph = read(state);
      const plan = planFrom(graph, state);
      previous = plan;
      trace.run.step(`Journey action: ${action.type}`);
      next = action.type === 'refresh' ? state : applyAction(graph, state, plan, action);
    }
    const graph = read(next);
    finishState(graph, next);
    trace.run.step('Replan from the current position');
    const plan = planFrom(graph, next);
    // Each change of knowledge records what the remaining journey was just
    // before it, from the same place, and what it is now.
    annotateJourneyEvents(read, state, next, plan);
    trace.run.step('Journey written to the graph');
    writeJourney(trace.run, next, plan);
    trace.run.step('Context graph read back');
    // An armed failure is an explicit rehearsal. Preview its consequences
    // without treating it as an actual closure before the rider arrives.
    const preview = focus || next.armed[0] || plan.route?.edges.find(edge => edge.facility)?.facility || '';
    const context = contextGraph(trace.run, graph, next, { focus: preview });
    // Build a separate, fixed illustration of a failure. It has its own graph
    // identity and never changes the rider's actual journey or closures.
    let illustration = null;
    if (action.type === 'start' || !state) {
      const lift = next.armed.find(id => plan.route?.edges.some(edge => edge.facility === id))
        || plan.route?.edges.find(edge => edge.facility)?.facility || preview;
      if (lift && !next.closed.includes(lift)) {
        const rehearsal = { ...next, armed: [lift] };
        let example = applyAction(graph, rehearsal, plan, { type: 'finish' });
        if (!example.closed.includes(lift)) example = applyAction(graph, rehearsal, plan, { type: 'fail', lift });
        const failedGraph = read(example);
        const after = planFrom(failedGraph, example);
        const failure = example.events.findLast(event => event.kind === 'fail' && event.lift === lift);
        if (failure) {
          const beforeState = { ...example, closed: next.closed };
          const before = planFrom(read(beforeState), beforeState);
          Object.assign(failure, { remainingBefore: before.route?.seconds ?? null, remainingAfter: after.route?.seconds ?? null,
            worstAfter: after.route?.worst ?? null });
        }
        trace.run.step('Illustrative failure written to the graph');
        writeJourney(trace.run, example, after, 'context-illustration');
        trace.run.step('Illustrative failure context read back');
        illustration = { state: example, context: contextGraph(trace.run, failedGraph, example, { id: 'context-illustration', focus: lift }) };
      }
    }
    // The routes calling at each platform come with the bundled timetable,
    // loaded in the background on the first journey step.
    const routesPending = !!networkSource && !networkLoaded;
    if (routesPending) prepareNetwork().catch(() => {});
    return { state: next, plan, context, illustration, routesPending, changed: !!previous, queries: trace.log() };
  },
  async networkWait() {
    await prepareNetwork();
    return true;
  },
  // From where the rider stands, by train: the schedule now, with the
  // journey's elevators out in this station and every elevator out now
  // anywhere on the network (live MBTA alerts or the captured snapshot).
  async journeyRail({ id, state, at, notices = [] }, signal) {
    await prepareNetwork();
    signal.throwIfAborted();
    const trace = traced();
    const elsewhere = closedLifts(notices);
    const closed = [...new Set([...elsewhere, ...state.closed.map(lift => `${id}/${lift}`)])];
    const { network, seconds, date } = networkAt(trace.run, at, closed, state.pace);
    const targets = state.to === '@exit'
      ? new Set(getStation(trace.run, id).points.filter(point => point.accessible && point.kind === 'Entrance' && point.id !== state.origin).map(point => point.id))
      : new Set([state.to]);
    const path = planTimetable(network, state.position, targets, seconds, { maxRides: 2, horizon: 5400 });
    return { journey: path ? journeyPlan(network, state.position, new Set([path.end]), seconds, { maxRides: 2, horizon: 5400 }) : null, date,
      closedElsewhere: elsewhere.filter(key => !key.startsWith(`${id}/`)).length, queries: trace.log() };
  },
  async networkResilient({ from, station, at, notices = [] }, signal) {
    await prepareNetwork();
    signal.throwIfAborted();
    seedStation(station);
    const trace = traced();
    const { network, seconds, closed, date } = networkNow(trace.run, at, notices);
    const exits = new Set(getStation(trace.run, station).points.filter(point => point.accessible && point.kind === 'Entrance').map(point => point.id));
    return { result: resilientJourney(network, from, exits, seconds), closed, date, queries: trace.log() };
  },
  async repairs({ at, notices = [] }, signal) {
    await prepareNetwork();
    signal.throwIfAborted();
    const trace = traced();
    const closed = closedLifts(notices);
    const plan = repairPlan(openNow(trace.run, at), closed, { budget: 3 });
    const names = new Map(snapshot.stations.map(station => [station.id, station.name]));
    const label = key => { const [station, lift] = key.split('/'); return { key, lift, station: names.get(station) || station }; };
    return {
      closed: closed.map(label), allOpen: plan.allOpen, current: plan.current, restored: plan.restoredByPlan,
      stranded: plan.stranded.map(row => ({ platform: row.name, station: row.station })),
      reopen: plan.plan.reopen.map(label), method: plan.plan.method, budget: plan.plan.budget,
      ranking: plan.ranking.slice(0, 5).map(row => ({ ...label(row.lift), restored: row.restored })),
      queries: trace.log()
    };
  },
  network() {
    for (const station of snapshot.stations) seedStation(station.id);
    const trace = traced();
    trace.run.step('Network elevator ranking');
    const lifts = networkImpact(trace.run, snapshot.stations.map(station => station.id));
    return { lifts, stations: new Set(lifts.map(row => row.station)).size, queries: trace.log() };
  }
};

const requests = new Map();
self.onmessage = async ({ data: { id, type, payload, cancel } }) => {
  if (cancel !== undefined) {
    requests.get(cancel)?.abort();
    return;
  }
  const request = new AbortController();
  requests.set(id, request);
  try {
    const result = await tasks[type](payload, request.signal);
    if (!request.signal.aborted) self.postMessage({ id, result });
  } catch (error) {
    if (!request.signal.aborted) self.postMessage({ id, error: error.message });
  } finally {
    requests.delete(id);
  }
};
