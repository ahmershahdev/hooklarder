import { describe, expect, it } from 'vitest';
import { connectionOptions } from './connection.js';

describe('NATS connection configuration', () => {
  it('extracts credentials without handing them to the server address parser', () => {
    expect(connectionOptions('nats://operator:fixture%21@nats:4222')).toEqual({
      servers: 'nats://nats:4222', user: 'operator', pass: 'fixture!', maxReconnectAttempts: -1,
    });
  });

  it('accepts an unauthenticated NATS endpoint', () => {
    expect(connectionOptions('nats://localhost:4222')).toEqual({
      servers: 'nats://localhost:4222', maxReconnectAttempts: -1,
    });
  });

  it('rejects malformed configuration without exposing credentials', () => {
    expect(() => connectionOptions('invalid secret fixture')).toThrow('Invalid NATS_URL');
  });
});
