/**
 * Binding-free WGSL helpers for the Mandelbrot Landscape scene.
 * Append this source ahead of a renderer entry point and call the namespaced
 * `landscape_*` functions from that shader.
 */
export const landscapeWgsl = /* wgsl */ `
const LANDSCAPE_CLASS_CERTIFIED_CARDIOID: u32 = 0u;
const LANDSCAPE_CLASS_CERTIFIED_PERIOD_2: u32 = 1u;
const LANDSCAPE_CLASS_ESCAPED: u32 = 2u;
const LANDSCAPE_CLASS_ITERATION_CAPPED: u32 = 3u;

struct LandscapeMandelbrotResult {
  classification: u32,
  iterations: u32,
  z: vec2f,
  derivative: vec2f,
  distance_estimate: f32,
}

struct LandscapeHeightSample {
  height: f32,
  gradient: vec2f,
}

fn landscape_complex_multiply(a: vec2f, b: vec2f) -> vec2f {
  return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

fn landscape_complex_square(z: vec2f) -> vec2f {
  return vec2f(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y);
}

fn landscape_in_main_cardioid(c: vec2f) -> bool {
  let shifted_x = c.x - 0.25;
  let y_squared = c.y * c.y;
  let q = shifted_x * shifted_x + y_squared;
  return q * (q + shifted_x) <= 0.25 * y_squared;
}

fn landscape_in_period_two_bulb(c: vec2f) -> bool {
  let x = c.x + 1.0;
  return x * x + c.y * c.y <= 0.0625;
}

fn landscape_mandelbrot_evaluate(
  c: vec2f,
  max_iterations: u32,
  requested_escape_radius: f32,
) -> LandscapeMandelbrotResult {
  if (landscape_in_main_cardioid(c)) {
    return LandscapeMandelbrotResult(
      LANDSCAPE_CLASS_CERTIFIED_CARDIOID,
      0u,
      vec2f(0.0),
      vec2f(0.0),
      0.0,
    );
  }
  if (landscape_in_period_two_bulb(c)) {
    return LandscapeMandelbrotResult(
      LANDSCAPE_CLASS_CERTIFIED_PERIOD_2,
      0u,
      vec2f(0.0),
      vec2f(0.0),
      0.0,
    );
  }

  let escape_radius = max(2.0, requested_escape_radius);
  let escape_squared = escape_radius * escape_radius;
  var z = vec2f(0.0);
  var derivative = vec2f(0.0);
  var iteration = 0u;
  loop {
    if (iteration >= max_iterations) {
      break;
    }
    derivative = 2.0 * landscape_complex_multiply(z, derivative) + vec2f(1.0, 0.0);
    z = landscape_complex_square(z) + c;
    iteration += 1u;
    let magnitude_squared = dot(z, z);
    if (magnitude_squared > escape_squared) {
      let radius = sqrt(magnitude_squared);
      let derivative_magnitude = length(derivative);
      let distance_estimate = select(
        0.0,
        0.5 * radius * log(radius) / derivative_magnitude,
        derivative_magnitude > 0.0 && radius > 1.0,
      );
      return LandscapeMandelbrotResult(
        LANDSCAPE_CLASS_ESCAPED,
        iteration,
        z,
        derivative,
        distance_estimate,
      );
    }
  }

  return LandscapeMandelbrotResult(
    LANDSCAPE_CLASS_ITERATION_CAPPED,
    max_iterations,
    z,
    derivative,
    0.0,
  );
}

fn landscape_smootherstep_c2(value: f32) -> f32 {
  let t = clamp(value, 0.0, 1.0);
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

fn landscape_height_from_distance(
  distance_estimate: f32,
  chart_scale: f32,
  base_height: f32,
  relief_height: f32,
  cutoff_normalized_distance: f32,
) -> f32 {
  let safe_scale = max(chart_scale, 1e-30);
  let cutoff = max(cutoff_normalized_distance, 1e-6);
  let normalized_log_distance = clamp(
    log(1.0 + max(0.0, distance_estimate) / safe_scale) / log(1.0 + cutoff),
    0.0,
    1.0,
  );
  return base_height + relief_height * landscape_smootherstep_c2(normalized_log_distance);
}

fn landscape_mandelbrot_height(
  c: vec2f,
  max_iterations: u32,
  escape_radius: f32,
  chart_scale: f32,
  base_height: f32,
  relief_height: f32,
  cutoff_normalized_distance: f32,
) -> f32 {
  let result = landscape_mandelbrot_evaluate(c, max_iterations, escape_radius);
  return landscape_height_from_distance(
    result.distance_estimate,
    chart_scale,
    base_height,
    relief_height,
    cutoff_normalized_distance,
  );
}

fn landscape_mandelbrot_height_sample(
  c: vec2f,
  max_iterations: u32,
  escape_radius: f32,
  chart_scale: f32,
  base_height: f32,
  relief_height: f32,
  cutoff_normalized_distance: f32,
  gradient_step: f32,
) -> LandscapeHeightSample {
  let step = max(gradient_step, 1e-30);
  let height = landscape_mandelbrot_height(
    c, max_iterations, escape_radius, chart_scale, base_height, relief_height,
    cutoff_normalized_distance,
  );
  let x_minus = landscape_mandelbrot_height(
    c - vec2f(step, 0.0), max_iterations, escape_radius, chart_scale,
    base_height, relief_height, cutoff_normalized_distance,
  );
  let x_plus = landscape_mandelbrot_height(
    c + vec2f(step, 0.0), max_iterations, escape_radius, chart_scale,
    base_height, relief_height, cutoff_normalized_distance,
  );
  let y_minus = landscape_mandelbrot_height(
    c - vec2f(0.0, step), max_iterations, escape_radius, chart_scale,
    base_height, relief_height, cutoff_normalized_distance,
  );
  let y_plus = landscape_mandelbrot_height(
    c + vec2f(0.0, step), max_iterations, escape_radius, chart_scale,
    base_height, relief_height, cutoff_normalized_distance,
  );
  return LandscapeHeightSample(
    height,
    vec2f(x_plus - x_minus, y_plus - y_minus) / (2.0 * step),
  );
}

fn landscape_graph_approximate_signed_distance(
  point: vec3f,
  sample: LandscapeHeightSample,
) -> f32 {
  return (point.z - sample.height) / length(vec3f(sample.gradient, 1.0));
}

fn landscape_graph_normal(sample: LandscapeHeightSample) -> vec3f {
  return normalize(vec3f(-sample.gradient, 1.0));
}
`;

