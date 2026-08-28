import { describe, expect, it, vi } from 'vitest';
import { getCameraOrbit } from '../camera/math';
import { PRESET_LIST, PRESETS, createStateFromPreset } from './presets';
import { ApplicationStateStore } from './store';

describe('presets', () => {
  it('provides three complete preset definitions', () => {
    expect(PRESET_LIST.map((preset) => preset.id)).toEqual(['classic', 'ember', 'abyss']);
    expect(PRESETS.classic.settings).toMatchObject({
      power: 8,
      maxIterations: 36,
      bailout: 4,
      palettePhase: 0.22,
      maxBounces: 5,
    });
    expect(PRESETS.ember.settings).toMatchObject({
      power: 6,
      maxIterations: 42,
      palettePhase: 0.58,
    });
    expect(PRESETS.abyss.settings).toMatchObject({
      power: 10,
      maxIterations: 48,
      bailout: 6,
      maxBounces: 6,
    });
  });

  it('encodes the specified Z-up orbit cameras', () => {
    expect(getCameraOrbit(PRESETS.classic.camera)).toMatchObject({
      yawDegrees: expect.closeTo(35, 8),
      pitchDegrees: expect.closeTo(12, 8),
      distance: expect.closeTo(3.4, 8),
    });
    expect(getCameraOrbit(PRESETS.ember.camera)).toMatchObject({
      yawDegrees: expect.closeTo(-35, 8),
      pitchDegrees: expect.closeTo(18, 8),
      distance: expect.closeTo(3.2, 8),
    });
    expect(getCameraOrbit(PRESETS.abyss.camera)).toMatchObject({
      yawDegrees: expect.closeTo(120, 8),
      pitchDegrees: expect.closeTo(-8, 8),
      distance: expect.closeTo(3.6, 8),
    });
  });

  it('returns independent state snapshots', () => {
    const state = createStateFromPreset('classic');
    state.settings.palette[0] = '#ffffff';
    state.camera.pivot[0] = 999;

    expect(PRESETS.classic.settings.palette[0]).toBe('#171a1b');
    expect(PRESETS.classic.camera.pivot[0]).not.toBe(999);
  });

  it('applies a preset atomically with one geometry invalidation', () => {
    const store = new ApplicationStateStore(createStateFromPreset('classic'));
    const listener = vi.fn();
    store.subscribe(listener);

    store.patchSettings({ power: 12 });
    listener.mockClear();
    store.selectPreset('ember');

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'preset', invalidation: 'geometry' }),
    );
    expect(store.state).toMatchObject({
      activePreset: 'ember',
      settings: { power: 6, palettePhase: 0.58 },
    });
  });

  it('classifies store updates and ignores no-op changes', () => {
    const store = new ApplicationStateStore();
    const listener = vi.fn();
    store.subscribe(listener);

    expect(store.patchSettings({ exposure: 2 })).toBe('presentation');
    expect(store.patchSettings({ exposure: 2 })).toBe('none');
    expect(store.patchSettings({ environmentIntensity: 0.8 })).toBe('radiance');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.state.activePreset).toBeNull();
  });

  it('does not discard converged light paths for explorer-only scene controls', () => {
    const store = new ApplicationStateStore();

    expect(store.patchScene({ labView: 'normal' })).toBe('presentation');
    expect(store.patchScene({ denoiserEnabled: false })).toBe('presentation');
    expect(store.patchScene({ wheelBehavior: 'magnify-focus' })).toBe('presentation');
    expect(store.patchScene({ explorerScale: { octave: -8, fraction: 0 } })).toBe(
      'presentation',
    );
    expect(store.patchScene({ lightingMode: 'cave-headlamp' })).toBe('radiance');
    expect(store.patchScene({ focusScale: { octave: -1, fraction: 0 } })).toBe(
      'geometry',
    );
  });
});
