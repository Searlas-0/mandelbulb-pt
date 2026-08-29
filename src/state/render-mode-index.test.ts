import { describe, expect, it } from 'vitest';
import {
  RENDER_STAGE_ORDER,
  RenderModeController,
  type RenderStage,
} from '.';

describe('render stage public exports', () => {
  it('exposes the stage model from the state barrel', () => {
    const stage: RenderStage = new RenderModeController().stage;

    expect(stage).toBe('geometry-refining');
    expect(RENDER_STAGE_ORDER).toContain('transport-refining');
  });
});
