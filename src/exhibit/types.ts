import type { CameraState, Vec3 } from '../state/types';

export type Shape =
  | { kind: 'mandelbulb'; power: number }
  | { kind: 'mandelbox'; scale: number }
  | { kind: 'menger'; depth: number }
  | { kind: 'sierpinski'; depth: number }
  | { kind: 'sphere' };
export type SceneId = Shape['kind'];
export type ColourMode = 'beauty' | 'iterations' | 'march-steps';

export interface ExhibitConfig {
  shape: Shape;
  optimise: boolean;
  epsilon: number;
  iterations: number;
  marchSteps: number;
  stepFraction: number;
  bounces: number;
  roughness: number;
  exposure: number;
  lightIntensity: number;
  environmentIntensity: number;
  palette: [string, string, string];
  colourMode: ColourMode;
}

export interface ResolvedRenderPolicy {
  iterations: number;
  marchSteps: number;
  stepFraction: number;
  epsilon: number;
  automatic: boolean;
  precision: 'f32' | 'double-single' | 'triple-single' | 'limit' | 'deep-unavailable';
  precisionFloor: number;
  bounces: number;
}

export interface RenderInput {
  config: ExhibitConfig;
  camera: CameraState;
  width: number;
  height: number;
  moving: boolean;
  deep: boolean;
  projectionDistance?: number;
}

export interface SurfaceHit {
  position: Vec3;
  normal: Vec3;
  distance: number;
  epsilon: number;
}

export interface ExplorerFrame {
  /** Camera and configuration that actually produced this completed sweep. */
  source?: RenderInput;
  milliseconds: number;
  samples: number;
  complete: boolean;
  policy: ResolvedRenderPolicy;
  centre: SurfaceHit | null;
}

export type TraceEventKind = 'march' | 'refine' | 'hit' | 'shadow' | 'bounce' | 'contribution' | 'miss' | 'limit' | 'end';
export interface TraceEvent {
  kind: TraceEventKind;
  position: Vec3;
  direction: Vec3;
  radius: number;
  advance: number;
  epsilon: number;
  bounce: number;
  iterations: number;
  classification: number;
  value: Vec3;
}

export interface CapturedPath {
  pixel: number;
  sampleIndex: number;
  events: TraceEvent[];
  radiance: Vec3;
  complete: boolean;
  truncated: boolean;
}

export interface TeachingSource {
  config: ExhibitConfig;
  camera: CameraState;
  width: number;
  height: number;
  seed: number;
}

export interface CloudPoint {
  position: Vec3;
  normal: Vec3;
}

export interface ExplorerViewState {
  config: ExhibitConfig;
  frozen: boolean;
  moving: boolean;
  demo: boolean;
  deep: boolean;
  selectedControl: 1 | 2 | 3;
  status: string;
  fps: number;
  samples: number;
  policy: ResolvedRenderPolicy | null;
}

export interface TeachingViewState {
  paused: boolean;
  speed: number;
  scene: SceneId;
  samples: number;
  pixelSamples: number;
  status: string;
  event: TraceEvent | null;
  contribution: Vec3;
  average: Vec3;
}
