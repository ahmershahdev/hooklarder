import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { inferShape } from '../../../packages/schema/shape.js';
import { FormatHistory } from './formats.js';

const now = '2026-01-02T12:00:00Z';
const reference = inferShape({ amount: 42, removed: true });
const changed = inferShape({ amount: '42', added: true });
const first = { _id: 'baseline-one', source: 'checkout', eventType: 'payment', eventId: 'original',
  version: 3, shape: reference, updatedAt: now };
const second = { ...first, _id: 'baseline-two', source: 'billing' };
const observation = { _id: 'changed', source: 'checkout', eventType: 'payment', receivedAt: now,
  status: 'observed', baselineVersion: 3, before: { eventId: 'original', shape: reference }, shape: changed };
const identical = { ...observation, _id: 'original', shape: reference };
const unavailable = { _id: 'unavailable', source: 'checkout', eventType: 'payment', receivedAt: now, status: 'unavailable' };
const sample = { available: true, present: true, json: '42', truncated: false };
const alert = { _id: 'alert', count: 2, lastSeen: now,
  first: { source: 'checkout', eventType: 'payment', breaking: true, changeCount: 2,
    changes: [{ path: ['amount'], kind: 'types', beforeSample: sample, afterSample: { ...sample, json: '"42"' } }] } };
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function dataFor(path: string): unknown {
  switch (path) {
    case '/api/baselines?limit=100': return [first, second];
    case '/api/baselines/baseline-one': return first;
    case '/api/baselines/baseline-two': return second;
    case '/api/baselines/baseline-one/observations?limit=100': return [observation, identical, unavailable];
    case '/api/baselines/baseline-two/observations?limit=100': return [];
    case '/api/baselines/baseline-one/observations/changed': return observation;
    case '/api/baselines/baseline-one/observations/original': return identical;
    case '/api/baselines/baseline-one/observations/unavailable': return unavailable;
    case '/api/alerts?limit=20': return [alert, { ...alert, _id: 'compatible', count: 1,
      first: { ...alert.first, breaking: false, changeCount: 1 } }];
    default: throw new Error(`Unexpected request: ${path}`);
  }
}

it('renders empty and failed collections independently', async () => {
  let failure = false;
  vi.stubGlobal('fetch', vi.fn(async () => failure ? json({}, 503) : json([])));
  root.render(<FormatHistory token="fixture"/>);
  await expect.element(page.getByText(/No baselines yet/)).toBeVisible();
  await expect.element(page.getByText('No format changes recorded yet.')).toBeVisible();
  failure = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.element(page.getByRole('region', { name: 'Recent format alerts' }).getByRole('alert'))
    .toHaveTextContent('Request failed (503).');
});

it('renders differences, alert samples and safely approves or resets baselines', async () => {
  const mutations: { path: string; headers: Headers }[] = [];
  let reject = true;
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      mutations.push({ path, headers: new Headers(init.headers) });
      return reject ? json({}, 409) : json({});
    }
    return json(dataFor(path));
  });
  vi.stubGlobal('fetch', fetcher);
  root.render(<FormatHistory token="" csrfToken="csrf"/>);
  await expect.element(page.getByRole('rowheader', { name: '/added' })).toBeVisible();
  await expect.element(page.getByRole('rowheader', { name: '/removed' })).toBeVisible();
  await expect.element(page.getByText('Compared against version 3')).toBeVisible();
  await page.getByText('2 occurrences', { exact: false }).click();
  await expect.element(page.getByText('Showing 1 of 2 changes.')).toBeVisible();
  await page.getByRole('button', { name: 'Approve shape' }).click();
  await expect.element(page.getByText(/The record changed/)).toBeVisible();
  reject = false;
  await page.getByRole('button', { name: 'Approve shape' }).click();
  await expect.element(page.getByText('Baseline approved.')).toBeVisible();
  expect(mutations[0]?.path).toBe('/api/baselines/baseline-one/approve/changed');
  expect(mutations[0]?.headers.get('If-Match')).toBe('"3"');
  expect(mutations[0]?.headers.get('X-CSRF-Token')).toBe('csrf');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  await page.getByRole('button', { name: 'Reset baseline' }).click();
  expect(mutations).toHaveLength(2);
  confirm.mockReturnValue(true);
  await page.getByRole('button', { name: 'Reset baseline' }).click();
  await expect.element(page.getByText('Baseline reset.')).toBeVisible();
  expect(mutations[2]?.path).toBe('/api/baselines/baseline-one/reset');
  await page.getByRole('combobox', { name: /Observation/ }).selectOptions('original');
  await expect.element(page.getByRole('button', { name: 'Current baseline' })).toBeDisabled();
  await expect.element(page.getByText('No structural differences detected.')).toBeVisible();
  await page.getByRole('combobox', { name: /Observation/ }).selectOptions('unavailable');
  await expect.element(page.getByText('No comparison was available for this observation.')).toBeVisible();
  await expect.element(page.getByRole('button', { name: 'Approve shape' })).toBeDisabled();
  await page.getByRole('combobox', { name: /Source and event type/ }).selectOptions('baseline-two');
  await expect.element(page.getByRole('combobox', { name: /Observation/ })).toBeDisabled();
  await expect.element(page.getByRole('combobox', { name: /Observation/ })).toHaveTextContent('No observations');
});

it.each(['/api/baselines/baseline-one', '/api/baselines/baseline-one/observations?limit=100',
  '/api/baselines/baseline-one/observations/changed'])('reports failure loading %s without mutation controls for viewers', async (failure) => {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => path === failure ? json({}, 503) : json(dataFor(path))));
  root.render(<FormatHistory token="viewer" canOperate={false}/>);
  await expect.element(page.getByRole('alert')).toHaveTextContent('Request failed (503).');
  await expect.element(page.getByRole('button', { name: 'Approve shape' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: 'Reset baseline' })).not.toBeInTheDocument();
});

it('bounds the displayed difference table for large schema changes', async () => {
  const shape = inferShape(Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`field-${index}`, true])));
  vi.stubGlobal('fetch', vi.fn(async (path: string) => json(path.endsWith('/observations/changed')
    ? { ...observation, before: { eventId: 'original', shape: inferShape({}) }, shape } : dataFor(path))));
  root.render(<FormatHistory token="viewer" canOperate={false}/>);
  await expect.element(page.getByText('Showing the first 200 of 201 differences.')).toBeVisible();
});

it('discards obsolete resource responses and prevents overlapping mutations', async () => {
  let resolveList!: (value: Response) => void;
  let rejectAlerts!: (reason: unknown) => void;
  let rejectMutation!: (reason: unknown) => void;
  const list = new Promise<Response>((resolve) => { resolveList = resolve; });
  const alerts = new Promise<Response>((_resolve, reject) => { rejectAlerts = reject; });
  const mutation = new Promise<Response>((_resolve, reject) => { rejectMutation = reject; });
  let listRequests = 0;
  let alertRequests = 0;
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      expect(new Headers(init.headers).get('X-CSRF-Token')).toBeNull();
      return mutation;
    }
    if (path === '/api/baselines?limit=100' && ++listRequests === 1) return list;
    if (path === '/api/alerts?limit=20' && ++alertRequests === 1) return alerts;
    return json(dataFor(path));
  });
  vi.stubGlobal('fetch', fetcher);
  root.render(<FormatHistory token="operator"/>);
  await expect.element(page.getByText('Loading baselines...')).toBeVisible();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.element(page.getByRole('rowheader', { name: '/amount' })).toBeVisible();
  resolveList(json([]));
  rejectAlerts(new Error('obsolete alerts'));
  const approve = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Approve shape')!;
  approve.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  approve.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  rejectMutation('unexpected');
  await expect.element(page.getByText('Could not update baseline.')).toBeVisible();
  await expect.element(page.getByText('obsolete alerts')).not.toBeInTheDocument();
});
