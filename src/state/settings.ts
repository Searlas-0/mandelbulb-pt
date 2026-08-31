import type { RenderSettings } from './types';

export type NumericSettingKey = Exclude<keyof RenderSettings, 'palette'>;

export type InvalidationKind =
  | 'none'
  | 'presentation'
  | 'radiance'
  | 'geometry';

interface NumericRange {
  min: number;
  max: number;
  integer?: boolean;
}

export const SETTING_LIMITS: Readonly<Record<NumericSettingKey, NumericRange>> = {
  power: { min: 2, max: 16, integer: true },
  maxIterations: { min: 4, max: 256, integer: true },
  bailout: { min: 2, max: 64 },
  hitEpsilon: { min: 0.00001, max: 0.01 },
  marchSafety: { min: 0.5, max: 1 },
  maxSteps: { min: 32, max: 512, integer: true },
  maxBounces: { min: 1, max: 8, integer: true },
  viewLightIntensity: { min: 0, max: 10 },
  creviceStrength: { min: 0, max: 0.5 },
  environmentIntensity: { min: 0, max: 10 },
  roughness: { min: 0.08, max: 1 },
  specularF0: { min: 0, max: 0.16 },
  domeAngularRadius: { min: 15, max: 89 },
  denoiseStrength: { min: 0, max: 1 },
  aperture: { min: 0, max: 0.08 },
  palettePhase: { min: 0, max: 1 },
  fovDegrees: { min: 20, max: 100 },
  exposure: { min: 0.05, max: 8 },
};

export const DEFAULT_SETTINGS: RenderSettings = {
  power: 8,
  maxIterations: 36,
  bailout: 4,
  hitEpsilon: 0.0005,
  marchSafety: 0.8,
  maxSteps: 192,
  maxBounces: 5,
  viewLightIntensity: 1.35,
  creviceStrength: 0.14,
  environmentIntensity: 0.75,
  roughness: 0.76,
  specularF0: 0.04,
  domeAngularRadius: 78,
  denoiseStrength: 0.62,
  aperture: 0,
  palette: ['#171a1b', '#806244', '#d4a35d'],
  palettePhase: 0.22,
  fovDegrees: 42,
  exposure: 0.38,
};

const NUMERIC_SETTING_KEYS = Object.keys(SETTING_LIMITS) as NumericSettingKey[];

const INVALIDATION_PRIORITY: Readonly<Record<InvalidationKind, number>> = {
  none: 0,
  presentation: 1,
  radiance: 2,
  geometry: 3,
};

const RADIANCE_SETTINGS = new Set<keyof RenderSettings>([
  'maxBounces',
  'viewLightIntensity',
  'creviceStrength',
  'environmentIntensity',
  'roughness',
  'specularF0',
  'domeAngularRadius',
  'palette',
  'palettePhase',
]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampNumericSetting(
  key: NumericSettingKey,
  value: number | undefined,
  fallback: number,
): number {
  const limit = SETTING_LIMITS[key];
  const finiteValue = value !== undefined && Number.isFinite(value) ? value : fallback;
  const rounded = limit.integer ? Math.round(finiteValue) : finiteValue;
  return clamp(rounded, limit.min, limit.max);
}

export function normalizeHexColor(value: string, fallback: string): string {
  const candidate = value.trim().toLowerCase();
  const shortMatch = /^#([0-9a-f]{3})$/.exec(candidate);

  if (shortMatch?.[1]) {
    const [r, g, b] = shortMatch[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }

  return /^#[0-9a-f]{6}$/.test(candidate) ? candidate : fallback;
}

export function cloneSettings(settings: RenderSettings): RenderSettings {
  return {
    ...settings,
    palette: [...settings.palette],
  };
}

export function clampSettings(
  candidate: Partial<RenderSettings>,
  fallback: RenderSettings = DEFAULT_SETTINGS,
): RenderSettings {
  const result = cloneSettings(fallback);

  for (const key of NUMERIC_SETTING_KEYS) {
    result[key] = clampNumericSetting(key, candidate[key], fallback[key]);
  }

  const palette = candidate.palette ?? fallback.palette;
  result.palette = [
    normalizeHexColor(palette[0], fallback.palette[0]),
    normalizeHexColor(palette[1], fallback.palette[1]),
    normalizeHexColor(palette[2], fallback.palette[2]),
  ];

  return result;
}

export function getChangedSettingKeys(
  previous: RenderSettings,
  next: RenderSettings,
): (keyof RenderSettings)[] {
  const changed = NUMERIC_SETTING_KEYS.filter((key) => previous[key] !== next[key]);
  const paletteChanged = previous.palette.some((color, index) => color !== next.palette[index]);

  return paletteChanged ? [...changed, 'palette'] : changed;
}

export function settingInvalidation(key: keyof RenderSettings): InvalidationKind {
  if (key === 'exposure' || key === 'denoiseStrength') {
    return 'presentation';
  }

  if (RADIANCE_SETTINGS.has(key)) {
    return 'radiance';
  }

  return 'geometry';
}

export function mergeInvalidation(
  first: InvalidationKind,
  second: InvalidationKind,
): InvalidationKind {
  return INVALIDATION_PRIORITY[first] >= INVALIDATION_PRIORITY[second] ? first : second;
}

export function classifySettingsChange(
  previous: RenderSettings,
  next: RenderSettings,
): InvalidationKind {
  return getChangedSettingKeys(previous, next).reduce<InvalidationKind>(
    (result, key) => mergeInvalidation(result, settingInvalidation(key)),
    'none',
  );
}

export function settingsEqual(first: RenderSettings, second: RenderSettings): boolean {
  return getChangedSettingKeys(first, second).length === 0;
}
