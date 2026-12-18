import { describe, expect, it } from 'vitest';
import { loadSources } from './sources.js';

describe('loadSources', () => {
  it('loads configured providers by source identifier', () => {
    const sources = loadSources(JSON.stringify({
      example: { provider: 'github', secret: 'fixture' },
      checkout: { provider: 'generic', secret: 'fixture' },
    }));
    expect(sources.get('example')).toEqual({ provider: 'github', secret: 'fixture' });
    expect(sources.get('checkout')?.provider).toBe('generic');
    expect(sources.get('constructor')).toBeUndefined();
  });

  it('loads administrator-configured destinations', () => {
    const source = loadSources(JSON.stringify({
      example: { provider: 'github', secret: 'fixture', target: 'https://example.test', allowPrivate: false },
    }));
    expect(source.get('example')).toMatchObject({ target: 'https://example.test/', allowPrivate: false });
  });

  it.each([undefined, '', 'not json', 'null', '[]', '{"bad id":{}}',
    '{"example":{"provider":"invalid","secret":"x"}}',
    '{"example":{"provider":"github","secret":""}}',
    '{"example":{"provider":"github","secret":7}}',
    '{"example":{"provider":"github","secret":"x","target":"file:///etc/passwd"}}',
    '{"example":{"provider":"github","secret":"x","target":"https://user@example.test"}}',
    '{"example":{"provider":"github","secret":"x","allowPrivate":"true"}}',

  ])('rejects invalid configuration %s', (value) => {
    expect(() => loadSources(value)).toThrow();
  });
});
