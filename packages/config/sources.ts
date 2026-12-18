export interface SourceConfig {
  provider: 'github' | 'generic';
  secret: string;
  target?: string;
  allowPrivate?: boolean;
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
    if ((source.provider !== 'github' && source.provider !== 'generic') ||
        typeof source.secret !== 'string' || source.secret.length === 0) {
      throw new Error('Source requires a supported provider and signing secret');
    }
    const config: SourceConfig = { provider: source.provider, secret: source.secret };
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
    sources.set(id, config);
  }
  return sources;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
