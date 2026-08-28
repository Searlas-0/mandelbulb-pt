import type { Vec3 } from '../state/types';
import {
  addVec3,
  dotVec3,
  lengthVec3,
  normalizeVec3,
  scaleVec3,
  subtractVec3,
} from './math';
import {
  adjustBinaryScale,
  binaryScaleRatio,
  type BinaryScale,
} from './exact';

export interface SignedDistanceProbe {
  /** Signed distance in the same local units as the queried point. */
  readonly distance: number;
  /** Optional outward-facing surface normal. */
  readonly normal?: Vec3;
}

export type SignedDistanceSampler = (position: Vec3) => SignedDistanceProbe;

export interface SlidingCollisionOptions {
  /** Camera body radius in the sampler's local units. */
  readonly radius: number;
  readonly skin?: number;
  readonly marchSafety?: number;
  readonly maximumMarchSteps?: number;
  readonly maximumSlides?: number;
  readonly normalEpsilon?: number;
}

export interface SlidingCollisionResult {
  readonly position: Vec3;
  readonly appliedDisplacement: Vec3;
  readonly remainingDisplacement: Vec3;
  readonly collided: boolean;
  readonly contacts: readonly Vec3[];
}

export interface ProximitySpeedOptions {
  readonly radius: number;
  /** Clearance after which movement is no longer slowed, in radii. */
  readonly brakingRadii?: number;
  readonly minimumSpeedScale?: number;
}

const COLLISION_EPSILON = 1e-12;

/** Keeps the collision body proportional to the exact explorer scale. */
export function collisionRadiusScale(
  explorerScale: BinaryScale,
  radiusAtUnitScale: number,
): BinaryScale {
  if (!Number.isFinite(radiusAtUnitScale) || radiusAtUnitScale <= 0) {
    throw new RangeError('The unit-scale collision radius must be finite and positive.');
  }
  return adjustBinaryScale(explorerScale, Math.log2(radiusAtUnitScale));
}

/** Number-space approximation for local collision solvers near their current origin. */
export function collisionRadiusForScale(
  explorerScale: BinaryScale,
  referenceScale: BinaryScale,
  radiusAtReferenceScale: number,
): number {
  if (!Number.isFinite(radiusAtReferenceScale) || radiusAtReferenceScale <= 0) {
    throw new RangeError('The reference collision radius must be finite and positive.');
  }
  const radius = radiusAtReferenceScale * binaryScaleRatio(referenceScale, explorerScale);
  return Math.max(Number.MIN_VALUE, radius);
}

/**
 * Smoothly brakes near a surface. The returned factor is continuous with zero
 * slope at both ends, preventing visible speed changes as DE estimates jitter.
 */
export function proximitySpeedScale(
  signedDistance: number,
  options: ProximitySpeedOptions,
): number {
  const radius = positiveFinite(options.radius, 'Camera collision radius');
  const brakingRadii = Math.max(0.01, finite(options.brakingRadii, 6));
  const minimum = clamp(finite(options.minimumSpeedScale, 0.06), 0, 1);
  if (!Number.isFinite(signedDistance)) {
    return minimum;
  }
  const clearance = signedDistance - radius;
  const amount = clamp(clearance / (radius * brakingRadii), 0, 1);
  const smooth = amount * amount * (3 - 2 * amount);
  return minimum + (1 - minimum) * smooth;
}

/** Removes only the into-surface component, preserving tangent motion. */
export function projectDisplacementOntoSurface(
  displacement: Vec3,
  outwardNormal: Vec3,
): Vec3 {
  const normal = normalizeVec3(outwardNormal, [0, 0, 1]);
  const intoSurface = dotVec3(displacement, normal);
  return intoSurface < 0
    ? subtractVec3(displacement, scaleVec3(normal, intoSurface))
    : [...displacement];
}

/**
 * Conservatively sphere-traces a requested move and resolves contacts by
 * smooth sliding. This helper is deterministic and contains no renderer state;
 * callers may use either the exact DE or a conservative motion proxy sampler.
 */
export function resolveSlidingCollision(
  start: Vec3,
  requestedDisplacement: Vec3,
  sample: SignedDistanceSampler,
  options: SlidingCollisionOptions,
): SlidingCollisionResult {
  const radius = positiveFinite(options.radius, 'Camera collision radius');
  const skin = Math.max(
    radius * 1e-5,
    finite(options.skin, radius * 0.02),
  );
  const safety = clamp(finite(options.marchSafety, 0.8), 0.05, 1);
  const maximumMarchSteps = integerInRange(options.maximumMarchSteps, 4, 256, 64);
  const maximumSlides = integerInRange(options.maximumSlides, 1, 8, 4);
  const normalEpsilon = Math.max(
    radius * 1e-5,
    finite(options.normalEpsilon, Math.max(radius * 0.05, 1e-6)),
  );

  let position: Vec3 = [...start];
  let remaining: Vec3 = [...requestedDisplacement];
  const contacts: Vec3[] = [];

  for (let slide = 0; slide < maximumSlides; slide += 1) {
    if (lengthVec3(remaining) <= COLLISION_EPSILON) {
      remaining = [0, 0, 0];
      break;
    }

    const trace = traceCollisionSegment(
      position,
      remaining,
      sample,
      radius,
      skin,
      safety,
      maximumMarchSteps,
    );
    position = trace.position;
    if (trace.probe === null) {
      remaining = [0, 0, 0];
      break;
    }

    if (!Number.isFinite(trace.probe.distance)) {
      // Unknown DE values are blocking: never turn numerical failure into a wall pass.
      contacts.push(normalizeVec3(scaleVec3(remaining, -1), [0, 0, 1]));
      break;
    }

    const normal = trace.probe.normal === undefined
      ? estimateNormal(position, sample, normalEpsilon)
      : normalizeVec3(trace.probe.normal, [0, 0, 1]);
    contacts.push(normal);

    const clearance = trace.probe.distance - radius;
    const outwardNudge = Math.max(0, skin - clearance);
    if (outwardNudge > 0) {
      position = addVec3(position, scaleVec3(normal, outwardNudge));
    }

    const untraveled = scaleVec3(remaining, Math.max(0, 1 - trace.fraction));
    const slid = projectDisplacementOntoSurface(untraveled, normal);
    if (lengthVec3(slid) >= lengthVec3(untraveled) - COLLISION_EPSILON) {
      // A purely tangent/outward request is safe after the skin nudge.
      position = addVec3(position, slid);
      remaining = [0, 0, 0];
      break;
    }
    remaining = slid;
  }

  return {
    position,
    appliedDisplacement: subtractVec3(position, start),
    remainingDisplacement: remaining,
    collided: contacts.length > 0,
    contacts,
  };
}

interface SegmentTrace {
  readonly position: Vec3;
  readonly fraction: number;
  readonly probe: SignedDistanceProbe | null;
}

function traceCollisionSegment(
  start: Vec3,
  displacement: Vec3,
  sample: SignedDistanceSampler,
  radius: number,
  skin: number,
  safety: number,
  maximumSteps: number,
): SegmentTrace {
  const length = lengthVec3(displacement);
  const direction = scaleVec3(displacement, 1 / length);
  let traveled = 0;
  let lastSafe = 0;

  for (let step = 0; step < maximumSteps; step += 1) {
    const position = addVec3(start, scaleVec3(direction, traveled));
    const probe = sample(position);
    const clearance = Number.isFinite(probe.distance)
      ? probe.distance - radius
      : Number.NEGATIVE_INFINITY;
    if (clearance <= skin) {
      return {
        position: addVec3(start, scaleVec3(direction, lastSafe)),
        fraction: lastSafe / length,
        probe,
      };
    }
    if (traveled >= length - COLLISION_EPSILON) {
      return { position: addVec3(start, displacement), fraction: 1, probe: null };
    }

    lastSafe = traveled;
    const advance = Math.max(skin * 0.25, clearance * safety);
    traveled = Math.min(length, traveled + advance);
  }

  // Exhausting the conservative march budget is treated as a blocking contact.
  const position = addVec3(start, scaleVec3(direction, lastSafe));
  return { position, fraction: lastSafe / length, probe: sample(position) };
}

function estimateNormal(
  point: Vec3,
  sample: SignedDistanceSampler,
  epsilon: number,
): Vec3 {
  const axis = (x: number, y: number, z: number): number =>
    finite(sample([point[0] + x, point[1] + y, point[2] + z]).distance, 0);
  return normalizeVec3([
    axis(epsilon, 0, 0) - axis(-epsilon, 0, 0),
    axis(0, epsilon, 0) - axis(0, -epsilon, 0),
    axis(0, 0, epsilon) - axis(0, 0, -epsilon),
  ], [0, 0, 1]);
}

function finite(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? (value ?? fallback) : fallback;
}

function positiveFinite(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and positive.`);
  }
  return value;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function integerInRange(
  value: number | undefined,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  return Math.round(clamp(finite(value, fallback), minimum, maximum));
}
