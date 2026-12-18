import { parsePointer } from './pointer.js';

export type Provider = 'github' | 'generic' | 'stripe' | 'shopify' | 'standard';

export interface SourceConfig {
  provider: Provider;
  secret: string;
  previousSecrets?: string[];
  target?: string;
  allowPrivate?: boolean;
  redactFields?: string[];
  retentionDays?: number;
}

export function loadSources(value: string | undefined): ReadonlyMap<string, SourceConfig> {
  if (!value) throw new Error('HOOKLARDER_SOURCES is required');
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('HOOKLARDER_SOURCES must contain valid JSON');
  }
  if (!isRecord(parsed)) throw new Error('Invalid source configuration');
  const sources = new Map<string, SourceConfig>();
  for (const [id, source] of Object.entries(parsed)) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id) || !isRecord(source)) {
      throw new Error('Invalid source identifier or configuration');
    }
    if (!isProvider(source.provider) ||
        typeof source.secret !== 'string' || source.secret.length === 0) {
      throw new Error('Source requires a supported provider and signing secret');
    }
    const config: SourceConfig = { provider: source.provider, secret: source.secret };
    if (source.previousSecrets !== undefined) {
      if (!Array.isArray(source.previousSecrets) || source.previousSecrets.length > 5 ||
          source.previousSecrets.some((secret) => typeof secret !== 'string' || !secret)) {
        throw new Error('Invalid previous signing secrets');
      }
      config.previousSecrets = source.previousSecrets;
    }
    if (config.provider === 'standard' && [config.secret, ...(config.previousSecrets ?? [])].some(
      (secret) => !validStandardSecret(secret),
    )) throw new Error('Standard Webhooks signing secrets must use whsec_ base64 encoding');
    if (source.target !== undefined) {
      if (typeof source.target !== 'string' || !URL.canParse(source.target)) {
        throw new Error('Destination must be a valid URL');
      }
      const target = new URL(source.target);
      if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash) {
        throw new Error('Invalid destination URL');
      }
      config.target = target.href;
    }
    if (source.allowPrivate !== undefined) {
      if (typeof source.allowPrivate !== 'boolean') throw new Error('allowPrivate must be boolean');
      config.allowPrivate = source.allowPrivate;
    }
    if (source.redactFields !== undefined) {
      if (!Array.isArray(source.redactFields) || source.redactFields.length > 100 ||
          source.redactFields.some((field) => typeof field !== 'string')) {
        throw new Error('Invalid redaction fields');
      }
      for (const field of source.redactFields) parsePointer(field);
      config.redactFields = source.redactFields;
    }
    if (source.retentionDays !== undefined) {
      if (typeof source.retentionDays !== 'number' || !Number.isInteger(source.retentionDays) ||
          source.retentionDays < 1 || source.retentionDays > 3650) throw new Error('Invalid retention days');
      config.retentionDays = source.retentionDays;
    }
    sources.set(id, config);
  }
  return sources;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProvider(value: unknown): value is Provider {
  return value === 'github' || value === 'generic' || value === 'stripe' ||
    value === 'shopify' || value === 'standard';
}

export function validStandardSecret(value: string): boolean {
  if (!value.startsWith('whsec_')) return false;
  const encoded = value.slice(6);
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length >= 24 && bytes.length <= 64 && bytes.toString('base64') === encoded;
}
