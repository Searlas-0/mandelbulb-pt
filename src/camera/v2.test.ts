import { describe, expect, it } from 'vitest';
import {
  addDyadic,
  adjustBinaryScale,
  binaryScaleFromLog2,
  binaryScaleToLog2,
  cameraV2ToLegacy,
  dyadicToNumber,
  legacyCameraToV2,
  normalizeDyadic,
  numberToDyadic,
} from './exact';
import {
  applyWheelScaleGesture,
  createWheelScaleState,
  setWheelScaleBehavior,
} from './scale';
import {
  collisionRadiusForScale,
  constrainDisplacementToSurfacePlane,
  projectDisplacementOntoSurface,
  proximitySpeedScale,
  resolveSlidingCollision,
} from './collision';
import { cameraMovementFromKeys } from './controller';
import { createOrbitCamera, getCameraPose } from './math';

describe('exact camera state', () => {
  it('round-trips every finite double as a canonical dyadic', () => {
    for (const value of [0, -0, 0.1, -13.25, Number.MIN_VALUE, 2 ** 900]) {
      expect(dyadicToNumber(numberToDyadic(value))).toBe(value === 0 ? 0 : value);
    }
    expect(normalizeDyadic({ coefficient: '40', exponent2: -7 })).toEqual({
      coefficient: '5',
      exponent2: -4,
    });
    expect(addDyadic(
      { coefficient: '1', exponent2: -500 },
      { coefficient: '1', exponent2: -501 },
    )).toEqual({ coefficient: '3', exponent2: -501 });
  });

  it('keeps deep binary scales normalized without number-space underflow', () => {
    const scale = adjustBinaryScale(binaryScaleFromLog2(-1000.4), -250.3);
    expect(scale.octave).toBe(-1251);
    expect(scale.fraction).toBeCloseTo(0.3);
    expect(binaryScaleToLog2(scale)).toBeCloseTo(-1250.7);
  });

  it('migrates legacy orbit state to direct pose and back without a pose jump', () => {
    const legacy = createOrbitCamera({
      yawDegrees: 37,
      pitchDegrees: -18,
      distance: 3.25,
      pivot: [0.5, -1.25, 2],
      movementRate: 0.42,
    });
    const originalPose = getCameraPose(legacy);
    const migratedPose = getCameraPose(cameraV2ToLegacy(legacyCameraToV2(legacy)));

    expect(migratedPose.position[0]).toBeCloseTo(originalPose.position[0], 12);
    expect(migratedPose.position[1]).toBeCloseTo(originalPose.position[1], 12);
    expect(migratedPose.position[2]).toBeCloseTo(originalPose.position[2], 12);
    expect(migratedPose.forward[0]).toBeCloseTo(originalPose.forward[0], 12);
    expect(migratedPose.forward[1]).toBeCloseTo(originalPose.forward[1], 12);
    expect(migratedPose.forward[2]).toBeCloseTo(originalPose.forward[2], 12);
  });
});

describe('wheel scaling policy', () => {
  it('shrinks the explorer by default and magnifies about an exact focus when selected', () => {
    const initial = createWheelScaleState({ octave: 0, fraction: 0 });
    const shrunk = applyWheelScaleGesture(initial, -1, { focus: [1, 2, 3] });
    expect(shrunk.explorerScale).toEqual({ octave: -1, fraction: 0 });
    expect(shrunk.focusScale).toEqual({ octave: 0, fraction: 0 });

    const magnify = setWheelScaleBehavior(shrunk, 'magnify-focus');
    const enlarged = applyWheelScaleGesture(magnify, -2);
    expect(enlarged.explorerScale).toEqual(shrunk.explorerScale);
    expect(enlarged.focusScale).toEqual({ octave: -2, fraction: 0 });
    expect(enlarged.focus?.map(dyadicToNumber)).toEqual([1, 2, 3]);
  });
});

describe('scale-aware collision and proximity', () => {
  it('shrinks collision radius with explorer scale and brakes continuously', () => {
    expect(collisionRadiusForScale(
      { octave: -4, fraction: 0 },
      { octave: 0, fraction: 0 },
      0.5,
    )).toBeCloseTo(0.03125);
    expect(proximitySpeedScale(0.25, { radius: 0.25 })).toBeCloseTo(0.06);
    expect(proximitySpeedScale(10, { radius: 0.25 })).toBe(1);
  });

  it('removes the into-surface component and preserves a smooth tangent slide', () => {
    expect(projectDisplacementOntoSurface([1, 2, -3], [0, 0, 1])).toEqual([1, 2, 0]);
    const result = resolveSlidingCollision(
      [0, 0, 1],
      [1, 0, -2],
      ([, , z]) => ({ distance: z, normal: [0, 0, 1] }),
      { radius: 0.25 },
    );

    expect(result.collided).toBe(true);
    expect(result.position[0]).toBeGreaterThan(0.8);
    expect(result.position[2]).toBeGreaterThanOrEqual(0.25);
    expect(result.contacts).toEqual([[0, 0, 1]]);
  });

  it('uses the linear d / 0.85 s proximity law and never crosses the sampled plane', () => {
    const plane = {
      point: [0, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    const slowed = constrainDisplacementToSurfacePlane(
      [0, 0, 0.425],
      [0, 0, -1],
      plane,
      0.1,
    );
    expect(slowed).toEqual([0, 0, -0.05]);

    const fullSpeed = constrainDisplacementToSurfacePlane(
      [0, 0, 0.85],
      [0.1, 0, 0],
      plane,
      0.1,
    );
    expect(fullSpeed).toEqual([0.1, 0, 0]);

    const tangentNearContact = constrainDisplacementToSurfacePlane(
      [0, 0, 0.085],
      [0.1, 0, 0],
      plane,
      0.1,
    );
    expect(tangentNearContact).toEqual([0.01, 0, 0]);

    expect(constrainDisplacementToSurfacePlane(
      [0, 0, 0],
      [0.1, 0, 0.1],
      plane,
      0.1,
    )).toEqual([0, 0, 0.1]);

    const delayedFrame = constrainDisplacementToSurfacePlane(
      [0, 0, 0.1],
      [0, 0, -1],
      plane,
      10,
    );
    expect(delayedFrame[2]).toBeGreaterThan(-0.1);
    expect(0.1 + delayedFrame[2]).toBeGreaterThan(0);
  });
});

describe('keyboard aliases', () => {
  it('maps arrow keys to the same movement axes as WASD', () => {
    expect(cameraMovementFromKeys(new Set(['ArrowUp', 'ArrowLeft']))).toEqual({
      right: -1,
      forward: 1,
      up: 0,
    });
    expect(cameraMovementFromKeys(new Set(['ArrowDown', 'ArrowRight']))).toEqual({
      right: 1,
      forward: -1,
      up: 0,
    });
  });
});
