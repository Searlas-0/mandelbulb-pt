import {
  complexAdd,
  complexMagnitude,
  complexMagnitudeSquared,
  complexMultiply,
  complexScale,
  complexSquare,
  isFiniteComplex,
  type Complex,
} from './complex';

export type MandelbrotClassification =
  | 'certified-cardioid'
  | 'certified-period-2-bulb'
  | 'escaped'
  | 'iteration-capped';

export interface MandelbrotEvaluationOptions {
  /** Maximum recurrence count. Must be a positive integer. */
  readonly maxIterations?: number;
  /** Escape radius in the complex plane. Values below two are promoted to two. */
  readonly escapeRadius?: number;
}

export interface MandelbrotEvaluation {
  readonly classification: MandelbrotClassification;
  readonly iterations: number;
  readonly z: Complex;
  /** Derivative dz_n/dc of the final iterate. */
  readonly derivative: Complex;
  readonly orbitMagnitude: number;
  /** Classical exterior distance estimate; zero when escape has not been established. */
  readonly distanceEstimate: number;
}

export const DEFAULT_MANDELBROT_MAX_ITERATIONS = 256;
export const DEFAULT_MANDELBROT_ESCAPE_RADIUS = 4;

/** Exact real-arithmetic membership test for the main cardioid. */
export function isInMainCardioid(c: Complex): boolean {
  const x = c[0];
  const ySquared = c[1] * c[1];
  const shiftedX = x - 0.25;
  const q = shiftedX * shiftedX + ySquared;
  return q * (q + shiftedX) <= 0.25 * ySquared;
}

/** Exact real-arithmetic membership test for the period-two bulb. */
export function isInPeriodTwoBulb(c: Complex): boolean {
  const x = c[0] + 1;
  return x * x + c[1] * c[1] <= 1 / 16;
}

export function classifyCertifiedMandelbrotInterior(
  c: Complex,
): Extract<MandelbrotClassification, 'certified-cardioid' | 'certified-period-2-bulb'> | null {
  if (isInMainCardioid(c)) {
    return 'certified-cardioid';
  }
  if (isInPeriodTwoBulb(c)) {
    return 'certified-period-2-bulb';
  }
  return null;
}

/**
 * The standard potential-derived Mandelbrot exterior estimate
 * `0.5 |z_n| log(|z_n|) / |dz_n/dc|`.
 *
 * This is an estimate, not an exact Euclidean distance or a membership proof.
 */
export function estimateMandelbrotExteriorDistance(
  z: Complex,
  derivative: Complex,
): number {
  const radius = complexMagnitude(z);
  const derivativeMagnitude = complexMagnitude(derivative);
  if (!(radius > 1) || !(derivativeMagnitude > 0)) {
    return 0;
  }
  const estimate = (0.5 * radius * Math.log(radius)) / derivativeMagnitude;
  return Number.isFinite(estimate) && estimate > 0 ? estimate : 0;
}

function checkedMaxIterations(value: number | undefined): number {
  const candidate = value ?? DEFAULT_MANDELBROT_MAX_ITERATIONS;
  if (!Number.isSafeInteger(candidate) || candidate <= 0) {
    throw new RangeError('maxIterations must be a positive safe integer');
  }
  return candidate;
}

function checkedEscapeRadius(value: number | undefined): number {
  const candidate = value ?? DEFAULT_MANDELBROT_ESCAPE_RADIUS;
  if (!Number.isFinite(candidate) || candidate <= 0) {
    throw new RangeError('escapeRadius must be finite and positive');
  }
  return Math.max(2, candidate);
}

/**
 * Evaluate `z_(n+1) = z_n^2 + c`, together with
 * `D_(n+1) = 2 z_n D_n + 1`, where `D_n = dz_n/dc`.
 */
export function evaluateMandelbrot(
  c: Complex,
  options: MandelbrotEvaluationOptions = {},
): MandelbrotEvaluation {
  if (!isFiniteComplex(c)) {
    throw new RangeError('Mandelbrot coordinates must be finite');
  }

  const certifiedInterior = classifyCertifiedMandelbrotInterior(c);
  if (certifiedInterior !== null) {
    return {
      classification: certifiedInterior,
      iterations: 0,
      z: [0, 0],
      derivative: [0, 0],
      orbitMagnitude: 0,
      distanceEstimate: 0,
    };
  }

  const maxIterations = checkedMaxIterations(options.maxIterations);
  const escapeRadius = checkedEscapeRadius(options.escapeRadius);
  const escapeRadiusSquared = escapeRadius * escapeRadius;
  let z: Complex = [0, 0];
  let derivative: Complex = [0, 0];

  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    derivative = complexAdd(
      complexScale(complexMultiply(z, derivative), 2),
      [1, 0],
    );
    z = complexAdd(complexSquare(z), c);

    if (complexMagnitudeSquared(z) > escapeRadiusSquared) {
      return {
        classification: 'escaped',
        iterations: iteration,
        z,
        derivative,
        orbitMagnitude: complexMagnitude(z),
        distanceEstimate: estimateMandelbrotExteriorDistance(z, derivative),
      };
    }
  }

  return {
    classification: 'iteration-capped',
    iterations: maxIterations,
    z,
    derivative,
    orbitMagnitude: complexMagnitude(z),
    distanceEstimate: 0,
  };
}

