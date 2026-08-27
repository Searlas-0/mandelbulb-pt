import type { CameraState, Vec3 } from '../state/types';

export const WORLD_UP: Vec3 = [0, 0, 1];
export const MIN_CAMERA_DISTANCE = 0.15;
export const MAX_CAMERA_DISTANCE = 50;
export const MAX_CAMERA_PITCH_DEGREES = 89;
export const DEFAULT_MOVE_SPEED = 1.25;

export interface OrbitCameraParameters {
  yawDegrees: number;
  pitchDegrees: number;
  distance: number;
  target?: Vec3;
  moveSpeed?: number;
}

export interface CameraOrbit {
  yawDegrees: number;
  pitchDegrees: number;
  distance: number;
}

export interface CameraBasis {
  forward: Vec3;
  right: Vec3;
  up: Vec3;
}

export interface CameraMovement {
  right: number;
  forward: number;
  up: number;
}

const DEGREES_TO_RADIANS = Math.PI / 180;
const RADIANS_TO_DEGREES = 180 / Math.PI;
const VECTOR_EPSILON = 1e-9;

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function addVec3(first: Vec3, second: Vec3): Vec3 {
  return [first[0] + second[0], first[1] + second[1], first[2] + second[2]];
}

export function subtractVec3(first: Vec3, second: Vec3): Vec3 {
  return [first[0] - second[0], first[1] - second[1], first[2] - second[2]];
}

export function scaleVec3(vector: Vec3, scale: number): Vec3 {
  return [vector[0] * scale, vector[1] * scale, vector[2] * scale];
}

export function dotVec3(first: Vec3, second: Vec3): number {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

export function crossVec3(first: Vec3, second: Vec3): Vec3 {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

export function lengthVec3(vector: Vec3): number {
  return Math.hypot(vector[0], vector[1], vector[2]);
}

export function normalizeVec3(vector: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const length = lengthVec3(vector);
  return length > VECTOR_EPSILON ? scaleVec3(vector, 1 / length) : [...fallback];
}

export function cloneCamera(camera: CameraState): CameraState {
  return {
    position: [...camera.position],
    target: [...camera.target],
    moveSpeed: camera.moveSpeed,
  };
}

export function createOrbitCamera(parameters: OrbitCameraParameters): CameraState {
  const target: Vec3 = [...(parameters.target ?? [0, 0, 0])];
  const yaw = finite(parameters.yawDegrees, 0) * DEGREES_TO_RADIANS;
  const pitchDegrees = clamp(
    finite(parameters.pitchDegrees, 0),
    -MAX_CAMERA_PITCH_DEGREES,
    MAX_CAMERA_PITCH_DEGREES,
  );
  const pitch = pitchDegrees * DEGREES_TO_RADIANS;
  const distance = clamp(
    finite(parameters.distance, 3.4),
    MIN_CAMERA_DISTANCE,
    MAX_CAMERA_DISTANCE,
  );
  const planarDistance = Math.cos(pitch) * distance;

  return {
    position: [
      target[0] + Math.cos(yaw) * planarDistance,
      target[1] + Math.sin(yaw) * planarDistance,
      target[2] + Math.sin(pitch) * distance,
    ],
    target,
    moveSpeed: Math.max(0.01, finite(parameters.moveSpeed ?? DEFAULT_MOVE_SPEED, DEFAULT_MOVE_SPEED)),
  };
}

export function getCameraOrbit(camera: CameraState): CameraOrbit {
  const offset = subtractVec3(camera.position, camera.target);
  const distance = Math.max(MIN_CAMERA_DISTANCE, lengthVec3(offset));

  return {
    yawDegrees: Math.atan2(offset[1], offset[0]) * RADIANS_TO_DEGREES,
    pitchDegrees:
      Math.asin(clamp(offset[2] / distance, -1, 1)) * RADIANS_TO_DEGREES,
    distance,
  };
}

export function getCameraBasis(camera: CameraState): CameraBasis {
  const forward = normalizeVec3(subtractVec3(camera.target, camera.position));
  let right = crossVec3(forward, WORLD_UP);

  if (lengthVec3(right) <= VECTOR_EPSILON) {
    const orbit = getCameraOrbit(camera);
    const yaw = orbit.yawDegrees * DEGREES_TO_RADIANS;
    right = [Math.sin(yaw), -Math.cos(yaw), 0];
  }

  right = normalizeVec3(right, [1, 0, 0]);
  const up = normalizeVec3(crossVec3(right, forward), WORLD_UP);
  return { forward, right, up };
}

export function orbitCamera(
  camera: CameraState,
  deltaYawDegrees: number,
  deltaPitchDegrees: number,
): CameraState {
  const orbit = getCameraOrbit(camera);
  return createOrbitCamera({
    yawDegrees: orbit.yawDegrees + finite(deltaYawDegrees, 0),
    pitchDegrees: orbit.pitchDegrees + finite(deltaPitchDegrees, 0),
    distance: orbit.distance,
    target: camera.target,
    moveSpeed: camera.moveSpeed,
  });
}

export function panCamera(
  camera: CameraState,
  deltaXPixels: number,
  deltaYPixels: number,
  viewportHeight: number,
  fovDegrees: number,
): CameraState {
  const orbit = getCameraOrbit(camera);
  const basis = getCameraBasis(camera);
  const safeHeight = Math.max(1, finite(viewportHeight, 1));
  const safeFov = clamp(finite(fovDegrees, 42), 1, 179) * DEGREES_TO_RADIANS;
  const worldPerPixel = (2 * orbit.distance * Math.tan(safeFov / 2)) / safeHeight;
  const horizontal = scaleVec3(basis.right, -finite(deltaXPixels, 0) * worldPerPixel);
  const vertical = scaleVec3(basis.up, finite(deltaYPixels, 0) * worldPerPixel);
  const translation = addVec3(horizontal, vertical);

  return {
    position: addVec3(camera.position, translation),
    target: addVec3(camera.target, translation),
    moveSpeed: camera.moveSpeed,
  };
}

export function dollyCamera(
  camera: CameraState,
  wheelDelta: number,
  sensitivity = 0.0015,
): CameraState {
  const orbit = getCameraOrbit(camera);
  const exponent = clamp(finite(wheelDelta, 0) * finite(sensitivity, 0.0015), -4, 4);
  return createOrbitCamera({
    yawDegrees: orbit.yawDegrees,
    pitchDegrees: orbit.pitchDegrees,
    distance: orbit.distance * Math.exp(exponent),
    target: camera.target,
    moveSpeed: camera.moveSpeed,
  });
}

export function translateCamera(
  camera: CameraState,
  movement: CameraMovement,
  deltaSeconds: number,
  speedMultiplier = 1,
): CameraState {
  const basis = getCameraBasis(camera);
  const requested = addVec3(
    addVec3(
      scaleVec3(basis.right, finite(movement.right, 0)),
      scaleVec3(basis.forward, finite(movement.forward, 0)),
    ),
    scaleVec3(WORLD_UP, finite(movement.up, 0)),
  );
  const requestedLength = lengthVec3(requested);

  if (requestedLength <= VECTOR_EPSILON) {
    return cloneCamera(camera);
  }

  const duration = clamp(finite(deltaSeconds, 0), 0, 0.1);
  const speed = Math.max(0, camera.moveSpeed * finite(speedMultiplier, 1));
  const translation = scaleVec3(requested, (duration * speed) / Math.max(1, requestedLength));

  return {
    position: addVec3(camera.position, translation),
    target: addVec3(camera.target, translation),
    moveSpeed: camera.moveSpeed,
  };
}

export function sanitizeCameraState(
  candidate: CameraState,
  fallback: CameraState,
): CameraState {
  const position: Vec3 = candidate.position.map((value, index) =>
    finite(value, fallback.position[index] ?? 0),
  ) as Vec3;
  const target: Vec3 = candidate.target.map((value, index) =>
    finite(value, fallback.target[index] ?? 0),
  ) as Vec3;
  const moveSpeed = Math.max(0.01, finite(candidate.moveSpeed, fallback.moveSpeed));

  if (lengthVec3(subtractVec3(position, target)) < MIN_CAMERA_DISTANCE) {
    const fallbackOrbit = getCameraOrbit(fallback);
    return createOrbitCamera({
      ...fallbackOrbit,
      target,
      moveSpeed,
    });
  }

  return { position, target, moveSpeed };
}

export function cameraStatesEqual(
  first: CameraState,
  second: CameraState,
  epsilon = 1e-9,
): boolean {
  return (
    first.position.every((value, index) => Math.abs(value - (second.position[index] ?? 0)) <= epsilon) &&
    first.target.every((value, index) => Math.abs(value - (second.target[index] ?? 0)) <= epsilon) &&
    Math.abs(first.moveSpeed - second.moveSpeed) <= epsilon
  );
}
