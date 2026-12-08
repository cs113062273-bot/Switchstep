import assert from 'node:assert/strict';
import test from 'node:test';
import { compareReports, parseReports, reportUrl, REPORT_REPO } from '../src/field-reports.js';

const issue = (number, title, body = '', created = '2026-12-08T10:00:00Z', extra = {}) => ({
  number, title, body, created_at: created, html_url: `https://github.com/${REPORT_REPO}/issues/${number}`, ...extra
});

test('the report link carries the lift, status and note, and omits the note when empty', () => {
  const url = new URL(reportUrl({ lift: '903', status: 'working', station: 'Haymarket', note: '  Door\nopen  ', at: Date.parse('2026-12-08T15:00:00Z') }));
  assert.equal(url.origin + url.pathname, `https://github.com/${REPORT_REPO}/issues/new`);
  assert.equal(url.searchParams.get('labels'), 'field-report');
  assert.equal(url.searchParams.get('title'), '[field] Lift #903: working (Haymarket)');
  assert.match(url.searchParams.get('body'), /Status seen: Working/);
  assert.match(url.searchParams.get('body'), /Note: Door open/);
  assert.doesNotMatch(reportUrl({ lift: '1', status: 'out' }), /Note%3A/);
});

test('only the latest report per lift is kept, and other issues are ignored', () => {
  const reports = parseReports([
    issue(1, '[field] Lift #903: out (Haymarket)', 'Note: old', '2026-12-07T09:00:00Z'),
    issue(2, '[field] Lift #903: working (Haymarket)', 'Note: fixed', '2026-12-08T09:00:00Z'),
    issue(3, 'Question about the app', ''),
    issue(4, '[field] Lift #926: out', '', '2026-12-08T08:00:00Z', { pull_request: {} })
  ]);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].lift, '903');
  assert.equal(reports[0].status, 'working');
  assert.equal(reports[0].note, 'fixed');
  assert.equal(reports[0].number, 2);
});

test('each report is compared with the official closures in effect now', () => {
  const rows = compareReports([
    { lift: '903', status: 'out' }, { lift: '926', status: 'out' }, { lift: '868', status: 'working' },
    { lift: '876', status: 'working' }, { lift: '900', status: 'unsure' }
  ].map(row => ({ ...row, station: '' })), new Set(['903', '868']));
  assert.deepEqual(rows.map(row => row.verdict), ['confirms', 'new', 'contradicts', 'agrees', 'unverified']);
});
