import './styles.css';

import {
  adjustBinaryScale,
  addVec3,
  addDyadic,
  binaryScaleToLog2,
  CameraController,
  cameraBasisFromQuaternion,
  constrainDisplacementToSurfacePlane,
  getCameraPose,
  exactVec3FromNumber,
  legacyCameraToV2,
  MIN_LOG2_DISTANCE,
  normalizeDyadic,
  numberToDyadic,
  scaleVec3,
  subtractVec3,
  validateCameraStateV2,
  type CameraBindingAction,
  type CameraMovementConstraintContext,
  type CameraStateV2,
  type ExactVec3,
} from './camera';
import {
  buildValidateAndCommitManualReference,
  commitReferenceDomain,
  createReferenceAtlas,
  FixedPointReferenceOrbitProvider,
  validateReferenceDomainCandidate,
  type MandelbrotReferenceOrbit,
  type ReferenceAtlas,
  type ReferenceValidationEvidence,
} from './fractal';
import {
  AnimationAssetRepository,
  AppliedCameraPathRecorderV2,
  createAnimationProduction,
  cameraPathV2ToV1,
  createOrbitShot,
  createPanShot,
  createZoomShot,
  MAX_CAMERA_PATH_DURATION_SECONDS,
  MAX_CAMERA_PATH_SETTLING_SECONDS,
  MANDELBULB_LEGACY_DEPTH_FLOOR,
  planAutoTourPath,
  requireActiveCheckpointProjection,
  validateCameraPathV3,
  type AnimationAssetJsonValue,
  type AnimationAssetManifest,
  type AnimationProductionProgress,
  type AnimationProductionSession,
  type AnimationVideoSink,
  type ActiveCheckpointRenderPatch,
  type CameraPathSceneSnapshotV2,
  type CameraPathFrameV3,
  type CameraPathV1,
  type CameraPathV2,
  type CameraPathV3,
  type NavigationFieldProvider,
  type NavigationFieldRequest,
  type NavigationFeatureCandidate,
  type PrecisionCheckpointV3,
  type SweepValidationRequest,
  type SweepValidationResult,
} from './animation';
import {
  createSequentialWebMEncoder,
  encodeCameraPathToWebM,
  getOfflineQuality,
  getOfflineResolution,
  type OfflineRenderProgress,
  type SequentialWebMEncoder,
  type WebMCodec,
  type WebMEncodingProgress,
} from './offline';
import {
  ApplicationStateStore,
  binaryScaleApproximate,
  binaryScaleLog2,
  clampSettings,
  computeRenderResolution,
  createStateFromPreset,
  nearestFlightRenderScale,
  RenderModeController,
  sanitizeScene,
  settingsForStage,
  stepFlightRenderScale,
  type FlightRenderScale,
  type CameraState,
  type ApplicationState,
  type PresetId,
  type RenderResolution,
  type Telemetry,
} from './state';
import {
  createManualPrecisionTarget,
  createPrecisionFrontierState,
  createGeometrySignature,
  deepResolutionCoordinateScale,
  minimumResolvableDistance,
  RendererUnavailableError,
  transitionPrecisionFrontier,
  ulpAtMagnitude,
  WebGPURenderer,
  type DeepResolutionLockToken,
  type PrecisionFrontierObservation,
  type PrecisionFrontierState,
  type RenderFrameResult,
  type RenderRequest,
  type RendererStatus,
  type TiledFrameImage,
} from './renderer';
import { createExhibitUI, validateAutoTourStartRequest } from './ui';
import type {
  AnimationStudioRenderRequest,
  AutoTourFeatureBiasSelectionRequest,
  AutoTourStartRequest,
} from './ui';

const app = document.querySelector<HTMLElement>('#app');

if (!app) {
  throw new Error('Application root was not found.');
}

const initialState = createStateFromPreset('classic');
const store = new ApplicationStateStore(initialState);
const modeController = new RenderModeController({ initialMode: 'converging' });
const animationAssetRepository = new AnimationAssetRepository();
const canvas = document.createElement('canvas');
canvas.tabIndex = 0;

let renderer: WebGPURenderer | null = null;
let initializationToken = 0;
let frameHandle: number | null = null;
let renderInFlight = false;
let renderRequested = true;
let capturePaused = false;
let gpuPaused = false;
let panelActive = false;
let disposed = false;
let lastFrameAt = performance.now();
let smoothedFrameMs = 0;
let flightScale: FlightRenderScale = 0.75;
let slowFlightFrames = 0;
let fastFlightFrames = 0;
let scaleCooldownUntil = 0;
let lastPickedGeometrySignature = '';
let surfaceProximityRevision = 0;
let surfaceProbeInFlight = false;
let latestSurfaceProximity: {
  readonly geometrySignature: string;
  readonly sampleCamera: CameraState;
  readonly sampleSceneScale: number;
  readonly validityRadius: number;
  readonly nearestPlane: {
    readonly point: [number, number, number];
    readonly normal: [number, number, number];
    readonly safetyDistance: number;
  } | null;
  readonly centerPlane: {
    readonly point: [number, number, number];
    readonly normal: [number, number, number];
    readonly safetyDistance: number;
  } | null;
} | null = null;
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
let automaticTourSession: AnimationProductionSession<AnimationAssetManifest> | null = null;
let automaticTourPreparing = false;
let cancelAutomaticTourRun: (() => void) | null = null;
let activeFeatureSelectionCancel: (() => void) | null = null;
let cancelDollyTargetMode: (() => void) | null = null;
let deepResolutionLock: DeepResolutionLockToken | null = null;
let deepPrecisionEntry: {
  readonly sceneKind: ApplicationState['scene']['kind'];
  readonly camera: CameraState;
  readonly explorerScale: ApplicationState['scene']['explorerScale'];
  readonly focusScale: ApplicationState['scene']['focusScale'];
} | null = null;
let deepPrecisionLimitReached = false;
let projectedExactViewScale: CameraStateV2['explorerScale'] | null = null;
let referenceAtlas: ReferenceAtlas = createReferenceAtlas();
let precisionRevision = 0;
let precisionJobAbortController: AbortController | null = null;
let precisionFrontierState: PrecisionFrontierState = createPrecisionFrontierState({
  footprintWorld: 1,
  surfaceEpsilonWorld: 1,
  estimatedArithmeticErrorWorld: 0,
  arithmeticErrorBudgetWorld: 1,
});
let lastPrecisionObservation: PrecisionFrontierObservation = {
  footprintWorld: 1,
  surfaceEpsilonWorld: 1,
  estimatedArithmeticErrorWorld: 0,
  arithmeticErrorBudgetWorld: 1,
};
const precisionReferenceProvider = new FixedPointReferenceOrbitProvider({
  guardBits: 64,
  maximumPrecisionBits: 4_096,
  maximumIterations: 256,
});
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
      if (
        patch.kind !== undefined
        || patch.focusScale !== undefined
        || patch.landscape !== undefined
      ) {
        resetPrecisionWorkflow();
      }
      const invalidation = store.patchScene(patch);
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
            : inspection.classification === 4
              ? 'reference exhausted; proxy only'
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
      if (cameraGlobalActionsLocked()) {
        return;
      }
      markInteraction();
      cameraController.reset();
    },
    onToggleFreeze(frozen): void {
      if (cameraGlobalActionsLocked()) {
        return;
      }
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
    onControlPreferencesChange(patch): void {
      if (patch.movementRate !== undefined) {
        cameraController.setMovementRate(patch.movementRate);
      }
      if (patch.lookSensitivity !== undefined) {
        cameraController.setLookSensitivity(patch.lookSensitivity);
      }
      if (patch.wheelSensitivity !== undefined) {
        cameraController.setWheelDollySensitivity(patch.wheelSensitivity);
      }
      if (patch.keyBindings !== undefined) {
        Object.entries(patch.keyBindings).forEach(([action, code]) => {
          if (code !== undefined) {
            cameraController.setKeyBinding(action as CameraBindingAction, code);
          }
        });
      }
    },
    onPerformancePreferencesChange(patch): void {
      if (patch.quality === undefined) {
        return;
      }
      const quality = Math.min(1, Math.max(0, patch.quality));
      flightScale = nearestFlightRenderScale(1 / 3 + quality * 2 / 3);
      store.patchSettings({
        maxIterations: Math.round(16 + quality * 112),
        maxSteps: Math.round(64 + quality * 384),
        maxBounces: Math.round(1 + quality * 7),
        hitEpsilon: 10 ** (-2 - quality * 3),
      });
      markInteraction();
    },
    onRenderAnimation: renderAnimation,
    onCancelAnimation: cancelAnimation,
    onStartAutoTour: startAutomaticTour,
    onCancelAutoTour: cancelAutomaticTour,
    onRequestAutoTourFeatureBias: selectAutoTourFeatureBias,
    onOpenAnimationAsset: openAnimationAsset,
    onExportAnimationAsset: exportAnimationAsset,
    onRetryAnimationAsset: retryAnimationAsset,
    onDeleteAnimationAsset: deleteAnimationAsset,
    onAnimationAssetActionError(error): void {
      ui.announce(error instanceof Error ? error.message : String(error));
    },
    onInteractionEnd: scheduleFrame,
    onPanelVisibilityChange(open): void {
      panelActive = open;
      markInteraction();
    },
  },
});

const cameraController = new CameraController(canvas, {
  initialState: initialState.camera,
  resetState: initialState.camera,
  getFovDegrees: () => store.state.settings.fovDegrees,
  onInteraction: markInteraction,
  onToggleDeepPrecision(): void {
    void toggleDeepPrecision();
  },
  canUseGlobalAction(): boolean {
    return !cameraGlobalActionsLocked();
  },
  constrainMovement: constrainCameraMovement,
  onChange(camera, kind): void {
    if (kind === 'reset') {
      cancelDollyTargetMode?.();
      resetPrecisionWorkflow();
    }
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
  }

  if (change.invalidation === 'geometry') {
    renderer?.invalidate();
    // A sampled world-space plane remains useful across a small camera move;
    // scene/shape changes invalidate it immediately.
    if (change.source !== 'camera') {
      invalidateSurfaceProximity();
    }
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
canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 2 || cameraController.isFrozen) {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  beginDollyTargetMode(event.clientX, event.clientY);
}, { capture: true, signal: lifecycle.signal });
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
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || precisionJobAbortController === null) {
    return;
  }
  precisionJobAbortController.abort(
    new DOMException('Exact reference construction was cancelled.', 'AbortError'),
  );
}, { signal: lifecycle.signal });
window.addEventListener('pagehide', disposeApplication, {
  once: true,
  signal: lifecycle.signal,
});

ui.setOverlay({
  kind: 'loading',
  title: 'Building the light transport pipeline',
  message: 'Compiling the fractal distance estimators and path tracer on your GPU.',
});

void initializeRenderer();
void initializeAnimationLibrary();

function selectPreset(presetId: PresetId): void {
  resetPrecisionWorkflow();
  markInteraction();
  store.selectPreset(presetId);
}

function resetPrecisionWorkflow(): void {
  precisionJobAbortController?.abort(
    new DOMException('The scene chart changed.', 'AbortError'),
  );
  deepResolutionLock = null;
  deepPrecisionEntry = null;
  deepPrecisionLimitReached = false;
  projectedExactViewScale = null;
  referenceAtlas = createReferenceAtlas();
  precisionFrontierState = createPrecisionFrontierState(lastPrecisionObservation);
  ui.setPrecisionFrontier({ phase: 'hidden' });
  invalidateSurfaceProximity();
  renderer?.invalidate();
}

function invalidateSurfaceProximity(): void {
  surfaceProximityRevision += 1;
  latestSurfaceProximity = null;
  lastPickedGeometrySignature = '';
  cameraController.clearCenterSurfacePick();
}

function markInteraction(): void {
  const transition = modeController.markInteraction();
  if (transition.resetAccumulation) {
    renderer?.invalidate();
  }
  scheduleFrame();
}

function constrainCameraMovement(
  previous: CameraState,
  requested: CameraState,
  context: CameraMovementConstraintContext,
): CameraState {
  let displacement = subtractVec3(requested.pivot, previous.pivot);
  if (precisionInwardMovementBlocked()) {
    const forward = getCameraPose(previous).forward;
    const inward = displacement[0] * forward[0]
      + displacement[1] * forward[1]
      + displacement[2] * forward[2];
    if (inward > 0) {
      displacement = subtractVec3(displacement, scaleVec3(forward, inward));
    }
  }

  const proximity = latestSurfaceProximity;
  if (
    proximity === null
    || proximity.nearestPlane === null
    || !surfaceProximityIsFresh(previous, proximity)
  ) {
    return {
      ...requested,
      pivot: addVec3(previous.pivot, displacement),
    };
  }
  const plane = proximity.nearestPlane;

  displacement = constrainDisplacementToSurfacePlane(
    renderCameraOrigin(previous, store.state.scene),
    displacement,
    plane,
    context.deltaSeconds,
    { safetyDistance: plane.safetyDistance },
  );
  return {
    ...requested,
    pivot: addVec3(previous.pivot, displacement),
  };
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
    if (panelActive) {
      modeController.markInteraction(timestamp);
    }
    const modeUpdate = modeController.update(timestamp);
    if (modeUpdate.resetAccumulation) {
      activeRenderer.invalidate();
    }

    const state = store.state;
    const resolution = resolutionFor(modeUpdate.mode);
    activeRenderer.resize(resolution.width, resolution.height);
    const request = {
      camera: state.camera,
      settings: settingsForStage(state.settings, modeUpdate.stage),
      scene: state.scene,
      mode: modeUpdate.mode,
      surfaceDistanceHint: currentSurfaceDistanceHint(state.camera),
      projectionDistanceHint: currentProjectionDistanceHint(state.camera),
      deepResolutionLock,
      ...(state.scene.kind === 'mandelbrot-landscape'
        && projectedExactViewScale !== null
        && modeUpdate.mode === 'converging'
        ? { exactViewScale: projectedExactViewScale }
        : {}),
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
    canvas.dataset.deepPrecision = String(activeRenderer.supportsDeepPrecision);
    updateTelemetry(result, resolution);
    updatePrecisionFrontier(result, request);
    updateFlightQuality(result, timestamp);
    // Navigation readback is deliberately decoupled from the frame loop: a
    // mapAsync queue drain must never serialize live camera input.
    void updateCenterSurfacePick(activeRenderer, request, result).catch(() => undefined);

    if (
      modeController.stage === 'geometry-refining'
      && modeUpdate.refinementEpoch === modeController.refinementEpoch
      && result.geometryStatus === 'full'
    ) {
      const refinement = modeController.markGeometryRefined(modeUpdate.refinementEpoch);
      if (refinement.resetAccumulation) {
        activeRenderer.invalidateRadiance();
      }
      renderRequested = true;
    }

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

async function updateCenterSurfacePick(
  activeRenderer: WebGPURenderer,
  request: Parameters<WebGPURenderer['renderFrame']>[0],
  result: RenderFrameResult,
): Promise<void> {
  if (
    !result.submitted
    || surfaceProbeInFlight
    || (result.mode !== 'flight' && result.geometryStatus !== 'full')
  ) {
    return;
  }

  const signature = createGeometrySignature(request);
  const pickKey = `${signature}:${result.mode}:${result.geometryStatus}`;
  if (pickKey === lastPickedGeometrySignature) {
    return;
  }
  const revision = surfaceProximityRevision;
  lastPickedGeometrySignature = pickKey;
  surfaceProbeInFlight = true;
  try {
    const probe = await activeRenderer.probeVisibleSurfaces();
    if (
      activeRenderer !== renderer
      || disposed
      || revision !== surfaceProximityRevision
      || lastPickedGeometrySignature !== pickKey
    ) {
      return;
    }
    const current = store.state;
    const requestOrigin = renderRequestCameraOrigin(request);
    const sceneScale = binaryScaleApproximate(request.scene.focusScale);
    const nearestDistance = probe.nearest?.distance ?? probe.center?.distance ?? 0;
    const epsilon = Math.max(
      probe.nearest?.surfaceEpsilon ?? 0,
      probe.center?.surfaceEpsilon ?? 0,
    );
    const hostFloor = ulpAtMagnitude(
      Math.max(1, ...request.camera.pivot.map(Math.abs)),
      52,
    ) * 64;
    const validityRadius = Math.max(nearestDistance * 0.5, epsilon * 32, hostFloor);
    if (!cameraPoseWithinProbe(
      request.camera,
      current.camera,
      sceneScale,
      validityRadius,
    )) {
      return;
    }

    latestSurfaceProximity = {
      geometrySignature: signature,
      sampleCamera: { ...request.camera, pivot: [...request.camera.pivot] },
      sampleSceneScale: sceneScale,
      validityRadius,
      nearestPlane: surfacePlaneFromPick(requestOrigin, probe.nearest),
      centerPlane: surfacePlaneFromPick(requestOrigin, probe.center),
    };
    const centerDistance = currentProjectionDistanceHint(current.camera);
    const centerPlane = latestSurfaceProximity.centerPlane;
    cameraController.setCenterSurfacePick(
      centerDistance === undefined || centerPlane === null
        ? null
        : {
            distance: centerDistance,
            point: [...centerPlane.point],
            normal: [...centerPlane.normal],
          },
    );
  } finally {
    surfaceProbeInFlight = false;
  }
}

function currentSurfaceDistanceHint(camera: CameraState): number | undefined {
  const proximity = latestSurfaceProximity;
  if (
    proximity === null
    || proximity.nearestPlane === null
    || !surfaceProximityIsFresh(camera, proximity)
  ) {
    return undefined;
  }
  const plane = proximity.nearestPlane;
  const position = renderCameraOrigin(camera, store.state.scene, proximity.sampleSceneScale);
  const signedDistance =
    (position[0] - plane.point[0]) * plane.normal[0]
    + (position[1] - plane.point[1]) * plane.normal[1]
    + (position[2] - plane.point[2]) * plane.normal[2];
  return Number.isFinite(signedDistance) && signedDistance > 0
    ? signedDistance
    : undefined;
}

function currentProjectionDistanceHint(camera: CameraState): number | undefined {
  const proximity = latestSurfaceProximity;
  if (
    proximity === null
    || proximity.centerPlane === null
    || !surfaceProximityIsFresh(camera, proximity)
  ) {
    return undefined;
  }
  const plane = proximity.centerPlane;
  const pose = getCameraPose(camera);
  const position = renderCameraOrigin(camera, store.state.scene, proximity.sampleSceneScale);
  const numerator = plane.normal[0] * (plane.point[0] - position[0])
    + plane.normal[1] * (plane.point[1] - position[1])
    + plane.normal[2] * (plane.point[2] - position[2]);
  const denominator = plane.normal[0] * pose.forward[0]
    + plane.normal[1] * pose.forward[1]
    + plane.normal[2] * pose.forward[2];
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || Math.abs(denominator) < 1e-6) {
    return undefined;
  }
  const distance = numerator / denominator;
  return Number.isFinite(distance) && distance > 0 ? distance : undefined;
}

function surfacePlaneFromPick(
  cameraOrigin: [number, number, number],
  pick: Awaited<ReturnType<WebGPURenderer['probeVisibleSurfaces']>>['center'],
): {
  readonly point: [number, number, number];
  readonly normal: [number, number, number];
  readonly safetyDistance: number;
} | null {
  if (pick === null) {
    return null;
  }
  const point = addVec3(cameraOrigin, scaleVec3(pick.rayDirection, pick.distance));
  const towardCamera = subtractVec3(cameraOrigin, point);
  const orientation = towardCamera[0] * pick.normal[0]
    + towardCamera[1] * pick.normal[1]
    + towardCamera[2] * pick.normal[2];
  return {
    point,
    normal: orientation >= 0
      ? [...pick.normal]
      : scaleVec3(pick.normal, -1),
    safetyDistance: pick.surfaceEpsilon,
  };
}

function renderRequestCameraOrigin(request: RenderRequest): [number, number, number] {
  const pose = request.viewBasis ?? getCameraPose(request.camera);
  const scale = getCameraPose(request.camera).distance
    * binaryScaleApproximate(request.scene.focusScale);
  return [
    request.camera.pivot[0] - pose.forward[0] * scale,
    request.camera.pivot[1] - pose.forward[1] * scale,
    request.camera.pivot[2] - pose.forward[2] * scale,
  ];
}

function renderCameraOrigin(
  camera: CameraState,
  scene: ApplicationState['scene'],
  knownSceneScale = binaryScaleApproximate(scene.focusScale),
): [number, number, number] {
  const pose = getCameraPose(camera);
  const scale = pose.distance * knownSceneScale;
  return [
    camera.pivot[0] - pose.forward[0] * scale,
    camera.pivot[1] - pose.forward[1] * scale,
    camera.pivot[2] - pose.forward[2] * scale,
  ];
}

function cameraPoseWithinProbe(
  sampled: CameraState,
  current: CameraState,
  sceneScale: number,
  validityRadius: number,
): boolean {
  const sampledPosition = renderCameraOrigin(sampled, store.state.scene, sceneScale);
  const currentPosition = renderCameraOrigin(current, store.state.scene, sceneScale);
  const translation = Math.hypot(...subtractVec3(currentPosition, sampledPosition));
  const sampledForward = getCameraPose(sampled).forward;
  const currentForward = getCameraPose(current).forward;
  const alignment = sampledForward[0] * currentForward[0]
    + sampledForward[1] * currentForward[1]
    + sampledForward[2] * currentForward[2];
  return translation <= validityRadius && alignment >= Math.cos(25 * Math.PI / 180);
}

function surfaceProximityIsFresh(
  camera: CameraState,
  proximity: NonNullable<typeof latestSurfaceProximity>,
): boolean {
  return cameraPoseWithinProbe(
    proximity.sampleCamera,
    camera,
    proximity.sampleSceneScale,
    proximity.validityRadius,
  );
}

function precisionInwardMovementBlocked(): boolean {
  return deepPrecisionLimitReached
    || precisionFrontierState.phase === 'prompt'
    || precisionFrontierState.phase === 'building'
    || precisionFrontierState.phase === 'validating'
    || precisionFrontierState.phase === 'cancelled'
    || precisionFrontierState.phase === 'failed';
}

function precisionObservationFor(result: RenderFrameResult): PrecisionFrontierObservation {
  const pivotMagnitude = Math.max(
    1,
    ...store.state.camera.pivot.map((component) => Math.abs(component)),
  );
  const estimatedArithmeticErrorWorld = ulpAtMagnitude(pivotMagnitude, 23);
  const footprintWorld = Math.max(Number.MIN_VALUE, result.pixelWorldSize);
  return {
    footprintWorld,
    surfaceEpsilonWorld: Math.max(Number.MIN_VALUE, result.effectiveEpsilon),
    estimatedArithmeticErrorWorld,
    // This is the same conservative 64-ULP entry margin used by the live
    // f32 precision policy, expressed as an independent explicit budget.
    arithmeticErrorBudgetWorld: Math.max(Number.MIN_VALUE, footprintWorld / 64),
  };
}

function updatePrecisionFrontier(
  result: RenderFrameResult,
  request: RenderRequest,
): void {
  lastPrecisionObservation = precisionObservationFor(result);

  if (
    request.scene.kind === 'mandelbulb'
    && deepResolutionLock !== null
    && result.precisionTier === 'limit'
  ) {
    deepPrecisionLimitReached = true;
    ui.setPrecisionFrontier({
      phase: 'failed',
      message: 'Verified Mandelbulb precision limit',
      detail: 'Inward travel is held. Press G to return to the saved entry pose.',
    });
    return;
  }

  if (
    deepResolutionLock !== null
    && result.mode === 'converging'
    && (result.deepResolutionStatus === 'domain-exit'
      || result.deepResolutionStatus === 'unavailable')
  ) {
    deepResolutionLock = null;
    projectedExactViewScale = null;
    const leavesCommittedLineage = result.deepResolutionReason === 'shallow-scale-exit'
      || result.deepResolutionReason === 'scene-mismatch'
      || result.deepResolutionReason === 'reference-center-changed'
      || result.deepResolutionReason === 'invalid-token';
    if (leavesCommittedLineage) {
      precisionFrontierState = transitionPrecisionFrontier(
        precisionFrontierState,
        { type: 'release-reference' },
      );
      if (request.scene.kind === 'mandelbrot-landscape') {
        referenceAtlas = createReferenceAtlas();
      }
      deepPrecisionEntry = null;
      deepPrecisionLimitReached = false;
    } else {
      deepPrecisionLimitReached = true;
    }
    activePrecisionRenderer()?.invalidate();
  }

  if (deepResolutionLock === null) {
    precisionFrontierState = transitionPrecisionFrontier(precisionFrontierState, {
      type: 'observe',
      observation: lastPrecisionObservation,
    });
  }
  renderPrecisionFrontierState(result.deepResolutionReason);
}

function activePrecisionRenderer(): WebGPURenderer | null {
  return renderer && !gpuPaused ? renderer : null;
}

function renderPrecisionFrontierState(reason?: string): void {
  switch (precisionFrontierState.phase) {
    case 'base':
      ui.setPrecisionFrontier({ phase: 'hidden' });
      return;
    case 'prompt':
      ui.setPrecisionFrontier({
        phase: 'prompt',
        message: store.state.scene.kind === 'mandelbulb'
          ? 'Precision frontier · G enable deep precision'
          : 'Precision frontier · G build reference perturbation',
        detail: 'Inward travel is held; lateral and outward movement remain available.',
      });
      return;
    case 'building':
      ui.setPrecisionFrontier({
        phase: 'building',
        message: store.state.scene.kind === 'mandelbulb'
          ? 'Enabling expanded Mandelbulb arithmetic…'
          : 'Building exact reference orbit…',
        detail: store.state.scene.kind === 'mandelbulb'
          ? 'Double-single → triple-single by projected pixel footprint · Esc cancels'
          : '12 binary stops · 64 guard bits · Esc cancels',
      });
      return;
    case 'validating':
      ui.setPrecisionFrontier({
        phase: 'validating',
        message: store.state.scene.kind === 'mandelbulb'
          ? 'Validating GPU expansion arithmetic…'
          : 'Validating reference domain…',
        detail: store.state.scene.kind === 'mandelbulb'
          ? 'The renderer will stop honestly if its self-test or error budget fails.'
          : 'Checking packed orbit error, lineage, and iteration coverage.',
      });
      return;
    case 'committed':
      if (deepResolutionLock === null) {
        ui.setPrecisionFrontier({
          phase: 'failed',
          message: 'Deep domain boundary reached',
          detail: 'Inward travel is held. Press G to return to the saved entry pose.',
        });
        return;
      }
      ui.setPrecisionFrontier({
        phase: 'locked',
        message: store.state.scene.kind === 'mandelbulb'
          ? 'Deep precision enabled'
          : 'Reference perturbation enabled',
        detail: store.state.scene.kind === 'mandelbulb'
          ? 'Expanded arithmetic is active. Press G to return to the saved entry pose.'
          : reason === 'motion-direct'
            ? 'Navigation uses the direct preview; settled frames use the reference orbit.'
            : 'Stationary reference rendering is authorized for the next 12 binary stops.',
      });
      return;
    case 'cancelled':
      ui.setPrecisionFrontier({
        phase: 'failed',
        message: 'Reference build cancelled · G retry',
        detail: precisionFrontierState.reason,
      });
      return;
    case 'failed':
      ui.setPrecisionFrontier({
        phase: 'failed',
        message: 'Reference validation failed · G retry',
        detail: precisionFrontierState.message,
      });
  }
}

function referenceValidationEvidence(orbit: MandelbrotReferenceOrbit): ReferenceValidationEvidence {
  const packed = orbit.splitFloat32;
  if (packed === undefined) {
    throw new Error('The exact reference builder returned no split-f32 orbit.');
  }

  let maximumRelativeError = 0;
  const inspect = (
    values: readonly (readonly [number, number])[],
    split: Float32Array,
  ): void => {
    values.forEach((value, index) => {
      const offset = index * packed.componentsPerSample;
      const reconstructedReal = (split[offset] ?? 0) + (split[offset + 1] ?? 0);
      const reconstructedImaginary = (split[offset + 2] ?? 0) + (split[offset + 3] ?? 0);
      const absoluteError = Math.hypot(
        reconstructedReal - value[0],
        reconstructedImaginary - value[1],
      );
      const relativeError = absoluteError / Math.max(1, Math.hypot(value[0], value[1]));
      maximumRelativeError = Math.max(maximumRelativeError, relativeError);
    });
  };
  inspect(orbit.values, packed.valuesHiLo);
  inspect(orbit.derivatives, packed.derivativesHiLo);
  return {
    checkedSamples: Math.max(1, orbit.completeIterations + 1),
    glitchCount: 0,
    domainExitCount: 0,
    maximumRelativeError,
    relativeErrorTolerance: 2e-6,
  };
}

async function toggleDeepPrecision(): Promise<void> {
  if (cameraGlobalActionsLocked()) {
    return;
  }
  const activeRenderer = activePrecisionRenderer();
  if (activeRenderer === null) {
    return;
  }
  if (precisionFrontierState.phase === 'building'
    || precisionFrontierState.phase === 'validating') {
    precisionJobAbortController?.abort(
      new DOMException('Deep precision was toggled off.', 'AbortError'),
    );
    return;
  }
  if (
    precisionFrontierState.phase === 'committed'
    && (deepResolutionLock !== null || deepPrecisionEntry !== null)
  ) {
    const entry = deepPrecisionEntry;
    deepResolutionLock = null;
    projectedExactViewScale = null;
    referenceAtlas = createReferenceAtlas();
    deepPrecisionLimitReached = false;
    precisionFrontierState = transitionPrecisionFrontier(
      precisionFrontierState,
      { type: 'release-reference' },
    );
    if (entry !== null && store.state.scene.kind === entry.sceneKind) {
      const restoredCamera: CameraState = {
        ...entry.camera,
        pivot: [...entry.camera.pivot],
      };
      cameraController.setState(restoredCamera);
      store.patchScene({
        explorerScale: { ...entry.explorerScale },
        focusScale: { ...entry.focusScale },
      });
      store.setCamera(restoredCamera);
    }
    deepPrecisionEntry = null;
    ui.setPrecisionFrontier({ phase: 'hidden' });
    ui.announce('Deep precision disabled; restored the reliable entry pose.');
    activeRenderer.invalidate();
    markInteraction();
    return;
  }
  if (precisionFrontierState.phase === 'cancelled'
    || precisionFrontierState.phase === 'failed') {
    precisionFrontierState = transitionPrecisionFrontier(
      precisionFrontierState,
      { type: 'acknowledge' },
    );
    precisionFrontierState = transitionPrecisionFrontier(precisionFrontierState, {
      type: 'observe',
      observation: lastPrecisionObservation,
    });
  }
  if (precisionFrontierState.phase !== 'prompt') {
    return;
  }

  const snapshot = store.state;
  deepPrecisionEntry = {
    sceneKind: snapshot.scene.kind,
    camera: { ...snapshot.camera, pivot: [...snapshot.camera.pivot] },
    explorerScale: { ...snapshot.scene.explorerScale },
    focusScale: { ...snapshot.scene.focusScale },
  };
  deepPrecisionLimitReached = false;
  const request: RenderRequest = {
    camera: snapshot.camera,
    settings: snapshot.settings,
    scene: snapshot.scene,
    mode: 'converging',
    surfaceDistanceHint: currentSurfaceDistanceHint(snapshot.camera),
    projectionDistanceHint: currentProjectionDistanceHint(snapshot.camera),
  };
  const domainId = `${snapshot.scene.kind}-reference-${precisionFrontierState.sequence + 1}`;
  const center = snapshot.scene.kind === 'mandelbrot-landscape'
    ? {
        real: snapshot.scene.landscape.focusReal,
        imaginary: snapshot.scene.landscape.focusImaginary,
      }
    : {
        real: { coefficient: '0', exponent2: 0 },
        imaginary: { coefficient: '0', exponent2: 0 },
      };
  const target = createManualPrecisionTarget({
    id: domainId,
    parentDomainId: precisionFrontierState.activeDomainId,
    center,
    entryScale: deepResolutionCoordinateScale(request),
    targetStops: snapshot.scene.kind === 'mandelbulb' ? 40 : 12,
    guardBits: 64,
  });
  const jobId = `precision-job-${precisionFrontierState.sequence + 1}`;
  precisionFrontierState = transitionPrecisionFrontier(precisionFrontierState, {
    type: 'accept-prompt',
    jobId,
    target,
  });
  const controller = new AbortController();
  precisionJobAbortController = controller;
  renderPrecisionFrontierState();
  modeController.forceConverging();
  scheduleFrame();

  try {
    // Let the prompt paint before host-side exact arithmetic begins.
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    if (controller.signal.aborted) {
      throw controller.signal.reason;
    }

    let nextLock: DeepResolutionLockToken;
    let atlasRevision: number;
    if (snapshot.scene.kind === 'mandelbrot-landscape') {
      const orbit = await precisionReferenceProvider.buildReferenceOrbit({
        center: target.center,
        maxIterations: 256,
        scale: target.targetScale,
        signal: controller.signal,
      });
      const cacheKey = orbit.metadata?.cacheKey;
      if (cacheKey === undefined) {
        throw new Error('The exact reference has no stable cache key.');
      }
      precisionFrontierState = transitionPrecisionFrontier(precisionFrontierState, {
        type: 'build-succeeded',
        jobId,
        candidateCacheKey: cacheKey,
      });
      renderPrecisionFrontierState();
      const validation = validateReferenceDomainCandidate(referenceAtlas, {
        target,
        orbit,
        requiredIterations: 256,
        validation: referenceValidationEvidence(orbit),
      });
      if (!validation.ok) {
        throw new Error(validation.failures.map((failure) => failure.message).join(' '));
      }
      referenceAtlas = commitReferenceDomain(referenceAtlas, validation);
      atlasRevision = referenceAtlas.revision;
      nextLock = activeRenderer.createDeepResolutionLock(request, {
        atlas: referenceAtlas,
        domainId,
      });
    } else {
      precisionRevision += 1;
      atlasRevision = precisionRevision;
      precisionFrontierState = transitionPrecisionFrontier(precisionFrontierState, {
        type: 'build-succeeded',
        jobId,
        candidateCacheKey: `mandelbulb-expansion:${precisionRevision}:${domainId}`,
      });
      renderPrecisionFrontierState();
      await activeRenderer.prepareDeepPathPipeline(controller.signal);
      nextLock = activeRenderer.createDeepResolutionLock(request, {
        revision: precisionRevision,
        domainId,
        targetStops: target.targetStops,
      });
    }

    controller.signal.throwIfAborted();
    const current = store.state;
    if (
      current.scene.kind !== snapshot.scene.kind
      || JSON.stringify(current.scene.focusScale) !== JSON.stringify(snapshot.scene.focusScale)
      || JSON.stringify(current.scene.landscape) !== JSON.stringify(snapshot.scene.landscape)
    ) {
      throw new DOMException('The scene changed while deep precision was prepared.', 'AbortError');
    }
    const currentRequest: RenderRequest = {
      camera: current.camera,
      settings: current.settings,
      scene: current.scene,
      mode: 'converging',
      surfaceDistanceHint: currentSurfaceDistanceHint(current.camera),
      projectionDistanceHint: currentProjectionDistanceHint(current.camera),
      deepResolutionLock: nextLock,
    };
    const decision = activeRenderer.inspectDeepResolution(currentRequest);
    if (!decision.enabled) {
      throw new Error(`Deep arithmetic could not be authorized: ${decision.reason}.`);
    }
    if (controller.signal.aborted) {
      throw controller.signal.reason;
    }
    deepResolutionLock = nextLock;
    precisionFrontierState = transitionPrecisionFrontier(precisionFrontierState, {
      type: 'validation-succeeded',
      jobId,
      domainId,
      atlasRevision,
    });
    renderPrecisionFrontierState('authorized');
    ui.announce(snapshot.scene.kind === 'mandelbulb'
      ? 'Deep Mandelbulb precision enabled. Press G again to return to the entry pose.'
      : 'Reference perturbation enabled for the next 12 binary stops.');
    activeRenderer.invalidate();
    modeController.beginGeometryRefinement();
  } catch (error) {
    deepResolutionLock = null;
    deepPrecisionEntry = null;
    const cancelled = controller.signal.aborted
      || (error instanceof Error && error.name === 'AbortError');
    if (precisionFrontierState.phase === 'building'
      || precisionFrontierState.phase === 'validating') {
      precisionFrontierState = cancelled
        ? transitionPrecisionFrontier(precisionFrontierState, {
            type: 'cancel',
            reason: 'Exact reference construction was cancelled.',
          })
        : transitionPrecisionFrontier(precisionFrontierState, {
            type: 'fail',
            jobId,
            message: error instanceof Error ? error.message : String(error),
          });
    }
    renderPrecisionFrontierState();
  } finally {
    if (precisionJobAbortController === controller) {
      precisionJobAbortController = null;
    }
    scheduleFrame();
  }
}

function cameraGlobalActionsLocked(): boolean {
  return capturePaused
    || cameraPathRecorder !== null
    || animationAbortController !== null
    || automaticTourPreparing
    || automaticTourSession !== null
    || activeFeatureSelectionCancel !== null;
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
    renderStage: modeController.stage,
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
    message: 'Compiling the fractal distance estimators and path tracer on your GPU.',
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
    modeController.beginGeometryRefinement();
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
          surfaceDistanceHint: currentSurfaceDistanceHint(snapshot.camera),
          projectionDistanceHint: currentProjectionDistanceHint(snapshot.camera),
          deepResolutionLock,
          ...(snapshot.scene.kind === 'mandelbrot-landscape'
            && projectedExactViewScale !== null
            ? { exactViewScale: projectedExactViewScale }
            : {}),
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

async function initializeAnimationLibrary(): Promise<void> {
  try {
    await animationAssetRepository.recoverInterrupted();
    await refreshAnimationLibrary();
  } catch (error) {
    ui.setAnimationAssets([]);
    ui.announce(
      `Local animation storage is unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function refreshAnimationLibrary(): Promise<void> {
  ui.setAnimationAssets(await animationAssetRepository.list());
}

async function openAnimationAsset(assetId: string): Promise<void> {
  const opened = await animationAssetRepository.open(assetId);
  if (opened === null || opened.video === null) {
    throw new Error('This animation does not have a completed video yet.');
  }
  ui.setAnimationVideo({ blob: opened.video, filename: opened.manifest.fileName });
  ui.announce(`${opened.manifest.title} opened for playback.`);
}

async function exportAnimationAsset(assetId: string): Promise<void> {
  const exported = await animationAssetRepository.export(assetId);
  downloadBlob(exported.blob, exported.fileName);
  ui.announce(`${exported.fileName} exported.`);
}

async function retryAnimationAsset(
  assetId: string,
  manifest: Awaited<ReturnType<AnimationAssetRepository['list']>>[number],
): Promise<void> {
  const storedRequest = manifest.metadata.autoTourRequest;
  if (storedRequest === null || typeof storedRequest !== 'object' || Array.isArray(storedRequest)) {
    throw new Error('This interrupted asset has no automatic-tour request to retry.');
  }
  if (
    manifest.id !== assetId
    || (manifest.state !== 'draft' && manifest.state !== 'interrupted')
  ) {
    throw new Error('Only a draft or interrupted automatic tour can be restarted.');
  }
  const storedStart = manifest.metadata.startCamera;
  if (storedStart === null || typeof storedStart !== 'object' || Array.isArray(storedStart)) {
    throw new Error('This interrupted asset has no exact starting camera to restore.');
  }
  const start = validateCameraStateV2(storedStart as unknown as CameraStateV2);
  const snapshot = decodeAutomaticTourSnapshot(manifest.metadata.productionSnapshot);
  const request = validateAutoTourStartRequest(storedRequest);
  await startAutomaticTour(
    request,
    manifest,
    start,
    snapshot,
  );
}

async function deleteAnimationAsset(assetId: string): Promise<void> {
  await animationAssetRepository.delete(assetId);
  await refreshAnimationLibrary();
  ui.announce('Animation asset deleted from local storage.');
}

function cancelAutomaticTour(): void {
  cancelAutomaticTourRun?.();
}

function emptyAutomaticTourProgress(
  productionId: string,
  stage: AnimationProductionProgress['stage'],
): AnimationProductionProgress {
  return {
    productionId,
    stage,
    completedFrames: 0,
    totalFrames: 0,
    currentFrameIndex: null,
    fraction: stage === 'completed' ? 1 : 0,
  };
}

function beginDollyTargetMode(clientX: number, clientY: number): void {
  cancelDollyTargetMode?.();
  if (document.pointerLockElement === canvas) {
    document.exitPointerLock();
  }
  const bounds = canvas.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) {
    return;
  }
  const previousFrozen = cameraController.isFrozen;
  cameraController.freeze();
  const overlay = document.createElement('div');
  overlay.className = 'viewport-feature-selector';
  overlay.dataset.mode = 'dolly-target';
  overlay.dataset.dragging = 'false';
  Object.assign(overlay.style, {
    left: `${bounds.left}px`,
    top: `${bounds.top}px`,
    width: `${bounds.width}px`,
    height: `${bounds.height}px`,
    pointerEvents: 'none',
  });
  const instruction = document.createElement('span');
  instruction.className = 'viewport-feature-selector__instruction';
  instruction.textContent = 'Hold right mouse · drag left mouse to frame a dolly target';
  const crosshair = document.createElement('span');
  crosshair.className = 'viewport-dolly-target__crosshair';
  crosshair.style.left = `${Math.min(bounds.width, Math.max(0, clientX - bounds.left))}px`;
  crosshair.style.top = `${Math.min(bounds.height, Math.max(0, clientY - bounds.top))}px`;
  const selection = document.createElement('span');
  selection.className = 'viewport-feature-selector__box';
  overlay.append(instruction, crosshair, selection);
  document.body.append(overlay);

  const listeners = new AbortController();
  let settled = false;
  let dragStart: readonly [number, number] | null = null;
  let selected: { left: number; top: number; width: number; height: number } | null = null;
  const close = (restoreFrozen: boolean): void => {
    if (settled) {
      return;
    }
    settled = true;
    listeners.abort();
    overlay.remove();
    cancelDollyTargetMode = null;
    if (restoreFrozen) {
      cameraController.setFrozen(previousFrozen);
    }
  };
  const cancel = (): void => close(true);
  cancelDollyTargetMode = cancel;

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  }, { capture: true, signal: listeners.signal });
  window.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.button !== 0) {
      return;
    }
    dragStart = [
      Math.min(bounds.width, Math.max(0, event.clientX - bounds.left)),
      Math.min(bounds.height, Math.max(0, event.clientY - bounds.top)),
    ];
    overlay.dataset.dragging = 'true';
  }, { capture: true, signal: listeners.signal });
  window.addEventListener('mousemove', (event) => {
    if (dragStart === null) {
      return;
    }
    selected = fixedAspectRectangle(
      dragStart,
      [
        Math.min(bounds.width, Math.max(0, event.clientX - bounds.left)),
        Math.min(bounds.height, Math.max(0, event.clientY - bounds.top)),
      ],
      bounds.width,
      bounds.height,
      bounds.width / bounds.height,
    );
    Object.assign(selection.style, {
      left: `${selected.left}px`,
      top: `${selected.top}px`,
      width: `${selected.width}px`,
      height: `${selected.height}px`,
    });
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true, signal: listeners.signal });
  window.addEventListener('mouseup', (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.button === 2) {
      cancel();
      return;
    }
    if (event.button !== 0 || selected === null) {
      return;
    }
    const completed = selected;
    close(false);
    void dollyToViewportSelection(completed, bounds)
      .catch((error: unknown) => {
        ui.announce(error instanceof Error ? error.message : String(error));
      })
      .finally(() => cameraController.setFrozen(previousFrozen));
  }, { capture: true, signal: listeners.signal });
}

function fixedAspectRectangle(
  start: readonly [number, number],
  end: readonly [number, number],
  viewportWidth: number,
  viewportHeight: number,
  aspectRatio: number,
): { left: number; top: number; width: number; height: number } {
  const signX = end[0] >= start[0] ? 1 : -1;
  const signY = end[1] >= start[1] ? 1 : -1;
  const maximumWidth = signX > 0 ? viewportWidth - start[0] : start[0];
  const maximumHeight = signY > 0 ? viewportHeight - start[1] : start[1];
  let width = Math.abs(end[0] - start[0]);
  let height = Math.abs(end[1] - start[1]);
  if (width / Math.max(height, 1e-9) > aspectRatio) {
    height = width / aspectRatio;
  } else {
    width = height * aspectRatio;
  }
  const fit = Math.min(
    1,
    maximumWidth / Math.max(width, 1e-9),
    maximumHeight / Math.max(height, 1e-9),
  );
  width *= fit;
  height *= fit;
  return {
    left: signX > 0 ? start[0] : start[0] - width,
    top: signY > 0 ? start[1] : start[1] - height,
    width,
    height,
  };
}

async function dollyToViewportSelection(
  box: { left: number; top: number; width: number; height: number },
  bounds: DOMRect,
): Promise<void> {
  if (box.width < 8 || box.height < 8) {
    throw new Error('Drag a larger target rectangle to dolly toward it.');
  }
  const activeRenderer = renderer;
  if (activeRenderer === null || gpuPaused) {
    throw new Error('The renderer is not ready for target selection.');
  }
  const normalizedX = (box.left + box.width * 0.5) / bounds.width;
  const normalizedY = (box.top + box.height * 0.5) / bounds.height;
  const inspection = await activeRenderer.inspectPixel(normalizedX, normalizedY);
  if (!inspection.hit || inspection.distance <= 0) {
    throw new Error('The selected target does not contain visible fractal geometry.');
  }
  const camera = store.state.camera;
  const pose = getCameraPose(camera);
  const tangent = Math.tan(store.state.settings.fovDegrees * Math.PI / 360);
  const viewX = (normalizedX * 2 - 1) * (bounds.width / bounds.height) * tangent;
  const viewY = (1 - normalizedY * 2) * tangent;
  const direction = addVec3(
    pose.forward,
    addVec3(scaleVec3(pose.right, viewX), scaleVec3(pose.up, viewY)),
  );
  const directionLength = Math.max(Number.MIN_VALUE, Math.hypot(...direction));
  const ray = scaleVec3(direction, 1 / directionLength);
  const target = addVec3(pose.position, scaleVec3(ray, inspection.distance));
  const selectionScale = Math.min(0.95, Math.max(0.01, box.height / bounds.height));
  const standOff = Math.max(Number.MIN_VALUE, inspection.distance * selectionScale);
  const outward = scaleVec3(ray, -1);
  const next: CameraState = {
    pivot: target,
    yawDegrees: Math.atan2(outward[1], outward[0]) * 180 / Math.PI,
    pitchDegrees: Math.asin(Math.min(1, Math.max(-1, outward[2]))) * 180 / Math.PI,
    log2Distance: Math.max(MIN_LOG2_DISTANCE, Math.log2(standOff)),
    movementRate: camera.movementRate,
  };
  // Pivot, orientation and standoff reconstruct the same physical fixed-FOV
  // camera position; no focal-length zoom is involved.
  cameraController.setState(next);
  store.setCamera(next);
  invalidateSurfaceProximity();
  markInteraction();
}

class LiveNavigationFieldProvider implements NavigationFieldProvider {
  public constructor(
    private readonly activeRenderer: WebGPURenderer,
    private readonly snapshot: AutomaticTourProductionSnapshot,
  ) {}

  private async renderCamera(
    camera: CameraStateV2,
    checkpoint: PrecisionCheckpointV3,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const projection = requireActiveCheckpointProjection({
      frame: {
        frameIndex: 0,
        checkpointId: checkpoint.id,
        camera,
      },
      checkpoint,
      scene: this.snapshot.scene,
    });
    const resolution = resolutionFor('flight');
    this.activeRenderer.resize(resolution.width, resolution.height);
    await this.activeRenderer.renderFrame({
      ...projection.render,
      settings: this.snapshot.settings,
      mode: 'flight',
      seed: 0x7f4a7c15,
    });
    signal?.throwIfAborted();
  }

  public async sampleNavigationField(request: NavigationFieldRequest) {
    request.signal?.throwIfAborted();
    await this.renderCamera(request.camera, request.checkpoint, request.signal);
    const preferred = request.nextFeatureBox;
    const points: Array<readonly [number, number]> = [
      [0.5, 0.5],
      [0.34, 0.42],
      [0.66, 0.42],
      [0.3, 0.62],
      [0.7, 0.62],
    ];
    if (preferred !== undefined) {
      points.unshift([
        (preferred.left + preferred.right) * 0.5,
        (preferred.top + preferred.bottom) * 0.5,
      ]);
    }
    const uniquePoints = points.filter((point, index) =>
      points.findIndex((candidate) =>
        Math.abs(candidate[0] - point[0]) < 1e-9
        && Math.abs(candidate[1] - point[1]) < 1e-9,
      ) === index,
    );
    const basis = cameraBasisFromQuaternion(request.camera.orientation);
    const candidates: NavigationFeatureCandidate[] = [];
    for (const [index, point] of uniquePoints.entries()) {
      request.signal?.throwIfAborted();
      const inspection = await this.activeRenderer.inspectPixel(point[0], point[1])
        .catch(() => null);
      const hitDetail = inspection?.hit === true
        ? Math.min(1, 0.25 + inspection.orbitIterations / 192)
        : 0.12;
      const clearance = inspection?.hit === true
        ? Math.min(1, Math.max(
            0.08,
            inspection.distance / (4 * automaticTourScaleApproximation(
              request.camera.explorerScale,
              request.checkpoint.chartScale,
            )),
          ))
        : 0.55;
      const direction = [
        basis.forward[0] + basis.right[0] * (point[0] - 0.5) * 0.9
          + basis.up[0] * (0.5 - point[1]) * 0.55,
        basis.forward[1] + basis.right[1] * (point[0] - 0.5) * 0.9
          + basis.up[1] * (0.5 - point[1]) * 0.55,
        basis.forward[2] + basis.right[2] * (point[0] - 0.5) * 0.9
          + basis.up[2] * (0.5 - point[1]) * 0.55,
      ] as const;
      const directionLength = Math.max(1e-12, Math.hypot(...direction));
      const unitDirection = direction.map((component) => component / directionLength) as [
        number,
        number,
        number,
      ];
      const stepAmount = inspection?.hit === true
        ? Math.min(0.8, Math.max(0.18, clearance * 0.65))
        : 0.24;
      const position = offsetExactPosition(
        request.camera.position,
        unitDirection,
        request.camera.explorerScale,
        stepAmount,
      );
      candidates.push({
        id: `${request.checkpoint.id}-feature-${index}-${point[0].toFixed(3)}-${point[1].toFixed(3)}`,
        pose: {
          ...request.camera,
          position,
          explorerScale: request.targetDepth,
        },
        screenPosition: point,
        screenBounds: {
          left: Math.max(0, point[0] - 0.08),
          top: Math.max(0, point[1] - 0.08),
          right: Math.min(1, point[0] + 0.08),
          bottom: Math.min(1, point[1] + 0.08),
        },
        depthProgress: 1,
        detail: hitDetail,
        clearance,
        continuity: 1 - Math.min(1, Math.hypot(point[0] - 0.5, point[1] - 0.5)),
        occlusionRisk: inspection?.hit === true ? Math.max(0, 0.4 - clearance) : 0.2,
        suggestedBankDegrees: (0.5 - point[0]) * 12,
      });
    }
    return { candidates };
  }

  public async validateSweep(request: SweepValidationRequest): Promise<SweepValidationResult> {
    request.signal?.throwIfAborted();
    const lastIndex = request.frames.length - 1;
    const sampleIndices = new Set<number>([0, lastIndex]);
    const sampleIntervals = Math.min(6, Math.max(1, lastIndex));
    for (let sample = 1; sample < sampleIntervals; sample += 1) {
      sampleIndices.add(Math.round(lastIndex * sample / sampleIntervals));
    }
    const candidatePoint = request.candidate.screenPosition;
    const inspectionPoints: ReadonlyArray<readonly [number, number]> = [
      [0.5, 0.5],
      candidatePoint,
      [1 - candidatePoint[0], 1 - candidatePoint[1]],
    ];
    let minimumClearance = Number.POSITIVE_INFINITY;
    let unknownSamples = 0;
    for (const frameIndex of [...sampleIndices].sort((left, right) => left - right)) {
      const frame = request.frames[frameIndex];
      if (frame === undefined) {
        unknownSamples += 1;
        continue;
      }
      try {
        await this.renderCamera(frame.camera, request.checkpoint, request.signal);
        const localScale = automaticTourScaleApproximation(
          frame.camera.explorerScale,
          request.checkpoint.chartScale,
        );
        for (const point of inspectionPoints) {
          const inspection = await this.activeRenderer.inspectPixel(point[0], point[1]);
          if (inspection.hit) {
            minimumClearance = Math.min(
              minimumClearance,
              inspection.distance / localScale,
            );
          }
        }
      } catch (error) {
        if (request.signal?.aborted) {
          throw error;
        }
        unknownSamples += 1;
      }
    }
    if (!Number.isFinite(minimumClearance)) {
      minimumClearance = 1;
    }
    minimumClearance = Math.max(0, minimumClearance);
    const safe = unknownSamples === 0 && minimumClearance >= request.requiredClearance;
    return {
      safe,
      minimumClearance,
      unknownSamples,
      ...(safe
        ? {}
        : {
            reason: unknownSamples > 0
              ? `${unknownSamples} flight clearance samples could not be inspected.`
              : 'The view-space sweep does not preserve the requested camera clearance.',
          }),
    };
  }
}

function automaticTourScaleApproximation(
  scale: CameraStateV2['explorerScale'],
  reference: CameraStateV2['explorerScale'],
): number {
  const localLog2 = binaryScaleToLog2(scale) - binaryScaleToLog2(reference);
  return Math.max(
    Number.MIN_VALUE,
    2 ** Math.max(-1_022, Math.min(1_023, localLog2)),
  );
}

function offsetExactPosition(
  position: ExactVec3,
  direction: readonly [number, number, number],
  scale: CameraStateV2['explorerScale'],
  amount: number,
): ExactVec3 {
  return position.map((component, index) => addDyadic(
    component,
    scaledDyadic((direction[index] ?? 0) * amount, scale),
  )) as unknown as ExactVec3;
}

function scaledDyadic(value: number, scale: CameraStateV2['explorerScale']) {
  if (value === 0) {
    return { coefficient: '0', exponent2: 0 };
  }
  const mantissaValue = value * 2 ** scale.fraction;
  const dyadic = numberToDyadic(mantissaValue);
  const exponent2 = dyadic.exponent2 + scale.octave;
  if (!Number.isSafeInteger(exponent2)) {
    throw new RangeError('The automatic-tour exact position exceeded its dyadic exponent range.');
  }
  return normalizeDyadic({ coefficient: dyadic.coefficient, exponent2 });
}

interface AutomaticTourProductionSnapshot {
  readonly settings: ApplicationState['settings'];
  readonly scene: ApplicationState['scene'];
}

function cloneAutomaticTourSnapshot(
  source: Pick<ApplicationState, 'settings' | 'scene'>,
): AutomaticTourProductionSnapshot {
  return JSON.parse(JSON.stringify({
    settings: source.settings,
    scene: source.scene,
  })) as AutomaticTourProductionSnapshot;
}

function decodeAutomaticTourSnapshot(
  value: AnimationAssetJsonValue | undefined,
): AutomaticTourProductionSnapshot {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('This interrupted asset has no production scene to restore.');
  }
  const record = value as { readonly [key: string]: AnimationAssetJsonValue };
  const settings = record.settings;
  const scene = record.scene;
  if (
    settings === null
    || scene === null
    || typeof settings !== 'object'
    || typeof scene !== 'object'
    || Array.isArray(settings)
    || Array.isArray(scene)
  ) {
    throw new Error('This interrupted asset has an invalid production scene snapshot.');
  }
  try {
    return cloneAutomaticTourSnapshot({
      settings: clampSettings(
        settings as unknown as Partial<ApplicationState['settings']>,
        initialState.settings,
      ),
      scene: sanitizeScene(
        scene as unknown as Partial<ApplicationState['scene']>,
        initialState.scene,
      ),
    });
  } catch {
    throw new Error('This interrupted asset has an invalid production scene snapshot.');
  }
}

function decodeAutomaticTourPath(value: AnimationAssetJsonValue | undefined): CameraPathV3 {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('This interrupted asset has no exact camera path to restart.');
  }
  return validateCameraPathV3(value as unknown as CameraPathV3);
}

async function startAutomaticTour(
  request: AutoTourStartRequest,
  retryManifest: AnimationAssetManifest | null = null,
  retryStart: CameraStateV2 | null = null,
  retrySnapshot: AutomaticTourProductionSnapshot | null = null,
): Promise<void> {
  const activeRenderer = renderer;
  if (!activeRenderer || gpuPaused) {
    throw new Error('The renderer is not ready yet.');
  }
  if (
    automaticTourPreparing
    || automaticTourSession !== null
    || animationAbortController !== null
    || cameraPathRecorder !== null
  ) {
    throw new Error('Finish the current recording or render before starting an automatic tour.');
  }

  const currentSnapshot = store.state;
  const productionSnapshot = retrySnapshot ?? cloneAutomaticTourSnapshot(currentSnapshot);
  if (
    productionSnapshot.scene.kind === 'mandelbulb'
    && request.finalDepthN > -MANDELBULB_LEGACY_DEPTH_FLOOR.octave
  ) {
    throw new Error(
      `The current 3D Mandelbulb estimator is exact only through 2^${MANDELBULB_LEGACY_DEPTH_FLOOR.octave}. Choose a final N of ${-MANDELBULB_LEGACY_DEPTH_FLOOR.octave} or less, or switch to Mandelbrot Landscape for deeper perturbation tours.`,
    );
  }
  const start = retryStart === null
    ? currentAppliedCameraV2()
    : validateCameraStateV2(retryStart);
  const resolution = getOfflineResolution(request.resolution);
  const quality = getOfflineQuality(request.quality);
  const previousFrozen = cameraController.isFrozen;
  const productionController = new AbortController();
  const productionId = `automatic-tour-${Date.now().toString(36)}`;
  const initialCheckpointOrigin = productionSnapshot.scene.kind === 'mandelbrot-landscape'
    ? exactVec3FromNumber(productionSnapshot.scene.landscape.focusWorld)
    : start.position;
  const initialCheckpoint: PrecisionCheckpointV3 = {
    id: `${productionId}-root`,
    activationFrameIndex: 0,
    origin: initialCheckpointOrigin,
    chartScale: { ...start.explorerScale },
    ...(productionSnapshot.scene.kind === 'mandelbrot-landscape'
      ? { focus: initialCheckpointOrigin }
      : {}),
    directScaleFloor: adjustBinaryScale(start.explorerScale, -12, {
      minimum: request.finalDepth,
    }),
    source: 'initial',
  };
  const frameCanvas = typeof OffscreenCanvas === 'undefined'
    ? document.createElement('canvas')
    : new OffscreenCanvas(1, 1);
  const productionPreview = document.createElement('canvas');
  productionPreview.className = 'automatic-tour-frame-preview';
  productionPreview.hidden = true;
  productionPreview.setAttribute('aria-label', 'Latest converged automatic-tour frame');
  const productionPreviewContext = productionPreview.getContext('2d', { alpha: false });
  if (productionPreviewContext === null) {
    throw new Error('A 2D canvas is required to present completed tour frames.');
  }
  const provider = new LiveNavigationFieldProvider(activeRenderer, productionSnapshot);
  let draft: AnimationAssetManifest | null = null;
  let automaticTourAssetId: string | null = retryManifest?.id ?? null;
  let videoSink: AnimationVideoSink | null = null;
  let encoder: SequentialWebMEncoder | null = null;
  let pendingFrame: TiledFrameImage | null = null;
  let productionStateInitialized = false;

  automaticTourPreparing = true;
  cancelAutomaticTourRun = () => productionController.abort(new DOMException(
    'Automatic tour preparation was cancelled.',
    'AbortError',
  ));
  capturePaused = true;
  cancelScheduledFrame();
  cameraController.freeze();
  canvas.parentElement?.append(productionPreview);
  ui.setAnimationVideo(null);
  ui.setAutoTourProgress(emptyAutomaticTourProgress(productionId, 'planning'));
  try {
    productionController.signal.throwIfAborted();
    await waitForRenderLoopIdle(productionController.signal);
    productionController.signal.throwIfAborted();
    if (activeRenderer !== renderer || disposed) {
      throw new Error('The renderer changed while preparing the automatic tour.');
    }
  } catch (error) {
    automaticTourPreparing = false;
    cancelAutomaticTourRun = null;
    capturePaused = false;
    productionPreview.remove();
    if (!disposed) {
      const cancelled = productionController.signal.aborted
        || (error instanceof Error && error.name === 'AbortError');
      ui.setAutoTourProgress(emptyAutomaticTourProgress(
        productionId,
        cancelled ? 'cancelled' : 'failed',
      ));
      cameraController.setFrozen(previousFrozen);
      if (activeRenderer === renderer) {
        activeRenderer.invalidate();
      }
      lastFrameAt = performance.now();
      scheduleFrame();
    }
    throw error;
  }

  const session = createAnimationProduction<AnimationAssetManifest>({
    id: productionId,
    signal: productionController.signal,
    async plan({ signal }) {
      const path = retryManifest === null
        ? await planAutoTourPath({
            start,
            finalDepth: request.finalDepth,
            durationSeconds: request.durationSeconds,
            frameRate: 30,
            seed: request.seed,
            nextFeatureBox: request.featureBias,
            clearanceRadius: 0.035,
            checkpoint: initialCheckpoint,
          }, provider, signal)
        : decodeAutomaticTourPath(retryManifest.metadata.cameraPathV3);
      if (retryManifest !== null) {
        if (
          (retryManifest.state !== 'draft' && retryManifest.state !== 'interrupted')
          || retryManifest.width !== resolution.width
          || retryManifest.height !== resolution.height
          || retryManifest.totalFrames !== path.frames.length
          || path.frameRate !== 30
          || Math.abs(path.durationSeconds - request.durationSeconds) > 1e-6
          || binaryScaleToLog2(path.finalDepth) !== -request.finalDepthN
          || JSON.stringify(path.frames[0]?.camera) !== JSON.stringify(start)
        ) {
          throw new Error('The interrupted asset no longer matches its deterministic tour plan.');
        }
        draft = retryManifest;
      } else {
        draft = await animationAssetRepository.createDraft({
          title: `Depth tour 2^-${request.finalDepthN}`,
          fileName: `mandelbulb-depth-${request.finalDepthN}.webm`,
          width: resolution.width,
          height: resolution.height,
          totalFrames: path.frames.length,
          metadata: {
            autoTourRequest: JSON.parse(JSON.stringify(request)) as AnimationAssetJsonValue,
            startCamera: JSON.parse(JSON.stringify(start)) as AnimationAssetJsonValue,
            productionSnapshot: JSON.parse(JSON.stringify(
              productionSnapshot,
            )) as AnimationAssetJsonValue,
            cameraPathV3: JSON.parse(JSON.stringify(path)) as AnimationAssetJsonValue,
            cameraPathVersion: path.version,
            checkpointStops: 12,
          },
        });
      }
      automaticTourAssetId = draft.id;
      videoSink = await animationAssetRepository.beginVideo(draft.id);
      await refreshAnimationLibrary();
      encoder = await createSequentialWebMEncoder({
        sink: videoSink,
        canvas: frameCanvas,
        width: resolution.width,
        height: resolution.height,
        expectedFrames: path.frames.length,
        signal,
      });
      return path;
    },
    callbacks: {
      async previewTransition(context): Promise<void> {
        context.signal.throwIfAborted();
        if (!productionStateInitialized) {
          resetPrecisionWorkflow();
          store.patchSettings(productionSnapshot.settings);
          productionStateInitialized = true;
        }
        productionPreview.hidden = true;
        const projection = requireActiveCheckpointProjection({
          frame: context.frame,
          checkpoint: context.checkpoint,
          scene: productionSnapshot.scene,
        });
        applyAutomaticTourRenderPatch(projection.render);
        const liveResolution = resolutionFor('flight');
        activeRenderer.resize(liveResolution.width, liveResolution.height);
        const result = await activeRenderer.renderFrame({
          ...projection.render,
          settings: productionSnapshot.settings,
          mode: 'flight',
          deepResolutionLock,
          seed: (0x6d2b79f5 ^ context.frame.frameIndex) >>> 0,
        });
        canvas.dataset.mode = result.mode;
        canvas.dataset.samples = String(result.samples);
        updateTelemetry(result, liveResolution);
      },
      async settleFrame(context): Promise<void> {
        context.signal.throwIfAborted();
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      },
      async buildCheckpoint(context): Promise<void> {
        await buildAutomaticTourCheckpoint(
          context.frame,
          context.checkpoint,
          context.signal,
          productionSnapshot,
        );
      },
      async refineGeometry(context): Promise<void> {
        const projection = requireActiveCheckpointProjection({
          frame: context.frame,
          checkpoint: context.checkpoint,
          scene: productionSnapshot.scene,
        });
        const liveResolution = resolutionFor('converging');
        activeRenderer.resize(liveResolution.width, liveResolution.height);
        activeRenderer.invalidate();
        let remainingPasses = 3;
        let result: RenderFrameResult;
        do {
          context.signal.throwIfAborted();
          result = await activeRenderer.renderFrame({
            ...projection.render,
            settings: { ...productionSnapshot.settings, maxBounces: 1 },
            mode: 'converging',
            deepResolutionLock,
            seed: (0x9e3779b9 ^ context.frame.frameIndex) >>> 0,
          });
          updateTelemetry(result, liveResolution);
          remainingPasses -= 1;
        } while (remainingPasses > 0 && result.geometryStatus !== 'full');
      },
      async accumulateTransport(context): Promise<void> {
        const projection = requireActiveCheckpointProjection({
          frame: context.frame,
          checkpoint: context.checkpoint,
          scene: productionSnapshot.scene,
        });
        pendingFrame = await activeRenderer.renderTiledFrame({
          ...projection.render,
          settings: productionSnapshot.settings,
          mode: 'converging',
          deepResolutionLock,
          seed: (0x85ebca6b ^ context.frame.frameIndex) >>> 0,
        }, {
          width: resolution.width,
          height: resolution.height,
          samplesPerPixel: 64,
          maxIterations: quality.maxIterations,
          maxSteps: quality.maxSteps,
          maxBounces: quality.maxBounces,
          adaptiveConvergence: {
            minimumSamplesPerPixel: 64,
            standardErrorThreshold: 0.01,
            maximumSamplesPerPixel: 4_096,
            maxFrameTimeMs: 120_000,
          },
          signal: context.signal,
        });
        productionPreview.width = pendingFrame.width;
        productionPreview.height = pendingFrame.height;
        productionPreviewContext.putImageData(pendingFrame, 0, 0);
        productionPreview.hidden = false;
      },
      async encodeFrame(): Promise<void> {
        if (encoder === null || pendingFrame === null) {
          throw new Error('The automatic-tour frame encoder was not initialized.');
        }
        const evidence = pendingFrame.quality;
        const accepted = evidence.converged;
        const targetSamples = accepted
          ? evidence.achievedSamples
          : Math.max(evidence.achievedSamples + 1, evidence.maximumSamplesPerPixel);
        await encoder.addFrame(pendingFrame, {
          achievedSamples: evidence.achievedSamples,
          targetSamples,
          ...(accepted
            ? {}
            : {
                reason: evidence.stopReason === 'time-budget' ? 'time-budget' as const : 'other' as const,
                variance: evidence.variance,
                note: evidence.stopReason === 'maximum-samples'
                  ? `Reached ${evidence.maximumSamplesPerPixel.toLocaleString()} spp at standard error ${evidence.standardError.toExponential(3)}.`
                  : `Stopped after ${(evidence.elapsedMs / 1_000).toFixed(1)} s at standard error ${evidence.standardError.toExponential(3)}.`,
              }),
        });
        pendingFrame = null;
      },
      async persistFrame(): Promise<void> {
        if (draft === null || encoder === null) {
          throw new Error('The animation asset was not initialized.');
        }
        await animationAssetRepository.checkpoint(draft.id, encoder.checkpoint);
      },
      async finalize(): Promise<AnimationAssetManifest> {
        if (draft === null || encoder === null || videoSink === null) {
          throw new Error('The animation asset was not initialized.');
        }
        const encoding = await encoder.finalize();
        return animationAssetRepository.complete(draft.id, {
          sink: videoSink,
          codec: encoding.codec,
          checkpoint: encoder.checkpoint,
          underConvergedFrames: encoding.underConvergedFrames,
        });
      },
      async cancelled(_context, reason): Promise<void> {
        await encoder?.cancel(reason).catch(() => undefined);
        if (draft !== null) {
          await interruptAutomaticTourAsset(draft.id, reason);
        }
      },
      async failed(_context, error): Promise<void> {
        await encoder?.cancel(error).catch(() => undefined);
        if (draft !== null) {
          await interruptAutomaticTourAsset(draft.id, error);
        }
      },
    },
  });
  automaticTourSession = session;
  automaticTourPreparing = false;
  cancelAutomaticTourRun = () => session.cancel();
  let unsubscribeProgress = (): void => undefined;

  try {
    const runPromise = session.start();
    unsubscribeProgress = session.subscribe((progress) => {
      if (!disposed) {
        ui.setAutoTourProgress(progress);
      }
    });
    const result = await runPromise;
    if (result.status === 'completed') {
      if (!disposed) {
        await refreshAnimationLibrary().catch(() => undefined);
        const opened = await animationAssetRepository.open(result.output.id).catch(() => null);
        if (opened?.video) {
          ui.setAnimationVideo({ blob: opened.video, filename: opened.manifest.fileName });
        }
        ui.announce('Automatic depth tour completed and saved locally.');
      }
    } else if (!disposed) {
      await refreshAnimationLibrary().catch(() => undefined);
      const retainedId = automaticTourAssetId;
      const retained = retainedId === null
        ? null
        : await animationAssetRepository.persistence.getManifest(retainedId).catch(() => null);
      ui.announce(retained === null
        ? 'Automatic depth tour cancelled before its exact path was saved.'
        : 'Automatic depth tour cancelled; its exact camera path was preserved for restart.');
    }
  } catch (error) {
    if (!disposed) {
      await refreshAnimationLibrary().catch(() => undefined);
    }
    throw error;
  } finally {
    unsubscribeProgress();
    automaticTourSession = null;
    cancelAutomaticTourRun = null;
    if (productionSnapshot.scene.kind === 'mandelbrot-landscape' && deepResolutionLock !== null) {
      projectedExactViewScale = { ...store.state.scene.explorerScale };
    }
    productionPreview.remove();
    capturePaused = false;
    if (!disposed) {
      cameraController.setFrozen(previousFrozen);
      const liveResolution = resolutionFor('converging');
      if (activeRenderer === renderer) {
        activeRenderer.resize(liveResolution.width, liveResolution.height);
        activeRenderer.invalidate();
      }
      modeController.beginGeometryRefinement();
      lastFrameAt = performance.now();
      scheduleFrame();
    }
  }
}

function applyAutomaticTourRenderPatch(patch: ActiveCheckpointRenderPatch): void {
  cameraController.setState(patch.camera);
  store.patchScene(patch.scene);
  store.setCamera(patch.camera);
  invalidateSurfaceProximity();
}

async function buildAutomaticTourCheckpoint(
  frame: CameraPathFrameV3,
  checkpoint: PrecisionCheckpointV3,
  signal: AbortSignal,
  snapshot: AutomaticTourProductionSnapshot,
): Promise<void> {
  signal.throwIfAborted();
  const activeRenderer = renderer;
  if (activeRenderer === null) {
    throw new Error('The renderer is unavailable for a precision checkpoint.');
  }
  const projection = requireActiveCheckpointProjection({
    frame,
    checkpoint,
    scene: snapshot.scene,
  });
  const scene = projection.render.scene;
  const request: RenderRequest = {
    ...projection.render,
    settings: snapshot.settings,
    mode: 'converging',
  };
  const target = createManualPrecisionTarget({
    id: checkpoint.id,
    parentDomainId: scene.kind === 'mandelbrot-landscape'
      ? referenceAtlas.activeDomainId
      : deepResolutionLock?.domainId ?? null,
    center: scene.kind === 'mandelbrot-landscape'
      ? {
          real: scene.landscape.focusReal,
          imaginary: scene.landscape.focusImaginary,
        }
      : {
          real: { coefficient: '0', exponent2: 0 },
          imaginary: { coefficient: '0', exponent2: 0 },
        },
    entryScale: deepResolutionCoordinateScale(request),
    targetStops: 12,
    guardBits: 64,
  });

  let nextLock: DeepResolutionLockToken;
  if (scene.kind === 'mandelbrot-landscape') {
    const built = await buildValidateAndCommitManualReference(referenceAtlas, target, {
      provider: precisionReferenceProvider,
      maxIterations: 256,
      signal,
    });
    if (!built.ok) {
      throw new Error(built.failure.message);
    }
    referenceAtlas = built.atlas;
    nextLock = activeRenderer.createDeepResolutionLock(request, {
      atlas: referenceAtlas,
      domainId: target.id,
    });
  } else {
    precisionRevision += 1;
    nextLock = activeRenderer.createDeepResolutionLock(request, {
      revision: precisionRevision,
      domainId: target.id,
      targetStops: 12,
    });
  }
  const decision = activeRenderer.inspectDeepResolution({
    ...request,
    deepResolutionLock: nextLock,
  });
  if (!decision.enabled) {
    throw new Error(`Precision checkpoint could not be authorized: ${decision.reason}.`);
  }
  deepResolutionLock = nextLock;
  if (scene.kind === 'mandelbrot-landscape') {
    projectedExactViewScale = { ...frame.camera.explorerScale };
  }
  activeRenderer.invalidate();
}

async function interruptAutomaticTourAsset(assetId: string, reason: unknown): Promise<void> {
  try {
    const manifest = await animationAssetRepository.persistence.getManifest(assetId);
    if (manifest?.state === 'rendering') {
      await animationAssetRepository.interrupt(
        assetId,
        reason instanceof Error ? reason.message : String(reason),
      );
    } else if (manifest?.state === 'draft') {
      await animationAssetRepository.delete(assetId);
    }
  } catch {
    // The encoder already discarded its partial sink; retain the original error.
  }
}

function selectAutoTourFeatureBias(
  request: AutoTourFeatureBiasSelectionRequest,
): Promise<NonNullable<AutoTourStartRequest['featureBias']> | null> {
  activeFeatureSelectionCancel?.();
  ui.setPanelOpen(false, false);
  const previousFrozen = cameraController.isFrozen;
  cameraController.freeze();
  const bounds = canvas.getBoundingClientRect();
  const selector = document.createElement('div');
  selector.className = 'viewport-feature-selector';
  selector.dataset.dragging = 'false';
  selector.setAttribute('role', 'dialog');
  selector.setAttribute('aria-label', 'Select an automatic-tour feature area');
  selector.tabIndex = 0;
  Object.assign(selector.style, {
    left: `${bounds.left}px`,
    top: `${bounds.top}px`,
    width: `${bounds.width}px`,
    height: `${bounds.height}px`,
  });
  const instruction = document.createElement('span');
  instruction.className = 'viewport-feature-selector__instruction';
  instruction.textContent = 'Drag a feature area · Esc or right-click cancels';
  const selection = document.createElement('span');
  selection.className = 'viewport-feature-selector__box';
  selector.append(instruction, selection);
  document.body.append(selector);
  selector.focus();

  return new Promise((resolve) => {
    const listeners = new AbortController();
    let settled = false;
    let start: readonly [number, number] | null = null;
    let selected: { left: number; top: number; width: number; height: number } | null = null;
    const cleanup = (value: NonNullable<AutoTourStartRequest['featureBias']> | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      listeners.abort();
      selector.remove();
      activeFeatureSelectionCancel = null;
      cameraController.setFrozen(previousFrozen);
      resolve(value);
    };
    activeFeatureSelectionCancel = () => cleanup(null);

    selector.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      cleanup(null);
    }, { signal: listeners.signal });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cleanup(null);
      }
    }, { signal: listeners.signal });
    selector.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) {
        return;
      }
      start = [
        Math.min(bounds.width, Math.max(0, event.clientX - bounds.left)),
        Math.min(bounds.height, Math.max(0, event.clientY - bounds.top)),
      ];
      selector.dataset.dragging = 'true';
      selector.setPointerCapture(event.pointerId);
      event.preventDefault();
    }, { signal: listeners.signal });
    selector.addEventListener('pointermove', (event) => {
      if (start === null) {
        return;
      }
      const endX = Math.min(bounds.width, Math.max(0, event.clientX - bounds.left));
      const endY = Math.min(bounds.height, Math.max(0, event.clientY - bounds.top));
      const signX = endX >= start[0] ? 1 : -1;
      const signY = endY >= start[1] ? 1 : -1;
      const maximumWidth = signX > 0 ? bounds.width - start[0] : start[0];
      const maximumHeight = signY > 0 ? bounds.height - start[1] : start[1];
      let width = Math.abs(endX - start[0]);
      let height = Math.abs(endY - start[1]);
      if (width / Math.max(height, 1e-9) > request.aspectRatio) {
        height = width / request.aspectRatio;
      } else {
        width = height * request.aspectRatio;
      }
      const fit = Math.min(
        1,
        maximumWidth / Math.max(width, 1e-9),
        maximumHeight / Math.max(height, 1e-9),
      );
      width *= fit;
      height *= fit;
      selected = {
        left: signX > 0 ? start[0] : start[0] - width,
        top: signY > 0 ? start[1] : start[1] - height,
        width,
        height,
      };
      Object.assign(selection.style, {
        left: `${selected.left}px`,
        top: `${selected.top}px`,
        width: `${selected.width}px`,
        height: `${selected.height}px`,
      });
      event.preventDefault();
    }, { signal: listeners.signal });
    selector.addEventListener('pointerup', (event) => {
      if (start === null || selected === null) {
        cleanup(null);
        return;
      }
      if (selector.hasPointerCapture(event.pointerId)) {
        selector.releasePointerCapture(event.pointerId);
      }
      const minimumSize = 8;
      const value = selected.width < minimumSize || selected.height < minimumSize
        ? null
        : {
            left: selected.left / Math.max(1, bounds.width),
            top: selected.top / Math.max(1, bounds.height),
            right: (selected.left + selected.width) / Math.max(1, bounds.width),
            bottom: (selected.top + selected.height) / Math.max(1, bounds.height),
          };
      cleanup(value);
    }, { signal: listeners.signal });
    selector.addEventListener('pointercancel', () => cleanup(null), {
      signal: listeners.signal,
    });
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
      deepAvailable: deepResolutionLock !== null,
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
            deepResolutionLock,
            ...(snapshot.scene.kind === 'mandelbrot-landscape'
              && projectedExactViewScale !== null
              ? { exactViewScale: projectedExactViewScale }
              : {}),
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
      invalidateSurfaceProximity();
    }
    modeController.beginGeometryRefinement();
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

function waitForRenderLoopIdle(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!renderInFlight) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      idleWaiters.delete(resolveIdle);
      signal?.removeEventListener('abort', rejectAbort);
    };
    const resolveIdle = (): void => {
      cleanup();
      resolve();
    };
    const rejectAbort = (): void => {
      cleanup();
      reject(signal?.reason ?? new DOMException('The render wait was cancelled.', 'AbortError'));
    };
    idleWaiters.add(resolveIdle);
    signal?.addEventListener('abort', rejectAbort, { once: true });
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
  cancelAutomaticTourRun?.();
  automaticTourSession?.cancel(
    new DOMException('The application is closing.', 'AbortError'),
  );
  automaticTourSession = null;
  automaticTourPreparing = false;
  cancelAutomaticTourRun = null;
  activeFeatureSelectionCancel?.();
  activeFeatureSelectionCancel = null;
  precisionJobAbortController?.abort(
    new DOMException('The application is closing.', 'AbortError'),
  );
  precisionJobAbortController = null;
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
