import type { Db } from 'mongodb';
import type { SourceConfig } from '../config/sources.js';
import { parsePointer } from '../config/pointer.js';

export interface SourcePolicy { _id: string; redactFields: string[][]; retentionDays?: number }

export class PolicyStore {
  constructor(private readonly database: Db) {}

  async sync(sources: ReadonlyMap<string, SourceConfig>): Promise<void> {
    const collection = this.database.collection<SourcePolicy>('sourcePolicies');
    for (const [id, source] of sources) {
      await collection.replaceOne({ _id: id }, {
        redactFields: (source.redactFields ?? []).map(parsePointer),
        ...(source.retentionDays === undefined ? {} : { retentionDays: source.retentionDays }),
      }, { upsert: true, writeConcern: { w: 'majority', journal: true } });
    }
  }

  async get(id: string): Promise<SourcePolicy | undefined> {
    return await this.database.collection<SourcePolicy>('sourcePolicies').findOne({ _id: id }) ?? undefined;
  }

  async list(): Promise<Map<string, SourcePolicy>> {
    const policies = await this.database.collection<SourcePolicy>('sourcePolicies').find().toArray();
    return new Map(policies.map((policy) => [policy._id, policy]));
  }
}

export function redactsPath(policy: SourcePolicy | undefined, path: readonly (string | null)[]): boolean {
  return policy?.redactFields.some((field) =>
    field.slice(0, path.length).every((segment, index) => path[index] === null || segment === path[index]),
  ) ?? false;
}

function ownField(value: unknown, field: string): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && Object.hasOwn(value, field) &&
    (!Array.isArray(value) || /^(0|[1-9]\d*)$/.test(field));
}

export function redactPayload(payload: unknown, policy: SourcePolicy | undefined): unknown {
  if (!policy?.redactFields.length) return payload;
  const result = structuredClone(payload);
  for (const path of policy.redactFields) {
    let parent = result;
    for (const segment of path.slice(0, -1)) {
      if (!ownField(parent, segment)) {
        parent = undefined;
        break;
      }
      parent = parent[segment];
    }
    const field = path.at(-1)!;
    if (ownField(parent, field)) {
      parent[field] = '[redacted]';
    }
  }
  return result;
}
