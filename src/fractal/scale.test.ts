import { describe, expect, it } from 'vitest';

import {
  addDyadic,
  addLocalNumberToDyadic,
  binaryScaleFromLog2,
  dyadicFromJSON,
  dyadicFromNumber,
  dyadicToJSON,
  dyadicToLocalNumber,
  dyadicToNumber,
  normalizeBinaryScale,
  shiftBinaryScale,
  subtractDyadic,
} from './scale';

describe('dyadic coordinates and binary scale', () => {
  it('round-trips finite binary64 values exactly and canonicalizes signed zero', () => {
    for (const value of [0, 0.1, -123_456_789.125, Number.MIN_VALUE, Number.MAX_VALUE]) {
      expect(dyadicToNumber(dyadicFromNumber(value))).toBe(value);
    }
    expect(dyadicToNumber(dyadicFromNumber(-0))).toBe(0);
  });

  it('normalizes, serializes, and adds dyadics exactly', () => {
    const parsed = dyadicFromJSON({ coefficient: '12', exponent2: -4 });
    expect(dyadicToJSON(parsed)).toEqual({ coefficient: '3', exponent2: -2 });
    const sum = addDyadic(dyadicFromNumber(0.25), dyadicFromNumber(0.125));
    expect(dyadicToNumber(sum)).toBe(0.375);
    expect(dyadicToNumber(subtractDyadic(sum, dyadicFromNumber(0.125)))).toBe(0.25);
  });

  it('normalizes fractional octaves without collapsing very deep scale', () => {
    expect(normalizeBinaryScale({ octave: -500, fraction: -0.25 })).toEqual({
      octave: -501,
      fraction: 0.75,
    });
    expect(shiftBinaryScale(binaryScaleFromLog2(-500.25), -1.5)).toEqual({
      octave: -502,
      fraction: 0.25,
    });
  });

  it('rebases exact coordinates before converting to a local number', () => {
    const anchor = dyadicFromJSON({ coefficient: '1', exponent2: 1_000 });
    const coordinate = addDyadic(anchor, dyadicFromJSON({ coefficient: '3', exponent2: 900 }));
    const scale = { octave: 900, fraction: 0 };
    expect(dyadicToLocalNumber(coordinate, anchor, scale)).toBe(3);
    expect(dyadicToJSON(addLocalNumberToDyadic(anchor, 3, scale))).toEqual(
      dyadicToJSON(coordinate),
    );
  });
});
