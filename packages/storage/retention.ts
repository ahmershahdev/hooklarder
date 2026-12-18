import { Binary, type Db } from 'mongodb';
import type { StoredEvent } from './events.js';
import { PolicyStore, type SourcePolicy } from './policies.js';

export function retentionDeadline(policy: SourcePolicy | undefined, receivedAt: Date): number {
  return policy?.retentionDays === undefined ? Infinity : receivedAt.getTime() + policy.retentionDays * 86_400_000;
}

export function payloadExpired(event: Pick<StoredEvent, 'receivedAt' | 'expiredAt'>, policy: SourcePolicy | undefined, now = new Date()): boolean {
  return Boolean(event.expiredAt) || retentionDeadline(policy, event.receivedAt) <= now.getTime();
}

export class RetentionStore {
  constructor(private readonly database: Db) {}

  async prune(now = new Date(), limit = 100): Promise<void> {
    const policies = await new PolicyStore(this.database).list();
    const events = this.database.collection<StoredEvent>('events', { writeConcern: { w: 'majority', journal: true } });
    for (const policy of policies.values()) {
      if (policy.retentionDays === undefined) continue;
      const cutoff = new Date(now.getTime() - policy.retentionDays * 86_400_000);
      const filter = { source: policy._id, receivedAt: { $lte: cutoff }, expiredAt: { $exists: false } };
      const expired = await events.find(filter, { projection: { _id: 1 } }).limit(limit).toArray();
      if (expired.length) {
        await events.updateMany({ ...filter, _id: { $in: expired.map(({ _id }) => _id) } }, {
          $set: { expiredAt: now, body: new Binary(), rawHeaders: [] },
          $unset: { encryption: '' },
        });
      }
    }
  }
}
