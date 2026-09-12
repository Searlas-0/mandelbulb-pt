import { describe, expect, it } from 'vitest';
import { createConfig, homeCamera } from '../scenes';
import { cinematicCamera } from './cinematic';
import { adjustEpsilon, updateConfig } from './config';
import { GpuScheduler } from './scheduler';
import { moveCamera } from './navigation';
import { getCameraPose } from '../camera/math';

describe('exhibit policies', () => {
  it('preserves manual choices across optimisation toggles', () => {
    const config = createConfig('mandelbulb');
    const manual = updateConfig(config, { optimise: false, epsilon: 1e-9, iterations: 12, marchSteps: 48 });
    expect(updateConfig(updateConfig(manual, { optimise: true }), { optimise: false })).toEqual(manual);
    expect(adjustEpsilon(5e-4, 1)).toBeCloseTo(1e-3, 12);
  });
  it('cinematic motion is time-based and preserves a safe radius', () => {
    const home = homeCamera(createConfig('mandelbulb').shape);
    const camera = cinematicCamera(home, 60);
    expect(camera.log2Distance).toBe(home.log2Distance);
    expect(camera.yawDegrees - home.yawDegrees).toBe(360);
    expect(camera.pitchDegrees).toBeCloseTo(home.pitchDegrees);
  });
  it('blocks inward travel at the frontier but allows outward recovery', () => {
    const camera = homeCamera(createConfig('sphere').shape);
    const pose = getCameraPose(camera);
    const hit = { position: [0, 0, 0] as [number, number, number], normal: pose.forward.map(v => -v) as [number, number, number], distance: pose.distance, epsilon: 1e-6 };
    expect(moveCamera(camera, pose.forward, 0.1, false, hit, true).pivot).toEqual(camera.pivot);
    expect(moveCamera(camera, hit.normal, 0.1, false, hit, true).pivot).not.toEqual(camera.pivot);
    const tangent = moveCamera(camera, pose.right, 0.1, false, hit, true);
    expect(Math.hypot(...tangent.pivot)).toBeCloseTo(camera.movementRate * 0.1);
    const normalDisplacement = tangent.pivot.reduce((sum, value, index) => sum + value * hit.normal[index]!, 0);
    expect(normalDisplacement).toBeCloseTo(0, 12);
  });
  it('runs only one compute task and replaces stale queued work', async () => {
    const scheduler = new GpuScheduler(); const calls: string[] = [];
    let finish!: () => void;
    const active = scheduler.schedule('active', 0, () => new Promise<void>(resolve => { finish = resolve; }));
    const stale = scheduler.schedule('frame', 1, async () => { calls.push('stale'); });
    const fresh = scheduler.schedule('frame', 1, async () => { calls.push('fresh'); });
    const teaching = scheduler.schedule('teaching', 0, async () => { calls.push('teaching'); });
    expect(scheduler.pending).toBe(3); finish();
    await Promise.all([active, stale, fresh, teaching]);
    expect(calls).toEqual(['fresh', 'teaching']); scheduler.dispose();
  });
});
