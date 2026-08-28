import { getCameraPose } from '../camera/math';
import { computePrecisionPolicy, splitVec3, type PrecisionPolicy } from './precision';
import type { RenderRequest, Vec3 } from './types';

export const TRACE_UNIFORM_SIZE = 13 * 16;
// `PresentUniforms` contains an f32 followed by a vec3f. WGSL aligns the vec3
// to 16 bytes, so the complete structure occupies two 16-byte slots.
export const PRESENT_UNIFORM_SIZE = 32;
export const MAX_RENDER_PIXELS = 2560 * 1440;

export interface TraceUniformContext {
  readonly width: number;
  readonly height: number;
  readonly sampleIndex: number;
  readonly phase: number;
  readonly fullWidth?: number;
  readonly fullHeight?: number;
  readonly tileX?: number;
  readonly tileY?: number;
  readonly offlineBatch?: number;
  readonly deepAvailable?: boolean;
}
export interface NormalizedTraceSettings {
  readonly power: number;
  readonly maxIterations: number;
  readonly bailout: number;
  readonly hitEpsilon: number;
  readonly marchSafety: number;
  readonly maxSteps: number;
  readonly maxBounces: number;
  readonly viewLightIntensity: number;
  readonly creviceStrength: number;
  readonly environmentIntensity: number;
  readonly palettePhase: number;
  readonly fovDegrees: number;
  readonly exposure: number;
}

export interface ResolvedTraceConfiguration {
  readonly normalized: NormalizedTraceSettings;
  readonly precision: PrecisionPolicy;
  readonly effectiveIterations: number;
  readonly effectiveSteps: number;
  readonly effectiveBounces: number;
}

export function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) {
    return minimum;
  }
  return Math.min(maximum, Math.max(minimum, value));
}

export function normalizeTraceSettings(request: RenderRequest): NormalizedTraceSettings {
  const { settings } = request;
  return {
    power: Math.round(clamp(settings.power, 2, 16)),
    maxIterations: Math.round(clamp(settings.maxIterations, 4, 256)),
    bailout: clamp(settings.bailout, 2, 128),
    hitEpsilon: clamp(settings.hitEpsilon, 1e-12, 0.01),
    marchSafety: clamp(settings.marchSafety, 0.5, 1),
    maxSteps: Math.round(clamp(settings.maxSteps, 32, 512)),
    maxBounces: Math.round(clamp(settings.maxBounces, 1, 3)),
    viewLightIntensity: clamp(settings.viewLightIntensity, 0, 10),
    creviceStrength: clamp(settings.creviceStrength, 0, 0.5),
    environmentIntensity: clamp(settings.environmentIntensity, 0, 10),
    palettePhase: clamp(settings.palettePhase, 0, 1),
    fovDegrees: clamp(settings.fovDegrees, 15, 100),
    exposure: clamp(settings.exposure, 0.05, 16),
  };
}

export function resolveTraceConfiguration(
  request: RenderRequest,
  context: TraceUniformContext,
): ResolvedTraceConfiguration {
  const normalized = normalizeTraceSettings(request);
  const pose = getCameraPose(request.camera);
  const fullHeight = Math.max(1, context.fullHeight ?? context.height);
  const precision = computePrecisionPolicy({
    pivot: request.camera.pivot,
    distance: pose.distance,
    fovDegrees: normalized.fovDegrees,
    renderHeight: fullHeight,
    deepAvailable: context.deepAvailable ?? false,
  });
  const detailRatio = normalized.hitEpsilon / Math.max(precision.pixelWorldSize * 0.25, 1e-30);
  const detailOctaves = Math.max(0, Math.ceil(Math.log2(Math.max(1, detailRatio))));
  const flight = request.mode === 'flight';
  const effectiveIterations = flight
    ? Math.min(normalized.maxIterations, 32)
    : Math.min(256, Math.max(normalized.maxIterations, normalized.maxIterations + 4 * detailOctaves));
  const effectiveSteps = flight
    ? Math.min(normalized.maxSteps, 96)
    : Math.min(512, Math.max(normalized.maxSteps, 384));
  const effectiveBounces = flight ? 1 : normalized.maxBounces;
  return {
    normalized,
    precision,
    effectiveIterations,
    effectiveSteps,
    effectiveBounces,
  };
}

export function createTraceUniformData(
  request: RenderRequest,
  context: TraceUniformContext,
): ArrayBuffer {
  const resolved = resolveTraceConfiguration(request, context);
  const { normalized, precision } = resolved;
  const pose = getCameraPose(request.camera);
  const splitPivot = splitVec3(request.camera.pivot);
  const palettes = request.settings.palette.map(parseHexColor) as [Vec3, Vec3, Vec3];
  const buffer = new ArrayBuffer(TRACE_UNIFORM_SIZE);
  const floats = new Float32Array(buffer);
  const uints = new Uint32Array(buffer);
  const fullWidth = Math.max(1, Math.floor(context.fullWidth ?? context.width));
  const fullHeight = Math.max(1, Math.floor(context.fullHeight ?? context.height));
  const sampleLow = context.sampleIndex >>> 0;
  const sampleHigh = Math.floor(context.sampleIndex / 0x1_0000_0000) >>> 0;
  const deep = precision.tier === 'deep' || precision.tier === 'limit';

  writeUvec4(uints, 0, context.width, context.height, sampleLow, context.phase);
  writeUvec4(uints, 1, fullWidth, fullHeight, context.tileX ?? 0, context.tileY ?? 0);
  writeVec4(floats, 2, ...splitPivot.high, pose.distance);
  writeVec4(
    floats,
    3,
    ...splitPivot.low,
    Math.tan((normalized.fovDegrees * Math.PI) / 360),
  );
  writeVec4(floats, 4, ...pose.forward, precision.precisionFloorLocal);
  writeVec4(floats, 5, ...pose.right, normalized.hitEpsilon);
  writeVec4(floats, 6, ...pose.up, normalized.marchSafety);
  writeVec4(
    floats,
    7,
    normalized.viewLightIntensity,
    normalized.environmentIntensity,
    normalized.creviceStrength,
    normalized.bailout,
  );
  writeVec4(floats, 8, ...palettes[0], normalized.power);
  writeVec4(floats, 9, ...palettes[1], normalized.palettePhase);
  writeVec4(floats, 10, ...palettes[2], 2.15);
  writeUvec4(
    uints,
    11,
    resolved.effectiveIterations,
    resolved.effectiveSteps,
    resolved.effectiveBounces,
    request.mode === 'flight' ? 1 : 0,
  );
  writeUvec4(
    uints,
    12,
    request.seed ?? 0x6d2b79f5,
    sampleHigh,
    Math.round(clamp(context.offlineBatch ?? 1, 1, 4)),
    deep ? 1 : 0,
  );

  return buffer;
}

export function createPresentUniformData(exposure: number): ArrayBuffer {
  const data = new Float32Array(PRESENT_UNIFORM_SIZE / Float32Array.BYTES_PER_ELEMENT);
  data[0] = clamp(exposure, 0.05, 16);
  return data.buffer;
}

export function createGeometrySignature(request: RenderRequest): string {
  const normalized = normalizeTraceSettings(request);
  return JSON.stringify([
    request.camera,
    normalized.power,
    normalized.maxIterations,
    normalized.bailout,
    normalized.hitEpsilon,
    normalized.marchSafety,
    normalized.maxSteps,
    normalized.fovDegrees,
  ]);
}

export function createRadianceSignature(request: RenderRequest): string {
  const normalized = normalizeTraceSettings(request);
  return JSON.stringify([
    normalized.maxBounces,
    normalized.viewLightIntensity,
    normalized.creviceStrength,
    normalized.environmentIntensity,
    request.settings.palette,
    normalized.palettePhase,
    request.seed ?? 0x6d2b79f5,
  ]);
}

export function createTraceSignature(request: RenderRequest): string {
  return `${createGeometrySignature(request)}:${createRadianceSignature(request)}`;
}

export function fitRenderSize(
  width: number,
  height: number,
  maximumPixels = MAX_RENDER_PIXELS,
): [number, number] {
  const safeWidth = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
  const safeHeight = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1));
  const safeMaximumPixels = Math.max(
    1,
    Math.floor(Number.isFinite(maximumPixels) ? maximumPixels : MAX_RENDER_PIXELS),
  );
  const pixelCount = safeWidth * safeHeight;

  if (pixelCount <= safeMaximumPixels) {
    return [safeWidth, safeHeight];
  }

  const scale = Math.sqrt(safeMaximumPixels / pixelCount);
  return [
    Math.max(1, Math.floor(safeWidth * scale)),
    Math.max(1, Math.floor(safeHeight * scale)),
  ];
}

export function parseHexColor(value: string): Vec3 {
  const match = /^#?([\da-f]{6})$/i.exec(value.trim());
  if (!match?.[1]) {
    return [0.5, 0.5, 0.5];
  }

  const integer = Number.parseInt(match[1], 16);
  return [
    ((integer >> 16) & 0xff) / 255,
    ((integer >> 8) & 0xff) / 255,
    (integer & 0xff) / 255,
  ];
}

function writeVec4(
  target: Float32Array,
  slot: number,
  x: number,
  y: number,
  z: number,
  w: number,
): void {
  const offset = slot * 4;
  target[offset] = x;
  target[offset + 1] = y;
  target[offset + 2] = z;
  target[offset + 3] = w;
}

function writeUvec4(
  target: Uint32Array,
  slot: number,
  x: number,
  y: number,
  z: number,
  w: number,
): void {
  const offset = slot * 4;
  target[offset] = x >>> 0;
  target[offset + 1] = y >>> 0;
  target[offset + 2] = z >>> 0;
  target[offset + 3] = w >>> 0;
}
