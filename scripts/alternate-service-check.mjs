// Compares Switchstep's recovery routes with MBTA's own per-elevator outage
// guidance. MBTA's GTFS facilities_properties.txt gives many elevators an
// `alternate-service-text`, often naming the elevators riders should use
// instead. For each elevator whose text names another elevator in the same
// station, close it in the Relate graph and check whether the modeled
// recovery for every entrance/platform trip it carried uses a named elevator.
//
// node scripts/alternate-service-check.mjs path/to/20261120.zip [store.rl] [mbta.json] [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unzipSync, strFromU8 } from 'fflate';
import Papa from 'papaparse';
import { getStation, networkData } from '../src/graph.js';
import { bostonTime, buildNetwork, planTimetable } from '../src/timetable.js';
import { analyze, endpoints } from '../src/routing.js';
import { nativeGraph } from './native.mjs';

const [zipPath, storeArg, jsonArg, outArg] = process.argv.slice(2);
if (!zipPath) throw new Error('Pass the MBTA GTFS ZIP that matches the store.');
const store = storeArg || fileURLToPath(new URL('../store/mbta.rl', import.meta.url));
const snapshot = JSON.parse(readFileSync(jsonArg || new URL('../public/data/mbta.json', import.meta.url), 'utf8'));
const files = unzipSync(readFileSync(zipPath), { filter: file => ['facilities_properties.txt', 'feed_info.txt'].includes(file.name) });
const table = name => Papa.parse(strFromU8(files[name]).replace(/^﻿/, ''), { header: true, skipEmptyLines: true }).data;
const version = table('feed_info.txt')[0]?.feed_version;
if (version !== snapshot.source.version) throw new Error(`Feed ${version} does not match the store (${snapshot.source.version}).`);
const { query } = nativeGraph(store, true);

const guidance = new Map(table('facilities_properties.txt').filter(row => row.property_id === 'alternate-service-text')
  .map(row => [row.facility_id, row.value]));
const liftStation = new Map(snapshot.stations.flatMap(station => station.lifts.map(lift => [lift.id, station.id])));
const elevators = [];
const totals = { mappedLifts: liftStation.size, withGuidance: 0, citeSameStation: 0, citeOtherStationOnly: 0, citeNoElevator: 0,
  tested: 0, carriedTrips: 0, tripsRecoveredInStation: 0, tripsUsingCitedLift: 0, tripsOtherDoorway: 0, tripsOtherDoorwayUsingCited: 0, tripsUnrecovered: 0,
  liftsAllTripsUseCited: 0, liftsSomeTripsUseCited: 0, liftsNoTripUsesCited: 0, liftsWithoutCarriedTrips: 0 };

for (const [lift, stationId] of liftStation) {
  const text = guidance.get(lift);
  if (!text) continue;
  totals.withGuidance++;
  // Numbers in the text that are elevator IDs somewhere in the network.
  const numbers = [...new Set([...text.matchAll(/\b(\d{2,4})\b/g)].map(match => match[1]))].filter(id => id !== lift && liftStation.has(id));
  const cited = numbers.filter(id => liftStation.get(id) === stationId);
  if (!numbers.length) { totals.citeNoElevator++; continue; }
  if (!cited.length) { totals.citeOtherStationOnly++; continue; }
  totals.citeSameStation++;
  const open = getStation(query, stationId);
  const shut = getStation(query, stationId, [lift]);
  const places = endpoints(open);
  const trips = [];
  for (const from of places) {
    for (const to of places) {
      if (from.id === to.id || from.kind === to.kind) continue;
      const before = analyze(open, from.id, to.id, 0).fastest;
      if (!before?.edges.some(edge => edge.facility === lift)) continue;
      const after = analyze(shut, from.id, to.id, 0);
      const doorway = after.fastest ? null : after.alternateEntrances?.[0];
      const route = after.fastest || doorway?.route || null;
      const lifts = [...new Set(route?.edges.map(edge => edge.facility).filter(Boolean) || [])];
      trips.push({ from: from.id, to: to.id, outcome: after.fastest ? 'station' : doorway ? 'doorway' : 'none',
        seconds: route?.seconds ?? null, lifts, usesCited: lifts.some(id => cited.includes(id)) });
    }
  }
  totals.tested++;
  totals.carriedTrips += trips.length;
  totals.tripsRecoveredInStation += trips.filter(trip => trip.outcome === 'station').length;
  totals.tripsUsingCitedLift += trips.filter(trip => trip.outcome === 'station' && trip.usesCited).length;
  totals.tripsOtherDoorway += trips.filter(trip => trip.outcome === 'doorway').length;
  totals.tripsOtherDoorwayUsingCited += trips.filter(trip => trip.outcome === 'doorway' && trip.usesCited).length;
  totals.tripsUnrecovered += trips.filter(trip => trip.outcome === 'none').length;
  const using = trips.filter(trip => trip.usesCited).length;
  if (!trips.length) totals.liftsWithoutCarriedTrips++;
  else if (using === trips.length) totals.liftsAllTripsUseCited++;
  else if (using) totals.liftsSomeTripsUseCited++;
  else totals.liftsNoTripUsesCited++;
  elevators.push({ lift, station: stationId, stationName: open.name, cited, guidance: text, trips });
}

// Phase 2: trips with no step-free route inside the station. MBTA's text for
// these elevators often describes a turnback ("exit the train at X, then take
// a Y-bound train back and use Elevator N"). Plan the dated journey with up to
// two rides from a fixed weekday time, with only this elevator closed, and
// compare the turnaround station and exit elevator with the text.
const AT = Date.parse('2026-12-01T10:00:00-05:00') / 1000;
const { date, previous, seconds: clock } = bostonTime(AT);
const names = snapshot.stations.map(station => station.name).sort((a, b) => b.length - a.length);
const named = (text, own) => names.filter(name => name !== own && text.includes(name));
const rail = { trips: 0, scheduled: 0, otherDoorway: 0, guidanceNamesStation: 0, turnMatchesGuidance: 0, usesCitedLift: 0, matchesBoth: 0 };
const networks = new Map();
for (const elevator of elevators) {
  const pending = elevator.trips.filter(trip => trip.outcome === 'none');
  if (!pending.length) continue;
  if (!networks.has(elevator.lift)) networks.set(elevator.lift, buildNetwork(networkData(query, date, previous, null, elevator.station, [elevator.lift], .9)));
  const network = networks.get(elevator.lift);
  const stationsNamed = named(elevator.guidance, elevator.stationName);
  for (const trip of pending) {
    rail.trips++;
    const options = { maxRides: 2, horizon: 5400 };
    let plan = planTimetable(network, trip.from, new Set([trip.to]), clock, options);
    let doorway = false;
    if (!plan) {
      // Exact door unreachable: allow any other mapped street doorway, as the
      // product's doorway substitution does (street connection not modeled).
      const doors = endpoints(getStation(query, elevator.station)).filter(point => point.kind === 'Entrance').map(point => point.id);
      const toDoor = doors.includes(trip.to);
      plan = toDoor ? planTimetable(network, trip.from, new Set(doors.filter(id => id !== trip.from)), clock, options)
        : doors.filter(id => id !== trip.from).map(id => planTimetable(network, id, new Set([trip.to]), clock, options))
          .filter(Boolean).sort((a, b) => a.seconds - b.seconds)[0] || null;
      doorway = !!plan;
    }
    if (!plan) continue;
    rail.scheduled++;
    rail.otherDoorway += Number(doorway);
    const rides = plan.edges.filter(edge => edge.type === 'ride');
    const visited = [...new Set(rides.flatMap(edge => [edge.from, edge.to]).map(id => network.points.get(id)?.stationName))]
      .filter(name => name !== elevator.stationName);
    const lifts = [...new Set(plan.edges.map(edge => edge.facility).filter(Boolean))];
    const turn = stationsNamed.length > 0 && visited.some(name => stationsNamed.includes(name));
    const cited = lifts.some(id => elevator.cited.includes(id));
    rail.guidanceNamesStation += Number(stationsNamed.length > 0);
    rail.turnMatchesGuidance += Number(turn);
    rail.usesCitedLift += Number(cited);
    rail.matchesBoth += Number(turn && cited);
    Object.assign(trip, { rail: { doorway, start: plan.from, end: plan.end, seconds: plan.seconds, rides: plan.rides, visited, lifts, guidanceStations: stationsNamed, turnMatchesGuidance: turn, usesCited: cited } });
  }
}
totals.rail = { departure: '2026-12-01 10:00 ET (an ordinary weekday; Nov 20-22 had a Red Line diversion)', ...rail };

const report = { feed: version, note: 'Trips are directed entrance/platform pairs whose fastest step-free route uses the closed elevator. Recovery is the fastest route with that elevator closed, or the fastest other mapped doorway when the original endpoints disconnect.', totals, elevators };
writeFileSync(outArg || new URL('../docs/alternate-service-check.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(totals, null, 2));
