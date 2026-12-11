import '@fontsource-variable/manrope';
import './style.css';
import './spatial.css';
import './analysis.css';
import './workbench.css';
import './live.css';
import { drawProfile, timeText } from './profile.js';
import { ANY_EXIT, backupRoute, modelAvailable, sharedRoute } from './routing.js';
import { MBTA_ALERTS } from './alert-snapshot.js';
import { fetchLiveAlerts, LIVE_ALERTS_PAGE } from './live.js';
import { setupNetworkView } from './network-view.js';
import { compareReports, fetchReports, REPORT_REPO, REPORT_STATUSES, reportUrl } from './field-reports.js';
import { serviceClock } from './timetable.js';
import { completeLoss, lossText } from './journey-context.js';
import { connectivityMatrix, directions, frontierChart, html, railDiagram, relationRows, stationRouteDiagram } from './analysis-ui.js';
import { failureExposure } from './failure-weight.js';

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
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  agent: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8.5 10.5h.1m3.4 0h.1m3.4 0h.1"/>'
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
  { label: 'Conflicting accessibility records', detail: 'Copley · #977 closure · #976 disputed', station: 'place-coecl', from: '70155', to: ANY_EXIT, notice: '1047601' },
  { label: 'Wait for a reopened lift', detail: 'Community College · Nov 22 · #933', station: 'place-ccmnl', from: '70028', to: ANY_EXIT,
    notice: '1046911-933-1795348141-1795352222' }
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
let recentStations = [];
// Major transfer hubs suggested after the current and recently opened stations.
const HUB_STATIONS = ['place-sstat', 'place-north', 'place-pktrm', 'place-dwnxg', 'place-gover', 'place-bbsta', 'place-state'];
let station;
let sample = true;
let selectedCase = -1;
// The scenario last opened at each station, so choosing the station again
// from the list returns to what was on screen there.
const lastStationKey = new Map();
let closed = new Set();
let result;
let activeFailure;
let archivedNotice;
let statusSnapshot;
let liveStatus = null;
let liveLoading = null;
let liveLoadedAt = 0;
// Elevator alerts older than this are read again before they are used: a
// page left open must not plan around elevators that were fixed since.
const LIVE_MAX_AGE = 2 * 60 * 1000;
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
let impactScope = 'station';
let networkRanking = null;
let matrixDirection = 'toPlatform';
let previewLifts = new Map();
let analysisScroll = new Map();
let analysisDisclosures = new Map();
let previews = new Set();
let cameraStates = new Map();
let renderedJourney = '';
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
// A live journey: { state, plan, context, queries, trail, rail }. While it
// runs, the Station view walks the rider through the 3D model.
let live = null;
let suspendedLive = null;
let journeyMode = 'simulate';
let liveBusy = false;
let liveRefresh = false;
let liveHighlight = '';
let contextSelection = '';
let contextOpen = false;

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
    panel.innerHTML = group('Simulated disruptions', 0, 3) + group('Recorded MBTA incidents', 3, exampleRoutes.length);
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
    statusSnapshot ? `${statusSnapshot.live ? 'Live MBTA alerts' : 'Imported alerts'} · ${closed.size} closed${asOf}` :
      failure ? `Surprise failure · ${failure}${closed.size ? ` · ${closed.size} already closed` : ''}` :
        ids.length ? `Simulated · ${ids.length > 2 ? ids.length + ' lifts closed' : ids.join(' / ') + ' closed'}` :
          station ? 'No outages applied' : '—';
}

function setJourneyControls(disabled) {
  for (const id of ['open-journey', 'open-outage', 'open-data']) $(id).disabled = disabled;
}

function setupSource(payload, isSample) {
  networkRanking = null;
  impactScope = 'station';
  ({ stations, source } = payload);
  // Switchstep is about elevator outages: stations without a mapped elevator
  // have nothing to analyse, so they are left out of the station list.
  if (stations.some(item => item.lifts > 0)) stations = stations.filter(item => item.lifts > 0);
  recentStations = [];
  lastStationKey.clear();
  rememberedScenarios.clear();
  scenarioKey = '';
  archiveSource = payload.archive;
  sample = isSample;
  statusSnapshot = null;
  showStatusSnapshot();
  $('station-picker').disabled = false;
  $('station-count').textContent = `${stations.length} stations with mapped elevators`;
  $('attribution').innerHTML = sample
    ? `<strong>Station data</strong> <a href="https://www.mass.gov/lists/mbta-and-transit-data-for-developers" target="_blank" rel="noopener">MassDOT / MBTA</a> · <a href="${html(source.terms)}" target="_blank" rel="noopener">Data terms</a> · GTFS snapshot`
    : `<strong>Station data</strong> ${html(source.name)}${source.name === 'Imported GTFS' ? '' : ' · Imported GTFS'}`;
  $('live-alerts').hidden = !sample;
  $('open-network').hidden = !sample;
  $('open-today').hidden = !sample;
  engineStatus('Relate WASM');
  cases();
}

// Places reachable step-free from a point (or that reach it, with reverse)
// with every elevator working, from the station's mapped pathways.
function stepFreeReach(start, reverse = false) {
  const next = new Map();
  for (const edge of station.edges) {
    const [a, b] = reverse ? [edge.to, edge.from] : [edge.from, edge.to];
    if (!next.has(a)) next.set(a, []);
    next.get(a).push(b);
  }
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) for (const id of next.get(queue.shift()) || []) if (!seen.has(id)) { seen.add(id); queue.push(id); }
  return seen;
}

// Fastest step-free times from a point with every elevator working, and
// whether that fastest path rides an elevator.
function fastestFrom(start) {
  const best = new Map([[start, { t: 0, lift: false }]]);
  const queue = [start];
  while (queue.length) {
    queue.sort((a, b) => best.get(a).t - best.get(b).t);
    const id = queue.shift();
    const here = best.get(id);
    for (const edge of station.edges) {
      if (edge.from !== id) continue;
      const t = here.t + edge.seconds;
      if (t < (best.get(edge.to)?.t ?? Infinity)) {
        best.set(edge.to, { t, lift: here.lift || Boolean(edge.facility) });
        queue.push(edge.to);
      }
    }
  }
  return best;
}

// Default journey: an entrance to a rail platform whose fastest step-free
// path rides an elevator, so a station opens on what an outage would break.
function liftJourney(entrances, platforms) {
  const rail = platforms.filter(point => !/(bus|busway|shuttle)/i.test(`${point.name} ${point.level}`));
  for (const needLift of [true, false]) {
    for (const entrance of entrances) {
      const best = fastestFrom(entrance.id);
      const target = rail.filter(point => best.has(point.id) && (!needLift || best.get(point.id).lift))
        .sort((a, b) => best.get(a.id).t - best.get(b.id).t)[0];
      if (target) return [entrance.id, target.id];
    }
  }
  return null;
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
  // Defaults prefer an entrance and platform that GTFS connects step-free.
  const entrances = station.choices.filter(point => point.kind === 'Entrance');
  const platforms = station.choices.filter(point => point.kind === 'Platform');
  const connected = id => platforms.some(point => point.id !== id && stepFreeReach(id).has(point.id));
  const journey = valid.has(preferredFrom) ? null : liftJourney(entrances, platforms);
  const first = valid.has(preferredFrom) ? preferredFrom : journey?.[0] || entrances.find(point => connected(point.id))?.id ||
    entrances[0]?.id || station.choices[0]?.id;
  if (!valid.has(preferredTo) && journey && first === journey[0]) preferredTo = journey[1];
  const reach = stepFreeReach(first);
  $('route-from').value = first;
  $('route-to').value = (preferredTo === ANY_EXIT && station.choices.some(point => point.kind === 'Entrance' && point.id !== first))
    ? ANY_EXIT : valid.has(preferredTo) && preferredTo !== first ? preferredTo :
      platforms.find(point => point.id !== first && reach.has(point.id))?.id || platforms.find(point => point.id !== first)?.id ||
      station.choices.find(point => point.id !== first)?.id || '';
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
    return `<label class="lift-row" title="${html(lift.inferred ? 'Inferred elevator from a pathway pair; no facility ID was supplied. ' + (lift.detail || '') : lift.detail)}"><span class="lift-text"><b>${html(lift.inferred ? 'PAIR' : '#' + lift.id)}</b><strong>${html(compactLift(lift))}</strong>${hint ? `<small class="impact">${html(hint)}</small>` : ''}</span><input class="toggle" type="checkbox" role="switch" data-lift="${html(lift.id)}" aria-label="Close ${html(liftText(lift.id))}" ${closures.has(lift.id) ? 'checked' : ''}></label>`;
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
  $('outage-mode').querySelector('[value=snapshot]').textContent = statusSnapshot.live ? 'Live MBTA alerts' : 'Imported MBTA alerts';
  panel.textContent = `${statusSnapshot.live ? 'Live · ' : ''}${noticeDate(statusSnapshot.at)} ET · ${count ? count + (count === 1 ? ' reported closure' : ' reported closures') : 'No matching closures here'}`;
}

function routeSignature(route) {
  return route?.edges.map(edge => edge.id || `${edge.from}:${edge.to}:${edge.start}`).join('|');
}

function recoverySignature(option) {
  return option && `${option.kind}:${option.from}:${option.to}:${routeSignature(option.route)}`;
}

// A saved view (camera and model origin) only fits the journey it was drawn for.
const journeyKey = () => `${station?.id}:${getSelection().from}:${getSelection().to}:${replayAlternate()?.from || ''}`;

function rememberCamera() {
  if (!renderedScene || !stationScene || !scenarioKey) return;
  const pose = stationScene.saveCamera();
  if (pose) cameraStates.set(renderedScene, { ...pose, journey: renderedJourney });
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
  endLive();
  suspendedLive = null;
  recentStations = [id, ...recentStations.filter(item => item !== id)].slice(0, 4);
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
  lastStationKey.set(id, key);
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
      const status = await workerCall('statusStation', { id, live: Boolean(statusSnapshot.live) }, [], signal);
      if (version !== stationVersion) return;
      statusSnapshot = { ...status, live: statusSnapshot.live };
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
  if (live && live.selection !== `${station.id}|${from}|${to}`) endLive();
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
  const recommendation = backupRoute(result, failure);
  const route = selectedRailPlan();
  const closureLabel = archivedNotice ? 'Recorded outage' : failure ? 'Simulated outage' : statusSnapshot && closed.size ? (statusSnapshot.live ? 'Live MBTA closures' : 'Imported MBTA closures') : closed.size ? 'Simulated closures' : 'Step-free transfer';
  let content = '';
  let action = '';
  if (failure) {
    const sameLift = recommendation?.attempts.find(item => item.facility === failure.facility);
    const recommendedTime = sameLift ? sameLift.seconds : recommendation?.seconds;
    const saved = failure.seconds != null && recommendedTime != null ? failure.seconds - recommendedTime : null;
    const extra = recommendation && recommendation.seconds - result.fastest.seconds;
    const alternate = failure.seconds == null && replayAlternate();
    const alternateLabel = alternate?.kind === 'exit' ? 'Other exit' : 'Other entrance';
    // Stranded: no detour, no backup and no other doorway in the station.
    const stranded = failure.seconds == null && recommendedTime == null && !alternate;
    const target = getSelection().to === ANY_EXIT ? 'an exit' : pointName(getSelection().to);
    content = stranded ? `<h2>No step-free route to ${html(target)}</h2>
      <p class="summary-copy">GTFS maps no step-free way around ${html(liftText(failure.facility))} and no other doorway that avoids it. Options outside the station are under Recovery.</p>
      <div class="comparison">${comparisonRow('Normal service', result.fastest.seconds, 'plan')}${comparisonRow(`With ${/^\d+$/.test(failure.facility) ? `#${html(failure.facility)}` : 'the elevator'} out`, null, 'fast')}</div>` : `<h2>${saved > 0 ? `<strong>${timeText(saved)}</strong><span>saved</span>` : recommendedTime != null && failure.seconds == null ? 'The backup stays connected'
      : alternate ? `${alternateLabel === 'Other exit' ? 'Leave by' : 'Enter at'} ${html(pointName(alternate.kind === 'exit' ? alternate.route.end : alternate.from))}`
      : failure.seconds != null ? `<strong>${timeText(failure.seconds)}</strong><span>with the detour</span>` : 'Recover from the failed elevator'}</h2>
      ${extra > 0 ? `<p class="summary-copy">Backup adds ${timeText(extra)} in normal service.</p>` : ''}
      ${alternate ? `<p class="summary-copy">No step-free way around ${liftText(failure.facility)} inside the station. The street walk between doorways is not mapped.</p>` : ''}
      <div class="comparison comparison-three">
      ${comparisonRow('Fastest · normal service', result.fastest.seconds, 'fast')}
      ${alternate ? comparisonRow(alternateLabel, alternate.route.seconds, 'plan') : recommendation ? comparisonRow('With backup', recommendedTime, 'plan') : ''}
      ${comparisonRow('With detour', failure.seconds, 'fast')}
      </div>`;
    if (stranded) content += '<button type="button" class="text-button" data-view="options">View recovery options →</button>';
    const label = replayState === 'playing' ? 'Pause replay' : replayState === 'paused'
      ? reducedReplay.matches ? 'Next replay step' : 'Resume replay' : 'Replay elevator failure';
    action = replayChapters().length > 1 ? `<button type="button" class="summary-action" data-replay aria-label="${label}">
      <span aria-hidden="true">${replayState === 'playing' ? 'Ⅱ' : '▶'}</span> ${label}</button>` : '';
  } else if (route?.rides) {
    content = `<h2><strong>${timeText(route.seconds)}</strong><span>to ${pointMap.get(route.end)?.kind === 'Platform' ? 'the platform' : 'a mapped exit'}</span></h2><p class="summary-copy">${route.rides} scheduled ${route.rides === 1 ? 'ride' : 'rides'} · Arrival ${serviceClock(route.arrival)} ET</p>`;
    action = '<button type="button" class="summary-action" data-view="options">View rail recovery</button>';
  } else if (!result?.fastest && waitOnly()) {
    const wait = waitOnly();
    const reopening = wait.route.waits.find(step => step.reopened.length);
    content = `<h2 class="historical-wait"><strong>${timeText(wait.totalSeconds)}</strong><span>in the historical replay</span></h2>
      <p class="summary-copy">No scheduled detour within two rides.${reopening ? ` The archive shows ${html(reopenedLifts(reopening))} back at ${serviceClock(reopening.end)} ET.` : ''} This is a recorded outcome, not a prediction of when an elevator will reopen.</p>`;
    action = '<button type="button" class="summary-action" data-view="options">View recovery options</button>';
  } else if (result?.fastest) {
    const incident = worstIncident();
    content = `<h2><strong>${timeText(result.fastest.seconds)}</strong><span>mapped transfer</span></h2>
      <p class="summary-copy">${incident ? 'Test a lift on the fastest route.' : 'This journey uses no mapped elevators.'}</p>`;
    if (incident) action = `<button type="button" class="summary-action" data-select-replay="${html(incident.edge)}"><span aria-hidden="true">▶</span> Simulate elevator failure</button>`;
  } else if (result && !result.baseline && !archivedNotice?.conflicts?.length) {
    // Not an outage: GTFS never connects these two places step-free.
    const { from, to } = getSelection();
    const starts = to === ANY_EXIT ? [] : station.choices.filter(point => point.kind === 'Entrance' && point.id !== from &&
      point.id !== to && stepFreeReach(to, true).has(point.id)).slice(0, 2);
    content = `<h2>No step-free route mapped</h2>
      <p class="summary-copy">MBTA's GTFS has no step-free path from ${html(pointName(from))} to ${html(to === ANY_EXIT ? 'an exit' : pointName(to))}, even with every elevator working.</p>
      ${starts.length ? `<p>Step-free from ${starts.map(point => html(pointName(point.id))).join(' or ')}.</p>` : ''}`;
    if (starts.length) action = `<button type="button" class="summary-action" data-start-at="${html(starts[0].id)}">Start at ${html(pointName(starts[0].id))}</button>`;
  } else if (result) {
    const conflict = archivedNotice?.conflicts?.find(item => item.reason === 'inaccessible_endpoint');
    content = `<h2>${conflict ? 'MBTA and GTFS disagree about access' : 'The direct route is disconnected'}</h2>
      <p class="summary-copy">${conflict ? `The MBTA advisory directs riders to elevator #${html(conflict.facility)}, while GTFS marks ${html(conflict.blockedName)} inaccessible. The conflicting pathway is excluded from routing.` : `${result.stationImpact.loss.count} mapped station connections lost in this scenario.`}</p>
      ${result.restoration && !conflict ? `<p>Reopening ${html(result.restoration.facilities.map(id => '#' + id).join(' and '))} would restore the requested route.</p>` : ''}`;
    if (conflict) action = '<button type="button" class="summary-action" data-view="evidence">View source evidence</button>';
    else if (result.restoration) action = '<button type="button" class="summary-action" data-view="impact">Explore elevator impact</button>';
  } else {
    content = '<h2>Choose a transfer</h2><p>Select a mapped origin and destination.</p>';
  }
  if (result?.fastest && !live) {
    action += `<button type="button" class="summary-action live-start" data-live-start${failure ? ` data-arm="${html(failure.facility)}"` : ''}>
      <span aria-hidden="true">●</span> Walk it live${failure ? ` · ${html(liftLabel(failure.facility))} fails on arrival` : ''}</button>`;
  }
  const focused = panel.contains(document.activeElement) ? document.activeElement?.getAttribute('data-replay') : null;
  panel.innerHTML = `<p class="eyebrow">${closureLabel}</p>${content}${action}`;
  if (focused !== null) panel.querySelector('[data-replay]')?.focus({ preventScroll: true });
  showIntro(failure);
}

// What Switchstep is and its three ways in, until the visitor closes it.
const INTRO_KEY = 'switchstep-intro-closed';
function showIntro(failure) {
  const card = $('intro-card');
  let closed = false;
  try { closed = localStorage.getItem(INTRO_KEY) === '1'; } catch { /* private mode */ }
  card.hidden = closed || !!live || !sample || !result?.fastest;
  if (card.hidden) return;
  const lift = failure ? liftLabel(failure.facility) : 'an elevator';
  card.innerHTML = `<div class="intro-head"><p class="eyebrow">How it works</p>
      <button type="button" class="intro-close" data-intro-close aria-label="Close how it works">×</button></div>
    <p class="intro-lead">The elevators, platforms and step-free pathways of ${stations.length} MBTA stations form a <b>Relate</b> graph, queried with Cypher in this browser.</p>
    <ol class="intro-steps">
      ${failure ? `<li><button type="button" data-replay><span><b>Replay</b> what ${html(lift)} failing costs</span></button></li>` : ''}
      <li><button type="button" data-live-start${failure ? ` data-arm="${html(failure.facility)}"` : ''}><span><b>Walk it live</b>: elevators fail as you go, and the graph shows what each one cuts</span></button></li>
      <li><button type="button" data-intro-network><span><b>Across the network</b>: journeys between stations that survive an elevator failure</span></button></li>
    </ol>`;
}
document.addEventListener('click', event => {
  if (event.target.closest('[data-intro-close]')) {
    try { localStorage.setItem(INTRO_KEY, '1'); } catch { /* private mode */ }
    $('intro-card').hidden = true;
  }
  if (event.target.closest('[data-intro-network]')) $('open-network').click();
});

function waitOnly() {
  const options = recoveryOptions();
  return options.every(option => option.kind === 'wait' || option.conditional) ? options.find(option => option.kind === 'wait') : null;
}

function comparisonRow(label, seconds, type) {
  return `<div class="comparison-row ${type}"><span>${label}</span><b>${seconds == null ? 'No path' : timeText(seconds)}</b></div>`;
}

// The elevator the replay fails: one the rider reaches partway along the
// route and can detour around inside the station tells the most, then the
// one whose failure costs the most time.
function worstIncident() {
  const story = item => (item.prefix > 0 ? 1 : 0) + (item.recovery ? 2 : 0);
  return result?.fastest?.attempts.reduce((worst, item) => !worst || story(item) > story(worst) ||
    story(item) === story(worst) && (item.seconds ?? Infinity) > (worst.seconds ?? Infinity) ? item : worst, null);
}

function optionTitle(option) {
  if (option.kind === 'wait') return 'Wait and replan';
  if (option.kind === 'rail') return option.followsAdvisory ? 'Published rail recovery' : 'Rail recovery';
  return { station: activeFailure || closed.size ? 'Station reroute' : 'Mapped station route',
    exit: 'Alternate exit', entrance: 'Alternate entrance' }[option.kind];
}

function recoveryOptions() { return result?.recovery.options || []; }
// With no backup from the same origin, the replay's last chapter shows the
// best mapped in-station alternative: another entrance or another exit.
function replayAlternate() {
  // Another doorway only when the failed landing has no detour of its own.
  if (!activeFailure || activeFailure.recovery || backupRoute(result, activeFailure)) return null;
  const option = recoveryOptions().find(item => item.kind === 'entrance' || item.kind === 'exit');
  return option ? { route: option.route, from: option.from, kind: option.kind, leave: option.leave } : null;
}
function selectedRecovery() { return recoveryOptions()[recoveryIndex]; }

// One title per replay chapter, shared by the replay card and the route diagram.
function replayTitle(phase, failure = activeFailure) {
  const lift = /^\d+$/.test(failure.facility) ? `elevator #${failure.facility}` : 'the elevator';
  const alternate = replayAlternate();
  if (phase === 'approach') return `Original route approaches ${lift}`;
  if (phase === 'outage') return 'Elevator unavailable';
  if (phase === 'detour') {
    if (!failure.recovery) return alternate?.leave ? 'Turn back to the street' : 'No mapped route from the failed landing';
    const earlier = result.fastest.edges.slice(0, result.fastest.edges.findIndex(edge => edge.id === failure.edge));
    return failure.recovery.edges.some(edge => earlier.some(previous => previous.from === edge.to && previous.to === edge.from))
      ? 'Turn back and reroute' : 'Recover from the landing';
  }
  if (backupRoute(result, failure)) return 'Backup from the start';
  return alternate ? alternate.kind === 'exit' ? 'Leave by another exit' : 'Re-enter at another entrance' : 'No backup within this time budget';
}

// A wait-and-replan itinerary mixes waits, walks and rides; station views draw its walks.
function stationLegs(option) {
  return option?.kind === 'wait' && !option.route.rides
    ? { ...option.route, edges: option.route.edges.filter(edge => edge.type === 'walk') } : option?.route;
}

const reopenedLifts = step => step.reopened.map(key => '#' + key.split('/').pop()).join(', ');

function waitDetail(option) {
  const { route } = option;
  const title = edge => edge.type === 'wait' ? (edge.reopened.length ? `Wait until ${reopenedLifts(edge)} reopens` : 'Wait and recheck')
    : edge.type === 'ride' ? `${edge.route} toward ${edge.headsign}` : edge.facility ? liftText(edge.facility) : 'Walkway';
  const place = edge => edge.type === 'ride' ? `${edge.fromPoint.stationName} → ${edge.toPoint.stationName}`
    : edge.type === 'wait' ? edge.fromPoint.name : `${edge.fromPoint.name} → ${edge.toPoint.name}`;
  return `${route.rides ? '<div id="rail-slot"></div>' : ''}
    <div class="analysis-subhead"><h3>Wait and replan</h3><span>${html(route.date)}</span></div>
    <dl class="analysis-stats rail-stats"><div><dt>Waiting</dt><dd>${timeText(option.waitingSeconds)}</dd></div><div><dt>Station pathways</dt><dd>${timeText(option.walkingSeconds)}</dd></div><div><dt>On trains</dt><dd>${timeText(option.ridingSeconds)}</dd></div></dl>
    <ol class="rail-leg-list">${route.edges.map(edge => `<li${edge.type === 'wait' ? ' class="wait-leg"' : ''}><b>${html(title(edge))}</b>
      <small>${html(place(edge))} · ${serviceClock(edge.start)}–${serviceClock(edge.end)} ET</small></li>`).join('')}</ol>
    <p class="route-scope">Lift status is checked each minute. The reopening time comes from the archived notice and is not used in advance.</p>
    ${route.rides ? '' : '<div id="route-preview-slot"></div>'}`;
}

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
    schedule_unavailable: 'The selected historical date is outside the bundled timetable. Scheduled recovery is unknown.',
    no_scheduled_route: 'No scheduled detour within two rides and 90 minutes under the closures at departure.'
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
      <small>${option.conditional ? 'Mapped portion · Street connection unknown' : option.kind === 'wait' ? 'Replay of the archived reopening' : option.route.rides ? 'Scheduled journey' : 'Total journey'}</small>
      <small class="candidate-facts">${option.kind === 'wait' ?
        `Wait ${timeText(option.waitingSeconds)} · ${option.route.rides ? `${option.route.rides} scheduled ${option.route.rides === 1 ? 'ride' : 'rides'}` : 'No trains'}` : option.route.rides ?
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
          ${chosen.kind === 'wait' ? `<div><dt>Waiting</dt><dd>${timeText(chosen.waitingSeconds)}</dd></div>` : ''}
          <div><dt>${fromLanding ? 'Remaining walk' : 'Mapped walk'}</dt><dd>${timeText(chosen.kind === 'wait' ? chosen.walkingSeconds : walkingTime(chosen.route))}</dd></div>
          <div><dt>${fromLanding ? 'Remaining lifts' : 'Mapped lifts'}</dt><dd title="${html(chosen.requiredLifts.map(liftText).join(' · '))}">${html(optionLifts(chosen))}</dd></div>
          ${chosen.route.rides ? `<div><dt>Train transfers</dt><dd>${Math.max(0, chosen.route.rides - 1)}</dd></div>` : ''}
        </dl>
        ${chosen.conditional ? '<p class="route-scope">Street connection time unknown</p>' : ''}
      </section>
      ${status ? `<p role="status">${status}</p>` : ''}
    </aside>
    <section class="recovery-detail" aria-label="Selected route and directions">
      ${chosen.conditional ? `<p class="route-scope">${chosen.leave ? `Go back out by ${html(pointName(chosen.leave.end))} (${timeText(chosen.leave.seconds)} mapped), then re-enter here. `
        : ''}The mapped route ${chosen.kind === 'entrance'
        ? 'starts at the alternate entrance' : 'ends at the alternate exit'}. Confirm the outdoor connection and allow extra time.</p>` : ''}
      ${chosen.kind === 'wait' ? waitDetail(chosen) : chosen.route.rides ? `<div id="rail-slot"></div><div class="analysis-subhead"><h3>Scheduled journey</h3><span>${html(railResult.date)}</span></div>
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

// Notices per elevator, 2019–2026 (public/data/notice-history.json), for the
// failure-weighted route choice. Until it loads, the frontier shows no average.
let liftAlerts = null;
fetch(new URL(`${import.meta.env.BASE_URL}data/notice-history.json`, document.baseURI).href)
  .then(response => response.ok ? response.json() : null)
  .then(history => { liftAlerts = history?.liftAlerts || {}; if (view === 'frontier') showFrontier(); })
  .catch(() => { liftAlerts = {}; });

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
  const exposure = item => liftAlerts ? failureExposure(item, liftAlerts) : null;
  const averageText = item => {
    const found = exposure(item);
    if (!found) return '…';
    if (!found.lifts) return 'No elevator on this route';
    if (found.expected == null) return 'Can disconnect';
    return found.disconnectShare > 0 ? `${timeText(found.expected)} · ${Math.round(found.disconnectShare * 100)}% disconnect` : timeText(found.expected);
  };
  const chosen = exposure(row);
  const mostLikely = chosen?.mostLikely?.alerts ? `#${chosen.mostLikely.lift}, noticed ${chosen.mostLikely.alerts} times since 2019` : null;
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
          <div><dt>Average if one lift fails</dt><dd>${averageText(row)}</dd></div>
          ${rows.length > 1 && row !== rows[0] && rows[0].attempts?.length ? `<div><dt>Fastest route, average if one lift fails</dt><dd>${averageText(rows[0])}</dd></div>` : ''}
        </dl>
        ${mostLikely ? `<p class="risk-likely">Most reported elevator on this route: ${html(mostLikely)}. The average weights each lift by its published notice count.</p>` : ''}
        ${row.worst == null ? '<p>A single elevator outage can disconnect this route.</p>' : ''}
        <h4>Required lifts</h4><p>${lifts.length ? html(lifts.map(liftText).join(' · ')) : 'None'}</p>
        ${applied ? '' : `<button type="button" class="button accent" data-apply-risk>Use this route</button>
          <p>Sets the backup time budget to ${timeText(row.extra)}.</p>`}
      </section>
    </div>
    ${rows.length > 1 ? `<details class="analysis-extra"><summary>Frontier data</summary>
      <table class="frontier-table"><thead><tr><th scope="col">Route</th><th scope="col">Normal</th><th scope="col">Extra</th><th scope="col">Worst case</th><th scope="col">Average if one lift fails</th></tr></thead>
      <tbody>${rows.map((item, index) => `<tr><th scope="row"><button type="button" class="text-button" data-risk="${index}" aria-pressed="${riskIndex === index}">${html(label(item))}</button></th><td>${timeText(item.seconds)}</td><td>${positiveTime(item.extra)}</td><td>${item.worst == null ? 'Can disconnect' : timeText(item.worst)}</td><td>${averageText(item)}</td></tr>`).join('')}</tbody></table>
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
      <div><h3>${title}</h3><p>${html(path.date || railResult.date)} · Depart ${serviceClock(path.departure)} ET</p></div>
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
  if (view === 'options') return stationLegs(selectedRecovery());
  if (view === 'frontier') return result?.frontier[riskIndex];
  if (view === 'evidence') {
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
  const option = activeFailure && selectedRecovery();
  if (option) return { route: option.route, from: option.from, label: `Recovery · ${optionTitle(option)}` };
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
  if (view === 'options' || view === 'frontier') return Boolean(previewRoute()) && modelAvailable(station, [previewRoute()]);
  return (result.dependencies.length > 0 || Boolean(result.fastest || result.baseline))
    && modelAvailable(station, [result.fastest, result.recommended, result.baseline]);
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
      title = replayTitle(replayPhase);
      status = replayPhase === 'outage' ? liftText(activeFailure.facility) : '';
    } else if (replayPhase === 'backup' || replayPhase === 'complete' && (backupRoute(result, activeFailure) || replayAlternate())) {
      route = backupRoute(result, activeFailure) || replayAlternate()?.route;
      if (!backupRoute(result, activeFailure) && route) origin = replayAlternate().from;
      title = replayTitle('backup');
    } else if (replayPhase === 'detour' || replayPhase === 'complete') {
      route = activeFailure.recovery || replayAlternate()?.leave;
      origin = activeFailure.before;
      title = replayTitle('detour');
    }
  }
  if (!route && !replayPhase) {
    const available = recoveryOptions()[0];
    if (available && !available.route.rides) {
      route = stationLegs(available);
      origin = available.from;
      title = optionTitle(available);
      status = available.conditional ? 'Street connection time unknown'
        : available.kind === 'wait' ? `Wait ${timeText(available.waitingSeconds)} at the platform first` : '';
    } else if (available?.route.rides) {
      title = 'Scheduled rail recovery available';
      status = timeText(available.route.seconds) + ' to a mapped exit';
    }
  }
  const note = !modelFallback && liftFree() ? 'No elevator on this route · the 3D view shows elevator journeys' : undefined;
  panel.innerHTML = stationRouteDiagram({ title, route, origin, status, pointName, liftText, note });
}

function showChart() {
  const onStation = view === 'compare';
  const canPreview = !onStation && hasPreview();
  const preview = canPreview && previews.has(view);
  const diagram = onStation && sceneMode === 'model' && (modelFallback || (!live && liftFree()));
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
  $('context-strip').hidden = !(live && onStation && contextOpen);
  $('open-context').hidden = !(live && onStation);
  $('scene-workspace').inert = !!(live && onStation && contextOpen);
  if (!station || !result) {
    $('route-schematic').replaceChildren();
    return;
  }
  if (live && onStation && contextOpen) showContext();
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
  if (live) {
    $('legend').innerHTML = [['rider', 'You'], ['walked', 'Walked'], ['plan', live.state.choice === 'fastest' ? 'Plan · fastest' : 'Plan · resilient'],
      ...(live.plan.fastest && live.plan.route && routeSignature(live.plan.fastest) !== routeSignature(live.plan.route) ? [['fast', 'Fastest from here']] : []),
      ...(live.state.closed.length ? [['lift', 'Elevator out']] : []),
      ...(() => {
        const layers = liveLayers();
        return [...(layers.abandoned ? [['abandoned', 'Plan before the failure']] : []),
          ...(layers.losses.some(item => completeLoss(item.level)) ? [['loss-full', 'Access lost']] : []),
          ...(layers.losses.some(item => item.level === 'partial') ? [['loss-partial', 'Access reduced']] : []),
          ...(layers.losses.some(item => item.level === 'slower') ? [['loss-slower', 'Slower']] : []),
          ...(layers.fallbacks.length ? [['fallback', 'Fallbacks']] : [])];
      })()]
      .map(([className, text]) => `<span class="legend-item ${className}"><i></i>${text}</span>`).join('') +
      '<span class="legend-footer">Click a place to walk there · click an elevator to report it out</span>' + (useModel ? modelInfo() : '');
    return;
  }
  if (sharedRoute(result, activeFailure)) series.push(['plan', sharedLabel()]);
  else {
    if (result.fastest) series.push(['fast', activeFailure ? 'Original / detour' : 'Fastest']);
    if (backupRoute(result, activeFailure)) series.push(['plan', 'Backup']);
    else if (replayAlternate()) series.push(['plan', replayAlternate().kind === 'exit' ? 'Other exit' : 'Other entrance']);
  }
  if (result.baseline) series.push(['fast', 'Before closures']);
  if (activeFailure) series.push(['lift', 'Outage']);
  $('legend').innerHTML = series.map(([className, text]) => `<span class="legend-item ${className}"><i></i>${text}</span>`).join('') +
    (result.baseline && !result.fastest && selectedRailPlan()?.rides ? '<span class="legend-footer">Shown: route before closures · View rail recovery for the scheduled alternative</span>' : '') +
    (useModel ? modelInfo() : '');
}

function modelInfo() {
  return `<details class="model-info"><summary aria-label="About the station model" title="About the station model">i</summary><div class="model-info-popover"><strong>About this view</strong><p class="model-note">${html(modelNote())}</p><p>Routes use mapped data; slopes and on-site conditions are not independently verified. Some elevator IDs and timings are inferred.</p></div></details>`;
}

// What the 3D view is built from, shown under it.
function modelNote() {
  return stationScene?.topology ? 'GTFS maps no positions here: layout from GTFS levels and pathway lengths · scenery: schematic'
    : 'Levels and routes: GTFS · scenery: schematic';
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

// One label for a fastest route that is also the recommended one.
function sharedLabel() {
  return result.fastest.edges.some(edge => edge.facility) ? 'Fastest · recommended' : 'Step-free route · no elevators';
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
  if (sharedRoute(result, activeFailure)) series.push(['plan', sharedLabel()]);
  else {
    if (result?.fastest) series.push(['fast', activeFailure ? 'Original route / detour' : 'Fastest route']);
    if (backupRoute(result, activeFailure)) series.push(['plan', 'Recommended backup']);
  }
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
    const walking = onStation && live;
    const trail = walking ? live.trail : null;
    if (walking) live.trail = null;
    const shown = stationScene.update(station, result, origin, onStation ? activeFailure : null, {
      focus, exploded, focusedFloor: onStation ? focusedFloor : '', compact: !onStation, to: getSelection().to,
      preview: route && !walking ? { route, from, type: 'plan' } : null, camera: cameraStates.get(view)?.journey === journeyKey() ? cameraStates.get(view) : undefined,
      highlightedLeg: view === 'options' ? directionEdge : dependencyEdges.get(view),
      closed: walking ? live.state.closed : result.recovery.closed, alternate: onStation && !walking ? replayAlternate() : null,
      armed: walking ? live.state.armed : [],
      live: walking ? {
        origin: live.state.origin, position: live.state.position, to: live.state.to === ANY_EXIT ? live.plan.route?.end : live.state.to,
        walked: live.state.walked, plan: live.plan.route, fastest: live.plan.fastest, arrived: live.state.arrived,
        highlight: liveHighlight, trail, reduced: reducedReplay.matches, ...liveLayers(),
        onPlace: id => liveCall({ type: 'move', point: id })
      } : null,
      onLift: id => {
        if (onStation) inspectedLift = id === inspectedLift ? '' : id;
        else if (view === 'impact') impactLiftId = id;
        else previewLifts.set(view, id);
        dependencyEdges.delete(view);
        // The context graph follows the lift picked in 3D: what its failure would cut.
        if (walking) liveCall({ type: 'refresh' });
        renderAnalysis();
        $('scene-pins').querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
      }
    });
    renderedScene = shown ? view : '';
    renderedJourney = journeyKey();
    const note = $('legend').querySelector('.model-note');
    if (note && shown) note.textContent = modelNote();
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
    if (walking && focus && shown) {
      const out = live.state.closed.includes(focus.id);
      const armed = live.state.armed.includes(focus.id);
      const fact = live.context.lifts.find(item => item.lift === focus.id);
      $('lift-peek').innerHTML = `<b>${html(liftText(focus.id))}</b>
        <span>${out ? 'Out of service on this journey' : armed ? 'Will fail when you reach it' : 'In service'}${fact ? ` · ${fact.legs} pathways need it${fact.cuts.length ? ` · ${out ? 'cuts' : 'would cut'} ${fact.cuts.length} step-free ${fact.cuts.length === 1 ? 'place' : 'places'}` : ''}` : ''}</span>
        <span class="peek-actions">
          ${out ? `<button type="button" class="toggle-lift" data-live-action="reopen" data-lift="${html(focus.id)}">Back in service</button>`
            : `<button type="button" class="toggle-lift" data-live-action="fail" data-lift="${html(focus.id)}">Out of service now</button>
               ${armed ? '' : `<button type="button" data-live-action="arm" data-lift="${html(focus.id)}">Fail when I reach it</button>`}`}
          ${stationScene.selectionCenter ? '<button type="button" data-focus-selection>Focus lift</button>' : ''}
        </span>`;
    } else if (onStation && focus && shown) {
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

// The 3D view is for journeys that ride an elevator. A route without one
// (level walks, ramps) is shown as the ordered route diagram instead.
function liftFree() {
  if (!result?.fastest || activeFailure || result.baseline || closed.size) return false;
  return ![result.fastest, result.recommended].filter(Boolean).some(route => route.edges.some(edge => edge.facility));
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
      <table class="query-runs"><thead><tr><th>Used for</th><th>Parameters</th><th>Rows</th><th>ms</th></tr></thead>
        <tbody>${row.runs.map(run => `<tr><td>${html(run.step)}</td><td><code>${html(JSON.stringify(run.params))}</code></td>
          <td>${run.rows}</td><td>${run.ms.toFixed(2)}${run.cached ? '<small>cached plan</small>' : ''}</td></tr>`).join('')}</tbody></table>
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
    </article>` : statusSnapshot ? `<article class="evidence-source"><small>${statusSnapshot.live ? 'Live MBTA alerts' : 'Imported MBTA alerts'}</small><h3>${html(noticeDate(statusSnapshot.at))} ET</h3>
      ${statusSnapshot.notices.length ? `<ul>${statusSnapshot.notices.map(notice => `<li><b>#${html(notice.lift)}</b> · ${html(notice.title)}</li>`).join('')}</ul>` : '<p>No matching closures at this station.</p>'}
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
  const dependencyQuery = result?.queries?.find(row => row.cypher.includes('<-[:NEEDS]-(e:Leg)'));
  const failureMatches = focused && activeFailure?.facility === focused;
  const projection = failureMatches && result.queries?.find(row => row.cypher.includes('AS closed'));
  const before = projection?.runs?.find(run => Array.isArray(run.params.closed) && !run.params.closed.includes(focused));
  const after = projection?.runs?.find(run => Array.isArray(run.params.closed) && run.params.closed.includes(focused));
  const causalEvidence = focused && dependencyQuery ? `<section class="evidence-cause" aria-label="How the graph informs this decision">
    <h3>From elevator dependency to route decision</h3>
    <p><b>${html(liftText(focused))}</b> ← <code>NEEDS</code> ← ${links.length} directed ${links.length === 1 ? 'pathway' : 'pathways'} returned for this elevator by the station-wide query below.
    ${failureMatches ? ` In this simulated failure, routing excludes that elevator from the landing and ${activeFailure.seconds == null ? 'finds no step-free detour' : `finds a ${timeText(activeFailure.seconds)} total journey instead of ${timeText(result.fastest.seconds)} normally`}.` : ' A closure makes these pathways unavailable to the route planner.'}</p>
    <details class="analysis-extra"><summary>Cypher that identified the dependencies</summary>
      <pre>${html(dependencyQuery.cypher)}</pre><p>Parameters: <code>${html(JSON.stringify(dependencyQuery.runs[0]?.params || {}))}</code> · ${dependencyQuery.rows} station-wide rows · ${dependencyQuery.ms.toFixed(2)} ms in Relate WASM.</p>
      <p>Cypher reads the relationships. The JavaScript route planner computes the effect of the closure.</p></details>
    ${before && after ? `<details class="analysis-extra"><summary>Cypher that applied the closure</summary>
      <p>Closed lifts before and after: <code>${html(JSON.stringify(before.params.closed))}</code> → <code>${html(JSON.stringify(after.params.closed))}</code>.</p>
      <pre>${html(projection.cypher)}</pre>
      <p>Relate marks the dependent pathways closed. The planner excludes those pathways when routing from the elevator landing.</p>
    </details>` : ''}</section>` : '';

  $('evidence-view').innerHTML = `<header class="analysis-title"><h2>${evidenceTitle}</h2></header>
    <div class="evidence-workspace">
      <section class="evidence-sources" aria-label="Sources and analysis subject">
        ${sources}
        ${subject}
        ${blocked && guidance ? `<details class="analysis-extra"><summary>Full MBTA advisory</summary><p><b>${html(archivedNotice.title)}</b></p><p>${html(guidance)}</p></details>` : ''}
      </section>
      <section class="evidence-relationships" aria-label="Graph relationships">
        ${causalEvidence}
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
      <div class="lift-ranking-head"><h2>Elevators</h2>
        <div class="matrix-directions" role="group" aria-label="Ranking scope">
          <button type="button" data-lift-scope="station" aria-pressed="${impactScope === 'station'}">Station</button>
          <button type="button" data-lift-scope="network" aria-pressed="${impactScope === 'network'}">Network</button>
        </div></div>
      ${impactScope === 'network' ? networkList(focus) : ranked.length ? `<div class="lift-ranking-list">${ranked.map(row => `<button type="button" data-impact-lift="${html(row.id)}" aria-pressed="${row.id === focus?.id}">
        <span>${html(liftText(row.id))}</span><b>${row.impact.count}</b><small>${row.closed ? 'Closed' : 'Available'}</small></button>`).join('')}</div>` :
        '<p>No mapped elevators at this station.</p>'}
    </section>
    <section class="impact-detail" aria-label="Connectivity and equipment effects">
      ${activeFailure && focus?.id === activeFailure.facility && activeFailure.seconds != null && result.fastest ? `<p class="impact-delay"><b>Access and travel time are different:</b> ${impact.loss.count === 0 ? 'All mapped endpoint pairs remain connected under the current closures; ' : ''}if ${html(liftLabel(focus.id))} fails on this journey, the modeled trip changes from ${timeText(result.fastest.seconds)} to ${timeText(activeFailure.seconds)}.</p>` : ''}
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

function networkList(focus) {
  if (!networkRanking) return '<p role="status">Ranking every mapped elevator…</p>';
  const rows = networkRanking.lifts.filter(row => row.cut > 0);
  const stranding = networkRanking.lifts.filter(row => row.isolated.length).length;
  return `<p class="network-note">${stranding} of ${networkRanking.lifts.length} elevators alone strand a platform</p>
    <div class="lift-ranking-list">${rows.map(row => `<button type="button" data-network-lift="${html(row.station)}|${html(row.lift)}"
      aria-pressed="${row.station === station?.id && row.lift === focus?.id}">
      <span>#${html(row.lift)} · ${html(row.stationName)}</span><b>${row.cut}</b>
      <small>${row.isolated.length ? `Strands ${row.isolated.length} ${row.isolated.length === 1 ? 'platform' : 'platforms'}` : 'Every platform keeps access'}</small></button>`).join('')}</div>`;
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

// ---- Live journey ---------------------------------------------------------

const clockText = seconds => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
const liftLabel = id => /^\d+$/.test(id) ? `#${id}` : (station?.lifts?.find(lift => lift.id === id)?.name || `elevator ${id}`);

// The pathways the rider walked during the last action, to animate the pin.
function trailOf(previous, next) {
  if (!previous) return null;
  const before = previous.walked.length;
  if (next.walked.length > before && next.walked.slice(0, before).every((edge, index) => edge.id === previous.walked[index].id)) {
    return [previous.position, ...next.walked.slice(before).map(edge => edge.to)];
  }
  if (next.walked.length === before - 1) return [previous.position, next.position];
  return null;
}

async function liveCall(action) {
  if (!station) return;
  // One journey call at a time: a refresh asked for meanwhile (the timetable
  // finished loading) runs after it, on the state it leaves.
  if (liveBusy) { if (action.type === 'refresh') liveRefresh = true; return; }
  liveBusy = true;
  $('live-panel').setAttribute('aria-busy', 'true');
  const { from, to, pace, budget } = getSelection();
  const starting = action.type === 'start' || !live;
  // Elevators already out in this scenario (simulated, recorded or live) are
  // known from the first step. A surprise failure stays a surprise.
  const known = starting ? (result?.recovery.closed || [...closed]).filter(id => id !== activeFailure?.facility && !(action.armed || []).includes(id)) : [];
  const payload = {
    id: station.id, state: starting ? null : live.state, focus: inspectedLift,
    action: starting ? { type: 'start', from, to, pace, budget: Math.max(budget, 120), closed: known, ...action } : action
  };
  try {
    const previous = starting ? null : live.state;
    const next = await workerCall('journey', payload);
    if (station?.id !== next.state.station || (!starting && !live)) return;
    const kept = live && !starting && next.state.position === live.state.position && next.state.closed.join() === live.state.closed.join() && next.state.to === live.state.to ? live.rail : null;
    const contextSnapshot = starting
      ? { context: next.illustration?.context || next.context, state: next.illustration?.state || next.state, queries: next.queries, routesPending: next.routesPending, loopStarted: null }
      : live.contextSnapshot;
    live = { ...next, contextSnapshot, trail: trailOf(previous, next.state), rail: kept, selection: starting ? `${station.id}|${from}|${to}` : live.selection };
    if (starting) {
      stopReplay();
      $('workspace').classList.add('live-mode');
      updateJourneyMode('walk');
    }
    if (next.routesPending) {
      const journey = live;
      workerCall('networkWait').then(() => { if (live === journey) liveCall({ type: 'refresh' }); }, () => {});
    }
  } catch (error) {
    reportError(error);
  } finally {
    liveBusy = false;
    $('live-panel').removeAttribute('aria-busy');
  }
  showLive();
  showChart();
  if (liveRefresh) {
    liveRefresh = false;
    if (live) liveCall({ type: 'refresh' });
  }
}

// What the 3D model adds to a live journey: the plan the last failure ended,
// where each elevator out was found, the places losing step-free access, and
// the fallbacks when no step-free route is left.
function liveLayers() {
  const { state, plan, context } = live;
  const byId = new Map(station.edges.map(edge => [edge.id, edge]));
  const lastFail = [...state.events].reverse().find(item => ['fail', 'reopen'].includes(item.kind));
  let abandoned = null;
  if (lastFail?.kind === 'fail' && lastFail.planned?.length) {
    const edges = lastFail.planned.map(id => byId.get(id)).filter(Boolean);
    const start = edges.findIndex(edge => edge.from === lastFail.position);
    const rest = start >= 0 ? edges.slice(start) : [];
    const current = new Set((plan.route?.edges || []).map(edge => edge.id));
    if (rest.length && rest.some(edge => !current.has(edge.id))) abandoned = { edges: rest, from: lastFail.position, end: rest.at(-1).to };
  }
  const failures = state.closed.map(lift => {
    const item = [...state.events].reverse().find(row => row.kind === 'fail' && row.lift === lift);
    return item && { position: item.position, label: `× ${liftLabel(item.lift)} out${item.source === 'known' ? ' before you left' : ` · ${clockText(item.at)}`}` };
  }).filter(Boolean);
  const losses = context.nodes.filter(node => node.type === 'place' && node.loss && node.impactScope === 'actual')
    .map(node => ({ point: node.point, kind: node.kind, level: node.loss, streetIn: node.streetIn, streetOut: node.streetOut, lost: node.lost, had: node.had, delay: node.delay, slower: node.slower }));
  const fallbacks = !plan.route ? plan.options.map(option => ({ ...option.route, from: option.from, label: option.kind })) : [];
  return { abandoned, failures, losses, fallbacks };
}

function endLive() {
  if (!live) return;
  live = null;
  contextOpen = false;
  suspendedLive = null;
  liveHighlight = contextSelection = '';
  $('workspace').classList.remove('live-mode', 'context-open');
  $('scene-workspace').inert = false;
  $('open-context').hidden = true;
  $('open-context').setAttribute('aria-expanded', 'false');
  $('live-panel').hidden = true;
  $('summary').hidden = false;
  $('replay-dock').hidden = false;
  $('context-strip').hidden = true;
  updateJourneyMode('simulate');
}

function liveInstruction(edge) {
  if (!edge) return '';
  const to = pointMap.get(edge.to);
  return edge.facility ? `Take ${/^\d+$/.test(edge.facility) ? `elevator #${html(edge.facility)}` : 'the elevator'} to ${html(to?.level || to?.name || edge.to)}`
    : `Walk to ${html(pointName(edge.to))}`;
}

function liveEvent(item, _, events) {
  const state = { events };
  const place = id => html(pointName(id));
  const change = item.remainingBefore !== undefined
    ? item.remainingAfter == null ? '<em class="cut">No step-free route left from here</em>'
      : item.remainingBefore != null && item.remainingBefore === item.remainingAfter ? '<em>Does not affect your route time</em>'
      : `<em>${item.remainingBefore == null ? 'Route' : timeText(item.remainingBefore)} → ${timeText(item.remainingAfter)} to go${item.worstAfter != null && item.worstAfter !== item.remainingAfter ? ` · worst ${timeText(item.worstAfter)}` : ''}</em>` : '';
  const text = {
    start: () => `Start at ${place(item.position)}`,
    move: () => `Walked to ${place(item.to)} <small>${timeText(item.seconds)}</small>`,
    fail: () => item.source === 'known' ? `<b>${html(liftLabel(item.lift))} already out</b> when the journey started`
      : `<b>${html(liftLabel(item.lift))} out</b>${item.discovered ? ' · found on arrival' : ''} at ${place(item.position)}`,
    arm: () => `${html(liftLabel(item.lift))} will fail when you reach it`,
    reopen: () => `${html(liftLabel(item.lift))} back in service${item.resolves != null ? ` <small>ends the failure of ${clockText(state.events[item.resolves]?.at ?? 0)}</small>` : ''}`,
    retarget: () => `${item.fallback ? 'Fallback: leave by' : 'New destination:'} ${place(item.to)}`,
    choose: () => `Following the ${item.choice === 'fastest' ? 'fastest' : 'resilient'} plan`,
    back: () => `Stepped back to ${place(item.to)}`,
    street: () => `Street walk to ${place(item.to)} <small>not mapped</small>`,
    relocate: () => `Position corrected to ${place(item.to)} <small>not walked</small>`,
    arrive: () => `<b>Arrived</b> at ${place(item.position)}`
  }[item.kind]?.() || item.kind;
  return `<li class="live-event ${item.kind}"><time>${clockText(item.at)}</time><span>${text}${change ? `<br>${change}` : ''}</span></li>`;
}

function showLive() {
  const panel = $('live-panel');
  if (live) $('intro-card').hidden = true;
  if (!live || view !== 'compare') {
    panel.hidden = true;
    if (!live) return;
  }
  panel.hidden = view !== 'compare';
  $('summary').hidden = true;
  $('replay-dock').hidden = true;
  const { state, plan } = live;
  const affected = new Set(live.context.nodes.filter(node => node.type === 'place' && node.loss).map(node => node.point)).size;
  $('context-count').hidden = affected === 0;
  $('context-count').textContent = affected ? String(affected) : '';
  const route = plan.route;
  const remaining = route?.seconds;
  const exposure = route && liftAlerts ? failureExposure(route, liftAlerts) : null;
  const planLifts = route ? [...new Set(route.edges.map(edge => edge.facility).filter(Boolean))] : [];
  const nextLift = planLifts.find(id => !state.armed.includes(id));
  const destinations = station.choices.filter(point => point.id !== state.position);
  const reached = state.arrived;
  const head = reached ? `<h2><strong>${timeText(state.elapsed)}</strong><span>journey, arrived</span></h2>`
    : route ? `<h2><strong>${timeText(remaining)}</strong><span>to go</span></h2>`
    : '<h2 class="live-cut">No step-free route from here</h2>';
  const risk = route ? `<dl class="live-risk">
      <div><dt>If an elevator ahead fails</dt><dd>${route.worst == null ? `<span class="cut">stranded if ${html([...new Set((route.attempts || []).filter(attempt => !attempt.recovery).map(attempt => liftLabel(attempt.facility)))].join(', '))} fails</span>` : planLifts.length ? timeText(route.worst) : 'no elevator ahead'}</dd></div>
      ${exposure && planLifts.length ? `<div><dt>Weighted by notice history</dt><dd>${exposure.expected == null ? '—' : timeText(exposure.expected)}</dd></div>` : ''}
    </dl>` : '';
  const frontier = plan.frontier.length > 1 ? `<div class="live-choice" role="group" aria-label="Plan to follow">
      ${['resilient', 'fastest'].map(choice => {
        const row = choice === 'fastest' ? plan.frontier[0] : plan.frontier.at(-1);
        return `<button type="button" data-live-action="choose" data-choice="${choice}" aria-pressed="${state.choice === choice}">
          <b>${choice === 'fastest' ? 'Fastest' : 'Resilient'}</b><span>${timeText(row.seconds)} · worst ${row.worst == null ? 'stranded' : timeText(row.worst)}</span></button>`;
      }).join('')}</div>` : '';
  const fallbacks = !route && !reached ? `<section class="live-fallbacks"><h3>From here</h3>
      ${plan.options.length ? plan.options.map((option, index) => `<button type="button" class="live-fallback" data-live-action="fallback" data-index="${index}">
        <b>${option.kind === 'exit' ? `Leave by ${html(pointName(option.to))}` : `Re-enter at ${html(pointName(option.from))}`}</b>
        <span>${option.kind === 'exit' ? `${timeText(option.seconds)} step-free` : `${option.leave ? `${timeText(option.leave.seconds)} back out, ` : ''}street walk not mapped, then ${timeText(option.seconds)}`}</span></button>`).join('')
        : '<p>No other doorway is reachable step-free from here.</p>'}
      ${plan.restoration ? `<p class="live-note">Reopening ${html(plan.restoration.facilities.map(liftLabel).join(' and '))} would reconnect this journey (${timeText(plan.restoration.seconds)}).</p>` : ''}
      ${sample ? `<button type="button" class="live-fallback" data-live-rail><b>By train from here</b><span>${live.rail === 'loading' ? 'Checking the schedule now…' : 'Scheduled step-free trips, now'}</span></button>` : ''}
      ${live.rail && live.rail !== 'loading' ? railHtml(live.rail) : ''}
    </section>` : '';
  panel.innerHTML = `${head}
    ${liveReplan(state)}
    ${state.notice?.kind === 'unreachable' ? `<div class="live-unreachable" role="alert"><p>No open step-free way from here to <b>${html(pointName(state.notice.point))}</b>. The rider stays where they are.</p>
      <button type="button" class="text-button" data-live-action="relocate" data-point="${html(state.notice.point)}">I am already at ${html(pointName(state.notice.point))}</button></div>` : ''}
    <p class="live-where">${reached ? 'At' : 'You are at'} <b>${html(pointName(state.position))}</b> · ${timeText(state.elapsed)} so far</p>
    ${route ? `<p class="live-next"><span>Next</span>${liveInstruction(route.edges[0])} <small>${timeText(route.edges[0].seconds)}</small></p>` : ''}
    ${risk}${frontier}
    ${route ? `<div class="live-moves" role="group" aria-label="Move along the plan">
      <button type="button" class="button accent" data-live-action="step">Next step</button>
      <button type="button" class="button subtle" data-live-action="lift">${route.edges[0].facility ? 'Take the elevator' : 'To next elevator'}</button>
      <button type="button" class="button subtle" data-live-action="finish">Walk to the end</button>
    </div>` : ''}
    <div class="live-tools">
      ${state.walked.length ? '<button type="button" class="text-button" data-live-action="back">← Step back</button>' : ''}
      ${nextLift && !reached ? `<button type="button" class="text-button danger" data-live-action="arm" data-lift="${html(nextLift)}">Make ${html(liftLabel(nextLift))} fail on arrival</button>` : ''}
    </div>
    ${fallbacks}
    <label class="live-destination">Destination
      <select data-live-retarget>
        ${state.to === ANY_EXIT || !destinations.some(point => point.id === state.to) ? `<option value="${html(state.to)}" selected>${html(pointName(state.to))}</option>` : ''}
        ${destinations.map(point => `<option value="${html(point.id)}"${point.id === state.to ? ' selected' : ''}>${html(point.name)}</option>`).join('')}
        ${state.to !== ANY_EXIT ? `<option value="${ANY_EXIT}">Any mapped exit</option>` : ''}
      </select></label>
    <section class="live-history"><h3>Journey so far</h3><ol class="live-timeline" aria-label="Journey so far">${state.events.map(liveEvent).reverse().join('')}</ol></section>
    <button type="button" class="text-button live-end" data-live-end>End journey</button>`;
  panel.querySelector('.live-unreachable button')?.focus({ preventScroll: true });
}

// Just after a change of knowledge: what changed, what the plan from here
// became, and a way to that change's chain in the graph and the model.
function liveReplan(state) {
  const item = state.events.at(-1);
  if (!item || !['fail', 'reopen', 'retarget'].includes(item.kind) || item.remainingBefore === undefined) return '';
  const lift = item.lift ? html(liftLabel(item.lift)) : '';
  const cause = item.kind === 'fail' ? `<b>${lift} is out</b>${item.discovered ? ', found as you reached it' : ''}.`
    : item.kind === 'reopen' ? `<b>${lift} is back in service.</b>` : `<b>New destination:</b> ${html(pointName(item.to))}.`;
  const before = item.remainingBefore, after = item.remainingAfter;
  const effect = after == null ? 'No step-free route is left from here: the ways out are below.'
    : before == null ? `Replanned from here: ${timeText(after)} to go.`
    : before === after ? 'This does not affect your route time.'
    : `Replanned from here: ${timeText(before)} → <b>${timeText(after)}</b> to go${after !== before ? ` (${after > before ? '+' : '−'}${timeText(Math.abs(after - before))})` : ''}.`;
  const shown = item.kind === 'fail' && after != null && before !== after ? ' The plan it ended is dashed red in the model.' : '';
  const pick = item.lift ? `<button type="button" class="text-button" data-context-pick="lift:${html(item.lift)}">View current journey context</button>` : '';
  return `<div class="live-replan ${item.kind}" role="status"><p>${cause} ${effect}${shown}</p>${pick}</div>`;
}
document.addEventListener('click', event => {
  const pick = event.target.closest('[data-context-pick]');
  if (!pick || !live) return;
  contextView = 'actual';
  contextSelection = '';
  setContextOpen(true);
});

function setContextOpen(open) {
  contextOpen = !!open && !!live;
  if (contextOpen && live.state.events.some(event => event.kind === 'fail')) contextView = 'actual';
  $('workspace').classList.toggle('context-open', contextOpen);
  $('context-strip').hidden = !contextOpen;
  $('scene-workspace').inert = contextOpen;
  $('open-context').setAttribute('aria-expanded', String(contextOpen));
  if (contextOpen) {
    if (live.contextSnapshot.loopStarted == null) live.contextSnapshot.loopStarted = performance.now();
    showContext();
    $('context-strip').querySelector('[data-close-context]')?.focus({ preventScroll: true });
  } else $('open-context').focus({ preventScroll: true });
}
$('open-context').addEventListener('click', () => setContextOpen(true));
$('context-strip').addEventListener('click', event => {
  if (event.target.closest('[data-close-context]')) setContextOpen(false);
  const view = event.target.closest('[data-context-view]')?.dataset.contextView;
  if (view && view !== contextView) { contextView = view; contextSelection = null; showContext(); $('context-strip').querySelector(`[data-context-view="${view}"]`)?.focus({ preventScroll: true }); }
  if (event.target.closest('[data-context-expand]')) { contextExpanded = !contextExpanded; showContext(); $('context-strip').querySelector('[data-context-expand]')?.focus({ preventScroll: true }); }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && contextOpen) { event.preventDefault(); setContextOpen(false); }
});
$('context-strip').addEventListener('keydown', event => {
  if (event.key !== 'Tab' || !contextOpen) return;
  const controls = [...$('context-strip').querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
    .filter(element => element.getClientRects().length);
  if (!controls.length) { event.preventDefault(); $('context-strip').focus(); return; }
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});

function updateJourneyMode(next) {
  journeyMode = next;
  $('simulation-panel').hidden = next !== 'simulate';
  for (const tab of document.querySelectorAll('[data-journey-mode]')) {
    const selected = tab.dataset.journeyMode === next;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
}
function journeyModeKey() {
  const { from, to, pace, budget } = getSelection();
  return JSON.stringify([station?.id, from, to, pace, budget, activeFailure?.facility || '', [...closed].sort()]);
}
async function selectJourneyMode(next) {
  if (next === journeyMode || liveBusy || !station) return;
  if (next === 'simulate') {
    const saved = live ? { journey: live, highlight: liveHighlight, selection: contextSelection, key: journeyModeKey() } : null;
    if (live) endLive();
    suspendedLive = saved;
    updateJourneyMode('simulate');
    render();
    return;
  }
  if (suspendedLive?.key === journeyModeKey()) {
    live = suspendedLive.journey;
    live.trail = null;
    liveHighlight = suspendedLive.highlight;
    contextSelection = suspendedLive.selection;
    suspendedLive = null;
    stopReplay();
    $('workspace').classList.add('live-mode');
    updateJourneyMode('walk');
    render();
    if (live.routesPending) liveCall({ type: 'refresh' });
    return;
  }
  suspendedLive = null;
  const start = $('summary').querySelector('[data-live-start]');
  const armed = start?.dataset.arm ? [start.dataset.arm] : [];
  await liveCall({ type: 'start', armed, choice: armed.length ? 'fastest' : 'resilient' });
}
document.querySelector('.journey-mode-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[data-journey-mode]');
  if (tab) selectJourneyMode(tab.dataset.journeyMode);
});
document.querySelector('.journey-mode-tabs').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 'simulate' : event.key === 'End' ? 'walk'
    : journeyMode === 'walk' ? 'simulate' : 'walk';
  selectJourneyMode(next);
  $(`${next === 'walk' ? 'walk' : 'simulate'}-tab`).focus();
});

function railHtml(rail) {
  if (rail.error) return `<p class="settings-error">${html(rail.error)}</p>`;
  if (!rail.journey) return '<p class="live-note">No step-free scheduled trip within two trains and 90 minutes from here.</p>';
  const { journey } = rail;
  return `<div class="live-rail"><p><b>${timeText(journey.seconds)}</b> · arrive ${serviceClock(journey.arrival)} · ${journey.rides} ${journey.rides === 1 ? 'train' : 'trains'}</p>
    <p class="live-note">Avoids the elevators out on this journey and ${rail.closedElsewhere} out now at other stations.</p>
    <ol>${journey.legs.map(leg => leg.type === 'ride' ? `<li>Ride ${html(leg.route)} to ${html(leg.to.stationName)} <small>${serviceClock(leg.start)}</small></li>`
      : `<li>Walk to ${html(leg.to.name)}${leg.lift ? ` <small>${html(liftLabel(leg.lift))}</small>` : ''}</li>`).join('')}</ol></div>`;
}

// ---- Connected context graph -------------------------------------------------

const contextColumns = [['journey', 'event'], ['lift'], ['leg'], ['place'], ['service']];
const contextTitles = ['Journey & events', 'Elevators', 'Pathways that need them', 'Places joined or affected', 'Routes at those platforms'];

const CONTEXT_COLUMN = 200;
function contextLayout(context, availableWidth = 0) {
  const columns = contextColumns.map(types => context.nodes.filter(node => types.includes(node.type)));
  columns[3].sort((a, b) => Number(Boolean(b.loss || b.whatIfLoss)) - Number(Boolean(a.loss || a.whatIfLoss)));
  const gap = 30, column = Math.max(CONTEXT_COLUMN, (availableWidth - 30 + gap) / contextColumns.length), width = column - gap, rowHeight = 34, top = 30;
  const rows = Math.max(1, ...columns.map(column => column.length));
  const place = new Map();
  columns.forEach((column, index) => column.forEach((node, row) => {
    // Small graphs centre each column; a tall one keeps them at the top,
    // where the strip opens, so the journey and its events stay in view.
    const offset = rows > 5 ? 0 : (rows - column.length) * rowHeight / 2;
    place.set(node.id, { x: 22 + index * (width + gap), y: top + offset + row * rowHeight, width, height: 26 });
  }));
  return { place, column, width: 22 + columns.length * (width + gap) - gap + 8, height: top + rows * rowHeight + 4 };
}

function contextNodeText(node) {
  if (node.type === 'journey') return `You · ${clockText(node.elapsed)}`;
  if (node.type === 'event') {
    const delta = node.before != null && node.after != null ? node.after - node.before : null;
    const change = node.after === null && node.kind !== 'choose' ? ' · cut' : delta ? ` · ${delta > 0 ? '+' : '−'}${clockText(Math.abs(delta))}` : '';
    if (node.kind === 'fail') return `${liftLabel(node.lift)} ${node.source === 'known' ? 'out at start' : node.discovered ? 'found out' : 'reported'} ${clockText(node.at)}${change}`;
    if (node.kind === 'reopen') return `${liftLabel(node.lift)} back ${clockText(node.at)}${change}`;
    if (node.kind === 'retarget') return `New destination ${clockText(node.at)}${change}`;
    return `${node.choice === 'fastest' ? 'Fastest' : 'Resilient'} plan ${clockText(node.at)}${change}`;
  }
  if (node.type === 'lift') return `${node.label} ${{ failed: 'out', resolved: 'back in service', 'what-if': 'what if', 'in-service': 'in service' }[node.state] || ''}`;
  if (node.type === 'place' && node.loss) return `${node.label}`;
  if (node.type === 'leg') return node.label || 'Pathway';
  return node.label;
}

// Every node joined to `id` by a chain of links, in both directions.
function contextChain(context, id) {
  const seen = new Set([id]);
  for (const forward of [true, false]) {
    const queue = [id];
    while (queue.length) {
      const here = queue.shift();
      for (const link of context.links) {
        const [a, b] = forward ? [link.from, link.to] : [link.to, link.from];
        if (a === here && !seen.has(b) && !(link.from === 'journey' && !forward)) { seen.add(b); queue.push(b); }
      }
    }
  }
  return seen;
}

let contextView = 'illustration';
let contextExpanded = false;
function activeContext() {
  return contextView === 'actual' ? live : live.contextSnapshot;
}

function showContext() {
  const strip = $('context-strip');
  if (!live) return;
  const focused = strip.contains(document.activeElement) ? document.activeElement : null;
  const focusedNode = focused?.closest('[data-context-node]')?.dataset.contextNode;
  const focusedClose = focused?.matches('[data-close-context]');
  const focusedCanvas = focused?.matches('.context-canvas');
  const oldCanvas = strip.querySelector('.context-canvas');
  const scrollLeft = oldCanvas?.scrollLeft || 0, scrollTop = strip.scrollTop;
  const restoreFocus = () => {
    if (!focused) return;
    const target = focusedNode ? strip.querySelector(`[data-context-node="${CSS.escape(focusedNode)}"]`)
      : focusedClose ? strip.querySelector('[data-close-context]')
      : focusedCanvas ? strip.querySelector('.context-canvas')
      : strip.querySelector('.context-lift-details summary');
    (target || strip.querySelector('[data-close-context]'))?.focus({ preventScroll: true });
  };
  const snapshot = activeContext();
  const { queries } = snapshot;
  const allContext = snapshot.context;
  const affected = allContext.nodes.filter(node => node.type === 'place' && (node.loss || node.whatIfLoss));
  const hidden = new Set(contextExpanded ? [] : affected.slice(8).map(node => node.id));
  const context = hidden.size ? { ...allContext, nodes: allContext.nodes.filter(node => !hidden.has(node.id)), links: allContext.links.filter(link => !hidden.has(link.from) && !hidden.has(link.to)) } : allContext;
  const relate = queries.filter(group => /Journey|FailureEvent|LiftNotice|ServicePattern|NEEDS/.test(group.cypher));
  const ms = relate.reduce((sum, group) => sum + group.ms, 0);
  const caption = `<div class="context-head"><div><h3 id="context-title">Connected context</h3>
    <span>${contextView === 'actual' ? 'Current walkthrough · updates as you walk or change elevator status.' : 'Simulated elevator failure · loops independently of your walkthrough.'}</span>
    <span>Read back from Relate · ${relate.reduce((sum, group) => sum + group.calls, 0)} Cypher calls on Journey, FailureEvent, Lift, Leg, Point, ServicePattern and LiftNotice nodes · ${ms.toFixed(1)} ms</span></div>
    <div class="context-controls"><div class="context-views" aria-label="Connected context view"><button type="button" data-context-view="illustration" aria-pressed="${contextView === 'illustration'}">Looping illustration</button><button type="button" data-context-view="actual" aria-pressed="${contextView === 'actual'}">Current journey</button></div><button type="button" class="context-close" data-close-context aria-label="Close connected context">×</button></div></div>`;
  const views = '';
  if (!context.lifts.length && context.nodes.length < 2) {
    strip.classList.add('empty');
    strip.innerHTML = `${caption}${views}<p class="context-empty">No elevator out yet. Click an elevator in the model to see what its failure would cut, or report it out.</p>`;
    restoreFocus();
    return;
  }
  const hasRoutes = context.nodes.some(item => item.type === 'service');
  const routeNote = hasRoutes ? '' : snapshot.routesPending ? 'Timetable unavailable at the start'
    : context.routesKnown === false ? 'No bundled timetable routes' : context.lifts.length ? 'No mapped routes shown' : '';
  const pad = getComputedStyle(strip);
  const { place, width, height, column } = contextLayout(context, strip.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight) - 4);
  const chain = contextSelection ? contextChain(context, contextSelection) : null;
  const causal = new Set(context.nodes.filter(node => node.type === 'journey' || node.type === 'event' && node.kind === 'fail' || node.type === 'lift' && ['failed', 'what-if'].includes(node.state) || node.type === 'leg' && node.use === 'was-planned' || node.type === 'place' && (node.loss || node.whatIfLoss)).map(node => node.id));
  const emphasize = causal.size > 1;
  const bundled = new Set();
  const edge = link => {
    const a = place.get(link.from), b = place.get(link.to);
    if (!a || !b) return '';
    // Many affected places can share one elevator. Route those links along a
    // common spine instead of drawing a separate curve across the graph.
    if (/^(?:WOULD_|REPAIR_|COMBINED_)?(?:CUT|NARROW|SLOW)$/.test(link.type)) {
      const peers = context.links.filter(other => other.from === link.from && other.type === link.type && place.has(other.to));
      if (peers.length > 3) {
        const key = `${link.from}:${link.type}`;
        const x = b.x - 15, y = b.y + b.height / 2;
        const dim = chain && !(chain.has(link.from) && chain.has(link.to));
        const cls = `context-link ${link.type.toLowerCase()}`;
        let spine = '';
        if (!bundled.has(key)) {
          bundled.add(key);
          const ys = peers.map(other => place.get(other.to).y + place.get(other.to).height / 2);
          const sourceY = a.y + a.height / 2;
          const faded = chain && !peers.some(other => chain.has(other.from) && chain.has(other.to));
          spine = `<path class="${cls}${faded ? ' dim' : ''}" d="M${a.x + a.width},${sourceY} H${x} M${x},${Math.min(sourceY, ...ys)} V${Math.max(sourceY, ...ys)}"/>`;
        }
        return `${spine}<path class="${cls}${dim ? ' dim' : ''}" d="M${x},${y} H${b.x}"><title>${link.type}</title></path>`;
      }
    }
    if (a.x === b.x) {
      // Within one column (the event chain): a bracket on the left edge.
      const y1 = a.y + a.height / 2, y2 = b.y + b.height / 2;
      const dim = chain && !(chain.has(link.from) && chain.has(link.to));
      return `<path class="context-link ${link.type.toLowerCase()}${dim ? ' dim' : ''}" d="M${a.x},${y1} C${a.x - 14},${y1} ${b.x - 14},${y2} ${b.x},${y2}"><title>${link.type}</title></path>`;
    }
    const forward = b.x >= a.x;
    const x1 = forward ? a.x + a.width : a.x, y1 = a.y + a.height / 2;
    const x2 = forward ? b.x : b.x + b.width, y2 = b.y + b.height / 2;
    const bend = Math.max(30, Math.abs(x2 - x1) / 2);
    const dim = chain ? !(chain.has(link.from) && chain.has(link.to)) : emphasize && !(/^(?:WOULD_|REPAIR_|COMBINED_)?(?:CUT|NARROW|SLOW)$|^CLOSES$/.test(link.type) || causal.has(link.from) && causal.has(link.to));
    return `<path class="context-link ${link.type.toLowerCase()}${dim ? chain ? ' dim' : ' subdued' : ''}" d="M${x1},${y1} C${x1 + (forward ? bend : -bend)},${y1} ${x2 - (forward ? bend : -bend)},${y2} ${x2},${y2}"><title>${link.type}</title></path>`;
  };
  const node = item => {
    const at = place.get(item.id);
    const text = contextNodeText(item);
    const short = text.length > 42 ? text.slice(0, 41) + '…' : text;
    const classes = ['context-node', item.type, item.state || '', item.use || '', (item.loss || item.whatIfLoss) ? (completeLoss(item.loss || item.whatIfLoss) ? 'cut' : item.loss || item.whatIfLoss) : '', item.impactScope === 'what-if' ? 'what-if-impact' : '',
      item.type === 'event' ? `event-${item.kind}` : item.kind ? item.kind.toLowerCase() : '', item.resolved ? 'resolved' : '',
      item.id === contextSelection ? 'selected' : '', chain && !chain.has(item.id) ? 'dim' : !chain && emphasize && !causal.has(item.id) ? 'subdued' : ''].filter(Boolean).join(' ');
    return `<g class="${classes}" data-context-node="${html(item.id)}" tabindex="0" role="button" aria-pressed="${item.id === contextSelection}" aria-label="${html(text)}">
      <rect x="${at.x}" y="${at.y}" width="${at.width}" height="${at.height}" rx="6"/>
      <text x="${at.x + 9}" y="${at.y + 17}"${short.length * 6.8 > at.width - 18 ? ` textLength="${Math.max(1, at.width - 18)}" lengthAdjust="spacingAndGlyphs"` : ''}>${html(short)}</text><title>${html(item.name ? `${text} · ${item.name}` : text)}</title></g>`;
  };
  const titles = contextColumns.map((_, index) => `<text class="context-column" x="${22 + index * column}" y="14">${contextTitles[index]}</text>`).join('');
  strip.classList.remove('empty');
  // What the chain says first, in words; the graph it was read from below.
  const elapsed = live.contextSnapshot.loopStarted == null ? 0 : (performance.now() - live.contextSnapshot.loopStarted) / 1000;
  const phase = -(elapsed % 9);
  strip.innerHTML = `${caption}${views}<div class="context-detail${context.lifts.some(row => row.state === 'out') ? ' has-outage' : ''}" aria-live="polite">${contextDetail(snapshot)}</div>
    <div class="context-canvas${contextView === 'illustration' ? ' context-loop' : ''}" style="--context-loop-offset:${phase}s" tabindex="0" aria-label="Scroll the context graph"><svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="group" aria-label="Context graph">
      ${titles}${context.links.map(edge).join('').replaceAll('<path class=', '<path pathLength="1" class=')}${context.nodes.map(node).join('')}
      ${routeNote ? `<text class="context-note" x="${22 + 4 * column}" y="44">${html(routeNote)}</text>` : ''}</svg></div>
    <div class="context-foot"><p class="context-key">Red: failure · solid: combined closure effects in this walkthrough · dashed: what-if · lift-to-place links: benefit of reopening that lift alone · green: planned · gray: walked</p>
    ${affected.length > 8 ? `<button type="button" class="text-button context-expand" data-context-expand>${contextExpanded ? 'Show fewer places' : `Show all ${affected.length} affected or what-if places`}</button>` : ''}</div>
    ${context.causalEvidence ? `<details class="context-query"><summary>Relate query: elevator → pathway → place, service and failure event</summary><p>${context.causalEvidence.rows.length} rows · Parameters: <code>${html(JSON.stringify(context.causalEvidence.parameters))}</code>. The graph supplies these relationships; access changes are calculated by the route planner.</p><pre>${html(context.causalEvidence.cypher)}</pre></details>` : ''}`;
  strip.scrollTop = scrollTop;
  strip.querySelector('.context-canvas').scrollLeft = scrollLeft;
  restoreFocus();
}

let contextWidth = 0;
new ResizeObserver(entries => {
  const width = Math.round(entries[0].contentRect.width);
  if (width === contextWidth) return;
  contextWidth = width;
  if (width && live && !$('context-strip').hidden) showContext();
}).observe($('context-strip'));

function contextDetail({ context, state }) {
  const item = context.nodes.find(node => node.id === contextSelection);
  const fact = lift => context.lifts.find(row => row.lift === lift);
  const liftSentence = row => {
    if (row.state === 'in-service') {
      return `<b>${html(liftLabel(row.lift))}</b>${row.name && row.name !== liftLabel(row.lift) ? ` ${html(row.name)}` : ''} · in service · ${row.legs} ${row.legs === 1 ? 'pathway' : 'pathways'} in your journey${row.planned ? ` · ${row.planned} on your current plan` : ''}${row.walked ? ` · ${row.walked} already walked` : ''}${row.routes.length ? ` · routes: ${row.routes.map(html).join(', ')}` : ''}${row.notices ? ` · ${row.notices} recorded notices in the archive` : ''}`;
    }
    if (row.state === 'resolved') {
      return `<b>${html(liftLabel(row.lift))}</b> ${html(row.name)} · out at ${clockText(row.failure?.at ?? 0)}, back in service at ${clockText(row.repair?.at ?? 0)}${row.repair?.after != null ? ` · ${timeText(row.repair.after)} to go after it reopened` : ''}`;
    }
    const failure = row.failure;
    const label = liftLabel(row.lift);
    const parts = [`<b>${html(label)}</b>${row.name && row.name !== label ? ` ${html(row.name)}` : ''}`,
      row.state === 'out' ? (failure ? failure.source === 'known' ? 'already out when the journey started' : `out since ${clockText(failure.at)}${failure.discovered ? ', found on arrival' : ''}` : 'out') : 'in service (what if it failed)',
      `${row.legs} pathways need it`];
    if (failure?.before != null || failure?.after !== undefined) parts.push(failure.after == null ? 'left no step-free route from there' : failure.before != null && failure.before === failure.after ? 'route time unchanged' : `remaining time ${timeText(failure.before ?? 0)} → ${timeText(failure.after)}`);
    if (row.wasPlanned) parts.push(`your plan used ${row.wasPlanned} of them before it failed`);
    if (row.planned) parts.push(`your plan still uses ${row.planned}`);
    const lower = text => text[0].toLowerCase() + text.slice(1);
    if (row.cuts.length) parts.push(`${row.state === 'out' ? 'reopening this lift alone would restore access at' : 'would leave'} ${row.cuts.map(cut => `${html(cut.name)}: ${lower(cut.text)}`).join(', ')}`);
    if (row.slows?.length) parts.push(`${row.state === 'out' ? 'reopening this lift alone would reduce delays at' : 'would slow step-free trips at'} ${row.slows.map(cut => `${html(cut.name)} (up to +${timeText(cut.delay)})`).join(', ')}${row.moreSlower ? ` and ${row.moreSlower} more places by less` : ''}`);
    if (row.narrows.length) parts.push(`${row.state === 'out' ? 'reopening this lift alone would restore links at' : 'would reduce step-free links at'} ${row.narrows.map(cut => `${html(cut.name)} (${cut.lost} of ${cut.had} lost)`).join(', ')}`);
    if (row.routes.length) parts.push(`routes at the platforms affected: ${row.routes.map(html).join(', ')}`);
    if (row.notices) parts.push(`${row.notices} recorded notices in the archive`);
    return parts.join(' · ');
  };
  if (!item && !context.lifts.length) return `<p class="context-summary">Your journey · ${timeText(state.elapsed)} walked · ${state.closed.length} ${state.closed.length === 1 ? 'elevator' : 'elevators'} out.</p>`;
  if (!item) return (context.actualImpact?.length ? `<p class="context-summary"><b>Combined closures in this walkthrough</b> · ${context.actualImpact.length} places affected compared with the mapped station with those lifts open. ${context.jointRepairImpact?.length ? `At ${context.jointRepairImpact.length} of these places, improving access requires reopening several lifts.` : 'Individual reopening effects below may be smaller.'}</p>` : '') + (context.lifts.some(row => row.state !== 'in-service') ? context.lifts.filter(row => row.state !== 'in-service') : context.lifts).map(row => {
    const failure = row.failure;
    const change = failure?.after === null ? 'no route left' : failure?.before != null && failure?.after != null ? (failure.before === failure.after ? 'route time unchanged' : `${timeText(failure.before)} to ${timeText(failure.after)} to go`) : row.state === 'resolved' ? 'back in service' : row.state === 'out' ? 'out' : row.state === 'in-service' ? 'in service' : 'what if it failed';
    const count = row.cuts.length + row.narrows.length + (row.slows?.length || 0) + (row.moreSlower || 0);
    return `<p class="context-summary"><b>${html(liftLabel(row.lift))}</b> - ${change}${row.state === 'in-service' ? ` - ${row.planned} ${row.planned === 1 ? 'pathway' : 'pathways'} on your plan` : ` - ${count} ${count === 1 ? 'place' : 'places'} ${row.state === 'out' ? 'would benefit from reopening this lift alone' : 'would be affected'}`}.</p>`;
  }).join('') + '<p class="context-summary context-hint">Select a node to trace its chain here and in the 3D model.</p>';
  const liftDetails = row => {
    const previous = $('context-strip').querySelector('details[data-context-detail]');
    const open = previous?.dataset.contextDetail === contextSelection && previous.open;
    return `<details class="context-lift-details" data-context-detail="${html(contextSelection)}"${open ? ' open' : ''}>
      <summary><b>${html(liftLabel(row.lift))}</b><span>${row.state === 'out' ? 'out' : row.state === 'resolved' ? 'back in service' : row.state === 'in-service' ? 'in service' : 'what if'}</span><span class="context-details-action">Details</span></summary>
      <p>${liftSentence(row)}</p></details>`;
  };
  if (item.type === 'lift') return liftDetails(fact(item.lift));
  if (item.type === 'event') {
    if (item.lift && fact(item.lift)) return liftDetails(fact(item.lift));
    return `<p><b>${html(contextNodeText(item))}</b>${item.after != null ? ` · ${timeText(item.after)} to go after it` : ''}</p>`;
  }
  if (item.type === 'leg') return `<p><b>Pathway</b> ${html(pointName(item.from))} → ${html(pointName(item.to))}${item.use ? ` · ${{ walked: 'you walked it', planned: 'on your plan', 'was-planned': 'was on your plan before the failure' }[item.use]}` : ''}</p>`;
  if (item.type === 'place') return `<p><b>${html(item.label)}</b> ${html(item.kind || 'landing')}${item.loss ? ` · actual combined impact: ${html(lossText({ level: item.loss, streetIn: item.streetIn, streetOut: item.streetOut, lost: item.lost, had: item.had, delay: item.delay }).toLowerCase())}` : ''}${item.whatIfLoss ? ` · additional what-if impact if ${html(liftLabel(item.whatIfLift))} fails` : ''}${item.point === state.position ? ' · you are here' : ''}
    </p>`;
  if (item.type === 'service') return `<p><b>${html(item.label)}</b> calls at a platform in this chain.</p>`;
  return `<p>Your journey · ${timeText(state.elapsed)} walked, ${state.closed.length} ${state.closed.length === 1 ? 'elevator' : 'elevators'} out.</p>`;
}

// Selecting a node in the graph selects the same thing in the 3D model.
function selectContextNode(id) {
  contextSelection = contextSelection === id ? '' : id;
  const item = activeContext().context.nodes.find(node => node.id === contextSelection);
  liveHighlight = item?.type === 'place' ? item.point : '';
  if ((item?.type === 'lift' || item?.type === 'event') && item.lift) inspectedLift = item.lift;
  if (item?.type === 'leg') dependencyEdges.set('compare', item.leg);
  else dependencyEdges.delete('compare');
  showChart();
  if (item && stationScene?.selectionCenter && item.type !== 'place') stationScene.focusSelection(reducedReplay.matches);
  $('context-strip').querySelector(`[data-context-node="${CSS.escape(contextSelection || id)}"]`)?.focus({ preventScroll: true });
}

$('context-strip').addEventListener('click', event => {
  const node = event.target.closest('[data-context-node]');
  if (node) selectContextNode(node.dataset.contextNode);
});
$('context-strip').addEventListener('keydown', event => {
  const node = event.target.closest('[data-context-node]');
  if (node && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); selectContextNode(node.dataset.contextNode); }
});
$('live-panel').addEventListener('change', event => {
  if (event.target.matches('[data-live-retarget]')) liveCall({ type: 'retarget', to: event.target.value });
});
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-live-action], [data-live-start], [data-live-end], [data-live-rail]');
  if (!button) return;
  if (button.hasAttribute('data-live-end')) { endLive(); render(); return; }
  if (button.hasAttribute('data-live-start')) {
    await liveCall({ type: 'start', armed: button.dataset.arm ? [button.dataset.arm] : [], choice: button.dataset.arm ? 'fastest' : 'resilient' });
    $('live-panel').querySelector('[data-live-action="step"]')?.focus({ preventScroll: true });
    return;
  }
  if (button.hasAttribute('data-live-rail')) {
    if (!live || live.rail === 'loading') return;
    live.rail = 'loading';
    showLive();
    const state = live.state;
    try {
      const notices = await loadLive().then(status => status?.notices || []).catch(() => []);
      const rail = await workerCall('journeyRail', { id: station.id, state, at: Math.floor(Date.now() / 1000), notices });
      if (live?.state === state) live.rail = rail;
    } catch (error) {
      if (live?.state === state) live.rail = { error: error.message };
    }
    showLive();
    return;
  }
  const { liveAction: type, lift, choice, index, point, to } = button.dataset;
  const action = { type, ...(lift && { lift }), ...(choice && { choice }), ...(index !== undefined && { index: Number(index) }),
    ...(point && { point }), ...(to && { to }) };
  await liveCall(action);
  ($('live-panel').querySelector(`[data-live-action="${type}"]`) || $('live-panel').querySelector('[data-live-action="step"]'))?.focus({ preventScroll: true });
});

function render() {
  showSummary();
  showLive();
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

const allChapters = [
  { phase: 'approach', label: 'Original route', duration: 2850 },
  { phase: 'outage', label: 'Elevator blocked', duration: 2300 },
  { phase: 'detour', label: 'Reroute', duration: 3600 },
  { phase: 'backup', label: 'Backup route', duration: 3250 }
];
// Only chapters with something to show: no approach when the failed elevator
// is the first step, no reroute without a detour or way back out, no backup
// without a backup route or another doorway.
function replayChapters() {
  if (!activeFailure) return allChapters;
  const alternate = replayAlternate();
  const shown = { approach: activeFailure.prefix > 0, outage: true,
    detour: Boolean(activeFailure.recovery || alternate?.leave), backup: Boolean(backupRoute(result, activeFailure) || alternate) };
  return allChapters.filter(chapter => shown[chapter.phase]);
}
const reducedReplay = matchMedia('(prefers-reduced-motion: reduce)');
const compactWorkspace = matchMedia('(max-width: 900px)');
compactWorkspace.addEventListener('change', showReplayControls);
function renderReplaySteps() {
  const markup = replayChapters().map(({ phase, label }, index) =>
    `<button type="button" data-replay-step="${phase}"><span>${index + 1}</span> ${label}</button>`).join('');
  if ($('replay-steps').innerHTML !== markup) $('replay-steps').innerHTML = markup;
}
renderReplaySteps();

function showReplayControls() {
  const panel = $('replay-board');
  const mapReplay = $('scene-dialog').open || compactWorkspace.matches;
  const replayDock = $(mapReplay ? 'replay-host' : 'replay-dock');
  if (panel.parentElement !== replayDock) replayDock.append(panel);
  // A replay with only the outage chapter shows nothing the summary does not.
  const visible = Boolean(!live && activeFailure && result && view === 'compare' && replayChapters().length > 1);
  panel.hidden = !visible;
  const mapControl = $('scene-replay');
  mapControl.hidden = !!live || !mapReplay || view !== 'compare' || !activeFailure;
  const action = replayState === 'playing' ? 'Pause map replay'
    : replayState === 'paused' ? reducedReplay.matches ? 'Next map replay step' : 'Resume map replay' : 'Play outage replay';
  mapControl.textContent = replayState === 'playing' ? 'Pause' : replayState === 'paused' ? reducedReplay.matches ? 'Next' : 'Resume' : 'Replay';
  mapControl.setAttribute('aria-label', action);
  mapControl.title = action;
  if (!visible) {
    $('scene-story').hidden = true;
    return;
  }

  const failure = activeFailure;
  const lift = /^\d+$/.test(failure.facility) ? `elevator #${failure.facility}` : 'the elevator';
  const recommendation = backupRoute(result, failure);
  const sameLift = recommendation?.attempts.find(item => item.facility === failure.facility);
  const alternate = replayAlternate();
  const backup = sameLift ? sameLift.seconds : recommendation?.seconds ?? alternate?.route.seconds;
  const doorway = alternate && pointName(alternate.kind === 'exit' ? alternate.route.end : alternate.from);
  let chapter;
  switch (replayPhase) {
    case '':
      chapter = ['Outage replay', 'Play the full route or select a chapter.', ''];
      break;
    case 'approach':
      chapter = [replayTitle('approach'), 'Follow the original route to the elevator landing.', `${timeText(failure.prefix)} to the lift`];
      break;
    case 'outage':
      chapter = [replayTitle('outage'), `The rider reaches ${lift} and finds it closed. The original path stops here.`, `${timeText(failure.prefix)} elapsed`];
      break;
    case 'detour':
      chapter = !failure.recovery && alternate?.leave ? [replayTitle('detour'),
        `No step-free route continues from this landing. Amber leads back out by ${pointName(alternate.leave.end)}.`,
        `${timeText(alternate.leave.seconds)} back to the street`] : [replayTitle('detour'), failure.recovery
        ? 'Follow the amber detour from the failed landing.'
        : `There is no mapped step-free route from this landing.${alternate ? ' The rider has to go back out to the street.' : ''}`,
        failure.recovery ? `${timeText(failure.seconds)} total` : 'No path inside the station'];
      break;
    case 'backup':
      chapter = alternate ? [replayTitle('backup'),
        `Green ${alternate.kind === 'exit' ? `leads to ${doorway}` : `starts at ${doorway}`} and avoids ${lift}. The street walk between doorways is not mapped.`,
        `${timeText(alternate.route.seconds)} mapped`] : [replayTitle('backup'), recommendation
        ? sameLift ? `The backup also reaches ${lift} and ${sameLift.recovery ? 'uses its own detour' : 'loses its step-free connection'}.`
          : recommendation.known ? `Planned with the outage known: green leaves from the same origin and never needs ${lift}.`
          : `The green route leaves from the same origin and avoids ${lift}.`
        : 'GTFS maps no step-free route from this origin that avoids the failed elevator.', backup == null ? 'No backup route' : `${timeText(backup)} total`];
      break;
    default: {
      const original = failure.recovery ? 'Amber shows the original approach and recovery.' : 'Amber ends at the failed elevator.';
      chapter = ['Replay complete', `${original}${backup == null ? '' : alternate ? ` Green shows the route via ${doorway}.` : ' Green shows the backup from departure.'}`,
        failure.seconds == null && alternate ? `${doorway} · ${timeText(backup)}` : backup == null ? failure.seconds == null ? 'No step-free backup' : `${timeText(failure.seconds)} · no backup` : `${timeText(failure.seconds)} vs ${timeText(backup)}`];
    }
  }
  for (const [index, id] of ['replay-title', 'replay-caption', 'replay-fact'].entries()) $(id).textContent = chapter[index];
  renderReplaySteps();
  const current = replayChapters().findIndex(({ phase }) => phase === replayPhase);
  panel.dataset.phase = replayPhase;
  $('replay-fact').hidden = !chapter[2];
  $('restart-replay').hidden = !replayPhase;
  // Eyes stay on the model during a replay, so the chapter and, at the end,
  // the result are written into the scene as well as the side panel.
  const story = $('scene-story');
  const chapters = replayChapters();
  const saved = failure.seconds != null && backup != null ? failure.seconds - backup : null;
  const ending = replayPhase === 'complete';
  const arrived = ending && !story.classList.contains('result');
  story.hidden = !replayPhase;
  story.classList.toggle('result', ending);
  story.classList.toggle('negative', ending && backup == null);
  story.classList.toggle('neutral', ending && saved != null && saved <= 0);
  story.innerHTML = ending
    ? saved > 0 ? `<strong>${timeText(saved)} saved</strong><span>Detour ${timeText(failure.seconds)} · backup ${timeText(backup)}</span>`
      : saved != null ? `<strong>No time saved</strong><span>Detour ${timeText(failure.seconds)} · backup ${timeText(backup)}</span>`
      : backup == null ? `<strong>No step-free backup</strong><span>${failure.seconds == null
        ? `GTFS maps no way around ${lift}` : `Detour ${timeText(failure.seconds)} · no route avoids ${lift}`}</span>`
      : `<strong>${timeText(backup)}</strong><span>${alternate ? `via ${html(doorway)}` : 'backup route'}</span><span>${failure.seconds == null
        ? `No step-free detour from ${lift}` : `Detour ${timeText(failure.seconds)}`}</span>`
    : `<b>${current + 1}/${chapters.length}</b> ${html(chapter[0])}${chapter[2] ? ` <span>· ${html(chapter[2])}</span>` : ''}`;
  // Bottom-right, unless the card would cover a label in the scene: then bottom-left.
  story.classList.remove('left');
  const covers = () => {
    const card = story.getBoundingClientRect();
    return [...$('scene-pins').children].some(pin => {
      const box = pin.getBoundingClientRect();
      return !pin.hidden && box.width && box.left < card.right && box.right > card.left && box.top < card.bottom && box.bottom > card.top;
    });
  };
  if (!story.hidden && covers()) {
    story.classList.add('left');
    if (covers()) story.classList.remove('left');
  }
  if (arrived) {
    const summary = $('summary');
    summary.classList.remove('result-arrived');
    void summary.offsetWidth;
    summary.classList.add('result-arrived');
  }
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
  for (const { phase: name, duration } of replayChapters()) {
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
    const chapters = replayChapters();
    const next = chapters[chapters.findIndex(chapter => chapter.phase === replayPhase) + 1];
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
  const chapters = replayChapters();
  const index = chapters.findIndex(chapter => chapter.phase === phase);
  if (index < 0) return;
  cancelAnimationFrame(replayFrame);
  replayState = 'paused';
  replayElapsed = chapters.slice(0, index).reduce((total, chapter) => total + chapter.duration, 0);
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
    lines.push(`## ${statusSnapshot.live ? 'Live MBTA alerts' : 'MBTA alert snapshot'} · ${noticeDate(statusSnapshot.at)} ET`, '',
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
  return terms.length > 0 && terms.every(term => candidates.some(word => word.startsWith(term) || nearWord(term, word)));
}
// A misspelt term (one edit up to six letters, two from seven) still matches a word
// or the start of one, so the hybrid search's typo-tolerant hits are kept.
function nearWord(term, word) {
  if (term.length < 4) return false;
  const limit = term.length < 7 ? 1 : 2;
  let row = Array.from({ length: word.length + 1 }, (_, index) => index);
  for (let i = 1; i <= term.length; i++) {
    const next = [i];
    for (let j = 1; j <= word.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (term[i - 1] === word[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return Math.min(...row.slice(Math.max(1, term.length - limit))) <= limit;
}

function showHits(hits, query = '', preserveSelection = false) {
  const selection = preserveSelection && $('find-results').querySelector('[aria-selected="true"]')?.dataset.location;
  const groups = new Map();
  for (const hit of hits) {
    const name = !hit.point ? hit.group || 'Stations' :
      hit.kind === 'Entrance' ? 'Entrances' : 'Platforms';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(hit);
  }
  const ordered = [];
  $('find-results').innerHTML = [...groups].sort(([a], [b]) => {
    const order = ['Suggested stations', 'All stations', 'Stations', 'Entrances', 'Platforms'];
    return order.indexOf(a) - order.indexOf(b);
  }).map(([name, matches]) => `
    <section class="find-group" role="group" aria-label="${name}"><h3>${name}</h3>
    ${matches.map(hit => {
      const label = stations.find(item => item.id === hit.station)?.name || hit.station;
      const i = ordered.push(hit) - 1;
      return `<button type="button" class="find-hit" id="find-hit-${i}" role="option" tabindex="-1" data-hit="${i}" data-location="${html(`${hit.station}:${hit.point}`)}">
        <span><b>${highlightMatch(hit.title, query)}</b>${hit.point ? `<small>${highlightMatch(label, query)}</small>` : ''}</span>
        <span class="find-action">${hit.point ? 'Start here' : hit.station === station?.id ? 'Current station' : 'Open station'} ${icon('arrow')}</span></button>`;
    }).join('')}</section>`).join('') || '<p class="empty">No match. Try a station name or a nearby street.</p>';
  $('find-results').scrollTop = 0;
  $('find-status').textContent = query ? `${ordered.length} ${ordered.length === 1 ? 'match' : 'matches'}` : `${stations.length} stations · or search above`;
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
    const last = hit.point ? '' : lastStationKey.get(hit.station) || '';
    selectedCase = last.startsWith('case:') ? Number(last.slice(5)) : -1;
    if (selectedCase >= 0) selectStation(hit.station, { ...exampleRoutes[selectedCase], ...defaultRouting }, last).catch(reportError);
    else selectStation(hit.station, { from: hit.point, followSnapshot: Boolean(statusSnapshot) }).catch(reportError);
  };
}

function stationHits(query = '') {
  const term = query.toLowerCase();
  // Without a query: the current station, recently opened stations, then the
  // major hubs, so a station never drops out of the list just because another
  // one was opened.
  // Every station then follows A-Z, so the whole list can be browsed.
  const hit = group => item => ({ station: item.id, point: '', title: item.name, group });
  if (query) return stations.filter(item => item.name.toLowerCase().includes(term)).slice(0, 7).map(hit());
  const suggested = [...new Set([station?.id, ...recentStations, ...HUB_STATIONS])]
    .map(id => stations.find(item => item.id === id)).filter(Boolean).slice(0, 7);
  const rest = stations.filter(item => !suggested.includes(item)).sort((a, b) => a.name.localeCompare(b.name));
  return [...suggested.map(hit('Suggested stations')), ...rest.map(hit('All stations'))];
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
    const matches = merged.filter(hit => matchesLocation(hit, value) && stations.some(item => item.id === hit.station));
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
  if (action.dataset.startAt && !settingsDraft && $('workspace').getAttribute('aria-busy') !== 'true') {
    $('route-from').value = action.dataset.startAt;
    await refreshPlan();
    return;
  }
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
  if (action.dataset.liftScope) {
    if (impactScope === action.dataset.liftScope) return;
    impactScope = action.dataset.liftScope;
    renderAnalysis();
    if (impactScope === 'network' && !networkRanking) {
      try {
        networkRanking = await workerCall('network');
      } catch (error) {
        impactScope = 'station';
        reportError(error);
      }
      renderAnalysis();
    }
    $('impact-view').querySelector(`[data-lift-scope="${impactScope}"]`)?.focus({ preventScroll: true });
    return;
  }
  if (action.dataset.networkLift && $('workspace').getAttribute('aria-busy') !== 'true') {
    const [stationId, lift] = action.dataset.networkLift.split('|');
    if (stationId !== station?.id) await selectStation(stationId, { impactLiftId: lift });
    if (station?.id !== stationId) return;
    impactLiftId = lift;
    dependencyEdges.delete(view);
    renderAnalysis();
    $('impact-view').querySelector(`[data-network-lift="${CSS.escape(action.dataset.networkLift)}"]`)?.focus({ preventScroll: true });
    return;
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
$('load-region').onclick = async () => {
  $('load-region').disabled = true;
  $('data-error').hidden = true;
  $('workspace').inert = true;
  setNotice('Loading Greater Sydney from Transport for NSW…');
  try {
    const url = new URL(`${import.meta.env.BASE_URL}data/regions/greater-sydney.json`, document.baseURI).href;
    const payload = await workerCall('region', { url });
    selectedCase = -1;
    settingsDraft = null;
    $('data-dialog').close();
    setupSource(payload, false);
    await selectStation(payload.stations.find(s => s.lifts)?.id || payload.stations[0].id);
    setNotice(`${payload.stations.length} stations in Greater Sydney, CC BY 4.0 from Transport for NSW.`, 'success');
  } catch (error) {
    setNotice('');
    reportDataError(error);
  } finally {
    $('load-region').disabled = false;
    $('workspace').inert = false;
  }
};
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

// ---------------------------------------------------------------- today
// Elevator closures in effect now, read from the MBTA API when the page opens
// (or the snapshot captured at the last deploy), applied to every mapped
// station in Relate, and the rider's saved trips re-checked against them.
const TRIPS_KEY = 'switchstep:trips';
const STALE_DAYS = 30;
function savedTrips() {
  try { return JSON.parse(localStorage.getItem(TRIPS_KEY)) || []; } catch { return []; }
}
function storeTrips(trips) {
  try { localStorage.setItem(TRIPS_KEY, JSON.stringify(trips.slice(0, 8))); } catch { /* private mode: trips last for this visit */ }
}
const days = seconds => Math.max(0, Math.floor(seconds / 86400));
const dayText = n => n === 0 ? 'today' : n === 1 ? '1 day' : `${n} days`;

function loadLive(force = false) {
  if (!sample) return Promise.resolve(null);
  if (liveLoading && !force && (!liveLoadedAt || Date.now() - liveLoadedAt < LIVE_MAX_AGE)) return liveLoading;
  const request = (async () => {
    const fallback = new URL(`${import.meta.env.BASE_URL}data/live-alerts.json`, document.baseURI).href;
    const auditUrl = new URL(`${import.meta.env.BASE_URL}data/alert-audit.json`, document.baseURI).href;
    const historyUrl = new URL(`${import.meta.env.BASE_URL}data/notice-history.json`, document.baseURI).href;
    const readJson = url => fetch(url).then(response => response.ok ? response.json() : null).catch(() => null);
    const [status, audit, history, reports] = await Promise.all([fetchLiveAlerts(fallback), readJson(auditUrl), readJson(historyUrl),
      fetchReports().catch(error => ({ failed: error.message }))]);
    const result = await workerCall('live', { at: status.at, notices: status.notices, trips: savedTrips() });
    const repairs = await workerCall('repairs', { at: status.at, notices: status.notices }).catch(() => null);
    if (liveLoading === request) {
      liveLoadedAt = Date.now();
      liveStatus = { ...status, result, repairs, audit, history, reports: Array.isArray(reports) ? reports : [], reportsFailed: reports?.failed || '' };
      showTodayButton();
      if ($('today-dialog').open) showToday();
    }
    return liveStatus;
  })();
  liveLoading = request;
  liveLoadedAt = 0;
  request.catch(() => { if (liveLoading === request) liveLoading = null; });
  return request;
}

function showTodayButton() {
  const button = $('open-today');
  button.hidden = !sample;
  if (!liveStatus) return;
  const count = new Set(liveStatus.notices.map(notice => notice.lift)).size;
  $('today-label').textContent = `${count} elevator${count === 1 ? '' : 's'} out ${liveStatus.live ? 'now' : 'at last update'}`;
  button.dataset.state = liveStatus.result.trips.some(trip => ['cut', 'detour'].includes(trip.status)) ? 'trip' : count ? 'out' : 'clear';
}

function tripRow(trip, index) {
  const label = { ok: 'Step-free as usual', slower: 'Slower today', detour: 'Detour needed', cut: 'No mapped step-free route', none: 'No usual step-free route mapped', unknown: 'Access not confirmed', error: 'Check failed' }[trip.status];
  const place = id => html(trip.names?.[id] || id);
  const detail = trip.status === 'unknown' ? `Unmapped closed elevator: ${trip.unmappedLifts.map(id => '#' + html(id)).join(', ')}` : trip.status === 'error' ? html(trip.error) :
    trip.status === 'slower' ? `${timeText(trip.seconds)} instead of ${timeText(trip.usualSeconds)}` :
      trip.status === 'detour' ? `Use ${place(trip.alternative.kind === 'entrance' ? trip.alternative.from : trip.alternative.to)} instead · ${timeText(trip.alternative.seconds)}` :
        trip.status === 'ok' ? timeText(trip.usualSeconds) : '';
  return `<li class="trip-row" data-status="${trip.status}">
    <span class="trip-status">${label}</span>
    <span class="trip-text"><strong>${html(trip.stationName || trip.station)}</strong> · ${place(trip.from)} → ${place(trip.to)}
      <small>${trip.lifts?.length ? `${trip.lifts.map(id => '#' + html(id)).join(', ')} out on the usual route · ` : ''}${detail}</small></span>
    <span class="trip-actions"><button type="button" class="text-button" data-live-open="${html(trip.station)}" data-from="${html(trip.from)}" data-to="${html(trip.to)}">Open</button>
    <button type="button" class="icon-button" data-trip-remove="${index}" aria-label="Stop watching this trip">${icon('close')}</button></span>
  </li>`;
}

// Plain-text bulletin of the closures in effect, for staff or a channel post.
function todayBulletin() {
  const { result, at, live, notices } = liveStatus;
  const out = new Set(notices.map(notice => notice.lift)).size;
  const stranded = result.stations.reduce((sum, row) => sum + row.stranded.length, 0);
  const lost = result.stations.reduce((sum, row) => sum + row.lost, 0);
  const line = row => row.lifts.map(lift => `#${lift.lift} ${lift.name}, out ${dayText(days(at - lift.start))}${lift.restores ? `; reopening it restores ${lift.restores} connections` : ''}.`
    + (lift.missing.length ? ` Its active alerts collectively omit ${lift.missing.map(item => item.name).join(', ')}, where reopening this lift restores a lost access direction.` : '')).join(' ');
  const cut = result.stations.filter(row => row.stranded.length), fewer = result.stations.filter(row => !row.stranded.length && row.lost),
    covered = result.stations.filter(row => !row.lost);
  const stale = notices.filter(notice => days(at - notice.updated) >= STALE_DAYS);
  return [
    `Step-free status, MBTA — ${noticeDate(at)} ET (${live ? 'live MBTA alerts' : 'MBTA alerts at the last update'})`,
    `${out} elevators out. ${result.stations.length} mapped stations affected; ${stranded} platforms with no step-free way in or out; ${lost} entrance–platform connections lost.`,
    ...(cut.length ? ['', 'No step-free way in or out', ...cut.map(row => `- ${row.name}: ${row.stranded.map(item => item.name).join(', ')}. ${line(row)}`)] : []),
    ...(fewer.length ? ['', 'Fewer step-free routes', ...fewer.map(row => `- ${row.name}: ${row.lost} of ${row.baseline} connections lost. ${line(row)}`)] : []),
    ...(covered.length ? ['', 'Out, with other elevators covering every connection', ...covered.map(row => `- ${row.name}: ${line(row)}`)] : []),
    ...(result.unmapped.length ? ['', `Outside the mapped pathways: ${result.unmapped.map(notice => notice.title.replace(/ \(.*$| is unavailable.*$/, '')).join('; ')}.`] : []),
    ...(stale.length ? [`Alerts not updated for ${STALE_DAYS} days or more: ${stale.map(notice => `${notice.title.replace(/ is unavailable.*$/, '')} (${dayText(days(at - notice.updated))})`).join('; ')}.`] : []),
    '', `MBTA elevator alerts applied to MBTA GTFS pathways in Relate by Switchstep: ${location.origin}${location.pathname}`
  ].join(String.fromCharCode(10));
}

function showToday() {
  const panel = $('today-body');
  if (!liveStatus) {
    panel.innerHTML = '<p role="status" class="today-loading">Reading MBTA elevator alerts…</p>';
    return;
  }
  const { result, at, live, notices } = liveStatus;
  const out = new Set(notices.map(notice => notice.lift)).size;
  const stranded = result.stations.reduce((sum, row) => sum + row.stranded.length, 0);
  const lost = result.stations.reduce((sum, row) => sum + row.lost, 0);
  const mismatched = result.stations.flatMap(row => row.lifts.filter(lift => lift.missing.length).map(lift => ({ ...lift, station: row })));
  const stale = notices.filter(notice => days(at - notice.updated) >= STALE_DAYS);
  const current = station && sample ? getSelection() : null;
  const watching = savedTrips();
  const canWatch = current && !watching.some(trip => trip.station === station.id && trip.from === current.from && trip.to === current.to);
  const pointLabel = (row, id) => html(row.stranded.find(item => item.platform === id)?.name || id);
  panel.innerHTML = `
    <p class="today-source">${live ? `<i class="live-dot" aria-hidden="true"></i> Live from the MBTA API · read ${html(noticeDate(at))} ET`
      : `Snapshot from the last update · ${html(noticeDate(at))} ET · the MBTA API could not be reached`}
      · <a href="${LIVE_ALERTS_PAGE}" target="_blank" rel="noopener">MBTA elevator status ${icon('external')}</a>
      <button type="button" class="button subtle today-copy" id="copy-bulletin">Copy bulletin</button></p>
    <div class="today-figures">
      <div><strong>${out}</strong><span>elevators out</span></div>
      <div><strong>${result.stations.length}</strong><span>mapped stations affected</span></div>
      <div><strong>${stranded}</strong><span>platforms with no step-free way in or out</span></div>
      <div><strong>${lost}</strong><span>entrance–platform connections lost</span></div>
    </div>
    <section class="today-section">
      <h3>Your trips</h3>
      ${result.trips.length ? `<ul class="trip-list">${result.trips.map(tripRow).join('')}</ul>` : '<p class="today-empty">Watch a trip you take often and it is re-checked against these closures every time you open Switchstep. Trips stay in this browser.</p>'}
      ${canWatch ? `<button type="button" class="button subtle" id="watch-trip">Watch ${html(station.name)} · ${html(pointName(current.from))} → ${html(pointName(current.to))}</button>` : ''}
    </section>
    <section class="today-section">
      <h3>Stations affected, in Relate</h3>
      <ul class="live-stations">${result.stations.map(row => `<li>
        <div class="live-head"><strong>${html(row.name)}</strong>
          <button type="button" class="text-button" data-live-open="${html(row.station)}" data-to="${html(row.stranded[0]?.platform || '')}">Open with today's closures ${icon('arrow')}</button></div>
        <p class="live-impact" data-severity="${row.stranded.length ? 'stranded' : row.lost ? 'lost' : 'none'}">${row.stranded.length
          ? `No step-free way ${row.stranded.every(item => item.noEntry && item.noExit) ? 'in or out' : 'in or out of part'} at ${row.stranded.map(item => html(item.name)).join(', ')}`
          : row.lost ? 'Every platform keeps a step-free route; some doorways lose theirs' : 'No connection lost: other elevators cover it'}
          · ${row.lost} of ${row.baseline} connections lost</p>
        <ul class="live-lifts">${row.lifts.map(lift => `<li><b>#${html(lift.lift)}</b> ${html(lift.name)}
          <small>out ${dayText(days(at - lift.start))}${days(at - lift.updated) >= STALE_DAYS ? (lift.updated - lift.start < 3600 ? ' · alert unchanged since it was posted' : ` · alert not updated for ${dayText(days(at - lift.updated))}`) : ''}${lift.restores ? ` · reopening it restores ${lift.restores}` : ''}</small>
          ${lift.missing.length ? `<span class="live-flag">The active alerts for #${html(lift.lift)} do not name ${lift.missing.map(item => pointLabel(row, item.id)).join(', ')}. The mapped station has lost at least one street-access direction there; reopening this lift would restore at least one lost direction.</span>` : ''}</li>`).join('')}</ul>
      </li>`).join('') || '<li class="today-empty">No closure touches a mapped station.</li>'}</ul>
    </section>
    <section class="today-section">
      <h3>Checks on the alert data</h3>
      <ul class="live-checks">
        <li data-count="${mismatched.length}"><strong>${mismatched.length}</strong> ${mismatched.length === 1 ? 'elevator has' : 'elevators have'} active alerts that collectively omit a platform with a lost access direction${mismatched.length ? `: ${mismatched.map(item => `${html(item.station.name)} #${html(item.lift)}`).join(', ')}.` : '.'}</li>
        <li data-count="${stale.length}"><strong>${stale.length}</strong> ${stale.length === 1 ? 'alert has' : 'alerts have'} not been updated for ${STALE_DAYS} days or more${stale.length ? `: ${stale.map(notice => `${html(notice.title.replace(/ is unavailable.*$/, ''))} (${dayText(days(at - notice.updated))})`).join('; ')}` : '.'}</li>
        <li data-count="${result.unmapped.length}"><strong>${result.unmapped.length}</strong> ${result.unmapped.length === 1 ? 'closure is' : 'closures are'} outside the mapped pathways${result.unmapped.length ? `: ${result.unmapped.map(notice => html(notice.title.replace(/ \(.*$| is unavailable.*$/, ''))).join('; ')}` : '.'}</li>
      </ul>
      ${liveStatus.audit ? `<p class="audit-note">In the recorded historical audit, <strong>${liveStatus.audit.missingStrandedPlatform} of ${liveStatus.audit.judged.toLocaleString('en-US')}</strong> MBTA elevator alerts left out a stranded platform, at ${liveStatus.audit.lifts} elevators. This is the original published analysis, not a recalculation using the current directional and multi-alert logic. <a href="https://github.com/cs113062273-bot/Switchstep/blob/main/docs/alert-audit.md" target="_blank" rel="noopener">Alert audit ${icon('external')}</a></p>` : ''}
    </section>
    ${repairsHtml(liveStatus.repairs)}
    ${reportsHtml(liveStatus, notices)}
    ${liveStatus.history?.months?.length ? noticeHistoryHtml(liveStatus.history) : ''}`;
}

// Repair order across the network (src/network-repair.js): which closed lifts to
// reopen first, measured on the schedule's routes with the clock ignored.
function repairsHtml(repairs) {
  if (!repairs?.closed?.length) return '';
  const lost = repairs.allOpen - repairs.current;
  const stranded = repairs.stranded.length
    ? `Stranded now: ${repairs.stranded.map(row => `${html(row.platform)} at ${html(row.station)}`).join('; ')}.`
    : 'No platform is stranded by these closures.';
  const plan = repairs.reopen.length
    ? `Reopen ${repairs.reopen.map(row => `#${html(row.lift)} at ${html(row.station)}`).join(' and ')} first: it restores ${repairs.restored} ${repairs.restored === 1 ? 'platform' : 'platforms'}.`
    : repairs.method === 'exact' ? 'No combination within the repair budget restores a platform.' : 'The bounded approximate search did not find a restoring combination.';
  return `<section class="today-section" aria-labelledby="repairs-title">
      <h3 id="repairs-title">Repair order, across the network</h3>
      <p class="repair-summary"><strong>${lost}</strong> ${lost === 1 ? 'platform has' : 'platforms have'} no step-free way in or out because of these closures. ${stranded} ${plan}</p>
      <ol class="repair-list">${repairs.ranking.map(row => `<li><b>#${html(row.lift)}</b> ${html(row.station)} <small>${row.restored ? `alone restores ${row.restored}` : 'alone restores none'}</small></li>`).join('')}</ol>
      <p class="today-empty">${repairs.method === 'exact' ? 'Exact search within the repair budget.' : 'Bounded approximate search; an unexamined combination may perform better.'} Counted on mapped station pathways, ignoring the clock, with a step-free way in and out for each platform. The trip planner checks a particular trip at its departure time.</p>
    </section>`;
}

// Riders' reports: public GitHub issues (src/field-reports.js), compared with the
// official closures. Switchstep never writes an issue itself: the form opens a
// pre-filled issue on GitHub for the rider to submit with their own account.
const stationNameById = id => stations.find(item => item.id === id)?.name || '';
function reportsHtml(status, notices) {
  const closed = new Set(notices.map(notice => notice.lift));
  const rows = compareReports(status.reports || [], closed);
  const verdictText = {
    confirms: 'Confirms the official closure', new: 'Not in the official feed', contradicts: 'Working, but the official feed lists it out',
    agrees: 'Working; the official feed agrees', unverified: 'Not sure'
  };
  const list = rows.length ? `<ul class="field-list">${rows.map(row => `<li data-verdict="${row.verdict}">
      <strong>#${html(row.lift)}</strong> ${row.station ? html(row.station) : html(stationNameById(notices.find(notice => notice.lift === row.lift)?.station) || '')}
      <span class="field-status">${html(REPORT_STATUSES[row.status])}</span>
      <small>${html(verdictText[row.verdict])} · <a href="${html(row.url)}" target="_blank" rel="noopener">issue #${html(row.number)}</a>${row.note ? ` · “${html(row.note)}”` : ''}</small>
    </li>`).join('')}</ul>` : '<p class="today-empty">No open reports.</p>';
  return `<section class="today-section" aria-labelledby="reports-title">
      <h3 id="reports-title">Riders’ reports</h3>
      <p class="today-empty">Public GitHub issues in ${html(REPORT_REPO)}, read anonymously. MBTA does not check them. ${status.reportsFailed ? `They could not be read now: ${html(status.reportsFailed)}.` : ''}</p>
      ${list}
      <form class="report-form" id="report-form">
        <label><span>Lift number</span><input name="lift" required inputmode="numeric" pattern="[0-9]{1,6}" maxlength="6" placeholder="e.g. 903"></label>
        <label><span>What you saw</span><select name="status">${Object.entries(REPORT_STATUSES).map(([value, label]) => `<option value="${value}">${html(label)}</option>`).join('')}</select></label>
        <label class="report-note"><span>Note (optional)</span><input name="note" maxlength="300" placeholder="Platform, time, what the lift looked like"></label>
        <button class="button subtle" type="submit">Write the report on GitHub</button>
        <p class="report-hint">Opens a new GitHub issue in a new tab. You need a GitHub account to submit it; it is public and shows your account name.</p>
      </form>
    </section>`;
}

// Notices by month and year from the MBTA LAMP archive (scripts/notice-history.py).
// The chart is decorative: the year list and the chronic list carry the same numbers as text.
const monthName = (key, long = false) => {
  const [year, month] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', { month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' });
};
const dayName = (key, year = false) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', { day: 'numeric', month: 'short', ...(year && { year: 'numeric' }), timeZone: 'UTC' });
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

function noticeHistoryHtml(history) {
  const { months, years, chronic, alerts, elevators, through, busiestDay } = history;
  const peak = months.reduce((best, month) => month.alerts > best.alerts ? month : best, months[0]);
  // The scale is the 98th-percentile month, rounded up to 50; taller months are cut (amber) and say so.
  const counts = months.map(month => month.alerts).filter(Boolean).sort((a, b) => a - b);
  const scale = Math.max(50, Math.ceil(counts[Math.floor(counts.length * 0.98)] / 50) * 50);
  const slot = 100 / months.length;
  const bars = months.map((month, index) => month.alerts
    ? `<i class="${month.alerts > scale ? 'clipped' : ''}" style="left:${(index * slot).toFixed(3)}%;width:${(slot * 0.74).toFixed(3)}%;height:${Math.min(100, Math.max(2, Math.round(month.alerts / scale * 100)))}%" title="${html(monthName(month.month, true))}: ${plural(month.alerts, 'notice')}${month.alerts > scale ? ' (bar cut)' : ''}"></i>`
    : '').join('');
  const ticks = years.map(row => {
    const index = months.findIndex(month => month.month.startsWith(row.year));
    return `<span style="left:${(index * slot).toFixed(3)}%">${row.year}</span>`;
  }).join('');
  const label = `Elevator-closure notices per month, ${monthName(months[0].month)} to ${monthName(months.at(-1).month)}. Busiest month: ${plural(peak.alerts, 'notice')} in ${monthName(peak.month, true)}.`;
  const spike = busiestDay && peak.alerts > scale ? ` Amber bars are cut at ${scale}: ${monthName(peak.month, true)} is the busiest month, and ${plural(busiestDay.alerts, 'notice')} were first published on ${dayName(busiestDay.day, true)} alone.` : '';
  return `<section class="today-section notice-history" aria-labelledby="notice-history-title">
      <h3 id="notice-history-title">Elevator notices since 2019</h3>
      <p class="today-empty">Distinct MBTA elevator-closure alerts, counted in the month each was first published. ${plural(alerts, 'notice')} at ${elevators} elevators, through ${dayName(through)}. The archive does not record how long each elevator stayed out, so this counts notices, not hours out of service.${spike}</p>
      <div class="notice-chart" role="img" aria-label="${html(label)}">
        <div class="notice-bars">${bars}</div>
        <div class="notice-ticks">${ticks}</div>
      </div>
      <ol class="notice-years">${years.map(row => `<li><strong>${row.alerts.toLocaleString('en-US')}</strong><span>${row.year}${row.year === years.at(-1).year ? ` to ${dayName(through)}` : ''} · ${row.elevators} elevators</span></li>`).join('')}</ol>
      <h4 class="notice-subhead">Most notices, one elevator</h4>
      <ol class="notice-chronic">${chronic.slice(0, 5).map(row => `<li><strong>#${html(row.lift)}</strong> ${html(row.name)}
        <small>${plural(row.alerts, 'notice')} · ${monthName(row.first)} to ${monthName(row.last)}</small></li>`).join('')}</ol>
    </section>`;
}

async function openLive(id, from, to) {
  if (!liveStatus) return;
  $('today-dialog').close();
  selectedCase = -1;
  statusSnapshot = { at: liveStatus.at, notices: [], live: true };
  await selectStation(id, { from: from || undefined, to: to || undefined, followSnapshot: true }, `live:${id}:${from || ''}:${to || ''}`, true);
}

const networkView = setupNetworkView({
  call: (type, payload) => workerCall(type, payload),
  stations: () => stations,
  notices: () => loadLive().then(status => status?.notices || []).catch(() => []),
  // A rehearsal opens the station on the stretch of the journey inside it and
  // walks it live, with the elevator set to fail when the rider reaches it.
  openStation: async (id, rehearsal) => {
    $('network-dialog').close();
    try {
      await selectStation(id, rehearsal ? { from: rehearsal.from, to: rehearsal.to } : {}, rehearsal ? `rehearse:${id}:${rehearsal.lift}` : `station:${id}`, !!rehearsal);
      if (rehearsal && station?.id === id) {
        if (view !== 'compare') showView('compare');
        await liveCall({ type: 'start', from: rehearsal.from, to: rehearsal.to, armed: [rehearsal.lift], choice: 'fastest' });
      }
    } catch (error) {
      reportError(error);
    }
  }
});
$('open-network').onclick = () => {
  networkView.open();
  $('network-dialog').showModal();
};
$('today-body').addEventListener('submit', event => {
  const form = event.target.closest('#report-form');
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  const lift = String(data.get('lift') || '').trim();
  if (!/^\d{1,6}$/.test(lift)) return form.querySelector('[name=lift]').focus();
  const notice = liveStatus?.notices.find(item => item.lift === lift);
  window.open(reportUrl({ lift, status: data.get('status'), station: notice ? stationNameById(notice.station) : '', note: data.get('note') || '' }), '_blank', 'noopener');
});
// Back on a page left in the background: bring the elevators-out count up to date.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && liveLoadedAt && Date.now() - liveLoadedAt >= LIVE_MAX_AGE) loadLive().catch(() => {});
});
$('open-today').onclick = () => {
  showToday();
  $('today-dialog').showModal();
  loadLive().catch(error => {
    $('today-body').innerHTML = `<p class="settings-error" role="alert">MBTA elevator alerts could not be read: ${html(error.message)}</p>`;
  });
};
$('today-body').addEventListener('click', async event => {
  if (!event.target.closest('#copy-bulletin') || !liveStatus) return;
  const button = event.target.closest('#copy-bulletin');
  try {
    await navigator.clipboard.writeText(todayBulletin());
    button.textContent = 'Bulletin copied';
  } catch {
    button.textContent = 'Copy failed';
  }
  setTimeout(() => { if (button.isConnected) button.textContent = 'Copy bulletin'; }, 2000);
});
$('today-body').onclick = event => {
  const open = event.target.closest('[data-live-open]');
  if (open) {
    openLive(open.dataset.liveOpen, open.dataset.from, open.dataset.to).catch(reportError);
    return;
  }
  const remove = event.target.closest('[data-trip-remove]');
  if (remove) {
    storeTrips(savedTrips().filter((_, index) => index !== Number(remove.dataset.tripRemove)));
    loadLive(true).catch(reportError);
    return;
  }
  if (event.target.closest('#watch-trip') && station) {
    const { from, to } = getSelection();
    const names = { [from]: pointName(from), [to]: pointName(to) };
    storeTrips([...savedTrips(), { station: station.id, from, to, names }]);
    loadLive(true).catch(reportError);
  }
};

// ---------- Agent runs ----------
// Recorded runs of a local model answering rider questions with Switchstep's
// MCP tools. Each graph decision in a run is re-run here with Relate WASM.
let agentData = null;
let agentIndex = 0;
const agentChecks = new Map();
const typeLabel = { reach: 'Is the trip possible?', essential: 'Which elevators can\'t be missed?', critical: 'Most critical elevator',
  repair: 'Which repair first?', repairSet: 'Which repairs restore the trip?' };
const argText = (args, places) => Object.entries(args).filter(([key]) => key !== 'pace')
  .map(([key, value]) => `<span><b>${html(key)}</b> ${html(Array.isArray(value) ? `[${value.join(', ')}]` : value)}</span>`).join('');
const sameDecision = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function loadAgentRuns() {
  if (agentData) return agentData;
  const url = new URL(`${import.meta.env.BASE_URL}data/agent-runs.json`, document.baseURI).href;
  const response = await fetch(url);
  if (!response.ok) throw new Error('The recorded agent runs could not be loaded.');
  return (agentData = await response.json());
}

async function checkAgentRun(index) {
  if (agentChecks.has(index)) return agentChecks.get(index);
  const run = agentData.runs[index];
  const check = workerCall('agentRun', { calls: run.calls }).then(result => {
    agentChecks.set(index, result);
    if ($('agent-dialog').open && agentIndex === index) showAgentRun();
    return result;
  });
  agentChecks.set(index, check);
  return check;
}

function showAgentRun() {
  const body = $('agent-body');
  if (!agentData) { body.innerHTML = '<p class="today-loading">Loading recorded runs…</p>'; return; }
  const { recorded, totals, runs } = agentData;
  const run = runs[agentIndex];
  const check = agentChecks.get(agentIndex);
  const results = check && !(check instanceof Promise) ? check.results : null;
  const place = id => run.places[id] ? `${run.places[id]}` : id;
  const truth = run.truth.lifts ? (run.truth.lifts.length ? run.truth.lifts.join(', ') : 'none')
    : run.truth.lift ?? (run.truth.reachable === undefined ? JSON.stringify(run.truth) : run.truth.reachable ? `yes, ${run.truth.seconds} s` : 'no');
  const calls = run.calls.map((call, index) => {
    const again = results?.[index];
    const verdict = !call.decision ? '' : !results ? '<span class="agent-check pending">Re-running in this browser…</span>'
      : sameDecision(again.decision, call.decision) ? `<span class="agent-check same">Re-run here in Relate WASM: same answer · ${again.ms} ms</span>`
      : `<span class="agent-check differs">Re-run here gives ${html(JSON.stringify(again.decision))}</span>`;
    return `<li class="agent-call${call.error ? ' failed' : ''}">
      <div class="agent-tool"><code>${html(call.tool)}</code>${call.error ? '<span class="agent-error-tag">Error returned to the model</span>' : ''}</div>
      <div class="agent-args">${argText(call.args)}</div>
      ${call.readAs.length ? `<p class="agent-read">${call.readAs.map(line => html(line)).join('<br>')}</p>` : ''}
      <p class="agent-result">${html(call.error || call.answer || 'Result returned')}</p>${verdict}</li>`;
  }).join('');
  const reply = run.reply.replace(/\s+/g, ' ').trim();
  body.innerHTML = `
    <p class="agent-intro"><strong>Recorded, replayed here.</strong> ${html(recorded.model)} ran locally (Ollama, ${html(recorded.hardware.replace('GPU via Ollama', 'GPU'))}, temperature ${recorded.temperature})
      and answered with Switchstep's MCP tools. The model and its replies are recorded; every graph decision it received is re-run now in this browser.</p>
    <section class="agent-comparison" aria-label="Recorded model comparison"><strong>Graph tools improved answers on the recorded 100-question set</strong>
      <div><span>Qwen 7B <b>28 → 86</b></span><span>Qwen 14B <b>25 → 93</b></span><span>Qwen 35B-A3B <b>24 → 100</b></span></div>
      <small>Correct answers without → with graph tools; the tools were developed using earlier results. The 35B model scored 62 / 64 on held-out questions.</small></section>
    <div class="agent-layout">
      <ol class="agent-list" aria-label="Recorded runs">${runs.map((item, index) => `<li><button type="button" aria-current="${index === agentIndex}" data-agent-run="${index}">
        <span class="agent-mark ${item.correct ? 'right' : 'wrong'}">${item.correct ? '✓' : '✗'}</span>
        <span><b>${html(typeLabel[item.type] || item.type)}</b><small>${html(item.stationName)}${item.set === 'holdout' ? ' · held out' : ''}</small></span></button></li>`).join('')}</ol>
      <div class="agent-run">
        <blockquote class="agent-question">${html(run.question)}</blockquote>
        <ol class="agent-calls">${calls}</ol>
        <div class="agent-reply"><span>Model's reply</span><p>${html(reply)}</p></div>
        <p class="agent-verdict ${run.correct ? 'right' : 'wrong'}">${run.correct ? 'Correct' : 'Wrong'}: the independent oracle says <b>${html(truth)}</b>${run.correct ? '' : `; the model answered ${html(run.parsed || 'nothing')}`}.</p>
        ${run.station === 'place-portr' && !run.correct ? '<p class="agent-error-explanation"><b>Why this answer was wrong:</b> the question specifies Somerville Ave (Elevator), entrance <code>door-portr-elevator985</code>. The model sent <code>door-portr-elevator982</code>, a different entrance. Repeating the graph query reproduces the result for that wrong input; it does not make the answer correct for the original question.</p>' : ''}
        ${run.scene ? `<button type="button" class="button accent agent-show" data-agent-show>Show this trip in 3D ${icon('arrow')}</button>
          <button type="button" class="button subtle" data-agent-evidence>Inspect trip evidence</button>
          <button type="button" class="button subtle" data-agent-context>Open trip context</button>
          <p class="network-meta">These views use the question's mapped trip and closures; compare the tool inputs above when the agent chose a different endpoint.</p>` : ''}
      </div>
    </div>
    <p class="audit-note">All runs: ${totals.benchmark ? `${totals.benchmark.correct} of ${totals.benchmark.questions} benchmark questions` : ''}${totals.holdout ? ` and ${totals.holdout.correct} of ${totals.holdout.questions} held-out questions correct` : ''};
      At the original evaluation version, ${agentData.reproduced} of ${agentData.decisions} recorded graph decisions reproduced on the native store; the selected run above is re-executed in this browser.
      <a href="https://github.com/cs113062273-bot/Switchstep/blob/main/docs/agent-benchmark.md" target="_blank" rel="noopener">Agent benchmark ${icon('external')}</a></p>`;
  if (!check) checkAgentRun(agentIndex).catch(error => setNotice(error.message));
}

$('open-agent').onclick = async () => {
  $('agent-dialog').showModal();
  showAgentRun();
  try {
    await loadAgentRuns();
    showAgentRun();
  } catch (error) {
    $('agent-body').innerHTML = `<p class="settings-error" role="alert">${html(error.message)}</p>`;
  }
};
$('agent-body').onclick = event => {
  const pick = event.target.closest('[data-agent-run]');
  if (pick) {
    agentIndex = Number(pick.dataset.agentRun);
    showAgentRun();
    $('agent-body').querySelector(`[data-agent-run="${agentIndex}"]`)?.focus();
    return;
  }
  const mode = event.target.closest('[data-agent-show], [data-agent-evidence], [data-agent-context]');
  if (!mode) return;
  const { station: id, from, to, closed } = agentData.runs[agentIndex].scene;
  $('agent-dialog').close();
  selectedCase = -1;
  setNotice('');
  selectStation(id, { from, to, closed, ...defaultRouting }, `agent:${agentIndex}`, true).then(async () => {
    if (mode.hasAttribute('data-agent-evidence')) showView('evidence');
    if (mode.hasAttribute('data-agent-context')) {
      if (view !== 'compare') showView('compare');
      await liveCall({ type: 'start', from, to, closed, choice: 'fastest' });
      if (live) { contextView = 'actual'; setContextOpen(true); }
    }
  }).catch(reportError);
};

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
  showTodayButton();
  $('open-agent').hidden = !sample;
  loadLive().then(status => {
    const trips = status?.result.trips.filter(trip => ['cut', 'detour', 'slower'].includes(trip.status)) || [];
    if (trips.length) setNotice(`${trips.length === 1 ? 'One of your saved trips is' : `${trips.length} of your saved trips are`} affected by an elevator out today. Open “Elevators out now”.`);
  }).catch(() => { /* the Today button keeps offering a retry */ });
}
start().catch(error => {
  engineStatus('Relate startup issue');
  $('workspace').setAttribute('aria-busy', 'false');
  reportError(error);
});
