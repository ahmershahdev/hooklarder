import { describe, expect, it } from 'vitest';
import { parsePort } from './port.js';

describe('parsePort', () => {
  it('uses a default when no port is configured', () => {
    expect(parsePort(undefined, 3000)).toBe(3000);
  });

  it.each(['1', '3001', '65535'])('accepts port %s', (value) => {
    expect(parsePort(value, 3000)).toBe(Number(value));
  });

  it.each(['', '0', '65536', 'NaN', '2.5', '0x10', ' 3000', '-1'])('rejects %s', (value) => {
    expect(() => parsePort(value, 3000)).toThrow('Port must be an integer');
  });
});
