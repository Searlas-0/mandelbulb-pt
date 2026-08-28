import type { Vec3 } from '../state/types';
import { createCameraPathV1 } from './path';
import {
  CAMERA_PATH_FRAME_RATE,
  CameraPathValidationError,
  type CameraPathKeyframeV1,
  type CameraPathV1,
  type CanonicalCameraState,
} from './types';

export const MAX_PROCEDURAL_SHOT_DURATION_SECONDS = 12;

export interface ZoomShotOptions {
  readonly camera: CanonicalCameraState;
  readonly durationSeconds: number;
  /** Final base-two logarithm of the camera-to-pivot distance. */
  readonly endLog2Distance: number;
}

export interface OrbitShotOptions {
  readonly camera: CanonicalCameraState;
  readonly durationSeconds: number;
  /** Signed change around the world Z axis. */
  readonly yawDegrees: number;
  /** Signed change in elevation, clamped away from the poles. */
  readonly pitchDegrees?: number;
}

export interface PanShotOptions {
  readonly camera: CanonicalCameraState;
  readonly durationSeconds: number;
  /** World-space translation applied to the canonical orbit pivot. */
  readonly offset: Vec3;
}

export function createZoomShot(options: ZoomShotOptions): CameraPathV1 {
  validateShotDuration(options.durationSeconds);
  if (!Number.isFinite(options.endLog2Distance)) {
    throw new CameraPathValidationError('Zoom endLog2Distance must be finite.');
  }

  return createProceduralPath(options.durationSeconds, minimumJerk, (amount) => {
    return {
      ...options.camera,
      pivot: [...options.camera.pivot],
      log2Distance: interpolate(options.camera.log2Distance, options.endLog2Distance, amount),
    };
  });
}

export function createOrbitShot(options: OrbitShotOptions): CameraPathV1 {
  validateShotDuration(options.durationSeconds);
  if (!Number.isFinite(options.yawDegrees) || !Number.isFinite(options.pitchDegrees ?? 0)) {
    throw new CameraPathValidationError('Orbit angles must be finite.');
  }

  const pitchChange = options.pitchDegrees ?? 0;

  return createProceduralPath(options.durationSeconds, linear, (amount) => {
    return {
      ...options.camera,
      pivot: [...options.camera.pivot],
      yawDegrees: options.camera.yawDegrees + options.yawDegrees * amount,
      pitchDegrees: clamp(options.camera.pitchDegrees + pitchChange * amount, -89.999, 89.999),
    };
  });
}

export function createPanShot(options: PanShotOptions): CameraPathV1 {
  validateShotDuration(options.durationSeconds);
  if (!options.offset.every(Number.isFinite)) {
    throw new CameraPathValidationError('Pan offset must be finite.');
  }

  return createProceduralPath(options.durationSeconds, minimumJerk, (amount) => {
    const translation = scale(options.offset, amount);
    return {
      ...options.camera,
      pivot: add(options.camera.pivot, translation),
    };
  });
}

function createProceduralPath(
  durationSeconds: number,
  motionLaw: (amount: number) => number,
  cameraAtAmount: (amount: number) => CanonicalCameraState,
): CameraPathV1 {
  const intervalCount = Math.max(1, Math.ceil(durationSeconds * CAMERA_PATH_FRAME_RATE));
  const keyframes: CameraPathKeyframeV1[] = [];

  for (let index = 0; index <= intervalCount; index += 1) {
    const isLast = index === intervalCount;
    const timeSeconds = isLast ? durationSeconds : index / CAMERA_PATH_FRAME_RATE;
    const linearAmount = timeSeconds / durationSeconds;
    keyframes.push({
      timeSeconds,
      camera: cameraAtAmount(motionLaw(linearAmount)),
    });
  }

  return createCameraPathV1(keyframes, durationSeconds);
}

function validateShotDuration(durationSeconds: number): void {
  if (
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0 ||
    durationSeconds > MAX_PROCEDURAL_SHOT_DURATION_SECONDS
  ) {
    throw new CameraPathValidationError(
      `Shot duration must be greater than zero and at most ${MAX_PROCEDURAL_SHOT_DURATION_SECONDS} seconds.`,
    );
  }
}

/** Quintic minimum-jerk timing: zero velocity and acceleration at both endpoints. */
function minimumJerk(value: number): number {
  const amount = clamp(value, 0, 1);
  const squared = amount * amount;
  const cubed = squared * amount;
  return 10 * cubed - 15 * cubed * amount + 6 * cubed * squared;
}

function linear(value: number): number {
  return clamp(value, 0, 1);
}

function interpolate(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

function add(first: Vec3, second: Vec3): Vec3 {
  return [first[0] + second[0], first[1] + second[1], first[2] + second[2]];
}

function scale(vector: Vec3, factor: number): Vec3 {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor];
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
