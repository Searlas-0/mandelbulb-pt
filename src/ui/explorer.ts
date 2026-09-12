import { EPSILON_STEPS } from '../exhibit/config';
import type { ExhibitConfig, ExplorerViewState, SceneId, Shape } from '../exhibit/types';
import { createConfig, getScene, SCENES, shapeControl } from '../scenes';
import { count, createDOM, scientific, setButtonLabel, setInputValue, setText } from './dom';
import type { ExplorerActions, ExplorerUI } from './types';

interface RangeControl {
  element: HTMLElement;
  input: HTMLInputElement;
  output: HTMLOutputElement;
  label: HTMLLabelElement;
  help: HTMLElement;
  effective: HTMLElement;
}

const FORMULAS: Record<SceneId, string> = {
  mandelbulb: 'zₖ₊₁ = Pₙ(zₖ) + c',
  mandelbox: 'Fold. Scale. Repeat.',
  menger: '27 cubes → keep 20 → repeat',
  sierpinski: '4 smaller tetrahedra → repeat',
  sphere: 'd(p) = ‖p‖ − 1',
};

/** The visitor dock and presenter settings share state, but never own render policy. */
export function createExplorerUI(root: HTMLElement, actions: ExplorerActions): ExplorerUI {
  const document = root.ownerDocument;
  const { el, button } = createDOM(document);
  let config = createConfig('mandelbulb');
  let presenterOpen = false;
  let lastSelectedControl: 1 | 2 | 3 | null = null;
  let demoActive = false;
  let loading: string | null = null;
  let error: string | null = null;

  const shell = el('main', 'explorer exhibit-screen');
  const canvas = el('canvas', 'scene-canvas');
  canvas.id = 'explorer-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Interactive fractal explorer. Click to move the camera.');
  shell.append(canvas);

  const header = el('header', 'screen-header');
  const identity = el('div', 'identity');
  const title = el('h1', '', 'Mandelbulb');
  const formula = el('p', 'identity-formula', FORMULAS.mandelbulb);
  identity.append(el('p', 'eyebrow', 'Mathematics in view'), title, formula);
  const toolbar = el('nav', 'toolbar');
  toolbar.setAttribute('aria-label', 'Explorer tools');
  const freeze = button('Freeze', () => actions.onAction('freeze'), 'F');
  freeze.setAttribute('aria-pressed', 'false');
  const home = button('Home', () => actions.onAction('home'), 'R');
  const teaching = button('Open teaching view', () => actions.onAction('teaching'), undefined, 'button-accent');
  teaching.title = 'Open the ray demonstration in a second window';
  const settings = button('Settings', () => setPresenterOpen(!presenterOpen));
  settings.setAttribute('aria-controls', 'presenter-settings');
  settings.setAttribute('aria-expanded', 'false');
  toolbar.append(freeze, home, teaching, settings);
  header.append(identity, toolbar);

  const status = el('div', 'explorer-status');
  const stage = el('span', 'status-label', 'Preparing the view');
  const stats = el('span', 'status-stats');
  status.append(el('span', 'status-dot'), stage, stats);
  const gestureHint = el('p', 'navigation-hint', 'Click to explore · WASD to move · mouse to look · wheel to approach · Esc to release');
  const reticle = el('span', 'reticle');
  reticle.setAttribute('aria-hidden', 'true');

  const dock = el('section', 'explorer-dock');
  dock.setAttribute('aria-label', 'Explore the mathematics');
  const dockHeading = el('div', 'dock-heading');
  dockHeading.append(
    el('span', 'eyebrow', 'Change a rule. Watch the result.'),
    el('span', 'dock-key-hint', '1–3 select a control · − / + adjust'),
  );
  const optimiseLabel = el('label', 'optimise-toggle');
  const optimise = el('input');
  optimise.id = 'optimise';
  optimise.type = 'checkbox';
  optimise.checked = true;
  optimise.addEventListener('change', () => actions.onAction('optimise'));
  optimiseLabel.append(optimise, el('span', '', 'Optimise'), el('kbd', '', 'O'));
  optimiseLabel.title = 'Automatically select numerical detail. Turn off to experiment with the saved manual values.';
  dockHeading.append(optimiseLabel);

  const dockControls = el('div', 'dock-controls');
  const sceneField = el('div', 'scene-field');
  const sceneLabel = el('label', 'control-label', 'Shape family');
  sceneLabel.htmlFor = 'explorer-scene';
  const scene = el('select');
  scene.id = 'explorer-scene';
  for (const definition of SCENES) {
    const option = el('option', '', definition.label);
    option.value = definition.id;
    scene.append(option);
  }
  scene.addEventListener('change', () => actions.onShape(createConfig(scene.value as SceneId).shape));
  const sceneDescription = el('p', 'control-help');
  sceneField.append(sceneLabel, scene, sceneDescription);

  function range(
    id: string,
    labelText: string,
    min: number,
    max: number,
    step: number,
    helpText: string,
    onInput: (value: number) => void,
    shortcut?: 1 | 2 | 3,
  ): RangeControl {
    const element = el('div', 'range-control');
    const heading = el('div', 'range-heading');
    const label = el('label', 'control-label', labelText);
    label.htmlFor = id;
    if (shortcut !== undefined) {
      label.prepend(el('kbd', '', String(shortcut)), document.createTextNode(' '));
      element.dataset.control = String(shortcut);
      element.addEventListener('pointerdown', () => actions.onSelectControl(shortcut));
    }
    const output = el('output', 'control-value');
    output.htmlFor.add(id);
    heading.append(label, output);
    const input = el('input');
    input.type = 'range';
    input.id = id;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    const help = el('p', 'control-help', helpText);
    help.id = id + '-help';
    input.setAttribute('aria-describedby', help.id);
    const effective = el('p', 'effective-value');
    input.addEventListener('input', () => {
      if (Number.isFinite(input.valueAsNumber)) onInput(input.valueAsNumber);
    });
    if (shortcut !== undefined) {
      input.addEventListener('focus', () => actions.onSelectControl(shortcut));
    }
    element.append(heading, input, help, effective);
    return { element, input, label, output, help, effective };
  }

  const shape = range('shape-parameter', 'Power', 2, 16, 1, '', (value) => {
    const definition = shapeControl(config.shape);
    if (definition) actions.onShape({ ...config.shape, [definition.key]: value } as Shape);
  }, 1);
  const epsilon = range(
    'hit-epsilon', 'Hit tolerance ε', 0, EPSILON_STEPS.length - 1, 1,
    'How close counts as a surface hit.',
    (value) => actions.onPatch({ epsilon: EPSILON_STEPS[Math.round(value)] ?? config.epsilon }), 2,
  );
  const iterations = range(
    'orbit-iterations', 'Orbit iterations', 4, 256, 1,
    'How many times to repeat the rule.',
    (value) => actions.onPatch({ iterations: value }), 3,
  );
  const colourField = el('div', 'colour-field');
  const colourLabel = el('label', 'control-label', 'Colour shows');
  colourLabel.htmlFor = 'colour-mode';
  const colour = el('select');
  colour.id = 'colour-mode';
  for (const [value, label] of [
    ['beauty', 'Surface & light'],
    ['iterations', 'Iterations'],
    ['march-steps', 'Ray-marching work'],
  ]) {
    const option = el('option', '', label);
    option.value = value ?? 'beauty';
    colour.append(option);
  }
  colour.addEventListener('change', () => actions.onPatch({ colourMode: colour.value as ExhibitConfig['colourMode'] }));
  const colourHelp = el('p', 'control-help', 'See the picture, or the work behind it. Purple marks an unresolved ray.');
  colourField.append(colourLabel, colour, colourHelp);
  dockControls.append(sceneField, shape.element, epsilon.element, iterations.element, colourField);
  dock.append(dockHeading, dockControls);

  const presenter = el('aside', 'presenter-panel');
  presenter.id = 'presenter-settings';
  presenter.hidden = true;
  presenter.setAttribute('aria-labelledby', 'presenter-title');
  const presenterHeading = el('div', 'panel-heading');
  const presenterTitle = el('h2', '', 'Presenter settings');
  presenterTitle.id = 'presenter-title';
  const close = button('Close', () => {
    setPresenterOpen(false);
    settings.focus();
  });
  presenterHeading.append(presenterTitle, close);
  presenter.append(presenterHeading, el('p', 'panel-intro', 'Fine-tune the experiment. The view keeps refining while these controls are open.'));

  const numericControls: Array<{
    key: 'marchSteps' | 'stepFraction' | 'bounces' | 'roughness' | 'exposure' | 'lightIntensity' | 'environmentIntensity';
    control: RangeControl;
    automatic: boolean;
  }> = [];
  function group(titleText: string, description: string): HTMLElement {
    const section = el('section', 'presenter-group');
    section.append(el('h3', '', titleText), el('p', 'control-help', description));
    presenter.append(section);
    return section;
  }
  function numeric(
    section: HTMLElement,
    key: (typeof numericControls)[number]['key'],
    label: string,
    min: number,
    max: number,
    step: number,
    help: string,
    automatic = false,
  ): void {
    const control = range('presenter-' + key, label, min, max, step, help, (value) => actions.onPatch({ [key]: value }));
    section.append(control.element);
    numericControls.push({ key, control, automatic });
  }
  const geometry = group('Finding the surface', 'Optimise manages the numerical settings. Switch it off to use the saved manual values.');
  numeric(geometry, 'marchSteps', 'March budget', 32, 768, 16, 'Maximum steps along a ray.', true);
  numeric(geometry, 'stepFraction', 'Step fraction', 0.1, 1, 0.05, 'The fraction of the measured distance used for the next step.', true);
  const light = group('Light and material', 'Lighting continues to accumulate in both automatic and manual modes.');
  numeric(light, 'bounces', 'Surface interactions', 1, 8, 1, 'Maximum surface interactions per light path.');
  numeric(light, 'roughness', 'Roughness', 0.05, 1, 0.05, 'Higher values spread reflections more broadly.');
  numeric(light, 'exposure', 'Exposure', 0.1, 4, 0.1, 'Display brightness.');
  numeric(light, 'lightIntensity', 'Light intensity', 0, 8, 0.1, 'Strength of the main light.');
  numeric(light, 'environmentIntensity', 'Environment light', 0, 3, 0.05, 'Light arriving from the surrounding environment.');
  const paletteGroup = group('Surface colours', 'Colour comes from the iteration; lighting is calculated separately.');
  const paletteRow = el('div', 'palette-row');
  const paletteInputs = [0, 1, 2].map((index) => {
    const label = el('label', 'palette-stop');
    label.append(el('span', '', ['Base', 'Middle', 'Accent'][index]));
    const input = el('input');
    input.type = 'color';
    input.setAttribute('aria-label', ['Base colour', 'Middle colour', 'Accent colour'][index] ?? 'Palette colour');
    input.addEventListener('input', () => {
      const next: [string, string, string] = [...config.palette];
      next[index] = input.value;
      actions.onPatch({ palette: next });
    });
    label.append(input);
    paletteRow.append(label);
    return input;
  });
  paletteGroup.append(paletteRow);
  const precisionGroup = group('Close-up exploration', 'Extra arithmetic precision can reveal finer detail in supported scenes.');
  const deep = button('Enable deep precision', () => actions.onAction('deep'), 'G');
  deep.setAttribute('aria-pressed', 'false');
  const precisionStatus = el('p', 'control-help');
  precisionGroup.append(deep, precisionStatus);
  const presenterFooter = el('div', 'presenter-footer');
  presenterFooter.append(button('Save image', () => actions.onAction('save')), button('Open teaching view', () => actions.onAction('teaching')));
  presenter.append(presenterFooter);

  const demoHint = button('Show controls', () => actions.onAction('demo'), 'M', 'demo-hint');
  demoHint.hidden = true;
  const overlay = el('section', 'render-overlay');
  overlay.hidden = true;
  const overlayCard = el('div', 'overlay-card');
  const overlayTitle = el('h2');
  const overlayMessage = el('p');
  const reload = button('Reload', () => document.defaultView?.location.reload());
  overlayCard.append(el('span', 'overlay-mark'), overlayTitle, overlayMessage, reload);
  overlay.append(overlayCard);
  shell.append(header, status, gestureHint, reticle, dock, presenter, demoHint, overlay);
  root.replaceChildren(shell);

  // Reserve real space for the dock so the home shape is not hidden behind it.
  // The renderer reads this canvas's bounds for the projection and pixel size.
  function measureViewport(): void {
    const clearance = demoActive ? 0 : Math.max(0, shell.getBoundingClientRect().bottom - dock.getBoundingClientRect().top + 14);
    shell.style.setProperty('--dock-clearance', clearance + 'px');
  }
  const dockResize = new ResizeObserver(measureViewport);
  dockResize.observe(dock);
  measureViewport();

  function setPresenterOpen(open: boolean): void {
    presenterOpen = open;
    presenter.hidden = !open;
    settings.setAttribute('aria-expanded', String(open));
  }
  function updateOverlay(): void {
    const message = error ?? loading;
    overlay.hidden = message === null;
    overlay.dataset.kind = error !== null ? 'error' : 'loading';
    overlay.setAttribute('role', error !== null ? 'alert' : 'status');
    canvas.setAttribute('aria-busy', String(loading !== null && error === null));
    setText(overlayTitle, error !== null ? 'This view is unavailable' : 'Preparing your explorer');
    setText(overlayMessage, message ?? '');
    reload.hidden = error === null;
  }
  function update(state: ExplorerViewState): void {
    config = state.config;
    const definition = getScene(config.shape.kind);
    const control = shapeControl(config.shape);
    setText(title, definition.label);
    setText(formula, FORMULAS[config.shape.kind]);
    setText(sceneDescription, definition.description);
    scene.value = config.shape.kind;
    colour.value = config.colourMode;
    optimise.checked = config.optimise;
    demoActive = state.demo;
    shell.dataset.demo = String(state.demo);
    demoHint.hidden = !state.demo;
    if (state.demo) setPresenterOpen(false);
    setButtonLabel(freeze, state.frozen ? 'Unfreeze' : 'Freeze');
    freeze.setAttribute('aria-pressed', String(state.frozen));
    setText(stage, state.status);
    setText(stats, (state.moving && state.fps > 0 ? Math.round(state.fps) + ' fps · ' : '') + count(state.samples) + (state.samples === 1 ? ' lighting pass' : ' lighting passes'));
    setText(precisionStatus, state.policy === null ? 'Preparing precision information.' : 'Active arithmetic: ' + state.policy.precision);
    deep.disabled = !definition.deep;
    deep.setAttribute('aria-pressed', String(state.deep));
    setButtonLabel(deep, state.deep ? 'Leave deep precision' : 'Enable deep precision');
    shape.element.hidden = control === null;
    if (control !== null) {
      const labelText = control.label;
      if (shape.label.dataset.label !== labelText) {
        shape.label.replaceChildren(el('kbd', '', '1'), document.createTextNode(' ' + labelText));
        shape.label.dataset.label = labelText;
      }
      shape.input.min = String(control.min);
      shape.input.max = String(control.max);
      shape.input.step = String(control.step);
      const value = Number((config.shape as unknown as Record<string, unknown>)[control.key]);
      setInputValue(shape.input, value);
      setText(shape.output, scientific(value));
      setText(shape.help, control.help);
    }
    const epsilonIndex = EPSILON_STEPS.reduce((nearest, value, index) =>
      Math.abs(Math.log10(value / config.epsilon)) < Math.abs(Math.log10((EPSILON_STEPS[nearest] ?? config.epsilon) / config.epsilon)) ? index : nearest, 0);
    setInputValue(epsilon.input, epsilonIndex);
    epsilon.input.setAttribute('aria-valuetext', scientific(config.epsilon));
    setText(epsilon.output, scientific(config.epsilon));
    epsilon.input.disabled = config.optimise;
    setText(epsilon.effective, state.policy
      ? (config.optimise ? 'Automatic · ' : 'Effective · ') + scientific(state.policy.epsilon)
      : config.optimise ? 'Automatic' : 'Manual');
    iterations.element.hidden = config.shape.kind !== 'mandelbulb' && config.shape.kind !== 'mandelbox';
    setInputValue(iterations.input, config.iterations);
    setText(iterations.output, String(config.iterations));
    iterations.input.disabled = config.optimise;
    setText(iterations.effective, config.optimise && state.policy ? 'Automatic · ' + state.policy.iterations : '');
    for (const item of [shape, epsilon, iterations]) {
      item.element.dataset.selected = String(item.element.dataset.control === String(state.selectedControl));
      if (lastSelectedControl !== null && lastSelectedControl !== state.selectedControl && !item.element.hidden && item.element.dataset.selected === 'true') {
        item.element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    lastSelectedControl = state.selectedControl;
    for (const { key, control: numericControl, automatic } of numericControls) {
      setInputValue(numericControl.input, config[key]);
      setText(numericControl.output, scientific(config[key]));
      numericControl.input.disabled = automatic && config.optimise;
      const effective = key === 'marchSteps' ? state.policy?.marchSteps : key === 'stepFraction' ? state.policy?.stepFraction : undefined;
      setText(numericControl.effective, automatic && config.optimise && effective !== undefined ? 'Automatic · ' + scientific(effective) : '');
    }
    paletteInputs.forEach((input, index) => setInputValue(input, config.palette[index] ?? '#000000'));
    canvas.setAttribute('aria-label', 'Interactive ' + definition.label + ' explorer. Click to move the camera.');
    measureViewport();
  }
  return {
    canvas,
    update,
    setPresenterOpen,
    setError(message) { error = message; updateOverlay(); },
    setLoading(message) { loading = message; updateOverlay(); },
    dispose() { dockResize.disconnect(); shell.remove(); },
  };
}
