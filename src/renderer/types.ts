import type { CameraState, RenderSettings, RendererMode } from '../state/types';

export type { RendererMode, Vec3 } from '../state/types';

/**
 * The renderer deliberately accepts a structural subset of the application
 * camera state. Orbit angles and navigation speed are UI concerns; only the
 * resulting look-at frame is sent to the GPU.
 */
export type RendererCamera = Pick<CameraState, 'position' | 'target'>;

/**
 * Structural renderer boundary. The application RenderSettings object can be
 * passed directly without coupling the GPU layer to the state store.
 */
export type RendererSettings = Readonly<RenderSettings>;

export interface RenderRequest {
  readonly camera: RendererCamera;
  readonly settings: RendererSettings;
  readonly mode: RendererMode;
  /** Optional deterministic salt for repeatable captures. */
  readonly seed?: number;
}

export interface RenderFrameResult {
  readonly submitted: boolean;
  readonly mode: RendererMode;
  readonly phase: number;
  /** Number of complete four-phase samples accumulated at every pixel. */
  readonly samples: number;
  readonly width: number;
  readonly height: number;
  readonly gpuLatencyMs: number;
  readonly reason?: 'busy' | 'sample-limit';
}

export interface RendererTelemetry {
  readonly mode: RendererMode;
  readonly width: number;
  readonly height: number;
  readonly phase: number;
  readonly samples: number;
  readonly gpuLatencyMs: number;
  readonly busy: boolean;
}

export type RendererStatus =
  | { readonly type: 'ready'; readonly recovered: boolean }
  | { readonly type: 'device-lost'; readonly message: string }
  | { readonly type: 'recovering' }
  | { readonly type: 'recovered' }
  | { readonly type: 'error'; readonly error: Error };

export interface RendererOptions {
  readonly powerPreference?: GPUPowerPreference;
  readonly onStatus?: (status: RendererStatus) => void;
}

export interface CaptureOptions {
  /** Overrides the exposure used by the most recently rendered frame. */
  readonly exposure?: number;
  readonly type?: 'image/png';
}

export class RendererUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RendererUnavailableError';
  }
}

export class RendererAllocationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RendererAllocationError';
  }
}

export class ShaderCompilationError extends Error {
  public readonly diagnostics: readonly GPUCompilationMessage[];

  public constructor(label: string, diagnostics: readonly GPUCompilationMessage[]) {
    const summary = diagnostics
      .map((diagnostic) => `${diagnostic.lineNum}:${diagnostic.linePos} ${diagnostic.message}`)
      .join('\n');
    super(`${label} failed to compile${summary ? `:\n${summary}` : '.'}`);
    this.name = 'ShaderCompilationError';
    this.diagnostics = diagnostics;
  }
}
