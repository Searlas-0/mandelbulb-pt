import { PRESET_LIST } from '../state';
import {
  MANDELBULB_LEGACY_DEPTH_FLOOR,
  MAX_PROCEDURAL_SHOT_DURATION_SECONDS,
  type AnimationAssetManifest,
  type AnimationProductionProgress,
  type NormalizedFeatureBox,
} from '../animation';
import {
  DEFAULT_CAMERA_KEY_BINDINGS,
  getCameraPose,
  wrapDegrees,
  type CameraBindingAction,
} from '../camera';
import {
  OFFLINE_QUALITY_PRESETS,
  OFFLINE_RESOLUTIONS,
} from '../offline';
import type { OfflineQualityId, OfflineResolutionId } from '../offline';
import type {
  ApplicationState,
  PresetDefinition,
  PresetId,
  RenderSettings,
  SceneKind,
  SceneState,
  Telemetry,
} from '../state';
import {
  ADVANCED_CONTROLS,
  CONTROL_SECTIONS,
  controlRange,
} from './controls';
import type { NumericControlDefinition } from './controls';
import { createAnimationLibrary } from './animation-library';
import {
  AUTO_TOUR_CONTROLS_MAX_DEPTH_N,
  createAutoTourControls,
} from './auto-tour-controls';
import type {
  AnimationProgress,
  AnimationRecordingState,
  AnimationStudioRenderRequest,
  AnimationVideoSource,
  CreateExhibitUIOptions,
  ExhibitOverlay,
  ExhibitUI,
  PrecisionFrontierDisplay,
  ProceduralShotKind,
} from './types';

interface NumericBinding {
  definition: NumericControlDefinition;
  input: HTMLInputElement;
  output: HTMLOutputElement;
}

interface PreferenceRange {
  container: HTMLElement;
  input: HTMLInputElement;
  output: HTMLOutputElement;
}

interface TelemetryElements {
  mode: HTMLElement;
  geometry: HTMLElement;
  precision: HTMLElement;
  frame: HTMLElement;
  resolution: HTMLElement;
  epsilon: HTMLElement;
  pixelFootprint: HTMLElement;
  magnification: HTMLElement;
  samples: HTMLElement;
  scene: HTMLElement;
  scale: HTMLElement;
  pathHigh: HTMLElement;
}

interface AnimationStudioElements {
  container: HTMLDetailsElement;
  record: HTMLButtonElement;
  stop: HTMLButtonElement;
  recordingStatus: HTMLElement;
  speed: HTMLInputElement;
  speedValue: HTMLOutputElement;
  source: HTMLSelectElement;
  recordedOption: HTMLOptionElement;
  proceduralFields: HTMLElement;
  shot: HTMLSelectElement;
  duration: HTMLInputElement;
  amount: HTMLInputElement;
  amountLabel: HTMLLabelElement;
  amountHelp: HTMLElement;
  resolution: HTMLSelectElement;
  quality: HTMLSelectElement;
  render: HTMLButtonElement;
  cancel: HTMLButtonElement;
  progress: HTMLProgressElement;
  progressStatus: HTMLElement;
  videoRegion: HTMLElement;
  video: HTMLVideoElement;
  download: HTMLAnchorElement;
}

interface OverlayElements {
  container: HTMLElement;
  eyebrow: HTMLElement;
  title: HTMLElement;
  message: HTMLElement;
  detail: HTMLElement;
  progress: HTMLElement;
  action: HTMLButtonElement;
}

function precisionActionLabel(sceneKind: SceneKind): string {
  return sceneKind === 'mandelbulb' ? 'Deep precision' : 'Reference perturbation';
}

function element<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const result = document.createElement(tagName);
  if (className) {
    result.className = className;
  }
  if (text !== undefined) {
    result.textContent = text;
  }
  return result;
}

function button(className: string, text: string): HTMLButtonElement {
  const result = element('button', className, text);
  result.type = 'button';
  return result;
}

function option(value: string, text: string): HTMLOptionElement {
  const result = element('option', undefined, text);
  result.value = value;
  return result;
}

function setText(target: HTMLElement, value: string): void {
  if (target.textContent !== value) {
    target.textContent = value;
  }
}

function formatKeyCode(code: string): string {
  return code
    .replace(/^Key/, '')
    .replace(/^Digit/, '')
    .replace('Arrow', 'Arrow ')
    .replace('Control', 'Ctrl ')
    .replace('Shift', 'Shift ');
}

function addLabeledValue(
  list: HTMLDListElement,
  label: string,
  valueClass: string,
  optional = false,
): HTMLElement {
  const optionalClass = optional ? ' telemetry__optional' : '';
  list.append(element('dt', `telemetry__label${optionalClass}`, label));
  const value = element('dd', `telemetry__value ${valueClass}${optionalClass}`, '\u2014');
  list.append(value);
  return value;
}

function createNumericControl(
  definition: NumericControlDefinition,
  bindings: NumericBinding[],
): HTMLElement {
  const range = controlRange(definition);
  const id = `setting-${definition.key}`;
  const helpId = `${id}-help`;
  const row = element('div', 'control');
  row.dataset.setting = definition.key;

  const heading = element('div', 'control__heading');
  const label = element('label', 'control__label', definition.label);
  label.htmlFor = id;
  const output = element('output', 'control__value') as HTMLOutputElement;
  output.htmlFor.add(id);
  heading.append(label, output);

  const input = element('input', 'control__range') as HTMLInputElement;
  input.id = id;
  input.type = 'range';
  input.min = String(range.min);
  input.max = String(range.max);
  input.step = String(definition.step);
  input.dataset.setting = definition.key;
  input.setAttribute('aria-describedby', helpId);
  if (definition.key === 'hitEpsilon' || definition.key === 'marchSafety') {
    // In the Performance tab, every range reads performance → fidelity from
    // left to right even when the mathematical parameter decreases.
    input.dir = 'rtl';
    input.dataset.fidelityDirection = 'inverse';
  }

  const help = element('p', 'control__help', definition.help);
  help.id = helpId;

  row.append(heading, input, help);
  bindings.push({ definition, input, output });
  return row;
}

function createPreferenceRange(options: {
  id: string;
  label: string;
  help: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format: (value: number) => string;
}): PreferenceRange {
  const container = element('div', 'control');
  const heading = element('div', 'control__heading');
  const label = element('label', 'control__label', options.label);
  label.htmlFor = options.id;
  const output = element(
    'output',
    'control__value',
    options.format(options.value),
  ) as HTMLOutputElement;
  output.htmlFor.add(options.id);
  heading.append(label, output);

  const input = element('input', 'control__range') as HTMLInputElement;
  input.id = options.id;
  input.type = 'range';
  input.min = String(options.min);
  input.max = String(options.max);
  input.step = String(options.step);
  input.value = String(options.value);
  container.append(heading, input, element('p', 'control__help', options.help));
  return { container, input, output };
}

function createPaletteControls(colorInputs: HTMLInputElement[]): HTMLElement {
  const group = element('div', 'palette-control');
  const heading = element('div', 'control__heading');
  heading.append(
    element('span', 'control__label', 'Orbit palette'),
    element('span', 'control__value', '3 stops'),
  );

  const inputs = element('div', 'palette-control__inputs');
  const names = ['Base mineral', 'Orbit vein', 'Accent mineral'] as const;
  names.forEach((name, index) => {
    const id = `setting-palette-${index}`;
    const wrapper = element('label', 'palette-control__stop');
    wrapper.htmlFor = id;
    const input = element('input', 'palette-control__input') as HTMLInputElement;
    input.id = id;
    input.type = 'color';
    input.dataset.paletteIndex = String(index);
    input.setAttribute('aria-label', `${name} palette colour`);
    wrapper.append(input, element('span', 'palette-control__name', name));
    inputs.append(wrapper);
    colorInputs.push(input);
  });

  group.append(
    heading,
    inputs,
    element('p', 'control__help', 'Colours are blended using the orbit trap recorded during iteration.'),
  );
  return group;
}

function createPresetCard(preset: PresetDefinition): HTMLButtonElement {
  const card = button('preset-card', '');
  card.dataset.preset = preset.id;
  card.setAttribute('aria-pressed', 'false');
  card.setAttribute('aria-label', `${preset.name} preset: ${preset.description}`);

  const header = element('span', 'preset-card__header');
  header.append(
    element('strong', 'preset-card__name', preset.name),
    element('span', 'preset-card__math', `n = ${preset.settings.power}`),
  );

  const description = element('span', 'preset-card__description', preset.description);
  const footer = element('span', 'preset-card__footer');
  const swatches = element('span', 'preset-card__swatches');
  preset.settings.palette.forEach((color) => {
    const swatch = element('span', 'preset-card__swatch');
    swatch.style.backgroundColor = color;
    swatches.append(swatch);
  });
  footer.append(
    swatches,
    element('span', 'preset-card__meta', `${preset.settings.maxBounces} bounce${preset.settings.maxBounces === 1 ? '' : 's'}`),
  );
  card.append(header, description, footer);
  return card;
}

function createSection(
  title: string,
  summary: string,
  id: string,
  controls: readonly NumericControlDefinition[],
  bindings: NumericBinding[],
  colorInputs: HTMLInputElement[],
  includesPalette = false,
): HTMLFieldSetElement {
  const fieldset = element('fieldset', 'control-section') as HTMLFieldSetElement;
  fieldset.dataset.section = id;
  const legend = element('legend', 'control-section__legend', title);
  const description = element('p', 'control-section__summary', summary);
  fieldset.append(legend, description);

  controls.forEach((control) => fieldset.append(createNumericControl(control, bindings)));
  if (includesPalette) {
    fieldset.append(createPaletteControls(colorInputs));
  }

  return fieldset;
}

function createCameraHelp(): HTMLDetailsElement {
  const details = element('details', 'camera-help') as HTMLDetailsElement;
  details.append(element('summary', 'camera-help__summary', 'Camera controls'));
  const list = element('dl', 'camera-help__grid');
  const entries: readonly [string, string, boolean?][] = [
    ['Pointer lock', 'Click viewport'],
    ['Look', 'Mouse'],
    ['Dolly', 'Wheel · LT / RT'],
    ['Base speed', 'Shift + wheel'],
    ['Steady dolly', 'Ctrl + wheel'],
    ['Frame target', 'Hold right + left-drag'],
    ['Move', 'W A S D'],
    ['Down / up', 'Q / E · LB / RB'],
    ['Freeze', 'F · gamepad A'],
    ['Reset view', 'R'],
    ['Deep precision', 'Default G at frontier', true],
  ];
  entries.forEach(([term, description, precisionAction]) => {
    const termElement = element('dt', 'camera-help__term', term);
    if (precisionAction) {
      termElement.dataset.precisionActionLabel = 'true';
    }
    list.append(
      termElement,
      element('dd', 'camera-help__description', description),
    );
  });
  details.append(list);
  return details;
}

function createStudioField(
  id: string,
  labelText: string,
  control: HTMLInputElement | HTMLSelectElement,
): HTMLElement {
  const field = element('div', 'animation-studio__field');
  const label = element('label', 'animation-studio__label', labelText);
  label.htmlFor = id;
  control.id = id;
  control.classList.add('animation-studio__input');
  field.append(label, control);
  return field;
}

function createAnimationStudio(): AnimationStudioElements {
  const container = element('details', 'animation-studio') as HTMLDetailsElement;
  container.append(element('summary', 'animation-studio__summary', 'Animation studio'));

  const body = element('div', 'animation-studio__body');
  body.append(
    element(
      'p',
      'control-section__summary',
      'Record a camera move or generate a smooth shot, then render a fixed-quality WebM.',
    ),
  );

  const recording = element('section', 'animation-studio__group');
  recording.append(element('h4', 'animation-studio__heading', 'Camera path'));
  const recordingActions = element('div', 'animation-studio__actions');
  const record = button('button button--quiet animation-studio__record', 'Record');
  const stop = button('button button--quiet animation-studio__stop', 'Stop');
  const recordingStatus = element(
    'span',
    'animation-studio__status animation-studio__recording-status',
    'No recorded path',
  );
  recordingStatus.setAttribute('role', 'status');
  recordingActions.append(record, stop);
  const speed = element('input') as HTMLInputElement;
  speed.type = 'range';
  speed.min = '0.25';
  speed.max = '2';
  speed.step = '0.05';
  speed.value = '1';
  speed.id = 'cinematic-master-speed';
  const speedValue = element('output', 'control__value', '1.00×') as HTMLOutputElement;
  speedValue.htmlFor.add(speed.id);
  const speedHeading = element('div', 'control__heading');
  const speedLabel = element('label', 'control__label', 'Drone master speed');
  speedLabel.htmlFor = speed.id;
  speedHeading.append(speedLabel, speedValue);
  const speedControl = element('div', 'control');
  speedControl.append(
    speedHeading,
    speed,
    element('p', 'control__help', 'Scales cinematic translation, rotation, and physical dolly speed together.'),
  );
  recording.append(recordingActions, recordingStatus, speedControl);

  const setup = element('section', 'animation-studio__group');
  setup.append(element('h4', 'animation-studio__heading', 'Shot setup'));
  const setupGrid = element('div', 'animation-studio__grid');

  const source = element('select') as HTMLSelectElement;
  source.append(option('procedural', 'Procedural'), option('recorded', 'Recorded camera'));
  const recordedOption = source.options[1];
  if (!recordedOption) {
    throw new Error('Animation path source option could not be created.');
  }
  recordedOption.disabled = true;

  const shot = element('select') as HTMLSelectElement;
  shot.append(option('zoom', 'Zoom'), option('orbit', 'Orbit'), option('pan', 'Pan'));

  const duration = element('input') as HTMLInputElement;
  duration.type = 'number';
  duration.inputMode = 'decimal';
  duration.min = '0.5';
  duration.max = String(MAX_PROCEDURAL_SHOT_DURATION_SECONDS);
  duration.step = '0.5';
  duration.value = '6';

  const amount = element('input') as HTMLInputElement;
  amount.type = 'number';
  amount.inputMode = 'decimal';
  amount.min = '-8';
  amount.max = '8';
  amount.step = '0.25';
  amount.value = '2';
  amount.id = 'animation-amount';
  amount.classList.add('animation-studio__input');
  const amountField = element('div', 'animation-studio__field');
  const amountLabel = element('label', 'animation-studio__label', 'Zoom amount') as HTMLLabelElement;
  amountLabel.htmlFor = amount.id;
  const amountHelp = element(
    'span',
    'animation-studio__field-help',
    'Positive stops move closer.',
  );
  amountField.append(amountLabel, amount, amountHelp);

  const proceduralFields = element('div', 'animation-studio__procedural');
  proceduralFields.append(
    createStudioField('animation-shot', 'Procedural shot', shot),
    createStudioField('animation-duration', 'Duration (seconds)', duration),
    amountField,
  );

  setupGrid.append(
    createStudioField('animation-source', 'Path source', source),
    proceduralFields,
  );
  setup.append(setupGrid);

  const output = element('section', 'animation-studio__group');
  output.append(element('h4', 'animation-studio__heading', 'Offline render'));
  const outputGrid = element('div', 'animation-studio__grid animation-studio__grid--two');

  const resolution = element('select') as HTMLSelectElement;
  Object.values(OFFLINE_RESOLUTIONS).forEach((preset) => {
    resolution.append(option(preset.id, preset.label));
  });
  resolution.value = '1080p';

  const quality = element('select') as HTMLSelectElement;
  Object.values(OFFLINE_QUALITY_PRESETS).forEach((preset) => {
    quality.append(option(preset.id, preset.label));
  });
  quality.value = 'final';

  outputGrid.append(
    createStudioField('animation-resolution', 'Resolution', resolution),
    createStudioField('animation-quality', 'Quality', quality),
  );

  const renderActions = element('div', 'animation-studio__actions');
  const render = button('button button--primary animation-studio__render', 'Render WebM');
  const cancel = button('button button--quiet animation-studio__cancel', 'Cancel');
  renderActions.append(render, cancel);

  const progress = element('progress', 'animation-studio__progress') as HTMLProgressElement;
  progress.max = 1;
  progress.value = 0;
  progress.setAttribute('aria-label', 'Animation render progress');
  const progressStatus = element('p', 'animation-studio__status', 'Ready to render');
  progressStatus.setAttribute('role', 'status');
  progressStatus.setAttribute('aria-live', 'polite');
  output.append(outputGrid, renderActions, progress, progressStatus);

  const videoRegion = element('section', 'animation-studio__video-region');
  videoRegion.hidden = true;
  const video = element('video', 'animation-studio__video') as HTMLVideoElement;
  video.controls = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'metadata';
  const download = element('a', 'button button--quiet animation-studio__download', 'Download WebM') as HTMLAnchorElement;
  download.download = 'mandelbulb-animation.webm';
  videoRegion.append(video, download);

  body.append(recording, setup, output, videoRegion);
  container.append(body);

  return {
    container,
    record,
    stop,
    recordingStatus,
    speed,
    speedValue,
    source,
    recordedOption,
    proceduralFields,
    shot,
    duration,
    amount,
    amountLabel,
    amountHelp,
    resolution,
    quality,
    render,
    cancel,
    progress,
    progressStatus,
    videoRegion,
    video,
    download,
  };
}

function createOverlay(): OverlayElements {
  const container = element('section', 'render-overlay');
  container.hidden = true;
  container.tabIndex = -1;
  container.dataset.kind = 'hidden';
  container.setAttribute('aria-live', 'polite');
  container.setAttribute('aria-atomic', 'true');

  const card = element('div', 'render-overlay__card');
  const mark = element('div', 'render-overlay__mark');
  mark.setAttribute('aria-hidden', 'true');
  const eyebrow = element('p', 'render-overlay__eyebrow', 'WebGPU mathematical exhibit');
  const title = element('h2', 'render-overlay__title');
  const message = element('p', 'render-overlay__message');
  const detail = element('p', 'render-overlay__detail');
  detail.hidden = true;

  const progress = element('div', 'render-overlay__progress');
  progress.setAttribute('aria-hidden', 'true');
  progress.append(element('span', 'render-overlay__progress-bar'));

  const action = button('button button--primary render-overlay__action', 'Try again');
  action.hidden = true;
  card.append(mark, eyebrow, title, message, detail, progress, action);
  container.append(card);
  return { container, eyebrow, title, message, detail, progress, action };
}

function isPresetId(value: string, presets: readonly PresetDefinition[]): value is PresetId {
  return presets.some((preset) => preset.id === value);
}

function formatWorldScale(value: number): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  if (value === 0) {
    return '0';
  }

  const magnitude = Math.abs(value);
  return magnitude < 0.001 || magnitude >= 10_000
    ? value.toExponential(2)
    : value.toPrecision(3);
}

function formatMagnification(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return '—';
  }
  if (value >= 10_000) {
    return `${value.toExponential(2)}×`;
  }
  return `${value.toLocaleString('en-US', { maximumFractionDigits: value < 10 ? 2 : 0 })}×`;
}

function geometryStatusLabel(status: Telemetry['geometryStatus']): string {
  switch (status) {
    case 'preview':
      return 'Preview';
    case 'building':
      return 'Refining';
    case 'full':
      return 'Full detail';
  }
}

function precisionTierLabel(tier: Telemetry['precisionTier']): string {
  switch (tier) {
    case 'f32':
      return 'f32';
    case 'double-single':
      return 'Double-single';
    case 'triple-single':
      return 'Triple-single';
    case 'landscape-reference':
      return 'Reference perturbation';
    case 'limit':
      return 'Precision limit';
    case 'deep-unavailable':
      return 'Deep unavailable';
  }
}

function animationPhase(progress: AnimationProgress): string {
  return 'state' in progress ? progress.state : progress.phase;
}

function animationProgressLabel(progress: AnimationProgress): string {
  const phase = animationPhase(progress);
  const frameDetail = progress.totalFrames > 0
    ? ` · ${progress.completedFrames.toLocaleString()} / ${progress.totalFrames.toLocaleString()} frames`
    : '';

  switch (phase) {
    case 'idle':
      return 'Ready to render';
    case 'probing-codec':
      return 'Checking WebM encoder…';
    case 'rendering':
      return `Rendering${frameDetail}`;
    case 'finalizing':
      return 'Finalizing WebM…';
    case 'completed':
      return 'Animation ready';
    case 'cancelled':
      return 'Render cancelled';
    case 'failed':
      return 'Render failed';
  }

  return 'Preparing animation…';
}

function isActiveAnimationProgress(progress: AnimationProgress | null): boolean {
  if (progress === null) {
    return false;
  }
  const phase = animationPhase(progress);
  return phase === 'probing-codec' || phase === 'rendering' || phase === 'finalizing';
}

function isActiveAutoTourProgress(progress: AnimationProductionProgress | null): boolean {
  if (progress === null) {
    return false;
  }
  switch (progress.stage) {
    case 'idle':
    case 'completed':
    case 'cancelled':
    case 'failed':
      return false;
    default:
      return true;
  }
}

function minimumFinalDepthN(state: ApplicationState): number {
  const log2Scale = state.scene.explorerScale.octave + state.scene.explorerScale.fraction;
  return Math.min(AUTO_TOUR_CONTROLS_MAX_DEPTH_N, Math.max(0, Math.ceil(-log2Scale)));
}

export function createExhibitUI(options: CreateExhibitUIOptions): ExhibitUI {
  const { root, canvas, initialState } = options;
  const presets = options.presets ?? PRESET_LIST;
  const callbacks = options.callbacks ?? {};
  const abortController = new AbortController();
  const listenerOptions = { signal: abortController.signal };
  const numericBindings: NumericBinding[] = [];
  const colorInputs: HTMLInputElement[] = [];
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  let lastPresetId = initialState.activePreset ?? presets[0]?.id ?? 'classic';
  let overlayAction: (() => void | Promise<void>) | undefined;
  let capturePending = false;
  let cameraFrozen = false;
  let recordingState: AnimationRecordingState = { status: 'idle' };
  let animationProgress: AnimationProgress | null = null;
  let autoTourProgress: AnimationProductionProgress | null = null;
  let recordActionPending = false;
  let renderRequestPending = false;
  let autoTourRequestPending = false;
  let ownedAnimationVideoUrl: string | null = null;

  const shell = element('main', 'exhibit');
  shell.dataset.panelOpen = 'false';
  shell.dataset.overlay = 'hidden';
  shell.setAttribute('aria-labelledby', 'exhibit-title');

  const viewport = element('div', 'exhibit__viewport');
  canvas.classList.add('exhibit__canvas');
  if (!canvas.hasAttribute('aria-label')) {
    canvas.setAttribute('aria-label', 'Interactive path-traced Mandelbulb viewport');
  }
  if (canvas.tabIndex < 0) {
    canvas.tabIndex = 0;
  }
  viewport.append(canvas);

  const topbar = element('header', 'topbar');
  const identity = element('div', 'topbar__identity');
  const mark = element('span', 'topbar__mark');
  mark.setAttribute('aria-hidden', 'true');
  const titles = element('div', 'topbar__titles');
  const eyebrow = element('p', 'topbar__eyebrow', 'WebGPU mathematical exhibit');
  const title = element('h1', 'topbar__title', 'Mandelbulb');
  title.id = 'exhibit-title';
  const subtitle = element('p', 'topbar__subtitle', 'Iteration \u2192 distance estimates \u2192 light');
  titles.append(eyebrow, title, subtitle);
  identity.append(mark, titles);

  const topbarActions = element('div', 'topbar__actions');
  const freezeCameraButton = button('button button--quiet topbar__freeze-camera', 'Freeze camera');
  freezeCameraButton.title = 'Freeze camera (F or gamepad A)';
  freezeCameraButton.setAttribute('aria-pressed', 'false');
  freezeCameraButton.disabled = !callbacks.onToggleFreeze;
  const resetCameraButton = button('button button--quiet topbar__reset-camera', 'Reset camera');
  resetCameraButton.title = 'Reset camera (R)';
  resetCameraButton.disabled = !callbacks.onResetCamera;
  const saveButton = button('button button--primary topbar__save', 'Save PNG');
  saveButton.disabled = !callbacks.onSaveImage;
  const panelToggle = button('button button--icon topbar__panel-toggle', 'Controls');
  panelToggle.setAttribute('aria-controls', 'exhibit-control-panel');
  panelToggle.setAttribute('aria-expanded', 'false');
  topbarActions.append(freezeCameraButton, resetCameraButton, saveButton, panelToggle);
  topbar.append(identity, topbarActions);

  const panel = element('aside', 'control-panel');
  panel.id = 'exhibit-control-panel';
  panel.setAttribute('aria-label', 'Mandelbulb controls');
  const panelHeader = element('header', 'control-panel__header');
  const panelTitleGroup = element('div');
  panelTitleGroup.append(
    element('p', 'control-panel__eyebrow', 'Scene laboratory'),
    element('h2', 'control-panel__title', 'Controls'),
  );
  const panelClose = button('button button--icon control-panel__close', 'Close');
  panelClose.setAttribute('aria-label', 'Close controls');
  panelHeader.append(panelTitleGroup, panelClose);

  const panelScroll = element('div', 'control-panel__scroll');
  const presetSection = element('section', 'preset-section');
  presetSection.setAttribute('aria-labelledby', 'preset-heading');
  const presetHeading = element('h3', 'control-panel__section-title', 'Starting points');
  presetHeading.id = 'preset-heading';
  const presetHint = element(
    'p',
    'control-panel__section-summary',
    'Each preset replaces the complete scene and camera state.',
  );
  const presetList = element('div', 'preset-list');
  presetList.setAttribute('role', 'group');
  presetList.setAttribute('aria-label', 'Scene presets');
  presets.forEach((preset) => {
    const card = createPresetCard(preset);
    presetButtons.set(preset.id, card);
    presetList.append(card);
  });
  presetSection.append(presetHeading, presetHint, presetList);

  const sceneSection = element('section', 'scene-mode');
  sceneSection.setAttribute('aria-labelledby', 'scene-mode-heading');
  const sceneHeading = element('h3', 'control-panel__section-title', 'Explorer model');
  sceneHeading.id = 'scene-mode-heading';
  const sceneHint = element(
    'p',
    'control-panel__section-summary',
    'Choose the implicit surface. The wheel always performs a fixed-FOV physical dolly.',
  );
  const sceneGrid = element('div', 'scene-mode__grid');
  const sceneKind = element('select', 'scene-mode__select') as HTMLSelectElement;
  sceneKind.id = 'scene-kind';
  sceneKind.append(
    option('mandelbulb', 'Mandelbulb'),
    option('mandelbrot-landscape', 'Mandelbrot landscape'),
  );
  const sceneKindLabel = element('label', 'scene-mode__field');
  sceneKindLabel.htmlFor = sceneKind.id;
  sceneKindLabel.append(element('span', 'control__label', 'Implicit scene'), sceneKind);
  const lightingMode = element('select', 'scene-mode__select') as HTMLSelectElement;
  lightingMode.id = 'lighting-mode';
  lightingMode.append(
    option('geological-studio', 'Geological studio'),
    option('cave-headlamp', 'Cave headlamp'),
  );
  const lightingLabel = element('label', 'scene-mode__field');
  lightingLabel.htmlFor = lightingMode.id;
  lightingLabel.append(element('span', 'control__label', 'Lighting rig'), lightingMode);
  sceneGrid.append(sceneKindLabel, lightingLabel);
  sceneSection.append(sceneHeading, sceneHint, sceneGrid);

  const settingsSections = new Map<string, HTMLFieldSetElement>();
  CONTROL_SECTIONS.forEach((section) => {
    settingsSections.set(
      section.id,
      createSection(
        section.title,
        section.summary,
        section.id,
        section.controls,
        numericBindings,
        colorInputs,
        section.includesPalette,
      ),
    );
  });

  const advanced = element('details', 'advanced-controls') as HTMLDetailsElement;
  advanced.append(element('summary', 'advanced-controls__summary', 'Advanced ray marching'));
  const advancedBody = element('div', 'advanced-controls__body');
  advancedBody.append(
    element(
      'p',
      'control-section__summary',
      'Numerical tolerances affect both detail and tracing cost. Conservative defaults are safest.',
    ),
  );
  ADVANCED_CONTROLS.forEach((control) => {
    advancedBody.append(createNumericControl(control, numericBindings));
  });
  advanced.append(advancedBody);

  const lab = element('details', 'lab-drawer') as HTMLDetailsElement;
  lab.append(element('summary', 'lab-drawer__summary', 'Render Lab'));
  const labBody = element('div', 'lab-drawer__body');
  labBody.append(
    element(
      'p',
      'control-section__summary',
      'Inspect untouched accumulation and mathematical AOVs. Shift-click the viewport to inspect one ray path.',
    ),
  );
  const labView = element('select', 'scene-mode__select') as HTMLSelectElement;
  labView.id = 'lab-view';
  const labViews: readonly [SceneState['labView'], string][] = [
    ['beauty', 'Clean beauty'],
    ['raw', 'Raw accumulation'],
    ['albedo', 'Orbit pigment / albedo'],
    ['normal', 'Surface normal'],
    ['depth', 'Camera depth'],
    ['distance', 'Distance estimate'],
    ['iterations', 'Escape iterations'],
    ['classification', 'Orbit classification'],
    ['march-steps', 'March steps'],
    ['direct', 'Direct transport'],
    ['diffuse', 'Diffuse transport'],
    ['specular', 'Specular transport'],
    ['variance', 'Path variance'],
    ['precision', 'Precision tier'],
  ];
  labViews.forEach(([value, label]) => labView.append(option(value, label)));
  const labViewLabel = element('label', 'scene-mode__field');
  labViewLabel.htmlFor = labView.id;
  labViewLabel.append(element('span', 'control__label', 'Displayed buffer'), labView);
  const denoiserLabel = element('label', 'scene-mode__check');
  const denoiser = element('input') as HTMLInputElement;
  denoiser.type = 'checkbox';
  denoiser.checked = true;
  denoiserLabel.append(denoiser, element('span', undefined, 'Edge-aware clean view'));
  const guide = element('select', 'scene-mode__select') as HTMLSelectElement;
  guide.id = 'composition-guide';
  guide.append(
    option('none', 'No guide'),
    option('center', 'Center cross'),
    option('thirds', 'Rule of thirds'),
    option('golden-ratio', 'Golden ratio'),
  );
  const guideLabel = element('label', 'scene-mode__field');
  guideLabel.htmlFor = guide.id;
  guideLabel.append(element('span', 'control__label', 'Composition guide'), guide);
  const pixelInspection = element('pre', 'lab-drawer__inspection', 'No pixel selected.');
  labBody.append(labViewLabel, denoiserLabel, guideLabel, pixelInspection);
  lab.append(labBody);

  const animationStudio = createAnimationStudio();
  const startAutoTour = callbacks.onStartAutoTour;
  const autoTourControls = createAutoTourControls({
    document: root.ownerDocument,
    startDepthN: minimumFinalDepthN(initialState),
    callbacks: {
      onStart: startAutoTour === undefined
        ? undefined
        : async (request) => {
            autoTourRequestPending = true;
            updateAnimationControls();
            try {
              await startAutoTour(request);
            } finally {
              autoTourRequestPending = false;
              updateAnimationControls();
            }
          },
      onCancel: callbacks.onCancelAutoTour,
      onRequestFeatureBias: callbacks.onRequestAutoTourFeatureBias,
      onFeatureBiasChange: callbacks.onAutoTourFeatureBiasChange,
    },
  });
  const animationLibrary = createAnimationLibrary({
    document: root.ownerDocument,
    actions: {
      open: callbacks.onOpenAnimationAsset,
      export: callbacks.onExportAnimationAsset,
      retry: callbacks.onRetryAnimationAsset,
      delete: callbacks.onDeleteAnimationAsset,
    },
    onActionError: callbacks.onAnimationAssetActionError,
  });
  const controlsIntroduction = element(
    'p',
    'control-panel__section-summary',
    'Direct fixed-FOV flight controls. Shift + wheel changes base speed; Ctrl holds the view axis steady while dollying.',
  );
  const movementRate = createPreferenceRange({
    id: 'control-movement-rate',
    label: 'Base movement speed',
    help: 'World units per second before the distance-field proximity multiplier is applied.',
    min: 0.01,
    max: 2,
    step: 0.01,
    value: initialState.camera.movementRate,
    format: (value) => `${value.toFixed(2)} u/s`,
  });
  const lookSensitivity = createPreferenceRange({
    id: 'control-look-sensitivity',
    label: 'Mouse look sensitivity',
    help: 'Angular camera response. Recording mode still applies its cinematic lag filter.',
    min: 0.01,
    max: 0.35,
    step: 0.01,
    value: 0.12,
    format: (value) => `${value.toFixed(2)}°/px`,
  });
  const wheelSensitivity = createPreferenceRange({
    id: 'control-wheel-sensitivity',
    label: 'Dolly sensitivity',
    help: 'Physical distance per wheel stop relative to the base movement speed.',
    min: 0.02,
    max: 0.8,
    step: 0.01,
    value: 0.22,
    format: (value) => `${value.toFixed(2)}×`,
  });
  const keyBindingGrid = element('div', 'key-bindings');
  keyBindingGrid.append(element('h3', 'key-bindings__heading', 'Key bindings'));
  let precisionBindingLabel: HTMLElement | null = null;
  const bindingEntries: readonly [CameraBindingAction, string][] = [
    ['forward', 'Move forward'],
    ['backward', 'Move backward'],
    ['left', 'Move left'],
    ['right', 'Move right'],
    ['up', 'Move up'],
    ['down', 'Move down'],
    ['freeze', 'Freeze camera'],
    ['reset', 'Reset view'],
    ['toggleDeepPrecision', precisionActionLabel(initialState.scene.kind)],
  ];
  bindingEntries.forEach(([action, labelText]) => {
    const row = element('div', 'key-bindings__row');
    const label = element('span', 'key-bindings__label', labelText);
    if (action === 'toggleDeepPrecision') {
      precisionBindingLabel = label;
    }
    const binding = button(
      'key-bindings__button',
      formatKeyCode(DEFAULT_CAMERA_KEY_BINDINGS[action]),
    );
    binding.dataset.bindingAction = action;
    binding.dataset.currentCode = DEFAULT_CAMERA_KEY_BINDINGS[action];
    binding.addEventListener('click', () => {
      binding.dataset.listening = 'true';
      setText(binding, 'Press a key…');
    }, listenerOptions);
    binding.addEventListener('keydown', (event) => {
      if (binding.dataset.listening !== 'true' || event.code === 'Tab') {
        return;
      }
      event.preventDefault();
      if (event.code === 'Escape') {
        delete binding.dataset.listening;
        setText(binding, formatKeyCode(binding.dataset.currentCode ?? ''));
        return;
      }
      delete binding.dataset.listening;
      binding.dataset.currentCode = event.code;
      setText(binding, formatKeyCode(event.code));
      callbacks.onControlPreferencesChange?.({
        keyBindings: { [action]: event.code },
      });
    }, listenerOptions);
    row.append(label, binding);
    keyBindingGrid.append(row);
  });
  const helperToggles = element('div', 'scene-mode__grid');
  const reticleLabel = element('label', 'scene-mode__check');
  const reticleEnabled = element('input') as HTMLInputElement;
  reticleEnabled.type = 'checkbox';
  reticleLabel.append(reticleEnabled, element('span', undefined, 'Center point reticle'));
  const orientationLabel = element('label', 'scene-mode__check');
  const orientationEnabled = element('input') as HTMLInputElement;
  orientationEnabled.type = 'checkbox';
  orientationLabel.append(orientationEnabled, element('span', undefined, 'Yaw / pitch compass'));
  helperToggles.append(reticleLabel, orientationLabel);

  const overallQuality = createPreferenceRange({
    id: 'performance-overall-quality',
    label: 'Overall quality',
    help: 'Left prioritizes response; right raises geometry depth, ray-march work, and light transport together.',
    min: 0,
    max: 1,
    step: 0.05,
    value: 0.55,
    format: (value) => `${Math.round(value * 100)}% fidelity`,
  });
  const performanceLegend = element('div', 'performance-direction');
  performanceLegend.append(
    element('span', undefined, 'Performance'),
    element('span', undefined, 'Fidelity'),
  );
  const geometryPerformance = element('section', 'performance-group');
  geometryPerformance.append(
    element('h3', 'performance-group__title', 'Geometry detail'),
    element(
      'p',
      'control-section__summary',
      'Surface tolerance and sphere-tracing work used to resolve the implicit geometry.',
    ),
    advanced,
  );
  const transportPerformance = element('section', 'performance-group');
  const pathTracingSection = settingsSections.get('path-tracing');
  if (!pathTracingSection) {
    throw new Error('Missing path-tracing control section.');
  }
  transportPerformance.append(
    element('h3', 'performance-group__title', 'Light transport'),
    element(
      'p',
      'control-section__summary',
      'Path depth and clean-view filtering applied after visible geometry is stable.',
    ),
    pathTracingSection,
  );

  const tabList = element('nav', 'tool-tabs');
  tabList.setAttribute('role', 'tablist');
  tabList.setAttribute('aria-label', 'Explorer tools');
  const categoryViewport = element('div', 'tool-panes');
  const categoryButtons = new Map<string, HTMLButtonElement>();
  const categoryPanels = new Map<string, HTMLElement>();
  const addCategory = (
    id: string,
    label: string,
    children: readonly Node[],
  ): void => {
    const tab = button('tool-tabs__tab', label);
    tab.id = `tool-tab-${id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', `tool-pane-${id}`);
    const pane = element('section', 'tool-pane');
    pane.id = `tool-pane-${id}`;
    pane.dataset.category = id;
    pane.setAttribute('role', 'tabpanel');
    pane.setAttribute('aria-labelledby', tab.id);
    pane.append(...children);
    tabList.append(tab);
    categoryViewport.append(pane);
    categoryButtons.set(id, tab);
    categoryPanels.set(id, pane);
  };
  const section = (id: string): HTMLFieldSetElement => {
    const result = settingsSections.get(id);
    if (!result) {
      throw new Error(`Missing control section: ${id}`);
    }
    return result;
  };
  addCategory('scene', 'Scene', [presetSection, sceneSection, section('shape')]);
  addCategory('appearance', 'Appearance', [section('lighting'), section('optics')]);
  addCategory('controls', 'Controls', [
    controlsIntroduction,
    movementRate.container,
    lookSensitivity.container,
    wheelSensitivity.container,
    keyBindingGrid,
    helperToggles,
  ]);
  addCategory('performance', 'Performance', [
    performanceLegend,
    overallQuality.container,
    geometryPerformance,
    transportPerformance,
  ]);
  lab.open = true;
  addCategory('render-lab', 'Render Lab', [lab]);
  animationStudio.container.open = true;
  addCategory('animation', 'Animation', [
    autoTourControls.element,
    animationStudio.container,
    animationLibrary.element,
  ]);

  const selectCategory = (id: string): void => {
    categoryButtons.forEach((tab, categoryId) => {
      const selected = categoryId === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const pane = categoryPanels.get(categoryId);
      if (pane) {
        pane.hidden = !selected;
      }
    });
  };
  categoryButtons.forEach((tab, id) => {
    tab.addEventListener('click', () => selectCategory(id), listenerOptions);
  });
  selectCategory('scene');
  panelScroll.append(tabList, categoryViewport);

  const panelFooter = element('footer', 'control-panel__footer');
  const resetPresetButton = button('button button--quiet control-panel__reset-preset', 'Reset preset');
  resetPresetButton.disabled = !callbacks.onResetPreset;
  panelFooter.append(resetPresetButton);
  panel.append(panelHeader, panelScroll, panelFooter);

  const backdrop = button('panel-backdrop', 'Close controls');
  backdrop.setAttribute('aria-label', 'Close controls');
  backdrop.tabIndex = -1;

  const telemetry = element('section', 'telemetry');
  telemetry.setAttribute('aria-label', 'Renderer telemetry');
  const telemetryHeader = element('div', 'telemetry__header');
  telemetryHeader.append(
    element('span', 'telemetry__dot'),
    element('h2', 'telemetry__title', 'Renderer'),
  );
  const telemetryList = element('dl', 'telemetry__grid');
  const telemetryElements: TelemetryElements = {
    mode: addLabeledValue(telemetryList, 'Mode', 'telemetry__mode'),
    geometry: addLabeledValue(telemetryList, 'Geometry', 'telemetry__geometry'),
    precision: addLabeledValue(telemetryList, 'Precision tier', 'telemetry__precision'),
    frame: addLabeledValue(telemetryList, 'Frame', 'telemetry__frame', true),
    resolution: addLabeledValue(telemetryList, 'Internal', 'telemetry__resolution', true),
    epsilon: addLabeledValue(telemetryList, 'Effective epsilon', 'telemetry__epsilon'),
    pixelFootprint: addLabeledValue(telemetryList, 'Pixel footprint', 'telemetry__pixel-footprint'),
    magnification: addLabeledValue(telemetryList, 'Magnification', 'telemetry__magnification'),
    samples: addLabeledValue(telemetryList, 'Samples', 'telemetry__samples'),
    scene: addLabeledValue(telemetryList, 'Scene', 'telemetry__scene'),
    scale: addLabeledValue(telemetryList, 'Explorer scale', 'telemetry__scale'),
    pathHigh: addLabeledValue(telemetryList, 'Counter high', 'telemetry__path-high', true),
  };
  telemetry.append(telemetryHeader, telemetryList);

  const cameraHelp = createCameraHelp();
  const precisionHelpLabel = cameraHelp.querySelector<HTMLElement>(
    '[data-precision-action-label="true"]',
  );
  const compositionOverlay = element('div', 'composition-guide');
  compositionOverlay.dataset.guide = 'none';
  compositionOverlay.setAttribute('aria-hidden', 'true');
  const reticleOverlay = element('div', 'camera-reticle');
  reticleOverlay.hidden = true;
  reticleOverlay.setAttribute('aria-hidden', 'true');
  const orientationOverlay = element('div', 'orientation-compass');
  orientationOverlay.hidden = true;
  orientationOverlay.setAttribute('aria-hidden', 'true');
  const orientationYaw = element('span', 'orientation-compass__yaw', 'Yaw +0.0°');
  const orientationPitch = element('span', 'orientation-compass__pitch', 'Pitch +0.0°');
  orientationOverlay.append(orientationYaw, orientationPitch);
  const precisionFrontier = element('aside', 'precision-frontier');
  precisionFrontier.hidden = true;
  precisionFrontier.setAttribute('role', 'status');
  precisionFrontier.setAttribute('aria-live', 'polite');
  const precisionFrontierMessage = element('strong', 'precision-frontier__message');
  const precisionFrontierDetail = element('span', 'precision-frontier__detail');
  precisionFrontier.append(precisionFrontierMessage, precisionFrontierDetail);
  const overlay = createOverlay();
  const liveRegion = element('div', 'visually-hidden');
  liveRegion.setAttribute('role', 'status');
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');

  shell.append(
    viewport,
    topbar,
    telemetry,
    cameraHelp,
    compositionOverlay,
    reticleOverlay,
    orientationOverlay,
    precisionFrontier,
    backdrop,
    panel,
    overlay.container,
    liveRegion,
  );
  root.replaceChildren(shell);

  function announce(message: string): void {
    liveRegion.textContent = '';
    window.requestAnimationFrame(() => {
      liveRegion.textContent = message;
    });
  }

  function setPanelOpen(open: boolean, moveFocus = false): void {
    shell.dataset.panelOpen = String(open);
    panelToggle.setAttribute('aria-expanded', String(open));
    panel.inert = !open || shell.dataset.overlay !== 'hidden';
    callbacks.onPanelVisibilityChange?.(open);

    if (moveFocus) {
      if (open) {
        panelClose.focus();
      } else {
        panelToggle.focus();
      }
    }
  }

  function setState(state: ApplicationState): void {
    if (state.activePreset !== null) {
      lastPresetId = state.activePreset;
    }

    numericBindings.forEach(({ definition, input, output }) => {
      const value = state.settings[definition.key];
      input.value = String(value);
      setText(output, definition.format(value));
    });

    colorInputs.forEach((input, index) => {
      const color = state.settings.palette[index];
      if (color !== undefined) {
        input.value = color;
      }
    });

    sceneKind.value = state.scene.kind;
    const precisionLabel = precisionActionLabel(state.scene.kind);
    if (precisionBindingLabel !== null) {
      setText(precisionBindingLabel, precisionLabel);
    }
    if (precisionHelpLabel !== null) {
      setText(precisionHelpLabel, precisionLabel);
    }
    lightingMode.value = state.scene.lightingMode;
    labView.value = state.scene.labView;
    denoiser.checked = state.scene.denoiserEnabled;
    guide.value = state.scene.compositionGuide;
    compositionOverlay.dataset.guide = state.scene.compositionGuide;
    autoTourControls.setMaximumDepthN(
      state.scene.kind === 'mandelbulb'
        ? -MANDELBULB_LEGACY_DEPTH_FLOOR.octave
        : AUTO_TOUR_CONTROLS_MAX_DEPTH_N,
    );
    autoTourControls.setStartDepthN(minimumFinalDepthN(state));
    movementRate.input.value = String(state.camera.movementRate);
    setText(movementRate.output, `${state.camera.movementRate.toFixed(2)} u/s`);
    const pose = getCameraPose(state.camera);
    const toCenterLength = Math.hypot(...pose.position);
    if (toCenterLength > 0) {
      const centerDirection = pose.position.map(
        (component) => -component / toCenterLength,
      ) as [number, number, number];
      const viewYaw = Math.atan2(pose.forward[1], pose.forward[0]) * 180 / Math.PI;
      const centerYaw = Math.atan2(centerDirection[1], centerDirection[0]) * 180 / Math.PI;
      const viewPitch = Math.asin(pose.forward[2]) * 180 / Math.PI;
      const centerPitch = Math.asin(centerDirection[2]) * 180 / Math.PI;
      const yawError = wrapDegrees(centerYaw - viewYaw);
      const pitchError = centerPitch - viewPitch;
      setText(orientationYaw, `Yaw ${yawError >= 0 ? '+' : ''}${yawError.toFixed(1)}°`);
      setText(orientationPitch, `Pitch ${pitchError >= 0 ? '+' : ''}${pitchError.toFixed(1)}°`);
    }
    const sceneName = state.scene.kind === 'mandelbulb'
      ? 'Mandelbulb'
      : 'Mandelbrot Landscape';
    setText(title, sceneName);
    canvas.setAttribute('aria-label', `Interactive path-traced ${sceneName} viewport`);
    panel.setAttribute('aria-label', `${sceneName} controls`);

    presetButtons.forEach((card, presetId) => {
      const active = state.activePreset === presetId;
      card.setAttribute('aria-pressed', String(active));
      card.dataset.active = String(active);
    });

    const resetPreset = presets.find((preset) => preset.id === lastPresetId);
    setText(resetPresetButton, resetPreset ? `Reset ${resetPreset.name}` : 'Reset preset');
  }

  function setTelemetry(value: Telemetry | null): void {
    if (value === null) {
      telemetry.dataset.mode = 'idle';
      setText(telemetryElements.mode, 'Starting');
      setText(telemetryElements.geometry, '\u2014');
      setText(telemetryElements.precision, '\u2014');
      setText(telemetryElements.frame, '\u2014');
      setText(telemetryElements.resolution, '\u2014');
      setText(telemetryElements.epsilon, '\u2014');
      setText(telemetryElements.pixelFootprint, '\u2014');
      setText(telemetryElements.magnification, '\u2014');
      setText(telemetryElements.samples, '0');
      setText(telemetryElements.scene, '\u2014');
      setText(telemetryElements.scale, '\u2014');
      setText(telemetryElements.pathHigh, '0');
      return;
    }

    const modeLabel = value.renderStage === 'navigating'
      ? 'Navigating'
      : value.renderStage === 'idle-confirming'
        ? 'Confirming stop'
        : value.renderStage === 'geometry-refining'
          ? 'Refining geometry'
          : value.renderStage === 'transport-refining'
            ? 'Refining transport'
            : value.mode === 'flight' ? 'Flight' : 'Converging';
    telemetry.dataset.mode = value.mode;
    telemetry.dataset.geometry = value.geometryStatus;
    setText(telemetryElements.mode, modeLabel);
    setText(telemetryElements.geometry, geometryStatusLabel(value.geometryStatus));
    setText(telemetryElements.precision, precisionTierLabel(value.precisionTier));
    setText(
      telemetryElements.frame,
      value.completedFrameMs > 0
        ? `${value.fps.toFixed(0)} FPS \u00b7 ${value.completedFrameMs.toFixed(1)} ms`
        : '\u2014',
    );
    setText(
      telemetryElements.resolution,
      `${value.renderWidth.toLocaleString()} \u00d7 ${value.renderHeight.toLocaleString()} @ ${Math.round(value.renderScale * 100)}%`,
    );
    setText(telemetryElements.epsilon, formatWorldScale(value.effectiveEpsilon));
    setText(telemetryElements.pixelFootprint, formatWorldScale(value.pixelWorldSize));
    setText(telemetryElements.magnification, formatMagnification(value.magnification));
    setText(telemetryElements.samples, value.minimumSamples.toLocaleString());
    setText(
      telemetryElements.scene,
      value.sceneKind === 'mandelbulb' ? 'Mandelbulb' : 'Mandelbrot landscape',
    );
    setText(telemetryElements.scale, `2^${value.explorerOctaves.toFixed(2)}`);
    setText(telemetryElements.pathHigh, value.pathCountHigh.toLocaleString());
  }

  function setPixelInspection(text: string | null): void {
    setText(pixelInspection, text ?? 'No pixel selected.');
  }

  function setPrecisionFrontier(display: PrecisionFrontierDisplay): void {
    precisionFrontier.hidden = display.phase === 'hidden';
    precisionFrontier.dataset.phase = display.phase;
    setText(precisionFrontierMessage, display.message ?? '');
    setText(precisionFrontierDetail, display.detail ?? '');
    precisionFrontierDetail.hidden = !display.detail;
  }

  function updateShotAmount(resetValue: boolean): void {
    const shot = animationStudio.shot.value as ProceduralShotKind;
    if (shot === 'orbit') {
      setText(animationStudio.amountLabel, 'Orbit amount');
      setText(animationStudio.amountHelp, 'Signed sweep in degrees.');
      animationStudio.amount.min = '-720';
      animationStudio.amount.max = '720';
      animationStudio.amount.step = '1';
      if (resetValue) {
        animationStudio.amount.value = '180';
      }
      return;
    }
    if (shot === 'pan') {
      setText(animationStudio.amountLabel, 'Pan amount');
      setText(animationStudio.amountHelp, 'Signed distance in view widths.');
      animationStudio.amount.min = '-4';
      animationStudio.amount.max = '4';
      animationStudio.amount.step = '0.05';
      if (resetValue) {
        animationStudio.amount.value = '0.5';
      }
      return;
    }

    setText(animationStudio.amountLabel, 'Zoom amount');
    setText(animationStudio.amountHelp, 'Positive stops move closer.');
    animationStudio.amount.min = '-8';
    animationStudio.amount.max = '8';
    animationStudio.amount.step = '0.25';
    if (resetValue) {
      animationStudio.amount.value = '2';
    }
  }

  function updateAnimationControls(): void {
    const rendering = isActiveAnimationProgress(animationProgress);
    const autoTourActive = isActiveAutoTourProgress(autoTourProgress)
      || autoTourRequestPending;
    const busy = rendering || renderRequestPending || autoTourActive;
    const recordedSelected = animationStudio.source.value === 'recorded';
    const recordedReady = recordingState.status === 'ready';
    const recordingActive = recordingState.status === 'recording'
      || recordingState.status === 'settling';

    animationStudio.container.setAttribute('aria-busy', String(busy));
    animationStudio.record.disabled =
      !callbacks.onStartRecording
      || recordingState.status === 'recording'
      || recordingState.status === 'settling'
      || recordActionPending
      || busy;
    animationStudio.stop.disabled =
      !callbacks.onStopRecording
      || recordingState.status !== 'recording'
      || recordActionPending;
    animationStudio.source.disabled = busy;
    animationStudio.shot.disabled = busy || recordedSelected;
    animationStudio.duration.disabled = busy || recordedSelected;
    animationStudio.amount.disabled = busy || recordedSelected;
    animationStudio.proceduralFields.dataset.disabled = String(recordedSelected);
    animationStudio.resolution.disabled = busy;
    animationStudio.quality.disabled = busy;
    animationStudio.render.disabled =
      !callbacks.onRenderAnimation
      || busy
      || (recordedSelected && !recordedReady);
    animationStudio.cancel.disabled = !callbacks.onCancelAnimation || !rendering;
    autoTourControls.setDisabled(
      rendering || renderRequestPending || recordingActive || recordActionPending,
    );
    categoryPanels.forEach((pane, categoryId) => {
      if (categoryId === 'animation') {
        return;
      }
      pane.inert = autoTourActive;
      pane.setAttribute('aria-disabled', String(autoTourActive));
    });
    freezeCameraButton.disabled = recordingActive || autoTourActive || !callbacks.onToggleFreeze;
    saveButton.disabled = autoTourActive || !callbacks.onSaveImage;
    resetCameraButton.disabled = recordingActive || autoTourActive || !callbacks.onResetCamera;
    presetButtons.forEach((presetButton) => {
      presetButton.disabled = recordingActive || autoTourActive || !callbacks.onPresetSelect;
    });
    resetPresetButton.disabled = recordingActive || autoTourActive || !callbacks.onResetPreset;
  }

  function setCameraFrozen(frozen: boolean): void {
    cameraFrozen = frozen;
    shell.dataset.cameraFrozen = String(frozen);
    freezeCameraButton.setAttribute('aria-pressed', String(frozen));
    freezeCameraButton.setAttribute('aria-label', frozen ? 'Unfreeze camera' : 'Freeze camera');
    freezeCameraButton.title = frozen
      ? 'Unfreeze camera (F or gamepad A)'
      : 'Freeze camera (F or gamepad A)';
    setText(freezeCameraButton, frozen ? 'Camera frozen' : 'Freeze camera');
  }

  function setRecordingState(state: AnimationRecordingState): void {
    recordingState = state;
    recordActionPending = false;
    animationStudio.recordingStatus.dataset.state = state.status;
    animationStudio.recordedOption.disabled = state.status !== 'ready';

    if (state.status === 'recording' || state.status === 'settling') {
      const seconds = state.durationSeconds !== undefined
        ? ` · ${state.durationSeconds.toFixed(1)} s`
        : '';
      const keyframes = state.keyframeCount !== undefined
        ? ` · ${state.keyframeCount.toLocaleString()} points`
        : '';
      setText(
        animationStudio.recordingStatus,
        `${state.status === 'settling' ? 'Settling cinematic move' : 'Cinematic controls active'}${seconds}${keyframes}`,
      );
    } else if (state.status === 'ready') {
      const seconds = state.durationSeconds !== undefined
        ? `${state.durationSeconds.toFixed(1)} s`
        : 'Recorded';
      const keyframes = state.keyframeCount !== undefined
        ? ` · ${state.keyframeCount.toLocaleString()} points`
        : '';
      setText(animationStudio.recordingStatus, `${seconds}${keyframes} ready`);
      animationStudio.source.value = 'recorded';
    } else {
      setText(animationStudio.recordingStatus, 'No recorded path');
      if (animationStudio.source.value === 'recorded') {
        animationStudio.source.value = 'procedural';
      }
    }

    updateAnimationControls();
  }

  function setAnimationProgress(progress: AnimationProgress | null): void {
    animationProgress = progress;
    renderRequestPending = false;
    const fraction = progress === null
      ? 0
      : Math.min(1, Math.max(0, Number.isFinite(progress.fraction) ? progress.fraction : 0));
    animationStudio.progress.value = fraction;
    animationStudio.progress.setAttribute('aria-valuetext', `${Math.round(fraction * 100)}%`);
    setText(
      animationStudio.progressStatus,
      progress === null ? 'Ready to render' : animationProgressLabel(progress),
    );
    updateAnimationControls();
  }

  function setAutoTourProgress(progress: AnimationProductionProgress | null): void {
    autoTourProgress = progress;
    autoTourRequestPending = false;
    autoTourControls.setProductionProgress(progress);
    updateAnimationControls();
  }

  function setAutoTourFeatureBias(box: NormalizedFeatureBox | null): void {
    autoTourControls.setFeatureBias(box);
  }

  function setAnimationAssets(assets: readonly AnimationAssetManifest[]): void {
    animationLibrary.setAssets(assets);
  }

  function releaseOwnedAnimationVideoUrl(): void {
    if (ownedAnimationVideoUrl !== null) {
      URL.revokeObjectURL(ownedAnimationVideoUrl);
      ownedAnimationVideoUrl = null;
    }
  }

  function setAnimationVideo(source: AnimationVideoSource | null): void {
    releaseOwnedAnimationVideoUrl();

    if (source === null) {
      animationStudio.video.pause();
      animationStudio.video.removeAttribute('src');
      animationStudio.download.removeAttribute('href');
      animationStudio.videoRegion.hidden = true;
      return;
    }

    const url = 'blob' in source ? URL.createObjectURL(source.blob) : source.url;
    if ('blob' in source) {
      ownedAnimationVideoUrl = url;
    }
    animationStudio.video.src = url;
    animationStudio.download.href = url;
    animationStudio.download.download = source.filename ?? 'mandelbulb-animation.webm';
    animationStudio.videoRegion.hidden = false;
  }

  function setOverlay(value: ExhibitOverlay): void {
    if (value.kind === 'hidden') {
      const overlayHadFocus = overlay.container.contains(document.activeElement);
      overlay.container.hidden = true;
      overlay.container.dataset.kind = 'hidden';
      shell.dataset.overlay = 'hidden';
      canvas.removeAttribute('aria-busy');
      viewport.inert = false;
      topbar.inert = false;
      telemetry.inert = false;
      cameraHelp.inert = false;
      panel.inert = shell.dataset.panelOpen !== 'true';
      overlayAction = undefined;
      if (overlayHadFocus) {
        canvas.focus();
      }
      return;
    }

    overlay.container.hidden = false;
    overlay.container.dataset.kind = value.kind;
    shell.dataset.overlay = value.kind;
    canvas.setAttribute('aria-busy', value.kind === 'loading' ? 'true' : 'false');
    viewport.inert = true;
    topbar.inert = true;
    telemetry.inert = true;
    cameraHelp.inert = true;
    panel.inert = true;
    overlay.container.setAttribute('role', value.kind === 'loading' ? 'status' : 'alert');
    setText(
      overlay.eyebrow,
      value.kind === 'loading'
        ? 'Preparing the renderer'
        : value.kind === 'unsupported'
          ? 'WebGPU unavailable'
          : 'Rendering interrupted',
    );
    setText(overlay.title, value.title);
    setText(overlay.message, value.message);
    overlay.detail.hidden = !value.detail;
    setText(overlay.detail, value.detail ?? '');
    overlay.progress.hidden = value.kind !== 'loading';
    overlayAction = value.onAction;
    overlay.action.hidden = !value.actionLabel || !value.onAction;
    setText(overlay.action, value.actionLabel ?? 'Try again');
    if (value.kind !== 'loading') {
      overlay.container.focus();
    }
  }

  function setCapturePending(pending: boolean): void {
    capturePending = pending;
    saveButton.disabled = pending || !callbacks.onSaveImage;
    saveButton.setAttribute('aria-busy', String(pending));
    setText(saveButton, pending ? 'Saving\u2026' : 'Save PNG');
  }

  function bindInteraction(target: HTMLInputElement): void {
    target.addEventListener('pointerdown', () => callbacks.onInteractionStart?.(), listenerOptions);
    target.addEventListener('keydown', () => callbacks.onInteractionStart?.(), listenerOptions);
    target.addEventListener('change', () => callbacks.onInteractionEnd?.(), listenerOptions);
    target.addEventListener('blur', () => callbacks.onInteractionEnd?.(), listenerOptions);
  }

  numericBindings.forEach(({ definition, input, output }) => {
    input.addEventListener(
      'input',
      () => {
        const value = input.valueAsNumber;
        if (!Number.isFinite(value)) {
          return;
        }
        setText(output, definition.format(value));
        callbacks.onSettingsPatch?.({ [definition.key]: value });
      },
      listenerOptions,
    );
    bindInteraction(input);
  });

  const bindPreferenceRange = (
    preference: PreferenceRange,
    format: (value: number) => string,
    callback: (value: number) => void,
  ): void => {
    preference.input.addEventListener('input', () => {
      const value = preference.input.valueAsNumber;
      if (!Number.isFinite(value)) {
        return;
      }
      setText(preference.output, format(value));
      callback(value);
    }, listenerOptions);
    bindInteraction(preference.input);
  };
  bindPreferenceRange(
    movementRate,
    (value) => `${value.toFixed(2)} u/s`,
    (value) => callbacks.onControlPreferencesChange?.({ movementRate: value }),
  );
  bindPreferenceRange(
    lookSensitivity,
    (value) => `${value.toFixed(2)}°/px`,
    (value) => callbacks.onControlPreferencesChange?.({ lookSensitivity: value }),
  );
  bindPreferenceRange(
    wheelSensitivity,
    (value) => `${value.toFixed(2)}×`,
    (value) => callbacks.onControlPreferencesChange?.({ wheelSensitivity: value }),
  );
  bindPreferenceRange(
    overallQuality,
    (value) => `${Math.round(value * 100)}% fidelity`,
    (value) => callbacks.onPerformancePreferencesChange?.({ quality: value }),
  );
  reticleEnabled.addEventListener('change', () => {
    reticleOverlay.hidden = !reticleEnabled.checked;
  }, listenerOptions);
  orientationEnabled.addEventListener('change', () => {
    orientationOverlay.hidden = !orientationEnabled.checked;
  }, listenerOptions);

  colorInputs.forEach((input) => {
    input.addEventListener(
      'input',
      () => {
        const index = Number(input.dataset.paletteIndex);
        const palette: RenderSettings['palette'] = colorInputs.map((colorInput) => colorInput.value) as RenderSettings['palette'];
        if (Number.isInteger(index) && index >= 0 && index < palette.length) {
          callbacks.onSettingsPatch?.({ palette });
        }
      },
      listenerOptions,
    );
    bindInteraction(input);
  });

  sceneKind.addEventListener(
    'change',
    () => callbacks.onScenePatch?.({ kind: sceneKind.value as SceneState['kind'] }),
    listenerOptions,
  );
  lightingMode.addEventListener(
    'change',
    () => callbacks.onScenePatch?.({
      lightingMode: lightingMode.value as SceneState['lightingMode'],
    }),
    listenerOptions,
  );
  labView.addEventListener(
    'change',
    () => callbacks.onScenePatch?.({ labView: labView.value as SceneState['labView'] }),
    listenerOptions,
  );
  denoiser.addEventListener(
    'change',
    () => callbacks.onScenePatch?.({ denoiserEnabled: denoiser.checked }),
    listenerOptions,
  );
  guide.addEventListener(
    'change',
    () => callbacks.onScenePatch?.({
      compositionGuide: guide.value as SceneState['compositionGuide'],
    }),
    listenerOptions,
  );
  canvas.addEventListener(
    'pointerdown',
    (event) => {
      if (
        !event.shiftKey
        || !lab.open
        || !callbacks.onInspectPixel
        || isActiveAutoTourProgress(autoTourProgress)
        || autoTourRequestPending
      ) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const bounds = canvas.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / Math.max(bounds.width, 1);
      const y = (event.clientY - bounds.top) / Math.max(bounds.height, 1);
      setPixelInspection('Tracing selected pixel\u2026');
      void Promise.resolve(callbacks.onInspectPixel(x, y)).catch((error: unknown) => {
        setPixelInspection(error instanceof Error ? error.message : 'Pixel inspection failed.');
      });
    },
    { ...listenerOptions, capture: true },
  );

  presetButtons.forEach((card) => {
    card.addEventListener(
      'click',
      () => {
        const presetId = card.dataset.preset;
        if (presetId && isPresetId(presetId, presets)) {
          lastPresetId = presetId;
          callbacks.onPresetSelect?.(presetId);
          announce(`${card.querySelector('.preset-card__name')?.textContent ?? 'Scene'} preset selected.`);
        }
      },
      listenerOptions,
    );
  });

  freezeCameraButton.addEventListener(
    'click',
    () => {
      if (!callbacks.onToggleFreeze) {
        return;
      }
      const next = !cameraFrozen;
      setCameraFrozen(next);
      callbacks.onToggleFreeze(next);
      announce(next ? 'Camera frozen.' : 'Camera unfrozen.');
    },
    listenerOptions,
  );
  resetCameraButton.addEventListener(
    'click',
    () => {
      callbacks.onResetCamera?.();
      announce('Camera reset.');
    },
    listenerOptions,
  );
  animationStudio.source.addEventListener('change', updateAnimationControls, listenerOptions);
  animationStudio.speed.addEventListener(
    'input',
    () => {
      const speed = animationStudio.speed.valueAsNumber;
      if (!Number.isFinite(speed)) {
        return;
      }
      setText(animationStudio.speedValue, `${speed.toFixed(2)}\u00d7`);
      callbacks.onCinematicSpeedChange?.(speed);
    },
    listenerOptions,
  );
  animationStudio.shot.addEventListener(
    'change',
    () => updateShotAmount(true),
    listenerOptions,
  );
  animationStudio.record.addEventListener(
    'click',
    () => {
      if (!callbacks.onStartRecording || recordActionPending) {
        return;
      }
      recordActionPending = true;
      setText(animationStudio.recordingStatus, 'Starting recording…');
      updateAnimationControls();
      Promise.resolve()
        .then(() => callbacks.onStartRecording?.())
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'Recording could not start.';
          setText(animationStudio.recordingStatus, message);
          announce('Camera recording could not start.');
        })
        .finally(() => {
          recordActionPending = false;
          updateAnimationControls();
        });
    },
    listenerOptions,
  );
  animationStudio.stop.addEventListener(
    'click',
    () => {
      if (!callbacks.onStopRecording || recordActionPending) {
        return;
      }
      recordActionPending = true;
      setText(animationStudio.recordingStatus, 'Finishing recording…');
      updateAnimationControls();
      Promise.resolve()
        .then(() => callbacks.onStopRecording?.())
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'Recording could not be stopped.';
          setText(animationStudio.recordingStatus, message);
          announce('Camera recording could not be stopped.');
        })
        .finally(() => {
          recordActionPending = false;
          updateAnimationControls();
        });
    },
    listenerOptions,
  );
  animationStudio.render.addEventListener(
    'click',
    () => {
      if (!callbacks.onRenderAnimation || renderRequestPending) {
        return;
      }
      const resolution = animationStudio.resolution.value as OfflineResolutionId;
      const quality = animationStudio.quality.value as OfflineQualityId;
      let request: AnimationStudioRenderRequest;

      if (animationStudio.source.value === 'recorded') {
        if (recordingState.status !== 'ready') {
          setText(animationStudio.progressStatus, 'Record a camera path before rendering it.');
          return;
        }
        request = { source: 'recorded', resolution, quality };
      } else {
        const durationSeconds = animationStudio.duration.valueAsNumber;
        const amount = animationStudio.amount.valueAsNumber;
        if (
          !animationStudio.duration.reportValidity()
          || !animationStudio.amount.reportValidity()
          || !Number.isFinite(durationSeconds)
          || !Number.isFinite(amount)
        ) {
          return;
        }
        request = {
          source: 'procedural',
          shot: animationStudio.shot.value as ProceduralShotKind,
          durationSeconds,
          amount,
          resolution,
          quality,
        };
      }

      renderRequestPending = true;
      setText(animationStudio.progressStatus, 'Starting offline render…');
      updateAnimationControls();
      Promise.resolve()
        .then(() => callbacks.onRenderAnimation?.(request))
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'The animation could not be rendered.';
          setText(animationStudio.progressStatus, message);
          announce('Animation render failed.');
        })
        .finally(() => {
          renderRequestPending = false;
          updateAnimationControls();
        });
    },
    listenerOptions,
  );
  animationStudio.cancel.addEventListener(
    'click',
    () => {
      callbacks.onCancelAnimation?.();
      animationStudio.cancel.disabled = true;
      setText(animationStudio.progressStatus, 'Cancelling render…');
    },
    listenerOptions,
  );
  resetPresetButton.addEventListener(
    'click',
    () => {
      callbacks.onResetPreset?.(lastPresetId);
      const preset = presets.find((candidate) => candidate.id === lastPresetId);
      announce(`${preset?.name ?? 'Scene'} preset restored.`);
    },
    listenerOptions,
  );
  saveButton.addEventListener(
    'click',
    () => {
      if (capturePending || !callbacks.onSaveImage) {
        return;
      }
      setCapturePending(true);
      Promise.resolve()
        .then(() => callbacks.onSaveImage?.())
        .then(() => announce('PNG saved.'))
        .catch((error: unknown) => {
          const detail = error instanceof Error ? error.message : 'The image could not be exported.';
          setOverlay({
            kind: 'error',
            title: 'Image export failed',
            message: 'The current render could not be saved as a PNG.',
            detail,
            actionLabel: 'Return to demo',
            onAction: () => setOverlay({ kind: 'hidden' }),
          });
        })
        .finally(() => setCapturePending(false));
    },
    listenerOptions,
  );
  panelToggle.addEventListener(
    'click',
    () => setPanelOpen(shell.dataset.panelOpen !== 'true', true),
    listenerOptions,
  );
  panelClose.addEventListener('click', () => setPanelOpen(false, true), listenerOptions);
  backdrop.addEventListener('click', () => setPanelOpen(false, true), listenerOptions);
  overlay.action.addEventListener(
    'click',
    () => {
      if (!overlayAction) {
        return;
      }
      overlay.action.disabled = true;
      Promise.resolve()
        .then(() => overlayAction?.())
        .finally(() => {
          overlay.action.disabled = false;
        });
    },
    listenerOptions,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && shell.dataset.panelOpen === 'true') {
        setPanelOpen(false, true);
      }
    },
    listenerOptions,
  );

  const narrowViewport = window.matchMedia('(max-width: 900px)');
  setPanelOpen(!narrowViewport.matches);
  narrowViewport.addEventListener(
    'change',
    (event) => setPanelOpen(!event.matches),
    listenerOptions,
  );
  updateShotAmount(false);
  setCameraFrozen(false);
  setRecordingState({ status: 'idle' });
  setAnimationProgress(null);
  setState(initialState);
  setTelemetry(null);

  return {
    element: shell,
    panel,
    setState,
    setTelemetry,
    setOverlay,
    setCapturePending,
    setCameraFrozen,
    setRecordingState,
    setAnimationProgress,
    setAnimationVideo,
    setAutoTourProgress,
    setAutoTourFeatureBias,
    setAnimationAssets,
    setPixelInspection,
    setPrecisionFrontier,
    setPanelOpen,
    announce,
    destroy(): void {
      abortController.abort();
      autoTourControls.destroy();
      animationLibrary.destroy();
      releaseOwnedAnimationVideoUrl();
      shell.remove();
    },
  };
}
