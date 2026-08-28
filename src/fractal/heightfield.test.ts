import { describe, expect, it } from 'vitest';

import {
  approximateGraphSignedDistance,
  graphSurfaceNormal,
  intersectHeightFieldRay,
} from './heightfield';

describe('height graph geometry', () => {
  it('computes the local graph distance and upward normal', () => {
    const field = { height: 3, gradient: [2, -1] as const };
    expect(approximateGraphSignedDistance([0, 0, 5], field)).toBeCloseTo(2 / Math.sqrt(6));
    const normal = graphSurfaceNormal(field.gradient);
    expect(normal).toEqual([-2 / Math.sqrt(6), 1 / Math.sqrt(6), 1 / Math.sqrt(6)]);
  });

  it('brackets and refines a sloped plane intersection', () => {
    const result = intersectHeightFieldRay(
      [0, 0, 2],
      [1, 0, -1],
      (x) => ({ height: 0.5 * x, gradient: [0.5, 0] }),
      {
        far: 10,
        maxSlope: 0.5,
        stepSafety: 1,
        surfaceEpsilon: 1e-10,
      },
    );

    expect(result.hit).toBe(true);
    expect(result.distance).toBeCloseTo(2 * Math.SQRT2 / 1.5, 8);
    expect(Math.abs(result.residual)).toBeLessThan(1e-9);
    expect(result.normal).toEqual([
      -0.5 / Math.sqrt(1.25),
      -0,
      1 / Math.sqrt(1.25),
    ]);
  });

  it('reports a ray directed away from a flat graph as a miss', () => {
    const result = intersectHeightFieldRay(
      [0, 0, 1],
      [0, 0, 1],
      () => ({ height: 0, gradient: [0, 0] }),
      { far: 5, maxSlope: 0 },
    );
    expect(result.hit).toBe(false);
    expect(result.reason).toBe('miss');
  });
});

