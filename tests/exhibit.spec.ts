import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface WebGPUAvailability {
  available: boolean;
  reason: string;
}

async function probeWebGPU(page: Page): Promise<WebGPUAvailability> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.waitForLoadState('domcontentloaded');
    try {
      return await page.evaluate(async () => {
        if (!navigator.gpu) {
          return { available: false, reason: 'navigator.gpu is absent in this Chromium build.' };
        }

        try {
          const adapter = await navigator.gpu.requestAdapter();
          if (!adapter) {
            return { available: false, reason: 'Chromium could not provide a WebGPU adapter.' };
          }
          return { available: true, reason: '' };
        } catch (error) {
          return {
            available: false,
            reason: `WebGPU adapter request failed: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('Execution context was destroyed') || attempt === 2) {
        throw error;
      }
    }

    await page.waitForTimeout(100);
  }

  throw new Error('WebGPU capability probe did not complete.');
}

function currentSampleCount(value: string): number {
  const firstValue = value.split('/')[0] ?? '';
  return Number.parseInt(firstValue.replaceAll(',', '').trim(), 10);
}

test('composes automatic, manual, and saved animation surfaces', async ({ page }) => {
  await page.goto('/');
  const animationPane = page.locator('.tool-pane[data-category="animation"]');
  const controlsPane = page.locator('.tool-pane[data-category="controls"]');
  const performancePane = page.locator('.tool-pane[data-category="performance"]');

  await expect(animationPane.locator('.auto-tour-controls')).toHaveCount(1);
  await expect(animationPane.locator('.animation-studio')).toHaveCount(1);
  await expect(animationPane.locator('.animation-library')).toHaveCount(1);
  const automaticDepth = animationPane.getByLabel('Final binary depth (N)');
  await expect(automaticDepth).toHaveCount(1);
  await expect(automaticDepth).toHaveAttribute('max', '40');
  await expect(animationPane.locator('.animation-library__empty')).toHaveText(
    'No saved animations yet.',
  );
  await expect(controlsPane.getByLabel('Base movement speed')).toHaveValue('0.37');
  await expect(controlsPane.getByLabel('Mouse look sensitivity')).toHaveValue('0.12');
  await expect(controlsPane.getByLabel('Dolly sensitivity')).toHaveValue('0.22');
  await expect(controlsPane.getByText('Center point reticle', { exact: true })).toHaveCount(1);
  await expect(controlsPane.getByText('Yaw / pitch compass', { exact: true })).toHaveCount(1);
  await expect(performancePane.locator('.performance-group__title')).toHaveText([
    'Geometry detail',
    'Light transport',
  ]);
  await expect(performancePane.getByLabel('Hit tolerance')).toHaveAttribute('dir', 'rtl');
  await expect(performancePane.getByLabel('March safety')).toHaveAttribute('dir', 'rtl');
});

test('keeps automatic-tour preparation cancellable and isolates the tool state', async ({ page }) => {
  await page.goto('/');
  const availability = await probeWebGPU(page);
  test.skip(!availability.available, availability.reason);
  await expect(page.locator('.render-overlay')).toHaveAttribute('data-kind', 'hidden', {
    timeout: 60_000,
  });

  const panelToggle = page.getByRole('button', { name: 'Controls', exact: true });
  if ((await panelToggle.getAttribute('aria-expanded')) !== 'true') {
    await panelToggle.click();
  }
  await page.getByRole('tab', { name: 'Animation', exact: true }).click();
  const cancel = page.locator('.auto-tour-controls__cancel');
  const status = page.locator('.auto-tour-controls__production-status');
  await page.locator('.auto-tour-controls__start').click();

  await expect(cancel).toBeEnabled();
  await expect(status).toHaveAttribute(
    'data-stage',
    /planning|previewing-move|settling|building-checkpoint|refining-geometry|accumulating-transport/,
  );
  await expect
    .poll(() => page.locator('.tool-pane[data-category="scene"]').evaluate(
      (pane) => (pane as HTMLElement).inert,
    ))
    .toBe(true);

  await cancel.click();
  await expect(status).toHaveAttribute('data-stage', 'cancelled', { timeout: 60_000 });
  await expect(cancel).toBeDisabled();
  await expect
    .poll(() => page.locator('.tool-pane[data-category="scene"]').evaluate(
      (pane) => (pane as HTMLElement).inert,
    ))
    .toBe(false);
});

test('keeps helper and fixed-aspect targeting overlays predictable', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 320 });
  await page.goto('/');

  const availability = await probeWebGPU(page);
  test.skip(!availability.available, availability.reason);

  const canvas = page.locator(
    'canvas[aria-label="Interactive path-traced Mandelbulb viewport"]',
  );
  await expect(page.locator('.render-overlay')).toHaveAttribute('data-kind', 'hidden', {
    timeout: 60_000,
  });
  const canvasBounds = await canvas.boundingBox();
  expect(canvasBounds).not.toBeNull();
  if (canvasBounds === null) {
    throw new Error('The target-selection test requires a measurable viewport canvas.');
  }

  const panelToggle = page.getByRole('button', { name: 'Controls', exact: true });
  await panelToggle.click();
  await page.getByRole('tab', { name: 'Controls', exact: true }).click();
  const reticleToggle = page.getByLabel('Center point reticle');
  const compassToggle = page.getByLabel('Yaw / pitch compass');
  await reticleToggle.check();
  await compassToggle.check();
  await expect(page.locator('.camera-reticle')).not.toHaveAttribute('hidden', '');
  await expect(page.locator('.orientation-compass')).not.toHaveAttribute('hidden', '');
  await expect(page.locator('.orientation-compass__yaw')).toHaveText(/Yaw [+-]\d+\.\d°/);
  await expect(page.locator('.orientation-compass__pitch')).toHaveText(/Pitch [+-]\d+\.\d°/);

  const forwardBinding = page.locator('[data-binding-action="forward"]');
  await forwardBinding.click();
  await expect(forwardBinding).toHaveText('Press a key…');
  await forwardBinding.press('KeyI');
  await expect(forwardBinding).toHaveText('I');
  await page.locator('.control-panel__close').click();

  const targetX = canvasBounds.x + canvasBounds.width * 0.54;
  const targetY = canvasBounds.y + canvasBounds.height * 0.58;
  await page.mouse.move(targetX, targetY);
  await page.mouse.down({ button: 'right' });
  const dollySelector = page.locator(
    '.viewport-feature-selector[data-mode="dolly-target"]',
  );
  await expect(dollySelector).toHaveCount(1);
  await expect(dollySelector).toHaveAttribute('data-dragging', 'false');
  await expect(dollySelector.locator('.viewport-dolly-target__crosshair')).toHaveCount(1);
  await expect(page.locator('.topbar__freeze-camera')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.up({ button: 'right' });
  await page.locator('body').dispatchEvent('mouseup', { button: 2 });
  await expect(dollySelector).toHaveCount(0);
  await expect(page.locator('.topbar__freeze-camera')).toHaveAttribute('aria-pressed', 'false');

  await panelToggle.click();
  await page.getByRole('tab', { name: 'Animation', exact: true }).click();
  await page.getByRole('button', { name: 'Select feature area', exact: true }).click();
  const featureSelector = page.getByRole('dialog', {
    name: 'Select an automatic-tour feature area',
  });
  await expect(featureSelector).toBeVisible();
  await expect(featureSelector).toContainText('Drag a feature area');

  const selectionBounds = await featureSelector.boundingBox();
  expect(selectionBounds).not.toBeNull();
  if (selectionBounds === null) {
    throw new Error('The automatic-tour selector requires a measurable viewport.');
  }
  const startX = selectionBounds.x + selectionBounds.width * 0.2;
  const startY = selectionBounds.y + selectionBounds.height * 0.25;
  const endX = selectionBounds.x + selectionBounds.width * 0.7;
  const endY = selectionBounds.y + selectionBounds.height * 0.62;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 4 });
  const featureBox = featureSelector.locator('.viewport-feature-selector__box');
  await expect(featureSelector).toHaveAttribute('data-dragging', 'true');
  const featureBoxBounds = await featureBox.boundingBox();
  expect(featureBoxBounds).not.toBeNull();
  expect(
    (featureBoxBounds?.width ?? 0) / Math.max(1, featureBoxBounds?.height ?? 1),
  ).toBeCloseTo(16 / 9, 1);
  await page.mouse.up();
  await expect(featureSelector).toHaveCount(0);

  await panelToggle.click();
  await page.getByRole('tab', { name: 'Animation', exact: true }).click();
  const featureStatus = page.locator('.auto-tour-controls__feature-bias [role="status"]');
  await expect(featureStatus).toContainText('Feature bias set');
  await expect(featureStatus).toContainText('fixed 16:9 output aspect');
});

test('renders the exhibit, applies controls and presets, and exports a PNG', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const consoleWarnings: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    } else if (message.type() === 'warning') {
      consoleWarnings.push(message.text());
    }
  });

  await page.goto('/');

  const availability = await probeWebGPU(page);
  test.skip(!availability.available, availability.reason);

  const canvas = page.locator(
    'canvas[aria-label="Interactive path-traced Mandelbulb viewport"]',
  );
  await expect(canvas).toBeVisible();

  const overlay = page.locator('.render-overlay');
  await expect(overlay).toHaveAttribute('data-kind', 'hidden', { timeout: 60_000 });
  await expect(canvas).not.toHaveAttribute('aria-busy', 'true');
  await expect(canvas).toHaveAttribute('data-deep-precision', 'true');
  await expect
    .poll(
      () =>
        canvas.evaluate((element) => {
          const viewport = element as HTMLCanvasElement;
          return viewport.width > 1 && viewport.height > 1;
        }),
      { timeout: 60_000, message: 'the WebGPU canvas should receive a physical render size' },
    )
    .toBe(true);

  const telemetry = page.getByRole('region', { name: 'Renderer telemetry' });
  await expect(telemetry).toBeVisible();
  await expect(telemetry.locator('.telemetry__resolution')).toHaveText(
    /[\d,]+\s*×\s*[\d,]+\s*@\s*\d+%/,
  );
  await expect(telemetry.locator('.telemetry__frame')).toHaveText(/\d+ FPS · \d+(?:\.\d)? ms/);
  await expect
    .poll(
      async () => currentSampleCount(await telemetry.locator('.telemetry__samples').innerText()),
      { timeout: 60_000, message: 'progressive rendering should accumulate at least one sample' },
    )
    .toBeGreaterThan(0);
  await expect(telemetry.locator('.telemetry__geometry')).toHaveText('Full detail');
  await expect(telemetry.locator('.telemetry__precision')).toHaveText(/f32|single|perturbation|limit/i);
  await expect(telemetry.locator('.telemetry__samples')).not.toContainText('/');

  const freezeButton = page.locator('.topbar__freeze-camera');
  await expect(freezeButton).toHaveAttribute('aria-pressed', 'false');
  await freezeButton.click();
  await expect(freezeButton).toHaveAttribute('aria-pressed', 'true');
  await expect(freezeButton).toHaveAccessibleName('Unfreeze camera');
  await freezeButton.click();
  await expect(freezeButton).toHaveAttribute('aria-pressed', 'false');

  const canvasImage = await canvas.screenshot();
  expect([...canvasImage.subarray(0, PNG_SIGNATURE.length)]).toEqual(PNG_SIGNATURE);
  // A cleared viewport plus overlaid chrome compresses to roughly 40 KiB at
  // this size; real fractal detail must contribute substantial image entropy.
  expect(canvasImage.byteLength).toBeGreaterThan(50_000);

  const panelToggle = page.getByRole('button', { name: 'Controls', exact: true });
  if ((await panelToggle.getAttribute('aria-expanded')) !== 'true') {
    await panelToggle.click();
  }
  await expect(panelToggle).toHaveAttribute('aria-expanded', 'true');

  const classicPreset = page.locator('.preset-card[data-preset="classic"]');
  const emberPreset = page.locator('.preset-card[data-preset="ember"]');
  await emberPreset.click();
  await expect(emberPreset).toHaveAttribute('aria-pressed', 'true');
  await expect(classicPreset).toHaveAttribute('aria-pressed', 'false');

  const powerControl = page.getByLabel('Power', { exact: true });
  await expect(powerControl).toHaveValue('6');
  await powerControl.focus();
  await powerControl.press('ArrowRight');
  await expect(powerControl).toHaveValue('7');
  await expect(emberPreset).toHaveAttribute('aria-pressed', 'false');
  await expect(telemetry.locator('.telemetry__mode')).toHaveText('Navigating', {
    timeout: 30_000,
  });
  await expect(canvas).toHaveAttribute('data-mode', 'flight');

  await page.getByRole('tab', { name: 'Animation', exact: true }).click();
  const recordButton = page.getByRole('button', { name: 'Record', exact: true });
  const stopButton = page.getByRole('button', { name: 'Stop', exact: true });
  await recordButton.click();
  await expect(stopButton).toBeEnabled();
  await page.waitForTimeout(120);
  await stopButton.click();
  await expect(page.locator('.animation-studio__recording-status')).toContainText('ready');
  await expect(page.getByLabel('Path source').locator('option[value="recorded"]')).toBeEnabled();

  await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
  const exposureControl = page.getByLabel('Exposure', { exact: true });
  await exposureControl.evaluate((element: HTMLInputElement) => {
    element.value = '0.7';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(exposureControl).toHaveValue('0.7');
  await expect(canvas).toHaveAttribute('data-rendered', 'true');
  await expect(canvas).toHaveAttribute('data-mode', 'flight');

  await page.locator('.control-panel__close').click();
  await expect(panelToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(telemetry.locator('.telemetry__mode')).toHaveText(
    /Refining geometry|Refining transport/,
    {
      timeout: 30_000,
    },
  );
  await expect
    .poll(
      async () => currentSampleCount(await telemetry.locator('.telemetry__samples').innerText()),
      { timeout: 60_000, message: 'settled rendering should resume after closing the tools' },
    )
    .toBeGreaterThan(0);

  const saveButton = page.getByRole('button', { name: 'Save PNG', exact: true });
  await expect(saveButton).toBeEnabled();
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
  await saveButton.click();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  expect(download.suggestedFilename()).toMatch(/\.png$/i);

  const downloadPath = await download.path();
  expect(downloadPath).not.toBeNull();
  const png = await readFile(downloadPath as string);
  expect([...png.subarray(0, PNG_SIGNATURE.length)]).toEqual(PNG_SIGNATURE);
  expect(png.byteLength).toBeGreaterThan(50_000);
  await expect(saveButton).toHaveAccessibleName('Save PNG');
  expect(consoleWarnings).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('keeps direct Mandelbrot landscape navigation and Render Lab responsive', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const consoleWarnings: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    } else if (message.type() === 'warning') {
      consoleWarnings.push(message.text());
    }
  });
  await page.setViewportSize({ width: 320, height: 240 });
  await page.goto('/');

  const availability = await probeWebGPU(page);
  test.skip(!availability.available, availability.reason);
  const canvas = page.locator('canvas');
  await expect(page.locator('.render-overlay')).toHaveAttribute('data-kind', 'hidden', {
    timeout: 60_000,
  });

  const panelToggle = page.getByRole('button', { name: 'Controls', exact: true });
  if ((await panelToggle.getAttribute('aria-expanded')) !== 'true') {
    await panelToggle.click();
  }
  const sceneControl = page.getByLabel('Implicit scene');
  await sceneControl.selectOption('mandelbrot-landscape');
  await expect(canvas).toHaveAccessibleName(
    'Interactive path-traced Mandelbrot Landscape viewport',
  );
  await page.getByRole('tab', { name: 'Animation', exact: true }).click();
  const automaticDepth = page.getByLabel('Final binary depth (N)');
  await expect(automaticDepth).toHaveAttribute('max', '4000');
  await page.getByRole('tab', { name: 'Scene', exact: true }).click();
  await sceneControl.selectOption('mandelbulb');
  await page.getByRole('tab', { name: 'Animation', exact: true }).click();
  await expect(automaticDepth).toHaveAttribute('max', '40');
  await page.getByRole('tab', { name: 'Scene', exact: true }).click();
  await sceneControl.selectOption('mandelbrot-landscape');

  await page.locator('.control-panel__close').click();
  await canvas.dispatchEvent('wheel', { deltaY: -480, deltaMode: 0 });
  await expect(canvas).toHaveAttribute('data-mode', 'converging', { timeout: 60_000 });
  await expect(canvas).toHaveAttribute('data-geometry', 'full', { timeout: 60_000 });
  await expect(canvas).toHaveAttribute(
    'data-precision',
    /f32|double-single|triple-single|landscape-reference|limit/,
    { timeout: 60_000 },
  );

  await panelToggle.click();
  await page.getByRole('tab', { name: 'Render Lab', exact: true }).click();
  await page.locator('.control-panel__close').click();
  await canvas.click({ position: { x: 160, y: 120 }, modifiers: ['Shift'] });
  await expect(page.locator('.lab-drawer__inspection')).not.toContainText('Tracing selected', {
    timeout: 60_000,
  });
  expect(consoleWarnings).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
