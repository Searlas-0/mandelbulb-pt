import type { CapturedPath, TeachingSource, TraceEvent } from '../exhibit/types';
import { MAX_CAMERA_PITCH_DEGREES, MAX_LOG2_DISTANCE, MIN_LOG2_DISTANCE } from '../camera/math';
import type { Vec3 } from '../state/types';

export const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000] as const;
export const SAMPLE_SECONDS = 5;
export const SAMPLES_PER_GROUP = 10;
export const PREFETCH_LIMIT = 4;

export interface TeachingCheckpoint {
  version: 2;
  source: TeachingSource;
  cursor: number;
  sums: Float64Array;
  counts: Uint32Array;
  incomplete: Uint8Array;
}

export interface SampleIdentity { pixel: number; sampleIndex: number }

const IMAGE_WIDTH = 64;
const IMAGE_HEIGHT = 36;
const PIXEL_COUNT = IMAGE_WIDTH * IMAGE_HEIGHT;
const FIRST_PIXEL = Math.floor(IMAGE_HEIGHT / 2) * IMAGE_WIDTH + Math.floor(IMAGE_WIDTH / 2);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function numberIn(value: unknown, min: number, max: number, integer = false): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    && (!integer || Number.isInteger(value));
}

function validSource(value: unknown): value is TeachingSource {
  if (!record(value) || value.width !== IMAGE_WIDTH || value.height !== IMAGE_HEIGHT
    || !numberIn(value.seed, 0, 0xffff_ffff, true)
    || !record(value.config) || !record(value.camera)) return false;
  const config = value.config;
  if (!record(config.shape)) return false;
  const shape = config.shape;
  switch (shape.kind) {
    case 'mandelbulb': if (!numberIn(shape.power, 2, 16, true)) return false; break;
    case 'mandelbox': if (!numberIn(shape.scale, -2.5, -1.5)) return false; break;
    case 'menger': if (!numberIn(shape.depth, 0, 6, true)) return false; break;
    case 'sierpinski': if (!numberIn(shape.depth, 0, 8, true)) return false; break;
    case 'sphere': break;
    default: return false;
  }
  if (typeof config.optimise !== 'boolean'
    || !numberIn(config.epsilon, 1e-15, 0.01)
    || !numberIn(config.iterations, 4, 256, true)
    || !numberIn(config.marchSteps, 32, 768, true)
    || !numberIn(config.stepFraction, 0.1, 1)
    || !numberIn(config.bounces, 1, 8, true)
    || !numberIn(config.roughness, 0.05, 1)
    || !numberIn(config.exposure, 0.05, 8)
    || !numberIn(config.lightIntensity, 0, 8)
    || !numberIn(config.environmentIntensity, 0, 3)
    || typeof config.colourMode !== 'string' || !['beauty', 'iterations', 'march-steps'].includes(config.colourMode)
    || !Array.isArray(config.palette) || config.palette.length !== 3
    || !Array.from(config.palette).every(colour => typeof colour === 'string' && /^#[\da-f]{6}$/i.test(colour))) return false;
  const camera = value.camera;
  // These are scene coordinates. A generous bound also excludes GPU overflow
  // from corrupt finite-but-enormous pivots, without restricting normal views.
  return Array.isArray(camera.pivot) && camera.pivot.length === 3
    && Array.from(camera.pivot).every(component => numberIn(component, -1e6, 1e6))
    && typeof camera.yawDegrees === 'number' && Number.isFinite(camera.yawDegrees)
    && numberIn(camera.pitchDegrees, -MAX_CAMERA_PITCH_DEGREES, MAX_CAMERA_PITCH_DEGREES)
    && numberIn(camera.log2Distance, MIN_LOG2_DISTANCE, MAX_LOG2_DISTANCE)
    && numberIn(camera.movementRate, 0.001, 16);
}

/** Expected attempts per pixel, including failed paths; work is bounded by image size. */
function attemptedCounts(cursor: number): Float64Array {
  const fullPasses = Math.floor(cursor / (PIXEL_COUNT * SAMPLES_PER_GROUP));
  const remainder = cursor - fullPasses * PIXEL_COUNT * SAMPLES_PER_GROUP;
  const attempts = new Float64Array(PIXEL_COUNT).fill(fullPasses * SAMPLES_PER_GROUP);
  const groups = Math.floor(remainder / SAMPLES_PER_GROUP);
  for (let group = 0; group < groups; group++) {
    attempts[sampleIdentity(group * SAMPLES_PER_GROUP, PIXEL_COUNT, FIRST_PIXEL).pixel]! += SAMPLES_PER_GROUP;
  }
  attempts[sampleIdentity(groups * SAMPLES_PER_GROUP, PIXEL_COUNT, FIRST_PIXEL).pixel]! += remainder % SAMPLES_PER_GROUP;
  return attempts;
}

/** Permute pixel order without selecting favourable random lighting results. */
export function sampleIdentity(cursor: number, pixels: number, firstPixel = 0): SampleIdentity {
  let stride = Math.max(1, Math.floor(pixels * 0.618));
  const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);
  while (gcd(stride, pixels) !== 1) stride++;
  const group = Math.floor(cursor / SAMPLES_PER_GROUP);
  return {
    pixel: (firstPixel + group % pixels * stride) % pixels,
    sampleIndex: Math.floor(group / pixels) * SAMPLES_PER_GROUP + cursor % SAMPLES_PER_GROUP,
  };
}

export class TeachingPlayback {
  readonly sums: Float64Array;
  readonly counts: Uint32Array;
  readonly incomplete: Uint8Array;
  readonly queue: CapturedPath[] = [];
  cursor = 0;
  paused = false;
  speed = 1;
  revision = 0;
  private slowSpeed = 1;
  private fastSpeed = 100;
  private elapsed = 0;
  private replayElapsed = 0;
  private replayPath: CapturedPath | null = null;
  private lastPath: CapturedPath | null = null;

  constructor(readonly source: TeachingSource) {
    const pixels = source.width * source.height;
    this.sums = new Float64Array(pixels * 3);
    this.counts = new Uint32Array(pixels);
    this.incomplete = new Uint8Array(pixels);
  }

  get current(): CapturedPath | null { return this.replayPath ?? this.queue[0] ?? null; }
  get replaying(): boolean { return this.replayPath !== null; }
  get progress(): number { return (this.replaying ? this.replayElapsed : this.elapsed) / SAMPLE_SECONDS; }
  get sampleCount(): number { return this.counts.reduce((sum, value) => sum + value, 0); }
  get needsPath(): boolean { return this.queue.length < PREFETCH_LIMIT; }
  get nextIdentity(): SampleIdentity {
    const firstPixel = Math.floor(this.source.height / 2) * this.source.width + Math.floor(this.source.width / 2);
    return sampleIdentity(this.cursor + this.queue.length, this.counts.length, firstPixel);
  }
  get waiting(): boolean { return !this.paused && !this.current; }
  get event(): TraceEvent | null {
    const events = this.current?.events;
    return events?.[Math.min(events.length - 1, Math.floor(this.progress * events.length))] ?? null;
  }
  get eventProgress(): number {
    const count = this.current?.events.length ?? 0;
    return count ? (this.progress * count) % 1 : this.progress;
  }

  append(path: CapturedPath): boolean {
    const expected = this.nextIdentity;
    if (!this.needsPath || path.pixel !== expected.pixel || path.sampleIndex !== expected.sampleIndex) return false;
    this.queue.push(path);
    return true;
  }

  /** Regenerate the first unrecorded sample and its successors without advancing the clock. */
  requireDetailedPaths(): void {
    const firstUnrecorded = this.queue.findIndex(path => path.events.length === 0);
    if (firstUnrecorded >= 0) this.queue.splice(firstUnrecorded);
  }

  advance(seconds: number): void {
    if (this.paused || !Number.isFinite(seconds) || seconds <= 0) return;
    this.consume(seconds * this.speed);
  }

  private consume(seconds: number): void {
    if (this.replayPath) {
      this.replayElapsed += seconds;
      if (this.replayElapsed >= SAMPLE_SECONDS) { this.replayPath = null; this.replayElapsed = 0; }
      return;
    }
    if (!this.queue.length) return;
    this.elapsed += seconds;
    while (this.elapsed >= SAMPLE_SECONDS && this.queue.length) {
      this.elapsed -= SAMPLE_SECONDS;
      const path = this.queue.shift()!;
      if (path.complete && path.radiance.every(value => Number.isFinite(value) && value >= 0)) {
        for (let channel = 0; channel < 3; channel++) this.sums[path.pixel * 3 + channel]! += path.radiance[channel]!;
        this.counts[path.pixel]!++;
      } else this.incomplete[path.pixel] = 1;
      if (path.events.length) this.lastPath = path;
      this.cursor++;
      this.revision++;
    }
    // GPU starvation does not create an ever-growing backlog or fictitious samples.
    if (!this.queue.length) this.elapsed = 0;
  }

  step(): void {
    this.paused = true;
    const path = this.current;
    if (!path) return;
    const count = Math.max(1, path.events.length);
    const elapsed = this.replaying ? this.replayElapsed : this.elapsed;
    const next = Math.min(SAMPLE_SECONDS, (Math.floor(elapsed / SAMPLE_SECONDS * count + 1e-8) + 1) / count * SAMPLE_SECONDS);
    this.consume(next - elapsed + 1e-9);
  }

  replay(): void {
    const path = this.lastPath ?? this.queue[0];
    if (!path?.events.length) return;
    this.replayPath = path;
    this.replayElapsed = 0;
  }

  toggleSpeed(): void {
    this.speed = this.speed < 10 ? this.fastSpeed : this.slowSpeed;
  }

  adjustSpeed(direction: number): void {
    const index = PLAYBACK_SPEEDS.findIndex(value => value === this.speed);
    this.speed = PLAYBACK_SPEEDS[Math.max(0, Math.min(PLAYBACK_SPEEDS.length - 1, index + direction))]!;
    if (this.speed < 10) this.slowSpeed = this.speed;
    else this.fastSpeed = this.speed;
  }

  average(pixel: number): Vec3 {
    const count = this.counts[pixel] ?? 0;
    return count ? [0, 1, 2].map(channel => this.sums[pixel * 3 + channel]! / count) as Vec3 : [0, 0, 0];
  }

  checkpoint(): TeachingCheckpoint {
    return {
      version: 2, source: structuredClone(this.source), cursor: this.cursor,
      sums: this.sums.slice(), counts: this.counts.slice(), incomplete: this.incomplete.slice(),
    };
  }

  static restore(value: unknown): TeachingPlayback | null {
    try {
      if (!record(value) || value.version !== 2 || !validSource(value.source)
        || !numberIn(value.cursor, 0, Number.MAX_SAFE_INTEGER, true)
        || !(value.sums instanceof Float64Array) || !(value.counts instanceof Uint32Array)
        || !(value.incomplete instanceof Uint8Array)
        || value.sums.length !== PIXEL_COUNT * 3 || value.counts.length !== PIXEL_COUNT
        || value.incomplete.length !== PIXEL_COUNT
        || !value.sums.every(v => Number.isFinite(v) && v >= 0)) return null;
      const attempts = attemptedCounts(value.cursor);
      const { sums, counts, incomplete } = value;
      for (let pixel = 0; pixel < PIXEL_COUNT; pixel++) {
        const count = counts[pixel]!;
        const failed = attempts[pixel]! - count;
        if (failed < 0 || incomplete[pixel] !== Number(failed > 0)) return null;
        if (count === 0 && [0, 1, 2].some(channel => sums[pixel * 3 + channel] !== 0)) return null;
      }
      const source = structuredClone(value.source);
      if (!validSource(source)) return null;
      const result = new TeachingPlayback(source);
      result.cursor = value.cursor;
      result.sums.set(value.sums);
      result.counts.set(value.counts);
      result.incomplete.set(value.incomplete);
      return result;
    } catch {
      // A malformed value (including uncloneable fields) never prevents startup.
      return null;
    }
  }
}
