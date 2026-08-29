import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AnimationVideoSink,
  CommittedAnimationVideo,
} from '../animation/asset-repository';

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

const mediabunny = vi.hoisted(() => ({
  addCalls: [] as { timestamp: number; duration: number }[],
  cancelCalls: 0,
  finalizeCalls: 0,
  finalizeGate: null as Promise<void> | null,
  frameRate: null as number | null,
  gate: null as Promise<void> | null,
  onFinalized: null as (() => void) | null,
  probe: vi.fn<(codec: string) => Promise<boolean>>(),
}));

vi.mock('mediabunny', () => {
  class MockQuality {
    public constructor(public readonly level: unknown) {}
  }

  class MockStreamTarget {
    public constructor(
      public readonly writable: WritableStream<unknown>,
      public readonly options: unknown,
    ) {}
  }

  class MockCanvasSource {
    public async add(timestamp: number, duration: number): Promise<void> {
      mediabunny.addCalls.push({ timestamp, duration });
      await mediabunny.gate;
    }
  }

  class MockWebMOutputFormat {}

  class MockOutput {
    public state: 'pending' | 'started' | 'canceled' | 'finalizing' | 'finalized' = 'pending';
    private source: MockCanvasSource | null = null;

    public constructor(private readonly options: { target: MockStreamTarget }) {}

    public addVideoTrack(source: MockCanvasSource, metadata: { frameRate?: number }): void {
      this.source = source;
      mediabunny.frameRate = metadata.frameRate ?? null;
    }

    public async start(): Promise<void> {
      if (this.source === null) {
        throw new Error('Missing source.');
      }
      this.state = 'started';
    }

    public async finalize(): Promise<void> {
      this.state = 'finalizing';
      mediabunny.finalizeCalls += 1;
      await mediabunny.finalizeGate;
      if (this.isCanceled()) {
        throw new DOMException('Mock output was cancelled during finalization.', 'AbortError');
      }
      const writer = this.options.target.writable.getWriter();
      await writer.close();
      this.state = 'finalized';
      mediabunny.onFinalized?.();
    }

    public async cancel(): Promise<void> {
      mediabunny.cancelCalls += 1;
      if (!this.options.target.writable.locked) {
        await this.options.target.writable.abort();
      }
      this.state = 'canceled';
    }

    private isCanceled(): boolean {
      return this.state === 'canceled';
    }
  }

  return {
    CanvasSource: MockCanvasSource,
    canEncodeVideo: mediabunny.probe,
    Output: MockOutput,
    Quality: MockQuality,
    StreamTarget: MockStreamTarget,
    WebMOutputFormat: MockWebMOutputFormat,
  };
});

import {
  SEQUENTIAL_WEBM_FRAME_DURATION_SECONDS,
  SequentialWebMEncoderBusyError,
  createSequentialWebMEncoder,
  type SequentialWebMEncoderProgress,
} from './sequential-webm';

function fakeCanvas() {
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

function fakeSink(): AnimationVideoSink & { readonly discard: ReturnType<typeof vi.fn> } {
  const discard = vi.fn(async (): Promise<void> => undefined);
  const writable = new WritableStream({});
  return {
    assetId: 'sequential-test',
    storageKind: 'indexeddb-blob',
    writable,
    async commit(): Promise<CommittedAnimationVideo> {
      return {
        reference: { kind: 'indexeddb-blob', key: 'sequential-test' },
        byteLength: 0,
        mimeType: 'video/webm',
      };
    },
    discard,
  };
}

beforeEach(() => {
  mediabunny.addCalls.length = 0;
  mediabunny.cancelCalls = 0;
  mediabunny.finalizeCalls = 0;
  mediabunny.finalizeGate = null;
  mediabunny.frameRate = null;
  mediabunny.gate = null;
  mediabunny.onFinalized = null;
  mediabunny.probe.mockReset();
  mediabunny.probe.mockResolvedValue(true);
});

describe('sequential WebM encoder', () => {
  it('streams exact 30 fps frames and reports under-converged metadata', async () => {
    mediabunny.probe.mockImplementation(async (codec) => codec === 'vp8');
    const sink = fakeSink();
    const { canvas, putImageData } = fakeCanvas();
    const progress: SequentialWebMEncoderProgress[] = [];
    const encoder = await createSequentialWebMEncoder({
      sink,
      canvas,
      width: 4,
      height: 2,
      expectedFrames: 2,
      onProgress: (value) => progress.push(value),
    });

    const first = await encoder.addFrame(fakeImageData(4, 2), {
      achievedSamples: 12,
      targetSamples: 64,
      reason: 'time-budget',
      variance: 0.2,
    });
    const second = await encoder.addFrame(fakeImageData(4, 2), {
      achievedSamples: 64,
      targetSamples: 64,
    });
    const result = await encoder.finalize();

    expect(encoder.codec).toBe('vp8');
    expect(mediabunny.probe.mock.calls.map(([codec]) => codec)).toEqual(['vp9', 'vp8']);
    expect(mediabunny.frameRate).toBe(30);
    expect(mediabunny.addCalls).toEqual([
      { timestamp: 0, duration: 1 / 30 },
      { timestamp: 1 / 30, duration: 1 / 30 },
    ]);
    expect(first).toMatchObject({ frameIndex: 0, underConverged: true });
    expect(second).toMatchObject({ frameIndex: 1, underConverged: false });
    expect(first.durationSeconds).toBe(SEQUENTIAL_WEBM_FRAME_DURATION_SECONDS);
    expect(putImageData).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ codec: 'vp8', frameRate: 30, frameCount: 2 });
    expect(result.underConvergedFrames).toEqual([{
      frameIndex: 0,
      achievedSamples: 12,
      targetSamples: 64,
      reason: 'time-budget',
      variance: 0.2,
    }]);
    expect(encoder.checkpoint).toMatchObject({ completedFrames: 2 });
    expect(progress.at(-1)).toMatchObject({ state: 'completed', fraction: 1 });
    expect(mediabunny.finalizeCalls).toBe(1);
    expect(sink.discard).not.toHaveBeenCalled();
  });

  it('requires callers to await each frame, exposing encoder backpressure', async () => {
    const gate = deferred();
    mediabunny.gate = gate.promise;
    const encoder = await createSequentialWebMEncoder({
      sink: fakeSink(),
      canvas: fakeCanvas().canvas,
      width: 4,
      height: 2,
      expectedFrames: 1,
    });

    const first = encoder.addFrame(fakeImageData(4, 2));
    await expect(encoder.addFrame(fakeImageData(4, 2))).rejects.toBeInstanceOf(
      SequentialWebMEncoderBusyError,
    );
    gate.resolve();
    await expect(first).resolves.toMatchObject({ frameIndex: 0 });
    await encoder.finalize();
  });

  it('cancels and discards its partial sink when the AbortSignal fires', async () => {
    const gate = deferred();
    mediabunny.gate = gate.promise;
    const controller = new AbortController();
    const sink = fakeSink();
    const encoder = await createSequentialWebMEncoder({
      sink,
      canvas: fakeCanvas().canvas,
      width: 4,
      height: 2,
      signal: controller.signal,
    });

    const add = encoder.addFrame(fakeImageData(4, 2));
    controller.abort();
    gate.resolve();
    await expect(add).rejects.toMatchObject({ name: 'AbortError' });
    await encoder.cancel();

    expect(encoder.state).toBe('cancelled');
    expect(mediabunny.cancelCalls).toBe(1);
    expect(sink.discard).toHaveBeenCalled();
  });

  it('keeps durably finalized output when an abort arrives at the finalize boundary', async () => {
    const controller = new AbortController();
    const sink = fakeSink();
    const progress: SequentialWebMEncoderProgress[] = [];
    const encoder = await createSequentialWebMEncoder({
      sink,
      canvas: fakeCanvas().canvas,
      width: 4,
      height: 2,
      signal: controller.signal,
      onProgress: (value) => progress.push(value),
    });
    mediabunny.onFinalized = () => controller.abort('late cancellation');

    await expect(encoder.finalize()).resolves.toMatchObject({
      frameCount: 0,
      frameRate: 30,
    });

    expect(controller.signal.aborted).toBe(true);
    expect(encoder.state).toBe('completed');
    expect(progress.at(-1)).toMatchObject({ state: 'completed' });
    expect(mediabunny.cancelCalls).toBe(0);
    expect(sink.discard).not.toHaveBeenCalled();
  });

  it('cancels safely while output finalization is still pending', async () => {
    const finalizeGate = deferred();
    mediabunny.finalizeGate = finalizeGate.promise;
    const controller = new AbortController();
    const sink = fakeSink();
    const encoder = await createSequentialWebMEncoder({
      sink,
      canvas: fakeCanvas().canvas,
      width: 4,
      height: 2,
      signal: controller.signal,
    });

    const finalization = encoder.finalize();
    controller.abort(new DOMException('Cancel pending finalize.', 'AbortError'));
    finalizeGate.resolve();

    await expect(finalization).rejects.toMatchObject({ name: 'AbortError' });
    expect(encoder.state).toBe('cancelled');
    expect(mediabunny.cancelCalls).toBe(1);
    expect(sink.discard).toHaveBeenCalledOnce();
  });
});
