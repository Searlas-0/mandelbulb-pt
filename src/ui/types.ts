import type {
  ApplicationState,
  PresetDefinition,
  PresetId,
  RenderSettings,
  SceneState,
  Telemetry,
} from '../state';
import type {
  AnimationAssetManifest,
  AnimationProductionProgress,
  NormalizedFeatureBox,
} from '../animation';
import type {
  OfflineQualityId,
  OfflineRenderProgress,
  OfflineResolutionId,
  WebMEncodingProgress,
} from '../offline';
import type { CameraKeyBindings } from '../camera';
import type {
  AutoTourFeatureBiasSelectionRequest,
  AutoTourStartRequest,
} from './auto-tour-controls';
import type {
  AnimationLibraryActionContext,
  AnimationLibraryActionHandler,
} from './animation-library';

export type ProceduralShotKind = 'zoom' | 'orbit' | 'pan';

export type AnimationStudioRenderRequest =
  | {
      readonly source: 'recorded';
      readonly resolution: OfflineResolutionId;
      readonly quality: OfflineQualityId;
    }
  | {
      readonly source: 'procedural';
      readonly shot: ProceduralShotKind;
      readonly durationSeconds: number;
      /** Zoom stops, orbit degrees, or view-relative pan distance according to `shot`. */
      readonly amount: number;
      readonly resolution: OfflineResolutionId;
      readonly quality: OfflineQualityId;
    };

export interface AnimationRecordingState {
  readonly status: 'idle' | 'recording' | 'settling' | 'ready';
  readonly durationSeconds?: number;
  readonly keyframeCount?: number;
}

export type AnimationProgress = OfflineRenderProgress | WebMEncodingProgress;

export type AnimationVideoSource =
  | {
      readonly blob: Blob;
      readonly filename?: string;
    }
  | {
      readonly url: string;
      readonly filename?: string;
    };

export interface CameraControlPreferences {
  readonly movementRate: number;
  readonly lookSensitivity: number;
  readonly wheelSensitivity: number;
  readonly keyBindings: Partial<CameraKeyBindings>;
}

export interface PerformancePreferences {
  /** Normalized performance-to-fidelity control, where 0 is fastest and 1 is finest. */
  readonly quality: number;
}

export interface PrecisionFrontierDisplay {
  readonly phase: 'hidden' | 'prompt' | 'building' | 'validating' | 'locked' | 'failed';
  readonly message?: string;
  readonly detail?: string;
}

export type ExhibitOverlay =
  | { kind: 'hidden' }
  | {
      kind: 'loading' | 'error' | 'unsupported';
      title: string;
      message: string;
      detail?: string;
      actionLabel?: string;
      onAction?: () => void | Promise<void>;
    };

export interface ExhibitUICallbacks {
  onSettingsPatch?: (patch: Partial<RenderSettings>) => void;
  onScenePatch?: (patch: Partial<SceneState>) => void;
  onInspectPixel?: (x: number, y: number) => void | Promise<void>;
  onPresetSelect?: (presetId: PresetId) => void;
  onResetCamera?: () => void;
  onToggleFreeze?: (frozen: boolean) => void;
  onResetPreset?: (presetId: PresetId) => void;
  onSaveImage?: () => void | Promise<void>;
  onStartRecording?: () => void | Promise<void>;
  onStopRecording?: () => void | Promise<void>;
  onCinematicSpeedChange?: (speed: number) => void;
  onControlPreferencesChange?: (patch: Partial<CameraControlPreferences>) => void;
  onPerformancePreferencesChange?: (patch: Partial<PerformancePreferences>) => void;
  onRenderAnimation?: (request: AnimationStudioRenderRequest) => void | Promise<void>;
  onCancelAnimation?: () => void;
  onStartAutoTour?: (request: AutoTourStartRequest) => void | PromiseLike<void>;
  onCancelAutoTour?: () => void | PromiseLike<void>;
  onRequestAutoTourFeatureBias?: (
    request: AutoTourFeatureBiasSelectionRequest,
  ) => NormalizedFeatureBox | null | PromiseLike<NormalizedFeatureBox | null>;
  onAutoTourFeatureBiasChange?: (box: NormalizedFeatureBox | null) => void;
  onOpenAnimationAsset?: AnimationLibraryActionHandler;
  onExportAnimationAsset?: AnimationLibraryActionHandler;
  onRetryAnimationAsset?: AnimationLibraryActionHandler;
  onDeleteAnimationAsset?: AnimationLibraryActionHandler;
  onAnimationAssetActionError?: (
    error: unknown,
    context: AnimationLibraryActionContext,
  ) => void;
  onInteractionStart?: () => void;
  onInteractionEnd?: () => void;
  onPanelVisibilityChange?: (open: boolean) => void;
}

export interface CreateExhibitUIOptions {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  initialState: ApplicationState;
  presets?: readonly PresetDefinition[];
  callbacks?: ExhibitUICallbacks;
}

export interface ExhibitUI {
  readonly element: HTMLElement;
  readonly panel: HTMLElement;
  setState(state: ApplicationState): void;
  setTelemetry(telemetry: Telemetry | null): void;
  setOverlay(overlay: ExhibitOverlay): void;
  setCapturePending(pending: boolean): void;
  setCameraFrozen(frozen: boolean): void;
  setRecordingState(state: AnimationRecordingState): void;
  setAnimationProgress(progress: AnimationProgress | null): void;
  setAnimationVideo(video: AnimationVideoSource | null): void;
  setAutoTourProgress(progress: AnimationProductionProgress | null): void;
  setAutoTourFeatureBias(box: NormalizedFeatureBox | null): void;
  setAnimationAssets(assets: readonly AnimationAssetManifest[]): void;
  setPixelInspection(text: string | null): void;
  setPrecisionFrontier(display: PrecisionFrontierDisplay): void;
  setPanelOpen(open: boolean, moveFocus?: boolean): void;
  announce(message: string): void;
  destroy(): void;
}
