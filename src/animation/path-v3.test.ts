import { describe, expect, it } from 'vitest';
import {
  addDyadic,
  cloneCameraStateV2,
  exactVec3FromNumber,
  legacyCameraToV2,
  normalizeDyadic,
  subtractDyadic,
  type CameraStateV2,
} from '../camera/exact';
import type { CameraState } from '../state/types';
import { createCameraPathV1 } from './path';
import { createCameraPathV2 } from './path-v2';
import {
  CameraPathV3ValidationError,
  createCameraPathV3,
  interpolateExactCameraV3,
  migrateCameraPathV1ToV3,
  migrateCameraPathV2ToV3,
  sampleCameraPathV3,
  upgradeCameraPathToV3,
  type PrecisionCheckpointV3,
} from './path-v3';

const CAMERA: CameraStateV2 = {
  position: exactVec3FromNumber([0, 0, 4]),
  orientation: [0, 0, 0, 1],
  explorerScale: { octave: -500, fraction: 0 },
  movementRate: 0.5,
};

function checkpoint(
  id = 'cell-0',
  activationFrameIndex = 0,
): PrecisionCheckpointV3 {
  return {
    id,
    activationFrameIndex,
    origin: CAMERA.position,
    chartScale: CAMERA.explorerScale,
    directScaleFloor: { octave: -520, fraction: 0 },
    source: activationFrameIndex === 0 ? 'initial' : 'stationary-projection',
    ...(activationFrameIndex === 0 ? {} : { projectedFrom: 'cell-0', precisionBits: 640 }),
  };
}

describe('exact camera path V3', () => {
  it('interpolates a displacement far below binary64 resolution without losing it', () => {
    const target: CameraStateV2 = {
      ...cloneCameraStateV2(CAMERA),
      position: [
        addDyadic(CAMERA.position[0], { coefficient: '1', exponent2: -700 }),
        CAMERA.position[1],
        CAMERA.position[2],
      ],
    };

    const middle = interpolateExactCameraV3(CAMERA, target, 0.5);
    const displacement = subtractDyadic(middle.position[0], CAMERA.position[0]);

    expect(displacement).toEqual(normalizeDyadic({ coefficient: '1', exponent2: -701 }));
    expect(interpolateExactCameraV3(CAMERA, target, 1).position).toEqual(target.position);
  });

  it('associates every frame with its active precision checkpoint', () => {
    const path = createCameraPathV3([
      { frameIndex: 0, checkpointId: 'cell-0', camera: CAMERA },
      { frameIndex: 1, checkpointId: 'cell-0', camera: CAMERA, bankDegrees: 5 },
      { frameIndex: 2, checkpointId: 'cell-1', camera: CAMERA },
    ], {
      frameRate: 30,
      finalDepth: { octave: -520, fraction: 0 },
      checkpoints: [checkpoint(), checkpoint('cell-1', 2)],
    });

    expect(path.durationSeconds).toBe(2 / 30);
    expect(path.checkpoints[1]).toMatchObject({
      id: 'cell-1',
      source: 'stationary-projection',
      projectedFrom: 'cell-0',
      precisionBits: 640,
    });
    expect(sampleCameraPathV3(path, 1 / 30)).toMatchObject({
      frameIndex: 1,
      checkpointId: 'cell-0',
      bankDegrees: 5,
    });
  });

  it('rejects stale checkpoint references and bank beyond ten degrees', () => {
    expect(() => createCameraPathV3([
      { frameIndex: 0, checkpointId: 'cell-0', camera: CAMERA },
      { frameIndex: 1, checkpointId: 'cell-0', camera: CAMERA },
      { frameIndex: 2, checkpointId: 'cell-0', camera: CAMERA },
    ], {
      finalDepth: { octave: -520, fraction: 0 },
      checkpoints: [checkpoint(), checkpoint('cell-1', 2)],
    })).toThrow(CameraPathV3ValidationError);

    expect(() => createCameraPathV3([
      { frameIndex: 0, checkpointId: 'cell-0', camera: CAMERA, bankDegrees: 10.001 },
    ], {
      finalDepth: { octave: -520, fraction: 0 },
      checkpoints: [checkpoint()],
    })).toThrow(/bank cannot exceed 10/);
  });
});

describe('one-way V1/V2 to V3 migration', () => {
  it('preserves exact V2 poses, chart focus, scene data, cuts, settling, and timing', () => {
    const deepStart: CameraStateV2 = {
      ...CAMERA,
      position: [
        { coefficient: '123456789012345678901', exponent2: -740 },
        { coefficient: '-7', exponent2: -701 },
        { coefficient: '5', exponent2: -690 },
      ],
      explorerScale: { octave: -600, fraction: 0.25 },
    };
    const deepEnd: CameraStateV2 = {
      ...deepStart,
      position: [
        addDyadic(deepStart.position[0], { coefficient: '3', exponent2: -800 }),
        deepStart.position[1],
        deepStart.position[2],
      ],
      explorerScale: { octave: -620, fraction: -0.125 },
    };
    const source = createCameraPathV2([
      { frameIndex: 0, camera: deepStart },
      { frameIndex: 1, camera: deepEnd, cut: true, settling: true },
    ], {
      scene: {
        kind: 'mandelbrot-landscape',
        parameters: { power: 2, palette: ['ember', 17] },
        wheelBehavior: 'magnify-focus',
        chart: {
          origin: [
            { coefficient: '17', exponent2: -900 },
            { coefficient: '-19', exponent2: -901 },
            { coefficient: '0', exponent2: 0 },
          ],
          scale: { octave: -610, fraction: 0.125 },
          focus: [
            { coefficient: '23', exponent2: -950 },
            { coefficient: '29', exponent2: -951 },
            { coefficient: '0', exponent2: 0 },
          ],
        },
      },
    });

    const migrated = migrateCameraPathV2ToV3(source);

    expect(migrated.durationSeconds).toBe(source.durationSeconds);
    expect(migrated.frames.map((frame) => frame.provenance))
      .toEqual(['migrated-v2', 'migrated-v2']);
    expect(migrated.frames[0]?.camera).toEqual(source.frames[0]?.camera);
    expect(migrated.frames[1]).toMatchObject({ cut: true, settling: true });
    expect(migrated.checkpoints[0]).toMatchObject({
      origin: source.scene.chart?.origin,
      chartScale: source.scene.chart?.scale,
      focus: source.scene.chart?.focus,
    });
    expect(migrated.scene).toEqual(source.scene);
    expect(migrated.finalDepth).toEqual(deepEnd.explorerScale);
    expect(upgradeCameraPathToV3(migrated)).toEqual(migrated);
  });

  it('marks every resampled V1 binary64 pose and retains a supplied exact chart', () => {
    const legacyStart: CameraState = {
      pivot: [1, 2, 3],
      yawDegrees: 15,
      pitchDegrees: -10,
      log2Distance: 2,
      movementRate: 0.5,
    };
    const legacy = createCameraPathV1([
      { timeSeconds: 0, camera: legacyStart },
      { timeSeconds: 1, camera: { ...legacyStart, yawDegrees: 45 } },
    ], 1);
    const chartOrigin = [
      { coefficient: '31', exponent2: -400 },
      { coefficient: '-37', exponent2: -401 },
      { coefficient: '0', exponent2: 0 },
    ] as const;
    const migrated = migrateCameraPathV1ToV3(legacy, {
      scene: {
        kind: 'mandelbulb',
        parameters: { power: 8 },
        chart: {
          origin: chartOrigin,
          scale: { octave: -350, fraction: 0.25 },
          focus: chartOrigin,
        },
      },
    });

    expect(migrated.frames).toHaveLength(30);
    expect(migrated.frames.every((frame) => frame.provenance === 'migrated-v1')).toBe(true);
    expect(migrated.frames[0]?.camera).toEqual(legacyCameraToV2(legacyStart));
    expect(migrated.checkpoints[0]?.origin).toEqual(chartOrigin);
    expect(migrated.checkpoints[0]?.focus).toEqual(chartOrigin);
    expect(migrated.scene?.chart?.origin).toEqual(chartOrigin);
  });
});
