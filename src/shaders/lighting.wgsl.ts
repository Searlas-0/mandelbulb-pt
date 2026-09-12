export const LIGHTING = /* wgsl */ `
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
  let cosine = clamp(normal_dot_half, 0.0, 1.0);
  // This form preserves alpha² at the specular peak even for roughness 0.05.
  // A 1e-7 denominator floor would flatten the peak and disagree with sampling.
  let cosine2 = cosine * cosine;
  let denominator = (1.0 - cosine2) + alpha2 * cosine2;
  return alpha2 / max(3.14159265359 * denominator * denominator, 1e-20);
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
  // Scale before squaring so positive PDFs retain complementary MIS weights,
  // including near-grazing directions and a strategy with zero support.
  let largest = max(first_pdf, second_pdf);
  if (!(largest > 0.0)) { return 0.0; }
  let first = first_pdf / largest;
  let second = second_pdf / largest;
  return first * first / (first * first + second * second);
}

fn sample_ggx_half(normal: vec3f, state: ptr<function, u32>) -> vec3f {
  let alpha = uniforms.material.x * uniforms.material.x;
  let alpha2 = alpha * alpha;
  let u1 = random_float(state);
  let u2 = random_float(state);
  let cosine = sqrt((1.0 - u1) / max((1.0 - u1) + alpha2 * u1, 1e-20));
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

`;
