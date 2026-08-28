export interface DyadicJSON {
  readonly coefficient: string;
  readonly exponent2: number;
}

/** Exact integer multiple of a power of two: `coefficient * 2^exponent2`. */
export interface Dyadic {
  readonly coefficient: bigint;
  readonly exponent2: number;
}

/** Positive scale represented as `2^(octave + fraction)`, with fraction in [0, 1). */
export interface BinaryScale {
  readonly octave: number;
  readonly fraction: number;
}

function checkedExponent(exponent2: number): number {
  if (!Number.isSafeInteger(exponent2)) {
    throw new RangeError('a dyadic exponent must be a safe integer');
  }
  return exponent2;
}

export function normalizeDyadic(value: Dyadic): Dyadic {
  let coefficient = value.coefficient;
  let exponent2 = checkedExponent(value.exponent2);
  if (coefficient === 0n) {
    return { coefficient: 0n, exponent2: 0 };
  }
  while ((coefficient & 1n) === 0n) {
    coefficient >>= 1n;
    exponent2 = checkedExponent(exponent2 + 1);
  }
  return { coefficient, exponent2 };
}

/** Convert a finite IEEE binary64 number to an exact dyadic. */
export function dyadicFromNumber(value: number): Dyadic {
  if (!Number.isFinite(value)) {
    throw new RangeError('only finite numbers have a dyadic representation');
  }
  if (value === 0) {
    return { coefficient: 0n, exponent2: 0 };
  }

  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value, false);
  const high = view.getUint32(0, false);
  const low = view.getUint32(4, false);
  const negative = (high >>> 31) !== 0;
  const biasedExponent = (high >>> 20) & 0x7ff;
  const fraction = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
  const significand = biasedExponent === 0
    ? fraction
    : (1n << 52n) | fraction;
  const coefficient = negative ? -significand : significand;
  const exponent2 = biasedExponent === 0
    ? -1074
    : biasedExponent - 1023 - 52;
  return normalizeDyadic({ coefficient, exponent2 });
}

function roundedBigIntScaledToNumber(coefficient: bigint, exponent2: number): number {
  if (coefficient === 0n) {
    return 0;
  }
  const negative = coefficient < 0n;
  let magnitude = negative ? -coefficient : coefficient;
  const bitLength = magnitude.toString(2).length;
  let discardedBits = 0;
  if (bitLength > 53) {
    discardedBits = bitLength - 53;
    const shift = BigInt(discardedBits);
    const retained = magnitude >> shift;
    const remainder = magnitude - (retained << shift);
    const halfway = 1n << (shift - 1n);
    magnitude = remainder > halfway || (remainder === halfway && (retained & 1n) === 1n)
      ? retained + 1n
      : retained;
  }
  const result = Number(magnitude) * 2 ** (checkedExponent(exponent2) + discardedBits);
  return negative ? -result : result;
}

export function dyadicToNumber(value: Dyadic): number {
  const normalized = normalizeDyadic(value);
  return roundedBigIntScaledToNumber(normalized.coefficient, normalized.exponent2);
}

export function dyadicFromJSON(value: DyadicJSON): Dyadic {
  if (!/^[+-]?\d+$/.test(value.coefficient)) {
    throw new SyntaxError('dyadic coefficient must be a base-ten integer string');
  }
  return normalizeDyadic({
    coefficient: BigInt(value.coefficient),
    exponent2: checkedExponent(value.exponent2),
  });
}

export function dyadicToJSON(value: Dyadic): DyadicJSON {
  const normalized = normalizeDyadic(value);
  return {
    coefficient: normalized.coefficient.toString(10),
    exponent2: normalized.exponent2,
  };
}

export function addDyadic(first: Dyadic, second: Dyadic): Dyadic {
  const a = normalizeDyadic(first);
  const b = normalizeDyadic(second);
  const exponent2 = Math.min(a.exponent2, b.exponent2);
  const aShift = BigInt(a.exponent2 - exponent2);
  const bShift = BigInt(b.exponent2 - exponent2);
  return normalizeDyadic({
    coefficient: (a.coefficient << aShift) + (b.coefficient << bShift),
    exponent2,
  });
}

export function subtractDyadic(first: Dyadic, second: Dyadic): Dyadic {
  return addDyadic(first, {
    coefficient: -second.coefficient,
    exponent2: second.exponent2,
  });
}

export function shiftDyadic(value: Dyadic, octaves: number): Dyadic {
  return normalizeDyadic({
    coefficient: value.coefficient,
    exponent2: checkedExponent(value.exponent2 + checkedExponent(octaves)),
  });
}

export function normalizeBinaryScale(scale: BinaryScale): BinaryScale {
  if (!Number.isSafeInteger(scale.octave) || !Number.isFinite(scale.fraction)) {
    throw new RangeError('binary scale requires a safe-integer octave and finite fraction');
  }
  const carry = Math.floor(scale.fraction);
  const octave = scale.octave + carry;
  if (!Number.isSafeInteger(octave)) {
    throw new RangeError('normalized binary scale octave is outside the safe-integer range');
  }
  const fraction = scale.fraction - carry;
  return { octave, fraction: fraction === 1 ? 0 : fraction };
}

export function binaryScaleFromLog2(log2Scale: number): BinaryScale {
  if (!Number.isFinite(log2Scale)) {
    throw new RangeError('log2Scale must be finite');
  }
  const octave = Math.floor(log2Scale);
  if (!Number.isSafeInteger(octave)) {
    throw new RangeError('binary scale octave is outside the safe-integer range');
  }
  return normalizeBinaryScale({ octave, fraction: log2Scale - octave });
}

export function binaryScaleLog2(scale: BinaryScale): number {
  const normalized = normalizeBinaryScale(scale);
  return normalized.octave + normalized.fraction;
}

export function binaryScaleToNumber(scale: BinaryScale): number {
  const normalized = normalizeBinaryScale(scale);
  return 2 ** normalized.octave * 2 ** normalized.fraction;
}

export function shiftBinaryScale(scale: BinaryScale, deltaOctaves: number): BinaryScale {
  if (!Number.isFinite(deltaOctaves)) {
    throw new RangeError('deltaOctaves must be finite');
  }
  const normalized = normalizeBinaryScale(scale);
  return normalizeBinaryScale({
    octave: normalized.octave,
    fraction: normalized.fraction + deltaOctaves,
  });
}

/** Compute `(coordinate - anchor) / scale` without first collapsing either dyadic. */
export function dyadicToLocalNumber(
  coordinate: Dyadic,
  anchor: Dyadic,
  scale: BinaryScale,
): number {
  const difference = subtractDyadic(coordinate, anchor);
  const normalizedScale = normalizeBinaryScale(scale);
  return roundedBigIntScaledToNumber(
    difference.coefficient,
    difference.exponent2 - normalizedScale.octave,
  ) * 2 ** (-normalizedScale.fraction);
}

/**
 * Add a local binary64 displacement to a dyadic anchor. The fractional-octave
 * multiplication is rounded once to binary64; the subsequent dyadic sum is exact.
 */
export function addLocalNumberToDyadic(
  anchor: Dyadic,
  localDisplacement: number,
  scale: BinaryScale,
): Dyadic {
  if (!Number.isFinite(localDisplacement)) {
    throw new RangeError('local displacement must be finite');
  }
  const normalizedScale = normalizeBinaryScale(scale);
  const fractionalDisplacement = dyadicFromNumber(
    localDisplacement * 2 ** normalizedScale.fraction,
  );
  return addDyadic(anchor, shiftDyadic(fractionalDisplacement, normalizedScale.octave));
}

