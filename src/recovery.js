import { archivedScenario, dependenceCypher, getStation } from './graph.js';
import { analyze, ANY_EXIT, recoveryWalks, routeFrontier, stationImpact } from './routing.js';
import { archiveDetour } from './timetable.js';

const MBTA_ASSISTANCE = {
  alerts: 'https://www.mbta.com/alerts/access',
  contact: 'https://www.mbta.com/customer-support'
};

export function recoveryAnalysis(query, { id, from, to, closed = [], pace = .9, budget = 60, entry, failure,
  frontierLimit = 300, rail = false, mbta = false, includeConnectivity = false }) {
  const scenario = entry ? archivedScenario(query, id, entry) : null;
  const closures = [...new Set([...closed, ...(scenario?.closed || [])])];
  const station = getStation(query, id, closures, pace);
  const unknown = closures.filter(id => !station.lifts.some(lift => lift.id === id));
  if (unknown.length) throw new Error(`Unknown lifts in this station: ${unknown.join(', ')}`);
  const result = analyze(station, from, to, budget);
  const incident = result.fastest?.attempts.find(item => item.edge === failure);
  if (failure && !incident) throw new Error('The selected failure is absent from the fastest route.');
  const current = incident?.before ?? from;
  const effective = incident ? [...new Set([...closures, incident.facility])] : closures;
  const affected = incident ? getStation(query, id, effective, pace) : station;
  const dependencies = query(dependenceCypher, { station: id });
  const options = recoveryWalks(affected, current, to);
  const at = scenario ? scenario.selected.start + (incident?.prefix || 0) : null;
  const exactWalk = options.some(option => option.kind === 'station');
  let timetable = null;
  let railStatus = exactWalk ? 'walk_available' : at == null ? 'no_compatible_service_time' : 'pending';
  if (!exactWalk && at != null && rail) {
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
      blockedLegs: dependencies.filter(row => effective.includes(row.facility)), options, timetable, railStatus,
      assistance: mbta ? MBTA_ASSISTANCE : null
    }
  };
}
