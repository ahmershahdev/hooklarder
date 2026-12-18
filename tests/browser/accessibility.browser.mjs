import { AxeBuilder } from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { test } from './fixture.mjs';

async function scan(page) {
  await page.locator('html').evaluate(async (element) => { await element.ownerDocument.fonts.ready; });
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map((node) => node.target) }))).toEqual([]);
  expect(await page.locator('html').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
}

async function connect(page, origin, token) {
  await page.goto(origin + '/app/');
  const field = page.getByLabel('API access token');
  await expect(field).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(field).toBeFocused();
  await field.fill(token);
  await page.keyboard.press('Tab');
  const submit = page.getByRole('button', { name: 'Open workspace' });
  await expect(submit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Events', exact: true })).toBeVisible();
}

test('public pages have keyboard navigation and accessible content', async ({ page, workspace }) => {
  await page.goto(workspace.origin);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main$/);
  await expect(page.getByRole('main')).toBeFocused();
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(/Every webhook,\s*kept\./);
  await scan(page);
  await page.getByRole('link', { name: 'Get started' }).click();
  await expect(page.getByRole('heading', { name: 'Install HookLarder.' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByText('Documentation')).toHaveAttribute('aria-current', 'page');
  await scan(page);
});

test('keyboard access to events, payload, replay and format comparison', async ({ page, workspace, isMobile }) => {
  await page.goto(workspace.origin + '/app/');
  await expect(page.getByLabel('API access token')).toBeVisible();
  await scan(page);
  await connect(page, workspace.origin, workspace.operator);
  await expect(page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Events' })).toHaveAttribute('aria-current', 'page');
  await page.getByLabel('Source', { exact: true }).fill('checkout');
  await page.getByLabel('Event type').fill('payment.succeeded');
  await page.getByRole('button', { name: 'Apply filters' }).press('Enter');
  const row = page.getByRole('button', { name: /payment.succeeded/ });
  await row.press('Enter');
  const details = page.getByRole('region', { name: 'Event details' });
  await expect(details.getByRole('heading', { name: 'payment.succeeded' })).toBeVisible();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  expect(await details.ariaSnapshot()).toContain('heading "Payload" [level=3]');
  expect(await details.ariaSnapshot()).toContain('button "Replay event"');
  if (isMobile) await expect(details).toBeFocused();
  await expect(details.locator('pre')).toContainText('[REDACTED]');
  await expect(details.getByText('Original delivery')).toBeVisible();
  await scan(page);
  await details.getByRole('button', { name: 'Replay event' }).press('Enter');
  await expect(details.getByRole('status')).toHaveText('Replay queued.');
  expect(workspace.replays).toHaveLength(1);
  await page.getByRole('link', { name: 'Format history' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Format history' })).toBeVisible();
  await expect(page.getByRole('table').getByRole('rowheader', { name: '/amount' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Before' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'After' })).toBeVisible();
  await page.locator('summary').filter({ hasText: 'checkout / payment.succeeded' }).press('Enter');
  await expect(page.getByRole('columnheader', { name: 'Before sample' })).toBeVisible();
  await scan(page);
});

test('viewer sees data and no operator actions', async ({ page, workspace }) => {
  await connect(page, workspace.origin, workspace.viewer);
  await expect(page.getByText('Viewer access')).toBeVisible();
  await page.getByRole('button', { name: /payment.succeeded/ }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Payload' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Replay event' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Format history' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Observed differences' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve shape' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reset baseline' })).toHaveCount(0);
  await scan(page);
});

test('webhook content is displayed as text rather than interpreted markup', async ({ page, workspace }) => {
  await connect(page, workspace.origin, workspace.operator);
  const markup = '<img src="invalid" onerror="globalThis.payloadExecuted=true">';
  await page.route('**/api/events/*', async (route) => {
    const response = await route.fetch();
    const detail = await response.json();
    detail.payload = { kind: 'json', value: { content: markup } };
    await route.fulfill({ response, json: detail });
  });
  await page.getByRole('button', { name: /payment.succeeded/ }).click();
  const details = page.getByRole('region', { name: 'Event details' });
  await expect(details.locator('pre')).toContainText('onerror=');
  await expect(details.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => globalThis.payloadExecuted)).toBeUndefined();
});
