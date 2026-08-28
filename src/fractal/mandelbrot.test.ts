import { describe, expect, it } from 'vitest';

import {
  estimateMandelbrotExteriorDistance,
  evaluateMandelbrot,
  isInMainCardioid,
  isInPeriodTwoBulb,
} from './mandelbrot';

describe('Mandelbrot recurrence and classification', () => {
  it('certifies points in the main cardioid and period-two bulb', () => {
    expect(isInMainCardioid([0, 0])).toBe(true);
    expect(evaluateMandelbrot([0, 0]).classification).toBe('certified-cardioid');
    expect(isInPeriodTwoBulb([-1, 0])).toBe(true);
    expect(evaluateMandelbrot([-1, 0]).classification).toBe('certified-period-2-bulb');
  });

  it('tracks the derivative recurrence and exterior distance', () => {
    const result = evaluateMandelbrot([1, 0], { maxIterations: 20, escapeRadius: 2 });

    expect(result.classification).toBe('escaped');
    expect(result.iterations).toBe(3);
    expect(result.z).toEqual([5, 0]);
    expect(result.derivative).toEqual([13, 0]);
    expect(result.distanceEstimate).toBeCloseTo(0.5 * 5 * Math.log(5) / 13, 14);
    expect(result.distanceEstimate).toBe(
      estimateMandelbrotExteriorDistance(result.z, result.derivative),
    );
  });

  it('labels bounded-but-uncertified work honestly as iteration capped', () => {
    const result = evaluateMandelbrot([-0.122_561, 0.744_862], {
      maxIterations: 12,
      escapeRadius: 4,
    });
    expect(result.classification).toBe('iteration-capped');
    expect(result.iterations).toBe(12);
    expect(result.distanceEstimate).toBe(0);
  });

  it('rejects non-finite coordinates and nonsensical iteration counts', () => {
    expect(() => evaluateMandelbrot([Number.NaN, 0])).toThrow(RangeError);
    expect(() => evaluateMandelbrot([2, 0], { maxIterations: 0 })).toThrow(RangeError);
  });
});

