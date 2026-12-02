import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { glazedShaft, pointFinish, stationDeck, stationTextures } from './station-materials.js';
import { replayTrace } from './replay-trace.js';
import { buildGroundStation, buildUpperStation } from './station-architecture.js';

const color = {
  fast: 0xffb36e, plan: 0x68e6bc, recovery: 0xffb36e, blocked: 0xff977a,
  closed: 0xff736f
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

function platformInset(items, center, width, depth, floorHeight) {
  const area = bounds(items.map(({ p }) => p));
  const areaCenter = area.getCenter(new THREE.Vector3()).sub(center);
  const size = area.getSize(new THREE.Vector3());
  const insetWidth = Math.min(width - 2, Math.max(size.x + floorHeight * .8, floorHeight * 1.9));
  const insetDepth = Math.min(depth - 2, Math.max(size.z + floorHeight * .8, floorHeight * 2.7));
  const marginX = (width - insetWidth) / 2 - 1;
  const marginZ = (depth - insetDepth) / 2 - 1;
  return { x: THREE.MathUtils.clamp(areaCenter.x, -marginX, marginX), z: THREE.MathUtils.clamp(areaCenter.z, -marginZ, marginZ),
    width: insetWidth, depth: insetDepth };
}

function positionMap(station, series, focus, exploded, highlightedLeg, reference) {
  const mustShow = new Set(series.flatMap(({ route, from }) => [from, ...route.edges.map(edge => edge.to)]));
  if (highlightedLeg) {
    mustShow.add(highlightedLeg.from);
    mustShow.add(highlightedLeg.to);
  }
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
  const lat = reference?.lat ?? anchors.reduce((sum, point) => sum + point.lat, 0) / anchors.length;
  const lon = reference?.lon ?? anchors.reduce((sum, point) => sum + point.lon, 0) / anchors.length;
  const lngScale = Math.cos(lat * Math.PI / 180) * 111320;
  const relative = p => new THREE.Vector3((p.lon - lon) * lngScale, 0, (lat - p.lat) * 111320);
  const relativeAnchors = anchors.map(relative);
  const footprint = bounds(relativeAnchors).getSize(new THREE.Vector3());
  const centered = reference ? [] : relativeAnchors;
  const xx = centered.reduce((sum, p) => sum + p.x * p.x, 0);
  const zz = centered.reduce((sum, p) => sum + p.z * p.z, 0);
  const xz = centered.reduce((sum, p) => sum + p.x * p.z, 0);
  const bearing = reference?.bearing ?? .5 * Math.atan2(2 * xz, xx - zz);
  const floorHeight = reference?.floorHeight ?? THREE.MathUtils.clamp(Math.max(footprint.x, footprint.z) * .14, 6, 24);
  const grip = reference?.grip ?? THREE.MathUtils.clamp(Math.max(footprint.x, footprint.z) * .003, .35, .8);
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
  const baseFloor = reference?.baseFloor ?? Math.min(...knownFloors);
  for (const point of station.points) {
    if (!withCoordinates(point)) continue;
    const floor = point.floor ?? assumed.get(point.id);
    if (floor == null || !knownFloors.has(floor)) continue;
    const p = relative(point);
    p.y = (floor - baseFloor) * floorHeight * (exploded ? station.id === 'place-sstat' ? .96 : 1.48 : .38);
    positions.set(point.id, { p, floor, point });
  }
  return {
    positions, relevant: new Set(relevant.map(point => point.id)),
    reference: { lat, lon, baseFloor, floorHeight, grip, bearing }
  };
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
  const geometries = new Set();
  const materials = new Set();
  group.traverse(item => {
    const { geometry, material } = item;
    if (item.isInstancedMesh) item.dispose();
    if (geometry) geometries.add(geometry);
    if (Array.isArray(material)) material.forEach(item => materials.add(item));
    else if (material) materials.add(material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

export class StationScene {
  constructor(stage, pins) {
    this.stage = stage;
    this.pins = pins;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 5000);
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.textures = stationTextures(this.renderer);
    const room = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(room, .09).texture;
    this.scene.environmentIntensity = .39;
    room.dispose();
    pmrem.dispose();
    this.renderer.domElement.tabIndex = 0;
    stage.append(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.minZoom = .35;
    this.controls.maxZoom = 3.2;
    this.controls.zoomToCursor = true;
    this.controls.minPolarAngle = 0.32;
    this.controls.maxPolarAngle = Math.PI / 2 - .06;
    this.controls.addEventListener('change', () => this.draw());
    this.controls.addEventListener('start', () => this.cancelFocus());
    this.setPanMode(false);
    this.scene.add(new THREE.HemisphereLight(0xe5f1f7, 0x283c48, 1.45));
    const key = this.keyLight = new THREE.DirectionalLight(0xfff3df, 1.35);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.autoUpdate = false;
    key.shadow.normalBias = .3;
    key.shadow.bias = -.0003;
    const fill = new THREE.DirectionalLight(0x9cc6df, .82);
    fill.position.set(90, 45, -120);
    this.scene.add(key, key.target, fill);
    this.anchorNodes = [];
    new ResizeObserver(() => this.resize()).observe(stage);
    this.renderer.domElement.addEventListener('keydown', event => {
      const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const step = directions[event.key];
      if (!step) return;
      event.preventDefault();
      this.cancelFocus();
      if (this.panMode || event.shiftKey) {
        const viewHeight = (this.camera.top - this.camera.bottom) / this.camera.zoom;
        const distance = 30 * viewHeight / Math.max(1, stage.clientHeight);
        const shift = new THREE.Vector3(-step[0], step[1], 0).applyQuaternion(this.camera.quaternion).multiplyScalar(distance);
        this.camera.position.add(shift);
        this.controls.target.add(shift);
        this.controls.update();
        return;
      }
      const shift = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
      shift.theta += step[0] * .14;
      shift.phi = THREE.MathUtils.clamp(shift.phi + step[1] * .10, this.controls.minPolarAngle, this.controls.maxPolarAngle);
      this.camera.position.setFromSpherical(shift).add(this.controls.target);
      this.controls.update();
    });
  }

  setPanMode(enabled) {
    this.panMode = enabled;
    this.controls.mouseButtons.LEFT = enabled ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    this.controls.touches.ONE = enabled ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    const canvas = this.renderer.domElement;
    canvas.dataset.navigation = enabled ? 'pan' : 'orbit';
    canvas.setAttribute('aria-label', enabled ? 'Station pathway model. Use arrow keys to pan or scroll to zoom.'
      : 'Station pathway model. Use arrow keys to rotate, Shift and arrow keys to pan, or scroll to zoom.');
  }

  marker(position, title, options = {}) {
    const element = document.createElement(options.action ? 'button' : 'span');
    element.className = `model-marker ${options.className || ''}`;
    element.textContent = title;
    if (options.finish) element.dataset.finish = options.finish;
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

  clear() {
    this.cancelFocus();
    this.selectionCenter = null;
    if (this.group) {
      this.scene.remove(this.group);
      dispose(this.group);
      this.group = null;
    }
    this.pins.replaceChildren();
    delete this.stage.dataset.architecture;
    this.anchorNodes = [];
    this.floors = [];
    this.replay = null;
    this.frame = null;
  }

  update(station, result, origin, failure, opts) {
    const series = opts.preview ? [opts.preview] : routeSeries(result, origin, failure);
    const highlighted = opts.highlightedLeg && station.edges.find(edge => edge.id === opts.highlightedLeg);
    const data = positionMap(station, series, opts.focus, opts.exploded, highlighted, opts.camera?.reference);
    this.compact = opts.compact;
    this.stage.removeAttribute('data-selected-leg');
    this.clear();
    if (!data) { this.draw(); return false; }
    const { positions, relevant, reference } = data;
    const { floorHeight, grip, bearing } = this.reference = reference;
    const pathAvailable = ({ from, to }) => {
      const start = positions.get(from)?.p;
      const end = positions.get(to)?.p;
      return Boolean(start && end && start.distanceToSquared(end) >= .0025);
    };
    const focusEdges = opts.focus ? station.edges.filter(edge => edge.facility === opts.focus.id) : [];
    if (series.length && !series.some(({ route }) => route.edges.some(pathAvailable)) && !focusEdges.some(pathAvailable)) {
      this.draw();
      return false;
    }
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
      const uses = items.map(item => ({ ...item, finish: pointFinish(item.point) }));
      const use = ['street', 'mezzanine', 'platform', 'terminal'].find(finish => uses.some(item => item.finish === finish)) || 'neutral';
      const platforms = uses.filter(item => item.finish === 'platform');
      const platformArea = platforms.length && use !== 'platform' ? platformInset(platforms, center, width, length, floorHeight) : null;
      const opacity = !focused ? .16 : opts.exploded || opts.focusedFloor !== '' ? 1 : .70;
      const southStation = station.id === 'place-sstat';
      const groundCutaway = southStation && use === 'street' && platformArea;
      model.add(stationDeck(center, width, length, floorHeight, {
        opacity, use: groundCutaway ? 'concourse' : use, platformArea: groundCutaway ? null : platformArea, textures: this.textures
      }));
      if (groundCutaway) {
        const originPoint = positions.get(origin);
        const doorway = originPoint?.floor === floor ? originPoint : uses.find(item => item.point.kind === 'Entrance');
        const entrance = doorway?.p.clone().sub(center) || new THREE.Vector3();
        const architecture = buildGroundStation(center, width, length, floorHeight, {
          entrance, platformArea, opacity, textures: this.textures
        });
        model.add(architecture.group);
        fitPoints.push(...architecture.points);
        if (focused) focusedPoints.push(...architecture.points);
        this.stage.dataset.architecture = 'cutaway';
      } else if (southStation && (use === 'terminal' || use === 'mezzanine')) {
        model.add(buildUpperStation(center, width, length, use, opacity, levels.get(0)?.[0].p.y));
        if (use === 'terminal') {
          const canopy = center.clone().add(new THREE.Vector3(0, 10, 0));
          fitPoints.push(canopy);
          if (focused) focusedPoints.push(canopy);
        }
      }
      const label = uses.find(item => item.finish === use && item.point.level !== 'Level unspecified')?.point.level
        || items.find(item => item.point.level !== 'Level unspecified')?.point.level || `L${floor}`;
      this.floors.push({ id: floor, title: platformArea ? `${label} + platform` : label });
      if (focused) {
        const floorLabel = platformArea && opts.focusedFloor === '' ? `${label} + platform` : label;
        this.marker(new THREE.Vector3(center.x - width * .44, center.y, center.z + length * .46), floorLabel, { className: 'level-marker', finish: use });
        if (platformArea && opts.focusedFloor !== '') {
          const alongZ = platformArea.depth > platformArea.width;
          this.marker(new THREE.Vector3(center.x + platformArea.x + (alongZ ? platformArea.width * .43 : 0), center.y,
            center.z + platformArea.z + (alongZ ? 0 : platformArea.depth * .43)),
          'Rail platform', { className: 'level-marker platform-inset-marker', finish: 'platform' });
        }
      }
      const corners = [-1, 1].flatMap(x => [-1, 1].map(z => new THREE.Vector3(center.x + x * width / 2, center.y, center.z + z * length / 2)));
      plates.set(floor, bounds(corners));
      fitPoints.push(...corners);
      if (focused) focusedPoints.push(...corners);
    }
    const routeLifts = new Set(series.flatMap(({ route }) => route.edges.map(edge => edge.facility).filter(Boolean)));
    const shafts = new Set();
    let incidentShaft;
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
      const pin = a.p.clone().lerp(b.p, .5);
      const styled = prominent && glazedShaft(a.p, b.p,
        Math.max(3.2, floorHeight * (station.id === 'place-sstat' ? .41 : .35)), failed || highlighted);
      if (styled) {
        if (station.id === 'place-sstat') styled.shaft.rotation.y = Math.PI / 2;
        model.add(styled.shaft);
      }
      if (prominent && opts.focusedFloor !== '' && a.floor !== b.floor) focusedPoints.push(a.p, b.p);
      const lift = station.lifts.find(item => item.id === edge.facility);
      const title = /^\d+$/.test(edge.facility) ? (failed ? `Lift #${edge.facility}` : `#${edge.facility}`) : '↕';
      const button = this.marker(pin, title, {
        className: `shaft-marker ${failed ? 'failed' : ''} ${highlighted ? 'selected' : ''} ${prominent ? '' : 'minor-shaft'}`,
        action: () => opts.onLift(edge.facility), selected: highlighted,
        label: `Inspect ${lift?.name || edge.facility}${failed ? ' · unavailable' : ''}`
      });
      if (edge.facility === failure?.facility && styled) incidentShaft = { button, ...styled, highlighted };
    }
    for (const id of affected) {
      const item = positions.get(id);
      if (!item || !isFocused(item.floor)) continue;
      const position = item.p.clone().add(new THREE.Vector3(0, 2.8, 0));
      dot(model, position, grip * 1.1, dependencyMaterial);
      this.marker(position, item.point.name, { className: 'route-marker dependency-marker' });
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
      let elapsed = 0;
      let pastFailure = false;
      for (const edge of route.edges) {
        const start = positions.get(edge.from), end = positions.get(edge.to);
        const begin = elapsed;
        elapsed += edge.seconds;
        if (!start || !end) continue;
        const a = start.p.clone().add(offset), b = end.p.clone().add(offset);
        if (!isFocused(start.floor) && !isFocused(end.floor)) continue;
        if (a.distanceToSquared(b) >= .0025) trace.push({ a, b, start: begin, finish: elapsed });
        if (opts.focusedFloor !== '' && start.floor !== end.floor) focusedPoints.push(a, b);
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
        for (const id of new Set([from, route.end])) {
          const point = positions.get(id);
          if (!point || !isFocused(point.floor) || affected.has(id)) continue;
          const position = point.p.clone().add(offset);
          dot(group, position, grip * 2.35, material);
        }
      }
    }
    if (failure) {
      const approach = (traces.fast || []).filter(edge => edge.start < failure.prefix);
      const landing = positions.get(failure.before);
      const marker = landing && isFocused(landing.floor) ? this.marker(
        landing.p.clone().add(new THREE.Vector3(0, 1.2, 0)), '× Elevator blocked', { className: 'route-marker outage-marker replay-pin-hidden' }) : null;
      const backupRoute = series.find(item => item.type === 'plan')?.route;
      this.replay = {
        objects, marker, incidentShaft,
        approach: replayTrace(model, approach, color.fast, 20),
        detour: replayTrace(model, traces.recovery || [], color.recovery, 22),
        backup: replayTrace(model, traces.plan || [], color.plan, 24),
        prefix: failure.prefix, detourSeconds: failure.recovery?.seconds || 0,
        backupSeconds: backupRoute?.seconds ?? traces.plan?.at(-1)?.finish ?? 0, backedUp: backupRoute?.seconds != null
      };
    }
    this.framePoints = focusedPoints.length ? focusedPoints : fitPoints;
    this.frame = bounds(this.framePoints);
    this.bearing = bearing;
    this.lightModel(bounds(fitPoints));
    this.resetView();
    if (opts.camera) this.restoreCamera(opts.camera);
    if (highlighted) {
      const start = positions.get(highlighted.from), end = positions.get(highlighted.to);
      if (start && end) {
        const startWorld = start.p.clone().add(new THREE.Vector3(0, 3, 0));
        const endWorld = end.p.clone().add(new THREE.Vector3(0, 3, 0));
        const paint = new THREE.MeshBasicMaterial({ color: 0xe6fff6, depthTest: false, depthWrite: false });
        segment(model, startWorld, endWorld, grip * 1.55, paint);
        dot(model, startWorld, grip * 2.2, paint);
        dot(model, endWorld, grip * 2.2, paint);
        this.selectionCenter = startWorld.clone().lerp(endWorld, .5);
        this.stage.dataset.selectedLeg = highlighted.id;
        this.draw();
      }
    }
    if (!this.selectionCenter && !highlighted && focusEdges.some(pathAvailable)) {
      const points = focusEdges.filter(pathAvailable).flatMap(edge => [positions.get(edge.from).p, positions.get(edge.to).p]);
      this.selectionCenter = bounds(points).getCenter(new THREE.Vector3());
    } else if (!this.selectionCenter && !highlighted && opts.preview) {
      const points = opts.preview.route.edges.filter(pathAvailable).flatMap(edge => [positions.get(edge.from).p, positions.get(edge.to).p]);
      if (points.length) this.selectionCenter = bounds(points).getCenter(new THREE.Vector3());
    }
    return true;
  }

  resetReplay() {
    if (!this.replay) return;
    const { objects, marker, incidentShaft, approach, detour, backup } = this.replay;
    for (const object of Object.values(objects)) object.visible = true;
    approach?.show(0);
    detour?.show(0);
    backup?.show(0);
    marker?.classList.add('replay-pin-hidden');
    marker?.classList.remove('outage-now');
    incidentShaft?.button.classList.add('failed');
    incidentShaft?.setHighlighted(true);
    this.draw();
  }

  replayAt(phase, fraction) {
    if (!this.replay) return;
    const { objects, marker, incidentShaft, approach, detour, backup, prefix, detourSeconds, backupSeconds, backedUp } = this.replay;
    const before = phase === 'approach';
    const compare = phase === 'complete';
    for (const object of Object.values(objects)) object.visible = false;
    approach?.show(prefix * (before ? fraction : phase === 'outage' || compare ? 1 : 0));
    detour?.show(detourSeconds * (phase === 'detour' ? fraction : Number(compare)));
    backup?.show(backupSeconds * (phase === 'backup' ? fraction : Number(compare && backedUp)));
    marker?.classList.toggle('replay-pin-hidden', phase !== 'outage' && phase !== 'detour');
    marker?.classList.toggle('outage-now', phase === 'outage');
    incidentShaft?.button.classList.toggle('failed', !before);
    incidentShaft?.setHighlighted(!before || incidentShaft.highlighted);
    this.draw();
  }

  stopTrace() {
    this.resetReplay();
  }

  lightModel(frame) {
    const center = frame.getCenter(new THREE.Vector3());
    const extent = Math.max(14, frame.getSize(new THREE.Vector3()).length() * .6);
    const key = this.keyLight;
    key.target.position.copy(center);
    key.position.copy(center).add(new THREE.Vector3(-.43, 1.6, .91).multiplyScalar(extent));
    const camera = key.shadow.camera;
    camera.left = camera.bottom = -extent;
    camera.right = camera.top = extent;
    camera.near = .1;
    camera.far = 3.2 * extent;
    camera.updateProjectionMatrix();
    key.shadow.needsUpdate = true;
  }

  saveCamera() {
    if (!this.frame) return null;
    return {
      position: this.camera.position.clone(), target: this.controls.target.clone(), zoom: this.camera.zoom,
      width: this.fitWidth, height: this.fitHeight, reference: this.reference
    };
  }

  restoreCamera({ position, target, zoom, width, height }) {
    this.fitWidth = width;
    this.fitHeight = height;
    this.camera.position.copy(position);
    this.controls.target.copy(target);
    this.camera.zoom = zoom;
    this.controls.update();
    this.resize();
  }

  cancelFocus() {
    cancelAnimationFrame(this.focusFrame);
    this.focusFrame = 0;
  }

  focusSelection(reducedMotion = false) {
    if (!this.selectionCenter) return;
    this.cancelFocus();
    const started = performance.now();
    const target = this.controls.target.clone();
    const position = this.camera.position.clone();
    const offset = this.selectionCenter.clone().sub(target);
    const tick = now => {
      const progress = reducedMotion ? 1 : Math.min(1, (now - started) / 380);
      const fraction = 1 - (1 - progress) ** 3;
      this.controls.target.copy(target).addScaledVector(offset, fraction);
      this.camera.position.copy(position).addScaledVector(offset, fraction);
      this.controls.update();
      this.focusFrame = progress < 1 ? requestAnimationFrame(tick) : 0;
    };
    tick(started);
  }

  resetView() {
    this.cancelFocus();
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
    const extent = Math.max(this.fitHeight / .81, this.fitWidth / (aspect * (this.compact ? .69 : .80)), 4);
    this.camera.left = -extent * aspect;
    this.camera.right = extent * aspect;
    this.camera.top = extent;
    this.camera.bottom = -extent;
    this.camera.updateProjectionMatrix();
    this.viewWidth = width;
    this.viewHeight = height;
    this.renderer.setSize(width, height, false);
    this.draw();
  }

  draw() {
    const width = this.stage.clientWidth, height = this.stage.clientHeight;
    if (!width || !height) return;
    if (this.frame && Number.isFinite(this.fitWidth) && (width !== this.viewWidth || height !== this.viewHeight)) {
      this.resize();
      return;
    }
    this.renderer.render(this.scene, this.camera);
    const dependencies = [];
    for (const { position, element } of this.anchorNodes) {
      const { x, y } = position.clone().project(this.camera);
      const isLevel = element.classList.contains('level-marker');
      let left = (x + 1) * width * .5;
      if (this.compact && isLevel) left = Math.min(width - 86, Math.max(32, left));
      element.style.left = `${left}px`;
      element.style.top = `${(1 - y) * height * .5}px`;
      element.hidden = Math.abs(x) > 1 || Math.abs(y) > 1;
      if (!element.hidden && element.classList.contains('dependency-marker')) dependencies.push(element);
    }
    if (this.compact || dependencies.length > 1) {
      const stage = this.stage.getBoundingClientRect();
      const visible = this.anchorNodes.map(({ element }) => element).filter(element => !element.hidden);
      const occupied = visible.filter(element => element.classList.contains('shaft-marker'))
        .map(element => element.getBoundingClientRect());
      const tryPlace = (marker, gap) => {
        const box = marker.getBoundingClientRect();
        const fits = box.left >= stage.left && box.right <= stage.right && box.top >= stage.top && box.bottom <= stage.bottom;
        const overlaps = occupied.some(other =>
          box.left < other.right + gap && box.right > other.left - gap &&
          box.top < other.bottom + gap && box.bottom > other.top - gap
        );
        if (!fits || overlaps) return false;
        occupied.push(box);
        return true;
      };
      for (const marker of visible.filter(element => element.classList.contains('level-marker'))) {
        if (this.compact) marker.hidden = !tryPlace(marker, 3);
        else occupied.push(marker.getBoundingClientRect());
      }
      let shown = 0;
      for (const marker of dependencies) {
        marker.hidden = shown >= 5 || !tryPlace(marker, 5);
        if (!marker.hidden) shown++;
      }
    }
  }

}
