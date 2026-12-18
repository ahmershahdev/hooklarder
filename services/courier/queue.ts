import { setTimeout as delay } from 'node:timers/promises';
import { AckPolicy, DiscardPolicy, RetentionPolicy, StorageType, jetstream, jetstreamManager } from '@nats-io/jetstream';
import { nanos, type NatsConnection } from '@nats-io/nats-core';
import type { SourceConfig } from '../../packages/config/sources.js';
import type { DeliveryStore } from '../../packages/storage/deliveries.js';
import { sendWebhook } from './http.js';
import { processDelivery } from './worker.js';

const STREAM = 'HOOKLARDER_DELIVERIES';
const SUBJECT = 'hooklarder.delivery';
const CONSUMER = 'courier';

export async function runCourier(
  connection: NatsConnection,
  store: DeliveryStore,
  sources: ReadonlyMap<string, SourceConfig>,
  signal: AbortSignal,
  key?: Buffer,
): Promise<void> {
  await store.initialize();
  const manager = await jetstreamManager(connection);
  await manager.streams.add({
    name: STREAM, subjects: [SUBJECT], storage: StorageType.File,
    retention: RetentionPolicy.Workqueue, discard: DiscardPolicy.New,
  });
  await manager.consumers.add(STREAM, {
    durable_name: CONSUMER, ack_policy: AckPolicy.Explicit, ack_wait: nanos(60_000),
    max_deliver: -1, max_ack_pending: 32, filter_subject: SUBJECT,
  });

  const js = jetstream(connection);
  const consumer = await js.consumers.get(STREAM, CONSUMER);

  async function publish(): Promise<void> {
    while (!signal.aborted) {
      try {
        await store.enqueueOriginals();
        for (const delivery of await store.pending()) {
          if (signal.aborted) break;
          await js.publish(SUBJECT, new TextEncoder().encode(delivery._id), { msgID: delivery._id });
          await store.published(delivery._id);
        }
      } catch {
        console.error('Delivery publication failed; retrying');
      }
      await delay(1000);
    }
  }

  async function consume(): Promise<void> {
    while (!signal.aborted) {
      try {
        const message = await consumer.next({ expires: 1000 });
        if (!message) continue;
        try {
          const retryAfter = await processDelivery(message.string(), store, sources,
            (source, event, id) => sendWebhook(source, event, id, key));
          if (retryAfter === undefined) message.ack();
          else message.nak(retryAfter);
        } catch {
          message.nak(1000);
        }
      } catch {
        console.error('Delivery consumer unavailable; retrying');
        await delay(1000);
      }
    }
  }

  await Promise.all([publish(), consume()]);
}
