import { describe, expect, it } from 'vitest';
import { createOrbitCamera } from '../camera';
import {
  dyadicToNumber,
  legacyCameraToV2,
  type CameraStateV2,
} from '../camera/exact';
import {
  advanceCinematicSimulation,
  createCinematicSimulationState,
  isCinematicSettled,
  mouseDeltaToCinematicInput,
  RESTING_CINEMATIC_INPUT,
  stepCinematicSmoothing,
  type CinematicControlInput,
} from './cinematic';
import { createCameraPathV1 } from './path';
import {
  AppliedCameraPathRecorderV2,
  appliedCameraSamplesV2,
  migrateCameraPathV1ToV2,
  sampleCameraPathV2,
} from './path-v2';
import {
  CAMERA_PATH_FRAME_RATE,
  MAX_CAMERA_PATH_SETTLING_SECONDS,
  MAX_CAMERA_PATH_V2_DURATION_SECONDS,
} from './types';

const LEGACY_CAMERA = createOrbitCamera({
  yawDegrees: 0,
  pitchDegrees: 0,
  distance: 4,
  movementRate: 0.5,
});
const DIRECT_CAMERA = legacyCameraToV2(LEGACY_CAMERA);
const FORWARD_INPUT: CinematicControlInput = {
  ...RESTING_CINEMATIC_INPUT,
  forward: 1,
  yaw: 0.4,
};

describe('deterministic cinematic controls', () => {
  it('produces identical fixed steps across different host frame chunking', () => {
    const once = advanceCinematicSimulation(
      createCinematicSimulationState(DIRECT_CAMERA),
      FORWARD_INPUT,
      1 / 30,
      { masterSpeed: 0.75 },
    );
    const firstHalf = advanceCinematicSimulation(
      createCinematicSimulationState(DIRECT_CAMERA),
      FORWARD_INPUT,
      1 / 60,
      { masterSpeed: 0.75 },
    );
    const twice = advanceCinematicSimulation(
      firstHalf.state,
      FORWARD_INPUT,
      1 / 60,
      { masterSpeed: 0.75 },
    );

    expect(once.steps).toHaveLength(4);
    expect(once.steps.at(-1)?.captureFrame).toBe(true);
    expect(twice.state).toEqual(once.state);
  });

  it('responds smoothly and coasts toward rest instead of snapping mouse rate', () => {
    const active = stepCinematicSmoothing(
      { ...RESTING_CINEMATIC_INPUT },
      { ...RESTING_CINEMATIC_INPUT, yaw: 1 },
      0.4,
    );
    const coasting = stepCinematicSmoothing(active, RESTING_CINEMATIC_INPUT, 0.4);

    expect(active.yaw).toBeGreaterThan(0.6);
    expect(active.yaw).toBeLessThan(1);
    expect(coasting.yaw).toBeGreaterThan(0);
    expect(coasting.yaw).toBeLessThan(active.yaw);
    expect(isCinematicSettled(coasting)).toBe(false);
    expect(mouseDeltaToCinematicInput(24, -12)).toEqual({ yaw: -1, pitch: -0.5 });
  });

  it('moves at an arbitrarily deep scale without underflowing the exact pose', () => {
    const deep: CameraStateV2 = {
      ...DIRECT_CAMERA,
      position: [
        { coefficient: '0', exponent2: 0 },
        { coefficient: '0', exponent2: 0 },
        { coefficient: '0', exponent2: 0 },
      ],
      explorerScale: { octave: -500, fraction: 0 },
    };
    const advanced = advanceCinematicSimulation(
      createCinematicSimulationState(deep),
      FORWARD_INPUT,
      1 / 120,
      { masterSpeed: 1 },
    );
    const x = advanced.state.camera.position[0];

    expect(x.coefficient).not.toBe('0');
    expect(x.exponent2).toBeLessThan(-500);
    expect(dyadicToNumber(x)).not.toBe(0);
  });
});

describe('CameraPathV2 applied-pose recording', () => {
  it('migrates V1 at exactly 30 fps with a scene snapshot', () => {
    const legacy = createCameraPathV1([
      { timeSeconds: 0, camera: LEGACY_CAMERA },
      { timeSeconds: 1, camera: { ...LEGACY_CAMERA, yawDegrees: 30 } },
    ], 1);
    const migrated = migrateCameraPathV1ToV2(legacy, {
      kind: 'mandelbulb',
      parameters: { power: 8 },
      wheelBehavior: 'shrink-explorer',
    });

    expect(migrated.version).toBe(2);
    expect(migrated.frameRate).toBe(CAMERA_PATH_FRAME_RATE);
    expect(migrated.frames).toHaveLength(CAMERA_PATH_FRAME_RATE);
    expect(migrated.scene.parameters).toEqual({ power: 8 });
    expect(sampleCameraPathV2(migrated, 0.5).frameIndex).toBe(15);
    expect(appliedCameraSamplesV2(migrated)[15]?.timeSeconds).toBe(0.5);
  });

  it('records only applied poses, with a two-second settling suffix', () => {
    const recorder = new AppliedCameraPathRecorderV2(DIRECT_CAMERA);
    recorder.beginSettling();
    let accepted = 0;
    for (let frame = 0; frame < 100; frame += 1) {
      accepted += Number(recorder.recordAppliedPose(DIRECT_CAMERA));
    }
    const path = recorder.finish();

    expect(accepted).toBe(MAX_CAMERA_PATH_SETTLING_SECONDS * CAMERA_PATH_FRAME_RATE);
    expect(path.settlingSeconds).toBe(MAX_CAMERA_PATH_SETTLING_SECONDS);
    expect(path.frames.slice(1).every((frame) => frame.settling)).toBe(true);
  });

  it('caps the complete path at 60 seconds including its initial frame and tail', () => {
    const recorder = new AppliedCameraPathRecorderV2(DIRECT_CAMERA);
    const maximumFrames = MAX_CAMERA_PATH_V2_DURATION_SECONDS * CAMERA_PATH_FRAME_RATE;
    for (let frame = 1; frame < maximumFrames + 20; frame += 1) {
      recorder.recordAppliedPose(DIRECT_CAMERA);
    }

    const path = recorder.finish();
    expect(path.frames).toHaveLength(maximumFrames);
    expect(path.durationSeconds).toBe(MAX_CAMERA_PATH_V2_DURATION_SECONDS);
    expect(recorder.isFull).toBe(true);
  });
});
