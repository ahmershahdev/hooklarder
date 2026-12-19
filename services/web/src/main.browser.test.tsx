import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './main.js';

const now = '2026-01-02T12:00:00Z';
const first = { id: 'event-one', eventType: 'payment.succeeded', source: 'checkout', receivedAt: now,
  bodyBytes: 36, status: 'delivered', attempts: 1 };
const second = { ...first, id: 'event-two', eventType: 'payment.failed', status: 'dead' };
const token = 'a'.repeat(32);
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  history.replaceState(null, '', location.pathname);
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, '', location.pathname);
});

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), { status, headers });

async function connect() {
  root.render(<App/>);
  await page.getByLabelText('API access token').fill(token);
  await page.getByRole('button', { name: 'Open workspace' }).click();
}

it('renders a connection failure and supports token sign-in recovery', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({}, 503)));
  root.render(<App/>);
  await expect.element(page.getByRole('alert')).toHaveTextContent('Could not connect to the workspace.');
  await expect.element(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  root.unmount();
  root = createRoot(container);
  let attempts = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path === '/auth/session') return json({ mode: 'token' });
    if (path === '/api/events?limit=1') return ++attempts === 1 ? json({}, 401)
      : json({ events: [] }, 200, { 'X-HookLarder-Role': 'viewer' });
    return json({ events: [] });
  }));
  await connect();
  await expect.element(page.getByRole('alert')).toHaveTextContent('Your API credentials are invalid or expired.');
  await page.getByRole('button', { name: 'Open workspace' }).click();
  await expect.element(page.getByText('Viewer access')).toBeVisible();
  await expect.element(page.getByText('No matching events.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect.element(page.getByLabelText('API access token')).toBeVisible();
});

it('filters, paginates, inspects and retries events with the same idempotency key', async () => {
  const replays: string[] = [];
  const requests: string[] = [];
  let failDetail = false;
  let failList = false;
  const fixture = vi.fn(async (path: string, init?: RequestInit) => {
    requests.push(path);
    if (path === '/auth/session') return json({ mode: 'token' });
    if (path === '/api/events?limit=1') return json({ events: [] }, 200, { 'X-HookLarder-Role': 'operator' });
    if (path.endsWith('/replay')) {
      replays.push(new Headers(init?.headers).get('Idempotency-Key')!);
      return replays.length === 1 ? json({}, 503) : json({}, 202);
    }
    if (path === '/api/events/event-one') return failDetail ? json({}, 404) : json({ ...first,
      payload: { kind: 'json', value: { secret: '[redacted]' } },
      deliveries: [
        { id: first.id, status: 'delivered', createdAt: now, history: [{ number: 1, statusCode: 204, completedAt: now }] },
        { id: 'replay-one', status: 'dead', createdAt: now, history: [
          { number: 1, error: 'Timed out', completedAt: now }, { number: 2, completedAt: now },
        ] },
      ],
    });
    if (path === '/api/events/event-two') return json({ ...second, payload: { kind: 'unavailable' }, deliveries: [] });
    if (path.startsWith('/api/events?')) return failList ? json({}, 503) : path.includes('cursor=next')
      ? json({ events: [second] }) : json({ events: [first], nextCursor: 'next' });
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fixture);
  await connect();
  await expect.element(page.getByText('Operator access')).toBeVisible();
  await page.getByRole('button', { name: /payment.succeeded/ }).click();
  await expect.element(page.getByText('Original delivery')).toBeVisible();
  await expect.element(page.getByText(/Timed out/)).toBeVisible();
  await expect.element(page.getByText(/Completed/)).toBeVisible();
  await page.getByRole('button', { name: 'Replay event' }).click();
  await expect.element(page.getByText('Request failed (503).')).toBeVisible();
  await page.getByRole('button', { name: 'Replay event' }).click();
  await expect.element(page.getByText('Replay queued.')).toBeVisible();
  expect(replays).toHaveLength(2);
  expect(replays[0]).toBe(replays[1]);
  await page.getByRole('button', { name: 'Back to events' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: /payment.failed/ }).click();
  await expect.element(page.getByText('A JSON preview is unavailable for this event.')).toBeVisible();
  await expect.element(page.getByText('Waiting for the courier to schedule this event.')).toBeVisible();
  await page.getByRole('button', { name: 'Previous' }).click();
  await page.getByLabelText('Source').fill(' checkout ');
  await page.getByText('Advanced filters').click();
  await page.getByLabelText('From').fill('2026-01-02T12:00');
  await page.getByLabelText('To').fill('2026-01-03T12:00');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect.poll(() => requests.some((path) => path.includes('source=checkout') && path.includes('from=') && path.includes('to='))).toBe(true);
  failDetail = true;
  await page.getByRole('button', { name: /payment.succeeded/ }).click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('Request failed (404).');
  failList = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.element(page.getByRole('region', { name: 'Stored events' }).getByRole('alert')).toHaveTextContent('Request failed (503).');
});

it('requires identity-provider sign-in and handles sign-out failures', async () => {
  let attempts = 0;
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/auth/session') return json({ mode: 'oidc', authenticated: true, role: 'viewer', csrfToken: 'csrf' });
    if (path === '/auth/logout') {
      expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('csrf');
      return ++attempts === 1 ? json({}, 500) : json({});
    }
    return json({ events: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  root.render(<App/>);
  await expect.element(page.getByText('Viewer access')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('Could not sign out.');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect.element(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/login');
  history.replaceState(null, '', location.pathname + '?auth=failed');
  root.unmount();
  root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ mode: 'oidc', authenticated: false })));
  root.render(<App/>);
  await expect.element(page.getByRole('alert')).toHaveTextContent('Sign-in failed. Try again.');
});
