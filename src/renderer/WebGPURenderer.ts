import { getCameraPose } from '../camera';
import { FixedPointReferenceOrbitProvider } from '../fractal/fixed-reference';
import { DEFAULT_MANUAL_REFERENCE_GUARD_BITS } from '../fractal/reference-atlas';
import { CAPTURE_SHADER, PRESENT_SHADER, TRACE_SHADER } from '../shaders';
import { binaryScaleApproximate } from '../state/scene';
import {
  createGeometrySignature,
  createPresentUniformData,
  createRadianceSignature,
  createTraceUniformData,
  fitRenderSize,
  normalizeTraceSettings,
  PRESENT_UNIFORM_SIZE,
  resolveTraceConfiguration,
  TRACE_UNIFORM_SIZE,
  type TraceUniformContext,
} from './uniforms';
import {
  createAdaptiveConvergencePolicy,
  decideAdaptiveConvergence,
  DEFAULT_CONVERGENCE_MINIMUM_SAMPLES_PER_PIXEL,
  type AdaptiveConvergencePolicy,
  type AdaptiveConvergenceReason,
} from './adaptive-convergence';
import {
  RendererAllocationError,
  RendererUnavailableError,
  ShaderCompilationError,
  type CaptureOptions,
  type GeometryStatus,
  type RenderFrameResult,
  type RendererMode,
  type RendererOptions,
  type RendererTelemetry,
  type RenderRequest,
  type PixelInspection,
  type SurfacePick,
  type VisibleSurfaceProbe,
  type TiledFrameImage,
  type TiledFrameOptions,
  type TiledFrameQualityMetadata,
  type TiledFrameStopReason,
} from './types';
import type { PrecisionPolicy } from './precision';
import { canonicalMandelbulbPower } from '../fractal/mandelbulb';
import {
  createDeepResolutionLockToken,
  markReferenceBuildFailed,
  resolveDeepResolution,
  type CreateDeepResolutionLockOptions,
  type DeepResolutionDecision,
  type DeepResolutionLockToken,
} from './deep-resolution';

interface PipelineSet {
  readonly progressive: GPUComputePipeline;
  readonly offline: GPUComputePipeline;
  readonly deepProgressive: LazyComputePipeline;
  readonly deepOffline: LazyComputePipeline;
  readonly flight: GPUComputePipeline;
  readonly geometry: GPUComputePipeline;
  readonly shadeCached: GPUComputePipeline;
  readonly denoise: GPUComputePipeline;
  readonly clear: GPUComputePipeline;
  readonly precisionTest: GPUComputePipeline;
  readonly present: GPURenderPipeline;
  readonly capture: GPUComputePipeline;
}

interface LazyComputePipeline {
  current: GPUComputePipeline | null;
  load(): Promise<GPUComputePipeline | null>;
}
interface ResourceSet {
  readonly history: GPUBuffer;
  readonly geometry: GPUBuffer;
  readonly moments: GPUBuffer;
  readonly transportAov: GPUBuffer;
  readonly landscapeReference: GPUBuffer;
  readonly display: GPUTexture;
  readonly displayView: GPUTextureView;
  readonly traceUniform: GPUBuffer;
  readonly presentUniform: GPUBuffer;
  readonly progressiveBindGroup: GPUBindGroup;
  readonly offlineBindGroup: GPUBindGroup;
  readonly flightBindGroup: GPUBindGroup;
  readonly geometryBindGroup: GPUBindGroup;
  readonly shadeCachedBindGroup: GPUBindGroup;
  readonly denoiseBindGroup: GPUBindGroup;
  readonly clearBindGroup: GPUBindGroup;
  readonly presentBindGroup: GPUBindGroup;
}

const WORKGROUP_SIZE = 8;
const PHASE_GRID_SIZE = 2;
const RECORD_BYTES_PER_PIXEL = 4 * Float32Array.BYTES_PER_ELEMENT;
const GEOMETRY_RECORDS_PER_PIXEL = 2;
const DEFAULT_TILE_SIZE = 512;
const OFFLINE_SAMPLE_BATCH = 4;
const OFFLINE_PROGRESS_INTERVAL_SAMPLES = 32;
const OFFLINE_CONVERGENCE_INTERVAL_SAMPLES = 64;
const MAX_REFERENCE_SAMPLES = 257;
const REFERENCE_SAMPLE_BYTES = 4 * Float32Array.BYTES_PER_ELEMENT;

interface TileConvergenceEstimate {
  readonly achievedSamples: number;
  readonly variance: number;
  readonly standardError: number;
  readonly pixelCount: number;
}

interface CompletedTileQuality extends TileConvergenceEstimate {
  readonly stopReason: TiledFrameStopReason;
}

interface LandscapeReferenceContext {
  readonly landscapeReferenceLength: number;
  readonly landscapeReferenceEnabled: boolean;
}

type LandscapeReferenceState = 'not-needed' | 'active' | 'unavailable';

const DEFAULT_PRECISION: PrecisionPolicy = {
  tier: 'f32',
  pixelWorldSize: 1,
  precisionFloorWorld: 2 ** -19,
  precisionFloorLocal: 2 ** -19,
  magnification: 1,
  f32Ulp: 2 ** -23,
  doubleSingleUlp: 2 ** -44,
  tripleSingleUlp: 2 ** -62,
  hostUlp: 2 ** -52,
  deepUlp: 2 ** -62,
};

const DEFAULT_DEEP_RESOLUTION_DECISION: DeepResolutionDecision = Object.freeze({
  enabled: false,
  status: 'direct',
  reason: 'unlocked',
  method: null,
  token: null,
});

export class WebGPURenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly options: RendererOptions;
  private context: GPUCanvasContext | null = null;
  private adapter: GPUAdapter | null = null;
  private device: GPUDevice | null = null;
  private pipelines: PipelineSet | null = null;
  private resources: ResourceSet | null = null;
  private activeWork: Promise<void> | null = null;
  private initialized = false;
  private disposed = false;
  private recovering = false;
  private recoveryAttempts = 0;
  private width = 1;
  private height = 1;
  private phase = 0;
  private geometryPhase = 0;
  private samples = 0;
  private generation = 0;
  private geometryReady = false;
  private settledBaselineReady = false;
  private radianceDirty = false;
  private needsHistoryClear = true;
  private needsDisplayClear = true;
  private lastMode: RendererMode = 'flight';
  private lastGeometrySignature = '';
  private lastRadianceSignature = '';
  private lastExposure = 1;
  private lastRequest: RenderRequest | null = null;
  private lastPrecision: PrecisionPolicy = DEFAULT_PRECISION;
  private latencyMs = 0;
  private deepPrecisionAvailable = false;
  private readonly referenceOrbitProvider = new FixedPointReferenceOrbitProvider({
    guardBits: DEFAULT_MANUAL_REFERENCE_GUARD_BITS,
  });
  private landscapeReferenceAbortController: AbortController | null = null;
  private uploadedReferenceKey = '';
  private landscapeReferenceState: LandscapeReferenceState = 'not-needed';
  private lastDeepResolutionDecision = DEFAULT_DEEP_RESOLUTION_DECISION;

  public constructor(canvas: HTMLCanvasElement, options: RendererOptions = {}) {
    this.canvas = canvas;
    this.options = options;
  }

  public static isSupported(): boolean {
    return typeof navigator !== 'undefined' && navigator.gpu !== undefined;
  }

  public static async create(
    canvas: HTMLCanvasElement,
    options: RendererOptions = {},
  ): Promise<WebGPURenderer> {
    const renderer = new WebGPURenderer(canvas, options);
    await renderer.initialize();
    return renderer;
  }

  public get busy(): boolean {
    return this.activeWork !== null;
  }

  public get sampleCount(): number {
    return this.samples;
  }

  public get size(): readonly [number, number] {
    return [this.width, this.height];
  }

  public get supportsDeepPrecision(): boolean {
    return this.deepPrecisionAvailable;
  }

  /** Lazily prepares the expensive triple-single transport variant after opt-in. */
  public async prepareDeepPathPipeline(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const pipeline = await this.requirePipelines().deepProgressive.load();
    signal?.throwIfAborted();
    if (pipeline === null) {
      throw new RendererUnavailableError('The triple-single path pipeline could not be compiled.');
    }
  }

  /** Snapshot a committed authorization token; no GPU work starts here. */
  public createDeepResolutionLock(
    request: RenderRequest,
    options: CreateDeepResolutionLockOptions,
  ): DeepResolutionLockToken {
    const preliminary = resolveTraceConfiguration(request, {
      width: this.width,
      height: this.height,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: false,
    });
    return createDeepResolutionLockToken(request, {
      ...options,
      requiredIterations: options.requiredIterations ?? preliminary.effectiveIterations,
    });
  }

  /** Inspect whether a request would use deep work without rendering it. */
  public inspectDeepResolution(request: RenderRequest): DeepResolutionDecision {
    const preliminary = resolveTraceConfiguration(request, {
      width: this.width,
      height: this.height,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: false,
    });
    return resolveDeepResolution(request, {
      deepPrecisionAvailable: this.deepPrecisionAvailable,
      requiredIterations: preliminary.effectiveIterations,
    });
  }

  public get telemetry(): RendererTelemetry {
    return {
      mode: this.lastMode,
      width: this.width,
      height: this.height,
      phase: this.phase,
      samples: this.samples,
      gpuLatencyMs: this.latencyMs,
      busy: this.busy,
      geometryStatus: this.geometryStatus,
      precisionTier: this.reportedPrecisionTier,
      effectiveEpsilon: this.lastPrecision.precisionFloorWorld,
      pixelWorldSize: this.lastPrecision.pixelWorldSize,
      magnification: this.lastPrecision.magnification,
      deepPrecisionAvailable: this.deepPrecisionAvailable,
      sceneKind: this.lastRequest?.scene.kind ?? 'mandelbulb',
      labView: this.lastRequest?.scene.labView ?? 'beauty',
      pathCountHigh: Math.floor(this.samples / 0x1_0000_0000),
      deepResolutionStatus: this.lastDeepResolutionDecision.status,
      deepResolutionReason: this.lastDeepResolutionDecision.reason,
      deepResolutionRevision: this.lastDeepResolutionDecision.token?.revision ?? null,
    };
  }

  private get geometryStatus(): GeometryStatus {
    if (this.lastMode === 'flight') {
      return 'preview';
    }
    return this.geometryReady ? 'full' : 'building';
  }

  private get reportedPrecisionTier(): PrecisionPolicy['tier'] {
    return this.landscapeReferenceState === 'unavailable'
      ? 'deep-unavailable'
      : this.landscapeReferenceState === 'active'
        ? 'landscape-reference'
        : this.lastPrecision.tier;
  }

  public async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (this.disposed) {
      throw new RendererUnavailableError('The renderer has been disposed.');
    }
    if (!WebGPURenderer.isSupported()) {
      throw new RendererUnavailableError('WebGPU is not available in this browser.');
    }

    const context = this.canvas.getContext('webgpu');
    if (!context) {
      throw new RendererUnavailableError('The canvas could not create a WebGPU context.');
    }
    this.context = context;

    try {
      await this.setupDevice(false);
      this.initialized = true;
      this.resizeToDisplaySize();
      this.options.onStatus?.({ type: 'ready', recovered: false });
    } catch (error) {
      const normalized = asError(error);
      this.options.onStatus?.({ type: 'error', error: normalized });
      throw normalized;
    }
  }

  /** Resize using physical pixels while retaining a predictable live memory cap. */
  public resize(width: number, height: number): readonly [number, number] {
    const [fittedWidth, fittedHeight] = fitRenderSize(width, height);
    return this.resizeResources(fittedWidth, fittedHeight, true);
  }

  public resizeToDisplaySize(
    renderScale = 1,
    pixelRatio = globalThis.devicePixelRatio ?? 1,
  ): readonly [number, number] {
    const scale = Math.max(0.1, Math.min(1, Number.isFinite(renderScale) ? renderScale : 1));
    const ratio = Math.max(0.5, Math.min(4, Number.isFinite(pixelRatio) ? pixelRatio : 1));
    const cssWidth = this.canvas.clientWidth || this.canvas.width || 1;
    const cssHeight = this.canvas.clientHeight || this.canvas.height || 1;
    return this.resize(cssWidth * ratio * scale, cssHeight * ratio * scale);
  }

  /** Discard camera-visible geometry and all stochastic history. */
  public invalidate(): void {
    this.cancelLandscapeReferencePreparation();
    this.generation += 1;
    this.geometryReady = false;
    this.geometryPhase = 0;
    this.settledBaselineReady = false;
    this.lastGeometrySignature = '';
    this.invalidateRadianceInternal(false);
  }

  /** Preserve the primary G-buffer while restarting lighting convergence. */
  public invalidateRadiance(): void {
    this.generation += 1;
    this.invalidateRadianceInternal(true);
  }

  public async render(request: RenderRequest): Promise<RenderFrameResult> {
    this.requireReady();
    if (this.activeWork) {
      if (
        request.mode === 'flight'
        || createGeometrySignature(request) !== this.lastGeometrySignature
      ) {
        this.cancelLandscapeReferencePreparation();
      }
      await this.activeWork;
      return this.makeResult(false, request.mode, 'busy');
    }

    const work = this.performRender(request);
    const marker = work.then(() => undefined, () => undefined);
    this.activeWork = marker;
    try {
      return await work;
    } finally {
      if (this.activeWork === marker) {
        this.activeWork = null;
      }
    }
  }

  public renderFrame(request: RenderRequest): Promise<RenderFrameResult> {
    return this.render(request);
  }

  public async capturePng(options: CaptureOptions = {}): Promise<Blob> {
    this.requireReady();
    while (this.activeWork) {
      await this.activeWork;
    }
    const work = this.performCapture(options);
    const marker = work.then(() => undefined, () => undefined);
    this.activeWork = marker;
    try {
      return await work;
    } finally {
      if (this.activeWork === marker) {
        this.activeWork = null;
      }
    }
  }

  /** Read the current center-pixel primary hit without retracing the scene. */
  public async pickSurface(): Promise<SurfacePick | null> {
    return (await this.probeVisibleSurfaces()).center;
  }

  /**
   * Read a seven-ray, center-weighted navigation stencil in one GPU copy.
   * The closest visible hit supplies a conservative local movement plane while
   * the true center hit remains authoritative for dolly focus and pixel scale.
   */
  public async probeVisibleSurfaces(): Promise<VisibleSurfaceProbe> {
    this.requireReady();
    while (this.activeWork) {
      await this.activeWork;
    }
    if (!this.lastRequest || (this.lastMode !== 'flight' && !this.geometryReady)) {
      return { center: null, nearest: null };
    }
    const device = this.requireDevice();
    const resources = this.requireResources();
    const request = this.lastRequest;
    const pixels = navigationProbePixels(this.width, this.height);
    const probeByteSize = RECORD_BYTES_PER_PIXEL * GEOMETRY_RECORDS_PER_PIXEL;
    const readback = device.createBuffer({
      label: 'Visible surface probe readback',
      size: probeByteSize * pixels.length,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    try {
      const encoder = device.createCommandEncoder({ label: 'Read visible surface probe' });
      pixels.forEach(([x, y], index) => {
        const sourceOffset = (y * this.width + x) * probeByteSize;
        encoder.copyBufferToBuffer(
          resources.geometry,
          sourceOffset,
          readback,
          index * probeByteSize,
          probeByteSize,
        );
      });
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const copied = new Uint8Array(readback.getMappedRange().slice(0));
      const sceneScale = binaryScaleApproximate(request.scene.focusScale);
      const worldScale = getCameraPose(request.camera).distance * sceneScale;
      const hits = pixels.map(([x, y], index): SurfacePick | null => {
        const byteOffset = index * probeByteSize;
        const record = new Float32Array(copied.buffer, byteOffset, 8);
        const distance = (record[0] ?? -1) * worldScale;
        if (!Number.isFinite(distance) || distance < 0) {
          return null;
        }
        const packed = new Uint32Array(copied.buffer, byteOffset, 8)[3] ?? 0;
        return {
          distance,
          normal: decodeOctahedral(packed),
          rayDirection: cameraRayDirection(request, x, y, this.width, this.height),
          surfaceEpsilon: Math.max(0, record[7] ?? 0) * worldScale,
        };
      });
      const center = hits[0] ?? null;
      const nearest = hits
        .filter((pick): pick is SurfacePick => pick !== null)
        .sort((first, second) => first.distance - second.distance)[0] ?? null;
      return { center, nearest };
    } finally {
      if (readback.mapState === 'mapped') {
        readback.unmap();
      }
      readback.destroy();
    }
  }

  /** Read guide, raw accumulation, variance and transport data for one viewport pixel. */
  public async inspectPixel(normalizedX: number, normalizedY: number): Promise<PixelInspection> {
    this.requireReady();
    while (this.activeWork) {
      await this.activeWork;
    }
    if (!this.lastRequest) {
      throw new Error('Render a frame before inspecting a path.');
    }
    const device = this.requireDevice();
    const resources = this.requireResources();
    const x = Math.min(this.width - 1, Math.max(0, Math.floor(normalizedX * this.width)));
    const y = Math.min(this.height - 1, Math.max(0, Math.floor(normalizedY * this.height)));
    const index = y * this.width + x;
    const scalarOffset = index * RECORD_BYTES_PER_PIXEL;
    const geometryOffset = scalarOffset * GEOMETRY_RECORDS_PER_PIXEL;
    const readback = device.createBuffer({
      label: 'Render Lab pixel readback',
      size: 80,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    try {
      const encoder = device.createCommandEncoder({ label: 'Read Render Lab pixel' });
      encoder.copyBufferToBuffer(resources.geometry, geometryOffset, readback, 0, 32);
      encoder.copyBufferToBuffer(resources.history, scalarOffset, readback, 32, 16);
      encoder.copyBufferToBuffer(resources.moments, scalarOffset, readback, 48, 16);
      encoder.copyBufferToBuffer(resources.transportAov, scalarOffset, readback, 64, 16);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const values = new Float32Array(readback.getMappedRange().slice(0));
      const packedNormal = new Uint32Array(values.buffer)[3] ?? 0;
      const hit = (values[0] ?? -1) >= 0;
      const pose = getCameraPose(this.lastRequest.camera);
      const sceneScale = binaryScaleApproximate(this.lastRequest.scene.focusScale);
      return {
        pixel: [x, y],
        hit,
        distance: hit ? (values[0] ?? 0) * pose.distance * sceneScale : -1,
        normal: hit ? decodeOctahedral(packedNormal) : [0, 0, 0],
        distanceEstimate: values[4] ?? 0,
        classification: values[5] ?? 0,
        marchSteps: values[6] ?? 0,
        orbitIterations: values[2] ?? 0,
        rawRadiance: [values[8] ?? 0, values[9] ?? 0, values[10] ?? 0],
        samples: values[11] ?? 0,
        variance: values[19] ?? values[14] ?? 0,
        direct: values[16] ?? 0,
        diffuse: values[17] ?? 0,
        specular: values[18] ?? 0,
        maxBounces: this.lastRequest.settings.maxBounces,
      };
    } finally {
      if (readback.mapState === 'mapped') {
        readback.unmap();
      }
      readback.destroy();
    }
  }

  /**
   * Render one high-quality animation frame tile by tile. This bounds GPU
   * storage while retaining full-frame camera rays at 4K.
   */
  public async renderTiledFrame(
    request: RenderRequest,
    options: TiledFrameOptions,
  ): Promise<TiledFrameImage> {
    this.requireReady();
    while (this.activeWork) {
      await this.activeWork;
    }
    const work = this.performTiledFrame(request, options);
    const marker = work.then(() => undefined, () => undefined);
    this.activeWork = marker;
    try {
      return await work;
    } finally {
      if (this.activeWork === marker) {
        this.activeWork = null;
      }
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.cancelLandscapeReferencePreparation();
    this.disposed = true;
    this.initialized = false;
    this.destroyResources();
    this.device?.destroy();
    this.device = null;
    this.adapter = null;
    this.pipelines = null;
    this.context?.unconfigure();
    this.context = null;
  }

  private invalidateRadianceInternal(preserveGeometry: boolean): void {
    this.phase = 0;
    this.samples = 0;
    this.needsHistoryClear = true;
    this.radianceDirty = preserveGeometry && this.geometryReady;
    this.lastRadianceSignature = '';
  }

  private resizeResources(
    requestedWidth: number,
    requestedHeight: number,
    updateCanvas: boolean,
  ): readonly [number, number] {
    const device = this.requireDevice();
    const adapter = this.requireAdapter();
    const width = Math.max(1, Math.floor(requestedWidth));
    const height = Math.max(1, Math.floor(requestedHeight));
    const maximumDimension = device.limits.maxTextureDimension2D;
    if (width > maximumDimension || height > maximumDimension) {
      throw new RendererAllocationError(
        `Requested ${width}×${height}, but this GPU supports at most ${maximumDimension} pixels per texture dimension.`,
      );
    }
    const recordBytes = width * height * RECORD_BYTES_PER_PIXEL;
    const maximumStorageBytes = Math.min(
      Number(adapter.limits.maxStorageBufferBindingSize),
      Number(device.limits.maxBufferSize),
    );
    if (recordBytes > maximumStorageBytes) {
      throw new RendererAllocationError(
        `A ${Math.ceil(recordBytes / 1_048_576)} MiB render buffer exceeds this GPU's storage-buffer limit.`,
      );
    }
    if (this.resources && width === this.width && height === this.height) {
      if (updateCanvas && (this.canvas.width !== width || this.canvas.height !== height)) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      return [this.width, this.height];
    }

    this.width = width;
    this.height = height;
    if (updateCanvas) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.replaceResources(this.createResources(width, height));
    this.invalidate();
    this.needsDisplayClear = true;
    return [width, height];
  }

  private async setupDevice(recovered: boolean): Promise<void> {
    const gpu = navigator.gpu;
    const adapter = await gpu.requestAdapter({
      powerPreference: this.options.powerPreference ?? 'high-performance',
    });
    if (!adapter) {
      throw new RendererUnavailableError('No compatible WebGPU adapter was found.');
    }
    const device = await adapter.requestDevice({
      label: 'Mandelbulb path tracing device',
      requiredLimits: {},
    });
    const format = gpu.getPreferredCanvasFormat();
    const pipelines = await createPipelines(device, format);

    this.adapter = adapter;
    this.device = device;
    this.pipelines = pipelines;
    this.context?.configure({ device, format, alphaMode: 'opaque' });
    this.deepPrecisionAvailable = await runPrecisionSelfTest(device, pipelines.precisionTest);
    device.lost.then((info) => this.handleDeviceLoss(device, info)).catch(() => undefined);

    if (recovered) {
      this.replaceResources(this.createResources(this.width, this.height));
      this.invalidate();
    }
  }

  private async handleDeviceLoss(
    lostDevice: GPUDevice,
    info: GPUDeviceLostInfo,
  ): Promise<void> {
    if (this.disposed || this.device !== lostDevice) {
      return;
    }
    this.initialized = false;
    this.options.onStatus?.({
      type: 'device-lost',
      message: info.message || 'The GPU device was lost.',
    });
    this.destroyResources();
    this.device = null;
    this.pipelines = null;
    if (this.recoveryAttempts >= 1) {
      const error = new RendererUnavailableError(
        'The WebGPU device was lost again after automatic recovery.',
      );
      this.options.onStatus?.({ type: 'error', error });
      return;
    }
    this.recoveryAttempts += 1;
    this.recovering = true;
    this.options.onStatus?.({ type: 'recovering' });
    try {
      await this.setupDevice(true);
      this.initialized = true;
      this.options.onStatus?.({ type: 'recovered' });
    } catch (error) {
      this.options.onStatus?.({ type: 'error', error: asError(error) });
    } finally {
      this.recovering = false;
    }
  }

  private createResources(width: number, height: number): ResourceSet {
    const device = this.requireDevice();
    const pipelines = this.requirePipelines();
    const byteSize = width * height * RECORD_BYTES_PER_PIXEL;
    const history = device.createBuffer({
      label: 'RGBA32F path running mean',
      size: byteSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    const geometry = device.createBuffer({
      label: 'Packed visible-surface G-buffer',
      size: byteSize * GEOMETRY_RECORDS_PER_PIXEL,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    const moments = device.createBuffer({
      label: 'Path luminance moments',
      size: byteSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    const transportAov = device.createBuffer({
      label: 'Direct diffuse specular AOVs',
      size: byteSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    const landscapeReference = device.createBuffer({
      label: 'Deep Mandelbrot reference orbit',
      size: MAX_REFERENCE_SAMPLES * REFERENCE_SAMPLE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const display = device.createTexture({
      label: 'RGBA16F sharp display',
      size: [width, height],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const displayView = display.createView();
    const traceUniform = device.createBuffer({
      label: 'Trace uniforms',
      size: TRACE_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const presentUniform = device.createBuffer({
      label: 'Presentation uniforms',
      size: PRESENT_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const fullEntries: readonly GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: traceUniform } },
      { binding: 1, resource: { buffer: history } },
      { binding: 2, resource: { buffer: geometry } },
      { binding: 3, resource: displayView },
      { binding: 5, resource: { buffer: moments } },
      { binding: 6, resource: { buffer: transportAov } },
      { binding: 7, resource: { buffer: landscapeReference } },
    ];
    const displayAndGeometryEntries = fullEntries.filter((entry) => entry.binding !== 5);
    const displayEntries: readonly GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: traceUniform } },
      { binding: 3, resource: displayView },
    ];

    return {
      history,
      geometry,
      moments,
      transportAov,
      landscapeReference,
      display,
      displayView,
      traceUniform,
      presentUniform,
      progressiveBindGroup: device.createBindGroup({
        label: 'Progressive cached-path bindings',
        layout: pipelines.progressive.getBindGroupLayout(0),
        entries: fullEntries,
      }),
      offlineBindGroup: device.createBindGroup({
        label: 'Offline cached-path bindings',
        layout: pipelines.offline.getBindGroupLayout(0),
        entries: fullEntries,
      }),
      flightBindGroup: device.createBindGroup({
        label: 'Flight preview bindings',
        layout: pipelines.flight.getBindGroupLayout(0),
        entries: displayAndGeometryEntries,
      }),
      geometryBindGroup: device.createBindGroup({
        label: 'Primary G-buffer bindings',
        layout: pipelines.geometry.getBindGroupLayout(0),
        entries: displayAndGeometryEntries,
      }),
      shadeCachedBindGroup: device.createBindGroup({
        label: 'Cached surface shading bindings',
        layout: pipelines.shadeCached.getBindGroupLayout(0),
        entries: displayAndGeometryEntries,
      }),
      denoiseBindGroup: device.createBindGroup({
        label: 'Edge-aware denoise bindings',
        layout: pipelines.denoise.getBindGroupLayout(0),
        entries: displayAndGeometryEntries,
      }),
      clearBindGroup: device.createBindGroup({
        label: 'Display clear bindings',
        layout: pipelines.clear.getBindGroupLayout(0),
        entries: displayEntries,
      }),
      presentBindGroup: device.createBindGroup({
        label: 'Presentation bindings',
        layout: pipelines.present.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: displayView },
          { binding: 1, resource: { buffer: presentUniform } },
        ],
      }),
    };
  }

  private async performRender(request: RenderRequest): Promise<RenderFrameResult> {
    const device = this.requireDevice();
    const context = this.requireContext();
    const pipelines = this.requirePipelines();
    const resources = this.requireResources();
    const geometrySignature = createGeometrySignature(request);
    const radianceSignature = createRadianceSignature(request);

    if (request.mode === 'flight') {
      if (this.lastMode !== 'flight') {
        this.geometryReady = false;
        this.geometryPhase = 0;
        this.settledBaselineReady = false;
      }
    } else if (
      geometrySignature !== this.lastGeometrySignature ||
      this.lastMode === 'flight'
    ) {
      this.invalidate();
    } else if (radianceSignature !== this.lastRadianceSignature) {
      this.invalidateRadiance();
    }

    this.lastMode = request.mode;
    this.lastGeometrySignature = geometrySignature;
    this.lastRadianceSignature = radianceSignature;
    this.lastRequest = request;
    const needsSettledBaseline = request.mode !== 'flight'
      && !this.geometryReady
      && !this.settledBaselineReady;
    const directContext: TraceUniformContext = {
      width: this.width,
      height: this.height,
      sampleIndex: this.samples,
      phase: request.mode !== 'flight' && !this.geometryReady
        ? this.geometryPhase
        : this.phase,
      deepArithmeticEnabled: false,
    };
    const preliminary = resolveTraceConfiguration(request, directContext);
    this.lastDeepResolutionDecision = resolveDeepResolution(request, {
      deepPrecisionAvailable: this.deepPrecisionAvailable,
      requiredIterations: preliminary.effectiveIterations,
    });
    const baseContext: TraceUniformContext = {
      ...directContext,
      deepArithmeticEnabled: this.lastDeepResolutionDecision.enabled,
    };
    const resolved = resolveTraceConfiguration(request, baseContext);
    let referenceContext: LandscapeReferenceContext = {
      landscapeReferenceLength: 0,
      landscapeReferenceEnabled: false,
    };
    if (needsSettledBaseline) {
      // Put a sharp, complete direct image on screen before starting any
      // potentially expensive exact-reference preparation.
      this.cancelLandscapeReferencePreparation();
      this.landscapeReferenceState = 'not-needed';
    } else {
      try {
        referenceContext = await this.prepareLandscapeReference(
          request,
          resolved.effectiveIterations,
          this.lastDeepResolutionDecision,
        );
      } catch (error) {
        if (isAbortError(error)) {
          return this.makeResult(false, request.mode, 'busy');
        }
        throw error;
      }
    }
    const contextData: TraceUniformContext = { ...baseContext, ...referenceContext };
    const submittedContext: TraceUniformContext = needsSettledBaseline
      ? {
          ...contextData,
          deepArithmeticEnabled: false,
          forceF32Geometry: true,
          landscapeReferenceLength: 0,
          landscapeReferenceEnabled: false,
        }
      : contextData;
    const submittedConfiguration = resolveTraceConfiguration(request, submittedContext);
    this.lastPrecision = submittedConfiguration.precision;
    const traceUniformData = createTraceUniformData(request, submittedContext);
    device.queue.writeBuffer(resources.traceUniform, 0, traceUniformData);
    device.queue.writeBuffer(
      resources.presentUniform,
      0,
      createPresentUniformData(resolved.normalized.exposure),
    );

    const submissionGeneration = this.generation;
    const encoder = device.createCommandEncoder({ label: 'Mandelbulb frame' });
    if (this.needsHistoryClear) {
      encoder.clearBuffer(resources.history);
      encoder.clearBuffer(resources.moments);
      encoder.clearBuffer(resources.transportAov);
      this.needsHistoryClear = false;
    }
    if (this.needsDisplayClear) {
      const clear = encoder.beginComputePass({ label: 'Clear HDR display' });
      clear.setPipeline(pipelines.clear);
      clear.setBindGroup(0, resources.clearBindGroup);
      clear.dispatchWorkgroups(
        divideRoundUp(this.width, WORKGROUP_SIZE),
        divideRoundUp(this.height, WORKGROUP_SIZE),
      );
      clear.end();
      this.needsDisplayClear = false;
    }

    let completedGeometry = false;
    let completedSettledBaseline = false;
    let completedRadianceRefresh = false;
    let completedProgressivePhase = false;
    if (request.mode === 'flight') {
      const pass = encoder.beginComputePass({ label: 'Sharp flight preview' });
      pass.setPipeline(pipelines.flight);
      pass.setBindGroup(0, resources.flightBindGroup);
      pass.dispatchWorkgroups(
        divideRoundUp(this.width, WORKGROUP_SIZE),
        divideRoundUp(this.height, WORKGROUP_SIZE),
      );
      pass.end();
    } else if (needsSettledBaseline) {
      const pass = encoder.beginComputePass({ label: 'Full-frame f32 geometry baseline' });
      pass.setPipeline(pipelines.flight);
      pass.setBindGroup(0, resources.flightBindGroup);
      pass.dispatchWorkgroups(
        divideRoundUp(this.width, WORKGROUP_SIZE),
        divideRoundUp(this.height, WORKGROUP_SIZE),
      );
      pass.end();
      completedSettledBaseline = true;
    } else if (!this.geometryReady) {
      const pass = encoder.beginComputePass({
        label: `Full-detail geometry phase ${this.geometryPhase + 1}/4`,
      });
      pass.setPipeline(pipelines.geometry);
      pass.setBindGroup(0, resources.geometryBindGroup);
      pass.dispatchWorkgroups(
        divideRoundUp(this.width, WORKGROUP_SIZE * 2),
        divideRoundUp(this.height, WORKGROUP_SIZE * 2),
      );
      pass.end();
      completedGeometry = true;
    } else if (this.radianceDirty) {
      const pass = encoder.beginComputePass({ label: 'Reshade cached visible geometry' });
      pass.setPipeline(pipelines.shadeCached);
      pass.setBindGroup(0, resources.shadeCachedBindGroup);
      pass.dispatchWorkgroups(
        divideRoundUp(this.width, WORKGROUP_SIZE),
        divideRoundUp(this.height, WORKGROUP_SIZE),
      );
      pass.end();
      completedRadianceRefresh = true;
    } else {
      const progressivePipeline = requiresDeepMandelbulbPath(
        request,
        submittedConfiguration.precision,
      )
        ? pipelines.deepProgressive.current
        : pipelines.progressive;
      if (progressivePipeline === null) {
        void pipelines.deepProgressive.load();
        const pass = encoder.beginComputePass({ label: 'Await deep path pipeline' });
        pass.setPipeline(pipelines.shadeCached);
        pass.setBindGroup(0, resources.shadeCachedBindGroup);
        pass.dispatchWorkgroups(
          divideRoundUp(this.width, WORKGROUP_SIZE),
          divideRoundUp(this.height, WORKGROUP_SIZE),
        );
        pass.end();
        completedRadianceRefresh = true;
      } else {
        const pass = encoder.beginComputePass({
          label: `Indirect refinement phase ${this.phase + 1}/4`,
        });
        pass.setPipeline(progressivePipeline);
        pass.setBindGroup(0, resources.progressiveBindGroup);
        pass.dispatchWorkgroups(
          divideRoundUp(this.width, WORKGROUP_SIZE * PHASE_GRID_SIZE),
          divideRoundUp(this.height, WORKGROUP_SIZE * PHASE_GRID_SIZE),
        );
        pass.end();
        completedProgressivePhase = true;
      }
    }

    if (completedProgressivePhase) {
      const denoise = encoder.beginComputePass({ label: 'Clean view and Lab presentation' });
      denoise.setPipeline(pipelines.denoise);
      denoise.setBindGroup(0, resources.denoiseBindGroup);
      denoise.dispatchWorkgroups(
        divideRoundUp(this.width, WORKGROUP_SIZE),
        divideRoundUp(this.height, WORKGROUP_SIZE),
      );
      denoise.end();
    }

    const canvasView = context.getCurrentTexture().createView();
    const present = encoder.beginRenderPass({
      label: 'ACES presentation',
      colorAttachments: [{
        view: canvasView,
        clearValue: { r: 0.008, g: 0.012, b: 0.02, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    present.setPipeline(pipelines.present);
    present.setBindGroup(0, resources.presentBindGroup);
    present.draw(3);
    present.end();

    const startedAt = now();
    device.queue.submit([encoder.finish()]);
    void device.queue.onSubmittedWorkDone()
      .then(() => {
        this.latencyMs = now() - startedAt;
      })
      .catch(() => undefined);
    this.lastExposure = resolved.normalized.exposure;

    if (submissionGeneration === this.generation) {
      if (completedSettledBaseline) {
        this.settledBaselineReady = true;
      }
      if (completedGeometry) {
        this.geometryPhase = (this.geometryPhase + 1) % 4;
        if (this.geometryPhase === 0) {
          this.geometryReady = true;
          this.radianceDirty = false;
        }
      }
      if (completedRadianceRefresh) {
        this.radianceDirty = false;
      }
      if (completedProgressivePhase) {
        this.phase = (this.phase + 1) % 4;
        if (this.phase === 0) {
          this.samples += 1;
        }
      }
    }
    return this.makeResult(true, request.mode);
  }

  private async performTiledFrame(
    request: RenderRequest,
    options: TiledFrameOptions,
  ): Promise<TiledFrameImage> {
    const frameStartedAt = now();
    const device = this.requireDevice();
    const pipelines = this.requirePipelines();
    const width = Math.max(1, Math.floor(options.width));
    const height = Math.max(1, Math.floor(options.height));
    const samplesPerPixel = Math.max(1, Math.floor(options.samplesPerPixel));
    const adaptiveOptions = typeof options.adaptiveConvergence === 'object'
      ? options.adaptiveConvergence
      : {};
    const adaptiveEnabled = options.adaptiveConvergence !== undefined
      && options.adaptiveConvergence !== false;
    const adaptivePolicy: AdaptiveConvergencePolicy | null = adaptiveEnabled
      ? createAdaptiveConvergencePolicy({
        minimumSamplesPerPixel: Math.max(
          DEFAULT_CONVERGENCE_MINIMUM_SAMPLES_PER_PIXEL,
          samplesPerPixel,
          adaptiveOptions.minimumSamplesPerPixel
            ?? DEFAULT_CONVERGENCE_MINIMUM_SAMPLES_PER_PIXEL,
        ),
        standardErrorThreshold: adaptiveOptions.standardErrorThreshold,
        maximumSamplesPerPixel: adaptiveOptions.maximumSamplesPerPixel,
        maxFrameTimeMs: adaptiveOptions.maxFrameTimeMs,
      })
      : null;
    const sampleLimit = adaptivePolicy?.maximumSamplesPerPixel ?? samplesPerPixel;
    const tileSize = Math.max(64, Math.floor(options.tileSize ?? DEFAULT_TILE_SIZE));
    const columns = Math.ceil(width / tileSize);
    const rows = Math.ceil(height / tileSize);
    const tileCount = columns * rows;
    const output = new Uint8ClampedArray(width * height * 4);
    const completedTileQualities: CompletedTileQuality[] = [];
    const qualityRequest: RenderRequest = {
      ...request,
      mode: 'converging',
      settings: {
        ...request.settings,
        maxIterations: options.maxIterations,
        maxSteps: options.maxSteps,
        maxBounces: options.maxBounces,
      },
    };
    const directQualityConfiguration = resolveTraceConfiguration(qualityRequest, {
      width,
      height,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: false,
    });
    const deepResolutionDecision = resolveDeepResolution(qualityRequest, {
      deepPrecisionAvailable: this.deepPrecisionAvailable,
      requiredIterations: directQualityConfiguration.effectiveIterations,
    });
    const qualityConfiguration = resolveTraceConfiguration(qualityRequest, {
      width,
      height,
      sampleIndex: 0,
      phase: 0,
      deepArithmeticEnabled: deepResolutionDecision.enabled,
    });
    const offlinePipeline = requiresDeepMandelbulbPath(
      qualityRequest,
      qualityConfiguration.precision,
    )
      ? await pipelines.deepOffline.load()
      : pipelines.offline;
    if (offlinePipeline === null) {
      throw new RendererUnavailableError('The deep offline path pipeline could not be compiled.');
    }

    let tileIndex = 0;
    for (let tileY = 0; tileY < height; tileY += tileSize) {
      for (let tileX = 0; tileX < width; tileX += tileSize) {
        options.signal?.throwIfAborted();
        const localWidth = Math.min(tileSize, width - tileX);
        const localHeight = Math.min(tileSize, height - tileY);
        this.resizeResources(localWidth, localHeight, false);
        const resources = this.requireResources();
        const referenceContext = await this.prepareLandscapeReference(
          qualityRequest,
          qualityConfiguration.effectiveIterations,
          deepResolutionDecision,
          options.signal,
        );
        device.queue.writeBuffer(
          resources.traceUniform,
          0,
          createTraceUniformData(qualityRequest, {
            width: localWidth,
            height: localHeight,
            fullWidth: width,
            fullHeight: height,
            tileX,
            tileY,
            sampleIndex: 0,
            phase: 0,
            deepArithmeticEnabled: deepResolutionDecision.enabled,
            ...referenceContext,
          }),
        );
        device.queue.writeBuffer(
          resources.presentUniform,
          0,
          createPresentUniformData(qualityRequest.settings.exposure),
        );
        const geometryEncoder = device.createCommandEncoder({ label: `Offline tile ${tileIndex + 1} geometry` });
        geometryEncoder.clearBuffer(resources.history);
        geometryEncoder.clearBuffer(resources.moments);
        geometryEncoder.clearBuffer(resources.transportAov);
        const geometryPass = geometryEncoder.beginComputePass({ label: 'Offline primary G-buffer' });
        geometryPass.setPipeline(pipelines.flight);
        geometryPass.setBindGroup(0, resources.flightBindGroup);
        geometryPass.dispatchWorkgroups(
          divideRoundUp(localWidth, WORKGROUP_SIZE),
          divideRoundUp(localHeight, WORKGROUP_SIZE),
        );
        geometryPass.end();
        device.queue.submit([geometryEncoder.finish()]);

        let achievedSamples = 0;
        let lastConvergenceCheckSamples = 0;
        let latestEstimate: TileConvergenceEstimate | null = null;
        let tileStopReason: TiledFrameStopReason = adaptiveEnabled
          ? 'maximum-samples'
          : 'fixed-samples';
        while (achievedSamples < sampleLimit) {
          options.signal?.throwIfAborted();
          const batch = Math.min(OFFLINE_SAMPLE_BATCH, sampleLimit - achievedSamples);
          device.queue.writeBuffer(
            resources.traceUniform,
            0,
            createTraceUniformData(qualityRequest, {
              width: localWidth,
              height: localHeight,
              fullWidth: width,
              fullHeight: height,
              tileX,
              tileY,
              sampleIndex: achievedSamples,
              phase: 0,
              offlineBatch: batch,
              deepArithmeticEnabled: deepResolutionDecision.enabled,
              ...referenceContext,
            }),
          );
          const encoder = device.createCommandEncoder({ label: 'Offline indirect sample batch' });
          const pass = encoder.beginComputePass();
          pass.setPipeline(offlinePipeline);
          pass.setBindGroup(0, resources.offlineBindGroup);
          pass.dispatchWorkgroups(
            divideRoundUp(localWidth, WORKGROUP_SIZE),
            divideRoundUp(localHeight, WORKGROUP_SIZE),
          );
          pass.end();
          device.queue.submit([encoder.finish()]);
          achievedSamples += batch;

          const reachedMinimum = adaptivePolicy !== null
            && achievedSamples >= adaptivePolicy.minimumSamplesPerPixel;
          const convergenceCheckDue = reachedMinimum && (
            lastConvergenceCheckSamples < adaptivePolicy.minimumSamplesPerPixel
            || achievedSamples - lastConvergenceCheckSamples
              >= OFFLINE_CONVERGENCE_INTERVAL_SAMPLES
            || achievedSamples >= sampleLimit
          );
          const progressDue = achievedSamples % OFFLINE_PROGRESS_INTERVAL_SAMPLES === 0
            || achievedSamples >= sampleLimit
            || convergenceCheckDue;
          if (convergenceCheckDue) {
            latestEstimate = await this.readTileConvergenceEstimate(
              resources,
              localWidth,
              localHeight,
              achievedSamples,
            );
            lastConvergenceCheckSamples = achievedSamples;
          } else if (progressDue) {
            await device.queue.onSubmittedWorkDone();
          }
          if (progressDue) {
            options.onProgress?.({
              tileIndex,
              tileCount,
              completedSamples: achievedSamples,
              totalSamples: sampleLimit,
            });
          }

          if (adaptivePolicy !== null) {
            const decision = decideAdaptiveConvergence({
              samplesPerPixel: achievedSamples,
              elapsedMs: now() - frameStartedAt,
              standardError: convergenceCheckDue
                ? latestEstimate?.standardError
                : undefined,
            }, adaptivePolicy);
            if (!decision.shouldContinue) {
              tileStopReason = tiledFrameStopReason(decision.reason);
              break;
            }
          }
        }

        if (latestEstimate === null || latestEstimate.achievedSamples !== achievedSamples) {
          latestEstimate = await this.readTileConvergenceEstimate(
            resources,
            localWidth,
            localHeight,
            achievedSamples,
          );
        }
        completedTileQualities.push({ ...latestEstimate, stopReason: tileStopReason });

        const denoiseEncoder = device.createCommandEncoder({
          label: 'Offline edge-aware denoise',
        });
        const denoise = denoiseEncoder.beginComputePass({
          label: 'Offline edge-aware denoise',
        });
        denoise.setPipeline(pipelines.denoise);
        denoise.setBindGroup(0, resources.denoiseBindGroup);
        denoise.dispatchWorkgroups(
          divideRoundUp(localWidth, WORKGROUP_SIZE),
          divideRoundUp(localHeight, WORKGROUP_SIZE),
        );
        denoise.end();
        device.queue.submit([denoiseEncoder.finish()]);

        const tilePixels = await this.capturePixels(qualityRequest.settings.exposure);
        for (let row = 0; row < localHeight; row += 1) {
          const sourceStart = row * localWidth * 4;
          const targetStart = ((tileY + row) * width + tileX) * 4;
          output.set(tilePixels.subarray(sourceStart, sourceStart + localWidth * 4), targetStart);
        }
        tileIndex += 1;
      }
    }
    this.invalidate();
    const quality = summarizeTiledFrameQuality(
      completedTileQualities,
      adaptivePolicy,
      samplesPerPixel,
      now() - frameStartedAt,
    );
    const image = new ImageData(output, width, height);
    Object.defineProperty(image, 'quality', {
      configurable: false,
      enumerable: true,
      writable: false,
      value: quality,
    });
    return image as TiledFrameImage;
  }

  private async readTileConvergenceEstimate(
    resources: ResourceSet,
    width: number,
    height: number,
    submittedSamples: number,
  ): Promise<TileConvergenceEstimate> {
    const device = this.requireDevice();
    const pixelCount = width * height;
    const byteSize = pixelCount * RECORD_BYTES_PER_PIXEL;
    const readback = device.createBuffer({
      label: 'Offline convergence moments readback',
      size: byteSize * 2,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    try {
      const encoder = device.createCommandEncoder({
        label: 'Read offline convergence moments',
      });
      encoder.copyBufferToBuffer(resources.history, 0, readback, 0, byteSize);
      encoder.copyBufferToBuffer(resources.moments, 0, readback, byteSize, byteSize);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const mapped = readback.getMappedRange();
      const history = new Float32Array(mapped, 0, pixelCount * 4);
      const moments = new Float32Array(mapped, byteSize, pixelCount * 4);
      return estimateTileConvergence(history, moments, submittedSamples);
    } finally {
      if (readback.mapState === 'mapped') {
        readback.unmap();
      }
      readback.destroy();
    }
  }

  private async performCapture(options: CaptureOptions): Promise<Blob> {
    const pixels = await this.capturePixels(options.exposure ?? this.lastExposure);
    return encodePng(pixels, this.width, this.height);
  }

  private async capturePixels(exposure: number): Promise<Uint8ClampedArray> {
    const device = this.requireDevice();
    const pipelines = this.requirePipelines();
    const resources = this.requireResources();
    const bytesPerRow = alignTo(this.width * 4, 256);
    const captureTexture = device.createTexture({
      label: 'Tone-mapped staging texture',
      size: [this.width, this.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const readback = device.createBuffer({
      label: 'Tone-mapped readback',
      size: bytesPerRow * this.height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const captureUniform = device.createBuffer({
      label: 'Capture exposure uniform',
      size: PRESENT_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    try {
      device.queue.writeBuffer(captureUniform, 0, createPresentUniformData(exposure));
      const bindGroup = device.createBindGroup({
        label: 'Capture bindings',
        layout: pipelines.capture.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: resources.displayView },
          { binding: 1, resource: captureTexture.createView() },
          { binding: 2, resource: { buffer: captureUniform } },
        ],
      });
      const encoder = device.createCommandEncoder({ label: 'Tone-map readback' });
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipelines.capture);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(
        divideRoundUp(this.width, WORKGROUP_SIZE),
        divideRoundUp(this.height, WORKGROUP_SIZE),
      );
      pass.end();
      encoder.copyTextureToBuffer(
        { texture: captureTexture },
        { buffer: readback, bytesPerRow, rowsPerImage: this.height },
        [this.width, this.height],
      );
      device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();
      await readback.mapAsync(GPUMapMode.READ);
      const mapped = new Uint8Array(readback.getMappedRange());
      const pixels = new Uint8ClampedArray(this.width * this.height * 4);
      const packedRowBytes = this.width * 4;
      for (let row = 0; row < this.height; row += 1) {
        const sourceOffset = row * bytesPerRow;
        pixels.set(mapped.subarray(sourceOffset, sourceOffset + packedRowBytes), row * packedRowBytes);
      }
      return pixels;
    } finally {
      if (readback.mapState === 'mapped') {
        readback.unmap();
      }
      readback.destroy();
      captureUniform.destroy();
      captureTexture.destroy();
    }
  }

  private replaceResources(resources: ResourceSet): void {
    this.destroyResources();
    this.resources = resources;
    this.uploadedReferenceKey = '';
  }

  private destroyResources(): void {
    this.resources?.history.destroy();
    this.resources?.geometry.destroy();
    this.resources?.moments.destroy();
    this.resources?.transportAov.destroy();
    this.resources?.landscapeReference.destroy();
    this.resources?.display.destroy();
    this.resources?.traceUniform.destroy();
    this.resources?.presentUniform.destroy();
    this.resources = null;
  }

  /** Build only the one-dimensional exact reference orbit; all pixels remain GPU work. */
  private async prepareLandscapeReference(
    request: RenderRequest,
    maxIterations: number,
    decision: DeepResolutionDecision,
    signal?: AbortSignal,
  ): Promise<LandscapeReferenceContext> {
    const disabled: LandscapeReferenceContext = {
      landscapeReferenceLength: 0,
      landscapeReferenceEnabled: false,
    };
    this.cancelLandscapeReferencePreparation();
    this.landscapeReferenceState = 'not-needed';
    if (
      request.mode === 'flight'
      || request.scene.kind !== 'mandelbrot-landscape'
      || !decision.enabled
      || decision.method !== 'mandelbrot-perturbation'
      || decision.token?.method !== 'mandelbrot-perturbation'
    ) {
      return disabled;
    }
    if (!this.deepPrecisionAvailable) {
      this.landscapeReferenceState = 'unavailable';
      this.lastDeepResolutionDecision = markReferenceBuildFailed(decision);
      return disabled;
    }

    const controller = new AbortController();
    this.landscapeReferenceAbortController = controller;
    const forwardAbort = (): void => controller.abort(signal?.reason);
    if (signal?.aborted) {
      forwardAbort();
    } else {
      signal?.addEventListener('abort', forwardAbort, { once: true });
    }

    try {
      const token = decision.token;
      const domain = token.domain;
      const referenceIterations = Math.min(
        MAX_REFERENCE_SAMPLES - 1,
        maxIterations,
        domain.orbit.completeIterations,
      );
      const orbit = await this.referenceOrbitProvider.buildReferenceOrbit({
        center: domain.center,
        maxIterations: referenceIterations,
        scale: domain.targetScale,
        precisionBits: domain.orbit.precisionBits,
        escapeRadius: domain.orbit.escapeRadius,
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      const packed = orbit.splitFloat32?.valuesHiLo;
      const sampleLength = Math.min(
        MAX_REFERENCE_SAMPLES,
        orbit.completeIterations + 1,
        referenceIterations + 1,
      );
      if (!packed || sampleLength < 2) {
        this.landscapeReferenceState = 'unavailable';
        this.lastDeepResolutionDecision = markReferenceBuildFailed(decision);
        return disabled;
      }
      const key = `${token.tokenId}:${orbit.metadata?.cacheKey ?? domain.orbit.cacheKey}`;
      if (key !== this.uploadedReferenceKey) {
        const upload = new Float32Array(sampleLength * 4);
        upload.set(packed.subarray(0, sampleLength * 4));
        this.requireDevice().queue.writeBuffer(
          this.requireResources().landscapeReference,
          0,
          upload,
        );
        this.uploadedReferenceKey = key;
      }
      this.landscapeReferenceState = 'active';
      return {
        landscapeReferenceLength: sampleLength,
        landscapeReferenceEnabled: true,
      };
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        throw asAbortError(error);
      }
      // A scale beyond the configured precision budget stays navigable via
      // the bounded proxy and is explicitly not labelled as deep precision.
      this.landscapeReferenceState = 'unavailable';
      this.lastDeepResolutionDecision = markReferenceBuildFailed(decision);
      return disabled;
    } finally {
      signal?.removeEventListener('abort', forwardAbort);
      if (this.landscapeReferenceAbortController === controller) {
        this.landscapeReferenceAbortController = null;
      }
    }
  }

  private cancelLandscapeReferencePreparation(): void {
    this.landscapeReferenceAbortController?.abort('superseded renderer work');
  }

  private makeResult(
    submitted: boolean,
    mode: RendererMode,
    reason?: RenderFrameResult['reason'],
  ): RenderFrameResult {
    const normalized = this.lastRequest ? normalizeTraceSettings(this.lastRequest) : null;
    const effectiveEpsilon = Math.max(
      this.lastPrecision.precisionFloorWorld,
      Math.min(normalized?.hitEpsilon ?? 0.0005, this.lastPrecision.pixelWorldSize * 0.25),
    );
    return {
      submitted,
      mode,
      phase: this.phase,
      samples: this.samples,
      width: this.width,
      height: this.height,
      gpuLatencyMs: this.latencyMs,
      geometryStatus: this.geometryStatus,
      precisionTier: this.reportedPrecisionTier,
      effectiveEpsilon,
      pixelWorldSize: this.lastPrecision.pixelWorldSize,
      magnification: this.lastPrecision.magnification,
      sceneKind: this.lastRequest?.scene.kind ?? 'mandelbulb',
      labView: this.lastRequest?.scene.labView ?? 'beauty',
      pathCountHigh: Math.floor(this.samples / 0x1_0000_0000),
      deepResolutionStatus: this.lastDeepResolutionDecision.status,
      deepResolutionReason: this.lastDeepResolutionDecision.reason,
      deepResolutionRevision: this.lastDeepResolutionDecision.token?.revision ?? null,
      ...(reason ? { reason } : {}),
    };
  }

  private requireReady(): void {
    if (this.disposed) {
      throw new RendererUnavailableError('The renderer has been disposed.');
    }
    if (!this.initialized || this.recovering) {
      throw new RendererUnavailableError(
        this.recovering ? 'The GPU device is recovering.' : 'The renderer is not initialized.',
      );
    }
  }

  private requireAdapter(): GPUAdapter {
    if (!this.adapter) {
      throw new RendererUnavailableError('No WebGPU adapter is active.');
    }
    return this.adapter;
  }

  private requireDevice(): GPUDevice {
    if (!this.device) {
      throw new RendererUnavailableError('No WebGPU device is active.');
    }
    return this.device;
  }

  private requireContext(): GPUCanvasContext {
    if (!this.context) {
      throw new RendererUnavailableError('No WebGPU canvas context is active.');
    }
    return this.context;
  }

  private requirePipelines(): PipelineSet {
    if (!this.pipelines) {
      throw new RendererUnavailableError('WebGPU pipelines are not initialized.');
    }
    return this.pipelines;
  }

  private requireResources(): ResourceSet {
    if (!this.resources) {
      throw new RendererUnavailableError('Render targets are not allocated.');
    }
    return this.resources;
  }
}

async function createPipelines(
  device: GPUDevice,
  canvasFormat: GPUTextureFormat,
): Promise<PipelineSet> {
  const traceModule = await createShaderModule(device, 'Mandelbulb trace shader', TRACE_SHADER);
  const presentModule = await createShaderModule(device, 'ACES presentation shader', PRESENT_SHADER);
  const captureModule = await createShaderModule(device, 'PNG capture shader', CAPTURE_SHADER);
  device.pushErrorScope('validation');
  try {
    // Some WebGPU software adapters serialize backend compilation internally.
    // Submitting every large trace variant concurrently can therefore starve
    // all of them and leave startup unresolved. Sequential creation is quick on
    // native drivers and keeps the SwiftShader fallback deterministic.
    const progressive = await computePipeline(
      device,
      traceModule,
      'Progressive path trace pipeline',
      'trace_progressive',
      { ENABLE_TRIPLE_SINGLE: 0 },
    );
    const offline = await computePipeline(
      device,
      traceModule,
      'Offline path trace pipeline',
      'trace_offline',
      { ENABLE_TRIPLE_SINGLE: 0 },
    );
    const flight = await computePipeline(
      device,
      traceModule,
      'Flight preview pipeline',
      'trace_flight',
    );
    const geometry = await computePipeline(
      device,
      traceModule,
      'Visible geometry pipeline',
      'trace_geometry',
    );
    const shadeCached = await computePipeline(
      device,
      traceModule,
      'Cached surface shading pipeline',
      'shade_cached_geometry',
    );
    const denoise = await computePipeline(
      device,
      traceModule,
      'Edge-aware denoise pipeline',
      'denoise_display',
    );
    const clear = await computePipeline(
      device,
      traceModule,
      'Display clear pipeline',
      'clear_display',
    );
    const precisionTest = await computePipeline(
      device,
      traceModule,
      'Deep precision self-test pipeline',
      'precision_self_test',
    );
    const present = await device.createRenderPipelineAsync({
      label: 'ACES presentation pipeline',
      layout: 'auto',
      vertex: { module: presentModule, entryPoint: 'vertex_main' },
      fragment: {
        module: presentModule,
        entryPoint: 'fragment_main',
        targets: [{ format: canvasFormat }],
      },
      primitive: { topology: 'triangle-list' },
    });
    const capture = await computePipeline(
      device,
      captureModule,
      'PNG capture pipeline',
      'capture_main',
    );
    const validationError = await device.popErrorScope();
    if (validationError) {
      throw new Error(`WebGPU pipeline validation failed: ${validationError.message}`);
    }
    // Triple-single path entry points are optional and expensive to optimize on
    // software adapters. Compile them in sequence only when G authorizes that
    // tier, keeping ordinary navigation and settings responsive at startup.
    const deepProgressive = lazyComputePipeline(() => computePipeline(
      device,
      traceModule,
      'Deep progressive path trace pipeline',
      'trace_progressive',
    ));
    const deepOffline = lazyComputePipeline(async () => {
      await deepProgressive.load();
      return computePipeline(
        device,
        traceModule,
        'Deep offline path trace pipeline',
        'trace_offline',
      );
    });
    return {
      progressive,
      offline,
      deepProgressive,
      deepOffline,
      flight,
      geometry,
      shadeCached,
      denoise,
      clear,
      precisionTest,
      present,
      capture,
    };
  } catch (error) {
    await device.popErrorScope().catch(() => null);
    throw error;
  }
}

function computePipeline(
  device: GPUDevice,
  module: GPUShaderModule,
  label: string,
  entryPoint: string,
  constants?: Record<string, number>,
): Promise<GPUComputePipeline> {
  return device.createComputePipelineAsync({
    label,
    layout: 'auto',
    compute: { module, entryPoint, ...(constants === undefined ? {} : { constants }) },
  });
}

function requiresDeepMandelbulbPath(
  request: RenderRequest,
  precision: PrecisionPolicy,
): boolean {
  return request.scene.kind === 'mandelbulb'
    && (precision.tier === 'triple-single' || precision.tier === 'limit');
}

function lazyComputePipeline(
  factory: () => Promise<GPUComputePipeline>,
): LazyComputePipeline {
  let pending: Promise<GPUComputePipeline | null> | null = null;
  const lazy: LazyComputePipeline = {
    current: null,
    load(): Promise<GPUComputePipeline | null> {
      pending ??= factory().then(
        (pipeline) => {
          lazy.current = pipeline;
          return pipeline;
        },
        () => null,
      );
      return pending;
    },
  };
  return lazy;
}

async function createShaderModule(
  device: GPUDevice,
  label: string,
  code: string,
): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const compilation = await module.getCompilationInfo();
  const errors = compilation.messages.filter((message) => message.type === 'error');
  if (errors.length > 0) {
    throw new ShaderCompilationError(label, errors);
  }
  return module;
}

async function runPrecisionSelfTest(
  device: GPUDevice,
  pipeline: GPUComputePipeline,
): Promise<boolean> {
  const output = device.createBuffer({
    label: 'Deep precision self-test output',
    size: 96,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readback = device.createBuffer({
    label: 'Deep precision self-test readback',
    size: 96,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  try {
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 4, resource: { buffer: output } }],
    });
    const encoder = device.createCommandEncoder({ label: 'Deep precision self-test' });
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(output, 0, readback, 0, 96);
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    await readback.mapAsync(GPUMapMode.READ);
    const values = new Float32Array(readback.getMappedRange().slice(0));
    const reconstructed = [
      (values[0] ?? 0) + (values[1] ?? 0) + (values[2] ?? 0),
      (values[3] ?? 0) + (values[4] ?? 0) + (values[5] ?? 0),
      (values[6] ?? 0) + (values[7] ?? 0) + (values[8] ?? 0),
    ] as const;
    const expected = precisionOracle();
    const finite = reconstructed.every(Number.isFinite);
    const error = Math.max(...reconstructed.map((value, index) => Math.abs(value - (expected[index] ?? 0))));
    const retained = (values[12] ?? 0) + (values[13] ?? 0) + (values[14] ?? 0);
    const expectedRetained = 2 ** -25 + 2 ** -50;
    const retainedError = Math.abs(retained - expectedRetained);
    const multiplied = (values[16] ?? 0) + (values[17] ?? 0) + (values[18] ?? 0);
    const expectedMultiplied = 2 * expectedRetained + expectedRetained ** 2;
    const multipliedError = Math.abs(multiplied - expectedMultiplied);
    const retainedSquared = (values[20] ?? 0) + (values[21] ?? 0) + (values[22] ?? 0);
    const retainedSquaredError = Math.abs(retainedSquared - expectedRetained ** 2);
    return finite
      && values[9] === 62
      && values[10] === 1
      && values[15] === 1
      && values[19] === 1
      && values[23] === 1
      && (values[13] ?? 0) !== 0
      && (values[21] ?? 0) !== 0
      && error < 2e-7
      && retainedError < 1e-20
      && multipliedError < 1e-18
      && retainedSquaredError < 1e-28;
  } catch {
    return false;
  } finally {
    if (readback.mapState === 'mapped') {
      readback.unmap();
    }
    output.destroy();
    readback.destroy();
  }
}

function precisionOracle(): readonly [number, number, number] {
  const point: [number, number, number] = [
    0.25 + 1e-8 + 1e-16,
    -0.3 - 2e-8 - 2e-16,
    0.1 + 3e-8 + 3e-16,
  ];
  let orbit: [number, number, number] = [...point];
  for (let iteration = 0; iteration < 3; iteration += 1) {
    const powered = canonicalMandelbulbPower(orbit, 8);
    orbit = [powered[0] + point[0], powered[1] + point[1], powered[2] + point[2]];
  }
  return orbit;
}

async function encodePng(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<Blob> {
  const imagePixels = new Uint8ClampedArray(new ArrayBuffer(pixels.byteLength));
  imagePixels.set(pixels);
  const image = new ImageData(imagePixels, width, height);
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not create a 2D context for PNG encoding.');
    }
    context.putImageData(image, 0, 0);
    return canvas.convertToBlob({ type: 'image/png' });
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Could not create a 2D context for PNG encoding.');
  }
  context.putImageData(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('The browser failed to encode the PNG.'));
      }
    }, 'image/png');
  });
}

function navigationProbePixels(width: number, height: number): readonly (readonly [number, number])[] {
  const centerX = Math.floor(width / 2);
  const centerY = Math.floor(height / 2);
  const radiusX = Math.max(1, Math.floor(width * 0.12));
  const radiusY = Math.max(1, Math.floor(height * 0.12));
  const candidates = [
    [centerX, centerY],
    [centerX - radiusX, centerY],
    [centerX + radiusX, centerY],
    [centerX, centerY - radiusY],
    [centerX, centerY + radiusY],
    [centerX - radiusX, centerY - radiusY],
    [centerX + radiusX, centerY + radiusY],
  ] as const;
  const seen = new Set<string>();
  const pixels: [number, number][] = [];
  for (const [candidateX, candidateY] of candidates) {
    const x = Math.min(width - 1, Math.max(0, candidateX));
    const y = Math.min(height - 1, Math.max(0, candidateY));
    const key = `${x}:${y}`;
    if (!seen.has(key)) {
      seen.add(key);
      pixels.push([x, y]);
    }
  }
  return pixels;
}

function cameraRayDirection(
  request: RenderRequest,
  pixelX: number,
  pixelY: number,
  width: number,
  height: number,
): [number, number, number] {
  const pose = request.viewBasis ?? getCameraPose(request.camera);
  const tangent = Math.tan(normalizeTraceSettings(request).fovDegrees * Math.PI / 360);
  const ndcX = ((pixelX + 0.5) / Math.max(1, width)) * 2 - 1;
  const ndcY = -(((pixelY + 0.5) / Math.max(1, height)) * 2 - 1);
  const x = pose.forward[0]
    + pose.right[0] * ndcX * width / Math.max(1, height) * tangent
    + pose.up[0] * ndcY * tangent;
  const y = pose.forward[1]
    + pose.right[1] * ndcX * width / Math.max(1, height) * tangent
    + pose.up[1] * ndcY * tangent;
  const z = pose.forward[2]
    + pose.right[2] * ndcX * width / Math.max(1, height) * tangent
    + pose.up[2] * ndcY * tangent;
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

function decodeOctahedral(packed: number): [number, number, number] {
  const signed = (value: number): number => {
    const integer = value > 0x7fff ? value - 0x1_0000 : value;
    return Math.max(-1, integer / 0x7fff);
  };
  let x = signed(packed & 0xffff);
  let y = signed((packed >>> 16) & 0xffff);
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) {
    const oldX = x;
    x = (1 - Math.abs(y)) * Math.sign(oldX || 1);
    y = (1 - Math.abs(oldX)) * Math.sign(y || 1);
  }
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

function tiledFrameStopReason(
  reason: AdaptiveConvergenceReason,
): Exclude<TiledFrameStopReason, 'fixed-samples'> {
  if (reason === 'continue') {
    throw new Error('A continuing convergence decision has no stop reason.');
  }
  return reason;
}

function estimateTileConvergence(
  history: Float32Array,
  moments: Float32Array,
  submittedSamples: number,
): TileConvergenceEstimate {
  if (
    history.length !== moments.length
    || history.length === 0
    || history.length % 4 !== 0
  ) {
    throw new RangeError('Convergence history and moments must contain matching vec4 records.');
  }
  const pixelCount = history.length / 4;
  let achievedSamples = submittedSamples;
  let varianceSum = 0;
  let standardErrorSquareSum = 0;
  let validPixelCount = 0;
  let invalid = false;
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    const offset = pixel * 4;
    const sampleCount = history[offset + 3] ?? Number.NaN;
    const variance = moments[offset + 2] ?? Number.NaN;
    if (
      !Number.isFinite(sampleCount)
      || sampleCount < 1
      || !Number.isFinite(variance)
      || variance < 0
    ) {
      invalid = true;
      continue;
    }
    achievedSamples = Math.min(achievedSamples, Math.floor(sampleCount));
    varianceSum += variance;
    standardErrorSquareSum += variance / sampleCount;
    validPixelCount += 1;
  }
  if (invalid || validPixelCount !== pixelCount) {
    return Object.freeze({
      achievedSamples: 0,
      variance: Number.MAX_VALUE,
      standardError: Math.sqrt(Number.MAX_VALUE),
      pixelCount,
    });
  }
  return Object.freeze({
    achievedSamples,
    variance: varianceSum / pixelCount,
    standardError: Math.sqrt(standardErrorSquareSum / pixelCount),
    pixelCount,
  });
}

function summarizeTiledFrameQuality(
  tiles: readonly CompletedTileQuality[],
  policy: AdaptiveConvergencePolicy | null,
  fixedSamplesPerPixel: number,
  elapsedMs: number,
): TiledFrameQualityMetadata {
  if (tiles.length === 0) {
    throw new Error('A tiled frame must contain at least one completed tile.');
  }
  const totalPixels = tiles.reduce((sum, tile) => sum + tile.pixelCount, 0);
  const achievedSamples = tiles.reduce(
    (minimum, tile) => Math.min(minimum, tile.achievedSamples),
    Number.MAX_SAFE_INTEGER,
  );
  const variance = tiles.reduce(
    (sum, tile) => sum + tile.variance * (tile.pixelCount / totalPixels),
    0,
  );
  const standardError = tiles.reduce(
    (rootSquareSum, tile) => Math.hypot(
      rootSquareSum,
      tile.standardError * Math.sqrt(tile.pixelCount / totalPixels),
    ),
    0,
  );
  let stopReason: TiledFrameStopReason = 'fixed-samples';
  if (policy !== null) {
    if (tiles.some((tile) => tile.stopReason === 'time-budget')) {
      stopReason = 'time-budget';
    } else if (tiles.some((tile) => tile.stopReason === 'maximum-samples')) {
      stopReason = 'maximum-samples';
    } else {
      stopReason = 'standard-error';
    }
  }
  return Object.freeze({
    achievedSamples,
    variance,
    standardError,
    stopReason,
    elapsedMs: Math.max(0, elapsedMs),
    converged: stopReason === 'standard-error',
    minimumSamplesPerPixel: policy?.minimumSamplesPerPixel ?? fixedSamplesPerPixel,
    maximumSamplesPerPixel: policy?.maximumSamplesPerPixel ?? fixedSamplesPerPixel,
    standardErrorThreshold: policy?.standardErrorThreshold ?? null,
  });
}

function alignTo(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}

function divideRoundUp(value: number, divisor: number): number {
  return Math.ceil(value / divisor);
}

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isAbortError(error: unknown): error is Error {
  return error instanceof Error && error.name === 'AbortError';
}

function asAbortError(error: unknown): Error {
  if (isAbortError(error)) {
    return error;
  }
  const aborted = new Error('Reference-orbit preparation was aborted.');
  aborted.name = 'AbortError';
  return aborted;
}
