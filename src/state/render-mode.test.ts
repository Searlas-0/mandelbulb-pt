import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './settings';
import {
  FLIGHT_HIT_EPSILON,
  RenderModeController,
  settingsForMode,
} from './render-mode';

describe('render mode policy', () => {
  it('enters flight immediately and settles after 150 ms exactly once', () => {
    let now = 1_000;
    const controller = new RenderModeController({ now: () => now });

    expect(controller.mode).toBe('converging');
    expect(controller.markInteraction()).toEqual({
      mode: 'flight',
      changed: true,
      resetAccumulation: true,
    });

    now = 1_149;
    expect(controller.update()).toEqual({
      mode: 'flight',
      changed: false,
      resetAccumulation: false,
    });

    now = 1_150;
    expect(controller.update()).toEqual({
      mode: 'converging',
      changed: true,
      resetAccumulation: true,
    });
    expect(controller.update()).toEqual({
      mode: 'converging',
      changed: false,
      resetAccumulation: false,
    });
  });

  it('extends the debounce window on repeated interaction', () => {
    const controller = new RenderModeController();
    controller.markInteraction(100);
    expect(controller.markInteraction(200).changed).toBe(false);
    expect(controller.update(349).mode).toBe('flight');
    expect(controller.update(350).mode).toBe('converging');
  });

  it('uses coarse one-bounce pinhole settings only in flight', () => {
    const flight = settingsForMode(DEFAULT_SETTINGS, 'flight');
    const converging = settingsForMode(DEFAULT_SETTINGS, 'converging');

    expect(flight.maxBounces).toBe(1);
    expect(flight.hitEpsilon).toBe(FLIGHT_HIT_EPSILON);
    expect(flight.aperture).toBe(0);
    expect(converging).toEqual(DEFAULT_SETTINGS);
    expect(flight.palette).not.toBe(DEFAULT_SETTINGS.palette);
  });
});
