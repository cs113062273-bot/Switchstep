// Which closed lifts to repair first across the network.
//
// The measure is station-local: a platform counts as served when a street
// entrance of its own station reaches it on step-free walks, and it reaches a
// street entrance again. A platform reached only by riding a train from another
// station is not counted: that is a connection, not a step-free way in and out of
// this station. Scheduled rides are therefore not used here. Repairs can only add
// served platforms, so the count is an upper bound on what reopening can restore;
// the time-dependent planner (network-journey.js) checks the chosen repairs.
//
// The search is exact over subsets of up to `budget` lifts. Only when the number
// of subsets exceeds the limit does it fall back to a greedy choice, and the
// result then says so (`plan.method`).
//
// Input is the network with every lift open (networkAt(query, at, [])). Closed
// lifts are applied here as a filter on walks, so one build serves every choice.

const adjacencyCache = new WeakMap();

// Walks inside each station, tagged with the lift they need (null if none).
function adjacency(network) {
  if (adjacencyCache.has(network)) return adjacencyCache.get(network);
  const map = new Map();
  const add = (from, step) => { if (!map.has(from)) map.set(from, []); map.get(from).push(step); };
  const stationOf = id => network.points.get(id)?.station;
  for (const [from, walks] of network.walks) {
    for (const walk of walks) {
      if (stationOf(from) === stationOf(walk.to)) add(from, { to: walk.to, lift: walk.liftKey || null });
    }
  }
  const reverse = new Map();
  for (const [from, steps] of map) {
    for (const step of steps) {
      if (!reverse.has(step.to)) reverse.set(step.to, []);
      reverse.get(step.to).push({ to: from, lift: step.lift });
    }
  }
  const entrances = new Map();
  for (const [id, point] of network.points) {
    if (point.kind !== 'Entrance' || !point.accessible) continue;
    if (!entrances.has(point.station)) entrances.set(point.station, []);
    entrances.get(point.station).push(id);
  }
  const value = { map, reverse, entrances };
  adjacencyCache.set(network, value);
  return value;
}

function search(steps, starts, closed) {
  const seen = new Set(starts);
  const queue = [...starts];
  while (queue.length) {
    const point = queue.pop();
    for (const step of steps.get(point) || []) {
      if ((step.lift && closed.has(step.lift)) || seen.has(step.to)) continue;
      seen.add(step.to);
      queue.push(step.to);
    }
  }
  return seen;
}

/** Ids of platforms with a step-free way in and out, with `closed` lift keys shut. */
export function servedPlatformIds(network, closed) {
  const { map, reverse } = adjacency(network);
  const starts = [...network.points].filter(([, point]) => point.kind === 'Entrance' && point.accessible).map(([id]) => id);
  const inbound = search(map, starts, closed);
  const outbound = search(reverse, starts, closed);
  const served = new Set();
  for (const [id, point] of network.points) {
    if (point.kind === 'Platform' && point.accessible && inbound.has(id) && outbound.has(id)) served.add(id);
  }
  return served;
}

/** Number of platforms with a step-free way in and out, with `closed` lift keys shut. */
export function servedPlatforms(network, closed) {
  return servedPlatformIds(network, closed).size;
}

function combinations(items, size) {
  if (size === 0) return [[]];
  if (items.length < size) return [];
  const [first, ...rest] = items;
  return [...combinations(rest, size - 1).map(tail => [first, ...tail]), ...combinations(rest, size)];
}

function* limitedCombinations(items, size, start = 0, chosen = []) {
  if (!size) { yield chosen; return; }
  for (let i = start; i <= items.length - size; i++) yield* limitedCombinations(items, size - 1, i + 1, [...chosen, items[i]]);
}

/**
 * Repair order for the lifts closed now.
 * - `ranking`: each closed lift on its own, by the served platforms its reopening
 *   restores, highest first.
 * - `plan`: the best set of up to `budget` lifts to reopen together. It is
 *   exact when the number of sets is at most `exactLimit`, otherwise greedy.
 */
export function repairPlan(network, closed, { budget = 3, exactLimit = 5000 } = {}) {
  const keys = [...new Set(closed)].sort();
  const all = servedPlatforms(network, new Set());
  const current = servedPlatforms(network, new Set(keys));
  const ranking = keys.map(key => {
    const served = servedPlatforms(network, new Set(keys.filter(other => other !== key)));
    return { lift: key, served, restored: served - current };
  }).sort((a, b) => b.restored - a.restored || a.lift.localeCompare(b.lift));
  const size = Math.min(budget, keys.length);
  const count = Array.from({ length: size + 1 }, (_, k) => binomial(keys.length, k)).reduce((a, b) => a + b, 0);
  // The smallest set of lifts that reaches the best score for this budget, so
  // a plan never asks for more reopenings than it needs.
  const exact = count <= exactLimit;
  const bestFor = k => {
    let best = { set: [], served: current };
    for (const set of combinations(keys, k)) {
      const served = servedPlatforms(network, new Set(keys.filter(key => !set.includes(key))));
      if (served > best.served) best = { set, served };
    }
    return best;
  };
  let reopen = [];
  let method = 'exact';
  if (exact) {
    const top = bestFor(size);
    for (let k = 0; k <= size; k++) {
      const candidate = k === size ? top : bestFor(k);
      if (candidate.served === top.served) { reopen = candidate.set; break; }
    }
  } else {
    method = 'greedy';
    let remaining = keys.slice();
    let served = current;
    while (reopen.length < size) {
      let pick = null;
      for (const key of remaining) {
        const value = servedPlatforms(network, new Set(remaining.filter(other => other !== key)));
        if (!pick || value > pick.served) pick = { key, served: value };
      }
      if (pick.served <= served) {
        // Complementary lifts may have zero individual gain. Explore bounded
        // bundles before stopping; the result remains explicitly approximate.
        let bundle = null, examined = 0;
        for (let n = 2; n <= Math.min(size - reopen.length, remaining.length) && examined < exactLimit; n++) {
          for (const set of limitedCombinations(remaining, n)) {
            const value = servedPlatforms(network, new Set(remaining.filter(key => !set.includes(key))));
            examined++;
            if (value > served && (!bundle || value > bundle.served)) bundle = { set, served: value };
            if (examined >= exactLimit) break;
          }
        }
        if (!bundle) break;
        reopen.push(...bundle.set); served = bundle.served;
        remaining = remaining.filter(key => !bundle.set.includes(key));
      } else {
        reopen.push(pick.key); served = pick.served;
        remaining = remaining.filter(key => key !== pick.key);
      }
    }
  }
  const plan = {
    budget: size, method, reopen: reopen.slice().sort(),
    served: servedPlatforms(network, new Set(keys.filter(key => !reopen.includes(key))))
  };
  // Platforms without a step-free way in or out now, that the open network would serve.
  const nowServed = servedPlatformIds(network, new Set(keys));
  const stranded = [...servedPlatformIds(network, new Set())].filter(id => !nowServed.has(id))
    .map(id => ({ id, name: network.points.get(id)?.name, station: network.points.get(id)?.stationName, station_id: network.points.get(id)?.station }))
    .sort((a, b) => a.station.localeCompare(b.station) || a.name.localeCompare(b.name));
  return { closed: keys, allOpen: all, current, ranking, plan, stranded, restoredByPlan: plan.served - current };
}

function binomial(n, k) {
  let value = 1;
  for (let i = 1; i <= k; i++) value = value * (n - k + i) / i;
  return Math.round(value);
}
