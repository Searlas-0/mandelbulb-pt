import { describe, expect, it } from 'vitest';
import {
  classifySettingsChange,
  clampSettings,
  DEFAULT_SETTINGS,
  getChangedSettingKeys,
  normalizeHexColor,
} from './settings';

describe('render settings', () => {
  it('clamps unsafe and non-finite values to supported limits', () => {
    const settings = clampSettings({
      power: 100,
      maxIterations: 12.6,
      bailout: Number.NaN,
      hitEpsilon: 0,
      marchSafety: 1.5,
      maxSteps: 1_000,
      maxBounces: -2,
      maxSamples: 12.4,
      sunElevation: 120,
      aperture: -1,
    });

    expect(settings.power).toBe(16);
    expect(settings.maxIterations).toBe(13);
    expect(settings.bailout).toBe(DEFAULT_SETTINGS.bailout);
    expect(settings.hitEpsilon).toBe(0.00001);
    expect(settings.marchSafety).toBe(1);
    expect(settings.maxSteps).toBe(192);
    expect(settings.maxBounces).toBe(1);
    expect(settings.maxSamples).toBe(12);
    expect(settings.sunElevation).toBe(89);
    expect(settings.aperture).toBe(0);
  });

  it('normalizes short hex colors and rejects malformed colors', () => {
    expect(normalizeHexColor('#AbC', '#000000')).toBe('#aabbcc');
    expect(normalizeHexColor('not-a-color', '#123456')).toBe('#123456');

    const settings = clampSettings({
      palette: ['#abc', 'invalid', '#ABCDEF'],
    });
    expect(settings.palette).toEqual(['#aabbcc', DEFAULT_SETTINGS.palette[1], '#abcdef']);
  });

  it('uses a reset matrix that leaves display and scheduling changes intact', () => {
    const exposure = clampSettings({ exposure: 2 }, DEFAULT_SETTINGS);
    const maxSamples = clampSettings({ maxSamples: 32 }, DEFAULT_SETTINGS);
    const power = clampSettings({ power: 9 }, DEFAULT_SETTINGS);
    const palette = clampSettings(
      { palette: ['#000000', '#111111', '#222222'] },
      DEFAULT_SETTINGS,
    );

    expect(classifySettingsChange(DEFAULT_SETTINGS, DEFAULT_SETTINGS)).toBe('none');
    expect(classifySettingsChange(DEFAULT_SETTINGS, exposure)).toBe('presentation');
    expect(classifySettingsChange(DEFAULT_SETTINGS, maxSamples)).toBe('schedule');
    expect(classifySettingsChange(DEFAULT_SETTINGS, power)).toBe('accumulation');
    expect(classifySettingsChange(DEFAULT_SETTINGS, palette)).toBe('accumulation');
    expect(getChangedSettingKeys(DEFAULT_SETTINGS, exposure)).toEqual(['exposure']);
  });
});
