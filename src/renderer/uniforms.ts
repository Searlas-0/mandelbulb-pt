import { getCameraPose } from '../camera/math';
import { computePrecisionPolicy, splitVec3Triple, type PrecisionPolicy } from './precision';
import {
  binaryScaleApproximate,
  binaryScaleLog2,
  binaryScaleMantissa,
} from '../state/scene';
import type { DyadicJSON, LabView } from '../state/types';
import type { RenderRequest, Vec3 } from './types';
import { deepResolutionLockSignature } from './deep-resolution';

export const TRACE_UNIFORM_SIZE = 21 * 16;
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
  /** Explicit authorization, not merely hardware capability. */
  readonly deepArithmeticEnabled?: boolean;
  /** One-pass navigation baseline before expanded/reference geometry replaces it. */
  readonly forceF32Geometry?: boolean;
  /** Number of uploaded reference-orbit entries, including Z_0. */
  readonly landscapeReferenceLength?: number;
  readonly landscapeReferenceEnabled?: boolean;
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
  readonly roughness: number;
  readonly specularF0: number;
  readonly domeAngularRadius: number;
  readonly denoiseStrength: number;
  readonly aperture: number;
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
    maxBounces: Math.round(clamp(settings.maxBounces, 1, 8)),
    viewLightIntensity: clamp(settings.viewLightIntensity, 0, 10),
    creviceStrength: clamp(settings.creviceStrength, 0, 0.5),
    environmentIntensity: clamp(settings.environmentIntensity, 0, 10),
    roughness: clamp(settings.roughness, 0.08, 1),
    specularF0: clamp(settings.specularF0, 0, 0.16),
    domeAngularRadius: clamp(settings.domeAngularRadius, 15, 89),
    denoiseStrength: clamp(settings.denoiseStrength, 0, 1),
    aperture: clamp(settings.aperture, 0, 0.08),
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
  // Projection precision depends on the camera scale, never on a nearby DE
  // sample from an unrelated ray. A center-visible depth is the correct
  // projected footprint for a physical free-flight dolly, whose orbit distance
  // intentionally remains fixed as the whole camera translates.
  const sceneScale = Math.max(
    2 ** -120,
    Math.min(2 ** 120, binaryScaleApproximate(request.scene.focusScale)),
  );
  const coordinateScale = pose.distance * sceneScale;
  const projectionDistanceWorld = request.projectionDistanceHint !== undefined
    && Number.isFinite(request.projectionDistanceHint)
    && request.projectionDistanceHint > 0
    ? Math.min(coordinateScale, request.projectionDistanceHint)
    : coordinateScale;
  const geometricDistance = projectionDistanceWorld;
  const fullHeight = Math.max(1, context.fullHeight ?? context.height);
  const computedPrecision = computePrecisionPolicy({
    pivot: request.camera.pivot,
    distance: geometricDistance,
    coordinateScale,
    fovDegrees: normalized.fovDegrees,
    renderHeight: fullHeight,
    deepAvailable: context.deepArithmeticEnabled ?? false,
  });
  const precision: PrecisionPolicy = context.forceF32Geometry
    ? {
        ...computedPrecision,
        tier: 'f32',
        precisionFloorWorld: computedPrecision.f32Ulp * 16,
        precisionFloorLocal: computedPrecision.f32Ulp * 16 / coordinateScale,
      }
    : computedPrecision;
  const hintedDistance = request.surfaceDistanceHint;
  const lodDistanceWorld = hintedDistance !== undefined
    && Number.isFinite(hintedDistance)
    && hintedDistance > 0
    ? Math.min(geometricDistance, hintedDistance)
    : geometricDistance;
  const lodPixelWorldSize = precision.pixelWorldSize
    * lodDistanceWorld
    / geometricDistance;
  const detailRatio = normalized.hitEpsilon / Math.max(lodPixelWorldSize * 0.25, 1e-30);
  const detailOctaves = Math.max(0, Math.ceil(Math.log2(Math.max(1, detailRatio))));
  const flight = request.mode === 'flight';
  const tripleSingle = precision.tier === 'triple-single' || precision.tier === 'limit';
  const effectiveIterations = flight
    ? Math.min(64, Math.max(normalized.maxIterations, 32 + 2 * detailOctaves))
    : tripleSingle
      ? Math.min(256, Math.max(normalized.maxIterations + 4 * detailOctaves, 192))
      : Math.min(256, Math.max(normalized.maxIterations + 4 * detailOctaves, 128));
  const effectiveSteps = flight
    ? Math.min(128, Math.max(normalized.maxSteps, 96))
    : tripleSingle
      ? 768
      : Math.min(512, Math.max(normalized.maxSteps, 512));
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
  const viewBasis = request.viewBasis ?? pose;
  const palettes = request.settings.palette.map(parseHexColor) as [Vec3, Vec3, Vec3];
  const buffer = new ArrayBuffer(TRACE_UNIFORM_SIZE);
  const floats = new Float32Array(buffer);
  const uints = new Uint32Array(buffer);
  const fullWidth = Math.max(1, Math.floor(context.fullWidth ?? context.width));
  const fullHeight = Math.max(1, Math.floor(context.fullHeight ?? context.height));
  const sampleLow = context.sampleIndex >>> 0;
  const sampleHigh = Math.floor(context.sampleIndex / 0x1_0000_0000) >>> 0;
  const precisionMode = request.scene.kind === 'mandelbulb'
    ? precision.tier === 'triple-single' || precision.tier === 'limit'
      ? 2
      : precision.tier === 'double-single'
        ? 1
        : 0
    : 0;
  const effectiveMarchSafety = request.mode === 'flight'
    ? Math.min(normalized.marchSafety, 0.65)
    : precisionMode >= 2
      ? Math.min(normalized.marchSafety, 0.35)
      : Math.min(normalized.marchSafety, 0.45);
  const focusScaleLog2 = binaryScaleLog2(request.scene.focusScale);
  const focusScaleApproximate = binaryScaleApproximate(request.scene.focusScale);
  const sceneScale = Math.max(2 ** -120, Math.min(2 ** 120, focusScaleApproximate));
  const worldScale = pose.distance * sceneScale;
  // Anchor the local ray chart at the physical camera, so tiny positive ray
  // distances are never rounded away by adding them to the O(1) local value
  // `-forward` before DS/TS expansion arithmetic sees them.
  const cameraOrigin: Vec3 = [
    request.camera.pivot[0] - viewBasis.forward[0] * worldScale,
    request.camera.pivot[1] - viewBasis.forward[1] * worldScale,
    request.camera.pivot[2] - viewBasis.forward[2] * worldScale,
  ];
  const splitOrigin = splitVec3Triple(cameraOrigin);
  const landscape = request.scene.landscape;
  const exactViewLog2 = request.exactViewScale === undefined
    ? request.camera.log2Distance
    : binaryScaleLog2(request.exactViewScale);
  const landscapeCoordinateLog2 = exactViewLog2
    + binaryScaleLog2(request.scene.focusScale)
    + binaryScaleLog2(landscape.coordinateScale);
  const landscapeCoordinateOctave = Math.floor(landscapeCoordinateLog2);
  const landscapeCoordinateMantissa = 2 ** (
    landscapeCoordinateLog2 - landscapeCoordinateOctave
  );

  writeUvec4(uints, 0, context.width, context.height, sampleLow, context.phase);
  writeUvec4(uints, 1, fullWidth, fullHeight, context.tileX ?? 0, context.tileY ?? 0);
  writeVec4(floats, 2, ...splitOrigin.high, worldScale);
  writeVec4(
    floats,
    3,
    ...splitOrigin.middle,
    Math.tan((normalized.fovDegrees * Math.PI) / 360),
  );
  writeVec4(floats, 4, ...viewBasis.forward, precision.precisionFloorLocal);
  writeVec4(floats, 5, ...viewBasis.right, normalized.hitEpsilon);
  writeVec4(floats, 6, ...viewBasis.up, effectiveMarchSafety);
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
    precisionMode,
  );
  writeVec4(
    floats,
    13,
    normalized.roughness,
    normalized.specularF0,
    normalized.domeAngularRadius * (Math.PI / 180),
    normalized.denoiseStrength,
  );
  writeUvec4(
    uints,
    14,
    request.scene.kind === 'mandelbrot-landscape' ? 1 : 0,
    LAB_VIEW_CODES[request.scene.labView],
    request.scene.lightingMode === 'cave-headlamp' ? 1 : 0,
    request.scene.denoiserEnabled ? 1 : 0,
  );
  writeVec4(
    floats,
    15,
    binaryScaleMantissa(request.scene.focusScale),
    request.scene.focusScale.octave,
    binaryScaleLog2(request.scene.explorerScale),
    normalized.aperture,
  );
  writeVec4(
    floats,
    16,
    dyadicToNumber(landscape.focusReal),
    dyadicToNumber(landscape.focusImaginary),
    landscape.qNear,
    landscape.qFar,
  );
  writeVec4(
    floats,
    17,
    landscape.heightAmplitude,
    binaryScaleMantissa(landscape.coordinateScale),
    landscape.coordinateScale.octave,
    focusScaleLog2,
  );
  writeVec4(floats, 18, ...landscape.focusWorld, 0);
  writeVec4(
    floats,
    19,
    landscapeCoordinateMantissa,
    landscapeCoordinateOctave,
    Math.max(0, Math.floor(context.landscapeReferenceLength ?? 0)),
    context.landscapeReferenceEnabled ? 1 : 0,
  );
  // Appended to preserve the established offsets of every preceding slot.
  writeVec4(floats, 20, ...splitOrigin.low, 0);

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
    request.viewBasis ?? null,
    normalized.power,
    normalized.maxIterations,
    normalized.bailout,
    normalized.hitEpsilon,
    normalized.marchSafety,
    normalized.maxSteps,
    normalized.fovDegrees,
    request.scene.kind,
    request.scene.focusScale,
    request.scene.landscape,
    normalized.aperture,
    request.surfaceDistanceHint ?? null,
    request.projectionDistanceHint ?? null,
    request.exactViewScale ?? null,
    deepResolutionLockSignature(request.deepResolutionLock),
  ]);
}

export function createRadianceSignature(request: RenderRequest): string {
  const normalized = normalizeTraceSettings(request);
  return JSON.stringify([
    normalized.maxBounces,
    normalized.viewLightIntensity,
    normalized.creviceStrength,
    normalized.environmentIntensity,
    normalized.roughness,
    normalized.specularF0,
    normalized.domeAngularRadius,
    request.settings.palette,
    normalized.palettePhase,
    request.seed ?? 0x6d2b79f5,
    request.scene.lightingMode,
  ]);
}

const LAB_VIEW_CODES: Readonly<Record<LabView, number>> = {
  beauty: 0,
  raw: 1,
  albedo: 2,
  normal: 3,
  depth: 4,
  distance: 5,
  iterations: 6,
  classification: 7,
  'march-steps': 8,
  direct: 9,
  diffuse: 10,
  specular: 11,
  variance: 12,
  precision: 13,
};

export function dyadicToNumber(value: DyadicJSON): number {
  try {
    const coefficient = BigInt(value.coefficient);
    const asNumber = Number(coefficient);
    const scaled = asNumber * 2 ** Math.max(-1_074, Math.min(1_023, value.exponent2));
    return Number.isFinite(scaled) ? scaled : 0;
  } catch {
    return 0;
  }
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
