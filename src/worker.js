import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import { parseFeed } from './feed.js';
import { HYBRID, archivedScenario, dependenceCypher, getStation, ingestAlerts, ingestCatalog, ingestStation, ingestTimetable, resolveAlertSnapshot, searchWaypoints, setupGraph, stationAlerts, stationList } from './graph.js';
import { analyze, endpoints, stationImpact } from './routing.js';
import { archiveDetour, bostonTime } from './timetable.js';
import { parseMbtaAlertSnapshot } from './alert-snapshot.js';

const ready = init({ module_or_path: wasmUrl });
let db;
let snapshot;
let archive;
let seeded;
let networkSource;
let networkReady;
let loadedStatus;
const dbQuery = (engine, statement, params) => {
  const result = JSON.parse(engine.execute(statement, JSON.stringify(params || {})));
  if (result.error) throw new Error(typeof result.error === 'string' ? result.error : JSON.stringify(result.error));
  return result.rows;
};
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
      for (const id of ids) seedStation(id);
      ingestTimetable(query, data);
    })().catch(error => {
      if (owner === db) networkReady = null;
      throw error;
    });
  }
  return networkReady;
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
  statusStation({ id }) {
    seedStation(id);
    return { at: loadedStatus.at, notices: resolveAlertSnapshot(query, id, loadedStatus.notices) };
  },
  async rail({ id, from, to, entry, closed, pace }) {
    await prepareNetwork();
    const station = stationData(id, closed, pace);
    const replay = archivedScenario(query, id, entry);
    return archiveDetour(query, station, from, to, replay.selected.start, closed, pace, replay.selected);
  },
  plan({ id, from, to, closed, budget, pace }) {
    const station = stationData(id, closed, pace);
    return {
      ...analyze(station, from, to, budget),
      dependencies: query(dependenceCypher, { station: id }),
      stationImpact: stationImpact(station),
      activeEdges: station.edges.length - station.edges.filter(edge => edge.closed).length
    };
  },
  search: ({ text }) => searchWaypoints(query, text)
};

self.onmessage = async ({ data: { id, type, payload } }) => {
  try {
    const result = await tasks[type](payload);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
