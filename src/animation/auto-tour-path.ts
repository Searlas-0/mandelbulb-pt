import {
  adjustBinaryScale,
  binaryScaleToLog2,
  cloneCameraStateV2,
  compareBinaryScales,
  normalizeBinaryScale,
  type BinaryScale,
  type CameraStateV2,
} from '../camera/exact';
import {
  clonePrecisionCheckpointV3,
  createCameraPathV3,
  interpolateExactCameraV3,
  type CameraPathFrameV3,
  type CameraPathV3,
  type PrecisionCheckpointV3,
} from './path-v3';
import {
  planAutoTourSegment,
  resolveAutoTourSpec,
  TourPlanningError,
  type AutoTourSpec,
  type NavigationFieldProvider,
  type ResolvedAutoTourSpec,
} from './tour-planner';

export const AUTO_TOUR_PRECISION_CHECKPOINT_STOPS = 12;
export const AUTO_TOUR_MAX_SEGMENTS = 100_000;

interface PlannedCheckpointCell {
  readonly checkpoint: PrecisionCheckpointV3;
  readonly frames: CameraPathFrameV3[];
}

/**
 * Plans a complete deterministic tour, rebasing the precision chart after at
 * most twelve binary stops and retiming the concatenated segments to exactly
 * the resolved total duration.
 */
export async function planAutoTourPath(
  spec: AutoTourSpec,
  provider: NavigationFieldProvider,
  signal?: AbortSignal,
): Promise<CameraPathV3> {
  const resolved = resolveAutoTourSpec(spec);
  throwIfAborted(signal);

  const initialCheckpoint = constrainCheckpointFloor(
    resolved.checkpoint,
    resolved.start.explorerScale,
    resolved.finalDepth,
  );
  const cells: PlannedCheckpointCell[] = [{
    checkpoint: initialCheckpoint,
    frames: [{
      frameIndex: 0,
      checkpointId: initialCheckpoint.id,
      camera: cloneCameraStateV2(resolved.start),
      provenance: 'native-v3',
    }],
  }];
  let currentCamera = cloneCameraStateV2(resolved.start);
  let projectionIndex = 0;
  let planningCalls = 0;
  const totalDepthStops = depthStops(resolved.start.explorerScale, resolved.finalDepth);

  while (true) {
    throwIfAborted(signal);
    planningCalls += 1;
    if (planningCalls > AUTO_TOUR_MAX_SEGMENTS) {
      throw new TourPlanningError(
        `The full auto-tour exceeded ${AUTO_TOUR_MAX_SEGMENTS} planning steps.`,
      );
    }

    const cell = requiredLast(cells);
    const remainingDepthStops = Math.max(
      0,
      depthStops(currentCamera.explorerScale, resolved.finalDepth),
    );
    const segmentDurationSeconds = totalDepthStops <= 1e-12
      ? resolved.durationSeconds
      : Math.max(
          Number.MIN_VALUE,
          resolved.durationSeconds * (remainingDepthStops / totalDepthStops),
        );
    const segment = await planAutoTourSegment({
      start: currentCamera,
      finalDepth: resolved.finalDepth,
      durationSeconds: segmentDurationSeconds,
      frameRate: resolved.frameRate,
      seed: resolved.seed,
      secondsPerOctave: resolved.secondsPerOctave,
      horizonOctaves: resolved.horizonOctaves,
      maxHorizonSeconds: resolved.maxHorizonSeconds,
      clearanceRadius: resolved.clearanceRadius,
      maxBankDegrees: resolved.maxBankDegrees,
      ...(resolved.nextFeatureBox === undefined
        ? {}
        : { nextFeatureBox: resolved.nextFeatureBox }),
      checkpoint: plannerCheckpoint(cell.checkpoint),
    }, provider, signal);
    throwIfAborted(signal);

    if (segment.kind === 'complete') {
      break;
    }
    if (segment.kind === 'checkpoint-required') {
      projectionIndex += 1;
      const projected = createProjectedCheckpoint(
        initialCheckpoint.id,
        projectionIndex,
        currentCamera,
        resolved.finalDepth,
        cell.checkpoint.id,
      );
      cells.push({
        checkpoint: projected,
        frames: [stationaryFrame(currentCamera, projected.id)],
      });
      continue;
    }

    const previousDepth = binaryScaleToLog2(currentCamera.explorerScale);
    appendSegmentFrames(cell, segment.path.frames);
    currentCamera = cloneCameraStateV2(requiredLast(cell.frames).camera);
    const currentDepth = binaryScaleToLog2(currentCamera.explorerScale);
    if (currentDepth >= previousDepth - 1e-12) {
      throw new TourPlanningError(
        'A full auto-tour segment did not make progress toward finalDepth.',
      );
    }

    const reachedFinalDepth = compareBinaryScales(
      currentCamera.explorerScale,
      resolved.finalDepth,
    ) <= 0;
    if (!reachedFinalDepth) {
      continue;
    }

    if (
      depthStops(cell.frames[0]?.camera.explorerScale ?? currentCamera.explorerScale, resolved.finalDepth)
      >= AUTO_TOUR_PRECISION_CHECKPOINT_STOPS - 1e-12
    ) {
      projectionIndex += 1;
      const projected = createProjectedCheckpoint(
        initialCheckpoint.id,
        projectionIndex,
        currentCamera,
        resolved.finalDepth,
        cell.checkpoint.id,
      );
      cells.push({
        checkpoint: projected,
        frames: [stationaryFrame(currentCamera, projected.id)],
      });
    }
    break;
  }

  throwIfAborted(signal);
  return retimeCheckpointCells(cells, resolved, signal);
}

function constrainCheckpointFloor(
  checkpoint: PrecisionCheckpointV3,
  currentDepth: BinaryScale,
  finalDepth: BinaryScale,
): PrecisionCheckpointV3 {
  const normalized = clonePrecisionCheckpointV3(checkpoint);
  const intervalFloor = nextCheckpointFloor(currentDepth, finalDepth);
  const promisedFloor = normalizeBinaryScale(normalized.directScaleFloor);
  const directScaleFloor = compareBinaryScales(promisedFloor, intervalFloor) > 0
    ? promisedFloor
    : intervalFloor;
  return {
    ...normalized,
    activationFrameIndex: 0,
    directScaleFloor,
  };
}

function plannerCheckpoint(checkpoint: PrecisionCheckpointV3): PrecisionCheckpointV3 {
  return {
    ...clonePrecisionCheckpointV3(checkpoint),
    activationFrameIndex: 0,
  };
}

function createProjectedCheckpoint(
  initialCheckpointId: string,
  projectionIndex: number,
  camera: CameraStateV2,
  finalDepth: BinaryScale,
  projectedFrom: string,
): PrecisionCheckpointV3 {
  return {
    id: `${initialCheckpointId}-projection-${projectionIndex.toString().padStart(4, '0')}`,
    activationFrameIndex: 0,
    origin: camera.position,
    chartScale: camera.explorerScale,
    focus: camera.position,
    directScaleFloor: nextCheckpointFloor(camera.explorerScale, finalDepth),
    source: 'stationary-projection',
    projectedFrom,
  };
}

function nextCheckpointFloor(currentDepth: BinaryScale, finalDepth: BinaryScale): BinaryScale {
  return adjustBinaryScale(currentDepth, -AUTO_TOUR_PRECISION_CHECKPOINT_STOPS, {
    minimum: normalizeBinaryScale(finalDepth),
  });
}

function stationaryFrame(camera: CameraStateV2, checkpointId: string): CameraPathFrameV3 {
  return {
    frameIndex: 0,
    checkpointId,
    camera: cloneCameraStateV2(camera),
    provenance: 'native-v3',
    settling: true,
  };
}

function appendSegmentFrames(
  cell: PlannedCheckpointCell,
  frames: readonly CameraPathFrameV3[],
): void {
  for (let index = 1; index < frames.length; index += 1) {
    const frame = frames[index];
    if (frame === undefined) {
      continue;
    }
    cell.frames.push(cloneFrame(frame, cell.frames.length, cell.checkpoint.id));
  }
}

function retimeCheckpointCells(
  cells: readonly PlannedCheckpointCell[],
  spec: ResolvedAutoTourSpec,
  signal: AbortSignal | undefined,
): CameraPathV3 {
  const requestedFrameCount = Math.max(
    1,
    Math.ceil(spec.durationSeconds * spec.frameRate - 1e-9),
  );
  const minimumCounts = cells.map((cell) => cell.frames.length > 1 ? 2 : 1);
  const minimumFrameCount = minimumCounts.reduce((total, count) => total + count, 0);
  if (requestedFrameCount < minimumFrameCount) {
    throw new TourPlanningError(
      `The requested duration provides ${requestedFrameCount} frames, but explicit precision checkpoints require at least ${minimumFrameCount}.`,
    );
  }

  const counts = allocateCellFrameCounts(
    cells,
    minimumCounts,
    requestedFrameCount - minimumFrameCount,
  );
  const checkpoints: PrecisionCheckpointV3[] = [];
  const frames: CameraPathFrameV3[] = [];

  cells.forEach((cell, cellIndex) => {
    throwIfAborted(signal);
    const activationFrameIndex = frames.length;
    checkpoints.push({
      ...clonePrecisionCheckpointV3(cell.checkpoint),
      activationFrameIndex,
    });
    const outputCount = counts[cellIndex];
    if (outputCount === undefined) {
      throw new TourPlanningError('The tour frame allocator omitted a checkpoint cell.');
    }
    sampleCell(cell, outputCount).forEach((frame) => {
      frames.push(cloneFrame(frame, frames.length, cell.checkpoint.id));
    });
  });

  throwIfAborted(signal);
  return createCameraPathV3(frames, {
    frameRate: spec.frameRate,
    durationSeconds: spec.durationSeconds,
    finalDepth: spec.finalDepth,
    checkpoints,
  });
}

function allocateCellFrameCounts(
  cells: readonly PlannedCheckpointCell[],
  minimumCounts: readonly number[],
  extraFrameCount: number,
): number[] {
  const counts = [...minimumCounts];
  if (extraFrameCount === 0) {
    return counts;
  }
  let weights = cells.map(cellDepthStops);
  let totalWeight = weights.reduce((total, weight) => total + weight, 0);
  if (totalWeight <= 1e-12) {
    weights = cells.map(() => 1);
    totalWeight = weights.length;
  }

  const remainders: { readonly index: number; readonly fraction: number }[] = [];
  let allocated = 0;
  weights.forEach((weight, index) => {
    const exact = extraFrameCount * (weight / totalWeight);
    const whole = Math.floor(exact);
    const current = counts[index];
    if (current === undefined) {
      throw new TourPlanningError('The tour frame allocator lost a minimum frame count.');
    }
    counts[index] = current + whole;
    allocated += whole;
    remainders.push({ index, fraction: exact - whole });
  });

  remainders.sort((left, right) =>
    right.fraction - left.fraction || left.index - right.index,
  );
  for (let index = 0; index < extraFrameCount - allocated; index += 1) {
    const target = remainders[index];
    const current = target === undefined ? undefined : counts[target.index];
    if (target === undefined || current === undefined) {
      throw new TourPlanningError('The tour frame allocator could not distribute its remainder.');
    }
    counts[target.index] = current + 1;
  }
  return counts;
}

function sampleCell(
  cell: PlannedCheckpointCell,
  outputCount: number,
): readonly CameraPathFrameV3[] {
  if (outputCount <= 0 || !Number.isSafeInteger(outputCount)) {
    throw new TourPlanningError('A checkpoint cell needs a positive safe output frame count.');
  }
  if (cell.frames.length === 1) {
    const only = requiredLast(cell.frames);
    return Array.from({ length: outputCount }, (_, index) =>
      cloneFrame(only, index, cell.checkpoint.id),
    );
  }

  return Array.from({ length: outputCount }, (_, outputIndex) => {
    const rawPosition = outputCount === 1
      ? 0
      : outputIndex * (cell.frames.length - 1) / (outputCount - 1);
    const lowerIndex = Math.floor(rawPosition);
    const upperIndex = Math.min(cell.frames.length - 1, Math.ceil(rawPosition));
    const lower = cell.frames[lowerIndex];
    const upper = cell.frames[upperIndex];
    if (lower === undefined || upper === undefined) {
      throw new TourPlanningError('A checkpoint cell could not be sampled deterministically.');
    }
    const amount = rawPosition - lowerIndex;
    if (amount <= 1e-12 || lowerIndex === upperIndex) {
      return cloneFrame(lower, outputIndex, cell.checkpoint.id);
    }
    if (1 - amount <= 1e-12) {
      return cloneFrame(upper, outputIndex, cell.checkpoint.id);
    }
    const lowerBank = lower.bankDegrees ?? 0;
    const upperBank = upper.bankDegrees ?? 0;
    const bankDegrees = lowerBank + (upperBank - lowerBank) * amount;
    return {
      frameIndex: outputIndex,
      checkpointId: cell.checkpoint.id,
      camera: interpolateExactCameraV3(lower.camera, upper.camera, amount),
      provenance: 'native-v3',
      ...(Math.abs(bankDegrees) <= 1e-12 ? {} : { bankDegrees }),
    };
  });
}

function cloneFrame(
  frame: CameraPathFrameV3,
  frameIndex: number,
  checkpointId: string,
): CameraPathFrameV3 {
  return {
    frameIndex,
    checkpointId,
    camera: cloneCameraStateV2(frame.camera),
    provenance: frame.provenance ?? 'native-v3',
    ...(frame.bankDegrees === undefined ? {} : { bankDegrees: frame.bankDegrees }),
    ...(frame.cut ? { cut: true } : {}),
    ...(frame.settling ? { settling: true } : {}),
  };
}

function cellDepthStops(cell: PlannedCheckpointCell): number {
  const first = cell.frames[0];
  const last = cell.frames.at(-1);
  if (first === undefined || last === undefined) {
    throw new TourPlanningError('A precision checkpoint cell cannot be empty.');
  }
  return Math.max(0, depthStops(first.camera.explorerScale, last.camera.explorerScale));
}

function depthStops(from: BinaryScale, to: BinaryScale): number {
  return binaryScaleToLog2(from) - binaryScaleToLog2(to);
}

function requiredLast<T>(values: readonly T[]): T {
  const value = values.at(-1);
  if (value === undefined) {
    throw new TourPlanningError('A full auto-tour requires at least one planned value.');
  }
  return value;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  signal?.throwIfAborted();
}
