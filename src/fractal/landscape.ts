import type { Complex } from './complex';
import {
  evaluateMandelbrot,
  type MandelbrotEvaluation,
  type MandelbrotEvaluationOptions,
} from './mandelbrot';

export type Vec2 = readonly [x: number, y: number];

export interface LogReliefOptions {
  /** World-space width represented by one unit of normalized exterior distance. */
  readonly chartScale: number;
  /** Signed height between the interior plateau and saturated exterior relief. */
  readonly reliefHeight?: number;
  readonly baseHeight?: number;
  /** Normalized distance `distance / chartScale` at which relief saturates. */
  readonly cutoffNormalizedDistance?: number;
}

export interface LogReliefSample {
  readonly height: number;
  /** dh/dd, where d is the exterior distance estimate. */
  readonly derivativeByDistance: number;
  readonly normalizedLogDistance: number;
  readonly blend: number;
}

export interface MandelbrotLandscapeOptions extends MandelbrotEvaluationOptions, LogReliefOptions {
  /** Central-difference spacing in chart coordinates. Defaults relative to chart scale. */
  readonly gradientStep?: number;
}

export interface MandelbrotLandscapeSample extends LogReliefSample {
  readonly gradient: Vec2;
  readonly mandelbrot: MandelbrotEvaluation;
}

const DEFAULT_RELIEF_HEIGHT = 0.36;
const DEFAULT_CUTOFF_NORMALIZED_DISTANCE = 8;

function finitePositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and positive`);
  }
  return value;
}

function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be finite`);
  }
  return value;
}

/** Quintic smoothstep. Extending it by constants outside [0, 1] is C2. */
export function smootherstepC2(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Derivative of the constant-extended quintic smootherstep. */
export function smootherstepC2Derivative(value: number): number {
  if (!(value > 0 && value < 1)) {
    return 0;
  }
  return 30 * value * value * (value - 1) * (value - 1);
}

/**
 * Convert an exterior distance into bounded terrain relief.
 *
 * With `u = d / chartScale`, `t = log(1 + u) / log(1 + cutoff)`, and
 * `S(t) = 6t^5 - 15t^4 + 10t^3`, the height is
 * `baseHeight + reliefHeight S(clamp(t, 0, 1))`. The response and its first
 * two derivatives meet the constant plateaus continuously.
 */
export function evaluateLogDistanceRelief(
  distanceEstimate: number,
  options: LogReliefOptions,
): LogReliefSample {
  const chartScale = finitePositive(options.chartScale, 'chartScale');
  const reliefHeight = finite(options.reliefHeight ?? DEFAULT_RELIEF_HEIGHT, 'reliefHeight');
  const baseHeight = finite(options.baseHeight ?? 0, 'baseHeight');
  const cutoff = finitePositive(
    options.cutoffNormalizedDistance ?? DEFAULT_CUTOFF_NORMALIZED_DISTANCE,
    'cutoffNormalizedDistance',
  );
  const distance = Number.isFinite(distanceEstimate)
    ? Math.max(0, distanceEstimate)
    : Number.POSITIVE_INFINITY;
  const denominator = Math.log1p(cutoff);
  const rawLogDistance = Math.log1p(distance / chartScale) / denominator;
  const normalizedLogDistance = Math.min(1, Math.max(0, rawLogDistance));
  const blend = smootherstepC2(normalizedLogDistance);
  const derivativeByDistance = Number.isFinite(distance) && rawLogDistance > 0 && rawLogDistance < 1
    ? (
      reliefHeight
      * smootherstepC2Derivative(rawLogDistance)
      / ((chartScale + distance) * denominator)
    )
    : 0;

  return {
    height: baseHeight + reliefHeight * blend,
    derivativeByDistance,
    normalizedLogDistance,
    blend,
  };
}

function evaluateHeightOnly(c: Complex, options: MandelbrotLandscapeOptions): number {
  const result = evaluateMandelbrot(c, options);
  return evaluateLogDistanceRelief(result.distanceEstimate, options).height;
}

/**
 * Sample the landscape graph and a stable central-difference height gradient.
 * `gradient` is `(dh/dx, dh/dy)` in the same chart coordinates as `c`.
 */
export function evaluateMandelbrotLandscape(
  c: Complex,
  options: MandelbrotLandscapeOptions,
): MandelbrotLandscapeSample {
  const chartScale = finitePositive(options.chartScale, 'chartScale');
  const gradientStep = finitePositive(
    options.gradientStep ?? Math.max(chartScale * 1e-3, Number.EPSILON * 64),
    'gradientStep',
  );
  const mandelbrot = evaluateMandelbrot(c, options);
  const relief = evaluateLogDistanceRelief(mandelbrot.distanceEstimate, options);
  const xMinus = evaluateHeightOnly([c[0] - gradientStep, c[1]], options);
  const xPlus = evaluateHeightOnly([c[0] + gradientStep, c[1]], options);
  const yMinus = evaluateHeightOnly([c[0], c[1] - gradientStep], options);
  const yPlus = evaluateHeightOnly([c[0], c[1] + gradientStep], options);
  const inverseSpan = 0.5 / gradientStep;

  return {
    ...relief,
    gradient: [
      (xPlus - xMinus) * inverseSpan,
      (yPlus - yMinus) * inverseSpan,
    ],
    mandelbrot,
  };
}

