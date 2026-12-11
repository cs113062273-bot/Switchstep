// "Across the network": a step-free journey from an entrance in one station to a
// street exit in another, and what a rider can reach step-free from that entrance
// in the next three hours. Both use the schedule and the closures in effect now.
import { html } from './analysis-ui.js';
import { timeText } from './profile.js';
import { bostonTime, serviceClock } from './timetable.js';

const MINUTES = [30, 60];

// A ride from station A to B followed by a ride back from B to A on the same line
// is a turnback: the pathways give no step-free walk between the two platforms
// at A, so the route rides out and returns to change platforms.
export function turnbacks(legs) {
  const rides = legs.filter(leg => leg.type === 'ride');
  const found = [];
  for (let i = 0; i + 1 < rides.length; i++) {
    const out = rides[i], back = rides[i + 1];
    if (out.route === back.route && out.from.station === back.to.station && out.to.station === back.from.station) {
      found.push({ route: out.route, station: out.from.stationName });
    }
  }
  return found;
}

/**
 * @param {object} deps
 * @param {(type: string, payload?: object) => Promise<any>} deps.call worker call
 * @param {() => Array<{id: string, name: string}>} deps.stations stations with elevators
 * @param {() => Promise<Array<{lift: string, station: string}>>} deps.notices closures in effect now
 * @param {(id: string) => void} deps.openStation opens a station in the main view
 */
// A journey whose resilient plan differs from the fastest one.
const EXAMPLE = { from: 'place-pktrm', entrance: 'door-pktrm-elevatorwb', to: 'place-aport' };

// Interpret the form in Boston local time, independently of the device zone.
function bostonEpoch(value) {
  if (!value) return Math.floor(Date.now() / 1000);
  const match = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)$/.exec(value);
  if (!match) throw new Error('Choose a valid departure date and time.');
  const wanted = Date.parse(`${match[1]}T${match[2]}:${match[3]}:00Z`);
  let epoch = wanted / 1000;
  for (let i = 0; i < 3; i++) {
    const actual = bostonTime(epoch);
    const local = Date.parse(`${actual.date}T00:00:00Z`) / 1000 + actual.seconds;
    epoch += wanted / 1000 - local;
  }
  const actual = bostonTime(epoch);
  if (actual.date !== match[1] || actual.seconds !== Number(match[2]) * 3600 + Number(match[3]) * 60) {
    throw new Error('That local time does not exist in Boston. Choose another time.');
  }
  return epoch;
}

export function setupNetworkView({ call, stations, notices, openStation }) {
  const body = document.getElementById('network-body');
  const byId = () => new Map(stations().map(station => [station.id, station]));
  const nameOf = id => byId().get(id)?.name || id;
  let entrances = [];
  let token = 0;
  let exampleMode = false;
  let comparison = null;

  function options(rows, selected, placeholder) {
    return `${placeholder ? `<option value="">${html(placeholder)}</option>` : ''}${rows.map(row =>
      `<option value="${html(row.id)}"${row.id === selected ? ' selected' : ''}>${html(row.name)}</option>`).join('')}`;
  }

  function render(state = {}) {
    const list = [...stations()].sort((a, b) => a.name.localeCompare(b.name));
    body.innerHTML = `
      <p class="network-intro">Step-free journeys on the bundled schedule: rapid transit, light rail and the Silver Line, wheelchair-accessible trips only. Current elevator closures are applied even when choosing another departure time.</p>
      <form class="network-form" id="network-form" aria-label="Plan a step-free journey across the network">
        <label><span>From station</span><select id="net-from" required>${options(list, state.fromStation, 'Choose a station')}</select></label>
        <label><span>Entrance</span><select id="net-entrance" required>${options(entrances, state.entrance, state.fromStation ? 'Choose an entrance' : 'Choose a station first')}</select></label>
        <label><span>To station</span><select id="net-to" required>${options(list, state.toStation, 'Choose a station')}</select></label>
        <label><span>Departure (Boston time; blank = now)</span><input id="net-departure" type="datetime-local"></label>
        <button class="button" type="submit">Find a step-free journey</button>
      </form>
      ${state.html ? '' : `<p class="network-example">Try <button type="button" class="text-button" data-net-example>Park Street (Boston Common elevator) → Airport</button> at 9:00 a.m. on December 8, 2026, with no elevator closures.</p>`}
      <div id="network-result" aria-live="polite" class="network-result">${state.html || ''}</div>`;
  }

  async function loadEntrances(station) {
    if (!station) { entrances = []; return; }
    entrances = (await call('networkEntrances', { station })).map(point => ({ id: point.id, name: point.name }));
  }

  // The journey in a few lines: each train, and the walk through each
  // station with the elevators it takes.
  function outline(legs) {
    const groups = [];
    for (const leg of legs) {
      const last = groups.at(-1);
      if (leg.type === 'walk' && last?.type === 'walk' && last.station === leg.station) last.legs.push(leg);
      else groups.push(leg.type === 'walk' ? { type: 'walk', station: leg.station, legs: [leg] } : leg);
    }
    return groups.map(group => {
      if (group.type !== 'walk') {
        return `<li class="network-leg network-ride"><b>Ride ${html(group.route)}</b> toward ${html(group.headsign)}
          <span>· ${html(group.from.stationName)} → ${html(group.to.stationName)}</span>
          <small>${serviceClock(group.start)} → ${serviceClock(group.end)}</small></li>`;
      }
      const seconds = group.legs.reduce((sum, leg) => sum + leg.seconds, 0);
      const lifts = [...new Set(group.legs.map(leg => leg.lift).filter(Boolean))];
      return `<li class="network-leg network-walk"><b>Walk</b> ${group.station ? `through ${html(nameOf(group.station))}` : ''}
        <span>· ${html(group.legs[0].from.name)} → ${html(group.legs.at(-1).to.name)}</span>
        <small>${timeText(seconds)}${lifts.length ? ` · ${lifts.length === 1 ? 'elevator' : 'elevators'} ${lifts.map(id => `#${html(id)}`).join(', ')}` : ' · no elevator'}</small></li>`;
    }).join('');
  }

  function journeyHtml(result, from, toStation) {
    const { journey, closed, date } = result;
    const closedNote = closed.length ? `${closed.length} ${closed.length === 1 ? 'lift closure' : 'lift closures'} applied` : 'No elevator closures applied';
    if (result.status === 'DATA_INCOMPLETE') return `<section class="network-card" data-status="unknown"><h3>Destination access is not confirmed</h3><p>No entrance at ${html(nameOf(toStation))} is marked accessible in the mapped data. This does not establish that the station is inaccessible.</p></section>`;
    if (!journey) {
      return `<section class="network-card" data-status="none">
        <h3>No mapped step-free journey to ${html(nameOf(toStation))}</h3>
        <p>None within three hours and three trains, with ${closed.length} ${closed.length === 1 ? 'lift' : 'lifts'} closed now. The reach list below shows what is still reachable from this entrance.</p>
        <p class="network-meta">${html(closedNote)} · schedule ${html(date)}</p></section>`;
    }
    const turns = turnbacks(journey.legs);
    const legs = journey.legs.map(leg => leg.type === 'ride'
      ? `<li class="network-leg network-ride"><b>Ride ${html(leg.route)}</b> toward ${html(leg.headsign)}
          <span>${html(leg.from.stationName)} → ${html(leg.to.stationName)}</span>
          <small>${serviceClock(leg.start)} → ${serviceClock(leg.end)}</small></li>`
      : `<li class="network-leg network-walk"><b>Walk</b> ${html(leg.from.name)} → ${html(leg.to.name)}
          <small>${timeText(leg.seconds)}${leg.lift ? ` · lift #${html(leg.lift)}` : ''}${leg.station ? ` · ${html(nameOf(leg.station))}` : ''}</small></li>`).join('');
    return `<section class="network-card" data-status="found">
      <h3>Earliest journey · ${html(nameOf(from.station))} → ${html(nameOf(journey.to.station))}</h3>
      <p class="network-summary"><strong>${timeText(journey.seconds)}</strong> · leaves ${serviceClock(journey.departure)}, arrives ${serviceClock(journey.arrival)} · ${journey.rides} ${journey.rides === 1 ? 'train' : 'trains'}</p>
      ${turns.length ? `<p class="network-turn" role="note">Includes a turnback on the ${html(turns[0].route)}: MBTA's pathways give no step-free walk between the platforms at ${html(turns[0].station)}, so the route rides out one stop and back.</p>` : ''}
      <ol class="network-legs">${outline(journey.legs)}</ol>
      <details class="network-steps"><summary>Every step (${journey.legs.length})</summary><ol class="network-legs">${legs}</ol></details>
      <p class="network-meta">${html(closedNote)} · schedule ${html(date)} · arrival at ${html(journey.to.name)}</p>
      <div class="network-actions">
        <button type="button" class="text-button" data-open-station="${html(from.station)}">Open ${html(nameOf(from.station))}</button>
        <button type="button" class="text-button" data-open-station="${html(journey.to.station)}">Open ${html(nameOf(journey.to.station))}</button>
      </div></section>`;
  }

  function reachHtml(result, from) {
    const { rows, closed } = result;
    const reached = rows.filter(row => row.reached);
    const within = minutes => reached.filter(row => row.seconds <= minutes * 60).length;
    return `<section class="network-card">
      <h3>Step-free from ${html(nameOf(from.station))} ${html(from.name)}</h3>
      <p class="network-summary"><strong>${reached.length}</strong> of ${rows.length} stations reachable in three hours · ${MINUTES.map(m => `<strong>${within(m)}</strong> within ${m} min`).join(' · ')}</p>
      ${rows.some(row => row.status === 'DATA_INCOMPLETE') ? `<p class="network-meta">${rows.filter(row => row.status === 'DATA_INCOMPLETE').length} stations lack a confirmed accessible entrance in the mapped data; they are not counted as unreachable.</p>` : ''}
      <ol class="network-reach">${rows.map(row => `<li data-reached="${row.reached}">
        <button type="button" class="text-button" data-to-station="${html(row.station)}"><span>${html(row.name)}</span></button>
        <small>${row.reached ? `${timeText(row.seconds)} · ${row.rides} ${row.rides === 1 ? 'train' : 'trains'} · arrive ${serviceClock(row.arrival)}` : row.status === 'DATA_INCOMPLETE' ? 'no confirmed accessible entrance in mapped data' : 'no mapped step-free route within search bounds'}</small></li>`).join('')}</ol>
      <p class="network-meta">${closed.length} elevator ${closed.length === 1 ? 'closure' : 'closures'} applied · Choose a station to plan the journey to it</p></section>`;
  }

  // The stretch of a journey inside one station around an elevator: from the
  // point where the rider enters the station (entrance or platform) to where
  // they leave it. A rehearsal walks that stretch live in the 3D model.
  function stretch(legs, liftKeyIndex) {
    const station = legs[liftKeyIndex].station;
    let start = liftKeyIndex, end = liftKeyIndex;
    while (start > 0 && legs[start - 1].type === 'walk' && legs[start - 1].station === station) start--;
    while (end < legs.length - 1 && legs[end + 1].type === 'walk' && legs[end + 1].station === station) end++;
    return { station, from: legs[start].from.id, to: legs[end].to.id };
  }

  let rehearsals = [];
  function resilienceHtml({ result }, from) {
    if (!result) return '';
    const { fastest, resilient, same, singlePoints, maxExtra, feasible, checks, recoveries } = result;
    if (!feasible) return `<section class="network-card network-resilience"><h3>If an elevator fails on the way</h3>
      <p class="network-turn">No journey within ${Math.round(maxExtra / 60)} minutes of the earliest has a finite recovery for every avoidable elevator failure in this model. The earliest itinerary below is a reference, not a resilient optimum.</p>
      ${singlePoints.length ? `<p>Unavoidable single points of failure: ${singlePoints.map(item => `#${html(item.lift)} at ${html(item.stationName)}`).join(', ')}.</p>` : ''}</section>`;
    const extra = resilient.seconds - fastest.seconds;
    const saving = fastest.worstAvoidable != null && resilient.worstAvoidable != null ? fastest.worstAvoidable - resilient.worstAvoidable : null;
    const worstText = route => route.worst == null
      ? `<span class="single-point">stranded by ${route.attempts.filter(item => item.arrival == null).map(item => `#${html(item.lift)}`).join(', ')}</span>`
      : `worst ${timeText(route.worst - route.departure)}`;
    const card = (route, title, chosen) => `<div class="${chosen ? 'chosen' : ''}"><small>${title}</small>
      <b>${timeText(route.seconds)}</b><small>arrive ${serviceClock(route.arrival)} · ${worstText(route)}</small>
      ${route.worstAvoidable != null && route.worst == null ? `<small>avoidable failures: worst ${timeText(route.worstAvoidable - route.departure)}</small>` : ''}</div>`;
    rehearsals = [];
    const rows = resilient.attempts.map(item => {
      const index = resilient.legs.findIndex(leg => leg.type === 'walk' && leg.lift === item.lift && leg.station === item.station);
      const segment = index >= 0 ? stretch(resilient.legs, index) : null;
      if (segment) rehearsals.push({ ...segment, lift: item.lift });
      return `<tr><td>#${html(item.lift)}</td><td>${html(item.stationName || '')}</td><td>${serviceClock(item.reachedAt)}</td>
        <td>${item.arrival == null ? `<span class="single-point">no step-free way on${item.unavoidable ? ' · every journey needs it' : ''}</span>`
          : `${item.delay > 0 ? `+${timeText(item.delay)}` : 'no delay'}${item.turnback ? ' · rides out and back' : ''}`}</td>
        <td>${segment ? `<button type="button" class="text-button" data-rehearse="${rehearsals.length - 1}">Rehearse in 3D</button>` : ''}</td></tr>`;
    }).join('');
    return `<section class="network-card network-resilience">
      <h3>If an elevator fails on the way</h3>
      ${!same && saving > 0 ? `<p class="network-insight"><strong>${timeText(saving)} less in the avoidable-failure worst case</strong><br>${extra === 0 ? 'No extra time in normal service' : `${timeText(extra)} extra in normal service`} · compared with the earliest journey. ${singlePoints.length ? 'Unavoidable single points of failure remain below.' : ''}</p>` : ''}
      <p>Each elevator on the journey is assumed out when the rider reaches it; the planner then looks again from that landing, at that time, walking back or riding out and back if needed.</p>
      <div class="network-compare">${card(fastest, 'Earliest journey', same)}${same ? '' : card(resilient, `Resilient journey${resilient.avoids.length ? ` · avoids #${resilient.avoids.map(html).join(', #')}` : ''}`, true)}</div>
      ${same ? '' : `<details class="network-steps"><summary>Show resilient journey itinerary</summary><ol class="network-legs">${outline(resilient.legs)}</ol></details>`}
      ${same && feasible ? `<p class="network-meta">Among journeys arriving within ${Math.round(maxExtra / 60)} minutes of the earliest, this earliest journey also has the smallest worst case for avoidable failures.</p>` : ''}
      ${feasible ? '' : `<p class="network-turn" role="note">Every journey within ${Math.round(maxExtra / 60)} minutes of the earliest can be stranded by an elevator that some later journey avoids.</p>`}
      ${singlePoints.length ? `<p class="network-turn" role="note">Single point of failure: ${singlePoints.map(item => `#${html(item.lift)} at ${html(item.stationName)}`).join(', ')}. No step-free journey found within three hours and three trains avoids it; check it before leaving.</p>` : ''}
      <table><thead><tr><th>Elevator</th><th>Station</th><th>Reached</th><th>If it is out</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      <p class="network-meta">Exact minimax for this model, over every journey with at most three trains that arrives within ${Math.round(maxExtra / 60)} minutes of the earliest: one elevator fails, found on arrival; recovery is the earliest replan from that landing with one train more. ${checks} bounded searches, ${recoveries} recoveries planned.</p>
    </section>`;
  }

  async function search(event) {
    event.preventDefault();
    const fromStation = body.querySelector('#net-from').value;
    const entrance = body.querySelector('#net-entrance').value;
    const toStation = body.querySelector('#net-to').value;
    if (!fromStation || !entrance || !toStation) return;
    const from = { ...(entrances.find(point => point.id === entrance) || { id: entrance, name: entrance }), station: fromStation };
    const current = ++token;
    comparison = null;
    const useExample = exampleMode;
    const departure = body.querySelector('#net-departure').value;
    const result = body.querySelector('#network-result');
    result.setAttribute('aria-busy', 'true');
    result.innerHTML = '<p class="network-meta" role="status">Planning across the network…</p>';
    try {
      const at = bostonEpoch(departure);
      const status = useExample ? [] : await notices();
      const [journey, reach] = await Promise.all([
        call('networkJourney', { from: entrance, station: toStation, at, notices: status }),
        call('networkReach', { from: entrance, at, notices: status })
      ]);
      if (current !== token) return;
      const today = bostonTime(Math.floor(Date.now() / 1000)).date;
      const scenario = useExample ? 'Historical example: no closures applied, not a live status.' : journey.date === today ? 'Current elevator closures applied.' : `Hypothetical ${journey.date} departure: current elevator closures are applied; future or historical elevator status is not predicted.`;
      const coverage = journey.coverage ? ` Bundled MBTA timetable: ${journey.coverage.from} to ${journey.coverage.through}.` : '';
      const incomplete = journey.unmapped?.length ? ` ${journey.unmapped.length} reported closed elevators are outside the mapped network; their impact is unknown.` : '';
      comparison = { current, entrance, at, rows: reach.rows };
      result.innerHTML = `<p class="network-meta">${html(scenario + coverage + incomplete)}</p>` +
        (journey.journey ? '<div id="network-resilience"><p class="network-meta" role="status">Checking resilience…</p></div>' : '') + journeyHtml(journey, from, toStation) +
        (status.length ? '<div class="network-card"><button type="button" class="button subtle" data-compare-network>Compare reach with mapped elevators open</button><div id="network-closure-comparison" aria-live="polite"></div></div>' : '') + reachHtml(reach, from);
      if (journey.journey) {
        call('networkResilient', { from: entrance, station: toStation, at, notices: status }).then(resilience => {
          if (current === token) body.querySelector('#network-resilience').innerHTML = resilienceHtml(resilience, from);
        }, error => {
          if (current === token) body.querySelector('#network-resilience').innerHTML = `<p class="settings-error">Elevator failures could not be tested: ${html(error.message)}</p>`;
        });
      }
    } catch (error) {
      if (current === token) result.innerHTML = `<p class="settings-error" role="alert">The network journey could not be planned: ${html(error.message)}</p>`;
    } finally {
      if (current === token) result.removeAttribute('aria-busy');
    }
  }

  body.addEventListener('change', async event => {
    if (event.target.closest('#network-form')) exampleMode = false;
    if (event.target.id !== 'net-from') return;
    const station = event.target.value;
    body.querySelector('#net-entrance').disabled = true;
    try {
      await loadEntrances(station);
    } catch (error) {
      entrances = [];
      body.querySelector('#network-result').innerHTML = `<p class="settings-error" role="alert">Entrances could not be read: ${html(error.message)}</p>`;
    }
    body.querySelector('#net-entrance').innerHTML = options(entrances, '', station ? 'Choose an entrance' : 'Choose a station first');
    body.querySelector('#net-entrance').disabled = false;
  });
  body.addEventListener('submit', search);
  body.addEventListener('click', event => {
    if (event.target.closest('[data-compare-network]') && comparison) {
      const saved = comparison, button = event.target.closest('[data-compare-network]');
      button.disabled = true;
      const output = body.querySelector('#network-closure-comparison');
      output.textContent = 'Comparing the same origin and departure with mapped elevators open…';
      call('networkReach', { from: saved.entrance, at: saved.at, notices: [] }).then(open => {
        if (comparison !== saved || saved.current !== token) return;
        const before = new Map(open.rows.map(row => [row.station, row]));
        const lost = saved.rows.filter(row => row.status === 'UNREACHABLE' && before.get(row.station)?.reached);
        output.innerHTML = `<p><b>${lost.length} destinations</b> reachable from this entrance with mapped elevators open are not reachable under the selected closures within three hours and three trains${lost.length ? `: ${lost.map(row => html(row.name)).join(', ')}` : '.'}</p><p class="network-meta">One origin and departure, not all station pairs. Missing or unmapped data remains unknown.</p>`;
      }, error => { if (comparison === saved) output.textContent = `Comparison unavailable: ${error.message}`; }).finally(() => { if (comparison === saved) button.disabled = false; });
      return;
    }
    const open = event.target.closest('[data-open-station]');
    if (open) return openStation(open.dataset.openStation);
    const rehearse = event.target.closest('[data-rehearse]');
    if (rehearse) {
      const item = rehearsals[Number(rehearse.dataset.rehearse)];
      if (item) return openStation(item.station, item);
    }
    if (event.target.closest('[data-net-example]')) {
      const from = body.querySelector('#net-from');
      if (![...from.options].some(option => option.value === EXAMPLE.from)) return;
      from.value = EXAMPLE.from;
      loadEntrances(EXAMPLE.from).then(() => {
        body.querySelector('#net-entrance').innerHTML = options(entrances, EXAMPLE.entrance, 'Choose an entrance');
        body.querySelector('#net-to').value = EXAMPLE.to;
        body.querySelector('#net-departure').value = '2026-12-08T09:00';
        exampleMode = true;
        body.querySelector('#network-form').requestSubmit();
      }).catch(() => {});
      return;
    }
    const to = event.target.closest('[data-to-station]');
    if (to) {
      exampleMode = false;
      body.querySelector('#net-to').value = to.dataset.toStation;
      body.querySelector('#network-form').requestSubmit();
    }
  });

  return { open: () => render() };
}
