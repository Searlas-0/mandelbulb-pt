import type { CameraState, Vec3 } from '../state/types';

export const WORLD_UP: Vec3 = [0, 0, 1];
export const MAX_CAMERA_PITCH_DEGREES = 89;
/** Serialization/safety floor; the runtime precision frontier is stricter. */
export const MIN_LOG2_DISTANCE = -64;
export const MAX_LOG2_DISTANCE = Math.log2(50);
export const MIN_CAMERA_DISTANCE = 2 ** MIN_LOG2_DISTANCE;
export const MAX_CAMERA_DISTANCE = 2 ** MAX_LOG2_DISTANCE;
export const DEFAULT_MOVEMENT_RATE = 0.37;
export const DEFAULT_WHEEL_PIXELS_PER_OCTAVE = 480;

export interface OrbitCameraParameters {
  yawDegrees: number;
  pitchDegrees: number;
  distance?: number;
  log2Distance?: number;
  pivot?: Vec3;
  /** Compatibility alias for pivot. */
  target?: Vec3;
  movementRate?: number;
  /** Compatibility input converted to a distance-relative movement rate. */
  moveSpeed?: number;
}

export interface CameraOrbit {
  yawDegrees: number;
  pitchDegrees: number;
  distance: number;
  log2Distance: number;
}

export interface CameraBasis {
  forward: Vec3;
  right: Vec3;
  up: Vec3;
}

export interface CameraPose extends CameraBasis {
  position: Vec3;
  target: Vec3;
  distance: number;
}

export interface CameraMovement {
  right: number;
  forward: number;
  up: number;
}

export interface LogDollyBounds {
  minLog2Distance?: number;
  maxLog2Distance?: number;
}

export interface CenterSurfacePick {
  /** Distance from the camera along its center ray. */
  distance: number;
  /** Optional world-space hit point. The center-ray distance remains authoritative. */
  point?: Vec3;
  normal?: Vec3;
}

const DEGREES_TO_RADIANS = Math.PI / 180;
const RADIANS_TO_DEGREES = 180 / Math.PI;
const VECTOR_EPSILON = 1e-12;
const MIN_MOVEMENT_RATE = 0.001;
const MAX_MOVEMENT_RATE = 16;

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteVec3(candidate: Vec3, fallback: Vec3): Vec3 {
  return [
    finite(candidate[0], fallback[0]),
    finite(candidate[1], fallback[1]),
    finite(candidate[2], fallback[2]),
  ];
}

function canonicalizeZero(vector: Vec3): Vec3 {
  return vector.map((value) => (value === 0 ? 0 : value)) as Vec3;
}

export function wrapDegrees(value: number): number {
  const wrapped = ((finite(value, 0) + 180) % 360 + 360) % 360 - 180;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

export function shortestAngleDeltaDegrees(from: number, to: number): number {
  return wrapDegrees(to - from);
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
    pivot: [...camera.pivot],
    yawDegrees: camera.yawDegrees,
    pitchDegrees: camera.pitchDegrees,
    log2Distance: camera.log2Distance,
    movementRate: camera.movementRate,
  };
}

export function createOrbitCamera(parameters: OrbitCameraParameters): CameraState {
  const rawDistance = parameters.distance === undefined
    ? 2 ** finite(parameters.log2Distance ?? Math.log2(3.4), Math.log2(3.4))
    : finite(parameters.distance, 3.4);
  const distance = clamp(rawDistance, MIN_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE);
  const fallbackRate = parameters.moveSpeed === undefined
    ? DEFAULT_MOVEMENT_RATE
    : finite(parameters.moveSpeed, DEFAULT_MOVEMENT_RATE * distance) / distance;

  return {
    pivot: finiteVec3(parameters.pivot ?? parameters.target ?? [0, 0, 0], [0, 0, 0]),
    yawDegrees: wrapDegrees(parameters.yawDegrees),
    pitchDegrees: clamp(
      finite(parameters.pitchDegrees, 0),
      -MAX_CAMERA_PITCH_DEGREES,
      MAX_CAMERA_PITCH_DEGREES,
    ),
    log2Distance: Math.log2(distance),
    movementRate: clamp(
      finite(parameters.movementRate ?? fallbackRate, DEFAULT_MOVEMENT_RATE),
      MIN_MOVEMENT_RATE,
      MAX_MOVEMENT_RATE,
    ),
  };
}

export function getCameraOrbit(camera: CameraState): CameraOrbit {
  const log2Distance = clamp(
    finite(camera.log2Distance, Math.log2(3.4)),
    MIN_LOG2_DISTANCE,
    MAX_LOG2_DISTANCE,
  );

  return {
    yawDegrees: wrapDegrees(camera.yawDegrees),
    pitchDegrees: clamp(
      finite(camera.pitchDegrees, 0),
      -MAX_CAMERA_PITCH_DEGREES,
      MAX_CAMERA_PITCH_DEGREES,
    ),
    distance: 2 ** log2Distance,
    log2Distance,
  };
}

export function getCameraBasis(camera: CameraState): CameraBasis {
  const orbit = getCameraOrbit(camera);
  const yaw = orbit.yawDegrees * DEGREES_TO_RADIANS;
  const pitch = orbit.pitchDegrees * DEGREES_TO_RADIANS;
  const cosPitch = Math.cos(pitch);
  const outward: Vec3 = [
    Math.cos(yaw) * cosPitch,
    Math.sin(yaw) * cosPitch,
    Math.sin(pitch),
  ];
  const forward = canonicalizeZero(scaleVec3(outward, -1));
  const right = canonicalizeZero(
    normalizeVec3(crossVec3(forward, WORLD_UP), [0, 1, 0]),
  );
  const up = canonicalizeZero(normalizeVec3(crossVec3(right, forward), WORLD_UP));
  return { forward, right, up };
}

export function getCameraPose(camera: CameraState): CameraPose {
  const orbit = getCameraOrbit(camera);
  const basis = getCameraBasis(camera);
  const position = subtractVec3(camera.pivot, scaleVec3(basis.forward, orbit.distance));

  return {
    ...basis,
    position,
    target: [...camera.pivot],
    distance: orbit.distance,
  };
}

export function getWorldUnitsPerPixel(
  camera: CameraState,
  viewportHeight: number,
  fovDegrees: number,
): number {
  const safeHeight = Math.max(1, finite(viewportHeight, 1));
  const safeFov = clamp(finite(fovDegrees, 42), 1, 179) * DEGREES_TO_RADIANS;
  return (2 * getCameraOrbit(camera).distance * Math.tan(safeFov / 2)) / safeHeight;
}

export function orbitCamera(
  camera: CameraState,
  deltaYawDegrees: number,
  deltaPitchDegrees: number,
): CameraState {
  return sanitizeCameraState(
    {
      ...cloneCamera(camera),
      yawDegrees: camera.yawDegrees + finite(deltaYawDegrees, 0),
      pitchDegrees: camera.pitchDegrees + finite(deltaPitchDegrees, 0),
    },
    camera,
  );
}

/** Rotates the view while leaving the derived camera position fixed. */
export function lookCamera(
  camera: CameraState,
  deltaYawDegrees: number,
  deltaPitchDegrees: number,
): CameraState {
  const position = getCameraPose(camera).position;
  const looked = orbitCamera(camera, deltaYawDegrees, deltaPitchDegrees);
  const lookedPose = getCameraPose(looked);

  return {
    ...looked,
    pivot: addVec3(position, scaleVec3(lookedPose.forward, lookedPose.distance)),
  };
}

export function panCamera(
  camera: CameraState,
  deltaXPixels: number,
  deltaYPixels: number,
  viewportHeight: number,
  fovDegrees: number,
): CameraState {
  const basis = getCameraBasis(camera);
  const worldPerPixel = getWorldUnitsPerPixel(camera, viewportHeight, fovDegrees);
  const horizontal = scaleVec3(basis.right, -finite(deltaXPixels, 0) * worldPerPixel);
  const vertical = scaleVec3(basis.up, finite(deltaYPixels, 0) * worldPerPixel);

  return {
    ...cloneCamera(camera),
    pivot: addVec3(camera.pivot, addVec3(horizontal, vertical)),
  };
}

export function normalizeWheelDelta(
  delta: number,
  deltaMode: number = 0,
  viewportHeight = 800,
): number {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, viewportHeight) : 1;
  return finite(delta, 0) * unit;
}

export function wheelDeltaToLog2Delta(
  delta: number,
  deltaMode: number = 0,
  viewportHeight = 800,
  pixelsPerOctave = DEFAULT_WHEEL_PIXELS_PER_OCTAVE,
): number {
  const safePixelsPerOctave = Math.max(1, finite(pixelsPerOctave, DEFAULT_WHEEL_PIXELS_PER_OCTAVE));
  return normalizeWheelDelta(delta, deltaMode, viewportHeight) / safePixelsPerOctave;
}

export function applyLogDolly(
  camera: CameraState,
  deltaLog2Distance: number,
  bounds: LogDollyBounds = {},
): CameraState {
  const minimum = clamp(
    finite(bounds.minLog2Distance ?? MIN_LOG2_DISTANCE, MIN_LOG2_DISTANCE),
    MIN_LOG2_DISTANCE,
    MAX_LOG2_DISTANCE,
  );
  const maximum = clamp(
    finite(bounds.maxLog2Distance ?? MAX_LOG2_DISTANCE, MAX_LOG2_DISTANCE),
    minimum,
    MAX_LOG2_DISTANCE,
  );

  return {
    ...cloneCamera(camera),
    log2Distance: clamp(
      camera.log2Distance + finite(deltaLog2Distance, 0),
      minimum,
      maximum,
    ),
  };
}

/** Compatibility wrapper; sensitivity is measured in log2-distance units per pixel. */
export function dollyCamera(
  camera: CameraState,
  wheelDelta: number,
  sensitivity = 1 / DEFAULT_WHEEL_PIXELS_PER_OCTAVE,
): CameraState {
  return applyLogDolly(camera, finite(wheelDelta, 0) * finite(sensitivity, 0));
}

/**
 * Physically translates the camera and its look target along the view axis.
 * Unlike an orbit dolly this keeps FOV, orientation, and focal distance fixed.
 */
export function translateCameraAlongView(
  camera: CameraState,
  distance: number,
): CameraState {
  const translation = scaleVec3(
    getCameraBasis(camera).forward,
    finite(distance, 0),
  );
  return {
    ...cloneCamera(camera),
    pivot: addVec3(camera.pivot, translation),
  };
}

/** Adjusts the absolute navigation speed in base-two stops. */
export function adjustCameraMovementRate(
  camera: CameraState,
  deltaStops: number,
): CameraState {
  return {
    ...cloneCamera(camera),
    movementRate: clamp(
      camera.movementRate * 2 ** finite(deltaStops, 0),
      MIN_MOVEMENT_RATE,
      MAX_MOVEMENT_RATE,
    ),
  };
}

/** Retargets the camera to a world-space point while preserving its position. */
export function retargetCamera(camera: CameraState, pivot: Vec3): CameraState {
  const position = getCameraPose(camera).position;
  const safePivot = finiteVec3(pivot, camera.pivot);
  const offset = subtractVec3(position, safePivot);
  const distance = lengthVec3(offset);

  if (
    !Number.isFinite(distance) ||
    distance < MIN_CAMERA_DISTANCE ||
    distance > MAX_CAMERA_DISTANCE
  ) {
    return cloneCamera(camera);
  }

  const normalized = scaleVec3(offset, 1 / distance);

  return {
    pivot: safePivot,
    yawDegrees: Math.atan2(normalized[1], normalized[0]) * RADIANS_TO_DEGREES,
    pitchDegrees: Math.asin(clamp(normalized[2], -1, 1)) * RADIANS_TO_DEGREES,
    log2Distance: Math.log2(distance),
    movementRate: camera.movementRate,
  };
}

export function centerRayPoint(camera: CameraState, distance: number): Vec3 | null {
  if (
    !Number.isFinite(distance) ||
    distance < MIN_CAMERA_DISTANCE ||
    distance > MAX_CAMERA_DISTANCE
  ) {
    return null;
  }

  const pose = getCameraPose(camera);
  return addVec3(pose.position, scaleVec3(pose.forward, distance));
}

/**
 * Moves the orbit pivot onto a center-ray hit without changing the visible pose.
 * A subsequent log dolly therefore approaches the picked surface instead of the
 * previous object center.
 */
export function anchorCameraToCenterPick(
  camera: CameraState,
  pick: CenterSurfacePick,
): CameraState {
  const point = centerRayPoint(camera, pick.distance);
  return point === null ? cloneCamera(camera) : retargetCamera(camera, point);
}

/** Expresses the same camera relative to a new renderer origin. */
export function rebaseCamera(camera: CameraState, origin: Vec3): CameraState {
  return {
    ...cloneCamera(camera),
    pivot: subtractVec3(camera.pivot, finiteVec3(origin, [0, 0, 0])),
  };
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
  const speed = Math.max(
    0,
    camera.movementRate * finite(speedMultiplier, 1),
  );
  const translation = scaleVec3(
    requested,
    (duration * speed) / Math.max(1, requestedLength),
  );

  return {
    ...cloneCamera(camera),
    pivot: addVec3(camera.pivot, translation),
  };
}

export function sanitizeCameraState(
  candidate: CameraState,
  fallback: CameraState,
): CameraState {
  return {
    pivot: finiteVec3(candidate.pivot, fallback.pivot),
    yawDegrees: wrapDegrees(finite(candidate.yawDegrees, fallback.yawDegrees)),
    pitchDegrees: clamp(
      finite(candidate.pitchDegrees, fallback.pitchDegrees),
      -MAX_CAMERA_PITCH_DEGREES,
      MAX_CAMERA_PITCH_DEGREES,
    ),
    log2Distance: clamp(
      finite(candidate.log2Distance, fallback.log2Distance),
      MIN_LOG2_DISTANCE,
      MAX_LOG2_DISTANCE,
    ),
    movementRate: clamp(
      finite(candidate.movementRate, fallback.movementRate),
      MIN_MOVEMENT_RATE,
      MAX_MOVEMENT_RATE,
    ),
  };
}

export function cameraStatesEqual(
  first: CameraState,
  second: CameraState,
  epsilon = 1e-9,
): boolean {
  return (
    first.pivot.every(
      (value, index) => Math.abs(value - (second.pivot[index] ?? 0)) <= epsilon,
    ) &&
    Math.abs(shortestAngleDeltaDegrees(first.yawDegrees, second.yawDegrees)) <= epsilon &&
    Math.abs(first.pitchDegrees - second.pitchDegrees) <= epsilon &&
    Math.abs(first.log2Distance - second.log2Distance) <= epsilon &&
    Math.abs(first.movementRate - second.movementRate) <= epsilon
  );
}
