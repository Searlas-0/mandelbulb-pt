import { describe, expect, it } from 'vitest';

import {
  FixedPointReferenceOrbitProvider,
  precisionBitsForReferenceScale,
} from './fixed-reference';
import { buildFloat64ReferenceOrbit, type DyadicComplexJSON } from './perturbation';
import {
  addDyadic,
  dyadicFromNumber,
  dyadicToJSON,
} from './scale';

function exactCenter(real: number, imaginary: number): DyadicComplexJSON {
  return {
    real: dyadicToJSON(dyadicFromNumber(real)),
    imaginary: dyadicToJSON(dyadicFromNumber(imaginary)),
  };
}

function reconstructedSample(buffer: Float32Array, index: number): readonly [number, number] {
  const offset = index * 4;
  return [
    (buffer[offset] ?? 0) + (buffer[offset + 1] ?? 0),
    (buffer[offset + 2] ?? 0) + (buffer[offset + 3] ?? 0),
  ];
}

describe('bounded fixed-point Mandelbrot reference orbits', () => {
  it('derives guarded precision beyond 2^-120 without evaluating the scale as a number', () => {
    expect(precisionBitsForReferenceScale(
      { coefficient: '1', exponent2: -160 },
      64,
      32,
    )).toBe(192);
    expect(precisionBitsForReferenceScale(
      { octave: -160, fraction: 0 },
      64,
      32,
    )).toBe(192);
  });

  it('builds GPU-packed hi/lo samples for a deep exact focus', async () => {
    const provider = new FixedPointReferenceOrbitProvider({
      minimumPrecisionBits: 64,
      guardBits: 32,
      maximumPrecisionBits: 512,
    });
    const center = exactCenter(-0.743_643_887_037_151, 0.131_825_904_205_33);
    const orbit = await provider.buildReferenceOrbit({
      center,
      scale: { coefficient: '1', exponent2: -160 },
      maxIterations: 80,
    });

    expect(orbit.metadata).toMatchObject({
      backend: 'fixed-point-bigint',
      precisionBits: 192,
      guardBits: 32,
      centerRounded: false,
      cacheHit: false,
    });
    expect(orbit.completeIterations).toBeGreaterThan(1);
    expect(orbit.splitFloat32?.componentsPerSample).toBe(4);
    expect(orbit.splitFloat32?.valuesHiLo.length).toBe((orbit.completeIterations + 1) * 4);
    expect(orbit.splitFloat32?.derivativesHiLo.length).toBe((orbit.completeIterations + 1) * 4);
    expect([...orbit.splitFloat32?.valuesHiLo ?? []].every((value) =>
      Number.isFinite(value) && Math.fround(value) === value
    )).toBe(true);

    const firstIterate = reconstructedSample(orbit.splitFloat32?.valuesHiLo ?? new Float32Array(), 1);
    expect(firstIterate[0]).toBeCloseTo(-0.743_643_887_037_151, 13);
    expect(firstIterate[1]).toBeCloseTo(0.131_825_904_205_33, 13);
    expect(orbit.splitFloat32?.valuesHiLo[5]).not.toBe(0);
  });

  it('agrees with an ordinary orbit while retaining more internal precision', async () => {
    const centerValue = [-0.1, 0.65] as const;
    const provider = new FixedPointReferenceOrbitProvider({
      minimumPrecisionBits: 160,
      maximumPrecisionBits: 256,
    });
    const fixed = await provider.buildReferenceOrbit({
      center: exactCenter(...centerValue),
      scale: { coefficient: '1', exponent2: -130 },
      maxIterations: 12,
    });
    const ordinary = buildFloat64ReferenceOrbit(centerValue, 12);

    expect(fixed.completeIterations).toBe(ordinary.completeIterations);
    for (let iteration = 0; iteration <= fixed.completeIterations; iteration += 1) {
      const fixedValue = fixed.values[iteration];
      const ordinaryValue = ordinary.values[iteration];
      expect(fixedValue?.[0]).toBeCloseTo(ordinaryValue?.[0] ?? 0, 12);
      expect(fixedValue?.[1]).toBeCloseTo(ordinaryValue?.[1] ?? 0, 12);
      const packed = reconstructedSample(
        fixed.splitFloat32?.valuesHiLo ?? new Float32Array(),
        iteration,
      );
      expect(packed[0]).toBeCloseTo(fixedValue?.[0] ?? 0, 12);
      expect(packed[1]).toBeCloseTo(fixedValue?.[1] ?? 0, 12);
    }
  });

  it('supports synchronous LRU cache lookup after an asynchronous build', async () => {
    const provider = new FixedPointReferenceOrbitProvider({ maximumCacheEntries: 2 });
    const request = {
      center: exactCenter(-0.75, 0),
      scale: { coefficient: '1', exponent2: -140 } as const,
      maxIterations: 16,
    };

    expect(provider.getCachedReferenceOrbit(request)).toBeNull();
    const first = await provider.buildReferenceOrbit(request);
    const cached = provider.getCachedReferenceOrbit(request);
    const asynchronousHit = await provider.buildReferenceOrbit(request);

    expect(first.metadata?.cacheHit).toBe(false);
    expect(cached?.metadata?.cacheHit).toBe(true);
    expect(asynchronousHit.metadata?.cacheHit).toBe(true);
    expect(cached?.splitFloat32?.valuesHiLo).toBe(first.splitFloat32?.valuesHiLo);
    expect(provider.cacheStats).toEqual({ entries: 1, hits: 2, misses: 1 });
  });

  it('keys iteration and resolved precision independently and bounds the LRU', async () => {
    const provider = new FixedPointReferenceOrbitProvider({
      minimumPrecisionBits: 64,
      guardBits: 16,
      maximumPrecisionBits: 256,
      maximumCacheEntries: 2,
    });
    const baseRequest = {
      center: exactCenter(-0.75, 0),
      scale: { coefficient: '1', exponent2: -100 } as const,
      maxIterations: 8,
    };
    const first = await provider.buildReferenceOrbit(baseRequest);
    const differentIterations = await provider.buildReferenceOrbit({
      ...baseRequest,
      maxIterations: 9,
    });
    const differentPrecision = await provider.buildReferenceOrbit({
      ...baseRequest,
      precisionBits: 180,
    });

    expect(new Set([
      first.metadata?.cacheKey,
      differentIterations.metadata?.cacheKey,
      differentPrecision.metadata?.cacheKey,
    ]).size).toBe(3);
    expect(provider.cacheStats).toEqual({ entries: 2, hits: 0, misses: 3 });
    expect(provider.getCachedReferenceOrbit(baseRequest)).toBeNull();
  });

  it('keys exact centers independently even when binary64 collapses their difference', async () => {
    const provider = new FixedPointReferenceOrbitProvider({
      minimumPrecisionBits: 64,
      guardBits: 32,
      maximumPrecisionBits: 512,
    });
    const base = dyadicFromNumber(-0.75);
    const shifted = addDyadic(base, { coefficient: 1n, exponent2: -180 });
    const common = {
      imaginary: dyadicToJSON(dyadicFromNumber(0)),
    };
    const baseOrbit = await provider.buildReferenceOrbit({
      center: { real: dyadicToJSON(base), ...common },
      scale: { coefficient: '1', exponent2: -180 },
      maxIterations: 8,
    });
    const shiftedOrbit = await provider.buildReferenceOrbit({
      center: { real: dyadicToJSON(shifted), ...common },
      scale: { coefficient: '1', exponent2: -180 },
      maxIterations: 8,
    });

    expect(baseOrbit.center[0]).toBe(shiftedOrbit.center[0]);
    expect(baseOrbit.centerExact?.real).not.toEqual(shiftedOrbit.centerExact?.real);
    expect(baseOrbit.metadata?.cacheKey).not.toBe(shiftedOrbit.metadata?.cacheKey);
    expect(provider.cacheStats.entries).toBe(2);
  });

  it('enforces precision, iteration, and cancellation bounds explicitly', async () => {
    const provider = new FixedPointReferenceOrbitProvider({
      maximumPrecisionBits: 192,
      maximumIterations: 32,
    });
    const center = exactCenter(-0.75, 0);

    await expect(provider.buildReferenceOrbit({
      center,
      scale: { coefficient: '1', exponent2: -180 },
      maxIterations: 16,
    })).rejects.toThrow(/needs 228 bits/);
    await expect(provider.buildReferenceOrbit({
      center,
      maxIterations: 33,
    })).rejects.toThrow(/iteration/i);

    const controller = new AbortController();
    controller.abort();
    await expect(provider.buildReferenceOrbit({
      center,
      maxIterations: 16,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('yields long reference construction so a live abort can interrupt it', async () => {
    const provider = new FixedPointReferenceOrbitProvider({
      minimumPrecisionBits: 256,
      maximumPrecisionBits: 512,
      maximumIterations: 256,
    });
    const controller = new AbortController();
    const building = provider.buildReferenceOrbit({
      center: exactCenter(0, 0),
      scale: { coefficient: '1', exponent2: -220 },
      maxIterations: 256,
      signal: controller.signal,
    });
    queueMicrotask(() => controller.abort());

    await expect(building).rejects.toMatchObject({ name: 'AbortError' });
    expect(provider.cacheStats.entries).toBe(0);
  });
});
