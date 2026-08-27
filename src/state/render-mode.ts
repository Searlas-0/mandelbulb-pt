import { cloneSettings } from './settings';
import type { RendererMode, RenderSettings } from './types';

export const DEFAULT_SETTLE_DELAY_MS = 150;
export const FLIGHT_HIT_EPSILON = 0.003;

export interface RenderModeUpdate {
  mode: RendererMode;
  changed: boolean;
  resetAccumulation: boolean;
}

export interface RenderModeControllerOptions {
  settleDelayMs?: number;
  initialMode?: RendererMode;
  now?: () => number;
}

export function settingsForMode(
  settings: RenderSettings,
  mode: RendererMode,
): RenderSettings {
  const effective = cloneSettings(settings);

  if (mode === 'flight') {
    effective.maxBounces = 1;
    effective.hitEpsilon = Math.max(effective.hitEpsilon, FLIGHT_HIT_EPSILON);
    effective.aperture = 0;
  }

  return effective;
}

export class RenderModeController {
  readonly settleDelayMs: number;

  private readonly clock: () => number;
  private currentMode: RendererMode;
  private lastInteractionMs = Number.NEGATIVE_INFINITY;

  constructor(options: RenderModeControllerOptions = {}) {
    this.settleDelayMs = Math.max(0, options.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS);
    this.currentMode = options.initialMode ?? 'converging';
    this.clock = options.now ?? (() => performance.now());
  }

  get mode(): RendererMode {
    return this.currentMode;
  }

  markInteraction(atMs = this.clock()): RenderModeUpdate {
    this.lastInteractionMs = Number.isFinite(atMs) ? atMs : this.clock();
    const changed = this.currentMode !== 'flight';
    this.currentMode = 'flight';

    return {
      mode: this.currentMode,
      changed,
      resetAccumulation: changed,
    };
  }

  update(atMs = this.clock()): RenderModeUpdate {
    const canSettle =
      this.currentMode === 'flight' &&
      Number.isFinite(atMs) &&
      atMs - this.lastInteractionMs >= this.settleDelayMs;

    if (canSettle) {
      this.currentMode = 'converging';
      return {
        mode: this.currentMode,
        changed: true,
        resetAccumulation: true,
      };
    }

    return {
      mode: this.currentMode,
      changed: false,
      resetAccumulation: false,
    };
  }

  forceConverging(): RenderModeUpdate {
    const changed = this.currentMode !== 'converging';
    this.currentMode = 'converging';
    this.lastInteractionMs = Number.NEGATIVE_INFINITY;

    return {
      mode: this.currentMode,
      changed,
      resetAccumulation: changed,
    };
  }
}
