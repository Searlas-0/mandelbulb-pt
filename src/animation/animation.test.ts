import { describe, expect, it } from 'vitest';
import type { CameraState } from '../state/types';
import {
  CAMERA_PATH_FRAME_RATE,
  CameraPathRecorder,
  CameraPathValidationError,
  MAX_CAMERA_PATH_DURATION_SECONDS,
  MAX_PROCEDURAL_SHOT_DURATION_SECONDS,
  createCameraPathV1,
  createOrbitShot,
  createPanShot,
  createZoomShot,
  resampleCameraPath,
  sampleCameraPath,
} from '.';

const START_CAMERA: CameraState = {
  pivot: [0, 0, 0],
  yawDegrees: 350,
  pitchDegrees: 10,
  log2Distance: 2,
  movementRate: 0.5,
};

describe('CameraPathV1', () => {
  it('records canonical camera samples without retaining mutable tuples', () => {
    const mutable: CameraState = { ...START_CAMERA, pivot: [1, 2, 3] };
    const path = new CameraPathRecorder(mutable)
      .record(1, { ...mutable, pivot: [2, 3, 4] })
      .finish();

    mutable.pivot[0] = 99;

    expect(path).toMatchObject({ version: 1, durationSeconds: 1 });
    expect(path.keyframes[0]?.camera.pivot).toEqual([1, 2, 3]);
  });

  it('interpolates canonical values and takes the shortest yaw route', () => {
    const path = createCameraPathV1([
      { timeSeconds: 0, camera: START_CAMERA },
      {
        timeSeconds: 2,
        camera: {
          pivot: [2, 4, 6],
          yawDegrees: 10,
          pitchDegrees: 30,
          log2Distance: -2,
          movementRate: 1.5,
        },
      },
    ]);

    const middle = sampleCameraPath(path, 1);
    expect(middle.pivot).toEqual([1, 2, 3]);
    expect(middle.yawDegrees).toBeCloseTo(360);
    expect(middle.pitchDegrees).toBe(20);
    expect(middle.log2Distance).toBe(0);
    expect(middle.movementRate).toBe(1);
  });

  it('holds the preceding camera until a cut takes effect', () => {
    const cutCamera: CameraState = { ...START_CAMERA, pivot: [8, 0, 0] };
    const path = new CameraPathRecorder(START_CAMERA).cut(1, cutCamera).finish(2);

    expect(sampleCameraPath(path, 0.999).pivot).toEqual([0, 0, 0]);
    expect(sampleCameraPath(path, 1).pivot).toEqual([8, 0, 0]);

    const frames = resampleCameraPath(path);
    expect(frames).toHaveLength(60);
    expect(frames[29]?.cut).toBe(false);
    expect(frames[30]?.cut).toBe(true);
  });

  it('enforces the 60 second path bound and fixed-rate frame count', () => {
    const maximum = createCameraPathV1(
      [{ timeSeconds: 0, camera: START_CAMERA }],
      MAX_CAMERA_PATH_DURATION_SECONDS,
    );
    expect(resampleCameraPath(maximum)).toHaveLength(
      MAX_CAMERA_PATH_DURATION_SECONDS * CAMERA_PATH_FRAME_RATE,
    );

    expect(() => new CameraPathRecorder(START_CAMERA).record(60.001, START_CAMERA)).toThrow(
      CameraPathValidationError,
    );
  });
});

describe('procedural single shots', () => {
  it('creates a minimum-jerk logarithmic zoom with exact endpoints', () => {
    const path = createZoomShot({
      camera: START_CAMERA,
      durationSeconds: 4,
      endLog2Distance: -8,
    });

    expect(sampleCameraPath(path, 0).log2Distance).toBe(2);
    expect(sampleCameraPath(path, 1).log2Distance).toBeCloseTo(0.96484375);
    expect(sampleCameraPath(path, 2).log2Distance).toBeCloseTo(-3);
    expect(sampleCameraPath(path, 4).log2Distance).toBe(-8);
    expect(path.keyframes.some((keyframe) => keyframe.cut)).toBe(false);
  });

  it('orbits at constant angular velocity and clamps pitch away from the poles', () => {
    const path = createOrbitShot({
      camera: START_CAMERA,
      durationSeconds: 2,
      yawDegrees: 90,
      pitchDegrees: 100,
    });
    const middle = sampleCameraPath(path, 1);
    const end = sampleCameraPath(path, 2);

    expect(middle.yawDegrees).toBeCloseTo(395);
    expect(end.pivot).toEqual(START_CAMERA.pivot);
    expect(end.yawDegrees).toBeCloseTo(440);
    expect(end.pitchDegrees).toBe(89.999);
    expect(end.log2Distance).toBe(START_CAMERA.log2Distance);
  });

  it('pans with minimum-jerk timing by translating only the pivot', () => {
    const path = createPanShot({
      camera: START_CAMERA,
      durationSeconds: 4,
      offset: [4, -2, 1],
    });
    const quarter = sampleCameraPath(path, 1);
    const end = sampleCameraPath(path, 4);

    expect(quarter.pivot).toEqual([0.4140625, -0.20703125, 0.103515625]);
    expect(end.pivot).toEqual([4, -2, 1]);
    expect(end.yawDegrees).toBe(START_CAMERA.yawDegrees);
    expect(end.log2Distance).toBe(START_CAMERA.log2Distance);
  });

  it('caps generated single shots at 12 seconds while retaining 30 fps samples', () => {
    const maximum = createOrbitShot({
      camera: START_CAMERA,
      durationSeconds: MAX_PROCEDURAL_SHOT_DURATION_SECONDS,
      yawDegrees: 360,
    });

    expect(maximum.keyframes).toHaveLength(
      MAX_PROCEDURAL_SHOT_DURATION_SECONDS * CAMERA_PATH_FRAME_RATE + 1,
    );
    expect(() => createZoomShot({
      camera: START_CAMERA,
      durationSeconds: MAX_PROCEDURAL_SHOT_DURATION_SECONDS + 0.001,
      endLog2Distance: -1,
    })).toThrow(CameraPathValidationError);
  });
});
