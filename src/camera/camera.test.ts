import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyRadialDeadzone,
  CameraController,
  cameraMovementFromKeys,
  DEFAULT_CAMERA_KEY_BINDINGS,
  isEditableTarget,
  mapGamepadCameraInput,
  smoothGamepadCameraInput,
} from './controller';
import {
  anchorCameraToCenterPick,
  applyLogDolly,
  cameraStatesEqual,
  createOrbitCamera,
  getCameraBasis,
  getCameraOrbit,
  getCameraPose,
  lookCamera,
  orbitCamera,
  panCamera,
  rebaseCamera,
  retargetCamera,
  translateCamera,
  translateCameraAlongView,
  wheelDeltaToLog2Delta,
} from './math';

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (listener === null) {
      return;
    }
    const callback = typeof listener === 'function'
      ? listener as (event: unknown) => void
      : (event: unknown) => listener.handleEvent(event as Event);
    const listeners = this.listeners.get(type) ?? new Set<(event: unknown) => void>();
    listeners.add(callback);
    this.listeners.set(type, listeners);
  }

  removeEventListener(): void {}

  dispatch(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('canonical Z-up camera math', () => {
  it('stores orbit parameters and derives the renderer pose', () => {
    const camera = createOrbitCamera({
      yawDegrees: 0,
      pitchDegrees: 0,
      distance: 4,
    });

    expect(camera).toEqual({
      pivot: [0, 0, 0],
      yawDegrees: 0,
      pitchDegrees: 0,
      log2Distance: 2,
      movementRate: 0.37,
    });
    expect(getCameraPose(camera)).toMatchObject({
      position: [4, 0, 0],
      target: [0, 0, 0],
      forward: [-1, 0, 0],
      up: [0, 0, 1],
      distance: 4,
    });
    expect(getCameraBasis(camera).right).toEqual([0, 1, 0]);
  });

  it('orbits around a fixed pivot and clamps away from the Z-up poles', () => {
    const initial = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 3 });
    const yawed = orbitCamera(initial, 90, 0);
    const pitched = orbitCamera(initial, 0, 200);

    expect(getCameraPose(yawed).position[0]).toBeCloseTo(0);
    expect(getCameraPose(yawed).position[1]).toBeCloseTo(3);
    expect(yawed.pivot).toEqual(initial.pivot);
    expect(getCameraOrbit(pitched).pitchDegrees).toBe(89);
    expect(getCameraOrbit(pitched).distance).toBeCloseTo(3);
  });

  it('performs FPS look in place instead of orbiting the camera position', () => {
    const initial = createOrbitCamera({ yawDegrees: 25, pitchDegrees: 10, distance: 3 });
    const initialPose = getCameraPose(initial);
    const looked = lookCamera(initial, -20, 8);
    const lookedPose = getCameraPose(looked);

    expect(lookedPose.position[0]).toBeCloseTo(initialPose.position[0], 10);
    expect(lookedPose.position[1]).toBeCloseTo(initialPose.position[1], 10);
    expect(lookedPose.position[2]).toBeCloseTo(initialPose.position[2], 10);
    expect(looked.yawDegrees).toBe(5);
    expect(looked.pitchDegrees).toBe(18);
    expect(looked.pivot).not.toEqual(initial.pivot);
  });

  it('pans at pixel scale and moves at an absolute base rate', () => {
    const near = createOrbitCamera({
      yawDegrees: 0,
      pitchDegrees: 0,
      distance: 2,
      movementRate: 0.5,
    });
    const far = createOrbitCamera({
      yawDegrees: 0,
      pitchDegrees: 0,
      distance: 8,
      movementRate: 0.5,
    });
    const panned = panCamera(near, 30, -20, 800, 45);
    const movedNear = translateCamera(near, { right: 0, forward: 1, up: 0 }, 0.1);
    const movedFar = translateCamera(far, { right: 0, forward: 1, up: 0 }, 0.1);

    expect(panned.log2Distance).toBe(near.log2Distance);
    expect(panned.pivot).not.toEqual(near.pivot);
    expect(movedNear.pivot[0]).toBeCloseTo(-0.05);
    expect(movedFar.pivot[0]).toBeCloseTo(-0.05);
  });

  it('physically dollies without changing FOV-facing orbit parameters', () => {
    const initial = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 4 });
    const before = getCameraPose(initial);
    const moved = translateCameraAlongView(initial, 0.25);
    const after = getCameraPose(moved);

    expect(moved.log2Distance).toBe(initial.log2Distance);
    expect(moved.yawDegrees).toBe(initial.yawDegrees);
    expect(moved.pitchDegrees).toBe(initial.pitchDegrees);
    expect(after.position[0] - before.position[0]).toBeCloseTo(-0.25);
    expect(after.target[0] - before.target[0]).toBeCloseTo(-0.25);
  });

  it('uses logarithmic wheel octaves with explicit deep-dolly bounds', () => {
    const initial = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 4 });
    const closer = applyLogDolly(initial, wheelDeltaToLog2Delta(-480));
    const farther = applyLogDolly(initial, wheelDeltaToLog2Delta(480));
    const bounded = applyLogDolly(initial, -100, { minLog2Distance: -12 });

    expect(getCameraOrbit(closer).distance).toBeCloseTo(2);
    expect(getCameraOrbit(farther).distance).toBeCloseTo(8);
    expect(bounded.log2Distance).toBe(-12);
    expect(wheelDeltaToLog2Delta(3, 1)).toBeCloseTo(0.1);
  });

  it('stores camera distances below the old 2^-40 clamp', () => {
    const deep = createOrbitCamera({
      yawDegrees: 0,
      pitchDegrees: 0,
      log2Distance: -56,
    });
    const bounded = applyLogDolly(deep, -100);

    expect(deep.log2Distance).toBe(-56);
    expect(bounded.log2Distance).toBe(-64);
    expect(getCameraPose(deep).distance).toBe(2 ** -56);
  });

  it('anchors an inward dolly to a center-ray surface without a pose jump', () => {
    const initial = createOrbitCamera({
      yawDegrees: 30,
      pitchDegrees: 12,
      distance: 4,
    });
    const initialPose = getCameraPose(initial);
    const anchored = anchorCameraToCenterPick(initial, { distance: 1.25 });
    const anchoredPose = getCameraPose(anchored);

    expect(anchoredPose.position[0]).toBeCloseTo(initialPose.position[0], 10);
    expect(anchoredPose.position[1]).toBeCloseTo(initialPose.position[1], 10);
    expect(anchoredPose.position[2]).toBeCloseTo(initialPose.position[2], 10);
    expect(anchoredPose.distance).toBeCloseTo(1.25);
    expect(anchored.yawDegrees).toBeCloseTo(initial.yawDegrees);
    expect(anchored.pitchDegrees).toBeCloseTo(initial.pitchDegrees);
  });

  it('supports arbitrary retargeting, coordinate rebasing, and circular yaw equality', () => {
    const initial = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 4 });
    const retargeted = retargetCamera(initial, [3, 0, 0]);
    const rebased = rebaseCamera(retargeted, [2, -1, 0.5]);
    const wrapped = { ...initial, yawDegrees: 360 };

    expect(getCameraPose(retargeted).position).toEqual(getCameraPose(initial).position);
    expect(getCameraPose(retargeted).distance).toBeCloseTo(1);
    expect(rebased.pivot).toEqual([1, 1, -0.5]);
    expect(cameraStatesEqual(initial, wrapped)).toBe(true);
  });
});

describe('keyboard and gamepad policy', () => {
  it('maps WASD and QE to local and vertical movement', () => {
    expect(cameraMovementFromKeys(new Set(['KeyW', 'KeyA', 'KeyE']))).toEqual({
      right: -1,
      forward: 1,
      up: 1,
    });
    expect(cameraMovementFromKeys(new Set(['KeyW', 'KeyS', 'KeyQ']))).toEqual({
      right: 0,
      forward: 0,
      up: -1,
    });
    expect(cameraMovementFromKeys(
      new Set(['KeyI', 'KeyJ']),
      { ...DEFAULT_CAMERA_KEY_BINDINGS, forward: 'KeyI', left: 'KeyJ' },
    )).toEqual({ right: -1, forward: 1, up: 0 });
  });

  it('guards shortcuts while a form control or editable element has focus', () => {
    const target = (tagName: string, isContentEditable = false): EventTarget =>
      ({ tagName, isContentEditable }) as unknown as EventTarget;

    expect(isEditableTarget(target('INPUT'))).toBe(true);
    expect(isEditableTarget(target('select'))).toBe(true);
    expect(isEditableTarget(target('DIV', true))).toBe(true);
    expect(isEditableTarget(target('CANVAS'))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('filters sticks radially and maps the standard gamepad layout', () => {
    expect(applyRadialDeadzone(0.08, 0.08)).toEqual([0, 0]);
    const filtered = applyRadialDeadzone(0.5, 0);
    expect(filtered[0]).toBeGreaterThan(0);
    expect(filtered[0]).toBeLessThan(0.5);

    const buttons = Array.from({ length: 11 }, () => ({ value: 0, pressed: false }));
    buttons[0] = { value: 1, pressed: true };
    buttons[5] = { value: 0.75, pressed: true };
    buttons[6] = { value: 0.25, pressed: true };
    buttons[7] = { value: 0.75, pressed: true };
    buttons[10] = { value: 1, pressed: true };
    const input = mapGamepadCameraInput({
      axes: [0.5, -0.5, 0.4, -0.25],
      buttons,
    });

    expect(input.right).toBeGreaterThan(0);
    expect(input.forward).toBeGreaterThan(0);
    expect(input.up).toBe(0.75);
    expect(input.dolly).toBe(-0.5);
    expect(input.lookX).toBeGreaterThan(0);
    expect(input.lookY).toBeLessThan(0);
    expect(input.boost).toBe(true);
    expect(input.freezePressed).toBe(true);

    const smoothed = smoothGamepadCameraInput(
      {
        right: 0,
        forward: 0,
        up: 0,
        lookX: 0,
        lookY: 0,
        dolly: 0,
        boost: false,
        freezePressed: false,
      },
      input,
      0.12,
    );
    expect(smoothed.right).toBeGreaterThan(0);
    expect(smoothed.right).toBeLessThan(input.right);
    expect(smoothed.freezePressed).toBe(true);
  });
});

describe('CameraController interaction policy', () => {
  it('locks on primary click, toggles freeze, and obeys application global-action locks', () => {
    const fakeDocument = Object.assign(new FakeEventTarget(), {
      pointerLockElement: null as unknown,
      exitPointerLock: vi.fn(),
    });
    const fakeWindow = new FakeEventTarget();
    const requestPointerLock = vi.fn(() => Promise.resolve());
    const element = Object.assign(new FakeEventTarget(), {
      clientHeight: 800,
      requestPointerLock,
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => false),
      releasePointerCapture: vi.fn(),
    });
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('window', fakeWindow);

    const buttons = Array.from({ length: 11 }, () => ({ value: 0, pressed: false }));
    const gamepad = { axes: [0, 0, 0, 0], buttons };
    const freezeChanges = vi.fn();
    const cameraChanges = vi.fn();
    const toggleDeepPrecision = vi.fn();
    let globalActionsEnabled = true;
    const controller = new CameraController(element as unknown as HTMLElement, {
      initialState: createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 4 }),
      onChange: cameraChanges,
      onFreezeChange: freezeChanges,
      onToggleDeepPrecision: toggleDeepPrecision,
      canUseGlobalAction: () => globalActionsEnabled,
      getGamepads: () => [gamepad],
    });
    const preventDefault = vi.fn();

    element.dispatch('pointerdown', {
      button: 0,
      pointerId: 1,
      clientX: 0,
      clientY: 0,
      preventDefault,
    });
    expect(requestPointerLock).toHaveBeenCalledTimes(1);

    const pressF = (): void => fakeWindow.dispatch('keydown', {
      code: 'KeyF',
      repeat: false,
      target: { tagName: 'CANVAS' },
      preventDefault,
    });
    pressF();
    expect(controller.isFrozen).toBe(true);
    pressF();
    expect(controller.isFrozen).toBe(false);

    buttons[0] = { value: 1, pressed: true };
    controller.update(1 / 60);
    expect(controller.isFrozen).toBe(true);
    buttons[0] = { value: 0, pressed: false };
    controller.update(1 / 60);
    buttons[0] = { value: 1, pressed: true };
    controller.update(1 / 60);
    expect(controller.isFrozen).toBe(false);
    expect(freezeChanges.mock.calls.map(([frozen]) => frozen)).toEqual([
      true,
      false,
      true,
      false,
    ]);

    buttons[0] = { value: 0, pressed: false };
    controller.update(1 / 60);
    controller.setState(translateCameraAlongView(controller.state, 1));
    const lockedState = controller.state;
    globalActionsEnabled = false;
    for (const code of ['KeyF', 'KeyR', 'KeyG']) {
      fakeWindow.dispatch('keydown', {
        code,
        repeat: false,
        target: { tagName: 'CANVAS' },
        preventDefault: vi.fn(),
      });
    }
    buttons[0] = { value: 1, pressed: true };
    controller.update(1 / 60);

    expect(controller.isFrozen).toBe(false);
    expect(controller.state).toEqual(lockedState);
    expect(freezeChanges).toHaveBeenCalledTimes(4);
    expect(toggleDeepPrecision).not.toHaveBeenCalled();
    expect(cameraChanges).not.toHaveBeenCalled();

    controller.dispose();
  });

  it('delegates focus-pinned wheel scaling without mutating the legacy camera', () => {
    const fakeDocument = Object.assign(new FakeEventTarget(), {
      pointerLockElement: null as unknown,
      exitPointerLock: vi.fn(),
    });
    const fakeWindow = new FakeEventTarget();
    const element = Object.assign(new FakeEventTarget(), {
      clientHeight: 800,
      requestPointerLock: vi.fn(),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => false),
      releasePointerCapture: vi.fn(),
    });
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('window', fakeWindow);

    const initial = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 4 });
    const changes = vi.fn();
    const scaleGestures = vi.fn();
    const controller = new CameraController(element as unknown as HTMLElement, {
      initialState: initial,
      onChange: changes,
      onScaleGesture: scaleGestures,
      wheelScaleBehavior: 'magnify-focus',
      enableGamepad: false,
    });
    controller.setCenterSurfacePick({ distance: 1, point: [3, 0, 0] });
    const preventDefault = vi.fn();
    element.dispatch('wheel', {
      deltaY: -480,
      deltaMode: 0,
      preventDefault,
    });

    expect(scaleGestures).toHaveBeenCalledWith({
      behavior: 'magnify-focus',
      deltaLog2: -1,
      focus: [3, 0, 0],
      source: 'wheel',
    });
    expect(controller.state).toEqual(initial);
    expect(changes).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it('uses one fixed-FOV physical wheel dolly and shift-wheel speed control', () => {
    const fakeDocument = Object.assign(new FakeEventTarget(), {
      pointerLockElement: null as unknown,
      exitPointerLock: vi.fn(),
    });
    const fakeWindow = new FakeEventTarget();
    const element = Object.assign(new FakeEventTarget(), {
      clientHeight: 800,
      requestPointerLock: vi.fn(),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => false),
      releasePointerCapture: vi.fn(),
    });
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('window', fakeWindow);

    const initial = createOrbitCamera({
      yawDegrees: 0,
      pitchDegrees: 0,
      distance: 4,
      movementRate: 0.5,
    });
    const changes = vi.fn();
    const controller = new CameraController(element as unknown as HTMLElement, {
      initialState: initial,
      onChange: changes,
      enableGamepad: false,
    });
    element.dispatch('wheel', {
      deltaY: -480,
      deltaMode: 0,
      shiftKey: false,
      preventDefault: vi.fn(),
    });

    expect(controller.state.log2Distance).toBe(initial.log2Distance);
    expect(controller.state.pivot[0]).toBeCloseTo(-0.11);
    expect(changes).toHaveBeenLastCalledWith(controller.state, 'dolly');

    controller.setCenterSurfacePick({ distance: 0.2, point: [-0.31, 0, 0] });
    const beforeBurst = controller.state.pivot[0];
    for (let index = 0; index < 12; index += 1) {
      element.dispatch('wheel', {
        deltaY: -4_800,
        deltaMode: 0,
        shiftKey: false,
        preventDefault: vi.fn(),
      });
    }
    expect(Math.abs(controller.state.pivot[0] - beforeBurst)).toBeLessThan(0.2);

    const beforeSpeed = controller.state.movementRate;
    element.dispatch('wheel', {
      deltaY: -480,
      deltaMode: 0,
      shiftKey: true,
      preventDefault: vi.fn(),
    });
    expect(controller.state.movementRate).toBeGreaterThan(beforeSpeed);
    expect(changes).toHaveBeenLastCalledWith(controller.state, 'speed');
    controller.dispose();
  });

  it('turns recording mouse spikes into capped cinematic motion and a smooth coast', () => {
    const fakeDocument = Object.assign(new FakeEventTarget(), {
      pointerLockElement: null as unknown,
      exitPointerLock: vi.fn(),
    });
    const fakeWindow = new FakeEventTarget();
    const element = Object.assign(new FakeEventTarget(), {
      clientHeight: 800,
      requestPointerLock: vi.fn(),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => false),
      releasePointerCapture: vi.fn(),
    });
    fakeDocument.pointerLockElement = element;
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('window', fakeWindow);

    const initial = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 4 });
    const controller = new CameraController(element as unknown as HTMLElement, {
      initialState: initial,
      onChange: vi.fn(),
      enableGamepad: false,
    });
    controller.setControlProfile('cinematic-recording');
    fakeDocument.dispatch('mousemove', { movementX: 100, movementY: 0 });

    expect(controller.state).toEqual(initial);
    controller.update(1 / 60);
    expect(controller.state.yawDegrees).toBeLessThan(0);
    expect(controller.state.yawDegrees).toBeGreaterThan(-0.5);

    controller.beginCinematicSettling();
    for (let step = 0; step < 900 && !controller.isCinematicSettled; step += 1) {
      controller.update(1 / 120);
    }
    expect(controller.isCinematicSettled).toBe(true);
    controller.dispose();
  });

  it('reset clears movement speed and cinematic momentum while retaining sensitivities and bindings', () => {
    const fakeDocument = Object.assign(new FakeEventTarget(), {
      pointerLockElement: null as unknown,
      exitPointerLock: vi.fn(),
    });
    const fakeWindow = new FakeEventTarget();
    const element = Object.assign(new FakeEventTarget(), {
      clientHeight: 800,
      requestPointerLock: vi.fn(),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => false),
      releasePointerCapture: vi.fn(),
    });
    fakeDocument.pointerLockElement = element;
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('window', fakeWindow);

    const resetState = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 4 });
    const initialState = translateCameraAlongView(resetState, 1);
    const controller = new CameraController(element as unknown as HTMLElement, {
      initialState,
      resetState,
      onChange: vi.fn(),
      enableGamepad: false,
    });
    controller.setMovementRate(1.25);
    controller.setCinematicMasterSpeed(1.8);
    controller.setLookSensitivity(0.31);
    controller.setKeyBinding('forward', 'KeyI');
    controller.setControlProfile('cinematic-recording');
    fakeDocument.dispatch('mousemove', { movementX: 100, movementY: 0 });
    controller.update(1 / 60);
    expect(controller.isCinematicSettled).toBe(false);

    controller.setFrozen(true);
    fakeWindow.dispatch('keydown', {
      code: 'KeyR',
      repeat: false,
      target: { tagName: 'CANVAS' },
      preventDefault: vi.fn(),
    });
    const reset = controller.state;
    expect(reset).toEqual(resetState);
    expect(controller.cinematicSpeedMultiplier).toBe(1);
    expect(controller.isCinematicSettled).toBe(true);
    controller.update(0.1);
    expect(controller.state).toEqual(reset);

    controller.setFrozen(false);
    controller.setControlProfile('explorer');
    fakeDocument.dispatch('mousemove', { movementX: 1, movementY: 0 });
    expect(controller.state.yawDegrees).toBeCloseTo(-0.31);
    fakeWindow.dispatch('keydown', {
      code: 'KeyI',
      repeat: false,
      target: { tagName: 'CANVAS' },
      preventDefault: vi.fn(),
    });
    const beforeMove = controller.state.pivot;
    controller.update(0.1);
    expect(controller.state.pivot).not.toEqual(beforeMove);
    controller.dispose();
  });
});
