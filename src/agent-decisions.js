// The graph decisions behind the MCP tools an agent relies on, in one place so
// a recorded agent run can be re-run anywhere Relate runs: the native store in
// Node or the WASM worker in the browser. Inputs are resolved IDs, as each
// recorded tool result reports them.
import { getStation } from './graph.js';
import { analyze } from './routing.js';

export const DECIDED = ['plan_step_free_transfer', 'plan_after_repair', 'choose_lift_repair', 'list_essential_lifts'];

export function decide(query, tool, { station, from, to, closed = [], pace = 0.9 }) {
  const fastest = lifts => analyze(getStation(query, station, lifts, pace), from, to).fastest;
  if (tool === 'plan_step_free_transfer') {
    const route = fastest(closed);
    return { status: route ? 'REACHABLE' : 'UNREACHABLE', currentSeconds: route ? route.seconds : null };
  }
  if (tool === 'plan_after_repair') {
    const result = analyze(getStation(query, station, closed, pace), from, to);
    if (result.fastest) return { status: 'NO_REPAIR_NEEDED', reopen: [] };
    if (!result.restoration) return { status: 'NEVER_REACHABLE', reopen: [] };
    return { status: 'RESTORED_AFTER_REPAIR', reopen: result.restoration.facilities, secondsAfterReopening: result.restoration.seconds };
  }
  if (tool === 'choose_lift_repair') {
    if (fastest(closed)) return { status: 'REACHABLE', restoringLifts: [] };
    if (!fastest([])) return { status: 'NEVER_REACHABLE', restoringLifts: [] };
    return { status: 'UNREACHABLE', restoringLifts: closed.filter(id => fastest(closed.filter(other => other !== id))) };
  }
  if (tool === 'list_essential_lifts') {
    if (!fastest(closed)) return { status: 'UNREACHABLE', essentialLifts: [] };
    const lifts = getStation(query, station, [], pace).lifts.map(lift => lift.id);
    return { status: 'REACHABLE', essentialLifts: lifts.filter(id => !closed.includes(id) && !fastest([...closed, id])) };
  }
  return null;
}

// The fields of a recorded tool result that decide() reproduces.
export function recordedDecision(tool, result) {
  const keys = { plan_step_free_transfer: ['status', 'currentSeconds'], plan_after_repair: ['status', 'reopen', 'secondsAfterReopening'],
    choose_lift_repair: ['status', 'restoringLifts'], list_essential_lifts: ['status', 'essentialLifts'] }[tool];
  return keys && Object.fromEntries(keys.filter(key => key in result).map(key => [key, result[key]]));
}
