// Sets every recorded MBTA elevator-closure alert against the pathway graph.
// For each alert on a mapped elevator, Relate gives the platforms that closing
// that elevator alone leaves with no step-free way in or out; the alert's
// informed entities name the stops it is about. An alert that leaves out a
// stranded platform is not shown to riders who follow that stop.
//   python scripts/extract-alert-stops.py LAMP_RT_ALERTS.parquet alert-stops.json
//   node scripts/alert-audit.mjs alert-stops.json
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getStation, stationList } from '../src/graph.js';
import { networkImpact } from '../src/recovery.js';
import { nativeGraph } from './native.mjs';

const { alerts, source } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { query } = nativeGraph(fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);
const ids = stationList(query).map(station => station.id);
const lifts = new Map(networkImpact(query, ids).map(row => [row.lift, row]));
const points = new Map(ids.map(id => [id, new Map(getStation(query, id).points.map(point => [point.id, point]))]));

const year = t => new Date(t * 1000).getUTCFullYear();
const rows = [];
for (const alert of alerts) {
  const lift = lifts.get(alert.lift);
  if (!lift) continue;
  const known = points.get(lift.station);
  const named = alert.stops.filter(stop => !stop.startsWith('place-'));
  const stranded = lift.isolated.map(item => item.platform);
  const unknown = named.filter(stop => !known.has(stop));
  const namedPlatforms = named.filter(stop => known.get(stop)?.kind === 'Platform');
  const missing = stranded.filter(platform => !named.includes(platform));
  rows.push({
    id: alert.id, lift: alert.lift, station: lift.station, stationName: lift.stationName, created: alert.created,
    closed: alert.closed, modified: alert.modified, title: alert.title, stranded, named, unknown, missing,
    // Platforms the alert names that this closure leaves connected, when it also misses a stranded one.
    namedInstead: missing.length ? namedPlatforms.filter(stop => !stranded.includes(stop)) : []
  });
}
// Only alerts whose named stops all exist in the current layout are judged; older stop IDs are counted apart.
const judged = rows.filter(row => row.stranded.length && !row.unknown.length);
const missing = judged.filter(row => row.missing.length);
const wrong = missing.filter(row => row.namedInstead.length);
const silent = missing.filter(row => !row.named.some(stop => points.get(row.station).get(stop)?.kind === 'Platform'));
const byYear = {};
for (const row of judged) {
  const y = byYear[year(row.created)] ||= { judged: 0, missing: 0, wrong: 0 };
  y.judged++; if (row.missing.length) y.missing++; if (row.namedInstead.length) y.wrong++;
}
const byLift = {};
for (const row of missing) {
  const entry = byLift[`${row.stationName} #${row.lift}`] ||= { alerts: 0, otherPlatforms: 0, missing: row.missing, first: Infinity, last: 0 };
  entry.alerts++; if (row.namedInstead.length) entry.otherPlatforms++;
  entry.first = Math.min(entry.first, row.created); entry.last = Math.max(entry.last, row.created);
}
for (const entry of Object.values(byLift)) for (const key of ['first', 'last']) entry[key] = new Date(entry[key] * 1000).toISOString().slice(0, 10);
const summary = {
  source, generated: new Date().toISOString(), period: [alerts[0]?.created, alerts.at(-1)?.created].map(t => new Date(t * 1000).toISOString().slice(0, 10)),
  alerts: alerts.length, onMappedLifts: rows.length, strandingAlerts: rows.filter(row => row.stranded.length).length,
  judged: judged.length, withOldStopIds: rows.filter(row => row.stranded.length && row.unknown.length).length,
  missingStrandedPlatform: missing.length, namingOtherPlatforms: wrong.length, namingNoPlatform: silent.length,
  byYear, missingByLift: Object.fromEntries(Object.entries(byLift).sort((a, b) => b[1].alerts - a[1].alerts)),
  examples: wrong.slice(-12).map(({ id, lift, stationName, created, title, missing, namedInstead }) => ({ id, lift, stationName,
    created: new Date(created * 1000).toISOString().slice(0, 10), title, missing, namedInstead }))
};
writeFileSync(new URL('../docs/alert-audit.json', import.meta.url), JSON.stringify(summary, null, 2) + '\n');
// The app shows the headline next to today's checks.
writeFileSync(new URL('../public/data/alert-audit.json', import.meta.url), JSON.stringify({
  period: summary.period, judged: summary.judged, missingStrandedPlatform: summary.missingStrandedPlatform,
  namingOtherPlatforms: summary.namingOtherPlatforms, lifts: Object.keys(byLift).length,
  top: Object.entries(summary.missingByLift).slice(0, 4).map(([name, entry]) => ({ name, ...entry }))
}));
console.log(JSON.stringify({ ...summary, examples: summary.examples.length, byYear: undefined }, null, 1));
