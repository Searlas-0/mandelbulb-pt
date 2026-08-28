import type { Vec2 } from './landscape';

export type Vec3 = readonly [x: number, y: number, z: number];

export interface HeightFieldSample {
  readonly height: number;
  readonly gradient: Vec2;
}

export type HeightFieldSampler = (x: number, y: number) => HeightFieldSample;

export interface RayHeightIntersectionOptions {
  readonly near?: number;
  readonly far: number;
  readonly surfaceEpsilon?: number;
  readonly maxSteps?: number;
  /**
   * A global upper bound on `length(gradient(height))` over the ray interval.
   * Conservativeness of the stepping rule depends on this bound being valid.
   */
  readonly maxSlope: number;
  readonly stepSafety?: number;
  readonly refinementSteps?: number;
}

export type RayHeightIntersectionReason = 'hit' | 'miss' | 'step-limit' | 'stalled';

export interface RayHeightIntersection {
  readonly hit: boolean;
  readonly reason: RayHeightIntersectionReason;
  /** Distance along the normalized ray direction. */
  readonly distance: number;
  readonly point: Vec3;
  readonly normal: Vec3;
  readonly steps: number;
  readonly refinementSteps: number;
  readonly residual: number;
}

function length3(value: Vec3): number {
  return Math.hypot(value[0], value[1], value[2]);
}

function pointOnRay(origin: Vec3, direction: Vec3, distance: number): Vec3 {
  return [
    origin[0] + direction[0] * distance,
    origin[1] + direction[1] * distance,
    origin[2] + direction[2] * distance,
  ];
}

function finitePositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and positive`);
  }
  return value;
}

export function graphSurfaceNormal(gradient: Vec2): Vec3 {
  const inverseLength = 1 / Math.hypot(gradient[0], gradient[1], 1);
  return [
    -gradient[0] * inverseLength,
    -gradient[1] * inverseLength,
    inverseLength,
  ];
}

/** First-order signed distance to `z = h(x, y)`, positive above the graph. */
export function approximateGraphSignedDistance(
  point: Vec3,
  sample: HeightFieldSample,
): number {
  return (point[2] - sample.height) / Math.hypot(sample.gradient[0], sample.gradient[1], 1);
}

interface RayFieldSample {
  readonly distance: number;
  readonly point: Vec3;
  readonly field: HeightFieldSample;
  readonly residual: number;
}

function sampleAlongRay(
  origin: Vec3,
  direction: Vec3,
  distance: number,
  sampler: HeightFieldSampler,
): RayFieldSample {
  const point = pointOnRay(origin, direction, distance);
  const field = sampler(point[0], point[1]);
  if (
    !Number.isFinite(field.height)
    || !Number.isFinite(field.gradient[0])
    || !Number.isFinite(field.gradient[1])
  ) {
    throw new RangeError('height-field samples must be finite');
  }
  return {
    distance,
    point,
    field,
    residual: point[2] - field.height,
  };
}

function resultFromSample(
  sample: RayFieldSample,
  reason: RayHeightIntersectionReason,
  steps: number,
  refinementSteps: number,
): RayHeightIntersection {
  return {
    hit: reason === 'hit',
    reason,
    distance: sample.distance,
    point: sample.point,
    normal: graphSurfaceNormal(sample.field.gradient),
    steps,
    refinementSteps,
    residual: sample.residual,
  };
}

function refineBracket(
  origin: Vec3,
  direction: Vec3,
  sampler: HeightFieldSampler,
  first: RayFieldSample,
  second: RayFieldSample,
  surfaceEpsilon: number,
  maxRefinements: number,
): { readonly sample: RayFieldSample; readonly refinements: number } {
  let lower = first.distance <= second.distance ? first : second;
  let upper = first.distance <= second.distance ? second : first;
  let best = Math.abs(lower.residual) <= Math.abs(upper.residual) ? lower : upper;

  for (let refinement = 1; refinement <= maxRefinements; refinement += 1) {
    const span = upper.distance - lower.distance;
    const denominator = upper.residual - lower.residual;
    const secant = denominator === 0
      ? Number.NaN
      : lower.distance - lower.residual * span / denominator;
    const useBisection = refinement % 2 === 0
      || !Number.isFinite(secant)
      || secant <= lower.distance + 0.1 * span
      || secant >= upper.distance - 0.1 * span;
    const candidateDistance = useBisection
      ? 0.5 * (lower.distance + upper.distance)
      : secant;
    const candidate = sampleAlongRay(origin, direction, candidateDistance, sampler);
    if (Math.abs(candidate.residual) < Math.abs(best.residual)) {
      best = candidate;
    }
    if (Math.abs(approximateGraphSignedDistance(candidate.point, candidate.field)) <= surfaceEpsilon) {
      return { sample: candidate, refinements: refinement };
    }

    if (Math.sign(candidate.residual) === Math.sign(lower.residual)) {
      lower = candidate;
    } else {
      upper = candidate;
    }
  }

  return { sample: best, refinements: maxRefinements };
}

/**
 * Intersect a ray with a height graph using a Lipschitz-safe advance followed
 * by alternating secant and bisection refinement once a sign bracket exists.
 * The input direction is normalized internally, so returned distance is in
 * world units.
 */
export function intersectHeightFieldRay(
  origin: Vec3,
  rayDirection: Vec3,
  sampler: HeightFieldSampler,
  options: RayHeightIntersectionOptions,
): RayHeightIntersection {
  const directionLength = finitePositive(length3(rayDirection), 'ray direction length');
  const direction: Vec3 = [
    rayDirection[0] / directionLength,
    rayDirection[1] / directionLength,
    rayDirection[2] / directionLength,
  ];
  const near = options.near ?? 0;
  const far = options.far;
  const surfaceEpsilon = finitePositive(options.surfaceEpsilon ?? 1e-5, 'surfaceEpsilon');
  const maxSteps = options.maxSteps ?? 256;
  const maxSlope = options.maxSlope;
  const stepSafety = options.stepSafety ?? 0.9;
  const refinementSteps = options.refinementSteps ?? 8;
  if (!Number.isFinite(near) || near < 0 || !Number.isFinite(far) || far < near) {
    throw new RangeError('ray interval must be finite and satisfy 0 <= near <= far');
  }
  if (!Number.isSafeInteger(maxSteps) || maxSteps <= 0) {
    throw new RangeError('maxSteps must be a positive safe integer');
  }
  if (!Number.isFinite(maxSlope) || maxSlope < 0) {
    throw new RangeError('maxSlope must be finite and non-negative');
  }
  if (!Number.isFinite(stepSafety) || !(stepSafety > 0 && stepSafety <= 1)) {
    throw new RangeError('stepSafety must be in (0, 1]');
  }
  if (!Number.isSafeInteger(refinementSteps) || refinementSteps < 0) {
    throw new RangeError('refinementSteps must be a non-negative safe integer');
  }

  const residualLipschitzBound = Math.abs(direction[2])
    + maxSlope * Math.hypot(direction[0], direction[1]);
  let current = sampleAlongRay(origin, direction, near, sampler);

  for (let step = 0; step < maxSteps; step += 1) {
    if (Math.abs(approximateGraphSignedDistance(current.point, current.field)) <= surfaceEpsilon) {
      return resultFromSample(current, 'hit', step, 0);
    }
    if (current.distance >= far || residualLipschitzBound === 0) {
      return resultFromSample(current, 'miss', step, 0);
    }

    const advance = stepSafety * Math.abs(current.residual) / residualLipschitzBound;
    const nextDistance = Math.min(far, current.distance + advance);
    if (!(nextDistance > current.distance)) {
      return resultFromSample(current, 'stalled', step, 0);
    }
    const next = sampleAlongRay(origin, direction, nextDistance, sampler);
    if (
      next.residual === 0
      || Math.sign(next.residual) !== Math.sign(current.residual)
    ) {
      const refined = refineBracket(
        origin,
        direction,
        sampler,
        current,
        next,
        surfaceEpsilon,
        refinementSteps,
      );
      return resultFromSample(refined.sample, 'hit', step + 1, refined.refinements);
    }
    current = next;
  }

  return resultFromSample(current, 'step-limit', maxSteps, 0);
}

