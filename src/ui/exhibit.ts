import { PRESET_LIST } from '../state';
import type {
  ApplicationState,
  PresetDefinition,
  PresetId,
  RenderSettings,
  Telemetry,
} from '../state';
import {
  ADVANCED_CONTROLS,
  CONTROL_SECTIONS,
  controlRange,
} from './controls';
import type { NumericControlDefinition } from './controls';
import type {
  CreateExhibitUIOptions,
  ExhibitOverlay,
  ExhibitUI,
} from './types';

interface NumericBinding {
  definition: NumericControlDefinition;
  input: HTMLInputElement;
  output: HTMLOutputElement;
}

interface TelemetryElements {
  mode: HTMLElement;
  frame: HTMLElement;
  resolution: HTMLElement;
  samples: HTMLElement;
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

function setText(target: HTMLElement, value: string): void {
  if (target.textContent !== value) {
    target.textContent = value;
  }
}

function addLabeledValue(
  list: HTMLDListElement,
  label: string,
  valueClass: string,
): HTMLElement {
  list.append(element('dt', 'telemetry__label', label));
  const value = element('dd', `telemetry__value ${valueClass}`, '\u2014');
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
  const names = ['Shadow', 'Midtone', 'Highlight'] as const;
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
    ['Orbit', 'Left drag'],
    ['Pan', 'Right / middle drag'],
    ['Dolly', 'Mouse wheel'],
    ['Move', 'W A S D'],
    ['Down / up', 'Q / E'],
    ['Move faster', 'Hold Shift'],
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

export function createExhibitUI(options: CreateExhibitUIOptions): ExhibitUI {
  const { root, canvas, initialState } = options;
  const presets = options.presets ?? PRESET_LIST;
  const callbacks = options.callbacks ?? {};
  const abortController = new AbortController();
  const listenerOptions = { signal: abortController.signal };
  const numericBindings: NumericBinding[] = [];
  const colorInputs: HTMLInputElement[] = [];
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  let maximumSamples = initialState.settings.maxSamples;
  let lastPresetId = initialState.activePreset ?? presets[0]?.id ?? 'classic';
  let overlayAction: (() => void | Promise<void>) | undefined;
  let capturePending = false;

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
  const resetCameraButton = button('button button--quiet topbar__reset-camera', 'Reset camera');
  resetCameraButton.title = 'Reset camera (R)';
  resetCameraButton.disabled = !callbacks.onResetCamera;
  const saveButton = button('button button--primary topbar__save', 'Save PNG');
  saveButton.disabled = !callbacks.onSaveImage;
  const panelToggle = button('button button--icon topbar__panel-toggle', 'Controls');
  panelToggle.setAttribute('aria-controls', 'exhibit-control-panel');
  panelToggle.setAttribute('aria-expanded', 'false');
  topbarActions.append(resetCameraButton, saveButton, panelToggle);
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

  panelScroll.append(presetSection, form);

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
    frame: addLabeledValue(telemetryList, 'Frame', 'telemetry__frame'),
    resolution: addLabeledValue(telemetryList, 'Internal', 'telemetry__resolution'),
    samples: addLabeledValue(telemetryList, 'Samples', 'telemetry__samples'),
  };
  telemetry.append(telemetryHeader, telemetryList);

  const cameraHelp = createCameraHelp();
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
    maximumSamples = state.settings.maxSamples;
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
      setText(telemetryElements.frame, '\u2014');
      setText(telemetryElements.resolution, '\u2014');
      setText(telemetryElements.samples, `0 / ${maximumSamples.toLocaleString()}`);
      return;
    }

    const modeLabel = value.mode === 'flight' ? 'Flight' : 'Converging';
    telemetry.dataset.mode = value.mode;
    setText(telemetryElements.mode, modeLabel);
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
    setText(
      telemetryElements.samples,
      `${value.minimumSamples.toLocaleString()} / ${maximumSamples.toLocaleString()}`,
    );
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
    saveButton.disabled = pending;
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
  resetCameraButton.addEventListener(
    'click',
    () => {
      callbacks.onResetCamera?.();
      announce('Camera reset.');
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
  setState(initialState);
  setTelemetry(null);

  return {
    element: shell,
    panel,
    setState,
    setTelemetry,
    setOverlay,
    setCapturePending,
    setPanelOpen,
    announce,
    destroy(): void {
      abortController.abort();
      shell.remove();
    },
  };
}
