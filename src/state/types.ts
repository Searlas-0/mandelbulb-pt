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
  viewLightIntensity: number;
  creviceStrength: number;
  environmentIntensity: number;
  palette: Palette;
  palettePhase: number;
  fovDegrees: number;
  exposure: number;
}

export interface CameraState {
  /** Point about which orbit controls rotate, expressed in rebased world space. */
  pivot: Vec3;
  /** Azimuth of the camera position around the pivot in the Z-up frame. */
  yawDegrees: number;
  /** Elevation of the camera position around the pivot in the Z-up frame. */
  pitchDegrees: number;
  /** Base-two logarithm of the camera-to-pivot distance. */
  log2Distance: number;
  /** Fraction of the current camera distance travelled per second. */
  movementRate: number;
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
  geometryStatus: 'preview' | 'building' | 'full';
  precisionTier: 'f32' | 'deep' | 'limit' | 'deep-unavailable';
  effectiveEpsilon: number;
  pixelWorldSize: number;
  magnification: number;
}
