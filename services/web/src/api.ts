export async function api<T>(path: string, token: string, signal?: AbortSignal, replayKey?: string): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: replayKey ? 'POST' : 'GET',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(replayKey ? { 'Idempotency-Key': replayKey } : {}),
    },
    cache: 'no-store',
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    if (response.status === 401) throw new Error('Your API credentials are invalid or expired.');
    if (response.status === 429) throw new Error('Too many requests. Try again shortly.');
    throw new Error('Request failed (' + response.status + ').');
  }
  return response.json() as Promise<T>;
}
