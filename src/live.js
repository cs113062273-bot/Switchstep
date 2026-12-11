// Live elevator closures from the MBTA V3 API. The API allows cross-origin
// requests without a key, so the browser reads it directly; the deployed site
// also carries the snapshot captured at its last build as a fallback.
export const LIVE_ALERTS_URL = 'https://api-v3.mbta.com/alerts?filter[activity]=USING_WHEELCHAIR';
export const LIVE_ALERTS_PAGE = 'https://www.mbta.com/accessibility/elevators';

const seconds = value => value ? Math.floor(Date.parse(value) / 1000) : null;

/**
 * Elevator closures in effect at `at` (Unix seconds), one row per closed
 * elevator. `stops` keeps the platform and doorway ids the alert names, so the
 * graph can be compared with what the alert says the closure affects.
 */
export function parseLiveAlerts(json, at = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(json?.data)) throw new Error('The MBTA alert response has no data.');
  const notices = [];
  for (const alert of json.data) {
    const a = alert.attributes || {};
    if (a.effect !== 'ELEVATOR_CLOSURE') continue;
    const periods = a.active_period || [];
    const activePeriods = periods.filter(period => (seconds(period.start) ?? 0) <= at && (seconds(period.end) ?? Infinity) > at);
    const active = !periods.length || activePeriods.length > 0;
    if (!active) continue;
    const entities = a.informed_entity || [];
    const lifts = [...new Set(entities.map(entity => entity.facility).filter(Boolean).map(String))];
    const stations = [...new Set(entities.map(entity => entity.stop).filter(stop => stop?.startsWith('place-')))];
    for (const lift of lifts) {
      const own = entities.filter(entity => String(entity.facility) === lift);
      // Unqualified stop entities can be attributed only when the alert names
      // a single facility; otherwise their facility association is unknown.
      const related = lifts.length === 1 ? entities.filter(entity => !entity.facility || String(entity.facility) === lift) : own;
      notices.push({
        id: String(alert.id), lift,
        station: related.map(entity => entity.stop).find(stop => stop?.startsWith('place-')) || (stations.length === 1 ? stations[0] : ''),
        stops: [...new Set(related.map(entity => entity.stop).filter(stop => stop && !stop.startsWith('place-')))],
        title: a.header || '', guidance: a.description || '',
        start: activePeriods.length ? Math.min(...activePeriods.map(period => seconds(period.start) ?? seconds(a.created_at) ?? at)) : seconds(a.created_at), updated: seconds(a.updated_at) ?? seconds(a.created_at)
      });
    }
  }
  return { at, notices };
}

export async function fetchLiveAlerts(fallbackUrl, fetcher = fetch) {
  try {
    const response = await fetcher(LIVE_ALERTS_URL, { headers: { accept: 'application/vnd.api+json' } });
    if (!response.ok) throw new Error(`MBTA API ${response.status}`);
    return { ...parseLiveAlerts(await response.json()), live: true };
  } catch (error) {
    if (!fallbackUrl) throw error;
    const response = await fetcher(fallbackUrl);
    if (!response.ok) throw error;
    const saved = await response.json();
    return { ...parseLiveAlerts(saved.response, saved.at), live: false, reason: error.message };
  }
}

/**
 * The newest valid saved alert snapshot among `candidates` ({ source, json }).
 * A snapshot is valid when its JSON holds an MBTA alert response and a capture
 * time. Used by scripts/capture-live.mjs so a failed API request keeps the last
 * snapshot that was actually captured, not whatever the repository holds.
 */
export function newestSnapshot(candidates) {
  let best = null;
  for (const { source, json } of candidates) {
    const at = Number(json?.at);
    if (!Array.isArray(json?.response?.data) || !Number.isFinite(at)) continue;
    if (!best || at > best.at) best = { source, at, json };
  }
  return best;
}
