import { describe, expect, it } from 'vitest';
import { redactPayload, redactsPath, type SourcePolicy } from './policies.js';

const policy: SourcePolicy = { _id: 'fixture', redactFields: [['customer', 'password'], ['items', '0', 'card']] };

describe('source redaction', () => {
  it('masks exact fields and leaves the original payload untouched', () => {
    const payload = { customer: { password: 'secret', name: 'fixture' }, items: [{ card: '123' }, { card: '456' }] };
    expect(redactPayload(payload, policy)).toEqual({
      customer: { password: '[redacted]', name: 'fixture' }, items: [{ card: '[redacted]' }, { card: '456' }],
    });
    expect(payload.customer.password).toBe('secret');
  });

  it('blocks lookup and samples at sensitive paths, including ancestors and array items', () => {
    expect(redactsPath(policy, [])).toBe(true);
    expect(redactsPath(policy, ['customer'])).toBe(true);
    expect(redactsPath(policy, ['customer', 'password', 'value'])).toBe(true);
    expect(redactsPath(policy, ['items', null, 'card'])).toBe(true);
    expect(redactsPath(policy, ['customer', 'name'])).toBe(false);
  });

  it('only traverses own properties', () => {
    expect(redactPayload({}, { _id: 'fixture', redactFields: [['constructor', 'prototype', 'x']] })).toEqual({});
    expect(Object.hasOwn(Object.prototype, 'x')).toBe(false);
  });

  it('preserves payloads when a source has no redaction policy', () => {
    const payload = { value: 'fixture' };
    expect(redactPayload(payload, undefined)).toBe(payload);
    expect(redactPayload(payload, { _id: 'fixture', redactFields: [] })).toBe(payload);
  });
});
