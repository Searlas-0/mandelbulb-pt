import { describe, expect, it } from 'vitest';
import { PRESETS } from '../state/presets';
import type { RenderRequest } from './types';
import {
  createPresentUniformData,
  createTraceSignature,
  createTraceUniformData,
  fitRenderSize,
  normalizeTraceSettings,
  parseHexColor,
  PRESENT_UNIFORM_SIZE,
  TRACE_UNIFORM_SIZE,
} from './uniforms';

function classicRequest(mode: RenderRequest['mode'] = 'converging'): RenderRequest {
  return {
    camera: PRESETS.classic.camera,
    settings: PRESETS.classic.settings,
    mode,
    seed: 7,
  };
}

describe('renderer uniforms', () => {
  it('allocates the full aligned presentation uniform structure', () => {
    const buffer = createPresentUniformData(1.5);
    expect(buffer.byteLength).toBe(PRESENT_UNIFORM_SIZE);
    expect(new Float32Array(buffer)[0]).toBe(1.5);
  });

  it('packs the documented twelve-vec4 uniform layout', () => {
    const request: RenderRequest = {
      ...classicRequest(),
      camera: { position: [3, 0, 0], target: [0, 0, 0] },
      settings: {
        ...PRESETS.classic.settings,
        sunAzimuth: 0,
        sunElevation: 0,
      },
    };
    const buffer = createTraceUniformData(request, {
      width: 800,
      height: 600,
      sampleIndex: 12,
      phase: 3,
    });
    const floats = new Float32Array(buffer);
    const uints = new Uint32Array(buffer);

    expect(buffer.byteLength).toBe(TRACE_UNIFORM_SIZE);
    expect(Array.from(uints.slice(0, 4))).toEqual([800, 600, 12, 3]);
    expect(Array.from(floats.slice(8, 11))).toEqual([-1, 0, 0]);
    expect(Array.from(floats.slice(12, 15))).toEqual([0, 1, -0]);
    expect(Array.from(floats.slice(16, 19))).toEqual([0, 0, 1]);
    expect(Array.from(floats.slice(20, 23))).toEqual([1, 0, 0]);
  });

  it('forces safe, inexpensive optics and depth in flight mode', () => {
    const request = classicRequest('flight');
    const normalized = normalizeTraceSettings({
      ...request,
      settings: {
        ...request.settings,
        hitEpsilon: 0.00001,
        aperture: 0.2,
        maxBounces: 3,
        marchSafety: 4,
      },
    });

    expect(normalized.hitEpsilon).toBe(0.0025);
    expect(normalized.aperture).toBe(0);
    expect(normalized.maxBounces).toBe(1);
    expect(normalized.marchSafety).toBe(1);
  });

  it('does not invalidate radiance history for exposure or sample-cap changes', () => {
    const request = classicRequest();
    const signature = createTraceSignature(request);
    expect(
      createTraceSignature({
        ...request,
        settings: { ...request.settings, exposure: 3, maxSamples: 17 },
      }),
    ).toBe(signature);
    expect(
      createTraceSignature({
        ...request,
        settings: { ...request.settings, power: 9 },
      }),
    ).not.toBe(signature);
  });

  it('preserves aspect ratio while enforcing the settled pixel budget', () => {
    expect(fitRenderSize(1_920, 1_080)).toEqual([1_920, 1_080]);
    const [width, height] = fitRenderSize(3_840, 2_160);
    expect(width * height).toBeLessThanOrEqual(2_073_600);
    expect(width / height).toBeCloseTo(16 / 9, 2);
  });

  it('converts six-digit palette colors to normalized RGB', () => {
    expect(parseHexColor('#ff8040')).toEqual([1, 128 / 255, 64 / 255]);
    expect(parseHexColor('invalid')).toEqual([0.5, 0.5, 0.5]);
  });
});
