import type { Vec3 } from '../state/types';
import {
  adjustBinaryScale,
  cloneExactVec3,
  exactVec3FromNumber,
  normalizeBinaryScale,
  type BinaryScale,
  type BinaryScaleBounds,
  type ExactVec3,
} from './exact';

export type WheelScaleBehavior = 'shrink-explorer' | 'magnify-focus';

/**
 * Scale state kept outside physical camera pose. `focusScale` is one at
 * `{ octave: 0, fraction: 0 }`; reducing it examines a smaller coordinate
 * chart about `focus`, making its detail larger while pose and FOV stay fixed.
 */
export interface WheelScaleState {
  readonly behavior: WheelScaleBehavior;
  readonly explorerScale: BinaryScale;
  readonly focusScale: BinaryScale;
  readonly focus: ExactVec3 | null;
}

export interface WheelScaleGestureOptions {
  readonly focus?: ExactVec3 | Vec3 | null;
  readonly explorerBounds?: BinaryScaleBounds;
  readonly magnificationBounds?: BinaryScaleBounds;
}

export interface CameraScaleGesture {
  readonly behavior: WheelScaleBehavior;
  /** Negative is an inward wheel gesture; positive is outward. */
  readonly deltaLog2: number;
  readonly focus: Vec3 | null;
  readonly source: 'wheel' | 'gamepad';
}

export const UNIT_BINARY_SCALE: BinaryScale = Object.freeze({ octave: 0, fraction: 0 });

export function createWheelScaleState(
  explorerScale: BinaryScale,
  behavior: WheelScaleBehavior = 'shrink-explorer',
): WheelScaleState {
  return {
    behavior,
    explorerScale: normalizeBinaryScale(explorerScale),
    focusScale: { ...UNIT_BINARY_SCALE },
    focus: null,
  };
}

/**
 * Applies one focus-pinned wheel gesture without changing physical camera pose.
 *
 * In shrink-explorer mode an inward gesture reduces camera/collision/movement
 * scale. In magnify-focus mode the same gesture reduces the scene chart scale;
 * a renderer applies that scale about `focus`, so changing scale has no jump at
 * the focus point.
 */
export function applyWheelScaleGesture(
  state: WheelScaleState,
  deltaLog2: number,
  options: WheelScaleGestureOptions = {},
): WheelScaleState {
  const current = cloneWheelScaleState(state);
  const focus = options.focus === undefined
    ? current.focus
    : normalizeFocus(options.focus);

  if (current.behavior === 'shrink-explorer') {
    return {
      ...current,
      explorerScale: adjustBinaryScale(
        current.explorerScale,
        deltaLog2,
        options.explorerBounds,
      ),
      focus,
    };
  }

  return {
    ...current,
    focusScale: adjustBinaryScale(
      current.focusScale,
      deltaLog2,
      options.magnificationBounds,
    ),
    focus,
  };
}

/** Switching behavior only redirects future gestures and cannot cause a visual jump. */
export function setWheelScaleBehavior(
  state: WheelScaleState,
  behavior: WheelScaleBehavior,
): WheelScaleState {
  return { ...cloneWheelScaleState(state), behavior };
}

export function cloneWheelScaleState(state: WheelScaleState): WheelScaleState {
  return {
    behavior: state.behavior,
    explorerScale: normalizeBinaryScale(state.explorerScale),
    focusScale: normalizeBinaryScale(state.focusScale),
    focus: state.focus === null ? null : cloneExactVec3(state.focus),
  };
}

function normalizeFocus(focus: ExactVec3 | Vec3 | null): ExactVec3 | null {
  if (focus === null) {
    return null;
  }
  const first = focus[0];
  return typeof first === 'number'
    ? exactVec3FromNumber(focus as Vec3)
    : cloneExactVec3(focus as ExactVec3);
}
