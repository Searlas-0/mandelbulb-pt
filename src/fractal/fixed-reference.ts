import type { Complex } from './complex';
import {
  type CachedReferenceOrbitProvider,
  type DyadicComplexJSON,
  type MandelbrotReferenceOrbit,
  type ReferenceOrbitMetadata,
  type ReferenceOrbitRequest,
  type ReferenceOrbitScale,
  type ReferenceOrbitTermination,
  type SplitFloat32ReferenceOrbit,
} from './perturbation';
import {
  dyadicFromJSON,
  dyadicFromNumber,
  dyadicToJSON,
  dyadicToNumber,
  normalizeBinaryScale,
  type Dyadic,
  type DyadicJSON,
} from './scale';

export interface FixedPointReferenceOrbitProviderOptions {
  /** Baseline Q-format fractional precision. Default 96 bits. */
  readonly minimumPrecisionBits?: number;
  /** Precision retained below the requested coordinate scale. Default 48 bits. */
  readonly guardBits?: number;
  /** Hard allocation/computation bound. Default 4096 bits. */
  readonly maximumPrecisionBits?: number;
  /** Hard iteration bound for one request. Default 65,536. */
  readonly maximumIterations?: number;
  /** LRU entry bound. Default eight complete or partial orbits. */
  readonly maximumCacheEntries?: number;
  /** Maximum output magnitude exponent before returning `numeric-bound`. */
  readonly maximumMagnitudeExponent?: number;
  readonly defaultEscapeRadius?: number;
}

export interface ReferenceOrbitCacheStats {
  readonly entries: number;
  readonly hits: number;
  readonly misses: number;
}

interface FixedComplex {
  readonly real: bigint;
  readonly imaginary: bigint;
}

interface FixedCenter {
  readonly value: FixedComplex;
  readonly rounded: boolean;
  readonly exact: DyadicComplexJSON;
}

interface CachedReferenceOrbit {
  readonly orbit: MandelbrotReferenceOrbit;
  readonly metadata: Omit<ReferenceOrbitMetadata, 'cacheHit'>;
}

interface ResolvedReferenceOrbitRequest extends ReferenceOrbitRequest {
  readonly center: DyadicComplexJSON;
  readonly precisionBits: number;
  readonly escapeRadius: number;
  readonly cacheKey: string;
}

const DEFAULT_MINIMUM_PRECISION_BITS = 96;
const DEFAULT_GUARD_BITS = 48;
const DEFAULT_MAXIMUM_PRECISION_BITS = 4_096;
const DEFAULT_MAXIMUM_ITERATIONS = 65_536;
const DEFAULT_MAXIMUM_CACHE_ENTRIES = 8;
const DEFAULT_MAXIMUM_MAGNITUDE_EXPONENT = 120;
const DEFAULT_ESCAPE_RADIUS = 4;
const MAX_F32 = 3.4028234663852886e38;

function checkedPositiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

function checkedNonNegativeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

function isDyadicScale(scale: ReferenceOrbitScale): scale is DyadicJSON {
  return 'coefficient' in scale;
}

function canonicalDyadicJSON(value: DyadicJSON): DyadicJSON {
  return dyadicToJSON(dyadicFromJSON(value));
}

function canonicalCenter(center: DyadicComplexJSON): DyadicComplexJSON {
  return {
    real: canonicalDyadicJSON(center.real),
    imaginary: canonicalDyadicJSON(center.imaginary),
  };
}

function absoluteBitLength(value: bigint): number {
  if (value === 0n) {
    return 0;
  }
  return (value < 0n ? -value : value).toString(2).length;
}

function scaleDepthBits(scale: ReferenceOrbitScale | undefined): number {
  if (scale === undefined) {
    return 0;
  }
  if (isDyadicScale(scale)) {
    const exact = dyadicFromJSON(scale);
    if (exact.coefficient <= 0n) {
      throw new RangeError('an exact reference scale must be positive');
    }
    const floorLog2 = exact.exponent2 + absoluteBitLength(exact.coefficient) - 1;
    return Math.max(0, -floorLog2);
  }

  const normalized = normalizeBinaryScale(scale);
  // Avoid collapsing the scale itself through `2 ** octave`.
  return Math.max(0, Math.ceil(-normalized.octave - normalized.fraction));
}

/** Resolve the Q-format precision needed to retain a requested deep scale. */
export function precisionBitsForReferenceScale(
  scale: ReferenceOrbitScale | undefined,
  minimumPrecisionBits = DEFAULT_MINIMUM_PRECISION_BITS,
  guardBits = DEFAULT_GUARD_BITS,
): number {
  const minimum = checkedPositiveInteger(minimumPrecisionBits, 'minimumPrecisionBits');
  const guard = checkedNonNegativeInteger(guardBits, 'guardBits');
  return Math.max(minimum, scaleDepthBits(scale) + guard);
}

function roundShiftRight(value: bigint, shiftBits: number): {
  readonly value: bigint;
  readonly rounded: boolean;
} {
  if (shiftBits <= 0 || value === 0n) {
    return { value, rounded: false };
  }
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  const shift = BigInt(shiftBits);
  const retained = magnitude >> shift;
  const remainder = magnitude - (retained << shift);
  if (remainder === 0n) {
    return { value: negative ? -retained : retained, rounded: false };
  }
  const halfway = 1n << (shift - 1n);
  const roundedMagnitude = remainder > halfway
    || (remainder === halfway && (retained & 1n) === 1n)
    ? retained + 1n
    : retained;
  return {
    value: negative ? -roundedMagnitude : roundedMagnitude,
    rounded: true,
  };
}

function dyadicToFixed(value: Dyadic, precisionBits: number): {
  readonly value: bigint;
  readonly rounded: boolean;
} {
  const shift = value.exponent2 + precisionBits;
  if (shift >= 0) {
    return { value: value.coefficient << BigInt(shift), rounded: false };
  }
  return roundShiftRight(value.coefficient, -shift);
}

function centerToFixed(center: DyadicComplexJSON, precisionBits: number): FixedCenter {
  const exact = canonicalCenter(center);
  const real = dyadicToFixed(dyadicFromJSON(exact.real), precisionBits);
  const imaginary = dyadicToFixed(dyadicFromJSON(exact.imaginary), precisionBits);
  return {
    value: { real: real.value, imaginary: imaginary.value },
    rounded: real.rounded || imaginary.rounded,
    exact,
  };
}

function fixedComplexStep(z: FixedComplex, center: FixedComplex, precisionBits: number): FixedComplex {
  return {
    real: roundShiftRight(
      z.real * z.real - z.imaginary * z.imaginary,
      precisionBits,
    ).value + center.real,
    imaginary: roundShiftRight(2n * z.real * z.imaginary, precisionBits).value
      + center.imaginary,
  };
}

function fixedDerivativeStep(
  z: FixedComplex,
  derivative: FixedComplex,
  precisionBits: number,
  one: bigint,
): FixedComplex {
  return {
    real: roundShiftRight(
      2n * (z.real * derivative.real - z.imaginary * derivative.imaginary),
      precisionBits,
    ).value + one,
    imaginary: roundShiftRight(
      2n * (z.real * derivative.imaginary + z.imaginary * derivative.real),
      precisionBits,
    ).value,
  };
}

function fixedToNumber(value: bigint, precisionBits: number): number {
  return dyadicToNumber({ coefficient: value, exponent2: -precisionBits });
}

function splitF32(value: number): readonly [high: number, low: number] {
  const high = Math.fround(value);
  const low = Math.fround(value - high);
  if (!Number.isFinite(high) || !Number.isFinite(low) || Math.abs(high) > MAX_F32) {
    throw new RangeError('reference sample is outside finite split-f32 range');
  }
  return [high, low];
}

function appendSplitComplex(target: number[], value: Complex): void {
  const real = splitF32(value[0]);
  const imaginary = splitF32(value[1]);
  target.push(real[0], real[1], imaginary[0], imaginary[1]);
}

function exceedsMagnitudeBound(
  value: FixedComplex,
  precisionBits: number,
  maximumMagnitudeExponent: number,
): boolean {
  const permittedBits = precisionBits + maximumMagnitudeExponent + 1;
  return absoluteBitLength(value.real) > permittedBits
    || absoluteBitLength(value.imaginary) > permittedBits;
}

function fixedMagnitudeSquared(value: FixedComplex): bigint {
  return value.real * value.real + value.imaginary * value.imaginary;
}

function abortError(): Error {
  const error = new Error('reference-orbit construction was aborted');
  error.name = 'AbortError';
  return error;
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw abortError();
  }
}

/**
 * Bounded host-side arbitrary-precision reference builder.
 *
 * The recurrence is evaluated as rounded fixed-point BigInts with one binary
 * rounding per multiplication. Production callers should run this provider in
 * a Worker; its result uses transfer-friendly split-f32 arrays for GPU upload.
 */
export class FixedPointReferenceOrbitProvider implements CachedReferenceOrbitProvider {
  readonly #minimumPrecisionBits: number;
  readonly #guardBits: number;
  readonly #maximumPrecisionBits: number;
  readonly #maximumIterations: number;
  readonly #maximumCacheEntries: number;
  readonly #maximumMagnitudeExponent: number;
  readonly #defaultEscapeRadius: number;
  readonly #cache = new Map<string, CachedReferenceOrbit>();
  #cacheHits = 0;
  #cacheMisses = 0;

  constructor(options: FixedPointReferenceOrbitProviderOptions = {}) {
    this.#minimumPrecisionBits = checkedPositiveInteger(
      options.minimumPrecisionBits ?? DEFAULT_MINIMUM_PRECISION_BITS,
      'minimumPrecisionBits',
    );
    this.#guardBits = checkedNonNegativeInteger(
      options.guardBits ?? DEFAULT_GUARD_BITS,
      'guardBits',
    );
    this.#maximumPrecisionBits = checkedPositiveInteger(
      options.maximumPrecisionBits ?? DEFAULT_MAXIMUM_PRECISION_BITS,
      'maximumPrecisionBits',
    );
    this.#maximumIterations = checkedPositiveInteger(
      options.maximumIterations ?? DEFAULT_MAXIMUM_ITERATIONS,
      'maximumIterations',
    );
    this.#maximumCacheEntries = checkedPositiveInteger(
      options.maximumCacheEntries ?? DEFAULT_MAXIMUM_CACHE_ENTRIES,
      'maximumCacheEntries',
    );
    this.#maximumMagnitudeExponent = checkedNonNegativeInteger(
      options.maximumMagnitudeExponent ?? DEFAULT_MAXIMUM_MAGNITUDE_EXPONENT,
      'maximumMagnitudeExponent',
    );
    if (this.#maximumMagnitudeExponent > DEFAULT_MAXIMUM_MAGNITUDE_EXPONENT) {
      throw new RangeError(
        `maximumMagnitudeExponent cannot exceed split-f32 bound ${DEFAULT_MAXIMUM_MAGNITUDE_EXPONENT}`,
      );
    }
    const escapeRadius = options.defaultEscapeRadius ?? DEFAULT_ESCAPE_RADIUS;
    if (!Number.isFinite(escapeRadius) || escapeRadius < 2) {
      throw new RangeError('defaultEscapeRadius must be finite and at least two');
    }
    this.#defaultEscapeRadius = escapeRadius;
    if (this.#minimumPrecisionBits > this.#maximumPrecisionBits) {
      throw new RangeError('minimumPrecisionBits cannot exceed maximumPrecisionBits');
    }
  }

  get cacheStats(): ReferenceOrbitCacheStats {
    return {
      entries: this.#cache.size,
      hits: this.#cacheHits,
      misses: this.#cacheMisses,
    };
  }

  clearCache(): void {
    this.#cache.clear();
    this.#cacheHits = 0;
    this.#cacheMisses = 0;
  }

  /** Return an LRU-cached orbit immediately, or null without starting work. */
  getCachedReferenceOrbit(request: ReferenceOrbitRequest): MandelbrotReferenceOrbit | null {
    const resolved = this.#resolveRequest(request);
    return this.#readCached(resolved.cacheKey);
  }

  async buildReferenceOrbit(request: ReferenceOrbitRequest): Promise<MandelbrotReferenceOrbit> {
    const resolved = this.#resolveRequest(request);
    const cachedOrbit = this.#readCached(resolved.cacheKey);
    if (cachedOrbit !== null) {
      return cachedOrbit;
    }
    this.#cacheMisses += 1;

    const built = await this.#buildOrbit(resolved);
    this.#cache.set(resolved.cacheKey, built);
    while (this.#cache.size > this.#maximumCacheEntries) {
      const oldest = this.#cache.keys().next().value as string | undefined;
      if (oldest === undefined) {
        break;
      }
      this.#cache.delete(oldest);
    }
    return {
      ...built.orbit,
      metadata: { ...built.metadata, cacheHit: false },
    };
  }

  #resolveRequest(request: ReferenceOrbitRequest): ResolvedReferenceOrbitRequest {
    assertNotAborted(request.signal);
    if (!Number.isSafeInteger(request.maxIterations) || request.maxIterations <= 0) {
      throw new RangeError('maxIterations must be a positive safe integer');
    }
    if (request.maxIterations > this.#maximumIterations) {
      throw new RangeError(`maxIterations exceeds provider bound ${this.#maximumIterations}`);
    }
    const requestedPrecision = request.precisionBits === undefined
      ? 0
      : checkedPositiveInteger(request.precisionBits, 'precisionBits');
    const precisionBits = Math.max(
      requestedPrecision,
      precisionBitsForReferenceScale(
        request.scale,
        this.#minimumPrecisionBits,
        this.#guardBits,
      ),
    );
    if (precisionBits > this.#maximumPrecisionBits) {
      throw new RangeError(
        `requested scale needs ${precisionBits} bits; provider bound is ${this.#maximumPrecisionBits}`,
      );
    }
    const escapeRadius = request.escapeRadius ?? this.#defaultEscapeRadius;
    if (!Number.isFinite(escapeRadius) || escapeRadius < 2) {
      throw new RangeError('escapeRadius must be finite and at least two');
    }

    const center = canonicalCenter(request.center);
    const cacheKey = [
      'fixed-v1',
      `${center.real.coefficient}p${center.real.exponent2}`,
      `${center.imaginary.coefficient}p${center.imaginary.exponent2}`,
      `i${request.maxIterations}`,
      `q${precisionBits}`,
      `r${escapeRadius.toString()}`,
    ].join('|');
    // Scale is deliberately absent from the key: equivalent requests at the
    // same resolved precision share an orbit.
    return { ...request, center, precisionBits, escapeRadius, cacheKey };
  }

  #readCached(cacheKey: string): MandelbrotReferenceOrbit | null {
    const cached = this.#cache.get(cacheKey);
    if (cached !== undefined) {
      this.#cache.delete(cacheKey);
      this.#cache.set(cacheKey, cached);
      this.#cacheHits += 1;
      return {
        ...cached.orbit,
        metadata: { ...cached.metadata, cacheHit: true },
      };
    }
    return null;
  }

  async #buildOrbit(request: ResolvedReferenceOrbitRequest): Promise<CachedReferenceOrbit> {
    const fixedCenter = centerToFixed(request.center, request.precisionBits);
    const one = 1n << BigInt(request.precisionBits);
    const radius = dyadicToFixed(
      // This preserves the exact binary64 escape radius before Q rounding.
      dyadicFromNumber(request.escapeRadius),
      request.precisionBits,
    ).value;
    const radiusSquared = radius * radius;
    const values: Complex[] = [[0, 0]];
    const derivatives: Complex[] = [[0, 0]];
    const splitValues: number[] = [0, 0, 0, 0];
    const splitDerivatives: number[] = [0, 0, 0, 0];
    let z: FixedComplex = { real: 0n, imaginary: 0n };
    let derivative: FixedComplex = { real: 0n, imaginary: 0n };
    let completeIterations = 0;
    let escapedAt: number | null = null;
    let termination: ReferenceOrbitTermination = 'iteration-limit';

    for (let iteration = 1; iteration <= request.maxIterations; iteration += 1) {
      if ((iteration & 31) === 1) {
        assertNotAborted(request.signal);
        if (iteration > 1) {
          await yieldToEventLoop();
          assertNotAborted(request.signal);
        }
      }
      derivative = fixedDerivativeStep(z, derivative, request.precisionBits, one);
      z = fixedComplexStep(z, fixedCenter.value, request.precisionBits);
      if (
        exceedsMagnitudeBound(z, request.precisionBits, this.#maximumMagnitudeExponent)
        || exceedsMagnitudeBound(
          derivative,
          request.precisionBits,
          this.#maximumMagnitudeExponent,
        )
      ) {
        termination = 'numeric-bound';
        break;
      }

      const zNumber: Complex = [
        fixedToNumber(z.real, request.precisionBits),
        fixedToNumber(z.imaginary, request.precisionBits),
      ];
      const derivativeNumber: Complex = [
        fixedToNumber(derivative.real, request.precisionBits),
        fixedToNumber(derivative.imaginary, request.precisionBits),
      ];
      appendSplitComplex(splitValues, zNumber);
      appendSplitComplex(splitDerivatives, derivativeNumber);
      values.push(zNumber);
      derivatives.push(derivativeNumber);
      completeIterations = iteration;

      if (fixedMagnitudeSquared(z) > radiusSquared) {
        escapedAt = iteration;
        termination = 'escaped';
        break;
      }
    }
    assertNotAborted(request.signal);

    const splitFloat32: SplitFloat32ReferenceOrbit = {
      valuesHiLo: new Float32Array(splitValues),
      derivativesHiLo: new Float32Array(splitDerivatives),
      componentsPerSample: 4,
    };
    const metadata: Omit<ReferenceOrbitMetadata, 'cacheHit'> = {
      backend: 'fixed-point-bigint',
      precisionBits: request.precisionBits,
      guardBits: this.#guardBits,
      centerRounded: fixedCenter.rounded,
      termination,
      escapedAt,
      escapeRadius: request.escapeRadius,
      cacheKey: request.cacheKey,
    };
    const orbit: MandelbrotReferenceOrbit = {
      center: [
        dyadicToNumber(dyadicFromJSON(fixedCenter.exact.real)),
        dyadicToNumber(dyadicFromJSON(fixedCenter.exact.imaginary)),
      ],
      centerExact: fixedCenter.exact,
      values,
      derivatives,
      completeIterations,
      splitFloat32,
    };
    return { orbit, metadata };
  }
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
