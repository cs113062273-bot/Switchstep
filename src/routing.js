export const ANY_EXIT = '@exit';

// True when the recommended route is the fastest route itself (no outage
// applied), so views draw one line instead of two identical ones.
export const sharedRoute = (result, failure) => !failure && !!result?.fastest && !!result?.recommended &&
  result.fastest.edges.length === result.recommended.edges.length &&
  result.fastest.edges.every((edge, index) => edge.id === result.recommended.edges[index].id);

// The backup to show under an outage: the recommended route, unless it is
// the fastest route itself, which reaches the same failed elevator and adds
// nothing the detour does not, or there is none within the budget. Then the backup is the quickest route from the
// same origin that never needs the failed elevator (planned with the outage
// known), when GTFS maps one.
export const backupRoute = (result, failure) => !failure || (result?.recommended && !sharedRoute(result)) ? result?.recommended || null
  : result?.impacts?.find(item => item.id === failure.facility && !item.closed)?.route || null;

export function endpoints(station) {
  return station.points.filter(point => point.accessible && ['Entrance', 'Platform'].includes(point.kind));
}

export function alternateEntrances(station, from, to) {
  const choices = endpoints(station);
  const origin = choices.find(point => point.id === from);
  const destination = choices.find(point => point.id === to);
  if (!origin || !destination || origin.kind === destination.kind) return [];
  const active = station.edges.filter(edge => !edge.closed);
  const exits = choices.filter(point => point.kind === 'Entrance');
  const forwards = origin.kind !== 'Entrance';
  const tree = shortest(adjacency(active, forwards ? 'from' : 'to'), [forwards ? from : to], { reverse: !forwards });
  return exits.filter(exit => exit.id !== (forwards ? to : from) && tree.distance.has(exit.id)).map(exit => ({
    point: exit.id, side: forwards ? 'destination' : 'origin',
    route: forwards ? pathOf({ ...tree, current: exit.id }) : routeFromBackup(tree, exit.id)
  })).sort((a, b) => a.route.seconds - b.route.seconds || a.point.localeCompare(b.point));
}

export function stationImpact(station, { includeConnectivity = false } = {}) {
  const choices = endpoints(station);
  function reachable(edges) {
    const forward = adjacency(edges, 'from');
    const pairs = new Map();
    for (const from of choices) {
      const seen = new Set([from.id]);
      for (const current of seen) {
        for (const edge of forward.get(current) || []) seen.add(edge.to);
      }
      for (const to of choices) {
        if (to.id !== from.id && seen.has(to.id)) pairs.set(JSON.stringify([from.id, to.id]), { from: from.id, to: to.id });
      }
    }
    return pairs;
  }
  function difference(before, after) {
    const profile = { count: 0, examples: [], endpoints: [] };
    const endpoints = new Set();
    for (const [key, pair] of before) {
      if (after.has(key)) continue;
      profile.count++;
      endpoints.add(pair.from);
      endpoints.add(pair.to);
      if (profile.examples.length < 3) profile.examples.push(pair);
    }
    profile.endpoints = [...endpoints];
    return profile;
  }
  const all = reachable(station.edges);
  const active = station.edges.filter(edge => !edge.closed);
  const now = reachable(active);
  const entrances = choices.filter(point => point.kind === 'Entrance').map(point => point.id);
  const platforms = choices.filter(point => point.kind === 'Platform').map(point => point.id);
  const matrix = (pairs, from, to) => from.map(origin =>
    to.map(destination => Number(pairs.has(JSON.stringify([origin, destination])))).join(''));
  const matrices = pairs => ({
    toPlatform: matrix(pairs, entrances, platforms),
    toExit: matrix(pairs, platforms, entrances)
  });
  const connectivity = includeConnectivity && entrances.length && platforms.length
    ? { entrances, platforms, current: matrices(now) } : null;
  return {
    baseline: all.size, available: now.size, loss: difference(all, now), ...(connectivity ? { connectivity } : {}),
    lifts: station.lifts.map(lift => {
      const closed = station.edges.some(edge => edge.closed && edge.facility === lift.id);
      const changed = closed ? reachable(station.edges.filter(edge => !edge.closed || edge.facility === lift.id))
        : reachable(active.filter(edge => edge.facility !== lift.id));
      return { id: lift.id, closed, impact: closed ? difference(changed, now) : difference(now, changed),
        ...(connectivity ? { connectivity: matrices(changed) } : {}) };
    })
  };
}

// Station graphs are small. Scanning the frontier keeps tie-breaking deterministic.
function shortest(index, starts, { target, exclude, allow, reverse = false } = {}) {
  const distance = new Map(starts.map(start => [start, 0]));
  const previous = new Map();
  const frontier = new Set(starts);
  while (frontier.size) {
    let current;
    for (const node of frontier) {
      if (current === undefined || distance.get(node) < distance.get(current)) current = node;
    }
    frontier.delete(current);
    if (target?.has(current)) return { distance, previous, current };
    const elapsed = distance.get(current);
    for (const edge of index.get(current) || []) {
      if (exclude && edge.facility === exclude) continue;
      if (allow && !allow(edge, elapsed)) continue;
      const next = reverse ? edge.from : edge.to;
      const time = elapsed + edge.seconds;
      if (time >= (distance.get(next) ?? Infinity)) continue;
      distance.set(next, time);
      previous.set(next, edge);
      frontier.add(next);
    }
  }
  return { distance, previous };
}

function adjacency(edges, side) {
  const index = new Map();
  for (const edge of edges) {
    if (!index.has(edge[side])) index.set(edge[side], []);
    index.get(edge[side]).push(edge);
  }
  return index;
}

function pathOf(result) {
  if (result.current === undefined) return null;
  const edges = [];
  let current = result.current;
  while (result.previous.has(current)) {
    const edge = result.previous.get(current);
    edges.push(edge);
    current = edge.from;
  }
  return { seconds: result.distance.get(result.current), end: result.current, edges: edges.reverse() };
}

function routeFromBackup(tree, from) {
  const edges = [];
  let current = from;
  while (tree.previous.has(current)) {
    const edge = tree.previous.get(current);
    edges.push(edge);
    current = edge.to;
  }
  return { end: current, edges, seconds: tree.distance.get(from) };
}

function contingencies(path, backups) {
  let prefix = 0;
  const attempts = [];
  for (const edge of path.edges) {
    if (edge.facility) {
      const tree = backups.get(edge.facility);
      const recovery = tree.distance.has(edge.from) ? routeFromBackup(tree, edge.from) : null;
      attempts.push({ facility: edge.facility, before: edge.from, edge: edge.id, prefix,
        seconds: recovery ? prefix + recovery.seconds : null, recovery });
    }
    prefix += edge.seconds;
  }
  const reachable = attempts.filter(item => item.recovery);
  return {
    ...path, attempts,
    worst: attempts.length === reachable.length ? Math.max(path.seconds, ...reachable.map(item => item.seconds)) : null
  };
}

function restoration(station, from, target, closed) {
  if (!closed.size) return null;
  const forward = adjacency(station.edges, 'from');
  const facilityBits = new Map([...closed].map((id, index) => [id, 1n << BigInt(index)]));
  const first = { point: from, mask: 0n, seconds: 0, count: 0, previous: null };
  const queue = [first];
  const labels = new Map([[from, [first]]]);
  while (queue.length) {
    let best = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].count < queue[best].count || (queue[i].count === queue[best].count && queue[i].seconds < queue[best].seconds)) best = i;
    }
    const [state] = queue.splice(best, 1);
    if (!labels.get(state.point).includes(state)) continue;
    if (target.has(state.point)) {
      const facilities = [...facilityBits].filter(([, bit]) => state.mask & bit).map(([id]) => id);
      const edges = [];
      for (let step = state; step.previous; step = step.previous) edges.push(step.edge);
      return { facilities, seconds: state.seconds, edges: edges.reverse(), end: state.point };
    }
    for (const edge of forward.get(state.point) || []) {
      const bit = facilityBits.get(edge.facility) || 0n;
      const mask = state.mask | bit;
      const seconds = state.seconds + edge.seconds;
      const local = labels.get(edge.to) || [];
      if (local.some(label => (label.mask & mask) === label.mask && label.seconds <= seconds)) continue;
      const next = { point: edge.to, mask, seconds, count: state.count + Number(mask !== state.mask), previous: state, edge };
      labels.set(edge.to, local.filter(label => (label.mask & mask) !== mask || label.seconds < seconds).concat(next));
      queue.push(next);
    }
  }
  return null;
}

/**
 * A route is feasible at ceiling B iff every traversed lift has a backup from
 * its approach landing with prefix + backup distance <= B, and the route
 * finishes by B. An earlier arrival dominates a later one at the same
 * point, so each bound is solved by ordinary label-setting Dijkstra.
 */
export function analyze(station, from, to, maxExtra = 60, { anyOrigin = false } = {}) {
  const availableEndpoints = endpoints(station);
  const target = new Set(to === ANY_EXIT
    ? availableEndpoints.filter(point => point.kind === 'Entrance' && point.id !== from).map(point => point.id)
    : availableEndpoints.filter(point => point.id === to).map(point => point.id));
  // A rider partway through a live journey can stand on any mapped point,
  // such as an elevator landing; the station views start at an endpoint.
  const origins = anyOrigin ? station.points : availableEndpoints;
  if (!origins.some(point => point.id === from) || !target.size || target.has(from)) {
    throw new Error('Choose two different mapped places to plan a route.');
  }
  const active = station.edges.filter(edge => !edge.closed);
  const forward = adjacency(active, 'from');
  const reverse = adjacency(active, 'to');
  const allForward = adjacency(station.edges, 'from');
  const shortestPath = (index, exclude) => pathOf(shortest(index, [from], { target, exclude }));
  const quickest = shortestPath(forward);
  const closed = new Set(station.edges.filter(edge => edge.closed).map(edge => edge.facility));
  const facilities = [...new Set(active.map(edge => edge.facility).filter(Boolean))];
  const impacts = station.lifts.map(lift => {
    const next = closed.has(lift.id)
      ? pathOf(shortest(adjacency(station.edges.filter(edge => !edge.closed || edge.facility === lift.id), 'from'), [from], { target }))
      : shortestPath(forward, lift.id);
    return { id: lift.id, closed: closed.has(lift.id), beforeReachable: !!quickest, afterReachable: !!next,
      afterSeconds: next?.seconds ?? null, delta: quickest && next ? next.seconds - quickest.seconds : null,
      usedByFastest: !!quickest?.edges.some(edge => edge.facility === lift.id),
      route: !closed.has(lift.id) && next ? { ...next, attempts: [], known: true } : null };
  });
  if (!quickest) {
    const baseline = shortestPath(allForward);
    return { fastest: null, recommended: null, minimumRobust: null, baseline, impacts,
      alternateEntrances: baseline ? alternateEntrances(station, from, to) : [],
      restoration: baseline ? restoration(station, from, target, closed) : null };
  }

  const backups = new Map(facilities.map(facility => [
    facility, shortest(reverse, [...target], { exclude: facility, reverse: true })
  ]));
  const feasible = ceiling => pathOf(shortest(forward, [from], {
    target, allow(edge, elapsed) {
      return elapsed + edge.seconds <= Math.min(ceiling, quickest.seconds + maxExtra) &&
        (!edge.facility || elapsed + (backups.get(edge.facility).distance.get(edge.from) ?? Infinity) <= ceiling);
    }
  }));
  const fastest = contingencies(quickest, backups);
  if (!facilities.length || fastest.worst === fastest.seconds) {
    return { fastest, recommended: fastest, minimumRobust: fastest.worst, baseline: null, impacts };
  }
  // Any path and finite backup use at most one copy of each directed edge.
  let upper = fastest.worst ?? 2 * active.reduce((sum, edge) => sum + edge.seconds, 0);
  let lower = fastest.seconds;
  if (!feasible(upper)) return { fastest, recommended: null, minimumRobust: null, baseline: null, impacts };
  while (lower < upper) {
    const midpoint = Math.floor((lower + upper) / 2);
    if (feasible(midpoint)) upper = midpoint;
    else lower = midpoint + 1;
  }
  const recommended = contingencies(feasible(lower), backups);
  return { fastest, recommended, minimumRobust: recommended.worst, baseline: null, impacts };
}

export function routeFrontier(station, from, to, result, options) {
  if (!result.fastest) return [];
  const rows = [result.fastest];
  let current = result.recommended;
  // The earliest route at the optimal risk dominates every route at longer budgets.
  while (current && (rows[0].worst === null || current.worst < rows[0].worst)) {
    if (rows[0].seconds === current.seconds) rows.shift();
    rows.unshift(current);
    const end = current.seconds - result.fastest.seconds - 1;
    if (end < 0) break;
    current = analyze(station, from, to, end, options).recommended;
  }
  return rows.reverse().map(route => ({ ...route, extra: route.seconds - result.fastest.seconds }));
}

export function recoveryWalks(station, from, to) {
  const places = endpoints(station);
  const forward = adjacency(station.edges.filter(edge => !edge.closed), 'from');
  const tree = shortest(forward, [from]);
  const exitIds = places.filter(point => point.kind === 'Entrance' && point.id !== from).map(point => point.id);
  const targets = to === ANY_EXIT ? exitIds : [to];
  const path = id => tree.distance.has(id) ? pathOf({ ...tree, current: id }) : null;
  const exact = targets.map(path).filter(Boolean).sort((a, b) => a.seconds - b.seconds)[0];
  const options = exact ? [{ kind: 'station', route: exact, from, to: exact.end }] : [];
  const wantsExit = to === ANY_EXIT || places.some(point => point.id === to && point.kind === 'Entrance');
  if (wantsExit) {
    for (const id of exitIds) {
      if (id === exact?.end) continue;
      const route = path(id);
      if (route) options.push({ kind: 'exit', route, from, to: id, conditional: to !== ANY_EXIT });
    }
  }
  if (places.some(point => point.id === from && point.kind === 'Entrance')) {
    for (const option of alternateEntrances(station, from, to).filter(option => option.side === 'origin')) {
      options.push({ kind: 'entrance', ...option, from: option.point, to, conditional: true });
    }
  } else if (!exact && to !== ANY_EXIT && !places.some(point => point.id === from)) {
    // Stranded at a landing inside the station: walk back out by the nearest
    // reachable doorway, then re-enter at another one that still reaches the
    // destination. The street between doorways is not mapped.
    const leave = exitIds.map(path).filter(Boolean).sort((a, b) => a.seconds - b.seconds)[0];
    if (leave) {
      for (const option of alternateEntrances(station, leave.end, to).filter(option => option.side === 'origin')) {
        options.push({ kind: 'entrance', ...option, from: option.point, to, conditional: true, leave });
      }
    }
  }
  return options;
}

// The 3D model stands on GTFS positions when every elevator on a route has a
// mapped landing. Otherwise it is laid out from GTFS levels and pathway
// lengths alone and labelled as a schematic layout (station-scene.js).
export const mappedModel = (station, routes) => {
  const located = new Set(station.points.filter(point => Number.isFinite(point.lat) && Number.isFinite(point.lon)).map(point => point.id));
  return located.size >= 2 && !routes.some(route => route?.edges.some(edge => edge.facility && !located.has(edge.from) && !located.has(edge.to)));
};
export const modelAvailable = (station, routes) => routes.some(route => route?.edges.length);
