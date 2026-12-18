import { setTimeout as delay } from 'node:timers/promises';

export class ApiClient {
  private readonly origin: string;

  private readonly token: string;

  constructor(apiUrl: string | undefined, token: string | undefined) {
    if (!apiUrl || !token || !/^[a-zA-Z0-9_-]{32,256}$/.test(token)) {
      throw new Error('HOOKLARDER_API_URL and a valid HOOKLARDER_API_TOKEN are required');
    }
    const url = new URL(apiUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash) throw new Error('API URL must contain an HTTP(S) origin');
    this.origin = url.origin;
    this.token = token;
  }

  async request<T>(path: string, method: 'GET' | 'POST' = 'GET', idempotencyKey?: string, signal?: AbortSignal): Promise<T> {
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin || !url.pathname.startsWith('/api/')) throw new Error('Invalid API request path');
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetch(url, {
        method, headers: { authorization: 'Bearer ' + this.token, ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
        redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
      });
      if (response.ok) return response.json() as Promise<T>;
      if (response.status !== 429 || attempt === 2) {
        await response.body?.cancel();
        throw new Error('API request failed (' + response.status + ')');
      }
      const seconds = Number(response.headers.get('retry-after') ?? '1');
      await response.body?.cancel();
      await delay((Number.isFinite(seconds) ? Math.max(0, Math.min(60, seconds)) : 1) * 1000, undefined, signal ? { signal } : {});
    }
    throw new Error('API request limit exceeded');
  }
}
