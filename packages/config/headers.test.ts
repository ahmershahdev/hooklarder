import { expect, it } from 'vitest';
import { singleHeader } from './headers.js';
import { forwardableHeaders } from './delivery-headers.js';

it('distinguishes absent, empty, repeated and case-insensitive headers', () => {
  expect(singleHeader([], 'x-event')).toBeUndefined();
  expect(singleHeader(['X-Event'], 'x-event')).toBe('');
  expect(singleHeader(['X-Event', 'one'], 'x-event')).toBe('one');
  expect(singleHeader(['X-Event', 'one', 'x-event', 'two'], 'x-event')).toBeUndefined();
});

it('filters credentials, forwarding metadata and connection-specific fields', () => {
  expect(forwardableHeaders(['Authorization', 'secret', 'Connection', 'X-Private, X-Other',
    'X-Private', 'secret', 'X-Forwarded-For', '127.0.0.1', 'Cookie', 'secret',
    'X-Event', 'fixture', 'Connection'])).toEqual(['X-Event', 'fixture']);
});
