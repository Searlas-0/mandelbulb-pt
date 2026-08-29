import { describe, expect, it } from 'vitest';
import {
  CAMERA_PATH_V3_VERSION,
  createAnimationProduction,
  migrateCameraPathV1ToV3,
  migrateCameraPathV2ToV3,
  planAutoTourSegment,
  upgradeCameraPathToV3,
} from '.';

describe('animation V3 public exports', () => {
  it('exposes the exact path, tour planner, production, and migration entry points', () => {
    expect(CAMERA_PATH_V3_VERSION).toBe(3);
    expect(typeof migrateCameraPathV1ToV3).toBe('function');
    expect(typeof migrateCameraPathV2ToV3).toBe('function');
    expect(typeof upgradeCameraPathToV3).toBe('function');
    expect(typeof planAutoTourSegment).toBe('function');
    expect(typeof createAnimationProduction).toBe('function');
  });
});
