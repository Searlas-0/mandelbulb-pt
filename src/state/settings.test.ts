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
      power: 12.6,
      maxIterations: 12.6,
      bailout: Number.NaN,
      hitEpsilon: 0,
      marchSafety: 1.5,
      maxSteps: 1_000,
      maxBounces: -2,
      viewLightIntensity: 100,
      creviceStrength: -1,
      environmentIntensity: Number.POSITIVE_INFINITY,
    });

    expect(settings.power).toBe(13);
    expect(settings.maxIterations).toBe(13);
    expect(settings.bailout).toBe(DEFAULT_SETTINGS.bailout);
    expect(settings.hitEpsilon).toBe(0.00001);
    expect(settings.marchSafety).toBe(1);
    expect(settings.maxSteps).toBe(512);
    expect(settings.maxBounces).toBe(1);
    expect(settings.viewLightIntensity).toBe(10);
    expect(settings.creviceStrength).toBe(0);
    expect(settings.environmentIntensity).toBe(DEFAULT_SETTINGS.environmentIntensity);
  });

  it('normalizes short hex colors and rejects malformed colors', () => {
    expect(normalizeHexColor('#AbC', '#000000')).toBe('#aabbcc');
    expect(normalizeHexColor('not-a-color', '#123456')).toBe('#123456');

    const settings = clampSettings({
      palette: ['#abc', 'invalid', '#ABCDEF'],
    });
    expect(settings.palette).toEqual(['#aabbcc', DEFAULT_SETTINGS.palette[1], '#abcdef']);
  });

  it('classifies presentation, radiance, and geometry invalidation independently', () => {
    const exposure = clampSettings({ exposure: 2 }, DEFAULT_SETTINGS);
    const lighting = clampSettings({ viewLightIntensity: 3 }, DEFAULT_SETTINGS);
    const bounces = clampSettings({ maxBounces: 3 }, DEFAULT_SETTINGS);
    const power = clampSettings({ power: 9 }, DEFAULT_SETTINGS);
    const palette = clampSettings(
      { palette: ['#000000', '#111111', '#222222'] },
      DEFAULT_SETTINGS,
    );

    expect(classifySettingsChange(DEFAULT_SETTINGS, DEFAULT_SETTINGS)).toBe('none');
    expect(classifySettingsChange(DEFAULT_SETTINGS, exposure)).toBe('presentation');
    expect(classifySettingsChange(DEFAULT_SETTINGS, lighting)).toBe('radiance');
    expect(classifySettingsChange(DEFAULT_SETTINGS, bounces)).toBe('radiance');
    expect(classifySettingsChange(DEFAULT_SETTINGS, power)).toBe('geometry');
    expect(classifySettingsChange(DEFAULT_SETTINGS, palette)).toBe('radiance');
    expect(getChangedSettingKeys(DEFAULT_SETTINGS, exposure)).toEqual(['exposure']);
  });

  it('uses the diffuse view-light defaults', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      viewLightIntensity: 1.35,
      creviceStrength: 0.14,
      environmentIntensity: 0.75,
      roughness: 0.76,
      specularF0: 0.04,
      domeAngularRadius: 78,
      exposure: 0.38,
      maxBounces: 5,
    });
  });
});
