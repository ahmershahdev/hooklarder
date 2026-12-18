export interface Shape {
  readonly variants: readonly Variant[];
}

export interface Field {
  readonly name: string;
  readonly optional: boolean;
  readonly shape: Shape;
}

export type Variant =
  | { kind: 'null' | 'boolean' | 'number' | 'string' }
  | { kind: 'object'; fields: readonly Field[] }
  | { kind: 'array'; items: Shape };

const empty: Shape = { variants: [] };
const maxDepth = 128;

export function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function inferShape(value: unknown): Shape {
  return infer(value, 0);
}

function infer(value: unknown, depth: number): Shape {
  if (depth > maxDepth) throw new RangeError('Payload nesting exceeds the supported depth');
  if (value === null) return { variants: [{ kind: 'null' }] };
  if (Array.isArray(value)) {
    const items = value.reduce<Shape>((shape, item) => mergeShapes(shape, infer(item, depth + 1)), empty);
    return { variants: [{ kind: 'array', items }] };
  }
  switch (typeof value) {
    case 'boolean':
    case 'string':
      return { variants: [{ kind: typeof value === 'boolean' ? 'boolean' : 'string' }] };
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('Payload must contain JSON values');
      return { variants: [{ kind: 'number' }] };
    case 'object': {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new TypeError('Payload must contain JSON values');
      }
      const object = value as Record<string, unknown>;
      const fields = Object.keys(object).sort(compareNames).map((name) => ({
        name,
        optional: false,
        shape: infer(object[name], depth + 1),
      }));
      return { variants: [{ kind: 'object', fields }] };
    }
    default:
      throw new TypeError('Payload must contain JSON values');
  }
}

export function mergeShapes(left: Shape, right: Shape): Shape {
  const variants = new Map(left.variants.map((variant) => [variant.kind, variant]));
  for (const variant of right.variants) {
    const previous = variants.get(variant.kind);
    variants.set(variant.kind, previous ? mergeVariant(previous, variant) : variant);
  }
  return {
    variants: [...variants.keys()].sort(compareNames).map((kind) => variants.get(kind)!),
  };
}

function mergeVariant(left: Variant, right: Variant): Variant {
  if (left.kind === 'array' && right.kind === 'array') {
    return { kind: 'array', items: mergeShapes(left.items, right.items) };
  }
  if (left.kind === 'object' && right.kind === 'object') {
    const before = new Map(left.fields.map((field) => [field.name, field]));
    const after = new Map(right.fields.map((field) => [field.name, field]));
    const names = [...new Set([...before.keys(), ...after.keys()])].sort(compareNames);
    const fields = names.map((name): Field => {
      const a = before.get(name);
      const b = after.get(name);
      if (a && b) return { name, optional: a.optional || b.optional, shape: mergeShapes(a.shape, b.shape) };
      return { ...(a ?? b!), optional: true };
    });
    return { kind: 'object', fields };
  }
  return left;
}
