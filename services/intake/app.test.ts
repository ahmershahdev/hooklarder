import { createHmac } from 'node:crypto';
import { createConnection } from 'node:net';
import { loadSources } from '../../packages/config/sources.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import type { EventStore, StoredEvent } from '../../packages/storage/events.js';
import { createIntake, MAX_BODY_BYTES } from './app.js';
import { IntakeGate } from './limits.js';

let app: INestApplication | undefined;

async function start(insert: EventStore['insert'], limits?: { requestsPerMinute: number; concurrent: number }) {
  app = await createIntake({ insert }, loadSources(JSON.stringify({
    github: { provider: 'github', secret: 'fixture' },
    generic: { provider: 'generic', secret: 'fixture' },
    stripe: { provider: 'stripe', secret: 'replacement', previousSecrets: ['fixture'] },
  })), limits);
  await app.listen(0, '127.0.0.1');
  return (await app.getUrl()) + '/hooks/github';
}

function signedRequest(url: string, body: Buffer | string, extra: Record<string, string> = {}, signal?: AbortSignal) {
  const signature = 'sha256=' + createHmac('sha256', 'fixture').update(body).digest('hex');
  const header = url.endsWith('/generic') ? 'x-hooklarder-signature' : 'x-hub-signature-256';
  return fetch(url, {
    method: 'POST',
    headers: { [header]: signature, ...extra },
    body: typeof body === 'string' ? body : new Uint8Array(body),
    ...(signal ? { signal } : {}),
  });
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('intake', () => {
  it('accepts a correctly signed empty body and rejects a lost admission', async () => {
    const insert = vi.fn<EventStore['insert']>().mockResolvedValue(undefined);
    const url = await start(insert);
    const signature = 'sha256=' + createHmac('sha256', 'fixture').update('').digest('hex');
    expect((await fetch(url, { method: 'POST', headers: { 'x-hub-signature-256': signature } })).status).toBe(201);
    expect(insert.mock.calls[0]?.[0].body.value()).toEqual(Buffer.alloc(0));
    const claim = vi.spyOn(IntakeGate.prototype, 'claim').mockReturnValueOnce(undefined);
    try { expect((await signedRequest(url, '{}')).status).toBe(503); }
    finally { claim.mockRestore(); }
    expect(insert).toHaveBeenCalledOnce();
  });

  it('verifies an empty HTTP request without a content length or transfer encoding', async () => {
    const insert = vi.fn<EventStore['insert']>().mockResolvedValue(undefined);
    const url = new URL(await start(insert));
    const signature = 'sha256=' + createHmac('sha256', 'fixture').update('').digest('hex');
    const response = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const socket = createConnection({ host: '127.0.0.1', port: Number(url.port) }, () => {
        socket.write(`POST ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nX-Hub-Signature-256: ${signature}\r\nConnection: close\r\n\r\n`);
      });
      socket.on('data', (chunk) => chunks.push(chunk));
      socket.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.once('error', reject);
      socket.setTimeout(3000, () => socket.destroy(new Error('HTTP fixture timed out')));
    });
    expect(response).toMatch(/^HTTP\/1\.1 201/);
    expect(insert.mock.calls[0]?.[0].body.value()).toEqual(Buffer.alloc(0));
  });
  it('stores exact bytes and headers before acknowledging', async () => {
    const body = Buffer.from([0xff, 0, 0x7b, 0x20, 0x7d, 0x0a]);
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>().mockResolvedValue(undefined);
    const url = await start(insert);
    const response = await signedRequest(url, body, {
      'content-type': 'application/json', 'x-github-event': 'push',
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
    const response = signedRequest(url, '{}').then((result) => {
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
    expect((await signedRequest(url, '{}')).status).toBe(503);
  });

  it('rejects oversized bodies before writing', async () => {
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>();
    const url = await start(insert);
    const response = await signedRequest(url, 'x'.repeat(MAX_BODY_BYTES + 1));
    expect(response.status).toBe(413);
    expect(insert).not.toHaveBeenCalled();
  });

  it('limits requests before signature verification and storage', async () => {
    const insert = vi.fn<EventStore['insert']>().mockResolvedValue(undefined);
    const url = await start(insert, { requestsPerMinute: 2, concurrent: 4 });
    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await signedRequest(url, '{}')).status).toBe(201);
    const limited = await signedRequest(url, '{}', { 'x-forwarded-for': '192.0.2.1' });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    expect(insert).toHaveBeenCalledOnce();
  });

  it('rejects excessive concurrent requests while preserving in-flight writes', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const insert = vi.fn<EventStore['insert']>().mockReturnValue(pending);
    const url = await start(insert, { requestsPerMinute: 20, concurrent: 1 });
    const first = signedRequest(url, '{}');
    try {
      await vi.waitFor(() => expect(insert).toHaveBeenCalledOnce());
      const rejected = await signedRequest(url, '{}', {}, AbortSignal.timeout(2000));
      expect(rejected.status).toBe(503);
      expect(rejected.headers.get('retry-after')).toBe('1');
    } finally {
      release();
    }
    expect((await first).status).toBe(201);
    expect((await signedRequest(url, '{}')).status).toBe(201);
  });

  it('holds capacity until a durable write finishes even if the sender disconnects', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const insert = vi.fn<EventStore['insert']>().mockReturnValue(pending);
    const url = await start(insert, { requestsPerMinute: 20, concurrent: 1 });
    const controller = new AbortController();
    const first = signedRequest(url, '{}', {}, controller.signal).catch(() => undefined);
    try {
      await vi.waitFor(() => expect(insert).toHaveBeenCalledOnce());
      controller.abort();
      await first;
      expect((await signedRequest(url, '{}', {}, AbortSignal.timeout(2000))).status).toBe(503);
      expect(insert).toHaveBeenCalledOnce();
    } finally {
      release();
    }
    await vi.waitFor(async () => expect((await signedRequest(url, '{}')).status).toBe(201));
  });

  it('rejects compressed bodies before signature verification or storage', async () => {
    const insert = vi.fn<EventStore['insert']>();
    const url = await start(insert);
    expect((await signedRequest(url, Buffer.from([0x1f, 0x8b]), { 'content-encoding': 'gzip' })).status).toBe(415);
    expect(insert).not.toHaveBeenCalled();
  });

  it('rejects invalid source identifiers', async () => {
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>();
    const url = await start(insert);
    const response = await signedRequest(url.replace('github', 'invalid%20source'), '{}');
    expect(response.status).toBe(400);
    expect(insert).not.toHaveBeenCalled();
  });
  it('rejects missing signatures and undefined sources without writing', async () => {
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>();
    const url = await start(insert);
    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await signedRequest(url.replace('github', 'unknown'), '{}')).status).toBe(404);
    expect(insert).not.toHaveBeenCalled();
  });

  it('accepts generic signatures using the configured provider', async () => {
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>().mockResolvedValue(undefined);
    const url = (await start(insert)).replace('github', 'generic');
    expect((await signedRequest(url, '{}')).status).toBe(201);
    expect(insert).toHaveBeenCalledOnce();
  });
  it('verifies a rotating Stripe signature before storing its exact bytes', async () => {
    const insert = vi.fn<(event: StoredEvent) => Promise<void>>().mockResolvedValue(undefined);
    const url = (await start(insert)).replace('github', 'stripe');
    const body = Buffer.from('{ "type": "payment_intent.succeeded" }\n');
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', 'fixture').update(timestamp + '.').update(body).digest('hex');
    const response = await fetch(url, { method: 'POST', body, headers: {
      'content-type': 'application/json', 'stripe-signature': 't=' + timestamp + ',v1=' + signature,
    } });
    expect(response.status).toBe(201);
    expect(Buffer.from(insert.mock.calls[0]?.[0].body.value() ?? [])).toEqual(body);
  });
  it('reports a duplicate only after the storage layer records it', async () => {
    const insert = vi.fn<EventStore['insert']>().mockResolvedValue({ id: 'original-event', duplicate: true });
    const url = await start(insert);
    const response = await signedRequest(url, '{}', { 'x-github-delivery': 'provider-fixture' });
    expect(await response.json()).toEqual({ id: 'original-event', duplicate: true });
    expect(insert.mock.calls[0]?.[1]).toMatchObject({ reason: 'provider-id' });
  });
});
