import { Binary } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import type { SourceConfig } from '../../packages/config/sources.js';
import type { Delivery } from '../../packages/storage/deliveries.js';
import { processDelivery } from './worker.js';

const now = new Date('2026-01-01T00:00:00Z');
const sources = new Map<string, SourceConfig>([
  ['example', { provider: 'generic', secret: 'fixture', target: 'https://example.test' }],
]);
const event = { _id: 'event', source: 'example', receivedAt: now, rawHeaders: [], body: new Binary() };

function fixture(attempts = 1) {
  const delivery: Delivery = {
    _id: 'delivery', eventId: 'event', status: 'delivering', attempts, history: [],
    createdAt: now, leaseToken: 'lease',
  };
  const store = {
    claim: vi.fn().mockResolvedValue(delivery),
    getDelivery: vi.fn().mockResolvedValue(null),
    getEvent: vi.fn().mockResolvedValue(event),
    finish: vi.fn().mockResolvedValue(true),
  };
  return { store, delivery };
}

describe('delivery processing', () => {
  it('acknowledges successful delivery only after updating its state', async () => {
    const { store, delivery } = fixture();
    const send = vi.fn().mockResolvedValue(204);
    expect(await processDelivery('delivery', store, sources, send, () => now)).toBeUndefined();
    expect(send).toHaveBeenCalledWith(sources.get('example'), event, 'delivery');
    expect(store.finish).toHaveBeenCalledWith(delivery, { status: 'delivered', statusCode: 204 }, now);
  });

  it('backs off after unsuccessful handler responses', async () => {
    const { store, delivery } = fixture(2);
    expect(await processDelivery('delivery', store, sources, vi.fn().mockResolvedValue(503), () => now)).toBe(5000);
    expect(store.finish).toHaveBeenCalledWith(delivery,
      { status: 'retrying', statusCode: 503, nextAttemptAt: new Date(now.getTime() + 5000) }, now);
  });

  it('moves exhausted attempts to the dead-letter list', async () => {
    const { store, delivery } = fixture(6);
    expect(await processDelivery('delivery', store, sources, vi.fn().mockRejectedValue(new Error()), () => now))
      .toBeUndefined();
    expect(store.finish).toHaveBeenCalledWith(delivery, { status: 'dead', error: 'HTTP delivery failed' }, now);
  });

  it('does not acknowledge a delivery when its lease was lost', async () => {
    const { store } = fixture();
    store.finish.mockResolvedValue(false);
    expect(await processDelivery('delivery', store, sources, vi.fn().mockResolvedValue(200), () => now)).toBe(1000);
  });

  it.each([null, 'delivered', 'dead'] as const)('acknowledges an absent or terminal unclaimable delivery %s', async (status) => {
    const { store, delivery } = fixture();
    store.claim.mockResolvedValue(null);
    store.getDelivery.mockResolvedValue(status === null ? null : { ...delivery, status });
    expect(await processDelivery('delivery', store, sources, vi.fn(), () => now)).toBeUndefined();
    expect(store.finish).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'delivering', leaseUntil: new Date(now.getTime() + 2000), delay: 2000 },
    { status: 'retrying', nextAttemptAt: new Date(now.getTime() + 1500), delay: 1500 },
    { status: 'queued', delay: 250 },
    { status: 'retrying', nextAttemptAt: new Date(now.getTime() - 1), delay: 250 },
  ])('defers unclaimable active deliveries until due', async (current) => {
    const { store, delivery } = fixture();
    store.claim.mockResolvedValue(null);
    store.getDelivery.mockResolvedValue({ ...delivery, ...current });
    expect(await processDelivery('delivery', store, sources, vi.fn(), () => now)).toBe(current.delay);
  });

  it.each([null, { ...event, source: 'unknown' }])('marks missing payloads or destinations dead', async (stored) => {
    const { store, delivery } = fixture();
    store.getEvent.mockResolvedValue(stored);
    const send = vi.fn();
    expect(await processDelivery('delivery', store, sources, send, () => now)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(store.finish).toHaveBeenCalledWith(delivery, { status: 'dead', error: 'Event or destination is unavailable' }, now);
  });
});
