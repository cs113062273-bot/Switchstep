import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const color = {
  fast: 0xffb36e, plan: 0x68e6bc, recovery: 0xffb36e, blocked: 0xff977a,
  glass: 0x233b48, edges: 0x557e8e, guide: 0x80aab5, closed: 0xff736f
};

function routeSeries(result, origin, failure) {
  const recommendation = result?.recommended;
  const sameLift = recommendation?.attempts.find(item => item.facility === failure?.facility);
  const backup = sameLift ? {
    ...recommendation,
    edges: [...recommendation.edges.slice(0, recommendation.edges.findIndex(edge => edge.id === sameLift.edge)),
      ...(sameLift.recovery?.edges || [])],
    seconds: sameLift.seconds,
    end: sameLift.recovery?.end || sameLift.before
  } : recommendation;
  return [
    result?.fastest && { route: result.fastest, from: origin, type: 'fast' },
    backup && { route: backup, from: origin, type: 'plan' },
    !result?.fastest && result?.baseline && { route: result.baseline, from: origin, type: 'blocked' },
    failure?.recovery && { route: failure.recovery, from: failure.before, type: 'recovery' }
  ].filter(Boolean);
}

function bounds(positions) {
  return new THREE.Box3().setFromPoints(positions);
}

function positionMap(station, series, focus, exploded) {
  const mustShow = new Set(series.flatMap(({ route, from }) => [from, ...route.edges.map(edge => edge.to)]));
  if (focus) {
    for (const { from, to, facility } of station.edges) {
      if (facility === focus.id) { mustShow.add(from); mustShow.add(to); }
    }
    for (const id of focus.impact.endpoints) mustShow.add(id);
  }
  const relevant = station.points.filter(point => mustShow.has(point.id) || !series.length && point.accessible);

  const withCoordinates = point => Number.isFinite(point?.lat) && Number.isFinite(point?.lon);
  const anchors = relevant.filter(withCoordinates);
  if (anchors.length < 2) return null;
  const knownFloors = new Set(anchors.filter(p => p.floor != null).map(p => p.floor));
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
  if (!knownFloors.size) return null;
  const positions = new Map();
  const baseFloor = Math.min(...knownFloors);
  for (const point of station.points) {
    if (!withCoordinates(point)) continue;
    const floor = point.floor ?? assumed.get(point.id);
    if (floor == null || !knownFloors.has(floor)) continue;
    const p = relative(point);
    p.y = (floor - baseFloor) * floorHeight * (exploded ? 1.48 : .38);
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
    this.scene.add(new THREE.HemisphereLight(0xe9fbff, 0x102130, 2.1));
    const lamp = new THREE.DirectionalLight(0xd0efff, 1.9);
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
      element.setAttribute('aria-pressed', String(!!options.selected));
    } else element.setAttribute('aria-hidden', 'true');
    this.pins.append(element);
    this.anchorNodes.push({ position, element });
    return element;
  }

  update(station, result, origin, failure, opts) {
    const series = routeSeries(result, origin, failure);
    const data = positionMap(station, series, opts.focus, opts.exploded);
    if (this.group) {
      this.scene.remove(this.group);
      dispose(this.group);
      this.group = null;
    }
    this.pins.replaceChildren();
    this.anchorNodes = [];
    this.floors = [];
    this.replay = null;
    if (!data) { this.frame = null; this.draw(); return false; }
    const { positions, relevant, floorHeight, grip, bearing } = data;
    const model = this.group = new THREE.Group();
    this.scene.add(model);
    const levels = new Map();
    for (const id of relevant) {
      const item = positions.get(id);
      if (!item) continue;
      if (!levels.has(item.floor)) levels.set(item.floor, []);
      levels.get(item.floor).push(item);
    }
    const isFocused = floor => opts.focusedFloor === '' || String(floor) === opts.focusedFloor;
    const fitPoints = [];
    const focusedPoints = [];
    const plates = new Map();
    for (const [floor, items] of [...levels].sort(([a], [b]) => b - a)) {
      const box = bounds(items.map(item => item.p));
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const width = Math.max(size.x + floorHeight * 1.36, floorHeight * 2.2);
      const length = Math.max(size.z + floorHeight * 1.45, floorHeight * 1.8);
      const focused = isFocused(floor);
      const geometry = new THREE.BoxGeometry(width, Math.max(.9, floorHeight * .075), length);
      const plate = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        color: color.glass, metalness: .24, roughness: .8, transparent: true, opacity: focused ? .86 : .13, depthWrite: false
      }));
      plate.position.copy(center).add(new THREE.Vector3(0, -1.2, 0));
      model.add(plate);
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({
        color: color.edges, transparent: true, opacity: focused ? .85 : .2
      }));
      outline.position.copy(plate.position);
      model.add(outline);
      const lines = [];
      for (let x = 1; x < 9; x++) {
        const position = center.x + width * (x / 9 - .5);
        lines.push(new THREE.Vector3(position, center.y - .53, center.z - length / 2),
          new THREE.Vector3(position, center.y - .53, center.z + length / 2));
      }
      for (let z = 1; z < 6; z++) {
        const position = center.z + length * (z / 6 - .5);
        lines.push(new THREE.Vector3(center.x - width / 2, center.y - .53, position),
          new THREE.Vector3(center.x + width / 2, center.y - .53, position));
      }
      model.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines),
        new THREE.LineBasicMaterial({ color: color.guide, transparent: true, opacity: focused ? .18 : .04 })));
      const label = items.find(item => item.point.level !== 'Level unspecified')?.point.level || `L${floor}`;
      this.floors.push({ id: floor, title: label });
      if (focused) this.marker(new THREE.Vector3(center.x - width * .44, center.y, center.z + length * .46), label, { className: 'level-marker' });
      const corners = [-1, 1].flatMap(x => [-1, 1].map(z => new THREE.Vector3(center.x + x * width / 2, center.y, center.z + z * length / 2)));
      plates.set(floor, bounds(corners));
      fitPoints.push(...corners);
      if (focused) focusedPoints.push(...corners);
    }
    const routeLifts = new Set(series.flatMap(({ route }) => route.edges.map(edge => edge.facility).filter(Boolean)));
    const shafts = new Set();
    const dependencyMaterial = new THREE.MeshBasicMaterial({ color: 0xff8179 });
    const affected = new Set(opts.focus?.impact.endpoints || []);
    for (const edge of station.edges) {
      const a = positions.get(edge.from), b = positions.get(edge.to);
      if (!a || !b || (!isFocused(a.floor) && !isFocused(b.floor))) continue;
      const highlighted = opts.focus?.id === edge.facility;
      const visible = plates.get(a.floor)?.containsPoint(a.p) && plates.get(b.floor)?.containsPoint(b.p);
      if (highlighted) segment(model, a.p.clone().add(new THREE.Vector3(0, 2.65, 0)), b.p.clone().add(new THREE.Vector3(0, 2.65, 0)), grip * 1.55, dependencyMaterial);
      if (!edge.facility || shafts.has(edge.facility) || !visible) continue;
      shafts.add(edge.facility);
      const failed = opts.closed.includes(edge.facility);
      const prominent = routeLifts.has(edge.facility) || failed || highlighted;
      const pin = prominent ? liftShaft(model, a.p, b.p, Math.max(2.1, floorHeight * .25), failed || highlighted)
        : a.p.clone().lerp(b.p, .5);
      const lift = station.lifts.find(item => item.id === edge.facility);
      const title = /^\d+$/.test(edge.facility) ? `#${edge.facility}` : '↕';
      this.marker(pin, title, {
        className: `shaft-marker ${failed ? 'failed' : ''} ${highlighted ? 'selected' : ''} ${prominent ? '' : 'minor-shaft'}`,
        action: () => opts.onLift(edge.facility), selected: highlighted,
        label: `Inspect ${lift?.name || edge.facility}${failed ? ' · unavailable' : ''}`
      });
    }
    for (const id of affected) {
      const item = positions.get(id);
      if (!item || !isFocused(item.floor)) continue;
      this.marker(item.p.clone().add(new THREE.Vector3(0, 2.8, 0)), item.point.name,
        { className: 'route-marker dependency-marker' });
    }

    const objects = {};
    const traces = {};
    const interrupted = new THREE.MeshBasicMaterial({ color: color.fast, transparent: true, opacity: .32, depthWrite: false });
    const failedLeg = new THREE.MeshBasicMaterial({ color: color.closed });
    for (const { route, from, type } of series) {
      const group = new THREE.Group();
      objects[type] = group;
      model.add(group);
      const offset = new THREE.Vector3(0, { fast: .68, blocked: .66, plan: 1.55, recovery: 2.48 }[type], 0);
      const radius = grip * (type === 'plan' ? 1.55 : 1.1);
      const material = new THREE.MeshBasicMaterial({ color: color[type], transparent: true, opacity: 1 });
      const brokenMaterial = new THREE.MeshBasicMaterial({ color: color.closed, transparent: true, opacity: 1 });
      const trace = [];
      let pastFailure = false;
      for (const edge of route.edges) {
        const start = positions.get(edge.from), end = positions.get(edge.to);
        if (!start || !end) break;
        const a = start.p.clone().add(offset), b = end.p.clone().add(offset);
        trace.push({ a, b, seconds: edge.seconds, id: edge.id });
        if (!isFocused(start.floor) && !isFocused(end.floor)) continue;
        const dashed = type === 'fast' || type === 'blocked' || type === 'recovery';
        let paint = material;
        if (type === 'fast' && edge.id === failure?.edge) {
          pastFailure = true;
          paint = failedLeg;
        } else if (type === 'fast' && pastFailure) paint = interrupted;
        else if (type === 'blocked' && edge.closed) paint = brokenMaterial;
        if (!dashed) segment(group, a, b, radius, paint);
        else {
          const divisions = Math.min(16, Math.max(1, Math.ceil(a.distanceTo(b) / (grip * 9))));
          for (let n = 0; n < divisions; n++) {
            segment(group, a.clone().lerp(b, n / divisions), a.clone().lerp(b, (n + .56) / divisions), radius, paint);
          }
        }
      }
      traces[type] = trace;
      if (type === 'plan' || (!series.some(item => item.type === 'plan') && type !== 'recovery')) {
        for (const [id, className] of [[from, 'start'], [route.end, 'end']]) {
          const point = positions.get(id);
          if (!point || !isFocused(point.floor) || affected.has(id)) continue;
          const position = point.p.clone().add(offset);
          dot(group, position, grip * 2.35, material);
          const title = className === 'start' ? opts.origin || point.point.name : point.point.name;
          this.marker(position, title, { className: `route-marker ${className}-marker` });
        }
      }
    }
    if (failure) {
      const originRoute = traces.fast || [];
      const stop = originRoute.findIndex(edge => edge.id === failure.edge);
      const approach = stop < 0 ? originRoute : originRoute.slice(0, stop);
      const landing = positions.get(failure.before);
      if (landing && isFocused(landing.floor)) {
        const position = landing.p.clone().add(new THREE.Vector3(0, 1.2, 0));
        const marker = this.marker(position, '× Outage landing', { className: 'route-marker outage-marker' });
        const amber = dot(model, position, grip * 2.85, new THREE.MeshBasicMaterial({ color: color.fast }));
        const mint = dot(model, position, grip * 2.85, new THREE.MeshBasicMaterial({ color: color.plan }));
        this.replay = { objects, traces, approach, landing: position, marker, amber, mint, interrupted, failedLeg };
        amber.visible = mint.visible = false;
      }
    }
    this.framePoints = focusedPoints.length ? focusedPoints : fitPoints;
    this.frame = bounds(this.framePoints);
    this.bearing = bearing;
    this.resetView();
    return true;
  }

  resetReplay() {
    if (!this.replay) return;
    const { objects, marker, amber, mint, interrupted, failedLeg } = this.replay;
    for (const object of Object.values(objects)) object.visible = true;
    marker.classList.remove('before-outage', 'outage-now');
    amber.visible = mint.visible = false;
    interrupted.opacity = .32;
    failedLeg.color.setHex(color.closed);
    this.draw();
  }

  replayAt(phase, fraction) {
    if (!this.replay) return;
    if (phase === 'complete') { this.resetReplay(); return; }
    const { objects, traces, approach, landing, marker, amber, mint, interrupted, failedLeg } = this.replay;
    const before = phase === 'approach';
    const detour = phase === 'detour';
    if (objects.recovery) objects.recovery.visible = detour;
    if (objects.plan) objects.plan.visible = !before;
    marker.classList.toggle('before-outage', before);
    marker.classList.toggle('outage-now', phase === 'outage');
    interrupted.opacity = before ? 1 : .32;
    failedLeg.color.setHex(before ? color.fast : color.closed);
    amber.visible = true;
    mint.visible = !before;
    const position = (trace, fraction, runner, fallback) => {
      if (!trace?.length) { runner.position.copy(fallback); return; }
      let remaining = trace.reduce((sum, edge) => sum + edge.seconds, 0) * Math.max(0, Math.min(1, fraction));
      for (const edge of trace) {
        if (remaining <= edge.seconds) {
          runner.position.lerpVectors(edge.a, edge.b, remaining / Math.max(1, edge.seconds));
          return;
        }
        remaining -= edge.seconds;
      }
      runner.position.copy(trace.at(-1).b);
    };
    position(before ? approach : detour ? traces.recovery : [], fraction, amber, landing);
    if (!before) position(traces.plan, detour ? fraction : 0, mint, landing);
    this.draw();
  }

  stopTrace() {
    this.resetReplay();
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

}
