import {
  cameraStatesEqual,
  cloneCamera,
  dollyCamera,
  orbitCamera,
  panCamera,
  translateCamera,
} from './math';
import type { CameraMovement } from './math';
import type { CameraState } from '../state/types';

export type CameraChangeKind = 'orbit' | 'pan' | 'dolly' | 'move' | 'reset';

export interface CameraControllerOptions {
  initialState: CameraState;
  resetState?: CameraState;
  getFovDegrees?: () => number;
  onChange: (camera: CameraState, kind: CameraChangeKind) => void;
  onInteraction?: () => void;
  orbitDegreesPerPixel?: number;
  dollySensitivity?: number;
  shiftSpeedMultiplier?: number;
}

type DragMode = 'orbit' | 'pan';

const MOVEMENT_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyQ',
  'KeyE',
  'ShiftLeft',
  'ShiftRight',
]);

function hasStructuralProperty(
  value: object,
  property: string,
): value is Record<string, unknown> {
  return property in value;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }

  const candidate = target as object;
  const tagName = hasStructuralProperty(candidate, 'tagName')
    ? String(candidate.tagName).toLowerCase()
    : '';
  const isContentEditable =
    hasStructuralProperty(candidate, 'isContentEditable') && candidate.isContentEditable === true;

  return (
    isContentEditable ||
    tagName === 'input' ||
    tagName === 'select' ||
    tagName === 'textarea' ||
    tagName === 'button'
  );
}

export function cameraMovementFromKeys(keys: ReadonlySet<string>): CameraMovement {
  return {
    right: Number(keys.has('KeyD')) - Number(keys.has('KeyA')),
    forward: Number(keys.has('KeyW')) - Number(keys.has('KeyS')),
    up: Number(keys.has('KeyE')) - Number(keys.has('KeyQ')),
  };
}

export class CameraController {
  private camera: CameraState;
  private resetCamera: CameraState;
  private readonly pressedKeys = new Set<string>();
  private readonly getFovDegrees: () => number;
  private readonly onChange: CameraControllerOptions['onChange'];
  private readonly onInteraction: () => void;
  private readonly orbitDegreesPerPixel: number;
  private readonly dollySensitivity: number;
  private readonly shiftSpeedMultiplier: number;
  private dragMode: DragMode | null = null;
  private pointerId: number | null = null;
  private previousPointerX = 0;
  private previousPointerY = 0;
  private disposed = false;

  constructor(
    private readonly element: HTMLElement,
    options: CameraControllerOptions,
  ) {
    this.camera = cloneCamera(options.initialState);
    this.resetCamera = cloneCamera(options.resetState ?? options.initialState);
    this.getFovDegrees = options.getFovDegrees ?? (() => 42);
    this.onChange = options.onChange;
    this.onInteraction = options.onInteraction ?? (() => undefined);
    this.orbitDegreesPerPixel = options.orbitDegreesPerPixel ?? 0.22;
    this.dollySensitivity = options.dollySensitivity ?? 0.0015;
    this.shiftSpeedMultiplier = options.shiftSpeedMultiplier ?? 4;
    this.attach();
  }

  get state(): CameraState {
    return cloneCamera(this.camera);
  }

  setState(camera: CameraState, useAsReset = false): void {
    this.camera = cloneCamera(camera);
    if (useAsReset) {
      this.resetCamera = cloneCamera(camera);
    }
  }

  setResetState(camera: CameraState): void {
    this.resetCamera = cloneCamera(camera);
  }

  reset(): void {
    this.camera = cloneCamera(this.resetCamera);
    this.emitChange('reset');
  }

  update(deltaSeconds: number): boolean {
    const movement = cameraMovementFromKeys(this.pressedKeys);
    const hasMovement = movement.right !== 0 || movement.forward !== 0 || movement.up !== 0;

    if (!hasMovement) {
      return false;
    }

    const boosted = this.pressedKeys.has('ShiftLeft') || this.pressedKeys.has('ShiftRight');
    const next = translateCamera(
      this.camera,
      movement,
      deltaSeconds,
      boosted ? this.shiftSpeedMultiplier : 1,
    );

    if (cameraStatesEqual(next, this.camera)) {
      return false;
    }

    this.camera = next;
    this.onInteraction();
    this.emitChange('move');
    return true;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    this.element.removeEventListener('pointerdown', this.handlePointerDown);
    this.element.removeEventListener('pointermove', this.handlePointerMove);
    this.element.removeEventListener('pointerup', this.handlePointerEnd);
    this.element.removeEventListener('pointercancel', this.handlePointerEnd);
    this.element.removeEventListener('wheel', this.handleWheel);
    this.element.removeEventListener('contextmenu', this.handleContextMenu);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.pressedKeys.clear();
  }

  private attach(): void {
    this.element.addEventListener('pointerdown', this.handlePointerDown);
    this.element.addEventListener('pointermove', this.handlePointerMove);
    this.element.addEventListener('pointerup', this.handlePointerEnd);
    this.element.addEventListener('pointercancel', this.handlePointerEnd);
    this.element.addEventListener('wheel', this.handleWheel, { passive: false });
    this.element.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
  }

  private emitChange(kind: CameraChangeKind): void {
    this.onChange(cloneCamera(this.camera), kind);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) {
      return;
    }

    this.dragMode = event.button === 0 ? 'orbit' : 'pan';
    this.pointerId = event.pointerId;
    this.previousPointerX = event.clientX;
    this.previousPointerY = event.clientY;
    this.element.setPointerCapture(event.pointerId);
    this.onInteraction();
    event.preventDefault();
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.dragMode === null || event.pointerId !== this.pointerId) {
      return;
    }

    const deltaX = event.clientX - this.previousPointerX;
    const deltaY = event.clientY - this.previousPointerY;
    this.previousPointerX = event.clientX;
    this.previousPointerY = event.clientY;

    if (deltaX === 0 && deltaY === 0) {
      return;
    }

    if (this.dragMode === 'orbit') {
      this.camera = orbitCamera(
        this.camera,
        -deltaX * this.orbitDegreesPerPixel,
        deltaY * this.orbitDegreesPerPixel,
      );
      this.emitChange('orbit');
    } else {
      this.camera = panCamera(
        this.camera,
        deltaX,
        deltaY,
        this.element.clientHeight,
        this.getFovDegrees(),
      );
      this.emitChange('pan');
    }

    this.onInteraction();
    event.preventDefault();
  };

  private readonly handlePointerEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId) {
      return;
    }

    if (this.element.hasPointerCapture(event.pointerId)) {
      this.element.releasePointerCapture(event.pointerId);
    }
    this.dragMode = null;
    this.pointerId = null;
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    this.camera = dollyCamera(this.camera, event.deltaY, this.dollySensitivity);
    this.onInteraction();
    this.emitChange('dolly');
    event.preventDefault();
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (isEditableTarget(event.target)) {
      return;
    }

    if (event.code === 'KeyR' && !event.repeat) {
      this.onInteraction();
      this.reset();
      event.preventDefault();
      return;
    }

    if (MOVEMENT_CODES.has(event.code)) {
      this.pressedKeys.add(event.code);
      this.onInteraction();
      event.preventDefault();
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly handleWindowBlur = (): void => {
    this.pressedKeys.clear();
  };
}
