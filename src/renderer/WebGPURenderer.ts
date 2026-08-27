import { CAPTURE_SHADER, PRESENT_SHADER, TRACE_SHADER } from '../shaders';
import {
  createPresentUniformData,
  createTraceSignature,
  createTraceUniformData,
  fitRenderSize,
  normalizeTraceSettings,
  PRESENT_UNIFORM_SIZE,
  TRACE_UNIFORM_SIZE,
} from './uniforms';
import {
  RendererAllocationError,
  RendererUnavailableError,
  ShaderCompilationError,
  type CaptureOptions,
  type RenderFrameResult,
  type RendererMode,
  type RendererOptions,
  type RendererTelemetry,
  type RenderRequest,
} from './types';

interface PipelineSet {
  readonly progressive: GPUComputePipeline;
  readonly flight: GPUComputePipeline;
  readonly clear: GPUComputePipeline;
  readonly present: GPURenderPipeline;
  readonly capture: GPUComputePipeline;
}

interface ResourceSet {
  readonly history: GPUBuffer;
  readonly display: GPUTexture;
  readonly displayView: GPUTextureView;
  readonly traceUniform: GPUBuffer;
  readonly presentUniform: GPUBuffer;
  readonly progressiveBindGroup: GPUBindGroup;
  readonly flightBindGroup: GPUBindGroup;
  readonly clearBindGroup: GPUBindGroup;
  readonly presentBindGroup: GPUBindGroup;
}

const WORKGROUP_SIZE = 8;
const PHASE_GRID_SIZE = 2;
const HISTORY_BYTES_PER_PIXEL = 4 * Float32Array.BYTES_PER_ELEMENT;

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
  private samples = 0;
  private generation = 0;
  private needsClear = true;
  private lastMode: RendererMode = 'flight';
  private lastTraceSignature = '';
  private lastExposure = 1;
  private latencyMs = 0;

  public constructor(canvas: HTMLCanvasElement, options: RendererOptions = {}) {
    this.canvas = canvas;
    this.options = options;
  }

  public static isSupported(): boolean {
    return typeof navigator !== 'undefined' && navigator.gpu !== undefined;
  }

  public static async create(canvas: HTMLCanvasElement, options: RendererOptions = {}): Promise<WebGPURenderer> {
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

  public get telemetry(): RendererTelemetry {
    return {
      mode: this.lastMode,
      width: this.width,
      height: this.height,
      phase: this.phase,
      samples: this.samples,
      gpuLatencyMs: this.latencyMs,
      busy: this.busy,
    };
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

  /**
   * Resize using physical pixels. Oversized dimensions are reduced while
   * retaining aspect ratio, both for predictable cost and GPU-limit safety.
   */
  public resize(width: number, height: number): readonly [number, number] {
    const device = this.requireDevice();
    const adapter = this.requireAdapter();
    const [fittedWidth, fittedHeight] = fitRenderSize(width, height);
    const maximumDimension = device.limits.maxTextureDimension2D;

    if (fittedWidth > maximumDimension || fittedHeight > maximumDimension) {
      throw new RendererAllocationError(
        `Requested ${fittedWidth}×${fittedHeight}, but this GPU supports at most ${maximumDimension} pixels per texture dimension.`,
      );
    }

    const historyBytes = fittedWidth * fittedHeight * HISTORY_BYTES_PER_PIXEL;
    const maximumStorageBytes = Math.min(
      Number(adapter.limits.maxStorageBufferBindingSize),
      Number(device.limits.maxBufferSize),
    );
    if (historyBytes > maximumStorageBytes) {
      throw new RendererAllocationError(
        `The ${Math.ceil(historyBytes / 1_048_576)} MiB accumulation buffer exceeds this GPU's storage-buffer limit.`,
      );
    }

    if (this.resources && fittedWidth === this.width && fittedHeight === this.height) {
      return [this.width, this.height];
    }

    this.width = fittedWidth;
    this.height = fittedHeight;
    this.canvas.width = fittedWidth;
    this.canvas.height = fittedHeight;
    this.replaceResources(this.createResources(fittedWidth, fittedHeight));
    this.invalidate();
    return [this.width, this.height];
  }

  public resizeToDisplaySize(renderScale = 1, pixelRatio = globalThis.devicePixelRatio ?? 1): readonly [number, number] {
    const scale = Math.max(0.1, Math.min(1, Number.isFinite(renderScale) ? renderScale : 1));
    const ratio = Math.max(0.5, Math.min(4, Number.isFinite(pixelRatio) ? pixelRatio : 1));
    const cssWidth = this.canvas.clientWidth || this.canvas.width || 1;
    const cssHeight = this.canvas.clientHeight || this.canvas.height || 1;
    return this.resize(cssWidth * ratio * scale, cssHeight * ratio * scale);
  }

  /** Clear progressive history before the next submission. */
  public invalidate(): void {
    this.generation += 1;
    this.phase = 0;
    this.samples = 0;
    this.needsClear = true;
  }

  public async render(request: RenderRequest): Promise<RenderFrameResult> {
    this.requireReady();
    if (this.activeWork) {
      const active = this.activeWork;
      await active;
      return this.makeResult(false, request.mode, 'busy');
    }

    const work = this.performRender(request);
    const marker = work.then(
      () => undefined,
      () => undefined,
    );
    this.activeWork = marker;
    try {
      return await work;
    } finally {
      if (this.activeWork === marker) {
        this.activeWork = null;
      }
    }
  }

  /** Alias used by animation-loop schedulers. */
  public renderFrame(request: RenderRequest): Promise<RenderFrameResult> {
    return this.render(request);
  }

  /**
   * Tone-map the current HDR display texture and return a lossless PNG. The
   * readback is serialized with rendering, preserving the one-submission rule.
   */
  public async capturePng(options: CaptureOptions = {}): Promise<Blob> {
    this.requireReady();
    while (this.activeWork) {
      await this.activeWork;
    }

    const work = this.performCapture(options);
    const marker = work.then(
      () => undefined,
      () => undefined,
    );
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

  private async setupDevice(recovered: boolean): Promise<void> {
    const gpu = navigator.gpu;
    const adapter = await gpu.requestAdapter({ powerPreference: this.options.powerPreference ?? 'high-performance' });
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
    this.context?.configure({
      device,
      format,
      alphaMode: 'opaque',
    });
    device.lost.then((info) => this.handleDeviceLoss(device, info)).catch(() => undefined);

    if (recovered) {
      this.replaceResources(this.createResources(this.width, this.height));
      this.invalidate();
    }
  }

  private async handleDeviceLoss(lostDevice: GPUDevice, info: GPUDeviceLostInfo): Promise<void> {
    if (this.disposed || this.device !== lostDevice) {
      return;
    }

    this.initialized = false;
    this.options.onStatus?.({ type: 'device-lost', message: info.message || 'The GPU device was lost.' });
    this.destroyResources();
    this.device = null;
    this.pipelines = null;

    if (this.recoveryAttempts >= 1) {
      const error = new RendererUnavailableError('The WebGPU device was lost again after automatic recovery.');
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
      const normalized = asError(error);
      this.options.onStatus?.({ type: 'error', error: normalized });
    } finally {
      this.recovering = false;
    }
  }

  private createResources(width: number, height: number): ResourceSet {
    const device = this.requireDevice();
    const pipelines = this.requirePipelines();
    const history = device.createBuffer({
      label: 'RGBA32F progressive mean and sample history',
      size: width * height * HISTORY_BYTES_PER_PIXEL,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const display = device.createTexture({
      label: 'RGBA16F path tracing display',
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
    const progressiveEntries: readonly GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: traceUniform } },
      { binding: 1, resource: { buffer: history } },
      { binding: 2, resource: displayView },
    ];
    // Auto-layout omits history for entry points that never access it.
    const displayOnlyEntries: readonly GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: traceUniform } },
      { binding: 2, resource: displayView },
    ];

    return {
      history,
      display,
      displayView,
      traceUniform,
      presentUniform,
      progressiveBindGroup: device.createBindGroup({
        label: 'Progressive trace bindings',
        layout: pipelines.progressive.getBindGroupLayout(0),
        entries: progressiveEntries,
      }),
      flightBindGroup: device.createBindGroup({
        label: 'Flight trace bindings',
        layout: pipelines.flight.getBindGroupLayout(0),
        entries: displayOnlyEntries,
      }),
      clearBindGroup: device.createBindGroup({
        label: 'Display clear bindings',
        layout: pipelines.clear.getBindGroupLayout(0),
        entries: displayOnlyEntries,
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
    const queue = device.queue;
    const normalized = normalizeTraceSettings(request);
    const signature = createTraceSignature(request);

    if (request.mode === 'converging' && (this.lastMode !== 'converging' || signature !== this.lastTraceSignature)) {
      this.invalidate();
    }
    this.lastMode = request.mode;
    this.lastTraceSignature = signature;

    const exposureChanged = normalized.exposure !== this.lastExposure;
    if (request.mode === 'converging' && this.samples >= normalized.maxSamples && !exposureChanged) {
      return this.makeResult(false, request.mode, 'sample-limit');
    }

    const submissionGeneration = this.generation;
    const traceUniformData = createTraceUniformData(request, {
      width: this.width,
      height: this.height,
      sampleIndex: this.samples,
      phase: this.phase,
    });
    queue.writeBuffer(resources.traceUniform, 0, traceUniformData);
    queue.writeBuffer(resources.presentUniform, 0, createPresentUniformData(normalized.exposure));

    const encoder = device.createCommandEncoder({ label: 'Mandelbulb frame' });
    if (this.needsClear) {
      encoder.clearBuffer(resources.history);
      const clearPass = encoder.beginComputePass({ label: 'Clear HDR display' });
      clearPass.setPipeline(pipelines.clear);
      clearPass.setBindGroup(0, resources.clearBindGroup);
      clearPass.dispatchWorkgroups(divideRoundUp(this.width, WORKGROUP_SIZE), divideRoundUp(this.height, WORKGROUP_SIZE));
      clearPass.end();
      this.needsClear = false;
    }

    const atSampleLimit = request.mode === 'converging' && this.samples >= normalized.maxSamples;
    if (!atSampleLimit) {
      const tracePass = encoder.beginComputePass({
        label: request.mode === 'flight' ? 'Flight-mode direct trace' : `Progressive trace phase ${this.phase + 1}/4`,
      });
      if (request.mode === 'flight') {
        tracePass.setPipeline(pipelines.flight);
        tracePass.setBindGroup(0, resources.flightBindGroup);
        tracePass.dispatchWorkgroups(divideRoundUp(this.width, WORKGROUP_SIZE), divideRoundUp(this.height, WORKGROUP_SIZE));
      } else {
        tracePass.setPipeline(pipelines.progressive);
        tracePass.setBindGroup(0, resources.progressiveBindGroup);
        tracePass.dispatchWorkgroups(
          divideRoundUp(this.width, WORKGROUP_SIZE * PHASE_GRID_SIZE),
          divideRoundUp(this.height, WORKGROUP_SIZE * PHASE_GRID_SIZE),
        );
      }
      tracePass.end();
    }

    const canvasView = context.getCurrentTexture().createView();
    const presentPass = encoder.beginRenderPass({
      label: 'ACES presentation',
      colorAttachments: [
        {
          view: canvasView,
          clearValue: { r: 0.008, g: 0.012, b: 0.02, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    presentPass.setPipeline(pipelines.present);
    presentPass.setBindGroup(0, resources.presentBindGroup);
    presentPass.draw(3);
    presentPass.end();

    const startedAt = now();
    queue.submit([encoder.finish()]);
    await queue.onSubmittedWorkDone();
    this.latencyMs = now() - startedAt;
    this.lastExposure = normalized.exposure;

    if (submissionGeneration === this.generation && request.mode === 'converging' && !atSampleLimit) {
      this.phase = (this.phase + 1) % 4;
      if (this.phase === 0) {
        this.samples += 1;
      }
    }

    return this.makeResult(true, request.mode, atSampleLimit ? 'sample-limit' : undefined);
  }

  private async performCapture(options: CaptureOptions): Promise<Blob> {
    const device = this.requireDevice();
    const pipelines = this.requirePipelines();
    const resources = this.requireResources();
    const bytesPerRow = alignTo(this.width * 4, 256);
    const captureTexture = device.createTexture({
      label: 'Tone-mapped PNG staging texture',
      size: [this.width, this.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const readback = device.createBuffer({
      label: 'PNG readback buffer',
      size: bytesPerRow * this.height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const captureUniform = device.createBuffer({
      label: 'PNG exposure uniform',
      size: PRESENT_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    try {
      device.queue.writeBuffer(captureUniform, 0, createPresentUniformData(options.exposure ?? this.lastExposure));
      const bindGroup = device.createBindGroup({
        label: 'PNG capture bindings',
        layout: pipelines.capture.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: resources.displayView },
          { binding: 1, resource: captureTexture.createView() },
          { binding: 2, resource: { buffer: captureUniform } },
        ],
      });
      const encoder = device.createCommandEncoder({ label: 'PNG capture' });
      const pass = encoder.beginComputePass({ label: 'Tone-map PNG' });
      pass.setPipeline(pipelines.capture);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(divideRoundUp(this.width, WORKGROUP_SIZE), divideRoundUp(this.height, WORKGROUP_SIZE));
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
      readback.unmap();
      return encodePng(pixels, this.width, this.height);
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
  }

  private destroyResources(): void {
    this.resources?.history.destroy();
    this.resources?.display.destroy();
    this.resources?.traceUniform.destroy();
    this.resources?.presentUniform.destroy();
    this.resources = null;
  }

  private makeResult(
    submitted: boolean,
    mode: RendererMode,
    reason?: RenderFrameResult['reason'],
  ): RenderFrameResult {
    return {
      submitted,
      mode,
      phase: this.phase,
      samples: this.samples,
      width: this.width,
      height: this.height,
      gpuLatencyMs: this.latencyMs,
      ...(reason ? { reason } : {}),
    };
  }

  private requireReady(): void {
    if (this.disposed) {
      throw new RendererUnavailableError('The renderer has been disposed.');
    }
    if (!this.initialized || this.recovering) {
      throw new RendererUnavailableError(this.recovering ? 'The GPU device is recovering.' : 'The renderer is not initialized.');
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

async function createPipelines(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<PipelineSet> {
  const traceModule = await createShaderModule(device, 'Mandelbulb trace shader', TRACE_SHADER);
  const presentModule = await createShaderModule(device, 'ACES presentation shader', PRESENT_SHADER);
  const captureModule = await createShaderModule(device, 'PNG capture shader', CAPTURE_SHADER);

  device.pushErrorScope('validation');
  try {
    const [progressive, flight, clear, present, capture] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'Progressive path trace pipeline',
        layout: 'auto',
        compute: { module: traceModule, entryPoint: 'trace_progressive' },
      }),
      device.createComputePipelineAsync({
        label: 'Flight trace pipeline',
        layout: 'auto',
        compute: { module: traceModule, entryPoint: 'trace_flight' },
      }),
      device.createComputePipelineAsync({
        label: 'HDR display clear pipeline',
        layout: 'auto',
        compute: { module: traceModule, entryPoint: 'clear_display' },
      }),
      device.createRenderPipelineAsync({
        label: 'ACES presentation pipeline',
        layout: 'auto',
        vertex: { module: presentModule, entryPoint: 'vertex_main' },
        fragment: {
          module: presentModule,
          entryPoint: 'fragment_main',
          targets: [{ format: canvasFormat }],
        },
        primitive: { topology: 'triangle-list' },
      }),
      device.createComputePipelineAsync({
        label: 'PNG capture pipeline',
        layout: 'auto',
        compute: { module: captureModule, entryPoint: 'capture_main' },
      }),
    ]);
    const validationError = await device.popErrorScope();
    if (validationError) {
      throw new Error(`WebGPU pipeline validation failed: ${validationError.message}`);
    }
    return { progressive, flight, clear, present, capture };
  } catch (error) {
    await device.popErrorScope().catch(() => null);
    throw error;
  }
}

async function createShaderModule(device: GPUDevice, label: string, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const compilation = await module.getCompilationInfo();
  const errors = compilation.messages.filter((message) => message.type === 'error');
  if (errors.length > 0) {
    throw new ShaderCompilationError(label, errors);
  }
  return module;
}

async function encodePng(pixels: Uint8ClampedArray, width: number, height: number): Promise<Blob> {
  // TypeScript's modern typed-array definitions allow SharedArrayBuffer-backed
  // views, while ImageData intentionally accepts only ArrayBuffer-backed data.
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
