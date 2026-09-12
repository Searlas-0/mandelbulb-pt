import type { SceneId, TeachingViewState, TraceEventKind } from '../exhibit/types';
import { getScene, SCENES } from '../scenes';
import { count, createDOM, scientific, setButtonLabel, setText } from './dom';
import type { TeachingActions, TeachingUI } from './types';

const EVENT_COPY: Record<TraceEventKind, { title: string; explanation: string }> = {
  march: { title: 'Measure. Advance. Repeat.', explanation: 'Measure the distance at this point, then move along the ray.' },
  refine: { title: 'Narrow down the hit', explanation: 'Refine the crossing before accepting a surface hit.' },
  hit: { title: 'The ray found a surface', explanation: 'The surface position and normal now determine how light scatters.' },
  shadow: { title: 'Can this point see the light?', explanation: 'A shadow ray checks whether another surface blocks the light.' },
  bounce: { title: 'Choose the next direction', explanation: 'Sample a new direction using the material at this surface.' },
  contribution: { title: 'Add a little light', explanation: 'This contribution becomes part of the pixel’s running average.' },
  miss: { title: 'The ray reached the environment', explanation: 'A ray that misses the object can receive light from its surroundings.' },
  limit: { title: 'The calculation reached a limit', explanation: 'A finite work or numerical limit stopped this ray.' },
  end: { title: 'One path. One sample.', explanation: 'Average many light paths to reveal the final image.' },
};

export function createTeachingUI(root: HTMLElement, actions: TeachingActions): TeachingUI {
  const document = root.ownerDocument;
  const { el, button } = createDOM(document);
  const shell = el('main', 'teaching exhibit-screen');
  const canvas = el('canvas', 'scene-canvas observer-canvas');
  canvas.id = 'observer-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Observer view of the fixed camera and its light paths. Click to move the observer.');
  const header = el('header', 'screen-header');
  const identity = el('div', 'identity');
  identity.append(
    el('p', 'eyebrow', 'From distance to light'),
    el('h1', '', 'Follow a ray'),
    el('p', 'identity-formula', 'One picture, many small calculations.'),
  );
  const toolbar = el('nav', 'toolbar');
  toolbar.setAttribute('aria-label', 'Demonstration tools');
  const sceneLabel = el('label', 'teaching-scene-field');
  sceneLabel.append(el('span', 'control-label', 'Teaching scene'));
  const scene = el('select');
  scene.id = 'teaching-scene';
  scene.setAttribute('aria-label', 'Teaching scene');
  for (const definition of SCENES) {
    const option = el('option', '', definition.label);
    option.value = definition.id;
    scene.append(option);
  }
  scene.addEventListener('change', () => actions.onScene(scene.value as SceneId));
  sceneLabel.append(scene);
  toolbar.append(sceneLabel, button('Home observer', () => actions.onAction('home')), button('Clear image', () => actions.onAction('restart')));
  header.append(identity, toolbar);

  const imagePanel = el('figure', 'teaching-image-panel');
  const imageHeading = el('figcaption');
  imageHeading.append(el('span', 'eyebrow', 'The fixed camera sees'), el('h2', '', 'An image taking shape'));
  const imageFrame = el('div', 'teaching-image-frame');
  const imageCanvas = el('canvas', 'teaching-image');
  imageCanvas.id = 'teaching-image';
  imageCanvas.width = 64;
  imageCanvas.height = 36;
  imageCanvas.setAttribute('role', 'img');
  imageCanvas.setAttribute('aria-label', 'Image built by averaging the recorded light paths');
  imageFrame.append(imageCanvas);
  const sampleRow = el('div', 'image-sample-row');
  const imageSamples = el('span', '', '0 image samples');
  const pixelSamples = el('span', '', '0 at this pixel');
  sampleRow.append(imageSamples, pixelSamples);
  imagePanel.append(imageHeading, imageFrame, sampleRow, el('p', 'control-help', '64 × 36 pixels. Each completed path adds a sample.'));

  const inspection = el('section', 'teaching-inspector');
  inspection.setAttribute('aria-label', 'Current ray calculation');
  const eventBadge = el('p', 'event-badge', 'Preparing a ray');
  const eventTitle = el('h2', '', 'Look behind the picture');
  const explanation = el('p', 'event-explanation', 'Move around the fixed camera to see where its rays travel.');
  const estimator = el('p', 'estimator-note');
  const values = el('dl', 'event-values');
  function value(label: string): HTMLElement {
    const term = el('dt', '', label);
    const description = el('dd', '', '—');
    values.append(term, description);
    return description;
  }
  const distance = value('Measured distance');
  const advance = value('Next step');
  const epsilon = value('Hit tolerance ε');
  const interaction = value('Surface interaction');
  const orbit = el('p', 'orbit-status');
  const orbitThreshold = el('p', 'orbit-threshold');
  const radiance = el('div', 'radiance-values');
  const contributionRow = el('p');
  const contribution = el('span', 'rgb-value', '(0, 0, 0)');
  contributionRow.append(el('span', '', 'This path'), contribution);
  const averageRow = el('p');
  const average = el('span', 'rgb-value', '(0, 0, 0)');
  averageRow.append(el('span', '', 'Pixel average'), average);
  radiance.append(el('h3', '', 'Light in the selected pixel'), contributionRow, averageRow);
  const legend = el('div', 'path-legend');
  for (const [kind, label] of [['primary', 'Camera ray'], ['shadow', 'Light visibility'], ['bounce', 'Scattered path']]) {
    const item = el('span', 'legend-item');
    item.append(el('i', 'legend-line legend-' + kind), document.createTextNode(label ?? ''));
    legend.append(item);
  }
  inspection.append(eventBadge, eventTitle, explanation, estimator, values, orbit, orbitThreshold, radiance, legend);

  const playback = el('footer', 'playback-bar');
  const playbackStatus = el('div', 'playback-status');
  const status = el('p', 'status-label', 'Preparing the demonstration');
  const observerHint = el('p', 'control-help', 'Click the scene to move the observer. The source camera stays fixed.');
  playbackStatus.append(status, observerHint);
  const playbackControls = el('nav', 'playback-controls');
  playbackControls.setAttribute('aria-label', 'Path playback');
  const pause = button('Pause', () => actions.onAction('pause'), 'Space', 'button-accent');
  pause.setAttribute('aria-pressed', 'false');
  const step = button('Step', () => actions.onAction('step'));
  step.title = 'Advance one event while paused';
  const replay = button('Replay path', () => actions.onAction('replay'));
  const speedGroup = el('div', 'speed-controls');
  const speed = el('output', 'speed-value', '1×');
  speed.setAttribute('aria-label', 'Playback speed');
  speedGroup.append(
    button('Slower', () => actions.onAction('slower'), '['),
    speed,
    button('Faster', () => actions.onAction('faster'), ']'),
  );
  playbackControls.append(pause, step, replay, speedGroup, button('Slow / fast', () => actions.onAction('toggle-speed'), 'T'));
  playback.append(playbackStatus, playbackControls);
  const reticle = el('span', 'reticle observer-reticle');
  reticle.setAttribute('aria-hidden', 'true');
  shell.append(canvas, header, imagePanel, inspection, reticle, playback);
  root.replaceChildren(shell);

  function update(state: TeachingViewState): void {
    scene.value = state.scene;
    const definition = getScene(state.scene);
    setButtonLabel(pause, state.paused ? 'Play' : 'Pause');
    pause.setAttribute('aria-pressed', String(state.paused));
    step.disabled = !state.paused;
    setText(speed, scientific(state.speed) + '×');
    setText(status, state.status);
    setText(imageSamples, count(state.samples) + (state.samples === 1 ? ' image sample' : ' image samples'));
    setText(pixelSamples, count(state.pixelSamples) + (state.pixelSamples === 1 ? ' sample here' : ' samples here'));
    setText(contribution, '(' + state.contribution.map(scientific).join(', ') + ')');
    setText(average, '(' + state.average.map(scientific).join(', ') + ')');
    const event = state.event;
    const isOrbit = state.scene === 'mandelbulb' || state.scene === 'mandelbox';
    orbit.hidden = !isOrbit || event === null;
    orbitThreshold.hidden = !isOrbit;
    // Fixed escape radii used by the bulb uniforms and Mandelbox field.
    setText(orbitThreshold, 'Orbit escape test: ‖z‖ > ' + (state.scene === 'mandelbox' ? '32' : '4') + '.');
    if (event === null) {
      delete eventBadge.dataset.kind;
      setText(eventBadge, 'Waiting for a path');
      setText(eventTitle, 'Look behind the picture');
      setText(explanation, 'Move around the fixed camera to see where its rays travel.');
      for (const field of [distance, advance, epsilon, interaction]) setText(field, '—');
    } else {
      const copy = EVENT_COPY[event.kind];
      setText(eventBadge, event.kind === 'shadow' ? 'Visibility test' : 'Path event · ' + event.kind);
      setText(eventTitle, copy.title);
      setText(explanation, copy.explanation);
      eventBadge.dataset.kind = event.kind;
      setText(distance, scientific(event.radius));
      setText(advance, scientific(event.advance));
      setText(epsilon, scientific(event.epsilon));
      setText(interaction, String(event.bounce + 1));
      const orbitCount = count(event.iterations) + (event.iterations === 1 ? ' iteration' : ' iterations');
      setText(orbit, event.classification < 0
        ? 'Numerical limit · ' + orbitCount
        : event.classification === 1 ? 'Orbit escaped after ' + orbitCount : 'No escape within ' + orbitCount);
    }
    const estimatorText = definition.estimator === 'exact-distance'
      ? 'The halo shows the exact distance to the surface.'
      : definition.estimator === 'distance-bound'
        ? 'The halo shows a conservative distance bound.'
        : 'The halo shows a distance estimate, not a guaranteed empty sphere.';
    setText(estimator, estimatorText);
  }

  return { canvas, imageCanvas, update, dispose() { shell.remove(); } };
}
