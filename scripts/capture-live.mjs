// Saves the MBTA elevator alerts in effect now as the site's fallback for the
// "Elevators out now" view, used when the MBTA API cannot be reached from the
// browser. The deploy workflow runs it before each build and every hour.
//
// If the MBTA API cannot be reached, the snapshot is the newest of: the copy the
// deployed site is serving (the last successful deploy) and the copy committed
// to the repository. The newest one by capture time wins.
import { readFile, writeFile } from 'node:fs/promises';
import { LIVE_ALERTS_URL, newestSnapshot, parseLiveAlerts } from '../src/live.js';

const output = new URL('../public/data/live-alerts.json', import.meta.url);
const deployed = process.env.DEPLOYED_SNAPSHOT_URL || 'https://cs113062273-bot.github.io/Switchstep/data/live-alerts.json';

async function readJson(source, url) {
  const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${source} ${response.status}`);
  return { source, json: await response.json() };
}

let saved;
try {
  const { json } = await readJson('MBTA API', LIVE_ALERTS_URL);
  const at = Math.floor(Date.now() / 1000);
  saved = { source: 'MBTA API', at, json: { at, url: LIVE_ALERTS_URL, response: json } };
} catch (error) {
  console.warn(`MBTA API unavailable (${error.message}); using the newest saved snapshot.`);
  const candidates = [];
  for (const [source, read] of [['the deployed site', () => readJson('deployed site', `${deployed}?t=${Date.now()}`)],
    ['the repository copy', async () => ({ source: 'repository copy', json: JSON.parse(await readFile(output, 'utf8')) })]]) {
    try {
      candidates.push(await read());
    } catch (readError) {
      console.warn(`${source} unavailable: ${readError.message}`);
    }
  }
  saved = newestSnapshot(candidates);
  if (!saved) throw new Error('No saved alert snapshot is available.');
  console.warn(`Kept the snapshot from ${saved.source}, captured ${new Date(saved.at * 1000).toISOString()}.`);
}

await writeFile(output, JSON.stringify(saved.json));
const { notices } = parseLiveAlerts(saved.json.response, saved.json.at ?? saved.at);
console.log(`${notices.length} elevator closures in effect at ${new Date(saved.at * 1000).toISOString()} (${saved.source})`);
