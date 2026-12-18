import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SourceConfig } from '../../packages/config/sources.js';

export function verifySignature(config: SourceConfig, body: Buffer, rawHeaders: string[]): boolean {
  const header = config.provider === 'github' ? 'x-hub-signature-256' : 'x-hooklarder-signature';
  const signatures: string[] = [];

  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === header) {
      signatures.push(rawHeaders[index + 1] ?? '');
    }
  }

  const signature = signatures[0];
  if (signatures.length !== 1 || !signature || !/^sha256=[0-9a-fA-F]{64}$/.test(signature)) return false;

  const expected = createHmac('sha256', config.secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}
