import { timeText } from './profile.js';
import { serviceClock } from './timetable.js';

export const html = value => String(value ?? '').replace(/[&<>"']/g, char => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
));

const duration = seconds => seconds == null ? 'No path' : timeText(seconds);
const railTime = seconds => `${serviceClock(seconds)} ET`;
const edgeAction = (edge, liftText) => edge.facility ? `Take ${liftText(edge.facility)}`
  : ({ 6: 'Enter fare gates', 7: 'Exit fare gates' })[edge.mode] || 'Follow the walkway';

export function directions(route, step, pointName, liftText) {
  if (!route?.edges.length) return '<p>No mapped steps for this option.</p>';
  return `<ol class="direction-list">${route.edges.map((edge, index) => `<li>
    <button type="button" data-step="${index}" aria-pressed="${edge.id === step}">
      <span class="direction-index">${index + 1}</span>
      <span><b>${html(edgeAction(edge, liftText))}</b><small>${html(pointName(edge.from))} → ${html(pointName(edge.to))}${edge.sign ? ` · Sign ${html(edge.sign)}` : ''}</small></span>
      <time>${duration(edge.seconds)}</time>
    </button>
  </li>`).join('')}</ol>`;
}

export function stationRouteDiagram({ title, route, origin, status, pointName, liftText, note = 'Schematic · GTFS has too few coordinates here for 3D' }) {
  const steps = [];
  for (const edge of route?.edges || []) {
    const previous = steps.at(-1);
    if (!edge.facility && edge.mode === 1 && previous?.mode === 1 && !previous.facility) {
      previous.to = edge.to;
      previous.seconds += edge.seconds;
    } else steps.push({ ...edge });
  }
  return `<div class="route-sheet">
    <header class="route-sheet-heading">
      <div><h2>${html(title)}</h2>${status ? `<p class="route-sheet-status">${html(status)}</p>` : ''}</div>
      ${route ? `<strong>${timeText(route.seconds)}</strong>` : ''}
    </header>
    ${route ? `<ol class="schematic-stops" aria-label="Route in travel order">
      <li class="schematic-endpoint"><span class="route-dot"></span><div><small>Start</small><b>${html(pointName(origin))}</b></div></li>
      ${steps.map(edge => `<li class="${edge.facility ? 'schematic-lift' : ''}">
        <span class="route-dot"></span><div><small>${html(edgeAction(edge, liftText))}</small>
          <b>${html(pointName(edge.to))}</b></div>
        <time>${timeText(edge.seconds)}</time></li>`).join('')}
    </ol>` : ''}
    <footer><span>${note}</span><button type="button" class="text-button" data-view="options">View recovery →</button></footer>
  </div>`;
}

export function frontierChart(rows, selected, label) {
  const left = 90, right = 490, top = 30, bottom = 220;
  const maxX = Math.max(...rows.map(row => row.extra));
  const reachable = rows.filter(row => row.worst != null);
  const maxY = Math.max(...reachable.map(row => row.worst), 1);
  const minY = reachable.length ? Math.max(0, Math.min(...reachable.map(row => row.worst)) - Math.max(5, maxY * .08)) : 0;
  const ceiling = maxY + Math.max(5, (maxY - minY) * .12);
  const finiteTop = rows.some(row => row.worst == null) ? top + 46 : top;
  const ordinate = value => bottom - (bottom - finiteTop) * (value - minY) / (ceiling - minY);
  const positions = rows.map(row => ({
    x: left + 12 + (right - left - 24) * row.extra / (maxX || 1),
    y: row.worst == null ? top : ordinate(row.worst)
  }));
  const line = positions.slice(1).map(({ x, y }, i) => `H ${x} V ${y}`).join(' ');
  const ticks = reachable.length ? [...new Set([minY, (minY + maxY) / 2, maxY].map(Math.round))] : [];
  return `<figure class="frontier-chart" aria-label="Route trade-off by added normal time and worst-case travel time">
    <svg viewBox="0 0 520 264" preserveAspectRatio="none" aria-hidden="true">
      ${ticks.map(value => `<path class="chart-gridline" d="M${left} ${ordinate(value)}H${right}"/>`).join('')}
      ${finiteTop !== top ? `<path class="chart-gridline disconnected" d="M${left} ${top}H${right}"/>` : ''}
      <path class="chart-axis" d="M${left} 18V${bottom}H${right}"/>
      <path class="frontier-line" d="M${positions[0].x} ${positions[0].y} ${line}"/>
    </svg>
    ${ticks.map(value => `<span class="chart-tick chart-y" style="--label-y:${100 * ordinate(value) / 264}%">${duration(value)}</span>`).join('')}
    ${finiteTop !== top ? `<span class="chart-tick chart-y" style="--label-y:${100 * top / 264}%">No path</span>` : ''}
    <span class="chart-tick chart-x first-tick">+0s</span>
    ${maxX ? `<span class="chart-tick chart-x last-tick">+${duration(maxX)}</span>` : ''}
    <figcaption class="chart-tick chart-caption">Added normal travel time</figcaption>
    ${positions.map(({ x, y }, index) => `<button type="button" class="frontier-point" data-risk="${index}" aria-pressed="${selected === index}"
      aria-label="${html(label(rows[index]))}, +${duration(rows[index].extra)}, worst case ${duration(rows[index].worst)}"
      style="--plot-x:${100 * x / 520}%;--plot-y:${100 * y / 264}%"><small>${html(label(rows[index]))}</small></button>`).join('')}
  </figure>`;
}

export function relationRows(links, pointName, liftText, { selectable = false, selected } = {}) {
  return `<div class="relation-rows">${links.map(link => `<div class="relation-row">
    <span class="relation-node">${html(pointName(link.from))}</span><span class="relation-arrow" title="DEPARTS">→</span>
    ${selectable
      ? `<button type="button" class="relation-node pathway" data-dependency-leg="${html(link.leg)}" aria-pressed="${selected === link.leg}">${html(link.label || link.leg)}</button>`
      : `<span class="relation-node pathway">${html(link.leg)}</span>`}
    <span class="relation-arrow" title="ARRIVES">→</span><span class="relation-node">${html(pointName(link.to))}</span>
    ${link.facility ? `<small class="relation-lift">NEEDS <b>${html(liftText(link.facility))}</b></small>` : ''}
  </div>`).join('')}</div>`;
}

function changeText(origins, destinations, state, closed, toExit) {
  let changes = 0;
  origins.forEach((_, row) => destinations.forEach((__, column) => { if (/lost|restored/.test(state(row, column))) changes++; }));
  const scope = toExit ? 'platform → exit' : 'entrance → platform';
  if (!changes) return `no ${scope} connection changes`;
  return `${changes} ${scope} ${changes === 1 ? 'connection' : 'connections'} ${closed ? 'restored' : 'lost'}`;
}

export function connectivityMatrix(connectivity, lift, direction, pointName, liftText, scopeSummary) {
  const heading = '<h3 id="connectivity-title">Station connectivity</h3>';
  if (!connectivity) return `<section class="connectivity-section">${heading}<p>This station needs mapped entrances and platforms for a connectivity matrix.</p>${scopeSummary}</section>`;

  const toExit = direction === 'toExit';
  const origins = toExit ? connectivity.platforms : connectivity.entrances;
  const destinations = toExit ? connectivity.entrances : connectivity.platforms;
  const current = connectivity.current[direction];
  const changed = lift?.connectivity[direction] || current;
  const states = {
    connected: { symbol: '✓', label: 'Connected' },
    lost: { symbol: '×', label: 'Lost if closed' },
    restored: { symbol: '+', label: 'Restored if reopened' },
    unavailable: { symbol: '—', label: 'Unavailable' }
  };
  const state = (row, column) => {
    const before = current[row][column] === '1';
    const after = changed[row][column] === '1';
    if (before) return after ? 'connected' : 'lost';
    return after ? 'restored' : 'unavailable';
  };
  return `<section class="connectivity-section" aria-labelledby="connectivity-title">
    <div class="matrix-head">${heading}
      <div class="matrix-directions" role="group" aria-label="Travel direction">
        <button type="button" data-matrix-direction="toPlatform" aria-pressed="${!toExit}">Entrance → Platform</button>
        <button type="button" data-matrix-direction="toExit" aria-pressed="${toExit}">Platform → Exit</button>
      </div>
    </div>
    <p>${lift ? `If ${html(liftText(lift.id))} ${lift.closed ? 'reopens' : 'closes'}: ${changeText(origins, destinations, state, lift.closed, toExit)}` : 'Under current conditions'}</p>
    ${scopeSummary}
    <div class="matrix-key">
      <ul class="matrix-legend">${Object.entries(states).map(([key, status]) => `<li><span class="matrix-${key}" aria-hidden="true">${status.symbol}</span>${status.label}</li>`).join('')}</ul>
      <span id="matrix-overflow" hidden>Scroll to see all ${destinations.length} ${toExit ? 'exits' : 'platforms'}</span>
    </div>
    <div class="connectivity-scroll" data-direction="${direction}" tabindex="0" role="region" aria-label="${toExit ? 'Platform to exit matrix' : 'Entrance to platform matrix'}">
      <table class="connectivity-matrix">
        <thead><tr><th scope="col">${toExit ? 'Platform' : 'Entrance'}</th>${destinations.map(id => `<th scope="col">${html(pointName(id))}</th>`).join('')}</tr></thead>
        <tbody>${origins.map((origin, row) => `<tr><th scope="row">${html(pointName(origin))}</th>
          ${destinations.map((destination, column) => {
            const key = state(row, column);
            const status = states[key];
            return `<td class="matrix-${key}" title="${html(`${pointName(origin)} → ${pointName(destination)} · ${status.label}`)}">
              <span aria-hidden="true">${status.symbol}</span><span class="sr-only">${status.label}</span></td>`;
          }).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>
  </section>`;
}

export function railDiagram(path, pointName) {
  const rides = path.edges.filter(edge => edge.type === 'ride');
  const first = rides[0], last = rides.at(-1), second = rides[1];
  const transfer = second && Math.max(0, second.start - first.end);
  const tail = path.edges.slice(path.edges.indexOf(last) + 1);
  const exitLifts = [...new Set(tail.map(edge => edge.facility).filter(Boolean))];
  const returns = Boolean(second && first.fromPoint.stationName === last.toPoint.stationName);
  const exit = exitLifts.length ? `Exit via ${exitLifts.map(id => `#${id}`).join(' and ')}` : 'Arrival';
  return `<div class="rail-map directional-map ${returns ? 'turnback' : second ? 'two-rides' : 'one-ride'}" aria-label="Scheduled station sequence">
    <p class="rail-station-start"><b>${html(first.fromPoint.stationName)}</b><small>${returns ? 'Step-free exit blocked' : html(first.fromPoint.name)}</small></p>
    <div class="rail-segment rail-out"><small>${returns ? 'Outbound · ' : ''}${html(first.route)} toward ${html(first.headsign)}</small><i aria-hidden="true"></i><time>${railTime(first.start)} → ${railTime(first.end)}</time></div>
    <p class="rail-station-turn"><b>${html(first.toPoint.stationName)}</b><small>${second ? `${returns ? 'Change direction' : 'Change trains'} · ${duration(transfer)} between trains` : html(first.toPoint.name)}</small></p>
    ${second ? `<div class="rail-segment rail-back"><small>${returns ? 'Return · ' : ''}${html(second.route)} toward ${html(second.headsign)}</small><i aria-hidden="true"></i><time>${railTime(second.start)} → ${railTime(second.end)}</time></div>` : ''}
    <p class="rail-station-end"><b>${html(last.toPoint.stationName)}</b><small>${html(exit)} · ${html(pointName(path.end))} · ${railTime(path.arrival)}</small></p>
  </div>`;
}
