import type { ConnectionOptions } from '@nats-io/nats-core';

export function connectionOptions(value: string): ConnectionOptions {
  try {
    const url = new URL(value);
    if (!['nats:', 'tls:'].includes(url.protocol) || !url.hostname || url.search || url.hash ||
        (url.pathname && url.pathname !== '/')) throw new Error();
    const user = decodeURIComponent(url.username);
    const pass = decodeURIComponent(url.password);
    url.username = '';
    url.password = '';
    return { servers: url.href, maxReconnectAttempts: -1, ...(user ? { user, pass } : {}) };
  } catch {
    throw new Error('Invalid NATS_URL');
  }
}
