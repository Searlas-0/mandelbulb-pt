export const OFFLINE_FRAME_RATE = 30;
export const OFFLINE_TILE_SIZE = 512;

export interface OfflineResolutionPreset {
  readonly id: OfflineResolutionId;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export interface OfflineQualityPreset {
  readonly id: OfflineQualityId;
  readonly label: string;
  readonly samplesPerPixel: number;
  readonly maxBounces: number;
  readonly maxIterations: number;
  readonly maxSteps: number;
}

export type OfflineResolutionId = '1080p' | '1440p' | '4k';
export type OfflineQualityId = 'draft' | 'final' | 'ultra';

export const OFFLINE_RESOLUTIONS: Readonly<Record<OfflineResolutionId, OfflineResolutionPreset>> = {
  '1080p': {
    id: '1080p',
    label: '1080p',
    width: 1920,
    height: 1080,
  },
  '1440p': {
    id: '1440p',
    label: '1440p',
    width: 2560,
    height: 1440,
  },
  '4k': {
    id: '4k',
    label: '4K',
    width: 3840,
    height: 2160,
  },
};

export const OFFLINE_QUALITY_PRESETS: Readonly<Record<OfflineQualityId, OfflineQualityPreset>> = {
  draft: {
    id: 'draft',
    label: 'Draft',
    samplesPerPixel: 64,
    maxBounces: 2,
    maxIterations: 128,
    maxSteps: 384,
  },
  final: {
    id: 'final',
    label: 'Final',
    samplesPerPixel: 256,
    maxBounces: 3,
    maxIterations: 256,
    maxSteps: 512,
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra',
    samplesPerPixel: 1024,
    maxBounces: 3,
    maxIterations: 256,
    maxSteps: 512,
  },
};

export function getOfflineResolution(id: OfflineResolutionId): OfflineResolutionPreset {
  return OFFLINE_RESOLUTIONS[id];
}

export function getOfflineQuality(id: OfflineQualityId): OfflineQualityPreset {
  return OFFLINE_QUALITY_PRESETS[id];
}
