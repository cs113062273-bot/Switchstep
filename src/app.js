import '@fontsource-variable/manrope';
import './style.css';
import './spatial.css';
import './analysis.css';
import './workbench.css';
import { drawProfile, timeText } from './profile.js';
import { ANY_EXIT } from './routing.js';
import { MBTA_ALERTS } from './alert-snapshot.js';
import { serviceClock } from './timetable.js';
import { connectivityMatrix, directions, frontierChart, html, railDiagram, relationRows, stationRouteDiagram } from './analysis-ui.js';

const $ = id => document.getElementById(id);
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
  chevron: '<path d="m6 9 6 6 6-6"/>',
  layers: '<path d="m3 11 9-5 9 5-9 5-9-5zm0 4 9 5 9-5"/>',
  examples: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16m-9 0v11"/>',
  tools: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="#101f29"/><circle cx="15" cy="12" r="2" fill="#101f29"/><circle cx="10" cy="18" r="2" fill="#101f29"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>'
};
const icon = name => `<svg class="ico" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
document.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); });

const defaultRouting = { budget: 60, pace: .9 };
const exampleRoutes = [
  { label: 'Surprise elevator failure', detail: 'South Station · #754', station: 'place-sstat', from: 'door-sstat-bus',
    to: 'NEC-2287-04', closed: [], failure: 'sstat-1850' },
  { label: 'Station reroute', detail: 'Downtown Crossing · #999', station: 'place-dwnxg', from: '70078', to: '70021', closed: ['999'] },
  { label: 'Multiple elevator closures', detail: 'Government Center · #720 / #721', station: 'place-gover', from: 'door-gover-main',
    to: '70040', closed: ['720', '721'] },
  { label: 'Historical elevator outage', detail: 'South Station · Nov 28 · #926', station: 'place-sstat', from: 'door-sstat-outmainelev',
    to: 'NEC-2287-04', notice: '1047953-926-1795898822-1795903861' },
  { label: 'Rail turnback recovery', detail: 'Revere Beach · #885', station: 'place-rbmnl', from: '70058', to: ANY_EXIT, notice: '1047077' },
  { label: 'Conflicting accessibility records', detail: 'Copley · #977 closure · #976 disputed', station: 'place-coecl', from: '70155', to: ANY_EXIT, notice: '1047601' }
];

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let requestId = 0;
worker.onmessage = ({ data: { id, result, error } }) => {
  const call = pending.get(id);
  if (!call) return;
  pending.delete(id);
  call.cleanup();
  if (error) call.reject(new Error(error));
  else call.resolve(result);
};
worker.onerror = event => {
  for (const call of pending.values()) {
    call.cleanup();
    call.reject(new Error(event.message || 'The Relate worker stopped.'));
  }
  pending.clear();
};
function workerCall(type, payload = {}, transfer = [], signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const id = ++requestId;
    const abort = () => {
      pending.delete(id);
      worker.postMessage({ cancel: id });
      reject(signal.reason);
    };
    const cleanup = () => signal?.removeEventListener('abort', abort);
    signal?.addEventListener('abort', abort, { once: true });
    pending.set(id, { resolve, reject, cleanup });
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
let stationRequest, planRequest, searchRequest;
let view = 'compare';
let recoveryIndex = 0;
let riskIndex = -1;
let evidenceSource = 'planned';
let directionEdge = '';
let dependencyEdges = new Map();
let impactLiftId = '';
let matrixDirection = 'toPlatform';
let previewLifts = new Map();
let analysisScroll = new Map();
let analysisDisclosures = new Map();
let previews = new Set();
let cameraStates = new Map();
let renderedScene = '';
let scenarioKey = '';
let switchingScenario = false;
const rememberedScenarios = new Map();
let settingsDraft;
let applyingSettings = false;
let sceneMode = 'model';
let modelFallback = false;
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
let railAnimations = [];
let railProgress;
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
function reportDataError(error) {
  if (!$('data-dialog').open) { reportError(error); return; }
  $('data-error').textContent = error.message;
  $('data-error').hidden = false;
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
function positiveTime(seconds) {
  return `+${timeText(seconds)}`;
}
function engineStatus(text) {
  $('runtime').innerHTML = `<i></i> ${html(text)}`;
}

function cases() {
  $('open-examples').hidden = $('open-examples').disabled = !sample;
  if (!sample) return;
  const panel = $('cases');
  const group = (title, first, last) => `<section><h3>${title}</h3>
    ${exampleRoutes.slice(first, last).map((item, offset) => {
      const index = first + offset;
      const key = `case:${index}`;
      const saved = rememberedScenarios.has(key) || scenarioKey === key && station && result;
      return `<div class="example-row">
        <button class="case" type="button" data-case="${index}" aria-pressed="${index === selectedCase}">
          <span><strong>${html(item.label)}</strong><small>${html(item.detail)}</small></span>
          <span class="case-action">${saved ? 'Resume' : 'Load'} ${icon('arrow')}</span>
        </button>
        ${saved ? `<button class="reset-example" type="button" data-reset-case="${index}" aria-label="Reset example · ${html(item.label)}">Reset example</button>` : ''}
      </div>`;
    }).join('')}</section>`;
  if (!panel.childElementCount || $('examples-dialog').open) {
    panel.innerHTML = group('Simulated disruptions', 0, 3) + group('Recorded MBTA incidents', 3, 6);
  } else {
    for (const button of panel.querySelectorAll('[data-case]')) button.setAttribute('aria-pressed', String(Number(button.dataset.case) === selectedCase));
  }
}

function showJourneyContext() {
  const { from, to } = getSelection();
  $('journey-from').textContent = station && from ? pointName(from) : '—';
  $('journey-to').textContent = station && to ? pointName(to) : '—';
  for (const [key, point] of [['from', from], ['to', to]]) {
    const kind = pointMap.get(point)?.kind?.toLowerCase();
    $(`journey-${key}-label`).textContent = (key === 'from' ? 'From' : 'To') + (kind ? ` · ${kind}` : '');
  }
  const control = $('open-outage');
  control.dataset.source = archivedNotice ? 'archived' : statusSnapshot ? 'imported' :
    activeFailure || closed.size ? 'simulated' : 'none';
  const ids = [...closed].map(id => liftMap.get(id)?.inferred ? compactLift(liftMap.get(id)) : '#' + id);
  const failure = activeFailure && (liftMap.get(activeFailure.facility)?.inferred
    ? compactLift(liftMap.get(activeFailure.facility)) : '#' + activeFailure.facility);
  const asOf = statusSnapshot && ` · ${noticeDate(statusSnapshot.at)} ET`;
  $('outage-value').textContent = archivedNotice ? `Archived notice · #${archivedNotice.lift} · ${archiveDay.format(archivedNotice.start * 1000)}` :
    statusSnapshot ? `Imported alerts · ${closed.size} closed${asOf}` :
      failure ? `Surprise failure · ${failure}${closed.size ? ` · ${closed.size} already closed` : ''}` :
        ids.length ? `Simulated · ${ids.length > 2 ? ids.length + ' lifts closed' : ids.join(' / ') + ' closed'}` :
          station ? 'No outages applied' : '—';
}

function setJourneyControls(disabled) {
  for (const id of ['open-journey', 'open-outage', 'open-data']) $(id).disabled = disabled;
}

function setupSource(payload, isSample) {
  ({ stations, source } = payload);
  rememberedScenarios.clear();
  scenarioKey = '';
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
  const names = new Map();
  for (const point of station.choices) {
    const name = pointName(point.id);
    names.set(name, (names.get(name) || 0) + 1);
  }
  const options = station.choices.map(point => {
    const name = pointName(point.id);
    const qualifier = names.get(name) > 1 && point.level !== 'Level unspecified' ? ` · ${point.level}` : '';
    return `<option value="${html(point.id)}">${html(name + qualifier)}</option>`;
  }).join('');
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
  const closures = settingsDraft?.closed || closed;
  const impacts = new Map((result?.impacts || []).map(item => [item.id, item]));
  const fastest = new Set(result?.fastest?.attempts.map(item => item.facility) || []);
  const sorted = [...station.lifts].sort((a, b) =>
    Number(closures.has(b.id)) - Number(closures.has(a.id)) || Number(fastest.has(b.id)) - Number(fastest.has(a.id)));
  const visible = expandedLifts ? sorted : sorted.slice(0, Math.max(3, closures.size));
  const remaining = sorted.length - visible.length;
  $('equipment-meta').firstElementChild.textContent = 'Close elevators before departure';
  $('reset').disabled = closures.size === 0;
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
    return `<label class="lift-row" title="${html(lift.detail)}"><span class="lift-text"><b>${html(lift.inferred ? 'PAIR' : '#' + lift.id)}</b><strong>${html(compactLift(lift))}</strong>${hint ? `<small class="impact">${html(hint)}</small>` : ''}</span><input class="toggle" type="checkbox" role="switch" data-lift="${html(lift.id)}" aria-label="Close ${html(liftText(lift.id))}" ${closures.has(lift.id) ? 'checked' : ''}></label>`;
  }).join('') + (remaining || expandedLifts ? `<button type="button" class="text-button expand-lifts" id="expand-lifts" aria-expanded="${expandedLifts}">${expandedLifts ? 'Show fewer elevators' : `Show ${remaining} more ${remaining === 1 ? 'elevator' : 'elevators'}`}</button>` : '')
    : '<p class="empty">This station has no mapped elevators.</p>';
  $('lifts').scrollTop = scroll;
  if (focused) [...$('lifts').querySelectorAll('input')].find(node => node.dataset.lift === focused)?.focus({ preventScroll: true });
}

const formatDate = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const archiveDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
function noticeDate(timestamp) { return formatDate.format(new Date(timestamp * 1000)); }
function showArchive() {
  $('outage-mode').querySelector('[value=archived]').disabled = !station.alerts.length;
  $('archive-alert').innerHTML = '<option value="">Choose an archived notice</option>' + station.alerts.map(item =>
    `<option value="${html(item.entry)}">${html(noticeDate(item.start))} ET · Elevator #${html(item.lift)}</option>`).join('');
  $('archive-alert').value = archivedNotice?.entry || '';
  $('archive-status').hidden = !archivedNotice;
  $('archive-status').textContent = archivedNotice ? `${archivedNotice.basis} · alert #${archivedNotice.id} · recorded conditions` : '';
  $('outage-mode').value = archivedNotice ? 'archived' : statusSnapshot ? 'snapshot' : 'simulated';
  updateOutageDraft();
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

function routeSignature(route) {
  return route?.edges.map(edge => edge.id || `${edge.from}:${edge.to}:${edge.start}`).join('|');
}

function recoverySignature(option) {
  return option && `${option.kind}:${option.from}:${option.to}:${routeSignature(option.route)}`;
}

function rememberCamera() {
  if (!renderedScene || !stationScene || !scenarioKey) return;
  const pose = stationScene.saveCamera();
  if (pose) cameraStates.set(renderedScene, pose);
}

function planPresentation() {
  return {
    recovery: recoverySignature(selectedRecovery()), risk: routeSignature(result?.frontier[riskIndex]),
    directionEdge, evidenceSource, failure: activeFailure?.edge, approach: routeSignature(result?.fastest),
    detour: routeSignature(activeFailure?.recovery), replayElapsed, replayPhase
  };
}

function rememberScenario() {
  if (!scenarioKey || !station || !result || switchingScenario) return;
  rememberCamera();
  rememberDisclosures();
  analysisScroll.set(view, window.scrollY);
  rememberedScenarios.set(scenarioKey, {
    ...getSelection(), closed: [...closed], notice: archivedNotice?.entry, failure: activeFailure?.edge,
    statusSnapshot, inspectedLift, impactLiftId, focusedFloor, exploded, railChoice,
    presentation: planPresentation(), railProgress: currentRailProgress(), cameraStates, analysisScroll, analysisDisclosures, previews, dependencyEdges, previewLifts
  });
}

function restoreAnalysisPosition() {
  window.scrollTo({ top: analysisScroll.get(view) || 0, behavior: 'instant' });
}

function showLoading(message) {
  const loader = $('workspace-loading');
  loader.hidden = !message;
  loader.textContent = message || '';
  document.querySelector('.scene-body').inert = !!message;
  $('toggle-preview').inert = !!message;
}

async function selectStation(id, preferred = {}, key = `station:${id}`, reset = false) {
  if (!reset && scenarioKey === key && station && !switchingScenario && (!preferred.from || preferred.from === getSelection().from)) return;
  rememberScenario();
  if (reset) rememberedScenarios.delete(key);
  const saved = rememberedScenarios.get(key);
  const requestedFrom = preferred.from;
  const differentOrigin = saved && requestedFrom && key.startsWith('station:') && requestedFrom !== saved.from;
  const configuration = saved ? { ...preferred, ...saved, ...(differentOrigin ? { from: requestedFrom } : {}) } : preferred;
  const version = ++stationVersion;
  stationRequest?.abort();
  planRequest?.abort();
  stationRequest = new AbortController();
  const { signal } = stationRequest;
  planVersion++;
  visualRequest++;
  scenarioKey = key;
  modelFallback = false;
  switchingScenario = true;
  stopReplay();
  stopRailTrace();
  railProgress = saved?.railProgress;
  delete $('rail-view').dataset.route;
  stationScene?.cancelFocus();
  renderedScene = '';
  station = result = activeFailure = null;
  inspectedLift = impactLiftId = directionEdge = '';
  dependencyEdges = saved?.dependencyEdges || new Map();
  cameraStates = saved?.cameraStates || new Map();
  analysisScroll = saved?.analysisScroll || new Map();
  analysisDisclosures = saved?.analysisDisclosures || new Map();
  previews = saved?.previews || new Set();
  previewLifts = saved?.previewLifts || new Map();
  focusedFloor = saved?.focusedFloor || '';
  exploded = saved?.exploded ?? true;
  $('expand-floors').textContent = exploded ? 'Exploded' : 'Stacked';
  $('expand-floors').setAttribute('aria-pressed', String(exploded));
  const name = stations.find(item => item.id === id)?.name || 'Station';
  $('station-title').textContent = name;
  $('journey-from-label').textContent = 'From';
  $('journey-to-label').textContent = 'To';
  $('journey-from').textContent = 'Loading pathways…';
  $('journey-to').textContent = '—';
  $('outage-value').textContent = 'Loading…';
  $('open-outage').dataset.source = 'none';
  $('summary').innerHTML = '<p>Loading journey outcome…</p>';
  $('pan-camera').disabled = $('reset-camera').disabled = true;
  $('toggle-preview').disabled = true;
  $('workspace').setAttribute('aria-busy', 'true');
  setJourneyControls(true);
  $('share').disabled = $('report').disabled = true;
  $('lifts').inert = true;
  showLoading(`Loading ${name}…`);
  cases();
  restoreAnalysisPosition();
  try {
    const data = await workerCall('station', { id }, [], signal);
    if (version !== stationVersion) return;
    station = data;
    pointMap = new Map(data.points.map(item => [item.id, item]));
    liftMap = new Map(data.lifts.map(item => [item.id, item]));
    archivedNotice = null;
    statusSnapshot = saved?.statusSnapshot || (configuration.followSnapshot ? statusSnapshot : null);
    expandedLifts = false;
    closed = new Set((configuration.closed || []).filter(id => liftMap.has(id)));
    const selectedNotice = station.alerts.find(alert => alert.entry === configuration.notice || alert.id === configuration.notice);
    if (selectedNotice) {
      const recorded = await workerCall('archive', { id, entry: selectedNotice.entry }, [], signal);
      if (version !== stationVersion) return;
      archivedNotice = recorded.selected;
      closed = new Set(recorded.closed);
    } else if (statusSnapshot && !saved) {
      const status = await workerCall('statusStation', { id }, [], signal);
      if (version !== stationVersion) return;
      statusSnapshot = status;
      closed = new Set(status.notices.map(notice => notice.lift));
    }
    inspectedLift = liftMap.has(configuration.inspectedLift) ? configuration.inspectedLift : '';
    impactLiftId = liftMap.has(configuration.impactLiftId) ? configuration.impactLiftId : '';
    $('station-title').textContent = station.name;
    document.title = `${station.name} · Switchstep`;
    routeOptions(configuration.from, configuration.to);
    if (configuration.budget != null) setBudget(configuration.budget);
    if (configuration.pace != null) $('pace').value = configuration.pace;
    $('route-from').disabled = $('route-to').disabled = false;
    $('lifts').inert = false;
    showArchive();
    showStatusSnapshot();
    await refreshPlan(differentOrigin ? '' : configuration.failure || '',
      differentOrigin ? null : configuration.presentation, configuration.railChoice);
    if (version === stationVersion) restoreAnalysisPosition();
  } catch (error) {
    if (version !== stationVersion) return;
    station = result = activeFailure = null;
    $('workspace').setAttribute('aria-busy', 'false');
    $('journey-from').textContent = 'Pathways unavailable';
    $('journey-to').textContent = '—';
    $('outage-value').textContent = '—';
    $('open-data').disabled = !source;
    showLoading('Station pathways could not be loaded. Choose a station to retry.');
    reportError(error);
  } finally {
    if (version === stationVersion) switchingScenario = false;
  }
}

function getSelection() { return settingsDraft?.saved || readSettings(); }

function readSettings() {
  return { from: $('route-from').value, to: $('route-to').value, budget: Number($('budget').value), pace: Number($('pace').value) };
}

function setBudget(seconds) {
  const select = $('budget');
  const value = String(seconds);
  if (![...select.options].some(option => option.value === value)) select.add(new Option(`Up to ${timeText(seconds)}`, value));
  select.value = value;
}

function syncOptions(from, to) {
  const otherExit = station.choices.some(point => point.kind === 'Entrance' && point.id !== from);
  for (const option of $('route-to').options) option.disabled = option.value === from || (option.value === ANY_EXIT && !otherExit);
  for (const option of $('route-from').options) option.disabled = option.value === to || (to === ANY_EXIT &&
    !station.choices.some(point => point.kind === 'Entrance' && point.id !== option.value));
}

function restorePlanPresentation(previous) {
  const options = recoveryOptions();
  recoveryIndex = Math.max(0, options.findIndex(option => recoverySignature(option) === previous?.recovery));
  directionEdge = options[recoveryIndex]?.route.edges.some(edge => edge.id === previous?.directionEdge)
    ? previous.directionEdge : '';
  riskIndex = previous?.risk == null ? -1 : (result?.frontier || []).findIndex(route => routeSignature(route) === previous.risk);
  evidenceSource = previous?.evidenceSource || 'planned';
}

async function refreshPlan(failure = '', previous = planPresentation(), railSelection = railChoice) {
  if (!station) return;
  const { from, to, budget, pace } = getSelection();
  $('swap').disabled = to === ANY_EXIT;
  syncOptions(from, to);
  const version = ++planVersion;
  planRequest?.abort();
  planRequest = new AbortController();
  const { signal } = planRequest;
  const initialLoad = switchingScenario;
  if (!initialLoad) rememberCamera();
  railResult = null;
  railStatus = '';
  railChoice = 'modeled';
  cancelAnimationFrame(replayFrame);
  railProgress = currentRailProgress();
  stopRailTrace();
  $('workspace').setAttribute('aria-busy', 'true');
  if (!initialLoad) showLoading('Updating journey…');
  setJourneyControls(true);
  const request = { id: station.id, from, to, budget, pace, closed: [...closed], entry: archivedNotice?.entry, failure, includeConnectivity: true };
  try {
    const next = await workerCall('plan', request, [], signal);
    if (version !== planVersion) return;
    result = next;
    modelFallback = false;
    activeFailure = next.recovery.incident || null;
    const sameReplay = activeFailure && previous?.failure === activeFailure.edge &&
      previous.approach === routeSignature(result.fastest) && previous.detour === routeSignature(activeFailure.recovery);
    if (sameReplay) {
      replayPhase = previous.replayPhase;
      replayElapsed = previous.replayElapsed;
      replayState = replayPhase && replayPhase !== 'complete' ? 'paused' : '';
    } else stopReplay();
    restorePlanPresentation(previous);
    showJourneyContext();
    $('share').disabled = !sample || !!statusSnapshot;
    $('report').disabled = false;
    showLoading('');
    if (next.recovery.railStatus === 'pending') railStatus = 'loading';
    render();
    if (railStatus === 'loading') {
      try {
        const routed = await workerCall('plan', { ...request, rail: true }, [], signal);
        if (version !== planVersion) return;
        const currentChoice = recoverySignature(selectedRecovery());
        result = routed;
        railResult = routed.recovery.timetable;
        railStatus = 'ready';
        restorePlanPresentation(previous?.recovery || currentChoice ? {
          ...previous, recovery: currentChoice || previous?.recovery,
          risk: routeSignature(routed.frontier[riskIndex]), directionEdge
        } : previous);
        if (railSelection === 'agency' && railResult?.agency?.witness) {
          const agency = recoveryOptions().findIndex(option => option.route === railResult.agency.witness);
          if (!previous?.recovery && agency >= 0) recoveryIndex = agency;
          railChoice = 'agency';
        }
        render();
      } catch (error) {
        if (version !== planVersion) return;
        railStatus = 'error';
        renderAnalysis();
        reportError(error);
      }
    }
  } catch (error) {
    if (version !== planVersion) return;
    if (failure && error.message === 'The selected failure is absent from the fastest route.') {
      return refreshPlan('', previous, railSelection);
    }
    result = null;
    activeFailure = null;
    stopReplay();
    $('share').disabled = $('report').disabled = true;
    showLoading('');
    render();
    reportError(error);
  } finally {
    if (version === planVersion) {
      setJourneyControls(!station);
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
      <span aria-hidden="true">${replayState === 'playing' ? 'Ⅱ' : '▶'}</span> ${label}</button>`;
  } else if (route?.rides) {
    content = `<h2><strong>${timeText(route.seconds)}</strong><span>to ${pointMap.get(route.end)?.kind === 'Platform' ? 'the platform' : 'a mapped exit'}</span></h2><p class="summary-copy">${route.rides} scheduled ${route.rides === 1 ? 'ride' : 'rides'} · Arrival ${serviceClock(route.arrival)} ET</p>`;
    action = '<button type="button" class="summary-action" data-view="options">View rail recovery</button>';
  } else if (result?.fastest) {
    const incident = worstIncident();
    content = `<h2><strong>${timeText(result.fastest.seconds)}</strong><span>mapped transfer</span></h2>
      <p class="summary-copy">${incident ? 'Test a lift on the fastest route.' : 'This journey uses no mapped elevators.'}</p>`;
    if (incident) action = `<button type="button" class="summary-action" data-select-replay="${html(incident.edge)}"><span aria-hidden="true">▶</span> Replay elevator failure</button>`;
  } else if (result) {
    const conflict = archivedNotice?.conflicts?.some(item => item.reason === 'inaccessible_endpoint');
    content = `<h2>${conflict ? 'MBTA and GTFS disagree about access' : 'The direct route is disconnected'}</h2>
      <p class="summary-copy">${conflict ? 'Review the public directions and the blocked GTFS records.' : `${result.stationImpact.loss.count} mapped station connections lost in this scenario.`}</p>
      ${result.restoration && !conflict ? `<p>Reopening ${html(result.restoration.facilities.map(id => '#' + id).join(' and '))} would restore the requested route.</p>` : ''}`;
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

function optionTitle(option) {
  if (option.kind === 'rail') return option.followsAdvisory ? 'Published rail recovery' : 'Rail recovery';
  return { station: activeFailure || closed.size ? 'Station reroute' : 'Mapped station route',
    exit: 'Alternate exit', entrance: 'Alternate entrance' }[option.kind];
}

function recoveryOptions() { return result?.recovery.options || []; }
function selectedRecovery() { return recoveryOptions()[recoveryIndex]; }

function walkingTime(route) {
  return route.edges.filter(edge => !edge.facility && edge.type !== 'ride')
    .reduce((seconds, edge) => seconds + (edge.seconds ?? edge.end - edge.start), 0);
}

function optionLifts({ requiredLifts }) {
  return requiredLifts.map(id => liftMap.get(id)?.inferred ? compactLift(liftMap.get(id)) : '#' + id).join(', ') || 'None';
}

function analysisEmpty(title, message, action = 'Edit journey') {
  return `<section class="analysis-empty"><h3>${title}</h3><p>${message}</p>
    <button type="button" class="button subtle" data-configure>${action}</button></section>`;
}

function recoveryOverview(option) {
  const stops = [
    { label: 'Start', name: pointName(option.from) },
    ...option.route.edges.filter(edge => edge.facility).map(edge => ({
      label: liftMap.get(edge.facility)?.inferred ? 'Elevator' : `Lift #${edge.facility}`,
      name: compactLift(liftMap.get(edge.facility))
    })),
    { label: 'Arrive', name: pointName(option.to) }
  ];
  return `<ol class="route-overview" aria-label="Selected route overview">
    ${stops.map(({ label, name }) => `<li><span>${html(label)}</span><strong>${html(name)}</strong></li>`).join('')}
  </ol>`;
}

function showOptions() {
  const panel = $('options-view');
  const recovery = result?.recovery;
  if (!recovery) {
    panel.innerHTML = analysisEmpty('No journey to recover', 'Choose an origin and destination to calculate routes.');
    return;
  }
  const options = recovery.options;
  const chosen = selectedRecovery();
  const headline = option => timeText(option.conditional ? option.route.seconds : option.totalSeconds);
  const status = {
    pending: railStatus === 'error' ? 'The archived timetable could not be loaded.' : 'Checking the archived timetable…',
    no_scheduled_route: 'The archived timetable found no mapped recovery within two rides and 90 minutes.'
  }[recovery.railStatus];
  const assistance = recovery.assistance ? `<section class="assistance"><h3>Official assistance</h3>
    ${recovery.notice?.guidance && !archivedNotice?.conflicts?.length ? `<p>${html(recovery.notice.guidance)}</p>` : ''}
    <a href="${recovery.assistance.alerts}" target="_blank" rel="noopener">MBTA accessibility alerts</a>
    <a href="${recovery.assistance.contact}" target="_blank" rel="noopener">MBTA customer support</a></section>` : '';
  if (!chosen) {
    panel.innerHTML = status && railStatus === 'loading' ? `<p role="status">${status}</p>` :
      analysisEmpty('No mapped step-free recovery', 'Try changing the outage or the journey endpoints.') + (status ? `<p role="status">${status}</p>` : '') + assistance;
    return;
  }

  const fromLanding = recovery.incident && !chosen.conditional;
  const candidates = options.length > 1 ? `<div class="recovery-options" aria-label="Compare recovery options">${options.map((option, index) => `
    <button type="button" class="recovery-option" data-option="${index}" aria-pressed="${index === recoveryIndex}">
      <strong>${html(optionTitle(option))}</strong><time>${headline(option)}</time>
      <span>${html(pointName(option.kind === 'entrance' ? option.from : option.to))}</span>
      <small>${option.conditional ? 'Mapped portion · Street connection unknown' : option.route.rides ? 'Scheduled journey' : 'Total journey'}</small>
      <small class="candidate-facts">${option.route.rides ?
        `Station paths ${timeText(option.walkingSeconds)} · Wait ${timeText(option.waitingSeconds)} · ${option.route.rides - 1} ${option.route.rides === 2 ? 'transfer' : 'transfers'}` :
        `Walk ${timeText(walkingTime(option.route))} · ${option.requiredLifts.length ? 'Lifts ' + html(optionLifts(option)) : 'No lifts'}`}</small>
    </button>`).join('')}</div>` : '';
  panel.innerHTML = `<div class="recovery-workspace ${options.length === 1 ? 'single-recovery' : ''}">
    <aside class="recovery-sidebar" aria-label="Recovery options and timing">
      ${candidates ? '<h2>Recovery options</h2>' + candidates : ''}
      <section class="selected-recovery" aria-label="Selected route times">
        ${candidates ? '' : `<h2>${html(optionTitle(chosen))}</h2>`}
        <strong class="option-total">${headline(chosen)}</strong>
        <p>${chosen.conditional ? 'Mapped portion only' : 'Total from original departure'}</p>
        <dl class="route-facts">
          ${recovery.incident ? `<div><dt>Elapsed before closure</dt><dd>${timeText(recovery.incident.prefix)}</dd></div>` : ''}
          ${fromLanding ? `<div><dt>Remaining from landing</dt><dd>${timeText(chosen.route.seconds)}</dd></div>` : ''}
          <div><dt>${fromLanding ? 'Remaining walk' : 'Mapped walk'}</dt><dd>${timeText(walkingTime(chosen.route))}</dd></div>
          <div><dt>${fromLanding ? 'Remaining lifts' : 'Mapped lifts'}</dt><dd title="${html(chosen.requiredLifts.map(liftText).join(' · '))}">${html(optionLifts(chosen))}</dd></div>
          ${chosen.route.rides ? `<div><dt>Train transfers</dt><dd>${Math.max(0, chosen.route.rides - 1)}</dd></div>` : ''}
        </dl>
        ${chosen.conditional ? '<p class="route-scope">Street connection time unknown</p>' : ''}
      </section>
      ${status ? `<p role="status">${status}</p>` : ''}
    </aside>
    <section class="recovery-detail" aria-label="Selected route and directions">
      ${chosen.conditional ? `<p class="route-scope">The mapped route ${chosen.kind === 'entrance'
        ? 'starts at the alternate entrance' : 'ends at the alternate exit'}. Confirm the outdoor connection and allow extra time.</p>` : ''}
      ${chosen.route.rides ? `<div id="rail-slot"></div><div class="analysis-subhead"><h3>Scheduled journey</h3><span>${html(railResult.date)}</span></div>
        <dl class="analysis-stats rail-stats"><div><dt>Station pathways</dt><dd>${timeText(chosen.walkingSeconds)}</dd></div><div><dt>Waiting</dt><dd>${timeText(chosen.waitingSeconds)}</dd></div><div><dt>On trains</dt><dd>${timeText(chosen.ridingSeconds)}</dd></div></dl>
        <ol class="rail-leg-list">${chosen.route.edges.map(edge => `<li><b>${html(edge.type === 'ride' ? `${edge.route} toward ${edge.headsign}` : edge.facility ? liftText(edge.facility) : 'Walkway')}</b>
        <small>${html(edge.type === 'ride' ? edge.fromPoint.stationName : edge.fromPoint.name)} →
        ${html(edge.type === 'ride' ? edge.toPoint.stationName : edge.toPoint.name)} · ${serviceClock(edge.start)}–${serviceClock(edge.end)} ET</small></li>`).join('')}</ol>` :
        `<h2 class="analysis-title">${fromLanding ? 'Route from the failed landing' : 'Selected route'}</h2>
        ${recoveryOverview(chosen)}<div id="route-preview-slot"></div>
        <div class="analysis-subhead"><h3>Directions</h3><span>${timeText(chosen.route.seconds)} mapped</span></div>
        ${directions(chosen.route, directionEdge, pointName, liftText)}`}
      ${assistance}
    </section>
  </div>`;
}

function plannedRoute() { return result?.recommended || result?.fastest; }

function preferredRisk(rows) {
  return Math.max(0, rows.findIndex(route => routeSignature(route) === routeSignature(plannedRoute())));
}

function riskBudgetControl() {
  return `<label class="risk-budget">Backup time budget
    <select id="risk-budget">${[...$('budget').options].map(option =>
      `<option value="${html(option.value)}" ${option.selected ? 'selected' : ''}>${html(option.textContent)}</option>`).join('')}</select></label>`;
}

$('frontier-view').addEventListener('change', async ({ target }) => {
  if (target.id !== 'risk-budget' || $('workspace').getAttribute('aria-busy') === 'true') return;
  setBudget(Number(target.value));
  await refreshPlan(activeFailure?.edge);
  if (view === 'frontier' && document.activeElement === document.body) $('risk-budget')?.focus({ preventScroll: true });
});

function showFrontier() {
  const panel = $('frontier-view');
  const rows = result?.frontier || [];
  if (!rows.length) {
    panel.innerHTML = riskBudgetControl() + analysisEmpty('No connected route', 'The current closures leave no mapped step-free route to compare.', 'Edit journey');
    return;
  }
  if (riskIndex < 0 || !rows[riskIndex]) riskIndex = preferredRisk(rows);
  const recommended = preferredRisk(rows);
  const label = row => {
    const index = rows.indexOf(row);
    if (rows.length === 1) return 'Only mapped route for these endpoints';
    return index === recommended && row.worst != null ? (index === 0 ? 'Fastest · recommended' : 'Recommended') : index === 0 ? 'Fastest' : `Option ${index + 1}`;
  };
  const row = rows[riskIndex];
  const applied = routeSignature(row) === routeSignature(plannedRoute());
  const lifts = [...new Set(row.edges.map(edge => edge.facility).filter(Boolean))];
  const saved = rows[0].worst == null || row.worst == null ? null : rows[0].worst - row.worst;
  panel.innerHTML = `<header class="analysis-title"><h2>Time and risk frontier</h2><p>Worst-case journey time when one elevator fails on arrival</p></header>
    <div class="risk-workspace ${rows.length === 1 ? 'single-risk' : ''}">
      ${rows.length > 1 ? `<div>${frontierChart(rows, riskIndex, label)}</div>` : ''}
      <section class="risk-selection" aria-label="Selected route">
        ${riskBudgetControl()}<h3>Selected route</h3><p class="risk-route-name">${html(label(row))}</p>
        <p class="risk-state" role="status">${applied ? 'In use for this journey' : 'Preview only'}</p>
        <dl class="analysis-stats">
          ${rows.length > 1 ? `<div class="risk-key"><dt>Extra time in normal service</dt><dd>${positiveTime(row.extra)}</dd></div>` : ''}
          ${saved > 0 ? `<div class="risk-key"><dt>Worst-case saving</dt><dd class="gain">${timeText(saved)}</dd></div>` :
            rows[0].worst == null && row.worst != null ? '<div><dt>Connectivity</dt><dd class="gain">Stays connected</dd></div>' : ''}
          <div><dt>Normal journey</dt><dd>${timeText(row.seconds)}</dd></div>
          <div><dt>Worst case</dt><dd>${row.worst == null ? 'No path' : timeText(row.worst)}</dd></div>
        </dl>
        ${row.worst == null ? '<p>A single elevator outage can disconnect this route.</p>' : ''}
        <h4>Required lifts</h4><p>${lifts.length ? html(lifts.map(liftText).join(' · ')) : 'None'}</p>
        ${applied ? '' : `<button type="button" class="button accent" data-apply-risk>Use this route</button>
          <p>Sets the backup time budget to ${timeText(row.extra)}.</p>`}
      </section>
    </div>
    ${rows.length > 1 ? `<details class="analysis-extra"><summary>Frontier data</summary>
      <table class="frontier-table"><thead><tr><th scope="col">Route</th><th scope="col">Normal</th><th scope="col">Extra</th><th scope="col">Worst case</th></tr></thead>
      <tbody>${rows.map((item, index) => `<tr><th scope="row"><button type="button" class="text-button" data-risk="${index}" aria-pressed="${riskIndex === index}">${html(label(item))}</button></th><td>${timeText(item.seconds)}</td><td>${positiveTime(item.extra)}</td><td>${item.worst == null ? 'Can disconnect' : timeText(item.worst)}</td></tr>`).join('')}</tbody></table>
    </details>` : ''}`;
}

function currentRailProgress() {
  if (railAnimations.length) return { route: railProgress.route, time: railAnimations[0].currentTime || 0 };
  return railProgress;
}

function stopRailTrace() {
  for (const animation of railAnimations) animation.cancel();
  railAnimations = [];
}

function updateTraceButton() {
  const button = $('trace-rail');
  if (!button) return;
  if (railAnimations.some(animation => animation.playState === 'running')) button.textContent = 'Pause trace';
  else if (railAnimations.some(animation => animation.playState === 'paused')) button.textContent = 'Resume trace';
  else button.textContent = railAnimations.length ? 'Replay trace' : 'Trace journey';
}

function traceRail(position = null) {
  const diagram = $('rail-view').querySelector('.directional-map');
  if (!diagram || reducedReplay.matches) return;
  if (position == null && railAnimations.some(animation => animation.playState === 'running')) {
    for (const animation of railAnimations) animation.pause();
  } else if (position == null && railAnimations.some(animation => animation.playState === 'paused')) {
    for (const animation of railAnimations) if (animation.playState === 'paused') animation.play();
  } else {
    stopRailTrace();
    railProgress = { route: recoverySignature(selectedRecovery()), time: 0 };
    const sequence = ['.rail-station-start', '.rail-out', '.rail-station-turn', '.rail-back', '.rail-station-end']
      .map(selector => diagram.querySelector(selector)).filter(Boolean);
    const duration = (sequence.length - 1) * 680 + 500;
    railAnimations = sequence.map((element, index) => {
      const start = index * 680 / duration;
      const end = Math.min(1, start + 500 / duration);
      const quiet = 'inset 0 0 0 1px transparent';
      const active = 'inset 0 0 0 1px #79c7e1';
      const animation = element.animate([{ boxShadow: quiet, offset: 0 }, { boxShadow: quiet, offset: start },
        { boxShadow: active, offset: (start + end) / 2 }, { boxShadow: quiet, offset: end },
        { boxShadow: quiet, offset: 1 }], { duration, fill: 'both' });
      if (position != null) {
        animation.currentTime = Math.min(position, duration);
        if (position < duration) animation.pause();
      }
      animation.onfinish = updateTraceButton;
      return animation;
    });
  }
  updateTraceButton();
}

function showRail() {
  const panel = $('rail-view');
  const option = selectedRecovery();
  const path = option?.route;
  if (!path?.rides) return;
  const key = recoverySignature(option);
  if (panel.dataset.route !== key) {
    stopRailTrace();
    panel.dataset.route = key;
    const rides = path.edges.filter(edge => edge.type === 'ride');
    const title = rides.length === 2 && rides[0].fromPoint.station === rides.at(-1).toPoint.station
      ? 'Change direction and return' : 'Scheduled rail detour';
    panel.innerHTML = `<header class="rail-head">
      <div><h3>${title}</h3><p>${html(railResult.date)} · Depart ${serviceClock(path.departure)} ET</p></div>
      <button id="trace-rail" class="button subtle" type="button" ${reducedReplay.matches ? 'hidden' : ''}>Trace journey</button>
      </header>${railDiagram(path, pointName)}
      <p>${option.followsAdvisory ? 'Matches the published MBTA direction. ' : ''}Archived timetable · live delays excluded</p>`;
    $('trace-rail').onclick = () => traceRail();
  }
  if (railProgress?.route === key && railProgress.time > 0 && !railAnimations.length) traceRail(railProgress.time);
}

function showFailure(available = result?.fastest?.attempts || [], selection = activeFailure?.edge || '') {
  const label = available.length ? 'No surprise outage' : 'No lift on the planned route';
  $('failure').innerHTML = `<option value="">${label}</option>` + available.map(item =>
    `<option value="${html(item.edge)}">${html(liftText(item.facility))}</option>`).join('');
  $('failure').disabled = !available.length;
  $('failure').value = available.some(item => item.edge === selection) ? selection : '';
}

function railPreview() { return view === 'options' && Boolean(selectedRecovery()?.route.rides); }

function previewRoute() {
  if (view === 'options') return selectedRecovery()?.route;
  if (view === 'frontier') return result?.frontier[riskIndex];
  if (view === 'evidence' && evidenceSource !== 'planned') {
    const { route } = evidenceRoute();
    return route?.rides ? null : route;
  }
  return null;
}

function evidenceRoute() {
  if (evidenceSource === 'risk') {
    const route = result?.frontier[riskIndex];
    if (route) return {
      route, from: getSelection().from,
      label: routeSignature(route) === routeSignature(plannedRoute()) ? 'Risk route in use' : 'Risk route preview'
    };
  }
  if (evidenceSource === 'recovery') {
    const option = selectedRecovery();
    if (option) return { route: option.route, from: option.from, label: `Recovery · ${optionTitle(option)}` };
  }
  const route = activeFailure?.recovery || plannedRoute() || result?.restoration;
  return {
    route, from: activeFailure?.recovery ? activeFailure.before : getSelection().from,
    label: activeFailure?.recovery ? 'Detour from the failed elevator' : route === result?.restoration ? 'Route if lifts reopen' : 'Route in use'
  };
}

function evidenceLift() {
  const inspected = previewLifts.get('evidence');
  if (inspected) return inspected;
  if (evidenceSource !== 'planned' && evidenceRoute().route) return null;
  return inspectedLift || activeFailure?.facility || [...closed][0] || result?.fastest?.attempts[0]?.facility;
}

function selectEvidenceSource(next, candidateChanged = false) {
  if (!candidateChanged && evidenceSource === next) return;
  evidenceSource = next;
  previewLifts.delete('evidence');
  dependencyEdges.delete('evidence');
}

function impactLift() {
  const lifts = result?.stationImpact.lifts || [];
  return lifts.find(row => row.id === impactLiftId) || lifts.find(row => row.id === inspectedLift) ||
    lifts.find(row => row.id === activeFailure?.facility) ||
    lifts.find(row => row.id === archivedNotice?.lift) ||
    lifts.filter(row => row.closed).sort((a, b) => b.impact.count - a.impact.count)[0] ||
    lifts.reduce((top, row) => !top || row.impact.count > top.impact.count ? row : top, null);
}

function hasPreview() {
  if (!result || railPreview()) return false;
  if (view === 'options' || view === 'frontier') return Boolean(previewRoute());
  return result.dependencies.length > 0 || Boolean(result.fastest || result.baseline);
}

function showStationDiagram() {
  const panel = $('route-schematic');
  if (!station || !result || panel.hidden) return;
  const { from } = getSelection();
  let origin = from;
  let route = result.fastest || result.baseline;
  let title = result.fastest ? 'Fastest step-free route' : result.baseline ? 'Route before closures' : 'No direct step-free route';
  let status = !result.fastest && result.baseline ? 'Blocked under the current outage scenario' : '';
  if (activeFailure) {
    title = 'Original route before failure';
    if (replayPhase === 'approach' || replayPhase === 'outage') {
      const index = result.fastest.edges.findIndex(edge => edge.id === activeFailure.edge);
      route = { edges: result.fastest.edges.slice(0, index), seconds: activeFailure.prefix };
      title = replayPhase === 'outage' ? 'Elevator unavailable' : 'Approach to the elevator';
      status = replayPhase === 'outage' ? liftText(activeFailure.facility) : '';
    } else if (replayPhase === 'backup' || replayPhase === 'complete' && result.recommended) {
      route = result.recommended;
      title = route ? 'Backup from the start' : 'No backup within this time budget';
    } else if (replayPhase === 'detour' || replayPhase === 'complete') {
      route = activeFailure.recovery;
      origin = activeFailure.before;
      title = route ? 'Detour from the failed landing' : 'No mapped route from the failed landing';
    }
  }
  if (!route && !replayPhase) {
    const available = recoveryOptions()[0];
    if (available && !available.route.rides) {
      route = available.route;
      origin = available.from;
      title = optionTitle(available);
      status = available.conditional ? 'Street connection time unknown' : '';
    } else if (available?.route.rides) {
      title = 'Scheduled rail recovery available';
      status = timeText(available.route.seconds) + ' to a mapped exit';
    }
  }
  panel.innerHTML = stationRouteDiagram({ title, route, origin, status, pointName, liftText });
}

function showChart() {
  const onStation = view === 'compare';
  const canPreview = !onStation && hasPreview();
  const preview = canPreview && previews.has(view);
  const diagram = onStation && sceneMode === 'model' && modelFallback;
  const useModel = preview || onStation && sceneMode === 'model' && !diagram;
  $('compare-view').dataset.presentation = diagram ? 'diagram' : useModel ? 'model' : 'time';
  const modelButton = document.querySelector('[data-scene="model"]');
  modelButton.textContent = modelFallback ? 'Route diagram' : '3D';
  modelButton.setAttribute('aria-label', modelFallback ? 'Route diagram' : '3D station');
  const toggle = $('toggle-preview');
  toggle.hidden = !canPreview;
  toggle.disabled = !canPreview;
  $('preview-label').textContent = preview ? 'Hide 3D' : 'Show 3D';
  toggle.setAttribute('aria-expanded', String(preview));
  $('scene-workspace').dataset.preview = String(preview);
  const compare = $('compare-view');
  const slot = view === 'options' && $('route-preview-slot');
  if (slot && preview) slot.append(compare);
  else if (compare.parentElement.id === 'route-preview-slot') $('scene-workspace').querySelector('.scene-body').append(compare);
  compare.hidden = !onStation && !preview;
  $('preview-tools').hidden = !preview;
  $('focus-selection').hidden = false;
  $('scene-toolbar').hidden = !onStation && !preview;
  $('expand-view').hidden = !onStation;
  document.querySelector('.scene-mode').hidden = !onStation;
  $('floor-tools').hidden = !useModel || !onStation;
  $('camera-tools').hidden = !useModel;
  $('scene-workspace').querySelector('.scene-footer').hidden = !onStation || diagram;
  $('station-scene').hidden = !useModel;
  $('chart').hidden = !onStation || sceneMode !== 'time';
  $('route-schematic').hidden = !diagram;
  if (!station || !result) {
    $('route-schematic').replaceChildren();
    return;
  }
  $('profile-context').textContent = useModel ? 'Pathways and elevator shafts from the station graph'
    : diagram ? 'Station route in travel order' : 'Schematic by station level and travel time';
  if (useModel) renderStationModel();
  else {
    rememberCamera();
    stationScene?.cancelFocus();
    visualRequest++;
    $('pan-camera').disabled = true;
    $('reset-camera').disabled = true;
    if (diagram) showStationDiagram();
    else if (onStation) showElapsed();
  }
  if (!onStation) return;
  const series = [];
  if (result.fastest) series.push(['fast', activeFailure ? 'Original / detour' : 'Fastest']);
  if (result.recommended) series.push(['plan', 'Backup']);
  if (result.baseline) series.push(['fast', 'Before closures']);
  if (activeFailure) series.push(['lift', 'Outage']);
  $('legend').innerHTML = series.map(([className, text]) => `<span class="legend-item ${className}"><i></i>${text}</span>`).join('') +
    `<span class="legend-footer">${useModel ? 'GTFS · schematic' : 'Modeled times'}</span>`;
}

function selectScene(mode) {
  if (mode !== sceneMode) {
    rememberCamera();
    if (replayState === 'playing') {
      cancelAnimationFrame(replayFrame);
      replayState = 'paused';
      showSummary();
    }
  }
  sceneMode = mode;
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
  const pins = drawProfile(canvas, result, station, getSelection().from, activeFailure);
  $('chart-pins').innerHTML = pins.map(({ x, y, edge }) =>
    `<button class="chart-pin" style="left:${x}px;top:${y}px" data-failure="${html(edge.id)}" title="Test ${html(liftText(edge.facility))}" aria-label="Test ${html(liftText(edge.facility))}"></button>`).join('');
  const series = [];
  if (result?.fastest) series.push(['fast', activeFailure ? 'Original route / detour' : 'Fastest route']);
  if (result?.recommended) series.push(['plan', 'Recommended backup']);
  if (result?.baseline) series.push(['fast', 'Before closures']);
  if (activeFailure) series.push(['lift', 'Failed elevator']);
  if (pins.length) series.push(['lift', 'Test an elevator']);
  canvas.setAttribute('aria-label', series.length ? `Transfer profile showing ${series.map(item => item[1]).join(', ')} by elapsed time and level. Text directions are available in the Recovery workspace.` : 'No transfer profile available');
}

async function renderStationModel(preserve = true) {
  if (!station || !result) return;
  const version = ++visualRequest;
  $('pan-camera').disabled = $('reset-camera').disabled = $('focus-selection').disabled = true;
  if (preserve) rememberCamera();
  else cameraStates.delete(view);
  try {
    if (!stationScene) {
      const { StationScene } = await import('./station-scene.js');
      if (version !== visualRequest || !station || $('compare-view').hidden) return;
      stationScene = new StationScene($('scene-stage'), $('scene-pins'));
    }
    const onStation = view === 'compare';
    const lift = onStation ? inspectedLift : view === 'impact' ? impactLift()?.id :
      view === 'evidence' ? evidenceLift() : previewLifts.get(view);
    const focus = result.stationImpact.lifts.find(row => row.id === lift);
    const origin = getSelection().from;
    const route = previewRoute();
    const from = view === 'options' ? selectedRecovery()?.from || origin :
      view === 'evidence' && route ? evidenceRoute().from : origin;
    const shown = stationScene.update(station, result, origin, onStation ? activeFailure : null, {
      focus, exploded, focusedFloor: onStation ? focusedFloor : '', compact: !onStation,
      preview: route ? { route, from, type: 'plan' } : null, camera: cameraStates.get(view),
      highlightedLeg: view === 'options' ? directionEdge : dependencyEdges.get(view),
      closed: result.recovery.closed,
      onLift: id => {
        if (onStation) inspectedLift = id === inspectedLift ? '' : id;
        else if (view === 'impact') impactLiftId = id;
        else previewLifts.set(view, id);
        dependencyEdges.delete(view);
        renderAnalysis();
        $('scene-pins').querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
      }
    });
    renderedScene = shown ? view : '';
    const floor = $('floor-focus');
    const floors = stationScene.floors || [];
    if (onStation) {
      const choices = floors.map(({ id, title }) => `<option value="${html(id)}">${html(title)}</option>`).join('');
      if (floor.dataset.choices !== choices) {
        floor.innerHTML = '<option value="">All floors</option>' + choices;
        floor.dataset.choices = choices;
      }
      floor.value = focusedFloor;
      floor.disabled = floors.length < 2;
      $('expand-floors').disabled = floors.length < 2;
    }
    $('lift-peek').hidden = !onStation || !focus || !shown;
    if (onStation && focus && shown) {
      const legs = result.dependencies.filter(link => link.facility === focus.id);
      $('lift-peek').innerHTML = `<b>${html(liftText(focus.id))}</b>
        <span>${legs.length} dependent pathways · ${focus.impact.count} connections ${focus.closed ? 'restored if reopened' : 'lost if closed'}</span>
        <span class="peek-actions">
          <button type="button" class="toggle-lift" data-toggle-lift="${html(focus.id)}">${focus.closed ? 'Reopen lift' : 'Close lift'}</button>
          ${stationScene.selectionCenter ? '<button type="button" data-focus-selection>Focus lift</button>' : ''}
          <button type="button" data-view="impact">View impact</button>
        </span>`;
    }
    if (onStation && replayPhase && shown) updateReplayScene();
    $('scene-empty').hidden = Boolean(shown);
    if (!shown) {
      showMissingModel();
      return;
    }
    $('pan-camera').disabled = $('reset-camera').disabled = false;
    $('focus-selection').disabled = !stationScene.selectionCenter;
    $('focus-selection').title = stationScene.selectionCenter ? 'Center the selected pathway or lift at the current zoom'
      : 'The selected pathway has no mapped 3D coordinates';
    updatePanMode();
  } catch (error) {
    console.warn('Unable to render the station model', error);
    if (version === visualRequest) showMissingModel();
  }
}

function showMissingModel() {
  renderedScene = '';
  if (view === 'compare') {
    modelFallback = true;
    showChart();
    return;
  }
  $('compare-view').dataset.presentation = 'unavailable';
  $('scene-toolbar').hidden = true;
  $('focus-selection').hidden = true;
  $('scene-empty').hidden = false;
  $('scene-empty').textContent = 'The selected geometry is incomplete in GTFS.';
}

function queryName(cypher) {
  if (cypher.includes('ServicePattern') || cypher.includes('DepartureTable')) return 'Scheduled services';
  if (cypher.includes('EXCLUDES_PATHWAY')) return 'Excluded source pathways';
  if (cypher.includes('LiftNotice')) return 'Archived closures in effect';
  if (cypher.includes('[:DEPARTS]->(e:Leg)') && cypher.includes('[:NEEDS]->(f:Lift)')) return 'Directed pathways and lift states';
  if (cypher.includes('<-[:NEEDS]-(e:Leg)')) return 'Pathways that depend on each lift';
  if (cypher.includes('[:HAS_LIFT]->(f:Lift)')) return 'Station lifts';
  if (cypher.includes('[:HAS_POINT]->(p:Point)')) return 'Station places';
  if (cypher.includes('MATCH (s:Station')) return 'Station';
  return cypher.split(/\n/)[0];
}

function queryTrace(queries) {
  if (!queries?.length) return '';
  const calls = queries.reduce((sum, row) => sum + row.calls, 0);
  const ms = queries.reduce((sum, row) => sum + row.ms, 0);
  return `<section class="relate-trace" aria-label="Relate queries behind this result">
    <div class="analysis-subhead"><h3>Relate queries behind this result</h3>
      <span>${calls} Cypher ${calls === 1 ? 'call' : 'calls'} · ${ms.toFixed(1)} ms in Relate WASM</span></div>
    <ol class="query-list">${queries.map(row => `<li><details>
      <summary><b>${html(queryName(row.cypher))}</b><span>${row.calls > 1 ? `${row.calls} calls · ` : ''}${row.rows} ${row.rows === 1 ? 'row' : 'rows'} · ${row.ms.toFixed(2)} ms</span></summary>
      <pre>${html(row.cypher)}</pre>
      <code>${html(JSON.stringify(row.params))}</code>
    </details></li>`).join('')}</ol>
  </section>`;
}

function showEvidence() {
  const focused = evidenceLift();
  const links = result?.dependencies.filter(row => row.facility === focused) || [];
  const { route, from, label } = evidenceRoute();
  const routeLinks = route?.edges.filter(edge => edge.id).map(edge => ({ ...edge, leg: edge.id })) || [];
  const name = id => {
    const edge = route?.edges.find(edge => edge.from === id || edge.to === id);
    const point = edge?.from === id ? edge.fromPoint : edge?.toPoint;
    return point?.station !== station?.id && point ? `${point.stationName} · ${point.name}` : pointName(id);
  };
  const routeLifts = [...new Set(routeLinks.map(edge => edge.facility).filter(Boolean))];
  const conflicts = archivedNotice?.conflicts || [];
  const blocked = conflicts.find(item => item.reason === 'inaccessible_endpoint');
  const conflictLinks = conflicts.map(item => ({
    from: item.from === item.blockedStop ? item.blockedName : pointName(item.from),
    to: item.to === item.blockedStop ? item.blockedName : pointName(item.to),
    leg: item.pathway, facility: item.facility
  }));
  const graph = links.length ? links : routeLinks.slice(0, 5);
  const guidance = archivedNotice?.guidance;
  const citedLift = blocked && guidance?.split(/(?<=[.!?])\s+/).find(sentence =>
    sentence.toLowerCase().includes(`elevator ${blocked.facility}`.toLowerCase())
  );
  const evidenceTitle = conflicts.length ? 'Conflicting accessibility records' : 'Route and equipment evidence';
  const sources = archivedNotice ? `<article class="evidence-source">
      <small>MBTA advisory · #${html(archivedNotice.id)}</small>
      <h3>${blocked ? `Use elevator #${html(blocked.facility)}` : html(archivedNotice.title)}</h3>
      <p>${html(citedLift || guidance || archivedNotice.basis)}</p>
      <a href="${html(archiveSource.url)}" target="_blank" rel="noopener">MBTA LAMP archive</a>
    </article>
    <article class="evidence-source ${conflicts.length ? 'source-disputed' : ''}">
      <small>GTFS station record</small>
      <h3>${blocked ? 'Entrance marked inaccessible' : conflicts.length ? 'Conflicting lift IDs' : 'Archived closures'}</h3>
      ${blocked ? `<p>${html(blocked.blockedName)}</p><code>wheelchair_boarding = ${html(blocked.wheelchairBoarding)}</code>` :
        `<p>${html([...closed].map(liftText).join(' · ') || 'No lift closure in this record.')}</p>`}
      ${!conflicts.length ? `<p>${html(noticeDate(archivedNotice.start))}–${html(noticeDate(archivedNotice.end))} ET</p>` : ''}
    </article>` : statusSnapshot ? `<article class="evidence-source"><small>Imported MBTA alerts</small><h3>${html(noticeDate(statusSnapshot.at))} ET</h3>
      ${statusSnapshot.notices.length ? `<ul>${statusSnapshot.notices.map(notice => `<li><b>#${html(notice.lift)}</b> · ${html(notice.title)}</li>`).join('')}</ul>` : '<p>No matching closures in this file.</p>'}
    </article>` : '';
  const subject = `<section class="evidence-context" aria-label="Evidence subject">
    ${route ? `<h3>${html(label)}</h3><p>${html(name(from))} → ${html(name(route.end))} · ${timeText(route.seconds)}</p>
      <p>Route lift dependencies · ${routeLifts.length ? html(routeLifts.map(liftText).join(' · ')) : 'None'}</p>` : '<p>No mapped journey under these conditions.</p>'}
    ${route?.rides ? `<p>Scheduled rides · ${route.edges.filter(edge => edge.type === 'ride').map(edge =>
      html(`${edge.fromPoint.stationName} → ${edge.toPoint.stationName} (${serviceClock(edge.start)} ET)`)).join(' · ')}</p>` : ''}
    ${focused ? `<p>Inspected elevator · ${html(liftText(focused))}</p>` : ''}
  </section>`;
  const routeGraph = graph.length ? `<section><div class="analysis-subhead"><h3>${links.length ? 'Elevator and its pathways' : 'Pathways on the selected route'}</h3>
    <span>Point → Leg → Point</span></div>
    ${relationRows(graph.map((edge, index) => ({
      ...edge, label: `Pathway ${index + 1}`
    })), name, liftText, { selectable: !route?.rides || Boolean(links.length), selected: dependencyEdges.get('evidence') })}</section>` : '';

  $('evidence-view').innerHTML = `<header class="analysis-title"><h2>${evidenceTitle}</h2></header>
    <div class="evidence-workspace">
      <section class="evidence-sources" aria-label="Sources and analysis subject">
        ${sources}
        ${subject}
        ${blocked && guidance ? `<details class="analysis-extra"><summary>Full MBTA advisory</summary><p><b>${html(archivedNotice.title)}</b></p><p>${html(guidance)}</p></details>` : ''}
      </section>
      <section class="evidence-relationships" aria-label="Graph relationships">
        ${conflicts.length ? `<section class="excluded-graph"><h3>Excluded from routing</h3>
          <p>The graph omits ${conflictLinks.length} directed ${conflictLinks.length === 1 ? 'pathway' : 'pathways'} tied to the conflicting record.</p>
          ${relationRows(conflictLinks, value => value, liftText)}</section>` : ''}
        ${routeGraph || (conflicts.length ? '' : '<p>No pathway relationships to display for the current selection.</p>')}
      </section>
    </div>
    ${queryTrace(result?.queries)}
    <details class="analysis-extra"><summary>Pathway IDs and data version</summary>
      <p>${html(source?.version)} · ${result?.activeEdges ?? 0} active directed pathways</p>
      ${routeLinks.length ? `<ul>${routeLinks.map(edge => `<li><code>${html(edge.id)}</code> · ${html(name(edge.from))} → ${html(name(edge.to))}${edge.timingBasis ? ' · ' + html(edge.timingBasis) : ''}</li>`).join('')}</ul>` : ''}
    </details>`;

}

function showImpact() {
  const panel = $('impact-view');
  const previousMatrix = panel.dataset.station === station?.id ? panel.querySelector('.connectivity-scroll') : null;
  panel.dataset.station = station?.id || '';
  const matrixOffset = previousMatrix?.dataset.direction === matrixDirection ? previousMatrix.scrollLeft : 0;
  const impact = result?.stationImpact;
  if (!impact) { panel.innerHTML = '<p>Choose a transfer to inspect station access.</p>'; return; }
  const ranked = [...impact.lifts].sort((a, b) => Number(b.closed) - Number(a.closed) || b.impact.count - a.impact.count);
  const focus = impactLift();
  const links = result.dependencies.filter(link => link.facility === focus?.id);
  const stats = focus?.impact;
  const categorized = ['Entrance', 'Platform'].map(kind => ({
    kind, endpoints: (stats?.endpoints || []).filter(id => pointMap.get(id)?.kind === kind)
  }));
  const attempt = result.fastest?.attempts.find(item => item.facility === focus?.id);
  panel.innerHTML = `<div class="impact-workspace">
    <section class="lift-ranking" aria-label="Elevators ranked by affected connections">
      <h2>Elevators</h2>
      ${ranked.length ? `<div class="lift-ranking-list">${ranked.map(row => `<button type="button" data-impact-lift="${html(row.id)}" aria-pressed="${row.id === focus?.id}">
        <span>${html(liftText(row.id))}</span><b>${row.impact.count}</b><small>${row.closed ? 'Closed' : 'Available'}</small></button>`).join('')}</div>` :
        '<p>No mapped elevators at this station.</p>'}
    </section>
    <section class="impact-detail" aria-label="Connectivity and equipment effects">
      ${connectivityMatrix(impact.connectivity, focus, matrixDirection, pointName, liftText, `<div class="impact-wide-stats">
        <h4>All directed endpoint pairs</h4>
        <dl>
          <div><dt>Available</dt><dd>${impact.available} / ${impact.baseline}</dd></div>
          <div><dt>Lost to current closures</dt><dd>${impact.loss.count}</dd></div>
          ${focus ? `<div><dt>${focus.closed ? 'Restored if reopened' : 'Lost if selected lift closes'}</dt><dd>${stats.count}</dd></div>` : ''}
        </dl>
        ${focus ? `<button type="button" class="toggle-lift" data-toggle-lift="${html(focus.id)}">${focus.closed ? 'Reopen' : 'Close'} #${html(focus.id)}</button>` : ''}
      </div>`)}
      ${focus ? `<details class="analysis-extra"><summary>Elevator pathways and affected endpoints</summary>
        <p>${html(liftText(focus.id))} · ${links.length} dependent pathways</p>
        ${relationRows(links, pointName, liftText, { selectable: true, selected: dependencyEdges.get('impact') })}
        ${categorized.filter(item => item.endpoints.length).map(({ kind, endpoints }) => `<div class="endpoint-group"><b>${kind === 'Entrance' ? 'Affected entrances' : 'Affected platforms'}</b><p>${html(endpoints.map(pointName).join(' · '))}</p></div>`).join('')}
        ${stats.examples.length ? `<h4>${focus.closed ? 'Connections restored by reopening' : 'Connections lost if closed'}</h4>
          <ul class="affected-pairs">${stats.examples.map(pair => `<li>${html(pointName(pair.from))} → ${html(pointName(pair.to))}</li>`).join('')}</ul>
          ${stats.count > stats.examples.length ? `<p>${stats.examples.length} of ${stats.count} changed connections shown</p>` : ''}` : ''}
        ${attempt ? `<button type="button" class="button subtle lift-replay" data-view="compare" data-select-replay="${html(attempt.edge)}">Replay in Station</button>` : ''}
      </details>` : ''}
    </section>
  </div>`;
  const matrix = panel.querySelector('.connectivity-scroll');
  if (matrix && matrixOffset) matrix.scrollLeft = matrixOffset;
}

function updateMatrixOverflow() {
  const hint = $('matrix-overflow');
  if (!hint) return;
  const scroll = $('impact-view').querySelector('.connectivity-scroll');
  hint.hidden = scroll.scrollWidth <= scroll.clientWidth;
}
new ResizeObserver(updateMatrixOverflow).observe($('impact-view'));

const analysisViews = { options: showOptions, frontier: showFrontier, impact: showImpact, evidence: showEvidence };

function rememberDisclosures() {
  const pane = $(view + '-view');
  if (!pane || !station || switchingScenario) return;
  analysisDisclosures.set(view, new Set([...pane.querySelectorAll('details[open]')]
    .map(details => details.querySelector('summary').textContent)));
}

$('analysis-workspace').addEventListener('toggle', ({ target }) => {
  if (target instanceof HTMLDetailsElement && !target.closest('.analysis-pane')?.hidden) rememberDisclosures();
}, true);

function renderAnalysis() {
  const onStation = view === 'compare';
  $('workspace').dataset.view = view;
  $('workspace').querySelector('.sidebar').hidden = !onStation;
  $('analysis-workspace').hidden = onStation;
  const profile = $('scene-workspace');
  profile.dataset.workspace = view;
  for (const name of Object.keys(analysisViews)) $(name + '-view').hidden = name !== view;
  const rail = $('rail-view');
  const compare = $('compare-view');
  const body = profile.querySelector('.scene-body');
  if (rail.parentElement !== body) body.append(rail);
  if (compare.parentElement !== body) body.insertBefore(compare, rail);
  rail.hidden = true;
  if (!onStation) {
    const element = $(view + '-view');
    const opened = analysisDisclosures.get(view);
    analysisViews[view]();
    if (view === 'impact') updateMatrixOverflow();
    for (const details of element.querySelectorAll('details')) {
      details.open = Boolean(opened?.has(details.querySelector('summary').textContent));
    }
  }
  if (railPreview()) {
    $('rail-slot').append(rail);
    rail.hidden = false;
    showRail();
  } else if (railAnimations.length) {
    railProgress = currentRailProgress();
    stopRailTrace();
  }
  showChart();
}

function render() {
  showSummary();
  showReplayControls();
  if (!settingsDraft && station) {
    showLifts();
    showFailure();
  }
  renderAnalysis();
}

function showView(next) {
  if (next === view || next !== 'compare' && !analysisViews[next]) return;
  if (next === 'evidence') {
    if (view === 'options' && selectedRecovery()) selectEvidenceSource('recovery');
    if (view === 'frontier' && result?.frontier[riskIndex]) selectEvidenceSource('risk');
  }
  rememberCamera();
  rememberDisclosures();
  analysisScroll.set(view, window.scrollY);
  if (replayState === 'playing') {
    cancelAnimationFrame(replayFrame);
    replayState = 'paused';
  }
  view = next;
  for (const button of $('analysis-nav').querySelectorAll('[data-tab]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  renderAnalysis();
  restoreAnalysisPosition();
  if (station) showSummary();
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
  const visible = Boolean(activeFailure && result && view === 'compare');
  panel.hidden = !visible;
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
    case '':
      chapter = ['Outage replay', 'Play the full route or select a chapter.', ''];
      break;
    case 'approach':
      chapter = [`Original route approaches ${lift}`, 'Follow the original route to the elevator landing.', `${timeText(failure.prefix)} to the lift`];
      break;
    case 'outage':
      chapter = ['Elevator unavailable', `The rider reaches ${lift} and finds it closed. The original path stops here.`, `${timeText(failure.prefix)} elapsed`];
      break;
    case 'detour':
      chapter = [backtracks ? 'Turn back and reroute' : 'Recover from the landing', failure.recovery
        ? 'Follow the amber detour from the failed landing.'
        : 'There is no mapped step-free route from this landing.', failure.recovery ? `${timeText(failure.seconds)} total` : 'No path'];
      break;
    case 'backup':
      chapter = ['Backup from the start', recommendation
        ? sameLift ? `The backup also reaches ${lift} and ${sameLift.recovery ? 'uses its own detour' : 'loses its step-free connection'}.`
          : `The green route leaves from the same origin and avoids ${lift}.`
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
  $('replay-fact').hidden = !chapter[2];
  $('restart-replay').hidden = !replayPhase;
  for (const [index, button] of Array.from($('replay-steps').children).entries()) {
    if (index === current) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
    button.classList.toggle('played', replayPhase === 'complete' || index < current);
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
    if (modelFallback && view === 'compare') showStationDiagram();
    if (phase === 'complete') replayState = '';
    showSummary();
    showReplayControls();
  }
  if (view === 'compare' && sceneMode === 'model' && !modelFallback) stationScene?.replayAt(phase, preview ? 1 : fraction);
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
  if (!activeFailure || $('workspace').getAttribute('aria-busy') === 'true') return;
  if (replayState === 'playing' && !restart) {
    cancelAnimationFrame(replayFrame);
    replayState = 'paused';
    showSummary();
    showReplayControls();
    return;
  }
  if (view !== 'compare') return;
  if (restart || replayState !== 'paused') stopReplay();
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
    ...(railPreview() ? { rail: railChoice === 'agency' ? 'agency' : '1' } : {}),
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

let activeHit = -1;

function highlightMatch(value, query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const lower = value.toLowerCase();
  const ranges = [];
  for (const term of terms) {
    for (let start = lower.indexOf(term); start !== -1; start = lower.indexOf(term, start + term.length)) {
      ranges.push([start, start + term.length]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range[0] < previous[1]) previous[1] = Math.max(previous[1], range[1]);
    else merged.push(range);
  }
  let offset = 0;
  return merged.map(([start, end]) => {
    const chunk = html(value.slice(offset, start)) + `<mark>${html(value.slice(start, end))}</mark>`;
    offset = end;
    return chunk;
  }).join('') + html(value.slice(offset));
}

function pickHit(index, scroll = false) {
  const results = $('find-results');
  const options = [...results.querySelectorAll('[data-hit]')];
  if (!options.length) {
    activeHit = -1;
    $('find-input').removeAttribute('aria-activedescendant');
    return;
  }
  activeHit = Math.max(-1, Math.min(index, options.length - 1));
  options.forEach((option, current) => option.setAttribute('aria-selected', String(current === activeHit)));
  const selection = options[activeHit];
  if (selection) {
    $('find-input').setAttribute('aria-activedescendant', selection.id);
    if (scroll) selection.scrollIntoView({ block: 'nearest' });
  } else $('find-input').removeAttribute('aria-activedescendant');
}

function matchesLocation(hit, query) {
  const words = value => value.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) || [];
  const stationName = stations.find(item => item.id === hit.station)?.name || '';
  const candidates = words(`${hit.title} ${stationName}`);
  const terms = words(query);
  return terms.length > 0 && terms.every(term => candidates.some(word => word.startsWith(term)));
}

function showHits(hits, query = '', preserveSelection = false) {
  const selection = preserveSelection && $('find-results').querySelector('[aria-selected="true"]')?.dataset.location;
  const groups = new Map();
  for (const hit of hits) {
    const name = !hit.point ? query ? 'Stations' : 'Suggested stations' :
      hit.kind === 'Entrance' ? 'Entrances' : 'Platforms';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(hit);
  }
  const ordered = [];
  $('find-results').innerHTML = [...groups].sort(([a], [b]) => {
    const order = ['Suggested stations', 'Stations', 'Entrances', 'Platforms'];
    return order.indexOf(a) - order.indexOf(b);
  }).map(([name, matches]) => `
    <section class="find-group" role="group" aria-label="${name}"><h3>${name}</h3>
    ${matches.map(hit => {
      const label = stations.find(item => item.id === hit.station)?.name || hit.station;
      const i = ordered.push(hit) - 1;
      return `<button type="button" class="find-hit" id="find-hit-${i}" role="option" tabindex="-1" data-hit="${i}" data-location="${html(`${hit.station}:${hit.point}`)}">
        <span><b>${highlightMatch(hit.title, query)}</b>${hit.point ? `<small>${highlightMatch(label, query)}</small>` : ''}</span>
        <span class="find-action">${hit.point ? 'Start here' : 'Open station'} ${icon('arrow')}</span></button>`;
    }).join('')}</section>`).join('') || '<p class="empty">No match. Try a station name or a nearby street.</p>';
  $('find-results').scrollTop = 0;
  $('find-status').textContent = query ? `${ordered.length} ${ordered.length === 1 ? 'match' : 'matches'}` : 'Choose a station or search above';
  const selected = selection && ordered.findIndex(hit => `${hit.station}:${hit.point}` === selection);
  pickHit(Number.isInteger(selected) && selected >= 0 ? selected : query ? 0 : -1, Boolean(selection));
  $('find-results').onclick = event => {
    const button = event.target.closest('[data-hit]');
    if (!button) return;
    const hit = ordered[Number(button.dataset.hit)];
    $('find-dialog').close();
    setNotice('');
    if (station?.id === hit.station && !switchingScenario) {
      const { from, to } = getSelection();
      if (hit.point && hit.point !== from) {
        routeOptions(hit.point, to);
        refreshPlan(activeFailure?.edge).catch(reportError);
      }
      return;
    }
    selectedCase = -1;
    selectStation(hit.station, { from: hit.point, followSnapshot: Boolean(statusSnapshot) }).catch(reportError);
  };
}

function stationHits(query = '') {
  const term = query.toLowerCase();
  const matches = query ? stations.filter(item => item.name.toLowerCase().includes(term))
    : [stations.find(item => item.id === station?.id), ...stations].filter(Boolean);
  return [...new Map(matches.map(item => [item.id, item])).values()].slice(0, 7)
    .map(item => ({ station: item.id, point: '', title: item.name }));
}
function openSearch() {
  if (!stations.length || $('find-dialog').open) return;
  searchVersion++;
  $('find-input').value = '';
  showHits(stationHits());
  $('find-dialog').showModal();
  $('find-input').setAttribute('aria-expanded', 'true');
  $('find-input').focus();
}

$('station-picker').onclick = openSearch;
$('close-find').onclick = () => $('find-dialog').close();
$('find-dialog').onclose = () => {
  searchVersion++;
  searchRequest?.abort();
  $('find-input').setAttribute('aria-expanded', 'false');
};
document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey ||
    document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  event.preventDefault();
  openSearch();
});
$('find-input').oninput = async ({ target }) => {
  const version = ++searchVersion;
  searchRequest?.abort();
  const value = target.value.trim();
  if (value.length < 2) {
    showHits(stationHits(value), value);
    return;
  }
  searchRequest = new AbortController();
  const immediate = stationHits(value);
  showHits(immediate, value);
  $('find-status').textContent = 'Searching stations and access points…';
  try {
    const hits = await workerCall('search', { text: value }, [], searchRequest.signal);
    if (version !== searchVersion || !$('find-dialog').open) return;
    const key = hit => `${hit.station}:${hit.point}`;
    const merged = [...new Map([...immediate, ...hits].map(hit => [key(hit), hit])).values()];
    const matches = merged.filter(hit => matchesLocation(hit, value));
    showHits(matches, value, true);
  } catch (error) {
    if (version === searchVersion && $('find-dialog').open) $('find-status').textContent = 'Search could not finish. Try again.';
  }
};
$('find-dialog').onkeydown = event => {
  if (event.isComposing) return;
  if (event.key === 'Enter' && event.target === $('find-input')) {
    event.preventDefault();
    $('find-results').querySelector('[aria-selected="true"]')?.click();
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const options = $('find-results').querySelectorAll('[data-hit]').length;
    if (options) pickHit(activeHit === -1 && event.key === 'ArrowUp' ? options - 1 :
      Math.max(0, activeHit + (event.key === 'ArrowDown' ? 1 : -1)), true);
    $('find-input').focus({ preventScroll: true });
  }
};

function updateOutageDraft() {
  const mode = $('outage-mode').value;
  $('archive-control').hidden = mode !== 'archived';
  $('simulated-controls').hidden = mode !== 'simulated';
  $('status-readout').hidden = mode !== 'snapshot' || !statusSnapshot;
}

function openSettings(dialog) {
  if (!station || settingsDraft) return;
  settingsDraft = {
    dialog, saved: readSettings(), closed: new Set(archivedNotice || statusSnapshot ? [] : closed),
    failure: activeFailure?.edge || '', version: 0
  };
  dialog.querySelector('.settings-error').hidden = true;
  if (dialog.id === 'outage-dialog') {
    $('outage-apply').disabled = false;
    $('outage-mode').querySelector('[value=snapshot]').hidden = !statusSnapshot;
    showArchive();
    showLifts();
    showFailure();
  }
  if (dialog.id === 'data-dialog') $('data-error').hidden = true;
  dialog.showModal();
}

function discardSettings(dialog) {
  if (settingsDraft?.dialog !== dialog) return;
  const { saved } = settingsDraft;
  settingsDraft = null;
  if (!station) return;
  for (const [key, value] of Object.entries({ 'route-from': saved.from, 'route-to': saved.to, budget: saved.budget, pace: saved.pace })) $(key).value = value;
  syncOptions(saved.from, saved.to);
  $('swap').disabled = saved.to === ANY_EXIT;
  showArchive();
  showLifts();
  showFailure();
}

for (const [button, id] of [['open-journey', 'journey-dialog'], ['open-outage', 'outage-dialog'], ['open-data', 'data-dialog']]) {
  const dialog = $(id);
  $(button).onclick = event => {
    openSettings(dialog);
    if (dialog.open && id === 'journey-dialog') $(event.target.closest('#journey-destination') ? 'route-to' : 'route-from').focus();
  };
  dialog.oncancel = event => {
    if (applyingSettings) event.preventDefault();
    else discardSettings(dialog);
  };
  dialog.onclose = () => {
    if (!dialog.open) discardSettings(dialog);
  };
}

document.querySelectorAll('[data-close-dialog]').forEach(button => {
  button.onclick = () => {
    if (applyingSettings) return;
    const dialog = button.closest('dialog');
    discardSettings(dialog);
    dialog.close();
  };
});
$('open-examples').onclick = () => {
  $('examples-dialog').showModal();
  cases();
  ($('cases').querySelector('[data-case][aria-pressed="true"]') || $('cases').querySelector('[data-case]'))?.focus();
};

document.querySelectorAll('[data-settings]').forEach(form => {
  form.onsubmit = async event => {
    event.preventDefault();
    const draft = settingsDraft;
    if (!draft || applyingSettings) return;
    const { dialog, saved } = draft;
    const editOutage = form.dataset.settings === 'outage';
    const next = readSettings();
    const mode = $('outage-mode').value;
    const entry = $('archive-alert').value;
    const sameArchive = mode === 'archived' && entry === archivedNotice?.entry;
    const failure = editOutage && mode === 'simulated' ? $('failure').value :
      !editOutage || sameArchive || mode === 'snapshot' ? activeFailure?.edge || '' : '';
    const error = form.querySelector('.settings-error');
    const submit = form.querySelector('[type=submit]');
    error.hidden = true;
    applyingSettings = submit.disabled = form.inert = true;
    try {
      if (!next.from || !next.to || next.from === next.to) throw new Error('Choose different endpoints for this transfer.');
      if (editOutage && mode === 'archived' && !entry) throw new Error('Choose an archived notice to apply.');
      const sameClosures = !editOutage || sameArchive || mode === 'snapshot' ||
        mode === 'simulated' && !archivedNotice && !statusSnapshot &&
          draft.closed.size === closed.size && [...draft.closed].every(id => closed.has(id));
      const unchanged = Object.entries(next).every(([key, value]) => saved[key] === value) &&
        sameClosures && failure === (activeFailure?.edge || '');
      if (editOutage && mode === 'archived' && !sameArchive) {
        const replay = await workerCall('archive', { id: station.id, entry });
        archivedNotice = replay.selected;
        statusSnapshot = null;
        closed = new Set(replay.closed);
      } else if (editOutage && mode === 'simulated') {
        archivedNotice = statusSnapshot = null;
        closed = draft.closed;
      }
      settingsDraft = null;
      dialog.close();
      showArchive();
      showStatusSnapshot();
      setNotice('');
      if (!unchanged) {
        applyingSettings = false;
        await refreshPlan(failure);
      }
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      applyingSettings = submit.disabled = form.inert = false;
    }
  };
});

async function refreshDraftFailure() {
  const draft = settingsDraft;
  if (draft?.dialog.id !== 'outage-dialog') return;
  const version = ++draft.version;
  const current = () => settingsDraft === draft && version === draft.version;
  if ($('outage-mode').value !== 'simulated') {
    $('outage-apply').disabled = false;
    return;
  }
  const selection = readSettings();
  const original = Object.entries(selection).every(([key, value]) => draft.saved[key] === value) &&
    draft.closed.size === closed.size && [...draft.closed].every(id => closed.has(id));
  if (original && !archivedNotice && !statusSnapshot) {
    showFailure(result?.fastest?.attempts || [], draft.failure);
    $('outage-apply').disabled = false;
    return;
  }
  $('failure').innerHTML = '<option value="">Checking planned route…</option>';
  $('failure').disabled = true;
  $('outage-apply').disabled = true;
  $('outage-form').querySelector('.settings-error').hidden = true;
  try {
    const preview = await workerCall('plan', { id: station.id, ...selection, closed: [...draft.closed] });
    if (current()) showFailure(preview.fastest?.attempts || [], draft.failure);
  } catch (error) {
    if (current()) {
      $('outage-form').querySelector('.settings-error').textContent = error.message;
      $('outage-form').querySelector('.settings-error').hidden = false;
      showFailure([], '');
    }
  } finally {
    if (current()) $('outage-apply').disabled = false;
  }
}
function syncDraftEndpoints() {
  const { from, to } = readSettings();
  syncOptions(from, to);
  $('swap').disabled = to === ANY_EXIT;
  refreshDraftFailure();
}
$('route-from').onchange = $('route-to').onchange = syncDraftEndpoints;
$('swap').onclick = () => {
  const { from, to } = readSettings();
  $('route-from').value = to;
  $('route-to').value = from;
  syncDraftEndpoints();
};
$('outage-mode').onchange = () => {
  updateOutageDraft();
  refreshDraftFailure();
};
$('failure').onchange = ({ target }) => {
  if (settingsDraft) settingsDraft.failure = target.value;
};
$('archive-alert').onchange = ({ target }) => { $('archive-status').hidden = target.value !== archivedNotice?.entry; };
$('lifts').onchange = event => {
  const { lift } = event.target.dataset;
  if (!lift || !settingsDraft) return;
  if (event.target.checked) settingsDraft.closed.add(lift);
  else settingsDraft.closed.delete(lift);
  $('reset').disabled = !settingsDraft.closed.size;
  refreshDraftFailure();
};
$('lifts').onclick = event => {
  if (!event.target.closest('#expand-lifts')) return;
  expandedLifts = !expandedLifts;
  showLifts();
  $('expand-lifts')?.focus({ preventScroll: true });
};
$('cases').onclick = event => {
  const button = event.target.closest('[data-case], [data-reset-case]');
  if (!button) return;
  const reset = button.hasAttribute('data-reset-case');
  const index = Number(reset ? button.dataset.resetCase : button.dataset.case);
  if ($('examples-dialog').open) $('examples-dialog').close();
  if (!reset && scenarioKey === `case:${index}` && (station || switchingScenario)) return;
  selectedCase = index;
  const item = exampleRoutes[index];
  setNotice('');
  selectStation(item.station, { ...item, ...defaultRouting }, `case:${index}`, reset).catch(reportError);
};
$('reset').onclick = () => {
  settingsDraft?.closed.clear();
  showLifts();
  refreshDraftFailure();
};
$('import-status').onclick = () => $('status-file').click();
$('status-file').onchange = async ({ target }) => {
  const file = target.files[0];
  if (!file || !station) return;
  const version = stationVersion;
  $('import-status').disabled = true;
  $('data-error').hidden = true;
  try {
    const status = await workerCall('alertSnapshot', { id: station.id, json: await file.text() });
    if (version !== stationVersion) return;
    $('data-dialog').close();
    if (settingsDraft) {
      const { saved } = settingsDraft;
      settingsDraft = null;
      $('route-from').value = saved.from;
      $('route-to').value = saved.to;
      $('budget').value = saved.budget;
      $('pace').value = saved.pace;
    }
    statusSnapshot = status;
    archivedNotice = null;
    closed = new Set(status.notices.map(notice => notice.lift));
    showArchive();
    showStatusSnapshot();
    await refreshPlan();
  } catch (error) {
    reportDataError(error);
  } finally {
    $('import-status').disabled = false;
    target.value = '';
  }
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
  if (action.hasAttribute('data-edit-journey')) $('open-journey').click();
  if (action.hasAttribute('data-apply-risk') && $('workspace').getAttribute('aria-busy') !== 'true') {
    const route = result?.frontier[riskIndex];
    if (!route) return;
    setBudget(route.extra);
    selectEvidenceSource('risk');
    await refreshPlan(activeFailure?.edge);
    $('frontier-view').querySelector('.frontier-point[aria-pressed="true"]')?.focus({ preventScroll: true });
    return;
  }
  if (action.dataset.toggleLift && $('workspace').getAttribute('aria-busy') !== 'true') {
    const id = action.dataset.toggleLift;
    const next = new Set(closed);
    const surprise = activeFailure?.facility === id && !closed.has(id);
    if (next.has(id)) next.delete(id);
    else if (!surprise) next.add(id);
    archivedNotice = statusSnapshot = null;
    closed = next;
    if (view === 'impact') impactLiftId = id;
    else inspectedLift = id;
    showArchive();
    showStatusSnapshot();
    await refreshPlan(activeFailure && activeFailure.facility !== id ? activeFailure.edge : '');
    document.querySelector(`[data-toggle-lift="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    return;
  }
  if (action.hasAttribute('data-focus-selection')) stationScene?.focusSelection(reducedReplay.matches);
  if (action.hasAttribute('data-replay')) playReplay();
  if (action.hasAttribute('data-restart')) playReplay(true);
  if (action.dataset.replayStep) showReplayStep(action.dataset.replayStep);
  if (action.dataset.selectReplay) {
    const selection = setFailure(action.dataset.selectReplay);
    const version = planVersion;
    await selection;
    if (version !== planVersion || activeFailure?.edge !== action.dataset.selectReplay) return;
    playReplay(true);
    $('summary').querySelector('[data-replay]')?.focus({ preventScroll: true });
  }
  const { option, risk, step, impactLift, dependencyLeg, matrixDirection: direction } = action.dataset;
  if (option !== undefined) {
    if (recoveryIndex === Number(option)) return;
    recoveryIndex = Number(option);
    selectEvidenceSource('recovery', true);
    directionEdge = '';
    const path = selectedRecovery()?.route;
    if (path?.rides) {
      railChoice = path === railResult?.agency?.witness && path !== railResult?.plan ? 'agency' : 'modeled';
      showSummary();
    }
  } else if (risk !== undefined) {
    if (riskIndex === Number(risk)) return;
    riskIndex = Number(risk);
    selectEvidenceSource('risk', true);
  } else if (step !== undefined) {
    directionEdge = selectedRecovery()?.route.edges[Number(step)]?.id || '';
  } else if (direction) {
    if (matrixDirection === direction) return;
    matrixDirection = direction;
  } else if (impactLift) {
    impactLiftId = impactLift;
    dependencyEdges.delete(view);
  } else if (dependencyLeg) {
    dependencyEdges.set(view, dependencyLeg);
  } else return;

  const key = ['option', 'risk', 'step', 'impact-lift', 'dependency-leg', 'matrix-direction'].find(name => action.hasAttribute(`data-${name}`));
  const previousTable = action.closest('.analysis-extra');
  renderAnalysis();
  const scope = previousTable ? $(view + '-view').querySelector('details') : $('analysis-workspace');
  if (previousTable?.open && scope) scope.open = true;
  const value = action.getAttribute(`data-${key}`);
  [...(scope?.querySelectorAll(`[data-${key}]`) || [])].find(button => button.getAttribute(`data-${key}`) === value)?.focus({ preventScroll: true });
});
$('expand-floors').onclick = () => {
  exploded = !exploded;
  $('expand-floors').textContent = exploded ? 'Exploded' : 'Stacked';
  $('expand-floors').setAttribute('aria-pressed', String(exploded));
  renderStationModel(false);
};
$('floor-focus').onchange = ({ target }) => {
  focusedFloor = target.value;
  renderStationModel(false);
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
let previewOrigin;
function closePreview() {
  previews.delete(view);
  showChart();
  if (previewOrigin?.view === view && previewOrigin.scenario === scenarioKey) window.scrollTo(0, previewOrigin.scroll);
  $('toggle-preview').focus({ preventScroll: true });
}
$('close-preview').onclick = closePreview;
$('toggle-preview').onclick = () => {
  if (previews.has(view)) {
    closePreview();
    return;
  }
  previewOrigin = { view, scenario: scenarioKey, scroll: window.scrollY };
  previews.add(view);
  showChart();
  if (view !== 'options') {
    $('compare-view').scrollIntoView({ block: 'nearest' });
    $('close-preview').focus({ preventScroll: true });
  }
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
  button.querySelector('[data-icon]').innerHTML = icon('close');
  button.title = 'Close enlarged view';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', 'true');
  button.focus();
};
$('scene-dialog').onclose = () => {
  sceneHome.insertBefore($('scene-workspace'), sceneSidebar);
  showReplayControls();
  const button = $('expand-view');
  button.querySelector('[data-icon]').innerHTML = icon('expand');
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
  if (view === 'compare' && focusedFloor !== '') {
    focusedFloor = '';
    renderStationModel(false);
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
  $('data-error').hidden = true;
  $('workspace').inert = true;
  setNotice('Opening pathways from the GTFS file…');
  try {
    const bytes = await file.arrayBuffer();
    const payload = await workerCall('import', { bytes }, [bytes]);
    selectedCase = -1;
    settingsDraft = null;
    $('data-dialog').close();
    setupSource(payload, false);
    await selectStation(payload.stations.find(s => s.lifts)?.id || payload.stations[0].id);
    setNotice(`${payload.stations.length} stations available from this GTFS feed.`, 'success');
  } catch (error) {
    setNotice('');
    reportDataError(error);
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
    if (['1', 'agency'].includes(hash.get('rail'))) showView('options');
    await selectStation(station, {
      from: hash.get('from'), to: hash.get('to'), closed: hash.get('closed')?.split(','), failure: hash.get('failure'),
      notice: hash.get('notice'), railChoice: hash.get('rail')
    });
  } else {
    selectedCase = 0;
    await selectStation(exampleRoutes[0].station, { ...exampleRoutes[0], ...defaultRouting }, 'case:0');
  }
}
start().catch(error => {
  engineStatus('Relate startup issue');
  $('workspace').setAttribute('aria-busy', 'false');
  reportError(error);
});
