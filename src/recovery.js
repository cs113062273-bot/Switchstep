import { archivedScenario, dependenceCypher, getStation } from './graph.js';
import { analyze, ANY_EXIT, recoveryWalks, routeFrontier, stationImpact } from './routing.js';
export { ANY_EXIT };
import { archiveDetour, recheckJourney } from './timetable.js';

const MBTA_ASSISTANCE = {
  alerts: 'https://www.mbta.com/alerts/access',
  contact: 'https://www.mbta.com/customer-support'
};

export function recoveryAnalysis(query, { id, from, to, closed = [], pace = .9, budget = 60, entry, failure,
  frontierLimit = 300, rail = false, mbta = false, includeConnectivity = false }) {
  const step = label => query.step?.(label);
  step('Recorded notice');
  const scenario = entry ? archivedScenario(query, id, entry) : null;
  const closures = [...new Set([...closed, ...(scenario?.closed || [])])];
  step(closures.length ? 'Planned route with selected closures' : 'Planned route');
  const station = getStation(query, id, closures, pace);
  const unknown = closures.filter(id => !station.lifts.some(lift => lift.id === id));
  if (unknown.length) throw new Error(`Unknown lifts in this station: ${unknown.join(', ')}`);
  const result = analyze(station, from, to, budget);
  const incident = result.fastest?.attempts.find(item => item.edge === failure);
  if (failure && !incident) throw new Error('The selected failure is absent from the fastest route.');
  const current = incident?.before ?? from;
  const effective = incident ? [...new Set([...closures, incident.facility])] : closures;
  if (incident) step(`Recovery after lift #${incident.facility} fails on arrival`);
  const affected = incident ? getStation(query, id, effective, pace) : station;
  step('Pathways blocked by each closed lift');
  const dependencies = query(dependenceCypher, { station: id });
  const options = recoveryWalks(affected, current, to);
  const at = scenario ? scenario.selected.start + (incident?.prefix || 0) : null;
  const exactWalk = options.some(option => option.kind === 'station');
  let timetable = null;
  let railStatus = exactWalk ? 'walk_available' : at == null ? 'no_compatible_service_time' : 'pending';
  if (!exactWalk && at != null && rail) try {
    step('Scheduled rail turnback');
    timetable = archiveDetour(query, affected, current, to, at, effective, pace, scenario.selected);
    const alternatives = [timetable.plan, timetable.agency?.witness];
    for (const [index, route] of alternatives.entries()) {
      if (!route?.rides || (index === 1 && route === timetable.plan)) continue;
      const walkingSeconds = route.edges.filter(edge => edge.type !== 'ride').reduce((sum, edge) => sum + edge.end - edge.start, 0);
      const ridingSeconds = route.edges.filter(edge => edge.type === 'ride').reduce((sum, edge) => sum + edge.end - edge.start, 0);
      options.push({ kind: 'rail', route, from: current, to: route.end, walkingSeconds, ridingSeconds,
        waitingSeconds: route.seconds - walkingSeconds - ridingSeconds, followsAdvisory: index === 1 || !!timetable.agency?.matchesFastest });
    }
    railStatus = options.some(option => option.kind === 'rail') ? 'available' : 'no_scheduled_route';
    if (railStatus === 'no_scheduled_route' && to !== ANY_EXIT &&
      !options.some(option => option.kind === 'exit') &&
      affected.points.some(point => point.id === to && point.kind === 'Entrance') &&
      affected.points.some(point => point.kind === 'Entrance' && point.accessible && point.id !== current)) {
      step('Scheduled rail turnback to any street exit');
      const fallback = archiveDetour(query, affected, current, ANY_EXIT, at, effective, pace, scenario.selected);
      if (fallback.plan?.rides) {
        const { plan } = fallback;
        const walkingSeconds = plan.edges.filter(edge => edge.type !== 'ride').reduce((sum, edge) => sum + edge.end - edge.start, 0);
        const ridingSeconds = plan.edges.filter(edge => edge.type === 'ride').reduce((sum, edge) => sum + edge.end - edge.start, 0);
        options.push({ kind: 'rail', route: plan, from: current, to: plan.end, conditional: true,
          walkingSeconds, ridingSeconds, waitingSeconds: plan.seconds - walkingSeconds - ridingSeconds });
        timetable = fallback;
        railStatus = 'available';
      }
    }
  } catch (error) {
    if (error.code !== 'SCHEDULE_UNAVAILABLE') throw error;
    railStatus = 'schedule_unavailable';
  }
  let recheck = null;
  if (!exactWalk && at != null && rail && railStatus !== 'schedule_unavailable') try {
    // Lifts in the archive follow their recorded windows. Other simulated
    // closures and a lift found closed on arrival have no recorded end, so
    // they stay closed for the whole replay.
    step('Wait and replan with lift status checked each minute');
    const lasting = effective.filter(lift => !scenario.closed.includes(lift) || lift === incident?.facility);
    recheck = recheckJourney(query, affected, current, to, at, lasting, pace);
    const rideSeconds = recheck.seconds == null ? 0 : recheck.edges.filter(edge => edge.type === 'ride').reduce((sum, edge) => sum + edge.end - edge.start, 0);
    const walkingSeconds = recheck.seconds == null ? 0 : recheck.edges.filter(edge => edge.type === 'walk').reduce((sum, edge) => sum + edge.end - edge.start, 0);
    const duplicate = options.some(option => option.kind === 'rail' && option.route.seconds === recheck.seconds && !recheck.waits.length);
    if (recheck.seconds != null && !duplicate) {
      options.push({ kind: 'wait', route: recheck, from: current, to: recheck.end,
        walkingSeconds, ridingSeconds: rideSeconds, waitingSeconds: recheck.seconds - walkingSeconds - rideSeconds });
    }
  } catch (error) {
    if (error.code !== 'SCHEDULE_UNAVAILABLE') throw error;
    railStatus = 'schedule_unavailable';
  }
  options.sort((a, b) => Number(!!a.conditional) - Number(!!b.conditional) || a.route.seconds - b.route.seconds);
  for (const option of options) {
    option.totalSeconds = option.route.seconds + (incident?.prefix || 0);
    option.requiredLifts = [...new Set(option.route.edges.map(edge => edge.facility).filter(Boolean))];
  }
  const recommended = frontierLimit === budget ? result : analyze(station, from, to, frontierLimit);
  return {
    ...result, dependencies, stationImpact: stationImpact(affected, { includeConnectivity }),
    activeEdges: affected.edges.filter(edge => !edge.closed).length,
    frontier: routeFrontier(station, from, to, recommended),
    recovery: {
      from: current, destination: to, incident, closed: effective, at, notice: scenario?.selected,
      blockedLegs: dependencies.filter(row => effective.includes(row.facility)), options, timetable, railStatus, recheck,
      assistance: mbta ? MBTA_ASSISTANCE : null
    }
  };
}

/**
 * Ranks every mapped lift in the network by the directed entrance/platform
 * connections its closure alone would cut at its station, and lists the
 * platforms it would leave with no step-free entrance or no step-free exit.
 * Counts are topological; they carry no rider demand.
 */
export function networkImpact(query, stationIds, pace = .9) {
  const rows = [];
  for (const id of stationIds) {
    const station = getStation(query, id, [], pace);
    if (!station.lifts.length) continue;
    const impact = stationImpact(station, { includeConnectivity: true });
    const grid = impact.connectivity;
    const names = new Map(station.points.map(point => [point.id, point.name]));
    const column = (rowsOf, index) => rowsOf.some(row => row[index] === '1');
    for (const lift of impact.lifts) {
      const isolated = [];
      if (grid) {
        grid.platforms.forEach((platform, index) => {
          const enterBefore = column(grid.current.toPlatform, index);
          const exitBefore = grid.current.toExit[index].includes('1');
          const enterAfter = column(lift.connectivity.toPlatform, index);
          const exitAfter = lift.connectivity.toExit[index].includes('1');
          if ((enterBefore && !enterAfter) || (exitBefore && !exitAfter)) {
            isolated.push({ platform, name: names.get(platform), noEntry: enterBefore && !enterAfter, noExit: exitBefore && !exitAfter });
          }
        });
      }
      rows.push({ station: id, stationName: station.name, lift: lift.id, liftName: station.lifts.find(item => item.id === lift.id)?.name,
        cut: lift.impact.count, stationPairs: impact.baseline, isolated });
    }
  }
  return rows.sort((a, b) => b.cut - a.cut || b.isolated.length - a.isolated.length || a.station.localeCompare(b.station) || a.lift.localeCompare(b.lift));
}

/**
 * Applies the elevator closures in effect now to every mapped station they
 * touch, all closures of a station together. For each station it reports the
 * entrance/platform connections lost, the platforms left with no step-free way
 * in or out, and per closed lift the connections its reopening alone restores.
 * Each alert is set against the graph: a platform the closure strands that the
 * alert's stop list leaves out is reported, with the platforms it names instead.
 */
export function liveImpact(query, stationIds, notices, pace = .9) {
  const known = new Set(stationIds);
  const byStation = new Map();
  const unmapped = [];
  for (const notice of notices) {
    if (!known.has(notice.station)) { unmapped.push({ ...notice, reason: 'station' }); continue; }
    if (!byStation.has(notice.station)) byStation.set(notice.station, []);
    byStation.get(notice.station).push(notice);
  }
  const stations = [];
  for (const [id, own] of byStation) {
    const base = getStation(query, id, [], pace);
    const liftIds = new Set(base.lifts.map(lift => lift.id));
    for (const notice of own.filter(notice => !liftIds.has(notice.lift))) unmapped.push({ ...notice, reason: 'lift' });
    const matched = own.filter(notice => liftIds.has(notice.lift));
    if (!matched.length) continue;
    const closures = [...new Set(matched.map(notice => notice.lift))];
    const now = getStation(query, id, closures, pace);
    const before = stationImpact(base, { includeConnectivity: true });
    const after = stationImpact(now, { includeConnectivity: true });
    const names = new Map(base.points.map(point => [point.id, point]));
    const stranded = [];
    if (before.connectivity) {
      const grid = before.connectivity, current = after.connectivity.current;
      grid.platforms.forEach((platform, index) => {
        const entry = grid.current.toPlatform.some(row => row[index] === '1'), exit = grid.current.toExit[index].includes('1');
        const noEntry = entry && !current.toPlatform.some(row => row[index] === '1');
        const noExit = exit && !current.toExit[index].includes('1');
        if (noEntry || noExit) stranded.push({ platform, name: names.get(platform)?.name, noEntry, noExit });
      });
    }
    const lifts = closures.map(lift => {
      const row = after.lifts.find(item => item.id === lift);
      const alerts = matched.filter(notice => notice.lift === lift);
      const alert = [...alerts].sort((a, b) => (b.updated || 0) - (a.updated || 0))[0];
      const alertStops = new Set(alerts.flatMap(notice => notice.stops || []));
      const reopened = row?.connectivity;
      // Platforms that get a step-free way in or out back when this lift alone reopens.
      const directionsRestored = reopened ? stranded.map(({ platform, noEntry, noExit }) => {
        const index = after.connectivity.platforms.indexOf(platform);
        const entry = index >= 0 && noEntry && reopened.toPlatform.some(cells => cells[index] === '1');
        const exit = index >= 0 && noExit && reopened.toExit[index].includes('1');
        return { platform, entry, exit, fullyRestored: (!noEntry || entry) && (!noExit || exit) };
      }).filter(item => item.entry || item.exit) : [];
      const frees = directionsRestored.filter(item => item.fullyRestored).map(item => item.platform);
      const namedPlatforms = [...alertStops].filter(stop => names.get(stop)?.kind === 'Platform');
      const missing = directionsRestored.map(item => item.platform).filter(platform => !alertStops.has(platform));
      return {
        lift, name: base.lifts.find(item => item.id === lift)?.name || '', alert: alert.id, title: alert.title,
        start: Math.min(...alerts.map(item => item.start).filter(Number.isFinite), Infinity) === Infinity ? null : Math.min(...alerts.map(item => item.start).filter(Number.isFinite)), updated: alert.updated, restores: row?.impact.count || 0, frees,
        directionsRestored, alerts: alerts.map(item => ({ id: item.id, title: item.title, start: item.start, updated: item.updated, stops: item.stops })),
        // A stranded platform the alert's stop list leaves out: riders who filter alerts by stop are not told.
        missing: missing.map(id => ({ id, name: names.get(id)?.name })),
        namedInstead: missing.length ? namedPlatforms.filter(stop => !directionsRestored.some(item => item.platform === stop)).map(id => ({ id, name: names.get(id)?.name })) : []
      };
    }).sort((a, b) => b.restores - a.restores || a.lift.localeCompare(b.lift));
    const individuallyRestored = new Set(lifts.flatMap(lift => lift.frees));
    stations.push({ station: id, name: base.name, closed: closures, baseline: before.available, available: after.available,
      lost: after.loss.count, stranded, lifts, jointlyAffected: stranded.filter(item => !individuallyRestored.has(item.platform)) });
  }
  stations.sort((a, b) => b.stranded.length - a.stranded.length || b.lost - a.lost || a.name.localeCompare(b.name));
  return { stations, unmapped };
}

/**
 * Re-checks saved trips against the closures in effect now. A trip is ok when
 * its usual step-free time still holds, slower when a longer route inside the
 * station remains, detour when only another doorway still works, and cut when
 * nothing does. `lifts` are the closed lifts on the usual route.
 */
export function checkTrips(query, trips, notices, pace = .9) {
  return trips.map(trip => {
    try {
      const closures = [...new Set(notices.filter(notice => notice.station === trip.station).map(notice => notice.lift))];
      const base = getStation(query, trip.station, [], pace);
      const known = closures.filter(id => base.lifts.some(lift => lift.id === id));
      const usual = recoveryWalks(base, trip.from, trip.to).find(option => option.kind === 'station')?.route;
      const now = known.length ? getStation(query, trip.station, known, pace) : base;
      const options = recoveryWalks(now, trip.from, trip.to);
      const exact = options.find(option => option.kind === 'station')?.route;
      const other = options.filter(option => option.kind !== 'station').sort((a, b) => a.route.seconds - b.route.seconds)[0];
      const lifts = [...new Set((usual?.edges || []).map(edge => edge.facility).filter(id => id && known.includes(id)))];
      const mappedStatus = !usual ? 'none' : exact ? (exact.seconds > usual.seconds ? 'slower' : 'ok') : other ? 'detour' : 'cut';
      const unmappedLifts = closures.filter(id => !known.includes(id));
      const status = unmappedLifts.length ? 'unknown' : mappedStatus;
      return { ...trip, stationName: base.name, status, usualSeconds: usual?.seconds ?? null, seconds: exact?.seconds ?? null,
        lifts, closed: known, unmappedLifts, mappedStatus, alternative: !exact && other ? { kind: other.kind, from: other.from, to: other.to, seconds: other.route.seconds } : null };
    } catch (error) {
      return { ...trip, status: 'error', error: error.message };
    }
  });
}
