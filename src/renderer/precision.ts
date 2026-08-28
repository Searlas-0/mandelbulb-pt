import type { Vec3 } from '../state/types';

export type PrecisionTier = 'f32' | 'deep' | 'limit' | 'deep-unavailable';

export interface PrecisionPolicy {
  readonly tier: PrecisionTier;
  readonly pixelWorldSize: number;
  readonly precisionFloorWorld: number;
  readonly precisionFloorLocal: number;
  readonly magnification: number;
  readonly f32Ulp: number;
  readonly deepUlp: number;
}

const F32_SIGNIFICAND_BITS = 23;
const DEEP_SIGNIFICAND_BITS = 44;
const F32_SWITCH_MARGIN = 64;
const DEEP_STOP_MARGIN = 32;
const EPSILON_MARGIN = 16;
const MAX_FINITE_F32 = 3.4028234663852886e38;

function finitePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Split a host binary64 value into the sum of two shader f32 values. */
export function splitFloat64(value: number): readonly [number, number] {
  const finite = Number.isFinite(value)
    ? Math.min(MAX_FINITE_F32, Math.max(-MAX_FINITE_F32, value))
    : 0;
  const high = Math.fround(finite);
  return [high, Math.fround(finite - high)];
}

export function splitVec3(value: Vec3): { readonly high: Vec3; readonly low: Vec3 } {
  const x = splitFloat64(value[0]);
  const y = splitFloat64(value[1]);
  const z = splitFloat64(value[2]);
  return {
    high: [x[0], y[0], z[0]],
    low: [x[1], y[1], z[1]],
  };
}

/** Conservative spacing of a normalized binary value around |value|. */
export function ulpAtMagnitude(value: number, significandBits: number): number {
  const magnitude = Math.max(1, Math.abs(Number.isFinite(value) ? value : 1));
  const exponent = Math.floor(Math.log2(magnitude));
  return 2 ** (exponent - significandBits);
}

export function computePrecisionPolicy(options: {
  pivot: Vec3;
  distance: number;
  fovDegrees: number;
  renderHeight: number;
  deepAvailable: boolean;
}): PrecisionPolicy {
  const distance = finitePositive(options.distance, 1);
  const height = finitePositive(options.renderHeight, 1);
  const fovDegrees = Number.isFinite(options.fovDegrees) ? options.fovDegrees : 42;
  const fov = Math.min(179, Math.max(1, fovDegrees)) * (Math.PI / 180);
  const anchorMagnitude = Math.max(
    1,
    ...options.pivot.map((component) => Math.abs(Number.isFinite(component) ? component : 0)),
  );
  const pixelWorldSize = (2 * distance * Math.tan(fov / 2)) / height;
  const f32Ulp = ulpAtMagnitude(anchorMagnitude, F32_SIGNIFICAND_BITS);
  const deepUlp = ulpAtMagnitude(anchorMagnitude, DEEP_SIGNIFICAND_BITS);

  let tier: PrecisionTier = 'f32';
  if (pixelWorldSize < F32_SWITCH_MARGIN * f32Ulp) {
    if (!options.deepAvailable) {
      tier = 'deep-unavailable';
    } else if (pixelWorldSize < DEEP_STOP_MARGIN * deepUlp) {
      tier = 'limit';
    } else {
      tier = 'deep';
    }
  }

  const activeUlp = tier === 'f32' || tier === 'deep-unavailable' ? f32Ulp : deepUlp;
  const precisionFloorWorld = activeUlp * EPSILON_MARGIN;
  return {
    tier,
    pixelWorldSize,
    precisionFloorWorld,
    precisionFloorLocal: precisionFloorWorld / distance,
    magnification: 3.4 / distance,
    f32Ulp,
    deepUlp,
  };
}

/**
 * Smallest camera distance at which one pixel remains wider than the active
 * coordinate representation's conservative stop margin.
 */
export function minimumResolvableDistance(options: {
  pivot: Vec3;
  fovDegrees: number;
  renderHeight: number;
  deepAvailable: boolean;
}): number {
  const height = finitePositive(options.renderHeight, 1);
  const fovDegrees = Number.isFinite(options.fovDegrees) ? options.fovDegrees : 42;
  const tangent = Math.tan(Math.min(179, Math.max(1, fovDegrees)) * (Math.PI / 360));
  const anchorMagnitude = Math.max(
    1,
    ...options.pivot.map((component) => Math.abs(Number.isFinite(component) ? component : 0)),
  );
  const bits = options.deepAvailable ? DEEP_SIGNIFICAND_BITS : F32_SIGNIFICAND_BITS;
  const margin = options.deepAvailable ? DEEP_STOP_MARGIN : F32_SWITCH_MARGIN;
  return (margin * ulpAtMagnitude(anchorMagnitude, bits) * height) / (2 * tangent);
}
