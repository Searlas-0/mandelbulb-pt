import type { Shape } from '../exhibit/types';
import type { Vec3 } from '../state/types';
import { canonicalMandelbulbPower } from './mandelbulb';
import { shapeParameter } from './registry';

export interface FieldSample {
  readonly distance: number;
  readonly trap: number;
  readonly iterations: number;
  /** 0 = orbit not escaped within budget / solid; 1 = escaped / exterior. */
  readonly classification: 0 | 1;
}

export const TETRA_VERTICES: readonly Vec3[] = [
  [1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1],
];

export function boxDistance(point: Vec3, halfSize = 1): number {
  const q = point.map((x) => Math.abs(x) - halfSize);
  return Math.hypot(...q.map((x) => Math.max(x, 0))) + Math.min(Math.max(...q), 0);
}

/** A 1-Lipschitz CSG field for the finite Menger solid; not an exact SDF. */
export function mengerDistance(point: Vec3, depth: number): number {
  let distance = boxDistance(point);
  let scale = 1;
  for (let level = 0; level < depth; level += 1) {
    const a = point.map((x) => ((x * scale % 2) + 2) % 2 - 1);
    const r = a.map((x) => Math.abs(1 - 3 * Math.abs(x)));
    scale *= 3;
    const cross = (Math.min(Math.max(r[0]!, r[1]!), Math.max(r[1]!, r[2]!), Math.max(r[2]!, r[0]!)) - 1) / scale;
    distance = Math.max(distance, cross);
  }
  return distance;
}

/** Plane-distance bound of the regular tetrahedron with TETRA_VERTICES. */
export function tetrahedronDistance(point: Vec3): number {
  return Math.max(...TETRA_VERTICES.map((v) => (-dot(v, point) - 1) / Math.sqrt(3)));
}

/** Reflection folding selects the closest corner copy at each finite level. */
export function sierpinskiDistance(point: Vec3, depth: number): number {
  let [x, y, z] = point;
  let scale = 1;
  for (let level = 0; level < depth; level += 1) {
    if (x + y < 0) [x, y] = [-y, -x];
    if (x + z < 0) [x, z] = [-z, -x];
    if (y + z < 0) [y, z] = [-z, -y];
    x = 2 * x - 1; y = 2 * y - 1; z = 2 * z - 1;
    scale *= 2;
  }
  return tetrahedronDistance([x, y, z]) / scale;
}

export function evaluateMandelbox(point: Vec3, scale = -2, maximumIterations = 48): FieldSample {
  const gain = Math.max(1.5, Math.min(2.5, Math.abs(scale)));
  let orbit: Vec3 = [...point];
  let derivative = 1;
  let trap = Math.hypot(...point);
  for (let iteration = 0; iteration < maximumIterations; iteration += 1) {
    const radius = Math.hypot(...orbit);
    if (radius > 32) return { distance: radius / derivative, trap, iterations: iteration, classification: 1 };
    orbit = orbit.map((x) => 2 * Math.max(-1, Math.min(1, x)) - x) as Vec3;
    const radiusSquared = dot(orbit, orbit);
    const fold = radiusSquared < 0.25 ? 4 : radiusSquared < 1 ? 1 / radiusSquared : 1;
    derivative = derivative * gain * fold + 1;
    trap = Math.min(trap, Math.sqrt(radiusSquared));
    orbit = orbit.map((x, axis) => -gain * fold * x + point[axis]!) as Vec3;
  }
  return { distance: 0, trap, iterations: maximumIterations, classification: 0 };
}

/** Binary64 reference for ordinary-scale GPU field verification. */
export function evaluateField(point: Vec3, shape: Shape, maximumIterations = 48): FieldSample {
  const parameter = shapeParameter(shape);
  const budget = Math.max(1, Math.min(256, Math.floor(maximumIterations)));
  if (shape.kind === 'mandelbox') return evaluateMandelbox(point, parameter, budget);
  if (shape.kind === 'mandelbulb') {
    let orbit: Vec3 = [...point];
    let derivative = 1;
    let trap = 1e10;
    for (let iteration = 0; iteration < budget; iteration += 1) {
      const radius = Math.hypot(...orbit);
      if (radius > 4) return { distance: 0.5 * radius * Math.log(radius) / derivative, trap, iterations: iteration, classification: 1 };
      trap = Math.min(trap, Math.hypot(orbit[0], orbit[1]), Math.abs(orbit[2]));
      derivative = parameter * Math.max(radius, 1e-10) ** (parameter - 1) * derivative + 1;
      const powered = canonicalMandelbulbPower(orbit, parameter);
      orbit = powered.map((x, axis) => x + point[axis]!) as Vec3;
    }
    return { distance: 0, trap, iterations: budget, classification: 0 };
  }
  const distance = shape.kind === 'sphere' ? Math.hypot(...point) - 1
    : shape.kind === 'menger' ? mengerDistance(point, parameter)
      : sierpinskiDistance(point, parameter);
  return { distance, trap: Math.hypot(...point), iterations: shape.kind === 'sphere' ? 0 : parameter, classification: distance > 0 ? 1 : 0 };
}

function dot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
