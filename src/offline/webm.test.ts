import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CameraState } from '../state/types';
import { createCameraPathV1 } from '../animation';

const mediabunny = vi.hoisted(() => ({
  addCalls: [] as { timestampSeconds: number; durationSeconds: number }[],
  cancelCalls: 0,
  finalizeCalls: 0,
  finalizeError: null as Error | null,
  probe: vi.fn<(codec: string, options: { width: number; height: number }) => Promise<boolean>>(),
  trackFrameRate: null as number | null,
}));

vi.mock('mediabunny', () => {
  class MockQuality {
    public constructor(public readonly level: unknown) {}
  }

  class MockCanvasSource {
    public constructor(
      public readonly canvas: unknown,
      public readonly config: { codec: string },
    ) {}

    public async add(timestampSeconds: number, durationSeconds: number): Promise<void> {
      mediabunny.addCalls.push({ timestampSeconds, durationSeconds });
    }
  }

  class MockBufferTarget {
    public buffer: ArrayBuffer | null = null;
  }

  class MockWebMOutputFormat {}

  class MockOutput {
    public state: 'pending' | 'started' | 'canceled' | 'finalizing' | 'finalized' = 'pending';
    private source: MockCanvasSource | null = null;

    public constructor(private readonly options: { target: MockBufferTarget }) {}

    public addVideoTrack(source: MockCanvasSource, metadata: { frameRate?: number }): void {
      this.source = source;
      mediabunny.trackFrameRate = metadata.frameRate ?? null;
    }

    public async start(): Promise<void> {
      if (this.source === null) {
        throw new Error('Missing video source.');
      }
      this.state = 'started';
    }

    public async finalize(): Promise<void> {
      this.state = 'finalizing';
      mediabunny.finalizeCalls += 1;
      if (mediabunny.finalizeError !== null) {
        throw mediabunny.finalizeError;
      }
      this.options.target.buffer = Uint8Array.from([1, 2, 3, 4]).buffer;
      this.state = 'finalized';
    }

    public async cancel(): Promise<void> {
      mediabunny.cancelCalls += 1;
      this.state = 'canceled';
    }
  }

  return {
    BufferTarget: MockBufferTarget,
    CanvasSource: MockCanvasSource,
    canEncodeVideo: mediabunny.probe,
    Output: MockOutput,
    Quality: MockQuality,
    WebMOutputFormat: MockWebMOutputFormat,
  };
});

import {
  OFFLINE_FRAME_RATE,
  OFFLINE_TILE_SIZE,
  WebMCodecUnsupportedError,
  encodeCameraPathToWebM,
  selectWebMCodec,
  type WebMEncodingProgress,
  type WebMRenderFrameContext,
} from '.';

const CAMERA: CameraState = {
  pivot: [0, 0, 0],
  yawDegrees: 0,
  pitchDegrees: 0,
  log2Distance: 1,
  movementRate: 0.5,
};

function shortPath() {
  return createCameraPathV1([{ timeSeconds: 0, camera: CAMERA }], 0.1);
}

function createFakeCanvas() {
  const putImageData = vi.fn();
  const canvas = {
    width: 1,
    height: 1,
    getContext: vi.fn(() => ({ putImageData })),
  } as unknown as OffscreenCanvas;
  return { canvas, putImageData };
}

function fakeImageData(width: number, height: number): ImageData {
  return { width, height } as ImageData;
}

beforeEach(() => {
  mediabunny.addCalls.length = 0;
  mediabunny.cancelCalls = 0;
  mediabunny.finalizeCalls = 0;
  mediabunny.finalizeError = null;
  mediabunny.trackFrameRate = null;
  mediabunny.probe.mockReset();
  mediabunny.probe.mockResolvedValue(true);
});

describe('WebM codec selection', () => {
  it('prefers VP9 and falls back to VP8 in probe order', async () => {
    mediabunny.probe.mockImplementation(async (codec) => codec === 'vp8');

    await expect(selectWebMCodec({ width: 1920, height: 1080 })).resolves.toBe('vp8');
    expect(mediabunny.probe.mock.calls.map(([codec]) => codec)).toEqual(['vp9', 'vp8']);
  });

  it('reports when neither WebM codec is supported', async () => {
    mediabunny.probe.mockResolvedValue(false);

    await expect(selectWebMCodec({ width: 3840, height: 2160 })).rejects.toBeInstanceOf(
      WebMCodecUnsupportedError,
    );
  });
});

describe('camera path WebM encoding', () => {
  it('renders fixed-rate tiled contexts and supplies exact 30 fps timestamps', async () => {
    mediabunny.probe.mockImplementation(async (codec) => codec === 'vp8');
    const { canvas, putImageData } = createFakeCanvas();
    const progress: WebMEncodingProgress[] = [];
    const renderFrame = vi.fn((context: WebMRenderFrameContext) => {
      expect(context.frameRate).toBe(OFFLINE_FRAME_RATE);
      expect(context.tilePlan.tileSize).toBe(OFFLINE_TILE_SIZE);
      expect(context.tilePlan.tiles).toHaveLength(12);
      expect(context.quality.id).toBe('final');
      return fakeImageData(context.resolution.width, context.resolution.height);
    });

    const result = await encodeCameraPathToWebM({
      cameraPath: shortPath(),
      resolution: '1080p',
      quality: 'final',
      canvas,
      renderFrame,
      onProgress: (value) => progress.push(value),
    });

    expect(canvas).toMatchObject({ width: 1920, height: 1080 });
    expect(renderFrame).toHaveBeenCalledTimes(3);
    expect(putImageData).toHaveBeenCalledTimes(3);
    expect(mediabunny.trackFrameRate).toBe(30);
    expect(mediabunny.addCalls).toEqual([
      { timestampSeconds: 0 / 30, durationSeconds: 1 / 30 },
      { timestampSeconds: 1 / 30, durationSeconds: 1 / 30 },
      { timestampSeconds: 2 / 30, durationSeconds: 1 / 30 },
    ]);
    expect(result.codec).toBe('vp8');
    expect(result.blob).toBeInstanceOf(Blob);
    expect(result.blob.type).toBe('video/webm');
    expect(result.metadata).toMatchObject({
      width: 1920,
      height: 1080,
      frameRate: 30,
      frameCount: 3,
      cameraPathDurationSeconds: 0.1,
      encodedDurationSeconds: 0.1,
      tileSize: 512,
      tileCount: 12,
    });
    expect(progress.map(({ phase }) => phase)).toEqual([
      'probing-codec',
      'rendering',
      'rendering',
      'rendering',
      'rendering',
      'finalizing',
      'completed',
    ]);
    expect(progress.at(-1)).toMatchObject({ completedFrames: 3, fraction: 1 });
  });

  it('cancels partial output when its AbortSignal fires during rendering', async () => {
    const controller = new AbortController();
    const { canvas } = createFakeCanvas();

    const promise = encodeCameraPathToWebM({
      cameraPath: shortPath(),
      resolution: '1080p',
      quality: 'draft',
      canvas,
      renderFrame: ({ resolution }) => {
        controller.abort();
        return fakeImageData(resolution.width, resolution.height);
      },
      signal: controller.signal,
    });

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(mediabunny.addCalls).toHaveLength(0);
    expect(mediabunny.cancelCalls).toBe(1);
    expect(mediabunny.finalizeCalls).toBe(0);
  });

  it('attempts encoder cleanup without masking a finalization failure', async () => {
    const failure = new Error('muxer failed');
    mediabunny.finalizeError = failure;
    const { canvas } = createFakeCanvas();

    const promise = encodeCameraPathToWebM({
      cameraPath: shortPath(),
      resolution: '1080p',
      quality: 'draft',
      canvas,
      renderFrame: ({ resolution }) => fakeImageData(resolution.width, resolution.height),
    });

    await expect(promise).rejects.toBe(failure);
    expect(mediabunny.finalizeCalls).toBe(1);
    expect(mediabunny.cancelCalls).toBe(1);
  });
});
