import { describe, expect, it } from 'vitest';
import { createOrbitCamera, getCameraPose } from '../camera/math';
import { PRESETS } from '../state/presets';
import type { RenderRequest } from './types';
import {
  createGeometrySignature,
  createPresentUniformData,
  createRadianceSignature,
  createTraceSignature,
  createTraceUniformData,
  fitRenderSize,
  MAX_RENDER_PIXELS,
  normalizeTraceSettings,
  parseHexColor,
  PRESENT_UNIFORM_SIZE,
  resolveTraceConfiguration,
  TRACE_UNIFORM_SIZE,
} from './uniforms';

function classicRequest(mode: RenderRequest['mode'] = 'converging'): RenderRequest {
  return {
    camera: PRESETS.classic.camera,
    settings: PRESETS.classic.settings,
    scene: PRESETS.classic.scene,
    mode,
    seed: 7,
  };
}

function slot(data: Float32Array | Uint32Array, index: number): number[] {
  return Array.from(data.slice(index * 4, index * 4 + 4));
}

describe('renderer uniform normalization and packing', () => {
  it('allocates the aligned presentation uniform and clamps exposure', () => {
    const buffer = createPresentUniformData(1.5);
    expect(buffer.byteLength).toBe(PRESENT_UNIFORM_SIZE);
    expect(new Float32Array(buffer)[0]).toBe(1.5);
    expect(new Float32Array(createPresentUniformData(Number.NaN))[0]).toBeCloseTo(0.05);
  });

  it('packs the camera-relative ray chart, lighting, and tiled counters', () => {
    const camera = createOrbitCamera({
      pivot: [1.00000003125, -2.0000000625, 0.25],
      yawDegrees: 0,
      pitchDegrees: 0,
      distance: 4,
    });
    const request: RenderRequest = {
      ...classicRequest(),
      camera,
      settings: {
        ...PRESETS.classic.settings,
        viewLightIntensity: 2.5,
        environmentIntensity: 0.4,
        creviceStrength: 0.3,
      },
    };
    const buffer = createTraceUniformData(request, {
      width: 800,
      height: 600,
      fullWidth: 1_600,
      fullHeight: 1_200,
      tileX: 16,
      tileY: 32,
      sampleIndex: 0x1_0000_0000 + 12,
      phase: 3,
      offlineBatch: 4,
      deepArithmeticEnabled: true,
    });
    const floats = new Float32Array(buffer);
    const uints = new Uint32Array(buffer);
    const cameraOrigin = getCameraPose(camera).position;

    expect(buffer.byteLength).toBe(TRACE_UNIFORM_SIZE);
    expect(slot(uints, 0)).toEqual([800, 600, 12, 3]);
    expect(slot(uints, 1)).toEqual([1_600, 1_200, 16, 32]);
    expect(slot(floats, 2)[3]).toBe(4);
    expect(
      (slot(floats, 2)[0] ?? 0)
      + (slot(floats, 3)[0] ?? 0)
      + (slot(floats, 20)[0] ?? 0),
    ).toBeCloseTo(
      cameraOrigin[0],
      14,
    );
    expect(
      (slot(floats, 2)[1] ?? 0)
      + (slot(floats, 3)[1] ?? 0)
      + (slot(floats, 20)[1] ?? 0),
    ).toBeCloseTo(
      cameraOrigin[1],
      14,
    );
    expect(slot(floats, 4).slice(0, 3)).toEqual([-1, 0, 0]);
    expect(slot(floats, 5).slice(0, 3)).toEqual([0, 1, 0]);
    expect(slot(floats, 6).slice(0, 3)).toEqual([0, 0, 1]);
    expect(slot(floats, 7)).toEqual([
      2.5,
      0.4000000059604645,
      0.30000001192092896,
      4,
    ]);
    expect(slot(uints, 11)).toEqual([128, 512, 5, 0]);
    expect(slot(uints, 12)).toEqual([7, 1, 4, 0]);
  });

  it('normalizes unsafe values independently of flight/converging mode', () => {
    const request = classicRequest('flight');
    const normalized = normalizeTraceSettings({
      ...request,
      settings: {
        ...request.settings,
        power: 7.6,
        maxIterations: 999,
        bailout: Number.NaN,
        hitEpsilon: -1,
        marchSafety: 4,
        maxSteps: 999,
        maxBounces: 8,
        viewLightIntensity: 20,
        creviceStrength: 2,
        environmentIntensity: -1,
        palettePhase: 2,
        fovDegrees: 10,
        exposure: 100,
      },
    });

    expect(normalized).toMatchObject({
      power: 8,
      maxIterations: 256,
      bailout: 2,
      hitEpsilon: 1e-12,
      marchSafety: 1,
      maxSteps: 512,
      maxBounces: 8,
      viewLightIntensity: 10,
      creviceStrength: 0.5,
      environmentIntensity: 0,
      palettePhase: 1,
      fovDegrees: 15,
      exposure: 16,
    });
  });

  it('keeps a deep landscape coordinate scale split into mantissa and octave', () => {
    const request: RenderRequest = {
      ...classicRequest(),
      scene: {
        ...PRESETS.classic.scene,
        kind: 'mandelbrot-landscape',
        focusScale: { octave: -640, fraction: -0.25 },
        landscape: {
          ...PRESETS.classic.scene.landscape,
          coordinateScale: { octave: -3, fraction: 0.125 },
        },
      },
    };
    const floats = new Float32Array(createTraceUniformData(request, {
      width: 800,
      height: 600,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: true,
      landscapeReferenceLength: 129,
      landscapeReferenceEnabled: true,
    }));
    const deep = slot(floats, 19);
    const expectedLog2 = request.camera.log2Distance - 640.25 - 2.875;

    expect(deep[0]).toBeCloseTo(2 ** (expectedLog2 - Math.floor(expectedLog2)), 6);
    expect(deep[1]).toBe(Math.floor(expectedLog2));
    expect(deep.slice(2)).toEqual([129, 1]);
  });

  it('packs an exact settled view exponent independently of the live camera proxy', () => {
    const request: RenderRequest = {
      ...classicRequest(),
      camera: { ...PRESETS.classic.camera, log2Distance: -40 },
      exactViewScale: { octave: -700, fraction: 0.25 },
      scene: {
        ...PRESETS.classic.scene,
        kind: 'mandelbrot-landscape',
        focusScale: { octave: -2, fraction: 0 },
        landscape: {
          ...PRESETS.classic.scene.landscape,
          coordinateScale: { octave: -3, fraction: -0.125 },
        },
      },
    };
    const floats = new Float32Array(createTraceUniformData(request, {
      width: 800,
      height: 600,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: true,
      landscapeReferenceLength: 65,
      landscapeReferenceEnabled: true,
    }));
    const deep = slot(floats, 19);
    const expectedLog2 = -700 + 0.25 - 2 - 3 - 0.125;

    expect(deep[0]).toBeCloseTo(2 ** (expectedLog2 - Math.floor(expectedLog2)), 6);
    expect(deep[1]).toBe(Math.floor(expectedLog2));
  });

  it('uses cheap flight limits and grows settled geometry quality near surfaces', () => {
    const flight = resolveTraceConfiguration(classicRequest('flight'), {
      width: 1_920,
      height: 1_080,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: true,
    });
    const closeRequest: RenderRequest = {
      ...classicRequest('converging'),
      camera: createOrbitCamera({
        pivot: [1, 0, 0],
        yawDegrees: 0,
        pitchDegrees: 0,
        distance: 1e-8,
      }),
    };
    const settled = resolveTraceConfiguration(closeRequest, {
      width: 2_560,
      height: 1_440,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: true,
    });
    const fixedFovClose = resolveTraceConfiguration({
      ...classicRequest('converging'),
      surfaceDistanceHint: 1e-8,
    }, {
      width: 2_560,
      height: 1_440,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: true,
    });
    const physicalDollyClose = resolveTraceConfiguration({
      ...classicRequest('converging'),
      surfaceDistanceHint: 1e-8,
      projectionDistanceHint: 1e-8,
    }, {
      width: 2_560,
      height: 1_440,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: true,
    });
    const directBaseline = resolveTraceConfiguration({
      ...classicRequest('converging'),
      projectionDistanceHint: 1e-10,
    }, {
      width: 2_560,
      height: 1_440,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: false,
      forceF32Geometry: true,
    });
    const unlocked = resolveTraceConfiguration(closeRequest, {
      width: 2_560,
      height: 1_440,
      sampleIndex: 0,
      phase: 0,
    });
    const unlockedUniforms = new Uint32Array(
      createTraceUniformData(closeRequest, {
        width: 2_560,
        height: 1_440,
        sampleIndex: 0,
        phase: 0,
      }),
    );
    const uniforms = new Uint32Array(
      createTraceUniformData(closeRequest, {
        width: 2_560,
        height: 1_440,
        sampleIndex: 0,
        phase: 0,
        deepArithmeticEnabled: true,
      }),
    );

    expect(flight.effectiveIterations).toBeLessThanOrEqual(64);
    expect(flight.effectiveSteps).toBeLessThanOrEqual(128);
    expect(flight.effectiveBounces).toBe(1);
    expect(settled.effectiveIterations).toBeGreaterThan(
      closeRequest.settings.maxIterations,
    );
    expect(settled.effectiveSteps).toBe(512);
    expect(settled.precision.tier).toBe('double-single');
    expect(fixedFovClose.precision.tier).toBe('f32');
    expect(physicalDollyClose.precision.tier).toBe('double-single');
    expect(directBaseline.precision.tier).toBe('f32');
    expect(physicalDollyClose.precision.precisionFloorLocal).toBeCloseTo(
      physicalDollyClose.precision.precisionFloorWorld / 3.4,
      18,
    );
    expect(fixedFovClose.precision.pixelWorldSize).toBeGreaterThan(
      settled.precision.pixelWorldSize,
    );
    expect(fixedFovClose.effectiveIterations).toBeGreaterThan(
      classicRequest().settings.maxIterations,
    );
    expect(slot(uniforms, 12)[3]).toBe(1);
    expect(unlocked.precision.tier).toBe('deep-unavailable');
    expect(slot(unlockedUniforms, 12)[3]).toBe(0);
  });
});

describe('renderer invalidation signatures', () => {
  it('keeps presentation-only exposure out of all trace signatures', () => {
    const request = classicRequest();
    const changed: RenderRequest = {
      ...request,
      settings: { ...request.settings, exposure: 3 },
    };

    expect(createGeometrySignature(changed)).toBe(createGeometrySignature(request));
    expect(createRadianceSignature(changed)).toBe(createRadianceSignature(request));
    expect(createTraceSignature(changed)).toBe(createTraceSignature(request));
  });

  it('preserves raw accumulation across Lab and denoiser presentation changes', () => {
    const request = classicRequest();
    const changed: RenderRequest = {
      ...request,
      settings: { ...request.settings, denoiseStrength: 0.95 },
      scene: {
        ...request.scene,
        labView: 'normal',
        denoiserEnabled: !request.scene.denoiserEnabled,
      },
    };

    expect(createGeometrySignature(changed)).toBe(createGeometrySignature(request));
    expect(createRadianceSignature(changed)).toBe(createRadianceSignature(request));
    expect(createTraceSignature(changed)).toBe(createTraceSignature(request));
  });

  it('separates geometry changes from radiance changes', () => {
    const request = classicRequest();
    const geometry: RenderRequest = {
      ...request,
      settings: { ...request.settings, power: 9 },
    };
    const radiance: RenderRequest = {
      ...request,
      settings: { ...request.settings, viewLightIntensity: 3 },
    };
    const moved: RenderRequest = {
      ...request,
      camera: { ...request.camera, log2Distance: request.camera.log2Distance - 1 },
    };
    const approached: RenderRequest = { ...request, surfaceDistanceHint: 0.01 };
    const projectedDepth: RenderRequest = { ...request, projectionDistanceHint: 0.01 };
    const projected: RenderRequest = {
      ...request,
      exactViewScale: { octave: -80, fraction: 0.125 },
    };

    expect(createGeometrySignature(geometry)).not.toBe(createGeometrySignature(request));
    expect(createRadianceSignature(geometry)).toBe(createRadianceSignature(request));
    expect(createGeometrySignature(radiance)).toBe(createGeometrySignature(request));
    expect(createRadianceSignature(radiance)).not.toBe(createRadianceSignature(request));
    expect(createGeometrySignature(moved)).not.toBe(createGeometrySignature(request));
    expect(createGeometrySignature(approached)).not.toBe(createGeometrySignature(request));
    expect(createGeometrySignature(projectedDepth)).not.toBe(createGeometrySignature(request));
    expect(createGeometrySignature(projected)).not.toBe(createGeometrySignature(request));
  });

  it('treats palette, bounce, and deterministic seed changes as radiance', () => {
    const request = classicRequest();
    const changes: RenderRequest[] = [
      { ...request, settings: { ...request.settings, maxBounces: 3 } },
      {
        ...request,
        settings: {
          ...request.settings,
          palette: ['#000000', '#ffffff', '#ff0000'],
        },
      },
      { ...request, seed: 8 },
    ];

    for (const changed of changes) {
      expect(createGeometrySignature(changed)).toBe(createGeometrySignature(request));
      expect(createRadianceSignature(changed)).not.toBe(createRadianceSignature(request));
    }
  });
});

describe('renderer helpers', () => {
  it('preserves aspect ratio while enforcing the 2560 by 1440 budget', () => {
    expect(fitRenderSize(1_920, 1_080)).toEqual([1_920, 1_080]);
    expect(fitRenderSize(3_840, 2_160)).toEqual([2_560, 1_440]);
    const [width, height] = fitRenderSize(5_000, 3_000);
    expect(width * height).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
    expect(width / height).toBeCloseTo(5 / 3, 2);
    expect(fitRenderSize(10, 10, Number.NaN)).toEqual([10, 10]);
    expect(fitRenderSize(10, 10, -1)).toEqual([1, 1]);
  });

  it('converts six-digit palette colors to normalized RGB', () => {
    expect(parseHexColor('#ff8040')).toEqual([1, 128 / 255, 64 / 255]);
    expect(parseHexColor('invalid')).toEqual([0.5, 0.5, 0.5]);
  });
});
