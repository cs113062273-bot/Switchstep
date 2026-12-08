// Field reports: what a rider sees at an elevator, shared through GitHub Issues.
// The repository is the backend. A report is a public issue with the label
// `field-report`, written by the rider on GitHub (no account or token is held by
// Switchstep), and read back anonymously here. Reports are not verified by MBTA;
// they are compared with the official closures and shown as such.
export const REPORT_REPO = 'cs113062273-bot/Switchstep';
export const REPORT_LABEL = 'field-report';
export const REPORT_STATUSES = { out: 'Out of service', working: 'Working', unsure: 'Not sure' };

const TITLE = /^\[field\] Lift #(\d+): (out|working|unsure)(?: \((.*)\))?$/;

/** The GitHub page that opens a pre-filled report for the rider to submit. */
export function reportUrl({ lift, status, station = '', note = '', at = Date.now() }) {
  const clean = String(note).replace(/\s+/g, ' ').trim().slice(0, 300);
  const title = `[field] Lift #${lift}: ${status}${station ? ` (${station})` : ''}`;
  const body = [
    `Lift: #${lift}`,
    `Station: ${station || 'not given'}`,
    `Status seen: ${REPORT_STATUSES[status]}`,
    `Seen at: ${new Date(at).toISOString()}`,
    clean ? `Note: ${clean}` : '',
    '',
    'Reported from Switchstep, "Elevators out now". Reports are public and are not checked by MBTA.'
  ].filter((line, index, lines) => line || lines[index - 1]).join('\n');
  const params = new URLSearchParams({ labels: REPORT_LABEL, title, body });
  return `https://github.com/${REPORT_REPO}/issues/new?${params}`;
}

/** Reports from the issue list, latest per lift. Issues that do not match are ignored. */
export function parseReports(issues) {
  const latest = new Map();
  for (const issue of issues) {
    if (issue.pull_request) continue;
    const match = TITLE.exec(issue.title || '');
    if (!match) continue;
    const [, lift, status, station = ''] = match;
    const note = /^Note: (.*)$/m.exec(issue.body || '')?.[1] || '';
    const seen = /^Seen at: (.*)$/m.exec(issue.body || '')?.[1] || issue.created_at;
    const row = { lift, status, station, note, seen, number: issue.number, url: issue.html_url, created: issue.created_at };
    if (!latest.has(lift) || Date.parse(row.created) > Date.parse(latest.get(lift).created)) latest.set(lift, row);
  }
  return [...latest.values()].sort((a, b) => a.lift.localeCompare(b.lift, 'en', { numeric: true }));
}

/** Fetches the open reports. Anonymous GitHub API access: 60 requests an hour per address. */
export async function fetchReports(fetcher = fetch) {
  const url = `https://api.github.com/repos/${REPORT_REPO}/issues?labels=${REPORT_LABEL}&state=open&per_page=100`;
  const response = await fetcher(url, { headers: { accept: 'application/vnd.github+json' } });
  if (!response.ok) throw new Error(`GitHub ${response.status}`);
  return parseReports(await response.json());
}

/**
 * Each report set against the official closures in effect now (`closedLifts`,
 * a Set of lift IDs). Only a report that says "working" for a lift the official
 * feed lists as out is a contradiction.
 */
export function compareReports(reports, closedLifts) {
  return reports.map(report => {
    const official = closedLifts.has(report.lift);
    let verdict;
    if (report.status === 'unsure') verdict = 'unverified';
    else if (report.status === 'out') verdict = official ? 'confirms' : 'new';
    else verdict = official ? 'contradicts' : 'agrees';
    return { ...report, official, verdict };
  });
}
