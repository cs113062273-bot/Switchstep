// A live journey through one station. The rider stands somewhere in the
// station, has walked some pathways, and knows of some elevators out of
// service. Each action (move, report an elevator out, reopen one, change the
// destination, take a fallback) returns a new state; the plan is then solved
// again from where the rider stands, never from the original start. The plan
// is the minimax route of routing.js (analyze) with the rider's position as
// origin: the route whose worst single surprise elevator failure, found on
// arrival at its landing, costs least. Elevators reported out are known
// closures. Lifts "armed" to fail stay hidden from the planner until the
// rider reaches their landing, which is how a surprise failure is rehearsed.
import { analyze, ANY_EXIT, endpoints, recoveryWalks, routeFrontier } from './routing.js';

export const LIVE_BUDGET = 120;

const clone = state => JSON.parse(JSON.stringify(state));

// Elevators already out when the journey starts (a simulated, recorded or
// live closure in the station) are known from the first step and each gets
// its own failure event, source "known".
export function startJourney({ station, from, to, budget = LIVE_BUDGET, pace = .9, choice = 'resilient', armed = [], closed = [] }) {
  const known = [...new Set(closed)];
  const state = {
    station, origin: from, to, position: from, elapsed: 0, walked: [], closed: known,
    armed: armed.filter(id => !known.includes(id)), choice, budget, pace,
    events: [{ seq: 0, kind: 'start', at: 0, position: from }], arrived: false, notice: null
  };
  for (const lift of known) event(state, 'fail', { lift, source: 'known', discovered: false });
  for (const lift of state.armed) event(state, 'arm', { lift });
  return state;
}

function arrivedAt(graph, state) {
  if (state.to === ANY_EXIT) {
    return state.walked.length > 0 && state.position !== state.origin &&
      endpoints(graph).some(point => point.id === state.position && point.kind === 'Entrance');
  }
  return state.position === state.to;
}

function event(state, kind, detail = {}) {
  const item = { seq: state.events.length, kind, at: state.elapsed, position: state.position, ...detail };
  state.events.push(item);
  return item;
}

/**
 * The plan from where the rider stands. `graph` is the station read from
 * Relate with the rider's known closures (getStation with state.closed).
 */
export function planFrom(graph, state) {
  if (arrivedAt(graph, state)) return { arrived: true, route: null, fastest: null, resilient: null, options: [], frontier: [] };
  let result;
  try {
    result = analyze(graph, state.position, state.to, state.budget, { anyOrigin: true });
  } catch (error) {
    return { arrived: false, route: null, fastest: null, resilient: null, options: [], frontier: [], error: error.message };
  }
  const { fastest, recommended: resilient } = result;
  const route = !fastest ? null : state.choice === 'fastest' ? fastest : resilient || fastest;
  // With no step-free route left from here, the fallbacks inside the station:
  // leave by another exit, or go back out and re-enter at another entrance.
  const options = fastest ? [] : recoveryWalks(graph, state.position, state.to).filter(option => option.kind !== 'station')
    .map(option => ({ kind: option.kind, from: option.from, to: option.to, seconds: option.route.seconds,
      leave: option.leave || null, route: option.route }));
  let frontier = [];
  if (fastest) {
    const wide = analyze(graph, state.position, state.to, 300, { anyOrigin: true });
    frontier = routeFrontier(graph, state.position, state.to, wide, { anyOrigin: true })
      .map(row => ({ seconds: row.seconds, worst: row.worst, extra: row.extra, lifts: [...new Set(row.edges.map(edge => edge.facility).filter(Boolean))] }));
  }
  return { arrived: false, route, fastest, resilient, options, frontier, restoration: result.restoration || null };
}

function walk(state, edge) {
  state.walked.push({ id: edge.id, from: edge.from, to: edge.to, seconds: edge.seconds, facility: edge.facility || null });
  state.elapsed += edge.seconds;
  state.position = edge.to;
}

function failLift(state, lift, detail) {
  if (!state.closed.includes(lift)) state.closed.push(lift);
  state.armed = state.armed.filter(id => id !== lift);
  return event(state, 'fail', { lift, ...detail });
}

// Walks the planned edges in order. An armed lift fails when the rider reaches
// its landing: movement stops there, as it would in the station.
// Walks `edges` in order. An armed elevator fails when the rider reaches its
// landing: on the way, or as `ahead`, the edge the plan takes next.
function follow(state, edges, plan, ahead = null) {
  const start = state.position;
  const begin = state.elapsed;
  let steps = 0;
  let stopped = null;
  for (const edge of edges) {
    if (edge.facility && state.armed.includes(edge.facility)) {
      stopped = edge.facility;
      break;
    }
    walk(state, edge);
    steps++;
  }
  if (!stopped && steps === edges.length && ahead?.facility && ahead.from === state.position && state.armed.includes(ahead.facility)) stopped = ahead.facility;
  if (steps) event(state, 'move', { from: start, to: state.position, seconds: state.elapsed - begin, steps });
  if (stopped) failLift(state, stopped, { discovered: true, planned: (plan.route?.edges || []).map(edge => edge.id) });
  return !stopped;
}

function shortestWalk(graph, from, to) {
  const forward = new Map();
  for (const edge of graph.edges) {
    if (edge.closed) continue;
    if (!forward.has(edge.from)) forward.set(edge.from, []);
    forward.get(edge.from).push(edge);
  }
  const distance = new Map([[from, 0]]);
  const previous = new Map();
  const open = new Set([from]);
  while (open.size) {
    let here;
    for (const node of open) if (here === undefined || distance.get(node) < distance.get(here)) here = node;
    open.delete(here);
    if (here === to) break;
    for (const edge of forward.get(here) || []) {
      const time = distance.get(here) + edge.seconds;
      if (time >= (distance.get(edge.to) ?? Infinity)) continue;
      distance.set(edge.to, time);
      previous.set(edge.to, edge);
      open.add(edge.to);
    }
  }
  if (!distance.has(to)) return null;
  const edges = [];
  for (let at = to; previous.has(at); at = previous.get(at).from) edges.unshift(previous.get(at));
  return edges;
}

/**
 * Applies one action. `graph` is the station with the rider's current known
 * closures and `plan` the plan from planFrom for the current state.
 */
export function applyAction(graph, state, plan, action) {
  const next = clone(state);
  next.notice = null;
  const route = plan.route?.edges || [];
  switch (action.type) {
    case 'start':
      return startJourney({ station: state.station, from: action.from ?? state.origin, to: action.to ?? state.to,
        budget: state.budget, pace: state.pace, choice: state.choice, armed: action.armed || [], closed: action.closed || [] });
    case 'step':
      follow(next, route.slice(0, 1), plan, route[1]);
      break;
    case 'lift': {
      // To the landing of the next elevator; at a landing, ride it and go on to the next one.
      const first = route.findIndex(edge => edge.facility);
      const after = first === 0 ? route.findIndex((edge, index) => index > 0 && edge.facility) : -1;
      const count = first === -1 ? route.length : first > 0 ? first : after === -1 ? route.length : after;
      follow(next, route.slice(0, count), plan, route[count]);
      break;
    }
    case 'finish':
      follow(next, route, plan);
      break;
    case 'move': {
      // Walking only follows step-free pathways that are open. A place with
      // no such way from here is refused, never reached by a jump.
      if (action.point === next.position) break;
      const ahead = route.findIndex(edge => edge.to === action.point);
      if (ahead >= 0) { follow(next, route.slice(0, ahead + 1), plan, route[ahead + 1]); break; }
      const edges = shortestWalk(graph, next.position, action.point);
      if (edges?.length) follow(next, edges, plan);
      else next.notice = { kind: 'unreachable', point: action.point };
      break;
    }
    case 'relocate':
      // A position correction, stated by the rider: nothing is walked and no
      // time passes. It is recorded as such, apart from moves.
      if (action.point !== next.position && graph.points.some(point => point.id === action.point)) {
        event(next, 'relocate', { from: next.position, to: action.point });
        next.position = action.point;
      }
      break;
    case 'back': {
      const last = next.walked.pop();
      if (!last) break;
      next.elapsed -= last.seconds;
      next.position = last.from;
      event(next, 'back', { from: last.to, to: last.from, seconds: last.seconds });
      break;
    }
    case 'fail':
      if (!next.closed.includes(action.lift)) failLift(next, action.lift, { discovered: false, planned: route.map(edge => edge.id) });
      break;
    case 'arm':
      // Already standing at its landing: the rider finds it out now.
      if (route[0]?.facility === action.lift && route[0].from === next.position) {
        if (!next.closed.includes(action.lift)) failLift(next, action.lift, { discovered: true, planned: route.map(edge => edge.id) });
        break;
      }
      if (!next.armed.includes(action.lift) && !next.closed.includes(action.lift)) next.armed.push(action.lift);
      event(next, 'arm', { lift: action.lift });
      break;
    case 'reopen': {
      if (!next.closed.includes(action.lift) && !next.armed.includes(action.lift)) break;
      const cause = [...next.events].reverse().find(item => item.kind === 'fail' && item.lift === action.lift);
      next.closed = next.closed.filter(id => id !== action.lift);
      next.armed = next.armed.filter(id => id !== action.lift);
      event(next, 'reopen', { lift: action.lift, resolves: cause?.seq ?? null });
      break;
    }
    case 'retarget':
      next.to = action.to;
      event(next, 'retarget', { to: action.to });
      break;
    case 'choose':
      next.choice = action.choice === 'fastest' ? 'fastest' : 'resilient';
      event(next, 'choose', { choice: next.choice });
      break;
    case 'fallback': {
      const option = plan.options?.[action.index];
      if (!option) throw new Error('That fallback is no longer available from here.');
      if (option.kind === 'exit') {
        next.to = option.to;
        event(next, 'retarget', { to: option.to, fallback: 'exit' });
      } else {
        // Out to the street first. An elevator that fails on the way out stops
        // the rider there, and the plan is solved again from that landing.
        const out = option.leave ? follow(next, option.leave.edges, plan) : true;
        if (!out) break;
        // The street between two doorways is not mapped.
        event(next, 'street', { from: next.position, to: option.from });
        next.position = option.from;
      }
      break;
    }
    default:
      throw new Error(`Unknown journey action: ${action.type}`);
  }
  return next;
}

export function finishState(graph, state) {
  const done = arrivedAt(graph, state);
  if (done && !state.arrived) event(state, 'arrive', { position: state.position });
  state.arrived = done;
  return state;
}

// Record both plans at the event's actual landing, using the knowledge just
// before and just after the action. Shared by browser and MCP journeys.
export function annotateJourneyEvents(read, previous, next, plan) {
  for (const item of next.events.slice(previous ? previous.events.length : 0)) {
    if (!['fail', 'reopen', 'retarget', 'choose'].includes(item.kind)) continue;
    const known = { ...next, closed: previous?.closed || [], to: item.kind === 'retarget' && previous ? previous.to : next.to,
      choice: item.kind === 'choose' && previous ? previous.choice : next.choice };
    const before = planFrom(read(known), known);
    Object.assign(item, { remainingBefore: before.route?.seconds ?? null, worstBefore: before.route?.worst ?? null,
      remainingAfter: plan.route?.seconds ?? null, worstAfter: plan.route?.worst ?? null });
  }
}
