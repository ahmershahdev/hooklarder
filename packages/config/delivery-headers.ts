const excludedHeaders = new Set([
  'host', 'content-length', 'connection', 'keep-alive', 'transfer-encoding',
  'te', 'trailer', 'upgrade', 'expect', 'authorization', 'cookie',
  'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'forwarded', 'via', 'x-hooklarder-event-id', 'x-hooklarder-delivery-id',
]);

export function forwardableHeaders(rawHeaders: string[]): string[] {
  const excluded = new Set(excludedHeaders);
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === 'connection') {
      for (const token of (rawHeaders[index + 1] ?? '').split(',')) excluded.add(token.trim().toLowerCase());
    }
  }
  const headers: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index]!;
    const lower = name.toLowerCase();
    if (!excluded.has(lower) && !lower.startsWith('x-forwarded-')) {
      headers.push(name, rawHeaders[index + 1]!);
    }
  }
  return headers;
}
