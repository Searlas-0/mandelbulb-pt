import {
  createReferenceDomainTarget,
  DEFAULT_MANUAL_REFERENCE_GUARD_BITS,
  DEFAULT_MANUAL_REFERENCE_TARGET_STOPS,
  type CreateReferenceDomainTargetOptions,
  type ReferenceDomainTarget,
} from '../fractal/reference-atlas';
import type {
  MandelbrotReferenceOrbit,
  ReferenceOrbitRequest,
} from '../fractal/perturbation';

export type PrecisionFrontierChannelName = 'footprint' | 'epsilon' | 'arithmetic-error';

export interface PrecisionHysteresisBand {
  /** Enter pressure when `observed / budget >= enterRatio`. */
  readonly enterRatio: number;
  /** Clear pressure when `observed / budget <= exitRatio`. */
  readonly exitRatio: number;
}

export interface PrecisionFrontierThresholds {
  /** Arithmetic error relative to the world-space pixel footprint. */
  readonly footprint: PrecisionHysteresisBand;
  /** Arithmetic error relative to the ray/surface epsilon. */
  readonly epsilon: PrecisionHysteresisBand;
  /** Arithmetic error relative to the active representation's explicit budget. */
  readonly arithmeticError: PrecisionHysteresisBand;
}

export interface PrecisionFrontierObservation {
  readonly footprintWorld: number;
  readonly surfaceEpsilonWorld: number;
  readonly estimatedArithmeticErrorWorld: number;
  readonly arithmeticErrorBudgetWorld: number;
}

export interface PrecisionFrontierChannelAssessment {
  readonly name: PrecisionFrontierChannelName;
  readonly observedWorld: number;
  readonly budgetWorld: number;
  readonly ratio: number;
  readonly pressured: boolean;
  /** Positive before entry, zero at entry, negative beyond it. */
  readonly headroomStops: number;
  readonly thresholds: PrecisionHysteresisBand;
}

export interface PrecisionFrontierAssessment {
  readonly atFrontier: boolean;
  readonly limitingChannel: PrecisionFrontierChannelName | null;
  readonly minimumHeadroomStops: number;
  readonly footprint: PrecisionFrontierChannelAssessment;
  readonly epsilon: PrecisionFrontierChannelAssessment;
  readonly arithmeticError: PrecisionFrontierChannelAssessment;
}

export const DEFAULT_PRECISION_FRONTIER_THRESHOLDS: PrecisionFrontierThresholds =
  Object.freeze({
    footprint: Object.freeze({ enterRatio: 0.25, exitRatio: 0.125 }),
    epsilon: Object.freeze({ enterRatio: 0.25, exitRatio: 0.125 }),
    arithmeticError: Object.freeze({ enterRatio: 1, exitRatio: 0.5 }),
  });

export const DEFAULT_LOCK_REFERENCE_BIND_ACTION = Object.freeze({
  id: 'precision.lock-reference',
  label: 'Lock exact reference',
  description:
    'Lock the current exact chart focus, then build and validate the next reference domain.',
  defaultBinding: Object.freeze({
    code: 'KeyG',
    key: 'g',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  }),
  activation: 'keydown-edge' as const,
  repeat: 'ignore' as const,
  allowedPhase: 'prompt' as const,
  preventDefault: true,
  targetStops: DEFAULT_MANUAL_REFERENCE_TARGET_STOPS,
  guardBits: DEFAULT_MANUAL_REFERENCE_GUARD_BITS,
});

export type PrecisionFrontierPhase =
  | 'base'
  | 'prompt'
  | 'building'
  | 'validating'
  | 'committed'
  | 'cancelled'
  | 'failed';

interface PrecisionFrontierStateCommon {
  readonly assessment: PrecisionFrontierAssessment;
  readonly thresholds: PrecisionFrontierThresholds;
  readonly sequence: number;
}

export interface PrecisionFrontierBaseState extends PrecisionFrontierStateCommon {
  readonly phase: 'base';
  readonly activeDomainId: null;
  readonly activeAtlasRevision: null;
}

export interface PrecisionFrontierPromptState extends PrecisionFrontierStateCommon {
  readonly phase: 'prompt';
  readonly activeDomainId: string | null;
  readonly activeAtlasRevision: number | null;
}

export interface PrecisionFrontierBuildingState extends PrecisionFrontierStateCommon {
  readonly phase: 'building';
  readonly activeDomainId: string | null;
  readonly activeAtlasRevision: number | null;
  readonly jobId: string;
  readonly target: ReferenceDomainTarget;
}

export interface PrecisionFrontierValidatingState extends PrecisionFrontierStateCommon {
  readonly phase: 'validating';
  readonly activeDomainId: string | null;
  readonly activeAtlasRevision: number | null;
  readonly jobId: string;
  readonly target: ReferenceDomainTarget;
  readonly candidateCacheKey: string;
}

export interface PrecisionFrontierCommittedState extends PrecisionFrontierStateCommon {
  readonly phase: 'committed';
  readonly activeDomainId: string;
  readonly activeAtlasRevision: number;
}

export interface PrecisionFrontierCancelledState extends PrecisionFrontierStateCommon {
  readonly phase: 'cancelled';
  readonly activeDomainId: string | null;
  readonly activeAtlasRevision: number | null;
  readonly cancelledFrom: Extract<PrecisionFrontierPhase, 'prompt' | 'building' | 'validating'>;
  readonly jobId: string | null;
  readonly reason: string;
}

export interface PrecisionFrontierFailedState extends PrecisionFrontierStateCommon {
  readonly phase: 'failed';
  readonly activeDomainId: string | null;
  readonly activeAtlasRevision: number | null;
  readonly failedFrom: Extract<PrecisionFrontierPhase, 'building' | 'validating'>;
  readonly jobId: string;
  readonly message: string;
  readonly recoverable: boolean;
}

export type PrecisionFrontierState =
  | PrecisionFrontierBaseState
  | PrecisionFrontierPromptState
  | PrecisionFrontierBuildingState
  | PrecisionFrontierValidatingState
  | PrecisionFrontierCommittedState
  | PrecisionFrontierCancelledState
  | PrecisionFrontierFailedState;

export type PrecisionFrontierEvent =
  | { readonly type: 'observe'; readonly observation: PrecisionFrontierObservation }
  | {
    readonly type: 'accept-prompt';
    readonly jobId: string;
    readonly target: ReferenceDomainTarget;
  }
  | {
    readonly type: 'build-succeeded';
    readonly jobId: string;
    readonly candidateCacheKey: string;
  }
  | {
    readonly type: 'validation-succeeded';
    readonly jobId: string;
    readonly domainId: string;
    readonly atlasRevision: number;
  }
  | { readonly type: 'cancel'; readonly reason?: string }
  | {
    readonly type: 'fail';
    readonly jobId: string;
    readonly message: string;
    readonly recoverable?: boolean;
  }
  | { readonly type: 'acknowledge' }
  | { readonly type: 'release-reference' };

export interface CreateManualPrecisionTargetOptions
  extends Omit<CreateReferenceDomainTargetOptions, 'targetStops' | 'guardBits'> {
  readonly targetStops?: number;
  readonly guardBits?: number;
}

/** Worker-safe request; AbortSignal is represented by a later cancel message. */
export type ReferenceWorkerOrbitRequest = Omit<ReferenceOrbitRequest, 'signal'>;

export type PrecisionReferenceWorkerRequest =
  | {
    readonly type: 'build-reference';
    readonly jobId: string;
    readonly target: ReferenceDomainTarget;
    readonly orbitRequest: ReferenceWorkerOrbitRequest;
  }
  | { readonly type: 'cancel-reference'; readonly jobId: string };

export type PrecisionReferenceWorkerResponse =
  | { readonly type: 'reference-accepted'; readonly jobId: string }
  | {
    readonly type: 'reference-progress';
    readonly jobId: string;
    readonly completedIterations: number;
    readonly requestedIterations: number;
  }
  | {
    readonly type: 'reference-built';
    readonly jobId: string;
    readonly targetId: string;
    readonly orbit: MandelbrotReferenceOrbit;
  }
  | { readonly type: 'reference-cancelled'; readonly jobId: string }
  | {
    readonly type: 'reference-failed';
    readonly jobId: string;
    readonly message: string;
    readonly recoverable: boolean;
  };

function finitePositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and positive`);
  }
  return value;
}

function finiteNonNegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative`);
  }
  return value;
}

function nonEmpty(value: string, name: string): string {
  const result = value.trim();
  if (result.length === 0) {
    throw new TypeError(`${name} cannot be empty`);
  }
  return result;
}

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

function freezeBand(value: PrecisionHysteresisBand, name: string): PrecisionHysteresisBand {
  const enterRatio = finitePositive(value.enterRatio, `${name}.enterRatio`);
  const exitRatio = finiteNonNegative(value.exitRatio, `${name}.exitRatio`);
  if (exitRatio >= enterRatio) {
    throw new RangeError(`${name}.exitRatio must be smaller than enterRatio`);
  }
  return Object.freeze({ enterRatio, exitRatio });
}

function freezeThresholds(value: PrecisionFrontierThresholds): PrecisionFrontierThresholds {
  return Object.freeze({
    footprint: freezeBand(value.footprint, 'footprint'),
    epsilon: freezeBand(value.epsilon, 'epsilon'),
    arithmeticError: freezeBand(value.arithmeticError, 'arithmeticError'),
  });
}

function channelAssessment(options: {
  readonly name: PrecisionFrontierChannelName;
  readonly observedWorld: number;
  readonly budgetWorld: number;
  readonly thresholds: PrecisionHysteresisBand;
  readonly previouslyPressured: boolean;
}): PrecisionFrontierChannelAssessment {
  const ratio = options.observedWorld / options.budgetWorld;
  const pressured = options.previouslyPressured
    ? ratio > options.thresholds.exitRatio
    : ratio >= options.thresholds.enterRatio;
  const headroomStops = ratio === 0
    ? Number.POSITIVE_INFINITY
    : Math.log2(options.thresholds.enterRatio / ratio);
  return Object.freeze({
    name: options.name,
    observedWorld: options.observedWorld,
    budgetWorld: options.budgetWorld,
    ratio,
    pressured,
    headroomStops,
    thresholds: options.thresholds,
  });
}

/**
 * Assess three independent failure modes. Hysteresis is channel-local: an
 * entered channel remains active until its own exit ratio is crossed.
 */
export function assessPrecisionFrontier(
  observation: PrecisionFrontierObservation,
  thresholds: PrecisionFrontierThresholds = DEFAULT_PRECISION_FRONTIER_THRESHOLDS,
  previous?: PrecisionFrontierAssessment,
): PrecisionFrontierAssessment {
  const frozenThresholds = freezeThresholds(thresholds);
  const footprintWorld = finitePositive(observation.footprintWorld, 'footprintWorld');
  const surfaceEpsilonWorld = finitePositive(
    observation.surfaceEpsilonWorld,
    'surfaceEpsilonWorld',
  );
  const arithmeticError = finiteNonNegative(
    observation.estimatedArithmeticErrorWorld,
    'estimatedArithmeticErrorWorld',
  );
  const arithmeticBudget = finitePositive(
    observation.arithmeticErrorBudgetWorld,
    'arithmeticErrorBudgetWorld',
  );
  const footprint = channelAssessment({
    name: 'footprint',
    observedWorld: arithmeticError,
    budgetWorld: footprintWorld,
    thresholds: frozenThresholds.footprint,
    previouslyPressured: previous?.footprint.pressured ?? false,
  });
  const epsilon = channelAssessment({
    name: 'epsilon',
    observedWorld: arithmeticError,
    budgetWorld: surfaceEpsilonWorld,
    thresholds: frozenThresholds.epsilon,
    previouslyPressured: previous?.epsilon.pressured ?? false,
  });
  const arithmeticErrorAssessment = channelAssessment({
    name: 'arithmetic-error',
    observedWorld: arithmeticError,
    budgetWorld: arithmeticBudget,
    thresholds: frozenThresholds.arithmeticError,
    previouslyPressured: previous?.arithmeticError.pressured ?? false,
  });
  const channels = [footprint, epsilon, arithmeticErrorAssessment];
  const limiting = channels.reduce<PrecisionFrontierChannelAssessment | null>(
    (current, channel) => {
      if (current === null) {
        return channel;
      }
      const severity = channel.ratio / channel.thresholds.enterRatio;
      const currentSeverity = current.ratio / current.thresholds.enterRatio;
      return severity > currentSeverity ? channel : current;
    },
    null,
  );
  const atFrontier = channels.some((channel) => channel.pressured);
  return Object.freeze({
    atFrontier,
    limitingChannel: atFrontier ? limiting?.name ?? null : null,
    minimumHeadroomStops: Math.min(...channels.map((channel) => channel.headroomStops)),
    footprint,
    epsilon,
    arithmeticError: arithmeticErrorAssessment,
  });
}

export function createManualPrecisionTarget(
  options: CreateManualPrecisionTargetOptions,
): ReferenceDomainTarget {
  return createReferenceDomainTarget({
    ...options,
    targetStops: options.targetStops ?? DEFAULT_MANUAL_REFERENCE_TARGET_STOPS,
    guardBits: options.guardBits ?? DEFAULT_MANUAL_REFERENCE_GUARD_BITS,
  });
}

function freezeState<T extends PrecisionFrontierState>(state: T): T {
  return Object.freeze(state);
}

export function createPrecisionFrontierState(
  observation: PrecisionFrontierObservation,
  thresholds: PrecisionFrontierThresholds = DEFAULT_PRECISION_FRONTIER_THRESHOLDS,
): PrecisionFrontierState {
  const frozenThresholds = freezeThresholds(thresholds);
  return freezeState({
    phase: 'base',
    activeDomainId: null,
    activeAtlasRevision: null,
    assessment: assessPrecisionFrontier(observation, frozenThresholds),
    thresholds: frozenThresholds,
    sequence: 0,
  });
}

function stableState(
  state: PrecisionFrontierState,
  assessment: PrecisionFrontierAssessment,
  sequence: number,
): PrecisionFrontierBaseState | PrecisionFrontierCommittedState {
  if (state.activeDomainId !== null && state.activeAtlasRevision !== null) {
    return freezeState({
      phase: 'committed',
      activeDomainId: state.activeDomainId,
      activeAtlasRevision: state.activeAtlasRevision,
      assessment,
      thresholds: state.thresholds,
      sequence,
    });
  }
  return freezeState({
    phase: 'base',
    activeDomainId: null,
    activeAtlasRevision: null,
    assessment,
    thresholds: state.thresholds,
    sequence,
  });
}

function promptState(
  state: PrecisionFrontierState,
  assessment: PrecisionFrontierAssessment,
  sequence: number,
): PrecisionFrontierPromptState {
  return freezeState({
    phase: 'prompt',
    activeDomainId: state.activeDomainId,
    activeAtlasRevision: state.activeAtlasRevision,
    assessment,
    thresholds: state.thresholds,
    sequence,
  });
}

function assertCurrentJob(
  state: PrecisionFrontierBuildingState | PrecisionFrontierValidatingState,
  jobId: string,
): string {
  const canonicalJobId = nonEmpty(jobId, 'jobId');
  if (state.jobId !== canonicalJobId) {
    throw new Error(`Stale precision job ${canonicalJobId}; expected ${state.jobId}.`);
  }
  return canonicalJobId;
}

function illegal(state: PrecisionFrontierState, event: PrecisionFrontierEvent): never {
  throw new Error(`Event ${event.type} is invalid while precision frontier is ${state.phase}.`);
}

/** Strict pure reducer for reference-lock workflow orchestration. */
export function transitionPrecisionFrontier(
  state: PrecisionFrontierState,
  event: PrecisionFrontierEvent,
): PrecisionFrontierState {
  const sequence = state.sequence + 1;
  switch (event.type) {
    case 'observe': {
      const assessment = assessPrecisionFrontier(
        event.observation,
        state.thresholds,
        state.assessment,
      );
      if (state.phase === 'base' || state.phase === 'committed') {
        return assessment.atFrontier
          ? promptState(state, assessment, sequence)
          : stableState(state, assessment, sequence);
      }
      if (state.phase === 'prompt' && !assessment.atFrontier) {
        return stableState(state, assessment, sequence);
      }
      return freezeState({ ...state, assessment, sequence });
    }
    case 'accept-prompt': {
      if (state.phase !== 'prompt') {
        return illegal(state, event);
      }
      const target = createReferenceDomainTarget(event.target);
      if (target.parentDomainId !== state.activeDomainId) {
        throw new Error('The target parent must match the currently committed reference domain.');
      }
      return freezeState({
        phase: 'building',
        activeDomainId: state.activeDomainId,
        activeAtlasRevision: state.activeAtlasRevision,
        assessment: state.assessment,
        thresholds: state.thresholds,
        sequence,
        jobId: nonEmpty(event.jobId, 'jobId'),
        target,
      });
    }
    case 'build-succeeded': {
      if (state.phase !== 'building') {
        return illegal(state, event);
      }
      const jobId = assertCurrentJob(state, event.jobId);
      return freezeState({
        phase: 'validating',
        activeDomainId: state.activeDomainId,
        activeAtlasRevision: state.activeAtlasRevision,
        assessment: state.assessment,
        thresholds: state.thresholds,
        sequence,
        jobId,
        target: state.target,
        candidateCacheKey: nonEmpty(event.candidateCacheKey, 'candidateCacheKey'),
      });
    }
    case 'validation-succeeded': {
      if (state.phase !== 'validating') {
        return illegal(state, event);
      }
      assertCurrentJob(state, event.jobId);
      const domainId = nonEmpty(event.domainId, 'domainId');
      if (domainId !== state.target.id) {
        throw new Error('Validated domain id does not match the locked target.');
      }
      return freezeState({
        phase: 'committed',
        activeDomainId: domainId,
        activeAtlasRevision: nonNegativeInteger(event.atlasRevision, 'atlasRevision'),
        assessment: state.assessment,
        thresholds: state.thresholds,
        sequence,
      });
    }
    case 'cancel': {
      if (
        state.phase !== 'prompt'
        && state.phase !== 'building'
        && state.phase !== 'validating'
      ) {
        return illegal(state, event);
      }
      return freezeState({
        phase: 'cancelled',
        activeDomainId: state.activeDomainId,
        activeAtlasRevision: state.activeAtlasRevision,
        assessment: state.assessment,
        thresholds: state.thresholds,
        sequence,
        cancelledFrom: state.phase,
        jobId: state.phase === 'prompt' ? null : state.jobId,
        reason: event.reason?.trim() || 'cancelled',
      });
    }
    case 'fail': {
      if (state.phase !== 'building' && state.phase !== 'validating') {
        return illegal(state, event);
      }
      const jobId = assertCurrentJob(state, event.jobId);
      return freezeState({
        phase: 'failed',
        activeDomainId: state.activeDomainId,
        activeAtlasRevision: state.activeAtlasRevision,
        assessment: state.assessment,
        thresholds: state.thresholds,
        sequence,
        failedFrom: state.phase,
        jobId,
        message: nonEmpty(event.message, 'failure message'),
        recoverable: event.recoverable ?? true,
      });
    }
    case 'acknowledge': {
      if (state.phase !== 'cancelled' && state.phase !== 'failed') {
        return illegal(state, event);
      }
      return stableState(state, state.assessment, sequence);
    }
    case 'release-reference': {
      if (state.phase === 'building' || state.phase === 'validating') {
        return illegal(state, event);
      }
      return freezeState({
        phase: 'base',
        activeDomainId: null,
        activeAtlasRevision: null,
        assessment: state.assessment,
        thresholds: state.thresholds,
        sequence,
      });
    }
  }
}
