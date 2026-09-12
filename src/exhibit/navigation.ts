import {
  addVec3, cloneCamera, dotVec3, getCameraPose, lengthVec3, lookCamera,
  normalizeVec3, scaleVec3, subtractVec3,
} from '../camera/math';
import type { CameraState, Vec3 } from '../state/types';
import type { SurfaceHit } from './types';

export function isEditing(target: EventTarget | null): boolean {
  return !!target && 'tagName' in target
    && /^(INPUT|TEXTAREA|SELECT)$/.test(String(target.tagName))
    || !!(target && 'isContentEditable' in target && target.isContentEditable);
}

/** Translation slows near a fresh sampled plane; retreat is always available. */
export function moveCamera(
  camera: CameraState, requested: Vec3, seconds: number, boost: boolean,
  hit: SurfaceHit | null, frontier: boolean,
): CameraState {
  if (lengthVec3(requested) < 1e-12) return camera;
  const duration = Math.min(0.1, Math.max(0, seconds));
  let displacement = scaleVec3(normalizeVec3(requested), duration * camera.movementRate * (boost ? 4 : 1));
  if (hit) {
    const pose = getCameraPose(camera);
    const clearance = Math.max(0, dotVec3(subtractVec3(pose.position, hit.position), hit.normal));
    const outwardAmount = dotVec3(displacement, hit.normal);
    const outward = scaleVec3(hit.normal, Math.max(0, outwardAmount));
    const rest = subtractVec3(displacement, outward);
    const limit = frontier ? 0 : Math.max(0, clearance - hit.epsilon * 2) * duration / 0.85;
    const restLength = lengthVec3(rest);
    displacement = frontier
      ? subtractVec3(displacement, scaleVec3(hit.normal, Math.min(0, outwardAmount)))
      : addVec3(outward, scaleVec3(rest, restLength > 0 ? Math.min(1, limit / restLength) : 0));
  } else if (frontier) {
    // Without a fresh plane, allow only backwards travel at the precision boundary.
    const forward = getCameraPose(camera).forward;
    const inward = Math.max(0, dotVec3(displacement, forward));
    displacement = subtractVec3(displacement, scaleVec3(forward, inward));
  }
  return { ...cloneCamera(camera), pivot: addVec3(camera.pivot, displacement) };
}

interface NavigationOptions {
  camera: () => CameraState;
  apply: (camera: CameraState) => void;
  enabled: () => boolean;
  surface?: () => SurfaceHit | null;
  frontier?: () => boolean;
  command: (event: KeyboardEvent) => void;
}

export class Navigation {
  private readonly keys = new Set<string>();
  private readonly abort = new AbortController();
  private readonly doc: Document;
  private readonly win: Window;
  private gamepadFreeze = false;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly options: NavigationOptions) {
    this.doc = canvas.ownerDocument;
    this.win = this.doc.defaultView!;
    const eventOptions = { signal: this.abort.signal };
    canvas.addEventListener('click', () => {
      canvas.focus();
      if (this.options.enabled()) void canvas.requestPointerLock()?.catch(() => undefined);
    }, eventOptions);
    this.doc.addEventListener('mousemove', event => {
      if (this.doc.pointerLockElement === canvas && options.enabled()) {
        options.apply(lookCamera(options.camera(), -event.movementX * 0.12, event.movementY * 0.12));
      }
    }, eventOptions);
    this.win.addEventListener('keydown', event => {
      if ((event.target && 'tagName' in event.target && event.target.tagName === 'BUTTON' && ['Space', 'Enter'].includes(event.code)) || isEditing(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
      options.command(event);
      if (!options.enabled()) return;
      if (/^(Key[WASDQE]|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/.test(event.code)) {
        event.preventDefault();
        this.keys.add(event.code);
      }
    }, eventOptions);
    this.win.addEventListener('keyup', event => this.keys.delete(event.code), eventOptions);
    this.win.addEventListener('blur', () => this.clear(), eventOptions);
    this.doc.addEventListener('pointerlockchange', () => this.clear(), eventOptions);
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      if (!options.enabled()) return;
      const camera = options.camera();
      const delta = Math.max(-3, Math.min(3, event.deltaY * (event.deltaMode === 1 ? 16 : 1) / 100));
      if (event.shiftKey) {
        options.apply({ ...cloneCamera(camera), movementRate: Math.max(0.001, Math.min(16, camera.movementRate * 2 ** (-delta * 0.25))) });
        return;
      }
      const direction = scaleVec3(getCameraPose(camera).forward, -Math.sign(delta));
      options.apply(moveCamera(camera, direction, Math.min(0.1, Math.abs(delta) * 0.08), false,
        options.surface?.() ?? null, options.frontier?.() ?? false));
    }, { ...eventOptions, passive: false });
  }

  update(seconds: number): void {
    if (!this.doc.hasFocus()) { this.clear(); return; }
    const pad = this.win.navigator.getGamepads?.().find(value => value?.connected);
    if (pad && this.doc.activeElement === this.canvas) {
      const freeze = !!pad.buttons[0]?.pressed;
      if (freeze && !this.gamepadFreeze) this.options.command(new KeyboardEvent('keydown', { code: 'KeyF' }));
      this.gamepadFreeze = freeze;
    }
    if (!this.options.enabled()) { this.clear(); return; }
    const camera = this.options.camera();
    const basis = getCameraPose(camera);
    const held = (key: string, arrow?: string): number => Number(this.keys.has(key) || !!arrow && this.keys.has(arrow));
    let right = held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft');
    let forward = held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown');
    let up = held('KeyE') - held('KeyQ');
    let boost = held('ShiftLeft') + held('ShiftRight') > 0;
    if (pad && this.doc.activeElement === this.canvas) {
      const axis = (value: number): number => Math.abs(value) < 0.12 ? 0 : Math.sign(value) * ((Math.abs(value) - 0.12) / 0.88) ** 3;
      right += axis(pad.axes[0] ?? 0);
      forward -= axis(pad.axes[1] ?? 0);
      forward += (pad.buttons[7]?.value ?? 0) - (pad.buttons[6]?.value ?? 0);
      up += Number(pad.buttons[5]?.pressed) - Number(pad.buttons[4]?.pressed);
      boost ||= !!pad.buttons[10]?.pressed;
      const yaw = axis(pad.axes[2] ?? 0), pitch = axis(pad.axes[3] ?? 0);
      if (yaw || pitch) this.options.apply(lookCamera(this.options.camera(), -yaw * seconds * 90, pitch * seconds * 90));
    }
    const requested = addVec3(addVec3(scaleVec3(basis.right, right), scaleVec3(basis.forward, forward)), [0, 0, up]);
    if (right || forward || up) this.options.apply(moveCamera(this.options.camera(), requested, seconds, boost,
      this.options.surface?.() ?? null, this.options.frontier?.() ?? false));
  }

  clear(): void { this.keys.clear(); }
  dispose(): void { this.abort.abort(); this.clear(); }
}
