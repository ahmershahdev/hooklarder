import { afterEach, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import type { StoredEvent } from '../../packages/storage/events.js';
import { createIntake, MAX_BODY_BYTES } from './app.js';

let app: INestApplication | undefined;

async function start(insert: (event: StoredEvent) => Promise<void>) {
  app = await createIntake({ insert });
  await app.listen(0, '127.0.0.1');
  return (await app.getUrl()) + '/hooks/github';
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('intake', () => {
  it('stores exact bytes and headers before acknowledging', async () => {
    const body = Buffer.from([0xff, 0, 0x7b, 0x20, 0x7d, 0x0a]);
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>().mockResolvedValue(undefined);
    const url = await start(insert);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'push' },
      body,
    });
    expect(response.status).toBe(201);
    const event = insert.mock.calls[0]?.[0];
    expect(Buffer.from(event?.body.value() ?? [])).toEqual(body);
    expect(event?.rawHeaders).toContain('x-github-event');
    expect(event?.rawHeaders).toContain('push');
    expect(await response.json()).toEqual({ id: event?._id });
    expect(event?.source).toBe('github');
  });

  it('waits for the storage acknowledgement', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>().mockReturnValue(pending);
    const url = await start(insert);
    let acknowledged = false;
    const response = fetch(url, { method: 'POST', body: '{}' }).then((result) => {
      acknowledged = true;
      return result;
    });
    try {
      await vi.waitFor(() => expect(insert).toHaveBeenCalled());
      expect(acknowledged).toBe(false);
    } finally {
      release();
    }
    expect((await response).status).toBe(201);
  });

  it('returns an error on a failed write', async () => {
    const url = await start(async () => { throw new Error('offline'); });
    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(503);
  });

  it('rejects oversized bodies before writing', async () => {
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>();
    const url = await start(insert);
    const response = await fetch(url, { method: 'POST', body: 'x'.repeat(MAX_BODY_BYTES + 1) });
    expect(response.status).toBe(413);
    expect(insert).not.toHaveBeenCalled();
  });

  it('rejects invalid source identifiers', async () => {
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>();
    const url = await start(insert);
    const response = await fetch(url.replace('github', 'invalid%20source'), { method: 'POST', body: '{}' });
    expect(response.status).toBe(400);
    expect(insert).not.toHaveBeenCalled();
  });
});
