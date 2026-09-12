import type { CameraState, Vec3 } from '../state/types';

export const MAX_CAMERA_PITCH_DEGREES = 89;
/** Serialization/safety floor; the runtime precision frontier is stricter. */
export const MIN_LOG2_DISTANCE = -64;
export const MAX_LOG2_DISTANCE = Math.log2(50);

interface OrbitCameraParameters {
  yawDegrees: number;
  pitchDegrees: number;
  distance?: number;
  log2Distance?: number;
  pivot?: Vec3;
  movementRate?: number;
}

export interface CameraPose {
  position: Vec3;
  target: Vec3;
  distance: number;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
}

const WORLD_UP: Vec3 = [0, 0, 1];
const DEFAULT_DISTANCE = 3.4;
const DEFAULT_MOVEMENT_RATE = 0.37;
const VECTOR_EPSILON = 1e-12;

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteVec3(candidate: Vec3): Vec3 {
  return [finite(candidate[0], 0), finite(candidate[1], 0), finite(candidate[2], 0)];
}

function wrapDegrees(value: number): number {
  const wrapped = ((finite(value, 0) + 180) % 360 + 360) % 360 - 180;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subtractVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scaleVec3(vector: Vec3, scale: number): Vec3 {
  return [vector[0] * scale, vector[1] * scale, vector[2] * scale];
}

export function dotVec3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function lengthVec3(vector: Vec3): number {
  return Math.hypot(vector[0], vector[1], vector[2]);
}

export function normalizeVec3(vector: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const length = lengthVec3(vector);
  return Number.isFinite(length) && length > VECTOR_EPSILON ? scaleVec3(vector, 1 / length) : [...fallback];
}

export function cloneCamera(camera: CameraState): CameraState {
  return { ...camera, pivot: [...camera.pivot] };
}

/** Establish a Z-up view around a target; normal navigation translates that target. */
export function createOrbitCamera(parameters: OrbitCameraParameters): CameraState {
  const rawDistance = parameters.distance === undefined
    ? 2 ** finite(parameters.log2Distance ?? Math.log2(DEFAULT_DISTANCE), Math.log2(DEFAULT_DISTANCE))
    : finite(parameters.distance, DEFAULT_DISTANCE);
  return {
    pivot: finiteVec3(parameters.pivot ?? [0, 0, 0]),
    yawDegrees: wrapDegrees(parameters.yawDegrees),
    pitchDegrees: clamp(finite(parameters.pitchDegrees, 0), -MAX_CAMERA_PITCH_DEGREES, MAX_CAMERA_PITCH_DEGREES),
    log2Distance: Math.log2(clamp(rawDistance, 2 ** MIN_LOG2_DISTANCE, 2 ** MAX_LOG2_DISTANCE)),
    movementRate: clamp(finite(parameters.movementRate ?? DEFAULT_MOVEMENT_RATE, DEFAULT_MOVEMENT_RATE), 0.001, 16),
  };
}

export function getCameraPose(camera: CameraState): CameraPose {
  const safe = createOrbitCamera(camera);
  const yaw = safe.yawDegrees * Math.PI / 180;
  const pitch = safe.pitchDegrees * Math.PI / 180;
  const distance = 2 ** safe.log2Distance;
  const outward: Vec3 = [Math.cos(yaw) * Math.cos(pitch), Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch)];
  const forward = scaleVec3(outward, -1);
  const right = normalizeVec3(crossVec3(forward, WORLD_UP));
  const up = normalizeVec3(crossVec3(right, forward), WORLD_UP);
  return {
    position: subtractVec3(safe.pivot, scaleVec3(forward, distance)),
    target: [...safe.pivot], distance, forward, right, up,
  };
}

/** Rotate the view by moving its virtual target, preserving the physical camera position. */
export function lookCamera(camera: CameraState, deltaYawDegrees: number, deltaPitchDegrees: number): CameraState {
  const safe = createOrbitCamera(camera);
  const position = getCameraPose(safe).position;
  const looked = createOrbitCamera({ ...safe,
    yawDegrees: safe.yawDegrees + finite(deltaYawDegrees, 0),
    pitchDegrees: safe.pitchDegrees + finite(deltaPitchDegrees, 0),
  });
  const pose = getCameraPose(looked);
  return { ...looked, pivot: addVec3(position, scaleVec3(pose.forward, pose.distance)) };
}
