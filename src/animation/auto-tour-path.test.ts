import { describe, expect, it, vi } from 'vitest';
import {
  binaryScaleToLog2,
  exactVec3FromNumber,
  type CameraStateV2,
} from '../camera/exact';
import {
  AUTO_TOUR_PRECISION_CHECKPOINT_STOPS,
  planAutoTourPath,
} from './auto-tour-path';
import type {
  AutoTourSpec,
  NavigationFieldProvider,
} from './tour-planner';

const START: CameraStateV2 = {
  position: exactVec3FromNumber([0, 0, 3]),
  orientation: [0, 0, 0, 1],
  explorerScale: { octave: 0, fraction: 0 },
  movementRate: 0.5,
};

interface RecordingProvider {
  readonly provider: NavigationFieldProvider;
  readonly targets: number[];
}

function recordingProvider(): RecordingProvider {
  const targets: number[] = [];
  const provider: NavigationFieldProvider = {
    async sampleNavigationField(request) {
      const target = binaryScaleToLog2(request.targetDepth);
      targets.push(target);
      return {
        candidates: [{
          id: `feature-${targets.length.toString().padStart(3, '0')}`,
          pose: {
            ...request.camera,
            position: exactVec3FromNumber([targets.length, target / 10, 3]),
          },
          screenPosition: [0.5, 0.5],
          depthProgress: 1,
          detail: 0.8,
          clearance: 1,
          continuity: 0.9,
          occlusionRisk: 0,
        }],
      };
    },
    async validateSweep() {
      return { safe: true, minimumClearance: 1, unknownSamples: 0 };
    },
  };
  return { provider, targets };
}

function spec(finalOctave: number, durationSeconds: number): AutoTourSpec {
  return {
    start: START,
    finalDepth: { octave: finalOctave, fraction: 0 },
    durationSeconds,
    frameRate: 10,
    horizonOctaves: 5,
    maxHorizonSeconds: 10,
    seed: 'complete-tour',
    checkpoint: {
      id: 'cell-0000',
      activationFrameIndex: 0,
      origin: START.position,
      chartScale: START.explorerScale,
      directScaleFloor: { octave: finalOctave, fraction: 0 },
      source: 'initial',
    },
  };
}

describe('complete automatic-tour planning', () => {
  it('repeats short-horizon planning, rebases every twelve stops, and preserves duration', async () => {
    const firstProvider = recordingProvider();
    const secondProvider = recordingProvider();
    const request = spec(-25, 10.25);

    const first = await planAutoTourPath(request, firstProvider.provider);
    const second = await planAutoTourPath(request, secondProvider.provider);

    expect(first).toEqual(second);
    expect(first.durationSeconds).toBe(10.25);
    expect(first.frameRate).toBe(10);
    expect(first.frames).toHaveLength(103);
    expect(first.frames.map((frame) => frame.frameIndex))
      .toEqual(Array.from({ length: 103 }, (_, index) => index));
    expect(binaryScaleToLog2(first.frames.at(-1)?.camera.explorerScale ?? START.explorerScale))
      .toBe(-25);
    expect(firstProvider.targets).toEqual([-5, -10, -12, -17, -22, -24, -25]);
    expect(secondProvider.targets).toEqual(firstProvider.targets);

    expect(first.checkpoints.map((checkpoint) =>
      binaryScaleToLog2(checkpoint.chartScale),
    )).toEqual([0, -12, -24]);
    expect(first.checkpoints.map((checkpoint) =>
      binaryScaleToLog2(checkpoint.directScaleFloor),
    )).toEqual([-12, -24, -25]);
    expect(first.checkpoints.map((checkpoint) => checkpoint.source))
      .toEqual(['initial', 'stationary-projection', 'stationary-projection']);

    first.checkpoints.slice(1).forEach((checkpoint, index) => {
      const frame = first.frames[checkpoint.activationFrameIndex];
      const previous = first.frames[checkpoint.activationFrameIndex - 1];
      expect(frame?.camera).toEqual(previous?.camera);
      expect(frame?.settling).toBe(true);
      expect(frame?.checkpointId).toBe(checkpoint.id);
      expect(checkpoint.projectedFrom).toBe(first.checkpoints[index]?.id);
    });
    expect(AUTO_TOUR_PRECISION_CHECKPOINT_STOPS).toBe(12);
  });

  it('adds a final stationary projection when finalDepth lands on a checkpoint boundary', async () => {
    const { provider } = recordingProvider();
    const path = await planAutoTourPath(spec(-24, 8), provider);
    const finalCheckpoint = path.checkpoints.at(-1);
    const finalFrame = path.frames.at(-1);

    expect(path.checkpoints.map((checkpoint) =>
      binaryScaleToLog2(checkpoint.chartScale),
    )).toEqual([0, -12, -24]);
    expect(finalCheckpoint).toMatchObject({
      source: 'stationary-projection',
      projectedFrom: 'cell-0000-projection-0001',
    });
    expect(finalCheckpoint?.activationFrameIndex).toBe(path.frames.length - 1);
    expect(finalFrame).toMatchObject({
      checkpointId: finalCheckpoint?.id,
      settling: true,
    });
    expect(finalFrame?.camera).toEqual(path.frames.at(-2)?.camera);
  });

  it('retimes a zero-depth request as a stationary path without sampling navigation', async () => {
    const recorded = recordingProvider();
    const path = await planAutoTourPath({
      ...spec(0, 1.5),
      finalDepth: START.explorerScale,
    }, recorded.provider);

    expect(recorded.targets).toEqual([]);
    expect(path.durationSeconds).toBe(1.5);
    expect(path.frames).toHaveLength(15);
    expect(path.frames.every((frame) => frame.camera.explorerScale.octave === 0)).toBe(true);
  });

  it('rejects a duration too short to retain every explicit checkpoint frame', async () => {
    const { provider } = recordingProvider();
    await expect(planAutoTourPath({
      ...spec(-24, 0.1),
      horizonOctaves: 12,
    }, provider)).rejects.toThrow(/explicit precision checkpoints require at least 5/);
  });

  it('honours cancellation before and during provider work', async () => {
    const before = new AbortController();
    before.abort(new DOMException('stop before planning', 'AbortError'));
    const untouched = recordingProvider();
    await expect(planAutoTourPath(spec(-2, 2), untouched.provider, before.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(untouched.targets).toEqual([]);

    const during = new AbortController();
    const validateSweep = vi.fn(async () => ({ safe: true, minimumClearance: 1 }));
    const sampleNavigationField: NavigationFieldProvider['sampleNavigationField'] = vi.fn(
      async (request) => {
        during.abort(new DOMException('stop during planning', 'AbortError'));
        return {
          candidates: [{
            id: 'cancelled-feature',
            pose: request.camera,
            screenPosition: [0.5, 0.5] as const,
            depthProgress: 1,
            detail: 1,
            clearance: 1,
          }],
        };
      },
    );
    const provider: NavigationFieldProvider = {
      sampleNavigationField,
      validateSweep,
    };
    await expect(planAutoTourPath(spec(-2, 2), provider, during.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(validateSweep).not.toHaveBeenCalled();
  });
});
