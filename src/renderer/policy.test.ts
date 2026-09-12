import { describe, expect, it } from 'vitest';
import { createConfig, homeCamera } from '../scenes';
import type { RenderInput } from '../exhibit/types';
import { resolvePolicy } from './policy';
import { uniformData } from './engine';

function request(): RenderInput {
  const config = createConfig();
  return { config, camera: homeCamera(config.shape), width: 800, height: 600, moving: false, deep: false };
}

describe('exhibit numerical policy', () => {
  it('honours manual geometry values while still permitting stationary lighting samples', () => {
    const input = request();
    Object.assign(input.config, { optimise: false, iterations: 12, marchSteps: 40, epsilon: 0.008, stepFraction: 0.9, bounces: 5 });
    const policy = resolvePolicy(input, false);
    expect(policy).toMatchObject({ automatic: false, iterations: 12, marchSteps: 40, epsilon: 0.008, stepFraction: 0.9, bounces: 5 });
    expect(resolvePolicy({ ...input, moving: true }, false)).toMatchObject({ iterations: 12, marchSteps: 40, epsilon: 0.008, stepFraction: 0.9, bounces: 1 });
  });

  it('uses only the arithmetic floor when a manual epsilon is too small', () => {
    const input = request(); input.config.optimise = false; input.config.epsilon = 1e-12;
    const policy = resolvePolicy(input, false);
    expect(policy.epsilon).toBe(policy.precisionFloor);
  });

  it('automatically increases stationary detail without changing the chosen construction', () => {
    const input = request(); input.config.shape = { kind: 'menger', depth: 2 };
    const moving = resolvePolicy({ ...input, moving: true }, false);
    const settled = resolvePolicy(input, false);
    expect(settled.iterations).toBeGreaterThan(moving.iterations);
    expect(settled.marchSteps).toBeGreaterThan(moving.marchSteps);
    const data = uniformData(input, settled, 0);
    expect(new Float32Array(data)[60]).toBe(2);
    expect(input.config.shape).toEqual({ kind: 'menger', depth: 2 });
  });

  it('keeps the extended precision available only to the bulb', () => {
    const input = request(); input.deep = true; input.camera.log2Distance = -32;
    expect(resolvePolicy(input, true).precision).toBe('triple-single');
    input.config.shape = { kind: 'sphere' };
    expect(resolvePolicy(input, true).precision).toBe('limit');
  });

  it('packs deterministic high and low sample-index words without aliasing after 2^32', () => {
    const input = request(); const policy = resolvePolicy(input, false);
    const before = new Uint32Array(uniformData(input, policy, 5, { seed: 123 }));
    const after = new Uint32Array(uniformData(input, policy, 2 ** 32 + 5, { seed: 123 }));
    expect(before[2]).toBe(after[2]); expect(after[49]).toBe(1); expect(before[49]).toBe(0);
    expect(after[48]).toBe(123);
  });
});
