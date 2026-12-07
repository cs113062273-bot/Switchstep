// Saves the MBTA elevator alerts in effect now as the site's fallback for the
// "Elevators out now" view, used when the MBTA API cannot be reached from the
// browser. The deploy workflow runs it before each build and every hour.
import { writeFile } from 'node:fs/promises';
import { LIVE_ALERTS_URL, parseLiveAlerts } from '../src/live.js';

const response = await fetch(LIVE_ALERTS_URL, { headers: { accept: 'application/vnd.api+json' } });
if (!response.ok) throw new Error(`MBTA API ${response.status}`);
const json = await response.json();
const at = Math.floor(Date.now() / 1000);
await writeFile(new URL('../public/data/live-alerts.json', import.meta.url), JSON.stringify({ at, url: LIVE_ALERTS_URL, response: json }));
const { notices } = parseLiveAlerts(json, at);
console.log(`${notices.length} elevator closures in effect at ${new Date(at * 1000).toISOString()}`);
