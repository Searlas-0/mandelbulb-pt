import { addVec3, getCameraPose, scaleVec3 } from '../camera/math';
import type { CameraState, Vec3 } from '../state/types';
import type { CapturedPath, CloudPoint, TeachingSource } from '../exhibit/types';

const SHADER = /* wgsl */ `
struct View { position: vec4f, right: vec4f, up: vec4f, forward: vec4f, viewport: vec4f };
@group(0) @binding(0) var<uniform> view: View;
struct Out { @builtin(position) position: vec4f, @location(0) colour: vec4f, @location(1) uv: vec2f };
fn project(p: vec3f) -> vec4f {
  let v = p - view.position.xyz;
  let z = dot(v, view.forward.xyz);
  let near = view.up.w; let far = view.forward.w;
  return vec4f(dot(v, view.right.xyz) / (view.position.w * view.right.w),
    dot(v, view.up.xyz) / view.position.w, far * (z - near) / (far - near), z);
}
@vertex fn point(@builtin(vertex_index) i: u32, @location(0) p: vec3f, @location(1) colour: vec4f) -> Out {
  let corners = array<vec2f, 6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1));
  let uv = corners[i]; var clip = project(p);
  clip = vec4f(clip.xy + uv * view.viewport.z * 2.0 / view.viewport.xy * clip.w, clip.zw);
  return Out(clip, colour, uv);
}
@vertex fn line(@location(0) p: vec3f, @location(1) colour: vec4f) -> Out {
  return Out(project(p), colour, vec2f(0));
}
@fragment fn pointFragment(input: Out) -> @location(0) vec4f {
  if (dot(input.uv, input.uv) > 1.0) { discard; }
  return input.colour;
}
@fragment fn solid(input: Out) -> @location(0) vec4f { return input.colour; }
`;

const GOLD = [1, 0.75, 0.28, 1] as const;
const CYAN = [0.22, 0.88, 0.85, 1] as const;
const LIGHT = [0.94, 0.5, 0.63, 0.8] as const;
const MUTED = [0.28, 0.4, 0.48, 0.7] as const;

/** The observer only rasterises cached surface samples and recorded calculation events. */
export class ObserverRenderer {
  private readonly context: GPUCanvasContext;
  private readonly uniform: GPUBuffer;
  private readonly binding: GPUBindGroup;
  private readonly pointsPipeline: GPURenderPipeline;
  private readonly linesPipeline: GPURenderPipeline;
  private readonly lines: GPUBuffer;
  private readonly vertices = new Float32Array(32768 * 8);
  private cloud: GPUBuffer | null = null;
  private pointCount = 0;
  private depth: GPUTexture | null = null;
  private width = 0;
  private height = 0;
  private vertexCount = 0;

  constructor(private readonly device: GPUDevice, private readonly canvas: HTMLCanvasElement) {
    this.context = canvas.getContext('webgpu')!;
    if (!this.context) throw new Error('The teaching window cannot create a WebGPU canvas.');
    const format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format, alphaMode: 'opaque' });
    const shader = device.createShaderModule({ label: 'Teaching observer', code: SHADER });
    const layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }] });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const attributes: GPUVertexAttribute[] = [{ shaderLocation: 0, format: 'float32x3', offset: 0 }, { shaderLocation: 1, format: 'float32x4', offset: 16 }];
    const pipeline = (points: boolean): GPURenderPipeline => device.createRenderPipeline({
      label: points ? 'Context surfels' : 'Recorded path lines', layout: pipelineLayout,
      vertex: { module: shader, entryPoint: points ? 'point' : 'line', buffers: [{ arrayStride: 32, stepMode: points ? 'instance' : 'vertex', attributes }] },
      fragment: { module: shader, entryPoint: points ? 'pointFragment' : 'solid', targets: [{ format, blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } } }] },
      primitive: { topology: points ? 'triangle-list' : 'line-list' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: points, depthCompare: points ? 'less' : 'always' },
    });
    this.pointsPipeline = pipeline(true); this.linesPipeline = pipeline(false);
    this.uniform = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.binding = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.uniform } }] });
    this.lines = device.createBuffer({ size: this.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  }

  setCloud(points: readonly CloudPoint[]): void {
    const data = new Float32Array(points.length * 8);
    points.forEach((point, index) => {
      const shade = 0.12 + 0.15 * Math.max(0, point.normal[2]) + 0.12 * Math.max(0, point.normal[0]);
      data.set([...point.position, 0, shade * 0.68, shade * 0.92, shade, 0.8], index * 8);
    });
    this.cloud?.destroy();
    this.cloud = this.device.createBuffer({ size: Math.max(32, data.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    if (data.byteLength) this.device.queue.writeBuffer(this.cloud, 0, data);
    this.pointCount = points.length;
  }

  private segment(a: Vec3, b: Vec3, colour: readonly number[]): void {
    if (this.vertexCount + 2 >= this.vertices.length / 8) return;
    for (const p of [a, b]) {
      const offset = this.vertexCount++ * 8;
      this.vertices.set(p, offset); this.vertices[offset + 3] = 0;
      this.vertices.set(colour, offset + 4);
    }
  }

  render(camera: CameraState, source: TeachingSource, path: CapturedPath | null, progress: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const scale = Math.min(1.5, this.canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1);
    const width = Math.max(1, Math.min(1920, Math.round(rect.width * scale)));
    const height = Math.max(1, Math.min(1080, Math.round(rect.height * scale)));
    if (width !== this.width || height !== this.height) {
      this.canvas.width = this.width = width; this.canvas.height = this.height = height;
      this.depth?.destroy();
      this.depth = this.device.createTexture({ size: [width, height], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    }
    const pose = getCameraPose(camera);
    this.device.queue.writeBuffer(this.uniform, 0, new Float32Array([
      ...pose.position, Math.tan(Math.PI / 6), ...pose.right, width / height,
      ...pose.up, 0.005, ...pose.forward, 100, width, height, 1.5 * scale, 0,
    ]));
    this.vertexCount = 0;
    const sourcePose = getCameraPose(source.camera);
    const length = sourcePose.distance * 0.23;
    const frustum: Vec3[] = [];
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = addVec3(sourcePose.position, addVec3(scaleVec3(sourcePose.forward, length),
        addVec3(scaleVec3(sourcePose.right, x! * length * Math.tan(21 * Math.PI / 180) * source.width / source.height),
          scaleVec3(sourcePose.up, y! * length * Math.tan(21 * Math.PI / 180)))));
      frustum.push(p); this.segment(sourcePose.position, p, MUTED);
    }
    for (let i = 0; i < 4; i++) this.segment(frustum[i]!, frustum[(i + 1) % 4]!, MUTED);
    if (path?.events.length) {
      const scaled = Math.max(0, Math.min(0.999999, progress)) * path.events.length;
      const active = Math.floor(scaled), fraction = scaled - active;
      const first = path.events.find(e => e.kind === 'march');
      if (first) this.segment(sourcePose.position, first.position, GOLD);
      for (let i = 0; i <= active; i++) {
        const event = path.events[i]!;
        if (!event.position.every(Number.isFinite) || !Number.isFinite(event.advance)) continue;
        if (event.advance > 0) {
          const advance = Math.min(100, event.advance) * (i === active ? fraction : 1);
          const end = addVec3(event.position, scaleVec3(event.direction, advance));
          if (event.kind === 'shadow') {
            for (let j = 0; j < 8; j += 2) this.segment(
              addVec3(event.position, scaleVec3(event.direction, advance * j / 8)),
              addVec3(event.position, scaleVec3(event.direction, advance * (j + 1) / 8)), LIGHT);
          } else this.segment(event.position, end, event.bounce > 0 ? CYAN : GOLD);
        }
      }
      const event = path.events[active]!;
      const radius = Math.max(0, event.radius);
      if (radius > 0 && Number.isFinite(radius)) {
        for (let i = 0; i < 64; i++) {
          const point = (j: number): Vec3 => addVec3(event.position,
            addVec3(scaleVec3(pose.right, Math.cos(j * Math.PI / 32) * radius), scaleVec3(pose.up, Math.sin(j * Math.PI / 32) * radius)));
          this.segment(point(i), point(i + 1), CYAN);
        }
      }
      const marker = Math.max(0.002, getCameraPose(camera).distance * 0.004);
      this.segment(addVec3(event.position, scaleVec3(pose.right, -marker)), addVec3(event.position, scaleVec3(pose.right, marker)), GOLD);
      this.segment(addVec3(event.position, scaleVec3(pose.up, -marker)), addVec3(event.position, scaleVec3(pose.up, marker)), GOLD);
    }
    if (this.vertexCount) this.device.queue.writeBuffer(this.lines, 0, this.vertices, 0, this.vertexCount * 8);
    const encoder = this.device.createCommandEncoder({ label: 'Observer raster' });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.025, g: 0.035, b: 0.045, a: 1 } }],
      depthStencilAttachment: { view: this.depth!.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    pass.setBindGroup(0, this.binding);
    if (this.cloud && this.pointCount) { pass.setPipeline(this.pointsPipeline); pass.setVertexBuffer(0, this.cloud); pass.draw(6, this.pointCount); }
    if (this.vertexCount) { pass.setPipeline(this.linesPipeline); pass.setVertexBuffer(0, this.lines); pass.draw(this.vertexCount); }
    pass.end(); this.device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    this.cloud?.destroy(); this.lines.destroy(); this.uniform.destroy(); this.depth?.destroy(); this.context.unconfigure();
  }
}

export function drawTeachingImage(canvas: HTMLCanvasElement, source: TeachingSource, sums: Float64Array, counts: Uint32Array, incomplete: Uint8Array, activePixel: number): void {
  if (canvas.width !== source.width || canvas.height !== source.height) { canvas.width = source.width; canvas.height = source.height; }
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(source.width, source.height);
  const tone = (v: number): number => {
    const x = Math.max(0, v * source.config.exposure);
    const mapped = Math.max(0, Math.min(1, x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14)));
    return Math.round(255 * (mapped <= 0.0031308 ? mapped * 12.92 : 1.055 * mapped ** (1 / 2.4) - 0.055));
  };
  for (let pixel = 0; pixel < counts.length; pixel++) {
    for (let channel = 0; channel < 3; channel++) image.data[pixel * 4 + channel] = counts[pixel]
      ? tone(sums[pixel * 3 + channel]! / counts[pixel]!) : [13, 19, 25][channel]!;
    if (incomplete[pixel]) { image.data[pixel * 4] = 145; image.data[pixel * 4 + 2] = 145; }
    image.data[pixel * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  if (activePixel >= 0) { context.strokeStyle = '#ffd16c'; context.lineWidth = 0.4; context.strokeRect(activePixel % source.width, Math.floor(activePixel / source.width), 1, 1); }
}
