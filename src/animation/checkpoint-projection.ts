import {
  cameraBasisFromQuaternion,
  cameraV2ToLegacy,
  cloneExactVec3,
  compareBinaryScales,
  normalizeBinaryScale,
  validateCameraStateV2,
  type BinaryScale,
  type ExactVec3,
} from '../camera/exact';
import {
  MAX_LOG2_DISTANCE,
  MIN_LOG2_DISTANCE,
  addVec3,
  scaleVec3,
} from '../camera/math';
import {
  dyadicFromJSON,
  dyadicToLocalNumber,
} from '../fractal/scale';
import { cloneScene } from '../state/scene';
import type { CameraState, SceneKind, SceneState, Vec3 } from '../state/types';
import type { RendererCameraBasis } from '../renderer/types';
import {
  clonePrecisionCheckpointV3,
  type CameraPathFrameV3,
  type PrecisionCheckpointV3,
} from './path-v3';

/**
 * Conservative chart radius used by the legacy f32/double-single renderer.
 * A larger excursion asks the producer to create another exact checkpoint
 * instead of progressively losing the low bits of a local coordinate.
 */
export const ACTIVE_CHECKPOINT_LOCAL_BOUND = 64;

/** The Mandelbulb shader has no exact checkpoint-origin input below this floor. */
export const MANDELBULB_LEGACY_DEPTH_FLOOR: BinaryScale = Object.freeze({
  // This is an estimator capability guard, deliberately independent of the
  // legacy camera's wider serialization/safety interval.
  octave: -40,
  fraction: 0,
});

export type ActiveCheckpointProjectionMethod =
  | 'landscape-local-chart'
  | 'mandelbulb-legacy-direct';

export type ActiveCheckpointProjectionFailureReason =
  | 'checkpoint-mismatch'
  | 'scale-above-checkpoint'
  | 'scale-below-checkpoint'
  | 'legacy-distance-out-of-range'
  | 'local-coordinate-out-of-range'
  | 'local-focus-unrepresentable'
  | 'mandelbulb-deep-unsupported'
  | 'mandelbulb-position-unrepresentable';

export interface ActiveCheckpointProjectionInput {
  readonly frame: CameraPathFrameV3;
  readonly checkpoint: PrecisionCheckpointV3;
  readonly scene: SceneState;
  /** Override for tests or a renderer with a deliberately smaller local chart. */
  readonly localCoordinateBound?: number;
}

export interface ActiveCheckpointRenderPatch {
  readonly camera: CameraState;
  /** Preserves the exact quaternion's roll, which legacy CameraState cannot encode. */
  readonly viewBasis: RendererCameraBasis;
  readonly scene: SceneState;
  /**
   * Present only when the shader can evaluate an exact exponent-split chart.
   * This is deliberately absent for Mandelbulb: its current shader still
   * needs an absolute binary64/double-single pivot.
   */
  readonly exactViewScale?: BinaryScale;
}

export interface SupportedActiveCheckpointProjection {
  readonly supported: true;
  readonly method: ActiveCheckpointProjectionMethod;
  readonly checkpointId: string;
  readonly chartScale: BinaryScale;
  readonly localPosition: Vec3 | null;
  readonly localFocus: Vec3 | null;
  readonly render: ActiveCheckpointRenderPatch;
}

export interface UnsupportedActiveCheckpointProjection {
  readonly supported: false;
  readonly reason: ActiveCheckpointProjectionFailureReason;
  readonly message: string;
  readonly checkpointId: string;
  readonly sceneKind: SceneKind;
  readonly requestedScale: BinaryScale;
  readonly minimumSupportedScale?: BinaryScale;
}

export type ActiveCheckpointProjection =
  | SupportedActiveCheckpointProjection
  | UnsupportedActiveCheckpointProjection;

export class ActiveCheckpointProjectionError extends Error {
  public readonly failure: UnsupportedActiveCheckpointProjection;

  public constructor(failure: UnsupportedActiveCheckpointProjection) {
    super(failure.message);
    this.name = 'ActiveCheckpointProjectionError';
    this.failure = failure;
  }
}

/**
 * Projects one exact V3 frame through its active checkpoint.
 *
 * Landscape is scale-normalized in the current shader, so an exact dyadic
 * origin can be subtracted on the host and the true view exponent can remain
 * split in `exactViewScale`. Mandelbulb is intentionally more restrictive:
 * its distance estimator evaluates absolute 3D coordinates and the current
 * uniform layout has no exact checkpoint-origin term, so sub-legacy depths
 * are rejected rather than rendered as a different bulb.
 */
export function projectActiveCheckpointFrame(
  input: ActiveCheckpointProjectionInput,
): ActiveCheckpointProjection {
  const camera = validateCameraStateV2(input.frame.camera);
  const checkpoint = clonePrecisionCheckpointV3(input.checkpoint);
  const requestedScale = normalizeBinaryScale(camera.explorerScale);

  if (input.frame.checkpointId !== checkpoint.id) {
    return failure(input, requestedScale, 'checkpoint-mismatch',
      `Frame ${input.frame.frameIndex} references ${input.frame.checkpointId}, not active checkpoint ${checkpoint.id}.`);
  }
  if (compareBinaryScales(requestedScale, checkpoint.chartScale) > 0) {
    return failure(input, requestedScale, 'scale-above-checkpoint',
      `Frame ${input.frame.frameIndex} is shallower than active checkpoint ${checkpoint.id}.`);
  }
  if (compareBinaryScales(requestedScale, checkpoint.directScaleFloor) < 0) {
    return failure(input, requestedScale, 'scale-below-checkpoint',
      `Frame ${input.frame.frameIndex} is deeper than checkpoint ${checkpoint.id} authorizes.`);
  }

  return input.scene.kind === 'mandelbrot-landscape'
    ? projectLandscape(input, camera, checkpoint)
    : projectMandelbulb(input, camera, checkpoint);
}

/** Throwing adapter for render loops that cannot continue after a capability failure. */
export function requireActiveCheckpointProjection(
  input: ActiveCheckpointProjectionInput,
): SupportedActiveCheckpointProjection {
  const projection = projectActiveCheckpointFrame(input);
  if (!projection.supported) {
    throw new ActiveCheckpointProjectionError(projection);
  }
  return projection;
}

function projectLandscape(
  input: ActiveCheckpointProjectionInput,
  camera: ReturnType<typeof validateCameraStateV2>,
  checkpoint: PrecisionCheckpointV3,
): ActiveCheckpointProjection {
  const chartScale = normalizeBinaryScale(checkpoint.chartScale);
  const octaveDelta = camera.explorerScale.octave - chartScale.octave;
  const localLog2Distance = Number.isSafeInteger(octaveDelta)
    ? octaveDelta + camera.explorerScale.fraction - chartScale.fraction
    : octaveDelta;
  if (
    !Number.isFinite(localLog2Distance)
    || localLog2Distance < MIN_LOG2_DISTANCE
    || localLog2Distance > MAX_LOG2_DISTANCE
  ) {
    return failure(input, camera.explorerScale, 'legacy-distance-out-of-range',
      `Checkpoint ${checkpoint.id} spans ${localLog2Distance.toFixed(3)} local stops, outside the legacy camera interval.`);
  }

  const localPosition = exactVec3ToLocal(camera.position, checkpoint.origin, chartScale);
  const localFocus = checkpoint.focus === undefined
    ? null
    : exactVec3ToLocal(checkpoint.focus, checkpoint.origin, chartScale);
  const bound = normalizeLocalBound(input.localCoordinateBound);
  const distance = 2 ** localLog2Distance;
  const basis = cameraBasisFromQuaternion(camera.orientation);
  const pivot = addVec3(localPosition, scaleVec3(basis.forward, distance));
  if (!coordinatesFit(localPosition, bound)
    || !coordinatesFit(pivot, bound)
    || (localFocus !== null && !coordinatesFit(localFocus, bound))) {
    return failure(input, camera.explorerScale, 'local-coordinate-out-of-range',
      `Frame ${input.frame.frameIndex} leaves checkpoint ${checkpoint.id}'s ±${bound} local-coordinate chart.`);
  }
  if (localFocus !== null && !localFocus.every((component) => Math.fround(component) === component)) {
    return failure(input, camera.explorerScale, 'local-focus-unrepresentable',
      `Checkpoint ${checkpoint.id}'s spatial focus is not exact in the landscape focus uniform; rebuild it with the focus at the checkpoint origin.`);
  }

  const outward = scaleVec3(basis.forward, -1);
  const scene = cloneScene(input.scene);
  scene.explorerScale = { ...camera.explorerScale };
  if (localFocus !== null) {
    scene.landscape.focusWorld = [...localFocus];
  }
  const legacyCamera: CameraState = {
    pivot,
    yawDegrees: Math.atan2(outward[1], outward[0]) * (180 / Math.PI),
    pitchDegrees: Math.asin(Math.min(1, Math.max(-1, outward[2]))) * (180 / Math.PI),
    log2Distance: localLog2Distance,
    movementRate: camera.movementRate,
  };

  return {
    supported: true,
    method: 'landscape-local-chart',
    checkpointId: checkpoint.id,
    chartScale,
    localPosition,
    localFocus,
    render: {
      camera: legacyCamera,
      viewBasis: basis,
      scene,
      exactViewScale: { ...camera.explorerScale },
    },
  };
}

function projectMandelbulb(
  input: ActiveCheckpointProjectionInput,
  camera: ReturnType<typeof validateCameraStateV2>,
  checkpoint: PrecisionCheckpointV3,
): ActiveCheckpointProjection {
  if (compareBinaryScales(camera.explorerScale, MANDELBULB_LEGACY_DEPTH_FLOOR) < 0) {
    return {
      ...failure(input, camera.explorerScale, 'mandelbulb-deep-unsupported',
        `The Mandelbulb shader cannot project an exact checkpoint origin below 2^${MANDELBULB_LEGACY_DEPTH_FLOOR.octave}; use Landscape perturbation or stop at the renderer floor.`),
      minimumSupportedScale: { ...MANDELBULB_LEGACY_DEPTH_FLOOR },
    };
  }

  const legacyCamera = cameraV2ToLegacy(camera);
  if (!legacyCamera.pivot.every(Number.isFinite)) {
    return failure(input, camera.explorerScale, 'mandelbulb-position-unrepresentable',
      'The exact Mandelbulb camera position cannot be represented by the current binary64 host camera.');
  }
  const scene = cloneScene(input.scene);
  scene.explorerScale = { ...camera.explorerScale };
  return {
    supported: true,
    method: 'mandelbulb-legacy-direct',
    checkpointId: checkpoint.id,
    chartScale: normalizeBinaryScale(checkpoint.chartScale),
    localPosition: null,
    localFocus: null,
    render: {
      camera: legacyCamera,
      viewBasis: cameraBasisFromQuaternion(camera.orientation),
      scene,
    },
  };
}

function exactVec3ToLocal(
  coordinate: ExactVec3,
  anchor: ExactVec3,
  scale: BinaryScale,
): Vec3 {
  const [x, y, z] = cloneExactVec3(coordinate);
  const [anchorX, anchorY, anchorZ] = cloneExactVec3(anchor);
  return [
    dyadicToLocalNumber(dyadicFromJSON(x), dyadicFromJSON(anchorX), scale),
    dyadicToLocalNumber(dyadicFromJSON(y), dyadicFromJSON(anchorY), scale),
    dyadicToLocalNumber(dyadicFromJSON(z), dyadicFromJSON(anchorZ), scale),
  ];
}

function normalizeLocalBound(value: number | undefined): number {
  const bound = value ?? ACTIVE_CHECKPOINT_LOCAL_BOUND;
  if (!Number.isFinite(bound) || bound <= 0) {
    throw new RangeError('Active-checkpoint localCoordinateBound must be finite and positive.');
  }
  return bound;
}

function coordinatesFit(value: Vec3, bound: number): boolean {
  return value.every((component) => Number.isFinite(component) && Math.abs(component) <= bound);
}

function failure(
  input: ActiveCheckpointProjectionInput,
  requestedScale: BinaryScale,
  reason: ActiveCheckpointProjectionFailureReason,
  message: string,
): UnsupportedActiveCheckpointProjection {
  return {
    supported: false,
    reason,
    message,
    checkpointId: input.checkpoint.id,
    sceneKind: input.scene.kind,
    requestedScale: normalizeBinaryScale(requestedScale),
  };
}
