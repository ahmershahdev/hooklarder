import { randomBytes, randomUUID } from 'node:crypto';
import { Binary } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { encryptEvent, encryptionKey, readEventBody } from './encryption.js';
import type { StoredEvent } from './events.js';

const key = randomBytes(32);
const original: StoredEvent = {
  _id: randomUUID(), source: 'fixture', receivedAt: new Date(),
  rawHeaders: ['content-type', 'application/octet-stream'],
  body: new Binary(Buffer.from([255, 0, 10, 123])),
};

describe('authenticated payload encryption', () => {
  it('round-trips exact bytes using fresh nonces and preserves event metadata', () => {
    const first = encryptEvent(original, key);
    const second = encryptEvent(original, key);
    expect(first.body.value()).not.toEqual(original.body.value());
    expect(first.encryption?.iv.value()).not.toEqual(second.encryption?.iv.value());
    expect(readEventBody(first, key)).toEqual(Buffer.from(original.body.value()));
    expect(readEventBody(second, key)).toEqual(Buffer.from(original.body.value()));
    expect(first._id).toBe(original._id);
    expect(first.rawHeaders).toEqual(original.rawHeaders);
  });

  it('rejects tampered or swapped ciphertext and missing or incorrect keys', () => {
    const encrypted = encryptEvent(original, key);
    expect(() => readEventBody(encrypted)).toThrow();
    expect(() => readEventBody(encrypted, randomBytes(32))).toThrow();
    expect(() => readEventBody({ ...encrypted, _id: randomUUID() }, key)).toThrow();
    const tampered = Buffer.from(encrypted.body.value());
    tampered[0] = tampered[0]! ^ 1;
    expect(() => readEventBody({ ...encrypted, body: new Binary(tampered) }, key)).toThrow();
  });

  it('supports historical plaintext records and validates the configured key', () => {
    expect(readEventBody(original)).toEqual(Buffer.from(original.body.value()));
    expect(encryptionKey(key.toString('base64'))).toEqual(key);
    expect(() => encryptionKey(undefined)).toThrow();
    expect(() => encryptionKey('invalid')).toThrow();
    expect(() => readEventBody({ ...original, expiredAt: new Date() })).toThrow('Payload retention expired');
  });
});
