import { describe, expect, it } from 'vitest';
import {
  AUTO_TOUR_PRECISION_CHECKPOINT_STOPS,
  planAutoTourPath,
} from '.';

describe('complete auto-tour public exports', () => {
  it('exposes the full-path planner through the animation barrel', () => {
    expect(planAutoTourPath).toBeTypeOf('function');
    expect(AUTO_TOUR_PRECISION_CHECKPOINT_STOPS).toBe(12);
  });
});
