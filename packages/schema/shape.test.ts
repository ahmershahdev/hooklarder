import { describe, expect, it } from 'vitest';
import { compareNames, inferShape, mergeShapes, type Shape } from './shape.js';

function fields(shape: Shape) {
  const variant = shape.variants.find((item) => item.kind === 'object');
  if (variant?.kind !== 'object') throw new Error('Expected an object shape');
  return variant.fields;
}

function items(shape: Shape) {
  const variant = shape.variants.find((item) => item.kind === 'array');
  if (variant?.kind !== 'array') throw new Error('Expected an array shape');
  return variant.items;
}

describe('event shape inference', () => {
  it('compares identical names as equal', () => {
    expect(compareNames('fixture', 'fixture')).toBe(0);
    expect(compareNames('a', 'b')).toBe(-1);
    expect(compareNames('b', 'a')).toBe(1);
  });
  it('recognizes primitive, nullable and nested JSON fields', () => {
    const shape = inferShape({ active: true, count: 3, name: 'example', optional: null, metadata: { ok: false } });
    expect(fields(shape).map((field) => [field.name, field.shape.variants[0]?.kind])).toEqual([
      ['active', 'boolean'], ['count', 'number'], ['metadata', 'object'], ['name', 'string'], ['optional', 'null'],
    ]);
    expect(fields(shape).every((field) => !field.optional)).toBe(true);
  });

  it('learns optional and nullable fields across observations', () => {
    const shape = mergeShapes(inferShape({ id: 1, name: 'example' }), inferShape({ id: null, enabled: false }));
    expect(fields(shape)).toEqual([
      { name: 'enabled', optional: true, shape: inferShape(false) },
      { name: 'id', optional: false, shape: mergeShapes(inferShape(null), inferShape(1)) },
      { name: 'name', optional: true, shape: inferShape('example') },
    ]);
  });

  it('merges heterogeneous array elements and treats empty arrays as unknown', () => {
    const shape = inferShape([{ id: 1, name: 'a' }, { id: 2 }, null, 'value']);
    const itemShape = items(shape);
    expect(itemShape.variants.map((variant) => variant.kind)).toEqual(['null', 'object', 'string']);
    expect(fields(itemShape)).toEqual([
      { name: 'id', optional: false, shape: inferShape(1) },
      { name: 'name', optional: true, shape: inferShape('a') },
    ]);
    expect(items(inferShape([]))).toEqual({ variants: [] });
    expect(mergeShapes(inferShape([]), shape)).toEqual(shape);
  });

  it('is deterministic and does not retain payload values or mutate input shapes', () => {
    const a = inferShape({ z: 'secret fixture', a: 1 });
    const b = inferShape({ a: null, b: false });
    const before = structuredClone(a);
    expect(mergeShapes(a, b)).toEqual(mergeShapes(b, a));
    expect(a).toEqual(before);
    expect(JSON.stringify(a)).not.toContain('secret fixture');
  });

  it('preserves arbitrary JSON property names without using them as object keys', () => {
    const shape = inferShape(JSON.parse('{"__proto__":true,"a.b":1,"$key":null}'));
    expect(fields(shape).map((field) => field.name)).toEqual(['$key', '__proto__', 'a.b']);
  });

  it.each([undefined, NaN, Infinity, new Date(), new Map()])('rejects non-JSON input', (value) => {
    expect(() => inferShape(value)).toThrow('JSON values');
  });

  it('bounds deeply nested payload inference', () => {
    let payload: unknown = null;
    for (let depth = 0; depth < 130; depth++) payload = [payload];
    expect(() => inferShape(payload)).toThrow('nesting');
  });
});
