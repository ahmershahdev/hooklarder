interface Mutation { idempotencyKey?: string; version?: number; csrfToken?: string }

async function request(path: string, token: string, signal?: AbortSignal, mutation?: Mutation): Promise<Response> {
  const response = await fetch('/api/' + path, {
    method: mutation ? 'POST' : 'GET',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(mutation?.idempotencyKey ? { 'Idempotency-Key': mutation.idempotencyKey } : {}),
      ...(mutation?.csrfToken ? { 'X-CSRF-Token': mutation.csrfToken } : {}),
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
  return response;
}

export async function api<T>(path: string, token: string, signal?: AbortSignal, mutation?: Mutation): Promise<T> {
  return (await request(path, token, signal, mutation)).json() as Promise<T>;
}

export async function accessRole(token: string): Promise<'viewer' | 'operator'> {
  const response = await request('events?limit=1', token);
  const role = response.headers.get('x-hooklarder-role');
  await response.arrayBuffer();
  if (role !== 'viewer' && role !== 'operator') throw new Error('The API did not provide an access role.');
  return role;
}
