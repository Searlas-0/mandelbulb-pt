import { SCENE_FIELDS } from '../scenes/field.wgsl';
import { BULB_MATH, PRECISION_CHECK } from './bulb.wgsl';
import { LIGHTING } from './lighting.wgsl';

/** One mathematical implementation for explorer, clouds, and recorded teaching paths. */
export const TRACE_SHADER = /* wgsl */ `
const TWO_PI: f32 = 6.283185307179586;
const MAX_FRACTAL_ITERATIONS: u32 = 256u;
const MAX_PRIMARY_STEPS: u32 = 768u;
const MAX_PATH_BOUNCES: u32 = 8u;
const EVENT_CAPACITY: u32 = 8192u;
override ENABLE_TRIPLE_SINGLE: bool = false;
struct TraceUniforms {
  local_resolution_sample_phase: vec4u,
  full_resolution_tile_origin: vec4u,
  camera_pivot_hi_scale: vec4f,
  camera_pivot_lo_fov: vec4f,
  camera_forward_precision: vec4f,
  camera_right_epsilon: vec4f,
  camera_up_safety: vec4f,
  lighting: vec4f,
  palette_a_power: vec4f,
  palette_b_phase: vec4f,
  palette_c_bound: vec4f,
  limits: vec4u,
  random: vec4u,
  material: vec4f,
  scene_flags: vec4u,
  scene_scale: vec4f,
  camera_pivot_tail: vec4f,
  operation: vec4u,
  capture: vec4u,
};
struct DistanceResult { distance: f32, trap: f32, iterations: f32, escaped: f32, };
struct RayHit {
  position: vec3f, distance: f32, epsilon: f32, trap: f32, iterations: f32,
  estimate: f32, classification: f32, steps: f32, hit: bool, status: u32,
};
struct RayInterval { near: f32, far: f32, intersects: bool, };
struct Basis { tangent: vec3f, bitangent: vec3f, };
struct CameraRay { origin: vec3f, direction: vec3f, };
struct BsdfEvaluation { value: vec3f, diffuse: vec3f, specular: vec3f, pdf: f32, };
struct BsdfSample { direction: vec3f, weight: vec3f, pdf: f32, specular: bool, };
@group(0) @binding(0) var<uniform> uniforms: TraceUniforms;
@group(0) @binding(1) var<storage, read_write> history: array<vec4f>;
// Stable pixel-centre geometry: distance, normal xyz; DE, iterations, steps, epsilon.
@group(0) @binding(2) var<storage, read_write> geometry: array<vec4f>;
@group(0) @binding(3) var display: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<storage, read_write> precision_test_output: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> trace_output: array<vec4f>;
var<private> capturing: bool = false;
var<private> event_count: u32 = 0u;
var<private> trace_complete: bool = true;
var<private> active_bounce: u32 = 0u;
var<private> shadow_ray: bool = false;
${BULB_MATH}
${SCENE_FIELDS}

fn scene_distance(local_point: vec3f) -> DistanceResult {
  if (uniforms.scene_flags.x == 0u) { return mandelbulb_distance(local_point); }
  let value = scene_field(absolute_point_f32(local_point), uniforms.scene_flags.x,
    uniforms.scene_scale.x, uniforms.limits.x);
  return DistanceResult(value.x / uniforms.camera_pivot_hi_scale.w, value.y, value.z, value.w);
}
fn emit_event(kind: u32, point: vec3f, direction: vec3f, radius: f32,
  advance: f32, epsilon: f32, iterations: f32, classification: f32, value: vec3f) {
  if (!capturing) { return; }
  let index = event_count;
  event_count += 1u;
  if (uniforms.capture.x == 0u || index >= EVENT_CAPACITY) { return; }
  let scale = uniforms.camera_pivot_hi_scale.w;
  let base = 2u + index * 4u;
  trace_output[base] = vec4f(absolute_point_f32(point), max(radius, 0.0) * scale);
  trace_output[base + 1u] = vec4f(direction, advance * scale);
  trace_output[base + 2u] = vec4f(epsilon * scale, f32(active_bounce), iterations, classification);
  trace_output[base + 3u] = vec4f(value, f32(kind));
}
fn accepted_epsilon(distance_along_ray: f32, secondary: bool) -> f32 {
  let scale = uniforms.camera_pivot_hi_scale.w;
  let requested = uniforms.camera_right_epsilon.w / scale;
  let floor_value = uniforms.camera_forward_precision.w;
  if (uniforms.scene_flags.w == 0u) { return max(floor_value, requested); }
  let footprint = 2.0 * max(distance_along_ray, 1e-30) * uniforms.camera_pivot_lo_fov.w
    / f32(uniforms.full_resolution_tile_origin.y);
  var result = max(floor_value, min(requested, footprint * 0.25));
  if (secondary) { result = max(result * 2.0, footprint * 0.5); }
  return result;
}
fn scene_ray_interval(origin: vec3f, direction: vec3f) -> RayInterval {
  let scale = uniforms.camera_pivot_hi_scale.w;
  let world_origin = absolute_point_f32(origin);
  let projected = dot(world_origin, direction);
  let radius = uniforms.palette_c_bound.w;
  let discriminant = projected * projected - (dot(world_origin, world_origin) - radius * radius);
  if (!(discriminant >= 0.0)) { return RayInterval(0.0, 0.0, false); }
  let root = sqrt(discriminant);
  let near = (-projected - root) / scale;
  let far = (-projected + root) / scale;
  return RayInterval(max(near, 0.0), far, far >= 0.0);
}
fn march_ray(origin: vec3f, direction: vec3f, secondary: bool) -> RayHit {
  let interval = scene_ray_interval(origin, direction);
  var t = 0.0;
  var position = origin;
  var epsilon = accepted_epsilon(t, secondary);
  var last = DistanceResult(0.0, 0.0, 0.0, 0.0);
  var previous_t = t;
  var previous_clearance = 0.0;
  var steps = 0u;
  if (interval.intersects) {
    // Start at the actual origin; the enclosure only proves misses and terminates rays.
    for (var step = 0u; step < MAX_PRIMARY_STEPS; step += 1u) {
      if (step >= uniforms.limits.y || t > interval.far) { break; }
      position = origin + direction * t;
      epsilon = accepted_epsilon(t, secondary);
      last = scene_distance(position);
      steps += 1u;
      if (!(abs(last.distance) < 3.0e37)) {
        trace_complete = false;
        emit_event(7u, position, direction, 0.0, 0.0, epsilon, last.iterations, -1.0, vec3f(0.0));
        return RayHit(position, t, epsilon, last.trap, last.iterations, 0.0, -1.0, f32(steps), false, 3u);
      }
      let clearance = last.distance - epsilon;
      let advance = max(last.distance * uniforms.camera_up_safety.w, epsilon * 0.2);
      emit_event(select(0u, 3u, shadow_ray), position, direction, last.distance,
        select(advance, 0.0, clearance <= 0.0), epsilon, last.iterations, last.escaped, vec3f(0.0));
      if (clearance <= 0.0) {
        if (step > 0u && previous_clearance > 0.0) {
          var lower = previous_t;
          var upper = t;
          for (var refinement = 0u; refinement < 8u; refinement += 1u) {
            let midpoint = 0.5 * (lower + upper);
            let probe = scene_distance(origin + direction * midpoint);
            let tolerance = accepted_epsilon(midpoint, secondary);
            emit_event(1u, origin + direction * midpoint, direction, probe.distance, 0.0,
              tolerance, probe.iterations, probe.escaped, vec3f(0.0));
            if (probe.distance <= tolerance) { upper = midpoint; } else { lower = midpoint; }
          }
          // Preserve the accepted endpoint: midpoint may still be outside epsilon.
          t = upper;
          position = origin + direction * t;
          last = scene_distance(position);
          epsilon = accepted_epsilon(t, secondary);
        }
        emit_event(2u, position, direction, last.distance, 0.0, epsilon, last.iterations, last.escaped, vec3f(0.0));
        return RayHit(position, t, epsilon, last.trap, last.iterations, last.distance, last.escaped, f32(steps), true, 0u);
      }
      previous_t = t;
      previous_clearance = clearance;
      t += advance;
    }
    if (t <= interval.far) {
      trace_complete = false;
      emit_event(7u, position, direction, last.distance, 0.0, epsilon, last.iterations, last.escaped, vec3f(0.0));
      return RayHit(position, t, epsilon, last.trap, last.iterations, last.distance, last.escaped, f32(steps), false, 2u);
    }
    position = origin + direction * interval.far;
  }
  // Draw a bounded portion of the otherwise infinite environment ray. This is
  // a visibility segment, not a distance-estimator step (its radius is zero).
  let visual_length = uniforms.palette_c_bound.w * 2.0 / uniforms.camera_pivot_hi_scale.w;
  if (shadow_ray) {
    emit_event(3u, position, direction, 0.0, visual_length, epsilon, last.iterations, last.escaped, vec3f(0.0));
  }
  emit_event(6u, position, direction, 0.0, select(visual_length, 0.0, shadow_ray), epsilon, last.iterations, last.escaped, vec3f(0.0));
  return RayHit(position, t, epsilon, last.trap, last.iterations, last.distance, last.escaped, f32(steps), false, 1u);
}
fn surface_normal(position: vec3f, local_epsilon: f32) -> vec3f {
  let epsilon = max(local_epsilon * 2.0, uniforms.camera_forward_precision.w * 2.0);
  let a = vec3f(1.0, -1.0, -1.0);
  let b = vec3f(-1.0, -1.0, 1.0);
  let c = vec3f(-1.0, 1.0, -1.0);
  let d = vec3f(1.0, 1.0, 1.0);
  let gradient = a * scene_distance(position + epsilon * a).distance
    + b * scene_distance(position + epsilon * b).distance
    + c * scene_distance(position + epsilon * c).distance
    + d * scene_distance(position + epsilon * d).distance;
  let magnitude = length(gradient);
  if (!(magnitude > 1e-15)) { return normalize(absolute_point_f32(position) + vec3f(1e-7, 0.0, 0.0)); }
  return gradient / magnitude;
}
${LIGHTING}
fn trace_path(pixel: vec2u, sample_index: u32) -> vec3f {
  let global_pixel = pixel + uniforms.full_resolution_tile_origin.zw;
  var rng = pcg_hash(global_pixel.x + global_pixel.y * uniforms.full_resolution_tile_origin.x
    + sample_index * 0x9e3779b9u + uniforms.random.x + uniforms.random.y * 0x85ebca6bu);
  let ray = stochastic_camera_ray(pixel, &rng);
  var origin = ray.origin;
  var direction = ray.direction;
  var throughput = vec3f(1.0);
  var radiance = vec3f(0.0);
  var previous_pdf = 0.0;
  // maxBounces counts surface interactions. Trace their final continuation
  // as well, so the BSDF strategy paired with last-surface NEE can reach the sky.
  for (var bounce = 0u; bounce <= MAX_PATH_BOUNCES; bounce += 1u) {
    active_bounce = bounce;
    shadow_ray = false;
    let hit = march_ray(origin, direction, bounce > 0u);
    if (hit.status >= 2u) { break; }
    if (!hit.hit) {
      let mis = select(1.0, power_heuristic(previous_pdf, dome_pdf(direction)), bounce > 0u);
      let contribution = throughput * environment_radiance(direction) * mis;
      radiance += contribution;
      emit_event(5u, hit.position, direction, 0.0, 0.0, hit.epsilon, hit.iterations, hit.classification, contribution);
      break;
    }
    if (bounce >= uniforms.limits.z) { break; }
    let normal = orient_normal(surface_normal(hit.position, hit.epsilon), direction);
    let view = -direction;
    let albedo = material_albedo(hit.trap, hit.iterations);
    let light_direction = sample_dome(&rng);
    let light_pdf = dome_pdf(light_direction);
    let evaluation = evaluate_bsdf(normal, view, light_direction, albedo);
    if (light_pdf > 0.0 && evaluation.pdf > 0.0) {
      let shadow_origin = hit.position + normal * hit.epsilon * 5.0;
      shadow_ray = true;
      let shadow = march_ray(shadow_origin, light_direction, true);
      shadow_ray = false;
      if (shadow.status == 1u) {
        let mis = power_heuristic(light_pdf, evaluation.pdf);
        let contribution = throughput * evaluation.value * environment_radiance(light_direction)
          * (max(dot(normal, light_direction), 0.0) * mis / light_pdf);
        radiance += contribution;
        emit_event(5u, hit.position, light_direction, 0.0, 0.0, hit.epsilon, hit.iterations, hit.classification, contribution);
      }
    }
    let sampled = sample_bsdf(normal, view, albedo, &rng);
    if (!(sampled.pdf > 0.0) || any(sampled.weight < vec3f(0.0))) { break; }
    throughput *= sampled.weight;
    previous_pdf = sampled.pdf;
    origin = hit.position + normal * hit.epsilon * 5.0;
    direction = sampled.direction;
    emit_event(4u, origin, direction, 0.0, 0.0, hit.epsilon, hit.iterations, hit.classification, throughput);
    if (bounce >= 2u) {
      let survive = clamp(max(throughput.x, max(throughput.y, throughput.z)), 0.08, 0.95);
      if (random_float(&rng) > survive) { break; }
      throughput /= survive;
    }
  }
  if (!all(abs(radiance) < vec3f(3.0e37))) { trace_complete = false; radiance = vec3f(0.0); }
  emit_event(8u, origin, direction, 0.0, 0.0, 0.0, 0.0, 0.0, max(radiance, vec3f(0.0)));
  return max(radiance, vec3f(0.0));
}
@compute @workgroup_size(8, 8, 1)
fn render_pixels(@builtin(global_invocation_id) id: vec3u) {
  let dimensions = uniforms.local_resolution_sample_phase.xy;
  let pixel = id.xy + vec2u(0u, uniforms.operation.y);
  if (id.y >= uniforms.operation.z || any(pixel >= dimensions)) { return; }
  let index = pixel.y * dimensions.x + pixel.x;
  if (uniforms.operation.x == 0u) {
    let ray = camera_direction(pixel);
    let hit = march_ray(camera_origin(), ray, false);
    var normal = vec3f(0.0);
    var color = environment_radiance(ray);
    if (hit.hit) {
      normal = orient_normal(surface_normal(hit.position, hit.epsilon), ray);
      color = analytic_surface(material_albedo(hit.trap, hit.iterations), normal, -ray, hit.position, hit.epsilon);
    }
    let distance_record = select(select(-1.0, hit.distance, hit.hit), -2.0, hit.status >= 2u);
    geometry[index * 2u] = vec4f(distance_record, normal);
    geometry[index * 2u + 1u] = vec4f(hit.estimate, hit.iterations, hit.steps, hit.epsilon);
    history[index] = vec4f(0.0);
    if (hit.status >= 2u) { textureStore(display, pixel, vec4f(0.6, 0.05, 0.55, -1.0)); }
    else { textureStore(display, pixel, vec4f(color, 0.0)); }
  } else {
    let sample_index = uniforms.local_resolution_sample_phase.z;
    let radiance = trace_path(pixel, sample_index);
    if (!trace_complete) {
      // A failed estimate is not an independent lighting sample. Keep the
      // existing mean/count and mark this unresolved calculation explicitly.
      if (sample_index == 0u) { history[index] = vec4f(0.0); }
      textureStore(display, pixel, vec4f(0.6, 0.05, 0.55, -1.0));
      return;
    }
    let prior = select(history[index], vec4f(0.0), sample_index == 0u);
    let count = prior.w + 1.0;
    let mean = prior.xyz + (radiance - prior.xyz) / count;
    history[index] = vec4f(mean, count);
    textureStore(display, pixel, vec4f(mean, count));
  }
}
@compute @workgroup_size(1, 1, 1)
fn capture_centre() {
  let pixel = uniforms.full_resolution_tile_origin.xy / 2u;
  let direction = camera_direction(pixel);
  let hit = march_ray(camera_origin(), direction, false);
  var normal = vec3f(0.0);
  if (hit.hit) { normal = orient_normal(surface_normal(hit.position, hit.epsilon), direction); }
  trace_output[0] = vec4f(select(-1.0, hit.distance, hit.hit), normal);
  trace_output[1] = vec4f(hit.estimate, hit.iterations, hit.steps, hit.epsilon);
}
@compute @workgroup_size(1, 1, 1)
fn capture_path() {
  capturing = true;
  let width = uniforms.full_resolution_tile_origin.x;
  let pixel = vec2u(uniforms.operation.w % width, uniforms.operation.w / width);
  let radiance = trace_path(pixel, uniforms.local_resolution_sample_phase.z);
  trace_output[0] = vec4f(radiance, f32(event_count));
  trace_output[1] = vec4f(select(0.0, 1.0, trace_complete), select(0.0, 1.0, event_count > EVENT_CAPACITY), 0.0, 0.0);
}
@compute @workgroup_size(8, 8, 1)
fn capture_cloud(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= vec2u(64u))) { return; }
  let radius = uniforms.palette_c_bound.w;
  let uv = ((vec2f(id.xy) + vec2f(0.5)) / 64.0 * 2.0 - vec2f(1.0)) * radius;
  let face = uniforms.capture.y;
  let axis = face / 2u;
  let sign_value = select(-1.0, 1.0, (face & 1u) == 0u);
  var origin = vec3f(uv.x, uv.y, sign_value * radius * 1.2);
  var direction = vec3f(0.0, 0.0, -sign_value);
  if (axis == 1u) { origin = origin.zxy; direction = direction.zxy; }
  if (axis == 2u) { origin = origin.yzx; direction = direction.yzx; }
  let hit = march_ray(origin, direction, false);
  let index = (id.y * 64u + id.x) * 2u;
  trace_output[index] = vec4f(hit.position, select(0.0, 1.0, hit.hit));
  var normal = vec3f(0.0);
  if (hit.hit) { normal = orient_normal(surface_normal(hit.position, hit.epsilon), direction); }
  trace_output[index + 1u] = vec4f(normal, 0.0);
}
${PRECISION_CHECK}
`;
