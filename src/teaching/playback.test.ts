import { describe, expect, it } from 'vitest';
import { createConfig, homeCamera, SCENES } from '../scenes';
import type { CapturedPath, TeachingSource, TraceEvent } from '../exhibit/types';
import { sampleIdentity, TeachingPlayback, type TeachingCheckpoint } from './playback';

const config = createConfig('mandelbulb');
const source: TeachingSource = { config, camera: homeCamera(config.shape), width: 64, height: 36, seed: 1 };
const centrePixel = 18 * 64 + 32;
const event: TraceEvent = { kind: 'march', position: [0, 0, 0], direction: [1, 0, 0], radius: 1, advance: 0.5, epsilon: 0.01, bounce: 0, iterations: 8, classification: 1, value: [0, 0, 0] };
function path(playback: TeachingPlayback, value = 1): CapturedPath {
  return { ...playback.nextIdentity, events: [event, { ...event, kind: 'end' }], radiance: [value, value * 2, 0], complete: true, truncated: false };
}

describe('teaching sample accounting', () => {
  it('visits every pixel ten times per pass without reusing sample identities', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 23040; i++) { const s = sampleIdentity(i, 2304); seen.add(`${s.pixel}:${s.sampleIndex}`); }
    expect(seen.size).toBe(23040);
    expect(sampleIdentity(23040, 2304)).toEqual({ pixel: 0, sampleIndex: 10 });
  });
  it('starts on the centre pixel and retains complete deterministic coverage without choosing lighting results', () => {
    const playback = new TeachingPlayback(source);
    expect(playback.nextIdentity).toEqual({ pixel: centrePixel, sampleIndex: 0 });
    const visits = new Uint32Array(2304);
    for (let i = 0; i < 23040; i++) visits[sampleIdentity(i, 2304, centrePixel).pixel]!++;
    expect(visits.every(value => value === 10)).toBe(true);
    expect(sampleIdentity(23040, 2304, centrePixel)).toEqual({ pixel: centrePixel, sampleIndex: 10 });
  });
  it('keeps prefetched samples invisible, preserves partial progress on speed changes, and averages once', () => {
    const p = new TeachingPlayback(source);
    p.append(path(p, 1)); p.append(path(p, 3));
    expect(p.sampleCount).toBe(0);
    p.advance(2.5); expect(p.progress).toBe(0.5);
    p.toggleSpeed(); p.advance(0.025);
    expect(p.sampleCount).toBe(1);
    p.advance(0.05);
    expect(p.average(centrePixel)).toEqual([2, 4, 0]);
    expect(p.sampleCount).toBe(2);
  });
  it('pause and replay do not add samples or disturb the next sample', () => {
    const p = new TeachingPlayback(source);
    p.append(path(p)); p.advance(5);
    p.append(path(p)); p.advance(1);
    p.paused = true; p.advance(1000); expect(p.progress).toBe(0.2);
    p.replay(); p.paused = false; p.advance(5);
    expect(p.sampleCount).toBe(1); expect(p.progress).toBe(0.2);
  });
  it('single steps actual events and commits only at the final event', () => {
    const p = new TeachingPlayback(source); p.append(path(p));
    p.step(); expect(p.sampleCount).toBe(0); expect(p.paused).toBe(true);
    p.step(); expect(p.sampleCount).toBe(1);
  });
  it('rejects out-of-order data, caps the queue, and identifies incomplete paths', () => {
    const p = new TeachingPlayback(source);
    expect(p.append({ ...path(p), pixel: 10 })).toBe(false);
    p.append({ ...path(p), complete: false });
    for (let i = 0; i < 3; i++) p.append(path(p));
    expect(p.append(path(p))).toBe(false);
    p.advance(100);
    expect(p.cursor).toBe(4); expect(p.sampleCount).toBe(3); expect(p.incomplete[centrePixel]).toBe(1);
  });
  it('restores completed progress but discards prefetched and partially animated samples', () => {
    const p = new TeachingPlayback(source); p.append(path(p, 3)); p.advance(5); p.append(path(p)); p.advance(2);
    const restored = TeachingPlayback.restore(p.checkpoint())!;
    expect(restored.sampleCount).toBe(1); expect(restored.average(centrePixel)).toEqual([3, 6, 0]);
    expect(restored.nextIdentity).toEqual({ pixel: centrePixel, sampleIndex: 1 }); expect(restored.queue).toHaveLength(0);
    expect(TeachingPlayback.restore({ version: 1 })).toBeNull();
  });
  it('regenerates a partially displayed unrecorded sample with the same identity and commits it once', () => {
    const p = new TeachingPlayback(source);
    p.append(path(p, 1)); p.advance(5);
    const unrecorded = { ...path(p, 3), events: [] };
    p.append(unrecorded); p.append({ ...path(p, 7), events: [] });
    p.advance(2);
    const completed = p.checkpoint();
    p.requireDetailedPaths();
    expect(p.queue).toHaveLength(0);
    expect(p.nextIdentity).toEqual({ pixel: unrecorded.pixel, sampleIndex: unrecorded.sampleIndex });
    expect(p.checkpoint()).toEqual(completed);
    expect(p.progress).toBe(0.4);
    p.advance(100); // Waiting for regeneration does not spend the remaining playback time.
    expect(p.progress).toBe(0.4);
    const regenerated = { ...unrecorded, events: [event, { ...event, kind: 'end' as const }] };
    expect(p.append(regenerated)).toBe(true);
    expect(p.current?.radiance).toEqual(unrecorded.radiance);
    p.advance(3);
    expect(p.sampleCount).toBe(2); expect(p.cursor).toBe(2);
    expect(p.average(centrePixel)).toEqual([2, 4, 0]);
    expect(p.append(regenerated)).toBe(false);
    p.replay(); p.advance(5);
    expect(p.sampleCount).toBe(2);
  });
  it('keeps recorded front paths and removes the suffix after the first missing event history', () => {
    const p = new TeachingPlayback(source);
    const first = path(p); p.append(first);
    const second = path(p); p.append(second);
    const missing = { ...path(p), events: [] }; p.append(missing);
    p.append(path(p));
    p.advance(1);
    p.requireDetailedPaths();
    expect(p.queue).toEqual([first, second]);
    expect(p.current).toBe(first); expect(p.progress).toBe(0.2);
    expect(p.nextIdentity).toEqual({ pixel: missing.pixel, sampleIndex: missing.sampleIndex });
    expect(p.cursor).toBe(0); expect(p.sampleCount).toBe(0);
    p.requireDetailedPaths();
    expect(p.queue).toEqual([first, second]);
  });
  it('preserves an active replay when requiring detailed upcoming samples', () => {
    const p = new TeachingPlayback(source);
    const first = path(p); p.append(first); p.advance(5);
    p.append({ ...path(p), events: [] }); p.advance(2);
    p.replay(); p.advance(1);
    p.requireDetailedPaths();
    expect(p.current).toBe(first); expect(p.replaying).toBe(true); expect(p.progress).toBe(0.2);
    p.advance(4);
    expect(p.replaying).toBe(false); expect(p.progress).toBe(0.4);
    expect(p.sampleCount).toBe(1);
  });
});

describe('checkpoint validation', () => {
  function checkpoint(): TeachingCheckpoint { return new TeachingPlayback(structuredClone(source)).checkpoint(); }

  it.each(SCENES.map(scene => scene.id))('preserves a valid %s source without retaining mutable references', scene => {
    const config = createConfig(scene);
    const p = new TeachingPlayback({ ...source, config, camera: homeCamera(config.shape), seed: 0xffff_ffff });
    p.append(path(p, 2)); p.advance(5);
    const saved = p.checkpoint();
    const restored = TeachingPlayback.restore(saved)!;
    expect(restored.source).toEqual(saved.source);
    expect(restored.average(centrePixel)).toEqual([2, 4, 0]);
    saved.source.config.exposure = 7;
    saved.source.camera.pivot[0] = 10;
    saved.sums[centrePixel * 3] = 99;
    expect(restored.source.config.exposure).toBe(config.exposure);
    expect(restored.source.camera.pivot[0]).toBe(0);
    expect(restored.average(centrePixel)).toEqual([2, 4, 0]);
  });

  it('retains valid manual settings at their supported bounds instead of changing the saved experiment', () => {
    const saved = checkpoint();
    Object.assign(saved.source.config, { optimise: false, epsilon: 1e-15, iterations: 256,
      marchSteps: 768, stepFraction: 0.1, bounces: 8, roughness: 0.05, exposure: 8,
      lightIntensity: 0, environmentIntensity: 3, colourMode: 'march-steps' });
    Object.assign(saved.source.camera, { pitchDegrees: -89, log2Distance: -64, movementRate: 16 });
    saved.source.seed = 0;
    expect(TeachingPlayback.restore(saved)?.source).toEqual(saved.source);
  });

  it.each([
    ['unknown shape', (s: TeachingSource) => { Object.assign(s.config.shape, { kind: 'unknown' }); }],
    ['noninteger power', (s: TeachingSource) => { Object.assign(s.config.shape, { power: 8.5 }); }],
    ['invalid box scale', (s: TeachingSource) => { s.config.shape = { kind: 'mandelbox', scale: 2 }; }],
    ['excess construction depth', (s: TeachingSource) => { s.config.shape = { kind: 'menger', depth: 7 }; }],
    ['noninteger construction depth', (s: TeachingSource) => { s.config.shape = { kind: 'sierpinski', depth: 2.5 }; }],
    ['missing configuration', (s: TeachingSource) => { Reflect.deleteProperty(s, 'config'); }],
    ['nonboolean optimisation', (s: TeachingSource) => { Object.assign(s.config, { optimise: 'true' }); }],
    ['nonfinite tolerance', (s: TeachingSource) => { s.config.epsilon = Number.NaN; }],
    ['zero tolerance', (s: TeachingSource) => { s.config.epsilon = 0; }],
    ['excess orbit budget', (s: TeachingSource) => { s.config.iterations = 257; }],
    ['fractional march budget', (s: TeachingSource) => { s.config.marchSteps = 48.5; }],
    ['invalid step fraction', (s: TeachingSource) => { s.config.stepFraction = 2; }],
    ['invalid bounce budget', (s: TeachingSource) => { s.config.bounces = 0; }],
    ['invalid material', (s: TeachingSource) => { s.config.roughness = -1; }],
    ['nonfinite exposure', (s: TeachingSource) => { s.config.exposure = Infinity; }],
    ['negative light', (s: TeachingSource) => { s.config.lightIntensity = -1; }],
    ['excess environment', (s: TeachingSource) => { s.config.environmentIntensity = 4; }],
    ['malformed palette', (s: TeachingSource) => { s.config.palette[0] = 'rgb(0 0 0)'; }],
    ['sparse palette', (s: TeachingSource) => { Reflect.deleteProperty(s.config.palette, '1'); }],
    ['unknown colour mode', (s: TeachingSource) => { Object.assign(s.config, { colourMode: 'unknown' }); }],
    ['missing camera', (s: TeachingSource) => { Reflect.deleteProperty(s, 'camera'); }],
    ['nonfinite pivot', (s: TeachingSource) => { s.camera.pivot[1] = Infinity; }],
    ['sparse pivot', (s: TeachingSource) => { Reflect.deleteProperty(s.camera.pivot, '0'); }],
    ['overflowing pivot', (s: TeachingSource) => { s.camera.pivot[0] = Number.MAX_VALUE; }],
    ['invalid yaw', (s: TeachingSource) => { s.camera.yawDegrees = Number.NaN; }],
    ['invalid pitch', (s: TeachingSource) => { s.camera.pitchDegrees = 90; }],
    ['invalid camera distance', (s: TeachingSource) => { s.camera.log2Distance = 1024; }],
    ['invalid movement rate', (s: TeachingSource) => { s.camera.movementRate = -0.5; }],
    ['wrong image width', (s: TeachingSource) => { s.width = 128; }],
    ['wrong image height', (s: TeachingSource) => { s.height = 72; }],
    ['fractional seed', (s: TeachingSource) => { s.seed = 0.5; }],
    ['out-of-range seed', (s: TeachingSource) => { s.seed = 0x1_0000_0000; }],
  ] as const)('rejects %s without throwing', (_label, corrupt) => {
    const saved = checkpoint(); corrupt(saved.source);
    expect(TeachingPlayback.restore(saved)).toBeNull();
  });

  it('rejects malformed records, array storage, and throwing accessors without throwing', () => {
    for (const saved of [null, [], {}, { ...checkpoint(), sums: [] },
      { ...checkpoint(), counts: new Uint32Array(1) },
      { ...checkpoint(), version: 1 }, { ...checkpoint(), cursor: -1 },
      { ...checkpoint(), cursor: Number.MAX_SAFE_INTEGER + 1 },
      Object.defineProperty({}, 'version', { get() { throw new Error('bad record'); } })]) {
      expect(TeachingPlayback.restore(saved)).toBeNull();
    }
  });

  it('requires failed-attempt flags to explain count deficits, including an entirely failed pixel', () => {
    const p = new TeachingPlayback(structuredClone(source));
    for (let i = 0; i < 12; i++) {
      p.append({ ...path(p), complete: i >= 10 }); p.advance(5);
    }
    const saved = p.checkpoint();
    expect(TeachingPlayback.restore(saved)?.cursor).toBe(12);
    expect(TeachingPlayback.restore(saved)?.sampleCount).toBe(2);
    const lostFlag = structuredClone(saved); lostFlag.incomplete[centrePixel] = 0;
    expect(TeachingPlayback.restore(lostFlag)).toBeNull();
    const strayFlag = structuredClone(saved); strayFlag.incomplete[1] = 1;
    expect(TeachingPlayback.restore(strayFlag)).toBeNull();
    const wrongFlag = structuredClone(saved); wrongFlag.incomplete[centrePixel] = 2;
    expect(TeachingPlayback.restore(wrongFlag)).toBeNull();
  });

  it('rejects fictitious counts on unvisited pixels even if the total count is unchanged', () => {
    const p = new TeachingPlayback(structuredClone(source));
    p.append(path(p)); p.advance(5);
    const saved = p.checkpoint();
    saved.counts[centrePixel] = 0; saved.sums[centrePixel * 3] = 0; saved.sums[centrePixel * 3 + 1] = 0;
    saved.incomplete[centrePixel] = 1; saved.counts[1] = 1;
    expect(TeachingPlayback.restore(saved)).toBeNull();
  });

  it('rejects sums without successful samples and preserves valid black samples', () => {
    const saved = checkpoint(); saved.sums[2] = 1;
    expect(TeachingPlayback.restore(saved)).toBeNull();
    saved.sums[2] = Number.NaN;
    expect(TeachingPlayback.restore(saved)).toBeNull();
    const p = new TeachingPlayback(structuredClone(source));
    p.append(path(p, 0)); p.advance(5);
    expect(TeachingPlayback.restore(p.checkpoint())?.average(centrePixel)).toEqual([0, 0, 0]);
  });

  it('accounts for later passes and partial groups without walking the full history', () => {
    const saved = checkpoint();
    const passes = 100_000;
    saved.cursor = passes * 23040 + 13;
    saved.counts.fill(passes * 10);
    saved.counts[centrePixel]! += 10;
    saved.counts[sampleIdentity(10, 2304, centrePixel).pixel]! += 3;
    const restored = TeachingPlayback.restore(saved)!;
    expect(restored.cursor).toBe(saved.cursor);
    expect(restored.nextIdentity).toEqual(sampleIdentity(saved.cursor, 2304, centrePixel));
    saved.counts[centrePixel]!++;
    expect(TeachingPlayback.restore(saved)).toBeNull();
  });
});
