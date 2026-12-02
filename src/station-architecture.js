import * as THREE from 'three';
import { stationDeck } from './station-materials.js';

function palette(opacity) {
  const surface = { transparent: opacity < 1, opacity, depthWrite: opacity === 1 };
  const solid = (color, roughness = .78) => new THREE.MeshStandardMaterial({ ...surface, color, roughness });
  return {
    structure: solid(0x6a8993), facade: solid(0xa3aa9d), roof: solid(0x45626e), metal: solid(0x8a9ca3, .45),
    glass: new THREE.MeshStandardMaterial({ ...surface, color: 0x81b4bf, metalness: .18, roughness: .27,
      transparent: true, opacity: .43 * opacity, depthWrite: false }),
    ballast: solid(0x4e5b62, .96), ties: solid(0x646a67), rail: solid(0xb9c5c7, .43),
    pavement: solid(0x6b797c), city: solid(0x62767c), leaves: solid(0x5c7b65), wood: solid(0x746f61),
    window: solid(0x3e5967, .34), carriage: solid(0xa7b6bd, .47), stripe: solid(0x727d99, .6)
  };
}

function makeAxis(group, alongZ) {
  const vector = (across, y, along) => new THREE.Vector3(alongZ ? across : along, y, alongZ ? along : across);
  const geometry = (width, height, depth) => new THREE.BoxGeometry(alongZ ? width : depth, height, alongZ ? depth : width);
  function block(material, across, y, along, width, height, depth) {
    const mesh = new THREE.Mesh(geometry(width, height, depth), material);
    mesh.position.copy(vector(across, y, along));
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }
  return { vector, geometry, block, across: point => alongZ ? point.x : point.z, along: point => alongZ ? point.z : point.x };
}

export function buildGroundStation(center, width, depth, floorHeight, { entrance, platformArea, opacity, textures }) {
  const group = new THREE.Group();
  group.position.copy(center);
  const alongZ = depth >= width;
  const axis = makeAxis(group, alongZ);
  const { block } = axis;
  const paint = palette(opacity);
  const span = alongZ ? width : depth;
  const run = alongZ ? depth : width;
  const target = axis.vector(alongZ ? platformArea.x : platformArea.z, 0, alongZ ? platformArea.z : platformArea.x);
  const railSign = axis.across(target) >= axis.across(entrance) ? 1 : -1;
  const platformStart = Math.min(span / 2 - 4, Math.max(-span / 2 + 2, railSign * axis.across(target) - 7));
  const platformWidth = span / 2 - platformStart;
  const platformCenter = railSign * (platformStart + platformWidth / 2);
  const mappedSpan = alongZ ? platformArea.depth : platformArea.width;
  const platformLength = Math.min(run - 5, Math.max(mappedSpan, run * .70));
  const targetAlong = axis.along(target);
  const platformAlong = THREE.MathUtils.clamp(targetAlong, (platformLength - run) / 2 + 1, (run - platformLength) / 2 - 1);
  const trackLength = Math.min(run + 8, platformLength + 20);
  const roadWidth = THREE.MathUtils.clamp(span * .39, 18, 30);
  const roadAcross = -railSign * (span / 2 + roadWidth / 2 + .5);

  group.add(stationDeck(axis.vector(platformCenter, .14, platformAlong),
    alongZ ? platformWidth : platformLength, alongZ ? platformLength : platformWidth, Math.max(5, floorHeight * .45),
    { use: 'platform', opacity, textures, tactileSide: railSign }));
  group.add(stationDeck(axis.vector(roadAcross, -.48, 0), alongZ ? roadWidth : run, alongZ ? run : roadWidth, floorHeight,
    { use: 'street', opacity, textures }));

  const ballastWidth = 25;
  block(paint.ballast, railSign * (span / 2 + ballastWidth / 2), -.68, platformAlong, ballastWidth, 1, trackLength);
  for (const offset of [6.8, 17.8]) {
    const across = railSign * (span / 2 + offset);
    const ties = new THREE.InstancedMesh(axis.geometry(6.7, .36, 1.1), paint.ties, Math.floor(trackLength / 3.25));
    for (let i = 0; i < ties.count; i++) {
      const p = axis.vector(across, -.04, platformAlong + (i + .5) * 3.25 - trackLength / 2);
      ties.setMatrixAt(i, new THREE.Matrix4().makeTranslation(p.x, p.y, p.z));
    }
    group.add(ties);
    for (const side of [-1, 1]) block(paint.rail, across + side * 2.2, .23, platformAlong, .42, .42, trackLength);
  }

  const coachAcross = railSign * (span / 2 + 17.8);
  const coachLength = Math.min(42, trackLength * .41);
  const coachAlong = platformAlong - (trackLength - coachLength) * .34;
  block(paint.structure, coachAcross, .9, coachAlong, 6.1, 1.3, coachLength * .92);
  block(paint.carriage, coachAcross, 3.9, coachAlong, 7.1, 5, coachLength);
  block(paint.roof, coachAcross, 6.47, coachAlong, 6.8, .55, coachLength * .98);
  block(paint.stripe, coachAcross, 2.37, coachAlong, 7.18, .62, coachLength * .96);
  for (const side of [-1, 1]) {
    for (let i = -2; i <= 2; i++) {
      block(paint.window, coachAcross + side * 3.57, 4.6, coachAlong + i * coachLength * .169, .10, 1.43, coachLength * .114);
    }
  }

  const canopyAlong = platformAlong - platformLength * .30;
  const canopyWidth = Math.min(16, platformWidth * .75);
  const canopyAcross = platformCenter - railSign * platformWidth * .09;
  const canopyLength = platformLength * .28;
  for (const acrossOffset of [-1, 1]) {
    for (const alongOffset of [-1, 1]) {
      block(paint.structure, canopyAcross + acrossOffset * canopyWidth * .41, 3.5,
        canopyAlong + alongOffset * canopyLength * .41, .70, 7, .70).castShadow = opacity === 1;
    }
  }
  block(paint.roof, canopyAcross, 7.25, canopyAlong, canopyWidth, .72, canopyLength).castShadow = opacity === 1;
  block(paint.metal, canopyAcross, 7.81, canopyAlong, canopyWidth * .98, .25, canopyLength * .98);

  const doorwayAlong = THREE.MathUtils.clamp(axis.along(entrance), -run / 2 + 6, run / 2 - 6);
  const doorwayAcross = THREE.MathUtils.clamp(axis.across(entrance), -span / 2 + 5, span / 2 - 5);
  for (const side of [-1, 1]) {
    block(paint.structure, doorwayAcross + side * 4.6, 2.7, doorwayAlong, .7, 5.4, .7);
    block(paint.glass, doorwayAcross + side * 4.5, 2.25, doorwayAlong, .18, 4.5, 5.6);
  }
  block(paint.roof, doorwayAcross, 5.28, doorwayAlong, 10.8, .65, 7.8).castShadow = opacity === 1;
  block(paint.facade, -railSign * (span / 2 - .8), 1.05, 0, 1.6, 2.1, run * .79);

  const outer = -railSign * (span / 2 + roadWidth);
  block(paint.pavement, outer - railSign * 8, -1.77, 0, 17, 1.5, run * 1.07);
  for (const [index, offset] of [-.34, -.15, .07, .28].entries()) {
    const across = outer - railSign * 12.3;
    const along = offset * run;
    const height = [9, 15, 11, 17][index];
    const frontage = Math.min(25, run * .15);
    block(paint.city, across, height / 2 - 1, along, 15, height, frontage);
    block(paint.roof, across, height - .63, along, 15.4, .55, frontage + .4);
    block(paint.facade, across, .1, along, 15.28, 1.5, frontage + .28);
    for (let row = 3; row < height - 3; row += 3.4) {
      for (const side of [-1, 1]) {
        for (const bay of [-.26, 0, .26]) {
          block(paint.window, across + side * 7.54, row, along + bay * frontage, .12, 1.1, frontage * .19);
        }
      }
    }
  }
  for (const along of [-.44, -.25, -.05, .18, .39].map(fraction => fraction * run)) {
    const across = outer - railSign * 2.35;
    block(paint.wood, across, 1.2, along, .52, 3.7, .52);
    const tree = new THREE.Mesh(new THREE.IcosahedronGeometry(2.4, 1), paint.leaves);
    tree.position.copy(axis.vector(across, 3.8, along));
    tree.scale.y = 1.34;
    group.add(tree);
  }

  const points = [
    axis.vector(roadAcross - railSign * roadWidth / 2, 0, -run / 2),
    axis.vector(roadAcross - railSign * roadWidth / 2, 0, run / 2),
    axis.vector(railSign * (span / 2 + ballastWidth), 0, platformAlong + trackLength / 2),
    axis.vector(railSign * (span / 2 + ballastWidth), 0, platformAlong - trackLength / 2)
  ].map(point => point.add(center));
  return { group, points };
}

export function buildUpperStation(center, width, depth, use, opacity, groundY) {
  const group = new THREE.Group();
  group.position.copy(center);
  const alongZ = depth >= width;
  const { block } = makeAxis(group, alongZ);
  const paint = palette(opacity);
  const span = alongZ ? width : depth;
  const run = alongZ ? depth : width;
  const inset = span / 2 - 1.2;
  block(paint.facade, inset, .54, 0, .72, 1.08, run - 2.5);
  block(paint.glass, inset, 1.8, 0, .25, 1.5, run - 3);
  block(paint.metal, inset, 2.63, 0, .38, .23, run - 2.5);
  if (groundY != null && center.y > groundY + 3) {
    const below = center.y - groundY - 1.1;
    for (const along of [-.38, .36].map(fraction => fraction * run)) {
      block(paint.structure, inset * .93, -below / 2 - .3, along, 1.30, below, 1.30);
      block(paint.metal, inset * .93, -below, along, 2.45, .85, 2.45);
    }
  }
  if (use === 'terminal') {
    const inner = inset - span * .28;
    for (const along of [-.39, -.03].map(fraction => fraction * run)) {
      block(paint.structure, inset, 4.1, along, .76, 8.2, .76).castShadow = opacity === 1;
      block(paint.structure, inner, 4.1, along, .76, 8.2, .76).castShadow = opacity === 1;
      block(paint.metal, (inset + inner) / 2, 8.3, along, span * .29, .45, .65);
    }
    for (const across of [inset, inner]) block(paint.roof, across, 8.49, -run * .21, .66, .64, run * .42);
    block(paint.glass, (inset + inner) / 2, 8.59, -run * .21, span * .278, .25, run * .414);
  }
  return group;
}
