import { describe, expect, it, vi } from 'vitest';
import type { AnimationProductionProgress } from '../animation/production';
import {
  AUTO_TOUR_CONTROLS_MAX_DEPTH_N,
  AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS,
  AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS,
  computeAutomaticTourDurationSecondsForDepth,
  createAutoTourControls,
  validateAutoTourStartRequest,
  type AutoTourStartRequest,
} from './auto-tour-controls';

type FakeListener = (event: FakeEvent) => unknown;

interface FakeEvent {
  readonly preventDefault: ReturnType<typeof vi.fn>;
}

class FakeClassList {
  public constructor(private readonly owner: FakeElement) {}

  public add(...tokens: string[]): void {
    const classes = new Set(this.owner.className.split(/\s+/u).filter(Boolean));
    tokens.forEach((token) => classes.add(token));
    this.owner.className = [...classes].join(' ');
  }
}

class FakeElement {
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly classList = new FakeClassList(this);
  public parent: FakeElement | null = null;
  public className = '';
  public id = '';
  public htmlFor = '';
  public type = '';
  public inputMode = '';
  public value = '';
  public min: string | number = '';
  public max: string | number = '';
  public step = '';
  public required = false;
  public maxLength = 0;
  public autocomplete = '';
  public spellcheck = true;
  public checked = false;
  public disabled = false;
  private ownText = '';
  private readonly listeners = new Map<string, Set<FakeListener>>();

  public constructor(public readonly tagName: string) {}

  public get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join('');
  }

  public set textContent(value: string) {
    this.ownText = value;
    this.children.splice(0);
  }

  public get valueAsNumber(): number {
    return this.value.trim().length === 0 ? Number.NaN : Number(this.value);
  }

  public append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  public remove(): void {
    if (this.parent === null) {
      return;
    }
    const index = this.parent.children.indexOf(this);
    if (index >= 0) {
      this.parent.children.splice(index, 1);
    }
    this.parent = null;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (listener === null) {
      return;
    }
    const callback: FakeListener = typeof listener === 'function'
      ? (event) => listener(event as unknown as Event)
      : (event) => listener.handleEvent(event as unknown as Event);
    const listeners = this.listeners.get(type) ?? new Set<FakeListener>();
    listeners.add(callback);
    this.listeners.set(type, listeners);
  }

  public async dispatch(type: string): Promise<FakeEvent> {
    const event: FakeEvent = { preventDefault: vi.fn() };
    const pending: Promise<unknown>[] = [];
    for (const listener of this.listeners.get(type) ?? []) {
      pending.push(Promise.resolve(listener(event)));
    }
    await Promise.all(pending);
    return event;
  }
}

class FakeDocument {
  public createElement(tagName: string): FakeElement {
    return new FakeElement(tagName.toUpperCase());
  }

  public createTextNode(text: string): FakeElement {
    const node = new FakeElement('#TEXT');
    node.textContent = text;
    return node;
  }
}

function testDocument(): Document {
  return new FakeDocument() as unknown as Document;
}

function rootElement(controls: ReturnType<typeof createAutoTourControls>): FakeElement {
  return controls.element as unknown as FakeElement;
}

function findByClass(root: FakeElement, className: string): FakeElement {
  const result = descendants(root).find((node) => node.className.split(/\s+/u).includes(className));
  if (result === undefined) {
    throw new Error(`Could not find .${className}`);
  }
  return result;
}

function findByIdSuffix(root: FakeElement, suffix: string): FakeElement {
  const result = descendants(root).find((node) => node.id.endsWith(suffix));
  if (result === undefined) {
    throw new Error(`Could not find an id ending in ${suffix}`);
  }
  return result;
}

function findByTag(root: FakeElement, tagName: string): FakeElement {
  const result = descendants(root).find((node) => node.tagName === tagName.toUpperCase());
  if (result === undefined) {
    throw new Error(`Could not find <${tagName}>`);
  }
  return result;
}

function descendants(root: FakeElement): FakeElement[] {
  return [root, ...root.children.flatMap(descendants)];
}

function productionProgress(
  values: Partial<AnimationProductionProgress> = {},
): AnimationProductionProgress {
  return {
    productionId: 'automatic-tour-test',
    stage: 'planning',
    completedFrames: 0,
    totalFrames: 10,
    currentFrameIndex: null,
    fraction: 0,
    ...values,
  };
}

describe('automatic depth tour controls', () => {
  it('computes a bounded automatic duration from absolute binary depths', () => {
    expect(computeAutomaticTourDurationSecondsForDepth(0)).toBe(
      AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS,
    );
    expect(computeAutomaticTourDurationSecondsForDepth(8, 4)).toBeCloseTo(6.6);
    expect(computeAutomaticTourDurationSecondsForDepth(AUTO_TOUR_CONTROLS_MAX_DEPTH_N)).toBe(
      AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS,
    );
    expect(() => computeAutomaticTourDurationSecondsForDepth(3, 4)).toThrow(
      'from 4 to 4,000',
    );
    expect(() => computeAutomaticTourDurationSecondsForDepth(
      AUTO_TOUR_CONTROLS_MAX_DEPTH_N + 1,
    )).toThrow('from 0 to 4,000');
  });

  it('validates and canonicalizes persisted automatic-tour requests', () => {
    const stored = {
      finalDepthN: 96,
      finalDepth: { octave: -96, fraction: 0 },
      seed: '  saved-tour  ',
      durationMode: 'automatic',
      durationSeconds: 48,
      resolution: '1440p',
      quality: 'final',
      featureBias: { left: 0.1, top: 0.2, right: 0.8, bottom: 0.7 },
    };

    expect(validateAutoTourStartRequest(stored)).toEqual({
      ...stored,
      seed: 'saved-tour',
    });
    expect(() => validateAutoTourStartRequest({
      ...stored,
      finalDepth: { octave: -95, fraction: 0 },
    })).toThrow('does not match its exact binary target');
    expect(() => validateAutoTourStartRequest({
      ...stored,
      resolution: '8k',
    })).toThrow('Unknown offline resolution');
  });

  it('builds an accessible form and exposes an exact 2^-N start request', () => {
    const onStart = vi.fn();
    const controls = createAutoTourControls({
      document: testDocument(),
      startDepthN: 12,
      callbacks: { onStart },
    });
    const root = rootElement(controls);
    const headingId = root.getAttribute('aria-labelledby');
    const heading = descendants(root).find((node) => node.id === headingId);
    const progress = findByClass(root, 'auto-tour-controls__progress');
    const status = findByClass(root, 'auto-tour-controls__production-status');
    const start = findByClass(root, 'auto-tour-controls__start');
    const cancel = findByClass(root, 'auto-tour-controls__cancel');

    expect(heading?.textContent).toBe('Automatic depth tour');
    expect(progress.getAttribute('aria-label')).toBe('Automatic tour production progress');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(start.disabled).toBe(false);
    expect(cancel.disabled).toBe(true);
    expect(controls.getRequest()).toMatchObject({
      finalDepthN: 44,
      finalDepth: { octave: -44, fraction: 0 },
      seed: 'mandelbulb-tour',
      durationMode: 'automatic',
      durationSeconds: 38.8,
      resolution: '1080p',
      quality: 'final',
    });
  });

  it('submits deterministic setup values and a bounded manual duration', async () => {
    const requests: AutoTourStartRequest[] = [];
    const controls = createAutoTourControls({
      document: testDocument(),
      callbacks: {
        onStart: (request) => {
          requests.push(request);
        },
      },
    });
    const root = rootElement(controls);
    const depth = findByIdSuffix(root, '-depth');
    const seed = findByIdSuffix(root, '-seed');
    const override = findByIdSuffix(root, '-duration-override');
    const duration = findByIdSuffix(root, '-duration');

    depth.value = '80';
    await depth.dispatch('input');
    seed.value = 'repeatable-demo-7';
    override.checked = true;
    await override.dispatch('change');
    duration.value = '12.5';
    await duration.dispatch('input');
    const submit = await findByTag(root, 'form').dispatch('submit');

    expect(submit.preventDefault).toHaveBeenCalledOnce();
    expect(requests).toEqual([expect.objectContaining({
      finalDepthN: 80,
      finalDepth: { octave: -80, fraction: 0 },
      seed: 'repeatable-demo-7',
      durationMode: 'override',
      durationSeconds: 12.5,
    })]);

    duration.value = '121';
    expect(() => controls.getRequest()).toThrow('between 4 and 120 seconds');
  });

  it('tracks a moving starting depth and honors an external producer lock', () => {
    const controls = createAutoTourControls({
      document: testDocument(),
      callbacks: { onStart: vi.fn() },
    });
    const root = rootElement(controls);
    const start = findByClass(root, 'auto-tour-controls__start');

    controls.setStartDepthN(40);
    expect(controls.getRequest()).toMatchObject({
      finalDepthN: 72,
      finalDepth: { octave: -72, fraction: 0 },
      durationSeconds: 38.8,
    });

    controls.setDisabled(true);
    expect(root.getAttribute('aria-disabled')).toBe('true');
    expect(root.getAttribute('aria-busy')).toBe('false');
    expect(start.disabled).toBe(true);
    controls.setDisabled(false);
    expect(start.disabled).toBe(false);
  });

  it('applies a scene-specific depth capability without exceeding the provider bound', () => {
    const controls = createAutoTourControls({
      document: testDocument(),
      callbacks: { onStart: vi.fn() },
    });
    const depth = findByIdSuffix(rootElement(controls), '-depth');

    controls.setMaximumDepthN(40);

    expect(depth.max).toBe('40');
    expect(controls.getRequest()).toMatchObject({
      finalDepthN: 32,
      finalDepth: { octave: -32, fraction: 0 },
    });
    expect(() => controls.setMaximumDepthN(AUTO_TOUR_CONTROLS_MAX_DEPTH_N + 1)).toThrow(
      'from 0 to 4,000',
    );

    controls.setMaximumDepthN(AUTO_TOUR_CONTROLS_MAX_DEPTH_N);
    controls.setStartDepthN(120);
    expect(depth.min).toBe('120');
    expect(depth.max).toBe('4000');

    controls.setMaximumDepthN(40);
    expect(depth.min).toBe('40');
    expect(depth.max).toBe('40');
    expect(controls.getRequest()).toMatchObject({
      finalDepthN: 40,
      finalDepth: { octave: -40, fraction: 0 },
    });
  });

  it('delegates fixed-aspect viewport selection and reports the chosen bias', async () => {
    let resolveSelection: ((box: {
      left: number;
      top: number;
      right: number;
      bottom: number;
    }) => void) | undefined;
    const onFeatureBiasChange = vi.fn();
    const onRequestFeatureBias = vi.fn(() => new Promise<{
      left: number;
      top: number;
      right: number;
      bottom: number;
    }>((resolve) => {
      resolveSelection = resolve;
    }));
    const controls = createAutoTourControls({
      document: testDocument(),
      callbacks: { onRequestFeatureBias, onFeatureBiasChange, onStart: vi.fn() },
    });
    const root = rootElement(controls);
    const select = findByClass(root, 'auto-tour-controls__select-feature');
    const clear = findByClass(root, 'auto-tour-controls__clear-feature');
    const featureStatus = findByIdSuffix(root, '-feature-status');
    const start = findByClass(root, 'auto-tour-controls__start');

    const selection = select.dispatch('click');
    await Promise.resolve();
    expect(onRequestFeatureBias).toHaveBeenCalledWith(expect.objectContaining({
      aspectRatio: 16 / 9,
      resolution: expect.objectContaining({ id: '1080p', width: 1920, height: 1080 }),
    }));
    expect(featureStatus.textContent).toContain('Drag a fixed 16:9 box');
    expect(start.disabled).toBe(true);

    resolveSelection?.({ left: 0.1, top: 0.2, right: 0.6, bottom: 0.7 });
    await selection;
    expect(controls.getRequest().featureBias).toEqual({
      left: 0.1,
      top: 0.2,
      right: 0.6,
      bottom: 0.7,
    });
    expect(featureStatus.textContent).toContain('Feature bias set');
    expect(featureStatus.textContent).toContain('fixed 16:9 output aspect');
    expect(onFeatureBiasChange).toHaveBeenLastCalledWith({
      left: 0.1,
      top: 0.2,
      right: 0.6,
      bottom: 0.7,
    });

    await clear.dispatch('click');
    expect(controls.getRequest()).not.toHaveProperty('featureBias');
    expect(onFeatureBiasChange).toHaveBeenLastCalledWith(null);
  });

  it('announces live production stages, progress, and cancellation', async () => {
    const onCancel = vi.fn();
    const controls = createAutoTourControls({
      document: testDocument(),
      callbacks: { onStart: vi.fn(), onCancel },
    });
    const root = rootElement(controls);
    const start = findByClass(root, 'auto-tour-controls__start');
    const cancel = findByClass(root, 'auto-tour-controls__cancel');
    const progress = findByClass(root, 'auto-tour-controls__progress');
    const status = findByClass(root, 'auto-tour-controls__production-status');

    controls.setProductionProgress(productionProgress({
      stage: 'accumulating-transport',
      completedFrames: 2,
      currentFrameIndex: 2,
      fraction: 0.2,
    }));
    expect(progress.value).toBe(0.2);
    expect(progress.getAttribute('aria-valuetext')).toBe('20%');
    expect(status.textContent).toBe('Converging path-traced lighting · frame 3 of 10');
    expect(root.getAttribute('aria-busy')).toBe('true');
    expect(start.disabled).toBe(true);
    expect(cancel.disabled).toBe(false);

    await cancel.dispatch('click');
    expect(onCancel).toHaveBeenCalledOnce();
    expect(status.textContent).toBe('Cancelling automatic tour…');
    expect(cancel.disabled).toBe(true);

    controls.setProductionProgress(productionProgress({
      stage: 'cancelled',
      completedFrames: 2,
      currentFrameIndex: null,
      fraction: 0.2,
    }));
    expect(status.textContent).toBe('Automatic tour cancelled · 2 of 10 frames');
    expect(root.getAttribute('aria-busy')).toBe('false');
    expect(start.disabled).toBe(false);
  });
});
