import { createHmac, timingSafeEqual } from 'node:crypto';
import { validStandardSecret, type SourceConfig } from '../../packages/config/sources.js';

export function singleHeader(rawHeaders: string[], name: string): string | undefined {
  const values: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === name) values.push(rawHeaders[index + 1] ?? '');
  }
  return values.length === 1 ? values[0] : undefined;
}

function validTimestamp(value: string, now: number): boolean {
  return /^\d{1,13}$/.test(value) && Math.abs(Number(value) - now) <= 300;
}

function hexDigest(value: string): Buffer[] {
  return /^[0-9a-fA-F]{64}$/.test(value) ? [Buffer.from(value, 'hex')] : [];
}

function base64Digest(value: string): Buffer[] {
  const decoded = Buffer.from(value, 'base64');
  return decoded.length === 32 && decoded.toString('base64') === value ? [decoded] : [];
}

function matches(keys: (string | Buffer)[], payload: Buffer, signatures: Buffer[]): boolean {
  let valid = 0;
  for (const key of keys) {
    const expected = createHmac('sha256', key).update(payload).digest();
    for (const signature of signatures) valid |= Number(timingSafeEqual(expected, signature));
  }
  return valid === 1;
}

function stripe(keys: string[], body: Buffer, headers: string[], now: number): boolean {
  const parts = singleHeader(headers, 'stripe-signature')?.split(',').map((value) => value.trim()) ?? [];
  const timestamps = parts.filter((part) => part.startsWith('t='));
  const timestamp = timestamps[0]?.slice(2);
  if (timestamps.length !== 1 || !timestamp || !validTimestamp(timestamp, now)) return false;
  const signatures = parts.filter((part) => part.startsWith('v1=')).flatMap((part) => hexDigest(part.slice(3)));
  return matches(keys, Buffer.concat([Buffer.from(timestamp + '.'), body]), signatures);
}

function standard(keys: string[], body: Buffer, headers: string[], now: number): boolean {
  const id = singleHeader(headers, 'webhook-id');
  const timestamp = singleHeader(headers, 'webhook-timestamp');
  const signatures = singleHeader(headers, 'webhook-signature') ?? '';
  if (!id || id.includes('.') || !timestamp || !validTimestamp(timestamp, now) ||
      keys.some((key) => !validStandardSecret(key))) return false;
  const decoded = signatures.split(' ').filter((part) => part.startsWith('v1,'))
    .flatMap((part) => base64Digest(part.slice(3)));
  return matches(keys.map((key) => Buffer.from(key.slice(6), 'base64')),
    Buffer.concat([Buffer.from(id + '.' + timestamp + '.'), body]), decoded);
}

export function verifySignature(
  config: SourceConfig, body: Buffer, rawHeaders: string[], now = Math.floor(Date.now() / 1000),
): boolean {
  const keys = [config.secret, ...(config.previousSecrets ?? [])];
  switch (config.provider) {
    case 'stripe':
      return stripe(keys, body, rawHeaders, now);
    case 'standard':
      return standard(keys, body, rawHeaders, now);
    case 'shopify':
      return matches(keys, body, base64Digest(singleHeader(rawHeaders, 'x-shopify-hmac-sha256') ?? ''));
    default: {
      const header = config.provider === 'github' ? 'x-hub-signature-256' : 'x-hooklarder-signature';
      const signature = singleHeader(rawHeaders, header);
      return signature?.startsWith('sha256=') ? matches(keys, body, hexDigest(signature.slice(7))) : false;
    }
  }
}
