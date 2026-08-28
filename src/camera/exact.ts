import type { CameraState, Vec3 } from '../state/types';
import {
  addVec3,
  getCameraBasis,
  getCameraPose,
  MAX_LOG2_DISTANCE,
  MIN_LOG2_DISTANCE,
  normalizeVec3,
  scaleVec3,
} from './math';

/** JSON-safe representation of the exact value `coefficient * 2^exponent2`. */
export interface DyadicJSON {
  readonly coefficient: string;
  readonly exponent2: number;
}

/** A normalized base-two scale: `2^(octave + fraction)`, with `-0.5 <= fraction < 0.5`. */
export interface BinaryScale {
  readonly octave: number;
  readonly fraction: number;
}

export type ExactVec3 = readonly [DyadicJSON, DyadicJSON, DyadicJSON];
export type Quaternion = readonly [number, number, number, number];

/**
 * Direct-pose camera state used by deep navigation and V2 recordings.
 *
 * `orientation` is `[x, y, z, w]` and rotates the conventional camera basis
 * (+X right, +Y up, -Z forward) into world space. Unlike legacy CameraState,
 * changing `explorerScale` does not move the physical camera.
 */
export interface CameraStateV2 {
  readonly position: ExactVec3;
  readonly orientation: Quaternion;
  readonly explorerScale: BinaryScale;
  readonly movementRate: number;
}

export interface BinaryScaleBounds {
  readonly minimum?: BinaryScale;
  readonly maximum?: BinaryScale;
}

const COEFFICIENT_PATTERN = /^-?(?:0|[1-9][0-9]*)$/;
const FLOAT64_FRACTION_BITS = 52;
const FLOAT64_EXPONENT_BIAS = 1023;
const FLOAT64_SUBNORMAL_EXPONENT = -1074;
const VECTOR_COMPONENTS = 3;
const QUATERNION_COMPONENTS = 4;

export function normalizeDyadic(value: DyadicJSON): DyadicJSON {
  if (!COEFFICIENT_PATTERN.test(value.coefficient)) {
    throw new TypeError('A dyadic coefficient must be a canonical base-10 integer string.');
  }
  if (!Number.isSafeInteger(value.exponent2)) {
    throw new TypeError('A dyadic exponent must be a safe integer.');
  }

  let coefficient = BigInt(value.coefficient);
  let exponent2 = value.exponent2;
  if (coefficient === 0n) {
    return { coefficient: '0', exponent2: 0 };
  }

  while ((coefficient & 1n) === 0n) {
    coefficient >>= 1n;
    exponent2 += 1;
    if (!Number.isSafeInteger(exponent2)) {
      throw new RangeError('Normalizing the dyadic value overflowed its exponent.');
    }
  }

  return { coefficient: coefficient.toString(), exponent2 };
}

/** Converts an IEEE-754 double to a mathematically exact dyadic value. */
export function numberToDyadic(value: number): DyadicJSON {
  if (!Number.isFinite(value)) {
    throw new TypeError('Only finite numbers can be converted to dyadic values.');
  }
  if (value === 0) {
    return { coefficient: '0', exponent2: 0 };
  }

  const bytes = new ArrayBuffer(8);
  const view = new DataView(bytes);
  view.setFloat64(0, value, false);
  const high = view.getUint32(0, false);
  const low = view.getUint32(4, false);
  const negative = (high >>> 31) !== 0;
  const encodedExponent = (high >>> 20) & 0x7ff;
  const fraction = (BigInt(high & 0x000f_ffff) << 32n) | BigInt(low);

  const coefficient = encodedExponent === 0
    ? fraction
    : (1n << BigInt(FLOAT64_FRACTION_BITS)) | fraction;
  const exponent2 = encodedExponent === 0
    ? FLOAT64_SUBNORMAL_EXPONENT
    : encodedExponent - FLOAT64_EXPONENT_BIAS - FLOAT64_FRACTION_BITS;

  return normalizeDyadic({
    coefficient: (negative ? -coefficient : coefficient).toString(),
    exponent2,
  });
}

/** Converts an exact dyadic to the nearest representable JavaScript number. */
export function dyadicToNumber(value: DyadicJSON): number {
  const normalized = normalizeDyadic(value);
  const coefficient = BigInt(normalized.coefficient);
  if (coefficient === 0n) {
    return 0;
  }

  const negative = coefficient < 0n;
  const magnitude = negative ? -coefficient : coefficient;
  const bitLength = magnitude.toString(2).length;
  const discardedBits = Math.max(0, bitLength - 53);
  let leadingInteger = magnitude >> BigInt(discardedBits);
  if (discardedBits > 0) {
    const remainder = magnitude - (leadingInteger << BigInt(discardedBits));
    const halfway = 1n << BigInt(discardedBits - 1);
    if (remainder > halfway || (remainder === halfway && (leadingInteger & 1n) !== 0n)) {
      leadingInteger += 1n;
    }
  }
  const leading = Number(leadingInteger);
  const exponent = normalized.exponent2 + discardedBits;
  const firstExponent = Math.min(1023, Math.max(-1022, exponent));
  const result = leading * 2 ** firstExponent * 2 ** (exponent - firstExponent);
  return negative ? -result : result;
}

export function cloneDyadic(value: DyadicJSON): DyadicJSON {
  const normalized = normalizeDyadic(value);
  return { ...normalized };
}

export function addDyadic(first: DyadicJSON, second: DyadicJSON): DyadicJSON {
  const left = normalizeDyadic(first);
  const right = normalizeDyadic(second);
  const exponent2 = Math.min(left.exponent2, right.exponent2);
  const leftShift = left.exponent2 - exponent2;
  const rightShift = right.exponent2 - exponent2;
  const coefficient =
    (BigInt(left.coefficient) << BigInt(leftShift))
    + (BigInt(right.coefficient) << BigInt(rightShift));
  return normalizeDyadic({ coefficient: coefficient.toString(), exponent2 });
}

export function subtractDyadic(first: DyadicJSON, second: DyadicJSON): DyadicJSON {
  const right = normalizeDyadic(second);
  return addDyadic(first, {
    coefficient: (-BigInt(right.coefficient)).toString(),
    exponent2: right.exponent2,
  });
}

export function normalizeBinaryScale(scale: BinaryScale): BinaryScale {
  if (!Number.isSafeInteger(scale.octave) || !Number.isFinite(scale.fraction)) {
    throw new TypeError('A binary scale needs a safe integer octave and finite fraction.');
  }

  const carry = Math.floor(scale.fraction + 0.5);
  let octave = scale.octave + carry;
  if (!Number.isSafeInteger(octave)) {
    throw new RangeError('Normalizing the binary scale overflowed its octave.');
  }
  let fraction = scale.fraction - carry;
  if (fraction >= 0.5) {
    fraction -= 1;
    octave += 1;
  } else if (fraction < -0.5) {
    fraction += 1;
    octave -= 1;
  }
  if (!Number.isSafeInteger(octave)) {
    throw new RangeError('Normalizing the binary scale overflowed its octave.');
  }
  if (fraction === 0) {
    fraction = 0;
  }
  return { octave, fraction };
}

export function binaryScaleFromLog2(log2Scale: number): BinaryScale {
  if (!Number.isFinite(log2Scale)) {
    throw new TypeError('A binary scale logarithm must be finite.');
  }
  const octave = Math.floor(log2Scale + 0.5);
  if (!Number.isSafeInteger(octave)) {
    throw new RangeError('The binary scale octave is outside the safe integer range.');
  }
  return normalizeBinaryScale({ octave, fraction: log2Scale - octave });
}

export function binaryScaleToLog2(scale: BinaryScale): number {
  const normalized = normalizeBinaryScale(scale);
  return normalized.octave + normalized.fraction;
}

export function compareBinaryScales(first: BinaryScale, second: BinaryScale): number {
  const left = normalizeBinaryScale(first);
  const right = normalizeBinaryScale(second);
  return left.octave === right.octave
    ? Math.sign(left.fraction - right.fraction)
    : Math.sign(left.octave - right.octave);
}

export function adjustBinaryScale(
  scale: BinaryScale,
  deltaLog2: number,
  bounds: BinaryScaleBounds = {},
): BinaryScale {
  if (!Number.isFinite(deltaLog2)) {
    throw new TypeError('A binary scale delta must be finite.');
  }
  const current = normalizeBinaryScale(scale);
  const integerDelta = Math.trunc(deltaLog2);
  if (!Number.isSafeInteger(current.octave + integerDelta)) {
    throw new RangeError('Adjusting the binary scale overflowed its octave.');
  }
  let adjusted = normalizeBinaryScale({
    octave: current.octave + integerDelta,
    fraction: current.fraction + (deltaLog2 - integerDelta),
  });

  if (bounds.minimum && compareBinaryScales(adjusted, bounds.minimum) < 0) {
    adjusted = normalizeBinaryScale(bounds.minimum);
  }
  if (bounds.maximum && compareBinaryScales(adjusted, bounds.maximum) > 0) {
    adjusted = normalizeBinaryScale(bounds.maximum);
  }
  return adjusted;
}

/** Returns `to / from`, naturally underflowing or overflowing at Number limits. */
export function binaryScaleRatio(from: BinaryScale, to: BinaryScale): number {
  return 2 ** (binaryScaleToLog2(to) - binaryScaleToLog2(from));
}

export function exactVec3FromNumber(vector: Vec3): ExactVec3 {
  return [
    numberToDyadic(vector[0]),
    numberToDyadic(vector[1]),
    numberToDyadic(vector[2]),
  ];
}

export function exactVec3ToNumber(vector: ExactVec3): Vec3 {
  assertTupleLength(vector, VECTOR_COMPONENTS, 'An exact position');
  return [
    dyadicToNumber(vector[0]),
    dyadicToNumber(vector[1]),
    dyadicToNumber(vector[2]),
  ];
}

export function cloneExactVec3(vector: ExactVec3): ExactVec3 {
  assertTupleLength(vector, VECTOR_COMPONENTS, 'An exact position');
  return [cloneDyadic(vector[0]), cloneDyadic(vector[1]), cloneDyadic(vector[2])];
}

export function normalizeQuaternion(quaternion: Quaternion): Quaternion {
  assertTupleLength(quaternion, QUATERNION_COMPONENTS, 'A quaternion');
  if (!quaternion.every(Number.isFinite)) {
    throw new TypeError('Quaternion components must all be finite.');
  }
  const magnitude = Math.hypot(...quaternion);
  if (magnitude < 1e-12) {
    throw new RangeError('A camera quaternion cannot have zero length.');
  }

  let normalized = quaternion.map((component) => component / magnitude) as unknown as Quaternion;
  const firstSignificant = [normalized[3], normalized[0], normalized[1], normalized[2]]
    .find((component) => Math.abs(component ?? 0) > 1e-15) ?? 1;
  if (firstSignificant < 0) {
    normalized = normalized.map((component) => -component) as unknown as Quaternion;
  }
  return normalized.map((component) => component === 0 ? 0 : component) as unknown as Quaternion;
}

export function quaternionFromCamera(camera: CameraState): Quaternion {
  const basis = getCameraBasis(camera);
  const backward = scaleVec3(basis.forward, -1);
  return quaternionFromRotationColumns(basis.right, basis.up, backward);
}

export function cameraBasisFromQuaternion(quaternion: Quaternion): {
  readonly forward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
} {
  const rotation = normalizeQuaternion(quaternion);
  const right = rotateByQuaternion([1, 0, 0], rotation);
  const up = rotateByQuaternion([0, 1, 0], rotation);
  const forward = rotateByQuaternion([0, 0, -1], rotation);
  return {
    right: normalizeVec3(right, [0, 1, 0]),
    up: normalizeVec3(up, [0, 0, 1]),
    forward: normalizeVec3(forward, [-1, 0, 0]),
  };
}

export function legacyCameraToV2(camera: CameraState): CameraStateV2 {
  const pose = getCameraPose(camera);
  return {
    position: exactVec3FromNumber(pose.position),
    orientation: quaternionFromCamera(camera),
    explorerScale: binaryScaleFromLog2(camera.log2Distance),
    movementRate: camera.movementRate,
  };
}

/**
 * Lossy compatibility projection for legacy consumers. Very deep octaves are
 * clamped to the finite range of the old number-based orbit representation.
 */
export function cameraV2ToLegacy(camera: CameraStateV2): CameraState {
  const normalized = validateCameraStateV2(camera);
  const position = exactVec3ToNumber(normalized.position);
  const basis = cameraBasisFromQuaternion(normalized.orientation);
  const unclampedLog2Distance = binaryScaleToLog2(normalized.explorerScale);
  const log2Distance = Math.min(
    MAX_LOG2_DISTANCE,
    Math.max(MIN_LOG2_DISTANCE, unclampedLog2Distance),
  );
  const distance = 2 ** log2Distance;
  const outward = scaleVec3(basis.forward, -1);
  return {
    pivot: addVec3(position, scaleVec3(basis.forward, distance)),
    yawDegrees: Math.atan2(outward[1], outward[0]) * (180 / Math.PI),
    pitchDegrees: Math.asin(Math.min(1, Math.max(-1, outward[2]))) * (180 / Math.PI),
    log2Distance,
    movementRate: normalized.movementRate,
  };
}

export function validateCameraStateV2(camera: CameraStateV2): CameraStateV2 {
  if (!Number.isFinite(camera.movementRate) || camera.movementRate <= 0) {
    throw new TypeError('Camera movementRate must be finite and greater than zero.');
  }
  return {
    position: cloneExactVec3(camera.position),
    orientation: normalizeQuaternion(camera.orientation),
    explorerScale: normalizeBinaryScale(camera.explorerScale),
    movementRate: camera.movementRate,
  };
}

export function cloneCameraStateV2(camera: CameraStateV2): CameraStateV2 {
  return validateCameraStateV2(camera);
}

function quaternionFromRotationColumns(right: Vec3, up: Vec3, backward: Vec3): Quaternion {
  const m00 = right[0];
  const m01 = up[0];
  const m02 = backward[0];
  const m10 = right[1];
  const m11 = up[1];
  const m12 = backward[1];
  const m20 = right[2];
  const m21 = up[2];
  const m22 = backward[2];
  const trace = m00 + m11 + m22;
  let quaternion: Quaternion;

  if (trace > 0) {
    const scale = Math.sqrt(trace + 1) * 2;
    quaternion = [(m21 - m12) / scale, (m02 - m20) / scale, (m10 - m01) / scale, scale / 4];
  } else if (m00 > m11 && m00 > m22) {
    const scale = Math.sqrt(1 + m00 - m11 - m22) * 2;
    quaternion = [scale / 4, (m01 + m10) / scale, (m02 + m20) / scale, (m21 - m12) / scale];
  } else if (m11 > m22) {
    const scale = Math.sqrt(1 + m11 - m00 - m22) * 2;
    quaternion = [(m01 + m10) / scale, scale / 4, (m12 + m21) / scale, (m02 - m20) / scale];
  } else {
    const scale = Math.sqrt(1 + m22 - m00 - m11) * 2;
    quaternion = [(m02 + m20) / scale, (m12 + m21) / scale, scale / 4, (m10 - m01) / scale];
  }
  return normalizeQuaternion(quaternion);
}

function rotateByQuaternion(vector: Vec3, quaternion: Quaternion): Vec3 {
  const [x, y, z, w] = quaternion;
  const [vx, vy, vz] = vector;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

function assertTupleLength(value: readonly unknown[], length: number, name: string): void {
  if (value.length !== length) {
    throw new TypeError(`${name} must contain exactly ${length} components.`);
  }
}
