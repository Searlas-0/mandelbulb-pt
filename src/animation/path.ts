import type { Vec3 } from '../state/types';
import {
  CAMERA_PATH_FRAME_RATE,
  CAMERA_PATH_VERSION,
  CameraPathValidationError,
  MAX_CAMERA_PATH_DURATION_SECONDS,
  type CameraPathKeyframeV1,
  type CameraPathV1,
  type CanonicalCameraState,
  type ResampledCameraFrame,
} from './types';

const TIME_EPSILON = 1e-9;

export function cloneCanonicalCamera(camera: CanonicalCameraState): CanonicalCameraState {
  return {
    pivot: [...camera.pivot],
    yawDegrees: camera.yawDegrees,
    pitchDegrees: camera.pitchDegrees,
    log2Distance: camera.log2Distance,
    movementRate: camera.movementRate,
  };
}

export function validateCanonicalCamera(camera: CanonicalCameraState): void {
  const components = [
    ...camera.pivot,
    camera.yawDegrees,
    camera.pitchDegrees,
    camera.log2Distance,
    camera.movementRate,
  ];
  if (!components.every(Number.isFinite)) {
    throw new CameraPathValidationError('Camera values must all be finite.');
  }
  if (camera.movementRate <= 0) {
    throw new CameraPathValidationError('Camera movementRate must be greater than zero.');
  }
}

export function createCameraPathV1(
  keyframes: readonly CameraPathKeyframeV1[],
  durationSeconds = keyframes.at(-1)?.timeSeconds ?? 0,
): CameraPathV1 {
  if (keyframes.length === 0) {
    throw new CameraPathValidationError('A camera path requires at least one keyframe.');
  }
  validateDuration(durationSeconds);

  const normalized: CameraPathKeyframeV1[] = [];
  let previousTime = Number.NEGATIVE_INFINITY;

  for (const [index, keyframe] of keyframes.entries()) {
    const time = keyframe.timeSeconds;
    if (!Number.isFinite(time) || time < 0) {
      throw new CameraPathValidationError(`Keyframe ${index} has an invalid time.`);
    }
    if (index === 0 && Math.abs(time) > TIME_EPSILON) {
      throw new CameraPathValidationError('The first keyframe must start at zero seconds.');
    }
    if (time <= previousTime) {
      throw new CameraPathValidationError('Keyframe times must be strictly increasing.');
    }
    if (time > durationSeconds + TIME_EPSILON) {
      throw new CameraPathValidationError('A keyframe cannot occur after the path duration.');
    }

    validateCanonicalCamera(keyframe.camera);
    normalized.push({
      timeSeconds: index === 0 ? 0 : time,
      camera: cloneCanonicalCamera(keyframe.camera),
      ...(keyframe.cut ? { cut: true } : {}),
    });
    previousTime = time;
  }

  return {
    version: CAMERA_PATH_VERSION,
    durationSeconds,
    keyframes: normalized,
  };
}

export function sampleCameraPath(
  path: CameraPathV1,
  requestedTimeSeconds: number,
): CanonicalCameraState {
  assertPathVersion(path);
  const time = clampFinite(requestedTimeSeconds, 0, path.durationSeconds);
  const keyframes = path.keyframes;
  const first = keyframes[0];
  if (!first) {
    throw new CameraPathValidationError('A camera path requires at least one keyframe.');
  }

  let lowerIndex = 0;
  let upperIndex = keyframes.length;
  while (lowerIndex + 1 < upperIndex) {
    const middle = Math.floor((lowerIndex + upperIndex) / 2);
    const keyframe = keyframes[middle];
    if (keyframe && keyframe.timeSeconds <= time + TIME_EPSILON) {
      lowerIndex = middle;
    } else {
      upperIndex = middle;
    }
  }

  const previous = keyframes[lowerIndex] ?? first;
  const next = keyframes[lowerIndex + 1];
  if (!next || next.cut) {
    return cloneCanonicalCamera(previous.camera);
  }

  const interval = next.timeSeconds - previous.timeSeconds;
  const amount = interval <= TIME_EPSILON ? 1 : clampFinite((time - previous.timeSeconds) / interval, 0, 1);
  return interpolateCamera(previous.camera, next.camera, amount);
}

export function resampleCameraPath(
  path: CameraPathV1,
  frameRate = CAMERA_PATH_FRAME_RATE,
): readonly ResampledCameraFrame[] {
  assertPathVersion(path);
  if (!Number.isInteger(frameRate) || frameRate <= 0) {
    throw new CameraPathValidationError('Frame rate must be a positive integer.');
  }

  const frameCount = path.durationSeconds === 0
    ? 1
    : Math.max(1, Math.ceil(path.durationSeconds * frameRate - TIME_EPSILON));
  const frames: ResampledCameraFrame[] = [];
  let previousTime = Number.NEGATIVE_INFINITY;

  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    const timeSeconds = frameIndex / frameRate;
    const cut = path.keyframes.some(
      (keyframe) =>
        keyframe.cut === true &&
        keyframe.timeSeconds > previousTime + TIME_EPSILON &&
        keyframe.timeSeconds <= timeSeconds + TIME_EPSILON,
    );
    frames.push({
      frameIndex,
      timeSeconds,
      camera: sampleCameraPath(path, timeSeconds),
      cut,
    });
    previousTime = timeSeconds;
  }

  return frames;
}

export class CameraPathRecorder {
  private readonly recordedKeyframes: CameraPathKeyframeV1[];

  public constructor(initialCamera: CanonicalCameraState) {
    validateCanonicalCamera(initialCamera);
    this.recordedKeyframes = [{ timeSeconds: 0, camera: cloneCanonicalCamera(initialCamera) }];
  }

  public record(
    timeSeconds: number,
    camera: CanonicalCameraState,
    options: { readonly cut?: boolean } = {},
  ): this {
    validateCanonicalCamera(camera);
    validateDuration(timeSeconds);
    const lastTime = this.recordedKeyframes.at(-1)?.timeSeconds ?? 0;
    if (timeSeconds <= lastTime) {
      throw new CameraPathValidationError('Recorded camera times must be strictly increasing.');
    }
    this.recordedKeyframes.push({
      timeSeconds,
      camera: cloneCanonicalCamera(camera),
      ...(options.cut ? { cut: true } : {}),
    });
    return this;
  }

  public cut(timeSeconds: number, camera: CanonicalCameraState): this {
    return this.record(timeSeconds, camera, { cut: true });
  }

  public finish(durationSeconds = this.recordedKeyframes.at(-1)?.timeSeconds ?? 0): CameraPathV1 {
    return createCameraPathV1(this.recordedKeyframes, durationSeconds);
  }
}

function interpolateCamera(
  from: CanonicalCameraState,
  to: CanonicalCameraState,
  amount: number,
): CanonicalCameraState {
  return {
    pivot: interpolateVector(from.pivot, to.pivot, amount),
    yawDegrees: from.yawDegrees + shortestAngleDelta(from.yawDegrees, to.yawDegrees) * amount,
    pitchDegrees: interpolate(from.pitchDegrees, to.pitchDegrees, amount),
    log2Distance: interpolate(from.log2Distance, to.log2Distance, amount),
    movementRate: interpolate(from.movementRate, to.movementRate, amount),
  };
}

function interpolateVector(from: Vec3, to: Vec3, amount: number): Vec3 {
  return [
    interpolate(from[0], to[0], amount),
    interpolate(from[1], to[1], amount),
    interpolate(from[2], to[2], amount),
  ];
}

function interpolate(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

function shortestAngleDelta(fromDegrees: number, toDegrees: number): number {
  return ((toDegrees - fromDegrees + 540) % 360) - 180;
}

function clampFinite(value: number, minimum: number, maximum: number): number {
  const finite = Number.isFinite(value) ? value : minimum;
  return Math.min(maximum, Math.max(minimum, finite));
}

function validateDuration(durationSeconds: number): void {
  if (
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0 ||
    durationSeconds > MAX_CAMERA_PATH_DURATION_SECONDS
  ) {
    throw new CameraPathValidationError(
      `Camera path duration must be between 0 and ${MAX_CAMERA_PATH_DURATION_SECONDS} seconds.`,
    );
  }
}

function assertPathVersion(path: CameraPathV1): void {
  if (path.version !== CAMERA_PATH_VERSION) {
    throw new CameraPathValidationError(`Unsupported camera path version: ${String(path.version)}.`);
  }
}
