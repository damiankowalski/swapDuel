// Graphics quality presets (ADR-019). Pure data and helpers, no Three.js or DOM, so they are tested headlessly.
// "low" is the look of v0.8.0 and the default: the opponent may play on a weak laptop or a phone. "high" and "ultra"
// add physically based lighting, shadows and post-processing for a dedicated graphics card.

export type QualityLevel = 'low' | 'high' | 'ultra';

export const QUALITY_LEVELS: readonly QualityLevel[] = ['low', 'high', 'ultra'];
export const DEFAULT_QUALITY: QualityLevel = 'low';
/** The localStorage key that keeps the player's choice. */
export const QUALITY_STORAGE_KEY = 'swapduel.quality';

export interface QualitySettings {
  /** Shown in the menu and in the toast. */
  label: string;
  /** Upper bound for the device pixel ratio. */
  maxPixelRatio: number;
  /** Physical sky, image-based lighting from it, tone mapping, normal maps and glittering snow. */
  pbr: boolean;
  /** Sun shadow map side in texels; 0 = no shadows. */
  shadowMapSize: number;
  /** Ground-truth ambient occlusion (an extra normal and depth pass plus a denoise). */
  ambientOcclusion: boolean;
  bloom: boolean;
  /** SMAA in the post-processing chain (the canvas's own MSAA does not reach render targets). */
  smaa: boolean;
  /** Falling snowflakes, animated on the GPU. */
  snowflakes: number;
  /** Lanterns, a pine forest and hills around the arena. */
  scenery: boolean;
}

export const QUALITY: Readonly<Record<QualityLevel, Readonly<QualitySettings>>> = {
  low: {
    label: 'Low', maxPixelRatio: 2, pbr: false, shadowMapSize: 0, ambientOcclusion: false, bloom: false, smaa: false,
    snowflakes: 700, scenery: false,
  },
  high: {
    label: 'High', maxPixelRatio: 1.5, pbr: true, shadowMapSize: 2048, ambientOcclusion: true, bloom: true, smaa: true,
    snowflakes: 5000, scenery: true,
  },
  ultra: {
    label: 'Ultra', maxPixelRatio: 2, pbr: true, shadowMapSize: 4096, ambientOcclusion: true, bloom: true, smaa: true,
    snowflakes: 10000, scenery: true,
  },
};

export function isQualityLevel(v: unknown): v is QualityLevel {
  return typeof v === 'string' && (QUALITY_LEVELS as readonly string[]).includes(v);
}

/** The level kept in storage, or the default when nothing (or something unknown) is stored. */
export function parseQuality(stored: string | null | undefined): QualityLevel {
  return isQualityLevel(stored) ? stored : DEFAULT_QUALITY;
}

/** The next level, wrapping around (the G key). */
export function nextQuality(level: QualityLevel): QualityLevel {
  return QUALITY_LEVELS[(QUALITY_LEVELS.indexOf(level) + 1) % QUALITY_LEVELS.length]!;
}

/** Whether any post-processing pass runs; without one the renderer draws straight to the screen. */
export function usesComposer(s: QualitySettings): boolean {
  return s.pbr || s.ambientOcclusion || s.bloom || s.smaa;
}
