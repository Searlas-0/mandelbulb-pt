import { expect, test, type Page } from '@playwright/test';

type Snapshot = {
  ready: boolean; config: { shape: { kind: string; power?: number; depth?: number }; optimise: boolean; epsilon: number; iterations: number };
  camera: { pivot: number[]; yawDegrees: number }; frozen: boolean; demo: boolean; deep: boolean;
  samples: number; pending: number; status: string; policy: { automatic: boolean; iterations: number; epsilon: number } | null;
  teaching: { cursor: number; samples: number; paused: boolean; speed: number; queue: number; source: unknown };
};
const snapshot = (page: Page): Promise<Snapshot> => page.evaluate(() =>
  (window as unknown as { __exhibit: { snapshot(): Snapshot } }).__exhibit.snapshot());
async function start(page: Page): Promise<void> {
  await page.goto('/');
  await expect.poll(async () => (await snapshot(page)).ready).toBe(true);
  await expect(page.locator('.render-overlay')).toBeHidden();
}
async function focusCanvas(page: Page, observer = false): Promise<void> {
  await page.locator(observer ? '#observer-canvas' : '#explorer-canvas').focus();
}

test('visitor controls honour manual values, preserve them through Auto and continue lighting', async ({ page }) => {
  await start(page);
  await page.locator('#optimise').uncheck();
  await page.locator('#orbit-iterations').fill('32');
  await page.locator('#hit-epsilon').fill('38');
  const manual = (await snapshot(page)).config;
  await expect.poll(async () => (await snapshot(page)).policy?.automatic).toBe(false);
  await expect.poll(async () => (await snapshot(page)).policy?.iterations).toBe(32);
  await expect.poll(async () => (await snapshot(page)).samples).toBeGreaterThan(0);
  const before = (await snapshot(page)).samples;
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).samples).toBeGreaterThan(before);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.locator('#optimise').check();
  await expect(page.locator('#hit-epsilon')).toBeDisabled();
  await page.locator('#optimise').uncheck();
  expect((await snapshot(page)).config.epsilon).toBe(manual.epsilon);
  expect((await snapshot(page)).config.iterations).toBe(manual.iterations);
  await focusCanvas(page);
  await page.keyboard.press('1'); await page.keyboard.press('+');
  await expect.poll(async () => (await snapshot(page)).config.shape.power).toBe(9);
  await page.keyboard.press('f');
  const frozen = (await snapshot(page)).camera;
  await page.keyboard.down('w'); await page.waitForTimeout(300); await page.keyboard.up('w');
  expect((await snapshot(page)).camera).toEqual(frozen);
  await page.keyboard.press('f');
  await page.keyboard.down('w'); await page.waitForTimeout(300); await page.keyboard.up('w');
  expect((await snapshot(page)).camera).not.toEqual(frozen);
});

test('finite depth stays fixed, demo restores settings, and text/control focus suppresses shortcuts', async ({ page }) => {
  await start(page);
  await page.locator('#explorer-scene').selectOption('menger');
  await page.locator('#shape-parameter').fill('2');
  await expect(page.locator('#orbit-iterations')).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).samples).toBeGreaterThan(0);
  expect((await snapshot(page)).config.shape.depth).toBe(2);
  await page.locator('#optimise').uncheck();
  const config = (await snapshot(page)).config;
  await focusCanvas(page); await page.keyboard.press('m');
  await expect.poll(async () => (await snapshot(page)).demo).toBe(true);
  await expect(page.locator('.explorer-dock')).toBeHidden();
  const camera = (await snapshot(page)).camera;
  await page.waitForTimeout(300);
  expect((await snapshot(page)).camera.yawDegrees).not.toBe(camera.yawDegrees);
  await page.keyboard.press('m');
  await expect.poll(async () => (await snapshot(page)).demo).toBe(false);
  expect((await snapshot(page)).config).toEqual(config);
  await page.locator('#shape-parameter').focus(); await page.keyboard.press('m');
  expect((await snapshot(page)).demo).toBe(false);
});

test('second window is independent, obeys playback clock, resumes and restores its image', async ({ page }) => {
  await start(page);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Open teaching view', exact: true }).first().click();
  let popup = await popupPromise;
  await expect(popup.locator('#observer-canvas')).toBeVisible();
  await expect.poll(async () => (await snapshot(page)).teaching.queue).toBeGreaterThan(0);
  const source = (await snapshot(page)).teaching.source;
  await focusCanvas(popup, true); await popup.keyboard.press('Space');
  await expect.poll(async () => (await snapshot(page)).teaching.paused).toBe(true);
  const count = (await snapshot(page)).teaching.samples;
  await popup.waitForTimeout(600);
  expect((await snapshot(page)).teaching.samples).toBe(count);
  await popup.keyboard.press('t');
  expect((await snapshot(page)).teaching.speed).toBe(100);
  await popup.keyboard.press('Space');
  await expect.poll(async () => (await snapshot(page)).teaching.samples).toBeGreaterThan(count + 3);
  await popup.getByRole('button', { name: 'Pause', exact: false }).click();
  const paused = (await snapshot(page)).teaching.samples;
  await popup.getByRole('button', { name: 'Replay path', exact: true }).click();
  await popup.waitForTimeout(300);
  expect((await snapshot(page)).teaching.samples).toBe(paused);
  await page.bringToFront(); await page.locator('#explorer-scene').selectOption('sierpinski');
  expect((await snapshot(page)).teaching.source).toEqual(source);
  await page.evaluate(() => (window as unknown as { __exhibit: { checkpoint(): Promise<void> } }).__exhibit.checkpoint());
  await popup.close();
  const reopen = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Open teaching view', exact: true }).first().click();
  popup = await reopen;
  await expect(popup.locator('#observer-canvas')).toBeVisible();
  expect((await snapshot(page)).teaching.samples).toBeGreaterThanOrEqual(paused);
  await page.bringToFront(); await focusCanvas(page); await page.keyboard.press('Space');
  expect((await snapshot(page)).teaching.paused).toBe(true);
  await page.keyboard.press('t');
  expect((await snapshot(page)).teaching.speed).toBe(1);
  await page.reload();
  await expect.poll(async () => (await snapshot(page)).ready).toBe(true);
  await expect.poll(async () => (await snapshot(page)).teaching.samples).toBeGreaterThanOrEqual(paused);
});

test('a lost GPU rebuilds both views without losing completed teaching samples', async ({ page }) => {
  await page.addInitScript(() => {
    const original = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const device = await original.apply(this, args);
      (window as unknown as { __testDevice: GPUDevice }).__testDevice = device;
      const diagnostic = window as unknown as { __deviceCount?: number };
      diagnostic.__deviceCount = (diagnostic.__deviceCount ?? 0) + 1;
      return device;
    };
  });
  await start(page);
  const promise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Open teaching view', exact: true }).first().click();
  const popup = await promise;
  await expect(popup.locator('#observer-canvas')).toBeVisible();
  await focusCanvas(popup, true); await popup.keyboard.press('t');
  await expect.poll(async () => (await snapshot(page)).teaching.samples).toBeGreaterThan(2);
  await popup.keyboard.press('Space');
  const count = (await snapshot(page)).teaching.samples;
  expect(await page.evaluate(() => (window as unknown as { __deviceCount: number }).__deviceCount)).toBe(1);
  await page.evaluate(() => (window as unknown as { __testDevice: GPUDevice }).__testDevice.destroy());
  await expect.poll(async () => (await snapshot(page)).ready).toBe(true);
  await expect(popup.locator('#observer-canvas')).toBeVisible();
  await expect(page.locator('.render-overlay')).toBeHidden();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __deviceCount: number }).__deviceCount)).toBe(2);
  expect((await snapshot(page)).teaching.samples).toBe(count);
  await focusCanvas(popup, true); await popup.keyboard.press('Space');
  await expect.poll(async () => (await snapshot(page)).teaching.samples).toBeGreaterThan(count);
});


test('deep exploration restores its entry view and ends when the shape changes', async ({ page }) => {
  await start(page); await focusCanvas(page);
  const entry = (await snapshot(page)).camera;
  await page.keyboard.press('g');
  await expect.poll(async () => { const state = await snapshot(page); return state.deep || state.status.includes('unavailable'); }).toBe(true);
  if (!(await snapshot(page)).deep) return; // A driver that fails the arithmetic test must retain ordinary precision.
  await page.keyboard.down('w'); await page.waitForTimeout(200); await page.keyboard.up('w');
  expect((await snapshot(page)).camera).not.toEqual(entry);
  await page.keyboard.press('g');
  expect((await snapshot(page)).deep).toBe(false);
  expect((await snapshot(page)).camera).toEqual(entry);
  await page.keyboard.press('g');
  await expect.poll(async () => (await snapshot(page)).deep).toBe(true);
  await page.keyboard.press('1'); await page.keyboard.press('+');
  expect((await snapshot(page)).deep).toBe(false);
  expect((await snapshot(page)).config.shape.power).toBe(9);
  expect((await snapshot(page)).camera).toEqual(entry);
});
