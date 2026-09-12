/** One owner submits compute work; obsolete queued requests never reach the GPU. */
export class GpuScheduler {
  private running = false;
  private disposed = false;
  private jobs: { key: string; priority: number; run: () => Promise<void>; cancel: () => void }[] = [];

  get pending(): number { return this.jobs.length + Number(this.running); }

  schedule<T>(key: string, priority: number, task: () => Promise<T>): Promise<T | undefined> {
    if (this.disposed) return Promise.resolve(undefined);
    const old = this.jobs.findIndex(job => job.key === key);
    if (old >= 0) this.jobs.splice(old, 1)[0]!.cancel();
    return new Promise<T | undefined>((resolve, reject) => {
      this.jobs.push({ key, priority, cancel: () => resolve(undefined), run: async () => {
        try { resolve(await task()); } catch (error) { reject(error); }
      } });
      this.jobs.sort((a, b) => b.priority - a.priority);
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.running || this.disposed) return;
    this.running = true;
    try {
      while (!this.disposed && this.jobs.length > 0) await this.jobs.shift()!.run();
    } finally { this.running = false; }
  }

  dispose(): void {
    this.disposed = true;
    this.jobs.splice(0).forEach(job => job.cancel());
  }
}
