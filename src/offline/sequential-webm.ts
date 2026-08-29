import {
  CanvasSource,
  canEncodeVideo,
  Output,
  Quality,
  StreamTarget,
  WebMOutputFormat,
  type QualityLevel,
} from 'mediabunny';
import {
  ANIMATION_ASSET_FRAME_RATE,
  type AnimationCheckpointInput,
  type AnimationVideoSink,
  type UnderConvergedFrameMetadata,
  type UnderConvergedFrameReason,
} from '../animation/asset-repository';

export const SEQUENTIAL_WEBM_FRAME_RATE = ANIMATION_ASSET_FRAME_RATE;
export const SEQUENTIAL_WEBM_FRAME_DURATION_SECONDS = 1 / SEQUENTIAL_WEBM_FRAME_RATE;
export const SEQUENTIAL_WEBM_KEY_FRAME_INTERVAL_SECONDS = 2;
export const SEQUENTIAL_WEBM_CODEC_PREFERENCE = ['vp9', 'vp8'] as const;

export type SequentialWebMCodec = (typeof SEQUENTIAL_WEBM_CODEC_PREFERENCE)[number];
export type SequentialWebMCanvas = HTMLCanvasElement | OffscreenCanvas;
export type SequentialWebMEncoderState =
  | 'ready'
  | 'finalizing'
  | 'completed'
  | 'cancelling'
  | 'cancelled'
  | 'failed';

export interface SequentialWebMFrameQuality {
  readonly achievedSamples: number;
  readonly targetSamples: number;
  readonly reason?: UnderConvergedFrameReason;
  readonly variance?: number;
  readonly note?: string;
}

export interface SequentialWebMFrameResult {
  readonly frameIndex: number;
  readonly timestampSeconds: number;
  readonly durationSeconds: typeof SEQUENTIAL_WEBM_FRAME_DURATION_SECONDS;
  readonly underConverged: boolean;
}

export interface SequentialWebMEncoderProgress {
  readonly state: SequentialWebMEncoderState;
  readonly codec: SequentialWebMCodec;
  readonly completedFrames: number;
  readonly expectedFrames: number | null;
  readonly currentFrameIndex: number | null;
  readonly fraction: number | null;
}

export interface SequentialWebMEncodingResult {
  readonly codec: SequentialWebMCodec;
  readonly frameRate: typeof SEQUENTIAL_WEBM_FRAME_RATE;
  readonly frameCount: number;
  readonly durationSeconds: number;
  readonly underConvergedFrames: readonly UnderConvergedFrameMetadata[];
}

export interface SequentialWebMEncoder {
  readonly codec: SequentialWebMCodec;
  readonly state: SequentialWebMEncoderState;
  readonly frameCount: number;
  readonly checkpoint: AnimationCheckpointInput;
  /** Await this method before reusing the ImageData or submitting another frame. */
  addFrame(
    image: ImageData,
    quality?: SequentialWebMFrameQuality,
  ): Promise<SequentialWebMFrameResult>;
  finalize(): Promise<SequentialWebMEncodingResult>;
  cancel(reason?: unknown): Promise<void>;
  subscribe(listener: (progress: SequentialWebMEncoderProgress) => void): () => void;
}

export interface CreateSequentialWebMEncoderOptions {
  readonly sink: AnimationVideoSink;
  readonly canvas: SequentialWebMCanvas;
  readonly width: number;
  readonly height: number;
  readonly expectedFrames?: number;
  readonly signal?: AbortSignal;
  readonly videoQuality?: QualityLevel;
  readonly chunkSizeBytes?: number;
  readonly onProgress?: (progress: SequentialWebMEncoderProgress) => void;
}

export class SequentialWebMCodecUnsupportedError extends Error {
  public constructor(width: number, height: number) {
    super(`This browser cannot sequentially encode VP9 or VP8 WebM at ${width}x${height}.`);
    this.name = 'SequentialWebMCodecUnsupportedError';
  }
}

export class SequentialWebMEncoderBusyError extends Error {
  public constructor() {
    super('Await the current WebM frame before submitting another frame.');
    this.name = 'SequentialWebMEncoderBusyError';
  }
}

export class SequentialWebMEncoderStateError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'SequentialWebMEncoderStateError';
  }
}

/**
 * Starts a seekable WebM muxer whose bytes stream to the supplied repository sink.
 * CanvasSource and StreamTarget both propagate encoder/writer backpressure through `addFrame`.
 */
export async function createSequentialWebMEncoder(
  options: CreateSequentialWebMEncoderOptions,
): Promise<SequentialWebMEncoder> {
  validateDimensions(options.width, options.height);
  if (options.expectedFrames !== undefined) {
    validatePositiveInteger(options.expectedFrames, 'expectedFrames');
  }
  if (
    options.chunkSizeBytes !== undefined
    && (!Number.isSafeInteger(options.chunkSizeBytes) || options.chunkSizeBytes < 1024)
  ) {
    throw new RangeError('chunkSizeBytes must be a safe integer of at least 1024 bytes.');
  }
  throwIfAborted(options.signal);
  prepareCanvas(options.canvas, options.width, options.height);
  const context = getCanvas2dContext(options.canvas);
  const quality = new Quality(options.videoQuality ?? 'high');
  const codec = await selectSequentialWebMCodec(
    options.width,
    options.height,
    quality,
    options.signal,
  );
  throwIfAborted(options.signal);

  const target = new StreamTarget(options.sink.writable, {
    chunked: true,
    ...(options.chunkSizeBytes === undefined ? {} : { chunkSize: options.chunkSizeBytes }),
  });
  const output = new Output({
    format: new WebMOutputFormat(),
    target,
  });
  const source = new CanvasSource(options.canvas, {
    codec,
    quality,
    keyFrameInterval: SEQUENTIAL_WEBM_KEY_FRAME_INTERVAL_SECONDS,
  });
  output.addVideoTrack(source, { frameRate: SEQUENTIAL_WEBM_FRAME_RATE });

  try {
    await output.start();
    throwIfAborted(options.signal);
  } catch (error) {
    if (output.state !== 'canceled' && output.state !== 'finalized') {
      await output.cancel().catch(() => undefined);
    }
    await options.sink.discard(error).catch(() => undefined);
    throw error;
  }

  return new MediabunnySequentialWebMEncoder({
    ...options,
    codec,
    context,
    output,
    source,
  });
}

interface ImageDataCanvasContext {
  putImageData(image: ImageData, dx: number, dy: number): void;
}

interface StartedSequentialWebMEncoderOptions extends CreateSequentialWebMEncoderOptions {
  readonly codec: SequentialWebMCodec;
  readonly context: ImageDataCanvasContext;
  readonly output: Output<WebMOutputFormat, StreamTarget>;
  readonly source: CanvasSource;
}

class MediabunnySequentialWebMEncoder implements SequentialWebMEncoder {
  public readonly codec: SequentialWebMCodec;
  private readonly listeners = new Set<(progress: SequentialWebMEncoderProgress) => void>();
  private readonly underConverged = new Map<number, UnderConvergedFrameMetadata>();
  private readonly expectedFrames: number | null;
  private currentState: SequentialWebMEncoderState = 'ready';
  private completedFrames = 0;
  private addInFlight = false;
  private currentFrameIndex: number | null = null;
  private cancelPromise: Promise<void> | null = null;
  private cancellationReason: unknown;

  public constructor(private readonly options: StartedSequentialWebMEncoderOptions) {
    this.codec = options.codec;
    this.expectedFrames = options.expectedFrames ?? null;
    if (options.onProgress !== undefined) {
      this.listeners.add(options.onProgress);
    }
    options.signal?.addEventListener('abort', this.handleSignalAbort, { once: true });
    this.emitProgress();
  }

  public get state(): SequentialWebMEncoderState {
    return this.currentState;
  }

  public get frameCount(): number {
    return this.completedFrames;
  }

  public get checkpoint(): AnimationCheckpointInput {
    return {
      completedFrames: this.completedFrames,
      underConvergedFrames: [...this.underConverged.values()].map((frame) => ({ ...frame })),
    };
  }

  public addFrame(
    image: ImageData,
    quality?: SequentialWebMFrameQuality,
  ): Promise<SequentialWebMFrameResult> {
    if (this.currentState !== 'ready') {
      return Promise.reject(new SequentialWebMEncoderStateError(
        `Cannot add a frame while the encoder is ${this.currentState}.`,
      ));
    }
    if (this.addInFlight) {
      return Promise.reject(new SequentialWebMEncoderBusyError());
    }
    if (this.expectedFrames !== null && this.completedFrames >= this.expectedFrames) {
      return Promise.reject(new SequentialWebMEncoderStateError(
        `The declared ${this.expectedFrames} frames have already been encoded.`,
      ));
    }
    validateFrame(image, this.options.width, this.options.height, this.completedFrames);
    const normalizedQuality = normalizeFrameQuality(quality);
    this.addInFlight = true;
    const operation = this.performAddFrame(image, normalizedQuality);
    void operation.finally(() => {
      this.addInFlight = false;
    }).catch(() => undefined);
    return operation;
  }

  public async finalize(): Promise<SequentialWebMEncodingResult> {
    if (this.currentState === 'completed') {
      return this.result();
    }
    if (this.currentState !== 'ready') {
      throw new SequentialWebMEncoderStateError(
        `Cannot finalize while the encoder is ${this.currentState}.`,
      );
    }
    if (this.addInFlight) {
      throw new SequentialWebMEncoderBusyError();
    }
    if (this.expectedFrames !== null && this.completedFrames !== this.expectedFrames) {
      throw new SequentialWebMEncoderStateError(
        `Expected ${this.expectedFrames} frames but received ${this.completedFrames}.`,
      );
    }
    throwIfAborted(this.options.signal);
    this.currentState = 'finalizing';
    this.currentFrameIndex = null;
    this.emitProgress();
    try {
      await this.options.output.finalize();
      if (this.cancelPromise !== null) {
        await this.cancelPromise;
        throw this.cancellationReason ?? new DOMException(
          'Sequential WebM encoding was cancelled during finalization.',
          'AbortError',
        );
      }
      this.currentState = 'completed';
      this.detachAbortListener();
      this.emitProgress();
      return this.result();
    } catch (error) {
      if (this.cancelPromise !== null) {
        await this.cancelPromise;
        this.detachAbortListener();
        throw this.cancellationReason ?? error;
      }
      this.currentState = 'failed';
      this.emitProgress();
      await this.cancelOutputAndDiscard(error);
      this.detachAbortListener();
      throw error;
    }
  }

  public cancel(reason: unknown = 'Sequential WebM encoding was cancelled.'): Promise<void> {
    if (this.currentState === 'completed' || this.currentState === 'cancelled') {
      return Promise.resolve();
    }
    if (this.currentState === 'finalizing' && this.options.output.state === 'finalized') {
      return Promise.resolve();
    }
    if (this.cancelPromise === null) {
      this.cancellationReason = reason;
      this.cancelPromise = this.performCancel(reason);
    }
    return this.cancelPromise;
  }

  public subscribe(listener: (progress: SequentialWebMEncoderProgress) => void): () => void {
    this.listeners.add(listener);
    listener(this.progress());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async performAddFrame(
    image: ImageData,
    quality: SequentialWebMFrameQuality | null,
  ): Promise<SequentialWebMFrameResult> {
    const frameIndex = this.completedFrames;
    const timestampSeconds = frameIndex / SEQUENTIAL_WEBM_FRAME_RATE;
    this.currentFrameIndex = frameIndex;
    this.emitProgress();
    try {
      throwIfAborted(this.options.signal);
      this.options.context.putImageData(image, 0, 0);
      await this.options.source.add(timestampSeconds, SEQUENTIAL_WEBM_FRAME_DURATION_SECONDS);
      throwIfAborted(this.options.signal);
      const underConverged = quality !== null && quality.achievedSamples < quality.targetSamples;
      if (underConverged && quality !== null) {
        this.underConverged.set(frameIndex, {
          frameIndex,
          achievedSamples: quality.achievedSamples,
          targetSamples: quality.targetSamples,
          reason: quality.reason ?? 'time-budget',
          ...(quality.variance === undefined ? {} : { variance: quality.variance }),
          ...(quality.note === undefined ? {} : { note: quality.note }),
        });
      }
      this.completedFrames += 1;
      this.currentFrameIndex = null;
      this.emitProgress();
      return {
        frameIndex,
        timestampSeconds,
        durationSeconds: SEQUENTIAL_WEBM_FRAME_DURATION_SECONDS,
        underConverged,
      };
    } catch (error) {
      this.currentFrameIndex = null;
      if (this.options.signal?.aborted === true) {
        await this.cancel(this.options.signal.reason);
        throwAbortReason(this.options.signal);
      }
      this.currentState = 'failed';
      this.emitProgress();
      await this.cancelOutputAndDiscard(error);
      this.detachAbortListener();
      throw error;
    }
  }

  private async performCancel(reason: unknown): Promise<void> {
    this.currentState = 'cancelling';
    this.currentFrameIndex = null;
    this.emitProgress();
    await this.cancelOutputAndDiscard(reason);
    this.currentState = 'cancelled';
    this.detachAbortListener();
    this.emitProgress();
  }

  private async cancelOutputAndDiscard(reason: unknown): Promise<void> {
    if (this.options.output.state !== 'canceled' && this.options.output.state !== 'finalized') {
      await this.options.output.cancel().catch(() => undefined);
    }
    await this.options.sink.discard(reason).catch(() => undefined);
  }

  private result(): SequentialWebMEncodingResult {
    return {
      codec: this.codec,
      frameRate: SEQUENTIAL_WEBM_FRAME_RATE,
      frameCount: this.completedFrames,
      durationSeconds: this.completedFrames / SEQUENTIAL_WEBM_FRAME_RATE,
      underConvergedFrames: [...this.underConverged.values()].map((frame) => ({ ...frame })),
    };
  }

  private progress(): SequentialWebMEncoderProgress {
    return {
      state: this.currentState,
      codec: this.codec,
      completedFrames: this.completedFrames,
      expectedFrames: this.expectedFrames,
      currentFrameIndex: this.currentFrameIndex,
      fraction: this.expectedFrames === null
        ? null
        : this.completedFrames / this.expectedFrames,
    };
  }

  private emitProgress(): void {
    const progress = this.progress();
    for (const listener of this.listeners) {
      listener(progress);
    }
  }

  private detachAbortListener(): void {
    this.options.signal?.removeEventListener('abort', this.handleSignalAbort);
  }

  private readonly handleSignalAbort = (): void => {
    void this.cancel(this.options.signal?.reason);
  };
}

async function selectSequentialWebMCodec(
  width: number,
  height: number,
  quality: Quality,
  signal: AbortSignal | undefined,
): Promise<SequentialWebMCodec> {
  for (const codec of SEQUENTIAL_WEBM_CODEC_PREFERENCE) {
    throwIfAborted(signal);
    const supported = await canEncodeVideo(codec, { width, height, quality });
    if (supported) {
      return codec;
    }
  }
  throw new SequentialWebMCodecUnsupportedError(width, height);
}

function normalizeFrameQuality(
  quality: SequentialWebMFrameQuality | undefined,
): SequentialWebMFrameQuality | null {
  if (quality === undefined) {
    return null;
  }
  validateNonNegativeInteger(quality.achievedSamples, 'achievedSamples');
  validatePositiveInteger(quality.targetSamples, 'targetSamples');
  if (quality.variance !== undefined && (!Number.isFinite(quality.variance) || quality.variance < 0)) {
    throw new RangeError('Frame variance must be finite and non-negative.');
  }
  return { ...quality };
}

function validateFrame(image: ImageData, width: number, height: number, frameIndex: number): void {
  if (image === null || image.width !== width || image.height !== height) {
    throw new RangeError(`Frame ${frameIndex} must be ImageData sized ${width}x${height}.`);
  }
}

function validateDimensions(width: number, height: number): void {
  validatePositiveInteger(width, 'width');
  validatePositiveInteger(height, 'height');
}

function validatePositiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer.`);
  }
}

function validateNonNegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer.`);
  }
}

function prepareCanvas(canvas: SequentialWebMCanvas, width: number, height: number): void {
  canvas.width = width;
  canvas.height = height;
  if (canvas.width !== width || canvas.height !== height) {
    throw new RangeError(`The WebM canvas could not be resized to ${width}x${height}.`);
  }
}

function getCanvas2dContext(canvas: SequentialWebMCanvas): ImageDataCanvasContext {
  const context = canvas.getContext('2d') as ImageDataCanvasContext | null;
  if (context === null || typeof context.putImageData !== 'function') {
    throw new Error('Sequential WebM encoding requires a dedicated canvas 2D context.');
  }
  return context;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  signal?.throwIfAborted();
}

function throwAbortReason(signal: AbortSignal): never {
  signal.throwIfAborted();
  throw new DOMException('Sequential WebM encoding was aborted.', 'AbortError');
}
