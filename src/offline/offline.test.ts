import { describe, expect, it, vi } from 'vitest';
import type { CameraState } from '../state/types';
import { createCameraPathV1 } from '../animation';
import {
  OFFLINE_FRAME_RATE,
  OFFLINE_QUALITY_PRESETS,
  OFFLINE_RESOLUTIONS,
  OFFLINE_TILE_SIZE,
  OfflineCancellationController,
  OfflineRenderCancelledError,
  createOfflineRenderSession,
  createOfflineTilePlanForResolution,
} from '.';

const CAMERA: CameraState = {
  pivot: [0, 0, 0],
  yawDegrees: 0,
  pitchDegrees: 0,
  log2Distance: 1,
  movementRate: 0.5,
};

function shortPath(durationSeconds = 0.1) {
  return createCameraPathV1([{ timeSeconds: 0, camera: CAMERA }], durationSeconds);
}

describe('offline presets and tiles', () => {
  it('defines the fixed resolution, quality, timing, and tile presets', () => {
    expect(OFFLINE_FRAME_RATE).toBe(30);
    expect(OFFLINE_TILE_SIZE).toBe(512);
    expect(OFFLINE_RESOLUTIONS).toMatchObject({
      '1080p': { width: 1920, height: 1080 },
      '1440p': { width: 2560, height: 1440 },
      '4k': { width: 3840, height: 2160 },
    });
    expect(OFFLINE_QUALITY_PRESETS).toMatchObject({
      draft: { samplesPerPixel: 64, maxBounces: 2, maxIterations: 128, maxSteps: 384 },
      final: { samplesPerPixel: 256, maxBounces: 3, maxIterations: 256, maxSteps: 512 },
      ultra: { samplesPerPixel: 1024, maxBounces: 3, maxIterations: 256, maxSteps: 512 },
    });
  });

  it('covers 4K with row-major 512px tiles and cropped edges', () => {
    const plan = createOfflineTilePlanForResolution('4k');

    expect(plan).toMatchObject({ columns: 8, rows: 5, tileSize: 512 });
    expect(plan.tiles).toHaveLength(40);
    expect(plan.tiles[0]).toMatchObject({ index: 0, x: 0, y: 0, width: 512, height: 512 });
    expect(plan.tiles.at(-1)).toMatchObject({
      index: 39,
      x: 3584,
      y: 2048,
      width: 256,
      height: 112,
    });
  });
});

describe('offline cancellation', () => {
  it('notifies subscribers once and throws the typed cancellation error', () => {
    const controller = new OfflineCancellationController();
    const listener = vi.fn();
    controller.signal.subscribe(listener);

    controller.cancel('stop');
    controller.cancel('ignored');

    expect(listener).toHaveBeenCalledOnce();
    expect(controller.signal.reason).toBe('stop');
    expect(() => controller.signal.throwIfCancelled()).toThrow(OfflineRenderCancelledError);
  });
});

describe('callback offline render sessions', () => {
  it('renders every frame and tile sequentially while reporting progress', async () => {
    const visited: string[] = [];
    const progressFractions: number[] = [];
    const session = createOfflineRenderSession({
      id: 'complete-test',
      request: { cameraPath: shortPath(), resolution: '1080p', quality: 'draft' },
      callbacks: {
        begin: () => {
          visited.push('begin');
        },
        renderTile: ({ frame, tile }) => {
          visited.push(`${frame.frameIndex}:${tile.index}`);
        },
        completeFrame: ({ frame }) => {
          visited.push(`frame:${frame.frameIndex}`);
        },
        finalize: () => 'video.webm',
      },
      now: () => 100,
    });
    session.subscribe((progress) => progressFractions.push(progress.fraction));

    const result = await session.start();

    expect(result).toMatchObject({
      status: 'completed',
      output: 'video.webm',
      completedFrames: 3,
      totalFrames: 3,
      completedTiles: 36,
      totalTiles: 36,
    });
    expect(visited[0]).toBe('begin');
    expect(visited.filter((entry) => entry.startsWith('frame:'))).toHaveLength(3);
    expect(progressFractions.at(-1)).toBe(1);
    expect(session.state).toBe('completed');
    expect(session.start()).toBeInstanceOf(Promise);
    expect(await session.start()).toBe(result);
  });

  it('stops cooperatively between tiles and invokes cancellation cleanup', async () => {
    const cancelled = vi.fn();
    let renderedTiles = 0;
    const session = createOfflineRenderSession({
      id: 'cancel-test',
      request: { cameraPath: shortPath(), resolution: '1080p', quality: 'draft' },
      callbacks: {
        renderTile: () => {
          renderedTiles += 1;
          session.cancel('user');
        },
        finalize: () => undefined,
        cancelled,
      },
    });

    const result = await session.start();

    expect(result).toMatchObject({ status: 'cancelled', reason: 'user', completedTiles: 1 });
    expect(renderedTiles).toBe(1);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(session.state).toBe('cancelled');
  });

  it('marks unexpected callback failures and rethrows them', async () => {
    const failed = vi.fn();
    const session = createOfflineRenderSession({
      id: 'failure-test',
      request: { cameraPath: shortPath(), resolution: '1080p', quality: 'final' },
      callbacks: {
        renderTile: () => {
          throw new Error('GPU failed');
        },
        finalize: () => undefined,
        failed,
      },
    });

    await expect(session.start()).rejects.toThrow('GPU failed');
    expect(session.state).toBe('failed');
    expect(failed).toHaveBeenCalledOnce();
  });
});
