/** Non-bulb fields return WORLD distance, orbit trap, work count, classification. */
export const SCENE_FIELDS = /* wgsl */ `
fn exhibit_box_distance(point: vec3f) -> f32 {
  let q = abs(point) - vec3f(1.0);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}

fn exhibit_tetra_distance(point: vec3f) -> f32 {
  let a = -point.x - point.y - point.z;
  let b = point.x + point.y - point.z;
  let c = point.x - point.y + point.z;
  let d = -point.x + point.y + point.z;
  return (max(max(a, b), max(c, d)) - 1.0) * 0.5773502691896258;
}

fn scene_field(point: vec3f, kind: u32, parameter: f32, iterations: u32) -> vec4f {
  if (kind == 1u) {
    let gain = -clamp(parameter, -2.5, -1.5);
    var orbit = point;
    var derivative = 1.0;
    var trap = length(point);
    for (var i = 0u; i < 256u; i += 1u) {
      if (i >= iterations) { break; }
      let radius = length(orbit);
      if (radius > 32.0) {
        return vec4f(radius / max(derivative, 1e-30), trap, f32(i), 1.0);
      }
      orbit = 2.0 * clamp(orbit, vec3f(-1.0), vec3f(1.0)) - orbit;
      let r2 = dot(orbit, orbit);
      var fold = 1.0;
      if (r2 < 0.25) { fold = 4.0; }
      else if (r2 < 1.0) { fold = 1.0 / r2; }
      derivative = min(derivative * gain * fold + 1.0, 1e30);
      trap = min(trap, sqrt(r2));
      orbit = -gain * fold * orbit + point;
    }
    return vec4f(0.0, trap, f32(iterations), 0.0);
  }
  if (kind == 2u) {
    var distance = exhibit_box_distance(point);
    var scale = 1.0;
    let depth = u32(clamp(parameter, 0.0, 6.0));
    for (var level = 0u; level < 6u; level += 1u) {
      if (level >= depth) { break; }
      let scaled = point * scale;
      let a = scaled - 2.0 * floor(scaled * 0.5) - vec3f(1.0);
      let r = abs(vec3f(1.0) - 3.0 * abs(a));
      scale *= 3.0;
      let cross_distance = (min(max(r.x, r.y), min(max(r.y, r.z), max(r.z, r.x))) - 1.0) / scale;
      distance = max(distance, cross_distance);
    }
    return vec4f(distance, length(point), f32(depth), select(0.0, 1.0, distance > 0.0));
  }
  if (kind == 3u) {
    var q = point;
    var scale = 1.0;
    let depth = u32(clamp(parameter, 0.0, 8.0));
    for (var level = 0u; level < 8u; level += 1u) {
      if (level >= depth) { break; }
      if (q.x + q.y < 0.0) { q = vec3f(-q.y, -q.x, q.z); }
      if (q.x + q.z < 0.0) { q = vec3f(-q.z, q.y, -q.x); }
      if (q.y + q.z < 0.0) { q = vec3f(q.x, -q.z, -q.y); }
      q = 2.0 * q - vec3f(1.0);
      scale *= 2.0;
    }
    let distance = exhibit_tetra_distance(q) / scale;
    return vec4f(distance, length(point), f32(depth), select(0.0, 1.0, distance > 0.0));
  }
  let distance = length(point) - 1.0;
  return vec4f(distance, length(point), 0.0, select(0.0, 1.0, distance > 0.0));
}
`;
