export const PRESENT_SHADER = /* wgsl */ `
struct Presentation { exposure: f32, colour: u32, width: u32, height: u32, };
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<uniform> uniforms: Presentation;
@group(0) @binding(2) var<storage, read> geometry: array<vec4f>;
@group(0) @binding(3) var preview: texture_2d<f32>;
fn aces(color: vec3f) -> vec3f {
  return clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
fn srgb(color: vec3f) -> vec3f {
  return select(1.055 * pow(color, vec3f(1.0 / 2.4)) - vec3f(0.055), color * 12.92, color <= vec3f(0.0031308));
}
fn heat(t: f32) -> vec3f {
  return clamp(vec3f(1.5 - abs(4.0 * t - 3.0), 1.5 - abs(4.0 * t - 2.0), 1.5 - abs(4.0 * t - 1.0)), vec3f(0.0), vec3f(1.0));
}
@vertex fn vertex_main(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  let positions = array<vec2f, 3>(vec2f(-1.0,-1.0), vec2f(3.0,-1.0), vec2f(-1.0,3.0));
  return vec4f(positions[id], 0.0, 1.0);
}
@fragment fn fragment_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = min(vec2u(position.xy), vec2u(uniforms.width - 1u, uniforms.height - 1u));
  let record = geometry[(pixel.y * uniforms.width + pixel.x) * 2u];
  let detail = geometry[(pixel.y * uniforms.width + pixel.x) * 2u + 1u];
  let image = textureLoad(source, vec2i(pixel), 0);
  if (record.x == -2.0 || image.w < 0.0) { return vec4f(srgb(aces(vec3f(0.6, 0.05, 0.55))), 1.0); }
  if (uniforms.colour > 0u && record.x >= 0.0) {
    let amount = select(detail.y / 64.0, detail.z / 256.0, uniforms.colour == 2u);
    return vec4f(heat(clamp(amount, 0.0, 1.0)), 1.0);
  }
  // The explorer gradually replaces its stable preview with the unbiased mean.
  // This is presentation only; history and the teaching image retain raw samples.
  let baseline = textureLoad(preview, vec2i(pixel), 0).xyz;
  let estimate = mix(baseline, image.xyz, clamp(image.w / 32.0, 0.0, 1.0));
  let colour = max(estimate * uniforms.exposure, vec3f(0.0));
  return vec4f(srgb(aces(colour)), 1.0);
}
`;
