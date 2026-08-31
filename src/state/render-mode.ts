import { cloneSettings } from './settings';
import type { RendererMode, RenderSettings, RenderStage } from './types';

// Keep the cheap navigator active long enough that brief pauses while steering
// do not enqueue the expensive settled renderer.
export const DEFAULT_SETTLE_DELAY_MS = 650;
export const FLIGHT_HIT_EPSILON = 0.003;
export const RENDER_STAGE_ORDER: readonly RenderStage[] = [
  'navigating',
  'idle-confirming',
  'geometry-refining',
  'transport-refining',
];

export interface RenderModeUpdate {
  mode: RendererMode;
  stage: RenderStage;
  /** True when the stage or refinement epoch changed. */
  changed: boolean;
  stageChanged: boolean;
  modeChanged: boolean;
  resetAccumulation: boolean;
  /** Identifies the geometry pass whose completion may advance transport. */
  refinementEpoch: number;
}

export interface RenderModeControllerOptions {
  settleDelayMs?: number;
  initialMode?: RendererMode;
  /** Takes precedence over `initialMode` when both are supplied. */
  initialStage?: RenderStage;
  now?: () => number;
}

export function rendererModeForStage(stage: RenderStage): RendererMode {
  return stage === 'navigating' || stage === 'idle-confirming'
    ? 'flight'
    : 'converging';
}

export function settingsForMode(
  settings: RenderSettings,
  mode: RendererMode,
): RenderSettings {
  const effective = cloneSettings(settings);

  if (mode === 'flight') {
    effective.maxBounces = 1;
    effective.hitEpsilon = Math.max(effective.hitEpsilon, FLIGHT_HIT_EPSILON);
  }

  return effective;
}

export function settingsForStage(
  settings: RenderSettings,
  stage: RenderStage,
): RenderSettings {
  if (stage === 'navigating' || stage === 'idle-confirming') {
    return settingsForMode(settings, 'flight');
  }

  const effective = cloneSettings(settings);
  if (stage === 'geometry-refining') {
    // Retain settled geometry precision while postponing multi-bounce transport.
    effective.maxBounces = 1;
  }
  return effective;
}

export class RenderModeController {
  readonly settleDelayMs: number;

  private readonly clock: () => number;
  private currentStage: RenderStage;
  private lastInteractionMs = Number.NEGATIVE_INFINITY;
  private currentRefinementEpoch: number;

  constructor(options: RenderModeControllerOptions = {}) {
    this.clock = options.now ?? (() => performance.now());
    const requestedDelay = options.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS;
    this.settleDelayMs = Number.isFinite(requestedDelay)
      ? Math.max(0, requestedDelay)
      : DEFAULT_SETTLE_DELAY_MS;
    this.currentStage = options.initialStage
      ?? initialStageForMode(options.initialMode ?? 'converging');
    this.currentRefinementEpoch = this.currentStage === 'geometry-refining' ? 1 : 0;
  }

  get mode(): RendererMode {
    return rendererModeForStage(this.currentStage);
  }

  get stage(): RenderStage {
    return this.currentStage;
  }

  get refinementEpoch(): number {
    return this.currentRefinementEpoch;
  }

  markInteraction(atMs = this.clock()): RenderModeUpdate {
    this.lastInteractionMs = Number.isFinite(atMs) ? atMs : this.clock();
    return this.transitionTo('navigating');
  }

  update(atMs = this.clock()): RenderModeUpdate {
    if (
      (this.currentStage !== 'navigating' && this.currentStage !== 'idle-confirming')
      || !Number.isFinite(atMs)
    ) {
      return this.unchanged();
    }

    const idleMilliseconds = atMs - this.lastInteractionMs;
    if (idleMilliseconds >= this.settleDelayMs) {
      return this.beginGeometryRefinement();
    }
    if (this.currentStage === 'navigating' && idleMilliseconds > 0) {
      return this.transitionTo('idle-confirming', false);
    }

    return this.unchanged();
  }

  /**
   * Starts (or restarts) the settled geometry pass and returns its epoch token.
   * Completion should call `markGeometryRefined(update.refinementEpoch)` so a
   * stale asynchronous build cannot advance a newer camera chart.
   */
  beginGeometryRefinement(): RenderModeUpdate {
    const previousStage = this.currentStage;
    const previousMode = this.mode;
    this.currentStage = 'geometry-refining';
    this.currentRefinementEpoch += 1;
    const stageChanged = previousStage !== this.currentStage;
    return this.snapshot({
      changed: true,
      stageChanged,
      modeChanged: previousMode !== this.mode,
      resetAccumulation: true,
    });
  }

  /** Advances only the current geometry epoch; stale completions are ignored. */
  markGeometryRefined(
    refinementEpoch = this.currentRefinementEpoch,
  ): RenderModeUpdate {
    if (
      this.currentStage !== 'geometry-refining'
      || refinementEpoch !== this.currentRefinementEpoch
    ) {
      return this.unchanged();
    }
    return this.transitionTo('transport-refining', true);
  }

  forceTransportRefining(): RenderModeUpdate {
    this.lastInteractionMs = Number.NEGATIVE_INFINITY;
    return this.transitionTo(
      'transport-refining',
      this.currentStage !== 'transport-refining',
    );
  }

  /** Compatibility alias for callers that previously had only two modes. */
  forceConverging(): RenderModeUpdate {
    return this.forceTransportRefining();
  }

  private transitionTo(
    stage: RenderStage,
    resetAccumulation?: boolean,
  ): RenderModeUpdate {
    const previousMode = this.mode;
    const stageChanged = this.currentStage !== stage;
    this.currentStage = stage;
    const modeChanged = previousMode !== this.mode;
    return this.snapshot({
      changed: stageChanged,
      stageChanged,
      modeChanged,
      resetAccumulation: resetAccumulation ?? modeChanged,
    });
  }

  private unchanged(): RenderModeUpdate {
    return this.snapshot({
      changed: false,
      stageChanged: false,
      modeChanged: false,
      resetAccumulation: false,
    });
  }

  private snapshot(
    update: Pick<
      RenderModeUpdate,
      'changed' | 'stageChanged' | 'modeChanged' | 'resetAccumulation'
    >,
  ): RenderModeUpdate {
    return {
      mode: this.mode,
      stage: this.currentStage,
      refinementEpoch: this.currentRefinementEpoch,
      ...update,
    };
  }
}

function initialStageForMode(mode: RendererMode): RenderStage {
  return mode === 'flight' ? 'navigating' : 'geometry-refining';
}
