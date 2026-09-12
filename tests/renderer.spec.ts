import { expect, test } from '@playwright/test';

/** These tests load the engine alone so the exhibit's live loop cannot alter its buffers. */
test.beforeEach(async ({ page }) => {
  await page.route('**/__renderer_test__', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html><body><canvas id="test-canvas"></canvas></body></html>',
  }));
  await page.goto('/__renderer_test__');
  const available = await page.evaluate(async () => Boolean(navigator.gpu && await navigator.gpu.requestAdapter()));
  test.skip(!available, 'This browser cannot provide a WebGPU adapter.');
});

test('records the same seeded lighting calculation on all scenes, including real sphere steps', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { GpuEngine } = await import('/src/renderer/engine.ts');
    const { createConfig, homeCamera } = await import('/src/scenes/index.ts');
    const engine = await GpuEngine.create(document.querySelector('canvas')!);
    const errors: string[] = [];
    engine.device.addEventListener('uncapturederror', event => errors.push(event.error.message));
    try {
      const results = [];
      for (const kind of ['mandelbulb', 'mandelbox', 'menger', 'sierpinski', 'sphere'] as const) {
        const config = createConfig(kind);
        const source = { config, camera: homeCamera(config.shape), width: 32, height: 32, seed: 42 };
        for (const pixel of [528, 430]) {
          const recorded = await engine.capturePath(source, pixel, 4, true);
          const ordinary = await engine.capturePath(source, pixel, 4, false);
          results.push({ kind, recorded: recorded.radiance, ordinary: ordinary.radiance,
            complete: recorded.complete, truncated: recorded.truncated,
            eventCount: recorded.events.length, kinds: recorded.events.map(event => event.kind),
            initialRadius: recorded.events[0]?.radius, empty: ordinary.events.length,
            invalidHits: recorded.events.filter(event => event.kind === 'hit' && event.radius > event.epsilon * (1 + 1e-5)).length });
        }
      }
      const config = createConfig('sphere');
      config.optimise = false; config.marchSteps = 1;
      const limited = await engine.capturePath({ config, camera: homeCamera(config.shape), width: 32, height: 32, seed: 42 }, 528, 0);
      return { results, errors, limited: { complete: limited.complete, kinds: limited.events.map(event => event.kind) } };
    } finally { engine.dispose(); }
  });
  expect(result.errors).toEqual([]);
  for (const entry of result.results) {
    expect(entry.recorded, entry.kind).toEqual(entry.ordinary);
    expect(entry.complete, entry.kind).toBe(true);
    expect(entry.truncated).toBe(false);
    expect(entry.eventCount).toBeGreaterThan(0);
    expect(entry.eventCount).toBeLessThanOrEqual(8192);
    expect(entry.kinds).toContain('end');
    expect(entry.empty).toBe(0);
    expect(entry.invalidHits, entry.kind).toBe(0);
    if (entry.kind === 'sphere') expect(entry.initialRadius).toBeCloseTo(3.5, 5);
  }
  expect(result.limited.complete).toBe(false);
  expect(result.limited.kinds).toContain('limit');
});

test('new GPU scene fields agree with their numerical reference implementations', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { SCENE_FIELDS, evaluateField, shapeId, shapeParameter } = await import('/src/scenes/index.ts');
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter!.requestDevice();
    const shapes = [{ kind: 'mandelbox', scale: -2 }, { kind: 'menger', depth: 3 },
      { kind: 'sierpinski', depth: 5 }, { kind: 'sphere' }] as const;
    const points = Array.from({ length: 64 }, (_, i) => [Math.sin(i * 3.17) * 2.2, Math.cos(i * 1.83) * 1.9, Math.sin(i * 0.72) * 2.1]);
    const count = shapes.length * points.length;
    const values = new Float32Array(count * 8);
    let index = 0;
    for (const shape of shapes) for (const point of points) {
      values.set([...point, shapeId(shape), shapeParameter(shape), 0, 0, 0], index++ * 8);
    }
    const input = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const output = device.createBuffer({ size: count * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size: count * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      device.queue.writeBuffer(input, 0, values);
      const module = device.createShaderModule({ code: SCENE_FIELDS + `
        @group(0) @binding(0) var<storage, read> queries: array<vec4f>;
        @group(0) @binding(1) var<storage, read_write> answers: array<vec4f>;
        @compute @workgroup_size(64) fn compare_fields(@builtin(global_invocation_id) id: vec3u) {
          if (id.x >= arrayLength(&answers)) { return; }
          let query = queries[id.x * 2u];
          answers[id.x] = scene_field(query.xyz, u32(query.w), queries[id.x * 2u + 1u].x, 128u);
        }` });
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'compare_fields' } });
      const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: input } }, { binding: 1, resource: { buffer: output } },
      ] });
      const encoder = device.createCommandEncoder(); const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline); pass.setBindGroup(0, bindings); pass.dispatchWorkgroups(Math.ceil(count / 64)); pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, count * 16); device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const actual = new Float32Array(readback.getMappedRange());
      return shapes.map((shape, scene) => {
        let maximumError = 0; let classifications = 0;
        for (let i = 0; i < points.length; i++) {
          const offset = (scene * points.length + i) * 8;
          const point = [values[offset]!, values[offset + 1]!, values[offset + 2]!] as [number, number, number];
          const expected = evaluateField(point, shape, 128);
          const resultOffset = (scene * points.length + i) * 4;
          maximumError = Math.max(maximumError, Math.abs(expected.distance - actual[resultOffset]!));
          if (expected.classification !== actual[resultOffset + 3]) classifications++;
        }
        return { kind: shape.kind, maximumError, classifications };
      });
    } finally {
      if (readback.mapState === 'mapped') readback.unmap();
      input.destroy(); output.destroy(); readback.destroy(); device.destroy();
    }
  });
  for (const result of results) {
    expect(result.maximumError, result.kind).toBeLessThan(1e-5);
    expect(result.classifications, result.kind).toBe(0);
  }
});

test('keeps geometry fixed during progressive lighting, saves PNG, and validates deep arithmetic', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { GpuEngine } = await import('/src/renderer/engine.ts');
    const { createConfig, homeCamera } = await import('/src/scenes/index.ts');
    const engine = await GpuEngine.create(document.querySelector('canvas')!);
    try {
      const config = createConfig('mandelbulb');
      const input = { config, camera: homeCamera(config.shape), width: 32, height: 32, moving: false, deep: false };
      let geometry = null; let converged = null;
      for (let attempts = 0; attempts < 40; attempts++) {
        const result = await engine.renderExplorer(input);
        if (!geometry && result.complete) geometry = result;
        if (result.samples >= 2) { converged = result; break; }
      }
      const probe = await engine.probeSurface(input);
      const png = await engine.capturePng();
      const signature = [...new Uint8Array(await png.arrayBuffer()).slice(0, 8)];
      const deep = await engine.prepareDeep();
      // Exercise the actual specialised pipeline after its arithmetic self-test.
      const deepInput = structuredClone(input); deepInput.deep = deep;
      deepInput.camera.log2Distance = -32;
      deepInput.camera.pivot = geometry?.centre?.position ?? [0.8, 0.2, 0.2];
      let deepFrame = null;
      if (deep) for (let attempts = 0; attempts < 40; attempts++) {
        deepFrame = await engine.renderExplorer(deepInput); if (deepFrame.complete) break;
      }
      const deepProbe = deep ? await engine.probeSurface(deepInput) : null;
      return { geometry, converged, probe, signature, deep, deepFrame, deepProbe };
    } finally { engine.dispose(); }
  });
  expect(result.geometry?.samples).toBe(0);
  expect(result.converged?.samples).toBeGreaterThanOrEqual(2);
  expect(result.converged?.centre).toEqual(result.geometry?.centre);
  expect(result.probe).toEqual(result.geometry?.centre);
  expect(result.probe).not.toBeNull();
  expect(result.signature).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  // Some drivers deliberately fail the arithmetic check; they must safely retain f32.
  if (result.deep) {
    expect(result.deepFrame?.complete).toBe(true);
    expect(result.deepProbe).toEqual(result.deepFrame?.centre);
    expect(['double-single', 'triple-single']).toContain(result.deepFrame?.policy.precision);
  }
});

test('reports an unexpected device destruction and supports a clean replacement engine', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { GpuEngine } = await import('/src/renderer/engine.ts');
    const statuses: string[] = [];
    const canvas = document.querySelector('canvas')!;
    const engine = await GpuEngine.create(canvas, status => statuses.push(status));
    engine.device.destroy();
    await engine.device.lost;
    await new Promise(resolve => setTimeout(resolve, 0));
    engine.dispose();
    const replacement = await GpuEngine.create(canvas);
    replacement.dispose();
    return statuses;
  });
  expect(result.some(status => status.startsWith('Graphics device lost:'))).toBe(true);
});

test('Mandelbulb powers 2, 3, 6 and 16 agree with an independent spherical-coordinate oracle', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { TRACE_SHADER } = await import('/src/shaders/trace.wgsl.ts');
    const { uniformData } = await import('/src/renderer/engine.ts');
    const { resolvePolicy } = await import('/src/renderer/policy.ts');
    const { createConfig, homeCamera } = await import('/src/scenes/index.ts');
    // Intentionally uses sin/cos/acos instead of the GPU's Cartesian complex-power map.
    function oracle(point: [number, number, number], power: number): { distance: number; escaped: number; iterations: number } {
      let [x, y, z] = point;
      let derivative = 1;
      for (let iteration = 0; iteration < 128; iteration++) {
        const radius = Math.hypot(x, y, z);
        if (radius > 4) return { distance: Math.min(2.15, 0.5 * radius * Math.log(radius) / derivative), escaped: 1, iterations: iteration };
        const safeRadius = Math.max(radius, 1e-10);
        derivative = Math.min(1e30, power * safeRadius ** (power - 1) * derivative + 1);
        const theta = radius > 0 ? Math.acos(Math.max(-1, Math.min(1, z / radius))) : 0;
        const phi = Math.atan2(y, x);
        const radialPower = radius ** power;
        x = radialPower * Math.sin(power * theta) * Math.cos(power * phi) + point[0];
        y = radialPower * Math.sin(power * theta) * Math.sin(power * phi) + point[1];
        z = radialPower * Math.cos(power * theta) + point[2];
      }
      return { distance: 0, escaped: 0, iterations: 128 };
    }
    const points: [number, number, number][] = [[0, 0, 0], [0, 0, 1.5], [0, 0, -1.5], [1.5, 0, 0], [-1.5, 0, 0], [0, -1.5, 0]];
    for (let index = 0; index < 30; index++) {
      const direction = [Math.sin(index * 1.7 + 0.2), Math.cos(index * 2.3), Math.sin(index * 0.71 + 0.5)];
      const radius = index < 10 ? 0.05 + index * 0.008 : 1.65 + (index % 5) * 0.08;
      const scale = radius / Math.hypot(...direction);
      points.push(direction.map(value => Math.fround(value * scale)) as [number, number, number]);
    }
    const values = new Float32Array(points.length * 4);
    points.forEach((point, index) => values.set([...point, 0], index * 4));
    const adapter = await navigator.gpu.requestAdapter(); const device = await adapter!.requestDevice();
    const uniform = device.createBuffer({ size: 19 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const queries = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const answers = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      device.queue.writeBuffer(queries, 0, values);
      const module = device.createShaderModule({ code: TRACE_SHADER + `
        @group(0) @binding(6) var<storage, read> bulb_queries: array<vec4f>;
        @group(0) @binding(7) var<storage, read_write> bulb_answers: array<vec4f>;
        @compute @workgroup_size(64) fn compare_bulb(@builtin(global_invocation_id) id: vec3u) {
          if (id.x >= arrayLength(&bulb_queries)) { return; }
          let result = mandelbulb_distance_f32(bulb_queries[id.x].xyz);
          bulb_answers[id.x] = vec4f(result.distance, result.iterations, result.escaped, 0.0);
        }` });
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'compare_bulb' } });
      const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: uniform } }, { binding: 6, resource: { buffer: queries } },
        { binding: 7, resource: { buffer: answers } },
      ] });
      const results = [];
      for (const power of [2, 3, 6, 16]) {
        const config = createConfig('mandelbulb'); config.shape = { kind: 'mandelbulb', power };
        config.optimise = false; config.iterations = 128;
        const input = { config, camera: homeCamera(config.shape), width: 64, height: 64, moving: false, deep: false };
        const data = uniformData(input, resolvePolicy(input, false), 0);
        new Float32Array(data)[11] = 1; // Direct world-space field comparison, without camera-local scaling.
        device.queue.writeBuffer(uniform, 0, data);
        const encoder = device.createCommandEncoder(); const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline); pass.setBindGroup(0, bindings); pass.dispatchWorkgroups(1); pass.end();
        encoder.copyBufferToBuffer(answers, 0, readback, 0, values.byteLength); device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const actual = new Float32Array(readback.getMappedRange());
        let maximumError = 0; let classifications = 0; let iterationMismatches = 0;
        points.forEach((point, index) => {
          const expected = oracle(point, power);
          maximumError = Math.max(maximumError, Math.abs(expected.distance - actual[index * 4]!));
          if (expected.escaped !== actual[index * 4 + 2]) classifications++;
          if (expected.iterations !== actual[index * 4 + 1]) iterationMismatches++;
        });
        readback.unmap(); results.push({ power, maximumError, classifications, iterationMismatches });
      }
      return results;
    } finally {
      if (readback.mapState === 'mapped') readback.unmap();
      uniform.destroy(); queries.destroy(); answers.destroy(); readback.destroy(); device.destroy();
    }
  });
  for (const result of results) {
    expect(result.maximumError, `power ${result.power}`).toBeLessThan(2e-4);
    expect(result.classifications, `power ${result.power}`).toBe(0);
    expect(result.iterationMismatches, `power ${result.power}`).toBe(0);
  }
});

test('one surface bounce includes its final environment ray without changing direct illumination', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { GpuEngine } = await import('/src/renderer/engine.ts');
    const { createConfig, homeCamera } = await import('/src/scenes/index.ts');
    const engine = await GpuEngine.create(document.querySelector('canvas')!);
    try {
      const config = createConfig('sphere');
      config.environmentIntensity = 1; config.lightIntensity = 2;
      const source = { config, camera: homeCamera(config.shape), width: 32, height: 32, seed: 3107 };
      let largestDifference = 0; let continuationCount = 0;
      for (let sample = 0; sample < 24; sample++) {
        for (const pixel of [528, 496, 529]) {
          config.bounces = 1;
          const one = await engine.capturePath(source, pixel, sample);
          config.bounces = 4;
          const four = await engine.capturePath(source, pixel, sample, false);
          largestDifference = Math.max(largestDifference, ...one.radiance.map((value, channel) => Math.abs(value - four.radiance[channel]!)));
          continuationCount += Number(one.events.some(event => event.kind === 'contribution' && event.bounce === 1));
        }
      }
      return { largestDifference, continuationCount };
    } finally { engine.dispose(); }
  });
  // A convex sphere cannot create another exterior surface bounce. The two budgets
  // must therefore evaluate exactly the same one-scatter illumination samples.
  expect(result.largestDifference).toBe(0);
  expect(result.continuationCount).toBeGreaterThan(50);
});

test('GGX density and sampled half-vectors agree across the complete roughness range', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { TRACE_SHADER } = await import('/src/shaders/trace.wgsl.ts');
    const { uniformData } = await import('/src/renderer/engine.ts');
    const { resolvePolicy } = await import('/src/renderer/policy.ts');
    const { createConfig, homeCamera } = await import('/src/scenes/index.ts');
    const adapter = await navigator.gpu.requestAdapter(); const device = await adapter!.requestDevice();
    const count = 8192;
    const uniform = device.createBuffer({ size: 19 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const output = device.createBuffer({ size: count * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size: count * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      const module = device.createShaderModule({ code: TRACE_SHADER + `
        @group(0) @binding(6) var<storage, read_write> ggx_answers: array<vec4f>;
        @compute @workgroup_size(64) fn compare_ggx(@builtin(global_invocation_id) id: vec3u) {
          if (id.x >= arrayLength(&ggx_answers)) { return; }
          var rng = pcg_hash(id.x * 0x9e3779b9u + 71397u);
          let half_vector = sample_ggx_half(vec3f(0.0, 0.0, 1.0), &rng);
          ggx_answers[id.x] = vec4f(ggx_distribution(1.0), half_vector.z,
            power_heuristic(1e-12, 0.0), power_heuristic(1e-12, 2e-12) + power_heuristic(2e-12, 1e-12));
        }` });
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'compare_ggx' } });
      const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: uniform } }, { binding: 6, resource: { buffer: output } },
      ] });
      const results = [];
      for (const roughness of [0.05, 0.1, 0.5, 1]) {
        const config = createConfig('sphere'); config.roughness = roughness;
        const input = { config, camera: homeCamera(config.shape), width: 32, height: 32, moving: false, deep: false };
        device.queue.writeBuffer(uniform, 0, uniformData(input, resolvePolicy(input, false), 0));
        const encoder = device.createCommandEncoder(); const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline); pass.setBindGroup(0, bindings); pass.dispatchWorkgroups(count / 64); pass.end();
        encoder.copyBufferToBuffer(output, 0, readback, 0, count * 16); device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const actual = new Float32Array(readback.getMappedRange());
        // For GGX half-vectors, cos²(theta)=(1-u)/(1-u+alpha²u).
        // Therefore P[cos(theta) >= 1/sqrt(1+alpha²)] = 1/2.
        const threshold = 1 / Math.sqrt(1 + roughness ** 4);
        let aboveMedian = 0;
        for (let index = 0; index < count; index++) aboveMedian += Number(actual[index * 4 + 1]! >= threshold);
        results.push({ roughness, relativePeakError: Math.abs(actual[0]! * Math.PI * roughness ** 4 - 1),
          medianFraction: aboveMedian / count, zeroSupportWeight: actual[2], complementaryWeight: actual[3] });
        readback.unmap();
      }
      return results;
    } finally {
      if (readback.mapState === 'mapped') readback.unmap();
      uniform.destroy(); output.destroy(); readback.destroy(); device.destroy();
    }
  });
  for (const result of results) {
    expect(result.relativePeakError, `roughness ${result.roughness}`).toBeLessThan(1e-4);
    expect(Math.abs(result.medianFraction - 0.5), `roughness ${result.roughness}`).toBeLessThan(0.03);
    expect(result.zeroSupportWeight).toBe(1);
    expect(result.complementaryWeight).toBeCloseTo(1, 6);
  }
});

test('unresolved primary geometry and failed lighting samples stay visibly marked without altering the mean', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { TRACE_SHADER } = await import('/src/shaders/trace.wgsl.ts');
    const { PRESENT_SHADER } = await import('/src/shaders/present.wgsl.ts');
    const { uniformData } = await import('/src/renderer/engine.ts');
    const { resolvePolicy } = await import('/src/renderer/policy.ts');
    const { createConfig, homeCamera } = await import('/src/scenes/index.ts');
    const adapter = await navigator.gpu.requestAdapter(); const device = await adapter!.requestDevice();
    const config = createConfig('sphere'); config.optimise = false; config.marchSteps = 1;
    const input = { config, camera: homeCamera(config.shape), width: 1, height: 1, moving: false, deep: false };
    const policy = resolvePolicy(input, false);
    const uniform = device.createBuffer({ size: 19 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const presentation = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const history = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    const geometry = device.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    const output = device.createBuffer({ size: 32 + 8192 * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const display = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
    const image = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const readback = device.createBuffer({ size: 512, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      const module = device.createShaderModule({ code: TRACE_SHADER });
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'render_pixels' } });
      const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: history } },
        { binding: 2, resource: { buffer: geometry } }, { binding: 3, resource: display.createView() },
        { binding: 5, resource: { buffer: output } },
      ] });
      const run = async (mode: number, sample: number): Promise<{ history: number[]; geometry: number[]; alphaBits: number }> => {
        device.queue.writeBuffer(uniform, 0, uniformData(input, policy, sample, { mode, row: 0, rows: 1 }));
        const encoder = device.createCommandEncoder(); const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline); pass.setBindGroup(0, bindings); pass.dispatchWorkgroups(1); pass.end();
        encoder.copyBufferToBuffer(history, 0, readback, 0, 16);
        encoder.copyBufferToBuffer(geometry, 0, readback, 16, 32);
        encoder.copyTextureToBuffer({ texture: display }, { buffer: readback, offset: 256, bytesPerRow: 256 }, [1, 1]);
        device.queue.submit([encoder.finish()]); await readback.mapAsync(GPUMapMode.READ);
        const mapped = readback.getMappedRange();
        const values = new Float32Array(mapped);
        const result = { history: [...values.slice(0, 4)], geometry: [...values.slice(4, 12)],
          alphaBits: new Uint16Array(mapped, 256, 4)[3]! };
        readback.unmap(); return result;
      };
      const primary = await run(0, 0);
      const savedMean = new Float32Array([0.125, 0.25, 0.5, 7]);
      device.queue.writeBuffer(history, 0, savedMean);
      device.queue.writeBuffer(geometry, 0, new Float32Array([1, 0, 0, 1, 0.001, 8, 48, 0.001]));
      const lighting = await run(1, 9);
      const presentModule = device.createShaderModule({ code: PRESENT_SHADER });
      const presentPipeline = await device.createRenderPipelineAsync({ layout: 'auto',
        vertex: { module: presentModule, entryPoint: 'vertex_main' },
        fragment: { module: presentModule, entryPoint: 'fragment_main', targets: [{ format: 'rgba8unorm' }] } });
      const presentBindings = device.createBindGroup({ layout: presentPipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: display.createView() }, { binding: 1, resource: { buffer: presentation } },
        { binding: 2, resource: { buffer: geometry } }, { binding: 3, resource: display.createView() },
      ] });
      const colours = [];
      for (const mode of [0, 1, 2]) {
        const values = new ArrayBuffer(16); new Float32Array(values)[0] = 1;
        new Uint32Array(values).set([mode, 1, 1], 1); device.queue.writeBuffer(presentation, 0, values);
        const encoder = device.createCommandEncoder(); const pass = encoder.beginRenderPass({ colorAttachments: [{ view: image.createView(), loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(presentPipeline); pass.setBindGroup(0, presentBindings); pass.draw(3); pass.end();
        encoder.copyTextureToBuffer({ texture: image }, { buffer: readback, bytesPerRow: 256 }, [1, 1]);
        device.queue.submit([encoder.finish()]); await readback.mapAsync(GPUMapMode.READ);
        colours.push([...new Uint8Array(readback.getMappedRange(), 0, 4)]); readback.unmap();
      }
      // Recover with a valid sample and compare the stored linear mean with
      // the very same seeded path; presentation blending must not enter history.
      config.marchSteps = 128; policy.marchSteps = 128;
      device.queue.writeBuffer(uniform, 0, uniformData(input, policy, 9, { pixel: 0 }));
      const capture = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'capture_path' } });
      const captureBindings = device.createBindGroup({ layout: capture.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: uniform } }, { binding: 5, resource: { buffer: output } },
      ] });
      const captureEncoder = device.createCommandEncoder(); const capturePass = captureEncoder.beginComputePass();
      capturePass.setPipeline(capture); capturePass.setBindGroup(0, captureBindings); capturePass.dispatchWorkgroups(1); capturePass.end();
      captureEncoder.copyBufferToBuffer(output, 0, readback, 0, 16); device.queue.submit([captureEncoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const reference = [...new Float32Array(readback.getMappedRange(), 0, 3)]; readback.unmap();
      const recovered = await run(1, 9);
      return { primary, lighting, savedMean: [...savedMean], colours, reference, recovered };
    } finally {
      if (readback.mapState === 'mapped') readback.unmap();
      uniform.destroy(); presentation.destroy(); history.destroy(); geometry.destroy(); output.destroy();
      display.destroy(); image.destroy(); readback.destroy(); device.destroy();
    }
  });
  expect(result.primary.geometry[0]).toBe(-2);
  expect(result.primary.alphaBits).toBe(0xbc00); // rgba16float -1 marks a known unresolved calculation.
  expect(result.lighting.history).toEqual(result.savedMean);
  expect(result.lighting.geometry[0]).toBe(1); // A lighting failure does not corrupt canonical primary geometry.
  expect(result.lighting.alphaBits).toBe(0xbc00);
  expect(result.recovered.history[3]).toBe(8);
  expect(result.recovered.alphaBits).toBe(0x4800); // Successful count 8 in binary16.
  for (let channel = 0; channel < 3; channel++) {
    const expected = (result.savedMean[channel]! * 7 + result.reference[channel]!) / 8;
    expect(result.recovered.history[channel]).toBeCloseTo(expected, 6);
  }
  expect(result.colours[0]).toEqual(result.colours[1]);
  expect(result.colours[1]).toEqual(result.colours[2]);
  for (const colour of result.colours) {
    expect(colour[0]! - colour[1]!).toBeGreaterThan(80);
    expect(colour[2]! - colour[1]!).toBeGreaterThan(80);
    expect(colour[3]).toBe(255);
  }
});

test('explorer blends its stable preview in linear light and reaches the raw mean at 32 samples', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { PRESENT_SHADER } = await import('/src/shaders/present.wgsl.ts');
    const adapter = await navigator.gpu.requestAdapter(); const device = await adapter!.requestDevice();
    const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const geometry = device.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const source = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const preview = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const output = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const readback = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      const data = new ArrayBuffer(16); new Float32Array(data)[0] = 1; new Uint32Array(data).set([0, 1, 1], 1);
      device.queue.writeBuffer(uniform, 0, data);
      device.queue.writeBuffer(geometry, 0, new Float32Array([1, 0, 0, 1, 0.01, 8, 32, 0.01]));
      device.queue.writeTexture({ texture: preview }, new Uint16Array([0x3400, 0x3800, 0x3000, 0]), { bytesPerRow: 8 }, [1, 1]);
      const module = device.createShaderModule({ code: PRESENT_SHADER });
      const pipeline = await device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'vertex_main' },
        fragment: { module, entryPoint: 'fragment_main', targets: [{ format: 'rgba8unorm' }] } });
      const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: source.createView() }, { binding: 1, resource: { buffer: uniform } },
        { binding: 2, resource: { buffer: geometry } }, { binding: 3, resource: preview.createView() },
      ] });
      const results = [];
      for (const [count, half] of [[0, 0], [16, 0x4c00], [32, 0x5000], [64, 0x5400]]) {
        device.queue.writeTexture({ texture: source }, new Uint16Array([0x3800, 0x3000, 0x3c00, half!]), { bytesPerRow: 8 }, [1, 1]);
        const encoder = device.createCommandEncoder(); const pass = encoder.beginRenderPass({ colorAttachments: [{ view: output.createView(), loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(pipeline); pass.setBindGroup(0, bindings); pass.draw(3); pass.end();
        encoder.copyTextureToBuffer({ texture: output }, { buffer: readback, bytesPerRow: 256 }, [1, 1]);
        device.queue.submit([encoder.finish()]); await readback.mapAsync(GPUMapMode.READ);
        results.push({ count: count!, colour: [...new Uint8Array(readback.getMappedRange(), 0, 4)] }); readback.unmap();
      }
      return results;
    } finally {
      if (readback.mapState === 'mapped') readback.unmap();
      uniform.destroy(); geometry.destroy(); source.destroy(); preview.destroy(); output.destroy(); readback.destroy(); device.destroy();
    }
  });
  const preview = [0.25, 0.5, 0.125], mean = [0.5, 0.125, 1];
  const display = (value: number): number => {
    const aces = Math.min(1, Math.max(0, value * (2.51 * value + 0.03) / (value * (2.43 * value + 0.59) + 0.14)));
    return Math.round(255 * (aces <= 0.0031308 ? 12.92 * aces : 1.055 * aces ** (1 / 2.4) - 0.055));
  };
  for (const result of results) {
    for (let channel = 0; channel < 3; channel++) {
      const blend = Math.min(1, result.count / 32);
      const expected = display(preview[channel]! * (1 - blend) + mean[channel]! * blend);
      expect(Math.abs(result.colour[channel]! - expected)).toBeLessThanOrEqual(1);
    }
    expect(result.colour[3]).toBe(255);
  }
});
