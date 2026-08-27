export const TRACE_SHADER = /* wgsl */ `
const TWO_PI: f32 = 6.283185307179586;
const MAX_FRACTAL_ITERATIONS: u32 = 64u;
const MAX_PRIMARY_STEPS: u32 = 192u;
const MAX_SECONDARY_STEPS: u32 = 96u;
const MAX_PATH_BOUNCES: u32 = 3u;

struct TraceUniforms {
  // xy: resolution, z: completed sample index, w: 2x2 phase
  resolution_frame_phase: vec4u,
  camera_position_fov: vec4f,
  camera_forward_aperture: vec4f,
  camera_right_focal: vec4f,
  camera_up_safety: vec4f,
  sun_direction_radius: vec4f,
  // x: sun intensity, y: sky intensity, z: epsilon, w: bailout
  lighting: vec4f,
  palette_a_power: vec4f,
  palette_b_phase: vec4f,
  palette_c_bound: vec4f,
  // x: DE iterations, y: march steps, z: bounces, w: flight flag
  limits: vec4u,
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
  trap: f32,
  iterations: f32,
  hit: bool,
};

struct Basis {
  tangent: vec3f,
  bitangent: vec3f,
};

@group(0) @binding(0) var<uniform> uniforms: TraceUniforms;
@group(0) @binding(1) var<storage, read_write> history: array<vec4f>;
@group(0) @binding(2) var display: texture_storage_2d<rgba16float, write>;

fn mandelbulb_distance(point: vec3f) -> DistanceResult {
  let power = clamp(uniforms.palette_a_power.w, 1.0, 16.0);
  let bailout = max(uniforms.lighting.w, 2.0);
  var z = point;
  var derivative = 1.0;
  var radius = 0.0;
  var trap = 1e10;
  var iteration = 0u;
  var escaped = false;

  for (var i = 0u; i < MAX_FRACTAL_ITERATIONS; i = i + 1u) {
    if (i >= uniforms.limits.x) {
      break;
    }

    radius = length(z);
    if (!(radius >= 0.0)) {
      return DistanceResult(0.0, 0.0, f32(i), 0.0);
    }
    if (radius > bailout) {
      iteration = i;
      escaped = true;
      break;
    }

    trap = min(trap, min(length(z.xy), abs(z.z)));
    let safe_radius = max(radius, 1e-8);
    let azimuth = atan2(z.y, z.x);
    let elevation = atan2(z.z, length(z.xy));
    let radial_power = min(pow(safe_radius, power), 1e30);
    let derivative_gain = min(power * pow(safe_radius, power - 1.0), 1e30);
    derivative = min(derivative_gain * derivative + 1.0, 1e30);

    let powered_azimuth = azimuth * power;
    let powered_elevation = elevation * power;
    let cos_elevation = cos(powered_elevation);
    z = radial_power * vec3f(
      cos_elevation * cos(powered_azimuth),
      cos_elevation * sin(powered_azimuth),
      sin(powered_elevation)
    ) + point;
    iteration = i + 1u;
  }

  if (!escaped) {
    return DistanceResult(0.0, max(trap, 0.0), f32(iteration), 0.0);
  }

  let safe_radius = max(radius, 1.000001);
  var estimate = 0.5 * safe_radius * log(safe_radius) / max(derivative, 1e-20);
  if (!(estimate >= 0.0)) {
    estimate = 0.0;
  }
  // The Mandelbulb expression is an exterior distance estimate rather than a
  // proven exact SDF or lower bound. The CPU-enforced safety factor reduces
  // overshoot risk without making the step rigorously conservative.
  return DistanceResult(min(estimate, uniforms.palette_c_bound.w), max(trap, 0.0), f32(iteration), 1.0);
}

fn ray_sphere_interval(origin: vec3f, direction: vec3f, radius: f32) -> vec2f {
  let projection = dot(origin, direction);
  let discriminant = projection * projection - (dot(origin, origin) - radius * radius);
  if (discriminant < 0.0) {
    return vec2f(-1.0, -1.0);
  }
  let root = sqrt(max(discriminant, 0.0));
  return vec2f(max(0.0, -projection - root), -projection + root);
}

fn march_ray(origin: vec3f, direction: vec3f, secondary: bool) -> RayHit {
  let bounds = ray_sphere_interval(origin, direction, uniforms.palette_c_bound.w);
  if (bounds.y <= bounds.x || bounds.y <= 0.0) {
    return RayHit(origin, 0.0, 0.0, 0.0, false);
  }

  let epsilon = uniforms.lighting.z;
  let step_limit = select(uniforms.limits.y, min(uniforms.limits.y, MAX_SECONDARY_STEPS), secondary);
  var distance_along_ray = bounds.x;
  var position = origin + direction * distance_along_ray;
  var last = DistanceResult(0.0, 0.0, 0.0, 0.0);

  for (var step = 0u; step < MAX_PRIMARY_STEPS; step = step + 1u) {
    if (step >= step_limit || distance_along_ray > bounds.y) {
      break;
    }
    position = origin + direction * distance_along_ray;
    last = mandelbulb_distance(position);
    let adaptive_epsilon = epsilon * (1.0 + 0.04 * distance_along_ray);
    if (last.distance < adaptive_epsilon) {
      return RayHit(position, distance_along_ray, last.trap, last.iterations, true);
    }
    let safe_step = max(last.distance * uniforms.camera_up_safety.w, adaptive_epsilon * 0.2);
    distance_along_ray = distance_along_ray + safe_step;
  }

  return RayHit(position, distance_along_ray, last.trap, last.iterations, false);
}

fn surface_normal(position: vec3f) -> vec3f {
  let epsilon = max(uniforms.lighting.z * 1.5, 0.00002);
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
  if (!(magnitude > 1e-9)) {
    return normalize(position + vec3f(1e-6, 0.0, 0.0));
  }
  return gradient / magnitude;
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
  return normalize(local.x * basis.tangent + local.y * basis.bitangent + local.z * normal);
}

fn sample_sun_direction(state: ptr<function, u32>) -> vec3f {
  let center = normalize(uniforms.sun_direction_radius.xyz);
  let angular_radius = uniforms.sun_direction_radius.w;
  let cos_theta = mix(cos(angular_radius), 1.0, random_float(state));
  let sin_theta = sqrt(max(0.0, 1.0 - cos_theta * cos_theta));
  let angle = TWO_PI * random_float(state);
  let basis = make_basis(center);
  return normalize(
    center * cos_theta +
    basis.tangent * (cos(angle) * sin_theta) +
    basis.bitangent * (sin(angle) * sin_theta)
  );
}

fn sample_disk(state: ptr<function, u32>) -> vec2f {
  let radius = sqrt(random_float(state));
  let angle = TWO_PI * random_float(state);
  return radius * vec2f(cos(angle), sin(angle));
}

fn sky_radiance(direction: vec3f) -> vec3f {
  let elevation = clamp(direction.z * 0.5 + 0.5, 0.0, 1.0);
  let horizon = vec3f(0.42, 0.55, 0.72);
  let zenith = vec3f(0.055, 0.105, 0.22);
  let ground = vec3f(0.028, 0.022, 0.019);
  let upper = mix(horizon, zenith, pow(elevation, 0.65));
  return uniforms.lighting.y * select(ground, upper, direction.z >= -0.04);
}

fn linearize_srgb(color: vec3f) -> vec3f {
  let low = color / 12.92;
  let high = pow((color + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(high, low, color <= vec3f(0.04045));
}

fn material_albedo(trap: f32, iterations: f32) -> vec3f {
  let phase = uniforms.palette_b_phase.w;
  let coordinate = fract(-log2(max(trap, 1e-7)) * 0.135 + iterations * 0.031 + phase);
  var color: vec3f;
  if (coordinate < 0.5) {
    color = mix(uniforms.palette_a_power.xyz, uniforms.palette_b_phase.xyz, coordinate * 2.0);
  } else {
    color = mix(uniforms.palette_b_phase.xyz, uniforms.palette_c_bound.xyz, (coordinate - 0.5) * 2.0);
  }
  return clamp(linearize_srgb(color), vec3f(0.018), vec3f(0.92));
}

fn sun_visible(position: vec3f, normal: vec3f, direction: vec3f) -> f32 {
  let epsilon = uniforms.lighting.z;
  let origin = position + normal * epsilon * 12.0;
  let occluder = march_ray(origin, direction, true);
  return select(1.0, 0.0, occluder.hit);
}

fn trace_path(pixel: vec2u, stochastic: bool) -> vec3f {
  let width = uniforms.resolution_frame_phase.x;
  let sample_index = uniforms.resolution_frame_phase.z;
  var random_state = pcg_hash(
    pixel.x + pixel.y * width + sample_index * 0x9e3779b9u + uniforms.random.x
  );

  var origin = uniforms.camera_position_fov.xyz;
  let resolution = vec2f(uniforms.resolution_frame_phase.xy);
  var jitter = vec2f(0.5);
  if (stochastic) {
    jitter = vec2f(random_float(&random_state), random_float(&random_state));
  }
  var ndc = ((vec2f(pixel) + jitter) / resolution) * 2.0 - vec2f(1.0);
  ndc.y = -ndc.y;
  let forward = normalize(uniforms.camera_forward_aperture.xyz);
  let right = normalize(uniforms.camera_right_focal.xyz);
  let up = normalize(uniforms.camera_up_safety.xyz);
  var direction = normalize(
    forward +
    right * (ndc.x * resolution.x / max(resolution.y, 1.0) * uniforms.camera_position_fov.w) +
    up * (ndc.y * uniforms.camera_position_fov.w)
  );
  let aperture = uniforms.camera_forward_aperture.w;
  if (stochastic && aperture > 0.0) {
    let focus_scale = uniforms.camera_right_focal.w / max(dot(direction, forward), 0.05);
    let focus_point = origin + direction * focus_scale;
    let lens = sample_disk(&random_state) * aperture;
    origin = origin + right * lens.x + up * lens.y;
    direction = normalize(focus_point - origin);
  }

  var radiance = vec3f(0.0);
  var throughput = vec3f(1.0);
  var ray_origin = origin;
  var ray_direction = direction;

  for (var bounce = 0u; bounce < MAX_PATH_BOUNCES; bounce = bounce + 1u) {
    if (bounce >= uniforms.limits.z) {
      break;
    }
    let hit = march_ray(ray_origin, ray_direction, bounce > 0u);
    if (!hit.hit) {
      radiance = radiance + throughput * sky_radiance(ray_direction);
      break;
    }

    var normal = surface_normal(hit.position);
    if (dot(normal, ray_direction) > 0.0) {
      normal = -normal;
    }
    let albedo = material_albedo(hit.trap, hit.iterations);
    let sun_direction = select(normalize(uniforms.sun_direction_radius.xyz), sample_sun_direction(&random_state), stochastic);
    let cosine = max(dot(normal, sun_direction), 0.0);
    if (cosine > 0.0) {
      let visibility = sun_visible(hit.position, normal, sun_direction);
      let sun_color = vec3f(1.0, 0.91, 0.74);
      radiance = radiance + throughput * albedo * sun_color * uniforms.lighting.x * cosine * visibility;
    }

    if (!stochastic) {
      // A stable sky irradiance approximation keeps flight mode readable while
      // retaining only direct/single-surface work.
      radiance = radiance + throughput * albedo * sky_radiance(normal) * (0.18 + 0.12 * max(normal.z, 0.0));
      break;
    }
    if (bounce + 1u >= uniforms.limits.z) {
      break;
    }

    // For Lambertian f_r=rho/pi sampled with p=cos(theta)/pi, the Monte Carlo
    // throughput multiplier simplifies exactly to rho.
    throughput = throughput * albedo;
    if (bounce >= 1u) {
      let survival = clamp(max(throughput.x, max(throughput.y, throughput.z)), 0.1, 0.95);
      if (random_float(&random_state) > survival) {
        break;
      }
      throughput = throughput / survival;
    }
    ray_direction = sample_cosine_hemisphere(normal, &random_state);
    ray_origin = hit.position + normal * uniforms.lighting.z * 12.0;
  }

  if (!(radiance.x >= 0.0) || !(radiance.y >= 0.0) || !(radiance.z >= 0.0)) {
    return vec3f(0.0);
  }
  return clamp(radiance, vec3f(0.0), vec3f(60000.0));
}

@compute @workgroup_size(8, 8, 1)
fn trace_progressive(@builtin(global_invocation_id) id: vec3u) {
  let phase = uniforms.resolution_frame_phase.w & 3u;
  let phase_offset = vec2u(phase & 1u, (phase >> 1u) & 1u);
  let pixel = id.xy * 2u + phase_offset;
  let dimensions = uniforms.resolution_frame_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }

  let sample = trace_path(pixel, true);
  let index = pixel.y * dimensions.x + pixel.x;
  let previous = history[index];
  let previous_count = max(previous.w, 0.0);
  let next_count = previous_count + 1.0;
  let mean = previous.xyz + (sample - previous.xyz) / next_count;
  history[index] = vec4f(mean, next_count);
  textureStore(display, pixel, vec4f(mean, 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn trace_flight(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  let dimensions = uniforms.resolution_frame_phase.xy;
  if (any(pixel >= dimensions)) {
    return;
  }
  textureStore(display, pixel, vec4f(trace_path(pixel, false), 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn clear_display(@builtin(global_invocation_id) id: vec3u) {
  let pixel = id.xy;
  if (any(pixel >= uniforms.resolution_frame_phase.xy)) {
    return;
  }
  textureStore(display, pixel, vec4f(0.0, 0.0, 0.0, 1.0));
}
`;
