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
  await expect(telemetry.locator('.telemetry__precision')).toHaveText(/f32|Deep|limit/i);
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
  await expect(telemetry.locator('.telemetry__mode')).toHaveText('Flight', {
    timeout: 30_000,
  });
  await expect
    .poll(
      async () => currentSampleCount(await telemetry.locator('.telemetry__samples').innerText()),
      { timeout: 60_000, message: 'rendering should resume after a scene edit' },
    )
    .toBeGreaterThan(0);

  await page.getByRole('tab', { name: 'Animation', exact: true }).click();
  const autoTour = page.getByRole('region', { name: 'Automatic depth tour' });
  const animationLibrary = page.getByRole('region', { name: 'Animation library' });
  await expect(autoTour).toBeVisible();
  await expect(autoTour.getByLabel('Final binary depth (N)')).toBeVisible();
  await expect(animationLibrary).toContainText('No saved animations yet.');
  const recordButton = page.getByRole('button', { name: 'Record', exact: true });
  const stopButton = page.getByRole('button', { name: 'Stop', exact: true });
  await recordButton.click();
  await expect(stopButton).toBeEnabled();
  await page.waitForTimeout(120);
  await stopButton.click();
  await expect(page.locator('.animation-studio__status').first()).toContainText('ready');
  await expect(page.getByLabel('Path source').locator('option[value="recorded"]')).toBeEnabled();

  const samplesBeforeExposure = Number(await canvas.getAttribute('data-samples'));
  await page.getByRole('tab', { name: 'Appearance', exact: true }).click();
  const exposureControl = page.getByLabel('Exposure', { exact: true });
  await exposureControl.evaluate((element: HTMLInputElement) => {
    element.value = '0.7';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(exposureControl).toHaveValue('0.7');
  await expect
    .poll(() => canvas.getAttribute('data-samples'))
    .not.toBe('0');
  expect(Number(await canvas.getAttribute('data-samples'))).toBeGreaterThanOrEqual(
    samplesBeforeExposure,
  );

  await page.locator('.control-panel__close').click();
  await expect(panelToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(telemetry.locator('.telemetry__mode')).toHaveText('Converging', {
    timeout: 30_000,
  });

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
  await page.getByLabel('Implicit scene').selectOption('mandelbrot-landscape');
  await expect(canvas).toHaveAccessibleName(
    'Interactive path-traced Mandelbrot Landscape viewport',
  );

  await page.locator('.control-panel__close').click();
  await canvas.dispatchEvent('wheel', { deltaY: -480, deltaMode: 0 });
  await expect(canvas).toHaveAttribute('data-mode', 'converging', { timeout: 60_000 });
  await expect(canvas).toHaveAttribute('data-geometry', 'full', { timeout: 60_000 });
  await expect(canvas).toHaveAttribute('data-precision', /f32|deep|limit/, { timeout: 60_000 });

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
