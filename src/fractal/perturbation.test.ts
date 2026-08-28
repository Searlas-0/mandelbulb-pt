import { describe, expect, it } from 'vitest';

import { evaluateMandelbrot } from './mandelbrot';
import {
  buildFloat64ReferenceOrbit,
  evaluateMandelbrotPerturbation,
} from './perturbation';

describe('Mandelbrot perturbation scaffolding', () => {
  it('agrees with direct iteration for a nearby escaped point', () => {
    const reference = buildFloat64ReferenceOrbit([0.25, 0], 64);
    const perturbation = evaluateMandelbrotPerturbation(reference, [0.76, 0], {
      maxIterations: 64,
      escapeRadius: 4,
      glitchThreshold: 0,
    });
    const direct = evaluateMandelbrot([1.01, 0], { maxIterations: 64, escapeRadius: 4 });

    expect(perturbation.classification).toBe('escaped');
    expect(perturbation.iterations).toBe(direct.iterations);
    expect(perturbation.z[0]).toBeCloseTo(direct.z[0], 12);
    expect(perturbation.z[1]).toBeCloseTo(direct.z[1], 12);
    expect(perturbation.derivative[0]).toBeCloseTo(direct.derivative[0], 11);
    expect(perturbation.distanceEstimate).toBeCloseTo(direct.distanceEstimate, 11);
  });

  it('marks catastrophic cancellation as a glitch for rebase/fallback', () => {
    const reference = buildFloat64ReferenceOrbit([1, 0], 8);
    const result = evaluateMandelbrotPerturbation(reference, [-1, 0], {
      maxIterations: 8,
      glitchThreshold: 1e-6,
    });
    expect(result.classification).toBe('glitch');
    expect(result.iterations).toBe(1);
  });

  it('reports a short orbit as exhausted rather than fabricating iterations', () => {
    const reference = buildFloat64ReferenceOrbit([0, 0], 2);
    const result = evaluateMandelbrotPerturbation(reference, [0.1, 0], {
      maxIterations: 4,
      glitchThreshold: 0,
    });
    expect(result.classification).toBe('reference-exhausted');
    expect(result.iterations).toBe(2);
  });
});

