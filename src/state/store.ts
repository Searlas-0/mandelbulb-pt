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
import { cloneScene, sanitizeScene, sceneStatesEqual } from './scene';
import type {
  ApplicationState,
  CameraState,
  PresetId,
  RenderSettings,
  SceneState,
} from './types';

export type ApplicationStateChangeSource = 'settings' | 'camera' | 'scene' | 'preset';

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
      scene: cloneScene(this.current.scene),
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
    const poseChanged =
      this.current.camera.yawDegrees !== nextCamera.yawDegrees
      || this.current.camera.pitchDegrees !== nextCamera.pitchDegrees
      || this.current.camera.log2Distance !== nextCamera.log2Distance
      || this.current.camera.pivot.some(
        (component, index) => component !== nextCamera.pivot[index],
      );
    this.current = {
      settings: cloneSettings(this.current.settings),
      camera: nextCamera,
      scene: cloneScene(this.current.scene),
      activePreset: null,
    };
    this.emit(previous, 'camera', poseChanged ? 'geometry' : 'none');
    return true;
  }

  patchScene(patch: Partial<SceneState>): InvalidationKind {
    const nextScene = sanitizeScene({
      ...this.current.scene,
      ...patch,
      landscape: patch.landscape
        ? { ...this.current.scene.landscape, ...patch.landscape }
        : this.current.scene.landscape,
    }, this.current.scene);
    if (sceneStatesEqual(this.current.scene, nextScene)) {
      return 'none';
    }
    const previous = cloneApplicationState(this.current);
    const structuralChange =
      this.current.scene.kind !== nextScene.kind
      || JSON.stringify(this.current.scene.focusScale) !== JSON.stringify(nextScene.focusScale)
      || JSON.stringify(this.current.scene.landscape) !== JSON.stringify(nextScene.landscape);
    const radianceChange =
      this.current.scene.lightingMode !== nextScene.lightingMode;
    const invalidation: InvalidationKind = structuralChange
      ? 'geometry'
      : radianceChange
        ? 'radiance'
        : 'presentation';
    this.current = {
      settings: cloneSettings(this.current.settings),
      camera: cloneCamera(this.current.camera),
      scene: nextScene,
      activePreset: null,
    };
    this.emit(previous, 'scene', invalidation);
    return invalidation;
  }

  selectPreset(presetId: PresetId): void {
    const previous = cloneApplicationState(this.current);
    this.current = createStateFromPreset(presetId);
    this.emit(previous, 'preset', 'geometry');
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
