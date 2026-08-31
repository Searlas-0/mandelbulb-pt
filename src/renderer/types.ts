import type {
  BinaryScale,
  CameraState,
  RenderSettings,
  RendererMode,
  SceneState,
  Vec3,
} from '../state/types';
import type { PrecisionTier } from './precision';
import type {
  DeepResolutionLockToken,
  DeepResolutionReason,
  DeepResolutionStatus,
} from './deep-resolution';

export type { RendererMode, Vec3 } from '../state/types';

export type RendererCamera = Readonly<CameraState>;

/** Optional direct view basis for exact-camera playback, including cinematic roll. */
export interface RendererCameraBasis {
  readonly forward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
}

/**
 * Structural renderer boundary. The application RenderSettings object can be
 * passed directly without coupling the GPU layer to the state store.
 */
export type RendererSettings = Readonly<RenderSettings>;
export type RendererScene = Readonly<SceneState>;

export interface RenderRequest {
  readonly camera: RendererCamera;
  /** Overrides the orientation derived from the roll-free legacy orbit camera. */
  readonly viewBasis?: RendererCameraBasis;
  readonly settings: RendererSettings;
  readonly scene: RendererScene;
  readonly mode: RendererMode;
  /** Optional deterministic salt for repeatable captures. */
  readonly seed?: number;
  /** Conservative nearest-visible-surface distance used only for geometry LOD. */
  readonly surfaceDistanceHint?: number;
  /** Center-visible depth used to estimate the projected world size of one pixel. */
  readonly projectionDistanceHint?: number;
  /**
   * Exact camera-scale projection for settled deep-coordinate work. The live
   * camera remains a bounded number-based proxy; landscape perturbation can
   * use this split scale after a stationary checkpoint has been committed.
   */
  readonly exactViewScale?: BinaryScale;
  /** Explicit committed authorization for deep arithmetic/reference use. */
  readonly deepResolutionLock?: DeepResolutionLockToken | null;
}

export interface RenderFrameResult {
  readonly submitted: boolean;
  readonly mode: RendererMode;
  readonly phase: number;
  /** Number of complete four-phase samples accumulated at every pixel. */
  readonly samples: number;
  readonly width: number;
  readonly height: number;
  readonly gpuLatencyMs: number;
  readonly geometryStatus: GeometryStatus;
  readonly precisionTier: PrecisionTier;
  readonly effectiveEpsilon: number;
  readonly pixelWorldSize: number;
  readonly magnification: number;
  readonly sceneKind: SceneState['kind'];
  readonly labView: SceneState['labView'];
  readonly pathCountHigh: number;
  readonly deepResolutionStatus: DeepResolutionStatus;
  readonly deepResolutionReason: DeepResolutionReason;
  readonly deepResolutionRevision: number | null;
  readonly reason?: 'busy';
}

export type GeometryStatus = 'preview' | 'building' | 'full';

export interface RendererTelemetry {
  readonly mode: RendererMode;
  readonly width: number;
  readonly height: number;
  readonly phase: number;
  readonly samples: number;
  readonly gpuLatencyMs: number;
  readonly busy: boolean;
  readonly geometryStatus: GeometryStatus;
  readonly precisionTier: PrecisionTier;
  readonly effectiveEpsilon: number;
  readonly pixelWorldSize: number;
  readonly magnification: number;
  readonly deepPrecisionAvailable: boolean;
  readonly sceneKind: SceneState['kind'];
  readonly labView: SceneState['labView'];
  readonly pathCountHigh: number;
  readonly deepResolutionStatus: DeepResolutionStatus;
  readonly deepResolutionReason: DeepResolutionReason;
  readonly deepResolutionRevision: number | null;
}

export type RendererStatus =
  | { readonly type: 'ready'; readonly recovered: boolean }
  | { readonly type: 'device-lost'; readonly message: string }
  | { readonly type: 'recovering' }
  | { readonly type: 'recovered' }
  | { readonly type: 'error'; readonly error: Error };

export interface RendererOptions {
  readonly powerPreference?: GPUPowerPreference;
  readonly onStatus?: (status: RendererStatus) => void;
}

export interface CaptureOptions {
  /** Overrides the exposure used by the most recently rendered frame. */
  readonly exposure?: number;
  readonly type?: 'image/png';
}

export interface SurfacePick {
  /** World-space distance along this camera ray. */
  readonly distance: number;
  readonly normal: Vec3;
  readonly rayDirection: Vec3;
  /** World-space acceptance epsilon used for this primary hit. */
  readonly surfaceEpsilon: number;
}

export interface VisibleSurfaceProbe {
  /** Hit along the center ray, retained for dolly targeting and projected footprint. */
  readonly center: SurfacePick | null;
  /** Closest hit in the small center-weighted navigation stencil. */
  readonly nearest: SurfacePick | null;
}

export interface PixelInspection {
  readonly pixel: readonly [number, number];
  readonly hit: boolean;
  readonly distance: number;
  readonly normal: Vec3;
  readonly distanceEstimate: number;
  readonly orbitIterations: number;
  readonly classification: number;
  readonly marchSteps: number;
  readonly rawRadiance: Vec3;
  readonly samples: number;
  readonly variance: number;
  readonly direct: number;
  readonly diffuse: number;
  readonly specular: number;
  readonly maxBounces: number;
}

export interface TiledFrameProgress {
  readonly tileIndex: number;
  readonly tileCount: number;
  readonly completedSamples: number;
  readonly totalSamples: number;
}

export interface TiledFrameAdaptiveConvergenceOptions {
  /** Never accept a standard-error stop below this floor. Default 64 spp. */
  readonly minimumSamplesPerPixel?: number;
  /** Absolute luminance standard error; `null` disables error stopping. Default 0.01. */
  readonly standardErrorThreshold?: number | null;
  /** Hard stochastic-work ceiling. Default and absolute limit 4096 spp. */
  readonly maximumSamplesPerPixel?: number;
  /** Whole-frame sampling budget. Default and absolute limit 120,000 ms. */
  readonly maxFrameTimeMs?: number;
}

export type TiledFrameStopReason =
  | 'fixed-samples'
  | 'standard-error'
  | 'maximum-samples'
  | 'time-budget';

export interface TiledFrameQualityMetadata {
  /** Conservative minimum sample count achieved by every tile in the frame. */
  readonly achievedSamples: number;
  /** Pixel-weighted mean luminance sample variance. */
  readonly variance: number;
  /** RMS standard error of the per-pixel mean luminance estimates. */
  readonly standardError: number;
  readonly stopReason: TiledFrameStopReason;
  readonly elapsedMs: number;
  /** True only when the requested statistical threshold was measured. */
  readonly converged: boolean;
  readonly minimumSamplesPerPixel: number;
  readonly maximumSamplesPerPixel: number;
  readonly standardErrorThreshold: number | null;
}

/** An ImageData subtype, so existing image/encoder consumers remain compatible. */
export interface TiledFrameImage extends ImageData {
  readonly quality: TiledFrameQualityMetadata;
}

export interface TiledFrameOptions {
  readonly width: number;
  readonly height: number;
  /** Fixed target, or the requested floor when adaptive convergence is enabled. */
  readonly samplesPerPixel: number;
  readonly maxIterations: number;
  readonly maxSteps: number;
  readonly maxBounces: number;
  /** Opt-in preserves the fixed-sample behavior of existing callers. */
  readonly adaptiveConvergence?: boolean | TiledFrameAdaptiveConvergenceOptions;
  readonly tileSize?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: TiledFrameProgress) => void;
}

export class RendererUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RendererUnavailableError';
  }
}

export class RendererAllocationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RendererAllocationError';
  }
}

export class ShaderCompilationError extends Error {
  public readonly diagnostics: readonly GPUCompilationMessage[];

  public constructor(label: string, diagnostics: readonly GPUCompilationMessage[]) {
    const summary = diagnostics
      .map((diagnostic) => `${diagnostic.lineNum}:${diagnostic.linePos} ${diagnostic.message}`)
      .join('\n');
    super(`${label} failed to compile${summary ? `:\n${summary}` : '.'}`);
    this.name = 'ShaderCompilationError';
    this.diagnostics = diagnostics;
  }
}
