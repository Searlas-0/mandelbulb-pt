import type { Vec3 } from '../state/types';

/** Arithmetic used for the currently visible implicit geometry. */
export type GeometryPrecision =
  | 'f32'
  | 'double-single'
  | 'triple-single'
  | 'landscape-reference';

export type PrecisionTier = GeometryPrecision | 'limit' | 'deep-unavailable';

export interface PrecisionPolicy {
  readonly tier: PrecisionTier;
  readonly pixelWorldSize: number;
  readonly precisionFloorWorld: number;
  readonly precisionFloorLocal: number;
  readonly magnification: number;
  readonly f32Ulp: number;
  readonly doubleSingleUlp: number;
  readonly tripleSingleUlp: number;
  /** Spacing of the JavaScript binary64 camera anchor. */
  readonly hostUlp: number;
  /** Compatibility alias for the deepest arithmetic spacing. */
  readonly deepUlp: number;
}

const F32_SIGNIFICAND_BITS = 23;
const DOUBLE_SINGLE_SIGNIFICAND_BITS = 44;
// Three normalized f32 components retain about 65 bits for the operations used
// by the bulb. Model only 62 so the frontier includes guard bits for a long DE
// recurrence. The host pivot is binary64, but camera-relative ray offsets are
// added on the GPU and therefore retain the extra expansion components.
const TRIPLE_SINGLE_SIGNIFICAND_BITS = 62;
const F32_SWITCH_MARGIN = 64;
const TRIPLE_SINGLE_SWITCH_MARGIN = 32;
const TRIPLE_SINGLE_STOP_MARGIN = 16;
const HOST_ANCHOR_STOP_MARGIN = 16;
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

/** Split a host binary64 value into a normalized three-f32 expansion. */
export function splitFloat64Triple(value: number): readonly [number, number, number] {
  const finite = Number.isFinite(value)
    ? Math.min(MAX_FINITE_F32, Math.max(-MAX_FINITE_F32, value))
    : 0;
  const high = Math.fround(finite);
  const middle = Math.fround(finite - high);
  const low = Math.fround(finite - high - middle);
  return [high, middle, low];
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

export function splitVec3Triple(value: Vec3): {
  readonly high: Vec3;
  readonly middle: Vec3;
  readonly low: Vec3;
} {
  const x = splitFloat64Triple(value[0]);
  const y = splitFloat64Triple(value[1]);
  const z = splitFloat64Triple(value[2]);
  return {
    high: [x[0], y[0], z[0]],
    middle: [x[1], y[1], z[1]],
    low: [x[2], y[2], z[2]],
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
  /** World-space depth at which projected pixel size is evaluated. */
  distance: number;
  /** World units represented by one shader-local unit. Defaults to distance. */
  coordinateScale?: number;
  fovDegrees: number;
  renderHeight: number;
  deepAvailable: boolean;
}): PrecisionPolicy {
  const distance = finitePositive(options.distance, 1);
  const coordinateScale = finitePositive(options.coordinateScale ?? distance, distance);
  const height = finitePositive(options.renderHeight, 1);
  const fovDegrees = Number.isFinite(options.fovDegrees) ? options.fovDegrees : 42;
  const fov = Math.min(179, Math.max(1, fovDegrees)) * (Math.PI / 180);
  const anchorMagnitude = Math.max(
    1,
    ...options.pivot.map((component) => Math.abs(Number.isFinite(component) ? component : 0)),
  );
  const pixelWorldSize = (2 * distance * Math.tan(fov / 2)) / height;
  const f32Ulp = ulpAtMagnitude(anchorMagnitude, F32_SIGNIFICAND_BITS);
  const doubleSingleUlp = ulpAtMagnitude(anchorMagnitude, DOUBLE_SINGLE_SIGNIFICAND_BITS);
  const tripleSingleUlp = ulpAtMagnitude(anchorMagnitude, TRIPLE_SINGLE_SIGNIFICAND_BITS);
  const hostUlp = ulpAtMagnitude(anchorMagnitude, 52);

  let tier: PrecisionTier = 'f32';
  if (pixelWorldSize < F32_SWITCH_MARGIN * f32Ulp) {
    if (!options.deepAvailable) {
      tier = 'deep-unavailable';
    } else if (
      distance < HOST_ANCHOR_STOP_MARGIN * hostUlp
      || pixelWorldSize < TRIPLE_SINGLE_STOP_MARGIN * tripleSingleUlp
    ) {
      tier = 'limit';
    } else if (pixelWorldSize < TRIPLE_SINGLE_SWITCH_MARGIN * doubleSingleUlp) {
      tier = 'triple-single';
    } else {
      tier = 'double-single';
    }
  }

  const activeUlp = tier === 'f32' || tier === 'deep-unavailable'
    ? f32Ulp
    : tier === 'double-single'
      ? doubleSingleUlp
      : tripleSingleUlp;
  const precisionFloorWorld = activeUlp * EPSILON_MARGIN;
  return {
    tier,
    pixelWorldSize,
    precisionFloorWorld,
    precisionFloorLocal: precisionFloorWorld / coordinateScale,
    magnification: 3.4 / distance,
    f32Ulp,
    doubleSingleUlp,
    tripleSingleUlp,
    hostUlp,
    deepUlp: tripleSingleUlp,
  };
}

/**
 * Smallest camera distance that satisfies both the projected-coordinate and
 * host binary64 anchor margins.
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
  const bits = options.deepAvailable
    ? TRIPLE_SINGLE_SIGNIFICAND_BITS
    : F32_SIGNIFICAND_BITS;
  const margin = options.deepAvailable
    ? TRIPLE_SINGLE_STOP_MARGIN
    : F32_SWITCH_MARGIN;
  const projectedFloor = (margin * ulpAtMagnitude(anchorMagnitude, bits) * height)
    / (2 * tangent);
  const hostAnchorFloor = options.deepAvailable
    ? HOST_ANCHOR_STOP_MARGIN * ulpAtMagnitude(anchorMagnitude, 52)
    : 0;
  return Math.max(projectedFloor, hostAnchorFloor);
}
