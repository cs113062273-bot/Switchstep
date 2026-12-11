const DIMENSIONS = 128;
const BATCH = 180;
export const HYBRID = 'hybrid-search';

const SCHEMA = [
  'CREATE INDEX IF NOT EXISTS FOR (s:Station) ON (s.id)',
  'CREATE INDEX IF NOT EXISTS FOR (p:Point) ON (p.key)',
  'CREATE INDEX IF NOT EXISTS FOR (l:Leg) ON (l.key)',
  'CREATE INDEX IF NOT EXISTS FOR (f:Lift) ON (f.key)',
  'CREATE INDEX IF NOT EXISTS FOR (p:ServicePattern) ON (p.id)',
  'CREATE INDEX IF NOT EXISTS FOR (c:ServiceCalendar) ON (c.id)',
  'CREATE FULLTEXT INDEX waypointText IF NOT EXISTS FOR (w:Waypoint) ON EACH [w.text]',
  'CREATE VECTOR INDEX waypointVector IF NOT EXISTS FOR (w:Waypoint) ON w.embedding OPTIONS {indexConfig: {`vector.dimensions`: 128, `vector.similarity_function`: "cosine"}}'
];

export const topologyCypher = `
MATCH (s:Station {id: $station})-[:HAS_POINT]->(a:Point)
MATCH (a)-[:DEPARTS]->(e:Leg)-[:ARRIVES]->(b:Point)
OPTIONAL MATCH (e)-[:NEEDS]->(f:Lift)
RETURN e.id AS id, a.id AS from, b.id AS to, e.mode AS mode,
       CASE WHEN e.meters > 0 THEN toInteger(ceil(toFloat(e.meters) / $pace)) ELSE e.seconds END AS seconds,
       e.timingBasis AS timingBasis, e.text AS text, e.sign AS sign, e.slope AS slope,
       f.id AS facility, coalesce(f.id IN $closed, false) AS closed
ORDER BY id
`;

export const dependenceCypher = `
MATCH (s:Station {id: $station})-[:HAS_LIFT]->(f:Lift)
MATCH (f)<-[:NEEDS]-(e:Leg)
MATCH (a:Point)-[:DEPARTS]->(e)-[:ARRIVES]->(b:Point)
RETURN f.id AS facility, f.name AS lift, e.id AS leg, a.id AS from, b.id AS to
ORDER BY facility, leg
`;

const searchCypher = `
MATCH (w:Waypoint)
SEARCH w IN (
  COMBINE (
    VECTOR INDEX waypointVector FOR $embedding LIMIT 30 WEIGHT 0.75,
    FULLTEXT INDEX waypointText FOR $text LIMIT 30 WEIGHT 1.25
  ) USING WRRF WITH CONSTANT 10 LIMIT 30
) SCORE AS score
RETURN w.station AS station, w.point AS point, w.title AS title, w.kind AS kind, score
ORDER BY score DESC
`;

const lexicalSearchCypher = `
MATCH (w:Waypoint)
SEARCH w IN (FULLTEXT INDEX waypointText FOR $text LIMIT 30) SCORE AS score
RETURN w.station AS station, w.point AS point, w.title AS title, w.kind AS kind, score
ORDER BY score DESC
`;

function normalized(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function embedding(value) {
  const vector = Array(DIMENSIONS).fill(0);
  for (const term of normalized(value).split(' ').filter(Boolean)) {
    const text = `^${term}$`;
    for (let i = 0; i < text.length - 1; i++) {
      for (let size = 2; size <= 3 && i + size <= text.length; size++) {
        let hash = 2166136261;
        for (let j = i; j < i + size; j++) hash = Math.imul(hash ^ text.charCodeAt(j), 16777619);
        vector[hash & (DIMENSIONS - 1)] += hash & DIMENSIONS ? 1 : -1;
      }
    }
  }
  return vector;
}

function bulk(query, statement, rows) {
  for (const [batchStatement, params] of splitBatches(statement, rows)) query(batchStatement, params);
}

export function setupGraph(query) {
  for (const statement of SCHEMA) query(statement);
}

function waypoint(station, point = null) {
  const title = point ? point.name : station.name;
  const text = point ? `${point.name} ${point.level} ${point.kind} ${point.kind === 'Entrance' ? 'street exit' : 'track train'} ${station.name}` : station.name;
  return { station: station.id, point: point?.id || '', title, text, kind: point?.kind || 'Station', embedding: embedding(text) };
}

export function ingestCatalog(query, stations) {
  bulk(query, 'UNWIND $rows AS x CREATE (:Station {id:x.id, name:x.name, url:x.url, pointCount:x.pointCount, liftCount:x.liftCount})', stations.map(
    ({ id, name, url, points, lifts }) => ({ id, name, url, pointCount: points.length, liftCount: lifts.length })
  ));
  bulk(query, 'UNWIND $rows AS x CREATE (w:Waypoint) SET w = x', stations.flatMap(station => [
    waypoint(station), ...station.points.filter(point => point.accessible && ['Platform', 'Entrance'].includes(point.kind)).map(point => waypoint(station, point))
  ]));
}

export function ingestStation(query, station) {
  const key = id => `${station.id}/${id}`;
  bulk(query, `
    MATCH (s:Station {id: $rows[0].station})
    UNWIND $rows AS x
    CREATE (s)-[:HAS_POINT]->(p:Point)
    SET p = x.point`, station.points.map(point => ({ station: station.id, point: { ...point, key: key(point.id) } })));
  bulk(query, `
    MATCH (s:Station {id: $rows[0].station})
    UNWIND $rows AS x
    CREATE (s)-[:HAS_LIFT]->(f:Lift)
    SET f = x.lift`, station.lifts.map(lift => ({ station: station.id, lift: { ...lift, key: key(lift.id) } })));
  bulk(query, `
    UNWIND $rows AS x
    MATCH (a:Point {key: x.from}), (b:Point {key: x.to})
    CREATE (a)-[:DEPARTS]->(e:Leg)-[:ARRIVES]->(b)
    SET e = x.leg`, station.edges.map(({ from, to, facility, ...leg }) => ({ from: key(from), to: key(to), leg: { ...leg, key: key(leg.id) } })));
  bulk(query, `
    UNWIND $rows AS x
    MATCH (e:Leg {key: x.edge}), (f:Lift {key: x.lift})
    CREATE (e)-[:NEEDS]->(f)`, station.edges.filter(edge => edge.facility).map(edge => ({ edge: key(edge.id), lift: key(edge.facility) })));
  bulk(query, `
    UNWIND $rows AS x
    MATCH (s:Station {id:x.station})
    CREATE (s)-[:EXCLUDES_PATHWAY]->(f:PathwayFinding)
    SET f = x.finding`, (station.findings || []).map(finding => ({ station: station.id, finding })));
}

export function ingestAlerts(query, alerts) {
  bulk(query, `
    UNWIND $rows AS x
    MATCH (:Station {id:x.station})-[:HAS_LIFT]->(f:Lift {id:x.lift})
    CREATE (notice:LiftNotice)-[:CLOSES]->(f)
    SET notice = x`, alerts.map(alert => ({
      ...alert, citedLifts: [...new Set([...String(alert.guidance || '').matchAll(/\belevators?\s*#?\s*(\d{2,})\b/gi)].map(match => match[1]))]
    })));
}

export function advisoryConflicts(query, station, entry) {
  return query(`
    MATCH (s:Station {id:$station})-[:HAS_LIFT]->(:Lift)<-[:CLOSES]-(n:LiftNotice {entry:$entry})
    MATCH (s)-[:EXCLUDES_PATHWAY]->(f:PathwayFinding)
    WHERE f.facility IN n.citedLifts
    RETURN properties(f) AS finding ORDER BY f.facility, f.pathway
  `, { station, entry }).map(row => row.finding);
}

export function resolveAlertSnapshot(query, station, notices) {
  return query(`
    MATCH (:Station {id:$station})-[:HAS_LIFT]->(f:Lift)
    UNWIND $notices AS n
    WITH f,n WHERE f.id = n.lift
    RETURN n.id AS id, f.id AS lift, n.title AS title, n.guidance AS guidance
    ORDER BY lift, id
  `, { station, notices });
}

export function stationAlerts(query, station) {
  return query(`MATCH (:Station {id:$station})-[:HAS_LIFT]->(f:Lift)<-[:CLOSES]-(notice:LiftNotice)
    RETURN notice.entry AS entry, notice.id AS id, f.id AS lift, notice.title AS title,
           notice.start AS start, notice.end AS end, notice.basis AS basis, notice.guidance AS guidance
    ORDER BY start DESC, id`, { station });
}

export function ingestTimetable(query, timetable) {
  for (const [statement, params] of timetableBatches(timetable)) query(statement, params);
}

function* splitBatches(statement, rows) {
  for (let offset = 0; offset < rows.length; offset += BATCH) {
    yield [statement, { rows: rows.slice(offset, offset + BATCH) }];
  }
}

export function* timetableBatches(timetable) {
  const key = (station, point) => `${station}/${point}`;
  yield ['CREATE (t:TimetableSource {from: $from, through: $through})', { from: timetable.from, through: timetable.through }];
  yield* splitBatches('UNWIND $rows AS x CREATE (p:ServicePattern) SET p = x', timetable.patterns.map(
    ({ id, route, name, headsign }) => ({ id, route, name, headsign })));
  yield* splitBatches('UNWIND $rows AS x CREATE (c:ServiceCalendar) SET c = x', timetable.services);
  yield* splitBatches(`UNWIND $rows AS x
    MATCH (p:ServicePattern {id:x.pattern}), (stop:Point {key:x.point})
    CREATE (p)-[:CALLS_AT {position:x.position, flags:x.flags}]->(stop)`,
  timetable.patterns.flatMap(pattern => pattern.calls.map(call => ({
    pattern: pattern.id, point: key(call.station, call.point), position: call.position, flags: call.flags
  }))));
  const tables = [];
  for (const pattern of timetable.patterns) {
    const grouped = new Map();
    for (const run of pattern.runs) {
      if (!grouped.has(run.service)) grouped.set(run.service, { arr: [], dep: [] });
      const table = grouped.get(run.service);
      table.arr.push(...run.arr);
      table.dep.push(...run.dep);
    }
    for (const [service, times] of grouped) tables.push({ pattern: pattern.id, service, ...times });
  }
  yield* splitBatches(`UNWIND $rows AS x
    MATCH (p:ServicePattern {id:x.pattern}), (c:ServiceCalendar {id:x.service})
    CREATE (p)-[:DEPARTURES]->(:DepartureTable {arr:x.arr, dep:x.dep})-[:VALID_ON]->(c)`, tables);
}

const networkEdgesCypher = `MATCH (a:Point)-[:DEPARTS]->(e:Leg)-[:ARRIVES]->(b:Point)
    OPTIONAL MATCH (e)-[:NEEDS]->(f:Lift)
    WITH a,e,b,f WHERE f IS NULL OR NOT f.key IN $closed
    RETURN e.id AS id, a.id AS from, b.id AS to, e.mode AS mode, f.id AS facility, f.key AS liftKey,
    CASE WHEN e.meters > 0 THEN toInteger(ceil(toFloat(e.meters) / $pace)) ELSE e.seconds END AS seconds,
    e.sign AS sign`;

// With `at`, closures are fixed to the notices in effect at that instant. With
// `at = null` every pathway is returned with its lift key, and the archived
// notice windows are returned so a replay can evaluate status at each check.
export function networkData(query, date, previous, at, station, closed, pace, requireSchedule = true) {
  const coverage = query('MATCH (t:TimetableSource) RETURN t.from AS from, t.through AS through')[0];
  if (requireSchedule && (!coverage?.from || !coverage?.through || date < coverage.from || date > coverage.through)) {
    const error = new Error(`SCHEDULE_UNAVAILABLE: ${date} is outside the bundled timetable${coverage?.from && coverage?.through ? ` (${coverage.from} to ${coverage.through})` : ' or its coverage is unknown'}. No conclusion about route availability can be made.`);
    error.code = 'SCHEDULE_UNAVAILABLE';
    throw error;
  }
  const timeVarying = at == null;
  const effective = timeVarying ? [] : query(`MATCH (s:Station)-[:HAS_LIFT]->(f:Lift)<-[:CLOSES]-(n:LiftNotice)
    WHERE s.id <> $station AND n.start <= $at AND $at < n.end
    RETURN DISTINCT f.key AS key`, { at, station }).map(row => row.key);
  const edges = query(networkEdgesCypher, { closed: effective.concat(closed.map(id => id.includes('/') ? id : `${station}/${id}`)), pace });
  const notices = timeVarying ? query(`MATCH (f:Lift)<-[:CLOSES]-(n:LiftNotice)
    RETURN f.key AS key, n.id AS id, n.start AS start, n.end AS end ORDER BY start, key`) : undefined;
  const points = query(`MATCH (s:Station)-[:HAS_POINT]->(p:Point)
    RETURN p.id AS id, p.name AS name, p.kind AS kind, p.accessible AS accessible, s.id AS station, s.name AS stationName`);
  const patterns = query(`MATCH (p:ServicePattern)-[call:CALLS_AT]->(stop:Point)
    RETURN p.id AS pattern, p.name AS name, p.headsign AS headsign, p.route AS route, stop.id AS point, call.position AS position,
    call.flags AS flags ORDER BY pattern, position`);
  const next = new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const active = query(`MATCH (p:ServicePattern)-[:DEPARTURES]->(t:DepartureTable)-[:VALID_ON]->(c:ServiceCalendar)
    WHERE $date IN c.dates OR $previous IN c.dates OR $next IN c.dates
    RETURN p.id AS pattern, t.arr AS arrival, t.dep AS departure,
    $date IN c.dates AS today, $previous IN c.dates AS yesterday, $next IN c.dates AS tomorrow`, { date, previous, next })
    .flatMap(({ today, yesterday, tomorrow, ...row }) => [
      ...(today ? [{ ...row, offset: 0 }] : []),
      ...(yesterday ? [{ ...row, offset: -86400 }] : []),
      ...(tomorrow ? [{ ...row, offset: 86400 }] : [])
    ]);
  return { edges, points, patterns, active, coverage, ...(notices ? { notices } : {}) };
}

export function archivedScenario(query, station, entry) {
  const selected = stationAlerts(query, station).find(notice => notice.entry === entry);
  if (!selected) throw new Error('This archived alert is absent from the station graph.');
  const rows = query(`MATCH (:Station {id:$station})-[:HAS_LIFT]->(f:Lift)<-[:CLOSES]-(notice:LiftNotice)
    WHERE notice.start <= $at AND $at < notice.end
    RETURN DISTINCT f.id AS id ORDER BY id`, { station, at: selected.start });
  return { selected: { ...selected, conflicts: advisoryConflicts(query, station, entry) }, closed: rows.map(row => row.id) };
}

export function stationList(query) {
  return query('MATCH (s:Station) RETURN s.id AS id, s.name AS name, s.liftCount AS lifts ORDER BY name');
}

export function getStation(query, station, closed = [], pace = 0.9) {
  const params = { station };
  const header = query('MATCH (s:Station {id: $station}) RETURN s.id AS id, s.name AS name, s.url AS url', params)[0];
  if (!header) throw new Error(`Unknown station: ${station}`);
  const points = query(`MATCH (:Station {id: $station})-[:HAS_POINT]->(p:Point)
    RETURN p.id AS id, p.name AS name, p.kind AS kind, p.level AS level, p.floor AS floor,
           p.lat AS lat, p.lon AS lon, p.accessible AS accessible ORDER BY name, id`, params);
  const lifts = query(`MATCH (:Station {id: $station})-[:HAS_LIFT]->(f:Lift)
    RETURN f.id AS id, f.name AS name, f.detail AS detail, f.inferred AS inferred, f.url AS url ORDER BY id`, params);
  const edges = query(topologyCypher, { ...params, closed, pace });
  return { ...header, points, lifts, edges };
}

export function searchWaypoints(query, term, { lexical = false } = {}) {
  const clean = normalized(term);
  if (clean.length < 2) return [];
  return query(lexical ? lexicalSearchCypher : searchCypher, { embedding: embedding(clean), text: clean }).slice(0, 9);
}
