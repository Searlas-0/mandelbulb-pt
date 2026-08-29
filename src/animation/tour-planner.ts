import {
  binaryScaleToLog2,
  cloneCameraStateV2,
  normalizeBinaryScale,
  normalizeQuaternion,
  validateCameraStateV2,
  type BinaryScale,
  type CameraStateV2,
  type Quaternion,
} from '../camera/exact';
import {
  CAMERA_PATH_V3_DEFAULT_FRAME_RATE,
  CAMERA_PATH_V3_MAX_BANK_DEGREES,
  clonePrecisionCheckpointV3,
  createCameraPathV3,
  interpolateExactCameraV3,
  type CameraPathFrameV3,
  type CameraPathV3,
  type PrecisionCheckpointV3,
} from './path-v3';

export const AUTO_TOUR_MIN_DURATION_SECONDS = 2;
export const AUTO_TOUR_MAX_DURATION_SECONDS = 180;
export const AUTO_TOUR_DEFAULT_SECONDS_PER_OCTAVE = 1.15;
export const AUTO_TOUR_DEFAULT_HORIZON_OCTAVES = 1.5;
export const AUTO_TOUR_DEFAULT_MAX_HORIZON_SECONDS = 4;

export type AutoTourSeed = number | string;

/** Normalized viewport coordinates with the origin at the top left. */
export interface NormalizedFeatureBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface AutoTourSpec {
  readonly start: CameraStateV2;
  /** A smaller binary scale means a deeper requested view. */
  readonly finalDepth: BinaryScale;
  readonly durationSeconds?: number | 'auto';
  readonly frameRate?: number;
  readonly seed?: AutoTourSeed;
  readonly secondsPerOctave?: number;
  readonly horizonOctaves?: number;
  readonly maxHorizonSeconds?: number;
  /** Camera clearance in the provider's explorer-scale-local units. */
  readonly clearanceRadius?: number;
  /** Upper bound for temporary cinematic roll; always clamped to ten degrees. */
  readonly maxBankDegrees?: number;
  readonly nextFeatureBox?: NormalizedFeatureBox;
  readonly checkpoint?: PrecisionCheckpointV3;
}

export interface ResolvedAutoTourSpec {
  readonly start: CameraStateV2;
  readonly finalDepth: BinaryScale;
  readonly durationSeconds: number;
  readonly durationWasAutomatic: boolean;
  readonly frameRate: number;
  readonly seed: number;
  readonly secondsPerOctave: number;
  readonly horizonOctaves: number;
  readonly maxHorizonSeconds: number;
  readonly clearanceRadius: number;
  readonly maxBankDegrees: number;
  readonly nextFeatureBox?: NormalizedFeatureBox;
  readonly checkpoint: PrecisionCheckpointV3;
}

export interface NavigationFeatureCandidate {
  readonly id: string;
  /** Exact desired short-horizon pose. Its scale is replaced by planner progress. */
  readonly pose: CameraStateV2;
  readonly screenPosition: readonly [number, number];
  readonly screenBounds?: NormalizedFeatureBox;
  readonly depthProgress: number;
  readonly detail: number;
  readonly clearance: number;
  readonly continuity?: number;
  readonly occlusionRisk?: number;
  readonly suggestedBankDegrees?: number;
}

export interface NavigationFieldRequest {
  readonly camera: CameraStateV2;
  readonly checkpoint: PrecisionCheckpointV3;
  readonly targetDepth: BinaryScale;
  readonly remainingDepthOctaves: number;
  readonly nextFeatureBox?: NormalizedFeatureBox;
  readonly signal?: AbortSignal;
}

export interface NavigationField {
  readonly candidates: readonly NavigationFeatureCandidate[];
}

export interface SweepValidationRequest {
  readonly candidate: NavigationFeatureCandidate;
  readonly checkpoint: PrecisionCheckpointV3;
  readonly frames: readonly CameraPathFrameV3[];
  readonly requiredClearance: number;
  readonly signal?: AbortSignal;
}

export interface SweepValidationResult {
  readonly safe: boolean;
  readonly minimumClearance: number;
  readonly unknownSamples?: number;
  readonly reason?: string;
}

/** Geometry access stays replaceable: GPU, Worker, or native providers can implement it. */
export interface NavigationFieldProvider {
  sampleNavigationField(request: NavigationFieldRequest): Promise<NavigationField>;
  validateSweep(request: SweepValidationRequest): Promise<SweepValidationResult>;
}

export type TourSegmentPlan =
  | {
      readonly kind: 'complete' | 'checkpoint-required';
      readonly path: CameraPathV3;
      readonly candidate: null;
      readonly candidateScore: null;
      readonly validation: null;
      readonly reachedFinalDepth: boolean;
    }
  | {
      readonly kind: 'segment';
      readonly path: CameraPathV3;
      readonly candidate: NavigationFeatureCandidate;
      readonly candidateScore: number;
      readonly validation: SweepValidationResult;
      readonly reachedFinalDepth: boolean;
    };

export interface ScoredNavigationFeature {
  readonly candidate: NavigationFeatureCandidate;
  readonly score: number;
}

export class TourPlanningError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'TourPlanningError';
  }
}

export function resolveAutoTourSpec(spec: AutoTourSpec): ResolvedAutoTourSpec {
  const start = cloneCameraStateV2(validateCameraStateV2(spec.start));
  const finalDepth = normalizeBinaryScale(spec.finalDepth);
  const startDepthLog2 = binaryScaleToLog2(start.explorerScale);
  const finalDepthLog2 = binaryScaleToLog2(finalDepth);
  if (finalDepthLog2 > startDepthLog2 + 1e-12) {
    throw new TourPlanningError('Auto-tour finalDepth must be at least as deep as its start scale.');
  }

  const frameRate = positiveInteger(
    spec.frameRate ?? CAMERA_PATH_V3_DEFAULT_FRAME_RATE,
    'Auto-tour frameRate',
    240,
  );
  const secondsPerOctave = positiveFinite(
    spec.secondsPerOctave ?? AUTO_TOUR_DEFAULT_SECONDS_PER_OCTAVE,
    'Auto-tour secondsPerOctave',
  );
  const depthOctaves = Math.max(0, startDepthLog2 - finalDepthLog2);
  const durationWasAutomatic = spec.durationSeconds === undefined || spec.durationSeconds === 'auto';
  const durationSeconds = durationWasAutomatic
    ? clamp(
        AUTO_TOUR_MIN_DURATION_SECONDS + depthOctaves * secondsPerOctave,
        AUTO_TOUR_MIN_DURATION_SECONDS,
        AUTO_TOUR_MAX_DURATION_SECONDS,
      )
    : positiveFinite(spec.durationSeconds, 'Auto-tour durationSeconds');
  if (durationSeconds > 3_600) {
    throw new TourPlanningError('Auto-tour durationSeconds cannot exceed one hour.');
  }

  const horizonOctaves = positiveFinite(
    spec.horizonOctaves ?? AUTO_TOUR_DEFAULT_HORIZON_OCTAVES,
    'Auto-tour horizonOctaves',
  );
  const maxHorizonSeconds = positiveFinite(
    spec.maxHorizonSeconds ?? AUTO_TOUR_DEFAULT_MAX_HORIZON_SECONDS,
    'Auto-tour maxHorizonSeconds',
  );
  const clearanceRadius = nonNegativeFinite(
    spec.clearanceRadius ?? 0,
    'Auto-tour clearanceRadius',
  );
  const maxBankDegrees = clamp(
    nonNegativeFinite(spec.maxBankDegrees ?? 7.5, 'Auto-tour maxBankDegrees'),
    0,
    CAMERA_PATH_V3_MAX_BANK_DEGREES,
  );
  const nextFeatureBox = spec.nextFeatureBox === undefined
    ? undefined
    : normalizeFeatureBox(spec.nextFeatureBox);
  const seed = normalizeTourSeed(spec.seed ?? 0x6d2b79f5);
  const checkpoint = spec.checkpoint === undefined
    ? defaultCheckpoint(start, finalDepth, seed)
    : normalizePlannerCheckpoint(spec.checkpoint);

  return {
    start,
    finalDepth,
    durationSeconds,
    durationWasAutomatic,
    frameRate,
    seed,
    secondsPerOctave,
    horizonOctaves,
    maxHorizonSeconds,
    clearanceRadius,
    maxBankDegrees,
    ...(nextFeatureBox === undefined ? {} : { nextFeatureBox }),
    checkpoint,
  };
}

export function automaticTourDurationSeconds(
  start: BinaryScale,
  finalDepth: BinaryScale,
  secondsPerOctave = AUTO_TOUR_DEFAULT_SECONDS_PER_OCTAVE,
): number {
  const startLog2 = binaryScaleToLog2(start);
  const finalLog2 = binaryScaleToLog2(finalDepth);
  if (finalLog2 > startLog2 + 1e-12) {
    throw new TourPlanningError('Automatic duration needs a final scale no larger than its start scale.');
  }
  return clamp(
    AUTO_TOUR_MIN_DURATION_SECONDS
      + Math.max(0, startLog2 - finalLog2)
      * positiveFinite(secondsPerOctave, 'Auto-tour secondsPerOctave'),
    AUTO_TOUR_MIN_DURATION_SECONDS,
    AUTO_TOUR_MAX_DURATION_SECONDS,
  );
}

/** Stable scoring: no mutable RNG state and deterministic tie-breaking by id. */
export function scoreNavigationFeature(
  candidate: NavigationFeatureCandidate,
  options: {
    readonly seed?: AutoTourSeed;
    readonly nextFeatureBox?: NormalizedFeatureBox;
  } = {},
): number {
  validateCandidateMetadata(candidate);
  const seed = normalizeTourSeed(options.seed ?? 0);
  const box = options.nextFeatureBox === undefined
    ? undefined
    : normalizeFeatureBox(options.nextFeatureBox);
  const boxBias = box === undefined ? 0 : featureBoxBias(candidate, box);
  const jitter = deterministicUnit(seed, candidate.id) * 0.01;
  return clamp01(candidate.depthProgress) * 4
    + clamp01(candidate.detail) * 2
    + clamp01(candidate.clearance) * 3
    + clamp01(candidate.continuity ?? 0.5) * 1.5
    - clamp01(candidate.occlusionRisk ?? 0) * 4
    + boxBias * 3
    + jitter;
}

export function rankNavigationFeatures(
  candidates: readonly NavigationFeatureCandidate[],
  options: {
    readonly seed?: AutoTourSeed;
    readonly nextFeatureBox?: NormalizedFeatureBox;
  } = {},
): readonly ScoredNavigationFeature[] {
  return candidates
    .map((candidate) => ({
      candidate,
      score: scoreNavigationFeature(candidate, options),
    }))
    .sort((left, right) => {
      const scoreOrder = right.score - left.score;
      if (Math.abs(scoreOrder) > 1e-12) {
        return scoreOrder;
      }
      return left.candidate.id < right.candidate.id
        ? -1
        : left.candidate.id > right.candidate.id
          ? 1
          : 0;
    });
}

export async function planAutoTourSegment(
  spec: AutoTourSpec,
  provider: NavigationFieldProvider,
  signal?: AbortSignal,
): Promise<TourSegmentPlan> {
  const resolved = resolveAutoTourSpec(spec);
  throwIfAborted(signal);
  const currentLog2 = binaryScaleToLog2(resolved.start.explorerScale);
  const finalLog2 = binaryScaleToLog2(resolved.finalDepth);
  const remainingDepthOctaves = Math.max(0, currentLog2 - finalLog2);
  if (remainingDepthOctaves <= 1e-12) {
    return terminalPlan('complete', resolved, true);
  }

  const directFloorLog2 = binaryScaleToLog2(resolved.checkpoint.directScaleFloor);
  if (currentLog2 < directFloorLog2 - 1e-12) {
    return terminalPlan('checkpoint-required', resolved, false);
  }
  const deepestPermittedLog2 = Math.max(finalLog2, directFloorLog2);
  const requestedTargetLog2 = currentLog2 - Math.min(
    remainingDepthOctaves,
    resolved.horizonOctaves,
  );
  const targetLog2 = Math.max(deepestPermittedLog2, requestedTargetLog2);
  if (targetLog2 >= currentLog2 - 1e-12) {
    return terminalPlan('checkpoint-required', resolved, false);
  }
  const targetDepth = binaryScaleAtLog2(targetLog2);

  const field = await provider.sampleNavigationField({
    camera: cloneCameraStateV2(resolved.start),
    checkpoint: clonePrecisionCheckpointV3(resolved.checkpoint),
    targetDepth,
    remainingDepthOctaves,
    ...(resolved.nextFeatureBox === undefined
      ? {}
      : { nextFeatureBox: resolved.nextFeatureBox }),
    ...(signal === undefined ? {} : { signal }),
  });
  throwIfAborted(signal);
  if (field.candidates.length === 0) {
    throw new TourPlanningError('The navigation field did not provide any feature candidates.');
  }

  const ranked = rankNavigationFeatures(field.candidates, {
    seed: resolved.seed,
    ...(resolved.nextFeatureBox === undefined
      ? {}
      : { nextFeatureBox: resolved.nextFeatureBox }),
  });
  const rejectedReasons: string[] = [];
  for (const scored of ranked) {
    throwIfAborted(signal);
    const path = createCandidateSegment(resolved, scored.candidate, targetDepth);
    const validation = await provider.validateSweep({
      candidate: cloneCandidate(scored.candidate),
      checkpoint: clonePrecisionCheckpointV3(resolved.checkpoint),
      frames: path.frames,
      requiredClearance: resolved.clearanceRadius,
      ...(signal === undefined ? {} : { signal }),
    });
    throwIfAborted(signal);
    const unknownSamples = validation.unknownSamples ?? 0;
    const minimumClearance = Number.isFinite(validation.minimumClearance)
      ? validation.minimumClearance
      : Number.NEGATIVE_INFINITY;
    if (
      validation.safe
      && unknownSamples === 0
      && minimumClearance >= resolved.clearanceRadius
    ) {
      return {
        kind: 'segment',
        path,
        candidate: cloneCandidate(scored.candidate),
        candidateScore: scored.score,
        validation: { ...validation },
        reachedFinalDepth: targetLog2 <= finalLog2 + 1e-12,
      };
    }
    rejectedReasons.push(validation.reason ?? `${scored.candidate.id} failed its clearance sweep`);
  }

  throw new TourPlanningError(
    `No feature candidate produced a safe short-horizon path: ${rejectedReasons.join('; ')}.`,
  );
}

export function minimumJerkAmount(value: number): number {
  const amount = clamp(value, 0, 1);
  const squared = amount * amount;
  const cubed = squared * amount;
  return 10 * cubed - 15 * cubed * amount + 6 * cubed * squared;
}

function createCandidateSegment(
  spec: ResolvedAutoTourSpec,
  candidate: NavigationFeatureCandidate,
  targetDepth: BinaryScale,
): CameraPathV3 {
  validateCandidateMetadata(candidate);
  const candidatePose = validateCameraStateV2(candidate.pose);
  const target: CameraStateV2 = {
    ...cloneCameraStateV2(candidatePose),
    explorerScale: normalizeBinaryScale(targetDepth),
  };
  const currentLog2 = binaryScaleToLog2(spec.start.explorerScale);
  const finalLog2 = binaryScaleToLog2(spec.finalDepth);
  const targetLog2 = binaryScaleToLog2(targetDepth);
  const totalDepth = Math.max(1e-12, currentLog2 - finalLog2);
  const segmentDepth = Math.max(0, currentLog2 - targetLog2);
  const proportionalDuration = spec.durationSeconds * (segmentDepth / totalDepth);
  const requestedDuration = Math.min(
    spec.maxHorizonSeconds,
    Math.max(0.5, proportionalDuration),
  );
  const intervalCount = Math.max(1, Math.round(requestedDuration * spec.frameRate));
  const bankTarget = candidate.suggestedBankDegrees === undefined
    ? (0.5 - candidate.screenPosition[0]) * 2 * spec.maxBankDegrees
    : clamp(
        candidate.suggestedBankDegrees,
        -spec.maxBankDegrees,
        spec.maxBankDegrees,
      );
  const frames: CameraPathFrameV3[] = [];

  for (let frameIndex = 0; frameIndex <= intervalCount; frameIndex += 1) {
    const linearAmount = frameIndex / intervalCount;
    const amount = minimumJerkAmount(linearAmount);
    const interpolated = interpolateExactCameraV3(spec.start, target, amount);
    const bankDegrees = clamp(
      bankTarget * Math.sin(Math.PI * linearAmount),
      -CAMERA_PATH_V3_MAX_BANK_DEGREES,
      CAMERA_PATH_V3_MAX_BANK_DEGREES,
    );
    frames.push({
      frameIndex,
      checkpointId: spec.checkpoint.id,
      camera: {
        ...interpolated,
        orientation: applyLocalCameraBank(interpolated.orientation, bankDegrees),
      },
      ...(Math.abs(bankDegrees) < 1e-12 ? {} : { bankDegrees }),
    });
  }

  return createCameraPathV3(frames, {
    frameRate: spec.frameRate,
    finalDepth: spec.finalDepth,
    checkpoints: [spec.checkpoint],
  });
}

function terminalPlan(
  kind: 'complete' | 'checkpoint-required',
  spec: ResolvedAutoTourSpec,
  reachedFinalDepth: boolean,
): TourSegmentPlan {
  const path = createCameraPathV3([
    {
      frameIndex: 0,
      checkpointId: spec.checkpoint.id,
      camera: spec.start,
    },
  ], {
    frameRate: spec.frameRate,
    finalDepth: spec.finalDepth,
    checkpoints: [spec.checkpoint],
  });
  return {
    kind,
    path,
    candidate: null,
    candidateScore: null,
    validation: null,
    reachedFinalDepth,
  };
}

function applyLocalCameraBank(orientation: Quaternion, bankDegrees: number): Quaternion {
  if (Math.abs(bankDegrees) < 1e-12) {
    return normalizeQuaternion(orientation);
  }
  const halfAngle = bankDegrees * (Math.PI / 360);
  const localForwardRoll: Quaternion = [0, 0, -Math.sin(halfAngle), Math.cos(halfAngle)];
  return normalizeQuaternion(multiplyQuaternions(orientation, localForwardRoll));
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

function defaultCheckpoint(
  start: CameraStateV2,
  finalDepth: BinaryScale,
  seed: number,
): PrecisionCheckpointV3 {
  return {
    id: `auto-${seed.toString(16).padStart(8, '0')}`,
    activationFrameIndex: 0,
    origin: start.position,
    chartScale: start.explorerScale,
    directScaleFloor: finalDepth,
    source: 'initial',
  };
}

function normalizePlannerCheckpoint(checkpoint: PrecisionCheckpointV3): PrecisionCheckpointV3 {
  const normalized = clonePrecisionCheckpointV3(checkpoint);
  if (normalized.activationFrameIndex !== 0) {
    throw new TourPlanningError('A short-horizon planner checkpoint must activate at frame zero.');
  }
  return normalized;
}

function cloneCandidate(candidate: NavigationFeatureCandidate): NavigationFeatureCandidate {
  return {
    id: candidate.id,
    pose: cloneCameraStateV2(candidate.pose),
    screenPosition: [candidate.screenPosition[0], candidate.screenPosition[1]],
    ...(candidate.screenBounds === undefined
      ? {}
      : { screenBounds: { ...candidate.screenBounds } }),
    depthProgress: candidate.depthProgress,
    detail: candidate.detail,
    clearance: candidate.clearance,
    ...(candidate.continuity === undefined ? {} : { continuity: candidate.continuity }),
    ...(candidate.occlusionRisk === undefined ? {} : { occlusionRisk: candidate.occlusionRisk }),
    ...(candidate.suggestedBankDegrees === undefined
      ? {}
      : { suggestedBankDegrees: candidate.suggestedBankDegrees }),
  };
}

function validateCandidateMetadata(candidate: NavigationFeatureCandidate): void {
  if (candidate.id.trim().length === 0) {
    throw new TourPlanningError('Navigation feature ids cannot be empty.');
  }
  validateCameraStateV2(candidate.pose);
  if (
    candidate.screenPosition.length !== 2
    || !candidate.screenPosition.every((component) => Number.isFinite(component))
    || candidate.screenPosition.some((component) => component < 0 || component > 1)
  ) {
    throw new TourPlanningError('Feature screen positions must be normalized viewport coordinates.');
  }
  const metrics = [
    candidate.depthProgress,
    candidate.detail,
    candidate.clearance,
    candidate.continuity ?? 0.5,
    candidate.occlusionRisk ?? 0,
  ];
  if (!metrics.every(Number.isFinite)) {
    throw new TourPlanningError('Navigation feature metrics must all be finite.');
  }
  if (candidate.screenBounds !== undefined) {
    normalizeFeatureBox(candidate.screenBounds);
  }
  if (
    candidate.suggestedBankDegrees !== undefined
    && !Number.isFinite(candidate.suggestedBankDegrees)
  ) {
    throw new TourPlanningError('A feature bank suggestion must be finite.');
  }
}

function normalizeFeatureBox(box: NormalizedFeatureBox): NormalizedFeatureBox {
  const values = [box.left, box.top, box.right, box.bottom];
  if (
    !values.every(Number.isFinite)
    || values.some((value) => value < 0 || value > 1)
    || box.left > box.right
    || box.top > box.bottom
  ) {
    throw new TourPlanningError('Feature boxes must be ordered normalized viewport coordinates.');
  }
  return { ...box };
}

function featureBoxBias(
  candidate: NavigationFeatureCandidate,
  preferred: NormalizedFeatureBox,
): number {
  if (candidate.screenBounds !== undefined) {
    const candidateBox = normalizeFeatureBox(candidate.screenBounds);
    const intersectionWidth = Math.max(
      0,
      Math.min(candidateBox.right, preferred.right) - Math.max(candidateBox.left, preferred.left),
    );
    const intersectionHeight = Math.max(
      0,
      Math.min(candidateBox.bottom, preferred.bottom) - Math.max(candidateBox.top, preferred.top),
    );
    const intersection = intersectionWidth * intersectionHeight;
    const candidateArea = (candidateBox.right - candidateBox.left)
      * (candidateBox.bottom - candidateBox.top);
    const preferredArea = (preferred.right - preferred.left)
      * (preferred.bottom - preferred.top);
    const union = candidateArea + preferredArea - intersection;
    if (union > 0 && intersection > 0) {
      return intersection / union;
    }
  }

  const [x, y] = candidate.screenPosition;
  const dx = x < preferred.left
    ? preferred.left - x
    : x > preferred.right
      ? x - preferred.right
      : 0;
  const dy = y < preferred.top
    ? preferred.top - y
    : y > preferred.bottom
      ? y - preferred.bottom
      : 0;
  if (dx === 0 && dy === 0) {
    return 1;
  }
  return Math.max(0, 1 - Math.hypot(dx, dy) * 4);
}

function normalizeTourSeed(seed: AutoTourSeed): number {
  if (typeof seed === 'number') {
    if (!Number.isFinite(seed)) {
      throw new TourPlanningError('Auto-tour seed must be finite.');
    }
    return Math.trunc(seed) >>> 0;
  }
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function deterministicUnit(seed: number, id: string): number {
  let value = seed ^ normalizeTourSeed(id);
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  value ^= value >>> 16;
  return (value >>> 0) / 0x1_0000_0000;
}

function binaryScaleAtLog2(log2Scale: number): BinaryScale {
  if (!Number.isFinite(log2Scale)) {
    throw new TourPlanningError('A planned binary depth must be finite.');
  }
  const octave = Math.floor(log2Scale + 0.5);
  return normalizeBinaryScale({ octave, fraction: log2Scale - octave });
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  signal?.throwIfAborted();
}

function positiveInteger(value: number, label: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new TourPlanningError(`${label} must be an integer from 1 through ${maximum}.`);
  }
  return value;
}

function positiveFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TourPlanningError(`${label} must be finite and greater than zero.`);
  }
  return value;
}

function nonNegativeFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TourPlanningError(`${label} must be finite and non-negative.`);
  }
  return value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
