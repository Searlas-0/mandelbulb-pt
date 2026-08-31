import {
  adjustCameraMovementRate,
  applyLogDolly,
  cameraStatesEqual,
  centerRayPoint,
  cloneCamera,
  DEFAULT_WHEEL_PIXELS_PER_OCTAVE,
  getCameraPose,
  lookCamera,
  orbitCamera,
  panCamera,
  translateCamera,
  translateCameraAlongView,
  wheelDeltaToLog2Delta,
} from './math';
import type {
  CameraMovement,
  CenterSurfacePick,
  LogDollyBounds,
} from './math';
import type { CameraState } from '../state/types';
import type {
  CameraScaleGesture,
  WheelScaleBehavior,
} from './scale';

export type CameraChangeKind =
  | 'orbit'
  | 'look'
  | 'pan'
  | 'dolly'
  | 'speed'
  | 'move'
  | 'reset';

export type CameraControlProfile = 'explorer' | 'cinematic-recording';

export type CameraGlobalAction = 'freeze' | 'reset' | 'toggleDeepPrecision';

export type CameraBindingAction =
  | 'forward'
  | 'backward'
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'freeze'
  | 'reset'
  | 'toggleDeepPrecision';

export type CameraKeyBindings = Readonly<Record<CameraBindingAction, string>>;

export const DEFAULT_CAMERA_KEY_BINDINGS: CameraKeyBindings = {
  forward: 'KeyW',
  backward: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  up: 'KeyE',
  down: 'KeyQ',
  freeze: 'KeyF',
  reset: 'KeyR',
  toggleDeepPrecision: 'KeyG',
};

export interface GamepadButtonLike {
  readonly value: number;
  readonly pressed?: boolean;
}

export interface GamepadLike {
  readonly axes: readonly number[];
  readonly buttons: readonly GamepadButtonLike[];
  readonly connected?: boolean;
}

export interface GamepadCameraInput extends CameraMovement {
  lookX: number;
  lookY: number;
  /** Positive dollies out; negative dollies in. */
  dolly: number;
  boost: boolean;
  freezePressed: boolean;
}

export interface CameraControllerOptions extends LogDollyBounds {
  initialState: CameraState;
  resetState?: CameraState;
  getFovDegrees?: () => number;
  onChange: (camera: CameraState, kind: CameraChangeKind) => void;
  onInteraction?: () => void;
  onFreezeChange?: (frozen: boolean) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onToggleDeepPrecision?: () => void;
  /** Application-level production/capture guard for global keyboard/gamepad actions. */
  canUseGlobalAction?: (action: CameraGlobalAction) => boolean;
  /**
   * When supplied, scale gestures are delegated to the V2 scene/explorer
   * state and legacy orbit dolly is bypassed.
   */
  onScaleGesture?: (gesture: CameraScaleGesture) => void;
  wheelScaleBehavior?: WheelScaleBehavior;
  /** Optional collision/proximity hook applied to requested translations. */
  constrainMovement?: (
    previous: CameraState,
    requested: CameraState,
    context: CameraMovementConstraintContext,
  ) => CameraState;
  orbitDegreesPerPixel?: number;
  lookDegreesPerPixel?: number;
  gamepadLookDegreesPerSecond?: number;
  gamepadDollyOctavesPerSecond?: number;
  gamepadDeadzone?: number;
  gamepadSmoothingSeconds?: number;
  wheelPixelsPerOctave?: number;
  /** Physical distance per wheel octave, as a multiple of base movement speed. */
  wheelDollySpeedMultiplier?: number;
  /** Compatibility option, measured in log2-distance units per wheel pixel. */
  dollySensitivity?: number;
  shiftSpeedMultiplier?: number;
  enablePointerLock?: boolean;
  enableGamepad?: boolean;
  getGamepads?: () => readonly (GamepadLike | null)[];
  cinematicMasterSpeed?: number;
  keyBindings?: Partial<CameraKeyBindings>;
}

export interface CameraMovementConstraintContext {
  readonly movement: CameraMovement;
  readonly deltaSeconds: number;
  readonly speedMultiplier: number;
}

type DragMode = 'orbit' | 'pan';

const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
]);

export const DEFAULT_GAMEPAD_DEADZONE = 0.12;
export const DEFAULT_GAMEPAD_SMOOTHING_SECONDS = 0.12;

function finiteClamped(value: number | undefined, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? (value ?? 0) : 0));
}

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

export function cameraMovementFromKeys(
  keys: ReadonlySet<string>,
  bindings: CameraKeyBindings = DEFAULT_CAMERA_KEY_BINDINGS,
): CameraMovement {
  return {
    right:
      Number(keys.has(bindings.right) || keys.has('ArrowRight'))
      - Number(keys.has(bindings.left) || keys.has('ArrowLeft')),
    forward:
      Number(keys.has(bindings.forward) || keys.has('ArrowUp'))
      - Number(keys.has(bindings.backward) || keys.has('ArrowDown')),
    up: Number(keys.has(bindings.up)) - Number(keys.has(bindings.down)),
  };
}

/** Applies a circular deadzone and cubic response while preserving direction. */
export function applyRadialDeadzone(
  x: number,
  y: number,
  deadzone = DEFAULT_GAMEPAD_DEADZONE,
): readonly [number, number] {
  const safeX = finiteClamped(x, -1, 1);
  const safeY = finiteClamped(y, -1, 1);
  const safeDeadzone = finiteClamped(deadzone, 0, 0.95);
  const magnitude = Math.min(1, Math.hypot(safeX, safeY));

  if (magnitude <= safeDeadzone) {
    return [0, 0];
  }

  const linearMagnitude = (magnitude - safeDeadzone) / (1 - safeDeadzone);
  const remappedMagnitude = linearMagnitude ** 3;
  const scale = remappedMagnitude / magnitude;
  return [safeX * scale, safeY * scale];
}

function buttonValue(gamepad: GamepadLike, index: number): number {
  const button = gamepad.buttons[index];
  return button === undefined ? 0 : finiteClamped(button.value, 0, 1);
}

export function mapGamepadCameraInput(
  gamepad: GamepadLike,
  deadzone = DEFAULT_GAMEPAD_DEADZONE,
): GamepadCameraInput {
  const [moveRight, moveBackward] = applyRadialDeadzone(
    gamepad.axes[0] ?? 0,
    gamepad.axes[1] ?? 0,
    deadzone,
  );
  const [lookX, lookY] = applyRadialDeadzone(
    gamepad.axes[2] ?? 0,
    gamepad.axes[3] ?? 0,
    deadzone,
  );
  const boostButton = gamepad.buttons[10];
  const freezeButton = gamepad.buttons[0];

  return {
    right: moveRight,
    forward: -moveBackward,
    up: buttonValue(gamepad, 5) - buttonValue(gamepad, 4),
    lookX,
    lookY,
    dolly: buttonValue(gamepad, 6) - buttonValue(gamepad, 7),
    boost: boostButton?.pressed === true || buttonValue(gamepad, 10) > 0.5,
    freezePressed:
      freezeButton?.pressed === true || buttonValue(gamepad, 0) > 0.5,
  };
}

export function smoothGamepadCameraInput(
  previous: GamepadCameraInput,
  target: GamepadCameraInput,
  deltaSeconds: number,
  smoothingSeconds = DEFAULT_GAMEPAD_SMOOTHING_SECONDS,
): GamepadCameraInput {
  const duration = Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0);
  const timeConstant = Math.max(
    0,
    Number.isFinite(smoothingSeconds) ? smoothingSeconds : DEFAULT_GAMEPAD_SMOOTHING_SECONDS,
  );
  const amount = timeConstant === 0 ? 1 : 1 - Math.exp(-duration / timeConstant);
  const interpolate = (from: number, to: number): number => {
    const value = from + (to - from) * amount;
    return Math.abs(value) < 0.001 ? 0 : value;
  };

  return {
    right: interpolate(previous.right, target.right),
    forward: interpolate(previous.forward, target.forward),
    up: interpolate(previous.up, target.up),
    lookX: interpolate(previous.lookX, target.lookX),
    lookY: interpolate(previous.lookY, target.lookY),
    dolly: interpolate(previous.dolly, target.dolly),
    boost: target.boost,
    freezePressed: target.freezePressed,
  };
}

function emptyGamepadCameraInput(): GamepadCameraInput {
  return {
    right: 0,
    forward: 0,
    up: 0,
    lookX: 0,
    lookY: 0,
    dolly: 0,
    boost: false,
    freezePressed: false,
  };
}

export class CameraController {
  private camera: CameraState;
  private resetCamera: CameraState;
  private readonly pressedKeys = new Set<string>();
  private readonly getFovDegrees: () => number;
  private readonly onChange: CameraControllerOptions['onChange'];
  private readonly onInteraction: () => void;
  private readonly onFreezeChange: (frozen: boolean) => void;
  private readonly onPointerLockChange: (locked: boolean) => void;
  private readonly onToggleDeepPrecision: () => void;
  private readonly canUseGlobalAction: (action: CameraGlobalAction) => boolean;
  private readonly onScaleGesture: ((gesture: CameraScaleGesture) => void) | null;
  private readonly constrainMovement: CameraControllerOptions['constrainMovement'];
  private readonly orbitDegreesPerPixel: number;
  private lookDegreesPerPixel: number;
  private readonly gamepadLookDegreesPerSecond: number;
  private readonly gamepadDollyOctavesPerSecond: number;
  private readonly gamepadDeadzone: number;
  private readonly gamepadSmoothingSeconds: number;
  private readonly wheelPixelsPerOctave: number;
  private wheelDollySpeedMultiplier: number;
  private readonly dollySensitivity: number | null;
  private readonly shiftSpeedMultiplier: number;
  private readonly enablePointerLock: boolean;
  private readonly enableGamepad: boolean;
  private readonly getGamepads: () => readonly (GamepadLike | null)[];
  private readonly dollyBounds: LogDollyBounds;
  private wheelScaleBehavior: WheelScaleBehavior;
  private dragMode: DragMode | null = null;
  private pointerId: number | null = null;
  private previousPointerX = 0;
  private previousPointerY = 0;
  private pendingCenterPick: CenterSurfacePick | null = null;
  private smoothedGamepadInput = emptyGamepadCameraInput();
  private gamepadFreezeButtonDown = false;
  private controlProfile: CameraControlProfile = 'explorer';
  private cinematicMasterSpeed: number;
  private cinematicMove: CameraMovement = { right: 0, forward: 0, up: 0 };
  private cinematicYawVelocity = 0;
  private cinematicPitchVelocity = 0;
  private cinematicScaleVelocity = 0;
  private cinematicPendingYaw = 0;
  private cinematicPendingPitch = 0;
  private cinematicPendingScale = 0;
  private cinematicAcceptingInput = true;
  private keyBindings: CameraKeyBindings;
  private frozen = false;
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
    this.onFreezeChange = options.onFreezeChange ?? (() => undefined);
    this.onPointerLockChange = options.onPointerLockChange ?? (() => undefined);
    this.onToggleDeepPrecision = options.onToggleDeepPrecision ?? (() => undefined);
    this.canUseGlobalAction = options.canUseGlobalAction ?? (() => true);
    this.onScaleGesture = options.onScaleGesture ?? null;
    this.constrainMovement = options.constrainMovement;
    this.wheelScaleBehavior = options.wheelScaleBehavior ?? 'shrink-explorer';
    this.orbitDegreesPerPixel = options.orbitDegreesPerPixel ?? 0.22;
    this.lookDegreesPerPixel = options.lookDegreesPerPixel ?? 0.12;
    this.gamepadLookDegreesPerSecond = options.gamepadLookDegreesPerSecond ?? 100;
    this.gamepadDollyOctavesPerSecond = options.gamepadDollyOctavesPerSecond ?? 2;
    this.gamepadDeadzone = options.gamepadDeadzone ?? DEFAULT_GAMEPAD_DEADZONE;
    this.gamepadSmoothingSeconds =
      options.gamepadSmoothingSeconds ?? DEFAULT_GAMEPAD_SMOOTHING_SECONDS;
    this.wheelPixelsPerOctave = options.wheelPixelsPerOctave ?? DEFAULT_WHEEL_PIXELS_PER_OCTAVE;
    this.wheelDollySpeedMultiplier = finiteClamped(
      options.wheelDollySpeedMultiplier ?? 0.22,
      0.01,
      2,
    );
    this.dollySensitivity = options.dollySensitivity ?? null;
    this.shiftSpeedMultiplier = options.shiftSpeedMultiplier ?? 4;
    this.enablePointerLock = options.enablePointerLock ?? true;
    this.enableGamepad = options.enableGamepad ?? true;
    this.getGamepads = options.getGamepads ?? (() => {
      if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
        return [];
      }
      return navigator.getGamepads();
    });
    this.cinematicMasterSpeed = finiteClamped(options.cinematicMasterSpeed ?? 1, 0.1, 3);
    this.keyBindings = { ...DEFAULT_CAMERA_KEY_BINDINGS, ...options.keyBindings };
    this.dollyBounds = {
      minLog2Distance: options.minLog2Distance,
      maxLog2Distance: options.maxLog2Distance,
    };
    this.attach();
  }

  get state(): CameraState {
    return cloneCamera(this.camera);
  }

  get isFrozen(): boolean {
    return this.frozen;
  }

  get isPointerLocked(): boolean {
    return typeof document !== 'undefined' && document.pointerLockElement === this.element;
  }

  get scaleBehavior(): WheelScaleBehavior {
    return this.wheelScaleBehavior;
  }

  get activeControlProfile(): CameraControlProfile {
    return this.controlProfile;
  }

  get isCinematicSettled(): boolean {
    return (
      Math.abs(this.cinematicYawVelocity) < 0.05
      && Math.abs(this.cinematicPitchVelocity) < 0.05
      && Math.abs(this.cinematicScaleVelocity) < 0.001
      && Math.hypot(
        this.cinematicMove.right,
        this.cinematicMove.forward,
        this.cinematicMove.up,
      ) < 0.001
      && Math.abs(this.cinematicPendingYaw) < 0.01
      && Math.abs(this.cinematicPendingPitch) < 0.01
      && Math.abs(this.cinematicPendingScale) < 0.001
    );
  }

  get cinematicSpeedMultiplier(): number {
    return this.cinematicMasterSpeed;
  }

  setControlProfile(profile: CameraControlProfile): void {
    if (this.controlProfile === profile) {
      return;
    }
    this.controlProfile = profile;
    this.resetCinematicMotion();
    this.cinematicAcceptingInput = true;
  }

  setCinematicMasterSpeed(value: number): void {
    this.cinematicMasterSpeed = finiteClamped(value, 0.1, 3);
  }

  setLookSensitivity(degreesPerPixel: number): void {
    this.lookDegreesPerPixel = finiteClamped(degreesPerPixel, 0.01, 0.5);
  }

  setWheelDollySensitivity(speedMultiplier: number): void {
    this.wheelDollySpeedMultiplier = finiteClamped(speedMultiplier, 0.01, 2);
  }

  setMovementRate(worldUnitsPerSecond: number): void {
    const safeRate = finiteClamped(worldUnitsPerSecond, 0.001, 16);
    const next = adjustCameraMovementRate(
      this.camera,
      Math.log2(safeRate / this.camera.movementRate),
    );
    if (!cameraStatesEqual(next, this.camera)) {
      this.camera = next;
      this.emitChange('speed');
    }
  }

  setKeyBinding(action: CameraBindingAction, code: string): void {
    if (!code || !Object.hasOwn(DEFAULT_CAMERA_KEY_BINDINGS, action)) {
      return;
    }
    this.keyBindings = { ...this.keyBindings, [action]: code };
    this.pressedKeys.clear();
  }

  beginCinematicSettling(): void {
    this.pressedKeys.clear();
    this.cinematicPendingYaw = 0;
    this.cinematicPendingPitch = 0;
    this.cinematicPendingScale = 0;
    this.cinematicAcceptingInput = false;
  }

  setWheelScaleBehavior(behavior: WheelScaleBehavior): void {
    this.wheelScaleBehavior = behavior;
    this.pendingCenterPick = null;
  }

  /** Updates the numerical dolly stop and clamps an already closer camera. */
  setDollyBounds(bounds: LogDollyBounds): void {
    if ('minLog2Distance' in bounds) {
      this.dollyBounds.minLog2Distance = bounds.minLog2Distance;
    }
    if ('maxLog2Distance' in bounds) {
      this.dollyBounds.maxLog2Distance = bounds.maxLog2Distance;
    }
    const next = applyLogDolly(this.camera, 0, this.dollyBounds);
    if (!cameraStatesEqual(next, this.camera)) {
      this.camera = next;
      this.pendingCenterPick = null;
      this.emitChange('dolly');
    }
  }

  setState(camera: CameraState, useAsReset = false): void {
    this.camera = cloneCamera(camera);
    this.pendingCenterPick = null;
    if (useAsReset) {
      this.resetCamera = cloneCamera(camera);
    }
  }

  setResetState(camera: CameraState): void {
    this.resetCamera = cloneCamera(camera);
  }

  /** Supplies a fresh center hit for the next inward wheel gesture. */
  setCenterSurfacePick(pick: CenterSurfacePick | null): void {
    this.pendingCenterPick = pick === null
      ? null
      : {
          ...pick,
          point: pick.point === undefined ? undefined : [...pick.point],
          normal: pick.normal === undefined ? undefined : [...pick.normal],
        };
  }

  clearCenterSurfacePick(): void {
    this.pendingCenterPick = null;
  }

  setFrozen(frozen: boolean): void {
    if (this.frozen === frozen) {
      return;
    }

    this.frozen = frozen;
    this.clearTransientInput();
    if (frozen) {
      this.exitPointerLock();
    }
    this.onFreezeChange(frozen);
  }

  freeze(): void {
    this.setFrozen(true);
  }

  unfreeze(): void {
    this.setFrozen(false);
  }

  requestPointerLock(): void {
    if (
      this.frozen ||
      this.disposed ||
      !this.enablePointerLock ||
      typeof this.element.requestPointerLock !== 'function'
    ) {
      return;
    }

    try {
      const request = this.element.requestPointerLock();
      if (request instanceof Promise) {
        void request.catch(() => undefined);
      }
    } catch {
      // Browser policy may reject pointer lock without a user activation.
    }
  }

  exitPointerLock(): void {
    if (
      typeof document !== 'undefined' &&
      document.pointerLockElement === this.element &&
      typeof document.exitPointerLock === 'function'
    ) {
      document.exitPointerLock();
    }
  }

  reset(): void {
    this.clearTransientInput();
    this.resetCinematicMotion();
    this.cinematicMasterSpeed = 1;
    this.camera = cloneCamera(this.resetCamera);
    this.emitChange('reset');
  }

  update(deltaSeconds: number): boolean {
    if (this.disposed) {
      return false;
    }

    const gamepad = this.enableGamepad
      ? this.getGamepads().find((candidate) => candidate?.connected !== false) ?? null
      : null;
    const rawGamepadInput = gamepad === null
      ? emptyGamepadCameraInput()
      : mapGamepadCameraInput(gamepad, this.gamepadDeadzone);
    const duration = Math.min(0.1, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
    const freezeRisingEdge =
      rawGamepadInput.freezePressed && !this.gamepadFreezeButtonDown;
    this.gamepadFreezeButtonDown = rawGamepadInput.freezePressed;

    if (freezeRisingEdge && this.canUseGlobalAction('freeze')) {
      this.setFrozen(!this.frozen);
    }
    if (this.frozen) {
      return false;
    }

    if (this.controlProfile === 'cinematic-recording') {
      return this.updateCinematic(duration, rawGamepadInput);
    }

    this.smoothedGamepadInput = smoothGamepadCameraInput(
      this.smoothedGamepadInput,
      rawGamepadInput,
      duration,
      this.gamepadSmoothingSeconds,
    );
    const gamepadInput = this.smoothedGamepadInput;
    const keyboardMovement = cameraMovementFromKeys(this.pressedKeys, this.keyBindings);
    let next = this.camera;
    let kind: CameraChangeKind | null = null;
    let scaleGestureEmitted = false;

    if (gamepadInput.lookX !== 0 || gamepadInput.lookY !== 0) {
      next = lookCamera(
        next,
        -gamepadInput.lookX * this.gamepadLookDegreesPerSecond * duration,
        gamepadInput.lookY * this.gamepadLookDegreesPerSecond * duration,
      );
      kind = 'look';
    }

    if (gamepadInput.dolly !== 0) {
      const deltaLog2 =
        gamepadInput.dolly * this.gamepadDollyOctavesPerSecond * duration;
      if (this.onScaleGesture !== null) {
        this.emitScaleGesture(deltaLog2, 'gamepad');
        scaleGestureEmitted = true;
      } else {
        next = this.applyPhysicalDolly(next, deltaLog2, duration);
        kind = 'dolly';
      }
      this.pendingCenterPick = null;
    }

    const movement: CameraMovement = {
      right: finiteClamped(keyboardMovement.right + gamepadInput.right, -1, 1),
      forward: finiteClamped(keyboardMovement.forward + gamepadInput.forward, -1, 1),
      up: finiteClamped(keyboardMovement.up + gamepadInput.up, -1, 1),
    };
    const hasMovement = movement.right !== 0 || movement.forward !== 0 || movement.up !== 0;

    if (hasMovement) {
      const boosted =
        gamepadInput.boost ||
        this.pressedKeys.has('ShiftLeft') ||
        this.pressedKeys.has('ShiftRight');
      const speedMultiplier = boosted ? this.shiftSpeedMultiplier : 1;
      const requested = translateCamera(
        next,
        movement,
        duration,
        speedMultiplier,
      );
      next = this.constrainMovement?.(
        next,
        requested,
        { movement, deltaSeconds: duration, speedMultiplier },
      ) ?? requested;
      kind = 'move';
    }

    if (kind === null || cameraStatesEqual(next, this.camera)) {
      if (scaleGestureEmitted) {
        this.onInteraction();
        return true;
      }
      return false;
    }

    this.camera = next;
    this.pendingCenterPick = null;
    this.onInteraction();
    this.emitChange(kind);
    return true;
  }

  private updateCinematic(duration: number, gamepad: GamepadCameraInput): boolean {
    const keyboard = cameraMovementFromKeys(this.pressedKeys, this.keyBindings);
    const movementTarget: CameraMovement = {
      right: finiteClamped(keyboard.right + gamepad.right, -1, 1),
      forward: finiteClamped(keyboard.forward + gamepad.forward, -1, 1),
      up: finiteClamped(keyboard.up + gamepad.up, -1, 1),
    };
    this.cinematicMove = {
      right: cinematicServo(this.cinematicMove.right, movementTarget.right, duration),
      forward: cinematicServo(this.cinematicMove.forward, movementTarget.forward, duration),
      up: cinematicServo(this.cinematicMove.up, movementTarget.up, duration),
    };

    const yawTarget = finiteClamped(
      this.cinematicPendingYaw / 0.4 - gamepad.lookX * 30,
      -30,
      30,
    );
    const pitchTarget = finiteClamped(
      this.cinematicPendingPitch / 0.4 + gamepad.lookY * 20,
      -20,
      20,
    );
    const scaleTarget = finiteClamped(
      this.cinematicPendingScale / 0.4 + gamepad.dolly * 0.75,
      -0.75,
      0.75,
    );
    this.cinematicYawVelocity = cinematicServo(
      this.cinematicYawVelocity,
      yawTarget,
      duration,
    );
    this.cinematicPitchVelocity = cinematicServo(
      this.cinematicPitchVelocity,
      pitchTarget,
      duration,
    );
    this.cinematicScaleVelocity = cinematicServo(
      this.cinematicScaleVelocity,
      scaleTarget,
      duration,
    );

    const yawDelta = this.cinematicYawVelocity * duration * this.cinematicMasterSpeed;
    const pitchDelta = this.cinematicPitchVelocity * duration * this.cinematicMasterSpeed;
    this.cinematicPendingYaw = consumeLag(this.cinematicPendingYaw, yawDelta);
    this.cinematicPendingPitch = consumeLag(this.cinematicPendingPitch, pitchDelta);
    let next = lookCamera(this.camera, yawDelta, pitchDelta);
    let kind: CameraChangeKind | null = cameraStatesEqual(next, this.camera) ? null : 'look';

    const scaleDelta = this.cinematicScaleVelocity * duration * this.cinematicMasterSpeed;
    let scaleGestureEmitted = false;
    if (Math.abs(scaleDelta) > 1e-7) {
      if (this.onScaleGesture === null) {
        next = this.applyPhysicalDolly(next, scaleDelta, duration);
        kind = 'dolly';
      } else {
        this.emitScaleGesture(scaleDelta, 'gamepad');
        scaleGestureEmitted = true;
      }
      this.cinematicPendingScale = consumeLag(this.cinematicPendingScale, scaleDelta);
      this.pendingCenterPick = null;
    }

    const hasMovement = Math.hypot(
      this.cinematicMove.right,
      this.cinematicMove.forward,
      this.cinematicMove.up,
    ) > 1e-5;
    if (hasMovement) {
      const boosted = gamepad.boost
        || this.pressedKeys.has('ShiftLeft')
        || this.pressedKeys.has('ShiftRight');
      const requested = translateCamera(
        next,
        this.cinematicMove,
        duration,
        this.cinematicMasterSpeed * (boosted ? 1.5 : 1),
      );
      next = this.constrainMovement?.(
        next,
        requested,
        {
          movement: this.cinematicMove,
          deltaSeconds: duration,
          speedMultiplier: this.cinematicMasterSpeed * (boosted ? 1.5 : 1),
        },
      ) ?? requested;
      kind = 'move';
    }

    const changed = !cameraStatesEqual(next, this.camera);
    if (changed) {
      this.camera = next;
      this.pendingCenterPick = null;
      this.emitChange(kind ?? 'look');
    }
    if (changed || scaleGestureEmitted || !this.isCinematicSettled) {
      this.onInteraction();
      return true;
    }
    return false;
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
    document.removeEventListener('mousemove', this.handleLockedMouseMove);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.clearTransientInput();
  }

  private attach(): void {
    this.element.addEventListener('pointerdown', this.handlePointerDown);
    this.element.addEventListener('pointermove', this.handlePointerMove);
    this.element.addEventListener('pointerup', this.handlePointerEnd);
    this.element.addEventListener('pointercancel', this.handlePointerEnd);
    this.element.addEventListener('wheel', this.handleWheel, { passive: false });
    this.element.addEventListener('contextmenu', this.handleContextMenu);
    document.addEventListener('mousemove', this.handleLockedMouseMove);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
  }

  private clearTransientInput(): void {
    this.pressedKeys.clear();
    this.pendingCenterPick = null;
    this.smoothedGamepadInput = emptyGamepadCameraInput();
    this.dragMode = null;

    if (
      this.pointerId !== null &&
      typeof this.element.hasPointerCapture === 'function' &&
      this.element.hasPointerCapture(this.pointerId)
    ) {
      this.element.releasePointerCapture(this.pointerId);
    }
    this.pointerId = null;
  }

  private resetCinematicMotion(): void {
    this.cinematicMove = { right: 0, forward: 0, up: 0 };
    this.cinematicYawVelocity = 0;
    this.cinematicPitchVelocity = 0;
    this.cinematicScaleVelocity = 0;
    this.cinematicPendingYaw = 0;
    this.cinematicPendingPitch = 0;
    this.cinematicPendingScale = 0;
  }

  private emitChange(kind: CameraChangeKind): void {
    this.onChange(cloneCamera(this.camera), kind);
  }

  private emitScaleGesture(deltaLog2: number, source: CameraScaleGesture['source']): void {
    if (this.onScaleGesture === null) {
      return;
    }
    const pick = this.pendingCenterPick;
    const focus = pick === null
      ? null
      : pick.point === undefined
        ? centerRayPoint(this.camera, pick.distance)
        : [...pick.point] as CameraState['pivot'];
    this.onScaleGesture({
      behavior: this.wheelScaleBehavior,
      deltaLog2,
      focus,
      source,
    });
  }

  private applyPhysicalDolly(
    camera: CameraState,
    deltaLog2: number,
    deltaSeconds: number,
  ): CameraState {
    let distance = -deltaLog2 * camera.movementRate * this.wheelDollySpeedMultiplier;
    const pick = this.pendingCenterPick;
    if (distance > 0 && pick !== null && Number.isFinite(pick.distance)) {
      // Repeated inward gestures converge on a picked surface and cannot step through it.
      distance = Math.min(distance, Math.max(0, pick.distance) * 0.5);
    }

    const requested = translateCameraAlongView(camera, distance);
    const constrained = this.constrainMovement?.(
      camera,
      requested,
      {
        movement: { right: 0, forward: Math.sign(distance), up: 0 },
        deltaSeconds: Math.max(1 / 240, deltaSeconds),
        speedMultiplier: 1,
      },
    ) ?? requested;
    if (pick !== null && Number.isFinite(pick.distance)) {
      const before = getCameraPose(camera).position;
      const after = getCameraPose(constrained).position;
      const forward = getCameraPose(camera).forward;
      const traveled = (after[0] - before[0]) * forward[0]
        + (after[1] - before[1]) * forward[1]
        + (after[2] - before[2]) * forward[2];
      this.pendingCenterPick = {
        ...pick,
        distance: Math.max(0, pick.distance - traveled),
        point: pick.point === undefined ? undefined : [...pick.point],
        normal: pick.normal === undefined ? undefined : [...pick.normal],
      };
    }
    return constrained;
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (
      this.frozen ||
      this.isPointerLocked ||
      (event.button !== 0 && event.button !== 1 && event.button !== 2)
    ) {
      return;
    }

    this.pendingCenterPick = null;
    if (event.button === 0 && this.enablePointerLock) {
      this.requestPointerLock();
      this.onInteraction();
      event.preventDefault();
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
    if (
      this.frozen ||
      this.dragMode === null ||
      event.pointerId !== this.pointerId
    ) {
      return;
    }

    const deltaX = event.clientX - this.previousPointerX;
    const deltaY = event.clientY - this.previousPointerY;
    this.previousPointerX = event.clientX;
    this.previousPointerY = event.clientY;

    if (deltaX === 0 && deltaY === 0) {
      return;
    }

    if (this.controlProfile === 'cinematic-recording') {
      if (this.cinematicAcceptingInput && this.dragMode === 'orbit') {
        this.cinematicPendingYaw = finiteClamped(
          this.cinematicPendingYaw - deltaX * this.orbitDegreesPerPixel,
          -60,
          60,
        );
        this.cinematicPendingPitch = finiteClamped(
          this.cinematicPendingPitch + deltaY * this.orbitDegreesPerPixel,
          -30,
          30,
        );
        this.onInteraction();
      }
      event.preventDefault();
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

  private readonly handleLockedMouseMove = (event: MouseEvent): void => {
    if (
      this.frozen
      || !this.isPointerLocked
      || event.ctrlKey
      || this.pressedKeys.has('ControlLeft')
      || this.pressedKeys.has('ControlRight')
    ) {
      return;
    }

    if (this.controlProfile === 'cinematic-recording') {
      if (!this.cinematicAcceptingInput) {
        return;
      }
      this.cinematicPendingYaw = finiteClamped(
        this.cinematicPendingYaw - event.movementX * this.lookDegreesPerPixel,
        -60,
        60,
      );
      this.cinematicPendingPitch = finiteClamped(
        this.cinematicPendingPitch + event.movementY * this.lookDegreesPerPixel,
        -30,
        30,
      );
      this.onInteraction();
      return;
    }

    const next = lookCamera(
      this.camera,
      -event.movementX * this.lookDegreesPerPixel,
      event.movementY * this.lookDegreesPerPixel,
    );
    if (cameraStatesEqual(next, this.camera)) {
      return;
    }

    this.camera = next;
    this.pendingCenterPick = null;
    this.onInteraction();
    this.emitChange('look');
  };

  private readonly handlePointerLockChange = (): void => {
    this.clearTransientInput();
    this.onPointerLockChange(this.isPointerLocked);
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    if (this.frozen) {
      return;
    }

    const deltaLog2 = this.dollySensitivity === null
      ? wheelDeltaToLog2Delta(
          event.deltaY,
          event.deltaMode,
          this.element.clientHeight,
          this.wheelPixelsPerOctave,
        )
      : event.deltaY * this.dollySensitivity;
    if (event.shiftKey) {
      const next = adjustCameraMovementRate(this.camera, -deltaLog2 * 0.25);
      if (!cameraStatesEqual(next, this.camera)) {
        this.camera = next;
        this.onInteraction();
        this.emitChange('speed');
      }
      event.preventDefault();
      return;
    }
    if (this.controlProfile === 'cinematic-recording') {
      if (!this.cinematicAcceptingInput) {
        event.preventDefault();
        return;
      }
      this.cinematicPendingScale = finiteClamped(
        this.cinematicPendingScale + deltaLog2,
        -2,
        2,
      );
      this.onInteraction();
      event.preventDefault();
      return;
    }
    let next = this.camera;

    if (this.onScaleGesture !== null) {
      this.emitScaleGesture(deltaLog2, 'wheel');
      this.pendingCenterPick = null;
      this.onInteraction();
      event.preventDefault();
      return;
    }

    next = this.applyPhysicalDolly(next, deltaLog2, 1 / 60);

    if (!cameraStatesEqual(next, this.camera)) {
      this.camera = next;
      this.onInteraction();
      this.emitChange('dolly');
    }
    event.preventDefault();
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (isEditableTarget(event.target)) {
      return;
    }

    if (event.code === this.keyBindings.toggleDeepPrecision && !event.repeat) {
      if (this.canUseGlobalAction('toggleDeepPrecision')) {
        this.onToggleDeepPrecision();
      }
      event.preventDefault();
      return;
    }

    if (event.code === this.keyBindings.freeze && !event.repeat) {
      if (this.canUseGlobalAction('freeze')) {
        this.setFrozen(!this.frozen);
      }
      event.preventDefault();
      return;
    }

    if (event.code === this.keyBindings.reset && !event.repeat) {
      if (this.canUseGlobalAction('reset')) {
        this.onInteraction();
        this.reset();
      }
      event.preventDefault();
      return;
    }

    if (this.frozen) {
      return;
    }

    if (this.controlProfile === 'cinematic-recording' && !this.cinematicAcceptingInput) {
      event.preventDefault();
      return;
    }

    const isMovementCode = (
      event.code === this.keyBindings.forward
      || event.code === this.keyBindings.backward
      || event.code === this.keyBindings.left
      || event.code === this.keyBindings.right
      || event.code === this.keyBindings.up
      || event.code === this.keyBindings.down
      || event.code === 'ArrowUp'
      || event.code === 'ArrowDown'
      || event.code === 'ArrowLeft'
      || event.code === 'ArrowRight'
    );
    if (isMovementCode || MODIFIER_CODES.has(event.code)) {
      this.pressedKeys.add(event.code);
      this.onInteraction();
      event.preventDefault();
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly handleWindowBlur = (): void => {
    this.clearTransientInput();
  };
}

function cinematicServo(previous: number, target: number, deltaSeconds: number): number {
  const releasing = Math.abs(target) < Math.abs(previous)
    || (target !== 0 && Math.sign(target) !== Math.sign(previous));
  const timeToNinetyPercent = releasing ? 0.8 : 0.4;
  const alpha = 1 - Math.exp(
    -Math.log(10) * Math.max(0, deltaSeconds) / timeToNinetyPercent,
  );
  const next = previous + (target - previous) * alpha;
  return Math.abs(next) < 1e-6 && target === 0 ? 0 : next;
}

function consumeLag(lag: number, applied: number): number {
  if (lag === 0 || Math.sign(lag) !== Math.sign(applied)) {
    return lag;
  }
  return Math.abs(applied) >= Math.abs(lag) ? 0 : lag - applied;
}
