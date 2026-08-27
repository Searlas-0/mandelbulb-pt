export type Vec3 = [number, number, number];

export type Palette = [string, string, string];

export type RendererMode = 'flight' | 'converging';

export type PresetId = 'classic' | 'ember' | 'abyss';

export interface RenderSettings {
  power: number;
  maxIterations: number;
  bailout: number;
  hitEpsilon: number;
  marchSafety: number;
  maxSteps: number;
  maxBounces: number;
  maxSamples: number;
  sunAzimuth: number;
  sunElevation: number;
  sunAngularRadius: number;
  sunIntensity: number;
  skyIntensity: number;
  palette: Palette;
  palettePhase: number;
  fovDegrees: number;
  aperture: number;
  focalDistance: number;
  exposure: number;
}

export interface CameraState {
  position: Vec3;
  target: Vec3;
  moveSpeed: number;
}

export interface PresetDefinition {
  id: PresetId;
  name: string;
  description: string;
  settings: RenderSettings;
  camera: CameraState;
}

export interface ApplicationState {
  settings: RenderSettings;
  camera: CameraState;
  activePreset: PresetId | null;
}

export interface Telemetry {
  mode: RendererMode;
  completedFrameMs: number;
  fps: number;
  renderWidth: number;
  renderHeight: number;
  renderScale: number;
  minimumSamples: number;
}
