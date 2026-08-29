import { describe, expect, it } from 'vitest';

import { FixedPointReferenceOrbitProvider } from './fixed-reference';
import {
  buildValidateAndCommitManualReference,
  computeSplitFloat32ReferenceEvidence,
} from './manual-reference';
import type { MandelbrotReferenceOrbit } from './perturbation';
import {
  createReferenceAtlas,
  createReferenceDomainTarget,
  type ReferenceDomainTarget,
} from './reference-atlas';
import { dyadicFromNumber, dyadicToJSON } from './scale';

function exactCenter(real = -0.75, imaginary = 0) {
  return {
    real: dyadicToJSON(dyadicFromNumber(real)),
    imaginary: dyadicToJSON(dyadicFromNumber(imaginary)),
  };
}

function target(options: {
  readonly id?: string;
  readonly real?: number;
  readonly entryOctave?: number;
  readonly targetStops?: number;
  readonly guardBits?: number;
} = {}): ReferenceDomainTarget {
  return createReferenceDomainTarget({
    id: options.id ?? 'manual-root',
    center: exactCenter(options.real),
    entryScale: { octave: options.entryOctave ?? -140, fraction: 0 },
    targetStops: options.targetStops,
    guardBits: options.guardBits,
  });
}

describe('manual reference construction', () => {
  it('builds, validates, and immutably commits a deep exact reference', async () => {
    const previousAtlas = createReferenceAtlas();
    const deepTarget = target();
    const result = await buildValidateAndCommitManualReference(previousAtlas, deepTarget, {
      maxIterations: 64,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.failure.message);
    }
    expect(result.previousAtlas).toBe(previousAtlas);
    expect(previousAtlas).toMatchObject({ revision: 0, activeDomainId: null, domains: [] });
    expect(result.atlas).toMatchObject({
      revision: 1,
      activeDomainId: deepTarget.id,
    });
    expect(result.atlas.domains).toHaveLength(1);
    expect(result.domain).toStrictEqual(result.atlas.domains[0]);
    expect(result.domain).toMatchObject({
      id: deepTarget.id,
      targetStops: 12,
      orbit: {
        guardBits: 64,
        completeIterations: 64,
        sampleCount: 65,
      },
    });
    expect(result.domain.orbit.precisionBits).toBeGreaterThanOrEqual(216);
    expect(result.evidence).toMatchObject({
      checkedSamples: 65,
      checkedValueComponents: 130,
      checkedDerivativeComponents: 130,
      glitchCount: 0,
      domainExitCount: 0,
      nonFiniteCount: 0,
    });
    expect(result.evidence.maximumRelativeError).toBeLessThanOrEqual(
      result.evidence.relativeErrorTolerance,
    );
    expect(Object.isFrozen(result.atlas)).toBe(true);
    expect(Object.isFrozen(result.domain)).toBe(true);
  });

  it('measures derivative split-f32 reconstruction independently of values', async () => {
    const deepTarget = target({ id: 'evidence' });
    const provider = new FixedPointReferenceOrbitProvider({ guardBits: 64 });
    const orbit = await provider.buildReferenceOrbit({
      center: deepTarget.center,
      scale: deepTarget.targetScale,
      maxIterations: 16,
    });
    const packed = orbit.splitFloat32;
    if (packed === undefined) {
      throw new Error('expected a split-f32 orbit');
    }
    const corruptedDerivatives = packed.derivativesHiLo.slice();
    corruptedDerivatives[4] = Math.fround((corruptedDerivatives[4] ?? 0) + 0.01);
    const corrupted: MandelbrotReferenceOrbit = {
      ...orbit,
      splitFloat32: {
        ...packed,
        derivativesHiLo: corruptedDerivatives,
      },
    };

    const cleanEvidence = computeSplitFloat32ReferenceEvidence(orbit, {
      relativeErrorTolerance: 1e-6,
    });
    const corruptedEvidence = computeSplitFloat32ReferenceEvidence(corrupted, {
      relativeErrorTolerance: 1e-6,
    });

    expect(cleanEvidence.maximumRelativeError).toBeLessThan(1e-6);
    expect(corruptedEvidence.valueMaximumRelativeError).toBe(
      cleanEvidence.valueMaximumRelativeError,
    );
    expect(corruptedEvidence.derivativeMaximumRelativeError).toBeGreaterThan(0.009);
    expect(corruptedEvidence.maximumRelativeError).toBe(
      corruptedEvidence.derivativeMaximumRelativeError,
    );
  });

  it.each([
    {
      name: 'twelve-stop depth',
      referenceTarget: target({ id: 'wrong-stops', targetStops: 10 }),
      code: 'manual-target-stops',
    },
    {
      name: 'sixty-four guard bits',
      referenceTarget: target({ id: 'wrong-guard', guardBits: 32 }),
      code: 'manual-guard-bits',
    },
    {
      name: 'exact target-scale lineage',
      referenceTarget: {
        ...target({ id: 'wrong-scale' }),
        targetScale: { octave: -151, fraction: 0 },
      },
      code: 'target-scale-mismatch',
    },
  ])('rejects a target that violates the manual $name policy', async ({
    referenceTarget,
    code,
  }) => {
    const atlas = createReferenceAtlas();
    const result = await buildValidateAndCommitManualReference(atlas, referenceTarget, {
      maxIterations: 8,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected target-policy failure');
    }
    expect(result.atlas).toBe(atlas);
    expect(result.orbit).toBeNull();
    expect(result.failure).toMatchObject({
      stage: 'target-policy',
      code,
    });
  });

  it('returns validation evidence and leaves the atlas untouched when an orbit escapes early', async () => {
    const atlas = createReferenceAtlas();
    const result = await buildValidateAndCommitManualReference(
      atlas,
      target({ id: 'escaped', real: 2 }),
      { maxIterations: 64 },
    );

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected validation failure');
    }
    expect(result.atlas).toBe(atlas);
    expect(result.orbit?.metadata?.termination).toBe('escaped');
    expect(result.evidence).not.toBeNull();
    expect(result.failure).toMatchObject({
      stage: 'validation',
      code: 'validation-failed',
    });
    expect(result.failure.validationFailures.map((failure) => failure.code)).toContain(
      'reference-exhausted',
    );
  });

  it('turns cancellation into a structured build failure', async () => {
    const atlas = createReferenceAtlas();
    const controller = new AbortController();
    controller.abort('cancelled by test');
    const result = await buildValidateAndCommitManualReference(atlas, target({ id: 'cancelled' }), {
      maxIterations: 64,
      signal: controller.signal,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected cancellation failure');
    }
    expect(result.atlas).toBe(atlas);
    expect(result.failure).toMatchObject({
      stage: 'build',
      code: 'build-failed',
    });
    expect(result.failure.cause).toMatchObject({ name: 'AbortError' });
  });
});
