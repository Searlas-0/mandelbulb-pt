export type Vec3 = [number, number, number];

export type Palette = [string, string, string];

export type RendererMode = 'flight' | 'converging';

/** User-visible progression from interactive motion to final path convergence. */
export type RenderStage =
  | 'navigating'
  | 'idle-confirming'
  | 'geometry-refining'
  | 'transport-refining';

export type SceneKind = 'mandelbulb' | 'mandelbrot-landscape';

export type WheelScaleBehavior = 'shrink-explorer' | 'magnify-focus';

export type LightingMode = 'geological-studio' | 'cave-headlamp';

export type LabView =
  | 'beauty'
  | 'raw'
  | 'albedo'
  | 'normal'
  | 'depth'
  | 'distance'
  | 'iterations'
  | 'classification'
  | 'march-steps'
  | 'direct'
  | 'diffuse'
  | 'specular'
  | 'variance'
  | 'precision';

export type CompositionGuide = 'none' | 'center' | 'thirds' | 'golden-ratio';

/** JSON-safe exact binary value: coefficient * 2^exponent2. */
export interface DyadicJSON {
  coefficient: string;
  exponent2: number;
}

/** Base-two scale kept split so hundreds of octaves never underflow on the host. */
export interface BinaryScale {
  octave: number;
  fraction: number;
}

export interface LandscapeChart {
  focusReal: DyadicJSON;
  focusImaginary: DyadicJSON;
  focusWorld: Vec3;
  coordinateScale: BinaryScale;
  qNear: number;
  qFar: number;
  heightAmplitude: number;
}

export interface SceneState {
  kind: SceneKind;
  wheelBehavior: WheelScaleBehavior;
  /** Physical explorer/collision scale. It does not change pose or FOV. */
  explorerScale: BinaryScale;
  /** Fractal coordinate scale about the focus point. */
  focusScale: BinaryScale;
  lightingMode: LightingMode;
  labView: LabView;
  denoiserEnabled: boolean;
  compositionGuide: CompositionGuide;
  landscape: LandscapeChart;
}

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
  roughness: number;
  specularF0: number;
  domeAngularRadius: number;
  denoiseStrength: number;
  aperture: number;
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
  /** Absolute world units travelled per second before proximity braking. */
  movementRate: number;
}

export interface PresetDefinition {
  id: PresetId;
  name: string;
  description: string;
  settings: RenderSettings;
  camera: CameraState;
  scene: SceneState;
}

export interface ApplicationState {
  settings: RenderSettings;
  camera: CameraState;
  scene: SceneState;
  activePreset: PresetId | null;
}

export interface Telemetry {
  mode: RendererMode;
  /**
   * Gradual render pipeline stage. Optional until every renderer entry point
   * supplies stage-aware telemetry; `mode` remains the compatibility signal.
   */
  renderStage?: RenderStage;
  completedFrameMs: number;
  fps: number;
  renderWidth: number;
  renderHeight: number;
  renderScale: number;
  minimumSamples: number;
  geometryStatus: 'preview' | 'building' | 'full';
  precisionTier:
    | 'f32'
    | 'double-single'
    | 'triple-single'
    | 'landscape-reference'
    | 'limit'
    | 'deep-unavailable';
  effectiveEpsilon: number;
  pixelWorldSize: number;
  magnification: number;
  sceneKind: SceneKind;
  labView: LabView;
  explorerOctaves: number;
  pathCountHigh: number;
}
