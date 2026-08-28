import { describe, expect, it } from 'vitest';
import {
  FLIGHT_RENDER_SCALES,
  MAX_SETTLED_PIXELS,
  computeRenderResolution,
  nearestFlightRenderScale,
  stepFlightRenderScale,
} from './resolution';

describe('render resolution policy', () => {
  it('caps settled allocation at 2560 by 1440 while preserving aspect ratio', () => {
    const resolution = computeRenderResolution({
      cssWidth: 3840,
      cssHeight: 2160,
      devicePixelRatio: 1,
      mode: 'converging',
    });

    expect(resolution).toMatchObject({
      width: 2560,
      height: 1440,
      displayWidth: 3840,
      displayHeight: 2160,
      renderScale: 2 / 3,
    });
    expect(resolution.width * resolution.height).toBeLessThanOrEqual(MAX_SETTLED_PIXELS);
  });

  it.each(FLIGHT_RENDER_SCALES)('applies the %s flight tier after the pixel cap', (flightScale) => {
    const settled = computeRenderResolution({
      cssWidth: 1920,
      cssHeight: 1080,
      devicePixelRatio: 2,
      mode: 'converging',
    });
    const flight = computeRenderResolution({
      cssWidth: 1920,
      cssHeight: 1080,
      devicePixelRatio: 2,
      mode: 'flight',
      flightScale,
    });

    expect(flight.width).toBe(Math.floor(settled.width * flightScale));
    expect(flight.height).toBe(Math.floor(settled.height * flightScale));
  });

  it('selects and steps only among supported flight tiers', () => {
    expect(FLIGHT_RENDER_SCALES).toEqual([1 / 3, 0.5, 0.75, 1]);
    expect(nearestFlightRenderScale(0.44)).toBe(0.5);
    expect(nearestFlightRenderScale(0.7)).toBe(0.75);
    expect(stepFlightRenderScale(1 / 3, 'down')).toBe(1 / 3);
    expect(stepFlightRenderScale(0.5, 'up')).toBe(0.75);
    expect(stepFlightRenderScale(1, 'up')).toBe(1);
  });

  it('sanitizes invalid viewport inputs', () => {
    expect(
      computeRenderResolution({
        cssWidth: Number.NaN,
        cssHeight: 0,
        devicePixelRatio: Number.POSITIVE_INFINITY,
        mode: 'converging',
      }),
    ).toMatchObject({ width: 1, height: 1, displayWidth: 1, displayHeight: 1 });
  });
});
