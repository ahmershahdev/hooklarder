export function parsePointer(pointer: string): string[] {
  if (!pointer.startsWith('/') || pointer.length > 512 || /~(?![01])/.test(pointer)) {
    throw new Error('Invalid JSON pointer');
  }
  return pointer.slice(1).split('/').map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}
