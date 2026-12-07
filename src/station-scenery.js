import * as THREE from 'three';
import { stationDeck } from './station-materials.js';

// Schematic scenery around the GTFS decks: tracks, trains, buses, tunnels,
// viaducts, streets, garages and a few landmarks. GTFS records levels, places
// and pathways, not buildings, so none of this is measured geometry and none
// of it feeds routing; the page labels it as schematic scenery. What is drawn
// follows the feed where it can: the line a platform serves (from its GTFS
// name or level), whether a level lies below, at or above the street, and
// whether it is a busway, bridge or garage level.

export const lineColors = {
  red: 0xda291c, orange: 0xed8b00, blue: 0x003da5, green: 0x00843d, mattapan: 0xda291c,
  silver: 0x8f9aa0, commuter: 0x80276c, bus: 0xf2b230
};
const railModes = new Set(['red', 'orange', 'blue', 'green', 'mattapan', 'commuter']);

// Places that sit beside water or an airfield. Shown as context only.
const landmarks = {
  'place-aport': 'airport', 'place-aqucl': 'harbor', 'place-chmnl': 'river', 'place-spmnl': 'river',
  'place-rbmnl': 'beach', 'place-wondl': 'beach', 'place-bmmnl': 'beach'
};

function lineOf(text = '') {
  if (/Commuter Rail(?! Shuttle)/i.test(text)) return 'commuter';
  if (/\bbus|berth|shuttle|drop-off/i.test(text)) return 'bus';
  if (/Silver Line|\bSL\d|Design Center|Chelsea/i.test(text)) return 'silver';
  if (/Mattapan/i.test(text)) return 'mattapan';
  if (/Orange Line|Forest Hills|Oak Grove/i.test(text)) return 'orange';
  if (/Blue Line|Bowdoin|Wonderland/i.test(text)) return 'blue';
  if (/Green Line|Copley|Kenmore|Lechmere|Medford\/Tufts|Union Square|Boston College|Cleveland Circle|Riverside|Heath Street|& North|Loop Platform/i.test(text)) return 'green';
  if (/Red Line|Ashmont|Braintree|Alewife/i.test(text)) return 'red';
  return null;
}

export const overlapArea = (r, q) => Math.max(0, Math.min(r.x1, q.x1) - Math.max(r.x0, q.x0)) *
  Math.max(0, Math.min(r.z1, q.z1) - Math.max(r.z0, q.z0));

function hash(text) {
  let value = 2166136261;
  for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), 16777619) >>> 0;
  return value;
}

// What the feed says about a station: the line each platform serves, the
// street level, and any landmark.
export function stationTraits(station) {
  const platforms = station.points.filter(point => point.kind === 'Platform');
  const named = point => /Red Line|Orange Line|Blue Line|Green Line|Silver Line|Commuter Rail|Bus/i.test(point.level || '')
    ? lineOf(point.level) : lineOf(point.name);
  const tally = new Map();
  for (const point of platforms) {
    const mode = named(point);
    if (railModes.has(mode) && mode !== 'commuter') tally.set(mode, (tally.get(mode) || 0) + 1);
  }
  const hasCommuter = platforms.some(point => named(point) === 'commuter');
  const main = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] || (hasCommuter ? 'commuter' : null) ||
    (platforms.some(point => named(point) === 'silver') ? 'silver' : null);
  const modes = new Map(platforms.map(point => {
    let mode = named(point);
    if (!mode && /\bTrack \d/i.test(point.name)) mode = main;
    return [point.id, mode];
  }));
  const floors = new Map();
  for (const point of station.points) {
    if (point.kind === 'Entrance' && point.floor != null) floors.set(point.floor, (floors.get(point.floor) || 0) + 1);
  }
  const streetFloor = [...floors].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
  // Busways, garages and parking the feed names (berths, entrance names).
  // Only their existence and level come from GTFS; where they are drawn is schematic.
  const busFloors = new Set(), garageFloors = new Set(), parkingFloors = new Set();
  for (const point of station.points) {
    const floor = point.floor ?? streetFloor;
    if (point.kind === 'Platform' && /\b(busway|berth|bus)\b/i.test(point.name) && !/shuttle/i.test(point.name)) busFloors.add(floor);
    if (point.kind === 'Entrance' && /\b(bus|buses|busway)\b/i.test(point.name)) busFloors.add(floor);
    if (/garage/i.test(point.name)) garageFloors.add(floor);
    else if (/parking/i.test(point.name)) parkingFloors.add(floor);
  }
  return { modes, main, streetFloor, busFloors, garageFloors, parkingFloors,
    landmark: landmarks[station.id] || null, seed: hash(station.id) };
}

function kit(group, alongZ, opacity) {
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const round = new THREE.CylinderGeometry(1, 1, 1, 14);
  const surface = { transparent: opacity < 1, opacity, depthWrite: opacity === 1 };
  const cache = new Map();
  const paint = (color, roughness = .78, metalness = 0) => {
    const key = `${color}:${roughness}:${metalness}`;
    if (!cache.has(key)) cache.set(key, new THREE.MeshStandardMaterial({ ...surface, color, roughness, metalness }));
    return cache.get(key);
  };
  const glass = new THREE.MeshStandardMaterial({ color: 0x8fbcc6, roughness: .22, metalness: .2,
    transparent: true, opacity: .4 * opacity, depthWrite: false });
  const water = new THREE.MeshStandardMaterial({ color: 0x4f86a0, roughness: .62, metalness: 0,
    transparent: true, opacity: .9 * opacity, depthWrite: false });
  const v = (across, y, along) => new THREE.Vector3(alongZ ? across : along, y, alongZ ? along : across);
  const size = (w, h, d) => new THREE.Vector3(alongZ ? w : d, h, alongZ ? d : w);
  const shadows = opacity === 1;
  function box(material, across, y, along, w, h, d, parent = group) {
    const mesh = new THREE.Mesh(unit, material);
    mesh.position.copy(v(across, y, along));
    mesh.scale.copy(size(w, h, d));
    mesh.castShadow = shadows && h > .4;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }
  // Many identical boxes (windows, ties, cars) in one draw call.
  function boxes(material, list, parent = group) {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(unit, material, list.length);
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    list.forEach(([across, y, along, w, h, d], index) => mesh.setMatrixAt(index, matrix.compose(v(across, y, along), quaternion, size(w, h, d))));
    mesh.receiveShadow = true;
    parent.add(mesh);
  }
  function post(material, across, y, along, radius, height, parent = group) {
    const mesh = new THREE.Mesh(round, material);
    mesh.position.copy(v(across, y, along));
    mesh.scale.set(radius, height, radius);
    mesh.castShadow = shadows;
    parent.add(mesh);
    return mesh;
  }
  return { paint, glass, water, v, box, boxes, post, round };
}

// A train standing at a platform: subway cars, a two-car light-rail train,
// a single trolley, or a commuter locomotive with bi-level coaches.
function train(k, mode, across, along, length, u) {
  const stripe = k.paint(lineColors[mode], .55);
  const dark = k.paint(0x22323b, .3, .2);
  const under = k.paint(0x2f3a40, .8);
  const roofPaint = k.paint(0x8e999e, .6, .2);
  const base = -.15 + .8 * u;
  const commuter = mode === 'commuter';
  const light = mode === 'green' || mode === 'mattapan';
  const body = k.paint(commuter ? 0xbcc5ca : light ? 0xe9ebe3 : 0xcdd4d8, .45, .35);
  const width = (commuter ? 7 : light ? 5.6 : 6.2) * u;
  const height = (commuter ? 6.8 : light ? 4.7 : 5.1) * u;
  const cars = mode === 'mattapan' ? 1 : light ? 2 : commuter ? 3 : THREE.MathUtils.clamp(Math.round(length / (22 * u)), 2, 6);
  const gap = (light ? .5 : 1.2) * u;
  const carLength = (length - gap * (cars - 1)) / cars;
  const windows = [];
  for (let car = 0; car < cars; car++) {
    const center = along - length / 2 + carLength / 2 + car * (carLength + gap);
    const locomotive = commuter && car === 0;
    k.box(under, across, base + .6 * u, center, width * .88, 1.2 * u, carLength * .9);
    k.box(locomotive ? k.paint(0x5d4a63, .5, .3) : body, across, base + 1.2 * u + height / 2, center, width, height, carLength);
    k.box(roofPaint, across, base + 1.2 * u + height + .25 * u, center, width * .92, .5 * u, carLength * .96);
    k.box(stripe, across, base + 1.2 * u + height * (commuter ? .12 : .28), center, width * 1.01, height * (commuter ? .14 : .17), carLength * .985);
    // Window band, then doors over it on both sides.
    const rows = commuter && !locomotive ? [.48, .76] : [.62];
    for (const row of rows) k.box(dark, across, base + 1.2 * u + height * row, center, width * 1.015, height * (commuter ? .17 : .24), carLength * (locomotive ? .3 : .86));
    if (!locomotive) {
      const doors = commuter ? 2 : light ? 2 : 3;
      for (let door = 0; door < doors; door++) {
        const at = center + (door - (doors - 1) / 2) * carLength / doors;
        windows.push([across, base + 1.2 * u + height * .42, at, width * 1.02, height * .62, 1.5 * u]);
      }
    }
    if (light) {
      // Pantograph on the roof.
      const top = base + 1.2 * u + height + .5 * u;
      k.box(k.paint(0x3b464c, .5, .5), across, top + .9 * u, center, width * .5, .14 * u, .14 * u);
      for (const sign of [-1, 1]) k.box(k.paint(0x3b464c, .5, .5), across, top + .45 * u, center + sign * .5 * u, .14 * u, 1 * u, .14 * u);
    }
  }
  k.boxes(k.paint(commuter ? 0x9aa5ab : 0xa9b3b7, .5, .3), windows);
  // Cab windscreens at both ends.
  for (const end of [-1, 1]) k.box(dark, across, base + 1.2 * u + height * .62, along + end * (length / 2 + .05 * u), width * .8, height * .32, .3 * u);
  return base + 1.2 * u + height;
}

function bus(k, mode, across, along, u, articulated) {
  const length = (articulated ? 36 : 24) * u;
  const width = 5 * u, height = 5.2 * u;
  const body = k.paint(mode === 'silver' ? 0xc3cacd : 0xf1efe6, .45, mode === 'silver' ? .45 : .1);
  const stripe = k.paint(lineColors[mode === 'silver' ? 'silver' : 'bus'], .5);
  const dark = k.paint(0x22323b, .3, .2);
  const y = .9 * u;
  k.box(body, across, y + height / 2, along, width, height, length);
  k.box(stripe, across, y + height * .2, along, width * 1.01, height * .14, length * .99);
  k.box(dark, across, y + height * .62, along, width * 1.015, height * .28, length * .9);
  k.box(dark, across, y + height * .55, along + length / 2, width * .86, height * .5, .25 * u);
  k.box(k.paint(0x9aa4a8, .6, .3), across, y + height + .35 * u, along - length * .1, width * .6, .7 * u, length * .3);
  if (articulated) k.box(k.paint(0x3a454b, .8), across, y + height * .5, along, width * .96, height * .9, 1 * u);
  const wheel = k.paint(0x1d2327, .9);
  for (const at of articulated ? [-.38, -.05, .38] : [-.32, .3]) {
    for (const sign of [-1, 1]) k.box(wheel, across + sign * width * .44, y * .9, along + at * length, .6 * u, 1.8 * u, 1.8 * u);
  }
}

function car(list, across, along, u, color) {
  list.push([across, .7 * u, along, 3.4 * u, 1.3 * u, 7.6 * u, color], [across, 1.75 * u, along - .3 * u, 3 * u, 1.1 * u, 4.2 * u, 0x2b3940]);
}

function drawCars(k, list) {
  for (const color of new Set(list.map(item => item[6]))) {
    k.boxes(k.paint(color, .4, .3), list.filter(item => item[6] === color).map(item => item.slice(0, 6)));
  }
}

// Tall scenery goes in its own group, which the scene fades while it stands
// between the camera and the station (see StationScene.draw).
function occluder(parent) {
  const group = new THREE.Group();
  group.userData.occluder = true;
  parent.add(group);
  return group;
}

function building(k, across, along, w, h, d, u, color, facing, parent, base = 0) {
  const body = k.paint(color, .85);
  const g = occluder(parent);
  g.position.y = base;
  k.box(body, across, h / 2 - .2, along, w, h, d, g);
  k.box(k.paint(0x5d6f78, .7), across, h + .1 * u, along, w * 1.02, .5 * u, d * 1.02, g);
  k.box(k.paint(0x46535a, .7), across, .6 * u, along, w * 1.01, 1.4 * u, d * 1.01, g);
  const windows = [];
  const storey = 3.4 * u;
  for (let y = storey; y < h - storey * .6; y += storey) {
    for (let bay = -2; bay <= 2; bay++) {
      windows.push([across + facing * w * .505, y, along + bay * d * .18, .1 * u, 1.3 * u, d * .12]);
      windows.push([across - facing * w * .505, y, along + bay * d * .18, .1 * u, 1.3 * u, d * .12]);
    }
  }
  k.boxes(k.paint(0x3f5866, .3, .3), windows, g);
  return g;
}

function tree(k, across, along, u, parent, base = 0) {
  const g = occluder(parent);
  g.position.y = base;
  k.box(k.paint(0x6d6455, .9), across, 1.6 * u, along, .5 * u, 3.4 * u, .5 * u, g);
  const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(2.3 * u, 1), k.paint(0x5e7f66, .9));
  crown.position.copy(k.v(across, 4.6 * u, along));
  crown.scale.y = 1.3;
  crown.castShadow = true;
  g.add(crown);
  return g;
}

function airliner(k, group, across, along, u) {
  const white = k.paint(0xf1f4f5, .4, .1);
  const accent = k.paint(0x3f6e8c, .5);
  const grey = k.paint(0xb4bec3, .5, .3);
  const plane = new THREE.Group();
  plane.position.copy(k.v(across, 0, along));
  const length = 44 * u, radius = 2.4 * u;
  const fuselage = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length - radius * 2, 6, 14), white);
  fuselage.rotation.x = Math.PI / 2;
  fuselage.position.y = radius + 1.6 * u;
  fuselage.castShadow = true;
  plane.add(fuselage);
  const add = (material, x, y, z, w, h, d, rotate = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.rotation.y = rotate;
    mesh.castShadow = true;
    plane.add(mesh);
  };
  add(accent, 0, radius * 1.15 + 1.6 * u, 0, radius * 2.04, .5 * u, length * .8);
  for (const side of [-1, 1]) {
    add(grey, side * 9 * u, 1.9 * u, 1.5 * u, 17 * u, .45 * u, 5.5 * u, side * .28);
    add(grey, side * 3.6 * u, 2.2 * u, -length * .43, 7 * u, .35 * u, 2.6 * u, side * .3);
    const engine = new THREE.Mesh(new THREE.CylinderGeometry(1 * u, 1 * u, 3.4 * u, 12), grey);
    engine.rotation.x = Math.PI / 2;
    engine.position.set(side * 6 * u, 1.1 * u, 3.6 * u);
    plane.add(engine);
  }
  add(accent, 0, radius * 2 + 3.6 * u, -length * .42, .5 * u, 7 * u, 5 * u);
  for (const z of [-.08, .38]) add(k.paint(0x2a3237, .9), 0, .7 * u, z * length, 1 * u, 1.4 * u, 1 * u);
  // Nose toward the station, wings across the apron.
  plane.rotation.y = k.v(0, 0, 1).z !== 0 ? 0 : Math.PI / 2;
  group.add(plane);
}

// Dresses one GTFS deck. Returns the group and the points the camera should
// keep in view (track beds and road edges, never buildings).
export function dressDeck(deck, ctx) {
  const { center, width, length, floor, items, use, level, opacity, gapAbove, first } = deck;
  const { traits, floorHeight, streetY, textures, view } = ctx;
  const u = floorHeight / 24;
  const group = new THREE.Group();
  group.position.copy(center);
  const alongZ = length >= width;
  const k = kit(group, alongZ, opacity);
  const span = alongZ ? width : length;
  const run = alongZ ? length : width;
  const across = p => alongZ ? p.x - center.x : p.z - center.z;
  const along = p => alongZ ? p.z - center.z : p.x - center.x;
  const relation = floor < traits.streetFloor - .2 ? 'below' : floor > traits.streetFloor + .2 ? 'above' : 'grade';
  const room = Math.min(gapAbove, floorHeight * 1.6) - 1.4;
  const points = [];
  const keep = (a, b) => points.push(k.v(a, 0, b).add(center));
  let random = traits.seed + Math.round(floor * 97);
  const rand = () => ((random = (Math.imul(1664525, random) + 1013904223) >>> 0) / 2 ** 32);
  const sideOf = list => {
    const mean = list.reduce((sum, item) => sum + across(item.p), 0) / list.length;
    const spread = Math.max(...list.map(item => across(item.p))) - Math.min(...list.map(item => across(item.p)));
    return Math.abs(mean) < span * .1 && spread < span * .2 ? 0 : Math.sign(mean) || 1;
  };
  const used = new Set();
  // The side of the deck facing away from the default camera: tall things
  // (buildings, landmarks) go there so they never stand in front of a route.
  const behind = -(Math.sign(alongZ ? view.x : view.z) || 1);
  let tactileSide = 1;
  // How far out each side is already taken (tracks, bus lanes).
  const extent = { 1: span / 2, [-1]: span / 2 };
  // Ground rectangles in world x/z. Every deck footprint, track bed and bus
  // lane is reserved; optional scenery (roads, buildings, water, parking) is
  // placed only where it overlaps none of them, and buildings and water also
  // stay outside the whole station's footprint, so nothing stands on, under or
  // in front of a level when the model is turned.
  const rect = (a, b, w, d, pad = 0) => {
    const c = k.v(a, 0, b).add(center);
    const sx = (alongZ ? w : d) / 2 + pad, sz = (alongZ ? d : w) / 2 + pad;
    return { x0: c.x - sx, x1: c.x + sx, z0: c.z - sz, z1: c.z + sz, y: center.y };
  };
  const reserved = ctx.reserved || [];
  const deckRects = ctx.decks || [];
  const hull = ctx.hull;
  const free = (r, { hullPad = null } = {}) => !deckRects.some(q => overlapArea(r, q) > 1e-3) &&
    !reserved.some(q => overlapArea(r, q) > 1e-3) &&
    (hullPad == null || !hull || overlapArea(r, { x0: hull.x0 - hullPad, x1: hull.x1 + hullPad, z0: hull.z0 - hullPad, z1: hull.z1 + hullPad }) <= 1e-3);
  // How much of a bed on one side would lie under higher levels.
  const coveredFrom = r => [...deckRects, ...reserved].filter(q => q.y > center.y + .5).reduce((sum, q) => sum + overlapArea(r, q), 0);
  const beds = [];
  const extras = [];
  const wallTile = k.paint(0xdcd6c6, .7);
  const concrete = k.paint(0x8d979a, .9);
  const trim = lineColors[traits.main] ?? 0x5e7680;

  // Tunnel wall and portals for a trackway below the street.
  const tunnel = (outer, bedCenter, bedWidth, trackLength, sign) => {
    // A wall on the camera side is cut low, like a section drawing, so it
    // never hides the platform.
    const height = sign === behind ? Math.max(3 * u, Math.min(10 * u, room)) : 1.6 * u;
    k.box(wallTile, outer + sign * .6 * u, height / 2 - .2, 0, 1.2 * u, height, trackLength);
    k.box(k.paint(trim, .6), outer + sign * .02 * u, height * .62, 0, .3 * u, .9 * u, trackLength * .98);
    for (const end of [-1, 1]) {
      k.box(concrete, bedCenter, height / 2 - .2, end * (trackLength / 2 + .8 * u), bedWidth + 2.4 * u, height, 1.6 * u);
      if (sign === behind) k.box(k.paint(0x10171b, .95), bedCenter, height * .42 - .2, end * (trackLength / 2 + .85 * u), bedWidth - 1.2 * u, height * .82, 1.7 * u);
    }
  };
  const piers = (acrossAt, from, spacing) => {
    const depth = from - (streetY - center.y);
    if (depth < 2) return;
    const count = Math.max(2, Math.round(run / spacing) + 1);
    for (let i = 0; i < count; i++) {
      const at = (i / (count - 1) - .5) * (run - 4 * u);
      k.post(concrete, acrossAt, from - depth / 2, at, .9 * u, depth);
    }
  };

  // A junction on a platform level serves the line the GTFS level names
  // ("Silver Line platforms"); only an unnamed level falls back to the
  // station's main line, and never on a deck whose stops already name theirs.
  const namedStops = items.some(item => traits.modes.get(item.point.id));
  const levelMode = lineOf(level || '') || (namedStops ? null : traits.main);
  // Rail platforms: two tracks beside the deck on the platform side (one on
  // each side for an island platform) and a train at the platform.
  const platforms = items.filter(item => item.point.kind === 'Platform' || item.finish === 'platform')
    .map(item => ({ ...item, mode: traits.modes.get(item.point.id) || (item.finish === 'platform' ? levelMode : null) }));
  const railStops = platforms.filter(item => railModes.has(item.mode));
  const busStops = platforms.filter(item => item.mode === 'bus' || item.mode === 'silver');
  let railSides = [], railMode = null;
  if (railStops.length) {
    let side = sideOf(railStops);
    const tracksPerSide = side === 0 ? 1 : 2;
    const trackLength = run + (relation === 'below' ? 2 : 14) * u;
    const bedOf = sign => rect(sign * (span / 2 + (tracksPerSide * 11 * u + 3 * u) / 2), 0, tracksPerSide * 11 * u + 3 * u, trackLength);
    // Which side the tracks run on is schematic: when a higher level would
    // hide them, they go to the side it leaves open.
    if (side !== 0 && coveredFrom(bedOf(side)) > 0 && coveredFrom(bedOf(-side)) < coveredFrom(bedOf(side)) * .5) side = -side;
    const sides = side === 0 ? [-1, 1] : [side];
    railSides = sides;
    // The lines on each side: the stops nearest that side, most common first.
    const tallyModes = list => [...list.reduce((map, item) => map.set(item.mode, (map.get(item.mode) || 0) + 1), new Map())]
      .sort((a, b) => b[1] - a[1]).map(([mode]) => mode);
    const allModes = tallyModes(railStops);
    railMode = allModes[0];
    const modesOn = sign => {
      const near = sides.length === 1 ? railStops : railStops.filter(item => Math.sign(across(item.p)) === sign);
      const list = tallyModes(near.length ? near : railStops);
      return [...list, ...allModes.filter(mode => !list.includes(mode))];
    };
    const stopAlong = THREE.MathUtils.clamp(railStops.reduce((sum, item) => sum + along(item.p), 0) / railStops.length, -run * .2, run * .2);
    sides.forEach((sign, index) => {
      used.add(sign);
      const [mode, otherMode] = modesOn(sign);
      const bedWidth = tracksPerSide * 11 * u + 3 * u;
      const bedCenter = sign * (span / 2 + bedWidth / 2);
      const outer = sign * (span / 2 + bedWidth);
      const bed = bedOf(sign);
      reserved.push(bed);
      beds.push(bed);
      const bedTop = -.15;
      if (index === 0) tactileSide = sign;
      if (relation === 'above') {
        // The viaduct stands over a street at the GTFS street level.
        const ground = streetY - center.y;
        if (bedTop - ground > 4 * u) {
          group.add(stationDeck(k.v(bedCenter, ground - .25, 0), alongZ ? bedWidth + 10 * u : trackLength, alongZ ? trackLength : bedWidth + 10 * u,
            floorHeight, { use: 'road', opacity, textures }));
        }
        k.box(concrete, bedCenter, bedTop - 1.4 * u, 0, bedWidth + 1.2 * u, 2.4 * u, trackLength);
        piers(bedCenter, bedTop - 2.6 * u, 22 * u);
        k.box(concrete, outer + sign * .3 * u, bedTop + .9 * u, 0, .6 * u, 1.8 * u, trackLength);
      }
      k.box(k.paint(relation === 'below' ? 0x59636a : 0x4e5b62, .96), bedCenter, bedTop - .5 * u, 0, bedWidth, 1 * u, trackLength);
      const ties = [];
      for (let t = 0; t < tracksPerSide; t++) {
        const at = sign * (span / 2 + 1.5 * u + 5.5 * u + t * 11 * u);
        for (let i = 0; i < Math.floor(trackLength / (3.25 * u)); i++) {
          ties.push([at, bedTop + .18 * u, (i + .5) * 3.25 * u - trackLength / 2, 6.7 * u, .36 * u, 1.1 * u]);
        }
        for (const rail of [-1, 1]) k.box(k.paint(0xb9c5c7, .4, .6), at + rail * 2.2 * u, bedTop + .57 * u, 0, .42 * u, .42 * u, trackLength);
        if (mode === 'green' && relation !== 'below') {
          for (let i = 0; i < 3; i++) {
            const mast = (i - 1) * trackLength * .4;
            k.box(k.paint(0x55626a, .6, .4), sign * (span / 2 + bedWidth - .6 * u), bedTop + 5.6 * u, mast, .5 * u, 11 * u, .5 * u);
            k.box(k.paint(0x55626a, .6, .4), at + sign * 1.5 * u, bedTop + 10.6 * u, mast, Math.abs(span / 2 + bedWidth - .6 * u - Math.abs(at)) * 2 + 2 * u, .3 * u, .3 * u);
          }
          k.box(k.paint(0x2b3338, .5, .5), at, bedTop + 10.3 * u, 0, .12 * u, .12 * u, trackLength);
        }
      }
      k.boxes(k.paint(0x646a67, .9), ties);
      const nearTrack = sign * (span / 2 + 7 * u);
      const trainLength = Math.min(trackLength * .78, (mode === 'commuter' ? 70 : mode === 'mattapan' ? 14 : mode === 'green' ? 44 : 96) * u);
      const trainAlong = THREE.MathUtils.clamp(stopAlong, -(trackLength - trainLength) / 2, (trackLength - trainLength) / 2);
      train(k, mode, nearTrack, trainAlong, trainLength, u);
      // A second line sharing the platform level waits on the far track.
      if (tracksPerSide === 2 && otherMode) {
        const farLength = Math.min(trackLength * .78, (otherMode === 'commuter' ? 70 : otherMode === 'mattapan' ? 14 : otherMode === 'green' ? 44 : 96) * u);
        train(k, otherMode, nearTrack + sign * 11 * u, THREE.MathUtils.clamp(-trainAlong, -(trackLength - farLength) / 2, (trackLength - farLength) / 2), farLength, u);
      }
      if (relation === 'below') tunnel(outer, bedCenter, bedWidth, trackLength, sign);
      else if (relation === 'grade') {
        // Fence on the far side of the tracks.
        const fence = [];
        for (let i = 0; i <= Math.floor(trackLength / (6 * u)); i++) fence.push([outer - sign * .3 * u, 1.2 * u, i * 6 * u - trackLength / 2, .25 * u, 2.4 * u, .25 * u]);
        k.boxes(k.paint(0x55626a, .6, .4), fence);
        k.box(k.paint(0x55626a, .6, .4), outer - sign * .3 * u, 2.2 * u, 0, .15 * u, .15 * u, trackLength);
      }
      if (relation !== 'below') {
        // Shelter along the platform edge.
        const canopyLength = Math.min(run * .45, 40 * u);
        const canopyAcross = sign * (span / 2 - 4.2 * u);
        for (const end of [-1, 1]) k.box(k.paint(0x5f7d88, .6, .3), canopyAcross, 3.4 * u, stopAlong + end * canopyLength * .42, .5 * u, 6.8 * u, .5 * u);
        k.box(k.paint(0x587784, .6, .2), canopyAcross, 6.9 * u, stopAlong, 7 * u, .45 * u, canopyLength);
        k.box(k.glass, canopyAcross - sign * 3.2 * u, 3.6 * u, stopAlong, .2 * u, 4 * u, canopyLength * .9);
      }
      extent[sign] = Math.abs(outer) + (relation === 'below' ? 1.2 * u : 0);
      keep(outer, -trackLength / 2);
      keep(outer, trackLength / 2);
    });
  }

  // Busways: a bus lane beside the deck, buses at the berths and a shelter.
  if (busStops.length) {
    let side = sideOf(busStops) || 1;
    if (used.has(side)) side = -side;
    const laneOf = sign => rect(sign * (span / 2 + 7.5 * u), 0, 15 * u, run);
    if (!used.has(side) && !used.has(-side) && coveredFrom(laneOf(side)) > 0 && coveredFrom(laneOf(-side)) < coveredFrom(laneOf(side)) * .5) side = -side;
    if (!used.has(side)) {
      used.add(side);
      reserved.push(laneOf(side));
      beds.push(laneOf(side));
      const silver = busStops.some(item => item.mode === 'silver');
      const laneWidth = 15 * u;
      const laneCenter = side * (span / 2 + laneWidth / 2);
      tactileSide = railStops.length ? tactileSide : side;
      if (relation === 'below') {
        k.box(k.paint(0x59636a, .96), laneCenter, -.65, 0, laneWidth, 1, run + 2 * u);
        tunnel(side * (span / 2 + laneWidth), laneCenter, laneWidth, run + 2 * u, side);
      } else {
        group.add(stationDeck(k.v(laneCenter, -.48, 0), alongZ ? laneWidth : run, alongZ ? run : laneWidth, floorHeight,
          { use: 'road', opacity, textures }));
      }
      const slots = [...new Set(busStops.map(item => Math.round(along(item.p) / (30 * u))))];
      // A second bus waits down the lane when only one berth is on the deck.
      const berths = slots.length > 1 ? slots.slice(0, 3) : [slots[0], slots[0] + (slots[0] * 30 * u > 0 ? -1.4 : 1.4)];
      berths.forEach((slot, index) => {
        const at = THREE.MathUtils.clamp(slot * 30 * u, -run / 2 + 15 * u, run / 2 - 15 * u);
        bus(k, silver ? 'silver' : 'bus', laneCenter + side * 1.5 * u, at + index * 4 * u, u, silver);
        const shelter = side * (span / 2 - 2.8 * u);
        k.box(k.paint(0x587784, .6, .2), shelter, 5.6 * u, at, 5 * u, .4 * u, 14 * u);
        k.box(k.glass, shelter - side * 2.2 * u, 2.9 * u, at, .2 * u, 5.2 * u, 13 * u);
        for (const end of [-1, 1]) k.box(k.paint(0x5f7d88, .6, .3), shelter - side * 2.2 * u, 2.8 * u, at + end * 6.6 * u, .4 * u, 5.6 * u, .4 * u);
      });
      extent[side] = span / 2 + laneWidth + (relation === 'below' ? 1.2 * u : 0);
      keep(side * (span / 2 + laneWidth), -run / 2);
      keep(side * (span / 2 + laneWidth), run / 2);
    }
  }

  const levelName = level || '';
  const street = use === 'street' || /street/i.test(levelName) || floor === traits.streetFloor;
  if (/garage/i.test(levelName)) {
    // Parking level: cars along both long edges, columns and parapets.
    const cars = [];
    for (const sign of [-1, 1]) {
      for (let at = -run / 2 + 6 * u; at < run / 2 - 6 * u; at += 9 * u) {
        if (rand() < .78) car(cars, sign * (span / 2 - 5 * u), at, u, [0x9aa8b0, 0x5d6d7a, 0xc9ccc8, 0x7b3d3a, 0x334b63, 0xe0ddd2][Math.floor(rand() * 6)]);
      }
      k.box(concrete, sign * (span / 2 - .4 * u), .7 * u, 0, .8 * u, 1.6 * u, run - 1);
    }
    drawCars(k, cars);
    for (const a of [-1, 1]) for (const b of [-1, 0, 1]) k.box(concrete, a * (span / 2 - 1 * u), Math.min(room, 6 * u) / 2, b * (run / 2 - 1 * u), 1.4 * u, Math.min(room, 6 * u), 1.4 * u);
  } else if (/bridge/i.test(levelName)) {
    // Footbridge: glass parapets and side girders.
    for (const sign of [-1, 1]) {
      k.box(k.glass, sign * (span / 2 - .3 * u), 1.6 * u, 0, .2 * u, 3 * u, run - 1);
      k.box(k.paint(0x6a7f88, .5, .5), sign * (span / 2 - .3 * u), 3.2 * u, 0, .4 * u, .3 * u, run - 1);
      k.box(k.paint(0x5b6c74, .7, .3), sign * (span / 2 - .5 * u), -2.4 * u, 0, 1 * u, 3 * u, run);
    }
  } else if (street && !railStops.length) {
    // Street level: the station entrances, a road on a free side, and a row
    // of buildings and trees beyond it.
    const entrances = items.filter(item => item.point.kind === 'Entrance').slice(0, 3);
    for (const item of entrances) {
      const a = THREE.MathUtils.clamp(across(item.p), -span / 2 + 5 * u, span / 2 - 5 * u);
      const b = THREE.MathUtils.clamp(along(item.p), -run / 2 + 5 * u, run / 2 - 5 * u);
      for (const sign of [-1, 1]) {
        k.box(k.paint(0x5f7d88, .6, .3), a + sign * 4.4 * u, 2.6 * u, b, .6 * u, 5.2 * u, .6 * u);
        k.box(k.glass, a + sign * 4.4 * u, 2.3 * u, b, .18 * u, 4.4 * u, 6 * u);
      }
      k.box(k.paint(0x587784, .55, .25), a, 5.3 * u, b, 10 * u, .5 * u, 7.4 * u);
      k.box(k.paint(0x2d4a55, .5), a + 5.6 * u, 3 * u, b + 3.6 * u, .5 * u, 6 * u, .5 * u);
      k.box(k.paint(trim, .5), a + 5.6 * u, 6.4 * u, b + 3.6 * u, 1.6 * u, 1.6 * u, .4 * u);
    }
    if (!(traits.landmark && first)) {
      const side = behind;
      extras.push({ phase: 3, run: () => {
        // The road takes the far side if it can, else the near side, at the
        // deck edge or set back behind a strip of sidewalk.
        const roadWidth = 20 * u;
        for (const roadSide of [side, -side]) {
          if (used.has(roadSide)) continue;
          for (const offset of [0, 8 * u, 16 * u]) {
            const inner = extent[roadSide] + .5 + offset;
            const roadCenter = roadSide * (inner + roadWidth / 2);
            const r = rect(roadCenter, 0, roadWidth, run);
            const gap = offset ? rect(roadSide * (inner - offset / 2), 0, offset, run) : null;
            if (!free(r) || (gap && !free(gap))) continue;
            used.add(roadSide);
            reserved.push(r);
            if (gap) {
              reserved.push(gap);
              group.add(stationDeck(k.v(roadSide * (inner - offset / 2), -.48, 0), alongZ ? offset : run, alongZ ? run : offset,
                floorHeight, { use: 'street', opacity, textures }));
            }
            group.add(stationDeck(k.v(roadCenter, -.48, 0), alongZ ? roadWidth : run, alongZ ? run : roadWidth, floorHeight,
              { use: 'road', opacity, textures }));
            const traffic = [];
            for (const lane of [-1, 1]) if (rand() < .8) car(traffic, roadCenter + lane * roadWidth * .2, (rand() - .5) * run * .7, u, [0x6e8796, 0xc9ccc8, 0x7b3d3a][Math.floor(rand() * 3)]);
            drawCars(k, traffic);
            extent[roadSide] = inner + roadWidth;
            keep(roadSide * (extent[roadSide] - .5), -run / 2);
            keep(roadSide * (extent[roadSide] - .5), run / 2);
            return;
          }
        }
      } });
      // Buildings and trees beyond the road, outside the whole station: on
      // the far side, else the near side; where neither has room next to the
      // street, beside the street over the lower levels.
      extras.push({ phase: 4, run: () => {
        const blocks = THREE.MathUtils.clamp(Math.floor(run / (24 * u)), 2, 5);
        const palette = [0xa58776, 0xc4bba8, 0x8fa5ae, 0xb3a690, 0x9b8f86];
        for (let i = 0; i < blocks; i++) {
          const frontage = run / blocks * .78;
          const at = (i + .5) * run / blocks - run / 2;
          const height = (8 + rand() * 12) * u;
          const color = palette[Math.floor(rand() * palette.length)];
          const attempt = () => {
            for (const s of [side, -side]) for (const push of [0, 8 * u, 16 * u, 26 * u]) {
              const outer = s * (extent[s] + .5 + push);
              const r = rect(outer + s * 9 * u, at, 15 * u, frontage, .5 * u);
              if (!free(r, { hullPad: 2 * u })) continue;
              // A building set back from the road stands on a sidewalk that
              // reaches back to it, never on nothing.
              const plinth = push ? rect(s * (extent[s] + .5 + push / 2), at, push, frontage) : null;
              if (plinth && !free(plinth)) continue;
              // The sidewalk, building and tree fade together as one lot.
              const lot = occluder(group);
              if (plinth) {
                reserved.push(plinth);
                lot.add(stationDeck(k.v(s * (extent[s] + .5 + (push + 17 * u) / 2), -.48, at), alongZ ? push + 17 * u : run / blocks,
                  alongZ ? run / blocks : push + 17 * u, floorHeight, { use: 'street', opacity, textures }));
              }
              reserved.push(r);
              building(k, outer + s * 9 * u, at, 15 * u, height, frontage, u, color, s, lot);
              if (free(rect(outer + s * 1.6 * u, at + run / blocks * .45, 3 * u, 3 * u), { hullPad: u })) tree(k, outer + s * 1.6 * u, at + run / blocks * .45, u, lot);
              return true;
            }
            // No room outside the station's bounds. A building never stands
            // over a level or a GTFS pathway: first beside the street in a
            // corner no level covers, else beyond the station, joined to the
            // street by a narrow sidewalk that may pass over lower levels
            // (as the street deck itself does) but never over a pathway.
            const offRoute = r => !(ctx.paths || []).some(([ax, az, bx, bz]) => {
              for (let t = 0; t <= 1; t += .05) {
                const x = ax + t * (bx - ax), z = az + t * (bz - az);
                if (x > r.x0 - 2 * u && x < r.x1 + 2 * u && z > r.z0 - 2 * u && z < r.z1 + 2 * u) return true;
              }
              return false;
            });
            const overLevels = r => [...deckRects, ...reserved].some(q => overlapArea(r, q) > 1e-3);
            const throughLevels = r => [...deckRects, ...reserved].some(q => q.y > center.y - .5 && overlapArea(r, q) > 1e-3);
            for (const s of [side, -side]) for (const push of [0, 8 * u, 16 * u]) {
              const outer = s * (extent[s] + .5 + push);
              const walk = push + 17 * u;
              const pavement = rect(s * (extent[s] + .5 + walk / 2), at, walk, run / blocks);
              if (overLevels(pavement) || !offRoute(pavement)) continue;
              reserved.push(pavement);
              const lot = occluder(group);
              lot.add(stationDeck(k.v(s * (extent[s] + .5 + walk / 2), -.48, at), alongZ ? walk : run / blocks,
                alongZ ? run / blocks : walk, floorHeight, { use: 'street', opacity, textures }));
              building(k, outer + s * 9 * u, at, 15 * u, height, frontage, u, color, s, lot);
              tree(k, outer + s * 1.6 * u, at + frontage * .42, u, lot);
              return true;
            }
            for (const s of [side, -side]) for (const push of [10 * u, 20 * u, 32 * u, 46 * u]) {
              const a = s * (extent[s] + .5 + push + 9 * u);
              const block = rect(a, at, 20 * u, frontage * 1.1, .5 * u);
              const link = rect(s * (extent[s] + .5 + push / 2), at, push + 1 * u, 6 * u);
              if (!free(block, { hullPad: 2 * u }) || throughLevels(link) || !offRoute(link)) continue;
              reserved.push(block, link);
              const lot = occluder(group);
              lot.add(stationDeck(k.v(s * (extent[s] + .5 + push / 2), -.48, at), alongZ ? push + 1 * u : 6 * u,
                alongZ ? 6 * u : push + 1 * u, floorHeight, { use: 'street', opacity, textures }));
              lot.add(stationDeck(k.v(a, -.48, at), alongZ ? 20 * u : frontage * 1.1, alongZ ? frontage * 1.1 : 20 * u,
                floorHeight, { use: 'street', opacity, textures }));
              building(k, a + s * 1.5 * u, at, 15 * u, height, frontage, u, color, s, lot);
              tree(k, a - s * 7.6 * u, at + frontage * .4, u, lot);
              return true;
            }
            return false;
          };
          attempt();
        }
      } });
    }
  } else if (relation === 'below' && !railStops.length && !busStops.length) {
    // Underground lobby or passage: a tiled wall with the line's trim and
    // columns at the corners.
    const sign = behind;
    const height = Math.max(2.5 * u, Math.min(7 * u, room));
    k.box(wallTile, sign * (span / 2 + .6 * u), height / 2 - .2, 0, 1.2 * u, height, run);
    k.box(k.paint(trim, .6), sign * (span / 2 + .02 * u), height * .6, 0, .3 * u, .8 * u, run * .98);
    for (const a of [-1, 1]) for (const b of [-1, 1]) k.box(concrete, a * (span / 2 - 1 * u), height / 2 - .2, b * (run / 2 - 1 * u), 1.4 * u, height, 1.4 * u);
  }
  if (relation === 'above' && streetY != null && !railStops.length) {
    for (const sign of [-1, 1]) piers(sign * (span / 2 - 2 * u), -.5 - Math.max(1.2, floorHeight * .17), 26 * u);
  }

  // A busway the feed names on this level (a berth or an entrance "Buses")
  // that the route does not reach: a bus lane with buses and a shelter island.
  if (traits.busFloors.has(floor) && !busStops.length) extras.push({ phase: 1, run: () => {
    const laneWidth = 15 * u, island = 5 * u;
    for (const sign of [-behind, behind]) {
      if (used.has(sign)) continue;
      for (const offset of [0, 6 * u, 14 * u]) {
        const inner = extent[sign] + .5 + offset;
        const r = rect(sign * (inner + (island + laneWidth) / 2), 0, island + laneWidth, run);
        if (!free(r)) continue;
        used.add(sign);
        reserved.push(r);
        beds.push(r);
        group.add(stationDeck(k.v(sign * (inner + island / 2 - offset / 2), -.48, 0), alongZ ? island + offset : run, alongZ ? run : island + offset,
          floorHeight, { use: 'street', opacity, textures }));
        const laneCenter = sign * (inner + island + laneWidth / 2);
        group.add(stationDeck(k.v(laneCenter, -.52, 0), alongZ ? laneWidth : run, alongZ ? run : laneWidth, floorHeight, { use: 'road', opacity, textures }));
        const stops = run > 70 * u ? [-.24, .2] : [0];
        stops.forEach((f, index) => {
          const at = f * run;
          bus(k, 'bus', laneCenter - sign * 1.5 * u, at, u, index === 1);
          const shelter = sign * (inner + island / 2);
          k.box(k.paint(0x587784, .6, .2), shelter, 5.6 * u, at, 4.4 * u, .4 * u, 14 * u);
          k.box(k.glass, shelter - sign * 1.8 * u, 2.9 * u, at, .2 * u, 5.2 * u, 13 * u);
          for (const end of [-1, 1]) k.box(k.paint(0x5f7d88, .6, .3), shelter - sign * 1.8 * u, 2.8 * u, at + end * 6.6 * u, .4 * u, 5.6 * u, .4 * u);
          k.box(k.paint(lineColors.bus, .5), shelter + sign * 1.6 * u, 6.6 * u, at + 7.4 * u, .3 * u, 1.6 * u, 1.6 * u);
          k.post(k.paint(0x3b464c, .5, .5), shelter + sign * 1.6 * u, 3.3 * u, at + 7.4 * u, .14 * u, 6.6 * u);
        });
        extent[sign] = inner + island + laneWidth;
        keep(sign * extent[sign], -run / 2);
        keep(sign * extent[sign], run / 2);
        return;
      }
    }
  } });

  // A parking garage or surface lot the feed names on this level, beside the station.
  const garage = traits.garageFloors.has(floor), lot = traits.parkingFloors.has(floor);
  if (garage || lot) extras.push({ phase: 2, run: () => {
    // One per station, however many levels name it.
    if (ctx.parked) return;
    const w = garage ? 30 * u : 26 * u;
    const d = THREE.MathUtils.clamp(run * .6, 36 * u, 64 * u);
    // Set apart from the station, so it stands on the lowest level's ground.
    const ground = Math.min(streetY ?? center.y, ...deckRects.map(item => item.y)) - center.y;
    for (const sign of [behind, -behind]) for (const push of [3 * u, 12 * u, 24 * u, 38 * u]) for (const shift of [0, -run * .3, run * .3]) {
      const a = sign * (extent[sign] + push + w / 2);
      const r = rect(a, shift, w, d, u);
      if (!free(r, { hullPad: 2 * u })) continue;
      reserved.push(r);
      ctx.parked = true;
      const asphalt = k.paint(0x4a545a, .95), line = k.paint(0xe3e6df, .8);
      const palette = [0x9aa8b0, 0x5d6d7a, 0xc9ccc8, 0x7b3d3a, 0x334b63, 0xe0ddd2];
      const cars = [], bays = [];
      const levels = garage ? 2 : 1, storey = 4.6 * u;
      const holder = garage ? occluder(group) : group;
      for (let level = 0; level < levels; level++) {
        const y = ground + level * storey;
        const first = cars.length;
        if (level === 0) k.box(asphalt, a, y - .45, shift, w, .5, d);
        else k.box(concrete, a, y - .3 * u, shift, w, .6 * u, d, holder);
        for (const row of [-1, 1]) for (let b = -d / 2 + 4 * u; b < d / 2 - 4 * u; b += 4.6 * u) {
          bays.push([a + row * w * .3, y - .18 + .02, shift + b - 2.3 * u, w * .38, .04, .2 * u]);
          if (rand() < .72) car(cars, a + row * w * .3, shift + b, u, palette[Math.floor(rand() * palette.length)]);
        }
        for (let i = first; i < cars.length; i++) cars[i][1] += y - .2;
        if (level) for (const row of [-1, 1]) k.box(concrete, a + row * (w / 2 - .3 * u), y + .7 * u, shift, .6 * u, 1.4 * u, d, holder);
      }
      k.boxes(line, bays);
      for (const color of new Set(cars.map(item => item[6]))) {
        k.boxes(k.paint(color, .4, .3), cars.filter(item => item[6] === color).map(item => item.slice(0, 6)), holder);
      }
      if (garage) {
        // Columns and the rooftop parapet; the cars above sit on their slab.
        for (const row of [-1, 0, 1]) for (const b of [-1, 0, 1]) k.box(concrete, a + row * (w / 2 - 1 * u), ground + storey - .3 * u, shift + b * (d / 2 - 1 * u), 1.2 * u, storey * 2, 1.2 * u, holder);
        k.box(concrete, a, ground + storey * 2 - .3 * u, shift, w, .6 * u, d, holder);
        for (const row of [-1, 1]) k.box(concrete, a + row * (w / 2 - .3 * u), ground + storey * 2 + .5 * u, shift, .6 * u, 1.4 * u, d, holder);
        k.box(k.paint(0x2f5f9e, .5), a - sign * (w / 2 + .1 * u), ground + storey * 1.5, shift, .3 * u, 3 * u, 3 * u, holder);
      } else {
        for (const end of [-1, 1]) {
          k.post(k.paint(0x55626a, .6, .4), a, ground + 3.6 * u, shift + end * d * .3, .2 * u, 7.2 * u);
          tree(k, a + sign * (w / 2 - 1.5 * u), shift + end * (d / 2 - 2 * u), u, group, ground);
        }
        k.box(k.paint(0x2f5f9e, .5), a - sign * (w / 2 - .5 * u), ground + 5 * u, shift + d / 2 - 2 * u, .3 * u, 2.4 * u, 2.4 * u);
        k.post(k.paint(0x55626a, .6, .4), a - sign * (w / 2 - .5 * u), ground + 2 * u, shift + d / 2 - 2 * u, .15 * u, 4 * u);
      }
      return;
    }
  } });

  // Fare gates where GTFS records both sides of a fare line on this level.
  const paid = items.find(item => /\bpaid side of fare gates/i.test(item.point.name) && !/unpaid/i.test(item.point.name));
  const unpaid = items.find(item => /unpaid side of fare gates/i.test(item.point.name));
  if (paid && unpaid) {
    const pa = across(paid.p), pb = along(paid.p), ua = across(unpaid.p), ub = along(unpaid.p);
    const ma = THREE.MathUtils.clamp((pa + ua) / 2, -span / 2 + 4 * u, span / 2 - 4 * u);
    const mb = THREE.MathUtils.clamp((pb + ub) / 2, -run / 2 + 10 * u, run / 2 - 10 * u);
    const spreadAlong = Math.abs(pa - ua) >= Math.abs(pb - ub);
    const gates = 5, pitch = 3.2 * u;
    const cabinet = k.paint(0x6c7f88, .5, .4), cap = k.paint(trim, .5);
    const at = off => spreadAlong ? [ma, mb + off] : [ma + off, mb];
    const dims = (flow, line) => spreadAlong ? [flow, line] : [line, flow];
    for (let g = 0; g <= gates; g++) {
      const [a, b] = at((g - gates / 2) * pitch);
      const [w, d] = dims(3.6 * u, .7 * u);
      k.box(cabinet, a, 1.3 * u - .2, b, w, 2.6 * u, d);
      k.box(cap, a, 2.7 * u - .2, b, w * 1.03, .2 * u, d * 1.15);
      if (g < gates) {
        const [pa2, pb2] = at((g - gates / 2 + .5) * pitch);
        const [gw, gd] = dims(.15 * u, pitch * .7);
        k.box(k.glass, pa2, 1.7 * u, pb2, gw, 1.8 * u, gd);
      }
    }
    // Two ticket machines on the unpaid side.
    const toward = Math.sign(spreadAlong ? ua - pa : ub - pb) || 1;
    for (const end of [-1, 1]) {
      const [a, b] = at(end * (gates / 2 + 2) * pitch);
      const [ta, tb] = spreadAlong ? [a + toward * 3 * u, b] : [a, b + toward * 3 * u];
      if (Math.abs(ta) > span / 2 - 1.5 * u || Math.abs(tb) > run / 2 - 1.5 * u) continue;
      k.box(k.paint(0x2f5f78, .5, .3), ta, 2.1 * u - .2, tb, 1.6 * u, 4.2 * u, 1.6 * u);
      k.box(k.glass, ta, 3 * u, tb, 1.7 * u, 1.2 * u, 1.7 * u);
    }
  }

  // Platform furniture: benches, bins and line signs; columns underground.
  if (railStops.length && span > 16 * u) {
    const rowA = railSides.length === 2 ? 0 : railSides[0] * (span / 2 - 8 * u);
    const wood = k.paint(0x8a6a4a, .7), metal = k.paint(0x3c4a50, .5, .5);
    const line = k.paint(lineColors[railMode] ?? trim, .5);
    let n = 0;
    for (let b = -run / 2 + 10 * u; b < run / 2 - 8 * u; b += 22 * u, n++) {
      k.box(wood, rowA, 1.1 * u, b, 1.6 * u, .35 * u, 4.6 * u);
      k.box(wood, rowA - (railSides[0] || 1) * .7 * u, 1.9 * u, b, .25 * u, 1.3 * u, 4.6 * u);
      for (const end of [-1, 1]) k.box(metal, rowA, .5 * u, b + end * 1.9 * u, 1.4 * u, 1 * u, .25 * u);
      k.post(metal, rowA, .9 * u, b + 5 * u, .55 * u, 1.8 * u);
      if (relation === 'below') {
        const h = Math.max(4 * u, Math.min(room, 10 * u));
        k.box(concrete, rowA, h / 2 - .2, b + 11 * u, 1.3 * u, h, 1.3 * u);
        k.box(line, rowA, Math.min(h - 1.2 * u, 6.4 * u), b + 11 * u, 1.5 * u, 1.3 * u, 4.4 * u);
      } else if (n % 2 === 0) {
        k.post(metal, rowA, 3.4 * u, b + 11 * u, .15 * u, 6.8 * u);
        k.box(line, rowA, 6.4 * u, b + 11 * u, .3 * u, 1.4 * u, 4.2 * u);
      }
    }
  }

  // Large open decks: a plaza at or above the street, a column hall below
  // it, kept clear of every GTFS place and pathway on the level.
  if (span > 36 * u && run > 36 * u && !/garage|bridge/i.test(levelName)) {
    const nearPath = (x, z, r) => (ctx.paths || []).some(([ax, az, bx, bz]) => {
      const dx = bx - ax, dz = bz - az, length = dx * dx + dz * dz;
      const t = length ? THREE.MathUtils.clamp(((x - ax) * dx + (z - az) * dz) / length, 0, 1) : 0;
      return Math.hypot(ax + t * dx - x, az + t * dz - z) < r;
    });
    const nearPoint = (x, z, r) => items.some(item => Math.hypot(item.p.x - x, item.p.z - z) < r);
    const benchRow = railStops.length ? (railSides.length === 2 ? 0 : railSides[0] * (span / 2 - 8 * u)) : null;
    const pitch = Math.max(17 * u, Math.sqrt(span * run / 30)), margin = 7 * u;
    const outdoors = use === 'street' || /street/i.test(levelName);
    const columnHeight = Math.max(7 * u, Math.min(room, 16 * u));
    const cladding = k.paint(0x9aa5aa, .7), wood = k.paint(0x8a6a4a, .7), metal = k.paint(0x3c4a50, .5, .5);
    let n = 0;
    for (let a = -span / 2 + margin; a <= span / 2 - margin; a += pitch) {
      for (let b = -run / 2 + margin; b <= run / 2 - margin; b += pitch, n++) {
        if (benchRow != null && Math.abs(a - benchRow) < 6 * u) continue;
        const p = k.v(a, 0, b).add(center);
        if (nearPath(p.x, p.z, 5 * u) || nearPoint(p.x, p.z, 6 * u)) continue;
        if (relation === 'below' && !outdoors) {
          if (n % 2) continue;
          k.box(cladding, a, columnHeight / 2 - .2, b, 1.6 * u, columnHeight, 1.6 * u);
          k.box(cladding, a, columnHeight - .2 - .4 * u, b, 3.2 * u, .8 * u, 3.2 * u);
          k.box(k.paint(trim, .5), a, Math.min(columnHeight * .5, 6 * u), b, 1.75 * u, .8 * u, 1.75 * u);
          for (const end of [-1, 1]) k.box(wood, a + end * 2.6 * u, 1.1 * u, b, 1.4 * u, .35 * u, 4 * u);
        } else if (!outdoors) {
          // Indoors (a lobby or platform above ground): benches and information totems.
          if (n % 2) for (const end of [-1, 1]) k.box(wood, a, 1.1 * u, b + end * 1.8 * u, 4.4 * u, .35 * u, 1.4 * u);
          else {
            k.box(k.paint(trim, .5), a, 2.2 * u - .2, b, 1 * u, 4.4 * u, 2.2 * u);
            k.box(k.paint(0x203038, .3, .2), a, 3 * u, b, 1.08 * u, 1.8 * u, 1.8 * u);
          }
        } else if (n % 3 === 0 && !railStops.length) {
          k.box(concrete, a, .6 * u, b, 4.6 * u, 1.4 * u, 4.6 * u);
          k.box(k.paint(0x5b4c3c, .95), a, 1.35 * u, b, 4 * u, .15 * u, 4 * u);
          tree(k, a, b, u, group, 1.2 * u);
        } else if (n % 3 === 1) {
          for (const end of [-1, 1]) {
            k.box(wood, a, 1.1 * u, b + end * 1.8 * u, 4.4 * u, .35 * u, 1.4 * u);
            k.box(wood, a, 1.9 * u, b + end * 2.4 * u, 4.4 * u, 1.2 * u, .25 * u);
          }
        } else {
          k.post(metal, a, 4 * u, b, .18 * u, 8 * u);
          k.box(metal, a + .8 * u, 8 * u, b, 1.8 * u, .25 * u, .3 * u);
          k.box(k.paint(0xf4e6bd, .3), a + 1.6 * u, 7.75 * u, b, 1 * u, .3 * u, 1 * u);
        }
      }
    }
  }

  // Street trees along the free long edges of a large open deck.
  if (relation === 'grade' && span > 40 * u && (railStops.length || busStops.length)) {
    for (const sign of [-1, 1]) {
      if (used.has(sign)) continue;
      for (let b = -run / 2 + 8 * u; b < run / 2 - 6 * u; b += 16 * u) tree(k, sign * (span / 2 - 3 * u), b, u, group);
    }
  }

  // Landmarks go on the street-level deck, on a side nothing else uses.
  if (traits.landmark && first) {
    const side = behind;
    const near = extent[side] + 4 * u;
    if (traits.landmark === 'airport') {
      const apronWidth = 70 * u;
      k.box(k.paint(0x9aa3a6, .9), side * (near + apronWidth / 2), -.75, 0, apronWidth, .9, Math.max(run * 1.3, 90 * u));
      k.box(k.paint(0xe2c047, .6), side * (near + apronWidth * .55), -.28, 0, .5 * u, .06, Math.max(run * 1.2, 80 * u));
      airliner(k, group, side * (near + apronWidth * .5), -run * .12, u * 1.5);
      const terminal = side * (near + apronWidth + 12 * u);
      k.box(k.paint(0xb9c3c6, .5, .2), terminal, 5 * u, 0, 22 * u, 10.4 * u, Math.max(run, 70 * u));
      k.box(k.paint(0x587784, .6, .2), terminal, 10.4 * u, 0, 24 * u, .8 * u, Math.max(run, 70 * u) * 1.02);
      k.box(k.glass, terminal - side * 11.2 * u, 5 * u, 0, .4 * u, 8.4 * u, Math.max(run, 70 * u) * .96);
      k.post(k.paint(0xb9c3c6, .5, .2), terminal, 15 * u, Math.max(run, 70 * u) * .42, 2 * u, 30 * u);
      k.post(k.glass, terminal, 31.5 * u, Math.max(run, 70 * u) * .42, 4 * u, 3 * u);
      k.post(k.paint(0x587784, .6), terminal, 33.4 * u, Math.max(run, 70 * u) * .42, 4.4 * u, .8 * u);
      keep(side * (near + apronWidth * .8), 0);
    } else extras.push({ phase: 2, run: () => {
      // Water is a thin sheet beside the station, never
      // under or over a level, and only as long as the station.
      const beach = traits.landmark === 'beach';
      const shoreWidth = beach ? 12 * u : 4 * u, waterWidth = 40 * u;
      const reach = THREE.MathUtils.clamp(run * 1.3, 90 * u, 150 * u);
      // At the lowest level's height, so from no angle does it rise over a level.
      const ground = Math.min(streetY ?? center.y, ...deckRects.map(item => item.y)) - center.y;
      for (const sign of [side, -side]) for (const push of [0, 10 * u, 20 * u, 32 * u, 46 * u]) {
        const inner = extent[sign] + 4 * u + push;
        const r = rect(sign * (inner + (shoreWidth + waterWidth) / 2), 0, shoreWidth + waterWidth, reach);
        if (!free(r, { hullPad: 3 * u })) continue;
        reserved.push(r);
        k.box(k.paint(beach ? 0xd9c99f : 0x9a9c92, .95), sign * (inner + shoreWidth / 2), ground - .55, 0, shoreWidth, .7, reach * .94);
        k.box(k.water, sign * (inner + shoreWidth + waterWidth / 2), ground - .95, 0, waterWidth, .3, reach);
        if (!beach) k.box(concrete, sign * (inner + shoreWidth - .3 * u), ground - .1, 0, .6 * u, 1.2 * u, reach * .94);
        keep(sign * (inner + shoreWidth), 0);
        return;
      }
    } });
  }
  return { group, points, tactileSide, beds, extras };
}
