import {
  addDyadic,
  adjustBinaryScale,
  cameraBasisFromQuaternion,
  cloneCameraStateV2,
  normalizeQuaternion,
  numberToDyadic,
  type BinaryScale,
  type CameraStateV2,
  type DyadicJSON,
  type Quaternion,
} from '../camera/exact';
import { lengthVec3, scaleVec3, type CameraMovement } from '../camera/math';

export const CINEMATIC_FIXED_STEP_HZ = 120;
export const CINEMATIC_CAPTURE_FRAME_RATE = 30;
export const CINEMATIC_STEPS_PER_CAPTURE_FRAME =
  CINEMATIC_FIXED_STEP_HZ / CINEMATIC_CAPTURE_FRAME_RATE;

export interface CinematicControlInput extends CameraMovement {
  /** Normalized signed yaw-rate request. */
  readonly yaw: number;
  /** Normalized signed pitch-rate request. */
  readonly pitch: number;
  /** Normalized signed explorer-scale-rate request. */
  readonly scale: number;
}

export type CinematicSmoothingState = CinematicControlInput;

export interface CinematicSmoothingProfile {
  /** Time constant while the operator is actively changing a channel. */
  readonly responseSeconds: number;
  /** Longer release constant that creates the drone-like coast. */
  readonly coastSeconds: number;
  readonly settleEpsilon: number;
}

export interface CinematicMotionConfiguration {
  /** One UI master-speed multiplier for translation, rotation, and scale. */
  readonly masterSpeed: number;
  readonly maximumYawDegreesPerSecond?: number;
  readonly maximumPitchDegreesPerSecond?: number;
  readonly maximumScaleOctavesPerSecond?: number;
}

export interface CinematicSimulationState {
  readonly camera: CameraStateV2;
  readonly smoothing: CinematicSmoothingState;
  readonly accumulatorSeconds: number;
  readonly fixedStepIndex: number;
}

export interface CinematicAppliedStep {
  readonly fixedStepIndex: number;
  readonly camera: CameraStateV2;
  /** True every fourth 120 Hz step, giving an exact 30 fps recording cadence. */
  readonly captureFrame: boolean;
}

export interface CinematicAdvanceResult {
  readonly state: CinematicSimulationState;
  readonly steps: readonly CinematicAppliedStep[];
}

export const DRONE_SMOOTH_PROFILE: CinematicSmoothingProfile = Object.freeze({
  responseSeconds: 0.4,
  coastSeconds: 0.8,
  settleEpsilon: 1e-4,
});

export const RESTING_CINEMATIC_INPUT: CinematicControlInput = Object.freeze({
  right: 0,
  forward: 0,
  up: 0,
  yaw: 0,
  pitch: 0,
  scale: 0,
});

const FIXED_STEP_SECONDS = 1 / CINEMATIC_FIXED_STEP_HZ;
const MAX_FIXED_STEPS_PER_ADVANCE = CINEMATIC_FIXED_STEP_HZ * 2;
const DEGREES_TO_RADIANS = Math.PI / 180;

export function createCinematicSimulationState(camera: CameraStateV2): CinematicSimulationState {
  return {
    camera: cloneCameraStateV2(camera),
    smoothing: { ...RESTING_CINEMATIC_INPUT },
    accumulatorSeconds: 0,
    fixedStepIndex: 0,
  };
}

/**
 * First-order rate smoothing with a fast response and deliberately slower
 * release. Camera angular rate is therefore continuous even when mouse deltas
 * arrive abruptly or stop between events.
 */
export function stepCinematicSmoothing(
  previous: CinematicSmoothingState,
  target: CinematicControlInput,
  deltaSeconds: number,
  profile: CinematicSmoothingProfile = DRONE_SMOOTH_PROFILE,
): CinematicSmoothingState {
  const duration = Math.max(0, finite(deltaSeconds, 0));
  const response = Math.max(0, finite(profile.responseSeconds, 0.4));
  const coast = Math.max(response, finite(profile.coastSeconds, 0.8));
  const epsilon = Math.max(0, finite(profile.settleEpsilon, 1e-4));
  const channel = (from: number, rawTarget: number): number => {
    const to = clamp(finite(rawTarget, 0), -1, 1);
    const active = Math.abs(to) > epsilon;
    const timeConstant = active ? response : coast;
    const amount = timeConstant === 0 ? 1 : 1 - Math.exp(-duration / timeConstant);
    const value = from + (to - from) * amount;
    return !active && Math.abs(value) <= epsilon ? 0 : value;
  };

  return {
    right: channel(previous.right, target.right),
    forward: channel(previous.forward, target.forward),
    up: channel(previous.up, target.up),
    yaw: channel(previous.yaw, target.yaw),
    pitch: channel(previous.pitch, target.pitch),
    scale: channel(previous.scale, target.scale),
  };
}

/** Applies one fixed-rate smoothed control sample to the direct-pose camera. */
export function applyCinematicControl(
  camera: CameraStateV2,
  controls: CinematicSmoothingState,
  deltaSeconds: number,
  configuration: CinematicMotionConfiguration,
): CameraStateV2 {
  const current = cloneCameraStateV2(camera);
  const duration = Math.max(0, finite(deltaSeconds, 0));
  const masterSpeed = Math.max(0, finite(configuration.masterSpeed, 1));
  const yawRate = Math.max(0, finite(configuration.maximumYawDegreesPerSecond, 55));
  const pitchRate = Math.max(0, finite(configuration.maximumPitchDegreesPerSecond, 45));
  const scaleRate = Math.max(0, finite(configuration.maximumScaleOctavesPerSecond, 1.25));

  const yawRadians = controls.yaw * yawRate * masterSpeed * duration * DEGREES_TO_RADIANS;
  const pitchRadians = controls.pitch * pitchRate * masterSpeed * duration * DEGREES_TO_RADIANS;
  const orientation = rotateCamera(current.orientation, yawRadians, pitchRadians);
  const basis = cameraBasisFromQuaternion(orientation);
  const requested = [
    basis.right[0] * controls.right + basis.forward[0] * controls.forward,
    basis.right[1] * controls.right + basis.forward[1] * controls.forward,
    controls.up + basis.right[2] * controls.right + basis.forward[2] * controls.forward,
  ] as [number, number, number];
  const requestLength = lengthVec3(requested);
  const direction = requestLength > 1
    ? scaleVec3(requested, 1 / requestLength)
    : requested;
  const localDistance = current.movementRate * masterSpeed * duration;
  const position = current.position.map((component, index) => {
    const localComponent = (direction[index] ?? 0) * localDistance;
    return addDyadic(component, scaledNumberToDyadic(localComponent, current.explorerScale));
  }) as unknown as CameraStateV2['position'];

  return {
    position,
    orientation,
    explorerScale: adjustBinaryScale(
      current.explorerScale,
      controls.scale * scaleRate * masterSpeed * duration,
    ),
    movementRate: current.movementRate,
  };
}

/**
 * Advances only whole 120 Hz steps and carries the remainder. Given the same
 * target sequence, applied poses are independent of requestAnimationFrame rate.
 */
export function advanceCinematicSimulation(
  previous: CinematicSimulationState,
  target: CinematicControlInput,
  elapsedSeconds: number,
  configuration: CinematicMotionConfiguration,
  profile: CinematicSmoothingProfile = DRONE_SMOOTH_PROFILE,
): CinematicAdvanceResult {
  let accumulator = previous.accumulatorSeconds + Math.max(0, finite(elapsedSeconds, 0));
  let camera = cloneCameraStateV2(previous.camera);
  let smoothing = { ...previous.smoothing };
  let fixedStepIndex = previous.fixedStepIndex;
  const steps: CinematicAppliedStep[] = [];
  const availableSteps = Math.min(
    MAX_FIXED_STEPS_PER_ADVANCE,
    Math.floor((accumulator + 1e-12) / FIXED_STEP_SECONDS),
  );

  for (let index = 0; index < availableSteps; index += 1) {
    smoothing = stepCinematicSmoothing(smoothing, target, FIXED_STEP_SECONDS, profile);
    camera = applyCinematicControl(camera, smoothing, FIXED_STEP_SECONDS, configuration);
    fixedStepIndex += 1;
    steps.push({
      fixedStepIndex,
      camera: cloneCameraStateV2(camera),
      captureFrame: isCinematicCaptureStep(fixedStepIndex),
    });
  }
  accumulator -= availableSteps * FIXED_STEP_SECONDS;
  if (Math.abs(accumulator) < 1e-12) {
    accumulator = 0;
  }

  return {
    state: { camera, smoothing, accumulatorSeconds: accumulator, fixedStepIndex },
    steps,
  };
}

export function isCinematicCaptureStep(fixedStepIndex: number): boolean {
  return fixedStepIndex > 0
    && fixedStepIndex % CINEMATIC_STEPS_PER_CAPTURE_FRAME === 0;
}

export function isCinematicSettled(
  smoothing: CinematicSmoothingState,
  profile: CinematicSmoothingProfile = DRONE_SMOOTH_PROFILE,
): boolean {
  const epsilon = Math.max(0, finite(profile.settleEpsilon, 1e-4));
  return Object.values(smoothing).every((value) => Math.abs(value) <= epsilon);
}

/** Converts accumulated mouse displacement for one fixed step into a rate request. */
export function mouseDeltaToCinematicInput(
  deltaX: number,
  deltaY: number,
  pixelsForFullRate = 24,
): Pick<CinematicControlInput, 'yaw' | 'pitch'> {
  const scale = Math.max(1, finite(pixelsForFullRate, 24));
  return {
    yaw: clamp(-finite(deltaX, 0) / scale, -1, 1),
    pitch: clamp(finite(deltaY, 0) / scale, -1, 1),
  };
}

function scaledNumberToDyadic(value: number, scale: BinaryScale): DyadicJSON {
  const dyadic = numberToDyadic(value * 2 ** scale.fraction);
  if (dyadic.coefficient === '0') {
    return dyadic;
  }
  const exponent2 = dyadic.exponent2 + scale.octave;
  if (!Number.isSafeInteger(exponent2)) {
    throw new RangeError('Cinematic translation overflowed the exact dyadic exponent.');
  }
  return { coefficient: dyadic.coefficient, exponent2 };
}

function rotateCamera(
  orientation: Quaternion,
  yawRadians: number,
  pitchRadians: number,
): Quaternion {
  const yawed = multiplyQuaternions(axisAngleQuaternion([0, 0, 1], yawRadians), orientation);
  const right = cameraBasisFromQuaternion(yawed).right;
  return normalizeQuaternion(
    multiplyQuaternions(axisAngleQuaternion(right, pitchRadians), yawed),
  );
}

function axisAngleQuaternion(axis: readonly [number, number, number], angle: number): Quaternion {
  const half = angle / 2;
  const sine = Math.sin(half);
  return [axis[0] * sine, axis[1] * sine, axis[2] * sine, Math.cos(half)];
}

function multiplyQuaternions(left: Quaternion, right: Quaternion): Quaternion {
  const [lx, ly, lz, lw] = left;
  const [rx, ry, rz, rw] = right;
  return [
    lw * rx + lx * rw + ly * rz - lz * ry,
    lw * ry - lx * rz + ly * rw + lz * rx,
    lw * rz + lx * ry - ly * rx + lz * rw,
    lw * rw - lx * rx - ly * ry - lz * rz,
  ];
}

function finite(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? (value ?? fallback) : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
