import { createHash } from 'node:crypto';
import type { SourceConfig } from '../config/sources.js';
import { singleHeader } from '../config/headers.js';
import { readEventBody } from './encryption.js';
import type { StoredEvent } from './events.js';

export interface DedupKey {
  hash: string;
  reason: 'provider-id' | 'body-hash';
  bodyHash: string;
}

export interface Duplicate {
  _id: string;
  eventId: string;
  source: string;
  receivedAt: Date;
  reason: DedupKey['reason'];
  bodyHash: string;
}

function stripeId(event: StoredEvent, key?: Buffer): string | undefined {
  try {
    const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readEventBody(event, key)));
    if (payload && typeof payload === 'object' && Object.hasOwn(payload, 'id')) {
      const value = (payload as Record<string, unknown>).id;
      if (typeof value === 'string') return value;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function providerId(event: StoredEvent, source?: SourceConfig, key?: Buffer): string | undefined {
  const header = (name: string) => singleHeader(event.rawHeaders, name);
  switch (source?.provider) {
    case 'github': return header('x-github-delivery');
    case 'stripe': return stripeId(event, key);
    case 'shopify': return header('x-shopify-event-id') ?? header('x-shopify-webhook-id');
    case 'standard': return header('webhook-id');
    case 'generic': return header('x-hooklarder-provider-event-id');
    default: return undefined;
  }
}

export function dedupKey(event: StoredEvent, config?: SourceConfig, key?: Buffer): DedupKey {
  const bodyHash = createHash('sha256').update(readEventBody(event, key)).digest('hex');
  const id = providerId(event, config, key);
  const valid = id && id.length <= 256 && /^[a-zA-Z0-9_.:/-]+$/.test(id);
  const reason = valid ? 'provider-id' : 'body-hash';
  const hash = createHash('sha256').update(JSON.stringify([event.source, reason, valid ? id : bodyHash])).digest('hex');
  return { hash, reason, bodyHash };
}
