import type {
  ApplicationState,
  PresetDefinition,
  PresetId,
  RenderSettings,
  Telemetry,
} from '../state';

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
  onPresetSelect?: (presetId: PresetId) => void;
  onResetCamera?: () => void;
  onResetPreset?: (presetId: PresetId) => void;
  onSaveImage?: () => void | Promise<void>;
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
  setPanelOpen(open: boolean, moveFocus?: boolean): void;
  announce(message: string): void;
  destroy(): void;
}
