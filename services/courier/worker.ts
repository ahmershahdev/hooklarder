import type { SourceConfig } from '../../packages/config/sources.js';
import type { DeliveryStore, Outcome } from '../../packages/storage/deliveries.js';
import { sendWebhook } from './http.js';

type Store = Pick<DeliveryStore, 'claim' | 'finish' | 'getDelivery' | 'getEvent'>;
const backoffs = [1000, 5000, 30_000, 120_000, 600_000];

export async function processDelivery(
  id: string,
  store: Store,
  sources: ReadonlyMap<string, SourceConfig>,
  send = sendWebhook,
  clock = () => new Date(),
): Promise<number | undefined> {
  const delivery = await store.claim(id, clock());
  if (!delivery) {
    const current = await store.getDelivery(id);
    if (!current || current.status === 'delivered' || current.status === 'dead') return undefined;
    const due = current.status === 'delivering' ? current.leaseUntil : current.nextAttemptAt;
    return Math.max(250, (due?.getTime() ?? clock().getTime()) - clock().getTime());
  }

  const event = await store.getEvent(delivery.eventId);
  const source = event ? sources.get(event.source) : undefined;
  let outcome: Outcome;
  if (!event || !source?.target) {
    outcome = { status: 'dead', error: 'Event or destination is unavailable' };
  } else {
    try {
      const statusCode = await send(source, event, delivery._id);
      outcome = statusCode >= 200 && statusCode < 300
        ? { status: 'delivered', statusCode } : { status: 'retrying', statusCode };
    } catch {
      outcome = { status: 'retrying', error: 'HTTP delivery failed' };
    }
  }
  const completedAt = clock();
  if (outcome.status === 'retrying') {
    const delay = backoffs[delivery.attempts - 1];
    if (delay === undefined) outcome.status = 'dead';
    else outcome.nextAttemptAt = new Date(completedAt.getTime() + delay);
  }
  if (!await store.finish(delivery, outcome, completedAt)) return 1000;
  return outcome.nextAttemptAt ? outcome.nextAttemptAt.getTime() - completedAt.getTime() : undefined;
}
