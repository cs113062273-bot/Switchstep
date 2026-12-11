export const timeText = seconds => seconds == null ? 'No path' :
  seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;

import { backupRoute, sharedRoute } from './routing.js';

const palette = { fast: '#a64b00', plan: '#007c59', recovery: '#bd5400', blocked: '#bc3029' };

function routePoints(route, start, pointMap, offset = 0) {
  const points = [{ t: offset, p: pointMap.get(start) }];
  let time = offset;
  for (const edge of route.edges) {
    time += edge.seconds;
    points.push({ t: time, p: pointMap.get(edge.to), edge });
  }
  for (const [index, item] of points.entries()) {
    item.floor = item.p.floor;
    if (item.p.floor != null) continue;
    const previous = points.slice(0, index).findLast(node => node.p.floor != null)?.p.floor;
    const next = points.slice(index + 1).find(node => node.p.floor != null)?.p.floor;
    if (previous != null && previous === next) item.floor = previous;
  }
  return points;
}

function levelTag(floor) {
  if (floor === 0) return 'STREET / L0';
  if (floor == null) return 'UNSPECIFIED';
  return floor > 0 ? `LEVEL +${floor}` : `LEVEL −${Math.abs(floor)}`;
}

export function drawProfile(canvas, result, station, origin, failure) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (width < 1 || height < 1 || !result) return [];
  const resolution = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * resolution);
  canvas.height = Math.round(height * resolution);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(resolution, 0, 0, resolution, 0, 0);

  const points = new Map(station.points.map(point => [point.id, point]));
  const series = [];
  const merged = sharedRoute(result, failure);
  const backup = backupRoute(result, failure);
  if (result.fastest && !merged) series.push({ id: 'fast', points: routePoints(result.fastest, origin, points) });
  if (backup) series.push({ id: 'plan', points: routePoints(backup, origin, points) });
  if (failure?.recovery) series.push({ id: 'recovery', points: routePoints(failure.recovery, failure.before, points, failure.prefix) });
  if (!result.fastest && result.baseline) series.push({ id: 'blocked', points: routePoints(result.baseline, origin, points) });
  if (!series.length) return [];
  const levels = Array.from(new Set(series.flatMap(series => series.points.map(node => node.floor))))
    .sort((a, b) => (b ?? -1000) - (a ?? -1000));
  const duration = Math.max(30, ...series.flatMap(series => series.points.map(node => node.t)));
  const ticks = duration > 1000 ? 180 : duration > 600 ? 120 : duration > 200 ? 60 : duration > 80 ? 30 : 15;
  const horizon = Math.ceil(duration / ticks) * ticks;
  const left = 97, right = width - 24, top = 29, bottom = height - 37;
  const y = (floor, offset = 0) => levels.length === 1
    ? (top + bottom) / 2 + offset : top + (bottom - top) * levels.indexOf(floor) / (levels.length - 1) + offset;
  const x = time => left + (right - left) * time / horizon;

  ctx.font = '600 12px ui-monospace, Consolas, monospace';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= horizon; i += ticks) {
    const position = x(i);
    ctx.strokeStyle = '#c2d1d3';
    ctx.beginPath();
    ctx.moveTo(position, 10);
    ctx.lineTo(position, height - 25);
    ctx.stroke();
    ctx.fillStyle = '#34535b';
    ctx.textAlign = 'center';
    ctx.fillText(i >= 60 ? (i % 60 ? timeText(i) : `${i / 60}m`) : `${i}s`, position, height - 12);
  }
  for (const floor of levels) {
    ctx.strokeStyle = '#a7bbbf';
    ctx.beginPath();
    ctx.moveTo(left - 7, y(floor));
    ctx.lineTo(right, y(floor));
    ctx.stroke();
    ctx.fillStyle = '#34535b';
    ctx.textAlign = 'left';
    ctx.fillText(levelTag(floor), 10, y(floor));
  }

  const pins = [];
  for (const line of series) {
    const delta = merged ? 0 : line.id === 'fast' && backup ? -5 : line.id === 'plan' && result.fastest ? 5 : 0;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = palette[line.id];
    ctx.setLineDash(line.id === 'plan' ? [] : [7, 5]);
    ctx.lineWidth = line.id === 'fast' || line.id === 'blocked' ? 2.5 : 3.8;
    ctx.beginPath();
    for (let i = 0; i < line.points.length; i++) {
      const vertex = line.points[i];
      const prev = line.points[i - 1];
      const py = y(vertex.floor, delta);
      if (!prev) ctx.moveTo(x(vertex.t), py);
      else if (prev.floor === vertex.floor) ctx.lineTo(x(vertex.t), py);
      else {
        const mx = (x(prev.t) + x(vertex.t)) / 2;
        ctx.lineTo(mx, y(prev.floor, delta));
        ctx.lineTo(mx, py);
        ctx.lineTo(x(vertex.t), py);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    for (const i of [0, line.points.length - 1]) {
      const vertex = line.points[i];
      ctx.fillStyle = '#fff';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(x(vertex.t), y(vertex.floor, delta), 4.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    for (const [i, vertex] of line.points.entries()) {
      if (!vertex.edge?.facility) continue;
      const prev = line.points[i - 1];
      const markerX = (x(prev.t) + x(vertex.t)) / 2;
      const markerY = (y(prev.floor, delta) + y(vertex.floor, delta)) / 2;
      ctx.save();
      ctx.translate(markerX, markerY);
      ctx.rotate(Math.PI / 4);
      ctx.strokeStyle = palette[line.id];
      ctx.fillStyle = line.id === 'fast' && failure?.edge === vertex.edge.id ? '#eeb877' : '#fefcff';
      ctx.lineWidth = 1.7;
      ctx.fillRect(-4.2, -4.2, 8.4, 8.4);
      ctx.strokeRect(-4.2, -4.2, 8.4, 8.4);
      ctx.restore();
      if (line.id === 'fast' || merged) pins.push({ x: markerX, y: markerY, edge: vertex.edge });
    }
  }
  if (failure) {
    ctx.beginPath();
    ctx.strokeStyle = palette.recovery;
    ctx.fillStyle = '#fff5e7';
    ctx.lineWidth = 2;
    const origin = series.find(line => line.id === 'fast')?.points.find(item => item.t === failure.prefix);
    if (origin) {
      ctx.arc(x(failure.prefix), y(origin.floor, backup ? -5 : 0), 5.3, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#963328'; ctx.textAlign = 'left';
      ctx.fillText(`Failure · ${timeText(failure.prefix)}`, Math.min(x(failure.prefix) + 8, right - 110), Math.max(top + 8, y(origin.floor) - 14));
    }
  }
  return pins;
}
