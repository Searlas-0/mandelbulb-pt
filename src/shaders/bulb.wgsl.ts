export const BULB_MATH = /* wgsl */ `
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
      return DistanceResult(-3.3e37, 0.0, f32(i), -1.0);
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
      return DistanceResult(-3.3e37, 0.0, f32(i), -1.0);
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
      return DistanceResult(-3.3e37, 0.0, f32(i), -1.0);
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

`;

export const PRECISION_CHECK = /* wgsl */ `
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
