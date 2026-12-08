// Builds a region snapshot from a GTFS ZIP with the same parser as Tools → Import
// GTFS, so a prebuilt region and an imported file give the same stations.
//   node scripts/build-region.mjs <gtfs.zip> <out.json> <name> <source-url>
// Greater Sydney (Transport for NSW, CC BY 4.0):
//   https://opendata.transport.nsw.gov.au/data/dataset/d1f68d4f-b778-44df-9823-cf2fa922e47f/resource/67974f14-01bf-47b7-bfa5-c7f2f8a950ca/download/full_greater_sydney_gtfs_static_0.zip
import { readFileSync, writeFileSync } from 'node:fs';
import { parseFeed } from '../src/feed.js';

const [zip, out, name, url] = process.argv.slice(2);
if (!zip || !out || !name || !url) throw new Error('Usage: node scripts/build-region.mjs <gtfs.zip> <out.json> <name> <source-url>');
const data = parseFeed(new Uint8Array(readFileSync(zip)), url);
data.source = { ...data.source, name, url, terms: 'https://opendata.transport.nsw.gov.au/dataset/d1f68d4f-b778-44df-9823-cf2fa922e47f' };
writeFileSync(out, JSON.stringify(data));
const lifts = data.stations.reduce((total, station) => total + station.lifts.length, 0);
console.log(`${data.stations.length} stations, ${data.stations.filter(station => station.lifts.length).length} with elevators, ${lifts} elevators -> ${out}`);
