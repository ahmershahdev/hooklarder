export function parsePort(value: string | undefined, fallback: number): number {
  const port = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || (value !== undefined && !/^\d+$/.test(value))) {
    throw new Error('Port must be an integer from 1 to 65535');
  }
  return port;
}
