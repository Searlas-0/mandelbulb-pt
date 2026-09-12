import type { Vec3 } from '../state/types';

function integerComplexPower(
  real: number,
  imaginary: number,
  power: number,
): readonly [number, number] {
  let resultReal = 1;
  let resultImaginary = 0;
  let baseReal = real;
  let baseImaginary = imaginary;
  let exponent = Math.max(0, Math.min(16, Math.trunc(power)));
  while (exponent > 0) {
    if ((exponent & 1) !== 0) {
      const nextReal = resultReal * baseReal - resultImaginary * baseImaginary;
      resultImaginary = resultReal * baseImaginary + resultImaginary * baseReal;
      resultReal = nextReal;
    }
    exponent >>= 1;
    if (exponent > 0) {
      const nextReal = baseReal * baseReal - baseImaginary * baseImaginary;
      baseImaginary = 2 * baseReal * baseImaginary;
      baseReal = nextReal;
    }
  }
  return [resultReal, resultImaginary];
}

/**
 * Canonical integer Mandelbulb power using polar angle from +Z and azimuth
 * from +X. The Cartesian complex powers avoid atan/angle branch seams:
 * (z + i rho)^n supplies r^n(cos(n theta), sin(n theta)).
 */
export function canonicalMandelbulbPower(point: Vec3, power: number): Vec3 {
  const integerPower = Math.max(2, Math.min(16, Math.trunc(power)));
  const [x, y, z] = point;
  const rho = Math.hypot(x, y);
  const [polarReal, polarImaginary] = integerComplexPower(z, rho, integerPower);
  const [azimuthReal, azimuthImaginary] = rho > 0
    ? integerComplexPower(x / rho, y / rho, integerPower)
    : [1, 0];
  return [
    polarImaginary * azimuthReal,
    polarImaginary * azimuthImaginary,
    polarReal,
  ];
}

export interface MandelbulbOrbitSample {
  readonly point: Vec3;
  readonly radius: number;
  readonly derivative: number;
  readonly iterations: number;
  readonly escaped: boolean;
}

/** Binary64 oracle used to validate shader expansion arithmetic. */
export function evaluateMandelbulbOrbit(
  point: Vec3,
  power = 8,
  maximumIterations = 128,
  bailout = 4,
): MandelbulbOrbitSample {
  const integerPower = Math.max(2, Math.min(16, Math.trunc(power)));
  let orbit: Vec3 = [...point];
  let derivative = 1;
  let radius = Math.hypot(...orbit);
  let iterations = 0;
  let escaped = false;
  for (let index = 0; index < Math.max(1, Math.trunc(maximumIterations)); index += 1) {
    radius = Math.hypot(...orbit);
    if (!Number.isFinite(radius) || radius > bailout) {
      escaped = radius > bailout;
      break;
    }
    const safeRadius = Math.max(radius, 1e-30);
    derivative = integerPower * safeRadius ** (integerPower - 1) * derivative + 1;
    const next = canonicalMandelbulbPower(orbit, integerPower);
    orbit = [next[0] + point[0], next[1] + point[1], next[2] + point[2]];
    iterations = index + 1;
  }
  return { point: orbit, radius, derivative, iterations, escaped };
}
