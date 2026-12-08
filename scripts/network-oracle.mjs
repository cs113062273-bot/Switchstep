// Independent check of the cross-station journey search. The reference below
// relaxes every scheduled run until nothing changes: no binary search, no
// settled-set pruning, no shared search code. It reads the same timetable and
// pathway data the browser loads, then compares earliest arrivals with
// src/network-journey.js on random station pairs and departure times.
//   node scripts/network-oracle.mjs [pairs=200]
import { nativeGraph } from './native.mjs';
import { stationList, getStation } from '../src/graph.js';
import { networkAt, journeyPlan } from '../src/network-journey.js';
import { CHANGE_MARGIN } from '../src/timetable.js';
import { NETWORK_RIDES, NETWORK_HORIZON } from '../src/network-journey.js';
import { fileURLToPath } from 'node:url';

const pairsWanted = Number(process.argv[2] || 200);
const { query } = nativeGraph(fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
const stations = stationList(query);
const points = station => getStation(query, station.id).points;
const entrances = new Map(stations.map(s => [s.id, points(s).filter(p => p.kind === 'Entrance' && p.accessible).map(p => p.id)]));
const platforms = new Map(stations.map(s => [s.id, points(s).filter(p => p.kind === 'Platform' && p.accessible).map(p => p.id)]));

// Earliest arrival at each point with at most maxRides boardings, by relaxation.
function reference(network, from, t0, maxRides, horizon) {
  const best = new Map([[`${from}|0`, t0]]);
  const until = t0 + horizon;
  let changed = true;
  while (changed) {
    changed = false;
    for (const [key, t] of [...best]) {
      const [point, rides] = [key.slice(0, key.lastIndexOf('|')), Number(key.slice(key.lastIndexOf('|') + 1))];
      const set = (p, r, at) => {
        const k = `${p}|${r}`;
        if (at <= until && at < (best.get(k) ?? Infinity)) { best.set(k, at); changed = true; }
      };
      for (const walk of network.walks.get(point) || []) set(walk.to, rides, t + walk.seconds);
      if (rides >= maxRides) continue;
      for (const option of network.departures.get(point) || []) {
        const index = option.index;
        for (const run of option.runs) {
          if (run.dep[index] > until || run.dep[index] < t + (rides ? CHANGE_MARGIN : 0)) continue;
          for (const stop of option.stops) {
            if (run.arr[stop.position] >= run.dep[index] && stop.point !== point) set(stop.point, rides + 1, run.arr[stop.position]);
          }
        }
      }
    }
  }
  return best;
}

let seed = 20261208;
const random = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const departures = [6 * 3600, 9 * 3600 + 1800, 12 * 3600, 17 * 3600 + 900, 21 * 3600];
const at0 = Math.floor(Date.parse('2026-12-08T12:00:00-05:00') / 1000);
let checked = 0, reached = 0, mismatches = [];
while (checked < pairsWanted) {
  const a = stations[random(stations.length)], b = stations[random(stations.length)];
  const from = entrances.get(a.id)?.[random(entrances.get(a.id)?.length || 1)];
  const goals = new Set(platforms.get(b.id) || []);
  if (!from || a.id === b.id || !goals.size) continue;
  const seconds = departures[random(departures.length)];
  const { network } = networkAt(query, at0, []);
  // journeyPlan takes the service-day clock; the reference uses the same start.
  const plan = journeyPlan(network, from, goals, seconds);
  const best = reference(network, from, seconds, NETWORK_RIDES, NETWORK_HORIZON);
  let expected = Infinity;
  for (const id of goals) for (let r = 0; r <= NETWORK_RIDES; r++) expected = Math.min(expected, best.get(`${id}|${r}`) ?? Infinity);
  const got = plan ? plan.arrival : Infinity;
  checked++;
  if (expected < Infinity) reached++;
  if (got !== expected) mismatches.push({ from, to: b.name, seconds, expected, got });
}
console.log(`${checked} station pairs at ${departures.length} departure times; ${reached} with a step-free journey; ${mismatches.length} disagreements`);
for (const row of mismatches.slice(0, 10)) console.log(JSON.stringify(row));
process.exitCode = mismatches.length ? 1 : 0;
