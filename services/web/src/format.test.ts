import { expect, it } from 'vitest';
import { inferShape } from '../../../packages/schema/shape.js';
import { observationChanges, pathLabel, sampleText } from './format.js';

it('shows the before and after structure from the observed baseline version', () => {
  const changes = observationChanges({
    _id: 'event', source: 'checkout', eventType: 'payment', status: 'observed', receivedAt: new Date(),
    before: { eventId: 'before', shape: inferShape({ lines: [{ amount: 42 }] }) },
    shape: inferShape({ lines: [{ amount: '42' }] }),
  });
  expect(changes).toMatchObject([{ path: ['lines', null, 'amount'], severity: 'breaking', kind: 'types' }]);
  expect(pathLabel(changes[0]!.path)).toBe('/lines/[]/amount');
  expect(pathLabel(['a/b', '~'])).toBe('/a~1b/~0');
});

it('distinguishes missing, unavailable and truncated samples', () => {
  expect(sampleText({ available: false })).toBe('Unavailable');
  expect(sampleText({ available: true, present: false })).toBe('Missing');
  expect(sampleText({ available: true, present: true, json: '"fixture"', truncated: false })).toBe('"fixture"');
  expect(sampleText({ available: true, present: true, json: '"fixture"', truncated: true })).toBe('"fixture"…');
});

it('labels the root and omits differences for an observation without a baseline', () => {
  expect(pathLabel([])).toBe('(root)');
  expect(observationChanges({ _id: 'event', source: 'checkout', eventType: 'payment',
    status: 'observed', receivedAt: new Date(), shape: inferShape({ amount: 2 }) })).toEqual([]);
});
