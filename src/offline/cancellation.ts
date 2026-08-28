export type OfflineCancellationListener = (reason: unknown) => void;

export interface OfflineCancellationSignal {
  readonly cancelled: boolean;
  readonly reason: unknown;
  throwIfCancelled(): void;
  subscribe(listener: OfflineCancellationListener): () => void;
}

export class OfflineRenderCancelledError extends Error {
  public readonly reason: unknown;

  public constructor(reason: unknown = 'Offline render cancelled.') {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = 'OfflineRenderCancelledError';
    this.reason = reason;
  }
}

class MutableOfflineCancellationSignal implements OfflineCancellationSignal {
  private readonly listeners = new Set<OfflineCancellationListener>();
  private cancellationReason: unknown;
  private isCancelled = false;

  public get cancelled(): boolean {
    return this.isCancelled;
  }

  public get reason(): unknown {
    return this.cancellationReason;
  }

  public cancel(reason: unknown): void {
    if (this.isCancelled) {
      return;
    }
    this.isCancelled = true;
    this.cancellationReason = reason;
    for (const listener of [...this.listeners]) {
      listener(reason);
    }
    this.listeners.clear();
  }

  public throwIfCancelled(): void {
    if (this.isCancelled) {
      throw new OfflineRenderCancelledError(this.cancellationReason);
    }
  }

  public subscribe(listener: OfflineCancellationListener): () => void {
    if (this.isCancelled) {
      listener(this.cancellationReason);
      return () => undefined;
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export class OfflineCancellationController {
  private readonly mutableSignal = new MutableOfflineCancellationSignal();

  public get signal(): OfflineCancellationSignal {
    return this.mutableSignal;
  }

  public cancel(reason: unknown = 'Offline render cancelled.'): void {
    this.mutableSignal.cancel(reason);
  }
}
