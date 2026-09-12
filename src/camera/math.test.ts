import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../state/types';
import {
  MAX_LOG2_DISTANCE, MIN_LOG2_DISTANCE, cloneCamera, createOrbitCamera,
  getCameraPose, lookCamera, normalizeVec3,
} from './math';

function closeVector(actual: Vec3, expected: Vec3): void {
  for (let axis = 0; axis < 3; axis++) expect(actual[axis]).toBeCloseTo(expected[axis]!, 11);
}

describe('Z-up camera geometry', () => {
  it.each([
    [0, [4, 0, 0], [-1, 0, 0], [0, 1, 0]],
    [90, [0, 4, 0], [0, -1, 0], [-1, 0, 0]],
    [180, [-4, 0, 0], [1, 0, 0], [0, -1, 0]],
    [-90, [0, -4, 0], [0, 1, 0], [1, 0, 0]],
  ] satisfies [number, Vec3, Vec3, Vec3][])('places a yaw-%s camera on its known axis', (yaw, position, forward, right) => {
    const pose = getCameraPose(createOrbitCamera({ yawDegrees: yaw, pitchDegrees: 0, distance: 4 }));
    closeVector(pose.position, position); closeVector(pose.forward, forward);
    closeVector(pose.right, right); closeVector(pose.up, [0, 0, 1]);
  });

  it('agrees with a 30-degree right triangle around a translated target', () => {
    const pose = getCameraPose(createOrbitCamera({ yawDegrees: 0, pitchDegrees: 30, distance: 2, pivot: [3, -4, 5] }));
    closeVector(pose.position, [3 + Math.sqrt(3), -4, 6]);
    closeVector(pose.forward, [-Math.sqrt(3) / 2, 0, -0.5]);
    closeVector(pose.up, [-0.5, 0, Math.sqrt(3) / 2]);
    closeVector(pose.target, [3, -4, 5]);
  });

  it.each([-89, -45, 0, 45, 89])('keeps an orthonormal, consistently handed frame at pitch %s', pitch => {
    const { forward, right, up } = getCameraPose(createOrbitCamera({ yawDegrees: 71, pitchDegrees: pitch }));
    for (const axis of [forward, right, up]) expect(Math.hypot(...axis)).toBeCloseTo(1, 12);
    for (const [a, b] of [[forward, right], [forward, up], [right, up]] as const) {
      expect(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]).toBeCloseTo(0, 12);
    }
    const rightCrossUp: Vec3 = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]];
    closeVector(rightCrossUp, [-forward[0], -forward[1], -forward[2]]);
  });

  it('turns the view without moving the physical camera or changing its distance', () => {
    const original = createOrbitCamera({ yawDegrees: 35, pitchDegrees: 12, distance: 3.4, pivot: [1, -2, 0.5] });
    const before = getCameraPose(original);
    const looked = lookCamera(original, 80, 20);
    const after = getCameraPose(looked);
    closeVector(after.position, before.position);
    expect(after.distance).toBeCloseTo(before.distance, 12);
    expect(after.forward).not.toEqual(before.forward);
    closeVector(getCameraPose(lookCamera(looked, -80, -20)).target, before.target);
    expect(original.pivot).toEqual([1, -2, 0.5]);
  });

  it('clamps look at the pole while preserving the camera position', () => {
    const camera = createOrbitCamera({ yawDegrees: 179, pitchDegrees: 85, distance: 2 });
    const looked = lookCamera(camera, 725, 100);
    expect(looked.pitchDegrees).toBe(89);
    expect(looked.yawDegrees).toBe(-176);
    closeVector(getCameraPose(looked).position, getCameraPose(camera).position);
  });

  it('bounds distances and movement rates and recovers nonfinite input', () => {
    const camera = createOrbitCamera({ yawDegrees: Infinity, pitchDegrees: Number.NaN,
      log2Distance: Infinity, movementRate: Infinity, pivot: [Number.NaN, 2, -Infinity] });
    expect(camera.pivot).toEqual([0, 2, 0]);
    expect(camera.yawDegrees).toBe(0); expect(camera.pitchDegrees).toBe(0);
    const pose = getCameraPose(camera);
    expect(pose.position.every(Number.isFinite)).toBe(true);
    expect(pose.distance).toBeCloseTo(3.4);
    expect(createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, distance: -10, movementRate: -1 }).log2Distance).toBe(MIN_LOG2_DISTANCE);
    expect(createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, log2Distance: 2048, movementRate: 100 }).log2Distance).toBe(MAX_LOG2_DISTANCE);
    closeVector(getCameraPose(lookCamera(camera, Number.NaN, Infinity)).position, pose.position);
  });

  it('uses a finite fallback for unusable directions and independently clones the target', () => {
    const fallback: Vec3 = [0, 0, 1];
    expect(normalizeVec3([Infinity, 0, 0], fallback)).toEqual(fallback);
    expect(normalizeVec3([Number.NaN, 0, 0], fallback)).toEqual(fallback);
    expect(normalizeVec3([0, 0, 0], fallback)).not.toBe(fallback);
    closeVector(normalizeVec3([3, 4, 0]), [0.6, 0.8, 0]);
    const camera = createOrbitCamera({ yawDegrees: 0, pitchDegrees: 0, pivot: [1, 2, 3] });
    const clone = cloneCamera(camera); clone.pivot[0] = 9;
    expect(camera.pivot[0]).toBe(1);
  });
});
