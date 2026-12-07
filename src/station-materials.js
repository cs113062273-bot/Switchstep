import * as THREE from 'three';

export function pointFinish(point) {
  if (/\b(street|sidewalk)\b/i.test(point.level)) return 'street';
  if (/\b(mezzanine|concourse)\b/i.test(point.level)) return 'mezzanine';
  if (/\bbus (terminal|gate|platform)/i.test(point.level)) return 'terminal';
  if (/\b(platforms?|tracks?)\b/i.test(point.level)) return 'platform';
  if (point.kind === 'Platform' && !/\b(bus|shuttle)\b/i.test(point.name)) return 'platform';
  return null;
}

function surfaceTexture(renderer, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const context = canvas.getContext('2d');
  let seed = 5069;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  paint(context, random);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return texture;
}

function paverTexture(renderer, { colors, grout, columns, rows, stagger = false, speckle = 2800 }) {
  return surfaceTexture(renderer, (context, random) => {
    const width = 256 / columns;
    const height = 256 / rows;
    context.fillStyle = grout;
    context.fillRect(0, 0, 256, 256);
    for (let row = 0; row < rows; row++) {
      const offset = stagger && row % 2 ? width / 2 : 0;
      for (let column = 0; column < columns; column++) {
        const x = column * width + offset;
        const y = row * height;
        context.fillStyle = colors[Math.floor(random() * colors.length)];
        context.fillRect(x + 1.5, y + 1.5, width - 3, height - 3);
        if (x + width > 256) context.fillRect(x - 254.5, y + 1.5, width - 3, height - 3);
      }
    }
    for (let i = 0; i < speckle; i++) {
      const x = random() * 256;
      const y = random() * 256;
      const shift = stagger && Math.floor(y / height) % 2 ? width / 2 : 0;
      if ((x + shift) % width < 3 || y % height < 3) continue;
      context.fillStyle = random() > .5 ? '#f1efde2c' : '#1f272e2e';
      context.fillRect(x, y, 1 + random() * 1.8, .45 + random());
    }
  });
}

export function stationTextures(renderer) {
  const asphalt = surfaceTexture(renderer, (context, random) => {
    context.fillStyle = '#3c454b';
    context.fillRect(0, 0, 256, 256);
    for (let grain = 0; grain < 9800; grain++) {
      context.fillStyle = random() > .53 ? '#a3afb459' : '#141c234e';
      context.fillRect(random() * 256, random() * 256, .7 + random() * 2.3, .75 + random() * 1.4);
    }
  });
  const sidewalk = paverTexture(renderer, {
    colors: ['#9ba6a7', '#899596', '#a5adac'], grout: '#535f65', columns: 2, rows: 4
  });
  const platform = paverTexture(renderer, {
    colors: ['#afb7b7', '#a2b1b8', '#bdc4c4', '#b2bdc3'], grout: '#677a86', columns: 2, rows: 5, stagger: true
  });
  const limestone = paverTexture(renderer, {
    colors: ['#c4a67d', '#d3bb93', '#b9946e', '#cdb18b', '#dbc6a0'], grout: '#766653', columns: 4, rows: 4
  });
  const terminal = paverTexture(renderer, {
    colors: ['#5e8387', '#628a8e', '#6b9292', '#537982'], grout: '#394f56', columns: 4, rows: 2, stagger: true
  });
  const tactile = surfaceTexture(renderer, context => {
    context.fillStyle = '#a67a31';
    context.fillRect(0, 0, 256, 256);
    context.fillStyle = '#d9ac43';
    context.fillRect(3, 3, 250, 250);
    for (let y = 16; y < 256; y += 32) {
      for (let x = 16; x < 256; x += 32) {
        context.beginPath();
        context.arc(x + 1, y + 2, 7.5, 0, Math.PI * 2);
        context.fillStyle = '#8f632b';
        context.fill();
        context.beginPath();
        context.arc(x, y, 6, 0, Math.PI * 2);
        context.fillStyle = '#efd07b';
        context.fill();
      }
    }
  });
  const concrete = surfaceTexture(renderer, (context, random) => {
    context.fillStyle = '#7b8588';
    context.fillRect(0, 0, 256, 256);
    for (let patch = 0; patch < 32; patch++) {
      const x = 20 + random() * 216;
      const y = 20 + random() * 216;
      const radius = Math.min(x, y, 256 - x, 256 - y, 18 + random() * 34);
      const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, random() > .5 ? '#dce2d329' : '#28353738');
      gradient.addColorStop(1, '#0000');
      context.fillStyle = gradient;
      context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    for (let grain = 0; grain < 9000; grain++) {
      context.fillStyle = random() > .5 ? '#f5f4e030' : '#26353949';
      context.fillRect(random() * 256, random() * 256, 1 + random() * 2, 1);
    }
  });
  return { asphalt, sidewalk, platform, limestone, terminal, tactile, concrete };
}

const deckFinishes = {
  // GTFS street levels are pavement; 'road' is the schematic roadway beside them.
  street: { map: 'sidewalk', color: 0xc3c9c6, edge: 0x66757c, roughness: .86, repeat: 13, bump: .04 },
  road: { map: 'asphalt', color: 0xadb9bd, edge: 0x56656d, roughness: .97, repeat: 9, bump: .05 },
  platform: { map: 'platform', color: 0xb8c3cd, edge: 0x72838e, roughness: .85, repeat: 17, bump: .045 },
  mezzanine: { map: 'limestone', color: 0xd0bda2, edge: 0xa18565, roughness: .61, repeat: 12, bump: .038 },
  terminal: { map: 'terminal', color: 0xa4c0c1, edge: 0x557a82, roughness: .73, repeat: 15, bump: .042 },
  concourse: { map: 'sidewalk', color: 0xaab5b8, edge: 0x72858c, roughness: .80, repeat: 15, bump: .035 },
  neutral: { map: 'concrete', color: 0xb1bcc0, edge: 0x738289, roughness: .88, repeat: 14, bump: .05 }
};

function tileUvs(geometry, width, depth, thickness, topRepeat) {
  const uv = geometry.attributes.uv;
  for (const { start, count, materialIndex: face } of geometry.groups) {
    const vertical = face !== 2 && face !== 3;
    const horizontalSize = face < 2 ? depth : width;
    const verticalSize = vertical ? thickness : depth;
    const scale = vertical ? 12 : topRepeat;
    const vertices = new Set();
    for (let i = start; i < start + count; i++) vertices.add(geometry.index.getX(i));
    for (const i of vertices) uv.setXY(i, uv.getX(i) * horizontalSize / scale, uv.getY(i) * verticalSize / scale);
  }
}

function groundPlane(deck, material, x, z, width, depth, height, repeat = null) {
  const geometry = new THREE.PlaneGeometry(width, depth);
  if (repeat) {
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * width / repeat, uv.getY(i) * depth / repeat);
  }
  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, height, z);
  mesh.receiveShadow = true;
  deck.add(mesh);
}

export function stationDeck(center, width, depth, floorHeight, { opacity, use, platformArea, textures, tactileSide = 1 }) {
  const deck = new THREE.Group();
  deck.position.copy(center);
  const thickness = Math.max(1.2, floorHeight * .17);
  const surface = { transparent: opacity < 1, opacity, depthWrite: opacity === 1 };
  const cut = new THREE.MeshStandardMaterial({ ...surface, color: 0xa0a6aa, map: textures.concrete, roughness: .96 });
  const soffit = new THREE.MeshStandardMaterial({ ...surface, color: 0x344149, roughness: .9 });
  const finishStyle = deckFinishes[use];
  const finishMap = textures[finishStyle.map];
  const tile = new THREE.MeshStandardMaterial({
    ...surface, map: finishMap, bumpMap: finishMap, bumpScale: finishStyle.bump,
    color: finishStyle.color, roughness: finishStyle.roughness
  });
  const rim = new THREE.MeshStandardMaterial({ ...surface, color: finishStyle.edge, roughness: .76 });

  const bodyGeometry = new THREE.BoxGeometry(width, thickness, depth);
  tileUvs(bodyGeometry, width, depth, thickness, 12);
  const body = new THREE.Mesh(bodyGeometry, [cut, cut, cut, soffit, cut, cut]);
  body.position.y = -.5 - thickness / 2;
  body.castShadow = opacity === 1;
  body.receiveShadow = true;
  deck.add(body);

  const finishDepth = Math.min(.58, thickness * .3);
  const finish = new THREE.BoxGeometry(width * .996, finishDepth, depth * .992);
  tileUvs(finish, width * .996, depth * .992, finishDepth, finishStyle.repeat);
  const cap = new THREE.Mesh(finish, [rim, rim, tile, rim, rim, rim]);
  cap.position.y = -.5 + finishDepth / 2;
  cap.receiveShadow = true;
  deck.add(cap);

  const top = -.5 + finishDepth;
  if (use === 'road') {
    const alongZ = depth > width;
    const run = alongZ ? depth : width;
    const span = alongZ ? width : depth;
    const sidewalk = new THREE.MeshStandardMaterial({ ...surface, map: textures.sidewalk, color: 0xadb8bc, roughness: .85 });
    const paint = new THREE.MeshStandardMaterial({ ...surface, color: 0xd3d8d2, roughness: .92 });
    const curb = Math.min(span * .17, 7);
    const strip = (along, cross, length, breadth, height, material, repeat) => groundPlane(deck, material,
      alongZ ? cross : along, alongZ ? along : cross, alongZ ? breadth : length, alongZ ? length : breadth, height, repeat);
    for (const side of [-1, 1]) {
      strip(0, side * (span * .5 - curb * .5 - .3), run - 1.5, curb, top + .08, sidewalk, 11);
      strip(0, side * (span * .5 - curb - .3), run - 1.5, .28, top + .09, paint);
    }
    const count = Math.max(1, Math.floor(run / 16));
    const spacing = run / (count + 1);
    for (let i = 1; i <= count; i++) strip(i * spacing - run / 2, 0, spacing * .43, .48, top + .035, paint);
  }

  if (platformArea || use === 'platform') {
    const area = platformArea || { x: 0, z: 0, width: width - 1, depth: depth - 1 };
    if (platformArea) {
      const style = deckFinishes.platform;
      const inset = new THREE.MeshStandardMaterial({ ...surface, map: textures.platform, bumpMap: textures.platform,
        bumpScale: style.bump, color: style.color, roughness: style.roughness });
      groundPlane(deck, inset, area.x, area.z, area.width, area.depth, top + .15, style.repeat);
    }
    if (tactileSide === 0) return deck;
    const strip = new THREE.MeshStandardMaterial({ ...surface, map: textures.tactile, color: 0xffe0a1, roughness: .9 });
    const alongZ = area.depth > area.width;
    const breadth = Math.min(4.2, (alongZ ? area.width : area.depth) * .14);
    groundPlane(deck, strip, area.x + (alongZ ? (area.width - breadth) * .5 * tactileSide : 0),
      area.z + (alongZ ? 0 : (area.depth - breadth) * .5 * tactileSide), alongZ ? breadth : area.width,
      alongZ ? area.depth : breadth, top + .19, 3.5);
  }
  return deck;
}

export function glazedShaft(start, end, width, highlighted) {
  const shaft = new THREE.Group();
  const height = Math.max(width, Math.abs(start.y - end.y));
  shaft.position.lerpVectors(start, end, .5);
  const metal = new THREE.MeshStandardMaterial({ color: 0xa7b6bc, roughness: .34, metalness: .62 });
  const glass = new THREE.MeshPhysicalMaterial({
    roughness: .26, metalness: .06, clearcoat: .64,
    transparent: true, opacity: .29, depthWrite: false
  });
  const accent = new THREE.MeshBasicMaterial({ toneMapped: false });
  const setHighlighted = active => {
    const tint = active ? 0xff736f : 0x8ab2bd;
    glass.color.setHex(tint);
    accent.color.setHex(tint);
  };
  setHighlighted(highlighted);
  const shell = new THREE.Mesh(new THREE.BoxGeometry(width, height, width), glass);
  shaft.add(shell);
  const post = width * .125;
  const postGeometry = new THREE.BoxGeometry(post, height, post);
  const railGeometry = new THREE.BoxGeometry(width + post, post, post);
  for (const x of [-.5, .5]) {
    for (const z of [-.5, .5]) {
      const upright = new THREE.Mesh(postGeometry, metal);
      upright.position.set(x * width, 0, z * width);
      upright.castShadow = true;
      shaft.add(upright);
    }
  }
  const bays = Math.max(1, Math.min(6, Math.round(height / (width * 1.45))));
  for (let bay = 0; bay <= bays; bay++) {
    const y = (bay / bays - .5) * height;
    const landing = bay === 0 || bay === bays;
    for (const side of [-1, 1]) {
      const front = new THREE.Mesh(railGeometry, landing ? accent : metal);
      front.position.set(0, y, side * width / 2);
      const lateral = new THREE.Mesh(railGeometry, landing ? accent : metal);
      lateral.rotation.y = Math.PI / 2;
      lateral.position.set(side * width / 2, y, 0);
      shaft.add(front, lateral);
    }
  }

  const car = new THREE.Group();
  const carHeight = Math.min(width * .94, height * .65);
  const carWidth = width * .77;
  car.position.y = -Math.min(height * .17, (height - carHeight) * .40);
  const cabin = new THREE.MeshStandardMaterial({ color: 0x697e85, roughness: .44, metalness: .44 });
  const door = new THREE.MeshStandardMaterial({ color: 0xc4cbd0, roughness: .34, metalness: .64 });
  const glazing = new THREE.MeshStandardMaterial({ color: 0x2c5060, roughness: .24, metalness: .22 });
  function part(material, x, y, z, w, h, d) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    car.add(mesh);
  }
  part(cabin, 0, 0, 0, carWidth, carHeight, carWidth);
  for (const side of [-1, 1]) {
    part(metal, 0, side * carHeight * .48, 0, carWidth * 1.02, .42, carWidth * 1.02);
    part(glazing, 0, carHeight * .08, side * carWidth * .511, carWidth * .87, carHeight * .73, .13);
    part(glazing, side * carWidth * .513, carHeight * .13, 0, .14, carHeight * .45, carWidth * .69);
    for (const half of [-1, 1]) {
      part(door, half * carWidth * .182, -carHeight * .015, side * carWidth * .529,
        carWidth * .35, carHeight * .65, .17);
      part(glazing, half * carWidth * .182, carHeight * .09, side * carWidth * .545,
        carWidth * .17, carHeight * .24, .10);
    }
    part(accent, 0, carHeight * .38, side * carWidth * .537, carWidth * .21, .22, .16);
  }
  shaft.add(car);
  return { shaft, setHighlighted };
}
