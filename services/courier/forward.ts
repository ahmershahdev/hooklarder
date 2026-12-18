import { randomUUID } from 'node:crypto';
import { Binary } from 'mongodb';
import type { ApiClient } from '../../packages/config/api-client.js';
import type { EventPage, RawEventExport } from '../../packages/storage/search.js';
import type { StoredEvent } from '../../packages/storage/events.js';
import { sendWebhook } from './http.js';

export interface ForwardOptions {
  port: number;
  path: string;
  limit: number;
  eventId?: string;
  filters: URLSearchParams;
}

export interface ForwardResult { id: string; statusCode?: number; error?: string }
export interface ForwardSummary { delivered: number; failed: number; nextCursor?: string }

function localTarget(options: ForwardOptions): string {
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535 ||
      !options.path.startsWith('/') || options.path.startsWith('//')) throw new Error('Invalid local destination');
  const target = new URL(options.path, 'http://127.0.0.1:' + options.port);
  if (target.hostname !== '127.0.0.1' || target.protocol !== 'http:' || target.hash ||
      Number(target.port || 80) !== options.port) throw new Error('Invalid local destination');
  return target.href;
}

function decodeExport(id: string, exported: RawEventExport): StoredEvent {
  if (exported.id !== id || typeof exported.body !== 'string' || exported.body.length > 1_398_104 ||
      !Array.isArray(exported.rawHeaders) || exported.rawHeaders.length % 2 !== 0 ||
      exported.rawHeaders.some((value) => typeof value !== 'string')) throw new Error('Invalid event export');
  const bytes = Buffer.from(exported.body, 'base64');
  if (bytes.length > 1024 * 1024 || bytes.toString('base64') !== exported.body) throw new Error('Invalid exported payload');
  return { _id: id, source: exported.source, receivedAt: new Date(exported.receivedAt),
    body: new Binary(bytes), rawHeaders: exported.rawHeaders };
}

export async function forwardEvents(client: ApiClient, options: ForwardOptions, report: (result: ForwardResult) => void): Promise<ForwardSummary> {
  const target = localTarget(options);
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 500) throw new Error('Invalid event limit');
  let delivered = 0;
  let failed = 0;

  async function forward(id: string) {
    const normalized = id.toLowerCase();
    try {
      const exported = await client.request<RawEventExport>('/api/events/' + encodeURIComponent(normalized) + '/export', 'POST');
      const statusCode = await sendWebhook({ target, allowPrivate: true }, decodeExport(normalized, exported), randomUUID());
      if (statusCode >= 200 && statusCode < 300) delivered++;
      else failed++;
      report({ id: normalized, statusCode });
    } catch (error) {
      failed++;
      report({ id: normalized, error: error instanceof Error ? error.message : 'Forwarding failed' });
    }
  }

  if (options.eventId) {
    await forward(options.eventId);
    return { delivered, failed };
  }
  const params = new URLSearchParams(options.filters);
  for (let pages = 0; pages < 100 && delivered + failed < options.limit; pages++) {
    params.set('limit', String(Math.min(100, options.limit - delivered - failed)));
    const page = await client.request<EventPage>('/api/events?' + params);
    for (const event of page.events) await forward(event.id);
    if (!page.nextCursor) return { delivered, failed };
    if (page.nextCursor === params.get('cursor')) throw new Error('API returned a repeated cursor');
    params.set('cursor', page.nextCursor);
  }
  const nextCursor = params.get('cursor');
  return { delivered, failed, ...(nextCursor ? { nextCursor } : {}) };
}
