import {
  getOfflineResolution,
  OFFLINE_TILE_SIZE,
  type OfflineResolutionId,
} from './presets';

export interface OfflineTile {
  readonly index: number;
  readonly column: number;
  readonly row: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface OfflineTilePlan {
  readonly width: number;
  readonly height: number;
  readonly tileSize: typeof OFFLINE_TILE_SIZE;
  readonly columns: number;
  readonly rows: number;
  readonly tiles: readonly OfflineTile[];
}

export function createOfflineTilePlan(width: number, height: number): OfflineTilePlan {
  const normalizedWidth = requirePositiveInteger(width, 'width');
  const normalizedHeight = requirePositiveInteger(height, 'height');
  const columns = Math.ceil(normalizedWidth / OFFLINE_TILE_SIZE);
  const rows = Math.ceil(normalizedHeight / OFFLINE_TILE_SIZE);
  const tiles: OfflineTile[] = [];

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = column * OFFLINE_TILE_SIZE;
      const y = row * OFFLINE_TILE_SIZE;
      tiles.push({
        index: tiles.length,
        column,
        row,
        x,
        y,
        width: Math.min(OFFLINE_TILE_SIZE, normalizedWidth - x),
        height: Math.min(OFFLINE_TILE_SIZE, normalizedHeight - y),
      });
    }
  }

  return {
    width: normalizedWidth,
    height: normalizedHeight,
    tileSize: OFFLINE_TILE_SIZE,
    columns,
    rows,
    tiles,
  };
}

export function createOfflineTilePlanForResolution(id: OfflineResolutionId): OfflineTilePlan {
  const resolution = getOfflineResolution(id);
  return createOfflineTilePlan(resolution.width, resolution.height);
}

function requirePositiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`Offline tile plan ${label} must be a positive integer.`);
  }
  return value;
}
