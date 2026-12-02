import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const color = {
  fast: 0xd5d6e7, plan: 0xaf98ff, recovery: 0xffaf69, blocked: 0xa68ac9,
  glass: 0x32264e, edges: 0x8573b5, guide: 0x9888b9, closed: 0xffa669
};
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

function routeSeries(result, origin, failure) {
  return [
    result?.fastest && { route: result.fastest, from: origin, type: 'fast' },
    result?.recommended && { route: result.recommended, from: origin, type: 'plan' },
    !result?.fastest && result?.baseline && { route: result.baseline, from: origin, type: 'blocked' },
    failure?.recovery && { route: failure.recovery, from: failure.before, type: 'recovery' }
  ].filter(Boolean);
}

function bounds(positions) {
  return new THREE.Box3().setFromPoints(positions);
}

function positionMap(station, series) {
  const mustShow = new Set(series.flatMap(({ route, from }) => [from, ...route.edges.map(edge => edge.to)]));
  const relevant = station.points.filter(point => mustShow.has(point.id));
  const withCoordinates = point => Number.isFinite(point?.lat) && Number.isFinite(point?.lon);
  const anchors = relevant.filter(withCoordinates);
  if (anchors.length < 2) return null;
  const knownFloors = new Set(relevant.filter(p => p.floor != null).map(p => p.floor));
  const lat = anchors.reduce((sum, point) => sum + point.lat, 0) / anchors.length;
  const lon = anchors.reduce((sum, point) => sum + point.lon, 0) / anchors.length;
  const lngScale = Math.cos(lat * Math.PI / 180) * 111320;
  const relative = p => new THREE.Vector3((p.lon - lon) * lngScale, 0, (lat - p.lat) * 111320);
  const relativeAnchors = anchors.map(relative);
  const footprint = bounds(relativeAnchors).getSize(new THREE.Vector3());
  const xx = relativeAnchors.reduce((sum, p) => sum + p.x * p.x, 0);
  const zz = relativeAnchors.reduce((sum, p) => sum + p.z * p.z, 0);
  const xz = relativeAnchors.reduce((sum, p) => sum + p.x * p.z, 0);
  const bearing = .5 * Math.atan2(2 * xz, xx - zz);
  const floorHeight = THREE.MathUtils.clamp(Math.max(footprint.x, footprint.z) * .14, 6, 24);
  const grip = THREE.MathUtils.clamp(Math.max(footprint.x, footprint.z) * .003, .35, .8);
  const assumed = new Map();
  const input = new Map(station.points.map(point => [point.id, point]));
  for (const { route, from } of series) {
    const ids = [from, ...route.edges.map(edge => edge.to)];
    for (const [index, id] of ids.entries()) {
      if (input.get(id)?.floor != null) continue;
      const previous = ids.slice(0, index).reverse().map(key => input.get(key)?.floor).find(floor => floor != null);
      const next = ids.slice(index + 1).map(key => input.get(key)?.floor).find(floor => floor != null);
      if (previous != null && previous === next) assumed.set(id, previous);
    }
  }
  if (relevant.some(point => !withCoordinates(point) || (point.floor == null && !assumed.has(point.id)))) return null;
  const positions = new Map();
  const origin = Math.min(0, ...knownFloors) * floorHeight;
  for (const point of station.points) {
    if (!withCoordinates(point)) continue;
    const floor = point.floor ?? assumed.get(point.id);
    if (floor == null || !knownFloors.has(floor)) continue;
    const p = relative(point);
    p.y = floor * floorHeight - origin;
    positions.set(point.id, { p, floor, point });
  }
  return { positions, relevant: new Set(relevant.map(point => point.id)), floorHeight, grip, bearing };
}

function segment(parent, start, end, radius, material) {
  const vector = new THREE.Vector3().subVectors(end, start);
  const length = vector.length();
  if (length < 0.05) return;
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 9), material);
  mesh.position.copy(start).addScaledVector(vector, .5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vector.normalize());
  parent.add(mesh);
}

function dot(parent, position, radius, material) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 13, 9), material);
  mesh.position.copy(position);
  parent.add(mesh);
  return mesh;
}

function dispose(group) {
  const materials = new Set();
  group.traverse(item => {
    item.geometry?.dispose();
    if (item.material) materials.add(item.material);
  });
  for (const material of materials) material.dispose();
}

function liftShaft(group, a, b, size, selected) {
  const min = Math.min(a.y, b.y), max = Math.max(a.y, b.y);
  const middle = new THREE.Vector3().lerpVectors(a, b, .5);
  const geometry = new THREE.BoxGeometry(size, Math.max(size, max - min), size);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color: selected ? color.closed : color.plan, transparent: true, opacity: selected ? .31 : .12, depthWrite: false
  }));
  mesh.position.copy(middle);
  group.add(mesh);
  const frame = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({
    color: selected ? color.closed : color.edges, transparent: true, opacity: selected ? .96 : .64
  }));
  frame.position.copy(middle);
  group.add(frame);
  return middle;
}

export class StationScene {
  constructor(stage, pins) {
    this.stage = stage;
    this.pins = pins;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 5000);
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('aria-label', 'Station pathway model. Use arrow keys to rotate.');
    stage.append(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enablePan = false;
    this.controls.minZoom = .62;
    this.controls.maxZoom = 3.2;
    this.controls.minPolarAngle = 0.32;
    this.controls.maxPolarAngle = Math.PI / 2 - .06;
    this.controls.addEventListener('change', () => this.draw());
    this.scene.add(new THREE.HemisphereLight(0xfff5ff, 0x201642, 2.05));
    const lamp = new THREE.DirectionalLight(0xbcb5ff, 2.1);
    lamp.position.set(-70, 140, 110);
    this.scene.add(lamp);
    this.anchorNodes = [];
    new ResizeObserver(() => this.resize()).observe(stage);
    this.renderer.domElement.addEventListener('keydown', event => {
      const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const step = directions[event.key];
      if (!step) return;
      event.preventDefault();
      const shift = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
      shift.theta += step[0] * .14;
      shift.phi = THREE.MathUtils.clamp(shift.phi + step[1] * .10, this.controls.minPolarAngle, this.controls.maxPolarAngle);
      this.camera.position.setFromSpherical(shift).add(this.controls.target);
      this.controls.update();
    });
  }

  marker(position, title, options = {}) {
    const element = document.createElement(options.action ? 'button' : 'span');
    element.className = `model-marker ${options.className || ''}`;
    element.textContent = title;
    if (options.action) {
      element.type = 'button';
      element.title = options.label;
      element.setAttribute('aria-label', options.label);
      element.onclick = options.action;
    } else element.setAttribute('aria-hidden', 'true');
    this.pins.append(element);
    this.anchorNodes.push({ position, element });
    return element;
  }

  update(station, result, origin, failure, opts) {
    const series = routeSeries(result, origin, failure);
    const data = series.length && positionMap(station, series);
    this.stopTrace();
    if (this.group) {
      this.scene.remove(this.group);
      dispose(this.group);
      this.group = null;
    }
    this.pins.replaceChildren();
    this.anchorNodes = [];
    this.traceData = null;
    if (!data) { this.draw(); return false; }
    const { positions, relevant, floorHeight, grip, bearing } = data;
    const model = new THREE.Group();
    this.group = model;
    this.scene.add(model);
    const levels = new Map();
    for (const id of relevant) {
      const item = positions.get(id);
      if (!item) continue;
      if (!levels.has(item.floor)) levels.set(item.floor, []);
      levels.get(item.floor).push(item);
    }
    const fitPoints = [];
    const plateMaterial = new THREE.MeshStandardMaterial({ color: color.glass, metalness: .17, roughness: .76, transparent: true, opacity: .72, depthWrite: false });
    const plateEdge = new THREE.LineBasicMaterial({ color: color.edges, transparent: true, opacity: .60 });
    const routeShapes = new Map(series.map(({ type }) => [type, new THREE.MeshBasicMaterial({
      color: color[type], transparent: type === 'blocked', opacity: type === 'blocked' ? .53 : 1
    })]));
    for (const [floor, items] of levels) {
      const box = bounds(items.map(item => item.p));
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const width = Math.max(size.x + floorHeight * 1.25, floorHeight * 1.9);
      const length = Math.max(size.z + floorHeight * .9, floorHeight * 1.5);
      const geometry = new THREE.BoxGeometry(width, Math.max(1.15, floorHeight * .11), length);
      const plate = new THREE.Mesh(geometry, plateMaterial);
      plate.position.copy(center).add(new THREE.Vector3(0, -1.35, 0));
      model.add(plate);
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), plateEdge);
      edge.position.copy(plate.position);
      model.add(edge);
      const labels = items.map(item => item.point.level).filter(level => level !== 'Level unspecified');
      const label = floor === 0 ? 'L0' : `L${floor > 0 ? '+' : ''}${floor}`;
      const title = (labels[0] || label).replace('Commuter Rail platform', 'Street / platforms');
      this.marker(new THREE.Vector3(center.x - width * .46, center.y - .2, center.z + length * .47), title, { className: 'level-marker' });
      fitPoints.push(...[-1, 1].flatMap(x => [-1, 1].map(z => new THREE.Vector3(center.x + x * width / 2, center.y, center.z + z * length / 2))));
    }
    const lines = [];
    const sceneBounds = bounds(fitPoints);
    for (const edge of station.edges) {
      const a = positions.get(edge.from), b = positions.get(edge.to);
      if (a && b && a.floor === b.floor && sceneBounds.containsPoint(a.p) && sceneBounds.containsPoint(b.p)) lines.push(a.p, b.p);
    }
    if (lines.length) model.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines),
      new THREE.LineBasicMaterial({ color: color.guide, transparent: true, opacity: .30 })));
    const offsets = { fast: .42, plan: 1.62, recovery: 2.3, blocked: .55 };
    for (const { route, from, type } of series) {
      const material = routeShapes.get(type);
      const radius = (type === 'plan' ? 1.60 : type === 'recovery' ? 1.4 : 1.02) * grip;
      const offset = new THREE.Vector3(0, offsets[type], 0);
      const trace = [];
      for (const edge of route.edges) {
        const a = positions.get(edge.from).p.clone().add(offset);
        const b = positions.get(edge.to).p.clone().add(offset);
        segment(model, a, b, radius, material);
        dot(model, a, radius * 1.08, material);
        trace.push({ a, b, seconds: edge.seconds });
        if (type === 'fast' && edge.facility) {
          const selected = failure?.edge === edge.id;
          const pin = liftShaft(model, a, b, Math.max(2.1, floorHeight * .26), selected);
          const title = /^\d+$/.test(edge.facility) ? `#${edge.facility}` : '↕';
          this.marker(pin, title, { className: `shaft-marker ${selected ? 'selected' : ''}`,
            label: `Test ${opts.liftText(edge.facility)}`, action: () => opts.onFailure(edge.id) });
        }
      }
      const initial = positions.get(from).p.clone().add(offset);
      const goal = positions.get(route.end).p.clone().add(offset);
      const markerSize = grip * 2.7;
      dot(model, initial, markerSize, material);
      dot(model, goal, markerSize, material);
      if ((type === 'plan' || !result.recommended) && type !== 'recovery') {
        this.marker(initial, 'Start', { className: 'route-marker start-marker' });
        this.marker(goal, opts.destination, { className: 'route-marker end-marker' });
      }
      if (trace.length && (type === 'recovery' || type === 'plan' || !this.traceData)) {
        this.traceData = { trace, seconds: route.seconds, start: initial, goal, radius: markerSize * 1.2 };
      }
    }
    if (failure) {
      const p = positions.get(failure.before)?.p;
      if (p) this.marker(p.clone().add(new THREE.Vector3(0, 1.2, 0)), 'Outage landing', { className: 'route-marker outage-marker' });
    }
    this.frame = sceneBounds;
    this.framePoints = fitPoints;
    const main = series.find(item => item.type === 'plan') || series[0];
    const delta = positions.get(main.route.end).p.clone().sub(positions.get(main.from).p);
    const view = bearing - Math.PI / 2 + .24;
    const screenRight = new THREE.Vector3(Math.sin(view), 0, -Math.cos(view));
    this.bearing = delta.dot(screenRight) < 0 ? bearing + Math.PI : bearing;
    this.resetView();
    return true;
  }

  resetView() {
    if (!this.frame) return;
    const center = this.frame.getCenter(new THREE.Vector3());
    const size = this.frame.getSize(new THREE.Vector3());
    this.base = Math.max(size.x, size.z, size.y * 2.1, 18);
    const angle = this.bearing - Math.PI / 2 + .24;
    this.camera.position.copy(center).add(new THREE.Vector3(Math.cos(angle), .49, Math.sin(angle)).multiplyScalar(this.base * 2.2));
    this.controls.target.copy(center);
    this.camera.zoom = 1;
    this.controls.update();
    this.camera.updateMatrixWorld();
    const projected = bounds(this.framePoints.map(point => point.clone().applyMatrix4(this.camera.matrixWorldInverse)));
    const pan = projected.getCenter(new THREE.Vector3());
    pan.z = 0;
    pan.applyQuaternion(this.camera.quaternion);
    this.camera.position.add(pan);
    this.controls.target.add(pan);
    this.controls.update();
    this.fitWidth = (projected.max.x - projected.min.x) / 2;
    this.fitHeight = (projected.max.y - projected.min.y) / 2;
    this.resize();
  }

  resize() {
    if (!this.stage.clientWidth || !this.stage.clientHeight || !this.base) return;
    const width = this.stage.clientWidth;
    const height = this.stage.clientHeight;
    const aspect = width / height;
    const extent = Math.max(this.fitHeight / .81, this.fitWidth / (aspect * .83), 4);
    this.camera.left = -extent * aspect;
    this.camera.right = extent * aspect;
    this.camera.top = extent;
    this.camera.bottom = -extent;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.draw();
  }

  draw() {
    if (!this.stage.clientWidth || !this.stage.clientHeight) return;
    this.renderer.render(this.scene, this.camera);
    const width = this.stage.clientWidth, height = this.stage.clientHeight;
    for (const { position, element } of this.anchorNodes) {
      const { x, y } = position.clone().project(this.camera);
      element.style.left = `${(x + 1) * width * .5}px`;
      element.style.top = `${(1 - y) * height * .5}px`;
      element.hidden = Math.abs(x) > 1 || Math.abs(y) > 1;
    }
  }

  stopTrace() {
    cancelAnimationFrame(this.traceFrame);
    if (this.runner) {
      this.group.remove(this.runner);
      dispose(this.runner);
      this.runner = null;
    }
    if (this.trail) {
      this.group.remove(this.trail);
      dispose(this.trail);
      this.trail = null;
    }
  }

  traceRoute() {
    if (!this.traceData) return;
    this.stopTrace();
    const { trace, seconds, start, goal, radius } = this.traceData;
    this.runner = dot(this.group, start, radius, new THREE.MeshBasicMaterial({ color: 0xffffff }));
    if (reduced.matches) {
      this.runner.position.copy(goal);
      this.draw();
      return;
    }
    const length = THREE.MathUtils.clamp(seconds * 14, 2900, 9000);
    const attributes = new THREE.BufferAttribute(new Float32Array((trace.length + 1) * 3), 3);
    const trail = new THREE.BufferGeometry().setAttribute('position', attributes);
    trail.setDrawRange(0, 0);
    this.trail = new THREE.Line(trail, new THREE.LineBasicMaterial({ color: 0xf1e8ff, depthTest: false, transparent: true, opacity: .82 }));
    this.trail.frustumCulled = false;
    this.group.add(this.trail);
    const began = performance.now();
    const step = now => {
      const fraction = Math.min(1, Math.max(0, (now - began) / length));
      let elapsed = seconds * fraction;
      let edge = trace[0];
      let completed = 0;
      for (const item of trace) {
        edge = item;
        attributes.setXYZ(completed, item.a.x, item.a.y + .28, item.a.z);
        completed++;
        if (elapsed <= edge.seconds) break;
        elapsed -= edge.seconds;
      }
      this.runner.position.lerpVectors(edge.a, edge.b, Math.min(1, elapsed / edge.seconds));
      attributes.setXYZ(completed, this.runner.position.x, this.runner.position.y + .28, this.runner.position.z);
      attributes.needsUpdate = true;
      trail.setDrawRange(0, completed + 1);
      this.draw();
      if (fraction < 1) this.traceFrame = requestAnimationFrame(step);
    };
    this.traceFrame = requestAnimationFrame(step);
  }
}
