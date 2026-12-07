import { archivedScenario, dependenceCypher, getStation } from './graph.js';
import { analyze, ANY_EXIT, recoveryWalks, routeFrontier, stationImpact } from './routing.js';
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
  step(closures.length ? 'Planned route under the recorded closures' : 'Planned route');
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
  if (!exactWalk && at != null && rail) {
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
  }
  let recheck = null;
  if (!exactWalk && at != null && rail) {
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
