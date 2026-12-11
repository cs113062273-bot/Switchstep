// The live journey is written into the Relate graph next to the station it
// runs through:
//   (:Journey)-[:AT|STARTED_AT|HEADS_TO]->(:Point)
//   (:Journey)-[:WALKED {order}]->(:Leg), -[:PLANS {order}]->(:Leg)
//   (:Journey)-[:REPORTED]->(:JourneyEvent) for every change of knowledge, in order:
//     (:JourneyEvent:FailureEvent)-[:CLOSES]->(:Lift)
//     (:JourneyEvent:RepairEvent)-[:REOPENS]->(:Lift), (:FailureEvent)-[:RESOLVED_BY]->(:RepairEvent)
//     (:JourneyEvent:DestinationChange)-[:TO]->(:Point), (:JourneyEvent:PlanChoice)
//     each -[:AT_PLACE]->(:Point) and -[:NEXT]-> the following event,
//     with the remaining time just before and after it.
// The context graph is then read back with Cypher: the events, each elevator
// out (or the one inspected), the pathways that need it, the places they
// join, the platforms and entrances that lose some or all step-free access,
// the routes that call at those platforms, and the recorded notices.
import { ANY_EXIT, endpoints } from './routing.js';

export const JOURNEY_ID = 'live';
const CHANGES = ['fail', 'reopen', 'retarget', 'choose'];

export function writeJourney(query, state, plan, id = JOURNEY_ID) {
  const key = point => `${state.station}/${point}`;
  query(`MATCH (j:Journey {id:$id}) OPTIONAL MATCH (j)-[:REPORTED]->(e:JourneyEvent) DETACH DELETE j, e`, { id });
  query(`MATCH (p:Point {key:$position}), (o:Point {key:$origin})
    CREATE (j:Journey {id:$id, station:$station, elapsed:$elapsed, choice:$choice, arrived:$arrived})-[:AT]->(p)
    CREATE (j)-[:STARTED_AT]->(o)`, {
    id, station: state.station, elapsed: state.elapsed, choice: state.choice, arrived: state.arrived,
    position: key(state.position), origin: key(state.origin)
  });
  if (state.to !== ANY_EXIT) {
    query('MATCH (j:Journey {id:$id}), (p:Point {key:$to}) CREATE (j)-[:HEADS_TO]->(p)', { id, to: key(state.to) });
  }
  const legs = (type, edges) => edges.length && query(`UNWIND $rows AS x
    MATCH (j:Journey {id:$id}), (l:Leg {key:x.key}) CREATE (j)-[:${type} {order:x.order}]->(l)`,
  { id, rows: edges.map((edge, order) => ({ key: key(edge.id), order })) });
  legs('WALKED', state.walked);
  legs('PLANS', plan?.route?.edges || []);
  const changes = state.events.filter(item => CHANGES.includes(item.kind));
  const row = item => ({
    seq: item.seq, at: item.at, place: key(item.position), lift: item.lift ? key(item.lift) : null,
    discovered: !!item.discovered, source: item.source || 'journey', resolves: item.resolves ?? null,
    before: item.remainingBefore ?? null, after: item.remainingAfter ?? null, worstBefore: item.worstBefore ?? null, worstAfter: item.worstAfter ?? null,
    choice: item.choice || null, to: item.to && item.to !== ANY_EXIT ? key(item.to) : null
  });
  const create = (kind, statement) => {
    const rows = changes.filter(item => item.kind === kind).map(row);
    if (rows.length) query(`UNWIND $rows AS x MATCH (j:Journey {id:$id}), (p:Point {key:x.place}) ${statement}`, { id, rows });
  };
  const props = 'seq:x.seq, at:x.at, before:x.before, after:x.after, worstBefore:x.worstBefore, worstAfter:x.worstAfter';
  create('fail', `MATCH (f:Lift {key:x.lift})
    CREATE (j)-[:REPORTED]->(e:JourneyEvent:FailureEvent {${props}, kind:'fail', discovered:x.discovered, source:x.source})-[:CLOSES]->(f)
    CREATE (e)-[:AT_PLACE]->(p)`);
  create('reopen', `MATCH (f:Lift {key:x.lift})
    CREATE (j)-[:REPORTED]->(e:JourneyEvent:RepairEvent {${props}, kind:'reopen', resolves:x.resolves})-[:REOPENS]->(f)
    CREATE (e)-[:AT_PLACE]->(p)`);
  create('retarget', `CREATE (j)-[:REPORTED]->(e:JourneyEvent:DestinationChange {${props}, kind:'retarget'})
    CREATE (e)-[:AT_PLACE]->(p)
    WITH e, x MATCH (t:Point {key:coalesce(x.to, '')}) CREATE (e)-[:TO]->(t)`);
  create('choose', `CREATE (j)-[:REPORTED]->(e:JourneyEvent:PlanChoice {${props}, kind:'choose', choice:x.choice})
    CREATE (e)-[:AT_PLACE]->(p)`);
  const resolved = changes.filter(item => item.kind === 'reopen' && item.resolves != null);
  if (resolved.length) {
    query(`UNWIND $rows AS x MATCH (j:Journey {id:$id})-[:REPORTED]->(a:FailureEvent {seq:x.cause}), (j)-[:REPORTED]->(b:RepairEvent {seq:x.seq})
      CREATE (a)-[:RESOLVED_BY]->(b)`, { id, rows: resolved.map(item => ({ cause: item.resolves, seq: item.seq })) });
  }
  const pairs = changes.slice(1).map((item, index) => ({ a: changes[index].seq, b: item.seq }));
  if (pairs.length) {
    query(`UNWIND $rows AS x MATCH (j:Journey {id:$id})-[:REPORTED]->(a:JourneyEvent {seq:x.a}), (j)-[:REPORTED]->(b:JourneyEvent {seq:x.b})
      CREATE (a)-[:NEXT]->(b)`, { id, rows: pairs });
  }
}

const eventsCypher = `MATCH (j:Journey {id:$id})-[:REPORTED]->(e:JourneyEvent)
OPTIONAL MATCH (e)-[:CLOSES|REOPENS]->(f:Lift)
OPTIONAL MATCH (e)-[:RESOLVED_BY]->(r:RepairEvent)
OPTIONAL MATCH (e)-[:NEXT]->(n:JourneyEvent)
OPTIONAL MATCH (e)-[:AT_PLACE]->(p:Point)
OPTIONAL MATCH (e)-[:TO]->(t:Point)
RETURN e.seq AS seq, e.kind AS kind, e.at AS at, e.discovered AS discovered, e.source AS source, e.before AS before,
  e.after AS after, e.worstBefore AS worstBefore, e.worstAfter AS worstAfter, e.choice AS choice, f.id AS lift, f.name AS name, r.seq AS resolvedBy,
  n.seq AS next, p.id AS place, t.id AS to
ORDER BY seq`;

const chainCypher = `MATCH (s:Station {id:$station})-[:HAS_LIFT]->(f:Lift) WHERE f.id IN $lifts
MATCH (a:Point)-[:DEPARTS]->(leg:Leg)-[:NEEDS]->(f)
MATCH (leg)-[:ARRIVES]->(b:Point)
OPTIONAL MATCH (j:Journey {id:$id})-[r:WALKED|PLANS]->(leg)
RETURN f.id AS lift, f.name AS name, leg.id AS leg, a.id AS from, b.id AS to, collect(type(r)) AS uses
ORDER BY lift, leg`;

const causalCypher = `MATCH (s:Station {id:$station})-[:HAS_LIFT]->(f:Lift) WHERE f.id IN $lifts
MATCH (a:Point)-[:DEPARTS]->(leg:Leg)-[:NEEDS]->(f)
MATCH (leg)-[:ARRIVES]->(b:Point)
OPTIONAL MATCH (service:ServicePattern)-[:CALLS_AT]->(b)
OPTIONAL MATCH (j:Journey {id:$id})-[:REPORTED]->(event:JourneyEvent)-[:CLOSES]->(f)
RETURN f.id AS lift, leg.id AS leg, a.id AS from, b.id AS to,
  collect(DISTINCT service.route) AS routes, collect(DISTINCT event.seq) AS failureEvents
ORDER BY lift, leg`;

const journeyPathCypher = `MATCH (j:Journey {id:$id})-[r:WALKED|PLANS]->(leg:Leg)
MATCH (a:Point)-[:DEPARTS]->(leg)-[:ARRIVES]->(b:Point)
OPTIONAL MATCH (leg)-[:NEEDS]->(f:Lift)
RETURN leg.id AS leg, a.id AS from, b.id AS to, f.id AS lift, type(r) AS use, r.order AS sequence
ORDER BY sequence`;

const servicesCypher = `MATCH (s:Station {id:$station})-[:HAS_POINT]->(p:Point) WHERE p.id IN $points AND p.kind = 'Platform'
MATCH (sp:ServicePattern)-[:CALLS_AT]->(p)
RETURN p.id AS platform, collect(DISTINCT sp.route) AS routes ORDER BY platform`;

const servedCypher = `MATCH (s:Station {id:$station})-[:HAS_POINT]->(p:Point)<-[:CALLS_AT]-(:ServicePattern)
RETURN count(DISTINCT p) AS platforms`;

const historyCypher = `MATCH (s:Station {id:$station})-[:HAS_LIFT]->(f:Lift)<-[:CLOSES]-(n:LiftNotice) WHERE f.id IN $lifts
RETURN f.id AS lift, count(n) AS notices`;

// Step-free times between the station's entrances and platforms over the
// open pathways: for each endpoint, the endpoints that reach it and that it
// reaches, with the shortest time.
function reach(graph, open) {
  const places = endpoints(graph).map(point => point.id);
  const forward = new Map();
  for (const edge of graph.edges) {
    if (!open(edge)) continue;
    if (!forward.has(edge.from)) forward.set(edge.from, []);
    forward.get(edge.from).push(edge);
  }
  const into = new Map(places.map(id => [id, new Map()]));
  const out = new Map(places.map(id => [id, new Map()]));
  for (const from of places) {
    const distance = new Map([[from, 0]]);
    const pending = new Set([from]);
    while (pending.size) {
      let here;
      for (const node of pending) if (here === undefined || distance.get(node) < distance.get(here)) here = node;
      pending.delete(here);
      for (const edge of forward.get(here) || []) {
        const time = distance.get(here) + edge.seconds;
        if (time < (distance.get(edge.to) ?? Infinity)) { distance.set(edge.to, time); pending.add(edge.to); }
      }
    }
    for (const to of places) if (to !== from && distance.has(to)) { out.get(from).set(to, distance.get(to)); into.get(to).set(from, distance.get(to)); }
  }
  return { places, into, out };
}

/**
 * How one lift changes step-free access at each entrance and platform: with
 * the lift working against out, every other journey closure unchanged.
 * What a rider needs is a platform's way to and from the street (any
 * entrance) and an entrance's way to and from the platforms; links between
 * two platforms or two entrances do not stand in for it. An endpoint loses
 *  - everything ("cut-off"),
 *  - its street side ("no-street" at a platform, "no-platform" at an
 *    entrance; `streetIn` and `streetOut` say which directions),
 *  - every way in or out to anywhere ("no-entry", "no-exit"),
 *  - only some connections ("partial", `lost` of the `had`),
 *  - or none, but some take longer ("slower", with the
 *    largest extra `delay` and how many are `slower`).
 */
export function accessLoss(graph, lift) {
  return compareAccess(graph, edge => edge.facility === lift || !edge.closed, edge => edge.facility !== lift && !edge.closed);
}

function compareAccess(graph, beforeOpen, afterOpen) {
  const before = reach(graph, beforeOpen);
  const after = reach(graph, afterOpen);
  const kind = new Map(endpoints(graph).map(point => [point.id, point.kind]));
  const rows = [];
  for (const id of before.places) {
    const had = before.into.get(id).size + before.out.get(id).size;
    const keeps = after.into.get(id).size + after.out.get(id).size;
    if (keeps < had) {
      const other = kind.get(id) === 'Platform' ? 'Entrance' : 'Platform';
      const sideCount = (links, side) => [...links[side].get(id).keys()].filter(end => kind.get(end) === other).length;
      const streetIn = sideCount(before, 'into') > 0 && sideCount(after, 'into') === 0;
      const streetOut = sideCount(before, 'out') > 0 && sideCount(after, 'out') === 0;
      const noEntry = before.into.get(id).size > 0 && after.into.get(id).size === 0;
      const noExit = before.out.get(id).size > 0 && after.out.get(id).size === 0;
      // Do not imply that this failure removed a street connection that was
      // already missing before it. A loss of only same-kind links is partial.
      const hadStreetIn = sideCount(before, 'into') > 0;
      const hadStreetOut = sideCount(before, 'out') > 0;
      const level = noEntry && noExit ? 'cut-off' : streetIn || streetOut ? (other === 'Entrance' ? 'no-street' : 'no-platform')
        : noEntry && hadStreetIn ? 'no-entry' : noExit && hadStreetOut ? 'no-exit' : 'partial';
      rows.push({ id, kind: kind.get(id), level, streetIn, streetOut, lost: had - keeps, had });
      continue;
    }
    let delay = 0, slower = 0;
    for (const side of ['into', 'out']) {
      for (const [other, seconds] of before[side].get(id)) {
        const extra = after[side].get(id).get(other) - seconds;
        if (extra > 0) { slower++; delay = Math.max(delay, extra); }
      }
    }
    if (slower) rows.push({ id, kind: kind.get(id), level: 'slower', lost: 0, had, slower, delay });
  }
  return rows;
}

// Whether a loss leaves a place without a step-free connection it needs.
export const completeLoss = level => !!level && !['partial', 'slower'].includes(level);

// One line for a loss, as accessLoss returns it.
export function lossText(loss) {
  const both = loss.streetIn && loss.streetOut;
  const clock = seconds => `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
  switch (loss.level) {
    case 'cut-off': return 'No step-free access left';
    case 'no-street': return both ? 'No step-free route to or from the street' : loss.streetOut ? 'No step-free way out to the street' : 'No step-free way in from the street';
    case 'no-platform': return both ? 'No step-free route to or from any platform' : loss.streetOut ? 'No step-free way to the platforms' : 'No step-free way back from the platforms';
    case 'no-entry': return 'No step-free way in';
    case 'no-exit': return 'No step-free way out';
    case 'slower': return `Step-free trips up to ${clock(loss.delay)} slower`;
    default: return `${loss.lost} of ${loss.had} step-free links lost`;
  }
}

/**
 * Reads the context graph of the live journey from Relate. `graph` is the
 * station with the journey's closures; `focus` is a lift being inspected,
 * shown as what would follow if it failed too.
 */
export function contextGraph(query, graph, state, { focus = '', id = JOURNEY_ID } = {}) {
  const events = query(eventsCypher, { id });
  const journeyPath = query(journeyPathCypher, { id });
  const out = state.closed;
  const lifts = [...new Set([...out, ...(focus && !out.includes(focus) ? [focus] : [])])];
  const resolvedLifts = [...new Set(events.filter(row => row.kind === 'reopen' && !out.includes(row.lift)).map(row => row.lift))];
  const point = new Map(graph.points.map(item => [item.id, item]));
  const nodes = new Map();
  const links = [];
  const linkKeys = new Set();
  const add = (nodeId, node) => { if (!nodes.has(nodeId)) nodes.set(nodeId, { id: nodeId, ...node }); return nodes.get(nodeId); };
  const link = (from, to, type) => {
    const key = JSON.stringify([from, to, type]);
    if (!linkKeys.has(key)) { linkKeys.add(key); links.push({ from, to, type }); }
  };
  const placeNode = end => add(`place:${end}`, { type: 'place', point: end, kind: point.get(end)?.kind || '', label: point.get(end)?.name || end });
  add('journey', { type: 'journey', label: 'Your journey', elapsed: state.elapsed, position: state.position });
  for (const [type, pointId] of [['AT', state.position], ['STARTED_AT', state.origin], ['HEADS_TO', state.to]]) {
    if (point.has(pointId)) { placeNode(pointId); link('journey', `place:${pointId}`, type); }
  }
  for (const row of events) {
    add(`event:${row.seq}`, { type: 'event', kind: row.kind, seq: row.seq, at: row.at, lift: row.lift, discovered: !!row.discovered,
      source: row.source, before: row.before, after: row.after, worstBefore: row.worstBefore, worstAfter: row.worstAfter, choice: row.choice, to: row.to,
      place: row.place, resolved: row.resolvedBy != null });
    link('journey', `event:${row.seq}`, 'REPORTED');
    if (row.next != null) link(`event:${row.seq}`, `event:${row.next}`, 'NEXT');
    if (row.resolvedBy != null) link(`event:${row.seq}`, `event:${row.resolvedBy}`, 'RESOLVED_BY');
  }
  // Read the actual walked and planned legs from Relate, even before any
  // failure. In-service lifts are facts about the route, not simulated cuts.
  for (const row of journeyPath) {
    const use = row.use === 'WALKED' ? 'walked' : 'planned';
    const leg = add(`leg:${row.leg}`, { type: 'leg', leg: row.leg, from: row.from, to: row.to, use,
      label: `${point.get(row.from)?.level || point.get(row.from)?.name || row.from} → ${point.get(row.to)?.level || point.get(row.to)?.name || row.to}` });
    if (use === 'planned') leg.use = use;
    link('journey', `leg:${row.leg}`, row.use);
    for (const end of [row.from, row.to]) { placeNode(end); link(`leg:${row.leg}`, `place:${end}`, 'JOINS'); }
  }
  const pathLifts = [...new Set(journeyPath.map(row => row.lift).filter(Boolean))];
  const all = [...new Set([...lifts, ...pathLifts, ...resolvedLifts])];
  const chain = lifts.length ? query(chainCypher, { station: state.station, lifts, id }) : [];
  const causalParams = { station: state.station, lifts, id };
  const causalConnections = lifts.length ? query(causalCypher, causalParams) : [];
  // Include every affected endpoint in the context and in the model's rings.
  const losses = new Map(lifts.map(lift => {
    const rows = accessLoss(graph, lift);
    return [lift, rows];
  }));
  // Combined loss compares all currently closed lifts together against the
  // same station with those lifts working; individual losses are the gains
  // from reopening one lift while the other closures remain in force.
  const combined = out.length ? compareAccess(graph, () => true, edge => !edge.closed) : [];
  const combinedIds = new Set(combined.map(item => item.id));
  const affected = new Set([...journeyPath.flatMap(row => [row.from, row.to]), state.origin, state.to,
    ...chain.flatMap(row => [row.from, row.to]), ...combinedIds, ...[...losses.values()].flat().map(row => row.id)].filter(id => point.has(id)));
  for (const item of combined) {
    const node = placeNode(item.id);
    Object.assign(node, { loss: item.level, impactScope: 'actual', streetIn: item.streetIn, streetOut: item.streetOut,
      lost: item.lost, had: item.had, delay: item.delay || 0, slower: item.slower || 0 });
    link('journey', `place:${item.id}`, `COMBINED_${{ partial: 'NARROW', slower: 'SLOW' }[item.level] || 'CUT'}`);
  }
  const services = query(servicesCypher, { station: state.station, points: [...affected] });
  const routesKnown = query(servedCypher, { station: state.station })[0]?.platforms > 0;
  const history = new Map(query(historyCypher, { station: state.station, lifts: all }).map(row => [row.lift, row.notices]));
  const planned = new Set(state.events.filter(item => item.kind === 'fail').flatMap(item => item.planned || []));
  const facts = [];
  for (const lift of all) {
    const failure = [...events].reverse().find(row => row.kind === 'fail' && row.lift === lift);
    const repair = [...events].reverse().find(row => row.kind === 'reopen' && row.lift === lift);
    const name = chain.find(row => row.lift === lift)?.name || failure?.name || graph.lifts.find(item => item.id === lift)?.name || lift;
    const state3 = out.includes(lift) ? 'failed' : resolvedLifts.includes(lift) ? 'resolved' : lifts.includes(lift) ? 'what-if' : 'in-service';
    add(`lift:${lift}`, { type: 'lift', lift, label: /^\d+$/.test(lift) ? `#${lift}` : name, name, state: state3, notices: history.get(lift) || 0 });
    for (const row of journeyPath.filter(item => item.lift === lift)) link(`lift:${lift}`, `leg:${row.leg}`, 'NEEDS');
    for (const row of events.filter(item => item.lift === lift)) link(`event:${row.seq}`, `lift:${lift}`, row.kind === 'fail' ? 'CLOSES' : 'REOPENS');
    if (state3 === 'resolved') {
      facts.push({ lift, name, state: 'resolved', failure: failure ? { seq: failure.seq, at: failure.at } : null,
        repair: repair ? { seq: repair.seq, at: repair.at, after: repair.after } : null, notices: history.get(lift) || 0, legs: 0, cuts: [], narrows: [], slows: [], routes: [] });
      continue;
    }
    if (state3 === 'in-service') {
      const legs = journeyPath.filter(row => row.lift === lift);
      const touched = new Set(legs.flatMap(row => [row.from, row.to]));
      facts.push({ lift, name, state: 'in-service', failure: null, legs: new Set(legs.map(row => row.leg)).size,
        planned: legs.filter(row => row.use === 'PLANS').length, walked: legs.filter(row => row.use === 'WALKED').length,
        wasPlanned: 0, cuts: [], narrows: [], slows: [], routes: [...new Set(services.filter(row => touched.has(row.platform)).flatMap(row => row.routes))],
        notices: history.get(lift) || 0 });
      continue;
    }
    const legs = chain.filter(row => row.lift === lift);
    for (const row of legs) {
      const use = row.uses.includes('WALKED') ? 'walked' : row.uses.includes('PLANS') ? 'planned' : planned.has(row.leg) ? 'was-planned' : '';
      add(`leg:${row.leg}`, { type: 'leg', leg: row.leg, from: row.from, to: row.to, use,
        label: `${point.get(row.from)?.level || ''} → ${point.get(row.to)?.level || ''}`.trim() });
      link(`lift:${lift}`, `leg:${row.leg}`, 'NEEDS');
      if (use) link('journey', `leg:${row.leg}`, use === 'walked' ? 'WALKED' : use === 'planned' ? 'PLANS' : 'PLANNED_BEFORE');
      for (const end of [row.from, row.to]) { placeNode(end); link(`leg:${row.leg}`, `place:${end}`, 'JOINS'); }
    }
    const loss = losses.get(lift);
    for (const item of loss) {
      const node = placeNode(item.id);
      if (state3 !== 'failed') {
        node.whatIfLoss = item.level;
        node.whatIfLift = lift;
        if (!node.loss) node.impactScope = 'what-if';
      }
      link(`lift:${lift}`, `place:${item.id}`, `${state3 === 'failed' ? 'REPAIR_' : 'WOULD_'}${{ partial: 'NARROW', slower: 'SLOW' }[item.level] || 'CUT'}`);
    }
    const describe = item => ({ id: item.id, name: point.get(item.id)?.name || item.id, kind: point.get(item.id)?.kind || '', level: item.level,
      streetIn: !!item.streetIn, streetOut: !!item.streetOut, lost: item.lost, had: item.had, delay: item.delay || 0, slower: item.slower || 0, text: lossText(item) });
    facts.push({ lift, name, state: state3 === 'failed' ? 'out' : 'inspected',
      failure: failure ? { seq: failure.seq, at: failure.at, discovered: !!failure.discovered, source: failure.source, before: failure.before, after: failure.after } : null,
      legs: legs.length, walked: legs.filter(row => row.uses.includes('WALKED')).length, planned: legs.filter(row => row.uses.includes('PLANS')).length,
      wasPlanned: legs.filter(row => planned.has(row.leg)).length,
      cuts: loss.filter(item => completeLoss(item.level)).map(describe), narrows: loss.filter(item => item.level === 'partial').map(describe),
      slows: loss.filter(item => item.level === 'slower').map(describe), moreSlower: 0,
      notices: history.get(lift) || 0 });
  }
  for (const row of services) {
    for (const route of row.routes) {
      add(`service:${route}`, { type: 'service', label: route, route });
      link(`place:${row.platform}`, `service:${route}`, 'SERVED_BY');
    }
  }
  for (const fact of facts) {
    if (fact.state === 'in-service') continue;
    const touched = new Set([...fact.cuts, ...fact.narrows, ...(fact.slows || [])].map(item => item.id));
    fact.routes = [...new Set(services.filter(row => touched.has(row.platform)).flatMap(row => row.routes))];
  }
  const individuallyImproved = new Set(out.flatMap(lift => (losses.get(lift) || []).map(item => item.id)));
  const jointRepairImpact = combined.filter(item => !individuallyImproved.has(item.id));
  return { nodes: [...nodes.values()], links, lifts: facts, events, routesKnown,
    actualImpact: combined, jointRepairImpact, whatIfImpact: [...losses].filter(([lift]) => !out.includes(lift)).map(([lift, places]) => ({ lift, places })),
    causalEvidence: lifts.length ? { cypher: causalCypher, parameters: causalParams, rows: causalConnections } : null };
}
