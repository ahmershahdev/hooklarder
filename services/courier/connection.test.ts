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

  it.each(['https://localhost:4222', 'nats://', 'nats://localhost?token=fixture',
    'nats://localhost/#fragment', 'nats://localhost/path'])('rejects unsupported connection URL %s', (url) => {
    expect(() => connectionOptions(url)).toThrow('Invalid NATS_URL');
  });

  it('accepts a TLS endpoint with a root path', () => {
    expect(connectionOptions('tls://localhost:4222/').servers).toBe('tls://localhost:4222/');
  });

  it('rejects malformed configuration without exposing credentials', () => {
    expect(() => connectionOptions('invalid secret fixture')).toThrow('Invalid NATS_URL');
  });
});
