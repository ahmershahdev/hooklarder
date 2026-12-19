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

  it('validates redaction pointers', () => {
    const example = { provider: 'github', secret: 'fixture', redactFields: ['/customer/password'] };
    expect(loadSources(JSON.stringify({ example })).get('example')?.redactFields).toEqual(example.redactFields);
    expect(() => loadSources(JSON.stringify({ example: { ...example, redactFields: ['invalid'] } }))).toThrow();
  });

  it('validates source retention periods', () => {
    const example = { provider: 'github', secret: 'fixture', retentionDays: 30 };
    expect(loadSources(JSON.stringify({ example })).get('example')?.retentionDays).toBe(30);
    expect(() => loadSources(JSON.stringify({ example: { ...example, retentionDays: -1 } }))).toThrow();
  });

  it.each([{ target: 'not a URL' }, { target: 42 }, { redactFields: 'secret' },
    { redactFields: [42] }, { redactFields: Array(101).fill('/secret') }])('rejects malformed destination and redaction options', (options) => {
    expect(() => loadSources(JSON.stringify({ example: { provider: 'github', secret: 'fixture', ...options } })))
      .toThrow(/Destination|redaction/);
  });

  it('validates new provider configurations and retiring secrets', () => {
    const encoded = 'whsec_' + Buffer.alloc(32, 8).toString('base64');
    const sources = loadSources(JSON.stringify({
      stripe: { provider: 'stripe', secret: 'fixture', previousSecrets: ['old-fixture'] },
      shopify: { provider: 'shopify', secret: 'fixture' },
      standard: { provider: 'standard', secret: encoded },
    }));
    expect(sources.get('stripe')?.previousSecrets).toEqual(['old-fixture']);
    expect(sources.get('shopify')?.provider).toBe('shopify');
    expect(sources.get('standard')?.provider).toBe('standard');
    expect(() => loadSources(JSON.stringify({ bad: { provider: 'standard', secret: 'invalid' } }))).toThrow();
    expect(() => loadSources(JSON.stringify({ bad: { provider: 'stripe', secret: 'fixture', previousSecrets: [0] } })))
      .toThrow();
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
