import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { searchWaypoints } from '../src/graph.js';
import { nativeGraph } from './native.mjs';

const { query } = nativeGraph(fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
// Label waypoint IDs before scoring. A station hit must be the station itself.
const cases = [
  ['exact', 'South Station', 'place-sstat', ''],
  ['exact', 'Downtown Crossing', 'place-dwnxg', ''],
  ['exact', 'Revere Beach', 'place-rbmnl', ''],
  ['exact', 'Government Center', 'place-gover', ''],
  ['exact', 'Copley', 'place-coecl', ''],
  ['typo', 'downtwn crossng', 'place-dwnxg', ''],
  ['typo', 'govrnment cnter', 'place-gover', ''],
  ['typo', 'rever beech', 'place-rbmnl', ''],
  ['typo', 'wonerland', 'place-wondl', ''],
  ['typo', 'copely', 'place-coecl', ''],
  ['doorway', 'Franklin Street elevator Downtown Crossing', 'place-dwnxg', 'door-dwnxg-franklinelev'],
  ['doorway', 'Dewey Square elevator South Station', 'place-sstat', 'door-sstat-deweyelev'],
  ['doorway', 'TD Garden passageway elevator', 'place-north', 'door-north-tdgarden'],
  ['doorway', 'City Hall Plaza entrance', 'place-gover', 'door-gover-main'],
  ['doorway', 'Boston Common elevator Park Street', 'place-pktrm', 'door-pktrm-elevatorwb'],
  ['doorway', 'Old South Church entrance Copley', 'place-coecl', 'door-coecl-church']
];
const rows = cases.map(([group, text, station, point]) => {
  function rank(lexical) {
    const hits = searchWaypoints(query, text, { lexical });
    return hits.findIndex(hit => hit.station === station && hit.point === point) + 1 || null;
  }
  return { group, text, station, point, lexical: rank(true), hybrid: rank(false) };
});
const totals = Object.fromEntries(['all', 'exact', 'typo', 'doorway'].map(group => {
  const sample = rows.filter(row => group === 'all' || row.group === group);
  const stats = key => ({
    top1: sample.filter(row => row[key] === 1).length,
    top3: sample.filter(row => row[key] && row[key] <= 3).length,
    mrrAt9: Number((sample.reduce((sum, row) => sum + (row[key] ? 1 / row[key] : 0), 0) / sample.length).toFixed(3))
  });
  return [group, { queries: sample.length, lexical: stats('lexical'), hybrid: stats('hybrid') }];
}));
await writeFile(new URL('../docs/search-benchmark.json', import.meta.url), JSON.stringify({ totals, rows }, null, 2) + '\n');
console.log(JSON.stringify(totals, null, 2));
