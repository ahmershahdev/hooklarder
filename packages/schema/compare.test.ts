import { describe, expect, it } from 'vitest';
import { compareShapes } from './compare.js';
import { inferShape, mergeShapes } from './shape.js';

describe('shape compatibility', () => {
  it('reports additions as compatible and removals of required fields as breaking', () => {
    const before = inferShape({ id: 1, old: 'value' });
    const after = inferShape({ id: 2, new: true });
    expect(compareShapes(before, after)).toEqual([
      { path: ['new'], kind: 'added', severity: 'compatible', after: inferShape(true) },
      { path: ['old'], kind: 'removed', severity: 'breaking', before: inferShape('value') },
    ]);
  });

  it('reports retypes and newly nullable fields as breaking', () => {
    const before = inferShape({ id: 1, note: 'value' });
    const after = inferShape({ id: '1', note: null });
    expect(compareShapes(before, after)).toEqual([
      { path: ['id'], kind: 'types', severity: 'breaking', before: inferShape(1), after: inferShape('1') },
      { path: ['note'], kind: 'types', severity: 'breaking', before: inferShape('value'), after: inferShape(null) },
    ]);
  });

  it('recognizes narrowing of nullable fields as compatible', () => {
    const before = mergeShapes(inferShape(null), inferShape('value'));
    const after = inferShape('new');
    expect(compareShapes(before, after)).toEqual([
      { path: [], kind: 'types', severity: 'compatible', before, after },
    ]);
  });

  it('detects optional fields and changes to their presence requirements', () => {
    const required = inferShape({ id: 1 });
    const absent = inferShape({});
    const optional = mergeShapes(required, absent);
    expect(compareShapes(required, optional)).toMatchObject([{ path: ['id'], kind: 'optional', severity: 'breaking' }]);
    expect(compareShapes(optional, required)).toMatchObject([{ path: ['id'], kind: 'required', severity: 'compatible' }]);
    expect(compareShapes(optional, absent)).toMatchObject([{ path: ['id'], kind: 'removed', severity: 'compatible' }]);
  });

  it('traverses arrays with unambiguous field paths', () => {
    const before = inferShape({ 'a.b': [{ id: 1 }] });
    const after = inferShape({ 'a.b': [{ id: '1' }] });
    expect(compareShapes(before, after)).toMatchObject([
      { path: ['a.b', null, 'id'], kind: 'types', severity: 'breaking' },
    ]);
  });

  it('does not infer changes solely from an empty array or new values of the same type', () => {
    expect(compareShapes(inferShape([1]), inferShape([]))).toEqual([]);
    expect(compareShapes(inferShape([]), inferShape([1]))).toEqual([]);
    expect(compareShapes(inferShape({ id: 1 }), inferShape({ id: 2 }))).toEqual([]);
  });
});
