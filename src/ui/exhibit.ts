import { PRESET_LIST } from '../state';
import { MAX_PROCEDURAL_SHOT_DURATION_SECONDS } from '../animation';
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
  SceneState,
  Telemetry,
} from '../state';
import {
  ADVANCED_CONTROLS,
  CONTROL_SECTIONS,
  controlRange,
} from './controls';
import type { NumericControlDefinition } from './controls';
import type {
  AnimationProgress,
  AnimationRecordingState,
  AnimationStudioRenderRequest,
  AnimationVideoSource,
  CreateExhibitUIOptions,
  ExhibitOverlay,
  ExhibitUI,
  ProceduralShotKind,
} from './types';

interface NumericBinding {
  definition: NumericControlDefinition;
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

  const help = element('p', 'control__help', definition.help);
  help.id = helpId;

  row.append(heading, input, help);
  bindings.push({ definition, input, output });
  return row;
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
  const entries: readonly [string, string][] = [
    ['Pointer lock', 'Click viewport'],
    ['Look', 'Mouse'],
    ['Dolly', 'Wheel · LT / RT'],
    ['Move', 'W A S D'],
    ['Down / up', 'Q / E · LB / RB'],
    ['Freeze', 'F · gamepad A'],
    ['Reset view', 'R'],
  ];
  entries.forEach(([term, description]) => {
    list.append(
      element('dt', 'camera-help__term', term),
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
  const recordingStatus = element('span', 'animation-studio__status', 'No recorded path');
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
    element('p', 'control__help', 'Scales cinematic translation, rotation, and wheel magnification together.'),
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
    case 'deep':
      return 'Deep (high / low)';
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
  let recordActionPending = false;
  let renderRequestPending = false;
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
  const subtitle = element('p', 'topbar__subtitle', 'Iteration \u2192 distance fields \u2192 light');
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
    'Choose the implicit surface and whether the wheel changes explorer scale or magnifies the fractal chart about its focus.',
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
  const wheelBehavior = element('select', 'scene-mode__select') as HTMLSelectElement;
  wheelBehavior.id = 'wheel-behavior';
  wheelBehavior.append(
    option('shrink-explorer', 'Shrink explorer'),
    option('magnify-focus', 'Magnify about focus'),
  );
  const wheelLabel = element('label', 'scene-mode__field');
  wheelLabel.htmlFor = wheelBehavior.id;
  wheelLabel.append(element('span', 'control__label', 'Wheel behavior'), wheelBehavior);
  const lightingMode = element('select', 'scene-mode__select') as HTMLSelectElement;
  lightingMode.id = 'lighting-mode';
  lightingMode.append(
    option('geological-studio', 'Geological studio'),
    option('cave-headlamp', 'Cave headlamp'),
  );
  const lightingLabel = element('label', 'scene-mode__field');
  lightingLabel.htmlFor = lightingMode.id;
  lightingLabel.append(element('span', 'control__label', 'Lighting rig'), lightingMode);
  sceneGrid.append(sceneKindLabel, wheelLabel, lightingLabel);
  sceneSection.append(sceneHeading, sceneHint, sceneGrid);

  const form = element('form', 'settings-form') as HTMLFormElement;
  form.noValidate = true;
  CONTROL_SECTIONS.forEach((section) => {
    form.append(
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
  form.append(advanced);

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
  form.append(lab);

  const animationStudio = createAnimationStudio();
  panelScroll.append(presetSection, sceneSection, form, animationStudio.container);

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
  const compositionOverlay = element('div', 'composition-guide');
  compositionOverlay.dataset.guide = 'none';
  compositionOverlay.setAttribute('aria-hidden', 'true');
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
    wheelBehavior.value = state.scene.wheelBehavior;
    lightingMode.value = state.scene.lightingMode;
    labView.value = state.scene.labView;
    denoiser.checked = state.scene.denoiserEnabled;
    guide.value = state.scene.compositionGuide;
    compositionOverlay.dataset.guide = state.scene.compositionGuide;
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

    const modeLabel = value.mode === 'flight' ? 'Flight' : 'Converging';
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
    const busy = rendering || renderRequestPending;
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
      || rendering;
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
    resetCameraButton.disabled = recordingActive || !callbacks.onResetCamera;
    presetButtons.forEach((presetButton) => {
      presetButton.disabled = recordingActive || !callbacks.onPresetSelect;
    });
    resetPresetButton.disabled = recordingActive || !callbacks.onResetPreset;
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
  wheelBehavior.addEventListener(
    'change',
    () => callbacks.onScenePatch?.({
      wheelBehavior: wheelBehavior.value as SceneState['wheelBehavior'],
    }),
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
      if (!event.shiftKey || !lab.open || !callbacks.onInspectPixel) {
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

  form.addEventListener('submit', (event) => event.preventDefault(), listenerOptions);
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
    setPixelInspection,
    setPanelOpen,
    announce,
    destroy(): void {
      abortController.abort();
      releaseOwnedAnimationVideoUrl();
      shell.remove();
    },
  };
}
