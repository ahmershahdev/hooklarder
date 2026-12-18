import { readFile } from 'node:fs/promises';

const extensions = { br: '.br', gzip: '.gz', identity: '' } as const;
type Encoding = keyof typeof extensions;

function acceptedEncodings(header: string | undefined): Encoding[] {
  const qualities = new Map<string, number>();
  for (const entry of (header ?? '').split(',')) {
    const [name, q] = entry.trim().split(';').map((part) => part.trim().toLowerCase());
    if (!name) continue;
    const quality = q === undefined ? 1 : /^q=(0(\.\d{0,3})?|1(\.0{0,3})?)$/.test(q) ? Number(q.slice(2)) : 0;
    qualities.set(name, quality);
  }
  const wildcard = qualities.get('*');
  const quality = (encoding: Encoding) => qualities.get(encoding) ??
    (encoding === 'identity' ? (wildcard === 0 ? 0 : 1) : wildcard ?? 0);
  return (['br', 'gzip', 'identity'] as const).filter((encoding) => quality(encoding) > 0)
    .sort((left, right) => quality(right) - quality(left));
}

export async function encodedAsset(path: string, header: string | undefined): Promise<{
  body: Buffer; encoding: Encoding;
} | undefined> {
  for (const encoding of acceptedEncodings(header)) {
    try {
      return { body: await readFile(path + extensions[encoding]), encoding };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || encoding === 'identity') throw error;
    }
  }
  return undefined;
}
