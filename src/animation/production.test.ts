import { describe, expect, it, vi } from 'vitest';
import { exactVec3FromNumber, type CameraStateV2 } from '../camera/exact';
import { createCameraPathV3, type CameraPathV3 } from './path-v3';
import {
  createAnimationProduction,
  type AnimationProductionSession,
  type AnimationProductionStage,
} from './production';

const CAMERA: CameraStateV2 = {
  position: exactVec3FromNumber([0, 0, 4]),
  orientation: [0, 0, 0, 1],
  explorerScale: { octave: 0, fraction: 0 },
  movementRate: 0.5,
};

function productionPath(): CameraPathV3 {
  return createCameraPathV3([
    { frameIndex: 0, checkpointId: 'cell-0', camera: CAMERA },
    { frameIndex: 1, checkpointId: 'cell-1', camera: CAMERA },
    { frameIndex: 2, checkpointId: 'cell-1', camera: CAMERA },
  ], {
    frameRate: 30,
    finalDepth: { octave: -4, fraction: 0 },
    checkpoints: [
      {
        id: 'cell-0',
        activationFrameIndex: 0,
        origin: CAMERA.position,
        chartScale: CAMERA.explorerScale,
        directScaleFloor: { octave: -2, fraction: 0 },
        source: 'initial',
      },
      {
        id: 'cell-1',
        activationFrameIndex: 1,
        origin: CAMERA.position,
        chartScale: { octave: -2, fraction: 0 },
        directScaleFloor: { octave: -4, fraction: 0 },
        source: 'stationary-projection',
        projectedFrom: 'cell-0',
        precisionBits: 192,
      },
    ],
  });
}

describe('animation production state machine', () => {
  it('alternates live movement and stationary frame work in deterministic order', async () => {
    const calls: string[] = [];
    const stages: AnimationProductionStage[] = [];
    const production = createAnimationProduction({
      id: 'tour-production',
      plan: async () => productionPath(),
      callbacks: {
        previewTransition: ({ frame }) => {
          calls.push(`preview:${frame.frameIndex}`);
        },
        settleFrame: ({ frame }) => {
          calls.push(`settle:${frame.frameIndex}`);
        },
        buildCheckpoint: ({ checkpoint }) => {
          calls.push(`checkpoint:${checkpoint.id}`);
        },
        refineGeometry: ({ frame }) => {
          calls.push(`geometry:${frame.frameIndex}`);
        },
        accumulateTransport: ({ frame }) => {
          calls.push(`transport:${frame.frameIndex}`);
        },
        encodeFrame: ({ frame }) => {
          calls.push(`encode:${frame.frameIndex}`);
        },
        persistFrame: ({ frame }) => {
          calls.push(`persist:${frame.frameIndex}`);
        },
        finalize: () => 'stored-video-id',
      },
    });
    production.subscribe((progress) => stages.push(progress.stage));

    const result = await production.start();

    expect(result).toEqual({
      status: 'completed',
      output: 'stored-video-id',
      completedFrames: 3,
      totalFrames: 3,
    });
    expect(calls).toEqual([
      'preview:0', 'settle:0', 'checkpoint:cell-0', 'geometry:0', 'transport:0', 'encode:0', 'persist:0',
      'preview:1', 'settle:1', 'checkpoint:cell-1', 'geometry:1', 'transport:1', 'encode:1', 'persist:1',
      'preview:2', 'settle:2', 'geometry:2', 'transport:2', 'encode:2', 'persist:2',
    ]);
    expect(stages).toContain('previewing-move');
    expect(stages).toContain('building-checkpoint');
    expect(stages.at(-1)).toBe('completed');
    expect(production.progress.fraction).toBe(1);
    expect(await production.start()).toEqual(result);
  });

  it('cancels cooperatively between stationary stages and skips encoding', async () => {
    const encodeFrame = vi.fn();
    const cancelled = vi.fn();
    const production: AnimationProductionSession<string> = createAnimationProduction<string>({
      id: 'cancel-production',
      plan: productionPath(),
      callbacks: {
        previewTransition: () => undefined,
        settleFrame: () => undefined,
        refineGeometry: () => production.cancel('user'),
        accumulateTransport: () => undefined,
        encodeFrame,
        finalize: () => 'never',
        cancelled,
      },
    });

    const result = await production.start();

    expect(result).toMatchObject({ status: 'cancelled', reason: 'user', completedFrames: 0 });
    expect(production.stage).toBe('cancelled');
    expect(encodeFrame).not.toHaveBeenCalled();
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('completes when cancellation arrives while a successful finalization is pending', async () => {
    let finishFinalization: ((output: string) => void) | undefined;
    const finalization = new Promise<string>((resolve) => {
      finishFinalization = resolve;
    });
    const cancelled = vi.fn();
    const production = createAnimationProduction({
      id: 'finalize-race-production',
      plan: productionPath(),
      callbacks: {
        previewTransition: () => undefined,
        settleFrame: () => undefined,
        refineGeometry: () => undefined,
        accumulateTransport: () => undefined,
        encodeFrame: () => undefined,
        finalize: () => finalization,
        cancelled,
      },
    });
    const reachedFinalization = new Promise<void>((resolve) => {
      const unsubscribe = production.subscribe(({ stage }) => {
        if (stage === 'finalizing') {
          unsubscribe();
          resolve();
        }
      });
    });

    const resultPromise = production.start();
    await reachedFinalization;
    production.cancel('late user cancellation');
    finishFinalization?.('atomically-committed-video');

    await expect(resultPromise).resolves.toEqual({
      status: 'completed',
      output: 'atomically-committed-video',
      completedFrames: 3,
      totalFrames: 3,
    });
    expect(production.stage).toBe('completed');
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('completes when cancellation is raised immediately after the finalizer commits', async () => {
    const cancelled = vi.fn();
    const production: AnimationProductionSession<string> = createAnimationProduction<string>({
      id: 'committed-finalize-production',
      plan: productionPath(),
      callbacks: {
        previewTransition: () => undefined,
        settleFrame: () => undefined,
        refineGeometry: () => undefined,
        accumulateTransport: () => undefined,
        encodeFrame: () => undefined,
        finalize: () => {
          const committedOutput = 'atomically-committed-video';
          production.cancel('post-commit cancellation');
          return committedOutput;
        },
        cancelled,
      },
    });

    await expect(production.start()).resolves.toEqual({
      status: 'completed',
      output: 'atomically-committed-video',
      completedFrames: 3,
      totalFrames: 3,
    });
    expect(production.stage).toBe('completed');
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('reports callback failures without converting them to cancellation', async () => {
    const failed = vi.fn();
    const production = createAnimationProduction({
      id: 'failed-production',
      plan: productionPath(),
      callbacks: {
        previewTransition: () => undefined,
        settleFrame: () => undefined,
        refineGeometry: () => undefined,
        accumulateTransport: () => undefined,
        encodeFrame: () => {
          throw new Error('encoder failed');
        },
        finalize: () => 'never',
        failed,
      },
    });

    await expect(production.start()).rejects.toThrow('encoder failed');
    expect(production.stage).toBe('failed');
    expect(failed).toHaveBeenCalledOnce();
  });
});
