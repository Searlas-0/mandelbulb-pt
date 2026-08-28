import {
  resampleCameraPath,
  type CameraPathV1,
  type ResampledCameraFrame,
} from '../animation';
import {
  OfflineCancellationController,
  OfflineRenderCancelledError,
  type OfflineCancellationSignal,
} from './cancellation';
import {
  getOfflineQuality,
  getOfflineResolution,
  OFFLINE_FRAME_RATE,
  type OfflineQualityId,
  type OfflineQualityPreset,
  type OfflineResolutionId,
  type OfflineResolutionPreset,
} from './presets';
import {
  createOfflineTilePlan,
  type OfflineTile,
  type OfflineTilePlan,
} from './tiles';

export type Awaitable<T> = T | PromiseLike<T>;

export type OfflineSessionState =
  | 'idle'
  | 'rendering'
  | 'finalizing'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface OfflineRenderRequest {
  readonly cameraPath: CameraPathV1;
  readonly resolution: OfflineResolutionId;
  readonly quality: OfflineQualityId;
}

export interface OfflineRenderProgress {
  readonly state: OfflineSessionState;
  readonly completedFrames: number;
  readonly totalFrames: number;
  readonly completedTiles: number;
  readonly totalTiles: number;
  readonly currentFrameIndex: number | null;
  readonly currentTileIndex: number | null;
  readonly fraction: number;
}

export interface OfflineSessionContext {
  readonly sessionId: string;
  readonly request: OfflineRenderRequest;
  readonly resolution: OfflineResolutionPreset;
  readonly quality: OfflineQualityPreset;
  readonly frameRate: typeof OFFLINE_FRAME_RATE;
  readonly tilePlan: OfflineTilePlan;
  readonly frameCount: number;
  readonly cancellation: OfflineCancellationSignal;
}

export interface OfflineFrameContext extends OfflineSessionContext {
  readonly frame: ResampledCameraFrame;
}

export interface OfflineTileContext extends OfflineFrameContext {
  readonly tile: OfflineTile;
}

export interface OfflineSessionMetrics {
  readonly completedFrames: number;
  readonly totalFrames: number;
  readonly completedTiles: number;
  readonly totalTiles: number;
  readonly elapsedMilliseconds: number;
}

export interface OfflineCompletedResult<TResult> extends OfflineSessionMetrics {
  readonly status: 'completed';
  readonly output: TResult;
}

export interface OfflineCancelledResult extends OfflineSessionMetrics {
  readonly status: 'cancelled';
  readonly reason: unknown;
}

export type OfflineSessionResult<TResult> = OfflineCompletedResult<TResult> | OfflineCancelledResult;

export interface OfflineRenderCallbacks<TResult> {
  /** Called once before any frame or tile work. */
  readonly begin?: (context: OfflineSessionContext) => Awaitable<void>;
  /** Renderer-owned work for one fixed 512px tile. */
  readonly renderTile: (context: OfflineTileContext) => Awaitable<void>;
  /** Compose and/or encode a frame after all of its tiles have completed. */
  readonly completeFrame?: (context: OfflineFrameContext) => Awaitable<void>;
  /** Flush the encoder and return the integration-owned output. */
  readonly finalize: (context: OfflineSessionContext) => Awaitable<TResult>;
  /** Release partial output after expected cancellation. */
  readonly cancelled?: (context: OfflineSessionContext, reason: unknown) => Awaitable<void>;
  /** Release integration resources before an unexpected error is rethrown. */
  readonly failed?: (context: OfflineSessionContext, error: Error) => Awaitable<void>;
}

export interface OfflineRenderSession<TResult> {
  readonly id: string;
  readonly state: OfflineSessionState;
  readonly progress: OfflineRenderProgress;
  readonly cancellation: OfflineCancellationSignal;
  start(): Promise<OfflineSessionResult<TResult>>;
  cancel(reason?: unknown): void;
  subscribe(listener: (progress: OfflineRenderProgress) => void): () => void;
}

export interface OfflineRenderSessionOptions<TResult> {
  readonly id: string;
  readonly request: OfflineRenderRequest;
  readonly callbacks: OfflineRenderCallbacks<TResult>;
  /** Injectable monotonic clock for deterministic hosts and tests. */
  readonly now?: () => number;
}

export function createOfflineRenderSession<TResult>(
  options: OfflineRenderSessionOptions<TResult>,
): OfflineRenderSession<TResult> {
  return new CallbackOfflineRenderSession(options);
}

class CallbackOfflineRenderSession<TResult> implements OfflineRenderSession<TResult> {
  private readonly controller = new OfflineCancellationController();
  private readonly listeners = new Set<(progress: OfflineRenderProgress) => void>();
  private readonly frames: readonly ResampledCameraFrame[];
  private readonly context: OfflineSessionContext;
  private readonly now: () => number;
  private runPromise: Promise<OfflineSessionResult<TResult>> | null = null;
  private currentState: OfflineSessionState = 'idle';
  private completedFrames = 0;
  private completedTiles = 0;
  private currentFrameIndex: number | null = null;
  private currentTileIndex: number | null = null;

  public constructor(private readonly options: OfflineRenderSessionOptions<TResult>) {
    if (options.id.trim().length === 0) {
      throw new TypeError('Offline session id cannot be empty.');
    }
    const resolution = getOfflineResolution(options.request.resolution);
    const quality = getOfflineQuality(options.request.quality);
    this.frames = resampleCameraPath(options.request.cameraPath, OFFLINE_FRAME_RATE);
    const tilePlan = createOfflineTilePlan(resolution.width, resolution.height);
    this.now = options.now ?? defaultNow;
    this.context = {
      sessionId: options.id,
      request: options.request,
      resolution,
      quality,
      frameRate: OFFLINE_FRAME_RATE,
      tilePlan,
      frameCount: this.frames.length,
      cancellation: this.controller.signal,
    };
  }

  public get id(): string {
    return this.options.id;
  }

  public get state(): OfflineSessionState {
    return this.currentState;
  }

  public get cancellation(): OfflineCancellationSignal {
    return this.controller.signal;
  }

  public get progress(): OfflineRenderProgress {
    const totalTiles = this.frames.length * this.context.tilePlan.tiles.length;
    return {
      state: this.currentState,
      completedFrames: this.completedFrames,
      totalFrames: this.frames.length,
      completedTiles: this.completedTiles,
      totalTiles,
      currentFrameIndex: this.currentFrameIndex,
      currentTileIndex: this.currentTileIndex,
      fraction: totalTiles === 0 ? 1 : this.completedTiles / totalTiles,
    };
  }

  public start(): Promise<OfflineSessionResult<TResult>> {
    this.runPromise ??= this.run();
    return this.runPromise;
  }

  public cancel(reason?: unknown): void {
    this.controller.cancel(reason);
  }

  public subscribe(listener: (progress: OfflineRenderProgress) => void): () => void {
    this.listeners.add(listener);
    listener(this.progress);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async run(): Promise<OfflineSessionResult<TResult>> {
    const startedAt = this.now();
    try {
      this.controller.signal.throwIfCancelled();
      this.setState('rendering');
      await this.options.callbacks.begin?.(this.context);

      for (const frame of this.frames) {
        this.controller.signal.throwIfCancelled();
        this.currentFrameIndex = frame.frameIndex;
        const frameContext: OfflineFrameContext = { ...this.context, frame };

        for (const tile of this.context.tilePlan.tiles) {
          this.controller.signal.throwIfCancelled();
          this.currentTileIndex = tile.index;
          this.emitProgress();
          await this.options.callbacks.renderTile({ ...frameContext, tile });
          this.completedTiles += 1;
          this.emitProgress();
        }

        this.controller.signal.throwIfCancelled();
        await this.options.callbacks.completeFrame?.(frameContext);
        this.completedFrames += 1;
        this.currentTileIndex = null;
        this.emitProgress();
      }

      this.controller.signal.throwIfCancelled();
      this.currentFrameIndex = null;
      this.setState('finalizing');
      const output = await this.options.callbacks.finalize(this.context);
      this.controller.signal.throwIfCancelled();
      this.setState('completed');
      return {
        status: 'completed',
        output,
        ...this.metrics(startedAt),
      };
    } catch (error) {
      if (error instanceof OfflineRenderCancelledError || this.controller.signal.cancelled) {
        const reason = this.controller.signal.reason ?? (error instanceof OfflineRenderCancelledError ? error.reason : error);
        this.currentFrameIndex = null;
        this.currentTileIndex = null;
        this.setState('cancelled');
        await this.options.callbacks.cancelled?.(this.context, reason);
        return {
          status: 'cancelled',
          reason,
          ...this.metrics(startedAt),
        };
      }

      const normalized = error instanceof Error ? error : new Error(String(error));
      this.currentFrameIndex = null;
      this.currentTileIndex = null;
      this.setState('failed');
      await this.options.callbacks.failed?.(this.context, normalized);
      throw normalized;
    }
  }

  private metrics(startedAt: number): OfflineSessionMetrics {
    const progress = this.progress;
    return {
      completedFrames: progress.completedFrames,
      totalFrames: progress.totalFrames,
      completedTiles: progress.completedTiles,
      totalTiles: progress.totalTiles,
      elapsedMilliseconds: Math.max(0, this.now() - startedAt),
    };
  }

  private setState(state: OfflineSessionState): void {
    this.currentState = state;
    this.emitProgress();
  }

  private emitProgress(): void {
    const progress = this.progress;
    for (const listener of this.listeners) {
      listener(progress);
    }
  }
}

function defaultNow(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}
