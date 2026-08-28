import {
  complexAdd,
  complexMagnitudeSquared,
  complexMultiply,
  complexScale,
  complexSquare,
  isFiniteComplex,
  type Complex,
} from './complex';
import { estimateMandelbrotExteriorDistance } from './mandelbrot';
import type { BinaryScale, DyadicJSON } from './scale';

export interface DyadicComplexJSON {
  readonly real: DyadicJSON;
  readonly imaginary: DyadicJSON;
}

/** Exact dyadic world scale or normalized logarithmic scale. */
export type ReferenceOrbitScale = DyadicJSON | BinaryScale;

export interface SplitFloat32ReferenceOrbit {
  /** `real.high, real.low, imaginary.high, imaginary.low` for each Z_n. */
  readonly valuesHiLo: Float32Array;
  /** The same four-lane layout for dZ_n/dc. */
  readonly derivativesHiLo: Float32Array;
  readonly componentsPerSample: 4;
}

export type ReferenceOrbitTermination =
  | 'iteration-limit'
  | 'escaped'
  | 'numeric-bound';

export interface ReferenceOrbitMetadata {
  readonly backend: 'fixed-point-bigint';
  readonly precisionBits: number;
  readonly guardBits: number;
  readonly centerRounded: boolean;
  readonly termination: ReferenceOrbitTermination;
  readonly escapedAt: number | null;
  readonly escapeRadius: number;
  readonly cacheKey: string;
  readonly cacheHit: boolean;
}

/** Transfer-friendly reference-orbit data suitable for production by a worker. */
export interface MandelbrotReferenceOrbit {
  readonly center: Complex;
  readonly centerExact?: DyadicComplexJSON;
  /** Includes Z_0 at index zero. */
  readonly values: readonly Complex[];
  /** Includes dZ_0/dc at index zero. */
  readonly derivatives: readonly Complex[];
  readonly completeIterations: number;
  /** GPU-ready double-single samples, present for deep reference providers. */
  readonly splitFloat32?: SplitFloat32ReferenceOrbit;
  readonly metadata?: ReferenceOrbitMetadata;
}

export interface ReferenceOrbitRequest {
  readonly center: DyadicComplexJSON;
  readonly maxIterations: number;
  /** Used to derive enough fixed-point precision for the requested chart depth. */
  readonly scale?: ReferenceOrbitScale;
  /** Additional lower bound on the provider's chosen binary precision. */
  readonly precisionBits?: number;
  readonly escapeRadius?: number;
  readonly signal?: AbortSignal;
}

/** Host hook for an arbitrary-precision worker or service. */
export interface ReferenceOrbitProvider {
  buildReferenceOrbit(request: ReferenceOrbitRequest): Promise<MandelbrotReferenceOrbit>;
}

export interface CachedReferenceOrbitProvider extends ReferenceOrbitProvider {
  /** Synchronous cache-only lookup; never starts reference construction. */
  getCachedReferenceOrbit(request: ReferenceOrbitRequest): MandelbrotReferenceOrbit | null;
  clearCache(): void;
}

export type PerturbationClassification =
  | 'escaped'
  | 'iteration-capped'
  | 'reference-exhausted'
  | 'glitch';

export interface PerturbationOptions {
  readonly maxIterations?: number;
  readonly escapeRadius?: number;
  /** Pauldelbrot-style threshold for `|Z + delta|^2 < G |Z|^2`. */
  readonly glitchThreshold?: number;
}

export interface PerturbationEvaluation {
  readonly classification: PerturbationClassification;
  readonly iterations: number;
  readonly delta: Complex;
  readonly z: Complex;
  readonly derivative: Complex;
  readonly distanceEstimate: number;
}

export function buildFloat64ReferenceOrbit(
  center: Complex,
  maxIterations: number,
): MandelbrotReferenceOrbit {
  if (!isFiniteComplex(center)) {
    throw new RangeError('reference center must be finite');
  }
  if (!Number.isSafeInteger(maxIterations) || maxIterations <= 0) {
    throw new RangeError('maxIterations must be a positive safe integer');
  }

  const values: Complex[] = [[0, 0]];
  const derivatives: Complex[] = [[0, 0]];
  let z: Complex = [0, 0];
  let derivative: Complex = [0, 0];
  let completeIterations = 0;
  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    derivative = complexAdd(
      complexScale(complexMultiply(z, derivative), 2),
      [1, 0],
    );
    z = complexAdd(complexSquare(z), center);
    if (!isFiniteComplex(z) || !isFiniteComplex(derivative)) {
      break;
    }
    values.push(z);
    derivatives.push(derivative);
    completeIterations = iteration;
  }

  return { center, values, derivatives, completeIterations };
}

/**
 * Iterate `delta_(n+1) = 2 Z_n delta_n + delta_n^2 + deltaC` against a
 * precomputed reference orbit. A glitch result requests rebasing or a direct
 * multiprecision fallback; it must not be presented as final geometry.
 */
export function evaluateMandelbrotPerturbation(
  reference: MandelbrotReferenceOrbit,
  deltaC: Complex,
  options: PerturbationOptions = {},
): PerturbationEvaluation {
  if (!isFiniteComplex(deltaC)) {
    throw new RangeError('deltaC must be finite');
  }
  const maxIterations = options.maxIterations ?? reference.completeIterations;
  const escapeRadius = Math.max(2, options.escapeRadius ?? 4);
  const glitchThreshold = options.glitchThreshold ?? 1e-6;
  if (!Number.isSafeInteger(maxIterations) || maxIterations <= 0) {
    throw new RangeError('maxIterations must be a positive safe integer');
  }
  if (!Number.isFinite(escapeRadius) || !Number.isFinite(glitchThreshold) || glitchThreshold < 0) {
    throw new RangeError('escape radius and glitch threshold must be finite and valid');
  }

  let delta: Complex = [0, 0];
  let actualZ: Complex = [0, 0];
  let actualDerivative: Complex = [0, 0];
  const escapeRadiusSquared = escapeRadius * escapeRadius;

  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    const referenceZ = reference.values[iteration - 1];
    const nextReferenceZ = reference.values[iteration];
    if (referenceZ === undefined || nextReferenceZ === undefined) {
      return {
        classification: 'reference-exhausted',
        iterations: iteration - 1,
        delta,
        z: actualZ,
        derivative: actualDerivative,
        distanceEstimate: 0,
      };
    }

    actualDerivative = complexAdd(
      complexScale(complexMultiply(actualZ, actualDerivative), 2),
      [1, 0],
    );
    delta = complexAdd(
      complexAdd(
        complexScale(complexMultiply(referenceZ, delta), 2),
        complexSquare(delta),
      ),
      deltaC,
    );
    actualZ = complexAdd(nextReferenceZ, delta);
    const referenceMagnitudeSquared = complexMagnitudeSquared(nextReferenceZ);
    const actualMagnitudeSquared = complexMagnitudeSquared(actualZ);

    if (
      referenceMagnitudeSquared > 0
      && actualMagnitudeSquared < glitchThreshold * referenceMagnitudeSquared
    ) {
      return {
        classification: 'glitch',
        iterations: iteration,
        delta,
        z: actualZ,
        derivative: actualDerivative,
        distanceEstimate: 0,
      };
    }
    if (!isFiniteComplex(actualZ) || !isFiniteComplex(actualDerivative)) {
      return {
        classification: 'reference-exhausted',
        iterations: iteration,
        delta,
        z: actualZ,
        derivative: actualDerivative,
        distanceEstimate: 0,
      };
    }
    if (actualMagnitudeSquared > escapeRadiusSquared) {
      return {
        classification: 'escaped',
        iterations: iteration,
        delta,
        z: actualZ,
        derivative: actualDerivative,
        distanceEstimate: estimateMandelbrotExteriorDistance(actualZ, actualDerivative),
      };
    }
  }

  return {
    classification: 'iteration-capped',
    iterations: maxIterations,
    delta,
    z: actualZ,
    derivative: actualDerivative,
    distanceEstimate: 0,
  };
}
