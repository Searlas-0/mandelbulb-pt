import type { RenderSettings } from './types';

export type NumericSettingKey = Exclude<keyof RenderSettings, 'palette'>;

export type InvalidationKind =
  | 'none'
  | 'presentation'
  | 'schedule'
  | 'accumulation';

interface NumericRange {
  min: number;
  max: number;
  integer?: boolean;
}

export const SETTING_LIMITS: Readonly<Record<NumericSettingKey, NumericRange>> = {
  power: { min: 2, max: 16 },
  maxIterations: { min: 4, max: 64, integer: true },
  bailout: { min: 2, max: 64 },
  hitEpsilon: { min: 0.00001, max: 0.01 },
  marchSafety: { min: 0.5, max: 1 },
  maxSteps: { min: 32, max: 192, integer: true },
  maxBounces: { min: 1, max: 3, integer: true },
  maxSamples: { min: 1, max: 1024, integer: true },
  sunAzimuth: { min: -180, max: 180 },
  sunElevation: { min: -89, max: 89 },
  sunAngularRadius: { min: 0.05, max: 10 },
  sunIntensity: { min: 0, max: 50 },
  skyIntensity: { min: 0, max: 10 },
  palettePhase: { min: 0, max: 1 },
  fovDegrees: { min: 20, max: 100 },
  aperture: { min: 0, max: 0.2 },
  focalDistance: { min: 0.1, max: 50 },
  exposure: { min: 0.05, max: 8 },
};

export const DEFAULT_SETTINGS: RenderSettings = {
  power: 8,
  maxIterations: 36,
  bailout: 4,
  hitEpsilon: 0.0005,
  marchSafety: 0.8,
  maxSteps: 192,
  maxBounces: 2,
  maxSamples: 1024,
  sunAzimuth: 35,
  sunElevation: 50,
  sunAngularRadius: 1,
  sunIntensity: 7,
  skyIntensity: 0.65,
  palette: ['#07131e', '#2ec4b6', '#ffe6b0'],
  palettePhase: 0.25,
  fovDegrees: 42,
  aperture: 0.008,
  focalDistance: 3.4,
  exposure: 0.4,
};

const NUMERIC_SETTING_KEYS = Object.keys(SETTING_LIMITS) as NumericSettingKey[];

const INVALIDATION_PRIORITY: Readonly<Record<InvalidationKind, number>> = {
  none: 0,
  presentation: 1,
  schedule: 2,
  accumulation: 3,
};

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
  if (key === 'exposure') {
    return 'presentation';
  }

  if (key === 'maxSamples') {
    return 'schedule';
  }

  return 'accumulation';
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
