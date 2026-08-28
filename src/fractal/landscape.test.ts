import { describe, expect, it } from 'vitest';

import {
  evaluateLogDistanceRelief,
  evaluateMandelbrotLandscape,
  smootherstepC2,
  smootherstepC2Derivative,
} from './landscape';

describe('scale-normalized log-distance relief', () => {
  it('is C2-flat at both clamped endpoints', () => {
    const options = {
      chartScale: 2,
      reliefHeight: 3,
      baseHeight: -1,
      cutoffNormalizedDistance: 8,
    };
    const interior = evaluateLogDistanceRelief(0, options);
    const saturated = evaluateLogDistanceRelief(16, options);

    expect(interior.height).toBe(-1);
    expect(interior.derivativeByDistance).toBe(0);
    expect(saturated.height).toBe(2);
    expect(saturated.derivativeByDistance).toBe(0);
    expect(smootherstepC2Derivative(0)).toBe(0);
    expect(smootherstepC2Derivative(1)).toBe(0);
    expect(smootherstepC2(-1)).toBe(0);
    expect(smootherstepC2(2)).toBe(1);
  });

  it('preserves relief under a common chart-and-distance rescaling', () => {
    const first = evaluateLogDistanceRelief(0.125, { chartScale: 0.5 });
    const scaled = evaluateLogDistanceRelief(125, { chartScale: 500 });
    expect(scaled.height).toBeCloseTo(first.height, 15);
    expect(scaled.blend).toBeCloseTo(first.blend, 15);
    expect(scaled.derivativeByDistance).toBeCloseTo(first.derivativeByDistance / 1_000, 15);
  });

  it('returns finite chart-space gradients for escaped terrain', () => {
    const sample = evaluateMandelbrotLandscape([0.75, 0.2], {
      chartScale: 0.1,
      gradientStep: 1e-4,
      maxIterations: 128,
      escapeRadius: 4,
    });
    expect(sample.mandelbrot.classification).toBe('escaped');
    expect(sample.height).toBeGreaterThan(0);
    expect(sample.gradient.every(Number.isFinite)).toBe(true);
  });
});

