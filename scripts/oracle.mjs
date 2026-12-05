// Independent reference implementation used only for verification.
// It reads the raw station JSON directly, never queries Relate and shares no
// code with src/routing.js, so agreement checks both the Cypher projection
// and the production algorithms.

export function rawEdges(station, closed = [], pace = 0.9) {
  const shut = new Set(closed);
  return station.edges.map(edge => ({
    id: edge.id, from: edge.from, to: edge.to, facility: edge.facility || null,
    seconds: edge.meters > 0 ? Math.ceil(edge.meters / pace) : edge.seconds,
    closed: !!edge.facility && shut.has(edge.facility)
  }));
}

export function places(station) {
  return station.points.filter(point => point.accessible && (point.kind === 'Entrance' || point.kind === 'Platform'));
}

class Heap {
  constructor() { this.items = []; }
  get size() { return this.items.length; }
  push(item) {
    const a = this.items;
    a.push(item);
    for (let i = a.length - 1; i > 0;) {
      const parent = (i - 1) >> 1;
      if (a[parent][0] <= a[i][0]) break;
      [a[parent], a[i]] = [a[i], a[parent]];
      i = parent;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

function index(edges, key) {
  const map = new Map();
  for (const edge of edges) {
    if (!map.has(edge[key])) map.set(edge[key], []);
    map.get(edge[key]).push(edge);
  }
  return map;
}

/** Distances from `source` (or to `source` when reverse) over usable edges. */
export function distances(edges, source, { reverse = false, skip = () => false } = {}) {
  const usable = edges.filter(edge => !edge.closed && !skip(edge));
  const links = index(usable, reverse ? 'to' : 'from');
  const dist = new Map([[source, 0]]);
  const heap = new Heap();
  heap.push([0, source]);
  while (heap.size) {
    const [d, node] = heap.pop();
    if (d > dist.get(node)) continue;
    for (const edge of links.get(node) || []) {
      const next = reverse ? edge.from : edge.to;
      const nd = d + edge.seconds;
      if (nd < (dist.get(next) ?? Infinity)) {
        dist.set(next, nd);
        heap.push([nd, next]);
      }
    }
  }
  return dist;
}

export function fastestSeconds(edges, from, to, skip) {
  return distances(edges, from, { skip }).get(to) ?? null;
}

/** Worst completion time of a fixed path when any one traversed lift may fail on arrival. */
export function pathWorst(edges, path, to) {
  const backup = new Map();
  let prefix = 0;
  let worst = path.reduce((sum, edge) => sum + edge.seconds, 0);
  for (const edge of path) {
    if (edge.facility) {
      if (!backup.has(edge.facility)) {
        backup.set(edge.facility, distances(edges, to, { reverse: true, skip: e => e.facility === edge.facility }));
      }
      const rest = backup.get(edge.facility).get(edge.from);
      if (rest === undefined) return Infinity;
      worst = Math.max(worst, prefix + rest);
    }
    prefix += edge.seconds;
  }
  return worst;
}

/**
 * Exact minimax by enumeration: every simple path from `from` to `to` whose
 * normal time is within `extra` seconds of the fastest, scored by pathWorst.
 * Returns { best, paths } with best = null when no candidate survives every failure.
 */
export function enumeratedMinimax(edges, from, to, extra, limit = 200000) {
  const fastest = fastestSeconds(edges, from, to);
  if (fastest === null) return { fastest: null, best: null, paths: 0 };
  const ceiling = fastest + extra;
  const toTarget = distances(edges, to, { reverse: true });
  const links = index(edges.filter(edge => !edge.closed), 'from');
  let best = Infinity;
  let paths = 0;
  const stack = [];
  const seen = new Set([from]);
  const walk = (node, elapsed) => {
    if (paths > limit) throw new Error(`Enumeration limit exceeded for ${from} → ${to}`);
    if (node === to) {
      paths++;
      best = Math.min(best, pathWorst(edges, stack, to));
      return;
    }
    for (const edge of links.get(node) || []) {
      if (seen.has(edge.to)) continue;
      const remaining = toTarget.get(edge.to);
      if (remaining === undefined || elapsed + edge.seconds + remaining > ceiling) continue;
      seen.add(edge.to);
      stack.push(edge);
      walk(edge.to, elapsed + edge.seconds);
      stack.pop();
      seen.delete(edge.to);
    }
  };
  walk(from, 0);
  return { fastest, best: best === Infinity ? null : best, paths };
}

function* subsets(items, size, start = 0, chosen = []) {
  if (chosen.length === size) { yield chosen; return; }
  for (let i = start; i < items.length; i++) yield* subsets(items, size, i + 1, [...chosen, items[i]]);
}

/** Smallest set of closed lifts whose reopening restores the journey, then the fastest such route. */
export function exhaustiveRestoration(station, closed, from, to, pace = 0.9) {
  for (let size = 1; size <= closed.length; size++) {
    let seconds = Infinity;
    for (const reopen of subsets(closed, size)) {
      const keep = closed.filter(id => !reopen.includes(id));
      const value = fastestSeconds(rawEdges(station, keep, pace), from, to);
      if (value !== null) seconds = Math.min(seconds, value);
    }
    if (seconds !== Infinity) return { size, seconds };
  }
  return null;
}

/** Directed endpoint pairs connected over open edges. */
export function connectedPairs(edges, endpoints) {
  const pairs = new Set();
  for (const origin of endpoints) {
    const reach = distances(edges, origin.id);
    for (const target of endpoints) if (target.id !== origin.id && reach.has(target.id)) pairs.add(`${origin.id}>${target.id}`);
  }
  return pairs;
}
