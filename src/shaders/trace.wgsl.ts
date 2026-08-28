export const TRACE_SHADER = /* wgsl */ `
const TWO_PI: f32 = 6.283185307179586;
const MAX_FRACTAL_ITERATIONS: u32 = 256u;
const MAX_PRIMARY_STEPS: u32 = 512u;
const MAX_SECONDARY_STEPS: u32 = 160u;
const MAX_PATH_BOUNCES: u32 = 3u;
const MAX_OFFLINE_BATCH: u32 = 4u;

struct TraceUniforms {
  // xy: allocated tile size, z: sample index low word, w: 2x2 phase
  local_resolution_sample_phase: vec4u,
  // xy: full-frame resolution, zw: tile origin
  full_resolution_tile_origin: vec4u,
  camera_pivot_hi_scale: vec4f,
  camera_pivot_lo_fov: vec4f,
  camera_forward_precision: vec4f,
  camera_right_epsilon: vec4f,
  camera_up_safety: vec4f,
  // x: view light, y: environment, z: crevice mix, w: bailout
  lighting: vec4f,
  palette_a_power: vec4f,
  palette_b_phase: vec4f,
  palette_c_bound: vec4f,
  // x: DE iterations, y: march steps, z: path bounces, w: flight flag
  limits: vec4u,
  // x: seed, y: sample high word, z: offline batch, w: deep precision flag
  random: vec4u,
};

struct DistanceResult {
  distance: f32,
  trap: f32,
  iterations: f32,
  escaped: f32,
};

struct RayHit {
  position: vec3f,
  distance: f32,
  epsilon: f32,
  trap: f32,
  iterations: f32,
  hit: bool,
};

struct Basis {
  tangent: vec3f,
  bitangent: vec3f,
};

struct DS {
  hi: f32,
  lo: f32,
};

struct DS3 {
  x: DS,
  y: DS,
  z: DS,
};

@group(0) @binding(0) var<uniform> uniforms: TraceUniforms;
@group(0) @binding(1) var<storage, read_write> history: array<vec4f>;
// x: local ray distance (-1 for miss), y: trap, z: iterations,
// w: octahedrally packed normal bits.
@group(0) @binding(2) var<storage, read_write> geometry: array<vec4f>;
@group(0) @binding(3) var display: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<storage, read_write> precision_test_output: array<vec4f>;

fn ds_from(value: f32) -> DS {
  return DS(value, 0.0);
}

fn ds_value(value: DS) -> f32 {
  return value.hi + value.lo;
}

fn ds_normalize(hi: f32, lo: f32) -> DS {
  let sum = hi + lo;
  return DS(sum, lo - (sum - hi));
}

fn ds_add(a: DS, b: DS) -> DS {
  let sum = a.hi + b.hi;
  let virtual_b = sum - a.hi;
  let error = (a.hi - (sum - virtual_b)) + (b.hi - virtual_b) + a.lo + b.lo;
  return ds_normalize(sum, error);
}

fn ds_negate(value: DS) -> DS {
  return DS(-value.hi, -value.lo);
}

fn ds_subtract(a: DS, b: DS) -> DS {
  return ds_add(a, ds_negate(b));
}

fn split_f32(value: f32) -> vec2f {
  let scaled = value * 4097.0;
  let high = scaled - (scaled - value);
  return vec2f(high, value - high);
}

fn ds_multiply(a: DS, b: DS) -> DS {
  let product = a.hi * b.hi;
  let a_split = split_f32(a.hi);
  let b_split = split_f32(b.hi);
  let error = ((a_split.x * b_split.x - product) + a_split.x * b_split.y + a_split.y * b_split.x) +
    a_split.y * b_split.y + a.hi * b.lo + a.lo * b.hi + a.lo * b.lo;
  return ds_normalize(product, error);
}

fn ds_scale(value: DS, scale: f32) -> DS {
  return ds_multiply(value, ds_from(scale));
}

fn ds_reciprocal(value: DS) -> DS {
  let estimate = 1.0 / value.hi;
  let residual = ds_subtract(ds_from(1.0), ds_multiply(value, ds_from(estimate)));
  return ds_add(ds_from(estimate), ds_scale(residual, estimate));
}

fn ds_divide(a: DS, b: DS) -> DS {
  return ds_multiply(a, ds_reciprocal(b));
}

fn ds_sqrt(value: DS) -> DS {
  let estimate = sqrt(max(ds_value(value), 0.0));
  if (!(estimate > 0.0)) {
    return ds_from(0.0);
  }
  let residual = ds_subtract(value, ds_multiply(ds_from(estimate), ds_from(estimate)));
  return ds_add(ds_from(estimate), ds_scale(residual, 0.5 / estimate));
}

fn ds3_value(value: DS3) -> vec3f {
  return vec3f(ds_value(value.x), ds_value(value.y), ds_value(value.z));
}

fn ds3_add(a: DS3, b: DS3) -> DS3 {
  return DS3(ds_add(a.x, b.x), ds_add(a.y, b.y), ds_add(a.z, b.z));
}

fn ds3_length(value: DS3) -> DS {
  let squared = ds_add(
    ds_add(ds_multiply(value.x, value.x), ds_multiply(value.y, value.y)),
    ds_multiply(value.z, value.z)
  );
  return ds_sqrt(squared);
}

// A complex double-single is laid out as (real.hi, real.lo, imag.hi, imag.lo).
fn ds_complex_multiply(a: vec4f, b: vec4f) -> vec4f {
  let ar = DS(a.x, a.y);
  let ai = DS(a.z, a.w);
  let br = DS(b.x, b.y);
  let bi = DS(b.z, b.w);
  let real = ds_subtract(ds_multiply(ar, br), ds_multiply(ai, bi));
  let imaginary = ds_add(ds_multiply(ar, bi), ds_multiply(ai, br));
  return vec4f(real.hi, real.lo, imaginary.hi, imaginary.lo);
}

fn ds_complex_power(value: vec4f, power: u32) -> vec4f {
  var result = vec4f(1.0, 0.0, 0.0, 0.0);
  var base = value;
  var exponent = power;
  for (var bit = 0u; bit < 5u; bit = bit + 1u) {
    if ((exponent & 1u) != 0u) {
      result = ds_complex_multiply(result, base);
    }
    exponent = exponent >> 1u;
    if (exponent == 0u) {
      break;
    }
    base = ds_complex_multiply(base, base);
  }
  return result;
}

fn power_map_ds(value: DS3, power: u32) -> DS3 {
  let rho = ds_sqrt(ds_add(ds_multiply(value.x, value.x), ds_multiply(value.y, value.y)));
  var azimuth_power = vec4f(1.0, 0.0, 0.0, 0.0);
  if (abs(ds_value(rho)) > 1e-20) {
    let unit_x = ds_divide(value.x, rho);
    let unit_y = ds_divide(value.y, rho);
    azimuth_power = ds_complex_power(
      vec4f(unit_x.hi, unit_x.lo, unit_y.hi, unit_y.lo),
      power
    );
  }
  let elevation_power = ds_complex_power(
    vec4f(rho.hi, rho.lo, value.z.hi, value.z.lo),
    power
  );
  let elevation_real = DS(elevation_power.x, elevation_power.y);
  let elevation_imaginary = DS(elevation_power.z, elevation_power.w);
  let azimuth_real = DS(azimuth_power.x, azimuth_power.y);
  let azimuth_imaginary = DS(azimuth_power.z, azimuth_power.w);
  return DS3(
    ds_multiply(elevation_real, azimuth_real),
    ds_multiply(elevation_real, azimuth_imaginary),
    elevation_imaginary
  );
}

fn complex_multiply(a: vec2f, b: vec2f) -> vec2f {
  return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

fn complex_power(value: vec2f, power: u32) -> vec2f {
  var result = vec2f(1.0, 0.0);
  var base = value;
  var exponent = power;
  for (var bit = 0u; bit < 5u; bit = bit + 1u) {
    if ((exponent & 1u) != 0u) {
      result = complex_multiply(result, base);
    }
    exponent = exponent >> 1u;
    if (exponent == 0u) {
      break;
    }
    base = complex_multiply(base, base);
  }
  return result;
}

fn power_map_f32(value: vec3f, power: u32) -> vec3f {
  let rho = length(value.xy);
  var azimuth_power = vec2f(1.0, 0.0);
  if (rho > 1e-12) {
    azimuth_power = complex_power(value.xy / rho, power);
  }
  let elevation_power = complex_power(vec2f(rho, value.z), power);
  return vec3f(
    elevation_power.x * azimuth_power.x,
    elevation_power.x * azimuth_power.y,
    elevation_power.y
  );
}

fn absolute_point_ds(local_point: vec3f) -> DS3 {
  let high = uniforms.camera_pivot_hi_scale.xyz;
  let low = uniforms.camera_pivot_lo_fov.xyz;
  let scale = uniforms.camera_pivot_hi_scale.w;
  return DS3(
    ds_add(DS(high.x, low.x), ds_from(scale * local_point.x)),
    ds_add(DS(high.y, low.y), ds_from(scale * local_point.y)),
    ds_add(DS(high.z, low.z), ds_from(scale * local_point.z))
  );
}

fn absolute_point_f32(local_point: vec3f) -> vec3f {
  return uniforms.camera_pivot_hi_scale.xyz + uniforms.camera_pivot_lo_fov.xyz +
    uniforms.camera_pivot_hi_scale.w * local_point;
}

fn mandelbulb_distance_f32(point: vec3f) -> DistanceResult {
  let power = clamp(u32(uniforms.palette_a_power.w), 2u, 16u);
  let bailout = max(uniforms.lighting.w, 2.0);
  let scale = max(abs(uniforms.camera_pivot_hi_scale.w), 1e-30);
  var orbit = point;
  var derivative = 1.0;
  var radius = 0.0;
  var trap = 1e10;
  var iteration = 0u;
  var escaped = false;

  for (var i = 0u; i < MAX_FRACTAL_ITERATIONS; i = i + 1u) {
    if (i >= uniforms.limits.x) {
      break;
    }
    radius = length(orbit);
    if (!(radius >= 0.0)) {
      return DistanceResult(0.0, 0.0, f32(i), 0.0);
    }
    if (radius > bailout) {
      iteration = i;
      escaped = true;
      break;
    }
    trap = min(trap, min(length(orbit.xy), abs(orbit.z)));
    let safe_radius = max(radius, 1e-10);
    derivative = min(f32(power) * pow(safe_radius, f32(power - 1u)) * derivative + 1.0, 1e30);
    orbit = power_map_f32(orbit, power) + point;
    iteration = i + 1u;
  }

  if (!escaped) {
    return DistanceResult(0.0, max(trap, 0.0), f32(iteration), 0.0);
  }
  let safe_radius = max(radius, 1.000001);
  let world_distance = max(0.0, 0.5 * safe_radius * log(safe_radius) / max(derivative, 1e-20));
  return DistanceResult(
    min(world_distance / scale, uniforms.palette_c_bound.w / scale),
    max(trap, 0.0),
    f32(iteration),
    1.0
  );
}

fn mandelbulb_distance_ds(point: DS3) -> DistanceResult {
  let power = clamp(u32(uniforms.palette_a_power.w), 2u, 16u);
  let bailout = max(uniforms.lighting.w, 2.0);
  let scale = max(abs(uniforms.camera_pivot_hi_scale.w), 1e-30);
  var orbit = point;
  var derivative = 1.0;
  var radius = 0.0;
  var trap = 1e10;
  var iteration = 0u;
  var escaped = false;

  for (var i = 0u; i < MAX_FRACTAL_ITERATIONS; i = i + 1u) {
    if (i >= uniforms.limits.x) {
      break;
    }
    let radius_ds = ds3_length(orbit);
    radius = ds_value(radius_ds);
    if (!(radius >= 0.0)) {
      return DistanceResult(0.0, 0.0, f32(i), 0.0);
    }
    if (radius > bailout) {
      iteration = i;
      escaped = true;
      break;
    }
    let approximate = ds3_value(orbit);
    trap = min(trap, min(length(approximate.xy), abs(approximate.z)));
    let safe_radius = max(radius, 1e-10);
    derivative = min(f32(power) * pow(safe_radius, f32(power - 1u)) * derivative + 1.0, 1e30);
    orbit = ds3_add(power_map_ds(orbit, power), point);
    iteration = i + 1u;
  }

  if (!escaped) {
    return DistanceResult(0.0, max(trap, 0.0), f32(iteration), 0.0);
  }
  let safe_radius = max(radius, 1.000001);
  let world_distance = max(0.0, 0.5 * safe_radius * log(safe_radius) / max(derivative, 1e-20));
  return DistanceResult(
    min(world_distance / scale, uniforms.palette_c_bound.w / scale),
    max(trap, 0.0),
    f32(iteration),
    1.0
  );
}

fn mandelbulb_distance(local_point: vec3f) -> DistanceResult {
  if (uniforms.random.w != 0u) {
    return mandelbulb_distance_ds(absolute_point_ds(local_point));
  }
  return mandelbulb_distance_f32(absolute_point_f32(local_point));
}

fn accepted_epsilon(distance_along_ray: f32, secondary: bool) -> f32 {
  let full_height = max(f32(uniforms.full_resolution_tile_origin.y), 1.0);
  let footprint = 2.0 * max(distance_along_ray, 0.25) * uniforms.camera_pivot_lo_fov.w / full_height;
  let scale = max(abs(uniforms.camera_pivot_hi_scale.w), 1e-30);
  let requested = uniforms.camera_right_epsilon.w / scale;
  var epsilon = max(uniforms.camera_forward_precision.w, min(requested, 0.25 * footprint));
  if (secondary) {
    epsilon = max(epsilon * 2.0, 0.5 * footprint);
  }
  return epsilon;
}

fn march_ray(origin: vec3f, direction: vec3f, secondary: bool) -> RayHit {
  let step_limit = select(uniforms.limits.y, min(uniforms.limits.y, MAX_SECONDARY_STEPS), secondary);
  let scale = max(abs(uniforms.camera_pivot_hi_scale.w), 1e-30);
  let bound = uniforms.palette_c_bound.w;
  var distance_along_ray = 0.0;
  var position = origin;
  var last = DistanceResult(0.0, 0.0, 0.0, 0.0);
  var epsilon = accepted_epsilon(1.0, secondary);

  for (var step = 0u; step < MAX_PRIMARY_STEPS; step = step + 1u) {
    if (step >= step_limit || distance_along_ray * scale > 8.0) {
      break;
    }
    position = origin + direction * distance_along_ray;
    let approximate = absolute_point_f32(position);
    if (length(approximate) > bound && dot(approximate, direction) > 0.0) {
      break;
    }
    last = mandelbulb_distance(position);
    epsilon = accepted_epsilon(distance_along_ray, secondary);
    if (last.distance < epsilon) {
      return RayHit(position, distance_along_ray, epsilon, last.trap, last.iterations, true);
    }
    let safe_step = max(last.distance * uniforms.camera_up_safety.w, epsilon * 0.2);
    distance_along_ray = distance_along_ray + safe_step;
    if (!(distance_along_ray >= 0.0)) {
      break;
    }
  }
  return RayHit(position, distance_along_ray, epsilon, last.trap, last.iterations, false);
}

fn surface_normal(position: vec3f, local_epsilon: f32) -> vec3f {
  let epsilon = max(local_epsilon * 2.0, uniforms.camera_forward_precision.w * 2.0);
  let k0 = vec3f(1.0, -1.0, -1.0);
  let k1 = vec3f(-1.0, -1.0, 1.0);
  let k2 = vec3f(-1.0, 1.0, -1.0);
  let k3 = vec3f(1.0, 1.0, 1.0);
  let gradient =
    k0 * mandelbulb_distance(position + epsilon * k0).distance +
    k1 * mandelbulb_distance(position + epsilon * k1).distance +
    k2 * mandelbulb_distance(position + epsilon * k2).distance +
    k3 * mandelbulb_distance(position + epsilon * k3).distance;
  let magnitude = length(gradient);
  if (!(magnitude > 1e-12)) {
    return normalize(absolute_point_f32(position) + vec3f(1e-6, 0.0, 0.0));
  }
  return gradient / magnitude;
}

fn encode_octahedral(normal: vec3f) -> u32 {
  var projected = normal / max(abs(normal.x) + abs(normal.y) + abs(normal.z), 1e-12);
  if (projected.z < 0.0) {
    projected = vec3f(
      (1.0 - abs(projected.y)) * select(-1.0, 1.0, projected.x >= 0.0),
      (1.0 - abs(projected.x)) * select(-1.0, 1.0, projected.y >= 0.0),
      projected.z
    );
  }
  return pack2x16snorm(projected.xy);
}

fn decode_octahedral(packed: u32) -> vec3f {
  let projected = unpack2x16snorm(packed);
  var normal = vec3f(projected, 1.0 - abs(projected.x) - abs(projected.y));
  if (normal.z < 0.0) {
    normal = vec3f(
      (1.0 - abs(normal.y)) * select(-1.0, 1.0, normal.x >= 0.0),
      (1.0 - abs(normal.x)) * select(-1.0, 1.0, normal.y >= 0.0),
      normal.z
    );
  }
  return normalize(normal);
}

fn pcg_hash(input: u32) -> u32 {
  var state = input * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  state = (word >> 22u) ^ word;
  return state;
}

fn random_float(state: ptr<function, u32>) -> f32 {
  let value = pcg_hash(*state);
  *state = value;
  return f32(value >> 8u) * (1.0 / 16777216.0);
}

fn make_basis(normal: vec3f) -> Basis {
  let helper = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(normal.y) > 0.98);
  let tangent = normalize(cross(helper, normal));
  return Basis(tangent, cross(normal, tangent));
}

fn sample_cosine_hemisphere(normal: vec3f, state: ptr<function, u32>) -> vec3f {
  let u1 = random_float(state);
  let u2 = random_float(state);
  let radius = sqrt(u1);
  let angle = TWO_PI * u2;
  let local = vec3f(radius * cos(angle), radius * sin(angle), sqrt(max(0.0, 1.0 - u1)));
  let basis = make_basis(normal);
  return normalize(basis.tangent * local.x + basis.bitangent * local.y + normal * local.z);
}

fn linearize_srgb(color: vec3f) -> vec3f {
  let low = color / 12.92;
  let high = pow((color + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(high, low, color <= vec3f(0.04045));
}

fn material_albedo(trap: f32, iterations: f32) -> vec3f {
  let phase = uniforms.palette_b_phase.w;
  let coordinate = fract(-log2(max(trap, 1e-9)) * 0.135 + iterations * 0.031 + phase);
  var color: vec3f;
  if (coordinate < 0.5) {
    color = mix(uniforms.palette_a_power.xyz, uniforms.palette_b_phase.xyz, coordinate * 2.0);
  } else {
    color = mix(uniforms.palette_b_phase.xyz, uniforms.palette_c_bound.xyz, (coordinate - 0.5) * 2.0);
  }
  return clamp(linearize_srgb(color), vec3f(0.018), vec3f(0.92));
}

fn environment_radiance(direction: vec3f) -> vec3f {
  let forward = normalize(uniforms.camera_forward_precision.xyz);
  let dome_axis = -forward;
  let dome = select(0.0, uniforms.lighting.x, dot(direction, dome_axis) > 0.0);
  let vertical = 0.2 + 0.8 * clamp(direction.z * 0.5 + 0.5, 0.0, 1.0);
  let background = mix(vec3f(0.018, 0.024, 0.032), vec3f(0.14, 0.17, 0.19), vertical) * uniforms.lighting.y;
  return vec3f(dome) + background;
}

fn analytic_surface(albedo: vec3f, normal: vec3f) -> vec3f {
  let dome_axis = -normalize(uniforms.camera_forward_precision.xyz);
  let dome_irradiance = 0.5 * (1.0 + clamp(dot(normal, dome_axis), -1.0, 1.0));
  let ambient = uniforms.lighting.y * 0.12;
  return albedo * (uniforms.lighting.x * dome_irradiance + ambient);
}

fn camera_direction(local_pixel: vec2u) -> vec3f {
  let full_resolution = vec2f(uniforms.full_resolution_tile_origin.xy);
  let global_pixel = vec2f(local_pixel + uniforms.full_resolution_tile_origin.zw);
  var ndc = ((global_pixel + vec2f(0.5)) / full_resolution) * 2.0 - vec2f(1.0);
  ndc.y = -ndc.y;
  let forward = normalize(uniforms.camera_forward_precision.xyz);
  let right = normalize(uniforms.camera_right_epsilon.xyz);
  let up = normalize(uniforms.camera_up_safety.xyz);
  return normalize(
    forward +
    right * (ndc.x * full_resolution.x / max(full_resolution.y, 1.0) * uniforms.camera_pivot_lo_fov.w) +
    up * (ndc.y * uniforms.camera_pivot_lo_fov.w)
  );
}

fn camera_origin() -> vec3f {
  return -normalize(uniforms.camera_forward_precision.xyz);
}

fn trace_primary(pixel: vec2u) -> RayHit {
  return march_ray(camera_origin(), camera_direction(pixel), false);
}

fn orient_normal(normal: vec3f, ray_direction: vec3f) -> vec3f {
  return select(normal, -normal, dot(normal, ray_direction) > 0.0);
}

fn trace_indirect(pixel: vec2u, sample_index: u32, record: vec4f) -> vec3f {
  if (record.x < 0.0 || uniforms.limits.z <= 1u) {
    return vec3f(0.0);
  }
  let width = uniforms.full_resolution_tile_origin.x;
  let global_pixel = pixel + uniforms.full_resolution_tile_origin.zw;
  var random_state = pcg_hash(
    global_pixel.x + global_pixel.y * width + sample_index * 0x9e3779b9u +
    uniforms.random.x + uniforms.random.y * 0x85ebca6bu
  );
  let primary_direction = camera_direction(pixel);
  var normal = decode_octahedral(bitcast<u32>(record.w));
  normal = orient_normal(normal, primary_direction);
  let primary_albedo = material_albedo(record.y, record.z);
  var throughput = primary_albedo;
  var origin = camera_origin() + primary_direction * record.x + normal * accepted_epsilon(record.x, true) * 4.0;
  var direction = sample_cosine_hemisphere(normal, &random_state);

  for (var bounce = 1u; bounce < MAX_PATH_BOUNCES; bounce = bounce + 1u) {
    if (bounce >= uniforms.limits.z) {
      break;
    }
    let hit = march_ray(origin, direction, true);
    if (!hit.hit) {
      return throughput * environment_radiance(direction);
    }
    var next_normal = surface_normal(hit.position, hit.epsilon);
    next_normal = orient_normal(next_normal, direction);
    throughput = throughput * material_albedo(hit.trap, hit.iterations);
    if (bounce >= 2u) {
      let survival = clamp(max(throughput.x, max(throughput.y, throughput.z)), 0.1, 0.95);
      if (random_float(&random_state) > survival) {
        return vec3f(0.0);
      }
      throughput = throughput / survival;
    }
    origin = hit.position + next_normal * hit.epsilon * 4.0;
    direction = sample_cosine_hemisphere(next_normal, &random_state);
  }
  return vec3f(0.0);
}

fn shade_geometry(pixel: vec2u, record: vec4f) -> vec3f {
  if (record.x < 0.0) {
    return environment_radiance(camera_direction(pixel));
  }
  let normal = orient_normal(decode_octahedral(bitcast<u32>(record.w)), camera_direction(pixel));
  return analytic_surface(material_albedo(record.y, record.z), normal);
}

fn accumulate_indirect(pixel: vec2u, sample_index: u32) {
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  let index = pixel.y * dimensions.x + pixel.x;
  let record = geometry[index];
  if (record.x < 0.0) {
    textureStore(display, pixel, vec4f(environment_radiance(camera_direction(pixel)), 1.0));
    return;
  }
  let sample = trace_indirect(pixel, sample_index, record);
  let previous = history[index];
  let previous_count = max(previous.w, 0.0);
  let next_count = min(previous_count + 1.0, 16777216.0);
  let mean = previous.xyz + (sample - previous.xyz) / max(next_count, 1.0);
  history[index] = vec4f(mean, next_count);
  let analytic = shade_geometry(pixel, record);
  let crevice = select(
    0.0,
    clamp(uniforms.lighting.z, 0.0, 0.5),
    uniforms.limits.z > 1u
  );
  textureStore(display, pixel, vec4f((1.0 - crevice) * analytic + crevice * mean, 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn trace_flight(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  let hit = trace_primary(pixel);
  if (!hit.hit) {
    textureStore(display, pixel, vec4f(environment_radiance(camera_direction(pixel)), 1.0));
    return;
  }
  let normal = orient_normal(surface_normal(hit.position, hit.epsilon), camera_direction(pixel));
  let albedo = material_albedo(hit.trap, hit.iterations);
  textureStore(display, pixel, vec4f(analytic_surface(albedo, normal), 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn trace_geometry(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  let index = pixel.y * dimensions.x + pixel.x;
  let direction = camera_direction(pixel);
  let hit = trace_primary(pixel);
  if (!hit.hit) {
    geometry[index] = vec4f(-1.0, 0.0, 0.0, 0.0);
    textureStore(display, pixel, vec4f(environment_radiance(direction), 1.0));
    return;
  }
  let normal = orient_normal(surface_normal(hit.position, hit.epsilon), direction);
  let record = vec4f(hit.distance, hit.trap, hit.iterations, bitcast<f32>(encode_octahedral(normal)));
  geometry[index] = record;
  textureStore(display, pixel, vec4f(shade_geometry(pixel, record), 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn trace_progressive(@builtin(global_invocation_id) id: vec3u) {
  let phase = uniforms.local_resolution_sample_phase.w & 3u;
  let phase_offset = vec2u(phase & 1u, (phase >> 1u) & 1u);
  let pixel = id.xy * 2u + phase_offset;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  accumulate_indirect(pixel, uniforms.local_resolution_sample_phase.z);
}

@compute @workgroup_size(8, 8, 1)
fn shade_cached_geometry(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  let index = pixel.y * dimensions.x + pixel.x;
  textureStore(display, pixel, vec4f(shade_geometry(pixel, geometry[index]), 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn trace_offline(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  let batch = clamp(uniforms.random.z, 1u, MAX_OFFLINE_BATCH);
  for (var index = 0u; index < MAX_OFFLINE_BATCH; index = index + 1u) {
    if (index >= batch) {
      break;
    }
    accumulate_indirect(pixel, uniforms.local_resolution_sample_phase.z + index);
  }
}

@compute @workgroup_size(8, 8, 1)
fn clear_display(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  if (any(pixel >= uniforms.local_resolution_sample_phase.xy)) {
    return;
  }
  textureStore(display, pixel, vec4f(0.006, 0.01, 0.016, 1.0));
}

@compute @workgroup_size(1, 1, 1)
fn precision_self_test(@builtin(global_invocation_id) id: vec3u) {
  if (any(id != vec3u(0u))) {
    return;
  }
  let point = DS3(DS(0.25, 1e-8), DS(-0.3, -2e-8), DS(0.1, 3e-8));
  var orbit = point;
  for (var iteration = 0u; iteration < 3u; iteration = iteration + 1u) {
    orbit = ds3_add(power_map_ds(orbit, 8u), point);
  }
  precision_test_output[0] = vec4f(orbit.x.hi, orbit.x.lo, orbit.y.hi, orbit.y.lo);
  precision_test_output[1] = vec4f(orbit.z.hi, orbit.z.lo, 44.0, 1.0);
}
`;
