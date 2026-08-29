import { describe, expect, it, vi } from 'vitest';
import {
  binaryScaleToLog2,
  exactVec3FromNumber,
  exactVec3ToNumber,
  type CameraStateV2,
} from '../camera/exact';
import {
  automaticTourDurationSeconds,
  minimumJerkAmount,
  planAutoTourSegment,
  rankNavigationFeatures,
  scoreNavigationFeature,
  type NavigationFeatureCandidate,
  type NavigationFieldProvider,
  type NormalizedFeatureBox,
} from './tour-planner';

const START: CameraStateV2 = {
  position: exactVec3FromNumber([0, 0, 3]),
  orientation: [0, 0, 0, 1],
  explorerScale: { octave: 0, fraction: 0 },
  movementRate: 0.5,
};

function candidate(
  id: string,
  x: number,
  overrides: Partial<NavigationFeatureCandidate> = {},
): NavigationFeatureCandidate {
  return {
    id,
    pose: {
      ...START,
      position: exactVec3FromNumber([x, 0, 3]),
    },
    screenPosition: [0.5, 0.5],
    depthProgress: 0.8,
    detail: 0.8,
    clearance: 0.8,
    continuity: 0.8,
    occlusionRisk: 0,
    ...overrides,
  };
}

describe('guided auto-tour planning', () => {
  it('derives duration from exact binary depth while accepting an explicit override', () => {
    expect(automaticTourDurationSeconds(
      { octave: 0, fraction: 0 },
      { octave: -10, fraction: 0 },
    )).toBeGreaterThan(automaticTourDurationSeconds(
      { octave: 0, fraction: 0 },
      { octave: -2, fraction: 0 },
    ));
    expect(minimumJerkAmount(0)).toBe(0);
    expect(minimumJerkAmount(0.5)).toBeCloseTo(0.5);
    expect(minimumJerkAmount(1)).toBe(1);
  });

  it('scores deterministically and biases candidates inside the requested feature box', () => {
    const preferred: NormalizedFeatureBox = {
      left: 0.7,
      top: 0.2,
      right: 0.95,
      bottom: 0.8,
    };
    const outside = candidate('outside', 1, { screenPosition: [0.2, 0.5] });
    const inside = candidate('inside', 2, { screenPosition: [0.8, 0.5] });

    expect(scoreNavigationFeature(inside, { seed: 'tour', nextFeatureBox: preferred }))
      .toBe(scoreNavigationFeature(inside, { seed: 'tour', nextFeatureBox: preferred }));
    expect(rankNavigationFeatures([outside, inside], {
      seed: 'tour',
      nextFeatureBox: preferred,
    })[0]?.candidate.id).toBe('inside');
  });

  it('tries ranked candidates until a swept path is safe and bounds cinematic bank', async () => {
    const risky = candidate('risky', 1, {
      depthProgress: 1,
      detail: 1,
      clearance: 1,
      suggestedBankDegrees: 40,
    });
    const safe = candidate('safe', 2, {
      suggestedBankDegrees: -40,
      detail: 0.4,
    });
    const validated: string[] = [];
    const provider: NavigationFieldProvider = {
      sampleNavigationField: vi.fn(async () => ({ candidates: [safe, risky] })),
      validateSweep: vi.fn(async (request) => {
        validated.push(request.candidate.id);
        return request.candidate.id === 'safe'
          ? { safe: true, minimumClearance: 0.5, unknownSamples: 0 }
          : { safe: false, minimumClearance: 0.01, reason: 'occluded' };
      }),
    };

    const plan = await planAutoTourSegment({
      start: START,
      finalDepth: { octave: -4, fraction: 0 },
      durationSeconds: 4,
      frameRate: 10,
      horizonOctaves: 1,
      clearanceRadius: 0.1,
      maxBankDegrees: 10,
      seed: 7,
    }, provider);

    expect(plan.kind).toBe('segment');
    if (plan.kind !== 'segment') {
      throw new Error('Expected a planned segment.');
    }
    expect(validated).toEqual(['risky', 'safe']);
    expect(plan.candidate.id).toBe('safe');
    expect(binaryScaleToLog2(plan.path.frames.at(-1)?.camera.explorerScale ?? START.explorerScale))
      .toBeCloseTo(-1);
    expect(exactVec3ToNumber(plan.path.frames.at(-1)?.camera.position ?? START.position)[0])
      .toBeCloseTo(2);
    expect(Math.max(...plan.path.frames.map((frame) => Math.abs(frame.bankDegrees ?? 0))))
      .toBeLessThanOrEqual(10);
    expect(plan.path.frames[0]?.bankDegrees ?? 0).toBe(0);
    expect(plan.path.frames.at(-1)?.bankDegrees ?? 0).toBe(0);
  });

  it('requests a stationary checkpoint before crossing a direct precision floor', async () => {
    const provider: NavigationFieldProvider = {
      sampleNavigationField: vi.fn(async () => ({ candidates: [] })),
      validateSweep: vi.fn(async () => ({ safe: true, minimumClearance: 1 })),
    };
    const plan = await planAutoTourSegment({
      start: START,
      finalDepth: { octave: -8, fraction: 0 },
      checkpoint: {
        id: 'limited-cell',
        activationFrameIndex: 0,
        origin: START.position,
        chartScale: START.explorerScale,
        directScaleFloor: START.explorerScale,
        source: 'stationary-projection',
        projectedFrom: 'prior-cell',
        precisionBits: 192,
      },
    }, provider);

    expect(plan.kind).toBe('checkpoint-required');
    expect(provider.sampleNavigationField).not.toHaveBeenCalled();
  });

  it('honours cancellation before sampling the navigation field', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('stop', 'AbortError'));
    const provider: NavigationFieldProvider = {
      sampleNavigationField: vi.fn(async () => ({ candidates: [] })),
      validateSweep: vi.fn(async () => ({ safe: true, minimumClearance: 1 })),
    };

    await expect(planAutoTourSegment({
      start: START,
      finalDepth: { octave: -2, fraction: 0 },
    }, provider, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(provider.sampleNavigationField).not.toHaveBeenCalled();
  });
});
