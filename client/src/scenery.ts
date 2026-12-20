// The winter scene: falling snow and the arena (snow floor, icy ditch, snow-block walls, wooden crates), plus, in the
// high and ultra presets, snow caps, lanterns, a forest and hills (ADR-017). Sky and light live in graphics.ts.
// The textures were generated locally with an image model (docs/DECISIONS.md ADR-016) and are inlined in the build.
import * as THREE from 'three';
import { WALL_THICKNESS } from '../../shared/constants.ts';
import { ditchEdge, MAX_ARENA_HALF, type ArenaMap } from '../../shared/maps.ts';
import crateUrl from '../assets/crate.jpg';
import iceUrl from '../assets/ice.jpg';
import snowUrl from '../assets/snow.jpg';
import wallUrl from '../assets/wall.jpg';
import type { QualitySettings } from './quality.ts';
import { addSparkle, lumpNormalMap, normalMapFrom } from './surface.ts';

const loader = new THREE.TextureLoader();

/** A texture repeated `rx` x `ry` times; mirrored repeats hide the seams of images that do not tile. */
function texture(url: string, rx: number, ry: number): THREE.Texture {
  const t = loader.load(url);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.MirroredRepeatWrapping;
  t.wrapT = THREE.MirroredRepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 4;
  return t;
}

/**
 * Builds the arena's meshes (floor, ditch, walls, crates) for `map` into a new group. With `q.pbr` the surfaces get
 * normal maps, glittering snow and snow caps; with `q.scenery` lanterns, a pine forest and hills are added around it.
 */
export function buildArena(map: ArenaMap, q: QualitySettings): THREE.Group {
  const g = new THREE.Group();
  const edge = map.ditch > 0 ? ditchEdge(map) : map.half;
  const depth = map.ditchDepth;
  const TILE = 4; // metres per texture repeat on the ground
  const pbr = q.pbr;
  /** A normal map for a colour texture, only in the PBR look. */
  const nm = (url: string, strength: number, rx: number, ry: number) => (pbr ? normalMapFrom(url, strength, rx, ry) : null);

  const floorMat = new THREE.MeshStandardMaterial({
    map: texture(snowUrl, (edge * 2) / TILE, (edge * 2) / TILE), color: pbr ? 0xf2f6fc : 0xe6eef7, roughness: pbr ? 0.9 : 0.95,
    normalMap: nm(snowUrl, 1.6, (edge * 2) / TILE, (edge * 2) / TILE), normalScale: new THREE.Vector2(0.6, 0.6),
  });
  if (pbr) addSparkle(floorMat);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(edge * 2, edge * 2), floorMat);
  floor.rotation.x = -Math.PI / 2;
  g.add(floor);

  if (map.ditch > 0) {
    // The ditch: a lower, icy floor between the playable square and the walls, with a bright lip so the edge reads
    // well through the opponent's eyes. In the PBR look the ice is glossy and mirrors the sky.
    const iceRepeat = (map.half * 2) / TILE;
    const ditchFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(map.half * 2, map.half * 2),
      pbr
        ? new THREE.MeshPhysicalMaterial({
          map: texture(iceUrl, iceRepeat, iceRepeat), color: 0x9fc6ea, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.03,
          normalMap: nm(iceUrl, 1.5, iceRepeat, iceRepeat), normalScale: new THREE.Vector2(0.35, 0.35),
        })
        : new THREE.MeshStandardMaterial({ map: texture(iceUrl, iceRepeat, iceRepeat), color: 0x8fb4d8, roughness: 0.25, metalness: 0.1 }),
    );
    ditchFloor.rotation.x = -Math.PI / 2;
    ditchFloor.position.y = -depth;
    g.add(ditchFloor);
    const sideMat = new THREE.MeshStandardMaterial({
      map: texture(iceUrl, edge, depth / 2), color: pbr ? 0x7fa3c6 : 0x6f93b8, roughness: pbr ? 0.35 : 0.5,
      normalMap: nm(iceUrl, 2, edge, depth / 2), normalScale: new THREE.Vector2(0.8, 0.8),
    });
    const lipMat = pbr
      ? new THREE.MeshStandardMaterial({ color: 0x5fc4ff, emissive: 0x2fa8ff, emissiveIntensity: 3, roughness: 0.3 })
      : new THREE.MeshBasicMaterial({ color: 0x5fc4ff });
    for (const [w, d, x, z] of [
      [edge * 2, 0.1, 0, edge], [edge * 2, 0.1, 0, -edge], [0.1, edge * 2, edge, 0], [0.1, edge * 2, -edge, 0],
    ] as const) {
      const side = new THREE.Mesh(new THREE.BoxGeometry(w, depth, d), sideMat);
      side.position.set(x, -depth / 2, z);
      g.add(side);
      const lip = new THREE.Mesh(new THREE.BoxGeometry(w || 0.14, 0.04, d || 0.14), lipMat);
      lip.position.set(x, 0.02, z);
      g.add(lip);
    }
  }

  const capMat = pbr
    ? addSparkle(new THREE.MeshStandardMaterial({ color: 0xf4f8ff, roughness: 0.85, normalMap: lumpNormalMap(2, 2), normalScale: new THREE.Vector2(1.2, 1.2) }))
    : null;

  const S = map.half * 2;
  const t = WALL_THICKNESS;
  const wallH = map.wallHeight + depth;
  const wallMat = new THREE.MeshStandardMaterial({
    map: texture(wallUrl, (S + t) / 3, wallH / 3), color: pbr ? 0xe3ecf6 : 0xdde7f2, roughness: pbr ? 0.85 : 0.9,
    normalMap: nm(wallUrl, 4, (S + t) / 3, wallH / 3), normalScale: new THREE.Vector2(0.8, 0.8),
  });
  const mkWall = (w: number, d: number, x: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), wallMat);
    m.position.set(x, wallH / 2 - depth, z);
    g.add(m);
    if (!capMat) return;
    // A rounded ridge of snow along the top of the wall.
    const capGeo = new THREE.CapsuleGeometry(t * 0.75, Math.max(w, d), 6, 12);
    capGeo.rotateZ(Math.PI / 2);
    capGeo.scale(1, 0.45, 1);
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.set(x, map.wallHeight, z);
    if (d > w) cap.rotation.y = Math.PI / 2;
    g.add(cap);
  };
  mkWall(S + t, t, 0, map.half);
  mkWall(S + t, t, 0, -map.half);
  mkWall(t, S + t, map.half, 0);
  mkWall(t, S + t, -map.half, 0);

  for (const c of map.crates) {
    const ry = c.height / (c.half * 2);
    const crateMat = new THREE.MeshStandardMaterial({
      map: texture(crateUrl, 1, ry), roughness: pbr ? 0.75 : 0.8, normalMap: nm(crateUrl, 5, 1, ry), normalScale: new THREE.Vector2(1.4, 1.4),
    });
    const crate = new THREE.Mesh(new THREE.BoxGeometry(c.half * 2, c.height, c.half * 2), crateMat);
    crate.position.set(c.x, c.height / 2, c.z);
    g.add(crate);
    if (capMat) {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), capMat);
      cap.scale.set(c.half * 0.98, 0.22, c.half * 0.98);
      cap.position.set(c.x, c.height, c.z);
      g.add(cap);
    }
  }

  if (q.scenery) g.add(buildSurroundings(map, capMat ?? new THREE.MeshStandardMaterial({ color: 0xf4f8ff, roughness: 0.85 })));
  // Everything casts and receives shadows; the renderer decides whether shadows are drawn at all.
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  return g;
}

/** The lights of the lanterns, so the renderer can flicker them. */
export const LANTERN_INTENSITY = 120;

/** Lanterns on the wall corners, a pine forest and hills: seen over the walls from the fighters' eye height. */
function buildSurroundings(map: ArenaMap, snowMat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const postMat = new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.4, metalness: 0.8 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0xffd9a0, emissive: 0xffa040, emissiveIntensity: 4 });
  const postGeo = new THREE.CylinderGeometry(0.06, 0.08, 1.6, 10);
  const boxGeo = new THREE.BoxGeometry(0.34, 0.42, 0.34);
  const roofGeo = new THREE.ConeGeometry(0.3, 0.22, 4);
  const corners = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
  corners.forEach(([sx, sz], i) => {
    const lantern = new THREE.Group();
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.y = 0.8;
    const box = new THREE.Mesh(boxGeo, glassMat);
    box.position.y = 1.8;
    const roof = new THREE.Mesh(roofGeo, postMat);
    roof.position.y = 2.12;
    roof.rotation.y = Math.PI / 4;
    lantern.add(post, box, roof);
    lantern.position.set(sx * (map.half - 0.05), map.wallHeight, sz * (map.half - 0.05));
    const light = new THREE.PointLight(0xffa64d, LANTERN_INTENSITY, 30, 2);
    light.name = 'lantern';
    light.position.set(sx * (map.half - 0.6), map.wallHeight + 1.8, sz * (map.half - 0.6));
    light.castShadow = i === 0; // one shadowing lantern is plenty
    light.shadow.mapSize.set(512, 512);
    light.shadow.bias = -0.002;
    g.add(lantern, light);
  });

  // Pine trees outside the walls, instanced: one draw call per part for the whole forest.
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const trees: Array<{ x: number; z: number; s: number; r: number }> = [];
  while (trees.length < 140) {
    const x = (rand() * 2 - 1) * 90;
    const z = (rand() * 2 - 1) * 90;
    const m = Math.max(Math.abs(x), Math.abs(z));
    if (m < map.half + 3.5 || (m < 26 && rand() < 0.5)) continue;
    trees.push({ x, z, s: 0.8 + rand() * 0.9, r: rand() * Math.PI * 2 });
  }
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.26, 1.6, 8);
  trunkGeo.translate(0, 0.8, 0);
  const needleMat = new THREE.MeshStandardMaterial({ color: 0x1f4a36, roughness: 0.85 });
  const parts: Array<[THREE.BufferGeometry, THREE.Material]> = [[trunkGeo, new THREE.MeshStandardMaterial({ color: 0x4a3020, roughness: 0.9 })]];
  for (const [r, h, y] of [[2.4, 2.2, 1.6], [1.9, 2.0, 2.8], [1.4, 1.8, 3.9], [0.9, 1.5, 4.9]] as const) {
    const needles = new THREE.ConeGeometry(r, h, 9, 1);
    needles.translate(0, y, 0);
    parts.push([needles, needleMat]);
    const snow = new THREE.ConeGeometry(r * 0.72, h * 0.5, 9, 1);
    snow.translate(0, y + h * 0.27, 0);
    parts.push([snow, snowMat]);
  }
  const mtx = new THREE.Matrix4();
  const rot = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  for (const [geo, mat] of parts) {
    const im = new THREE.InstancedMesh(geo, mat, trees.length);
    trees.forEach((tr, i) => {
      rot.setFromAxisAngle(up, tr.r);
      mtx.compose(new THREE.Vector3(tr.x, 0, tr.z), rot, new THREE.Vector3(tr.s, tr.s * (0.9 + (i % 5) * 0.06), tr.s));
      im.setMatrixAt(i, mtx);
    });
    g.add(im);
  }

  // Low snowy hills far away, flat shaded; below ground level near the arena, where nobody can see them.
  const hillGeo = new THREE.PlaneGeometry(1000, 1000, 120, 120);
  hillGeo.rotateX(-Math.PI / 2);
  const p = hillGeo.attributes['position']!;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    const r = Math.hypot(x, z);
    const a = Math.atan2(z, x);
    const ridge = Math.abs(Math.sin(a * 3 + 0.6)) * 0.6 + Math.abs(Math.sin(a * 7.3 + 1.7)) * 0.3 + Math.sin(a * 17 + r * 0.02) * 0.1;
    const k = THREE.MathUtils.smoothstep(r, 150, 400);
    p.setY(i, r < 140 ? -3 : k * (40 + ridge * 110) + Math.sin(x * 0.03) * Math.cos(z * 0.027) * 8 * k);
  }
  hillGeo.computeVertexNormals();
  const hills = new THREE.Mesh(hillGeo, new THREE.MeshStandardMaterial({ color: 0xe8eef7, roughness: 0.95, flatShading: true }));
  hills.name = 'hills';
  g.add(hills);
  return g;
}

/** Frees the GPU memory of a group made by buildArena. */
export function disposeArena(g: THREE.Group): void {
  const mats = new Set<THREE.Material>();
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      mats.add(o.material as THREE.Material);
    }
    if (o instanceof THREE.PointLight) o.dispose();
  });
  for (const m of mats) {
    const sm = m as THREE.MeshStandardMaterial;
    sm.map?.dispose();
    sm.normalMap?.dispose();
    m.dispose();
  }
}

/** Gently falling snow over the whole arena, animated in the vertex shader. Call `update` every frame. */
export function makeSnowfall(count: number, pixelRatio: number): { points: THREE.Points; update(dt: number): void; dispose(): void } {
  const SPAN = MAX_ARENA_HALF + 4;
  const TOP = 14;
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    pos.set([(Math.random() * 2 - 1) * SPAN, Math.random() * TOP, (Math.random() * 2 - 1) * SPAN], i * 3);
    // fall speed, sway phase, size
    seed.set([0.6 + Math.random() * 0.8, Math.random() * Math.PI * 2, 0.6 + Math.random() * 0.8], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('seed', new THREE.BufferAttribute(seed, 3));
  const time = { value: 0 };
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: time, uPR: { value: pixelRatio }, uSpan: { value: SPAN }, uTop: { value: TOP } },
    vertexShader: `uniform float uTime, uPR, uSpan, uTop;
      attribute vec3 seed;
      varying float vA;
      void main() {
        vec3 p = position;
        p.y = mod(p.y - uTime * seed.x, uTop) - 1.0;
        p.x = mod(p.x + uTime * 0.3 + sin(uTime * 0.7 + seed.y) * 0.3 + uSpan, uSpan * 2.0) - uSpan;
        p.z += cos(uTime * 0.6 + seed.y * 1.7) * 0.3;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = 0.07 * seed.z * uPR * 900.0 / -mv.z;
        vA = smoothstep(0.3, 1.5, -mv.z) * smoothstep(-1.0, 0.5, p.y);
      }`,
    fragmentShader: `varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        gl_FragColor = vec4(vec3(1.0), (1.0 - smoothstep(0.15, 0.5, d)) * 0.9 * vA);
      }`,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  return {
    points,
    update(dt) {
      time.value += dt;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
