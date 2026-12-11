import { unzipSync, strFromU8 } from 'fflate';
import Papa from 'papaparse';

export const MODES = { 1: 'Walkway', 5: 'Elevator', 6: 'Enter fare gates', 7: 'Exit fare gates' };
const KINDS = { 0: 'Platform', 2: 'Entrance', 3: 'Junction', 4: 'Boarding area' };
export const MBTA_FEED = 'https://cdn.mbta.com/archive/20261120.zip';
export const MASSDOT_TERMS = 'https://www.mass.gov/doc/developers-license-agreement-11132009/download';

function table(archive, name, required = false) {
  const file = archive.find(item => item[0].split('/').at(-1) === name);
  if (!file && required) throw new Error(`The GTFS ZIP needs ${name}.`);
  if (!file) return [];
  const { data, errors } = Papa.parse(strFromU8(file[1]), { header: true, skipEmptyLines: 'greedy' });
  if (errors.length) throw new Error(`Unable to read ${name}: ${errors[0].message}`);
  return data;
}

function timing(path, mode) {
  const measured = Number(path.wheelchair_traversal_time || path.traversal_time);
  if (measured > 0) return [Math.ceil(measured), 'Feed duration', null];
  const length = path.wheelchair_length || path.length;
  if (length !== '' && length != null && Number(length) >= 0 && mode === 1) {
    return [Math.max(1, Math.ceil(Number(length) / 0.9)), 'Feed distance', Number(length)];
  }
  return mode === 5 ? [55, 'Default lift duration', null] : [mode === 1 ? 15 : 8, 'Default pathway duration', null];
}

function liftName(stop) {
  return stop.facility_short_name || stop.facility_long_name || `Elevator ${stop.facility_id}`;
}

export function parseFeed(bytes, source = '') {
  const wanted = new Set(['stops.txt', 'pathways.txt', 'facilities.txt', 'levels.txt', 'feed_info.txt']);
  const archive = Object.entries(unzipSync(bytes, { filter: item => wanted.has(item.name.split('/').at(-1)) }));
  const stops = new Map(table(archive, 'stops.txt', true).map(row => [row.stop_id, row]));
  const paths = table(archive, 'pathways.txt', true);
  const facilities = new Map(table(archive, 'facilities.txt').map(row => [row.facility_id, row]));
  const levels = new Map(table(archive, 'levels.txt').map(row => [row.level_id, row]));
  const info = table(archive, 'feed_info.txt')[0] || {};
  const isMbta = info.feed_id === 'mbta-ma-us' || /^MBTA$/i.test(info.feed_publisher_name || '');
  const stations = new Map();
  let ignoredCrossStation = 0;
  let excludedPathways = 0;
  let ambiguousElevatorLegs = 0;

  const stationId = stop => {
    const parent = stops.get(stop.parent_station);
    return parent?.location_type === '1' ? parent.stop_id : parent?.parent_station;
  };
  function getStation(id) {
    if (!stations.has(id)) {
      const row = stops.get(id);
      stations.set(id, { id, name: row.stop_name || id, url: row.stop_url || '', points: {}, edges: [], lifts: {}, findings: [] });
    }
    return stations.get(id);
  }
  function addPoint(station, row) {
    const level = levels.get(row.level_id);
    const kind = KINDS[row.location_type || '0'] || 'Junction';
    const name = row.platform_name || (kind === 'Junction' && row.stop_desc
      ? row.stop_desc.replace(`${station.name} - `, '') : row.stop_name) || row.stop_id;
    station.points[row.stop_id] = {
      id: row.stop_id, name, kind,
      lat: row.stop_lat && Number.isFinite(Number(row.stop_lat)) ? Number(row.stop_lat) : null,
      lon: row.stop_lon && Number.isFinite(Number(row.stop_lon)) ? Number(row.stop_lon) : null,
      level: level?.level_name || 'Level unspecified',
      floor: level ? Number(level.level_index) || 0 : null,
      accessible: row.wheelchair_boarding === '1' ||
        (row.wheelchair_boarding !== '2' && stops.get(row.parent_station)?.wheelchair_boarding === '1')
    };
  }
  for (const row of paths) {
    const from = stops.get(row.from_stop_id);
    const to = stops.get(row.to_stop_id);
    if (!from || !to) continue;
    const sid = stationId(from);
    if (!sid || !stops.has(sid) || sid !== stationId(to)) {
      ignoredCrossStation++;
      continue;
    }
    const mode = Number(row.pathway_mode);
    if (!MODES[mode] || from.wheelchair_boarding === '2' || to.wheelchair_boarding === '2') {
      if (mode === 5 && row.facility_id) {
        const blocked = from.wheelchair_boarding === '2' ? from : to;
        getStation(sid).findings.push({
          pathway: row.pathway_id, facility: row.facility_id, from: from.stop_id, to: to.stop_id,
          blockedStop: blocked.stop_id, blockedName: blocked.stop_name || blocked.stop_id,
          wheelchairBoarding: Number(blocked.wheelchair_boarding), reason: 'inaccessible_endpoint'
        });
      }
      excludedPathways++;
      continue;
    }
    const station = getStation(sid);
    addPoint(station, from);
    addPoint(station, to);
    let facility = '';
    if (mode === 5) {
      const pair = [from.stop_id, to.stop_id].sort().join('~');
      facility = row.facility_id || `pair:${pair}`;
      const known = facilities.get(facility);
      station.lifts[facility] ??= {
        id: facility, name: known ? liftName(known) : row.pathway_name?.split(/ to (Top|Bottom|Lobby)/i)[0]?.replace(/^(top|bottom|lobby) (of )?/i, '') || `Elevator at ${station.name}`,
        inferred: !row.facility_id,
        detail: known?.facility_long_name || row.pathway_name || '',
        url: isMbta && row.facility_id ? `https://www.mbta.com/stops/${sid}#station-accessibility` : ''
      };
    }
    const [seconds, timingBasis, meters] = timing(row, mode);
    const edge = {
      id: row.pathway_id, from: from.stop_id, to: to.stop_id, mode, facility, seconds, timingBasis, meters,
      text: row.pathway_name || '', sign: row.signposted_as || '', slope: row.max_slope !== '' && row.max_slope != null && Number.isFinite(Number(row.max_slope)) ? Math.abs(Number(row.max_slope)) : null
    };
    station.edges.push(edge);
    if (row.is_bidirectional === '1') station.edges.push({ ...edge, id: `${edge.id}:reverse`, from: edge.to, to: edge.from, sign: row.reversed_signposted_as || '', text: '' });
  }
  for (const station of stations.values()) {
    const directions = new Map();
    for (const edge of station.edges.filter(edge => edge.facility)) {
      const key = JSON.stringify([edge.from, edge.to]);
      if (!directions.has(key)) directions.set(key, new Set());
      directions.get(key).add(edge.facility);
    }
    station.edges = station.edges.filter(edge => {
      if (!edge.facility) return true;
      const forward = directions.get(JSON.stringify([edge.from, edge.to]));
      const backward = directions.get(JSON.stringify([edge.to, edge.from]));
      const conflict = forward.size === 1 && backward?.size === 1 && !backward.has(edge.facility);
      if (conflict) {
        ambiguousElevatorLegs++;
        station.findings.push({
          pathway: edge.id, facility: edge.facility, from: edge.from, to: edge.to,
          opposingFacility: [...backward][0], reason: 'opposing_lift_ids'
        });
      }
      return !conflict;
    });
    const surviving = new Set(station.edges.map(edge => edge.facility));
    station.lifts = Object.fromEntries(Object.entries(station.lifts).filter(([id]) => surviving.has(id)));
  }
  const supported = Array.from(stations.values()).filter(station => {
    const endpoints = Object.values(station.points).filter(node => node.accessible && /^(Platform|Entrance)$/.test(node.kind));
    return endpoints.length >= 2;
  }).map(station => ({ ...station, points: Object.values(station.points), lifts: Object.values(station.lifts) }));
  if (!supported.length) throw new Error('This feed has no station with two mapped, accessible entrances or platforms.');
  return {
    source: {
      name: isMbta ? 'MassDOT / MBTA' : info.feed_publisher_name || 'Imported GTFS',
      url: source, terms: isMbta ? MASSDOT_TERMS : '', version: info.feed_version || 'Local feed',
      from: info.feed_start_date || '', through: info.feed_end_date || '', ignoredCrossStation, excludedPathways, ambiguousElevatorLegs
    },
    stations: supported.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  };
}
