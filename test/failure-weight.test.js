import assert from 'node:assert/strict';
import test from 'node:test';
import { failureExposure } from '../src/failure-weight.js';

test('a route with no elevator cannot be cut by a failure', () => {
  assert.deepEqual(failureExposure({ seconds: 300, attempts: [] }), { expected: 300, disconnectShare: 0, mostLikely: null, lifts: 0 });
});

test('the average after a failure weights each elevator by its notices plus one', () => {
  const route = { seconds: 120, attempts: [
    { facility: 'A', seconds: 100 },
    { facility: 'B', seconds: 200 }
  ] };
  const result = failureExposure(route, { A: 9, B: 0 });
  // (10 × 100 + 1 × 200) / 11 = 109.09
  assert.equal(result.expected, 109);
  assert.equal(result.disconnectShare, 0);
  assert.deepEqual(result.mostLikely, { lift: 'A', alerts: 9 });
  assert.equal(result.lifts, 2);
});

test('a failure with no backup is reported as a share, not averaged into the time', () => {
  const route = { seconds: 120, attempts: [
    { facility: 'A', seconds: null },
    { facility: 'B', seconds: 200 }
  ] };
  const result = failureExposure(route, { A: 9, B: 0 });
  assert.equal(result.expected, 200, 'only the failure with a backup has a time');
  assert.equal(Math.round(result.disconnectShare * 100), 91);
});

test('a lift used at several points is weighted once across them', () => {
  const route = { seconds: 120, attempts: [
    { facility: 'A', seconds: 100 },
    { facility: 'A', seconds: 300 },
    { facility: 'B', seconds: 200 }
  ] };
  // Weights: A has 10 split over two points (5 each), B has 1. (5·100 + 5·300 + 1·200) / 11
  assert.equal(failureExposure(route, { A: 9 }).expected, 200);
});
