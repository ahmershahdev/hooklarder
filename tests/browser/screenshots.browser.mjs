import { mkdir, writeFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { env } from 'node:process';
import { expect } from '@playwright/test';
import { test } from './fixture.mjs';

test('capture documentation screenshots', async ({ page, workspace, isMobile }) => {
  test.skip(env.UPDATE_SCREENSHOTS !== '1' || isMobile, 'Documentation capture is opt-in');
  const directory = 'docs/screenshots';
  await mkdir(directory, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 960 });
  const capture = async (name) => {
    await page.evaluate(() => globalThis.document.fonts.ready);
    const screenshot = await page.screenshot({ animations: 'disabled' });
    const webp = await page.evaluate(async (png) => {
      const bytes = Uint8Array.from(globalThis.atob(png), (char) => char.charCodeAt(0));
      const bitmap = await globalThis.createImageBitmap(new globalThis.Blob([bytes], { type: 'image/png' }));
      const canvas = new globalThis.OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.94 });
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    }, screenshot.toString('base64'));
    await writeFile(`${directory}/${name}.webp`, Buffer.from(webp));
  };

  await page.goto(workspace.origin);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await capture('landing');
  await page.getByRole('link', { name: 'Get started' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Install HookLarder.');
  await capture('installation');
  await page.goto(workspace.origin + '/app/');
  await page.getByLabel('API access token').fill(workspace.operator);
  await page.getByRole('button', { name: 'Open workspace' }).click();
  await page.getByRole('button', { name: /payment.succeeded/ }).click();
  await expect(page.getByRole('region', { name: 'Event details' }).getByRole('heading', { name: 'Payload' })).toBeVisible();
  await capture('events');
  await page.getByRole('link', { name: 'Format history' }).click();
  await expect(page.getByRole('table').getByRole('rowheader', { name: '/amount' })).toBeVisible();
  await page.locator('summary').filter({ hasText: 'checkout / payment.succeeded' }).click();
  await expect(page.getByRole('columnheader', { name: 'Before sample' })).toBeVisible();
  await capture('formats');
});
