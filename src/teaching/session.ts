import { createOrbitCamera } from '../camera/math';
import { Navigation } from '../exhibit/navigation';
import type { GpuScheduler } from '../exhibit/scheduler';
import type { CloudPoint, SceneId, TeachingSource } from '../exhibit/types';
import type { GpuEngine } from '../renderer/engine';
import { createConfig, homeCamera, shapeBounds } from '../scenes';
import type { CameraState, Vec3 } from '../state/types';
import { createTeachingUI, type TeachingAction, type TeachingUI } from '../ui';
import { CheckpointStore } from './checkpoint';
import { drawTeachingImage, ObserverRenderer } from './observer';
import { TeachingPlayback } from './playback';

function source(scene: SceneId): TeachingSource {
  return { config: createConfig(scene), camera: homeCamera(createConfig(scene).shape), width: 64, height: 36, seed: 1 };
}
function observerHome(value: TeachingSource): CameraState {
  return createOrbitCamera({ yawDegrees: -22, pitchDegrees: 24, distance: shapeBounds(value.config.shape) * 3.1,
    pivot: [0.5, 0.3, 0], movementRate: 1.5 });
}

/** Logical playback survives closing its view and rebuilding the shared GPU device. */
export class TeachingSession {
  playback = new TeachingPlayback(source('mandelbulb'));
  popup: Window | null = null;
  private ui: TeachingUI | null = null;
  private observer: ObserverRenderer | null = null;
  private navigation: Navigation | null = null;
  private camera = observerHome(this.playback.source);
  private readonly store = new CheckpointStore();
  private generation = 0;
  private capturing = false;
  private cloudBusy = false;
  private cloudFace = 0;
  private cloud: CloudPoint[] = [];
  private lastDraw = 0;
  private lastUI = 0;
  private lastSave = 0;
  private savedRevision = -1;
  private saving = false;
  private storageAvailable = true;
  private disposed = false;
  private status = '';
  private readonly message = (event: MessageEvent): void => {
    if (event.origin === location.origin && event.source === this.popup && event.data?.type === 'teaching-ready') this.attach();
  };

  constructor(private readonly engine: () => GpuEngine | null, private readonly scheduler: () => GpuScheduler,
    private readonly report: (message: string) => void, private readonly wake: () => void) {
    window.addEventListener('message', this.message);
    const generation = this.generation;
    void this.store.load().then(value => {
      const restored = TeachingPlayback.restore(value);
      if (restored && this.generation === generation && !this.disposed && this.playback.cursor === 0 && this.playback.queue.length === 0) {
        this.playback = restored;
        this.camera = observerHome(restored.source);
      }
    }).catch(() => { this.storageAvailable = false; });
  }

  get visible(): boolean { return !!this.ui && !!this.popup && !this.popup.closed && !this.popup.document.hidden; }
  get window(): Window | null { return this.popup?.closed ? null : this.popup; }

  open(): void {
    if (this.popup && !this.popup.closed) { this.popup.focus(); return; }
    const url = new URL(location.href);
    url.search = '?view=teaching'; url.hash = '';
    this.popup = window.open(url.href, 'fractal-teaching', 'popup,width=1440,height=900');
    if (!this.popup) { this.report('Allow pop-up windows for this site, then open the teaching screen again.'); return; }
    this.playback.paused = false;
    this.popup.focus();
  }

  private attach(): void {
    if (!this.popup || this.popup.closed || this.disposed || !this.engine()) return;
    this.detach();
    const root = this.popup.document.getElementById('app');
    if (!root) return;
    this.ui = createTeachingUI(root, { onAction: action => this.action(action), onScene: scene => this.restart(scene) });
    this.observer = new ObserverRenderer(this.engine()!.device, this.ui.canvas);
    this.observer.setCloud(this.cloud);
    this.navigation = new Navigation(this.ui.canvas, {
      camera: () => this.camera, apply: camera => { this.camera = camera; }, enabled: () => true,
      command: event => { if (event.code === 'KeyR') this.action('home'); else this.command(event); },
    });
    this.popup.document.addEventListener('visibilitychange', this.wake);
    this.wake();
    this.popup.addEventListener('pagehide', () => {
      this.playback.paused = true;
      void this.save();
      this.detach();
    }, { once: true });
  }

  private detach(): void {
    this.navigation?.dispose(); this.navigation = null;
    this.observer?.dispose(); this.observer = null;
    this.ui?.dispose(); this.ui = null;
  }

  /** All playback shortcuts have identical meaning in either window. */
  command(event: KeyboardEvent): boolean {
    const commands: Record<string, TeachingAction> = { Space: 'pause', KeyT: 'toggle-speed', BracketLeft: 'slower', BracketRight: 'faster' };
    const action = commands[event.code];
    if (!action) return false;
    event.preventDefault();
    if (!event.repeat) this.action(action);
    return true;
  }

  action(action: TeachingAction): void {
    const previousSpeed = this.playback.speed, wasPaused = this.playback.paused;
    switch (action) {
      case 'pause': this.playback.paused = !this.playback.paused; break;
      case 'toggle-speed': this.playback.toggleSpeed(); break;
      case 'slower': this.playback.adjustSpeed(-1); break;
      case 'faster': this.playback.adjustSpeed(1); break;
      case 'step': this.playback.step(); break;
      case 'replay': this.playback.replay(); break;
      case 'restart': this.restart(this.playback.source.config.shape.kind); break;
      case 'home': this.camera = observerHome(this.playback.source); this.navigation?.clear(); break;
    }
    if ((previousSpeed >= 10 && this.playback.speed < 10) || (!wasPaused && this.playback.paused)) {
      this.generation++; // Discard any in-flight capture that omitted its event list.
      this.playback.requireDetailedPaths();
    }
  }

  restart(scene: SceneId): void {
    this.generation++;
    this.playback = new TeachingPlayback(source(scene));
    this.camera = observerHome(this.playback.source);
    this.cloudFace = 0; this.cloud = []; this.observer?.setCloud([]);
    this.status = ''; this.savedRevision = -1;
    void this.save();
  }

  rebuild(): void {
    this.generation++;
    this.detach();
    this.cloudFace = 0; this.cloud = [];
    this.attach();
  }

  tick(seconds: number, now: number): void {
    if (this.popup?.closed && this.ui) { this.playback.paused = true; this.detach(); void this.save(); }
    if (this.visible && this.engine()) {
      this.navigation?.update(seconds);
      this.playback.advance(seconds);
      this.prefetch();
      this.buildCloud();
      if (now - this.lastDraw >= 1000 / 30) {
        this.lastDraw = now;
        this.observer?.render(this.camera, this.playback.source, this.playback.current, this.playback.progress);
      }
      if (now - this.lastUI >= 100) {
        this.lastUI = now;
        const path = this.playback.current;
        const pixel = path?.pixel ?? -1;
        drawTeachingImage(this.ui!.imageCanvas, this.playback.source, this.playback.sums,
          this.playback.counts, this.playback.incomplete, pixel);
        const contribution: Vec3 = [0, 0, 0];
        const played = path?.events.slice(0, Math.floor(this.playback.progress * path.events.length)) ?? [];
        for (const event of played) if (event.kind === 'contribution') {
          for (let channel = 0; channel < 3; channel++) contribution[channel]! += event.value[channel]!;
        }
        this.ui!.update({ paused: this.playback.paused, speed: this.playback.speed,
          scene: this.playback.source.config.shape.kind, samples: this.playback.sampleCount,
          pixelSamples: this.playback.counts[pixel] ?? 0,
          status: this.status || (path?.truncated ? 'Event display shortened · the full lighting calculation still completed' : this.playback.replaying ? 'Replaying · image unchanged' : this.playback.paused ? 'Paused · take a closer look'
            : this.playback.waiting ? 'Calculating the next path' : this.playback.speed >= 10 ? 'Building the image · fast playback' : 'One path in five seconds at 1×'),
          event: this.playback.event, contribution, average: this.playback.average(pixel) });
      }
    }
    if (now - this.lastSave >= 5000) { this.lastSave = now; void this.save(); }
  }

  private prefetch(): void {
    if (this.capturing || !this.playback.needsPath || (this.playback.paused && this.playback.current)) return;
    const engine = this.engine(); if (!engine) return;
    const generation = this.generation;
    const identity = this.playback.nextIdentity;
    const source = this.playback.source;
    this.capturing = true;
    void this.scheduler().schedule('teaching-path', 1, () => engine.capturePath(source, identity.pixel, identity.sampleIndex,
      this.playback.paused || this.playback.speed < 10 || identity.sampleIndex % 10 === 0)).then(path => {
      if (path && generation === this.generation) this.playback.append(path);
    }).catch(error => { if (generation === this.generation) { this.status = 'Path paused: ' + String(error); this.playback.paused = true; } })
      .finally(() => { this.capturing = false; });
  }

  private buildCloud(): void {
    if (this.cloudBusy || this.cloudFace >= 6) return;
    const engine = this.engine(); if (!engine) return;
    const generation = this.generation, face = this.cloudFace;
    const shape = this.playback.source.config.shape;
    this.cloudBusy = true;
    void this.scheduler().schedule('teaching-cloud', 0, () => engine.captureCloud(shape, face)).then(points => {
      if (points && generation === this.generation) {
        this.cloud.push(...points); this.cloudFace++; this.observer?.setCloud(this.cloud);
      }
    }).catch(error => { this.report('Teaching surface preview: ' + String(error)); this.cloudFace = 6; })
      .finally(() => { this.cloudBusy = false; });
  }

  async save(): Promise<void> {
    if (!this.storageAvailable || this.saving || this.savedRevision === this.playback.revision) return;
    this.saving = true;
    const revision = this.playback.revision, generation = this.generation;
    try {
      await this.store.save(this.playback.checkpoint());
      if (generation === this.generation) this.savedRevision = revision;
    } catch { this.storageAvailable = false; this.report('This browser cannot save teaching progress; playback will continue for this session.'); }
    finally { this.saving = false; }
  }

  dispose(): void {
    this.disposed = true; this.generation++;
    window.removeEventListener('message', this.message);
    this.detach(); void this.save().finally(() => this.store.close());
    this.popup?.close(); this.popup = null;
  }
}
