import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './settings';
import {
  FLIGHT_HIT_EPSILON,
  RENDER_STAGE_ORDER,
  RenderModeController,
  rendererModeForStage,
  settingsForMode,
  settingsForStage,
} from './render-mode';

describe('render stage policy', () => {
  it('progresses from navigation through confirmed idle and both refinement stages', () => {
    let now = 1_000;
    const controller = new RenderModeController({
      initialStage: 'transport-refining',
      now: () => now,
    });

    expect(controller.mode).toBe('converging');
    expect(controller.stage).toBe('transport-refining');
    expect(controller.markInteraction()).toEqual({
      mode: 'flight',
      stage: 'navigating',
      changed: true,
      stageChanged: true,
      modeChanged: true,
      resetAccumulation: true,
      refinementEpoch: 0,
    });

    expect(controller.update()).toMatchObject({
      mode: 'flight',
      stage: 'navigating',
      changed: false,
      resetAccumulation: false,
    });

    now = 1_001;
    expect(controller.update()).toMatchObject({
      mode: 'flight',
      stage: 'idle-confirming',
      changed: true,
      stageChanged: true,
      modeChanged: false,
      resetAccumulation: false,
    });

    now = 1_649;
    expect(controller.update()).toMatchObject({
      stage: 'idle-confirming',
      changed: false,
    });

    now = 1_650;
    const geometry = controller.update();
    expect(geometry).toEqual({
      mode: 'converging',
      stage: 'geometry-refining',
      changed: true,
      stageChanged: true,
      modeChanged: true,
      resetAccumulation: true,
      refinementEpoch: 1,
    });

    expect(controller.markGeometryRefined(geometry.refinementEpoch)).toEqual({
      mode: 'converging',
      stage: 'transport-refining',
      changed: true,
      stageChanged: true,
      modeChanged: false,
      resetAccumulation: true,
      refinementEpoch: 1,
    });
    expect(controller.markGeometryRefined(geometry.refinementEpoch)).toMatchObject({
      stage: 'transport-refining',
      changed: false,
      resetAccumulation: false,
    });
  });

  it('extends the 650 ms confirmation window on repeated interaction', () => {
    const controller = new RenderModeController({ initialStage: 'transport-refining' });
    controller.markInteraction(100);
    expect(controller.update(101).stage).toBe('idle-confirming');

    expect(controller.markInteraction(200)).toMatchObject({
      stage: 'navigating',
      changed: true,
      modeChanged: false,
      resetAccumulation: false,
    });
    expect(controller.update(849).stage).toBe('idle-confirming');
    expect(controller.update(850)).toMatchObject({
      mode: 'converging',
      stage: 'geometry-refining',
      resetAccumulation: true,
    });
  });

  it('ignores stale asynchronous geometry completions after a newer epoch starts', () => {
    const controller = new RenderModeController();
    const originalEpoch = controller.refinementEpoch;
    expect(controller.stage).toBe('geometry-refining');
    expect(originalEpoch).toBe(1);

    controller.markInteraction(1_000);
    const currentGeometry = controller.update(1_650);
    expect(currentGeometry.refinementEpoch).toBe(2);
    expect(controller.markGeometryRefined(originalEpoch)).toMatchObject({
      stage: 'geometry-refining',
      changed: false,
    });
    expect(controller.markGeometryRefined(currentGeometry.refinementEpoch)).toMatchObject({
      stage: 'transport-refining',
      changed: true,
    });
  });

  it('can explicitly restart geometry or skip directly to transport refinement', () => {
    const controller = new RenderModeController();
    const firstEpoch = controller.refinementEpoch;
    expect(controller.beginGeometryRefinement()).toMatchObject({
      stage: 'geometry-refining',
      changed: true,
      stageChanged: false,
      resetAccumulation: true,
      refinementEpoch: firstEpoch + 1,
    });

    expect(controller.forceTransportRefining()).toMatchObject({
      mode: 'converging',
      stage: 'transport-refining',
      changed: true,
      resetAccumulation: true,
    });
    expect(controller.forceConverging()).toMatchObject({
      stage: 'transport-refining',
      changed: false,
      resetAccumulation: false,
    });
  });

  it('maps stages to coarse flight, full geometry, then full transport settings', () => {
    expect(RENDER_STAGE_ORDER).toEqual([
      'navigating',
      'idle-confirming',
      'geometry-refining',
      'transport-refining',
    ]);
    expect(rendererModeForStage('navigating')).toBe('flight');
    expect(rendererModeForStage('idle-confirming')).toBe('flight');
    expect(rendererModeForStage('geometry-refining')).toBe('converging');
    expect(rendererModeForStage('transport-refining')).toBe('converging');

    const navigating = settingsForStage(DEFAULT_SETTINGS, 'navigating');
    const confirming = settingsForStage(DEFAULT_SETTINGS, 'idle-confirming');
    const geometry = settingsForStage(DEFAULT_SETTINGS, 'geometry-refining');
    const transport = settingsForStage(DEFAULT_SETTINGS, 'transport-refining');
    const legacyFlight = settingsForMode(DEFAULT_SETTINGS, 'flight');

    expect(navigating.maxBounces).toBe(1);
    expect(navigating.hitEpsilon).toBe(FLIGHT_HIT_EPSILON);
    expect(confirming).toEqual(navigating);
    expect(geometry.hitEpsilon).toBe(DEFAULT_SETTINGS.hitEpsilon);
    expect(geometry.maxIterations).toBe(DEFAULT_SETTINGS.maxIterations);
    expect(geometry.maxSteps).toBe(DEFAULT_SETTINGS.maxSteps);
    expect(geometry.maxBounces).toBe(1);
    expect(transport).toEqual(DEFAULT_SETTINGS);
    expect(legacyFlight).toEqual(navigating);
    expect(navigating.palette).not.toBe(DEFAULT_SETTINGS.palette);
  });

  it('honours an explicit initial stage over the legacy initial mode', () => {
    const controller = new RenderModeController({
      initialMode: 'flight',
      initialStage: 'transport-refining',
      settleDelayMs: Number.NaN,
    });

    expect(controller.stage).toBe('transport-refining');
    expect(controller.mode).toBe('converging');
    expect(controller.settleDelayMs).toBe(650);
  });

  it('settles a legacy initial flight mode on its first timed update', () => {
    const controller = new RenderModeController({ initialMode: 'flight' });

    expect(controller.stage).toBe('navigating');
    expect(controller.update(10)).toMatchObject({
      mode: 'converging',
      stage: 'geometry-refining',
      changed: true,
      resetAccumulation: true,
    });
  });
});
