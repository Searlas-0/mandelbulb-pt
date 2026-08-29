import {
  cloneCameraPathFrameV3,
  clonePrecisionCheckpointV3,
  validateCameraPathV3,
  type CameraPathFrameV3,
  type CameraPathV3,
  type PrecisionCheckpointV3,
} from './path-v3';

export type Awaitable<T> = T | PromiseLike<T>;

export type AnimationProductionStage =
  | 'idle'
  | 'planning'
  | 'previewing-move'
  | 'settling'
  | 'building-checkpoint'
  | 'refining-geometry'
  | 'accumulating-transport'
  | 'encoding-frame'
  | 'persisting'
  | 'finalizing'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface AnimationProductionProgress {
  readonly productionId: string;
  readonly stage: AnimationProductionStage;
  readonly completedFrames: number;
  readonly totalFrames: number;
  readonly currentFrameIndex: number | null;
  readonly fraction: number;
}

export interface AnimationProductionPlanContext {
  readonly productionId: string;
  readonly signal: AbortSignal;
}

export interface AnimationProductionContext extends AnimationProductionPlanContext {
  readonly plan: CameraPathV3;
}

export interface AnimationProductionFrameContext extends AnimationProductionContext {
  readonly frame: CameraPathFrameV3;
  readonly previousFrame: CameraPathFrameV3 | null;
  readonly checkpoint: PrecisionCheckpointV3;
  readonly previousCheckpoint: PrecisionCheckpointV3 | null;
  readonly checkpointChanged: boolean;
}

export interface AnimationProductionCallbacks<TResult> {
  /** Real-time direct render used only to visibly move to the next output pose. */
  readonly previewTransition: (
    context: AnimationProductionFrameContext,
  ) => Awaitable<void>;
  /** Freeze input and wait for the target pose to become stationary. */
  readonly settleFrame: (
    context: AnimationProductionFrameContext,
  ) => Awaitable<void>;
  /** Build or activate a stationary precision cell when the frame changes cell. */
  readonly buildCheckpoint?: (
    context: AnimationProductionFrameContext,
  ) => Awaitable<void>;
  readonly refineGeometry: (
    context: AnimationProductionFrameContext,
  ) => Awaitable<void>;
  readonly accumulateTransport: (
    context: AnimationProductionFrameContext,
  ) => Awaitable<void>;
  readonly encodeFrame: (
    context: AnimationProductionFrameContext,
  ) => Awaitable<void>;
  /** Persist frame/job progress after the encoder has accepted the frame. */
  readonly persistFrame?: (
    context: AnimationProductionFrameContext,
  ) => Awaitable<void>;
  readonly finalize: (
    context: AnimationProductionContext,
  ) => Awaitable<TResult>;
  readonly cancelled?: (
    context: AnimationProductionContext | AnimationProductionPlanContext,
    reason: unknown,
  ) => Awaitable<void>;
  readonly failed?: (
    context: AnimationProductionContext | AnimationProductionPlanContext,
    error: Error,
  ) => Awaitable<void>;
}

export type AnimationProductionPlanSource =
  | CameraPathV3
  | ((context: AnimationProductionPlanContext) => Awaitable<CameraPathV3>);

export interface AnimationProductionOptions<TResult> {
  readonly id: string;
  readonly plan: AnimationProductionPlanSource;
  readonly callbacks: AnimationProductionCallbacks<TResult>;
  readonly signal?: AbortSignal;
}

export interface CompletedAnimationProduction<TResult> {
  readonly status: 'completed';
  readonly output: TResult;
  readonly completedFrames: number;
  readonly totalFrames: number;
}

export interface CancelledAnimationProduction {
  readonly status: 'cancelled';
  readonly reason: unknown;
  readonly completedFrames: number;
  readonly totalFrames: number;
}

export type AnimationProductionResult<TResult> =
  | CompletedAnimationProduction<TResult>
  | CancelledAnimationProduction;

export interface AnimationProductionSession<TResult> {
  readonly id: string;
  readonly stage: AnimationProductionStage;
  readonly progress: AnimationProductionProgress;
  readonly signal: AbortSignal;
  readonly resolvedPlan: CameraPathV3 | null;
  start(): Promise<AnimationProductionResult<TResult>>;
  cancel(reason?: unknown): void;
  subscribe(listener: (progress: AnimationProductionProgress) => void): () => void;
}

export function createAnimationProduction<TResult>(
  options: AnimationProductionOptions<TResult>,
): AnimationProductionSession<TResult> {
  return new CallbackAnimationProduction(options);
}

class CallbackAnimationProduction<TResult> implements AnimationProductionSession<TResult> {
  private readonly controller = new AbortController();
  private readonly listeners = new Set<(progress: AnimationProductionProgress) => void>();
  private readonly removeExternalAbortListener: (() => void) | null;
  private currentStage: AnimationProductionStage = 'idle';
  private completedFrames = 0;
  private totalFrames = 0;
  private currentFrameIndex: number | null = null;
  private planSnapshot: CameraPathV3 | null = null;
  private runPromise: Promise<AnimationProductionResult<TResult>> | null = null;

  public constructor(private readonly options: AnimationProductionOptions<TResult>) {
    if (options.id.trim().length === 0) {
      throw new TypeError('Animation production id cannot be empty.');
    }
    const externalSignal = options.signal;
    if (externalSignal === undefined) {
      this.removeExternalAbortListener = null;
    } else if (externalSignal.aborted) {
      this.controller.abort(externalSignal.reason);
      this.removeExternalAbortListener = null;
    } else {
      const abort = (): void => this.controller.abort(externalSignal.reason);
      externalSignal.addEventListener('abort', abort, { once: true });
      this.removeExternalAbortListener = () => externalSignal.removeEventListener('abort', abort);
    }
  }

  public get id(): string {
    return this.options.id;
  }

  public get stage(): AnimationProductionStage {
    return this.currentStage;
  }

  public get signal(): AbortSignal {
    return this.controller.signal;
  }

  public get resolvedPlan(): CameraPathV3 | null {
    return this.planSnapshot === null ? null : validateCameraPathV3(this.planSnapshot);
  }

  public get progress(): AnimationProductionProgress {
    return {
      productionId: this.options.id,
      stage: this.currentStage,
      completedFrames: this.completedFrames,
      totalFrames: this.totalFrames,
      currentFrameIndex: this.currentFrameIndex,
      fraction: this.totalFrames === 0
        ? this.currentStage === 'completed' ? 1 : 0
        : this.completedFrames / this.totalFrames,
    };
  }

  public start(): Promise<AnimationProductionResult<TResult>> {
    this.runPromise ??= this.run();
    return this.runPromise;
  }

  public cancel(reason: unknown = new DOMException(
    'Animation production was cancelled.',
    'AbortError',
  )): void {
    if (!this.controller.signal.aborted) {
      this.controller.abort(reason);
    }
  }

  public subscribe(listener: (progress: AnimationProductionProgress) => void): () => void {
    this.listeners.add(listener);
    listener(this.progress);
    return () => this.listeners.delete(listener);
  }

  private async run(): Promise<AnimationProductionResult<TResult>> {
    const planContext: AnimationProductionPlanContext = {
      productionId: this.options.id,
      signal: this.controller.signal,
    };
    let productionContext: AnimationProductionContext | null = null;

    try {
      this.throwIfAborted();
      this.setStage('planning');
      const suppliedPlan = typeof this.options.plan === 'function'
        ? await this.options.plan(planContext)
        : this.options.plan;
      this.throwIfAborted();
      const plan = validateCameraPathV3(suppliedPlan);
      this.planSnapshot = plan;
      this.totalFrames = plan.frames.length;
      productionContext = { ...planContext, plan };
      this.emitProgress();

      let previousFrame: CameraPathFrameV3 | null = null;
      let previousCheckpoint: PrecisionCheckpointV3 | null = null;
      for (const storedFrame of plan.frames) {
        this.throwIfAborted();
        const frame = cloneCameraPathFrameV3(storedFrame);
        const checkpoint = checkpointForFrame(plan, frame);
        const checkpointChanged = previousCheckpoint?.id !== checkpoint.id;
        const frameContext: AnimationProductionFrameContext = {
          ...productionContext,
          frame,
          previousFrame,
          checkpoint,
          previousCheckpoint,
          checkpointChanged,
        };
        this.currentFrameIndex = frame.frameIndex;

        await this.runFrameStage(
          'previewing-move',
          () => this.options.callbacks.previewTransition(frameContext),
        );
        await this.runFrameStage(
          'settling',
          () => this.options.callbacks.settleFrame(frameContext),
        );
        if (checkpointChanged) {
          await this.runFrameStage(
            'building-checkpoint',
            () => this.options.callbacks.buildCheckpoint?.(frameContext),
          );
        }
        await this.runFrameStage(
          'refining-geometry',
          () => this.options.callbacks.refineGeometry(frameContext),
        );
        await this.runFrameStage(
          'accumulating-transport',
          () => this.options.callbacks.accumulateTransport(frameContext),
        );
        await this.runFrameStage(
          'encoding-frame',
          () => this.options.callbacks.encodeFrame(frameContext),
        );
        await this.runFrameStage(
          'persisting',
          () => this.options.callbacks.persistFrame?.(frameContext),
        );

        this.completedFrames += 1;
        previousFrame = cloneCameraPathFrameV3(frame);
        previousCheckpoint = clonePrecisionCheckpointV3(checkpoint);
        this.emitProgress();
      }

      this.currentFrameIndex = null;
      this.throwIfAborted();
      this.setStage('finalizing');
      const output = await this.options.callbacks.finalize(productionContext);
      this.setStage('completed');
      return {
        status: 'completed',
        output,
        completedFrames: this.completedFrames,
        totalFrames: this.totalFrames,
      };
    } catch (error) {
      if (this.controller.signal.aborted) {
        const reason = this.controller.signal.reason ?? error;
        this.currentFrameIndex = null;
        this.setStage('cancelled');
        await this.runCleanup(() => this.options.callbacks.cancelled?.(
          productionContext ?? planContext,
          reason,
        ));
        return {
          status: 'cancelled',
          reason,
          completedFrames: this.completedFrames,
          totalFrames: this.totalFrames,
        };
      }

      const normalized = error instanceof Error ? error : new Error(String(error));
      this.currentFrameIndex = null;
      this.setStage('failed');
      await this.runCleanup(() => this.options.callbacks.failed?.(
        productionContext ?? planContext,
        normalized,
      ));
      throw normalized;
    } finally {
      this.removeExternalAbortListener?.();
    }
  }

  private async runFrameStage(
    stage: AnimationProductionStage,
    operation: () => Awaitable<void> | undefined,
  ): Promise<void> {
    this.throwIfAborted();
    this.setStage(stage);
    await operation();
    this.throwIfAborted();
  }

  private async runCleanup(operation: () => Awaitable<void> | undefined): Promise<void> {
    try {
      await operation();
    } catch {
      // Cleanup must not replace the production's cancellation reason or failure.
    }
  }

  private throwIfAborted(): void {
    this.controller.signal.throwIfAborted();
  }

  private setStage(stage: AnimationProductionStage): void {
    this.currentStage = stage;
    this.emitProgress();
  }

  private emitProgress(): void {
    const snapshot = this.progress;
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Observers cannot interrupt rendering, encoding, or persistence.
      }
    }
  }
}

function checkpointForFrame(
  plan: CameraPathV3,
  frame: CameraPathFrameV3,
): PrecisionCheckpointV3 {
  const checkpoint = plan.checkpoints.find((candidate) => candidate.id === frame.checkpointId);
  if (checkpoint === undefined) {
    throw new Error(`Frame ${frame.frameIndex} references missing checkpoint ${frame.checkpointId}.`);
  }
  return clonePrecisionCheckpointV3(checkpoint);
}
