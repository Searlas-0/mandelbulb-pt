import {
  cameraStatesEqual,
  cloneCamera,
  sanitizeCameraState,
} from '../camera/math';
import { cloneApplicationState, createStateFromPreset } from './presets';
import {
  clampSettings,
  classifySettingsChange,
  cloneSettings,
  settingsEqual,
} from './settings';
import type { InvalidationKind } from './settings';
import type {
  ApplicationState,
  CameraState,
  PresetId,
  RenderSettings,
} from './types';

export type ApplicationStateChangeSource = 'settings' | 'camera' | 'preset';

export interface ApplicationStateChange {
  state: ApplicationState;
  previous: ApplicationState;
  source: ApplicationStateChangeSource;
  invalidation: InvalidationKind;
}

export type ApplicationStateListener = (change: ApplicationStateChange) => void;

export class ApplicationStateStore {
  private current: ApplicationState;
  private readonly listeners = new Set<ApplicationStateListener>();

  constructor(initialState: ApplicationState = createStateFromPreset()) {
    this.current = cloneApplicationState(initialState);
  }

  get state(): ApplicationState {
    return cloneApplicationState(this.current);
  }

  subscribe(listener: ApplicationStateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  patchSettings(patch: Partial<RenderSettings>): InvalidationKind {
    const nextSettings = clampSettings(patch, this.current.settings);

    if (settingsEqual(this.current.settings, nextSettings)) {
      return 'none';
    }

    const previous = cloneApplicationState(this.current);
    const invalidation = classifySettingsChange(this.current.settings, nextSettings);
    this.current = {
      settings: nextSettings,
      camera: cloneCamera(this.current.camera),
      activePreset: null,
    };
    this.emit(previous, 'settings', invalidation);
    return invalidation;
  }

  setCamera(camera: CameraState): boolean {
    const nextCamera = sanitizeCameraState(camera, this.current.camera);

    if (cameraStatesEqual(this.current.camera, nextCamera)) {
      return false;
    }

    const previous = cloneApplicationState(this.current);
    this.current = {
      settings: cloneSettings(this.current.settings),
      camera: nextCamera,
      activePreset: null,
    };
    this.emit(previous, 'camera', 'accumulation');
    return true;
  }

  selectPreset(presetId: PresetId): void {
    const previous = cloneApplicationState(this.current);
    this.current = createStateFromPreset(presetId);
    this.emit(previous, 'preset', 'accumulation');
  }

  applyPreset(presetId: PresetId): void {
    this.selectPreset(presetId);
  }

  private emit(
    previous: ApplicationState,
    source: ApplicationStateChangeSource,
    invalidation: InvalidationKind,
  ): void {
    const change: ApplicationStateChange = {
      state: cloneApplicationState(this.current),
      previous,
      source,
      invalidation,
    };

    for (const listener of this.listeners) {
      listener(change);
    }
  }
}
