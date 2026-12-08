// "Across the network": a step-free journey from an entrance in one station to a
// street exit in another, and what a rider can reach step-free from that entrance
// in the next three hours. Both use the schedule and the closures in effect now.
import { html } from './analysis-ui.js';
import { timeText } from './profile.js';
import { serviceClock } from './timetable.js';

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
export function setupNetworkView({ call, stations, notices, openStation }) {
  const body = document.getElementById('network-body');
  const byId = () => new Map(stations().map(station => [station.id, station]));
  const nameOf = id => byId().get(id)?.name || id;
  let entrances = [];
  let token = 0;

  function options(rows, selected, placeholder) {
    return `${placeholder ? `<option value="">${html(placeholder)}</option>` : ''}${rows.map(row =>
      `<option value="${html(row.id)}"${row.id === selected ? ' selected' : ''}>${html(row.name)}</option>`).join('')}`;
  }

  function render(state = {}) {
    const list = [...stations()].sort((a, b) => a.name.localeCompare(b.name));
    body.innerHTML = `
      <p class="network-intro">Step-free journeys across the network on the schedule in effect now: rapid transit, light rail and the Silver Line, wheelchair-accessible trips only. A lift that is closed now is left out everywhere.</p>
      <form class="network-form" id="network-form" aria-label="Plan a step-free journey across the network">
        <label><span>From station</span><select id="net-from" required>${options(list, state.fromStation, 'Choose a station')}</select></label>
        <label><span>Entrance</span><select id="net-entrance" required>${options(entrances, state.entrance, state.fromStation ? 'Choose an entrance' : 'Choose a station first')}</select></label>
        <label><span>To station</span><select id="net-to" required>${options(list, state.toStation, 'Choose a station')}</select></label>
        <button class="button" type="submit">Find a step-free journey</button>
      </form>
      <div id="network-result" aria-live="polite" class="network-result">${state.html || ''}</div>`;
  }

  async function loadEntrances(station) {
    if (!station) { entrances = []; return; }
    entrances = (await call('networkEntrances', { station })).map(point => ({ id: point.id, name: point.name }));
  }

  function journeyHtml(result, from, toStation) {
    const { journey, closed, date } = result;
    const closedNote = closed.length ? `${closed.length} ${closed.length === 1 ? 'lift' : 'lifts'} closed now applied` : 'No lift closed now';
    if (!journey) {
      return `<section class="network-card" data-status="none">
        <h3>No step-free journey to ${html(nameOf(toStation))}</h3>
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
      <h3>${html(nameOf(from.station))} → ${html(nameOf(journey.to.station))}</h3>
      <p class="network-summary"><strong>${timeText(journey.seconds)}</strong> · leaves ${serviceClock(journey.departure)}, arrives ${serviceClock(journey.arrival)} · ${journey.rides} ${journey.rides === 1 ? 'train' : 'trains'}</p>
      ${turns.length ? `<p class="network-turn" role="note">Includes a turnback on the ${html(turns[0].route)}: MBTA's pathways give no step-free walk between the platforms at ${html(turns[0].station)}, so the route rides out one stop and back.</p>` : ''}
      <ol class="network-legs">${legs}</ol>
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
      <ol class="network-reach">${rows.map(row => `<li data-reached="${row.reached}">
        <button type="button" class="text-button" data-to-station="${html(row.station)}"><span>${html(row.name)}</span></button>
        <small>${row.reached ? `${timeText(row.seconds)} · ${row.rides} ${row.rides === 1 ? 'train' : 'trains'} · arrive ${serviceClock(row.arrival)}` : 'no step-free route'}</small></li>`).join('')}</ol>
      <p class="network-meta">${closed.length} ${closed.length === 1 ? 'lift' : 'lifts'} closed now applied · Choose a station to plan the journey to it</p></section>`;
  }

  async function search(event) {
    event.preventDefault();
    const fromStation = body.querySelector('#net-from').value;
    const entrance = body.querySelector('#net-entrance').value;
    const toStation = body.querySelector('#net-to').value;
    if (!fromStation || !entrance || !toStation) return;
    const from = { ...(entrances.find(point => point.id === entrance) || { id: entrance, name: entrance }), station: fromStation };
    const current = ++token;
    const result = body.querySelector('#network-result');
    result.setAttribute('aria-busy', 'true');
    result.innerHTML = '<p class="network-meta" role="status">Planning across the network…</p>';
    try {
      const status = await notices();
      const at = Math.floor(Date.now() / 1000);
      const [journey, reach] = await Promise.all([
        call('networkJourney', { from: entrance, station: toStation, at, notices: status }),
        call('networkReach', { from: entrance, at, notices: status })
      ]);
      if (current !== token) return;
      result.innerHTML = journeyHtml(journey, from, toStation) + reachHtml(reach, from);
    } catch (error) {
      if (current === token) result.innerHTML = `<p class="settings-error" role="alert">The network journey could not be planned: ${html(error.message)}</p>`;
    } finally {
      if (current === token) result.removeAttribute('aria-busy');
    }
  }

  body.addEventListener('change', async event => {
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
    const open = event.target.closest('[data-open-station]');
    if (open) return openStation(open.dataset.openStation);
    const to = event.target.closest('[data-to-station]');
    if (to) {
      body.querySelector('#net-to').value = to.dataset.toStation;
      body.querySelector('#network-form').requestSubmit();
    }
  });

  return { open: () => render() };
}
