import {
  addDyadic,
  adjustBinaryScale,
  binaryScaleToLog2,
  cloneCameraStateV2,
  cloneExactVec3,
  compareBinaryScales,
  normalizeBinaryScale,
  normalizeDyadic,
  normalizeQuaternion,
  numberToDyadic,
  validateCameraStateV2,
  type BinaryScale,
  type CameraStateV2,
  type DyadicJSON,
  type ExactVec3,
  type Quaternion,
} from '../camera/exact';
import {
  DEFAULT_CAMERA_PATH_SCENE_V2,
  migrateCameraPathV1ToV2,
  validateCameraPathV2,
} from './path-v2';
import type {
  AnyCameraPath,
  CameraPathJsonValue,
  CameraPathSceneSnapshotV2,
  CameraPathV1,
  CameraPathV2,
} from './types';

export const CAMERA_PATH_V3_VERSION = 3 as const;
export const CAMERA_PATH_V3_DEFAULT_FRAME_RATE = 30;
export const CAMERA_PATH_V3_MAX_BANK_DEGREES = 10;

export type PrecisionCheckpointSourceV3 = 'initial' | 'stationary-projection';
export type CameraPathFrameProvenanceV3 =
  | 'native-v3'
  | 'migrated-v1'
  | 'migrated-v2';

/**
 * A camera-centred chart that can be traversed directly without rebuilding its
 * stationary high-precision reference. `directScaleFloor` marks the deepest
 * scale for which that promise remains valid.
 */
export interface PrecisionCheckpointV3 {
  readonly id: string;
  readonly activationFrameIndex: number;
  readonly origin: ExactVec3;
  readonly chartScale: BinaryScale;
  readonly focus?: ExactVec3;
  readonly directScaleFloor: BinaryScale;
  readonly source: PrecisionCheckpointSourceV3;
  readonly projectedFrom?: string;
  readonly precisionBits?: number;
}

/** One exact output pose, associated with the chart used to render it. */
export interface CameraPathFrameV3 {
  readonly frameIndex: number;
  readonly checkpointId: string;
  readonly camera: CameraStateV2;
  /** Explicitly identifies frames imported from older path formats. */
  readonly provenance?: CameraPathFrameProvenanceV3;
  /** Cinematic roll applied to this pose. Always bounded to ten degrees. */
  readonly bankDegrees?: number;
  readonly cut?: boolean;
  readonly settling?: boolean;
}

/**
 * V3 keeps exact direct poses and explicit precision-cell transitions. The
 * final depth is a goal and need not have been reached by a partial segment.
 */
export interface CameraPathV3 {
  readonly version: typeof CAMERA_PATH_V3_VERSION;
  readonly frameRate: number;
  readonly durationSeconds: number;
  readonly finalDepth: BinaryScale;
  readonly scene?: CameraPathSceneSnapshotV2;
  readonly checkpoints: readonly PrecisionCheckpointV3[];
  readonly frames: readonly CameraPathFrameV3[];
}

export interface CreateCameraPathV3Options {
  readonly frameRate?: number;
  readonly durationSeconds?: number;
  readonly finalDepth: BinaryScale;
  readonly scene?: CameraPathSceneSnapshotV2;
  readonly checkpoints: readonly PrecisionCheckpointV3[];
}

export interface MigrateCameraPathV3Options {
  readonly finalDepth?: BinaryScale;
  readonly directScaleFloor?: BinaryScale;
  readonly checkpointId?: string;
}

export interface MigrateCameraPathV1ToV3Options extends MigrateCameraPathV3Options {
  readonly scene?: CameraPathSceneSnapshotV2;
}

export type AnyCameraPathThroughV3 = AnyCameraPath | CameraPathV3;

export class CameraPathV3ValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'CameraPathV3ValidationError';
  }
}

export function createCameraPathV3(
  frames: readonly CameraPathFrameV3[],
  options: CreateCameraPathV3Options,
): CameraPathV3 {
  const frameRate = normalizeFrameRate(
    options.frameRate ?? CAMERA_PATH_V3_DEFAULT_FRAME_RATE,
  );
  if (frames.length === 0) {
    throw new CameraPathV3ValidationError('A V3 camera path requires at least one frame.');
  }
  if (!Number.isSafeInteger(frames.length)) {
    throw new CameraPathV3ValidationError('The V3 frame count exceeds the safe integer range.');
  }

  const checkpoints = normalizeCheckpoints(options.checkpoints, frames.length);
  const activeCheckpointByFrame = resolveActiveCheckpoints(checkpoints, frames.length);
  const normalizedFrames = frames.map((frame, index): CameraPathFrameV3 => {
    if (frame.frameIndex !== index) {
      throw new CameraPathV3ValidationError('V3 frame indices must be contiguous from zero.');
    }
    const activeCheckpoint = activeCheckpointByFrame[index];
    if (activeCheckpoint === undefined || frame.checkpointId !== activeCheckpoint.id) {
      throw new CameraPathV3ValidationError(
        `Frame ${index} must reference active checkpoint ${activeCheckpoint?.id ?? 'none'}.`,
      );
    }
    const bankDegrees = normalizeBankDegrees(frame.bankDegrees ?? 0);
    const provenance = normalizeFrameProvenance(frame.provenance ?? 'native-v3');
    return {
      frameIndex: index,
      checkpointId: frame.checkpointId,
      camera: cloneCameraStateV2(validateCameraStateV2(frame.camera)),
      provenance,
      ...(bankDegrees === 0 ? {} : { bankDegrees }),
      ...(frame.cut ? { cut: true } : {}),
      ...(frame.settling ? { settling: true } : {}),
    };
  });

  const minimumDuration = (normalizedFrames.length - 1) / frameRate;
  const maximumDuration = normalizedFrames.length / frameRate;
  const durationSeconds = options.durationSeconds ?? minimumDuration;
  if (
    !Number.isFinite(durationSeconds)
    || durationSeconds < minimumDuration - 1e-9
    || durationSeconds > maximumDuration + 1e-9
  ) {
    throw new CameraPathV3ValidationError(
      'V3 duration must cover its final frame without exceeding one frame interval.',
    );
  }

  return {
    version: CAMERA_PATH_V3_VERSION,
    frameRate,
    durationSeconds: Math.max(0, durationSeconds),
    finalDepth: normalizeBinaryScale(options.finalDepth),
    ...(options.scene === undefined ? {} : { scene: cloneSceneSnapshot(options.scene) }),
    checkpoints,
    frames: normalizedFrames,
  };
}

export function validateCameraPathV3(path: CameraPathV3): CameraPathV3 {
  if (path.version !== CAMERA_PATH_V3_VERSION) {
    throw new CameraPathV3ValidationError(`Unsupported V3 path version: ${String(path.version)}.`);
  }
  const normalized = createCameraPathV3(path.frames, {
    frameRate: path.frameRate,
    durationSeconds: path.durationSeconds,
    finalDepth: path.finalDepth,
    ...(path.scene === undefined ? {} : { scene: path.scene }),
    checkpoints: path.checkpoints,
  });
  return normalized;
}

export function sampleCameraPathV3(
  path: CameraPathV3,
  requestedTimeSeconds: number,
): CameraPathFrameV3 {
  const normalized = validateCameraPathV3(path);
  const time = Number.isFinite(requestedTimeSeconds)
    ? Math.min(normalized.durationSeconds, Math.max(0, requestedTimeSeconds))
    : 0;
  const frameIndex = Math.min(
    normalized.frames.length - 1,
    Math.floor(time * normalized.frameRate + 1e-9),
  );
  const frame = normalized.frames[frameIndex];
  if (frame === undefined) {
    throw new CameraPathV3ValidationError('A V3 camera path requires at least one frame.');
  }
  return cloneCameraPathFrameV3(frame);
}

export function cloneCameraPathFrameV3(frame: CameraPathFrameV3): CameraPathFrameV3 {
  return {
    frameIndex: frame.frameIndex,
    checkpointId: frame.checkpointId,
    camera: cloneCameraStateV2(frame.camera),
    provenance: frame.provenance ?? 'native-v3',
    ...(frame.bankDegrees === undefined ? {} : { bankDegrees: frame.bankDegrees }),
    ...(frame.cut ? { cut: true } : {}),
    ...(frame.settling ? { settling: true } : {}),
  };
}

export function clonePrecisionCheckpointV3(
  checkpoint: PrecisionCheckpointV3,
): PrecisionCheckpointV3 {
  return {
    id: checkpoint.id,
    activationFrameIndex: checkpoint.activationFrameIndex,
    origin: cloneExactVec3(checkpoint.origin),
    chartScale: normalizeBinaryScale(checkpoint.chartScale),
    ...(checkpoint.focus === undefined ? {} : { focus: cloneExactVec3(checkpoint.focus) }),
    directScaleFloor: normalizeBinaryScale(checkpoint.directScaleFloor),
    source: checkpoint.source,
    ...(checkpoint.projectedFrom === undefined
      ? {}
      : { projectedFrom: checkpoint.projectedFrom }),
    ...(checkpoint.precisionBits === undefined
      ? {}
      : { precisionBits: checkpoint.precisionBits }),
  };
}

/**
 * Lossless V2 upgrade: exact dyadic poses and the complete scene/chart snapshot
 * are cloned directly. No legacy-number projection occurs.
 */
export function migrateCameraPathV2ToV3(
  path: CameraPathV2,
  options: MigrateCameraPathV3Options = {},
): CameraPathV3 {
  return migrateValidatedV2ToV3(
    validateCameraPathV2(path),
    'migrated-v2',
    options,
  );
}

/**
 * Upgrades V1 through its existing fixed-rate direct-pose adapter. Every frame
 * remains marked as V1-derived because its source coordinates were binary64.
 */
export function migrateCameraPathV1ToV3(
  path: CameraPathV1,
  options: MigrateCameraPathV1ToV3Options = {},
): CameraPathV3 {
  const scene = options.scene ?? DEFAULT_CAMERA_PATH_SCENE_V2;
  return migrateValidatedV2ToV3(
    migrateCameraPathV1ToV2(path, scene),
    'migrated-v1',
    options,
  );
}

/** Normalizes V3 or performs a one-way V1/V2 upgrade without a lossy inverse. */
export function upgradeCameraPathToV3(
  path: AnyCameraPathThroughV3,
  options: MigrateCameraPathV1ToV3Options = {},
): CameraPathV3 {
  if (path.version === CAMERA_PATH_V3_VERSION) {
    return validateCameraPathV3(path);
  }
  return path.version === 2
    ? migrateCameraPathV2ToV3(path, options)
    : migrateCameraPathV1ToV3(path, options);
}

/** Exact affine interpolation; absolute positions are never converted to Number. */
export function interpolateExactCameraV3(
  from: CameraStateV2,
  to: CameraStateV2,
  amount: number,
): CameraStateV2 {
  const start = validateCameraStateV2(from);
  const end = validateCameraStateV2(to);
  const t = clampFinite(amount, 0, 1);
  return {
    position: interpolateExactVec3(start.position, end.position, t),
    orientation: slerpQuaternion(start.orientation, end.orientation, t),
    explorerScale: adjustBinaryScale(
      start.explorerScale,
      (binaryScaleToLog2(end.explorerScale) - binaryScaleToLog2(start.explorerScale)) * t,
    ),
    movementRate: start.movementRate + (end.movementRate - start.movementRate) * t,
  };
}

export function interpolateExactVec3(
  from: ExactVec3,
  to: ExactVec3,
  amount: number,
): ExactVec3 {
  const t = numberToDyadic(clampFinite(amount, 0, 1));
  return [
    interpolateDyadic(from[0], to[0], t),
    interpolateDyadic(from[1], to[1], t),
    interpolateDyadic(from[2], to[2], t),
  ];
}

export function slerpQuaternion(
  from: Quaternion,
  to: Quaternion,
  amount: number,
): Quaternion {
  const start = normalizeQuaternion(from);
  let end = normalizeQuaternion(to);
  const t = clampFinite(amount, 0, 1);
  let dot = quaternionDot(start, end);
  if (dot < 0) {
    end = end.map((component) => -component) as unknown as Quaternion;
    dot = -dot;
  }
  dot = Math.min(1, Math.max(-1, dot));

  if (dot > 0.9995) {
    return normalizeQuaternion(start.map(
      (component, index) => component + ((end[index] ?? component) - component) * t,
    ) as unknown as Quaternion);
  }

  const theta = Math.acos(dot);
  const sine = Math.sin(theta);
  const fromWeight = Math.sin((1 - t) * theta) / sine;
  const toWeight = Math.sin(t * theta) / sine;
  return normalizeQuaternion(start.map(
    (component, index) => component * fromWeight + (end[index] ?? 0) * toWeight,
  ) as unknown as Quaternion);
}

function migrateValidatedV2ToV3(
  path: CameraPathV2,
  provenance: Extract<CameraPathFrameProvenanceV3, 'migrated-v1' | 'migrated-v2'>,
  options: MigrateCameraPathV3Options,
): CameraPathV3 {
  const firstFrame = path.frames[0];
  if (firstFrame === undefined) {
    throw new CameraPathV3ValidationError('A migrated path requires at least one frame.');
  }
  const finalDepth = normalizeBinaryScale(
    options.finalDepth ?? deepestFrameScale(path.frames.map((frame) => frame.camera)),
  );
  const chart = path.scene.chart;
  const checkpoint: PrecisionCheckpointV3 = {
    id: options.checkpointId ?? `${provenance}-cell-0`,
    activationFrameIndex: 0,
    origin: chart?.origin ?? firstFrame.camera.position,
    chartScale: chart?.scale ?? firstFrame.camera.explorerScale,
    ...(chart?.focus === undefined ? {} : { focus: chart.focus }),
    directScaleFloor: options.directScaleFloor ?? finalDepth,
    source: 'initial',
  };
  return createCameraPathV3(
    path.frames.map((frame): CameraPathFrameV3 => ({
      frameIndex: frame.frameIndex,
      checkpointId: checkpoint.id,
      camera: cloneCameraStateV2(frame.camera),
      provenance,
      ...(frame.cut ? { cut: true } : {}),
      ...(frame.settling ? { settling: true } : {}),
    })),
    {
      frameRate: path.frameRate,
      durationSeconds: path.durationSeconds,
      finalDepth,
      scene: path.scene,
      checkpoints: [checkpoint],
    },
  );
}

function deepestFrameScale(cameras: readonly CameraStateV2[]): BinaryScale {
  const first = cameras[0];
  if (first === undefined) {
    throw new CameraPathV3ValidationError('A migrated path requires at least one camera.');
  }
  let deepest = normalizeBinaryScale(first.explorerScale);
  for (const camera of cameras.slice(1)) {
    if (compareBinaryScales(camera.explorerScale, deepest) < 0) {
      deepest = normalizeBinaryScale(camera.explorerScale);
    }
  }
  return deepest;
}

function normalizeCheckpoints(
  checkpoints: readonly PrecisionCheckpointV3[],
  frameCount: number,
): readonly PrecisionCheckpointV3[] {
  if (checkpoints.length === 0) {
    throw new CameraPathV3ValidationError('A V3 path requires at least one precision checkpoint.');
  }
  const ids = new Set<string>();
  let previousActivation = -1;
  const normalized = checkpoints.map((checkpoint, index): PrecisionCheckpointV3 => {
    if (checkpoint.id.trim().length === 0 || ids.has(checkpoint.id)) {
      throw new CameraPathV3ValidationError('Precision checkpoint ids must be unique and non-empty.');
    }
    if (
      !Number.isSafeInteger(checkpoint.activationFrameIndex)
      || checkpoint.activationFrameIndex < 0
      || checkpoint.activationFrameIndex >= frameCount
      || checkpoint.activationFrameIndex <= previousActivation
    ) {
      throw new CameraPathV3ValidationError(
        'Precision checkpoint activation frames must be strictly increasing path indices.',
      );
    }
    if (index === 0 && checkpoint.activationFrameIndex !== 0) {
      throw new CameraPathV3ValidationError('The first precision checkpoint must activate at frame zero.');
    }
    if (
      checkpoint.source !== 'initial'
      && checkpoint.source !== 'stationary-projection'
    ) {
      throw new CameraPathV3ValidationError('A precision checkpoint has an invalid source.');
    }
    if (checkpoint.source === 'initial' && index !== 0) {
      throw new CameraPathV3ValidationError('Only the first checkpoint may use the initial source.');
    }
    if (checkpoint.source === 'stationary-projection') {
      if (
        checkpoint.projectedFrom === undefined
        || checkpoint.projectedFrom.trim().length === 0
        || checkpoint.projectedFrom === checkpoint.id
        || (index > 0 && !ids.has(checkpoint.projectedFrom))
      ) {
        throw new CameraPathV3ValidationError(
          'A stationary projection must reference an earlier checkpoint.',
        );
      }
    }
    if (
      checkpoint.precisionBits !== undefined
      && (!Number.isSafeInteger(checkpoint.precisionBits) || checkpoint.precisionBits <= 0)
    ) {
      throw new CameraPathV3ValidationError('Checkpoint precisionBits must be a positive integer.');
    }
    ids.add(checkpoint.id);
    previousActivation = checkpoint.activationFrameIndex;
    return clonePrecisionCheckpointV3(checkpoint);
  });
  return normalized;
}

function resolveActiveCheckpoints(
  checkpoints: readonly PrecisionCheckpointV3[],
  frameCount: number,
): readonly PrecisionCheckpointV3[] {
  const active: PrecisionCheckpointV3[] = [];
  let checkpointIndex = 0;
  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    while (
      checkpointIndex + 1 < checkpoints.length
      && checkpoints[checkpointIndex + 1]?.activationFrameIndex === frameIndex
    ) {
      checkpointIndex += 1;
    }
    const checkpoint = checkpoints[checkpointIndex];
    if (checkpoint !== undefined) {
      active.push(checkpoint);
    }
  }
  return active;
}

function interpolateDyadic(
  from: DyadicJSON,
  to: DyadicJSON,
  amount: DyadicJSON,
): DyadicJSON {
  const start = normalizeDyadic(from);
  const end = normalizeDyadic(to);
  const exponent2 = Math.min(start.exponent2, end.exponent2);
  const difference =
    (BigInt(end.coefficient) << BigInt(end.exponent2 - exponent2))
    - (BigInt(start.coefficient) << BigInt(start.exponent2 - exponent2));
  const scaled = multiplyDyadics(
    { coefficient: difference.toString(), exponent2 },
    amount,
  );
  return addDyadic(start, scaled);
}

function multiplyDyadics(first: DyadicJSON, second: DyadicJSON): DyadicJSON {
  const left = normalizeDyadic(first);
  const right = normalizeDyadic(second);
  const exponent2 = left.exponent2 + right.exponent2;
  if (!Number.isSafeInteger(exponent2)) {
    throw new RangeError('Multiplying exact path coordinates overflowed the dyadic exponent.');
  }
  return normalizeDyadic({
    coefficient: (BigInt(left.coefficient) * BigInt(right.coefficient)).toString(),
    exponent2,
  });
}

function quaternionDot(first: Quaternion, second: Quaternion): number {
  return first.reduce(
    (sum, component, index) => sum + component * (second[index] ?? 0),
    0,
  );
}

function normalizeFrameRate(frameRate: number): number {
  if (!Number.isSafeInteger(frameRate) || frameRate <= 0 || frameRate > 240) {
    throw new CameraPathV3ValidationError('V3 frame rate must be an integer from 1 through 240.');
  }
  return frameRate;
}

function normalizeBankDegrees(bankDegrees: number): number {
  if (
    !Number.isFinite(bankDegrees)
    || Math.abs(bankDegrees) > CAMERA_PATH_V3_MAX_BANK_DEGREES + 1e-9
  ) {
    throw new CameraPathV3ValidationError(
      `V3 camera bank cannot exceed ${CAMERA_PATH_V3_MAX_BANK_DEGREES} degrees.`,
    );
  }
  return Math.abs(bankDegrees) < 1e-12 ? 0 : bankDegrees;
}

function normalizeFrameProvenance(
  provenance: CameraPathFrameProvenanceV3,
): CameraPathFrameProvenanceV3 {
  if (
    provenance !== 'native-v3'
    && provenance !== 'migrated-v1'
    && provenance !== 'migrated-v2'
  ) {
    throw new CameraPathV3ValidationError('A V3 frame has invalid migration provenance.');
  }
  return provenance;
}

function cloneSceneSnapshot(scene: CameraPathSceneSnapshotV2): CameraPathSceneSnapshotV2 {
  if (typeof scene.kind !== 'string' || scene.kind.trim().length === 0) {
    throw new CameraPathV3ValidationError('A V3 scene snapshot requires a non-empty kind.');
  }
  if (
    scene.wheelBehavior !== undefined
    && scene.wheelBehavior !== 'shrink-explorer'
    && scene.wheelBehavior !== 'magnify-focus'
  ) {
    throw new CameraPathV3ValidationError('A V3 scene snapshot has an invalid wheel behavior.');
  }
  const chart = scene.chart === undefined
    ? undefined
    : {
        origin: cloneExactVec3(scene.chart.origin),
        scale: normalizeBinaryScale(scene.chart.scale),
        ...(scene.chart.focus === undefined
          ? {}
          : { focus: cloneExactVec3(scene.chart.focus) }),
      };
  return {
    kind: scene.kind,
    parameters: cloneJsonObject(scene.parameters),
    ...(chart === undefined ? {} : { chart }),
    ...(scene.wheelBehavior === undefined ? {} : { wheelBehavior: scene.wheelBehavior }),
  };
}

function cloneJsonObject(
  value: { readonly [key: string]: CameraPathJsonValue },
): { readonly [key: string]: CameraPathJsonValue } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CameraPathV3ValidationError('V3 scene parameters must be a JSON object.');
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
      throw new CameraPathV3ValidationError('V3 scene parameters cannot contain non-finite numbers.');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }
  if (typeof value === 'object') {
    return cloneJsonObject(value as { readonly [key: string]: CameraPathJsonValue });
  }
  throw new CameraPathV3ValidationError('V3 scene parameters must contain JSON values only.');
}

function clampFinite(value: number, minimum: number, maximum: number): number {
  const finite = Number.isFinite(value) ? value : minimum;
  return Math.min(maximum, Math.max(minimum, finite));
}
