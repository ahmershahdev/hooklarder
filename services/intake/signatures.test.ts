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

describe('additional providers and rotating secrets', () => {
  const now = 1800000000;
  const keys = { secret: 'new-fixture', previousSecrets: [secret] };
  const sign = (prefix: string, key: string | Buffer, encoding: 'hex' | 'base64') =>
    createHmac('sha256', key).update(prefix).update(body).digest(encoding);

  it('verifies Stripe timestamped raw bytes against current and retiring keys', () => {
    const config: SourceConfig = { provider: 'stripe', ...keys };
    const header = 't=' + now + ',v1=' + sign(now + '.', secret, 'hex');
    expect(verifySignature(config, body, ['Stripe-Signature', header], now)).toBe(true);
    expect(verifySignature(config, body, ['Stripe-Signature', header], now + 301)).toBe(false);
    expect(verifySignature(config, body, ['Stripe-Signature', header], now - 301)).toBe(false);
    expect(verifySignature(config, body, ['Stripe-Signature', header + ',t=' + now], now)).toBe(false);
    expect(verifySignature(config, body, ['Stripe-Signature', header.replace('v1=', 'v0=')], now)).toBe(false);
    expect(verifySignature(config, body, [], now)).toBe(false);
    expect(verifySignature(config, body, ['Stripe-Signature', 't=,v1=' + sign(now + '.', secret, 'hex')], now)).toBe(false);
  });

  it('verifies Shopify base64 signatures on the unchanged body', () => {
    const config: SourceConfig = { provider: 'shopify', ...keys };
    const signature = ['x-shopify-hmac-sha256', sign('', secret, 'base64')];
    expect(verifySignature(config, body, signature)).toBe(true);
    expect(verifySignature(config, Buffer.concat([body, Buffer.from(' ')]), signature)).toBe(false);
    expect(verifySignature(config, body, [...signature, ...signature])).toBe(false);
  });

  it('verifies Standard Webhooks v1 signatures including message id and timestamp', () => {
    const key = Buffer.alloc(32, 123);
    const config: SourceConfig = { provider: 'standard', secret: 'whsec_' + key.toString('base64') };
    const headers = ['webhook-id', 'msg_fixture', 'webhook-timestamp', String(now),
      'webhook-signature', 'v1,' + sign('msg_fixture.' + now + '.', key, 'base64')];
    expect(verifySignature(config, body, headers, now)).toBe(true);
    expect(verifySignature(config, body, headers, now + 301)).toBe(false);
    expect(verifySignature(config, body, headers.map((part) => part === 'msg_fixture' ? 'msg_other' : part), now))
      .toBe(false);
    expect(verifySignature(config, body, [], now)).toBe(false);
    expect(verifySignature(config, body, headers.slice(0, 4), now)).toBe(false);
    expect(verifySignature({ ...config, secret: 'invalid' }, body, headers, now)).toBe(false);
  });

  it('accepts the retired key only during explicit rotation', () => {
    expect(verifySignature({ provider: 'github', ...keys }, body, ['x-hub-signature-256', digest])).toBe(true);
    expect(verifySignature({ provider: 'github', secret: keys.secret }, body, ['x-hub-signature-256', digest])).toBe(false);
  });
});
