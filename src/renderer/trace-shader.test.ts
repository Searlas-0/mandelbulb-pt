import { describe, expect, it } from 'vitest';

import { TRACE_SHADER } from '../shaders/trace.wgsl';

describe('trace shader ray-march contracts', () => {
  it('uses conservative scene intervals instead of fixed camera-relative far clips', () => {
    expect(TRACE_SHADER).toContain('const MAX_PRIMARY_STEPS: u32 = 768u;');
    expect(TRACE_SHADER).toContain('fn scene_ray_interval(origin: vec3f, direction: vec3f)');
    expect(TRACE_SHADER).toContain('distance_along_ray > interval.far');
    expect(TRACE_SHADER).not.toContain('distance_along_ray * scale > 8.0');
    expect(TRACE_SHADER).not.toContain('distance_along_ray > 24.0');
  });

  it('refines primary hits and keeps bounce zero on the primary march policy', () => {
    expect(TRACE_SHADER).toContain('fn refine_distance_threshold(');
    expect(TRACE_SHADER).toContain('fn refine_landscape_intersection(');
    expect(TRACE_SHADER).toContain('march_ray(origin, direction, bounce > 0u)');
    expect(TRACE_SHADER).toContain('f32(steps_taken), false');
  });

  it('keeps deep rays camera-relative until expansion arithmetic receives them', () => {
    expect(TRACE_SHADER).toContain('override ENABLE_TRIPLE_SINGLE: bool = true;');
    expect(TRACE_SHADER).toContain(
      'if (ENABLE_TRIPLE_SINGLE && uniforms.random.w >= 2u)',
    );
    expect(TRACE_SHADER).toContain('fn camera_origin() -> vec3f {\n  return vec3f(0.0);');
    expect(TRACE_SHADER).toContain('fn absolute_point_ts(local_point: vec3f)');
    expect(TRACE_SHADER).toContain('fn ts_add_scalar(a: TS, b: f32)');
    expect(TRACE_SHADER).toContain(
      'let leading = ds_multiply(ds_from(a.hi), ds_from(b.hi));',
    );
    expect(TRACE_SHADER).toContain('precision_test_output[4]');
  });
});
