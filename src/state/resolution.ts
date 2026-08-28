import type { RendererMode } from './types';

export const MAX_SETTLED_PIXELS = 2560 * 1440;
/** Ordered low-to-high quality ladder for the interactive renderer. */
export const FLIGHT_RENDER_SCALES = [1 / 3, 0.5, 0.75, 1] as const;

export type FlightRenderScale = (typeof FLIGHT_RENDER_SCALES)[number];

export interface ResolutionRequest {
  cssWidth: number;
  cssHeight: number;
  devicePixelRatio: number;
  mode: RendererMode;
  flightScale?: FlightRenderScale;
  maxPixels?: number;
}

export interface RenderResolution {
  width: number;
  height: number;
  displayWidth: number;
  displayHeight: number;
  renderScale: number;
}

function finitePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function nearestFlightRenderScale(value: number): FlightRenderScale {
  return FLIGHT_RENDER_SCALES.reduce((nearest, scale) =>
    Math.abs(scale - value) < Math.abs(nearest - value) ? scale : nearest,
  );
}

export function stepFlightRenderScale(
  current: FlightRenderScale,
  direction: 'up' | 'down',
): FlightRenderScale {
  const index = FLIGHT_RENDER_SCALES.indexOf(current);
  const offset = direction === 'up' ? 1 : -1;
  const nextIndex = Math.min(FLIGHT_RENDER_SCALES.length - 1, Math.max(0, index + offset));
  return FLIGHT_RENDER_SCALES[nextIndex] ?? current;
}

export function computeRenderResolution(request: ResolutionRequest): RenderResolution {
  const cssWidth = finitePositive(request.cssWidth, 1);
  const cssHeight = finitePositive(request.cssHeight, 1);
  const pixelRatio = finitePositive(request.devicePixelRatio, 1);
  const maxPixels = Math.max(1, Math.floor(finitePositive(request.maxPixels ?? MAX_SETTLED_PIXELS, MAX_SETTLED_PIXELS)));
  const displayWidth = Math.max(1, Math.round(cssWidth * pixelRatio));
  const displayHeight = Math.max(1, Math.round(cssHeight * pixelRatio));
  const capScale = Math.min(1, Math.sqrt(maxPixels / (displayWidth * displayHeight)));
  const modeScale = request.mode === 'flight' ? (request.flightScale ?? 0.75) : 1;
  const requestedScale = capScale * modeScale;
  const width = Math.max(1, Math.floor(displayWidth * requestedScale));
  const height = Math.max(1, Math.floor(displayHeight * requestedScale));

  return {
    width,
    height,
    displayWidth,
    displayHeight,
    renderScale: Math.min(width / displayWidth, height / displayHeight),
  };
}
