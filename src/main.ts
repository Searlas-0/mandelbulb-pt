import './styles.css';

import {
  addVec3,
  applyWheelScaleGesture,
  CameraController,
  centerRayPoint,
  getCameraPose,
  exactVec3FromNumber,
  legacyCameraToV2,
  MIN_LOG2_DISTANCE,
  numberToDyadic,
  proximitySpeedScale,
  resolveSlidingCollision,
  retargetCamera,
  scaleVec3,
  subtractVec3,
  type CameraScaleGesture,
} from './camera';
import {
  AppliedCameraPathRecorderV2,
  cameraPathV2ToV1,
  createOrbitShot,
  createPanShot,
  createZoomShot,
  MAX_CAMERA_PATH_DURATION_SECONDS,
  MAX_CAMERA_PATH_SETTLING_SECONDS,
  type CameraPathSceneSnapshotV2,
  type CameraPathV1,
  type CameraPathV2,
} from './animation';
import {
  encodeCameraPathToWebM,
  getOfflineResolution,
  type OfflineRenderProgress,
  type WebMCodec,
  type WebMEncodingProgress,
} from './offline';
import {
  ApplicationStateStore,
  binaryScaleApproximate,
  binaryScaleLog2,
  computeRenderResolution,
  createStateFromPreset,
  RenderModeController,
  stepFlightRenderScale,
  type FlightRenderScale,
  type CameraState,
  type ApplicationState,
  type PresetId,
  type RenderResolution,
  type Telemetry,
} from './state';
import {
  createGeometrySignature,
  minimumResolvableDistance,
  RendererUnavailableError,
  WebGPURenderer,
  type RenderFrameResult,
  type RendererStatus,
} from './renderer';
import { createExhibitUI } from './ui';
import type { AnimationStudioRenderRequest } from './ui/types';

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
let flightScale: FlightRenderScale = 0.75;
let slowFlightFrames = 0;
let fastFlightFrames = 0;
let scaleCooldownUntil = 0;
let lastPickedGeometrySignature = '';
let latestSurfacePlane: {
  point: [number, number, number];
  normal: [number, number, number];
} | null = null;
let dollyMinimumLog2Distance = MIN_LOG2_DISTANCE;
let cameraPathRecorder: AppliedCameraPathRecorderV2 | null = null;
let cameraPathRecordingStartedAt = 0;
let cameraPathRecordingTimer: number | null = null;
let cameraPathKeyframeCount = 0;
let cameraPathSettlingStartedAt = 0;
let cameraPathSettledFrames = 0;
let recordedCameraPath: CameraPathV2 | null = null;
let recordedApplicationState: ApplicationState | null = null;
let animationAbortController: AbortController | null = null;
let animationProgressSnapshot: WebMEncodingProgress | null = null;
const idleWaiters = new Set<() => void>();

const ui = createExhibitUI({
  root: app,
  canvas,
  initialState,
  callbacks: {
    onSettingsPatch(patch): void {
      const invalidation = store.patchSettings(patch);
      if (invalidation === 'geometry') {
        markInteraction();
      } else if (invalidation === 'radiance') {
        modeController.forceConverging();
        scheduleFrame();
      } else {
        scheduleFrame();
      }
    },
    onScenePatch(patch): void {
      const invalidation = store.patchScene(patch);
      if (patch.wheelBehavior !== undefined) {
        cameraController.setWheelScaleBehavior(patch.wheelBehavior);
      }
      if (invalidation === 'geometry') {
        markInteraction();
      } else {
        modeController.forceConverging();
        scheduleFrame();
      }
    },
    async onInspectPixel(x, y): Promise<void> {
      const activeRenderer = renderer;
      if (!activeRenderer) {
        throw new Error('The renderer is not ready.');
      }
      const inspection = await activeRenderer.inspectPixel(x, y);
      const classification = inspection.classification === 1
        ? 'certified interior / escaped bulb orbit'
        : inspection.classification === 2
          ? 'escaped exterior'
          : inspection.classification === 3
            ? 'iteration-capped bounded'
            : 'unclassified';
      ui.setPixelInspection([
        `pixel (${inspection.pixel[0]}, ${inspection.pixel[1]})`,
        `primary: ${inspection.hit ? `${inspection.distance.toExponential(5)} world units` : 'environment miss'}`,
        `DE: ${inspection.distanceEstimate.toExponential(5)}`,
        `orbit: ${inspection.orbitIterations.toFixed(0)} iterations · ${classification}`,
        `march: ${inspection.marchSteps.toFixed(0)} steps + bracket refinement`,
        `normal: (${inspection.normal.map((value) => value.toFixed(4)).join(', ')})`,
        `raw L: (${inspection.rawRadiance.map((value) => value.toFixed(4)).join(', ')})`,
        `paths: ${inspection.samples.toLocaleString()} · variance ${inspection.variance.toExponential(3)}`,
        '',
        'sampled path',
        '0  camera ray → implicit surface',
        '1  soft-dome NEE + Lambert/GGX MIS',
        `2…${inspection.maxBounces}  BSDF sample → sphere-marched bounce`,
        `AOV  direct ${inspection.direct.toFixed(4)} · diffuse ${inspection.diffuse.toFixed(4)} · specular ${inspection.specular.toFixed(4)}`,
      ].join('\n'));
    },
    onPresetSelect(presetId): void {
      selectPreset(presetId);
    },
    onResetCamera(): void {
      markInteraction();
      cameraController.reset();
    },
    onToggleFreeze(frozen): void {
      cameraController.setFrozen(frozen);
    },
    onResetPreset(presetId): void {
      selectPreset(presetId);
    },
    onSaveImage: saveCurrentImage,
    onStartRecording: startCameraPathRecording,
    onStopRecording: stopCameraPathRecording,
    onCinematicSpeedChange(speed): void {
      cameraController.setCinematicMasterSpeed(speed);
    },
    onRenderAnimation: renderAnimation,
    onCancelAnimation: cancelAnimation,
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
  onScaleGesture: handleScaleGesture,
  wheelScaleBehavior: initialState.scene.wheelBehavior,
  constrainMovement: constrainCameraMovement,
  onChange(camera): void {
    store.setCamera(camera);
  },
  onFreezeChange(frozen): void {
    ui.setCameraFrozen(frozen);
    scheduleFrame();
  },
});

const unsubscribeStore = store.subscribe((change) => {
  ui.setState(change.state);

  if (change.source === 'preset') {
    cameraController.setState(change.state.camera, true);
    cameraController.setWheelScaleBehavior(change.state.scene.wheelBehavior);
    latestSurfacePlane = null;
  }

  if (change.invalidation === 'geometry') {
    renderer?.invalidate();
    lastPickedGeometrySignature = '';
  } else if (change.invalidation === 'radiance') {
    renderer?.invalidateRadiance();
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

function handleScaleGesture(gesture: CameraScaleGesture): void {
  const before = store.state;
  let scene = before.scene;
  if (gesture.behavior === 'magnify-focus' && gesture.focus !== null) {
    const focus = [...gesture.focus] as [number, number, number];
    if (scene.kind === 'mandelbrot-landscape') {
      const chartScale = binaryScaleApproximate(scene.landscape.coordinateScale)
        * binaryScaleApproximate(scene.focusScale);
      const real = approximateDyadic(scene.landscape.focusReal)
        + (focus[0] - before.camera.pivot[0]) * chartScale;
      const imaginary = approximateDyadic(scene.landscape.focusImaginary)
        + (focus[1] - before.camera.pivot[1]) * chartScale;
      scene = {
        ...scene,
        landscape: {
          ...scene.landscape,
          focusReal: numberToDyadic(real),
          focusImaginary: numberToDyadic(imaginary),
          focusWorld: focus,
        },
      };
    }
    const focusedCamera = retargetCamera(before.camera, focus);
    store.setCamera(focusedCamera);
    cameraController.setState(focusedCamera);
  }

  const scaled = applyWheelScaleGesture(
    {
      behavior: gesture.behavior,
      explorerScale: scene.explorerScale,
      focusScale: scene.focusScale,
      focus: null,
    },
    gesture.deltaLog2,
    { focus: gesture.focus },
  );
  store.patchScene({
    ...scene,
    wheelBehavior: gesture.behavior,
    explorerScale: scaled.explorerScale,
    focusScale: scaled.focusScale,
  });
}

function constrainCameraMovement(previous: CameraState, requested: CameraState): CameraState {
  const explorerScale = binaryScaleApproximate(store.state.scene.explorerScale);
  const motionScale = Math.max(2 ** -40, Math.min(1, explorerScale));
  let displacement = scaleVec3(subtractVec3(requested.pivot, previous.pivot), motionScale);
  const plane = latestSurfacePlane;
  if (plane === null) {
    return { ...requested, pivot: addVec3(previous.pivot, displacement) };
  }

  const start = getCameraPose(previous).position;
  const relative = subtractVec3(start, plane.point);
  const signedDistance = relative[0] * plane.normal[0]
    + relative[1] * plane.normal[1]
    + relative[2] * plane.normal[2];
  const radius = Math.max(1e-10, getCameraPose(previous).distance * 0.018 * motionScale);
  if (signedDistance > radius * 16) {
    return { ...requested, pivot: addVec3(previous.pivot, displacement) };
  }
  displacement = scaleVec3(
    displacement,
    proximitySpeedScale(signedDistance, {
      radius,
      brakingRadii: 8,
      minimumSpeedScale: 0.035,
    }),
  );
  const collision = resolveSlidingCollision(
    start,
    displacement,
    (position) => ({
      distance:
        (position[0] - plane.point[0]) * plane.normal[0]
        + (position[1] - plane.point[1]) * plane.normal[1]
        + (position[2] - plane.point[2]) * plane.normal[2],
      normal: plane.normal,
    }),
    { radius, marchSafety: 0.72, maximumSlides: 3 },
  );
  return {
    ...requested,
    pivot: addVec3(previous.pivot, collision.appliedDisplacement),
  };
}

function approximateDyadic(value: { coefficient: string; exponent2: number }): number {
  try {
    return Number(BigInt(value.coefficient))
      * 2 ** Math.max(-1_074, Math.min(1_023, value.exponent2));
  } catch {
    return 0;
  }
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
    updateDollyBounds(activeRenderer, resolutionFor('converging').height);
    cameraController.update(deltaSeconds);
    const modeUpdate = modeController.update(timestamp);
    if (modeUpdate.resetAccumulation) {
      activeRenderer.invalidate();
    }

    const state = store.state;
    const resolution = resolutionFor(modeUpdate.mode);
    activeRenderer.resize(resolution.width, resolution.height);
    const request = {
      camera: state.camera,
      settings: state.settings,
      scene: state.scene,
      mode: modeUpdate.mode,
    } as const;
    const result = await activeRenderer.renderFrame(request);

    if (activeRenderer !== renderer || disposed) {
      return;
    }

    canvas.dataset.rendered = String(result.submitted || canvas.dataset.rendered === 'true');
    canvas.dataset.mode = result.mode;
    canvas.dataset.samples = String(result.samples);
    canvas.dataset.geometry = result.geometryStatus;
    canvas.dataset.precision = result.precisionTier;
    updateTelemetry(result, resolution);
    updateFlightQuality(result, timestamp);
    await updateCenterSurfacePick(activeRenderer, request, result);

    const shouldContinue =
      renderRequested ||
      modeController.mode === 'flight' ||
      modeController.mode === 'converging';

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

function updateDollyBounds(activeRenderer: WebGPURenderer, renderHeight: number): void {
  const state = store.state;
  const minimumDistance = minimumResolvableDistance({
    pivot: state.camera.pivot,
    fovDegrees: state.settings.fovDegrees,
    renderHeight,
    deepAvailable: activeRenderer.supportsDeepPrecision,
  });
  dollyMinimumLog2Distance = Math.max(
    MIN_LOG2_DISTANCE,
    Math.min(Math.log2(50), Math.log2(minimumDistance)),
  );
  cameraController.setDollyBounds({ minLog2Distance: dollyMinimumLog2Distance });
}

async function updateCenterSurfacePick(
  activeRenderer: WebGPURenderer,
  request: Parameters<WebGPURenderer['renderFrame']>[0],
  result: RenderFrameResult,
): Promise<void> {
  if (
    !result.submitted
    || result.mode !== 'converging'
    || result.geometryStatus !== 'full'
  ) {
    return;
  }

  const signature = createGeometrySignature(request);
  if (signature === lastPickedGeometrySignature) {
    return;
  }
  lastPickedGeometrySignature = signature;
  const pick = await activeRenderer.pickSurface();
  if (activeRenderer !== renderer || disposed) {
    return;
  }
  const current = store.state;
  const currentSignature = createGeometrySignature({
    camera: current.camera,
    settings: current.settings,
    scene: current.scene,
    mode: 'converging',
  });
  if (currentSignature === signature) {
    if (pick === null) {
      latestSurfacePlane = null;
      cameraController.setCenterSurfacePick(null);
      return;
    }
    const point = centerRayPoint(current.camera, pick.distance);
    if (point === null) {
      cameraController.setCenterSurfacePick(pick);
      return;
    }
    const cameraPosition = getCameraPose(current.camera).position;
    const towardCamera = subtractVec3(cameraPosition, point);
    const orientation = towardCamera[0] * pick.normal[0]
      + towardCamera[1] * pick.normal[1]
      + towardCamera[2] * pick.normal[2];
    const normal = orientation >= 0
      ? [...pick.normal] as [number, number, number]
      : scaleVec3(pick.normal, -1);
    latestSurfacePlane = { point, normal };
    cameraController.setCenterSurfacePick({ ...pick, point, normal });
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
    geometryStatus: result.geometryStatus,
    precisionTier: result.precisionTier,
    effectiveEpsilon: result.effectiveEpsilon,
    pixelWorldSize: result.pixelWorldSize,
    magnification: result.magnification,
    sceneKind: result.sceneKind,
    labView: result.labView,
    explorerOctaves: binaryScaleLog2(store.state.scene.explorerScale),
    pathCountHigh: result.pathCountHigh,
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

  // Interactive flight targets 20 fps. Downshift quickly when we miss that
  // budget, then recover conservatively to avoid visible resolution pumping.
  if (result.gpuLatencyMs > 50) {
    slowFlightFrames += 1;
    fastFlightFrames = 0;
  } else if (result.gpuLatencyMs < 38) {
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
      telemetry.mode !== 'converging'
      || telemetry.geometryStatus !== 'full'
      || telemetry.samples === 0
      || telemetry.phase !== 0;
    if (needsCompleteSample) {
      const resolution = resolutionFor('converging');
      activeRenderer.resize(resolution.width, resolution.height);
      let result: RenderFrameResult;
      let remainingPasses = 6;
      do {
        result = await activeRenderer.renderFrame({
          camera: snapshot.camera,
          settings: snapshot.settings,
          scene: snapshot.scene,
          mode: 'converging',
        });
        updateTelemetry(result, resolution);
        remainingPasses -= 1;
      } while (
        remainingPasses > 0
        && (
          result.geometryStatus !== 'full'
          || result.phase !== 0
          || result.samples === 0
        )
      );
    }

    const blob = await activeRenderer.capturePng({ exposure: snapshot.settings.exposure });
    downloadBlob(blob, imageFilename(snapshot.activePreset, activeRenderer.sampleCount));
  } finally {
    capturePaused = false;
    scheduleFrame();
  }
}

function startCameraPathRecording(): void {
  if (animationAbortController !== null) {
    throw new Error('Wait for the offline render to finish before recording a camera path.');
  }
  if (cameraPathRecorder !== null) {
    return;
  }

  recordedCameraPath = null;
  recordedApplicationState = store.state;
  const initialCamera = currentAppliedCameraV2();
  cameraPathRecorder = new AppliedCameraPathRecorderV2(
    initialCamera,
    createRecordedSceneSnapshot(),
  );
  cameraController.setControlProfile('cinematic-recording');
  cameraPathRecordingStartedAt = performance.now();
  cameraPathSettlingStartedAt = 0;
  cameraPathSettledFrames = 0;
  cameraPathKeyframeCount = 1;
  ui.setRecordingState({
    status: 'recording',
    durationSeconds: 0,
    keyframeCount: cameraPathKeyframeCount,
  });
  cameraPathRecordingTimer = window.setInterval(
    sampleCameraPathRecording,
    1_000 / 30,
  );
}

function sampleCameraPathRecording(): void {
  const recorder = cameraPathRecorder;
  if (recorder === null) {
    return;
  }
  const elapsed = Math.min(
    MAX_CAMERA_PATH_DURATION_SECONDS,
    Math.max(0, (performance.now() - cameraPathRecordingStartedAt) / 1_000),
  );
  const recorded = recorder.recordAppliedPose(currentAppliedCameraV2());
  if (recorded) {
    cameraPathKeyframeCount = recorder.frameCount;
  }
  ui.setRecordingState({
    status: recorder.isSettling ? 'settling' : 'recording',
    durationSeconds: elapsed,
    keyframeCount: cameraPathKeyframeCount,
  });
  if (!recorder.isSettling && elapsed >= MAX_CAMERA_PATH_DURATION_SECONDS - MAX_CAMERA_PATH_SETTLING_SECONDS) {
    beginCameraPathSettling();
  }
  if (recorder.isSettling) {
    cameraPathSettledFrames = cameraController.isCinematicSettled
      ? cameraPathSettledFrames + 1
      : 0;
    const settlingElapsed = (performance.now() - cameraPathSettlingStartedAt) / 1_000;
    if (
      cameraPathSettledFrames >= 3
      || settlingElapsed >= MAX_CAMERA_PATH_SETTLING_SECONDS
      || recorder.settlingComplete
      || recorder.isFull
    ) {
      finalizeCameraPathRecording();
    }
  }
}

function stopCameraPathRecording(): void {
  beginCameraPathSettling();
}

function beginCameraPathSettling(): void {
  const recorder = cameraPathRecorder;
  if (recorder === null || recorder.isSettling) {
    return;
  }
  recorder.beginSettling();
  cameraController.beginCinematicSettling();
  cameraPathSettlingStartedAt = performance.now();
  cameraPathSettledFrames = 0;
  ui.setRecordingState({
    status: 'settling',
    durationSeconds: Math.max(0, (performance.now() - cameraPathRecordingStartedAt) / 1_000),
    keyframeCount: recorder.frameCount,
  });
}

function finalizeCameraPathRecording(): void {
  if (cameraPathRecordingTimer !== null) {
    window.clearInterval(cameraPathRecordingTimer);
    cameraPathRecordingTimer = null;
  }
  const recorder = cameraPathRecorder;
  if (recorder === null) {
    return;
  }
  recordedCameraPath = recorder.finish();
  cameraPathRecorder = null;
  cameraController.setControlProfile('explorer');
  ui.setRecordingState({
    status: 'ready',
    durationSeconds: recordedCameraPath.durationSeconds,
    keyframeCount: recordedCameraPath.frames.length,
  });
}

function currentAppliedCameraV2(): ReturnType<typeof legacyCameraToV2> {
  const state = store.state;
  return {
    ...legacyCameraToV2(state.camera),
    explorerScale: { ...state.scene.explorerScale },
  };
}

function createRecordedSceneSnapshot(): CameraPathSceneSnapshotV2 {
  const state = store.state;
  const parameters = JSON.parse(JSON.stringify({
    settings: state.settings,
    scene: state.scene,
  })) as CameraPathSceneSnapshotV2['parameters'];
  return {
    kind: state.scene.kind,
    parameters,
    wheelBehavior: state.scene.wheelBehavior,
    chart: {
      origin: exactVec3FromNumber(
        state.scene.kind === 'mandelbrot-landscape'
          ? state.scene.landscape.focusWorld
          : state.camera.pivot,
      ),
      scale: { ...state.scene.focusScale },
    },
  };
}

function createRequestedCameraPath(request: AnimationStudioRenderRequest): CameraPathV1 {
  if (request.source === 'recorded') {
    if (recordedCameraPath === null) {
      throw new Error('Record a camera path before selecting the recorded source.');
    }
    return cameraPathV2ToV1(recordedCameraPath);
  }

  const state = store.state;
  const resolution = getOfflineResolution(request.resolution);
  const offlineMinimumLog2Distance = Math.max(
    MIN_LOG2_DISTANCE,
    Math.min(Math.log2(50), Math.log2(minimumResolvableDistance({
      pivot: state.camera.pivot,
      fovDegrees: state.settings.fovDegrees,
      renderHeight: resolution.height,
      deepAvailable: renderer?.supportsDeepPrecision ?? false,
    }))),
  );
  switch (request.shot) {
    case 'zoom':
      return createZoomShot({
        camera: state.camera,
        durationSeconds: request.durationSeconds,
        endLog2Distance: Math.max(
          offlineMinimumLog2Distance,
          Math.min(Math.log2(50), state.camera.log2Distance - request.amount),
        ),
      });
    case 'orbit':
      return createOrbitShot({
        camera: state.camera,
        durationSeconds: request.durationSeconds,
        yawDegrees: request.amount,
      });
    case 'pan': {
      const pose = getCameraPose(state.camera);
      const viewWidth =
        2
        * pose.distance
        * Math.tan((state.settings.fovDegrees * Math.PI) / 360)
        * (resolution.width / resolution.height);
      return createPanShot({
        camera: state.camera,
        durationSeconds: request.durationSeconds,
        offset: scaleVec3(pose.right, request.amount * viewWidth),
      });
    }
  }
}

async function renderAnimation(request: AnimationStudioRenderRequest): Promise<void> {
  const activeRenderer = renderer;
  if (!activeRenderer || gpuPaused) {
    throw new Error('The renderer is not ready yet.');
  }
  if (animationAbortController !== null) {
    throw new Error('An offline animation is already rendering.');
  }
  if (cameraPathRecorder !== null) {
    throw new Error('Stop the camera recording before rendering an animation.');
  }

  const cameraPath = createRequestedCameraPath(request);
  const snapshot = request.source === 'recorded' && recordedApplicationState !== null
    ? recordedApplicationState
    : store.state;
  const previousFrozen = cameraController.isFrozen;
  const controller = new AbortController();
  animationAbortController = controller;
  animationProgressSnapshot = null;
  capturePaused = true;
  cancelScheduledFrame();
  cameraController.freeze();
  ui.setAnimationVideo(null);

  try {
    await waitForRenderLoopIdle();
    if (activeRenderer !== renderer || disposed) {
      throw new Error('The renderer changed while preparing the animation.');
    }

    const frameCanvas = typeof OffscreenCanvas === 'undefined'
      ? document.createElement('canvas')
      : new OffscreenCanvas(1, 1);
    let activeCodec: WebMCodec | null = null;
    const result = await encodeCameraPathToWebM({
      cameraPath,
      resolution: request.resolution,
      quality: request.quality,
      canvas: frameCanvas,
      signal: controller.signal,
      onProgress(progress): void {
        activeCodec = progress.codec;
        animationProgressSnapshot = progress;
        ui.setAnimationProgress(progress);
      },
      async renderFrame(context): Promise<ImageData> {
        const image = await activeRenderer.renderTiledFrame(
          {
            camera: context.frame.camera,
            settings: snapshot.settings,
            scene: snapshot.scene,
            mode: 'converging',
            seed: (0x6d2b79f5 ^ context.frame.frameIndex) >>> 0,
          },
          {
            width: context.resolution.width,
            height: context.resolution.height,
            samplesPerPixel: context.quality.samplesPerPixel,
            maxIterations: context.quality.maxIterations,
            maxSteps: context.quality.maxSteps,
            maxBounces: context.quality.maxBounces,
            tileSize: context.tilePlan.tileSize,
            signal: controller.signal,
            onProgress(tile): void {
              const tileFraction =
                (tile.tileIndex + tile.completedSamples / tile.totalSamples)
                / Math.max(1, tile.tileCount);
              const progress: WebMEncodingProgress = {
                phase: 'rendering',
                codec: activeCodec,
                completedFrames: context.frame.frameIndex,
                totalFrames: context.frameCount,
                currentFrameIndex: context.frame.frameIndex,
                fraction:
                  (context.frame.frameIndex + tileFraction)
                  / Math.max(1, context.frameCount),
              };
              animationProgressSnapshot = progress;
              ui.setAnimationProgress(progress);
            },
          },
        );
        return image;
      },
    });

    const filename = `mandelbulb-${request.resolution}-${request.quality}.webm`;
    ui.setAnimationVideo({ blob: result.blob, filename });
    ui.announce(
      `${result.metadata.frameCount.toLocaleString()} frame ${result.codec.toUpperCase()} animation ready.`,
    );
  } catch (error) {
    const cancelled = controller.signal.aborted;
    ui.setAnimationProgress(animationTerminalProgress(cancelled ? 'cancelled' : 'failed'));
    if (cancelled) {
      ui.announce('Animation render cancelled.');
      return;
    }
    throw error;
  } finally {
    animationAbortController = null;
    animationProgressSnapshot = null;
    const liveResolution = resolutionFor('converging');
    if (activeRenderer === renderer && !disposed) {
      activeRenderer.resize(liveResolution.width, liveResolution.height);
      activeRenderer.invalidate();
      lastPickedGeometrySignature = '';
    }
    modeController.forceConverging();
    cameraController.setFrozen(previousFrozen);
    capturePaused = false;
    lastFrameAt = performance.now();
    scheduleFrame();
  }
}

function animationTerminalProgress(
  state: 'cancelled' | 'failed',
): OfflineRenderProgress {
  const snapshot = animationProgressSnapshot;
  return {
    state,
    completedFrames: snapshot?.completedFrames ?? 0,
    totalFrames: snapshot?.totalFrames ?? 0,
    completedTiles: 0,
    totalTiles: 0,
    currentFrameIndex: null,
    currentTileIndex: null,
    fraction: snapshot?.fraction ?? 0,
  };
}

function cancelAnimation(): void {
  animationAbortController?.abort(
    new DOMException('The offline animation was cancelled.', 'AbortError'),
  );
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
  animationAbortController?.abort(
    new DOMException('The application is closing.', 'AbortError'),
  );
  animationAbortController = null;
  if (cameraPathRecordingTimer !== null) {
    window.clearInterval(cameraPathRecordingTimer);
    cameraPathRecordingTimer = null;
  }
  cameraPathRecorder = null;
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
