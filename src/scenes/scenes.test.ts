import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../state/types';
import {
  SCENES, TETRA_VERTICES, boxDistance, canonicalMandelbulbPower, createConfig,
  evaluateField, evaluateMandelbox, evaluateMandelbulbOrbit, mengerDistance, shapeBounds, sierpinskiDistance,
  tetrahedronDistance,
} from './index';

interface Copy { centre: Vec3; scale: number }
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const multiply = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function copies(depth: number, kind: 'menger' | 'sierpinski'): Copy[] {
  let result: Copy[] = [{ centre: [0, 0, 0], scale: 1 }];
  for (let level = 0; level < depth; level += 1) {
    result = result.flatMap(({ centre, scale }) => {
      if (kind === 'sierpinski') return TETRA_VERTICES.map((v) => ({ centre: add(centre, multiply(v, scale / 2)), scale: scale / 2 }));
      const children: Copy[] = [];
      for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
        if (Number(x === 0) + Number(y === 0) + Number(z === 0) <= 1) {
          children.push({ centre: add(centre, multiply([x, y, z], 2 * scale / 3)), scale: scale / 3 });
        }
      }
      return children;
    });
  }
  return result;
}

function triangleDistance(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const n = cross(subtract(b, a), subtract(c, a));
  const projected = subtract(p, multiply(n, dot(subtract(p, a), n) / dot(n, n)));
  const edges: [Vec3, Vec3][] = [[a, b], [b, c], [c, a]];
  if (edges.every(([u, v]) => dot(cross(subtract(v, u), subtract(projected, u)), n) >= -1e-12)) {
    return Math.hypot(...subtract(p, projected));
  }
  return Math.min(...edges.map(([u, v]) => {
    const edge = subtract(v, u);
    const t = Math.max(0, Math.min(1, dot(subtract(p, u), edge) / dot(edge, edge)));
    return Math.hypot(...subtract(p, add(u, multiply(edge, t))));
  }));
}

function tetraCopyDistance(point: Vec3, copy: Copy): number {
  const local = multiply(subtract(point, copy.centre), 1 / copy.scale);
  if (tetrahedronDistance(local) <= 0) return -1;
  const vertices = TETRA_VERTICES.map((v) => add(copy.centre, multiply(v, copy.scale)));
  return Math.min(...[[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]].map(([a, b, c]) =>
    triangleDistance(point, vertices[a!]!, vertices[b!]!, vertices[c!]!),
  ));
}

function points(count: number): Vec3[] {
  let state = 1709;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 0x1_0000_0000 - 0.5) * 3.2;
  };
  return Array.from({ length: count }, () => [random(), random(), random()]);
}

describe('finite construction fields', () => {
  it.each([0, 1, 2])('Menger depth %s has the sign and conservative distance of explicit retained cubes', (depth) => {
    const geometry = copies(depth, 'menger');
    expect(geometry).toHaveLength(20 ** depth);
    for (const point of points(180)) {
      const reference = Math.min(...geometry.map(({ centre, scale }) => boxDistance(subtract(point, centre), scale)));
      const field = mengerDistance(point, depth);
      expect(field <= 0).toBe(reference <= 0);
      if (reference > 0) expect(field).toBeLessThanOrEqual(reference + 1e-10);
    }
  });

  it.each([0, 1, 2, 3])('tetrahedron depth %s agrees with explicit corner tetrahedra', (depth) => {
    const geometry = copies(depth, 'sierpinski');
    expect(geometry).toHaveLength(4 ** depth);
    for (const point of points(120)) {
      const reference = Math.min(...geometry.map((copy) => tetraCopyDistance(point, copy)));
      const field = sierpinskiDistance(point, depth);
      expect(field <= 0).toBe(reference <= 0);
      if (reference > 0) expect(field).toBeLessThanOrEqual(reference + 1e-10);
    }
  });

  it('removes centres while retaining vertices, without claiming exact SDFs', () => {
    expect(mengerDistance([0, 0, 0], 0)).toBeLessThan(0);
    expect(mengerDistance([0, 0, 0], 1)).toBeGreaterThan(0);
    expect(sierpinskiDistance([0, 0, 0], 0)).toBeLessThan(0);
    expect(sierpinskiDistance([0, 0, 0], 1)).toBeGreaterThan(0);
    expect(sierpinskiDistance([1, 1, 1], 8)).toBeCloseTo(0, 12);
    expect(mengerDistance([1, 1, 1], 6)).toBeCloseTo(0, 12);
  });

  it('preserves the unit Lipschitz bound at the largest construction depths', () => {
    const sample = points(160);
    for (let i = 1; i < sample.length; i += 1) {
      const a = sample[i - 1]!; const b = sample[i]!;
      const separation = Math.hypot(...subtract(a, b));
      expect(Math.abs(mengerDistance(a, 6) - mengerDistance(b, 6))).toBeLessThanOrEqual(separation + 1e-10);
      expect(Math.abs(sierpinskiDistance(a, 8) - sierpinskiDistance(b, 8))).toBeLessThanOrEqual(separation + 1e-10);
    }
  });
});

describe('escape fields and scene contracts', () => {
  it.each([-2.5, -2, -1.5])('Mandelbox scale %s is finite at folds and escapes outside its cube', (scale) => {
    for (const point of [[0, 0, 0], [0.5, 0, 0], [1, 0, 0], [1, 1, 1]] satisfies Vec3[]) {
      const sample = evaluateMandelbox(point, scale, 128);
      expect(Number.isFinite(sample.distance)).toBe(true);
      expect(Number.isFinite(sample.trap)).toBe(true);
    }
    for (const point of [[2.01, 0.7, -0.4], [0, -2.01, 1], [0, 0, 2.01]] satisfies Vec3[]) {
      expect(evaluateMandelbox(point, scale, 128).classification).toBe(1);
    }
  });

  it.each(Array.from({ length: 15 }, (_, index) => index + 2))('matches the independent spherical definition for every supported power: %s', power => {
    const samples: Vec3[] = [
      [0.37, -0.42, 0.61], [-0.25, 0.51, -0.66],
      [0, 0, 0], [0, 0, 0.8], [0, 0, -0.8],
      [1e-12, -2e-12, 0.8], [-1e-12, 2e-12, -0.8],
      [-0.8, 1e-12, 0.1], [-0.8, -1e-12, 0.1],
    ];
    for (const p of samples) {
      const radius = Math.hypot(...p);
      const theta = Math.atan2(Math.hypot(p[0], p[1]), p[2]);
      const phi = Math.atan2(p[1], p[0]);
      const expected = [radius ** power * Math.sin(power * theta) * Math.cos(power * phi),
        radius ** power * Math.sin(power * theta) * Math.sin(power * phi), radius ** power * Math.cos(power * theta)];
      const actual = canonicalMandelbulbPower(p, power);
      actual.forEach((value, axis) => expect(Math.abs(value - expected[axis]!)).toBeLessThanOrEqual(2e-12 * Math.max(1, radius ** power)));
      expect(Math.hypot(...actual)).toBeCloseTo(radius ** power, 11);
    }
  });

  it('handles exact axes and preserves binary64 differences in the orbit oracle', () => {
    expect(canonicalMandelbulbPower([0, 0, -2], 3)).toEqual([0, 0, -8]);
    expect(canonicalMandelbulbPower([0, 0, 2], 6)).toEqual([0, 0, 64]);
    expect(canonicalMandelbulbPower([0, 0, 0], 8)).toEqual([0, 0, 0]);
    const ordinary = evaluateMandelbulbOrbit([0.1, -0.2, 0.3], 8, 64, 4);
    const close = evaluateMandelbulbOrbit([0.10000000000001, -0.2, 0.3], 8, 64, 4);
    expect(ordinary.point.every(Number.isFinite)).toBe(true);
    expect(close.point.every(Number.isFinite)).toBe(true);
    expect(close.point).not.toEqual(ordinary.point);
  });

  it('sphere distance is exact and scene defaults are independent', () => {
    expect(evaluateField([3, 4, 0], { kind: 'sphere' }).distance).toBe(4);
    expect(evaluateField([0, 0, 0], { kind: 'sphere' }).distance).toBe(-1);
    for (const scene of SCENES) {
      const config = createConfig(scene.id);
      expect(shapeBounds(config.shape)).toBeGreaterThanOrEqual(1);
      config.palette[0] = '#ffffff';
      expect(createConfig(scene.id).palette[0]).not.toBe('#ffffff');
    }
  });
});
