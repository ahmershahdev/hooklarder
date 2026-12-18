interface Mutation { idempotencyKey?: string; version?: number }

export async function api<T>(path: string, token: string, signal?: AbortSignal, mutation?: Mutation): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: mutation ? 'POST' : 'GET',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(mutation?.idempotencyKey ? { 'Idempotency-Key': mutation.idempotencyKey } : {}),
      ...(mutation?.version !== undefined ? { 'If-Match': '"' + mutation.version + '"' } : {}),
    },
    cache: 'no-store',
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    if (response.status === 401) throw new Error('Your API credentials are invalid or expired.');
    if (response.status === 409) throw new Error('The record changed. Review the refreshed data and try again.');
    if (response.status === 429) throw new Error('Too many requests. Try again shortly.');
    throw new Error('Request failed (' + response.status + ').');
  }
  return response.json() as Promise<T>;
}
