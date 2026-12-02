import { readFile, writeFile } from 'node:fs/promises';
import { MBTA_FEED, parseFeed } from '../src/feed.js';

const input = process.argv[2];
const output = process.argv[3] || new URL('../public/data/mbta.json', import.meta.url);
const source = process.argv[4] || (input ? '' : MBTA_FEED);
const bytes = input ? await readFile(input) : await fetch(source).then(async response => {
  if (!response.ok) throw new Error(`GTFS download returned HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
});
const snapshot = parseFeed(bytes, source);
await writeFile(output, JSON.stringify(snapshot));
console.log(`${snapshot.source.name} • ${snapshot.source.version} • ${snapshot.stations.length} stations`);
