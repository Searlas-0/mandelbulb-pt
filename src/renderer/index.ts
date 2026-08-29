export { WebGPURenderer } from './WebGPURenderer';
export * from './adaptive-convergence';
export * from './deep-resolution';
export {
  RendererAllocationError,
  RendererUnavailableError,
  ShaderCompilationError,
} from './types';
export type {
  CaptureOptions,
  GeometryStatus,
  RendererCamera,
  RendererCameraBasis,
  RendererMode,
  RendererOptions,
  RendererSettings,
  RendererStatus,
  RendererTelemetry,
  RenderFrameResult,
  RenderRequest,
  SurfacePick,
  TiledFrameAdaptiveConvergenceOptions,
  TiledFrameImage,
  TiledFrameOptions,
  TiledFrameProgress,
  TiledFrameQualityMetadata,
  TiledFrameStopReason,
  Vec3,
} from './types';
export {
  clamp,
  createGeometrySignature,
  createPresentUniformData,
  createRadianceSignature,
  createTraceSignature,
  createTraceUniformData,
  fitRenderSize,
  MAX_RENDER_PIXELS,
  normalizeTraceSettings,
  parseHexColor,
  PRESENT_UNIFORM_SIZE,
  resolveTraceConfiguration,
  TRACE_UNIFORM_SIZE,
} from './uniforms';
export type {
  NormalizedTraceSettings,
  ResolvedTraceConfiguration,
  TraceUniformContext,
} from './uniforms';
export {
  computePrecisionPolicy,
  minimumResolvableDistance,
  splitFloat64,
  splitVec3,
  ulpAtMagnitude,
} from './precision';
export type { PrecisionPolicy, PrecisionTier } from './precision';
export * from './precision-frontier';
