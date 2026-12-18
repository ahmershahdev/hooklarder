import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SourceConfig } from '../../packages/config/sources.js';
import { verifySignature } from './signatures.js';

const body = Buffer.from([0xff, 0x20, 0x0a]);
const secret = 'test-fixture';
const digest = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');

describe('verifySignature', () => {
  const github: SourceConfig = { provider: 'github', secret };

  it('accepts the exact GitHub payload bytes', () => {
    expect(verifySignature(github, body, ['X-Hub-Signature-256', digest])).toBe(true);
    expect(verifySignature(github, Buffer.concat([body, Buffer.from(' ')]),
      ['X-Hub-Signature-256', digest])).toBe(false);
  });

  it('accepts generic SHA-256 HMAC signatures', () => {
    const generic: SourceConfig = { provider: 'generic', secret };
    expect(verifySignature(generic, body, ['x-hooklarder-signature', digest])).toBe(true);
    expect(verifySignature(generic, body, ['x-hub-signature-256', digest])).toBe(false);
  });

  it.each([[], ['x-hub-signature-256', 'sha256=1'], ['x-hub-signature-256', 'sha256=' + 'g'.repeat(64)],
    ['x-hub-signature-256', digest, 'x-hub-signature-256', digest],
    ['x-hub-signature-256', 'sha256=' + '0'.repeat(64)],
  ])('rejects missing, malformed, duplicate or incorrect signatures', (...headers) => {
    expect(verifySignature(github, body, headers)).toBe(false);
  });
});
