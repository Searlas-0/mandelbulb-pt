import { describe, expect, it } from 'vitest';

import {
  addMomentSample,
  createAdaptiveConvergencePolicy,
  createRunningMoments,
  decideAdaptiveConvergence,
  DEFAULT_CONVERGENCE_MAX_FRAME_TIME_MS,
  DEFAULT_CONVERGENCE_MAXIMUM_SAMPLES_PER_PIXEL,
  DEFAULT_CONVERGENCE_MINIMUM_SAMPLES_PER_PIXEL,
  DEFAULT_CONVERGENCE_STANDARD_ERROR_THRESHOLD,
  mergeRunningMoments,
  relativeStandardErrorFromMoments,
  sampleVarianceFromMoments,
  standardErrorFromMoments,
  type RunningMoments,
} from './adaptive-convergence';

function momentsOf(samples: readonly number[]): RunningMoments {
  return samples.reduce(addMomentSample, createRunningMoments());
}

describe('adaptive tiled-frame convergence policy', () => {
  it('publishes the 64/0.01/4096/120-second defaults', () => {
    const policy = createAdaptiveConvergencePolicy();

    expect(policy).toEqual({
      minimumSamplesPerPixel: DEFAULT_CONVERGENCE_MINIMUM_SAMPLES_PER_PIXEL,
      standardErrorThreshold: DEFAULT_CONVERGENCE_STANDARD_ERROR_THRESHOLD,
      maximumSamplesPerPixel: DEFAULT_CONVERGENCE_MAXIMUM_SAMPLES_PER_PIXEL,
      maxFrameTimeMs: DEFAULT_CONVERGENCE_MAX_FRAME_TIME_MS,
    });
    expect(policy).toEqual({
      minimumSamplesPerPixel: 64,
      standardErrorThreshold: 0.01,
      maximumSamplesPerPixel: 4096,
      maxFrameTimeMs: 120_000,
    });
    expect(Object.isFrozen(policy)).toBe(true);
  });

  it('continues above the error threshold and without an error estimate', () => {
    const highError = decideAdaptiveConvergence({
      samplesPerPixel: 64,
      elapsedMs: 1_000,
      standardError: 0.010_001,
    });
    const unavailableError = decideAdaptiveConvergence({
      samplesPerPixel: 512,
      elapsedMs: 2_000,
    });

    expect(highError).toMatchObject({
      reason: 'continue',
      shouldContinue: true,
      converged: false,
    });
    expect(unavailableError).toMatchObject({
      reason: 'continue',
      standardError: null,
    });
  });

  it('never lets the threshold stop a frame before the minimum sample count', () => {
    expect(decideAdaptiveConvergence({
      samplesPerPixel: 63,
      elapsedMs: 100,
      standardError: 0,
    }).reason).toBe('continue');
    expect(decideAdaptiveConvergence({
      samplesPerPixel: 64,
      elapsedMs: 100,
      standardError: 0.01,
    })).toMatchObject({
      reason: 'standard-error',
      shouldContinue: false,
      converged: true,
    });
  });

  it('stops at the hard sample or wall-clock limits', () => {
    expect(decideAdaptiveConvergence({
      samplesPerPixel: 4096,
      elapsedMs: 5,
      standardError: 1,
    })).toMatchObject({ reason: 'maximum-samples', converged: false });
    expect(decideAdaptiveConvergence({
      samplesPerPixel: 2,
      elapsedMs: 120_000,
      standardError: 0,
    })).toMatchObject({ reason: 'time-budget', converged: false });
  });

  it('gives hard limits deterministic precedence over threshold convergence', () => {
    expect(decideAdaptiveConvergence({
      samplesPerPixel: 4096,
      elapsedMs: 120_000,
      standardError: 0,
    }).reason).toBe('maximum-samples');
    expect(decideAdaptiveConvergence({
      samplesPerPixel: 64,
      elapsedMs: 120_000,
      standardError: 0,
    }).reason).toBe('time-budget');
  });

  it('supports disabling statistical early exit', () => {
    const policy = createAdaptiveConvergencePolicy({ standardErrorThreshold: null });
    expect(decideAdaptiveConvergence({
      samplesPerPixel: 64,
      elapsedMs: 1,
      standardError: 0,
    }, policy).reason).toBe('continue');
  });

  it('rejects invalid policies and observations instead of silently coercing them', () => {
    expect(() => createAdaptiveConvergencePolicy({
      minimumSamplesPerPixel: 65,
      maximumSamplesPerPixel: 64,
    })).toThrow(RangeError);
    expect(() => createAdaptiveConvergencePolicy({
      standardErrorThreshold: Number.NaN,
    })).toThrow(RangeError);
    expect(() => createAdaptiveConvergencePolicy({ maxFrameTimeMs: Infinity })).toThrow(
      RangeError,
    );
    expect(() => createAdaptiveConvergencePolicy({
      maximumSamplesPerPixel: 4097,
    })).toThrow(RangeError);
    expect(() => createAdaptiveConvergencePolicy({
      minimumSamplesPerPixel: 4097,
    })).toThrow(RangeError);
    expect(() => createAdaptiveConvergencePolicy({ maxFrameTimeMs: 120_001 })).toThrow(
      RangeError,
    );
    expect(() => decideAdaptiveConvergence({
      samplesPerPixel: 1.5,
      elapsedMs: 0,
    })).toThrow(RangeError);
    expect(() => decideAdaptiveConvergence({
      samplesPerPixel: 64,
      elapsedMs: -1,
      standardError: 0,
    })).toThrow(RangeError);
    expect(() => decideAdaptiveConvergence({
      samplesPerPixel: 64,
      elapsedMs: 1,
      standardError: Infinity,
    })).toThrow(RangeError);
  });
});

describe('mergeable convergence moments', () => {
  it('computes an unbiased variance and standard error', () => {
    const moments = momentsOf([1, 2, 3, 4]);

    expect(moments).toEqual({
      count: 4,
      mean: 2.5,
      sumSquaredDeviations: 5,
    });
    expect(sampleVarianceFromMoments(moments)).toBeCloseTo(5 / 3);
    expect(standardErrorFromMoments(moments)).toBeCloseTo(Math.sqrt(5 / 12));
    expect(relativeStandardErrorFromMoments(moments)).toBeCloseTo(
      Math.sqrt(5 / 12) / 2.5,
    );
  });

  it('merges independent tile summaries without changing their statistics', () => {
    const firstTile = momentsOf([0.5, 1.5, 3]);
    const secondTile = momentsOf([4, 7, 9, 11]);
    const merged = mergeRunningMoments(firstTile, secondTile);
    const direct = momentsOf([0.5, 1.5, 3, 4, 7, 9, 11]);

    expect(merged.count).toBe(direct.count);
    expect(merged.mean).toBeCloseTo(direct.mean, 14);
    expect(merged.sumSquaredDeviations).toBeCloseTo(
      direct.sumSquaredDeviations,
      12,
    );
    expect(Object.isFrozen(merged)).toBe(true);
  });

  it('returns no uncertainty estimate until two observations exist', () => {
    expect(standardErrorFromMoments(createRunningMoments())).toBeNull();
    expect(standardErrorFromMoments(momentsOf([4]))).toBeNull();
  });

  it('uses a finite mean floor for dark samples', () => {
    const moments = momentsOf([-1, 1]);
    expect(relativeStandardErrorFromMoments(moments)).toBeCloseTo(10_000);
    expect(() => relativeStandardErrorFromMoments(moments, 0)).toThrow(RangeError);
  });

  it('rejects non-finite samples and malformed summaries', () => {
    expect(() => addMomentSample(createRunningMoments(), Number.NaN)).toThrow(RangeError);
    expect(() => mergeRunningMoments(
      { count: 0, mean: 1, sumSquaredDeviations: 0 },
      createRunningMoments(),
    )).toThrow(RangeError);
    expect(() => sampleVarianceFromMoments({
      count: 4,
      mean: 1,
      sumSquaredDeviations: Infinity,
    })).toThrow(RangeError);
  });
});
