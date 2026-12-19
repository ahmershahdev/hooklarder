import { EventEmitter } from 'node:events';
import { Binary } from 'mongodb';
import { afterEach, expect, it, vi } from 'vitest';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { sendWebhook } from './http.js';

vi.mock('node:http', () => ({ request: vi.fn() }));
vi.mock('node:https', () => ({ request: vi.fn() }));

afterEach(() => vi.resetAllMocks());

const event = { _id: 'fixture', source: 'fixture', receivedAt: new Date(), body: new Binary(Buffer.from('{}')), rawHeaders: [] };

it.each([
  ['https://127.0.0.1', https, 443, 204],
  ['http://127.0.0.1', http, 80, undefined],
] as const)('selects the protocol default port and handles missing response status', async (target, transport, port, statusCode) => {
  const response = { statusCode, destroy: vi.fn() };
  const outgoing = Object.assign(new EventEmitter(), { end: vi.fn() });
  vi.mocked(transport).mockImplementation((options, callback) => {
    expect(options).toMatchObject({ hostname: '127.0.0.1', port, method: 'POST' });
    (callback as (value: unknown) => void)(response);
    return outgoing as unknown as ReturnType<typeof http>;
  });
  await expect(sendWebhook({ target, allowPrivate: true }, event, 'delivery')).resolves.toBe(statusCode ?? 0);
  expect(response.destroy).toHaveBeenCalledOnce();
  expect(outgoing.end).toHaveBeenCalledWith(Buffer.from('{}'));
});
