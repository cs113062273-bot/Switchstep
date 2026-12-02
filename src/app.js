import '@fontsource-variable/manrope';
import './style.css';
import './spatial.css';
import { topologyCypher } from './graph.js';
import { drawProfile, timeText } from './profile.js';
import { ANY_EXIT } from './routing.js';
import { MBTA_ALERTS } from './alert-snapshot.js';
import { serviceClock } from './timetable.js';

const $ = id => document.getElementById(id);
const html = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const icons = {
  train: '<rect x="6" y="3" width="12" height="15" rx="3"/><path d="M6 10h12M9 21l2-3m4 3-2-3"/><path d="M9.5 14h.1m4.8 0h.1"/>',
  search: '<circle cx="10.8" cy="10.8" r="5.8"/><path d="m15 15 4.3 4.3"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  switch: '<path d="M4 8h15l-3-3m4 11H5l3 3"/>',
  lift: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M12 8v8m-3-5 3-3 3 3m-6 2 3 3 3-3"/>',
  upload: '<path d="M12 16V4M8 8l4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  download: '<path d="M12 4v11m-4-4 4 4 4-4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/>',
  external: '<path d="M13 5h6v6m0-6-8 8m5 0v6H5V8h6"/>',
  expand: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  link: '<path d="m10 13 4-4m-2-2 1.5-1.5a3.5 3.5 0 0 1 5 5L17 12m-5 5-1.5 1.5a3.5 3.5 0 0 1-5-5L7 12"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>'
};
const icon = name => `<svg class="ico" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
document.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); });

const exampleRoutes = [
  { label: 'South Station', station: 'place-sstat', from: 'door-sstat-bus', to: 'NEC-2287-04', closed: [], failure: 'sstat-1850' },
  { label: 'Downtown Crossing', station: 'place-dwnxg', from: '70078', to: '70021', closed: ['999'] },
  { label: 'Government Center', station: 'place-gover', from: 'door-gover-main', to: '70040', closed: ['720', '721'] },
  { label: 'Nov 28 MBTA notice', short: 'Nov 28 notice', station: 'place-sstat', from: 'door-sstat-outmainelev', to: 'NEC-2287-04',
    notice: '1047953-926-1795898822-1795903861', inspect: '926' },
  { label: 'Revere Beach rail detour', short: 'Revere Beach', station: 'place-rbmnl', from: '70058', to: ANY_EXIT,
    notice: '1047077', runRail: true },
  { label: 'Copley data conflict', short: 'Copley conflict', station: 'place-coecl', from: '70155', to: ANY_EXIT,
    notice: '1047601', runRail: true }
];

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let requestId = 0;
worker.onmessage = ({ data: { id, result, error } }) => {
  const call = pending.get(id);
  if (!call) return;
  pending.delete(id);
  if (error) call.reject(new Error(error));
  else call.resolve(result);
};
worker.onerror = event => {
  for (const call of pending.values()) call.reject(new Error(event.message || 'The Relate worker stopped.'));
  pending.clear();
};
function workerCall(type, payload = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload }, transfer);
  });
}

let source;
let archiveSource;
let stations = [];
let station;
let sample = true;
let selectedCase = -1;
let closed = new Set();
let result;
let activeFailure;
let archivedNotice;
let statusSnapshot;
let railResult;
let railStatus = '';
let railChoice = 'modeled';
let planVersion = 0;
let stationVersion = 0;
let searchVersion = 0;
let view = 'compare';
let detail = '';
let sceneMode = 'model';
let sceneFallback = '';
let stationScene;
let visualRequest = 0;
let inspectedLift = '';
let exploded = true;
let focusedFloor = '';
let replayState = '';
let replayPhase = '';
let replayFrame = 0;
let replayElapsed = 0;
let replayTick = 0;
let railAnimation;
let expandedLifts = false;
let noticeTimer;
let liftMap = new Map(), pointMap = new Map();

function setNotice(text, kind = '') {
  clearTimeout(noticeTimer);
  $('notice').hidden = !text;
  $('notice').textContent = text;
  $('notice').classList.toggle('error', kind === 'error');
  if (kind === 'success') noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 3500);
}
function reportError(error) {
  setNotice(error.message, 'error');
}
function compactLift(lift) {
  return lift ? lift.name.replace(/^elevator (between|at) /i, '').replace(/^elevator /i, '').replace(/^./, char => char.toUpperCase()) : 'Elevator';
}
function liftText(id) {
  const lift = liftMap.get(id);
  return lift?.inferred ? compactLift(lift) : `#${id} · ${compactLift(lift)}`;
}
function pointName(id) {
  if (id === 'door-sstat-bus' && sample) return 'Bus terminal entrance';
  if (id === '70058' && sample) return 'Wonderland-bound platform';
  return id === ANY_EXIT ? 'Any mapped exit' : (pointMap.get(id)?.name || id);
}
function pointLabel(point) {
  const level = point.level !== 'Level unspecified' ? ` • ${point.level}` : '';
  return `${point.name}${level}`;
}
function positiveTime(seconds) {
  return `+${timeText(seconds)}`;
}
function engineStatus(text) {
  $('runtime').innerHTML = `<i></i> ${html(text)}`;
}

function cases() {
  const nav = $('cases');
  nav.hidden = !sample;
  if (!sample) return;
  if (!nav.childElementCount) nav.innerHTML = exampleRoutes.map((item, index) =>
    `<button class="case" type="button" data-case="${index}" aria-label="${item.label}">${item.short || item.label}</button>`).join('');
  for (const button of nav.children) button.setAttribute('aria-pressed', String(Number(button.dataset.case) === selectedCase));
}

function setupSource(payload, isSample) {
  ({ stations, source } = payload);
  archiveSource = payload.archive;
  sample = isSample;
  statusSnapshot = null;
  showStatusSnapshot();
  $('station-picker').disabled = false;
  $('station-count').textContent = `${stations.length} stations with mapped pathways`;
  $('attribution').innerHTML = sample
    ? `<strong>Station data</strong> <a href="https://www.mass.gov/lists/mbta-and-transit-data-for-developers" target="_blank" rel="noopener">MassDOT / MBTA</a> · <a href="${html(source.terms)}" target="_blank" rel="noopener">Data terms</a> · GTFS snapshot`
    : `<strong>Station data</strong> ${html(source.name)} · Imported GTFS`;
  $('live-alerts').hidden = !sample;
  engineStatus('Relate WASM');
  cases();
}

function routeOptions(preferredFrom, preferredTo) {
  const options = station.choices.map(point =>
    `<option value="${html(point.id)}">${html(pointLabel(point))}</option>`).join('');
  $('route-from').innerHTML = options;
  $('route-to').innerHTML = options + (station.choices.some(point => point.kind === 'Entrance') ? '<option value="@exit">Any mapped exit</option>' : '');
  const valid = new Set(station.choices.map(point => point.id));
  const first = valid.has(preferredFrom) ? preferredFrom : station.choices.find(point => point.kind === 'Entrance')?.id || station.choices[0]?.id;
  $('route-from').value = first;
  $('route-to').value = (preferredTo === ANY_EXIT && station.choices.some(point => point.kind === 'Entrance' && point.id !== first))
    ? ANY_EXIT : valid.has(preferredTo) && preferredTo !== first ? preferredTo :
      station.choices.find(point => point.id !== first && point.kind === 'Platform')?.id || station.choices.find(point => point.id !== first)?.id || '';
}

function showLifts() {
  const impacts = new Map((result?.impacts || []).map(item => [item.id, item]));
  const fastest = new Set(result?.fastest?.attempts.map(item => item.facility) || []);
  const sorted = [...station.lifts].sort((a, b) =>
    Number(closed.has(b.id)) - Number(closed.has(a.id)) || Number(fastest.has(b.id)) - Number(fastest.has(a.id)));
  const visible = expandedLifts ? sorted : sorted.slice(0, Math.max(3, closed.size));
  const remaining = sorted.length - visible.length;
  $('equipment-meta').firstElementChild.textContent = `${sorted.length} mapped ${sorted.length === 1 ? 'elevator' : 'elevators'}`;
  $('reset').disabled = closed.size === 0 && !statusSnapshot;
  const scroll = $('lifts').scrollTop;
  const focused = document.activeElement?.dataset?.lift;
  $('lifts').innerHTML = sorted.length ? visible.map(lift => {
    const impact = impacts.get(lift.id);
    let hint = '';
    if (impact?.closed && !impact.beforeReachable && impact.afterReachable) hint = 'Reopening restores this route';
    else if (impact?.closed) hint = 'Simulated closure';
    else if (impact?.beforeReachable && !impact.afterReachable) hint = 'Closing disconnects this transfer';
    else if (impact?.delta > 0) hint = `${positiveTime(impact.delta)} if closed before departure`;
    else if (fastest.has(lift.id)) hint = 'On the fastest route';
    return `<label class="lift-row" title="${html(lift.detail)}"><span class="lift-text"><b>${html(lift.inferred ? 'PAIR' : '#' + lift.id)}</b><strong>${html(compactLift(lift))}</strong>${hint ? `<small class="impact">${html(hint)}</small>` : ''}</span><input class="toggle" type="checkbox" role="switch" data-lift="${html(lift.id)}" aria-label="Close ${html(liftText(lift.id))}" ${closed.has(lift.id) ? 'checked' : ''}></label>`;
  }).join('') + (remaining || expandedLifts ? `<button type="button" class="text-button expand-lifts" id="expand-lifts" aria-expanded="${expandedLifts}">${expandedLifts ? 'Show fewer elevators' : `Show ${remaining} more elevators`}</button>` : '')
    : '<p class="empty">This station has no mapped elevators.</p>';
  $('lifts').scrollTop = scroll;
  if (focused) [...$('lifts').querySelectorAll('input')].find(node => node.dataset.lift === focused)?.focus({ preventScroll: true });
}

const formatDate = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function noticeDate(timestamp) { return formatDate.format(new Date(timestamp * 1000)); }
function showArchive() {
  $('archive-control').hidden = !station.alerts.length;
  $('archive-alert').innerHTML = '<option value="">Choose an archived notice</option>' + station.alerts.map(item =>
    `<option value="${html(item.entry)}">${html(noticeDate(item.start))} ET · Elevator #${html(item.lift)}</option>`).join('');
  $('archive-alert').value = archivedNotice?.entry || '';
  $('archive-status').hidden = !archivedNotice;
  $('archive-status').textContent = archivedNotice ? `${archivedNotice.basis} · alert #${archivedNotice.id} · recorded conditions` : '';
}

function showStatusSnapshot() {
  $('status-control').hidden = source?.name !== 'MassDOT / MBTA';
  $('download-status').href = MBTA_ALERTS;
  const panel = $('status-readout');
  panel.hidden = !statusSnapshot;
  if (!statusSnapshot) return;
  const count = new Set(statusSnapshot.notices.map(notice => notice.lift)).size;
  panel.textContent = `${noticeDate(statusSnapshot.at)} ET · ${count ? count + (count === 1 ? ' reported closure' : ' reported closures') : 'No matching closures in this file'}`;
}

async function selectStation(id, preferred = {}) {
  const version = ++stationVersion;
  planVersion++;
  visualRequest++;
  stopReplay();
  stopRailTrace();
  stationScene?.clear();
  stationScene?.draw();
  station = result = activeFailure = null;
  $('rail-view').replaceChildren();
  $('legend').replaceChildren();
  $('lift-peek').hidden = true;
  $('scene-replay').hidden = $('recovery').hidden = $('rail-tab').hidden = $('station-tab').hidden = true;
  $('pan-camera').disabled = $('reset-camera').disabled = true;
  $('station-title').textContent = stations.find(item => item.id === id)?.name || 'Station';
  $('journey').textContent = 'Loading station pathways…';
  $('journey').title = '';
  $('scene-empty').textContent = 'Loading station pathways…';
  $('scene-empty').hidden = false;
  $('chart').hidden = true;
  $('station-scene').hidden = false;
  $('summary').innerHTML = '<h2>Loading station pathways…</h2>';
  showView('compare');
  $('workspace').setAttribute('aria-busy', 'true');
  $('run').disabled = true;
  $('route-from').disabled = true;
  $('route-to').disabled = true;
  $('swap').disabled = true;
  $('share').disabled = true;
  $('report').disabled = true;
  $('failure').disabled = true;
  $('lifts').inert = true;
  $('lifts').scrollTop = 0;
  const data = await workerCall('station', { id });
  if (version !== stationVersion) return;
  station = data;
  pointMap = new Map(data.points.map(item => [item.id, item]));
  liftMap = new Map(data.lifts.map(item => [item.id, item]));
  inspectedLift = '';
  focusedFloor = '';
  archivedNotice = null;
  expandedLifts = false;
  railResult = null;
  railStatus = '';
  railChoice = 'modeled';
  closed = new Set((preferred.closed || []).filter(id => liftMap.has(id)));
  const selectedNotice = station.alerts.find(alert => alert.entry === preferred.notice || alert.id === preferred.notice);
  if (selectedNotice) {
    const replay = await workerCall('archive', { id, entry: selectedNotice.entry });
    if (version !== stationVersion) return;
    archivedNotice = replay.selected;
    closed = new Set(replay.closed);
  } else if (statusSnapshot) {
    const status = await workerCall('statusStation', { id });
    if (version !== stationVersion) return;
    statusSnapshot = status;
    closed = new Set(status.notices.map(notice => notice.lift));
  }
  $('station-title').textContent = station.name;
  document.title = `${station.name} · Switchstep`;
  routeOptions(preferred.from, preferred.to);
  $('route-from').disabled = false;
  $('route-to').disabled = false;
  $('lifts').inert = false;
  showArchive();
  showStatusSnapshot();
  cases();
  await refreshPlan(preferred.failure || '');
  if (version !== stationVersion) return;
  if (preferred.inspect && liftMap.has(preferred.inspect) && view === 'compare') {
    inspectedLift = preferred.inspect;
    showChart();
  }
  if (preferred.railChoice === 'agency' && railResult?.agency?.witness) railChoice = 'agency';
  if (preferred.runRail) showView('rail');
}

function getSelection() {
  return { from: $('route-from').value, to: $('route-to').value, budget: Number($('budget').value), pace: Number($('pace').value) };
}

function syncOptions(from, to) {
  const otherExit = station.choices.some(point => point.kind === 'Entrance' && point.id !== from);
  for (const option of $('route-to').options) option.disabled = option.value === from || (option.value === ANY_EXIT && !otherExit);
  for (const option of $('route-from').options) option.disabled = option.value === to || (to === ANY_EXIT &&
    !station.choices.some(point => point.kind === 'Entrance' && point.id !== option.value));
}

async function refreshPlan(failure = '') {
  if (!station) return;
  const { from, to, budget, pace } = getSelection();
  $('swap').disabled = to === ANY_EXIT;
  syncOptions(from, to);
  const version = ++planVersion;
  const previousRail = view === 'rail';
  railResult = null;
  railStatus = '';
  railChoice = 'modeled';
  stopReplay();
  stopRailTrace();
  $('workspace').setAttribute('aria-busy', 'true');
  $('run').disabled = true;
  const request = { id: station.id, from, to, budget, pace, closed: [...closed], entry: archivedNotice?.entry, failure };
  try {
    const next = await workerCall('plan', request);
    if (version !== planVersion) return;
    result = next;
    activeFailure = next.recovery.incident || null;
    $('journey').title = $('journey').textContent = `${pointName(from)} → ${pointName(to)}`;
    $('share').disabled = !sample || !!statusSnapshot;
    $('report').disabled = false;
    if (previousRail) showView('compare');
    render();
    if (next.recovery.railStatus === 'pending') {
      railStatus = 'loading';
      showRecovery();
      try {
        const routed = await workerCall('plan', { ...request, rail: true });
        if (version !== planVersion) return;
        result = routed;
        railResult = routed.recovery.timetable;
        railStatus = 'ready';
        render();
        if (selectedRailPlan()?.rides && view === 'compare' &&
            !routed.recovery.options.some(option => option.kind === 'exit' || option.kind === 'entrance')) showView('rail');
      } catch (error) {
        if (version !== planVersion) return;
        railStatus = 'error';
        showRecovery();
        reportError(error);
      }
    }
  } catch (error) {
    if (version !== planVersion) return;
    if (failure && error.message === 'The selected failure is absent from the fastest route.') return refreshPlan();
    result = null;
    activeFailure = null;
    $('share').disabled = true;
    $('report').disabled = true;
    render();
    reportError(error);
  } finally {
    if (version === planVersion) {
      $('run').disabled = false;
      $('workspace').setAttribute('aria-busy', 'false');
    }
  }
}

function selectedRailPlan() {
  return railChoice === 'agency' ? railResult?.agency?.witness : railResult?.plan;
}

function showSummary() {
  const panel = $('summary');
  const failure = activeFailure;
  const recommendation = result?.recommended;
  const route = selectedRailPlan();
  const closureLabel = archivedNotice ? 'Recorded outage' : failure ? 'Simulated outage' : closed.size ? 'Simulated closures' : 'Step-free transfer';
  let content = '';
  let action = '';
  if (failure) {
    const sameLift = recommendation?.attempts.find(item => item.facility === failure.facility);
    const recommendedTime = sameLift ? sameLift.seconds : recommendation?.seconds;
    const saved = failure.seconds != null && recommendedTime != null ? failure.seconds - recommendedTime : null;
    const extra = recommendation && recommendation.seconds - result.fastest.seconds;
    content = `<h2>${saved > 0 ? `<strong>${timeText(saved)}</strong><span>saved</span>` : recommendedTime != null && failure.seconds == null ? 'The backup stays connected' : 'Recover from the failed elevator'}</h2>
      ${extra > 0 ? `<p class="summary-copy">Backup adds ${timeText(extra)} in normal service.</p>` : ''}
      <div class="comparison">
      ${comparisonRow('With detour', failure.seconds, 'fast')}
      ${comparisonRow('With backup', recommendedTime, 'plan')}
      </div>`;
    const label = replayState === 'playing' ? 'Pause replay' : replayState === 'paused'
      ? reducedReplay.matches ? 'Next replay step' : 'Resume replay' : 'Replay elevator failure';
    action = `<button type="button" class="summary-action" data-replay aria-label="${label}">
      <span aria-hidden="true">${replayState === 'playing' ? 'Ⅱ' : '▶'}</span> ${label}</button>
      ${replayState ? '<div class="replay-status"><button type="button" data-restart>Restart</button></div>' : ''}`;
  } else if (route?.rides) {
    content = `<h2><strong>${timeText(route.seconds)}</strong> to ${pointMap.get(route.end)?.kind === 'Platform' ? 'the platform' : 'a mapped exit'}</h2><p class="summary-copy">${route.rides} scheduled ${route.rides === 1 ? 'ride' : 'rides'} · Arrival ${serviceClock(route.arrival)} ET</p>`;
    action = '<button type="button" class="summary-action" data-trace-map>▶ Trace rail recovery</button>';
  } else if (result?.fastest) {
    const incident = worstIncident();
    content = `<h2><strong>${timeText(result.fastest.seconds)}</strong> mapped transfer</h2>
      <p class="summary-copy">${incident ? 'Run a surprise outage at a lift on the fastest route.' : 'This journey uses no mapped elevators.'}</p>`;
    if (incident) action = `<button type="button" class="summary-action" data-select-replay="${html(incident.edge)}">▶ Replay elevator failure</button>`;
  } else if (result) {
    const conflict = archivedNotice?.conflicts?.some(item => item.reason === 'inaccessible_endpoint');
    content = `<h2>${conflict ? 'MBTA and GTFS disagree about access' : 'The direct route is disconnected'}</h2>
      <p class="summary-copy">${conflict ? 'Review the public directions and the blocked GTFS records.' : `${result.stationImpact.loss.count} mapped station connections lost in this scenario.`}</p>
      ${result.restoration && !conflict ? `<p>Reopening ${html(result.restoration.facilities.map(id => '#' + id).join(' and '))} would restore the requested route.</p>` : ''}`;
    if (conflict) action = '<button type="button" class="summary-action" data-view="evidence">Compare source records</button>';
  } else {
    content = '<h2>Choose a transfer</h2><p>Select a mapped origin and destination.</p>';
  }
  const focused = panel.contains(document.activeElement) ? document.activeElement?.getAttribute('data-replay') : null;
  panel.innerHTML = `<p class="eyebrow">${closureLabel}</p>${content}${action}`;
  if (focused !== null) panel.querySelector('[data-replay]')?.focus({ preventScroll: true });
}

function comparisonRow(label, seconds, type) {
  return `<div class="comparison-row ${type}"><span>${label}</span><b>${seconds == null ? 'No path' : timeText(seconds)}</b></div>`;
}

function worstIncident() {
  return result?.fastest?.attempts.reduce((worst, item) => !worst ||
    (item.seconds ?? Infinity) > (worst.seconds ?? Infinity) ? item : worst, null);
}

function showConflicts(conflicts, guidance = '') {
  if (!conflicts?.length) return '';
  const finding = conflicts[0];
  const earliest = guidance.split(/(?<=[.!?])\s+/).find(line => line.includes(`Elevator ${finding.facility}`));
  const sourceField = finding.reason === 'inaccessible_endpoint'
    ? `<p>${html(finding.blockedName)} <code>${html(finding.blockedStop)}</code></p><b>wheelchair_boarding=${finding.wheelchairBoarding}</b>`
    : `<p>The reverse pathway uses <b>elevator #${html(finding.opposingFacility)}</b> in GTFS.</p>`;
  return `<section class="source-conflict">
    <h3>Elevator #${html(finding.facility)} has conflicting access records</h3>
    <div class="source-pair">
      <div><small>ARCHIVED MBTA NOTICE</small><p>${html(earliest || `The notice cites elevator #${finding.facility}.`)}</p></div>
      <div><small>GTFS PATHWAY AND STOP RECORDS</small>${sourceField}</div>
    </div>
    <p class="blocked-rows"><b>Excluded from routing</b> ${conflicts.map(item => `<code>${html(item.pathway)}</code>`).join(' ')}
    ${conflicts.length > 2 ? ` · ${conflicts.length} directed rows` : ''}</p>
  </section>`;
}

function showRecovery() {
  const panel = $('recovery');
  const recovery = result?.recovery;
  panel.hidden = !recovery;
  $('rail-tab').hidden = $('station-tab').hidden = !selectedRailPlan()?.rides;
  if (!recovery) { panel.replaceChildren(); return; }
  const best = recovery.options[0];
  const title = best ? optionTitle(best) : railStatus === 'loading' ? 'Checking scheduled trains…' : 'No mapped recovery found';
  panel.innerHTML = `<div class="option-preview"><h3>${html(title)}</h3>${best ? `<strong>${timeText(best.route.seconds)}</strong>` : ''}</div>
    <div class="recovery-actions"><button type="button" data-view="options">View options</button>
    <button type="button" data-view="frontier" ${result.frontier.length ? '' : 'disabled'}>Compare risk</button></div>`;
}

function optionTitle(option) {
  return { station: activeFailure || closed.size ? 'Station reroute' : 'Mapped station route', exit: 'Alternate exit',
    entrance: 'Alternate entrance', rail: 'Scheduled rail recovery' }[option.kind];
}

function showOptions() {
  const recovery = result?.recovery;
  if (!recovery) return;
  const status = {
    pending: railStatus === 'error' ? 'The scheduled timetable could not be loaded.' : 'Checking the archived timetable.',
    no_compatible_service_time: 'Scheduled rail recovery requires a matching archived notice and timetable.',
    no_scheduled_route: 'The archived timetable did not produce a mapped recovery within two rides and 90 minutes.'
  }[recovery.railStatus];
  $('options-view').innerHTML = `<h3>${html(pointName(recovery.from))} → ${html(pointName(recovery.destination))}</h3>
    ${recovery.closed.length ? `<p>Closures in effect · ${html(recovery.closed.map(liftText).join(' · '))}</p>` : ''}
    ${recovery.options.map(option => `<details class="recovery-option"><summary><b>${optionTitle(option)}</b> · ${html(timeText(option.route.seconds))}</summary>
      <p>${html(pointName(option.from))} → ${html(pointName(option.to))}</p>
      ${recovery.incident ? `<p>${timeText(option.totalSeconds)} from initial departure, including ${timeText(recovery.incident.prefix)} to the failed landing.</p>` : ''}
      ${option.conditional ? '<p>Doorway substitution. Confirm the street connection separately.</p>' : ''}
      ${option.requiredLifts.length ? `<p>Required lifts · ${html(option.requiredLifts.map(liftText).join(', '))}</p>` : ''}
      ${option.kind === 'rail' ? `<p>${timeText(option.walkingSeconds)} walking · ${timeText(option.waitingSeconds)} waiting · ${timeText(option.ridingSeconds)} riding</p>
        <button type="button" class="button" data-open-rail="${option.route === recovery.timetable?.agency?.witness && !recovery.timetable?.agency?.matchesFastest ? 'agency' : 'modeled'}">Show scheduled route on the map</button>` : steps(option.route)}
      </details>`).join('')}
    ${status ? `<p>${html(status)}</p>` : ''}
    ${recovery.assistance ? `<h3>Official service assistance</h3>
      ${recovery.notice?.guidance ? `<p>${html(recovery.notice.guidance)}</p>` : ''}
      <p>Ask station staff or check current agency information for assistance or replacement service. Availability and travel time are unverified.</p>
      <a href="${recovery.assistance.alerts}" target="_blank" rel="noopener">MBTA accessibility alerts</a> · <a href="${recovery.assistance.contact}" target="_blank" rel="noopener">MBTA customer support</a>` : ''}`;
}

function showFrontier() {
  $('frontier-view').innerHTML = `<h3>Time versus outage risk</h3><p>Each row trades normal travel time against the longest outcome when one lift fails at its landing. The current closures stay in effect. Options allow up to five extra minutes.</p>
    <table class="frontier-table"><thead><tr><th>Normal</th><th>Extra</th><th>Worst case</th><th>Budget</th></tr></thead>
    <tbody>${(result?.frontier || []).map(row => `<tr><td>${timeText(row.seconds)}</td><td>${timeText(row.extra)}</td>
      <td>${row.worst == null ? 'Can disconnect' : timeText(row.worst)}</td>
      <td><button type="button" class="button" data-budget="${row.extra}">Use ${timeText(row.extra)}</button></td></tr>`).join('')}</tbody></table>`;
}

function showLift() {
  const panel = $('lift-view');
  const row = result?.stationImpact.lifts.find(row => row.id === inspectedLift);
  if (!row) { panel.innerHTML = '<p>Select a mapped elevator in the scene.</p>'; return; }
  const legs = result.dependencies.filter(link => link.facility === row.id);
  const { count, endpoints, examples } = row.impact;
  const attempt = result.fastest?.attempts.find(item => item.facility === row.id);
  panel.innerHTML = `<h3>${html(liftText(row.id))}</h3>
    <p>${legs.length} dependent directed pathways · ${row.closed ? `${count} connections restored if reopened` : `${count} connections lost if closed`}</p>
    ${attempt ? `<button type="button" class="button" data-select-replay="${html(attempt.edge)}">▶ Replay at this landing</button>` : ''}
    <button type="button" class="button" data-toggle-lift="${html(row.id)}">${closed.has(row.id) ? 'Reopen in simulation' : 'Simulate closure from departure'}</button>
    <h4>Affected entrances and platforms</h4><p>${endpoints.length ? html(endpoints.map(pointName).join(' · ')) : 'No incremental endpoint impact under these conditions.'}</p>
    ${examples.length ? `<p>${html(examples.map(({ from, to }) => `${pointName(from)} → ${pointName(to)}`).join(' · '))}</p>` : ''}
    <h4>Relate · NEEDS relationships</h4><ul>${legs.map(link => `<li><b>${html(link.leg)}</b> · ${html(pointName(link.from))} → ${html(pointName(link.to))}</li>`).join('')}</ul>`;
}

function stopRailTrace() {
  railAnimation?.cancel();
  railAnimation = null;
  const marker = $('rail-view').querySelector('.rail-wire i');
  if (marker) marker.style.left = '';
}

function showRail() {
  stopRailTrace();
  if (railStatus === 'loading') {
    $('rail-view').innerHTML = '<p role="status">Matching the recorded outage to scheduled trains and step-free transfers.</p>';
    return;
  }
  if (railStatus === 'error') {
    $('rail-view').innerHTML = '<p>The timetable could not be checked. Use the station result or retry.</p>';
    return;
  }
  const path = selectedRailPlan();
  const review = railResult?.agency;
  if (!path || !path.rides) {
    $('rail-view').innerHTML = railResult
      ? `${showConflicts(review?.conflicts || archivedNotice?.conflicts, archivedNotice?.guidance)}<p>No mapped rail detour was found within two rides and 90 minutes.</p>`
      : '<p>Run the timetable check for this archived notice.</p>';
    return;
  }
  const rides = path.edges.filter(edge => edge.type === 'ride');
  const first = rides[0], last = rides.at(-1);
  const stops = [
    { label: 'BOARD', name: first.fromPoint.stationName, platform: `Toward ${first.headsign}`, time: first.start },
    ...rides.map((edge, index) => ({ label: index === rides.length - 1 ? 'EXIT' : 'CHANGE TRAINS',
      name: edge.toPoint.stationName, platform: index === rides.length - 1
        ? `${edge.toPoint.name} platform → ${pointName(path.end)}` : `Switch to ${rides[index + 1].headsign}`,
      time: index === rides.length - 1 ? path.arrival : edge.end }))
  ];
  const walkLabels = { 1: 'Walkway', 5: 'Elevator', 6: 'Enter fare gates', 7: 'Exit fare gates' };
  const agencyNote = review && (review.matchesFastest
    ? '<span class="route-agreement">Matches the published MBTA direction</span>'
    : review.witness
      ? `<div class="agency-switch" aria-label="Compare with official direction"><button type="button" data-rail-choice="modeled" aria-pressed="${railChoice === 'modeled'}">Fastest modeled · ${timeText(railResult.plan?.seconds)}</button><button type="button" data-rail-choice="agency" aria-pressed="${railChoice === 'agency'}">Published route · ${timeText(review.witness.seconds)}</button></div>`
      : '<span class="route-agreement caution">Different from the published MBTA direction</span>');
  $('rail-view').innerHTML = `<div class="rail-head">
    <div><h3>${html(first.fromPoint.stationName === last.toPoint.stationName && rides.length === 2 ? 'Change direction and return' : 'Scheduled rail detour')}</h3>
    <p>${html(railResult.date)} · Start ${html(serviceClock(path.departure))} ET</p></div>
    <button id="trace-rail" class="button subtle" type="button">▶ Trace rides</button>
    </div>${agencyNote || ''}
    <div class="rail-map" style="--stops:${stops.length}" aria-label="Scheduled station sequence">
      <div class="rail-wire" aria-hidden="true"><i></i></div>
      ${stops.map(stop => `<div class="rail-stop"><span>${stop.label}</span><i aria-hidden="true"></i>
      <b>${html(stop.name)}</b><small>${html(stop.platform)}</small><time>${html(serviceClock(stop.time))}</time></div>`).join('')}
    </div>
    <div class="service-row">${rides.map(ride => `<span><b>${html(ride.route)}</b> toward ${html(ride.headsign)} · ${html(serviceClock(ride.start))}</span>`).join('')}</div>
    <details><summary>Walkways, elevators and scheduled legs</summary><ol>${path.edges.map(edge => `<li>
      <b>${html(edge.type === 'ride' ? edge.route : edge.facility ? `Elevator #${edge.facility}` : walkLabels[edge.mode] || 'Walkway')}</b>
      · ${html(serviceClock(edge.start))} → ${html(serviceClock(edge.end))}<br>
      <small>${html(`${edge.fromPoint.stationName} · ${edge.fromPoint.name} → ${edge.toPoint.stationName} · ${edge.toPoint.name}`)}${edge.id ? ` · ${html(edge.id)}` : ''}</small></li>`).join('')}</ol></details>
    <p>Archived closures stay in effect for the modeled trip. Published schedules exclude live delays and shuttle dispatch.</p>`;
  $('trace-rail').onclick = () => {
    stopRailTrace();
    const marker = $('rail-view').querySelector('.rail-wire i');
    const wait = rides.length === 2 ? Math.min(.48, .32 + (rides[1].start - rides[0].end) / path.seconds * .35) : 0;
    const middle = rides.length === 2
      ? [{ left: '50%', offset: wait }, { left: '50%', offset: Math.min(.75, wait + .15) }] : [];
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      marker.style.left = '100%';
      return;
    }
    railAnimation = marker.animate([{ left: '0%' }, ...middle, { left: '100%' }],
      { duration: Math.min(6500, Math.max(2700, path.seconds * 5)), fill: 'forwards' });
  };
}

function showFailure() {
  const available = result?.fastest?.attempts || [];
  $('failure').innerHTML = '<option value="">Choose a lift on the route</option>' + available.map((item, index) =>
    `<option value="${html(item.edge)}">${index + 1}. ${html(liftText(item.facility))}</option>`).join('');
  $('failure').disabled = !available.length;
  $('failure').value = activeFailure?.edge || '';
  if (!activeFailure) {
    $('failure-readout').replaceChildren();
    return;
  }
  const { prefix, seconds, before, recovery } = activeFailure;
  const known = result.impacts.find(item => item.id === activeFailure.facility)?.afterSeconds ?? null;
  $('failure-readout').innerHTML = recovery
    ? `<div class="failure-box"><b>${html(timeText(seconds))} if discovered at the lift</b><span>Reached after ${html(timeText(prefix))}. Transfer time if known at departure: <strong>${html(timeText(known))}</strong>.</span></div>`
    : `<div class="failure-box"><b>No mapped detour from this landing</b>Lift reached after ${html(timeText(prefix))}. Transfer time if known at departure: <strong>${html(timeText(known))}</strong>.</div>`;
  $('failure-readout').title = pointName(before);
}

function showChart() {
  if (!station || view !== 'compare') return;
  $('profile-context').textContent = sceneMode === 'model' ? 'Pathways and elevator shafts from the station graph'
    : sceneFallback || 'Schematic by station level and travel time';
  $('station-scene').hidden = sceneMode !== 'model';
  $('chart').hidden = sceneMode !== 'time';
  $('floor-tools').hidden = $('camera-tools').hidden = sceneMode !== 'model';
  if (sceneMode === 'model') renderStationModel();
  else {
    visualRequest++;
    stationScene?.stopTrace();
    $('pan-camera').disabled = true;
    $('reset-camera').disabled = true;
    showElapsed();
  }
  const series = [];
  if (result?.fastest) series.push(['fast', activeFailure ? 'Original / detour' : 'Fastest']);
  if (result?.recommended) series.push(['plan', 'Backup']);
  if (result?.baseline) series.push(['fast', 'Before closures']);
  if (activeFailure) series.push(['lift', 'Outage']);
  $('legend').innerHTML = series.map(([className, text]) => `<span class="legend-item ${className}"><i></i>${text}</span>`).join('') +
    `<span class="legend-footer">${sceneMode === 'model' ? 'GTFS · schematic' : 'Modeled times'}</span>`;
}

function selectScene(mode, reason = '') {
  if (sceneMode !== mode) {
    stopReplay();
    showSummary();
  }
  sceneMode = mode;
  sceneFallback = reason;
  for (const item of document.querySelectorAll('[data-scene]')) item.setAttribute('aria-pressed', String(item.dataset.scene === mode));
  showChart();
}

function showElapsed() {
  if (!station || view !== 'compare' || sceneMode !== 'time') return;
  const hasRoute = !!(result?.fastest || result?.baseline);
  $('chart-empty').hidden = hasRoute;
  $('chart-empty').textContent = 'No transfer profile for these endpoints.';
  const canvas = $('profile-canvas');
  if (!hasRoute) canvas.width = canvas.width;
  const pins = drawProfile(canvas, result, station, $('route-from').value, activeFailure);
  $('chart-pins').innerHTML = pins.map(({ x, y, edge }) =>
    `<button class="chart-pin" style="left:${x}px;top:${y}px" data-failure="${html(edge.id)}" title="Test ${html(liftText(edge.facility))}" aria-label="Test ${html(liftText(edge.facility))}"></button>`).join('');
  const series = [];
  if (result?.fastest) series.push(['fast', activeFailure ? 'Original route / detour' : 'Fastest route']);
  if (result?.recommended) series.push(['plan', 'Recommended backup']);
  if (result?.baseline) series.push(['fast', 'Before closures']);
  if (activeFailure) series.push(['lift', 'Failed elevator']);
  if (pins.length) series.push(['lift', 'Test an elevator']);
  canvas.setAttribute('aria-label', series.length ? `Transfer profile showing ${series.map(item => item[1]).join(', ')} by elapsed time and level. Text directions are available in the Directions view.` : 'No transfer profile available');
}

async function renderStationModel() {
  const version = ++visualRequest;
  $('pan-camera').disabled = true;
  $('reset-camera').disabled = true;
  try {
    if (!stationScene) {
      const { StationScene } = await import('./station-scene.js');
      if (version !== visualRequest || view !== 'compare') return;
      stationScene = new StationScene($('scene-stage'), $('scene-pins'));
    }
    const focus = result?.stationImpact.lifts.find(row => row.id === inspectedLift);
    const shown = stationScene.update(station, result, $('route-from').value, activeFailure, {
      focus, exploded, focusedFloor, closed: result?.recovery.closed || [],
      onLift: id => {
        inspectedLift = id === inspectedLift ? '' : id;
        renderStationModel();
        if (inspectedLift) $('scene-pins').querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
      }
    });
    const floor = $('floor-focus');
    const floors = stationScene.floors || [];
    floor.innerHTML = '<option value="">All floors</option>' + floors.map(({ id, title }) =>
      `<option value="${html(id)}">${html(title)}</option>`).join('');
    floor.value = focusedFloor;
    floor.disabled = floors.length < 2;
    $('expand-floors').disabled = floors.length < 2;
    $('lift-peek').hidden = !focus || !shown;
    if (focus) {
      const legs = result.dependencies.filter(link => link.facility === focus.id);
      $('lift-peek').innerHTML = `<b>${html(liftText(focus.id))}</b>
        <span>${legs.length} dependent pathways · ${focus.impact.count} connections ${focus.closed ? 'restored if reopened' : 'lost if closed'}</span>
        <button type="button" data-view="lift">Inspect graph links</button><button type="button" data-view="impact">Station impact</button>`;
    }
    if (replayPhase) updateReplayScene();
    if (!shown) {
      if (result?.fastest || result?.baseline) {
        selectScene('time', 'Elapsed time is shown because the route has incomplete station coordinates.');
        return;
      }
      $('scene-empty').hidden = false;
      $('scene-empty').textContent = 'The selected endpoints have no mapped route to display.';
      return;
    }
    $('scene-empty').hidden = true;
    $('pan-camera').disabled = false;
    $('reset-camera').disabled = false;
    updatePanMode();
  } catch {
    selectScene('time', 'Elapsed time is shown because this browser cannot render the station model.');
  }
}

function steps(route) {
  if (!route) return '<p>No mapped route for this scenario.</p>';
  const sequence = [];
  for (const edge of route.edges) {
    const previous = sequence.at(-1);
    if (edge.mode === 1 && previous?.mode === 1 && pointMap.get(previous.to)?.kind === 'Junction') {
      previous.to = edge.to;
      previous.seconds += edge.seconds;
      previous.count++;
    } else sequence.push({ ...edge, count: 1 });
  }
  return `<ol>${sequence.map(edge => {
    const action = edge.facility ? `Take ${liftText(edge.facility)}` : edge.mode === 6 ? 'Enter fare gates' : edge.mode === 7 ? 'Exit fare gates' : 'Follow the walkway';
    return `<li><b>${html(action)}</b> · ${html(timeText(edge.seconds))}<br><small>${html(pointName(edge.from))} → ${html(pointName(edge.to))}${edge.sign ? ` · Sign: ${html(edge.sign)}` : ''}</small></li>`;
  }).join('')}</ol>`;
}

function showDirections() {
  const chosen = result?.recommended || result?.fastest;
  const alternate = result?.recommended && result.recommended.edges.map(edge => edge.id).join() !== result.fastest.edges.map(edge => edge.id).join();
  $('steps-view').innerHTML = `<h3>${activeFailure ? 'From the outage landing' : alternate ? 'Route with backup' : 'Fastest mapped route'}</h3>
    ${steps(activeFailure ? activeFailure.recovery : chosen)}
    ${alternate ? `<details><summary>${activeFailure ? 'Route with backup' : 'Fastest route'}</summary>${steps(activeFailure ? chosen : result.fastest)}</details>` : ''}
    ${result?.restoration ? `<details><summary>Route if required lifts reopen</summary>${steps(result.restoration)}</details>` : ''}`;
}

function showEvidence() {
  const focused = inspectedLift || activeFailure?.facility || [...closed][0] || result?.fastest?.attempts[0]?.facility;
  const links = result?.dependencies.filter(row => row.facility === focused) || [];
  const route = activeFailure?.recovery || result?.recommended || result?.fastest || result?.restoration;
  $('evidence-view').innerHTML = `${showConflicts(archivedNotice?.conflicts, archivedNotice?.guidance)}<h3>Graph evidence</h3>
    <p>${html(source.version)} · ${result?.activeEdges ?? 0} active directed pathways · ${html($('pace').value)} m/s on distance-only segments.</p>
    ${statusSnapshot ? `<h4>Imported MBTA records · ${html(noticeDate(statusSnapshot.at))} ET</h4>
    ${statusSnapshot.notices.length ? `<ul>${statusSnapshot.notices.map(notice => `<li><b>#${html(notice.lift)}</b> · ${html(notice.title)}<br><small>Notice #${html(notice.id)}${notice.guidance ? ' · ' + html(notice.guidance) : ''}</small></li>`).join('')}</ul>`
      : '<p>This file reported no closure that matched a lift at the selected station.</p>'}` : ''}
    ${archivedNotice ? `<h4>MBTA notice #${html(archivedNotice.id)}</h4><p>${html(archivedNotice.title)}<br>
    ${html(noticeDate(archivedNotice.start))}–${html(noticeDate(archivedNotice.end))} ET · ${html(archivedNotice.basis)} · <a href="${html(archiveSource.url)}">MBTA LAMP data</a></p>
    ${archivedNotice.guidance ? `<details><summary>Read the original MBTA directions</summary><p>${html(archivedNotice.guidance)}</p></details>` : ''}` : ''}
    ${links.length ? `<h4>${html(liftText(focused))} controls ${links.length} directed pathways</h4><ul>${links.map(link => `<li><b>${html(link.leg)}</b> · ${html(pointName(link.from))} → ${html(pointName(link.to))}</li>`).join('')}</ul>` : ''}
    <details><summary>Pathway IDs and timing assumptions</summary>
      ${route ? `<ul>${route.edges.map(edge => `<li><b>${html(edge.id)}</b> · ${html(pointName(edge.from))} → ${html(pointName(edge.to))} · ${html(timeText(edge.seconds))}<br><small>${html(edge.timingBasis)}</small></li>`).join('')}</ul>` : '<p>No active route.</p>'}
      <p>Missing lift IDs are grouped by their two landing IDs. ${source.ambiguousElevatorLegs ? `${source.ambiguousElevatorLegs} inconsistent lift directions were excluded across the feed. ` : ''}The profile keeps unmapped elevation on its surrounding level when both known ends agree. Walking connections are limited to pathways in the source feed.</p>
    </details>
    <details><summary>Cypher used for this analysis</summary><pre>${html(topologyCypher.trim())}</pre></details>`;
}

function showImpact() {
  const impact = result?.stationImpact;
  if (!impact) {
    $('impact-view').innerHTML = '<p>Choose a transfer to inspect station access.</p>';
    return;
  }
  const important = impact.lifts.filter(row => row.impact.count).sort((a, b) => b.impact.count - a.impact.count);
  const pairText = ({ from, to }) => `${pointName(from)} → ${pointName(to)}`;
  $('impact-view').innerHTML = `<h3>${impact.available} of ${impact.baseline} mapped connections available</h3>
    <p>Each connection is a directed trip between two mapped entrances or platforms.</p>
    ${impact.loss.count ? `<p><strong>${impact.loss.count} lost with the selected closures</strong> · ${html(impact.loss.examples.map(pairText).join(' · '))}</p>` : ''}
    ${important.length ? `<ul class="impact-list">${important.map(row => `<li><b>${html(liftText(row.id))}</b>
      <span>${row.closed ? 'Reopen to restore' : 'Closing disconnects'} <strong>${row.impact.count}</strong></span>
      <small>${html(row.impact.examples.map(pairText).join(' · '))}</small></li>`).join('')}</ul>`
    : '<p>No single mapped lift changes station reachability under these conditions.</p>'}`;
}

const detailViews = {
  steps: showDirections, impact: showImpact, evidence: showEvidence,
  lift: showLift, options: showOptions, frontier: showFrontier
};

function render() {
  showSummary();
  showReplayControls();
  showRecovery();
  showLifts();
  showFailure();
  showChart();
  if (detail) detailViews[detail]();
  if (view === 'rail') showRail();
}

function showView(next) {
  if (detailViews[next]) {
    detail = next;
    for (const name of Object.keys(detailViews)) $(name + '-view').hidden = name !== detail;
    detailViews[detail]();
    if (!$('inspector').open) $('inspector').showModal();
    return;
  }
  if (!['compare', 'rail'].includes(next) || (next === 'rail' && !selectedRailPlan()?.rides)) return;
  if (next !== view) {
    stopReplay();
    stopRailTrace();
  }
  view = next;
  $('compare-view').hidden = next !== 'compare';
  $('rail-view').hidden = next !== 'rail';
  $('legend').hidden = next === 'rail';
  $('scene-toolbar').hidden = next === 'rail';
  for (const button of document.querySelectorAll('.switcher [data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  if (next === 'compare') showChart();
  else {
    showSummary();
    showRail();
  }
  showReplayControls();
}

async function setFailure(edge) {
  if ((activeFailure?.edge || '') !== edge) await refreshPlan(edge);
}

const replayChapters = [
  { phase: 'approach', label: 'Original route', duration: 2850 },
  { phase: 'outage', label: 'Elevator blocked', duration: 2300 },
  { phase: 'detour', label: 'Reroute', duration: 3600 },
  { phase: 'backup', label: 'Backup route', duration: 3250 }
];
const reducedReplay = matchMedia('(prefers-reduced-motion: reduce)');
const compactWorkspace = matchMedia('(max-width: 900px)');
compactWorkspace.addEventListener('change', showReplayControls);
$('replay-steps').innerHTML = replayChapters.map(({ phase, label }, index) =>
  `<button type="button" data-replay-step="${phase}"><span>${index + 1}</span> ${label}</button>`).join('');

function showReplayControls() {
  const panel = $('replay-board');
  const mapReplay = $('scene-dialog').open || compactWorkspace.matches;
  const replayDock = $(mapReplay ? 'replay-host' : 'replay-dock');
  if (panel.parentElement !== replayDock) replayDock.append(panel);
  const visible = Boolean(activeFailure && replayPhase && view === 'compare');
  panel.hidden = !visible;
  $('legend').hidden = view === 'rail';
  const mapControl = $('scene-replay');
  mapControl.hidden = !mapReplay || view !== 'compare' || !activeFailure;
  const action = replayState === 'playing' ? 'Pause map replay'
    : replayState === 'paused' ? reducedReplay.matches ? 'Next map replay step' : 'Resume map replay' : 'Play outage replay';
  mapControl.textContent = replayState === 'playing' ? 'Pause' : replayState === 'paused' ? reducedReplay.matches ? 'Next' : 'Resume' : 'Replay';
  mapControl.setAttribute('aria-label', action);
  mapControl.title = action;
  if (!visible) return;

  const failure = activeFailure;
  const lift = /^\d+$/.test(failure.facility) ? `elevator #${failure.facility}` : 'the elevator';
  const recommendation = result.recommended;
  const sameLift = recommendation?.attempts.find(item => item.facility === failure.facility);
  const backup = sameLift ? sameLift.seconds : recommendation?.seconds;
  const earlier = result.fastest.edges.slice(0, result.fastest.edges.findIndex(edge => edge.id === failure.edge));
  const backtracks = failure.recovery?.edges.some(edge => earlier.some(previous => previous.from === edge.to && previous.to === edge.from));
  let chapter;
  switch (replayPhase) {
    case 'approach':
      chapter = [`Original route approaches ${lift}`, `From ${pointName($('route-from').value)} to the elevator landing.`, `${timeText(failure.prefix)} to the lift`];
      break;
    case 'outage':
      chapter = ['Elevator unavailable', `The rider reaches ${lift} and finds it closed. The original path stops here.`, `${timeText(failure.prefix)} elapsed`];
      break;
    case 'detour':
      chapter = [backtracks ? 'Turn back and reroute' : 'Recover from the landing', failure.recovery
        ? `Follow the amber path from the failed elevator to ${pointName(failure.recovery.end)}.`
        : 'There is no mapped step-free route from this landing.', failure.recovery ? `${timeText(failure.seconds)} total` : 'No path'];
      break;
    case 'backup':
      chapter = ['Backup from the start', recommendation
        ? sameLift ? `The backup also reaches ${lift} and ${sameLift.recovery ? 'uses its own detour' : 'loses its step-free connection'}.`
          : `The green route starts at ${pointName($('route-from').value)} and avoids ${lift}.`
        : 'The current time budget has no recommended backup.', backup == null ? 'No path' : `${timeText(backup)} total`];
      break;
    default: {
      const original = failure.recovery ? 'Amber shows the original approach and recovery.' : 'Amber ends at the failed elevator.';
      chapter = ['Replay complete', `${original}${backup == null ? '' : ' Green shows the backup from departure.'}`,
        `${timeText(failure.seconds)} vs ${timeText(backup)}`];
    }
  }
  for (const [index, id] of ['replay-title', 'replay-caption', 'replay-fact'].entries()) $(id).textContent = chapter[index];
  const current = replayChapters.findIndex(({ phase }) => phase === replayPhase);
  panel.dataset.phase = replayPhase;
  for (const [index, button] of Array.from($('replay-steps').children).entries()) {
    if (index === current) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
    button.classList.toggle('played', current === -1 || index < current);
  }
}

function updateReplayScene(preview = false) {
  let remaining = replayElapsed;
  let phase = 'complete';
  let fraction = 1;
  for (const { phase: name, duration } of replayChapters) {
    if (remaining < duration) { phase = name; fraction = remaining / duration; break; }
    remaining -= duration;
  }
  if (phase !== replayPhase) {
    replayPhase = phase;
    if (phase === 'complete') replayState = '';
    showSummary();
    showReplayControls();
  }
  if (sceneMode === 'model') stationScene?.replayAt(phase, preview ? 1 : fraction);
  return phase;
}

function advanceReplay(now) {
  replayElapsed += Math.min(100, now - replayTick);
  replayTick = now;
  if (updateReplayScene() !== 'complete') replayFrame = requestAnimationFrame(advanceReplay);
}

function stopReplay() {
  cancelAnimationFrame(replayFrame);
  replayState = '';
  replayPhase = '';
  replayElapsed = 0;
  stationScene?.resetReplay();
  showReplayControls();
}

function playReplay(restart = false) {
  if (!activeFailure || $('run').disabled) return;
  if (replayState === 'playing' && !restart) {
    cancelAnimationFrame(replayFrame);
    replayState = 'paused';
    showSummary();
    showReplayControls();
    return;
  }
  if (restart || replayState !== 'paused') {
    stopReplay();
    if (view !== 'compare') showView('compare');
    if (sceneMode === 'model' && focusedFloor !== '') {
      focusedFloor = '';
      renderStationModel();
    } else if (sceneMode === 'model') stationScene?.resetView();
  }
  if (reducedReplay.matches) {
    const next = replayChapters[replayChapters.findIndex(chapter => chapter.phase === replayPhase) + 1];
    if (next) showReplayStep(next.phase);
    else {
      replayElapsed = Infinity;
      updateReplayScene();
    }
    return;
  }
  replayState = 'playing';
  replayTick = performance.now();
  updateReplayScene();
  showSummary();
  showReplayControls();
  replayFrame = requestAnimationFrame(advanceReplay);
}

function showReplayStep(phase) {
  if (!activeFailure || view !== 'compare') return;
  const index = replayChapters.findIndex(chapter => chapter.phase === phase);
  if (index < 0) return;
  cancelAnimationFrame(replayFrame);
  replayState = 'paused';
  replayElapsed = replayChapters.slice(0, index).reduce((total, chapter) => total + chapter.duration, 0);
  updateReplayScene(true);
  showSummary();
  showReplayControls();
}

function scenarioUrl() {
  const { from, to, budget, pace } = getSelection();
  const url = new URL(location.href);
  url.hash = new URLSearchParams({
    station: station.id, from, to, budget: String(budget), pace: String(pace),
    ...(archivedNotice ? { notice: archivedNotice.entry } : {}),
    ...(view === 'rail' ? { rail: railChoice === 'agency' ? 'agency' : '1' } : {}),
    ...(activeFailure ? { failure: activeFailure.edge } : {}),
    ...(closed.size ? { closed: [...closed].join(',') } : {})
  }).toString();
  return url.href;
}
function exportBrief() {
  const { from, to, budget, pace } = getSelection();
  const chosen = result.recommended || result.fastest || result.restoration;
  const pathwayEvidence = route => route.edges.map((edge, i) =>
    `${i + 1}. ${pointName(edge.from)} → ${pointName(edge.to)} (${edge.id}, ${edge.seconds} s, ${edge.timingBasis})`);
  const lines = [
    `# ${station.name} · Step-free transfer`, '',
    `${pointName(from)} → ${pointName(to)}`, '',
    `- Station data: ${source.name}, ${source.version}`,
    `- Elevator closures in this scenario: ${[...closed].map(liftText).join('; ') || 'None'}`,
    ...(archivedNotice ? [`- Recorded MassDOT / MBTA advisory #${archivedNotice.id} · ${noticeDate(archivedNotice.start)} ET · ${archivedNotice.basis} (${archiveSource.url})`] : []),
    `- Extra-time budget: ${budget} s`,
    `- Pace on distance-only pathways: ${pace} m/s`,
    `- Fastest available: ${timeText(result.fastest?.seconds)}`,
    `- Best one-closure bound within budget: ${result.recommended ? timeText(result.recommended.worst) : 'Unavailable'}`,
    ...(activeFailure ? [`- Surprise outage at ${liftText(activeFailure.facility)}: ${timeText(activeFailure.seconds)} total`] : []),
    ...(result.restoration ? [`- Minimum lifts to restore: ${result.restoration.facilities.map(liftText).join('; ')}`] : []), ''
  ];
  if (result.stationImpact) lines.push(`Mapped station connections available: ${result.stationImpact.available} of ${result.stationImpact.baseline}.`, '');
  if (chosen) lines.push('## Planned pathway evidence', '', ...pathwayEvidence(chosen), '');
  if (activeFailure?.recovery) lines.push('## Detour from the outage landing', '', ...pathwayEvidence(activeFailure.recovery), '');
  const railPlan = selectedRailPlan();
  if (railPlan?.rides) {
    lines.push(`## Scheduled rail detour · ${railResult.date}`, '',
      ...railPlan.edges.map((edge, index) => `${index + 1}. ${edge.type === 'ride' ? edge.route : 'Station pathway'} · ${edge.fromPoint.stationName} / ${edge.fromPoint.name} → ${edge.toPoint.stationName} / ${edge.toPoint.name} · ${serviceClock(edge.start)}–${serviceClock(edge.end)} ET`), '');
  }
  if (archivedNotice?.conflicts?.length) {
    lines.push('## Source conflict', '', ...archivedNotice.conflicts.map(item =>
      `- Excluded pathway ${item.pathway}, elevator #${item.facility} · ${item.blockedStop ? `${item.blockedStop} has wheelchair_boarding=${item.wheelchairBoarding}` : `reverse lift ID #${item.opposingFacility}`}`), '');
  }
  if (statusSnapshot) {
    lines.push(`## MBTA alert snapshot · ${noticeDate(statusSnapshot.at)} ET`, '',
      ...statusSnapshot.notices.map(notice => `- #${notice.id} · elevator #${notice.lift} · ${notice.title}`), '');
  }
  if (sample && !statusSnapshot) lines.push(`Scenario: ${scenarioUrl()}`, '');
  if (source.terms) lines.push(`Data terms: ${source.terms}`, '');
  const uri = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = uri;
  a.download = `switchstep-${station.id.replace(/[^a-z0-9-]/gi, '-')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(uri), 1000);
}

function showHits(hits) {
  $('find-results').innerHTML = hits.length ? hits.map((hit, i) => {
    const label = stations.find(item => item.id === hit.station)?.name || hit.station;
    return `<button type="button" class="find-hit" data-hit="${i}"><span><b>${html(hit.title)}</b><small>${html(hit.point ? `${label} · ${hit.kind}` : 'Station')}</small></span>${icon('arrow')}</button>`;
  }).join('') : '<p class="empty">No matching station or entrance.</p>';
  $('find-results').onclick = event => {
    const button = event.target.closest('[data-hit]');
    if (!button) return;
    const hit = hits[Number(button.dataset.hit)];
    $('find-dialog').close();
    selectedCase = -1;
    setNotice('');
    selectStation(hit.station, { from: hit.point }).catch(reportError);
  };
}
const defaults = () => stations.slice(0, 8).map(station => ({ station: station.id, point: '', title: station.name }));
function openSearch() {
  if (!stations.length || $('find-dialog').open) return;
  $('find-input').value = '';
  showHits(defaults());
  $('find-dialog').showModal();
  $('find-input').focus();
}

$('station-picker').onclick = openSearch;
$('close-find').onclick = () => $('find-dialog').close();
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.altKey || event.ctrlKey || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  event.preventDefault();
  openSearch();
});
$('find-input').oninput = async ({ target }) => {
  const version = ++searchVersion;
  const value = target.value.trim();
  if (value.length < 2) {
    showHits(defaults());
    return;
  }
  $('find-results').textContent = 'Searching mapped locations…';
  try {
    const hits = await workerCall('search', { text: value });
    if (version === searchVersion) showHits(hits);
  } catch (error) {
    if (version === searchVersion) $('find-results').textContent = error.message;
  }
};
$('find-input').onkeydown = event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    $('find-results').querySelector('button')?.click();
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    $('find-results').querySelector('button')?.focus();
  }
};
$('route-form').onsubmit = event => {
  event.preventDefault();
  setNotice('');
  refreshPlan();
};
$('route-from').onchange = () => {
  setNotice('');
  refreshPlan();
};
$('route-to').onchange = () => {
  setNotice('');
  refreshPlan();
};
$('swap').onclick = () => {
  const { from, to } = getSelection();
  $('route-from').value = to;
  $('route-to').value = from;
  refreshPlan();
};
$('lifts').onchange = event => {
  const { lift } = event.target.dataset;
  if (!lift) return;
  if (event.target.checked) closed.add(lift);
  else closed.delete(lift);
  archivedNotice = null;
  statusSnapshot = null;
  showArchive();
  showStatusSnapshot();
  $('reset').disabled = !closed.size;
  refreshPlan();
};
$('lifts').onclick = event => {
  if (!event.target.closest('#expand-lifts')) return;
  expandedLifts = !expandedLifts;
  showLifts();
  $('expand-lifts')?.focus({ preventScroll: true });
};
$('cases').onclick = event => {
  const button = event.target.closest('[data-case]');
  if (!button) return;
  selectedCase = Number(button.dataset.case);
  statusSnapshot = null;
  const item = exampleRoutes[selectedCase];
  setNotice('');
  selectStation(item.station, item).catch(reportError);
};
$('reset').onclick = () => {
  closed.clear();
  archivedNotice = null;
  statusSnapshot = null;
  showArchive();
  showStatusSnapshot();
  showLifts();
  refreshPlan();
};
$('import-status').onclick = () => $('status-file').click();
$('status-file').onchange = async ({ target }) => {
  const file = target.files[0];
  if (!file || !station) return;
  const version = stationVersion;
  $('import-status').disabled = true;
  try {
    const status = await workerCall('alertSnapshot', { id: station.id, json: await file.text() });
    if (version !== stationVersion) return;
    statusSnapshot = status;
    archivedNotice = null;
    closed = new Set(status.notices.map(notice => notice.lift));
    showArchive();
    showStatusSnapshot();
    showView('compare');
    await refreshPlan();
  } catch (error) {
    reportError(error);
  } finally {
    $('import-status').disabled = false;
    target.value = '';
  }
};
$('archive-alert').onchange = async ({ target }) => {
  const version = stationVersion;
  const entry = target.value;
  if (!entry) {
    if (archivedNotice) $('reset').click();
    return;
  }
  try {
    const replay = await workerCall('archive', { id: station.id, entry });
    if (version !== stationVersion || target.value !== entry) return;
    archivedNotice = replay.selected;
    statusSnapshot = null;
    closed = new Set(replay.closed);
    showArchive();
    showStatusSnapshot();
    await refreshPlan();
  } catch (error) { reportError(error); }
};
$('budget').onchange = () => refreshPlan(activeFailure?.edge);
$('pace').onchange = () => refreshPlan(activeFailure?.edge);
$('failure').onchange = event => setFailure(event.target.value);
$('rail-view').onclick = event => {
  const button = event.target.closest('[data-rail-choice]');
  if (!button || railChoice === button.dataset.railChoice) return;
  railChoice = button.dataset.railChoice;
  showSummary();
  showRail();
  $('rail-view').querySelector(`[data-rail-choice="${railChoice}"]`)?.focus({ preventScroll: true });
};
$('chart-pins').onclick = event => {
  const button = event.target.closest('[data-failure]');
  if (button) {
    const id = button.dataset.failure;
    setFailure(id);
    [...$('chart-pins').querySelectorAll('button')].find(pin => pin.dataset.failure === id)?.focus({ preventScroll: true });
  }
};
document.addEventListener('click', async event => {
  const action = event.target.closest('button');
  if (!action) return;
  if (action.dataset.view) showView(action.dataset.view);
  if (action.hasAttribute('data-trace-map')) {
    if (view !== 'rail') showView('rail');
    $('trace-rail')?.click();
  }
  if (action.hasAttribute('data-replay')) playReplay();
  if (action.hasAttribute('data-restart')) playReplay(true);
  if (action.dataset.replayStep) showReplayStep(action.dataset.replayStep);
  if (action.dataset.selectReplay) {
    $('inspector').close();
    const selection = setFailure(action.dataset.selectReplay);
    const version = planVersion;
    await selection;
    if (version !== planVersion || activeFailure?.edge !== action.dataset.selectReplay) return;
    playReplay(true);
    $('summary').querySelector('[data-replay]')?.focus({ preventScroll: true });
  }
  if (action.dataset.openRail) {
    $('inspector').close();
    railChoice = action.dataset.openRail;
    showView('rail');
  }
  if (action.dataset.toggleLift) {
    const id = action.dataset.toggleLift;
    if (closed.has(id)) closed.delete(id);
    else closed.add(id);
    archivedNotice = null;
    statusSnapshot = null;
    showArchive();
    showStatusSnapshot();
    await refreshPlan();
  }
  if (action.dataset.budget) {
    const budget = $('budget');
    if (![...budget.options].some(option => option.value === action.dataset.budget)) {
      budget.add(new Option(`Up to ${timeText(Number(action.dataset.budget))}`, action.dataset.budget));
    }
    budget.value = action.dataset.budget;
    $('inspector').close();
    await refreshPlan(activeFailure?.edge);
  }
});
$('inspector').onclose = () => { detail = ''; };
$('open-controls').onclick = () => $('controls-dialog').showModal();
$('expand-floors').onclick = () => {
  exploded = !exploded;
  $('expand-floors').textContent = exploded ? 'Exploded' : 'Stacked';
  $('expand-floors').setAttribute('aria-pressed', String(exploded));
  renderStationModel();
};
$('floor-focus').onchange = ({ target }) => {
  focusedFloor = target.value;
  renderStationModel();
};
function updatePanMode() {
  const pan = $('pan-camera').getAttribute('aria-pressed') === 'true';
  stationScene?.setPanMode(pan);
}
$('pan-camera').onclick = () => {
  const button = $('pan-camera');
  button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
  updatePanMode();
};
const sceneHome = $('scene-workspace').parentElement;
const sceneSidebar = $('scene-workspace').nextElementSibling;
$('expand-view').onclick = () => {
  const dialog = $('scene-dialog');
  if (dialog.open) {
    dialog.close();
    return;
  }
  dialog.append($('scene-workspace'));
  dialog.showModal();
  showReplayControls();
  const button = $('expand-view');
  button.querySelector('.expand-label').textContent = 'Close';
  button.title = 'Close enlarged view';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', 'true');
  button.focus();
};
$('scene-dialog').onclose = () => {
  sceneHome.insertBefore($('scene-workspace'), sceneSidebar);
  showReplayControls();
  const button = $('expand-view');
  button.querySelector('.expand-label').textContent = 'Enlarge';
  button.title = 'Enlarge view';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', 'false');
  button.focus({ preventScroll: true });
};
document.querySelector('.scene-mode').onclick = event => {
  const button = event.target.closest('[data-scene]');
  if (!button) return;
  selectScene(button.dataset.scene);
};
$('reset-camera').onclick = () => {
  if (focusedFloor !== '') {
    focusedFloor = '';
    renderStationModel();
  } else stationScene?.resetView();
};
$('share').onclick = async () => {
  const href = scenarioUrl();
  history.replaceState(null, '', href);
  try {
    await navigator.clipboard.writeText(href);
    setNotice('Scenario link copied.', 'success');
  } catch {
    setNotice('Scenario saved in the address bar. Copy the URL to share it.', 'success');
  }
};
$('report').onclick = exportBrief;
$('import-button').onclick = () => $('import-file').click();
$('import-file').onchange = async event => {
  const [file] = event.target.files;
  if (!file) return;
  $('import-button').disabled = true;
  $('workspace').inert = true;
  setNotice('Opening pathways from the GTFS file…');
  try {
    const bytes = await file.arrayBuffer();
    const payload = await workerCall('import', { bytes }, [bytes]);
    selectedCase = -1;
    setupSource(payload, false);
    await selectStation(payload.stations.find(s => s.lifts)?.id || payload.stations[0].id);
    setNotice(`${payload.stations.length} stations available from this GTFS feed.`, 'success');
  } catch (error) {
    reportError(error);
  } finally {
    $('import-button').disabled = false;
    $('workspace').inert = false;
    event.target.value = '';
  }
};
new ResizeObserver(showElapsed).observe($('chart'));

async function start() {
  const url = new URL(`${import.meta.env.BASE_URL}data/mbta.json`, document.baseURI).href;
  const archiveUrl = new URL(`${import.meta.env.BASE_URL}data/mbta-alerts.json`, document.baseURI).href;
  const timetableUrl = new URL(`${import.meta.env.BASE_URL}data/mbta-timetable.json`, document.baseURI).href;
  setupSource(await workerCall('sample', { url, archiveUrl, timetableUrl }), true);
  const hash = new URLSearchParams(location.hash.slice(1));
  const station = hash.get('station');
  if (stations.some(item => item.id === station)) {
    const budget = hash.get('budget');
    if (/^\d+$/.test(budget || '') && Number(budget) <= 300 && ![...$('budget').options].some(option => option.value === budget)) {
      $('budget').add(new Option(`Up to ${timeText(Number(budget))}`, budget));
    }
    for (const input of ['budget', 'pace']) {
      if ([...$(input).options].some(option => option.value === hash.get(input))) $(input).value = hash.get(input);
    }
    await selectStation(station, {
      from: hash.get('from'), to: hash.get('to'), closed: hash.get('closed')?.split(','), failure: hash.get('failure'),
      notice: hash.get('notice'), runRail: ['1', 'agency'].includes(hash.get('rail')), railChoice: hash.get('rail')
    });
  } else {
    selectedCase = 0;
    await selectStation(exampleRoutes[0].station, exampleRoutes[0]);
  }
}
start().catch(error => {
  engineStatus('Relate startup issue');
  $('workspace').setAttribute('aria-busy', 'false');
  reportError(error);
});
