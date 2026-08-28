/** A complex number stored as `[real, imaginary]`. */
export type Complex = readonly [real: number, imaginary: number];

export const COMPLEX_ZERO: Complex = [0, 0];

export function complexAdd(first: Complex, second: Complex): Complex {
  return [first[0] + second[0], first[1] + second[1]];
}

export function complexSubtract(first: Complex, second: Complex): Complex {
  return [first[0] - second[0], first[1] - second[1]];
}

export function complexMultiply(first: Complex, second: Complex): Complex {
  return [
    first[0] * second[0] - first[1] * second[1],
    first[0] * second[1] + first[1] * second[0],
  ];
}

export function complexScale(value: Complex, scalar: number): Complex {
  return [value[0] * scalar, value[1] * scalar];
}

export function complexSquare(value: Complex): Complex {
  return [
    value[0] * value[0] - value[1] * value[1],
    2 * value[0] * value[1],
  ];
}

export function complexMagnitudeSquared(value: Complex): number {
  return value[0] * value[0] + value[1] * value[1];
}

export function complexMagnitude(value: Complex): number {
  return Math.hypot(value[0], value[1]);
}

export function isFiniteComplex(value: Complex): boolean {
  return Number.isFinite(value[0]) && Number.isFinite(value[1]);
}

