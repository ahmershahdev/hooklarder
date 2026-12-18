import { compareNames, type Field, type Shape } from './shape.js';

export type Path = readonly (string | null)[];
export type Severity = 'compatible' | 'breaking';
export type ChangeKind = 'types' | 'added' | 'removed' | 'optional' | 'required';

export interface Change {
  readonly path: Path;
  readonly kind: ChangeKind;
  readonly severity: Severity;
  readonly before?: Shape;
  readonly after?: Shape;
}

export function compareShapes(before: Shape, after: Shape): Change[] {
  const changes: Change[] = [];
  compare(before, after, [], changes);
  return changes;
}

function compare(before: Shape, after: Shape, path: Path, changes: Change[]): void {
  if (!before.variants.length || !after.variants.length) return;
  const previous = new Map(before.variants.map((variant) => [variant.kind, variant]));
  const current = new Map(after.variants.map((variant) => [variant.kind, variant]));
  const addedTypes = [...current.keys()].some((kind) => !previous.has(kind));
  const removedTypes = [...previous.keys()].some((kind) => !current.has(kind));

  if (addedTypes || removedTypes) {
    changes.push({ path, kind: 'types', severity: addedTypes ? 'breaking' : 'compatible', before, after });
  }

  for (const [kind, left] of previous) {
    const right = current.get(kind);
    if (left.kind === 'array' && right?.kind === 'array') {
      compare(left.items, right.items, [...path, null], changes);
    }
    if (left.kind === 'object' && right?.kind === 'object') {
      compareFields(left.fields, right.fields, path, changes);
    }
  }
}

function compareFields(before: readonly Field[], after: readonly Field[], path: Path, changes: Change[]): void {
  const previous = new Map(before.map((field) => [field.name, field]));
  const current = new Map(after.map((field) => [field.name, field]));

  for (const name of [...new Set([...previous.keys(), ...current.keys()])].sort(compareNames)) {
    const left = previous.get(name);
    const right = current.get(name);
    const fieldPath = [...path, name];

    if (!left) {
      changes.push({ path: fieldPath, kind: 'added', severity: 'compatible', after: right!.shape });
    } else if (!right) {
      changes.push({
        path: fieldPath, kind: 'removed', severity: left.optional ? 'compatible' : 'breaking', before: left.shape,
      });
    } else {
      if (left.optional !== right.optional) {
        changes.push({
          path: fieldPath, kind: right.optional ? 'optional' : 'required',
          severity: right.optional ? 'breaking' : 'compatible', before: left.shape, after: right.shape,
        });
      }
      compare(left.shape, right.shape, fieldPath, changes);
    }
  }
}
