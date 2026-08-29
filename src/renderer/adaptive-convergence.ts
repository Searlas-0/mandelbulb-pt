/** Minimum evidence required before statistical convergence can stop a frame. */
export const DEFAULT_CONVERGENCE_MINIMUM_SAMPLES_PER_PIXEL = 64;

/** Default absolute standard error of the estimated mean. */
export const DEFAULT_CONVERGENCE_STANDARD_ERROR_THRESHOLD = 0.01;

/** Hard work bound for a single adaptively sampled frame. */
export const DEFAULT_CONVERGENCE_MAXIMUM_SAMPLES_PER_PIXEL = 4096;

/** Hard wall-clock budget for a single adaptively sampled frame. */
export const DEFAULT_CONVERGENCE_MAX_FRAME_TIME_MS = 120_000;

export interface AdaptiveConvergencePolicyOptions {
  readonly minimumSamplesPerPixel?: number;
  /** `null` disables statistical early exit while retaining the hard bounds. */
  readonly standardErrorThreshold?: number | null;
  readonly maximumSamplesPerPixel?: number;
  readonly maxFrameTimeMs?: number;
}

export interface AdaptiveConvergencePolicy {
  readonly minimumSamplesPerPixel: number;
  readonly standardErrorThreshold: number | null;
  readonly maximumSamplesPerPixel: number;
  readonly maxFrameTimeMs: number;
}

export interface AdaptiveConvergenceObservation {
  readonly samplesPerPixel: number;
  readonly elapsedMs: number;
  /** Omit while no finite standard-error estimate is available. */
  readonly standardError?: number | null;
}

export type AdaptiveConvergenceReason =
  | 'continue'
  | 'standard-error'
  | 'maximum-samples'
  | 'time-budget';

export interface AdaptiveConvergenceDecision {
  readonly reason: AdaptiveConvergenceReason;
  readonly shouldContinue: boolean;
  /** True only for a statistical stop, rather than exhaustion of a hard bound. */
  readonly converged: boolean;
  readonly samplesPerPixel: number;
  readonly elapsedMs: number;
  readonly standardError: number | null;
}

/**
 * Mergeable scalar moment summary. `sumSquaredDeviations` is Welford's M2,
 * the sum of squared differences from the running mean.
 */
export interface RunningMoments {
  readonly count: number;
  readonly mean: number;
  readonly sumSquaredDeviations: number;
}

function finiteNonNegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite, non-negative number.`);
  }
  return value;
}

function finitePositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite, positive number.`);
  }
  return value;
}

function nonNegativeSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer.`);
  }
  return value;
}

function positiveSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer.`);
  }
  return value;
}

function validateMoments(moments: RunningMoments, name: string): RunningMoments {
  const count = nonNegativeSafeInteger(moments.count, `${name}.count`);
  if (!Number.isFinite(moments.mean)) {
    throw new RangeError(`${name}.mean must be finite.`);
  }
  const sumSquaredDeviations = finiteNonNegative(
    moments.sumSquaredDeviations,
    `${name}.sumSquaredDeviations`,
  );
  if (count === 0 && (moments.mean !== 0 || sumSquaredDeviations !== 0)) {
    throw new RangeError(`${name} must have a zero mean and M2 when its count is zero.`);
  }
  return moments;
}

function freezeMoments(
  count: number,
  mean: number,
  sumSquaredDeviations: number,
): RunningMoments {
  if (
    !Number.isFinite(mean)
    || !Number.isFinite(sumSquaredDeviations)
    || sumSquaredDeviations < 0
  ) {
    throw new RangeError('Moment aggregation exceeded the finite number range.');
  }
  return Object.freeze({ count, mean, sumSquaredDeviations });
}

/** Validate and freeze one immutable convergence policy. */
export function createAdaptiveConvergencePolicy(
  options: AdaptiveConvergencePolicyOptions = {},
): AdaptiveConvergencePolicy {
  const minimumSamplesPerPixel = positiveSafeInteger(
    options.minimumSamplesPerPixel ?? DEFAULT_CONVERGENCE_MINIMUM_SAMPLES_PER_PIXEL,
    'minimumSamplesPerPixel',
  );
  const maximumSamplesPerPixel = positiveSafeInteger(
    options.maximumSamplesPerPixel ?? DEFAULT_CONVERGENCE_MAXIMUM_SAMPLES_PER_PIXEL,
    'maximumSamplesPerPixel',
  );
  if (maximumSamplesPerPixel > DEFAULT_CONVERGENCE_MAXIMUM_SAMPLES_PER_PIXEL) {
    throw new RangeError(
      `maximumSamplesPerPixel cannot exceed ${DEFAULT_CONVERGENCE_MAXIMUM_SAMPLES_PER_PIXEL}.`,
    );
  }
  if (maximumSamplesPerPixel < minimumSamplesPerPixel) {
    throw new RangeError(
      'maximumSamplesPerPixel must be greater than or equal to minimumSamplesPerPixel.',
    );
  }
  const thresholdOption = options.standardErrorThreshold;
  const standardErrorThreshold = thresholdOption === null
    ? null
    : finiteNonNegative(
      thresholdOption ?? DEFAULT_CONVERGENCE_STANDARD_ERROR_THRESHOLD,
      'standardErrorThreshold',
    );
  const maxFrameTimeMs = finitePositive(
    options.maxFrameTimeMs ?? DEFAULT_CONVERGENCE_MAX_FRAME_TIME_MS,
    'maxFrameTimeMs',
  );
  if (maxFrameTimeMs > DEFAULT_CONVERGENCE_MAX_FRAME_TIME_MS) {
    throw new RangeError(
      `maxFrameTimeMs cannot exceed ${DEFAULT_CONVERGENCE_MAX_FRAME_TIME_MS}.`,
    );
  }

  return Object.freeze({
    minimumSamplesPerPixel,
    standardErrorThreshold,
    maximumSamplesPerPixel,
    maxFrameTimeMs,
  });
}

/**
 * Decide whether another sampling batch should be submitted. Hard limits have
 * deterministic precedence over the statistical threshold.
 */
export function decideAdaptiveConvergence(
  observation: AdaptiveConvergenceObservation,
  policy: AdaptiveConvergencePolicy = createAdaptiveConvergencePolicy(),
): AdaptiveConvergenceDecision {
  const checkedPolicy = createAdaptiveConvergencePolicy(policy);
  const samplesPerPixel = nonNegativeSafeInteger(
    observation.samplesPerPixel,
    'samplesPerPixel',
  );
  const elapsedMs = finiteNonNegative(observation.elapsedMs, 'elapsedMs');
  const standardError = observation.standardError === undefined
    || observation.standardError === null
    ? null
    : finiteNonNegative(observation.standardError, 'standardError');

  let reason: AdaptiveConvergenceReason = 'continue';
  if (samplesPerPixel >= checkedPolicy.maximumSamplesPerPixel) {
    reason = 'maximum-samples';
  } else if (elapsedMs >= checkedPolicy.maxFrameTimeMs) {
    reason = 'time-budget';
  } else if (
    samplesPerPixel >= checkedPolicy.minimumSamplesPerPixel
    && checkedPolicy.standardErrorThreshold !== null
    && standardError !== null
    && standardError <= checkedPolicy.standardErrorThreshold
  ) {
    reason = 'standard-error';
  }

  return Object.freeze({
    reason,
    shouldContinue: reason === 'continue',
    converged: reason === 'standard-error',
    samplesPerPixel,
    elapsedMs,
    standardError,
  });
}

/** Create an empty immutable moment summary. */
export function createRunningMoments(): RunningMoments {
  return Object.freeze({ count: 0, mean: 0, sumSquaredDeviations: 0 });
}

/** Add one finite scalar observation using Welford's stable recurrence. */
export function addMomentSample(
  moments: RunningMoments,
  sample: number,
): RunningMoments {
  validateMoments(moments, 'moments');
  if (!Number.isFinite(sample)) {
    throw new RangeError('sample must be finite.');
  }
  if (moments.count === Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Moment sample count exceeded the safe integer range.');
  }
  if (moments.count === 0) {
    return freezeMoments(1, sample, 0);
  }

  const nextCount = moments.count + 1;
  const oldWeight = moments.count / nextCount;
  const sampleWeight = 1 / nextCount;
  const nextMean = moments.mean * oldWeight + sample * sampleWeight;
  const delta = sample - moments.mean;
  const nextM2 = moments.sumSquaredDeviations + delta * (sample - nextMean);
  return freezeMoments(nextCount, nextMean, nextM2);
}

/**
 * Combine independently accumulated tiles with Chan's parallel-variance
 * formula. The result is equivalent to observing both sample sets in order.
 */
export function mergeRunningMoments(
  first: RunningMoments,
  second: RunningMoments,
): RunningMoments {
  validateMoments(first, 'first');
  validateMoments(second, 'second');
  if (first.count === 0) {
    return freezeMoments(second.count, second.mean, second.sumSquaredDeviations);
  }
  if (second.count === 0) {
    return freezeMoments(first.count, first.mean, first.sumSquaredDeviations);
  }
  const count = first.count + second.count;
  if (!Number.isSafeInteger(count)) {
    throw new RangeError('Merged moment sample count exceeded the safe integer range.');
  }

  const firstWeight = first.count / count;
  const secondWeight = second.count / count;
  const mean = first.mean * firstWeight + second.mean * secondWeight;
  const delta = second.mean - first.mean;
  const crossDeviation = delta * delta * first.count * secondWeight;
  const sumSquaredDeviations = first.sumSquaredDeviations
    + second.sumSquaredDeviations
    + crossDeviation;
  return freezeMoments(count, mean, sumSquaredDeviations);
}

/** Unbiased variance estimate, or `null` until at least two samples exist. */
export function sampleVarianceFromMoments(moments: RunningMoments): number | null {
  validateMoments(moments, 'moments');
  if (moments.count < 2) {
    return null;
  }
  return moments.sumSquaredDeviations / (moments.count - 1);
}

/** Absolute standard error of the estimated scalar mean. */
export function standardErrorFromMoments(moments: RunningMoments): number | null {
  const variance = sampleVarianceFromMoments(moments);
  if (variance === null) {
    return null;
  }
  return Math.sqrt(variance / moments.count);
}

/**
 * Standard error relative to the absolute mean, with a floor for dark or
 * zero-valued tiles. This is useful when scene exposure varies significantly.
 */
export function relativeStandardErrorFromMoments(
  moments: RunningMoments,
  meanFloor = 1e-4,
): number | null {
  const checkedFloor = finitePositive(meanFloor, 'meanFloor');
  const standardError = standardErrorFromMoments(moments);
  if (standardError === null) {
    return null;
  }
  return standardError / Math.max(Math.abs(moments.mean), checkedFloor);
}
