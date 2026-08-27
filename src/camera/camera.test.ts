import { describe, expect, it } from 'vitest';
import { cameraMovementFromKeys, isEditableTarget } from './controller';
import {
  cameraStatesEqual,
  createOrbitCamera,
  dollyCamera,
  getCameraBasis,
  getCameraOrbit,
  lengthVec3,
  orbitCamera,
  panCamera,
  subtractVec3,
  translateCamera,
} from './math';

describe('Z-up camera math', () => {
  it('constructs a camera from yaw, pitch, and orbit distance', () => {
    const camera = createOrbitCamera({
      yawDegrees: 0,
      pitchDegrees: 0,
      distance: 3,
    });

    expect(camera.position).toEqual([3, 0, 0]);
    expect(camera.target).toEqual([0, 0, 0]);
    const basis = getCameraBasis(camera);
    expect(basis.forward).toEqual([-1, 0, 0]);
    expect(basis.right[0]).toBeCloseTo(0);
    expect(basis.right[1]).toBeCloseTo(1);
    expect(basis.right[2]).toBeCloseTo(0);
    expect(basis.up).toEqual([0, 0, 1]);
  });

  it('orbits around the target and clamps away from the Z-up poles', () => {
    const initial = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 3 });
    const yawed = orbitCamera(initial, 90, 0);
    const pitched = orbitCamera(initial, 0, 200);

    expect(yawed.position[0]).toBeCloseTo(0);
    expect(yawed.position[1]).toBeCloseTo(3);
    expect(getCameraOrbit(pitched).pitchDegrees).toBeCloseTo(89);
    expect(getCameraOrbit(pitched).distance).toBeCloseTo(3);
  });

  it('pans and translates position and target together', () => {
    const initial = createOrbitCamera({ yawDegrees: 15, pitchDegrees: 10, distance: 3 });
    const panned = panCamera(initial, 30, -20, 800, 45);
    const moved = translateCamera(initial, { right: 0, forward: 1, up: 0 }, 0.1);

    expect(lengthVec3(subtractVec3(panned.position, panned.target))).toBeCloseTo(3);
    expect(lengthVec3(subtractVec3(moved.position, moved.target))).toBeCloseTo(3);
    expect(cameraStatesEqual(panned, initial)).toBe(false);
    expect(cameraStatesEqual(moved, initial)).toBe(false);
  });

  it('dollies exponentially within the safe distance interval', () => {
    const initial = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: 3 });
    const closer = dollyCamera(initial, -200);
    const farther = dollyCamera(initial, 200);

    expect(getCameraOrbit(closer).distance).toBeLessThan(3);
    expect(getCameraOrbit(farther).distance).toBeGreaterThan(3);
  });
});

describe('keyboard policy', () => {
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
});
