import assert from 'node:assert/strict';
import test from 'node:test';
import { newestSnapshot } from '../src/live.js';

const snapshot = (at, data = [{ id: '1' }]) => ({ at, url: 'x', response: { data } });

test('a failed MBTA request keeps the newest captured snapshot, not the repository copy', () => {
  const best = newestSnapshot([
    { source: 'repository copy', json: snapshot(1000) },
    { source: 'deployed site', json: snapshot(5000) }
  ]);
  assert.equal(best.source, 'deployed site');
  assert.equal(best.at, 5000);
});

test('snapshots without an alert response or a capture time are ignored', () => {
  const best = newestSnapshot([
    { source: 'deployed site', json: { at: 9000, response: {} } },
    { source: 'repository copy', json: { response: { data: [] } } },
    { source: 'repository copy', json: snapshot(2000) }
  ]);
  assert.equal(best.source, 'repository copy');
  assert.equal(newestSnapshot([{ source: 'x', json: null }]), null);
});
