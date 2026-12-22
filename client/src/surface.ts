// Surface detail for the high and ultra presets (ADR-019): normal maps derived from the colour textures, and a
// shader patch that makes snow glitter where tiny random facets mirror the sun into the camera.
import * as THREE from 'three';

/** Shared by every glittering material; the renderer (client/src/graphics.ts) updates them every frame. */
export const sparkleUniforms = {
  /** The sun direction in view space. */
  uSun: { value: new THREE.Vector3(0, 1, 0) },
  /** 0 switches the glitter off. */
  uSpark: { value: 1 },
};

/**
 * Adds glitter to a standard material. Each cell of `density` per metre gets a random facet; a facet that reflects
 * the sun into the eye flashes, and bloom turns the flash into a glint. Costs a hash and a pow per pixel.
 */
export function addSparkle<M extends THREE.MeshStandardMaterial>(mat: M, density = 40): M {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms['uSun'] = sparkleUniforms.uSun;
    sh.uniforms['uSpark'] = sparkleUniforms.uSpark;
    sh.vertexShader = 'varying vec3 vSparkWP;\n' + sh.vertexShader.replace(
      '#include <worldpos_vertex>',
      '#include <worldpos_vertex>\nvSparkWP = (modelMatrix * vec4(transformed, 1.0)).xyz;',
    );
    sh.fragmentShader = 'varying vec3 vSparkWP;\nuniform vec3 uSun;\nuniform float uSpark;\n' + sh.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      {
        vec3 cell = floor(vSparkWP * ${density.toFixed(1)});
        float h = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        if (h > 0.975) {
          vec3 r3 = fract(vec3(h * 171.3, h * 317.7, h * 473.1)) - 0.5;
          vec3 f = normalize(normal + r3 * 1.3);
          float s = pow(max(dot(reflect(-normalize(vViewPosition), f), uSun), 0.0), 400.0);
          totalEmissiveRadiance += vec3(1.0, 0.96, 0.88) * s * uSpark * 40.0 * smoothstep(40.0, 6.0, length(vViewPosition));
        }
      }`,
    );
  };
  mat.customProgramCacheKey = () => `sparkle${density}`;
  return mat;
}

/** Side of the derived normal maps (the source textures are 512 px). */
const NORMAL_MAP_SIZE = 512;
const normalSources = new Map<string, THREE.Texture>();

/**
 * A tangent-space normal map from the brightness of the image at `url` (a Sobel filter over a height field), repeated
 * mirrored `rx` x `ry` times. The image is filtered once per url and strength; the texture fills in when it loads.
 */
export function normalMapFrom(url: string, strength: number, rx: number, ry: number): THREE.Texture {
  const key = `${url}|${strength}`;
  let base = normalSources.get(key);
  if (!base) {
    // A flat normal until the image is filtered; clones share this canvas, so they all update with it. The GPU
    // texture is allocated at this size, so the filtered image is drawn into the same canvas, never swapped in.
    const flat = document.createElement('canvas');
    flat.width = flat.height = NORMAL_MAP_SIZE;
    const fg = flat.getContext('2d')!;
    fg.fillStyle = 'rgb(128,128,255)';
    fg.fillRect(0, 0, NORMAL_MAP_SIZE, NORMAL_MAP_SIZE);
    const tex = new THREE.Texture(flat);
    base = tex;
    normalSources.set(key, tex);
    const img = new Image();
    img.onload = () => {
      fg.drawImage(sobel(img, strength), 0, 0, NORMAL_MAP_SIZE, NORMAL_MAP_SIZE);
      tex.needsUpdate = true;
    };
    img.src = url;
  }
  const t = base.clone();
  t.wrapS = THREE.MirroredRepeatWrapping;
  t.wrapT = THREE.MirroredRepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 8;
  return t;
}

/** Soft lumps for the snowmen and the snow caps: random blobs turned into a normal map. */
export function lumpNormalMap(rx: number, ry: number): THREE.Texture {
  const n = 256;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  g.fillStyle = '#808080';
  g.fillRect(0, 0, n, n);
  let seed = 11;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 900; i++) {
    const x = rand() * n;
    const y = rand() * n;
    const r = 3 + rand() * 14;
    const v = rand() < 0.5 ? 255 : 0;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${v},${v},${v},.10)`);
    gr.addColorStop(1, 'rgba(128,128,128,0)');
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const t = new THREE.CanvasTexture(sobel(c, 2.5));
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  return t;
}

function sobel(img: HTMLImageElement | HTMLCanvasElement, strength: number): HTMLCanvasElement {
  const w = img.width;
  const h = img.height;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const src = g.getImageData(0, 0, w, h).data;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = (src[i * 4]! * 0.3 + src[i * 4 + 1]! * 0.59 + src[i * 4 + 2]! * 0.11) / 255;
  const at = (x: number, y: number) => lum[((y + h) % h) * w + ((x + w) % w)]!;
  const out = g.createImageData(w, h);
  const d = out.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      const nx = -dx * strength;
      const ny = dy * strength;
      const len = Math.hypot(nx, ny, 1);
      const k = (y * w + x) * 4;
      d[k] = (nx / len * 0.5 + 0.5) * 255;
      d[k + 1] = (ny / len * 0.5 + 0.5) * 255;
      d[k + 2] = (1 / len * 0.5 + 0.5) * 255;
      d[k + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  return c;
}
