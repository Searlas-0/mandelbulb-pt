import { cloneCamera, dotVec3, getCameraPose, lengthVec3, subtractVec3 } from '../camera/math';
import { GpuEngine } from '../renderer/engine';
import { createConfig, homeCamera } from '../scenes';
import type { CameraState } from '../state/types';
import { TeachingSession } from '../teaching/session';
import { createExplorerUI, type ExplorerAction, type ExplorerUI } from '../ui';
import { cinematicCamera } from './cinematic';
import { adjustEpsilon, adjustShape, updateConfig } from './config';
import { Navigation } from './navigation';
import { GpuScheduler } from './scheduler';
import type { ExhibitConfig, ResolvedRenderPolicy, Shape, SurfaceHit } from './types';

/** Owns the single GPU and two independent camera/configuration states. */
export class ExhibitApplication {
  private config = createConfig();
  private camera = homeCamera(this.config.shape);
  private frozen = false;
  private deep = false;
  private deepBusy = false;
  private deepEntry: { camera: CameraState; distance: number } | null = null;
  private demoSaved: ExhibitConfig | null = null;
  private demoStart = 0;
  private demoFullscreen = false;
  private selectedControl: 1 | 2 | 3 = 1;
  private engine: GpuEngine | null = null;
  private scheduler = new GpuScheduler();
  private readonly ui: ExplorerUI;
  private readonly navigation: Navigation;
  private readonly teaching: TeachingSession;
  private generation = 0;
  private sceneRevision = 0;
  private rendering = false;
  private probing = false;
  private lastProbe = 0;
  private recovering = false;
  private recoveryAttempts = 0;
  private stopped = false;
  private lastMotion = performance.now();
  private frameHandles: [Window, number][] = [];
  private frameTicket = 0;
  private lastTime = 0;
  private lastUI = 0;
  private lastComplete = 0;
  private fps = 0;
  private movingScale = 0.5;
  private policy: ResolvedRenderPolicy | null = null;
  private samples = 0;
  private status = 'Preparing graphics';
  private surface: { hit: SurfaceHit; camera: CameraState; time: number; revision: number } | null = null;

  constructor(root: HTMLElement) {
    this.ui = createExplorerUI(root, {
      onShape: shape => this.changeShape(shape), onPatch: patch => this.patch(patch),
      onAction: action => this.action(action), onSelectControl: control => { this.selectedControl = control; },
    });
    this.teaching = new TeachingSession(() => this.engine, () => this.scheduler, message => { this.status = message; }, () => this.nextFrame());
    this.navigation = new Navigation(this.ui.canvas, {
      camera: () => this.camera, enabled: () => !this.frozen && !this.demoSaved,
      apply: camera => { this.camera = camera; this.lastMotion = performance.now(); },
      surface: () => this.currentSurface() ?? this.surface?.hit ?? null, frontier: () => this.atFrontier() || !!this.surface && !this.currentSurface(), command: event => this.command(event),
    });
    document.addEventListener('visibilitychange', () => this.nextFrame());
    window.addEventListener('pagehide', () => this.dispose(), { once: true });
    // A deliberately small diagnostics surface for integration tests and stall rehearsals.
    Object.defineProperty(window, '__exhibit', { configurable: true, value: {
      snapshot: () => structuredClone({ config: this.config, camera: this.camera, frozen: this.frozen,
        deep: this.deep, demo: !!this.demoSaved, policy: this.policy, samples: this.samples, fps: this.fps,
        pending: this.scheduler.pending, ready: !!this.engine, status: this.status,
        teaching: { cursor: this.teaching.playback.cursor, samples: this.teaching.playback.sampleCount,
          paused: this.teaching.playback.paused, speed: this.teaching.playback.speed,
          source: this.teaching.playback.source, queue: this.teaching.playback.queue.length } }),
      checkpoint: () => this.teaching.save(),
    } });
  }

  async start(): Promise<void> {
    await this.initialise();
    if (!this.stopped) this.nextFrame();
  }

  private async initialise(): Promise<void> {
    const generation = ++this.generation;
    this.ui.setLoading('Preparing the fractals…');
    try {
      const engine = await GpuEngine.create(this.ui.canvas, message => {
        if (generation !== this.generation || this.stopped) return;
        if (message.startsWith('Graphics device lost')) { void this.recover(); return; }
        this.status = message;
        if (message.startsWith('Graphics error')) this.ui.setError(message);
      });
      if (generation !== this.generation || this.stopped) { engine.dispose(); return; }
      this.engine = engine;
      this.status = 'Click the scene to explore';
      this.ui.setLoading(null); this.ui.setError(null);
      this.teaching.rebuild();
    } catch (error) {
      this.status = 'Graphics unavailable';
      this.ui.setLoading(null);
      this.ui.setError(String(error instanceof Error ? error.message : error));
    }
  }

  private async recover(): Promise<void> {
    if (this.recovering || this.stopped) return;
    this.recovering = true;
    this.generation++;
    this.scheduler.dispose(); this.scheduler = new GpuScheduler();
    const old = this.engine; this.engine = null;
    this.deep = false; this.deepBusy = false; this.deepEntry = null;
    this.surface = null; this.policy = null;
    old?.dispose();
    this.ui.setLoading('Restoring graphics… Your teaching image is preserved.');
    if (++this.recoveryAttempts <= 3) await this.initialise();
    else { this.ui.setLoading(null); this.ui.setError('The graphics device repeatedly disconnected. Reload this page to try again.'); }
    this.recovering = false;
  }

  private currentSurface(): SurfaceHit | null {
    const sample = this.surface;
    if (!sample || sample.revision !== this.sceneRevision || performance.now() - sample.time > 5000) return null;
    const pose = getCameraPose(this.camera), old = getCameraPose(sample.camera);
    if (dotVec3(pose.forward, old.forward) < 0.94 || lengthVec3(subtractVec3(pose.position, old.position)) > sample.hit.distance * 0.5) return null;
    const displacement = subtractVec3(sample.hit.position, pose.position);
    const distance = dotVec3(displacement, pose.forward);
    return distance > 0 ? { ...sample.hit, distance } : null;
  }

  private atFrontier(): boolean {
    const depth = this.currentSurface()?.distance ?? getCameraPose(this.camera).distance;
    return this.policy?.precision === 'limit' || this.policy?.precision === 'deep-unavailable'
      || !!this.deepEntry && depth < this.deepEntry.distance * 2 ** -40;
  }

  private patch(patch: Partial<ExhibitConfig>): void {
    if (this.demoSaved) return;
    const leaveDeep = !!patch.shape && this.deep;
    this.config = updateConfig(this.config, patch);
    if (leaveDeep) this.home();
    if (Object.keys(patch).some(key => key !== 'exposure' && key !== 'colourMode')) this.lastMotion = performance.now();
    if (patch.shape || patch.epsilon !== undefined || patch.iterations !== undefined || patch.optimise !== undefined || patch.marchSteps !== undefined || patch.stepFraction !== undefined) {
      this.sceneRevision++; this.surface = null;
    }
    this.publish();
  }

  private changeShape(shape: Shape): void {
    if (this.demoSaved) return;
    if (shape.kind !== this.config.shape.kind) {
      this.config = createConfig(shape.kind);
      this.home();
    } else this.patch({ shape });
  }

  private home(): void {
    this.camera = homeCamera(this.config.shape);
    this.deep = false; this.deepEntry = null; this.surface = null;
    this.sceneRevision++; this.lastMotion = performance.now(); this.navigation.clear();
    this.publish();
  }

  private action(action: ExplorerAction): void {
    if (action === 'teaching') { this.teaching.open(); return; }
    if (action === 'demo') { this.toggleDemo(); return; }
    if (this.demoSaved) return;
    switch (action) {
      case 'freeze': this.frozen = !this.frozen; this.navigation.clear(); break;
      case 'home': this.home(); break;
      case 'optimise': this.patch({ optimise: !this.config.optimise }); break;
      case 'deep': void this.toggleDeep(); break;
      case 'save': void this.saveImage(); break;
    }
  }

  private async toggleDeep(): Promise<void> {
    if (this.deepBusy || !this.engine || this.config.shape.kind !== 'mandelbulb') return;
    if (this.deep) {
      if (this.deepEntry) this.camera = cloneCamera(this.deepEntry.camera);
      this.deep = false; this.deepEntry = null; this.surface = null; this.lastMotion = performance.now();
      return;
    }
    const engine = this.engine, generation = this.generation, revision = this.sceneRevision;
    this.deepBusy = true; this.status = 'Checking enhanced precision…';
    try {
      const available = await this.scheduler.schedule('deep', 3, () => engine.prepareDeep());
      if (generation === this.generation && revision === this.sceneRevision && !this.demoSaved) {
        if (available) {
          this.deepEntry = { camera: cloneCamera(this.camera), distance: this.currentSurface()?.distance ?? getCameraPose(this.camera).distance };
          this.deep = true; this.status = 'Enhanced precision ready · G returns to the entry view';
        } else this.status = 'Enhanced precision is unavailable on this GPU';
      }
    } catch (error) { this.status = 'Enhanced precision unavailable: ' + String(error); }
    finally { this.deepBusy = false; }
  }

  private toggleDemo(): void {
    this.navigation.clear(); document.exitPointerLock();
    if (this.demoSaved) {
      this.config = this.demoSaved; this.demoSaved = null;
      this.home();
      if (this.demoFullscreen && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      this.demoFullscreen = false;
    } else {
      this.demoSaved = structuredClone(this.config);
      this.home(); this.config = updateConfig(this.config, { optimise: true });
      this.demoStart = performance.now(); this.ui.setPresenterOpen(false);
      if (!document.fullscreenElement) {
        this.demoFullscreen = true;
        void document.documentElement.requestFullscreen?.().catch(() => { this.demoFullscreen = false; });
      }
    }
  }

  private command(event: KeyboardEvent): void {
    if (this.teaching.command(event)) return;
    const actions: Record<string, ExplorerAction> = { KeyF: 'freeze', KeyR: 'home', KeyO: 'optimise', KeyG: 'deep', KeyM: 'demo', KeyV: 'teaching' };
    if (actions[event.code]) { event.preventDefault(); if (!event.repeat) this.action(actions[event.code]!); return; }
    if (this.demoSaved) return;
    if (/^Digit[123]$/.test(event.code)) { event.preventDefault(); this.selectedControl = Number(event.code.slice(-1)) as 1 | 2 | 3; }
    const direction = ['Equal', 'NumpadAdd'].includes(event.code) ? 1 : ['Minus', 'NumpadSubtract'].includes(event.code) ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    if (this.selectedControl === 1) this.patch({ shape: adjustShape(this.config.shape, direction) });
    else if (!this.config.optimise && this.selectedControl === 2) this.patch({ epsilon: adjustEpsilon(this.config.epsilon, direction) });
    else if (!this.config.optimise && (this.config.shape.kind === 'mandelbulb' || this.config.shape.kind === 'mandelbox')) this.patch({ iterations: this.config.iterations + direction * 4 });
  }

  private async saveImage(): Promise<void> {
    const engine = this.engine; if (!engine) return;
    try {
      const image = await this.scheduler.schedule('png', 2, () => engine.capturePng());
      if (!image) return;
      const url = URL.createObjectURL(image), anchor = document.createElement('a');
      anchor.href = url; anchor.download = 'fractal-' + this.config.shape.kind + '.png'; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { this.status = 'Image could not be saved: ' + String(error); }
  }

  private nextFrame(): void {
    if (this.stopped) return;
    for (const [win, handle] of this.frameHandles) { if (!win.closed) win.cancelAnimationFrame(handle); }
    this.frameHandles = [];
    const ticket = ++this.frameTicket;
    const callback = (time: number): void => { if (ticket === this.frameTicket) this.tick(time); };
    this.frameHandles.push([window, window.requestAnimationFrame(callback)]);
    const child = this.teaching.window;
    if (child) this.frameHandles.push([child, child.requestAnimationFrame(callback)]);
  }

  private tick(_time: number): void {
    if (this.stopped) return;
    // Each window has a different time origin: always use the owner's monotonic clock.
    const now = performance.now(), seconds = Math.min(0.1, Math.max(0, (now - (this.lastTime || now)) / 1000));
    this.lastTime = now;
    try {
      if (!document.hidden) {
        this.navigation.update(seconds);
        if (this.demoSaved) this.camera = cinematicCamera(homeCamera(this.config.shape), (now - this.demoStart) / 1000);
        this.probe(now);
        this.render(now);
      }
      this.teaching.tick(seconds, now);
      if (now - this.lastUI >= 100) {
        this.lastUI = now;
        this.publish();
      }
    } catch (error) { this.ui.setError(String(error)); }
    this.nextFrame();
  }

  private publish(): void {
    this.ui.update({ config: this.config, frozen: this.frozen, moving: !!this.demoSaved || performance.now() - this.lastMotion < 650, demo: !!this.demoSaved, deep: this.deep,
      selectedControl: this.selectedControl, status: this.atFrontier() ? 'Precision limit · move backwards or press R' : this.status,
      fps: this.fps, samples: this.samples, policy: this.policy ? { ...this.policy, epsilon: this.currentSurface()?.epsilon ?? this.policy.epsilon } : null });
  }

  private probe(now: number): void {
    if (this.probing || !this.engine || this.demoSaved || now - this.lastProbe < (now - this.lastMotion < 650 ? 100 : 1000)) return;
    const engine = this.engine, generation = this.generation, revision = this.sceneRevision;
    const rect = this.ui.canvas.getBoundingClientRect();
    const camera = cloneCamera(this.camera);
    const input = { config: structuredClone(this.config), camera, width: Math.max(8, Math.round(rect.width)),
      height: Math.max(8, Math.round(rect.height)), moving: now - this.lastMotion < 650, deep: this.deep,
      projectionDistance: this.currentSurface()?.distance };
    this.lastProbe = now; this.probing = true;
    void this.scheduler.schedule('surface-probe', 3, () => engine.probeSurface(input)).then(hit => {
      if (generation !== this.generation || revision !== this.sceneRevision || hit === undefined) return;
      if (hit) this.surface = { hit, camera, time: performance.now(), revision };
      else if (JSON.stringify(camera) === JSON.stringify(this.camera)) this.surface = null;
    }).catch(error => { if (generation === this.generation) this.status = 'Surface check unavailable: ' + String(error); })
      .finally(() => { this.probing = false; });
  }

  private render(now: number): void {
    if (this.rendering || !this.engine) return;
    const moving = !!this.demoSaved || now - this.lastMotion < 650;
    const rect = this.ui.canvas.getBoundingClientRect();
    const cap = Math.min(1, 1920 / Math.max(1, rect.width), 1080 / Math.max(1, rect.height));
    const scale = cap * (moving ? this.movingScale : 1);
    const input = { config: structuredClone(this.config), camera: cloneCamera(this.camera),
      width: Math.max(8, Math.round(rect.width * scale)), height: Math.max(8, Math.round(rect.height * scale)),
      moving, deep: this.deep, projectionDistance: this.currentSurface()?.distance };
    const engine = this.engine, generation = this.generation;
    this.rendering = true;
    void this.scheduler.schedule('explorer', 2, async () => {
      const start = performance.now();
      let frame = await engine.renderExplorer(input);
      while (!frame.complete && performance.now() - start < 12 && this.scheduler.pending <= 1) {
        frame = await engine.renderExplorer(input);
      }
      return frame;
    }).then(frame => {
      if (!frame || generation !== this.generation) return;
      this.policy = frame.policy; this.samples = frame.samples;
      if (frame.complete) {
        const time = performance.now();
        if (this.lastComplete) {
          const elapsed = time - this.lastComplete;
          this.fps = this.fps ? this.fps * 0.7 + 1000 / elapsed * 0.3 : 1000 / elapsed;
          if (moving && elapsed > 40) this.movingScale = Math.max(0.25, this.movingScale * 0.8);
          else if (moving && elapsed < 25) this.movingScale = Math.min(1, this.movingScale * 1.1);
        }
        this.lastComplete = time;
        if (frame.centre && frame.source && JSON.stringify(frame.source.config) === JSON.stringify(this.config)) {
          this.surface = { hit: frame.centre, camera: frame.source.camera, time, revision: this.sceneRevision };
        }
        if (!this.deepBusy && !this.status.includes('unavailable') && !this.status.includes('pop-up')) {
          this.status = moving ? 'Exploring · move, look, predict' : this.frozen ? 'Camera frozen · lighting is refining'
            : 'Lighting is refining · try a different shape';
        }
      }
    }).catch(error => {
      if (generation === this.generation) { this.status = String(error); this.ui.setError(this.status); }
    }).finally(() => { this.rendering = false; });
  }

  dispose(): void {
    if (this.stopped) return;
    this.stopped = true; this.generation++;
    this.teaching.dispose(); this.navigation.dispose(); this.scheduler.dispose();
    this.engine?.dispose(); this.engine = null; this.ui.dispose();
  }
}
