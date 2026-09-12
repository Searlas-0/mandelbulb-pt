import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const minutes = Number(process.env.SOAK_MINUTES ?? 0);
test('two-screen sustained rendering and bounded queues', async ({ page }, testInfo) => {
  test.skip(!Number.isFinite(minutes) || minutes <= 0, 'Set SOAK_MINUTES=30 for the automated rehearsal.');
  test.setTimeout((minutes + 3) * 60_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const errors: string[] = [];
  const watch = (target: typeof page): void => {
    target.on('pageerror', error => errors.push(error.message));
    target.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  };
  watch(page);
  await page.goto('/');
  await expect(page.locator('.render-overlay')).toBeHidden();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Open teaching view', exact: true }).first().click();
  let popup = await popupPromise;
  watch(popup);
  await expect(popup.locator('#observer-canvas')).toBeVisible();
  await popup.locator('#observer-canvas').focus(); await popup.keyboard.press('t');
  const started = Date.now(), results: unknown[] = [];
  let cycle = 0, previousCursor = 0;
  while (Date.now() - started < minutes * 60_000) {
    await page.bringToFront();
    await page.locator('#explorer-scene').selectOption(['mandelbulb', 'mandelbox', 'menger', 'sierpinski'][cycle % 4]!);
    await page.locator('#explorer-canvas').focus();
    await page.keyboard.press('m');
    await page.waitForTimeout(10_000);
    const movingFps = await page.evaluate(() => (window as unknown as { __exhibit: { snapshot(): { fps: number } } }).__exhibit.snapshot().fps);
    await page.keyboard.press('m');
    await page.keyboard.down('w'); await page.waitForTimeout(200); await page.keyboard.up('w');
    await page.waitForTimeout(10_000);
    const state = await page.evaluate(() => (window as unknown as {
      __exhibit: { snapshot(): { pending: number; ready: boolean; fps: number; samples: number; teaching: { cursor: number; samples: number; queue: number } } }
    }).__exhibit.snapshot());
    expect(state.ready).toBe(true);
    expect(state.pending).toBeLessThanOrEqual(4);
    expect(state.teaching.queue).toBeLessThanOrEqual(4);
    expect(state.teaching.cursor).toBeGreaterThan(previousCursor);
    expect(errors).toEqual([]);
    previousCursor = state.teaching.cursor;
    const heapBytes = await page.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null);
    if (heapBytes !== null) expect(heapBytes).toBeLessThan(512 * 1024 * 1024);
    results.push({ seconds: Math.round((Date.now() - started) / 1000), movingFps, heapBytes, ...state });
    await writeFile(testInfo.outputPath('progress.json'), JSON.stringify({ minutes, errors, results }, null, 2));
    if (cycle % 3 === 0) console.log('Rehearsal: ' + Math.round((Date.now() - started) / 60_000) + ' min, ' + state.teaching.samples + ' teaching samples, queues bounded.');
    if (++cycle % 10 === 0) {
      await popup.close();
      const reopened = page.waitForEvent('popup');
      await page.getByRole('button', { name: 'Open teaching view', exact: true }).first().click();
      popup = await reopened; watch(popup);
      await expect(popup.locator('#observer-canvas')).toBeVisible();
    }
  }
  await testInfo.attach('rehearsal.json', { body: JSON.stringify({ minutes, errors, results }, null, 2), contentType: 'application/json' });
});
