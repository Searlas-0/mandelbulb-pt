import { describe, expect, it } from 'vitest';

import { canonicalMandelbulbPower, evaluateMandelbulbOrbit } from './mandelbulb';

function sphericalOracle(point: readonly [number, number, number], power: number) {
  const radius = Math.hypot(...point);
  if (radius === 0) {
    return [0, 0, 0] as const;
  }
  const theta = Math.acos(point[2] / radius);
  const phi = Math.atan2(point[1], point[0]);
  const poweredRadius = radius ** power;
  return [
    poweredRadius * Math.sin(power * theta) * Math.cos(power * phi),
    poweredRadius * Math.sin(power * theta) * Math.sin(power * phi),
    poweredRadius * Math.cos(power * theta),
  ] as const;
}

describe('canonical Mandelbulb map', () => {
  it.each([2, 3, 6, 8, 16])('matches the spherical definition for power %s', (power) => {
    const point: [number, number, number] = [0.37, -0.42, 0.61];
    const actual = canonicalMandelbulbPower(point, power);
    const expected = sphericalOracle(point, power);
    actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index] ?? 0, 11));
  });

  it('handles the origin and polar axis without an azimuth seam', () => {
    expect(canonicalMandelbulbPower([0, 0, 0], 8)).toEqual([0, 0, 0]);
    expect(canonicalMandelbulbPower([0, 0, 2], 3)).toEqual([0, 0, 8]);
    expect(canonicalMandelbulbPower([0, 0, -2], 3)).toEqual([0, 0, -8]);
  });

  it('produces a finite binary64 orbit oracle at ordinary and close points', () => {
    const ordinary = evaluateMandelbulbOrbit([0.1, -0.2, 0.3], 8, 64, 4);
    const close = evaluateMandelbulbOrbit([0.10000000000001, -0.2, 0.3], 8, 64, 4);
    expect(ordinary.point.every(Number.isFinite)).toBe(true);
    expect(close.point.every(Number.isFinite)).toBe(true);
    expect(close.point).not.toEqual(ordinary.point);
  });
});
