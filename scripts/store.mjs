import { access, readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { nativeGraph, seedGraph } from './native.mjs';

const dataDir = process.argv[3] || fileURLToPath(new URL('../public/data/', import.meta.url));
const load = async filename => JSON.parse(await readFile(resolve(dataDir, filename), 'utf8'));
const [data, archive, timetable] = await Promise.all(['mbta.json', 'mbta-alerts.json', 'mbta-timetable.json'].map(load));
const path = process.argv[2] || fileURLToPath(new URL('../store/mbta.rl', import.meta.url));
await mkdir(dirname(path), { recursive: true });
if (await access(path).then(() => true, () => false)) {
  throw new Error(`Store already exists at ${path}. Pass a new .rl path to build another copy.`);
}
const graph = nativeGraph(path);
seedGraph(graph, data, archive, timetable);
graph.db.checkpoint();
const [{ n }] = graph.query('MATCH (n:Leg) RETURN count(n) AS n');
console.log(`${data.stations.length} stations, ${n} directed pathways • ${path}`);
