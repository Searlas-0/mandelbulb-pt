import { describe, expect, it } from 'vitest';

import {
  addDyadic,
  exactVec3FromNumber,
  type CameraStateV2,
  type ExactVec3,
} from '../camera/exact';
import { MIN_LOG2_DISTANCE, addVec3, scaleVec3 } from '../camera/math';
import { PRESETS } from '../state/presets';
import type { SceneState } from '../state/types';
import { createTraceUniformData } from '../renderer/uniforms';
import type { CameraPathFrameV3, PrecisionCheckpointV3 } from './path-v3';
import {
  ActiveCheckpointProjectionError,
  MANDELBULB_LEGACY_DEPTH_FLOOR,
  projectActiveCheckpointFrame,
  requireActiveCheckpointProjection,
} from './checkpoint-projection';

const DEEP_ORIGIN: ExactVec3 = [
  { coefficient: '1', exponent2: 1_000 },
  { coefficient: '-1', exponent2: 900 },
  { coefficient: '0', exponent2: 0 },
];

function offset(
  origin: ExactVec3,
  coefficients: readonly [string, string, string],
  exponent2: number,
): ExactVec3 {
  return origin.map((component, index) => addDyadic(component, {
    coefficient: coefficients[index] ?? '0',
    exponent2,
  })) as unknown as ExactVec3;
}

function landscapeScene(): SceneState {
  return {
    ...PRESETS.classic.scene,
    kind: 'mandelbrot-landscape',
    explorerScale: { octave: 0, fraction: 0 },
    landscape: {
      ...PRESETS.classic.scene.landscape,
      focusReal: { coefficient: '123456789012345678901', exponent2: -240 },
      focusImaginary: { coefficient: '-9876543210123456789', exponent2: -241 },
      coordinateScale: { octave: -7, fraction: 0.375 },
    },
  };
}

function deepLandscapeFixture(): {
  readonly frame: CameraPathFrameV3;
  readonly checkpoint: PrecisionCheckpointV3;
  readonly scene: SceneState;
} {
  const camera: CameraStateV2 = {
    position: offset(DEEP_ORIGIN, ['3', '-2', '5'], -800),
    orientation: [0, 0, 0, 1],
    explorerScale: { octave: -808, fraction: 0 },
    movementRate: 0.5,
  };
  return {
    frame: {
      frameIndex: 17,
      checkpointId: 'deep-cell',
      camera,
    },
    checkpoint: {
      id: 'deep-cell',
      activationFrameIndex: 12,
      origin: DEEP_ORIGIN,
      chartScale: { octave: -800, fraction: 0 },
      focus: offset(DEEP_ORIGIN, ['1', '-1', '0'], -800),
      directScaleFloor: { octave: -812, fraction: 0 },
      source: 'stationary-projection',
      projectedFrom: 'previous-cell',
    },
    scene: landscapeScene(),
  };
}

describe('active checkpoint projection', () => {
  it('rebases exact landscape positions before conversion and retains the exact view chart', () => {
    const input = deepLandscapeFixture();
    const originalScene = structuredClone(input.scene);
    const result = requireActiveCheckpointProjection(input);

    expect(result.method).toBe('landscape-local-chart');
    expect(result.localPosition).toEqual([3, -2, 5]);
    expect(result.localFocus).toEqual([1, -1, 0]);
    expect(result.render.camera.log2Distance).toBe(-8);
    const renderedPosition = addVec3(
      result.render.camera.pivot,
      scaleVec3(result.render.viewBasis.forward, -(2 ** result.render.camera.log2Distance)),
    );
    expect(renderedPosition).toEqual([3, -2, 5]);
    expect(result.render.viewBasis).toMatchObject({
      forward: [0, 0, -1],
      right: [1, 0, 0],
      up: [0, 1, 0],
    });
    const uniforms = new Float32Array(createTraceUniformData({
      ...result.render,
      settings: PRESETS.classic.settings,
      mode: 'converging',
    }, {
      width: 640,
      height: 360,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: true,
    }));
    expect(Array.from(uniforms.slice(16, 19))).toEqual([0, 0, -1]);
    expect(Array.from(uniforms.slice(20, 23))).toEqual([1, 0, 0]);
    expect(Array.from(uniforms.slice(24, 27))).toEqual([0, 1, 0]);
    expect(result.render.exactViewScale).toEqual({ octave: -808, fraction: 0 });
    expect(result.render.scene.explorerScale).toEqual({ octave: -808, fraction: 0 });
    expect(result.render.scene.landscape.focusWorld).toEqual([1, -1, 0]);
    expect(result.render.scene.landscape.focusReal)
      .toEqual(input.scene.landscape.focusReal);
    expect(result.render.scene.landscape.focusImaginary)
      .toEqual(input.scene.landscape.focusImaginary);
    expect(result.render.scene.landscape.coordinateScale)
      .toEqual(input.scene.landscape.coordinateScale);
    expect(input.scene).toEqual(originalScene);
  });

  it('does not underflow a landscape view hundreds of stops below binary64 camera limits', () => {
    const input = deepLandscapeFixture();
    const frame: CameraPathFrameV3 = {
      ...input.frame,
      camera: {
        ...input.frame.camera,
        position: offset(DEEP_ORIGIN, ['1', '0', '0'], -4_000),
        explorerScale: { octave: -4_008, fraction: 0.25 },
      },
    };
    const checkpoint: PrecisionCheckpointV3 = {
      ...input.checkpoint,
      origin: DEEP_ORIGIN,
      chartScale: { octave: -4_000, fraction: 0.25 },
      focus: DEEP_ORIGIN,
      directScaleFloor: { octave: -4_012, fraction: 0.25 },
    };
    const result = requireActiveCheckpointProjection({ ...input, frame, checkpoint });

    expect(result.render.camera.log2Distance).toBe(-8);
    expect(result.render.exactViewScale).toEqual({ octave: -4_008, fraction: 0.25 });
    expect(result.render.camera.log2Distance).toBeGreaterThan(MIN_LOG2_DISTANCE);
  });

  it('exposes a hard Mandelbulb capability floor instead of pretending to rebase its absolute DE', () => {
    const camera: CameraStateV2 = {
      position: exactVec3FromNumber([1, 0, 0]),
      orientation: [0, 0, 0, 1],
      explorerScale: { octave: -41, fraction: 0 },
      movementRate: 0.5,
    };
    const checkpoint: PrecisionCheckpointV3 = {
      id: 'bulb-cell',
      activationFrameIndex: 0,
      origin: camera.position,
      chartScale: { octave: -36, fraction: 0 },
      directScaleFloor: { octave: -48, fraction: 0 },
      source: 'initial',
    };
    const projection = projectActiveCheckpointFrame({
      frame: { frameIndex: 0, checkpointId: checkpoint.id, camera },
      checkpoint,
      scene: PRESETS.classic.scene,
    });

    expect(projection).toMatchObject({
      supported: false,
      reason: 'mandelbulb-deep-unsupported',
      minimumSupportedScale: MANDELBULB_LEGACY_DEPTH_FLOOR,
    });
    expect(() => requireActiveCheckpointProjection({
      frame: { frameIndex: 0, checkpointId: checkpoint.id, camera },
      checkpoint,
      scene: PRESETS.classic.scene,
    })).toThrow(ActiveCheckpointProjectionError);
  });

  it('uses the existing absolute Mandelbulb projection at the supported floor', () => {
    const camera: CameraStateV2 = {
      position: exactVec3FromNumber([1, 0.25, -0.5]),
      orientation: [0, 0, 0, 1],
      explorerScale: { octave: -40, fraction: 0 },
      movementRate: 0.5,
    };
    const checkpoint: PrecisionCheckpointV3 = {
      id: 'bulb-cell',
      activationFrameIndex: 0,
      origin: camera.position,
      chartScale: { octave: -36, fraction: 0 },
      directScaleFloor: { octave: -40, fraction: 0 },
      source: 'initial',
    };
    const projection = requireActiveCheckpointProjection({
      frame: { frameIndex: 0, checkpointId: checkpoint.id, camera },
      checkpoint,
      scene: PRESETS.classic.scene,
    });

    expect(projection.method).toBe('mandelbulb-legacy-direct');
    expect(projection.render.camera.log2Distance).toBe(-40);
    expect(projection.render.exactViewScale).toBeUndefined();
  });

  it('rejects frames outside the active cell and coordinates outside its local radius', () => {
    const input = deepLandscapeFixture();
    const mismatch = projectActiveCheckpointFrame({
      ...input,
      frame: { ...input.frame, checkpointId: 'another-cell' },
    });
    const tooDeep = projectActiveCheckpointFrame({
      ...input,
      frame: {
        ...input.frame,
        camera: { ...input.frame.camera, explorerScale: { octave: -813, fraction: 0 } },
      },
    });
    const farPosition = projectActiveCheckpointFrame({
      ...input,
      frame: {
        ...input.frame,
        camera: {
          ...input.frame.camera,
          position: offset(DEEP_ORIGIN, ['65', '0', '0'], -800),
        },
      },
    });

    expect(mismatch).toMatchObject({ supported: false, reason: 'checkpoint-mismatch' });
    expect(tooDeep).toMatchObject({ supported: false, reason: 'scale-below-checkpoint' });
    expect(farPosition).toMatchObject({
      supported: false,
      reason: 'local-coordinate-out-of-range',
    });
  });
});
