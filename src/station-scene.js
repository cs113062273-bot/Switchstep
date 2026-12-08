import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { glazedShaft, pointFinish, stationDeck, stationTextures } from './station-materials.js';
import { replayTrace } from './replay-trace.js';
import { backupRoute, mappedModel, recoveryWalks, sharedRoute } from './routing.js';
import { completeLoss } from './journey-context.js';
import { buildGroundStation, buildUpperStation } from './station-architecture.js';
import { dressDeck, overlapArea, stationTraits } from './station-scenery.js';

const color = {
  fast: 0xf2831c, plan: 0x0fae7b, recovery: 0xf2831c, blocked: 0xec5a45,
  closed: 0xe3443b, walked: 0x56697a, rider: 0x2563d9, abandoned: 0xd9481f, fallback: 0x7a4fd0
};

// A live journey: the pathways already walked, the plan from where the rider
// stands, and the fastest route from there when the plan is a different one.
function liveSeries(live) {
  return [
    live.walked.length && { route: { edges: live.walked, end: live.position }, from: live.origin, type: 'walked' },
    live.plan && { route: live.plan, from: live.position, type: 'plan' },
    live.fastest && live.plan && live.fastest.edges.map(edge => edge.id).join() !== live.plan.edges.map(edge => edge.id).join() &&
      { route: live.fastest, from: live.position, type: 'fast' },
    // The plan the last failure ended, from where it was found.
    live.abandoned?.edges.length && { route: live.abandoned, from: live.abandoned.from, type: 'abandoned' },
    ...(live.fallbacks || []).map(route => ({ route, from: route.from, type: 'fallback' }))
  ].filter(Boolean);
}

function routeSeries(result, origin, failure, alternate) {
  const recommendation = backupRoute(result, failure);
  const sameLift = recommendation?.attempts.find(item => item.facility === failure?.facility);
  const backup = sameLift ? {
    ...recommendation,
    edges: [...recommendation.edges.slice(0, recommendation.edges.findIndex(edge => edge.id === sameLift.edge)),
      ...(sameLift.recovery?.edges || [])],
    seconds: sameLift.seconds,
    end: sameLift.recovery?.end || sameLift.before
  } : recommendation;
  return [
    result?.fastest && !sharedRoute(result, failure) && { route: result.fastest, from: origin, type: 'fast' },
    backup ? { route: backup, from: origin, type: 'plan' } : alternate && { route: alternate.route, from: alternate.from, type: 'plan', alternate: alternate.kind },
    !result?.fastest && result?.baseline && { route: result.baseline, from: origin, type: 'blocked' },
    failure && (failure.recovery || alternate?.leave) && { route: failure.recovery || alternate.leave, from: failure.before, type: 'recovery' }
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

// Every view of one journey (the default view and each replay chapter) draws
// the same decks: the places on the fastest route, its backup, and the
// detour from each elevator on the fastest route.
// When a failed landing has neither a detour nor a backup, the replay sends
// the rider out and in at another doorway: that walk is part of the journey's
// model too, worked out the same way the planner does (recoveryWalks with the
// lift closed), so the default view already holds every place the replay uses.
function journeyContext(station, result, origin, to) {
  if (!result?.fastest) return [];
  const routes = [
    { route: result.fastest, from: origin },
    result.recommended && { route: result.recommended, from: origin }
  ];
  for (const item of result.fastest.attempts || []) {
    if (item.recovery) { routes.push({ route: item.recovery, from: item.before }); continue; }
    if (backupRoute(result, item)) continue;
    const affected = { ...station, edges: station.edges.map(edge => edge.facility === item.facility ? { ...edge, closed: true } : edge) };
    const option = recoveryWalks(affected, item.before, to).find(choice => choice.kind === 'entrance' || choice.kind === 'exit');
    if (option?.leave) routes.push({ route: option.leave, from: item.before });
    if (option) routes.push({ route: option.route, from: option.from });
  }
  return routes.filter(Boolean);
}

// A schematic plan for stations whose places GTFS does not map: the first
// route runs along x by GTFS pathway length (an elevator adds no horizontal
// distance, so its landings stack); each other route leaves and rejoins it on
// its own lane. Only the order, levels and lengths come from the feed.
function topologyLayout(routes) {
  const place = new Map();
  const step = edge => edge.facility ? 0 : THREE.MathUtils.clamp(edge.meters ?? (edge.seconds ?? 10) * .9, 6, 60);
  routes.forEach(({ route, from }, index) => {
    const ids = [from, ...route.edges.map(edge => edge.to)];
    const steps = [0, ...route.edges.map(step)];
    const lane = index === 0 ? 0 : Math.ceil(index / 2) * (index % 2 ? 1 : -1) * 16;
    if (!place.size) place.set(ids[0], new THREE.Vector3());
    let i = 0;
    while (i < ids.length) {
      if (place.has(ids[i])) { i++; continue; }
      let j = i;
      while (j < ids.length && !place.has(ids[j])) j++;
      const left = i > 0 ? place.get(ids[i - 1]) : null;
      const right = j < ids.length ? place.get(ids[j]) : null;
      // Distance from the anchor before the run (or back from the one after it).
      const before = k => steps.slice(i, k + 1).reduce((sum, value) => sum + value, 0);
      const after = k => steps.slice(k + 1, j + 1).reduce((sum, value) => sum + value, 0);
      const total = before(j) || 1;
      for (let k = i; k < j; k++) {
        const p = left && right ? new THREE.Vector3(left.x + (right.x - left.x) * before(k) / total, 0, lane || 16)
          : left ? new THREE.Vector3(left.x + before(k), 0, lane) : new THREE.Vector3(right.x - after(k), 0, lane);
        place.set(ids[k], p);
      }
      i = j;
    }
  });
  return place;
}

function positionMap(station, series, focus, exploded, highlightedLeg, reference, context = []) {
  const mustShow = new Set([...series, ...context].flatMap(({ route, from }) => [from, ...route.edges.map(edge => edge.to)]));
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
  // The journey's routes come first and in a fixed order, so every view of
  // one journey (default and each replay chapter) gets the same layout.
  const routes = [...context, ...series];
  // Where GTFS maps too few places, the routes are laid out from levels and
  // pathway lengths instead (topology), never from invented coordinates.
  const topology = !mappedModel(station, routes.map(({ route }) => route)) ||
    relevant.filter(point => Number.isFinite(point.lat) && Number.isFinite(point.lon)).length < 2;
  const layout = topology ? topologyLayout(routes) : null;
  const withCoordinates = point => topology ? layout.has(point?.id) : Number.isFinite(point?.lat) && Number.isFinite(point?.lon);
  const anchors = relevant.filter(withCoordinates);
  if (anchors.length < 2) return null;
  const knownFloors = new Set(relevant.filter(p => p.floor != null).map(p => p.floor));
  const lat = topology ? 0 : reference?.lat ?? anchors.reduce((sum, point) => sum + point.lat, 0) / anchors.length;
  const lon = topology ? 0 : reference?.lon ?? anchors.reduce((sum, point) => sum + point.lon, 0) / anchors.length;
  const lngScale = Math.cos(lat * Math.PI / 180) * 111320;
  const relative = p => topology ? layout.get(p.id).clone() : new THREE.Vector3((p.lon - lon) * lngScale, 0, (lat - p.lat) * 111320);
  const relativeAnchors = anchors.map(relative);
  const footprint = bounds(relativeAnchors).getSize(new THREE.Vector3());
  const centered = reference ? [] : relativeAnchors;
  const xx = centered.reduce((sum, p) => sum + p.x * p.x, 0);
  const zz = centered.reduce((sum, p) => sum + p.z * p.z, 0);
  const xz = centered.reduce((sum, p) => sum + p.x * p.z, 0);
  const bearing = reference?.bearing ?? .5 * Math.atan2(2 * xz, xx - zz);
  const floorHeight = reference?.floorHeight ?? THREE.MathUtils.clamp(Math.max(footprint.x, footprint.z) * .14, 6, 24);
  const spacing = exploded ? station.id === 'place-sstat' ? .96 : 1.48 : .38;
  const assumed = new Map();
  const input = new Map(station.points.map(point => [point.id, point]));
  for (const { route, from } of routes) {
    const ids = [from, ...route.edges.map(edge => edge.to)];
    for (const [index, id] of ids.entries()) {
      if (input.get(id)?.floor != null) continue;
      const previous = ids.slice(0, index).reverse().map(key => input.get(key)?.floor).find(floor => floor != null);
      const next = ids.slice(index + 1).map(key => input.get(key)?.floor).find(floor => floor != null);
      if (previous != null && previous === next) assumed.set(id, previous);
    }
  }
  if (!knownFloors.size) return null;
  // Route thickness follows the framed model (deck size and stacked levels),
  // so lines look the same weight on screen at small and large stations.
  const stack = (Math.max(...knownFloors) - Math.min(...knownFloors)) * floorHeight * spacing * 2.1;
  const frame = Math.max(footprint.x + floorHeight * 1.4, footprint.z + floorHeight * 1.45, stack, 12);
  const grip = reference?.grip ?? THREE.MathUtils.clamp(frame * .0075, .07, .45);
  const positions = new Map();
  const baseFloor = reference?.baseFloor ?? Math.min(...knownFloors);
  for (const point of station.points) {
    if (!withCoordinates(point)) continue;
    const floor = point.floor ?? assumed.get(point.id);
    if (floor == null || !knownFloors.has(floor)) continue;
    const p = relative(point);
    p.y = (floor - baseFloor) * floorHeight * spacing;
    positions.set(point.id, { p, floor, point });
  }
  // GTFS leaves many junctions (often both landings of an elevator) without
  // coordinates. Place each from the mapped points it connects to, on its own
  // GTFS level, and stand both landings of an elevator on one shaft. These
  // positions are schematic and flagged as inferred.
  const height = floor => (floor - baseFloor) * floorHeight * spacing;
  // Unmapped junctions along a drawn route first go on the line between the
  // mapped points either side of them, spaced by GTFS pathway length (an
  // elevator adds no horizontal distance), so the route keeps its order
  // without turns the feed never described.
  for (const { route, from } of routes) {
    const ids = [from, ...route.edges.map(edge => edge.to)];
    const weight = [0, ...route.edges.map(edge => edge.facility ? 0 : edge.meters ?? edge.seconds ?? 1)];
    let last = positions.has(ids[0]) ? 0 : -1;
    for (let i = 1; i < ids.length; i++) {
      if (!positions.has(ids[i])) continue;
      if (last >= 0 && i - last > 1) {
        const total = weight.slice(last + 1, i + 1).reduce((sum, value) => sum + value, 0);
        let run = 0;
        for (let k = last + 1; k < i; k++) {
          run += weight[k];
          const point = input.get(ids[k]);
          const floor = point?.floor ?? assumed.get(ids[k]);
          if (floor == null || !knownFloors.has(floor) || positions.has(ids[k])) continue;
          const p = positions.get(ids[last]).p.clone().lerp(positions.get(ids[i]).p, total > 0 ? run / total : (k - last) / (i - last));
          p.y = height(floor);
          positions.set(ids[k], { p, floor, point, inferred: true });
        }
      }
      last = i;
    }
  }
  const neighbours = new Map();
  for (const { from, to } of station.edges) {
    for (const [a, b] of [[from, to], [to, from]]) {
      if (!neighbours.has(a)) neighbours.set(a, new Set());
      neighbours.get(a).add(b);
    }
  }
  for (let pass = 0; pass < 8; pass++) {
    const placed = [];
    for (const point of station.points) {
      if (positions.has(point.id)) continue;
      const floor = point.floor ?? assumed.get(point.id);
      if (floor == null || !knownFloors.has(floor)) continue;
      const near = [...neighbours.get(point.id) || []].map(id => positions.get(id)).filter(Boolean);
      if (!near.length) continue;
      const sameFloor = near.filter(item => item.floor === floor);
      const basis = sameFloor.length ? sameFloor : near;
      const p = basis.reduce((sum, item) => sum.add(item.p), new THREE.Vector3()).divideScalar(basis.length);
      p.y = height(floor);
      placed.push([point.id, { p, floor, point, inferred: true }]);
    }
    if (!placed.length) break;
    for (const [id, item] of placed) positions.set(id, item);
  }
  for (const { from, to, facility } of station.edges) {
    const a = positions.get(from), b = positions.get(to);
    if (!facility || !a || !b || (!a.inferred && !b.inferred)) continue;
    const anchor = !a.inferred ? a.p : !b.inferred ? b.p : a.p.clone().lerp(b.p, .5);
    for (const item of [a, b]) if (item.inferred) { item.p.x = anchor.x; item.p.z = anchor.z; }
  }
  return {
    positions, spacing, topology, relevant: new Set(relevant.map(point => point.id)),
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

function walkway(from, to, width, kind) {
  const start = from.clone().add(new THREE.Vector3(0, -.4, 0));
  const end = to.clone().add(new THREE.Vector3(0, -.4, 0));
  const flat = Math.hypot(end.x - start.x, end.z - start.z);
  const length = start.distanceTo(end);
  const group = new THREE.Group();
  group.position.lerpVectors(start, end, .5);
  group.rotation.order = 'YXZ';
  group.rotation.y = Math.atan2(end.x - start.x, end.z - start.z);
  group.rotation.x = -Math.atan2(end.y - start.y, flat);
  const add = (material, x, y, z, w, h, d) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = h > .3;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  const slab = new THREE.MeshStandardMaterial({ color: kind === 'escalator' ? 0x5d6a70 : 0x9aa6ab, roughness: .8 });
  const side = kind === 'escalator' ? new THREE.MeshStandardMaterial({ color: 0x3a4448, roughness: .5, metalness: .3 })
    : new THREE.MeshStandardMaterial({ color: 0x8fbcc6, roughness: .22, metalness: .2, transparent: true, opacity: .4, depthWrite: false });
  const metal = new THREE.MeshStandardMaterial({ color: 0xa7b6bc, roughness: .34, metalness: .6 });
  add(slab, 0, -.2, 0, width, .4, length);
  for (const x of [-1, 1]) {
    add(side, x * width / 2, .45, 0, .12, .9, length);
    add(metal, x * width / 2, .95, 0, .16, .12, length);
  }
  if (kind !== 'ramp') {
    const treads = Math.min(40, Math.max(3, Math.floor(length / .7)));
    const tread = new THREE.MeshStandardMaterial({ color: kind === 'escalator' ? 0xb7c0c4 : 0xc3c9c6, roughness: .7, metalness: kind === 'escalator' ? .4 : 0 });
    for (let i = 0; i < treads; i++) add(tread, 0, .03, (i + .5) / treads * length - length / 2, width * .9, .1, length / treads * .45);
  }
  return group;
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
    this.scene.add(new THREE.HemisphereLight(0xf2f7fa, 0x4f6370, 1.5));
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
    this.anchorNodes.push({ position, element, corners: options.corners });
    return element;
  }

  // The rider, where they stand, with every mapped place drawn as a target to
  // walk to. After a move the rider walks the pathways just taken.
  drawLive(model, positions, live, { rise, grip, floorHeight, isFocused, relevant }) {
    const name = id => positions.get(id)?.point.name.replace(/^\d+\s*\|\s*/, '') || id;
    const label = (id, text, className) => {
      const item = positions.get(id);
      if (item && isFocused(item.floor)) this.marker(item.p.clone().add(rise(1.25)), `${text} · ${name(id)}`, { className: `route-marker endpoint-marker ${className}` });
    };
    if (live.origin !== live.position) label(live.origin, 'Start', 'start');
    if (live.to && live.to !== live.position) label(live.to, 'Destination', 'end');
    const ring = new THREE.MeshBasicMaterial({ color: 0xf5b301, transparent: true, opacity: .9, depthTest: false });
    for (const id of relevant) {
      const item = positions.get(id);
      if (!item || id === live.position || !isFocused(item.floor)) continue;
      if (id === live.highlight) {
        const halo = new THREE.Mesh(new THREE.TorusGeometry(Math.max(grip * 3.2, floorHeight * .09), grip * .45, 8, 32), ring);
        halo.rotation.x = Math.PI / 2;
        halo.position.copy(item.p).add(rise(.3));
        halo.renderOrder = 4;
        model.add(halo);
      }
      this.marker(item.p.clone().add(rise(.42)), '', {
        className: `place-marker ${id === live.highlight ? 'highlighted' : ''} ${item.point.kind === 'Platform' ? 'platform' : item.point.kind === 'Entrance' ? 'entrance' : ''}`,
        action: () => live.onPlace(id), label: `${item.point.kind === 'Platform' || item.point.kind === 'Entrance' ? item.point.kind + ' · ' : ''}${name(id)} · walk here`
      });
    }
    // Places that lose step-free access to an elevator out: a red ring when
    // every way in or out is lost, amber when only some connections are.
    // Places at one spot share a ring in the colour of the strongest loss.
    // The context graph carries the full names and effects; text over every
    // ring quickly obscures the route and its endpoints.
    const strength = level => completeLoss(level) ? 3 : level === 'partial' ? 2 : 1;
    const spots = new Map();
    for (const loss of live.losses || []) {
      const item = positions.get(loss.point);
      if (!item || !isFocused(item.floor)) continue;
      const near = [...spots.values()].find(spot => spot.item.floor === item.floor && spot.item.p.distanceTo(item.p) < grip * 3);
      if (near) near.losses.push(loss);
      else spots.set(loss.point, { item, losses: [loss] });
    }
    for (const spot of spots.values()) {
      const { item, losses } = spot;
      const loss = losses.reduce((best, row) => strength(row.level) > strength(best.level)
        || (row.level === best.level && (row.delay || row.lost) > (best.delay || best.lost)) ? row : best);
      const complete = completeLoss(loss.level);
      const paint = new THREE.MeshBasicMaterial({ color: complete ? color.closed : loss.level === 'slower' ? 0xd8b100 : 0xe39a12, transparent: true, opacity: .85, depthTest: false });
      const halo = new THREE.Mesh(new THREE.TorusGeometry(Math.max(grip * 3.6, floorHeight * .1), grip * (complete ? .6 : .42), 8, 36), paint);
      halo.rotation.x = Math.PI / 2;
      halo.position.copy(item.p).add(rise(.25));
      halo.renderOrder = 4;
      model.add(halo);
    }
    // Where each elevator out was found or reported.
    for (const failure of live.failures || []) {
      const item = positions.get(failure.position);
      if (!item || !isFocused(item.floor)) continue;
      // Where the rider stands too, the outage sits above the rider's pin.
      this.marker(item.p.clone().add(rise(1.9)), failure.label, { className: `route-marker outage-marker live-outage${failure.position === live.position ? ' at-rider' : ''}` });
    }
    for (const [index, route] of (live.fallbacks || []).entries()) {
      const item = positions.get(route.label === 'exit' ? route.end : route.from);
      if (item && isFocused(item.floor)) this.marker(item.p.clone().add(rise(3.2)), `Fallback ${index + 1}`, { className: 'route-marker fallback-marker' });
    }
    const here = positions.get(live.position);
    if (!here) return;
    const height = rise(4.6).y;
    const paint = new THREE.MeshStandardMaterial({ color: color.rider, roughness: .35, metalness: .05, emissive: 0x0b2a66, emissiveIntensity: .35 });
    const pin = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(grip * .38, grip * .38, height, 10), paint);
    stem.position.y = height / 2;
    const head = new THREE.Mesh(new THREE.SphereGeometry(Math.max(grip * 1.9, floorHeight * .05), 20, 14), paint);
    head.position.y = height;
    const base = new THREE.Mesh(new THREE.RingGeometry(grip * 1.6, grip * 2.8, 32),
      new THREE.MeshBasicMaterial({ color: color.rider, transparent: true, opacity: .55, side: THREE.DoubleSide, depthWrite: false }));
    base.rotation.x = -Math.PI / 2;
    base.position.y = rise(.12).y;
    stem.castShadow = head.castShadow = true;
    pin.add(stem, head, base);
    pin.position.copy(here.p);
    model.add(pin);
    const top = new THREE.Vector3(0, height + grip * 3, 0);
    const anchor = here.p.clone().add(top);
    this.marker(anchor, live.arrived ? 'Arrived' : 'You are here', { className: 'route-marker rider-marker' });
    const trail = (live.trail || []).map(id => positions.get(id)?.p).filter(Boolean);
    if (trail.length < 2 || live.reduced) return;
    const lengths = trail.slice(1).map((point, index) => point.distanceTo(trail[index]));
    const total = lengths.reduce((sum, value) => sum + value, 0) || 1;
    const duration = Math.min(2200, 420 * lengths.length + 300);
    const started = performance.now();
    const tick = now => {
      let travelled = Math.min(1, (now - started) / duration) * total;
      let index = 0;
      while (index < lengths.length - 1 && travelled > lengths[index]) travelled -= lengths[index++];
      const at = trail[index].clone().lerp(trail[index + 1], lengths[index] ? Math.min(1, travelled / lengths[index]) : 1);
      pin.position.copy(at);
      anchor.copy(at).add(top);
      this.draw();
      this.riderFrame = now - started < duration ? requestAnimationFrame(tick) : 0;
    };
    tick(started);
  }

  clear() {
    cancelAnimationFrame(this.riderFrame);
    this.cancelFocus();
    this.selectionCenter = null;
    if (this.group) {
      this.scene.remove(this.group);
      dispose(this.group);
      this.group = null;
    }
    this.pins.replaceChildren();
    delete this.stage.dataset.architecture;
    delete this.stage.dataset.scenery;
    this.anchorNodes = [];
    this.occluders = [];
    this.floors = [];
    this.replay = null;
    this.frame = null;
  }

  update(station, result, origin, failure, opts) {
    const live = opts.live;
    if (live) failure = null;
    const series = live ? liveSeries(live) : opts.preview ? [opts.preview] : routeSeries(result, origin, failure, opts.alternate);
    const highlighted = opts.highlightedLeg && station.edges.find(edge => edge.id === opts.highlightedLeg);
    // A live journey keeps the decks of the journey it started from, so the
    // model does not shift under the rider as the plan changes.
    const context = opts.preview ? [] : [...journeyContext(station, result, origin, opts.to ?? result?.fastest?.end), ...(live?.context || [])];
    const data = positionMap(station, series, opts.focus, opts.exploded, highlighted, opts.camera?.reference, context);
    this.compact = opts.compact;
    this.stage.removeAttribute('data-selected-leg');
    this.clear();
    if (!data) { this.draw(); return false; }
    const { positions, relevant, reference } = data;
    this.topology = data.topology;
    this.stage.dataset.layout = data.topology ? 'topology' : 'mapped';
    const { floorHeight, grip, bearing } = this.reference = reference;
    // Heights above the deck shrink with the line weight on small stations.
    const rise = height => new THREE.Vector3(0, height * THREE.MathUtils.clamp(grip / .45, .25, 1), 0);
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
    const southStation = station.id === 'place-sstat';
    const traits = stationTraits(station);
    const yOf = floor => (floor - reference.baseFloor) * floorHeight * data.spacing;
    const sceneryContext = { traits, floorHeight, textures: this.textures, streetY: yOf(traits.streetFloor) };
    const landmarkFloor = levels.has(traits.streetFloor) ? traits.streetFloor : Math.max(...levels.keys());
    // Each deck takes the GTFS level name most of its points carry. GTFS
    // sometimes gives two levels the same name (Malden Center has two
    // "Street" levels); those decks add "upper" and "lower" from their height.
    const names = new Map([...levels].map(([floor, items]) => {
      const tally = new Map();
      for (const { point: { level } } of items) if (level && level !== 'Level unspecified') tally.set(level, (tally.get(level) || 0) + 1);
      return [floor, [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] || `L${floor}`];
    }));
    for (const name of new Set(names.values())) {
      const same = [...names].filter(([, value]) => value === name).map(([floor]) => floor).sort((a, b) => b - a);
      if (same.length > 1) same.forEach((floor, k) => names.set(floor, `${name} · ${same.length === 2 ? ['upper', 'lower'][k] : `level ${k + 1}`}`));
    }
    const plates = new Map();
    const decks = [...levels].sort(([a], [b]) => b - a).map(([floor, items]) => {
      const box = bounds(items.map(item => item.p));
      const size = box.getSize(new THREE.Vector3());
      return { floor, items, center: box.getCenter(new THREE.Vector3()),
        width: Math.max(size.x + floorHeight * 1.36, floorHeight * 2.2), length: Math.max(size.z + floorHeight * 1.45, floorHeight * 1.8) };
    });
    // A deck that covers a quarter or more of a lower deck turns see-through,
    // so the level, elevators and train below it stay readable.
    const covers = (upper, lower) => {
      const x = Math.min(upper.center.x + upper.width / 2, lower.center.x + lower.width / 2) - Math.max(upper.center.x - upper.width / 2, lower.center.x - lower.width / 2);
      const z = Math.min(upper.center.z + upper.length / 2, lower.center.z + lower.length / 2) - Math.max(upper.center.z - upper.length / 2, lower.center.z - lower.length / 2);
      return x > 0 && z > 0 && x * z > .25 * lower.width * lower.length;
    };
    // The deck layout, for checks that every view of a journey shares it.
    this.stage.dataset.decks = decks.map(({ floor, center, width, length }) =>
      [floor, center.x, center.z, width, length].map(value => Math.round(value * 10) / 10).join(':')).join('|');
    const viewAngle = bearing - Math.PI / 2 + .24;
    sceneryContext.view = new THREE.Vector3(Math.cos(viewAngle), 0, Math.sin(viewAngle));
    // Scenery is placed in two passes: every deck first draws what the feed
    // implies (tracks, bus lanes, furniture) and reserves its ground, top deck
    // first, so lower tracks can take the side upper levels leave open; then
    // roads, parking, water and buildings go only where nothing is reserved.
    const footprints = decks.map(({ center, width, length, floor }) => ({ x0: center.x - width / 2, x1: center.x + width / 2,
      z0: center.z - length / 2, z1: center.z + length / 2, y: center.y, floor }));
    sceneryContext.decks = footprints;
    sceneryContext.reserved = [];
    // Pathways between the places drawn, so scenery on a deck stays off them.
    sceneryContext.paths = station.edges.map(edge => [positions.get(edge.from), positions.get(edge.to)])
      .filter(([a, b]) => a && b && relevant.has(a.point.id) && relevant.has(b.point.id))
      .map(([a, b]) => [a.p.x, a.p.z, b.p.x, b.p.z]);
    sceneryContext.hull = footprints.reduce((h, r) => ({ x0: Math.min(h.x0, r.x0), x1: Math.max(h.x1, r.x1),
      z0: Math.min(h.z0, r.z0), z1: Math.max(h.z1, r.z1) }), { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity });
    const deckInfo = decks.map(({ items, center, width, length }) => {
      const uses = items.map(item => ({ ...item, finish: pointFinish(item.point) }));
      const use = ['street', 'mezzanine', 'platform', 'terminal'].find(finish => uses.some(item => item.finish === finish)) || 'neutral';
      const platforms = uses.filter(item => item.finish === 'platform');
      const platformArea = platforms.length && use !== 'platform' ? platformInset(platforms, center, width, length, floorHeight) : null;
      return { uses, use, platformArea };
    });
    const dressedDecks = decks.map(({ floor, center, width, length }, index) => {
      const { uses, use, platformArea } = deckInfo[index];
      if (southStation && ((use === 'street' && platformArea) || use === 'terminal' || use === 'mezzanine')) return null;
      return dressDeck({ center, width, length, floor, items: uses, use, level: names.get(floor), opacity: isFocused(floor) ? 1 : .16,
        gapAbove: (index ? decks[index - 1].center.y : Infinity) - center.y, first: floor === landmarkFloor }, sceneryContext);
    });
    for (const extra of dressedDecks.flatMap(item => item?.extras || []).sort((a, b) => a.phase - b.phase)) extra.run();
    const bedArea = bed => (bed.x1 - bed.x0) * (bed.z1 - bed.z0);
    for (const [index, { floor, items, center, width, length }] of decks.entries()) {
      const focused = isFocused(floor);
      const { uses, use, platformArea } = deckInfo[index];
      const covering = opts.focusedFloor === '' && decks.slice(index + 1).some(lower => isFocused(lower.floor) && covers(decks[index], lower));
      // A deck over a lower level's tracks or bus lane is lighter still, so the train reads through it.
      const overTrain = opts.focusedFloor === '' && !southStation && decks.slice(index + 1).some((lower, k) => isFocused(lower.floor) &&
        (dressedDecks[index + 1 + k]?.beds || []).some(bed => overlapArea(footprints[index], bed) > .2 * bedArea(bed)));
      const opacity = !focused ? .16 : overTrain ? .4 : covering ? .5 : opts.exploded || opts.focusedFloor !== '' ? 1 : .70;
      const label = names.get(floor);
      const groundCutaway = southStation && use === 'street' && platformArea;
      let tactileSide = 1;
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
      } else {
        const dressed = dressedDecks[index];
        model.add(dressed.group);
        tactileSide = dressed.tactileSide;
        fitPoints.push(...dressed.points);
        if (focused) focusedPoints.push(...dressed.points);
        this.stage.dataset.scenery = 'schematic';
      }
      // A platform inset on a mixed deck gets its edge strip only where it
      // reaches the deck edge the tracks run along; otherwise the strip would
      // mark an edge with no tracks beside it.
      if (platformArea && !groundCutaway) {
        const alongZ = length >= width;
        const edge = Math.abs(alongZ ? platformArea.x + tactileSide * platformArea.width / 2 : platformArea.z + tactileSide * platformArea.depth / 2);
        if (edge < (alongZ ? width : length) / 2 - floorHeight * .4) tactileSide = 0;
      }
      model.add(stationDeck(center, width, length, floorHeight, {
        opacity, use: groundCutaway ? 'concourse' : use, platformArea: groundCutaway ? null : platformArea, textures: this.textures, tactileSide
      }));
      // "+ platform" only when the deck's level name is not itself the platform.
      const withPlatform = platformArea && !uses.some(item => item.point.level === label.split(' · ')[0] && item.finish === 'platform');
      this.floors.push({ id: floor, title: withPlatform ? `${label} + platform` : label });
      if (focused) {
        const floorLabel = withPlatform && opts.focusedFloor === '' ? `${label} + platform` : label;
        // Anchored at the front-most point of the deck edge that is on screen
        // (see draw), so the name never lands on the deck above and stays in
        // view when the camera frames only the route.
        const rim = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        const levelCorners = rim.flatMap(([x, z], k) => Array.from({ length: 8 }, (_, n) => {
          const [x2, z2] = rim[(k + 1) % 4];
          const t = n / 8;
          return new THREE.Vector3(center.x + (x + (x2 - x) * t) * width * .44, center.y, center.z + (z + (z2 - z) * t) * length * .46);
        }));
        this.marker(levelCorners[0].clone(), floorLabel, { className: 'level-marker', finish: use, corners: levelCorners });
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
    const dependencyMaterial = new THREE.MeshBasicMaterial({ color: 0xec5a45 });
    const affected = new Set(opts.focus?.impact.endpoints || []);
    for (const edge of station.edges) {
      const a = positions.get(edge.from), b = positions.get(edge.to);
      if (!a || !b || (!isFocused(a.floor) && !isFocused(b.floor))) continue;
      const highlighted = opts.focus?.id === edge.facility;
      const visible = plates.get(a.floor)?.containsPoint(a.p) && plates.get(b.floor)?.containsPoint(b.p);
      if (highlighted) segment(model, a.p.clone().add(rise(2.65)), b.p.clone().add(rise(2.65)), grip * 1.55, dependencyMaterial);
      if (!edge.facility || shafts.has(edge.facility) || !visible) continue;
      shafts.add(edge.facility);
      const failed = opts.closed.includes(edge.facility);
      const prominent = routeLifts.has(edge.facility) || failed || highlighted;
      const pin = a.p.clone().lerp(b.p, .5);
      // Every labelled lift has its shaft; lifts off the route are slimmer.
      const styled = glazedShaft(a.p, b.p,
        Math.max(prominent ? 3.2 : 2.4, floorHeight * (southStation ? .41 : prominent ? .35 : .27)), failed || highlighted);
      if (styled) {
        if (southStation) styled.shaft.rotation.y = Math.PI / 2;
        model.add(styled.shaft);
      }
      if (prominent && opts.focusedFloor !== '' && a.floor !== b.floor) focusedPoints.push(a.p, b.p);
      const lift = station.lifts.find(item => item.id === edge.facility);
      const title = /^\d+$/.test(edge.facility) ? (failed ? `Lift #${edge.facility}` : `#${edge.facility}`) : 'Elevator';
      const armed = opts.armed?.includes(edge.facility);
      const button = this.marker(pin, opts.live ? '↕' : title, {
        className: `shaft-marker ${opts.live ? 'compact-lift-marker' : ''} ${failed ? 'failed' : ''} ${highlighted ? 'selected' : ''} ${prominent ? '' : 'minor-shaft'} ${armed ? 'armed' : ''}`,
        action: () => opts.onLift(edge.facility), selected: highlighted,
        label: `${title} · inspect ${lift?.name || edge.facility}${failed ? ' · unavailable' : armed ? ' · set to fail on arrival' : ''}`
      });
      if (edge.facility === failure?.facility && styled) incidentShaft = { button, ...styled, highlighted };
    }
    // Walkways between levels (ramps, stairs, escalators) are drawn under the
    // route, so no leg crosses open air. Their kind comes from the GTFS
    // pathway text; their shape is schematic.
    const linked = new Set();
    for (const edge of station.edges) {
      if (edge.facility || !relevant.has(edge.from) || !relevant.has(edge.to)) continue;
      const a = positions.get(edge.from), b = positions.get(edge.to);
      if (!a || !b || a.floor === b.floor || (!isFocused(a.floor) && !isFocused(b.floor))) continue;
      const key = [edge.from, edge.to].sort().join('>');
      if (linked.has(key)) continue;
      linked.add(key);
      const flat = Math.hypot(b.p.x - a.p.x, b.p.z - a.p.z);
      if (flat < floorHeight * .15) continue;
      const text = `${edge.text || ''} ${edge.sign || ''}`;
      model.add(walkway(a.p, b.p, Math.max(1.4, floorHeight * .2), /escalator/i.test(text) ? 'escalator' : /stair/i.test(text) ? 'stairs' : 'ramp'));
    }
    for (const id of affected) {
      const item = positions.get(id);
      if (!item || !isFocused(item.floor)) continue;
      const position = item.p.clone().add(rise(2.8));
      dot(model, position, grip * 1.1, dependencyMaterial);
      this.marker(position, item.point.name, { className: 'route-marker dependency-marker' });
    }

    const objects = {};
    const traces = {};
    const routePoints = [];
    const endpoints = new Map();
    const alternateKind = series.find(item => item.type === 'plan')?.alternate;
    const alternateLabel = (type, id, from, end) => type !== 'plan' || !alternateKind ? ''
      : alternateKind === 'entrance' && id === from ? 'Other entrance' : alternateKind === 'exit' && id === end ? 'Other exit' : '';
    const interrupted = new THREE.MeshBasicMaterial({ color: color.fast, transparent: true, opacity: .32, depthWrite: false });
    const failedLeg = new THREE.MeshBasicMaterial({ color: color.closed });
    for (const { route, from, type } of series) {
      const group = new THREE.Group();
      objects[type] = group;
      model.add(group);
      const offset = rise({ fast: .68, blocked: .66, plan: 1.55, recovery: 2.48, walked: 2.2, abandoned: .5, fallback: 2.9 }[type]);
      const radius = grip * (type === 'plan' ? 1.55 : type === 'walked' ? 1.3 : type === 'abandoned' ? .95 : 1.1);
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
        const dashed = type === 'fast' || type === 'blocked' || type === 'recovery' || type === 'abandoned' || type === 'fallback';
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
      for (const { a, b } of trace) routePoints.push(a, a.clone().lerp(b, .5), b);
      if (!live && (type === 'plan' || (!series.some(item => item.type === 'plan') && type !== 'recovery'))) {
        for (const id of new Set([from, route.end])) {
          const point = positions.get(id);
          if (!point || !isFocused(point.floor) || affected.has(id)) continue;
          const position = point.p.clone().add(offset);
          dot(group, position, Math.min(grip * 2.35, floorHeight * .075), material);
          if (!endpoints.has(id)) endpoints.set(id, { position, start: id === from, other: alternateLabel(type, id, from, route.end) });
        }
      }
    }
    // Routes on lower floors stay readable through the decks above them: a
    // faint copy of every route mesh draws without depth testing.
    const ghostPaint = new Map();
    for (const [type, group] of Object.entries(objects)) {
      const meshes = [];
      group.traverse(item => { if (item.isMesh) meshes.push(item); });
      for (const mesh of meshes) {
        if (!ghostPaint.has(mesh.material)) ghostPaint.set(mesh.material, new THREE.MeshBasicMaterial({
          color: mesh.material.color, transparent: true, opacity: .5 * mesh.material.opacity, depthTest: false, depthWrite: false }));
        const ghost = new THREE.Mesh(mesh.geometry, ghostPaint.get(mesh.material));
        ghost.position.copy(mesh.position);
        ghost.quaternion.copy(mesh.quaternion);
        // Walked pathways stay readable where the new plan doubles back over them.
        ghost.renderOrder = type === 'walked' ? 3 : 2;
        mesh.parent.add(ghost);
      }
    }
    if (live) this.drawLive(model, positions, live, { rise, grip, floorHeight, isFocused, relevant });
    else if (!opts.compact) {
      // With an alternate entrance the original origin keeps its Start label.
      const original = series.find(item => item.type === 'plan')?.alternate && positions.get(origin);
      if (original && isFocused(original.floor) && !endpoints.has(origin)) {
        endpoints.set(origin, { position: original.p.clone().add(rise(.68)), start: true });
      }
      for (const [id, { position, start, other }] of endpoints) {
        const name = positions.get(id).point.name.replace(/^\d+\s*\|\s*/, '');
        this.marker(position.clone().add(new THREE.Vector3(0, grip, 0)), `${other || (start ? 'Start' : 'End')} · ${name}`,
          { className: `route-marker endpoint-marker ${start ? 'start' : 'end'}` });
      }
    }
    if (failure) {
      const approach = (traces.fast || []).filter(edge => edge.start < failure.prefix);
      const landing = positions.get(failure.before);
      const marker = landing && isFocused(landing.floor) ? this.marker(
        landing.p.clone().add(rise(1.2)), '× Elevator blocked', { className: 'route-marker outage-marker replay-pin-hidden' }) : null;
      const backupRoute = series.find(item => item.type === 'plan')?.route;
      this.replay = {
        objects, marker, incidentShaft,
        approach: replayTrace(model, approach, color.fast, 20),
        detour: replayTrace(model, traces.recovery || [], color.recovery, 22),
        backup: replayTrace(model, traces.plan || [], color.plan, 24),
        prefix: failure.prefix, detourSeconds: series.find(item => item.type === 'recovery')?.route.seconds || 0,
        backupSeconds: backupRoute?.seconds ?? traces.plan?.at(-1)?.finish ?? 0, backedUp: backupRoute?.seconds != null
      };
    }
    // Tall scenery (buildings, garages, trees) fades while it stands on the
    // camera's side of the station, so turning the model never hides a route.
    const fitBox = bounds(fitPoints);
    this.deckBox = bounds([...plates.values()].flatMap(box => [box.min, box.max]));
    this.modelCenter = fitBox.getCenter(new THREE.Vector3());
    const fitSize = fitBox.getSize(new THREE.Vector3());
    this.modelRadius = Math.hypot(fitSize.x, fitSize.z) / 2;
    this.occluders = [];
    // Only the outermost occluder fades: a lot fades with everything on it.
    const nested = item => { for (let up = item.parent; up; up = up.parent) if (up.userData.occluder) return true; return false; };
    model.updateMatrixWorld(true);
    model.traverse(item => { if (item.userData.occluder && !nested(item)) this.occluders.push(item); });
    for (const item of this.occluders) {
      item.userData.box = new THREE.Box3().setFromObject(item);
      item.userData.center = item.userData.box.getCenter(new THREE.Vector3());
      item.traverse(mesh => {
        if (!mesh.isMesh) return;
        // A deck mesh carries one material per face group.
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(material => material.clone()) : mesh.material.clone();
        mesh.userData.base = [mesh.material].flat().map(material => ({ opacity: material.opacity, transparent: material.transparent, depthWrite: material.depthWrite }));
      });
    }
    this.routePoints = routePoints;
    this.abandonedTrace = traces.abandoned || [];
    this.framePoints = focusedPoints.length ? focusedPoints : fitPoints;
    this.frame = bounds(this.framePoints);
    this.bearing = bearing;
    this.lightModel(bounds(fitPoints));
    this.resetView();
    if (opts.camera) this.restoreCamera(opts.camera);
    if (highlighted) {
      const start = positions.get(highlighted.from), end = positions.get(highlighted.to);
      if (start && end) {
        const startWorld = start.p.clone().add(rise(3));
        const endWorld = end.p.clone().add(rise(3));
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
    if (this.occluders?.length) {
      const view = this.camera.position.clone().sub(this.controls.target);
      view.y = 0;
      view.normalize();
      this.camera.updateMatrixWorld();
      const eye = this.camera.position;
      const route = this.routePoints.map(p => ({ s: p.clone().project(this.camera), d: p.distanceTo(eye) }));
      const corner = new THREE.Vector3();
      for (const item of this.occluders) {
        const toward = item.userData.center.clone().sub(this.modelCenter);
        toward.y = 0;
        // On the camera's side of the station (near its middle, or beyond a
        // face the camera looks at), or in front of any part of a route on
        // screen.
        const { box } = item.userData;
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (let n = 0; n < 8; n++) {
          corner.set(n & 1 ? box.max.x : box.min.x, n & 2 ? box.max.y : box.min.y, n & 4 ? box.max.z : box.min.z).project(this.camera);
          x0 = Math.min(x0, corner.x); x1 = Math.max(x1, corner.x); y0 = Math.min(y0, corner.y); y1 = Math.max(y1, corner.y);
        }
        const near = box.distanceToPoint(eye);
        const c = item.userData.center, fit = this.deckBox;
        const fade = toward.dot(view) > this.modelRadius * .3
          || (c.x > fit.max.x && view.x > .8) || (c.x < fit.min.x && view.x < -.8)
          || (c.z > fit.max.z && view.z > .8) || (c.z < fit.min.z && view.z < -.8)
          || route.some(({ s, d }) => d > near && s.x > x0 && s.x < x1 && s.y > y0 && s.y < y1);
        if (item.userData.faded === fade) continue;
        item.userData.faded = fade;
        item.traverse(mesh => {
          if (!mesh.isMesh) return;
          [mesh.material].flat().forEach((material, i) => {
            const base = mesh.userData.base[i];
            material.transparent = fade || base.transparent;
            material.opacity = fade ? .14 : base.opacity;
            material.depthWrite = !fade && base.depthWrite;
            material.needsUpdate = true;
          });
        });
      }
    }
    this.renderer.render(this.scene, this.camera);
    const dependencies = [];
    for (const node of this.anchorNodes) {
      const { element, corners } = node;
      if (corners) {
        const projected = corners.map(corner => ({ corner, at: corner.clone().project(this.camera) }));
        const onScreen = projected.filter(({ at }) => Math.abs(at.x) < .88 && Math.abs(at.y) < .88);
        // Front-most first; the label falls back along its own deck edge.
        node.candidates = (onScreen.length ? onScreen : projected).sort((a, b) => a.at.y - b.at.y);
        node.position = node.candidates[0].corner;
      }
      const { x, y } = node.position.clone().project(this.camera);
      const isLevel = element.classList.contains('level-marker');
      let left = (x + 1) * width * .5;
      if (this.compact && isLevel) left = Math.min(width - 86, Math.max(32, left));
      element.style.left = `${left}px`;
      element.style.top = `${(1 - y) * height * .5}px`;
      element.hidden = Math.abs(x) > 1 || Math.abs(y) > 1;
      if (!element.hidden && element.classList.contains('dependency-marker')) dependencies.push(element);
    }
    // Labels clear of each other, most important first: the outage tag stays
    // put, the failed or inspected lift's tag shifts sideways, start/end
    // labels move up, other lift tags on the routes shift sideways, lift tags
    // off the routes hide. A floor
    // name moves to another point on its own deck's edge, never onto another
    // deck, and is hidden if no point is free (the floor menu still names it).
    const rank = element => element.classList.contains('outage-marker') ? (element.classList.contains('replay-pin-hidden') ? -1 : 0)
      : element.classList.contains('rider-marker') ? .1
      : element.matches('.shaft-marker.failed:not(.compact-lift-marker), .shaft-marker.selected:not(.compact-lift-marker)') ? .2
      : element.classList.contains('endpoint-marker') ? .3
      : element.classList.contains('loss-marker') ? (element.classList.contains('complete') ? .35 : .9)
      : element.classList.contains('fallback-marker') ? .4
      : element.classList.contains('compact-lift-marker') ? 1
      : element.classList.contains('shaft-marker') ? (element.classList.contains('minor-shaft') ? 1 : .5)
      : element.classList.contains('level-marker') ? 3 : -1;
    const taken = [];
    const stageBox = this.stage.getBoundingClientRect();
    // Keep important labels off the abandoned route where there is room.
    // These are screen-space samples only; the model and camera stay put.
    const abandoned = (this.abandonedTrace || []).flatMap(({ a, b }) =>
      [0, .25, .5, .75, 1].map(t => a.clone().lerp(b, t).project(this.camera))
        .filter(p => Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1)
        .map(p => ({ x: stageBox.left + (p.x + 1) * width / 2, y: stageBox.top + (1 - p.y) * height / 2 })));
    const labels = this.anchorNodes.map(({ element }) => element).filter(element => !element.hidden && rank(element) >= 0)
      .sort((a, b) => rank(a) - rank(b));
    const clear = box => !taken.some(other => box.left < other.right + 3 && box.right > other.left - 3 &&
      box.top < other.bottom + 3 && box.bottom > other.top - 3);
    for (const element of labels) {
      const kind = rank(element);
      const node = this.anchorNodes.find(item => item.element === element);
      if (element.classList.contains('compact-lift-marker')) {
        const box = element.getBoundingClientRect();
        if (!clear(box) || box.left < stageBox.left || box.right > stageBox.right || box.top < stageBox.top || box.bottom > stageBox.bottom) {
          element.hidden = true;
        } else taken.push(box);
        continue;
      }
      if (kind === 3 && node.candidates) {
        const box = element.getBoundingClientRect();
        const left0 = parseFloat(element.style.left);
        const top0 = parseFloat(element.style.top);
        const spot = node.candidates.map(({ at }) => {
          let left = (at.x + 1) * width * .5;
          if (this.compact) left = Math.min(width - 86, Math.max(32, left));
          return { left, top: (1 - at.y) * height * .5 };
        }).find(({ left, top }) => Math.abs(left / width * 2 - 1) <= 1 && Math.abs(1 - top / height * 2) <= 1 && clear({
          left: box.left + left - left0, right: box.right + left - left0, top: box.top + top - top0, bottom: box.bottom + top - top0
        }));
        if (!spot) { element.hidden = true; continue; }
        element.style.left = `${spot.left}px`;
        element.style.top = `${spot.top}px`;
        taken.push(element.getBoundingClientRect());
        continue;
      }
      {
        const original = element.getBoundingClientRect();
        const left = parseFloat(element.style.left), top = parseFloat(element.style.top);
        const dx = original.width + 6, dy = original.height + 6;
        const shifts = [[0, 0], [0, -dy], [0, dy], [dx, 0], [-dx, 0],
          [0, -2 * dy], [0, 2 * dy], [dx, -dy], [-dx, -dy], [dx, dy], [-dx, dy]];
        const options = shifts.map(([dx, dy]) => ({ dx, dy, box: {
          left: original.left + dx, right: original.right + dx,
          top: original.top + dy, bottom: original.bottom + dy
        } })).filter(({ box }) => box.left >= stageBox.left && box.right <= stageBox.right &&
          box.top >= stageBox.top && box.bottom <= stageBox.bottom && clear(box));
        if (kind === .2 && abandoned.length) options.sort((a, b) => {
          const score = ({ box }) => abandoned.filter(p => p.x >= box.left - 3 && p.x <= box.right + 3 && p.y >= box.top - 3 && p.y <= box.bottom + 3).length;
          return score(a) - score(b);
        });
        if (options.length) {
          element.style.left = `${left + options[0].dx}px`;
          element.style.top = `${top + options[0].dy}px`;
        } else if (kind > .3) {
          element.hidden = true;
          continue;
        } else {
          // Keep essential labels in the viewport even in a crowded station.
          element.style.left = `${left + Math.max(stageBox.left - original.left, Math.min(0, stageBox.right - original.right))}px`;
          element.style.top = `${top + Math.max(stageBox.top - original.top, Math.min(0, stageBox.bottom - original.bottom))}px`;
        }
      }
      taken.push(element.getBoundingClientRect());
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
