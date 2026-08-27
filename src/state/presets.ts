import { createOrbitCamera, cloneCamera } from '../camera/math';
import { cloneSettings, DEFAULT_SETTINGS } from './settings';
import type {
  ApplicationState,
  PresetDefinition,
  PresetId,
  RenderSettings,
} from './types';

function presetSettings(overrides: Partial<RenderSettings>): RenderSettings {
  return {
    ...cloneSettings(DEFAULT_SETTINGS),
    ...overrides,
    palette: [...(overrides.palette ?? DEFAULT_SETTINGS.palette)],
  };
}

export const PRESETS: Readonly<Record<PresetId, PresetDefinition>> = {
  classic: {
    id: 'classic',
    name: 'Classic',
    description: 'The canonical power-eight bulb in cool museum lighting.',
    settings: presetSettings({
      power: 8,
      maxIterations: 36,
      bailout: 4,
      palette: ['#07131e', '#2ec4b6', '#ffe6b0'],
      palettePhase: 0.25,
      sunAzimuth: 35,
      sunElevation: 50,
      sunAngularRadius: 1,
      maxBounces: 2,
      aperture: 0.008,
      focalDistance: 3.4,
    }),
    camera: createOrbitCamera({
      yawDegrees: 35,
      pitchDegrees: 12,
      distance: 3.4,
    }),
  },
  ember: {
    id: 'ember',
    name: 'Ember',
    description: 'A lower-order, warm-toned form with a broad evening sun.',
    settings: presetSettings({
      power: 6,
      maxIterations: 42,
      bailout: 4,
      palette: ['#160b10', '#ff7043', '#ffd166'],
      palettePhase: 0.58,
      sunAzimuth: -40,
      sunElevation: 28,
      sunAngularRadius: 1.8,
      maxBounces: 2,
      aperture: 0.015,
      focalDistance: 3.2,
    }),
    camera: createOrbitCamera({
      yawDegrees: -35,
      pitchDegrees: 18,
      distance: 3.2,
    }),
  },
  abyss: {
    id: 'abyss',
    name: 'Abyss',
    description: 'A tightly folded power-ten bulb under violet-cyan light.',
    settings: presetSettings({
      power: 10,
      maxIterations: 48,
      bailout: 6,
      palette: ['#040817', '#7b61ff', '#5ce1e6'],
      palettePhase: 0.1,
      sunAzimuth: 120,
      sunElevation: 38,
      sunAngularRadius: 0.7,
      maxBounces: 3,
      aperture: 0.005,
      focalDistance: 3.6,
    }),
    camera: createOrbitCamera({
      yawDegrees: 120,
      pitchDegrees: -8,
      distance: 3.6,
    }),
  },
};

export const PRESET_LIST: readonly PresetDefinition[] = [
  PRESETS.classic,
  PRESETS.ember,
  PRESETS.abyss,
];

export function createStateFromPreset(presetId: PresetId = 'classic'): ApplicationState {
  const preset = PRESETS[presetId];
  return {
    settings: cloneSettings(preset.settings),
    camera: cloneCamera(preset.camera),
    activePreset: presetId,
  };
}

/** Returns a complete replacement state so settings and camera change together. */
export function applyPreset(presetId: PresetId): ApplicationState {
  return createStateFromPreset(presetId);
}

export function cloneApplicationState(state: ApplicationState): ApplicationState {
  return {
    settings: cloneSettings(state.settings),
    camera: cloneCamera(state.camera),
    activePreset: state.activePreset,
  };
}
