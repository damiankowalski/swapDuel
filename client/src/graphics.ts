// The renderer and everything that depends on the graphics quality (ADR-017): sky, light, fog, shadows, falling snow
// and the post-processing chain. The low preset keeps the v0.8.0 look; high and ultra switch to a physical sky
// that also lights the scene (image-based lighting), a low warm sun with shadows, ambient occlusion, bloom and SMAA.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { QUALITY, usesComposer, type QualityLevel, type QualitySettings } from './quality.ts';
import { LANTERN_INTENSITY, makeSnowfall } from './scenery.ts';
import { sparkleUniforms } from './surface.ts';

/** Sun height for the PBR look: a low winter sun gives long shadows and warm light against blue shade. */
const SUN_ELEVATION_DEG = 12;
const SUN_AZIMUTH_DEG = 215;

export class Graphics {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private settings: QualitySettings = QUALITY.low;

  // Low look (v0.8.0)
  private readonly gradientSky: THREE.Texture;
  private readonly hemi = new THREE.HemisphereLight(0xdfeaff, 0x5a6a80, 1.4);
  private readonly linearFog = new THREE.Fog(0xc4d4e6, 22, 60);

  // PBR look
  private readonly sky = new Sky();
  private readonly sunDir = new THREE.Vector3();
  private readonly expFog = new THREE.FogExp2(0xc8d6e8, 0.0065);
  private envRT: THREE.WebGLRenderTarget | null = null;

  private readonly sun = new THREE.DirectionalLight(0xfff2e0, 1.6);
  private snowfall: ReturnType<typeof makeSnowfall> | null = null;
  private time = 0;

  private readonly composer: EffectComposer;
  private readonly gtao: GTAOPass;
  private readonly bloom: UnrealBloomPass;
  private readonly smaa: SMAAPass;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 256;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#4f6f9a');
    grad.addColorStop(0.55, '#a9c1dc');
    grad.addColorStop(1, '#e3ecf5');
    g.fillStyle = grad;
    g.fillRect(0, 0, 2, 256);
    this.gradientSky = new THREE.CanvasTexture(c);
    this.gradientSky.colorSpace = THREE.SRGBColorSpace;

    const u = this.sky.material.uniforms;
    u['turbidity']!.value = 2;
    u['rayleigh']!.value = 1.4;
    u['mieCoefficient']!.value = 0.003;
    u['mieDirectionalG']!.value = 0.85;
    if (u['cloudCoverage']) {
      u['cloudCoverage'].value = 0.35;
      u['cloudDensity']!.value = 0.35;
    }
    this.sky.scale.setScalar(500);
    const elev = THREE.MathUtils.degToRad(SUN_ELEVATION_DEG);
    this.sunDir.setFromSphericalCoords(1, Math.PI / 2 - elev, THREE.MathUtils.degToRad(SUN_AZIMUTH_DEG));
    u['sunPosition']!.value.copy(this.sunDir);

    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -32;
    sc.right = sc.top = 32;
    sc.near = 1;
    sc.far = 160;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.06;
    this.sun.shadow.radius = 3;
    scene.add(this.hemi, this.sun, this.sun.target);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    this.gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);
    this.gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.2, thickness: 1.5, scale: 1.2, samples: 16 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    this.gtao.blendIntensity = 0.9;
    this.composer.addPass(this.gtao);
    // Only light brighter than lit snow blooms: lanterns, glints and the ditch's lip.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.3, 0.4, 4);
    this.composer.addPass(this.bloom);
    this.smaa = new SMAAPass();
    this.composer.addPass(this.smaa);
    this.composer.addPass(new OutputPass());
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  setQuality(level: QualityLevel): void {
    const q = QUALITY[level];
    const pbrChanged = q.pbr !== this.settings.pbr;
    this.settings = q;
    const r = this.renderer;
    const scene = this.scene;
    r.setPixelRatio(Math.min(devicePixelRatio, q.maxPixelRatio));

    if (q.pbr) {
      scene.background = null;
      if (!this.sky.parent) scene.add(this.sky);
      scene.fog = this.expFog;
      if (!this.envRT) {
        // Light the scene with the sky itself (no clouds: they would only blur into the environment).
        const envScene = new THREE.Scene();
        const envSky = new Sky();
        envSky.scale.setScalar(100);
        for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'sunPosition']) {
          envSky.material.uniforms[k]!.value = this.sky.material.uniforms[k]!.value;
        }
        if (envSky.material.uniforms['cloudCoverage']) envSky.material.uniforms['cloudCoverage'].value = 0;
        envScene.add(envSky);
        const pmrem = new THREE.PMREMGenerator(r);
        this.envRT = pmrem.fromScene(envScene, 0, 0.1, 200);
        pmrem.dispose();
        envSky.geometry.dispose();
        envSky.material.dispose();
      }
      scene.environment = this.envRT.texture;
      scene.environmentIntensity = 0.75;
      this.hemi.visible = false;
      this.sun.position.copy(this.sunDir).multiplyScalar(80);
      this.sun.color.setHSL(0.1, 0.6, 0.7);
      this.sun.intensity = 2;
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.toneMappingExposure = 0.75;
    } else {
      scene.background = this.gradientSky;
      this.sky.removeFromParent();
      scene.fog = this.linearFog;
      scene.environment = null;
      this.hemi.visible = true;
      this.sun.position.set(6, 12, 4);
      this.sun.color.set(0xfff2e0);
      this.sun.intensity = 1.6;
      r.toneMapping = THREE.NoToneMapping;
      r.toneMappingExposure = 1;
    }
    sparkleUniforms.uSpark.value = q.pbr ? 1 : 0;

    const shadows = q.shadowMapSize > 0;
    const shadowsChanged = r.shadowMap.enabled !== shadows;
    r.shadowMap.enabled = shadows;
    this.sun.castShadow = shadows;
    if (shadows && this.sun.shadow.mapSize.x !== q.shadowMapSize) {
      this.sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    if (shadowsChanged || pbrChanged) {
      // Shadows and tone mapping are compiled into the shaders.
      scene.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        if (Array.isArray(m)) m.forEach((x) => (x.needsUpdate = true));
        else if (m) m.needsUpdate = true;
      });
    }

    this.gtao.enabled = q.ambientOcclusion;
    this.bloom.enabled = q.bloom;
    this.smaa.enabled = q.smaa;

    if (this.snowfall) {
      this.scene.remove(this.snowfall.points);
      this.snowfall.dispose();
    }
    this.snowfall = makeSnowfall(q.snowflakes, r.getPixelRatio());
    this.scene.add(this.snowfall.points);
    this.resize();
  }

  /** Lanterns are only lit against a low sun; they flicker a little. */
  update(dt: number): void {
    this.time += dt;
    this.snowfall?.update(dt);
    if (!this.settings.pbr) return;
    this.scene.traverse((o) => {
      if (o instanceof THREE.PointLight && o.name === 'lantern') {
        o.intensity = LANTERN_INTENSITY * 0.5 * (0.94 + Math.sin(this.time * 9 + o.position.x) * 0.03 + Math.sin(this.time * 23) * 0.03);
      }
    });
  }

  render(): void {
    if (this.settings.pbr) {
      this.camera.updateMatrixWorld();
      sparkleUniforms.uSun.value.copy(this.sunDir).transformDirection(this.camera.matrixWorldInverse);
    }
    if (usesComposer(this.settings)) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  resize(): void {
    this.renderer.setSize(innerWidth, innerHeight);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(innerWidth, innerHeight);
  }
}
