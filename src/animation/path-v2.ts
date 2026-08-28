import {
  cameraV2ToLegacy,
  cloneCameraStateV2,
  cloneExactVec3,
  legacyCameraToV2,
  normalizeBinaryScale,
  type CameraStateV2,
} from '../camera/exact';
import { createCameraPathV1, resampleCameraPath } from './path';
import {
  CAMERA_PATH_FRAME_RATE,
  CAMERA_PATH_V2_VERSION,
  CameraPathValidationError,
  MAX_CAMERA_PATH_SETTLING_SECONDS,
  MAX_CAMERA_PATH_V2_DURATION_SECONDS,
  type AppliedCameraFrameV2,
  type AppliedCameraSampleV2,
  type AnyCameraPath,
  type CameraPathJsonValue,
  type CameraPathSceneSnapshotV2,
  type CameraPathV1,
  type CameraPathV2,
} from './types';

export const DEFAULT_CAMERA_PATH_SCENE_V2: CameraPathSceneSnapshotV2 = Object.freeze({
  kind: 'mandelbulb',
  parameters: Object.freeze({}),
});

export interface CreateCameraPathV2Options {
  readonly scene?: CameraPathSceneSnapshotV2;
  readonly durationSeconds?: number;
}

export interface RecordAppliedPoseOptions {
  readonly cut?: boolean;
}

const TIME_EPSILON = 1e-9;
const MAX_V2_FRAME_COUNT = MAX_CAMERA_PATH_V2_DURATION_SECONDS * CAMERA_PATH_FRAME_RATE;
const MAX_SETTLING_FRAME_COUNT = MAX_CAMERA_PATH_SETTLING_SECONDS * CAMERA_PATH_FRAME_RATE;

export function createCameraPathV2(
  frames: readonly AppliedCameraFrameV2[],
  options: CreateCameraPathV2Options = {},
): CameraPathV2 {
  if (frames.length === 0) {
    throw new CameraPathValidationError('A V2 camera path requires at least one applied frame.');
  }
  if (frames.length > MAX_V2_FRAME_COUNT) {
    throw new CameraPathValidationError(
      `A V2 camera path cannot exceed ${MAX_CAMERA_PATH_V2_DURATION_SECONDS} seconds.`,
    );
  }

  let settlingStarted = false;
  let settlingFrameCount = 0;
  const normalized = frames.map((frame, index): AppliedCameraFrameV2 => {
    if (frame.frameIndex !== index) {
      throw new CameraPathValidationError('V2 applied frame indices must be contiguous from zero.');
    }
    if (frame.settling) {
      settlingStarted = true;
      settlingFrameCount += 1;
    } else if (settlingStarted) {
      throw new CameraPathValidationError('Settling frames must form a suffix of the V2 path.');
    }
    return {
      frameIndex: index,
      camera: cloneCameraStateV2(frame.camera),
      ...(frame.cut ? { cut: true } : {}),
      ...(frame.settling ? { settling: true } : {}),
    };
  });

  if (settlingFrameCount > MAX_SETTLING_FRAME_COUNT) {
    throw new CameraPathValidationError(
      `A V2 camera path settling tail cannot exceed ${MAX_CAMERA_PATH_SETTLING_SECONDS} seconds.`,
    );
  }

  const defaultDuration = frames.length / CAMERA_PATH_FRAME_RATE;
  const durationSeconds = options.durationSeconds ?? defaultDuration;
  const minimumDuration = (frames.length - 1) / CAMERA_PATH_FRAME_RATE;
  if (
    !Number.isFinite(durationSeconds)
    || durationSeconds < minimumDuration - TIME_EPSILON
    || durationSeconds > defaultDuration + TIME_EPSILON
    || durationSeconds > MAX_CAMERA_PATH_V2_DURATION_SECONDS
  ) {
    throw new CameraPathValidationError(
      'V2 duration must cover its final frame without exceeding one frame interval or 60 seconds.',
    );
  }

  return {
    version: CAMERA_PATH_V2_VERSION,
    frameRate: CAMERA_PATH_FRAME_RATE,
    durationSeconds: Math.max(0, durationSeconds),
    settlingSeconds: settlingFrameCount / CAMERA_PATH_FRAME_RATE,
    scene: cloneSceneSnapshot(options.scene ?? DEFAULT_CAMERA_PATH_SCENE_V2),
    frames: normalized,
  };
}

export function sampleCameraPathV2(
  path: CameraPathV2,
  requestedTimeSeconds: number,
): AppliedCameraSampleV2 {
  const normalized = validateCameraPathV2(path);
  const safeTime = Number.isFinite(requestedTimeSeconds)
    ? Math.min(normalized.durationSeconds, Math.max(0, requestedTimeSeconds))
    : 0;
  const index = Math.min(
    normalized.frames.length - 1,
    Math.max(0, Math.floor(safeTime * CAMERA_PATH_FRAME_RATE + TIME_EPSILON)),
  );
  const frame = normalized.frames[index];
  if (!frame) {
    throw new CameraPathValidationError('A V2 camera path requires at least one applied frame.');
  }
  return {
    frameIndex: frame.frameIndex,
    timeSeconds: frame.frameIndex / CAMERA_PATH_FRAME_RATE,
    camera: cloneCameraStateV2(frame.camera),
    cut: frame.cut === true,
    settling: frame.settling === true,
  };
}

export function appliedCameraSamplesV2(path: CameraPathV2): readonly AppliedCameraSampleV2[] {
  const normalized = validateCameraPathV2(path);
  return normalized.frames.map((frame) => ({
    frameIndex: frame.frameIndex,
    timeSeconds: frame.frameIndex / CAMERA_PATH_FRAME_RATE,
    camera: cloneCameraStateV2(frame.camera),
    cut: frame.cut === true,
    settling: frame.settling === true,
  }));
}

export function validateCameraPathV2(path: CameraPathV2): CameraPathV2 {
  if (path.version !== CAMERA_PATH_V2_VERSION || path.frameRate !== CAMERA_PATH_FRAME_RATE) {
    throw new CameraPathValidationError('Unsupported V2 camera path version or frame rate.');
  }
  const normalized = createCameraPathV2(path.frames, {
    durationSeconds: path.durationSeconds,
    scene: path.scene,
  });
  if (Math.abs(path.settlingSeconds - normalized.settlingSeconds) > TIME_EPSILON) {
    throw new CameraPathValidationError('V2 settlingSeconds does not match its applied frames.');
  }
  return normalized;
}

/** Converts legacy orbit keyframes to fixed-rate direct poses. */
export function migrateCameraPathV1ToV2(
  path: CameraPathV1,
  scene: CameraPathSceneSnapshotV2 = DEFAULT_CAMERA_PATH_SCENE_V2,
): CameraPathV2 {
  const legacy = createCameraPathV1(path.keyframes, path.durationSeconds);
  const samples = resampleCameraPath(legacy, CAMERA_PATH_FRAME_RATE);
  const frames = samples.map((sample): AppliedCameraFrameV2 => ({
    frameIndex: sample.frameIndex,
    camera: legacyCameraToV2(sample.camera),
    ...(sample.cut ? { cut: true } : {}),
  }));
  return createCameraPathV2(frames, {
    scene,
    durationSeconds: legacy.durationSeconds,
  });
}

/** Normalizes V2 input or upgrades V1 input through the compatibility migration. */
export function upgradeCameraPathToV2(
  path: AnyCameraPath,
  legacyScene: CameraPathSceneSnapshotV2 = DEFAULT_CAMERA_PATH_SCENE_V2,
): CameraPathV2 {
  return path.version === CAMERA_PATH_V2_VERSION
    ? validateCameraPathV2(path)
    : migrateCameraPathV1ToV2(path, legacyScene);
}

/** Lossy adapter for old offline consumers while the renderer migrates to V2. */
export function cameraPathV2ToV1(path: CameraPathV2): CameraPathV1 {
  const normalized = validateCameraPathV2(path);
  return createCameraPathV1(
    normalized.frames.map((frame) => ({
      timeSeconds: frame.frameIndex / CAMERA_PATH_FRAME_RATE,
      camera: cameraV2ToLegacy(frame.camera),
      ...(frame.cut ? { cut: true } : {}),
    })),
    normalized.durationSeconds,
  );
}

export class AppliedCameraPathRecorderV2 {
  private readonly frames: AppliedCameraFrameV2[];
  private readonly scene: CameraPathSceneSnapshotV2;
  private paused = false;
  private settling = false;
  private settlingFrameCount = 0;

  public constructor(
    initialAppliedCamera: CameraStateV2,
    scene: CameraPathSceneSnapshotV2 = DEFAULT_CAMERA_PATH_SCENE_V2,
  ) {
    this.frames = [{ frameIndex: 0, camera: cloneCameraStateV2(initialAppliedCamera) }];
    this.scene = cloneSceneSnapshot(scene);
  }

  public get frameCount(): number {
    return this.frames.length;
  }

  public get durationSeconds(): number {
    return this.frames.length / CAMERA_PATH_FRAME_RATE;
  }

  public get isPaused(): boolean {
    return this.paused;
  }

  public get isSettling(): boolean {
    return this.settling;
  }

  public get isFull(): boolean {
    return this.frames.length >= MAX_V2_FRAME_COUNT;
  }

  public get settlingComplete(): boolean {
    return this.settlingFrameCount >= MAX_SETTLING_FRAME_COUNT || this.isFull;
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    if (!this.settling) {
      this.paused = false;
    }
  }

  /** Marks subsequent poses as the coast/settle tail, capped at two seconds. */
  public beginSettling(): void {
    this.settling = true;
    this.paused = false;
  }

  /**
   * Records the already-applied pose for the next 30 fps frame. Returns false
   * while paused or after the total/tail cap, allowing a fixed-step loop to stop.
   */
  public recordAppliedPose(
    camera: CameraStateV2,
    options: RecordAppliedPoseOptions = {},
  ): boolean {
    if (this.paused || this.isFull || (this.settling && this.settlingComplete)) {
      return false;
    }
    const frame: AppliedCameraFrameV2 = {
      frameIndex: this.frames.length,
      camera: cloneCameraStateV2(camera),
      ...(options.cut ? { cut: true } : {}),
      ...(this.settling ? { settling: true } : {}),
    };
    this.frames.push(frame);
    if (this.settling) {
      this.settlingFrameCount += 1;
    }
    return true;
  }

  public finish(): CameraPathV2 {
    return createCameraPathV2(this.frames, { scene: this.scene });
  }
}

function cloneSceneSnapshot(scene: CameraPathSceneSnapshotV2): CameraPathSceneSnapshotV2 {
  if (typeof scene.kind !== 'string' || scene.kind.trim().length === 0) {
    throw new CameraPathValidationError('A V2 scene snapshot requires a non-empty kind.');
  }
  const parameters = cloneJsonObject(scene.parameters);
  const chart = scene.chart === undefined
    ? undefined
    : {
        origin: cloneExactVec3(scene.chart.origin),
        scale: normalizeBinaryScale(scene.chart.scale),
        ...(scene.chart.focus === undefined
          ? {}
          : { focus: cloneExactVec3(scene.chart.focus) }),
      };
  if (
    scene.wheelBehavior !== undefined
    && scene.wheelBehavior !== 'shrink-explorer'
    && scene.wheelBehavior !== 'magnify-focus'
  ) {
    throw new CameraPathValidationError('A V2 scene snapshot has an invalid wheel behavior.');
  }
  return {
    kind: scene.kind,
    parameters,
    ...(chart === undefined ? {} : { chart }),
    ...(scene.wheelBehavior === undefined ? {} : { wheelBehavior: scene.wheelBehavior }),
  };
}

function cloneJsonObject(
  value: { readonly [key: string]: CameraPathJsonValue },
): { readonly [key: string]: CameraPathJsonValue } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CameraPathValidationError('V2 scene parameters must be a JSON object.');
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, cloneJsonValue(item)]),
  );
}

function cloneJsonValue(value: CameraPathJsonValue): CameraPathJsonValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new CameraPathValidationError('V2 scene parameters cannot contain non-finite numbers.');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }
  if (typeof value === 'object') {
    return cloneJsonObject(value as { readonly [key: string]: CameraPathJsonValue });
  }
  throw new CameraPathValidationError('V2 scene parameters must contain JSON values only.');
}
