import { describe, expect, it } from 'vitest';

import {
  ANIMATION_ASSET_FRAME_RATE,
  AnimationAssetRepository,
  InMemoryAnimationAssetPersistence,
} from '.';

describe('animation asset repository public exports', () => {
  it('exposes the repository API through the animation barrel', () => {
    expect(ANIMATION_ASSET_FRAME_RATE).toBe(30);
    expect(AnimationAssetRepository).toBeTypeOf('function');
    expect(InMemoryAnimationAssetPersistence).toBeTypeOf('function');
  });
});
