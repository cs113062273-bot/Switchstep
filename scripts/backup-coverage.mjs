// How many single-elevator failures on entrance-to-platform journeys get a
// step-free backup (planned with the outage known) and how many do not.
// node scripts/backup-coverage.mjs
import { readFileSync } from 'node:fs';
import { analyze, backupRoute, endpoints } from '../src/routing.js';
const { stations } = JSON.parse(readFileSync(new URL('../public/data/mbta.json', import.meta.url), 'utf8'));
let cases = 0, withBackup = 0; const st = new Set(), stAll = new Set();
for (const s of stations.filter(s => s.lifts.length)) {
  const pts = endpoints(s);
  for (const a of pts.filter(p => p.kind === 'Entrance')) for (const b of pts.filter(p => p.kind === 'Platform')) {
    let r; try { r = analyze(s, a.id, b.id); } catch { continue; }
    if (!r.fastest) continue;
    for (const f of new Set(r.fastest.edges.map(e => e.facility).filter(Boolean))) {
      cases++; stAll.add(s.id);
      if (backupRoute(r, { facility: f })) { withBackup++; st.add(s.id); }
    }
  }
}
console.log({ cases, withBackup, stationsWithBackup: st.size, stations: stAll.size });
