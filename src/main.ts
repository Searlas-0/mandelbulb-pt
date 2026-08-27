import './styles.css';

import { CameraController } from './camera';
import {
  ApplicationStateStore,
  computeRenderResolution,
  createStateFromPreset,
  RenderModeController,
  stepFlightRenderScale,
  type FlightRenderScale,
  type PresetId,
  type RenderResolution,
  type Telemetry,
} from './state';
import {
  RendererUnavailableError,
  WebGPURenderer,
  type RenderFrameResult,
  type RendererStatus,
} from './renderer';
import { createExhibitUI } from './ui';

const app = document.querySelector<HTMLElement>('#app');

if (!app) {
  throw new Error('Application root was not found.');
}

const initialState = createStateFromPreset('classic');
const store = new ApplicationStateStore(initialState);
const modeController = new RenderModeController({ initialMode: 'converging' });
const canvas = document.createElement('canvas');
canvas.tabIndex = 0;

let renderer: WebGPURenderer | null = null;
let initializationToken = 0;
let frameHandle: number | null = null;
let renderInFlight = false;
let renderRequested = true;
let capturePaused = false;
let gpuPaused = false;
let disposed = false;
let lastFrameAt = performance.now();
let smoothedFrameMs = 0;
let flightScale: FlightRenderScale = 0.5;
let slowFlightFrames = 0;
let fastFlightFrames = 0;
let scaleCooldownUntil = 0;
const idleWaiters = new Set<() => void>();

const ui = createExhibitUI({
  root: app,
  canvas,
  initialState,
  callbacks: {
    onSettingsPatch(patch): void {
      const invalidation = store.patchSettings(patch);
      if (invalidation === 'accumulation') {
        markInteraction();
      } else {
        scheduleFrame();
      }
    },
    onPresetSelect(presetId): void {
      selectPreset(presetId);
    },
    onResetCamera(): void {
      markInteraction();
      cameraController.reset();
    },
    onResetPreset(presetId): void {
      selectPreset(presetId);
    },
    onSaveImage: saveCurrentImage,
    onInteractionEnd: scheduleFrame,
    onPanelVisibilityChange(): void {
      scheduleFrame();
    },
  },
});

const cameraController = new CameraController(canvas, {
  initialState: initialState.camera,
  resetState: initialState.camera,
  getFovDegrees: () => store.state.settings.fovDegrees,
  onInteraction: markInteraction,
  onChange(camera): void {
    store.setCamera(camera);
  },
});

const unsubscribeStore = store.subscribe((change) => {
  ui.setState(change.state);

  if (change.source === 'preset') {
    cameraController.setState(change.state.camera, true);
  }

  if (change.invalidation === 'accumulation') {
    renderer?.invalidate();
  }

  scheduleFrame();
});

const resizeObserver = new ResizeObserver(() => {
  markInteraction();
});
resizeObserver.observe(canvas);

const lifecycle = new AbortController();
document.addEventListener(
  'visibilitychange',
  () => {
    if (document.hidden) {
      cancelScheduledFrame();
      return;
    }

    lastFrameAt = performance.now();
    scheduleFrame();
  },
  { signal: lifecycle.signal },
);
window.addEventListener('resize', markInteraction, { signal: lifecycle.signal });
window.addEventListener('pagehide', disposeApplication, {
  once: true,
  signal: lifecycle.signal,
});

ui.setOverlay({
  kind: 'loading',
  title: 'Building the light transport pipeline',
  message: 'Compiling the Mandelbulb distance estimator and path tracer on your GPU.',
});

void initializeRenderer();

function selectPreset(presetId: PresetId): void {
  markInteraction();
  store.selectPreset(presetId);
}

function markInteraction(): void {
  const transition = modeController.markInteraction();
  if (transition.resetAccumulation) {
    renderer?.invalidate();
  }
  scheduleFrame();
}

function scheduleFrame(): void {
  renderRequested = true;
  if (
    disposed ||
    capturePaused ||
    gpuPaused ||
    document.hidden ||
    renderer === null ||
    renderInFlight ||
    frameHandle !== null
  ) {
    return;
  }

  frameHandle = window.requestAnimationFrame((timestamp) => {
    frameHandle = null;
    void renderFrame(timestamp);
  });
}

function cancelScheduledFrame(): void {
  if (frameHandle !== null) {
    window.cancelAnimationFrame(frameHandle);
    frameHandle = null;
  }
}

async function renderFrame(timestamp: number): Promise<void> {
  const activeRenderer = renderer;
  if (
    !activeRenderer ||
    disposed ||
    capturePaused ||
    gpuPaused ||
    document.hidden ||
    renderInFlight
  ) {
    return;
  }

  renderInFlight = true;
  renderRequested = false;
  const deltaSeconds = Math.min(0.1, Math.max(0, (timestamp - lastFrameAt) / 1_000));
  lastFrameAt = timestamp;

  try {
    cameraController.update(deltaSeconds);
    const modeUpdate = modeController.update(timestamp);
    if (modeUpdate.resetAccumulation) {
      activeRenderer.invalidate();
    }

    const state = store.state;
    const resolution = resolutionFor(modeUpdate.mode);
    activeRenderer.resize(resolution.width, resolution.height);

    const result = await activeRenderer.renderFrame({
      camera: state.camera,
      settings: state.settings,
      mode: modeUpdate.mode,
    });

    if (activeRenderer !== renderer || disposed) {
      return;
    }

    canvas.dataset.rendered = String(result.submitted || canvas.dataset.rendered === 'true');
    canvas.dataset.mode = result.mode;
    canvas.dataset.samples = String(result.samples);
    updateTelemetry(result, resolution);
    updateFlightQuality(result, timestamp);

    const latestSettings = store.state.settings;
    const shouldContinue =
      renderRequested ||
      modeController.mode === 'flight' ||
      (modeController.mode === 'converging' && result.samples < latestSettings.maxSamples);

    if (shouldContinue) {
      renderRequested = true;
    }
  } catch (error) {
    if (!gpuPaused && activeRenderer === renderer) {
      showRenderError(error);
    }
  } finally {
    renderInFlight = false;
    resolveIdleWaiters();
    if (renderRequested) {
      scheduleFrame();
    }
  }
}

function resolutionFor(mode = modeController.mode): RenderResolution {
  return computeRenderResolution({
    cssWidth: canvas.clientWidth || window.innerWidth || 1,
    cssHeight: canvas.clientHeight || window.innerHeight || 1,
    devicePixelRatio: window.devicePixelRatio || 1,
    mode,
    flightScale,
  });
}

function updateTelemetry(result: RenderFrameResult, resolution: RenderResolution): void {
  if (result.submitted && result.gpuLatencyMs > 0) {
    smoothedFrameMs =
      smoothedFrameMs === 0
        ? result.gpuLatencyMs
        : smoothedFrameMs * 0.82 + result.gpuLatencyMs * 0.18;
  }

  const telemetry: Telemetry = {
    mode: result.mode,
    completedFrameMs: smoothedFrameMs,
    fps: smoothedFrameMs > 0 ? 1_000 / smoothedFrameMs : 0,
    renderWidth: result.width,
    renderHeight: result.height,
    renderScale: resolution.renderScale,
    minimumSamples: result.samples,
  };
  ui.setTelemetry(telemetry);
}

function updateFlightQuality(result: RenderFrameResult, timestamp: number): void {
  if (result.mode !== 'flight' || !result.submitted || timestamp < scaleCooldownUntil) {
    if (result.mode !== 'flight') {
      slowFlightFrames = 0;
      fastFlightFrames = 0;
    }
    return;
  }

  if (result.gpuLatencyMs > 32) {
    slowFlightFrames += 1;
    fastFlightFrames = 0;
  } else if (result.gpuLatencyMs < 14) {
    fastFlightFrames += 1;
    slowFlightFrames = 0;
  } else {
    slowFlightFrames = 0;
    fastFlightFrames = 0;
  }

  const previousScale = flightScale;
  if (slowFlightFrames >= 3) {
    flightScale = stepFlightRenderScale(flightScale, 'down');
  } else if (fastFlightFrames >= 40) {
    flightScale = stepFlightRenderScale(flightScale, 'up');
  }

  if (flightScale !== previousScale) {
    slowFlightFrames = 0;
    fastFlightFrames = 0;
    scaleCooldownUntil = timestamp + 750;
    renderer?.invalidate();
    renderRequested = true;
  }
}

async function initializeRenderer(): Promise<void> {
  const token = ++initializationToken;
  cancelScheduledFrame();
  renderer?.dispose();
  renderer = null;
  gpuPaused = true;
  ui.setTelemetry(null);
  ui.setOverlay({
    kind: 'loading',
    title: 'Building the light transport pipeline',
    message: 'Compiling the Mandelbulb distance estimator and path tracer on your GPU.',
  });

  if (!WebGPURenderer.isSupported()) {
    showUnsupported(
      'WebGPU is not exposed by this browser. Use a current GPU-accelerated browser and then retry.',
    );
    return;
  }

  try {
    const nextRenderer = await WebGPURenderer.create(canvas, {
      powerPreference: 'high-performance',
      onStatus: (status) => {
        if (token === initializationToken) {
          handleRendererStatus(status);
        }
      },
    });

    if (token !== initializationToken || disposed) {
      nextRenderer.dispose();
      return;
    }

    renderer = nextRenderer;
    gpuPaused = false;
    modeController.forceConverging();
    nextRenderer.invalidate();
    canvas.dataset.renderer = 'ready';
    ui.setOverlay({ kind: 'hidden' });
    lastFrameAt = performance.now();
    scheduleFrame();
  } catch (error) {
    if (token !== initializationToken || disposed) {
      return;
    }

    if (error instanceof RendererUnavailableError) {
      showUnsupported(error.message);
    } else {
      showRenderError(error);
    }
  }
}

function handleRendererStatus(status: RendererStatus): void {
  switch (status.type) {
    case 'ready':
    case 'recovered':
      gpuPaused = false;
      ui.setOverlay({ kind: 'hidden' });
      scheduleFrame();
      break;
    case 'device-lost':
    case 'recovering':
      gpuPaused = true;
      cancelScheduledFrame();
      ui.setOverlay({
        kind: 'loading',
        title: 'Reconnecting to the GPU',
        message: 'The graphics device changed or restarted. The exhibit will resume automatically.',
        detail: status.type === 'device-lost' ? status.message : undefined,
      });
      break;
    case 'error':
      showRenderError(status.error);
      break;
  }
}

function showUnsupported(detail: string): void {
  gpuPaused = true;
  canvas.dataset.renderer = 'unsupported';
  ui.setOverlay({
    kind: 'unsupported',
    title: 'A WebGPU-capable browser is required',
    message: 'This live exhibit performs the distance estimation and light transport directly on your GPU.',
    detail,
    actionLabel: 'Retry detection',
    onAction: initializeRenderer,
  });
}

function showRenderError(error: unknown): void {
  gpuPaused = true;
  cancelScheduledFrame();
  const detail = error instanceof Error ? error.message : String(error);
  canvas.dataset.renderer = 'error';
  ui.setOverlay({
    kind: 'error',
    title: 'The renderer stopped',
    message: 'The GPU pipeline could not complete the current frame.',
    detail,
    actionLabel: 'Restart renderer',
    onAction: initializeRenderer,
  });
}

async function saveCurrentImage(): Promise<void> {
  const activeRenderer = renderer;
  if (!activeRenderer || gpuPaused) {
    throw new Error('The renderer is not ready yet.');
  }

  capturePaused = true;
  cancelScheduledFrame();

  try {
    await waitForRenderLoopIdle();
    if (activeRenderer !== renderer) {
      throw new Error('The renderer changed while preparing the image.');
    }

    const snapshot = store.state;
    const telemetry = activeRenderer.telemetry;
    const needsCompleteSample =
      telemetry.mode === 'converging' &&
      (telemetry.samples === 0 ||
        (telemetry.phase !== 0 && telemetry.samples < snapshot.settings.maxSamples));
    if (needsCompleteSample) {
      const resolution = resolutionFor('converging');
      activeRenderer.resize(resolution.width, resolution.height);
      let result: RenderFrameResult;
      let remainingPhases = 4;
      do {
        result = await activeRenderer.renderFrame({
          camera: snapshot.camera,
          settings: snapshot.settings,
          mode: 'converging',
        });
        updateTelemetry(result, resolution);
        remainingPhases -= 1;
      } while (
        remainingPhases > 0 &&
        result.reason !== 'sample-limit' &&
        (result.phase !== 0 || result.samples === 0)
      );
    }

    const blob = await activeRenderer.capturePng({ exposure: snapshot.settings.exposure });
    downloadBlob(blob, imageFilename(snapshot.activePreset, activeRenderer.sampleCount));
  } finally {
    capturePaused = false;
    scheduleFrame();
  }
}

function waitForRenderLoopIdle(): Promise<void> {
  if (!renderInFlight) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    idleWaiters.add(resolve);
  });
}

function resolveIdleWaiters(): void {
  for (const resolve of idleWaiters) {
    resolve();
  }
  idleWaiters.clear();
}

function imageFilename(presetId: PresetId | null, samples: number): string {
  const scene = presetId ?? 'custom';
  const sampleLabel = samples > 0 ? `-${samples}spp` : '-preview';
  return `mandelbulb-${scene}${sampleLabel}.png`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function disposeApplication(): void {
  if (disposed) {
    return;
  }

  disposed = true;
  initializationToken += 1;
  cancelScheduledFrame();
  lifecycle.abort();
  resizeObserver.disconnect();
  unsubscribeStore();
  cameraController.dispose();
  renderer?.dispose();
  renderer = null;
  ui.destroy();
  resolveIdleWaiters();
}

if (import.meta.hot) {
  import.meta.hot.dispose(disposeApplication);
}
