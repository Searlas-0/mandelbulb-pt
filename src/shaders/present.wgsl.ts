export const PRESENT_SHADER = /* wgsl */ `
struct PresentUniforms {
  exposure: f32,
  _padding: vec3f,
};

@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<uniform> uniforms: PresentUniforms;

struct VertexOutput {
  @builtin(position) position: vec4f,
};

fn aces_film(color: vec3f) -> vec3f {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((color * (a * color + b)) / (color * (c * color + d) + e), vec3f(0.0), vec3f(1.0));
}

fn linear_to_srgb(color: vec3f) -> vec3f {
  let low = color * 12.92;
  let high = 1.055 * pow(color, vec3f(1.0 / 2.4)) - vec3f(0.055);
  return select(high, low, color <= vec3f(0.0031308));
}

@vertex
fn vertex_main(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
  let positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0)
  );
  return VertexOutput(vec4f(positions[vertex_index], 0.0, 1.0));
}

@fragment
fn fragment_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let dimensions = textureDimensions(source);
  let pixel = min(vec2u(position.xy), dimensions - vec2u(1u));
  let hdr = max(textureLoad(source, vec2i(pixel), 0).xyz * uniforms.exposure, vec3f(0.0));
  return vec4f(linear_to_srgb(aces_film(hdr)), 1.0);
}
`;

export const CAPTURE_SHADER = /* wgsl */ `
struct PresentUniforms {
  exposure: f32,
  _padding: vec3f,
};

@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var destination: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> uniforms: PresentUniforms;

fn aces_film(color: vec3f) -> vec3f {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((color * (a * color + b)) / (color * (c * color + d) + e), vec3f(0.0), vec3f(1.0));
}

fn linear_to_srgb(color: vec3f) -> vec3f {
  let low = color * 12.92;
  let high = 1.055 * pow(color, vec3f(1.0 / 2.4)) - vec3f(0.055);
  return select(high, low, color <= vec3f(0.0031308));
}

@compute @workgroup_size(8, 8, 1)
fn capture_main(@builtin(global_invocation_id) id: vec3u) {
  let dimensions = textureDimensions(destination);
  if (any(id.xy >= dimensions)) {
    return;
  }
  let hdr = max(textureLoad(source, vec2i(id.xy), 0).xyz * uniforms.exposure, vec3f(0.0));
  textureStore(destination, id.xy, vec4f(linear_to_srgb(aces_film(hdr)), 1.0));
}
`;
