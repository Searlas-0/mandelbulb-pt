import type {
  AnimationAssetManifest,
  AnimationAssetState,
  UnderConvergedFrameMetadata,
  UnderConvergedFrameReason,
} from '../animation/asset-repository';

export type AnimationLibraryAction = 'open' | 'export' | 'retry' | 'delete';

export type AnimationLibraryActionHandler = (
  assetId: string,
  manifest: AnimationAssetManifest,
) => unknown | PromiseLike<unknown>;

export interface AnimationLibraryActions {
  /** Opens the complete asset for playback. */
  readonly open?: AnimationLibraryActionHandler;
  /** Exports the complete asset to a user-selected or downloaded file. */
  readonly export?: AnimationLibraryActionHandler;
  /** Starts a draft or retries an interrupted render. */
  readonly retry?: AnimationLibraryActionHandler;
  /** Permanently deletes the manifest and any stored video body. */
  readonly delete?: AnimationLibraryActionHandler;
}

export interface AnimationLibraryActionContext {
  readonly action: AnimationLibraryAction;
  readonly assetId: string;
  readonly manifest: AnimationAssetManifest;
}

export interface AnimationLibraryOptions {
  readonly assets?: readonly AnimationAssetManifest[];
  readonly actions: AnimationLibraryActions;
  readonly document?: Document;
  readonly title?: string;
  readonly formatDateTime?: (milliseconds: number) => string;
  readonly onActionError?: (
    error: unknown,
    context: AnimationLibraryActionContext,
  ) => void;
}

export interface AnimationLibraryComponent {
  readonly element: HTMLElement;
  setAssets(assets: readonly AnimationAssetManifest[]): void;
  destroy(): void;
}

const QUALITY_DETAIL_LIMIT = 20;
const reasonLabels: Readonly<Record<UnderConvergedFrameReason, string>> = {
  'time-budget': 'time budget reached',
  'precision-limit': 'precision limit reached',
  'provider-unavailable': 'render provider unavailable',
  cancelled: 'render cancelled',
  other: 'other convergence issue',
};

let nextLibraryId = 1;

/**
 * Creates a repository-agnostic animation library. The caller owns loading and
 * refreshing manifest data; this view only invokes the supplied asset-ID actions.
 */
export function createAnimationLibrary(
  options: AnimationLibraryOptions,
): AnimationLibraryComponent {
  const ownerDocument = options.document ?? defaultDocument();
  const instanceId = nextLibraryId++;
  const root = createElement(ownerDocument, 'section', 'animation-library');
  const heading = createElement(
    ownerDocument,
    'h3',
    'animation-library__title',
    options.title ?? 'Animation library',
  );
  const list = createElement(ownerDocument, 'div', 'animation-library__list');
  const announcement = createElement(ownerDocument, 'p', 'animation-library__announcement');
  const headingId = `animation-library-${instanceId}-title`;

  heading.id = headingId;
  root.setAttribute('aria-labelledby', headingId);
  announcement.setAttribute('role', 'status');
  announcement.setAttribute('aria-live', 'polite');
  announcement.setAttribute('aria-atomic', 'true');
  list.setAttribute('role', 'list');
  root.append(heading, list, announcement);

  let assets = [...(options.assets ?? [])];
  let destroyed = false;
  const pending = new Map<string, AnimationLibraryAction>();
  const cards = new Map<string, HTMLElement>();
  const actionButtons = new Map<string, HTMLButtonElement[]>();

  const render = (): void => {
    cards.clear();
    actionButtons.clear();
    list.replaceChildren();

    if (assets.length === 0) {
      const empty = createElement(
        ownerDocument,
        'p',
        'animation-library__empty',
        'No saved animations yet.',
      );
      empty.setAttribute('role', 'note');
      list.append(empty);
      return;
    }

    assets.forEach((manifest, index) => {
      const cardId = `animation-library-${instanceId}-asset-${index + 1}`;
      const card = createAssetCard(ownerDocument, manifest, cardId, options.formatDateTime);
      const buttons = createActionButtons(ownerDocument, manifest, options.actions, (action) => {
        void runAction(action, manifest);
      });
      if (buttons.length > 0) {
        const actions = createElement(ownerDocument, 'div', 'animation-library-card__actions');
        buttons.forEach((button) => actions.append(button));
        card.append(actions);
      }
      list.append(card);
      cards.set(manifest.id, card);
      actionButtons.set(manifest.id, buttons);
      syncPendingState(manifest.id);
    });
  };

  const syncPendingState = (assetId: string): void => {
    const activeAction = pending.get(assetId);
    const card = cards.get(assetId);
    if (card !== undefined) {
      if (activeAction === undefined) {
        card.removeAttribute('aria-busy');
      } else {
        card.setAttribute('aria-busy', 'true');
      }
    }
    for (const button of actionButtons.get(assetId) ?? []) {
      const isActive = button.getAttribute('data-animation-action') === activeAction;
      button.disabled = activeAction !== undefined;
      if (isActive) {
        button.setAttribute('aria-busy', 'true');
      } else {
        button.removeAttribute('aria-busy');
      }
    }
  };

  const runAction = async (
    action: AnimationLibraryAction,
    manifest: AnimationAssetManifest,
  ): Promise<void> => {
    if (destroyed || pending.has(manifest.id)) {
      return;
    }
    const handler = options.actions[action];
    if (handler === undefined) {
      return;
    }

    pending.set(manifest.id, action);
    syncPendingState(manifest.id);
    announcement.textContent = pendingMessage(action, manifest.title);
    const context: AnimationLibraryActionContext = {
      action,
      assetId: manifest.id,
      manifest,
    };

    try {
      await handler(manifest.id, manifest);
      if (!destroyed) {
        announcement.textContent = completedMessage(action, manifest.title);
      }
    } catch (error) {
      if (!destroyed) {
        announcement.textContent = failedMessage(action, manifest.title, error);
      }
      try {
        options.onActionError?.(error, context);
      } catch {
        // An error reporter must not turn a handled UI action into an unhandled rejection.
      }
    } finally {
      pending.delete(manifest.id);
      if (!destroyed) {
        syncPendingState(manifest.id);
      }
    }
  };

  render();

  return {
    element: root,
    setAssets(nextAssets): void {
      if (destroyed) {
        return;
      }
      assets = [...nextAssets];
      render();
    },
    destroy(): void {
      destroyed = true;
      pending.clear();
      cards.clear();
      actionButtons.clear();
      root.replaceChildren();
    },
  };
}

function createAssetCard(
  ownerDocument: Document,
  manifest: AnimationAssetManifest,
  idPrefix: string,
  formatDateTime: AnimationLibraryOptions['formatDateTime'],
): HTMLElement {
  const card = createElement(ownerDocument, 'article', 'animation-library-card');
  const title = createElement(ownerDocument, 'h4', 'animation-library-card__title', manifest.title);
  const status = createElement(
    ownerDocument,
    'p',
    `animation-library-card__status animation-library-card__status--${manifest.state}`,
    statusDescription(manifest),
  );
  const titleId = `${idPrefix}-title`;
  const statusId = `${idPrefix}-status`;
  const qualityId = `${idPrefix}-quality`;

  title.id = titleId;
  status.id = statusId;
  status.setAttribute('role', 'status');
  card.setAttribute('role', 'listitem');
  card.setAttribute('data-animation-asset-id', manifest.id);
  card.setAttribute('data-animation-state', manifest.state);
  card.setAttribute(
    'data-under-converged-count',
    String(manifest.checkpoint.underConvergedFrames.length),
  );
  card.setAttribute('aria-labelledby', titleId);
  card.setAttribute('aria-describedby', `${statusId} ${qualityId}`);

  const metadata = createElement(ownerDocument, 'dl', 'animation-library-card__metadata');
  appendMetadata(ownerDocument, metadata, 'Progress', progressDescription(manifest));
  appendMetadata(ownerDocument, metadata, 'Output', outputDescription(manifest));

  const updated = createElement(
    ownerDocument,
    'time',
    'animation-library-card__updated',
    (formatDateTime ?? defaultDateTime)(manifest.updatedAtMilliseconds),
  );
  updated.setAttribute('datetime', new Date(manifest.updatedAtMilliseconds).toISOString());
  appendMetadata(ownerDocument, metadata, 'Updated', updated);

  const quality = createElement(
    ownerDocument,
    'span',
    'animation-library-card__quality',
    qualityDescription(manifest.checkpoint.underConvergedFrames),
  );
  quality.id = qualityId;
  appendMetadata(ownerDocument, metadata, 'Frame quality', quality);

  const progress = createElement(
    ownerDocument,
    'progress',
    'animation-library-card__progress',
  ) as HTMLProgressElement;
  progress.max = manifest.totalFrames;
  progress.value = Math.min(manifest.checkpoint.completedFrames, manifest.totalFrames);
  progress.setAttribute('aria-label', `${manifest.title} render progress`);
  progress.setAttribute('aria-valuetext', progressDescription(manifest));

  card.append(title, status, progress, metadata);
  const qualityDetails = createQualityDetails(
    ownerDocument,
    manifest.checkpoint.underConvergedFrames,
  );
  if (qualityDetails !== null) {
    card.append(qualityDetails);
  }
  return card;
}

function createActionButtons(
  ownerDocument: Document,
  manifest: AnimationAssetManifest,
  availableActions: AnimationLibraryActions,
  invoke: (action: AnimationLibraryAction) => void,
): HTMLButtonElement[] {
  const buttons: HTMLButtonElement[] = [];
  if (manifest.state === 'complete') {
    if (availableActions.open !== undefined) {
      buttons.push(actionButton(ownerDocument, manifest, 'open', 'Play', 'Play or open', invoke));
    }
    if (availableActions.export !== undefined) {
      buttons.push(actionButton(ownerDocument, manifest, 'export', 'Export', 'Export', invoke));
    }
  } else if (manifest.state === 'draft' || manifest.state === 'interrupted') {
    if (availableActions.retry !== undefined) {
      const visibleLabel = manifest.state === 'draft' ? 'Render' : 'Restart';
      const accessibleLabel = manifest.state === 'draft'
        ? 'Start rendering'
        : 'Restart the saved deterministic camera path';
      buttons.push(actionButton(
        ownerDocument,
        manifest,
        'retry',
        visibleLabel,
        accessibleLabel,
        invoke,
      ));
    }
  }
  if (availableActions.delete !== undefined) {
    buttons.push(actionButton(ownerDocument, manifest, 'delete', 'Delete', 'Delete', invoke));
  }
  return buttons;
}

function actionButton(
  ownerDocument: Document,
  manifest: AnimationAssetManifest,
  action: AnimationLibraryAction,
  text: string,
  accessibleVerb: string,
  invoke: (action: AnimationLibraryAction) => void,
): HTMLButtonElement {
  const button = createElement(
    ownerDocument,
    'button',
    `button animation-library-card__action animation-library-card__action--${action}`,
    text,
  ) as HTMLButtonElement;
  button.type = 'button';
  button.setAttribute('data-animation-action', action);
  button.setAttribute('aria-label', `${accessibleVerb} ${manifest.title}`);
  button.addEventListener('click', () => invoke(action));
  return button;
}

function createQualityDetails(
  ownerDocument: Document,
  frames: readonly UnderConvergedFrameMetadata[],
): HTMLDetailsElement | null {
  if (frames.length === 0) {
    return null;
  }
  const details = createElement(ownerDocument, 'details', 'animation-library-card__quality-details');
  const summary = createElement(
    ownerDocument,
    'summary',
    undefined,
    `${frames.length} under-converged ${plural(frames.length, 'frame', 'frames')}`,
  );
  const list = createElement(ownerDocument, 'ul', 'animation-library-card__quality-list');

  frames.slice(0, QUALITY_DETAIL_LIMIT).forEach((frame) => {
    list.append(createElement(
      ownerDocument,
      'li',
      'animation-library-card__quality-item',
      frameQualityDescription(frame),
    ));
  });
  if (frames.length > QUALITY_DETAIL_LIMIT) {
    list.append(createElement(
      ownerDocument,
      'li',
      'animation-library-card__quality-item animation-library-card__quality-item--remaining',
      `${frames.length - QUALITY_DETAIL_LIMIT} additional ${plural(
        frames.length - QUALITY_DETAIL_LIMIT,
        'frame',
        'frames',
      )} recorded in the manifest.`,
    ));
  }
  details.append(summary, list);
  return details;
}

function appendMetadata(
  ownerDocument: Document,
  list: HTMLDListElement,
  label: string,
  value: string | HTMLElement,
): void {
  const term = createElement(ownerDocument, 'dt', undefined, label);
  const description = createElement(ownerDocument, 'dd');
  if (typeof value === 'string') {
    description.textContent = value;
  } else {
    description.append(value);
  }
  list.append(term, description);
}

function statusDescription(manifest: AnimationAssetManifest): string {
  switch (manifest.state) {
    case 'complete':
      return 'Complete. Ready to play or export.';
    case 'interrupted':
      return `Interrupted. ${manifest.interruption?.reason ?? 'Rendering stopped before completion.'}`;
    case 'draft':
      return 'Draft. Ready to render.';
    case 'rendering':
      return 'Rendering. Frame production is in progress.';
  }
}

function progressDescription(manifest: AnimationAssetManifest): string {
  const completedFrames = Math.min(manifest.checkpoint.completedFrames, manifest.totalFrames);
  const percent = manifest.totalFrames === 0
    ? 0
    : Math.round((completedFrames / manifest.totalFrames) * 100);
  return `${completedFrames} of ${manifest.totalFrames} frames (${percent}%)`;
}

function outputDescription(manifest: AnimationAssetManifest): string {
  const base = `${manifest.width} × ${manifest.height} at ${manifest.frameRate} fps`;
  if (manifest.video === null) {
    return base;
  }
  return `${base}, ${formatDuration(manifest.video.durationSeconds)}, ${manifest.video.codec.toUpperCase()}`;
}

function qualityDescription(frames: readonly UnderConvergedFrameMetadata[]): string {
  if (frames.length === 0) {
    return 'No under-converged frames recorded.';
  }
  const reasons = new Map<UnderConvergedFrameReason, number>();
  frames.forEach((frame) => reasons.set(frame.reason, (reasons.get(frame.reason) ?? 0) + 1));
  const reasonSummary = [...reasons]
    .map(([reason, count]) => `${count} ${reasonLabels[reason]}`)
    .join(', ');
  return `${frames.length} under-converged ${plural(frames.length, 'frame', 'frames')}: ${reasonSummary}.`;
}

function frameQualityDescription(frame: UnderConvergedFrameMetadata): string {
  const parts = [
    `Frame ${frame.frameIndex + 1}`,
    `${frame.achievedSamples} of ${frame.targetSamples} target samples`,
    reasonLabels[frame.reason],
  ];
  if (frame.variance !== undefined) {
    parts.push(`variance ${frame.variance}`);
  }
  if (frame.note !== undefined && frame.note.trim().length > 0) {
    parts.push(frame.note.trim());
  }
  return `${parts.join('; ')}.`;
}

function formatDuration(seconds: number): string {
  const rounded = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(rounded / 60);
  const remainingSeconds = rounded % 60;
  return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
}

function defaultDateTime(milliseconds: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(milliseconds);
}

function pendingMessage(action: AnimationLibraryAction, title: string): string {
  return `${actionVerb(action)} ${title}…`;
}

function completedMessage(action: AnimationLibraryAction, title: string): string {
  switch (action) {
    case 'open':
      return `Opened ${title}.`;
    case 'export':
      return `Exported ${title}.`;
    case 'retry':
      return `Started rendering ${title}.`;
    case 'delete':
      return `Deleted ${title}.`;
  }
}

function failedMessage(action: AnimationLibraryAction, title: string, error: unknown): string {
  const reason = error instanceof Error && error.message.length > 0
    ? ` ${error.message}`
    : '';
  return `Could not ${actionInfinitive(action)} ${title}.${reason}`;
}

function actionVerb(action: AnimationLibraryAction): string {
  switch (action) {
    case 'open':
      return 'Opening';
    case 'export':
      return 'Exporting';
    case 'retry':
      return 'Starting';
    case 'delete':
      return 'Deleting';
  }
}

function actionInfinitive(action: AnimationLibraryAction): string {
  switch (action) {
    case 'open':
      return 'open';
    case 'export':
      return 'export';
    case 'retry':
      return 'start rendering';
    case 'delete':
      return 'delete';
  }
}

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm;
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  ownerDocument: Document,
  tagName: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = ownerDocument.createElement(tagName);
  if (className !== undefined) {
    element.className = className;
  }
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

function defaultDocument(): Document {
  if (typeof document === 'undefined') {
    throw new Error('AnimationLibrary requires a DOM Document.');
  }
  return document;
}

export function animationLibraryStateLabel(state: AnimationAssetState): string {
  switch (state) {
    case 'complete':
      return 'Complete';
    case 'interrupted':
      return 'Interrupted';
    case 'draft':
      return 'Draft';
    case 'rendering':
      return 'Rendering';
  }
}
