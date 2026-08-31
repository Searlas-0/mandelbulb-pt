import { describe, expect, it } from 'vitest';

import {
  computePrecisionPolicy,
  minimumResolvableDistance,
  splitFloat64,
  splitFloat64Triple,
  splitVec3,
  splitVec3Triple,
  ulpAtMagnitude,
} from './precision';

describe('precision policy', () => {
  it('splits a host double into two exactly useful shader components', () => {
    const value = 1.00000003125;
    const [high, low] = splitFloat64(value);
    expect(high).toBe(Math.fround(value));
    expect(high + low).toBeCloseTo(value, 14);
    expect(low).not.toBe(0);
  });

  it('retains the host double in a normalized three-component expansion', () => {
    const value = 1 + 2 ** -25 + 2 ** -50;
    const [high, middle, low] = splitFloat64Triple(value);
    expect(high).toBe(1);
    expect(middle).not.toBe(0);
    expect(low).not.toBe(0);
    expect(high + middle + low).toBe(value);

    const split = splitVec3Triple([value, -value, 0.25]);
    expect(split.high[0] + split.middle[0] + split.low[0]).toBe(value);
    expect(split.high[1] + split.middle[1] + split.low[1]).toBe(-value);
  });

  it('splits signed vectors and sanitizes non-finite host values', () => {
    const value: [number, number, number] = [1.00000003125, -123_456_789.125, 0.25];
    const split = splitVec3(value);

    for (let index = 0; index < 3; index += 1) {
      expect((split.high[index] ?? 0) + (split.low[index] ?? 0)).toBeCloseTo(
        value[index] ?? 0,
        7,
      );
    }
    expect(splitFloat64(Number.POSITIVE_INFINITY)).toEqual([0, 0]);
    expect(splitFloat64(Number.NaN)).toEqual([0, 0]);
    expect(splitFloat64(Number.MAX_VALUE).every(Number.isFinite)).toBe(true);
  });

  it('selects f32, double-single, triple-single, and limit tiers monotonically', () => {
    const common = { pivot: [1, 0, 0] as [number, number, number], fovDegrees: 42, renderHeight: 1440, deepAvailable: true };
    const ordinary = computePrecisionPolicy({ ...common, distance: 3 });
    const doubleSingle = computePrecisionPolicy({ ...common, distance: 1e-2 });
    const tripleSingle = computePrecisionPolicy({ ...common, distance: 1e-10 });
    const limit = computePrecisionPolicy({ ...common, distance: 1e-16 });

    expect(ordinary.tier).toBe('f32');
    expect(doubleSingle.tier).toBe('double-single');
    expect(tripleSingle.tier).toBe('triple-single');
    expect(limit.tier).toBe('limit');
    expect(ordinary.pixelWorldSize).toBeGreaterThan(doubleSingle.pixelWorldSize);
    expect(doubleSingle.pixelWorldSize).toBeGreaterThan(tripleSingle.pixelWorldSize);
    expect(tripleSingle.pixelWorldSize).toBeGreaterThan(limit.pixelWorldSize);
  });

  it('reports unavailable deep precision rather than false geometry', () => {
    const policy = computePrecisionPolicy({
      pivot: [1, 0, 0],
      distance: 1e-3,
      fovDegrees: Number.NaN,
      renderHeight: 1440,
      deepAvailable: false,
    });
    expect(policy.tier).toBe('deep-unavailable');
    expect(policy.precisionFloorWorld).toBe(policy.f32Ulp * 16);
  });

  it('accounts for large unre-based coordinates conservatively', () => {
    const local = computePrecisionPolicy({
      pivot: [1, 0, 0],
      distance: 1,
      fovDegrees: 42,
      renderHeight: 1440,
      deepAvailable: true,
    });
    const distant = computePrecisionPolicy({
      pivot: [1e18, 0, 0],
      distance: 1,
      fovDegrees: 42,
      renderHeight: 1440,
      deepAvailable: true,
    });

    expect(local.tier).toBe('f32');
    expect(distant.tier).toBe('limit');
    expect(distant.f32Ulp).toBeGreaterThan(local.f32Ulp);
    expect(distant.precisionFloorWorld).toBe(distant.tripleSingleUlp * 16);
  });

  it('sanitizes invalid scale inputs and reports finite derived metrics', () => {
    const policy = computePrecisionPolicy({
      pivot: [0, 0, 0],
      distance: Number.NaN,
      fovDegrees: 42,
      renderHeight: 0,
      deepAvailable: true,
    });

    expect(policy.pixelWorldSize).toBeGreaterThan(0);
    expect(policy.precisionFloorLocal).toBeGreaterThan(0);
    expect(policy.magnification).toBe(3.4);
    expect(policy.pixelWorldSize).toBeCloseTo(2 * Math.tan((42 * Math.PI) / 360));
  });

  it('uses the expected spacing around unit scale', () => {
    expect(ulpAtMagnitude(1, 23)).toBe(2 ** -23);
    expect(ulpAtMagnitude(1, 44)).toBe(2 ** -44);
    expect(ulpAtMagnitude(-1_024, 23)).toBe(2 ** -13);
    expect(ulpAtMagnitude(Number.NaN, 23)).toBe(2 ** -23);
  });

  it('computes an honest navigation stop for the active precision tier', () => {
    const ordinary = minimumResolvableDistance({
      pivot: [1, 0, 0],
      fovDegrees: 42,
      renderHeight: 1_440,
      deepAvailable: false,
    });
    const deep = minimumResolvableDistance({
      pivot: [1, 0, 0],
      fovDegrees: 42,
      renderHeight: 1_440,
      deepAvailable: true,
    });

    expect(deep).toBeLessThan(ordinary / 100_000);
    expect(deep).toBeGreaterThan(0);
  });

  it('keeps the requested 1e13 Mandelbulb magnification inside the guarded tier', () => {
    const policy = computePrecisionPolicy({
      pivot: [1, 0, 0],
      distance: 3.4e-13,
      fovDegrees: 42,
      renderHeight: 2_160,
      deepAvailable: true,
    });

    expect(policy.magnification).toBeCloseTo(1e13, 8);
    expect(policy.tier).toBe('triple-single');
    expect(policy.pixelWorldSize).toBeGreaterThan(
      policy.tripleSingleUlp * 16,
    );
    expect(3.4e-13).toBeGreaterThan(policy.hostUlp * 16);
  });

  it('stops before binary64 camera motion loses the local chart', () => {
    const policy = computePrecisionPolicy({
      pivot: [1, 0, 0],
      distance: 2 ** -49,
      fovDegrees: 42,
      renderHeight: 1_440,
      deepAvailable: true,
    });

    expect(policy.tier).toBe('limit');
    expect(policy.hostUlp).toBe(2 ** -52);
  });

  it('separates projected surface depth from shader-local coordinate scale', () => {
    const policy = computePrecisionPolicy({
      pivot: [1, 0, 0],
      distance: 1e-10,
      coordinateScale: 3.4,
      fovDegrees: 42,
      renderHeight: 1_440,
      deepAvailable: true,
    });

    expect(policy.tier).toBe('triple-single');
    expect(policy.precisionFloorLocal).toBeCloseTo(
      policy.precisionFloorWorld / 3.4,
      20,
    );
  });
});
