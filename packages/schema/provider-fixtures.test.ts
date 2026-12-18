import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareShapes, type Change } from './compare.js';
import { inferShape } from './shape.js';

interface Fixture {
  before: unknown;
  after: unknown;
  expected: Pick<Change, 'path' | 'kind' | 'severity'>[];
}

describe('provider payload accuracy', () => {
  it.each(['github-push', 'stripe-payment', 'shopify-inventory'])(
    'detects only the known structural changes in %s', (name) => {
      const fixture = JSON.parse(readFileSync(new URL('./fixtures/' + name + '.json', import.meta.url), 'utf8')) as Fixture;
      const before = inferShape(fixture.before);
      const after = inferShape(fixture.after);
      expect(compareShapes(before, after).map(({ path, kind, severity }) => ({ path, kind, severity })))
        .toEqual(fixture.expected);
      expect(compareShapes(before, inferShape(JSON.parse(JSON.stringify(fixture.before))))).toEqual([]);
    },
  );
});
