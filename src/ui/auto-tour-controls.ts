import type { AnimationProductionProgress, AnimationProductionStage } from '../animation/production';
import {
  AUTO_TOUR_DEFAULT_SECONDS_PER_OCTAVE,
  AUTO_TOUR_MIN_DURATION_SECONDS,
  type NormalizedFeatureBox,
} from '../animation/tour-planner';
import type { BinaryScale } from '../camera/exact';
import {
  OFFLINE_QUALITY_PRESETS,
  OFFLINE_RESOLUTIONS,
  type OfflineQualityId,
  type OfflineResolutionId,
  type OfflineResolutionPreset,
} from '../offline/presets';

export const AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS = 4;
export const AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS = 120;
export const AUTO_TOUR_CONTROLS_DEFAULT_DEPTH_INCREMENT = 32;
/** Leaves 64+ guard bits below the fixed-point provider's 4096-bit ceiling. */
export const AUTO_TOUR_CONTROLS_MAX_DEPTH_N = 4_000;

export type AutoTourDurationMode = 'automatic' | 'override';

export interface AutoTourControlsInitialValues {
  /** Positive `N` addresses the exact binary scale `2^-N`. */
  readonly finalDepthN?: number;
  readonly seed?: string;
  readonly featureBias?: NormalizedFeatureBox;
  readonly resolution?: OfflineResolutionId;
  readonly quality?: OfflineQualityId;
  /** Supplying a duration opts into the manual override initially. */
  readonly durationSeconds?: number;
}

export interface AutoTourStartRequest {
  readonly finalDepthN: number;
  readonly finalDepth: BinaryScale;
  readonly seed: string;
  readonly durationMode: AutoTourDurationMode;
  readonly durationSeconds: number;
  readonly resolution: OfflineResolutionId;
  readonly quality: OfflineQualityId;
  readonly featureBias?: NormalizedFeatureBox;
}

export interface AutoTourFeatureBiasSelectionRequest {
  /** The viewport selector must keep the drag rectangle at this display aspect. */
  readonly aspectRatio: number;
  readonly resolution: OfflineResolutionPreset;
  readonly currentBox?: NormalizedFeatureBox;
}

export interface AutoTourControlsCallbacks {
  readonly onStart?: (request: AutoTourStartRequest) => void | PromiseLike<void>;
  readonly onCancel?: () => void | PromiseLike<void>;
  /** Resolve `null` when selection is cancelled without changing the current bias. */
  readonly onRequestFeatureBias?: (
    request: AutoTourFeatureBiasSelectionRequest,
  ) => NormalizedFeatureBox | null | PromiseLike<NormalizedFeatureBox | null>;
  readonly onFeatureBiasChange?: (box: NormalizedFeatureBox | null) => void;
}

export interface CreateAutoTourControlsOptions {
  /** Allows creation in an iframe, shadow-hosted document, or a DOM test double. */
  readonly document?: Document;
  readonly callbacks?: AutoTourControlsCallbacks;
  readonly initial?: AutoTourControlsInitialValues;
  /** Current absolute binary depth. It becomes the minimum selectable final `N`. */
  readonly startDepthN?: number;
  /** Override this when duration depends on more than the start and final depths. */
  readonly computeDurationSeconds?: (finalDepthN: number, startDepthN: number) => number;
}

export interface AutoTourControls {
  readonly element: HTMLElement;
  getRequest(): AutoTourStartRequest;
  setStartDepthN(startDepthN: number): void;
  setMaximumDepthN(maximumDepthN: number): void;
  setDisabled(disabled: boolean): void;
  setFeatureBias(box: NormalizedFeatureBox | null): void;
  setProductionProgress(progress: AnimationProductionProgress | null): void;
  destroy(): void;
}

export class AutoTourControlsValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AutoTourControlsValidationError';
  }
}

export function validateAutoTourStartRequest(value: unknown): AutoTourStartRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AutoTourControlsValidationError('The stored automatic-tour request is invalid.');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.finalDepthN !== 'number') {
    throw new AutoTourControlsValidationError('The stored automatic-tour depth is invalid.');
  }
  const finalDepthN = validateDepthN(record.finalDepthN, 0, 'Final depth');
  const finalDepth = record.finalDepth;
  if (
    finalDepth === null
    || typeof finalDepth !== 'object'
    || Array.isArray(finalDepth)
    || (finalDepth as Record<string, unknown>).octave !== -finalDepthN
    || (finalDepth as Record<string, unknown>).fraction !== 0
  ) {
    throw new AutoTourControlsValidationError(
      'The stored automatic-tour depth does not match its exact binary target.',
    );
  }
  const seed = typeof record.seed === 'string' ? record.seed.trim() : '';
  if (seed.length === 0 || seed.length > 128) {
    throw new AutoTourControlsValidationError(
      'The stored automatic-tour seed must contain from 1 to 128 characters.',
    );
  }
  const durationMode = record.durationMode;
  if (durationMode !== 'automatic' && durationMode !== 'override') {
    throw new AutoTourControlsValidationError('The stored automatic-tour duration mode is invalid.');
  }
  if (typeof record.durationSeconds !== 'number') {
    throw new AutoTourControlsValidationError('The stored automatic-tour duration is invalid.');
  }
  const durationSeconds = validateDuration(record.durationSeconds);
  const resolution = record.resolution;
  if (typeof resolution !== 'string') {
    throw new AutoTourControlsValidationError('The stored automatic-tour resolution is invalid.');
  }
  assertResolutionId(resolution);
  const quality = record.quality;
  if (typeof quality !== 'string') {
    throw new AutoTourControlsValidationError('The stored automatic-tour quality is invalid.');
  }
  assertQualityId(quality);
  const rawFeatureBias = record.featureBias;
  let featureBias: NormalizedFeatureBox | undefined;
  if (rawFeatureBias !== undefined) {
    if (
      rawFeatureBias === null
      || typeof rawFeatureBias !== 'object'
      || Array.isArray(rawFeatureBias)
    ) {
      throw new AutoTourControlsValidationError(
        'The stored automatic-tour feature bias is invalid.',
      );
    }
    featureBias = validateFeatureBox(rawFeatureBias as unknown as NormalizedFeatureBox);
  }
  return {
    finalDepthN,
    finalDepth: { octave: -finalDepthN, fraction: 0 },
    seed,
    durationMode,
    durationSeconds,
    resolution,
    quality,
    ...(featureBias === undefined ? {} : { featureBias }),
  };
}

const ACTIVE_PRODUCTION_STAGES: ReadonlySet<AnimationProductionStage> = new Set([
  'planning',
  'previewing-move',
  'settling',
  'building-checkpoint',
  'refining-geometry',
  'accumulating-transport',
  'encoding-frame',
  'persisting',
  'finalizing',
]);

const PRODUCTION_STAGE_LABELS: Readonly<Record<AnimationProductionStage, string>> = {
  idle: 'Ready to produce',
  planning: 'Planning the tour',
  'previewing-move': 'Moving the real-time preview',
  settling: 'Freezing the target pose',
  'building-checkpoint': 'Resolving the deep checkpoint',
  'refining-geometry': 'Refining stationary geometry',
  'accumulating-transport': 'Converging path-traced lighting',
  'encoding-frame': 'Encoding the frame',
  persisting: 'Saving the frame locally',
  finalizing: 'Finalizing the video',
  completed: 'Automatic tour ready',
  cancelled: 'Automatic tour cancelled',
  failed: 'Automatic tour failed',
};

let nextControlsId = 1;

/**
 * Default UI estimate for a tour from one absolute binary depth to another.
 * Production receives the resolved value, so the estimate shown here is the
 * same value submitted unless the user enables the bounded override.
 */
export function computeAutomaticTourDurationSecondsForDepth(
  finalDepthN: number,
  startDepthN = 0,
): number {
  validateDepthN(startDepthN, 0, 'Start depth');
  validateDepthN(finalDepthN, startDepthN, 'Final depth');
  const depthOctaves = finalDepthN - startDepthN;
  return clamp(
    AUTO_TOUR_MIN_DURATION_SECONDS
      + depthOctaves * AUTO_TOUR_DEFAULT_SECONDS_PER_OCTAVE,
    AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS,
    AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS,
  );
}

export function formatAutoTourProductionProgress(
  progress: AnimationProductionProgress | null,
): string {
  if (progress === null) {
    return PRODUCTION_STAGE_LABELS.idle;
  }
  const stage = PRODUCTION_STAGE_LABELS[progress.stage];
  if (progress.totalFrames <= 0) {
    return stage;
  }
  const completed = Math.max(0, Math.min(progress.totalFrames, progress.completedFrames));
  const currentFrame = progress.currentFrameIndex === null
    ? null
    : Math.max(1, Math.min(progress.totalFrames, progress.currentFrameIndex + 1));
  const frame = currentFrame === null
    ? `${completed.toLocaleString()} of ${progress.totalFrames.toLocaleString()} frames`
    : `frame ${currentFrame.toLocaleString()} of ${progress.totalFrames.toLocaleString()}`;
  return `${stage} · ${frame}`;
}

export function createAutoTourControls(
  options: CreateAutoTourControlsOptions = {},
): AutoTourControls {
  const ownerDocument = options.document ?? document;
  const callbacks = options.callbacks ?? {};
  const initial = options.initial ?? {};
  let startDepthN = options.startDepthN ?? 0;
  let maximumDepthN = AUTO_TOUR_CONTROLS_MAX_DEPTH_N;
  validateDepthN(startDepthN, 0, 'Start depth');

  const defaultFinalDepthN = Math.min(
    maximumDepthN,
    startDepthN + AUTO_TOUR_CONTROLS_DEFAULT_DEPTH_INCREMENT,
  );
  const initialFinalDepthN = initial.finalDepthN ?? defaultFinalDepthN;
  validateDepthN(initialFinalDepthN, startDepthN, 'Final depth');
  const computeDuration = options.computeDurationSeconds
    ?? ((finalDepthN: number, currentStartDepthN: number) => computeAutomaticTourDurationSecondsForDepth(
      finalDepthN,
      currentStartDepthN,
    ));

  const instanceId = `auto-tour-${nextControlsId}`;
  nextControlsId += 1;
  const abortController = new AbortController();
  const listenerOptions = { signal: abortController.signal };

  const section = createElement(ownerDocument, 'section', 'animation-studio__group auto-tour-controls');
  const heading = createElement(ownerDocument, 'h4', 'animation-studio__heading', 'Automatic depth tour');
  heading.id = `${instanceId}-heading`;
  section.setAttribute('aria-labelledby', heading.id);
  section.setAttribute('aria-busy', 'false');
  section.append(
    heading,
    createElement(
      ownerDocument,
      'p',
      'control-section__summary',
      'Choose an exact binary depth, then alternate live camera moves with converged stationary frames.',
    ),
  );

  const form = createElement(ownerDocument, 'form', 'auto-tour-controls__form') as HTMLFormElement;
  const setupGrid = createElement(
    ownerDocument,
    'div',
    'animation-studio__grid auto-tour-controls__grid',
  );

  const depthInput = createElement(ownerDocument, 'input') as HTMLInputElement;
  configureNumberInput(depthInput, startDepthN, maximumDepthN, 1);
  depthInput.value = String(initialFinalDepthN);
  const depthHelp = `Exact target scale 2^-N. The 3D bulb uses its local projector limit; Landscape supports N up to ${AUTO_TOUR_CONTROLS_MAX_DEPTH_N.toLocaleString()} with 64+ guard bits.`;
  setupGrid.append(createField(
    ownerDocument,
    `${instanceId}-depth`,
    'Final binary depth (N)',
    depthInput,
    depthHelp,
  ));

  const seedInput = createElement(ownerDocument, 'input') as HTMLInputElement;
  seedInput.type = 'text';
  seedInput.value = String(initial.seed ?? 'mandelbulb-tour');
  seedInput.required = true;
  seedInput.maxLength = 128;
  seedInput.autocomplete = 'off';
  seedInput.spellcheck = false;
  setupGrid.append(createField(
    ownerDocument,
    `${instanceId}-seed`,
    'Deterministic seed',
    seedInput,
    'The same seed and starting pose produce the same feature choices.',
  ));

  const resolutionSelect = createElement(ownerDocument, 'select') as HTMLSelectElement;
  for (const preset of Object.values(OFFLINE_RESOLUTIONS)) {
    resolutionSelect.append(createOption(
      ownerDocument,
      preset.id,
      `${preset.label} · ${preset.width}×${preset.height}`,
    ));
  }
  resolutionSelect.value = initial.resolution ?? '1080p';
  assertResolutionId(resolutionSelect.value);
  setupGrid.append(createField(
    ownerDocument,
    `${instanceId}-resolution`,
    'Resolution',
    resolutionSelect,
  ));

  const qualitySelect = createElement(ownerDocument, 'select') as HTMLSelectElement;
  for (const preset of Object.values(OFFLINE_QUALITY_PRESETS)) {
    qualitySelect.append(createOption(
      ownerDocument,
      preset.id,
      `${preset.label} · ${preset.samplesPerPixel} spp`,
    ));
  }
  qualitySelect.value = initial.quality ?? 'final';
  assertQualityId(qualitySelect.value);
  setupGrid.append(createField(
    ownerDocument,
    `${instanceId}-quality`,
    'Stationary quality',
    qualitySelect,
  ));

  form.append(setupGrid);

  const durationGroup = createElement(
    ownerDocument,
    'fieldset',
    'animation-studio__group auto-tour-controls__duration',
  );
  durationGroup.append(createElement(
    ownerDocument,
    'legend',
    'animation-studio__heading',
    'Tour timing',
  ));
  const durationInput = createElement(ownerDocument, 'input') as HTMLInputElement;
  configureNumberInput(
    durationInput,
    AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS,
    AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS,
    0.5,
  );
  const overrideDuration = createElement(ownerDocument, 'input') as HTMLInputElement;
  overrideDuration.type = 'checkbox';
  overrideDuration.id = `${instanceId}-duration-override`;
  overrideDuration.checked = initial.durationSeconds !== undefined;
  const overrideLabel = createElement(ownerDocument, 'label', 'animation-studio__label');
  overrideLabel.htmlFor = overrideDuration.id;
  overrideLabel.append(overrideDuration, ownerDocument.createTextNode(' Override automatic duration'));
  const durationField = createField(
    ownerDocument,
    `${instanceId}-duration`,
    'Duration (seconds)',
    durationInput,
    `Overrides are limited to ${AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS}–${AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS} seconds.`,
  );
  const durationStatus = createElement(ownerDocument, 'p', 'animation-studio__status');
  durationStatus.id = `${instanceId}-duration-status`;
  durationStatus.setAttribute('aria-live', 'polite');
  overrideDuration.setAttribute('aria-controls', durationInput.id);
  durationGroup.append(overrideLabel, durationField, durationStatus);
  form.append(durationGroup);

  const featureGroup = createElement(
    ownerDocument,
    'fieldset',
    'animation-studio__group auto-tour-controls__feature-bias',
  );
  featureGroup.append(createElement(
    ownerDocument,
    'legend',
    'animation-studio__heading',
    'Optional feature bias',
  ));
  const featureActions = createElement(ownerDocument, 'div', 'animation-studio__actions');
  const selectFeature = createButton(
    ownerDocument,
    'button button--quiet auto-tour-controls__select-feature',
    'Select feature area',
  );
  const clearFeature = createButton(
    ownerDocument,
    'button button--quiet auto-tour-controls__clear-feature',
    'Clear bias',
  );
  featureActions.append(selectFeature, clearFeature);
  const featureStatus = createElement(ownerDocument, 'p', 'animation-studio__status');
  featureStatus.id = `${instanceId}-feature-status`;
  featureStatus.setAttribute('role', 'status');
  featureStatus.setAttribute('aria-live', 'polite');
  selectFeature.setAttribute('aria-describedby', featureStatus.id);
  clearFeature.setAttribute('aria-describedby', featureStatus.id);
  featureGroup.append(featureActions, featureStatus);
  form.append(featureGroup);

  const productionGroup = createElement(
    ownerDocument,
    'section',
    'animation-studio__group auto-tour-controls__production',
  );
  const productionHeading = createElement(
    ownerDocument,
    'h5',
    'animation-studio__heading',
    'Live production',
  );
  productionHeading.id = `${instanceId}-production-heading`;
  productionGroup.setAttribute('aria-labelledby', productionHeading.id);
  const actions = createElement(ownerDocument, 'div', 'animation-studio__actions');
  const start = createButton(
    ownerDocument,
    'button button--primary auto-tour-controls__start',
    'Start automatic tour',
  );
  start.type = 'submit';
  const cancel = createButton(
    ownerDocument,
    'button button--quiet auto-tour-controls__cancel',
    'Cancel',
  );
  actions.append(start, cancel);
  const progressElement = createElement(
    ownerDocument,
    'progress',
    'animation-studio__progress auto-tour-controls__progress',
  ) as HTMLProgressElement;
  progressElement.max = 1;
  progressElement.value = 0;
  progressElement.setAttribute('aria-label', 'Automatic tour production progress');
  const productionStatus = createElement(
    ownerDocument,
    'p',
    'animation-studio__status auto-tour-controls__production-status',
    PRODUCTION_STAGE_LABELS.idle,
  );
  productionStatus.setAttribute('role', 'status');
  productionStatus.setAttribute('aria-live', 'polite');
  productionStatus.setAttribute('aria-atomic', 'true');
  productionGroup.append(productionHeading, actions, progressElement, productionStatus);
  form.append(productionGroup);
  section.append(form);

  let featureBias = initial.featureBias === undefined
    ? null
    : validateFeatureBox(initial.featureBias);
  let progressSnapshot: AnimationProductionProgress | null = null;
  let startPending = false;
  let cancelPending = false;
  let featureSelectionPending = false;
  let featureSelectionError: string | null = null;
  let externallyDisabled = false;
  let destroyed = false;

  function resolvedAutomaticDuration(): number {
    const finalDepthN = readDepthInput(depthInput, startDepthN);
    const computed = computeDuration(finalDepthN, startDepthN);
    if (!Number.isFinite(computed)) {
      throw new AutoTourControlsValidationError('The computed tour duration must be finite.');
    }
    return clamp(
      computed,
      AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS,
      AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS,
    );
  }

  function refreshDuration(): void {
    if (!overrideDuration.checked) {
      durationInput.value = formatDuration(resolvedAutomaticDuration());
    }
    durationInput.disabled = controlsLocked() || !overrideDuration.checked;
    const prefix = overrideDuration.checked ? 'Manual duration' : 'Automatic estimate';
    durationStatus.textContent = `${prefix}: ${formatDuration(readDurationInput(durationInput))} seconds.`;
  }

  function currentResolution(): OfflineResolutionPreset {
    assertResolutionId(resolutionSelect.value);
    return OFFLINE_RESOLUTIONS[resolutionSelect.value];
  }

  function refreshFeatureStatus(): void {
    const resolution = currentResolution();
    const aspect = formatAspectRatio(resolution.width, resolution.height);
    if (featureSelectionPending) {
      featureStatus.textContent = `Drag a fixed ${aspect} box in the viewport; press Escape to cancel.`;
      return;
    }
    if (featureSelectionError !== null) {
      featureStatus.textContent = featureSelectionError;
      return;
    }
    if (featureBias === null) {
      featureStatus.textContent = `No feature bias. Selection uses the fixed ${aspect} output aspect.`;
      return;
    }
    const width = (featureBias.right - featureBias.left) * 100;
    const height = (featureBias.bottom - featureBias.top) * 100;
    featureStatus.textContent = [
      `Feature bias set at ${formatPercent(featureBias.left)}, ${formatPercent(featureBias.top)}`,
      `with ${width.toFixed(1)}% × ${height.toFixed(1)}% coverage`,
      `using fixed ${aspect} output aspect.`,
    ].join(' ');
  }

  function controlsLocked(): boolean {
    return externallyDisabled
      || isActiveProduction(progressSnapshot)
      || startPending
      || cancelPending
      || featureSelectionPending;
  }

  function refreshEnabledState(): void {
    const locked = controlsLocked();
    const busy = isActiveProduction(progressSnapshot)
      || startPending
      || cancelPending
      || featureSelectionPending;
    section.setAttribute('aria-busy', String(busy));
    section.setAttribute('aria-disabled', String(externallyDisabled));
    depthInput.disabled = locked;
    seedInput.disabled = locked;
    resolutionSelect.disabled = locked;
    qualitySelect.disabled = locked;
    overrideDuration.disabled = locked;
    durationInput.disabled = locked || !overrideDuration.checked;
    selectFeature.disabled = locked || callbacks.onRequestFeatureBias === undefined;
    clearFeature.disabled = locked || featureBias === null;
    start.disabled = locked || callbacks.onStart === undefined;
    cancel.disabled = callbacks.onCancel === undefined
      || cancelPending
      || (!isActiveProduction(progressSnapshot) && !startPending);
  }

  function refreshProgress(): void {
    const fraction = progressSnapshot === null
      ? 0
      : Number.isFinite(progressSnapshot.fraction)
        ? clamp(progressSnapshot.fraction, 0, 1)
        : 0;
    progressElement.value = fraction;
    progressElement.setAttribute('aria-valuetext', `${Math.round(fraction * 100)}%`);
    productionStatus.textContent = formatAutoTourProductionProgress(progressSnapshot);
    productionStatus.setAttribute('data-stage', progressSnapshot?.stage ?? 'idle');
  }

  function getRequest(): AutoTourStartRequest {
    const finalDepthN = readDepthInput(depthInput, startDepthN);
    if (finalDepthN > maximumDepthN) {
      throw new AutoTourControlsValidationError(
        `This scene supports automatic depth N up to ${maximumDepthN.toLocaleString()}.`,
      );
    }
    const seed = seedInput.value.trim();
    if (seed.length === 0) {
      throw new AutoTourControlsValidationError('Enter a deterministic tour seed.');
    }
    assertResolutionId(resolutionSelect.value);
    assertQualityId(qualitySelect.value);
    const durationMode: AutoTourDurationMode = overrideDuration.checked
      ? 'override'
      : 'automatic';
    const durationSeconds = durationMode === 'automatic'
      ? resolvedAutomaticDuration()
      : readDurationInput(durationInput);
    return {
      finalDepthN,
      finalDepth: { octave: -finalDepthN, fraction: 0 },
      seed,
      durationMode,
      durationSeconds,
      resolution: resolutionSelect.value,
      quality: qualitySelect.value,
      ...(featureBias === null ? {} : { featureBias: cloneFeatureBox(featureBias) }),
    };
  }

  depthInput.addEventListener('input', () => {
    if (!overrideDuration.checked) {
      try {
        refreshDuration();
      } catch {
        durationStatus.textContent = 'Enter a final depth to compute the duration.';
      }
    }
  }, listenerOptions);

  overrideDuration.addEventListener('change', () => {
    try {
      refreshDuration();
    } catch (error) {
      durationStatus.textContent = errorMessage(error);
    }
    refreshEnabledState();
  }, listenerOptions);

  durationInput.addEventListener('input', () => {
    if (overrideDuration.checked) {
      const value = durationInput.valueAsNumber;
      durationStatus.textContent = Number.isFinite(value)
        ? `Manual duration: ${formatDuration(value)} seconds.`
        : 'Enter a manual duration.';
    }
  }, listenerOptions);

  resolutionSelect.addEventListener('change', () => {
    refreshFeatureStatus();
  }, listenerOptions);

  selectFeature.addEventListener('click', async () => {
    const requestFeatureBias = callbacks.onRequestFeatureBias;
    if (requestFeatureBias === undefined || featureSelectionPending) {
      return;
    }
    featureSelectionError = null;
    featureSelectionPending = true;
    refreshFeatureStatus();
    refreshEnabledState();
    const resolution = currentResolution();
    try {
      const selected = await requestFeatureBias({
        aspectRatio: resolution.width / resolution.height,
        resolution,
        ...(featureBias === null ? {} : { currentBox: cloneFeatureBox(featureBias) }),
      });
      if (destroyed) {
        return;
      }
      if (selected !== null) {
        featureBias = validateFeatureBox(selected);
        callbacks.onFeatureBiasChange?.(cloneFeatureBox(featureBias));
      }
    } catch (error) {
      if (!destroyed) {
        featureSelectionError = `Feature selection failed: ${errorMessage(error)}`;
      }
    } finally {
      if (!destroyed) {
        featureSelectionPending = false;
        refreshFeatureStatus();
        refreshEnabledState();
      }
    }
  }, listenerOptions);

  clearFeature.addEventListener('click', () => {
    featureBias = null;
    featureSelectionError = null;
    callbacks.onFeatureBiasChange?.(null);
    refreshFeatureStatus();
    refreshEnabledState();
  }, listenerOptions);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const startTour = callbacks.onStart;
    if (startTour === undefined || controlsLocked()) {
      return;
    }
    let request: AutoTourStartRequest;
    try {
      request = getRequest();
    } catch (error) {
      productionStatus.textContent = errorMessage(error);
      return;
    }
    startPending = true;
    productionStatus.textContent = 'Starting automatic tour…';
    refreshEnabledState();
    try {
      await startTour(request);
      if (!destroyed && progressSnapshot === null && !cancelPending) {
        productionStatus.textContent = 'Automatic tour request accepted.';
      }
    } catch (error) {
      if (!destroyed) {
        productionStatus.textContent = `Automatic tour could not start: ${errorMessage(error)}`;
      }
    } finally {
      if (!destroyed) {
        startPending = false;
        refreshEnabledState();
      }
    }
  }, listenerOptions);

  cancel.addEventListener('click', async () => {
    const cancelTour = callbacks.onCancel;
    if (cancelTour === undefined || cancelPending) {
      return;
    }
    cancelPending = true;
    productionStatus.textContent = 'Cancelling automatic tour…';
    refreshEnabledState();
    try {
      await cancelTour();
    } catch (error) {
      if (!destroyed) {
        cancelPending = false;
        productionStatus.textContent = `Automatic tour could not be cancelled: ${errorMessage(error)}`;
        refreshEnabledState();
      }
    }
  }, listenerOptions);

  durationInput.value = initial.durationSeconds === undefined
    ? formatDuration(resolvedAutomaticDuration())
    : formatDuration(validateDuration(initial.durationSeconds));
  refreshDuration();
  refreshFeatureStatus();
  refreshProgress();
  refreshEnabledState();

  return {
    element: section,
    getRequest,
    setStartDepthN(nextStartDepthN): void {
      validateDepthN(nextStartDepthN, 0, 'Start depth');
      const resolvedStartDepthN = Math.min(maximumDepthN, nextStartDepthN);
      if (resolvedStartDepthN === startDepthN) {
        return;
      }
      startDepthN = resolvedStartDepthN;
      depthInput.min = String(startDepthN);
      const selectedFinalDepthN = depthInput.valueAsNumber;
      if (!Number.isSafeInteger(selectedFinalDepthN) || selectedFinalDepthN < startDepthN) {
        depthInput.value = String(Math.min(
          maximumDepthN,
          startDepthN + AUTO_TOUR_CONTROLS_DEFAULT_DEPTH_INCREMENT,
        ));
      }
      if (!overrideDuration.checked) {
        refreshDuration();
      }
      refreshEnabledState();
    },
    setMaximumDepthN(nextMaximumDepthN): void {
      if (
        !Number.isSafeInteger(nextMaximumDepthN)
        || nextMaximumDepthN < 0
        || nextMaximumDepthN > AUTO_TOUR_CONTROLS_MAX_DEPTH_N
      ) {
        throw new AutoTourControlsValidationError(
          `Maximum depth N must be an integer from 0 to ${AUTO_TOUR_CONTROLS_MAX_DEPTH_N.toLocaleString()}.`,
        );
      }
      if (nextMaximumDepthN === maximumDepthN) {
        return;
      }
      maximumDepthN = nextMaximumDepthN;
      depthInput.max = String(maximumDepthN);
      if (startDepthN > maximumDepthN) {
        startDepthN = maximumDepthN;
        depthInput.min = String(startDepthN);
      }
      if (depthInput.valueAsNumber > maximumDepthN) {
        depthInput.value = String(maximumDepthN);
      }
      if (!overrideDuration.checked) {
        refreshDuration();
      }
      refreshEnabledState();
    },
    setDisabled(disabled): void {
      externallyDisabled = disabled;
      refreshEnabledState();
    },
    setFeatureBias(box): void {
      featureBias = box === null ? null : validateFeatureBox(box);
      featureSelectionPending = false;
      featureSelectionError = null;
      refreshFeatureStatus();
      refreshEnabledState();
    },
    setProductionProgress(progress): void {
      progressSnapshot = progress;
      if (progress === null || !isActiveProduction(progress)) {
        startPending = false;
        cancelPending = false;
      }
      refreshProgress();
      refreshEnabledState();
    },
    destroy(): void {
      if (!destroyed) {
        destroyed = true;
        abortController.abort();
        section.remove();
      }
    },
  };
}

function isActiveProduction(progress: AnimationProductionProgress | null): boolean {
  return progress !== null && ACTIVE_PRODUCTION_STAGES.has(progress.stage);
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  ownerDocument: Document,
  tagName: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = ownerDocument.createElement(tagName);
  node.className = className;
  node.textContent = text;
  return node;
}

function createButton(ownerDocument: Document, className: string, text: string): HTMLButtonElement {
  const result = createElement(ownerDocument, 'button', className, text);
  result.type = 'button';
  return result;
}

function createOption(
  ownerDocument: Document,
  value: string,
  label: string,
): HTMLOptionElement {
  const result = createElement(ownerDocument, 'option', '', label);
  result.value = value;
  return result;
}

function createField(
  ownerDocument: Document,
  id: string,
  labelText: string,
  control: HTMLInputElement | HTMLSelectElement,
  helpText?: string,
): HTMLElement {
  const field = createElement(ownerDocument, 'div', 'animation-studio__field');
  const label = createElement(ownerDocument, 'label', 'animation-studio__label', labelText);
  label.htmlFor = id;
  control.id = id;
  control.classList.add('animation-studio__input');
  field.append(label, control);
  if (helpText !== undefined) {
    const help = createElement(ownerDocument, 'span', 'animation-studio__field-help', helpText);
    help.id = `${id}-help`;
    control.setAttribute('aria-describedby', help.id);
    field.append(help);
  }
  return field;
}

function configureNumberInput(
  input: HTMLInputElement,
  minimum: number,
  maximum: number,
  step: number,
): void {
  input.type = 'number';
  input.inputMode = 'decimal';
  input.min = String(minimum);
  input.max = String(maximum);
  input.step = String(step);
  input.required = true;
}

function validateDepthN(value: number, minimum: number, label: string): number {
  if (
    !Number.isSafeInteger(value)
    || value < minimum
    || value > AUTO_TOUR_CONTROLS_MAX_DEPTH_N
  ) {
    throw new AutoTourControlsValidationError(
      `${label} N must be an integer from ${minimum.toLocaleString()} to ${AUTO_TOUR_CONTROLS_MAX_DEPTH_N.toLocaleString()}.`,
    );
  }
  return value;
}

function readDepthInput(input: HTMLInputElement, minimum: number): number {
  return validateDepthN(input.valueAsNumber, minimum, 'Final depth');
}

function validateDuration(value: number): number {
  if (
    !Number.isFinite(value)
    || value < AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS
    || value > AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS
  ) {
    throw new AutoTourControlsValidationError(
      `Duration must be between ${AUTO_TOUR_CONTROLS_MIN_DURATION_SECONDS} and ${AUTO_TOUR_CONTROLS_MAX_DURATION_SECONDS} seconds.`,
    );
  }
  return value;
}

function readDurationInput(input: HTMLInputElement): number {
  return validateDuration(input.valueAsNumber);
}

function validateFeatureBox(box: NormalizedFeatureBox): NormalizedFeatureBox {
  const values = [box.left, box.top, box.right, box.bottom];
  if (
    values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
    || box.right <= box.left
    || box.bottom <= box.top
  ) {
    throw new AutoTourControlsValidationError(
      'A feature bias must be a non-empty box inside normalized viewport coordinates.',
    );
  }
  return cloneFeatureBox(box);
}

function cloneFeatureBox(box: NormalizedFeatureBox): NormalizedFeatureBox {
  return {
    left: box.left,
    top: box.top,
    right: box.right,
    bottom: box.bottom,
  };
}

function assertResolutionId(value: string): asserts value is OfflineResolutionId {
  if (!Object.hasOwn(OFFLINE_RESOLUTIONS, value)) {
    throw new AutoTourControlsValidationError(`Unknown offline resolution: ${value}`);
  }
}

function assertQualityId(value: string): asserts value is OfflineQualityId {
  if (!Object.hasOwn(OFFLINE_QUALITY_PRESETS, value)) {
    throw new AutoTourControlsValidationError(`Unknown stationary quality: ${value}`);
  }
}

function formatDuration(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatAspectRatio(width: number, height: number): string {
  const divisor = greatestCommonDivisor(width, height);
  return `${width / divisor}:${height / divisor}`;
}

function greatestCommonDivisor(first: number, second: number): number {
  let left = Math.abs(Math.trunc(first));
  let right = Math.abs(Math.trunc(second));
  while (right !== 0) {
    const remainder = left % right;
    left = right;
    right = remainder;
  }
  return Math.max(1, left);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'An unexpected error occurred.';
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
