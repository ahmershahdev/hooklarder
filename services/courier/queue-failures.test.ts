import { afterEach, expect, it, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import type { NatsConnection } from '@nats-io/nats-core';
import type { DeliveryStore } from '../../packages/storage/deliveries.js';
import { processDelivery } from './worker.js';
import { runCourier } from './queue.js';

const broker = vi.hoisted(() => ({ next: vi.fn(), publish: vi.fn(), add: vi.fn(), get: vi.fn() }));
vi.mock('@nats-io/jetstream', async (original) => ({
  ...await original<typeof import('@nats-io/jetstream')>(),
  jetstreamManager: vi.fn().mockResolvedValue({ streams: { add: broker.add }, consumers: { add: broker.add } }),
  jetstream: vi.fn().mockReturnValue({ publish: broker.publish, consumers: { get: broker.get } }),
}));
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));
vi.mock('./worker.js', () => ({ processDelivery: vi.fn() }));

afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); });

function fixture() {
  broker.get.mockResolvedValue({ next: broker.next });
  return { initialize: vi.fn().mockResolvedValue(undefined), enqueueOriginals: vi.fn().mockResolvedValue(undefined),
    pending: vi.fn().mockResolvedValue([]), published: vi.fn().mockResolvedValue(undefined) };
}

it('does not publish pending work after shutdown is requested', async () => {
  const shutdown = new AbortController();
  const store = fixture();
  broker.next.mockResolvedValue(null);
  vi.mocked(delay).mockResolvedValue(undefined);
  store.pending.mockImplementation(async () => { shutdown.abort(); return [{ _id: 'fixture' }]; });
  await runCourier({} as NatsConnection, store as unknown as DeliveryStore, new Map(), shutdown.signal);
  expect(broker.publish).not.toHaveBeenCalled();
});

it('retries a publication and a processing failure without acknowledging the message', async () => {
  const shutdown = new AbortController();
  const store = fixture();
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const message = { string: () => 'fixture', nak: vi.fn(), ack: vi.fn() };
  store.enqueueOriginals.mockRejectedValueOnce(new Error('offline'));
  broker.next.mockResolvedValueOnce(message).mockRejectedValueOnce(new Error('disconnected'));
  vi.mocked(processDelivery).mockRejectedValueOnce(new Error('delivery failed'));
  vi.mocked(delay).mockImplementation(async () => {
    if (message.nak.mock.calls.length) shutdown.abort();
    else { await new Promise<void>((resolve) => queueMicrotask(resolve)); }
  });
  await runCourier({} as NatsConnection, store as unknown as DeliveryStore, new Map(), shutdown.signal);
  expect(message.nak).toHaveBeenCalledWith(1000);
  expect(message.ack).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith('Delivery publication failed; retrying');
  expect(log).toHaveBeenCalledWith('Delivery consumer unavailable; retrying');
});
