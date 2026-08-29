import {
  FixedPointReferenceOrbitProvider,
  type FixedPointReferenceOrbitProviderOptions,
} from './fixed-reference';
import type { MandelbrotReferenceOrbit } from './perturbation';
import {
  checkPerturbationGlitch,
  commitReferenceDomain,
  DEFAULT_MANUAL_REFERENCE_GUARD_BITS,
  DEFAULT_MANUAL_REFERENCE_TARGET_STOPS,
  validateReferenceDomainCandidate,
  type ReferenceAtlas,
  type ReferenceCandidateValidation,
  type ReferenceDomainMetadata,
  type ReferenceDomainTarget,
  type ReferenceValidationEvidence,
  type ReferenceValidationFailure,
} from './reference-atlas';
import {
  normalizeBinaryScale,
  shiftBinaryScale,
} from './scale';

export const DEFAULT_MANUAL_REFERENCE_ITERATIONS = 256;
export const DEFAULT_MANUAL_REFERENCE_ESCAPE_RADIUS = 16;
export const DEFAULT_SPLIT_REFERENCE_RELATIVE_ERROR_TOLERANCE = 2 ** -40;

export interface SplitFloat32ReconstructionEvidence extends ReferenceValidationEvidence {
  readonly checkedValueComponents: number;
  readonly checkedDerivativeComponents: number;
  readonly valueMaximumAbsoluteError: number;
  readonly derivativeMaximumAbsoluteError: number;
  readonly valueMaximumRelativeError: number;
  readonly derivativeMaximumRelativeError: number;
  readonly rootMeanSquareRelativeError: number;
  readonly nonFiniteCount: number;
}

export interface SplitFloat32EvidenceOptions {
  readonly relativeErrorTolerance?: number;
  readonly glitchThreshold?: number;
}

export interface BuildManualReferenceOptions extends SplitFloat32EvidenceOptions {
  readonly maxIterations?: number;
  readonly escapeRadius?: number;
  readonly spatialRadiusAtEntryScale?: number;
  readonly signal?: AbortSignal;
  /** Reuse a host cache when the app owns one; otherwise a bounded provider is created. */
  readonly provider?: FixedPointReferenceOrbitProvider;
  readonly providerOptions?: Omit<FixedPointReferenceOrbitProviderOptions, 'guardBits'>;
}

export type ManualReferenceFailureStage =
  | 'target-policy'
  | 'build'
  | 'evidence'
  | 'validation'
  | 'commit';

export interface ManualReferenceFailure {
  readonly stage: ManualReferenceFailureStage;
  readonly code:
    | 'manual-target-stops'
    | 'manual-guard-bits'
    | 'target-scale-mismatch'
    | 'build-failed'
    | 'evidence-failed'
    | 'validation-failed'
    | 'commit-failed';
  readonly message: string;
  readonly cause: unknown;
  readonly validationFailures: readonly ReferenceValidationFailure[];
}

export type ManualReferenceBuildResult =
  | {
    readonly ok: true;
    readonly atlas: ReferenceAtlas;
    readonly previousAtlas: ReferenceAtlas;
    readonly target: ReferenceDomainTarget;
    readonly orbit: MandelbrotReferenceOrbit;
    readonly evidence: SplitFloat32ReconstructionEvidence;
    readonly validation: Extract<ReferenceCandidateValidation, { readonly ok: true }>;
    readonly domain: ReferenceDomainMetadata;
    readonly failure: null;
  }
  | {
    readonly ok: false;
    readonly atlas: ReferenceAtlas;
    readonly previousAtlas: ReferenceAtlas;
    readonly target: ReferenceDomainTarget;
    readonly orbit: MandelbrotReferenceOrbit | null;
    readonly evidence: SplitFloat32ReconstructionEvidence | null;
    readonly validation: ReferenceCandidateValidation | null;
    readonly domain: null;
    readonly failure: ManualReferenceFailure;
  };

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

function finitePositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and positive`);
  }
  return value;
}

function reconstructionRelativeError(original: number, reconstructed: number): number {
  const absoluteError = Math.abs(reconstructed - original);
  if (original === 0) {
    return absoluteError === 0 ? 0 : Number.POSITIVE_INFINITY;
  }
  return absoluteError / Math.abs(original);
}

function unpackComplex(
  packed: Float32Array,
  sampleIndex: number,
): readonly [real: number, imaginary: number] {
  const offset = sampleIndex * 4;
  return [
    (packed[offset] ?? Number.NaN) + (packed[offset + 1] ?? Number.NaN),
    (packed[offset + 2] ?? Number.NaN) + (packed[offset + 3] ?? Number.NaN),
  ];
}

function updateMaximum(current: number, candidate: number): number {
  return candidate > current ? candidate : current;
}

/**
 * Measure the actual loss incurred when the host orbit is reconstructed from
 * its GPU `vec4f(realHi, realLo, imaginaryHi, imaginaryLo)` representation.
 * Values and derivatives are assessed independently and jointly.
 */
export function computeSplitFloat32ReferenceEvidence(
  orbit: MandelbrotReferenceOrbit,
  options: SplitFloat32EvidenceOptions = {},
): SplitFloat32ReconstructionEvidence {
  const tolerance = finitePositive(
    options.relativeErrorTolerance ?? DEFAULT_SPLIT_REFERENCE_RELATIVE_ERROR_TOLERANCE,
    'relativeErrorTolerance',
  );
  const packed = orbit.splitFloat32;
  if (packed === undefined || packed.componentsPerSample !== 4) {
    throw new TypeError('Split-f32 reference values and derivatives are required.');
  }
  const sampleCount = orbit.completeIterations + 1;
  const expectedComponents = sampleCount * 4;
  if (
    orbit.values.length !== sampleCount
    || orbit.derivatives.length !== sampleCount
    || packed.valuesHiLo.length !== expectedComponents
    || packed.derivativesHiLo.length !== expectedComponents
  ) {
    throw new RangeError('Orbit and split-f32 sample lengths are inconsistent.');
  }

  let valueMaximumAbsoluteError = 0;
  let derivativeMaximumAbsoluteError = 0;
  let valueMaximumRelativeError = 0;
  let derivativeMaximumRelativeError = 0;
  let relativeSquareSum = 0;
  let finiteRelativeCount = 0;
  let nonFiniteCount = 0;
  let glitchCount = 0;

  for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
    const originalValue = orbit.values[sampleIndex];
    const originalDerivative = orbit.derivatives[sampleIndex];
    if (originalValue === undefined || originalDerivative === undefined) {
      throw new RangeError('Orbit samples are incomplete.');
    }
    const reconstructedValue = unpackComplex(packed.valuesHiLo, sampleIndex);
    const reconstructedDerivative = unpackComplex(packed.derivativesHiLo, sampleIndex);
    const groups = [
      {
        original: originalValue,
        reconstructed: reconstructedValue,
        derivative: false,
      },
      {
        original: originalDerivative,
        reconstructed: reconstructedDerivative,
        derivative: true,
      },
    ] as const;

    for (const group of groups) {
      const finite = group.original.every(Number.isFinite)
        && group.reconstructed.every(Number.isFinite);
      if (!finite) {
        nonFiniteCount += 2;
        glitchCount += 1;
        continue;
      }
      const glitch = checkPerturbationGlitch({
        referenceMagnitudeSquared:
          group.original[0] * group.original[0]
          + group.original[1] * group.original[1],
        perturbedMagnitudeSquared:
          group.reconstructed[0] * group.reconstructed[0]
          + group.reconstructed[1] * group.reconstructed[1],
        threshold: options.glitchThreshold,
      });
      if (glitch.glitch) {
        glitchCount += 1;
      }

      for (let component = 0; component < 2; component += 1) {
        const original = group.original[component] ?? Number.NaN;
        const reconstructed = group.reconstructed[component] ?? Number.NaN;
        const absoluteError = Math.abs(reconstructed - original);
        const relativeError = reconstructionRelativeError(original, reconstructed);
        if (!Number.isFinite(relativeError)) {
          nonFiniteCount += 1;
        } else {
          relativeSquareSum += relativeError * relativeError;
          finiteRelativeCount += 1;
        }
        if (group.derivative) {
          derivativeMaximumAbsoluteError = updateMaximum(
            derivativeMaximumAbsoluteError,
            absoluteError,
          );
          derivativeMaximumRelativeError = updateMaximum(
            derivativeMaximumRelativeError,
            relativeError,
          );
        } else {
          valueMaximumAbsoluteError = updateMaximum(valueMaximumAbsoluteError, absoluteError);
          valueMaximumRelativeError = updateMaximum(valueMaximumRelativeError, relativeError);
        }
      }
    }
  }

  const maximumRelativeError = Math.max(
    valueMaximumRelativeError,
    derivativeMaximumRelativeError,
    nonFiniteCount > 0 ? Number.POSITIVE_INFINITY : 0,
  );
  return Object.freeze({
    checkedSamples: sampleCount,
    checkedValueComponents: sampleCount * 2,
    checkedDerivativeComponents: sampleCount * 2,
    glitchCount,
    // Every recurrence sample is the exact target center, so none is a
    // spatial domain probe and none can leave the proposed center domain.
    domainExitCount: 0,
    maximumRelativeError,
    relativeErrorTolerance: tolerance,
    valueMaximumAbsoluteError,
    derivativeMaximumAbsoluteError,
    valueMaximumRelativeError,
    derivativeMaximumRelativeError,
    rootMeanSquareRelativeError: finiteRelativeCount === 0
      ? Number.POSITIVE_INFINITY
      : Math.sqrt(relativeSquareSum / finiteRelativeCount),
    nonFiniteCount,
  });
}

function freezeFailure(value: ManualReferenceFailure): ManualReferenceFailure {
  return Object.freeze({
    ...value,
    validationFailures: Object.freeze([...value.validationFailures]),
  });
}

function failedResult(options: {
  readonly atlas: ReferenceAtlas;
  readonly target: ReferenceDomainTarget;
  readonly orbit?: MandelbrotReferenceOrbit | null;
  readonly evidence?: SplitFloat32ReconstructionEvidence | null;
  readonly validation?: ReferenceCandidateValidation | null;
  readonly failure: ManualReferenceFailure;
}): ManualReferenceBuildResult {
  return Object.freeze({
    ok: false,
    atlas: options.atlas,
    previousAtlas: options.atlas,
    target: options.target,
    orbit: options.orbit ?? null,
    evidence: options.evidence ?? null,
    validation: options.validation ?? null,
    domain: null,
    failure: freezeFailure(options.failure),
  });
}

function targetPolicyFailure(
  atlas: ReferenceAtlas,
  target: ReferenceDomainTarget,
): ManualReferenceBuildResult | null {
  if (target.targetStops !== DEFAULT_MANUAL_REFERENCE_TARGET_STOPS) {
    return failedResult({
      atlas,
      target,
      failure: {
        stage: 'target-policy',
        code: 'manual-target-stops',
        message: `Manual references must target exactly ${DEFAULT_MANUAL_REFERENCE_TARGET_STOPS} stops.`,
        cause: null,
        validationFailures: [],
      },
    });
  }
  if (target.guardBits < DEFAULT_MANUAL_REFERENCE_GUARD_BITS) {
    return failedResult({
      atlas,
      target,
      failure: {
        stage: 'target-policy',
        code: 'manual-guard-bits',
        message: `Manual references require at least ${DEFAULT_MANUAL_REFERENCE_GUARD_BITS} guard bits.`,
        cause: null,
        validationFailures: [],
      },
    });
  }
  const expectedTargetScale = shiftBinaryScale(
    target.entryScale,
    -DEFAULT_MANUAL_REFERENCE_TARGET_STOPS,
  );
  const actualTargetScale = normalizeBinaryScale(target.targetScale);
  if (
    actualTargetScale.octave !== expectedTargetScale.octave
    || actualTargetScale.fraction !== expectedTargetScale.fraction
  ) {
    return failedResult({
      atlas,
      target,
      failure: {
        stage: 'target-policy',
        code: 'target-scale-mismatch',
        message: 'The target scale does not match the twelve-stop entry-scale lineage.',
        cause: null,
        validationFailures: [],
      },
    });
  }
  return null;
}

/**
 * Build, measure, validate, and immutably commit one manual exact reference.
 * Expected numerical/domain failures are returned rather than thrown.
 */
export async function buildValidateAndCommitManualReference(
  atlas: ReferenceAtlas,
  target: ReferenceDomainTarget,
  options: BuildManualReferenceOptions = {},
): Promise<ManualReferenceBuildResult> {
  const policyFailure = targetPolicyFailure(atlas, target);
  if (policyFailure !== null) {
    return policyFailure;
  }
  const maxIterations = positiveInteger(
    options.maxIterations ?? DEFAULT_MANUAL_REFERENCE_ITERATIONS,
    'maxIterations',
  );
  const escapeRadius = finitePositive(
    options.escapeRadius ?? DEFAULT_MANUAL_REFERENCE_ESCAPE_RADIUS,
    'escapeRadius',
  );
  const provider = options.provider ?? new FixedPointReferenceOrbitProvider({
    ...options.providerOptions,
    guardBits: Math.max(DEFAULT_MANUAL_REFERENCE_GUARD_BITS, target.guardBits),
  });

  let orbit: MandelbrotReferenceOrbit;
  try {
    orbit = await provider.buildReferenceOrbit({
      center: target.center,
      scale: target.targetScale,
      maxIterations,
      escapeRadius,
      signal: options.signal,
    });
  } catch (cause) {
    return failedResult({
      atlas,
      target,
      failure: {
        stage: 'build',
        code: 'build-failed',
        message: cause instanceof Error ? cause.message : 'Reference construction failed.',
        cause,
        validationFailures: [],
      },
    });
  }

  let evidence: SplitFloat32ReconstructionEvidence;
  try {
    evidence = computeSplitFloat32ReferenceEvidence(orbit, options);
  } catch (cause) {
    return failedResult({
      atlas,
      target,
      orbit,
      failure: {
        stage: 'evidence',
        code: 'evidence-failed',
        message: cause instanceof Error ? cause.message : 'Reference evidence failed.',
        cause,
        validationFailures: [],
      },
    });
  }

  const validation = validateReferenceDomainCandidate(atlas, {
    target,
    orbit,
    requiredIterations: maxIterations,
    validation: evidence,
    spatialRadiusAtEntryScale: options.spatialRadiusAtEntryScale,
  });
  if (!validation.ok) {
    return failedResult({
      atlas,
      target,
      orbit,
      evidence,
      validation,
      failure: {
        stage: 'validation',
        code: 'validation-failed',
        message: validation.failures.map((item) => item.message).join(' '),
        cause: null,
        validationFailures: validation.failures,
      },
    });
  }

  try {
    const committedAtlas = commitReferenceDomain(atlas, validation);
    return Object.freeze({
      ok: true,
      atlas: committedAtlas,
      previousAtlas: atlas,
      target,
      orbit,
      evidence,
      validation,
      domain: validation.domain,
      failure: null,
    });
  } catch (cause) {
    return failedResult({
      atlas,
      target,
      orbit,
      evidence,
      validation,
      failure: {
        stage: 'commit',
        code: 'commit-failed',
        message: cause instanceof Error ? cause.message : 'Reference commit failed.',
        cause,
        validationFailures: [],
      },
    });
  }
}
