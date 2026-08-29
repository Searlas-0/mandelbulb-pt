import { describe, expect, it } from 'vitest';

import {
  assessPrecisionFrontier,
  createManualPrecisionTarget,
  createPrecisionFrontierState,
  DEFAULT_LOCK_REFERENCE_BIND_ACTION,
  transitionPrecisionFrontier,
  type PrecisionFrontierObservation,
  type PrecisionFrontierState,
} from './precision-frontier';

const SAFE_OBSERVATION: PrecisionFrontierObservation = {
  footprintWorld: 1,
  surfaceEpsilonWorld: 0.5,
  estimatedArithmeticErrorWorld: 0.01,
  arithmeticErrorBudgetWorld: 0.1,
};

const FOOTPRINT_FRONTIER: PrecisionFrontierObservation = {
  ...SAFE_OBSERVATION,
  footprintWorld: 0.04,
};

function manualTarget(parentDomainId: string | null = null) {
  return createManualPrecisionTarget({
    id: parentDomainId === null ? 'reference-root' : 'reference-child',
    parentDomainId,
    center: {
      real: { coefficient: '-3', exponent2: -2 },
      imaginary: { coefficient: '1', exponent2: -4 },
    },
    entryScale: { octave: -120, fraction: 0 },
  });
}

function promptedState(): PrecisionFrontierState {
  const base = createPrecisionFrontierState(SAFE_OBSERVATION);
  return transitionPrecisionFrontier(base, {
    type: 'observe',
    observation: FOOTPRINT_FRONTIER,
  });
}

describe('precision frontier assessment', () => {
  it('keeps footprint, epsilon, and arithmetic-error budgets independent', () => {
    const footprint = assessPrecisionFrontier(FOOTPRINT_FRONTIER);
    const epsilon = assessPrecisionFrontier({
      ...SAFE_OBSERVATION,
      surfaceEpsilonWorld: 0.04,
    });
    const arithmetic = assessPrecisionFrontier({
      ...SAFE_OBSERVATION,
      estimatedArithmeticErrorWorld: 0.1,
    });

    expect(footprint.footprint.pressured).toBe(true);
    expect(footprint.epsilon.pressured).toBe(false);
    expect(footprint.arithmeticError.pressured).toBe(false);
    expect(footprint.limitingChannel).toBe('footprint');
    expect(epsilon.epsilon.pressured).toBe(true);
    expect(epsilon.limitingChannel).toBe('epsilon');
    expect(arithmetic.arithmeticError.pressured).toBe(true);
    expect(arithmetic.limitingChannel).toBe('arithmetic-error');
  });

  it('uses channel-local exit hysteresis', () => {
    const entered = assessPrecisionFrontier(FOOTPRINT_FRONTIER);
    const insideBand = assessPrecisionFrontier({
      ...SAFE_OBSERVATION,
      footprintWorld: 0.05,
    }, undefined, entered);
    const cleared = assessPrecisionFrontier({
      ...SAFE_OBSERVATION,
      footprintWorld: 0.08,
    }, undefined, insideBand);

    expect(entered.footprint.ratio).toBe(0.25);
    expect(insideBand.footprint.ratio).toBeCloseTo(0.2);
    expect(insideBand.footprint.pressured).toBe(true);
    expect(cleared.footprint.ratio).toBe(0.125);
    expect(cleared.footprint.pressured).toBe(false);
    expect(cleared.atFrontier).toBe(false);
  });

  it('reports stop headroom and rejects invalid physical inputs', () => {
    const assessment = assessPrecisionFrontier(SAFE_OBSERVATION);
    expect(assessment.footprint.headroomStops).toBeCloseTo(Math.log2(25));
    expect(assessment.minimumHeadroomStops).toBeCloseTo(Math.log2(10));
    expect(() => assessPrecisionFrontier({
      ...SAFE_OBSERVATION,
      footprintWorld: 0,
    })).toThrow(RangeError);
  });
});

describe('precision reference-lock state machine', () => {
  it('runs base → prompt → building → validating → committed', () => {
    let state = createPrecisionFrontierState(SAFE_OBSERVATION);
    expect(state.phase).toBe('base');
    state = transitionPrecisionFrontier(state, {
      type: 'observe',
      observation: FOOTPRINT_FRONTIER,
    });
    expect(state.phase).toBe('prompt');

    const target = manualTarget();
    state = transitionPrecisionFrontier(state, {
      type: 'accept-prompt',
      jobId: 'job-1',
      target,
    });
    expect(state.phase).toBe('building');
    if (state.phase !== 'building') {
      throw new Error('expected building state');
    }
    expect(state.target.targetStops).toBe(12);
    expect(state.target.guardBits).toBe(64);
    expect(state.target.targetScale).toEqual({ octave: -132, fraction: 0 });

    state = transitionPrecisionFrontier(state, {
      type: 'build-succeeded',
      jobId: 'job-1',
      candidateCacheKey: 'orbit-cache-key',
    });
    expect(state.phase).toBe('validating');
    state = transitionPrecisionFrontier(state, {
      type: 'validation-succeeded',
      jobId: 'job-1',
      domainId: 'reference-root',
      atlasRevision: 1,
    });
    expect(state).toMatchObject({
      phase: 'committed',
      activeDomainId: 'reference-root',
      activeAtlasRevision: 1,
    });
  });

  it('can prompt a child lock after a committed domain reaches its next frontier', () => {
    let state = promptedState();
    state = transitionPrecisionFrontier(state, {
      type: 'accept-prompt',
      jobId: 'root-job',
      target: manualTarget(),
    });
    state = transitionPrecisionFrontier(state, {
      type: 'build-succeeded',
      jobId: 'root-job',
      candidateCacheKey: 'root-cache',
    });
    state = transitionPrecisionFrontier(state, {
      type: 'validation-succeeded',
      jobId: 'root-job',
      domainId: 'reference-root',
      atlasRevision: 1,
    });
    state = transitionPrecisionFrontier(state, {
      type: 'observe',
      observation: SAFE_OBSERVATION,
    });
    expect(state.phase).toBe('committed');
    state = transitionPrecisionFrontier(state, {
      type: 'observe',
      observation: FOOTPRINT_FRONTIER,
    });
    expect(state).toMatchObject({ phase: 'prompt', activeDomainId: 'reference-root' });
    state = transitionPrecisionFrontier(state, {
      type: 'accept-prompt',
      jobId: 'child-job',
      target: manualTarget('reference-root'),
    });
    expect(state.phase).toBe('building');
  });

  it('models cancellation, failure, acknowledgement, and stale jobs explicitly', () => {
    let cancelled = transitionPrecisionFrontier(promptedState(), {
      type: 'cancel',
      reason: 'user moved away',
    });
    expect(cancelled).toMatchObject({
      phase: 'cancelled',
      cancelledFrom: 'prompt',
      jobId: null,
    });
    cancelled = transitionPrecisionFrontier(cancelled, { type: 'acknowledge' });
    expect(cancelled.phase).toBe('base');

    let building = transitionPrecisionFrontier(promptedState(), {
      type: 'accept-prompt',
      jobId: 'job-current',
      target: manualTarget(),
    });
    expect(() => transitionPrecisionFrontier(building, {
      type: 'build-succeeded',
      jobId: 'job-stale',
      candidateCacheKey: 'unused',
    })).toThrow(/Stale precision job/);
    building = transitionPrecisionFrontier(building, {
      type: 'fail',
      jobId: 'job-current',
      message: 'precision bound exceeded',
      recoverable: false,
    });
    expect(building).toMatchObject({
      phase: 'failed',
      failedFrom: 'building',
      recoverable: false,
    });
  });

  it('publishes conservative default binding semantics as data', () => {
    expect(DEFAULT_LOCK_REFERENCE_BIND_ACTION).toMatchObject({
      id: 'precision.lock-reference',
      allowedPhase: 'prompt',
      activation: 'keydown-edge',
      repeat: 'ignore',
      preventDefault: true,
      targetStops: 12,
      guardBits: 64,
      defaultBinding: { code: 'KeyG', key: 'g' },
    });
    expect(Object.isFrozen(DEFAULT_LOCK_REFERENCE_BIND_ACTION)).toBe(true);
  });
});
