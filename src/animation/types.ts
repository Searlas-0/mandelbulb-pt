import type { CameraState } from '../state/types';
import type {
  BinaryScale,
  CameraStateV2,
  ExactVec3,
} from '../camera/exact';
import type { WheelScaleBehavior } from '../camera/scale';

export const CAMERA_PATH_VERSION = 1 as const;
export const CAMERA_PATH_V2_VERSION = 2 as const;
export const CAMERA_PATH_FRAME_RATE = 30;
export const MAX_CAMERA_PATH_DURATION_SECONDS = 60;
export const MAX_CAMERA_PATH_V2_DURATION_SECONDS = MAX_CAMERA_PATH_DURATION_SECONDS;
export const MAX_CAMERA_PATH_SETTLING_SECONDS = 2;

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

export type CameraPathJsonValue =
  | boolean
  | number
  | string
  | null
  | readonly CameraPathJsonValue[]
  | { readonly [key: string]: CameraPathJsonValue };

/** Coordinate chart captured with a path so deep navigation is reproducible. */
export interface CameraPathChartV2 {
  readonly origin: ExactVec3;
  readonly scale: BinaryScale;
  readonly focus?: ExactVec3;
}

export interface CameraPathSceneSnapshotV2 {
  readonly kind: string;
  readonly parameters: { readonly [key: string]: CameraPathJsonValue };
  readonly chart?: CameraPathChartV2;
  readonly wheelBehavior?: WheelScaleBehavior;
}

/** One already-smoothed, collision-corrected pose to render verbatim. */
export interface AppliedCameraFrameV2 {
  readonly frameIndex: number;
  readonly camera: CameraStateV2;
  readonly cut?: boolean;
  readonly settling?: boolean;
}

/**
 * V2 stores applied 30 fps poses rather than raw input/keyframe intent. This
 * makes capture replay independent of event frequency and host frame rate.
 */
export interface CameraPathV2 {
  readonly version: typeof CAMERA_PATH_V2_VERSION;
  readonly frameRate: typeof CAMERA_PATH_FRAME_RATE;
  readonly durationSeconds: number;
  readonly settlingSeconds: number;
  readonly scene: CameraPathSceneSnapshotV2;
  readonly frames: readonly AppliedCameraFrameV2[];
}

export interface AppliedCameraSampleV2 {
  readonly frameIndex: number;
  readonly timeSeconds: number;
  readonly camera: CameraStateV2;
  readonly cut: boolean;
  readonly settling: boolean;
}

export type AnyCameraPath = CameraPathV1 | CameraPathV2;

export class CameraPathValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'CameraPathValidationError';
  }
}
