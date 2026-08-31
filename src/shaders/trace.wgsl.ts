export const TRACE_SHADER = /* wgsl */ `
const TWO_PI: f32 = 6.283185307179586;
const MAX_FRACTAL_ITERATIONS: u32 = 256u;
const MAX_PRIMARY_STEPS: u32 = 768u;
const MAX_SECONDARY_STEPS: u32 = 192u;
const MAX_PATH_BOUNCES: u32 = 8u;
const MAX_OFFLINE_BATCH: u32 = 4u;
override ENABLE_TRIPLE_SINGLE: bool = true;

struct TraceUniforms {
  // xy: allocated tile size, z: sample index low word, w: 2x2 phase
  local_resolution_sample_phase: vec4u,
  // xy: full-frame resolution, zw: tile origin
  full_resolution_tile_origin: vec4u,
  // xyz: camera-origin expansion head/middle; w: local-to-world scale/FOV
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
  // x: seed, y: sample high word, z: offline batch, w: bulb precision (0/1/2)
  random: vec4u,
  // x: GGX roughness, y: dielectric F0, z: dome angular radius, w: denoise
  material: vec4f,
  // x: scene kind, y: Lab view, z: lighting mode, w: denoiser enabled
  scene_flags: vec4u,
  // x: focus scale mantissa, y: focus octave, z: explorer log2 scale, w: aperture
  scene_scale: vec4f,
  // xy: Mandelbrot focus, zw: log-distance chart clamps
  landscape_focus: vec4f,
  // x: height, y: chart mantissa, z: chart octave, w: focus log2
  landscape_shape: vec4f,
  landscape_focus_world: vec4f,
  // x: deep coordinate mantissa, y: deep coordinate octave,
  // z: uploaded reference samples, w: perturbation enabled
  deep_landscape: vec4f,
  // xyz: third camera-origin expansion component; w reserved
  camera_pivot_tail: vec4f,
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
  estimate: f32,
  classification: f32,
  steps: f32,
  hit: bool,
};

struct RayInterval {
  near: f32,
  far: f32,
  intersects: bool,
};

struct Basis {
  tangent: vec3f,
  bitangent: vec3f,
};

struct CameraRay {
  origin: vec3f,
  direction: vec3f,
};

struct BsdfEvaluation {
  value: vec3f,
  diffuse: vec3f,
  specular: vec3f,
  pdf: f32,
};

struct BsdfSample {
  direction: vec3f,
  weight: vec3f,
  pdf: f32,
  specular: bool,
};

struct PathSample {
  radiance: vec3f,
  direct: f32,
  diffuse: f32,
  specular: f32,
  guide_primary: vec4f,
  guide_detail: vec4f,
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

struct TS {
  hi: f32,
  mid: f32,
  lo: f32,
};

struct TS3 {
  x: TS,
  y: TS,
  z: TS,
};

struct TSComplex {
  real: TS,
  imaginary: TS,
};

/** Complex number represented as value times two to the exponent. */
struct ScaledComplex {
  value: vec2f,
  exponent: f32,
};

@group(0) @binding(0) var<uniform> uniforms: TraceUniforms;
@group(0) @binding(1) var<storage, read_write> history: array<vec4f>;
// x: local ray distance (-1 for miss), y: trap, z: iterations,
// w: octahedrally packed normal bits.
@group(0) @binding(2) var<storage, read_write> geometry: array<vec4f>;
@group(0) @binding(3) var display: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<storage, read_write> precision_test_output: array<vec4f>;
// Running luminance mean/M2 and three transport AOV means.
@group(0) @binding(5) var<storage, read_write> moments: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> transport_aov: array<vec4f>;
// Exact-center Mandelbrot reference samples packed as
// (real.hi, real.lo, imaginary.hi, imaginary.lo).
@group(0) @binding(7) var<storage, read> landscape_reference: array<vec4f>;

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
  let estimate = 1.0 / ds_value(value);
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

fn ds_power(value: DS, power: u32) -> DS {
  var result = ds_from(1.0);
  var base = value;
  var exponent = power;
  for (var bit = 0u; bit < 5u; bit = bit + 1u) {
    if ((exponent & 1u) != 0u) {
      result = ds_multiply(result, base);
    }
    exponent = exponent >> 1u;
    if (exponent == 0u) {
      break;
    }
    base = ds_multiply(base, base);
  }
  return result;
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

fn two_sum(a: f32, b: f32) -> vec2f {
  let sum = a + b;
  let virtual_b = sum - a;
  let error = (a - (sum - virtual_b)) + (b - virtual_b);
  return vec2f(sum, error);
}

fn ts_from(value: f32) -> TS {
  return TS(value, 0.0, 0.0);
}

fn ts_value(value: TS) -> f32 {
  return value.hi + value.mid + value.lo;
}

fn ts_add_scalar(a: TS, b: f32) -> TS {
  // Error-free grow-expansion step from the most significant component down.
  // Each rounding residual is handed to the next limb instead of being folded
  // into a single DS error word.
  let leading = two_sum(a.hi, b);
  let middle = two_sum(a.mid, leading.y);
  let lower = two_sum(a.lo, middle.y);
  return TS(leading.x, middle.x, lower.x + lower.y);
}

fn ts_compress(value: TS) -> TS {
  // Error-free compression naturally promotes a surviving middle limb after
  // cancellation and contains no data-dependent control flow for a compiler
  // to specialize through the recurrence.
  let first = two_sum(value.hi, value.mid);
  let second = two_sum(first.x, value.lo);
  let tail = two_sum(first.y, second.y);
  let top = two_sum(second.x, tail.x);
  let bottom = two_sum(top.y, tail.y);
  return TS(top.x, bottom.x, bottom.y);
}

fn ts_add_raw(a: TS, b: TS) -> TS {
  var result = ts_add_scalar(a, b.lo);
  result = ts_add_scalar(result, b.mid);
  result = ts_add_scalar(result, b.hi);
  return result;
}

fn ts_add(a: TS, b: TS) -> TS {
  return ts_compress(ts_add_raw(a, b));
}

fn ts_negate(value: TS) -> TS {
  return TS(-value.hi, -value.mid, -value.lo);
}

fn ts_subtract(a: TS, b: TS) -> TS {
  return ts_add(a, ts_negate(b));
}

fn ts_multiply(a: TS, b: TS) -> TS {
  // The leading and hi×mid products need error-free products to populate the
  // third limb. Terms below O(2^-72) cannot affect the guarded 62-bit target,
  // so omitting them keeps the generated GPU program compact enough to compile
  // interactively without weakening the advertised precision tier.
  let leading = ds_multiply(ds_from(a.hi), ds_from(b.hi));
  var result = TS(leading.hi, leading.lo, 0.0);
  let high_middle = ds_multiply(ds_from(a.hi), ds_from(b.mid));
  result = ts_add_raw(result, TS(high_middle.hi, high_middle.lo, 0.0));
  let middle_high = ds_multiply(ds_from(a.mid), ds_from(b.hi));
  result = ts_add_raw(result, TS(middle_high.hi, middle_high.lo, 0.0));
  result = ts_add_scalar(result, a.hi * b.lo);
  result = ts_add_scalar(result, a.lo * b.hi);
  result = ts_add_scalar(result, a.mid * b.mid);
  return result;
}

fn ts_scale(value: TS, scale: f32) -> TS {
  return ts_multiply(value, ts_from(scale));
}

fn ts_reciprocal(value: TS) -> TS {
  var estimate = ts_from(1.0 / ts_value(value));
  for (var iteration = 0u; iteration < 2u; iteration = iteration + 1u) {
    let residual = ts_subtract(ts_from(1.0), ts_multiply(value, estimate));
    estimate = ts_add(estimate, ts_multiply(estimate, residual));
  }
  return estimate;
}

fn ts_divide(a: TS, b: TS) -> TS {
  return ts_multiply(a, ts_reciprocal(b));
}

fn ts_sqrt(value: TS) -> TS {
  let initial = sqrt(max(ts_value(value), 0.0));
  if (!(initial > 0.0)) {
    return ts_from(0.0);
  }
  var estimate = ts_from(initial);
  for (var iteration = 0u; iteration < 2u; iteration = iteration + 1u) {
    let residual = ts_subtract(value, ts_multiply(estimate, estimate));
    estimate = ts_add(estimate, ts_divide(residual, ts_scale(estimate, 2.0)));
  }
  return estimate;
}

fn ts_power(value: TS, power: u32) -> TS {
  var result = ts_from(1.0);
  var base = value;
  var exponent = power;
  for (var bit = 0u; bit < 5u; bit = bit + 1u) {
    if ((exponent & 1u) != 0u) {
      result = ts_multiply(result, base);
    }
    exponent = exponent >> 1u;
    if (exponent == 0u) {
      break;
    }
    base = ts_multiply(base, base);
  }
  return result;
}

fn ts3_value(value: TS3) -> vec3f {
  return vec3f(ts_value(value.x), ts_value(value.y), ts_value(value.z));
}

fn ts3_add(a: TS3, b: TS3) -> TS3 {
  return TS3(ts_add(a.x, b.x), ts_add(a.y, b.y), ts_add(a.z, b.z));
}

fn ts3_length(value: TS3) -> TS {
  return ts_sqrt(ts_add(
    ts_add(ts_multiply(value.x, value.x), ts_multiply(value.y, value.y)),
    ts_multiply(value.z, value.z)
  ));
}

fn ts_complex_multiply(a: TSComplex, b: TSComplex) -> TSComplex {
  return TSComplex(
    ts_subtract(ts_multiply(a.real, b.real), ts_multiply(a.imaginary, b.imaginary)),
    ts_add(ts_multiply(a.real, b.imaginary), ts_multiply(a.imaginary, b.real))
  );
}

fn ts_complex_power(value: TSComplex, power: u32) -> TSComplex {
  var result = TSComplex(ts_from(1.0), ts_from(0.0));
  var base = value;
  var exponent = power;
  for (var bit = 0u; bit < 5u; bit = bit + 1u) {
    if ((exponent & 1u) != 0u) {
      result = ts_complex_multiply(result, base);
    }
    exponent = exponent >> 1u;
    if (exponent == 0u) {
      break;
    }
    base = ts_complex_multiply(base, base);
  }
  return result;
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
  let polar_power = ds_complex_power(
    vec4f(value.z.hi, value.z.lo, rho.hi, rho.lo),
    power
  );
  let polar_real = DS(polar_power.x, polar_power.y);
  let polar_imaginary = DS(polar_power.z, polar_power.w);
  let azimuth_real = DS(azimuth_power.x, azimuth_power.y);
  let azimuth_imaginary = DS(azimuth_power.z, azimuth_power.w);
  return DS3(
    ds_multiply(polar_imaginary, azimuth_real),
    ds_multiply(polar_imaginary, azimuth_imaginary),
    polar_real
  );
}

fn power_map_ts(value: TS3, power: u32) -> TS3 {
  let rho = ts_sqrt(ts_add(ts_multiply(value.x, value.x), ts_multiply(value.y, value.y)));
  var azimuth_power = TSComplex(ts_from(1.0), ts_from(0.0));
  if (abs(ts_value(rho)) > 1e-30) {
    azimuth_power = ts_complex_power(
      TSComplex(ts_divide(value.x, rho), ts_divide(value.y, rho)),
      power
    );
  }
  let polar_power = ts_complex_power(TSComplex(value.z, rho), power);
  return TS3(
    ts_multiply(polar_power.imaginary, azimuth_power.real),
    ts_multiply(polar_power.imaginary, azimuth_power.imaginary),
    polar_power.real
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

fn scaled_zero() -> ScaledComplex {
  return ScaledComplex(vec2f(0.0), 0.0);
}

fn scaled_normalize(value: vec2f, exponent: f32) -> ScaledComplex {
  let magnitude = max(abs(value.x), abs(value.y));
  if (!(magnitude > 0.0)) {
    return scaled_zero();
  }
  let shift = floor(log2(magnitude));
  return ScaledComplex(value * exp2(-shift), exponent + shift);
}

fn scaled_add(a: ScaledComplex, b: ScaledComplex) -> ScaledComplex {
  if (!(max(abs(a.value.x), abs(a.value.y)) > 0.0)) {
    return b;
  }
  if (!(max(abs(b.value.x), abs(b.value.y)) > 0.0)) {
    return a;
  }
  let exponent = max(a.exponent, b.exponent);
  let a_shift = clamp(a.exponent - exponent, -126.0, 0.0);
  let b_shift = clamp(b.exponent - exponent, -126.0, 0.0);
  return scaled_normalize(
    a.value * exp2(a_shift) + b.value * exp2(b_shift),
    exponent
  );
}

fn scaled_complex_multiply(a: ScaledComplex, b: ScaledComplex) -> ScaledComplex {
  return scaled_normalize(complex_multiply(a.value, b.value), a.exponent + b.exponent);
}

fn scaled_multiply_vec(a: ScaledComplex, b: vec2f) -> ScaledComplex {
  return scaled_normalize(complex_multiply(a.value, b), a.exponent);
}

fn scaled_reference(index: u32) -> ScaledComplex {
  let packed = landscape_reference[index];
  return scaled_add(
    scaled_normalize(packed.xz, 0.0),
    scaled_normalize(packed.yw, 0.0)
  );
}

fn scaled_multiply_reference(value: ScaledComplex, packed: vec4f) -> ScaledComplex {
  let high = scaled_multiply_vec(value, packed.xz);
  let low = scaled_multiply_vec(value, packed.yw);
  return scaled_add(high, low);
}

fn scaled_log2_magnitude(value: ScaledComplex) -> f32 {
  return value.exponent + log2(max(length(value.value), 1e-30));
}

fn power_map_f32(value: vec3f, power: u32) -> vec3f {
  let rho = length(value.xy);
  var azimuth_power = vec2f(1.0, 0.0);
  if (rho > 1e-12) {
    azimuth_power = complex_power(value.xy / rho, power);
  }
  let polar_power = complex_power(vec2f(value.z, rho), power);
  return vec3f(
    polar_power.y * azimuth_power.x,
    polar_power.y * azimuth_power.y,
    polar_power.x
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

fn absolute_point_ts(local_point: vec3f) -> TS3 {
  let high = uniforms.camera_pivot_hi_scale.xyz;
  let middle = uniforms.camera_pivot_lo_fov.xyz;
  let low = uniforms.camera_pivot_tail.xyz;
  let scale = uniforms.camera_pivot_hi_scale.w;
  return TS3(
    ts_add(TS(high.x, middle.x, low.x), ts_from(scale * local_point.x)),
    ts_add(TS(high.y, middle.y, low.y), ts_from(scale * local_point.y)),
    ts_add(TS(high.z, middle.z, low.z), ts_from(scale * local_point.z))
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
  var derivative = ds_from(1.0);
  var radius_ds = ds_from(0.0);
  var radius = 0.0;
  var trap = 1e10;
  var iteration = 0u;
  var escaped = false;

  for (var i = 0u; i < MAX_FRACTAL_ITERATIONS; i = i + 1u) {
    if (i >= uniforms.limits.x) {
      break;
    }
    radius_ds = ds3_length(orbit);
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
    var safe_radius = radius_ds;
    if (!(radius > 1e-10)) {
      safe_radius = ds_from(1e-10);
    }
    let next_derivative = ds_add(
      ds_scale(ds_multiply(ds_power(safe_radius, power - 1u), derivative), f32(power)),
      ds_from(1.0)
    );
    if (
      !(next_derivative.hi >= 0.0)
      || !(abs(next_derivative.lo) <= 1e30)
      || next_derivative.hi > 1e30
    ) {
      derivative = ds_from(1e30);
    } else {
      derivative = next_derivative;
    }
    orbit = ds3_add(power_map_ds(orbit, power), point);
    iteration = i + 1u;
  }

  if (!escaped) {
    return DistanceResult(0.0, max(trap, 0.0), f32(iteration), 0.0);
  }
  let safe_radius = max(radius, 1.000001);
  let world_distance = ds_divide(
    ds_scale(radius_ds, 0.5 * log(safe_radius)),
    derivative
  );
  return DistanceResult(
    min(max(ds_value(world_distance) / scale, 0.0), uniforms.palette_c_bound.w / scale),
    max(trap, 0.0),
    f32(iteration),
    1.0
  );
}

fn mandelbulb_distance_ts(point: TS3) -> DistanceResult {
  let power = clamp(u32(uniforms.palette_a_power.w), 2u, 16u);
  let bailout = max(uniforms.lighting.w, 2.0);
  let scale = max(abs(uniforms.camera_pivot_hi_scale.w), 1e-30);
  var orbit = point;
  var derivative = ts_from(1.0);
  var radius_ts = ts_from(0.0);
  var radius = 0.0;
  var trap = 1e10;
  var iteration = 0u;
  var escaped = false;

  for (var i = 0u; i < MAX_FRACTAL_ITERATIONS; i = i + 1u) {
    if (i >= uniforms.limits.x) {
      break;
    }
    radius_ts = ts3_length(orbit);
    radius = ts_value(radius_ts);
    if (!(radius >= 0.0)) {
      return DistanceResult(0.0, 0.0, f32(i), 0.0);
    }
    if (radius > bailout) {
      iteration = i;
      escaped = true;
      break;
    }
    let approximate = ts3_value(orbit);
    trap = min(trap, min(length(approximate.xy), abs(approximate.z)));
    var safe_radius = radius_ts;
    if (!(radius > 1e-10)) {
      safe_radius = ts_from(1e-10);
    }
    let next_derivative = ts_add(
      ts_scale(ts_multiply(ts_power(safe_radius, power - 1u), derivative), f32(power)),
      ts_from(1.0)
    );
    if (
      !(next_derivative.hi >= 0.0)
      || !(abs(next_derivative.mid) <= 1e30)
      || !(abs(next_derivative.lo) <= 1e30)
      || next_derivative.hi > 1e30
    ) {
      derivative = ts_from(1e30);
    } else {
      derivative = next_derivative;
    }
    orbit = ts3_add(power_map_ts(orbit, power), point);
    iteration = i + 1u;
  }

  if (!escaped) {
    return DistanceResult(0.0, max(trap, 0.0), f32(iteration), 0.0);
  }
  let safe_radius = max(radius, 1.000001);
  let world_distance = ts_divide(
    ts_scale(radius_ts, 0.5 * log(safe_radius)),
    derivative
  );
  return DistanceResult(
    min(max(ts_value(world_distance) / scale, 0.0), uniforms.palette_c_bound.w / scale),
    max(trap, 0.0),
    f32(iteration),
    1.0
  );
}

fn mandelbulb_distance(local_point: vec3f) -> DistanceResult {
  if (ENABLE_TRIPLE_SINGLE && uniforms.random.w >= 2u) {
    return mandelbulb_distance_ts(absolute_point_ts(local_point));
  }
  if (uniforms.random.w == 1u) {
    return mandelbulb_distance_ds(absolute_point_ds(local_point));
  }
  return mandelbulb_distance_f32(absolute_point_f32(local_point));
}

fn quintic_smooth(value: f32) -> f32 {
  let t = clamp(value, 0.0, 1.0);
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

fn certified_mandelbrot_interior(c: vec2f) -> bool {
  let shifted = c - vec2f(0.25, 0.0);
  let q = dot(shifted, shifted);
  let cardioid = q * (q + shifted.x) <= 0.25 * c.y * c.y;
  let period_two = dot(c + vec2f(1.0, 0.0), c + vec2f(1.0, 0.0)) <= 0.0625;
  return cardioid || period_two;
}

// Returns log2 of the exterior distance in distance, raw DE in trap, and a
// classification code in escaped: 1 certified interior, 2 escaped, 3 bounded.
fn mandelbrot_orbit(c: vec2f) -> DistanceResult {
  if (certified_mandelbrot_interior(c)) {
    return DistanceResult(-128.0, 0.0, 0.0, 1.0);
  }
  var z = vec2f(0.0);
  var derivative = vec2f(0.0);
  var iteration = 0u;
  var did_escape = false;
  for (var i = 0u; i < MAX_FRACTAL_ITERATIONS; i = i + 1u) {
    if (i >= uniforms.limits.x) {
      break;
    }
    derivative = vec2f(
      2.0 * (z.x * derivative.x - z.y * derivative.y) + 1.0,
      2.0 * (z.x * derivative.y + z.y * derivative.x)
    );
    z = vec2f(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    iteration = i + 1u;
    if (dot(z, z) > 256.0) {
      did_escape = true;
      break;
    }
  }
  if (!did_escape) {
    return DistanceResult(-128.0, 0.0, f32(iteration), 3.0);
  }
  let radius = max(length(z), 1.000001);
  let estimate = max(0.5 * radius * log(radius) / max(length(derivative), 1e-30), 1e-38);
  return DistanceResult(log2(estimate), estimate, f32(iteration), 2.0);
}

/**
 * Deep Mandelbrot evaluation about an exact host-built reference orbit.
 * The perturbation and derivative carry an explicit base-two exponent, so a
 * viewport delta such as 2^-800 never has to exist as a denormal GPU float.
 */
fn mandelbrot_perturbation(local_xy: vec2f) -> DistanceResult {
  let reference_length = u32(max(uniforms.deep_landscape.z, 0.0));
  if (uniforms.deep_landscape.w < 0.5 || reference_length < 2u) {
    let coordinate_scale = landscape_coordinate_scale();
    return mandelbrot_orbit(uniforms.landscape_focus.xy + local_xy * coordinate_scale);
  }

  let delta_c = scaled_normalize(
    local_xy * uniforms.deep_landscape.x,
    uniforms.deep_landscape.y
  );
  var delta = scaled_zero();
  var actual = scaled_zero();
  var derivative = scaled_zero();
  var iteration = 0u;
  let iteration_limit = min(uniforms.limits.x, reference_length - 1u);

  for (var i = 0u; i < MAX_FRACTAL_ITERATIONS; i = i + 1u) {
    if (i >= iteration_limit) {
      break;
    }
    // D_(n+1) = 2 z_n D_n + 1, evaluated in exponent-scaled form.
    derivative = scaled_add(
      scaled_multiply_vec(scaled_complex_multiply(actual, derivative), vec2f(2.0, 0.0)),
      scaled_normalize(vec2f(1.0, 0.0), 0.0)
    );

    // delta_(n+1) = 2 Z_n delta_n + delta_n^2 + delta_c.
    let reference_z = landscape_reference[i];
    let linear = scaled_multiply_vec(
      scaled_multiply_reference(delta, reference_z),
      vec2f(2.0, 0.0)
    );
    delta = scaled_add(
      scaled_add(linear, scaled_complex_multiply(delta, delta)),
      delta_c
    );
    actual = scaled_add(scaled_reference(i + 1u), delta);
    iteration = i + 1u;

    let radius_log2 = scaled_log2_magnitude(actual);
    if (radius_log2 > 4.0) {
      let derivative_log2 = scaled_log2_magnitude(derivative);
      let log_distance = -1.0 + radius_log2
        + log2(max(radius_log2 * 0.6931471805599453, 1e-30))
        - derivative_log2;
      return DistanceResult(log_distance, 0.0, f32(iteration), 2.0);
    }
  }

  // A completed non-escaping reference is a bounded result. A reference that
  // ended early is reported separately so Render Lab never implies proof.
  let complete = iteration >= uniforms.limits.x;
  return DistanceResult(
    uniforms.deep_landscape.y - 32.0,
    0.0,
    f32(iteration),
    select(4.0, 3.0, complete)
  );
}

fn landscape_coordinate_scale() -> f32 {
  let chart = uniforms.landscape_shape.y * exp2(clamp(uniforms.landscape_shape.z, -120.0, 120.0));
  return max(abs(chart * uniforms.camera_pivot_hi_scale.w), 1e-38);
}

fn landscape_chart(local_xy: vec2f) -> DistanceResult {
  let coordinate_scale = landscape_coordinate_scale();
  let use_perturbation = uniforms.deep_landscape.w >= 0.5;
  var orbit: DistanceResult;
  if (use_perturbation) {
    orbit = mandelbrot_perturbation(local_xy);
  } else {
    orbit = mandelbrot_orbit(uniforms.landscape_focus.xy + local_xy * coordinate_scale);
  }
  let q_near = uniforms.landscape_focus.z;
  let q_far = max(q_near + 0.25, uniforms.landscape_focus.w);
  let coordinate_log2 = select(
    log2(coordinate_scale),
    log2(max(uniforms.deep_landscape.x, 1e-30)) + uniforms.deep_landscape.y,
    use_perturbation
  );
  let normalized_log_distance = orbit.distance - coordinate_log2;
  let t = (q_far - normalized_log_distance) / (q_far - q_near);
  let profile = select(quintic_smooth(t), 1.0, orbit.escaped != 2.0);
  // The focus is vertically pinned to zero. This is a scale-normalized chart,
  // not a fixed Euclidean embedding of the Mandelbrot set.
  let height = uniforms.landscape_shape.x * (profile - 1.0);
  let normalized_estimate = exp2(clamp(normalized_log_distance, -120.0, 120.0));
  return DistanceResult(height, normalized_estimate, orbit.iterations, orbit.escaped);
}

// Convert a camera-pivot-relative ray point into the spatial chart whose
// origin carries the exact Mandelbrot focus. Automatic-tour checkpoints keep
// both terms small; the exact complex exponent remains in deep_landscape.
fn landscape_chart_point(local_point: vec3f) -> vec3f {
  let scale = max(abs(uniforms.camera_pivot_hi_scale.w), 1e-30);
  let camera = uniforms.camera_pivot_hi_scale.xyz + uniforms.camera_pivot_lo_fov.xyz;
  return local_point + (camera - uniforms.landscape_focus_world.xyz) / scale;
}

fn scene_signed_field(local_point: vec3f) -> f32 {
  if (uniforms.scene_flags.x == 1u) {
    let chart_point = landscape_chart_point(local_point);
    return chart_point.z - landscape_chart(chart_point.xy).distance;
  }
  return mandelbulb_distance(local_point).distance;
}

fn scene_distance(local_point: vec3f) -> DistanceResult {
  if (uniforms.scene_flags.x == 1u) {
    let chart_point = landscape_chart_point(local_point);
    let chart = landscape_chart(chart_point.xy);
    // Tangent-plane distance with a conservative global slope guard. Bracketed
    // refinement in march_ray supplies the final intersection accuracy.
    return DistanceResult(abs(chart_point.z - chart.distance) * 0.38, chart.trap, chart.iterations, chart.escaped);
  }
  return mandelbulb_distance(local_point);
}

fn accepted_epsilon(distance_along_ray: f32, secondary: bool) -> f32 {
  let full_height = max(f32(uniforms.full_resolution_tile_origin.y), 1.0);
  // The focal point is mathematical, not a finite camera body: footprint
  // follows the actual ray distance all the way into sub-pixel crevices.
  let footprint = 2.0 * max(distance_along_ray, 1e-30) * uniforms.camera_pivot_lo_fov.w / full_height;
  let scale = max(abs(uniforms.camera_pivot_hi_scale.w), 1e-30);
  let requested = uniforms.camera_right_epsilon.w / scale;
  var epsilon = max(uniforms.camera_forward_precision.w, min(requested, 0.25 * footprint));
  if (secondary) {
    epsilon = max(epsilon * 2.0, 0.5 * footprint);
  }
  return epsilon;
}

// Intersect the ray with a conservative enclosure before marching. This is a
// geometric termination condition, unlike a fixed camera-relative far plane:
// it remains valid when a deep view makes the same world-space enclosure span
// an enormous local distance.
fn scene_ray_interval(origin: vec3f, direction: vec3f) -> RayInterval {
  if (uniforms.scene_flags.x == 0u) {
    let scale = max(abs(uniforms.camera_pivot_hi_scale.w), 1e-30);
    var world_origin = absolute_point_f32(origin);
    if (uniforms.random.w == 1u) {
      world_origin = ds3_value(absolute_point_ds(origin));
    } else if (ENABLE_TRIPLE_SINGLE && uniforms.random.w >= 2u) {
      world_origin = ts3_value(absolute_point_ts(origin));
    }
    let radius = uniforms.palette_c_bound.w;
    let projected = dot(world_origin, direction);
    let discriminant = projected * projected - (dot(world_origin, world_origin) - radius * radius);
    if (!(discriminant >= 0.0)) {
      return RayInterval(0.0, 0.0, false);
    }
    let root = sqrt(discriminant);
    let near = (-projected - root) / scale;
    let far = (-projected + root) / scale;
    if (!(far >= 0.0)) {
      return RayInterval(0.0, 0.0, false);
    }
    return RayInterval(max(near, 0.0), far, true);
  }

  // landscape_chart always lies in the vertical slab between zero and the
  // negative height amplitude. Once a ray exits that slab it cannot return to
  // the single-valued height field, regardless of its horizontal position.
  let chart_origin = landscape_chart_point(origin);
  let first_height = 0.0;
  let second_height = -uniforms.landscape_shape.x;
  let minimum_height = min(first_height, second_height);
  let maximum_height = max(first_height, second_height);
  if (direction.z == 0.0) {
    let inside_slab = chart_origin.z >= minimum_height && chart_origin.z <= maximum_height;
    return RayInterval(0.0, 3.0e38, inside_slab);
  }
  let first_crossing = (minimum_height - chart_origin.z) / direction.z;
  let second_crossing = (maximum_height - chart_origin.z) / direction.z;
  let near = min(first_crossing, second_crossing);
  let far = max(first_crossing, second_crossing);
  if (!(far >= 0.0)) {
    return RayInterval(0.0, 0.0, false);
  }
  return RayInterval(max(near, 0.0), far, true);
}

fn refine_distance_threshold(
  origin: vec3f,
  direction: vec3f,
  initial_lower: f32,
  initial_upper: f32,
  secondary: bool,
) -> f32 {
  var lower = initial_lower;
  var upper = initial_upper;
  for (var refinement = 0u; refinement < 8u; refinement = refinement + 1u) {
    let midpoint = 0.5 * (lower + upper);
    let sample = scene_distance(origin + direction * midpoint);
    let residual = sample.distance - accepted_epsilon(midpoint, secondary);
    if (residual <= 0.0) {
      upper = midpoint;
    } else {
      lower = midpoint;
    }
  }
  return 0.5 * (lower + upper);
}

fn refine_landscape_intersection(
  origin: vec3f,
  direction: vec3f,
  initial_lower: f32,
  initial_upper: f32,
  initial_lower_field: f32,
  crossed_surface: bool,
  secondary: bool,
) -> f32 {
  var lower = initial_lower;
  var upper = initial_upper;
  var lower_field = initial_lower_field;
  for (var refinement = 0u; refinement < 8u; refinement = refinement + 1u) {
    let midpoint = 0.5 * (lower + upper);
    let midpoint_field = scene_signed_field(origin + direction * midpoint);
    let is_upper = select(
      abs(midpoint_field) <= accepted_epsilon(midpoint, secondary),
      midpoint_field * lower_field <= 0.0,
      crossed_surface,
    );
    if (is_upper) {
      upper = midpoint;
    } else {
      lower = midpoint;
      lower_field = midpoint_field;
    }
  }
  return 0.5 * (lower + upper);
}

fn march_ray(origin: vec3f, direction: vec3f, secondary: bool) -> RayHit {
  let step_limit = select(uniforms.limits.y, min(uniforms.limits.y, MAX_SECONDARY_STEPS), secondary);
  let interval = scene_ray_interval(origin, direction);
  if (!interval.intersects) {
    return RayHit(origin, 0.0, accepted_epsilon(0.0, secondary), 0.0, 0.0, 0.0, 0.0, 0.0, false);
  }
  var distance_along_ray = interval.near;
  var position = origin;
  var last = DistanceResult(0.0, 0.0, 0.0, 0.0);
  var epsilon = accepted_epsilon(1.0, secondary);
  var previous_distance = distance_along_ray;
  var previous_field = 0.0;
  var previous_clearance = 0.0;
  var has_previous = false;
  var steps_taken = 0u;

  for (var step = 0u; step < MAX_PRIMARY_STEPS; step = step + 1u) {
    if (step >= step_limit || distance_along_ray > interval.far) {
      break;
    }
    position = origin + direction * distance_along_ray;
    last = scene_distance(position);
    steps_taken = step + 1u;
    epsilon = accepted_epsilon(distance_along_ray, secondary);
    if (uniforms.scene_flags.x == 1u) {
      let field = scene_signed_field(position);
      let crossed_surface = has_previous && field * previous_field < 0.0;
      if (abs(field) <= epsilon || crossed_surface) {
        if (has_previous) {
          distance_along_ray = refine_landscape_intersection(
            origin,
            direction,
            previous_distance,
            distance_along_ray,
            previous_field,
            crossed_surface,
            secondary,
          );
          position = origin + direction * distance_along_ray;
          last = scene_distance(position);
          epsilon = accepted_epsilon(distance_along_ray, secondary);
        }
        return RayHit(position, distance_along_ray, epsilon, last.trap, last.iterations, last.distance, last.escaped, f32(steps_taken), true);
      }
      previous_field = field;
    } else {
      let clearance = last.distance - epsilon;
      if (clearance <= 0.0) {
        if (has_previous && previous_clearance > 0.0) {
          distance_along_ray = refine_distance_threshold(
            origin,
            direction,
            previous_distance,
            distance_along_ray,
            secondary,
          );
          position = origin + direction * distance_along_ray;
          last = scene_distance(position);
          epsilon = accepted_epsilon(distance_along_ray, secondary);
        }
        return RayHit(position, distance_along_ray, epsilon, last.trap, last.iterations, last.distance, last.escaped, f32(steps_taken), true);
      }
      previous_clearance = clearance;
    }
    previous_distance = distance_along_ray;
    has_previous = true;
    let safe_step = max(last.distance * uniforms.camera_up_safety.w, epsilon * 0.2);
    distance_along_ray = distance_along_ray + safe_step;
    if (!(distance_along_ray >= 0.0)) {
      break;
    }
  }
  return RayHit(position, distance_along_ray, epsilon, last.trap, last.iterations, last.distance, last.escaped, f32(steps_taken), false);
}

fn surface_normal(position: vec3f, local_epsilon: f32) -> vec3f {
  let epsilon = max(local_epsilon * 2.0, uniforms.camera_forward_precision.w * 2.0);
  let k0 = vec3f(1.0, -1.0, -1.0);
  let k1 = vec3f(-1.0, -1.0, 1.0);
  let k2 = vec3f(-1.0, 1.0, -1.0);
  let k3 = vec3f(1.0, 1.0, 1.0);
  var gradient: vec3f;
  if (uniforms.scene_flags.x == 1u) {
    gradient =
      k0 * scene_signed_field(position + epsilon * k0) +
      k1 * scene_signed_field(position + epsilon * k1) +
      k2 * scene_signed_field(position + epsilon * k2) +
      k3 * scene_signed_field(position + epsilon * k3);
  } else {
    gradient =
      k0 * scene_distance(position + epsilon * k0).distance +
      k1 * scene_distance(position + epsilon * k1).distance +
      k2 * scene_distance(position + epsilon * k2).distance +
      k3 * scene_distance(position + epsilon * k3).distance;
  }
  let magnitude = length(gradient);
  if (!(magnitude > 1e-12)) {
    return select(normalize(absolute_point_f32(position) + vec3f(1e-6, 0.0, 0.0)), vec3f(0.0, 0.0, 1.0), uniforms.scene_flags.x == 1u);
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
  return clamp(linearize_srgb(color), vec3f(0.012), vec3f(0.78));
}

fn luminance(color: vec3f) -> f32 {
  return dot(color, vec3f(0.2126, 0.7152, 0.0722));
}

fn view_light_axis() -> vec3f {
  let behind_camera = -normalize(uniforms.camera_forward_precision.xyz);
  if (uniforms.scene_flags.z == 1u) {
    return behind_camera;
  }
  // The geological dome follows camera yaw while retaining an elevated
  // component, keeping both frontal cliffs and upward-facing terrain legible.
  return normalize(behind_camera + vec3f(0.0, 0.0, 0.62));
}

fn dome_cosine_radius() -> f32 {
  let angle = select(
    uniforms.material.z,
    min(uniforms.material.z, 0.42),
    uniforms.scene_flags.z == 1u
  );
  return cos(angle);
}

fn environment_radiance(direction: vec3f) -> vec3f {
  let dome_axis = view_light_axis();
  let cosine_radius = dome_cosine_radius();
  let dome = smoothstep(cosine_radius, 1.0, dot(direction, dome_axis));
  let vertical = 0.3 + 0.7 * clamp(direction.z * 0.5 + 0.5, 0.0, 1.0);
  let background = mix(vec3f(0.018, 0.022, 0.024), vec3f(0.11, 0.125, 0.13), vertical)
    * uniforms.lighting.y;
  let studio = vec3f(1.0, 0.965, 0.91) * uniforms.lighting.x * dome;
  return background + studio;
}

fn fresnel_schlick(cosine: f32) -> vec3f {
  let f0 = vec3f(uniforms.material.y);
  return f0 + (vec3f(1.0) - f0) * pow(1.0 - clamp(cosine, 0.0, 1.0), 5.0);
}

fn ggx_distribution(normal_dot_half: f32) -> f32 {
  let alpha = uniforms.material.x * uniforms.material.x;
  let alpha2 = alpha * alpha;
  let denominator = normal_dot_half * normal_dot_half * (alpha2 - 1.0) + 1.0;
  return alpha2 / max(3.14159265359 * denominator * denominator, 1e-7);
}

fn smith_g1(normal_dot_direction: f32) -> f32 {
  let alpha = uniforms.material.x * uniforms.material.x;
  let alpha2 = alpha * alpha;
  let cosine2 = normal_dot_direction * normal_dot_direction;
  return 2.0 * normal_dot_direction /
    max(normal_dot_direction + sqrt(alpha2 + (1.0 - alpha2) * cosine2), 1e-6);
}

fn evaluate_bsdf(normal: vec3f, view: vec3f, light: vec3f, albedo: vec3f) -> BsdfEvaluation {
  let n_dot_v = max(dot(normal, view), 0.0);
  let n_dot_l = max(dot(normal, light), 0.0);
  if (!(n_dot_v > 0.0 && n_dot_l > 0.0)) {
    return BsdfEvaluation(vec3f(0.0), vec3f(0.0), vec3f(0.0), 0.0);
  }
  let half_vector = normalize(view + light);
  let n_dot_h = max(dot(normal, half_vector), 0.0);
  let v_dot_h = max(dot(view, half_vector), 1e-6);
  let fresnel = fresnel_schlick(v_dot_h);
  let diffuse = (vec3f(1.0) - fresnel) * albedo * (1.0 / 3.14159265359);
  let specular = fresnel * ggx_distribution(n_dot_h)
    * smith_g1(n_dot_v) * smith_g1(n_dot_l)
    / max(4.0 * n_dot_v * n_dot_l, 1e-6);
  let diffuse_pdf = n_dot_l * (1.0 / 3.14159265359);
  let specular_pdf = ggx_distribution(n_dot_h) * n_dot_h / max(4.0 * v_dot_h, 1e-6);
  return BsdfEvaluation(diffuse + specular, diffuse, specular, 0.75 * diffuse_pdf + 0.25 * specular_pdf);
}

fn sample_uniform_cone(axis: vec3f, cosine_radius: f32, state: ptr<function, u32>) -> vec3f {
  let z = mix(cosine_radius, 1.0, random_float(state));
  let radial = sqrt(max(0.0, 1.0 - z * z));
  let angle = TWO_PI * random_float(state);
  let basis = make_basis(axis);
  return normalize(
    basis.tangent * (radial * cos(angle))
    + basis.bitangent * (radial * sin(angle))
    + axis * z
  );
}

fn dome_pdf(direction: vec3f) -> f32 {
  let axis = view_light_axis();
  let cosine_radius = dome_cosine_radius();
  let solid_angle = TWO_PI * max(1.0 - cosine_radius, 1e-5);
  return select(0.0, 1.0 / solid_angle, dot(direction, axis) >= cosine_radius);
}

fn sample_dome(state: ptr<function, u32>) -> vec3f {
  let axis = view_light_axis();
  return sample_uniform_cone(axis, dome_cosine_radius(), state);
}

fn power_heuristic(first_pdf: f32, second_pdf: f32) -> f32 {
  let first = first_pdf * first_pdf;
  let second = second_pdf * second_pdf;
  return first / max(first + second, 1e-12);
}

fn sample_ggx_half(normal: vec3f, state: ptr<function, u32>) -> vec3f {
  let alpha = uniforms.material.x * uniforms.material.x;
  let alpha2 = alpha * alpha;
  let u1 = random_float(state);
  let u2 = random_float(state);
  let cosine = sqrt((1.0 - u1) / max(1.0 + (alpha2 - 1.0) * u1, 1e-6));
  let sine = sqrt(max(0.0, 1.0 - cosine * cosine));
  let angle = TWO_PI * u2;
  let basis = make_basis(normal);
  return normalize(
    basis.tangent * (sine * cos(angle))
    + basis.bitangent * (sine * sin(angle))
    + normal * cosine
  );
}

fn sample_bsdf(normal: vec3f, view: vec3f, albedo: vec3f, state: ptr<function, u32>) -> BsdfSample {
  let choose_specular = random_float(state) >= 0.75;
  var direction: vec3f;
  if (choose_specular) {
    direction = reflect(-view, sample_ggx_half(normal, state));
    if (dot(normal, direction) <= 0.0) {
      // The sampled microfacet reflects below the surface and contributes
      // zero; substituting a diffuse direction would not match the mixture PDF.
      return BsdfSample(normal, vec3f(0.0), 0.0, true);
    }
  } else {
    direction = sample_cosine_hemisphere(normal, state);
  }
  let evaluation = evaluate_bsdf(normal, view, direction, albedo);
  let cosine = max(dot(normal, direction), 0.0);
  return BsdfSample(
    direction,
    evaluation.value * cosine / max(evaluation.pdf, 1e-8),
    evaluation.pdf,
    choose_specular
  );
}

fn ambient_occlusion(position: vec3f, normal: vec3f, epsilon: f32) -> f32 {
  var occlusion = 0.0;
  var weight = 1.0;
  for (var index = 1u; index <= 4u; index = index + 1u) {
    let expected = max(epsilon * 5.0, 0.018) * f32(index);
    let actual = scene_distance(position + normal * expected).distance;
    occlusion = occlusion + max(0.0, expected - actual) * weight / max(expected, 1e-6);
    weight = weight * 0.55;
  }
  return clamp(1.0 - uniforms.lighting.z * occlusion, 0.32, 1.0);
}

fn analytic_surface(albedo: vec3f, normal: vec3f, view: vec3f, position: vec3f, epsilon: f32) -> vec3f {
  let light = select(
    view_light_axis(),
    normalize(camera_origin() - position),
    uniforms.scene_flags.z == 1u
  );
  let evaluation = evaluate_bsdf(normal, view, light, albedo);
  let n_dot_l = max(dot(normal, light), 0.0);
  let fill = albedo * uniforms.lighting.y * 0.28;
  let direct = evaluation.value * n_dot_l * uniforms.lighting.x * 1.8;
  return (direct + fill) * ambient_occlusion(position, normal, epsilon);
}

fn camera_direction_offset(local_pixel: vec2u, sample_offset: vec2f) -> vec3f {
  let full_resolution = vec2f(uniforms.full_resolution_tile_origin.xy);
  let global_pixel = vec2f(local_pixel + uniforms.full_resolution_tile_origin.zw);
  var ndc = ((global_pixel + sample_offset) / full_resolution) * 2.0 - vec2f(1.0);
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

fn camera_direction(local_pixel: vec2u) -> vec3f {
  return camera_direction_offset(local_pixel, vec2f(0.5));
}

fn camera_origin() -> vec3f {
  return vec3f(0.0);
}

fn trace_primary(pixel: vec2u) -> RayHit {
  return march_ray(camera_origin(), camera_direction(pixel), false);
}

fn stochastic_camera_ray(pixel: vec2u, state: ptr<function, u32>) -> CameraRay {
  let jitter = vec2f(random_float(state), random_float(state));
  let pinhole_direction = camera_direction_offset(pixel, jitter);
  let aperture = uniforms.scene_scale.w;
  if (!(aperture > 0.0)) {
    return CameraRay(camera_origin(), pinhole_direction);
  }
  let disk_radius = sqrt(random_float(state)) * aperture;
  let disk_angle = TWO_PI * random_float(state);
  let lens_offset = normalize(uniforms.camera_right_epsilon.xyz) * (disk_radius * cos(disk_angle))
    + normalize(uniforms.camera_up_safety.xyz) * (disk_radius * sin(disk_angle));
  let forward = normalize(uniforms.camera_forward_precision.xyz);
  let focus_point = camera_origin() + pinhole_direction / max(dot(pinhole_direction, forward), 0.05);
  let origin = camera_origin() + lens_offset;
  return CameraRay(origin, normalize(focus_point - origin));
}

fn orient_normal(normal: vec3f, ray_direction: vec3f) -> vec3f {
  return select(normal, -normal, dot(normal, ray_direction) > 0.0);
}

fn trace_path(pixel: vec2u, sample_index: u32) -> PathSample {
  let width = uniforms.full_resolution_tile_origin.x;
  let global_pixel = pixel + uniforms.full_resolution_tile_origin.zw;
  var random_state = pcg_hash(
    global_pixel.x + global_pixel.y * width + sample_index * 0x9e3779b9u +
    uniforms.random.x + uniforms.random.y * 0x85ebca6bu
  );
  let camera_ray = stochastic_camera_ray(pixel, &random_state);
  var origin = camera_ray.origin;
  var direction = camera_ray.direction;
  var throughput = vec3f(1.0);
  var radiance = vec3f(0.0);
  var direct_aov = 0.0;
  var diffuse_aov = 0.0;
  var specular_aov = 0.0;
  var previous_pdf = 0.0;
  var previous_specular = false;
  var guide_primary = vec4f(-1.0, 0.0, 0.0, 0.0);
  var guide_detail = vec4f(0.0);

  for (var bounce = 0u; bounce < MAX_PATH_BOUNCES; bounce = bounce + 1u) {
    if (bounce >= uniforms.limits.z) {
      break;
    }
    // Bounce zero is still a primary camera ray. It must use the same march
    // budget and hit epsilon as the sharp geometry pass; only continuation and
    // shadow rays use the deliberately cheaper secondary policy.
    let hit = march_ray(origin, direction, bounce > 0u);
    if (!hit.hit) {
      let light_pdf = dome_pdf(direction);
      let mis = select(1.0, power_heuristic(previous_pdf, light_pdf), bounce > 0u);
      let escaped = throughput * environment_radiance(direction) * mis;
      radiance = radiance + escaped;
      if (previous_specular) {
        specular_aov = specular_aov + luminance(escaped);
      } else {
        diffuse_aov = diffuse_aov + luminance(escaped);
      }
      break;
    }
    var normal = surface_normal(hit.position, hit.epsilon);
    normal = orient_normal(normal, direction);
    if (bounce == 0u) {
      guide_primary = vec4f(
        hit.distance,
        hit.trap,
        hit.iterations,
        bitcast<f32>(encode_octahedral(normal))
      );
      guide_detail = vec4f(hit.estimate, hit.classification, hit.steps, hit.epsilon);
    }
    let view = -direction;
    let albedo = material_albedo(hit.trap, hit.iterations);

    let light_direction = sample_dome(&random_state);
    let light_pdf = dome_pdf(light_direction);
    let evaluation = evaluate_bsdf(normal, view, light_direction, albedo);
    if (light_pdf > 0.0 && evaluation.pdf > 0.0) {
      let shadow_origin = hit.position + normal * hit.epsilon * 5.0;
      let blocked = march_ray(shadow_origin, light_direction, true).hit;
      if (!blocked) {
        let incoming = environment_radiance(light_direction);
        let cosine = max(dot(normal, light_direction), 0.0);
        let mis = power_heuristic(light_pdf, evaluation.pdf);
        let direct = throughput * evaluation.value * incoming * (cosine * mis / light_pdf);
        radiance = radiance + direct;
        direct_aov = direct_aov + luminance(direct);
        diffuse_aov = diffuse_aov + luminance(
          throughput * evaluation.diffuse * incoming * (cosine * mis / light_pdf)
        );
        specular_aov = specular_aov + luminance(
          throughput * evaluation.specular * incoming * (cosine * mis / light_pdf)
        );
      }
    }

    let sampled = sample_bsdf(normal, view, albedo, &random_state);
    if (!(sampled.pdf > 0.0) || any(sampled.weight < vec3f(0.0))) {
      break;
    }
    throughput = throughput * sampled.weight;
    previous_pdf = sampled.pdf;
    previous_specular = sampled.specular;
    origin = hit.position + normal * hit.epsilon * 5.0;
    direction = sampled.direction;

    if (bounce >= 2u) {
      let survive = clamp(max(throughput.x, max(throughput.y, throughput.z)), 0.08, 0.95);
      if (random_float(&random_state) > survive) {
        break;
      }
      throughput = throughput / survive;
    }
  }
  return PathSample(
    max(radiance, vec3f(0.0)),
    direct_aov,
    diffuse_aov,
    specular_aov,
    guide_primary,
    guide_detail
  );
}

fn shade_geometry(pixel: vec2u, record: vec4f, detail: vec4f) -> vec3f {
  if (record.x < 0.0) {
    return environment_radiance(camera_direction(pixel));
  }
  let direction = camera_direction(pixel);
  let normal = orient_normal(decode_octahedral(bitcast<u32>(record.w)), direction);
  let position = camera_origin() + direction * record.x;
  return analytic_surface(
    material_albedo(record.y, record.z),
    normal,
    -direction,
    position,
    max(detail.w, accepted_epsilon(record.x, false))
  );
}

fn heat_map(value: f32) -> vec3f {
  let t = clamp(value, 0.0, 1.0);
  return clamp(vec3f(
    1.5 - abs(4.0 * t - 3.0),
    1.5 - abs(4.0 * t - 2.0),
    1.5 - abs(4.0 * t - 1.0)
  ), vec3f(0.0), vec3f(1.0));
}

fn lab_color(pixel: vec2u, beauty: vec3f) -> vec3f {
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  let index = pixel.y * dimensions.x + pixel.x;
  let record = geometry[index * 2u];
  let detail = geometry[index * 2u + 1u];
  let accumulated = history[index];
  let transport = transport_aov[index];
  let view = uniforms.scene_flags.y;
  if (view == 0u) { return beauty; }
  if (view == 1u) {
    return select(shade_geometry(pixel, record, detail), accumulated.xyz, accumulated.w > 0.0);
  }
  if (view == 2u) {
    return select(vec3f(0.0), material_albedo(record.y, record.z), record.x >= 0.0);
  }
  if (view == 3u) {
    return select(vec3f(0.0), decode_octahedral(bitcast<u32>(record.w)) * 0.5 + 0.5, record.x >= 0.0);
  }
  if (view == 4u) { return heat_map(1.0 - exp(-max(record.x, 0.0) * 0.35)); }
  if (view == 5u) { return heat_map(clamp(-log2(max(detail.x, 1e-9)) / 24.0, 0.0, 1.0)); }
  if (view == 6u) { return heat_map(record.z / max(f32(uniforms.limits.x), 1.0)); }
  if (view == 7u) {
    if (detail.y == 1.0) { return vec3f(0.18, 0.78, 0.42); }
    if (detail.y == 2.0) { return vec3f(0.2, 0.55, 1.0); }
    if (detail.y == 3.0) { return vec3f(0.95, 0.57, 0.15); }
    if (detail.y == 4.0) { return vec3f(0.95, 0.2, 0.62); }
    return vec3f(0.42);
  }
  if (view == 8u) { return heat_map(detail.z / max(f32(uniforms.limits.y), 1.0)); }
  if (view == 9u) { return heat_map(1.0 - exp(-transport.x)); }
  if (view == 10u) { return vec3f(0.28, 0.72, 1.0) * (1.0 - exp(-transport.y)); }
  if (view == 11u) { return vec3f(1.0, 0.66, 0.25) * (1.0 - exp(-transport.z)); }
  if (view == 12u) { return heat_map(clamp(log2(1.0 + max(transport.w, 0.0)) / 8.0, 0.0, 1.0)); }
  if (view == 13u) {
    return select(vec3f(0.2, 0.74, 0.9), vec3f(0.96, 0.55, 0.2), uniforms.random.w != 0u);
  }
  return beauty;
}

fn write_display(pixel: vec2u, beauty: vec3f) {
  textureStore(display, pixel, vec4f(lab_color(pixel, beauty), 1.0));
}

fn accumulate_path(pixel: vec2u, sample_index: u32) {
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  let index = pixel.y * dimensions.x + pixel.x;
  let sample = trace_path(pixel, sample_index);
  let previous = history[index];
  let previous_moments = moments[index];
  let previous_transport = transport_aov[index];
  let next_count = max(
    1.0,
    f32(uniforms.random.y) * 4294967296.0 + f32(sample_index) + 1.0
  );
  let mean = previous.xyz + (sample.radiance - previous.xyz) / next_count;
  let sample_luminance = luminance(sample.radiance);
  let delta = sample_luminance - previous_moments.x;
  let mean_luminance = previous_moments.x + delta / next_count;
  let m2 = previous_moments.y + delta * (sample_luminance - mean_luminance);
  let variance = m2 / max(next_count - 1.0, 1.0);
  let aov_sample = vec3f(sample.direct, sample.diffuse, sample.specular);
  let aov_mean = previous_transport.xyz + (aov_sample - previous_transport.xyz) / next_count;
  history[index] = vec4f(mean, next_count);
  moments[index] = vec4f(mean_luminance, m2, variance, 0.0);
  transport_aov[index] = vec4f(aov_mean, variance);
  geometry[index * 2u] = sample.guide_primary;
  geometry[index * 2u + 1u] = sample.guide_detail;
  write_display(pixel, mean);
}

fn render_flight_pixel(pixel: vec2u, dimensions: vec2u) {
  let hit = trace_primary(pixel);
  let index = pixel.y * dimensions.x + pixel.x;
  if (!hit.hit) {
    geometry[index * 2u] = vec4f(-1.0, 0.0, 0.0, 0.0);
    geometry[index * 2u + 1u] = vec4f(hit.estimate, hit.classification, hit.steps, hit.epsilon);
    write_display(pixel, environment_radiance(camera_direction(pixel)));
    return;
  }
  let direction = camera_direction(pixel);
  let normal = orient_normal(surface_normal(hit.position, hit.epsilon), direction);
  let albedo = material_albedo(hit.trap, hit.iterations);
  let record = vec4f(hit.distance, hit.trap, hit.iterations, bitcast<f32>(encode_octahedral(normal)));
  let detail = vec4f(hit.estimate, hit.classification, hit.steps, hit.epsilon);
  geometry[index * 2u] = record;
  geometry[index * 2u + 1u] = detail;
  write_display(pixel, analytic_surface(albedo, normal, -direction, hit.position, hit.epsilon));
}

fn render_geometry_pixel(pixel: vec2u, dimensions: vec2u) {
  let index = pixel.y * dimensions.x + pixel.x;
  let direction = camera_direction(pixel);
  let hit = trace_primary(pixel);
  if (!hit.hit) {
    geometry[index * 2u] = vec4f(-1.0, 0.0, 0.0, 0.0);
    geometry[index * 2u + 1u] = vec4f(hit.estimate, hit.classification, hit.steps, hit.epsilon);
    write_display(pixel, environment_radiance(direction));
    return;
  }
  let normal = orient_normal(surface_normal(hit.position, hit.epsilon), direction);
  let record = vec4f(hit.distance, hit.trap, hit.iterations, bitcast<f32>(encode_octahedral(normal)));
  let detail = vec4f(hit.estimate, hit.classification, hit.steps, hit.epsilon);
  geometry[index * 2u] = record;
  geometry[index * 2u + 1u] = detail;
  write_display(pixel, shade_geometry(pixel, record, detail));
}

fn render_progressive_pixel(pixel: vec2u) {
  accumulate_path(pixel, uniforms.local_resolution_sample_phase.z);
}

@compute @workgroup_size(8, 8, 1)
fn shade_cached_geometry(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  let index = pixel.y * dimensions.x + pixel.x;
  let record = geometry[index * 2u];
  let detail = geometry[index * 2u + 1u];
  let accumulated = history[index];
  let beauty = select(shade_geometry(pixel, record, detail), accumulated.xyz, accumulated.w > 0.0);
  write_display(pixel, beauty);
}

fn render_offline_pixel(pixel: vec2u) {
  let batch = clamp(uniforms.random.z, 1u, MAX_OFFLINE_BATCH);
  for (var index = 0u; index < MAX_OFFLINE_BATCH; index = index + 1u) {
    if (index >= batch) {
      break;
    }
    accumulate_path(pixel, uniforms.local_resolution_sample_phase.z + index);
  }
}

@compute @workgroup_size(8, 8, 1)
fn trace_flight(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  render_flight_pixel(pixel, dimensions);
}

@compute @workgroup_size(8, 8, 1)
fn trace_geometry(@builtin(global_invocation_id) id: vec3u) {
  let phase = uniforms.local_resolution_sample_phase.w & 3u;
  let phase_offset = vec2u(phase & 1u, (phase >> 1u) & 1u);
  let pixel = id.xy * 2u + phase_offset;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  render_geometry_pixel(pixel, dimensions);
}

@compute @workgroup_size(8, 8, 1)
fn trace_progressive(@builtin(global_invocation_id) id: vec3u) {
  let phase = uniforms.local_resolution_sample_phase.w & 3u;
  let phase_offset = vec2u(phase & 1u, (phase >> 1u) & 1u);
  let pixel = id.xy * 2u + phase_offset;
  if (any(pixel >= uniforms.local_resolution_sample_phase.xy)) {
    return;
  }
  render_progressive_pixel(pixel);
}

@compute @workgroup_size(8, 8, 1)
fn trace_offline(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  if (any(pixel >= uniforms.local_resolution_sample_phase.xy)) {
    return;
  }
  render_offline_pixel(pixel);
}

@compute @workgroup_size(8, 8, 1)
fn denoise_display(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  let center_index = pixel.y * dimensions.x + pixel.x;
  let center_history = history[center_index];
  let center_record = geometry[center_index * 2u];
  if (uniforms.scene_flags.y != 0u || uniforms.scene_flags.w == 0u || center_history.w < 2.0) {
    let detail = geometry[center_index * 2u + 1u];
    let fallback = select(
      shade_geometry(pixel, center_record, detail),
      center_history.xyz,
      center_history.w > 0.0
    );
    write_display(pixel, fallback);
    return;
  }
  if (center_record.x < 0.0) {
    write_display(pixel, center_history.xyz);
    return;
  }
  let center_normal = decode_octahedral(bitcast<u32>(center_record.w));
  let automatic_strength = uniforms.material.w / (1.0 + sqrt(center_history.w) * 0.055);
  var filtered = vec3f(0.0);
  var total_weight = 0.0;
  for (var offset_y = -2; offset_y <= 2; offset_y = offset_y + 1) {
    for (var offset_x = -2; offset_x <= 2; offset_x = offset_x + 1) {
      let coordinate = vec2i(pixel) + vec2i(offset_x, offset_y);
      if (any(coordinate < vec2i(0)) || any(coordinate >= vec2i(dimensions))) {
        continue;
      }
      let neighbor_index = u32(coordinate.y) * dimensions.x + u32(coordinate.x);
      let neighbor_record = geometry[neighbor_index * 2u];
      if (neighbor_record.x < 0.0) {
        continue;
      }
      let neighbor_normal = decode_octahedral(bitcast<u32>(neighbor_record.w));
      let spatial = exp(-0.5 * f32(offset_x * offset_x + offset_y * offset_y));
      let depth_weight = exp(-abs(neighbor_record.x - center_record.x) /
        max(0.015 * max(center_record.x, 0.2), 1e-5));
      let normal_weight = pow(max(dot(center_normal, neighbor_normal), 0.0), 32.0);
      let weight = spatial * depth_weight * normal_weight;
      filtered = filtered + history[neighbor_index].xyz * weight;
      total_weight = total_weight + weight;
    }
  }
  filtered = filtered / max(total_weight, 1e-6);
  write_display(pixel, mix(center_history.xyz, filtered, automatic_strength));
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
  let point = TS3(
    TS(0.25, 1e-8, 1e-16),
    TS(-0.3, -2e-8, -2e-16),
    TS(0.1, 3e-8, 3e-16)
  );
  var orbit = point;
  for (var iteration = 0u; iteration < 3u; iteration = iteration + 1u) {
    orbit = ts3_add(power_map_ts(orbit, 8u), point);
  }
  precision_test_output[0] = vec4f(orbit.x.hi, orbit.x.mid, orbit.x.lo, orbit.y.hi);
  precision_test_output[1] = vec4f(orbit.y.mid, orbit.y.lo, orbit.z.hi, orbit.z.mid);
  precision_test_output[2] = vec4f(orbit.z.lo, 62.0, 1.0, 0.0);
  // A plain f32 or two-component implementation loses the 2^-50 term when
  // it is added beside 1. This cancellation identity therefore tests the
  // expansion itself instead of trusting the marker above.
  let retained = ts_subtract(
    TS(1.0, 2.98023223876953125e-8, 8.8817841970012523e-16),
    ts_from(1.0)
  );
  precision_test_output[3] = vec4f(retained.hi, retained.mid, retained.lo, 1.0);
  let multiplicand = TS(1.0, 2.98023223876953125e-8, 8.8817841970012523e-16);
  let multiplied = ts_subtract(ts_multiply(multiplicand, multiplicand), ts_from(1.0));
  precision_test_output[4] = vec4f(multiplied.hi, multiplied.mid, multiplied.lo, 1.0);
  // Cancellation must promote the surviving limbs before multiplication. A
  // non-normalized TS(0, 2^-25, 2^-50) loses its 2^-74 cross term here.
  let retained_squared = ts_multiply(retained, retained);
  precision_test_output[5] = vec4f(
    retained_squared.hi,
    retained_squared.mid,
    retained_squared.lo,
    1.0
  );
}
`;
