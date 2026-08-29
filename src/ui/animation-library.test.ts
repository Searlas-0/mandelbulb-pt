import { describe, expect, it, vi } from 'vitest';
import type {
  AnimationAssetManifest,
  AnimationAssetState,
  UnderConvergedFrameMetadata,
} from '../animation/asset-repository';
import {
  animationLibraryStateLabel,
  createAnimationLibrary,
  type AnimationLibraryActions,
} from './animation-library';

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

class FakeElement {
  public readonly tagName: string;
  public readonly children: FakeElement[] = [];
  public className = '';
  public id = '';
  public type = '';
  public disabled = false;
  public max = 1;
  public value = 0;
  private ownText = '';
  private readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, (EventListenerOrEventListenerObject)[]>();

  public constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join('');
  }

  public set textContent(value: string | null) {
    this.ownText = value ?? '';
    this.children.length = 0;
  }

  public append(...nodes: readonly (FakeElement | string)[]): void {
    nodes.forEach((node) => {
      if (typeof node === 'string') {
        const text = new FakeElement('#text');
        text.textContent = node;
        this.children.push(text);
      } else {
        this.children.push(node);
      }
    });
  }

  public replaceChildren(...nodes: readonly (FakeElement | string)[]): void {
    this.ownText = '';
    this.children.length = 0;
    this.append(...nodes);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (listener !== null) {
      const listeners = this.listeners.get(type) ?? [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }
  }

  public click(): void {
    const event = { currentTarget: this, target: this, type: 'click' } as unknown as Event;
    for (const listener of this.listeners.get('click') ?? []) {
      if (typeof listener === 'function') {
        listener.call(this as unknown as EventTarget, event);
      } else {
        listener.handleEvent(event);
      }
    }
  }
}

class FakeDocument {
  public createElement(tagName: string): FakeElement {
    return new FakeElement(tagName);
  }
}

function deferred(): Deferred {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function asset(
  id: string,
  state: AnimationAssetState,
  options: {
    readonly completedFrames?: number;
    readonly underConvergedFrames?: readonly UnderConvergedFrameMetadata[];
    readonly interruptionReason?: string;
  } = {},
): AnimationAssetManifest {
  const totalFrames = 90;
  const completedFrames = options.completedFrames ?? (state === 'complete' ? totalFrames : 0);
  return {
    version: 1,
    id,
    title: `${state} flight`,
    fileName: `${id}.webm`,
    state,
    createdAtMilliseconds: 1_700_000_000_000,
    updatedAtMilliseconds: 1_700_000_001_000,
    width: 1920,
    height: 1080,
    frameRate: 30,
    totalFrames,
    checkpoint: {
      completedFrames,
      underConvergedFrames: options.underConvergedFrames ?? [],
      checkpointedAtMilliseconds: completedFrames > 0 ? 1_700_000_001_000 : null,
    },
    metadata: {},
    video: state === 'complete'
      ? {
          reference: { kind: 'indexeddb-blob', key: id },
          mimeType: 'video/webm',
          byteLength: 2048,
          codec: 'vp9',
          durationSeconds: 3,
        }
      : null,
    interruption: state === 'interrupted'
      ? {
          interruptedAtMilliseconds: 1_700_000_001_000,
          reason: options.interruptionReason ?? 'Browser closed.',
        }
      : null,
  };
}

function allElements(
  root: FakeElement,
  predicate: (element: FakeElement) => boolean,
): FakeElement[] {
  const matches = predicate(root) ? [root] : [];
  return root.children.reduce(
    (result, child) => [...result, ...allElements(child, predicate)],
    matches,
  );
}

function byAttribute(root: FakeElement, name: string, value: string): FakeElement[] {
  return allElements(root, (element) => element.getAttribute(name) === value);
}

function actionNames(card: FakeElement): string[] {
  return allElements(card, (element) => element.getAttribute('data-animation-action') !== null)
    .map((element) => element.getAttribute('data-animation-action'))
    .filter((value): value is string => value !== null);
}

function requiredElement(elements: readonly FakeElement[], description: string): FakeElement {
  const element = elements[0];
  if (element === undefined) {
    throw new Error(`Missing ${description}.`);
  }
  return element;
}

describe('animation library', () => {
  it('only exposes actions supplied by its host integration', () => {
    const component = createAnimationLibrary({
      document: new FakeDocument() as unknown as Document,
      assets: [asset('complete-id', 'complete'), asset('draft-id', 'draft')],
      actions: { open: vi.fn() },
    });
    const root = component.element as unknown as FakeElement;
    const completeCard = requiredElement(
      byAttribute(root, 'data-animation-asset-id', 'complete-id'),
      'complete card',
    );
    const draftCard = requiredElement(
      byAttribute(root, 'data-animation-asset-id', 'draft-id'),
      'draft card',
    );

    expect(actionNames(completeCard)).toEqual(['open']);
    expect(actionNames(draftCard)).toEqual([]);
  });

  it('renders persistent job states, actions, progress, and convergence evidence accessibly', () => {
    const completed = asset('complete-id', 'complete', {
      underConvergedFrames: [
        {
          frameIndex: 2,
          achievedSamples: 8,
          targetSamples: 64,
          reason: 'time-budget',
          variance: 0.125,
          note: 'Accepted for preview.',
        },
        {
          frameIndex: 17,
          achievedSamples: 32,
          targetSamples: 64,
          reason: 'precision-limit',
        },
      ],
    });
    const interrupted = asset('interrupted-id', 'interrupted', {
      completedFrames: 27,
      interruptionReason: 'The tab was closed.',
    });
    const draft = asset('draft-id', 'draft');
    const noOp = (): void => undefined;
    const component = createAnimationLibrary({
      document: new FakeDocument() as unknown as Document,
      assets: [completed, interrupted, draft],
      actions: { open: noOp, export: noOp, retry: noOp, delete: noOp },
      formatDateTime: () => '14 Nov 2023, 22:13',
    });
    const root = component.element as unknown as FakeElement;
    const completeCard = requiredElement(
      byAttribute(root, 'data-animation-asset-id', 'complete-id'),
      'complete card',
    );
    const interruptedCard = requiredElement(
      byAttribute(root, 'data-animation-asset-id', 'interrupted-id'),
      'interrupted card',
    );
    const draftCard = requiredElement(
      byAttribute(root, 'data-animation-asset-id', 'draft-id'),
      'draft card',
    );

    expect(actionNames(completeCard)).toEqual(['open', 'export', 'delete']);
    expect(actionNames(interruptedCard)).toEqual(['retry', 'delete']);
    expect(actionNames(draftCard)).toEqual(['retry', 'delete']);
    expect(completeCard.getAttribute('data-under-converged-count')).toBe('2');
    expect(completeCard.getAttribute('aria-describedby')?.split(' ')).toHaveLength(2);
    expect(completeCard.textContent).toContain('2 under-converged frames');
    expect(completeCard.textContent).toContain('Frame 3; 8 of 64 target samples');
    expect(completeCard.textContent).toContain('precision limit reached');
    expect(interruptedCard.textContent).toContain('Interrupted. The tab was closed.');
    expect(interruptedCard.textContent).toContain('27 of 90 frames (30%)');
    expect(draftCard.textContent).toContain('Draft. Ready to render.');

    const play = requiredElement(byAttribute(completeCard, 'data-animation-action', 'open'), 'play');
    expect(play.getAttribute('aria-label')).toBe('Play or open complete flight');
    const progress = requiredElement(
      allElements(interruptedCard, (element) => element.tagName === 'PROGRESS'),
      'progress',
    );
    expect(progress.max).toBe(90);
    expect(progress.value).toBe(27);
    expect(progress.getAttribute('aria-valuetext')).toBe('27 of 90 frames (30%)');
    expect(animationLibraryStateLabel('interrupted')).toBe('Interrupted');
  });

  it('routes ID-based callbacks, locks a busy asset, and reports action errors', async () => {
    const openGate = deferred();
    const complete = asset('complete-id', 'complete');
    const interrupted = asset('interrupted-id', 'interrupted', { completedFrames: 10 });
    const actions: AnimationLibraryActions = {
      open: vi.fn(() => openGate.promise),
      export: vi.fn(async () => undefined),
      retry: vi.fn(async () => undefined),
      delete: vi.fn(async () => {
        throw new Error('Storage permission denied.');
      }),
    };
    const onActionError = vi.fn();
    const component = createAnimationLibrary({
      document: new FakeDocument() as unknown as Document,
      assets: [complete, interrupted],
      actions,
      onActionError,
    });
    const root = component.element as unknown as FakeElement;
    const completeCard = requiredElement(
      byAttribute(root, 'data-animation-asset-id', 'complete-id'),
      'complete card',
    );
    const openButton = requiredElement(
      byAttribute(completeCard, 'data-animation-action', 'open'),
      'open button',
    );
    openButton.click();

    expect(actions.open).toHaveBeenCalledWith('complete-id', complete);
    expect(completeCard.getAttribute('aria-busy')).toBe('true');
    expect(actionNames(completeCard).every((action) => {
      const button = requiredElement(
        byAttribute(completeCard, 'data-animation-action', action),
        `${action} button`,
      );
      return button.disabled;
    })).toBe(true);

    openGate.resolve();
    await vi.waitFor(() => expect(completeCard.getAttribute('aria-busy')).toBeNull());
    expect(openButton.disabled).toBe(false);

    const interruptedCard = requiredElement(
      byAttribute(root, 'data-animation-asset-id', 'interrupted-id'),
      'interrupted card',
    );
    requiredElement(
      byAttribute(interruptedCard, 'data-animation-action', 'retry'),
      'retry button',
    ).click();
    await vi.waitFor(() => expect(actions.retry).toHaveBeenCalledWith('interrupted-id', interrupted));

    requiredElement(
      byAttribute(completeCard, 'data-animation-action', 'delete'),
      'delete button',
    ).click();
    await vi.waitFor(() => expect(onActionError).toHaveBeenCalledOnce());
    const liveStatus = requiredElement(byAttribute(root, 'aria-live', 'polite'), 'live status');
    expect(liveStatus.textContent).toContain('Could not delete complete flight.');
    expect(liveStatus.textContent).toContain('Storage permission denied.');
    expect(completeCard.getAttribute('aria-busy')).toBeNull();
  });

  it('updates to an empty snapshot and can be destroyed without owning repository state', () => {
    const noOp = (): void => undefined;
    const component = createAnimationLibrary({
      document: new FakeDocument() as unknown as Document,
      assets: [asset('draft-id', 'draft')],
      actions: { open: noOp, export: noOp, retry: noOp, delete: noOp },
    });
    const root = component.element as unknown as FakeElement;

    component.setAssets([]);
    expect(root.textContent).toContain('No saved animations yet.');
    expect(byAttribute(root, 'data-animation-asset-id', 'draft-id')).toHaveLength(0);

    component.destroy();
    expect(root.children).toHaveLength(0);
  });
});
