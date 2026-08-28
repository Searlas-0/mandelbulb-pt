import {
  BufferTarget,
  CanvasSource,
  canEncodeVideo,
  Output,
  Quality,
  WebMOutputFormat,
  type QualityLevel,
} from 'mediabunny';
import {
  resampleCameraPath,
  type CameraPathV1,
  type ResampledCameraFrame,
} from '../animation';
import {
  getOfflineQuality,
  getOfflineResolution,
  OFFLINE_FRAME_RATE,
  OFFLINE_TILE_SIZE,
  type OfflineQualityId,
  type OfflineQualityPreset,
  type OfflineResolutionId,
  type OfflineResolutionPreset,
} from './presets';
import {
  createOfflineTilePlanForResolution,
  type OfflineTilePlan,
} from './tiles';

export const WEBM_MIME_TYPE = 'video/webm' as const;
export const WEBM_CODEC_PREFERENCE = ['vp9', 'vp8'] as const;
export const WEBM_KEY_FRAME_INTERVAL_SECONDS = 2;

export type WebMCodec = (typeof WEBM_CODEC_PREFERENCE)[number];
export type WebMFrameCanvas = HTMLCanvasElement | OffscreenCanvas;
export type WebMEncodingPhase = 'probing-codec' | 'rendering' | 'finalizing' | 'completed';

export interface SelectWebMCodecOptions {
  readonly width: number;
  readonly height: number;
  readonly videoQuality?: QualityLevel;
  readonly signal?: AbortSignal;
}

export interface WebMRenderFrameContext {
  readonly frame: ResampledCameraFrame;
  readonly timestampSeconds: number;
  readonly frameDurationSeconds: number;
  readonly frameCount: number;
  readonly frameRate: typeof OFFLINE_FRAME_RATE;
  readonly resolution: OfflineResolutionPreset;
  readonly quality: OfflineQualityPreset;
  /** Renderers can use this fixed 512px plan to compose the returned full frame. */
  readonly tilePlan: OfflineTilePlan;
  readonly signal?: AbortSignal;
}

export type WebMRenderFrame = (
  context: WebMRenderFrameContext,
) => ImageData | PromiseLike<ImageData>;

export interface WebMEncodingProgress {
  readonly phase: WebMEncodingPhase;
  readonly codec: WebMCodec | null;
  readonly completedFrames: number;
  readonly totalFrames: number;
  readonly currentFrameIndex: number | null;
  readonly fraction: number;
}

export interface EncodeCameraPathToWebMOptions {
  readonly cameraPath: CameraPathV1;
  readonly resolution: OfflineResolutionId;
  readonly quality: OfflineQualityId;
  /** A dedicated canvas used as Mediabunny's frame source. */
  readonly canvas: WebMFrameCanvas;
  /** Produces one full-resolution image after any renderer-owned tiled work. */
  readonly renderFrame: WebMRenderFrame;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: WebMEncodingProgress) => void;
  /** Compression quality is separate from the fractal rendering quality preset. */
  readonly videoQuality?: QualityLevel;
}

export interface WebMEncodingMetadata {
  readonly mimeType: typeof WEBM_MIME_TYPE;
  readonly fileExtension: '.webm';
  readonly resolution: OfflineResolutionId;
  readonly quality: OfflineQualityId;
  readonly width: number;
  readonly height: number;
  readonly frameRate: typeof OFFLINE_FRAME_RATE;
  readonly frameCount: number;
  readonly cameraPathDurationSeconds: number;
  readonly encodedDurationSeconds: number;
  readonly tileSize: typeof OFFLINE_TILE_SIZE;
  readonly tileCount: number;
}

export interface WebMEncodingResult {
  readonly blob: Blob;
  readonly codec: WebMCodec;
  readonly metadata: WebMEncodingMetadata;
}

export class WebMCodecUnsupportedError extends Error {
  public constructor(width: number, height: number) {
    super(`This browser cannot encode VP9 or VP8 WebM at ${width}x${height}.`);
    this.name = 'WebMCodecUnsupportedError';
  }
}

/** Selects the first supported codec in the fixed VP9, then VP8 preference order. */
export async function selectWebMCodec(options: SelectWebMCodecOptions): Promise<WebMCodec> {
  validateDimensions(options.width, options.height);
  const quality = new Quality(options.videoQuality ?? 'high');
  throwIfAborted(options.signal);

  for (const codec of WEBM_CODEC_PREFERENCE) {
    const supported = await canEncodeVideo(codec, {
      width: options.width,
      height: options.height,
      quality,
    });
    throwIfAborted(options.signal);
    if (supported) {
      return codec;
    }
  }

  throw new WebMCodecUnsupportedError(options.width, options.height);
}

/**
 * Renders a canonical camera path at exactly 30 fps and encodes it as an in-memory WebM.
 * The caller owns fractal rendering; this function only schedules frames and performs encoding.
 */
export async function encodeCameraPathToWebM(
  options: EncodeCameraPathToWebMOptions,
): Promise<WebMEncodingResult> {
  const resolution = getOfflineResolution(options.resolution);
  const qualityPreset = getOfflineQuality(options.quality);
  const tilePlan = createOfflineTilePlanForResolution(options.resolution);
  const frames = resampleCameraPath(options.cameraPath, OFFLINE_FRAME_RATE);
  const frameDurationSeconds = 1 / OFFLINE_FRAME_RATE;
  const videoQuality = options.videoQuality ?? 'high';

  throwIfAborted(options.signal);
  prepareCanvas(options.canvas, resolution.width, resolution.height);
  const canvasContext = getCanvas2dContext(options.canvas);
  emitProgress(options, 'probing-codec', null, 0, frames.length, null);

  let output: Output<WebMOutputFormat, BufferTarget> | null = null;

  try {
    const codec = await selectWebMCodec({
      width: resolution.width,
      height: resolution.height,
      videoQuality,
      signal: options.signal,
    });
    throwIfAborted(options.signal);

    const target = new BufferTarget();
    output = new Output({
      format: new WebMOutputFormat(),
      target,
    });
    const source = new CanvasSource(options.canvas, {
      codec,
      quality: new Quality(videoQuality),
      keyFrameInterval: WEBM_KEY_FRAME_INTERVAL_SECONDS,
    });
    output.addVideoTrack(source, { frameRate: OFFLINE_FRAME_RATE });
    await output.start();
    throwIfAborted(options.signal);
    emitProgress(options, 'rendering', codec, 0, frames.length, frames[0]?.frameIndex ?? null);

    for (const frame of frames) {
      throwIfAborted(options.signal);
      const timestampSeconds = frame.frameIndex / OFFLINE_FRAME_RATE;
      const imageData = await options.renderFrame({
        frame,
        timestampSeconds,
        frameDurationSeconds,
        frameCount: frames.length,
        frameRate: OFFLINE_FRAME_RATE,
        resolution,
        quality: qualityPreset,
        tilePlan,
        signal: options.signal,
      });
      throwIfAborted(options.signal);
      validateFrameDimensions(imageData, resolution.width, resolution.height, frame.frameIndex);
      canvasContext.putImageData(imageData, 0, 0);
      await source.add(timestampSeconds, frameDurationSeconds);
      throwIfAborted(options.signal);
      emitProgress(
        options,
        'rendering',
        codec,
        frame.frameIndex + 1,
        frames.length,
        frame.frameIndex,
      );
    }

    emitProgress(options, 'finalizing', codec, frames.length, frames.length, null);
    throwIfAborted(options.signal);
    await output.finalize();
    throwIfAborted(options.signal);

    if (target.buffer === null) {
      throw new Error('Mediabunny finalized the WebM without producing an output buffer.');
    }

    const blob = new Blob([target.buffer], { type: WEBM_MIME_TYPE });
    const metadata: WebMEncodingMetadata = {
      mimeType: WEBM_MIME_TYPE,
      fileExtension: '.webm',
      resolution: options.resolution,
      quality: options.quality,
      width: resolution.width,
      height: resolution.height,
      frameRate: OFFLINE_FRAME_RATE,
      frameCount: frames.length,
      cameraPathDurationSeconds: options.cameraPath.durationSeconds,
      encodedDurationSeconds: frames.length / OFFLINE_FRAME_RATE,
      tileSize: OFFLINE_TILE_SIZE,
      tileCount: tilePlan.tiles.length,
    };
    emitProgress(options, 'completed', codec, frames.length, frames.length, null);

    return { blob, codec, metadata };
  } catch (error) {
    if (output !== null && output.state !== 'finalized' && output.state !== 'canceled') {
      await output.cancel().catch(() => undefined);
    }
    throw error;
  }
}

interface ImageDataCanvasContext {
  putImageData(imageData: ImageData, dx: number, dy: number): void;
}

function prepareCanvas(canvas: WebMFrameCanvas, width: number, height: number): void {
  canvas.width = width;
  canvas.height = height;
  if (canvas.width !== width || canvas.height !== height) {
    throw new RangeError(`The WebM canvas could not be resized to ${width}x${height}.`);
  }
}

function getCanvas2dContext(canvas: WebMFrameCanvas): ImageDataCanvasContext {
  const context = canvas.getContext('2d') as ImageDataCanvasContext | null;
  if (context === null || typeof context.putImageData !== 'function') {
    throw new Error('WebM encoding requires a dedicated canvas with an available 2D context.');
  }
  return context;
}

function validateFrameDimensions(
  imageData: ImageData,
  expectedWidth: number,
  expectedHeight: number,
  frameIndex: number,
): void {
  if (
    imageData === null
    || typeof imageData !== 'object'
    || imageData.width !== expectedWidth
    || imageData.height !== expectedHeight
  ) {
    throw new RangeError(
      `Frame ${frameIndex} must return ImageData sized ${expectedWidth}x${expectedHeight}.`,
    );
  }
}

function validateDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError('WebM dimensions must be positive integers.');
  }
}

function emitProgress(
  options: EncodeCameraPathToWebMOptions,
  phase: WebMEncodingPhase,
  codec: WebMCodec | null,
  completedFrames: number,
  totalFrames: number,
  currentFrameIndex: number | null,
): void {
  options.onProgress?.({
    phase,
    codec,
    completedFrames,
    totalFrames,
    currentFrameIndex,
    fraction: totalFrames === 0 ? 1 : completedFrames / totalFrames,
  });
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  signal?.throwIfAborted();
}
