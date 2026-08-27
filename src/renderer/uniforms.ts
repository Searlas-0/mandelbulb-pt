import type { RenderRequest, Vec3 } from './types';

export const TRACE_UNIFORM_SIZE = 192;
// `PresentUniforms` contains an f32 followed by a vec3f. WGSL aligns the vec3
// to 16 bytes, so the complete structure occupies two 16-byte slots.
export const PRESENT_UNIFORM_SIZE = 32;
export const MAX_RENDER_PIXELS = 2_073_600;

const TRACE_VECTOR_COUNT = TRACE_UNIFORM_SIZE / 16;

export interface TraceUniformContext {
  readonly width: number;
  readonly height: number;
  readonly sampleIndex: number;
  readonly phase: number;
}

export interface NormalizedTraceSettings {
  readonly power: number;
  readonly maxIterations: number;
  readonly bailout: number;
  readonly hitEpsilon: number;
  readonly marchSafety: number;
  readonly maxSteps: number;
  readonly maxBounces: number;
  readonly maxSamples: number;
  readonly sunAngularRadius: number;
  readonly sunIntensity: number;
  readonly skyIntensity: number;
  readonly palettePhase: number;
  readonly fovDegrees: number;
  readonly aperture: number;
  readonly focalDistance: number;
  readonly exposure: number;
}

export function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) {
    return minimum;
  }
  return Math.min(maximum, Math.max(minimum, value));
}

export function normalizeTraceSettings(request: RenderRequest): NormalizedTraceSettings {
  const { settings, mode } = request;
  const flight = mode === 'flight';

  return {
    power: clamp(settings.power, 1, 16),
    maxIterations: Math.round(clamp(settings.maxIterations, 1, 64)),
    bailout: clamp(settings.bailout, 2, 128),
    hitEpsilon: flight ? Math.max(0.0025, clamp(settings.hitEpsilon, 0.00001, 0.01)) : clamp(settings.hitEpsilon, 0.00001, 0.01),
    marchSafety: clamp(settings.marchSafety, 0.5, 1),
    maxSteps: Math.round(clamp(settings.maxSteps, 8, 192)),
    maxBounces: flight ? 1 : Math.round(clamp(settings.maxBounces, 1, 3)),
    maxSamples: Math.round(clamp(settings.maxSamples, 1, 1_024)),
    sunAngularRadius: clamp(settings.sunAngularRadius, 0.01, 12),
    sunIntensity: clamp(settings.sunIntensity, 0, 64),
    skyIntensity: clamp(settings.skyIntensity, 0, 16),
    palettePhase: clamp(settings.palettePhase, 0, 1),
    fovDegrees: clamp(settings.fovDegrees, 15, 100),
    aperture: flight ? 0 : clamp(settings.aperture, 0, 0.2),
    focalDistance: clamp(settings.focalDistance, 0.1, 50),
    exposure: clamp(settings.exposure, 0.05, 16),
  };
}

export function createTraceUniformData(request: RenderRequest, context: TraceUniformContext): ArrayBuffer {
  const normalized = normalizeTraceSettings(request);
  const cameraFrame = makeCameraFrame(request.camera.position, request.camera.target);
  const sunDirection = directionFromAngles(request.settings.sunAzimuth, request.settings.sunElevation);
  const palettes = request.settings.palette.map(parseHexColor) as [Vec3, Vec3, Vec3];
  const buffer = new ArrayBuffer(TRACE_UNIFORM_SIZE);
  const floats = new Float32Array(buffer);
  const uints = new Uint32Array(buffer);

  // WGSL uses twelve vec4 slots. Writing by slot keeps CPU/GPU alignment
  // obvious, including the vec4u fields at slots 0, 10 and 11.
  writeUvec4(uints, 0, context.width, context.height, context.sampleIndex, context.phase);
  writeVec4(floats, 1, ...request.camera.position, Math.tan((normalized.fovDegrees * Math.PI) / 360));
  writeVec4(floats, 2, ...cameraFrame.forward, normalized.aperture);
  writeVec4(floats, 3, ...cameraFrame.right, normalized.focalDistance);
  writeVec4(floats, 4, ...cameraFrame.up, normalized.marchSafety);
  writeVec4(floats, 5, ...sunDirection, (normalized.sunAngularRadius * Math.PI) / 180);
  writeVec4(floats, 6, normalized.sunIntensity, normalized.skyIntensity, normalized.hitEpsilon, normalized.bailout);
  writeVec4(floats, 7, ...palettes[0], normalized.power);
  writeVec4(floats, 8, ...palettes[1], normalized.palettePhase);
  writeVec4(floats, 9, ...palettes[2], 2.15);
  writeUvec4(uints, 10, normalized.maxIterations, normalized.maxSteps, normalized.maxBounces, request.mode === 'flight' ? 1 : 0);
  writeUvec4(uints, 11, request.seed ?? 0x6d2b79f5, 0, 0, 0);

  return buffer;
}

export function createPresentUniformData(exposure: number): ArrayBuffer {
  const data = new Float32Array(PRESENT_UNIFORM_SIZE / Float32Array.BYTES_PER_ELEMENT);
  data[0] = clamp(exposure, 0.05, 16);
  return data.buffer;
}

export function createTraceSignature(request: RenderRequest): string {
  const normalized = normalizeTraceSettings(request);
  const camera = request.camera;
  const settings = request.settings;

  // Exposure and maxSamples do not alter radiance, so changing either must not
  // discard an otherwise valid history buffer.
  return JSON.stringify([
    camera.position,
    camera.target,
    normalized.power,
    normalized.maxIterations,
    normalized.bailout,
    normalized.hitEpsilon,
    normalized.marchSafety,
    normalized.maxSteps,
    normalized.maxBounces,
    normalized.sunAngularRadius,
    normalized.sunIntensity,
    normalized.skyIntensity,
    settings.sunAzimuth,
    settings.sunElevation,
    settings.palette,
    normalized.palettePhase,
    normalized.fovDegrees,
    normalized.aperture,
    normalized.focalDistance,
    request.seed ?? 0x6d2b79f5,
  ]);
}

export function fitRenderSize(width: number, height: number, maximumPixels = MAX_RENDER_PIXELS): [number, number] {
  const safeWidth = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
  const safeHeight = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1));
  const pixelCount = safeWidth * safeHeight;

  if (pixelCount <= maximumPixels) {
    return [safeWidth, safeHeight];
  }

  const scale = Math.sqrt(maximumPixels / pixelCount);
  return [Math.max(1, Math.floor(safeWidth * scale)), Math.max(1, Math.floor(safeHeight * scale))];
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

function directionFromAngles(azimuthDegrees: number, elevationDegrees: number): Vec3 {
  const azimuth = (clamp(azimuthDegrees, -360, 360) * Math.PI) / 180;
  const elevation = (clamp(elevationDegrees, -89.9, 89.9) * Math.PI) / 180;
  const horizontal = Math.cos(elevation);
  return [horizontal * Math.cos(azimuth), horizontal * Math.sin(azimuth), Math.sin(elevation)];
}

function makeCameraFrame(position: Vec3, target: Vec3): { forward: Vec3; right: Vec3; up: Vec3 } {
  const forward = normalize3(subtract3(target, position), [0, 0, -1]);
  const worldUp: Vec3 = Math.abs(forward[2]) > 0.995 ? [0, 1, 0] : [0, 0, 1];
  const right = normalize3(cross3(forward, worldUp), [1, 0, 0]);
  const up = normalize3(cross3(right, forward), [0, 0, 1]);
  return { forward, right, up };
}

function subtract3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(value: Vec3, fallback: Vec3): Vec3 {
  const length = Math.hypot(...value);
  if (!Number.isFinite(length) || length < 1e-8) {
    return fallback;
  }
  return [value[0] / length, value[1] / length, value[2] / length];
}

function writeVec4(target: Float32Array, slot: number, x: number, y: number, z: number, w: number): void {
  const offset = slot * 4;
  target[offset] = x;
  target[offset + 1] = y;
  target[offset + 2] = z;
  target[offset + 3] = w;
}

function writeUvec4(target: Uint32Array, slot: number, x: number, y: number, z: number, w: number): void {
  const offset = slot * 4;
  target[offset] = x >>> 0;
  target[offset + 1] = y >>> 0;
  target[offset + 2] = z >>> 0;
  target[offset + 3] = w >>> 0;
}

// A compile-time-ish sanity assertion that catches accidental uniform growth.
if (TRACE_VECTOR_COUNT !== 12) {
  throw new Error('Trace uniform layout must contain twelve vec4 slots.');
}
