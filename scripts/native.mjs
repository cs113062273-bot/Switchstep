import { Database } from '@relate/relate';
import { HYBRID, ingestAlerts, ingestCatalog, ingestStation, ingestTimetable, setupGraph } from '../src/graph.js';

export function nativeGraph(path = ':memory:', readOnly = false) {
  process.env.RELATE_PREVIEW = [...new Set([...(process.env.RELATE_PREVIEW || '').split(',').filter(Boolean), HYBRID])].join(',');
  const db = Database.open(path, { readOnly });
  const connection = db.connect();
  return { db, connection, query: (statement, params) => connection.query(statement, params).rows };
}

export function seedGraph(graph, snapshot, archive, timetable) {
  const { connection, query } = graph;
  setupGraph(query);
  connection.begin();
  try {
    query('CREATE (s:DataSource) SET s = $source', { source: snapshot.source });
    ingestCatalog(query, snapshot.stations);
    for (const station of snapshot.stations) ingestStation(query, station);
    if (archive) {
      query('CREATE (a:AlertSource) SET a = $source', { source: archive.source });
      ingestAlerts(query, archive.notices);
    }
    if (timetable) ingestTimetable(query, timetable);
    connection.commit();
  } catch (error) {
    connection.rollback();
    throw error;
  }
}
