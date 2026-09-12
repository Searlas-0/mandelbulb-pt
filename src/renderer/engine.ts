import { getCameraPose } from '../camera/math';
import type { CameraState, Vec3 } from '../state/types';
import type { CapturedPath, CloudPoint, ExplorerFrame, RenderInput, ResolvedRenderPolicy,
  Shape, SurfaceHit, TeachingSource, TraceEvent, TraceEventKind } from '../exhibit/types';
import { canonicalMandelbulbPower, createConfig, sceneBounds, shapeId, shapeParameter } from '../scenes';
import { TRACE_SHADER } from '../shaders/trace.wgsl';
import { PRESENT_SHADER } from '../shaders/present.wgsl';
import { splitVec3Triple } from './precision';
import { FIELD_OF_VIEW, resolvePolicy } from './policy';

const UNIFORM_BYTES = 19 * 16;
const EVENT_CAPACITY = 8192;
const EVENT_BYTES = 64;
const OUTPUT_BYTES = 32 + EVENT_CAPACITY * EVENT_BYTES;
const CLOUD_BYTES = 64 * 64 * 32;
const KINDS: TraceEventKind[] = ['march', 'refine', 'hit', 'shadow', 'bounce', 'contribution', 'miss', 'limit', 'end'];

interface Target {
  width: number; height: number;
  history: GPUBuffer; geometry: GPUBuffer;
  working: GPUTexture; visible: GPUTexture; preview: GPUTexture;
  bindings: Map<GPUComputePipeline, GPUBindGroup>;
  present: GPUBindGroup;
}
interface Sweep { input: RenderInput; policy: ResolvedRenderPolicy; row: number; mode: 0 | 1; sample: number; signature: string; }

/** Parent application serialises calls; each compute chunk waits for GPU completion. */
export class GpuEngine {
  readonly device: GPUDevice;
  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private readonly uniforms: GPUBuffer;
  private readonly presentation: GPUBuffer;
  private readonly output: GPUBuffer;
  private readonly readback: GPUBuffer;
  private readonly centreReadback: GPUBuffer;
  private readonly module: GPUShaderModule;
  private readonly presentPipeline: GPURenderPipeline;
  private base!: GPUComputePipeline;
  private diagnostic!: GPUComputePipeline;
  private cloudPipeline!: GPUComputePipeline;
  private centrePipeline!: GPUComputePipeline;
  private deepCentrePipeline: GPUComputePipeline | null = null;
  private deepPipeline: GPUComputePipeline | null = null;
  private deepReady = false;
  private deepPromise: Promise<boolean> | null = null;
  private readonly sharedBindings = new Map<GPUComputePipeline, GPUBindGroup>();
  private targets: Target[] = [];
  private target: Target | null = null;
  private sweep: Sweep | null = null;
  private lastSignature = '';
  private geometrySignature = '';
  private completedSamples = 0;
  private rowsPerChunk = 16;
  private disposed = false;
  private lost = false;
  private centre: SurfaceHit | null = null;

  private constructor(canvas: HTMLCanvasElement, device: GPUDevice, context: GPUCanvasContext,
    module: GPUShaderModule, presentPipeline: GPURenderPipeline) {
    this.canvas = canvas; this.device = device; this.context = context;
    this.module = module; this.presentPipeline = presentPipeline;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.uniforms = this.buffer('Scene and ray uniforms', UNIFORM_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.presentation = this.buffer('Presentation settings', 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.output = this.buffer('Bounded teaching capture', OUTPUT_BYTES, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    this.readback = this.buffer('Reused teaching readback', OUTPUT_BYTES, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    this.centreReadback = this.buffer('Centre geometry readback', 32, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    context.configure({ device, format: this.format, alphaMode: 'opaque' });
  }

  static async create(canvas: HTMLCanvasElement, onStatus?: (message: string) => void): Promise<GpuEngine> {
    if (!navigator.gpu) { throw new Error('This browser does not provide WebGPU. Use a supported Chrome or Edge browser.'); }
    onStatus?.('Preparing the graphics device…');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) { throw new Error('No WebGPU graphics adapter is available.'); }
    const device = await adapter.requestDevice({ label: 'Two-screen mathematical exhibit' });
    const context = canvas.getContext('webgpu');
    if (!context) { device.destroy(); throw new Error('Could not create the WebGPU canvas.'); }
    device.addEventListener('uncapturederror', (event) => onStatus?.(`Graphics error: ${event.error.message}`));
    let owned: GpuEngine | null = null;
    void device.lost.then((info) => {
      if (owned && !owned.disposed) {
        owned.lost = true;
        onStatus?.(`Graphics device lost: ${info.message || 'reload to recover'}`);
      }
    });
    onStatus?.('Compiling the fractal and lighting calculations…');
    try {
      const module = await shader(device, TRACE_SHADER, 'Shared scene tracing');
      const presentModule = await shader(device, PRESENT_SHADER, 'Image presentation');
      const presentPipeline = await device.createRenderPipelineAsync({ label: 'Exhibit presentation', layout: 'auto',
        vertex: { module: presentModule, entryPoint: 'vertex_main' },
        fragment: { module: presentModule, entryPoint: 'fragment_main', targets: [{ format: navigator.gpu.getPreferredCanvasFormat() }] },
        primitive: { topology: 'triangle-list' } });
      const engine = new GpuEngine(canvas, device, context, module, presentPipeline);
      owned = engine;
      // Sequential compilation avoids contention in software WebGPU implementations.
      engine.base = await engine.pipeline('render_pixels', false);
      engine.diagnostic = await engine.pipeline('capture_path', false);
      engine.cloudPipeline = await engine.pipeline('capture_cloud', false);
      engine.centrePipeline = await engine.pipeline('capture_centre', false);
      onStatus?.('Ready');
      return engine;
    } catch (error) { if (owned) { owned.dispose(); } else { device.destroy(); } throw error; }
  }

  async renderExplorer(input: RenderInput): Promise<ExplorerFrame> {
    this.assertReady();
    const started = performance.now();
    const requested = this.fitInput(input);
    const policy = resolvePolicy(requested, this.deepReady);
    const signature = renderSignature(requested, policy);
    // Finish a snapshot sweep while navigating: restarting every frame would starve its bottom rows.
    if (!this.sweep) {
      const target = this.ensureTarget(requested.width, requested.height);
      const geometryKey = geometryKeyFor(requested, policy);
      const geometryChanged = geometryKey !== this.geometrySignature;
      if (geometryChanged) { this.centre = null; }
      if (signature !== this.lastSignature || geometryChanged) { this.completedSamples = 0; }
      this.sweep = { input: structuredClone(requested), policy, row: 0,
        // Lighting changes also refresh the deterministic baseline before blending.
        mode: geometryChanged || signature !== this.lastSignature || requested.moving ? 0 : 1, sample: this.completedSamples, signature };
      this.target = target;
    }
    const sweep = this.sweep;
    const target = this.target!;
    const rows = Math.min(sweep.input.height - sweep.row, this.rowsPerChunk);
    const pipeline = sweep.input.deep && this.deepReady ? this.deepPipeline! : this.base;
    this.device.queue.writeBuffer(this.uniforms, 0,
      uniformData(sweep.input, sweep.policy, sweep.sample, { mode: sweep.mode, row: sweep.row, rows }));
    const encoder = this.device.createCommandEncoder({ label: 'Bounded exploration chunk' });
    const compute = encoder.beginComputePass();
    compute.setPipeline(pipeline);
    compute.setBindGroup(0, this.targetBindings(target, pipeline));
    compute.dispatchWorkgroups(Math.ceil(target.width / 8), Math.ceil(rows / 8));
    compute.end();
    const complete = sweep.row + rows >= sweep.input.height;
    if (complete) {
      encoder.copyTextureToTexture({ texture: target.working }, { texture: target.visible }, [target.width, target.height]);
      if (sweep.mode === 0) {
        encoder.copyTextureToTexture({ texture: target.working }, { texture: target.preview }, [target.width, target.height]);
      }
      const centreOffset = (Math.floor(target.height / 2) * target.width + Math.floor(target.width / 2)) * 32;
      encoder.copyBufferToBuffer(target.geometry, centreOffset, this.centreReadback, 0, 32);
    }
    // Appearance-only controls remain responsive, even while a longer sweep finishes.
    this.present(encoder, target, requested.config.exposure, requested.config.colourMode);
    this.device.queue.submit([encoder.finish()]);
    await this.device.queue.onSubmittedWorkDone();
    const milliseconds = performance.now() - started;
    // Keep batches small; end-to-end timings include queue contention from the observer.
    if (milliseconds > 20) { this.rowsPerChunk = Math.max(1, Math.floor(rows * 12 / milliseconds)); }
    else if (milliseconds < 9 && rows === this.rowsPerChunk) { this.rowsPerChunk = Math.min(sweep.input.height, Math.max(rows + 1, Math.floor(rows * 1.2))); }
    sweep.row += rows;
    if (complete) {
      this.completedSamples = sweep.mode === 0 ? 0 : sweep.sample + 1;
      this.geometrySignature = geometryKeyFor(sweep.input, sweep.policy);
      this.lastSignature = sweep.signature;
      this.centre = await this.readCentre(sweep.input);
      this.sweep = null;
    }
    return { milliseconds, samples: this.completedSamples, complete, policy: sweep.policy,
      centre: complete ? this.centre : null,
      ...(complete ? { source: structuredClone(sweep.input) } : {}) };
  }

  /** A fresh canonical centre hit for safe navigation, independent of an image sweep. */
  async probeSurface(request: RenderInput): Promise<SurfaceHit | null> {
    this.assertReady();
    const input = this.fitInput(request);
    const policy = resolvePolicy(input, this.deepReady);
    const pipeline = input.deep && this.deepReady ? this.deepCentrePipeline! : this.centrePipeline;
    this.device.queue.writeBuffer(this.uniforms, 0, uniformData(input, policy, 0));
    const encoder = this.device.createCommandEncoder({ label: 'Navigation centre probe' });
    const pass = encoder.beginComputePass(); pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.captureBindings(pipeline)); pass.dispatchWorkgroups(1); pass.end();
    encoder.copyBufferToBuffer(this.output, 0, this.centreReadback, 0, 32);
    this.device.queue.submit([encoder.finish()]);
    return this.readCentre(input);
  }

  async capturePath(source: TeachingSource, pixel: number, sampleIndex: number, record = true): Promise<CapturedPath> {
    this.assertReady();
    if (!Number.isInteger(pixel) || pixel < 0 || pixel >= source.width * source.height || !Number.isSafeInteger(sampleIndex) || sampleIndex < 0) {
      throw new RangeError('The teaching pixel and sample index must lie within the image.');
    }
    const input: RenderInput = { ...source, moving: false, deep: false };
    const policy = resolvePolicy(input, false);
    this.device.queue.writeBuffer(this.uniforms, 0, uniformData(input, policy, sampleIndex,
      { pixel, record, seed: source.seed }));
    const encoder = this.device.createCommandEncoder({ label: 'Calculate one teaching sample' });
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.diagnostic);
    pass.setBindGroup(0, this.captureBindings(this.diagnostic));
    pass.dispatchWorkgroups(1); pass.end();
    const bytes = record ? OUTPUT_BYTES : 32;
    encoder.copyBufferToBuffer(this.output, 0, this.readback, 0, bytes);
    this.device.queue.submit([encoder.finish()]);
    await this.readback.mapAsync(GPUMapMode.READ, 0, bytes);
    const data = new Float32Array(this.readback.getMappedRange(0, bytes).slice(0));
    this.readback.unmap();
    const count = Math.min(EVENT_CAPACITY, data[3]!);
    const events: TraceEvent[] = [];
    if (record) {
      for (let index = 0; index < count; index += 1) {
        const offset = 8 + index * 16;
        events.push({ kind: KINDS[Math.round(data[offset + 15]!)] ?? 'limit',
          position: vec3(data, offset), radius: data[offset + 3]!, direction: vec3(data, offset + 4),
          advance: data[offset + 7]!, epsilon: data[offset + 8]!, bounce: data[offset + 9]!,
          iterations: data[offset + 10]!, classification: data[offset + 11]!, value: vec3(data, offset + 12) });
      }
    }
    return { pixel, sampleIndex, events, radiance: vec3(data, 0), complete: data[4] === 1,
      truncated: record && data[5] === 1 };
  }

  /** Optional face argument lets the application schedule six small jobs separately. */
  async captureCloud(shape: Shape, face?: number): Promise<CloudPoint[]> {
    this.assertReady();
    if (face === undefined) {
      const points: CloudPoint[] = [];
      for (let side = 0; side < 6; side += 1) { points.push(...await this.captureCloud(shape, side)); }
      return points;
    }
    if (!Number.isInteger(face) || face < 0 || face > 5) { throw new RangeError('Cloud face must be 0–5.'); }
    const config = createConfig(shape.kind); config.shape = shape;
    config.optimise = false; config.iterations = 96; config.marchSteps = 384;
    config.epsilon = 0.001; config.stepFraction = 0.6;
    // An origin-centred chart is used for all six orthographic sampling grids.
    const camera: CameraState = { pivot: [0, 0, 0], yawDegrees: 0, pitchDegrees: 0, log2Distance: 0, movementRate: 1 };
    const input: RenderInput = { config, camera, width: 64, height: 64, moving: false, deep: false };
    const data = uniformData(input, resolvePolicy(input, false), 0, { face });
    const floats = new Float32Array(data);
    floats.fill(0, 8, 11); floats.fill(0, 12, 15); floats.fill(0, 64, 67);
    this.device.queue.writeBuffer(this.uniforms, 0, data);
    const encoder = this.device.createCommandEncoder({ label: `Context surface face ${face + 1}` });
    const pass = encoder.beginComputePass(); pass.setPipeline(this.cloudPipeline);
    pass.setBindGroup(0, this.captureBindings(this.cloudPipeline)); pass.dispatchWorkgroups(8, 8); pass.end();
    encoder.copyBufferToBuffer(this.output, 0, this.readback, 0, CLOUD_BYTES);
    this.device.queue.submit([encoder.finish()]);
    await this.readback.mapAsync(GPUMapMode.READ, 0, CLOUD_BYTES);
    const values = new Float32Array(this.readback.getMappedRange(0, CLOUD_BYTES).slice(0)); this.readback.unmap();
    const result: CloudPoint[] = [];
    for (let offset = 0; offset < values.length; offset += 8) {
      if (values[offset + 3] === 1) { result.push({ position: vec3(values, offset), normal: vec3(values, offset + 4) }); }
    }
    return result;
  }

  prepareDeep(): Promise<boolean> {
    this.deepPromise ??= (async () => {
      try {
        const precisionPipeline = await this.pipeline('precision_self_test', true);
        if (!await runPrecisionSelfTest(this.device, precisionPipeline)) { return false; }
        this.deepPipeline = await this.pipeline('render_pixels', true);
        this.deepCentrePipeline = await this.pipeline('capture_centre', true);
        this.deepReady = true;
        return true;
      } catch { return false; }
    })();
    return this.deepPromise;
  }

  async capturePng(): Promise<Blob> {
    this.assertReady();
    const target = this.target;
    if (!target) { throw new Error('Wait for the first image before saving a PNG.'); }
    const bytesPerRow = Math.ceil(target.width * 4 / 256) * 256;
    const texture = this.device.createTexture({ label: 'PNG presentation target', size: [target.width, target.height],
      format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const buffer = this.buffer('PNG readback', bytesPerRow * target.height, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    try {
      const encoder = this.device.createCommandEncoder({ label: 'Save current image' });
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(this.presentPipeline); pass.setBindGroup(0, target.present); pass.draw(3); pass.end();
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [target.width, target.height]);
      this.device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      const bytes = new Uint8Array(buffer.getMappedRange());
      const pixels = new Uint8ClampedArray(target.width * target.height * 4);
      const bgra = this.format.startsWith('bgra');
      for (let y = 0; y < target.height; y += 1) {
        for (let x = 0; x < target.width; x += 1) {
          const source = y * bytesPerRow + x * 4; const destination = (y * target.width + x) * 4;
          pixels[destination] = bytes[source + (bgra ? 2 : 0)]!;
          pixels[destination + 1] = bytes[source + 1]!;
          pixels[destination + 2] = bytes[source + (bgra ? 0 : 2)]!;
          pixels[destination + 3] = 255;
        }
      }
      buffer.unmap();
      const copy = new OffscreenCanvas(target.width, target.height);
      const context = copy.getContext('2d');
      if (!context) { throw new Error('PNG encoding is unavailable.'); }
      context.putImageData(new ImageData(pixels, target.width, target.height), 0, 0);
      return await copy.convertToBlob({ type: 'image/png' });
    } finally {
      if (buffer.mapState === 'mapped') { buffer.unmap(); }
      buffer.destroy(); texture.destroy();
    }
  }

  dispose(): void {
    if (this.disposed) { return; } this.disposed = true;
    for (const target of this.targets) { destroyTarget(target); }
    this.targets = []; this.uniforms.destroy(); this.presentation.destroy(); this.output.destroy();
    this.readback.destroy(); this.centreReadback.destroy(); this.context.unconfigure(); this.device.destroy();
  }

  private present(encoder: GPUCommandEncoder, target: Target, exposure: number, colour: RenderInput['config']['colourMode']): void {
    if (this.canvas.width !== target.width || this.canvas.height !== target.height) {
      this.canvas.width = target.width; this.canvas.height = target.height;
    }
    const values = new ArrayBuffer(16); const f = new Float32Array(values); const u = new Uint32Array(values);
    f[0] = exposure; u[1] = colour === 'beauty' ? 0 : colour === 'iterations' ? 1 : 2;
    u[2] = target.width; u[3] = target.height; this.device.queue.writeBuffer(this.presentation, 0, values);
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(),
      loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.015, g: 0.023, b: 0.03, a: 1 } }] });
    pass.setPipeline(this.presentPipeline); pass.setBindGroup(0, target.present); pass.draw(3); pass.end();
  }

  private ensureTarget(width: number, height: number): Target {
    const cached = this.targets.find((target) => target.width === width && target.height === height);
    if (cached) { return cached; }
    if (this.targets.length >= 2) {
      const oldest = this.targets.shift()!; destroyTarget(oldest);
    }
    const history = this.buffer('Linear radiance mean and count', width * height * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const geometry = this.buffer('Stable primary geometry', width * height * 32, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const working = this.device.createTexture({ label: 'Working HDR sweep', size: [width, height], format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC });
    const visible = this.device.createTexture({ label: 'Completed HDR image', size: [width, height], format: 'rgba16float',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING });
    const preview = this.device.createTexture({ label: 'Deterministic lighting preview', size: [width, height], format: 'rgba16float',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING });
    const present = this.device.createBindGroup({ layout: this.presentPipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: visible.createView() }, { binding: 1, resource: { buffer: this.presentation } },
      { binding: 2, resource: { buffer: geometry } }, { binding: 3, resource: preview.createView() },
    ] });
    const target = { width, height, history, geometry, working, visible, preview, bindings: new Map(), present };
    this.targets.push(target); return target;
  }
  private targetBindings(target: Target, pipeline: GPUComputePipeline): GPUBindGroup {
    let bindings = target.bindings.get(pipeline);
    if (!bindings) {
      bindings = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.uniforms } }, { binding: 1, resource: { buffer: target.history } },
        { binding: 2, resource: { buffer: target.geometry } }, { binding: 3, resource: target.working.createView() },
        { binding: 5, resource: { buffer: this.output } },
      ] }); target.bindings.set(pipeline, bindings);
    } return bindings;
  }
  private captureBindings(pipeline: GPUComputePipeline): GPUBindGroup {
    let bindings = this.sharedBindings.get(pipeline);
    if (!bindings) {
      bindings = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.uniforms } }, { binding: 5, resource: { buffer: this.output } },
      ] }); this.sharedBindings.set(pipeline, bindings);
    } return bindings;
  }
  private async readCentre(input: RenderInput): Promise<SurfaceHit | null> {
    await this.centreReadback.mapAsync(GPUMapMode.READ);
    const values = new Float32Array(this.centreReadback.getMappedRange().slice(0)); this.centreReadback.unmap();
    if (!(values[0]! >= 0)) { return null; }
    const pose = getCameraPose(input.camera);
    const x = ((Math.floor(input.width / 2) + 0.5) / input.width * 2 - 1) * input.width / input.height;
    const y = -((Math.floor(input.height / 2) + 0.5) / input.height * 2 - 1);
    const tangent = Math.tan(FIELD_OF_VIEW * Math.PI / 360);
    const ray = pose.forward.map((v, i) => v + pose.right[i]! * x * tangent + pose.up[i]! * y * tangent);
    const length = Math.hypot(...ray); const distance = values[0]! * pose.distance;
    return { position: pose.position.map((v, i) => v + ray[i]! / length * distance) as Vec3,
      normal: vec3(values, 1), distance, epsilon: values[7]! * pose.distance };
  }
  private fitInput(input: RenderInput): RenderInput {
    const cap = Math.min(1920 * 1080, this.device.limits.maxStorageBufferBindingSize / 32);
    const scale = Math.min(1, Math.sqrt(cap / Math.max(1, input.width * input.height)),
      this.device.limits.maxTextureDimension2D / Math.max(input.width, input.height));
    return { ...input, width: Math.max(1, Math.floor(input.width * scale)), height: Math.max(1, Math.floor(input.height * scale)) };
  }
  private pipeline(entryPoint: string, deep: boolean): Promise<GPUComputePipeline> {
    return this.device.createComputePipelineAsync({ label: entryPoint, layout: 'auto',
      compute: { module: this.module, entryPoint, constants: { ENABLE_TRIPLE_SINGLE: deep ? 1 : 0 } } });
  }
  private buffer(label: string, size: number, usage: GPUBufferUsageFlags): GPUBuffer {
    return this.device.createBuffer({ label, size, usage });
  }
  private assertReady(): void {
    if (this.disposed) { throw new Error('The renderer has been disposed.'); }
    if (this.lost) { throw new Error('The graphics device was lost. Reload or reconnect the renderer.'); }
  }
}

function geometryKeyFor(input: RenderInput, policy: ResolvedRenderPolicy): string {
  return JSON.stringify([input.camera, input.config.shape, input.width, input.height,
    policy.iterations, policy.marchSteps, policy.stepFraction, policy.epsilon, policy.precision, policy.automatic]);
}
function renderSignature(input: RenderInput, policy: ResolvedRenderPolicy): string {
  const c = input.config;
  return JSON.stringify([geometryKeyFor(input, policy), policy.bounces, c.roughness,
    c.lightIntensity, c.environmentIntensity, c.palette]);
}
function vec3(values: Float32Array, offset: number): Vec3 { return [values[offset]!, values[offset + 1]!, values[offset + 2]!]; }
function destroyTarget(target: Target): void { target.history.destroy(); target.geometry.destroy(); target.working.destroy(); target.visible.destroy(); target.preview.destroy(); }
async function shader(device: GPUDevice, code: string, label: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const compilation = await module.getCompilationInfo();
  const errors = compilation.messages.filter((message) => message.type === 'error');
  if (errors.length) { throw new Error(`${label}: ${errors.map((error) => `${error.lineNum}: ${error.message}`).join('\n')}`); }
  return module;
}

interface UniformOptions { mode?: number; row?: number; rows?: number; pixel?: number; record?: boolean; seed?: number; face?: number; }
export function uniformData(input: RenderInput, policy: ResolvedRenderPolicy, sampleIndex: number, options: UniformOptions = {}): ArrayBuffer {
  const data = new ArrayBuffer(UNIFORM_BYTES); const f = new Float32Array(data); const u = new Uint32Array(data);
  const pose = getCameraPose(input.camera); const split = splitVec3Triple(pose.position); const config = input.config;
  const floats = (slot: number, ...values: number[]): void => { f.set(values, slot * 4); };
  const uints = (slot: number, ...values: number[]): void => { u.set(values, slot * 4); };
  uints(0, input.width, input.height, sampleIndex >>> 0, 0); uints(1, input.width, input.height, 0, 0);
  floats(2, ...split.high, pose.distance); floats(3, ...split.middle, Math.tan(FIELD_OF_VIEW * Math.PI / 360));
  floats(4, ...pose.forward, policy.precisionFloor / pose.distance);
  floats(5, ...pose.right, policy.epsilon); floats(6, ...pose.up, policy.stepFraction);
  floats(7, config.lightIntensity, config.environmentIntensity, 0.12, 4);
  const colours = config.palette.map((hex) => [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255));
  floats(8, ...colours[0]!, config.shape.kind === 'mandelbulb' ? shapeParameter(config.shape) : 8);
  floats(9, ...colours[1]!, 0.22); floats(10, ...colours[2]!, sceneBounds(config.shape));
  uints(11, policy.iterations, policy.marchSteps, policy.bounces, input.moving ? 1 : 0);
  uints(12, options.seed ?? 0x73129, Math.floor(sampleIndex / 0x100000000) >>> 0, 0,
    policy.precision === 'double-single' ? 1 : (policy.precision === 'triple-single' || (input.deep && config.shape.kind === 'mandelbulb' && policy.precision === 'limit')) ? 2 : 0);
  floats(13, config.roughness, 0.04, 0.9, 0);
  uints(14, shapeId(config.shape), 0, 0, policy.automatic ? 1 : 0);
  floats(15, shapeParameter(config.shape), 0, 0, 0); floats(16, ...split.low, 0);
  uints(17, options.mode ?? 0, options.row ?? 0, options.rows ?? input.height, options.pixel ?? 0);
  uints(18, options.record ? 1 : 0, options.face ?? 0, 0, 0);
  return data;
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

