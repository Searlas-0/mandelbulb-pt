import type { CameraState } from '../state/types';

export const CAMERA_PATH_VERSION = 1 as const;
export const CAMERA_PATH_FRAME_RATE = 30;
export const MAX_CAMERA_PATH_DURATION_SECONDS = 30;

/** The camera representation shared with the interactive application. */
export type CanonicalCameraState = CameraState;

export interface CameraPathKeyframeV1 {
  readonly timeSeconds: number;
  readonly camera: CanonicalCameraState;
  /**
   * A cut changes to this camera at `timeSeconds`. The preceding camera is held
   * until that instant instead of being interpolated toward this keyframe.
   */
  readonly cut?: boolean;
}

export interface CameraPathV1 {
  readonly version: typeof CAMERA_PATH_VERSION;
  readonly durationSeconds: number;
  readonly keyframes: readonly CameraPathKeyframeV1[];
}

export interface ResampledCameraFrame {
  readonly frameIndex: number;
  readonly timeSeconds: number;
  readonly camera: CanonicalCameraState;
  /** True when at least one cut takes effect on this output frame. */
  readonly cut: boolean;
}

export class CameraPathValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'CameraPathValidationError';
  }
}
