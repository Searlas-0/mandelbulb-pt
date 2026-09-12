import type {
  ExhibitConfig,
  ExplorerViewState,
  SceneId,
  Shape,
  TeachingViewState,
} from '../exhibit/types';

export type ExplorerAction = 'freeze' | 'home' | 'optimise' | 'demo' | 'deep' | 'teaching' | 'save';
export interface ExplorerActions {
  onShape(shape: Shape): void;
  onPatch(patch: Partial<ExhibitConfig>): void;
  onAction(action: ExplorerAction): void;
  onSelectControl(control: 1 | 2 | 3): void;
}
export interface ExplorerUI {
  readonly canvas: HTMLCanvasElement;
  update(state: ExplorerViewState): void;
  setPresenterOpen(open: boolean): void;
  setError(message: string | null): void;
  setLoading(message: string | null): void;
  dispose(): void;
}

export type TeachingAction = 'pause' | 'toggle-speed' | 'slower' | 'faster' | 'step' | 'replay' | 'restart' | 'home';
export interface TeachingActions {
  onAction(action: TeachingAction): void;
  onScene(scene: SceneId): void;
}
export interface TeachingUI {
  readonly canvas: HTMLCanvasElement;
  readonly imageCanvas: HTMLCanvasElement;
  update(state: TeachingViewState): void;
  dispose(): void;
}
