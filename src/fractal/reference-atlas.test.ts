import { describe, expect, it } from 'vitest';

import { FixedPointReferenceOrbitProvider } from './fixed-reference';
import type { MandelbrotReferenceOrbit } from './perturbation';
import {
  activateReferenceDomain,
  adaptReferenceAtlas,
  checkPerturbationGlitch,
  checkReferenceDomainExit,
  checkReferenceUse,
  commitReferenceDomain,
  createReferenceAtlas,
  createReferenceDomainTarget,
  selectReferenceDomain,
  validateReferenceDomainCandidate,
  type ReferenceAtlas,
  type ReferenceDomainCandidate,
  type ReferenceDomainTarget,
  type ReferenceValidationEvidence,
} from './reference-atlas';
import {
  addDyadic,
  dyadicFromJSON,
  dyadicFromNumber,
  dyadicToJSON,
  type BinaryScale,
  type DyadicJSON,
} from './scale';

const VALID_EVIDENCE: ReferenceValidationEvidence = {
  checkedSamples: 16,
  glitchCount: 0,
  domainExitCount: 0,
  maximumRelativeError: 1e-8,
  relativeErrorTolerance: 1e-5,
};

function center(real = -0.75, imaginary = 0) {
  return {
    real: dyadicToJSON(dyadicFromNumber(real)),
    imaginary: dyadicToJSON(dyadicFromNumber(imaginary)),
  };
}

function shifted(value: DyadicJSON, coefficient: bigint, exponent2: number): DyadicJSON {
  return dyadicToJSON(addDyadic(
    dyadicFromJSON(value),
    { coefficient, exponent2 },
  ));
}

function target(options: {
  id?: string;
  parentDomainId?: string | null;
  exactCenter?: ReturnType<typeof center>;
  entryScale?: BinaryScale;
  targetStops?: number;
  guardBits?: number;
} = {}): ReferenceDomainTarget {
  return createReferenceDomainTarget({
    id: options.id ?? 'root',
    parentDomainId: options.parentDomainId,
    center: options.exactCenter ?? center(),
    entryScale: options.entryScale ?? { octave: -100, fraction: 0 },
    targetStops: options.targetStops,
    guardBits: options.guardBits,
  });
}

function mockOrbit(
  referenceTarget: ReferenceDomainTarget,
  options: {
    iterations?: number;
    guardBits?: number;
    precisionBits?: number;
    centerRounded?: boolean;
    cacheKey?: string;
  } = {},
): MandelbrotReferenceOrbit {
  const iterations = options.iterations ?? 64;
  const sampleCount = iterations + 1;
  const values = Array.from({ length: sampleCount }, () => [0, 0] as const);
  const derivatives = Array.from({ length: sampleCount }, () => [0, 0] as const);
  return {
    center: [-0.75, 0],
    centerExact: referenceTarget.center,
    values,
    derivatives,
    completeIterations: iterations,
    splitFloat32: {
      valuesHiLo: new Float32Array(sampleCount * 4),
      derivativesHiLo: new Float32Array(sampleCount * 4),
      componentsPerSample: 4,
    },
    metadata: {
      backend: 'fixed-point-bigint',
      precisionBits: options.precisionBits ?? 256,
      guardBits: options.guardBits ?? 64,
      centerRounded: options.centerRounded ?? false,
      termination: 'iteration-limit',
      escapedAt: null,
      escapeRadius: 4,
      cacheKey: options.cacheKey ?? `cache-${referenceTarget.id}`,
      cacheHit: false,
    },
  };
}

function candidate(
  referenceTarget: ReferenceDomainTarget,
  overrides: Partial<ReferenceDomainCandidate> = {},
): ReferenceDomainCandidate {
  return {
    target: referenceTarget,
    orbit: mockOrbit(referenceTarget),
    requiredIterations: 64,
    validation: VALID_EVIDENCE,
    ...overrides,
  };
}

function committedRoot(options: { radius?: number } = {}): ReferenceAtlas {
  const empty = createReferenceAtlas();
  const rootTarget = target();
  const validation = validateReferenceDomainCandidate(empty, candidate(rootTarget, {
    spatialRadiusAtEntryScale: options.radius,
  }));
  if (!validation.ok) {
    throw new Error(validation.failures.map((item) => item.code).join(', '));
  }
  return commitReferenceDomain(empty, validation);
}

describe('reference domain targets and validation', () => {
  it('defaults manual domains to twelve stops and sixty-four guard bits', () => {
    const result = target();
    expect(result).toMatchObject({
      targetStops: 12,
      guardBits: 64,
      entryScale: { octave: -100, fraction: 0 },
      targetScale: { octave: -112, fraction: 0 },
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.center.real)).toBe(true);
  });

  it('accepts the fixed-point provider contract beyond 2^-120', async () => {
    const provider = new FixedPointReferenceOrbitProvider({
      guardBits: 64,
      maximumPrecisionBits: 512,
    });
    const deepTarget = target({
      entryScale: { octave: -128, fraction: 0 },
    });
    const orbit = await provider.buildReferenceOrbit({
      center: deepTarget.center,
      scale: deepTarget.targetScale,
      maxIterations: 32,
    });
    const empty = createReferenceAtlas();
    const validation = validateReferenceDomainCandidate(empty, candidate(deepTarget, {
      orbit,
      requiredIterations: 32,
    }));

    expect(validation.ok).toBe(true);
    if (!validation.ok) {
      throw new Error('expected valid deep reference');
    }
    expect(validation.domain.orbit.precisionBits).toBeGreaterThanOrEqual(204);
    expect(validation.domain.orbit.guardBits).toBe(64);
  });

  it('reports precision, center, packing, and validation failures independently', () => {
    const empty = createReferenceAtlas();
    const rootTarget = target();
    const invalidOrbit = mockOrbit(rootTarget, {
      guardBits: 32,
      precisionBits: 100,
      centerRounded: true,
    });
    if (invalidOrbit.splitFloat32 === undefined) {
      throw new Error('expected packed mock orbit');
    }
    const malformedOrbit: MandelbrotReferenceOrbit = {
      ...invalidOrbit,
      centerExact: center(-0.5, 0),
      splitFloat32: {
        ...invalidOrbit.splitFloat32,
        valuesHiLo: new Float32Array(4),
      },
    };
    const validation = validateReferenceDomainCandidate(empty, candidate(rootTarget, {
      orbit: malformedOrbit,
      validation: {
        checkedSamples: 0,
        glitchCount: 1,
        domainExitCount: 2,
        maximumRelativeError: 0.1,
        relativeErrorTolerance: 1e-4,
      },
    }));
    expect(validation.ok).toBe(false);
    if (validation.ok) {
      throw new Error('expected validation failure');
    }
    expect(validation.failures.map((item) => item.code)).toEqual(expect.arrayContaining([
      'center-mismatch',
      'center-rounded',
      'packed-length-mismatch',
      'insufficient-guard-bits',
      'insufficient-precision',
      'insufficient-validation-samples',
      'validation-glitch',
      'validation-domain-exit',
      'validation-error',
    ]));
  });
});

describe('immutable adaptive reference atlas', () => {
  it('commits snapshots without mutating the old atlas and records exact lineage', () => {
    const empty = createReferenceAtlas();
    const rootTarget = target();
    const rootValidation = validateReferenceDomainCandidate(empty, candidate(rootTarget));
    if (!rootValidation.ok) {
      throw new Error('expected root validation');
    }
    const rootAtlas = commitReferenceDomain(empty, rootValidation);
    const childCenter = {
      real: shifted(rootTarget.center.real, 1n, -100),
      imaginary: rootTarget.center.imaginary,
    };
    const childTarget = target({
      id: 'child',
      parentDomainId: 'root',
      exactCenter: childCenter,
      entryScale: { octave: -106, fraction: 0 },
    });
    const childValidation = validateReferenceDomainCandidate(
      rootAtlas,
      candidate(childTarget, { orbit: mockOrbit(childTarget, { cacheKey: 'cache-child' }) }),
    );
    if (!childValidation.ok) {
      throw new Error(childValidation.failures.map((item) => item.code).join(', '));
    }
    const childAtlas = commitReferenceDomain(rootAtlas, childValidation);

    expect(empty).toMatchObject({ revision: 0, activeDomainId: null, domains: [] });
    expect(rootAtlas).toMatchObject({ revision: 1, activeDomainId: 'root' });
    expect(rootAtlas.domains).toHaveLength(1);
    expect(childAtlas).toMatchObject({ revision: 2, activeDomainId: 'child' });
    expect(childAtlas.domains).toHaveLength(2);
    const child = childAtlas.domains[1];
    expect(child).toMatchObject({
      id: 'child',
      parentDomainId: 'root',
      rootDomainId: 'root',
      depth: 1,
    });
    expect(child?.lineage.map((node) => node.domainId)).toEqual(['root', 'child']);
    expect(child?.lineage[1]?.center).toEqual(childCenter);
    expect(Object.isFrozen(childAtlas)).toBe(true);
    expect(Object.isFrozen(childAtlas.domains)).toBe(true);
    expect(Object.isFrozen(child?.lineage)).toBe(true);
  });

  it('rejects a validation snapshot after the atlas revision changes', () => {
    const rootAtlas = committedRoot();
    const childTarget = target({
      id: 'child',
      parentDomainId: 'root',
      entryScale: { octave: -106, fraction: 0 },
    });
    const validation = validateReferenceDomainCandidate(
      rootAtlas,
      candidate(childTarget, { orbit: mockOrbit(childTarget) }),
    );
    const revised = activateReferenceDomain(rootAtlas, null);
    expect(() => commitReferenceDomain(revised, validation)).toThrow(/stale/i);
  });

  it('selects the deepest compatible domain and falls back to its parent', () => {
    const rootAtlas = committedRoot({ radius: 4 });
    const root = rootAtlas.domains[0];
    if (root === undefined) {
      throw new Error('missing root domain');
    }
    const childCenter = {
      real: shifted(root.center.real, 1n, -100),
      imaginary: root.center.imaginary,
    };
    const childTarget = target({
      id: 'child',
      parentDomainId: 'root',
      exactCenter: childCenter,
      entryScale: { octave: -106, fraction: 0 },
    });
    const childValidation = validateReferenceDomainCandidate(
      rootAtlas,
      candidate(childTarget, { orbit: mockOrbit(childTarget) }),
    );
    if (!childValidation.ok) {
      throw new Error('expected child validation');
    }
    const atlas = commitReferenceDomain(rootAtlas, childValidation);
    const childSelection = selectReferenceDomain(atlas, {
      center: childCenter,
      chartScale: { octave: -108, fraction: 0 },
      requiredIterations: 64,
      expectedRootDomainId: 'root',
    });
    const parentSelection = selectReferenceDomain(atlas, {
      center: childCenter,
      chartScale: { octave: -102, fraction: 0 },
      requiredIterations: 64,
      expectedRootDomainId: 'root',
    });

    expect(childSelection.domain?.id).toBe('child');
    expect(parentSelection.domain?.id).toBe('root');
    const adapted = adaptReferenceAtlas(atlas, {
      center: childCenter,
      chartScale: { octave: -102, fraction: 0 },
      requiredIterations: 64,
      expectedRootDomainId: 'root',
    });
    expect(adapted.atlas.activeDomainId).toBe('root');
    expect(adapted.atlas.revision).toBe(atlas.revision + 1);
  });
});

describe('domain, exhaustion, and perturbation checks', () => {
  it('checks exact spatial offsets and both scale boundaries', () => {
    const atlas = committedRoot();
    const domain = atlas.domains[0];
    if (domain === undefined) {
      throw new Error('missing reference domain');
    }
    const insideCenter = {
      real: shifted(domain.center.real, 1n, -100),
      imaginary: domain.center.imaginary,
    };
    const outsideCenter = {
      real: shifted(domain.center.real, 3n, -100),
      imaginary: domain.center.imaginary,
    };
    const inside = checkReferenceDomainExit(domain, {
      center: insideCenter,
      chartScale: { octave: -106, fraction: 0 },
      requiredIterations: 64,
      expectedRootDomainId: 'root',
    });
    const spatial = checkReferenceDomainExit(domain, {
      center: outsideCenter,
      chartScale: { octave: -106, fraction: 0 },
      requiredIterations: 64,
    });
    const shallow = checkReferenceDomainExit(domain, {
      center: domain.center,
      chartScale: { octave: -99, fraction: 0 },
      requiredIterations: 64,
    });
    const deep = checkReferenceDomainExit(domain, {
      center: domain.center,
      chartScale: { octave: -113, fraction: 0 },
      requiredIterations: 64,
    });
    const lineage = checkReferenceDomainExit(domain, {
      center: domain.center,
      chartScale: { octave: -106, fraction: 0 },
      requiredIterations: 64,
      expectedRootDomainId: 'another-root',
    });

    expect(inside).toMatchObject({ exited: false, normalizedRadius: 1 });
    expect(spatial.reasons).toContain('spatial-domain-exit');
    expect(shallow.reasons).toContain('shallow-scale-exit');
    expect(deep.reasons).toContain('depth-domain-exit');
    expect(lineage.reasons).toContain('lineage-exit');
  });

  it('distinguishes reference exhaustion from per-sample cancellation glitches', () => {
    const atlas = committedRoot();
    const domain = atlas.domains[0];
    if (domain === undefined) {
      throw new Error('missing reference domain');
    }
    const query = {
      center: domain.center,
      chartScale: { octave: -106, fraction: 0 },
      requiredIterations: 65,
    };
    expect(checkReferenceUse(domain, query).reason).toBe('reference-exhausted');
    expect(checkReferenceUse(domain, { ...query, requiredIterations: 64 }, {
      referenceMagnitudeSquared: 4,
      perturbedMagnitudeSquared: 1e-9,
      threshold: 1e-6,
    }).reason).toBe('perturbation-glitch');
    expect(checkPerturbationGlitch({
      referenceMagnitudeSquared: Number.POSITIVE_INFINITY,
      perturbedMagnitudeSquared: 1,
    })).toMatchObject({ glitch: true, reason: 'non-finite' });
  });
});

